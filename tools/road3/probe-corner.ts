/** 找「直角弯」：段内折点 / 2 腿节点的转角 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';

const R = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(R, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(R, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp);

const ang = (a: number[], b: number[]): number => {
  const la = Math.hypot(a[0], a[1]);
  const lb = Math.hypot(b[0], b[1]);
  if (la < 1e-6 || lb < 1e-6) return 0;
  const d = (a[0] * b[0] + a[1] * b[1]) / (la * lb);
  return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
};

// 1) 段内折点（60~130° 才是真的直角弯，180° 是重复点/发卡）
const inner: { id: number; deg: number; at: number[]; cls: string; w: number }[] = [];
for (const s of t.segs as any[]) {
  if (s.ring || s.pts.length < 3) continue;
  for (let i = 1; i < s.pts.length - 1; i++) {
    let d0 = 0; for (let k = 1; k <= i; k++) d0 += Math.hypot(s.pts[k][0]-s.pts[k-1][0], s.pts[k][1]-s.pts[k-1][1]);
    let d1 = 0; for (let k = i+1; k < s.pts.length; k++) d1 += Math.hypot(s.pts[k][0]-s.pts[k-1][0], s.pts[k][1]-s.pts[k-1][1]);
    if (d0 < 18 || d1 < 18) continue;
    const a = [s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1]];
    const b = [s.pts[i + 1][0] - s.pts[i][0], s.pts[i + 1][1] - s.pts[i][1]];
    if (Math.hypot(a[0], a[1]) < 5 || Math.hypot(b[0], b[1]) < 5) continue;
    const deg = Math.round(ang(a, b));
    if (deg > 55 && deg < 125) inner.push({ id: s.id, deg, at: s.pts[i], cls: s.cls, w: s.w });
  }
}
inner.sort((p, q) => q.w - p.w || q.deg - p.deg);
console.log(`段内直角弯 ${inner.length} 个（55~125°，两侧都有 ≥5m 直段）`);
for (const r of inner.slice(0, 10)) console.log(`  #${r.id} ${r.cls} w=${r.w} 转${r.deg}° @${r.at[0].toFixed(0)},${r.at[1].toFixed(0)}`);

// 2) 2 腿节点的转角（两腿方向夹角）
const sites = buildSites(t);
const pass: { i: number; deg: number; at: number[]; a: string; b: string; w: number }[] = [];
for (const s of sites as any[]) {
  if (s.legs.length !== 2) continue;
  const [p, q] = s.legs;
  const turn = 180 - ang([p.leg.dir[0], p.leg.dir[1]], [q.leg.dir[0], q.leg.dir[1]]);
  if (turn > 55 && turn < 125) {
    const nd = t.nodes[s.nodes[0] as number] as any;
    pass.push({ i: s.i, deg: Math.round(turn), at: [nd.x, nd.z], a: p.leg.cls, b: q.leg.cls, w: Math.max(p.leg.w, q.leg.w) });
  }
}
pass.sort((x, y) => y.w - x.w);
console.log(`2 腿节点直角弯 ${pass.length} 个`);
for (const r of pass.slice(0, 10)) console.log(`  site#${r.i} ${r.a}/${r.b} w=${r.w} 转${r.deg}° @${r.at[0].toFixed(0)},${r.at[1].toFixed(0)}`);


