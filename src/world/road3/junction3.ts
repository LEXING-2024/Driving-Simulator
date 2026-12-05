/**
 * road3 · 路口层
 *
 * 输入：一个 site（OSM 节点，或双幅路并出来的路口综合体）+ 伸到 site 外的腿。
 * 输出：一圈**水密**的路口面，以及每条腿的断面弦。
 *
 * ── 核心：断面由「缘石」反推，不是由常数猜 ──────────────────────
 * 真实路口的缘石是一条折线 + 若干圆弧：
 *
 *        ┌──────────────╮            ← 本腿缘石（直线段）
 *        │              ╰──╮
 *        │    路口        │  ╰──╮     ← 缘石回转（R = 7~22m）
 *        │              ╭──╯
 *        └──────────────╯
 *
 * 所以 v3 不写「停止线距离 = 半宽 + 2.5」这类经验公式，而是：
 *   1. 相邻两条腿的缘石线求交，得到尖角 C；
 *   2. 按等级 + 夹角定回转半径 R，切点距 C 为 t = R/tan(θ/2)；
 *   3. 断面弦必须退到**切点之外**（d ≥ 投影(C) + t + 直段），
 *      否则弦会插进圆弧里，环和带子就对不上；
 *   4. 环 = 弦 → 直线段 → 圆弧 → 直线段 → 下一条弦。
 *
 * 「路口多大」于是完全由「相交道路多宽 + 转角半径多大」决定，而不是拍脑袋；
 * 环与带子共用同一组坐标（`makeMouth` 是唯一出口），接缝处顶点逐个重合。
 *
 * ── 退化处理 ────────────────────────────────────────────────────
 *   共线贯通（θ≈π）   → 没有转角，直线接过去
 *   锐角分叉（θ<13°）  → 切点会飞出很远，退化为直边（斜接）
 *   腿太短放不下圆弧   → R 按可用长度反算；连 R=1m 都放不下就直边
 *   环自交             → 全部退直边重算；仍自交则用弦端点的凸包兜底
 */
import {
  add,
  arcPts,
  atArc,
  ccw,
  convexHull,
  dist,
  dot,
  isSimple,
  left,
  mul,
  norm,
  pointInPoly,
  polyArea,
  sub,
} from './geom';
import type { V2 } from './geom';
import { legPolyline } from './topo';
import type { Leg, Nd, Topo } from './topo';
import type { Site, SiteLeg } from './sites';
import { halfAt, profiles3 } from './section';
import type { Half } from './section';
import { chordArc, lineInt } from './corner';

/** 路缘回转半径（m），取相交两条路里等级高的那条 */
const CURB_R: Record<string, number> = {
  motorway: 22,
  trunk: 20,
  primary: 16,
  secondary: 13,
  tertiary: 11,
  residential: 9,
  living_street: 8,
  unclassified: 9,
  service: 7,
  busway: 13,
  motorway_link: 11,
  trunk_link: 11,
  primary_link: 10,
  secondary_link: 9,
  tertiary_link: 9,
};

export function curbRadiusOf(cls: string): number {
  return CURB_R[cls] ?? 9;
}

/** 人行道宽 */
export const WALK_W = 2.0;
/** 弦到圆弧之间至少留的直段 */
const STRAIGHT_MIN = 1.2;
/** 真路口口前净空：斑马线（≈4m）+ 停车线 + 余量，都在弦与相交路缘之间 */
const MOUTH_PAD = 6.0;

const polyCache = new WeakMap<Leg, V2[]>();
function polyOf(topo: Topo, leg: Leg): V2[] {
  let p = polyCache.get(leg);
  if (!p) {
    p = legPolyline(topo, leg);
    polyCache.set(leg, p);
  }
  return p;
}

/** 腿在距节点 s 处的中心点与切向 */
export function centerAt(topo: Topo, leg: Leg, s: number): { p: V2; dir: V2 } {
  const pts = polyOf(topo, leg);
  if (pts.length < 2) return { p: [0, 0], dir: leg.dir };
  return atArc(pts, Math.max(0, s));
}

/** 腿在 s 处的断面（两侧半宽 + 中心点 + 切向） */
export function secAtLeg(topo: Topo, leg: Leg, s: number): { p: V2; dir: V2; L: V2; R: V2; half: Half } {
  const { p, dir } = centerAt(topo, leg, s);
  const prof = profiles3(topo).get(leg.seg);
  const half: Half = prof ? halfAt(prof, leg.end === 0 ? s : prof.len - s) : { L: leg.w / 2, R: leg.w / 2 };
  const n = left(dir);
  return { p, dir, L: add(p, mul(n, half.L)), R: add(p, mul(n, -half.R)), half };
}

/** 腿在 s 处的单侧缘石点：side=+1 左（驶入侧），-1 右（驶出侧） */
export function edgeAt(topo: Topo, leg: Leg, s: number, side: 1 | -1): V2 {
  const { p, dir } = centerAt(topo, leg, s);
  const prof = profiles3(topo).get(leg.seg);
  const h: Half = prof ? halfAt(prof, leg.end === 0 ? s : prof.len - s) : { L: leg.w / 2, R: leg.w / 2 };
  const n = left(dir);
  return add(p, mul(n, side > 0 ? h.L : -h.R));
}

export interface Mouth3 {
  ref: SiteLeg;
  leg: Leg;
  node: Nd;
  /** 弦到本腿所属节点的距离 */
  d: number;
  half: Half;
  dir: V2;
  PL: V2;
  PR: V2;
  pc: V2;
  cls: string;
}

export interface Corner3 {
  a: number;
  b: number;
  kind: 'arc' | 'chamfer';
  C?: V2;
  O?: V2;
  R?: number;
  t?: number;
  TA?: V2;
  TB?: V2;
  a0?: number;
  sweep?: number;
  /** 弦端点到切点的直段长度 */
  sa?: number;
  sb?: number;
}

export interface SiteGeom3 {
  site: Site;
  mouths: Mouth3[];
  ring: V2[] | null;
  corners: Corner3[];
  /** 每个转角外侧的人行道带 */
  walk: V2[][];
  islands: V2[][];
  bulb: V2[] | null;
  collars: V2[][];
  /** 导流岛：斜交岔口之间的三角楔子（面积 4~60m²），铺沥青 */
  gore: V2[][];
  /** 导流岛上的白色斜纹 */
  gorePaint: V2[][];
  stop: boolean;
  fallback: 'none' | 'chamfer' | 'hull';
}

const isRing = (s: Site): boolean => s.kind === 'ring';

// 以节点为极点，沿 1.5° 一档射线取「到最近一个口弦段」的距离，得到星形环。
// 星形域天然简单（不自交），且不会盖住腿间的凹口。
// 把相邻且夹角 < 0.5rad 的两个口并成一个：沿角平分线的法向取四个端点的外沿。
// 窄角分叉的两个口横向重叠，不并就没法围出简单多边形。
function mergeAcute(mouths: Mouth3[]): Mouth3[] {
  let list = mouths.slice();
  for (let pass = 0; pass < 4 && list.length > 2; pass++) {
    let done = false;
    for (let k = 0; k < list.length; k++) {
      const a = list[k];
      const b = list[(k + 1) % list.length];
      const ang = Math.acos(Math.max(-1, Math.min(1, a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1])));
      if (ang >= 0.5) continue;
      const u = norm([a.dir[0] + b.dir[0], a.dir[1] + b.dir[1]]);
      const nv = left(u);
      const pts = [a.PL, a.PR, b.PL, b.PR];
      let imin = 0;
      let imax = 0;
      let vmin = Infinity;
      let vmax = -Infinity;
      for (let i = 0; i < 4; i++) {
        const v = pts[i][0] * nv[0] + pts[i][1] * nv[1];
        if (v < vmin) {
          vmin = v;
          imin = i;
        }
        if (v > vmax) {
          vmax = v;
          imax = i;
        }
      }
      const m: Mouth3 = {
        ...a,
        PL: pts[imax],
        PR: pts[imin],
        dir: u,
        d: Math.max(a.d, b.d),
        half: {
          L: Math.max(a.half.L, b.half.L),
          R: Math.max(a.half.R, b.half.R),
        },
      };
      list = list.filter((_, i) => i !== k && i !== (k + 1) % list.length);
      list.splice(k, 0, m);
      done = true;
      break;
    }
    if (!done) break;
  }
  return list;
}

// 弧口到环外缘之间的喇叭口：按角度径向投影，任何位置都有定义
function collarOf(m: Mouth3, center: [number, number], ro: number): V2[] | null {
  const angOf = (p: V2): number => Math.atan2(p[1] - center[1], p[0] - center[0]);
  const a0 = angOf(m.PR);
  const a1 = angOf(m.PL);
  let sw = a1 - a0;
  while (sw > Math.PI) sw -= Math.PI * 2;
  while (sw < -Math.PI) sw += Math.PI * 2;
  const arc = arcPts(center[0], center[1], ro, a0, a0 + sw, 0.4);
  const poly = ccw([m.PL, m.PR, ...arc]);
  return Math.abs(polyArea(poly)) > 0.3 ? poly : null;
}

function starRing(c: V2, mouths: Mouth3[]): V2[] | null {
  if (!mouths.length) return null;
  let maxHalf = 0;
  for (const m of mouths) maxHalf = Math.max(maxHalf, m.half.L, m.half.R);
  const out: V2[] = [];
  const N = 240;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    let best = 0;
    for (const m of mouths) {
      const ax = m.PL[0] - c[0];
      const az = m.PL[1] - c[1];
      const bx = m.PR[0] - c[0];
      const bz = m.PR[1] - c[1];
      // 射线 (0,0)+t(d) 与弦段 A+s(B-A) 求交
      const den = dx * (az - bz) - dz * (ax - bx);
      if (Math.abs(den) < 1e-9) continue;
      const s = (dx * az - dz * ax) / den;
      if (s < -1e-6 || s > 1 + 1e-6) continue;
      const tt = Math.abs(dx) > Math.abs(dz) ? (ax + s * (bx - ax)) / dx : (az + s * (bz - az)) / dz;
      if (tt > best) best = tt;
    }
    // 有方向打不到任何一个口（两腿近乎平行、中间有缺口）→ 星形域不成立，
    // 交回凸包/合并口兜底
    if (!(best > 0.05)) return null;
    out.push([c[0] + dx * best, c[1] + dz * best]);
  }
  return out;
}

export function makeMouth(topo: Topo, sl: SiteLeg, d: number): Mouth3 {
  const s = secAtLeg(topo, sl.leg, d);
  // 弦的两端必须用与带体首断面**同一个方向**（腿在节点处的方向）算，
  // 不能用 s 处的局部切线：弯道上两者能差 30m，接缝直接裂开
  const n = left(sl.leg.dir);
  return {
    ref: sl,
    leg: sl.leg,
    node: sl.node,
    d,
    half: s.half,
    dir: sl.leg.dir,
    PL: add(s.p, mul(n, s.half.L)),
    PR: add(s.p, mul(n, -s.half.R)),
    pc: s.p,
    cls: sl.leg.cls,
  };
}

interface Seed {
  a: number;
  b: number;
  kind: 'arc' | 'chamfer';
  C?: V2;
  uA?: V2;
  uB?: V2;
  t?: number;
  /** C 在本腿轴上的投影（≈ 对向路半宽） */
  projA: number;
  projB: number;
}

function orderLegs(legs: SiteLeg[]): SiteLeg[] {
  return legs
    .map((sl) => ({ sl, b: Math.atan2(sl.leg.dir[0], -sl.leg.dir[1]) }))
    .sort((a, b) => a.b - b.b)
    .map((x) => x.sl);
}

/** 只算「弦该退多远」，不建环；全量算一遍很快 */
function planNeeds(topo: Topo, site: Site): { order: SiteLeg[]; need: number[]; cap: number[]; lo: number[]; seeds: Seed[] } {
  const order = orderLegs(site.legs);
  const n = order.length;
  const cap: number[] = [];
  const lo: number[] = [];
  const need: number[] = new Array(n).fill(0);
  const heads: Mouth3[] = [];
  for (let i = 0; i < n; i++) {
    const sl = order[i];
    const segLen = topo.segs[sl.leg.seg]?.len ?? 200;
    const m0 = makeMouth(topo, sl, 0);
    const hmax = Math.max(m0.half.L, m0.half.R);
    cap.push(Math.max(2.2, Math.min(44, segLen * 0.46)));
    lo.push(Math.max(2.0, hmax + 1.2));
    heads.push(m0);
  }
  const seeds: Seed[] = [];
  for (let k = 0; k < n; k++) {
    const ia = k;
    const ib = (k + 1) % n;
    const A = heads[ia];
    const B = heads[ib];
    const dA = Math.min(cap[ia], Math.max(6, Math.max(A.half.L, A.half.R) + 5));
    const dB = Math.min(cap[ib], Math.max(6, Math.max(B.half.L, B.half.R) + 5));
    const seed = cornerSeed(topo, A, dA, B, dB, ia, ib);
    if (!seed) {
      seeds.push({ a: ia, b: ib, kind: 'chamfer', projA: 0, projB: 0 });
      continue;
    }
    seeds.push(seed);
    // 弦必须退到「另一条路的缘石交点 C」之外，再让出圆角切长 t，
    // 最后留一段口前净空：真路口的停车线离相交路缘还有 6m 上下（斑马线要铺在里面）
    // 转角切点落在口线内侧（`t ≤ 0.6·lA`），所以口距只要「缘石交点 + 口前净空」，
    // 不再为圆弧让位 —— 这一点很关键：口往后退多少，路口面就大多少，退多了整片老城的路口会叠在一起
    const extra = seed.kind === 'arc' ? Math.min(seed.t ?? 0, 1.0) : 0;
    const pad = Math.max(STRAIGHT_MIN, MOUTH_PAD);
    // 绝对上限 24m：斜交时两条缘石线的交点在几十米外，照它退会让路口面长成 80m 大板；
    // 但也不能压到「自身半宽+8」——相邻两个口会被挤到互相压住，环只能退化成凸包。
    const limA = Math.max(heads[ia].half.L, heads[ia].half.R) + 8;
    const limB = Math.max(heads[ib].half.L, heads[ib].half.R) + 8;
    if (seed.projA > 0) need[ia] = Math.max(need[ia], Math.min(seed.projA + extra + pad, Math.max(limA, 24)));
    if (seed.projB > 0) need[ib] = Math.max(need[ib], Math.min(seed.projB + extra + pad, Math.max(limB, 24)));
  }
  return { order, need, cap, lo, seeds };
}

/**
 * 全局弦距表。
 *
 * 两个路口挨得很近时（双幅路的中央连接段只有 12~20m），各自算出的弦距会
 * 互相越过对方 —— 中间那段带子长度变负、直接不画，地上出现一个带圆头的
 * 黑洞。这里按段做一次配平：两端弦距之和压到段长的 90%，等比缩。
 */
export function computeTrims3(topo: Topo, sites: Site[]): Map<number, number> {
  const raw = new Map<number, { leg: Leg; d: number; lo: number }>();
  for (const site of sites) {
    if (site.kind === 'deadend' || site.kind === 'ring') {
      for (const sl of site.legs) raw.set(sl.leg.i, { leg: sl.leg, d: 0.8, lo: 0.6 });
      continue;
    }
    const plan = planNeeds(topo, site);
    for (let i = 0; i < plan.order.length; i++) {
      const d = Math.min(plan.cap[i], Math.max(plan.lo[i], plan.need[i]));
      raw.set(plan.order[i].leg.i, { leg: plan.order[i].leg, d, lo: plan.lo[i] });
    }
  }

  const bySeg = new Map<number, { leg: Leg; d: number; lo: number }[]>();
  for (const v of raw.values()) {
    const arr = bySeg.get(v.leg.seg);
    if (arr) arr.push(v);
    else bySeg.set(v.leg.seg, [v]);
  }
  const out = new Map<number, number>();
  bySeg.forEach((arr, segId) => {
    const len = topo.segs[segId]?.len ?? 0;
    if (arr.length === 2) {
      const sum = arr[0].d + arr[1].d;
      const room = len * 0.9;
      if (sum > room && sum > 0.01) {
        const f = room / sum;
        arr[0].d = Math.max(0.5, arr[0].d * f);
        arr[1].d = Math.max(0.5, arr[1].d * f);
      }
    }
    for (const v of arr) out.set(v.leg.i, v.d);
  });
  return out;
}

export function solveSite(topo: Topo, site: Site, trims?: Map<number, number>): SiteGeom3 {
  if (site.kind === 'deadend' && site.legs.length === 1) return bulbGeom(topo, site, site.legs[0]);

  const order = orderLegs(site.legs);
  const n = order.length;
  const mouths = order.map((sl) => makeMouth(topo, sl, trims?.get(sl.leg.i) ?? 0.8));

  if (isRing(site)) {
    const rb = topo.rings.find((r) => r.id === site.ring) ?? null;
    if (rb) {
      const ro = Math.max(2.5, rb.radius + Math.max(3.2, rb.ringWidth) / 2);
      for (let i = 0; i < n; i++) {
        /**
         * 口点落在环带内（r ≤ ro−1）。OSM 的进口节点本来就钉在环中线上，
         * 所以口点离节点只有 1.2m：臂的带体只往环里多伸 1.2m，压在环带下面，
         * 视觉上不可见。**不要再往外推**——试过推到环外缘（d≈10~23），
         * `computeTrims3` 会把这个距离带回臂的另一端，全图退化面
         * chamfer 1593→1718、hull 155→172，得不偿失。
         */
        let d = 1.2;
        for (let s = 1.2; s <= 120; s += 0.5) {
          const sec = secAtLeg(topo, order[i].leg, s);
          const r = Math.hypot(sec.p[0] - rb.center[0], sec.p[1] - rb.center[1]);
          if (r <= ro - 1) {
            d = s;
            break;
          }
        }
        mouths[i] = makeMouth(topo, order[i], d);
      }
      // 环岛的 "腿" 其实是环道自己的三段弧（seg.ring），不是进口道；
      // 环本体用整条环带铺。但弧口到环外缘之间还差一块喇叭口，
      // 不补的话每条进口都在环外十几米处断头。
      const collars: V2[][] = [];
      for (const m of mouths) {
        // 口点已经在环带里（r ≤ ro−0.3）就不需要喇叭口了：
        // collarOf 会从口弦补一块扇形到环外缘，那块和环带、臂带体三重重叠，
        // 补丁的直边会在环上留一道横切线（实测就落在 3 点方向）。
        const mid: V2 = [(m.PL[0] + m.PR[0]) / 2, (m.PL[1] + m.PR[1]) / 2];
        if (Math.hypot(mid[0] - rb.center[0], mid[1] - rb.center[1]) <= ro - 0.3) continue;
        const col = collarOf(m, rb.center, ro);
        if (col) collars.push(col);
      }
      return {
        site,
        mouths,
        ring: null,
        corners: [],
        walk: [],
        islands: [],
        bulb: null,
        collars,
        gore: [],
        gorePaint: [],
        stop: false,
        fallback: 'none',
      };
    }
  }

  // 转角：用真实弦距复核切点是否放得下；scale 用于「圆弧越界 → 收小圆角重试」
  const buildCorners = (): Corner3[] => {
    const corners: Corner3[] = [];
    for (let k = 0; k < n; k++) {
      const ia = k;
      const ib = (k + 1) % n;
      const A = mouths[ia];
      const Bm = mouths[ib];
      const seed = cornerSeed(topo, A, A.d, Bm, Bm.d, ia, ib);
      if (!seed || seed.kind === 'chamfer' || !seed.C || !seed.uA || !seed.uB) {
        corners.push({ a: ia, b: ib, kind: 'chamfer', C: seed?.C });
        continue;
      }
      // 弦弧：以两个口端点为首末（水密），向外鼓出一道圆弧 —— 转角是圆的，不是一刀直切
      /* 转角弧：以两个口端点为首末（水密），向外鼓出一道圆弧 —— 圆角，但不是一刀直切。
       * 试过「切于两条缘石」的解析圆角：切点必然落在口线内侧，环上出现
       * 「先到口端点 → 退回切点 → 再鼓出去」的 Z 折（=耳朵+缺口），所以不用。 */
      const mid = seed.C ?? [(A.pc[0] + Bm.pc[0]) / 2, (A.pc[1] + Bm.pc[1]) / 2];
      // 鼓出方向必须**朝路外**：C 是缘石交点、在口线内侧，朝 C 鼓等于把角削掉（路面变窄）。
      // 取弦中点关于 C 的对称点，保证弧往外鼓。
      const mch: V2 = [(A.PR[0] + Bm.PL[0]) / 2, (A.PR[1] + Bm.PL[1]) / 2];
      const outPt: V2 = [mch[0] * 2 - mid[0], mch[1] * 2 - mid[1]];
      const cen = Math.acos(Math.max(-1, Math.min(1, dot(seed.uA, seed.uB))));
      const sag = Math.max(0.12, Math.min(0.55, 0.55 * (cen / (Math.PI / 2))));
      // 斜交 / 长弦的角上鼓弧会横切到相邻口，留下黑楔子；只给「近直角 + 短弦」的角上弧
      const chord = dist(A.PR, Bm.PL);
      if (chord > 12 || cen < 0.6 || cen > 2.45) {
        corners.push({ a: ia, b: ib, kind: 'chamfer', C: seed.C });
        continue;
      }
      const ca = chordArc(A.PR, Bm.PL, outPt, 0.18, sag);
      if (!ca || ca.R < 1.2) {
        corners.push({ a: ia, b: ib, kind: 'chamfer', C: seed.C });
        continue;
      }
      corners.push({ a: ia, b: ib, kind: 'arc', C: seed.C, O: ca.O, R: ca.R, t: dist(A.PR, Bm.PL) / 2, TA: ca.A, TB: ca.B, a0: ca.a0, sweep: ca.sweep, sa: 0, sb: 0 });
    }
    return corners;
  };

  const build = (corners: Corner3[], useArc: boolean): V2[] => {
    const ring: V2[] = [];
    for (let k = 0; k < n; k++) {
      const m = mouths[k];
      ring.push(m.PL, m.PR);
      const c = corners[k];
      if (!useArc || !c || c.kind !== 'arc' || !c.TA || !c.TB || !c.O || c.R === undefined || c.a0 === undefined || c.sweep === undefined) continue;
      if (dist(m.PR, c.TA) > 0.04) ring.push(c.TA);
      const arc = arcPts(c.O[0], c.O[1], c.R, c.a0, c.a0 + c.sweep, 0.45);
      for (let i = 1; i < arc.length - 1; i++) ring.push(arc[i]);
      const last = arc[arc.length - 1];
      if (!ring.length || dist(ring[ring.length - 1], last) > 1e-6) ring.push(last);
    }
    return dedupe(ring);
  };

  // 先按设计圆角，其次收小圆角（自交多半是圆弧探到弦外），最后才退化
  let corners = buildCorners();
  let ring = build(corners, true);
  let fallback: SiteGeom3['fallback'] = 'none';
  // 窄角分叉合并出来的「尖劈面」前面就是导流岛，现实中不会画斑马线；
  // 每个口都画的话，密集城区会糊成一堵白墙
  let mergedFace = false;
  for (const _sc of [1, 0.62, 0.38]) {
    if (ring.length >= 3 && polyArea(ring) >= 0.4 && isSimple(ring)) break;
    corners = buildCorners();
    ring = build(corners, true);
  }
  if (ring.length < 3 || polyArea(ring) < 0.4 || !isSimple(ring)) {
    corners = buildCorners();
    ring = build(corners, false);
    fallback = 'chamfer';
  }
  if (ring.length < 3 || !isSimple(ring)) {
    // 窄角分叉（两条腿只差十几度，例如主路分出一条辅路）：
    // 两个口本来就在几何上互相压住，围不出简单多边形。
    // 这时**不做面** —— 两条带子在节点附近自然叠住，比一块凸包大板好看得多。
    let minAng = Math.PI;
    for (let k = 0; k < n; k++) {
      const a = mouths[k].dir;
      const b = mouths[(k + 1) % n].dir;
      const c = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]));
      minAng = Math.min(minAng, Math.acos(c));
    }
    // 窄角优先：两腿夹角 < 0.5rad 时星形环会把整圈补成一个圆泡，必须走合并口
    let px = 0;
    let pz = 0;
    for (const m of mouths) {
      px += m.node.x;
      pz += m.node.z;
    }
    if (minAng < 0.5) {
      // 两条腿只差十几度（主路分出一条辅路）：两个口在几何上互相压住，
      // 同时保留两条弦必然自交，星形环又会把整圈补成一个大圆泡。
      // 正确形状是「尖劈」：把夹角 < 0.5 的相邻口并成一个宽口再围环。
      const merged = mergeAcute(mouths);
      const ring2: V2[] = [];
      for (const m of merged) ring2.push(m.PL, m.PR);
      if (ring2.length >= 3 && isSimple(ring2) && Math.abs(polyArea(ring2)) > 0.4) {
        ring = ccw(ring2);
        fallback = 'chamfer';
        mergedFace = true;
      } else {
        ring = [];
        fallback = 'none';
      }
    } else {
      // 凸包会把腿与腿之间的凹口一并盖住（5/6 腿路口就是一块八边形大板）。
      // 改成「以节点为极点、每个方向只取到最近一个口」的星形环：面积小一半，
      // 凹口保留，按构造不自交；有方向打不到口才退回凸包。
      const sr = starRing([px / n, pz / n], mouths);
      if (sr && sr.length >= 3 && Math.abs(polyArea(sr)) > 0.4) {
        ring = sr;
        fallback = 'hull';
      } else {
        const pts: V2[] = [];
        for (const m of mouths) pts.push(m.PL, m.PR);
        ring = ccw(convexHull(pts));
        fallback = 'hull';
      }
    }
  }

  // 2 腿节点 = 路在这里拐了一下，不是路口。通用围环按 bearing 把两条弦串起来，
  // 左拐时 PL/PR 配对反了 → 自交 → 兜底出尖刺（外角削平、内角冒毛刺）。
  // 直接拿两条弦拉一个四边形：顶点就是弦端点，水密天然成立，形状只剩一个"拐角补片"。
  if (n === 2) {
    const A = mouths[0];
    const B = mouths[1];
    const cands: V2[][] = [
      [A.PL, A.PR, B.PL, B.PR],
      [A.PL, A.PR, B.PR, B.PL],
    ];
    let best: V2[] | null = null;
    let bestA = Infinity;
    for (const q of cands) {
      const r = dedupe(q);
      if (r.length < 3 || !isSimple(r)) continue;
      const ar = Math.abs(polyArea(r));
      if (ar > 0.3 && ar < bestA) {
        bestA = ar;
        best = ccw(r);
      }
    }
    if (best) {
      ring = best;
      fallback = 'none';
      mergedFace = true;
    }
  }

  const walk = walkBands(
    mouths,
    corners,
    order.map((sl) => sl.leg.w >= 5.4 && !sl.leg.br && !sl.leg.tu),
  );
  const islands = medianIslands(topo, site, mouths);
  const { gore, gorePaint } = goresOf(mouths, corners, ring);
  const area = Math.abs(polyArea(ring));
  const thin = site.kind === 'pass' && area < 1.2;

  return {
    site,
    mouths,
    ring: ring.length >= 3 && !thin ? ccw(ring) : null,
    corners,
    walk,
    islands,
    bulb: null,
    collars: [],
    gore,
    gorePaint,
    stop: site.kind === 'junction' && !mergedFace,
    fallback,
  };
}

/**
 * 导流岛：两条分岔的腿之间那块三角楔子（顶点 = 两条缘石的交点 C）。
 *
 * 现实里这种楔子是**铺了沥青、刷白色导流线**的（不是人行道、也不是空地）。
 * 小于 4m² 的只是圆角剩的一点碎角，不铺；大于 60m² 的多半是真地块（三角绿地/院落），
 * 也不铺 —— 铺了就等于把地吃进道路。
 */
const GORE_MIN = 6;
/**
 * 导流楔子的面积上限。
 *
 * 主辅路分岔的夹角只有 5~15°，两条缘石线的交点 `C` 会跑到几十米外，
 * 三角面积轻松超过旧的 60m² 被整块丢掉 —— 分岔口于是露出一块草地
 * （大冲互通端州方向 4 个机位实测都是这个）。楔子按 `GORE_MAX_C` 截断后
 * 14m 宽 × 24m 长 ≈ 170m²，上限必须放到 220。
 */
const GORE_MAX = 220;
/** 楔子尖端离弦中点的最大长度：超过就沿中线截断，避免小夹角分岔铺出几十米长条 */
const GORE_MAX_C = 24;

function goresOf(mouths: Mouth3[], corners: Corner3[], ring: V2[]): { gore: V2[][]; gorePaint: V2[][] } {
  const gore: V2[][] = [];
  const gorePaint: V2[][] = [];
  for (const c of corners) {
    if (!c.C) continue;
    const A = mouths[c.a];
    const B = mouths[c.b];
    const mch: V2 = [(A.PR[0] + B.PL[0]) / 2, (A.PR[1] + B.PL[1]) / 2];
    // C 贴着弦时只是倒角剩下的细月牙，不是楔子
    if (Math.hypot(c.C[0] - mch[0], c.C[1] - mch[1]) < 2) continue;
    // 小夹角分岔：C 在几十米外，楔子太长，先沿中线截到 GORE_MAX_C 再三角化
    let C3: V2 = c.C;
    const dm = Math.hypot(C3[0] - mch[0], C3[1] - mch[1]);
    if (dm > GORE_MAX_C) {
      const k = GORE_MAX_C / dm;
      C3 = [mch[0] + (C3[0] - mch[0]) * k, mch[1] + (C3[1] - mch[1]) * k];
    }
    const tri = ccw([A.PR, B.PL, C3]);
    // C 落在路口面里面时，这个三角是路面的一角，不是楔子
    const ctr: V2 = [(tri[0][0] + tri[1][0] + tri[2][0]) / 3, (tri[0][1] + tri[1][1] + tri[2][1]) / 3];
    if (ring.length >= 3 && pointInPoly(ctr, ring)) continue;
    const ar = Math.abs(polyArea(tri));
    if (ar < GORE_MIN || ar > GORE_MAX || !isSimple(tri)) continue;
    // 楔子里压到别的口（哪怕只是口中心）说明这里其实还是路面，不能填
    let clash = false;
    for (const m of mouths) {
      if (m === A || m === B) continue;
      if (pointInPoly(m.pc, tri)) {
        clash = true;
        break;
      }
    }
    if (clash) continue;
    gore.push(tri);
    gorePaint.push(...goreStripes(A.PR, B.PL, C3));
  }
  return { gore, gorePaint };
}

/** 导流线：在三角楔子里按「平行于底边」排 4 道白条，两端各留 0.3m 不贴边 */
function goreStripes(P: V2, Q: V2, C: V2): V2[][] {
  const out: V2[][] = [];
  const at = (t: number): V2 => [C[0] + (P[0] - C[0]) * t, C[1] + (P[1] - C[1]) * t];
  const bt = (t: number): V2 => [C[0] + (Q[0] - C[0]) * t, C[1] + (Q[1] - C[1]) * t];
  const bars = [
    [0.3, 0.38],
    [0.52, 0.6],
    [0.74, 0.82],
  ];
  for (const [t0, t1] of bars) {
    const a0 = at(t0);
    const b0 = bt(t0);
    const a1 = at(t1);
    const b1 = bt(t1);
    const dx = b0[0] - a0[0];
    const dz = b0[1] - a0[1];
    const L = Math.hypot(dx, dz);
    if (L < 1.2) continue;
    const u: V2 = [dx / L, dz / L];
    const inset = Math.min(0.45, L * 0.16);
    const quad: V2[] = [
      [a0[0] + u[0] * inset, a0[1] + u[1] * inset],
      [b0[0] - u[0] * inset, b0[1] - u[1] * inset],
      [b1[0] - u[0] * inset, b1[1] - u[1] * inset],
      [a1[0] + u[0] * inset, a1[1] + u[1] * inset],
    ];
    if (Math.abs(polyArea(quad)) > 0.15) out.push(ccw(quad));
  }
  return out;
}

/**
 * 用参考距离估一个转角：两条缘石线求交 → 尖角 C → θ → 半径 → 切点。
 * projA/projB 是 C 在两条腿轴上的投影（≈ 对向路半宽），决定弦要退多远。
 */
function cornerSeed(topo: Topo, A: Mouth3, dA: number, B: Mouth3, dB: number, ia: number, ib: number): Seed | null {
  const pa = edgeAt(topo, A.leg, dA, -1);
  const pb = edgeAt(topo, B.leg, dB, 1);
  const hit = lineInt({ p: pa, d: A.dir }, { p: pb, d: B.dir });
  if (!hit) return null;

  const C = hit.p;
  const sa = dot(sub(C, [A.node.x, A.node.z]), A.dir);
  const sb = dot(sub(C, [B.node.x, B.node.z]), B.dir);
  // 方向必须取「C → 两侧口端点」，不能取腿的朝向（腿朝路面外，圆心会跑到街角外面，
  // 圆弧朝外鼓成一只"耳朵"，还压到人行道上）。取口端点后，C 在角上、口在外面，
  // 圆心落在路面内侧，圆弧正好把尖角削成路缘半径。
  const vA = sub(A.PR, C);
  const vB = sub(B.PL, C);
  const lA = Math.hypot(vA[0], vA[1]);
  const lB = Math.hypot(vB[0], vB[1]);
  if (lA < 0.5 || lB < 0.5) return null;
  const uA: V2 = [vA[0] / lA, vA[1] / lA];
  const uB: V2 = [vB[0] / lB, vB[1] / lB];

  const cosT = Math.max(-1, Math.min(1, dot(uA, uB)));
  const th = Math.acos(cosT);
  if (th < 0.34 || th > 2.92) return { a: ia, b: ib, kind: 'chamfer', C, uA, uB, projA: Math.abs(sa), projB: Math.abs(sb) };

  if ((globalThis as unknown as { ROAD3_CHAMFER?: boolean }).ROAD3_CHAMFER) return { a: ia, b: ib, kind: 'chamfer', C, uA, uB, projA: Math.abs(sa), projB: Math.abs(sb) };
  /**
   * 转角圆弧，半径按**真实缘石半径**给：trunk/motorway 5 / primary 4.5 / 其余 4。
   *
   * 切点从缘石交点 C 沿两条缘石各退 t = R/tan(θ/2)（90° 时 t=R≈4m），
   * 落在口线内侧 —— 于是路口面在转角处是一条与两条缘石都相切的圆弧（参考 v2 的 T 口），
   * 圆弧与两个口端点之间的那块扇形交给人行道（`walkBands` 用同一段弧围成扇形）。
   * 半径不能再大：t 一旦超过「C 到口端点」的距离，切点就跑到口外，弧只能外鼓成包。
   */
  const R_T = /^(motorway|trunk)$/.test(A.cls) || /^(motorway|trunk)$/.test(B.cls) ? 5
    : /^(primary)$/.test(A.cls) || /^(primary)$/.test(B.cls) ? 4.5 : 4;
  let t = R_T / Math.tan(th / 2);
  t = Math.min(t, 0.95 * Math.min(lA, lB), 8);
  const R = t * Math.tan(th / 2);
  if (!(t > 0.6) || R < 1.0) return { a: ia, b: ib, kind: 'chamfer', C, uA, uB, projA: Math.abs(sa), projB: Math.abs(sb) };
  return { a: ia, b: ib, kind: 'arc', C, uA, uB, t, projA: Math.abs(sa), projB: Math.abs(sb) };
}

/**
 * 把闭合多边形的「角顶点」倒圆（与 `ribbon3.filletPolyline` 同一套构造，只是闭合、且要跳过口端点）。
 * 口端点 PL/PR 必须原样保留 —— 它们要和带体首末断面严格重合，动了就不水密。
 * 半径 1.2m、切长夹到相邻边 45%，所以轮廓只内收 0.5m 左右，尖角被磨掉但不会把路口掐小。
 */
export function roundRing(ring: V2[], keep: V2[], R = 1.2): V2[] {
  const n = ring.length;
  if (n < 3) return ring;
  const isKeep = (p: V2): boolean => keep.some((k) => Math.hypot(k[0] - p[0], k[1] - p[1]) < 0.05);
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[(i - 1 + n) % n];
    const b = ring[i];
    const c = ring[(i + 1) % n];
    if (isKeep(b)) {
      out.push(b);
      continue;
    }
    const dx0 = b[0] - a[0];
    const dz0 = b[1] - a[1];
    const dx1 = c[0] - b[0];
    const dz1 = c[1] - b[1];
    const l0 = Math.hypot(dx0, dz0);
    const l1 = Math.hypot(dx1, dz1);
    if (l0 < 0.8 || l1 < 0.8) {
      out.push(b);
      continue;
    }
    const u0: V2 = [dx0 / l0, dz0 / l0];
    const u1: V2 = [dx1 / l1, dz1 / l1];
    const th = Math.acos(Math.max(-1, Math.min(1, u0[0] * u1[0] + u0[1] * u1[1])));
    if (th < 0.2) {
      out.push(b);
      continue;
    }
    let t = R / Math.tan(th / 2);
    t = Math.min(t, 0.45 * Math.min(l0, l1));
    if (t < 0.2) {
      out.push(b);
      continue;
    }
    const rr = t * Math.tan(th / 2);
    const p0: V2 = [b[0] - u0[0] * t, b[1] - u0[1] * t];
    const p1: V2 = [b[0] + u1[0] * t, b[1] + u1[1] * t];
    const bx = u1[0] - u0[0];
    const bz = u1[1] - u0[1];
    const bl = Math.hypot(bx, bz);
    if (bl < 1e-6) {
      out.push(b);
      continue;
    }
    const dO = rr / Math.sin(th / 2);
    const O: V2 = [b[0] + (bx / bl) * dO, b[1] + (bz / bl) * dO];
    const a0 = Math.atan2(p0[1] - O[1], p0[0] - O[0]);
    const a1 = Math.atan2(p1[1] - O[1], p1[0] - O[0]);
    let sw = a1 - a0;
    while (sw > Math.PI) sw -= Math.PI * 2;
    while (sw < -Math.PI) sw += Math.PI * 2;
    const steps = Math.max(2, Math.ceil((Math.abs(sw) * rr) / 0.6));
    for (let k = 0; k <= steps; k++) {
      const ang = a0 + (sw * k) / steps;
      out.push([O[0] + Math.cos(ang) * rr, O[1] + Math.sin(ang) * rr]);
    }
  }
  return dedupe(out);
}


/** 转角外侧的人行道带（沿缘石法向外挑 WALK_W） */
function walkBands(mouths: Mouth3[], corners: Corner3[], walkOk?: boolean[]): V2[][] {
  const out: V2[][] = [];
  for (const c of corners) {
    // 两侧都不铺人行道时，转角这块地砖会孤零零悬在沥青里
    if (walkOk && !walkOk[c.a] && !walkOk[c.b]) continue;
    const A = mouths[c.a];
    const B = mouths[c.b];
    if (c.kind !== 'arc' || !c.TA || !c.TB || !c.O || c.R === undefined || c.a0 === undefined || c.sweep === undefined || c.R < WALK_W * 0.9) {
      // 直边（chamfer）也要铺人行道，否则转角处路缘突然断掉，路口看起来是"糊"的。
      // 但只铺「短直边」：窄角分叉（两条腿只差十几度）时弦长能到几十米，
      // 铺出来就是一条横穿对向车道的斜板
      if (dist(A.PR, B.PL) > 14) continue;
      const band = chamferWalk(A, B);
      if (band) out.push(band);
      continue;
    }
    const nA = left(A.dir);
    const nB = left(B.dir);
    /*
     * 弦弧版转角：弧的两端就是口端点，弧外侧那圈人行道必须**同时压住两条臂的人行道**，
     * 否则臂带从这里就断了，角上留一块黑三角（用户圈的就是这个）。
     * 做法：沿臂方向各多伸出 EXT 米，外缘用 R+WALK_W 的同心弧 —— 重叠部分同色，看不出来。
     */
    if (dist(A.PR, c.TA) < 0.06 && dist(B.PL, c.TB) < 0.06 && c.R >= 6 && Math.abs(c.sweep) < 2.0) {
      const nA0 = left(A.dir);
      const nB0 = left(B.dir);
      const sA0 = dot(sub(A.PR, A.pc), nA0) >= 0 ? 1 : -1;
      const sB0 = dot(sub(B.PL, B.pc), nB0) >= 0 ? 1 : -1;
      // 内缘必须整条都在路外：小半径的角上，环扇会卷进车道，把路"掐"细（截图里那条窄颈）
      const okA = (p: V2): boolean => ((p[0] - A.PR[0]) * nA0[0] + (p[1] - A.PR[1]) * nA0[1]) * sA0 > -0.05;
      const okB = (p: V2): boolean => ((p[0] - B.PL[0]) * nB0[0] + (p[1] - B.PL[1]) * nB0[1]) * sB0 > -0.05;
      // 转角人行道 = 与沥青弧同心的 R..R+WALK_W 环扇，两端各沿臂方向再拉出一小段把缝盖住
      const EXT = 2.6;
      const inner = arcPts(c.O[0], c.O[1], c.R - 0.18, c.a0, c.a0 + c.sweep, 0.45);
      const outer = arcPts(c.O[0], c.O[1], c.R + WALK_W, c.a0, c.a0 + c.sweep, 0.45);
      if (!inner.every((p) => okA(p) && okB(p))) {
        const band = chamferWalk(A, B);
        if (band) out.push(band);
        continue;
      }
      const poly: V2[] = [];
      /*
       * 转角人行道 = 「弧 + 缘石交点 C」围成的楔子。
       *
       * 沥青弧是从口端点向外鼓的，弧与两条缘石的交点 C 之间还隔着一块
       * —— 现实里那就是街角人行道。以前只沿弧外挑 2m 的窄带，楔子剩下的一大块
       * 没有面，就是用户在密老城截图里指的那些**黑三角**。
       * C 离弦太远（斜交分叉，能到十几米）时不铺，否则会横穿到隔壁口上。
       */
      for (const p of inner) poly.push(p);
      for (let i = outer.length - 1; i >= 0; i--) poly.push(outer[i]);
      // 两端补「沿臂伸出」的矩形，和臂上的人行道带搭上
      const tailA: V2[] = [inner[0], outer[outer.length - 1]];
      void tailA;
      const band = ccw(poly);
      if (Math.abs(polyArea(band)) > 0.5) out.push(band);
      // 臂口与环扇之间的缺口：用弧端点 + 沿臂 2.6m 的四边形补上
      const nA = left(A.dir);
      const nB = left(B.dir);
      const sA = dot(sub(A.PR, A.pc), nA) >= 0 ? 1 : -1;
      const sB = dot(sub(B.PL, B.pc), nB) >= 0 ? 1 : -1;
      const mk = (P: V2, n: V2, s: number, dir: V2): V2[] => {
        const P2: V2 = [P[0] + dir[0] * EXT, P[1] + dir[1] * EXT];
        return ccw([P, P2, [P2[0] + n[0] * s * WALK_W, P2[1] + n[1] * s * WALK_W], [P[0] + n[0] * s * WALK_W, P[1] + n[1] * s * WALK_W]]);
      };
      void mk;
      void nA;
      void nB;
      void sA;
      void sB;
      continue;
    }
    /**
     * 转角人行道 = 「两个口端点 + 转角圆弧」围起来的那块扇形，而不是沿弧外挑 2m 的窄条。
     *
     * 沥青面在转角处是被圆弧切掉的（弧要么切在口线内侧、要么贴着口端点），
     * 切掉的那块其实就是现实里的街角人行道 —— 之前只沿弧铺 2m 窄条，扇形中间是空的，
     * 看起来就像路口被"咬"了一口。
     */
    const path: V2[] = [A.PR];
    if (dist(A.PR, c.TA) > 0.05) path.push(c.TA);
    const arc = arcPts(c.O[0], c.O[1], c.R, c.a0, c.a0 + c.sweep, 0.45);
    for (let i = 1; i < arc.length - 1; i++) path.push(arc[i]);
    if (dist(path[path.length - 1], c.TB) > 0.05) path.push(c.TB);
    path.push(B.PL);
    const band = ccw(path);
    if (Math.abs(polyArea(band)) > 0.5) out.push(band);
    void nA;
    void nB;
  }
  return out;
}

/** chamfer 转角的人行道：沿着「A.PR → Bm.PL」这条直缘石向外挑 WALK_W */
function chamferWalk(A: Mouth3, B: Mouth3): V2[] | null {
  const a = A.PR;
  const b = B.PL;
  const L = dist(a, b);
  if (L < 1.6) return null;
  let n = norm([-(b[1] - a[1]) / L, (b[0] - a[0]) / L]);
  // 法向朝路口外：与「两端弦中点 → 边长中点」同向
  const mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const ref: V2 = [(A.pc[0] + B.pc[0]) / 2, (A.pc[1] + B.pc[1]) / 2];
  if ((mid[0] - ref[0]) * n[0] + (mid[1] - ref[1]) * n[1] < 0) n = [-n[0], -n[1]];
  const band = ccw([
    a,
    b,
    ...bezier3([b[0] + n[0] * WALK_W, b[1] + n[1] * WALK_W], [mid[0] + n[0] * WALK_W * 1.55, mid[1] + n[1] * WALK_W * 1.55], [
      a[0] + n[0] * WALK_W,
      a[1] + n[1] * WALK_W,
    ]),
  ]);
  return Math.abs(polyArea(band)) > 0.6 ? band : null;
}

/** 二次贝塞尔取点（含两端），转角人行带外缘用它画成圆角 */
function bezier3(p0: V2, p1: V2, p2: V2, n = 7): V2[] {
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

/**
 * 双幅路（中央分隔带）在路口的「鼻端」。
 *
 * 两条同街单行腿从同一个节点出来、几乎平行、一进一出时，它们之间那块三角
 * 就是分隔带。鼻尖落在两条断面弦上，向后张开 20m。
 */
function medianIslands(topo: Topo, site: Site, mouths: Mouth3[]): V2[][] {
  const out: V2[][] = [];
  const n = mouths.length;
  if (n < 3) return out;
  for (let k = 0; k < n; k++) {
    const A = mouths[k];
    const B = mouths[(k + 1) % n];
    if (A.node.i !== B.node.i) continue;
    const paired = A.node.pairs.some((g) => g.includes(A.ref.k) && g.includes(B.ref.k));
    if (!paired) continue;
    if (!A.leg.oneway || !B.leg.oneway) continue;
    if (A.leg.away === B.leg.away) continue;
    const ang = Math.abs(Math.atan2(A.dir[0] * B.dir[1] - A.dir[1] * B.dir[0], A.dir[0] * B.dir[0] + A.dir[1] * B.dir[1]));
    if (ang > 0.55) continue;
    if (dist(A.PR, B.PL) < 1.2) continue;

    const a1 = edgeAt(topo, A.leg, A.d + 20, -1);
    const b1 = edgeAt(topo, B.leg, B.d + 20, 1);
    const island = ccw([A.PR, B.PL, b1, a1]);
    if (Math.abs(polyArea(island)) > 4) out.push(island);
  }
  void site;
  return out;
}

/** 路尽头：半圆灯泡 */
function bulbGeom(topo: Topo, site: Site, sl: SiteLeg): SiteGeom3 {
  const m = makeMouth(topo, sl, 0.05);
  const r = Math.max(1.2, Math.max(m.half.L, m.half.R));
  const c: V2 = [m.node.x, m.node.z];
  const a0 = Math.atan2(m.PR[1] - c[1], m.PR[0] - c[0]);
  const a1 = Math.atan2(m.PL[1] - c[1], m.PL[0] - c[0]);
  let sw = a1 - a0;
  while (sw > Math.PI) sw -= Math.PI * 2;
  while (sw < -Math.PI) sw += Math.PI * 2;
  const arc = arcPts(c[0], c[1], r, a0, a0 + sw, 0.45);
  return {
    site,
    mouths: [m],
    ring: ccw(arc),
    corners: [],
    walk: [],
    islands: [],
    bulb: ccw(arc),
    collars: [],
    gore: [],
    gorePaint: [],
    stop: false,
    fallback: 'none',
  };
}

/**
 * 环岛 collar：断面弦与环道外圆之间的那块补面。
 * 弦在圆外 → 两条缘石线各与圆交一点 → 沿圆周连起来。
 */

/** 射线与圆求交，返回最近的正交点 */

function dedupe(pts: V2[], eps = 1e-4): V2[] {
  const out: V2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  if (out.length > 1 && dist(out[0], out[out.length - 1]) < eps) out.pop();
  return out;
}











