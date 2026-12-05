import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const rb = t.rings.find((r: any) => r.id === 2);
const ro = rb.radius + rb.ringWidth / 2;
let sum = 0;
for (const e of rb.entries) {
  const g = Math.min(0.2, (e.w / 2) / ro + 0.015);
  sum += 2 * g;
  console.log(`entry @${e.angle.toFixed(2)} w=${e.w.toFixed(1)} halfGap=${g.toFixed(3)}rad (${((g * 180) / Math.PI).toFixed(1)}°)`);
}
console.log(`断口合计 ${((sum / (2 * Math.PI)) * 100).toFixed(0)}% 周长`);

