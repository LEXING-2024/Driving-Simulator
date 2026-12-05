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
const A = Number(process.env.A ?? 33029);
const B = Number(process.env.B ?? 37363);
for (const id of [A, B]) {
  const s = t.segs[id] as any;
  const p0 = s.pts[0];
  const p1 = s.pts[s.pts.length - 1];
  console.log(`#${id} ${s.cls}/${s.name || "-"} w=${s.w} lanes=${s.lanes} oneway=${s.oneway} len=${s.len.toFixed(1)} 首(${p0[0].toFixed(1)},${p0[1].toFixed(1)}) 末(${p1[0].toFixed(1)},${p1[1].toFixed(1)})`);
}
const ms = buildMedians(t).filter((m) => (m.a === A && m.b === B) || (m.a === B && m.b === A));
for (const m of ms) {
  console.log(`strip half=${m.half} pts=${m.pts.length}`);
  for (const p of m.pts) console.log(`   (${p[0].toFixed(1)},${p[1].toFixed(1)})`);
}

