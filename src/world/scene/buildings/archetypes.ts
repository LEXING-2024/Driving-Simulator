import { hash2 } from '../../../core/math';
import type { BuildEnv, BuildingItem, RGB } from './types';
import {
  addAcUnit,
  addAntenna,
  addAwning,
  addBalcony,
  addBayWindow,
  addBillboard,
  addBladeSign,
  addBox,
  addBulkhead,
  addCanopy,
  addColumn,
  addCornerBay,
  addCornice,
  addCylinder,
  addGableRoof,
  addHipRoof,
  addLaundryRack,
  addParapet,
  addRollerShutter,
  addRooftopShed,
  addSawtoothRoof,
  addShopBand,
  addSignPanel,
  addSolarPanel,
  addStairs,
  addTop,
  addWalls,
  addWaterTank,
  addWalls as walls,
  addWindowGrille,
  chamferPoly,
  edgeFrame,
  mixRgb,
  offsetRing,
  polyCentroid,
  roofFrame,
  shade,
} from './kit';
import { styleRoofFrame } from './style';
import { planMassing } from './massing';
import { SIGN_COUNT } from './textures';
import {
  addArcadePilasters,
  addBalconyEnclosure,
  addBalconyPlanter,
  addDoorCouplets,
  addDownpipe,
  addFacadeRhythm,
  addLantern,
  addPottedPlant,
  addQilouParapet,
  addQilouWindowFrames,
  addRoofCanopy,
  addTiledBase,
} from './details';

/**
 * 原型生成器。
 *
 * 每个原型都吃同一份 `BuildingItem`（OSM 轮廓 + 高度 + 已分好的 style），
 * 通过 env.level 控制细节：
 *   0 = 远景体量（只保证天际线、坡屋顶、裙楼/塔楼关系）
 *   1 = 中景（檐口、女儿墙、阳台、入口、招牌、屋顶水箱）
 *   2 = 近景（空调机、竖挺、天线、广告牌、外挂楼梯、绿植）
 */

const frontFrame = (item: BuildingItem) => edgeFrame(item.pts, item.style.front);

type BayChoice = 'bay' | 'balcony' | 'window';

/** 立面语法：同一层同一跨，按 facade 规则决定用凸窗、阳台，还是只靠贴图开窗。 */
function bayChoice(style: BuildingItem['style'], fl: number, i: number): BayChoice {
  const r = hash2(style.seed * 13 + fl * 1.7, i * 2.3);
  switch (style.facade) {
    case 'balcony':
      return 'balcony';
    case 'bay':
      return 'bay';
    case 'grille':
      return r > 0.46 ? 'bay' : 'balcony';
    case 'ribbon':
      return 'window';
    default:
      return r > 0.58 ? 'bay' : 'balcony';
  }
}

function wallOpts(item: BuildingItem, color?: RGB) {
  const s = item.style;
  return {
    u: s.bayW * 2,
    v: s.vTile,
    v0: item.pad,
    color: color ?? s.pal.wall,
    front: s.front,
    uvShift: s.seed * 19,
  };
}

function flatRoof(item: BuildingItem, env: BuildEnv, pts: number[][], y: number, col: RGB, parapet = true) {
  addTop(env.roof, env.roofCol, pts, y, col, 6, 0.95);
  if (parapet) addParapet(env.trim, env.trimCol, pts, y, 0.9, 0.24, item.style.pal.trim);
}

function plinth(item: BuildingItem, env: BuildEnv) {
  if (env.level === 0) return;
  const outer = offsetRing(item.pts, 0.35);
  if (!outer) return;
  walls(env.trim, env.trimCol, outer, item.pad - 1.1, item.pad, {
    u: 3,
    v: 3,
    v0: item.pad,
    color: shade(item.style.pal.trim, 0.9),
  });
  addTop(env.trim, env.trimCol, outer, item.pad, item.style.pal.trim, 3, 0.9);
}

/** 底层入口：门、雨棚、台阶、门头灯。 */
function entrance(item: BuildingItem, env: BuildEnv, y = item.pad, big = false) {
  const s = item.style;
  const f = frontFrame(item);
  const t = Math.max(1.6, Math.min(f.len - 1.6, f.len * s.frontP));
  const cx = f.p0[0] + f.dx * t + f.nx * 0.07;
  const cz = f.p0[1] + f.dz * t + f.nz * 0.07;
  const yaw = Math.atan2(f.dz, f.dx);
  const w = big ? 4.6 : 2.6;
  addBox(env.glass, env.glassCol, cx, y + 0.02, cz, w, 2.9, 0.08, yaw, [0.11, 0.15, 0.18]);
  addBox(env.trim, env.trimCol, cx, y, cz, w + 0.3, 0.12, 0.2, yaw, s.pal.trim);
  addBox(env.trim, env.trimCol, cx, y + 2.9, cz, w + 0.3, 0.18, 0.2, yaw, s.pal.trim);
  if (env.level >= 1) {
    addCanopy(env, f, t, y + 3.15, w + 1.4, big ? 2.6 : 1.8, s.pal.trim, s.pal.metal, s.pal.accent);
    for (let i = 0; i < 3; i++) {
      addBox(env.trim, env.trimCol, cx + f.nx * (0.25 + i * 0.36), y - 0.14 * (i + 1), cz + f.nz * (0.25 + i * 0.36), w + 0.5 - i * 0.2, 0.14, 0.38, yaw, shade(s.pal.trim, 0.9));
    }
  }
}

/** 正面的商铺带 + 招牌 + 雨棚。`edges` 可给多个临街面（转角/双面街）。 */
function shopFront(
  item: BuildingItem,
  env: BuildEnv,
  pts: number[][],
  y0: number,
  y1: number,
  count = 2,
  edges?: number[]
) {
  const s = item.style;
  if (s.streetDist > 55 || y1 - y0 < 2.2) return;
  const bandEdges = (edges && edges.length ? edges : shopEdges(item)).filter((e, i, a) => a.indexOf(e) === i);
  addShopBand(env, pts, y0, y1, bandEdges, s.pal.wall);
  if (env.level >= 1) {
    // 商铺带可以四面都有，但招牌/卷帘门只做正反两条主街面，避免整栋楼像灯箱。
    const back = (s.front + Math.floor(pts.length / 2)) % pts.length;
    const signEdges = bandEdges.filter((e) => e === s.front || e === back);
    for (const ei of signEdges.length ? signEdges : [s.front]) {
      const f = edgeFrame(pts, ei);
      const n = Math.max(1, Math.min(count, 6, Math.floor(f.len / 4.2)));
      const cell0 = Math.abs(Math.floor(s.seed * SIGN_COUNT)) % SIGN_COUNT;
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n) * f.len;
        const w = Math.min(5.2, f.len / n - 0.8);
        const cell = (cell0 + i * 3 + ei * 2) % SIGN_COUNT;
        addSignPanel(env, f, t, w, y1 - 0.95, 0.78, cell, s.pal.sign, true);
        // 城镇临街铺面常常半拉卷帘门，玻璃和卷帘混在一起才像真实街面。
        if ((s.wall === 'tile' || s.wall === 'old') && hash2(i * 7.1 + s.seed * 13, 5.2) > 0.54) {
          addRollerShutter(env, f, t, w * 0.86, y0 + 0.14, Math.max(1.4, y1 - y0 - 0.95), shade(s.pal.metal, 0.92));
        }
        // 侧招：从街上看是竖着的一块，比贴在墙上的横匾更醒目。
        if (hash2(i * 5.3 + s.seed * 11, 4.1) > 0.32) {
          addBladeSign(env, f, t + w * 0.5 + 0.15, 1.15, y1 - 2.35, 2.1, (cell + 5) % SIGN_COUNT, s.pal.sign);
        }
        if (hash2(i * 3.1 + s.seed * 9, 2.2) > 0.52) {
          addAwning(env, f, t, y1 - 1.1, w * 0.9, 1.2, i % 2 === 0 ? s.pal.accent : mixRgb(s.pal.accent, [0.9, 0.85, 0.7], 0.45));
        }
        if (env.level >= 2 && hash2(i * 4.7 + s.seed * 6, 8.6) > 0.66) {
          addPottedPlant(
            env,
            f.p0[0] + f.dx * (t + w * 0.38) + f.nx * 0.5,
            y0,
            f.p0[1] + f.dz * (t + w * 0.38) + f.nz * 0.5,
            0.78,
            shade(s.pal.metal, 0.72),
            [0.2, 0.4, 0.16]
          );
        }
      }
    }
  }
}

/** 老城沿街住宅一圈都可能有店面；复杂多边形也只跳过 <4.5m 的碎边。 */
function shopEdges(item: BuildingItem): number[] {
  const s = item.style;
  if (s.long > 24 && s.short > 8 && s.streetDist < 55 && item.pts.length >= 3) {
    const out: number[] = [];
    for (let i = 0; i < item.pts.length; i++) {
      if (edgeFrame(item.pts, i).len > 4.5) out.push(i);
    }
    if (out.length) return out;
  }
  return [s.front];
}

/** 远景 L0 也要有街面：只做商铺带和一排连续阳台，不生成招牌/花池/空调。 */
function massingStreetFacade(item: BuildingItem, env: BuildEnv, balconies: boolean) {
  if (env.level !== 0) return;
  const s = item.style;
  if (s.streetDist > 50 || s.groundH < 2.2) return;
  const pad = item.pad;
  const top = item.top;
  const edges = shopEdges(item);
  addShopBand(env, item.pts, pad, pad + s.groundH, edges, s.pal.wall);
  if (!balconies || s.floors < 3) return;
  // 远景只在临街正面做连续阳台；四个面都做会把城区三角面推高一个量级。
  const f = edgeFrame(item.pts, s.front);
  if (f.len < 8) return;
  const yaw = Math.atan2(f.dz, f.dx);
  for (let fl = 1; fl < s.floors - 1; fl++) {
    const y = pad + s.groundH + (fl - 1) * s.floorH;
    if (y > top - 2.0) break;
    const cx = f.p0[0] + f.dx * f.len * 0.5 + f.nx * 0.55;
    const cz = f.p0[1] + f.dz * f.len * 0.5 + f.nz * 0.55;
    addBox(env.trim, env.trimCol, cx, y, cz, f.len * 0.86, 0.14, 1.1, yaw, shade(s.pal.trim, 0.82));
    // 实心栏板比两根细金属杆更像中国老住宅的连续阳台，40m 外也读得出来。
    const rx = f.p0[0] + f.dx * f.len * 0.5 + f.nx * 1.02;
    const rz = f.p0[1] + f.dz * f.len * 0.5 + f.nz * 1.02;
    addBox(env.trim, env.trimCol, rx, y + 0.12, rz, f.len * 0.86, 0.5, 0.12, yaw, shade(s.pal.trim, 1.08));
    addBox(env.metal, env.metalCol, rx, y + 0.63, rz, f.len * 0.86, 0.05, 0.06, yaw, shade(s.pal.metal, 1.05));
  }
}

/** 远景骑楼：底层柱廊 + 商铺带，避免老街在低画质下变成一排封死的盒子。 */
function massingArcade(item: BuildingItem, env: BuildEnv) {
  if (env.level !== 0 || !item.style.arcade || item.style.streetDist > 45) return;
  const s = item.style;
  const pad = item.pad;
  const f = edgeFrame(item.pts, s.front);
  const inner = offsetRing(item.pts, -1.45) ?? item.pts;
  addShopBand(env, inner, pad, pad + Math.min(s.groundH, 4.2), [s.front], s.pal.wall);
  const cols = Math.max(2, Math.round(f.len / 3.6));
  for (let i = 0; i <= cols; i++) {
    const t = (i / cols) * f.len;
    addColumn(
      env,
      f.p0[0] + f.dx * t - f.nx * 0.22,
      pad,
      f.p0[1] + f.dz * t - f.nz * 0.22,
      pad + Math.min(s.groundH, 4.2) - 0.1,
      0.22,
      shade(s.pal.trim, 1.0),
      false
    );
  }
}

/** 楼层腰带。 */
function floorBands(item: BuildingItem, env: BuildEnv, pts: number[][], y0: number, y1: number, every: number) {
  if (env.level < 1) return;
  const s = item.style;
  const floors = Math.floor((y1 - y0) / s.floorH);
  const step = Math.max(1, every);
  for (let f = step; f < floors - 1; f += step) {
    const y = y0 + f * s.floorH;
    addCornice(env.trim, env.trimCol, pts, y - 0.09, 0.18, 0.18, s.pal.trim, 0.92);
  }
}

/** 屋顶设备：楼梯间、水箱、天线、太阳能。 */
function roofKit(
  item: BuildingItem,
  env: BuildEnv,
  pts: number[][],
  y: number,
  kind: 'office' | 'res' | 'industrial' | 'mall'
) {
  if (env.level < 1) return;
  const s = item.style;
  const f = roofFrame(pts, -0.9);
  const seed = s.seed;
  const px = (u: number) => f.cx + Math.cos(f.yaw) * (u - 0.5) * f.long * 0.6 - Math.sin(f.yaw) * ((hash2(seed * 9, 1.2) - 0.5) * f.short * 0.5);
  const pz = (u: number) => f.cz + Math.sin(f.yaw) * (u - 0.5) * f.long * 0.6 + Math.cos(f.yaw) * ((hash2(seed * 9, 1.2) - 0.5) * f.short * 0.5);
  if (f.long < 6 || f.short < 5) return;
  const bw = Math.min(4.6, Math.max(2.6, f.long * 0.2));
  const bd = Math.min(3.4, Math.max(2.2, f.short * 0.24));
  addBulkhead(env, px(0.24), y, pz(0.24), bw, bd, 2.7, f.yaw, s.pal.wall, s.pal.trim);
  if (kind === 'res' || kind === 'mall') {
    addWaterTank(env, px(0.72), y, pz(0.72), Math.min(1.3, f.short * 0.12), 1.7, s.pal.metal);
    if (env.level >= 2) {
      addSolarPanel(env, px(0.5), y + 0.05, pz(0.5), Math.min(3.2, f.long * 0.22), 1.4, f.yaw, s.pal.glass, shade(s.pal.metal, 0.6));
      addSolarPanel(env, px(0.62), y + 0.05, pz(0.62), Math.min(3.0, f.long * 0.2), 1.4, f.yaw, s.pal.glass, shade(s.pal.metal, 0.6));
    }
    // 城中村/老镇屋顶的蓝红铁皮加建，是卫星图上最显眼的色块；中景也保留。
    if (kind === 'res' && hash2(seed * 6.7, 8.2) > (env.level >= 2 ? 0.42 : 0.64)) {
      const panel: RGB = hash2(seed * 2.2, 3.4) > 0.5 ? [0.2, 0.34, 0.48] : [0.56, 0.25, 0.2];
      addRooftopShed(
        env,
        px(0.84),
        y,
        pz(0.18),
        Math.min(3.4, Math.max(1.6, f.long * 0.26)),
        Math.min(2.6, Math.max(1.4, f.short * 0.24)),
        2.15,
        f.yaw,
        panel,
        shade(panel, 1.15)
      );
    }
  }
  if (kind === 'office' || kind === 'mall') {
    addCylinder(env.metal, env.metalCol, px(0.42), y, pz(0.42), 1.3, 1.1, y + 2.1, 10, s.pal.metal);
    addCylinder(env.metal, env.metalCol, px(0.58), y, pz(0.58), 1.1, 0.95, y + 1.8, 10, s.pal.metal);
  }
  if (kind === 'industrial') {
    for (let i = 0; i < 4; i++) {
      addCylinder(env.metal, env.metalCol, px(0.2 + i * 0.2), y, pz(0.3 + (i % 2) * 0.4), 0.5, 0.4, y + 1.2, 8, s.pal.metal);
    }
  }
  if (env.level >= 2) {
    if (kind === 'office' || kind === 'mall' || item.h > 45) {
      addAntenna(env, px(0.14), y, pz(0.14), 5.2, s.pal.metal, [1, 0.12, 0.08]);
    }
    // 屋顶绿植
    if ((kind === 'res' || kind === 'mall') && hash2(seed * 3.3, 9.1) > 0.5) {
      for (let i = 0; i < 3; i++) {
        addBox(
          env.foliage,
          env.foliageCol,
          px(0.2 + i * 0.2),
          y + 0.2,
          pz(0.55),
          0.8 + hash2(i, seed) * 0.8,
          0.5,
          0.8,
          0,
          [0.22, 0.36, 0.18]
        );
      }
    }
  }
}

/** 塔楼外立面的竖向线条 / 角部灯带。 */
function towerTrim(item: BuildingItem, env: BuildEnv, pts: number[][], y0: number, y1: number) {
  if (env.level < 2) return;
  const s = item.style;
  if (s.arch === 'tower-residential') return;
  const n = pts.length;
  const count = Math.min(10, Math.floor(item.style.long / 3));
  for (let i = 0; i < n; i++) {
    const f = edgeFrame(pts, i);
    if (f.len < 6) continue;
    const m = Math.min(count, Math.max(2, Math.floor(f.len / 4)));
    for (let k = 0; k < m; k++) {
      const t = ((k + 0.5) / m) * f.len;
      const px = f.p0[0] + f.dx * t + f.nx * 0.2;
      const pz = f.p0[1] + f.dz * t + f.nz * 0.2;
      addBox(env.trim, env.trimCol, px, y0, pz, 0.16, y1 - y0, 0.4, Math.atan2(f.dz, f.dx), shade(s.pal.trim, 0.95), 0.94);
    }
  }
  // 顶部角灯
  for (let i = 0; i < Math.min(4, pts.length); i++) {
    const p = pts[i];
    addBox(env.sign, env.signCol, p[0], y1 - 0.7, p[1], 0.22, 0.6, 0.22, 0, [0.95, 0.86, 0.62]);
  }
}

/* ------------------------------------------------------------------ */
/* 塔楼 / 板楼                                                         */
/* ------------------------------------------------------------------ */

function tower(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const office = s.arch === 'tower-office' || s.arch === 'tower-hotel';
  const res = s.arch === 'tower-residential';
  const pad = item.pad;
  const top = item.top;
  const groundH = Math.min(s.groundH, Math.max(2.8, top - pad - 2));
  const podiumTop = s.podium ? pad + s.floorH * s.podium + (groundH - s.floorH) : pad + groundH;
  let towerPts = s.podium ? offsetRing(item.pts, -s.towerInset) ?? item.pts : item.pts;
  // 高层切角：矩形塔楼变八边形，天际线不再是四个直角。
  if ((s.landmark || s.economy >= 2 || hash2(s.seed * 7.3, 2.2) > 0.55) && s.short > 14) {
    towerPts = chamferPoly(towerPts, Math.min(2.6, s.short * 0.09));
  }
  const crownH = env.level >= 1 && top - pad > 46 ? Math.min(7, (top - pad) * 0.075) : 0;
  const crownPts = crownH > 0 ? offsetRing(towerPts, -2.0) ?? towerPts : towerPts;

  if (s.podium) {
    addWalls(env.wall, env.wallCol, item.pts, pad + groundH, podiumTop, wallOpts(item));
  }
  addWalls(env.wall, env.wallCol, towerPts, s.podium ? podiumTop : pad + groundH, top - crownH, wallOpts(item));
  if (crownH > 0) addWalls(env.wall, env.wallCol, crownPts, top - crownH, top, wallOpts(item, shade(s.pal.wall, 1.04)));
  if (env.level >= 1 && !office && s.floors >= 9 && hash2(s.seed * 4.4, 7.1) > 0.5) {
    addCornerBay(env, towerPts, 0, s.podium ? podiumTop : pad + groundH, top - crownH, 1.65, 0.72, s.pal.trim, s.pal.glass, s.floorH, env.level === 2 ? 2 : 1);
  }

  // 底层：办公大堂 / 住宅门厅
  if (env.level >= 1 && s.streetDist < 50) {
    const f = frontFrame(item);
    const w = Math.min(f.len * 0.55, office ? 7.5 : 4.8);
    const t = f.len * s.frontP;
    const cx = f.p0[0] + f.dx * t + f.nx * 0.05;
    const cz = f.p0[1] + f.dz * t + f.nz * 0.05;
    const yaw = Math.atan2(f.dz, f.dx);
    addBox(env.glass, env.glassCol, cx, pad + 0.15, cz, w, groundH - 0.6, 0.1, yaw, office ? [0.16, 0.24, 0.28] : [0.15, 0.19, 0.2]);
    for (let i = 0; i <= 3; i++) {
      addBox(env.trim, env.trimCol, cx + f.dx * ((i / 3 - 0.5) * w), pad, cz + f.dz * ((i / 3 - 0.5) * w), 0.14, groundH - 0.4, 0.16, yaw, shade(s.pal.metal, 0.9));
    }
    addCanopy(env, f, t, pad + groundH - 0.35, w + 1.2, 2.4, s.pal.trim, s.pal.metal, s.pal.accent);
    entrance(item, env, pad, office);
    shopFront(item, env, item.pts, pad, pad + groundH, 1);
  } else if (env.level === 0 && s.streetDist < 50) {
    addShopBand(env, item.pts, pad, pad + groundH, [s.front], s.pal.wall);
  }

  // 裙楼檐口
  if (s.podium && env.level >= 1) {
    addCornice(env.trim, env.trimCol, item.pts, podiumTop - 0.5, 0.55, 0.5, s.pal.trim);
  }
  floorBands(item, env, towerPts, s.podium ? podiumTop : pad + groundH, top - crownH, office ? 4 : 5);

  // 屋顶
  const roofPts = crownPts;
  addTop(env.roof, env.roofCol, roofPts, top, s.pal.roof, 6, 0.9);
  addParapet(env.trim, env.trimCol, roofPts, top, s.landmark ? 1.4 : 0.9, 0.26, s.pal.trim);
  if (s.podium && env.level >= 1) {
    // 裙楼屋面（塔楼之外的环）
    addTop(env.roof, env.roofCol, item.pts, podiumTop, shade(s.pal.roof, 0.92), 6, 0.9);
  }
  roofKit(item, env, roofPts, top, office ? 'office' : 'res');
  if (env.level >= 1 && office) towerTrim(item, env, towerPts, s.podium ? podiumTop : pad + groundH, top - crownH);

  // 住宅阳台
  if (res && env.level >= 1 && s.streetDist < 70) {
    const f = frontFrame(item);
    if (f.len > 6) {
      const n = f.len > 22 ? 3 : 2;
      const w = Math.min(3.4, f.len / n - 0.7);
      const start = Math.max(1, Math.floor(groundH / s.floorH) + 1);
      for (let fl = start; fl < s.floors - 1; fl += 1) {
        const y = pad + groundH + (fl - 1) * s.floorH;
        if (y > top - 2) break;
        for (let i = 0; i < n; i++) {
          const t = ((i + 0.5) / n) * f.len;
          const bay = bayChoice(s, fl, i);
          if (bay === 'bay') {
            addBayWindow(env, f, y, t, w * 0.86, 0.62, s.pal.trim, s.pal.glass, env.level === 2 ? 2 : 1);
            if (env.level >= 2 && s.facade === 'grille') {
              addWindowGrille(env, f, y + 0.18, t, w * 0.68, 1.4, s.pal.metal, env.level);
            }
          } else if (bay === 'balcony') {
            addBalcony(env, f, y, t, w, 1.15, s.pal.trim, s.pal.metal, env.level === 2 ? 2 : 1);
            if (env.level >= 1 && hash2(s.seed * 8.3 + fl, i * 1.7) > 0.6) {
              addBalconyPlanter(env, f, y, t, w, 1.15, shade(s.pal.wall, 0.8), [0.2, 0.4, 0.17]);
            }
            if (env.level >= 2 && hash2(s.seed * 8.3 + fl, i * 1.7) > 0.62) {
              addLaundryRack(env, f, y + 0.05, t, w * 0.9, s.pal.metal, env.level);
            }
          }
        }
        if (env.level >= 1 && hash2(s.seed * 8.3 + fl, 6.9) > (env.level >= 2 ? 0.48 : 0.68)) {
          addAcUnit(env, f, y + 0.3, f.len * 0.78, shade(s.pal.metal, 1.1));
        }
      }
    }
  }

  // 顶部酒店招牌 / 办公冠名
  if (env.level >= 1 && (s.arch === 'tower-hotel' || s.landmark) && s.streetDist < 80) {
    const f = frontFrame(item);
    addSignPanel(env, f, f.len * s.frontP, Math.min(9, f.len * 0.5), top - Math.max(5, crownH + 3.2), 1.2, s.arch === 'tower-hotel' ? 1 : 15, [1, 1, 1], false);
  }

  if (env.level >= 1) plinth(item, env);
}

function slab(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = s.groundH;
  const crownH =
    env.level >= 1 && s.floors >= 5 && s.area > 400 && hash2(s.seed * 8.1, 4.4) > 0.5
      ? Math.min(2.4, (top - pad) * 0.08)
      : 0;
  massingStreetFacade(item, env, true);
  const bodyTop = top - crownH;
  const roofPts = crownH > 0 ? offsetRing(item.pts, -0.9) ?? item.pts : item.pts;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, bodyTop, wallOpts(item));
  if (crownH > 0) addWalls(env.wall, env.wallCol, roofPts, bodyTop, top, wallOpts(item, shade(s.pal.wall, 1.03)));
  if (env.level >= 1) {
    shopFront(item, env, item.pts, pad, pad + groundH, Math.max(2, Math.round(item.style.long / 12)), shopEdges(item));
    entrance(item, env, pad);
    if (hash2(s.seed * 5.9, 7.2) > 0.5) {
      const side = edgeFrame(item.pts, (s.front + 1) % item.pts.length);
      addDownpipe(env, item.pts, (s.front + 1) % item.pts.length, side.len * 0.78, pad, bodyTop, [0.68, 0.7, 0.68]);
    }
    floorBands(item, env, item.pts, pad + groundH, bodyTop, 2);
    if (env.level >= 2 && s.floors >= 4 && s.long > 48 && item.pts.length === 4) {
      addFacadeRhythm(env, item.pts, pad + groundH, bodyTop, 7.0, shade(s.pal.trim, 0.94),
        [0, 1, 2, 3].filter((e) => e !== s.front));
    }
    if (hash2(s.seed * 9.7, 5.2) > 0.55) {
      addCornerBay(env, item.pts, s.front, pad + groundH, bodyTop, 1.55, 0.6, s.pal.trim, s.pal.glass, s.floorH, env.level === 2 ? 2 : 1);
    }
    // 楼梯间凸出体
    const f = frontFrame(item);
    const n = Math.max(2, Math.round(item.style.long / 24));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.6) / n) * f.len;
      const cx = f.p0[0] + f.dx * t - f.nx * 1.1;
      const cz = f.p0[1] + f.dz * t - f.nz * 1.1;
      addBox(env.wall, env.wallCol, cx, pad, cz, 2.4, bodyTop - pad, 2.2, Math.atan2(f.dz, f.dx), shade(s.pal.wall, 0.98));
    }
  }
  // 阳台 / 凸窗：取长边
  if (env.level >= 1) {
    const f = frontFrame(item);
    const n = Math.max(2, Math.round(f.len / 4.2));
    const w = Math.min(3.2, f.len / n - 0.5);
    for (let fl = 1; fl < s.floors - 1; fl++) {
      const y = pad + groundH + (fl - 1) * s.floorH;
      if (y > bodyTop - 1.8) break;
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n) * f.len;
        const bay = bayChoice(s, fl, i);
        if (bay === 'bay') {
          addBayWindow(env, f, y, t, w * 0.85, 0.55, s.pal.trim, s.pal.glass, env.level === 2 ? 2 : 1);
          if (env.level >= 2 && s.facade === 'grille') {
            addWindowGrille(env, f, y + 0.22, t, w * 0.68, 1.35, s.pal.metal, env.level);
          }
        } else if (bay === 'balcony') {
          addBalcony(env, f, y, t, w, 1.05, s.pal.trim, s.pal.metal, env.level === 2 ? 2 : 0);
          if (env.level >= 1 && hash2(fl * 3.9 + s.seed * 4, i * 3.3) > 0.54) {
            addBalconyPlanter(env, f, y, t, w, 1.05, shade(s.pal.wall, 0.8), [0.2, 0.4, 0.17]);
          }
          if (env.level >= 2 && hash2(fl * 6.1 + s.seed * 5, i * 1.4) > 0.76) {
            addBalconyEnclosure(env, f, y, t, w, 1.05, 1.18, [0.3, 0.31, 0.3], s.pal.glass);
          }
          if (env.level >= 1 && (fl + i) % 5 === 0) {
            addLaundryRack(env, f, y + 0.04, t, w * 0.86, s.pal.metal, env.level);
          }
        }
      }
      if (env.level >= 1 && fl % 3 === 0 && hash2(fl * 3.3 + s.seed, 8.8) > 0.42) {
        addAcUnit(env, f, y + 0.22, f.len * 0.82, shade(s.pal.metal, 1.1));
      }
    }
  }
  flatRoof(item, env, roofPts, top, s.pal.roof);
  roofKit(item, env, roofPts, top, 'res');
  if (env.level >= 1) plinth(item, env);
}

function apartment(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = s.groundH;
  // 中高层住宅顶部退台一层，形成有收分的轮廓。
  const crownH =
    env.level >= 1 && s.floors >= 6 && s.area > 240 && hash2(s.seed * 5.7, 8.4) > 0.42
      ? Math.min(2.8, (top - pad) * 0.09)
      : 0;
  massingStreetFacade(item, env, true);
  const bodyTop = top - crownH;
  const roofPts = crownH > 0 ? offsetRing(item.pts, -1.0) ?? item.pts : item.pts;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, bodyTop, wallOpts(item));
  if (crownH > 0) addWalls(env.wall, env.wallCol, roofPts, bodyTop, top, wallOpts(item, shade(s.pal.wall, 1.03)));
  if (env.level >= 1) {
    shopFront(item, env, item.pts, pad, pad + groundH, 2, shopEdges(item));
    entrance(item, env, pad);
    if (hash2(s.seed * 5.1, 9.2) > 0.48) {
      const side = edgeFrame(item.pts, (s.front + 1) % item.pts.length);
      addDownpipe(env, item.pts, (s.front + 1) % item.pts.length, side.len * 0.8, pad, bodyTop, [0.68, 0.7, 0.68]);
    }
    floorBands(item, env, item.pts, pad + groundH, bodyTop, 2);
    if (env.level >= 2 && s.floors >= 4 && s.long > 46 && item.pts.length === 4) {
      addFacadeRhythm(env, item.pts, pad + groundH, bodyTop, 6.6, shade(s.pal.trim, 0.94),
        [0, 1, 2, 3].filter((e) => e !== s.front));
    }
    if (s.floors >= 4 && hash2(s.seed * 6.1, 3.7) > 0.48) {
      addCornerBay(env, item.pts, s.front, pad + groundH, bodyTop, 1.5, 0.62, s.pal.trim, s.pal.glass, s.floorH, env.level === 2 ? 2 : 1);
    }
    const f = frontFrame(item);
    const n = Math.max(2, Math.min(3, Math.round(f.len / 5)));
    const w = Math.min(3.2, f.len / n - 0.5);
    for (let fl = 1; fl < s.floors - 1; fl++) {
      const y = pad + groundH + (fl - 1) * s.floorH;
      if (y > bodyTop - 1.8) break;
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n) * f.len;
        const bay = bayChoice(s, fl, i);
        // 凸窗与阳台交替：同一立面出现两种进深，不再是贴图纸。
        if (bay === 'bay') {
          addBayWindow(env, f, y, t, w * 0.82, 0.62, s.pal.trim, s.pal.glass, env.level === 2 ? 2 : 1);
          if (env.level >= 2 && (s.facade === 'grille' ? i === 0 : i === 0 && (fl + 2) % 3 === 0)) {
            addWindowGrille(env, f, y + 0.2, t, w * 0.68, 1.4, s.pal.metal, env.level);
          }
        } else if (bay === 'balcony') {
          addBalcony(env, f, y, t, w, 1.0, s.pal.trim, s.pal.metal, env.level === 2 ? 2 : 0);
          if (env.level >= 1 && hash2(fl * 4.7 + s.seed * 3, i * 2.9) > 0.52) {
            addBalconyPlanter(env, f, y, t, w, 1.0, shade(s.pal.wall, 0.8), [0.2, 0.4, 0.17]);
          }
          if (env.level >= 2 && hash2(fl * 5.3 + s.seed * 7, i * 1.9) > 0.74) {
            addBalconyEnclosure(env, f, y, t, w, 1.0, 1.2, [0.28, 0.3, 0.29], s.pal.glass);
          }
          if (env.level >= 1 && i === n - 1 && fl % 3 === 0) {
            addLaundryRack(env, f, y + 0.04, t, w * 0.84, s.pal.metal, env.level);
          }
        }
      }
      if (env.level >= 1 && fl % 2 === 0) {
        addAcUnit(env, f, y + 0.2, ((0.72) / 1) * f.len * 0.82, shade(s.pal.metal, 1.15));
      }
    }
  }
  if (s.roof === 'gable' || s.roof === 'hip') {
    const rf = styleRoofFrame(item.pts, s, 0.5);
    if (rf) addHipRoof(env, item.pts, top + 0.05, Math.min(3.4, s.short * 0.26 + 1.2), 0.55, s.pal.roof, s.pal.trim, shade(s.pal.roof, 0.8));
    else flatRoof(item, env, roofPts, top, s.pal.roof);
  } else {
    flatRoof(item, env, roofPts, top, s.pal.roof);
    roofKit(item, env, roofPts, top, 'res');
  }
  if (env.level >= 1) plinth(item, env);
}

/* ------------------------------------------------------------------ */
/* 骑楼 / 自建房 / 别墅                                                */
/* ------------------------------------------------------------------ */

function shophouse(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = Math.min(s.groundH, Math.max(3.0, top - pad - 2.6));
  massingArcade(item, env);
  if (s.arcade && env.level >= 1) {
    const inner = offsetRing(item.pts, -1.55);
    if (inner) {
      // 上层出挑，底层退进
      addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
      addWalls(env.wall, env.wallCol, inner, pad, pad + groundH, { ...wallOpts(item), edges: [s.front] });
      addShopBand(env, inner, pad, pad + groundH, [s.front], s.pal.wall);
      // 骑楼底
      const f = edgeFrame(item.pts, s.front);
      const fi = edgeFrame(inner, s.front);
      addTop(env.trim, env.trimCol, [f.p0, f.p1, fi.p1, fi.p0], pad + groundH - 0.02, shade(s.pal.trim, 0.82), 0);
      const cols = Math.max(2, Math.round(f.len / 3.4));
      for (let i = 0; i <= cols; i++) {
        const t = (i / cols) * f.len;
        const px = f.p0[0] + f.dx * t - f.nx * 0.28;
        const pz = f.p0[1] + f.dz * t - f.nz * 0.28;
        addColumn(env, px, pad, pz, pad + groundH - 0.1, 0.24, shade(s.pal.trim, 1.02), false);
      }
      // 挂招牌 / 吊灯
      const cell = Math.abs(Math.floor(s.seed * SIGN_COUNT)) % SIGN_COUNT;
      addSignPanel(env, f, f.len * s.frontP, Math.min(4.2, f.len * 0.45), pad + groundH - 0.85, 0.7, cell, s.pal.sign, true);
      addBladeSign(env, f, f.len * s.frontP + 2.3, 1.2, pad + groundH - 2.5, 2.2, (cell + 7) % SIGN_COUNT, s.pal.sign);
      if (env.level >= 2) {
        for (let i = 1; i < cols; i++) {
          const t = (i / cols) * f.len;
          addBox(env.sign, env.signCol, f.p0[0] + f.dx * t, pad + groundH - 0.45, f.p0[1] + f.dz * t, 0.16, 0.32, 0.16, 0, [1, 0.82, 0.52]);
        }
      }
    } else {
      addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
      shopFront(item, env, item.pts, pad, pad + groundH, 2);
    }
  } else {
    addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
    if (env.level >= 1) shopFront(item, env, item.pts, pad, pad + groundH, 2);
    else addShopBand(env, item.pts, pad, pad + groundH, [s.front], s.pal.wall);
  }
  if (env.level >= 1) {
    floorBands(item, env, item.pts, pad + groundH, top, 2);
    const f = frontFrame(item);
    if (s.arcade) {
      addTiledBase(env, item.pts, pad, 0.6, shade(s.pal.wall, 0.74));
      addQilouWindowFrames(env, f, pad + groundH, Math.max(0, s.floors - 1), s.floorH, [0.36, 0.25, 0.19]);
      addArcadePilasters(env, f, pad + groundH, top, Math.max(2, Math.round(f.len / 3.6)), shade(s.pal.trim, 0.94));
      addQilouParapet(env, f, top, s.pal.trim);
      const side = edgeFrame(item.pts, (s.front + 1) % item.pts.length);
      addDownpipe(env, item.pts, (s.front + 1) % item.pts.length, side.len * 0.8, pad, top, [0.7, 0.7, 0.67]);
      const nl = Math.max(2, Math.min(3, Math.round(f.len / 5.2)));
      for (let i = 0; i < nl; i++) {
        const t = ((i + 0.5) / nl) * f.len;
        addLantern(
          env,
          f.p0[0] + f.dx * t - f.nx * 1.05,
          pad + groundH - 0.12,
          f.p0[1] + f.dz * t - f.nz * 1.05,
          0.18,
          [0.76, 0.1, 0.08],
          s.pal.metal
        );
      }
    }
    // 上层小阳台
    for (let fl = 1; fl < s.floors - 1; fl++) {
      if (hash2(fl * 3.1 + s.seed * 8, 4.4) > 0.55) continue;
      const y = pad + groundH + (fl - 1) * s.floorH;
      if (y > top - 1.8) break;
      addBalcony(env, f, y, f.len * s.frontP, Math.min(2.6, f.len * 0.45), 0.75, s.pal.trim, s.pal.metal, 0);
      if (env.level >= 1 && hash2(fl * 6.1 + s.seed, 8.3) > 0.56) {
        addBalconyPlanter(env, f, y, f.len * s.frontP, Math.min(2.2, f.len * 0.38), 0.75, shade(s.pal.wall, 0.78), [0.2, 0.38, 0.16]);
      }
      if (env.level >= 2) {
        addWindowGrille(env, f, y + 0.35, f.len * s.frontP, Math.min(2.2, f.len * 0.36), 1.35, s.pal.metal, env.level);
        if (hash2(fl * 2.7 + s.seed * 5, 7.4) > 0.64) {
          addLaundryRack(env, f, y + 0.06, f.len * s.frontP, Math.min(2.2, f.len * 0.36), s.pal.metal, env.level);
        }
      }
    }
  }
  if (s.roof === 'gable' || s.roof === 'hip') {
    const rf = styleRoofFrame(item.pts, s, 0.45);
    if (rf) addHipRoof(env, item.pts, top + 0.02, Math.min(2.8, s.short * 0.24 + 1.0), 0.45, s.pal.roof, s.pal.trim, shade(s.pal.roof, 0.78));
    else flatRoof(item, env, item.pts, top, s.pal.roof);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
    roofKit(item, env, item.pts, top, 'res');
  }
  if (env.level >= 1) plinth(item, env);
}

/**
 * 岭南城镇自建房 / 临街商住楼 / 城中村。
 *
 * 三者共用同一套“底层卷帘门 + 上层凸窗/阳台 + 防盗网 + 屋顶加建”的语法，
 * 差别在面宽、层数、是否有外挂楼梯，以及屋顶是坡顶还是平顶。
 */
function selfBuilt(item: BuildingItem, env: BuildEnv, dense: boolean) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = Math.min(s.groundH, Math.max(2.8, top - pad - 2.2));
  addWalls(env.wall, env.wallCol, item.pts, pad, top, wallOpts(item));
  massingStreetFacade(item, env, dense);
  if (env.level >= 1) {
    const f = frontFrame(item);
    const yaw = Math.atan2(f.dz, f.dx);
    addTiledBase(env, item.pts, pad, 0.62, shade(s.pal.wall, 0.76));
    if (hash2(s.seed * 6.1, 4.6) > 0.42) {
      const side = edgeFrame(item.pts, (s.front + 1) % item.pts.length);
      addDownpipe(env, item.pts, (s.front + 1) % item.pts.length, side.len * 0.84, pad, top, [0.66, 0.68, 0.66]);
    }
    // 底层：一间或两间卷帘门，间杂玻璃门面；店招直接压在门头上。
    const ng = Math.max(1, Math.min(dense ? 3 : 2, Math.floor(f.len / 3.4)));
    for (let i = 0; i < ng; i++) {
      const t = ((i + 0.5) / ng) * f.len;
      const w = Math.min(4.3, f.len / ng - 0.45);
      const cell = Math.abs(Math.floor(s.seed * SIGN_COUNT) + i * 5) % SIGN_COUNT;
      const closed = hash2(i * 4.7 + s.seed * 9, 2.5) > (dense ? 0.42 : 0.58);
      if (closed) {
        addRollerShutter(env, f, t, w * 0.9, pad + 0.12, Math.max(1.6, groundH - 1.15), shade(s.pal.metal, 0.9));
      } else {
        addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.06, pad + 0.12, f.p0[1] + f.dz * t + f.nz * 0.06, w * 0.88, Math.max(1.4, groundH - 1.2), 0.07, yaw, [0.13, 0.18, 0.2]);
        addBox(env.trim, env.trimCol, f.p0[0] + f.dx * t + f.nx * 0.09, pad + 0.08, f.p0[1] + f.dz * t + f.nz * 0.09, w * 0.94, 0.1, 0.15, yaw, s.pal.trim);
      }
      addSignPanel(env, f, t, w, pad + groundH - 0.72, 0.64, cell, s.pal.sign, true);
      if (env.level >= 2 && hash2(i * 2.3 + s.seed * 5, 8.1) > 0.55) {
        addBladeSign(env, f, t + w * 0.55, 0.95, pad + groundH - 2.25, 1.75, (cell + 3) % SIGN_COUNT, s.pal.sign);
      }
    }
    // 门联、门口花盆：让底层不是一排卷帘门。
    if (s.streetDist < 55 && hash2(s.seed * 7.3, 5.8) > 0.34) {
      addDoorCouplets(env, f, f.len * s.frontP, pad + 0.48, 1.72, [0.72, 0.08, 0.06]);
    }
    if (s.streetDist < 45 && hash2(s.seed * 4.1, 8.6) > 0.4) {
      for (const side of [-1, 1]) {
        addPottedPlant(
          env,
          f.p0[0] + f.dx * (f.len * s.frontP + side * 1.75) + f.nx * 0.32,
          pad,
          f.p0[1] + f.dz * (f.len * s.frontP + side * 1.75) + f.nz * 0.32,
          0.72,
          shade(s.pal.wall, 0.8),
          [0.2, 0.38, 0.18]
        );
      }
    }
    // 瓷砖勒脚 / 台阶
    addBox(env.trim, env.trimCol, f.p0[0] + f.dx * (f.len * 0.5) + f.nx * 0.04, pad - 0.02, f.p0[1] + f.dz * (f.len * 0.5) + f.nz * 0.04, f.len + 0.12, 0.55, 0.09, yaw, shade(s.pal.wall, 0.82));
    addBox(env.trim, env.trimCol, f.p0[0] + f.dx * (f.len * 0.5) + f.nx * 0.22, pad - 0.16, f.p0[1] + f.dz * (f.len * 0.5) + f.nz * 0.22, f.len * 0.82, 0.16, 0.42, yaw, shade(s.pal.trim, 0.78));
    floorBands(item, env, item.pts, pad + groundH, top, 2);

    // 上层：凸窗和阳台交替，窄面宽只放一跨。
    const n = Math.max(1, Math.min(dense ? 2 : 2, Math.floor(f.len / 3.2)));
    const w = Math.min(2.8, f.len / n - 0.4);
    for (let fl = 1; fl < s.floors; fl++) {
      const y = pad + groundH + (fl - 1) * s.floorH;
      if (y > top - 1.8) break;
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n) * f.len;
        const bay = s.facade === 'balcony' ? false : s.facade === 'bay' || s.facade === 'grille' ? true : hash2(s.seed * 7.3 + fl * 1.9, i * 3.1) > 0.46;
        if (bay) {
          addBayWindow(env, f, y, t, w * 0.88, 0.62, s.pal.trim, s.pal.glass, env.level === 2 ? 2 : 1);
          if (env.level >= 2 && (s.facade === 'grille' || hash2(fl * 2.9 + s.seed, i * 4.4) > 0.52)) {
            addWindowGrille(env, f, y + 0.18, t, w * 0.72, 1.4, s.pal.metal, env.level);
          }
        } else {
          addBalcony(env, f, y, t, w, 0.92, s.pal.trim, s.pal.metal, env.level === 2 ? 2 : 1);
          if (env.level >= 1 && hash2(fl * 4.1 + s.seed * 3, i * 2.2) > 0.6) {
            addBalconyPlanter(env, f, y, t, w, 0.92, shade(s.pal.wall, 0.78), [0.2, 0.38, 0.16]);
          }
          if (env.level >= 2 && hash2(fl * 5.3 + s.seed * 7, i * 1.7) > 0.72) {
            addBalconyEnclosure(env, f, y, t, w, 0.92, 1.15, [0.28, 0.3, 0.29], s.pal.glass);
          }
          if (env.level >= 1 && hash2(fl * 4.1 + s.seed * 3, i * 2.2) > 0.78) {
            addLaundryRack(env, f, y + 0.04, t, w * 0.82, s.pal.metal, env.level);
          }
        }
        if (hash2(fl * 8.7 + s.seed, i * 1.3) > (env.level >= 2 ? 0.5 : 0.66)) {
          addAcUnit(env, f, y + 0.22, i % 2 === 0 ? t + w * 0.46 : t - w * 0.46, shade(s.pal.metal, 1.12));
        }
      }
    }
    // 外挂楼梯：城中村最典型的侧面构件。
    if (env.level >= 2 && (dense || s.floors >= 3) && hash2(s.seed * 7, 2.8) > 0.42) {
      const side = edgeFrame(item.pts, (s.front + 1) % item.pts.length);
      addStairs(env, side.p0[0] + side.dx * 1.2 + side.nx * 0.32, pad, side.p0[1] + side.dz * 1.2 + side.nz * 0.32, Math.atan2(side.dz, side.dx), Math.min(10, s.floors * 2.1), 0.28, 0.3, s.pal.trim, s.pal.metal);
    }
  }
  if (s.roof === 'gable' || s.roof === 'hip') {
    const rf = styleRoofFrame(item.pts, s, 0.5);
    if (rf) addGableRoof(env, item.pts, top + 0.02, Math.min(3.0, s.short * 0.3 + 1.0), 0.5, s.pal.roof, s.pal.wall, s.pal.trim);
    else flatRoof(item, env, item.pts, top, s.pal.roof);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
    // 鼎湖/端州自建房的屋顶钢棚：不改变体量，但把第五立面从一块灰色平板变成有生活痕迹的棚架。
    if (env.level >= 1) {
      const panel: RGB = hash2(s.seed * 2.8, 4.2) > 0.5 ? [0.2, 0.34, 0.48] : [0.56, 0.25, 0.2];
      const chance = dense ? 0.3 : 0.58;
      if (hash2(s.seed * 5.1, 7.9) > chance) {
        addRoofCanopy(env, item.pts, top, panel, s.pal.metal);
      }
    }
    roofKit(item, env, item.pts, top, 'res');
    if (env.level >= 2 && (dense || hash2(s.seed * 3.9, 7.7) > 0.68)) {
      const rf = roofFrame(item.pts, -1.4);
      const panel: RGB = hash2(s.seed * 2.8, 4.2) > 0.5 ? [0.2, 0.34, 0.48] : [0.56, 0.25, 0.2];
      addRooftopShed(env, rf.cx + 1.2, top + 0.02, rf.cz - 0.8, Math.min(3.0, rf.long * 0.22), Math.min(2.4, rf.short * 0.26), 2.1, rf.yaw, panel, shade(panel, 1.12));
    }
  }
  if (env.level >= 1) plinth(item, env);
}

function village(item: BuildingItem, env: BuildEnv) {
  selfBuilt(item, env, false);
}

function townhouse(item: BuildingItem, env: BuildEnv) {
  selfBuilt(item, env, false);
}

function urbanVillage(item: BuildingItem, env: BuildEnv) {
  selfBuilt(item, env, true);
}

function villa(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  addWalls(env.wall, env.wallCol, item.pts, pad, top, wallOpts(item));
  if (env.level >= 1) {
    const f = frontFrame(item);
    // 门廊
    const t = f.len * s.frontP;
    const yaw = Math.atan2(f.dz, f.dx);
    addBox(env.trim, env.trimCol, f.p0[0] + f.dx * t + f.nx * 1.0, pad, f.p0[1] + f.dz * t + f.nz * 1.0, 3.6, 0.16, 2.0, yaw, s.pal.trim);
    for (const side of [-1, 1]) {
      addColumn(env, f.p0[0] + f.dx * (t + side * 1.5) + f.nx * 1.8, pad, f.p0[1] + f.dz * (t + side * 1.5) + f.nz * 1.8, pad + 3.4, 0.16, s.pal.trim, true);
    }
    entrance(item, env, pad);
    // 凸窗
    if (s.floors >= 2) {
      addBox(env.wall, env.wallCol, f.p0[0] + f.dx * t + f.nx * 0.45, pad + 3.4, f.p0[1] + f.dz * t + f.nz * 0.45, 2.4, 1.9, 0.9, yaw, shade(s.pal.wall, 1.02));
      addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.9, pad + 3.55, f.p0[1] + f.dz * t + f.nz * 0.9, 2.0, 1.5, 0.06, yaw, [0.2, 0.3, 0.34]);
    }
    // 小院绿植
    for (let i = 0; i < 2; i++) {
      addBox(env.foliage, env.foliageCol, f.p0[0] + f.dx * (1.0 + i * 0.9), pad + 0.1, f.p0[1] + f.dz * (1.0 + i * 0.9), 0.9, 0.7, 0.9, 0, [0.2, 0.34, 0.16]);
    }
  }
  if (s.roof === 'gable' || s.roof === 'hip') {
    const rf = styleRoofFrame(item.pts, s, 0.55);
    if (rf) addGableRoof(env, item.pts, top + 0.02, Math.min(3.2, s.short * 0.32 + 1.1), 0.55, s.pal.roof, s.pal.wall, s.pal.trim);
    else flatRoof(item, env, item.pts, top, s.pal.roof);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
    roofKit(item, env, item.pts, top, 'res');
  }
  if (env.level >= 1) plinth(item, env);
}

function shed(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  addWalls(env.wall, env.wallCol, item.pts, pad, top, wallOpts(item));
  if (env.level >= 1) {
    const f = frontFrame(item);
    const yaw = Math.atan2(f.dz, f.dx);
    addBox(env.glass, env.glassCol, f.p0[0] + f.dx * f.len * 0.5 + f.nx * 0.06, pad, f.p0[1] + f.dz * f.len * 0.5 + f.nz * 0.06, Math.min(2.5, f.len * 0.5), 2.2, 0.08, yaw, [0.15, 0.17, 0.19]);
    addSignPanel(env, f, f.len * 0.5, Math.min(3.4, f.len * 0.55), Math.max(pad + 2.4, top - 0.8), 0.55, 4, [1, 1, 1], false);
  }
  if (s.roof === 'gable') {
    const rf = styleRoofFrame(item.pts, s, 0.4);
    if (rf) addGableRoof(env, item.pts, top + 0.02, Math.min(2.4, s.short * 0.3 + 0.8), 0.4, s.pal.roof, s.pal.wall, s.pal.trim);
    else flatRoof(item, env, item.pts, top, s.pal.roof);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
  }
}

/* ------------------------------------------------------------------ */
/* 商业 / 公共建筑                                                     */
/* ------------------------------------------------------------------ */

function mall(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = s.groundH;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
  if (env.level >= 1) {
    floorBands(item, env, item.pts, pad + groundH, top, 1);
    const f = frontFrame(item);
    // 两层通高主入口玻璃
    const w = Math.min(13, f.len * 0.55);
    const t = f.len * s.frontP;
    const yaw = Math.atan2(f.dz, f.dx);
    addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.12, pad + 0.2, f.p0[1] + f.dz * t + f.nz * 0.12, w, groundH + 2.4, 0.16, yaw, [0.15, 0.24, 0.28]);
    for (let i = 0; i <= 4; i++) {
      addBox(env.metal, env.metalCol, f.p0[0] + f.dx * (t + (i / 4 - 0.5) * w), pad + 0.2, f.p0[1] + f.dz * (t + (i / 4 - 0.5) * w), 0.12, groundH + 2.4, 0.18, yaw, s.pal.metal);
    }
    addCanopy(env, f, t, pad + groundH + 2.7, w + 2, 3.2, s.pal.trim, s.pal.metal, s.pal.accent);
    shopFront(item, env, item.pts, pad, pad + groundH, 3);
    addSignPanel(env, f, t, Math.min(9, f.len * 0.6), top - 2.2, 1.6, 8, [1, 1, 1], true);
    if (env.level >= 2 && f.len > 22) {
      addSignPanel(env, f, f.len * 0.15, Math.min(7, f.len * 0.25), pad + groundH + 0.4, 1.0, 12, [1, 1, 1], false);
      addSignPanel(env, f, f.len * 0.85, Math.min(7, f.len * 0.25), pad + groundH + 0.4, 1.0, 10, [1, 1, 1], false);
    }
    // 屋顶广告牌
    if (env.level >= 2) {
      const c = polyCentroid(item.pts);
      addBillboard(env, c[0], top + 2.5, c[1], Math.min(16, item.style.long * 0.5), 4.0, s.yaw + Math.PI / 2, 8, s.pal.metal);
    }
  } else {
    addShopBand(env, item.pts, pad, pad + groundH, [s.front], s.pal.wall);
  }
  flatRoof(item, env, item.pts, top, s.pal.roof);
  roofKit(item, env, item.pts, top, 'mall');
  if (env.level >= 1) plinth(item, env);
}

function civic(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = 4.6;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
  addWalls(env.wall, env.wallCol, item.pts, pad, pad + groundH, wallOpts(item, shade(s.pal.wall, 0.98)));
  if (env.level >= 1) {
    const f = frontFrame(item);
    const yaw = Math.atan2(f.dz, f.dx);
    // 门廊柱列
    const n = Math.max(4, Math.min(8, Math.round(f.len / 4.2)));
    const depth = 3.2;
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n) * f.len;
      const px = f.p0[0] + f.dx * t + f.nx * depth;
      const pz = f.p0[1] + f.dz * t + f.nz * depth;
      addColumn(env, px, pad, pz, pad + groundH + 2.2, 0.26, s.pal.trim, true);
    }
    addBox(env.trim, env.trimCol, polyCentroid(item.pts)[0], pad + groundH + 2.2, polyCentroid(item.pts)[1], item.style.long * 0.9, 0.5, item.style.short * 0.8, s.yaw, s.pal.trim);
    // 台阶 + 门厅
    const t = f.len * 0.5;
    addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.1, pad + 0.1, f.p0[1] + f.dz * t + f.nz * 0.1, Math.min(8, f.len * 0.4), 3.2, 0.1, yaw, [0.12, 0.18, 0.2]);
    for (let i = 0; i < 4; i++) {
      addBox(env.trim, env.trimCol, f.p0[0] + f.dx * t + f.nx * (0.15 + i * 0.4), pad - i * 0.18, f.p0[1] + f.dz * t + f.nz * (0.15 + i * 0.4), Math.min(10, f.len * 0.5) - i * 0.4, 0.18, 0.45, yaw, s.pal.trim);
    }
    // 国旗
    addCylinder(env.metal, env.metalCol, f.p0[0] + f.dx * (f.len * 0.5) + f.nx * 4.5, pad, f.p0[1] + f.dz * (f.len * 0.5) + f.nz * 4.5, 0.06, 0.06, pad + 12, 6, s.pal.metal);
    addBox(env.sign, env.signCol, f.p0[0] + f.dx * (f.len * 0.5) + f.nx * 4.5, pad + 9, f.p0[1] + f.dz * (f.len * 0.5) + f.nz * 4.5, 1.5, 1.0, 0.04, 0, [0.85, 0.12, 0.1]);
    entrance(item, env, pad, true);
  }
  flatRoof(item, env, item.pts, top, s.pal.roof);
  roofKit(item, env, item.pts, top, 'office');
  // 中央升起的小体块
  if (env.level >= 1) {
    const c = polyCentroid(item.pts);
    addBox(env.wall, env.wallCol, c[0], top, c[1], Math.min(18, item.style.long * 0.42), 3.2, Math.min(12, item.style.short * 0.4), s.yaw, s.pal.wall);
    addBox(env.trim, env.trimCol, c[0], top + 3.2, c[1], Math.min(19, item.style.long * 0.44), 0.3, Math.min(13, item.style.short * 0.42), s.yaw, s.pal.trim);
  }
  if (env.level >= 1) plinth(item, env);
}

function school(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = 4.0;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
  // 学校没有商铺带：底层用连续墙窗 + 入口门厅，避免整条街看起来像骑楼商铺。
  addWalls(env.wall, env.wallCol, item.pts, pad, pad + groundH, wallOpts(item, shade(s.pal.wall, 0.98)));
  if (env.level >= 1) {
    const f = frontFrame(item);
    const t = f.len * s.frontP;
    const yaw = Math.atan2(f.dz, f.dx);
    // 连廊柱 + 入口门头
    const n = Math.max(3, Math.min(8, Math.round(f.len / 8)));
    for (let i = 0; i < n; i++) {
      const tt = ((i + 0.5) / n) * f.len;
      addColumn(env, f.p0[0] + f.dx * tt + f.nx * 1.7, pad, f.p0[1] + f.dz * tt + f.nz * 1.7, pad + groundH, 0.2, s.pal.trim, false);
    }
    addBox(env.trim, env.trimCol, f.p0[0] + f.dx * t + f.nx * 1.0, pad + groundH - 0.15, f.p0[1] + f.dz * t + f.nz * 1.0, Math.min(12, f.len * 0.5), 0.35, 3.0, yaw, s.pal.trim);
    addSignPanel(env, f, t, Math.min(7, f.len * 0.4), pad + groundH + 0.5, 1.1, 7, [1, 1, 1], true);
    entrance(item, env, pad, true);
    floorBands(item, env, item.pts, pad + groundH, top, 1);
    // 楼梯间
    const n2 = Math.max(2, Math.round(item.style.long / 22));
    for (let i = 0; i < n2; i++) {
      const tt = ((i + 0.5) / n2) * f.len;
      addBox(env.wall, env.wallCol, f.p0[0] + f.dx * tt - f.nx * 1.2, pad, f.p0[1] + f.dz * tt - f.nz * 1.2, 2.6, top - pad + 0.8, 2.4, yaw, shade(s.pal.wall, 0.97));
    }
    addCylinder(env.metal, env.metalCol, f.p0[0] + f.dx * t + f.nx * 8, pad, f.p0[1] + f.dz * t + f.nz * 8, 0.06, 0.06, pad + 13, 6, s.pal.metal);
    addBox(env.sign, env.signCol, f.p0[0] + f.dx * t + f.nx * 8, pad + 10, f.p0[1] + f.dz * t + f.nz * 8, 1.6, 1.1, 0.04, 0, [0.82, 0.12, 0.1]);
  }
  flatRoof(item, env, item.pts, top, s.pal.roof);
  roofKit(item, env, item.pts, top, 'res');
  if (env.level >= 1) plinth(item, env);
}

function hospital(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = 4.4;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
  // 医院底层是门诊大厅/急诊入口，不是沿街商铺。
  addWalls(env.wall, env.wallCol, item.pts, pad, pad + groundH, wallOpts(item, shade(s.pal.wall, 0.98)));
  if (env.level >= 1) {
    const f = frontFrame(item);
    const t = f.len * s.frontP;
    const yaw = Math.atan2(f.dz, f.dx);
    // 入口雨棚 + 急救车道
    addCanopy(env, f, t, pad + groundH - 0.2, Math.min(12, f.len * 0.5), 4.2, s.pal.trim, s.pal.metal, s.pal.accent);
    entrance(item, env, pad, true);
    // 红十字
    const y = Math.min(top - 2, pad + groundH + 6);
    addBox(env.sign, env.signCol, f.p0[0] + f.dx * t + f.nx * 0.1, y, f.p0[1] + f.dz * t + f.nz * 0.1, 1.6, 0.5, 0.12, yaw, [0.92, 0.08, 0.06]);
    addBox(env.sign, env.signCol, f.p0[0] + f.dx * t + f.nx * 0.1, y - 0.55, f.p0[1] + f.dz * t + f.nz * 0.1, 0.5, 1.6, 0.12, yaw, [0.92, 0.08, 0.06]);
    addSignPanel(env, f, t, Math.min(8, f.len * 0.5), pad + groundH + 1.2, 1.0, 6, [1, 1, 1], true);
    floorBands(item, env, item.pts, pad + groundH, top, 2);
    // 直升机坪
    if (env.level >= 2 && item.area > 1200) {
      addCylinder(env.trim, env.trimCol, polyCentroid(item.pts)[0], top + 0.05, polyCentroid(item.pts)[1], 6.2, 6.2, top + 0.18, 20, [0.55, 0.56, 0.55]);
      addBox(env.sign, env.signCol, polyCentroid(item.pts)[0], top + 0.19, polyCentroid(item.pts)[1], 3.4, 0.02, 0.7, s.yaw, [0.92, 0.92, 0.9]);
    }
  }
  flatRoof(item, env, item.pts, top, s.pal.roof);
  roofKit(item, env, item.pts, top, 'office');
  if (env.level >= 1) plinth(item, env);
}

/* ------------------------------------------------------------------ */
/* 工业 / 市场 / 庙宇 / 停车楼                                         */
/* ------------------------------------------------------------------ */

function factory(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  addWalls(env.wall, env.wallCol, item.pts, pad, top, wallOpts(item));
  const f = frontFrame(item);
  const yaw = Math.atan2(f.dz, f.dx);
  if (env.level >= 1) {
    // 卷帘门 + 装卸平台
    const n = Math.max(2, Math.round(f.len / 10));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n) * f.len;
      const w = Math.min(4.2, f.len / n - 1.2);
      addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.08, pad + 1.1, f.p0[1] + f.dz * t + f.nz * 0.08, w, 3.0, 0.1, yaw, [0.22, 0.24, 0.25]);
      addBox(env.trim, env.trimCol, f.p0[0] + f.dx * t + f.nx * 0.3, pad, f.p0[1] + f.dz * t + f.nz * 0.3, w + 0.8, 1.0, 1.8, yaw, shade(s.pal.trim, 0.9));
    }
    // 工业招牌
    addSignPanel(env, f, f.len * s.frontP, Math.min(7, f.len * 0.4), top - 1.0, 0.9, 13, [1, 1, 1], true);
    // 管道
    if (env.level >= 2) {
      const side = edgeFrame(item.pts, (s.front + 1) % item.pts.length);
      addCylinder(env.metal, env.metalCol, side.p0[0] + side.dx * 2 + side.nx * 0.3, pad, side.p0[1] + side.dz * 2 + side.nz * 0.3, 0.28, 0.28, top + 2.2, 8, shade(s.pal.metal, 0.8));
      for (let i = 1; i < 4; i++) {
        addCylinder(env.metal, env.metalCol, side.p0[0] + side.dx * (2 + i * 3) + side.nx * 0.3, pad, side.p0[1] + side.dz * (2 + i * 3) + side.nz * 0.3, 0.24, 0.24, top + 1.6, 8, shade(s.pal.metal, 0.72));
      }
    }
  }
  // 锯齿屋面 / 平屋面
  if (s.roof === 'sawtooth') {
    addSawtoothRoof(env, item.pts, top, Math.max(3, Math.round(item.style.long / 7)), Math.min(2.6, item.style.short * 0.09 + 1.2), s.pal.roof, [0.28, 0.38, 0.44], s.pal.trim);
  } else if (s.roof === 'gable') {
    addGableRoof(env, item.pts, top + 0.02, Math.min(2.6, s.short * 0.18 + 1.2), 0.45, s.pal.roof, s.pal.wall, s.pal.trim);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
  }
  // 烟囱 / 筒仓：工业区天际线
  if (env.level >= 1 && item.area > 1400) {
    const c = polyCentroid(item.pts);
    const ang = s.yaw + Math.PI * 0.5;
    const px = c[0] - Math.cos(ang) * item.style.long * 0.32;
    const pz = c[1] - Math.sin(ang) * item.style.long * 0.32;
    const h = 16 + hash2(s.seed * 5, 1.8) * 16;
    for (let i = 0; i < 4; i++) {
      const y0 = pad + (h * i) / 4;
      const y1 = pad + (h * (i + 1)) / 4;
      addCylinder(env.trim, env.trimCol, px, y0, pz, 1.15, 1.0, y1, 10, i % 2 === 0 ? [0.82, 0.8, 0.76] : [0.62, 0.25, 0.2]);
    }
    addCylinder(env.trim, env.trimCol, px, pad + h, pz, 1.05, 1.05, pad + h + 0.7, 10, [0.32, 0.3, 0.28]);
    if (env.level >= 2) {
      for (let i = 0; i < 2; i++) {
        const sx = c[0] + Math.cos(ang) * (item.style.long * 0.26 + i * 6.5);
        const sz = c[1] + Math.sin(ang) * (item.style.long * 0.26 + i * 6.5);
        addCylinder(env.metal, env.metalCol, sx, pad, sz, 2.2, 2.2, top + 5.5, 12, [0.68, 0.7, 0.71]);
        addCylinder(env.metal, env.metalCol, sx, top + 5.5, sz, 2.2, 0.2, top + 7.0, 12, [0.55, 0.57, 0.58]);
      }
    }
  }
  if (env.level >= 1) plinth(item, env);
}

function warehouse(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  addWalls(env.wall, env.wallCol, item.pts, pad, top, wallOpts(item));
  const f = frontFrame(item);
  const yaw = Math.atan2(f.dz, f.dx);
  if (env.level >= 1) {
    const n = Math.max(2, Math.round(f.len / 9));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n) * f.len;
      addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.07, pad, f.p0[1] + f.dz * t + f.nz * 0.07, Math.min(3.4, f.len / n - 1), 3.4, 0.08, yaw, [0.2, 0.22, 0.23]);
    }
    addBox(env.trim, env.trimCol, f.p0[0] + f.dx * (f.len * 0.5) + f.nx * 1.4, pad + 4.1, f.p0[1] + f.dz * (f.len * 0.5) + f.nz * 1.4, Math.min(16, f.len * 0.6), 0.2, 3.2, yaw, s.pal.trim);
    addSignPanel(env, f, f.len * s.frontP, Math.min(6, f.len * 0.35), top - 0.9, 0.8, 14, [1, 1, 1], false);
  }
  if (s.roof === 'gable') {
    addGableRoof(env, item.pts, top + 0.02, Math.min(2.4, s.short * 0.14 + 1.0), 0.4, s.pal.roof, s.pal.wall, s.pal.trim);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
    roofKit(item, env, item.pts, top, 'industrial');
  }
  if (env.level >= 1) plinth(item, env);
}

function market(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  addWalls(env.wall, env.wallCol, item.pts, pad, top, wallOpts(item));
  const f = frontFrame(item);
  const yaw = Math.atan2(f.dz, f.dx);
  if (env.level >= 1) {
    // 一排彩色雨棚 + 摊位
    const n = Math.max(3, Math.round(f.len / 4.2));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n) * f.len;
      const col: RGB = i % 3 === 0 ? [0.72, 0.18, 0.14] : i % 3 === 1 ? [0.16, 0.35, 0.55] : [0.2, 0.42, 0.26];
      addAwning(env, f, t, pad + 2.6, Math.min(3.4, f.len / n - 0.3), 1.5, col);
      addBox(env.trim, env.trimCol, f.p0[0] + f.dx * t + f.nx * 1.6, pad, f.p0[1] + f.dz * t + f.nz * 1.6, 1.8, 0.9, 0.8, yaw, [0.5, 0.42, 0.32]);
    }
    addSignPanel(env, f, f.len * 0.5, Math.min(6, f.len * 0.35), top - 1.0, 0.8, 11, [1, 1, 1], true);
  }
  if (s.roof === 'gable') {
    addGableRoof(env, item.pts, top + 0.02, Math.min(2.8, s.short * 0.24 + 1.0), 0.6, s.pal.roof, s.pal.wall, s.pal.trim);
  } else {
    flatRoof(item, env, item.pts, top, s.pal.roof);
  }
  if (env.level >= 1) plinth(item, env);
}

function temple(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const red: RGB = [0.55, 0.17, 0.12];
  const stone: RGB = [0.66, 0.63, 0.56];
  // 石台基
  if (env.level >= 1) {
    const outer = offsetRing(item.pts, 0.9);
    if (outer) {
      walls(env.trim, env.trimCol, outer, pad - 1.2, pad + 0.35, { u: 3, v: 3, v0: pad, color: stone });
      addTop(env.trim, env.trimCol, outer, pad + 0.35, shade(stone, 1.05), 3);
    }
  }
  addWalls(env.wall, env.wallCol, item.pts, pad + 0.35, top, wallOpts(item, red));
  const f = frontFrame(item);
  const yaw = Math.atan2(f.dz, f.dx);
  if (env.level >= 1) {
    // 前廊红柱
    const n = Math.max(3, Math.round(f.len / 3.6));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n) * f.len;
      addColumn(env, f.p0[0] + f.dx * t + f.nx * 1.5, pad + 0.35, f.p0[1] + f.dz * t + f.nz * 1.5, top - 0.2, 0.22, red, true);
    }
    // 匾额
    addSignPanel(env, f, f.len * 0.5, Math.min(4.6, f.len * 0.5), top - 2.4, 1.1, 0, [1, 1, 1], true);
    // 香炉
    addBox(env.trim, env.trimCol, f.p0[0] + f.dx * (f.len * 0.5) + f.nx * 4.4, pad + 0.35, f.p0[1] + f.dz * (f.len * 0.5) + f.nz * 4.4, 1.4, 0.9, 1.4, yaw, stone);
  }
  // 重檐：下檐 + 上檐
  addHipRoof(env, item.pts, top + 0.1, Math.min(3.2, s.short * 0.32 + 1.2), 0.9, [0.24, 0.24, 0.23], shade(stone, 0.9), [0.18, 0.18, 0.18]);
  if (env.level >= 1 && s.short > 8 && s.long > 10) {
    const inner = offsetRing(item.pts, -Math.min(2.2, s.short * 0.18)) ?? null;
    if (inner) {
      addWalls(env.wall, env.wallCol, inner, top + 0.2, top + 2.6, wallOpts(item, red));
      addHipRoof(env, inner, top + 2.6, Math.min(2.4, s.short * 0.2 + 0.9), 0.7, [0.22, 0.22, 0.21], shade(stone, 0.9), [0.17, 0.17, 0.17]);
    }
  }
  if (env.level >= 2) {
    // 檐角灯笼
    for (let i = 0; i < Math.min(4, item.pts.length); i++) {
      const p = item.pts[i];
      addCylinder(env.sign, env.signCol, p[0], top - 0.9, p[1], 0.22, 0.18, top - 0.45, 8, [0.95, 0.32, 0.18]);
    }
  }
}

function parking(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const floors = Math.max(2, Math.min(6, s.floors));
  const floorH = (top - pad) / floors;
  // 柱网
  const f = frontFrame(item);
  const yaw = Math.atan2(f.dz, f.dx);
  for (let fl = 0; fl <= floors; fl++) {
    const y = pad + fl * floorH;
    // 每层楼板
    addTop(env.trim, env.trimCol, item.pts, y, shade(s.pal.trim, 0.92), 3);
    if (fl < floors) {
      const n = Math.max(3, Math.round(item.style.long / 6));
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n) * f.len;
        for (const side of [-0.32, 0.32]) {
          const px = f.p0[0] + f.dx * t + f.nx * item.style.short * 0.3 * side;
          const pz = f.p0[1] + f.dz * t + f.nz * item.style.short * 0.3 * side;
          addBox(env.trim, env.trimCol, px, y, pz, 0.4, floorH, 0.4, yaw, shade(s.pal.trim, 1.02));
        }
      }
    }
    // 层间护栏（开口式停车楼）
    if (fl < floors) {
      addBox(env.metal, env.metalCol, f.p0[0] + f.dx * f.len * 0.5 + f.nx * 0.05, y + 0.1, f.p0[1] + f.dz * f.len * 0.5 + f.nz * 0.05, f.len, 0.9, 0.05, yaw, shade(s.pal.metal, 0.8));
    }
  }
  // 坡道
  if (env.level >= 1) {
    const c = polyCentroid(item.pts);
    addBox(env.trim, env.trimCol, c[0], pad, c[1], Math.min(9, item.style.long * 0.3), 0.25, 3.4, s.yaw, shade(s.pal.trim, 0.9));
  }
  addParapet(env.trim, env.trimCol, item.pts, top, 1.0, 0.22, s.pal.trim);
  if (env.level >= 1) {
    addSignPanel(env, f, f.len * 0.5, Math.min(5, f.len * 0.4), pad + floorH * 0.5, 0.7, 12, [1, 1, 1], false);
  }
}

/* ------------------------------------------------------------------ */

/**
 * 单个体块的原始生成器。
 *
 * 组合语法只负责把 OSM 轮廓拆成若干体块，墙/窗/阳台/屋顶仍然由这里生成。
 * 不在这里调用 `buildBuilding`，否则双塔/L 形会递归拆分自己。
 */
function buildRaw(item: BuildingItem, env: BuildEnv): boolean {
  switch (item.style.arch) {
    case 'tower-office':
    case 'tower-residential':
    case 'tower-hotel':
      tower(item, env);
      break;
    case 'slab-residential':
      slab(item, env);
      break;
    case 'apartment':
      apartment(item, env);
      break;
    case 'office-low':
      officeLow(item, env);
      break;
    case 'shophouse':
      shophouse(item, env);
      break;
    case 'townhouse':
      townhouse(item, env);
      break;
    case 'urban-village':
      urbanVillage(item, env);
      break;
    case 'village':
      village(item, env);
      break;
    case 'villa':
      villa(item, env);
      break;
    case 'shed':
      shed(item, env);
      break;
    case 'mall':
      mall(item, env);
      break;
    case 'market':
      market(item, env);
      break;
    case 'civic':
      civic(item, env);
      break;
    case 'school':
      school(item, env);
      break;
    case 'hospital':
      hospital(item, env);
      break;
    case 'factory':
      factory(item, env);
      break;
    case 'warehouse':
      warehouse(item, env);
      break;
    case 'temple':
      temple(item, env);
      break;
    case 'parking':
      parking(item, env);
      break;
    default:
      return false;
  }
  return true;
}

/** 双塔之间的玻璃连廊：两根横梁 + 玻璃体 + 三根竖梃。 */
function twinBridge(env: BuildEnv, bridge: NonNullable<ReturnType<typeof planMassing>>['bridge']) {
  if (!bridge || env.level < 1) return;
  const { cx, cz, y, yaw, span, depth } = bridge;
  addBox(env.glass, env.glassCol, cx, y - 1.05, cz, span, 2.1, depth, yaw, [0.18, 0.27, 0.3]);
  addBox(env.trim, env.trimCol, cx, y - 1.14, cz, span + 0.18, 0.18, depth + 0.2, yaw, [0.66, 0.66, 0.62]);
  addBox(env.trim, env.trimCol, cx, y + 1.05, cz, span + 0.18, 0.18, depth + 0.2, yaw, [0.72, 0.71, 0.66]);
  const dx = Math.cos(yaw);
  const dz = Math.sin(yaw);
  for (let i = 0; i <= 2; i++) {
    const t = (i / 2 - 0.5) * span;
    addBox(env.trim, env.trimCol, cx + dx * t, y - 1.0, cz + dz * t, 0.08, 2.0, depth + 0.06, yaw, shade([0.55, 0.56, 0.54], 1));
  }
}

/**
 * 组合体量：先用 `planMassing` 拆成 2–5 个矩形体块，再交给 `buildRaw`。
 * 返回 false 表示这栋楼没有可用拆分，由调用方按单一体量生成。
 */
function composeMassing(item: BuildingItem, env: BuildEnv): boolean {
  const plan = planMassing(item);
  if (!plan) return false;
  for (const part of plan.parts) {
    if (!buildRaw(part, env)) return false;
  }
  if (plan.seams) {
    for (const s of plan.seams) {
      if (s.y1 - s.y0 < 1) continue;
      addBox(env.metal, env.metalCol, s.x, s.y0, s.z, 0.14, s.y1 - s.y0, 0.14, s.yaw, [0.35, 0.37, 0.36]);
    }
  }
  twinBridge(env, plan.bridge);
  return true;
}

export function buildBuilding(item: BuildingItem, env: BuildEnv) {
  if (composeMassing(item, env)) return;
  buildRaw(item, env);
}

function officeLow(item: BuildingItem, env: BuildEnv) {
  const s = item.style;
  const pad = item.pad;
  const top = item.top;
  const groundH = s.groundH;
  addWalls(env.wall, env.wallCol, item.pts, pad + groundH, top, wallOpts(item));
  if (env.level >= 1) {
    const f = frontFrame(item);
    const t = f.len * s.frontP;
    const yaw = Math.atan2(f.dz, f.dx);
    const w = Math.min(f.len * 0.5, 6.5);
    addBox(env.glass, env.glassCol, f.p0[0] + f.dx * t + f.nx * 0.08, pad + 0.1, f.p0[1] + f.dz * t + f.nz * 0.08, w, groundH - 0.4, 0.1, yaw, [0.16, 0.24, 0.28]);
    for (let i = 0; i <= 2; i++) {
      addBox(env.trim, env.trimCol, f.p0[0] + f.dx * (t + (i / 2 - 0.5) * w), pad, f.p0[1] + f.dz * (t + (i / 2 - 0.5) * w), 0.16, groundH - 0.4, 0.18, yaw, s.pal.metal);
    }
    addCanopy(env, f, t, pad + groundH - 0.3, w + 1.2, 2.2, s.pal.trim, s.pal.metal, s.pal.accent);
    entrance(item, env, pad, false);
    shopFront(item, env, item.pts, pad, pad + groundH, 2);
    floorBands(item, env, item.pts, pad + groundH, top, 2);
    addSignPanel(env, f, t, Math.min(6, f.len * 0.4), top - 1.4, 0.9, 15, [1, 1, 1], true);
    if (s.floors > 3) towerTrim(item, env, item.pts, pad + groundH, top);
  } else {
    addShopBand(env, item.pts, pad, pad + groundH, [s.front], s.pal.wall);
  }
  flatRoof(item, env, item.pts, top, s.pal.roof);
  roofKit(item, env, item.pts, top, 'office');
  if (env.level >= 1) plinth(item, env);
}
