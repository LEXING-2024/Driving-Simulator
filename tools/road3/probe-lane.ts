import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { narrowTwins } from "../../src/world/road3/fit3";
import { mergeShort } from "../../src/world/road3/merge-short";
import { secOfSeg, laneEdges } from "../../src/world/road3/section";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
mergeShort(t, false);
narrowTwins(t, false);
const ids = (process.env.IDS ?? "10872,15479,15487,15488,15490,18271").split(",").map(Number);
for (const id of ids) {
  const s = t.segs[id] as any;
  if (!s) { console.log(`#${id} 不存在`); continue; }
  const sec = secOfSeg(s);
  console.log(
    `#${id} ${s.cls}/${s.name || "-"} w=${s.w} lanes=${s.lanes} oneway=${s.oneway} ` +
      `nIn=${sec.nIn} nOut=${sec.nOut} r3bd=${s.r3bd} r3skip=${s.r3skip} r3y=${s.r3y} ` +
      `edges=[${laneEdges(sec).map((v) => v.toFixed(2)).join(",")}]`,
  );
}

