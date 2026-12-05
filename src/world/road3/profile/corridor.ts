/** 纵断面 · 走廊均衡：同名并行的两条幅，高差 >0.8m 时向中间靠。 */
import type { ProfileTok } from './index';

const CELL = 25;

interface Node { x: number; z: number; y: number; name: string; dir: number }

export function corridorBalance(toks: ProfileTok[], elev: Map<ProfileTok, number[]>): number {
  const grid = new Map<string, Node[]>();
  const key = (i: number, j: number) => i + ',' + j;
  for (const t of toks) {
    const name = (t as any).n as string;
    if (!name) continue;
    const ys = elev.get(t)!;
    const p = t.p;
    for (let i = 0; i < p.length; i++) {
      const a = p[Math.max(0, i - 1)];
      const b = p[Math.min(p.length - 1, i + 1)];
      const dir = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const gi = Math.floor(p[i][0] / CELL);
      const gj = Math.floor(p[i][1] / CELL);
      const k = key(gi, gj);
      let arr = grid.get(k);
      if (!arr) grid.set(k, (arr = []));
      arr.push({ x: p[i][0], z: p[i][1], y: ys[i], name, dir });
    }
  }
  let fixed = 0;
  for (const t of toks) {
    const name = (t as any).n as string;
    if (!name) continue;
    const ys = elev.get(t)!;
    const p = t.p;
    for (let i = 0; i < p.length; i++) {
      const gi = Math.floor(p[i][0] / CELL);
      const gj = Math.floor(p[i][1] / CELL);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const arr = grid.get(key(gi + di, gj + dj));
          if (!arr) continue;
          for (const q of arr) {
            if (q.name !== name) continue;
            if (Math.abs(q.y - ys[i]) < 0.8) continue;
            if (Math.hypot(q.x - p[i][0], q.z - p[i][1]) > 22) continue;
            let dd = Math.abs(q.dir - (Math.atan2(p[Math.min(p.length - 1, i + 1)][1] - p[Math.max(0, i - 1)][1], p[Math.min(p.length - 1, i + 1)][0] - p[Math.max(0, i - 1)][0])));
            if (dd > Math.PI) dd = Math.PI * 2 - dd;
            if (dd > 0.6) continue;
            const mid = (q.y + ys[i]) / 2;
            ys[i] = mid;
            fixed++;
          }
        }
      }
    }
  }
  return fixed;
}
