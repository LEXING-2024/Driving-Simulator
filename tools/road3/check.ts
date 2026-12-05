/**
 * road3 水密性 / 形状体检（Node 侧，直接读盘 JSON）。
 *
 *   node tools/road2-run.mjs tools/road3/check.ts
 *
 * 只查三件必须成立的事：
 *   1. 每口弦的端点 = 带子首/末断面的缘石点（误差 < 1e-6）—— 不裂、不叠；
 *   2. 每个 seg 的两端弦距之和 ≤ 段长（带子长度为正）；
 *   3. 路口环不自交、面积不离谱、fallback 比例可控。
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { refineSites } from '../../src/world/road3/sites3';
import { narrowTwins } from '../../src/world/road3/fit3';
import { mergeShort } from '../../src/world/road3/merge-short';
import { computeTrims3, solveSite } from '../../src/world/road3/junction3';
import { edgesOf, sectionsOf } from '../../src/world/road3/ribbon3';
import { isSimple, polyArea } from '../../src/world/road3/geom';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t0 = Date.now();
const topo = buildTopo(world, tp);
const mg = mergeShort(topo, true);
const fit = narrowTwins(topo);
const raw = buildSites(topo);
const sites = refineSites(raw, topo);
const trims = computeTrims3(topo, sites);
const tBuild = Date.now() - t0;
console.log(`短段合并：并掉 ${mg.segs} 段 / 作废节点 ${mg.nodes} / 吸收 ${mg.len.toFixed(0)}m`);
console.log(`topo ${topo.nodes.length} 节点 / ${topo.legs.length} 腿 / ${topo.segs.length} 段`);
console.log(`sites ${raw.length} → 细化后 ${sites.length}（拆开 ${sites.length - raw.length} 个综合体）  ${tBuild}ms`);
console.log(`双幅贴合：${fit.pairs} 对 → 收窄 ${fit.segs} 段，共省 ${fit.saved.toFixed(0)}m 宽度（深缩 ${fit.deep} / 中缩 ${fit.mid}）`);

const siteOfLeg = new Map<number, number>();
for (const s of sites) for (const sl of s.legs) siteOfLeg.set(sl.leg.i, s.i);
const legBySegEnd = new Map<string, number>();
for (const l of topo.legs) legBySegEnd.set(`${l.seg}:${l.end}`, l.i);

// ── 1) 路口
const fb = { none: 0, chamfer: 0, hull: 0 };
const hullBy: Record<string, number> = {};
const hullSample: string[] = [];
let ringNull = 0;
let notSimple = 0;
let huge = 0;
let maxArea = { a: 0, at: '' };
const areas: number[] = [];
const t1 = Date.now();
for (const s of sites) {
  const g = solveSite(topo, s, trims);
  fb[g.fallback]++;
  if (g.fallback === 'hull') {
    const key = `${s.kind}/${s.legs.length}腿`;
    hullBy[key] = (hullBy[key] ?? 0) + 1;
    if (hullSample.length < 12) hullSample.push(`@${s.cx.toFixed(0)},${s.cz.toFixed(0)} ${key}`);
  }
  if (!g.ring) {
    ringNull++;
    continue;
  }
  const a = Math.abs(polyArea(g.ring));
  areas.push(a);
  if (a > maxArea.a) maxArea = { a, at: `#${s.i} ${s.kind} @${s.cx.toFixed(0)},${s.cz.toFixed(0)}` };
  if (a > 4000) huge++;
  if (!isSimple(g.ring)) notSimple++;
}
const tSites = Date.now() - t1;
areas.sort((a, b) => a - b);
const q = (p: number): string => (areas.length ? areas[Math.floor(areas.length * p)].toFixed(0) : '-');

// ── 2) 带子
let segsChecked = 0;
let badSeam = 0;
let worstSeam = { e: 0, at: '' };
let negLen = 0;
let emptySeg = 0;
let badEnd = 0;
const t2 = Date.now();
for (const seg of topo.segs) {
  if (seg.dead) continue;
  if (seg.ring) continue;
  const la = legBySegEnd.get(`${seg.id}:0`);
  const lb = legBySegEnd.get(`${seg.id}:1`);
  if (la === undefined || lb === undefined) continue;
  const sa = siteOfLeg.get(la);
  const sb = siteOfLeg.get(lb);
  if (sa === undefined || sb === undefined) {
    badEnd++;
    continue;
  }
  const ga = solveSite(topo, sites[sa], trims);
  const gb = solveSite(topo, sites[sb], trims);
  const mA = ga.mouths.find((m) => m.leg.i === la);
  const mB = gb.mouths.find((m) => m.leg.i === lb);
  if (!mA || !mB) {
    badEnd++;
    continue;
  }
  if (mA.d + mB.d > seg.len + 1e-6) negLen++;
  const secs = sectionsOf(topo, seg, mA, mB, 2);
  if (secs.length < 2) {
    emptySeg++;
    continue;
  }
  segsChecked++;
  // 尾断面的 dir 是「行进方向」（与弦的外向 dir 相反），左右缘石在命名上是互换的：
  // 几何只要两个端点**成对**重合就算水密
  const e0 = edgesOf(secs[0]);
  const en = edgesOf(secs[secs.length - 1]);
  const d2 = (p: number[], q: number[]): number => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const errA = Math.min(d2(e0.L, mA.PL) + d2(e0.R, mA.PR), d2(e0.L, mA.PR) + d2(e0.R, mA.PL));
  const errB = Math.min(d2(en.L, mB.PL) + d2(en.R, mB.PR), d2(en.L, mB.PR) + d2(en.R, mB.PL));
  const err = Math.max(errA, errB);
  if (err > 1e-6) {
    badSeam++;
    if (process.env.DBG === '1' && badSeam < 3) {
      console.log(`   DBG seg#${seg.id} ${seg.cls} len=${seg.len.toFixed(1)} dA=${mA.d.toFixed(2)} dB=${mB.d.toFixed(2)} err=${err.toFixed(4)}`);
      console.log(`      PL ${mA.PL.map((v) => v.toFixed(3))} vs e0.L ${e0.L.map((v) => v.toFixed(3))}`);
      console.log(`      PR ${mA.PR.map((v) => v.toFixed(3))} vs e0.R ${e0.R.map((v) => v.toFixed(3))}`);
      console.log(`      half ${mA.half.L.toFixed(3)}/${mA.half.R.toFixed(3)} sec ${secs[0].hL.toFixed(3)}/${secs[0].hR.toFixed(3)} dirA ${mA.dir.map((v) => v.toFixed(3))} dirS ${secs[0].dir.map((v) => v.toFixed(3))}`);
    }
    if (err > worstSeam.e) worstSeam = { e: err, at: `seg#${seg.id} ${seg.cls}` };
  }
}
const tSegs = Date.now() - t2;

console.log('\n── 路口面');
console.log(`  fallback  none ${fb.none} / chamfer ${fb.chamfer} / hull ${fb.hull}   (${((fb.chamfer + fb.hull) / sites.length * 100).toFixed(1)}% 退化)`);
console.log(`  ring=null ${ringNull}  自交 ${notSimple}  >4000m² ${huge}`);
console.log(
  `  hull 分布 ${Object.entries(hullBy)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
    .join(' / ')}`
);
console.log(`  hull 样例 ${hullSample.join('  ')}`);
console.log(`  面积 p50 ${q(0.5)} / p90 ${q(0.9)} / p99 ${q(0.99)} / max ${maxArea.a.toFixed(0)}m² (${maxArea.at})`);
console.log(`  解算 ${tSites}ms`);

console.log('\n── 带体');
console.log(`  参与检查 ${segsChecked} 段  接缝误差>1e-6: ${badSeam}   最差 ${worstSeam.e.toExponential(1)} (${worstSeam.at})`);
console.log(`  弦距超长(d_a+d_b>len) ${negLen}   断面为空 ${emptySeg}   端点缺 site ${badEnd}`);
console.log(`  检查 ${tSegs}ms`);

const ok = badSeam === 0 && negLen === 0 && emptySeg === 0;
console.log(`\n${ok ? 'WATERTIGHT OK' : 'FAILED'}`);
process.exit(ok ? 0 : 1);


