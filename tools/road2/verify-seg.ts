// 验证：能否用 world.json 精确复原 build-topology-v2 的 seg 编号与几何
import fs from 'node:fs';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topo = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));

const VEH =
  /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway|(motorway|trunk|primary|secondary|tertiary)_link)$/;
const roads = world.roads;

const nodeRefs = new Map();
for (const r of roads) {
  if (!VEH.test(r.c)) continue;
  const ids = r.id || [];
  const xs = r.x || [];
  const n = Math.min(ids.length, xs.length);
  for (let k = 0; k < n; k++) {
    const id = ids[k];
    if (!Number.isFinite(id)) continue;
    let e = nodeRefs.get(id);
    if (!e) nodeRefs.set(id, (e = { ways: new Set(), x: xs[k][0], z: xs[k][1] }));
    e.ways.add(r.i);
  }
}
const isTopo = (id) => (nodeRefs.get(id)?.ways.size || 0) >= 2;

const segs = [];
for (const r of roads) {
  if (!VEH.test(r.c)) continue;
  const ids = r.id || [];
  const xs = r.x || [];
  const n = Math.min(ids.length, xs.length);
  if (n < 2) continue;
  const cuts = [];
  for (let k = 1; k < n - 1; k++) if (isTopo(ids[k])) cuts.push(k);
  const bounds = [0, ...cuts, n - 1];
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i];
    const b = bounds[i + 1];
    if (b <= a) continue;
    const pts = [];
    for (let k = a; k <= b; k++) pts.push([xs[k][0], xs[k][1]]);
    let L = 0;
    for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (L < 0.5) continue;
    segs.push({ id: segs.length, from: a === 0 ? ids[0] ?? null : ids[a], to: b === n - 1 ? ids[n - 1] ?? null : ids[b], pts, L });
  }
}

console.log('复原 segs =', segs.length, '（构建器 stats.segments 应为同值）');

// 校验：拓扑里每条腿的 (seg, end) 必须指向本节点
let ok = 0;
let bad = 0;
const badSamples = [];
for (const nd of topo.nodes) {
  for (const l of nd.legs) {
    const s = segs[l.seg];
    if (!s) {
      bad++;
      continue;
    }
    const hit = l.end === 0 ? s.from === nd.id : s.to === nd.id;
    if (hit) ok++;
    else {
      bad++;
      if (badSamples.length < 5) badSamples.push({ node: nd.id, kind: nd.kind, seg: l.seg, end: l.end, from: s.from, to: s.to });
    }
  }
}
console.log(`腿校验 ok=${ok} bad=${bad} 命中率=${((ok / (ok + bad)) * 100).toFixed(2)}%`);
if (badSamples.length) console.log(JSON.stringify(badSamples, null, 1));

// 端点坐标是否与节点坐标一致
let maxErr = 0;
for (const nd of topo.nodes) {
  for (const l of nd.legs) {
    const s = segs[l.seg];
    if (!s) continue;
    const p = l.end === 0 ? s.pts[0] : s.pts[s.pts.length - 1];
    const e = Math.hypot(p[0] - nd.x, p[1] - nd.z);
    if (e > maxErr) maxErr = e;
  }
}
console.log('端点坐标最大偏差 =', maxErr.toFixed(3), 'm');
