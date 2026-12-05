/**
 * road3 · 带体（路段路面）
 *
 * 一条 seg 的路面 = 沿中心线的一串横断面。断面两端被**强制对齐**到路口层
 * 给出的弦（同一个 `makeMouth` 产出的坐标），所以带子和路口面在接缝处
 * 顶点逐个重合：不重叠、不开裂，跟采样密度无关。
 *
 * 与 v2 的区别：
 *   - 断面是**左右不对称**的（halfL / halfR 各自随里程变），2→3 车道的
 *     taper 只让一侧外扩；
 *   - 长段按 150m 分块（一条 1km 的带子自己绕回来时，nonzero 填充会互相
 *     抵消，整块画不出来），但块与块共用同一组断面点，切口仍然水密；
 *   - 一律线性重采样（v2 的 atArc 是 O(n²)，长段会卡死）。
 */
import { dist, left, norm, polyLen, sub, trimPolyline, ccw } from './geom';
import type { V2 } from './geom';
import type { Leg, Seg, Topo } from './topo';
import { halfAt, profiles3 } from './section';
import type { Mouth3 } from './junction3';
import { WALK_W } from './junction3';

export interface Sec3 {
  p: V2;
  dir: V2;
  hL: number;
  hR: number;
  /** 距 A 端弦的里程 */
  s: number;
  /**
   * 折点斜接系数 = 1/cos(θ/2)（θ 为转角）。
   *
   * 断面方向用的是角平分线，如果只按半宽 h 沿平分线偏移，90° 弯的外缘会
   * 内缩到 h·cos(θ/2) = 0.71h（欠切 29%，14.6m 宽的路少掉 2.1m），
   * 内缘则越过交点、自己和自己交叉 → 外角被削平、内角冒尖刺。
   * 真正的斜接要偏 h/cos(θ/2)，所以每个折点带一个系数，直段为 1。
   */
  m?: number;
}

/** 线性重采样：一次遍历，不做 atArc */
function resample(pts: V2[], step: number): { p: V2[]; s: number[] } {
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
    if (dist(out[out.length - 1], b) > 1e-6) {
      out.push(b);
      ss.push(acc);
    }
  }
  return { p: out, s: ss };
}

/**
 * 一条 seg 的断面序列（含两端弦）。
 * 首末断面直接取路口层的弦，位置的宽度都强制同步。
 */
export function sectionsOf(topo: Topo, seg: Seg, mA: Mouth3, mB: Mouth3, step = 2): Sec3[] {
  // 弦 A 挂在腿的哪一端，决定中心线从哪头起算：
  // 腿 end===0 的节点在 seg.pts[0]，end===1 的在末尾 —— 后者要把折线翻过来，
  // 让 pts[0] 正好是 A 端的节点端（弦本身不用换，mA 就是 A）。
  const pts0 = mA.leg.end === 1 ? [...seg.pts].reverse() : seg.pts;
  const a = Math.max(0, mA.d);
  const b = Math.max(0, mB.d);
  const bDir0: V2 = [-mB.dir[0], -mB.dir[1]];
  if (seg.len - a - b < 0.25) {
    // 两端的口加起来已经比这段还长（短段被两个路口同时咬住）。
    // trimPolyline 在 a+b>len 时会返回垃圾，这里不再裁：直接用两条弦
    // 拉一个四边形，两端仍然与路口面逐点重合（水密优先，形状交给路口面）。
    if (dist(mA.pc, mB.pc) < 0.05) return [];
    return [
      { p: mA.pc, dir: mA.dir, hL: mA.half.L, hR: mA.half.R, s: 0 },
      { p: mB.pc, dir: bDir0, hL: mB.half.L, hR: mB.half.R, s: seg.len },
    ];
  }
  const raw0 = trimPolyline(pts0, a, b);
  if (raw0.length < 2) return [];
  // 稀疏 OSM 点先做 Chaikin 平滑，再倒圆角：否则 85° 硬折角在远处就是一根折线
  const raw1 = chaikin(raw0, 2);
  // 直角弯先倒圆角：城市路口的街角是有路缘半径的，把折点直接当尖角铺出来
  // 会外角被削平、内角冒毛刺，虚线也会在角上挤成一堆
  const raw = filletPolyline(raw1, seg.w / 2);

  const rs = resample(raw, step);
  const pts: V2[] = [];
  const sv: number[] = [];
  for (let i = 0; i < rs.p.length; i++) {
    if (pts.length && dist(pts[pts.length - 1], rs.p[i]) < 0.02) continue;
    pts.push(rs.p[i]);
    sv.push(rs.s[i]);
  }
  if (pts.length < 2) return [];

  // 端点钉在弦中点上：弦位置是路口层的唯一真值
  pts[0] = mA.pc;
  pts[pts.length - 1] = mB.pc;

  // 弦的 dir 是「从节点指向路段内部」，在尾端与行进方向相反 —— 必须取反，
  // 否则尾断面左右缘石互换、多边形自交成细针（fill 只剩一条缝）。
  const bDir: V2 = [-mB.dir[0], -mB.dir[1]];

  // 去掉「探到弦外面」的点：路口处折角会让首段方向反转，
  // 偏移后两侧边界互换、多边形自交成蝴蝶结。
  while (pts.length > 3 && (pts[1][0] - pts[0][0]) * mA.dir[0] + (pts[1][1] - pts[0][1]) * mA.dir[1] < 0.05) {
    pts.splice(1, 1);
    sv.splice(1, 1);
  }
  while (pts.length > 3) {
    const n = pts.length;
    if ((pts[n - 1][0] - pts[n - 2][0]) * bDir[0] + (pts[n - 1][1] - pts[n - 2][1]) * bDir[1] < 0.05) {
      pts.splice(n - 2, 1);
      sv.splice(n - 2, 1);
    } else break;
  }
  if (pts.length < 2) return [];

  const prof = profiles3(topo).get(seg.id);
  const out: Sec3[] = [];
  for (let i = 0; i < pts.length; i++) {
    let dir: V2;
    let m = 1;
    if (i === 0) dir = mA.dir;
    else if (i === pts.length - 1) dir = bDir;
    else {
      const d0 = sub(pts[i], pts[i - 1]);
      const d1 = sub(pts[i + 1], pts[i]);
      dir = norm([d0[0] + d1[0], d0[1] + d1[1]]);
      if (!dir[0] && !dir[1]) dir = norm(d1);
      // |d0n + d1n| = 2cos(θ/2) → 1/cos(θ/2) = 2/|d0n+d1n|
      const l0 = Math.hypot(d0[0], d0[1]);
      const l1 = Math.hypot(d1[0], d1[1]);
      if (l0 > 1e-6 && l1 > 1e-6) {
        const ux = d0[0] / l0 + d1[0] / l1;
        const uz = d0[1] / l0 + d1[1] / l1;
        const ul = Math.hypot(ux, uz);
        if (ul > 0.15) m = Math.min(2.4, Math.max(1, 2 / ul));
      }
    }
    const half = prof ? halfAt(prof, Math.min(prof.len, a + sv[i])) : { L: seg.w / 2, R: seg.w / 2 };
    out.push({
      p: pts[i],
      dir,
      hL: i === 0 ? mA.half.L : i === pts.length - 1 ? mB.half.L : half.L,
      hR: i === 0 ? mA.half.R : i === pts.length - 1 ? mB.half.R : half.R,
      s: sv[i],
      m,
    });
  }
  // 首末断面用弦端点覆盖（offset 的数值误差也一并消掉）
  out[0].p = mA.pc;
  out[out.length - 1].p = mB.pc;
  return out;
}

/**
 * Chaikin 平滑：把稀疏 OSM 点连出来的硬折角削成连续折线。
 *
 * 村道/匝道在 OSM 里常常 5 个点跨 260m，中间一个 85° 折角、两侧直段 86m/21m
 * （东进大道→肇庆大道 交接点旁 18463 实测）。`filletPolyline` 只按路宽倒角
 * （半径 3.3m），百米外看还是一根折线。Chaikin 两次迭代把 5 点变 17 点，
 * 折角拆成几段 20~30° 的缓弯，端点保持不动（路口弦仍由 `sectionsOf` 钉住）。
 */
function chaikin(pts: V2[], iter = 2): V2[] {
  let cur = pts;
  for (let k = 0; k < iter; k++) {
    if (cur.length < 3) return cur;
    const out: V2[] = [cur[0]];
    for (let i = 0; i + 1 < cur.length; i++) {
      const a = cur[i];
      const b = cur[i + 1];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    out.push(cur[cur.length - 1]);
    cur = out;
  }
  return cur;
}

/** 折线倒圆角：把每个 >20° 的折点换成一段与两侧相切的圆弧（半径随路宽） */
function filletPolyline(pts: V2[], half: number): V2[] {
  if (pts.length < 3) return pts;
  const out: V2[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const dx0 = b[0] - a[0];
    const dz0 = b[1] - a[1];
    const dx1 = c[0] - b[0];
    const dz1 = c[1] - b[1];
    const l0 = Math.hypot(dx0, dz0);
    const l1 = Math.hypot(dx1, dz1);
    if (l0 < 1 || l1 < 1) {
      out.push(b);
      continue;
    }
    const u0: V2 = [dx0 / l0, dz0 / l0];
    const u1: V2 = [dx1 / l1, dz1 / l1];
    const dot = Math.max(-1, Math.min(1, u0[0] * u1[0] + u0[1] * u1[1]));
    const th = Math.acos(dot); // 转角
    if (th < 0.35) {
      out.push(b);
      continue;
    }
    const Rdes = Math.min(14, Math.max(3.5, 2 + half * 0.55));
    let t = Rdes * Math.tan(th / 2);
    const tmax = 0.45 * Math.min(l0, l1);
    if (t > tmax) t = tmax;
    if (t < 0.4) {
      out.push(b);
      continue;
    }
    const R = t / Math.tan(th / 2);
    const p0: V2 = [b[0] - u0[0] * t, b[1] - u0[1] * t];
    const p1: V2 = [b[0] + u1[0] * t, b[1] + u1[1] * t];
    // 角平分线指向转角内侧
    const bx = u1[0] - u0[0];
    const bz = u1[1] - u0[1];
    const bl = Math.hypot(bx, bz);
    if (bl < 1e-6) {
      out.push(b);
      continue;
    }
    const dO = R / Math.sin(th / 2);
    const O: V2 = [b[0] + (bx / bl) * dO, b[1] + (bz / bl) * dO];
    let a0 = Math.atan2(p0[1] - O[1], p0[0] - O[0]);
    let a1 = Math.atan2(p1[1] - O[1], p1[0] - O[0]);
    let sw = a1 - a0;
    while (sw > Math.PI) sw -= Math.PI * 2;
    while (sw < -Math.PI) sw += Math.PI * 2;
    const steps = Math.max(2, Math.ceil(Math.abs(sw) * R / 1.2));
    for (let k = 0; k <= steps; k++) {
      const ang = a0 + (sw * k) / steps;
      out.push([O[0] + Math.cos(ang) * R, O[1] + Math.sin(ang) * R]);
    }
  }
  out.push(pts[pts.length - 1]);
  // 去掉倒角后可能出现的重复点
  const clean: V2[] = [out[0]];
  for (const p of out) if (dist(clean[clean.length - 1], p) > 0.05) clean.push(p);
  return clean;
}

/** 断面 → 左右缘石点（折点按 m 斜接，直段 m=1） */
export function edgesOf(s: Sec3): { L: V2; R: V2 } {
  const n = left(s.dir);
  const m = s.m ?? 1;
  return {
    L: [s.p[0] + n[0] * s.hL * m, s.p[1] + n[1] * s.hL * m],
    R: [s.p[0] - n[0] * s.hR * m, s.p[1] - n[1] * s.hR * m],
  };
}

/** 断面切成 ≤maxLen 的块（块间共用断面点，切口仍然水密） */
export function chunkRanges(secs: Sec3[], maxLen = 150): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  while (i < secs.length - 1) {
    let j = i + 1;
    while (j < secs.length - 1 && secs[j].s - secs[i].s < maxLen) j++;
    out.push([i, j]);
    i = j;
  }
  return out;
}

/** 路面带（每块一个多边形） */
export function ribbonChunks(secs: Sec3[], maxLen = 150): V2[][] {
  if (secs.length < 2) return [];
  const L: V2[] = [];
  const R: V2[] = [];
  for (const s of secs) {
    const e = edgesOf(s);
    L.push(e.L);
    R.push(e.R);
  }
  const out: V2[][] = [];
  for (const [i, j] of chunkRanges(secs, maxLen)) {
    const poly: V2[] = [];
    for (let k = i; k <= j; k++) poly.push(L[k]);
    for (let k = j; k >= i; k--) poly.push(R[k]);
    if (poly.length >= 4) out.push(ccw(poly));
  }
  return out;
}

/** 人行道带：从缘石向外 WALK_W，两端正好停在断面弦上（与路口转角带对接） */
export function walkChunks(secs: Sec3[], side: 1 | -1, maxLen = 150): V2[][] {
  if (secs.length < 2) return [];
  const inner: V2[] = [];
  const outer: V2[] = [];
  for (const s of secs) {
    const n = left(s.dir);
    const m = s.m ?? 1;
    const h = (side > 0 ? s.hL : s.hR) * m;
    const base: V2 = [s.p[0] + n[0] * side * h, s.p[1] + n[1] * side * h];
    inner.push(base);
    outer.push([base[0] + n[0] * side * WALK_W, base[1] + n[1] * side * WALK_W]);
  }
  const out: V2[][] = [];
  for (const [i, j] of chunkRanges(secs, maxLen)) {
    const poly: V2[] = [];
    for (let k = i; k <= j; k++) poly.push(outer[k]);
    for (let k = j; k >= i; k--) poly.push(inner[k]);
    if (poly.length >= 4) out.push(ccw(poly));
  }
  return out;
}

/** 一条腿沿线切片（标线的矩形块用） */
export function sliceOf(secs: Sec3[], s0: number, s1: number): Sec3[] {
  const out: Sec3[] = [];
  for (const s of secs) if (s.s >= s0 && s.s <= s1) out.push(s);
  return out;
}

export const ribbonLen = (secs: Sec3[]): number => (secs.length ? secs[secs.length - 1].s - secs[0].s : 0);
export const polyLength = polyLen;

export type { Leg };

