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
const c = [rb.center[0], rb.center[1]] as [number, number];
const box: [number, number, number, number] = [c[0] - 140, c[1] - 140, c[0] + 140, c[1] + 140];
const sc: any = buildScene3(t, sites, trims, box, { paint: true, walk: true }, cache);
const ringW = Math.max(3.2, rb.ringWidth);
const ri = rb.radius - ringW / 2;
const ro = rb.radius + ringW / 2;

function area(poly: number[][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}
function bb(poly: number[][]): [number, number, number, number] {
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const p of poly) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  return [x0, z0, x1, z1];
}

// 环带附近（ri-2 .. ro+2）里所有小面积标线多边形
const list: { k: string; a: number; r: number; d: string }[] = [];
for (const k of ["paint", "paintY"]) {
  const arr = sc[k] as number[][][];
  if (!arr) continue;
  for (const poly of arr) {
    const b = bb(poly);
    const cx = (b[0] + b[2]) / 2, cz = (b[1] + b[3]) / 2;
    const rc = Math.hypot(cx - c[0], cz - c[1]);
    if (rc < ri - 3 || rc > ro + 4) continue;
    const a = area(poly);
    if (a > 6) continue;
    list.push({ k, a, r: rc, d: `pts=${poly.length} x${b[0].toFixed(1)}..${b[2].toFixed(1)} z${b[1].toFixed(1)}..${b[3].toFixed(1)}` });
  }
}
list.sort((p, q) => p.a - q.a);
console.log(`环带内小多边形 ${list.length} 个：`);
for (const e of list.slice(0, 20)) console.log(`  ${e.k} A=${e.a.toFixed(2)}m² r=${e.r.toFixed(1)} ${e.d}`);

// 全部标线里 <1.2m² 的碎片总数（看是否普遍）
let tiny = 0;
for (const k of ["paint", "paintY"]) {
  const arr = sc[k] as number[][][];
  if (!arr) continue;
  for (const poly of arr) if (area(poly) < 1.2) tiny++;
}
console.log(`全图 <1.2m² 标线碎片：${tiny} 个 / paint=${sc.paint.length} paintY=${sc.paintY?.length ?? 0}`);

