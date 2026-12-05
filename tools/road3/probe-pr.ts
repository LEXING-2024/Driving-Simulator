import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { profiles3 } from "../../src/world/road3/section";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const P = profiles3(t);
for (const id of [20661]) {
  const pr = P.get(id) as any;
  console.log(`seg#${id} len=${pr.len.toFixed(1)} ta=${pr.ta.toFixed(1)} tb=${pr.tb.toFixed(1)} taLane=${pr.taLane} tbLane=${pr.tbLane} a=${pr.a.L.toFixed(1)}/${pr.a.R.toFixed(1)} b=${pr.b.L.toFixed(1)}/${pr.b.R.toFixed(1)}`);
}

