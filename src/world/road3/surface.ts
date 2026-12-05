/**
 * road2 · 路面曲面（断面法）
 *
 * ── 为什么换掉"各画一块再对缝" ────────────────────────────────
 * 旧做法：ribbon 截到 trim、路口另行生成一块面，两者靠"算法一致"来对齐。
 * 只要两侧的边界计算有一丁点不同（曲线引起的切向差、采样相位差），结果就是
 * 一条缝或者一小片重叠；重叠在共面时会 z-fighting，缝会露出地形。
 *
 * 新做法：**路面由断面定义，不由块拼接。**
 *   1. 每条腿在自己 trim 处有一条横断面弦 mouth = (L, R)，L/R 是路缘点。
 *   2. ribbon 的起点就是这条弦，终点是另一端节点的弦。
 *   3. 路口面是一个**环**：按方位角升序走一圈，每经过一条腿就跨过它的弦，
 *      相邻两条腿之间用"切于两侧路缘的曲线"绕过去。
 *   弦上的两个端点由同一个函数 mouthOf() 产出，ribbon 与路口面拿到的是**同一个
 *   数值**，所以接缝处顶点完全重合 —— 不重叠、不开裂，与采样密度无关。
 *
 * ── 转角为什么是圆的 ─────────────────────────────────────────
 * 相邻两腿之间的转角用三次贝塞尔：起点沿本腿路缘向外、终点沿下一腿路缘向内，
 * 两端切向严格贴合路缘线，中间自然外鼓 —— 这就是路缘回转半径（curb return）。
 * 控制柄长度按夹角连续缩放：
 *   夹角 ≈180°（丁字口的"背面"）→ 柄长 0，退化成直线（本来就没有转角）
 *   夹角 ≈90°（十字）→ 满柄，圆角最大
 *   夹角 <30°（分叉尖角）→ 柄长收缩，避免尖刺
 * 因此不会出现方形角，也不会出现采样锯齿 —— 曲线是解析生成的，按 0.35m 离散。
 *
 * ── 车道数过渡 ───────────────────────────────────────────────
 * 宽度不再是"每条 way 一个常数"，而是沿里程的函数 widthAt(seg, s)：
 * 在 deg=2 的贯通节点处，宽的一侧用 taper 段（3·Δw+8 米，10~45m）过渡到窄的
 * 一侧，过渡段内两侧路缘同时外扩/内收。这样 2 车道接 3 车道是一条平滑的喇叭口，
 * 而不是一个台阶；而且标线与路面共用同一个 widthAt，所以标线不会跑出路面。
 */
import type { Leg, Nd, Seg, Topo } from './topo';
import { legPolyline } from './topo';
import {
  add,
  arcPts,
  ccw,
  convexHull,
  crs,
  dist,
  dot,
  isSimple,
  polyArea,
  left,
  len,
  mul,
  norm,
  offsetSide,
  polyLen,
  sub,
  trimPolyline,
  wrapPi,
} from './geom';
import type { V2 } from './geom';

/** 平滑插值（0→1，两端一阶导为 0） */
const smooth = (t: number): number => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

export interface WidthProfile {
  /** 名义宽度（world.json 的 way 宽度） */
  w: number;
  /** 两端在节点处应收敛到的宽度（贯通节点取两腿较小值，其余取自身） */
  wa: number;
  wb: number;
  /** 两端的过渡段长度（0 = 不过渡） */
  ta: number;
  tb: number;
  /** 段长 */
  len: number;
}

const profiles = new WeakMap<Topo, Map<number, WidthProfile>>();

/** 每条 seg 的宽度剖面。只算一次，缓存挂在 topo 上。 */
export function profilesOf(topo: Topo): Map<number, WidthProfile> {
  const hit = profiles.get(topo);
  if (hit) return hit;

  const out = new Map<number, WidthProfile>();
  // 先按 (seg,end) 建腿索引，避免每次线性查找
  const at = new Map<string, Leg>();
  for (const l of topo.legs) at.set(`${l.seg}:${l.end}`, l);

  for (const seg of topo.segs) {
    const la = at.get(`${seg.id}:0`);
    const lb = at.get(`${seg.id}:1`);
    const w = Math.max(2, seg.w);
    let wa = w;
    let wb = w;

    // 只在中段贯通（两端节点都是 deg=2）时收敛宽度：
    // 真路口由路口面吸收宽度差，不需要在这里拉喇叭口。
    const narrowAt = (leg: Leg | undefined): number | null => {
      if (!leg) return null;
      const nd = topo.nodes[leg.node];
      if (nd.role === 'junction' || nd.deg !== 2) return null;
      for (const li of nd.legs) {
        const o = topo.legs[li];
        if (o.seg === seg.id) continue;
        // 必须近似共线，否则这是弯道而不是车道过渡
        const ang = Math.abs(Math.atan2(
          leg.dir[0] * o.dir[1] - leg.dir[1] * o.dir[0],
          leg.dir[0] * o.dir[0] + leg.dir[1] * o.dir[1]
        ));
        if (Math.abs(ang - Math.PI) > 0.5) return null;
        return o.w;
      }
      return null;
    };

    const na = narrowAt(la);
    const nb = narrowAt(lb);
    // 两端都收敛时取更窄的那个，避免一头宽一头窄的来回捏
    const target = Math.min(na ?? w, nb ?? w);
    if (na !== null) wa = Math.min(w, Math.max(target, Math.min(w, na)));
    if (nb !== null) wb = Math.min(w, Math.max(target, Math.min(w, nb)));
    if (na !== null && nb !== null) {
      wa = target;
      wb = target;
    }

    const taper = (dw: number) => (dw < 0.45 ? 0 : Math.min(45, Math.max(10, 3 * dw + 8)));
    const ta = taper(w - wa);
    const tb = taper(w - wb);
    const len = Math.max(0.5, seg.len);

    // 过渡段不能超过半段长，否则两端叠加会出现"腰"
    const lim = len * 0.45;
    out.set(seg.id, { w, wa, wb, ta: Math.min(ta, lim), tb: Math.min(tb, lim), len });
  }
  profiles.set(topo, out);
  return out;
}

/** seg 在里程 s（从 a 端起算）处的全宽 */
export function widthAt(p: WidthProfile, s: number): number {
  const { w, wa, wb, ta, tb, len } = p;
  let out = w;
  if (ta > 0 && s < ta) out = wa + (w - wa) * smooth(s / ta);
  if (tb > 0) {
    const r = len - s;
    if (r < tb) {
      const v = wb + (w - wb) * smooth(r / tb);
      out = Math.min(out, v);
    }
  }
  return out;
}

/** 一条腿在节点处的横断面：弦的两个端点（世界坐标） */
export interface Mouth {
  leg: Leg;
  node: Nd;
  trim: number;
  /** 该处的全宽 */
  w: number;
  /** 左端点（沿 left(dir) 正侧） */
  L: V2;
  /** 右端点 */
  R: V2;
  /** 向外单位向量 */
  dir: V2;
}

/**
 * 生成一条腿的断面弦。
 * trim 由节点角色给（junction 用缘石回转半径，贯通用 0.8），w 用宽度剖面在该处
 * 的值 —— ribbon 与路口面都必须调这个函数，才能保证接缝顶点完全一致。
 */
export function mouthOf(topo: Topo, leg: Leg, trim: number): Mouth {
  const node = topo.nodes[leg.node];
  const prof = profilesOf(topo).get(leg.seg);
  const seg = topo.segs[leg.seg];
  const s = leg.end === 0 ? trim : seg.len - trim;
  const w = prof ? widthAt(prof, s) : leg.w;
  const c: V2 = [node.x, node.z];
  const p = add(c, mul(leg.dir, trim));
  const n = left(leg.dir);
  return {
    leg,
    node,
    trim,
    w,
    L: add(p, mul(n, w / 2)),
    R: add(p, mul(n, -w / 2)),
    dir: leg.dir,
  };
}

/**
 * 路缘回转（curb return）。
 *
 * a = 本腿**右**缘石端点，b = 下一腿**左**缘石端点，两条缘石线交于转角点 C。
 * 真实缘石是一段同时切于两条缘石线、向 C 微凸的圆弧：
 *
 *        a ●──────╮            ← 本腿缘石
 *                 │  ╭──● b
 *                 ╰──╯         ← 圆弧把 C 削掉
 *
 * 切线点距 C 的长度 L = R / tan(θ/2)（θ 为两缘石线夹角）。
 * 若弦太短放不下 R，就按可用长度反算 R —— 尖角自动变小圆角，不会自交。
 *
 * 注意：早期版本用 fillet(a, -dirA, b, dirB) 走向反了，圆弧落在路口内侧，
 * 导致每个路口面比断面弦小一圈、四条腿全部脱开 3~5m。这里的 θ 直接取
 * 「C→a」与「C→b」的夹角，凸凹都成立，不依赖绕向。
 */
export function curbReturn(a: V2, dirA: V2, b: V2, dirB: V2, rWant: number): V2[] {
  const den = crs(dirA, dirB);
  if (Math.abs(den) < 0.02) return [a, b]; // 两缘石近平行：直接接直线
  const t = crs(sub(b, a), dirB) / den;
  const C = add(a, mul(dirA, t));
  const ua = sub(a, C);
  const ub = sub(b, C);
  const la = len(ua);
  const lb = len(ub);
  if (la < 0.25 || lb < 0.25) return [a, b];
  const na = mul(ua, 1 / la);
  const nb = mul(ub, 1 / lb);
  const cosT = Math.max(-1, Math.min(1, dot(na, nb)));
  const theta = Math.acos(cosT);
  // θ≈π：两缘石共线（贯通口背面），没有转角
  if (theta > 2.94 || theta < 0.06) return [a, b];
  const half = theta / 2;
  const tanHalf = Math.tan(half);
  const avail = Math.min(la, lb) * 0.92;
  const R = Math.max(0.4, Math.min(rWant, avail * tanHalf));
  const L = R / tanHalf;
  const ta = add(C, mul(na, L));
  const tb = add(C, mul(nb, L));
  const mid = norm(add(na, nb));
  if (mid[0] === 0 && mid[1] === 0) return [a, b];
  const center = add(C, mul(mid, R / Math.sin(half)));
  const a0 = Math.atan2(ta[1] - center[1], ta[0] - center[0]);
  const a1 = Math.atan2(tb[1] - center[1], tb[0] - center[0]);
  const arc = arcPts(center[0], center[1], R, a0, a0 + wrapPi(a1 - a0), 0.4);
  const out: V2[] = [];
  if (dist(a, ta) > 0.05) out.push(ta);
  for (const p of arc) if (!out.length || dist(out[out.length - 1], p) > 0.02) out.push(p);
  if (dist(tb, b) > 0.05) out.push(b);
  return out;
}

/** 参与路口面的一条「臂」：一条腿，或几条近平行腿合成的一条宽断面 */
export interface Arm {
  L: V2;
  R: V2;
  dir: V2;
}

/** 方位角排序后的臂（绕节点一圈） */
function orderedArms(arms: Arm[]): Arm[] {
  return arms
    .map((m) => ({ m, b: Math.atan2(m.dir[0], -m.dir[1]) }))
    .sort((x, y) => x.b - y.b)
    .map((x) => x.m);
}

/**
 * 路口面 = 按方位角绕一圈：跨过每条臂的弦（L→R），再用路缘回转绕到下一条臂。
 * 返回世界坐标多边形（统一逆时针）。
 */
export function junctionRing(arms: Arm[], rWant = 12): V2[] {
  const order = orderedArms(arms);
  const n = order.length;
  if (n < 2) return [];
  // 参考中心：所有断面弦中点的平均。用于判断转角弧是外凸还是内凹。
  let cx = 0;
  let cz = 0;
  for (const a of order) {
    cx += (a.L[0] + a.R[0]) / 2;
    cz += (a.L[1] + a.R[1]) / 2;
  }
  cx /= n;
  cz /= n;
  const ring: V2[] = [];
  for (let k = 0; k < n; k++) {
    const cur = order[k];
    const nx = order[(k + 1) % n];
    ring.push(cur.L, cur.R);
    const curve = curbReturn(cur.R, cur.dir, nx.L, nx.dir, rWant);
    // 反射角（两条缘石线交点在路口内侧）时圆弧会往面里凹，直接退化成直线。
    // 判据：弧的中点必须比弦的中点更远离中心。
    const mid = curve[Math.floor(curve.length / 2)];
    const chordMid: V2 = [(cur.R[0] + nx.L[0]) / 2, (cur.R[1] + nx.L[1]) / 2];
    const bulge = Math.hypot(mid[0] - cx, mid[1] - cz) - Math.hypot(chordMid[0] - cx, chordMid[1] - cz);
    if (curve.length < 3 || bulge < 0.05) continue;
    for (let i = 1; i < curve.length - 1; i++) ring.push(curve[i]);
  }
  return ccw(dedupe(ring));
}

/**
 * 带兜底的路口面：
 *   1. 正常路径 —— 弦 + 路缘回转，星形、水密；
 *   2. 若多边形自交（极窄夹角 + 宽路），退回所有弦端点的凸包；
 *      凸包一定简单，且包含全部断面弦 → 不会脱开，只是转角略胖。
 */
export function junctionFace(arms: Arm[], rWant = 12): V2[] | null {
  if (arms.length < 2) return null;
  const ring = junctionRing(arms, rWant);
  const pts: V2[] = [];
  for (const m of arms) pts.push(m.L, m.R);
  const hull = ccw(convexHull(pts));
  if (ring.length < 3) return hull.length >= 3 ? hull : null;
  // 面积守恒：路缘回转最多让轮廓比弦凸包胖 25%。超过说明圆弧鼓到别的路口上去了，
  // 直接退回凸包 —— 宁可转角方一点，也不能把邻街铺成沥青。
  const aRing = Math.abs(polyArea(ring));
  const aHull = Math.abs(polyArea(hull));
  if (aHull > 1 && aRing > aHull * 1.25) return hull.length >= 3 ? hull : ring;
  if (isSimple(ring)) return ring;
  return hull.length >= 3 ? hull : null;
}

function dedupe(pts: V2[], eps = 1e-4): V2[] {
  const out: V2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  if (out.length > 1 && dist(out[0], out[out.length - 1]) < eps) out.pop();
  return out;
}

/** 用宽度剖面重采样折线，供 ribbon 使用 */
function resampleWithWidth(pts: V2[], step: number): { pts: V2[]; s: number[] } {
  const out: V2[] = [pts[0]];
  const ss: number[] = [0];
  let acc = 0;
  let next = step;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = dist(a, b);
    if (d < 1e-9) continue;
    while (next <= acc + d) {
      const t = (next - acc) / d;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      ss.push(next);
      next += step;
    }
    acc += d;
    out.push(b);
    ss.push(acc);
  }
  return { pts: out, s: ss };
}

/**
 * 一条 seg 的路面带。
 * 首尾横断面被强制对齐到 mouth 的弦：位置、方向、宽度都与路口环共用同一组数值，
 * 因此接缝处顶点重合 —— 不重叠、不开缝。
 */
export function ribbonSeg(topo: Topo, seg: Seg, mA: Mouth, mB: Mouth, trimA: number, trimB: number): V2[] {
  return ribbonChunks(topo, seg, mA, mB, trimA, trimB, 1e9)[0] ?? [];
}

/**
 * 一条 seg 的路面带，按 maxLen 切块。
 *
 * 为什么必须切块：几公里长的带子自己绕回来时，offset 出来的左右边界会相交，
 * 整个环在 nonzero 填充下绕数互相抵消，**整块路面会画不出来**。切成 ≤150m 的块
 * 后每块都是简单环。相邻块共用同一个横断面顶点（先在整条上算好左右边界再切），
 * 所以切口处依然水密，不会因为切块重新开裂。
 */
export function ribbonChunks(
  topo: Topo,
  seg: Seg,
  mA: Mouth,
  mB: Mouth,
  trimA: number,
  trimB: number,
  maxLen: number
): V2[][] {
  const prof = profilesOf(topo).get(seg.id);
  const raw = trimPolyline(seg.pts, trimA, trimB);
  if (raw.length < 2) return [];

  const rs = resampleWithWidth(raw, 2.0);
  // 去掉零长度边：offsetSide 遇到 pts[i+1]==pts[i] 会拿到 0 法线，
  // 该点两侧边界塌到中心线上，渲染出来就是"路面被剪出一个 V 口"。
  const pts: V2[] = [];
  const s: number[] = [];
  for (let i = 0; i < rs.pts.length; i++) {
    if (pts.length && dist(pts[pts.length - 1], rs.pts[i]) < 0.02) continue;
    pts.push(rs.pts[i]);
    s.push(rs.s[i]);
  }
  if (pts.length < 2) return [];
  const base = trimA;
  const L = Math.max(0.5, seg.len);
  const hws = s.map((v) => (prof ? widthAt(prof, Math.min(L, base + v)) / 2 : seg.w / 2));

  // 强制首尾：位置落在弦中点、宽度等于弦半宽
  const cA: V2 = [mA.node.x, mA.node.z];
  const cB: V2 = [mB.node.x, mB.node.z];
  pts[0] = add(cA, mul(mA.dir, trimA));
  pts[pts.length - 1] = add(cB, mul(mB.dir, trimB));

  hws[0] = mA.w / 2;
  hws[hws.length - 1] = mB.w / 2;

  // 强制把首末点搬到断面弦上之后，源折线可能还"探"到弦外面（路口处的折角），
  // 这会让首/末段方向反转 —— offsetSide 在该点的左右法线互换，多边形自交成
  // 蝴蝶结，渲染出来就是路口边上一个细长的黑三角。把探出去的点删掉。
  while (pts.length > 3 && dot(sub(pts[1], pts[0]), mA.dir) < 0.05) {
    pts.splice(1, 1);
    s.splice(1, 1);
    hws.splice(1, 1);
  }
  // 注意方向：pts 的最后一点在 B 端弦上，mB.dir 指向段内，
  // 所以要拿「末点 → 前一点」的向量去点乘，写成反的会把整条中段剔光。
  while (pts.length > 3 && dot(sub(pts[pts.length - 2], pts[pts.length - 1]), mB.dir) < 0.05) {
    const k = pts.length - 2;
    pts.splice(k, 1);
    s.splice(k, 1);
    hws.splice(k, 1);
  }

  // 往两端各探进路口面 1.2m：接缝从「可能的缝」变成「无害的重叠」。
  // 路口面在这一侧是实心的，重叠部分完全被盖住，不会露边。
  const ext = 1.2;
  if (pts.length >= 2) {
    pts.unshift(add(pts[0], mul(mA.dir, -ext)));
    s.unshift(-ext);
    hws.unshift(hws[0]);
    pts.push(add(pts[pts.length - 1], mul(mB.dir, -ext)));
    s.push(s[s.length - 1] + ext);
    hws.push(hws[hws.length - 1]);
  }

  const l = offsetSide(pts, hws, 1);
  const r = offsetSide(pts, hws, -1);
  const nA = left(mA.dir);
  const nB = left(mB.dir);
  l[0] = add(pts[0], mul(nA, hws[0]));
  r[0] = add(pts[0], mul(nA, -hws[0]));
  l[l.length - 1] = add(pts[pts.length - 1], mul(nB, hws[hws.length - 1]));
  r[r.length - 1] = add(pts[pts.length - 1], mul(nB, -hws[hws.length - 1]));

  const out: V2[][] = [];
  let i = 0;
  while (i < pts.length - 1) {
    let j = i + 1;
    while (j < pts.length - 1 && s[j] - s[i] < maxLen) j++;
    const poly: V2[] = [];
    for (let k = i; k <= j; k++) poly.push(l[k]);
    for (let k = j; k >= i; k--) poly.push(r[k]);
    if (poly.length >= 4) out.push(ccw(poly));
    i = j;
  }
  return out;
}

/** 路面带中线的点（标线用），带宽度剖面 */
export function centerlineOf(topo: Topo, seg: Seg, trimA: number, trimB: number): { pts: V2[]; hw: number[] } {
  const prof = profilesOf(topo).get(seg.id);
  const raw = trimPolyline(seg.pts, trimA, trimB);
  if (raw.length < 2) return { pts: raw, hw: [] };
  const { pts, s } = resampleWithWidth(raw, 2.0);
  const L = Math.max(0.5, seg.len);
  const hw = s.map((v) => (prof ? widthAt(prof, Math.min(L, trimA + v)) / 2 : seg.w / 2));
  return { pts, hw };
}

/** 腿的折线切片（标线沿用） */
export function legSliceOf(topo: Topo, leg: Leg, s0: number, s1: number): V2[] {
  const pts = legPolyline(topo, leg);
  if (pts.length < 2) return [];
  const total = polyLen(pts);
  const a = Math.max(0, s0);
  const b = Math.min(total, s1);
  if (b - a < 0.3) return [];
  return trimPolyline(pts, a, total - b);
}

export { dot, norm, sub };
