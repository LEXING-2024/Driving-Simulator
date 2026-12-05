/**
 * 双幅斑马线错位（正确判据）：
 * 两条腿的**弦方向**近似平行、方向相反、弦心横向相距 2~20m → 同一处过街。
 * 错位 = 弦心连线在**路轴**上的投影。
 */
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

const nz = (a: number, b: number): [number, number] => {
  const d = Math.hypot(a, b) || 1;
  return [a / d, b / d];
};

let pairs = 0, stag15 = 0, stag30 = 0, worst = { d: 0, s: '' };
const hist = [0, 0, 0, 0, 0];
for (const site of sites) {
  const g: any = solveSite(t, site, trims);
  const list: any[] = g.mouths ?? [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const A = list[i], B = list[j];
    const ua = nz(A.PL[0] - A.PR[0], A.PL[1] - A.PR[1]);
    const ub = nz(B.PL[0] - B.PR[0], B.PL[1] - B.PR[1]);
    const par = Math.abs(ua[0] * ub[0] + ua[1] * ub[1]);
    if (par < 0.97) continue;
    const dot = A.dir[0] * B.dir[0] + A.dir[1] * B.dir[1];
    if (dot < 0.9) continue;
    const dx = B.pc[0] - A.pc[0];
    const dz = B.pc[1] - A.pc[1];
    const lateral = Math.abs(dx * ua[0] + dz * ua[1]);
    if (lateral < 2 || lateral > 20) continue;
    pairs++;
    const along = Math.abs(dx * A.dir[0] + dz * A.dir[1]);
    if (along > 1.5) stag15++;
    if (along > 3.0) stag30++;
    if (along > worst.d) worst = { d: along, s: `site#${site.i} seg#${A.leg.seg}/${B.leg.seg} 横向 ${lateral.toFixed(1)}m` };
    hist[Math.min(4, Math.floor(along / 1.5))]++;
  }
}
console.log(`同一处过街的成对进口 ${pairs}`);
console.log(`  错位 >1.5m：${stag15}（${(stag15 / Math.max(1, pairs) * 100).toFixed(1)}%），>3m：${stag30}`);
console.log(`  分布 0~1.5=${hist[0]} 1.5~3=${hist[1]} 3~4.5=${hist[2]} 4.5~6=${hist[3]} >6=${hist[4]}`);
console.log(`  最差 ${worst.d.toFixed(2)}m  ${worst.s}`);

