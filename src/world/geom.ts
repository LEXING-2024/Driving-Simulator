import * as THREE from 'three';

export class MeshBuilder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  attrs: Record<string, number[]> = {};
  attrSize: Record<string, number> = {};

  attr(name: string, value: number | number[], size = 1) {
    if (!this.attrs[name]) {
      this.attrs[name] = [];
      this.attrSize[name] = size;
    }
    if (Array.isArray(value)) this.attrs[name].push(...value);
    else this.attrs[name].push(value);
  }

  vertex(x: number, y: number, z: number, u = 0, v = 0, nx = 0, ny = 1, nz = 0) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }

  get count() {
    return this.pos.length / 3;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    for (const [name, arr] of Object.entries(this.attrs)) {
      g.setAttribute(name, new THREE.Float32BufferAttribute(arr, this.attrSize[name]));
    }
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** 以中心线生成带状面；每点一个横向 offset（米），返回左右顶点索引 */
export function addRibbon(
  b: MeshBuilder,
  pts: number[][],
  elev: number[],
  width: number,
  yLift: number,
  attrs: { lanes: number; oneway: number; kind: number; bridge: number; width: number },
  _dist?: number[],
  uvScale = 1,
  marks?: number[],
  widths?: number[]
) {
  const n = pts.length;
  if (n < 2) return;
  const normals: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[Math.min(n - 1, i + 1)];
    let dx = p1[0] - p0[0];
    let dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    // 零长段（相邻点重合 / 前后点重合）没有方向：沿用上一个法线，
    // 直接归一化会得到 (0,0)，那一对顶点塌到中心线上，铺面就缺一块。
    if (len < 1e-6) {
      normals.push(i > 0 ? [normals[i - 1][0], normals[i - 1][1]] : [0, 1]);
      continue;
    }
    dx /= len;
    dz /= len;
    // 右侧法线
    normals.push([-dz, dx]);
  }
  let acc = 0;
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const base = b.count;
  for (let i = 0; i < n; i++) {
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    let [nx, nz] = normals[i];
    // miter 限制
    if (i > 0 && i < n - 1) {
      const [ax, az] = normals[i - 1];
      const [bx, bz] = normals[i];
      const mx = ax + bx;
      const mz = az + bz;
      const ml = Math.hypot(mx, mz);
      // 近 180° 折返时两条法线互相抵消，归一化会把法线拧到任意方向（长条尖刺）。
      // 这种情况下退回本点法线，宁可窄一点也不要炸出去。
      if (ml > 1e-3) {
        nx = mx / ml;
        nz = mz / ml;
      }
    }
    const wHere = widths ? Math.max(0.5, widths[i]) : width;
    const hw = wHere / 2;
    const x0 = pts[i][0] - nx * hw;
    const z0 = pts[i][1] - nz * hw;
    const x1 = pts[i][0] + nx * hw;
    const z1 = pts[i][1] + nz * hw;
    const y = elev[i] + yLift;
    b.vertex(x0, y, z0, 0, acc * uvScale, 0, 1, 0);
    b.vertex(x1, y, z1, 1, acc * uvScale, 0, 1, 0);
    // 每个点一次写入两个顶点的属性，否则属性数组只有顶点数的一半，车道线/桥隧标记会整体错位。
    for (let k = 0; k < 2; k++) {
      b.attr('aLanes', attrs.lanes);
      b.attr('aOneWay', attrs.oneway);
      b.attr('aKind', attrs.kind);
      b.attr('aBridge', attrs.bridge);
      b.attr('aWidth', wHere);
      b.attr('aLen', total);
      b.attr('aMark', marks ? marks[i] : 1);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const a = base + i * 2;
    b.quad(a, a + 1, a + 3, a + 2);
  }
}

function pointInTri(p: number[], a: number[], b2: number[], c: number[]) {
  const d1 = (p[0] - b2[0]) * (a[1] - b2[1]) - (a[0] - b2[0]) * (p[1] - b2[1]);
  const d2 = (p[0] - c[0]) * (b2[1] - c[1]) - (b2[0] - c[0]) * (p[1] - c[1]);
  const d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * 耳切三角化：支持凹多边形。
 * 以前这里是扇形三角化（tri(base, base+i, base+i+1)），凹多边形会把凹口整片填实 ——
 * 渠化岛那种「环形扇区」就渲染成一块实心胖月牙，把中间的路面糊掉。
 */
function earClip(pts: number[][]): [number, number, number][] {
  const n = pts.length;
  const out: [number, number, number][] = [];
  if (n < 3) return out;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const c = pts[(i + 1) % n];
    area2 += a[0] * c[1] - c[0] * a[1];
  }
  const idx: number[] = [];
  if (area2 > 0) for (let i = 0; i < n; i++) idx.push(i);
  else for (let i = n - 1; i >= 0; i--) idx.push(i);
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n + 64) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const A = pts[i0];
      const B = pts[i1];
      const C = pts[i2];
      if ((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) <= 1e-9) continue;
      let bad = false;
      for (const k of idx) {
        if (k === i0 || k === i1 || k === i2) continue;
        if (pointInTri(pts[k], A, B, C)) { bad = true; break; }
      }
      if (bad) continue;
      out.push([i0, i1, i2]);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break; // 自交/退化：剩下的用扇形兜底，至少不整块丢面
  }
  for (let i = 1; i < idx.length - 1; i++) out.push([idx[0], idx[i], idx[i + 1]]);
  return out;
}

/** 多边形填充（用于路口核心区/渠化岛），统一走沥青材质。凹多边形按耳切三角化。 */
export function addPolygon(
  b: MeshBuilder,
  poly: number[][],
  y: number,
  attrs: { lanes: number; oneway: number; kind: number; bridge: number; width: number }
) {
  if (poly.length < 3) return;
  const base = b.count;
  for (const [x, z] of poly) {
    b.vertex(x, y, z, x / 12, z / 12, 0, 1, 0);
    b.attr('aLanes', attrs.lanes);
    b.attr('aOneWay', attrs.oneway);
    b.attr('aKind', attrs.kind);
    b.attr('aBridge', attrs.bridge);
    b.attr('aWidth', attrs.width);
    b.attr('aLen', Math.max(4, attrs.width));
    b.attr('aMark', 1);
  }
  for (const [i0, i1, i2] of earClip(poly)) b.tri(base + i0, base + i1, base + i2);
}

/** 生成一条与中心线平行的偏移带（人行道、护栏等） */
export function addOffsetStrip(
  b: MeshBuilder,
  pts: number[][],
  elev: number[],
  offset: number,
  width: number,
  yLift: number,
  attrs: { lanes: number; oneway: number; kind: number; bridge: number; width: number },
  _dist?: number[]
) {
  const shifted: number[][] = [];
  const n = pts.length;
  if (n < 2) return;
  for (let i = 0; i < n; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[Math.min(n - 1, i + 1)];
    let dx = p1[0] - p0[0];
    let dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      // 零长段：没有法线，直接沿用点本身（下面会被 addRibbon 的零长保护吃掉）
      shifted.push([pts[i][0], pts[i][1]]);
      continue;
    }
    dx /= len;
    dz /= len;
    let nx = -dz;
    let nz = dx;
    if (i > 0 && i < n - 1) {
      const p2 = pts[i - 1];
      const p3 = pts[i + 1];
      let ax = p2[1] - p3[1];
      let az = p3[0] - p2[0];
      const al = Math.hypot(ax, az);
      if (al > 1e-3) {
        ax /= al;
        az /= al;
        nx = ax;
        nz = az;
      }
    }
    shifted.push([pts[i][0] + nx * offset, pts[i][1] + nz * offset]);
  }
  // 偏移后可能出现回折/重合点（尖角处两条边互相穿过），直接交给 addRibbon 会织出一根
  // 十几米长的三角“针”，从路肩斜插到草地上。这里按 1.2m 去重，把回折段摊平成一段。
  const clean: number[][] = [];
  const cleanE: number[] = [];
  for (let i = 0; i < shifted.length; i++) {
    const prev = clean[clean.length - 1];
    if (prev && Math.hypot(shifted[i][0] - prev[0], shifted[i][1] - prev[1]) < 1.2) {
      // 末尾点必须保留，否则铺面带会短一截，露出缺口
      if (i === shifted.length - 1) {
        clean[clean.length - 1] = shifted[i];
        cleanE[cleanE.length - 1] = elev[i];
      }
      continue;
    }
    clean.push(shifted[i]);
    cleanE.push(elev[i]);
  }
  if (clean.length < 2) return;
  addRibbon(b, clean, cleanE, width, yLift, attrs);
}

export function canvasTexture(
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  size = 256,
  repeat = 1
) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
