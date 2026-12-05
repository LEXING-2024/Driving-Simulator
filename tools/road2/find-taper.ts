import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { profilesOf, widthAt } from '../../src/world/road3/surface';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const profs = profilesOf(topo);
let n = 0;
const rows: string[] = [];
for (const [id, p] of profs) {
  if (p.ta <= 0 && p.tb <= 0) continue;
  n++;
  if (rows.length < 8) {
    const seg = topo.segs[id];
    rows.push(`seg#${id} len=${p.len.toFixed(0)} w=${p.w} wa=${p.wa} wb=${p.wb} ta=${p.ta.toFixed(0)} tb=${p.tb.toFixed(0)} at (${seg.pts[0][0].toFixed(0)},${seg.pts[0][1].toFixed(0)})→(${seg.pts[seg.pts.length-1][0].toFixed(0)},${seg.pts[seg.pts.length-1][1].toFixed(0)}) ${seg.cls} L${seg.lanes}`);
  }
}
console.log('taper segs', n, '/', profs.size);
for (const r of rows) console.log(r);
const first = [...profs.entries()].find(([, p]) => p.ta > 0 && p.w - p.wa >= 2);
if (first) {
  const seg = topo.segs[first[0]];
  const p = first[1];
  const mid = seg.pts[Math.floor(seg.pts.length / 2)];
  console.log(`\n建议取景: x=${mid[0].toFixed(1)} z=${mid[1].toFixed(1)} w=${(p.len / 2 + 20).toFixed(0)}`);
  console.log('宽度剖面', [0, 0.25, 0.5, 0.75, 1].map((t) => widthAt(p, p.len * t).toFixed(1)).join(' → '));
}

