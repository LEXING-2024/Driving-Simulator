import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { computeTrims, siteGeom } from '../../src/world/road3/build';
import { buildScene } from '../../src/world/road3/scene';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
let t = performance.now();
const topo = buildTopo(world, topoJson);
console.log('topo', (performance.now() - t).toFixed(0));
t = performance.now();
const sites = buildSites(topo);
console.log('sites', (performance.now() - t).toFixed(0), sites.length);
t = performance.now();
const trims = computeTrims(topo, sites);
console.log('trims', (performance.now() - t).toFixed(0), trims.size);
t = performance.now();
let n = 0;
for (const s of sites) { if (s.kind === 'junction') { siteGeom(topo, s, trims); n++; } }
console.log('geom all junctions', (performance.now() - t).toFixed(0), n);
t = performance.now();
const sc = buildScene(topo, sites, [-2230, -1760, -2170, -1690]);
console.log('scene', (performance.now() - t).toFixed(0), sc.stats);

