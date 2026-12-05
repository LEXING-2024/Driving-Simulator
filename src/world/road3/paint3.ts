/**
 * road3 · 标线
 *
 * 全部从断面推出来，没有一条是手摆的：
 *   边线     断面两侧，距缘石 0.22m
 *   中心线   双黄，±0.11m（单行路没有）
 *   车道线   由 laneEdges() 给出，**随宽度剖面一起收敛** —— 这就是 2→3 车道
 *            那条「新车道线」：它从缘石上长出来，再滑到全车道位置，天然是
 *            一条汇入渐变线，不需要另写一段几何
 *   停止线   只压驶入半幅
 *   斑马线   条长 = 车行方向 4~5.2m，条宽 0.45 / 间隔 0.65
 *   导流线   匝道汇入的外缘渐变
 */
import { ccw, dist, left, mul, norm, polyLen, sub, add } from './geom';
import type { V2 } from './geom';
import type { Leg, Seg, Topo } from './topo';
import { laneEdges, profiles3, secOfSeg } from './section';
import type { Mouth3 } from './junction3';
import { secAtLeg } from './junction3';
import type { Sec3 } from './ribbon3';

// 线宽（米，**半宽**，实际铺出来是 2 倍）：国标城市道路标线一般 15cm；
// 之前车道线 10cm，2D 下只有 1px，斜向抗锯齿后看着像断续的划痕。
const W_EDGE = 0.075;
const W_LANE = 0.075;
const W_CENTER = 0.075;
const W_STOP = 0.2;
/** 渐变段（车道增减）用实线的长度，米；0 = 全程虚线 */
const TAPER_SOLID = 0;
const CROSS_BAR = 0.45;
const CROSS_GAP = 0.65;

/** 腿上 (s, v) 处的点；v 沿 +left 为正 */
export function ptAt(topo: Topo, leg: Leg, s: number, v: number): V2 {
  const sec = secAtLeg(topo, leg, s);
  const n = left(sec.dir);
  return [sec.p[0] + n[0] * v, sec.p[1] + n[1] * v];
}

/** 腿上 s∈[s0,s1]、横向 v∈[v0,v1] 的矩形块 */
function block(topo: Topo, leg: Leg, s0: number, s1: number, v0: number, v1: number, step = 1.5): V2[] {
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  const a: V2[] = [];
  const b: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const s = s0 + ((s1 - s0) * i) / n;
    a.push(ptAt(topo, leg, s, v1));
    b.push(ptAt(topo, leg, s, v0));
  }
  return ccw([...a, ...b.reverse()]);
}

/** 折线加宽成带 */
function band(pts: V2[], half: number): V2[] {
  if (pts.length < 2) return [];
  const a: V2[] = [];
  const b: V2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[Math.min(pts.length - 1, i + 1)];
    const r = pts[Math.max(0, i - 1)];
    const d = norm(sub(q, r));
    if (!d[0] && !d[1]) continue;
    const n = left(d);
    a.push([p[0] + n[0] * half, p[1] + n[1] * half]);
    b.push([p[0] - n[0] * half, p[1] - n[1] * half]);
  }
  if (a.length < 2) return [];
  return ccw([...a, ...b.reverse()]);
}

/**
 * 按圆盘把一条带子切开：圆内的部分整段剔除。
 *
 * `band()` 输出的顶点是「左岸 N 个 + 右岸倒序 N 个」，所以按采样点还原左右岸，
 * 再按圆心距把连续落在圆外的采样点拼回带子 —— 这样横穿中心岛的长直线会被
 * 切成岛外两段，而不是整条删掉或整条留着穿过去。
 */
export function cutDisc(poly: V2[], c: V2, r: number): V2[][] {
  if (poly.length < 4 || poly.length % 2 !== 0) return [poly];
  const n = poly.length / 2;
  const A = poly.slice(0, n);
  const B = poly.slice(n).reverse();

  // 中线 + 半宽
  const mid: V2[] = [];
  const hw: number[] = [];
  for (let i = 0; i < n; i++) {
    mid.push([(A[i][0] + B[i][0]) / 2, (A[i][1] + B[i][1]) / 2]);
    hw.push(Math.hypot(A[i][0] - B[i][0], A[i][1] - B[i][1]) / 2);
  }

  /*
   * 按 1.5m 加密中线再判圆内外。
   * 长直线的顶点只有两端（各在一两百米外），不下潜采样的话"跨过圆盘"根本测不出来 ——
   * 之前那条横穿中心岛的车道线就是这么漏掉的。
   */
  let total = 0;
  for (let i = 1; i < mid.length; i++) total += Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]);
  const step = 1.5;
  const m2: V2[] = [mid[0]];
  const w2: number[] = [hw[0]];
  if (total > step) {
    let acc = 0;
    let next = step;
    for (let i = 1; i < mid.length; i++) {
      const dx = mid[i][0] - mid[i - 1][0];
      const dz = mid[i][1] - mid[i - 1][1];
      const d = Math.hypot(dx, dz);
      if (d < 1e-9) continue;
      while (next <= acc + d) {
        const u = (next - acc) / d;
        m2.push([mid[i - 1][0] + dx * u, mid[i - 1][1] + dz * u]);
        w2.push(hw[i - 1] + (hw[i] - hw[i - 1]) * u);
        next += step;
      }
      acc += d;
    }
    m2.push(mid[mid.length - 1]);
    w2.push(hw[hw.length - 1]);
  }

  const keep: boolean[] = m2.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]) >= r);
  return rebuild(m2, w2, keep);
}

/**
 * 按任意判据切带子：`keep(p)` 返回 true 的连续段留下。
 *
 * 与 `cutDisc` 共用同一套「还原左右岸 → 按判据分run」的重建逻辑，
 * 只是判据换成了一个函数（斑马线的矩形就是这么切出来的）。
 */
export function clipBand(poly: V2[], keepFn: (p: V2) => boolean): V2[][] {
  if (poly.length < 4 || poly.length % 2 !== 0) return [poly];
  const n = poly.length / 2;
  const A = poly.slice(0, n);
  const B = poly.slice(n).reverse();
  const mid: V2[] = [];
  const hw: number[] = [];
  for (let i = 0; i < n; i++) {
    mid.push([(A[i][0] + B[i][0]) / 2, (A[i][1] + B[i][1]) / 2]);
    hw.push(Math.hypot(A[i][0] - B[i][0], A[i][1] - B[i][1]) / 2);
  }
  let total = 0;
  for (let i = 1; i < mid.length; i++) total += Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]);
  const step = 0.6;
  const m2: V2[] = [mid[0]];
  const w2: number[] = [hw[0]];
  if (total > step) {
    let acc = 0;
    let next = step;
    for (let i = 1; i < mid.length; i++) {
      const dx = mid[i][0] - mid[i - 1][0];
      const dz = mid[i][1] - mid[i - 1][1];
      const d = Math.hypot(dx, dz);
      if (d < 1e-9) continue;
      while (next <= acc + d) {
        const u = (next - acc) / d;
        m2.push([mid[i - 1][0] + dx * u, mid[i - 1][1] + dz * u]);
        w2.push(hw[i - 1] + (hw[i] - hw[i - 1]) * u);
        next += step;
      }
      acc += d;
    }
    m2.push(mid[mid.length - 1]);
    w2.push(hw[hw.length - 1]);
  }
  return rebuild(m2, w2, m2.map(keepFn));
}

/** 按 `keep`（与中线采样一一对应）把左右岸重建成若干连续带 */
function rebuild(m2: V2[], w2: number[], keep: boolean[]): V2[][] {
  const out: V2[][] = [];
  let i = 0;
  while (i < m2.length) {
    if (!keep[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < m2.length && keep[j + 1]) j++;
    if (j > i) {
      const a: V2[] = [];
      const b: V2[] = [];
      for (let k = i; k <= j; k++) {
        const p = m2[k];
        const q = m2[Math.min(m2.length - 1, k + 1)];
        const s0 = m2[Math.max(0, k - 1)];
        let dx = q[0] - s0[0];
        let dz = q[1] - s0[1];
        const L = Math.hypot(dx, dz) || 1;
        dx /= L;
        dz /= L;
        a.push([p[0] + dz * w2[k], p[1] - dx * w2[k]]);
        b.push([p[0] - dz * w2[k], p[1] + dx * w2[k]]);
      }
      out.push(ccw([...a, ...b.reverse()]));
    }
    i = j + 1;
  }
  return out;
}

/** 沿折线切虚线 */
function dashes(pts: V2[], dash = 4, gap = 6, phase = 0): V2[][] {
  const L = polyLen(pts);
  const out: V2[][] = [];
  let s = phase % (dash + gap);
  while (s < L) {
    const e = Math.min(L, s + dash);
    if (e - s > 0.4) {
      const seg: V2[] = [];
      let acc = 0;
      for (let i = 1; i < pts.length; i++) {
        const d = dist(pts[i - 1], pts[i]);
        const e0 = acc;
        const e1 = acc + d;
        if (e1 >= s && e0 <= e) {
          const t0 = Math.max(0, (s - e0) / d);
          const t1 = Math.min(1, (e - e0) / d);
          if (!seg.length) seg.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t0, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t0]);
          seg.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t1, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t1]);
        }
        acc = e1;
      }
      if (seg.length >= 2) out.push(seg);
    }
    s += dash + gap;
  }
  return out;
}

/**
 * 一条 seg 的纵向标线。
 *
 * 车道线用「固定横向偏移 + 随断面夹取」：正在长出来的那条新车道，偏移量
 * 超过当前半宽就被夹到缘石内侧，于是它从缘石上自然滑出 —— 这就是渐变线。
 */
export function segMarkings(_topo: Topo, seg: Seg, secs: Sec3[], yellow?: V2[][], cutAt?: number): V2[][] {
  const out: V2[][] = [];
  /** 中心双黄线的落点：给了 yellow 就单独收，2D 预览按黄色画 */
  const yel: V2[][] = yellow ?? out;
  if (secs.length < 2) return out;
  // 人行/非机动车类不画机动车标线（v3 的 walk 层已经把它们铺成铺装了）
  if (/^(footway|pedestrian|path|cycleway|steps|track|bridleway)$/.test(seg.cls)) return out;
  if (seg.w < 3.0) return out;
  const base = secOfSeg(seg);
  const pr = profiles3(_topo).get(seg.id);
  /**
   * 渐变段（车道增减的 taper）用**白色实线**，出了渐变段再转虚线。
   *
   * 之前整条车道线一律 4 实 6 空，新车道从缘石滑出来的那 12~55m 也是虚线，
   * 读起来像"车道线断了"，而国标是渐变段实线引导、之后才虚。
   * `Prof.taLane / tbLane` 早就标出了哪一端在做车道过渡，这里直接用里程判。
   */
  const inTaper = (s: number): boolean => {
    /*
     * 渐变段实线长度：**0 = 全程虚线**。
     * 之前按 `pr.ta`（20~55m）画实线，进口带体整段都成了实线，路口连接处
     * 看着"没有虚线"；改成夹 12m 仍然嫌长，这里直接关掉，统一虚线。
     */
    if (!pr || TAPER_SOLID <= 0) return false;
    if (pr.ta > 0.5 && s < Math.min(pr.ta, TAPER_SOLID) + 0.4) return true;
    if (pr.tb > 0.5 && s > pr.len - Math.min(pr.tb, TAPER_SOLID) - 0.4) return true;
    return false;
  };

  /**
   * @param vOf 每断面的横向偏移（米）。边线要随断面半宽走（`h − 0.3`），
   *            车道线是固定偏移（`±k·laneW`，靠夹取从缘石上滑出来）。
   */
  const line = (vOf: (s: Sec3) => number, w: number, dash: boolean, dst: V2[][] = out): void => {
    const pts: V2[] = [];
    const live: boolean[] = [];
    const solid: boolean[] = [];
    const ss: number[] = [];
    // 存活判据：车道线要在新车道"长出来"（h 变宽）之前藏着，门槛 0.35；
    // 边线按 (h−0.3) 摆位，不能再减 0.35 —— 那会让 `h−0.3 < h−0.35` 恒假，整条边线消失。
    const gate = dash ? 0.35 : 0.06;
    for (const s of secs) {
      const n = left(s.dir);
      const v = vOf(s);
      const h = v > 0 ? s.hL : s.hR;
      // 夹到和边线**同一条线**（h−0.3）：渐变段的新车道线从边线上长出来，
      // 差 0.1m 会并列成"两条平行白线"，看着像双实线。
      const vv = Math.max(-(s.hR - 0.3), Math.min(s.hL - 0.3, v));
      pts.push([s.p[0] + n[0] * vv, s.p[1] + n[1] * vv]);
      live.push(Math.abs(v) < h - gate);
      solid.push(inTaper(s.s));
      ss.push(s.s);
    }
    // 按「是否真的存在」「是否在渐变段」切段，并把首尾各多带一个点（贴到缘石上）
    let i = 0;
    while (i < pts.length) {
      if (!live[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < pts.length && live[j + 1] && solid[j + 1] === solid[i]) j++;
      const a = Math.max(0, i - 1);
      const b = Math.min(pts.length - 1, j + 1);
      const run = pts.slice(a, b + 1);
      if (run.length >= 2) {
        if (dash && !solid[i]) {
          // 相位按**里程**取，同一条路的几条车道线短划才会对齐成一排；
          // 都用 phase=0 会各从自己被路口切断的位置重新起算，看着像乱划的短杠。
          // `cutAt` 给了就把相位挪一下，让**一段短划正好在 cutAt 处收尾** ——
          // 环岛进口按环外缘切的时候，切点常落在空档里，环边就会空出 4~6m。
          const ph =
            cutAt === undefined ? ss[a] : ((((cutAt - ss[a] - 4) % 10) + 10) % 10);
          for (const d of dashes(run, 4, 6, ph)) {
            const p = band(d, w);
            if (p.length >= 3) dst.push(p);
          }
        } else {
          const p = band(run, w);
          if (p.length >= 3) dst.push(p);
        }
      }
      i = j + 1;
    }
    void base;
  };

  // 边线（离缘石 0.3m，与 laneEdges 的 inset 同一口径）：必须按**逐断面**半宽走，
  // 用起点宽度会把边线钉在渐变前的宽度上，拓宽那段就跑到路面里去了
  //
  // 双幅贴合（fit3.narrowTwins 打过标记）：两条幅中间那条缝只允许**一条**边线，
  // 否则两条白线并排差 0.3~0.5m，看着像没有意义双实线。id 小的负责画，
  // 对向分离的（两条 way 方向相反）那条画黄色，同向的仍是白实线。
  const tag = seg as unknown as { r3bd?: number; r3skip?: number; r3y?: number };
  const bdMask = tag.r3bd ?? 0;
  const skMask = tag.r3skip ?? 0;
  const ylMask = tag.r3y ?? 0;
  const dstOf = (b: number): V2[][] => ((ylMask & b) !== 0 ? yel : out);
  /**
   * 单行幅的**左侧**边线是黄实线（GB 5768.3：右侧通行时，单向车行道左侧紧邻
   * 对向车道／中央分隔带）。
   *
   * 之前左右一律白实线，加上单行 4 车道在 v=0 有一条**同向车道分界虚线**，
   * 整条 14.6m 的带子读起来就是"一条双向路，中间画了条虚线"——用户问的
   * "道路中间为什么有虚线"就是这个。东进大道 167 条 way 全是 `oneway`（实测
   * `trunk|w14.6|l4|o1` 43 条、`w11.1|l3|o1` 115 条），两侧各一条带、中间是
   * 27.8m 宽的中央分隔带，所以每条带内部本来就没有中心线。
   *
   * 只给 motorway/trunk/primary/secondary 且 w ≥ 9 的单行幅上黄：这类才是
   * "分离式干道的一幅"；老城单行支路两侧都是人行道，边线仍是白实线，否则
   * 满图都是黄边线。
   */
  const leftDst = seg.oneway && seg.len >= 40 && /^(motorway|trunk|primary|secondary)$/.test(seg.cls) && seg.w >= 9 ? yel : dstOf(1);
  if ((skMask & 1) === 0) line((s) => s.hL - 0.3, W_EDGE, false, leftDst);
  if ((skMask & 2) === 0) line((s) => -(s.hR - 0.3), W_EDGE, false, dstOf(2));
  void bdMask;
  // 中心双黄
  if (!seg.oneway && base.nIn > 0 && base.nOut > 0) {
    line(() => 0.15, W_CENTER, false, yel);
    line(() => -0.15, W_CENTER, false, yel);
  }
  // 车道线（单向路的 0 位就是真分道线；双向的 0 位已被中心双黄占掉才跳过）
  for (const v of laneEdges(base)) {
    if (!seg.oneway && Math.abs(v) < 0.2) continue;
    line(() => v, W_LANE, true);
  }
  return out;
}

/**
 * 进车口：斑马线 + 停止线。
 *
 * 斑马线画在**路口面**上（弦内侧），停止线画在带子上（弦外侧）—— 与国内
 * 路口一致；弦就是这两者的分界，几何上正好一边一半。
 */
export function mouthMarkings(
  topo: Topo,
  m: Mouth3,
  opts: { cross?: boolean; d?: number } = {},
): V2[][] {
  const out: V2[][] = [];
  const leg = m.leg;
  if (!/^(trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway|primary_link|secondary_link|tertiary_link)$/.test(leg.cls)) return out;
  const w = m.half.L + m.half.R;
  if (w < 4) return out;
  /** 落位用的中线：双幅对齐时由外部给一个统一桩号（见 scene3 的成组对齐） */
  const dBase = opts.d ?? m.d;

  const inb0 = leg.oneway ? (leg.away ? 0 : -m.half.R) : 0;
  const inb1 = leg.oneway ? (leg.away ? 0 : m.half.L) : m.half.L;

  if (opts.cross !== false) {
    /*
     * 斑马线落在**弦外侧**（带体上），不铺进路口面。
     *
     * 之前是 `s1 = d − 0.7`，整条斑马线扎在路口面里，离路口中心只有 0.7m 的余量，
     * 看着"贴到路口中央"了。现实里过街带紧贴路口外缘、在缘石圆弧之外：
     * 弦就是这一侧的路口边界，从 `d + 0.35` 往外铺 depth，正好压在带体的
     * 第一条断面上，宽度也改用它自己的断面（比在面里外推更准）。
     */
    const depth = Math.max(3, Math.min(5.2, w * 0.72));
    const s0 = dBase + 0.35;
    const s1 = s0 + depth;
    const count = Math.max(3, Math.floor((w - 0.5) / (CROSS_BAR + CROSS_GAP)));
    const span = (count - 1) * (CROSS_BAR + CROSS_GAP);
    /*
     * 横向基准是**真实路面** [-R, +L]，不是 ±w/2。
     * v3 的断面左右不等宽（3 车道 = 2+1 → L=2w/3、R=w/3），按 ±w/2 居中
     * 会让整条斑马线朝驶出侧偏 (L−R)/2，白条一侧压缘石、另一侧留空。
     */
    const v0 = -m.half.R + (w - span - CROSS_BAR) / 2;
    for (let k = 0; k < count; k++) {
      const v = v0 + k * (CROSS_BAR + CROSS_GAP);
      const q = block(topo, leg, s0, s1, v, v + CROSS_BAR, 1.2);
      if (q.length >= 3) out.push(q);
    }
  }

  /*
   * 停止线只画在**驶入**的进口上：
   *   - 单向幅且方向是"从路口往外"（`leg.away`）的，是出口，没有等待的车；
   *   - 双向幅两侧都有来车，照画。
   * 之前每条腿无条件画，斜交口上邻腿的停止线会横穿本腿斑马线（用户看到的
   * "停止线压着斑马线"）。
   *
   * 位置：紧贴斑马线**外侧**（`s1 + 0.8`）。之前是 `d+0.9` 而斑马线在 `d−0.7`，
   * 间距 1.6m 且斑马线在面里；现在两者都在带体上，间距 0.8m（国标 0.5~1m）。
   */
  const incoming = !leg.oneway || !leg.away;
  if (incoming && inb1 - inb0 > 1.2) {
    const depth = Math.max(3, Math.min(5.2, w * 0.72));
    const s = dBase + 0.35 + (opts.cross === false ? 0 : depth) + 0.8;
    const q = block(topo, leg, s, s + W_STOP * 2, inb0 + 0.15, inb1 - 0.15, 1.0);
    if (q.length >= 3) out.push(q);
  }
  return out;
}

/**
 * 环岛进口「弦 → 环外缘」那一段的分道虚线。
 *
 * 段标线只画到带体末端（弦），弦到环外缘之间是 collar 喇叭口，而
 * `cutDisc(ro−0.15)` 又把落在这段里的段标线整段删掉 —— 于是每条进口都空
 * 5~8m，看着"连接道路没有虚线"。这里按弦的横向分位补上。
 *
 * 注意**不能用 `m.leg` 的 s/v 坐标**：环岛进口的 leg 是环道弧线本身，
 * 用它的坐标系画出来是一排切向短杠，横在环道中间。这里只用弦的两个端点
 * `PL/PR`（弦长就是臂的宽度）和"由环心指向弦"的径向来定帧。
 */
export function mouthLaneDashes(m: Mouth3, c: V2, ro: number): V2[][] {
  const out: V2[][] = [];
  const dx = m.pc[0] - c[0];
  const dz = m.pc[1] - c[1];
  const rc = Math.hypot(dx, dz);
  if (!(rc > 0.1)) return out;
  /** 弦到环外缘的距离；弦落在环外（正常进口），这段就是 collar 喇叭口 */
  const L = rc - ro;
  const w = Math.hypot(m.PL[0] - m.PR[0], m.PL[1] - m.PR[1]);
  if (w < 6.5 || !(L > 0.5)) return out;
  const ux = -dx / rc; // 由弦指向环心（向内）：虚线的走向
  const uz = -dz / rc;
  const nx = -uz; // 切向：横向分位
  const nz = ux;
  const n = Math.max(1, Math.min(5, Math.round((w - 0.6) / 3.5)));
  if (n < 2) return out;
  const lw = (w - 0.6) / n;
  for (let i = 1; i < n; i++) {
    const off = -w / 2 + 0.3 + i * lw;
    if (Math.abs(off) < 0.25) continue; // 中心线位置留给臂自己
    const bx = m.pc[0] + nx * off;
    const bz = m.pc[1] + nz * off;
    for (let s = 0.4; s < L - 0.2; s += 6) {
      const e = Math.min(L, s + 3);
      if (e - s < 0.6) continue;
      const q = band(
        [
          [bx + ux * s, bz + uz * s],
          [bx + ux * e, bz + uz * e],
        ],
        0.075,
      );
      if (q.length >= 3) out.push(q);
    }
  }
  return out;
}

/**
 * 环岛进口/出口外侧那 5~7m 的「连接段」分道虚线。
 *
 * 臂的带体在弦（在环外缘之外几米）就结束了，弦到环外缘之间是 collar 喇叭口，
 * 属于路口面：`segMarkings` 够不到，环岛进口的 mouth 又被 `onRing/buried`
 * 全部过滤掉 —— 所以每条进出口外侧都是一段 5~7m 的空白沥青，
 * 看着就是"连接道路那里不是虚线"。这里直接按 `rb.entries` 的角度/宽度补上。
 */
export function ringEntryDashes(rb: { center: V2; radius: number; ringWidth: number; entries?: { angle: number; w?: number }[] }): V2[][] {
  const out: V2[][] = [];
  const w = Math.max(3.2, rb.ringWidth);
  const ro = rb.radius + w / 2;
  const L = 7; // collar 长度（环外缘往外）
  const DASH = 2.5;
  const PER = 5;
  for (const e of rb.entries ?? []) {
    const ww = e.w ?? w;
    if (ww < 6.5) continue;
    const n = Math.max(1, Math.min(5, Math.round((ww - 0.6) / 3.5)));
    if (n < 2) continue;
    const lw = (ww - 0.6) / n;
    const ux = Math.cos(e.angle);
    const uz = Math.sin(e.angle);
    const nx = -uz;
    const nz = ux;
    for (let i = 1; i < n; i++) {
      const off = -ww / 2 + 0.3 + i * lw;
      if (Math.abs(off) < 0.25) continue;
      const bx = rb.center[0] + ux * ro + nx * off;
      const bz = rb.center[1] + uz * ro + nz * off;
      for (let s = 0.3; s < L - 0.2; s += PER) {
        const e1 = Math.min(L, s + DASH);
        if (e1 - s < 0.6) continue;
        const q = band(
          [
            [bx + ux * s, bz + uz * s],
            [bx + ux * e1, bz + uz * e1],
          ],
          0.075,
        );
        if (q.length >= 3) out.push(q);
      }
    }
  }
  return out;
}

/**
 * 臂末端 → 环外缘：collar 喇叭口里那 3~7m 的分道虚线。
 *
 * 臂的带体在弦上结束（`secs` 最后一个断面），弦到环外缘 `ro` 之间是路口面，
 * `segMarkings` 够不到、`cutDisc(ro−0.15)` 又把落在那里的线删了。
 * 这里从端点断面出发，沿**臂的走向**朝环心补 1~2 段短划，横向按臂的车道分位。
 * 起点半径必须 > ro + 0.5（说明端点确实停在环外），否则不画。
 */
export function collarDashes(sec: Sec3, inward: V2, c: V2, ro: number): V2[][] {
  const out: V2[][] = [];
  const rc = Math.hypot(sec.p[0] - c[0], sec.p[1] - c[1]);
  const L = rc - ro;
  const w = sec.hL + sec.hR;
  if (!(L > 0.5) || L > 16 || w < 6.5) return out;
  const n = Math.max(1, Math.min(5, Math.round((w - 0.6) / 3.5)));
  if (n < 2) return out;
  const lw = (w - 0.6) / n;
  const il = Math.hypot(inward[0], inward[1]) || 1;
  const ux = inward[0] / il;
  const uz = inward[1] / il;
  const nx = -uz;
  const nz = ux;
  for (let i = 1; i < n; i++) {
    const off = -w / 2 + 0.3 + i * lw;
    if (Math.abs(off) < 0.25) continue; // 中心线位置留给臂自己
    const bx = sec.p[0] + nx * off;
    const bz = sec.p[1] + nz * off;
    for (let s = 0.3; s < L - 0.2; s += 5) {
      const e = Math.min(L, s + 2.5);
      if (e - s < 0.6) continue;
      const q = band(
        [
          [bx + ux * s, bz + uz * s],
          [bx + ux * e, bz + uz * e],
        ],
        0.075,
      );
      if (q.length >= 3) out.push(q);
    }
  }
  return out;
}

/** 在指定点沿 `outward` 方向补一段短划（进口臂的「最后一格」） */
export function flushStubAt(p: V2, outward: V2, w: number, len = 3.5): V2[][] {
  const out: V2[][] = [];
  if (w < 6.5) return out;
  const n = Math.max(1, Math.min(5, Math.round((w - 0.6) / 3.5)));
  if (n < 2) return out;
  const lw = (w - 0.6) / n;
  const il = Math.hypot(outward[0], outward[1]) || 1;
  const ux = outward[0] / il;
  const uz = outward[1] / il;
  const nx = -uz;
  const nz = ux;
  for (let i = 1; i < n; i++) {
    const off = -w / 2 + 0.3 + i * lw;
    if (Math.abs(off) < 0.25) continue; // 中心线位置留给臂自己
    const bx = p[0] + nx * off;
    const bz = p[1] + nz * off;
    const q = band(
      [
        [bx - ux * 0.8, bz - uz * 0.8],
        [bx + ux * len, bz + uz * len],
      ],
      0.075,
    );
    if (q.length >= 3) out.push(q);
  }
  return out;
}

/**
 * 在环外缘的切点处补一段短划（进口臂的「最后一格」）。
 * 与臂同宽同车道分位，重叠在已有短划上也看不出来。
 */
export function flushStub(sec: Sec3, outward: V2, len = 3.5): V2[][] {
  const out: V2[][] = [];
  const w = sec.hL + sec.hR;
  if (w < 6.5) return out;
  const n = Math.max(1, Math.min(5, Math.round((w - 0.6) / 3.5)));
  if (n < 2) return out;
  const lw = (w - 0.6) / n;
  const il = Math.hypot(outward[0], outward[1]) || 1;
  const ux = outward[0] / il;
  const uz = outward[1] / il;
  const nx = -uz;
  const nz = ux;
  for (let i = 1; i < n; i++) {
    const off = -w / 2 + 0.3 + i * lw;
    if (Math.abs(off) < 0.25) continue; // 中心线位置留给臂自己
    const bx = sec.p[0] + nx * off;
    const bz = sec.p[1] + nz * off;
    const q = band(
      [
        [bx - ux * 0.6, bz - uz * 0.6],
        [bx + ux * len, bz + uz * len],
      ],
      0.075,
    );
    if (q.length >= 3) out.push(q);
  }
  return out;
}

/** 环岛进口的让行虚线（两排短划） */
export function giveWayMarkings(topo: Topo, m: Mouth3): V2[][] {
  const out: V2[][] = [];
  const leg = m.leg;
  const w = m.half.L + m.half.R;
  if (w < 3.5) return out;
  const n = Math.max(2, Math.floor(w / 1.4));
  const v0 = -m.half.R + 0.3;
  const span = w - 0.6;
  // 让行线要贴在进口外缘（口的位置），不能从节点 s=0.9 起算 ——
  // 环岛的节点就在环心里，从那儿画会撒一圈白杠在环道上
  const s0 = m.d + 0.25;
  for (let row = 0; row < 2; row++) {
    const s = s0 + row * 0.9;
    for (let k = 0; k <= n; k++) {
      const v = v0 + (span * k) / n;
      const q = block(topo, leg, s, s + 0.85, v - 0.16, v + 0.16, 0.8);
      if (q.length >= 3) out.push(q);
    }
  }
  return out;
}

/** 环岛外缘：整圈实线 + 按 `cuts`（真实进出口的世界极角）把跨度内改成虚线 */
export function ringOuterEdge(
  rb: { center: [number, number]; radius: number; ringWidth: number },
  cuts: { a: number; h: number }[],
): V2[][] {
  const out: V2[][] = [];
  const [cx, cz] = rb.center;
  const w = Math.max(3.2, rb.ringWidth);
  const rr = rb.radius + w / 2 - 0.3;
  const arc = (from: number, to: number, dashed: boolean): void => {
    const len = Math.abs(to - from) * rr;
    const N = Math.max(2, Math.ceil(len / 1.0));
    const pts: V2[] = [];
    for (let i = 0; i <= N; i++) {
      const t = from + ((to - from) * i) / N;
      pts.push([cx + Math.cos(t) * rr, cz + Math.sin(t) * rr]);
    }
    if (!dashed) {
      const q = band(pts, W_EDGE);
      if (q.length >= 3) out.push(q);
      return;
    }
    /*
     * 短划按**跨度均分**，两端正好压在断口的边界上。
     *
     * 之前是 `dashes(pts, 2, 2, 0)`：相位从 0 起算，16.3m 的跨度铺到
     * 16m 处只剩 0.3m，被丢掉 —— 画面上就是"虚线段比进口窄一截，
     * 两端各空 2~4m 再突然接实线"。按跨度算 n 段、步长和短划长都等分，
     * 第一个短划的起点 = 臂的一侧边线，最后一个的终点 = 另一侧边线。
     */
    const n = Math.max(1, Math.round(len / 4));
    const step = (to - from) / n; // 弧度，不是米
    for (let k = 0; k < n; k++) {
      const s = from + step * k;
      const e = from + step * (k + 0.55);
      const seg: V2[] = [];
      const m = Math.max(2, Math.ceil((Math.abs(e - s) * rr) / 1.0));
      for (let i = 0; i <= m; i++) {
        const t = s + ((e - s) * i) / m;
        seg.push([cx + Math.cos(t) * rr, cz + Math.sin(t) * rr]);
      }
      const q = band(seg, W_EDGE);
      if (q.length >= 3) out.push(q);
    }
  };
  const TWO = Math.PI * 2;
  if (!cuts.length) {
    arc(0, TWO, false);
    return out;
  }
  const inCut = (t: number): boolean => {
    for (const c of cuts) {
      let d = Math.abs(t - c.a) % TWO;
      if (d > Math.PI) d = TWO - d;
      if (d <= c.h) return true;
    }
    return false;
  };
  const M = 1440;
  let i0 = 0;
  while (i0 < M) {
    const st = inCut((i0 / M) * TWO);
    let i1 = i0;
    while (i1 + 1 < M && inCut(((i1 + 1) / M) * TWO) === st) i1++;
    arc((i0 / M) * TWO, ((i1 + 1) / M) * TWO, st);
    i0 = i1 + 1;
  }
  return out;
}

/** 环道内外边线（+ 车道分道虚线） */
export function ringMarkings(rb: {
  center: [number, number];
  radius: number;
  ringWidth: number;
  entries?: { angle: number; w?: number }[];
}): V2[][] {
  const out: V2[][] = [];
  const [cx, cz] = rb.center;
  const w = Math.max(3.2, rb.ringWidth);
  /**
   * 环道标线与带体同一口径：缘石内留 0.3m 余宽，车道宽 (w − 0.6)/n。
   * 14.6m / 4 车道 → 每条 3.5m（不是 3.65），分道线落在 ±3.5、0。
   */
  const inset = 0.3;
  const circles: [number, number][] = [
    [rb.radius - w / 2 + inset, W_EDGE],
  ];
  for (const [r, half] of circles) {
    const N = Math.max(60, Math.ceil((Math.PI * 2 * r) / 1.2));
    const a: V2[] = [];
    const b: V2[] = [];
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * Math.PI * 2;
      a.push([cx + Math.cos(t) * (r - half), cz + Math.sin(t) * (r - half)]);
      b.push([cx + Math.cos(t) * (r + half), cz + Math.sin(t) * (r + half)]);
    }
    out.push([...a, ...b.reverse()]);
  }

  /*
   * 环**外**边线不在这里画 —— 它要按真实进出口的极角断开/改虚线，
   * 而那些极角来自各条臂与 r=ro 的交点（scene3 在段循环里算），
   * 见 `ringOuterEdge()`。`rb.entries.angle` 不是世界极角（实测偏 40°+），
   * 用它切会出现"虚线位置和道路对不上"。
   */

  /**
   * 环道内的车道分道线：**虚线**，且在每个进出口处断开。
   *
   * 之前分道线是整圈实线（直接闭合成一条圆环带），等于禁止环内换道；
   * 现实环岛是「进环选道、环内可换、出口前再并」，分道线一律白虚线
   * （4m 实 6m 空，和路段同一套档位），到每个进口/出口的喇叭口前后断开
   * 一个口宽的角度（halfW/radius ≈ 0.28rad），不然线会横着穿过导流区。
   */
  const lanes = Math.max(1, Math.min(5, Math.round((w - inset * 2) / 3.5)));
  const laneW = (w - inset * 2) / lanes;
  const ents = (rb.entries ?? []).map((e) => e.angle);
  /*
   * 断口按**同一个角度栅格**切，三条分道线才会在径向上对齐。
   *
   * 之前 `angGap = (w/2 + 1.5)/radius` 是个常数，而断口判定用的是各圈自己的
   * 中点角，短划相位也从 0 各自起算 —— 于是同一进口处，内圈的断口落在 15°、
   * 外圈落在 15.4°，加上相位错开，三条线的断口参差不齐。
   *
   * 现在：① 断口角按**进口自己的宽度**和**环外缘半径**算（与圈半径无关，
   * 所以三个圈落在同一个角度边界上，正好对齐进口两条边）；② 短划本身也按
   * 共享角度栅格生成（period = 一个周期 / 中线半径），三个圈的短划在同一
   * 角度上起止，视觉上是一束放射状虚线。
   */
  const r0 = Math.max(4, rb.radius);
  const roRing = r0 + w / 2;
  const DASH_L = 6;
  const GAP_L = 4; // 环内：6 实 4 空（3m 的短划在 r=33.5 上只有 19px，读起来像"点"而不是虚线圈）
  const per0 = (DASH_L + GAP_L) / r0;
  const duty = DASH_L / (DASH_L + GAP_L);
  /*
   * 进口处断口的收窄系数：0 = 铺满整圈（虚线一直绕到进口嘴上，用户口径）。
   * 要恢复"进口断口"把它调回 1，halfAngle 就是 (entry.w/2)/ro。
   */
  const RING_GAP = 0;
  const gaps = (rb.entries ?? []).map(
    (e) => RING_GAP * Math.min(0.2, (((e as { w?: number }).w ?? w) / 2) / roRing + 0.015),
  );
  const TWO_PI = Math.PI * 2;
  // 取整后重算周期，保证 N × per 正好 = 2π，首尾接缝不会多画/少画一段
  const N = Math.max(8, Math.round(TWO_PI / per0));
  const per = TWO_PI / N;
  /** 从区间 [s0,s1] 里减掉 [c−h, c+h] */
  const subRange = (s0: number, s1: number, c: number, h: number): [number, number][] => {
    // h=0 时不能"切一刀再拼回去"：会把一段短划拆成两个相邻四边形，
    // 两道端边在弧上留一条 0.1~0.2m 的缝（环外缘 9 点方向那条 hairline 就是它）
    if (h <= 1e-9) return [[s0, s1]];
    if (s1 <= c - h || s0 >= c + h) return [[s0, s1]];
    const out2: [number, number][] = [];
    if (s0 < c - h) out2.push([s0, c - h]);
    if (s1 > c + h) out2.push([c + h, s1]);
    return out2;
  };
  for (let i = 1; i < lanes; i++) {
    const r = rb.radius - w / 2 + inset + i * laneW;
    if (r < 2.5) continue;
    for (let k = 0; k < N; k++) {
      const a0 = k * per;
      const a1 = a0 + per * duty;
      /*
       * 断口要**裁**，不能整格丢。
       * 原来按格中心是否落在断口内整格（17.1°=6m）丢弃，于是一个 22° 的断口
       * 最坏吃掉 39°≈23m 的空白，随相位忽大忽小 —— 看着就是"间隔特别大"。
       * 这里把每格减去断口区间，空白严格等于进口宽度（22.2°≈13m）。
       */
      let ranges: [number, number][] = [[a0, a1]];
      for (let j = 0; j < ents.length; j++) {
        const h = gaps[j] ?? 0.2;
        const e = ents[j];
        const next: [number, number][] = [];
        for (const rg of ranges) {
          // 角度取模：断口在 [0,2π) 上可能要按 e、e−2π、e+2π 三次相减
          let keep: [number, number][] = [rg];
          for (const c of [e - TWO_PI, e, e + TWO_PI]) {
            const step: [number, number][] = [];
            for (const q of keep) step.push(...subRange(q[0], q[1], c, h));
            keep = step;
          }
          next.push(...keep);
        }
        ranges = next;
        if (!ranges.length) break;
      }
      for (const [s0, s1] of ranges) {
        if ((s1 - s0) * r < 0.5) continue; // 切剩的碎点不画
        const steps = Math.max(2, Math.ceil(((s1 - s0) * r) / 0.8));
        const pts: V2[] = [];
        for (let q = 0; q <= steps; q++) {
          const t = s0 + ((s1 - s0) * q) / steps;
          pts.push([cx + Math.cos(t) * r, cz + Math.sin(t) * r]);
        }
        const bd = band(pts, W_LANE);
        if (bd.length >= 3) out.push(bd);
      }
    }
  }
  return out;
}

/** 匝道 / 汇入腿的外缘渐变线（加速车道） */
export function mergeLine(topo: Topo, m: Mouth3, others: Mouth3[]): V2[][] {
  const out: V2[][] = [];
  const leg = m.leg;
  if (!/_link$/.test(leg.cls)) return out;
  let best: Mouth3 | null = null;
  let bestAng = Math.PI;
  for (const o of others) {
    if (o === m || /_link$/.test(o.leg.cls)) continue;
    const a = Math.abs(Math.atan2(leg.dir[0] * o.leg.dir[1] - leg.dir[1] * o.leg.dir[0], leg.dir[0] * o.leg.dir[0] + leg.dir[1] * o.leg.dir[1]));
    if (a < bestAng) {
      bestAng = a;
      best = o;
    }
  }
  if (!best || bestAng > 0.6) return out;
  const sideA = Math.sign(dotHelp(sub(best.PL, m.PL), left(leg.dir))) || 1;
  const p0 = add(m.PL, mul(left(leg.dir), -sideA * m.half.L));
  const distB = Math.min(60, Math.max(28, best.half.L * 4.2));
  const p3 = ptAt(topo, best.leg, best.d + distB, best.half.L - 0.3);
  const k = Math.min(24, dist(p0, p3) * 0.45);
  const pts: V2[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const mt = 1 - t;
    pts.push([
      p0[0] * mt ** 3 + (p0[0] - leg.dir[0] * k) * 3 * mt * mt * t + (p3[0] - best.leg.dir[0] * k) * 3 * mt * t * t + p3[0] * t ** 3,
      p0[1] * mt ** 3 + (p0[1] - leg.dir[1] * k) * 3 * mt * mt * t + (p3[1] - best.leg.dir[1] * k) * 3 * mt * t * t + p3[1] * t ** 3,
    ]);
  }
  const b = band(pts, 0.09);
  if (b.length >= 3) out.push(b);
  return out;
}

const dotHelp = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];



