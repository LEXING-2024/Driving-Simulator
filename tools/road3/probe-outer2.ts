/**
 * 环岛外缘实/虚分段体检：把落在 r≈rr 圆上的标线按角度排序打印，
 * 量出每段（虚线短划 / 实线段）的弧长，并标出重叠、几乎零长的碎片。
 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3 } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
import { buildScene3, makeCache } from "../../src/world/road3/scene3";

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);
const cache = makeCache(sites);
const rb = t.rings.find((r: any) => r.id === 2);
const c: [number, number] = [rb.center[0], rb.center[1]];
const box: [number, number, number, number] = [c[0] - 140, c[1] - 140, c[0] + 140, c[1] + 140];
const sc: any = buildScene3(t, sites, trims, box, { paint: true, walk: true }, cache);

const DEG = 180 / Math.PI;
const w = Math.max(3.2, rb.ringWidth);
const rr = rb.radius + w / 2 - 0.3;

const rows: { a0: number; a1: number; r: number; n: number; a: number }[] = [];
for (const poly of sc.paint as number[][][]) {
  let r0 = 1e9, r1 = -1e9, amin = 9, amax = -9;
  for (const p of poly) {
    const dx = p[0] - c[0], dz = p[1] - c[1];
    const r = Math.hypot(dx, dz);
    r0 = Math.min(r0, r); r1 = Math.max(r1, r);
    const a = Math.atan2(dz, dx) * DEG;
    if (a < amin) amin = a;
    if (a > amax) amax = a;
  }
  if (r0 < rr - 1.6 || r1 > rr + 1.6) continue;
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    area += p[0] * q[1] - q[0] * p[1];
  }
  rows.push({ a0: amin, a1: amax, r: (r0 + r1) / 2, n: poly.length, a: Math.abs(area) / 2 });
}
// 跨 ±180 的段：角度跨度 > 90 说明跨了接缝
rows.sort((x, y) => x.a0 - y.a0);
console.log(`外缘圆 rr=${rr.toFixed(2)} 上的标线 ${rows.length} 段（2m 短划 = ${(2 / rr * DEG).toFixed(2)}°）`);
let solid = 0;
for (const e of rows) {
  const span = ((e.a1 - e.a0 + 540) % 360) - 180;
  const len = Math.abs(span) * (Math.PI / 180) * rr;
  if (len > 5) solid += len;
  console.log(`  ${e.a0.toFixed(1).padStart(7)}°→${e.a1.toFixed(1).padStart(7)}°  ${len.toFixed(2).padStart(6)}m  r=${e.r.toFixed(2)} pts=${e.n}`);
}
console.log(`>5m 的长段总弧长 ${solid.toFixed(1)}m（剩下是短划）`);

