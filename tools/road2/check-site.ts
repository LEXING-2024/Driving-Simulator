import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { siteGeom } from '../../src/world/road3/build';
import { buildSites } from '../../src/world/road3/sites';
import { isSimple, pointInPoly, polyArea } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);

const hist: Record<number, number> = {};
for (const s of sites) hist[s.nodes.length] = (hist[s.nodes.length] ?? 0) + 1;
console.log(`sites=${sites.length}`, '成员数分布', hist);
const kinds: Record<string, number> = {};
for (const s of sites) kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
console.log('kind', kinds);

let jn = 0;
let legTotal = 0;
let miss = 0;
let nonSimple = 0;
let tiny = 0;
let areaSum = 0;
const samples: string[] = [];
let turns: Record<string, number> = {};
let uturn = 0;
let trimMax = 0;

for (const site of sites) {
  if (site.kind !== 'junction') continue;
  if (jn++ > 20000) break;
  const g = siteGeom(topo, site);
  if (!g.face) continue;
  areaSum += polyArea(g.face);
  if (polyArea(g.face) < 8) tiny++;
  if (!isSimple(g.face)) nonSimple++;
  for (const t of g.turns) turns[t.path.kind] = (turns[t.path.kind] ?? 0) + 1;
  uturn += g.turns.filter((t) => t.path.kind === 'uturn').length;

  for (const mr of g.legs) {
    legTotal++;
    trimMax = Math.max(trimMax, mr.trim);
    const m = mr.mouth;
    const n: V2 = [m.dir[1], -m.dir[0]];
    const hw = m.w / 2;
    const base: V2 = [m.node.x, m.node.z];
    const ins = 0.04;
    const corners: V2[] = [
      [base[0] + m.dir[0] * (m.trim - ins) + n[0] * hw, base[1] + m.dir[1] * (m.trim - ins) + n[1] * hw],
      [base[0] + m.dir[0] * (m.trim - ins) - n[0] * hw, base[1] + m.dir[1] * (m.trim - ins) - n[1] * hw],
      [base[0] + n[0] * hw, base[1] + n[1] * hw],
      [base[0] - n[0] * hw, base[1] - n[1] * hw],
    ];
    const out = corners.filter((c) => !pointInPoly(c, g.face!));
    if (out.length) {
      miss++;
      if (samples.length < 6) samples.push(`site#${site.i} nodes=${site.nodes.length} leg${mr.ref.k} 缺 ${out.length}/4 trim=${mr.trim.toFixed(1)} w=${m.w.toFixed(1)}`);
    }
  }
}
console.log(`路口 ${jn}，外腿 ${legTotal}，短桩缺角 ${miss}（${((1 - miss / legTotal) * 100).toFixed(2)}% 完整）`);
console.log(`面自交 ${nonSimple}，面积极小 ${tiny}，平均面积 ${(areaSum / Math.max(1, jn)).toFixed(0)}m²，最大 trim ${trimMax.toFixed(1)}m`);
console.log('turns', turns, 'uturn', uturn);
for (const s of samples) console.log('  ' + s);

