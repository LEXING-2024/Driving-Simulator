import type { Tokens } from '../types';
import { clamp, smoothstep } from '../../core/math';
import { stationsOf } from './alignment';
import { ROAD_LIFT } from './roadSpec';
import type { JunctionInfo } from './roadTypes';

/**
 * 把 42m 内、同层的地面路口并成一组，统一用组内最高标高；
 * 再在每条进口 token 的弧长上做 smoothstep 过渡，避免路口边缘硬台阶。
 * 只读写 junctionInfo 与 token.elev，不依赖 RoadNetwork 其他状态。
 */
export function flattenJunctionHeights(junctionInfo: Map<number, JunctionInfo>, tokens: Tokens[]): void {
  // 大型斜交口常被 OSM 拆成相距 30~40m 的两个节点，两个节点各自取“最高进口”当标高，
  // 会差 0.5m 以上：中间那条连接路就斜着翘起来，把斑马线切成两半。
  // 先把 42m 内、同层的地面路口并成一组，统一用组内最高标高。
  const infos = [...junctionInfo.values()].filter((j) => !j.suppress && j.kind !== 'grade' && j.kind !== 'roundabout');
  // 同样是全量两两比较的 O(n²)：26k 路口 × 2 pass ≈ 6.8 亿次 hypot。
  // 用 42m 网格只找邻格，按原来的 a→b 顺序处理，合并结果与旧实现逐对一致。
  const CELL = 42;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < infos.length; i++) {
    const key = `${Math.floor(infos[i].x / CELL)},${Math.floor(infos[i].z / CELL)}`;
    let bucket = grid.get(key);
    if (!bucket) grid.set(key, (bucket = []));
    bucket.push(i);
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < infos.length; a++) {
      const A = infos[a];
      const gx = Math.floor(A.x / CELL);
      const gz = Math.floor(A.z / CELL);
      const near: number[] = [];
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = grid.get(`${gx + ox},${gz + oz}`);
          if (!bucket) continue;
          for (const b of bucket) {
            if (b <= a) continue;
            if (Math.hypot(A.x - infos[b].x, A.z - infos[b].z) > CELL) continue;
            near.push(b);
          }
        }
      }
      near.sort((x, y) => x - y);
      for (const b of near) {
        const B = infos[b];
        // 42m 内可能是立交上下层，高差大的不能并组，否则低层路口会被抬 20m。
        if (Math.abs((A.y ?? 0) - (B.y ?? 0)) > 2.2) continue;
        const y = Math.max(A.y ?? 0, B.y ?? 0);
        A.y = y;
        B.y = y;
      }
    }
  }
  // 进口锚点：每条 junction 的每根进口（outside）在自己的 token 上找最近点，
  // 记下弧长位置与该路口的统一标高。旧写法只在「顶点落在 radius+2m 内」时
  // 才下锚，而进口外缘在 radius+2.4 ~ radius+8，全部落空 —— 等于没执行。
  const anchorsByToken = new Map<Tokens, { s0: number; target: number; len: number }[]>();
  const sCache = new Map<Tokens, number[]>();
  for (const j of infos) {
    const jy = j.y;
    if (jy == null || !Number.isFinite(jy)) continue;
    // `info.y` 是**路面**标高（tops 已含 ROAD_LIFT），`t.elev` 是路基标高。
    // 旧值 0.39 = 0.36 + 0.03，是 ROAD_LIFT 改成 0.06 之前留下的：每个路口
    // 都被压到比铺面低 0.33m，车过路口先下坑再上来。必须用当前常量换算。
    const target = jy - (ROAD_LIFT + 0.03);
    for (const o of j.outside) {
      const t = o.t;
      if (!t || t.b || t.u || t.ra || t.p.length < 2) continue;
      let s = sCache.get(t);
      if (!s) {
        s = stationsOf(t.p);
        sCache.set(t, s);
      }
      let bi = 0;
      let bd = Infinity;
      for (let i = 0; i < t.p.length; i++) {
        const d = Math.hypot(t.p[i][0] - o.x, t.p[i][1] - o.z);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      }
      if (bd > 16) continue;
      // 过渡长度按高差给：最多 6% 的坡就能消化完，最短 12m、最长 90m。
      // 旧写法固定 11m、且 |dy| > 2.2m 直接跳过 —— 城区相邻两条路差 3~6m 是常态，
      // 跳过的结果就是路口边缘一道硬台阶（用户报「该同水平却不是」）。
      const dy = Math.abs(t.elev[bi] - target);
      const len = clamp(12 + dy / 0.06, 12, 90);
      let list = anchorsByToken.get(t);
      if (!list) {
        list = [];
        anchorsByToken.set(t, list);
      }
      list.push({ s0: s[bi], target, len });
    }
  }
  const touched = new Set<Tokens>();
  for (const t of tokens) {
    const anchors = anchorsByToken.get(t);
    if (!anchors || !anchors.length) continue;
    const n = t.p.length;
    const s = sCache.get(t)!;
    const bw = new Float64Array(n);
    const bt = new Float64Array(n);
    for (const a of anchors) {
      const s0 = a.s0;
      let lo = 0;
      while (lo < n && s[lo] < s0 - a.len) lo++;
      for (let k = lo; k < n && s[k] < s0 + a.len; k++) {
        const d = Math.abs(s[k] - s0);
        const w = 1 - smoothstep(0, a.len, d);
        if (w <= 0) continue;
        // 旧写法是「谁权重大就用谁的目标」，相邻两个进口 10m 内目标差 5m 时，
        // 逐点会在两个目标之间来回跳 —— 纵断面变成 15.9/17.2/13.7/18.5 的锯齿，
        // 车过路口像在搓板路上。改成按权重求加权平均，冲突的进口自然融合成一段坡。
        bw[k] += w;
        bt[k] += w * a.target;
      }
    }
    let any = false;
    for (let k = 0; k < n; k++) {
      if (bw[k] <= 1e-6) continue;
      const w = Math.min(1, bw[k]);
      const target = bt[k] / bw[k];
      t.elev[k] = t.elev[k] * (1 - w) + target * w;
      any = true;
    }
    if (any) {
      // 再抹一遍 3 点平滑，去掉融合后残留的折点（两端不动，路口锚点已在上一步吸收）
      const e = t.elev.slice();
      for (let pass = 0; pass < 2; pass++) {
        const src = e.slice();
        for (let k = 1; k < n - 1; k++) e[k] = (src[k - 1] + 2 * src[k] + src[k + 1]) / 4;
      }
      e[0] = t.elev[0];
      e[n - 1] = t.elev[n - 1];
      t.elev = e;
      touched.add(t);
    }
  }
  // 过渡是 smoothstep（一阶连续、坡率 ≤6%），**不再做全局 relaxSlopes**：
  // 旧写法吸附完再按 hardMax 投影一遍，会把刚对齐的路口重新拉走，
  // 这正是「同一个路口各腿还是不同高」反复修不掉的直接原因。
  if (touched.size) console.info(`[roads] 路口标高拉平 ${touched.size} 条`);
}
