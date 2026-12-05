/**
 * road3 · 转角基元
 *
 * 缘石回转（curb return）= 同时切于两条缘石线的圆弧。
 * 这里只做解析解，不采样；采样交给调用方（按 0.35m 离散）。
 *
 * 约定：`uA` / `uB` 是两条缘石线**远离节点**的方向，`C` 是两条线的交点。
 * 圆心在角平分线的**外侧**（远离路面），圆弧向路面内凹 —— 这就是把尖角削掉。
 */
import { crs, dot, len, mul, norm, sub, wrapPi } from './geom';
import type { V2 } from './geom';

export interface Line {
  p: V2;
  /** 单位方向 */
  d: V2;
}

/** 两条直线求交；平行/重合返回 null */
export function lineInt(a: Line, b: Line): { p: V2; t: number; u: number } | null {
  const den = crs(a.d, b.d);
  if (Math.abs(den) < 1e-6) return null;
  const w = sub(b.p, a.p);
  const t = crs(w, b.d) / den;
  const u = crs(w, a.d) / den;
  return { p: [a.p[0] + a.d[0] * t, a.p[1] + a.d[1] * t], t, u };
}

export interface Fillet {
  /** 两缘石线交点（尖角） */
  C: V2;
  /** 圆心 */
  O: V2;
  R: number;
  /** 切点距 C 的长度 */
  t: number;
  TA: V2;
  TB: V2;
  /** 起始角与有符号扫角（弧长 = |sweep|·R） */
  a0: number;
  sweep: number;
}

/**
 * 尖角 C 处的缘石回转。
 *
 * th 是两条缘石线在 C 处的夹角（0..π）。th → π 表示两条缘石几乎共线
 * （丁字口背面 / 直行贯通），此时没有转角，返回 null 让调用方画直线。
 * th → 0 表示两条腿几乎重叠，几何退化，同样返回 null。
 */
export function cornerFillet(C: V2, uA: V2, uB: V2, rWant: number, maxT = Infinity, inward = false): Fillet | null {
  const cosT = Math.max(-1, Math.min(1, dot(uA, uB)));
  const th = Math.acos(cosT);
  if (th < 0.22 || th > 2.92) return null;

  const bis = norm([uA[0] + uB[0], uA[1] + uB[1]]);
  if (len(bis) < 1e-6) return null;

  const tanHalf = Math.tan(th / 2);
  const sinHalf = Math.sin(th / 2);
  if (tanHalf < 1e-4 || sinHalf < 1e-4) return null;

  let t = rWant / tanHalf;
  if (t > maxT) t = Math.max(0.6, maxT);
  const R = Math.max(0.5, t * tanHalf);
  if (R < 1.05) return null;

  const TA: V2 = [C[0] + uA[0] * t, C[1] + uA[1] * t];
  const TB: V2 = [C[0] + uB[0] * t, C[1] + uB[1] * t];
  // uA / uB 是「从尖角 C 指向两侧口端点」的方向，bis 指向街角外侧。
  // 圆心取在 +bis（街角外侧）时，弧在两口端点之间**向外鼓**，把街角那块补圆 ——
  // 这正是缘石回转的形状；圆心放到 -bis 弧会朝路口里凹，路面会被啃掉一大块（实测面积 579→325m²）。
  const sgn = inward ? -1 : 1;
  const O: V2 = [C[0] + bis[0] * sgn * (R / sinHalf), C[1] + bis[1] * sgn * (R / sinHalf)];
  const a0 = Math.atan2(TA[1] - O[1], TA[0] - O[0]);
  const a1 = Math.atan2(TB[1] - O[1], TB[0] - O[0]);
  let sweep = wrapPi(a1 - a0);
  return { C, O, R, t, TA, TB, a0, sweep };
}

/**
 * 以两个口端点 P/Q 为端点的圆弧（弦弧）。
 *
 * 为什么不用「切于两条缘石线」的 `cornerFillet`：路口面的边界**必须**经过口端点
 * PL/PR（带体首末断面要和它逐点重合，否则不水密）。切点一旦落在口线内侧，
 * 环上就出现「先出去到口端点、再退回切点、再沿弧鼓出去」的 Z 折 ——
 * 视觉上就是一只耳朵带一个缺口（用户红圈的那四个角）。
 *
 * 弦弧把两个口端点直接连起来、只向外鼓 sag = k·弦长，环保持单调凸、
 * 端点原样保留，转角是圆过去的而不是一刀直切。
 */
export interface ChordArc {
  A: V2;
  B: V2;
  O: V2;
  R: number;
  a0: number;
  sweep: number;
}

export function chordArc(P: V2, Q: V2, toward: V2, k = 0.16, sagAbs?: number): ChordArc | null {
  const ab = sub(Q, P);
  const ch = Math.hypot(ab[0], ab[1]);
  if (ch < 0.25) return null;
  const mid: V2 = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2];
  let n: V2 = [-ab[1] / ch, ab[0] / ch];
  if (dot(sub(toward, mid), n) < 0) n = [-n[0], -n[1]];
  const sag = sagAbs !== undefined ? Math.max(0.05, Math.min(ch * 0.45, sagAbs)) : Math.max(0.15, Math.min(ch * 0.45, ch * k));
  const R = ch * ch / (8 * sag) + sag / 2;
  const O: V2 = [mid[0] - n[0] * (R - sag), mid[1] - n[1] * (R - sag)];
  const a0 = Math.atan2(P[1] - O[1], P[0] - O[0]);
  const a1 = Math.atan2(Q[1] - O[1], Q[0] - O[0]);
  return { A: P, B: Q, O, R, a0, sweep: wrapPi(a1 - a0) };
}

/**
 * 过三点 P → M → Q 的圆弧（M 是转角尖点 C）。
 *
 * 弦弧（`chordArc`）只连两个口端点、往外鼓一点点，弧的中部仍然落在 C 的内侧 ——
 * 等于每个角都被斜着削掉一块，路口看起来比路的包络小（用户说的"压缩路面"）。
 * 这条弧**穿过 C**，路口面至少铺到两条缘石的交点，角上是圆过去的、不是被切掉的。
 */
export function arcThroughP(P: V2, M: V2, Q: V2): ChordArc | null {
  const ax = P[0];
  const ay = P[1];
  const bx = M[0];
  const by = M[1];
  const cx = Q[0];
  const cy = Q[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-6) return null; // 三点共线
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const O: V2 = [(a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d];
  const R = Math.hypot(ax - O[0], ay - O[1]);
  if (!(R > 0.2) || R > 4000) return null;
  const a0 = Math.atan2(ay - O[1], ax - O[0]);
  const aM = Math.atan2(by - O[1], bx - O[0]);
  const a1 = Math.atan2(cy - O[1], cx - O[0]);
  // 选「经过 M」的那一段
  const norm = (v: number): number => {
    let x = v;
    while (x <= -Math.PI) x += Math.PI * 2;
    while (x > Math.PI) x -= Math.PI * 2;
    return x;
  };
  const ccw = (from: number, to: number): number => {
    let s = to - from;
    while (s <= 0) s += Math.PI * 2;
    while (s > Math.PI * 2) s -= Math.PI * 2;
    return s;
  };
  const sQ = ccw(a0, a1);
  const sM = ccw(a0, aM);
  let sweep = sM <= sQ ? sQ : sQ - Math.PI * 2;
  if (Math.abs(sweep) < 0.15) return null;
  // 端点必须严格落在 P / Q 上（水密要求）
  void norm;
  return { A: P, B: Q, O, R, a0, sweep };
}

/** 点到折线的最短距离（用于自交/重叠体检） */
export function distToPoly(p: V2, poly: V2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    let t = l2 > 1e-9 ? dot(sub(p, a), ab) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = a[0] + ab[0] * t - p[0];
    const dz = a[1] + ab[1] * t - p[1];
    const d = Math.hypot(dx, dz);
    if (d < best) best = d;
  }
  return best;
}

export const addV = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
export const mulV = (a: V2, s: number): V2 => mul(a, s);

