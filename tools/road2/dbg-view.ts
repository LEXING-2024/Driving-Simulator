import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { siteGeom } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';
import { isSimple, polyArea, pointInPoly } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const CX = 32778.8, CZ = -18951.1, R = 90;
for (const site of sites) {
  if (Math.hypot(site.cx - CX, site.cz - CZ) > R) continue;
  if (site.kind !== 'junction') continue;
  const g = siteGeom(topo, site);
  console.log(`\nsite#${site.i} kind=${site.kind} nodes=${site.nodes.length} c=(${site.cx.toFixed(1)},${site.cz.toFixed(1)}) face=${g.face?.length ?? 0} area=${g.face ? polyArea(g.face).toFixed(0) : 0} simple=${g.face ? isSimple(g.face) : '-'} gore=${g.gore.length} isl=${g.islands.length}`);
  const order = g.legs
    .map((mr, k) => ({ mr, b: Math.atan2(mr.mouth.dir[0], -mr.mouth.dir[1]) }))
    .sort((a, b) => a.b - b.b);
  for (const o of order) {
    const m = o.mr.mouth;
    console.log(`  b=${((o.b * 180) / Math.PI).toFixed(0).padStart(4)}° w=${m.w.toFixed(1)} trim=${o.mr.trim.toFixed(1)} L=(${m.L[0].toFixed(1)},${m.L[1].toFixed(1)}) R=(${m.R[0].toFixed(1)},${m.R[1].toFixed(1)})`);
  }
}

