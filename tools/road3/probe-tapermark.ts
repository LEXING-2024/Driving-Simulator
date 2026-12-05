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
const seg = t.segs[20661];
const la = byLeg.get(t.legs.find((l: any) => l.seg === 20661 && l.end === 0).i);
const lb = byLeg.get(t.legs.find((l: any) => l.seg === 20661 && l.end === 1).i);
const ga = solveSite(t, la, trims), gb = solveSite(t, lb, trims);
const ma = ga.mouths.find((m: any) => m.leg.seg === 20661 && m.leg.end === 0);
const mb = gb.mouths.find((m: any) => m.leg.seg === 20661 && m.leg.end === 1);
const secs = sectionsOf(t, seg, ma, mb, 2);
console.log("secs", secs.length, "s0", secs[0].s, "hL/hR", secs[0].hL.toFixed(2), secs[0].hR.toFixed(2), "last h", secs[secs.length - 1].hL.toFixed(2));
const mk = segMarkings(t, seg, secs);
console.log("marking polys", mk.length);
for (const p of mk.slice(0, 6)) {
  const xs = p.map((q: number[]) => q[0]), zs = p.map((q: number[]) => q[1]);
  console.log(`  bbox ${(Math.max(...xs) - Math.min(...xs)).toFixed(1)}x${(Math.max(...zs) - Math.min(...zs)).toFixed(1)} pts=${p.length}`);
}

