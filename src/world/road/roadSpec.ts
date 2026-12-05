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
 * 能生成“车行隧道”的道路等级。
 *
 * OSM 的 `tunnel=yes` 不区分车行隧道和地下人行通道 / 地下车库坡道 / 地下公交站。
 * footway / pedestrian / path / steps / cycleway / track 是行人体系，service / busway
 * 多是车库坡道与站场通道：它们按车行隧道拟合时会被压到地面以下 7~12m，再沿同类
 * 道路拉出 200m 敞开引道，端州牌坊广场那种“广场被挖成天坑”就是这么来的。
 *
 * 这里只保留真正会通行机动车、且有连续纵断面的道路等级；link 一并保留，
 * 因为高速/快速路隧道洞口常接一段 `*_link` 匝道。
 */
export const VEHICLE_TUNNEL_CLASS =
  /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$/;

export function isVehicleTunnelClass(c: string): boolean {
  return VEHICLE_TUNNEL_CLASS.test(c);
}

/**
 * 隧道净高（米）。车行隧道按 5.6m 的机动车限界；行人/自行车/服务/公交
 * 按各自的使用对象收小，洞门才不会在广场上立成一堵 6m 高的混凝土墙。
 */
export function tunnelClearance(c: string): number {
  if (c === 'busway') return 4.2;
  if (c === 'service') return 3.2;
  if (c === 'track') return 3.0;
  if (/^(footway|pedestrian|path|cycleway|steps)$/.test(c)) return 2.6;
  return 5.6;
}

/**
 * 非车行隧道洞口的敞开段长度（米）。行人按 ~42° 的楼梯/坡道，服务道按
 * ~22° 的车库坡道，公交按 ~27° 的站场坡道；都夹在隧道自身长度以内。
 * 车行隧道不用这个值，仍走 `lowerTunnelApproach` 的 90~420m 引道。
 */
export function tunnelPortalRamp(c: string, depth: number): number {
  const d = Math.max(0, depth);
  if (c === 'service') return Math.min(60, Math.max(12, d * 2.5));
  if (c === 'busway') return Math.min(70, Math.max(16, d * 2.0));
  if (c === 'track') return Math.min(50, Math.max(10, d * 2.2));
  return Math.min(24, Math.max(6, d * 1.1));
}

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
