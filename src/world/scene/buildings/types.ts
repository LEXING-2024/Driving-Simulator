/**
 * 程序化建筑的类型定义。
 *
 * 这一层只描述"这是什么楼、长什么样"，不碰 Three.js。
 * 具体几何在 `kit.ts` / `archetypes.ts`，分块与材质在 `Buildings.ts`。
 */

import type { MeshBuilder } from '../../geom';

export type Quality = 'low' | 'medium' | 'high';

/** 建筑原型。新增原型时同步 `archetypes.ts` 的 switch 与 `style.ts` 的分类。 */
export type Archetype =
  | 'tower-office'
  | 'tower-residential'
  | 'tower-hotel'
  | 'slab-residential'
  | 'apartment'
  | 'office-low'
  | 'shophouse'
  | 'townhouse'
  | 'urban-village'
  | 'villa'
  | 'village'
  | 'shed'
  | 'mall'
  | 'market'
  | 'civic'
  | 'school'
  | 'hospital'
  | 'factory'
  | 'warehouse'
  | 'temple'
  | 'parking';

/** 立面材质族：不同族共用一套贴图，靠顶点色区分片区与楼龄。 */
export type WallKind = 'office' | 'res' | 'old' | 'tile' | 'industrial';

export type RoofKind = 'flat' | 'gable' | 'hip' | 'sawtooth' | 'terrace' | 'open';

/**
 * 体量语法。不是“建筑类型”，而是一组可复用的组合规则：
 * 同一套墙、窗、阳台、屋顶零件，通过主楼/翼楼/塔楼的拆分方式得到不同轮廓。
 * `single` = 不拆分，沿用原型的单一体量。
 */
export type MassingKind = 'single' | 'setback' | 'stepped' | 'podium' | 'twin' | 'l-shape' | 'u-shape' | 'row';

/**
 * 立面语法。控制同一体量上的窗、凸窗、阳台、防盗网如何交替，
 * 不改变建筑用途，只改变“这栋楼长得像哪个年代/哪个价位”。
 */
export type FacadeKind = 'mixed' | 'balcony' | 'bay' | 'grille' | 'ribbon';

export type RGB = [number, number, number];

export interface Palette {
  wall: RGB;
  trim: RGB;
  accent: RGB;
  roof: RGB;
  glass: RGB;
  sign: RGB;
  metal: RGB;
}

export interface BuildingStyle {
  arch: Archetype;
  /** 0 = 村镇 / 1 = 普通城区 / 2 = 成熟商圈 / 3 = 核心 CBD */
  economy: 0 | 1 | 2 | 3;
  wall: WallKind;
  roof: RoofKind;
  /** 四舍五入后的层数（只用于生成细部，不反过来改建筑高度）。 */
  floors: number;
  floorH: number;
  groundH: number;
  /** 两跨贴图的横向宽度（米）。 */
  bayW: number;
  /** 两层的贴图纵向高度（米）。 */
  vTile: number;
  pal: Palette;
  seed: number;
  /** 临街边的下标；没有临街面时是长边。 */
  front: number;
  /** 入口在临街边上的位置 0..1。 */
  frontP: number;
  streetDist: number;
  streetW: number;
  streetClass: string;
  area: number;
  long: number;
  short: number;
  /** 主朝向（长轴，弧度）。 */
  yaw: number;
  arcade: boolean;
  /** 细节等级 0..1，用于同一原型内做贫富差异。 */
  detail: number;
  /** 裙楼层数（0 表示没有裙楼）。 */
  podium: number;
  /** 塔楼相对裙楼的内收距离（米）。 */
  towerInset: number;
  /** 是否按地标级处理（更高的女儿墙、屋顶构架、航空灯）。 */
  landmark: boolean;
  /** 体量拆分规则；不填等同于 single。 */
  massing?: MassingKind;
  /** 立面开窗/阳台的组合规则；不填等同于 mixed。 */
  facade?: FacadeKind;
}

export interface BuildingItem {
  pts: number[][];
  /** 场地基准（最低角点再降一点）。 */
  base: number;
  /** 台基顶面。 */
  pad: number;
  /** 墙顶标高（= 地面 + OSM 高度）。 */
  top: number;
  h: number;
  area: number;
  cx: number;
  cz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  k: number;
  r: number;
  style: BuildingStyle;
}

/** 生成一块几何时共用的材质桶。 */
export interface BuildEnv {
  wall: MeshBuilder;
  wallCol: number[];
  glass: MeshBuilder;
  glassCol: number[];
  trim: MeshBuilder;
  trimCol: number[];
  roof: MeshBuilder;
  roofCol: number[];
  metal: MeshBuilder;
  metalCol: number[];
  shop: MeshBuilder;
  shopCol: number[];
  sign: MeshBuilder;
  signCol: number[];
  foliage: MeshBuilder;
  foliageCol: number[];
  /** 0 = 只有体量，1 = 中景细节，2 = 近景全细节。 */
  level: 0 | 1 | 2;
}
