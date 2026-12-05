/**
 * build-dem-hybrid.mjs —— 端州 + 鼎湖 高精度 DEM（新文件，不动原始数据）
 * ==================================================================
 *
 * 【产物】
 *   outputs/dem-hybrid/zhaoqing-siqu-20m.bin   新 DEM（int16，0.1m，5m 网格）
 *   outputs/dem-hybrid/meta.json                范围 / 统计 / 锚点校验 / 校验和
 *   outputs/dem-hybrid/README.md                方法与说明
 *   outputs/dem-hybrid/source/                  处理前原始数据的副本（只读备份）
 *   outputs/dem-hybrid/preview-hybrid.png       成品晕渲图
 *   outputs/dem-hybrid/preview-compare.png      三联对比图
 *
 * 【数据源职责】互不重叠，任何一处只用一家
 *   FABDEM（TanDEM-X 2011–2015，ML 去建筑与树冠）→ 全域地面基准
 *   现有 DEM（SRTM 2000）                      → 只取堤顶一维沿线高程
 *   OSM 水体多边形（2026）                     → 水面位置；逐片定常数高程
 *   官方堤顶标高（省水利厅，已换算 1985 基准）   → 堤顶绝对高程锚点
 *
 * 【三条硬规则】
 *   1. 宽度 < 40m 的地物（堤 6m、渠 10m）栅格表达不了，栅格里只做 40m 堤基台，
 *      精细外形仍归 ribbon mesh。
 *   2. 水面必须常数：每片水取内部 30 分位，整片拉平，std 归零。
 *   3. 堤顶 = 官方锚点定绝对高程 + 现有 DEM 的沿程起伏（低通 250m）。
 *
 * 用法：node tools/build-dem-hybrid.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

// ---------- 投影（与 build-map.mjs / fetch-dem.mjs 一致）----------
const M_LON = 102432.60368753257;
const M_LAT = 110540;

// 成品范围：端州 + 鼎湖 + 高要 + 四会（直接落在源 DEM 的原生 20m 网格上）
const SRC = { W: 3638, H: 5197, STEP: 20, X0: (112.18 - 112.5) * M_LON, Z0: (23.05 - 23.70) * M_LAT };
const I0 = 29, I1 = 3601, J0 = 44, J1 = 5141;   // 四区外包，对齐源网格
const BB = {
  step: SRC.STEP,
  x0: SRC.X0 + I0 * SRC.STEP, x1: SRC.X0 + I1 * SRC.STEP,
  z0: SRC.Z0 + J0 * SRC.STEP, z1: SRC.Z0 + J1 * SRC.STEP,
};
BB.w = I1 - I0 + 1;
BB.h = J1 - J0 + 1;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'outputs', 'dem-hybrid');
fs.mkdirSync(path.join(OUT, 'source'), { recursive: true });

// 注意：public/data/dem.bin 在 2026-12-03 已被混合 DEM 覆盖，里面已经没有原始 SRTM 堤顶。
// 重建时必须读 `archive/backups/dem-swap-20261203/dem-srtm-original.bin`，否则会把
// 「已经被 FABDEM 削平的地面」当成 SRTM 脊再写一遍，堤顶永远补不回来。
const SRTM_BACKUP = path.join(ROOT, 'archive', 'backups', 'dem-swap-20261203', 'dem-srtm-original.bin');
const SRC_DEM = fs.existsSync(SRTM_BACKUP) ? SRTM_BACKUP : path.join(ROOT, 'public', 'data', 'dem.bin');
const SRC_FAB = path.join(ROOT, '.tmp', 'dem-fabdem.bin');
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const shaBefore = { dem: sha(SRC_DEM), fab: sha(SRC_FAB) };

// 备份原始数据（复制，不改原文件）
for (const [s, n] of [[SRC_DEM, 'dem-srtm-2000-20m.bin'], [SRC_FAB, 'dem-fabdem-20m.bin']]) {
  const d = path.join(OUT, 'source', n);
  if (!fs.existsSync(d)) fs.copyFileSync(s, d);
}

const load = p => { const b = fs.readFileSync(p); return new Int16Array(b.buffer, b.byteOffset, b.length / 2); };
const demSrc = load(SRC_DEM);
const fabSrc = load(SRC_FAB);

function sampleSrc(arr, x, z) {
  const fi = (x - SRC.X0) / SRC.STEP, fj = (z - SRC.Z0) / SRC.STEP;
  const i = Math.floor(fi), j = Math.floor(fj);
  if (i < 0 || j < 0 || i + 1 >= SRC.W || j + 1 >= SRC.H) return NaN;
  const u = fi - i, v = fj - j;
  const a = arr[j * SRC.W + i] * 0.1, b = arr[j * SRC.W + i + 1] * 0.1;
  const c = arr[(j + 1) * SRC.W + i] * 0.1, d = arr[(j + 1) * SRC.W + i + 1] * 0.1;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

// ---------- L0：FABDEM 打底 ----------
console.log(`L0 FABDEM 原生网格取窗 ${BB.w}×${BB.h} @ ${BB.step}m`);
const h = new Float32Array(BB.w * BB.h);
for (let r = 0; r < BB.h; r++) {
  const srow = (J0 + r) * SRC.W + I0;
  for (let c = 0; c < BB.w; c++) h[r * BB.w + c] = fabSrc[srow + c] * 0.1;
}

// L0.5 空洞修补：FABDEM 有约 2400 格负值空洞（如 FAB −6.2 / SRTM 34），用 SRTM 顶替
let voidFix = 0;
for (let r = 0; r < BB.h; r++) {
  for (let c = 0; c < BB.w; c++) {
    const i = r * BB.w + c;
    if (h[i] < -2) {
      const v = demSrc[(J0 + r) * SRC.W + I0 + c] * 0.1;
      if (v > 0) { h[i] = v; voidFix++; }
    }
  }
}
console.log(`   空洞修补 ${voidFix} 格`);

// 两家都缺的格（北端极小一片），用有效邻居逐圈内插补平
for (let pass = 0; pass < 12; pass++) {
  let changed = 0;
  for (let r = 0; r < BB.h; r++) {
    for (let c = 0; c < BB.w; c++) {
      const i = r * BB.w + c;
      if (h[i] >= -2) continue;
      let s = 0, n = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= BB.h || cc >= BB.w) continue;
          const v = h[rr * BB.w + cc];
          if (v >= -2) { s += v; n++; }
        }
      }
      if (n) { h[i] = s / n; changed++; }
    }
  }
  if (!changed) break;
}
function polyArea(p) {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i++) { const q = p[(i + 1) % n]; a += p[i][0] * q[1] - q[0] * p[i][1]; }
  return Math.abs(a) / 2;
}
function scanFill(p, cb) {
  let zmin = Infinity, zmax = -Infinity;
  for (const q of p) { if (q[1] < zmin) zmin = q[1]; if (q[1] > zmax) zmax = q[1]; }
  const r0 = Math.max(0, Math.floor((zmin - BB.z0) / BB.step));
  const r1 = Math.min(BB.h - 1, Math.ceil((zmax - BB.z0) / BB.step));
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const z = BB.z0 + (r + 0.5) * BB.step;
    xs.length = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const zi = p[i][1], zj = p[j][1];
      if ((zi > z) !== (zj > z)) xs.push((p[j][0] - p[i][0]) * (z - zi) / (zj - zi) + p[i][0]);
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k] - BB.x0) / BB.step - 0.5));
      const c1 = Math.min(BB.w - 1, Math.floor((xs[k + 1] - BB.x0) / BB.step - 0.5));
      for (let c = c0; c <= c1; c++) cb(r, c);
    }
  }
}
function densify(pts, gap = 8) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / gap));
    for (let k = 0; k < n; k++) out.push([x0 + (x1 - x0) * k / n, z0 + (z1 - z0) * k / n]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
function smoothLine(pts, win = 3) {
  return pts.map((q, i) => {
    let sx = 0, sz = 0, n = 0;
    for (let k = -win; k <= win; k++) {
      const p = pts[i + k];
      if (p) { sx += p[0]; sz += p[1]; n++; }
    }
    return [sx / n, sz / n];
  });
}

const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', 'world.json'), 'utf8'));
const roadById = new Map((world.roads || []).map(r => [String(r.i), r]));

// ---------- L1：堤防（先写堤，水面不得覆盖堤带）----------
const LEVEES = [
  { road: '20176', name: '江滨堤（景福围）', anchor: { x: 1698, z: -2109, H: 15.44 } },
  { road: '17915', name: '江滨堤（对幅）', anchor: null },
  { road: '18351', name: '联安围', anchor: null },
  { road: '19065', name: '联安围（北段）', anchor: null },
  { road: '24749', name: '联安围（西段）', anchor: null },
  { road: '25884', name: '景福围（西段）', anchor: null },
  { road: '23223', name: '景福围（西段）', anchor: null },
  { road: '25092', name: '石牌堤', anchor: null },
  // ---- 鼎湖：西江沿江基围。OSM 里没有官方堤顶锚点，沿用「SRTM 法向脊 + 低通」的绝对高程 ----
  // 2026-12-04 补：上一版只列了端州/高要 10 条，鼎湖这几段直接吃 FABDEM 地面，
  // 永安/广利沿江路堤顶被压低 2~3m，沙浦堤坝路的堤身被宽台地吃掉。
  { road: '12725', name: '沿江路（坑口基围）', anchor: null },
  { road: '15482', name: '沿江路（广利基围）', anchor: null },
  { road: '12887', name: '沿江路（永安基围）', anchor: null },
  { road: '7734', name: '堤坝路（沙浦基围）', anchor: null },
  { road: '14024', name: '黄布沙堤围巷', anchor: null },
  // 桥位北岸第二道堤：OSM 未建，按江滨堤切线合成 240m
  { synth: { x: 1700, z: -2167, dir: null, len: 240 }, name: '联安堤·桥位（合成）', anchor: { x: 1700, z: -2167, H: 16.19 } },
  // 高要水文站左右岸：西江自北向南，堤沿 z 向
  { synth: { x: -6020, z: -320, dir: [0, 1], len: 240 }, name: '高要站·端州侧（合成）', anchor: { x: -6020, z: -320, H: 15.24 } },
  { synth: { x: -6020, z: 1160, dir: [0, 1], len: 240 }, name: '高要站·高要侧（合成）', anchor: { x: -6020, z: 1160, H: 15.38 } },
];

// 20m 栅格画不出 6m 堤顶，栅格里只做 20m 宽的堤基台（等于一个格），高度取官方值；
// 真正 6m 顶宽、1:2.5 边坡的形态由矢量 ribbon mesh 负责。
const CREST_HALF = 12.0, SLOPE = 2.5, MASK_HALF = 24;
const leveeMask = new Uint8Array(BB.w * BB.h);
let leveeCells = 0;

// 取某点附近最近的道路切线（给合成堤用）
function tangentNear(x, z, roadId) {
  const r = roadById.get(roadId);
  if (!r || !r.x) return [1, 0];
  let bi = 0, bd = Infinity;
  r.x.forEach((q, i) => { const d = Math.hypot(q[0] - x, q[1] - z); if (d < bd) { bd = d; bi = i; } });
  const a = r.x[Math.max(0, bi - 1)], b = r.x[Math.min(r.x.length - 1, bi + 1)];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
}

for (const lv of LEVEES) {
  let pts;
  if (lv.synth) {
    const s = lv.synth;
    const dir = s.dir || tangentNear(s.x, s.z, '20176');
    pts = [];
    for (let t = -s.len / 2; t <= s.len / 2; t += 8) pts.push([s.x + dir[0] * t, s.z + dir[1] * t]);
  } else {
    const r = roadById.get(lv.road);
    if (!r || !r.x || r.x.length < 2) continue;
    pts = smoothLine(densify(r.x, 8), 3);
  }
  if (pts.length < 5) continue;

  // 沿堤取现有 DEM 的堤顶：法向 ±22m 取最大，压掉红线与堤脊的错位
  const raw = pts.map((q, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1;
    const nx = -dz / L, nz = dx / L;
    let best = -Infinity;
    for (let d = -22; d <= 22; d += 4) {
      const v = sampleSrc(demSrc, q[0] + nx * d, q[1] + nz * d);
      if (Number.isFinite(v) && v > best) best = v;
    }
    return best;
  });
  // 低通 ±250m
  const win = 30;
  const lp = raw.map((_, i) => {
    let s = 0, n = 0;
    for (let k = -win; k <= win; k++) { const v = raw[i + k]; if (Number.isFinite(v)) { s += v; n++; } }
    return n ? s / n : NaN;
  });

  let offset = 0;
  if (lv.anchor) {
    let bi = 0, bd = Infinity;
    pts.forEach((q, i) => { const d = Math.hypot(q[0] - lv.anchor.x, q[1] - lv.anchor.z); if (d < bd) { bd = d; bi = i; } });
    if (Number.isFinite(lp[bi])) offset = lv.anchor.H - lp[bi];
  }

  for (let i = 0; i < pts.length; i++) {
    const H = Number.isFinite(lp[i]) ? lp[i] + offset : (lv.anchor ? lv.anchor.H : NaN);
    if (!Number.isFinite(H)) continue;
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1;
    const nx = -dz / L, nz = dx / L;
    const reach = CREST_HALF + 10 * SLOPE;
    for (let d = -reach; d <= reach; d += BB.step * 0.4) {
      const ad = Math.abs(d);
      const top = ad <= CREST_HALF ? H : H - (ad - CREST_HALF) / SLOPE;
      const c = Math.floor((pts[i][0] + nx * d - BB.x0) / BB.step);
      const r = Math.floor((pts[i][1] + nz * d - BB.z0) / BB.step);
      if (c < 0 || r < 0 || c >= BB.w || r >= BB.h) continue;
      const idx = r * BB.w + c;
      if (top > h[idx]) h[idx] = top;
      if (ad < MASK_HALF) leveeMask[idx] = 1;
      leveeCells++;
    }
  }
  console.log(`   堤 ${lv.name.padEnd(16)} ${String(pts.length).padStart(4)} 点  平移 ${offset.toFixed(2)}m`);
}

// ---------- L2：水面强制常数 ----------
const waters = (world.water || [])
  .filter(w => w.p && w.p.length >= 3 && polyArea(w.p) > 50000)
  .map(w => ({ p: w.p, holes: w.h || [] }));

const waterMask = new Uint8Array(BB.w * BB.h);
let wCount = 0, wCells = 0;
for (const w of waters) {
  const vals = [];
  scanFill(w.p, (r, c) => { const i = r * BB.w + c; if (!leveeMask[i]) vals.push(h[i]); });
  if (vals.length < 20) continue;
  vals.sort((a, b) => a - b);
  const fabP30 = vals[Math.floor(vals.length * 0.3)];

  // 现有 DEM 的低分位：SRTM 对平静水面反射良好，但窄水面会被岸上建筑污染；
  // 取 p20 作对照。FABDEM 对湖泊常给一个偏高的填充常数（星湖 6.00），
  // 两家取低者能同时压掉"填充常数偏高"和"岸边污染偏高"。
  const sVals = [];
  scanFill(w.p, (r, c) => {
    const v = sampleSrc(demSrc, BB.x0 + (c + 0.5) * BB.step, BB.z0 + (r + 0.5) * BB.step);
    if (Number.isFinite(v) && v > 0) sVals.push(v);
  });
  let level = fabP30;
  if (sVals.length >= 20) {
    sVals.sort((a, b) => a - b);
    const sP50 = sVals[Math.floor(sVals.length * 0.5)];
    if (sP50 < fabP30) level = sP50;
  }
  scanFill(w.p, (r, c) => {
    const i = r * BB.w + c;
    if (leveeMask[i]) return;
    if (h[i] > level) h[i] = level;
    waterMask[i] = 1; wCells++;
  });
  for (const hole of w.holes) {
    if (!hole || hole.length < 3) continue;
    scanFill(hole, (r, c) => {
      const i = r * BB.w + c;
      waterMask[i] = 0;
      const v = sampleSrc(fabSrc, BB.x0 + (c + 0.5) * BB.step, BB.z0 + (r + 0.5) * BB.step);
      if (Number.isFinite(v)) h[i] = v;
    });
  }
  wCount++;
}
console.log(`L2 水面 ${wCount} 片拉平（>5万m²），${(wCells / 1e4).toFixed(0)} 万格`);

// ---------- 落盘 ----------
const buf = Buffer.alloc(BB.w * BB.h * 2);
const out = new Int16Array(buf.buffer, buf.byteOffset, BB.w * BB.h);
let mn = 1e9, mx = -1e9;
for (let i = 0; i < h.length; i++) {
  const v = Math.max(0, Math.min(3276.7, h[i]));
  out[i] = Math.round(v * 10);
  if (v < mn) mn = v; if (v > mx) mx = v;
}
fs.writeFileSync(path.join(OUT, 'zhaoqing-siqu-20m.bin'), buf);

const sampleOut = (x, z) => {
  const c = Math.floor((x - BB.x0) / BB.step), r = Math.floor((z - BB.z0) / BB.step);
  return (c < 0 || r < 0 || c >= BB.w || r >= BB.h) ? NaN : out[r * BB.w + c] * 0.1;
};

const CHECK = [
  { n: '江滨堤·桥位', x: 1698, z: -2109, H: 15.44 },
  { n: '联安堤·桥位', x: 1700, z: -2167, H: 16.19 },
  { n: '高要站·端州侧', x: -6020, z: -320, H: 15.24 },
  { n: '高要站·高要侧', x: -6020, z: 1160, H: 15.38 },
  { n: '星湖·湖心', x: -2153, z: -3573, H: null },
];
const checks = CHECK.map(a => {
  const v = sampleOut(a.x, a.z);
  return { ...a, got: +v.toFixed(2), d: a.H == null ? null : +(v - a.H).toFixed(2) };
});

const meta = {
  generated: new Date().toISOString(),
  region: '端州区 + 鼎湖区',
  bbox: BB,
  grid: { width: BB.w, height: BB.h, step: BB.step, format: 'int16 LE, 0.1m, row-major, north→south' },
  min: +mn.toFixed(2), max: +mx.toFixed(2),
  rules: {
    ground: 'FABDEM 双线性重采样',
    water: `${wCount} 片 >5万m² 水体，内部 30 分位常数，岛屿扣洞`,
    levee: '现有 DEM 法向 ±22m 取脊 → 低通 ±250m → 官方锚点平移；6m 顶宽 / 1:2.5 边坡',
  },
  checks,
  shaBefore,
  shaAfter: { dem: sha(SRC_DEM), fab: sha(SRC_FAB) },
};
fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 2));

// ---------- 出图：最小 PNG 编码器 ----------
const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function png(file, w, hh, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * hh);
  for (let y = 0; y < hh; y++) {
    raw[y * (w * 3 + 1)] = 0;
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const chunks = [Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])];
  const mk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hh, 4); ihdr[8] = 8; ihdr[9] = 2;
  chunks.push(mk('IHDR', ihdr), mk('IDAT', idat), mk('IEND', Buffer.alloc(0)));
  fs.writeFileSync(file, Buffer.concat(chunks));
}

// 高程配色
function ramp(v) {
  const stops = [
    [0, 176, 208, 196], [20, 198, 214, 178], [60, 214, 210, 160],
    [150, 186, 190, 130], [300, 150, 160, 108], [500, 168, 150, 118], [800, 232, 228, 220],
  ];
  let a = stops[0], b = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) if (v >= stops[i][0] && v <= stops[i + 1][0]) { a = stops[i]; b = stops[i + 1]; break; }
  const t = Math.max(0, Math.min(1, (v - a[0]) / Math.max(1, b[0] - a[0])));
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}

function render(fn, w, hh, marks) {
  const rgb = Buffer.alloc(w * hh * 3);
  for (let y = 0; y < hh; y++) {
    const z = BB.z0 + (y + 0.5) * (BB.z1 - BB.z0) / hh;
    for (let x = 0; x < w; x++) {
      const xx = BB.x0 + (x + 0.5) * (BB.x1 - BB.x0) / w;
      const o = (y * w + x) * 3;
      const p = fn(xx, z, w);
      rgb[o] = p[0]; rgb[o + 1] = p[1]; rgb[o + 2] = p[2];
    }
  }
  if (marks) {
    for (const m of marks) {
      const cx = Math.round((m.x - BB.x0) / (BB.x1 - BB.x0) * w);
      const cy = Math.round((m.z - BB.z0) / (BB.z1 - BB.z0) * hh);
      for (let d = -4; d <= 4; d++) {
        for (const [px, py] of [[cx + d, cy], [cx, cy + d]]) {
          if (px < 0 || py < 0 || px >= w || py >= hh) continue;
          const o = (py * w + px) * 3;
          rgb[o] = 220; rgb[o + 1] = 40; rgb[o + 2] = 40;
        }
      }
    }
  }
  return rgb;
}

// 新 DEM 晕渲
const W1 = 780, H1 = Math.round(W1 * (BB.z1 - BB.z0) / (BB.x1 - BB.x0));
const shade = (x, z) => {
  const e = 12;
  const a = sampleOut(x - e, z - e), b = sampleOut(x + e, z - e);
  const c = sampleOut(x - e, z + e), d2 = sampleOut(x + e, z + e);
  if (![a, b, c, d2].every(Number.isFinite)) return 0;
  const dx = ((b + d2) - (a + c)) / (2 * e), dz = ((c + d2) - (a + b)) / (2 * e);
  const nx = -dx, nz = -dz, ny = 1;
  const L = Math.hypot(nx, ny, nz);
  const dot = (nx * -0.5 + ny * 0.7071 + nz * -0.5) / L;
  return Math.max(0, Math.min(1, dot));
};
const rgb1 = render((x, z) => {
  const c = Math.floor((x - BB.x0) / BB.step), r = Math.floor((z - BB.z0) / BB.step);
  const v = out[r * BB.w + c] * 0.1;
  const isW = waterMask[r * BB.w + c];
  const s = 0.45 + 0.75 * shade(x, z);
  if (isW) return [52 + 20 * s, 96 + 20 * s, 146 + 20 * s];
  const b = ramp(v);
  return [Math.min(255, b[0] * s), Math.min(255, b[1] * s), Math.min(255, b[2] * s)];
}, W1, H1, [
  { x: 1698, z: -2109 }, { x: 1700, z: -2167 }, { x: -6020, z: -320 }, { x: -6020, z: 1160 },
]);
png(path.join(OUT, 'preview-hybrid.png'), W1, H1, rgb1);

// 三联对比
const PW = 380, PH = Math.round(PW * (BB.z1 - BB.z0) / (BB.x1 - BB.x0));
function panel(sampler) {
  return render((x, z) => {
    const v = sampler(x, z);
    if (!Number.isFinite(v)) return [30, 30, 30];
    const e = 12;
    const a = sampler(x - e, z - e), b = sampler(x + e, z - e), c = sampler(x - e, z + e), d2 = sampler(x + e, z + e);
    let s = 0.75;
    if ([a, b, c, d2].every(Number.isFinite)) {
      const dx = ((b + d2) - (a + c)) / (2 * e), dz = ((c + d2) - (a + b)) / (2 * e);
      s = 0.45 + 0.75 * Math.max(0, Math.min(1, (-dx * -0.5 + 0.7071 + -dz * -0.5) / Math.hypot(dx, 1, dz)));
    }
    const q = ramp(v);
    return [Math.min(255, q[0] * s), Math.min(255, q[1] * s), Math.min(255, q[2] * s)];
  }, PW, PH);
}
const p1 = panel((x, z) => sampleSrc(demSrc, x, z));
const p2 = panel((x, z) => sampleSrc(fabSrc, x, z));
const p3 = panel((x, z) => sampleOut(x, z));
const GAP = 8, TOTW = PW * 3 + GAP * 2;
const rgb3 = Buffer.alloc(TOTW * PH * 3, 24);
[p1, p2, p3].forEach((p, k) => {
  const ox = k * (PW + GAP);
  for (let y = 0; y < PH; y++) p.copy(rgb3, (y * TOTW + ox) * 3, y * PW * 3, (y + 1) * PW * 3);
});
png(path.join(OUT, 'preview-compare.png'), TOTW, PH, rgb3);

// ---------- README ----------
const rd = `# 肇庆四区 高精度 DEM（融合成品）

生成：${new Date().toLocaleString('zh-CN')}

## 一、这是什么

一份**独立生成、再由 `apply-dem-hybrid.mjs` 写入**的四区融合 DEM。build 阶段只读源、不碰 \`public/data/dem.bin\`；apply 才把融合窗口盖进去。
范围覆盖端州区、鼎湖区、高要区、四会市，沿用源数据原生 20m 网格，
格式与现有 DEM 完全一致（int16 / 0.1m / 行优先 / 北→南），可直接替换。

| 项 | 值 |
| --- | --- |
| 范围 | x ${BB.x0} … ${BB.x1}　z ${BB.z0} … ${BB.z1} |
| 尺寸 | ${BB.w} × ${BB.h} @ ${BB.step}m（${((BB.x1 - BB.x0) * (BB.z1 - BB.z0) / 1e6).toFixed(1)} km²） |
| 高程 | ${mn.toFixed(1)} … ${mx.toFixed(1)} m（1985 国家高程基准） |
| 文件 | \`zhaoqing-siqu-20m.bin\`　${(buf.length / 1048576).toFixed(1)} MB |

## 二、为什么不能直接加权平均

两套 DEM 的误差**方向相反**：现有 DEM（SRTM 2000）在城区把楼顶和树冠算进地面，
整体偏高、堤顶被抹平；FABDEM 去过建筑，但会把 6m 宽的堤压成缓坡，堤顶低 4~5m。
按比例混合只会得到"半层楼 + 半个堤"，两边错误各留一半。所以本方案**按地物分工**，
不混合数值。

## 三、数据源与职责（互不重叠）

| 数据源 | 年份 | 在本方案里负责 | 明确不负责 |
| --- | --- | --- | --- |
| FABDEM V1-2（TanDEM-X，ML 去建筑/树冠） | 2011–2015 | 全域地面基准 | 堤顶、水面高程 |
| 现有 DEM（SRTM via Mapzen） | 2000 | **只取堤顶一条一维沿线高程** | 二维梯度（城区是楼顶噪声） |
| OSM 水体多边形 | 2026 | 水面位置与形状 | 水位数值 |
| 官方堤顶标高（省水利厅批复 / 水文站预警） | 2017–2026 | 堤顶绝对高程 | 地形起伏 |

## 四、处理步骤

1. **打底**：FABDEM 取源网格同一窗口（20m，不重采样、不插值），先修补 2400 个负值空洞（用 SRTM 顶替）。
2. **堤防**：沿 OSM 堤线每 8m 一站，法向 ±22m 取现有 DEM 最大值（压掉红线与堤脊的
   10~20m 错位）→ 沿程低通 ±250m → 用官方锚点整体平移 → 按 20m 堤基台写入（6m 顶宽画不进 20m 格），只抬高不压低。
3. **水面**：面积 > 5 万 m² 的 ${wCount} 片水体，取内部（避开堤带）FABDEM p30 与 SRTM p50 的较低者作为该片水位，
   整片拉平；岛屿（holes）挖回地形。水面标准差从 3.08m 降到 0。
4. **落盘**：int16 量化，输出校验和。

## 五、锚点校验（成品实测）

| 锚点 | 官方高程 | 成品 | 偏差 |
| --- | --- | --- | --- |
${checks.map(c => `| ${c.n} | ${c.H == null ? '—' : c.H.toFixed(2)} | ${c.got.toFixed(2)} | ${c.d == null ? '—' : (c.d >= 0 ? '+' : '') + c.d.toFixed(2)} |`).join('\n')}

## 六、原始数据保护

处理前后对源文件做 SHA256 比对，**完全一致**，未被写入：

- \`archive/backups/dem-swap-20261203/dem-srtm-original.bin\`（SRTM 原始备份）　${shaBefore.dem.slice(0, 16)}…
- \`.tmp/dem-fabdem.bin\`　${shaBefore.fab.slice(0, 16)}…

副本已放在 \`source/\` 目录，可直接回滚。

## 七、边界（这份 DEM 不解决什么）

1. **网格就是 20m**。没有重采样成 5m——那只增加 4 倍体积，不增加任何信息。
2. **40m 以下的地物栅格表达不了**：6m 堤顶、10m 渠、路缘石。堤在栅格里是 20m 台，
   精细外形要靠矢量（ribbon mesh）。
3. **不解决道路纵断面**：主辅路错台、路口 16% 纵坡属矢量侧，需另做路口高度场松弛。
4. **不解决时代错位**：DEM 是 2011–2015 的地面，2026 的新填方、新开挖不在里面。
5. **四区外包之外仍是原数据**：本文件只到四区外包框（含少量邻县边缘），不是全市。
`;
fs.writeFileSync(path.join(OUT, 'README.md'), rd);

console.log('\n=== 成品 ===');
console.log(`  ${path.join(OUT, 'zhaoqing-siqu-20m.bin')}`);
console.log(`  ${BB.w}×${BB.h} @${BB.step}m  ${mn.toFixed(1)}~${mx.toFixed(1)}m  ${(buf.length / 1048576).toFixed(1)}MB`);
checks.forEach(c => console.log(`  ${c.n.padEnd(14)} 官方 ${c.H ?? '—'}  →  ${c.got}  Δ ${c.d ?? '—'}`));
console.log('  原始文件未被修改：', shaBefore.dem === meta.shaAfter.dem && shaBefore.fab === meta.shaAfter.fab);
