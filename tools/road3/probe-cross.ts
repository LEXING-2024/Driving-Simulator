/**
 * 斑马线 / 停止线体检 v2
 *  1. 横向基准：斑马线按 ±w/2 居中，而断面是 [-R, +L] —— 奇数车道时错位多少
 *  2. 停止线：单行驶入进口只画了一半宽
 *  3. 同站不同腿的斑马线互相压住（双幅各画一遍 / 斜交）
 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
import { mouthMarkings } from "../../src/world/road3/paint3";

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);

function center(poly: number[][]): [number, number] {
  let sx = 0, sz = 0;
  for (const p of poly) { sx += p[0]; sz += p[1]; }
  return [sx / poly.length, sz / poly.length];
}
function area(poly: number[][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}

let mouths = 0;
let asym = 0, asymBig = 0, worst = { d: 0, s: '' };
let maxSpill = 0;
let onewayIn = 0, halfStop = 0, noStop = 0;
const dupPairs: string[] = [];
let dupCount = 0;
let shortStop = 0;

for (const site of sites) {
  const g: any = solveSite(t, site, trims);
  const list: any[] = g.mouths ?? [];
  const bars: { c: [number, number]; leg: number; seg: number }[] = [];
  for (const m of list) {
    mouths++;
    const L = m.half.L;
    const R = m.half.R;
    const d = Math.abs(L - R);
    if (d > 0.05) asym++;
    if (d > 0.6) {
      asymBig++;
      if (d > worst.d) worst = { d, s: `site#${site.i} seg#${m.leg.seg} ${m.leg.cls} w=${m.leg.w} l=${m.leg.lanes} L=${L.toFixed(2)} R=${R.toFixed(2)}` };
      maxSpill = Math.max(maxSpill, d / 2);
    }
    // 停止线：宽 w−0.3、厚 0.4
    const incoming = !m.leg.oneway || !m.leg.away;
    if (m.leg.oneway && incoming) {
      onewayIn++;
      const span = 0 - -m.half.R; // inb0=-R, inb1=0
      const want = m.half.L + m.half.R;
      if (span < 1.2) noStop++;
      else if (span < want - 1.0) halfStop++;
    }
    if (incoming) {
      const span = (!m.leg.oneway) ? m.half.L : (m.leg.away ? 0 : m.half.R);
      if (span > 0 && span < 3.2) shortStop++;
    }
    const mk = mouthMarkings(t, m, { cross: true });
    for (const p of mk) {
      const a = area(p);
      if (a < 3.2) bars.push({ c: center(p), leg: m.leg.id ?? 0, seg: m.leg.seg }); // 白条 ~0.45×3~5m = 1.4~2.3m²
    }
  }
  for (let i = 0; i < bars.length; i++) for (let j = i + 1; j < bars.length; j++) {
    if (bars[i].seg === bars[j].seg) continue;
    const dd = Math.hypot(bars[i].c[0] - bars[j].c[0], bars[i].c[1] - bars[j].c[1]);
    if (dd < 0.55) {
      dupCount++;
      if (dupPairs.length < 6) dupPairs.push(`site#${site.i} seg#${bars[i].seg}/seg#${bars[j].seg} 相距 ${dd.toFixed(2)}m @${bars[i].c[0].toFixed(0)},${bars[i].c[1].toFixed(0)}`);
    }
  }
}

console.log(`进口 ${mouths}`);
console.log(`左右半宽不对称 ${asym}（占比 ${(asym / mouths * 100).toFixed(1)}%），偏差 >0.6m 的 ${asymBig}（${(asymBig / mouths * 100).toFixed(1)}%）`);
console.log(`  最大半宽差 ${worst.d.toFixed(2)}m → 斑马线横向错位 ${(worst.d / 2).toFixed(2)}m  ${worst.s}`);
console.log(`单行驶入进口 ${onewayIn}：停止线只铺一半 ${halfStop}，完全没画 ${noStop}`);
console.log(`停止线窄于 3.2m 的进口 ${shortStop}`);
console.log(`不同腿的斑马线白条中心距 <0.55m（等于同一处画了两遍）的条对 ${dupCount}`);
for (const s of dupPairs) console.log('  ', s);

