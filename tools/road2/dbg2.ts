import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { profilesOf, widthAt } from '../../src/world/road3/surface';
const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const seg = topo.segs[168];
const p = profilesOf(topo).get(168)!;
console.log('len', seg.len, 'pts', seg.pts.length);
const k = Math.floor(seg.pts.length * 0.12);
for (let i = 0; i < 6; i++) {
  const q = seg.pts[Math.min(seg.pts.length - 1, k + i)];
  console.log(`  (${q[0].toFixed(1)},${q[1].toFixed(1)})`);
}
console.log('profile', JSON.stringify(p));
console.log('widths', [0, 20, 50, 100, 200, 400].map((d) => `${d}:${widthAt(p, d).toFixed(1)}`).join(' '));

