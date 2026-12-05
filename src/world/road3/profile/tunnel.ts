/** 纵断面 · 隧道段：洞身埋深 7m，两端 18m 洞口抬到地面下 0.6m。 */
import { arcLengths, clampGrade, groundOf } from './ground';

const DEPTH = 7.0;

export function tunnelProfile(pts: number[][], ground: (x: number, z: number) => number): number[] {
  const g = groundOf(pts, ground);
  const s = arcLengths(pts);
  const n = pts.length;
  const len = s[n - 1] || 1;
  const ramp = Math.min(18, len * 0.4);
  const y = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const body = g[i] - DEPTH;
    const d = Math.min(s[i], len - s[i]);
    const t = Math.min(1, d / Math.max(0.5, ramp));
    const k = t * t * (3 - 2 * t);
    y[i] = g[i] - 0.6 + (body - (g[i] - 0.6)) * k;
  }
  clampGrade(y, s, 0.08);
  return y;
}
