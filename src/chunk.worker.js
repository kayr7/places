import { initWorld, generate } from './worldgen.js';

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    initWorld(m.world, m.height);
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'gen') {
    const r = generate(m.cx, m.cz, m.lod);
    const tr = [];
    if (r) for (const k of ['pos', 'nor', 'uvs', 'inf', 'tin', 'tl', 'idx', 'top']) if (r[k]) tr.push(r[k].buffer);
    self.postMessage({ type: 'chunk', id: m.id, cx: m.cx, cz: m.cz, lod: m.lod, mesh: r }, tr);
  }
};
