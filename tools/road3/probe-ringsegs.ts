import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
for (const id of [66, 69, 4297]) {
  const s = t.segs[id];
  console.log(`seg#${s.id} ${s.cls} ${s.name || "-"} w=${s.w} layer=${s.layer} br=${s.br} tu=${s.tu} ring=${s.ring} oneway=${s.oneway} L=${s.len.toFixed(1)}`);
}
const rb = t.rings.find((r: any) => r.id === 2);
console.log("ring rec", JSON.stringify(rb));

