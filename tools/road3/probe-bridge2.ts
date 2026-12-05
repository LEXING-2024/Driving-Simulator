/**
 * 桥隧纵断面 / 桥墩数值体检（不需要浏览器）。
 * node tools/road2-run.mjs tools/road3/probe-bridge2.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { verticalProfile } from '../../src/world/road3/vertical3';
import { ElevField } from '../../src/world/road3/field3';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const topo = buildTopo(world, tp) as any;

// v1 tokens 从这里来：world.roads 与 token 是同一套（id = 下标）
const tokens = world.roads.map((r: any, i: number) => {
  const pts = r.x as number[][];
  const elev = r.elev ?? r.e ?? [];
  let mnX = Infinity, mnZ = Infinity, mxX = -Infinity, mxZ = -Infinity;
  for (const p of pts) { mnX = Math.min(mnX, p[0]); mxX = Math.max(mxX, p[0]); mnZ = Math.min(mnZ, p[1]); mxZ = Math.max(mxZ, p[1]); }
  return { id: String(i), n: r.n ?? '', p: pts, w: r.w ?? 7, b: r.b ? 1 : 0, u: r.u ? 1 : 0, o: r.o ?? 0, l: r.l ?? 2, c: r.c ?? '', d: 0, laneW: 3.5, elev, maxHalf: (r.w ?? 7) / 2, bb: [mnX, mnZ, mxX, mxZ] };
});
console.log('tokens', tokens.length, 'elev0', tokens[0].elev.length, tokens[0].p.length);

const G = new ElevField();
const A = new ElevField();
for (const t of tokens) { A.addToken(t, () => true); G.addToken(t, (q: any) => !q.b && !q.u); }
const ground = (x: number, z: number) => { const h = G.near(x, z, 3); return h ? h.y : 4; };
const near = (x: number, z: number, r: number, skip: number) => A.near(x, z, r, skip);
const onRoad = (x: number, z: number) => { const h = G.near(x, z, 1); return !!h && h.d < 4; };

const ctx = { ground, near, onRoad };
const list = topo.segs.filter((s: any) => (s.br || s.tu) && !s.ring);
const picks = [
  topo.segs.find((s: any) => s.way === 16641),
  topo.segs.filter((s: any) => s.br && s.len > 200 && s.len < 400).sort((a: any, b: any) => (b.w ?? 0) - (a.w ?? 0))[0],
  topo.segs.filter((s: any) => s.tu && s.len > 300 && s.len < 900)[0],
].filter(Boolean);
console.log('brtu segs', list.length);

for (const seg of picks as any[]) {
  const t0 = performance.now();
  const y = verticalProfile(seg, ctx as any);
  const ms = performance.now() - t0;
  let maxG = 0, minClear = Infinity, above = 0, below = 0;
  for (let i = 0; i < y.length; i++) {
    const g = ground(seg.pts[i][0], seg.pts[i][1]);
    const d = y[i] - g;
    if (seg.br) { minClear = Math.min(minClear, d); if (d > 1) above++; }
    else { if (d < 0) below++; if (d > -1) above++; }
    if (i) {
      const dl = Math.hypot(seg.pts[i][0] - seg.pts[i - 1][0], seg.pts[i][1] - seg.pts[i - 1][1]);
      if (dl > 0.5) maxG = Math.max(maxG, Math.abs(y[i] - y[i - 1]) / dl);
    }
  }
  // 桥墩采样
  let piers = 0, piersOnRoad = 0;
  if (seg.br) {
    let acc = 0;
    for (let i = 1; i < seg.pts.length; i++) {
      acc += Math.hypot(seg.pts[i][0] - seg.pts[i - 1][0], seg.pts[i][1] - seg.pts[i - 1][1]);
      if (acc > 30) {
        acc = 0;
        const p = seg.pts[i];
        if (y[i] - ground(p[0], p[1]) >= 2.5) {
          piers++;
          if (onRoad(p[0], p[1])) piersOnRoad++;
        }
      }
    }
  }
  console.log(
    `${seg.br ? '桥' : '隧'} seg#${seg.id} way#${seg.way} len=${seg.len.toFixed(0)} w=${seg.w} ${seg.cls} ${seg.name || ''}`,
    `pts=${seg.pts.length} y=[${Math.min(...y).toFixed(1)}, ${Math.max(...y).toFixed(1)}]`,
    seg.br ? `minClear=${minClear.toFixed(2)} 上跨点=${above}` : `洞内点=${below} 洞外点=${above}`,
    `maxGrade=${(maxG * 100).toFixed(1)}%`,
    seg.br ? `桥墩=${piers} 压路=${piersOnRoad}` : '',
    `${ms.toFixed(1)}ms`
  );
}

