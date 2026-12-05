import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { mouthOf, ribbonChunks } from '../../src/world/road3/surface';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const nd = topo.nodes.find((n) => n.id === 6529779488611456)!;
const g = nodeGeom(topo, nd);
const k = 0;
const leg = topo.legs[nd.legs[k]];
const seg = topo.segs[leg.seg];
const m = g.mouths[k];
const l0 = topo.legs.find((l) => l.seg === leg.seg && l.end === 0)!;
const l1 = topo.legs.find((l) => l.seg === leg.seg && l.end === 1)!;
const mA = l0.i === leg.i ? m : mouthOf(topo, l0, 0.8);
const mB = l1.i === leg.i ? m : mouthOf(topo, l1, 0.8);
const ch = ribbonChunks(topo, seg, mA, mB, mA.trim, mB.trim, 150);
const band = ch[ch.length - 1];
console.log('chunk pts', band.length, 'first', band[0], 'last', band[band.length - 1]);
console.log('mouth L', m.L, 'R', m.R);
// 找离节点最近的 8 个点（按序号）
const near = band
  .map((p, i) => ({ i, d: Math.hypot(p[0] - nd.x, p[1] - nd.z), p }))
  .sort((a, b) => a.d - b.d)
  .slice(0, 8);
for (const q of near) console.log(`  idx${q.i} d=${q.d.toFixed(2)} (${q.p[0].toFixed(2)},${q.p[1].toFixed(2)})`);

