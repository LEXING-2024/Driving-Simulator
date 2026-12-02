// 下载并拼接地形瓦片（AWS Terrarium, z13），生成项目用的高度网格。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PNG } from 'pngjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW = path.join(ROOT, 'data', 'raw', 'dem');
const OUT = path.join(ROOT, 'public', 'data');
fs.mkdirSync(RAW, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

// 世界原点与范围（端州—鼎湖—高要—四会）
const ORIGIN = { lon: 112.5, lat: 23.05 };
const BBOX = { west: 112.18, south: 22.76, east: 112.89, north: 23.70 };
const Z = 13;
const M_PER_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const M_PER_LAT = 110540;

const lon2x = (lon) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const lat2y = (lat) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z);
};
const tileLon = (x) => (x / 2 ** Z) * 360 - 180;
const tileLat = (y) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** Z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

const x0 = lon2x(BBOX.west) - 1;
const x1 = lon2x(BBOX.east) + 1;
const y0 = lat2y(BBOX.north) - 1;
const y1 = lat2y(BBOX.south) + 1;

console.log(`tiles z${Z}: x ${x0}..${x1}, y ${y0}..${y1} -> ${(x1 - x0 + 1) * (y1 - y0 + 1)}`);

const sleep = (ms) => {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
};

for (let x = x0; x <= x1; x++) {
  for (let y = y0; y <= y1; y++) {
    const file = path.join(RAW, `${Z}_${x}_${y}.png`);
    if (fs.existsSync(file) && fs.statSync(file).size > 500) continue;
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`;
    let ok = false;
    for (let attempt = 1; attempt <= 5 && !ok; attempt++) {
      try {
        execFileSync('curl.exe', ['-sSL', '--retry', '3', '--retry-all-errors', '-m', '60', '-A', 'ZhaoqingDrive/1.0', url, '-o', file], {
          stdio: 'inherit',
        });
        ok = fs.existsSync(file) && fs.statSync(file).size > 500;
      } catch {
        ok = false;
      }
      if (!ok) {
        try {
          fs.rmSync(file, { force: true });
        } catch {}
        sleep(800 * attempt);
      }
    }
    if (!ok) throw new Error(`tile failed ${Z}/${x}/${y}`);
    process.stdout.write('.');
  }
}
console.log('\ntiles ready');

// 拼成全局像素图
const cols = (x1 - x0 + 1) * 256;
const rows = (y1 - y0 + 1) * 256;
const heights = new Float32Array(cols * rows);
for (let x = x0; x <= x1; x++) {
  for (let y = y0; y <= y1; y++) {
    const png = PNG.sync.read(fs.readFileSync(path.join(RAW, `${Z}_${x}_${y}.png`)));
    const ox = (x - x0) * 256;
    const oy = (y - y0) * 256;
    for (let py = 0; py < 256; py++) {
      for (let px = 0; px < 256; px++) {
        const i = (py * 256 + px) * 4;
        const h = png.data[i] * 256 + png.data[i + 1] + png.data[i + 2] / 256 - 32768;
        heights[(oy + py) * cols + (ox + px)] = h;
      }
    }
  }
}

// 采样：把墨卡托像素双线性插值到本地米制网格
const step = 20; // 米
const w = Math.ceil(((BBOX.east - BBOX.west) * M_PER_LON) / step) + 1;
const h = Math.ceil(((BBOX.north - BBOX.south) * M_PER_LAT) / step) + 1;
const grid = new Float32Array(w * h);

const pixelLon = (x) => tileLon(x0) + (x / 256) * (tileLon(x0 + 1) - tileLon(x0));
const pixelLat = (y) => tileLat(y0) + (y / 256) * (tileLat(y0 + 1) - tileLat(y0));

for (let j = 0; j < h; j++) {
  const lat = BBOX.north - (j * step) / M_PER_LAT;
  // 墨卡托 y
  const ry = (lat * Math.PI) / 180;
  const mercY = ((1 - Math.log(Math.tan(ry) + 1 / Math.cos(ry)) / Math.PI) / 2) * 2 ** Z;
  const py = (mercY - y0) * 256;
  const iy = Math.floor(py);
  const fy = py - iy;
  for (let i = 0; i < w; i++) {
    const lon = BBOX.west + (i * step) / M_PER_LON;
    const px = (((lon + 180) / 360) * 2 ** Z - x0) * 256;
    const ix = Math.floor(px);
    const fx = px - ix;
    const s = (xx, yy) => heights[Math.min(rows - 1, Math.max(0, yy)) * cols + Math.min(cols - 1, Math.max(0, xx))];
    const a = s(ix, iy) * (1 - fx) + s(ix + 1, iy) * fx;
    const b = s(ix, iy + 1) * (1 - fx) + s(ix + 1, iy + 1) * fx;
    grid[j * w + i] = a * (1 - fy) + b * fy;
  }
}

let min = Infinity;
let max = -Infinity;
for (const v of grid) {
  if (v < min) min = v;
  if (v > max) max = v;
}

// 轻微平滑，去掉 SRTM 噪点（3x3 加权），保留山脊
const smooth = new Float32Array(grid.length);
for (let j = 0; j < h; j++) {
  for (let i = 0; i < w; i++) {
    let s = 0;
    let wsum = 0;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const ii = Math.min(w - 1, Math.max(0, i + di));
        const jj = Math.min(h - 1, Math.max(0, j + dj));
        const k = di === 0 && dj === 0 ? 4 : di === 0 || dj === 0 ? 2 : 1;
        s += grid[jj * w + ii] * k;
        wsum += k;
      }
    }
    smooth[j * w + i] = s / wsum;
  }
}

// Int16 存储（0.1m 量化）：内存减半，进图下载量减半。
const SCALE = 0.1;
const quant = new Int16Array(smooth.length);
for (let i = 0; i < smooth.length; i++) quant[i] = Math.round(smooth[i] / SCALE);

fs.writeFileSync(path.join(OUT, 'dem.bin'), Buffer.from(quant.buffer));
fs.writeFileSync(
  path.join(OUT, 'dem.json'),
  JSON.stringify({
    width: w,
    height: h,
    step,
    west: BBOX.west,
    south: BBOX.south,
    east: BBOX.east,
    north: BBOX.north,
    origin: ORIGIN,
    encoding: 'int16',
    scale: SCALE,
    min: Math.round(min * 10) / 10,
    max: Math.round(max * 10) / 10,
    metersPerLon: M_PER_LON,
    metersPerLat: M_PER_LAT,
  })
);
console.log(`dem ${w}x${h} step ${step}m  min ${min.toFixed(1)} max ${max.toFixed(1)}  bytes ${(quant.byteLength / 1e6).toFixed(1)}MB`);
