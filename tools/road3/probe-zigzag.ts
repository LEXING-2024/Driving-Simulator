/** 全图找"锯齿/楼梯"：一条 seg 内出现 ≥2 次「方向交替」的急折（|转角|>45°）。
 *  用法：node tools/road2-run.mjs tools/road3/probe-zigzag.ts  （可选 W=框宽 X= Z= 只看一框） */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp) as any;
const X = process.env.X ? Number(process.env.X) : null;
const Z = process.env.Z ? Number(process.env.Z) : null;
const W = Number(process.env.W ?? 0);

let hits = 0;
const byCls: Record<string, number> = {};
for (const s of t.segs as any[]) {
  if (X !== null && Z !== null && W > 0) {
    let dmin = Infinity;
    for (const p of s.pts) dmin = Math.min(dmin, Math.hypot(p[0] - X, p[1] - Z));
    if (dmin > W) continue;
  }
  let prev = 0;
  let alt = 0;
  let maxT = 0;
  let at = -1;
  for (let i = 1; i + 1 < s.pts.length; i++) {
    const a = Math.atan2(s.pts[i][1] - s.pts[i - 1][1], s.pts[i][0] - s.pts[i - 1][0]);
    const b = Math.atan2(s.pts[i + 1][1] - s.pts[i][1], s.pts[i + 1][0] - s.pts[i][0]);
    let d = b - a;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    if (Math.abs(d) > 0.79) {
      if (prev !== 0 && Math.sign(d) !== Math.sign(prev)) {
        alt++;
        if (alt >= 2 && at < 0) at = i;
      }
      prev = d;
      if (Math.abs(d) > maxT) maxT = Math.abs(d);
    }
  }
  if (alt >= 2) {
    hits++;
    byCls[s.cls] = (byCls[s.cls] ?? 0) + 1;
    const c = s.pts[Math.max(0, Math.min(s.pts.length - 1, at < 0 ? 0 : at))];
    console.log(
      `seg#${s.id} ${s.cls}${s.name ? '/' + s.name : ''} w=${s.w.toFixed(1)} L=${s.len.toFixed(1)} pts=${s.pts.length} 交替急折=${alt} 最大=${((maxT * 180) / Math.PI).toFixed(0)}° @(${c[0].toFixed(1)},${c[1].toFixed(1)})`
    );
  }
}
console.log(`合计 ${hits} 段`);
console.log('按等级：' + Object.entries(byCls).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' / '));

