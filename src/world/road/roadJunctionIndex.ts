import type { Geo } from '../geo';
import type { JunctionInfo } from './roadTypes';
import type { ChunkRect } from './roadSpec';

/**
 * 路口空间索引：编号网格 + 分块候选 + 查询抬升。
 *
 * `RoadNetwork` 只负责构建路口数据，这里只负责“按位置找路口”。拆开后，
 * 网格 key、候选裁剪和 `sample()` 的抬升逻辑可以独立优化，也不会再把
 * 26k 路口的遍历散落在主类里。
 */
export class RoadJunctionIndex {
  /** 数值键：gx * 65536 + gz，减少分块/采样时的字符串分配。 */
  private grid = new Map<number, number[]>();
  private readonly cell = 120;

  constructor(private info: Map<number, JunctionInfo>, private geo: Geo) {}

  private static cellKey(gx: number, gz: number): number {
    return gx * 65536 + gz;
  }

  /** 路口数据整体替换后重建索引。 */
  rebuild(): void {
    this.grid.clear();
    for (const j of this.info.values()) {
      if (j.id == null) continue;
      this.add(j.id, j.x, j.z);
    }
  }

  add(id: number, x: number, z: number): void {
    const key = RoadJunctionIndex.cellKey(Math.floor(x / this.cell), Math.floor(z / this.cell));
    let arr = this.grid.get(key);
    if (!arr) this.grid.set(key, (arr = []));
    arr.push(id);
  }

  /** buildChunk 只取与当前分块相交的路口；rect 缺省时退回全量（首帧 preload）。 */
  candidates(rect?: ChunkRect): JunctionInfo[] {
    if (!rect) return [...this.info.values()];
    const out: JunctionInfo[] = [];
    const seen = new Set<number>();
    const margin = 80;
    const i0 = Math.floor((rect.minX - margin) / this.cell);
    const i1 = Math.floor((rect.maxX + margin) / this.cell);
    const j0 = Math.floor((rect.minZ - margin) / this.cell);
    const j1 = Math.floor((rect.maxZ + margin) / this.cell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const arr = this.grid.get(RoadJunctionIndex.cellKey(i, j));
        if (!arr) continue;
        for (const id of arr) {
          if (seen.has(id)) continue;
          seen.add(id);
          const info = this.info.get(id);
          if (info) out.push(info);
        }
      }
    }
    return out;
  }

  near(x: number, z: number, margin = 0): boolean {
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const arr = this.grid.get(RoadJunctionIndex.cellKey(ix, iz));
        if (!arr) continue;
        for (const id of arr) {
          const j = this.info.get(id)!;
          if (Math.hypot(x - j.x, z - j.z) < j.radius + margin) return true;
        }
      }
    }
    return false;
  }

  /** 这个点是否落在路口进口区，用来在斑马线前收掉车道线。 */
  markAt(x: number, z: number, y: number): boolean {
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const arr = this.grid.get(RoadJunctionIndex.cellKey(ix, iz));
        if (!arr) continue;
        for (const id of arr) {
          const j = this.info.get(id)!;
          if (Math.hypot(x - j.x, z - j.z) >= (j.markReach ?? j.radius + 8.5)) continue;
          const jy = j.y ?? this.geo.heightAt(j.x, j.z) + 0.52;
          // 只收同一层的线；上跨/下穿道路的车道线必须保留。
          if (Math.abs(y - jy) < 1.4) return true;
        }
      }
    }
    return false;
  }

  /** 路口铺面抬升；由 RoadSurfaceIndex 的 sample() 调用。 */
  liftAt(x: number, z: number, tokenId?: string): { y: number; w: number } {
    if (!tokenId) return { y: -Infinity, w: 0 };
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    let liftY = -Infinity;
    let liftW = 0;
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const arr = this.grid.get(RoadJunctionIndex.cellKey(ix, iz));
        if (!arr) continue;
        for (const id of arr) {
          const j = this.info.get(id)!;
          if (!j.tokens.has(tokenId)) continue; // 只是从路口旁边经过的路，不吃这个路口的高度
          const d = Math.hypot(x - j.x, z - j.z);
          if (d >= j.radius) continue;
          // 铺面边缘 9m 内做平滑过渡，避免路口圆盘边界出现一道硬台阶
          const k = Math.min(1, Math.max(0, (j.radius - d) / 9));
          const w = k * k * (3 - 2 * k);
          const y = j.y ?? this.geo.heightAt(x, z) + 0.46;
          if (w > liftW) {
            liftW = w;
            liftY = y;
          }
        }
      }
    }
    return { y: liftY, w: liftW };
  }
}
