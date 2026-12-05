/* 查某个坐标附近"小块白斑"的来源：逐个 mouth 打印其标线多边形的包围盒尺寸 */
import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
import { narrowTwins } from "../../src/world/road3/fit3";
import { mouthMarkings } from "../../src/world/road3/paint3";

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
narrowTwins(t);
const sites = refineSites(buildSites(t), t) as any[];
const trims = computeTrims3(t, sites);

const PX = Number(process.argv[2] ?? 32782);
const PZ = Number(process.argv[3] ?? -18943);

for (const s of sites) {
  const dd = Math.hypot(s.cx - PX, s.cz - PZ);
  if (dd > 70) continue;
  console.log(`\n=== site id=${s.i} kind=${s.kind} legs=${s.legs.length} at ${s.cx.toFixed(1)},${s.cz.toFixed(1)} d=${dd.toFixed(1)}`);
  const g = solveSite(t, s, trims) as any;
  for (const m of g.mouths) {
    const qs = mouthMarkings(t, m);
    const info = qs.map((q: number[][]) => {
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (const p of q) {
        x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
        z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
      }
      return `${(x1 - x0).toFixed(1)}x${(z1 - z0).toFixed(1)}@${((x0 + x1) / 2).toFixed(0)},${((z0 + z1) / 2).toFixed(0)}`;
    });
    console.log(
      ` leg seg#${m.leg.seg.id} end=${m.leg.end} d=${m.d.toFixed(1)} half=${m.half.L.toFixed(1)}/${m.half.R.toFixed(1)} o=${m.leg.oneway ? 1 : 0} away=${m.leg.away ? 1 : 0} cls=${m.leg.cls} polys=${qs.length}`,
    );
    if (info.length) console.log("   " + info.join("  "));
  }
}

