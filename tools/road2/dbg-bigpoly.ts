import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const s = buildScene(topo, sites, [6864, -11111, 6974, -10871]);
const rows = s.road.map((p, i) => {
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const q of p) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
  return { i, n: p.length, w: maxX - minX, h: maxZ - minZ, a: Math.abs(polyArea(p)), seg: (p as unknown as { seg?: number }).seg, x: minX, z: minZ };
}).sort((a, b) => b.w * b.h - a.w * a.h);
for (const r of rows.slice(0, 6)) console.log(`#${r.i} n=${r.n} ${r.w.toFixed(0)}x${r.h.toFixed(0)} area=${r.a.toFixed(0)} seg=${r.seg} at (${r.x.toFixed(0)},${r.z.toFixed(0)})`);
console.log('faces', s.faces.length, 'total', s.road.length);

const p = s.road[rows[0].i];
console.log('verts', p.map((q) => `(${q[0].toFixed(1)},${q[1].toFixed(1)})`).join(' '));
const sg = topo.segs[rows[0].seg!];
console.log('seg', sg.id, sg.cls, 'len', sg.len.toFixed(1), 'w', sg.w, 'pts', sg.pts.length);
console.log('segpts', sg.pts.map((q) => `(${q[0].toFixed(0)},${q[1].toFixed(0)})`).join(' '));

