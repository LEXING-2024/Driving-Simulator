/** 纵断面 · 地面段：DEM 采样 → 平滑 → 限坡。 */

export const ROAD_LIFT = 0.06;

function smooth(y: number[], win = 5): number[] {
  const r = Math.max(1, (win - 1) >> 1);
  let a = y.slice();
  for (let pass = 0; pass < 2; pass++) {
    const b = a.slice();
    for (let i = 0; i < a.length; i++) {
      let s = 0;
      let n = 0;
      for (let k = -r; k <= r; k++) {
        const j = i + k;
        if (j < 0 || j >= a.length) continue;
        s += a[j];
        n++;
      }
      b[i] = s / n;
    }
    a = b;
  }
  return a;
}

/** 两趟扫描限坡（前后各一次），把超限段压回。 */
export function clampGrade(y: number[], s: number[], maxG = 0.08): void {
  for (let i = 1; i < y.length; i++) {
    const lim = maxG * Math.max(0.01, s[i] - s[i - 1]);
    if (y[i] - y[i - 1] > lim) y[i] = y[i - 1] + lim;
    else if (y[i - 1] - y[i] > lim) y[i] = y[i - 1] - lim;
  }
  for (let i = y.length - 2; i >= 0; i--) {
    const lim = maxG * Math.max(0.01, s[i + 1] - s[i]);
    if (y[i] - y[i + 1] > lim) y[i] = y[i + 1] + lim;
  }
}

export function arcLengths(pts: number[][]): number[] {
  const s = new Array<number>(pts.length).fill(0);
  for (let i = 1; i < pts.length; i++) s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

export function groundOf(pts: number[][], ground: (x: number, z: number) => number): number[] {
  return pts.map((p) => ground(p[0], p[1]));
}

/** 地面路：贴 DEM，平滑后限坡，再抬 6cm 路面基准。 */
export function groundProfile(pts: number[][], ground: (x: number, z: number) => number): number[] {
  const g = groundOf(pts, ground);
  const sm = smooth(g, 5);
  clampGrade(sm, arcLengths(pts), 0.08);
  return sm.map((v) => v + ROAD_LIFT);
}
