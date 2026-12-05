/**
 * 乱的那个综合体到底由什么腿组成。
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

const DEG = 180 / Math.PI;
for (const id of [19296, 13]) {
  const s = sites.find((q: any) => q.i === id);
  if (!s) { console.log(`site#${id} 不在 refine 结果里`); continue; }
  const g: any = solveSite(t, s, trims);
  console.log(`\n== site#${id} kind=${s.kind} legs=${s.legs.length} nodes=${s.nodes.length} faces=${(g.faces ?? []).length} fallback=${g.fallback} stop=${g.stop} ring=${g.ring ? 'y' : 'n'}`);
  for (const m of g.mouths) {
    console.log(
      `  seg#${m.leg.seg} ${m.leg.cls.padEnd(14)} ${(m.leg.name || '(无名)').slice(0, 10).padEnd(10)} w=${(m.half.L + m.half.R).toFixed(1).padStart(5)} l=${m.leg.lanes} o=${m.leg.oneway ? 1 : 0} away=${m.leg.away ? 1 : 0} d=${m.d.toFixed(1).padStart(5)} 弦心 ${m.pc[0].toFixed(0)},${m.pc[1].toFixed(0)} bearing=${(Math.atan2(m.dir[0], -m.dir[1]) * DEG).toFixed(0)}°`
    );
  }
  // 相邻弦的夹角
  const ms = g.mouths;
  for (let i = 0; i < ms.length; i++) {
    const a = ms[i], b = ms[(i + 1) % ms.length];
    const ang = Math.abs(Math.atan2(a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0], a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1])) * DEG;
    const gap = Math.hypot(a.pc[0] - b.pc[0], a.pc[1] - b.pc[1]);
    console.log(`  相邻 ${i}->${(i + 1) % ms.length} 夹角 ${ang.toFixed(0)}°  弦心距 ${gap.toFixed(1)}m`);
  }
}

