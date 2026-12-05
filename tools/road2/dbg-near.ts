import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea, dist } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const s = buildScene(topo, sites, [32708, -19020, 32870, -18880]);
const P: [number, number] = [32833.3, -18967.5];
let n = 0;
for (let i = 0; i < s.paint.length; i++) {
  const p = s.paint[i];
  let cx = 0, cz = 0;
  for (const q of p) { cx += q[0]; cz += q[1]; }
  cx /= p.length; cz /= p.length;
  if (dist([cx, cz], P) > 45) continue;
  n++;
  if (n <= 14) console.log(`#${i} n=${p.length} area=${polyArea(p).toFixed(2)} c=(${cx.toFixed(1)},${cz.toFixed(1)}) v0=(${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}) v1=(${p[1][0].toFixed(1)},${p[1][1].toFixed(1)})`);
}
console.log('near paint', n, 'total', s.paint.length);

