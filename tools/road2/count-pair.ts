import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { laneWidth } from '../../src/world/road3/topo';
import { left, sub, dot, mul, add } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

const canEnter = (l: any) => !l.oneway || !l.away;
const canLeave = (l: any) => !l.oneway || l.away;

let pairNodes = 0, pairTotal = 0, legal = 0, wide = 0;
const byKind: Record<string, number> = {};
const samples: { node: number; x: number; z: number; kind: string; gap: number }[] = [];
for (const nd of topo.nodes) {
  if (!nd.pairs.length) continue;
  pairNodes++;
  byKind[nd.kind] = (byKind[nd.kind] ?? 0) + 1;
  for (const g of nd.pairs) {
    if (g.length !== 2) continue;
    pairTotal++;
    const A = topo.legs[nd.legs[g[0]]];
    const B = topo.legs[nd.legs[g[1]]];
    if (!A || !B) continue;
    // 两条内侧车道中心的间距
    const nA = left(A.dir);
    const sA = Math.sign(dot(sub(B.dir, A.dir), nA)) || 1;
    const pa = add([nd.x, nd.z], mul(A.dir, 6));
    const pb = add([nd.x, nd.z], mul(B.dir, 6));
    const ia = add(pa, mul(nA, sA * (A.w / 2 - laneWidth(A) / 2)));
    const ib = add(pb, mul(left(B.dir), -sA * (B.w / 2 - laneWidth(B) / 2)));
    const h = Math.hypot(ia[0] - ib[0], ia[1] - ib[1]) / 2;
    if (canEnter(A) && canLeave(B)) {
      legal++;
      if (h >= 4.6) {
        wide++;
        if (samples.length < 6) samples.push({ node: nd.i, x: nd.x, z: nd.z, kind: nd.kind, gap: +(h * 2).toFixed(1) });
      }
    }
  }
}
console.log(`含 pairs 的节点 ${pairNodes}，pair 组 ${pairTotal}`);
console.log('按 kind', byKind);
console.log(`方向合法 ${legal}，掉头半径够 ${wide}`);
for (const s of samples) console.log(`  node#${s.node} ${s.kind} (${s.x},${s.z}) 内侧车道距 ${s.gap}m`);

