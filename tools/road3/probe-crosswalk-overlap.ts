/**
 * 斑马线白条是否压到人行道 / 岛 / 相邻进口：
 * 对每条白条取中心 + 四角，测落在 walk（人行道）/ island（岛）多边形内的点数。
 */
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

const inside = (pt: number[], poly: number[][]): boolean => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > pt[1]) !== (zj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
};
function area(poly: number[][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}
const cen = (poly: number[][]): number[] => {
  let x = 0, z = 0;
  for (const p of poly) { x += p[0]; z += p[1]; }
  return [x / poly.length, z / poly.length];
};

let bars = 0, onWalk = 0, onIsland = 0;
const samples: string[] = [];
for (const site of sites) {
  const g: any = solveSite(t, site, trims);
  const walk: number[][][] = g.walk ?? [];
  const island: number[][][] = g.islands ?? g.island ?? [];
  for (const m of g.mouths ?? []) {
    const mk = mouthMarkings(t, m, { cross: true });
    for (const p of mk) {
      const a = area(p);
      if (a > 3.2 || a < 0.8) continue; // 只数白条（~0.45×3~5m）
      bars++;
      const c = cen(p);
      if (walk.some((w: number[][]) => inside(c, w))) {
        onWalk++;
        if (samples.length < 8) samples.push(`site#${site.i} seg#${m.leg.seg} ${m.leg.cls} w=${(m.half.L + m.half.R).toFixed(1)} @${c[0].toFixed(0)},${c[1].toFixed(0)}`);
      }
      if (island.some((w: number[][]) => inside(c, w))) onIsland++;
    }
  }
}
console.log(`白条 ${bars} 根`);
console.log(`  中心落在人行道铺装上 ${onWalk}（${(onWalk / Math.max(1, bars) * 100).toFixed(2)}%）`);
console.log(`  中心落在实体岛上 ${onIsland}（${(onIsland / Math.max(1, bars) * 100).toFixed(2)}%）`);
for (const s of samples) console.log('  ', s);

