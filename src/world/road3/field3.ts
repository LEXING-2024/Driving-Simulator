/**
 * road3 · 连续高程场
 *
 * 之前用的是 3m 栅格 + 最近邻，纵断面被量化成台阶（"一折一折"）。
 * 这里改成**按 token 线段**建索引：查询时找最近的一条中心线线段，按垂足在段内
 * 线性插值 `elev`，沿路方向天然连续。桥/隧可以单独分层（ground / all）。
 */
import type { Tokens } from '../types';

interface SegRef {
  x0: number;
  z0: number;
  y0: number;
  x1: number;
  z1: number;
  y1: number;
  way: number;
  br: boolean;
  tu: boolean;
}

export interface NearHit {
  y: number;
  d: number;
  br: boolean;
  tu: boolean;
  way: number;
  /** 命中段的单位方向。判"跨越 vs 并排"用：并排的双幅/主辅路不能互相抬净空。 */
  dx: number;
  dz: number;
}

const CELL = 16;

export class ElevField {
  private segs: SegRef[] = [];
  private grid = new Map<number, number[]>();
  private minX = Infinity;
  private minZ = Infinity;
  private maxX = -Infinity;
  private maxZ = -Infinity;

  private key(i: number, j: number): number {
    return i * 73856093 ^ j * 19349663;
  }

  addToken(t: Tokens, keep: (t: Tokens) => boolean): void {
    if (!keep(t)) return;
    const p = t.p;
    const e = t.elev;
    const way = (t as { src?: number }).src ?? Number(t.id);
    for (let i = 0; i + 1 < p.length; i++) {
      const x0 = p[i][0];
      const z0 = p[i][1];
      const x1 = p[i + 1][0];
      const z1 = p[i + 1][1];
      if (x0 < this.minX) this.minX = x0;
      if (x1 < this.minX) this.minX = x1;
      if (x0 > this.maxX) this.maxX = x0;
      if (x1 > this.maxX) this.maxX = x1;
      if (z0 < this.minZ) this.minZ = z0;
      if (z1 < this.minZ) this.minZ = z1;
      if (z0 > this.maxZ) this.maxZ = z0;
      if (z1 > this.maxZ) this.maxZ = z1;
      const k = this.segs.length;
      this.segs.push({ x0, z0, y0: e[i] ?? 0, x1, z1, y1: e[i + 1] ?? 0, way, br: !!t.b, tu: !!t.u });
      // 线段按 bbox 落格（一条 10m 的段最多落 4 格）
      const i0 = Math.floor(Math.min(x0, x1) / CELL);
      const i1 = Math.floor(Math.max(x0, x1) / CELL);
      const j0 = Math.floor(Math.min(z0, z1) / CELL);
      const j1 = Math.floor(Math.max(z0, z1) / CELL);
      for (let gi = i0; gi <= i1; gi++) {
        for (let gj = j0; gj <= j1; gj++) {
          const key = this.key(gi, gj);
          const arr = this.grid.get(key);
          if (arr) arr.push(k);
          else this.grid.set(key, [k]);
        }
      }
    }
  }

  /** 最近中心线线段；y 为垂足处的线性插值。 */
  near(x: number, z: number, maxR = 3, skipWay = -1): NearHit | null {
    const ci = Math.floor(x / CELL);
    const cj = Math.floor(z / CELL);
    let best: NearHit | null = null;
    for (let r = 0; r <= maxR; r++) {
      for (let gi = ci - r; gi <= ci + r; gi++) {
        for (let gj = cj - r; gj <= cj + r; gj++) {
          if (r > 0 && Math.abs(gi - ci) !== r && Math.abs(gj - cj) !== r) continue;
          const arr = this.grid.get(this.key(gi, gj));
          if (!arr) continue;
          for (const k of arr) {
            const s = this.segs[k];
            if (s.way === skipWay) continue;
            const dx = s.x1 - s.x0;
            const dz = s.z1 - s.z0;
            const l2 = dx * dx + dz * dz;
            if (l2 < 1e-9) continue;
            let t = ((x - s.x0) * dx + (z - s.z0) * dz) / l2;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const px = s.x0 + dx * t;
            const pz = s.z0 + dz * t;
            const d = Math.hypot(x - px, z - pz);
            if (!best || d < best.d) {
              best = { y: s.y0 + (s.y1 - s.y0) * t, d, br: s.br, tu: s.tu, way: s.way, dx: dx / Math.sqrt(l2), dz: dz / Math.sqrt(l2) };
            }
          }
        }
      }
      // 内圈已经找到足够近的就不必再扩
      if (best !== null && (best as NearHit).d <= r * CELL) return best;
    }
    return best;
  }

  /** 只查某一条 way 的最近中心线（高程移植时优先同 way，避免被跨线桥抢走）。 */
  nearWay(x: number, z: number, way: number, maxR = 3): NearHit | null {
    const ci = Math.floor(x / CELL);
    const cj = Math.floor(z / CELL);
    let best: NearHit | null = null;
    for (let r = 0; r <= maxR; r++) {
      for (let gi = ci - r; gi <= ci + r; gi++) {
        for (let gj = cj - r; gj <= cj + r; gj++) {
          if (r > 0 && Math.abs(gi - ci) !== r && Math.abs(gj - cj) !== r) continue;
          const arr = this.grid.get(this.key(gi, gj));
          if (!arr) continue;
          for (const k of arr) {
            const s = this.segs[k];
            if (s.way !== way) continue;
            const dx = s.x1 - s.x0;
            const dz = s.z1 - s.z0;
            const l2 = dx * dx + dz * dz;
            if (l2 < 1e-9) continue;
            let t = ((x - s.x0) * dx + (z - s.z0) * dz) / l2;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const px = s.x0 + dx * t;
            const pz = s.z0 + dz * t;
            const d = Math.hypot(x - px, z - pz);
            if (!best || d < best.d) {
              best = { y: s.y0 + (s.y1 - s.y0) * t, d, br: s.br, tu: s.tu, way: s.way, dx: dx / Math.sqrt(l2), dz: dz / Math.sqrt(l2) };
            }
          }
        }
      }
      if (best !== null && (best as NearHit).d <= r * CELL) return best;
    }
    return best;
  }

  get empty(): boolean {
    return this.segs.length === 0;
  }
}


