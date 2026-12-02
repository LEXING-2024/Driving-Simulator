// 找到拟合后仍超限的长 path，打印超限点前后 20 个采样。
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
for (const r of world.roads) {
  if (r.c !== 'path' || !r.x || r.x.length < 100) continue;
  const s = stationsOf(r.x);
  const L = s[s.length - 1];
  if (L < 4000) continue;
  const spec = roadSpec(r.c);
  const g = robustGround(r.x, Math.max(1, r.w / 2), heightAt);
  if (Math.abs(g[g.length - 1] - g[0]) > spec.maxGrade * L * 1.001) continue;
  const y = fitAlignment(s, g, spec);
  let worst = 0, wi = 0;
  for (let i = 1; i < y.length; i++) {
    const ds = Math.max(0.5, s[i] - s[i - 1]);
    const gr = Math.abs((y[i] - y[i - 1]) / ds);
    if (gr > worst) { worst = gr; wi = i; }
  }
  if (worst <= spec.maxGrade * 1.2) continue;
  console.log({ L: +L.toFixed(0), n: y.length, worst: +(worst * 100).toFixed(1), wi, at: +s[wi].toFixed(0) });
  const rows = [];
  for (let i = Math.max(1, wi - 10); i < Math.min(y.length, wi + 10); i++) {
    const ds = Math.max(0.5, s[i] - s[i - 1]);
    rows.push({ i, ds: +ds.toFixed(1), g: +g[i].toFixed(2), y: +y[i].toFixed(2), gr: +(((y[i] - y[i - 1]) / ds) * 100).toFixed(2), grG: +(((g[i] - g[i - 1]) / ds) * 100).toFixed(2) });
  }
  console.table(rows);
  break;
}
