/**
 * 路口综合体（cluster3）体检：看 25m 内到底并了多少组、多少条腿被判为组内。
 *
 *   node tools/road2-run.mjs tools/road3/probe-cluster.ts [R=25] [X=.. Z=..]
 *
 * 给了 X/Z 时只打印这一带的组（成员站坐标 + 组内腿数），排查「为什么这里还叠着斑马线」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { refineSites } from '../../src/world/road3/sites3';
import { narrowTwins } from '../../src/world/road3/fit3';
import { mergeShort } from '../../src/world/road3/merge-short';
import { clusterSites } from '../../src/world/road3/cluster3';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const R = Number(process.env.R ?? process.argv[2] ?? 25);
const X = process.env.X ?? process.argv[3];
const Z = process.env.Z ?? process.argv[4];

const topo = buildTopo(world, tp);
mergeShort(topo, true);
narrowTwins(topo);
const sites = refineSites(buildSites(topo), topo);
const cl = clusterSites(topo, sites, R);

console.log(`站点 ${sites.length}  组 ${cl.count}  组内腿 ${cl.internal.size}  腿总数 ${topo.legs.length}`);
console.log(`最大几组：${cl.big.map((b) => `${b.n}站/跨度${b.span.toFixed(0)}m@${b.root}`).join('  ')}`);

if (X !== undefined && Z !== undefined) {
  const x = Number(X);
  const z = Number(Z);
  const near = sites
    .map((s) => ({ s, d: Math.hypot(s.cx - x, s.cz - z) }))
    .filter((o) => o.d < 60)
    .sort((a, b) => a.d - b.d);
  console.log(`\n60m 内 ${near.length} 个站`);
  for (const { s, d } of near) {
    const legs = s.legs ? s.legs.length : 0;
    const inner = s.legs ? s.legs.filter((l) => cl.internal.has(l.leg.i)).length : 0;
    console.log(
      `  site#${s.i} ${s.kind} @${s.cx.toFixed(1)},${s.cz.toFixed(1)} d=${d.toFixed(1)} 组=${cl.of[s.i]} 腿${legs}(组内${inner}) nodes=${s.nodes.length}`
    );
  }
}

