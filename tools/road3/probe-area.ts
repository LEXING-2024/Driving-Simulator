/** 单个路口面的面积/轮廓对比：直切 vs 圆弧。用法：X=7006 Z=796 node tools/road2-run.mjs tools/road3/probe-area.ts */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { refineSites } from '../../src/world/road3/sites3';
import { computeTrims3, solveSite } from '../../src/world/road3/junction3';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp) as any;
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);
const X = Number(process.env.X ?? 7006);
const Z = Number(process.env.Z ?? 796);

let best: any = null;
let bd = Infinity;
for (const s of sites) {
  const d = (s.cx - X) ** 2 + (s.cz - Z) ** 2;
  if (d < bd) {
    bd = d;
    best = s;
  }
}

function area(p: number[][]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[i];
    const r = p[(i + 1) % p.length];
    a += q[0] * r[1] - r[0] * q[1];
  }
  return Math.abs(a) / 2;
}

for (const mode of ['arc', 'chamfer']) {
  (globalThis as any).ROAD3_CHAMFER = mode === 'chamfer';
  const g: any = solveSite(t, best, trims);
  const ring: number[][] = g.ring ?? [];
  if (!ring.length) {
    console.log(mode, 'ring=null');
    continue;
  }
  const ds = ring.map((p) => Math.hypot(p[0] - best.cx, p[1] - best.cz));
  console.log(
    `${mode.padEnd(7)} 顶点 ${String(ring.length).padStart(3)}  面积 ${area(ring).toFixed(1)}m²  ` +
      `离节点 min ${Math.min(...ds).toFixed(2)} / max ${Math.max(...ds).toFixed(2)} / 均 ${(ds.reduce((a, b) => a + b, 0) / ds.length).toFixed(2)}`
  );
  console.log('   口: ' + g.mouths.map((m: any) => `${m.leg.cls.slice(0, 4)} d=${m.d.toFixed(1)} w=${(m.half.L + m.half.R).toFixed(1)}`).join(' | '));
}
(globalThis as any).ROAD3_CHAMFER = false;

