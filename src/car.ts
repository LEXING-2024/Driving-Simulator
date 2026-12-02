import * as THREE from 'three';
import { CarModel, SEDAN, SUV, type CarSpec } from './vehicle/CarModel';
import { clamp, damp, rad } from './core/math';

/**
 * 车辆调试台（1:1）。
 *
 * 这个页面不加载 world.json / DEM，只加载车模与度量参照物，几秒内就能打开。
 * 所有参照物都是真实米制：1 m 网格、3.25 m 车道、2.5×5.3 m 车位、1.75 m 人形。
 * 右侧滑块与 URL 参数同步，可以把当前姿态的链接直接发给别人复现。
 */

type ViewName = 'three' | 'front' | 'side' | 'rear' | 'top' | 'wheel';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
if (params.get('ui') === '0') document.body.classList.add('no-ui');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const bgCanvas = document.createElement('canvas');
bgCanvas.width = 4;
bgCanvas.height = 256;
const bgCtx = bgCanvas.getContext('2d')!;
const grad = bgCtx.createLinearGradient(0, 0, 0, 256);
grad.addColorStop(0, '#0b0e13');
grad.addColorStop(0.55, '#171c23');
grad.addColorStop(1, '#39414b');
bgCtx.fillStyle = grad;
bgCtx.fillRect(0, 0, 4, 256);
const bgTex = new THREE.CanvasTexture(bgCanvas);
bgTex.colorSpace = THREE.SRGBColorSpace;
scene.background = bgTex;
scene.fog = new THREE.Fog(0x07090d, 30, 70);

// 摄影棚环境：自己搭一个小房间 + 灯带，再用 PMREM 烘成环境贴图。
// 白车"像不像真的"几乎全看车身上那几条连续的反射高光 —— 顶部柔光箱 + 两条贯穿全车的
// 长条灯才能在腰线/引擎盖上拉出长高光，比任何几何细节都管用。RoomEnvironment 做不到这点。
function studioEnv() {
  const s = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(36, 18, 36),
    new THREE.MeshBasicMaterial({ color: 0x0c0f13, side: THREE.BackSide })
  );
  s.add(room);
  const panel = (
    w: number, h: number, c: number,
    pos: [number, number, number], rot: [number, number, number]
  ) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })
    );
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    s.add(m);
  };
  panel(24, 9, 0xffffff, [0, 8.2, 0], [Math.PI / 2, 0, 0]); // 顶部柔光箱
  panel(26, 1.4, 0xffffff, [-6.4, 4.3, 0], [0, Math.PI / 2, 0]); // 左长条灯
  panel(26, 1.4, 0xffffff, [6.4, 4.3, 0], [0, -Math.PI / 2, 0]); // 右长条灯
  panel(13, 4.4, 0xdce8ff, [0, 2.4, -13], [0, 0, 0]); // 车头冷白补光
  panel(26, 26, 0x252b33, [0, -2.6, 0], [-Math.PI / 2, 0, 0]); // 地面反弹
  return s;
}
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(studioEnv(), 0.02, 0.1, 60).texture;
scene.environmentIntensity = 1.25;

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.08, 200);

// ---------- 灯光 ----------
scene.add(new THREE.HemisphereLight(0xa9bdd6, 0x0a0c10, 0.5));
const key = new THREE.DirectionalLight(0xfff3e2, 1.25);
key.position.set(8, 12, 7);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -11;
key.shadow.camera.right = 11;
key.shadow.camera.top = 11;
key.shadow.camera.bottom = -11;
key.shadow.camera.near = 1;
key.shadow.camera.far = 40;
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.02;
scene.add(key);
const rim = new THREE.DirectionalLight(0x8fb0d8, 0.6);
rim.position.set(-9, 6, -8);
scene.add(rim);
const fill = new THREE.DirectionalLight(0xffd9bd, 0.3);
fill.position.set(2, 3, 12);
scene.add(fill);

// ---------- 地面 ----------
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(90, 90),
  new THREE.MeshStandardMaterial({ color: 0x272c34, roughness: 0.88, metalness: 0.06 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;

// 车底的接触阴影（AO 贴图）：真车照片里车身与地面之间一定有一层黑，缺了这块就"飘"
{
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g2 = c.getContext('2d')!;
  const rg = g2.createRadialGradient(128, 64, 6, 128, 64, 120);
  rg.addColorStop(0, 'rgba(0,0,0,0.62)');
  rg.addColorStop(0.45, 'rgba(0,0,0,0.34)');
  rg.addColorStop(1, 'rgba(0,0,0,0)');
  g2.fillStyle = rg;
  g2.fillRect(0, 0, 256, 128);
  const tex = new THREE.CanvasTexture(c);
  const ao = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 2.6),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.95 })
  );
  ao.rotation.x = -Math.PI / 2;
  ao.position.y = 0.008;
  ao.renderOrder = 1;
  scene.add(ao);
}
scene.add(floor);

const grid = new THREE.GridHelper(60, 60, 0x46505e, 0x262b33);
(grid.material as THREE.Material).transparent = true;
(grid.material as THREE.Material).opacity = 0.55;
grid.position.y = 0.002;
scene.add(grid);

// ---------- 车（轿车 / SUV 可切换） ----------
let spec: CarSpec = params.get('body') === 'suv' ? SUV : SEDAN;
let model = new CarModel(0xeef1f4, spec);
scene.add(model.group);

/** 换一套车身规格：拆旧车，按新规格重建，再重画尺寸线 */
function setCar(next: CarSpec) {
  scene.remove(model.group);
  model.group.traverse((o: any) => {
    o.geometry?.dispose?.();
    if (o.material) {
      const arr = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of arr) {
        m.map?.dispose?.();
        m.dispose?.();
      }
    }
  });
  spec = next;
  model = new CarModel(0xeef1f4, spec);
  scene.add(model.group);
  model.ackermann = state.ackermann;
  model.glassMesh.visible = state.glass;
  buildDims(spec);
  views = makeViews(spec);
  Object.assign(goal, views[state.view]);
  updateReadout();
  updateHeadline(spec);

  document.querySelectorAll<HTMLElement>('[data-body]').forEach((b) => {
    b.classList.toggle('on', b.dataset.body === spec.id);
  });
  const q = new URLSearchParams(location.search);
  if (spec.id === 'suv') q.set('body', 'suv');
  else q.delete('body');
  history.replaceState(null, '', `${location.pathname}?${q.toString()}`);
}

// ---------- 参照物 ----------
const refGroup = new THREE.Group();
scene.add(refGroup);

const paintWhite = new THREE.MeshBasicMaterial({ color: 0xd8d2c4, transparent: true, opacity: 0.55 });
const paintFaint = new THREE.MeshBasicMaterial({ color: 0xd8d2c4, transparent: true, opacity: 0.28 });

function flat(w: number, d: number, x: number, z: number, mat: THREE.Material) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, 0.006, z);
  return m;
}

// 2.5 × 5.3 m 标准车位（车正好停在框内）
const bayZ = 0.07;
refGroup.add(flat(0.1, 5.3, -1.25, bayZ, paintWhite));
refGroup.add(flat(0.1, 5.3, 1.25, bayZ, paintWhite));
refGroup.add(flat(2.5, 0.1, 0, bayZ - 2.65, paintWhite));
refGroup.add(flat(2.5, 0.1, 0, bayZ + 2.65, paintWhite));

// 3.25 m × 2 的参照车道
const roadX = 7.2;
const road = flat(7.5, 20, roadX, 0, new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.95 }));
road.position.y = 0.004;
refGroup.add(road);
for (const dx of [-3.6, 3.6]) {
  const line = flat(0.15, 20, roadX + dx, 0, paintWhite);
  line.position.y = 0.007;
  refGroup.add(line);
}
for (let z = -9; z <= 9; z += 1.8) {
  const dash = flat(0.12, 1.05, roadX, z, paintFaint);
  dash.position.y = 0.007;
  refGroup.add(dash);
}

// 1.75 m 人形
const human = buildHuman();
human.position.set(-2.9, 0, 2.55);
human.rotation.y = 0.55;
refGroup.add(human);

// 2 m 高度尺
const rulerX = -3.75;
const rulerZ = -0.4;
const rulerParts: THREE.BufferGeometry[] = [boxGeo(0.035, 2.1, 0.035, rulerX, 1.05, rulerZ)];
for (let y = 0.5; y <= 2.0; y += 0.5) {
  rulerParts.push(boxGeo(0.22, 0.012, 0.012, rulerX, y, rulerZ));
}
const ruler = new THREE.Mesh(mergeSimple(rulerParts), new THREE.MeshBasicMaterial({ color: 0xcfc8ba }));
refGroup.add(ruler);

// 参照标签
function addRefLabel(text: string, x: number, y: number, z: number) {
  const s = makeLabel(text, '#e8e2d6');
  s.position.set(x, y, z);
  refGroup.add(s);
}
addRefLabel('1.75 m 人形', -3.2, 1.95, 2.55);
addRefLabel('3.25 m 车道', roadX, 0.55, -10.6);
addRefLabel('2.5 × 5.3 m 车位', 0, 0.36, 3.35);
addRefLabel('1 m 网格', 2.6, 0.3, 4.4);

// ---------- 尺寸线（按当前规格重建） ----------
const dimGroup = new THREE.Group();
scene.add(dimGroup);
const dimMat = new THREE.LineBasicMaterial({ color: 0xd8a866, transparent: true, opacity: 0.9 });

function updateHeadline(sp: CarSpec) {
  const head = document.getElementById('headline');
  if (!head) return;
  head.innerHTML =
    `<b>${sp.LENGTH.toFixed(2)} × ${sp.WIDTH.toFixed(2)} × ${sp.HEIGHT.toFixed(2)} m</b>` +
    ` · 轴距 ${sp.WHEELBASE.toFixed(2)} m · 轮距 ${sp.TRACK.toFixed(2)} m` +
    ` · 轮胎 Ø${(sp.WHEEL_R * 2).toFixed(2)} m`;
}

function buildDims(sp: CarSpec) {
  for (const c of [...dimGroup.children]) {
    dimGroup.remove(c);
    const o = c as any;
    o.geometry?.dispose?.();
    if (o.material?.map) o.material.map.dispose();
    if (o.material !== dimMat) o.material?.dispose?.();
  }
  const ticks: number[] = [];
  const line = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    dimGroup.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x1, y1, z1), new THREE.Vector3(x2, y2, z2)]),
        dimMat
      )
    );
  const tick = (x: number, y: number, z: number, ax: 'x' | 'z') => {
    const k = 0.1;
    if (ax === 'x') ticks.push(x - k, y, z, x + k, y, z);
    else ticks.push(x, y, z - k, x, y, z + k);
  };
  const lab = (text: string, x: number, y: number, z: number) => {
    const s = makeLabel(text, '#f0c68a');
    s.position.set(x, y, z);
    dimGroup.add(s);
  };

  const halfL = sp.LENGTH / 2;
  const halfW = sp.WIDTH / 2;
  const R = sp.WHEEL_R;

  const xLen = -(halfW + 0.62);
  line(xLen, 0.02, -halfL, xLen, 0.02, halfL);
  tick(xLen, 0.02, -halfL, 'x');
  tick(xLen, 0.02, halfL, 'x');
  lab(`车长 ${sp.LENGTH.toFixed(2)} m`, xLen - 0.55, 0.34, 0.07);

  const zW = halfL + 0.5;
  line(-halfW, 0.02, zW, halfW, 0.02, zW);
  tick(-halfW, 0.02, zW, 'z');
  tick(halfW, 0.02, zW, 'z');
  lab(`车宽 ${sp.WIDTH.toFixed(2)} m`, 0, 0.34, zW + 0.38);

  const xH = halfW + 0.66;
  line(xH, 0, halfL + 0.36, xH, sp.HEIGHT, halfL + 0.36);
  tick(xH, 0, halfL + 0.36, 'x');
  tick(xH, sp.HEIGHT, halfL + 0.36, 'x');
  lab(`车高 ${sp.HEIGHT.toFixed(2)} m`, xH + 0.55, sp.HEIGHT * 0.55, halfL + 0.36);

  const xWb = xLen - 0.95;
  line(xWb, 0.02, sp.FRONT_AXLE_Z, xWb, 0.02, sp.REAR_AXLE_Z);
  tick(xWb, 0.02, sp.FRONT_AXLE_Z, 'x');
  tick(xWb, 0.02, sp.REAR_AXLE_Z, 'x');
  lab(`轴距 ${sp.WHEELBASE.toFixed(2)} m`, xWb - 0.6, 0.34, 0.07);

  const xT = halfW + 0.4;
  line(xT, 0, sp.FRONT_AXLE_Z, xT, R * 2, sp.FRONT_AXLE_Z);
  tick(xT, 0, sp.FRONT_AXLE_Z, 'x');
  tick(xT, R * 2, sp.FRONT_AXLE_Z, 'x');
  lab(`Ø${(R * 2).toFixed(2)} m`, xT + 0.45, R, sp.FRONT_AXLE_Z);

  if (ticks.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
    dimGroup.add(new THREE.LineSegments(g, dimMat));
  }
}
buildDims(spec);
updateHeadline(spec);

// ---------- UI 状态 ----------
const state = {
  view: 'three' as ViewName,
  steer: 0,
  spin: 0,
  roll: 0,
  pitch: 0,
  lift: 0,
  ackermann: true,
  auto: false,
  grid: true,
  dims: true,
  refs: true,
  wire: false,
  shadow: true,
  glass: true,
};

function makeViews(sp: CarSpec): Record<ViewName, { yaw: number; pitch: number; dist: number; tx: number; ty: number; tz: number }> {
  const ty = sp.HEIGHT * 0.48;
  return {
    three: { yaw: 2.45, pitch: 0.2, dist: sp.LENGTH * 2.5, tx: 0, ty, tz: 0.07 },
    front: { yaw: Math.PI, pitch: 0.12, dist: sp.LENGTH * 2.3, tx: 0, ty, tz: 0.07 },
    side: { yaw: Math.PI / 2, pitch: 0.06, dist: sp.LENGTH * 2.4, tx: 0, ty, tz: 0.07 },
    rear: { yaw: 0.02, pitch: 0.14, dist: sp.LENGTH * 2.3, tx: 0, ty, tz: 0.07 },
    top: { yaw: 0.02, pitch: 1.47, dist: sp.LENGTH * 3, tx: 0, ty: 0.1, tz: 0.07 },
    wheel: { yaw: 2.2, pitch: 0.12, dist: 4.2, tx: sp.TRACK / 2, ty: sp.WHEEL_R, tz: sp.FRONT_AXLE_Z },
  };
}
let views = makeViews(spec);

const cam = { ...views.three };
const goal = { ...views.three };

function setView(v: ViewName) {
  state.view = v;
  Object.assign(goal, views[v]);
  document.querySelectorAll<HTMLElement>('[data-body]').forEach((b) => {
  b.addEventListener('click', () => setCar(b.dataset.body === 'suv' ? SUV : SEDAN));
});
document.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => {
    b.classList.toggle('on', b.dataset.view === v);
  });
  syncUrl();
}

// ---------- 相机交互 ----------
let dragging = false;
let lastX = 0;
let lastY = 0;
canvas.addEventListener('pointerdown', (e) => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  state.auto = false;
  const autoEl = document.getElementById('auto') as HTMLInputElement | null;
  if (autoEl) autoEl.checked = false;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  cam.yaw -= dx * 0.006;
  cam.pitch = clamp(cam.pitch + dy * 0.005, -0.04, 1.52);
  goal.yaw = cam.yaw;
  goal.pitch = cam.pitch;
  state.view = 'three';
  document.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => b.classList.remove('on'));
});
canvas.addEventListener('pointerup', (e) => {
  dragging = false;
  try {
    canvas.releasePointerCapture(e.pointerId);
  } catch {
    /* noop */
  }
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  goal.dist = clamp(goal.dist * Math.exp(e.deltaY * 0.0012), 3.4, 28);
}, { passive: false });

// ---------- 表单 ----------
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function bindRange(id: string, key: 'steer' | 'spin' | 'roll' | 'pitch' | 'lift', fmt: (v: number) => string) {
  const input = $(id) as HTMLInputElement;
  const out = $(`${id}-val`) as HTMLElement;
  input.value = String(state[key]);
  out.textContent = fmt(state[key]);
  input.addEventListener('input', () => {
    state[key] = Number(input.value);
    out.textContent = fmt(state[key]);
    syncUrl();
  });
}

bindRange('steer', 'steer', (v) => `${v > 0 ? '+' : ''}${v.toFixed(0)}°`);
bindRange('spin', 'spin', (v) => `${v.toFixed(0)} km/h`);
bindRange('roll', 'roll', (v) => `${v.toFixed(1)}°`);
bindRange('pitch', 'pitch', (v) => `${v.toFixed(1)}°`);
bindRange('lift', 'lift', (v) => `${v.toFixed(1)} cm`);

function bindToggle(id: string, key: 'ackermann' | 'auto' | 'grid' | 'dims' | 'refs' | 'wire' | 'shadow' | 'glass', apply: (v: boolean) => void) {
  const el = $(id) as HTMLInputElement;
  el.checked = state[key];
  apply(state[key]);
  el.addEventListener('change', () => {
    state[key] = el.checked;
    apply(el.checked);
    syncUrl();
  });
}

bindToggle('ackermann', 'ackermann', (v) => { model.ackermann = v; });
bindToggle('auto', 'auto', () => {});
bindToggle('grid', 'grid', (v) => { grid.visible = v; });
bindToggle('dims', 'dims', (v) => { dimGroup.visible = v; });
bindToggle('refs', 'refs', (v) => { refGroup.visible = v; });
bindToggle('wire', 'wire', (v) => {
  model.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      const mm = mat as THREE.MeshStandardMaterial;
      if ('wireframe' in mm) mm.wireframe = v;
    }
  });
});
bindToggle('shadow', 'shadow', (v) => { key.castShadow = v; });
bindToggle('glass', 'glass', (v) => { model.glassMesh.visible = v; });

document.querySelectorAll<HTMLElement>('[data-body]').forEach((b) => {
  b.addEventListener('click', () => setCar(b.dataset.body === 'suv' ? SUV : SEDAN));
});
document.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => {
  b.addEventListener('click', () => setView(b.dataset.view as ViewName));
});

// ---------- 读数 ----------
const mLength = $('m-length');
const mWidth = $('m-width');
const mHeight = $('m-height');
const mMirror = $('m-mirror');
const mWheelbase = $('m-wheelbase');
const mTrack = $('m-track');
const mTire = $('m-tire');
const mClear = $('m-clear');
const checksEl = $('checks');
const wheelEls = [0, 1, 2, 3].map((i) => $(`wc-${i}`));

function setVal(el: HTMLElement, ok: boolean, text: string) {
  el.className = ok ? 'ok' : 'bad';
  el.textContent = text;
}

function updateReadout() {
  const box = model.measure();
  const size = box.getSize(new THREE.Vector3());
  const bodyBox = new THREE.Box3().setFromObject(model.body);
  const wheelbase = model.wheels[2].position.z - model.wheels[0].position.z;
  const track = model.wheels[1].position.x - model.wheels[0].position.x;
  const tireD = model.tireDiameter();

  const sp = model.spec;
  setVal(mLength, Math.abs(size.z - sp.LENGTH) < 0.04, size.z.toFixed(2));
  setVal(mWidth, true, sp.WIDTH.toFixed(2));
  setVal(mHeight, Math.abs(size.y - sp.HEIGHT) < 0.02, size.y.toFixed(2));
  setVal(mMirror, true, size.x.toFixed(2));
  setVal(mWheelbase, Math.abs(wheelbase - CarModel.WHEELBASE) < 0.005, wheelbase.toFixed(2));
  setVal(mTrack, Math.abs(track - sp.TRACK) < 0.005, track.toFixed(2));
  setVal(mTire, Math.abs(tireD - sp.WHEEL_R * 2) < 0.005, tireD.toFixed(2));
  setVal(mClear, true, bodyBox.min.y.toFixed(2));

  const checks: [string, boolean][] = [
    [`车长 ${sp.LENGTH.toFixed(2)} m（含灯组公差 ±4 cm）`, Math.abs(size.z - sp.LENGTH) < 0.04],
    [`车高 ${sp.HEIGHT.toFixed(2)} m`, Math.abs(size.y - sp.HEIGHT) < 0.02],
    [`轴距 ${sp.WHEELBASE.toFixed(2)} m = 前轴 ${Math.abs(sp.FRONT_AXLE_Z).toFixed(2)} + 后轴 ${sp.REAR_AXLE_Z.toFixed(2)}`, Math.abs(wheelbase - sp.WHEELBASE) < 0.005],
    [`轮距 ${sp.TRACK.toFixed(2)} m（与物理一致）`, Math.abs(track - sp.TRACK) < 0.005],
    [`轮胎直径 ${(sp.WHEEL_R * 2).toFixed(2)} m（半径 ${sp.WHEEL_R.toFixed(3)}）`, Math.abs(tireD - sp.WHEEL_R * 2) < 0.005],
  ];
  checksEl.innerHTML = checks
    .map(([t, ok]) => `<div><em class="${ok ? '' : 'bad'}">${ok ? '✓' : '!'}</em>${t}</div>`)
    .join('');

  for (let i = 0; i < 4; i++) {
    const b = model.wheelGround(i);
    const ok = Math.abs(b) < 0.004;
    setVal(wheelEls[i], ok, b.toFixed(3));
  }
}

// ---------- URL ----------
function syncUrl() {
  const q = new URLSearchParams();
  if (params.get('ui') === '0') q.set('ui', '0');
  if (state.view !== 'three') q.set('view', state.view);
  if (state.steer) q.set('steer', String(state.steer));
  if (state.spin) q.set('spin', String(state.spin));
  if (state.roll) q.set('roll', String(state.roll));
  if (state.pitch) q.set('pitch', String(state.pitch));
  if (state.lift) q.set('lift', String(state.lift));
  if (!state.ackermann) q.set('ackermann', '0');
  if (state.auto) q.set('auto', '1');
  if (!state.grid) q.set('grid', '0');
  if (!state.dims) q.set('dims', '0');
  if (!state.refs) q.set('refs', '0');
  if (state.wire) q.set('wire', '1');
  if (!state.shadow) q.set('shadow', '0');
  if (!state.glass) q.set('glass', '0');
  const qs = q.toString();
  history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : ''));
}

const toastEl = $('toast');
let toastTimer = 0;
function toast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('on'), 1600);
}

$('share').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    toast('调试链接已复制');
  } catch {
    toast('复制失败，请直接复制地址栏');
  }
});

// ---------- 初始参数 ----------
function num(key: string, fallback: number, lo: number, hi: number) {
  const v = Number(params.get(key));
  return Number.isFinite(v) && params.has(key) ? clamp(v, lo, hi) : fallback;
}
state.steer = num('steer', 0, -34, 34);
state.spin = num('spin', 0, -30, 120);
state.roll = num('roll', 0, -4, 4);
state.pitch = num('pitch', 0, -3, 3);
state.lift = num('lift', 0, -6, 6);
state.ackermann = params.get('ackermann') !== '0';
state.auto = params.get('auto') === '1';
state.grid = params.get('grid') !== '0';
state.dims = params.get('dims') !== '0';
state.refs = params.get('refs') !== '0';
state.wire = params.get('wire') === '1';
state.shadow = params.get('shadow') !== '0';
state.glass = params.get('glass') !== '0';
const qView = (params.get('view') || 'three') as ViewName;
if (qView in views) state.view = qView;

($('steer') as HTMLInputElement).value = String(state.steer);
$('steer-val').textContent = `${state.steer > 0 ? '+' : ''}${state.steer.toFixed(0)}°`;
($('spin') as HTMLInputElement).value = String(state.spin);
$('spin-val').textContent = `${state.spin.toFixed(0)} km/h`;
($('roll') as HTMLInputElement).value = String(state.roll);
$('roll-val').textContent = `${state.roll.toFixed(1)}°`;
($('pitch') as HTMLInputElement).value = String(state.pitch);
$('pitch-val').textContent = `${state.pitch.toFixed(1)}°`;
($('lift') as HTMLInputElement).value = String(state.lift);
$('lift-val').textContent = `${state.lift.toFixed(1)} cm`;
($('ackermann') as HTMLInputElement).checked = state.ackermann;
($('auto') as HTMLInputElement).checked = state.auto;
($('grid') as HTMLInputElement).checked = state.grid;
($('dims') as HTMLInputElement).checked = state.dims;
($('refs') as HTMLInputElement).checked = state.refs;
($('wire') as HTMLInputElement).checked = state.wire;
($('shadow') as HTMLInputElement).checked = state.shadow;
($('glass') as HTMLInputElement).checked = state.glass;
grid.visible = state.grid;
dimGroup.visible = state.dims;
refGroup.visible = state.refs;
key.castShadow = state.shadow;
model.glassMesh.visible = state.glass;
model.ackermann = state.ackermann;
document.querySelectorAll<HTMLElement>('[data-body]').forEach((b) => {
  b.addEventListener('click', () => setCar(b.dataset.body === 'suv' ? SUV : SEDAN));
});
document.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => {
  b.classList.toggle('on', b.dataset.view === state.view);
});
Object.assign(cam, views[state.view]);
Object.assign(goal, views[state.view]);

window.addEventListener('keydown', (e) => {
  const map: Record<string, ViewName> = {
    Digit1: 'three',
    Digit2: 'front',
    Digit3: 'side',
    Digit4: 'rear',
    Digit5: 'top',
    Digit6: 'wheel',
  };
  if (map[e.code]) setView(map[e.code]);
  if (e.code === 'Space') {
    e.preventDefault();
    state.auto = !state.auto;
    ($('auto') as HTMLInputElement).checked = state.auto;
    syncUrl();
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

// ---------- 主循环 ----------
const clock = new THREE.Clock();
let readoutTimer = 0;

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.05);

  if (state.auto) {
    cam.yaw += dt * 0.32;
    goal.yaw += dt * 0.32;
  }
  cam.yaw = damp(cam.yaw, goal.yaw, 7, dt);
  cam.pitch = damp(cam.pitch, goal.pitch, 7, dt);
  cam.dist = damp(cam.dist, goal.dist, 7, dt);
  cam.tx = damp(cam.tx, goal.tx, 8, dt);
  cam.ty = damp(cam.ty, goal.ty, 8, dt);
  cam.tz = damp(cam.tz, goal.tz, 8, dt);

  const cp = Math.cos(cam.pitch);
  camera.position.set(
    cam.tx + Math.sin(cam.yaw) * cp * cam.dist,
    cam.ty + Math.sin(cam.pitch) * cam.dist,
    cam.tz + Math.cos(cam.yaw) * cp * cam.dist
  );
  camera.lookAt(cam.tx, cam.ty, cam.tz);

  model.update(dt, state.spin / 3.6, rad(state.steer), false, false, [0, 0, 0, 0]);
  model.body.position.y = 0.5 + state.lift / 100;
  model.body.rotation.x = rad(state.pitch);
  model.body.rotation.z = rad(state.roll);

  readoutTimer += dt;
  if (readoutTimer > 0.12) {
    readoutTimer = 0;
    updateReadout();
  }

  renderer.render(scene, camera);
}

updateReadout();
tick();

// ---------- QA / 联调入口 ----------
(window as any).__car = {
  state,
  model,
  scene,
  camera,
  setView,
  readout: updateReadout,
};

// ---------- 小工具 ----------
function boxGeo(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

function mergeSimple(geos: THREE.BufferGeometry[]) {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let off = 0;
  for (const g of geos) {
    const p = g.attributes.position.array as ArrayLike<number>;
    const n = g.attributes.normal.array as ArrayLike<number>;
    const u = g.attributes.uv?.array as ArrayLike<number> | undefined;
    for (let i = 0; i < p.length; i++) pos.push(p[i]);
    for (let i = 0; i < n.length; i++) nor.push(n[i]);
    if (u) for (let i = 0; i < u.length; i++) uv.push(u[i]);
    else for (let i = 0; i < g.attributes.position.count; i++) uv.push(0, 0);
    const index = g.index;
    if (index) for (let i = 0; i < index.count; i++) idx.push(index.getX(i) + off);
    else for (let i = 0; i < g.attributes.position.count; i++) idx.push(i + off);
    off += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx);
  return out;
}

function buildHuman() {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0x9a9da3, roughness: 0.8 });
  const cloth = new THREE.MeshStandardMaterial({ color: 0x6f7885, roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.9 });

  for (const x of [-0.09, 0.09]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.055, 0.8, 10), dark);
    leg.position.set(x, 0.4, 0);
    leg.castShadow = true;
    g.add(leg);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.24), dark);
    foot.position.set(x, 0.035, -0.04);
    foot.castShadow = true;
    g.add(foot);
  }
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.44, 6, 12), cloth);
  torso.position.set(0, 1.14, 0);
  torso.castShadow = true;
  g.add(torso);
  for (const x of [-0.245, 0.245]) {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.5, 4, 8), cloth);
    arm.position.set(x, 1.2, 0);
    arm.rotation.z = x > 0 ? -0.09 : 0.09;
    arm.castShadow = true;
    g.add(arm);
  }
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 12), skin);
  head.position.set(0, 1.63, 0);
  head.castShadow = true;
  g.add(head);

  g.updateMatrixWorld(true);
  const h = new THREE.Box3().setFromObject(g).getSize(new THREE.Vector3()).y;
  g.scale.setScalar(1.75 / h);
  return g;
}

function makeLabel(text: string, color: string) {
  const pad = 26;
  const font = '600 44px "Microsoft YaHei", "PingFang SC", sans-serif';
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = font;
  const tw = Math.ceil(measure.measureText(text).width);
  const w = tw + pad * 2;
  const h = 84;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(8, 10, 14, 0.72)';
  const r = 12;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(w - r, 0);
  ctx.quadraticCurveTo(w, 0, w, r);
  ctx.lineTo(w, h - r);
  ctx.quadraticCurveTo(w, h, w - r, h);
  ctx.lineTo(r, h);
  ctx.quadraticCurveTo(0, h, 0, h - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, w / 2, h / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const sp = new THREE.Sprite(mat);
  const H = 0.27;
  sp.scale.set((H * w) / h, H, 1);
  return sp;
}















