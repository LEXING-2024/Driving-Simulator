import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { sweep } from '../../src/world/road3/path';
import { polyArea } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

const nd = topo.nodes.find((n) => n.id === 6037727410237244);
if (!nd) throw new Error('node not found');
const g = nodeGeom(topo, nd);
console.log('node', nd.id, nd.kind, 'effDeg', nd.effDeg, 'role', nd.role);
console.log('trims', g.trims.map((t) => t.toFixed(2)).join(','));
console.log('legs', nd.legs.map((li) => {
  const l = topo.legs[li];
  return `w${l.w}/${l.lanes}L b${((l.bearing * 180) / Math.PI).toFixed(0)} ${l.oneway ? 'one' : 'bi'}${l.away ? 'AWAY' : ''}`;
}).join(' | '));
console.log('turns', g.turns.length, g.turns.map((t) => t.path.kind).join(','));
console.log('face pts', g.face?.length, 'area', g.face ? polyArea(g.face).toFixed(0) : 0);
if (g.face) {
  const rel = g.face.map((p) => `(${(p[0] - nd.x).toFixed(1)},${(p[1] - nd.z).toFixed(1)})`);
  console.log('face(local)');
  for (let i = 0; i < rel.length; i += 4) console.log('  ' + rel.slice(i, i + 4).join(' '));
}
// 每个扫掠面的外接半径
for (const t of g.turns) {
  const s = sweep(t.path);
  let r = 0;
  for (const p of s) r = Math.max(r, Math.hypot(p[0] - nd.x, p[1] - nd.z));
  console.log(`  sweep ${t.path.kind} maxR=${r.toFixed(1)} n=${s.length}`);
}

