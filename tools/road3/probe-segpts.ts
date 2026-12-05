import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const s = t.segs[20661];
console.log("pts", JSON.stringify(s.pts.map((p: number[]) => [Math.round(p[0]), Math.round(p[1])])));

