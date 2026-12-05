import type { Geo } from '../../geo';
import type { WorldFile } from '../../types';
import { hash2, clamp } from '../../../core/math';
import { pointInPoly } from '../../road/roadGeometry';
import {
  closestEdge,
  orientedSize,
  polyArea,
  polyCentroid,
  roofFrame,
} from './kit';
import type { Archetype, BuildingStyle, FacadeKind, MassingKind, Palette, RGB, RoofKind, WallKind } from './types';

/**
 * 建筑分类。
 *
 * 输入只有 OSM 轮廓 + 高度 + 粗分类（k），所以在 `prepare()` 阶段先把两样东西
 * 建成栅格：① 750m 邻域内的楼数/平均高度（判断村镇、城区、CBD）；
 * ② 60m 内最近的城市道路（判断临街面、骑楼、厂房区）。
 * 之后每栋楼只查表，不再做全图两两比较。
 */

interface Seg {
  x: number;
  z: number;
  w: number;
  c: string;
  n: string;
  /** 这条采样点是否属于可以临街开店的道路。 */
  f: boolean;
}

interface DenCell {
  n: number;
  h: number;
  ind: number;
}

export interface SiteInfo {
  density: number;
  avgH: number;
  industrial: number;
  district: string;
  streetDist: number;
  streetW: number;
  streetClass: string;
  streetName: string;
  streetX: number;
  streetZ: number;
  front: number;
  frontP: number;
}

const FRONTAGE = /^(primary|secondary|tertiary|residential|unclassified|living_street|service)$/;

export class SiteContext {
  private den = new Map<string, DenCell>();
  private roads = new Map<string, Seg[]>();
  private dcell = 250;
  private rcell = 60;
  private districts;

  constructor(geo: Geo) {
    const world = geo.world as WorldFile;
    this.districts = world.districts ?? [];
    for (const b of world.buildings) {
      const c = centroidOf(b.p);
      const key = this.dkey(c[0], c[1]);
      let cell = this.den.get(key);
      if (!cell) {
        cell = { n: 0, h: 0, ind: 0 };
        this.den.set(key, cell);
      }
      cell.n++;
      cell.h += b.h;
      if (b.k === 2) cell.ind++;
    }
    for (const r of world.roads) {
      if (r.b || r.u) continue;
      if (!/^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway)$/.test(r.c)) continue;
      if (r.w < 4 || r.x.length < 2) continue;
      const f = FRONTAGE.test(r.c);
      const p = r.x;
      const step = 24;
      for (let i = 1; i < p.length; i++) {
        const ax = p[i - 1][0];
        const az = p[i - 1][1];
        const bx = p[i][0];
        const bz = p[i][1];
        const len = Math.hypot(bx - ax, bz - az);
        const n = Math.max(1, Math.ceil(len / step));
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const key = this.rkey(x, z);
          let arr = this.roads.get(key);
          if (!arr) {
            arr = [];
            this.roads.set(key, arr);
          }
          arr.push({ x, z, w: r.w, c: r.c, n: r.n, f });
        }
      }
    }
  }

  private dkey(x: number, z: number) {
    return `${Math.floor(x / this.dcell)},${Math.floor(z / this.dcell)}`;
  }

  private rkey(x: number, z: number) {
    return `${Math.floor(x / this.rcell)},${Math.floor(z / this.rcell)}`;
  }

  private density(x: number, z: number) {
    const gx = Math.floor(x / this.dcell);
    const gz = Math.floor(z / this.dcell);
    let n = 0;
    let h = 0;
    let ind = 0;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const c = this.den.get(`${gx + i},${gz + j}`);
        if (!c) continue;
        n += c.n;
        h += c.h;
        ind += c.ind;
      }
    }
    return { n, avgH: n ? h / n : 8, ind: n ? ind / n : 0 };
  }

  private districtAt(x: number, z: number) {
    for (const d of this.districts) {
      for (const ring of d.rings) {
        if (pointInPoly(x, z, ring)) return d.name;
      }
    }
    return '';
  }

  info(pts: number[][]): SiteInfo {
    const c = polyCentroid(pts);
    const dens = this.density(c[0], c[1]);
    const gx = Math.floor(c[0] / this.rcell);
    const gz = Math.floor(c[1] / this.rcell);
    let best: { d: number; sx: number; sz: number; seg: Seg | null } = { d: Infinity, sx: c[0], sz: c[1], seg: null };
    let front: { d: number; sx: number; sz: number; seg: Seg | null } = { d: Infinity, sx: c[0], sz: c[1], seg: null };
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = this.roads.get(`${gx + i},${gz + j}`);
        if (!arr) continue;
        for (const s of arr) {
          const d = Math.hypot(c[0] - s.x, c[1] - s.z);
          if (d < best.d) best = { d, sx: s.x, sz: s.z, seg: s };
          if (s.f && d < front.d) front = { d, sx: s.x, sz: s.z, seg: s };
        }
      }
    }
    const pick = front.seg && front.d < 90 ? front : best;
    let frontEdge = 0;
    let frontP = 0.5;
    if (pick.seg) {
      const ce = closestEdge(pts, pick.sx, pick.sz);
      frontEdge = ce.i;
      frontP = ce.t;
    } else {
      const s = orientedSize(pts);
      let bestDot = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const q = pts[(i + 1) % pts.length];
        const dx = q[0] - pts[i][0];
        const dz = q[1] - pts[i][1];
        const l = Math.hypot(dx, dz) || 1;
        const dot = Math.abs((dx / l) * Math.cos(s.yaw) + (dz / l) * Math.sin(s.yaw));
        if (dot > bestDot) {
          bestDot = dot;
          frontEdge = i;
        }
      }
    }
    return {
      density: dens.n,
      avgH: dens.avgH,
      industrial: dens.ind,
      district: this.districtAt(c[0], c[1]),
      streetDist: best.d,
      streetW: pick.seg?.w ?? 0,
      streetClass: pick.seg?.c ?? '',
      streetName: pick.seg?.n ?? '',
      streetX: pick.sx,
      streetZ: pick.sz,
      front: frontEdge,
      frontP,
    };
  }

  /** 释放栅格（分类完成后调用）。 */
  clear() {
    this.den.clear();
    this.roads.clear();
  }
}

function centroidOf(pts: number[][]) {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    z += p[1];
  }
  return [x / pts.length, z / pts.length] as const;
}

/* ------------------------------------------------------------------ */
/* 配色                                                                */
/* ------------------------------------------------------------------ */

const WALL_TINTS: Record<WallKind, RGB[]> = {
  office: [
    [0.88, 0.92, 0.95],
    [0.8, 0.87, 0.92],
    [0.94, 0.93, 0.89],
    [0.76, 0.83, 0.88],
    [0.62, 0.71, 0.76],
    [0.9, 0.88, 0.8],
  ],
  res: [
    [0.99, 0.96, 0.89],
    [0.94, 0.9, 0.83],
    [0.96, 0.88, 0.8],
    [0.88, 0.91, 0.92],
    [0.86, 0.84, 0.8],
    [0.92, 0.85, 0.86],
    [0.83, 0.65, 0.54],
    [0.7, 0.75, 0.73],
    [0.79, 0.84, 0.8],
  ],
  old: [
    // 端州骑楼的灰白抹灰、青砖、旧米色，少量褪色木窗。
    [0.88, 0.88, 0.84],
    [0.78, 0.8, 0.78],
    [0.9, 0.87, 0.79],
    [0.72, 0.74, 0.72],
    [0.84, 0.79, 0.68],
    [0.66, 0.68, 0.67],
    [0.74, 0.6, 0.5],
  ],
  tile: [
    // 鼎湖自建房的奶黄、浅粉、米白小瓷砖；也保留少量灰蓝和旧灰。
    [0.97, 0.9, 0.82],
    [0.95, 0.82, 0.76],
    [0.93, 0.78, 0.7],
    [0.9, 0.86, 0.78],
    [0.86, 0.9, 0.88],
    [0.82, 0.85, 0.84],
    [0.94, 0.88, 0.72],
  ],
  industrial: [
    [0.83, 0.88, 0.9],
    [0.91, 0.9, 0.86],
    [0.77, 0.82, 0.84],
    [0.87, 0.8, 0.73],
    [0.7, 0.76, 0.8],
    [0.78, 0.64, 0.5],
  ],
};

const ACCENTS: RGB[] = [
  [0.72, 0.19, 0.16],
  [0.15, 0.32, 0.55],
  [0.18, 0.45, 0.28],
  [0.78, 0.5, 0.14],
  [0.36, 0.28, 0.48],
];

const ROOFS: RGB[] = [
  [0.23, 0.23, 0.22],
  [0.3, 0.28, 0.25],
  [0.2, 0.22, 0.23],
  [0.34, 0.3, 0.26],
];

/** 肇庆厂房/仓库常见的蓝彩钢、银灰彩钢、锈红瓦。 */
const INDUSTRIAL_ROOFS: RGB[] = [
  [0.2, 0.38, 0.55],
  [0.62, 0.68, 0.7],
  [0.72, 0.73, 0.7],
  [0.46, 0.26, 0.2],
  [0.32, 0.36, 0.38],
];

function pick<T>(arr: T[], r: number): T {
  return arr[Math.min(arr.length - 1, Math.max(0, Math.floor(r * arr.length)))];
}

/** 世界模式与展厅共用的配色；导出给建筑展厅，避免两边色板漂移。 */
export function buildingPalette(kind: WallKind, economy: number, r: number): Palette {
  const wall = pick(WALL_TINTS[kind], hash2(r * 17, 3.1)) as RGB;
  const lift = 0.9 + economy * 0.03 + hash2(r * 7, 1.7) * 0.08;
  const roofPick = kind === 'industrial' ? pick(INDUSTRIAL_ROOFS, hash2(r * 5, 9.2)) : pick(ROOFS, hash2(r * 5, 9.2));
  const roof = roofPick as RGB;
  const accent = pick(ACCENTS, hash2(r * 11, 4.4)) as RGB;
  return {
    wall: [clamp(wall[0] * lift, 0.35, 1), clamp(wall[1] * lift, 0.35, 1), clamp(wall[2] * lift, 0.35, 1)],
    trim: economy >= 2 ? [0.88, 0.87, 0.83] : [0.82, 0.8, 0.75],
    accent,
    roof,
    glass: [0.27, 0.36, 0.42],
    sign: accent,
    metal: [0.55, 0.57, 0.58],
  };
}

/* ------------------------------------------------------------------ */
/* 分类                                                                */
/* ------------------------------------------------------------------ */

function floorsFor(h: number, floorH: number) {
  return Math.max(1, Math.round(h / floorH));
}

/** 一栋楼的原型。纯函数，输入相同则结果稳定。 */
export function classifyBuilding(
  pts: number[][],
  h: number,
  k: number,
  r: number,
  info: SiteInfo,
  use = 0
): BuildingStyle {
  const area = polyArea(pts);
  const size = orientedSize(pts);
  const short = Math.min(size.long, size.short);
  const long = Math.max(size.long, size.short);
  const narrow = short < 10.5 && long > 13;
  const frontage = info.streetDist < 38 && info.streetW >= 4.5;
  const oldTown =
    /端州/.test(info.district) && size.cx > -5800 && size.cx < -3200 && size.cz > -1000 && size.cz < 650;
  const density = info.density;
  const lowRiseFabric = info.avgH < 22 && density > 70;

  let economy: 0 | 1 | 2 | 3 = 0;
  // 只看楼数会把四会、高要的密集中低层镇区误判成商圈；
  // 这里加平均层高，CBD 必须同时“密 + 高”。
  if (density > 300 && info.avgH > 26) economy = 3;
  else if (density > 120 && info.avgH > 17) economy = 2;
  else if (density > 30) economy = 1;

  const commercial = k === 1;
  // `k === 2` 是 OSM 明确的工业用地，必须保留；但不能再靠“面积大 + 矮 + 低密度”
  // 在端州老城、临街商住区里随机长出仓库。仓库只允许出现在已有工业语境里。
  const industrial =
    k === 2 || (economy <= 1 && area > 900 && h < 15 && !oldTown && info.industrial > 0.25 && hash2(size.cx, size.cz) < 0.35);
  const rare = hash2(size.cx * 0.13, size.cz * 0.17);
  // 体量随机必须和“原型随机”解耦：否则学校/医院/商场的 rare 落在固定窗口，
  // 会让它们 100% 变成 U 形或双塔，整片城区看起来像同一套图纸。
  const form = hash2(size.cx * 0.71 + 13.7, size.cz * 0.53 - 9.1);
  const urban = economy >= 2;
  const town = economy >= 1;
  const urbanCore = economy >= 3;
  const streetFront = frontage && info.streetW >= 6;
  const campus = area > 1400 && short > 20;

  let arch: Archetype = 'apartment';
  let wall: WallKind = 'res';
  let roof: RoofKind = 'flat';
  let massing: MassingKind = 'single';
  let facade: FacadeKind = 'mixed';
  let floorH = 3.1;
  let arcade = false;
  let podium = 0;
  let towerInset = 0;
  let landmark = false;

  const makeTemple = oldTown && h <= 13 && area > 90 && area < 900 && rare > 0.982 && !use;
  // 公共建筑不再用 rare 随机“猜”：学校/医院/政务/市场/停车楼必须来自 OSM 的
  // building/amenity 标签，否则就会出现“商业街里长出一所 U 形学校”这种假位置。
  const taggedSchool = use === 1;
  const taggedHospital = use === 2;
  const taggedCivic = use === 3;
  const taggedMarket = use === 4;
  const taggedParking = use === 5;

  if (taggedSchool) {
    arch = 'school';
    wall = 'res';
    roof = 'flat';
    floorH = 3.6;
  } else if (taggedHospital) {
    arch = 'hospital';
    wall = 'res';
    roof = 'flat';
    floorH = 3.6;
  } else if (taggedCivic) {
    arch = 'civic';
    wall = 'res';
    roof = 'flat';
    floorH = 4.0;
  } else if (taggedMarket) {
    arch = 'market';
    wall = 'old';
    roof = 'gable';
    floorH = 4.2;
  } else if (taggedParking) {
    arch = 'parking';
    wall = 'res';
    roof = 'open';
    floorH = 3.0;
  } else if (makeTemple) {
    arch = 'temple';
    wall = 'old';
    roof = 'hip';
    floorH = 3.8;
  } else if (industrial) {
    wall = 'industrial';
    floorH = 6.2;
    if (area > 2600 && h > 8) {
      arch = 'factory';
      roof = 'sawtooth';
    } else if (area > 900) {
      arch = 'warehouse';
      roof = h < 8 ? 'gable' : 'flat';
    } else {
      arch = 'shed';
      roof = 'gable';
    }
  } else if (area < 30) {
    arch = 'shed';
    wall = 'old';
    roof = 'gable';
    floorH = 2.8;
  } else if (area > 2400 && h > 8 && !oldTown && (commercial || economy >= 2 || rare < 0.18)) {
    arch = 'mall';
    wall = 'office';
    roof = 'flat';
    floorH = 4.4;
  } else if (h >= 42) {
    landmark = h >= 65;
    floorH = 3.9;
    // 中国城市的天际线不是“全玻璃办公”：住宅塔楼、公寓塔楼占多数，
    // 办公塔楼集中在商圈/CBD 主街。
    if (commercial || (economy === 3 && rare > 0.38)) {
      arch = 'tower-office';
      wall = 'office';
    } else if (economy >= 2 && rare > 0.9) {
      arch = 'tower-hotel';
      wall = 'office';
    } else {
      arch = 'tower-residential';
      wall = 'res';
    }
    podium = h > 30 ? Math.min(4, Math.max(2, Math.round(h * 0.08))) : 0;
    towerInset = 2.2 + hash2(size.cx, 3.3) * 2.6;
  } else if (h >= 30) {
    floorH = 3.1;
    if (commercial) {
      arch = 'office-low';
      wall = 'office';
    } else if (long > short * 2.4 && area > 600) {
      arch = 'slab-residential';
      wall = 'res';
    } else if (area > 380) {
      arch = 'tower-residential';
      wall = 'res';
      podium = area > 900 ? 2 : 0;
      towerInset = 1.6;
    } else {
      arch = 'apartment';
      wall = 'res';
    }
  } else if (h >= 21) {
    floorH = commercial ? 3.7 : 3.0;
    if (oldTown) {
      if (frontage && area < 900 && long < 42 && h < 19) {
        arch = 'shophouse';
        wall = 'old';
        arcade = true;
      } else {
        arch = 'apartment';
        wall = 'old';
        roof = rare > 0.72 ? 'terrace' : 'flat';
      }
    } else if (commercial) {
      if (area < 700) {
        arch = 'townhouse';
        wall = 'tile';
        roof = 'flat';
      } else {
        arch = 'office-low';
        wall = 'office';
      }
    } else if (long > short * 2.4 && area > 650) {
      arch = 'slab-residential';
      wall = 'res';
    } else if (frontage && area < 620 && economy <= 2) {
      arch = 'townhouse';
      wall = 'tile';
      roof = 'flat';
    } else {
      arch = 'apartment';
      wall = economy <= 1 ? 'tile' : 'res';
    }
    podium = area > 700 && h > 28 ? 2 : 0;
    towerInset = 1.4;
  } else if (h >= 13.5) {
    floorH = 3.0;
    if (oldTown && frontage && area < 900 && long < 42) {
      arch = 'shophouse';
      wall = 'old';
      arcade = true;
    } else if (commercial && area < 1100) {
      arch = 'townhouse';
      wall = 'tile';
    } else if (frontage && (narrow || area < 320) && economy <= 2) {
      arch = 'townhouse';
      wall = 'tile';
      arcade = oldTown && frontage;
    } else if (lowRiseFabric && narrow && area < 260 && rare > 0.25) {
      // 城中村/老镇：窄面宽、见缝插针的自建房。
      arch = 'urban-village';
      wall = 'tile';
      roof = 'flat';
    } else if (frontage && area < 520 && economy >= 2) {
      arch = 'apartment';
      wall = 'res';
    } else {
      arch = 'apartment';
      wall = economy <= 1 ? 'tile' : 'res';
    }
    if (frontage && economy <= 2 && (oldTown || narrow) && area < 620) arcade = true;
  } else if (h >= 9) {
    floorH = 3.0;
    if (oldTown && frontage && area < 900 && long < 42) {
      arch = 'shophouse';
      wall = 'old';
      arcade = true;
    } else if (frontage && (narrow || area < 300)) {
      arch = 'townhouse';
      wall = 'tile';
      arcade = oldTown && area < 420;
    } else if (lowRiseFabric && narrow && area < 220 && rare > 0.3) {
      arch = 'urban-village';
      wall = 'tile';
      roof = 'flat';
    } else if (economy <= 1 && area < 420) {
      arch = 'village';
      wall = rare > 0.55 ? 'tile' : 'old';
      roof = rare > 0.55 ? 'terrace' : 'flat';
    } else if (area > 900 && rare < 0.3) {
      arch = 'slab-residential';
      wall = 'res';
    } else {
      arch = 'apartment';
      wall = economy <= 1 ? 'tile' : 'res';
    }
  } else {
    floorH = 2.9;
    if (frontage && area < 240) {
      arch = 'townhouse';
      wall = 'tile';
    } else if (economy <= 1 && area < 520) {
      arch = 'village';
      wall = rare > 0.5 ? 'tile' : 'old';
      roof = rare > 0.35 ? 'gable' : 'flat';
    } else if (area < 160) {
      arch = 'villa';
      wall = 'res';
      roof = rare > 0.4 ? 'gable' : 'flat';
    } else {
      arch = 'shed';
      wall = 'industrial';
      roof = 'gable';
    }
  }

  // 端州老城里超过 55m 的长条地块，不可能是单栋骑楼或一堵 160m 长的住宅墙：
  // 归为老式板楼，后面用 row 体量拆成 3–5 个门牌号。
  if (oldTown && long > 55 && short < 22 && h < 30 && arch !== 'school' && arch !== 'hospital' && arch !== 'civic' && arch !== 'market') {
    arch = 'slab-residential';
    wall = 'old';
    roof = 'flat';
  }

  // 体量语法：同一种用途只换“怎么拆体块”，不换墙/窗/屋顶零件。
  // `form` 是独立随机流，避免“学校必 U 形 / 医院必双塔”这种和用途耦合的假分布。
  // 每一条都带现实前提：高层组合只在城区/临街/够高的楼出现，村镇低层不硬塞塔楼。
  if (arch === 'tower-office' && area > 850 && long > 32 && town && h >= 45 && !oldTown && (commercial || streetFront || density > 150)) {
    if (form > 0.97 && urbanCore) massing = 'stepped';
    else if (form > 0.9) massing = 'twin';
    else if (form > 0.74) massing = 'podium';
    else if (form > 0.58) massing = 'setback';
  } else if (arch === 'tower-hotel' && area > 900 && long > 32 && town && commercial && h >= 50 && !oldTown) {
    if (form > 0.94 && urbanCore) massing = 'stepped';
    else if (form > 0.82) massing = 'twin';
    else if (form > 0.62) massing = 'podium';
  } else if (arch === 'tower-residential' && area > 700 && long > 28 && town && h >= 42 && !oldTown) {
    if (form > 0.96 && urbanCore) massing = 'stepped';
    else if (form > 0.86 && (urban || density > 120 || streetFront)) massing = 'twin';
    else if (form > 0.7 && (urban || streetFront || density > 180)) massing = 'podium';
    else if (form > 0.56) massing = 'setback';
  } else if (arch === 'hospital' && area > 1200 && long > 34 && h >= 30 && form > 0.8) {
    massing = 'twin';
  } else if (arch === 'school' && campus && area > 1800 && long > 56 && short > 26 && !oldTown && form > 0.78) {
    massing = 'u-shape';
  } else if (arch === 'civic' && campus && area > 1500 && long > 40 && short > 24 && form > 0.76) {
    massing = 'u-shape';
  } else if (arch === 'apartment' && area > 520 && long > 26 && short > 16 && town && !oldTown) {
    if (form > 0.86) massing = 'l-shape';
    else if (form > 0.72 && urban && h >= 30 && streetFront) massing = 'podium';
    else if (form > 0.62 && urban && h >= 26) massing = 'setback';
  } else if (arch === 'slab-residential' && area > 900 && long > 40 && short > 12 && town && form > 0.7) {
    massing = 'l-shape';
  } else if (arch === 'office-low' && area > 750 && long > 30 && short > 16 && town) {
    if (form > 0.82 && (commercial || frontage)) massing = 'l-shape';
    else if (form > 0.7 && h >= 24) massing = 'setback';
  } else if (arch === 'school' && area > 1200 && long > 44 && !oldTown && form > 0.7) {
    massing = 'l-shape';
  } else if (arch === 'mall' && area > 2500 && long > 52 && town && info.industrial < 0.25 && form > 0.72) {
    massing = 'l-shape';
  } else if (
    arch === 'slab-residential' &&
    long > 52 &&
    short < 32 &&
    h <= 26 &&
    (frontage || oldTown) &&
    form > 0.62
  ) {
    // 老城沿街的长板楼不是一堵 100 米长的墙，而是 3–5 个门牌号并联。
    massing = 'row';
  } else if (
    (arch === 'townhouse' || arch === 'urban-village' || arch === 'village' || arch === 'shophouse') &&
    long > 21 &&
    short < 16 &&
    h <= 24 &&
    (frontage || oldTown) &&
    form > 0.68
  ) {
    massing = 'row';
  }

  // 立面语法：同一体量上窗/凸窗/阳台/防盗网的组合方式。
  const fRoll = hash2(size.cx * 0.37, size.cz * 0.41);
  if (arch === 'tower-office' || arch === 'office-low') facade = 'ribbon';
  else if (arch === 'tower-residential') facade = fRoll > 0.72 ? 'bay' : fRoll > 0.44 ? 'balcony' : 'grille';
  else if (arch === 'slab-residential') facade = fRoll > 0.62 ? 'balcony' : fRoll > 0.3 ? 'mixed' : 'grille';
  else if (arch === 'apartment') facade = fRoll > 0.7 ? 'bay' : fRoll > 0.48 ? 'balcony' : fRoll > 0.24 ? 'mixed' : 'grille';
  else if (arch === 'townhouse' || arch === 'urban-village' || arch === 'village' || arch === 'shophouse') {
    facade = fRoll > 0.68 ? 'grille' : fRoll > 0.35 ? 'mixed' : 'bay';
  }

  // 塔楼/大板楼不要套坡屋顶；村镇住宅不要莫名其妙变成玻璃盒子。
  if (
    arch === 'tower-office' ||
    arch === 'tower-residential' ||
    arch === 'tower-hotel' ||
    arch === 'mall' ||
    arch === 'hospital' ||
    arch === 'slab-residential' ||
    arch === 'townhouse' ||
    arch === 'urban-village'
  ) {
    roof = 'flat';
  }
  if (arch === 'village' || arch === 'villa') {
    if (roof === 'flat' && rare > 0.55) roof = 'terrace';
  }
  if (arch === 'factory' && h < 10) roof = 'flat';

  const floors = floorsFor(h, floorH);
  if (arch === 'tower-office' || arch === 'tower-residential' || arch === 'tower-hotel') {
    if (floors < 8) floorH = Math.max(2.9, h / 8);
  }

  return {
    arch,
    economy,
    wall,
    roof,
    floors,
    floorH,
    groundH:
      arch === 'shophouse'
        ? 4.0
        : arch === 'townhouse'
          ? 4.2
          : arch === 'urban-village' || arch === 'village'
            ? 3.7
            : arch === 'mall'
              ? 5.4
              : arch === 'factory'
                ? 5.0
                : arch === 'warehouse'
                  ? 4.6
                  : 3.6,
    bayW: arch === 'office-low' || arch === 'tower-office' ? 3.9 : wall === 'industrial' ? 4.2 : wall === 'tile' ? 3.3 : 3.5,
    vTile: floorH * 2,
    pal: buildingPalette(wall, economy, r),
    seed: r,
    front: info.front,
    frontP: info.frontP,
    streetDist: info.streetDist,
    streetW: info.streetW,
    streetClass: info.streetClass,
    area,
    long,
    short,
    yaw: size.yaw,
    arcade,
    detail: 0.35 + hash2(r * 31, 6.6) * 0.65,
    podium: arch === 'tower-office' || arch === 'tower-hotel' || arch === 'tower-residential' ? podium : 0,
    towerInset,
    landmark,
    massing,
    facade,
  };
}

/** 把屋顶框算出来，给屋顶构件用。 */
export function styleRoofFrame(pts: number[][], style: BuildingStyle, over = 0.55) {
  const f = roofFrame(pts, over);
  // 长宽比太离谱时（一条 8m 宽、80m 长的联排），坡屋顶会变成刀片，退回平顶。
  if (style.roof === 'gable' || style.roof === 'hip') {
    if (f.short > f.long * 0.75 || f.long / Math.max(1, f.short) > 3.2) return null;
  }
  return f;
}
