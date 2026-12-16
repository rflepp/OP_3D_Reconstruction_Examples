import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// distance to the true (CT) bone, 0.5 mm per colour: blue = on the bone, orange/red = off
const RAMP = ['#2a78d6', '#4f8fdc', '#7fa9e0', '#b3c3db', '#dccbb9', '#f0a682', '#eb6834', '#d9452b', '#b3261e'];
const STEP_MM = 0.5;

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const color = (name) => new THREE.Color().setStyle(css(name));
const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
};

// ---------------------------------------------------------------- theme
const themeHooks = [];
document.querySelector('.theme-toggle').addEventListener('click', () => {
  document.documentElement.dataset.theme = isDark() ? 'light' : 'dark';
  try { localStorage.setItem('theme', document.documentElement.dataset.theme); } catch {}
  themeHooks.forEach((fn) => fn());
});
try {
  const saved = localStorage.getItem('theme');
  if (saved) document.documentElement.dataset.theme = saved;
} catch {}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => themeHooks.forEach((fn) => fn()));

// ---------------------------------------------------------------- loading (through fetch, so the encrypted build can serve it)
const blobs = new Map();
async function blobUrl(path) {
  if (!blobs.has(path)) blobs.set(path, fetch(path).then((r) => r.blob()).then((b) => URL.createObjectURL(b)));
  return blobs.get(path);
}
const getJSON = async (path) => (await fetch(path)).json();
function bytes(b64) {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}
function geometry(m) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bytes(m.v)), 3));
  g.setIndex(new THREE.BufferAttribute(m.wide ? new Uint32Array(bytes(m.f)) : new Uint16Array(bytes(m.f)), 1));
  g.computeVertexNormals();
  if (m.d) {
    g.userData.d = new Uint8Array(bytes(m.d));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(m.n * 3), 3));
    paint(g);
  }
  return g;
}
function paint(g) {
  const d = g.userData.d, col = g.getAttribute('color'), c = new THREE.Color(), none = color('--theirs');
  for (let i = 0; i < d.length; i++) {
    if (d[i] === 255) c.copy(none);
    else c.setStyle(RAMP[Math.min(RAMP.length - 1, Math.floor((d[i] * 0.05) / STEP_MM))]);
    col.setXYZ(i, c.r, c.g, c.b);
  }
  col.needsUpdate = true;
}
async function texture(path) {
  const t = await new THREE.TextureLoader().loadAsync(await blobUrl(path));
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ramp legends
document.querySelectorAll('.ramp-legend').forEach((el) => {
  el.innerHTML = `<span>distance to true bone</span><span class="mono">0</span><span class="ramp">${RAMP.map((c) => `<span style="background:${c}"></span>`).join('')}</span><span class="mono">4.5 mm</span><span><span class="sw" style="background:var(--theirs)"></span>beyond the CT</span>`;
});

// images
document.querySelectorAll('img[data-src]').forEach(async (img) => { img.src = await blobUrl(img.dataset.src); });

// ---------------------------------------------------------------- shared 3D stage
const BONE = { light: '#e9e3d5', dark: '#d9d1c0' };
const boneColor = () => new THREE.Color().setStyle(isDark() ? BONE.dark : BONE.light);

class Stage {
  constructor(fig, camera, scenes = 1) {
    this.fig = fig;
    this.canvas = fig.querySelector('canvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.camera = camera;
    this.scenes = Array.from({ length: scenes }, () => this.makeScene());
    this.scene = this.scenes[0];
    this.lines = [];
    this.grounds = [];
    this.pending = false;
    themeHooks.push(() => { this.applyColors(); this.render(); });
    new ResizeObserver(() => this.resize()).observe(fig);
  }
  makeScene() {
    const scene = new THREE.Scene();
    scene.environment = this.env;
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 0.9);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    scene.add(hemi, key, key.target);
    scene.userData.key = key;
    return scene;
  }
  // a floor that only shows the soft shadow of the bones (z up)
  ground(scene, z, half) {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(half * 8, half * 8), new THREE.ShadowMaterial({ opacity: 0.2 }));
    floor.receiveShadow = true;
    const sun = new THREE.DirectionalLight(0xffffff, 0.45);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.radius = 5;
    sun.shadow.bias = -0.0004;
    scene.add(floor, sun, sun.target);
    const g = { floor, sun, half };
    this.grounds.push(g);
    this.placeGround(g, z, half);
    return g;
  }
  placeGround(g, z, half) {
    g.floor.position.set(0, 0, z);
    g.sun.position.set(half * 0.25, -half * 0.35, z + half * 4);
    g.sun.target.position.set(0, 0, z);
    const c = g.sun.shadow.camera;
    Object.assign(c, { left: -half * 1.6, right: half * 1.6, top: half * 1.6, bottom: -half * 1.6, near: 1, far: half * 10 });
    c.updateProjectionMatrix();
  }
  applyColors() {
    this.scenes.forEach((sc) => { sc.background = color('--stage'); });
    this.grounds.forEach((g) => { g.floor.material.opacity = isDark() ? 0.45 : 0.18; });
    this.onTheme?.();
  }
  resize() {
    const r = this.fig.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.lines.forEach((m) => m.resolution.set(r.width, r.height));
    this.onResize?.(r.width / this.scenes.length / r.height);
    this.render();
  }
  render() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      const target = this.target ?? new THREE.Vector3();
      for (const sc of this.scenes) {
        sc.userData.key.position.copy(this.camera.position);
        sc.userData.key.target.position.copy(target);
      }
      if (this.scenes.length === 1) { this.renderer.render(this.scene, this.camera); return; }
      const size = this.renderer.getSize(new THREE.Vector2());
      const w = size.x / this.scenes.length;
      this.renderer.setScissorTest(true);
      this.scenes.forEach((sc, i) => {
        this.renderer.setViewport(i * w, 0, w, size.y);
        this.renderer.setScissor(i * w, 0, w, size.y);
        this.renderer.render(sc, this.camera);
      });
      this.renderer.setScissorTest(false);
    });
  }
  ready() { this.applyColors(); this.resize(); this.fig.querySelector('.loading')?.remove(); }
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const onVisible = (el, fn) => new IntersectionObserver(([e]) => fn(e.isIntersecting), { threshold: 0.25 }).observe(el);

// ---------------------------------------------------------------- 1 · the C-arm setup
async function mountSetup() {
  const fig = document.getElementById('setup');
  const data = await getJSON('data/setup.json');
  const up = new THREE.Vector3(...data.up);
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 8000);
  camera.up.copy(up);
  const stage = new Stage(fig, camera);
  const controls = new OrbitControls(camera, stage.canvas);
  controls.enableDamping = false;
  controls.addEventListener('change', () => stage.render());

  const mats = {
    plain: new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.5 }),
    error: new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0, vertexColors: true, side: THREE.DoubleSide, envMapIntensity: 0.5 }),
    ct: new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0, transparent: true, opacity: 0.38, depthWrite: false }),
    frame: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 }),
    beam: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.35 }),
    cone: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.045, depthWrite: false, side: THREE.DoubleSide }),
    source: new THREE.MeshBasicMaterial(),
    halo: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.18, depthWrite: false }),
  };
  const outlineMat = new LineMaterial({ linewidth: 2.5, transparent: true, opacity: 0.95 });
  stage.lines.push(outlineMat);
  stage.onTheme = () => {
    mats.plain.color = color('--plan');
    mats.ct.color = color('--shaft');
    mats.frame.color = color('--muted');
    mats.beam.color = color('--muted');
    mats.cone.color = color('--muted');
    mats.source.color = color('--ach');
    mats.halo.color = color('--ach');
    outlineMat.color = color('--plan');
    groups.forEach((g) => g.femur.geometry.userData.d && paint(g.femur.geometry));
  };

  const ct = new THREE.Mesh(geometry(data.ct), mats.ct);
  ct.renderOrder = 2;
  ct.visible = false;
  stage.scene.add(ct);

  const quadGeom = (c) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(c.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return g;
  };
  const textures = new Map();
  const groups = new Map();
  for (const [tag, t] of Object.entries(data.tags)) {
    const group = new THREE.Group();
    const beams = new THREE.Group();
    const dets = [];
    for (const d of t.detectors) {
      if (!textures.has(d.image)) textures.set(d.image, texture(d.image));
      const quad = new THREE.Mesh(quadGeom(d.corners), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }));
      textures.get(d.image).then((tx) => { quad.material.map = tx; quad.material.needsUpdate = true; stage.render(); });
      group.add(quad);
      const loop = [...d.corners, d.corners[0]].map((p) => new THREE.Vector3(...p));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(loop), mats.frame));
      const src = new THREE.Vector3(...d.source);
      const seg = d.corners.flatMap((p) => [src, new THREE.Vector3(...p)]);
      beams.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(seg), mats.beam));
      const cone = new THREE.BufferGeometry();
      cone.setAttribute('position', new THREE.Float32BufferAttribute([...d.source, ...d.corners.flat()], 3));
      cone.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1]);
      beams.add(new THREE.Mesh(cone, mats.cone));
      const s = new THREE.Mesh(new THREE.SphereGeometry(7, 24, 16), mats.source);
      s.position.copy(src);
      const h = new THREE.Mesh(new THREE.SphereGeometry(16, 24, 16), mats.halo);
      h.position.copy(src);
      group.add(s, h);
      for (const line of d.outline) {
        const lg = new LineGeometry();
        lg.setPositions(line.flat().concat(line[0]));
        const l = new Line2(lg, outlineMat);
        l.computeLineDistances();
        group.add(l);
      }
      dets.push(d);
    }
    group.add(beams);
    const femur = new THREE.Mesh(geometry(t.femur), mats.error);
    group.add(femur);
    group.visible = false;
    stage.scene.add(group);
    groups.set(tag, { group, beams, femur, dets, t });
  }

  // camera: from the side of the sources (as the C-arm sees it), slightly raised
  const target = new THREE.Vector3();
  stage.target = target;
  const k2 = data.tags.k2.detectors;
  const sideways = (dir, deg, raise) => {
    const v = dir.clone().addScaledVector(up, -dir.dot(up)).normalize();
    v.applyAxisAngle(up, THREE.MathUtils.degToRad(deg));
    v.applyAxisAngle(new THREE.Vector3().crossVectors(v, up).normalize(), THREE.MathUtils.degToRad(raise));
    return v.normalize();
  };
  const mean = k2.reduce((a, d) => a.add(new THREE.Vector3(...d.source).normalize()), new THREE.Vector3()).normalize();
  const homes = { carm: sideways(mean, -16, 14), 0: sideways(new THREE.Vector3(...k2[0].source), 0, 4), 1: sideways(new THREE.Vector3(...k2[1].source), 0, 4) };
  let current = 'k2';
  let dir = homes.carm.clone();
  const radiusOf = (tag) => Math.max(...groups.get(tag).dets.flatMap((d) => d.corners.map((p) => Math.hypot(...p))));
  const place = () => {
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const dist = (radiusOf(current) * 0.8) / Math.sin(fov / 2) / Math.min(1, camera.aspect);
    camera.position.copy(target).addScaledVector(dir, dist);
    controls.target.copy(target);
    camera.updateProjectionMatrix();
    controls.update();
    stage.render();
  };
  stage.onResize = (aspect) => { camera.aspect = aspect; camera.updateProjectionMatrix(); };

  const opt = (id) => document.getElementById(id);
  const apply = () => {
    for (const [tag, g] of groups) {
      g.group.visible = tag === current;
      g.femur.material = opt('opt-error').checked ? mats.error : mats.plain;
      g.beams.visible = opt('opt-beams').checked;
    }
    ct.visible = opt('opt-ct').checked;
    const t = groups.get(current).t;
    document.getElementById('setup-mm').innerHTML = `${t.mean_mm.toFixed(2)}<span style="font-size:15px"> mm</span>`;
    document.getElementById('setup-caption').textContent = `reconstructed from ${t.views} X-rays`;
    document.querySelectorAll('#setup-table [data-tag]').forEach((el) => {
      el.style.color = el.dataset.tag === current ? 'var(--text)' : '';
      el.style.fontWeight = el.dataset.tag === current ? '600' : '';
    });
    stage.render();
  };
  // table values and the label of the all-views tab from the data
  for (const [tag, g] of groups) {
    document.querySelectorAll(`#setup-table dd[data-tag="${tag}"]`).forEach((el) => { el.textContent = `${g.t.mean_mm.toFixed(2)} mm`; });
    document.querySelectorAll(`#setup-table dt[data-tag="${tag}"], #setup-seg button[data-tag="${tag}"]`).forEach((el) => { el.textContent = `${g.t.views} X-rays`; });
  }
  document.querySelectorAll('#setup-seg button').forEach((b) => b.addEventListener('click', () => {
    current = b.dataset.tag;
    document.querySelectorAll('#setup-seg button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    dir = camera.position.clone().sub(target).normalize();
    apply();
    place();
  }));
  ['opt-error', 'opt-ct', 'opt-beams'].forEach((id) => opt(id).addEventListener('change', apply));
  fig.querySelectorAll('.stage-views button').forEach((b) => b.addEventListener('click', () => { dir = homes[b.dataset.view].clone(); place(); }));

  // scan-in: the femur appears from the condyles up, a scan plane travels with the cut
  const clip = new THREE.Plane(up.clone().negate(), 1e9);
  mats.error.clippingPlanes = [clip];
  mats.plain.clippingPlanes = [clip];
  const scanMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
  const ringMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const scan = new THREE.Group();
  scan.add(new THREE.Mesh(new THREE.CircleGeometry(42, 72), scanMat), new THREE.Mesh(new THREE.RingGeometry(41, 43, 72), ringMat));
  scan.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), up);
  scan.visible = false;
  stage.scene.add(scan);
  const prevTheme = stage.onTheme;
  stage.onTheme = () => { prevTheme(); scanMat.color = color('--plan'); ringMat.color = color('--plan'); };
  let scanning = 0;
  const runScan = () => {
    const pos = groups.get(current).femur.geometry.getAttribute('position');
    let lo = Infinity, hi = -Infinity, cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < pos.count; i++) {
      const h = pos.getX(i) * up.x + pos.getY(i) * up.y + pos.getZ(i) * up.z;
      lo = Math.min(lo, h); hi = Math.max(hi, h);
      cx += pos.getX(i); cy += pos.getY(i); cz += pos.getZ(i);
    }
    const centre = new THREE.Vector3(cx, cy, cz).divideScalar(pos.count);
    centre.addScaledVector(up, -centre.dot(up));
    const id = ++scanning, t0 = performance.now(), T = 1900;
    scan.visible = true;
    const step = (now) => {
      if (id !== scanning) return;
      const t = Math.min(1, (now - t0) / T), h = lo - 2 + (hi - lo + 4) * ease(t);
      clip.constant = h;
      scan.position.copy(centre).addScaledVector(up, h);
      if (t < 1) requestAnimationFrame(step);
      else { clip.constant = 1e9; scan.visible = false; }
      stage.render();
    };
    requestAnimationFrame(step);
  };
  let seen = false;
  onVisible(fig, (v) => { if (v && !seen) { seen = true; runScan(); } });
  document.querySelectorAll('#setup-seg button').forEach((b) => b.addEventListener('click', runScan));

  stage.ready();
  apply();
  place();
}

// ---------------------------------------------------------------- 3 · the five femora
const lineupData = getJSON('data/lineup.json');

async function mountLineup() {
  const fig = document.getElementById('lineup');
  const data = await lineupData;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 2000);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -1000, 90);
  camera.lookAt(0, 0, 0);
  const stage = new Stage(fig, camera);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0, vertexColors: true, envMapIntensity: 0.5 });
  const sets = {};
  let spacing = 0, zmin = Infinity, zmax = -Infinity;
  for (const tag of ['k3', 'all']) {
    const rows = data[tag];
    sets[tag] = rows.map((r) => {
      const g = geometry(r);
      g.computeBoundingBox();
      const b = g.boundingBox;
      spacing = Math.max(spacing, b.max.x - b.min.x, b.max.y - b.min.y);
      zmin = Math.min(zmin, b.min.z);
      zmax = Math.max(zmax, b.max.z);
      const pivot = new THREE.Group();
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = true;
      pivot.add(mesh);
      pivot.visible = false;
      stage.scene.add(pivot);
      return { pivot, r };
    });
  }
  spacing *= 1.12;
  stage.onTheme = () => Object.values(sets).flat().forEach(({ pivot }) => paint(pivot.children[0].geometry));
  const zc = (zmin + zmax) / 2, halfZ = (zmax - zmin) / 2 * 1.08;
  stage.target = new THREE.Vector3(0, 0, zc);
  camera.position.set(0, -1000, zc + 300);
  camera.lookAt(0, 0, zc);
  stage.ground(stage.scene, zmin - 0.5, spacing * 3);
  stage.onResize = (aspect) => {
    let hw = spacing * 2.5, hh = hw / aspect;
    if (hh < halfZ) { hh = halfZ; hw = hh * aspect; }
    Object.assign(camera, { left: -hw, right: hw, top: hh, bottom: -hh });
    camera.updateProjectionMatrix();
  };
  let current = 'k3';
  const names = document.getElementById('lineup-names');
  const show = () => {
    for (const [tag, list] of Object.entries(sets)) {
      list.forEach(({ pivot }, i) => { pivot.visible = tag === current; pivot.position.set((i - 2) * spacing, 0, 0); });
    }
    names.innerHTML = sets[current].map(({ r }) =>
      `<div><b>${r.mean_mm.toFixed(2)}<small>mm</small></b><span>femur ${r.specimen} · ${r.views} X-rays</span></div>`).join('');
    stage.render();
  };
  document.querySelectorAll('#lineup-seg button').forEach((b) => b.addEventListener('click', () => {
    current = b.dataset.tag;
    document.querySelectorAll('#lineup-seg button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    show();
  }));

  // turntable: all femora turn about their own long axis; drag to turn by hand
  let angle = -0.6, last = performance.now(), dragging = false, px = 0, visible = false, idleUntil = 0;
  stage.canvas.addEventListener('pointerdown', (e) => { dragging = true; px = e.clientX; stage.canvas.setPointerCapture(e.pointerId); });
  stage.canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    angle += (e.clientX - px) * 0.01;
    px = e.clientX;
    idleUntil = performance.now() + 2500;
  });
  stage.canvas.addEventListener('pointerup', () => { dragging = false; });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(fig);
  const tick = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (visible) {
      if (!dragging && now > idleUntil) angle += dt * 0.45;
      Object.values(sets).flat().forEach(({ pivot }) => { pivot.rotation.z = angle; });
      stage.render();
    }
    requestAnimationFrame(tick);
  };
  stage.ready();
  show();
  requestAnimationFrame(tick);
}

mountSetup().catch((e) => { console.error(e); document.querySelector('#setup .loading').textContent = 'Could not load the 3D view.'; });
mountLineup().catch((e) => { console.error(e); document.querySelector('#lineup .loading').textContent = 'Could not load the 3D view.'; });
