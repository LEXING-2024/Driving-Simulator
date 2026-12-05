import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildArms, siteGeom } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';
import { dist, polyArea, isSimple } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
for (const site of sites) {
  if (dist([site.cx, site.cz], [-2197, -1726]) > 45) continue;
  if (site.kind === 'pass' || site.kind === 'deadend') continue;
  const g = siteGeom(topo, site);
  const arms = buildArms(g.legs);
  console.log(`\nsite#${site.i} ${site.kind} c=(${site.cx.toFixed(1)},${site.cz.toFixed(1)}) legs=${site.legs.length} arms=${arms.length} face=${g.face?.length} area=${g.face ? polyArea(g.face).toFixed(0) : 0} simple=${g.face ? isSimple(g.face) : '-'}`);
  for (const mr of g.legs) {
    const b = (Math.atan2(mr.mouth.dir[0], -mr.mouth.dir[1]) * 180) / Math.PI;
    console.log(`   leg k=${mr.ref.k} node=${mr.ref.node.i} b=${b.toFixed(0)} w=${mr.mouth.w.toFixed(1)} trim=${mr.trim.toFixed(1)}`);
  }
  for (const a of arms) {
    const b = (Math.atan2(a.dir[0], -a.dir[1]) * 180) / Math.PI;
    console.log(`   ARM b=${b.toFixed(0)} n=${a.legs.length} L=(${a.L[0].toFixed(1)},${a.L[1].toFixed(1)}) R=(${a.R[0].toFixed(1)},${a.R[1].toFixed(1)}) chord=${dist(a.L,a.R).toFixed(1)}`);
  }
}

