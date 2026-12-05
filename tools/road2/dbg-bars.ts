import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const s = buildScene(topo, sites, [32708, -19020, 32870, -18880]);
let n = 0;
for (let i = 0; i < s.paint.length; i++) {
  const p = s.paint[i];
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const q of p) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
  const w = maxX - minX, h = maxZ - minZ;
  const mx = Math.max(w, h), mn = Math.min(w, h);
  if (mx > 5 && mx < 16 && mn > 0.8 && mn < 3.2) {
    n++;
    if (n <= 12) console.log(`#${i} n=${p.length} ${w.toFixed(2)}x${h.toFixed(2)} area=${polyArea(p).toFixed(2)} c=(${((minX+maxX)/2).toFixed(1)},${((minZ+maxZ)/2).toFixed(1)})`);
  }
}
console.log('bars', n);

