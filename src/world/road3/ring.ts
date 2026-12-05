/**
 * road2 · 环岛几何。
 *
 * 环岛的三个量不再用 bbox 近似：
 *   - 环心 = 环上节点（entryOf === id）的质心
 *   - 环半径 = 节点到质心的中位距离（中位数比平均更抗单点噪声）
 *   - 铺面 = 以该圆心/半径生成的环带
 * bbox 半宽在非正圆环岛上会把圆心带偏，中央岛就画成鸡蛋形。
 */
import type { Topo } from './topo';
import type { TopoRoundabout } from '../road/roadTopology';

export interface RingMetrics {
  cx: number;
  cz: number;
  R: number;
  w: number;
}

export function ringMetrics(topo: Topo, rb: TopoRoundabout): RingMetrics {
  const pts: [number, number][] = [];
  for (const nd of topo.nodes) if (nd.entryOf === rb.id) pts.push([nd.x, nd.z]);
  if (pts.length < 3) return { cx: rb.center[0], cz: rb.center[1], R: rb.radius, w: Math.max(3.2, rb.ringWidth) };
  let cx = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cz += p[1];
  }
  cx /= pts.length;
  cz /= pts.length;
  const ds = pts.map((p) => Math.hypot(p[0] - cx, p[1] - cz)).sort((a, b) => a - b);
  const R = ds[Math.floor(ds.length / 2)] || rb.radius;
  return { cx, cz, R, w: Math.max(3.2, rb.ringWidth) };
}

/**
 * 进口中心线：直线 → 与环道外圆相切的二次贝塞尔 → 沿环的短切线段。
 * dir 是进口腿从节点向外的方向，c/R 是环心与环道中线半径。
 * 返回折线（从进口端到切点之后），不做带宽。
 */
export function ringEntryPath(
  from: [number, number],
  dir: [number, number],
  c: [number, number],
  R: number,
  w: number,
  inward: boolean
): [number, number][] {
  const rOut = R + w / 2;
  // 射线与环道外圆求交
  const ox = from[0] - c[0];
  const oz = from[1] - c[1];
  const b = ox * dir[0] + oz * dir[1];
  const cc = ox * ox + oz * oz - rOut * rOut;
  const disc = b * b - cc;
  if (disc <= 0) return [];
  const t = -b - Math.sqrt(disc);
  if (t <= 0) return [];
  const hit: [number, number] = [from[0] + dir[0] * t, from[1] + dir[1] * t];

  // 切向：绕环方向（右侧通行时进口逆时针进环）
  const nx = hit[0] - c[0];
  const nz = hit[1] - c[1];
  const nl = Math.hypot(nx, nz) || 1;
  const tx = (inward ? -nz : nz) / nl;
  const tz = (inward ? nx : -nx) / nl;
  const run = Math.min(16, Math.max(8, R * 0.35));
  const blend = Math.min(14, Math.max(6, t * 0.45));
  const p0: [number, number] = [hit[0] - dir[0] * blend, hit[1] - dir[1] * blend];
  const p2: [number, number] = [hit[0] + tx * 6, hit[1] + tz * 6];
  const out: [number, number][] = [];
  for (let i = 0; i <= 10; i++) {
    const s = i / 10;
    const m = 1 - s;
    out.push([
      p0[0] * m * m + 2 * hit[0] * m * s + p2[0] * s * s,
      p0[1] * m * m + 2 * hit[1] * m * s + p2[1] * s * s,
    ]);
  }
  for (let i = 1; i <= 6; i++) {
    const a = (i / 6) * run;
    out.push([p2[0] + tx * a, p2[1] + tz * a]);
  }
  return out;
}
