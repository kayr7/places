// Procedurally painted texture array (no external image files). Every layer is S x S pixels.
// Alpha channel is used as a material mask: 1 = paintable surface (takes the building tint),
// ~0.5 = fixed colour (frames, timber, doors), 0 = window glass (glows at night).
import * as THREE from 'three';
import { L, LAYER_COUNT } from './materials.js';

const S = 128;          // logical painting size (the canvas is scaled 2x)
const R = 256;          // real pixel size of every layer
const IMG = {};         // photo textures (public/textures), loaded before painting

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
  const c = document.createElement('canvas'); c.width = c.height = R;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.scale(R / S, R / S);
  return [c, ctx];
}

/** fill the layer with a photo texture, repeated n x n times */
function photo(ctx, name, n = 1, overlay = null) {
  if (maskBase(ctx)) return;
  const im = IMG[name];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) ctx.drawImage(im, i * S / n, j * S / n, S / n + 0.02, S / n + 0.02);
  if (overlay) { ctx.fillStyle = overlay; ctx.fillRect(0, 0, S, S); }
}

/** Fill with noisy colour: colour = mix(c1, c2, fbm) * grain */
function noiseFill(ctx, c1, c2, seed, { base = 4, grain = 0.08, oct = 4 } = {}) {
  if (maskBase(ctx)) return;
  const img = ctx.createImageData(R, R), d = img.data, f = fbm(seed, base, oct), r = rng(seed + 99);
  for (let y = 0, o = 0; y < R; y++) for (let x = 0; x < R; x++, o += 4) {
    const t = Math.min(1, Math.max(0, (f(x / R, y / R) - 0.25) * 2)), g = 1 + (r() - 0.5) * 2 * grain;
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
  const img = ctx.getImageData(0, 0, R, R), d = img.data, r = rng(seed), f = fbm(seed + 5, 3, 3);
  for (let y = 0, o = 0; y < R; y++) for (let x = 0; x < R; x++, o += 4) {
    const g = 1 + (r() - 0.5) * amount + (f(x / R, y / R) - 0.5) * amount * 1.5;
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
  photo(ctx, 'plaster');
  // dirt streaks near the ground & subtle storey line
  const g = ctx.createLinearGradient(0, S - 0.5 * M, 0, S); g.addColorStop(0, 'rgba(120,110,95,0)'); g.addColorStop(1, 'rgba(120,110,95,0.10)');
  ctx.fillStyle = g; ctx.fillRect(0, S - 0.5 * M, S, 0.5 * M);
}
function timberBase(ctx, seed, withWindow) {
  photo(ctx, 'plaster');
  const pat = MASK ? null : ctx.createPattern(IMG.beam, 'repeat');
  const beam = (c) => (MASK ? css(c, FIXED) : pat), r = rng(seed), b = 0.17;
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
function ashlar(ctx) { photo(ctx, 'stone', 2, 'rgba(150,70,40,0.10)'); }
function bricks(ctx) { photo(ctx, 'brick', 3); }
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
  if (bg) { ctx.fillStyle = css(bg); ctx.fillRect(0, 0, S, S); }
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
  [L.GRASS]: (c) => photo(c, 'grass', 1, 'rgba(70,128,36,0.30)'),
  [L.MEADOW]: (c) => { photo(c, 'meadow', 1, 'rgba(96,140,40,0.38)'); speckle(c, 30, 2, [[250, 250, 235], [245, 215, 70]], 0.4, 0.8, 0.8); },
  [L.FARMLAND]: (c) => photo(c, 'farmland'),
  [L.FOREST]: (c) => photo(c, 'forest'),
  [L.DIRT]: (c) => photo(c, 'dirt'),
  [L.SAND]: (c) => photo(c, 'sand', 1, 'rgba(255,240,200,0.25)'),
  [L.GRAVEL]: (c) => photo(c, 'gravel'),
  [L.ASPHALT]: (c) => photo(c, 'asphalt'),
  [L.PAVERS]: (c) => photo(c, 'pavers'),
  [L.COBBLE]: (c) => photo(c, 'cobble'),
  [L.STEPS]: (c) => photo(c, 'steps'),
  [L.WATER]: (c) => {
    noiseFill(c, [38, 82, 98], [64, 118, 132], 23, { base: 3, grain: 0.03 });
    strokes(c, 70, 24, [[150, 196, 206], [110, 164, 180]], 9, 1.1, 0.4, 0.1);
    strokes(c, 40, 25, [[22, 56, 70]], 12, 1.4, 0.4, 0.1);
  },
  [L.PITCH]: (c) => { photo(c, 'grass', 1, 'rgba(60,160,60,0.18)'); c.fillStyle = 'rgba(255,255,255,0.05)'; c.fillRect(0, 0, S / 2, S); },
  [L.TARTAN]: (c) => { noiseFill(c, [158, 70, 52], [180, 86, 64], 27, { base: 6, grain: 0.14 }); },
  [L.BALLAST]: (c) => photo(c, 'ballast'),
  [L.RAIL]: (c) => { noiseFill(c, [112, 100, 92], [150, 142, 136], 29, { base: 6, grain: 0.08 }); strokes(c, 40, 30, [[92, 66, 48]], 14, 2, 0.35); },
  [L.PAINT]: (c) => { noiseFill(c, [214, 214, 208], [236, 236, 230], 31, { base: 6, grain: 0.07 }); speckle(c, 50, 32, [[90, 90, 92]], 0.5, 1.6, 0.35); },
  [L.SLEEPER]: (c) => { noiseFill(c, [84, 70, 58], [112, 98, 84], 33, { base: 5, grain: 0.12 }); strokes(c, 30, 34, [[50, 40, 32]], 30, 1, 0.5, 0); },

  [L.PLASTER]: (c) => plasterBase(c, 40),
  [L.PLASTER_WIN]: (c) => { plasterBase(c, 40); window1(c, { shutters: [70, 104, 78] }); },
  [L.PLASTER_DOOR]: (c) => { plasterBase(c, 40); door1(c, { glass: true }); },
  [L.TIMBER]: (c) => timberBase(c, 43, false),
  [L.TIMBER_WIN]: (c) => { timberBase(c, 43, true); window1(c, { x: 1.0, y: 0.98, w: 1.0, h: 1.3, frame: [238, 232, 220], sill: [74, 48, 30] }); },
  [L.TIMBER_DOOR]: (c) => { timberBase(c, 43, true); door1(c, { colour: [58, 84, 60], frame: [74, 48, 30] }); },
  [L.STONE]: (c) => ashlar(c),
  [L.STONE_WIN]: (c) => {
    ashlar(c);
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
    ashlar(c);
    const x = 0.8, w = 1.4, h = 1.7;
    c.fillStyle = css([150, 124, 96], FIXED); rectM(c, x - 0.12, 0, w + 0.24, h);
    c.beginPath(); c.ellipse((x + w / 2) * M, S - h * M, (w / 2 + 0.12) * M, 0.8 * M, 0, Math.PI, 0); c.fill();
    c.fillStyle = css([82, 56, 36], FIXED); rectM(c, x, 0, w, h);
    c.beginPath(); c.ellipse((x + w / 2) * M, S - h * M, (w / 2) * M, 0.68 * M, 0, Math.PI, 0); c.fill();
    c.fillStyle = css([50, 34, 22], FIXED); rectM(c, x + w / 2 - 0.02, 0, 0.04, h + 0.65);
    for (const yy of [0.4, 1.3]) rectM(c, x, yy, w, 0.07);
  },
  [L.BRICK]: (c) => bricks(c),
  [L.BRICK_WIN]: (c) => { bricks(c); window1(c, { lintel: [196, 186, 168], sill: [196, 186, 168] }); },
  [L.BRICK_DOOR]: (c) => { bricks(c); door1(c, { colour: [44, 66, 84], glass: true }); },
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
  [L.METAL_PANEL]: (c) => photo(c, 'metal'),
  [L.PLANKS]: (c) => photo(c, 'planks'),
  [L.GARAGE_DOOR]: (c) => {
    plasterBase(c, 40);
    c.fillStyle = css([120, 118, 114], FIXED); rectM(c, 0.2, 0, 2.6, 2.3);
    for (let i = 0; i < 5; i++) { c.fillStyle = css(mul([226, 226, 222], i % 2 ? 0.97 : 1), FIXED); rectM(c, 0.27, 0.03 + i * 0.44, 2.46, 0.41); c.fillStyle = css([150, 150, 148], FIXED); rectM(c, 0.27, 0.03 + i * 0.44, 2.46, 0.03); }
    c.fillStyle = css([60, 60, 60], FIXED); rectM(c, 1.4, 0.95, 0.2, 0.05);
  },
  [L.ROOF_TILE]: (c) => photo(c, 'roof_tile'),
  [L.ROOF_DARK]: (c) => photo(c, 'roof_dark'),
  [L.ROOF_FLAT]: (c) => stones(c, 62, [72, 72, 72], [[124, 124, 122], [108, 108, 106], [140, 138, 134], [96, 96, 96]], 1000, 0.9, 1.8),
  [L.ROOF_METAL]: (c) => {
    noiseFill(c, [150, 156, 160], [172, 178, 182], 63, { base: 2, grain: 0.03 });
    for (let x = 0; x < S; x += 32) { c.fillStyle = 'rgba(255,255,255,0.3)'; c.fillRect(x, 0, 2, S); c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(x + 2, 0, 2, S); }
  },
  [L.BARK]: (c) => photo(c, 'bark'),
  [L.LEAVES]: (c) => leaves(c, 66, null, [[66, 104, 50], [82, 120, 56], [58, 94, 48], [98, 130, 64]], 2.5, 5.5, 135),
  [L.CONIFER]: (c) => strokes(c, 1500, 67, [[44, 80, 56], [56, 94, 64], [36, 66, 48], [70, 106, 74]], 9, 2.6, 1),
  [L.HEDGE]: (c) => leaves(c, 68, [34, 54, 30], [[70, 112, 56], [84, 126, 62], [60, 100, 52]], 1.5, 3.2, 520),
  [L.IRON]: (c) => { noiseFill(c, [44, 46, 50], [62, 64, 68], 69, { base: 4, grain: 0.06 }); },
  [L.LIGHT]: (c) => { c.fillStyle = css([255, 240, 200]); c.fillRect(0, 0, S, S); c.strokeStyle = css([44, 46, 50]); c.lineWidth = 14; c.strokeRect(0, 0, S, S); },
  [L.YELLOW]: (c) => { noiseFill(c, [236, 190, 20], [250, 208, 40], 70, { base: 3, grain: 0.04 }); c.strokeStyle = 'rgba(0,0,0,0.3)'; c.lineWidth = 4; c.strokeRect(0, 0, S, S); },
  [L.RED]: (c) => noiseFill(c, [170, 30, 26], [196, 44, 36], 71, { base: 3, grain: 0.05 }),
  [L.BRONZE]: (c) => { noiseFill(c, [58, 92, 80], [104, 140, 120], 72, { base: 4, grain: 0.1 }); speckle(c, 60, 73, [[70, 56, 40], [40, 60, 52]], 2, 6, 0.4); },
  [L.ROOF_OLD]: (c) => photo(c, 'roof_old', 1, 'rgba(176,72,40,0.34)'),
  [L.BLOSSOM]: (c) => { leaves(c, 74, null, [[62, 96, 46], [78, 110, 54]], 2.5, 5, 95); speckle(c, 260, 75, [[250, 236, 240], [244, 206, 220], [255, 250, 246]], 1.2, 2.4, 0.95); },
};

const PHOTOS = ['grass', 'meadow', 'farmland', 'forest', 'dirt', 'sand', 'gravel', 'asphalt', 'pavers', 'cobble', 'steps', 'ballast',
  'roof_tile', 'roof_old', 'roof_dark', 'plaster', 'stone', 'brick', 'planks', 'beam', 'bark', 'metal'];

export async function buildTextureArray(renderer) {
  await Promise.all(PHOTOS.map(async (n) => { IMG[n] = await createImageBitmap(await (await fetch(`./textures/${n}.jpg`)).blob()); }));
  const data = new Uint8Array(R * R * 4 * LAYER_COUNT);
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const [, ctx] = canvas();
    const foliage = layer === L.LEAVES || layer === L.CONIFER || layer === L.BLOSSOM;
    if (!foliage) { ctx.fillStyle = '#f0f'; ctx.fillRect(0, 0, S, S); }
    MASK = false;
    PAINT[layer]?.(ctx);
    const src = ctx.getImageData(0, 0, R, R).data, base = layer * R * R * 4;
    if (foliage) {
      // cut-out leaves: keep alpha, and give the transparent pixels the average leaf colour so mip-maps don't darken
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < src.length; i += 4) if (src[i + 3] > 200) { r += src[i]; g += src[i + 1]; b += src[i + 2]; n++; }
      for (let i = 0; i < src.length; i += 4) if (src[i + 3] < 40) { src[i] = r / n; src[i + 1] = g / n; src[i + 2] = b / n; src[i + 3] = 0; } else src[i + 3] = 255;
    } else for (let i = 3; i < src.length; i += 4) src[i] = 255;
    if ((layer >= L.PLASTER && layer <= L.MODERN_DOOR) || layer === L.GARAGE_DOOR) {
      const [, mctx] = canvas();
      MASK = true; PAINT[layer](mctx); MASK = false;
      const m = mctx.getImageData(0, 0, R, R).data;
      for (let i = 0; i < src.length; i += 4) src[i + 3] = m[i];
    }
    for (let y = 0; y < R; y++) data.set(src.subarray((R - 1 - y) * R * 4, (R - y) * R * 4), base + y * R * 4);   // flip: v=0 is the bottom
  }
  const tex = new THREE.DataArrayTexture(data, R, R, LAYER_COUNT);
  tex.format = THREE.RGBAFormat; tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}
