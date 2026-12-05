/**
 * 纵断面 · 路口拉平：地面/环岛 token 在 6m 内相交且高差 >0.15m 时，
 * 按"就高"把低的一侧抬到高的，再向两侧 2 点做线性过渡（避免断崖）。
 * 桥、隧道不参与（它们本来就该压在地面之上/之下）。
 */
import { kindOf, type ProfileTok } from './index';

const CELL = 20;
const R = 6;
const TOL = 0.15;

interface P { x: number; z: number; y: number; way: number; ti: number; pi: number }

export function junctionFlatten(toks: ProfileTok[], elev: Map<ProfileTok, number[]>): { pairs: number; lifted: number } {
  const grid = new Map<string, P[]>();
  const act: { t: ProfileTok; ys: number[] }[] = [];

  for (const t of toks) {
    const k = kindOf(t);
    if (k !== 'ground' && k !== 'ring') continue;
    const ys = elev.get(t)!;
    act.push({ t, ys });
    const way = (t as any).i ?? (t as any).id ?? 0;
    for (let i = 0; i < t.p.length; i++) {
      const key = Math.floor(t.p[i][0] / CELL) + ',' + Math.floor(t.p[i][1] / CELL);
      let a = grid.get(key);
      if (!a) grid.set(key, (a = []));
      a.push({ x: t.p[i][0], z: t.p[i][1], y: ys[i], way, ti: act.length - 1, pi: i });
    }
  }

  let pairs = 0, lifted = 0;
  for (const a of act) {
    const selfWay = (a.t as any).i ?? (a.t as any).id ?? 0;
    for (let i = 0; i < a.t.p.length; i++) {
      const x = a.t.p[i][0], z = a.t.p[i][1];
      const gi = Math.floor(x / CELL), gj = Math.floor(z / CELL);
      let best = 0;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const arr = grid.get(gi + di + ',' + gj + dj);
        if (!arr) continue;
        for (const q of arr) {
          if (q.way === selfWay) continue;
          if (Math.hypot(q.x - x, q.z - z) > R) continue;
          const dh = q.y - a.ys[i];
          if (Math.abs(dh) > TOL && Math.abs(dh) > Math.abs(best)) best = dh;
        }
      }
      if (best !== 0) {
        pairs++;
        if (best > 0) { a.ys[i] += Math.min(best, 3.0); lifted++; }
      }
    }
  }
  // 抬升后向两侧 2 点过渡，避免单点凸起
  for (const a of act) {
    const src = a.ys.slice();
    for (let i = 0; i < a.ys.length; i++) {
      const d = a.ys[i] - src[i];
      if (Math.abs(d) < 0.2) continue;
      for (let k = 1; k <= 2; k++) {
        const w = 1 - k / 3;
        if (i - k >= 0 && a.ys[i - k] < src[i - k] + d * w) a.ys[i - k] = src[i - k] + d * w;
        if (i + k < a.ys.length && a.ys[i + k] < src[i + k] + d * w) a.ys[i + k] = src[i + k] + d * w;
      }
    }
  }
  console.log('[junction] act', act.length, 'cells', grid.size, 'pairs', pairs, 'lifted', lifted);
  return { pairs, lifted };
}
