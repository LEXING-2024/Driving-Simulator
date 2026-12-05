/**
 * 同向重复腿：两条 way 是不是几乎并在一起。
 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { narrowTwins } from "../../src/world/road3/fit3";

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);

const ids = [23558, 23576, 32895, 35897, 24083, 35892];
const segs = ids.map((id) => t.segs.find((s: any) => s.id === id)).filter(Boolean);
for (const s of segs) {
  console.log(`seg#${s.id} ${s.cls} w=${s.w} l=${s.lanes} o=${s.oneway} pts=${s.pts.length} len=${s.len.toFixed(0)} 首点 ${s.pts[0][0].toFixed(0)},${s.pts[0][1].toFixed(0)} 末点 ${s.pts[s.pts.length - 1][0].toFixed(0)},${s.pts[s.pts.length - 1][1].toFixed(0)}`);
}
const dmin = (a: any, b: any): number => {
  let m = 1e9;
  for (const p of a.pts) for (const q of b.pts) m = Math.min(m, Math.hypot(p[0] - q[0], p[1] - q[1]));
  return m;
};
for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
  const d = dmin(segs[i], segs[j]);
  if (d < 40) console.log(`  #${segs[i].id} ↔ #${segs[j].id} 最近 ${d.toFixed(2)}m`);
}

