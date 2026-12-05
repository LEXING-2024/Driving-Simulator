/**
 * 逐进口核对环外缘：每个 cut 的角度跨度里到底有几个短划、总长多少，
 * 以及有没有长实线弧压在这个跨度上（那就是"连接处还是实线"）。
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
const box: [number, number, number, number] = [c[0] - 150, c[1] - 150, c[0] + 150, c[1] + 150];
const sc: any = buildScene3(t, sites, trims, box, { paint: true, walk: true }, cache);

const DEG = 180 / Math.PI;
const w = Math.max(3.2, rb.ringWidth);
const ro = rb.radius + w / 2;
const rr = ro - 0.3;

// 与 scene3 同一套 cuts
const cuts: { a: number; h: number; seg: number }[] = [];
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
      cuts.push({ a: Math.atan2(pz - c[1], px - c[0]), h: (seg.w / 2 + 0.9) / ro, seg: seg.id });
      break;
    }
  }
}

interface P { mid: number; from: number; to: number; len: number; n: number }
const polys: P[] = [];
for (const poly of sc.paint as number[][][]) {
  let r0 = 1e9, r1 = -1e9;
  let sx = 0, sz = 0;
  let amin = 9, amax = -9;
  for (const p of poly) {
    const dx = p[0] - c[0], dz = p[1] - c[1];
    const r = Math.hypot(dx, dz);
    r0 = Math.min(r0, r); r1 = Math.max(r1, r);
    sx += dx; sz += dz;
    const a = Math.atan2(dz, dx);
    if (amin === 9) amin = amax = a;
    else {
      // 解卷到与 amin 最近的等价角
      let d = a - amin;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      amin = Math.min(amin, amin + d);
      amax = Math.max(amax, amin + d);
    }
  }
  if (r0 < rr - 1.2 || r1 > rr + 1.2) continue;
  const mid = Math.atan2(sz, sx);
  const span = Math.abs(amax - amin);
  polys.push({ mid, from: amin, to: amax, len: span * rr, n: poly.length });
}
console.log(`外缘圆 rr=${rr.toFixed(2)} 命中 ${polys.length} 个多边形`);

for (const k of cuts) {
  let n = 0, sum = 0, longest = 0;
  for (const p of polys) {
    let d = Math.abs(p.mid - k.a) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    if (d <= k.h) {
      n++;
      sum += Math.min(p.len, 2.2);
      longest = Math.max(longest, p.len);
    }
  }
  const arc = 2 * k.h * rr;
  console.log(
    `cut ${(k.a * DEG).toFixed(1).padStart(6)}° ±${(k.h * DEG).toFixed(1)}° seg#${k.seg}  跨度 ${arc.toFixed(1)}m → 碎块 ${n} 个，短划合计 ${sum.toFixed(1)}m（${(sum / arc * 100).toFixed(0)}% 覆盖），最长一块 ${longest.toFixed(1)}m`
  );
}

