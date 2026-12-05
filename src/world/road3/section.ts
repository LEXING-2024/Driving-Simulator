/**
 * road3 · 断面层
 *
 * 只做一件事：把「OSM 的车道数」翻译成一条几何层可以直接吃的横断面。
 *
 * ── 为什么要重写宽度 ─────────────────────────────────────────────
 * v2 的宽度是**整幅一个数**（w），车道按 w/l 均分。于是「2 车道接 3 车道」
 * 两侧同时外扩，接缝像一个喇叭口；更糟的是 3 车道段的中心线位置和 2 车道段
 * 对不上，过路口以后标线整体错半个车道。
 *
 * v3 把断面拆成**左右两半**：
 *   左半（+left，驶入侧）  宽 nIn  × lw
 *   右半（-left，驶出侧）  宽 nOut × lw
 * 2 车道 = 1+1，3 车道 = 2+1。于是 2→3 的过渡只有左半变宽，右半（含中心线）
 * 原地不动 —— 这才是真实的「加一条车道」，而不是整条路一起胖一圈。
 *
 * 两侧半宽都随里程变化（`Prof`）。taper 只在「贯通节点 + 两段共线 + 车道数不同」
 * 处生成，长度 12·Δw（夹在 12~55m）。路口不 taper：宽度差由路口面吸收。
 */
import type { Leg, Nd, Seg, Topo } from './topo';

export interface Half {
  /** +left 半宽（驶入侧） */
  L: number;
  /** -left 半宽（驶出侧） */
  R: number;
}

export interface Sec extends Half {
  w: number;
  /** 驶入（朝向节点）车道数 */
  nIn: number;
  /** 驶出（背离节点）车道数 */
  nOut: number;
  /** 单车道净宽 */
  lw: number;
  oneway: boolean;
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

/** 0→1，两端一阶导为 0 */
export const smooth01 = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/**
 * 一条路的基准断面。
 * 双向路按「驶入侧多分一条」拆（3 车道 = 2+1，5 车道 = 3+2），
 * 单行路不拆向，整幅按车道等分（没有中心线）。
 */
export function secOf(w: number, lanes: number, oneway: boolean): Sec {
  const width = Math.max(1.6, w);
  const n = Math.max(1, Math.round(lanes) || 1);
  const lw = width / n;
  if (oneway) {
    return { w: width, L: width / 2, R: width / 2, nIn: n, nOut: 0, lw, oneway: true };
  }
  const nIn = Math.ceil(n / 2);
  const nOut = n - nIn;
  return { w: width, L: (nIn / n) * width, R: (nOut / n) * width, nIn, nOut, lw, oneway: false };
}

export function secOfSeg(seg: Seg): Sec {
  return secOf(seg.w, seg.lanes, seg.oneway);
}

export function secOfLeg(leg: Leg): Sec {
  return secOf(leg.w, leg.lanes, leg.oneway);
}

/**
 * 一条 seg 的宽度剖面。
 *
 * a/b 是**两端接缝处**的半宽（必须与对面那条 seg 算出的值完全一致，否则
 * 两条带子在接缝处宽度不等 → 一条缝）；
 * base 是中段的正常半宽；ta/tb 是两端 taper 长度（0 = 不变宽）。
 */
export interface Prof {
  len: number;
  base: Sec;
  a: Half;
  b: Half;
  ta: number;
  tb: number;
  /** 两端是否真的在做车道数过渡（标线用） */
  taLane: boolean;
  tbLane: boolean;
}

const cache = new WeakMap<Topo, Map<number, Prof>>();

function nodeAt(topo: Topo, seg: Seg, end: 0 | 1): Nd | null {
  const id = end === 0 ? seg.from : seg.to;
  if (!Number.isFinite(id)) return null;
  const i = topo.byId.get(id);
  return i === undefined ? null : topo.nodes[i];
}

/** 该端节点上另一条共线腿的断面（没有就返回 null） */
function partnerSec(topo: Topo, seg: Seg, end: 0 | 1, selfDir: number[]): Sec | null {
  const nd = nodeAt(topo, seg, end);
  if (!nd) return null;
  if (nd.role !== 'pass' && nd.role !== 'portal') return null;
  if (nd.legs.length !== 2) return null;
  let other: Leg | null = null;
  for (const li of nd.legs) {
    const l = topo.legs[li];
    if (l && l.seg !== seg.id) other = l;
  }
  if (!other) return null;
  // 共线：两腿都朝节点外，真正的贯通应当反向（点积 ≈ -1）
  const d = selfDir[0] * other.dir[0] + selfDir[1] * other.dir[1];
  if (d > -0.9) return null;
  return secOfLeg(other);
}

/** 全部 seg 的宽度剖面（算一次，缓存到 topo 上） */
export function profiles3(topo: Topo): Map<number, Prof> {
  const hit = cache.get(topo);
  if (hit) return hit;

  const out = new Map<number, Prof>();
  for (const seg of topo.segs) {
    const base = secOfSeg(seg);
    const p0 = seg.pts[0];
    const p1 = seg.pts[1] ?? p0;
    const d0x = p0[0] - p1[0];
    const d0z = p0[1] - p1[1];
    const l0 = Math.hypot(d0x, d0z) || 1;
    const dirA = [d0x / l0, d0z / l0];
    const pn = seg.pts[seg.pts.length - 1];
    const pn1 = seg.pts[seg.pts.length - 2] ?? pn;
    const d1x = pn[0] - pn1[0];
    const d1z = pn[1] - pn1[1];
    const l1 = Math.hypot(d1x, d1z) || 1;
    const dirB = [d1x / l1, d1z / l1];

    const pa = partnerSec(topo, seg, 0, dirA);
    const pb = partnerSec(topo, seg, 1, dirB);
    // 对幅的 L/R 与本段的 L/R 是反的（两条腿朝外方向相反）
    const a: Half = pa ? { L: pa.R, R: pa.L } : { L: base.L, R: base.R };
    const b: Half = pb ? { L: pb.R, R: pb.L } : { L: base.L, R: base.R };

    const len = Math.max(0.5, seg.len);
    const lim = len * 0.45;
    const taper = (dw: number): number => (dw < 0.35 ? 0 : clamp(12 * dw, 12, 55));
    const taRaw = taper(Math.abs(base.L - a.L) + Math.abs(base.R - a.R));
    const tbRaw = taper(Math.abs(base.L - b.L) + Math.abs(base.R - b.R));
    // 两侧都窄（宽度差为负）时不 taper，交给路口吸收
    const ta = taRaw > 0 && base.L + base.R > a.L + a.R ? Math.min(taRaw, lim) : 0;
    const tb = tbRaw > 0 && base.L + base.R > b.L + b.R ? Math.min(tbRaw, lim) : 0;

    out.set(seg.id, {
      len,
      base,
      a,
      b,
      ta,
      tb,
      taLane: ta > 0 && Math.abs(base.nIn - Math.round(a.L / base.lw)) >= 1,
      tbLane: tb > 0 && Math.abs(base.nIn - Math.round(b.L / base.lw)) >= 1,
    });
  }
  cache.set(topo, out);
  return out;
}

/** seg 在里程 s（从 from 端起算）处的半宽 */
export function halfAt(p: Prof, s: number): Half {
  let L = p.base.L;
  let R = p.base.R;
  if (p.ta > 0 && s < p.ta) {
    const t = smooth01(s / p.ta);
    L = p.a.L + (p.base.L - p.a.L) * t;
    R = p.a.R + (p.base.R - p.a.R) * t;
  }
  if (p.tb > 0) {
    const r = p.len - s;
    if (r < p.tb) {
      const t = smooth01(r / p.tb);
      L = Math.min(L, p.b.L + (p.base.L - p.b.L) * t);
      R = Math.min(R, p.b.R + (p.base.R - p.b.R) * t);
    }
  }
  return { L, R };
}

/** 半宽 → 断面（只有宽度在变，车道数仍是名义值） */
export function secAt(p: Prof, s: number): Sec {
  const h = halfAt(p, s);
  return { ...p.base, L: h.L, R: h.R, w: h.L + h.R };
}

/**
 * 车道边界在断面上的横向位置（沿 +left 为正，单位 m）。
 *
 * 双向路：左半 nIn 条、右半 nOut 条，边界从**中心线**往外排；
 * 单行路：整幅 n 条等分，边界从左边线排。
 * 超出当前半宽（正在 taper 的那条新车道）由调用方裁掉 —— 见 paint3。
 */
export function laneEdges(sec: Sec): number[] {
  const out: number[] = [];
  /**
   * 车道线按「缘石内留 0.3m 余宽」排，不再拿 w/n 当车道宽。
   *
   * `world.json` 的 w 本来就是 `lanes × 3.5 + 0.6`（那 0.6 是两侧各 0.3 的边缘
   * 余宽，见 AGENTS §3），v3 之前直接 `lw = w / n`，等于把 0.6m 摊进每条车道：
   * 4 车道 14.6m 被读成 3.65m 一条，靠边的车道一直铺到缘石上，边线离缘石只剩
   * 0.22m。这里只改**标线位置**，不动 L/R（路面宽度不变，水密性不受影响）。
   *
   * 单行：可用宽 = L + R − 0.6，n 等分；
   * 双向：每半幅外缘各让 0.3（内侧是中线，不让），(L − 0.3) / nIn。
   */
  const inset = 0.3;
  if (sec.oneway) {
    const n = Math.max(1, sec.nIn + sec.nOut);
    const usable = Math.max(0.6, sec.L + sec.R - inset * 2);
    for (let k = 1; k < n; k++) out.push(-sec.R + inset + (usable * k) / n);
    return out;
  }
  const lwL = (Math.max(0.6, sec.L - inset)) / Math.max(1, sec.nIn);
  const lwR = (Math.max(0.6, sec.R - inset)) / Math.max(1, sec.nOut);
  for (let k = 1; k < sec.nIn; k++) out.push(k * lwL);
  for (let k = 1; k < sec.nOut; k++) out.push(-k * lwR);
  return out;
}

/** 该断面上还「真实存在」的车道边界（新车道在 taper 里还没长出来） */
export function liveLaneEdges(sec: Sec, eps = 0.25): number[] {
  const out: number[] = [];
  for (const v of laneEdges(sec)) {
    if (v > 0) {
      if (v < sec.L - eps) out.push(v);
    } else if (-v < sec.R - eps) out.push(v);
  }
  return out;
}

export const clampNum = clamp;

