import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const s = buildScene(topo, sites, [20620, -30440, 20710, -30290]);
const seen = new Set<number>();
for (const p of s.paint) {
  const seg = (p as unknown as { seg?: number }).seg;
  if (seg === undefined) continue;
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const q of p) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
  const diag = Math.hypot(maxX - minX, maxZ - minZ);
  if (diag > 90 && !seen.has(seg)) {
    seen.add(seg);
    const sg = topo.segs[seg];
    console.log(`poly n=${p.length} diag=${diag.toFixed(0)} from seg ${seg} ${sg.cls} w=${sg.w} lanes=${sg.lanes} len=${sg.len.toFixed(0)} pts=${sg.pts.length} oneway=${sg.oneway} name=${sg.name}`);
    console.log('   poly0', p[0].map((v) => v.toFixed(1)).join(','), 'polyLast', p[p.length - 1].map((v) => v.toFixed(1)).join(','));
    console.log('   segpts', sg.pts.map((q) => `(${q[0].toFixed(0)},${q[1].toFixed(0)})`).join(' '));
    if (seen.size > 5) break;
  }
}

