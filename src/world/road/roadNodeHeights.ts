import type { Geo } from '../geo';

export interface NodeHeightInfo {
  byKey: Map<string, number>;
  grid: Map<string, { x: number; z: number; y: number }[]>;
}

/**
 * 节点高程索引：同一路口 24m 内、地面相差 <2.2m 的 OSM 节点并成一组，取中值。
 * 纯输入输出，不依赖 RoadNetwork 的 token/缓存状态。
 */
export function buildNodeHeights(js: readonly { id: number; x: number; z: number }[], geo: Geo): NodeHeightInfo {
  const n = js.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const gy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = js[i];
    const hs = [geo.groundAt(j.x, j.z), geo.groundAt(j.x + 3, j.z), geo.groundAt(j.x - 3, j.z), geo.groundAt(j.x, j.z + 3), geo.groundAt(j.x, j.z - 3)];
    hs.sort((a, b) => a - b);
    gy[i] = hs[2];
  }
  const CG = 30;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const j = js[i];
    const k = `${Math.floor(j.x / CG)},${Math.floor(j.z / CG)}`;
    let a = grid.get(k);
    if (!a) {
      a = [];
      grid.set(k, a);
    }
    a.push(i);
  }
  for (let i = 0; i < n; i++) {
    const j = js[i];
    const gx = Math.floor(j.x / CG), gz = Math.floor(j.z / CG);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = grid.get(`${gx + dx},${gz + dz}`);
        if (!arr) continue;
        for (const k of arr) {
          if (k <= i) continue;
          const q = js[k];
          if (Math.hypot(q.x - j.x, q.z - j.z) > 24) continue;
          // 立交上下层不能并组：地面差太多就不是同一个路口。
          if (Math.abs(gy[k] - gy[i]) > 2.2) continue;
          union(i, k);
        }
      }
    }
  }
  const acc = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let a = acc.get(r);
    if (!a) {
      a = [];
      acc.set(r, a);
    }
    a.push(gy[i]);
  }
  const clusterY = new Map<number, number>();
  for (const [r, a] of acc) {
    a.sort((p, q) => p - q);
    clusterY.set(r, a[Math.floor(a.length / 2)]);
  }
  const byKey = new Map<string, number>();
  const nodes: { x: number; z: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const y = clusterY.get(find(i))!;
    byKey.set(`n${js[i].id}`, y);
    nodes.push({ x: js[i].x, z: js[i].z, y });
  }
  const jg = new Map<string, { x: number; z: number; y: number }[]>();
  for (const nd of nodes) {
    const k = `${Math.floor(nd.x / 60)},${Math.floor(nd.z / 60)}`;
    let a = jg.get(k);
    if (!a) {
      a = [];
      jg.set(k, a);
    }
    a.push(nd);
  }
  return { byKey, grid: jg };
}
