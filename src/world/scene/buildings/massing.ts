/**
 * 体量语法：把一栋楼拆成 1–4 个可复用的“体块”，每个体块仍然交给原有原型生成器。
 *
 * 这里不新增任何墙、窗、屋顶的几何函数。所有体块共用 `archetypes.ts` 的
 * 墙/阳台/女儿墙/屋顶零件，因此：
 *   - 零件数量不变；
 *   - 通过“主楼 + 翼楼 + 塔楼 + 连廊”的组合，覆盖行列式住宅、L 形教学楼、
 *     双塔公寓、临街联排等现实形态；
 *   - LOD 仍然由传进来的 `env.level` 控制，组合本身不额外增加远景面数。
 *
 * 坐标系：`roofFrame` 的局部 x 是长轴、局部 z 是短轴，+z 是默认临街面。
 */

import { clamp, hash2 } from '../../../core/math';
import { buildingPalette } from './style';
import { orientedSize, polyArea, roofFrame } from './kit';
import type { BuildingItem, BuildingStyle, FacadeKind, MassingKind } from './types';

export interface MassingBridge {
  cx: number;
  cz: number;
  y: number;
  yaw: number;
  span: number;
  depth: number;
}

export interface MassingPlan {
  kind: MassingKind;
  parts: BuildingItem[];
  bridge?: MassingBridge;
  seams?: { x: number; z: number; y0: number; y1: number; yaw: number }[];
}

interface RectFrame {
  cx: number;
  cz: number;
  yaw: number;
  long: number;
  short: number;
}

const SUPPORT_TWIN = new Set<BuildingStyle['arch']>([
  'tower-office',
  'tower-hotel',
  'tower-residential',
  'apartment',
  'hospital',
]);

const SUPPORT_L = new Set<BuildingStyle['arch']>([
  'apartment',
  'office-low',
  'slab-residential',
  'school',
  'hospital',
  'mall',
]);

const SUPPORT_ROW = new Set<BuildingStyle['arch']>([
  'shophouse',
  'townhouse',
  'urban-village',
  'village',
  'slab-residential',
]);

const SUPPORT_U = new Set<BuildingStyle['arch']>(['school', 'civic', 'hospital']);

const SUPPORT_PODIUM = new Set<BuildingStyle['arch']>([
  'tower-office',
  'tower-hotel',
  'tower-residential',
  'apartment',
  'office-low',
  'hospital',
]);

/** 在局部坐标系里取一个矩形，返回逆时针 4 点，默认 +z 为临街面。 */
function rect(frame: RectFrame, w: number, d: number, ox = 0, oz = 0): number[][] {
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  const corners: [number, number][] = [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ];
  return corners.map(([lx, lz]) => {
    const x = lx + ox;
    const z = lz + oz;
    return [frame.cx + x * c - z * s, frame.cz + x * s + z * c];
  });
}

function clonePart(
  item: BuildingItem,
  pts: number[][],
  top: number,
  front: number,
  seedOffset: number,
  tweak?: Partial<BuildingStyle>
): BuildingItem {
  const size = orientedSize(pts);
  const area = polyArea(pts);
  let cx = 0;
  let cz = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    cx += p[0];
    cz += p[1];
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minZ = Math.min(minZ, p[1]);
    maxZ = Math.max(maxZ, p[1]);
  }
  cx /= pts.length;
  cz /= pts.length;

  const seed = item.style.seed + seedOffset;
  const style: BuildingStyle = {
    ...item.style,
    ...tweak,
    seed,
    front,
    area,
    long: size.long,
    short: size.short,
    yaw: size.yaw,
    floors: Math.max(1, Math.round((top - item.pad) / item.style.floorH)),
    pal: buildingPalette(item.style.wall, item.style.economy, seed),
    massing: 'single',
    podium: 0,
    towerInset: 0,
  };
  const h = Math.max(0.1, top - item.pad);
  return {
    ...item,
    pts,
    top,
    h,
    area,
    cx,
    cz,
    minX,
    maxX,
    minZ,
    maxZ,
    r: item.r + seedOffset,
    style,
  };
}

/**
 * 给一栋楼规划体块。返回 null 表示“不拆分，按原型的单一体量生成”。
 * `env.level` 不参与规划——远景和中景必须是同一个轮廓，否则靠近时楼会变形。
 */
export function planMassing(item: BuildingItem): MassingPlan | null {
  const s = item.style;
  const kind = s.massing ?? 'single';
  if (kind === 'single') return null;

  const f = roofFrame(item.pts, 0);
  if (f.long < 12 || f.short < 7) return null;
  const frame: RectFrame = { cx: f.cx, cz: f.cz, yaw: f.yaw, long: f.long, short: f.short };
  const floorH = s.floorH;
  const minTop = item.pad + Math.max(4, floorH * 2);
  const seed = s.seed;

  if (kind === 'podium') {
    if (!SUPPORT_PODIUM.has(s.arch)) return null;
    const podiumH = clamp(Math.round(f.short / 9) + 2, 2, 4) * floorH;
    const podiumTop = item.pad + podiumH;
    if (podiumTop > item.top - floorH * 4) return null;
    const tw = f.long * 0.64;
    const td = f.short * 0.62;
    if (tw < 9 || td < 8) return null;
    const offZ = f.short * 0.05;
    return {
      kind,
      parts: [
        clonePart(item, rect(frame, f.long, f.short, 0, 0), podiumTop, 2, 0.09),
        clonePart(item, rect(frame, tw, td, 0, offZ), item.top, 2, 0.19),
      ],
    };
  }

  if (kind === 'setback') {
    if (!SUPPORT_PODIUM.has(s.arch)) return null;
    const lowH = (item.top - item.pad) * 0.58;
    const lowTop = item.pad + lowH;
    if (lowTop < minTop || item.top - lowTop < floorH * 2.2) return null;
    const uw = f.long * 0.8;
    const ud = f.short * 0.76;
    if (uw < 9 || ud < 7) return null;
    return {
      kind,
      parts: [
        clonePart(item, rect(frame, f.long, f.short, 0, 0), lowTop, 2, 0.12),
        clonePart(item, rect(frame, uw, ud, 0, -f.short * 0.08), item.top, 2, 0.22),
      ],
    };
  }

  if (kind === 'stepped') {
    if (!SUPPORT_PODIUM.has(s.arch)) return null;
    const h = item.top - item.pad;
    if (h < floorH * 9) return null;
    const t1 = item.pad + h * 0.42;
    const t2 = item.pad + h * 0.7;
    const w1 = f.long * 0.79;
    const d1 = f.short * 0.74;
    const w2 = f.long * 0.57;
    const d2 = f.short * 0.5;
    if (w2 < 8 || d2 < 6) return null;
    return {
      kind,
      parts: [
        clonePart(item, rect(frame, f.long, f.short, 0, 0), t1, 2, 0.08),
        clonePart(item, rect(frame, w1, d1, 0, -f.short * 0.05), t2, 2, 0.17),
        clonePart(item, rect(frame, w2, d2, 0, -f.short * 0.1), item.top, 2, 0.26),
      ],
    };
  }

  if (kind === 'twin') {
    if (!SUPPORT_TWIN.has(s.arch)) return null;
    const gap = clamp(f.short * 0.55, 6, 12);
    const w = (f.long - gap) / 2 - 0.05;
    const d = f.short * 0.92;
    if (w < 7 || d < 6) return null;
    const drop = Math.max(1, Math.round(1 + hash2(seed * 7.1, 2.3) * 4)) * floorH;
    const topA = item.top;
    const topB = Math.max(minTop, item.top - drop);
    if (topA - topB < floorH * 0.8) return null;
    const leftHigh = hash2(seed * 3.7, 8.1) > 0.5;
    const parts: BuildingItem[] = [];
    const off = w / 2 + gap / 2;
    const leftTop = leftHigh ? topA : topB;
    const rightTop = leftHigh ? topB : topA;
    parts.push(clonePart(item, rect(frame, w, d, -off, 0), leftTop, 2, 0.11));
    parts.push(clonePart(item, rect(frame, w, d, off, 0), rightTop, 2, 0.23));

    // 双塔之间加一道玻璃连廊：这是中国高层住区/办公园最常见的“双塔”识别物。
    const bridgeY = item.pad + (Math.min(topA, topB) - item.pad) * 0.54;
    return {
      kind,
      parts,
      bridge: {
        cx: f.cx,
        cz: f.cz,
        y: bridgeY,
        yaw: f.yaw,
        span: gap + 0.9,
        depth: Math.min(3.2, f.short * 0.14),
      },
    };
  }

  if (kind === 'l-shape') {
    if (!SUPPORT_L.has(s.arch)) return null;
    const frontD = clamp(f.short * 0.56, 7, f.short * 0.68);
    const rearW = clamp(f.long * 0.46, 9, f.long * 0.58);
    const rearD = clamp(f.short * 0.44, 7, f.short * 0.52);
    if (frontD + rearD < f.short * 0.8 || rearW > f.long - 7) return null;
    const frontTop = item.top;
    const rearTop = Math.max(minTop, item.top - floorH * (1 + Math.round(hash2(seed * 4.4, 6.2) * 1.4)));
    const front = rect(frame, f.long, frontD, 0, f.short / 2 - frontD / 2 - 0.015);
    const rear = rect(frame, rearW, rearD, -f.long / 2 + rearW / 2 + 0.015, -f.short / 2 + rearD / 2 + 0.015);
    return {
      kind,
      parts: [
        clonePart(item, front, frontTop, 2, 0.31),
        clonePart(item, rear, rearTop, 0, 0.47),
      ],
    };
  }

  if (kind === 'u-shape') {
    if (!SUPPORT_U.has(s.arch)) return null;
    const wingW = clamp(f.long * 0.26, 7, f.long * 0.32);
    const wingD = clamp(f.short * 0.72, 10, f.short * 0.8);
    const rearD = clamp(f.short * 0.28, 6, f.short * 0.34);
    if (wingW * 2 > f.long - 8 || wingD + rearD > f.short * 1.1) return null;
    const leftX = -f.long / 2 + wingW / 2 + 0.02;
    const rightX = f.long / 2 - wingW / 2 - 0.02;
    const wingZ = -f.short / 2 + wingD / 2 + 0.02;
    const rearZ = -f.short / 2 + rearD / 2 + 0.02;
    const leftTop = item.top - floorH * (hash2(seed * 2.7, 9.4) > 0.72 ? 1 : 0);
    const rightTop = item.top - floorH * (hash2(seed * 5.1, 3.8) > 0.72 ? 1 : 0);
    return {
      kind,
      parts: [
        clonePart(item, rect(frame, wingW, wingD, leftX, wingZ), leftTop, 2, 0.17),
        clonePart(item, rect(frame, wingW, wingD, rightX, wingZ), rightTop, 2, 0.29),
        clonePart(item, rect(frame, f.long, rearD, 0, rearZ), item.top, 0, 0.41),
      ],
    };
  }

  if (kind === 'row') {
    if (!SUPPORT_ROW.has(s.arch)) return null;
    const n = clamp(Math.round(f.long / 9), 3, 5);
    const gap = 0.04;
    const w = (f.long - gap * (n - 1)) / n;
    const d = f.short * 0.96;
    if (w < 4.6 || d < 5) return null;
    const parts: BuildingItem[] = [];
    for (let i = 0; i < n; i++) {
      const ox = -f.long / 2 + w / 2 + i * (w + gap);
      const drop = (i % 2) * floorH + Math.round(hash2(seed * 8.3 + i * 3.1, 4.7) * 1.2) * floorH;
      const top = Math.max(minTop, item.top - drop);
      parts.push(clonePart(item, rect(frame, w, d, ox, 0), top, 2, 0.13 + i * 0.19));
    }
    // 分户缝/落水管：并排单元如果只有一条通长立面，看起来还是一栋楼。
    const c = Math.cos(f.yaw);
    const sn = Math.sin(f.yaw);
    const seams: NonNullable<MassingPlan['seams']> = [];
    for (let i = 0; i < n - 1; i++) {
      const lx = -f.long / 2 + (i + 1) * w + (i + 0.5) * gap;
      const lz = d / 2 - 0.08;
      seams.push({
        x: f.cx + lx * c - lz * sn,
        z: f.cz + lx * sn + lz * c,
        y0: item.pad,
        y1: Math.min(parts[i].top, parts[i + 1].top) - 0.08,
        yaw: f.yaw,
      });
    }
    return { kind, parts, seams };
  }

  return null;
}

/** 展厅/调试用：把体量规则转成中文说明。 */
export const MASSING_LABEL: Record<MassingKind, string> = {
  single: '单一体量',
  setback: '退台',
  stepped: '阶梯退台',
  podium: '裙楼+塔楼',
  twin: '双塔',
  'l-shape': 'L 形翼楼',
  'u-shape': 'U 形围合',
  row: '联排',
};

export const FACADE_LABEL: Record<FacadeKind, string> = {
  mixed: '混合立面',
  balcony: '阳台主导',
  bay: '凸窗主导',
  grille: '防盗网',
  ribbon: '横向窗/幕墙',
};
