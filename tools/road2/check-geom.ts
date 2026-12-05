import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildScene } from '../../src/world/road3/scene';
import { polyArea } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

const s = buildScene(topo, [32784, -18919, 32819, -18885], { paint: false });
console.log('nodes', s.stats.nodes, 'segs', s.stats.segs, 'road', s.stats.road);

const report = (name: string, polys: V2[][]) => {
  let big = 0;
  const rows: string[] = [];
  for (const p of polys) {
    const xs = p.map((q) => q[0]);
    const zs = p.map((q) => q[1]);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...zs) - Math.min(...zs);
    const a = Math.abs(polyArea(p));
    if (w > 60 || h > 60 || a > 1500) {
      big++;
      if (rows.length < 3) rows.push(`  w=${w.toFixed(0)} h=${h.toFixed(0)} area=${a.toFixed(0)} pts=${p.length} :: ` + p.map((q) => `(${q[0].toFixed(0)},${q[1].toFixed(0)})`).join(' '));
    }
  }
  console.log(`${name}: ${polys.length} polys, 异常 ${big}`);
  for (const r of rows) console.log(r);
};
report('road', s.road);

