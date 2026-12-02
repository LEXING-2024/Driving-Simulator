import { clamp } from '../../core/math';
import { lineIntersect } from './roadGeometry';

export interface CornerArm {
  x: number;
  z: number;
  width: number;
  bearing: number;
}

/**
 * 路口转角的唯一几何来源：每个相邻进口对之间的 1/4 圆沥青 + 外侧 1.8m 人行道。
 * `buildJunctionInfo` 用它生成路口实体边界，斑马线避让、铺面与缘石都由这份边界推导。
 */
export function cornerSolids(
  jx: number,
  jz: number,
  os: readonly CornerArm[]
): { road: number[][][]; walk: number[][][] } {
  const road: number[][][] = [];
  const walk: number[][][] = [];
  if (os.length < 3) return { road, walk };
  const n = os.length;
  for (let i = 0; i < n; i++) {
    const A = os[i];
    const B = os[(i + 1) % n];
    let da = B.bearing - A.bearing;
    while (da <= -Math.PI) da += Math.PI * 2;
    while (da > Math.PI) da -= Math.PI * 2;
    // T 字/十字的相邻进口近似垂直；几乎共线或折返的“相邻”不补角。
    if (Math.abs(da) < 0.45 || Math.abs(da) > 2.7) continue;
    const uAx = Math.sin(A.bearing), uAz = -Math.cos(A.bearing);
    const uBx = Math.sin(B.bearing), uBz = -Math.cos(B.bearing);
    const nAx = -uAz, nAz = uAx;
    const nBx = -uBz, nBz = uBx;
    // 取朝向对方的那一侧路缘：A 的右缘若背向 B，就换左缘。
    const sA = ((B.x - A.x) * nAx + (B.z - A.z) * nAz) >= 0 ? 1 : -1;
    const sB = ((A.x - B.x) * nBx + (A.z - B.z) * nBz) >= 0 ? 1 : -1;
    const C = lineIntersect(
      A.x + nAx * sA * (A.width / 2), A.z + nAz * sA * (A.width / 2), uAx, uAz,
      B.x + nBx * sB * (B.width / 2), B.z + nBz * sB * (B.width / 2), uBx, uBz
    );
    if (!C) continue;
    if (Math.hypot(C[0] - jx, C[1] - jz) > 48) continue;
    // 缘石半径按相交道路宽度取 4.5~7.5m（主干路取上限，支路取下限）。
    const r = clamp(Math.min(A.width, B.width) * 0.45, 4.5, 7.5);
    // 从 C 沿各自路缘指向进口外侧（远离路口中心）。
    let dAx = uAx, dAz = uAz;
    if ((A.x - C[0]) * dAx + (A.z - C[1]) * dAz < 0) { dAx = -dAx; dAz = -dAz; }
    let dBx = uBx, dBz = uBz;
    if ((B.x - C[0]) * dBx + (B.z - C[1]) * dBz < 0) { dBx = -dBx; dBz = -dBz; }
    const P1: [number, number] = [C[0] + dAx * r, C[1] + dAz * r];
    const P2: [number, number] = [C[0] + dBx * r, C[1] + dBz * r];
    const a1 = Math.atan2(P1[1] - C[1], P1[0] - C[0]);
    const a2 = Math.atan2(P2[1] - C[1], P2[0] - C[0]);
    let sweep = a2 - a1;
    while (sweep <= -Math.PI) sweep += Math.PI * 2;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    const steps = Math.max(5, Math.ceil((Math.abs(sweep) * r) / 1.2));
    const arc: number[][] = [];
    for (let k = 0; k <= steps; k++) {
      const ang = a1 + (sweep * k) / steps;
      arc.push([C[0] + Math.cos(ang) * r, C[1] + Math.sin(ang) * r]);
    }
    road.push([[C[0], C[1]], ...arc]);
    const outer = arc.map(([px, pz]) => {
      const dx = px - C[0], dz = pz - C[1];
      const dl = Math.hypot(dx, dz) || 1;
      return [px + (dx / dl) * 1.8, pz + (dz / dl) * 1.8];
    });
    for (let k = 0; k < arc.length - 1; k++) walk.push([arc[k], outer[k], outer[k + 1], arc[k + 1]]);
  }
  return { road, walk };
}

/**
 * 二次贝塞尔转角人行道（`C` 与弧之间那一小块）的唯一几何来源。
 *
 * 两处共用：`addJunctionCorners` 画它、`buildJunctionInfo` 用它做斑马线避让边界。
 * 任何转角形态的调整只改这里，别在别处再写一套 `P1/P2 + 贝塞尔`。
 */
export function cornerBezierSolids(
  jx: number,
  jz: number,
  os: readonly CornerArm[],
  synthetic?: boolean
): number[][][] {
  const out: number[][][] = [];
  if (os.length < 3) return out;
  const n = os.length;
  for (let i = 0; i < n; i++) {
    const A = os[i];
    const B = os[(i + 1) % n];
    let da = B.bearing - A.bearing;
    while (da <= -Math.PI) da += Math.PI * 2;
    while (da > Math.PI) da -= Math.PI * 2;
    if (Math.abs(da) < 0.45 || Math.abs(da) > 2.2) continue;
    const uAx = Math.sin(A.bearing), uAz = -Math.cos(A.bearing);
    const uBx = Math.sin(B.bearing), uBz = -Math.cos(B.bearing);
    const nAx = -uAz, nAz = uAx, nBx = -uBz, nBz = uBx;
    // A 的哪一侧路缘朝向 B：取 B 向外的 10m 点，看它在 A 路缘的哪一边。
    const qAx = jx + uBx * 10, qAz = jz + uBz * 10;
    const sA = ((qAx - (jx + nAx * (A.width / 2))) * nAx + (qAz - (jz + nAz * (A.width / 2))) * nAz) >= 0 ? 1 : -1;
    const qBx = jx + uAx * 10, qBz = jz + uAz * 10;
    const sB = ((qBx - (jx + nBx * (B.width / 2))) * nBx + (qBz - (jz + nBz * (B.width / 2))) * nBz) >= 0 ? 1 : -1;
    const C = lineIntersect(
      jx + nAx * sA * (A.width / 2), jz + nAz * sA * (A.width / 2), uAx, uAz,
      jx + nBx * sB * (B.width / 2), jz + nBz * sB * (B.width / 2), uBx, uBz
    );
    if (!C) continue;
    const cj = Math.hypot(C[0] - jx, C[1] - jz);
    // C 必须落在路口外侧；落在进口半宽以内说明选错了路缘一侧，会补出横跨沥青的尖刺。
    const maxCj = synthetic ? 32 : 14;
    if (cj < 2.5 || cj > maxCj) continue;
    if (cj < Math.max(A.width, B.width) * 0.6) continue;
    const theta = Math.acos(clamp(uAx * uBx + uAz * uBz, -1, 1));
    if (theta < 0.5 || theta > 2.2) continue;
    // 二次贝塞尔圆角：P1/P2 是两个切点，C 是两条路缘的理论交点。
    const tanHalf = Math.max(0.12, Math.tan(theta / 2));
    const t = clamp(Math.min(A.width, B.width) * 0.62 / tanHalf, 2.5, synthetic ? 12 : 7);
    const P1: [number, number] = [C[0] + uAx * t, C[1] + uAz * t];
    const P2: [number, number] = [C[0] + uBx * t, C[1] + uBz * t];
    const steps = Math.max(6, Math.ceil(t / 1.2));
    const arc: number[][] = [];
    for (let k = 0; k <= steps; k++) {
      const s = k / steps;
      const w0 = (1 - s) * (1 - s);
      const w1 = 2 * (1 - s) * s;
      const w2 = s * s;
      arc.push([w0 * P1[0] + w1 * C[0] + w2 * P2[0], w0 * P1[1] + w1 * C[1] + w2 * P2[1]]);
    }
    out.push([[C[0], C[1]], ...arc]);
  }
  return out;
}
