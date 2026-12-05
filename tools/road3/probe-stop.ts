/**
 * 单个进口的标线实测宽度：停止线在 v 方向到底铺了多宽。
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

function span(poly: number[][]): number {
  let m = 0;
  for (let i = 0; i < poly.length; i++) for (let j = i + 1; j < poly.length; j++) {
    m = Math.max(m, Math.hypot(poly[i][0] - poly[j][0], poly[i][1] - poly[j][1]));
  }
  return m;
}
function area(poly: number[][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}

for (const target of [1, 2]) {
  const site = sites.find((s: any) => s.i === target);
  if (!site) continue;
  const g: any = solveSite(t, site, trims);
  console.log(`\n== site#${target}`);
  for (const m of g.mouths ?? []) {
    const L = m.half.L, R = m.half.R;
    const mk = mouthMarkings(t, m, { cross: true });
    const rows = mk.map((p) => `A=${area(p).toFixed(2)} 对角 ${span(p).toFixed(2)}m pts=${p.length}`);
    console.log(
      ` seg#${m.leg.seg} ${m.leg.cls} w=${(L + R).toFixed(1)} L=${L.toFixed(2)} R=${R.toFixed(2)} o=${m.leg.oneway ? 1 : 0} away=${m.leg.away ? 1 : 0} → ${mk.length} 块`
    );
    for (const r of rows.slice(0, 3)) console.log('    ', r);
    if (rows.length > 3) console.log('     … 最后一块', rows[rows.length - 1]);
  }
}

