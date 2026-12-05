/**
 * 从真实路网里挑「复杂且重要」的路口，产出路口画廊的清单。
 *
 * 重要度 = Σ(等级权重 × 路幅) + 度数加权 + 有名字的路加成，
 * 再按类别配额取，同类之间保持 300m 去重，避免一条街上选出一堆一样的十字。
 */
import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import type { Site } from '../../src/world/road3/sites';
import { rankOf, siteGeom } from '../../src/world/road3/build';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);

interface Pick {
  id: number;
  name: string;
  cat: string;
  x: number;
  z: number;
  halfW: number;
  score: number;
  deg: number;
  note: string;
}

const namesOf = (site: Site): string[] => {
  const s = new Set<string>();
  for (const sl of site.legs) {
    const n = topo.segs[sl.leg.seg]?.name;
    if (n) s.add(n);
  }
  return [...s];
};

const DISTRICTS: [number, number][] = [[-2834, -294], [6684, -11698], [-4011, 2466], [19977, -32092]];
const urban = (x: number, z: number): number => {
  let d = 1e9;
  for (const [dx, dz] of DISTRICTS) d = Math.min(d, Math.hypot(x - dx, z - dz));
  return 22 * Math.exp(-d / 6500);
};

const scoreOf = (site: Site): number => {
  let sc = 0;
  for (const sl of site.legs) {
    const l = sl.leg;
    sc += rankOf(l.cls) * (l.w / 7) + (l.lanes > 2 ? 1.2 : 0);
  }
  sc += site.nodes.length * 2.5;
  const names = namesOf(site);
  if (names.length >= 2) sc += 10;
  if (names.length === 1) sc += 2;
  return sc + urban(site.cx, site.cz);
};

const nameOf = (site: Site): string => {
  const names = namesOf(site);
  if (names.length >= 2) return `${names[0]} × ${names[1]}`;
  if (names.length === 1) return names[0];
  return '无名路口';
};

const all: Pick[] = [];
const seen = new Map<string, number>();
for (const site of sites) {
  if (site.kind !== 'junction') continue;
  const legs = site.legs;
  if (legs.length < 3) continue;
  const sc = scoreOf(site);
  const names = namesOf(site);
  const wide = legs.filter((l) => l.leg.w >= 14).length;
  const maxW = Math.max(...legs.map((l) => l.leg.w));
  const deg = legs.length;
  const pairs = legs.filter((l) => l.leg.paired).length;

  let cat = '';
  const allMotorway = legs.every((l) => /^(motorway|trunk)/.test(l.leg.cls));
  const hasLink = legs.some((l) => /_link$/.test(l.leg.cls));
  if (deg >= 5 && site.nodes.length === 1) cat = 'star';
  else if (deg >= 5) cat = 'multi';
  else if (hasLink && allMotorway) cat = 'ramp';
  else if (pairs >= 2 && deg >= 4) cat = 'dual';
  else if (deg === 4 && wide >= 3) cat = 'cross';
  else if (deg === 3 && maxW >= 18 && !allMotorway) cat = 't';
  if (!cat) continue;

  const key = `${cat}:${Math.round(site.cx / 300)}:${Math.round(site.cz / 300)}`;
  const prev = seen.get(key) ?? -1;
  if (prev >= sc) continue;
  seen.set(key, sc);
  all.push({
    id: site.i,
    name: nameOf(site),
    cat,
    x: site.cx,
    z: site.cz,
    halfW: Math.min(120, Math.max(55, maxW * 3.2)),
    score: sc,
    deg,
    note: `${deg} 腿 · 宽 ${maxW.toFixed(1)}m · ${names.length ? names.join(' / ') : '未命名'}`,
  });
}

// 环岛单独收
for (const rb of topo.rings) {
  if (rb.radius < 12) continue;
  const e = rb.entries.length;
  all.push({
    id: -1 - rb.id,
    name: `环岛 R=${rb.radius.toFixed(0)}m`,
    cat: 'ring',
    x: rb.center[0],
    z: rb.center[1],
    halfW: Math.min(160, Math.max(70, rb.radius * 3.4)),
    score: rb.radius * 0.6 + e * 6,
    deg: e,
    note: `${e} 个进出口 · 环宽 ${rb.ringWidth.toFixed(1)}m`,
  });
}

// 掉头口 / 分叉口：从 site 的配对关系里找
for (const site of sites) {
  if (site.kind !== 'junction') continue;
  const g = siteGeom(topo, site);
  const ut = g.turns.filter((t) => t.path.kind === 'uturn');
  if (ut.length && site.nodes.length === 1) {
    const maxW = Math.max(...site.legs.map((l) => l.leg.w));
    all.push({
      id: site.i,
      name: nameOf(site),
      cat: 'uturn',
      x: site.cx,
      z: site.cz,
      halfW: Math.min(90, Math.max(45, maxW * 3.4)),
      score: maxW + ut.length,
      deg: site.legs.length,
      note: `${ut.length} 条掉头轨迹 · 宽 ${maxW.toFixed(1)}m`,
    });
  }
}

const cats = ['cross', 'star', 'multi', 't', 'ring', 'dual', 'uturn', 'ramp'];
const quota: Record<string, number> = { cross: 6, star: 4, multi: 3, t: 3, ring: 4, dual: 3, uturn: 2, ramp: 2 };
const out: Pick[] = [];
for (const c of cats) {
  const list = all.filter((p) => p.cat === c).sort((a, b) => b.score - a.score);
  const taken: Pick[] = [];
  for (const p of list) {
    if (taken.length >= (quota[c] ?? 2)) break;
    if (taken.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 260)) continue;
    taken.push(p);
  }
  out.push(...taken);
}

fs.mkdirSync('.tmp/road2', { recursive: true });
fs.writeFileSync('.tmp/road2/picks.json', JSON.stringify(out, null, 1));
fs.writeFileSync('public/data/road2-gallery.json', JSON.stringify({ generatedAt: new Date().toISOString(), picks: out }, null, 1));
console.log(`候选 ${all.length}，入选 ${out.length}`);
for (const p of out) console.log(`${p.cat.padEnd(6)} ${p.score.toFixed(1).padStart(6)} ${p.name.padEnd(26)} (${p.x.toFixed(0)},${p.z.toFixed(0)}) w=${p.halfW.toFixed(0)} ${p.note}`);

