import type { Geo } from '../geo';
import type { Tokens } from '../types';
import { CLASS_FRICTION, ROAD_LIFT, isVehicleTunnelClass } from './roadSpec';
import type { SurfaceHit } from './roadSpec';

interface Seg {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  y1: number;
  y2: number;
  half: number;
  width: number;
  friction: number;
  token: Tokens;
  /** 预计算线段向量与 1/长度²：sample 每帧要扫几十条线段，省掉重复减法与除法。 */
  dx: number;
  dz: number;
  inv2: number;
}

export interface RoadSurfaceHooks {
  /** 当前可见地面高度；World 注入 Terrain.heightAt 后车不会在视觉平地上起伏。 */
  groundY: () => ((x: number, z: number) => number) | null;
  /** 路口铺面抬升；由 RoadNetwork 的路口网格提供。 */
  junctionLift: (x: number, z: number, tokenId?: string) => { y: number; w: number };
}

/**
 * 路面空间索引：把 token 采样成线段网格，负责 `sample()` 与 `nearestCenter()`。
 *
 * 这是 RoadNetwork 最热的查询路径。独立成类后，车辆/地形只依赖这份索引，
 * 路网构建与渲染可以单独演化；分块卸载也不会影响查询数据。
 */
export class RoadSurfaceIndex {
  private segs: Seg[] = [];
  /** 数值键：gx * 65536 + gz。比每个采样点拼 `${gx},${gz}` 少一次字符串分配。 */
  private grid = new Map<number, number[]>();
  private readonly cell = 90;

  constructor(private geo: Geo, private hooks: RoadSurfaceHooks) {}

  private static cellKey(gx: number, gz: number): number {
    return gx * 65536 + gz;
  }

  /** 重建全部路面线段。只在路网首次构建/整体重建时调用。 */
  build(tokens: Tokens[]) {
    this.segs = [];
    this.grid.clear();
    for (const t of tokens) this.addToken(t);
  }

  /** 单条 token 写入 segs/grid；进口口袋是后追加的，也要走同一份索引。 */
  addToken(t: Tokens) {
    if (/footway|pedestrian|path|cycleway|steps/.test(t.c)) return;
    // 地下人行通道/车库坡道/地下公交站不进路面索引：它们埋在广场/建筑下面，
    // 一旦被 sample() 命中，车辆会被吸到地下 7~10m 的洞身里。
    if (t.u && !isVehicleTunnelClass(t.c)) return;
    const fr = CLASS_FRICTION[t.c] ?? 0.9;
    for (let i = 0; i < t.p.length - 1; i++) {
      const x1 = t.p[i][0];
      const z1 = t.p[i][1];
      const x2 = t.p[i + 1][0];
      const z2 = t.p[i + 1][1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len2 = dx * dx + dz * dz;
      const s: Seg = {
        x1, z1, x2, z2,
        y1: t.elev[i],
        y2: t.elev[i + 1],
        half: t.w / 2,
        width: t.w,
        friction: fr,
        token: t,
        dx,
        dz,
        inv2: len2 > 1e-9 ? 1 / len2 : 0,
      };
      const idx = this.segs.length;
      this.segs.push(s);
      const minX = Math.min(x1, x2) - s.half;
      const maxX = Math.max(x1, x2) + s.half;
      const minZ = Math.min(z1, z2) - s.half;
      const maxZ = Math.max(z1, z2) + s.half;
      for (let gx = Math.floor(minX / this.cell); gx <= Math.floor(maxX / this.cell); gx++) {
        for (let gz = Math.floor(minZ / this.cell); gz <= Math.floor(maxZ / this.cell); gz++) {
          const key = RoadSurfaceIndex.cellKey(gx, gz);
          let arr = this.grid.get(key);
          if (!arr) {
            arr = [];
            this.grid.set(key, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  /**
   * 口袋外缘是否压到别的车行道。不能用 `sample()` 判：它故意把每条 token
   * 的认路半径放宽了 1.8m，正好等于口袋的半宽，永远会返回“在本路上”。
   */
  nearOtherRoad(px: number, pz: number, exclude: Tokens, extra: number): boolean {
    const gx = Math.floor(px / this.cell);
    const gz = Math.floor(pz / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        for (const si of this.grid.get(RoadSurfaceIndex.cellKey(ix, iz)) || []) {
          const s = this.segs[si];
          if (!s || s.token === exclude) continue;
          if (s.token.id.startsWith('pocket-')) continue;
          if (exclude.src != null && s.token.src === exclude.src) continue;
          let u = ((px - s.x1) * s.dx + (pz - s.z1) * s.dz) * s.inv2;
          u = Math.max(0, Math.min(1, u));
          const qx = px - (s.x1 + s.dx * u);
          const qz = pz - (s.z1 + s.dz * u);
          const lim = s.half + extra;
          if (qx * qx + qz * qz < lim * lim) return true;
        }
      }
    }
    return false;
  }

  /** 采样点被哪条别的机动车道盖住（没有则 null）。 */
  coveringCarriageway(x: number, z: number, own: Tokens): Tokens | null {
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const arr = this.grid.get(RoadSurfaceIndex.cellKey(ix, iz));
        if (!arr) continue;
        for (const idx of arr) {
          const s = this.segs[idx];
          if (s.token === own) continue;
          const lim = s.half - 0.55;
          if (lim <= 0) continue;
          let t = ((x - s.x1) * s.dx + (z - s.z1) * s.dz) * s.inv2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = x - (s.x1 + s.dx * t);
          const qz = z - (s.z1 + s.dz * t);
          if (qx * qx + qz * qz < lim * lim) return s.token;
        }
      }
    }
    return null;
  }

  /** 查询任意点到最近道路中心线的距离与路面基准高程（用于地形压平，防止地形吞路）。 */
  nearestCenter(x: number, z: number, maxDist = 18) {
    let bestD2 = Infinity;
    let bestY = 0;
    let bestHalf = 4;
    let minGroundY = Infinity;
    const max2 = maxDist * maxDist;
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const arr = this.grid.get(RoadSurfaceIndex.cellKey(ix, iz));
        if (!arr) continue;
        for (const idx of arr) {
          const s = this.segs[idx];
          let t = ((x - s.x1) * s.dx + (z - s.z1) * s.dz) * s.inv2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = x - (s.x1 + s.dx * t);
          const qz = z - (s.z1 + s.dz * t);
          const d2 = qx * qx + qz * qz;
          const sy = s.y1 + (s.y2 - s.y1) * t;
          // 地形压平只参考“地面道路”，桥梁/隧道不能把地面拉到桥面或隧道底。
          if (!s.token.b && !s.token.u && d2 <= max2) minGroundY = Math.min(minGroundY, sy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestY = sy;
            bestHalf = s.half;
          }
        }
      }
    }
    const flattenY = Number.isFinite(minGroundY) ? minGroundY : bestY;
    return bestD2 <= max2 ? { d: Math.sqrt(bestD2), y: flattenY, half: bestHalf } : null;
  }

  sample(x: number, z: number, yHint?: number): SurfaceHit {
    let best: SurfaceHit | null = null;
    let bestScore = Infinity;
    // 同一平面位置可能同时有桥面和桥下地面路。带 yHint 时按“离当前车身高度最近”选层，
    // 否则一律优先桥/隧会让桥下辅路被吸到桥面上。
    let bestNear: SurfaceHit | null = null;
    let bestNearScore = Infinity;
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const arr = this.grid.get(RoadSurfaceIndex.cellKey(ix, iz));
        if (!arr) continue;
        for (const idx of arr) {
          const s = this.segs[idx];
          let t = ((x - s.x1) * s.dx + (z - s.z1) * s.dz) * s.inv2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = s.x1 + s.dx * t;
          const pz = s.z1 + s.dz * t;
          const qx = x - px;
          const qz = z - pz;
          const lim = s.half + 1.8;
          const d2 = qx * qx + qz * qz;
          if (d2 > lim * lim) continue;
          const d = Math.sqrt(d2);
          const q = Math.min(1, d / s.half);
          const y = s.y1 + (s.y2 - s.y1) * t + ROAD_LIFT - q * q * 0.035;
          const hit: SurfaceHit = {
            y,
            onRoad: true,
            friction: d > s.half ? s.friction * 0.55 : s.friction,
            width: s.width,
            dist: d,
            token: s.token,
            bridge: !!s.token.b,
            tunnel: !!s.token.u,
            water: false,
          };
          if (yHint !== undefined) {
            const nearScore = Math.abs(y - yHint) + d * 0.015;
            if (nearScore < bestNearScore) {
              bestNearScore = nearScore;
              bestNear = hit;
            }
          }
          // 无高度提示时的旧逻辑：同一位置优先桥/隧。
          const score = d - (s.token.b ? 4 : 0) - (s.token.u ? 2 : 0);
          if (score < bestScore) {
            bestScore = score;
            best = hit;
          }
        }
      }
    }
    if (yHint !== undefined && bestNear) best = bestNear;
    if (best) {
      // 环岛与隧道有自己成组的纵断面，不能再被普通路口“抬到进口最高点”，
      // 否则环道会在每个进口节点被抬起、隧道洞口也会被路口标高拉回去。
      const jl = best.token && !best.token.ra && !best.token.u
        ? this.hooks.junctionLift(x, z, best.token.id)
        : { y: -Infinity, w: 0 };
      if (jl.w > 0) {
        const lift = best.y + (jl.y - best.y) * jl.w;
        if (lift > best.y) best.y = lift;
      }
      return best;
    }
    const water = this.geo.isWater(x, z);
    const ground = this.hooks.groundY();
    const groundY = ground ? ground(x, z) : this.geo.heightAt(x, z);
    const baseY = water ? this.geo.waterLevelAt(x, z) : groundY;
    return {
      y: baseY,
      onRoad: false,
      friction: water ? 0.35 : this.geo.slopeAt(x, z).slope > 0.5 ? 0.6 : 0.72,
      width: 0,
      dist: 999,
      token: null,
      bridge: false,
      tunnel: false,
      water,
    };
  }
}
