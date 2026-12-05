/**
 * 路网拓扑实体（构建期 `tools/build-topology-v2.mjs` 产出，`public/data/road-topology.json`）。
 *
 * 只承载"运行时无法从 token 反推"的信息：
 *   - Roundabout.entries：环岛的精确进出口（拓扑上环上节点 + 出腿，双幅/多腿已合并）
 *   - GradeEdge：b=1 / 隧道的连续跨层边（桥面与地面分开算标高）
 *   - Ramp：*_link 连接跨层边与地面（含吸附偏移）
 *   - NodeFlag：哪些节点是环上接入点、哪些腿是跨层腿、哪些腿是同街双幅
 *
 * 没有这个文件时全部退回旧逻辑（`roundabouts[].mouths` 靠端点距离猜）。
 */
export interface TopoEntry {
  id: number;
  /** 环上方位角，与环道参数角同系（a + π/2 = bearing） */
  angle: number;
  /** 出环方向（atan2(dx, -dz)） */
  outBearing: number;
  /** 该进口的最大宽度 */
  w: number;
  nodes: [number, number][];
  legs: { bearing: number; w: number; l: number; c: string }[];
}

export interface TopoRoundabout {
  id: number;
  center: [number, number];
  radius: number;
  ringWidth: number;
  cls: string[];
  entries: TopoEntry[];
}

export interface TopoGradeEdge {
  id: number;
  level: number;
  cls: string;
  bridge: boolean;
  tunnel: boolean;
  length: number;
  from: [number, number] | null;
  to: [number, number] | null;
}

export interface TopoRamp {
  id: number;
  cls: string;
  w: number;
  length: number;
  snapOffset: number | null;
  a: [number, number] | null;
  b: [number, number] | null;
  pts: [number, number][] | null;
}

export interface TopoLeg {
  /** 拓扑段 id（= .qa/topology-v2.json 的 segs[].id），排查用，运行时不必解析 */
  seg: number;
  /** 该腿在段上的哪一端：0 = 段首，1 = 段尾 */
  end: number;
  /** 从节点向外看的方向，atan2(dx, -dz)，北 = 0 */
  bearing: number;
  w: number;
  l: number;
  c: string;
  o: number;
  br: number;
  tu: number;
}

export interface TopoNodeFlag {
  id: number;
  x: number;
  z: number;
  kind: string;
  deg: number;
  effDeg: number;
  level: number;
  sameLevelDeg?: number;
  entryOf: number | null;
  pairs: number[][];
  gradeLegs: number[];
  /** 全量腿集合：构建期按 OSM 节点 id 精确聚合，含双幅合并后的真实条数 */
  legs: TopoLeg[];
}

export interface RoadTopology {
  version: number;
  generatedAt?: string;
  roundabouts: TopoRoundabout[];
  gradeEdges: TopoGradeEdge[];
  ramps: TopoRamp[];
  nodes: TopoNodeFlag[];
}

let TOPO: RoadTopology | null = null;
let NODE_FLAGS: Map<number, TopoNodeFlag> | null = null;
/** 0.5m 网格坐标索引：运行时 token 端点没有 OSM node id，只能按坐标认领。 */
let NODE_GRID: Map<string, TopoNodeFlag> | null = null;
let MISS = false;

const gridKey = (x: number, z: number) => `${Math.round(x * 2)}_${Math.round(z * 2)}`;

/** 启动时调一次；文件缺失/版本不符时静默退回旧逻辑。 */
export async function loadRoadTopology(): Promise<void> {
  if (TOPO || MISS) return;
  try {
    const url = `${import.meta.env.BASE_URL}data/road-topology.json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as RoadTopology;
    if (data.version !== 2) throw new Error(`version ${data.version}`);
    TOPO = data;
    NODE_FLAGS = new Map(data.nodes.map((n) => [n.id, n]));
    NODE_GRID = new Map();
    for (const n of data.nodes) NODE_GRID.set(gridKey(n.x, n.z), n);
    console.info(
      `[roads] 拓扑加载：环岛 ${data.roundabouts.length} · 跨层边 ${data.gradeEdges.length} · 匝道 ${data.ramps.length} · 节点 ${data.nodes.length} · 腿 ${data.nodes.reduce((a, n) => a + (n.legs?.length ?? 0), 0)}`
    );
  } catch (err) {
    MISS = true;
    console.info('[roads] 拓扑未加载（road-topology.json 缺失或版本不符），环岛/跨层退回旧逻辑', err);
  }
}

export const roadTopology = (): RoadTopology | null => TOPO;
export const topoNodeFlag = (osmId: number): TopoNodeFlag | undefined => NODE_FLAGS?.get(osmId);

/**
 * 按坐标认领拓扑节点（运行时 token 端点不带 OSM node id）。
 * 先查精确 0.5m 格，再扫 8 邻格取最近；超过 1.2m 视为不是同一个节点。
 * 1.2m 的依据：OSM 坐标保留 1 位小数（±0.05m），运行时 token 端点是重采样后的
 * 原始几何点，路口打断处与 OSM 节点通常差 0.1~0.4m，1.2m 不会误认邻路口。
 */
export function topoNodeAt(x: number, z: number): TopoNodeFlag | undefined {
  if (!NODE_GRID) return undefined;
  const exact = NODE_GRID.get(gridKey(x, z));
  if (exact) return exact;
  const cx = Math.round(x * 2);
  const cz = Math.round(z * 2);
  let best: TopoNodeFlag | undefined;
  let bd = 1e9;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const n = NODE_GRID.get(`${cx + i}_${cz + j}`);
      if (!n) continue;
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
  }
  return bd <= 1.2 ? best : undefined;
}

/** 匹配运行时的 Roundabout。两者 id 都来自 world.json 的 `r` 分组号，先按 id 精确匹配；
 *  id 对不上时再退回圆心/半径几何匹配（旧缓存里 `r` 被改写过的情况）。 */
export function matchTopoRoundabout(x: number, z: number, r: number, id?: number): TopoRoundabout | null {
  if (!TOPO) return null;
  if (id !== undefined) {
    const byId = TOPO.roundabouts.find((rb) => rb.id === id);
    if (byId) return byId;
  }
  let best: TopoRoundabout | null = null;
  let bd = 1e9;
  for (const rb of TOPO.roundabouts) {
    const d = Math.hypot(rb.center[0] - x, rb.center[1] - z);
    if (d < 30 && Math.abs(rb.radius - r) < 18 && d < bd) {
      best = rb;
      bd = d;
    }
  }
  return best;
}

/** 把拓扑 entries 转成运行时 mouths（bearing/width），并保留 entry 的 legs 供斑马线用。 */
export function mouthsFromEntries(rb: TopoRoundabout, ringWidth: number): { bearing: number; width: number }[] {
  const out: { bearing: number; width: number }[] = [];
  for (const e of rb.entries) {
    out.push({ bearing: e.outBearing, width: Math.min(ringWidth + 0.7, e.w) });
  }
  return out;
}
