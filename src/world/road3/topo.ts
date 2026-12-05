/**
 * road2 · 拓扑层：把 `road-topology.json`（构建期产物）+ `world.json`（几何）
 * 合成一张可直接画图的路网。
 *
 * 为什么两份都要：
 *   - 拓扑给出了 OSM 节点级的事实：deg / effDeg（双幅合腿后的有效度数）、
 *     pairs（同街双幅配对）、gradeLegs（跨层腿）、entryOf（环岛）、环岛进出口、
 *     匝道与跨层边。这些是运行时**无法**从 token 或几何反推的。
 *   - world.json 给出全分辨率折线。拓扑只带 seg 编号，不带几何。
 *
 * seg 编号是精确可复原的（已实测 91,150 条腿 100% 命中、端点偏差 0.000m）：
 * 按构建器同一套规则（VEH 过滤 + 被 ≥2 条 way 引用的节点切段）遍历 world.roads，
 * 得到的 seg[i].from/to 与拓扑里的 `seg` 字段逐一对应。因此不需要改构建器，
 * 也不需要读 .qa。
 */
import type { RoadTopology, TopoRoundabout } from '../road/roadTopology';
import { polyLen, trimPolyline } from './geom';
import type { V2 } from './geom';

const VEH =
  /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway|(motorway|trunk|primary|secondary|tertiary)_link)$/;

/** 节点在绘制中的角色 —— 决定「画不画路口面、要不要停止线」。 */
export type Role =
  | 'junction' // 真路口（十字/丁字/多岔）：面 + 转向轨迹 + 停止线 + 斑马线
  | 'pass' // 贯通（joint / 双幅合腿 / 跨层）：只做接头，不做面
  | 'deadend' // 路尽头：半圆灯泡
  | 'ring' // 环岛入口：环道实体负责铺面
  | 'portal'; // 桥头/隧道口：路面连续，标高另算

export interface Seg {
  id: number;
  way: number;
  from: number;
  to: number;
  pts: V2[];
  len: number;
  w: number;
  lanes: number;
  cls: string;
  oneway: boolean;
  br: boolean;
  tu: boolean;
  layer: number;
  name: string;
  ring: number;
  /** 该段是否属于某条跨层连续边（桥/隧） */
  gate: boolean;
  /** 该段是否为匝道（*_link 且连接跨层与地面） */
  ramp: boolean;
  /** road3 短段合并把它整条并进了邻段：不再出带体 */
  dead?: boolean;
}

export interface Leg {
  i: number;
  node: number;
  seg: number;
  end: 0 | 1;
  /** 从节点向外的单位向量 */
  dir: V2;
  bearing: number;
  w: number;
  lanes: number;
  cls: string;
  oneway: boolean;
  br: boolean;
  tu: boolean;
  /** 单行时：是否「驶离节点」 */
  away: boolean;
  /** 是否属于该节点 pairs 里的双幅腿 */
  paired: boolean;
}

export interface Nd {
  i: number;
  id: number;
  x: number;
  z: number;
  kind: string;
  deg: number;
  /** 双幅合腿后的有效度数：判断是不是真路口用它 */
  effDeg: number;
  level: number;
  role: Role;
  entryOf: number | null;
  /** 同街双幅配对（元素是 legs 的下标） */
  pairs: number[][];
  gradeLegs: number[];
  legs: number[];
}

export interface Topo {
  nodes: Nd[];
  legs: Leg[];
  segs: Seg[];
  rings: TopoRoundabout[];
  byId: Map<number, number>;
  /** seg 是否被任一节点引用为跨层腿 */
  segGate: Set<number>;
}

interface WorldRoad {
  i: number;
  c: string;
  n?: string;
  w: number;
  l: number;
  o: number;
  b: number;
  u: number;
  y: number;
  p?: number;
  rb?: number;
  /** 环岛分组号 */
  r?: number;
  x: [number, number][];
  id: number[];
}

export interface WorldLike {
  roads: WorldRoad[];
}

/** 复原构建器的 seg 切分（与 tools/build-topology-v2.mjs 第 2 步完全一致）。 */
export function buildSegs(world: WorldLike, topoJson: RoadTopology): Seg[] {
  const roads = world.roads;
  // 构建器的判据是 nodeRefs.get(id).ways.size >= 2，即「被几条不同的 way 引用」。
  // 同一 way 内重复出现的节点（闭合环线首尾同点）只算一次，所以必须按 way 去重计。
  const nodeWays = new Map<number, number>();
  for (const r of roads) {
    if (!VEH.test(r.c)) continue;
    const ids = r.id || [];
    const seen = new Set<number>();
    for (const id of ids) {
      if (!Number.isFinite(id) || seen.has(id)) continue;
      seen.add(id);
      nodeWays.set(id, (nodeWays.get(id) ?? 0) + 1);
    }
  }
  const isTopo = (id: number) => (nodeWays.get(id) ?? 0) >= 2;
  void topoJson;

  const ringOfSeg = new Map<number, number>();
  void ringOfSeg;
  void topoJson;

  const out: Seg[] = [];
  for (const r of roads) {
    if (!VEH.test(r.c)) continue;
    const ids = r.id || [];
    const xs = r.x || [];
    const n = Math.min(ids.length, xs.length);
    if (n < 2) continue;
    const cuts: number[] = [];
    for (let k = 1; k < n - 1; k++) if (isTopo(ids[k])) cuts.push(k);
    const bounds = [0, ...cuts, n - 1];
    for (let i = 0; i < bounds.length - 1; i++) {
      const a = bounds[i];
      const b = bounds[i + 1];
      if (b <= a) continue;
      const pts: V2[] = [];
      for (let k = a; k <= b; k++) pts.push([xs[k][0], xs[k][1]]);
      const len = polyLen(pts);
      if (len < 0.5) continue;
      out.push({
        id: out.length,
        way: r.i,
        from: a === 0 ? ids[0] ?? null : ids[a],
        to: b === n - 1 ? ids[n - 1] ?? null : ids[b],
        pts,
        len,
        w: r.w,
        lanes: r.l,
        cls: r.c,
        oneway: r.o === 1,
        br: r.b === 1,
        tu: r.u === 1,
        layer: r.y,
        name: r.n ?? '',
        ring: r.rb ? r.r ?? 0 : 0,
        gate: r.b === 1 || r.u === 1,
        ramp: /_link$/.test(r.c),
      });
    }
  }
  return out;
}

function roleOf(kind: string, effDeg: number, entryOf: number | null): Role {
  if (entryOf !== null) return 'ring';
  if (kind === 'end') return 'deadend';
  // 跨层节点：不做路口面（各腿按层分开），由标高把桥/隧拉开
  if (kind === 'grade') return 'pass';
  if (kind === 'bridgehead' || kind === 'tunnelportal') return effDeg >= 3 ? 'junction' : 'portal';
  return effDeg >= 3 ? 'junction' : 'pass';
}

/**
 * 节点处的局部切向：从节点端沿折线走 8m（最多 3 段）的方向。
 * 拓扑里的 bearing 是 25m 平均方位角，遇到路口处有折角的粗折线时，
 * 断面弦会歪 20~30°，斑马线就斜着横在路面上。
 */
function localDir(seg: Seg, end: 0 | 1): { dir: V2; bearing: number } {
  const pts = end === 0 ? seg.pts : [...seg.pts].reverse();
  if (pts.length < 2) return { dir: [0, -1], bearing: 0 };
  let acc = 0;
  let last = 1;
  for (let i = 1; i < pts.length; i++) {
    acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    last = i;
    if (acc >= 8 || i >= 3) break;
  }
  const dx = pts[last][0] - pts[0][0];
  const dz = pts[last][1] - pts[0][1];
  const l = Math.hypot(dx, dz);
  if (l < 1.2) return { dir: [0, -1], bearing: 0 };
  return { dir: [dx / l, dz / l], bearing: Math.atan2(dx, -dz) };
}

export function buildTopo(world: WorldLike, topoJson: RoadTopology): Topo {
  const segs = buildSegs(world, topoJson);
  const bySeg = new Map(segs.map((s) => [s.id, s]));

  const nodes: Nd[] = [];
  const legs: Leg[] = [];
  const byId = new Map<number, number>();

  for (const t of topoJson.nodes) {
    const i = nodes.length;
    const paired = new Set<number>();
    for (const g of t.pairs ?? []) for (const li of g) paired.add(li);
    const nd: Nd = {
      i,
      id: t.id,
      x: t.x,
      z: t.z,
      kind: t.kind,
      deg: t.legs.length,
      effDeg: t.effDeg ?? t.legs.length,
      level: t.level ?? 0,
      role: roleOf(t.kind, t.effDeg ?? t.legs.length, t.entryOf ?? null),
      entryOf: t.entryOf ?? null,
      pairs: t.pairs ?? [],
      gradeLegs: t.gradeLegs ?? [],
      legs: [],
    };
    for (let k = 0; k < t.legs.length; k++) {
      const tl = t.legs[k];
      const seg = bySeg.get(tl.seg);
      if (!seg) continue;
      // 防御：拓扑的 (seg,end) 必须真的指到这个节点，否则几何会画到别处
      const ok = tl.end === 0 ? seg.from === t.id : seg.to === t.id;
      if (!ok) continue;
      const ld = localDir(seg, tl.end as 0 | 1);
      legs.push({
        i: legs.length,
        node: i,
        seg: tl.seg,
        end: tl.end as 0 | 1,
        dir: ld.dir,
        bearing: ld.bearing,
        w: tl.w,
        lanes: tl.l,
        cls: tl.c,
        oneway: tl.o === 1,
        br: tl.br === 1,
        tu: tl.tu === 1,
        away: tl.o === 1 && tl.end === 0,
        paired: paired.has(k),
      });
      nd.legs.push(legs.length - 1);
    }
    nd.deg = nd.legs.length;
    byId.set(t.id, i);
    nodes.push(nd);
  }

  const segGate = new Set<number>();
  for (const nd of nodes) for (const li of nd.gradeLegs) {
    const l = legs[nd.legs[li]];
    if (l) segGate.add(l.seg);
  }

  return { nodes, legs, segs, rings: topoJson.roundabouts ?? [], byId, segGate };
}

/** 腿上距节点 s 米处的点与切向（s 沿该腿从节点向外） */
export function legPointAt(topo: Topo, leg: Leg, s: number): { p: V2; dir: V2 } {
  const seg = topo.segs[leg.seg];
  if (!seg) return { p: [0, 0], dir: [0, -1] };
  const pts = leg.end === 0 ? seg.pts : [...seg.pts].reverse();
  // pts[0] 是节点端
  const cut = trimPolyline(pts, s, 0);
  if (cut.length >= 2) {
    const a = cut[0];
    const b = cut[1];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { p: a, dir: [(b[0] - a[0]) / d, (b[1] - a[1]) / d] };
  }
  return { p: pts[pts.length - 1], dir: leg.dir };
}

/** 腿的折线（节点端 → 远离端） */
export function legPolyline(topo: Topo, leg: Leg): V2[] {
  const seg = topo.segs[leg.seg];
  if (!seg) return [];
  return leg.end === 0 ? seg.pts : [...seg.pts].reverse();
}

/** 车道宽（该腿自身） */
export const laneWidth = (leg: Leg): number => leg.w / Math.max(1, leg.lanes);
