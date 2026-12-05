import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const rb = t.rings.find((r: any) => r.id === 2);
for (const e of rb.entries) {
  console.log(`entry @${e.angle.toFixed(2)} w=${e.w.toFixed(1)} legs=[${e.legs.map((l: any) => `${l.c}:${l.w.toFixed(1)}`).join(", ")}]`);
}

