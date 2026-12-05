import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { profiles3, secAt } from "../../src/world/road3/section";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const P = profiles3(t);
let n = 0;
for (const [id, pr] of P) {
  const a = secAt(pr, 0), b = secAt(pr, pr.len);
  const ta = Math.abs(a.L + a.R - (b.L + b.R));
  if (ta > 0.9 && pr.len > 40) {
    const seg = t.segs[id];
    const mid = seg.pts[Math.floor(seg.pts.length / 2)];
    console.log(`seg#${id} ${seg.cls} ${seg.name || "-"} w ${(a.L + a.R).toFixed(1)}→${(b.L + b.R).toFixed(1)} ta=${pr.ta.toFixed(1)}  L=${pr.len.toFixed(0)} @(${mid[0].toFixed(0)},${mid[1].toFixed(0)})`);
    if (++n > 7) break;
  }
}


