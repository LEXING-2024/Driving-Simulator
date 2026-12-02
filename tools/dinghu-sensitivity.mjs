// 鼎湖山主峰高度敏感性：官方 1000.3 m vs DEM 965.6 m，检查各地点可见性是否翻转。
// 用法：node tools/dinghu-sensitivity.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const dir = path.join(ROOT, 'outputs/dinghu-viewshed');
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/dem.json'), 'utf8'));
const stats = JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8'));
const dbuf = fs.readFileSync(path.join(ROOT, 'public/data/dem.bin'));
const dem = new Int16Array(dbuf.buffer, dbuf.byteOffset, dbuf.byteLength / 2);
const W = meta.width, H = meta.height, STEP = meta.step;
const MLON = meta.metersPerLon, MLAT = meta.metersPerLat;
const height = new Float32Array(W * H);
for (let k = 0; k < dem.length; k++) height[k] = dem[k] * meta.scale;
const peak = stats.peak;
const X_WEST = (meta.west - meta.origin.lon) * MLON;
const Z_NORTH = -(meta.north - meta.origin.lat) * MLAT;
const xOfI = (i) => X_WEST + i * STEP;
const zOfJ = (j) => Z_NORTH + j * STEP;
const lonOf = (i) => meta.west + (i * STEP) / MLON;
const latOf = (j) => meta.north - (j * STEP) / MLAT;
const iOfLon = (lon) => ((lon - meta.west) * MLON) / STEP;
const jOfLat = (lat) => ((meta.north - lat) * MLAT) / STEP;

const places = [
  ['鼎湖城区(坑口)', 112.5653, 23.1558], ['鼎湖山景区', 112.5360, 23.1640],
  ['沙浦镇', 112.6815, 23.1607], ['永安镇', 112.6798, 23.1892],
  ['大沙镇', 112.7550, 23.2500], ['莲花镇', 112.6900, 23.2600],
  ['四会市', 112.7343, 23.3270], ['端州区', 112.4723, 23.0527],
  ['高要城区', 112.4609, 23.0277], ['羚羊峡', 112.5500, 23.1000],
  ['金渡镇', 112.5625, 23.0508], ['白土镇', 112.5939, 22.9895],
  ['蚬岗镇', 112.6804, 23.0414], ['莲塘镇', 112.4903, 22.9940],
  ['新桥镇', 112.4078, 22.9428], ['金利镇', 112.7800, 23.0600],
  ['三水区', 112.8500, 23.1500],
];

const EYE = 1.7, R_EFF = 6371000 / 0.87, RMAX = 68000, NAZ = 7200, DR = 10, DBIN = 20;
const NBIN = Math.floor(RMAX / DBIN) + 2;
const bilinear = (fx, fy) => {
  const i0 = fx | 0, j0 = fy | 0, tx = fx - i0, ty = fy - j0;
  const k = j0 * W + i0;
  return (height[k] + (height[k + 1] - height[k]) * tx) * (1 - ty) + (height[k + W] + (height[k + W + 1] - height[k + W]) * tx) * ty;
};

function build(H0) {
  const horizon = new Float32Array(NAZ * NBIN).fill(-1e9);
  const px = (peak.x - X_WEST) / STEP, pz = (peak.z - Z_NORTH) / STEP;
  for (let a = 0; a < NAZ; a++) {
    const az = (a / NAZ) * Math.PI * 2, dx = Math.sin(az), dz = -Math.cos(az);
    let maxAng = -1e9;
    for (let r = DR; r <= RMAX; r += DR) {
      if (r % DBIN === 0) horizon[a * NBIN + r / DBIN] = maxAng;
      const fx = px + (dx * r) / STEP, fy = pz + (dz * r) / STEP;
      if (fx < 0 || fy < 0 || fx >= W - 1 || fy >= H - 1) break;
      const h = bilinear(fx, fy);
      const ang = (h - H0 - EYE - (r * r) / (2 * R_EFF)) / r;
      if (ang > maxAng) maxAng = ang;
    }
    const base = a * NBIN;
    let last = -1e9;
    for (let b = 0; b < NBIN; b++) { if (horizon[base + b] === -1e9) horizon[base + b] = last; else last = horizon[base + b]; }
  }
  return horizon;
}

function check(horizon, H0, lon, lat) {
  const i = Math.round(iOfLon(lon)), j = Math.round(jOfLat(lat));
  const x = xOfI(i), z = zOfJ(j);
  const dx = x - peak.x, dz = z - peak.z;
  const d = Math.hypot(dx, dz);
  let bearing = Math.atan2(dx, -dz);
  if (bearing < 0) bearing += Math.PI * 2;
  const av = (bearing / (Math.PI * 2)) * NAZ;
  const a0 = Math.floor(av) % NAZ, a1 = (a0 + 1) % NAZ, fa = av - Math.floor(av);
  const b = Math.min(NBIN - 1, Math.floor(d / DBIN));
  const hz = horizon[a0 * NBIN + b] + (horizon[a1 * NBIN + b] - horizon[a0 * NBIN + b]) * fa;
  const h = height[j * W + i];
  const ang = (h - H0 - (d * d) / (2 * R_EFF)) / Math.max(1, d);
  return { d, margin: ang - hz };
}

const hz1 = build(965.6), hz2 = build(1000.3);
for (const [name, lon, lat] of places) {
  const a = check(hz1, 965.6, lon, lat), b = check(hz2, 1000.3, lon, lat);
  console.log(`${name.padEnd(10)} ${(a.d / 1000).toFixed(1).padStart(5)} km  965.6m: ${a.margin >= 0 ? '可见' : '不可见'} (${(a.margin * 1000).toFixed(1)} mrad)  1000.3m: ${b.margin >= 0 ? '可见' : '不可见'} (${(b.margin * 1000).toFixed(1)} mrad)`);
}
