/**
 * road2 · 二维几何基元。
 *
 * 约定（全项目一致）：
 *   bearing 方位角 = atan2(dx, -dz)，北 = 0，顺时针为正
 *   dir(b) = (sin b, -cos b)；left(f) = (f.z, -f.x)
 *   [x, z] 世界米制，y 另算
 */
export type V2 = [number, number];

export const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: V2, s: number): V2 => [a[0] * s, a[1] * s];
export const dot = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];
export const crs = (a: V2, b: V2): number => a[0] * b[1] - a[1] * b[0];
export const len = (a: V2): number => Math.hypot(a[0], a[1]);
export const dist = (a: V2, b: V2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const left = (f: V2): V2 => [f[1], -f[0]];
export const dirOf = (b: number): V2 => [Math.sin(b), -Math.cos(b)];
export const bearingOf = (d: V2): number => Math.atan2(d[0], -d[1]);

export function norm(a: V2): V2 {
  const l = Math.hypot(a[0], a[1]);
  return l < 1e-9 ? [0, 0] : [a[0] / l, a[1] / l];
}

export function wrapPi(a: number): number {
  let x = a;
  while (x <= -Math.PI) x += Math.PI * 2;
  while (x > Math.PI) x -= Math.PI * 2;
  return x;
}

/** 有符号转角：左负右正（与 left() 同系） */
export function turnAngle(a: V2, b: V2): number {
  return wrapPi(Math.atan2(crs(a, b), dot(a, b)));
}

export function polyLen(pts: V2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

export function polyArea(pts: V2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/** 统一为逆时针：nonzero 填充下同向才不会互相抵消 */
export function ccw(pts: V2[]): V2[] {
  return polyArea(pts) < 0 ? pts.slice().reverse() : pts;
}

/** 点在多边形内（射线法） */
export function pointInPoly(p: V2, poly: V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1]) {
      const x = ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1] + 1e-12) + a[0];
      if (p[0] < x) inside = !inside;
    }
  }
  return inside;
}

export function dedupe(pts: V2[], eps = 0.05): V2[] {
  const out: V2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  return out;
}

/** 折线按弧长切掉两端 */
export function trimPolyline(pts: V2[], a: number, b: number): V2[] {
  const total = polyLen(pts);
  const s0 = Math.max(0, a);
  const s1 = total - Math.max(0, b);
  if (s1 - s0 < 0.2) return [];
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

/**
 * 变宽带：折线两侧各偏移 hw[]（左 +1 / 右 -1），拐点斜接，超限退化为分段法线。
 * 返回单侧边界点列。
 */
export function offsetSide(pts: V2[], hw: number[], side: 1 | -1, miterLimit = 2.4): V2[] {
  const n = pts.length;
  if (n < 2) return [];
  const segN: V2[] = [];
  for (let i = 0; i < n - 1; i++) {
    const d = norm(sub(pts[i + 1], pts[i]));
    const l = left(d);
    segN.push([l[0] * side, l[1] * side]);
  }
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    let nx: number;
    let nz: number;
    if (i === 0) {
      [nx, nz] = segN[0];
    } else if (i === n - 1) {
      [nx, nz] = segN[n - 2];
    } else {
      const a = segN[i - 1];
      const b = segN[i];
      let mx = a[0] + b[0];
      let mz = a[1] + b[1];
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-6) {
        [nx, nz] = a;
      } else {
        mx /= ml;
        mz /= ml;
        const c = mx * a[0] + mz * a[1];
        const k = Math.min(miterLimit, 1 / Math.max(0.4, c));
        nx = mx * k;
        nz = mz * k;
      }
    }
    out.push([pts[i][0] + nx * hw[i], pts[i][1] + nz * hw[i]]);
  }
  return out;
}

/** 折线两侧边界围成的带 */
export function bandPoly(pts: V2[], hw: number[]): V2[] {
  const l = offsetSide(pts, hw, 1);
  const r = offsetSide(pts, hw, -1);
  return [...l, ...r.reverse()];
}

export function arcPts(cx: number, cz: number, r: number, a0: number, a1: number, step = 1.0): V2[] {
  const sweep = a1 - a0;
  const n = Math.max(2, Math.ceil((Math.abs(sweep) * r) / Math.max(0.25, step)));
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  return out;
}

/** 世界角（atan2(z, x)），圆弧参数用 */
export const angOf = (d: V2): number => Math.atan2(d[1], d[0]);

/** 射线与多边形的最远交点距离（0 = 未命中） */
export function rayFar(poly: V2[], dx: number, dz: number): number {
  let far = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const ex = q[0] - p[0];
    const ez = q[1] - p[1];
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = (p[0] * ez - p[1] * ex) / den;
    const u = (p[0] * dz - p[1] * dx) / den;
    if (t > far && u >= -1e-6 && u <= 1 + 1e-6) far = t;
  }
  return far;
}

/** 去掉近共线点（容差按角度），用于压缩包络 */
export function dropCollinear(pts: V2[], cosTol = 0.9995): V2[] {
  if (pts.length < 4) return pts;
  const out: V2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const u = norm(sub(b, a));
    const w = norm(sub(c, b));
    if (dot(u, w) > cosTol) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : pts;
}

/** 点到折线的最近点（返回距离与投影点） */
export function nearestOnPolyline(p: V2, pts: V2[]): { d: number; q: V2; i: number } {
  let bd = Infinity;
  let bq = pts[0];
  let bi = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    let t = l2 > 1e-9 ? dot(sub(p, a), ab) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q: V2 = [a[0] + ab[0] * t, a[1] + ab[1] * t];
    const d = dist(p, q);
    if (d < bd) {
      bd = d;
      bq = q;
      bi = i;
    }
  }
  return { d: bd, q: bq, i: bi };
}

/** 两线段是否真相交（不含端点接触） */
export function segCross(a: V2, b: V2, c: V2, d: V2): boolean {
  const o = (p: V2, q: V2, r: V2) => Math.sign(crs(sub(q, p), sub(r, p)));
  const o1 = o(a, b, c);
  const o2 = o(a, b, d);
  const o3 = o(c, d, a);
  const o4 = o(c, d, b);
  return o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0;
}

/** 多边形是否简单（无自交） */
export function isSimple(poly: V2[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if ((j + 1) % n === i) continue;
      if (segCross(a, b, poly[j], poly[(j + 1) % n])) return false;
    }
  }
  return true;
}

/** 凸包（单调链），用于退化路口的兜底轮廓 */
export function convexHull(pts: V2[]): V2[] {
  if (pts.length < 3) return pts.slice();
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: V2, a: V2, b: V2) => crs(sub(a, o), sub(b, o));
  const lower: V2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: V2[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** 折线在弧长 s 处的点与切向 */
export function atArc(pts: V2[], s: number): { p: V2; dir: V2 } {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    if (acc + d >= s) {
      const t = d < 1e-9 ? 0 : (s - acc) / d;
      return {
        p: [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t],
        dir: norm(sub(pts[i], pts[i - 1])),
      };
    }
    acc += d;
  }
  const n = pts.length;
  return { p: pts[n - 1], dir: norm(sub(pts[n - 1], pts[n - 2])) };
}
