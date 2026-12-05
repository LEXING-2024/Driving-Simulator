import type { Tokens } from '../types';
import { clamp, smoothstep } from '../../core/math';
import { roadSpec, stationsOf } from './alignment';
import { ROAD_LIFT } from './roadSpec';
import type { JunctionInfo } from './roadTypes';

type HeightAnchor = {
  s0: number;
  target: number;
  len: number;
  /** 端点锚点：token 的第几个端点；-1 表示穿路口的内部锚点。 */
  end: number;
};

/**
 * 把 42m 内、同层的地面路口并成一组，统一用组内最高标高；
 * 再在每条进口 token 的弧长上做 smoothstep 过渡，避免路口边缘硬台阶。
 * 只读写 junctionInfo 与 token.elev，不依赖 RoadNetwork 其他状态。
 */
export function flattenJunctionHeights(junctionInfo: Map<number, JunctionInfo>, tokens: Tokens[]): void {
  // 大型斜交口常被 OSM 拆成相距 30~40m 的两个节点，两个节点各自取“最高进口”当标高，
  // 会差 0.5m 以上：中间那条连接路就斜着翘起来，把斑马线切成两半。
  // 先把 42m 内、同层的地面路口并成一组，统一用组内最高标高。
  const infos = [...junctionInfo.values()].filter(
    (j) =>
      !j.suppress &&
      j.kind !== 'grade' &&
      j.kind !== 'roundabout' &&
      // 1~2 条腿的节点是 way 接缝 / 分幅连接，不是可驶入的路口。
      // 以前也给它下锚，结果把一条路的端点硬拉到“路口标高”，
      // 在只连一条 service 的陡坡上留下 10m 级断崖。
      j.outside.length >= 3
  );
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
  // 进口锚点：优先钉 token 的**真实端点**，而不是进口外缘外推点。
  // `o.x/o.z` 在路口外 `edge + 0.2` 米处；拿它找最近点会锚到端点内侧
  // 10~15m，端点本身只被 smoothstep 带一下，这正是“路口接缝 0.8~16m”
  // 的主要来源（377 处断崖里 317 处是这种锚点）。
  const anchorsByToken = new Map<Tokens, HeightAnchor[]>();
  const sCache = new Map<Tokens, number[]>();
  let endpointAnchors = 0;
  let interiorAnchors = 0;
  let skippedSteep = 0;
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
      const n = t.p.length;
      const d0 = Math.hypot(t.p[0][0] - j.x, t.p[0][1] - j.z);
      const d1 = Math.hypot(t.p[n - 1][0] - j.x, t.p[n - 1][1] - j.z);
      // 只在 token 端点确实停在路口时才走端点锚；穿路口的 token
      // （两端都离路口很远）仍锚在路口中心最近的内部点上。
      const endpoint = Math.min(d0, d1) <= (j.radius ?? 14) + 2.5;
      let bi = 0;
      let bd = Infinity;
      if (endpoint) {
        bi = d0 <= d1 ? 0 : n - 1;
        bd = Math.min(d0, d1);
      } else {
        for (let i = 0; i < n; i++) {
          const d = Math.hypot(t.p[i][0] - j.x, t.p[i][1] - j.z);
          if (d < bd) {
            bd = d;
            bi = i;
          }
        }
        if (bd > 16) continue;
      }
      const total = s[n - 1] - s[0];
      if (total < 1) continue;
      // 过渡长度按高差给：最多 6% 的坡就能消化完，最短 12m、最长 180m。
      // 端点锚只在一侧有长度；穿路口锚取较短一侧，避免把锚点权重推到端点外。
      const avail = endpoint
        ? total
        : Math.min(s[bi] - s[0], s[n - 1] - s[bi]);
      const spec = roadSpec(t.c);
      const maxGrade = spec.hardMax ?? spec.maxGrade;
      const dy = Math.abs(t.elev[bi] - target);
      // 高差本身超过这段路能消化的物理坡度时，硬拉只会把断崖搬成
      // 40% 的短坡。留给结构重分类（桥/隧/改线），这里先不动。
      if (dy > maxGrade * avail + 0.05) {
        skippedSteep++;
        continue;
      }
      const len = clamp(12 + dy / 0.06, 12, Math.min(180, Math.max(12, avail)));
      let list = anchorsByToken.get(t);
      if (!list) {
        list = [];
        anchorsByToken.set(t, list);
      }
      list.push({ s0: s[bi], target, len, end: endpoint ? bi : -1 });
      if (endpoint) endpointAnchors++;
      else interiorAnchors++;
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
      // 端点锚点不能被“保留旧端点”覆盖，否则刚才焊到路口的高度又回去了。
      const endTarget = new Map<number, { sum: number; target: number }>();
      for (const a of anchors) {
        if (a.end < 0) continue;
        const cur = endTarget.get(a.end) ?? { sum: 0, target: 0 };
        cur.sum += 1;
        cur.target += a.target;
        endTarget.set(a.end, cur);
      }
      if (endTarget.has(0)) e[0] = endTarget.get(0)!.target / endTarget.get(0)!.sum;
      else e[0] = t.elev[0];
      if (endTarget.has(n - 1)) e[n - 1] = endTarget.get(n - 1)!.target / endTarget.get(n - 1)!.sum;
      else e[n - 1] = t.elev[n - 1];
      t.elev = e;
      touched.add(t);
    }
  }
  // 过渡是 smoothstep（一阶连续、坡率 ≤6%），**不再做全局 relaxSlopes**：
  // 旧写法吸附完再按 hardMax 投影一遍，会把刚对齐的路口重新拉走，
  // 这正是「同一个路口各腿还是不同高」反复修不掉的直接原因。
  if (touched.size) {
    console.info(
      `[roads] 路口标高拉平 ${touched.size} 条（端点锚 ${endpointAnchors} / 穿路口锚 ${interiorAnchors} / 超坡跳过 ${skippedSteep}）`
    );
  }
}
