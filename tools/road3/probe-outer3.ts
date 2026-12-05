/**
 * 直接体检 ringOuterEdge()：打印它输出的每一段（极角区间 + 弧长），
 * 用环形解卷（跨 ±180 不误判）。
 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3 } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
import { ringOuterEdge } from "../../src/world/road3/paint3";

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
computeTrims3(t, sites);

const DEG = 180 / Math.PI;
const rb = t.rings.find((r: any) => r.id === 2);
const c: [number, number] = [rb.center[0], rb.center[1]];
const w = Math.max(3.2, rb.ringWidth);
const ro = rb.radius + w / 2;
const rr = ro - 0.3;

const same = t.rings.filter((r: any) => Math.hypot(r.center[0] - c[0], r.center[1] - c[1]) < 1);
console.log(`同心环 ${same.length} 个:`, same.map((r: any) => `#${r.id} r=${r.radius} w=${r.ringWidth}`).join(' '));

// 与 scene3 同一套判据
const cuts: { a: number; h: number }[] = [];
for (const seg of t.segs) {
  if (seg.ring) continue;
  for (const rev of [false, true]) {
    const pts = rev ? [...seg.pts].reverse() : seg.pts;
    if (Math.hypot(pts[0][0] - c[0], pts[0][1] - c[1]) >= ro - 2) continue;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const fa = Math.hypot(a[0] - c[0], a[1] - c[1]) - ro;
      const fb = Math.hypot(b[0] - c[0], b[1] - c[1]) - ro;
      if ((fa < 0) === (fb < 0)) continue;
      const k = fa / (fa - fb);
      const px = a[0] + (b[0] - a[0]) * k, pz = a[1] + (b[1] - a[1]) * k;
      cuts.push({ a: Math.atan2(pz - c[1], px - c[0]), h: (seg.w / 2 + 0.9) / ro });
      break;
    }
  }
}
cuts.sort((x, y) => x.a - y.a);
console.log(`cuts ${cuts.length}:`, cuts.map((k) => `${(k.a * DEG).toFixed(1)}±${(k.h * DEG).toFixed(1)}`).join('  '));

const out = ringOuterEdge(rb, cuts);
console.log(`ringOuterEdge 输出 ${out.length} 段`);
/** 多边形顶点的极角区间（解卷） */
function span(poly: number[][]): { from: number; to: number } {
  const as = poly.map((p) => Math.atan2(p[1] - c[1], p[0] - c[0]));
  let best = 0, cut = 0;
  for (let i = 0; i < as.length; i++) {
    const d = Math.abs(as[(i + 1) % as.length] - as[i]);
    if (d > best) { best = d; cut = i; }
  }
  const seq: number[] = [];
  for (let k = 0; k < as.length; k++) seq.push(as[(cut + 1 + k) % as.length]);
  let acc = seq[0];
  for (let k = 0; k < seq.length; k++) {
    let d = seq[k] - acc;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    acc += d;
    seq[k] = acc;
  }
  return { from: seq[0], to: seq[seq.length - 1] };
}
const rows = out.map((p) => {
  const s = span(p);
  return { f: s.from * DEG, t: s.to * DEG, len: Math.abs(s.to - s.from) * rr, n: p.length };
});
rows.sort((x, y) => x.f - y.f);
let total = 0, dash = 0;
for (const r of rows) {
  total += r.len;
  if (r.len < 3.5) dash += r.len;
  console.log(`  ${r.f.toFixed(1).padStart(7)}° → ${r.t.toFixed(1).padStart(7)}°  ${r.len.toFixed(2).padStart(6)}m  pts=${r.n}${r.len >= 3.5 ? '   ← 实线' : ''}`);
}
console.log(`总弧长 ${total.toFixed(1)}m / 整圈 ${(2 * Math.PI * rr).toFixed(1)}m，其中短划 ${dash.toFixed(1)}m`);

