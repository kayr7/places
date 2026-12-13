// Procedurally painted texture array (no external image files). Every layer is S x S pixels.
// Alpha channel is used as a material mask: 1 = paintable surface (takes the building tint),
// ~0.5 = fixed colour (frames, timber, doors), 0 = window glass (glows at night).
import * as THREE from 'three';
import { L, LAYER_COUNT } from './materials.js';

const S = 128;

function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// tileable value noise
function makeNoise(seed, period) {
  const r = rng(seed), g = new Float32Array(period * period);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = ((xi % period) + period) % period, b = (a + 1) % period, c = ((yi % period) + period) % period, d = (c + 1) % period;
    return (g[c * period + a] * (1 - sx) + g[c * period + b] * sx) * (1 - sy) + (g[d * period + a] * (1 - sx) + g[d * period + b] * sx) * sy;
  };
}
function fbm(seed, base = 4, oct = 4) {
  const ns = []; for (let o = 0; o < oct; o++) ns.push(makeNoise(seed + o * 31, base << o));
  return (u, v) => { let s = 0, a = 0.5, t = 0; for (let o = 0; o < oct; o++) { s += a * ns[o](u * (base << o), v * (base << o)); t += a; a *= 0.5; } return s / t; };
}

const hex = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
// Facade layers are painted twice: once for colour and once (MASK = true) for the material mask.
let MASK = false;
const FIXED = -1;     // "alpha" for parts that keep their own colour (frames, timber, doors)
const css = (c, a = 1) => (a === FIXED
  ? (MASK ? 'rgb(128,128,128)' : `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`)
  : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`);
const maskBase = (ctx) => { if (MASK) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S); } return MASK; };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (a, f) => [a[0] * f, a[1] * f, a[2] * f];

function canvas() {
  const c = document.createElement('canvas'); c.width = c.height = S;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}

/** Fill with noisy colour: colour = mix(c1, c2, fbm) * grain */
function noiseFill(ctx, c1, c2, seed, { base = 4, grain = 0.08, oct = 4 } = {}) {
  if (maskBase(ctx)) return;
  const img = ctx.createImageData(S, S), d = img.data, f = fbm(seed, base, oct), r = rng(seed + 99);
  for (let y = 0, o = 0; y < S; y++) for (let x = 0; x < S; x++, o += 4) {
    const t = Math.min(1, Math.max(0, (f(x / S, y / S) - 0.25) * 2)), g = 1 + (r() - 0.5) * 2 * grain;
    d[o] = (c1[0] + (c2[0] - c1[0]) * t) * g; d[o + 1] = (c1[1] + (c2[1] - c1[1]) * t) * g; d[o + 2] = (c1[2] + (c2[2] - c1[2]) * t) * g; d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
/** draw something at (x, y) and at its wrapped copies so the texture tiles seamlessly */
function wrap(x, y, m, fn) {
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const X = x + dx * S, Y = y + dy * S;
    if (X > -m && X < S + m && Y > -m && Y < S + m) fn(X, Y);
  }
}
function speckle(ctx, n, seed, colours, r0, r1, alpha = 1) {
  if (MASK) return;
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const x = r() * S, y = r() * S, rad = r0 + r() * (r1 - r0), c = colours[(r() * colours.length) | 0], rot = r() * 3.14, sq = 0.6 + r() * 0.4;
    ctx.fillStyle = css(c, alpha);
    wrap(x, y, rad + 1, (X, Y) => { ctx.beginPath(); ctx.ellipse(X, Y, rad, rad * sq, rot, 0, 6.3); ctx.fill(); });
  }
}
function strokes(ctx, n, seed, colours, len, width, alpha, angle = null) {
  if (MASK) return;
  const r = rng(seed);
  ctx.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const x = r() * S, y = r() * S, a = angle === null ? r() * 6.3 : angle + (r() - 0.5) * 0.7, l = len * (0.5 + r());
    ctx.strokeStyle = css(colours[(r() * colours.length) | 0], alpha); ctx.lineWidth = width * (0.6 + r() * 0.8);
    wrap(x, y, l + 1, (X, Y) => { ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X + Math.cos(a) * l, Y + Math.sin(a) * l); ctx.stroke(); });
  }
}

// ------------------------------------------------------------------ ground
function grass(ctx, seed, dark, light, flowers) {
  noiseFill(ctx, dark, light, seed, { base: 3, grain: 0.1 });
  strokes(ctx, 1400, seed + 1, [mul(light, 1.15), mul(dark, 0.8), mix(dark, light, 0.5), mul(light, 1.3)], 4, 1, 0.55, -1.57);
  if (flowers) speckle(ctx, flowers, seed + 2, [[250, 250, 235], [245, 215, 70], [250, 240, 140], [190, 150, 210]], 0.6, 1.1, 0.9);
}
function stones(ctx, seed, bg, colours, n, r0, r1) {
  noiseFill(ctx, bg, mul(bg, 1.25), seed, { base: 8, grain: 0.15 });
  speckle(ctx, n, seed + 1, colours.map((c) => mul(c, 0.72)), r0 + 0.4, r1 + 0.4);       // shadows
  const r = rng(seed + 1);
  for (let i = 0; i < n; i++) {      // same positions, lit top
    const x = r() * S, y = r() * S, rad = r0 + r() * (r1 - r0), c = colours[(r() * colours.length) | 0], rot = r() * 3.14, sq = 0.6 + r() * 0.4;
    ctx.fillStyle = css(mul(c, 0.9 + r() * 0.25));
    wrap(x - 0.5, y - 0.6, rad + 1, (X, Y) => { ctx.beginPath(); ctx.ellipse(X, Y, rad * 0.85, rad * sq * 0.85, rot, 0, 6.3); ctx.fill(); });
  }
}
function bond(ctx, seed, { rows, cols, joint, jointW, colours, vary = 0.12, offset = 0.5, round = 0, bevel = true }) {
  if (maskBase(ctx)) return;
  const r = rng(seed), bw = S / cols, bh = S / rows;
  ctx.fillStyle = css(joint); ctx.fillRect(0, 0, S, S);
  for (let j = 0; j < rows; j++) for (let i = -1; i < cols; i++) {
    const x = (i + ((j % 2) ? offset : 0)) * bw, y = j * bh, c = mul(colours[(r() * colours.length) | 0], 1 - vary + r() * 2 * vary);
    const draw = (X) => {
      ctx.fillStyle = css(c);
      if (round) { ctx.beginPath(); ctx.roundRect(X + jointW / 2, y + jointW / 2, bw - jointW, bh - jointW, round); ctx.fill(); }
      else ctx.fillRect(X + jointW / 2, y + jointW / 2, bw - jointW, bh - jointW);
      if (bevel) {
        ctx.fillStyle = 'rgba(255,255,255,0.13)'; ctx.fillRect(X + jointW / 2, y + jointW / 2, bw - jointW, 1);
        ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.fillRect(X + jointW / 2, y + bh - jointW / 2 - 1, bw - jointW, 1);
      }
    };
    draw(x); if (x + bw > S) draw(x - S);
  }
}
function grain(ctx, seed, amount) {
  if (MASK) return;
  const img = ctx.getImageData(0, 0, S, S), d = img.data, r = rng(seed), f = fbm(seed + 5, 3, 3);
  for (let y = 0, o = 0; y < S; y++) for (let x = 0; x < S; x++, o += 4) {
    const g = 1 + (r() - 0.5) * amount + (f(x / S, y / S) - 0.5) * amount * 1.5;
    d[o] *= g; d[o + 1] *= g; d[o + 2] *= g;
  }
  ctx.putImageData(img, 0, 0);
}

// ------------------------------------------------------------------ facades (tile = 3 m x 3 m, 128 px)
const M = S / 3;      // pixels per metre
/** rectangle in metres from the bottom-left of the tile */
function rectM(ctx, x, y, w, h) { ctx.fillRect(x * M, S - (y + h) * M, w * M, h * M); }

function glassPane(ctx, x, y, w, h) {
  const X = x * M, Y = S - (y + h) * M, W = w * M, Hh = h * M;
  if (MASK) { ctx.fillStyle = '#000'; ctx.fillRect(X, Y, W, Hh); return; }
  const g = ctx.createLinearGradient(X, Y, X + W, Y + Hh);
  g.addColorStop(0, 'rgb(104,132,158)'); g.addColorStop(0.45, 'rgb(40,58,78)'); g.addColorStop(1, 'rgb(74,100,124)');
  ctx.fillStyle = g; ctx.fillRect(X, Y, W, Hh);
  ctx.fillStyle = 'rgba(200,220,235,0.22)';      // reflection streak
  ctx.beginPath(); ctx.moveTo(X + W * 0.15, Y + Hh); ctx.lineTo(X + W * 0.55, Y); ctx.lineTo(X + W * 0.8, Y); ctx.lineTo(X + W * 0.4, Y + Hh); ctx.fill();
}
function window1(ctx, { x = 0.95, y = 0.95, w = 1.1, h = 1.35, frame = [245, 245, 240], shutters = null, sill = [200, 196, 188], lintel = null, arch = false }) {
  if (lintel) { ctx.fillStyle = css(lintel, FIXED); rectM(ctx, x - 0.12, y + h, w + 0.24, 0.2); }
  ctx.fillStyle = css(sill, FIXED); rectM(ctx, x - 0.1, y - 0.09, w + 0.2, 0.09);
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; rectM(ctx, x - 0.1, y - 0.13, w + 0.2, 0.04);
  ctx.fillStyle = css(frame, FIXED); rectM(ctx, x, y, w, h);
  const f = 0.07, pw = (w - 3 * f) / 2;
  glassPane(ctx, x + f, y + f, pw, h - 2 * f); glassPane(ctx, x + 2 * f + pw, y + f, pw, h - 2 * f);
  ctx.fillStyle = css(frame, FIXED); rectM(ctx, x + f, y + h * 0.66, w - 2 * f, 0.04);
  if (shutters) {
    for (const sx of [x - 0.5, x + w + 0.02]) {
      ctx.fillStyle = css(shutters, FIXED); rectM(ctx, sx, y, 0.48, h);
      ctx.fillStyle = css(mul(shutters, 0.75), FIXED);
      for (let s = 0.08; s < h - 0.05; s += 0.11) rectM(ctx, sx + 0.05, y + s, 0.38, 0.035);
    }
  }
  if (arch) { ctx.fillStyle = css(sill, FIXED); rectM(ctx, x - 0.1, y + h, w + 0.2, 0.1); }
}
function door1(ctx, { x = 1.0, w = 1.0, h = 2.1, colour = [96, 62, 38], frame = [225, 220, 210], glass = false }) {
  ctx.fillStyle = css(frame, FIXED); rectM(ctx, x - 0.1, 0, w + 0.2, h + 0.1);
  ctx.fillStyle = css(colour, FIXED); rectM(ctx, x, 0, w, h);
  ctx.fillStyle = css(mul(colour, 0.78), FIXED);
  rectM(ctx, x + 0.12, 0.15, w - 0.24, 0.75); rectM(ctx, x + 0.12, 1.05, w - 0.24, glass ? 0.2 : 0.85);
  if (glass) glassPane(ctx, x + 0.15, 1.3, w - 0.3, 0.65);
  ctx.fillStyle = css([210, 190, 120], FIXED); rectM(ctx, x + w - 0.2, 0.95, 0.07, 0.12);
  ctx.fillStyle = css([150, 146, 140], FIXED); rectM(ctx, x - 0.25, 0, w + 0.5, 0.1);
}

function plasterBase(ctx, seed) {
  noiseFill(ctx, [226, 224, 218], [247, 246, 241], seed, { base: 3, grain: 0.035 });
  // dirt streaks near the ground & subtle storey line
  const g = ctx.createLinearGradient(0, S - 0.5 * M, 0, S); g.addColorStop(0, 'rgba(120,110,95,0)'); g.addColorStop(1, 'rgba(120,110,95,0.10)');
  ctx.fillStyle = g; ctx.fillRect(0, S - 0.5 * M, S, 0.5 * M);
}
function timberBase(ctx, seed, withWindow) {
  noiseFill(ctx, [232, 226, 212], [250, 246, 236], seed, { base: 3, grain: 0.04 });
  const beam = (c) => css(c, FIXED), r = rng(seed), b = 0.16;
  const wood = () => mul([104, 68, 44], 0.88 + r() * 0.24);
  // sill + top plate (storey lines), posts at the bay edges
  ctx.fillStyle = beam(wood()); rectM(ctx, 0, 0, 3, b);
  ctx.fillStyle = beam(wood()); rectM(ctx, 0, 3 - b * 0.9, 3, b * 0.9);
  ctx.fillStyle = beam(wood()); rectM(ctx, 0, 0, b / 2, 3); rectM(ctx, 3 - b / 2, 0, b / 2, 3);
  ctx.fillStyle = beam(wood()); rectM(ctx, 0.78, 0, b * 0.8, 3); rectM(ctx, 2.06, 0, b * 0.8, 3);
  // rails above and below the window opening
  ctx.fillStyle = beam(wood()); rectM(ctx, 0.78, 0.82, 1.44, b * 0.7); rectM(ctx, 0.78, 2.32, 1.44, b * 0.7);
  // diagonal braces in the side panels
  ctx.strokeStyle = beam(wood()); ctx.lineWidth = b * 0.75 * M; ctx.lineCap = 'butt';
  ctx.beginPath(); ctx.moveTo(0.1 * M, S - 0.2 * M); ctx.lineTo(0.8 * M, S - 1.9 * M); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(2.9 * M, S - 0.2 * M); ctx.lineTo(2.2 * M, S - 1.9 * M); ctx.stroke();
  if (!withWindow) {  // St Andrew's cross in the middle panel
    ctx.beginPath(); ctx.moveTo(0.95 * M, S - 0.95 * M); ctx.lineTo(2.05 * M, S - 2.3 * M); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(2.05 * M, S - 0.95 * M); ctx.lineTo(0.95 * M, S - 2.3 * M); ctx.stroke();
  }
}
function ashlar(ctx, seed) {
  bond(ctx, seed, { rows: 6, cols: 3, joint: [120, 104, 86], jointW: 1.6, vary: 0.1,
    colours: [[196, 164, 122], [186, 150, 110], [204, 176, 136], [178, 138, 104], [190, 158, 124]] });
  grain(ctx, seed + 3, 0.22);
}
function bricks(ctx, seed) {
  bond(ctx, seed, { rows: 16, cols: 6, joint: [176, 168, 154], jointW: 1.2, vary: 0.14,
    colours: [[150, 70, 52], [140, 62, 48], [162, 82, 58], [128, 58, 46], [156, 92, 70]] });
  grain(ctx, seed + 3, 0.14);
}
function modernPanel(ctx, seed) {
  noiseFill(ctx, [198, 202, 204], [214, 217, 219], seed, { base: 2, grain: 0.02 });
  ctx.fillStyle = 'rgba(90,96,100,0.5)';
  for (const x of [0, 1.5]) rectM(ctx, x, 0, 0.03, 3);
  rectM(ctx, 0, 0, 3, 0.03); rectM(ctx, 0, 1.5, 3, 0.03);
}

// ------------------------------------------------------------------ roofs
function roofTiles(ctx, seed, colours, dark) {
  const r = rng(seed), rows = 8, cols = 10, tw = S / cols, th = S / rows;
  ctx.fillStyle = css(mul(colours[0], 0.5)); ctx.fillRect(0, 0, S, S);
  for (let j = rows; j >= -1; j--) for (let i = -1; i <= cols; i++) {
    const x = (i + (j % 2 ? 0.5 : 0)) * tw, y = j * th, c = mul(colours[(r() * colours.length) | 0], 0.85 + r() * 0.3);
    ctx.fillStyle = css(c);
    ctx.beginPath(); ctx.moveTo(x + 0.6, y - 2); ctx.lineTo(x + tw - 0.6, y - 2); ctx.lineTo(x + tw - 0.6, y + th * 0.7);
    ctx.quadraticCurveTo(x + tw / 2, y + th * 1.25, x + 0.6, y + th * 0.7); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = `rgba(0,0,0,${dark ? 0.45 : 0.3})`; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x + tw - 0.6, y + th * 0.7); ctx.quadraticCurveTo(x + tw / 2, y + th * 1.25, x + 0.6, y + th * 0.7); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(x + 1.5, y, tw * 0.3, th * 0.7);
  }
  grain(ctx, seed + 1, 0.2);
  speckle(ctx, 14, seed + 2, dark ? [[90, 100, 80]] : [[110, 110, 70], [70, 60, 50]], 1.5, 4, 0.16);       // moss & weathering
}

// ------------------------------------------------------------------ foliage
function leaves(ctx, seed, bg, colours, r0, r1, n) {
  ctx.fillStyle = css(bg); ctx.fillRect(0, 0, S, S);
  const r = rng(seed);
  for (let pass = 0; pass < 3; pass++) {
    const f = 0.62 + pass * 0.22;
    for (let i = 0; i < n; i++) {
      const x = r() * S, y = r() * S, rad = r0 + r() * (r1 - r0), c = mul(colours[(r() * colours.length) | 0], f * (0.9 + r() * 0.25)), rot = r() * 3.14;
      ctx.fillStyle = css(c);
      wrap(x, y, rad + 1, (X, Y) => { ctx.beginPath(); ctx.ellipse(X, Y, rad, rad * 0.55, rot, 0, 6.3); ctx.fill(); });
    }
  }
}

// ------------------------------------------------------------------ all layers
const PAINT = {
  [L.GRASS]: (c) => grass(c, 1, [70, 96, 44], [104, 126, 60], 0),
  [L.MEADOW]: (c) => grass(c, 2, [98, 112, 52], [142, 148, 74], 46),
  [L.FARMLAND]: (c) => {
    noiseFill(c, [112, 84, 54], [146, 112, 74], 3, { base: 4, grain: 0.12 });
    for (let i = 0; i < 8; i++) {
      const g = c.createLinearGradient(i * 16, 0, i * 16 + 16, 0);
      g.addColorStop(0, 'rgba(40,24,10,0.34)'); g.addColorStop(0.5, 'rgba(255,230,190,0.12)'); g.addColorStop(1, 'rgba(40,24,10,0.34)');
      c.fillStyle = g; c.fillRect(i * 16, 0, 16, S);
    }
    speckle(c, 160, 4, [[84, 122, 46], [104, 140, 58]], 0.8, 1.6, 0.8);
  },
  [L.FOREST]: (c) => {
    noiseFill(c, [66, 52, 34], [98, 80, 50], 5, { base: 4, grain: 0.14 });
    speckle(c, 420, 6, [[124, 92, 50], [92, 66, 38], [140, 112, 60], [70, 84, 40], [52, 40, 28]], 1, 2.6, 0.85);
    strokes(c, 90, 7, [[56, 40, 26], [120, 100, 70]], 6, 1, 0.8);
    speckle(c, 50, 8, [[60, 100, 40], [76, 116, 48]], 1, 3, 0.7);
  },
  [L.DIRT]: (c) => { noiseFill(c, [108, 84, 58], [146, 118, 84], 9, { base: 4, grain: 0.12 }); speckle(c, 130, 10, [[90, 70, 50], [160, 140, 110], [120, 100, 80]], 0.6, 1.8, 0.7); },
  [L.SAND]: (c) => { noiseFill(c, [206, 184, 132], [230, 212, 164], 11, { base: 5, grain: 0.09 }); speckle(c, 120, 12, [[180, 160, 110], [240, 228, 190]], 0.4, 1, 0.6); },
  [L.GRAVEL]: (c) => stones(c, 13, [104, 98, 88], [[168, 162, 150], [146, 138, 124], [190, 184, 172], [128, 122, 112], [176, 160, 136]], 900, 1.2, 2.6),
  [L.ASPHALT]: (c) => {
    noiseFill(c, [56, 57, 60], [76, 77, 80], 15, { base: 3, grain: 0.16 });
    speckle(c, 700, 16, [[98, 98, 100], [40, 40, 42], [112, 110, 106]], 0.3, 0.8, 0.6);
    strokes(c, 5, 17, [[30, 30, 32]], 26, 0.8, 0.55);
  },
  [L.PAVERS]: (c) => { bond(c, 18, { rows: 16, cols: 8, joint: [96, 92, 86], jointW: 1.3, vary: 0.1, colours: [[168, 162, 154], [154, 148, 140], [176, 168, 156], [160, 150, 144], [172, 158, 148]] }); grain(c, 19, 0.16); },
  [L.COBBLE]: (c) => { bond(c, 20, { rows: 14, cols: 12, joint: [92, 86, 78], jointW: 2.0, vary: 0.16, round: 2.6, colours: [[150, 140, 128], [132, 124, 116], [164, 150, 134], [120, 112, 106], [158, 138, 122], [140, 134, 130]] }); grain(c, 21, 0.2); },
  [L.STEPS]: (c) => {
    noiseFill(c, [150, 146, 138], [178, 174, 166], 22, { base: 5, grain: 0.1 });
    c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(0, S / 2 - 3, S, 3); c.fillRect(0, S - 3, S, 3);
    c.fillStyle = 'rgba(255,255,255,0.2)'; c.fillRect(0, 0, S, 3); c.fillRect(0, S / 2, S, 3);
  },
  [L.WATER]: (c) => {
    noiseFill(c, [38, 82, 98], [64, 118, 132], 23, { base: 3, grain: 0.03 });
    strokes(c, 70, 24, [[150, 196, 206], [110, 164, 180]], 9, 1.1, 0.4, 0.1);
    strokes(c, 40, 25, [[22, 56, 70]], 12, 1.4, 0.4, 0.1);
  },
  [L.PITCH]: (c) => { grass(c, 26, [62, 108, 48], [80, 126, 58], 0); c.fillStyle = 'rgba(255,255,255,0.07)'; c.fillRect(0, 0, S / 2, S); },
  [L.TARTAN]: (c) => { noiseFill(c, [158, 70, 52], [180, 86, 64], 27, { base: 6, grain: 0.14 }); },
  [L.BALLAST]: (c) => stones(c, 28, [70, 62, 56], [[128, 116, 104], [110, 100, 92], [146, 132, 116], [96, 88, 82], [120, 96, 80]], 620, 1.8, 3.4),
  [L.RAIL]: (c) => { noiseFill(c, [112, 100, 92], [150, 142, 136], 29, { base: 6, grain: 0.08 }); strokes(c, 40, 30, [[92, 66, 48]], 14, 2, 0.35); },
  [L.PAINT]: (c) => { noiseFill(c, [214, 214, 208], [236, 236, 230], 31, { base: 6, grain: 0.07 }); speckle(c, 50, 32, [[90, 90, 92]], 0.5, 1.6, 0.35); },
  [L.SLEEPER]: (c) => { noiseFill(c, [84, 70, 58], [112, 98, 84], 33, { base: 5, grain: 0.12 }); strokes(c, 30, 34, [[50, 40, 32]], 30, 1, 0.5, 0); },

  [L.PLASTER]: (c) => plasterBase(c, 40),
  [L.PLASTER_WIN]: (c) => { plasterBase(c, 40); window1(c, { shutters: [70, 104, 78] }); },
  [L.PLASTER_DOOR]: (c) => { plasterBase(c, 40); door1(c, { glass: true }); },
  [L.TIMBER]: (c) => timberBase(c, 43, false),
  [L.TIMBER_WIN]: (c) => { timberBase(c, 43, true); window1(c, { x: 1.0, y: 0.98, w: 1.0, h: 1.3, frame: [238, 232, 220], sill: [74, 48, 30] }); },
  [L.TIMBER_DOOR]: (c) => { timberBase(c, 43, true); door1(c, { colour: [58, 84, 60], frame: [74, 48, 30] }); },
  [L.STONE]: (c) => ashlar(c, 46),
  [L.STONE_WIN]: (c) => {
    ashlar(c, 46);
    // tall pointed-arch window
    const x = 1.05, w = 0.9, y = 0.5, h = 1.7;
    c.fillStyle = css([150, 124, 96], FIXED); rectM(c, x - 0.1, y - 0.1, w + 0.2, h + 0.1);
    c.beginPath(); c.moveTo((x - 0.1) * M, S - (y + h) * M); c.quadraticCurveTo((x - 0.1) * M, S - (y + h + 0.6) * M, (x + w / 2) * M, S - (y + h + 0.72) * M);
    c.quadraticCurveTo((x + w + 0.1) * M, S - (y + h + 0.6) * M, (x + w + 0.1) * M, S - (y + h) * M); c.fill();
    c.save(); c.beginPath(); c.rect(x * M, S - (y + h) * M, w * M, h * M);
    c.moveTo(x * M, S - (y + h) * M); c.quadraticCurveTo(x * M, S - (y + h + 0.5) * M, (x + w / 2) * M, S - (y + h + 0.6) * M);
    c.quadraticCurveTo((x + w) * M, S - (y + h + 0.5) * M, (x + w) * M, S - (y + h) * M); c.clip();
    glassPane(c, x, y, w, h + 0.7); c.restore();
    c.fillStyle = css([150, 124, 96], FIXED); rectM(c, x + w / 2 - 0.03, y, 0.06, h + 0.3);
  },
  [L.STONE_DOOR]: (c) => {
    ashlar(c, 46);
    const x = 0.8, w = 1.4, h = 1.7;
    c.fillStyle = css([150, 124, 96], FIXED); rectM(c, x - 0.12, 0, w + 0.24, h);
    c.beginPath(); c.ellipse((x + w / 2) * M, S - h * M, (w / 2 + 0.12) * M, 0.8 * M, 0, Math.PI, 0); c.fill();
    c.fillStyle = css([82, 56, 36], FIXED); rectM(c, x, 0, w, h);
    c.beginPath(); c.ellipse((x + w / 2) * M, S - h * M, (w / 2) * M, 0.68 * M, 0, Math.PI, 0); c.fill();
    c.fillStyle = css([50, 34, 22], FIXED); rectM(c, x + w / 2 - 0.02, 0, 0.04, h + 0.65);
    for (const yy of [0.4, 1.3]) rectM(c, x, yy, w, 0.07);
  },
  [L.BRICK]: (c) => bricks(c, 49),
  [L.BRICK_WIN]: (c) => { bricks(c, 49); window1(c, { lintel: [196, 186, 168], sill: [196, 186, 168] }); },
  [L.BRICK_DOOR]: (c) => { bricks(c, 49); door1(c, { colour: [44, 66, 84], glass: true }); },
  [L.MODERN]: (c) => modernPanel(c, 52),
  [L.MODERN_WIN]: (c) => {
    modernPanel(c, 52);
    c.fillStyle = css([52, 56, 60], FIXED); rectM(c, 0.15, 0.75, 2.7, 1.75);
    for (let i = 0; i < 3; i++) glassPane(c, 0.21 + i * 0.89, 0.81, 0.8, 1.63);
  },
  [L.MODERN_DOOR]: (c) => {
    modernPanel(c, 52);
    c.fillStyle = css([52, 56, 60], FIXED); rectM(c, 0.4, 0, 2.2, 2.4);
    glassPane(c, 0.47, 0.07, 1.0, 2.26); glassPane(c, 1.53, 0.07, 1.0, 2.26);
  },
  [L.METAL_PANEL]: (c) => {
    noiseFill(c, [176, 180, 182], [196, 200, 202], 55, { base: 2, grain: 0.03 });
    for (let x = 0; x < S; x += 8) { const g = c.createLinearGradient(x, 0, x + 8, 0); g.addColorStop(0, 'rgba(0,0,0,0.22)'); g.addColorStop(0.5, 'rgba(255,255,255,0.16)'); g.addColorStop(1, 'rgba(0,0,0,0.22)'); c.fillStyle = g; c.fillRect(x, 0, 8, S); }
    c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(0, S - 2, S, 2);
  },
  [L.PLANKS]: (c) => {
    const r = rng(56);
    for (let x = 0; x < S; x += 16) { c.fillStyle = css(mul([134, 100, 66], 0.8 + r() * 0.4)); c.fillRect(x, 0, 16, S); c.fillStyle = 'rgba(30,18,8,0.6)'; c.fillRect(x, 0, 1.5, S); }
    strokes(c, 220, 57, [[90, 64, 40], [160, 126, 88]], 22, 0.8, 0.35, 1.57);
    grain(c, 58, 0.14);
  },
  [L.GARAGE_DOOR]: (c) => {
    plasterBase(c, 40);
    c.fillStyle = css([120, 118, 114], FIXED); rectM(c, 0.2, 0, 2.6, 2.3);
    for (let i = 0; i < 5; i++) { c.fillStyle = css(mul([226, 226, 222], i % 2 ? 0.97 : 1), FIXED); rectM(c, 0.27, 0.03 + i * 0.44, 2.46, 0.41); c.fillStyle = css([150, 150, 148], FIXED); rectM(c, 0.27, 0.03 + i * 0.44, 2.46, 0.03); }
    c.fillStyle = css([60, 60, 60], FIXED); rectM(c, 1.4, 0.95, 0.2, 0.05);
  },
  [L.ROOF_TILE]: (c) => roofTiles(c, 60, [[170, 84, 56], [156, 72, 48], [182, 96, 62], [146, 70, 52], [164, 90, 66]], false),
  [L.ROOF_DARK]: (c) => roofTiles(c, 61, [[76, 72, 74], [66, 62, 66], [86, 80, 80], [70, 58, 54]], true),
  [L.ROOF_FLAT]: (c) => stones(c, 62, [72, 72, 72], [[124, 124, 122], [108, 108, 106], [140, 138, 134], [96, 96, 96]], 1000, 0.9, 1.8),
  [L.ROOF_METAL]: (c) => {
    noiseFill(c, [150, 156, 160], [172, 178, 182], 63, { base: 2, grain: 0.03 });
    for (let x = 0; x < S; x += 32) { c.fillStyle = 'rgba(255,255,255,0.3)'; c.fillRect(x, 0, 2, S); c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(x + 2, 0, 2, S); }
  },
  [L.BARK]: (c) => { noiseFill(c, [74, 58, 44], [104, 86, 66], 64, { base: 4, grain: 0.12 }); strokes(c, 130, 65, [[44, 34, 26], [124, 106, 84]], 20, 1.6, 0.6, 1.57); },
  [L.LEAVES]: (c) => leaves(c, 66, [24, 38, 20], [[66, 104, 50], [82, 120, 56], [58, 94, 48], [98, 130, 64]], 2.5, 5.5, 240),
  [L.CONIFER]: (c) => { c.fillStyle = css([14, 30, 20]); c.fillRect(0, 0, S, S); strokes(c, 900, 67, [[32, 62, 44], [42, 74, 52], [26, 50, 38], [54, 84, 60]], 7, 1.4, 0.9); },
  [L.HEDGE]: (c) => leaves(c, 68, [22, 36, 20], [[58, 96, 48], [70, 108, 52], [50, 86, 44]], 1.5, 3.2, 520),
  [L.IRON]: (c) => { noiseFill(c, [44, 46, 50], [62, 64, 68], 69, { base: 4, grain: 0.06 }); },
  [L.LIGHT]: (c) => { c.fillStyle = css([255, 240, 200]); c.fillRect(0, 0, S, S); c.strokeStyle = css([44, 46, 50]); c.lineWidth = 14; c.strokeRect(0, 0, S, S); },
  [L.YELLOW]: (c) => { noiseFill(c, [236, 190, 20], [250, 208, 40], 70, { base: 3, grain: 0.04 }); c.strokeStyle = 'rgba(0,0,0,0.3)'; c.lineWidth = 4; c.strokeRect(0, 0, S, S); },
  [L.RED]: (c) => noiseFill(c, [170, 30, 26], [196, 44, 36], 71, { base: 3, grain: 0.05 }),
  [L.BRONZE]: (c) => { noiseFill(c, [58, 92, 80], [104, 140, 120], 72, { base: 4, grain: 0.1 }); speckle(c, 60, 73, [[70, 56, 40], [40, 60, 52]], 2, 6, 0.4); },
  [L.BLOSSOM]: (c) => { leaves(c, 74, [26, 40, 22], [[62, 96, 46], [78, 110, 54]], 2.5, 5, 200); speckle(c, 260, 75, [[250, 236, 240], [244, 206, 220], [255, 250, 246]], 1.2, 2.4, 0.95); },
};

export function buildTextureArray(renderer) {
  const data = new Uint8Array(S * S * 4 * LAYER_COUNT);
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const [cv, ctx] = canvas();
    ctx.fillStyle = '#f0f'; ctx.fillRect(0, 0, S, S);
    MASK = false;
    PAINT[layer]?.(ctx);
    const src = ctx.getImageData(0, 0, S, S).data, base = layer * S * S * 4;
    for (let i = 3; i < src.length; i += 4) src[i] = 255;
    if ((layer >= L.PLASTER && layer <= L.MODERN_DOOR) || layer === L.GARAGE_DOOR) {
      const [, mctx] = canvas();
      MASK = true; PAINT[layer](mctx); MASK = false;
      const m = mctx.getImageData(0, 0, S, S).data;
      for (let i = 0; i < src.length; i += 4) src[i + 3] = m[i];
    }
    for (let y = 0; y < S; y++) data.set(src.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), base + y * S * 4);   // flip: v=0 is the bottom
  }
  const tex = new THREE.DataArrayTexture(data, S, S, LAYER_COUNT);
  tex.format = THREE.RGBAFormat; tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}
