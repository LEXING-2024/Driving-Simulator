import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { ringMarkings } from "../../src/world/road3/paint3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const rb = t.rings.find((r: any) => r.id === 2);
const mk = ringMarkings(rb);
let bad = 0, ok = 0;
for (const p of mk) {
  const h = p.length / 2;
  const A = p.slice(0, h), B = p.slice(h).reverse();
  const len = Math.hypot(A[h - 1][0] - A[0][0], A[h - 1][1] - A[0][1]);
  if (len < 3 || len > 5.5) continue;
  const ax = A[h - 1][0] - A[0][0], az = A[h - 1][1] - A[0][1];
  const mx = (A[0][0] + B[0][0]) / 2 - rb.center[0], mz = (A[0][1] + B[0][1]) / 2 - rb.center[1];
  // 切向
  const tx = -mz, tz = mx;
  const cosA = Math.abs((ax * tx + az * tz) / (Math.hypot(ax, az) * Math.hypot(tx, tz) || 1));
  const wid = Math.hypot(A[0][0] - B[0][0], A[0][1] - B[0][1]);
  if (cosA < 0.9) bad++; else ok++;
  if (bad <= 4 && cosA < 0.9) console.log(`  BAD len=${len.toFixed(2)} wid=${wid.toFixed(2)} cos=${cosA.toFixed(2)} r=${Math.hypot(mx, mz).toFixed(1)} n=${p.length}`);
}
console.log("dashes tangential ok", ok, "bad", bad);

