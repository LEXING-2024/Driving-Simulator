/** 定点探针：打印指定坐标附近站点的每条腿 / 每条 seg 的断面细节。用法：X=7006 Z=796 node tools/road2-run.mjs tools/road3/probe2.ts */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { refineSites } from '../../src/world/road3/sites3';
import { computeTrims3, solveSite } from '../../src/world/road3/junction3';
import { sectionsOf, ribbonChunks } from '../../src/world/road3/ribbon3';
import { profiles3 } from '../../src/world/road3/section';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp);
const sites = refineSites(buildSites(t), t);
const trims = computeTrims3(t, sites);
const X = Number(process.env.X ?? 7006);
const Z = Number(process.env.Z ?? 796);
let best: any;
let bd = Infinity;
for (const s of sites as any[]) {
  const d = (s.cx - X) ** 2 + (s.cz - Z) ** 2;
  if (d < bd) {
    bd = d;
    best = s;
  }
}
console.log(`nearest site#${best.i} ${best.kind} legs=${best.legs.length} @ ${best.cx.toFixed(1)},${best.cz.toFixed(1)}  (${Math.sqrt(bd).toFixed(1)}m)`);
const g = solveSite(t, best, trims);
console.log(`ring ${g.ring?.length ?? 0} pts  collars ${g.collars.length}  walk ${g.walk.length}  islands ${g.islands.length}  fallback=${g.fallback}`);
console.log('== 腿');
for (const m of g.mouths) {
  console.log(
    `  leg#${m.leg.i} ${m.leg.cls} w=${m.leg.w} node=(${m.node.x.toFixed(1)},${m.node.z.toFixed(1)}) d=${m.d.toFixed(1)} half=${m.half.L.toFixed(1)}/${m.half.R.toFixed(1)} dir=${(Math.atan2(m.dir[0], -m.dir[1]) * 57.3).toFixed(0)}° chord=(${m.PL[0].toFixed(1)},${m.PL[1].toFixed(1)})-(${m.PR[0].toFixed(1)},${m.PR[1].toFixed(1)})`
  );
}
if (g.site.ring !== null) {
  const rb = t.rings.find((r: any) => r.id === g.site.ring) as any;
  console.log('  ring rec', rb ? `id=${rb.id} center=(${rb.center[0].toFixed(1)},${rb.center[1].toFixed(1)}) radius=${rb.radius.toFixed(1)} width=${rb.ringWidth.toFixed(1)}` : 'missing');
  for (const c of g.collars) console.log('    collar n=' + c.length + ' bbox=' + bbox(c) + ' area=' + Math.abs(area2(c)).toFixed(0));
}
if (g.ring) console.log('  ring bbox', bbox(g.ring), ' area', Math.abs(area2(g.ring)).toFixed(0));
if (process.env.ONLY === 'legs') process.exit(0);
const legSites = new Map<number, any>();
for (const s of sites as any[]) for (const sl of s.legs) legSites.set(sl.leg.i, s);

for (const m of g.mouths) {
  const seg = t.segs[m.leg.seg] as any;
  const p = profiles3(t).get(seg.id);
  const other = g.mouths.find((x) => x.leg.seg === m.leg.seg && x.leg.end !== m.leg.end);
  const os = legSites.get(m.leg.i);
  console.log(
    `\nmouth leg#${m.leg.i} ${m.leg.cls} seg#${seg.id} end=${m.leg.end} w=${seg.w} l=${seg.lanes} ow=${seg.oneway ? 1 : 0} len=${seg.len.toFixed(1)} pts=${seg.pts.length}`
  );
  console.log(`  site@${os ? `${os.cx.toFixed(0)},${os.cz.toFixed(0)}` : '?'}  d=${m.d.toFixed(2)} half=${m.half.L.toFixed(2)}/${m.half.R.toFixed(2)} dir=${(Math.atan2(m.dir[0], -m.dir[1]) * 57.3).toFixed(1)}°`);
  console.log(
    `  prof base=${p?.base.L.toFixed(2)}/${p?.base.R.toFixed(2)} a=${p?.a.L.toFixed(2)}/${p?.a.R.toFixed(2)} b=${p?.b.L.toFixed(2)}/${p?.b.R.toFixed(2)} ta=${p?.ta.toFixed(1)} tb=${p?.tb.toFixed(1)}`
  );
  if (!other) {
    console.log('  (另一端不在本 site)');
    continue;
  }
  const secs = sectionsOf(t, seg, m, other, 2);
  console.log(`  secs=${secs.length}`);
  for (const k of [0, 1, 2, secs.length - 3, secs.length - 2, secs.length - 1]) {
    const s = secs[k];
    if (!s) continue;
    console.log(
      `    [${k}] s=${s.s.toFixed(1)} p=${s.p[0].toFixed(1)},${s.p[1].toFixed(1)} dir=${(Math.atan2(s.dir[0], -s.dir[1]) * 57.3).toFixed(1)}° h=${s.hL.toFixed(2)}/${s.hR.toFixed(2)}`
    );
  }
}

// 站点内所有 seg 的端点是否被弦吃掉（trim 占满了整段）
console.log('\n== 本 site 各腿 seg 的长度 / 弦距比');
for (const m of g.mouths) {
  const seg = t.segs[m.leg.seg] as any;
  const other = g.mouths.find((x) => x.leg.seg === m.leg.seg && x.leg.end !== m.leg.end);
  const used = m.d + (other?.d ?? 0);
  console.log(`  seg#${seg.id} len=${seg.len.toFixed(1)} d=${m.d.toFixed(1)}+${(other?.d ?? 0).toFixed(1)} = ${used.toFixed(1)}  ${used > seg.len * 0.9 ? '<<< 吃满' : ''}`);
}

// 真正装配一次：把两端 site 都解出来，量每条带子的宽度
console.log('\n== 带子实测宽度（首/中/末断面左右缘石间距）');
const byLeg = new Map<number, any>();
for (const s of sites as any[]) for (const sl of s.legs) byLeg.set(sl.leg.i, s);
for (const m of g.mouths) {
  const seg = t.segs[m.leg.seg] as any;
  const otherLeg = t.legs.find((l: any) => l.seg === seg.id && l.i !== m.leg.i) as any;
  if (!otherLeg) {
    console.log(`  seg#${seg.id}: 找不到另一端腿`);
    continue;
  }
  const os = byLeg.get(otherLeg.i);
  if (!os) {
    console.log(`  seg#${seg.id}: 另一端没有 site`);
    continue;
  }
  const og = solveSite(t, os, trims);
  const om = og.mouths.find((x) => x.leg.i === otherLeg.i);
  if (!om) {
    console.log(`  seg#${seg.id}: 另一端 site 没给弦`);
    continue;
  }
  const secs = sectionsOf(t, seg, m, om, 2);
  if (secs.length < 2) {
    console.log(`  seg#${seg.id}: secs=${secs.length}`);
    continue;
  }
  const wid = (i: number) => {
    const s = secs[i];
    const n = [-s.dir[1], s.dir[0]];
    return Math.hypot(n[0] * (s.hL + s.hR), n[1] * (s.hL + s.hR));
  };
  console.log(
    `  seg#${seg.id} ${seg.cls} secs=${secs.length} s=${secs[0].s.toFixed(0)}..${secs[secs.length - 1].s.toFixed(0)} 宽 ${wid(0).toFixed(1)} → ${wid(Math.floor(secs.length / 2)).toFixed(1)} → ${wid(secs.length - 1).toFixed(1)}`
  );
  if (seg.id === Number(process.env.DUMP ?? -1)) {
    console.log(`     中心线 ${seg.pts.map((p: number[]) => `${p[0].toFixed(0)},${p[1].toFixed(0)}`).join(' → ')}`);
    for (let k = 0; k < Math.min(secs.length, 22); k++)
      console.log(`       sec${k} s=${secs[k].s.toFixed(1)} p=${secs[k].p.map((v) => v.toFixed(1))} h=${secs[k].hL.toFixed(1)}/${secs[k].hR.toFixed(1)}`);
    const polys = ribbonChunks(secs, 150);
    console.log(`     polies=${polys.length}`);
    polys.forEach((poly, pi) => {
      console.log(`     poly${pi} n=${poly.length} bbox=${bbox(poly)}`);
      const step2 = Math.max(1, Math.floor(poly.length / 8));
      for (let k = 0; k < poly.length; k += step2) console.log(`       ${k}: ${poly[k][0].toFixed(2)},${poly[k][1].toFixed(2)}`);
    });
  }
}

function area2(pts: number[][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

function bbox(poly: number[][]): string {  let a = 1e9;
  let b = -1e9;
  let c = 1e9;
  let d = -1e9;
  for (const p of poly) {
    a = Math.min(a, p[0]);
    b = Math.max(b, p[0]);
    c = Math.min(c, p[1]);
    d = Math.max(d, p[1]);
  }
  return `${(b - a).toFixed(1)}×${(d - c).toFixed(1)}`;
}



