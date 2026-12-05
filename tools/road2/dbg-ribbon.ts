import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { mouthOf, profilesOf, widthAt } from '../../src/world/road3/surface';
import { trimPolyline, dist, offsetSide, ccw, left, mul, add } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const seg = topo.segs[13404];
const l0 = topo.legs.find((l) => l.seg === 13404 && l.end === 0)!;
const l1 = topo.legs.find((l) => l.seg === 13404 && l.end === 1)!;
const mA = mouthOf(topo, l0, 16);
const mB = mouthOf(topo, l1, 16);
console.log('mA', mA.trim, mA.w, 'mB', mB.trim, mB.w, 'segLen', seg.len.toFixed(1));
const raw = trimPolyline(seg.pts, mA.trim, mB.trim);
console.log('raw', raw.length, raw.map((p) => `(${p[0].toFixed(0)},${p[1].toFixed(0)})`).join(' '));

// 复刻 resampleWithWidth
const pts: V2[] = [raw[0]];
const ss: number[] = [0];
let acc = 0;
let next = 2.0;
for (let i = 1; i < raw.length; i++) {
  const a = raw[i - 1];
  const b = raw[i];
  const d = dist(a, b);
  if (d < 1e-9) continue;
  while (next <= acc + d) {
    const t = (next - acc) / d;
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    ss.push(next);
    next += 2.0;
  }
  acc += d;
  pts.push(b);
  ss.push(acc);
}
console.log('resampled', pts.length, 'last s', ss[ss.length - 1].toFixed(1));
const prof = profilesOf(topo).get(seg.id)!;
const hw = ss.map((v) => widthAt(prof, Math.min(seg.len, 16 + v)) / 2);
console.log('hw min/max', Math.min(...hw).toFixed(2), Math.max(...hw).toFixed(2));
const l = offsetSide(pts, hw, 1);
const r = offsetSide(pts, hw, -1);
console.log('l0', l[0].map((v) => v.toFixed(1)), 'r0', r[0].map((v) => v.toFixed(1)));
console.log('l1', l[1].map((v) => v.toFixed(1)), 'r1', r[1].map((v) => v.toFixed(1)));
console.log('lMid', l[5].map((v) => v.toFixed(1)), 'rMid', r[5].map((v) => v.toFixed(1)));

