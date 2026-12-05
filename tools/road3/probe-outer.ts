/**
 * 环岛外缘虚线体检：交点角 vs 臂的方位角。
 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3 } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";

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
const ro = rb.radius + Math.max(3.2, rb.ringWidth) / 2;
console.log(`ring #2 center ${c[0].toFixed(1)},${c[1].toFixed(1)} radius ${rb.radius} w ${rb.ringWidth} ro ${ro.toFixed(2)}`);

// scene3 的判据：段端点落在 ro-2 内才算"进口"
const cuts: { a: number; h: number; seg: number; w: number; bend: number }[] = [];
for (const seg of t.segs) {
  if (seg.ring) continue;
  for (const rev of [false, true]) {
    const pts = rev ? [...seg.pts].reverse() : seg.pts;
    const r0 = Math.hypot(pts[0][0] - c[0], pts[0][1] - c[1]);
    if (r0 >= ro - 2) continue;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const fa = Math.hypot(a[0] - c[0], a[1] - c[1]) - ro;
      const fb = Math.hypot(b[0] - c[0], b[1] - c[1]) - ro;
      if ((fa < 0) === (fb < 0)) continue;
      const k = fa / (fa - fb);
      const px = a[0] + (b[0] - a[0]) * k;
      const pz = a[1] + (b[1] - a[1]) * k;
      const be = Math.atan2(b[1] - a[1], b[0] - a[0]);
      cuts.push({ a: Math.atan2(pz - c[1], px - c[0]), h: (seg.w / 2 + 0.9) / ro, seg: seg.id, w: seg.w, bend: be });
      break;
    }
  }
}
cuts.sort((x, y) => x.a - y.a);
console.log(`cuts ${cuts.length}:`);
for (const k of cuts) {
  console.log(`  ${(k.a * DEG).toFixed(1).padStart(7)}°  ±${(k.h * DEG).toFixed(1)}°  seg#${k.seg} w=${k.w.toFixed(1)} 臂向 ${(k.bend * DEG).toFixed(0)}°`);
}

// 相邻交点两两角度差：太近会互相吃掉（虚线段被压没）
for (let i = 0; i < cuts.length; i++) {
  const n = cuts[(i + 1) % cuts.length];
  let d = (n.a - cuts[i].a) * DEG;
  if (d < 0) d += 360;
  const span = (cuts[i].h + n.h) * DEG;
  console.log(`  间隔 ${d.toFixed(1)}°  两侧半角之和 ${span.toFixed(1)}°  ${d < span + 3 ? "<< 会连成一片" : ""}`);
}

