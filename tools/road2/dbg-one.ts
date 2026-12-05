import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { siteGeom, buildArms } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';
import { isSimple, polyArea, dist } from '../../src/world/road3/geom';

const [X, Z] = [Number(process.argv[2] ?? -2190), Number(process.argv[3] ?? -1718)];
const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
let best: any = null;
for (const s of sites) if (s.kind === 'junction') { const d = dist([s.cx, s.cz], [X, Z]); if (!best || d < best.d) best = { s, d }; }
const site = best.s;
console.log(`site#${site.i} d=${best.d.toFixed(1)} nodes=${site.nodes.join(',')} c=(${site.cx.toFixed(1)},${site.cz.toFixed(1)}) legs=${site.legs.length}`);
const g = siteGeom(topo, site);
for (const mr of g.legs) {
  const m = mr.mouth;
  console.log(`  k=${mr.ref.k} node=${mr.ref.node.i} ${mr.ref.leg.cls} w=${m.w.toFixed(1)} trim=${mr.trim.toFixed(1)} dir=(${m.dir[0].toFixed(2)},${m.dir[1].toFixed(2)}) paired=${mr.ref.leg.paired}`);
}
const arms = buildArms(g.legs);
console.log('arms', arms.length);
for (const a of arms) console.log(`  arm legs=${a.legs.length} w=${a.w.toFixed(1)} L=(${a.L[0].toFixed(1)},${a.L[1].toFixed(1)}) R=(${a.R[0].toFixed(1)},${a.R[1].toFixed(1)}) chord=${dist(a.L,a.R).toFixed(1)}`);
console.log('face', g.face?.length, 'area', g.face ? polyArea(g.face).toFixed(0) : 0, 'simple', g.face ? isSimple(g.face) : '-');

