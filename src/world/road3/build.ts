/**
 * road2 · 由一个 site（单节点或双幅路合并出的综合体）生成路口几何。
 *
 * 三种角色走三条路径，这是「处理不同道路结构」的核心：
 *
 *   junction  真路口：每条外腿在 trim 处切一条断面弦 mouth，路口面 = 按方位角
 *             把这些弦连成一个环（相邻弦之间是切于路缘的回转圆弧）。
 *             合并后的复合路口只有一圈外腿，中间那块「双幅路围出来的空当」
 *             自然被整块面盖住。
 *   pass      贯通：不开面，两腿各截 0.8m，环退化成一个小棱柱接头。
 *   deadend   路尽头：半圆灯泡，半径 = 半宽。
 *   ring      环岛进口：不铺面（环道实体负责），只做到环边的接头与让行线。
 *
 * 水面与标线的分工：
 *   路面 —— 断面环，与 ribbon 共用弦端点 → 水密
 *   标线 —— 轨迹，负责"车怎么走"（导向、掉头弧、汇入渐变线）
 */
import { R_MIN, fillet as filletPath, hwAlong, pathKind, uturn } from './path';
import type { Path } from './path';
import { junctionFace, mouthOf, widthAt, profilesOf } from './surface';
import type { Mouth } from './surface';
import type { Leg, Nd, Topo } from './topo';
import { laneWidth, legPolyline } from './topo';
import type { Site, SiteLeg } from './sites';
import {
  add,
  angOf,
  arcPts,
  ccw,
  dist,
  dot,
  left,
  mul,
  norm,
  offsetSide,
  polyLen,
  sub,
  rayFar,
  trimPolyline,
  turnAngle,
  wrapPi,
} from './geom';
import type { V2 } from './geom';

export interface Turn {
  from: number;
  to: number;
  path: Path;
}

export interface MouthRef {
  ref: SiteLeg;
  trim: number;
  stop: number;
  mouth: Mouth;
}

export interface SiteGeom {
  site: Site;
  /** 路口面；deadend 时为灯泡半圆 */
  face: V2[] | null;
  /** 抬起的实体岛（中央分隔带） */
  islands: V2[][];
  /** 漆面导流区（分叉口斜纹底） */
  gore: V2[][];
  turns: Turn[];
  /** 与 site.legs 同序 */
  legs: MouthRef[];
  /** 并合同向腿后的臂（画斑马线用） */
  arms: SiteArm[];
  /** 是否画停止线/斑马线 */
  stop: boolean;
}

/** 各等级路缘回转半径（m）——同时决定停止线退让距离 */
const CURB_R: Record<string, number> = {
  motorway: 18,
  trunk: 16,
  primary: 14,
  secondary: 12,
  tertiary: 10,
  residential: 8,
  living_street: 7,
  unclassified: 8,
  service: 6,
  busway: 10,
  motorway_link: 9,
  trunk_link: 9,
  primary_link: 8,
  secondary_link: 8,
  tertiary_link: 7,
};

export function curbRadiusOf(cls: string): number {
  return CURB_R[cls] ?? 8;
}

/** 各等级允许的最大转弯半径 */
const CLASS_RMAX: Record<string, number> = {
  motorway: 80,
  motorway_link: 50,
  trunk: 64,
  trunk_link: 42,
  primary: 38,
  primary_link: 30,
  secondary: 28,
  secondary_link: 24,
  tertiary: 20,
  tertiary_link: 17,
  residential: 12,
  living_street: 9,
  unclassified: 12,
  service: 8,
  busway: 22,
};

export function rankOf(cls: string): number {
  if (/^motorway/.test(cls)) return 7;
  if (/^trunk/.test(cls)) return 6;
  if (/^primary/.test(cls)) return 5;
  if (/^secondary/.test(cls)) return 4;
  if (/^tertiary/.test(cls)) return 3;
  if (cls === 'residential' || cls === 'unclassified' || cls === 'busway') return 2;
  return 1;
}

const canEnter = (l: Leg) => !l.oneway || !l.away;
const canLeave = (l: Leg) => !l.oneway || l.away;

/**
 * 停止线距离 = 断面弦位置。
 *
 * 这个数同时是**路缘回转半径的起点**：弦画在这里，圆角从这里向外鼓。
 * 与真实路口一致：路口越大（相交路越宽），停止线退得越远，转角也越大。
 *   1. 自身半宽 + 2.5 —— 保证弦在自己路幅之外
 *   2. 对向最大半宽 + K  —— 弦要退到相交道路的缘石之外，K 是转角区深度
 *   3. 复合路口：还要退到整个 site 的包络之外
 *   4. 再被「本段长度」压一次（双幅路的短连接段不能把弦推到邻路口里去）
 */
export function trimFor(topo: Topo, site: Site, sl: SiteLeg): number {
  const leg = sl.leg;
  // 只看**左右相邻**两条腿，不看全场最大路宽。
  // 早期版本用全场最大半宽，一个五岔口里只要有一条 21.6m 的路，
  // 五条腿的弦全被推到 20m 外，面被撑成 40m 见方的大饼，支路只剩两截小方块。
  const b = Math.atan2(leg.dir[0], -leg.dir[1]);
  let prev: SiteLeg | null = null;
  let next: SiteLeg | null = null;
  let dPrev = 1e9;
  let dNext = 1e9;
  for (const o of site.legs) {
    if (o === sl) continue;
    if ((o.node.level > 0) !== (sl.node.level > 0)) continue;
    let d = Math.atan2(o.leg.dir[0], -o.leg.dir[1]) - b;
    while (d <= -Math.PI) d += Math.PI * 2;
    while (d > Math.PI) d -= Math.PI * 2;
    if (d > 0 && d < dNext) {
      dNext = d;
      next = o;
    }
    if (d < 0 && -d < dPrev) {
      dPrev = -d;
      prev = o;
    }
  }
  const nbW = Math.max(prev?.leg.w ?? leg.w, next?.leg.w ?? leg.w);
  const k = Math.max(5.5, Math.min(9.5, 2.2 + 0.32 * Math.max(leg.w, nbW)));
  let want = Math.max(leg.w / 2 + 2.2, nbW / 2 + k);

  // site 包络：弦必须落在所有成员节点之外
  const dir = leg.dir;
  for (const ni of site.nodes) {
    const n = topo.nodes[ni];
    const proj = (n.x - sl.node.x) * dir[0] + (n.z - sl.node.z) * dir[1];
    if (proj > 0) want = Math.max(want, proj + 5);
  }

  const segLen = topo.segs[leg.seg]?.len ?? 1e6;
  const floor = leg.w / 2 + 1.5;
  return Math.max(floor, Math.min(20, want, Math.max(floor, segLen * 0.46)));
}

const trimCache = new WeakMap<Topo, Map<number, number>>();

/** 全局限定每条腿的断面弦距离（两端之和不得超过段长 94%）。 */
export function computeTrims(topo: Topo, sites: Site[]): Map<number, number> {
  const hit = trimCache.get(topo);
  if (hit) return hit;
  const raw = new Map<number, number>();
  for (const site of sites) {
    for (const sl of site.legs) {
      let t: number;
      if (site.kind === 'junction') t = trimFor(topo, site, sl);
      else if (site.kind === 'deadend') t = 0;
      else if (site.kind === 'ring') {
        const rb = site.ring !== null ? topo.rings.find((r) => r.id === site.ring) : null;
        t = (rb ? rb.ringWidth : 7) / 2 + 2.2;  // 退到环道外缘之外，进口标线不许压进环里
      } else t = 0.8;
      raw.set(sl.leg.i, t);
    }
  }
  const bySeg = new Map<number, { leg: Leg; t: number }[]>();
  for (const site of sites) {
    for (const sl of site.legs) {
      const arr = bySeg.get(sl.leg.seg);
      const v = { leg: sl.leg, t: raw.get(sl.leg.i) ?? 0.8 };
      if (arr) arr.push(v);
      else bySeg.set(sl.leg.seg, [v]);
    }
  }
  bySeg.forEach((arr, segId) => {
    if (arr.length !== 2) return;
    const len = topo.segs[segId]?.len ?? 0;
    if (arr[0].t + arr[1].t <= len * 0.94) return;
    const half = (len * 0.94) / 2;
    for (const v of arr) raw.set(v.leg.i, Math.max(0.6, Math.min(v.t, half)));
  });
  trimCache.set(topo, raw);
  return raw;
}

/** 节点上的合法转向（只用于标线与掉头判定） */
export function turnsOf(site: Site, legs: MouthRef[]): Turn[] {
  const out: Turn[] = [];
  if (site.kind !== 'junction') return out;
  const L = legs.map((x) => x.ref.leg);
  const gradeHome = legs.map((x) => x.ref.node.level > 0);

  for (let i = 0; i < L.length; i++) {
    const A = L[i];
    if (!canEnter(A)) continue;
    for (let j = 0; j < L.length; j++) {
      if (i === j) continue;
      const B = L[j];
      if (!canLeave(B)) continue;
      if (gradeHome[i] !== gradeHome[j]) continue;

      const dIn = mul(A.dir, -1);
      const ang = turnAngle(dIn, B.dir);
      if (Math.abs(ang) > (150 / 180) * Math.PI) continue;

      const a = add([legs[i].mouth.node.x, legs[i].mouth.node.z], mul(A.dir, legs[i].trim));
      const b = add([legs[j].mouth.node.x, legs[j].mouth.node.z], mul(B.dir, legs[j].trim));
      // 用真实缘石端点而不是中心线端点，轨迹才落在路面里
      const ai = inwardPoint(legs[i], -1);
      const bi = inwardPoint(legs[j], 1);
      const rMax = Math.min(CLASS_RMAX[A.cls] ?? 12, CLASS_RMAX[B.cls] ?? 12);
      const f = filletPath(ai, dIn, bi, B.dir, rMax);
      out.push({
        from: A.i,
        to: B.i,
        path: {
          kind: pathKind(ang),
          ang,
          R: f.R,
          pts: f.pts,
          hw: hwAlong(f.pts, laneWidth(A) / 2, laneWidth(B) / 2),
          len: polyLen(f.pts),
        },
      });
      void a;
      void b;
    }
  }

  // 单腿掉头：只在「一条腿的死胡同口」画。十字/丁字口内的原地掉头在现实里
  // 既不合法也不好看，真正的掉头发生在中央分隔带开口（下面 pairUturn 处理）。
  const soloUturn = site.legs.length <= 1;
  for (let i = 0; soloUturn && i < L.length; i++) {
    const A = L[i];
    if (A.oneway) continue;
    const lw = laneWidth(A);
    const h = (A.w - lw) / 2;
    if (h < R_MIN) continue;
    const mr = legs[i];
    const c: V2 = [mr.mouth.node.x, mr.mouth.node.z];
    const dIn = mul(A.dir, -1);
    const pin = add(add(c, mul(A.dir, mr.trim)), mul(left(A.dir), h));
    const pout = add(add(c, mul(A.dir, mr.trim)), mul(left(A.dir), -h));
    const pts = uturn(pin, dIn, pout, A.dir);
    out.push({
      from: A.i,
      to: A.i,
      path: { kind: 'uturn', ang: Math.PI, R: h, pts, hw: hwAlong(pts, lw / 2, lw / 2), len: polyLen(pts) },
    });
  }

  // 双幅路掉头口：两条近平行单行腿，一进一出，绕过中央分隔带鼻端
  for (const g of pairsOf(legs)) {
    const u = pairUturn(g[0], g[1]);
    if (u) out.push(u);
  }
  return out;
}

/** 断面弦上朝路口内侧的点（用于轨迹起点）：side=+1 取 L 侧，-1 取 R 侧 */
function inwardPoint(mr: MouthRef, side: 1 | -1): V2 {
  const m = mr.mouth;
  const p = side > 0 ? m.L : m.R;
  // 往中心线收半个车道，避免轨迹贴缘石
  const n = left(m.dir);
  return add(p, mul(n, -side * laneWidth(mr.ref.leg) * 0.5));
}

/** site 内部的双幅配对（两条腿在同一个原节点上） */
export function pairsOf(legs: MouthRef[]): [MouthRef, MouthRef][] {
  const out: [MouthRef, MouthRef][] = [];
  const seen = new Set<string>();
  const byNode = new Map<number, MouthRef[]>();
  for (const mr of legs) {
    const arr = byNode.get(mr.ref.node.i);
    if (arr) arr.push(mr);
    else byNode.set(mr.ref.node.i, [mr]);
  }
  byNode.forEach((arr) => {
    const node = arr[0]?.ref.node;
    if (!node) return;
    for (const g of node.pairs) {
      if (g.length !== 2) continue;
      const a = arr.find((x) => x.ref.k === g[0]);
      const b = arr.find((x) => x.ref.k === g[1]);
      if (!a || !b) continue;
      const key = `${a.ref.leg.i}:${b.ref.leg.i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([a, b]);
    }
  });
  return out;
}

const DEG = 180 / Math.PI;

/**
 * 双幅路掉头口。
 *
 * 两条腿从 site 出发几乎同向（夹角 < 50°），一条单向驶入、一条单向驶出，
 * 说明它们是被中央分隔带隔开的两幅。掉头 = 从驶入幅的内侧车道出发，
 * 绕过分隔带鼻端，回到驶出幅的内侧车道：半圆 + 两段直线。
 *
 * 半径取两车道中心距的一半；若小于 R_MIN（4.6m），把圆心沿路的走向外推，
 * 变成一个「灯泡」——真实掉头口就是这么把开口加宽的。
 */
function pairUturn(A: MouthRef, B: MouthRef): Turn | null {
  const la = A.ref.leg;
  const lb = B.ref.leg;
  if (!la.oneway || !lb.oneway) return null;
  if (la.away || !lb.away) return null;
  const ang = Math.abs(turnAngle(la.dir, lb.dir));
  if (ang > (50 / 180) * Math.PI) return null;

  const nA = left(la.dir);
  const nB = left(lb.dir);
  const sA = Math.sign(dot(sub(B.mouth.L, A.mouth.L), nA)) || 1;
  const sB = Math.sign(dot(sub(A.mouth.L, B.mouth.L), nB)) || 1;
  const lwA = laneWidth(la);
  const lwB = laneWidth(lb);
  const pA = add(A.mouth.L, mul(nA, sA * (la.w / 2 - lwA / 2)));
  const pB = add(B.mouth.L, mul(nB, sB * (lb.w / 2 - lwB / 2)));
  const d = dist(pA, pB);
  if (d < 2.4) return null;
  const R = Math.max(d / 2, R_MIN);
  const outDir = norm(add(la.dir, lb.dir));
  const mid: V2 = [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2];
  const lift = Math.sqrt(Math.max(0, R * R - (d / 2) * (d / 2)));
  const center = add(mid, mul(outDir, lift));
  const a0 = Math.atan2(pA[1] - center[1], pA[0] - center[0]);
  const a1 = Math.atan2(pB[1] - center[1], pB[0] - center[0]);
  let sweep = wrapPi(a1 - a0);
  const midAng = a0 + sweep / 2;
  if (Math.cos(midAng) * outDir[0] + Math.sin(midAng) * outDir[1] < 0) sweep = -sweep;
  const arc = arcPts(center[0], center[1], R, a0, a0 + sweep, 0.5);
  const stub = Math.min(10, Math.max(4, R));
  const pts: V2[] = [add(pA, mul(la.dir, -stub)), ...arc, add(pB, mul(lb.dir, stub))];
  const lw = (lwA + lwB) / 2;
  return {
    from: la.i,
    to: lb.i,
    path: { kind: 'uturn', ang: Math.PI, R, pts, hw: hwAlong(pts, lw / 2, lw / 2), len: polyLen(pts) },
  };
}

/**
 * 中央分隔带 / 导流区。
 *   - 一进一出（双向对幅）→ 抬起的实体岛，鼻端圆弧
 *   - 同进或同出 → 分叉/汇合口的漆面导流区
 * 岛与面只在一个点上相接：鼻尖落在断面弦中点，不会糊进路口。
 */
function pairIslands(site: Site, legs: MouthRef[]): { raised: V2[][]; painted: V2[][] } {
  const raised: V2[][] = [];
  const painted: V2[][] = [];
  const c: V2 = [site.cx, site.cz];

  for (const [A, B] of pairsOf(legs)) {
    const la = A.ref.leg;
    const lb = B.ref.leg;
    if (!la.oneway || !lb.oneway) continue;

    const nA = left(la.dir);
    const nB = left(lb.dir);
    const sA = Math.sign(dot(sub(B.mouth.L, A.mouth.L), nA)) || 1;
    const sB = Math.sign(dot(sub(A.mouth.L, B.mouth.L), nB)) || 1;
    const ea = add(A.mouth.L, mul(nA, sA * (la.w / 2)));
    const eb = add(B.mouth.L, mul(nB, sB * (lb.w / 2)));
    const gap = dist(ea, eb);
    if (gap < 1.1) continue;

    const sameDir = la.away === lb.away;
    const L = sameDir ? 34 : 15;
    const fa = add(ea, mul(la.dir, L));
    const fb = add(eb, mul(lb.dir, L));
    const wFar = dist(fa, fb);
    if (wFar < 1.4) continue;

    if (sameDir) {
      // 导流区：两条腿的缘石向外张开，中间是斜纹
      const mid: V2 = [(ea[0] + eb[0]) / 2, (ea[1] + eb[1]) / 2];
      const out = norm(add(la.dir, lb.dir));
      const r = gap / 2;
      const tip = add(mid, mul(out, r));
      const a0 = angOf(sub(ea, tip));
      const a1 = angOf(sub(eb, tip));
      let sw = wrapPi(a1 - a0);
      if (Math.abs(sw) < 0.2) sw = sw >= 0 ? 0.2 : -0.2;
      painted.push(ccw([...arcPts(tip[0], tip[1], r, a0, a0 + sw, 0.4), fb, fa]));
    } else {
      const mid: V2 = [(ea[0] + eb[0]) / 2, (ea[1] + eb[1]) / 2];
      const out = norm(add(la.dir, lb.dir));
      const r = gap / 2;
      const center = add(mid, mul(out, r));
      const a0 = angOf(sub(ea, center));
      const a1 = angOf(sub(eb, center));
      let sw = wrapPi(a1 - a0);
      const midAng = a0 + sw / 2;
      if (Math.cos(midAng) * out[0] + Math.sin(midAng) * out[1] > 0) sw = -sw;
      raised.push(ccw([...arcPts(center[0], center[1], r, a0, a0 + sw, 0.35), fb, fa]));
    }
    void c;
  }
  return { raised, painted };
}

/**
 * 一条「臂」= 一条腿，或几条近平行腿合成的一条宽断面。
 *
 * 双幅路在 OSM 里是两条平行单行线，到路口各切一条弦。若按腿逐条绕环，
 * 两条共线弦会互相折返，面里出现黑色夹缝。把夹角 < 4° 的腿并成一条臂，
 * 用最外两个角点当臂的断面弦，环就永远是单向的。
 */
export interface SiteArm {
  legs: MouthRef[];
  dir: V2;
  L: V2;
  R: V2;
  w: number;
}

export function buildArms(legs: MouthRef[]): SiteArm[] {
  const n = legs.length;
  if (!n) return [];
  if (n === 1) {
    const mr = legs[0];
    return [{ legs, dir: mr.mouth.dir, L: mr.mouth.L, R: mr.mouth.R, w: mr.mouth.w }];
  }
  const arr = legs
    .map((mr) => ({ mr, b: Math.atan2(mr.mouth.dir[0], -mr.mouth.dir[1]) }))
    .sort((a, b) => a.b - b.b);
  // 从最大空隙之后起绕，避免首尾组被切开
  let gi = 0;
  let gmax = -1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    let d = arr[j].b - arr[i].b;
    if (i === n - 1) d += Math.PI * 2;
    if (d > gmax) {
      gmax = d;
      gi = j;
    }
  }
  const groups: (typeof arr)[] = [];
  let cur: typeof arr = [arr[gi]];
  for (let s = 1; s < n; s++) {
    const k = (gi + s) % n;
    const prev = arr[(gi + s - 1) % n];
    let d = arr[k].b - prev.b;
    if (d < 0) d += Math.PI * 2;
    if (d < 0.07) cur.push(arr[k]);
    else {
      groups.push(cur);
      cur = [arr[k]];
    }
  }
  groups.push(cur);

  const out: SiteArm[] = [];
  for (const g of groups) {
    const mrs = g.map((x) => x.mr);
    if (mrs.length === 1) {
      const mr = mrs[0];
      out.push({ legs: mrs, dir: mr.mouth.dir, L: mr.mouth.L, R: mr.mouth.R, w: mr.mouth.w });
      continue;
    }
    let dx = 0;
    let dz = 0;
    for (const mr of mrs) {
      dx += mr.mouth.dir[0];
      dz += mr.mouth.dir[1];
    }
    const dir = norm([dx, dz]);
    const c = left(dir);
    let best = -1e9;
    let worst = 1e9;
    let L: V2 = mrs[0].mouth.L;
    let R: V2 = mrs[0].mouth.R;
    for (const mr of mrs) {
      for (const p of [mr.mouth.L, mr.mouth.R]) {
        const v = dot(p, c);
        if (v > best) {
          best = v;
          L = p;
        }
        if (v < worst) {
          worst = v;
          R = p;
        }
      }
    }
    out.push({ legs: mrs, dir, L, R, w: Math.max(...mrs.map((mr) => mr.mouth.w)) });
  }
  return out;
}

export function siteGeom(topo: Topo, site: Site, table?: Map<number, number>): SiteGeom {
  const legs: MouthRef[] = [];
  const trims: number[] = [];
  for (const sl of site.legs) {
    const hit = table?.get(sl.leg.i);
    if (hit !== undefined) {
      trims.push(hit);
      continue;
    }
    let t: number;
    if (site.kind === 'junction') t = trimFor(topo, site, sl);
    else if (site.kind === 'deadend') t = 0;
    else if (site.kind === 'ring') {
      // 环岛进口：把弦退到环道外缘，进口的标线才不会画到环里去
      const rb = site.ring !== null ? topo.rings.find((r) => r.id === site.ring) : null;
      t = (rb ? rb.ringWidth : 7) / 2 + 2.2;  // 退到环道外缘之外，进口标线不许压进环里
    } else t = 0.8;
    trims.push(t);
  }

  if (site.kind === 'deadend') {
    const sl = site.legs[0];
    const r = sl.leg.w / 2;
    const a0 = angOf(sl.leg.dir) - Math.PI / 2;
    const arc = arcPts(sl.node.x, sl.node.z, r, a0, a0 + Math.PI, 0.4);
    const mouth = mouthOf(topo, sl.leg, 0);
    return {
      site,
      face: arc,
      islands: [],
      gore: [],
      turns: [],
      legs: [{ ref: sl, trim: 0, stop: 0, mouth }],
      arms: [],
      stop: false,
    };
  }

  let mouths = site.legs.map((sl, k) => mouthOf(topo, sl.leg, trims[k]));
  for (let k = 0; k < site.legs.length; k++) {
    legs.push({
      ref: site.legs[k],
      trim: trims[k],
      stop: trims[k] + 0.3,
      mouth: mouths[k],
    });
  }

  if (site.kind === 'ring') {
    return { site, face: null, islands: [], gore: [], turns: [], legs, arms: buildArms(legs), stop: false };
  }

  const rWant = site.legs.reduce((m, sl) => Math.max(m, curbRadiusOf(sl.leg.cls)), 0);
  let arms = buildArms(legs);
  let face = junctionFace(arms.map((a) => ({ L: a.L, R: a.R, dir: a.dir })), rWant);

  // 第二遍：把落在路口面内部的断面弦推到面边界之外。
  // 分叉口的两条腿贴得很近时，各自的弦会插进面里，标线就画到路口中间去了。
  if (face && face.length >= 3) {
    let moved = false;
    for (let k = 0; k < site.legs.length; k++) {
      // rayFar 以原点为射线起点，先把面平移到 site 中心
      const local = face.map((q) => [q[0] - site.cx, q[1] - site.cz] as V2);
      const d = rayFar(local, site.legs[k].leg.dir[0], site.legs[k].leg.dir[1]);
      const cap = (topo.segs[site.legs[k].leg.seg]?.len ?? 1e6) * 0.42;
      if (d > 0.5 && trims[k] < d + 0.6 && d + 0.6 < Math.max(cap, trims[k])) {
        trims[k] = d + 0.6;
        moved = true;
      }
    }
    if (moved) {
      mouths = site.legs.map((sl, k) => mouthOf(topo, sl.leg, trims[k]));
      for (let k = 0; k < site.legs.length; k++) {
        legs[k].trim = trims[k];
        legs[k].stop = trims[k] + 0.3;
        legs[k].mouth = mouths[k];
      }
      arms = buildArms(legs);
      face = junctionFace(arms.map((a) => ({ L: a.L, R: a.R, dir: a.dir })), rWant);
    }
  }
  const turns = turnsOf(site, legs);
  const pi = pairIslands(site, legs);

  return {
    site,
    face,
    islands: pi.raised,
    gore: pi.painted,
    turns,
    legs,
    arms,
    stop: site.kind === 'junction',
  };
}

/** 横向偏移线（标线用） */
export function latPath(pts: V2[], v: number): V2[] {
  if (Math.abs(v) < 0.03) return pts;
  const h = new Array(pts.length).fill(Math.abs(v));
  return offsetSide(pts, h, v > 0 ? 1 : -1);
}

/** 线段带（标线用） */
export function strip(pts: V2[], halfW: number): V2[] {
  if (pts.length < 2) return [];
  const h = new Array(pts.length).fill(halfW);
  const l = offsetSide(pts, h, 1);
  const r = offsetSide(pts, h, -1);
  return [...l, ...r.reverse()];
}

/** 折线在弧长 s 处的点 */
export function pointAtArc(pts: V2[], s: number): V2 {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    if (acc + d >= s) {
      const t = d < 1e-9 ? 0 : (s - acc) / d;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    }
    acc += d;
  }
  return pts[pts.length - 1];
}

/** 沿折线切虚线：返回每段线的折线（不带宽），由 strip() 加宽 */
export function dashSegs(pts: V2[], dash = 3, gap = 3, phase = 0): V2[][] {
  const L = polyLen(pts);
  const out: V2[][] = [];
  let s = phase % (dash + gap);
  while (s < L) {
    const e = Math.min(L, s + dash);
    if (e - s > 0.3) {
      const seg = trimPoly(pts, s, e);
      if (seg.length >= 2) out.push(seg);
      else out.push([pointAtArc(pts, s), pointAtArc(pts, e)]);
    }
    s += dash + gap;
  }
  return out;
}

/** 折线在 [s0, s1] 弧长区间的子段 */
export function trimPoly(pts: V2[], s0: number, s1: number): V2[] {
  const out: V2[] = [];
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    const d = dist(p, q);
    if (d < 1e-9) continue;
    const e0 = acc;
    const e1 = acc + d;
    const dir = mul(sub(q, p), 1 / d);
    if (e1 < s0) {
      acc = e1;
      continue;
    }
    if (e0 > s1) break;
    if (!out.length) out.push(add(p, mul(dir, Math.min(d, s0 - e0))));
    if (e1 <= s1) out.push(q);
    else {
      out.push(add(p, mul(dir, s1 - e0)));
      break;
    }
    acc = e1;
  }
  return out.length >= 2 ? out : [];
}

/** 腿在 [s0, s1] 弧长区间的折线（s 从节点向外） */
export function legSlice(topo: Topo, leg: Leg, s0: number, s1: number): V2[] {
  const pts = legPolyline(topo, leg);
  if (pts.length < 2) return [];
  const total = polyLen(pts);
  const a = Math.max(0, s0);
  const b = Math.min(total, s1);
  if (b - a < 0.3) return [];
  return trimPolyline(pts, a, total - b);
}

export { widthAt, profilesOf, trimPolyline, polyLen, mouthOf };
export type { Nd, Leg };
export const DEG_PER_RAD = DEG;
