// 鼎湖山（鸡笼山）主峰视域分析：读 public/data/dem.bin（20 m 网格），计算从主峰看出去的可见范围。
// 输出（outputs/dinghu-viewshed/）：viewshed.bin（-2/0/1 栅格）、stats.json、base.png（晕渲底图 + 可见范围）。
// 用法：node tools/dinghu-viewshed.mjs
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'outputs', 'dinghu-viewshed');
fs.mkdirSync(OUT, { recursive: true });

const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/dem.json'), 'utf8'));
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const buf = fs.readFileSync(path.join(ROOT, 'public/data/dem.bin'));
const dem = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);

const W = meta.width, H = meta.height, STEP = meta.step;
const MLON = meta.metersPerLon, MLAT = meta.metersPerLat;
const X_WEST = (meta.west - meta.origin.lon) * MLON;
const Z_NORTH = -(meta.north - meta.origin.lat) * MLAT;
const height = new Float32Array(W * H);
for (let k = 0; k < dem.length; k++) height[k] = dem[k] * meta.scale;

const lonOf = (i) => meta.west + (i * STEP) / MLON;
const latOf = (j) => meta.north - (j * STEP) / MLAT;
const iOfLon = (lon) => ((lon - meta.west) * MLON) / STEP;
const jOfLat = (lat) => ((meta.north - lat) * MLAT) / STEP;
const xOfI = (i) => X_WEST + i * STEP;
const zOfJ = (j) => Z_NORTH + j * STEP;

// ---- 主峰：鼎湖山（鸡笼山）山体 112.40~112.62E / 23.10~23.24N 内 DEM 最高点 ----
let peak = { h: -1e9, i: 0, j: 0 };
for (let j = Math.floor(jOfLat(23.24)); j <= Math.ceil(jOfLat(23.10)); j++) {
  for (let i = Math.floor(iOfLon(112.40)); i <= Math.ceil(iOfLon(112.62)); i++) {
    const h = height[j * W + i];
    if (h > peak.h) peak = { h, i, j };
  }
}
peak.lon = lonOf(peak.i);
peak.lat = latOf(peak.j);
peak.x = xOfI(peak.i);
peak.z = zOfJ(peak.j);
console.log(`主峰 DEM ${peak.h.toFixed(1)} m  ${peak.lon.toFixed(5)}E ${peak.lat.toFixed(5)}N  x=${peak.x.toFixed(0)} z=${peak.z.toFixed(0)}`);

// ---- 水体栅格（用于底图和陆地面积统计）----
const water = new Uint8Array(W * H);
for (const rec of world.water) {
  if (!rec.p || rec.p.length < 3) continue;
  const pts = rec.p.map(([x, z]) => [(x - X_WEST) / STEP, (z - Z_NORTH) / STEP]);
  let minY = 1e9, maxY = -1e9;
  for (const p of pts) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const y0 = Math.max(0, Math.ceil(minY - 0.5)), y1 = Math.min(H - 1, Math.floor(maxY - 0.5));
  const xs = [];
  for (let y = y0; y <= y1; y++) {
    xs.length = 0;
    for (let k = 0, n = pts.length; k < n; k++) {
      const a = pts[k], b = pts[(k + 1) % n];
      if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = x0; x <= x1; x++) water[y * W + x] = 1;
    }
  }
}

// ---- 视域：先按 7200 条方位射线生成「距离—遮挡角」表，再逐格判定 ----
// 视点与目标都取地面 +1.7 m；含地球曲率与标准大气折射（R_eff = R / 0.87）。
// 射线只用来求每个方位、每个距离上的最大遮挡角；逐格判定避免射线之间的条带空洞。
const H0 = peak.h;
const EYE = 1.7;
const R_EFF = 6371000 / 0.87;
const RMAX = 68000;
const NAZ = 7200;
const DR = 10;
const DBIN = 20;
const NBIN = Math.floor(RMAX / DBIN) + 2;
const horizon = new Float32Array(NAZ * NBIN).fill(-1e9);
const vis = new Int8Array(W * H).fill(-2);

const bilinear = (fx, fy) => {
  const i0 = fx | 0, j0 = fy | 0;
  const tx = fx - i0, ty = fy - j0;
  const k = j0 * W + i0;
  return (height[k] + (height[k + 1] - height[k]) * tx) * (1 - ty) + (height[k + W] + (height[k + W + 1] - height[k + W]) * tx) * ty;
};

const px = (peak.x - X_WEST) / STEP;
const pz = (peak.z - Z_NORTH) / STEP;
const t0 = Date.now();
for (let a = 0; a < NAZ; a++) {
  const az = (a / NAZ) * Math.PI * 2;
  const dx = Math.sin(az), dz = -Math.cos(az);
  let maxAng = -1e9;
  for (let r = DR; r <= RMAX; r += DR) {
    if (r % DBIN === 0) horizon[a * NBIN + r / DBIN] = maxAng;
    const fx = px + (dx * r) / STEP;
    const fy = pz + (dz * r) / STEP;
    if (fx < 0 || fy < 0 || fx >= W - 1 || fy >= H - 1) break;
    const h = bilinear(fx, fy);
    const drop = (r * r) / (2 * R_EFF);
    const angGround = (h - H0 - EYE - drop) / r;
    if (angGround > maxAng) maxAng = angGround;
  }
  // 射线提前出界时，把剩余距离的遮挡角沿用最后一个值（该方位在界外，不影响统计）
  const base = a * NBIN;
  let last = -1e9;
  for (let b = 0; b < NBIN; b++) {
    if (horizon[base + b] === -1e9) horizon[base + b] = last;
    else last = horizon[base + b];
  }
}
console.log(`遮挡角表 ${((Date.now() - t0) / 1000).toFixed(1)}s`);

for (let j = 0; j < H; j++) {
  const z = zOfJ(j);
  for (let i = 0; i < W; i++) {
    const dx = xOfI(i) - peak.x, dz = z - peak.z;
    const d = Math.hypot(dx, dz);
    if (d > RMAX) continue;
    let bearing = Math.atan2(dx, -dz);
    if (bearing < 0) bearing += Math.PI * 2;
    const av = (bearing / (Math.PI * 2)) * NAZ;
    const a0 = Math.floor(av) % NAZ, a1 = (a0 + 1) % NAZ;
    const fa = av - Math.floor(av);
    const b = Math.min(NBIN - 1, Math.floor(d / DBIN));
    const hz0 = horizon[a0 * NBIN + b], hz1 = horizon[a1 * NBIN + b];
    const hz = hz0 + (hz1 - hz0) * fa;
    const h = height[j * W + i];
    const ang = (h - H0 - (d * d) / (2 * R_EFF)) / Math.max(1, d);
    vis[j * W + i] = ang >= hz - 1e-9 ? 1 : 0;
  }
}
console.log(`逐格判定 ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---- 统计 ----
const RINGS = [5, 10, 15, 20, 25, 30, 40, 50, 60, 68];
const ringStats = RINGS.map((r) => ({ r, land: 0, landVis: 0, water: 0, waterVis: 0 }));
const SEC = 16;
const secStats = Array.from({ length: SEC }, () => ({ land: 0, landVis: 0 }));
const BANDS = [5, 10, 20, 30, 50, 68];
const sectorBands = Array.from({ length: 8 }, () => BANDS.map(() => ({ land: 0, vis: 0, maxD: 0 })));
const cellKm2 = (STEP * STEP) / 1e6;
let totalLand = 0, totalVis = 0;
for (let j = 0; j < H; j++) {
  const z = zOfJ(j);
  for (let i = 0; i < W; i++) {
    const x = xOfI(i);
    const dx = x - peak.x, dz = z - peak.z;
    const d = Math.hypot(dx, dz);
    const ri = RINGS.findIndex((r) => d <= r * 1000);
    if (ri < 0) continue;
    const isWater = water[j * W + i] === 1;
    const v = vis[j * W + i] === 1;
    const st = ringStats[ri];
    if (isWater) { st.water++; if (v) st.waterVis++; } else { st.land++; if (v) st.landVis++; totalLand++; if (v) totalVis++; }
    if (!isWater) {
      let bearing = Math.atan2(dx, -dz);
      if (bearing < 0) bearing += Math.PI * 2;
      const si = Math.round((bearing / (Math.PI * 2)) * SEC) % SEC;
      secStats[si].land++;
      if (v) secStats[si].landVis++;
      const s8 = Math.round((bearing / (Math.PI * 2)) * 8) % 8;
      const bi = BANDS.findIndex((b) => d <= b * 1000);
      if (bi >= 0) {
        const sb = sectorBands[s8][bi];
        sb.land++;
        if (v) { sb.vis++; if (d > sb.maxD) sb.maxD = d; }
      }
    }
  }
}

// ---- 底图 ----
const hyps = (h) => {
  const stops = [
    [-20, [238, 241, 222]], [5, [232, 235, 210]], [30, [223, 228, 196]],
    [80, [212, 222, 178]], [150, [192, 209, 156]], [300, [167, 190, 132]],
    [500, [190, 182, 133]], [700, [204, 186, 152]], [900, [214, 199, 175]],
  ];
  if (h <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (h <= stops[i][0]) {
      const [h0, c0] = stops[i - 1], [h1, c1] = stops[i];
      const t = (h - h0) / (h1 - h0);
      return [0, 1, 2].map((k) => c0[k] + (c1[k] - c0[k]) * t);
    }
  }
  return stops[stops.length - 1][1];
};
const S = 0.62;
const OW = Math.round(W * S), OH = Math.round(H * S);
const png = new PNG({ width: OW, height: OH });
const bil = (fx, fy) => {
  const i0 = Math.max(0, Math.min(W - 2, Math.floor(fx))), j0 = Math.max(0, Math.min(H - 2, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - i0)), ty = Math.max(0, Math.min(1, fy - j0));
  const k = j0 * W + i0;
  return (height[k] + (height[k + 1] - height[k]) * tx) * (1 - ty) + (height[k + W] + (height[k + W + 1] - height[k + W]) * tx) * ty;
};
const sunAz = (315 * Math.PI) / 180, sunAlt = (45 * Math.PI) / 180;
const lx = Math.sin(sunAz) * Math.cos(sunAlt), ly = Math.sin(sunAlt), lz = -Math.cos(sunAz) * Math.cos(sunAlt);
for (let py = 0; py < OH; py++) {
  const fy = py / S;
  for (let pxi = 0; pxi < OW; pxi++) {
    const fx = pxi / S;
    const h = bil(fx, fy);
    const hx = (bil(fx + 1, fy) - bil(fx - 1, fy)) / (2 * STEP);
    const hz = (bil(fx, fy + 1) - bil(fx, fy - 1)) / (2 * STEP);
    const nx = -hx, ny = 1, nz = -hz;
    const shade = Math.max(0, (nx * lx + ny * ly + nz * lz) / Math.hypot(nx, ny, nz));
    const sh = 0.55 + 0.75 * shade;
    let [r, g, b] = hyps(h);
    r *= sh; g *= sh; b *= sh;
    const k = Math.round(fy) * W + Math.round(fx);
    const wx = X_WEST + fx * STEP, wz = Z_NORTH + fy * STEP;
    const dd = Math.hypot(wx - peak.x, wz - peak.z);
    if (water[k]) { r = r * 0.25 + 148 * 0.75; g = g * 0.25 + 190 * 0.75; b = b * 0.25 + 214 * 0.75; }
    else if (dd <= RMAX && vis[k] === 1) { r = r * 0.55 + 30 * 0.45; g = g * 0.55 + 150 * 0.45; b = b * 0.55 + 105 * 0.45; }
    else if (dd <= RMAX && vis[k] === 0) { r = r * 0.78 + 70 * 0.22; g = g * 0.78 + 74 * 0.22; b = b * 0.78 + 78 * 0.22; }
    const o = (py * OW + pxi) * 4;
    png.data[o] = Math.max(0, Math.min(255, r));
    png.data[o + 1] = Math.max(0, Math.min(255, g));
    png.data[o + 2] = Math.max(0, Math.min(255, b));
    png.data[o + 3] = 255;
  }
}
fs.writeFileSync(path.join(OUT, 'base.png'), PNG.sync.write(png));
fs.writeFileSync(path.join(OUT, 'viewshed.bin'), Buffer.from(vis.buffer));

const stats = {
  peak: { h: +peak.h.toFixed(1), lon: +peak.lon.toFixed(5), lat: +peak.lat.toFixed(5), x: Math.round(peak.x), z: Math.round(peak.z), i: peak.i, j: peak.j },
  grid: { W, H, step: STEP, west: meta.west, north: meta.north, scale: S, outW: OW, outH: OH },
  total: { landKm2: Math.round(totalLand * cellKm2), visKm2: Math.round(totalVis * cellKm2), pct: +(100 * totalVis / Math.max(1, totalLand)).toFixed(0) },
  rings: ringStats.map((s) => ({ r: s.r, landKm2: +(s.land * cellKm2).toFixed(0), visKm2: +(s.landVis * cellKm2).toFixed(0), pct: +(100 * s.landVis / Math.max(1, s.land)).toFixed(0), waterPct: +(100 * s.waterVis / Math.max(1, s.water)).toFixed(0) })),
  sectors: secStats.map((s, i) => ({ i, landKm2: +(s.land * cellKm2).toFixed(0), visKm2: +(s.landVis * cellKm2).toFixed(0), pct: +(100 * s.landVis / Math.max(1, s.land)).toFixed(0) })),
  sectorBands: sectorBands.map((row, i) => ({ i, bands: row.map((b, k) => ({ to: BANDS[k], landKm2: +(b.land * cellKm2).toFixed(0), pct: b.land ? +(100 * b.vis / b.land).toFixed(0) : 0, maxD: +(b.maxD / 1000).toFixed(1) })) })),
};
fs.writeFileSync(path.join(OUT, 'stats.json'), JSON.stringify(stats, null, 1));
console.log(JSON.stringify(stats.rings));
console.log('sectors', stats.sectors.map((s) => `${s.pct}%`).join(' '));
console.log('total', stats.total);
for (const s of stats.sectorBands) console.log('S' + s.i, s.bands.map((b) => `${b.pct}%@${b.to}km(max${b.maxD})`).join(' '));
console.log('wrote', OUT);
