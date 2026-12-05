/** road3 探针：直接读盘上的 JSON，打印站点几何数值。 */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { computeTrims3, solveSite } from '../../src/world/road3/junction3';
import { sectionsOf } from '../../src/world/road3/ribbon3';
import { profiles3 } from '../../src/world/road3/section';
import { polyArea } from '../../src/world/road3/geom';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp);
const sites = buildSites(t);
const t0 = Date.now();
const trims = computeTrims3(t, sites);
console.log(`topo: ${t.nodes.length} nodes / ${t.legs.length} legs / ${t.segs.length} segs · sites ${sites.length} · trims ${Date.now() - t0}ms`);

const maxW = (s: any) => Math.max(...s.legs.map((l: any) => l.leg.w));
const pick = (key: string) =>
  sites.find((s: any) => {
    if (key === 'cross') return s.kind === 'junction' && s.legs.length === 4 && maxW(s) >= 20;
    if (key === 't') return s.kind === 'junction' && s.legs.length === 3 && maxW(s) >= 22;
    if (key === 'multi') return s.kind === 'junction' && s.legs.length >= 5;
    if (key === 'taper')
      return (
        s.kind === 'pass' &&
        s.legs.length === 2 &&
        Math.abs(s.legs[0].leg.lanes - s.legs[1].leg.lanes) >= 1 &&
        Math.abs(s.legs[0].leg.bearing - s.legs[1].leg.bearing) > 2.6
      );
    return s.kind === 'ring';
  });

function dump(key: string): void {
  const site = pick(key);
  if (!site) return console.log(`\n== ${key}: 没找到`);
  const g = solveSite(t, site, trims);
  const ring = g.ring ?? [];
  let minX = 1e9;
  let maxX = -1e9;
  let minZ = 1e9;
  let maxZ = -1e9;
  for (const p of ring) {
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minZ = Math.min(minZ, p[1]);
    maxZ = Math.max(maxZ, p[1]);
  }
  console.log(`\n== ${key}  site#${site.i} ${site.kind} legs=${site.legs.length} @ ${site.cx.toFixed(1)},${site.cz.toFixed(1)}`);
  console.log(`   ring ${ring.length} pts  area ${Math.abs(polyArea(ring)).toFixed(1)}m²  bbox ${(maxX - minX).toFixed(1)}×${(maxZ - minZ).toFixed(1)}  fallback=${g.fallback}`);
  g.mouths.forEach((m, i) => {
    console.log(
      `   mouth${i} ${m.leg.cls.padEnd(12)} bearing ${((Math.atan2(m.dir[0], -m.dir[1]) * 180) / Math.PI).toFixed(0).padStart(4)}°  d=${m.d.toFixed(2).padStart(6)}  half=${m.half.L.toFixed(2)}/${m.half.R.toFixed(2)}  len=${(t.segs[m.leg.seg]?.len ?? 0).toFixed(1)}  chord=${Math.hypot(m.PL[0] - m.PR[0], m.PL[1] - m.PR[1]).toFixed(2)}`
    );
  });
  g.corners.forEach((c, i) => {
    console.log(`   corner${i} ${c.kind.padEnd(7)} R=${(c.R ?? 0).toFixed(1).padStart(5)} t=${(c.t ?? 0).toFixed(1).padStart(5)} sa=${(c.sa ?? 0).toFixed(1)} sb=${(c.sb ?? 0).toFixed(1)}`);
  });
  // 相邻 seg 的断面
  for (const m of g.mouths) {
    const other = g.mouths.find((x) => x.leg.seg === m.leg.seg && x.leg.end !== m.leg.end);
    if (!other) continue;
    const seg = t.segs[m.leg.seg];
    const secs = sectionsOf(t, seg, m, other, 2);
    if (!secs.length) {
      console.log(`   seg#${m.leg.seg}: 断面为空 (d=${m.d.toFixed(1)}/${other.d.toFixed(1)} len=${seg.len.toFixed(1)})`);
      continue;
    }
    const pick2 = [0, Math.floor(secs.length / 4), Math.floor(secs.length / 2), Math.floor((secs.length * 3) / 4), secs.length - 1];
    const rows = pick2.map((i) => {
      const s = secs[i];
      return `${s.s.toFixed(0)}:${s.hL.toFixed(1)}/${s.hR.toFixed(1)}@${(Math.atan2(s.dir[0], -s.dir[1]) * 57.3).toFixed(0)}°`;
    });
    console.log(`   seg#${m.leg.seg} ${seg.cls} w=${seg.w} l=${seg.lanes} len=${seg.len.toFixed(0)} d=${m.d.toFixed(1)}/${other.d.toFixed(1)} prof=${(() => { const p = profiles3(t).get(seg.id); return p ? `base=${p.base.L.toFixed(1)}/${p.base.R.toFixed(1)} a=${p.a.L.toFixed(1)}/${p.a.R.toFixed(1)} b=${p.b.L.toFixed(1)}/${p.b.R.toFixed(1)} ta=${p.ta.toFixed(0)} tb=${p.tb.toFixed(0)}` : 'none'; })()}`);
    console.log(`        ${rows.join('  ')}`);
  }
}

if (process.env.CENSUS === '1') {
  const bad = (arr: number[]) => arr.filter((v) => !(v > 0));
  const lw = t.legs.map((l: any) => l.w);
  const ll = t.legs.map((l: any) => l.lanes);
  const sw = t.segs.map((s: any) => s.w);
  console.log(`legs ${lw.length}  w<=0: ${bad(lw).length}  lanes<=0: ${bad(ll).length}`);
  console.log(`segs ${sw.length}  w<=0: ${bad(sw).length}`);
  const hist = new Map<number, number>();
  for (const w of sw) hist.set(Math.round(w), (hist.get(Math.round(w)) ?? 0) + 1);
  console.log('seg w 分布', [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14));
  const zero = t.legs.filter((l: any) => !(l.w > 0)).slice(0, 8);
  for (const l of zero) console.log(`  零宽腿 #${l.i} seg#${l.seg} ${l.cls} w=${l.w} lanes=${l.lanes} len=${t.segs[l.seg]?.len}`);
  process.exit(0);
}

if (process.env.CLEAN === '1') {
  // 干净样例：所有腿都够长（断面弦不会顶到 cap）、同层、等级够高
  const cand = sites
    .filter((s: any) => {
      if (s.kind !== 'junction' || s.legs.length < 3 || s.legs.length > 5) return false;
      if (!s.nodes.every((i: number) => (t.nodes[i].level ?? 0) === 0)) return false;
      if (maxW(s) < 18) return false;
      return s.legs.every((l: any) => {
        const seg = t.segs[l.leg.seg];
        return seg && seg.len > 55;
      });
    })
    .map((s: any) => ({ s, w: maxW(s) }))
    .sort((a: any, b: any) => b.w - a.w)
    .slice(0, 14);
  console.log('\n== 干净候选（腿长>55m / 同层 / maxW>=18）');
  for (const c of cand) {
    const legs = c.s.legs.map((l: any) => `${l.leg.cls}:${l.leg.w}`).join(' ');
    console.log(`  @${c.s.cx.toFixed(0)},${c.s.cz.toFixed(0)}  legs=${c.s.legs.length} w=${c.w}  ${legs}`);
  }
  process.exit(0);
}

for (const k of ['cross', 't', 'multi', 'taper', 'ring']) dump(k);

// 面积最大的环
const worst = sites
  .map((s: any) => {
    const g = solveSite(t, s, trims);
    return { s, g, area: g.ring ? Math.abs(polyArea(g.ring)) : 0 };
  })
  .sort((a, b) => b.area - a.area)
  .slice(0, 12);
console.log('\n== 面积最大的 12 个路口面');
for (const w of worst) {
  const m = w.g.mouths;
  const ds = m.map((x) => x.d.toFixed(1)).join('/');
  console.log(`  #${w.s.i} ${w.s.kind} legs=${m.length} area=${w.area.toFixed(0)} d=${ds} fb=${w.g.fallback} @${w.s.cx.toFixed(0)},${w.s.cz.toFixed(0)}`);
}



