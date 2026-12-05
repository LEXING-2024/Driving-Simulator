/**
 * road3 · 分离式双幅之间的中央分隔带（绿化带）
 *
 * 为什么要有它：东进大道 167 条 way 全部是 `oneway`（`w14.6|l4|o1` 43 条、
 * `w11.1|l3|o1` 115 条），两个方向各画一条 14.6m 的带子、中心相距 27.8m。
 * 中间那 13m 空地原来什么都不画，于是每条带内部那条 `v = 0` 的**同向车道
 * 分界虚线**被读成"双向路的中心线画成了虚线"。
 *
 * 这里把两条对向单行幅之间的空地做成实体岛（`scene.island`），带体两侧的
 * 黄边线 + 中间这条绿带，一眼就是"分隔式干道"。
 *
 * 判据（全部可复核，没有魔法常数）：
 *   - 候选：`oneway`、`len ≥ 45`、`w ≥ 7`、`cls ∈ {motorway…tertiary}`；
 *   - 配对：方向点积 < −0.8（反向）、中心距 ≤ 45m；
 *   - 边缘间隙 `gap = dist − (wA + wB)/2`，取 2.5…34m（贴近的交给
 *     `junction3.medianIslands` 的鼻端，太宽的（>34m）不是中分带，是地块）；
 *   - 连续段：相邻采样（12m）间距 ≤ 20m、gap 变化 ≤ 8m，总长 ≥ 45m；
 *   - 离 `deg ≥ 3` 节点 18m 内整段跳过 —— 那是路口，中分带要断在口线上，
 *     鼻端由 `medianIslands` 补。
 */

import type { Topo, Seg } from './topo';
import type { V2 } from './geom';

export interface MedianStrip {
  /** 中分带中心线（世界米制） */
  pts: V2[];
  /** 半宽（米），由段内 gap 中位数给出 */
  half: number;
  /** 配对的两条幅 */
  a: number;
  b: number;
}

const CLS_OK = /^(motorway|trunk|primary|secondary|tertiary)$/;

interface Sample {
  p: V2;
  s: number;
  si: number;
}

function samplesOf(seg: Seg, step: number): Sample[] {
  const out: Sample[] = [];
  const pts = seg.pts;
  if (pts.length < 2) return out;
  let acc = 0;
  let next = 0;
  out.push({ p: [pts[0][0], pts[0][1]], s: 0, si: -1 });
  next = step;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (segLen > 1e-6 && acc + segLen >= next) {
      const t = (next - acc) / segLen;
      out.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], s: next, si: -1 });
      next += step;
    }
    acc += segLen;
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (!tail || Math.hypot(tail.p[0] - last[0], tail.p[1] - last[1]) > 1e-3) {
    out.push({ p: [last[0], last[1]], s: acc, si: -1 });
  }
  return out;
}

function dirOf(seg: Seg): V2 {
  const p = seg.pts;
  const a = p[0];
  const b = p[p.length - 1];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}

const key = (cx: number, cz: number): string => `${cx},${cz}`;

export function buildMedians(topo: Topo, opts: { step?: number; cell?: number } = {}): MedianStrip[] {
  const step = opts.step ?? 12;
  const cell = opts.cell ?? 60;
  const cand: Seg[] = [];
  for (const s of topo.segs) {
    if (!s || s.dead) continue;
    if (!s.oneway || s.len < 45 || s.w < 7) continue;
    if (!CLS_OK.test(s.cls)) continue;
    cand.push(s);
  }
  if (!cand.length) return [];

  /* 采样 + 网格 */
  const grid = new Map<string, Sample[]>();
  const all: Sample[][] = [];
  for (let k = 0; k < cand.length; k++) {
    const ss = samplesOf(cand[k], step);
    for (const s of ss) s.si = k;
    all.push(ss);
    for (const s of ss) {
      const kk = key(Math.floor(s.p[0] / cell), Math.floor(s.p[1] / cell));
      const list = grid.get(kk);
      if (list) list.push(s);
      else grid.set(kk, [s]);
    }
  }

  /* 路口节点：deg ≥ 3 的 18m 内不许有中分带 */
  const ndGrid = new Map<string, V2[]>();
  const ndCell = 24;
  /** 离 deg ≥ 3 节点多近就不许有中分带。2m 是留给"路口面被后画的沥青盖住"的余量：
   *  绘制顺序改成 walk → 中分带 → 沥青之后，绿带可以直接顶到口线，多余的部分由
   *  路口面和带体盖掉，不再需要 18m 的避让（那会在每个路口留 35~40m 的黑豁口）。 */
  const CLEAR = 2;
  for (const n of topo.nodes) {
    if (!n || n.deg < 3) continue;
    const kk = key(Math.floor(n.x / ndCell), Math.floor(n.z / ndCell));
    const list = ndGrid.get(kk);
    const p: V2 = [n.x, n.z];
    if (list) list.push(p);
    else ndGrid.set(kk, [p]);
  }
  const nearNode = (p: V2): boolean => {
    const cx = Math.floor(p[0] / ndCell);
    const cz = Math.floor(p[1] / ndCell);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const list = ndGrid.get(key(cx + i, cz + j));
        if (!list) continue;
        for (const q of list) if (Math.hypot(q[0] - p[0], q[1] - p[1]) < CLEAR) return true;
      }
    }
    return false;
  };

  const out: MedianStrip[] = [];
  const cdir = cand.map(dirOf);

  for (let i = 0; i < cand.length; i++) {
    const A = cand[i];
    const aS = all[i];
    if (aS.length < 3) continue;
    /** b → 采样对（按 A 的里程排序） */
    const pairs = new Map<number, { s: number; mid: V2; gap: number }[]>();
    for (const sa of aS) {
      if (nearNode(sa.p)) continue;
      const cx = Math.floor(sa.p[0] / cell);
      const cz = Math.floor(sa.p[1] / cell);
      let bestJ = -1;
      let bestD = Infinity;
      let bestQ: V2 | null = null;
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const list = grid.get(key(cx + di, cz + dj));
          if (!list) continue;
          for (const sb of list) {
            if (sb.si <= i) continue;
            const B = cand[sb.si];
            if (Math.abs(A.w - B.w) > 12) continue;
            // 必须同路名：按"最近的一条反向幅"配对会把主路和旁边另一条支路配成对，
            // 画出来的绿带会斜插进路面（密老城实测）。同名的两幅才是同一条街。
            if (!A.name || A.name !== B.name) continue;
            if (cdir[i][0] * cdir[sb.si][0] + cdir[i][1] * cdir[sb.si][1] > -0.8) continue;
            const d = Math.hypot(sb.p[0] - sa.p[0], sb.p[1] - sa.p[1]);
            if (d > 45 || d < 3) continue;
            /*
             * 必须是"并排"的两幅，不是"顺着走"的两条路：
             * A→B 的方向要与 A 的走向近似垂直（|dot| < 0.35）。只有这一条能把
             * 「主路 + 前面拐弯的同名支路」这种斜向错配挡掉 —— 那种配对画出来的
             * 绿带是一头宽一头窄的楔子，斜插在路面边上（密老城实测）。
             */
            const ux = (sb.p[0] - sa.p[0]) / d;
            const uz = (sb.p[1] - sa.p[1]) / d;
            if (Math.abs(ux * cdir[i][0] + uz * cdir[i][1]) > 0.35) continue;
            const gap = d - (A.w + B.w) / 2;
            if (gap < 2.5 || gap > 34) continue;
            if (d < bestD) {
              bestD = d;
              bestJ = sb.si;
              bestQ = sb.p;
            }
          }
        }
      }
      if (bestJ < 0 || !bestQ) continue;
      const list = pairs.get(bestJ) ?? [];
      list.push({
        s: sa.s,
        mid: [(sa.p[0] + bestQ[0]) / 2, (sa.p[1] + bestQ[1]) / 2],
        gap: bestD - (A.w + cand[bestJ].w) / 2,
      });
      pairs.set(bestJ, list);
    }

    for (const [j, list] of pairs) {
      list.sort((p, q) => p.s - q.s);
      let run: typeof list = [];
      const flush = (): void => {
        if (run.length < 4) return;
        const span = run[run.length - 1].s - run[0].s;
        if (span < 60) return;
        const gaps = run.map((r) => r.gap).sort((p, q) => p - q);
        const med = gaps[Math.floor(gaps.length / 2)];
        if (med < 2.5 || med > 34) return;
        // 宽度必须稳定：一头宽一头窄的是斜向错配，不是中分带
        if (gaps[gaps.length - 1] - gaps[0] > med * 0.6 + 1.5) return;
        /*
         * 两端各顺着切线多伸出 `ext`：这段是**鼻端**，会被后画的路口面/带体盖掉
         * （绘制顺序 walk → 中分带 → 沥青）。不伸出去的话，两条幅在路口前收拢
         * 的那块三角地是纯黑，读起来像"路上破了个洞"（用户说的黑豁口）。
         */
        const pts = run.map((r) => r.mid);
        const ext = 6;
        const head = pts[0];
        const nxt = pts[1] ?? pts[0];
        const hl = Math.hypot(head[0] - nxt[0], head[1] - nxt[1]) || 1;
        const tail = pts[pts.length - 1];
        const prv = pts[pts.length - 2] ?? tail;
        const tl = Math.hypot(tail[0] - prv[0], tail[1] - prv[1]) || 1;
        pts.unshift([head[0] + ((head[0] - nxt[0]) / hl) * ext, head[1] + ((head[1] - nxt[1]) / hl) * ext]);
        pts.push([tail[0] + ((tail[0] - prv[0]) / tl) * ext, tail[1] + ((tail[1] - prv[1]) / tl) * ext]);
        out.push({
          pts: run.map((r) => r.mid),
          /*
           * 绿带宽度**不等于**两幅之间的空地宽度：`gap` 是中心线间距减两个半宽，
           * 东进大道实测 8.8~13.2m，按它铺出来是 9~13m 宽的绿带（用户："隔离带
           * 没这个宽吧"）。这里按国内干道的实际做法收窄：两侧各留 2.0~2.2m 的
           * 硬路肩/缘石带，绿带本体夹在 1.4~4.4m。
           */
          half: Math.max(0.7, Math.min(med / 2 - 2.0, 2.2)),
          a: A.id,
          b: cand[j].id,
        });
      };
      for (const cur of list) {
        if (!run.length) {
          run = [cur];
          continue;
        }
        const prev = run[run.length - 1];
        if (cur.s - prev.s <= 20 && Math.abs(cur.gap - prev.gap) <= 8) run.push(cur);
        else {
          flush();
          run = [cur];
        }
      }
      flush();
    }
  }
  return out;
}

