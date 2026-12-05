/**
 * road2 · 路口综合体（site）。
 *
 * OSM 里一条双幅路（中间有分隔带）与另一条路相交时，不会只有一个节点：
 * 每个象限一个，彼此只隔 10~25m，四条腿各连各的。逐节点画路口面会得到
 * 四块小面 + 中间一大块没铺装的空当，这正是旧做法最刺眼的问题。
 *
 * 这里先把「短于 MERGE_LEN 的同类路口连接段」判为**路口内部边**，用并查集
 * 把节点并成一个 site，只把伸到 site 外面的腿（outer leg）留给几何层。
 * 于是：
 *   - 内部边不再生成 ribbon（它的面积由整块路口面覆盖）
 *   - 外腿的断面弦统一按 site 中心排序，围出一块完整的铺装面
 *   - 标线只画在外腿上，路口内保持干净
 *
 * 合并有三道闸门，防止把密集老城的一条街整条吞掉：
 *   1. 段长 ≤ MERGE_LEN（24m）
 *   2. 两端都至少是路口（effDeg ≥ 3），或是挂在路口上的 deg=2 接头
 *   3. site 直径 ≤ MAX_DIAM（46m）、成员 ≤ 6
 * 桥/隧（gate）、环岛（ring）一律不合并。
 */
import type { Leg, Nd, Topo } from './topo';
import type { V2 } from './geom';

export const MERGE_LEN = 20;
export const MAX_DIAM = 27;
const MAX_MEMBERS = 4;

export interface SiteLeg {
  leg: Leg;
  /** 腿所在节点 */
  node: Nd;
  /** 该腿在此节点 legs 数组里的序号 */
  k: number;
}

export interface Site {
  i: number;
  /** 成员节点（单节点 site 就是自己） */
  nodes: number[];
  cx: number;
  cz: number;
  /** 伸到 site 外的腿 */
  legs: SiteLeg[];
  /** 被吞掉的内部段 id */
  inner: number[];
  /** 角色取成员里最强的那个：junction > portal > pass */
  kind: 'junction' | 'pass' | 'deadend' | 'ring';
  level: number;
  /** 该 site 是否是环岛进口（成员里有 entryOf） */
  ring: number | null;
}

interface SegEnds {
  a: number | null;
  b: number | null;
}

/** 从腿反推每段的两个端点节点（null 表示拓扑外） */
function segEnds(topo: Topo): Map<number, SegEnds> {
  const m = new Map<number, SegEnds>();
  for (const l of topo.legs) {
    let e = m.get(l.seg);
    if (!e) {
      e = { a: null, b: null };
      m.set(l.seg, e);
    }
    if (l.end === 0) e.a = l.node;
    else e.b = l.node;
  }
  return m;
}

/**
 * 判断一条短段两端是不是「双幅路的跨线口」：
 * 每个节点除这条段之外的两条腿近似反向（贯通路），且两端贯通方向近似平行。
 */
function crossOver(topo: Topo, a: Nd, b: Nd, segId: number): boolean {
  const through = (nd: Nd): V2 | null => {
    const others: Leg[] = [];
    for (const li of nd.legs) {
      const l = topo.legs[li];
      if (l && l.seg !== segId) others.push(l);
    }
    if (others.length !== 2) return null;
    const [x, y] = others;
    if (x.dir[0] * y.dir[0] + x.dir[1] * y.dir[1] > -0.86) return null;
    return x.dir;
  };
  const da = through(a);
  const db = through(b);
  if (!da || !db) return false;
  return Math.abs(da[0] * db[0] + da[1] * db[1]) > 0.9;
}

export function buildSites(topo: Topo): Site[] {
  const ends = segEnds(topo);
  const parent = topo.nodes.map((_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const n = parent[x];
      parent[x] = r;
      x = n;
    }
    return r;
  };
  const members = new Map<number, number[]>();
  for (let i = 0; i < topo.nodes.length; i++) members.set(i, [i]);

  const inner: number[] = [];

  for (const seg of topo.segs) {
    if (seg.gate || seg.ring) continue;
    if (seg.len > MERGE_LEN) continue;
    const e = ends.get(seg.id);
    if (!e || e.a === null || e.b === null) continue;
    const na = topo.nodes[e.a];
    const nb = topo.nodes[e.b];
    if (!na || !nb || na.level !== nb.level) continue;
    if (na.role === 'deadend' || nb.role === 'deadend' || na.role === 'ring' || nb.role === 'ring') continue;
    // 合并判据：
    //   a) 两个节点都至少 4 条腿 —— 两条路真正相交；
    //   b) 或者两个都是 deg=3 的「跨线口」：其中一条腿是这条短连接线，
    //      另外两条构成贯通路且近似反向，且两端贯通方向近似平行。
    //      （双幅路的中央连接线就是这种形态，合并后整块跨线区一次铺完，
    //       分隔带在路口内被正确打断。）
    const cross = crossOver(topo, na, nb, seg.id);
    /**
     * Y 型分叉（匝道分流/汇入）：两端都是 deg=3 的真路口，中间只隔一段 20m 内的短连接。
     *
     * `crossOver` 只认"两条贯通路近似反向"的跨线口（双幅路中央连接线），Y 型分叉
     * 的两条腿夹角 60~90°，永远判不过 —— 于是两个站各自生成一块 collar，在分叉口
     * 互相重叠，看起来就是"路口面拼接很碎"（大冲互通 13717/12213 相距 13.7m 实测）。
     * 现实里匝道分流就是一个路口，应该合成一个 site 铺一整块面。
     */
    const yFork = na.effDeg >= 3 && nb.effDeg >= 3;
    if (na.deg < 4 || nb.deg < 4) {
      if (!cross && !yFork) continue;
    }

    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) continue;
    const ma = members.get(ra) ?? [];
    const mb = members.get(rb) ?? [];
    if (ma.length + mb.length > MAX_MEMBERS) continue;

    let diam = 0;
    for (const x of ma) {
      for (const y of mb) {
        const d = Math.hypot(topo.nodes[x].x - topo.nodes[y].x, topo.nodes[x].z - topo.nodes[y].z);
        if (d > diam) diam = d;
      }
    }
    if (diam > MAX_DIAM) continue;

    parent[rb] = ra;
    members.delete(rb);
    members.set(ra, [...ma, ...mb]);
    inner.push(seg.id);
  }

  // 链式合并会让一个 site 变成十几个腿的怪兽（一条街被整条吞掉）。
  // 只保留「2-连通」的组件：每个成员至少接两条内部边（真正的路口盒是四边闭合的），
  // 或者只有两个成员。3 个以上成员里出现端点（只接 1 条内部边）就整组作废。
  // 逐组件统计成员度数
  const degOf = new Map<string, number>();
  for (const segId of inner) {
    const e = ends.get(segId);
    if (!e || e.a === null || e.b === null) continue;
    const ra = find(e.a);
    if (find(e.b) !== ra) continue;
    for (const n of [e.a, e.b]) {
      const k = `${ra}:${n}`;
      degOf.set(k, (degOf.get(k) ?? 0) + 1);
    }
  }
  const badRoot = new Set<number>();
  for (const [k, d] of degOf) {
    const [r] = k.split(':');
    const root = Number(r);
    const size = members.get(root)?.length ?? 0;
    if (size >= 3 && d < 2) badRoot.add(root);
  }
  // 解散不合格组件
  for (const root of badRoot) {
    const mem = members.get(root) ?? [];
    if (mem.length < 2) continue;
    for (let i = 1; i < mem.length; i++) {
      parent[mem[i]] = mem[i];
      members.set(mem[i], [mem[i]]);
    }
    members.set(root, [root]);
  }
  const keptInner = inner.filter((segId) => {
    const e = ends.get(segId);
    if (!e || e.a === null || e.b === null) return false;
    return find(e.a) === find(e.b);
  });
  inner.length = 0;
  inner.push(...keptInner);

  const innerSet = new Set(inner);
  /**
   * 按 root 归组内部段。
   *
   * 旧写法 `inner: []` 直接把每个 site 的内部段丢掉了，下游（`scene3`）于是仍按
   * `topo.segs` 给这些短段生成 ribbon / 人行道 / 标线 —— 它们全落在路口面里面，
   * 与 collar 叠成几块互相穿插的三角形（大冲互通分叉口实测）。这里补回去，
   * 让装配层能把内部段整条跳过，面积交给整块路口面。
   */
  const innerByRoot = new Map<number, number[]>();
  for (const segId of inner) {
    const e = ends.get(segId);
    if (!e || e.a === null || e.b === null) continue;
    const r = find(e.a);
    if (find(e.b) !== r) continue;
    const arr = innerByRoot.get(r);
    if (arr) arr.push(segId);
    else innerByRoot.set(r, [segId]);
  }
  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < topo.nodes.length; i++) {
    const r = find(i);
    const g = byRoot.get(r);
    if (g) g.push(i);
    else byRoot.set(r, [i]);
  }

  const sites: Site[] = [];
  const nodeToSite = new Map<number, number>();
  byRoot.forEach((mem, root) => {
    let cx = 0;
    let cz = 0;
    for (const i of mem) {
      cx += topo.nodes[i].x;
      cz += topo.nodes[i].z;
    }
    cx /= mem.length;
    cz /= mem.length;

    const legs: SiteLeg[] = [];
    let hasRing = false;
    let level = 0;
    let maxEff = 0;
    for (const ni of mem) {
      const nd = topo.nodes[ni];
      if (nd.entryOf !== null) hasRing = true;
      level = Math.max(level, nd.level);
      maxEff = Math.max(maxEff, nd.effDeg);
      for (let k = 0; k < nd.legs.length; k++) {
        const l = topo.legs[nd.legs[k]];
        if (!l) continue;
        if (innerSet.has(l.seg)) continue;
        legs.push({ leg: l, node: nd, k });
      }
    }
    if (!legs.length && mem.length === 1) {
      // 没有任何腿的孤立节点：不生成 site
      return;
    }

    let kind: Site['kind'];
    if (hasRing) kind = 'ring';
    else if (mem.length === 1 && topo.nodes[mem[0]].role === 'deadend') kind = 'deadend';
    else if (maxEff >= 3) kind = 'junction';
    else kind = 'pass';

    const si = sites.length;
    for (const n of mem) nodeToSite.set(n, si);
    sites.push({
      i: si,
      nodes: mem,
      cx,
      cz,
      legs,
      inner: innerByRoot.get(root) ?? [],
      kind,
      level,
      ring: hasRing ? topo.nodes[mem.find((m) => topo.nodes[m].entryOf !== null)!].entryOf : null,
    });
  });

  for (const segId of innerSet) {
    const e = ends.get(segId);
    if (!e || e.a === null) continue;
    const si = nodeToSite.get(e.a);
    if (si === undefined) continue;
    sites[si].inner.push(segId);
  }
  return sites;
}
