import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { siteGeom } from '../../src/world/road3/build';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea, polyLen } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const box: [number, number, number, number] = [32708, -19000, 32858, -18860];
const s = buildScene(topo, sites, box);
console.log('paint', s.paint.length, 'gore', s.gore.length, 'road', s.road.length);
let big = 0;
for (const p of s.paint) {
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const q of p) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
  const w = maxX - minX, h = maxZ - minZ;
  if (w > 4 && h > 4) {
    big++;
    if (big <= 10) console.log(`  paint poly n=${p.length} bbox=${w.toFixed(1)}x${h.toFixed(1)} area=${polyArea(p).toFixed(1)} at (${minX.toFixed(0)},${minZ.toFixed(0)})`);
  }
}
console.log('big paint polys', big);
for (const g of s.gore.slice(0, 5)) {
  console.log('gore area', polyArea(g).toFixed(1), 'pts', g.length, 'len', polyLen(g).toFixed(1));
}

