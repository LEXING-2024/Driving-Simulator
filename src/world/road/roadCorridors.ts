import type { Geo } from '../geo';
import type { Tokens } from '../types';
import { clamp } from '../../core/math';
import { ROAD_LIFT } from './roadSpec';

/**
 * 同一路名的并行走廊（主路/辅路、双幅分离式道路）做高程均衡。
 * 只依赖 token 几何与高程，不读写 RoadNetwork 的其他状态，可独立回归。
 */
export function equalizeCorridorElevations(tokens: Tokens[], geo: Geo): void {
  const normName = (t: Tokens) =>
    (t.n || '')
      .replace(/(辅路|辅道|辅线|辅助路|匝道|连接线|引道|高架|地面道路)$/g, '')
      .trim() || `@${t.c}`;
  const groups = new Map<string, Tokens[]>();
  for (const t of tokens) {
    if (t.b || t.u || t.ra || t.uturn || t.p.length < 2 || t.w < 3) continue;
    if (!/^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|.*_link)$/.test(t.c)) continue;
    const k = normName(t);
    const arr = groups.get(k);
    if (arr) arr.push(t);
    else groups.set(k, [t]);
  }
  const parent = new Map<Tokens, Tokens>();
  const find = (x: Tokens): Tokens => {
    let r = x;
    while (parent.get(r) && parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) && parent.get(x) !== x) {
      const n = parent.get(x)!;
      parent.set(x, r);
      x = n;
    }
    return r;
  };
  const pairs: [Tokens, Tokens][] = [];
  const stationsCache = new Map<Tokens, number[]>();
  const stations = (t: Tokens) => {
    let s = stationsCache.get(t);
    if (!s) {
      s = [0];
      for (let i = 1; i < t.p.length; i++) s.push(s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
      stationsCache.set(t, s);
    }
    return s;
  };
  const nearest = (t: Tokens, x: number, z: number) => {
    const s = stations(t);
    let best = { d: Infinity, y: 0, s: 0 };
    for (let i = 0; i < t.p.length - 1; i++) {
      const ax = t.p[i][0], az = t.p[i][1];
      const bx = t.p[i + 1][0], bz = t.p[i + 1][1];
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz || 1;
      let u = ((x - ax) * dx + (z - az) * dz) / l2;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u));
      if (d < best.d) {
        best = {
          d,
          y: (t.elev[i] ?? 0) + ((t.elev[i + 1] ?? 0) - (t.elev[i] ?? 0)) * u,
          s: s[i] + (s[i + 1] - s[i]) * u,
        };
      }
    }
    return best;
  };
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i], B = list[j];
        if ((A.layer ?? 0) !== (B.layer ?? 0)) continue;
        if (Math.abs(A.w - B.w) > 20) continue;
        // 双向分离式道路的两幅（各 14.6m、中间 7m 绿化带，中心距 22~32m）也是
        // “同一水平面”。旧写法只给 (wA+wB)/2+12 的横向窗，东进大道 22.5m 的两幅
        // 能进来，但 10875/10876 的 31.6m 进不来，于是同一条路仍差 1~3m。
        // 只对「同等级 + 同宽度 + 都是单行幅」放宽到 +22，避免把独立辅路/匝道拉进来。
        const dual = A.o === 1 && B.o === 1 && A.c === B.c && Math.abs(A.w - B.w) <= 2.5;
        const pad = dual ? 22 : 12;
        const gap = (A.w + B.w) / 2 + pad;
        if (A.bb && B.bb) {
          if (A.bb[2] < B.bb[0] - gap || B.bb[2] < A.bb[0] - gap) continue;
          if (A.bb[3] < B.bb[1] - gap || B.bb[3] < A.bb[1] - gap) continue;
        }
        let ax = A.p[A.p.length - 1][0] - A.p[0][0];
        let az = A.p[A.p.length - 1][1] - A.p[0][1];
        let bx = B.p[B.p.length - 1][0] - B.p[0][0];
        let bz = B.p[B.p.length - 1][1] - B.p[0][1];
        const al = Math.hypot(ax, az) || 1, bl = Math.hypot(bx, bz) || 1;
        ax /= al; az /= al; bx /= bl; bz /= bl;
        if (Math.abs(ax * bx + az * bz) < 0.86) continue;
        // 沿 A 均匀取 9 点量到 B 的垂距，取中位数（只取最近点对会被端头汇入误导）。
        const ds: number[] = [];
        for (let k = 0; k <= 8; k++) {
          const idx = Math.round((k / 8) * (A.p.length - 1));
          ds.push(nearest(B, A.p[idx][0], A.p[idx][1]).d);
        }
        ds.sort((p, q) => p - q);
        const dmed = ds[Math.floor(ds.length / 2)];
        if (dmed < 1.5 || dmed > gap) continue;
        // 纵向重叠 > 50m
        const ox = B.p[0][0], oz = B.p[0][1];
        const proj = (px: number, pz: number) => (px - ox) * bx + (pz - oz) * bz;
        const a0 = proj(A.p[0][0], A.p[0][1]);
        const a1 = proj(A.p[A.p.length - 1][0], A.p[A.p.length - 1][1]);
        const ov = Math.min(Math.max(a0, a1), bl) - Math.max(Math.min(a0, a1), 0);
        if (ov < 50) continue;
        pairs.push([A, B]);
        const ra = find(A), rb = find(B);
        if (ra !== rb) parent.set(ra, rb);
      }
    }
  }
  if (!pairs.length) return;
  const applyShift = (t: Tokens, lo: number, hi: number, delta: number, ramp: number) => {
    if (Math.abs(delta) < 1e-4 || !t.elev || t.elev.length !== t.p.length) return;
    const s = stations(t);
    const rp = Math.max(1, ramp);
    for (let i = 0; i < t.p.length; i++) {
      if (s[i] < lo || s[i] > hi) continue;
      const w = Math.min(1, (s[i] - lo) / rp, (hi - s[i]) / rp);
      t.elev[i] += delta * Math.max(0, w);
    }
  };
  let applied = 0;
  for (let pass = 0; pass < 3; pass++) {
    for (const [A, B] of pairs) {
      const dual = A.o === 1 && B.o === 1 && A.c === B.c && Math.abs(A.w - B.w) <= 2.5;
      const reach = (A.w + B.w) / 2 + (dual ? 22 : 12);
      const sA = stations(A);
      const dy: { i: number; v: number; s: number }[] = [];
      for (let i = 0; i < A.p.length; i++) {
        const q = nearest(B, A.p[i][0], A.p[i][1]);
        if (q.d <= reach) dy.push({ i, v: (A.elev[i] ?? 0) - q.y, s: sA[i] });
      }
      if (dy.length < 3) continue;
      const med = dy.map((x) => x.v).sort((a, b) => a - b)[Math.floor(dy.length / 2)];
      if (Math.abs(med) < 0.03) continue;
      // 只均衡“同一水平面”的主辅路。相差几米以上的是高架/匝道/立交上下层，
      // 硬拉会把整条引道拽下来（东进大道 30m 高差段就是这种）。
      // 对向单行幅放宽到 4m：大冲 7548/10118 实测 2.82m、8930/8932 桥面 2.62m。
      const maxMed = dual ? 4.0 : 2.5;
      if (Math.abs(med) > maxMed) continue;
      const span = Math.max(1, dy[dy.length - 1].s - dy[0].s);
      const shift = clamp(med, -span * 0.02, span * 0.02) * 0.5;
      const ramp = clamp(Math.abs(shift) / 0.02, 12, 60);
      // med = A - B。A 高时要把 A 往下、B 往上，符号不能写反：旧写法 A += shift、
      // B -= shift 会把两幅越推越远（每遍把差距放大一倍），这正是同水平双幅
      // 反复修不平的根因。
      applyShift(A, dy[0].s, dy[dy.length - 1].s, -shift, ramp);
      // B 只动与 A 重叠的那一段
      const sB = stations(B);
      let loB = Infinity, hiB = -Infinity;
      for (let i = 0; i < B.p.length; i++) {
        if (nearest(A, B.p[i][0], B.p[i][1]).d <= reach) {
          loB = Math.min(loB, sB[i]);
          hiB = Math.max(hiB, sB[i]);
        }
      }
      if (Number.isFinite(loB) && hiB > loB) applyShift(B, loB, hiB, shift, ramp);
      applied++;
    }
  }
  // 标高变了，填挖分类要跟着重算（护栏/桥墩/挡墙都读 t.fill）。
  for (const t of tokens) {
    if (!t.elev || t.elev.length !== t.p.length) continue;
    if (/^(footway|pedestrian|path|steps|cycleway)$/.test(t.c)) continue;
    let mx = 0;
    for (let i = 0; i < t.p.length; i++) {
      const g = geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT;
      const d = t.elev[i] - g;
      if (d > mx) mx = d;
    }
    t.fill = mx;
  }
  console.info(`[roads] 走廊高程均衡 ${applied}/${pairs.length} 对`);
}
