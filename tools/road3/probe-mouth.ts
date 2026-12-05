import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);
const rb = t.rings.find((r: any) => r.id === 2);
const c = rb.center;
const ro = rb.radius + Math.max(3.2, rb.ringWidth) / 2;
const ri = rb.radius - Math.max(3.2, rb.ringWidth) / 2;
console.log(`ring c=${c[0].toFixed(1)},${c[1].toFixed(1)} radius=${rb.radius} w=${rb.ringWidth} ri=${ri.toFixed(1)} ro=${ro.toFixed(1)}`);
const si = sites.findIndex((s: any) => s.kind === "ring" && s.ring === 2);
const g: any = solveSite(t, sites[si], trims);
console.log(`site#${si} kind=${g.site.kind} mouths=${g.mouths.length} collars=${g.collars.length}`);
for (const m of g.mouths) {
  const rc = Math.hypot(m.pc[0] - c[0], m.pc[1] - c[1]);
  const w = Math.hypot(m.PL[0] - m.PR[0], m.PL[1] - m.PR[1]);
  console.log(
    `mouth leg=${m.leg.i} seg=${m.leg.seg} cls=${m.leg.cls} d=${m.d.toFixed(2)} |pc-c|=${rc.toFixed(2)} chordW=${w.toFixed(2)} ro-|pc|=${(ro - rc).toFixed(2)} halfL=${m.half.L.toFixed(2)} halfR=${m.half.R.toFixed(2)}`,
  );
}

