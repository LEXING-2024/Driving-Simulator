/**
 * 道路领域公共出口。
 *
 * 外部模块（World / Terrain / Props / Vehicle）优先从 `world/road` 取类型与
 * 规格；具体实现文件仍可直接 import，便于按需拆分与测试。
 */
export { RoadNetwork } from './RoadNetwork';
export * from './roadSpec';
export * from './roadGeometry';
export type {
  ApproachPocket,
  ApproachUse,
  CrosswalkBand,
  JunctionArm,
  JunctionInfo,
  Roundabout,
} from './roadTypes';
