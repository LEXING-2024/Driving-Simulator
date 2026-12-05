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
let n = 0;
for (const p of s.paint) {
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const q of p) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minZ = Math.min(minZ, q[1]); maxZ = Math.max(maxZ, q[1]); }
  const diag = Math.hypot(maxX - minX, maxZ - minZ);
  const area = Math.abs(polyArea(p));
  if (diag > 30 && area < diag * 0.05) {
    n++;
    if (n <= 6) {
      const kind = (p as unknown as { kind?: string }).kind;
      const seg = (p as unknown as { seg?: number }).seg;
      console.log(`kind=${kind} seg=${seg} n=${p.length} diag=${diag.toFixed(1)} area=${area.toFixed(3)}`);
      console.log('  pts', p.map((q) => `(${q[0].toFixed(1)},${q[1].toFixed(1)})`).join(' '));
    }
  }
}
console.log('degenerate', n, 'of', s.paint.length);

