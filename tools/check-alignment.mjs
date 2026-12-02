// Node 侧纵断面校验：直接读取真实 dem.bin + world.json，用与游戏相同的 alignment.ts 拟合，
// 统计各等级道路的纵坡、坡度突变、无解路段（两端高差超过限坡能爬的距离）。
import fs from 'node:fs';
import { fitAlignment, roadSpec, robustGround, stationsOf, curveRadius } from './lib/alignment.mjs';

const meta = JSON.parse(fs.readFileSync('public/data/dem.json', 'utf8'));
const buf = fs.readFileSync('public/data/dem.bin');
const W = meta.width, H = meta.height, STEP = meta.step, SC = meta.scale ?? 1;
const dem = meta.encoding === 'int16' ? new Int16Array(buf.buffer, buf.byteOffset, W * H) : new Float32Array(buf.buffer, buf.byteOffset, W * H);
const minX = (meta.west - meta.origin.lon) * meta.metersPerLon;
const zNorth = -(meta.north - meta.origin.lat) * meta.metersPerLat;

function heightAt(x, z) {
  const fi = (x - minX) / STEP;
  const fj = (z - zNorth) / STEP;
  const i = Math.min(W - 2, Math.max(0, Math.floor(fi)));
  const j = Math.min(H - 2, Math.max(0, Math.floor(fj)));
  const tx = Math.max(0, Math.min(1, fi - i));
  const tz = Math.max(0, Math.min(1, fj - j));
  const row = j * W + i;
  const a = dem[row], b = dem[row + 1], c = dem[row + W], d = dem[row + W + 1];
  return ((a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz) * SC;
}

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const buckets = new Map();
const t0 = Date.now();
let nan = 0, infeasible = 0, fitted = 0;
const worst = [];
const dg = [];
const overBy = { feasible: 0, infeasible: 0, short: 0, long: 0 };
const overDs = [];
const overLen = [];

for (const r of world.roads) {
  if (!r.x || r.x.length < 2) continue;
  const spec = roadSpec(r.c);
  const ground = robustGround(r.x, Math.max(1, r.w / 2), heightAt);
  const s = stationsOf(r.x);
  const L = s[s.length - 1];
  if (L < 2) continue;
  if (Math.abs(ground[ground.length - 1] - ground[0]) > spec.maxGrade * L * 1.001) infeasible++;
  const inf = Math.abs(ground[ground.length - 1] - ground[0]) > spec.maxGrade * L * 1.001;
  const y = fitAlignment(s, ground, spec);
  fitted++;
  let prev = null;
  for (let i = 0; i < y.length; i++) {
    if (!Number.isFinite(y[i])) { nan++; break; }
    if (i === 0) continue;
    const ds = Math.max(0.5, s[i] - s[i - 1]);
    const g = (y[i] - y[i - 1]) / ds;
    let a = buckets.get(r.c);
    if (!a) { a = []; buckets.set(r.c, a); }
    a.push(Math.abs(g));
    if (prev !== null && ds > 1) dg.push(Math.abs(g - prev) * 100);
    prev = g;
    if (Math.abs(g) > spec.maxGrade * 1.03 + 0.002) {
      if (inf) overBy.infeasible++; else overBy.feasible++;
      if (L < 40) overBy.short++; else overBy.long++;
      overDs.push(ds); overLen.push(L);
      worst.push({ n: r.n, c: r.c, g: +(Math.abs(g) * 100).toFixed(1), L: +L.toFixed(0), ds: +ds.toFixed(1), x: +r.x[i][0].toFixed(0), z: +r.x[i][1].toFixed(0) });
    }
  }
}

const st = a => {
  a.sort((x, y) => x - y);
  const q = p => +(a[Math.min(a.length - 1, Math.floor(a.length * p))] * 100).toFixed(2);
  return { n: a.length, p50: q(.5), p90: q(.9), p99: q(.99), max: q(1) };
};
const out = {};
for (const k of [...buckets.keys()].sort()) out[k] = st(buckets.get(k));
dg.sort((a, b) => a - b);
const dqq = p => +(dg[Math.floor(dg.length * p)] || 0).toFixed(2);
worst.sort((a, b) => b.g - a.g);
console.log(JSON.stringify({
  roads: fitted, ms: Date.now() - t0, nan, infeasible,
  gradeChangePer10m: { p50: dqq(.5), p90: dqq(.9), p99: dqq(.99), max: dqq(1) },
  overLimitSegments: worst.length,
  overBy,
  overDs: (() => { overDs.sort((a, b) => a - b); const q = p => +(overDs[Math.floor(overDs.length * p)] || 0).toFixed(1); return { n: overDs.length, p50: q(.5), p90: q(.9), max: q(1) }; })(),
  overLen: (() => { overLen.sort((a, b) => a - b); const q = p => +(overLen[Math.floor(overLen.length * p)] || 0).toFixed(0); return { p10: q(.1), p50: q(.5), p90: q(.9), max: q(1) }; })(),
  grades: out,
  worst: worst.slice(0, 12),
}, null, 1));
