// 诊断无解路段：按 b/u、长度、等级分组，找"几何上不可能"的到底是什么路。
import fs from 'node:fs';
import { roadSpec, robustGround, stationsOf } from './lib/alignment.mjs';

const meta = JSON.parse(fs.readFileSync('public/data/dem.json', 'utf8'));
const buf = fs.readFileSync('public/data/dem.bin');
const W = meta.width, H = meta.height, STEP = meta.step, SC = meta.scale ?? 1;
const dem = meta.encoding === 'int16' ? new Int16Array(buf.buffer, buf.byteOffset, W * H) : new Float32Array(buf.buffer, buf.byteOffset, W * H);
const minX = (meta.west - meta.origin.lon) * meta.metersPerLon;
const zNorth = -(meta.north - meta.origin.lat) * meta.metersPerLat;
function heightAt(x, z) {
  const fi = (x - minX) / STEP, fj = (z - zNorth) / STEP;
  const i = Math.min(W - 2, Math.max(0, Math.floor(fi))), j = Math.min(H - 2, Math.max(0, Math.floor(fj)));
  const tx = Math.max(0, Math.min(1, fi - i)), tz = Math.max(0, Math.min(1, fj - j));
  const row = j * W + i;
  const a = dem[row], b = dem[row + 1], c = dem[row + W], d = dem[row + W + 1];
  return ((a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz) * SC;
}
const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const by = { struct: 0, plain: 0, short: 0, mid: 0, long: 0, foot: 0, veh: 0 };
const worst = [];
for (const r of world.roads) {
  if (!r.x || r.x.length < 2) continue;
  const spec = roadSpec(r.c);
  const g = robustGround(r.x, Math.max(1, r.w / 2), heightAt);
  const s = stationsOf(r.x);
  const L = s[s.length - 1];
  if (L < 2) continue;
  const dy = Math.abs(g[g.length - 1] - g[0]);
  if (dy <= spec.maxGrade * L * 1.001) continue;
  if (r.b || r.u) by.struct++; else by.plain++;
  if (L < 20) by.short++; else if (L < 100) by.mid++; else by.long++;
  if (/footway|pedestrian|path|steps|cycleway/.test(r.c)) by.foot++; else by.veh++;
  worst.push({ n: r.n, c: r.c, b: r.b, u: r.u, L: +L.toFixed(0), dy: +dy.toFixed(1), g: +((dy / L) * 100).toFixed(0), w: r.w });
}
worst.sort((a, b) => b.g - a.g);
console.log(by);
console.log(worst.slice(0, 25));
console.log('veh worst');
console.log(worst.filter(w => !/footway|pedestrian|path|steps|cycleway/.test(w.c)).slice(0, 15));
