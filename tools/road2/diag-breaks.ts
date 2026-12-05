import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

const CLASS_MIN: Record<string, number> = {
  motorway: 10, trunk: 10, primary: 9, secondary: 8, tertiary: 7,
  residential: 5.5, living_street: 5, unclassified: 5.5, service: 4.5,
  busway: 7, motorway_link: 6, trunk_link: 6, primary_link: 5,
  secondary_link: 5, tertiary_link: 4.5,
};

function trimOf(nd: any, k: number): number {
  if (nd.role === 'deadend') return 0;
  if (nd.role !== 'junction') return 0.8;
  const leg = topo.legs[nd.legs[k]];
  let otherMax = leg.w;
  for (let i = 0; i < nd.legs.length; i++) {
    if (i === k) continue;
    const o = topo.legs[nd.legs[i]];
    if (nd.gradeLegs.includes(i) !== nd.gradeLegs.includes(k)) continue;
    otherMax = Math.max(otherMax, o.w);
  }
  const lo = Math.max(CLASS_MIN[leg.cls] ?? 5.5, leg.w / 2 + 1.2);
  const want = Math.max(lo, otherMax / 2 + 2);
  const segLen = topo.segs[leg.seg]?.len ?? 1e6;
  return Math.max(2, Math.min(16, want, segLen * 0.45));
}

// 每条腿的 trim
const trimOfLeg = new Map<number, number>();
for (const nd of topo.nodes) {
  nd.legs.forEach((li, k) => trimOfLeg.set(li, trimOf(nd, k)));
}

// 1) 细腰：两端 trim 吃掉后剩下的带子太短
let segs = 0, waist = 0, zero = 0;
const waistSamples: string[] = [];
for (const seg of topo.segs) {
  const l0 = topo.legs.find((l) => l.seg === seg.id && l.end === 0);
  const l1 = topo.legs.find((l) => l.seg === seg.id && l.end === 1);
  if (!l0 || !l1) continue;
  segs++;
  const rest = seg.len - (trimOfLeg.get(l0.i) ?? 0.8) - (trimOfLeg.get(l1.i) ?? 0.8);
  if (rest <= 0.3) {
    zero++;
    if (waistSamples.length < 5) waistSamples.push(`seg#${seg.id} len=${seg.len.toFixed(1)} rest=${rest.toFixed(2)} ${seg.cls}`);
  } else if (rest < 2) {
    waist++;
    if (waistSamples.length < 5) waistSamples.push(`seg#${seg.id} len=${seg.len.toFixed(1)} rest=${rest.toFixed(2)} ${seg.cls}`);
  }
}
console.log(`路段 ${segs}`);
console.log(`  剩余带长 < 2m（细腰/黑缝）: ${waist}`);
console.log(`  剩余带长 ≤ 0（整段不画）: ${zero}`);
for (const s of waistSamples) console.log('   ' + s);

// 2) 相邻路口节点对：一个物理路口被拆成几个 OSM 节点
const cell = 30;
const grid = new Map<string, number[]>();
topo.nodes.forEach((nd, i) => {
  if (nd.role !== 'junction') return;
  const key = `${Math.floor(nd.x / cell)}_${Math.floor(nd.z / cell)}`;
  const arr = grid.get(key);
  if (arr) arr.push(i);
  else grid.set(key, [i]);
});
let pairs = 0;
for (const [, arr] of grid) {
  for (let a = 0; a < arr.length; a++) {
    for (let b = a + 1; b < arr.length; b++) {
      const A = topo.nodes[arr[a]];
      const B = topo.nodes[arr[b]];
      if (Math.hypot(A.x - B.x, A.z - B.z) < 25) pairs++;
    }
  }
}
console.log(`路口节点两两距离 <25m 的对数: ${pairs}（这些就是一个物理路口被拆成的多个节点）`);

// 3) 腿丢几何
let miss = 0;
for (const l of topo.legs) if (!topo.segs[l.seg]) miss++;
console.log(`腿找不到几何: ${miss} / ${topo.legs.length}`);

