/** 纵断面 · 填挖段：按 v1 的 `fill`（填方高度，负数=挖方）抬/压设计面。 */
import { ROAD_LIFT, arcLengths, clampGrade, groundOf } from './ground';

export function fillProfile(pts: number[][], ground: (x: number, z: number) => number, fill: number): number[] {
  const g = groundOf(pts, ground);
  // 填方：路基顶 = 地面 + fill；挖方：路面 = 地面 + fill（fill<0）。
  const y = g.map((v) => v + (fill >= 0 ? Math.max(ROAD_LIFT, fill) : fill));
  clampGrade(y, arcLengths(pts), fill >= 0 ? 0.055 : 0.08);
  return y;
}
