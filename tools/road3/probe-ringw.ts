import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { ringMarkings } from "../../src/world/road3/paint3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const rb = t.rings.find((r: any) => r.id === 2);
console.log("ring", rb.id, "center", rb.center.map((v: number) => v.toFixed(1)).join(","), "radius", rb.radius, "ringWidth", rb.ringWidth.toFixed(2), "w", rb.w);
const mk = ringMarkings(rb, []);
console.log("polys", mk.length);
const bins = new Map<string, number>();
for (const p of mk) {
  let sx = 0, sz = 0;
  for (const q of p) { sx += q[0]; sz += q[1]; }
  const cx = sx / p.length, cz = sz / p.length;
  const r = Math.hypot(cx - rb.center[0], cz - rb.center[1]);
  const k = r.toFixed(2);
  bins.set(k, (bins.get(k) ?? 0) + 1);
}
console.log([...bins.entries()].sort((a, b) => +a[0] - +b[0]).map(([k, v]) => `r=${k}:${v}`).join("  "));

