/**
 * road2 质检页：把拓扑直接画成一张正射图（真实米制，1px ≈ 0.1m）。
 *
 * 用途是"看几何对不对"，所以刻意做得像工程图：
 *   - 沥青 = 深灰，标线 = 米白，实体岛 = 灰绿，导流区 = 斜纹
 *   - 可选叠节点/腿（按 g）
 *   - 支持 URL 参数定视口：?x=&z=&w=  或  ?preset=cross|t|multi|ring|deadend|paired
 */
import { buildTopo } from './topo';
import type { Topo } from './topo';
import { buildSites } from './sites';
import type { Site } from './sites';
import { buildArms, siteGeom } from './build';
import { buildScene } from './scene';
import type { BBox } from './scene';
import { drawScene, drawScaleBar } from './draw';
import type { View } from './draw';

interface Preset {
  name: string;
  w: number;
  pick: (t: Topo, s: Site[]) => Site | undefined;
}

const maxW = (s: Site): number => Math.max(...s.legs.map((l) => l.leg.w));

const PRESETS: Preset[] = [
  { name: 'cross', w: 70, pick: (_t, s) => s.find((x) => x.kind === 'junction' && x.legs.length === 4 && maxW(x) >= 18) },
  { name: 't', w: 70, pick: (_t, s) => s.find((x) => x.kind === 'junction' && x.legs.length === 3 && maxW(x) >= 18) },
  { name: 'multi', w: 85, pick: (_t, s) => s.find((x) => x.kind === 'junction' && x.legs.length >= 5) },
  { name: 'ring', w: 120, pick: (_t, s) => s.find((x) => x.kind === 'ring') },
  { name: 'deadend', w: 45, pick: (_t, s) => s.find((x) => x.kind === 'deadend' && maxW(x) >= 7) },
  { name: 'paired', w: 70, pick: (_t, s) => s.find((x) => x.kind === 'junction' && x.legs.some((l) => l.leg.paired)) },
];

async function loadJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return (await r.json()) as T;
}

function main(): void {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const hud = document.getElementById('hud') as HTMLDivElement;
  const params = new URLSearchParams(location.search);

  let topo: Topo;
  let sites: Site[];
  let view: View = { cx: 32778.8, cz: -18902.2, halfW: 130 };
  let showGraph = params.get('graph') === '1';
  const withPaint = params.get('paint') !== '0';
  const debug = params.get('debug') === '1';

  function applyPreset(name: string): boolean {
    const p = PRESETS.find((x) => x.name === name);
    if (!p) return false;
    const site = p.pick(topo, sites);
    if (!site) return false;
    view = { cx: site.cx, cz: site.cz, halfW: p.w };
    return true;
  }

  function draw(): void {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const box: BBox = [view.cx - view.halfW, view.cz - (view.halfW * H) / W, view.cx + view.halfW, view.cz + (view.halfW * H) / W];
    const s = buildScene(topo, sites, box, { paint: withPaint });

    drawScene(canvas, s, view, { paint: withPaint, curb: params.get('curb') !== '0' });
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const scale = W / (view.halfW * 2);
    const px = (x: number) => (x - view.cx) * scale + W / 2;
    const pz = (z: number) => (z - view.cz) * scale + H / 2;

    if (showGraph) {
      for (const n of s.nodes) {
        const r = n.role === 'junction' ? 3.4 : n.role === 'deadend' ? 2.2 : 2.6;
        ctx.fillStyle = n.role === 'junction' ? '#ff8a3d' : n.role === 'ring' ? '#c05bd6' : n.role === 'deadend' ? '#8a8f98' : '#4a90d9';
        ctx.beginPath();
        ctx.arc(px(n.x), pz(n.z), r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (debug) {
      for (const site of sites) {
        if (Math.hypot(site.cx - view.cx, site.cz - view.cz) > view.halfW * 1.7) continue;
        const g = siteGeom(topo, site);
        const arms = buildArms(g.legs);
        if (g.face && g.face.length >= 3) {
          ctx.strokeStyle = '#ff8a3d';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(px(g.face[0][0]), pz(g.face[0][1]));
          for (let i = 1; i < g.face.length; i++) ctx.lineTo(px(g.face[i][0]), pz(g.face[i][1]));
          ctx.closePath();
          ctx.stroke();
        }
        ctx.strokeStyle = '#4ad6ff';
        ctx.lineWidth = 1;
        for (const a of arms) {
          ctx.beginPath();
          ctx.moveTo(px(a.L[0]), pz(a.L[1]));
          ctx.lineTo(px(a.R[0]), pz(a.R[1]));
          ctx.stroke();
        }
        ctx.fillStyle = '#ff3d7f';
        for (const mr of g.legs) {
          for (const q of [mr.mouth.L, mr.mouth.R]) {
            ctx.beginPath();
            ctx.arc(px(q[0]), pz(q[1]), 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    if (params.get('paint') === 'dbg') {
      const COLK: Record<string, string> = { seg: '#39d98a', stop: '#ff4d6d', arrow: '#ffd166', uturn: '#4dabf7', giveway: '#c77dff' };
      for (const p of s.paint) {
        if (p.length < 3) continue;
        const k = (p as unknown as { kind?: string }).kind ?? 'x';
        ctx.fillStyle = COLK[k] ?? '#ffffff';
        ctx.beginPath();
        ctx.moveTo(px(p[0][0]), pz(p[0][1]));
        for (let i = 1; i < p.length; i++) ctx.lineTo(px(p[i][0]), pz(p[i][1]));
        ctx.closePath();
        ctx.fill();
      }
    }

    drawScaleBar(canvas, view);
    hud.textContent = `${s.stats.nodes} 节点 · ${s.stats.segs} 路段 · ${s.stats.road} 面 · ${s.stats.paint} 标线 · ${s.stats.ms.toFixed(0)}ms`;
  }

  let drag: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', () => {
    drag = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const scale = window.innerWidth / (view.halfW * 2);
    view.cx -= (e.clientX - drag.x) / scale;
    view.cz -= (e.clientY - drag.y) / scale;
    drag = { x: e.clientX, y: e.clientY };
    draw();
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const k = Math.exp(e.deltaY * 0.0012);
      view.halfW = Math.max(12, Math.min(1500, view.halfW * k));
      draw();
    },
    { passive: false }
  );
  window.addEventListener('keydown', (e) => {
    if (e.key === 'g') {
      showGraph = !showGraph;
      draw();
    }
    const idx = Number(e.key);
    if (idx >= 1 && idx <= PRESETS.length) {
      if (applyPreset(PRESETS[idx - 1].name)) draw();
    }
  });
  window.addEventListener('resize', draw);

  (async () => {
    const [world, topoJson] = await Promise.all([
      loadJson<{ roads: never[] }>('data/world.json'),
      loadJson<never>('data/road-topology.json'),
    ]);
    const t0 = performance.now();
    topo = buildTopo(world as never, topoJson as never);
    sites = buildSites(topo);
    const ms = performance.now() - t0;

    const qx = params.get('x');
    const qz = params.get('z');
    const qw = params.get('w');
    if (qx && qz) view = { cx: Number(qx), cz: Number(qz), halfW: Number(qw ?? 120) };
    else if (params.get('preset')) applyPreset(params.get('preset')!);

    draw();
    const info = document.getElementById('info') as HTMLDivElement;
    info.textContent = `拓扑装配 ${ms.toFixed(0)}ms · ${topo.nodes.length} 节点 · ${sites.length} 路口综合体 · ${topo.segs.length} 段`;
    (window as unknown as { __ready: boolean }).__ready = true;
  })();
}

main();
