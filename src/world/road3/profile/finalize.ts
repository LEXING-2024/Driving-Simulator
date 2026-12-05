/** 纵断面 · 收口：去尖刺 + 分类限坡（地面 8% / 桥与隧道 5%）。 */
import { arcLengths, clampGrade } from './ground';

export function finalizeProfile(pts: number[][], y: number[], lim = 0.08): number {
  const n = y.length;
  let fixed = 0;
  for (let i = 1; i < n - 1; i++) {
    const a = y[i - 1], b = y[i + 1];
    if (Math.abs(a - b) > 0.8) continue;
    const mid = (a + b) / 2;
    if (Math.abs(y[i] - mid) > 0.6) { y[i] = mid; fixed++; }
  }
  const s = arcLengths(pts);
  clampGrade(y, s, lim);
  return fixed;
}
