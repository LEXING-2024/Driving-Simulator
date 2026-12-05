/** 纵断面 · 高架段：净空 5.2m，两端 5% 引道，局部窗口取地面最高点。 */
import { ROAD_LIFT, arcLengths, clampGrade, groundOf } from './ground';

const CLEAR = 5.2;
const WIN = 80;

export function elevatedProfile(pts: number[][], ground: (x: number, z: number) => number): number[] {
  const n = pts.length;
  const g = groundOf(pts, ground);
  const s = arcLengths(pts);
  const deck = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let j = 0; j < n; j++) {
      if (Math.abs(s[j] - s[i]) > WIN) continue;
      if (g[j] > m) m = g[j];
    }
    deck[i] = m + CLEAR;
  }
  // 两端 24~120m 引道落到地面
  const len = s[n - 1] || 1;
  for (let i = 0; i < n; i++) {
    const h = Math.max(0.5, deck[i] - (g[i] + ROAD_LIFT));
    const ramp = Math.min(len * 0.45, Math.max(24, h / 0.05));
    const d = Math.min(s[i], len - s[i]);
    const t = Math.min(1, d / Math.max(0.5, ramp));
    const k = t * t * (3 - 2 * t);
    deck[i] = g[i] + ROAD_LIFT + (deck[i] - (g[i] + ROAD_LIFT)) * k;
  }
  clampGrade(deck, s, 0.05);
  return deck;
}
