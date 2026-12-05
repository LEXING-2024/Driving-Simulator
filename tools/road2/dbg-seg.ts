import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildScene } from '../../src/world/road3/scene';
const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const s = buildScene(topo, [27005, -43432, 27155, -43288], { paint: false });
console.log('road polys', s.road.length);
for (const p of s.road) {
  const xs = p.map((q) => q[0]);
  const zs = p.map((q) => q[1]);
  console.log(`  pts=${p.length} bbox x[${Math.min(...xs).toFixed(0)},${Math.max(...xs).toFixed(0)}] z[${Math.min(...zs).toFixed(0)},${Math.max(...zs).toFixed(0)}] nan=${p.some((q) => !isFinite(q[0]) || !isFinite(q[1]))}`);
}

