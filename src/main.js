import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { L, BLOCK, TILE, LAYER_COUNT } from './materials.js';
import { buildTextureArray } from './textures.js';
import { ChunkManager } from './chunks.js';
import { Player } from './player.js';
import { initWorld, elev } from './worldgen.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ------------------------------------------------------------------ data
// public/maps.json lists the available worlds; ?map=<id> selects one
const manifest = await fetch('./maps.json').then((r) => r.json());
const mapDef = manifest.maps.find((m) => m.id === params.get('map')) ?? manifest.maps.find((m) => m.id === manifest.default) ?? manifest.maps[0];
const [world, heightBuffer] = await Promise.all([
  fetch(`./${mapDef.path}/world.json`).then((r) => r.json()),
  fetch(`./${mapDef.path}/height.bin`).then((r) => r.arrayBuffer()),
]);
initWorld(world, heightBuffer.slice(0));       // main thread copy: elevation lookups for physics & HUD
const meta = world.meta;
document.title = `${meta.name} – 3D World`;
for (const el of document.querySelectorAll('.mapname')) el.textContent = meta.name;
for (const sel of document.querySelectorAll('.mapsel')) {
  for (const m of manifest.maps) sel.add(new Option(m.name, m.id, false, m.id === mapDef.id));
  sel.onchange = () => { location.search = '?map=' + encodeURIComponent(sel.value); };
}
$('attr').innerHTML = 'Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors (ODbL) via Overture Maps · Elevation: Mapzen Terrain Tiles';

// ------------------------------------------------------------------ renderer & scene
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xbfd4e8, 200, 640);
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.1, 9000);
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

const sky = new Sky();
sky.scale.setScalar(8000);
sky.material.uniforms.turbidity.value = 4;
sky.material.uniforms.rayleigh.value = 1.6;
sky.material.uniforms.mieCoefficient.value = 0.004;
sky.material.uniforms.mieDirectionalG.value = 0.85;
scene.add(sky);

const hemi = new THREE.HemisphereLight(0xcfe2ff, 0x6b6250, 1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
const SH = 120;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 900 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.25;
scene.add(sun, sun.target);

// street lamps: the nearest few get a real light at night
const lamps = [];
for (let i = 0; i < world.props.length; i += 3) if (world.props[i] === 0) lamps.push([world.props[i + 1], world.props[i + 2]]);
const lampLights = Array.from({ length: 8 }, () => { const l = new THREE.PointLight(0xffc98a, 0, 26, 1.6); scene.add(l); return l; });
function updateLamps(px, pz, night) {
  const near = lamps.map((l) => [Math.hypot(l[0] - px, l[1] - pz), l]).filter((a) => a[0] < 90).sort((a, b) => a[0] - b[0]);
  lampLights.forEach((light, i) => {
    const n = near[i];
    if (!n || night < 0.02) { light.intensity = 0; return; }
    light.position.set(n[1][0] + 0.25, elev(n[1][0], n[1][1]) + 5.0, n[1][1] + 0.25);
    light.intensity = 260 * night;
  });
}

// stars
{
  const n = 1800, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * 2 - 1, a = Math.random() * 6.283, r = Math.sqrt(1 - u * u);
    p[i * 3] = r * Math.cos(a) * 6000; p[i * 3 + 1] = Math.abs(u) * 6000; p[i * 3 + 2] = r * Math.sin(a) * 6000;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  var stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  scene.add(stars);
}

// drifting clouds: one big noise-shaded plane
const clouds = new THREE.Mesh(
  new THREE.PlaneGeometry(16000, 16000).rotateX(Math.PI / 2),
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(1, 1, 1) }, uCover: { value: 0.52 } },
    vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `
      uniform float uTime; uniform vec3 uColor; uniform float uCover; varying vec3 vW;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0.0, a = 0.5; for(int i=0;i<5;i++){ s += a*n(p); p = p*2.03 + 17.0; a *= 0.5; } return s; }
      void main(){
        vec2 p = vW.xz * 0.00055 + vec2(uTime * 0.004, uTime * 0.0015);
        float d = fbm(p), a = smoothstep(uCover, uCover + 0.22, d);
        float edge = 1.0 - smoothstep(2500.0, 7500.0, length(vW.xz - cameraPosition.xz));
        vec3 c = uColor * mix(1.0, 0.72, smoothstep(uCover + 0.1, uCover + 0.45, d));
        gl_FragColor = vec4(c, a * edge * 0.92);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }),
);
clouds.material.side = THREE.DoubleSide;
clouds.renderOrder = 1;
scene.add(clouds);

// ------------------------------------------------------------------ world material
const atlas = await buildTextureArray(renderer);
const uniforms = { uAtlas: { value: atlas }, uTime: { value: 0 }, uNight: { value: 0 }, uTile: { value: Array.from(TILE) } };
const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
material.onBeforeCompile = (shader) => {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      attribute vec2 auv; attribute vec4 info; attribute vec4 tint; attribute vec4 tlay;
      varying vec2 vAuv; varying vec4 vInfo; varying vec3 vTint; varying vec4 vTl; varying vec3 vWPos;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vAuv = auv; vInfo = info; vTint = tint.rgb; vTl = tlay; vWPos = (modelMatrix * vec4(position, 1.0)).xyz;`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform sampler2DArray uAtlas; uniform float uTime; uniform float uNight; uniform float uTile[${LAYER_COUNT}];
      varying vec2 vAuv; varying vec4 vInfo; varying vec3 vTint; varying vec4 vTl; varying vec3 vWPos;
      vec3 vGlow;
      float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+vec2(1,1)), f.x), f.y); }
      vec4 waterTex(vec2 uv, vec2 dx, vec2 dy) {
        vec2 w = vec2(sin(uTime * 0.6 + uv.y * 3.0), cos(uTime * 0.5 + uv.x * 3.0)) * 0.03;
        return mix(textureGrad(uAtlas, vec3(uv + w + vec2(uTime * 0.03, 0.0), ${L.WATER}.0), dx, dy),
                   textureGrad(uAtlas, vec3(uv * 1.7 - w + vec2(0.0, uTime * 0.02), ${L.WATER}.0), dx * 1.7, dy * 1.7), 0.5);
      }
      // ground layer sampled with world coordinates in metres
      vec4 ground(float layer, vec2 wuv, vec2 dx, vec2 dy) {
        float t = 1.0 / uTile[int(layer)];
        if (layer == ${L.WATER}.0) return waterTex(wuv * t, dx * t, dy * t);
        return textureGrad(uAtlas, vec3(wuv * t, layer), dx * t, dy * t);
      }`)
    .replace('#include <map_fragment>', `
      float layer = floor(vInfo.x + 0.5);
      int mode = int(vInfo.y + 0.5);
      vec2 tuv = vAuv, gdx = dFdx(vAuv), gdy = dFdy(vAuv);
      vec2 cell = floor(tuv);
      float seed = floor(vInfo.z + 0.5), floors = vInfo.w;
      float ch = hash21(cell + seed * 17.0);
      bool storey = cell.y > -0.5 && cell.y < floors - 0.5;       // not foundation, not gable
      vec4 tex;
      if (mode == 8) {                                   // terrain: blend the materials of the four cell corners
        vec4 l4 = floor(vTl + 0.5);
        if (l4.x == l4.y && l4.x == l4.z && l4.x == l4.w) tex = ground(l4.x, tuv, gdx, gdy);
        else {
          vec2 w = clamp(vInfo.zw, 0.0, 1.0);
          w += (vec2(vnoise(vWPos.xz * 2.3), vnoise(vWPos.xz * 2.3 + 40.0)) - 0.5) * 0.45;   // ragged, natural edges
          w = smoothstep(0.34, 0.66, w);
          tex = mix(mix(ground(l4.x, tuv, gdx, gdy), ground(l4.y, tuv, gdx, gdy), w.x),
                    mix(ground(l4.z, tuv, gdx, gdy), ground(l4.w, tuv, gdx, gdy), w.x), w.y);
        }
        tex.a = 1.0;
      } else {
        if (mode == 1) {                                 // facade: pick plain / window / door per bay & storey
          if (layer == ${L.TIMBER}.0 && cell.y < 0.5) layer = ${L.PLASTER}.0;   // plastered masonry ground floor
          if (storey) {
            if (cell.y < 0.5 && ch < 0.17) layer += 2.0;
            else if (ch < 0.93) layer += 1.0;
          }
        } else if (mode == 6) {                          // garage
          if (cell.y > -0.5 && cell.y < 0.5 && ch < 0.75) layer = ${L.GARAGE_DOOR}.0;
        } else if (mode == 7) {                          // churches & towers: tall windows, few doors
          if (storey) {
            if (cell.y < 0.5 && ch < 0.1) layer += 2.0;
            else if ((cell.y > 0.5 || floors < 1.5) && ch < 0.8) layer += 1.0;
          }
        }
        if (mode == 3) tex = waterTex(tuv, gdx, gdy);
        else tex = textureGrad(uAtlas, vec3(tuv, layer), gdx, gdy);
        if (mode == 5 && tex.a < 0.45) discard;          // cut-out foliage
      }
      vec3 alb = tex.rgb * mix(vec3(1.0), vTint, smoothstep(0.55, 0.9, tex.a));
      if (mode == 8 || mode == 5) {                      // break up tiling with large-scale variation
        float n = vnoise(vWPos.xz * 0.045) * 0.55 + vnoise(vWPos.xz * 0.21 + 31.0) * 0.45;
        alb *= 0.84 + 0.32 * n;
        if (mode == 5) alb *= 0.85 + 0.3 * vnoise(vWPos.xy * 0.9 + vWPos.z);
      }
      diffuseColor.rgb *= alb;
      vGlow = vec3(0.0);
      float glass = 1.0 - smoothstep(0.08, 0.35, tex.a);
      if ((mode == 1 || mode == 7) && glass > 0.0) {
        float lit = step(hash21(cell * 1.7 + seed + 3.1), 0.55 * uNight);
        vGlow = vec3(1.0, 0.74, 0.36) * glass * lit * 1.3;
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.35, glass * lit);
      }
      if (mode == 2) vGlow = vec3(1.0, 0.86, 0.6) * (0.15 + 2.2 * uNight);
    `)
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vGlow;');
};

// ------------------------------------------------------------------ world, player
const QUALITY = [[1.5, 2.5, 6], [1.5, 3.5, 9], [2.5, 4.5, 12], [2.5, 5.5, 16]];
const chunks = new ChunkManager(scene, material, world, heightBuffer);
const groundAt = (x, z) => chunks.topAt(x, z) ?? elev(x, z);
const player = new Player(camera, canvas, groundAt, { x0: 2, z0: 2, x1: meta.sizeX - 2, z1: meta.sizeZ - 2 });

function setQuality(q) {
  const [r0, r1, r2] = QUALITY[q];
  chunks.setRange(r0, r1, r2);
  scene.fog.near = r2 * BLOCK * 0.35; scene.fog.far = r2 * BLOCK * 0.98;
}
$('quality').value = params.get('q') ?? '1';
setQuality(+$('quality').value);
$('quality').onchange = (e) => { setQuality(+e.target.value); e.target.blur(); };

// spawn on the market square: nearest pedestrian street vertex to the town hall
function spawnPoint() {
  let best = null, bd = 1e9;
  for (const r of world.roads) {
    if (!['pedestrian', 'living_street', 'residential', 'footway'].includes(r.c)) continue;
    for (let i = 0; i < r.p.length; i += 2) {
      const d = Math.hypot(r.p[i] - meta.centre[0], r.p[i + 1] - meta.centre[1]);
      if (d > 14 && d < bd) { bd = d; best = [r.p[i], r.p[i + 1]]; }
    }
  }
  return best ?? meta.centre;
}
const spawn = spawnPoint();
const yawTo = (x, z, tx, tz) => Math.atan2(-(tx - x), -(tz - z));
if (params.has('x')) player.teleport(+params.get('x'), +params.get('z'), +(params.get('yaw') ?? 0));
else player.teleport(spawn[0], spawn[1], yawTo(spawn[0], spawn[1], meta.centre[0], meta.centre[1]));
if (params.has('pitch')) player.pitch = +params.get('pitch');
if (params.has('fly')) { player.fly = true; player.pos.y += +params.get('fly'); }

// landmarks menu
const named = world.buildings.filter((b) => b.n).map((b) => ({ n: b.n.split(';')[0], x: b.ob[0], z: b.ob[1], r: Math.max(b.ob[4], b.ob[5]) }));
{
  const sel = $('goto');
  sel.add(new Option('Marktplatz (start)', ''));
  [...named].sort((a, b) => a.n.localeCompare(b.n, 'de')).forEach((b) => sel.add(new Option(b.n, named.indexOf(b))));
  sel.onchange = () => {
    if (sel.value === '') player.teleport(spawn[0], spawn[1]);
    else {
      const b = named[+sel.value];
      // stand on the nearest road next to the landmark, looking at it
      let best = [b.x + b.r + 6, b.z], bd = 1e9;
      for (const r of world.roads) for (let i = 0; i < r.p.length; i += 2) {
        const d = Math.hypot(r.p[i] - b.x, r.p[i + 1] - b.z);
        if (d > b.r + 3 && d < bd) { bd = d; best = [r.p[i], r.p[i + 1]]; }
      }
      player.teleport(best[0], best[1], yawTo(best[0], best[1], b.x, b.z));
      player.pitch = 0.12;
    }
    sel.blur();
  };
}

// ------------------------------------------------------------------ day / night
let timeOfDay = +(params.get('t') ?? 10.5);
const LAT = (meta.bbox[1] + meta.bbox[3]) / 2 * Math.PI / 180, DECL = 14 * Math.PI / 180;
const sunDir = new THREE.Vector3(), lightDir = new THREE.Vector3();
const C = (r, g, b) => new THREE.Color(r, g, b);
const FOG_DAY = C(0.56, 0.70, 0.88), FOG_DUSK = C(0.80, 0.52, 0.36), FOG_NIGHT = C(0.02, 0.03, 0.06);
const SUN_DAY = C(1, 0.96, 0.9), SUN_LOW = C(1, 0.55, 0.28), MOON = C(0.45, 0.55, 0.8);
function updateSky() {
  const h = (timeOfDay - 12) * 15 * Math.PI / 180;
  const up = Math.sin(LAT) * Math.sin(DECL) + Math.cos(LAT) * Math.cos(DECL) * Math.cos(h);
  const east = -Math.cos(DECL) * Math.sin(h);
  const north = Math.cos(LAT) * Math.sin(DECL) - Math.sin(LAT) * Math.cos(DECL) * Math.cos(h);
  sunDir.set(east, up, -north).normalize();
  sky.material.uniforms.sunPosition.value.copy(sunDir);
  const day = THREE.MathUtils.smoothstep(up, -0.08, 0.12);         // 0 night .. 1 day
  const high = THREE.MathUtils.smoothstep(up, 0.0, 0.35);
  const night = 1 - day;
  uniforms.uNight.value = THREE.MathUtils.smoothstep(-up, -0.12, 0.1);
  if (up > -0.02) { lightDir.copy(sunDir); if (lightDir.y < 0.06) lightDir.y = 0.06; }
  else lightDir.set(-sunDir.x, Math.max(0.35, -sunDir.y), -sunDir.z);
  lightDir.normalize();
  sun.color.copy(SUN_LOW).lerp(SUN_DAY, high).lerp(MOON, night);
  sun.intensity = 4.2 * day * (0.35 + 0.65 * high) + 0.7 * night;
  hemi.intensity = 2.3 * day + 0.55 * night;
  hemi.color.setRGB(0.75, 0.86, 1).lerp(C(0.3, 0.38, 0.6), night);
  hemi.groundColor.setRGB(0.45, 0.42, 0.34).lerp(C(0.05, 0.06, 0.1), night);
  scene.fog.color.copy(FOG_DUSK).lerp(FOG_DAY, high).lerp(FOG_NIGHT, night);
  renderer.toneMappingExposure = 0.46 + 0.3 * night;
  stars.material.opacity = THREE.MathUtils.smoothstep(night, 0.6, 1);
  clouds.material.uniforms.uColor.value.copy(FOG_DUSK).lerp(C(1, 1, 1), high).multiplyScalar(0.12 + 0.88 * day);
  const hh = Math.floor(timeOfDay), mm = Math.floor((timeOfDay - hh) * 60);
  $('clock').textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
$('time').value = timeOfDay;
$('time').oninput = (e) => { timeOfDay = +e.target.value % 24; };
$('flow').checked = !params.has('t');
document.addEventListener('keydown', (e) => {
  if (e.code === 'KeyT') timeOfDay = (timeOfDay + 1) % 24;
  if (e.code === 'KeyG') timeOfDay = (timeOfDay + 23) % 24;
});

// ------------------------------------------------------------------ HUD
const namedRoads = world.roads.filter((r) => r.n);
for (const r of namedRoads) {
  r.bb = [1e9, 1e9, -1e9, -1e9];
  for (let i = 0; i < r.p.length; i += 2) { r.bb[0] = Math.min(r.bb[0], r.p[i]); r.bb[2] = Math.max(r.bb[2], r.p[i]); r.bb[1] = Math.min(r.bb[1], r.p[i + 1]); r.bb[3] = Math.max(r.bb[3], r.p[i + 1]); }
}
function segDist(p, x, z) {
  let best = 1e9;
  for (let j = 0; j + 3 < p.length; j += 2) {
    const dx = p[j + 2] - p[j], dz = p[j + 3] - p[j + 1], l2 = dx * dx + dz * dz;
    const t = l2 ? Math.max(0, Math.min(1, ((x - p[j]) * dx + (z - p[j + 1]) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - p[j] - t * dx, z - p[j + 1] - t * dz));
  }
  return best;
}
function whereAmI(x, z) {
  let street = null, sd = 22;
  for (const r of namedRoads) {
    if (x < r.bb[0] - sd || x > r.bb[2] + sd || z < r.bb[1] - sd || z > r.bb[3] + sd) continue;
    const d = segDist(r.p, x, z);
    if (d < sd) { sd = d; street = r.n; }
  }
  let place = null, pd = 1e9;
  for (const b of named) { const d = Math.hypot(b.x - x, b.z - z) - b.r; if (d < 22 && d < pd) { pd = d; place = b.n; } }
  return [place, street].filter(Boolean).join(' · ');
}

// maps: the corner minimap follows the player, the full map (M) shows the whole world and travels on click
const map = $('map'), mctx = map.getContext('2d');
const ROAD_COL = ['#fafafa', '#e8e4dc', '#d9d2c5', '#cfc6b0', '#b9a888', '#d0d0d0'];
const AREA_COL = { 2: '#d6cf9a', 3: '#7fae6e', 4: '#a9c98c', 5: '#b5d29a', 7: '#eadfb0', 8: '#8fd08a', 9: '#e4dfd6', 10: '#dcdcdc', 11: '#c9c4bd', 14: '#8fc3e8', 1: '#c1dba0' };
const bbox = (p) => { const bb = [1e9, 1e9, -1e9, -1e9]; for (let i = 0; i < p.length; i += 2) { bb[0] = Math.min(bb[0], p[i]); bb[2] = Math.max(bb[2], p[i]); bb[1] = Math.min(bb[1], p[i + 1]); bb[3] = Math.max(bb[3], p[i + 1]); } return bb; };
for (const a of world.areas) a.bb = bbox(a.p[0]);
for (const r of world.roads) r.bb ??= bbox(r.p);
for (const b of world.buildings) b.bb = bbox(b.p[0]);
/** paint the map centred on world point (cx, cz) at `sc` pixels per metre */
function paintMap(ctx, W, H, cx, cz, sc, labels) {
  const X = (x) => (x - cx) * sc + W / 2, Z = (z) => (z - cz) * sc + H / 2;
  const rx = W / 2 / sc, rz = H / 2 / sc;
  const vis = (bb) => bb[2] > cx - rx && bb[0] < cx + rx && bb[3] > cz - rz && bb[1] < cz + rz;
  const ring = (p) => { ctx.moveTo(X(p[0]), Z(p[1])); for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]), Z(p[i + 1])); ctx.closePath(); };
  const line = (p) => { ctx.beginPath(); ctx.moveTo(X(p[0]), Z(p[1])); for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]), Z(p[i + 1])); ctx.stroke(); };
  ctx.fillStyle = '#2a3038'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#cfe3b4'; ctx.fillRect(X(0), Z(0), meta.sizeX * sc, meta.sizeZ * sc);
  ctx.save(); ctx.beginPath(); ctx.rect(X(0), Z(0), meta.sizeX * sc, meta.sizeZ * sc); ctx.clip();
  for (const a of world.areas) { const c = AREA_COL[a.t]; if (!c || !vis(a.bb)) continue; ctx.fillStyle = c; ctx.beginPath(); a.p.forEach(ring); ctx.fill('evenodd'); }
  ctx.strokeStyle = '#8fc3e8'; ctx.lineCap = ctx.lineJoin = 'round';
  for (const w of world.waterways) { ctx.lineWidth = Math.max(1.5, w.w * sc); line(w.p); }
  for (const r of world.roads) {
    if (!vis(r.bb)) continue;
    ctx.strokeStyle = ROAD_COL[r.s]; ctx.lineWidth = Math.max(1.2, r.w * sc); line(r.p);
  }
  ctx.strokeStyle = '#555'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
  for (const r of world.rails) line(r.p);
  ctx.setLineDash([]);
  ctx.fillStyle = '#b79a82'; ctx.beginPath();
  for (const b of world.buildings) if (vis(b.bb)) b.p.forEach(ring);
  ctx.fill('evenodd');
  ctx.restore();
  if (labels && sc > 0.9) {
    ctx.font = `600 ${Math.round(W > 1400 ? 22 : 12)}px system-ui`; ctx.textAlign = 'center'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.fillStyle = '#3b2f24';
    for (const b of named) { if (Math.abs(b.x - cx) > rx || Math.abs(b.z - cz) > rz) continue; ctx.strokeText(b.n, X(b.x), Z(b.z)); ctx.fillText(b.n, X(b.x), Z(b.z)); }
    ctx.textAlign = 'start';
  }
  // player arrow
  const k = labels ? 0.55 * Math.min(devicePixelRatio, 2) : 1;
  ctx.save(); ctx.translate(X(player.pos.x), Z(player.pos.z)); ctx.rotate(-player.yaw); ctx.scale(k, k);
  ctx.fillStyle = '#d4281c'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, -16); ctx.lineTo(11, 12); ctx.lineTo(0, 6); ctx.lineTo(-11, 12); ctx.closePath(); ctx.stroke(); ctx.fill();
  ctx.restore();
}
function drawMap() {
  const W = map.width;
  paintMap(mctx, W, W, player.pos.x, player.pos.z, W / 340);
  mctx.fillStyle = '#222'; mctx.font = 'bold 22px system-ui'; mctx.fillText('N', W - 28, 28);
}

/** travel to any point of the world; points inside a building are moved to the nearest street */
function inRing(p, x, z) {
  let c = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > z) !== (p[j + 1] > z) && x < (p[j] - p[i]) * (z - p[i + 1]) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
  return c;
}
const insideBuilding = (x, z) => world.buildings.some((b) => x >= b.bb[0] && x <= b.bb[2] && z >= b.bb[1] && z <= b.bb[3] && inRing(b.p[0], x, z));
function travelTo(x, z) {
  x = Math.max(4, Math.min(meta.sizeX - 4, x)); z = Math.max(4, Math.min(meta.sizeZ - 4, z));
  if (insideBuilding(x, z)) {
    let best = null, bd = 1e9;
    for (const r of world.roads) for (let i = 0; i < r.p.length; i += 2) {
      const d = Math.hypot(r.p[i] - x, r.p[i + 1] - z);
      if (d < bd && !insideBuilding(r.p[i], r.p[i + 1])) { bd = d; best = [r.p[i], r.p[i + 1]]; }
    }
    if (best) [x, z] = best;
  }
  player.teleport(x, z);
  if (player.fly) player.pos.y += 40;
}

const big = $('bigmap'), bcv = $('bigcanvas'), bctx = bcv.getContext('2d');
const view = { x: 0, z: 0, sc: 1, open: false, dirty: false };
const minScale = () => Math.min(bcv.clientWidth / meta.sizeX, bcv.clientHeight / meta.sizeZ) * 0.5;
function drawBig() {
  view.dirty = false;
  if (!view.open) return;
  const d = Math.min(devicePixelRatio, 2), W = Math.round(bcv.clientWidth * d), H = Math.round(bcv.clientHeight * d);
  if (bcv.width !== W || bcv.height !== H) { bcv.width = W; bcv.height = H; }
  paintMap(bctx, W, H, view.x, view.z, view.sc * d, true);
}
const redrawBig = () => { if (view.open && !view.dirty) { view.dirty = true; requestAnimationFrame(drawBig); } };
const toWorld = (e) => { const r = bcv.getBoundingClientRect(); return [view.x + (e.clientX - r.left - r.width / 2) / view.sc, view.z + (e.clientY - r.top - r.height / 2) / view.sc]; };
function zoomAt(e, f) {
  const [wx, wz] = toWorld(e), sc = Math.max(minScale(), Math.min(6, view.sc * f));
  view.x = wx - (wx - view.x) * view.sc / sc; view.z = wz - (wz - view.z) * view.sc / sc; view.sc = sc;
  redrawBig();
}
function openMap() {
  if (view.open) return;
  view.open = true; big.style.display = 'flex';
  view.sc = Math.min(bcv.clientWidth / meta.sizeX, bcv.clientHeight / meta.sizeZ) * 0.96;
  view.x = meta.sizeX / 2; view.z = meta.sizeZ / 2;
  document.exitPointerLock?.();
  redrawBig();
}
function closeMap(relock) {
  if (!view.open) return;
  view.open = false; big.style.display = 'none';
  if (started && relock && !('ontouchstart' in window)) canvas.requestPointerLock?.();
}
{
  const ptr = new Map(); let moved = 0, pinch = 0;
  bcv.addEventListener('pointerdown', (e) => { bcv.setPointerCapture(e.pointerId); ptr.set(e.pointerId, e); if (ptr.size === 1) moved = 0; pinch = 0; });
  bcv.addEventListener('pointermove', (e) => {
    $('bighint').textContent = whereAmI(...toWorld(e)) || 'Click anywhere to travel there';
    const prev = ptr.get(e.pointerId);
    if (!prev) return;
    ptr.set(e.pointerId, e);
    if (ptr.size === 1) {
      view.x -= (e.clientX - prev.clientX) / view.sc; view.z -= (e.clientY - prev.clientY) / view.sc;
      moved += Math.abs(e.clientX - prev.clientX) + Math.abs(e.clientY - prev.clientY);
    } else {
      const [a, b] = [...ptr.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) zoomAt({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }, d / pinch);
      pinch = d; moved = 99;
    }
    view.x = Math.max(0, Math.min(meta.sizeX, view.x)); view.z = Math.max(0, Math.min(meta.sizeZ, view.z));
    redrawBig();
  });
  const up = (e) => {
    if (!ptr.delete(e.pointerId)) return;
    pinch = 0;
    if (e.type !== 'pointerup' || ptr.size || moved > 6) return;
    const [x, z] = toWorld(e);
    if (x < 0 || z < 0 || x > meta.sizeX || z > meta.sizeZ) return;
    travelTo(x, z);
    closeMap(true);
  };
  bcv.addEventListener('pointerup', up); bcv.addEventListener('pointercancel', up);
  bcv.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  addEventListener('resize', redrawBig);
  $('bigclose').onclick = () => closeMap(true);
  $('mapwrap').onclick = openMap;
  document.addEventListener('keydown', (e) => {
    if (e.code === 'KeyM') view.open ? closeMap(true) : openMap();
    if (e.code === 'Escape') closeMap(false);
  });
}

// ------------------------------------------------------------------ start / pause overlay
const overlay = $('overlay'), go = $('go');
let started = false, ready = false;
overlay.addEventListener('click', () => {
  if (!ready) return;
  started = true; overlay.style.display = 'none';
  canvas.requestPointerLock?.();
});
canvas.addEventListener('click', () => { if (started && !player.locked) canvas.requestPointerLock?.(); });
player.onLock = (locked) => { if (!locked && started && !view.open && !('ontouchstart' in window)) { go.textContent = 'Click to continue'; overlay.style.display = 'flex'; } };

// ------------------------------------------------------------------ main loop
await chunks.ready;
chunks.update(player.pos.x, player.pos.z);
const initialJobs = Math.max(1, chunks.pending);
const clock = new THREE.Clock();
let acc = 0, frames = 0, fps = 0, slow = 0, tAll = 0;
window.__world = { player, chunks, world, scene, camera, renderer, setTime: (t) => { timeOfDay = t; } };

function frame() {
  const dt = Math.min(0.1, clock.getDelta());
  tAll += dt;
  if (!ready) {
    const done = 1 - chunks.pending / initialJobs;
    document.querySelector('#bar i').style.width = Math.round(done * 100) + '%';
    if (chunks.topAt(player.pos.x, player.pos.z) !== null && done > 0.45) {
      ready = true; go.textContent = 'Click to explore'; go.classList.remove('wait'); $('bar').style.display = 'none';
      player.teleport(player.pos.x, player.pos.z);
      if (params.has('fly')) player.pos.y += +params.get('fly');
      if (params.has('auto')) { started = true; overlay.style.display = 'none'; }
    }
  }
  if (started && view.open) { /* paused while the map is open */ } else if (started) player.update(dt); else { player.camera.position.set(player.pos.x, player.pos.y + 1.68, player.pos.z); player.camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ'); if (!params.has('x') && ready) player.yaw += dt * 0.05; }
  if ($('flow').checked && started) { timeOfDay = (timeOfDay + dt / 60) % 24; $('time').value = timeOfDay; }
  updateSky();

  // sun & shadow frustum follow the player (snapped to avoid shimmering)
  const cx = Math.round(camera.position.x / 4) * 4, cy = Math.round(camera.position.y / 4) * 4, cz = Math.round(camera.position.z / 4) * 4;
  sun.target.position.set(cx, cy, cz);
  sun.position.set(cx + lightDir.x * 400, cy + lightDir.y * 400, cz + lightDir.z * 400);
  sky.position.copy(camera.position); stars.position.copy(camera.position);
  clouds.position.set(camera.position.x, 520, camera.position.z);
  uniforms.uTime.value = tAll; clouds.material.uniforms.uTime.value = tAll;

  acc += dt; frames++; slow += dt;
  if (slow > 0.2) {
    slow = 0;
    chunks.update(player.pos.x, player.pos.z);
    drawMap(); redrawBig();
    updateLamps(player.pos.x, player.pos.z, uniforms.uNight.value);
    $('place').textContent = whereAmI(player.pos.x, player.pos.z) || ' ';
  }
  if (acc > 0.5) {
    fps = Math.round(frames / acc); acc = 0; frames = 0;
    const lon = meta.bbox[0] + player.pos.x / meta.sizeX * (meta.bbox[2] - meta.bbox[0]);
    const lat = meta.bbox[3] - player.pos.z / meta.sizeZ * (meta.bbox[3] - meta.bbox[1]);
    $('stats').textContent = `${lat.toFixed(5)}° N  ${lon.toFixed(5)}° E\n${Math.round(player.pos.y + meta.minElevation)} m a.s.l.${player.fly ? '  ✈ flying' : ''}\n${fps} fps · ${chunks.stats.chunks} chunks · ${(chunks.stats.tris / 1e6).toFixed(2)} M tris${chunks.pending ? ' · loading ' + chunks.pending : ''}`;
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
frame();
