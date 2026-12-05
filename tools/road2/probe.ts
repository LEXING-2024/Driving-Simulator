import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea, polyLen } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));

const t0 = performance.now();
const topo = buildTopo(world, topoJson);
console.log(`拓扑装配 ${(performance.now() - t0).toFixed(0)}ms  nodes=${topo.nodes.length} legs=${topo.legs.length} segs=${topo.segs.length}`);

const roles: Record<string, number> = {};
for (const nd of topo.nodes) roles[nd.role] = (roles[nd.role] ?? 0) + 1;
console.log('roles', roles);

// 转向统计（抽样 3000 个路口，避免全量太慢）
let sampled = 0;
const kinds: Record<string, number> = {};
let uturn = 0;
let degFace = 0;
let badFace = 0;
for (const nd of topo.nodes) {
  if (nd.role !== 'junction') continue;
  if (sampled++ > 3000) break;
  const g = nodeGeom(topo, nd);
  for (const t of g.turns) kinds[t.path.kind] = (kinds[t.path.kind] ?? 0) + 1;
  uturn += g.turns.filter((t) => t.path.kind === 'uturn').length;
  if (!g.face || g.face.length < 3) degFace++;
  else if (polyArea(g.face) < 1) badFace++;
}
console.log('sample junctions', sampled, 'turns', kinds, 'uturn', uturn, '无面', degFace, '面积极小', badFace);

// 单个路口详查
const pick = (kind: string) => topo.nodes.find((n) => n.kind === kind && n.effDeg >= 4);
for (const kind of ['cross', 't', 'multi']) {
  const nd = pick(kind);
  if (!nd) continue;
  const g = nodeGeom(topo, nd);
  const legs = nd.legs.map((li) => topo.legs[li]);
  console.log(
    `\n[${kind}] node#${nd.i} (${nd.x.toFixed(0)},${nd.z.toFixed(0)}) effDeg=${nd.effDeg} trims=${g.trims.map((t) => t.toFixed(1)).join(',')} face=${g.face?.length ?? 0}pts area=${g.face ? polyArea(g.face).toFixed(0) : 0}`
  );
  legs.forEach((l, k) => {
    console.log(
      `  leg${k} ${l.cls.padEnd(14)} b=${((l.bearing * 180) / Math.PI).toFixed(0).padStart(4)}° w=${l.w} lanes=${l.lanes} ${l.oneway ? (l.away ? '单行·驶离' : '单行·驶入') : '双向'}`
    );
  });
  const byKind: Record<string, number> = {};
  for (const t of g.turns) byKind[t.path.kind] = (byKind[t.path.kind] ?? 0) + 1;
  console.log('  turns', byKind);
  for (const t of g.turns.filter((x) => x.path.kind !== 'through').slice(0, 6)) {
    console.log(
      `   ${t.path.kind} leg${legs.findIndex((l) => l.i === t.from)}→leg${legs.findIndex((l) => l.i === t.to)} ang=${((t.path.ang * 180) / Math.PI).toFixed(0)}° R=${t.path.R === Infinity ? 'inf' : t.path.R.toFixed(1)} len=${polyLen(t.path.pts).toFixed(0)}m`
    );
  }
}

// 区域装配
const boxes: [string, [number, number, number, number]][] = [
  ['端州老城', [32000, -19500, 33600, -18400]],
  ['高要', [27000, -21500, 28600, -20400]],
];
for (const [name, box] of boxes) {
  const s = buildScene(topo, box);
  console.log(`\n[scene ${name}] nodes=${s.stats.nodes} segs=${s.stats.segs} road=${s.stats.road} paint=${s.stats.paint} island=${s.stats.island} ${s.stats.ms.toFixed(0)}ms`);
}

