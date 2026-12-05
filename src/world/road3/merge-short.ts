/**
 * road3 · 拓扑层「短段合并」
 *
 * 现实数据里一条路常被 OSM 切成 10~20m 的碎段（路口前后各一小截、跨线桥引道、
 * 两条 way 接缝）。这种段在渲染时两端各要让出 ~6m 的口距（斑马线 + 停止线），
 * 中间剩下的带体不到 1.5m，只能缩成一个楔子 —— 视觉上就是「路突然被掐细」。
 *
 * 这里在**拓扑层**把 A→stub→B 并成一条几何：保留较长的那条（id 不变），
 * 把短段整条拼进去，宽度/车道数按长段统一，中间那个 deg=2 的节点作废。
 * 这样下游（sites / trims / ribbon）从一开始就看不到短段，不用再各自打补丁。
 *
 * 只做「共线」的合并（两腿夹角 ≥ 150°）：
 *   折角大的短段是真实的转弯连接线，并进去会把路口拧歪。
 */
import type { Nd, Seg, Topo } from './topo';
import type { V2 } from './geom';

/** 短段阈值：超过这个长度说明它自己就能放下一个口 */
const SHORT = 30;
/** 两段宽度差上限：差太多说明是两条路（主路 + 匝道），不能并 */
const MAX_DW = 2.2;
/** 两腿方向夹角余弦：> -0.87 表示夹角 < 150°，不作为共线处理 */
const MIN_COS = -0.87;

export interface MergeStat {
  /** 被并掉的段数 */
  segs: number;
  /** 作废的中间节点数 */
  nodes: number;
  /** 并进去的总长度 */
  len: number;
}

function dirAt(pts: V2[], end: 0 | 1): { dir: V2; bearing: number } | null {
  if (pts.length < 2) return null;
  const a = end === 0 ? pts[0] : pts[pts.length - 1];
  const b = end === 0 ? pts[1] : pts[pts.length - 2];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 1e-6) return null;
  const dir: V2 = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
  return { dir, bearing: Math.atan2(dir[0], -dir[1]) };
}

export function mergeShort(topo: Topo, verbose = false): MergeStat {
  const segs = topo.segs;
  const stat: MergeStat = { segs: 0, nodes: 0, len: 0 };
  if ((globalThis as unknown as { ROAD3_NOMERGE?: boolean }).ROAD3_NOMERGE) return stat;

  // 并一次可能让相邻那条也变成短段，跑几轮收敛
  for (let pass = 0; pass < 4; pass++) {
    let did = 0;
    for (const nd of topo.nodes) {
      if (nd.legs.length !== 2 || nd.level !== 0 || nd.role === 'ring') continue;
      const l1 = topo.legs[nd.legs[0]];
      const l2 = topo.legs[nd.legs[1]];
      if (!l1 || !l2) continue;
      const A = segs[l1.seg];
      const B = segs[l2.seg];
      if (!A || !B || A === B || A.dead || B.dead) continue;
      if (A.ring || B.ring || A.tu || B.tu || A.br !== B.br) continue;
      if (A.layer !== B.layer || A.oneway !== B.oneway || A.cls !== B.cls) continue;
      if (A.ramp !== B.ramp) continue;
      if (A.name && B.name && A.name !== B.name) continue;
      if (Math.abs(A.w - B.w) > MAX_DW) continue;
      if (Math.min(A.len, B.len) > SHORT) continue;
      if (l1.dir[0] * l2.dir[0] + l1.dir[1] * l2.dir[1] > MIN_COS) continue;

      const long = A.len >= B.len ? A : B;
      const short = A.len >= B.len ? B : A;
      const lp = A.len >= B.len ? l1 : l2; // 节点处长段的腿
      const lq = A.len >= B.len ? l2 : l1; // 节点处短段的腿

      // 短段「远离该节点」的一端
      const qFarEnd: 0 | 1 = lq.end === 0 ? 1 : 0;
      const qFarId = qFarEnd === 0 ? short.from : short.to;
      const qFarNode = topo.byId.get(qFarId);
      if (qFarNode === undefined) continue;

      const qPts: V2[] = lq.end === 0 ? short.pts : [...short.pts].reverse(); // 节点端在前
      let pts: V2[];
      let newFrom: number;
      let newTo: number;
      if (lp.end === 1) {
        // 长段的节点端是 to：把短段接在后面
        pts = [...long.pts, ...qPts.slice(1)];
        newFrom = long.from;
        newTo = qFarId;
      } else {
        // 长段的节点端是 from：把短段接在前面（反向）
        const head = [...qPts].reverse().slice(0, -1); // 远离端 → 节点前一点
        pts = [...head, ...long.pts];
        newFrom = qFarId;
        newTo = long.to;
      }
      if (pts.length < 2) continue;

      // 长段的另一端不能又被改（否则 from/to 会自相矛盾）
      if (newFrom === newTo) continue;

      long.pts = pts;
      long.len = long.len + short.len;
      long.from = newFrom;
      long.to = newTo;
      // 宽度 / 车道数按长段统一
      stat.len += short.len;
      stat.segs++;

      short.dead = true;
      short.len = 0;

      // 短段远端那条腿改指长段
      const farNd = topo.nodes[qFarNode];
      for (const li of farNd.legs) {
        const lb = topo.legs[li];
        if (!lb || lb.seg !== short.id) continue;
        lb.seg = long.id;
        lb.end = qFarId === newFrom ? 0 : 1;
        lb.w = long.w;
        lb.lanes = long.lanes;
        const dd = dirAt(pts, lb.end);
        if (dd) {
          lb.dir = dd.dir;
          lb.bearing = dd.bearing;
        }
      }

      // 中间节点作废
      nd.legs = [];
      nd.deg = 0;
      nd.effDeg = 0;
      nd.pairs = [];
      nd.gradeLegs = [];
      nd.role = 'pass';
      stat.nodes++;
      did++;
    }
    if (!did) break;
  }

  if (verbose) {
    console.log(`短段合并：并掉 ${stat.segs} 段 / 作废节点 ${stat.nodes} / 吸收长度 ${stat.len.toFixed(0)}m`);
  }
  return stat;
}

export type { Nd, Seg };

