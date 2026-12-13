// Voxel world generator. Runs inside web workers: turns map features + elevation into a voxel chunk and
// meshes it (greedy meshing). The same code produces every level of detail; only the voxel size changes.
import { L, TILE, MODE, STYLE, ROOF, SURF, AREA, AREA_GROUND, CHUNK, LOD_VOXEL } from './materials.js';

let world, H16, hgW, hgH, hcell, sizeX, sizeZ;
const CELL = 32;
let gcx, gcz;
const index = {};

// ------------------------------------------------------------------ setup
export function initWorld(w, heightBuffer) {
  world = w;
  H16 = new Uint16Array(heightBuffer);
  hgW = w.meta.hgrid.w; hgH = w.meta.hgrid.h; hcell = w.meta.hgrid.cell;
  sizeX = w.meta.sizeX; sizeZ = w.meta.sizeZ;
  gcx = Math.ceil(sizeX / CELL); gcz = Math.ceil(sizeZ / CELL);
  const mk = () => Array.from({ length: gcx * gcz }, () => []);
  const bbox = (f) => {
    let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (let i = 0; i < f.length; i += 2) {
      if (f[i] < a) a = f[i]; if (f[i] > c) c = f[i];
      if (f[i + 1] < b) b = f[i + 1]; if (f[i + 1] > d) d = f[i + 1];
    }
    return [a, b, c, d];
  };
  const insert = (cells, i, bb, pad) => {
    const i0 = Math.max(0, Math.floor((bb[0] - pad) / CELL)), i1 = Math.min(gcx - 1, Math.floor((bb[2] + pad) / CELL));
    const k0 = Math.max(0, Math.floor((bb[1] - pad) / CELL)), k1 = Math.min(gcz - 1, Math.floor((bb[3] + pad) / CELL));
    for (let k = k0; k <= k1; k++) for (let ii = i0; ii <= i1; ii++) cells[k * gcx + ii].push(i);
  };
  const lineIndex = (name, list, pad) => {
    const cells = index[name] = mk();
    list.forEach((f, i) => {
      f.bb = bbox(f.p);
      // cumulative length along the polyline (for dashed markings, sleepers...)
      const len = f.len = new Float32Array(f.p.length / 2);
      for (let j = 2; j < f.p.length; j += 2) len[j / 2] = len[j / 2 - 1] + Math.hypot(f.p[j] - f.p[j - 2], f.p[j + 1] - f.p[j - 1]);
      insert(cells, i, f.bb, typeof pad === 'function' ? pad(f) : pad);
    });
  };
  const polyIndex = (name, list) => {
    const cells = index[name] = mk();
    list.forEach((f, i) => { f.bb = bbox(f.p[0]); insert(cells, i, f.bb, 0); });
  };
  polyIndex('buildings', w.buildings);
  polyIndex('areas', w.areas);
  lineIndex('roads', w.roads, (r) => r.w / 2 + 6);
  lineIndex('rails', w.rails, 6);
  lineIndex('waterways', w.waterways, 6);
  lineIndex('barriers', w.barriers, 3);
  const pointIndex = (name, arr, stride, off) => {
    const cells = index[name] = mk();
    for (let i = 0; i < arr.length; i += stride) {
      const x = arr[i + off], z = arr[i + off + 1];
      insert(cells, i, [x, z, x, z], 0);
    }
  };
  pointIndex('trees', w.trees, 2, 0);
  pointIndex('props', w.props, 3, 1);
}

function gather(name, x0, z0, x1, z1) {
  const cells = index[name];
  const i0 = Math.max(0, Math.floor(x0 / CELL)), i1 = Math.min(gcx - 1, Math.floor(x1 / CELL));
  const k0 = Math.max(0, Math.floor(z0 / CELL)), k1 = Math.min(gcz - 1, Math.floor(z1 / CELL));
  const set = new Set();
  for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) for (const f of cells[k * gcx + i]) set.add(f);
  return [...set].sort((a, b) => a - b);
}

/** Terrain elevation in metres above meta.minElevation. */
export function elev(x, z) {
  let fx = x / hcell, fz = z / hcell;
  if (fx < 0) fx = 0; else if (fx > hgW - 1.001) fx = hgW - 1.001;
  if (fz < 0) fz = 0; else if (fz > hgH - 1.001) fz = hgH - 1.001;
  const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, o = iz * hgW + ix;
  return (H16[o] * (1 - tx) * (1 - tz) + H16[o + 1] * tx * (1 - tz) + H16[o + hgW] * (1 - tx) * tz + H16[o + hgW + 1] * tx * tz) * 0.1;
}

// ------------------------------------------------------------------ small helpers
function hash2(x, z, s) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul(s | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function hash3(x, y, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 1103515245) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// distance from point to polyline; fills `hit` with [dist, closestX, closestZ, distanceAlong]
const hit = new Float64Array(4);
function polylineDist(f, x, z) {
  const p = f.p; let best = 1e18;
  for (let j = 0; j + 3 < p.length; j += 2) {
    const ax = p[j], az = p[j + 1], dx = p[j + 2] - ax, dz = p[j + 3] - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const qx = ax + t * dx, qz = az + t * dz, d = (x - qx) * (x - qx) + (z - qz) * (z - qz);
    if (d < best) { best = d; hit[1] = qx; hit[2] = qz; hit[3] = f.len[j / 2] + t * Math.sqrt(l2); }
  }
  hit[0] = Math.sqrt(best);
  return hit[0];
}

function edgeDist(rings, x, z) {
  let best = 1e18;
  for (const p of rings) {
    const n = p.length;
    for (let j = 0; j < n; j += 2) {
      const ax = p[j], az = p[j + 1], bx = p[(j + 2) % n], bz = p[(j + 3) % n];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + t * dx - x, qz = az + t * dz - z, d = qx * qx + qz * qz;
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}

/** Direction (unit vector, canonical sign, quantised) of the footprint edge closest to a point. */
const edgeDir = [1, 0];
function nearestEdgeDir(rings, x, z) {
  let best = 1e18, ex = 1, ez = 0;
  for (const p of rings) {
    const n = p.length;
    for (let j = 0; j < n; j += 2) {
      const ax = p[j], az = p[j + 1], dx = p[(j + 2) % n] - ax, dz = p[(j + 3) % n] - az, l2 = dx * dx + dz * dz;
      if (l2 < 0.25) continue;
      let t = ((x - ax) * dx + (z - az) * dz) / l2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + t * dx - x, qz = az + t * dz - z, d = qx * qx + qz * qz;
      if (d < best) { best = d; const l = Math.sqrt(l2); ex = dx / l; ez = dz / l; }
    }
  }
  if (ex < 0 || (ex === 0 && ez < 0)) { ex = -ex; ez = -ez; }
  edgeDir[0] = Math.round(ex * 50) / 50; edgeDir[1] = Math.round(ez * 50) / 50;
  return edgeDir;
}

/** Height of the roof above the eave line (metres) at a point inside building b. */
function roofAt(b, x, z) {
  if (b.rs === ROOF.FLAT || b.rh <= 0) return 0;
  const ob = b.ob, dx = x - ob[0], dz = z - ob[1];
  const s = -dx * ob[3] + dz * ob[2];            // signed distance from the ridge line
  if (b.rs === ROOF.GABLED) return b.rh * Math.max(0, 1 - Math.abs(s) / ob[5]);
  if (b.rs === ROOF.SKILLION) return b.rh * Math.min(1, Math.max(0, (s / ob[5] + 1) / 2));
  return Math.min(b.rh, edgeDist(b.p, x, z) * b.rh / ob[5]);
}

const xs = [];
/** Scanline-rasterise polygon rings (even-odd) into a column grid. */
function raster(rings, bb, gx0, gz0, v, MM, cb) {
  let j0 = Math.max(0, Math.ceil((bb[1] - gz0) / v - 0.5)), j1 = Math.min(MM - 1, Math.floor((bb[3] - gz0) / v - 0.5));
  for (let j = j0; j <= j1; j++) {
    const zc = gz0 + (j + 0.5) * v;
    xs.length = 0;
    for (const p of rings) {
      const n = p.length;
      let ax = p[n - 2], az = p[n - 1];
      for (let q = 0; q < n; q += 2) {
        const bx = p[q], bz = p[q + 1];
        if ((az <= zc) !== (bz <= zc)) xs.push(ax + (zc - az) / (bz - az) * (bx - ax));
        ax = bx; az = bz;
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let q = 0; q + 1 < xs.length; q += 2) {
      const i0 = Math.max(0, Math.ceil((xs[q] - gx0) / v - 0.5)), i1 = Math.min(MM - 1, Math.ceil((xs[q + 1] - gx0) / v - 0.5) - 1);
      for (let i = i0; i <= i1; i++) cb(j * MM + i);
    }
  }
}

const LEAF_TINTS = [0xffffff, 0xe2e8d4, 0xd2dcc4, 0xeee8c4, 0xc8d6c6, 0xe8dab0, 0xd8d0b8];
const ROOF_TINTS = [0xffffff, 0xf0e0d8, 0xe4d2c8, 0xfff0e0];
// procedural vegetation per land-use type: [grid cell (m), probability, tree kinds...]
const VEG = {
  [AREA.FOREST]: [6, 0.85, 0, 0, 1, 1, 0], [AREA.SCRUB]: [4, 0.7, 2, 2, 2, 3], [AREA.ORCHARD]: [8, 0.9, 3],
  [AREA.GARDEN]: [9, 0.55, 3, 2], [AREA.PARK]: [13, 0.6, 0], [AREA.RESIDENTIAL]: [11, 0.3, 3, 0, 2, 1],
  [AREA.CEMETERY]: [10, 0.5, 1, 0], [AREA.MEADOW]: [28, 0.25, 0, 3],
};
const VEG_NONE = [14, 0.22, 3, 0, 2];   // gardens between houses that have no explicit land use

// ------------------------------------------------------------------ chunk generation
export function generate(cx, cz, lod) {
  const v = LOD_VOXEL[lod], N = CHUNK, size = N * v;
  const x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size;
  if (x0 >= sizeX || z0 >= sizeZ || x1 <= 0 || z1 <= 0) return null;

  // ---- 1. classify columns (with a margin so trees / props can look past the chunk edge)
  const mg = Math.max(1, Math.ceil(4 / v)), MM = N + 2 * mg, gx0 = x0 - mg * v, gz0 = z0 - mg * v;
  const gx1 = gx0 + MM * v, gz1 = gz0 + MM * v;
  const n2 = MM * MM;
  const hgt = new Float32Array(n2), gnd = new Int16Array(n2), surf = new Uint8Array(n2);
  const cls = new Uint8Array(n2);           // 0 land, 1 road, 2 sidewalk, 3 water, 4 rail, 5 building, 9 outside
  const atype = new Uint8Array(n2).fill(255), bidx = new Int32Array(n2).fill(-1);
  for (let j = 0, o = 0; j < MM; j++) {
    const z = gz0 + (j + 0.5) * v;
    for (let i = 0; i < MM; i++, o++) {
      const x = gx0 + (i + 0.5) * v;
      hgt[o] = elev(x, z);
      if (x < 0 || z < 0 || x >= sizeX || z >= sizeZ) cls[o] = 9;
    }
  }
  for (const ai of gather('areas', gx0, gz0, gx1, gz1)) {
    const a = world.areas[ai], t = a.t;
    if (a.bb[2] < gx0 || a.bb[0] > gx1 || a.bb[3] < gz0 || a.bb[1] > gz1) continue;
    raster(a.p, a.bb, gx0, gz0, v, MM, (o) => { atype[o] = t; });
  }
  for (let o = 0; o < n2; o++) if (atype[o] === AREA.WATER && cls[o] === 0) cls[o] = 3;

  const wws = gather('waterways', gx0, gz0, gx1, gz1).map((i) => world.waterways[i]);
  const roads = gather('roads', gx0, gz0, gx1, gz1).map((i) => world.roads[i]);
  const rails = gather('rails', gx0, gz0, gx1, gz1).map((i) => world.rails[i]);
  const minHalf = lod === 0 ? 0 : v * 0.55;
  if (wws.length || roads.length || rails.length) {
    for (let j = 0, o = 0; j < MM; j++) {
      const z = gz0 + (j + 0.5) * v;
      for (let i = 0; i < MM; i++, o++) {
        if (cls[o] === 9) continue;
        const x = gx0 + (i + 0.5) * v;
        for (const w of wws) {
          const pad = Math.max(w.w / 2, minHalf);
          if (x < w.bb[0] - pad || x > w.bb[2] + pad || z < w.bb[1] - pad || z > w.bb[3] + pad) continue;
          if (polylineDist(w, x, z) <= pad) { cls[o] = 3; break; }
        }
        let level = 0, nearOut = 1e9, nearElev = 0, roadElev = 0;
        for (const r of roads) {
          const half = Math.max(r.w / 2, minHalf), reach = half + 5.5;
          if (x < r.bb[0] - reach || x > r.bb[2] + reach || z < r.bb[1] - reach || z > r.bb[3] + reach) continue;
          const d = polylineDist(r, x, z);
          if (d <= half) {
            level = 2; roadElev = elev(hit[1], hit[2]);
            surf[o] = SURF[r.s];
            if (r.ml && lod === 0 && d < 0.27 && hit[3] % 9 < 4.5) surf[o] = L.PAINT;
          } else if (r.sw && d <= half + 1.6 && lod < 2) {
            if (level < 2) { level = 1; roadElev = elev(hit[1], hit[2]); }
          } else if (r.c !== 'steps') {
            const out = d - half - (r.sw ? 1.6 : 0);
            if (out < nearOut) { nearOut = out; nearElev = elev(hit[1], hit[2]); }
          }
        }
        for (const r of rails) {
          if (x < r.bb[0] - 6 || x > r.bb[2] + 6 || z < r.bb[1] - 6 || z > r.bb[3] + 6) continue;
          const d = polylineDist(r, x, z);
          if (d <= 1.75 && level < 2) {
            level = 3; roadElev = elev(hit[1], hit[2]);
            surf[o] = L.BALLAST;
            if (lod === 0) {
              if (Math.abs(d - 0.72) < 0.26) surf[o] = L.RAIL;
              else if (d < 1.3 && hit[3] % 1.5 < 0.5) surf[o] = L.SLEEPER;
            }
          } else if (d - 1.75 < nearOut) { nearOut = d - 1.75; nearElev = elev(hit[1], hit[2]); }
        }
        if (level === 2) { cls[o] = 1; hgt[o] = roadElev; }
        else if (level === 1) { cls[o] = 2; hgt[o] = roadElev; surf[o] = L.PAVERS; }
        else if (level === 3) { cls[o] = 4; hgt[o] = roadElev; }
        else if (nearOut < 3.5) { const t = nearOut / 3.5; hgt[o] = nearElev * (1 - t) + hgt[o] * t; }   // soft shoulders
      }
    }
  }

  const bIds = gather('buildings', gx0, gz0, gx1, gz1);
  for (const bi of bIds) {
    const b = world.buildings[bi];
    if (b.bb[2] < gx0 || b.bb[0] > gx1 || b.bb[3] < gz0 || b.bb[1] > gz1) continue;
    raster(b.p, b.bb, gx0, gz0, v, MM, (o) => { if (cls[o] !== 9) { bidx[o] = bi; cls[o] = 5; } });
  }
  const btop = new Int16Array(n2);
  for (let j = 0, o = 0; j < MM; j++) {
    for (let i = 0; i < MM; i++, o++) {
      let g = Math.floor(hgt[o] / v);
      if (cls[o] === 3 && lod === 0) g -= 1;
      if (cls[o] === 5) {
        const b = world.buildings[bidx[o]], baseY = Math.floor(b.b / v);
        if (baseY < g) g = baseY;
        const r = roofAt(b, gx0 + (i + 0.5) * v, gz0 + (j + 0.5) * v);
        btop[o] = baseY + Math.max(1, Math.round((b.h - b.rh + r) / v));
      }
      gnd[o] = g;
    }
  }

  // ---- 2. voxel grid (chunk + 1 column border for face culling)
  const M = N + 2, sY = M * M;
  let minY = 32767, maxTop = -32768;
  const col = (i, k) => (k + mg) * MM + (i + mg);     // chunk column -> classification grid
  for (let k = -1; k <= N; k++) for (let i = -1; i <= N; i++) {
    const o = col(i, k);
    if (cls[o] === 9) continue;
    if (gnd[o] < minY) minY = gnd[o];
    const t = cls[o] === 5 ? btop[o] : gnd[o];
    if (t > maxTop) maxTop = t;
  }
  if (minY === 32767) return null;
  minY -= 1;
  const H = maxTop - minY + 3 + Math.ceil(17 / v);
  const vox = new Uint16Array(sY * H);
  let maxUsed = 0;

  // palette: voxel id -> appearance
  const pLayer = [0], pMode = [0], pSeed = [0], pTint = [0xffffff], pYOff = [0], pNor = [null], pDir = [null];
  const pMap = new Map();
  // `nor` (optional) replaces the face normals: used so that the stair-stepped voxels of a pitched roof
  // are all lit like the real sloped surface.
  // `dir` (optional) is the horizontal direction along which facade textures run, so that walls that are
  // not axis-aligned (and therefore stair-stepped) still get one continuous row of windows.
  const pal = (layer, mode = 0, tint = 0xffffff, seed = 0, yOff = 0, nor = null, dir = null) => {
    const key = layer + '|' + mode + '|' + tint + '|' + seed + '|' + yOff + (nor ? '|' + nor.join() : '') + (dir ? '|d' + dir.join() : '');
    let id = pMap.get(key);
    if (!id) { id = pLayer.length; pLayer.push(layer); pMode.push(mode); pSeed.push(seed); pTint.push(tint); pYOff.push(yOff); pNor.push(nor); pDir.push(dir); pMap.set(key, id); }
    return id;
  };
  const NATURAL = new Set([L.GRASS, L.MEADOW, L.FARMLAND, L.FOREST, L.DIRT, L.SAND, L.PITCH, L.GRAVEL]);
  const ground = (layer) => pal(layer, layer === L.WATER ? MODE.WATER : NATURAL.has(layer) ? MODE.NATURAL : MODE.PLAIN);
  const DIRT = ground(L.DIRT);
  const set = (i, y, k, id) => {
    if (i < -1 || i > N || k < -1 || k > N) return;
    const yr = y - minY;
    if (yr < 0 || yr >= H - 1) return;
    vox[(i + 1) + (k + 1) * M + yr * sY] = id;
    if (yr > maxUsed) maxUsed = yr;
  };
  const setAir = (i, y, k, id) => {
    if (i < -1 || i > N || k < -1 || k > N) return;
    const yr = y - minY;
    if (yr < 0 || yr >= H - 1) return;
    const o = (i + 1) + (k + 1) * M + yr * sY;
    if (!vox[o]) { vox[o] = id; if (yr > maxUsed) maxUsed = yr; }
  };

  const bPal = new Map();
  const buildingPal = (bi) => {
    let p = bPal.get(bi);
    if (p) return p;
    const b = world.buildings[bi], seed = bi % 97, yOff = (Math.floor(b.b / v) + 1) * v;
    const fac = b.w ? MODE.FACADE : MODE.PLAIN;
    const mkWall = (dir) => {
      switch (b.st) {
        case STYLE.TIMBER: return pal(L.TIMBER, fac, b.ti, seed, yOff, null, dir);
        case STYLE.STONE: return pal(L.STONE, b.w ? MODE.MONUMENT : MODE.PLAIN, 0xffffff, seed, yOff, null, dir);
        case STYLE.BRICK: return pal(L.BRICK, fac, 0xffffff, seed, yOff, null, dir);
        case STYLE.CONCRETE: return pal(L.METAL_PANEL, MODE.PLAIN, 0xffffff, seed, yOff, null, dir);
        case STYLE.WOODEN: return pal(L.PLANKS, MODE.PLAIN, [0xffffff, 0xd8c8b0, 0xb8a890][seed % 3], seed, yOff, null, dir);
        case STYLE.GARAGE: return pal(L.PLASTER, MODE.GARAGE, b.ti, seed, yOff, null, dir);
        case STYLE.MODERN: return pal(L.MODERN, fac, 0xffffff, seed, yOff, null, dir);
        default: return pal(L.PLASTER, fac, b.ti, seed, yOff, null, dir);
      }
    };
    const wall = mkWall([b.ob[2], b.ob[3]]);
    const rl = [L.ROOF_TILE, L.ROOF_DARK, L.ROOF_FLAT, L.ROOF_METAL][b.rm], rt = ROOF_TINTS[seed % 4];
    const roof = pal(rl, MODE.PLAIN, rt);
    let roofA = roof, roofB = roof;
    if ((b.rs === ROOF.GABLED || b.rs === ROOF.SKILLION) && b.rh > 0) {
      const run = b.rs === ROOF.GABLED ? b.ob[5] : 2 * b.ob[5], l = Math.hypot(b.rh, run);
      const nx = Math.round(-b.ob[3] * b.rh / l * 127), nz = Math.round(b.ob[2] * b.rh / l * 127), ny = Math.round(run / l * 127);
      roofA = pal(rl, MODE.PLAIN, rt, 0, 0, [nx, ny, nz]);
      roofB = pal(rl, MODE.PLAIN, rt, 0, 0, [-nx, ny, -nz]);
      if (b.rs === ROOF.SKILLION) roofA = roofB;
    }
    p = { wall, mkWall, roof, roofA, roofB, b, eave: Math.floor(b.b / v) + Math.max(1, Math.round((b.h - b.rh) / v)), flat: b.rs === ROOF.FLAT || b.rh <= 0 };
    bPal.set(bi, p);
    return p;
  };

  const roofThick = lod === 0 ? 2 : 1;
  for (let k = -1; k <= N; k++) for (let i = -1; i <= N; i++) {
    const o = col(i, k), c = cls[o];
    if (c === 9) continue;
    const g = gnd[o];
    let o3 = (i + 1) + (k + 1) * M;
    for (let y = minY; y < g; y++, o3 += sY) vox[o3] = DIRT;
    let top;
    if (c === 1 || c === 4) top = ground(surf[o]);
    else if (c === 2) top = ground(L.PAVERS);
    else if (c === 3) top = ground(L.WATER);
    else if (c === 5) top = ground(L.GRAVEL);
    else {
      const a = atype[o];
      let layer = a === 255 ? L.GRASS : AREA_GROUND[a];
      if (a === AREA.GARDEN && lod < 2) {
        const wx = gx0 + (i + mg + 0.5) * v, wz = gz0 + (k + mg + 0.5) * v;
        if (hash2(Math.floor(wx / 3), Math.floor(wz / 4), 5) < 0.3) layer = L.DIRT;       // vegetable beds
      }
      top = ground(layer);
    }
    vox[o3] = top;
    if (g - minY > maxUsed) maxUsed = g - minY;
    if (c === 5) {
      const bi = bidx[o], p = buildingPal(bi), t = btop[o];
      const inner = bidx[o - 1] === bi && bidx[o + 1] === bi && bidx[o - MM] === bi && bidx[o + MM] === bi;
      const ob = p.b.ob, ddx = gx0 + (i + mg + 0.5) * v - ob[0], ddz = gz0 + (k + mg + 0.5) * v - ob[1];
      const sgn = -ddx * ob[3] + ddz * ob[2];
      const roofId = p.roofA === p.roof ? p.roof : sgn >= 0 ? p.roofA : p.roofB;
      // facade texture runs along the nearest footprint edge
      let wallId = p.wall;
      if (!inner) { const d = nearestEdgeDir(p.b.p, ob[0] + ddx, ob[1] + ddz); wallId = p.mkWall([d[0], d[1]]); }
      for (let y = g + 1; y <= t; y++) {
        let id = wallId;
        if (p.flat) { if (y === t) id = roofId; }
        else if (y > p.eave && (inner || y > t - roofThick)) id = roofId;
        set(i, y, k, id);
      }
    }
  }

  // ---- 3. walls, hedges, fences
  const bars = gather('barriers', x0 - 2, z0 - 2, x1 + 2, z1 + 2).map((i) => world.barriers[i]);
  const HEDGE = pal(L.HEDGE, MODE.FOLIAGE), STONE = pal(L.STONE), FENCE = pal(L.PLANKS, 0, 0xb8a890);
  if (lod < 2) {
    for (let k = -1; k <= N; k++) for (let i = -1; i <= N; i++) {
      const o = col(i, k);
      if (atype[o] === AREA.HEDGE && cls[o] === 0) for (let y = 1; y <= Math.round(1.5 / v); y++) set(i, gnd[o] + y, k, HEDGE);
    }
  }
  if (bars.length) {
    for (let k = -1; k <= N; k++) for (let i = -1; i <= N; i++) {
      const o = col(i, k);
      if (cls[o] === 1 || cls[o] === 5 || cls[o] === 9 || cls[o] === 3) continue;
      const x = x0 + (i + 0.5) * v, z = z0 + (k + 0.5) * v;
      for (const b of bars) {
        if (b.t !== 1 && lod === 2) continue;
        const half = b.t === 1 ? Math.max(0.85, v * 0.55) : Math.max(b.t === 2 ? 0.5 : 0.3, v * 0.5);
        if (x < b.bb[0] - half || x > b.bb[2] + half || z < b.bb[1] - half || z > b.bb[3] + half) continue;
        if (polylineDist(b, x, z) > half) continue;
        if (b.t === 1) {       // medieval town wall with battlements
          const h = Math.round(6.5 / v) + (lod === 0 && (Math.floor(hit[3] / 1) & 1) ? 1 : 0);
          for (let y = 1; y <= h; y++) set(i, gnd[o] + y, k, STONE);
        } else {
          const h = Math.max(1, Math.round((b.t === 3 ? 1 : 1.5) / v));
          const id = b.t === 0 ? STONE : b.t === 2 ? HEDGE : FENCE;
          for (let y = 1; y <= h; y++) set(i, gnd[o] + y, k, id);
        }
        break;
      }
    }
  }

  // ---- 4. trees
  const BARK = pal(L.BARK);
  const stampTree = (tx, tz, kind, seed) => {
    if (kind === 2 && lod === 2) return;
    const r1 = hash2(seed, 1, 7), r2 = hash2(seed, 2, 7), r3 = hash2(seed, 3, 7);
    const ci = Math.floor((tx - x0) / v), ck = Math.floor((tz - z0) / v);
    const gy = Math.floor(elev(tx, tz) / v);
    const tint = LEAF_TINTS[Math.floor(r3 * LEAF_TINTS.length)];
    let height, R, Ry, cy, trunkTop, leaf;
    if (kind === 1) { height = 9 + 7 * r1; R = 1.9 + 0.9 * r2; leaf = pal(L.CONIFER, MODE.FOLIAGE, tint); trunkTop = height - 1; }
    else if (kind === 2) { height = 1.4 + r1; R = 1 + 0.8 * r2; Ry = height * 0.6; cy = height * 0.5; trunkTop = 0; leaf = pal(L.HEDGE, MODE.FOLIAGE, tint); }
    else if (kind === 3) { height = 4 + 1.6 * r1; R = 1.7 + 0.6 * r2; Ry = R * 0.8; cy = height - Ry * 0.7; trunkTop = cy; leaf = pal(r3 < 0.25 ? L.BLOSSOM : L.LEAVES, MODE.FOLIAGE, tint); }
    else { height = 7.5 + 5.5 * r1; R = 2.5 + 1.1 * r2; Ry = R * (0.85 + 0.4 * r3); cy = height - Ry * 0.75; trunkTop = cy; leaf = pal(L.LEAVES, MODE.FOLIAGE, tint); }
    for (let y = -2; y <= Math.round(trunkTop / v); y++) set(ci, gy + y, ck, BARK);
    if (kind === 0 && lod === 0 && R > 3) {  // thicker trunk for big trees
      for (let y = -2; y <= Math.round(trunkTop / v * 0.6); y++) { setAir(ci + 1, gy + y, ck, BARK); setAir(ci, gy + y, ck + 1, BARK); setAir(ci + 1, gy + y, ck + 1, BARK); }
    }
    const rv = Math.ceil(R / v), wvx = Math.floor(tx / v), wvz = Math.floor(tz / v);
    if (kind === 1) {
      const y0 = Math.round(2 / v), y1 = Math.round(height / v);
      for (let y = y0; y <= y1; y++) {
        const f = 1 - (y - y0) / (y1 - y0 + 1);
        const rr = (R * (0.25 + 0.75 * f) * (lod === 0 && (y & 3) === 0 ? 0.75 : 1)) / v;   // layered branches
        for (let dk = -rv; dk <= rv; dk++) for (let di = -rv; di <= rv; di++) {
          if (di * di + dk * dk <= rr * rr - 0.6 * hash3(wvx + di, y, wvz + dk)) setAir(ci + di, gy + y, ck + dk, leaf);
        }
      }
    } else {
      const ryv = Math.ceil(Ry / v), cyv = Math.round(cy / v);
      for (let dy = -ryv; dy <= ryv; dy++) for (let dk = -rv; dk <= rv; dk++) for (let di = -rv; di <= rv; di++) {
        const d = (di * di + dk * dk) * v * v / (R * R) + dy * dy * v * v / (Ry * Ry);
        if (d < 1 - 0.45 * hash3(wvx + di, cyv + dy, wvz + dk) && cyv + dy > 0) setAir(ci + di, gy + cyv + dy, ck + dk, leaf);
      }
    }
  };
  const tm = 4, T = world.trees;
  for (const ti of gather('trees', x0 - tm, z0 - tm, x1 + tm, z1 + tm)) {
    const tx = T[ti], tz = T[ti + 1];
    if (tx < x0 - tm || tx >= x1 + tm || tz < z0 - tm || tz >= z1 + tm) continue;
    stampTree(tx, tz, 0, ti + 1000);
  }
  const vegSizes = new Set([VEG_NONE[0]]);
  for (let o = 0; o < n2; o++) { const vg = VEG[atype[o]]; if (vg) vegSizes.add(vg[0]); }
  for (const S of vegSizes) {
    const ia = Math.floor((x0 - tm) / S), ib = Math.floor((x1 + tm) / S), ka = Math.floor((z0 - tm) / S), kb = Math.floor((z1 + tm) / S);
    for (let kk = ka; kk <= kb; kk++) for (let ii = ia; ii <= ib; ii++) {
      const tx = (ii + 0.15 + 0.7 * hash2(ii, kk, S)) * S, tz = (kk + 0.15 + 0.7 * hash2(ii, kk, S + 100)) * S;
      if (tx < x0 - tm || tx >= x1 + tm || tz < z0 - tm || tz >= z1 + tm) continue;
      const gi = Math.floor((tx - gx0) / v), gk = Math.floor((tz - gz0) / v);
      if (gi < 1 || gk < 1 || gi >= MM - 1 || gk >= MM - 1) continue;
      const o = gk * MM + gi;
      if (cls[o] !== 0 || cls[o - 1] === 5 || cls[o + 1] === 5 || cls[o - MM] === 5 || cls[o + MM] === 5) continue;
      const vg = atype[o] === 255 ? VEG_NONE : VEG[atype[o]];
      if (!vg || vg[0] !== S) continue;
      const r = hash2(ii, kk, S + 200);
      if (r > vg[1]) continue;
      stampTree(tx, tz, vg[2 + Math.floor(hash2(ii, kk, S + 300) * (vg.length - 2))], ii * 7919 + kk * 104729 + S);
    }
  }

  // ---- 5. street furniture (finest level only)
  if (lod === 0) {
    const P = world.props, IRON = pal(L.IRON), LIGHT = pal(L.LIGHT, MODE.GLOW), WOOD = pal(L.PLANKS), YEL = pal(L.YELLOW);
    const BRONZE = pal(L.BRONZE), WATER = pal(L.WATER, MODE.WATER);
    for (const pi of gather('props', x0 - 3, z0 - 3, x1 + 3, z1 + 3)) {
      const t = P[pi], px = P[pi + 1], pz = P[pi + 2];
      const gi = Math.floor((px - gx0) / v), gk = Math.floor((pz - gz0) / v);
      if (gi < 0 || gk < 0 || gi >= MM || gk >= MM) continue;
      const o = gk * MM + gi;
      if (cls[o] === 5 || cls[o] === 9) continue;
      const i = gi - mg, k = gk - mg, g = gnd[o];
      if (t === 0) { for (let y = 1; y <= 9; y++) set(i, g + y, k, IRON); set(i, g + 10, k, LIGHT); }
      else if (t === 1) { set(i, g + 1, k, WOOD); if (hash2(gi, gk, pi) < 0.5) set(i + 1, g + 1, k, WOOD); else set(i, g + 1, k + 1, WOOD); }
      else if (t === 2) {
        for (let dk = -3; dk <= 3; dk++) for (let di = -3; di <= 3; di++) {
          const d = di * di + dk * dk;
          if (d <= 10) { set(i + di, g + 1, k + dk, d >= 5 ? STONE : WATER); if (d >= 5) set(i + di, g + 2, k + dk, STONE); }
        }
        for (let y = 1; y <= 5; y++) set(i, g + y, k, STONE);
        set(i, g + 6, k, BRONZE);
      } else if (t === 3) {
        for (let dk = -1; dk <= 1; dk++) for (let di = -1; di <= 1; di++) set(i + di, g + 1, k + dk, STONE);
        set(i, g + 2, k, STONE); set(i, g + 3, k, STONE);
        for (let y = 4; y <= 7; y++) set(i, g + y, k, BRONZE);
      } else if (t === 4) { set(i, g + 1, k, IRON); set(i, g + 2, k, YEL); set(i, g + 3, k, YEL); }
      else if (t === 5) { for (let y = 1; y <= 5; y++) set(i, g + y, k, IRON); set(i, g + 6, k, YEL); }
    }
  }

  // ---- 6. greedy meshing
  let cap = 2048, nq = 0;
  let pos = new Float32Array(cap * 12), nor = new Int8Array(cap * 12), uvs = new Float32Array(cap * 8);
  let inf = new Float32Array(cap * 12), tin = new Uint8Array(cap * 12), flip = new Int8Array(cap).fill(-1);
  const grow = () => {
    cap *= 2;
    const g = (A, n) => { const b = new A.constructor(cap * n); b.set(A); return b; };
    pos = g(pos, 12); nor = g(nor, 12); uvs = g(uvs, 8); inf = g(inf, 12); tin = g(tin, 12);
    const f2 = new Int8Array(cap).fill(-1); f2.set(flip); flip = f2;
  };
  const Hu = maxUsed + 1;
  const dims = [N, Hu, N], strides = [1, sY, M];       // x, y, z
  const base = 1 + M;
  const mask = new Uint16Array(Math.max(N * N, N * Hu));
  const c4 = new Float64Array(12);
  for (let axis = 0; axis < 3; axis++) {
    // in-plane axes chosen so that u x v = +axis
    const ua = axis === 0 ? 1 : axis === 1 ? 2 : 0, va = axis === 0 ? 2 : axis === 1 ? 0 : 1;
    const na = dims[axis], nu = dims[ua], nv = dims[va], sa = strides[axis], su = strides[ua], sv = strides[va];
    for (let sign = -1; sign <= 1; sign += 2) {
      for (let a = 0; a < na; a++) {
        if (axis === 1 && sign < 0 && a === 0) continue;       // never visible from below
        let any = false, n = 0;
        for (let q = 0; q < nv; q++) {
          let o = base + a * sa + q * sv;
          for (let p = 0; p < nu; p++, o += su, n++) {
            const id = vox[o];
            if (id && !vox[o + sign * sa]) { mask[n] = id; any = true; } else mask[n] = 0;
          }
        }
        if (!any) continue;
        for (let q = 0; q < nv; q++) for (let p = 0; p < nu;) {
          const id = mask[q * nu + p];
          if (!id) { p++; continue; }
          let w = 1; while (p + w < nu && mask[q * nu + p + w] === id) w++;
          let h = 1;
          outer: for (; q + h < nv; h++) for (let e = 0; e < w; e++) if (mask[(q + h) * nu + p + e] !== id) break outer;
          for (let f = 0; f < h; f++) mask.fill(0, (q + f) * nu + p, (q + f) * nu + p + w);
          // emit quad
          if (nq === cap) grow();
          const pa = a + (sign > 0 ? 1 : 0);
          const cu = [p, p + w, p + w, p], cv = [q, q, q + h, q + h];
          const layer = pLayer[id], T = TILE[layer], yOff = pYOff[id];
          let mode = pMode[id];
          if (axis === 1 && (mode === MODE.FACADE || mode === MODE.GARAGE || mode === MODE.MONUMENT)) mode = MODE.PLAIN;
          const tint = pTint[id], pn = pNor[id];
          let pd = pDir[id];
          // stair-step faces that look along the wall would only show a smeared sliver of the facade: keep them plain
          if (pd && axis !== 1 && Math.abs(pd[axis === 0 ? 0 : 1]) > 0.75) { pd = null; mode = MODE.PLAIN; }
          if (pn) flip[nq] = sign < 0 ? 1 : 0;
          for (let c = 0; c < 4; c++) {
            c4[axis] = pa; c4[ua] = cu[c]; c4[va] = cv[c];
            const X = c4[0] * v, Y = (c4[1] + minY) * v, Z = c4[2] * v, o = nq * 12 + c * 3;
            pos[o] = X; pos[o + 1] = Y; pos[o + 2] = Z;
            if (pn) { nor[o] = pn[0]; nor[o + 1] = pn[1]; nor[o + 2] = pn[2]; } else nor[o + axis] = sign * 127;
            inf[o] = layer; inf[o + 1] = mode; inf[o + 2] = pSeed[id];
            tin[o] = tint >> 16; tin[o + 1] = (tint >> 8) & 255; tin[o + 2] = tint & 255;
            const uo = nq * 8 + c * 2;
            if (axis === 1) { uvs[uo] = (x0 + X) / T; uvs[uo + 1] = (z0 + Z) / T; }
            else { uvs[uo] = (pd ? (x0 + X) * pd[0] + (z0 + Z) * pd[1] : axis === 0 ? z0 + Z : x0 + X) / T; uvs[uo + 1] = (Y - yOff) / T; }
          }
          nq++;
          p += w;
        }
      }
    }
  }
  const idx = new Uint32Array(nq * 6);
  for (let q = 0; q < nq; q++) {
    const b = q * 4, o = q * 6;
    // quads were emitted CCW for +axis faces; the sign lives in the normal
    const positive = flip[q] >= 0 ? flip[q] === 0 : nor[q * 12] + nor[q * 12 + 1] + nor[q * 12 + 2] > 0;
    if (positive) { idx[o] = b; idx[o + 1] = b + 1; idx[o + 2] = b + 2; idx[o + 3] = b; idx[o + 4] = b + 2; idx[o + 5] = b + 3; }
    else { idx[o] = b; idx[o + 1] = b + 2; idx[o + 2] = b + 1; idx[o + 3] = b; idx[o + 4] = b + 3; idx[o + 5] = b + 2; }
  }

  // ---- 7. walkable surface for player collision (finest level only)
  let top = null;
  if (lod === 0) {
    top = new Int16Array(N * N);
    const soft = new Uint8Array(pLayer.length);
    for (let i = 1; i < pLayer.length; i++) soft[i] = pLayer[i] === L.LEAVES || pLayer[i] === L.CONIFER || pLayer[i] === L.BLOSSOM ? 1 : 0;
    for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) {
      let y = maxUsed, o = (i + 1) + (k + 1) * M + y * sY;
      for (; y > 0; y--, o -= sY) { const id = vox[o]; if (id && !soft[id]) break; }
      top[k * N + i] = cls[col(i, k)] === 9 ? 32767 : y + minY;
    }
  }

  return {
    pos: pos.slice(0, nq * 12), nor: nor.slice(0, nq * 12), uvs: uvs.slice(0, nq * 8), inf: inf.slice(0, nq * 12),
    tin: tin.slice(0, nq * 12), idx, top, y0: minY * v, y1: (minY + Hu + 1) * v,
  };
}
