import type { DistrictDef, Tokens } from '../types';
import { pointInPoly } from './roadGeometry';

export interface SpawnPick {
  token: Tokens;
  /** 沿 token 的归一化里程，已夹到 0.03~0.97。 */
  t: number;
  dist: number;
  x: number;
  z: number;
}

const SPAWN_CLASS = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)$/;

/**
 * 地图选出生点：返回离点击位置最近的可行驶道路中心线位置。
 *
 * 先找有名字的道路，没有命名道路的区域再退到无名支路；同一条线上的低等级
 * 支路略微降权，避免主路旁的小路抢走选择。
 */
export function pickSpawn(
  tokens: readonly Tokens[],
  x: number,
  z: number,
  max = 1200
): SpawnPick | null {
  const search = (namedOnly: boolean): SpawnPick | null => {
    let best: SpawnPick | null = null;
    let bestScore = Infinity;
    for (const t of tokens) {
      if (t.b || t.u || t.w < 6 || t.d < 20 || t.p.length < 2 || !SPAWN_CLASS.test(t.c)) continue;
      if (namedOnly && !t.n) continue;
      let bias = 0;
      if (/service/.test(t.c)) bias += 6;
      else if (/residential|unclassified|living_street/.test(t.c)) bias += 4;
      else if (/tertiary/.test(t.c)) bias += 2;
      let cum = 0;
      for (let i = 0; i < t.p.length - 1; i++) {
        const ax = t.p[i][0], az = t.p[i][1];
        const bx = t.p[i + 1][0], bz = t.p[i + 1][1];
        const dx = bx - ax, dz = bz - az;
        const len2 = dx * dx + dz * dz || 1;
        let u = ((x - ax) * dx + (z - az) * dz) / len2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const px = ax + dx * u, pz = az + dz * u;
        const d = Math.hypot(x - px, z - pz);
        if (d > max) {
          cum += Math.sqrt(len2);
          continue;
        }
        const score = d + bias;
        if (score < bestScore) {
          bestScore = score;
          const seg = Math.sqrt(len2);
          const s = cum + seg * u;
          best = { token: t, t: Math.max(0.03, Math.min(0.97, s / Math.max(1, t.d))), dist: d, x: px, z: pz };
        }
        cum += Math.sqrt(len2);
      }
    }
    return best;
  };
  return search(true) ?? search(false);
}

/** 按行政区边界判断所在区县，查不到再退回旧的经验分区。 */
export function districtAt(
  districts: readonly DistrictDef[] | undefined,
  x: number,
  z: number,
  cache: Map<string, string>
): string {
  const key = `${Math.floor(x / 240)},${Math.floor(z / 240)}`;
  const cached = cache.get(key);
  if (cached) return cached;
  for (const d of districts || []) {
    for (const ring of d.rings) {
      if (pointInPoly(x, z, ring)) {
        cache.set(key, d.name);
        return d.name;
      }
    }
  }
  if (z > 2100) return '高要区';
  if (x > 4200) return '鼎湖区';
  if (x < -5200) return '端州区 · 城西';
  if (z < -6500) return '北岭山';
  return '端州区';
}
