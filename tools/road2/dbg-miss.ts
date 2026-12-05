import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { siteGeom } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';
import { pointInPoly } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);

let single = 0, singleMiss = 0;
const idx: Record<string, number> = { inner0: 0, inner1: 0, mouth0: 0, mouth1: 0 };
let shown = 0;
for (const site of sites) {
  if (site.kind !== 'junction') continue;
  const g = siteGeom(topo, site);
  if (!g.face) continue;
  const isSingle = site.nodes.length === 1;
  if (isSingle) single++;
  let miss = false;
  for (const mr of g.legs) {
    const m = mr.mouth;
    const n: V2 = [m.dir[1], -m.dir[0]];
    const hw = m.w / 2;
    const base: V2 = [m.node.x, m.node.z];
    const ins = 0.04;
    const cs: [keyof typeof idx, V2][] = [
      ['mouth0', [base[0] + m.dir[0] * (m.trim - ins) + n[0] * hw, base[1] + m.dir[1] * (m.trim - ins) + n[1] * hw]],
      ['mouth1', [base[0] + m.dir[0] * (m.trim - ins) - n[0] * hw, base[1] + m.dir[1] * (m.trim - ins) - n[1] * hw]],
      ['inner0', [base[0] + n[0] * hw, base[1] + n[1] * hw]],
      ['inner1', [base[0] - n[0] * hw, base[1] - n[1] * hw]],
    ];
    for (const [k, c] of cs) if (!pointInPoly(c, g.face)) { idx[k]++; miss = true; }
  }
  if (miss && isSingle) singleMiss++;
  if (miss && isSingle && shown++ < 4) {
    console.log(`site#${site.i} single kind=${site.kind} cx=${site.cx.toFixed(0)} cz=${site.cz.toFixed(0)} legs=${g.legs.length} trims=${g.legs.map((x) => x.trim.toFixed(1)).join(',')} ws=${g.legs.map((x) => x.mouth.w.toFixed(1)).join(',')}`);
    console.log('   face', g.face.slice(0, 12).map((p) => `(${p[0].toFixed(0)},${p[1].toFixed(0)})`).join(' '));
  }
}
console.log('single-node junctions', single, 'with miss', singleMiss);
console.log('corner index', idx);

