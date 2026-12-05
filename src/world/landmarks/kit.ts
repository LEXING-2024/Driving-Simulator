import * as THREE from 'three';

/**
 * 地标建筑的共享几何工具箱。
 *
 * 这里的每个基元都只写"构件级"细节（瓦垄、斗拱、栏杆、券拱、门窗），
 * 不写雕花；目标是在 30–80m 的观看距离上，轮廓、比例、檐口层次与真实建筑一致。
 *
 * 两个材质桶：
 *   0 = matte（砖石、木构、灰泥）
 *   1 = gloss（琉璃瓦、金饰、玻璃）
 * 世界模式把全部地标并成 2 个 Mesh（2 draw call），展厅模式每座 2 个。
 */

export type C3 = [number, number, number];

export const C = {
  white: [0.9, 0.89, 0.84] as C3,
  plaster: [0.82, 0.8, 0.74] as C3,
  plasterWarm: [0.78, 0.73, 0.63] as C3,
  /** 崇禧塔塔身：实景是白灰墙身 + 红棕腰带，不是整塔朱红 */
  towerRed: [0.52, 0.19, 0.15] as C3,
  /** 白塔身（崇禧塔主体的白灰面） */
  towerWhite: [0.84, 0.81, 0.75] as C3,
  /** 红棕木构件：塔身腰带、倚柱、门窗套 */
  trimRed: [0.47, 0.18, 0.13] as C3,
  red: [0.62, 0.21, 0.17] as C3,
  redDark: [0.46, 0.15, 0.12] as C3,
  redBright: [0.66, 0.24, 0.18] as C3,
  /** 七星岩牌坊朱红圆柱 */
  redColumn: [0.7, 0.24, 0.18] as C3,
  /** 阅江楼：青砖墙 + 朱红木作 */
  brickBlue: [0.47, 0.49, 0.50] as C3,
  brickBlueDark: [0.31, 0.33, 0.345] as C3,
  /** 阅江楼褐红琉璃瓦 */
  roofBrown: [0.33, 0.145, 0.115] as C3,
  roofBrownDark: [0.22, 0.10, 0.08] as C3,
  /** 阅江楼实景：瓦面是近黑的青灰，正脊是偏白的灰塑 */
  roofCharcoal: [0.24, 0.225, 0.215] as C3,
  ridgeLight: [0.46, 0.44, 0.41] as C3,
  /** 披云楼赭橙：木构和瓦面同为橙红，瓦略深 */
  orangeRed: [0.66, 0.29, 0.13] as C3,
  tileOrange: [0.58, 0.24, 0.10] as C3,
  /** 琉璃剪边（七星岩牌坊檐口的金黄边） */
  goldTrim: [0.74, 0.55, 0.20] as C3,
  brick: [0.44, 0.27, 0.22] as C3,
  brickDark: [0.34, 0.21, 0.17] as C3,
  brickGrey: [0.4, 0.39, 0.36] as C3,
  stone: [0.58, 0.56, 0.51] as C3,
  stoneDark: [0.47, 0.46, 0.43] as C3,
  stoneLine: [0.31, 0.3, 0.28] as C3,
  granite: [0.64, 0.63, 0.58] as C3,
  graniteDark: [0.46, 0.46, 0.43] as C3,
  graniteLine: [0.37, 0.37, 0.35] as C3,
  tile: [0.38, 0.37, 0.36] as C3,
  tileDark: [0.24, 0.24, 0.24] as C3,
  tileWarm: [0.44, 0.34, 0.27] as C3,
  // 披云楼、丽谯楼这类"橙琉璃"：比 tileWarm 更橙、更亮，实景是赭黄琉璃瓦。
  tileAmber: [0.56, 0.36, 0.18] as C3,
  tileBlue: [0.4, 0.43, 0.47] as C3,
  // 崇禧塔的瓦面：实景是青灰筒瓦，比 tile 冷、比 tileDark 亮一档，太阳下才不会翻成白盘子
  tileSlate: [0.29, 0.3, 0.32] as C3,
  greenGlaze: [0.25, 0.52, 0.33] as C3,
  greenGlazeDark: [0.14, 0.31, 0.21] as C3,
  green: [0.2, 0.4, 0.27] as C3,
  blue: [0.16, 0.3, 0.42] as C3,
  blueDeep: [0.13, 0.22, 0.35] as C3,
  blueBright: [0.14, 0.42, 0.6] as C3,
  gold: [0.75, 0.58, 0.25] as C3,
  goldBright: [0.9, 0.74, 0.35] as C3,
  wood: [0.34, 0.24, 0.18] as C3,
  woodDark: [0.23, 0.16, 0.12] as C3,
  glass: [0.24, 0.31, 0.37] as C3,
  glassDark: [0.14, 0.2, 0.24] as C3,
  /** 高铁站金属屋面：冷灰蓝，走高光桶 */
  metalRoof: [0.56, 0.61, 0.65] as C3,
  concrete: [0.62, 0.61, 0.58] as C3,
  concreteDark: [0.45, 0.45, 0.43] as C3,
  water: [0.2, 0.32, 0.36] as C3,
};

/** 地标建造只需要 Geo 的这几项；展厅用扁平桩替代，避免加载 17MB world.json。 */
export interface LandmarkGeo {
  groundAt(x: number, z: number): number;
  heightAt(x: number, z: number): number;
  roads?: { n?: string; x: number[][]; b?: number; u?: number }[];
}

export interface PlaqueDef {
  text: string;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  bg: string;
  fg: string;
  /** "none" 时不画金边（现代车站的站名直接印在白色檐带上） */
  border?: string;
  font?: string;
  /** 匾额朝向（绕 Y，弧度）。不填则朝 +Z。 */
  rot?: number;
}

export interface Site {
  b: Solid;
  geo: LandmarkGeo;
  plaques: PlaqueDef[];
  /** 展厅模式：台地、广场按展示尺度收缩，城墙用示范段。 */
  gallery?: boolean;
  /** 城墙示范段（展厅）。 */
  demo?: boolean;
}

interface Buf {
  pos: number[];
  nor: number[];
  col: number[];
  idx: number[];
  n: number;
}

const newBuf = (): Buf => ({ pos: [], nor: [], col: [], idx: [], n: 0 });

/**
 * 材质桶。以前只有"哑光 / 高光"两只桶，全部构件共用一张纯色，
 * 于是砖、瓦、木、石在画面上完全同质——这是"面数够了但还是假"的主因。
 * 现在按材质拆桶，每桶一张可平铺贴图，靠世界坐标三平面投影贴上去。
 */
export const MAT = {
  plaster: 0, // 白灰 / 灰泥墙
  masonry: 1, // 青砖、红砖、条石砌体
  tile: 2, // 灰瓦、褐红瓦（筒瓦垄）
  glaze: 3, // 琉璃瓦（绿 / 黄）
  wood: 4, // 朱红木作、门窗、梁枋
  stone: 5, // 花岗石、台基、栏杆
  paint: 6, // 彩画额枋 / 斗拱
  metal: 7, // 金饰、脊饰、门钉
} as const;

const MAT_COUNT = 8;

/** 颜色 → 材质桶。C 表里的颜色按引用精确匹配，派生色（×0.72 之类）走色相兜底。 */
const matTable = new Map<C3, number>();
const matGuess = new WeakMap<C3, number>();

function registerMat(colors: C3[], mat: number) {
  for (const c of colors) matTable.set(c, mat);
}

function guessMat(c: C3): number {
  const [r, g, b] = c;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const v = mx, sat = mx > 0 ? (mx - mn) / mx : 0;
  if (sat < 0.11) return v > 0.60 ? MAT.plaster : MAT.stone;
  if (g >= r && g >= b) return g - r > 0.06 || g - b > 0.06 ? MAT.glaze : MAT.tile;
  if (r >= g && r >= b) {
    if (b > 0.28 && b > g) return MAT.paint;
    if (r - g > 0.16 && b < 0.3) return v > 0.40 ? MAT.wood : MAT.masonry;
    return MAT.tile;
  }
  return MAT.paint;
}

function matOf(color: C3): number {
  const hit = matTable.get(color);
  if (hit !== undefined) return hit;
  let g = matGuess.get(color);
  if (g === undefined) {
    g = guessMat(color);
    matGuess.set(color, g);
  }
  return g;
}

registerMat([C.white, C.plaster, C.plasterWarm, C.towerWhite, C.concrete, C.concreteDark], MAT.plaster);
registerMat([C.brick, C.brickDark, C.brickGrey, C.brickBlue, C.brickBlueDark], MAT.masonry);
registerMat([C.stone, C.stoneDark, C.stoneLine, C.granite, C.graniteDark, C.graniteLine], MAT.stone);
registerMat(
  [C.tile, C.tileDark, C.tileWarm, C.tileAmber, C.tileBlue, C.tileSlate, C.roofBrown, C.roofBrownDark, C.tileOrange],
  MAT.tile
);
registerMat([C.greenGlaze, C.greenGlazeDark], MAT.glaze);
registerMat(
  [C.red, C.redDark, C.redBright, C.redColumn, C.trimRed, C.towerRed, C.orangeRed, C.wood, C.woodDark],
  MAT.wood
);
registerMat([C.blue, C.blueDeep, C.blueBright, C.green], MAT.paint);
registerMat([C.gold, C.goldBright, C.goldTrim, C.metalRoof, C.glass, C.glassDark], MAT.metal);

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/**
 * 颜色表按 sRGB 书写（美术直觉），但 three.js 的顶点色按线性空间参与光照。
 * 不转换的话所有材质会整体发灰发白（尤其灰瓦、石台、深色木构）。
 * 用数组引用做缓存，避免每个三角形都建对象。
 */
const linCache = new WeakMap<C3, C3>();
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
function lin(c: C3): C3 {
  let out = linCache.get(c);
  if (!out) {
    out = [toLinear(c[0]), toLinear(c[1]), toLinear(c[2])];
    linCache.set(c, out);
  }
  return out;
}

/** 一个几何体（可合并多个地标），按材质分桶。 */
export class Solid {
  private bufs: Buf[] = Array.from({ length: MAT_COUNT * 2 }, newBuf);
  private mat = -1;
  private glossOn = false;
  private xf: { cx: number; cz: number; c: number; s: number } | null = null;
  /**
   * 主体包围盒：默认记录所有顶点；`core = false` 期间加的构件（台地、树、香炉、
   * 石狮等配景）不计入。展厅用它来取景，避免被 54m 广场或树冠把镜头拉远。
   */
  private coreMark = true;
  private cmin = [Infinity, Infinity, Infinity];
  private cmax = [-Infinity, -Infinity, -Infinity];

  /** 之后的构件走哪个材质桶。 */
  set gloss(v: boolean) {
    this.glossOn = v;
  }

  /** 强制指定材质桶（-1 = 按颜色自动判定），用于树这类"颜色对但材质不对"的构件。 */
  setMat(v: number) {
    this.mat = v;
  }

  /** 之后的构件是否计入主体包围盒（false = 配景）。 */
  set core(v: boolean) {
    this.coreMark = v;
  }

  /** 之后构件按这个局部坐标系旋转；用完必须 clearYaw()。 */
  setYaw(cx: number, cz: number, yaw: number) {
    this.xf = { cx, cz, c: Math.cos(yaw), s: Math.sin(yaw) };
  }

  clearYaw() {
    this.xf = null;
  }

  private map(p: number[]) {
    const f = this.xf;
    if (!f) return p;
    const dx = p[0] - f.cx;
    const dz = p[2] - f.cz;
    return [f.cx + dx * f.c - dz * f.s, p[1], f.cz + dx * f.s + dz * f.c];
  }

  private tri(a0: number[], b0: number[], c0: number[], color: C3) {
    const a = this.map(a0);
    const b = this.map(b0);
    const c = this.map(c0);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const buf = this.bufs[(this.mat >= 0 ? this.mat : matOf(color)) * 2 + (this.glossOn ? 1 : 0)];
    const cc = lin(color);
    for (const p of [a, b, c]) {
      buf.pos.push(p[0], p[1], p[2]);
      buf.nor.push(nx, ny, nz);
      buf.col.push(cc[0], cc[1], cc[2]);
      if (this.coreMark) {
        for (let k = 0; k < 3; k++) {
          if (p[k] < this.cmin[k]) this.cmin[k] = p[k];
          if (p[k] > this.cmax[k]) this.cmax[k] = p[k];
        }
      }
    }
    buf.idx.push(buf.n, buf.n + 1, buf.n + 2);
    buf.n += 3;
  }

  private quad(a: number[], b: number[], c: number[], d: number[], color: C3) {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  /** 朝向参考点的四边形：自动纠正绕向，专给参数化屋面用。 */
  private quadRef(a: number[], b: number[], c: number[], d: number[], color: C3, ref: number[]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const mx = (a[0] + b[0] + c[0] + d[0]) / 4 - ref[0];
    const my = (a[1] + b[1] + c[1] + d[1]) / 4 - ref[1];
    const mz = (a[2] + b[2] + c[2] + d[2]) / 4 - ref[2];
    if (nx * mx + ny * my + nz * mz >= 0) this.quad(a, b, c, d, color);
    else this.quad(a, d, c, b, color);
  }

  /** 对外暴露的四边形 / 三角形（可给参考点自动纠正绕向）。 */
  quadW(a: number[], b: number[], c: number[], d: number[], color: C3, ref?: number[]) {
    if (ref) this.quadRef(a, b, c, d, color, ref);
    else this.quad(a, b, c, d, color);
  }

  /**
   * 任意两点之间的方管：斜拉索、桁架斜撑、网架杆件都用它。
   * 以 p1→p2 为轴，横截面 w（水平）× h（竖向），生成 4 个侧面。
   */
  bar(p1: number[], p2: number[], w: number, h: number, color: C3, ref?: number[]) {
    const ax = p2[0] - p1[0];
    const ay = p2[1] - p1[1];
    const az = p2[2] - p1[2];
    const len = Math.hypot(ax, ay, az) || 1;
    const ux = ax / len;
    const uy = ay / len;
    const uz = az / len;
    // n1 = u × up，水平法向；u 竖直时退化，改取 X 轴
    let n1x = uz;
    let n1z = -ux;
    let n1l = Math.hypot(n1x, n1z);
    if (n1l < 1e-4) {
      n1x = 1;
      n1z = 0;
      n1l = 1;
    }
    n1x /= n1l;
    n1z /= n1l;
    // n2 = u × n1，另一个横截面方向
    const n2x = uy * n1z;
    const n2y = uz * n1x - ux * n1z;
    const n2z = -uy * n1x;
    const hw = w / 2;
    const hh = h / 2;
    const at = (p: number[], s1: number, s2: number) => [
      p[0] + n1x * hw * s1 + n2x * hh * s2,
      p[1] + n2y * hh * s2,
      p[2] + n1z * hw * s1 + n2z * hh * s2,
    ];
    const A = [at(p1, -1, -1), at(p1, 1, -1), at(p1, 1, 1), at(p1, -1, 1)];
    const B = [at(p2, -1, -1), at(p2, 1, -1), at(p2, 1, 1), at(p2, -1, 1)];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quadW(A[i], A[j], B[j], B[i], color, ref);
    }
  }

  triW(a: number[], b: number[], c: number[], color: C3, ref?: number[]) {
    if (!ref) { this.tri(a, b, c, color); return; }
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = (a[0] + b[0] + c[0]) / 3 - ref[0];
    const my = (a[1] + b[1] + c[1]) / 3 - ref[1];
    const mz = (a[2] + b[2] + c[2]) / 3 - ref[2];
    if (nx * mx + ny * my + nz * mz >= 0) this.tri(a, b, c, color);
    else this.tri(a, c, b, color);
  }

  /** 轴对齐长方体，y0 是底面。 */
  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, color: C3) {
    const hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
    const p = (dx: number, y: number, dz: number) => [cx + dx, y, cz + dz];
    const a0 = p(-hx, y0, -hz), b0 = p(hx, y0, -hz), c0 = p(hx, y0, hz), d0 = p(-hx, y0, hz);
    const a1 = p(-hx, y1, -hz), b1 = p(hx, y1, -hz), c1 = p(hx, y1, hz), d1 = p(-hx, y1, hz);
    this.quad(a1, d1, c1, b1, color);
    this.quad(a0, b0, c0, d0, color);
    this.quad(a0, a1, b1, b0, color);
    this.quad(d0, c0, c1, d1, color);
    this.quad(a0, d0, d1, a1, color);
    this.quad(b0, b1, c1, c0, color);
  }

  /** 绕 Y 轴旋转的长方体。yaw 是局部 +X 转到世界方向的角度。 */
  boxRot(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, color: C3, yaw: number) {
    const hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const p = (dx: number, y: number, dz: number) => [cx + dx * c - dz * s, y, cz + dx * s + dz * c];
    const a0 = p(-hx, y0, -hz), b0 = p(hx, y0, -hz), c0 = p(hx, y0, hz), d0 = p(-hx, y0, hz);
    const a1 = p(-hx, y1, -hz), b1 = p(hx, y1, -hz), c1 = p(hx, y1, hz), d1 = p(-hx, y1, hz);
    this.quad(a1, d1, c1, b1, color);
    this.quad(a0, b0, c0, d0, color);
    this.quad(a0, a1, b1, b0, color);
    this.quad(d0, c0, c1, d1, color);
    this.quad(a0, d0, d1, a1, color);
    this.quad(b0, b1, c1, c0, color);
  }

  /** 矩形棱台。 */
  frustum(cx: number, y0: number, cz: number, w0: number, d0: number, w1: number, d1: number, h: number, color: C3) {
    const y1 = y0 + h;
    const hx0 = w0 / 2, hz0 = d0 / 2, hx1 = w1 / 2, hz1 = d1 / 2;
    const b0 = [cx - hx0, y0, cz - hz0], b1 = [cx + hx0, y0, cz - hz0];
    const b2 = [cx + hx0, y0, cz + hz0], b3 = [cx - hx0, y0, cz + hz0];
    const t0 = [cx - hx1, y1, cz - hz1], t1 = [cx + hx1, y1, cz - hz1];
    const t2 = [cx + hx1, y1, cz + hz1], t3 = [cx - hx1, y1, cz + hz1];
    this.quad(b1, b0, t0, t1, color);
    this.quad(b2, b1, t1, t2, color);
    this.quad(b3, b2, t2, t3, color);
    this.quad(b0, b3, t3, t0, color);
    if (w1 > 0.01 && d1 > 0.01) this.quad(t0, t3, t2, t1, color);
  }

  /** n 边形棱柱 / 棱台（r1 给 0 就是锥）。底面封口。 */
  prism(cx: number, y0: number, cz: number, r0: number, h: number, color: C3, sides = 8, r1 = r0) {
    const y1 = y0 + h;
    const ring0: number[][] = [];
    const ring1: number[][] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      ring0.push([cx + Math.cos(a) * r0, y0, cz + Math.sin(a) * r0]);
      ring1.push([cx + Math.cos(a) * r1, y1, cz + Math.sin(a) * r1]);
    }
    const c0 = [cx, y0, cz];
    const c1 = [cx, y1, cz];
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (r1 > 0.01) this.quad(ring0[i], ring1[i], ring1[j], ring0[j], color);
      else this.tri(ring0[i], c1, ring0[j], color);
      this.tri(c0, ring0[j], ring0[i], color);
    }
    if (r1 > 0.01) {
      for (let i = 0; i < sides; i++) this.tri(c1, ring1[(i + 1) % sides], ring1[i], color);
    }
  }

  /** 两坡顶（山墙三角朝外）。 */
  gable(cx: number, y0: number, cz: number, w: number, d: number, h: number, color: C3) {
    const hw = w / 2, hd = d / 2;
    const a = [cx - hw, y0, cz - hd], b = [cx + hw, y0, cz - hd];
    const c = [cx + hw, y0, cz + hd], d0 = [cx - hw, y0, cz + hd];
    const e = [cx - hw, y0 + h, cz], f = [cx + hw, y0 + h, cz];
    this.quad(a, b, f, e, color);
    this.quad(d0, c, f, e, color);
    this.tri(a, d0, e, color);
    this.tri(b, f, c, color);
  }

  /* ----------------------------- 屋面系统 ----------------------------- */

  /**
   * 庑殿顶 / 歇山主体：檐口起翘 + 举折曲面 + 瓦垄 + 正脊鸱吻。
   * ridge 给 0.02 就是攒尖顶（四角攒尖）。
   */
  roofHip(
    cx: number,
    y0: number,
    cz: number,
    w: number,
    d: number,
    h: number,
    color: C3,
    opts: {
      ridge?: number;
      upturn?: number;
      steps?: number;
      seg?: number;
      tiles?: number;
      eave?: C3;
      ridgeColor?: C3;
      ornament?: boolean;
      tileEnds?: boolean;
      eaveH?: number;
    } = {}
  ) {
    const hw = w / 2, hd = d / 2;
    const rw = opts.ridge ?? Math.min(w * 0.9, w * 0.42);
    const rl = rw / 2;
    const steps = opts.steps ?? 7;
    const seg = opts.seg ?? Math.max(4, Math.round(Math.max(w, d) / 2.2));
    // 起翘不能超过屋架高度的一定比例，否则檐口会翻卷、单面片被背面剔除成洞。
    const up = Math.min(opts.upturn ?? clamp(w * 0.045, 0.35, 1.4), h * 0.24);
    const tile = opts.tiles ?? 0;
    // 瓦垄要靠明暗对比读出来：同色只差 18% 在 50m 外等于没有，压到 0.62 才是真实的"瓦楞"。
    const tileCol: C3 = [color[0] * 0.72, color[1] * 0.72, color[2] * 0.72];
    const eaveCol = opts.eave ?? ([color[0] * 1.18, color[1] * 1.18, color[2] * 1.18] as C3);
    const ref = [cx, y0 - 0.5, cz];

    const pt = (side: number, u: number, t: number): number[] => {
      let ex: number, ez: number, tx: number, tz: number;
      if (side === 0) {
        ex = -hw + u * w; ez = hd; tx = clamp(ex, -rl, rl); tz = 0;
      } else if (side === 1) {
        ex = hw; ez = -hd + u * d; tx = rl; tz = 0;
      } else if (side === 2) {
        ex = hw - u * w; ez = -hd; tx = clamp(ex, -rl, rl); tz = 0;
      } else {
        ex = -hw; ez = hd - u * d; tx = -rl; tz = 0;
      }
      const x = cx + ex + (tx - ex) * t;
      const z = cz + ez + (tz - ez) * t;
      const along = Math.min(u, 1 - u) * (side === 0 || side === 2 ? w : d);
      const cw = Math.pow(Math.max(0, 1 - along / 3.2), 2);
      const y = y0 + h * Math.pow(t, 1.45) + up * cw * Math.pow(1 - t, 2);
      return [x, y, z];
    };

    for (let s = 0; s < 4; s++) {
      for (let j = 0; j < seg; j++) {
        const u0 = j / seg, u1 = (j + 1) / seg;
        for (let i = 0; i < steps; i++) {
          const t0 = i / steps, t1 = (i + 1) / steps;
          this.quadRef(pt(s, u0, t0), pt(s, u1, t0), pt(s, u1, t1), pt(s, u0, t1), color, ref);
        }
      }
      // 瓦垄
      if (tile > 0) {
        const sideLen = s === 0 || s === 2 ? w : d;
        const rows = Math.min(76, Math.max(3, Math.floor(sideLen / tile)));
        for (let k = 0; k < rows; k++) {
          const u = (k + 0.5) / rows;
          const du = 0.42 / rows;
          for (let i = 0; i < 3; i++) {
            const t0 = 0.06 + (i / 3) * 0.94, t1 = 0.06 + ((i + 1) / 3) * 0.94;
            const a = pt(s, u - du, t0), b = pt(s, u + du, t0);
            const c = pt(s, u + du, t1), d2 = pt(s, u - du, t1);
            for (const p of [a, b, c, d2]) p[1] += 0.1 + 0.05 * (1 - t0);
            // 参考点必须跟着这块瓦走。写死 [0,1,0] 时，只要屋面低于 y=1 法线就会被翻到朝下，
            // 整片瓦垄在光里变成全黑（鼎湖山牌坊灰瓦就是这么黑的）。
            const rfx = (a[0] + b[0] + c[0] + d2[0]) / 4;
            const rfy = (a[1] + b[1] + c[1] + d2[1]) / 4;
            const rfz = (a[2] + b[2] + c[2] + d2[2]) / 4;
            this.quadRef(a, b, c, d2, tileCol, [rfx, rfy - 0.6, rfz]);
          }
        }
        if (opts.tileEnds !== false) {
          for (let k = 0; k < rows; k++) {
            const u = (k + 0.5) / rows;
            const p = pt(s, u, 0.01);
            this.box(p[0], p[1] - 0.02, p[2], 0.12, 0.08, 0.12, color);
          }
        }
      }
    }

    // 檐口封边
    const eaveBand = (side: number) => {
      const segs = 10;
      for (let j = 0; j < segs; j++) {
        const a = pt(side, j / segs, 0);
        const b = pt(side, (j + 1) / segs, 0);
        const a2 = [a[0], a[1] - (opts.eaveH ?? 0.34), a[2]];
        const b2 = [b[0], b[1] - (opts.eaveH ?? 0.34), b[2]];
        this.quadRef(a, b, b2, a2, eaveCol, [0, 0, 0]);
      }
    };
    for (let s = 0; s < 4; s++) eaveBand(s);

    // 檐下椽子：中式屋檐最容易辨认的构造，一排方椽头 + 檐口出的连檐。
    // 以前檐下是空的，近看就是一块悬空的板；加上这排椽头，进深和厚度立刻出来。
    for (let s = 0; s < 4; s++) {
      const sideLen = s === 0 || s === 2 ? w : d;
      const n = Math.max(3, Math.round(sideLen / 0.55));
      const yawS = s === 0 ? 0 : s === 1 ? Math.PI / 2 : s === 2 ? 0 : Math.PI / 2;
      for (let k = 0; k < n; k++) {
        const u = (k + 0.5) / n;
        const a = pt(s, u, 0);
        const b = pt(s, u, 0.1);
        const dxx = b[0] - a[0], dzz = b[2] - a[2];
        const len = Math.hypot(dxx, dzz);
        const yawR = Math.atan2(dzz, dxx);
        this.boxRot(
          (a[0] + b[0]) / 2,
          a[1] - 0.30,
          (a[2] + b[2]) / 2,
          len,
          0.13,
          0.085,
          eaveCol,
          yawR
        );
        // 椽头露在檐口外一点
        this.boxRot(
          a[0] + Math.cos(yawR) * 0.06,
          a[1] - 0.30,
          a[2] + Math.sin(yawR) * 0.06,
          0.16,
          0.15,
          0.13,
          opts.ridgeColor ?? C.tileDark,
          yawR
        );
      }
      void yawS;
    }

    // 戗脊：沿四条垂脊从檐角连到正脊端。以前这里用三根悬空的小方盒做"翘角"，
    // 远看像黑色天线；改成贴着屋面的连续脊线，轮廓和真实庑殿/歇山一致。
    for (let s = 0; s < 4; s++) {
      const N = 6;
      for (let i = 0; i < N; i++) {
        const t0 = 0.015 + (i / N) * 0.97;
        const t1 = 0.015 + ((i + 1) / N) * 0.97;
        const A = pt(s, 0, t0);
        const B = pt(s, 0, t1);
        A[1] += 0.1;
        B[1] += 0.1;
        const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2, mz = (A[2] + B[2]) / 2;
        const len = Math.hypot(B[0] - A[0], B[2] - A[2]) + 0.08;
        const yaw2 = Math.atan2(B[2] - A[2], B[0] - A[0]);
        this.boxRot(mx, my - 0.07, mz, len, 0.17, 0.24, opts.ridgeColor ?? C.tileDark, yaw2);
      }
    }

    // 正脊 + 鸱吻
    const rc = opts.ridgeColor ?? C.tileDark;
    if (rw > 0.3) {
      this.box(cx, y0 + h + 0.02, cz, rw + 0.5, 0.34, 0.52, rc);
      if (opts.ornament !== false) {
        for (const sx of [-1, 1]) this.chiwen(cx + sx * (rw / 2 + 0.25), y0 + h + 0.1, cz, 0.85, rc);
      }
    } else {
      this.prism(cx, y0 + h - 0.05, cz, 0.42, 0.5, rc, 8, 0.05);
      this.prism(cx, y0 + h + 0.4, cz, 0.3, 0.9, C.gold, 8, 0.02);
    }
  }

  /** 悬山 / 硬山两坡屋面，带举折、瓦垄、正脊。 */
  roofGable(
    cx: number,
    y0: number,
    cz: number,
    w: number,
    d: number,
    h: number,
    color: C3,
    opts: { tiles?: number; upturn?: number; ridgeColor?: C3; steps?: number; seg?: number; gableWall?: C3 } = {}
  ) {
    const hw = w / 2, hd = d / 2;
    const steps = opts.steps ?? 6;
    const seg = opts.seg ?? Math.max(4, Math.round(w / 1.7));
    const up = opts.upturn ?? clamp(w * 0.03, 0.3, 1.1);
    const tile = opts.tiles ?? 0;
    // 瓦垄必须比屋面暗一档，否则同色 + 几厘米起伏在远景里完全看不见。
    const tileCol: C3 = [color[0] * 0.72, color[1] * 0.72, color[2] * 0.72];
    const rc = opts.ridgeColor ?? C.tileDark;
    const ref = [cx, y0 - 0.5, cz];

    const pt = (side: number, u: number, t: number): number[] => {
      const ex = -hw + u * w;
      const ez = side === 0 ? hd : -hd;
      const tz = 0;
      const x = cx + ex;
      const z = cz + ez + (tz - ez) * t;
      const along = Math.min(u, 1 - u) * w;
      const cw = Math.max(0, 1 - along / 5);
      const y = y0 + h * Math.pow(t, 1.42) + up * cw * Math.pow(1 - t, 2);
      return [x, y, z];
    };

    for (let s = 0; s < 2; s++) {
      for (let j = 0; j < seg; j++) {
        for (let i = 0; i < steps; i++) {
          const u0 = j / seg, u1 = (j + 1) / seg, t0 = i / steps, t1 = (i + 1) / steps;
          this.quadRef(pt(s, u0, t0), pt(s, u1, t0), pt(s, u1, t1), pt(s, u0, t1), color, ref);
        }
      }
      if (tile > 0) {
        const rows = Math.min(70, Math.max(3, Math.floor(w / tile)));
        for (let k = 0; k < rows; k++) {
          const u = (k + 0.5) / rows, du = 0.42 / rows;
          for (let i = 0; i < 3; i++) {
            const t0 = 0.05 + (i / 3) * 0.95, t1 = 0.05 + ((i + 1) / 3) * 0.95;
            const a = pt(s, u - du, t0), b = pt(s, u + du, t0);
            const c = pt(s, u + du, t1), d2 = pt(s, u - du, t1);
            for (const p of [a, b, c, d2]) p[1] += 0.06 + 0.05 * (1 - t0);
            const rfx = (a[0] + b[0] + c[0] + d2[0]) / 4;
            const rfy = (a[1] + b[1] + c[1] + d2[1]) / 4;
            const rfz = (a[2] + b[2] + c[2] + d2[2]) / 4;
            this.quadRef(a, b, c, d2, tileCol, [rfx, rfy - 0.6, rfz]);
          }
        }
      }
    }
    // 山墙三角
    const gw = opts.gableWall ?? color;
    for (const sx of [-1, 1]) {
      const x = cx + sx * hw;
      this.tri([x, y0, cz - hd], [x, y0, cz + hd], [x, y0 + h, cz], gw);
    }
    // 檐口
    for (let s = 0; s < 2; s++) {
      for (let j = 0; j < 6; j++) {
        const a = pt(s, j / 6, 0), b = pt(s, (j + 1) / 6, 0);
        this.quadRef(a, b, [b[0], b[1] - 0.22, b[2]], [a[0], a[1] - 0.22, a[2]], rc, [0, 0, 0]);
      }
    }
    // 瓦当 / 滴水：檐口一排小圆头，是中式屋面最容易被认出的细节
    if (tile > 0) {
      const rows = Math.min(70, Math.max(3, Math.floor(w / tile)));
      for (let s = 0; s < 2; s++) {
        for (let k = 0; k < rows; k++) {
          const p = pt(s, (k + 0.5) / rows, 0.004);
          this.box(p[0], p[1] - 0.05, p[2], 0.11, 0.09, 0.11, color);
        }
      }
    }
    // 正脊
    this.box(cx, y0 + h - 0.06, cz, w + 0.35, 0.3, 0.42, rc);
    for (const sx of [-1, 1]) this.chiwen(cx + sx * (w / 2 + 0.16), y0 + h - 0.02, cz, 0.62, rc);
  }

  /** n 边形攒尖顶（塔顶、亭子、文昌阁）。 */
  roofPyramid(
    cx: number,
    y0: number,
    cz: number,
    r: number,
    h: number,
    sides: number,
    color: C3,
    opts: { upturn?: number; tiles?: number; steps?: number; seg?: number; ornament?: boolean } = {}
  ) {
    const steps = opts.steps ?? 6;
    const seg = opts.seg ?? 5;
    const up = opts.upturn ?? clamp(r * 0.08, 0.2, 1.2);
    const tile = opts.tiles ?? 0;
    const tileCol: C3 = [color[0] * 0.72, color[1] * 0.72, color[2] * 0.72];
    const ref = [cx, y0 - 0.4, cz];
    const stepA = (Math.PI * 2) / sides;
    const corner = (i: number, t: number, k: number): number[] => {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const a = a0 + (a1 - a0) * t;
      const rr = r * (1 - k);
      const local = ((a % stepA) + stepA) % stepA;
      const cornerW = Math.abs((local / stepA) * 2 - 1);
      return [cx + Math.cos(a) * rr, y0 + h * Math.pow(k, 1.35) + up * cornerW * Math.pow(1 - k, 2), cz + Math.sin(a) * rr];
    };
    for (let s = 0; s < sides; s++) {
      for (let j = 0; j < seg; j++) {
        for (let i = 0; i < steps; i++) {
          const t0 = j / seg, t1 = (j + 1) / seg, k0 = i / steps, k1 = (i + 1) / steps;
          this.quadRef(corner(s, t0, k0), corner(s, t1, k0), corner(s, t1, k1), corner(s, t0, k1), color, ref);
        }
      }
      if (tile > 0) {
        const arc = (2 * Math.PI * r) / sides;
        const rows = Math.min(30, Math.max(2, Math.floor(arc / tile)));
        for (let q = 0; q < rows; q++) {
          const t = (q + 0.5) / rows, dt = 0.42 / rows;
          for (let i = 0; i < 3; i++) {
            const k0 = 0.05 + (i / 3) * 0.95, k1 = 0.05 + ((i + 1) / 3) * 0.95;
            const a = corner(s, t - dt, k0), b = corner(s, t + dt, k0);
            const c = corner(s, t + dt, k1), d2 = corner(s, t - dt, k1);
            for (const p of [a, b, c, d2]) p[1] += 0.06 + 0.05 * (1 - k0);
            const rfx = (a[0] + b[0] + c[0] + d2[0]) / 4;
            const rfy = (a[1] + b[1] + c[1] + d2[1]) / 4;
            const rfz = (a[2] + b[2] + c[2] + d2[2]) / 4;
            this.quadRef(a, b, c, d2, tileCol, [rfx, rfy - 0.6, rfz]);
          }
        }
      }
    }
    this.prism(cx, y0 + h - 0.1, cz, r * 0.12, 0.4, C.gold, sides, r * 0.03);
    if (opts.ornament !== false) this.prism(cx, y0 + h + 0.25, cz, 0.26, 1.1, C.gold, 8, 0.02);
  }

  /** 塔身腰部的一圈腰檐：内高外低、檐角起翘，带瓦垄。 */
  eaveRing(
    cx: number,
    y0: number,
    cz: number,
    rIn: number,
    rOut: number,
    drop: number,
    sides: number,
    color: C3,
    opts: { upturn?: number; tiles?: number } = {}
  ) {
    const up = Math.min(opts.upturn ?? clamp(rOut * 0.1, 0.15, 0.8), drop * 0.22);
    // 参考点必须在檐口以下。原来放在 y0+1（屋面之上），整圈腰檐法线被翻成朝下，
    // 于是每层檐都变成一块黑盘子，只剩檐边一条亮线。
    const ref = [cx, y0 - drop - 1.0, cz];
    const stepA = (Math.PI * 2) / sides;
    const pt = (a: number, t: number): number[] => {
      const rr = rIn + (rOut - rIn) * t;
      const local = ((a % stepA) + stepA) % stepA;
      const cornerW = Math.pow(Math.abs((local / stepA) * 2 - 1), 4);
      return [
        cx + Math.cos(a) * rr,
        y0 - drop * t + up * cornerW * Math.pow(1 - t, 3),
        cz + Math.sin(a) * rr,
      ];
    };
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2;
      const a1 = ((s + 1) / sides) * Math.PI * 2;
      const seg = 5;
      for (let j = 0; j < seg; j++) {
        for (let i = 0; i < 2; i++) {
          const t0 = j / seg, t1 = (j + 1) / seg;
          const k0 = i / 2, k1 = (i + 1) / 2;
          const A = pt(a0 + (a1 - a0) * t0, k0), B = pt(a0 + (a1 - a0) * t1, k0);
          const Cq = pt(a0 + (a1 - a0) * t1, k1), D = pt(a0 + (a1 - a0) * t0, k1);
          this.quadRef(A, B, Cq, D, color, ref);
        }
      }
      if (opts.tiles) {
        const rows = Math.min(16, Math.max(2, Math.floor(((2 * Math.PI * rOut) / sides) / opts.tiles)));
        for (let q = 0; q < rows; q++) {
          const t = (q + 0.5) / rows, dt = 0.42 / rows;
          const a = a0 + (a1 - a0) * t;
          const A = pt(a - (a1 - a0) * dt, 0.05), B = pt(a + (a1 - a0) * dt, 0.05);
          const Cq = pt(a + (a1 - a0) * dt, 0.98), D = pt(a - (a1 - a0) * dt, 0.98);
          for (const p of [A, B, Cq, D]) p[1] += 0.05;
          const rfx = (A[0] + B[0] + Cq[0] + D[0]) / 4;
          const rfy = (A[1] + B[1] + Cq[1] + D[1]) / 4;
          const rfz = (A[2] + B[2] + Cq[2] + D[2]) / 4;
          this.quadRef(A, B, Cq, D, color, [rfx, rfy - 0.6, rfz]);
        }
      }
    }
    // 檐角上翘：只做一小段贴檐的翘头，不做悬空长棍
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const x = cx + Math.cos(a) * rOut, z = cz + Math.sin(a) * rOut;
      const yaw = Math.atan2(Math.sin(a), Math.cos(a));
      this.boxRot(x, y0 - drop + up + 0.01, z, 0.5, 0.16, 0.26, color, yaw);
    }
    // 檐口封边
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2, a1 = ((s + 1) / sides) * Math.PI * 2;
      const A = pt(a0, 1), B = pt(a1, 1);
      this.quadRef(A, B, [B[0], B[1] - 0.2, B[2]], [A[0], A[1] - 0.2, A[2]], C.tileDark, [cx, y0 - drop - 0.5, cz]);
    }
  }

  /** 正脊两端的鸱吻 / 吞脊兽。 */
  chiwen(cx: number, y0: number, cz: number, scale: number, color: C3) {
    this.box(cx, y0, cz, 0.34 * scale, 0.5 * scale, 0.36 * scale, color);
    this.box(cx, y0 + 0.45 * scale, cz, 0.24 * scale, 0.55 * scale, 0.3 * scale, color);
    this.box(cx, y0 + 0.88 * scale, cz, 0.4 * scale, 0.3 * scale, 0.28 * scale, color);
    this.box(cx, y0 + 1.05 * scale, cz + 0.1 * scale, 0.16 * scale, 0.4 * scale, 0.22 * scale, color);
  }

  /** 矩形栏杆：望柱 + 上下枋 + 栏板。 */
  railingRect(cx: number, y: number, cz: number, w: number, d: number, h = 0.95, color: C3 = C.stone) {
    const spacing = 1.7;
    const nx = Math.max(2, Math.round(w / spacing));
    const nz = Math.max(2, Math.round(d / spacing));
    for (let i = 0; i <= nx; i++) {
      const x = cx - w / 2 + (w * i) / nx;
      for (const sz of [-1, 1]) this.box(x, y, cz + (sz * d) / 2, 0.18, h, 0.18, color);
    }
    for (let i = 0; i <= nz; i++) {
      const z = cz - d / 2 + (d * i) / nz;
      for (const sx of [-1, 1]) this.box(cx + (sx * w) / 2, y, z, 0.18, h, 0.18, color);
    }
    for (const sz of [-1, 1]) {
      this.box(cx, y + h - 0.16, cz + (sz * d) / 2, w, 0.16, 0.16, color);
      this.box(cx, y + 0.32, cz + (sz * d) / 2, w, 0.1, 0.1, color);
      this.box(cx, y, cz + (sz * d) / 2, w, 0.14, 0.14, color);
    }
    for (const sx of [-1, 1]) {
      this.box(cx + (sx * w) / 2, y + h - 0.16, cz, 0.16, 0.16, d, color);
      this.box(cx + (sx * w) / 2, y + 0.32, cz, 0.1, 0.1, d, color);
      this.box(cx + (sx * w) / 2, y, cz, 0.14, 0.14, d, color);
    }
    // 石/灰泥栏杆是实心栏板，不是通透的铁艺；木栏仍走上面的空档做法。
    if (color === C.stone || color === C.plaster || color === C.stoneDark) {
      const ph = Math.max(0.2, h - 0.46);
      const py = y + 0.28 + ph / 2;
      for (const sz of [-1, 1]) {
        const seg = w / nx;
        for (let i = 0; i < nx; i++) {
          this.box(cx - w / 2 + seg * (i + 0.5), py, cz + (sz * d) / 2, seg - 0.24, ph, 0.12, color);
        }
      }
      for (const sx of [-1, 1]) {
        const seg = d / nz;
        for (let i = 0; i < nz; i++) {
          this.box(cx + (sx * w) / 2, py, cz - d / 2 + seg * (i + 0.5), 0.12, ph, seg - 0.24, color);
        }
      }
    }
  }

  /** 多边形栏杆。 */
  railingRing(cx: number, y: number, cz: number, r: number, sides: number, h = 0.9, color: C3 = C.stone) {
    const a0 = Math.PI / sides;
    for (let i = 0; i < sides; i++) {
      const a = a0 + (i / sides) * Math.PI * 2;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      this.box(x, y, z, 0.16, h, 0.16, color);
      const a2 = a0 + ((i + 1) / sides) * Math.PI * 2;
      const x2 = cx + Math.cos(a2) * r, z2 = cz + Math.sin(a2) * r;
      const mx = (x + x2) / 2, mz = (z + z2) / 2;
      const len = Math.hypot(x2 - x, z2 - z);
      const yaw = Math.atan2(z2 - z, x2 - x);
      this.boxRot(mx, y + h - 0.14, mz, len, 0.14, 0.14, color, yaw);
      this.boxRot(mx, y + 0.28, mz, len, 0.1, 0.1, color, yaw);
    }
  }

  /** 矩形斗拱带：垫板 + 每 1.6m 一攒。 */
  dougongRect(cx: number, y: number, cz: number, w: number, d: number, band: C3, arm: C3, sets?: number) {
    this.box(cx, y, cz, w, 0.34, d, band);
    const nx = Math.max(3, sets ?? Math.round(w / 1.6));
    const nz = Math.max(2, Math.round(d / 1.6));
    for (let i = 0; i <= nx; i++) {
      const x = cx - w / 2 + (w * i) / nx;
      for (const sz of [-1, 1]) {
        const z = cz + (sz * (d / 2 + 0.06));
        this.box(x, y + 0.34, z, 0.24, 0.24, 0.24, arm);
        this.box(x, y + 0.34, z, 0.62, 0.11, 0.14, arm);
        this.box(x, y + 0.34, z, 0.14, 0.1, 0.42, arm);
      }
    }
    for (let i = 0; i <= nz; i++) {
      const z = cz - d / 2 + (d * i) / nz;
      for (const sx of [-1, 1]) {
        const x = cx + (sx * (w / 2 + 0.06));
        this.box(x, y + 0.34, z, 0.24, 0.24, 0.24, arm);
        this.box(x, y + 0.34, z, 0.14, 0.11, 0.62, arm);
      }
    }
  }

  /** 多边形斗拱带（塔每层檐下）。 */
  dougongRing(cx: number, y: number, cz: number, r: number, sides: number, band: C3, arm: C3) {
    this.prism(cx, y, cz, r, 0.24, band, sides);
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2;
      const a1 = ((s + 1) / sides) * Math.PI * 2;
      const sets = 3;
      for (let k = 0; k < sets; k++) {
        const a = a0 + ((k + 0.5) / sets) * (a1 - a0);
        const x = cx + Math.cos(a) * (r + 0.12);
        const z = cz + Math.sin(a) * (r + 0.12);
        this.prism(x, y + 0.24, z, 0.13, 0.18, arm, 4);
        this.box(x, y + 0.42, z, 0.4, 0.1, 0.2, arm);
      }
    }
  }

  /** 石阶。dir=1 向 +Z 下，dir=-1 向 -Z 下。 */
  stairs(cx: number, y: number, cz: number, w: number, steps: number, rise: number, run: number, color: C3, dir = 1) {
    for (let i = 0; i < steps; i++) {
      this.box(cx, y - (i + 1) * rise, cz + dir * (i * run + run / 2), w, rise, run + 0.02, color);
    }
    const depth = steps * run;
    for (const sx of [-1, 1]) {
      this.box(cx + (sx * w) / 2, y - depth * 0.5, cz + dir * depth / 2, 0.5, 0.6, depth, C.stoneDark);
    }
    this.box(cx, y - depth * 0.5 - 0.2, cz + dir * depth / 2, w, 0.2, depth, C.stoneDark);
    // 垂带石
    for (const sx of [-1, 1]) {
      this.box(cx + (sx * (w / 2 + 0.25)), y - depth * 0.5 + 0.1, cz + dir * depth / 2, 0.5, 0.35, depth, color);
    }
  }

  /**
   * 展馆式大台阶：整段踏步 + 两侧垂带石 + 石栏板（望柱 + 栏板 + 地栿）。
   * 实景里阅江楼从广场到台基是十几级、十几米宽的一整跑，两侧带石栏；
   * 之前只放了 5 级小台阶，整座楼的尺度感全塌了。
   */
  grandStair(
    cx: number,
    yTop: number,
    cz: number,
    width: number,
    steps: number,
    rise: number,
    run: number,
    color: C3 = C.stone,
    opts: { rail?: boolean; dir?: number; railColor?: C3 } = {}
  ) {
    const dir = opts.dir ?? 1;
    const depth = steps * run;
    for (let i = 0; i < steps; i++) {
      // 每级都从台基一路砌到底，踏步侧面才是实的
      const yy = yTop - (i + 1) * rise;
      this.box(cx, yy, cz + dir * (i * run + run / 2), width, rise + 0.01, run + 0.02, color);
    }
    // 垂带石（斜向压边）：按级分块，顶面比踏步高 0.12
    for (const sx of [-1, 1]) {
      for (let i = 0; i < steps; i++) {
        this.box(
          cx + sx * (width / 2 + 0.31),
          yTop - (i + 1) * rise + 0.1,
          cz + dir * (i * run + run / 2),
          0.62,
          0.2,
          run + 0.02,
          C.stoneDark
        );
      }
    }
    // 底部散水
    this.box(cx, yTop - steps * rise - 0.12, cz + dir * (depth + 0.4), width + 1.6, 0.12, 0.9, C.stoneDark);
    if (opts.rail === false) return;
    const rc = opts.railColor ?? C.stone;
    // 两侧栏板：望柱每 1.55m 一根，柱间一块栏板，随踏步逐级下落
    const n = Math.max(2, Math.round(depth / 1.55));
    for (const sx of [-1, 1]) {
      const px = cx + sx * (width / 2 + 0.31);
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const zz = cz + dir * t * depth;
        const yy = yTop - t * steps * rise + 0.2;
        this.box(px, yy, zz, 0.3, 1.05, 0.3, rc);
        this.box(px, yy + 1.05, zz, 0.36, 0.12, 0.36, rc);
        if (i < n) {
          const t2 = (i + 0.5) / n;
          const zz2 = cz + dir * t2 * depth;
          const yy2 = yTop - t2 * steps * rise + 0.2;
          const segLen = depth / n;
          this.box(px, yy2 + 0.22, zz2, 0.16, 0.62, segLen - 0.1, rc);
          this.box(px, yy2 + 0.86, zz2, 0.2, 0.14, segLen - 0.06, rc);
          this.box(px, yy2, zz2, 0.2, 0.16, segLen - 0.06, rc);
        }
      }
      // 台基顶端的两根望柱要压住转角
      this.box(cx + sx * (width / 2 + 0.31), yTop + 0.2, cz - dir * 0.35, 0.36, 1.2, 0.36, rc);
    }
  }

  /** 直线栏板（台缘用）：望柱 + 栏板 + 压顶。axis='x' 沿 X 铺，'z' 沿 Z 铺。 */
  railLine(cx: number, y: number, cz: number, len: number, h: number, color: C3 = C.stone, axis: 'x' | 'z' = 'x') {
    const n = Math.max(2, Math.round(len / 1.7));
    for (let i = 0; i <= n; i++) {
      const t = i / n - 0.5;
      const px = axis === 'x' ? cx + t * len : cx;
      const pz = axis === 'x' ? cz : cz + t * len;
      this.box(px, y, pz, 0.28, h, 0.28, color);
      this.box(px, y + h, pz, 0.34, 0.11, 0.34, color);
      if (i < n) {
        const tm = (i + 0.5) / n - 0.5;
        const mx = axis === 'x' ? cx + tm * len : cx;
        const mz = axis === 'x' ? cz : cz + tm * len;
        const seg = len / n;
        this.box(mx, y + 0.18, mz, axis === 'x' ? seg - 0.12 : 0.14, h * 0.55, axis === 'x' ? 0.14 : seg - 0.12, color);
        this.box(mx, y + h - 0.14, mz, axis === 'x' ? seg - 0.06 : 0.18, 0.12, axis === 'x' ? 0.18 : seg - 0.06, color);
      }
    }
  }

  /** 拱门洞：券脸 + 门洞内壁 + 昏暗通道。墙体由调用方补。 */
  archOpening(cx: number, y0: number, cz: number, w: number, h: number, depth: number, ring: C3, dark: C3) {
    const r = w / 2;
    const spring = h - r;
    const n = 14;
    const t = 0.42;
    const zf = cz + depth / 2, zb = cz - depth / 2;
    for (let i = 0; i < n; i++) {
      const a0 = Math.PI * (i / n);
      const a1 = Math.PI * ((i + 1) / n);
      const p = (rr: number, a: number, z: number) => [cx + Math.cos(a) * rr, y0 + spring + Math.sin(a) * rr, z];
      // 正面券脸
      this.quad(p(r, a0, zf + 0.02), p(r, a1, zf + 0.02), p(r + t, a1, zf + 0.02), p(r + t, a0, zf + 0.02), ring);
      // 内壁
      this.quad(p(r, a0, zb), p(r, a1, zb), p(r, a1, zf), p(r, a0, zf), dark);
    }
    for (const sx of [-1, 1]) {
      this.box(cx + sx * (r + 0.45), y0, zf, 0.42, spring, 0.3, ring);
    }
    // 门洞地面与侧墙
    this.box(cx, y0 + 0.02, cz, w, 0.04, depth, C.woodDark);
    for (const sx of [-1, 1]) this.box(cx + sx * (r + 0.15), y0, cz, 0.3, spring, depth, dark);
    this.box(cx, y0, zb, w, spring, 0.2, dark);
  }

  /** 板门：红门扇 + 金门钉 + 门框。 */
  doorPanel(cx: number, y: number, cz: number, w: number, h: number, color: C3 = C.redDark) {
    this.box(cx, y, cz, w + 0.6, h + 0.4, 0.28, C.woodDark);
    this.box(cx, y, cz + 0.12, w, h, 0.12, color);
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 4; j++) {
        this.box(cx - w / 2 + 0.55 + (i * (w - 1.1)) / 4, y + 0.6 + (j * (h - 1.2)) / 3, cz + 0.2, 0.12, 0.12, 0.08, C.gold);
      }
    }
    this.box(cx, y + h - 0.1, cz + 0.16, w + 0.2, 0.22, 0.18, C.gold);
  }

  /** 格子窗 / 隔扇门。 */
  latticeWindow(cx: number, y: number, cz: number, w: number, h: number, frame: C3 = C.wood, pane: C3 = C.glassDark) {
    this.box(cx, y, cz, w + 0.3, h + 0.3, 0.18, frame);
    this.box(cx, y + 0.15, cz + 0.05, w - 0.1, h - 0.1, 0.1, pane);
    const nx = Math.max(2, Math.round(w / 1.1));
    const ny = Math.max(2, Math.round(h / 1.1));
    for (let i = 1; i < nx; i++) {
      this.box(cx - w / 2 + (w * i) / nx, y + 0.1, cz + 0.12, 0.08, h - 0.2, 0.06, frame);
    }
    for (let j = 1; j < ny; j++) {
      this.box(cx, y + 0.1 + ((h - 0.2) * j) / ny, cz + 0.12, w - 0.2, 0.08, 0.06, frame);
    }
  }

  /**
   * 隔扇门（格扇）：下裙板 + 绦环板 + 上格心。
   * 阅江楼正面几乎整面墙都是这种红色隔扇，之前只做了一块"门板"，比例全错。
   */
  latticeDoor(cx: number, y: number, cz: number, w: number, h: number, frame: C3 = C.redColumn, pane: C3 = C.woodDark, dir = 1) {
    const zf = cz + dir * 0.06;
    // 底板用棂心的深色，不能再拿 frame 铺一整块 —— 那样整扇门读成一块红板，棂条全看不见
    this.box(cx, y, cz, w + 0.16, h + 0.16, 0.16, pane);
    // 门框：两侧边框 + 上下横枋
    for (const sx of [-1, 1]) this.box(cx + sx * (w / 2), y, cz, 0.14, h + 0.16, 0.2, frame);
    this.box(cx, y, cz, w + 0.16, 0.14, 0.2, frame);
    this.box(cx, y + h, cz, w + 0.16, 0.14, 0.2, frame);
    // 下裙板
    const skirt = h * 0.34;
    this.box(cx, y + 0.1, zf, w - 0.12, skirt, 0.1, frame);
    this.box(cx, y + skirt * 0.5, zf + dir * 0.05, w - 0.3, skirt * 0.55, 0.05, [frame[0] * 0.86, frame[1] * 0.86, frame[2] * 0.86]);
    // 绦环板（细横带）
    this.box(cx, y + skirt + 0.06, zf, w - 0.16, 0.22, 0.08, frame);
    // 上格心：细棂条，密度按门宽自适应
    const gy = y + skirt + 0.34;
    const gh = h - skirt - 0.46;
    this.box(cx, gy, zf, w - 0.18, gh, 0.05, pane);
    const nx = Math.max(2, Math.round(w / 0.26));
    const ny = Math.max(3, Math.round(gh / 0.26));
    for (let i = 0; i <= nx; i++) {
      this.box(cx - (w - 0.2) / 2 + ((w - 0.2) * i) / nx, gy, zf + dir * 0.04, 0.035, gh, 0.035, frame);
    }
    for (let j = 0; j <= ny; j++) {
      this.box(cx, gy + (gh * j) / ny, zf + dir * 0.04, w - 0.2, 0.035, 0.035, frame);
    }
  }

  /** 连续隔扇带：沿 x 均匀排 n 扇，用于"整面墙都是门窗"的立面。 */
  latticeBand(
    cx: number,
    y: number,
    cz: number,
    width: number,
    h: number,
    n: number,
    frame: C3 = C.redColumn,
    pane: C3 = C.woodDark,
    dir = 1
  ) {
    const leaf = width / n;
    for (let i = 0; i < n; i++) {
      const px = cx - width / 2 + leaf * (i + 0.5);
      this.latticeDoor(px, y, cz, leaf - 0.06, h, frame, pane, dir);
    }
  }

  /** 月洞窗：圆形窗套 + 内棂条，青砖墙上最醒目的构件。 */
  roundWindow(cx: number, y: number, cz: number, r: number, frame: C3 = C.stoneLine, pane: C3 = C.woodDark, yaw = 0) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const n = 20;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const p = (a: number, rr: number) => [cx + Math.cos(a) * rr * c, y + Math.sin(a) * rr, cz + Math.cos(a) * rr * s];
      // 窗套环面（贴墙）
      this.quadRef(p(a0, r), p(a1, r), p(a1, r + 0.16), p(a0, r + 0.16), frame, [cx, y, cz - 1]);
    }
    // 窗芯：深色玻璃 + 十字/菱花棂
    this.prism(cx, y - 0.04, cz, r - 0.02, 0.04, pane, 20);
    this.box(cx, y - r, cz, 0.09, r * 2 - 0.1, 0.09, frame);
    this.box(cx, y - 0.04, cz, r * 1.7, 0.09, 0.09, frame);
    for (const a of [Math.PI / 4, -Math.PI / 4]) {
      this.boxRot(cx, y - 0.04, cz, 0.07, r * 1.55, 0.07, frame, a);
    }
  }

  /** 石狮一对中的一只；yaw 是朝向（所有部件都必须在局部坐标里，否则转身后吻部会长在后脑勺）。 */
  stoneLion(cx: number, y: number, cz: number, scale = 1, yaw = 0) {
    const k = scale;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const box = (dx: number, dy: number, dz: number, w: number, h: number, d: number, col: C3) => {
      this.boxRot(cx + (dx * c - dz * s) * k, y + dy * k, cz + (dx * s + dz * c) * k, w * k, h * k, d * k, col, yaw);
    };
    const pr = (dx: number, dy: number, dz: number, r: number, h: number, col: C3, sides: number, r1: number) => {
      this.prism(cx + (dx * c - dz * s) * k, y + dy * k, cz + (dx * s + dz * c) * k, r * k, h * k, col, sides, r1 * k);
    };
    // 须弥座：下枭 — 束腰 — 上枋，三级才有石活的体量
    box(0, 0, 0, 1.5, 0.18, 1.24, C.stoneDark);
    box(0, 0.18, 0, 1.32, 0.34, 1.08, C.stoneDark);
    box(0, 0.52, 0, 1.5, 0.16, 1.24, C.stone);
    const by = 0.68;
    // 蹲坐的躯干：胸口略前倾，腰身收进去
    pr(0, by, -0.06, 0.54, 0.86, C.stone, 8, 0.44);
    box(0, by + 0.5, 0.16, 0.86, 0.46, 0.52, C.stone);
    // 前腿 + 爪
    for (const sx of [-1, 1]) {
      box(sx * 0.28, by, 0.38, 0.22, 0.84, 0.26, C.stone);
      box(sx * 0.28, by, 0.52, 0.28, 0.16, 0.36, C.stone);
      box(sx * 0.28, by + 0.02, 0.66, 0.2, 0.1, 0.1, C.stoneLine);
    }
    // 鬃毛：两圈小卷，别用一圈大方块，那样像戴了顶铁王冠
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      pr(Math.cos(a) * 0.46, by + 0.78, 0.02 + Math.sin(a) * 0.4, 0.13, 0.28, C.stoneDark, 6, 0.1);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      pr(Math.cos(a) * 0.38, by + 0.94, 0.0 + Math.sin(a) * 0.33, 0.11, 0.22, C.stoneDark, 6, 0.08);
    }
    // 头 / 额 / 吻 / 眼 / 耳
    const hy = by + 0.86;
    box(0, hy, 0.06, 0.7, 0.56, 0.58, C.stone);
    box(0, hy + 0.24, 0.16, 0.66, 0.16, 0.5, C.stoneDark);
    box(0, hy - 0.06, 0.4, 0.42, 0.3, 0.26, C.stone);
    box(0, hy + 0.02, 0.52, 0.16, 0.12, 0.06, C.stoneDark);
    for (const sx of [-1, 1]) {
      box(sx * 0.17, hy + 0.1, 0.36, 0.1, 0.09, 0.05, C.stoneLine);
      box(sx * 0.33, hy + 0.28, -0.02, 0.15, 0.18, 0.13, C.stoneDark);
    }
    // 尾：向上卷起
    box(0, by + 0.5, -0.44, 0.2, 0.34, 0.2, C.stoneDark);
    box(0, by + 0.78, -0.5, 0.22, 0.3, 0.22, C.stoneDark);
    box(0, by + 1.0, -0.44, 0.26, 0.22, 0.26, C.stone);
  }

  /** 香炉 / 宝鼎。 */
  censer(cx: number, y: number, cz: number, scale = 1) {
    const k = scale;
    this.prism(cx, y, cz, 1.4 * k, 0.3 * k, C.stoneDark, 8);
    this.prism(cx, y + 0.3 * k, cz, 1.05 * k, 1.1 * k, C.brickDark, 8);
    this.prism(cx, y + 1.4 * k, cz, 0.95 * k, 0.55 * k, C.brick, 8, 0.7 * k);
    this.prism(cx, y + 1.95 * k, cz, 0.5 * k, 0.7 * k, C.tileDark, 8, 0.02);
    this.prism(cx, y + 2.65 * k, cz, 0.16 * k, 0.5 * k, C.gold, 8, 0.02);
    for (const sx of [-1, 0, 1]) {
      this.box(cx + sx * 0.65 * k, y + 0.05 * k, cz + sx * 0.2 * k, 0.22 * k, 0.9 * k, 0.22 * k, C.stoneDark);
    }
  }

  /** 一棵有层次的树，比单个圆锥更像榕树 / 樟树。 */
  tree(cx: number, y: number, cz: number, h = 7, crown: C3 = C.green) {
    const keep = this.coreMark;
    this.coreMark = false;
    // 树干：下粗上细，别用一根方柱
    this.prism(cx, y, cz, h * 0.055, h * 0.52, C.woodDark, 7, h * 0.032);
    // 树冠：五层错落的棱台，逐层收分并带轻微偏心，远看才有体积
    const tiers: [number, number, number, number][] = [
      [0.0, 0.42, 0.3, 0.78],
      [0.05, 0.54, 0.28, 0.92],
      [-0.04, 0.64, 0.24, 1.0],
      [0.03, 0.74, 0.18, 0.95],
      [-0.02, 0.83, 0.11, 0.86],
    ];
    for (const [ox, oy, rr, tone] of tiers) {
      const col: C3 = [crown[0] * tone, crown[1] * tone, crown[2] * tone];
      this.prism(cx + ox * h, y + h * oy, cz + (ox * 0.6) * h, h * rr, h * 0.14, col, 7, h * rr * 0.82);
    }
    this.coreMark = keep;
  }

  /** 把整体几何做一次刚体变换（展厅摆位）。 */
  transform(m: THREE.Matrix4) {
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (const b of this.bufs) {
      for (let i = 0; i < b.pos.length; i += 3) {
        v.set(b.pos[i], b.pos[i + 1], b.pos[i + 2]).applyMatrix4(m);
        b.pos[i] = v.x; b.pos[i + 1] = v.y; b.pos[i + 2] = v.z;
        n.set(b.nor[i], b.nor[i + 1], b.nor[i + 2]).applyMatrix3(nm).normalize();
        b.nor[i] = n.x; b.nor[i + 1] = n.y; b.nor[i + 2] = n.z;
      }
    }
  }

  bbox(): THREE.Box3 {
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (const b of this.bufs) {
      for (let i = 0; i < b.pos.length; i += 3) {
        p.set(b.pos[i], b.pos[i + 1], b.pos[i + 2]);
        box.expandByPoint(p);
      }
    }
    return box;
  }

  /** 主体包围盒（不含台地/树/配景）；没标过就退回全量 bbox。 */
  coreBox(): THREE.Box3 {
    if (!isFinite(this.cmin[0])) return this.bbox();
    return new THREE.Box3(
      new THREE.Vector3(this.cmin[0], this.cmin[1], this.cmin[2]),
      new THREE.Vector3(this.cmax[0], this.cmax[1], this.cmax[2])
    );
  }

  private buildBuf(b: Buf): THREE.BufferGeometry | null {
    if (!b.n) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
    g.setIndex(b.idx);
    g.computeBoundingSphere();
    return g;
  }

  build(): { mat: number; gloss: boolean; geo: THREE.BufferGeometry }[] {
    const out: { mat: number; gloss: boolean; geo: THREE.BufferGeometry }[] = [];
    for (let i = 0; i < this.bufs.length; i++) {
      const g = this.buildBuf(this.bufs[i]);
      if (g) out.push({ mat: Math.floor(i / 2), gloss: (i % 2) === 1, geo: g });
    }
    return out;
  }
}

/* ------------------------------ 通用构件 ------------------------------ */

/** 抬高的石台地，把坡地垫平。 */
export function terrace(
  s: Site,
  x: number,
  z: number,
  sx: number,
  sz: number,
  r: number,
  opts?: { pave?: boolean; trees?: number; maxH?: number; flush?: boolean; treeRow?: 'ends' | 'sides'; steps?: boolean }
) {
  // 台地/广场是配景，不计入主体包围盒（否则 90m 广场会把展厅镜头拉得很远）。
  s.b.core = false;
  const high = siteY(s.geo, x, z, r);
  const low = Math.min(
    s.geo.groundAt(x - sx / 2, z - sz / 2),
    s.geo.groundAt(x + sx / 2, z - sz / 2),
    s.geo.groundAt(x - sx / 2, z + sz / 2),
    s.geo.groundAt(x + sx / 2, z + sz / 2)
  );
  const top = high;
  const h = Math.max(opts?.flush ? 0.15 : 0.55, Math.min(opts?.maxH ?? 2.2, top - low + 0.15));
  s.b.box(x, top - h, z, sx, h, sz, C.stoneDark);
  s.b.box(x, top - h - 0.35, z, sx + 3, 0.35, sz + 3, C.stoneDark);
  // 台帮不做成一整块素色大板：三皮条石横缝 + 压顶石，远看才有砌筑感。
  for (let i = 0; i < 3; i++) {
    const yy = top - h + (h * (i + 1)) / 4;
    s.b.box(x, yy, z + sz / 2 + 0.012, sx, 0.07, 0.05, C.stoneLine);
    s.b.box(x, yy, z - sz / 2 - 0.012, sx, 0.07, 0.05, C.stoneLine);
    s.b.box(x + sx / 2 + 0.012, yy, z, 0.05, 0.07, sz, C.stoneLine);
    s.b.box(x - sx / 2 - 0.012, yy, z, 0.05, 0.07, sz, C.stoneLine);
  }
  s.b.box(x, top - 0.05, z, sx + 0.14, 0.1, sz + 0.14, C.stone);
  // 台基正面踏步：没有它，1.2m 高的台子就是个上不去的台子（崇禧塔、梅庵、包公祠都缺这一跑）
  if (!opts?.flush && opts?.steps !== false) {
    const sw = Math.min(15, sx * 0.34);
    const n = Math.max(3, Math.ceil(h / 0.17));
    s.b.stairs(x, top, z + sz / 2 + 0.95, sw, n, h / n, 0.42, C.stone, 1);
    for (const sx2 of [-1, 1]) {
      s.b.box(x + (sx2 * sw) / 2, top - 0.28, z + sz / 2 + 0.95, 0.46, 0.56, 0.9, C.stoneDark);
    }
  }
  // 台面：细石缝
  s.b.box(x, top - 0.02, z, sx - 0.2, 0.02, sz - 0.2, C.stone);
  if (opts?.pave) {
    for (let gx = -sx / 2 + 4; gx < sx / 2; gx += 4) {
      s.b.box(x + gx, top + 0.004, z, 0.09, 0.016, sz, C.stoneLine);
    }
    for (let gz = -sz / 2 + 4; gz < sz / 2; gz += 4) {
      s.b.box(x, top + 0.004, z + gz, sx, 0.016, 0.09, C.stoneLine);
    }
  }
  if (opts?.trees) {
    const n = opts.trees;
    for (let i = 0; i < n; i++) {
      let px: number, pz: number;
      if (opts.treeRow === 'sides') {
        const south = i % 2 === 0;
        const t = Math.floor(i / 2) / Math.max(1, Math.ceil(n / 2) - 1);
        px = x - sx / 2 + 6 + t * (sx - 12);
        pz = z + (south ? 1 : -1) * (sz / 2 - 3.2);
      } else {
        const left = i % 2 === 0;
        const t = Math.floor(i / 2) / Math.max(1, Math.ceil(n / 2) - 1);
        px = x + (left ? -sx / 2 + 6 : sx / 2 - 6);
        pz = z + sz / 2 - 6 - t * (sz - 12);
      }
      s.b.box(px, top + 0.01, pz, 2.6, 0.05, 2.6, C.stoneLine);
      s.b.tree(px, top + 0.05, pz, 7.5 + (i % 3), C.green);
    }
  }
  // 台缘压顶
  for (const sx2 of [-1, 1]) {
    s.b.box(x + sx2 * (sx / 2 - 0.1), top - 0.14, z, 0.2, 0.14, sz, C.stoneLine);
  }
  for (const sz2 of [-1, 1]) {
    s.b.box(x, top - 0.14, z + sz2 * (sz / 2 - 0.1), sx, 0.14, 0.2, C.stoneLine);
  }
  s.b.core = true;
  return top;
}

export function siteY(geo: LandmarkGeo, x: number, z: number, r: number) {
  let h = geo.groundAt(x, z);
  for (const [dx, dz] of [
    [r, 0], [-r, 0], [0, r], [0, -r],
    [r * 0.7, r * 0.7], [-r * 0.7, r * 0.7], [r * 0.7, -r * 0.7], [-r * 0.7, -r * 0.7],
  ]) {
    h = Math.max(h, geo.groundAt(x + dx, z + dz));
  }
  return h;
}

/** 牌坊 / 殿宇的匾额纹理。 */
export function makePlaque(p: PlaqueDef): THREE.Mesh {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = Math.max(64, Math.round((512 * p.h) / p.w));
  const g = cv.getContext('2d');
  if (g) {
    g.fillStyle = p.bg;
    g.fillRect(0, 0, cv.width, cv.height);
    const border = p.border ?? '#c9a24b';
    if (border !== 'none') {
      g.strokeStyle = border;
      g.lineWidth = 10;
      g.strokeRect(6, 6, cv.width - 12, cv.height - 12);
    }
    g.fillStyle = p.fg;
    // 字号按"字数铺满匾宽"算，再压到匾高的 0.62 以内。
    // 之前只按高度取字号，1:3 的长匾上字只占中间一小截，看着像块白板。
    const byH = cv.height * 0.62;
    const byW = (cv.width * 0.86) / Math.max(1, p.text.length);
    const fs = Math.max(18, Math.round(Math.min(byH, byW)));
    g.font = `bold ${fs}px ${p.font ?? '"KaiTi","STKaiti","SimSun",serif'}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(p.text, cv.width / 2, cv.height / 2 + cv.height * 0.02);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.05 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(p.w, p.h), mat);
  mesh.position.set(p.x, p.y, p.z);
  if (p.rot) mesh.rotation.y = p.rot;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/* --------------------------- 表面细节（做旧 / 材质颗粒） --------------------------- */

/* --------------------------- 材质贴图（按材质桶） --------------------------- */

/**
 * 每只桶一张可平铺贴图，用世界坐标三平面投影，不需要 UV。
 *
 * 之前的实现只有一层噪声，所以砖、瓦、木、石只是"不同颜色 + 同一种颗粒"；
 * 现在每个桶都有自己的构造：砖缝、瓦垄、木纹、石斑、彩画。贴图只写灰度，
 * 色调仍由顶点色给，因此同一张青砖贴图既能做青砖墙也能做红砖城台。
 */

const texCache = new Map<number, THREE.CanvasTexture>();

const hash2d = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const vnoise = (x: number, y: number) => {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2d(xi, yi), b = hash2d(xi + 1, yi), c = hash2d(xi, yi + 1), d = hash2d(xi + 1, yi + 1);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
};
const fbm = (x: number, y: number, oct = 4) => {
  let s = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) {
    s += vnoise(x * f, y * f) * amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return s / 0.9375;
};

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** N×N 的灰度图，f(u,v) 返回 0..1。 */
function grayTex(N: number, f: (u: number, v: number) => number, _repeat = 1): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = N;
  cv.height = N;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const c = Math.round(clamp01(f(x / N, y / N)) * 255);
      const i = (y * N + x) * 4;
      img.data[i] = c;
      img.data[i + 1] = c;
      img.data[i + 2] = c;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 8;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

function materialTexture(mat: number): THREE.Texture {
  const cached = texCache.get(mat);
  if (cached) return cached;
  const N = 512;
  let t: THREE.CanvasTexture;
  if (mat === MAT.masonry) {
    // 砖砌：16 皮 × 6 块 = 一个 1.44m × 1.20m 的砌块单元
    const rows = 16, cols = 6;
    t = grayTex(N, (u, v) => {
      const ry = v * rows, rx = u * cols + (Math.floor(ry) % 2) * 0.5;
      const col = Math.floor(rx), row = Math.floor(ry);
      const fx = rx - col, fy = ry - row;
      const mortar = 0.045;
      if (fy < mortar || fx < mortar * 1.4) return 0.52 + 0.05 * hash2d(col, row);
      const tone = 0.86 + 0.12 * hash2d(col * 3.1, row * 7.7);
      const grain = 0.05 * fbm(u * 90, v * 90, 3);
      // 砖面中部略鼓、四边略暗：侧光下才有"砌"的体积
      const edge = Math.min(fx, 1 - fx, fy, 1 - fy);
      return tone - grain - 0.10 * (1 - Math.min(1, edge * 6));
    });
  } else if (mat === MAT.tile || mat === MAT.glaze) {
    // 筒瓦垄：竖向垄（每 0.30m / 0.22m）+ 横向搭接线
    const lane = mat === MAT.glaze ? 5 : 4;
    t = grayTex(N, (u, v) => {
      const fu = (u * lane) % 1;
      // 圆头瓦的横截面：中间亮、两侧暗
      const prof = Math.pow(Math.sin(fu * Math.PI), 0.55);
      const course = (v * 3) % 1;
      const lap = course < 0.10 ? 0.62 : 1.0;
      const grain = 0.04 * fbm(u * 40, v * 40, 3);
      const base = 0.62 + 0.38 * prof;
      return base * lap - grain;
    });
  } else if (mat === MAT.wood) {
    // 木纹：沿 V 拉长的条纹 + 细梳纹
    t = grayTex(N, (u, v) => {
      const grain = fbm(u * 26, v * 2.2, 4);
      const rings = 0.5 + 0.5 * Math.sin((u * 30 + grain * 3.4) * Math.PI);
      const fiber = 0.06 * hash2d(u * 300, v * 6);
      return 0.80 + 0.18 * (0.55 * rings + 0.45 * grain) - fiber;
    });
  } else if (mat === MAT.stone) {
    // 花岗石：密斑点 + 錾痕
    t = grayTex(N, (u, v) => {
      const speck = hash2d(Math.floor(u * 220), Math.floor(v * 220));
      const spots = 0.10 * (speck > 0.86 ? 1 : speck > 0.72 ? 0.5 : 0);
      const chisel = 0.05 * Math.abs(Math.sin(v * 60 + fbm(u * 8, v * 8) * 6));
      return 0.90 - spots - chisel + 0.05 * fbm(u * 30, v * 30, 3);
    });
  } else if (mat === MAT.paint) {
    // 彩画：上下箍头 + 旋子花心，灰度，靠顶点色出青绿/蓝
    t = grayTex(N, (u, v) => {
      const border = v < 0.10 || v > 0.90;
      if (border) return 0.92 - 0.10 * hash2d(u * 200, v * 200);
      const cx = (u * 3) % 1 - 0.5;
      const cy = v - 0.5;
      const r = Math.hypot(cx * 1.05, cy * 1.9);
      // 花心 + 一圈花瓣
      if (r < 0.10) return 0.98;
      const petals = 0.5 + 0.5 * Math.cos(Math.atan2(cy, cx) * 8);
      const ring = Math.abs(r - 0.24 - petals * 0.05);
      if (ring < 0.035) return 0.95;
      if (r < 0.34) return 0.66;
      const wave = 0.5 + 0.5 * Math.sin(u * 40 + v * 6);
      return 0.70 + 0.10 * wave - 0.06 * hash2d(u * 120, v * 120);
    });
  } else if (mat === MAT.metal) {
    t = grayTex(N, (u, v) => 0.86 + 0.10 * fbm(u * 6, v * 90, 3) + 0.04 * hash2d(u * 300, v * 300));
  } else if (mat === MAT.plaster) {
    // 白灰墙面：大块水渍 + 细砂粒
    t = grayTex(N, (u, v) => {
      const big = fbm(u * 5, v * 5, 4);
      const fine = hash2d(Math.floor(u * 260), Math.floor(v * 260));
      return 0.90 + 0.075 * big - 0.03 * fine;
    });
  } else {
    t = grayTex(N, (u, v) => 0.86 + 0.12 * fbm(u * 8, v * 8, 4) - 0.05 * hash2d(u * 200, v * 200));
  }
  texCache.set(mat, t);
  return t;
}

/** 每只桶：世界尺度（米/贴图周期）、表面粗糙度、金属度、贴图强度。 */
const MAT_LOOK: Record<number, { scale: number; rough: number; metal: number; amt: number }> = {
  [MAT.plaster]: { scale: 1 / 1.9, rough: 0.95, metal: 0.0, amt: 0.4 },
  [MAT.masonry]: { scale: 1 / 1.44, rough: 0.94, metal: 0.0, amt: 0.7 },
  [MAT.tile]: { scale: 1 / 1.2, rough: 0.8, metal: 0.03, amt: 0.35 },
  [MAT.glaze]: { scale: 1 / 1.05, rough: 0.34, metal: 0.06, amt: 0.3 },
  [MAT.wood]: { scale: 1 / 0.9, rough: 0.72, metal: 0.02, amt: 0.7 },
  [MAT.stone]: { scale: 1 / 1.5, rough: 0.9, metal: 0.0, amt: 0.7 },
  [MAT.paint]: { scale: 1 / 1.35, rough: 0.68, metal: 0.03, amt: 0.8 },
  [MAT.metal]: { scale: 1 / 1.0, rough: 0.36, metal: 0.5, amt: 0.6 },
};

const matCache = new Map<string, THREE.MeshStandardMaterial>();

/**
 * 地标材质：顶点色 × 材质贴图（世界坐标三平面投影）× 墙脚积尘。
 * `doubleSide` 只在展厅用；主世界里省一半光栅化。
 */
export function landmarkMaterial(mat: number, gloss: boolean, doubleSide = false): THREE.MeshStandardMaterial {
  const key = `${mat}-${gloss ? 1 : 0}-${doubleSide ? 1 : 0}`;
  const hit = matCache.get(key);
  if (hit) return hit;
  const look = MAT_LOOK[mat] ?? MAT_LOOK[MAT.plaster];
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: gloss ? Math.min(0.55, look.rough) : look.rough,
    metalness: gloss ? Math.max(0.08, look.metal) : look.metal,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });
  const tex = materialTexture(mat);
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTex = { value: tex };
    shader.uniforms.uScale = { value: look.scale };
    shader.uniforms.uAmt = { value: look.amt };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vSurfPos;
varying vec3 vSurfNor;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 surfW = modelMatrix * vec4(transformed, 1.0);
vSurfPos = surfW.xyz;
vSurfNor = normalize(mat3(modelMatrix) * objectNormal);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uTex;
uniform float uScale;
uniform float uAmt;
varying vec3 vSurfPos;
varying vec3 vSurfNor;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 sn = abs(normalize(vSurfNor));
  sn = pow(sn, vec3(4.0));
  sn /= max(1e-4, sn.x + sn.y + sn.z);
  vec3 sp = vSurfPos * uScale;
  float sX = texture2D(uTex, sp.zy).r;
  float sY = texture2D(uTex, sp.xz).r;
  float sZ = texture2D(uTex, sp.xy).r;
  float sdet = sX * sn.x + sY * sn.y + sZ * sn.z;
  // 墙脚积尘：越靠地越脏
  float grime = smoothstep(0.2, 7.5, vSurfPos.y);
  sdet *= mix(0.84, 1.0, grime);
  diffuseColor.rgb *= mix(1.0, sdet, uAmt);
}`
      );
  };
  m.customProgramCacheKey = () => 'lm-surf-' + mat + '-' + (gloss ? 1 : 0);
  matCache.set(key, m);
  return m;
}





