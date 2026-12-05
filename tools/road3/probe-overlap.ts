/**
 * 重叠探针：找出「同一层、中心线距离 < (wA+wB)/2 - 1」的两段，也就是铺面真的叠在一起。
 * 跨层（桥/隧道）不算问题。
 *
 * 用法：
 *   X=4525 Z=-9625 W=260 node tools/road2-run.mjs tools/road3/probe-overlap.ts
 *   ALL=1 node ... （全图，网格加速）
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { narrowTwins } from '../../src/world/road3/fit3';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp);
narrowTwins(t);

const X = Number(process.env.X ?? 4525);
const Z = Number(process.env.Z ?? -9625);
const W = Number(process.env.W ?? 260);
const ALL = process.env.ALL === '1';
const box = ALL ? [-1e9, -1e9, 1e9, 1e9] : [X - W / 2, Z - W / 2, X + W / 2, Z + W / 2];

interface P {
  s: any;
  pts: number[][];
}
const list: P[] = [];
for (const s of t.segs as any[]) {
  if (s.ring) continue;
  let hit = false;
  for (const p of s.pts) {
    if (p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]) {
      hit = true;
      break;
    }
  }
  if (!hit) continue;
  // 5m 重采样
  const out: number[][] = [s.pts[0]];
  let acc = 0;
  let next = 5;
  for (let i = 1; i < s.pts.length; i++) {
    const a = s.pts[i - 1];
    const b = s.pts[i];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d < 1e-6) continue;
    while (next <= acc + d) {
      const u = (next - acc) / d;
      out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      next += 5;
    }
    acc += d;
    out.push(b);
  }
  list.push({ s, pts: out });
}

// 网格：cell 40m
const cell = 40;
const grid = new Map<string, number[]>();
const key = (ix: number, iz: number) => ix + ',' + iz;
for (let i = 0; i < list.length; i++) {
  for (const p of list[i].pts) {
    const k = key(Math.floor(p[0] / cell), Math.floor(p[1] / cell));
    const arr = grid.get(k);
    if (arr) arr.push(i);
    else grid.set(k, [i]);
  }
}

const seen = new Set<string>();
const rows: { a: number; b: number; d: number; need: number; len: number }[] = [];
for (let i = 0; i < list.length; i++) {
  const A = list[i];
  const hitPts = new Map<number, { d: number; n: number }>();
  for (const p of A.pts) {
    const cx = Math.floor(p[0] / cell);
    const cz = Math.floor(p[1] / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = grid.get(key(cx + dx, cz + dz));
        if (!arr) continue;
        for (const j of new Set(arr)) {
          if (j === i) continue;
          const B = list[j];
          if (Math.abs((A.s.layer ?? 0) - (B.s.layer ?? 0)) > 0.5) continue;
          if (A.s.br !== B.s.br && (A.s.br || B.s.br)) {
            // 桥与地面：允许重叠（引道），不算
            continue;
          }
          const need = (A.s.w + B.s.w) / 2 - 1.0;
          let best = Infinity;
          for (const q of B.pts) {
            const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
            if (d < best) best = d;
            if (best < need * 0.5) break;
          }
          if (best < need) {
            const key2 = i < j ? i + ':' + j : j + ':' + i;
            const rec = hitPts.get(j);
            if (!rec) hitPts.set(j, { d: best, n: 1 });
            else {
              rec.n++;
              if (best < rec.d) rec.d = best;
            }
          }
        }
      }
    }
  }
  for (const [j, rec] of hitPts) {
    const key2 = i < j ? i + ':' + j : j + ':' + i;
    if (seen.has(key2)) continue;
    seen.add(key2);
    const B = list[j];
    rows.push({
      a: A.s.id,
      b: B.s.id,
      d: rec.d,
      need: (A.s.w + B.s.w) / 2 - 1.0,
      len: rec.n * 5,
    });
  }
}

rows.sort((p, q) => q.len - p.len);
const total = rows.reduce((s, r) => s + r.len, 0);
console.log(`seg ${list.length} 段  重叠对 ${rows.length}  累计重叠长度 ${Math.round(total)}m`);
const byCls = new Map<string, number>();
for (const r of rows) {
  const A = (t.segs as any[])[r.a];
  const B = (t.segs as any[])[r.b];
  const k = A.cls + '+' + B.cls;
  byCls.set(k, (byCls.get(k) ?? 0) + r.len);
}
const cls = [...byCls.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
console.log('  按等级: ' + cls.map(([k, v]) => `${k} ${Math.round(v)}m`).join('  '));
for (const r of rows.slice(0, 14)) {
  const A = (t.segs as any[])[r.a];
  const B = (t.segs as any[])[r.b];
  const fmt = (s: any) => `#${s.id} ${s.cls}${s.name ? '/' + s.name : ''} w=${s.w} l=${s.lanes}${s.oneway ? ' 单' : ''}${s.br ? ' 桥' : ''}${s.tu ? ' 隧' : ''} L${s.layer ?? 0}`;
  console.log(`  ${fmt(A)}  ×  ${fmt(B)}   d=${r.d.toFixed(1)} need=${r.need.toFixed(1)} 长${Math.round(r.len)}m`);
}


