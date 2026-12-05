import {
  addBox,
  addCylinder,
  addWalls,
  edgeFrame,
  offsetRing,
  roofFrame,
  shade,
} from './kit';
import type { BuildEnv, RGB } from './types';

/**
 * 岭南街景构件。
 *
 * 这些不是“另一种建筑”，而是端州骑楼、鼎湖自建房、端州老住宅共有的
 * 生活痕迹：勒脚、落水管、空调、阳台花池、门联、屋顶铁皮棚、骑楼壁柱。
 * 全部按 env.level 分级生成，远景不会为它们增加三角面。
 */

/** 墙脚一圈深色瓷砖/水泥勒脚，压住建筑和地面的接缝。 */
export function addTiledBase(env: BuildEnv, pts: number[][], y: number, h: number, col: RGB) {
  if (env.level < 1 || h < 0.2) return;
  const outer = offsetRing(pts, 0.045);
  if (!outer || outer.length !== pts.length) return;
  addWalls(env.trim, env.trimCol, outer, y, y + h, {
    u: 2.4,
    v: 2.4,
    v0: y,
    color: col,
    uvShift: 4.7,
  });
}

/** 外挂 PVC 落水管，广东旧住宅立面上最稳定的竖向线条。 */
export function addDownpipe(
  env: BuildEnv,
  pts: number[][],
  edge: number,
  t: number,
  y0: number,
  y1: number,
  col: RGB
) {
  if (env.level < 1 || y1 - y0 < 4) return;
  const f = edgeFrame(pts, edge);
  const px = f.p0[0] + f.dx * t + f.nx * 0.16;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.16;
  addCylinder(env.metal, env.metalCol, px, y0 + 0.25, pz, 0.07, 0.07, y1 - 0.35, 7, col, true);
  const yaw = Math.atan2(f.dz, f.dx);
  for (let i = 1; i <= 3; i++) {
    const y = y0 + ((y1 - y0) * i) / 4;
    addBox(env.metal, env.metalCol, px + f.nx * 0.05, y, pz + f.nz * 0.05, 0.18, 0.06, 0.1, yaw, shade(col, 0.7));
  }
}

/** 门口两侧的红底门联和门楣，城中村/老镇过年前后最常见的颜色。 */
export function addDoorCouplets(
  env: BuildEnv,
  f: ReturnType<typeof edgeFrame>,
  t: number,
  y: number,
  h: number,
  col: RGB
) {
  if (env.level < 1) return;
  const yaw = Math.atan2(f.dz, f.dx);
  const px = f.p0[0] + f.dx * t + f.nx * 0.05;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.05;
  for (const side of [-1, 1]) {
    addBox(env.trim, env.trimCol, px + f.dx * side * 1.18, y, pz + f.dz * side * 1.18, 0.16, h, 0.035, yaw, col);
  }
  addBox(env.trim, env.trimCol, px, y + h + 0.12, pz, 2.55, 0.2, 0.035, yaw, shade(col, 1.1));
}

/** 门口陶盆绿植。盆用低多边形圆柱，树冠只用三块方盒，近看有体积、远看不抢镜。 */
export function addPottedPlant(
  env: BuildEnv,
  x: number,
  y: number,
  z: number,
  s: number,
  potCol: RGB,
  leafCol: RGB
) {
  if (env.level < 1 || s < 0.4) return;
  addCylinder(env.trim, env.trimCol, x, y, z, s * 0.28, s * 0.2, y + s * 0.48, 7, potCol);
  addBox(env.foliage, env.foliageCol, x, y + s * 0.75, z, s * 0.8, s * 0.65, s * 0.8, 0, leafCol);
  addBox(env.foliage, env.foliageCol, x + s * 0.2, y + s * 1.12, z - s * 0.12, s * 0.45, s * 0.42, s * 0.45, 0, shade(leafCol, 1.12));
}

/** 阳台前沿的花池。端州老住宅、鼎湖自建房的阳台都不是空栏杆。 */
export function addBalconyPlanter(
  env: BuildEnv,
  f: ReturnType<typeof edgeFrame>,
  y: number,
  t: number,
  width: number,
  depth: number,
  potCol: RGB,
  leafCol: RGB
) {
  if (env.level < 1 || width < 1.1) return;
  const px = f.p0[0] + f.dx * t + f.nx * (depth + 0.02);
  const pz = f.p0[1] + f.dz * t + f.nz * (depth + 0.02);
  const yaw = Math.atan2(f.dz, f.dx);
  addBox(env.trim, env.trimCol, px, y + 0.81, pz, width * 0.82, 0.26, 0.24, yaw, potCol);
  const n = Math.max(2, Math.min(4, Math.round(width / 0.7)));
  for (let i = 0; i < n; i++) {
    const u = ((i + 0.5) / n - 0.5) * width * 0.74;
    addBox(env.foliage, env.foliageCol, px + f.dx * u, y + 1.08, pz + f.dz * u, 0.46, 0.34, 0.32, yaw, shade(leafCol, 0.9 + (i % 2) * 0.14));
  }
}

/** 把开放阳台封成铝合金窗，端州 90 年代住宅很常见；只在高细节等级生成。 */
export function addBalconyEnclosure(
  env: BuildEnv,
  f: ReturnType<typeof edgeFrame>,
  y: number,
  t: number,
  width: number,
  depth: number,
  h: number,
  frameCol: RGB,
  glassCol: RGB
) {
  if (env.level < 1 || width < 1.4 || h < 0.8) return;
  const px = f.p0[0] + f.dx * t + f.nx * depth;
  const pz = f.p0[1] + f.dz * t + f.nz * depth;
  const yaw = Math.atan2(f.dz, f.dx);
  addBox(env.glass, env.glassCol, px, y + 0.92, pz, width * 0.9, h, 0.035, yaw, glassCol);
  addBox(env.metal, env.metalCol, px, y + 0.92, pz, width * 0.95, 0.08, 0.1, yaw, shade(frameCol, 0.78));
  addBox(env.metal, env.metalCol, px, y + 0.92 + h, pz, width * 0.95, 0.08, 0.1, yaw, shade(frameCol, 0.9));
  const bars = Math.max(2, Math.round(width / 0.85));
  for (let i = 1; i < bars; i++) {
    const u = (i / bars - 0.5) * width * 0.9;
    addBox(env.metal, env.metalCol, px + f.dx * u, y + 0.92, pz + f.dz * u, 0.055, h, 0.055, yaw, frameCol);
  }
}

/** 自建房顶上的钢架铁皮棚：鼎湖/端州城中村最醒目的第五立面。 */
export function addRoofCanopy(
  env: BuildEnv,
  pts: number[][],
  y: number,
  panelCol: RGB,
  metalCol: RGB
) {
  if (env.level < 1) return;
  const f = roofFrame(pts, -1.1);
  if (f.long < 5 || f.short < 4) return;
  const w = Math.min(f.long * 0.58, f.long - 2.2);
  const d = Math.min(f.short * 0.56, f.short - 1.8);
  if (w < 2.2 || d < 2.2) return;
  const cx = f.cx + Math.cos(f.yaw) * f.long * 0.12;
  const cz = f.cz + Math.sin(f.yaw) * f.long * 0.12;
  const h = 2.15;
  const posts: [number, number][] = [
    [-w / 2 + 0.35, -d / 2 + 0.3],
    [w / 2 - 0.35, -d / 2 + 0.3],
    [w / 2 - 0.35, d / 2 - 0.3],
    [-w / 2 + 0.35, d / 2 - 0.3],
  ];
  for (const [px, pz] of posts) {
    const x = cx + Math.cos(f.yaw) * px - Math.sin(f.yaw) * pz;
    const z = cz + Math.sin(f.yaw) * px + Math.cos(f.yaw) * pz;
    addCylinder(env.metal, env.metalCol, x, y, z, 0.065, 0.065, y + h, 6, metalCol);
  }
  addBox(env.metal, env.metalCol, cx, y + h, cz, w, 0.1, d, f.yaw, panelCol);
  for (let i = 0; i < 3; i++) {
    const u = ((i + 0.5) / 3 - 0.5) * w * 0.88;
    addBox(env.metal, env.metalCol, cx + Math.cos(f.yaw) * u, y + h + 0.08, cz + Math.sin(f.yaw) * u, 0.05, 0.035, d, f.yaw, shade(panelCol, 0.82));
  }
  // 少量太阳能板：从高处看是一块深蓝色，和铁皮棚一起构成真实屋顶。
  if (env.level >= 2) {
    addBox(env.glass, env.glassCol, cx - Math.cos(f.yaw) * w * 0.18, y + h + 0.16, cz - Math.sin(f.yaw) * w * 0.18, w * 0.42, 0.06, d * 0.55, f.yaw, [0.13, 0.24, 0.36]);
  }
}

/**
 * 长板楼/老住宅的侧墙开间：用 0.18m 的竖向壁柱把一整面墙分成有节奏的窄开间。
 * 远看不是一堵 100 米长的水泥墙，而是连续的楼梯间/门牌号。
 */
export function addFacadeRhythm(
  env: BuildEnv,
  pts: number[][],
  y0: number,
  y1: number,
  spacing: number,
  col: RGB,
  edges?: number[]
) {
  if (y1 - y0 < 4 || pts.length < 3) return;
  const list = edges && edges.length ? edges : pts.map((_, i) => i);
  for (const ei of list) {
    const f = edgeFrame(pts, ei);
    if (f.len < 5.5) continue;
    const n = Math.max(1, Math.round(f.len / Math.max(2.4, spacing)));
    const step = f.len / n;
    for (let i = 1; i < n; i++) {
      const t = i * step;
      addBox(
        env.trim,
        env.trimCol,
        f.p0[0] + f.dx * t + f.nx * 0.08,
        y0 + 0.18,
        f.p0[1] + f.dz * t + f.nz * 0.08,
        0.18,
        y1 - y0 - 0.36,
        0.12,
        Math.atan2(f.dz, f.dx),
        shade(col, 0.92)
      );
    }
  }
}

/** 骑楼开间的壁柱：柱子上方到女儿墙的竖向线条，让连续店面不是一个长盒子。 */
export function addArcadePilasters(
  env: BuildEnv,
  f: ReturnType<typeof edgeFrame>,
  y0: number,
  y1: number,
  count: number,
  col: RGB
) {
  if (env.level < 1 || y1 - y0 < 2) return;
  const yaw = Math.atan2(f.dz, f.dx);
  for (let i = 0; i <= count; i++) {
    const t = (i / count) * f.len;
    const px = f.p0[0] + f.dx * t + f.nx * 0.045;
    const pz = f.p0[1] + f.dz * t + f.nz * 0.045;
    addBox(env.trim, env.trimCol, px, y0, pz, 0.32, y1 - y0, 0.16, yaw, col);
    addBox(env.trim, env.trimCol, px, y1 - 0.16, pz, 0.42, 0.16, 0.24, yaw, shade(col, 1.08));
    addBox(env.trim, env.trimCol, px, y0 + 0.16, pz, 0.4, 0.16, 0.22, yaw, shade(col, 0.9));
  }
}

/**
 * 骑楼二三层窗套。贴图负责玻璃和窗棂，这里只加一圈石质窗套和窗台，
 * 让近看有 5–8cm 的阴影，不再是印在墙上的窗。
 */
export function addQilouWindowFrames(
  env: BuildEnv,
  f: ReturnType<typeof edgeFrame>,
  y0: number,
  floors: number,
  floorH: number,
  frameCol: RGB
) {
  if (env.level < 1 || floors < 1) return;
  const yaw = Math.atan2(f.dz, f.dx);
  const n = Math.max(2, Math.min(5, Math.round(f.len / 4.2)));
  const bay = f.len / n;
  const w = Math.min(2.15, bay * 0.52);
  for (let fl = 0; fl < floors; fl++) {
    const y = y0 + fl * floorH;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) * bay;
      const px = f.p0[0] + f.dx * t + f.nx * 0.04;
      const pz = f.p0[1] + f.dz * t + f.nz * 0.04;
      addBox(env.trim, env.trimCol, px, y + 0.3, pz, w + 0.42, 0.13, 0.16, yaw, shade(frameCol, 0.92));
      addBox(env.trim, env.trimCol, px, y + 2.18, pz, w + 0.46, 0.16, 0.14, yaw, shade(frameCol, 1.04));
      for (const s of [-1, 1]) {
        addBox(env.trim, env.trimCol, px + f.dx * s * (w / 2 + 0.12), y + 0.26, pz + f.dz * s * (w / 2 + 0.12), 0.14, 1.92, 0.14, yaw, frameCol);
      }
    }
  }
}

/** 骑楼女儿墙中央的矜持山花：不用雕花，三块线脚就够读出岭南立面。 */
export function addQilouParapet(env: BuildEnv, f: ReturnType<typeof edgeFrame>, y: number, col: RGB) {
  if (env.level < 1) return;
  const w = Math.min(4.6, f.len * 0.26);
  if (w < 1.8) return;
  const t = f.len * 0.5;
  const yaw = Math.atan2(f.dz, f.dx);
  const px = f.p0[0] + f.dx * t + f.nx * 0.1;
  const pz = f.p0[1] + f.dz * t + f.nz * 0.1;
  addBox(env.trim, env.trimCol, px, y + 0.34, pz, w, 0.68, 0.24, yaw, col);
  addBox(env.trim, env.trimCol, px, y + 0.7, pz, w + 0.28, 0.12, 0.32, yaw, shade(col, 1.1));
  addBox(env.trim, env.trimCol, px, y + 1.02, pz, w * 0.42, 0.22, 0.28, yaw, shade(col, 0.92));
}

/** 骑楼廊下的红灯笼。只在近景挂两盏，避免整条街变成灯会。 */
export function addLantern(
  env: BuildEnv,
  x: number,
  y: number,
  z: number,
  r: number,
  col: RGB,
  metalCol: RGB
) {
  if (env.level < 1) return;
  addBox(env.metal, env.metalCol, x, y + 0.18, z, 0.035, 0.36, 0.035, 0, metalCol);
  addCylinder(env.trim, env.trimCol, x, y - 0.34, z, r * 0.72, r, y + 0.05, 8, col);
  addCylinder(env.trim, env.trimCol, x, y - 0.42, z, r, r, y - 0.34, 8, shade(col, 0.78));
  addCylinder(env.trim, env.trimCol, x, y + 0.05, z, r, r, y + 0.12, 8, shade(metalCol, 1.05));
}
