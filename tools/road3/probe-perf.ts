/**
 * road3 3D 化可行性：按 chunk 尺寸测 buildScene3 的冷/热耗时。
 * 用法：node tools/road2-run.mjs tools/road3/probe-perf.ts [X=..] [Z=..]
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { refineSites } from '../../src/world/road3/sites3';
import { narrowTwins } from '../../src/world/road3/fit3';
import { mergeShort } from '../../src/world/road3/merge-short';
import { clusterSites } from '../../src/world/road3/cluster3';
import { computeTrims3 } from '../../src/world/road3/junction3';
import { buildScene3, makeCache, stripPoly } from '../../src/world/road3/scene3';
import { buildMedians } from '../../src/world/road3/median3';
import { buildSceneMeshes, makeMats3 } from '../../src/world/road3/render3';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));

let t0 = performance.now();
const topo = buildTopo(world, tp) as any;
mergeShort(topo, true);
narrowTwins(topo);
const sites = refineSites(buildSites(topo), topo) as any[];
const trims = computeTrims3(topo, sites);
const cl = clusterSites(topo, sites);
const cache = makeCache(sites);
console.log(`boot ${Math.round(performance.now() - t0)}ms · ${sites.length} 站 · ${cl.count} 组`);

t0 = performance.now();
const medianPolys: number[][][] = [];
for (const m of buildMedians(topo) as any[]) {
  const p = stripPoly(m.pts, m.half);
  if (p) medianPolys.push(p as any);
}
console.log(`中分带 ${medianPolys.length} 条 · ${Math.round(performance.now() - t0)}ms`);

const X = Number(process.env.X ?? -2684);
const Z = Number(process.env.Z ?? -1148);
console.log(`spot ${X},${Z}`);

for (const w of [150, 300, 600, 1200, 2400]) {
  const box: [number, number, number, number] = [X - w / 2, Z - w / 2, X + w / 2, Z + w / 2];
  for (const pass of [1, 2, 3]) {
    const t = performance.now();
    const sc = buildScene3(topo, sites, trims, box, { clusterOf: cl.of, medianPolys: medianPolys as any }, cache);
    const ms = performance.now() - t;
    console.log(
      `w=${String(w).padStart(4)} ${pass === 1 ? '冷' : '热'} ${ms.toFixed(1).padStart(8)}ms  ` +
        `路口 ${String(sc.stats.sites).padStart(4)} 段 ${String(sc.stats.segs).padStart(4)} ` +
        `road ${String(sc.stats.road).padStart(5)} walk ${String(sc.stats.walk).padStart(5)} paint ${String(sc.stats.paint).padStart(5)} ` +
        `road 顶点 ${(sc.road.reduce((a, p) => a + p.length, 0) / 1000).toFixed(1)}k`
    );
  }
}

// 三角化 + 建网格的纯耗时（高程用常数，隔离 yOf）
const mats = makeMats3();
const box2: [number, number, number, number] = [X - 600, Z - 600, X + 600, Z + 600];
const sc2 = buildScene3(topo, sites, trims, box2, { clusterOf: cl.of, medianPolys: medianPolys as any }, cache);
for (let i = 0; i < 2; i++) {
  const t = performance.now();
  const g = buildSceneMeshes(sc2, () => 0, mats);
  console.log(`mesh ${(performance.now() - t).toFixed(1)}ms · 子网格 ${g.children.length} · 面 ${sc2.stats.road}+${sc2.stats.walk}+${sc2.stats.paint}`);
}

