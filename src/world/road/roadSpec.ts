/**
 * 道路领域的公共规格：标高、路肩、路面摩擦/限速、分块矩形与查询结果。
 *
 * 这些值原先散落在 `RoadNetwork.ts` 顶部，被 Terrain / Props / Vehicle / Stream
 * 等多个模块反向引用。集中到这里后，渲染、碰撞和地形模块只依赖规格层，
 * 不再依赖 7k 行的 RoadNetwork 实现文件。
 */
import type { Tokens } from '../types';

/** 路面相对 `t.elev`（DEM 路基标高）的抬升量。 */
export const ROAD_LIFT = 0.06;
/** 路基垫层（比路面低，宽 1m），只用来遮住路面与地形之间的接缝。 */
export const UNDER_LIFT = 0.01;
/** 人行道相对路面的抬高 = 路缘石高度。 */
export const CURB_H = 0.15;
export const WALK_LIFT = ROAD_LIFT + CURB_H;

export interface ChunkRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface SurfaceHit {
  y: number;
  onRoad: boolean;
  friction: number;
  width: number;
  dist: number;
  token: Tokens | null;
  bridge: boolean;
  tunnel: boolean;
  water: boolean;
}

/** 路面摩擦系数（按 OSM highway 等级）。 */
export const CLASS_FRICTION: Record<string, number> = {
  motorway: 1.0,
  trunk: 1.0,
  primary: 1.0,
  secondary: 1.0,
  tertiary: 0.98,
  residential: 0.95,
  living_street: 0.9,
  service: 0.88,
  unclassified: 0.92,
  footway: 0.82,
  pedestrian: 0.82,
  path: 0.72,
  cycleway: 0.8,
  steps: 0.7,
  track: 0.6,
  raceway: 0.7,
  busway: 1.0,
};

/** 限速查表（km/h）。`RoadDef.s`（OSM maxspeed）不会覆盖这里。 */
export const CLASS_SPEED: Record<string, number> = {
  motorway: 120,
  trunk: 100,
  primary: 60,
  secondary: 50,
  tertiary: 40,
  residential: 30,
  living_street: 20,
  service: 20,
  unclassified: 30,
  busway: 60,
};

/**
 * 路肩/边缘带宽度（单侧，米）。0 = 不铺。
 *
 * `world.json` 的 `w` 是行车道净宽，不含硬路肩和缘石带。只在有明确路缘体系
 * 的路段铺：桥梁有护栏，高速/快速路有硬路肩，主干有缘石带。
 */
export function shoulderWidthFor(
  c: string, bridge: number, tunnel: number, w: number
): number {
  if (tunnel) return 0;
  if (bridge) return 0.4;
  if (/^(motorway|trunk|motorway_link|trunk_link)$/.test(c)) {
    return /_link$/.test(c) ? 1.5 : 2.5;
  }
  if (/^(primary|secondary)$/.test(c) && w >= 9) return 0.6;
  return 0;
}
