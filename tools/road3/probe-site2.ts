/**
 * 按坐标找站，打印它的腿构成（乱的那个综合体）。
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
const trims = computeTrims3(t, sites);
void trims;

const DEG = 180 / Math.PI;
const near = sites
  .map((s: any) => ({ s, d: Math.hypot(s.cx - 7944.9, s.cz - 29216.8) }))
  .filter((o: any) => o.d < 40)
  .sort((a: any, b: any) => a.d - b.d);
console.log(`附近 ${near.length} 个站`);
for (const { s, d } of near.slice(0, 6)) {
  console.log(` site id=${s.i} kind=${s.kind} legs=${s.legs.length} nodes=${s.nodes.length} @${s.cx.toFixed(0)},${s.cz.toFixed(0)} 距 ${d.toFixed(1)}m`);
  for (const sl of s.legs) {
    const L = sl.leg;
    console.log(`   seg#${L.seg} ${L.cls.padEnd(14)} w=${L.w.toFixed(1)} l=${L.lanes} o=${L.oneway ? 1 : 0} away=${L.away ? 1 : 0} bearing=${(Math.atan2(L.dir[0], -L.dir[1]) * DEG).toFixed(0)}°`);
  }
  const ds: number[] = s.legs.map((sl: any) => trims.get(sl.leg.i) ?? -1);
  console.log(`   trims:`, ds.map((v: number) => v.toFixed(1)).join(' '));
}

