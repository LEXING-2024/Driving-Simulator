import { MeshBuilder } from '../geom';
import type { CrosswalkBand } from './roadTypes';

/**
 * 标线总开关。关掉只为单独观察路面几何（斑马线/停止线不再压在路口面上）。
 * 与 `RoadNetwork` 里的 MARKINGS_ENABLED 是各自模块的独立开关，互不影响。
 */
const MARKINGS_ENABLED = false;

/** 单个导向箭头：箭杆折线带 + 三角箭头，长度约 3.6m（城市道路规格）。 */
export function arrowGlyph(
  markB: MeshBuilder,
  cx: number,
  cz: number,
  fx: number,
  fz: number,
  type: 's' | 'l' | 'r' | 'u',
  surfY: (px: number, pz: number) => number
): void {
  const rx = -fz;
  const rz = fx;
  const P = (s: number, f: number): [number, number] => [cx + rx * s + fx * f, cz + rz * s + fz * f];
  const w = 0.34;
  const strip = (pts: [number, number][]) => {
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1];
      const [bx, bz] = pts[i];
      const dx = bx - ax;
      const dz = bz - az;
      const l = Math.hypot(dx, dz) || 1;
      const px = (-dz / l) * (w / 2);
      const pz = (dx / l) * (w / 2);
      const ya = surfY(ax, az) + 0.11;
      const yb = surfY(bx, bz) + 0.11;
      const b0 = markB.count;
      markB.vertex(ax - px, ya, az - pz, 0, 0);
      markB.vertex(ax + px, ya, az + pz, 1, 0);
      markB.vertex(bx + px, yb, bz + pz, 1, 1);
      markB.vertex(bx - px, yb, bz - pz, 0, 1);
      markB.quad(b0, b0 + 1, b0 + 2, b0 + 3);
    }
  };
  const head = (p: [number, number], dir: [number, number], len = 1.2, half = 0.62) => {
    const l = Math.hypot(dir[0], dir[1]) || 1;
    const ux = dir[0] / l;
    const uz = dir[1] / l;
    const px = -uz;
    const pz = ux;
    const y = surfY(p[0], p[1]) + 0.11;
    const b0 = markB.count;
    markB.vertex(p[0], y, p[1], 0.5, 1);
    markB.vertex(p[0] + px * half - ux * len, y, p[1] + pz * half - uz * len, 0, 0);
    markB.vertex(p[0] - px * half - ux * len, y, p[1] - pz * half - uz * len, 1, 0);
    markB.tri(b0, b0 + 1, b0 + 2);
  };
  if (type === 's') {
    strip([P(0, -1.9), P(0, 0.75)]);
    head(P(0, 1.85), [fx, fz]);
  } else if (type === 'l') {
    strip([P(0, -1.9), P(0, 0.1), P(-0.7, 0.8), P(-1.35, 0.95)]);
    head(P(-1.62, 0.98), [-rx + fx * 0.12, -rz + fz * 0.12]);
  } else if (type === 'r') {
    strip([P(0, -1.9), P(0, 0.1), P(0.7, 0.8), P(1.35, 0.95)]);
    head(P(1.62, 0.98), [rx + fx * 0.12, rz + fz * 0.12]);
  } else {
    // 掉头：向前 → 左弯 → 折回，箭头朝后
    strip([P(0, -1.7), P(0, 0.45), P(-0.85, 1.0), P(-1.3, 0.45), P(-1.3, -0.35)]);
    head(P(-1.3, -0.62), [-fx, -fz]);
  }
}

/** 斑马线 + 停止线：白条沿车行方向排布，两端分别采高程。 */
export function emitCrosswalk(
  markB: MeshBuilder,
  g: CrosswalkBand,
  width: number,
  surfY: (px: number, pz: number) => number,
  /** 双向单幅路：停止线只压在进入路口那半幅上。 */
  stopRange?: [number, number],
  /** 环岛进口是让行，不画停止线。 */
  skipStop = false
): void {
  if (!MARKINGS_ENABLED) return;
  const W = 0.21; // 白条半宽 → 条宽 0.42m
  const pitch = 1.05; // 条宽 0.42 + 间隔 0.63，符合 GB 5768.3 5.8.2
  const lim0 = -width / 2 - 8;
  const lim1 = width / 2 + 8;
  const cells = g.spans
    .map((sp) => ({ a: Math.max(sp.a, lim0), b: Math.min(sp.b, lim1) }))
    .filter((c) => c.b - c.a >= 1.0);
  if (!cells.length) return;
  const lat0 = Math.min(...cells.map((c) => c.a));
  const lat1 = Math.max(...cells.map((c) => c.b));
  const mid = g.bandLen / 2;
  const hl = g.bandLen / 2;
  const steps = Math.min(64, Math.max(1, Math.ceil((lat1 - lat0) / pitch)));
  for (let i = 0; i < steps; i++) {
    const lat = lat0 + pitch / 2 + i * pitch;
    if (!Number.isFinite(lat) || lat > lat1 - 0.15) break;
    // 整条白条（±W）必须落在同一段路面上，不能骑在分隔带边缘。
    if (!cells.some((c) => lat >= c.a + W && lat <= c.b - W)) continue;
    const cx = g.ox + g.dirx * mid + g.nx * lat;
    const cz = g.oz + g.dirz * mid + g.nz * lat;
    // 两端各采一次高程：路口纵坡上整条只取中心一个 y 会翘头/埋尾。
    const ya = surfY(cx - g.dirx * hl, cz - g.dirz * hl) + 0.1;
    const yb = surfY(cx + g.dirx * hl, cz + g.dirz * hl) + 0.1;
    markB.vertex(cx - g.dirx * hl - g.nx * W, ya, cz - g.dirz * hl - g.nz * W, 0, 0);
    markB.vertex(cx - g.dirx * hl + g.nx * W, ya, cz - g.dirz * hl + g.nz * W, 1, 0);
    markB.vertex(cx + g.dirx * hl + g.nx * W, yb, cz + g.dirz * hl + g.nz * W, 1, 1);
    markB.vertex(cx + g.dirx * hl - g.nx * W, yb, cz + g.dirz * hl - g.nz * W, 0, 1);
    const b = markB.count - 4;
    markB.quad(b, b + 1, b + 2, b + 3);
  }
  // 停止线：贴在斑马线外侧 1.2m（GB 5768.3 B.4.2.2 要求 1~3m）。
  if (skipStop) return;
  const stopAt = g.bandLen + 1.2;
  const s0 = stopRange ? stopRange[0] : g.stopA;
  const s1 = stopRange ? stopRange[1] : g.stopB;
  const stopC = (s0 + s1) / 2;
  const sx = g.ox + g.dirx * stopAt + g.nx * stopC;
  const sz = g.oz + g.dirz * stopAt + g.nz * stopC;
  const sw = Math.max(0.6, (s1 - s0) / 2) * 0.98;
  const d = 0.22;
  const sya = surfY(sx - g.dirx * d, sz - g.dirz * d) + 0.105;
  const syb = surfY(sx + g.dirx * d, sz + g.dirz * d) + 0.105;
  markB.vertex(sx - g.nx * sw - g.dirx * d, sya, sz - g.nz * sw - g.dirz * d, 0, 0);
  markB.vertex(sx + g.nx * sw - g.dirx * d, sya, sz + g.nz * sw - g.dirz * d, 1, 0);
  markB.vertex(sx + g.nx * sw + g.dirx * d, syb, sz + g.nz * sw + g.dirz * d, 1, 1);
  markB.vertex(sx - g.nx * sw + g.dirx * d, syb, sz - g.nz * sw + g.dirz * d, 0, 1);
  const sb = markB.count - 4;
  markB.quad(sb, sb + 1, sb + 2, sb + 3);
}
