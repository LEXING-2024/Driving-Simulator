import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
console.log("segs", Array.isArray(t.segs), t.segs?.length, Object.keys(t).slice(0, 12).join(","));
const rb = t.rings.find((r: any) => r.id === 2);
const c = rb.center;
const ro = rb.radius + Math.max(3.2, rb.ringWidth) / 2;
const rows: string[] = [];
for (const seg of t.segs) {
  if (!seg || seg.dead) continue;
  let dmin = 1e9;
  for (const p of seg.pts) dmin = Math.min(dmin, Math.hypot(p[0] - c[0], p[1] - c[1]));
  if (dmin > 90 || dmin < 18) continue;
  rows.push(`seg#${seg.id} ${seg.cls} w=${seg.w} ring=${seg.ring} len=${seg.len.toFixed(1)} dmin=${dmin.toFixed(2)}`);
}
console.log(rows.length);
console.log(rows.slice(0, 10).join("\n"));

