import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { mergeShort } from "../../src/world/road3/merge-short";
import { narrowTwins } from "../../src/world/road3/fit3";
import { buildMedians } from "../../src/world/road3/median3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
mergeShort(t, false);
narrowTwins(t, false);
const t0 = Date.now();
const ms = buildMedians(t);
console.log(`strips=${ms.length}  ${Date.now() - t0}ms`);
const byLen = ms.map((m) => {
  let L = 0;
  for (let i = 1; i < m.pts.length; i++) L += Math.hypot(m.pts[i][0] - m.pts[i - 1][0], m.pts[i][1] - m.pts[i - 1][1]);
  return { L, half: m.half, a: m.a, b: m.b };
}).sort((x, y) => y.L - x.L);
for (const s of byLen.slice(0, 12)) console.log(`  L=${s.L.toFixed(0)} half=${s.half.toFixed(1)} #${s.a}/#${s.b}`);
const near = byLen.filter((s) => {
  const m = ms.find((q) => q.a === s.a && q.b === s.b)!;
  return m.pts.some((p: number[]) => Math.hypot(p[0] + 2684, p[1] + 1148) < 200);
});
console.log(`密老城 200m 内 ${near.length}`);
for (const s of near.slice(0, 10)) console.log(`  L=${s.L.toFixed(0)} half=${s.half.toFixed(1)} #${s.a}/#${s.b}`);

