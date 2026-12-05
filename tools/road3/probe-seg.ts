/** 定点探针：列出坐标附近的 seg（等级/宽度/长度/点数/最大转角），看 OSM 原始折线是不是锯齿。
 *  用法：X=4515 Z=-9638 R=25 node tools/road2-run.mjs tools/road3/probe-seg.ts */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp) as any;
const X = Number(process.env.X ?? 4515);
const Z = Number(process.env.Z ?? -9638);
const R = Number(process.env.R ?? 25);

for (const s of t.segs as any[]) {
  let dmin = Infinity;
  for (const p of s.pts) {
    const d = Math.hypot(p[0] - X, p[1] - Z);
    if (d < dmin) dmin = d;
  }
  if (dmin > R) continue;
  let maxTurn = 0;
  let at = -1;
  for (let i = 1; i + 1 < s.pts.length; i++) {
    const a = Math.atan2(s.pts[i][1] - s.pts[i - 1][1], s.pts[i][0] - s.pts[i - 1][0]);
    const b = Math.atan2(s.pts[i + 1][1] - s.pts[i][1], s.pts[i + 1][0] - s.pts[i][0]);
    let d = Math.abs(b - a);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d > maxTurn) {
      maxTurn = d;
      at = i;
    }
  }
  console.log(
    `seg#${s.id} ${s.cls}${s.name ? '/' + s.name : ''} w=${s.w.toFixed(1)} L=${s.len.toFixed(1)} pts=${s.pts.length} ` +
      `dmin=${dmin.toFixed(1)} maxTurn=${((maxTurn * 180) / Math.PI).toFixed(0)}°@${at} from#${s.from} to#${s.to}` +
      (s.br ? ' BR' : '') +
      (s.tu ? ' TU' : '') +
      (s.ring ? ' RING' : '')
  );
  const i0 = Math.max(0, at - 3);
  const i1 = Math.min(s.pts.length - 1, at + 3);
  if (maxTurn > 0.5) {
    const seg: string[] = [];
    for (let i = i0; i <= i1; i++) seg.push(`(${s.pts[i][0].toFixed(1)},${s.pts[i][1].toFixed(1)})`);
    console.log('    ' + seg.join(' '));
  }
}
console.log('segs', (t.segs as any[]).length, 'sample0', JSON.stringify((t.segs as any[])[0].pts.slice(0,2)));

