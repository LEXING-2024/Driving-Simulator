import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { narrowTwins } from "../../src/world/road3/fit3";
import { mergeShort } from "../../src/world/road3/merge-short";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
mergeShort(t, false);
narrowTwins(t, false);
const id = Number(process.env.ID ?? 10872);
const a = t.segs[id] as any;
const dirOf = (s: any) => {
  const p = s.pts, q = p[p.length - 1];
  return Math.atan2(q[1] - p[0][1], q[0][0] - p[0][0]);
};
console.log(`#${id} ${a.name} dir=${(dirOf(a) * 180 / Math.PI).toFixed(1)}° oneway=${a.oneway} lanes=${a.lanes} w=${a.w}`);
const near: string[] = [];
for (const s of t.segs as any[]) {
  if (s.id === id || s.dead) continue;
  let best = Infinity;
  for (const p of s.pts) for (const q of a.pts) {
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best) best = d;
  }
  if (best < 40) {
    let da = Math.abs(dirOf(s) - dirOf(a)) % Math.PI;
    if (da > Math.PI / 2) da = Math.PI - da;
    near.push(`  #${s.id} ${s.cls}/${s.name || "-"} w=${s.w.toFixed(1)} lanes=${s.lanes} oneway=${s.oneway} d=${best.toFixed(1)} dAng=${(da * 180 / Math.PI).toFixed(0)} r3bd=${s.r3bd ?? "-"}`);
  }
}
console.log("40m 内近邻 " + near.length);
for (const s of near.slice(0, 12)) console.log(s);

