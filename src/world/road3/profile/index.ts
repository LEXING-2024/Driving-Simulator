/**
 * 纵断面 · 分派器 + 全量流水线
 *
 * buildProfile(t)        单条 token（按类型走 ground/fill/elevated/tunnel）
 * buildAll(toks, ground) 全量：单条 → 走廊均衡 → 收口（去尖刺 + 限坡）
 */
import { groundProfile } from './ground';
import { fillProfile } from './fill';
import { elevatedProfile } from './elevated';
import { tunnelProfile } from './tunnel';
import { corridorBalance } from './corridor';
import { junctionFlatten } from './junction';
import { finalizeProfile } from './finalize';

export type Kind3 = 'ground' | 'fill' | 'elevated' | 'tunnel' | 'ring';

export interface ProfileTok {
  p: number[][];
  n?: string;
  b?: number;
  u?: number;
  ra?: number;
  fill?: number;
}

export function kindOf(t: ProfileTok): Kind3 {
  if (t.ra) return 'ring';
  if (t.u) return 'tunnel';
  if (t.b) return 'elevated';
  if ((t.fill ?? 0) > 0.3 || (t.fill ?? 0) < -0.3) return 'fill';
  return 'ground';
}

export function buildProfile(t: ProfileTok, ground: (x: number, z: number) => number): number[] {
  switch (kindOf(t)) {
    case 'tunnel':
      return tunnelProfile(t.p, ground);
    case 'elevated':
      return elevatedProfile(t.p, ground);
    case 'fill':
      return fillProfile(t.p, ground, t.fill ?? 0);
    default:
      return groundProfile(t.p, ground);
  }
}

export interface BuildAllStats {
  corridor: number;
  junction: number;
  lifted: number;
  spikes: number;
}

export function buildAll(
  toks: ProfileTok[],
  ground: (x: number, z: number) => number
): { elev: Map<ProfileTok, number[]>; stats: BuildAllStats } {
  const elev = new Map<ProfileTok, number[]>();
  for (const t of toks) elev.set(t, buildProfile(t, ground));
  const corridor = corridorBalance(toks, elev);
  const jn = junctionFlatten(toks, elev);
  let spikes = 0;
  for (const t of toks) {
    const k = kindOf(t);
    spikes += finalizeProfile(t.p, elev.get(t)!, k === 'elevated' || k === 'tunnel' ? 0.05 : 0.08);
  }
  return { elev, stats: { corridor, junction: jn.pairs, lifted: jn.lifted, spikes } };
}
