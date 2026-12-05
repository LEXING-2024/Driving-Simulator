import * as THREE from 'three';
import { BuildingGallery } from './world/scene/buildings/BuildingGallery';
import type { ViewName } from './world/scene/buildings/BuildingGallery';
import { FACADE_LABEL, MASSING_LABEL } from './world/scene/buildings/massing';
import type { TimeMode } from './world/scene/Sky';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const params = new URLSearchParams(location.search);
if (params.get('ui') === '0') document.body.classList.add('no-ui');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xa9bfd2, 1600, 7600);
const camera = new THREE.PerspectiveCamera(46, 1, 0.5, 14000);
camera.position.set(300, 300, 700);

function resize() {
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
resize();

const gallery = new BuildingGallery(scene, camera);
gallery.attach(canvas);

const listEl = document.getElementById('list') as HTMLElement;
const infoName = document.getElementById('info-name') as HTMLElement;
const infoEn = document.getElementById('info-en') as HTMLElement;
const infoNote = document.getElementById('info-note') as HTMLElement;
const infoHeight = document.getElementById('info-height') as HTMLElement;
const infoFloors = document.getElementById('info-floors') as HTMLElement;
const infoSize = document.getElementById('info-size') as HTMLElement;
const infoTris = document.getElementById('info-tris') as HTMLElement;
const infoHint = document.getElementById('info-hint') as HTMLElement;
const btnPrev = document.getElementById('btn-prev') as HTMLButtonElement;
const btnNext = document.getElementById('btn-next') as HTMLButtonElement;
const btnOverview = document.getElementById('btn-overview') as HTMLButtonElement;
const btnSolo = document.getElementById('btn-solo') as HTMLButtonElement;
const btnLabels = document.getElementById('btn-labels') as HTMLButtonElement;
const btnTime = document.getElementById('btn-time') as HTMLButtonElement;
const btnTour = document.getElementById('btn-tour') as HTMLButtonElement;

const VIEW_LABEL: Record<string, string> = {
  front: '正面',
  three: '三分之四',
  side: '侧面',
  back: '背面',
  top: '俯视',
  aerial: '航拍',
  close: '近景',
};

let view: ViewName = 'three';
let time: TimeMode = 'day';
const rows: HTMLElement[] = [];
const GROUP_ORDER = ['CBD', '商圈', '普通街区', '村镇', '工业 / 仓储', '公共建筑'];

function setActive(idx: number) {
  rows.forEach((r, i) => r.classList.toggle('on', i === idx));
  if (idx < 0) {
    infoName.textContent = '总览';
    infoEn.textContent = '34 COMPOSITIONS';
    infoNote.textContent = '8 种体量 × 5 种立面 × 6 种屋顶 × 5 种墙族 = 1,200 种组合；这里摆 34 个代表样本。';
    infoHeight.textContent = '—';
    infoFloors.textContent = '—';
    infoSize.textContent = '—';
    infoTris.textContent = gallery.stats().tris.toLocaleString('en-US');
    infoHint.innerHTML = '拖拽旋转 · 滚轮缩放 · 点击左侧样本聚焦 · <a href="./gallery.html">地标展厅 ↗</a>';
    return;
  }
  const it = gallery.items[idx];
  infoName.textContent = it.spec.name;
  infoEn.textContent = it.spec.en.toUpperCase();
  infoNote.textContent = `${it.spec.note} · ${MASSING_LABEL[it.spec.massing ?? 'single']} / ${FACADE_LABEL[it.spec.facade ?? 'mixed']}`;
  infoHeight.textContent = `${it.spec.h.toFixed(1)} m`;
  infoFloors.textContent = `${it.item.style.floors}F`;
  infoSize.textContent = `${Math.round(it.spec.w * it.spec.d)} ㎡`;
  infoTris.textContent = Math.round(it.tris).toLocaleString('en-US');
  infoHint.innerHTML = `${VIEW_LABEL[view]}视角 · 拖拽旋转 · 滚轮缩放 · G ${gallery.solo ? '退出' : '进入'}独显 · <a href="./gallery.html">地标展厅 ↗</a>`;
}

function refreshButtons() {
  btnSolo.classList.toggle('on', gallery.solo);
  btnLabels.classList.toggle('on', gallery.labels);
  btnTour.classList.toggle('on', gallery.tour);
  btnTime.textContent = time === 'day' ? '白天' : time === 'dusk' ? '黄昏' : '夜晚';
}

function buildList() {
  const items = gallery.list();
  for (const group of GROUP_ORDER) {
    const members = items.map((item, i) => ({ item, i })).filter(({ item }) => item.group === group);
    if (!members.length) continue;
    const h = document.createElement('div');
    h.className = 'group';
    h.textContent = group;
    listEl.appendChild(h);
    for (const { item, i } of members) {
      const row = document.createElement('div');
      row.className = 'row';
      row.title = `${MASSING_LABEL[item.massing as keyof typeof MASSING_LABEL] ?? ''} · ${FACADE_LABEL[item.facade as keyof typeof FACADE_LABEL] ?? ''}`;
      row.innerHTML = `<b>${item.name}</b><span>${item.height.toFixed(0)}m · ${item.floors}F</span>`;
      row.addEventListener('click', () => {
        view = 'three';
        gallery.focus(i, view);
        setActive(i);
      });
      listEl.appendChild(row);
      rows[i] = row;
    }
  }
  const grammar = document.createElement('div');
  grammar.className = 'grammar';
  grammar.innerHTML =
    '<b>体量</b> 单体 / 裙楼塔 / 退台 / 阶梯 / 双塔 / L 形 / U 形 / 联排<br>' +
    '<b>立面</b> 凸窗 / 阳台 / 防盗网 / 横窗<br>' +
    '<b>屋顶</b> 平顶 / 坡顶 / 锯齿 / 铁皮加建';
  listEl.appendChild(grammar);
}

buildList();

function focusId(id: string, v: ViewName = 'three') {
  const idx = gallery.items.findIndex((it) => it.spec.id === id);
  if (idx < 0) return false;
  view = v;
  gallery.focus(idx, v);
  setActive(idx);
  return true;
}

btnPrev.addEventListener('click', () => {
  gallery.prev();
  view = 'three';
  setActive(gallery.focused);
});
btnNext.addEventListener('click', () => {
  gallery.next();
  view = 'three';
  setActive(gallery.focused);
});
btnOverview.addEventListener('click', () => {
  gallery.overview();
  setActive(-1);
});
btnSolo.addEventListener('click', () => {
  gallery.setSolo(!gallery.solo);
  refreshButtons();
  setActive(gallery.focused);
});
btnLabels.addEventListener('click', () => {
  gallery.setLabels(!gallery.labels);
  refreshButtons();
});
btnTime.addEventListener('click', () => {
  time = time === 'day' ? 'dusk' : time === 'dusk' ? 'night' : 'day';
  gallery.setTime(time);
  refreshButtons();
});
btnTour.addEventListener('click', () => {
  gallery.tour = !gallery.tour;
  if (gallery.tour && gallery.focused < 0) {
    gallery.focus(0, 'three');
    setActive(0);
  }
  refreshButtons();
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'ArrowRight' || e.code === 'KeyD') {
    gallery.next();
    view = 'three';
    setActive(gallery.focused);
  } else if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
    gallery.prev();
    view = 'three';
    setActive(gallery.focused);
  } else if (e.code === 'KeyG') {
    gallery.setSolo(!gallery.solo);
    refreshButtons();
    setActive(gallery.focused);
  } else if (e.code === 'KeyL') {
    gallery.setLabels(!gallery.labels);
    refreshButtons();
  } else if (e.code === 'KeyT') {
    time = time === 'day' ? 'dusk' : time === 'dusk' ? 'night' : 'day';
    gallery.setTime(time);
    refreshButtons();
  } else if (e.code === 'KeyR') {
    gallery.overview();
    setActive(-1);
  } else if (e.code === 'Space') {
    e.preventDefault();
    gallery.tour = !gallery.tour;
    refreshButtons();
  } else if (e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5));
    const names: ViewName[] = ['front', 'three', 'side', 'back', 'top', 'aerial', 'close'];
    const v = names[n - 1];
    if (v && gallery.focused >= 0) {
      view = v;
      gallery.focus(gallery.focused, v);
      setActive(gallery.focused);
    }
  }
});

window.addEventListener('resize', () => resize());

const q = new URLSearchParams(location.search);
const qTime = q.get('time');
if (qTime === 'dusk' || qTime === 'night' || qTime === 'day') {
  time = qTime;
  gallery.setTime(time);
}
if (q.get('labels') === '0') gallery.setLabels(false);
if (q.get('solo') === '0') gallery.setSolo(false);
const qid = q.get('id');
const qview = (q.get('view') ?? 'three') as ViewName;
if (qid) focusId(qid, qview in VIEW_LABEL ? qview : 'three');
else {
  gallery.overview(0);
  setActive(-1);
}
refreshButtons();

(window as any).__buildingGallery = {
  ready: false,
  gallery,
  list: () => gallery.list(),
  focus: (id: string, v: ViewName = 'three') => focusId(id, v),
  next: () => {
    gallery.next();
    setActive(gallery.focused);
  },
  prev: () => {
    gallery.prev();
    setActive(gallery.focused);
  },
  overview: () => {
    gallery.overview(0);
    setActive(-1);
  },
  snap: () => gallery.snap(),
  view: (v: ViewName) => {
    if (gallery.focused < 0) return false;
    view = v;
    gallery.focus(gallery.focused, v);
    setActive(gallery.focused);
    return true;
  },
  solo: (v: boolean) => {
    gallery.setSolo(v);
    refreshButtons();
    setActive(gallery.focused);
  },
  labels: (v: boolean) => {
    gallery.setLabels(v);
    refreshButtons();
  },
  time: (m: TimeMode) => {
    time = m;
    gallery.setTime(m);
    refreshButtons();
  },
  stats: () => ({ ...gallery.stats(), calls: renderer.info.render.calls }),
};

const clock = new THREE.Clock();
let started = false;

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, clock.getDelta());
  const t = performance.now() / 1000;
  gallery.update(dt, t);
  renderer.render(scene, camera);
  if (!started) {
    started = true;
    (window as any).__buildingGallery.ready = true;
  }
}

tick();
