/** 纵断面对拍（按类型分组）：buildProfile vs road-bake 最终 elev。
 *  node tools/road2-run.mjs tools/road3/probe-profile3.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildAll, kindOf, type Kind3 } from '../../src/world/road3/profile3';

const ROOT = process.cwd();
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/dem.json'), 'utf8'));
const raw = fs.readFileSync(path.join(ROOT, 'public/data/dem.bin'));
const buf = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
const W = d.width, H = d.height;
const dLon = (d.east - d.west) / (W - 1);
const dLat = (d.north - d.south) / (H - 1);
const M_LON = d.metersPerLon, M_LAT = d.metersPerLat;

function hAt(x: number, z: number): number {
  const lon = x / M_LON + 112.5;
  const lat = 23.05 - z / M_LAT;
  const fx = (lon - d.west) / dLon;
  const fy = (d.north - lat) / dLat;
  const i = Math.max(0, Math.min(W - 2, Math.floor(fx)));
  const j = Math.max(0, Math.min(H - 2, Math.floor(fy)));
  const u = fx - i, v = fy - j;
  const k = j * W + i;
  const a = buf[k], b = buf[k + 1], c = buf[k + W], e = buf[k + W + 1];
  return ((a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + e * u) * v) * d.scale;
}

const bake = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'public/data/road-bake.json.gz'))));
const toks = bake.baseTokens as any[];

const names: Record<Kind3, string> = { ground: '地面', fill: '填挖', elevated: '高架', tunnel: '隧道', ring: '环岛' };
const errs = new Map<Kind3, number[]>();
for (const k of Object.keys(names) as Kind3[]) errs.set(k, []);

const ALL = buildAll(toks as any, hAt);
console.log('corridor', ALL.stats.corridor, 'spikes', ALL.stats.spikes);
for (const t of toks) {
  const p = t.p as number[][];
  const e = t.elev as number[];
  if (!p || p.length < 2 || !e || e.length !== p.length) continue;
  const k = kindOf(t);
  const mine = ALL.elev.get(t)!;
  const arr = errs.get(k)!;
  for (let i = 0; i < p.length; i++) arr.push(Math.abs(mine[i] - e[i]));
}

const line = (k: Kind3) => {
  const a = errs.get(k)!;
  if (!a.length) return `${names[k]}  —`;
  a.sort((x, y) => x - y);
  const q = (f: number) => a[Math.min(a.length - 1, Math.floor(f * a.length))];
  const mean = a.reduce((s, v) => s + v, 0) / a.length;
  const pct = (m: number) => ((a.filter((v) => v <= m).length / a.length) * 100).toFixed(1) + '%';
  return `${names[k]}  n=${a.length}  mean ${mean.toFixed(2)}  p50 ${q(0.5).toFixed(2)}  p90 ${q(0.9).toFixed(2)}  p95 ${q(0.95).toFixed(2)}  ≤0.15 ${pct(0.15)}`;
};
console.log(`tokens ${toks.length}`);
for (const k of Object.keys(names) as Kind3[]) console.log(line(k));

