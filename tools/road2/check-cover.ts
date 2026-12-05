import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { pointInPoly } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

// 每条腿的"短桩矩形"（长 trim、宽 w）必须完整落在路口面内，
// 否则路口面在断面弦那一侧就缺角 —— 这正是肉眼看到的"没连上"。
let nodes = 0, legs = 0, miss = 0;
const samples: string[] = [];
for (const nd of topo.nodes) {
  if (nd.role !== 'junction') continue;
  if (nodes++ > 3000) break;
  const g = nodeGeom(topo, nd);
  if (!g.face) continue;
  for (let k = 0; k < nd.legs.length; k++) {
    const m = g.mouths[k];
    legs++;
    const n: V2 = [-m.dir[1], m.dir[0]]; // left(dir) = (dz, -dx)
    const hw = m.w / 2;
    const base: V2 = [nd.x, nd.z];
    const corners: V2[] = [
      [base[0] + m.dir[0] * m.trim + n[0] * hw, base[1] + m.dir[1] * m.trim + n[1] * hw],
      [base[0] + m.dir[0] * m.trim - n[0] * hw, base[1] + m.dir[1] * m.trim - n[1] * hw],
      [base[0] + n[0] * hw, base[1] + n[1] * hw],
      [base[0] - n[0] * hw, base[1] - n[1] * hw],
    ];
    const out = corners.filter((c) => !pointInPoly(c, g.face!));
    if (out.length) {
      miss++;
      if (samples.length < 8) samples.push(`node#${nd.i} ${nd.kind} leg${k} 外侧角点缺 ${out.length}/4`);
    }
  }
}
console.log(`检查路口 ${nodes}，短桩 ${legs}，缺角 ${miss}（${((1 - miss / legs) * 100).toFixed(2)}% 完整）`);
for (const s of samples) console.log('  ' + s);

