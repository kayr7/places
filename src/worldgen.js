// World generator. Runs inside web workers: turns map features + elevation into renderable chunk meshes.
// Terrain is a smooth height field whose ground materials are blended per vertex; buildings are real
// polygon extrusions with pitched roofs; trees, walls and street furniture are small procedural models.
// The same code produces every level of detail; only the terrain grid spacing and model detail change.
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
      const len = f.len = new Float32Array(f.p.length / 2);     // cumulative length along the polyline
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

/** Height of the roof above the eave line (metres) in the building's own frame: s across, t along the ridge. */
function roofH(b, s, t) {
  if (b.rs === ROOF.FLAT || b.rh <= 0) return 0;
  const hl = b.ob[4], hw = b.ob[5];
  if (b.rs === ROOF.GABLED) return b.rh * Math.max(0, 1 - Math.abs(s) / hw);
  if (b.rs === ROOF.SKILLION) return b.rh * Math.min(1, Math.max(0, (s / hw + 1) / 2));
  return b.rh * Math.max(0, Math.min(1 - Math.abs(s) / hw, (hl - Math.abs(t)) / hw));
}

const xs = [];
/** Scanline-rasterise polygon rings (even-odd) onto sample points gx0 + i*v, gz0 + j*v. */
function raster(rings, bb, gx0, gz0, v, nx, nz, cb) {
  const j0 = Math.max(0, Math.ceil((bb[1] - gz0) / v)), j1 = Math.min(nz - 1, Math.floor((bb[3] - gz0) / v));
  for (let j = j0; j <= j1; j++) {
    const zc = gz0 + j * v;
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
      const i0 = Math.max(0, Math.ceil((xs[q] - gx0) / v)), i1 = Math.min(nx - 1, Math.ceil((xs[q + 1] - gx0) / v) - 1);
      for (let i = i0; i <= i1; i++) cb(j * nx + i);
    }
  }
}

/** Ear-clipping triangulation of a simple polygon given as [x0, z0, x1, z1, ...]; returns vertex indices. */
function triangulate(p) {
  const n = p.length / 2, out = [];
  if (n < 3) return out;
  let area = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]; }
  const idx = [];
  for (let i = 0; i < n; i++) idx.push(area > 0 ? i : n - 1 - i);
  let guard = n * n + 8;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      const ax = p[a * 2], az = p[a * 2 + 1], bx = p[b * 2], bz = p[b * 2 + 1], cx = p[c * 2], cz = p[c * 2 + 1];
      const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (cr <= 1e-9) continue;                                    // reflex or degenerate
      let inside = false;
      for (const q of idx) {
        if (q === a || q === b || q === c) continue;
        const qx = p[q * 2], qz = p[q * 2 + 1];
        const d1 = (bx - ax) * (qz - az) - (bz - az) * (qx - ax), d2 = (cx - bx) * (qz - bz) - (cz - bz) * (qx - bx), d3 = (ax - cx) * (qz - cz) - (az - cz) * (qx - cx);
        if (d1 >= 0 && d2 >= 0 && d3 >= 0) { inside = true; break; }
      }
      if (inside) continue;
      out.push(a, b, c); idx.splice(i, 1); clipped = true; break;
    }
    if (!clipped) idx.splice(0, 1);                                // numerically stuck: drop a vertex
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

/** Clip polygon (array of [x, z, s, t]) against the half plane a*s + b*t + c >= 0. */
function clip(poly, a, b, c) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const fp = a * p[2] + b * p[3] + c, fq = a * q[2] + b * q[3] + c;
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) { const k = fp / (fp - fq); out.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k, p[3] + (q[3] - p[3]) * k]); }
  }
  return out;
}

// unit icospheres for tree crowns: [flat positions, triangle indices]
function icosphere(sub) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [-1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0, 0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1];
  let f = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
  for (let s = 0; s < sub; s++) {
    const nf = [], mid = new Map();
    const m = (a, b) => { const k = a < b ? a * 4096 + b : b * 4096 + a; let i = mid.get(k); if (i === undefined) { i = v.length / 3; v.push((v[a * 3] + v[b * 3]) / 2, (v[a * 3 + 1] + v[b * 3 + 1]) / 2, (v[a * 3 + 2] + v[b * 3 + 2]) / 2); mid.set(k, i); } return i; };
    for (let i = 0; i < f.length; i += 3) { const a = f[i], b = f[i + 1], c = f[i + 2], ab = m(a, b), bc = m(b, c), ca = m(c, a); nf.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca); }
    f = nf;
  }
  for (let i = 0; i < v.length; i += 3) { const l = Math.hypot(v[i], v[i + 1], v[i + 2]); v[i] /= l; v[i + 1] /= l; v[i + 2] /= l; }
  return [v, f];
}
const ICO = [icosphere(0), icosphere(1)];

const LEAF_TINTS = [0xffffff, 0xe2e8d4, 0xd2dcc4, 0xeee8c4, 0xc8d6c6, 0xe8dab0, 0xd8d0b8];
const ROOF_TINTS = [0xffffff, 0xf0e0d8, 0xe4d2c8, 0xfff0e0];
// procedural vegetation per land-use type: [grid cell (m), probability, tree kinds...]
const VEG = {
  [AREA.FOREST]: [6, 0.85, 0, 0, 1, 1, 0], [AREA.SCRUB]: [4, 0.5, 2, 2, 2, 3], [AREA.ORCHARD]: [8, 0.9, 3],
  [AREA.GARDEN]: [9, 0.55, 3, 2], [AREA.PARK]: [13, 0.6, 0], [AREA.RESIDENTIAL]: [11, 0.3, 3, 0, 2, 1],
  [AREA.CEMETERY]: [10, 0.5, 1, 0], [AREA.MEADOW]: [28, 0.25, 0, 3],
};
const VEG_NONE = [14, 0.22, 3, 0, 2];   // gardens between houses that have no explicit land use

// ------------------------------------------------------------------ mesh builder (module state, reset per chunk)
let cap, nv, ni, icap, P, NR, UV, INF, TIN, TL, IDX;
function meshReset() {
  cap = 8192; nv = 0; ni = 0; icap = 16384;
  P = new Float32Array(cap * 3); NR = new Int8Array(cap * 3); UV = new Float32Array(cap * 2);
  INF = new Float32Array(cap * 4); TIN = new Uint8Array(cap * 4); TL = new Uint8Array(cap * 4); IDX = new Uint32Array(icap);
}
function growV() {
  cap *= 2;
  const g = (A, n) => { const b = new A.constructor(cap * n); b.set(A); return b; };
  P = g(P, 3); NR = g(NR, 3); UV = g(UV, 2); INF = g(INF, 4); TIN = g(TIN, 4); TL = g(TL, 4);
}
/** add a vertex; (a, b, c, d) = (layer, mode, seed, storeys) or for terrain (0, TERRAIN, wx, wz) */
function V(x, y, z, nx, ny, nz, u, v, a, b, c, d, tint) {
  if (nv === cap) growV();
  const o = nv * 3, o4 = nv * 4;
  P[o] = x; P[o + 1] = y; P[o + 2] = z;
  NR[o] = nx * 127; NR[o + 1] = ny * 127; NR[o + 2] = nz * 127;
  UV[nv * 2] = u; UV[nv * 2 + 1] = v;
  INF[o4] = a; INF[o4 + 1] = b; INF[o4 + 2] = c; INF[o4 + 3] = d;
  TIN[o4] = tint >> 16; TIN[o4 + 1] = (tint >> 8) & 255; TIN[o4 + 2] = tint & 255;
  return nv++;
}
/** add a triangle; winding is fixed up so that it faces along vertex a's normal */
function tri(a, b, c) {
  if (ni + 3 > icap) { icap *= 2; const n = new Uint32Array(icap); n.set(IDX); IDX = n; }
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az, vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
  const d = (uy * vz - uz * vy) * NR[a * 3] + (uz * vx - ux * vz) * NR[a * 3 + 1] + (ux * vy - uy * vx) * NR[a * 3 + 2];
  IDX[ni++] = a; if (d >= 0) { IDX[ni++] = b; IDX[ni++] = c; } else { IDX[ni++] = c; IDX[ni++] = b; }
}
function quad(a, b, c, d) { tri(a, b, c); tri(a, c, d); }

/** Box with a (possibly rotated) rectangular footprint: centre, half sizes along (ax, az) and across, y range. */
function box(cx, cz, ax, az, hl, hw, y0, y1, layer, mode, tint, top = true) {
  const T = TILE[layer], px = -az, pz = ax;
  const c = [[cx - ax * hl - px * hw, cz - az * hl - pz * hw], [cx + ax * hl - px * hw, cz + az * hl - pz * hw], [cx + ax * hl + px * hw, cz + az * hl + pz * hw], [cx - ax * hl + px * hw, cz - az * hl + pz * hw]];
  for (let i = 0; i < 4; i++) {
    const p = c[i], q = c[(i + 1) % 4], dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1;
    const nx = dz / l, nz = -dx / l;                               // corners run counter-clockwise seen from above (x right, z down)
    const sgn = (p[0] + q[0] - 2 * cx) * nx + (p[1] + q[1] - 2 * cz) * nz >= 0 ? 1 : -1;
    const a = V(p[0], y0, p[1], nx * sgn, 0, nz * sgn, 0, y0 / T, layer, mode, 0, 0, tint), b2 = V(q[0], y0, q[1], nx * sgn, 0, nz * sgn, l / T, y0 / T, layer, mode, 0, 0, tint);
    const c2 = V(q[0], y1, q[1], nx * sgn, 0, nz * sgn, l / T, y1 / T, layer, mode, 0, 0, tint), d2 = V(p[0], y1, p[1], nx * sgn, 0, nz * sgn, 0, y1 / T, layer, mode, 0, 0, tint);
    quad(a, b2, c2, d2);
  }
  if (top) {
    const m = mode === MODE.FACADE || mode === MODE.GARAGE || mode === MODE.MONUMENT ? MODE.PLAIN : mode;
    const v4 = c.map((p) => V(p[0], y1, p[1], 0, 1, 0, p[0] / T, p[1] / T, layer, m, 0, 0, tint));
    quad(v4[0], v4[1], v4[2], v4[3]);
  }
}

// ------------------------------------------------------------------ chunk generation
export function generate(cx, cz, lod) {
  const v = LOD_VOXEL[lod], N = CHUNK, size = N * v;
  const x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size;
  if (x0 >= sizeX || z0 >= sizeZ || x1 <= 0 || z1 <= 0) return null;
  meshReset();
  const inChunk = (x, z) => x >= x0 && x < x1 && z >= z0 && z < z1;

  // ---- 1. classify the terrain vertices (one extra ring for normals)
  const M = N + 3, gx0 = x0 - v, gz0 = z0 - v, gx1 = gx0 + (M - 1) * v, gz1 = gz0 + (M - 1) * v, n2 = M * M;
  const hgt = new Float32Array(n2), lay = new Uint8Array(n2);
  const cls = new Uint8Array(n2);           // 0 land, 1 road, 2 sidewalk, 3 water, 4 rail, 5 building, 9 outside
  const atype = new Uint8Array(n2).fill(255);
  for (let j = 0, o = 0; j < M; j++) {
    const z = gz0 + j * v;
    for (let i = 0; i < M; i++, o++) {
      const x = gx0 + i * v;
      hgt[o] = elev(x, z);
      if (x < 0 || z < 0 || x > sizeX || z > sizeZ) cls[o] = 9;
    }
  }
  for (const ai of gather('areas', gx0, gz0, gx1, gz1)) {
    const a = world.areas[ai], t = a.t;
    if (a.bb[2] < gx0 || a.bb[0] > gx1 || a.bb[3] < gz0 || a.bb[1] > gz1) continue;
    raster(a.p, a.bb, gx0, gz0, v, M, M, (o) => { atype[o] = t; });
  }
  for (let o = 0; o < n2; o++) if (atype[o] === AREA.WATER && cls[o] === 0) cls[o] = 3;

  const wws = gather('waterways', gx0, gz0, gx1, gz1).map((i) => world.waterways[i]);
  const roads = gather('roads', gx0, gz0, gx1, gz1).map((i) => world.roads[i]);
  const rails = gather('rails', gx0, gz0, gx1, gz1).map((i) => world.rails[i]);
  const minHalf = lod === 0 ? 0 : v * 0.55;
  if (wws.length || roads.length || rails.length) {
    for (let j = 0, o = 0; j < M; j++) {
      const z = gz0 + j * v;
      for (let i = 0; i < M; i++, o++) {
        if (cls[o] === 9) continue;
        const x = gx0 + i * v;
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
          if (d <= half) { level = 2; roadElev = elev(hit[1], hit[2]); lay[o] = SURF[r.s]; }
          else if (r.sw && d <= half + 1.6 && lod < 2) { if (level < 2) { level = 1; roadElev = elev(hit[1], hit[2]); } }
          else if (r.c !== 'steps') {
            const out = d - half - (r.sw ? 1.6 : 0);
            if (out < nearOut) { nearOut = out; nearElev = elev(hit[1], hit[2]); }
          }
        }
        for (const r of rails) {
          if (x < r.bb[0] - 6 || x > r.bb[2] + 6 || z < r.bb[1] - 6 || z > r.bb[3] + 6) continue;
          const d = polylineDist(r, x, z);
          if (d <= 1.75 && level < 2) { level = 3; roadElev = elev(hit[1], hit[2]); lay[o] = L.BALLAST; }
          else if (d - 1.75 < nearOut) { nearOut = d - 1.75; nearElev = elev(hit[1], hit[2]); }
        }
        if (level === 2) { cls[o] = 1; hgt[o] = roadElev; }
        else if (level === 1) { cls[o] = 2; hgt[o] = roadElev + 0.1; lay[o] = L.PAVERS; }      // kerb
        else if (level === 3) { cls[o] = 4; hgt[o] = roadElev + 0.15; }
        else if (nearOut < 3.5) { const t = nearOut / 3.5; hgt[o] = nearElev * (1 - t) + hgt[o] * t; }   // soft shoulders
      }
    }
  }
  const bIds = gather('buildings', gx0, gz0, gx1, gz1);
  for (const bi of bIds) {
    const b = world.buildings[bi];
    if (b.bb[2] < gx0 || b.bb[0] > gx1 || b.bb[3] < gz0 || b.bb[1] > gz1) continue;
    raster(b.p, b.bb, gx0, gz0, v, M, M, (o) => { if (cls[o] !== 9) cls[o] = 5; });
  }
  for (let j = 0, o = 0; j < M; j++) for (let i = 0; i < M; i++, o++) {
    const c = cls[o];
    if (c === 1 || c === 2 || c === 4) continue;
    if (c === 3) { lay[o] = L.WATER; hgt[o] -= 0.45; continue; }
    if (c === 5) { lay[o] = L.GRAVEL; continue; }
    const a = atype[o];
    let layer = a === 255 ? L.GRASS : AREA_GROUND[a];
    if (a === AREA.GARDEN && lod < 2 && hash2(Math.floor((gx0 + i * v) / 3), Math.floor((gz0 + j * v) / 4), 5) < 0.3) layer = L.DIRT;   // vegetable beds
    lay[o] = layer;
  }

  // ---- 2. terrain mesh: one quad per cell, the four corner materials are blended in the shader
  const at = (i, k) => (k + 1) * M + (i + 1);
  const tv = (i, k, drop, wx, wz, l0, l1, l2, l3) => {
    const o = at(i, k);
    let nx = hgt[o - 1] - hgt[o + 1], nz = hgt[o - M] - hgt[o + M], ny = 2 * v;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const id = V(i * v, hgt[o] - drop, k * v, nx, ny, nz, x0 + i * v, z0 + k * v, 0, MODE.TERRAIN, wx, wz, 0xffffff);
    TL[id * 4] = l0; TL[id * 4 + 1] = l1; TL[id * 4 + 2] = l2; TL[id * 4 + 3] = l3;
    return id;
  };
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) {
    const o = at(i, k), c0 = cls[o], c1 = cls[o + 1], c2 = cls[o + M], c3 = cls[o + M + 1];
    if (c0 === 9 || c1 === 9 || c2 === 9 || c3 === 9) continue;
    if (c0 === 5 && c1 === 5 && c2 === 5 && c3 === 5) continue;          // hidden under a building
    const l0 = lay[o], l1 = lay[o + 1], l2 = lay[o + M], l3 = lay[o + M + 1];
    const a = tv(i, k, 0, 0, 0, l0, l1, l2, l3), b = tv(i + 1, k, 0, 1, 0, l0, l1, l2, l3);
    const c = tv(i + 1, k + 1, 0, 1, 1, l0, l1, l2, l3), d = tv(i, k + 1, 0, 0, 1, l0, l1, l2, l3);
    quad(a, d, c, b);
    // skirts along the chunk border hide the hairline gaps between levels of detail
    const skirt = (i0, k0, i1, k1, wa, wb, wc, wd) => {
      const p = tv(i0, k0, 0, wa, wb, l0, l1, l2, l3), q = tv(i1, k1, 0, wc, wd, l0, l1, l2, l3);
      const r = tv(i1, k1, 3 * v, wc, wd, l0, l1, l2, l3), s = tv(i0, k0, 3 * v, wa, wb, l0, l1, l2, l3);
      IDX[ni++] = p; IDX[ni++] = q; IDX[ni++] = r; IDX[ni++] = p; IDX[ni++] = r; IDX[ni++] = s;
      IDX[ni++] = p; IDX[ni++] = r; IDX[ni++] = q; IDX[ni++] = p; IDX[ni++] = s; IDX[ni++] = r;
    };
    if (ni + 64 > icap) { icap *= 2; const n = new Uint32Array(icap); n.set(IDX); IDX = n; }
    if (k === 0) skirt(i, k, i + 1, k, 0, 0, 1, 0);
    if (k === N - 1) skirt(i, k + 1, i + 1, k + 1, 0, 1, 1, 1);
    if (i === 0) skirt(i, k, i, k + 1, 0, 0, 0, 1);
    if (i === N - 1) skirt(i + 1, k, i + 1, k + 1, 1, 0, 1, 1);
  }
  /** ground height (with road levelling) at a point inside the chunk */
  const groundAt = (x, z) => {
    let fx = (x - gx0) / v, fz = (z - gz0) / v;
    fx = Math.min(M - 1.001, Math.max(0, fx)); fz = Math.min(M - 1.001, Math.max(0, fz));
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, o = iz * M + ix;
    return hgt[o] * (1 - tx) * (1 - tz) + hgt[o + 1] * tx * (1 - tz) + hgt[o + M] * (1 - tx) * tz + hgt[o + M + 1] * tx * tz;
  };
  const clsAt = (x, z) => cls[Math.min(M - 1, Math.max(0, Math.round((z - gz0) / v))) * M + Math.min(M - 1, Math.max(0, Math.round((x - gx0) / v)))];
  const X = (x) => x - x0, Z = (z) => z - z0;     // world -> chunk-local

  // ---- 3. buildings (each belongs to the chunk that contains its centre)
  const mine = [];
  for (const bi of gather('buildings', x0 - 60, z0 - 60, x1 + 60, z1 + 60)) {
    const b = world.buildings[bi];
    if (inChunk(b.ob[0], b.ob[1])) { mine.push(bi); building(b, bi); }
  }
  function building(b, bi) {
    const ob = b.ob, ax = ob[2], az = ob[3], hl = ob[4], hw = ob[5], seed = bi % 97;
    const base = b.b, wallH = Math.max(1.8, b.h - b.rh), eave = base + wallH;
    const S = (x, z) => -(x - ob[0]) * az + (z - ob[1]) * ax, Tt = (x, z) => (x - ob[0]) * ax + (z - ob[1]) * az;
    // facade
    let layer = L.PLASTER, mode = b.w ? MODE.FACADE : MODE.PLAIN, tint = b.ti, floors = Math.max(1, Math.round(wallH / 2.9));
    switch (b.st) {
      case STYLE.TIMBER: layer = L.TIMBER; break;
      case STYLE.STONE: layer = L.STONE; tint = 0xffffff; mode = b.w ? MODE.MONUMENT : MODE.PLAIN; floors = Math.max(1, Math.round(wallH / 6)); break;
      case STYLE.BRICK: layer = L.BRICK; tint = 0xffffff; break;
      case STYLE.CONCRETE: layer = L.METAL_PANEL; mode = MODE.PLAIN; tint = 0xffffff; break;
      case STYLE.WOODEN: layer = L.PLANKS; mode = MODE.PLAIN; tint = [0xffffff, 0xd8c8b0, 0xb8a890][seed % 3]; break;
      case STYLE.GARAGE: mode = MODE.GARAGE; break;
      case STYLE.MODERN: layer = L.MODERN; tint = 0xffffff; break;
    }
    const facade = mode === MODE.FACADE || mode === MODE.GARAGE || mode === MODE.MONUMENT;
    const TW = TILE[layer];
    // lines in (s, t) along which the roof changes slope: walls are split there so their tops follow the roof
    const c = hl - hw;
    const breaks = b.rh <= 0 ? [] : b.rs === ROOF.GABLED ? [[1, 0, 0]] : b.rs === ROOF.HIPPED ? [[1, 0, 0], [-1, 1, -c], [1, 1, -c], [-1, -1, -c], [1, -1, -c]] : [];
    for (let ri = 0; ri < b.p.length; ri++) {
      const ring = b.p[ri], n = ring.length / 2;
      let area = 0;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1]; }
      const out = (area > 0 ? 1 : -1) * (ri === 0 ? 1 : -1);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, px = ring[i * 2], pz = ring[i * 2 + 1], qx = ring[j * 2], qz = ring[j * 2 + 1];
        const dx = qx - px, dz = qz - pz, len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        const nx = dz / len * out, nz = -dx / len * out;
        const ks = [0, 1], sp = S(px, pz), tp = Tt(px, pz), sq = S(qx, qz), tq = Tt(qx, qz);
        for (const br of breaks) {
          const fp = br[0] * sp + br[1] * tp + br[2], fq = br[0] * sq + br[1] * tq + br[2];
          if ((fp > 0) !== (fq > 0) && Math.abs(fp - fq) > 1e-6) ks.push(fp / (fp - fq));
        }
        ks.sort((a, b2) => a - b2);
        const bays = Math.max(1, Math.round(len / 3.1)), plainWall = !facade || len < 2.2;
        const m = plainWall ? (facade ? MODE.PLAIN : mode) : mode, u0 = (ri * 64 + i) * 16;
        for (let q = 0; q + 1 < ks.length; q++) {
          const ka = ks[q], kb = ks[q + 1];
          if (kb - ka < 1e-4) continue;
          const xa = px + dx * ka, za = pz + dz * ka, xb = px + dx * kb, zb = pz + dz * kb;
          const ya = eave + roofH(b, sp + (sq - sp) * ka, tp + (tq - tp) * ka), yb = eave + roofH(b, sp + (sq - sp) * kb, tp + (tq - tp) * kb);
          const ua = plainWall ? len * ka / TW : u0 + ka * bays, ub = plainWall ? len * kb / TW : u0 + kb * bays;
          const vs = plainWall ? 1 / TW : floors / wallH, yBot = base - 5;
          const A = V(X(xa), yBot, Z(za), nx, 0, nz, ua, (yBot - base) * vs, layer, m, seed, floors, tint), B = V(X(xb), yBot, Z(zb), nx, 0, nz, ub, (yBot - base) * vs, layer, m, seed, floors, tint);
          const C = V(X(xb), yb, Z(zb), nx, 0, nz, ub, (yb - base) * vs, layer, m, seed, floors, tint), D = V(X(xa), ya, Z(za), nx, 0, nz, ua, (ya - base) * vs, layer, m, seed, floors, tint);
          quad(A, B, C, D);
        }
      }
    }
    // roof: split the footprint into its planar faces and triangulate each
    const rl = b.rm === 0 ? (b.st === STYLE.TIMBER || (b.st === STYLE.PLASTER && seed % 3 === 0) ? L.ROOF_OLD : L.ROOF_TILE) : [L.ROOF_TILE, L.ROOF_DARK, L.ROOF_FLAT, L.ROOF_METAL][b.rm];
    const rt = ROOF_TINTS[seed % 4], RT = TILE[rl], sf = Math.hypot(1, b.rh / hw);
    const outer = [];
    for (let i = 0; i < b.p[0].length; i += 2) outer.push([b.p[0][i], b.p[0][i + 1], S(b.p[0][i], b.p[0][i + 1]), Tt(b.p[0][i], b.p[0][i + 1])]);
    let faces;                                    // [half planes..., uv kind]
    if (b.rh <= 0 || b.rs === ROOF.FLAT) faces = [[[], 0]];
    else if (b.rs === ROOF.GABLED) faces = [[[[1, 0, 0]], 1], [[[-1, 0, 0]], 1]];
    else if (b.rs === ROOF.SKILLION) faces = [[[], 1]];
    else faces = [[[[1, 0, 0], [1, -1, c], [1, 1, c]], 1], [[[-1, 0, 0], [-1, -1, c], [-1, 1, c]], 1], [[[-1, 1, -c], [1, 1, -c]], 2], [[[-1, -1, -c], [1, -1, -c]], 2]];
    for (const [planes, kind] of faces) {
      let poly = outer;
      for (const pl of planes) { poly = clip(poly, pl[0], pl[1], pl[2]); if (poly.length < 3) break; }
      if (poly.length < 3) continue;
      const flat = [], ys = [];
      for (const p of poly) { flat.push(p[0], p[1]); ys.push(eave + roofH(b, p[2], p[3])); }
      const tris = triangulate(flat);
      if (!tris.length) continue;
      // face normal from the plane gradient
      let nx = 0, ny = 1, nz = 0;
      if (kind) {
        const mid = poly.reduce((a, p) => [a[0] + p[2] / poly.length, a[1] + p[3] / poly.length], [0, 0]);
        const e = 0.05, gs = (roofH(b, mid[0] + e, mid[1]) - roofH(b, mid[0] - e, mid[1])) / (2 * e), gt = (roofH(b, mid[0], mid[1] + e) - roofH(b, mid[0], mid[1] - e)) / (2 * e);
        const gx = -gs * az + gt * ax, gz = gs * ax + gt * az, l = Math.hypot(gx, 1, gz);
        nx = -gx / l; ny = 1 / l; nz = -gz / l;
      }
      const ids = poly.map((p, i) => {
        let u, vv;
        if (kind === 0) { u = p[0] / RT; vv = p[1] / RT; }
        else if (kind === 1) { u = p[3] / RT; vv = (hw - Math.abs(p[2])) * sf / RT; }
        else { u = p[2] / RT; vv = (hl - Math.abs(p[3])) * sf / RT; }
        return V(X(p[0]), ys[i], Z(p[1]), nx, ny, nz, u, vv, rl, MODE.PLAIN, 0, 0, rt);
      });
      for (let i = 0; i < tris.length; i += 3) tri(ids[tris[i]], ids[tris[i + 1]], ids[tris[i + 2]]);
    }
    // chimney
    if (lod < 2 && b.rs === ROOF.GABLED && b.rh > 1.6 && b.st !== STYLE.STONE && hash2(bi, 3, 11) < 0.75) {
      const t = (hash2(bi, 4, 11) - 0.5) * hl * 1.2, s = (hash2(bi, 5, 11) < 0.5 ? -1 : 1) * hw * 0.3;
      const wx = ob[0] + ax * t - az * s, wz = ob[1] + az * t + ax * s;
      box(X(wx), Z(wz), ax, az, 0.35, 0.3, eave + roofH(b, s, t) - 0.4, eave + b.rh + 0.7, L.BRICK, MODE.PLAIN, 0xd8c8c0);
    }
  }

  // ---- 4. walls, hedges, fences, rails, road markings: boxes swept along polylines
  /** walk a polyline in pieces of at most `step` metres; cb(ax, az, bx, bz, distanceAlong) for pieces whose middle is in this chunk */
  const sweep = (f, step, cb) => {
    const p = f.p;
    for (let j = 0; j + 3 < p.length; j += 2) {
      const ax = p[j], az = p[j + 1], dx = p[j + 2] - ax, dz = p[j + 3] - az, l = Math.hypot(dx, dz);
      if (l < 0.01) continue;
      if (Math.max(ax, ax + dx) < x0 || Math.min(ax, ax + dx) > x1 || Math.max(az, az + dz) < z0 || Math.min(az, az + dz) > z1) continue;
      const n = Math.max(1, Math.ceil(l / step));
      for (let q = 0; q < n; q++) {
        const ka = q / n, kb = (q + 1) / n, mx = ax + dx * (ka + kb) / 2, mz = az + dz * (ka + kb) / 2;
        if (inChunk(mx, mz)) cb(ax + dx * ka, az + dz * ka, ax + dx * kb, az + dz * kb, f.len[j / 2] + l * ka);
      }
    }
  };
  /** a wall segment whose top follows the terrain */
  const strip = (ax, az, bx, bz, half, h, layer, mode, tint, lift = 0) => {
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), nx = dz / l, nz = -dx / l, T = TILE[layer];
    const ya = groundAt(ax, az) + lift, yb = groundAt(bx, bz) + lift, bot = Math.min(ya, yb) - (lift ? 0 : 0.8);
    for (const sgn of [1, -1]) {
      const ox = nx * half * sgn, oz = nz * half * sgn;
      const A = V(X(ax + ox), bot, Z(az + oz), nx * sgn, 0, nz * sgn, 0, (bot - ya) / T, layer, mode, 0, 0, tint), B = V(X(bx + ox), bot, Z(bz + oz), nx * sgn, 0, nz * sgn, l / T, (bot - yb) / T, layer, mode, 0, 0, tint);
      const C = V(X(bx + ox), yb + h, Z(bz + oz), nx * sgn, 0, nz * sgn, l / T, h / T, layer, mode, 0, 0, tint), D = V(X(ax + ox), ya + h, Z(az + oz), nx * sgn, 0, nz * sgn, 0, h / T, layer, mode, 0, 0, tint);
      quad(A, B, C, D);
    }
    const A = V(X(ax + nx * half), ya + h, Z(az + nz * half), 0, 1, 0, 0, 0, layer, mode, 0, 0, tint), B = V(X(bx + nx * half), yb + h, Z(bz + nz * half), 0, 1, 0, l / T, 0, layer, mode, 0, 0, tint);
    const C = V(X(bx - nx * half), yb + h, Z(bz - nz * half), 0, 1, 0, l / T, 2 * half / T, layer, mode, 0, 0, tint), D = V(X(ax - nx * half), ya + h, Z(az - nz * half), 0, 1, 0, 0, 2 * half / T, layer, mode, 0, 0, tint);
    quad(A, B, C, D);
  };
  for (const bi of gather('barriers', x0 - 2, z0 - 2, x1 + 2, z1 + 2)) {
    const b = world.barriers[bi];
    if (b.t !== 1 && lod === 2) continue;
    if (b.t === 1) {
      sweep(b, 4, (ax, az, bx, bz, d) => {
        strip(ax, az, bx, bz, 0.8, 6.2, L.STONE, MODE.PLAIN, 0xffffff);
        if (lod === 0) {        // battlements
          const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), n = Math.max(1, Math.round(l / 2));
          for (let q = 0; q < n; q++) { const k = (q + 0.25) / n, k2 = (q + 0.75) / n; strip(ax + dx * k, az + dz * k, ax + dx * k2, az + dz * k2, 0.8, 0.9, L.STONE, MODE.PLAIN, 0xffffff, 6.2); }
        }
      });
    } else if (b.t === 0) sweep(b, 3, (ax, az, bx, bz) => strip(ax, az, bx, bz, 0.2, 1.3, L.STONE, MODE.PLAIN, 0xe8e4dc));
    else if (b.t === 2) sweep(b, 3, (ax, az, bx, bz) => strip(ax, az, bx, bz, 0.45, 1.5, L.HEDGE, MODE.FOLIAGE, 0xffffff));
    else if (lod === 0) sweep(b, 3, (ax, az, bx, bz) => strip(ax, az, bx, bz, 0.04, 1.0, L.PLANKS, MODE.PLAIN, 0xb8a890));
  }
  if (lod < 2) {
    for (const r of rails) {
      sweep(r, 2, (ax, az, bx, bz, d) => {
        const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), nx = dz / l, nz = -dx / l;
        for (const s of [-0.72, 0.72]) strip(ax + nx * s, az + nz * s, bx + nx * s, bz + nz * s, 0.04, 0.16, L.RAIL, MODE.PLAIN, 0xffffff, 0.02);
        if (lod === 0) {
          for (let q = Math.ceil(d / 0.65) * 0.65 - d; q < l; q += 0.65) {
            const mx = ax + dx * q / l, mz = az + dz * q / l, y = groundAt(mx, mz);
            box(X(mx), Z(mz), nx, nz, 1.25, 0.12, y - 0.1, y + 0.05, L.SLEEPER, MODE.PLAIN, 0xffffff);
          }
        }
      });
    }
    for (const r of roads) {
      if (!r.ml) continue;
      sweep(r, 1.5, (ax, az, bx, bz, d) => { if (((d + 0.75) % 9) < 4.5) strip(ax, az, bx, bz, 0.07, 0.035, L.PAINT, MODE.PLAIN, 0xffffff, 0.001); });
    }
    // mapped hedge areas
    for (const ai of gather('areas', x0, z0, x1, z1)) {
      const a = world.areas[ai];
      if (a.t !== AREA.HEDGE || !inChunk((a.bb[0] + a.bb[2]) / 2, (a.bb[1] + a.bb[3]) / 2)) continue;
      const ring = a.p[0], n = ring.length / 2;
      const ids = [];
      for (let i = 0; i < n; i++) ids.push(V(X(ring[i * 2]), elev(ring[i * 2], ring[i * 2 + 1]) + 1.5, Z(ring[i * 2 + 1]), 0, 1, 0, ring[i * 2] / 1.5, ring[i * 2 + 1] / 1.5, L.HEDGE, MODE.FOLIAGE, 0, 0, 0xffffff));
      const t3 = triangulate(ring);
      for (let i = 0; i < t3.length; i += 3) tri(ids[t3[i]], ids[t3[i + 1]], ids[t3[i + 2]]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, px = ring[i * 2], pz = ring[i * 2 + 1], qx = ring[j * 2], qz = ring[j * 2 + 1], l = Math.hypot(qx - px, qz - pz) || 1;
        const ya = elev(px, pz), yb = elev(qx, qz);
        for (const sg of [1, -1]) {
          const nx = (qz - pz) / l * sg, nz = -(qx - px) / l * sg;
          const A = V(X(px), ya - 0.5, Z(pz), nx, 0, nz, 0, 0, L.HEDGE, MODE.FOLIAGE, 0, 0, 0xffffff), B = V(X(qx), yb - 0.5, Z(qz), nx, 0, nz, l / 1.5, 0, L.HEDGE, MODE.FOLIAGE, 0, 0, 0xffffff);
          const C = V(X(qx), yb + 1.5, Z(qz), nx, 0, nz, l / 1.5, 1.33, L.HEDGE, MODE.FOLIAGE, 0, 0, 0xffffff), D = V(X(px), ya + 1.5, Z(pz), nx, 0, nz, 0, 1.33, L.HEDGE, MODE.FOLIAGE, 0, 0, 0xffffff);
          quad(A, B, C, D);
        }
      }
    }
  }

  // ---- 5. trees
  const trunks = [];
  const blob = (cxw, cy, czw, rx, ry, rz, layer, tint, seed, detail) => {
    const [vs, fs] = ICO[detail], T = TILE[layer], reps = Math.max(1, Math.round(2 * Math.PI * Math.max(rx, rz) / T)), vreps = Math.max(1, Math.round(Math.PI * ry / T));
    for (let f = 0; f < fs.length; f += 3) {
      const ids = [0, 0, 0], us = [0, 0, 0];
      for (let c = 0; c < 3; c++) us[c] = Math.atan2(vs[fs[f + c] * 3 + 2], vs[fs[f + c] * 3]) / (2 * Math.PI) + 0.5;
      const mx = Math.max(us[0], us[1], us[2]);
      for (let c = 0; c < 3; c++) {
        const vi = fs[f + c], dx = vs[vi * 3], dy = vs[vi * 3 + 1], dz = vs[vi * 3 + 2];
        const k = 0.8 + 0.4 * hash2(vi, seed, 31);                       // lumpy silhouette
        let u = us[c]; if (mx - u > 0.5) u += 1;
        const ny = dy * 0.75 + 0.25;
        ids[c] = V(X(cxw) + dx * rx * k, cy + dy * ry * k, Z(czw) + dz * rz * k, dx, ny, dz, u * reps, (Math.asin(Math.max(-1, Math.min(1, dy))) / Math.PI + 0.5) * vreps, layer, MODE.FOLIAGE, 0, 0, tint);
      }
      tri(ids[0], ids[1], ids[2]);
    }
  };
  const prism = (cxw, czw, y0, y1, r0, r1, sides, layer, mode, tint, capTop) => {
    const T = TILE[layer], ring = [];
    for (let i = 0; i <= sides; i++) {
      const a = i / sides * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a), sl = (r0 - r1) / Math.max(0.01, y1 - y0), nl = Math.hypot(1, sl);
      const A = V(X(cxw) + c * r0, y0, Z(czw) + s * r0, c / nl, sl / nl, s / nl, i / sides * Math.max(1, Math.round(6.28 * r0 / T)), y0 / T, layer, mode, 0, 0, tint);
      const B = V(X(cxw) + c * r1, y1, Z(czw) + s * r1, c / nl, sl / nl, s / nl, i / sides * Math.max(1, Math.round(6.28 * r0 / T)), y1 / T, layer, mode, 0, 0, tint);
      ring.push(A, B);
    }
    for (let i = 0; i < sides; i++) { tri(ring[i * 2], ring[i * 2 + 1], ring[i * 2 + 3]); tri(ring[i * 2], ring[i * 2 + 3], ring[i * 2 + 2]); }
    if (capTop) {
      const cidx = V(X(cxw), y1, Z(czw), 0, 1, 0, 0, 0, layer, mode, 0, 0, tint);
      for (let i = 0; i < sides; i++) { const a = i / sides * 2 * Math.PI, b2 = (i + 1) / sides * 2 * Math.PI; tri(cidx, V(X(cxw) + Math.cos(a) * r1, y1, Z(czw) + Math.sin(a) * r1, 0, 1, 0, Math.cos(a) * r1 / T, Math.sin(a) * r1 / T, layer, mode, 0, 0, tint), V(X(cxw) + Math.cos(b2) * r1, y1, Z(czw) + Math.sin(b2) * r1, 0, 1, 0, Math.cos(b2) * r1 / T, Math.sin(b2) * r1 / T, layer, mode, 0, 0, tint)); }
    }
  };
  const room = () => { if (ni + 4096 > icap) { icap *= 2; const n = new Uint32Array(icap); n.set(IDX); IDX = n; } };
  const tree = (tx, tz, kind, seed) => {
    if (kind === 2 && lod === 2) return;
    room();
    const r1 = hash2(seed, 1, 7), r2 = hash2(seed, 2, 7), r3 = hash2(seed, 3, 7);
    const gy = groundAt(tx, tz), tint = LEAF_TINTS[Math.floor(r3 * LEAF_TINTS.length)], det = lod === 0 ? 1 : 0;
    if (kind === 1) {                                              // conifer: stacked cones
      const h = 10 + 8 * r1, R = 1.9 + 1.0 * r2, tiers = lod === 0 ? 5 : lod === 1 ? 3 : 1;
      prism(tx, tz, gy - 0.5, gy + h * 0.5, 0.22, 0.1, lod === 0 ? 6 : 3, L.BARK, MODE.PLAIN, 0xffffff, false);
      for (let i = 0; i < tiers; i++) {
        const y0 = gy + 1.6 + (h - 1.6) * i / tiers * 0.82, y1 = Math.min(gy + h, y0 + (h - 1.6) / tiers * 1.7), r = R * (1 - i / tiers * 0.75);
        prism(tx, tz, y0, y1, r, 0.02, lod === 0 ? 9 : 6, L.CONIFER, MODE.FOLIAGE, tint, false);
      }
      trunks.push(tx, tz, 3);
    } else if (kind === 2) {                                       // bush
      const R = 0.7 + 0.6 * r2, h = 0.9 + 0.8 * r1;
      blob(tx, gy + h * 0.45, tz, R, h * 0.6, R * (0.8 + 0.4 * r3), L.HEDGE, tint, seed, det);
      trunks.push(tx, tz, 1.2);
    } else {
      const fruit = kind === 3, h = fruit ? 4.2 + 1.8 * r1 : 8 + 6 * r1, R = fruit ? 1.7 + 0.7 * r2 : 2.6 + 1.4 * r2;
      const layer = fruit && r3 < 0.25 ? L.BLOSSOM : L.LEAVES, cy = gy + h - R * 0.85;
      prism(tx, tz, gy - 0.5, cy, fruit ? 0.14 : 0.2 + R * 0.05, fruit ? 0.08 : 0.12, lod === 0 ? 7 : 4, L.BARK, MODE.PLAIN, 0xffffff, false);
      blob(tx, cy, tz, R * 0.78, R * 0.7, R * 0.78, layer, tint, seed, det);
      const n = lod === 0 ? 5 : lod === 1 ? 3 : 0;
      for (let i = 0; i < n; i++) {
        const a = i / n * 6.283 + r3 * 6, d = R * (0.42 + 0.2 * hash2(seed, i, 41)), rr = R * (0.5 + 0.22 * hash2(seed, i, 43));
        blob(tx + Math.cos(a) * d, cy + (hash2(seed, i, 47) - 0.45) * R * 0.7, tz + Math.sin(a) * d, rr, rr * 0.8, rr, layer, tint, seed + i * 13, det);
      }
      trunks.push(tx, tz, 3);
    }
  };
  const T = world.trees;
  for (const ti of gather('trees', x0, z0, x1, z1)) if (inChunk(T[ti], T[ti + 1])) tree(T[ti], T[ti + 1], 0, ti + 1000);
  const vegSizes = new Set([VEG_NONE[0]]);
  for (let o = 0; o < n2; o++) { const vg = VEG[atype[o]]; if (vg) vegSizes.add(vg[0]); }
  for (const S of vegSizes) {
    const ia = Math.floor(x0 / S), ib = Math.floor(x1 / S), ka = Math.floor(z0 / S), kb = Math.floor(z1 / S);
    for (let kk = ka; kk <= kb; kk++) for (let ii = ia; ii <= ib; ii++) {
      const tx = (ii + 0.15 + 0.7 * hash2(ii, kk, S)) * S, tz = (kk + 0.15 + 0.7 * hash2(ii, kk, S + 100)) * S;
      if (!inChunk(tx, tz)) continue;
      const gi = Math.round((tx - gx0) / v), gk = Math.round((tz - gz0) / v), o = gk * M + gi;
      if (cls[o] !== 0) continue;
      const rr = Math.max(1, Math.round(1.5 / v));
      if (cls[o - rr] === 5 || cls[o + rr] === 5 || cls[Math.max(0, o - rr * M)] === 5 || cls[Math.min(n2 - 1, o + rr * M)] === 5 || cls[o - rr] === 1 || cls[o + rr] === 1) continue;
      const vg = atype[o] === 255 ? VEG_NONE : VEG[atype[o]];
      if (!vg || vg[0] !== S) continue;
      if (hash2(ii, kk, S + 200) > vg[1]) continue;
      tree(tx, tz, vg[2 + Math.floor(hash2(ii, kk, S + 300) * (vg.length - 2))], ii * 7919 + kk * 104729 + S);
    }
  }

  // ---- 6. street furniture (finest level only)
  const blockers = [];
  if (lod === 0) {
    const Pp = world.props;
    for (const pi of gather('props', x0, z0, x1, z1)) {
      const t = Pp[pi], px = Pp[pi + 1], pz = Pp[pi + 2];
      if (!inChunk(px, pz) || clsAt(px, pz) === 5) continue;
      room();
      const g = groundAt(px, pz), a = hash2(pi, 1, 3) * 6.283, ax = Math.cos(a), az = Math.sin(a);
      if (t === 0) {                                               // street lamp
        prism(px, pz, g - 0.2, g + 4.6, 0.07, 0.05, 6, L.IRON, MODE.PLAIN, 0xffffff, false);
        prism(px, pz, g + 4.6, g + 4.75, 0.12, 0.2, 6, L.IRON, MODE.PLAIN, 0xffffff, false);
        prism(px, pz, g + 4.75, g + 5.1, 0.2, 0.13, 6, L.LIGHT, MODE.GLOW, 0xffffff, true);
        prism(px, pz, g + 5.1, g + 5.22, 0.24, 0.02, 6, L.IRON, MODE.PLAIN, 0xffffff, false);
        blockers.push(px, pz, 0.2, 5);
      } else if (t === 1) {                                        // bench
        box(X(px), Z(pz), ax, az, 0.8, 0.22, g + 0.4, g + 0.46, L.PLANKS, MODE.PLAIN, 0xc8a878);
        box(X(px - az * 0.24), Z(pz + ax * 0.24), ax, az, 0.8, 0.03, g + 0.46, g + 0.9, L.PLANKS, MODE.PLAIN, 0xc8a878);
        for (const s of [-0.65, 0.65]) box(X(px + ax * s), Z(pz + az * s), ax, az, 0.04, 0.2, g - 0.1, g + 0.4, L.IRON, MODE.PLAIN, 0xffffff, false);
        blockers.push(px, pz, 0.6, 0.9);
      } else if (t === 2) {                                        // fountain: octagonal basin, column, bowl
        const R = 2.1;
        for (let i = 0; i < 8; i++) { const a0 = i / 8 * 6.283, a1 = (i + 1) / 8 * 6.283; const bx0 = px + Math.cos(a0) * R, bz0 = pz + Math.sin(a0) * R, bx1 = px + Math.cos(a1) * R, bz1 = pz + Math.sin(a1) * R, mx = (bx0 + bx1) / 2, mz = (bz0 + bz1) / 2, l = Math.hypot(bx1 - bx0, bz1 - bz0); box(X(mx), Z(mz), (bx1 - bx0) / l, (bz1 - bz0) / l, l / 2 + 0.1, 0.16, g - 0.3, g + 0.75, L.STONE, MODE.PLAIN, 0xf0e8e0); }
        prism(px, pz, g + 0.55, g + 0.56, R, R - 0.05, 8, L.WATER, MODE.WATER, 0xffffff, true);
        prism(px, pz, g, g + 2.4, 0.3, 0.2, 8, L.STONE, MODE.PLAIN, 0xf0e8e0, true);
        prism(px, pz, g + 1.5, g + 1.75, 0.3, 0.8, 8, L.STONE, MODE.PLAIN, 0xf0e8e0, true);
        prism(px, pz, g + 2.4, g + 3.3, 0.14, 0.1, 6, L.BRONZE, MODE.PLAIN, 0xffffff, true);
        blockers.push(px, pz, R + 0.2, 0.8);
      } else if (t === 3) {                                        // monument: stepped plinth and a bronze figure
        box(X(px), Z(pz), ax, az, 1.1, 1.1, g - 0.3, g + 0.35, L.STONE, MODE.PLAIN, 0xf0e8e0);
        box(X(px), Z(pz), ax, az, 0.7, 0.7, g + 0.35, g + 2.1, L.STONE, MODE.PLAIN, 0xf0e8e0);
        box(X(px), Z(pz), ax, az, 0.8, 0.8, g + 2.1, g + 2.3, L.STONE, MODE.PLAIN, 0xf0e8e0);
        prism(px, pz, g + 2.3, g + 3.5, 0.3, 0.2, 7, L.BRONZE, MODE.PLAIN, 0xffffff, true);
        prism(px, pz, g + 3.5, g + 3.95, 0.24, 0.17, 7, L.BRONZE, MODE.PLAIN, 0xffffff, true);
        blob(px, g + 4.12, pz, 0.16, 0.19, 0.16, L.BRONZE, 0xffffff, pi, 0);
        blockers.push(px, pz, 1.2, 3);
      } else if (t === 4) {                                        // post box
        box(X(px), Z(pz), ax, az, 0.04, 0.04, g - 0.1, g + 0.9, L.IRON, MODE.PLAIN, 0xffffff, false);
        box(X(px), Z(pz), ax, az, 0.24, 0.16, g + 0.9, g + 1.5, L.YELLOW, MODE.PLAIN, 0xffffff);
        blockers.push(px, pz, 0.25, 1.5);
      } else if (t === 5) {                                        // bus stop sign
        prism(px, pz, g - 0.1, g + 2.6, 0.035, 0.035, 5, L.IRON, MODE.PLAIN, 0xffffff, false);
        box(X(px), Z(pz), ax, az, 0.24, 0.02, g + 2.15, g + 2.65, L.YELLOW, MODE.PLAIN, 0xffffff);
      }
    }
  }

  // ---- 7. walkable surface for player collision (finest level only): one height per half-metre column
  let top = null;
  if (lod === 0) {
    top = new Float32Array(N * N);
    for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) {
      const o = at(i, k);
      top[k * N + i] = cls[o] === 9 ? 1e4 : (hgt[o] + hgt[o + 1] + hgt[o + M] + hgt[o + M + 1]) / 4;
    }
    const cx0 = x0 + v / 2, cz0 = z0 + v / 2;
    for (const bi of bIds) {
      const b = world.buildings[bi], ob = b.ob;
      if (b.bb[2] < x0 || b.bb[0] > x1 || b.bb[3] < z0 || b.bb[1] > z1) continue;
      raster(b.p, b.bb, cx0, cz0, v, N, N, (o) => {
        const x = cx0 + (o % N) * v, z = cz0 + Math.floor(o / N) * v;
        const s = -(x - ob[0]) * ob[3] + (z - ob[1]) * ob[2], t = (x - ob[0]) * ob[2] + (z - ob[1]) * ob[3];
        top[o] = b.b + Math.max(1.8, b.h - b.rh) + roofH(b, s, t);
      });
    }
    const stamp = (x, z, r, h) => {
      const i0 = Math.max(0, Math.floor((x - r - x0) / v)), i1 = Math.min(N - 1, Math.floor((x + r - x0) / v)), k0 = Math.max(0, Math.floor((z - r - z0) / v)), k1 = Math.min(N - 1, Math.floor((z + r - z0) / v));
      for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) top[k * N + i] += h;
    };
    for (let i = 0; i < trunks.length; i += 3) stamp(trunks[i], trunks[i + 1], 0.2, trunks[i + 2]);
    for (let i = 0; i < blockers.length; i += 4) stamp(blockers[i], blockers[i + 1], blockers[i + 2], blockers[i + 3]);
    const bars = gather('barriers', x0 - 2, z0 - 2, x1 + 2, z1 + 2).map((i) => world.barriers[i]);
    if (bars.length) {
      for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) {
        const x = cx0 + i * v, z = cz0 + k * v, c = cls[at(i, k)];
        if (c === 1 || c === 5) continue;                          // gates: roads pass through walls
        for (const b of bars) {
          const half = b.t === 1 ? 0.9 : b.t === 2 ? 0.5 : 0.3;
          if (x < b.bb[0] - half || x > b.bb[2] + half || z < b.bb[1] - half || z > b.bb[3] + half) continue;
          if (polylineDist(b, x, z) <= half) { top[k * N + i] += b.t === 1 ? 7 : b.t === 3 ? 1 : 1.4; break; }
        }
      }
    }
  }

  // bounds (models may stick out of the chunk square)
  let ax = 1e9, ay = 1e9, az = 1e9, bx = -1e9, by = -1e9, bz = -1e9;
  for (let i = 0; i < nv * 3; i += 3) {
    if (P[i] < ax) ax = P[i]; if (P[i] > bx) bx = P[i];
    if (P[i + 1] < ay) ay = P[i + 1]; if (P[i + 1] > by) by = P[i + 1];
    if (P[i + 2] < az) az = P[i + 2]; if (P[i + 2] > bz) bz = P[i + 2];
  }
  if (!nv) return { empty: true, top };
  return {
    pos: P.slice(0, nv * 3), nor: NR.slice(0, nv * 3), uvs: UV.slice(0, nv * 2), inf: INF.slice(0, nv * 4),
    tin: TIN.slice(0, nv * 4), tl: TL.slice(0, nv * 4), idx: IDX.slice(0, ni), top, bounds: [ax, ay, az, bx, by, bz],
  };
}
