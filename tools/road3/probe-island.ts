import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3 } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
import { buildScene3, makeCache } from "../../src/world/road3/scene3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);
const cache = makeCache(sites);
const rb = t.rings.find((r: any) => r.id === 2);
const c = rb.center, ri = Math.max(2, rb.radius - Math.max(3.2, rb.ringWidth) / 2);
const box: [number, number, number, number] = [c[0] - 140, c[1] - 140, c[0] + 140, c[1] + 140];
const sc: any = buildScene3(t, sites, trims, box, { paint: true, walk: true }, cache);
const near = (p: number[]): number => Math.hypot(p[0] - c[0], p[1] - c[1]);
for (const k of ["road", "face", "walk", "island", "paint", "paintY"]) {
  const arr = sc[k] as number[][][];
  if (!arr) continue;
  let hit = 0;
  const ex: string[] = [];
  for (const poly of arr) {
    let inside = 0;
    for (const p of poly) if (near(p) < ri - 0.5) inside++;
    if (inside > 1) {
      hit++;
      if (ex.length < 4) ex.push(`pts=${poly.length} in=${inside} x${Math.round(Math.min(...poly.map((q) => q[0])))}..${Math.round(Math.max(...poly.map((q) => q[0])))}`);
    }
  }
  console.log(`${k}: ${arr.length} 个, 岛内 ${hit}  ${ex.join(" | ")}`);
}

