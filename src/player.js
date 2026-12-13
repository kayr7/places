// First-person walking / flying controller with voxel-column collision.
import * as THREE from 'three';

const EYE = 1.68, RADIUS = 0.3, STEP = 0.56, GRAVITY = 22;

export class Player {
  constructor(camera, dom, groundAt, bounds) {
    this.camera = camera; this.dom = dom; this.groundAt = groundAt; this.bounds = bounds;
    this.pos = new THREE.Vector3();     // feet
    this.vy = 0; this.yaw = 0; this.pitch = 0; this.fly = false; this.onGround = false;
    this.eyeY = 0; this.keys = new Set(); this.locked = false; this.bob = 0;
    document.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
      this.keys.add(e.code);
      if (e.code === 'KeyF') { this.fly = !this.fly; this.vy = 0; }
      if (e.code === 'Space') e.preventDefault();
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === dom; this.onLock?.(this.locked); });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - e.movementY * 0.0022));
    });
    // touch: left half = move stick, right half = look
    this.touch = { move: null, look: null, mx: 0, mz: 0 };
    const T = this.touch;
    dom.addEventListener('touchstart', (e) => {
      for (const t of e.changedTouches) {
        if (t.clientX < innerWidth / 2 && !T.move) T.move = { id: t.identifier, x: t.clientX, y: t.clientY };
        else if (!T.look) T.look = { id: t.identifier, x: t.clientX, y: t.clientY };
      }
      e.preventDefault();
    }, { passive: false });
    dom.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (T.move && t.identifier === T.move.id) { T.mx = Math.max(-1, Math.min(1, (t.clientX - T.move.x) / 60)); T.mz = Math.max(-1, Math.min(1, (t.clientY - T.move.y) / 60)); }
        else if (T.look && t.identifier === T.look.id) {
          this.yaw -= (t.clientX - T.look.x) * 0.005; this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - (t.clientY - T.look.y) * 0.005));
          T.look.x = t.clientX; T.look.y = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });
    const end = (e) => { for (const t of e.changedTouches) { if (T.move && t.identifier === T.move.id) { T.move = null; T.mx = T.mz = 0; } if (T.look && t.identifier === T.look.id) T.look = null; } };
    dom.addEventListener('touchend', end); dom.addEventListener('touchcancel', end);
  }

  teleport(x, z, yaw) {
    this.pos.set(x, 0, z);
    this.pos.y = this.ground(x, z);
    this.eyeY = this.pos.y + EYE; this.vy = 0;
    if (yaw !== undefined) this.yaw = yaw;
  }

  /** highest walkable surface under the player's footprint */
  ground(x, z) {
    let g = this.groundAt(x, z);
    for (let i = 0; i < 4; i++) {
      const h = this.groundAt(x + (i & 1 ? RADIUS : -RADIUS), z + (i & 2 ? RADIUS : -RADIUS));
      if (h > g) g = h;
    }
    return g;
  }

  update(dt) {
    const k = this.keys, T = this.touch;
    let mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + T.mx;
    let mz = (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) - (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) + T.mz;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const speed = this.fly ? (run ? 90 : 24) : (run ? 9 : 4.3);
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const dx = (mx * c + mz * s) * speed * dt, dz = (-mx * s + mz * c) * speed * dt;
    const p = this.pos, b = this.bounds;

    if (this.fly) {
      p.x += dx; p.z += dz;
      p.y += ((k.has('Space') ? 1 : 0) - (k.has('KeyC') || k.has('ControlLeft') ? 1 : 0)) * speed * 0.7 * dt;
      p.x = Math.max(b.x0, Math.min(b.x1, p.x)); p.z = Math.max(b.z0, Math.min(b.z1, p.z));
      const g = this.ground(p.x, p.z);
      if (p.y < g) p.y = g;
      this.eyeY = p.y + EYE; this.onGround = false;
    } else {
      // horizontal: each axis separately so we slide along walls
      const nx = Math.max(b.x0, Math.min(b.x1, p.x + dx));
      if (this.ground(nx, p.z) - p.y <= STEP) p.x = nx;
      const nz = Math.max(b.z0, Math.min(b.z1, p.z + dz));
      if (this.ground(p.x, nz) - p.y <= STEP) p.z = nz;
      // vertical
      this.vy -= GRAVITY * dt;
      p.y += this.vy * dt;
      const g = this.ground(p.x, p.z);
      if (p.y <= g) { p.y = g; this.vy = 0; this.onGround = true; } else this.onGround = p.y - g < 0.05;
      if (this.onGround && k.has('Space')) { this.vy = 6.4; this.onGround = false; }
      if (this.onGround && len > 0.1) this.bob += dt * (run ? 13 : 9); 
      const target = p.y + EYE + (this.onGround && len > 0.1 ? Math.sin(this.bob) * 0.035 : 0);
      this.eyeY += (target - this.eyeY) * Math.min(1, dt * 14);       // smooth out voxel steps
      if (Math.abs(target - this.eyeY) > 3) this.eyeY = target;
    }
    this.camera.position.set(p.x, this.eyeY, p.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }
}
