/**
 * apply-dem-hybrid.mjs —— 把四区融合 DEM 落进游戏
 *
 * 关键约束：游戏运行时按 public/data/dem.json 的定值网格（3638×5197 @20m）读取，
 * 所以不能直接把 3573×5098 的成品盖上去。做法是：
 *   以原 SRTM 全图为底板 → 把融合窗口（偏移 i=29, j=44）逐格覆盖
 *   → 窗口外仍是原数据，边界不出现空洞。
 *
 * 用法：node tools/apply-dem-hybrid.mjs [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DEM = path.join(ROOT, 'public', 'data', 'dem.bin');
const META = path.join(ROOT, 'public', 'data', 'dem.json');
const HYB = path.join(ROOT, 'outputs', 'dem-hybrid', 'zhaoqing-siqu-20m.bin');

const W = 3638, H = 5197;
const I0 = 29, J0 = 44, HW = 3573, HH = 5098;

const load = p => { const b = fs.readFileSync(p); return new Int16Array(b.buffer, b.byteOffset, b.length / 2); };
const base = load(DEM);
const hyb = load(HYB);
if (base.length !== W * H) throw new Error(`源 DEM 尺寸不符：${base.length} ≠ ${W * H}`);
if (hyb.length !== HW * HH) throw new Error(`融合 DEM 尺寸不符：${hyb.length} ≠ ${HW * HH}`);

const out = Int16Array.from(base);
for (let r = 0; r < HH; r++) {
  out.set(hyb.subarray(r * HW, (r + 1) * HW), (J0 + r) * W + I0);
}

let mn = Infinity, mx = -Infinity, changed = 0;
for (let i = 0; i < out.length; i++) {
  const v = out[i] * 0.1;
  if (v < mn) mn = v; if (v > mx) mx = v;
  if (out[i] !== base[i]) changed++;
}

const dry = process.argv.includes('--dry');
console.log(`覆盖 ${changed} 格 / ${out.length}（${(changed / out.length * 100).toFixed(1)}%）`);
console.log(`高程范围 ${mn.toFixed(1)} … ${mx.toFixed(1)} m`);

// 校验：窗口内锚点
const at = (x, z) => {
  const i = Math.round((x - (-32778.4)) / 20), j = Math.round((z - (-71851)) / 20);
  return out[j * W + i] * 0.1;
};
for (const [n, x, z, want] of [
  ['江滨堤·桥位', 1698, -2109, 15.44], ['联安堤·桥位', 1700, -2167, 16.19],
  ['高要站·端州侧', -6020, -320, 15.24], ['星湖·湖心', -2153, -3573, null],
]) {
  const v = at(x, z);
  console.log(`  ${n.padEnd(14)} ${v.toFixed(2)}  ${want ? `Δ ${(v - want).toFixed(2)}` : ''}`);
}

if (dry) { console.log('dry-run，未写入'); process.exit(0); }

fs.writeFileSync(DEM, Buffer.from(out.buffer, out.byteOffset, out.byteLength));

const meta = JSON.parse(fs.readFileSync(META, 'utf8'));
meta.min = +mn.toFixed(1);
meta.max = +mx.toFixed(1);
meta.source = 'hybrid: FABDEM ground + SRTM levee crest + OSM water (4 districts), SRTM outside window';
fs.writeFileSync(META, JSON.stringify(meta));
console.log('已写入 dem.bin 与 dem.json');
