/**
 * 路口面：由拓扑腿集合求「各腿矩形的并集」，再提外轮廓。
 *
 * 为什么不用凸包：`plateOutline()` 是把各进口嘴角点连成凸包。凸包对
 * 三岔/五岔/斜交/双幅一律取最外包围，会把路口的凹角、双幅中间的绿化带、
 * 相邻两条腿之间的大片空地全部圈进铺装里 —— 实测就是一块又大又斜的灰补丁，
 * 边界和 ribbon 对不上，只能靠 +0.06m 抬高硬盖在车道线上。
 *
 * 并集的边界与各条 ribbon 的外边**同源**（都来自 leg.w / 2），所以铺上去
 * 和路面对得齐，不需要外扩、不需要抬高，路口中心那块"本来就没有车道线"的
 * 区域才是真正露出来的部分。
 *
 * 坐标一律世界米制（与 world.json 同一套投影），y 由调用方给。
 */

import type { TopoNodeFlag } from './roadTopology';

export interface JunctionFace {
  /** 外轮廓（世界坐标，[x,z]，逆时针） */
  p: number[][];
  /** 面内最宽腿的宽度，供上层算半径/UV */
  w: number;
  /** 面积（m²），用于剔除退化的面 */
  area: number;
}

const STEP = 0.5; // 栅格精度（m）。0.5 足够贴合 0.1m 级的 OSM 坐标
const SIMPLIFY = 0.35; // 轮廓简化容差（m），去掉栅格锯齿

/**
 * 腿参数：把 sin/cos 与半宽提前算好。
 *
 * 旧写法在 `inLegRect` 里逐格调 `Math.sin/Math.cos`，20k 节点 × 约 1 万格 × 2.5 腿
 * ≈ 5 亿次三角函数，冷启动会整段卡死（2026-12-04 实测 >211s 未就绪）。
 * 这里预计算 + 轴对齐 bbox 剪枝，逐格只剩几次乘法。
 */
interface LegParam {
  dx: number;
  dz: number;
  hl: number;
}

/** 点是否在「以 (0,0) 为起点、沿 bearing 延伸 len、半宽 hl」的矩形内（无三角函数）。 */
function inLegRect(px: number, pz: number, g: LegParam, len: number): boolean {
  const along = px * g.dx + pz * g.dz;
  if (along < -0.6 || along > len) return false;
  const lat = px * -g.dz + pz * g.dx;
  return lat >= -g.hl && lat <= g.hl;
}

/**
 * 生成一个路口的面。
 * @param node 拓扑节点（含 legs）
 * @param maxLen 腿延伸长度上限（m），默认按最宽腿自动取
 * @param minR 中心圆盘半径下限（m），保证窄路口中心也连续
 */
export function junctionFace(node: TopoNodeFlag, maxLen?: number, minR = 3.2): JunctionFace | null {
  const legs = node.legs;
  if (!legs.length) return null;

  let maxW = 0;
  for (const l of legs) maxW = Math.max(maxW, l.w);
  // 腿延伸长度：至少盖住最宽腿的一半再放 8m，但不超过 26m（再长会侵入邻路口）
  const len = maxLen ?? Math.min(26, Math.max(12, maxW / 2 + 8));
  const half = Math.max(maxW / 2 + 2, minR);
  const R = len + half;

  // 栅格：局部坐标以节点为原点，覆盖 ±R
  const n = Math.ceil((R * 2) / STEP) + 1;
  const inside = new Uint8Array(n * n);
  const ox = -R;
  const oz = -R;
  // bbox 转格号：下界 floor / 上界 ceil，宁可多扫一圈也不能漏（浮点 R 未必是 STEP 整数倍）
  const gi0 = (x: number) => Math.max(0, Math.floor((x - ox) / STEP));
  const gi1 = (x: number) => Math.min(n - 1, Math.ceil((x - ox) / STEP));
  const gj0 = (z: number) => Math.max(0, Math.floor((z - oz) / STEP));
  const gj1 = (z: number) => Math.min(n - 1, Math.ceil((z - oz) / STEP));

  // 中心圆盘：只扫它自己的 bbox
  {
    const i0 = gi0(-minR);
    const i1 = gi1(minR);
    const j0 = gj0(-minR);
    const j1 = gj1(minR);
    const rr = minR * minR;
    for (let j = j0; j <= j1; j++) {
      const pz = oz + j * STEP;
      const row = j * n;
      for (let i = i0; i <= i1; i++) {
        const px = ox + i * STEP;
        if (px * px + pz * pz <= rr) inside[row + i] = 1;
      }
    }
  }

  // 每条腿：预计算参数 + 只在该腿矩形的 bbox 内逐格判断
  for (const leg of legs) {
    const g: LegParam = {
      dx: Math.sin(leg.bearing),
      dz: -Math.cos(leg.bearing),
      hl: leg.w / 2 + 0.05,
    };
    // 矩形四角（局部坐标）：a ∈ [-0.6, len]，b ∈ [-hl, hl]
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const a of [-0.6, len]) {
      for (const b of [-g.hl, g.hl]) {
        const cx = a * g.dx + b * -g.dz;
        const cz = a * g.dz + b * g.dx;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cz < minZ) minZ = cz;
        if (cz > maxZ) maxZ = cz;
      }
    }
    const i0 = gi0(minX);
    const i1 = gi1(maxX);
    const j0 = gj0(minZ);
    const j1 = gj1(maxZ);
    if (i1 < i0 || j1 < j0) continue;
    for (let j = j0; j <= j1; j++) {
      const pz = oz + j * STEP;
      const row = j * n;
      for (let i = i0; i <= i1; i++) {
        if (inside[row + i]) continue;
        if (inLegRect(ox + i * STEP, pz, g, len)) inside[row + i] = 1;
      }
    }
  }

  // marching squares：提取 0/1 边界线段，再串成闭合环
  const segs: [number, number, number, number][] = [];
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= n || j >= n ? 0 : inside[j * n + i]);
  const wx = (i: number) => ox + i * STEP;
  const wz = (j: number) => oz + j * STEP;

  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = at(i, j);
      const b = at(i + 1, j);
      const c = at(i + 1, j + 1);
      const d = at(i, j + 1);
      const idx = a | (b << 1) | (c << 2) | (d << 3);
      if (idx === 0 || idx === 15) continue;
      // 四条边上的插值点（0.5 格中点足够，不做线性插值以免锯齿）
      const top: [number, number] = [wx(i) + STEP / 2, wz(j)];
      const right: [number, number] = [wx(i + 1), wz(j) + STEP / 2];
      const bottom: [number, number] = [wx(i) + STEP / 2, wz(j + 1)];
      const left: [number, number] = [wx(i), wz(j) + STEP / 2];
      const push = (p: [number, number], q: [number, number]) => segs.push([p[0], p[1], q[0], q[1]]);
      switch (idx) {
        case 1: case 14: push(left, top); break;
        case 2: case 13: push(top, right); break;
        case 3: case 12: push(left, right); break;
        case 4: case 11: push(right, bottom); break;
        case 6: case 9: push(top, bottom); break;
        case 7: case 8: push(left, bottom); break;
        case 5: push(left, top); push(right, bottom); break;
        case 10: push(top, right); push(left, bottom); break;
        default: break;
      }
    }
  }
  if (!segs.length) return null;

  // 把线段串成环。
  // **必须无向遍历**：marching squares 的 case 表里，包围内部的方向并不统一
  // （case 1 是 left→top，case 2 是 top→right），按「终点找下一条的起点」串一定断。
  // 这里每条线段两端都注册进 adj，走的时候先判断当前端点接的是哪一端，再取另一端。
  const key = (x: number, z: number) => `${Math.round(x * 20)}_${Math.round(z * 20)}`;
  const adj = new Map<string, number[]>();
  for (let i = 0; i < segs.length; i++) {
    const [x1, z1, x2, z2] = segs[i];
    for (const k of [key(x1, z1), key(x2, z2)]) {
      const arr = adj.get(k);
      if (arr) arr.push(i);
      else adj.set(k, [i]);
    }
  }
  const used = new Uint8Array(segs.length);
  let best: number[][] = [];
  let bestArea = 0;
  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue;
    const [sx1, sz1, sx2, sz2] = segs[s];
    const ring: number[][] = [
      [sx1, sz1],
      [sx2, sz2],
    ];
    used[s] = 1;
    let cx = sx2;
    let cz = sz2;
    const startK = key(sx1, sz1);
    let closed = false;
    for (let guard = 0; guard < segs.length + 4; guard++) {
      if (key(cx, cz) === startK) {
        closed = true;
        break;
      }
      const cand = adj.get(key(cx, cz)) || [];
      let next = -1;
      for (const c of cand) {
        if (!used[c]) {
          next = c;
          break;
        }
      }
      if (next < 0) break;
      used[next] = 1;
      const [x1, z1, x2, z2] = segs[next];
      if (key(x1, z1) === key(cx, cz)) {
        cx = x2;
        cz = z2;
      } else {
        cx = x1;
        cz = z1;
      }
      ring.push([cx, cz]);
    }
    if (!closed || ring.length < 5) continue;
    ring.pop(); // 去掉与起点重复的末点
    // 面积（鞋带）
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      area += p[0] * q[1] - q[0] * p[1];
    }
    area = Math.abs(area) / 2;
    if (area > bestArea) {
      bestArea = area;
      best = ring;
    }
  }
  if (!best.length || bestArea < 4) return null;

  // Douglas-Peucker 简化
  const simp = simplify(best, SIMPLIFY);
  if (simp.length < 3) return null;
  // 转到世界坐标，保留 1 位小数
  const p = simp.map(([x, z]) => [+(node.x + x).toFixed(1), +(node.z + z).toFixed(1)]);
  return { p, w: maxW, area: bestArea };
}

/** 点到线段距离 */
function distSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const L2 = dx * dx + dz * dz;
  if (L2 < 1e-9) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function simplify(pts: number[][], tol: number): number[][] {
  if (pts.length <= 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distSeg(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx > 0 && maxD > tol) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: number[][] = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}
