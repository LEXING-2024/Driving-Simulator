import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { profilesOf, widthAt, mouthOf, ribbonChunks } from '../../src/world/road3/surface';
import { computeTrims } from '../../src/world/road3/build';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const trims = computeTrims(topo, sites);
const seg = topo.segs[13404];
console.log('seg', seg.id, seg.cls, 'w', seg.w, 'lanes', seg.lanes, 'len', seg.len.toFixed(1), 'pts', seg.pts.length, seg.name);
const prof = profilesOf(topo).get(seg.id)!;
console.log('profile', prof);
const l0 = topo.legs.find((l) => l.seg === seg.id && l.end === 0);
const l1 = topo.legs.find((l) => l.seg === seg.id && l.end === 1);
console.log('legs', !!l0, !!l1, l0 && trims.get(l0.i), l1 && trims.get(l1.i));
if (l0 && l1) {
  const mA = mouthOf(topo, l0, trims.get(l0.i)!);
  const mB = mouthOf(topo, l1, trims.get(l1.i)!);
  console.log('mA', mA.trim.toFixed(1), mA.w.toFixed(2), 'mB', mB.trim.toFixed(1), mB.w.toFixed(2));
  const ch = ribbonChunks(topo, seg, mA, mB, mA.trim, mB.trim, 150);
  for (const p of ch) console.log('chunk n', p.length, p.map((q) => `(${q[0].toFixed(1)},${q[1].toFixed(1)})`).join(' '));
}

