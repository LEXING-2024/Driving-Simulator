import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
import { sectionsOf } from "../../src/world/road3/ribbon3";
import { segMarkings } from "../../src/world/road3/paint3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);
const byLeg = new Map<number, any>();
for (const s of sites) for (const sl of s.legs) byLeg.set(sl.leg.i, s);
const seg = t.segs.find((s: any) => s.w > 13 && Math.hypot(s.pts[0][0] - 28360, s.pts[0][1] + 21130) < 200);
console.log("seg", seg.id, seg.cls, seg.w, seg.lanes, "pts", seg.pts.map((p: number[]) => p.map((v: number) => Math.round(v)).join(",")).slice(0, 3).join(" | "));
const la = byLeg.get(t.legs.find((l: any) => l.seg === seg.id && l.end === 0).i);
const lb = byLeg.get(t.legs.find((l: any) => l.seg === seg.id && l.end === 1).i);
const ga = solveSite(t, la, trims), gb = solveSite(t, lb, trims);
const secs = sectionsOf(t, seg, ga.mouths.find((m: any) => m.leg.seg === seg.id && m.leg.end === 0), gb.mouths.find((m: any) => m.leg.seg === seg.id && m.leg.end === 1), 2);
const mk = segMarkings(t, seg, secs);
console.log("polys", mk.length, "sec0 dir", secs[0].dir.map((v: number) => v.toFixed(3)).join(","));
let n = 0;
for (const p of mk) {
  const h = p.length / 2;
  const A = p.slice(0, h);
  const B = p.slice(h).reverse();
  const len = Math.hypot(A[h - 1][0] - A[0][0], A[h - 1][1] - A[0][1]);
  if (len > 3.2 && len < 4.6 && n < 5) {
    const ax = A[h - 1][0] - A[0][0], az = A[h - 1][1] - A[0][1];
    const ang = (Math.atan2(az, ax) * 180) / Math.PI;
    const wid = Math.hypot(A[0][0] - B[0][0], A[0][1] - B[0][1]);
    console.log(`  dash len=${len.toFixed(2)} wid=${wid.toFixed(3)} ang=${ang.toFixed(1)} npts=${p.length}`);
    n++;
  }
}

