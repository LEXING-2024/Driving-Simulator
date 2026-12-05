/**
 * 新判据的影响面：多少站/多少口会被撤掉斑马线。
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

let j = 0, complexSite = 0, legsTotal = 0, complexLegs = 0;
let multi = 0, multiLegs = 0;
for (const s of sites) {
  if (s.kind !== 'junction') continue;
  j++;
  legsTotal += s.legs.length;
  if (s.nodes.length >= 2) {
    multi++;
    multiLegs += s.legs.length;
  }
  if (s.nodes.length >= 2 && s.legs.length >= 5) {
    complexSite++;
    complexLegs += s.legs.length;
  }
}
console.log(`junction 站 ${j}；多节点站 ${multi}（腿 ${multiLegs}）`);
console.log(`  其中「多节点 + ≥5 腿」综合体现 ${complexSite} 个，腿 ${complexLegs} 条 —— 这些不再画斑马线`);
console.log(`  占比：${(complexLegs / Math.max(1, legsTotal) * 100).toFixed(1)}% 的进口`);

