import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { siteGeom } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';
import { pointInPoly, polyArea, isSimple } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const site = sites[0];
const g = siteGeom(topo, site)!;
const f = g.face!;
console.log('area', polyArea(f).toFixed(1), 'simple', isSimple(f), 'n', f.length);
const base = [site.cx, site.cz];
const probes: [string, [number, number]][] = [
  ['center', [base[0], base[1]]],
  ['center+2', [base[0] + 2, base[1]]],
  ['center-2', [base[0] - 2, base[1]]],
  ['north', [base[0], base[1] - 8]],
  ['south', [base[0], base[1] + 8]],
];
for (const [k, p] of probes) console.log(k, pointInPoly(p, f));
// 逐条腿：弦中点向内的点
for (const mr of g.legs) {
  const p: [number, number] = [mr.mouth.node.x + mr.mouth.dir[0] * (mr.trim - 1), mr.mouth.node.z + mr.mouth.dir[1] * (mr.trim - 1)];
  console.log('leg', mr.ref.k, 'inward mouth', pointInPoly(p, f), p.map((v) => v.toFixed(1)).join(','));
}

// 复刻 check-site 的角点
for (const mr of g.legs) {
  const m = mr.mouth;
  const n: [number, number] = [m.dir[1], -m.dir[0]];
  const hw = m.w / 2;
  const base: [number, number] = [m.node.x, m.node.z];
  const cs: [number, number][] = [
    [base[0] + m.dir[0] * m.trim + n[0] * hw, base[1] + m.dir[1] * m.trim + n[1] * hw],
    [base[0] + m.dir[0] * m.trim - n[0] * hw, base[1] + m.dir[1] * m.trim - n[1] * hw],
    [base[0] + n[0] * hw, base[1] + n[1] * hw],
    [base[0] - n[0] * hw, base[1] - n[1] * hw],
  ];
  console.log('leg', mr.ref.k, cs.map((c) => `${pointInPoly(c, f) ? 'in' : 'OUT'}(${c[0].toFixed(1)},${c[1].toFixed(1)})`).join(' '));
}

