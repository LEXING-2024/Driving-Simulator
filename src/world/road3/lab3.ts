/**
 * road3 质检页：把 v3 几何按真实米制成正射图画出来。
 *
 * 用途是「看几何对不对」，所以刻意做成工程图：
 *   人行道 = 米灰，沥青 = 深灰，标线 = 米白，实体岛 = 灰绿
 *   `g` 叠拓扑（节点/腿），`m` 叠断面弦（弦端点即带子与路口面的公共顶点）
 *
 * 支持 URL：?preset=cross|t|multi|ring|paired|taper|deadend|small
 *           ?x=&z=&w=（米）
 */
import { buildTopo } from './topo';
import type { Topo } from './topo';
import { buildSites } from './sites';
import { refineSites } from './sites3';
import { narrowTwins } from './fit3';
import { mergeShort } from './merge-short';
import { clusterSites } from './cluster3';
import { buildMedians } from './median3';
import type { Site } from './sites';
import { computeTrims3 } from './junction3';
import { buildScene3, makeCache, stripPoly } from './scene3';
import type { SceneCache } from './scene3';
import type { Scene3 } from './scene3';
import type { V2 } from './geom';

const WALK = '#cfccc2';
const CURB = '#8f9299';
const ASPHALT = '#33363c';
const ASPHALT2 = '#2d3036';
const PAINT = '#ecebe2';
const PAINT_Y = '#e8c44a';
const ISLAND = '#5b6152';
const ISLAND_EDGE = '#8d9481';
/** 中央绿化带：比环岛草岛更绿、更暗，别和「岛」混成一片 */
const MEDIAN = '#3d5c34';
const MEDIAN_EDGE = '#5c7a4b';
const GRID = 'rgba(255,255,255,0.045)';

interface View {
  cx: number;
  cz: number;
  halfW: number;
}

const PRESETS = ['cross', 't', 'multi', 'ring', 'paired', 'taper', 'deadend', 'small'] as const;
type PresetName = (typeof PRESETS)[number];

interface WorldRoad {
  i: number;
  c: string;
  n?: string;
  w: number;
  l: number;
  o: number;
  b: number;
  u: number;
  y: number;
  r?: number;
  id: number[];
  x: [number, number][];
}
interface WorldJson {
  roads: WorldRoad[];
}

async function loadJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return (await r.json()) as T;
}

const maxW = (s: Site): number => Math.max(...s.legs.map((l) => l.leg.w));

function pickSite(t: Topo, sites: Site[], key: PresetName): Site | undefined {
  const lvl0 = (s: Site): boolean => s.nodes.every((i) => (t.nodes[i].level ?? 0) === 0);
  if (key === 'cross') {
    return sites.find((s) => s.kind === 'junction' && s.legs.length === 4 && maxW(s) >= 20 && lvl0(s));
  }
  if (key === 't') {
    return sites.find((s) => s.kind === 'junction' && s.legs.length === 3 && maxW(s) >= 22 && lvl0(s));
  }
  if (key === 'multi') {
    return sites.find((s) => s.kind === 'junction' && s.legs.length >= 5 && maxW(s) >= 16 && lvl0(s));
  }
  if (key === 'ring') {
    return sites.find((s) => s.kind === 'ring' && s.legs.length >= 3);
  }
  if (key === 'paired') {
    return sites.find(
      (s) => s.kind === 'junction' && lvl0(s) && s.legs.some((l) => l.node.pairs.some((g) => g.length === 2))
    );
  }
  if (key === 'taper') {
    // 贯通节点 + 两侧车道数不同 + 宽的一侧够长（能看出 taper）
    return sites.find((s) => {
      if (s.kind !== 'pass' || s.legs.length !== 2) return false;
      const [a, b] = s.legs;
      if (Math.abs(a.leg.lanes - b.leg.lanes) < 1) return false;
      return Math.abs(a.leg.bearing - b.leg.bearing) > 2.6 && Math.max(a.leg.w, b.leg.w) > 9;
    });
  }
  if (key === 'deadend') {
    return sites.find((s) => s.kind === 'deadend' && maxW(s) >= 7);
  }
  return sites.find((s) => s.kind === 'junction' && s.legs.length === 3 && maxW(s) < 10);
}

function nearestSite(sites: Site[], x: number, z: number): Site | undefined {
  let best: Site | undefined;
  let bd = Infinity;
  for (const s of sites) {
    const d = (s.cx - x) * (s.cx - x) + (s.cz - z) * (s.cz - z);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best;
}

/** draw() / boot() 共享的会话状态（main() 里声明的话另外两个作用域看不到） */
let internal = new Set<number>();
let clusterOf: Int32Array | null = null;
/** 中分带多边形：boot 里算一次（median3），draw 直接用 */
let medianPolys: V2[][] = [];

function main(): void {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const hud = document.getElementById('hud') as HTMLDivElement;
  const info = document.getElementById('info') as HTMLDivElement;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const params = new URLSearchParams(location.search);

  let topo: Topo;
  let sites: Site[];
  let trims: Map<number, number>;
  let cache: SceneCache;
  let view: View = { cx: 0, cz: 0, halfW: 90 };
  let scene: Scene3 | null = null;

  let showPaint = params.get('paint') !== '0';
// 调试开关：?notwins=1 关掉双幅收窄，用来分辨「路被压缩」是收窄还是路口几何造成的
if (params.get('nomerge') === '1') (globalThis as unknown as { ROAD3_NOMERGE?: boolean }).ROAD3_NOMERGE = true;
if (params.get('notwins') === '1') (globalThis as unknown as { ROAD3_NOTWINS?: boolean }).ROAD3_NOTWINS = true;
  let showWalk = params.get('walk') !== '0';
  let showGraph = params.get('graph') === '1';
  let showChord = params.get('mouth') === '1';
  let forced: { x: number; z: number } | null = null;
  let presetName: PresetName = (PRESETS as readonly string[]).includes(params.get('preset') ?? '')
    ? (params.get('preset') as PresetName)
    : 'cross';

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let W = 0;
  let H = 0;
  let scale = 1;

  function resize(): void {
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const px = (x: number): number => (x - view.cx) * scale + W / 2;
  const pz = (z: number): number => (z - view.cz) * scale + H / 2;

  function trace(p: V2[]): void {
    ctx.beginPath();
    ctx.moveTo(px(p[0][0]), pz(p[0][1]));
    for (let i = 1; i < p.length; i++) ctx.lineTo(px(p[i][0]), pz(p[i][1]));
    ctx.closePath();
  }

  function fillPolys(polys: V2[][], color: string, dx = 0, dy = 0): void {
    ctx.fillStyle = color;
    for (const p of polys) {
      ctx.beginPath();
      ctx.moveTo(px(p[0][0]) + dx, pz(p[0][1]) + dy);
      for (let i = 1; i < p.length; i++) ctx.lineTo(px(p[i][0]) + dx, pz(p[i][1]) + dy);
      ctx.closePath();
      ctx.fill();
    }
  }

  function draw(): void {
    if (!topo) return;
    scale = Math.min(W, H) / (view.halfW * 2);
    const halfX = view.halfW;
    const halfZ = (view.halfW * H) / Math.min(W, H) / 2;
    const box: [number, number, number, number] = [view.cx - halfX, view.cz - halfZ, view.cx + halfX, view.cz + halfZ];
    scene = buildScene3(topo, sites, trims, box, { paint: showPaint, walk: showWalk, internalLegs: internal, clusterOf: clusterOf ?? undefined, medians: params.get('nomedian') !== '1', medianPolys }, cache);
    (window as unknown as { __dbg: unknown }).__dbg = {
      view,
      box,
      nsites: sites.length,
      first: sites[0] ? [sites[0].cx, sites[0].cz, sites[0].kind] : null,
    };

    ctx.fillStyle = '#0e1013';
    ctx.fillRect(0, 0, W, H);

    // 网格（每 20m）
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const g0 = Math.ceil(box[0] / 20) * 20;
    for (let x = g0; x < box[2]; x += 20) {
      ctx.moveTo(px(x), 0);
      ctx.lineTo(px(x), H);
    }
    const g1 = Math.ceil(box[1] / 20) * 20;
    for (let z = g1; z < box[3]; z += 20) {
      ctx.moveTo(0, pz(z));
      ctx.lineTo(W, pz(z));
    }
    ctx.stroke();

    // 人行道先画
    if (showWalk) fillPolys(scene.walk, WALK);
    /*
     * 中央绿化带：画在 walk 之后、沥青之前。
     *   - 在 walk 之后 → 横穿中分带的那条步行带被盖掉，不会把绿带"切断"；
     *   - 在沥青之前 → 绿带可以一直顶到口线，伸进路口的那截被后画的路口面/带体
     *     自然压掉，路口前后不再留 10~20m 的黑豁口（不需要按节点距离避让）。
     */
    if (scene.median.length) {
      fillPolys(scene.median, MEDIAN);
      ctx.strokeStyle = MEDIAN_EDGE;
      ctx.lineWidth = 1;
      for (const p of scene.median) {
        trace(p);
        ctx.stroke();
      }
    }
    // 再用「路面并集膨胀 1.0m」的沥青把人行道压回去：
    // 路口面与带体之间有大量几厘米到 1m 的接缝，人行道带会从缝里透出来，
    // 看着像一条浅色斜杠把路切断（用户说的「道路被压缩」）。
    // 顺序必须是 walk → 这层沥青垫 → 路缘 → 路面，垫层在最后才能盖住人行道。
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]] as const) {
      fillPolys(scene.road, ASPHALT, dx, dz);
    }
    // 路口面再单独膨胀 2.2m：斜交岔口与带体之间的黑楔子（>1m、<4m）用这层吃掉
    for (const [dx, dz] of [[0, 0], [2.2, 0], [-2.2, 0], [0, 2.2], [0, -2.2], [1.6, 1.6], [-1.6, 1.6], [1.6, -1.6], [-1.6, -1.6]] as const) {
      fillPolys(scene.face, ASPHALT, dx, dz);
    }
    // 路缘：把路面并集按 8 个方向偏移画一遍，只有外轮廓露出来
    const r = 1.9;
    fillPolys(scene.road, CURB, r, 0);
    fillPolys(scene.road, CURB, -r, 0);
    fillPolys(scene.road, CURB, 0, r);
    fillPolys(scene.road, CURB, 0, -r);
    fillPolys(scene.road, CURB, r * 0.7, r * 0.7);
    fillPolys(scene.road, CURB, -r * 0.7, r * 0.7);
    fillPolys(scene.road, CURB, r * 0.7, -r * 0.7);
    fillPolys(scene.road, CURB, -r * 0.7, -r * 0.7);

    fillPolys(scene.road, ASPHALT);
    // 补缝：路口面与带体的接缝处有 0.1~0.4m 的细缝，下面垫的人行道/路缘会透出来，
    // 看着像「道路被削细」。用 0.5m 的膨胀沥青垫一层把细缝吃掉（在路缘之后画，免得被路缘盖回去）。
    fillPolys(scene.road, ASPHALT, 0, 0);
    fillPolys(scene.road, ASPHALT, 0.5, 0);
    fillPolys(scene.road, ASPHALT, -0.5, 0);
    fillPolys(scene.road, ASPHALT, 0, 0.5);
    fillPolys(scene.road, ASPHALT, 0, -0.5);
    // 路口面稍微亮一点，方便看块
    if (params.get('layers') === '1') fillPolys(scene.face, ASPHALT2);

    if (scene.island.length) {
      fillPolys(scene.island, ISLAND);
      ctx.strokeStyle = ISLAND_EDGE;
      ctx.lineWidth = 1.2;
      for (const p of scene.island) {
        trace(p);
        ctx.stroke();
      }
    }

    if (showPaint) {
      fillPolys(scene.paint, PAINT);
      // 15cm 的标线在 0.2m/px 的视野下不到 1px，fill 完只剩半透明一丝，
      // 斜向还断成锯齿。2D 预览里再描 1px 同色边把它续起来（不影响几何，
      // 3D 是 shader 按真实宽度画的，不需要这一步）。
      ctx.strokeStyle = PAINT;
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      for (const p of scene.paint) {
        trace(p);
        ctx.stroke();
      }
      // 中心双黄单独上色：现实里中心线是黄的，全白看着"不专业"
      fillPolys(scene.paintY, PAINT_Y);
      ctx.strokeStyle = PAINT_Y;
      for (const p of scene.paintY) {
        trace(p);
        ctx.stroke();
      }
    }

    if (showChord) {
      ctx.strokeStyle = 'rgba(120,210,255,0.85)';
      ctx.lineWidth = 1;
      for (const m of scene.mouths) {
        ctx.beginPath();
        ctx.moveTo(px(m.PL[0]), pz(m.PL[1]));
        ctx.lineTo(px(m.PR[0]), pz(m.PR[1]));
        ctx.stroke();
        ctx.fillStyle = 'rgba(120,210,255,0.9)';
        ctx.beginPath();
        ctx.arc(px(m.PL[0]), pz(m.PL[1]), 1.9, 0, Math.PI * 2);
        ctx.arc(px(m.PR[0]), pz(m.PR[1]), 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (showGraph) {
      for (const n of scene.nodes) {
        ctx.fillStyle = n.role === 'junction' ? '#ff8a3d' : n.role === 'ring' ? '#c05bd6' : n.role === 'deadend' ? '#8a8f98' : '#4a90d9';
        ctx.beginPath();
        ctx.arc(px(n.x), pz(n.z), 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(120,160,220,0.5)';
      ctx.lineWidth = 1;
      for (const seg of topo.segs) {
        let hit = false;
        for (const p of seg.pts) if (p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]) { hit = true; break; }
        if (!hit) continue;
        ctx.beginPath();
        ctx.moveTo(px(seg.pts[0][0]), pz(seg.pts[0][1]));
        for (let i = 1; i < seg.pts.length; i++) ctx.lineTo(px(seg.pts[i][0]), pz(seg.pts[i][1]));
        ctx.stroke();
      }
    }

    drawScale();
    updateHud();
  }

  function drawScale(): void {
    const m = 20;
    const w = m * scale;
    const x0 = 26;
    const y0 = H - 30;
    ctx.strokeStyle = 'rgba(230,230,220,0.75)';
    ctx.fillStyle = 'rgba(230,230,220,0.75)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + w, y0);
    ctx.moveTo(x0, y0 - 4);
    ctx.lineTo(x0, y0 + 4);
    ctx.moveTo(x0 + w, y0 - 4);
    ctx.lineTo(x0 + w, y0 + 4);
    ctx.stroke();
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillText(`${m} m`, x0 + w + 8, y0 + 4);
  }

  function updateHud(): void {
    if (!scene) return;
    const picked = forced ? nearestSite(sites, forced.x, forced.z) : pickSite(topo, sites, presetName as PresetName);
    hud.textContent = `${presetName}  ·  ${scene.stats.sites} 路口 / ${scene.stats.segs} 段 / ${scene.stats.paint} 标线  ·  ${scene.stats.ms.toFixed(0)}ms`;
    const parts: string[] = [];
    if (picked) {
      parts.push(`site#${picked.i} ${picked.kind} legs=${picked.legs.length}`);
      parts.push(`at ${picked.cx.toFixed(1)},${picked.cz.toFixed(1)}`);
    }
    const g = scene.face.length;
    parts.push(`faces=${g}`);
    const fb = scene.nodes.filter((n) => n.fallback !== 'none').length;
    if (fb) parts.push(`fallback=${fb}`);
    info.textContent = parts.join('  ·  ');
    (window as unknown as { __scene: Scene3 }).__scene = scene;
  }

  async function boot(): Promise<void> {
    resize();
    const [world, tp] = await Promise.all([
      loadJson<WorldJson>('data/world.json'),
      loadJson<Parameters<typeof buildTopo>[1]>('data/road-topology.json'),
    ]);
    topo = buildTopo(world, tp);
    // 先并短段（10~20m 的碎段接进邻段），再收窄双幅：否则短段两端的口距直接把带体吃光，
    // 路口前后会突然「掐细」成一条楔子（截图里那些细颈）。
    mergeShort(topo, true);
    narrowTwins(topo);
    sites = params.get('nosplit') === '1' ? buildSites(topo) : refineSites(buildSites(topo), topo);
    trims = computeTrims3(topo, sites);
    {
      const cl = clusterSites(topo, sites);
      internal = cl.internal;
      clusterOf = cl.of;
      console.log(`${cl.count} 组，组内腿 ${cl.internal.size} 条，最大组 ${cl.big[0]?.n ?? 0} 站`);
    }
    cache = makeCache(sites);
    /*
     * 中分带（median3）全图算一次：2.2s、3752 条。放在 boot 里，翻页/缩放只做多边形填充。
     * `?nomedian=1` 关掉它，用来对比"带内虚线是不是被读成中心线"。
     */
    if (params.get('nomedian') !== '1') {
      const t0 = performance.now();
      const strips = buildMedians(topo);
      medianPolys = [];
      for (const m of strips) {
        const p = stripPoly(m.pts, m.half);
        if (p) medianPolys.push(p);
      }
      console.log(`中分带 ${medianPolys.length} 条 / ${strips.length} 组 · ${Math.round(performance.now() - t0)}ms`);
    }

    const pxq = Number(params.get('x'));
    const pzq = Number(params.get('z'));
    const wq = Number(params.get('w'));
    if (params.has('x') && params.has('z') && Number.isFinite(pxq) && Number.isFinite(pzq)) {
      view = { cx: pxq, cz: pzq, halfW: Number.isFinite(wq) && wq > 4 ? wq : 90 };
      forced = { x: pxq, z: pzq };
    } else {
      const s = pickSite(topo, sites, presetName as PresetName) ?? sites[0];
      view = { cx: s.cx, cz: s.cz, halfW: presetName === 'taper' ? 110 : presetName === 'multi' ? 100 : 80 };
      if (params.has('w') && Number.isFinite(wq) && wq > 3) view.halfW = wq;
    }
    draw();
    (window as unknown as { __ready: boolean }).__ready = true;
  }

  window.addEventListener('resize', () => {
    resize();
    draw();
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const k = Math.exp(e.deltaY * 0.0012);
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const wx = view.cx + (mx - W / 2) / scale;
      const wz = view.cz + (my - H / 2) / scale;
      const next = Math.max(12, Math.min(600, view.halfW * k));
      const s2 = Math.min(W, H) / (next * 2);
      view.cx = wx - (mx - W / 2) / s2;
      view.cz = wz - (my - H / 2) / s2;
      view.halfW = next;
      draw();
    },
    { passive: false }
  );

  let drag: { x: number; y: number; cx: number; cz: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, cx: view.cx, cz: view.cz };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    view.cx = drag.cx - (e.clientX - drag.x) / scale;
    view.cz = drag.cz - (e.clientY - drag.y) / scale;
    draw();
  });
  canvas.addEventListener('pointerup', () => {
    drag = null;
  });

  window.addEventListener('keydown', (e) => {
    const idx = Number(e.key);
    if (idx >= 1 && idx <= PRESETS.length) {
      presetName = PRESETS[idx - 1];
      const s = pickSite(topo, sites, presetName);
      if (s) {
        view = { cx: s.cx, cz: s.cz, halfW: presetName === 'taper' ? 110 : presetName === 'multi' ? 100 : 80 };
        draw();
      }
      return;
    }
    if (e.key === 'g') {
      showGraph = !showGraph;
      draw();
    }
    if (e.key === 'm') {
      showChord = !showChord;
      draw();
    }
    if (e.key === 'p') {
      showPaint = !showPaint;
      draw();
    }
    if (e.key === 'w') {
      showWalk = !showWalk;
      draw();
    }
  });

  boot().catch((err) => {
    hud.textContent = `加载失败：${(err as Error).message}`;
    console.error(err);
  });
}

main();





