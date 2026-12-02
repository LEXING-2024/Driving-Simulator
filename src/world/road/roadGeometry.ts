/**
 * 道路几何的纯函数层：不依赖 THREE、Geo 或 RoadNetwork 实例状态。
 *
 * 这些函数原先埋在 RoadNetwork 里，既难单测，也会让 7k 行主类继续膨胀。
 * 现在由 RoadNetwork 直接调用，Node 诊断脚本也可以单独复用。
 */

export type Point2 = [number, number];

/** 射线法判断点是否在多边形内（行政区边界、路口铺面、环岛都用它）。 */
export function pointInPoly(x: number, z: number, poly: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi) inside = !inside;
  }
  return inside;
}

/** 单调链凸包（去掉 0.15m 内的重复点）。 */
export function convexHull(points: number[][]): number[][] {
  const pts = points
    .slice()
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .filter((p, i, arr) => i === 0 || Math.hypot(p[0] - arr[i - 1][0], p[1] - arr[i - 1][1]) > 0.15);
  if (pts.length < 4) return pts;
  const cross = (o: number[], a: number[], b: number[]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: number[][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: number[][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** 多边形面积（绝对值，m²）。 */
export function polygonArea(poly: number[][]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) * 0.5;
}

/** 两条直线求交；平行或交点超过 40 个参数单位时返回 null。 */
export function lineIntersect(
  px: number, pz: number, dx: number, dz: number,
  qx: number, qz: number, ex: number, ez: number,
): Point2 | null {
  const den = dx * ez - dz * ex;
  if (Math.abs(den) < 1e-4) return null;
  const t = ((qx - px) * ez - (qz - pz) * ex) / den;
  if (!Number.isFinite(t) || Math.abs(t) > 40) return null;
  return [px + dx * t, pz + dz * t];
}

/** 线段相交（严格相交，端点接触不算）。 */
export function segCross(a: number[], b: number[], c: number[], d: number[]): boolean {
  const o = (p: number[], q: number[], r: number[]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
    ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6));
}

/** 简单多边形自交检测（耳切三角化对自交多边形会退化成尖刺）。 */
export function polySelfIntersects(poly: number[][]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      if (segCross(a, b, c, d)) return true;
    }
  }
  return false;
}

/** 按固定步长重采样中心线，用于路口附近让车道线在路口边缘精确断开。 */
export function resamplePath(pts: number[][], elev: number[], step: number) {
  const p: number[][] = [];
  const e: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[i + 1];
    const len = Math.hypot(x2 - x1, z2 - z1);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      p.push([x1 + (x2 - x1) * t, z1 + (z2 - z1) * t]);
      e.push(elev[i] + (elev[i + 1] - elev[i]) * t);
    }
  }
  p.push(pts[pts.length - 1]);
  e.push(elev[elev.length - 1]);
  return { p, e };
}
