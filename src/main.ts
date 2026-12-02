import './style.css';
import * as THREE from 'three';
import { Geo } from './world/geo';
import { World } from './world/World';
import { Vehicle } from './vehicle/Vehicle';
import { Rules } from './sim/Rules';
import { CameraRig } from './vehicle/CameraRig';
import { Input } from './core/Input';
import { AudioEngine } from './core/Audio';
import { UI, Settings, DEFAULT_SETTINGS } from './ui/UI';
import { MapRenderer } from './ui/Minimap';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.setPixelRatio(Math.min(1.25, window.devicePixelRatio || 1));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.localClippingEnabled = true;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.5, 12000);
camera.position.set(-2843, 8, -120);

const input = new Input(canvas);
const audio = new AudioEngine();

let geo: Geo;
let world: World;
let vehicle: Vehicle;
let rules: Rules;
let rig: CameraRig;
let ui: UI;
let mapRenderer: MapRenderer;
let rain: RainSystem;
let paused = false;
let started = false;
let simTime = 0;
let trip = 0;
let topSpeed = 0;
let accumulator = 0;
let settings: Settings = DEFAULT_SETTINGS;
let spawn = { token: null as any, t: 0.32 };
let fpsSamples: number[] = [];
let lowPerfTimer = 0;
let perfDropped = false;

const STEP = 1 / 60;

function progress(p: number, label: string) {
  const bar = document.querySelector('.load-bar i') as HTMLElement;
  if (bar) bar.style.width = `${Math.round(p * 100)}%`;
  const st = document.querySelector('.load-status') as HTMLElement;
  if (st) st.textContent = `${label}… ${Math.round(p * 100)}%`;
}

async function raf() {
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
}

async function boot() {
  try {
    progress(0.02, '初始化渲染引擎');
    await raf();
    geo = new Geo();
    await geo.load((p, l) => progress(p, l));
    progress(0.42, '绘制全域地图');
    await raf();
    mapRenderer = new MapRenderer(geo);

    world = new World(scene, geo);
    await world.build((p, l) => progress(p, l));

    progress(0.97, '启动车辆');
    await raf();
    vehicle = new Vehicle(world.roads, world.buildings, geo);
    scene.add(vehicle.group);
    rules = new Rules(world.roads, vehicle);
    rig = new CameraRig(camera, geo, vehicle);
    rain = new RainSystem(scene);

    ui = new UI(mapRenderer);
    ui.attach(vehicle, rules);
    settings = ui.settings;
    ui.actions = {
      start: () => startGame(),
      resume: () => {
        paused = false;
        audio.resume();
      },
      pause: (p: boolean) => {
        paused = p;
        if (p) audio.suspend();
        else audio.resume();
      },
      exit: () => exitGame(),
      settings: (s) => applySettings(s),
      mapOpen: () => {
        if (ui.inGame) paused = true;
      },
      mapClose: () => {
        if (ui.inGame && !ui.paused) paused = false;
      },
      pickSpawn: (x, z) => pickSpawnAt(x, z),
      randomSpawn: () => randomSpawn(),
    };

    rules.onViolation = (v) => ui.toast(v);
    (window as any).__rd = {
      ui,
      scene,
      input,
      vehicle,
      world,
      rules,
      renderer,
      camera,
      freeCam: (x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
        (window as any).__rd.free = { p: new THREE.Vector3(x, y, z), t: new THREE.Vector3(tx, ty, tz) };
      },
      get fps() {
        return 1 / (fpsSamples.reduce((a, b) => a + b, 0) / Math.max(1, fpsSamples.length));
      },
      get stats() {
        return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, textures: renderer.info.memory.textures };
      },
    };
    vehicle.onWater = () => {
      ui.center('车辆落水', `已重置到${spawnLabel()}`, 2.6);
      resetToSpawn();
    };
    spawn = findSpawn();
    ui.setSpawnName(spawnLabel());
    resetToSpawn();
    world.preload(vehicle.x, vehicle.z);
    applySettings(settings);
    progress(1, '准备就绪');
    await raf();
    // 通知 RoadNetwork：现在可以空闲序列化首次路网缓存了。
    // 必须放在菜单真正可交互之前，且不能阻塞这一帧。
    window.dispatchEvent(new Event('realdrive:ready'));
    setTimeout(() => {
      ui.ready();
      input.enabled = true;
      started = true;
    }, 260);
  } catch (err) {
    console.error(err);
    const msg = err instanceof Error ? err.message : String(err);
    const fatal = document.getElementById('fatal');
    const fm = document.getElementById('fatal-msg');
    if (fm) fm.textContent = msg;
    fatal?.classList.remove('hidden');
    document.getElementById('loading')?.classList.add('hidden');
  }
}

function findSpawn() {
  // 固定从端州四路城市段起步，保证首屏是端州城区街景。
  const duanzhou = world.roads.tokens
    .filter((t: any) => t.n === '端州四路' && !t.b && !t.u && t.d > 80)
    .sort((a: any, b: any) => b.d - a.d)[0];
  if (duanzhou) return { token: duanzhou, t: 0.5 };
  const tianning = world.roads.tokens
    .filter((t: any) => t.n === '天宁北路' && !t.b && !t.u && t.d > 80)
    .sort((a: any, b: any) => b.d - a.d)[0];
  if (tianning) return { token: tianning, t: 0.5 };
  // 兜底：在城区里挑一段又宽又直的路
  const okClass = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street)$/;
  const pool = (world.roads.tokens as any[]).filter(
    (t) => !t.b && !t.u && t.d > 220 && t.w >= 9 && okClass.test(t.c) && t.p.length > 6
  );
  const urban = pool.filter((t) => t.p.some((p: number[]) => Math.hypot(p[0] + 2843, p[1] + 220) < 9000));
  const base = urban.length ? urban : pool;
  const named = base.filter((t) => t.n);
  const list = named.length > 20 ? named : base;
  const spots: { t: any; s: number }[] = [];
  for (const t of list) {
    for (let i = 1; i < t.p.length - 1; i++) {
      const a = t.p[i - 1];
      const b = t.p[i];
      const c = t.p[i + 1];
      const h1 = Math.atan2(b[0] - a[0], -(b[1] - a[1]));
      const h2 = Math.atan2(c[0] - b[0], -(c[1] - b[1]));
      const turn = Math.abs(Math.atan2(Math.sin(h2 - h1), Math.cos(h2 - h1)));
      if (turn > 0.12) continue;
      const s = t.d * (i / (t.p.length - 1));
      if (s > 60 && s < t.d - 60) spots.push({ t, s: s / t.d });
    }
  }
  if (spots.length) {
    const pick = spots[Math.floor(Math.random() * spots.length)];
    return { token: pick.t, t: pick.s };
  }
  return { token: world.roads.tokens[0], t: 0.5 };
}

function spawnLabel() {
  return spawn.token?.n || '无名道路';
}

function randomSpawn() {
  spawn = findSpawn();
  ui.setSpawnName(spawnLabel());
  resetToSpawn();
}

/** 地图点选出生点：吸附到最近的可行驶道路中心线。 */
function pickSpawnAt(x: number, z: number) {
  const pick = world.roads.pickSpawn(x, z, 1200);
  if (!pick) return false;
  spawn = { token: pick.token, t: pick.t };
  ui.setSpawnName(spawnLabel());
  resetToSpawn();
  return true;
}

function resetToSpawn() {
  if (!vehicle || !spawn.token) return;
  vehicle.setSpawnOnRoad(spawn.token, spawn.t);
  rules?.reset();
  trip = 0;
  topSpeed = 0;
  accumulator = 0;
  simTime = 0;
}

function startGame() {
  paused = false;
  audio.start();
  audio.resume();
  resetToSpawn();
  rig.mode = 'chase';
  rig.orbit = 0;
  ui.center(`${world.roads.districtAt(vehicle.x, vehicle.z)} · ${spawnLabel()}`, 'WASD 驾驶 · C 切换视角 · Esc 地图菜单', 4);
  updateWeatherLabel();
}

function exitGame() {
  paused = true;
  audio.suspend();
  resetToSpawn();
  if (rig) rig.mode = 'chase';
}

function applyViewport() {
  const dpr = settings.quality === 'low' ? 0.72 : settings.quality === 'medium' ? Math.min(1, window.devicePixelRatio) : Math.min(1.5, window.devicePixelRatio);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
}

function applySettings(s: Settings) {
  settings = s;
  applyViewport();
  renderer.shadowMap.enabled = s.shadows;
  if (world) {
    world.sky.sun.castShadow = s.shadows;
    world.terrain.setQuality(s.quality);
    world.setTime(s.time);
    const rm = world.roads.roadMesh.material as THREE.ShaderMaterial;
    rm.uniforms.uWet.value = s.rain ? 0.85 : 0;
    if (rain) rain.setVisible(s.rain);
    if (vehicle) vehicle.setWet(s.rain ? 0.85 : 0);
  }
  audio.setVolume(s.volume / 100);
  updateWeatherLabel();
}

function updateWeatherLabel() {
  const el = document.getElementById('hud-weather');
  if (!el) return;
  const t = settings.time;
  const w = settings.rain ? '雨' : t === 'night' ? '夜' : t === 'day' ? '晴' : '暮';
  const temp = t === 'night' ? 22 : t === 'day' ? 29 : 26;
  el.textContent = `${w} · ${temp}°C`;
}

function handleKeys() {
  if (!started) return;
  if (input.once('Escape')) {
    if (ui.closeAny()) return;
    if (!ui.inGame) return;
    if (ui.paused) ui.resume();
    else {
      ui.setStats(trip, topSpeed, rules.violations);
      ui.pause();
    }
  }
  if (!ui.inGame || ui.paused) return;
  if (input.once('KeyC')) {
    const m = rig.cycle();
    ui.center(m === 'chase' ? '追尾视角' : m === 'hood' ? '引擎盖视角' : '电影视角', '', 1.2);
  }
  if (input.once('KeyV')) {
    const on = ui.toggleAltitude();
    ui.center(on ? '海拔显示已开启' : '海拔显示已关闭', 'Esc 设置里也能改', 1.4);
  }
  if (input.once('KeyR')) {
    resetToSpawn();
    ui.center('已重置车辆', spawnLabel(), 1.6);
  }
  if (input.once('KeyH')) audio.horn();
  if (input.once('KeyL')) {
    vehicle.headlights = !vehicle.headlights;
    vehicle.model.setHeadlights(vehicle.headlights);
  }
  if (input.once('KeyQ')) {
    vehicle.toggleTurnSignal('left');
    ui.center('左转向灯', '', 1);
  }
  if (input.once('KeyE')) {
    vehicle.toggleTurnSignal('right');
    ui.center('右转向灯', '', 1);
  }
}

function readControls() {
  const up = input.down('KeyW', 'ArrowUp') ? 1 : 0;
  const down = input.down('KeyS', 'ArrowDown') ? 1 : 0;
  const left = input.down('KeyA', 'ArrowLeft') ? 1 : 0;
  const right = input.down('KeyD', 'ArrowRight') ? 1 : 0;
  const steer = (right - left) * (settings.steer / 100);
  vehicle.setControls(up, down, steer, input.down('Space'));
}

const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const raw = clock.getDelta();
  const dt = Math.min(0.05, raw);
  if (!started || !ui) {
    return;
  }
  handleKeys();
  if (ui.inGame) {
    if (!paused) {
      readControls();
      accumulator += dt;
      let steps = 0;
      while (accumulator >= STEP && steps < 5) {
        vehicle.update(STEP);
        simTime += STEP;
        accumulator -= STEP;
        steps++;
      }
      rules.update(dt);
      const free = (window as any).__rd?.free;
      if (free) {
        camera.position.copy(free.p);
        camera.lookAt(free.t);
      } else {
        rig.update(dt, input.mouseDX, input.mouseDY, input.wheel, input.dragging);
      }
      world.update(simTime, vehicle.x, vehicle.z, camera);
      audio.update(vehicle.rpm, vehicle.throttle, vehicle.speedKmh);
      rain.update(camera, dt);
      ui.update(dt);
      trip += Math.abs(vehicle.u) * dt / 1000;
      if (vehicle.speedKmh > topSpeed) topSpeed = vehicle.speedKmh;
      guards(dt);
      renderer.render(scene, camera);
    } else {
      // 全屏地图（不透明覆盖层）打开时不必再画 3D：省下整帧渲染，地图拖动才不抢主线程。
      if (!ui.bigMapOpen) renderer.render(scene, camera);
    }
  }
  input.endFrame();
}

function guards(dt: number) {
  fpsSamples.push(dt);
  if (fpsSamples.length > 180) fpsSamples.shift();
  if (fpsSamples.length === 180) {
    const avg = fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length;
    // 180 帧 ≈ 3s：连续 3 个窗口低于 36fps（约 9s）才降级，避免一次编译/切窗误判。
    if (avg > 0.028) lowPerfTimer += 1;
    else lowPerfTimer = 0;
    if (lowPerfTimer >= 3 && !perfDropped) {
      perfDropped = true;
      lowPerfTimer = 0;
      if (settings.shadows) {
        settings.shadows = false;
        applySettings(settings);
        ui.settings = settings;
        ui.syncSettingsForm();
        ui.center('性能自动降级', '已关闭实时阴影', 2.4);
      }
    }
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyViewport();
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    e.preventDefault();
    input.pressed.add('Escape');
  }
});

class RainSystem {
  group = new THREE.Group();
  visible = false;
  private positions: Float32Array;
  private count = 2600;
  private points: THREE.Points;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BufferGeometry();
    this.positions = new Float32Array(this.count * 3);
    for (let i = 0; i < this.count; i++) {
      this.positions[i * 3] = (Math.random() - 0.5) * 130;
      this.positions[i * 3 + 1] = Math.random() * 45;
      this.positions[i * 3 + 2] = (Math.random() - 0.5) * 130;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    const mat = new THREE.PointsMaterial({ color: 0xb8ccdd, size: 0.11, transparent: true, opacity: 0.55, depthWrite: false });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.group.add(this.points);
    this.group.visible = false;
    scene.add(this.group);
  }

  setVisible(v: boolean) {
    this.visible = v;
    this.group.visible = v;
  }

  update(camera: THREE.Camera, dt: number) {
    if (!this.visible) return;
    this.group.position.set(camera.position.x, camera.position.y - 18, camera.position.z);
    for (let i = 0; i < this.count; i++) {
      this.positions[i * 3 + 1] -= 42 * dt;
      if (this.positions[i * 3 + 1] < 0) this.positions[i * 3 + 1] += 45;
    }
    (this.points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }
}

boot();
animate();
