import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { centerAt } from "../../src/world/road3/junction3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const sites = refineSites(buildSites(t), t) as any[];
const s80 = sites.find((s) => s.i === 80);
const rb = t.rings.find((r: any) => r.id === s80.ring);
const ro = rb.radius + Math.max(3.2, rb.ringWidth) / 2;
console.log("ring center", rb.center, "radius", rb.radius, "w", rb.ringWidth, "ro", ro.toFixed(2));
for (const sl of s80.legs) {
  const out: string[] = [];
  for (const s of [0, 2, 5, 10, 20, 30, 40, 60]) {
    const c = centerAt(t, sl.leg, s);
    out.push(`${s}:${Math.hypot(c.p[0] - rb.center[0], c.p[1] - rb.center[1]).toFixed(1)}`);
  }
  console.log(`leg#${sl.leg.i} end=${sl.leg.end} seg#${sl.leg.seg} r(s)=`, out.join(" "));
}

