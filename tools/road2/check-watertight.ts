import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { mouthOf, ribbonChunks } from '../../src/world/road3/surface';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

const EQ = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const has = (poly: number[][], p: number[]) => poly.some((q) => EQ(q[0], p[0]) && EQ(q[1], p[1]));

let nodes = 0;
let mouths = 0;
let missFace = 0;
let missRibbon = 0;
const samples: string[] = [];

let checked = 0;
for (const nd of topo.nodes) {
  if (nd.role === 'deadend' || nd.role === 'grade') continue;
  if (checked++ > 4000) break;
  const g = nodeGeom(topo, nd);
  if (!g.face) continue;
  nodes++;
  for (let k = 0; k < nd.legs.length; k++) {
    const leg = topo.legs[nd.legs[k]];
    const m = g.mouths[k];
    mouths++;
    const okFace = has(g.face, m.L) && has(g.face, m.R);
    if (!okFace) {
      missFace++;
      if (samples.length < 5) samples.push(`face miss node#${nd.i} leg${k} (${nd.kind})`);
    }
    // 该腿所在 seg 的 ribbon 首/末块必须含这两个点
    const l0 = topo.legs.find((l) => l.seg === leg.seg && l.end === 0);
    const l1 = topo.legs.find((l) => l.seg === leg.seg && l.end === 1);
    if (!l0 || !l1) continue;
    const mA = mouthOf(topo, l0, l0.i === leg.i ? m.trim : 0.8);
    const mB = mouthOf(topo, l1, l1.i === leg.i ? m.trim : 0.8);
    const chunks = ribbonChunks(topo, topo.segs[leg.seg], mA, mB, mA.trim, mB.trim, 150);
    if (!chunks.length) continue;
    const band = leg.end === 0 ? chunks[0] : chunks[chunks.length - 1];
    const okRib = has(band, m.L) && has(band, m.R);
    if (!okRib) {
      missRibbon++;
      if (samples.length < 5) samples.push(`ribbon miss node#${nd.i} leg${k} (${nd.kind} ${topo.segs[leg.seg].cls})`);
    }
  }
}
console.log(`检查节点 ${nodes}，断面弦 ${mouths}`);
console.log(`路口面缺弦端点 ${missFace}（${((1 - missFace / mouths) * 100).toFixed(2)}% 命中）`);
console.log(`ribbon 缺弦端点 ${missRibbon}（${((1 - missRibbon / mouths) * 100).toFixed(2)}% 命中）`);
for (const s of samples) console.log('  ' + s);

