import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { polyArea, dist } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

const nd = topo.nodes.find((n) => n.kind === 'cross' && n.effDeg === 4 && n.legs.every((li) => topo.legs[li].w >= 14));
if (!nd) throw new Error('no node');
const g = nodeGeom(topo, nd);
console.log('node', nd.i, nd.x.toFixed(1), nd.z.toFixed(1), 'trims', g.trims.map((t) => t.toFixed(1)).join(','));
console.log('face pts', g.face?.length, 'area', g.face ? polyArea(g.face).toFixed(0) : 0);
for (let k = 0; k < g.mouths.length; k++) {
  const m = g.mouths[k];
  console.log(` leg${k} w=${m.w.toFixed(1)} trim=${m.trim.toFixed(1)} L=(${m.L[0].toFixed(1)},${m.L[1].toFixed(1)}) R=(${m.R[0].toFixed(1)},${m.R[1].toFixed(1)}) chord=${dist(m.L, m.R).toFixed(1)}`);
}
// 断面弦中点是否在面内
console.log('face', g.face?.slice(0, 24).map((p) => `(${p[0].toFixed(1)},${p[1].toFixed(1)})`).join(' '));

