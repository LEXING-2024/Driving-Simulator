import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { siteGeom } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const site = sites[0];
const g = siteGeom(topo, site);
console.log('site', site.i, site.cx.toFixed(1), site.cz.toFixed(1), 'legs', site.legs.length, 'face', g.face?.length);
console.log('legs:');
for (const mr of g.legs) console.log(`  k=${mr.ref.k} dir=(${mr.ref.leg.dir[0].toFixed(2)},${mr.ref.leg.dir[1].toFixed(2)}) trim=${mr.trim.toFixed(1)} w=${mr.mouth.w.toFixed(1)} L=(${mr.mouth.L[0].toFixed(1)},${mr.mouth.L[1].toFixed(1)}) R=(${mr.mouth.R[0].toFixed(1)},${mr.mouth.R[1].toFixed(1)})`);
console.log('face:', g.face?.map((p) => `(${p[0].toFixed(1)},${p[1].toFixed(1)})`).join(' '));

