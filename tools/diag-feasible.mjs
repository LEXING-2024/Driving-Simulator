// 列出"几何可行、但拟合后仍超限"的段落，定位 clamp 未收敛的原因。
import fs from 'node:fs';
import { fitAlignment, roadSpec, robustGround, stationsOf } from './lib/alignment.mjs';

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
const rows = [];
for (const r of world.roads) {
  if (!r.x || r.x.length < 2) continue;
  const spec = roadSpec(r.c);
  const g = robustGround(r.x, Math.max(1, r.w / 2), heightAt);
  const s = stationsOf(r.x);
  const L = s[s.length - 1];
  if (L < 2) continue;
  const inf = Math.abs(g[g.length - 1] - g[0]) > spec.maxGrade * L * 1.001;
  if (inf) continue;
  const y = fitAlignment(s, g, spec);
  let worst = 0, wi = 0, wds = 0;
  for (let i = 1; i < y.length; i++) {
    const ds = Math.max(0.5, s[i] - s[i - 1]);
    const gr = Math.abs((y[i] - y[i - 1]) / ds);
    if (gr > worst) { worst = gr; wi = i; wds = ds; }
  }
  if (worst > spec.maxGrade * 1.03 + 0.002) {
    rows.push({ c: r.c, n: r.n, L: +L.toFixed(0), npts: r.x.length, worst: +(worst * 100).toFixed(1), lim: +(spec.maxGrade * 100).toFixed(1), ds: +wds.toFixed(1), at: +s[wi].toFixed(0), i: wi });
  }
}
rows.sort((a, b) => b.worst / b.lim - a.worst / a.lim);
console.log('count', rows.length);
console.log(rows.slice(0, 30));
