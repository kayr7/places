import { initWorld, generate } from './worldgen.js';

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    initWorld(m.world, m.height);
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'gen') {
    const r = generate(m.cx, m.cz, m.lod);
    const out = { type: 'chunk', id: m.id, cx: m.cx, cz: m.cz, lod: m.lod, mesh: r };
    const tr = r ? [r.pos.buffer, r.nor.buffer, r.uvs.buffer, r.inf.buffer, r.tin.buffer, r.idx.buffer] : [];
    if (r && r.top) tr.push(r.top.buffer);
    self.postMessage(out, tr);
  }
};
