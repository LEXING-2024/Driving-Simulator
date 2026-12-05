/**
 * 路口综合体：把 25m 内互相挨着的站并成一个「组」，组内互连的腿不再各画一圈斑马线。
 *
 * 密老城（端州四路一带）实测：45m 见方里有 19 个站，每个站都给自己的每条腿画一组
 * 斑马线 + 停止线，于是同一条断面被 3~4 个站各画一遍，白色横条叠成一片；
 * 站在哪块板上都说不清。现实里这一片就是**一个路口**，只有外缘一圈人行过街。
 *
 * 判据：
 *   - 两站中心距 ≤ `radius`（25m）才有资格并组；
 *   - 并组后整组的跨度（包围盒对角）不超过 `SPAN`（55m）—— 否则会顺着相邻站一路
 *     链下去，把半个城区连成一组（实测会出 33 站 / 234m 的怪物组）；
 *   - 一条腿的另一端节点落在同组的站上 → 这条腿是「组内腿」，不画斑马线/停止线。
 *
 * 用 25m 网格做邻近查询，全图 3.6 万站只比较邻近格，不两两全扫。
 */
import type { Topo } from './topo';
import type { Site } from './sites';

export interface ClusterInfo {
  /** 每个站所属组的编号（组号 = 组内最小站号） */
  of: Int32Array;
  /** 组的个数（含单站组） */
  count: number;
  /** 属于「组内互连」的腿（Leg.i），这些口不画斑马线 */
  internal: Set<number>;
  /** 最大的几个组：站数、跨度 */
  big: { root: number; n: number; span: number }[];
}

/** 中心距超过这个值就不算同一个路口综合体 */
export const CLUSTER_R = 25;
/** 一组的最大包围盒对角，防止顺着相邻站链成一大片 */
export const CLUSTER_SPAN = 55;

export function clusterSites(topo: Topo, sites: Site[], radius = CLUSTER_R, span = CLUSTER_SPAN): ClusterInfo {
  const n = sites.length;
  const of = new Int32Array(n);
  for (let i = 0; i < n; i++) of[i] = i;

  const minX = new Float64Array(n);
  const maxX = new Float64Array(n);
  const minZ = new Float64Array(n);
  const maxZ = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    minX[i] = maxX[i] = sites[i].cx;
    minZ[i] = maxZ[i] = sites[i].cz;
  }

  const find = (x: number): number => {
    let r = x;
    while (of[r] !== r) r = of[r];
    while (of[x] !== r) {
      const y = of[x];
      of[x] = r;
      x = y;
    }
    return r;
  };

  // 候选对：网格邻近，按距离从近到远并，跨度超限就放弃
  const cell = radius;
  const grid = new Map<number, number[]>();
  const key = (gx: number, gz: number): number => (gx + 100000) * 200003 + (gz + 100000);
  for (let i = 0; i < n; i++) {
    const gx = Math.floor(sites[i].cx / cell);
    const gz = Math.floor(sites[i].cz / cell);
    const k = key(gx, gz);
    const arr = grid.get(k);
    if (arr) arr.push(i);
    else grid.set(k, [i]);
  }
  const pairs: { i: number; j: number; d: number }[] = [];
  const r2 = radius * radius;
  for (let i = 0; i < n; i++) {
    const s = sites[i];
    const gx = Math.floor(s.cx / cell);
    const gz = Math.floor(s.cz / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = grid.get(key(gx + dx, gz + dz));
        if (!arr) continue;
        for (const j of arr) {
          if (j <= i) continue;
          const d2 = (sites[j].cx - s.cx) ** 2 + (sites[j].cz - s.cz) ** 2;
          if (d2 <= r2) pairs.push({ i, j, d: d2 });
        }
      }
    }
  }
  pairs.sort((a, b) => a.d - b.d);

  for (const p of pairs) {
    const ra = find(p.i);
    const rb = find(p.j);
    if (ra === rb) continue;
    const x0 = Math.min(minX[ra], minX[rb]);
    const x1 = Math.max(maxX[ra], maxX[rb]);
    const z0 = Math.min(minZ[ra], minZ[rb]);
    const z1 = Math.max(maxZ[ra], maxZ[rb]);
    if (Math.hypot(x1 - x0, z1 - z0) > span) continue;
    const root = Math.min(ra, rb);
    const child = Math.max(ra, rb);
    of[child] = root;
    minX[root] = x0;
    maxX[root] = x1;
    minZ[root] = z0;
    maxZ[root] = z1;
  }
  for (let i = 0; i < n; i++) of[i] = find(i);

  // 节点 -> 站
  const nodeSites = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    for (const nd of sites[i].nodes) {
      const a = nodeSites.get(nd);
      if (a) a.push(i);
      else nodeSites.set(nd, [i]);
    }
  }

  // 组内腿：另一端节点落在同组的站上（含本站自己吞掉的内部短段）
  const internal = new Set<number>();
  for (let i = 0; i < n; i++) {
    const root = of[i];
    for (const sl of sites[i].legs) {
      const seg = topo.segs[sl.leg.seg];
      if (!seg) continue;
      const other = seg.from === sl.leg.node ? seg.to : seg.from;
      const owners = nodeSites.get(other);
      if (!owners) continue;
      for (const o of owners) {
        if (of[o] === root) {
          internal.add(sl.leg.i);
          break;
        }
      }
    }
  }

  const cnt = new Map<number, number>();
  for (let i = 0; i < n; i++) cnt.set(of[i], (cnt.get(of[i]) ?? 0) + 1);
  const big = [...cnt.entries()]
    .filter(([, c]) => c > 1)
    .map(([root, c]) => {
      let x0 = Infinity;
      let z0 = Infinity;
      let x1 = -Infinity;
      let z1 = -Infinity;
      for (let i = 0; i < n; i++) {
        if (of[i] !== root) continue;
        x0 = Math.min(x0, sites[i].cx);
        x1 = Math.max(x1, sites[i].cx);
        z0 = Math.min(z0, sites[i].cz);
        z1 = Math.max(z1, sites[i].cz);
      }
      return { root, n: c, span: Math.hypot(x1 - x0, z1 - z0) };
    })
    .sort((a, b) => b.n - a.n)
    .slice(0, 8);

  return { of, count: cnt.size, internal, big };
}

