// Main-thread side of the voxel world: decides which chunks are needed at which level of detail,
// farms generation out to workers and turns the results into meshes.
import * as THREE from 'three';
import { CHUNK, LOD_VOXEL, BLOCK } from './materials.js';

export class ChunkManager {
  constructor(scene, material, world, heightBuffer, opts = {}) {
    this.scene = scene; this.material = material; this.depthMaterial = opts.depthMaterial; this.world = world;
    this.r0 = opts.r0 ?? 1.5; this.r1 = opts.r1 ?? 3.5; this.r2 = opts.r2 ?? 10;
    this.blocks = new Map();
    this.queue = [];
    this.inFlight = 0;
    this.jobId = 0;
    this.stats = { chunks: 0, tris: 0 };
    const n = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    this.workers = [];
    this.ready = new Promise((resolve) => {
      let left = n;
      for (let i = 0; i < n; i++) {
        const w = new Worker(new URL('./chunk.worker.js', import.meta.url), { type: 'module' });
        const slot = { w, busy: true };
        w.onmessage = (e) => {
          if (e.data.type === 'ready') { slot.busy = false; if (--left === 0) resolve(); }
          else { slot.busy = false; this.inFlight--; this.onChunk(e.data); }
          this.pump();
        };
        w.postMessage({ type: 'init', world, height: heightBuffer.slice(0) });
        this.workers.push(slot);
      }
    });
    this.bxMax = Math.ceil(world.meta.sizeX / BLOCK) - 1; this.bzMax = Math.ceil(world.meta.sizeZ / BLOCK) - 1;
  }

  setRange(r0, r1, r2) { this.r0 = r0; this.r1 = r1; this.r2 = r2; }

  /** Call regularly with the viewer position. */
  update(px, pz) {
    this.px = px; this.pz = pz;
    const fx = px / BLOCK, fz = pz / BLOCK, R = Math.ceil(this.r2) + 1;
    const cbx = Math.floor(fx), cbz = Math.floor(fz);
    const seen = new Set();
    for (let bz = Math.max(0, cbz - R); bz <= Math.min(this.bzMax, cbz + R); bz++) {
      for (let bx = Math.max(0, cbx - R); bx <= Math.min(this.bxMax, cbx + R); bx++) {
        const dx = Math.abs(fx - bx - 0.5), dz = Math.abs(fz - bz - 0.5), cheb = Math.max(dx, dz), euc = Math.hypot(dx, dz);
        const key = bx + ',' + bz;
        let b = this.blocks.get(key);
        const cur = b ? b.want : -1;
        // hysteresis so that pacing across a block border does not thrash
        let want;
        if (cheb < this.r0 + (cur === 0 ? 0.3 : 0)) want = 0;
        else if (cheb < this.r1 + (cur === 1 || cur === 0 ? 0.3 : 0)) want = 1;
        else if (euc < this.r2 + (cur >= 0 ? 0.5 : 0)) want = 2;
        else continue;
        seen.add(key);
        if (!b) { b = { bx, bz, key, want: -1, shown: -1, levels: [null, null, null] }; this.blocks.set(key, b); }
        b.dist = euc;
        if (b.want !== want) { b.want = want; this.request(b, want); }
      }
    }
    for (const [key, b] of this.blocks) {
      if (seen.has(key)) continue;
      for (let l = 0; l < 3; l++) this.dropLevel(b, l);
      this.blocks.delete(key);
    }
    this.queue.sort((a, b) => b.block.dist - a.block.dist);      // nearest last -> pop()
    this.pump();
  }

  request(b, lod) {
    if (b.levels[lod]) { this.refresh(b); return; }
    const n = 4 >> lod, lv = b.levels[lod] = { chunks: [], pending: n * n, ready: false };
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) {
      this.queue.push({ block: b, lod, lv, cx: b.bx * n + i, cz: b.bz * n + k });
    }
  }

  pump() {
    for (const s of this.workers) {
      if (s.busy) continue;
      let job = null;
      while (this.queue.length) {
        const j = this.queue.pop();
        if (j.block.levels[j.lod] === j.lv && j.block.want === j.lod) { job = j; break; }
        if (j.block.levels[j.lod] === j.lv) this.dropLevel(j.block, j.lod);   // no longer wanted: forget the whole level
      }
      if (!job) return;
      s.busy = true; this.inFlight++;
      const id = ++this.jobId;
      (this.jobs ??= new Map()).set(id, job);
      s.w.postMessage({ type: 'gen', id, cx: job.cx, cz: job.cz, lod: job.lod });
    }
  }

  onChunk(m) {
    const job = this.jobs.get(m.id); this.jobs.delete(m.id);
    const b = job.block, lv = job.lv;
    if (b.levels[job.lod] !== lv) return;       // level was dropped meanwhile
    const size = CHUNK * LOD_VOXEL[m.lod];
    const entry = { cx: m.cx, cz: m.cz, mesh: null, top: null };
    const r = m.mesh;
    if (r) entry.top = r.top;
    if (r && r.idx && r.idx.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(r.pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(r.nor, 3, true));
      g.setAttribute('auv', new THREE.BufferAttribute(r.uvs, 2));
      g.setAttribute('info', new THREE.BufferAttribute(r.inf, 4));
      g.setAttribute('tint', new THREE.BufferAttribute(r.tin, 4, true));
      g.setAttribute('tlay', new THREE.BufferAttribute(r.tl, 4));
      g.setIndex(new THREE.BufferAttribute(r.idx, 1));
      const b = r.bounds;
      g.boundingBox = new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5]));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(g, this.material);
      mesh.customDepthMaterial = this.depthMaterial;
      mesh.position.set(m.cx * size, 0, m.cz * size);
      mesh.castShadow = m.lod < 2; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.visible = false;
      this.scene.add(mesh);
      entry.mesh = mesh; entry.tris = r.idx.length / 3;
    }
    lv.chunks.push(entry);
    if (--lv.pending === 0) { lv.ready = true; this.refresh(b); }
  }

  /** Show the wanted level once it is complete; until then keep whatever is on screen. */
  refresh(b) {
    const lv = b.levels[b.want];
    if (!lv || !lv.ready) return;
    for (let l = 0; l < 3; l++) if (l !== b.want) this.dropLevel(b, l);
    if (b.shown !== b.want) {
      for (const c of lv.chunks) if (c.mesh) { c.mesh.visible = true; this.stats.chunks++; this.stats.tris += c.tris; }
      b.shown = b.want;
    }
  }

  dropLevel(b, l) {
    const lv = b.levels[l];
    if (!lv) return;
    for (const c of lv.chunks) if (c.mesh) {
      if (c.mesh.visible) { this.stats.chunks--; this.stats.tris -= c.tris; }
      this.scene.remove(c.mesh); c.mesh.geometry.dispose();
    }
    b.levels[l] = null;
    if (b.shown === l) b.shown = -1;
  }

  get pending() { return this.queue.length + this.inFlight; }

  /** Height (metres) of the walkable surface at a world position, or null if not loaded at full detail. */
  topAt(x, z) {
    const b = this.blocks.get(Math.floor(x / BLOCK) + ',' + Math.floor(z / BLOCK));
    const lv = b && b.levels[0];
    if (!lv) return null;
    const v = LOD_VOXEL[0], size = CHUNK * v, cx = Math.floor(x / size), cz = Math.floor(z / size);
    for (const c of lv.chunks) {
      if (c.cx !== cx || c.cz !== cz) continue;
      if (!c.top) return null;
      return c.top[Math.floor((z - cz * size) / v) * CHUNK + Math.floor((x - cx * size) / v)];
    }
    return null;
  }
}
