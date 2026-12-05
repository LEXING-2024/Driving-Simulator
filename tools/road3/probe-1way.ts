/**
 * 找几个"单行驶入进口"的样例（停止线只铺半幅），给截图用。
 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);

let n = 0;
for (const site of sites) {
  const g: any = solveSite(t, site, trims);
  for (const m of g.mouths ?? []) {
    if (!m.leg.oneway || m.leg.away) continue;
    const w = m.half.L + m.half.R;
    if (w < 9) continue;
    if (!/^(trunk|primary|secondary)$/.test(m.leg.cls)) continue;
    console.log(`site#${site.i} seg#${m.leg.seg} ${m.leg.cls} ${m.leg.name || '(无名)'} w=${w.toFixed(1)} l=${m.leg.lanes} 弦心 ${m.pc[0].toFixed(0)},${m.pc[1].toFixed(0)}  # 视宽 ${(w * 4).toFixed(0)}`);
    if (++n >= 6) process.exit(0);
  }
}

