import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { refineSites } from "../../src/world/road3/sites3";
import { mergeShort } from "../../src/world/road3/merge-short";
import { narrowTwins } from "../../src/world/road3/fit3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
import { clusterSites } from "../../src/world/road3/cluster3";
import type { V2 } from "../../src/world/road3/geom";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
mergeShort(t, false);
narrowTwins(t, false);
const sites = refineSites(buildSites(t), t);
const trims = computeTrims3(t, sites);
const cl = clusterSites(t, sites);
const X = Number(process.env.X ?? -2680), Z = Number(process.env.Z ?? -1130), R = Number(process.env.R ?? 70);
const near = sites.filter((s: any) => Math.hypot(s.cx - X, s.cz - Z) < R);
const byG = new Map<number, any[]>();
for (const s of near) {
  const g = cl.of[s.i];
  const a = byG.get(g) ?? [];
  a.push(s);
  byG.set(g, a);
}
function hull(pts: V2[]): V2[] {
  const p = pts.slice().sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  const cross = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: V2[] = [], up: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}
function inside(p: V2, poly: V2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
for (const [g, list] of byG) {
  const pts: V2[] = [];
  for (const s of list) for (const nd of s.nodes) { const q = t.nodes[nd]; if (q) pts.push([q.x, q.z]); }
  const h = list.length >= 3 && pts.length >= 3 ? hull(pts) : null;
  console.log(`组 ${g}: ${list.length} 站, 节点 ${pts.length}, 凸包 ${h ? h.length + ' 点' : '-'}`);
  for (const s of list) {
    const geo = solveSite(t, s, trims);
    if (!geo.stop || !geo.ring) continue;
    for (const m of geo.mouths) {
      let innerHull = false, inner20 = false, toward = false;
      if (h && inside(m.pc, h)) innerHull = true;
      for (const s2 of list) {
        if (s2.i === s.i) continue;
        for (const nd of s2.nodes) {
          const q = t.nodes[nd];
          const d = Math.hypot(q.x - m.pc[0], q.z - m.pc[1]);
          if (d < 20) inner20 = true;
        }
        for (const nd of s2.nodes) {
          const q = t.nodes[nd];
          const dx = q.x - m.node.x, dz = q.z - m.node.z, dd = Math.hypot(dx, dz);
          const nx = m.pc[0] - m.node.x, nz = m.pc[1] - m.node.z, nl = Math.hypot(nx, nz) || 1;
          if (dd > 4 && dd <= 30 && (nx * dx + nz * dz) / (nl * dd) > 0.6) toward = true;
        }
      }
      console.log(`   site#${s.i} leg#${m.leg.i} ${m.leg.cls} w=${m.leg.w.toFixed(1)} |20m=${inner20 ? 'Y' : 'n'} hull=${innerHull ? 'Y' : 'n'} toward=${toward ? 'Y' : 'n'}`);
    }
  }
}

