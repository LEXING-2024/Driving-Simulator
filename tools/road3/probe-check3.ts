/** v3 纵断面自检（不比对 v1）：坡度 / 台阶 / 净空 / 相交高差。
 *  node tools/road2-run.mjs tools/road3/probe-check3.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildAll, kindOf } from '../../src/world/road3/profile3';

const ROOT = process.cwd();
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/dem.json'), 'utf8'));
const raw = fs.readFileSync(path.join(ROOT, 'public/data/dem.bin'));
const buf = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
const W = d.width, H = d.height;
const dLon = (d.east - d.west) / (W - 1), dLat = (d.north - d.south) / (H - 1);
const M_LON = d.metersPerLon, M_LAT = d.metersPerLat;

function hAt(x: number, z: number): number {
  const lon = x / M_LON + 112.5, lat = 23.05 - z / M_LAT;
  const fx = (lon - d.west) / dLon, fy = (d.north - lat) / dLat;
  const i = Math.max(0, Math.min(W - 2, Math.floor(fx)));
  const j = Math.max(0, Math.min(H - 2, Math.floor(fy)));
  const u = fx - i, v = fy - j, k = j * W + i;
  return (((buf[k] * (1 - u) + buf[k + 1] * u) * (1 - v) + (buf[k + W] * (1 - u) + buf[k + W + 1] * u) * v)) * d.scale;
}

const bake = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'public/data/road-bake.json.gz'))));
const toks = (bake.baseTokens as any[]).filter(t => t.p && t.p.length > 1);
const ALL = buildAll(toks as any, hAt);
console.log('stats', JSON.stringify(ALL.stats));

let gradeV = 0, gradeMax = 0, stepV = 0, stepMax = 0, clearV = 0, clearMin = 99, pairV = 0, pairMax = 0;
const CELL = 20;
const grid = new Map<string, { x: number; z: number; y: number; way: number }[]>();

for (const t of toks) {
  const p = t.p as number[][], y = ALL.elev.get(t)!, isBr = t.b === 1, lim = isBr ? 0.05 : 0.08;
  for (let i = 1; i < p.length; i++) {
    const ds = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (ds < 1e-3) continue;
    const g = Math.abs(y[i] - y[i - 1]) / ds;
    if (g > lim) { gradeV++; if (g > gradeMax) gradeMax = g; }
    if (ds <= 12 && Math.abs(y[i] - y[i - 1]) > 0.3) { stepV++; if (Math.abs(y[i] - y[i - 1]) > stepMax) stepMax = Math.abs(y[i] - y[i - 1]); }
  }
  if (isBr) for (let i = 0; i < p.length; i++) {
    const c = y[i] - hAt(p[i][0], p[i][1]);
    if (c < 5.0) { clearV++; if (c < clearMin) clearMin = c; }
  }
  if (kindOf(t) !== 'ground' && kindOf(t) !== 'ring') continue;
  for (let i = 0; i < p.length; i += 2) {
    const k = Math.floor(p[i][0] / CELL) + ',' + Math.floor(p[i][1] / CELL);
    let a = grid.get(k); if (!a) grid.set(k, (a = []));
    a.push({ x: p[i][0], z: p[i][1], y: y[i], way: t.i ?? t.id });
  }
}

for (const arr of grid.values()) for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
  const a = arr[i], b = arr[j];
  if (a.way === b.way) continue;
  if (Math.hypot(a.x - b.x, a.z - b.z) > 6) continue;
  const dh = Math.abs(a.y - b.y);
  if (dh > 0.15) { pairV++; if (dh > pairMax) pairMax = dh; }
}

console.log(`坡度超限      ${gradeV}   最大 ${(gradeMax * 100).toFixed(2)}%  (地面8% / 桥5%)`);
console.log(`10m内台阶>0.3 ${stepV}   最大 ${stepMax.toFixed(2)}m`);
console.log(`桥面净空<5m   ${clearV}   最小 ${clearMin === 99 ? '-' : clearMin.toFixed(2) + 'm'}`);
console.log(`相交高差>0.15 ${pairV}   最大 ${pairMax.toFixed(2)}m  (地面/环岛互交 6m 内)`);
