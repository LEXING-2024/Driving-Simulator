export interface RoadDef {
  i: number;
  c: string;
  n: string;
  w: number;
  l: number;
  o: 0 | 1;
  b: 0 | 1;
  u: 0 | 1;
  y: number;
  p: 0 | 1;
  s: number;
  /** 环岛分组；同一座环岛被 OSM 拆成多条 way 时共享同一个编号，0 表示非环岛。 */
  r?: number;
  x: number[][];
  id: number[];
}

export interface JunctionDef {
  id: number;
  x: number;
  z: number;
}

export interface RailDef {
  k: string;
  /** 制图分类：高速铁路 / 城际铁路 / 普速铁路 / 城市轨道等。 */
  t?: 'high_speed' | 'intercity' | 'normal' | 'service' | 'light_rail' | 'subway' | 'tram';
  b: 0 | 1;
  u: 0 | 1;
  y: number;
  n: string;
  p: number[][];
}

export interface AreaDef {
  k: string | number;
  n?: string;
  p: number[][];
  /** 水域关系里的内环（湖心岛、江心洲），按外环坐标存储。 */
  h?: number[][][];
}

export interface BuildingDef {
  p: number[][];
  h: number;
  k: number;
  r: number;
  /** OSM 公共建筑用途：1 学校 / 2 医院 / 3 政务文化 / 4 市场 / 5 停车楼。 */
  u?: number;
}

export interface DistrictDef {
  name: string;
  adcode: number;
  center: number[];
  rings: number[][][];
}

export interface WorldFile {
  origin: { lon: number; lat: number };
  districts?: DistrictDef[];
  roads: RoadDef[];
  junctions: JunctionDef[];
  rail: RailDef[];
  water: AreaDef[];
  land: AreaDef[];
  /** place=island/islet 的独立岛屿轮廓，压在水面之上绘制。 */
  islands?: AreaDef[];
  buildings: BuildingDef[];
  stats: Record<string, number>;
}

export interface DemMeta {
  width: number;
  height: number;
  step: number;
  west: number;
  south: number;
  east: number;
  north: number;
  origin: { lon: number; lat: number };
  min: number;
  max: number;
  metersPerLon: number;
  metersPerLat: number;
  /** 高程数组编码：int16 时按 scale 还原成米（省一半内存与下载量）。 */
  encoding?: 'int16' | 'float32';
  scale?: number;
}

export interface Tokens {
  id: string;
  n: string;
  p: number[][];
  w: number;
  b: number;
  u: number;
  o: number;
  l: number;
  c: string;
  /** 源 RoadDef 下标（拆分后各段仍指向同一条 OSM way）。 */
  src?: number;
  /** 本段起止 OSM 节点 id；拆分后按实际端点重写。 */
  sNode?: number | null;
  eNode?: number | null;
  /** OSM layer（桥 +1 / 隧道 -1 / 地面 0）。走廊分组按层隔离，避免把跨线桥拉平。 */
  layer?: number;
  d: number;
  laneW: number;
  elev: number[];
  maxHalf: number;
  /** 环岛分组编号（来自 OSM junction=roundabout 的连通分组），0 表示普通道路。 */
  ra?: number;
  /** 环岛圆心/平均半径/统一标高，仅 ra>0 时有意义。 */
  rcx?: number;
  rcz?: number;
  rr?: number;
  /** 隧道工法：山岭隧道从洞口直接进山；明挖/下沉式需要敞开引道。 */
  tunnelKind?: 'mountain' | 'cut' | 'shallow';
  /** 暗埋段起止里程（沿 token 的累计长度，m）。 */
  portalA?: number;
  portalB?: number;
  /**
   * 非车行隧道：两端是否只是内部接缝（不建洞口、不挖坡道）。
   * `[true, false]` = 起点接另一段隧道；`[false, true]` = 终点接另一段。
   */
  portalInternal?: [boolean, boolean];
  /** 暗埋段顶板标高。 */
  coverTop?: number;
  /** 隧道建筑限界净高。 */
  clearance?: number;
  /**
   * 下沉隧道敞开引道：逐点相对原路面的下挖深度（m），仅非隧道 token 使用。
   * 由 `RoadNetwork.lowerTunnelApproach()` 写入；`Props` 据此画连续挡墙，
   * `Terrain.buildRoadTop()` 会把路基压到引道标高，形成真正的路槽。
   */
  trench?: number[];
  /** 折线包围盒 [minX, minZ, maxX, maxZ]，用于按分块裁剪可视几何。 */
  bb?: [number, number, number, number];
  /** 中央分隔带掉头/回转连接段：几何已被改成半圆，宽度按单车道收窄。 */
  uturn?: boolean;
  /** 掉头弧逐点宽度：两端与主路同宽，弧顶收窄成单车道，避免接缝处出现台阶。 */
  uw?: number[];
  /** 进口转向车道（3→4 车道口袋）的逐点宽度；与 uw 一样是渲染/采样宽度数组。 */
  pw?: number[];
  /** 落在环岛中心岛内、应整条剔除（缓存，避免分块时重复计算）。 */
  drop?: boolean;
  /**
   * 路基/桥面相对原地面（DEM）的最大高差，米。正数是填方（路堤 / 高架），负数是挖方（路堑）。
   * 由 `RoadNetwork.buildElevations()` 在纵断面定稿后统一算一次：
   * 城市里的「基围/防洪堤上的路」和「高架」都靠这个值判别，不要再各自拿 DEM 现算。
   */
  fill?: number;
}
