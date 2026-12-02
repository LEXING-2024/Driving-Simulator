// 从 viewshed.bin 重算环带 / 8 方位 / 方位×环带统计（陆地，不含水体），避免依赖 stats.json 的中间口径。
// 用法：node tools/viewshed-stats.mjs outputs/dinghu-viewshed
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const dir = path.join(ROOT, process.argv[2] || 'outputs/dinghu-viewshed');
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/dem.json'), 'utf8'));
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const stats = JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8'));
const buf = fs.readFileSync(path.join(dir, 'viewshed.bin'));
const vis = new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength);
const W = meta.width, H = meta.height, STEP = meta.step;
const MLON = meta.metersPerLon, MLAT = meta.metersPerLat;
const X_WEST = (meta.west - meta.origin.lon) * MLON;
const Z_NORTH = -(meta.north - meta.origin.lat) * MLAT;
const height = new Float32Array(W * H);
const db = fs.readFileSync(path.join(ROOT, 'public/data/dem.bin'));
const dem = new Int16Array(db.buffer, db.byteOffset, db.byteLength / 2);
for (let k = 0; k < dem.length; k++) height[k] = dem[k] * meta.scale;
const peak = stats.peak;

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

const RINGS = [5, 10, 20, 30, 50, 68];
const SECT = 8;
const cell = (STEP * STEP) / 1e6;
const ring = RINGS.map(() => ({ land: 0, vis: 0 }));
const sec = Array.from({ length: SECT }, () => ({ land: 0, vis: 0 }));
const grid = Array.from({ length: SECT }, () => RINGS.map(() => ({ land: 0, vis: 0 })));
let tl = 0, tv = 0;
for (let j = 0; j < H; j++) {
  const z = Z_NORTH + j * STEP;
  for (let i = 0; i < W; i++) {
    if (water[j * W + i]) continue;
    const x = X_WEST + i * STEP;
    const dx = x - peak.x, dz = z - peak.z;
    const d = Math.hypot(dx, dz);
    if (d > 68000) continue;
    const v = vis[j * W + i] === 1;
    let b = Math.atan2(dx, -dz);
    if (b < 0) b += Math.PI * 2;
    const si = Math.floor(((b / (Math.PI * 2)) * SECT + 0.5)) % SECT;
    const ri = RINGS.findIndex((r) => d <= r * 1000);
    if (ri < 0) continue;
    ring[ri].land++; if (v) ring[ri].vis++;
    sec[si].land++; if (v) sec[si].vis++;
    grid[si][ri].land++; if (v) grid[si][ri].vis++;
    tl++; if (v) tv++;
  }
}
const pct = (a, b) => (b ? +((100 * a) / b).toFixed(0) : 0);
console.log('total', { landKm2: Math.round(tl * cell), visKm2: Math.round(tv * cell), pct: pct(tv, tl) });
console.log('rings');
ring.forEach((r, i) => console.log(`  0-${RINGS[i]} km  land=${Math.round(r.land * cell)}  vis=${Math.round(r.vis * cell)}  ${pct(r.vis, r.land)}%`));
const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
console.log('sectors');
sec.forEach((s, i) => console.log(`  ${names[i]}  land=${Math.round(s.land * cell)}  vis=${Math.round(s.vis * cell)}  ${pct(s.vis, s.land)}%`));
console.log('sector x ring');
grid.forEach((row, i) => console.log(`  ${names[i]}  ` + row.map((g, k) => `${g.land ? pct(g.vis, g.land) : 0}%@${RINGS[k]}`).join(' ')));
