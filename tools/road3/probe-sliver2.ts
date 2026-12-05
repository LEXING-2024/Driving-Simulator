import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3 } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
import { ringMarkings, mouthMarkings, segMarkings } from "../../src/world/road3/paint3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
computeTrims3(t, sites);
const rb = t.rings.find((r: any) => r.id === 2);
const TGT: [number, number] = [28272.5, -21159];

function bb(poly: number[][]): [number, number, number, number] {
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const p of poly) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  return [x0, z0, x1, z1];
}
const inTgt = (poly: number[][]): boolean => {
  const b = bb(poly);
  return b[0] <= TGT[0] + 0.3 && b[2] >= TGT[0] - 0.3 && b[1] <= TGT[1] + 0.3 && b[3] >= TGT[1] - 0.3;
};

const rm = ringMarkings(rb);
console.log(`ringMarkings ${rm.length} 个，命中目标 ${rm.filter(inTgt).length}`);
for (const p of rm.filter(inTgt).slice(0, 4)) console.log("  ring", bb(p).map((v) => v.toFixed(2)).join(","));

// 环岛 5 个进口的 mouth
const g = (t as any).rings.find((r: any) => r.id === 2);
const siteI = sites.findIndex((s: any) => s.kind === "ring" && s.ring === 2);
console.log("ring site idx", siteI);
const sg: any = sites[siteI];
console.log("site keys", Object.keys(sg).join(","));

