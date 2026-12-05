/**
 * road2 · 转向轨迹。
 *
 * 一条轨迹 = 直线 + 定半径圆弧 + 直线（fillet），这是车辆真实转弯的几何：
 * 圆弧段曲率恒定，两端与进出腿的中心线严格相切。
 *
 * 三种退化情形各有专门处理：
 *   - 近同向（<2.6°）：并道/匝道汇入，直接连线（渐近线本身就是渐变段）
 *   - 近反向（>150°）：掉头，切线交点跑到无穷远，改用切线控制的贝塞尔
 *   - 交点在起点后方：几何退化，同样退贝塞尔
 */
import { add, angOf, arcPts, crs, dist, dot, left, mul, norm, polyLen, sub, turnAngle, wrapPi } from './geom';
import type { V2 } from './geom';

export type PathKind = 'through' | 'left' | 'right' | 'uturn' | 'merge';

export interface Path {
  kind: PathKind;
  /** 有符号转角，左负右正 */
  ang: number;
  /** 圆弧半径；贝塞尔/直线段为 Infinity */
  R: number;
  /** 中心线 */
  pts: V2[];
  /** 每点半宽（沿弧长线性过渡） */
  hw: number[];
  len: number;
}

/** 小客车最小转弯半径 */
export const R_MIN = 4.6;

const DEG = 180 / Math.PI;

function bezier(p0: V2, p1: V2, p2: V2, p3: V2, n = 16): V2[] {
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const m = 1 - t;
    const w0 = m * m * m;
    const w1 = 3 * m * m * t;
    const w2 = 3 * m * t * t;
    const w3 = t * t * t;
    out.push([
      p0[0] * w0 + p1[0] * w1 + p2[0] * w2 + p3[0] * w3,
      p0[1] * w0 + p1[1] * w1 + p2[1] * w2 + p3[1] * w3,
    ]);
  }
  return out;
}

function smooth(pts: V2[], eps = 0.06): V2[] {
  const out: V2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  return out.length >= 2 ? out : pts;
}

/** 沿弧长插值半宽 */
export function hwAlong(pts: V2[], w0: number, w1: number): number[] {
  const L = polyLen(pts);
  const out: number[] = [];
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) acc += dist(pts[i - 1], pts[i]);
    out.push(w0 + (w1 - w0) * (L < 1e-6 ? 0 : acc / L));
  }
  return out;
}

/** 直线 + 圆弧 + 直线 */
export function fillet(a: V2, dA: V2, b: V2, dB: V2, rMax: number): { pts: V2[]; R: number } {
  const ang = turnAngle(dA, dB);
  const s = Math.abs(ang);

  if (s < 0.045) return { pts: [a, b], R: Infinity };

  const den = crs(dA, dB);
  if (Math.abs(den) < 0.02) {
    const k = Math.min(dist(a, b) * 0.55, rMax * 1.6);
    return { pts: bezier(a, add(a, mul(dA, k)), add(b, mul(dB, -k)), b), R: Infinity };
  }

  const t = crs(sub(b, a), dB) / den;
  const u = crs(sub(b, a), dA) / den;
  // 终点切线要「倒着走」才交得上：C 落在 b 的后方（u < 0），这是 fillet 的正常情形。
  // 只有 t 不够长、或 u 跑到 b 前方（几何自交）时才退化。
  if (t <= 0.4 || u >= -0.4) {
    const k = Math.min(dist(a, b) * 0.55, rMax * 1.6);
    return { pts: bezier(a, add(a, mul(dA, k)), add(b, mul(dB, -k)), b), R: Infinity };
  }

  const tanHalf = Math.tan(s / 2);
  const R = Math.max(0.9, Math.min(rMax, Math.min(t, -u) / tanHalf));
  const T = R * tanHalf;
  const C = add(a, mul(dA, t));
  const t1 = add(C, mul(dA, -T));
  const t2 = add(C, mul(dB, T));
  const center = add(t1, mul(left(dA), ang < 0 ? R : -R));
  const a0 = angOf(sub(t1, center));
  const a1 = angOf(sub(t2, center));
  const arc = arcPts(center[0], center[1], R, a0, a0 + wrapPi(a1 - a0), 0.9);
  const pts: V2[] = [];
  if (dist(a, t1) > 0.15) pts.push(a);
  pts.push(...arc);
  if (dist(t2, b) > 0.15) pts.push(b);
  return { pts: smooth(pts), R };
}

/** 掉头：两条近平行反向的端点上，用切线控制的贝塞尔转回去 */
export function uturn(a: V2, dIn: V2, b: V2, dOut: V2): V2[] {
  const k = Math.max(3.2, dist(a, b) * 0.62);
  return bezier(a, add(a, mul(dIn, k)), add(b, mul(dOut, -k)), b, 20);
}

/** 轨迹扫掠面：左边界 + 反向右边界 */
export function sweep(p: Path): V2[] {
  const { pts, hw } = p;
  const n = pts.length;
  if (n < 2) return [];
  const l: V2[] = [];
  const r: V2[] = [];
  for (let i = 0; i < n; i++) {
    let dx: number;
    let dz: number;
    if (i === 0) {
      const d = norm(sub(pts[1], pts[0]));
      dx = d[0];
      dz = d[1];
    } else if (i === n - 1) {
      const d = norm(sub(pts[n - 1], pts[n - 2]));
      dx = d[0];
      dz = d[1];
    } else {
      const d0 = norm(sub(pts[i], pts[i - 1]));
      const d1 = norm(sub(pts[i + 1], pts[i]));
      const m = norm(add(d0, d1));
      if (m[0] === 0 && m[1] === 0) {
        dx = d1[0];
        dz = d1[1];
      } else {
        const c = Math.max(0.55, dot(m, d0));
        dx = m[0] / c;
        dz = m[1] / c;
      }
    }
    const nx = dz;
    const nz = -dx;
    l.push([pts[i][0] + nx * hw[i], pts[i][1] + nz * hw[i]]);
    r.push([pts[i][0] - nx * hw[i], pts[i][1] - nz * hw[i]]);
  }
  return [...l, ...r.reverse()];
}

export function pathKind(ang: number): PathKind {
  const a = Math.abs(ang) * DEG;
  if (a < 16) return 'through';
  if (a > 150) return 'uturn';
  return ang < 0 ? 'left' : 'right';
}
