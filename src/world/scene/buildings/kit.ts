import * as THREE from 'three';
import type { MeshBuilder } from '../../geom';
import { hash2, clamp } from '../../../core/math';
import type { BuildEnv, RGB, RoofKind } from './types';
import { SIGN_COLS, SIGN_ROWS } from './textures';

/**
 * 建筑几何工具箱。
 *
 * 约定：
 *  - 平面坐标是 (x, z)，y 向上；多边形按 OSM 原顺序传入，不要求绕向。
 *  - 外法线由有向面积自动判断，所以同一套函数既能用于外圈，也能用于内收后的塔楼。
 *  - 所有"贴着墙"的构件（阳台、空调、招牌）都用 `edgeFrame()` 的局部坐标，
 *    不手写 sin/cos，避免转角楼整排构件歪掉。
 */

export type V3 = [number, number, number];
export type V2 = [number, number];

export const rgb = (r: number, g: number, b: number): RGB => [r, g, b];

export function shade(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function pushColor(arr: number[], c: RGB, n: number, k = 1) {
  const r = c[0] * k;
  const g = c[1] * k;
  const b = c[2] * k;
  for (let i = 0; i < n; i++) arr.push(r, g, b);
}

/* ------------------------------------------------------------------ */
/* 多边形                                                              */
/* ------------------------------------------------------------------ */

export function signedArea(pts: number[][]) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return a * 0.5;
}

export function polyArea(pts: number[][]) {
  return Math.abs(signedArea(pts));
}

export function polyCentroid(pts: number[][]): V2 {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    z += p[1];
  }
  return [x / pts.length, z / pts.length];
}

export function polyBBox(pts: number[][]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  return { minX, maxX, minZ, maxZ };
}

export function polyPerimeter(pts: number[][]) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[(i + 1) % pts.length];
    s += Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]);
  }
  return s;
}

/** 主轴尺寸：长轴长度 / 短轴长度 / 长轴方向。 */
export function orientedSize(pts: number[][]) {
  const [cx, cz] = polyCentroid(pts);
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const p of pts) {
    const dx = p[0] - cx;
    const dz = p[1] - cz;
    sxx += dx * dx;
    szz += dz * dz;
    sxz += dx * dz;
  }
  const yaw = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const ux = Math.cos(yaw);
  const uz = Math.sin(yaw);
  const vx = -uz;
  const vz = ux;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of pts) {
    const dx = p[0] - cx;
    const dz = p[1] - cz;
    const u = dx * ux + dz * uz;
    const v = dx * vx + dz * vz;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { cx, cz, yaw, long: maxU - minU, short: maxV - minV };
}

/** 多边形向外（d>0）或向内（d<0）偏移，斜接。退化时返回 null。 */
export function offsetRing(pts: number[][], d: number): number[][] | null {
  const n = pts.length;
  if (n < 3 || Math.abs(d) < 1e-4) return null;
  const sign = signedArea(pts) > 0 ? 1 : -1;
  type Dir = { dx: number; dz: number; nx: number; nz: number; len: number };
  const dirs: Dir[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) {
      dirs.push({ dx: 0, dz: 0, nx: 0, nz: 0, len: 0 });
      continue;
    }
    dx /= len;
    dz /= len;
    // 有向面积 > 0 时外侧法线是 (dz, -dx)，< 0 时取反。
    dirs.push({ dx, dz, nx: sign * dz, nz: -sign * dx, len });
  }
  // 退化边沿用相邻边的方向，保证偏移环与输入顶点一一对应。
  // 旧写法直接 continue，环长度变短后 addParapet/addCornice 会越界。
  const lines: { px: number; pz: number; dx: number; dz: number; nx: number; nz: number; len: number }[] = [];
  for (let i = 0; i < n; i++) {
    let e = dirs[i];
    if (e.len < 1e-4) {
      for (let k = 1; k < n && e.len < 1e-4; k++) {
        const p = dirs[(i - k + n) % n];
        if (p.len >= 1e-4) e = p;
      }
      for (let k = 1; k < n && e.len < 1e-4; k++) {
        const q = dirs[(i + k) % n];
        if (q.len >= 1e-4) e = q;
      }
    }
    if (e.len < 1e-4) return null;
    const a = pts[i];
    lines.push({ px: a[0] + e.nx * d, pz: a[1] + e.nz * d, dx: e.dx, dz: e.dz, nx: e.nx, nz: e.nz, len: e.len });
  }
  if (lines.length < 3) return null;
  const out: number[][] = [];
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const P = lines[(i - 1 + lines.length) % lines.length];
    const den = L.dx * P.dz - L.dz * P.dx;
    let x: number;
    let z: number;
    if (Math.abs(den) < 1e-4) {
      x = L.px;
      z = L.pz;
    } else {
      const t = ((P.px - L.px) * P.dz - (P.pz - L.pz) * P.dx) / den;
      const lim = Math.max(L.len, P.len) * 3;
      const tt = clamp(t, -lim, lim);
      x = L.px + L.dx * tt;
      z = L.pz + L.dz * tt;
    }
    out.push([x, z]);
  }
  const a0 = Math.abs(signedArea(pts));
  const a1 = Math.abs(signedArea(out));
  if (a1 < a0 * 0.18 || Math.sign(signedArea(out)) !== Math.sign(signedArea(pts))) return null;
  return out;
}

/** 把凸多边形的尖角切成小斜边；矩形会变成八边形，削弱“方盒子”感。 */
export function chamferPoly(pts: number[][], d: number): number[][] {
  const n = pts.length;
  if (n < 4 || n > 8 || d < 0.2) return pts;
  const sign = signedArea(pts) > 0 ? 1 : -1;
  const cutAt = (a: number[], b: number[], c: number[]) => {
    const ax = b[0] - a[0];
    const az = b[1] - a[1];
    const bx = c[0] - b[0];
    const bz = c[1] - b[1];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la < 1e-4 || lb < 1e-4) return 0;
    const cross = sign * (ax * bz - az * bx);
    // 只切凸角，凹角切了会吃掉轮廓。
    if (cross <= 0.05 * la * lb) return 0;
    return Math.min(d, la * 0.32, lb * 0.32);
  };
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const cut = cutAt(a, b, c);
    if (cut < 0.2) {
      out.push([b[0], b[1]]);
      continue;
    }
    const la = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const lb = Math.hypot(c[0] - b[0], c[1] - b[1]);
    out.push([b[0] - ((b[0] - a[0]) / la) * cut, b[1] - ((b[1] - a[1]) / la) * cut]);
    out.push([b[0] + ((c[0] - b[0]) / lb) * cut, b[1] + ((c[1] - b[1]) / lb) * cut]);
  }
  return out.length >= 3 ? out : pts;
}

/* ------------------------------------------------------------------ */
/* 基元                                                                */
/* ------------------------------------------------------------------ */

function vecSub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vecCross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: V3, b: V3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** 加一个四边形，自动按法线修正绕向。 */
export function addQuad(
  b: MeshBuilder,
  cols: number[],
  p: [V3, V3, V3, V3],
  n: V3,
  col: RGB,
  uv?: [[number, number], [number, number], [number, number], [number, number]],
  k = 1
) {
  const u0 = uv ? uv[0] : [0, 0];
  const u1 = uv ? uv[1] : [1, 0];
  const u2 = uv ? uv[2] : [1, 1];
  const u3 = uv ? uv[3] : [0, 1];
  const i0 = b.vertex(p[0][0], p[0][1], p[0][2], u0[0], u0[1], n[0], n[1], n[2]);
  const i1 = b.vertex(p[1][0], p[1][1], p[1][2], u1[0], u1[1], n[0], n[1], n[2]);
  const i2 = b.vertex(p[2][0], p[2][1], p[2][2], u2[0], u2[1], n[0], n[1], n[2]);
  const i3 = b.vertex(p[3][0], p[3][1], p[3][2], u3[0], u3[1], n[0], n[1], n[2]);
  const cr = vecCross(vecSub(p[1], p[0]), vecSub(p[2], p[0]));
  if (dot(cr, n) >= 0) b.quad(i0, i1, i2, i3);
  else b.quad(i0, i3, i2, i1);
  pushColor(cols, col, 4, k);
}

export function addTri(
  b: MeshBuilder,
  cols: number[],
  p: [V3, V3, V3],
  n: V3,
  col: RGB,
  uv?: [[number, number], [number, number], [number, number]],
  k = 1
) {
  const i0 = b.vertex(p[0][0], p[0][1], p[0][2], uv ? uv[0][0] : 0, uv ? uv[0][1] : 0, n[0], n[1], n[2]);
  const i1 = b.vertex(p[1][0], p[1][1], p[1][2], uv ? uv[1][0] : 1, uv ? uv[1][1] : 0, n[0], n[1], n[2]);
  const i2 = b.vertex(p[2][0], p[2][1], p[2][2], uv ? uv[2][0] : 1, uv ? uv[2][1] : 1, n[0], n[1], n[2]);
  const cr = vecCross(vecSub(p[1], p[0]), vecSub(p[2], p[0]));
  if (dot(cr, n) >= 0) b.tri(i0, i1, i2);
  else b.tri(i0, i2, i1);
  pushColor(cols, col, 3, k);
}

/** 平顶四边形（按升序法线朝上），自动三角化。 */
export function addTop(
  b: MeshBuilder,
  cols: number[],
  pts: number[][],
  y: number,
  col: RGB,
  uvScale = 0,
  k = 1
) {
  if (pts.length < 3) return;
  const shape = pts.map((p) => new THREE.Vector2(p[0], p[1]));
  const tris = THREE.ShapeUtils.triangulateShape(shape, []);
  const bb = polyBBox(pts);
  const sx = Math.max(1e-3, bb.maxX - bb.minX);
  const sz = Math.max(1e-3, bb.maxZ - bb.minZ);
  const base = b.count;
  for (const p of pts) {
    const u = uvScale > 0 ? p[0] / uvScale : (p[0] - bb.minX) / sx;
    const v = uvScale > 0 ? p[1] / uvScale : (p[1] - bb.minZ) / sz;
    b.vertex(p[0], y, p[1], u, v, 0, 1, 0);
  }
  for (const tr of tris) b.tri(base + tr[0], base + tr[2], base + tr[1]);
  pushColor(cols, col, pts.length, k);
}

/** 底面（朝下）。 */
export function addBottom(
  b: MeshBuilder,
  cols: number[],
  pts: number[][],
  y: number,
  col: RGB,
  uvScale = 0,
  k = 1
) {
  if (pts.length < 3) return;
  const shape = pts.map((p) => new THREE.Vector2(p[0], p[1]));
  const tris = THREE.ShapeUtils.triangulateShape(shape, []);
  const bb = polyBBox(pts);
  const sx = Math.max(1e-3, bb.maxX - bb.minX);
  const sz = Math.max(1e-3, bb.maxZ - bb.minZ);
  const base = b.count;
  for (const p of pts) {
    const u = uvScale > 0 ? p[0] / uvScale : (p[0] - bb.minX) / sx;
    const v = uvScale > 0 ? p[1] / uvScale : (p[1] - bb.minZ) / sz;
    b.vertex(p[0], y, p[1], u, v, 0, -1, 0);
  }
  for (const tr of tris) b.tri(base + tr[0], base + tr[1], base + tr[2]);
  pushColor(cols, col, pts.length, k);
}

export function addBox(
  b: MeshBuilder,
  cols: number[],
  cx: number,
  y0: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  yaw: number,
  col: RGB,
  k = 1
) {
  const hx = sx / 2;
  const hz = sz / 2;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const local: V3[] = [
    [-hx, 0, -hz],
    [hx, 0, -hz],
    [hx, 0, hz],
    [-hx, 0, hz],
    [-hx, sy, -hz],
    [hx, sy, -hz],
    [hx, sy, hz],
    [-hx, sy, hz],
  ];
  const p = local.map((q) => [cx + q[0] * c - q[2] * s, y0 + q[1], cz + q[0] * s + q[2] * c] as V3);
  const faces: [number, number, number, number, V3][] = [
    [0, 1, 2, 3, [0, -1, 0]],
    [4, 7, 6, 5, [0, 1, 0]],
    [0, 3, 7, 4, [-1, 0, 0]],
    [1, 5, 6, 2, [1, 0, 0]],
    [0, 4, 5, 1, [0, 0, -1]],
    [3, 2, 6, 7, [0, 0, 1]],
  ];
  for (const [a, bb, cc, dd, nl] of faces) {
    const n: V3 = [nl[0] * c + nl[2] * s, nl[1], -nl[0] * s + nl[2] * c];
    addQuad(b, cols, [p[a], p[bb], p[cc], p[dd]], n, col, undefined, k);
  }
}

export function addCylinder(
  b: MeshBuilder,
  cols: number[],
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  y1: number,
  seg: number,
  col: RGB,
  cap = true,
  k = 1
) {
  const n = Math.max(3, seg);
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const n0: V3 = [c0, 0, s0];
    addQuad(
      b,
      cols,
      [
        [cx + c0 * r0, y0, cz + s0 * r0],
        [cx + c1 * r0, y0, cz + s1 * r0],
        [cx + c1 * r1, y1, cz + s1 * r1],
        [cx + c0 * r1, y1, cz + s0 * r1],
      ],
      n0,
      col,
      undefined,
      k
    );
  }
  if (cap) {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      addTri(
        b,
        cols,
        [
          [cx, y1, cz],
          [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1],
          [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1],
        ],
        [0, 1, 0],
        col,
        undefined,
        k * 0.92
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* 墙 / 线脚                                                           */
/* ------------------------------------------------------------------ */

export interface EdgeFrame {
  p0: V2;
  p1: V2;
  dx: number;
  dz: number;
  len: number;
  nx: number;
  nz: number;
}

export function edgeFrame(pts: number[][], i: number): EdgeFrame {
  const p0 = pts[i % pts.length];
  const p1 = pts[(i + 1) % pts.length];
  let dx = p1[0] - p0[0];
  let dz = p1[1] - p0[1];
  const len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;
  const sign = signedArea(pts) > 0 ? 1 : -1;
  return { p0: [p0[0], p0[1]], p1: [p1[0], p1[1]], dx, dz, len, nx: sign * dz, nz: -sign * dx };
}

export interface WallOpts {
  /** 一块贴图的横向米数。 */
  u: number;
  /** 一块贴图的纵向米数。 */
  v: number;
  /** v=0 对应的世界高度。 */
  v0: number;
  color: RGB;
  front?: number;
  edges?: number[];
  /** 让 UV 起点错开，避免整条街贴图完全对齐。 */
  uvShift?: number;
}

/** 沿多边形铺一圈墙。uv 按真实米数走，窗户不会被拉扁。 */
export function addWalls(
  b: MeshBuilder,
  cols: number[],
  pts: number[][],
  y0: number,
  y1: number,
  o: WallOpts
) {
  if (y1 - y0 < 0.05) return;
  const n = pts.length;
  const edges = o.edges ?? pts.map((_, i) => i);
  let s = o.uvShift ?? 0;
  for (let ii = 0; ii < edges.length; ii++) {
    const i = edges[ii];
    const f = edgeFrame(pts, i);
    const u0 = s / o.u;
    const u1 = (s + f.len) / o.u;
    const v0 = (y0 - o.v0) / o.v;
    const v1 = (y1 - o.v0) / o.v;
    const k = 0.9 + hash2(i * 7.31 + n, 2.7) * 0.1 + (i === o.front ? 0.045 : 0);
    addQuad(
      b,
      cols,
      [
        [f.p0[0], y0, f.p0[1]],
        [f.p1[0], y0, f.p1[1]],
        [f.p1[0], y1, f.p1[1]],
        [f.p0[0], y1, f.p0[1]],
      ],
      [f.nx, 0, f.nz],
      o.color,
      [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ],
      k
    );
    s += f.len;
  }
}

/** 女儿墙：外皮 + 顶圈。 */
export function addParapet(
  b: MeshBuilder,
  cols: number[],
  pts: number[][],
  y: number,
  h: number,
  t: number,
  col: RGB,
  k = 1
) {
  const outer = offsetRing(pts, t);
  if (!outer || outer.length !== pts.length) return;
  addWalls(b, cols, outer, y, y + h, { u: 3, v: 3, v0: y, color: col, uvShift: 0 });
  // 顶圈：外圈 -> 内圈
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    addQuad(
      b,
      cols,
      [
        [outer[i][0], y + h, outer[i][1]],
        [outer[j][0], y + h, outer[j][1]],
        [pts[j][0], y + h, pts[j][1]],
        [pts[i][0], y + h, pts[i][1]],
      ],
      [0, 1, 0],
      col,
      undefined,
      k * 0.95
    );
  }
}

/** 凸出线脚 / 楼层腰带。 */
export function addCornice(
  b: MeshBuilder,
  cols: number[],
  pts: number[][],
  y: number,
  h: number,
  d: number,
  col: RGB,
  k = 1
) {
  const outer = offsetRing(pts, d);
  if (!outer || outer.length !== pts.length) return;
  addWalls(b, cols, outer, y, y + h, { u: 3, v: 3, v0: y, color: col, uvShift: 0 });
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    // 顶面
    addQuad(
      b,
      cols,
      [
        [outer[i][0], y + h, outer[i][1]],
        [outer[j][0], y + h, outer[j][1]],
        [pts[j][0], y + h, pts[j][1]],
        [pts[i][0], y + h, pts[i][1]],
      ],
      [0, 1, 0],
      col,
      undefined,
      k
    );
    // 底面
    addQuad(
      b,
      cols,
      [
        [outer[i][0], y, outer[i][1]],
        [outer[j][0], y, outer[j][1]],
        [pts[j][0], y, pts[j][1]],
        [pts[i][0], y, pts[i][1]],
      ],
      [0, -1, 0],
      col,
      undefined,
      k * 0.8
    );
  }
}

/** 只铺正面的一段商铺带。 */
export function addShopBand(
  env: BuildEnv,
  pts: number[][],
  y0: number,
  y1: number,
  edges: number[],
  col: RGB
) {
  let s = 0;
  for (const i of edges) {
    const f = edgeFrame(pts, i);
    const u0 = s / 9;
    const u1 = (s + f.len) / 9;
    addQuad(
      env.shop,
      env.shopCol,
      [
        [f.p0[0], y0, f.p0[1]],
        [f.p1[0], y0, f.p1[1]],
        [f.p1[0], y1, f.p1[1]],
        [f.p0[0], y1, f.p0[1]],
      ],
      [f.nx, 0, f.nz],
      col,
      [
        [u0, 0],
        [u1, 0],
        [u1, 1],
        [u0, 1],
      ],
      // 商铺贴图本身有颜色，顶点色只做轻微明暗，避免把招牌染成墙色。
      0.9 + hash2(i * 4.1, 1.9) * 0.12
    );
    s += f.len;
  }
}

/* ------------------------------------------------------------------ */
/* 屋面                                                                */
/* ------------------------------------------------------------------ */

export interface RoofFrame {
  cx: number;
  cz: number;
  yaw: number;
  long: number;
  short: number;
}

export function roofFrame(pts: number[][], over: number): RoofFrame {
  const s = orientedSize(pts);
  return { cx: s.cx, cz: s.cz, yaw: s.yaw, long: s.long + over * 2, short: s.short + over * 2 };
}

function localToWorld(f: RoofFrame, lx: number, lz: number, y: number): V3 {
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  return [f.cx + lx * c - lz * s, y, f.cz + lx * s + lz * c];
}

/** 人字坡屋顶（山墙）。 */
export function addGableRoof(
  env: BuildEnv,
  pts: number[][],
  eaveY: number,
  rise: number,
  over: number,
  roofCol: RGB,
  wallCol: RGB,
  trimCol: RGB
) {
  const f = roofFrame(pts, over);
  const L = f.long / 2;
  const S = f.short / 2;
  const A = localToWorld(f, -L, -S, eaveY);
  const B = localToWorld(f, L, -S, eaveY);
  const C = localToWorld(f, L, S, eaveY);
  const D = localToWorld(f, -L, S, eaveY);
  const E = localToWorld(f, -L, 0, eaveY + rise);
  const F = localToWorld(f, L, 0, eaveY + rise);
  const nN = norm(vecCross(vecSub(B, A), vecSub(F, A)));
  const nS = norm(vecCross(vecSub(C, D), vecSub(F, D)));
  addQuad(env.roof, env.roofCol, [A, B, F, E], nN, roofCol);
  addQuad(env.roof, env.roofCol, [D, C, F, E], nS, roofCol);
  addTri(env.wall, env.wallCol, [A, E, D], norm(vecCross(vecSub(E, A), vecSub(D, A))), wallCol);
  addTri(env.wall, env.wallCol, [B, C, F], norm(vecCross(vecSub(C, B), vecSub(F, B))), wallCol);
  // 正脊 + 檐口封边
  addBox(env.trim, env.trimCol, f.cx, eaveY + rise - 0.06, f.cz, f.long, 0.18, 0.28, f.yaw, trimCol);
  const eave = (p: V3, q: V3) => {
    const mx = (p[0] + q[0]) / 2;
    const mz = (p[2] + q[2]) / 2;
    const len = Math.hypot(q[0] - p[0], q[2] - p[2]);
    const yaw = Math.atan2(q[2] - p[2], q[0] - p[0]);
    addBox(env.trim, env.trimCol, mx, eaveY - 0.16, mz, len, 0.18, 0.2, yaw, trimCol);
  };
  eave(A, B);
  eave(B, C);
  eave(C, D);
  eave(D, A);
}

/** 庑殿 / 攒尖顶：四坡，短脊。 */
export function addHipRoof(
  env: BuildEnv,
  pts: number[][],
  eaveY: number,
  rise: number,
  over: number,
  roofCol: RGB,
  trimCol: RGB,
  tileCol?: RGB
) {
  const f = roofFrame(pts, over);
  const L = f.long / 2;
  const S = f.short / 2;
  const r = Math.max(0.01, L - S);
  const A = localToWorld(f, -L, -S, eaveY);
  const B = localToWorld(f, L, -S, eaveY);
  const C = localToWorld(f, L, S, eaveY);
  const D = localToWorld(f, -L, S, eaveY);
  const E = localToWorld(f, -r, 0, eaveY + rise);
  const F = localToWorld(f, r, 0, eaveY + rise);
  addQuad(env.roof, env.roofCol, [A, B, F, E], norm(vecCross(vecSub(B, A), vecSub(F, A))), roofCol);
  addQuad(env.roof, env.roofCol, [D, C, F, E], norm(vecCross(vecSub(C, D), vecSub(F, D))), roofCol);
  addTri(env.roof, env.roofCol, [B, C, F], norm(vecCross(vecSub(C, B), vecSub(F, B))), roofCol);
  addTri(env.roof, env.roofCol, [A, E, D], norm(vecCross(vecSub(E, A), vecSub(D, A))), roofCol);
  if (tileCol) {
    // 瓦垄：沿四坡各铺几道细条，暗部抬起来，远处才不是一块灰面。
    for (let s = 0; s < 4; s++) {
      // 只在两条长坡上铺瓦垄；山墙端是三角形，铺出来会是零面积片。
      if (s === 1 || s === 3) continue;
      const a = s === 0 ? A : C;
      const b2 = s === 0 ? B : D;
      const topA = s === 0 ? E : F;
      const topB = s === 0 ? F : E;
      const n = norm(vecCross(vecSub(b2, a), vecSub(topA, a)));
      for (let i = 1; i < 7; i++) {
        const t = i / 7;
        const p0: V3 = [a[0] + (topA[0] - a[0]) * t, a[1] + (topA[1] - a[1]) * t + 0.08, a[2] + (topA[2] - a[2]) * t];
        const p1: V3 = [b2[0] + (topB[0] - b2[0]) * t, b2[1] + (topB[1] - b2[1]) * t + 0.08, b2[2] + (topB[2] - b2[2]) * t];
        addQuad(
          env.roof,
          env.roofCol,
          [p0, p1, [p1[0], p1[1] + 0.05, p1[2]], [p0[0], p0[1] + 0.05, p0[2]]],
          n,
          tileCol,
          undefined,
          0.9
        );
      }
    }
  }
  if (r > 0.2) addBox(env.trim, env.trimCol, f.cx, eaveY + rise - 0.08, f.cz, r * 2, 0.2, 0.3, f.yaw, trimCol);
  const ring = [A, B, C, D];
  for (let i = 0; i < 4; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % 4];
    const mx = (p[0] + q[0]) / 2;
    const mz = (p[2] + q[2]) / 2;
    addBox(env.trim, env.trimCol, mx, eaveY - 0.18, mz, Math.hypot(q[0] - p[0], q[2] - p[2]), 0.2, 0.24, Math.atan2(q[2] - p[2], q[0] - p[0]), trimCol);
  }
}

/** 厂房锯齿屋面：每跨一坡 + 高侧窗。 */
export function addSawtoothRoof(
  env: BuildEnv,
  pts: number[][],
  y: number,
  teeth: number,
  rise: number,
  roofCol: RGB,
  glassCol: RGB,
  trimCol: RGB
) {
  const f = roofFrame(pts, 0.3);
  const L = f.long / 2;
  const S = f.short / 2;
  const n = Math.max(2, teeth);
  const step = (L * 2) / n;
  for (let i = 0; i < n; i++) {
    const x0 = -L + i * step;
    const x1 = x0 + step;
    const A = localToWorld(f, x0, -S, y);
    const B = localToWorld(f, x1, -S, y);
    const C = localToWorld(f, x1, S, y + rise);
    const D = localToWorld(f, x0, S, y + rise);
    const nQ = norm(vecCross(vecSub(B, A), vecSub(C, A)));
    addQuad(env.roof, env.roofCol, [A, B, C, D], nQ, roofCol);
    // 高侧窗
    const E = localToWorld(f, x1, S, y + rise + 1.4);
    const Fp = localToWorld(f, x0, S, y + rise + 1.4);
    addQuad(env.glass, env.glassCol, [D, C, E, Fp], [Math.sin(f.yaw), 0, Math.cos(f.yaw)], glassCol);
    // 窗框
    addBox(env.trim, env.trimCol, (D[0] + C[0]) / 2, y + rise, (D[2] + C[2]) / 2, Math.hypot(C[0] - D[0], C[2] - D[2]), 0.12, 0.16, f.yaw, trimCol);
  }
  // 两端山墙封板
  for (const sx of [-L, L]) {
    const a = localToWorld(f, sx, -S, y);
    const b2 = localToWorld(f, sx, S, y + rise);
    const c2 = localToWorld(f, sx, S, y);
    addTri(env.roof, env.roofCol, [a, b2, c2], [sx < 0 ? -1 : 1, 0, 0], shade(roofCol, 0.82));
  }
}

/* ------------------------------------------------------------------ */
/* 构件                                                                */
/* ------------------------------------------------------------------ */

export function addBalcony(
  env: BuildEnv,
  f: EdgeFrame,
  y: number,
  t: number,
  width: number,
  depth: number,
  col: RGB,
  metalCol: RGB,
  level: 0 | 1 | 2
) {
  const px = f.p0[0] + f.dx * t + f.nx * (depth / 2);
  const pz = f.p0[1] + f.dz * t + f.nz * (depth / 2);
  const yaw = Math.atan2(f.dz, f.dx);
  addBox(env.trim, env.trimCol, px, y, pz, width, 0.13, depth, yaw, col);
  // 前沿栏板
  const fx = f.p0[0] + f.dx * t + f.nx * depth;
  const fz = f.p0[1] + f.dz * t + f.nz * depth;
  addBox(env.metal, env.metalCol, fx, y + 0.42, fz, width, 0.05, 0.05, yaw, metalCol);
  addBox(env.metal, env.metalCol, fx, y + 0.86, fz, width, 0.05, 0.05, yaw, metalCol);
  if (level >= 1) {
    const posts = Math.max(2, Math.round(width / 0.65));
    for (let i = 0; i <= posts; i++) {
      const u = (i / posts - 0.5) * width;
      addBox(env.metal, env.metalCol, fx + f.dx * u, y + 0.15, fz + f.dz * u, 0.04, 0.74, 0.04, yaw, metalCol);
    }
  }
  if (level >= 2) {
    // 侧栏
    for (const s of [-1, 1]) {
      const sx = px + f.dx * (s * width * 0.5);
      const sz = pz + f.dz * (s * width * 0.5);
      addBox(env.metal, env.metalCol, sx, y + 0.42, sz, 0.05, 0.05, depth, yaw, metalCol);
      addBox(env.metal, env.metalCol, sx, y + 0.86, sz, 0.05, 0.05, depth, yaw, metalCol);
    }
  }
}

/** 凸窗：住宅/办公楼外挑的玻璃窗盒，给立面制造真实阴影。 */
export function addBayWindow(
  env: BuildEnv,
  f: EdgeFrame,
  y: number,
  t: number,
  width: number,
  depth: number,
  trimCol: RGB,
  glassCol: RGB,
  level: 0 | 1 | 2
) {
  const px = f.p0[0] + f.dx * t + f.nx * (depth / 2);
  const pz = f.p0[1] + f.dz * t + f.nz * (depth / 2);
  const yaw = Math.atan2(f.dz, f.dx);
  // 窗盒：玻璃体 + 上下窗台 + 两侧竖框
  addBox(env.glass, env.glassCol, px, y + 0.18, pz, width, 1.45, depth, yaw, glassCol, 0.94);
  addBox(env.trim, env.trimCol, px, y, pz, width + 0.18, 0.16, depth + 0.12, yaw, trimCol);
  addBox(env.trim, env.trimCol, px, y + 1.63, pz, width + 0.18, 0.14, depth + 0.12, yaw, trimCol);
  const fx = f.p0[0] + f.dx * t + f.nx * depth;
  const fz = f.p0[1] + f.dz * t + f.nz * depth;
  const bars = Math.max(2, Math.round(width / 0.9));
  for (let i = 0; i <= bars; i++) {
    const u = (i / bars - 0.5) * width;
    addBox(env.trim, env.trimCol, fx + f.dx * u, y + 0.2, fz + f.dz * u, 0.05, 1.38, 0.05, yaw, trimCol);
  }
  if (level >= 2) {
    // 顶板滴水线 + 侧板
    addBox(env.trim, env.trimCol, px, y + 1.78, pz, width + 0.3, 0.08, depth + 0.2, yaw, shade(trimCol, 0.92));
    for (const s of [-1, 1]) {
      addBox(env.trim, env.trimCol, px + f.dx * (s * width * 0.5), y + 0.8, pz + f.dz * (s * width * 0.5), 0.06, 1.3, depth, yaw, trimCol);
    }
  }
}

export function addAcUnit(env: BuildEnv, f: EdgeFrame, y: number, t: number, metalCol: RGB, k = 1) {  const px = f.p0[0] + f.dx * t + f.nx * 0.3;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.3;
  const yaw = Math.atan2(f.dz, f.dx);
  addBox(env.metal, env.metalCol, px, y, pz, 0.72, 0.5, 0.38, yaw, metalCol, k);
  // 风扇格栅
  addBox(env.metal, env.metalCol, px + f.nx * 0.2, y + 0.06, pz + f.nz * 0.2, 0.46, 0.36, 0.02, yaw, shade(metalCol, 0.5));
  // 支架
  addBox(env.metal, env.metalCol, px - f.nx * 0.16, y - 0.12, pz - f.nz * 0.16, 0.66, 0.06, 0.06, yaw, shade(metalCol, 0.72));
}

/**
 * 窗户外挂防盗网。广东老城、城中村自建房几乎每扇窗都有，
 * 但远景不该为它增加三角面，所以只在 level 2 生成。
 */
export function addWindowGrille(
  env: BuildEnv,
  f: EdgeFrame,
  y: number,
  t: number,
  width: number,
  height: number,
  metalCol: RGB,
  level: 0 | 1 | 2
) {
  if (level < 2 || width < 0.7 || height < 0.7) return;
  const px = f.p0[0] + f.dx * t + f.nx * 0.14;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.14;
  const yaw = Math.atan2(f.dz, f.dx);
  // 外框
  addBox(env.metal, env.metalCol, px, y + height - 0.04, pz, width, 0.05, 0.05, yaw, metalCol);
  addBox(env.metal, env.metalCol, px, y + 0.02, pz, width, 0.05, 0.05, yaw, shade(metalCol, 0.86));
  for (const s of [-1, 1]) {
    addBox(env.metal, env.metalCol, px + f.dx * (s * width * 0.5), y + height * 0.5, pz + f.dz * (s * width * 0.5), 0.05, height, 0.05, yaw, shade(metalCol, 0.94));
  }
  // 竖杆 + 两道横杆
  const bars = Math.max(2, Math.round(width / 0.55));
  for (let i = 1; i < bars; i++) {
    const u = (i / bars - 0.5) * width;
    addBox(env.metal, env.metalCol, px + f.dx * u, y + height * 0.5, pz + f.dz * u, 0.032, height, 0.032, yaw, metalCol);
  }
  for (const k of [0.34, 0.68]) {
    addBox(env.metal, env.metalCol, px, y + height * k, pz, width, 0.032, 0.032, yaw, metalCol);
  }
}

/** 阳台晾衣杆 + 几件衣服：岭南住宅最日常的立面细节。 */
export function addLaundryRack(
  env: BuildEnv,
  f: EdgeFrame,
  y: number,
  t: number,
  width: number,
  metalCol: RGB,
  level: 0 | 1 | 2
) {
  if (level < 1 || width < 1.2) return;
  const px = f.p0[0] + f.dx * t + f.nx * 0.62;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.62;
  const yaw = Math.atan2(f.dz, f.dx);
  addBox(env.metal, env.metalCol, px, y + 1.55, pz, width, 0.035, 0.035, yaw, metalCol);
  addBox(env.metal, env.metalCol, px, y + 1.22, pz, width, 0.025, 0.025, yaw, shade(metalCol, 0.9));
  const cloth: RGB[] = [
    [0.9, 0.88, 0.8],
    [0.78, 0.42, 0.38],
    [0.45, 0.58, 0.68],
  ];
  for (let i = 0; i < 3; i++) {
    const u = (i / 2 - 0.5) * width * 0.62;
    const w = Math.min(0.62, width * 0.18);
    addBox(env.trim, env.trimCol, px + f.dx * u, y + 1.2, pz + f.dz * u, w, 0.62, 0.025, yaw, cloth[i], 0.9);
  }
}

/** 关闭的卷帘门：城镇临街商铺最常见的底层界面。 */
export function addRollerShutter(
  env: BuildEnv,
  f: EdgeFrame,
  t: number,
  width: number,
  y: number,
  h: number,
  metalCol: RGB
) {
  if (width < 0.8 || h < 0.8) return;
  const px = f.p0[0] + f.dx * t + f.nx * 0.08;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.08;
  const yaw = Math.atan2(f.dz, f.dx);
  // 门洞边框
  addBox(env.trim, env.trimCol, px, y + h + 0.08, pz, width + 0.22, 0.16, 0.16, yaw, shade(metalCol, 1.05));
  addBox(env.trim, env.trimCol, px, y - 0.06, pz, width + 0.16, 0.12, 0.22, yaw, shade(metalCol, 0.8));
  for (const s of [-1, 1]) {
    addBox(env.trim, env.trimCol, px + f.dx * (s * (width / 2 + 0.06)), y + h / 2, pz + f.dz * (s * (width / 2 + 0.06)), 0.12, h, 0.14, yaw, shade(metalCol, 0.92));
  }
  // 横向瓦楞
  const n = Math.max(4, Math.round(h / 0.18));
  for (let i = 0; i < n; i++) {
    const yy = y + (i / n) * h;
    addBox(env.metal, env.metalCol, px, yy, pz, width, Math.max(0.05, h / n - 0.015), 0.035, yaw, i % 2 === 0 ? metalCol : shade(metalCol, 0.78));
  }
  // 底梁
  addBox(env.metal, env.metalCol, px, y - 0.01, pz, width + 0.08, 0.08, 0.12, yaw, shade(metalCol, 0.62));
}

/** 屋顶加建：蓝/红压型钢板棚、楼梯间旁的小出租房。 */
export function addRooftopShed(
  env: BuildEnv,
  cx: number,
  y: number,
  cz: number,
  w: number,
  d: number,
  h: number,
  yaw: number,
  panelCol: RGB,
  roofCol: RGB
) {
  if (w < 1.4 || d < 1.2 || h < 1.2) return;
  const wallH = Math.min(h, 2.3);
  addBox(env.metal, env.metalCol, cx, y + wallH * 0.5, cz, w, wallH, d, yaw, panelCol);
  addBox(env.trim, env.trimCol, cx, y + wallH + 0.06, cz, w + 0.28, 0.12, d + 0.28, yaw, roofCol);
  // 屋面瓦楞
  for (let i = 0; i < 3; i++) {
    const u = ((i + 0.5) / 3 - 0.5) * (w - 0.3);
    addBox(env.metal, env.metalCol, cx + Math.cos(yaw) * u, y + wallH + 0.13, cz + Math.sin(yaw) * u, 0.05, 0.03, d, yaw, shade(roofCol, 0.82));
  }
}


export function addSignPanel(
  env: BuildEnv,
  f: EdgeFrame,
  t: number,
  width: number,
  y: number,
  h: number,
  cell: number,
  col: RGB,
  backing = true
) {
  const cx = f.p0[0] + f.dx * t + f.nx * 0.08;
  const cz = f.p0[1] + f.dz * t + f.nz * 0.08;
  // 招牌面再往前让 6cm，否则会被同中心的深色背板整块盖住（横匾只剩一块纯色板）。
  const sx = cx + f.nx * 0.06;
  const sz = cz + f.nz * 0.06;
  const n: V3 = [f.nx, 0, f.nz];
  const right: V3 = [f.nz, 0, -f.nx];
  const p0: V3 = [sx - right[0] * width * 0.5, y, sz - right[2] * width * 0.5];
  const p1: V3 = [sx + right[0] * width * 0.5, y, sz + right[2] * width * 0.5];
  const colI = cell % SIGN_COLS;
  const rowI = Math.floor(cell / SIGN_COLS) % SIGN_ROWS;
  const u0 = colI / SIGN_COLS;
  const u1 = (colI + 1) / SIGN_COLS;
  const v1 = 1 - rowI / SIGN_ROWS;
  const v0 = 1 - (rowI + 1) / SIGN_ROWS;
  if (backing) {
    addBox(
      env.trim,
      env.trimCol,
      cx,
      y - 0.06,
      cz,
      width + 0.16,
      h + 0.12,
      0.08,
      Math.atan2(f.dz, f.dx),
      shade(col, 0.38)
    );
  }
  addQuad(
    env.sign,
    env.signCol,
    [
      [p0[0], y, p0[2]],
      [p1[0], y, p1[2]],
      [p1[0], y + h, p1[2]],
      [p0[0], y + h, p0[2]],
    ],
    n,
    [1, 1, 1],
    [
      [u0, v0],
      [u1, v0],
      [u1, v1],
      [u0, v1],
    ]
  );
}

/** 转角凸窗：从二层通到顶的玻璃角窗，给方盒子一个明确的竖向收边。 */
export function addCornerBay(
  env: BuildEnv,
  pts: number[][],
  corner: number,
  y0: number,
  y1: number,
  width: number,
  depth: number,
  trimCol: RGB,
  glassCol: RGB,
  floorH: number,
  level: 0 | 1 | 2
) {
  const n = pts.length;
  const i = ((corner % n) + n) % n;
  const p = pts[i];
  const fa = edgeFrame(pts, (i - 1 + n) % n);
  const fb = edgeFrame(pts, i);
  let bx = fa.nx + fb.nx;
  let bz = fa.nz + fb.nz;
  const bl = Math.hypot(bx, bz);
  if (bl < 0.2) return;
  bx /= bl;
  bz /= bl;
  const cx = p[0] + bx * (depth * 0.42);
  const cz = p[1] + bz * (depth * 0.42);
  const yaw = Math.atan2(fb.dz, fb.dx);
  const h = y1 - y0;
  if (h < 2.4) return;
  addBox(env.glass, env.glassCol, cx, y0 + 0.2, cz, width, h - 0.35, depth, yaw, glassCol, 0.93);
  addBox(env.trim, env.trimCol, cx, y0, cz, width + 0.16, 0.2, depth + 0.12, yaw, trimCol);
  addBox(env.trim, env.trimCol, cx, y1 - 0.12, cz, width + 0.2, 0.18, depth + 0.16, yaw, trimCol);
  // 每层一道横框，远看是叠起来的角窗而不是一块玻璃柱。
  const floors = Math.max(1, Math.round(h / Math.max(2.6, floorH)));
  for (let f = 1; f < floors; f++) {
    const y = y0 + (f / floors) * h;
    addBox(env.trim, env.trimCol, cx, y, cz, width + 0.1, 0.1, depth + 0.08, yaw, shade(trimCol, 0.9));
  }
  if (level >= 2) {
    for (let f = 0; f < floors; f++) {
      const y = y0 + ((f + 0.5) / floors) * h;
      addBox(env.metal, env.metalCol, cx, y - 0.25, cz, 0.05, 0.5, depth + 0.04, yaw, shade(trimCol, 0.55));
    }
  }
}

/** 垂直挑出的侧招：垂直于立面，沿街看得到文字，是商业街最有效的识别物。 */
export function addBladeSign(
  env: BuildEnv,
  f: EdgeFrame,
  t: number,
  depth: number,
  y: number,
  h: number,
  cell: number,
  col: RGB
) {
  const wx = f.p0[0] + f.dx * t;
  const wz = f.p0[1] + f.dz * t;
  const ax = wx + f.nx * 0.12;
  const az = wz + f.nz * 0.12;
  const bx = wx + f.nx * (0.12 + depth);
  const bz = wz + f.nz * (0.12 + depth);
  const colI = cell % SIGN_COLS;
  const rowI = Math.floor(cell / SIGN_COLS) % SIGN_ROWS;
  const u0 = colI / SIGN_COLS;
  const u1 = (colI + 1) / SIGN_COLS;
  const v1 = 1 - rowI / SIGN_ROWS;
  const v0 = 1 - (rowI + 1) / SIGN_ROWS;
  // 吊杆 + 底板
  addBox(env.metal, env.metalCol, (ax + bx) / 2, y + h + 0.14, (az + bz) / 2, 0.06, 0.06, depth, Math.atan2(f.nz, f.nx), shade(col, 0.55));
  addBox(env.trim, env.trimCol, (ax + bx) / 2, y - 0.04, (az + bz) / 2, depth + 0.06, 0.08, 0.12, Math.atan2(f.nz, f.nx), shade(col, 0.42));
  // 正反两面各一张，保证两侧文字都不镜像
  addQuad(
    env.sign,
    env.signCol,
    [
      [ax, y, az],
      [bx, y, bz],
      [bx, y + h, bz],
      [ax, y + h, az],
    ],
    [f.dx, 0, f.dz],
    [1, 1, 1],
    [
      [u0, v0],
      [u1, v0],
      [u1, v1],
      [u0, v1],
    ]
  );
  addQuad(
    env.sign,
    env.signCol,
    [
      [bx, y, bz],
      [ax, y, az],
      [ax, y + h, az],
      [bx, y + h, bz],
    ],
    [-f.dx, 0, -f.dz],
    [1, 1, 1],
    [
      [u1, v0],
      [u0, v0],
      [u0, v1],
      [u1, v1],
    ]
  );
}

/** 屋顶广告牌（自带两根立柱）。 */
export function addBillboard(
  env: BuildEnv,
  cx: number,
  y: number,
  cz: number,
  w: number,
  h: number,
  yaw: number,
  cell: number,
  metalCol: RGB
) {
  const nx = Math.sin(yaw);
  const nz = Math.cos(yaw);
  const rightX = nz;
  const rightZ = -nx;
  const p0: V3 = [cx - rightX * w * 0.5, y, cz - rightZ * w * 0.5];
  const p1: V3 = [cx + rightX * w * 0.5, y, cz + rightZ * w * 0.5];
  const colI = cell % SIGN_COLS;
  const rowI = Math.floor(cell / SIGN_COLS) % SIGN_ROWS;
  const u0 = colI / SIGN_COLS;
  const u1 = (colI + 1) / SIGN_COLS;
  const v1 = 1 - rowI / SIGN_ROWS;
  const v0 = 1 - (rowI + 1) / SIGN_ROWS;
  addQuad(
    env.sign,
    env.signCol,
    [p0, p1, [p1[0], y + h, p1[2]], [p0[0], y + h, p0[2]]],
    [nx, 0, nz],
    [1, 1, 1],
    [
      [u0, v0],
      [u1, v0],
      [u1, v1],
      [u0, v1],
    ]
  );
  // 背板 + 立柱 + 检修马道
  addBox(env.metal, env.metalCol, cx - nx * 0.12, y - 0.1, cz - nz * 0.12, w, h, 0.14, yaw, shade(metalCol, 0.55));
  for (const s of [-0.38, 0.38]) {
    const px = cx + rightX * w * s;
    const pz = cz + rightZ * w * s;
    addBox(env.metal, env.metalCol, px, y - 3.2, pz, 0.18, 3.2, 0.18, yaw, metalCol);
  }
  addBox(env.metal, env.metalCol, cx, y - 0.5, cz, w, 0.08, 0.5, yaw, metalCol);
}

export function addWaterTank(env: BuildEnv, cx: number, y: number, cz: number, r: number, h: number, metalCol: RGB) {
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    addBox(env.metal, env.metalCol, cx + Math.cos(a) * r * 0.62, y, cz + Math.sin(a) * r * 0.62, 0.12, 0.9, 0.12, 0, shade(metalCol, 0.7));
  }
  addCylinder(env.metal, env.metalCol, cx, y + 0.9, cz, r, r, y + 0.9 + h, 10, metalCol);
  addCylinder(env.metal, env.metalCol, cx, y + 0.9 + h, cz, r * 0.6, r * 0.6, y + 1.05 + h, 10, shade(metalCol, 0.85));
  // 爬梯
  addBox(env.metal, env.metalCol, cx + r + 0.08, y + 0.9, cz, 0.05, h, 0.28, 0, shade(metalCol, 0.6));
}

export function addAntenna(env: BuildEnv, cx: number, y: number, cz: number, h: number, metalCol: RGB, beaconCol: RGB) {
  addCylinder(env.metal, env.metalCol, cx, y, cz, 0.09, 0.05, y + h, 6, metalCol);
  for (let i = 1; i <= 3; i++) {
    const yy = y + (h * i) / 4;
    addBox(env.metal, env.metalCol, cx, yy, cz, 1.1 - i * 0.15, 0.05, 0.05, 0, metalCol);
  }
  addBox(env.sign, env.signCol, cx, y + h, cz, 0.22, 0.22, 0.22, 0, beaconCol);
}

export function addSolarPanel(
  env: BuildEnv,
  cx: number,
  y: number,
  cz: number,
  w: number,
  d: number,
  yaw: number,
  glassCol: RGB,
  metalCol: RGB
) {
  addBox(env.glass, env.glassCol, cx, y + 0.22, cz, w, 0.08, d, yaw, glassCol);
  addBox(env.metal, env.metalCol, cx, y, cz, w, 0.22, 0.08, yaw, metalCol);
  for (const s of [-0.32, 0.32]) {
    addBox(env.metal, env.metalCol, cx + Math.cos(yaw) * w * s, y, cz + Math.sin(yaw) * w * s, 0.08, 0.22, d * 0.8, yaw, shade(metalCol, 0.7));
  }
}

export function addBulkhead(
  env: BuildEnv,
  cx: number,
  y: number,
  cz: number,
  w: number,
  d: number,
  h: number,
  yaw: number,
  wallCol: RGB,
  trimCol: RGB
) {
  addBox(env.wall, env.wallCol, cx, y, cz, w, h, d, yaw, wallCol);
  addBox(env.trim, env.trimCol, cx, y + h, cz, w + 0.24, 0.16, d + 0.24, yaw, trimCol);
  // 门
  const nx = Math.sin(yaw);
  const nz = Math.cos(yaw);
  addBox(env.glass, env.glassCol, cx + nx * (d / 2 + 0.02), y + 0.05, cz + nz * (d / 2 + 0.02), 1.0, 2.1, 0.06, yaw, [0.16, 0.2, 0.22]);
}

export function addStairs(
  env: BuildEnv,
  cx: number,
  y: number,
  cz: number,
  yaw: number,
  steps: number,
  rise: number,
  run: number,
  col: RGB,
  metalCol: RGB
) {
  const dirX = Math.cos(yaw);
  const dirZ = Math.sin(yaw);
  for (let i = 0; i < steps; i++) {
    addBox(
      env.trim,
      env.trimCol,
      cx + dirX * run * (i + 0.5),
      y + rise * i,
      cz + dirZ * run * (i + 0.5),
      run + 0.02,
      rise,
      1.0,
      yaw,
      col,
      0.94
    );
  }
  // 扶手
  const len = steps * run;
  for (const s of [-0.5, 0.5]) {
    const ox = -dirZ * s;
    const oz = dirX * s;
    addBox(env.metal, env.metalCol, cx + dirX * len * 0.5 + ox, y + steps * rise + 0.85, cz + dirZ * len * 0.5 + oz, len, 0.05, 0.05, yaw, metalCol);
    addBox(env.metal, env.metalCol, cx + dirX * len * 0.5 + ox, y + steps * rise * 0.5, cz + dirZ * len * 0.5 + oz, 0.05, steps * rise * 0.5, 0.05, yaw, metalCol);
  }
}

export function addCanopy(
  env: BuildEnv,
  f: EdgeFrame,
  t: number,
  y: number,
  w: number,
  depth: number,
  trimCol: RGB,
  metalCol: RGB,
  accent: RGB
) {
  const cx = f.p0[0] + f.dx * t + f.nx * depth * 0.5;
  const cz = f.p0[1] + f.dz * t + f.nz * depth * 0.5;
  const yaw = Math.atan2(f.dz, f.dx);
  addBox(env.trim, env.trimCol, cx, y, cz, w, 0.2, depth, yaw, trimCol);
  addBox(env.trim, env.trimCol, cx, y + 0.2, cz, w + 0.3, 0.12, 0.24, yaw, accent);
  for (const s of [-0.36, 0.36]) {
    const px = cx + f.dx * w * s + f.nx * depth * 0.42;
    const pz = cz + f.dz * w * s + f.nz * depth * 0.42;
    addBox(env.metal, env.metalCol, px, y + 0.2, pz, 0.06, 3.0, 0.06, yaw, metalCol);
  }
}

export function addAwning(
  env: BuildEnv,
  f: EdgeFrame,
  t: number,
  y: number,
  w: number,
  depth: number,
  col: RGB
) {
  const ax = f.p0[0] + f.dx * (t - w / 2);
  const az = f.p0[1] + f.dz * (t - w / 2);
  const bx = f.p0[0] + f.dx * (t + w / 2);
  const bz = f.p0[1] + f.dz * (t + w / 2);
  const drop = 0.5;
  const p0: V3 = [ax, y, az];
  const p1: V3 = [bx, y, bz];
  const p2: V3 = [bx + f.nx * depth, y - drop, bz + f.nz * depth];
  const p3: V3 = [ax + f.nx * depth, y - drop, az + f.nz * depth];
  const n = norm(vecCross(vecSub(p1, p0), vecSub(p2, p0)));
  addQuad(env.trim, env.trimCol, [p0, p1, p2, p3], n, col);
  addBox(env.metal, env.metalCol, (p2[0] + p3[0]) / 2, y - drop - 0.05, (p2[2] + p3[2]) / 2, w, 0.05, 0.05, Math.atan2(f.dz, f.dx), shade(col, 0.7));
}

export function addColumn(
  env: BuildEnv,
  cx: number,
  y0: number,
  cz: number,
  y1: number,
  r: number,
  col: RGB,
  round = true
) {
  if (round) addCylinder(env.trim, env.trimCol, cx, y0, cz, r, r * 0.92, y1, 8, col);
  else addBox(env.trim, env.trimCol, cx, y0, cz, r * 2, y1 - y0, r * 2, 0, col);
  addBox(env.trim, env.trimCol, cx, y1 - 0.18, cz, r * 2.6, 0.18, r * 2.6, 0, shade(col, 1.05));
  addBox(env.trim, env.trimCol, cx, y0, cz, r * 2.6, 0.2, r * 2.6, 0, shade(col, 0.9));
}

/* ------------------------------------------------------------------ */
/* 查询                                                                */
/* ------------------------------------------------------------------ */

/** 距点最近的边，返回边下标与该边上的参数。 */
export function closestEdge(pts: number[][], x: number, z: number) {
  let best = { i: 0, t: 0.5, d: Infinity };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz || 1;
    let t = ((x - a[0]) * dx + (z - a[1]) * dz) / l2;
    t = clamp(t, 0, 1);
    const px = a[0] + dx * t;
    const pz = a[1] + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best.d) best = { i, t, d };
  }
  return best;
}

/** 在主轴上生成等距点，用于阳台/空调这类成排构件。 */
export function alongEdge(f: EdgeFrame, t0: number, t1: number, n: number): number[] {
  const out: number[] = [];
  const a = clamp(t0, 0, f.len);
  const b = clamp(t1, 0, f.len);
  for (let i = 0; i < n; i++) out.push(a + ((b - a) * (i + 0.5)) / n);
  return out;
}

/** 在屋顶找一个不压到女儿墙的位置。 */
export function roofPoint(f: RoofFrame, u: number, v: number) {
  return localToWorld(f, (u - 0.5) * f.long * 0.78, (v - 0.5) * f.short * 0.78, 0);
}

export function roofKindOf(kind: RoofKind): RoofKind {
  return kind;
}
