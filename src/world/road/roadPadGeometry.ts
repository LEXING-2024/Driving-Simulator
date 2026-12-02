/** 整板几何的纯函数：导向虚线、中央分隔带鼻端补面、轮廓外扩、内部走廊多边形。 */

export interface PadArm {
  x: number;
  z: number;
  width: number;
  bearing: number;
}

/** 十字整板上的导向虚线：从每个进口嘴边向路口中心画 3 段短虚线。 */
export function padGuides(os: readonly PadArm[]): number[][][] {
  const out: number[][][] = [];
  for (const o of os) {
    const ux = Math.sin(o.bearing), uz = -Math.cos(o.bearing);
    for (let k = 0; k < 3; k++) {
      const s0 = 1.0 + k * 3.2;
      const s1 = s0 + 1.8;
      out.push([
        [o.x - ux * s0, o.z - uz * s0],
        [o.x - ux * s1, o.z - uz * s1],
      ]);
    }
  }
  return out;
}

/**
 * 双幅路（同一走廊的来/去两条单行带）在路口进口处是两臂，中间中央分隔带
 * 在两条 ribbon 之间留一个楔形草缝。给“近乎相反、内侧边相距 2~30m”的
 * 相邻臂补一块到路口中心的沥青三角，把分隔带鼻端铺掉。
 */
export function padMedianFills(
  os: readonly PadArm[],
  jx: number,
  jz: number
): number[][][] {
  const out: number[][][] = [];
  const n = os.length;
  for (let i = 0; i < n; i++) {
    const A = os[i];
    const B = os[(i + 1) % n];
    let da = B.bearing - A.bearing;
    while (da <= -Math.PI) da += Math.PI * 2;
    while (da > Math.PI) da -= Math.PI * 2;
    if (Math.abs(da) < 2.6) continue;
    const uAx = Math.sin(A.bearing), uAz = -Math.cos(A.bearing);
    const uBx = Math.sin(B.bearing), uBz = -Math.cos(B.bearing);
    const nAx = -uAz, nAz = uAx, nBx = -uBz, nBz = uBx;
    const sA = ((B.x - A.x) * nAx + (B.z - A.z) * nAz) >= 0 ? 1 : -1;
    const sB = ((A.x - B.x) * nBx + (A.z - B.z) * nBz) >= 0 ? 1 : -1;
    const ax = A.x + nAx * sA * (A.width / 2);
    const az = A.z + nAz * sA * (A.width / 2);
    const bx = B.x + nBx * sB * (B.width / 2);
    const bz = B.z + nBz * sB * (B.width / 2);
    const d = Math.hypot(ax - bx, az - bz);
    if (d < 2 || d > 30) continue;
    out.push([[ax, az], [bx, bz], [jx, jz]]);
  }
  return out;
}

/** 整板轮廓沿质心方向外扩，给采样/转角圆弧留重叠带，避免草缝。 */
export function expandPad(p: number[][], d: number): number[][] {
  let cx = 0, cz = 0;
  for (const [x, z] of p) { cx += x; cz += z; }
  cx /= p.length;
  cz /= p.length;
  return p.map(([x, z]) => {
    const dx = x - cx, dz = z - cz;
    const l = Math.hypot(dx, dz) || 1;
    return [x + (dx / l) * d, z + (dz / l) * d];
  });
}

/** 沿一条内部短 token 生成走廊多边形（左侧正序 + 右侧逆序），补成员板之间的缝。 */
export function corridorPolygon(pts: number[][], width: number): number[][] {
  const n = pts.length;
  if (n < 2) return [];
  const hw = Math.max(1.2, width / 2);
  const left: number[][] = [];
  const right: number[][] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    const l = Math.hypot(dx, dz);
    if (l < 1e-6) continue;
    dx /= l; dz /= l;
    const nx = -dz;
    const nz = dx;
    left.push([pts[i][0] + nx * hw, pts[i][1] + nz * hw]);
    right.push([pts[i][0] - nx * hw, pts[i][1] - nz * hw]);
  }
  if (left.length < 2) return [];
  return left.concat(right.reverse());
}
