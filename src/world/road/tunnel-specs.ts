/**
 * OSM 道路数据里缺失、但游戏必须知道的隧道资料。
 *
 * 为什么单独放一个文件：
 * - OSM 的 `tunnel=yes` 只标“暗埋段”，不标整条隧道的敞开引道；
 * - 双孔隧道在 OSM 里常被拆成两条互不对齐的 way，长度和洞口位置都不等于官方总长；
 * - 净空、车道数、明挖/山岭、官方总长这些字段 OSM 没有，但洞口埋深、覆土、
 *   引道坡度和箱体尺寸都要用。
 *
 * 这里只记录“事实”，不在这个文件里做几何。几何仍由 RoadNetwork / Props / Terrain
 * 读取本表后统一处理。
 */

export interface TunnelSpec {
  /** 官方名称，同时用于日志 */
  name: string;
  /** OSM 里对应的隧道 token id（双孔两条都列） */
  osmIds: string[];
  /** 官方总长（m）；null 表示没有可靠公开数据，保持 OSM 长度 */
  officialLength: number | null;
  /** 官方/资料暗埋段长度（m），用于反推两端敞开引道 */
  closedLength?: number;
  /** OSM 实际标出的暗埋段长度（m），与官方值可能差几米 */
  osmClosedLength?: number;
  /** 结构类型：明挖下沉 / 山岭 */
  structure: 'cut' | 'mountain';
  /** 净空（m）。白坭官方 5.5，其余按城市快速路 5.6 */
  clearance?: number;
  /** 主路车道数（双向） */
  lanes?: number;
  /** 资料出处 */
  source?: string;
  /** 需要人工注意的差异 */
  note?: string;
}

export const TUNNEL_SPECS: TunnelSpec[] = [
  {
    name: '鼎湖牌坊隧道',
    osmIds: ['9097', '9113'],
    officialLength: 777.1,
    closedLength: 224,
    osmClosedLength: 224,
    structure: 'cut',
    clearance: 5.6,
    lanes: 6,
    source: '澎湃新闻/肇庆发布：东进大道鼎湖牌坊下穿隧道，全长 777.1m，明挖，下穿罗隐路',
    note: 'OSM 每条洞只有 224m 闭口段；两端引道合计需 553.1m，按每端 276.55m 反推',
  },
  {
    name: '观砚隧道',
    osmIds: ['9142', '9144'],
    officialLength: 806,
    closedLength: 241,
    osmClosedLength: 242,
    structure: 'cut',
    clearance: 5.6,
    lanes: 6,
    source: '南方+：观砚隧道总长 806m，暗埋段 241m，下穿观砚大道/罗隐路',
    note: 'OSM 242/244m 与官方暗埋段 241m 基本一致；两端引道各约 282.5m',
  },
  {
    name: '砚阳隧道',
    osmIds: ['11088', '11089'],
    officialLength: 680,
    osmClosedLength: 58,
    structure: 'cut',
    clearance: 5.6,
    lanes: 6,
    source: '澎湃新闻/肇庆发布：砚阳隧道下穿砚阳路，全长 680m，主路双向六车道',
    note: 'OSM 仅标了 58m 暗埋段，敞开引道几乎全缺；按每端 311m 反推。位置按东进大道廊道推断',
  },
  {
    name: '白坭隧道',
    osmIds: ['20967', '20970'],
    officialLength: 1298,
    closedLength: 792,
    osmClosedLength: 840,
    structure: 'cut',
    clearance: 5.5,
    lanes: 6,
    source: '佛山日报：白坭隧道 1298m（253m 敞开 + 792m 闭口 + 253m 敞开），单箱双室双向六车道，净空 5.5m',
    note: 'OSM 两条洞 840/833m，已接近官方 792m 闭口段加两端洞门',
  },
  {
    name: '九源隧道',
    osmIds: ['15197', '15198'],
    officialLength: null,
    closedLength: 2574,
    osmClosedLength: 2574,
    structure: 'mountain',
    clearance: 5.6,
    lanes: 6,
    source: 'OSM way 实测；未查到可靠官方总长',
    note: '山岭隧道，保持 OSM 长度 2574/2543m；洞口在 OSM 端点',
  },
  {
    name: '石头窝隧道',
    osmIds: ['15194', '15195'],
    officialLength: null,
    closedLength: 1493,
    osmClosedLength: 1493,
    structure: 'mountain',
    clearance: 5.6,
    lanes: 6,
    source: 'OSM way 实测；未查到可靠官方总长',
    note: '山岭隧道，保持 OSM 长度 1493/1488m',
  },
];

/** 按 OSM token id 找官方资料；找不到返回 undefined，调用方保持原逻辑。 */
export function tunnelSpecFor(parts: { id: string; n: string }[]): TunnelSpec | undefined {
  for (const s of TUNNEL_SPECS) {
    if (parts.some((p) => s.osmIds.includes(p.id))) return s;
  }
  return undefined;
}
