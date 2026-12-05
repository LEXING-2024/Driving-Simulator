import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const X = Number(process.env.X ?? 4525), Z = Number(process.env.Z ?? -9625);
let best: any = null, bd = Infinity;
for (const s of t.segs) for (const p of s.pts) { const d = Math.hypot(p[0]-X, p[1]-Z); if (d < bd) { bd = d; best = s; } }
console.log("最近 seg", best.id, best.cls, best.name, "w", best.w, "L", best.len, "pts", best.pts.length, "d", bd.toFixed(1));
const near = t.segs.filter((s: any) => s.pts.some((p: number[]) => Math.hypot(p[0]-X, p[1]-Z) < 60));
console.log("60m 内 segs", near.length);
for (const s of near.slice(0, 30)) console.log(" ", s.id, s.cls, s.name || "-", "w=" + s.w.toFixed(1), "L=" + s.len.toFixed(1), "pts=" + s.pts.length);

