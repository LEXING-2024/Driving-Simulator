/**
 * road2 · 标线。
 *
 * 全部由拓扑 + 断面生成，没有一条是手摆的：
 *   边线      每条 seg 的两侧，从一端的断面弦到另一端
 *   车道虚线  由车道数等分；单行幅全宽等分，双向幅以中线分向
 *   中心双黄  双向路的中线
 *   停止线    进车口，宽度只压住「驶入」那半边（右侧通行 = +v 侧）
 *   斑马线    停止线外侧，条宽 0.45 / 间隔 0.65（GB 5768.3）
 *   让行线    环岛进口用虚线，不画停止线
 *   掉头弧    双幅路掉头口的半圆虚线
 *   汇入线    匝道/汇入腿的外缘，从断面弦渐变到主路缘石
 */
import { dashSegs, latPath, legSlice, strip } from './build';
import type { MouthRef, SiteGeom } from './build';
import type { Leg, Seg, Topo } from './topo';
import { laneWidth } from './topo';
import { add, angOf, arcPts, ccw, dist, dot, left, mul, norm, polyLen, sub } from './geom';
import type { V2 } from './geom';

const W_EDGE = 0.08;
const W_LANE = 0.08;
const W_CENTER = 0.08;
const W_STOP = 0.2;
const CROSS_DEPTH = 4.0;
const CROSS_BAR = 0.45;
const CROSS_GAP = 0.65;
const CROSS_INSET = 0.6;
const STOP_GAP = 0.45;

/** 一条腿上的车道边界横向位置（沿左法向 v） */
export function laneBounds(leg: Leg): number[] {
  const w = leg.w;
  const n = Math.max(1, leg.lanes);
  const out: number[] = [];
  if (leg.oneway) {
    for (let k = 1; k < n; k++) out.push(-w / 2 + (w / n) * k);
    return out;
  }
  const nIn = Math.max(1, Math.ceil(n / 2));
  const nOut = Math.max(1, Math.floor(n / 2));
  for (let k = 1; k < nIn; k++) out.push((w / 2 / nIn) * k);
  for (let k = 1; k < nOut; k++) out.push(-w / 2 + (w / 2 / nOut) * k);
  return out;
}

/** 驶入半幅：右侧通行时，迎面来的车在观察者左手侧（+v） */
export function inboundSpan(leg: Leg): [number, number] {
  if (leg.oneway) return leg.away ? [0, 0] : [-leg.w / 2, leg.w / 2];
  return [0, leg.w / 2];
}

export function outboundSpan(leg: Leg): [number, number] {
  if (leg.oneway) return leg.away ? [-leg.w / 2, leg.w / 2] : [0, 0];
  return [-leg.w / 2, 0];
}

/** 横向矩形块：腿上 [u0,u1] 弧长 × [v0,v1] 横向 */
function block(topo: Topo, leg: Leg, u0: number, u1: number, v0: number, v1: number): V2[] {
  const a = legSlice(topo, leg, u0, u1);
  if (a.length < 2) return [];
  const p0 = latPath(a, v0);
  const p1 = latPath(a, v1);
  return ccw([...p0, ...p1.reverse()]);
}

/**
 * 整条 seg 的标线：从 A 端断面弦到 B 端断面弦。
 * 按 seg 画而不是按腿画，避免一条 300m 的路只在两端各标 60m、中间空着。
 */
export function segMarkings(seg: Seg, trimA: number, trimB: number): V2[][] {
  const out: V2[][] = [];
  const pts = trimPolylineSeg(seg, trimA, trimB);
  if (pts.length < 2) return out;
  const w = seg.w;
  const edge = Math.max(0.05, w / 2 - 0.25);

  for (const v of [edge, -edge]) {
    const s = strip(latPath(pts, v), W_EDGE);
    if (s.length >= 3) out.push(s);
  }

  if (!seg.oneway) {
    for (const v of [W_CENTER + 0.03, -(W_CENTER + 0.03)]) {
      const s = strip(latPath(pts, v), W_CENTER);
      if (s.length >= 3) out.push(s);
    }
  }

  const legLike: Leg = {
    i: -1,
    node: -1,
    seg: seg.id,
    end: 0,
    dir: [0, -1],
    bearing: 0,
    w: seg.w,
    lanes: seg.lanes,
    cls: seg.cls,
    oneway: seg.oneway,
    br: seg.br,
    tu: seg.tu,
    away: false,
    paired: false,
  };
  if (seg.len < 42) return out; // 短段只留边线，密集城区才不会织成网
  for (const v of laneBounds(legLike)) {
    const p = latPath(pts, v);
    if (p.length < 2) continue;
    for (const d of dashSegs(p, 4, 6)) {
      const s = strip(d, W_LANE);
      if (s.length >= 3) out.push(s);
    }
  }
  return out;
}

function trimPolylineSeg(seg: Seg, trimA: number, trimB: number): V2[] {
  const pts = seg.pts;
  if (pts.length < 2) return [];
  let acc = 0;
  const total = seg.len;
  const a = Math.max(0, trimA);
  const b = total - Math.max(0, trimB);
  if (b - a < 0.3) return [];
  const out: V2[] = [];
  acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    const d = dist(p, q);
    if (d < 1e-9) continue;
    const e0 = acc;
    const e1 = acc + d;
    const dir = mul(sub(q, p), 1 / d);
    if (e1 < a) {
      acc = e1;
      continue;
    }
    if (e0 > b) break;
    if (!out.length) out.push(add(p, mul(dir, Math.min(d, a - e0))));
    if (e1 <= b) out.push(q);
    else {
      out.push(add(p, mul(dir, b - e0)));
      break;
    }
    acc = e1;
  }
  return out.length >= 2 ? out : [];
}

/** 进车口的停止线 + 斑马线 */
export function stopMarkings(topo: Topo, mr: MouthRef, geom: SiteGeom): V2[][] {
  const out: V2[][] = [];
  if (!geom.stop) return out;
  const leg = mr.ref.leg;
  const stopAt = mr.stop;

  // 斑马线：横跨整幅，条宽 0.45、间隔 0.65
  const z0 = stopAt + CROSS_INSET;
  const z1 = z0 + CROSS_DEPTH;
  const pitch = CROSS_BAR + CROSS_GAP;
  const count = Math.floor((leg.w - 0.5) / pitch);
  if (count >= 2) {
    const start = -((count - 1) * pitch) / 2;
    for (let k = 0; k < count; k++) {
      const v = start + k * pitch;
      const b = block(topo, leg, z0, z1, v - CROSS_BAR / 2, v + CROSS_BAR / 2);
      if (b.length >= 3) out.push(b);
    }
  }

  // 停止线：只压驶入半幅；驶离腿没有停止线
  const [b0, b1] = inboundSpan(leg);
  if (b1 - b0 > 0.5) {
    const u = z1 + STOP_GAP;
    const sb = block(topo, leg, u, u + W_STOP * 2, b0 + 0.12, b1 - 0.12);
    if (sb.length >= 3) out.push(sb);
  }
  return out;
}

/**
 * 按「臂」画斑马线：双幅路的两条腿并成一条臂时只画一次，
 * 横跨整条臂（含中央分隔带），不会出现两套斑马线互相压叠。
 */
export function armCrosswalk(arm: { L: V2; R: V2; dir: V2; w: number }, depth = 4): V2[][] {
  const out: V2[][] = [];
  const span = dist(arm.L, arm.R);
  if (span < 3) return out;
  const u: V2 = [(arm.R[0] - arm.L[0]) / span, (arm.R[1] - arm.L[1]) / span];
  const pitch = CROSS_BAR + CROSS_GAP;
  const count = Math.floor((span - 0.6) / pitch);
  if (count < 2) return out;
  const start = (span - (count - 1) * pitch) / 2;
  const base = 0.6;
  for (let k = 0; k < count; k++) {
    const a = start + k * pitch - CROSS_BAR / 2;
    const b = a + CROSS_BAR;
    const p0: V2 = [arm.L[0] + u[0] * a + arm.dir[0] * base, arm.L[1] + u[1] * a + arm.dir[1] * base];
    const p1: V2 = [arm.L[0] + u[0] * b + arm.dir[0] * base, arm.L[1] + u[1] * b + arm.dir[1] * base];
    const p2: V2 = [p1[0] + arm.dir[0] * depth, p1[1] + arm.dir[1] * depth];
    const p3: V2 = [p0[0] + arm.dir[0] * depth, p0[1] + arm.dir[1] * depth];
    out.push(ccw([p0, p1, p2, p3]));
  }
  return out;
}

/** 环岛进口的让行虚线（两条短虚线横过进车半幅） */
export function giveWayMarkings(topo: Topo, mr: MouthRef): V2[][] {
  const out: V2[][] = [];
  const leg = mr.ref.leg;
  const [b0, b1] = inboundSpan(leg);
  if (b1 - b0 < 1) return out;
  const w = b1 - b0;
  const n = Math.max(2, Math.floor(w / 1.4));
  for (let row = 0; row < 2; row++) {
    const u = 1.6 + row * 1.0;
    for (let k = 0; k <= n; k++) {
      const v = b0 + (w * k) / n;
      const b = block(topo, leg, u, u + 0.9, v - 0.16, v + 0.16);
      if (b.length >= 3) out.push(b);
    }
  }
  return out;
}

/** 路口内的导向虚线：暂不画（4 条左转弧会在中心拼出星形） */
export function guideMarkings(geom: SiteGeom): V2[][] {
  void geom;
  return [];
}

/** 分流/合流口的实体导流区轮廓（内部斜纹由渲染层裁剪填充） */
export function goreMarkings(geom: SiteGeom): V2[][] {
  const out: V2[][] = [];
  for (const g of geom.gore) {
    const s = strip(g, 0.12);
    if (s.length >= 3) out.push(s);
    // 闭合轮廓需要首尾相接的一段
    const close = [g[g.length - 1], g[0]];
    const s2 = strip(close, 0.12);
    if (s2.length >= 3) out.push(s2);
  }
  return out;
}

/** 掉头口的虚线弧 */
export function uturnMarkings(geom: SiteGeom): V2[][] {
  const out: V2[][] = [];
  for (const t of geom.turns) {
    if (t.path.kind !== 'uturn') continue;
    const L = polyLen(t.path.pts);
    for (const d of dashSegs(t.path.pts, 1.7, 1.5, L * 0.1)) {
      const s = strip(d, 0.075);
      if (s.length >= 3) out.push(s);
    }
  }
  return out;
}

/** 掉头箭头：进车侧最靠分隔带的那条车道，停止线前 9m */
export function uturnArrow(topo: Topo, mr: MouthRef, geom: SiteGeom, side = 1): V2[][] {
  const out: V2[][] = [];
  const leg = mr.ref.leg;
  if (!geom.turns.some((t) => t.path.kind === 'uturn' && (t.from === leg.i || t.to === leg.i))) return out;
  const lw = laneWidth(leg);
  const u = mr.stop + 9;
  const slice = legSlice(topo, leg, u, u + 5.4);
  if (slice.length < 2) return out;
  const v = side * (leg.w / 2 - lw / 2);
  const p = latPath(slice, v);
  if (p.length < 2) return out;
  const d = norm(sub(p[p.length - 1], p[0]));
  const n = left(d);
  const shaft = strip(p, 0.16);
  if (shaft.length >= 3) out.push(shaft);
  const tip = p[p.length - 1];
  const c = add(tip, mul(n, 1.45 * side));
  const a0 = angOf(sub(tip, c));
  const arc = arcPts(c[0], c[1], 1.45, a0, a0 - Math.PI * side, 0.4);
  const arcS = strip(arc, 0.16);
  if (arcS.length >= 3) out.push(arcS);
  const tail = [arc[arc.length - 1], add(arc[arc.length - 1], mul(d, -1.7))];
  const tailS = strip(tail, 0.16);
  if (tailS.length >= 3) out.push(tailS);
  return out;
}

/**
 * 汇入线：匝道/汇入腿的外缘从断面弦渐变到主路缘石。
 * 用三次贝塞尔，两端切向分别贴住两条缘石线 —— 这就是加速车道的渐变段。
 */
export function mergeLine(mr: MouthRef, geom: SiteGeom): V2[][] {
  const out: V2[][] = [];
  const leg = mr.ref.leg;
  if (!/_link$/.test(leg.cls)) return out;
  if (!geom.stop) return out;

  // 主路：与汇入腿夹角最小、且不是自己的那条腿
  let best: MouthRef | null = null;
  let bestAng = Math.PI;
  for (const o of geom.legs) {
    if (o === mr) continue;
    if (/_link$/.test(o.ref.leg.cls)) continue;
    const a = Math.abs(Math.atan2(
      leg.dir[0] * o.ref.leg.dir[1] - leg.dir[1] * o.ref.leg.dir[0],
      leg.dir[0] * o.ref.leg.dir[0] + leg.dir[1] * o.ref.leg.dir[1]
    ));
    if (a < bestAng) {
      bestAng = a;
      best = o;
    }
  }
  if (!best || bestAng > 0.6) return out;

  const sideA = Math.sign(dot(sub(best.mouth.L, mr.mouth.L), left(leg.dir))) || 1;
  const p0 = add(mr.mouth.L, mul(left(leg.dir), -sideA * (leg.w / 2)));
  const sideB = Math.sign(dot(sub(mr.mouth.L, best.mouth.L), left(best.ref.leg.dir))) || -1;
  const distB = Math.min(60, Math.max(28, best.ref.leg.w * 2.4));
  const endMouth = add([best.mouth.node.x, best.mouth.node.z], mul(best.ref.leg.dir, best.trim + distB));
  const p3 = add(endMouth, mul(left(best.ref.leg.dir), sideB * (best.ref.leg.w / 2)));

  const k0 = Math.min(22, dist(p0, p3) * 0.45);
  const k1 = Math.min(26, dist(p0, p3) * 0.5);
  const pts: V2[] = [];
  for (let i = 0; i <= 18; i++) {
    const t = i / 18;
    const m = 1 - t;
    const w0 = m * m * m;
    const w1 = 3 * m * m * t;
    const w2 = 3 * m * t * t;
    const w3 = t * t * t;
    pts.push([
      p0[0] * w0 + (p0[0] + leg.dir[0] * -k0) * w1 + (p3[0] - best.ref.leg.dir[0] * k1) * w2 + p3[0] * w3,
      p0[1] * w0 + (p0[1] + leg.dir[1] * -k0) * w1 + (p3[1] - best.ref.leg.dir[1] * k1) * w2 + p3[1] * w3,
    ]);
  }
  const s = strip(pts, 0.1);
  if (s.length >= 3) out.push(s);
  return out;
}
