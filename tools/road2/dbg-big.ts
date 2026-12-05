import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const s = buildScene(topo, sites, [6864, -11111, 6974, -10871], { paint: false });
const rows: string[] = [];
for (const p of s.road) {
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const q of p) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
  const w = maxX - minX, h = maxZ - minZ;
  if (w * h > 2500) {
    const seg = (p as unknown as { seg?: number }).seg;
    rows.push(`n=${p.length} bbox=${w.toFixed(0)}x${h.toFixed(0)} area=${polyArea(p).toFixed(0)} seg=${seg ?? 'FACE'} at (${minX.toFixed(0)},${minZ.toFixed(0)})`);
  }
}
console.log('big road polys', rows.length);
for (const r of rows.slice(0, 12)) console.log(' ', r);

