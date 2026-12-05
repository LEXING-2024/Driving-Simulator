/** 打印某 site 的转角弧与转角人行带的半径关系。X=7006 Z=796 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { refineSites } from '../../src/world/road3/sites3';
import { computeTrims3, solveSite } from '../../src/world/road3/junction3';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp);
const sites = refineSites(buildSites(t), t);
const trims = computeTrims3(t, sites);
const X = Number(process.env.X ?? 7006);
const Z = Number(process.env.Z ?? 796);
let best: any;
let bd = Infinity;
for (const s of sites as any[]) {
  const d = (s.cx - X) ** 2 + (s.cz - Z) ** 2;
  if (d < bd) {
    bd = d;
    best = s;
  }
}
const g: any = solveSite(t, best, trims);
console.log(`site#${best.i} ring=${g.ring?.length} walk=${g.walk.length} corners=${g.corners.length} fb=${g.fallback}`);
for (const c of g.corners) {
  if (c.kind !== 'arc') {
    console.log(`corner ${c.a}-${c.b} chamfer`);
    continue;
  }
  console.log(
    `corner ${c.a}-${c.b} arc R=${c.R.toFixed(2)} O=(${c.O[0].toFixed(2)},${c.O[1].toFixed(2)}) a0=${c.a0.toFixed(2)} sw=${c.sweep.toFixed(2)} TA=(${c.TA[0].toFixed(2)},${c.TA[1].toFixed(2)}) TB=(${c.TB[0].toFixed(2)},${c.TB[1].toFixed(2)})`
  );
}
for (let i = 0; i < g.walk.length; i++) {
  const poly: number[][] = g.walk[i];
  // 与本 site 所有 corner 圆心比半径
  let line = `walk${i} n=${poly.length}`;
  for (const c of g.corners) {
    if (c.kind !== 'arc') continue;
    let mn = Infinity;
    let mx = -Infinity;
    for (const p of poly) {
      const r = Math.hypot(p[0] - c.O[0], p[1] - c.O[1]);
      mn = Math.min(mn, r);
      mx = Math.max(mx, r);
    }
    if (mn < c.R + 12 && mx > c.R - 12) line += ` | corner${c.a}-${c.b}: r ${mn.toFixed(2)}..${mx.toFixed(2)} (R=${c.R.toFixed(2)})`;
  }
  console.log(line);
}
if (g.ring) {
  for (const c of g.corners) {
    if (c.kind !== 'arc') continue;
    const rs: number[] = [];
    for (const p of g.ring as number[][]) {
      const ang = Math.atan2(p[1] - c.O[1], p[0] - c.O[0]);
      let d = ang - c.a0;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      const t = c.sweep === 0 ? 0 : d / c.sweep;
      if (t > 0.05 && t < 0.95) rs.push(Math.hypot(p[0] - c.O[0], p[1] - c.O[1]));
    }
    console.log(`ring@corner${c.a}-${c.b} R=${c.R.toFixed(2)} 弧内点 ${rs.length} 个 r=${rs.length ? Math.min(...rs).toFixed(2) + '..' + Math.max(...rs).toFixed(2) : '-'}`);
  }
}

