import type { Tokens } from '../types';

/** 运行时合并后的环岛：OSM 的多段 fragment 在这里归一成一个圆环。 */
export interface Roundabout {
  id: number;
  x: number;
  z: number;
  r: number;
  y: number;
  w: number;
  lanes: number;
  mouths?: { bearing: number; width: number }[];
  /** 拓扑实体 id（road-topology.json）；有值说明 mouths 来自精确 entries 而非几何猜测 */
  topoId?: number;
  /** 精确进出口：angle 为环上参数角，outBearing 为出环方向 */
  entries?: {
    angle: number;
    outBearing: number;
    w: number;
    legs: { bearing: number; w: number; l: number; c: string }[];
  }[];
}

/** 一条已算好的斑马线几何（不含 y；y 仍由各分块的 surfY 采）。 */
export interface CrosswalkBand {
  ox: number;
  oz: number;
  dirx: number;
  dirz: number;
  nx: number;
  nz: number;
  bandLen: number;
  halfW: number;
  shift: number;
  spans: { a: number; b: number }[];
  stopA: number;
  stopB: number;
}

export interface JunctionArm {
  x: number;
  z: number;
  width: number;
  bearing: number;
  t?: Tokens;
  bx?: number;
  bz?: number;
  edge?: number;
  /** 跨分块复用 crosswalkBand 的扫描结果；null = 这条进口确认画不了。 */
  g?: CrosswalkBand | null;
}

/** 进口转向车道口袋。side=-1/+1 是相对 nx/nz 法向的哪一侧。 */
export interface ApproachPocket {
  side: number;
  width: number;
  length: number;
  taper: number;
  use: 'l' | 'r' | 'u';
}

/** 一个进口的车道使用计划（不含口袋；口袋由 pocketPlans 另存）。 */
export interface ApproachUse {
  uses: ('s' | 'l' | 'r' | 'u')[];
  nl: number;
  oneway: boolean;
  halfW: number;
  laneW: number;
  ux: number;
  uz: number;
  nx: number;
  nz: number;
  tx: number;
  tz: number;
  left: boolean;
  right: boolean;
  through: boolean;
  hasUturn: boolean;
}

export interface JunctionInfo {
  id?: number;
  x: number;
  z: number;
  radius: number;
  y?: number;
  tokens: Set<string>;
  outside: JunctionArm[];
  corners?: number[][];
  solids?: { p: number[][]; x0: number; x1: number; z0: number; z1: number }[];
  suppress?: boolean;
  median?: boolean;
  kind?: string;
  markReach?: number;
  synthetic?: boolean;
  fakeCrossing?: boolean;
  noCrosswalk?: boolean;
}
