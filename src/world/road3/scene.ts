/**
 * road2 · 场景装配：把拓扑 + site 几何 + 标线合成一组多边形。
 *
 * 输出是纯数据（世界米制 [x,z]），渲染器只负责灌进 BufferGeometry 或用 Canvas
 * 画出来。同一份几何可以给 2D 质检页、3D 场景、离线烘焙共用。
 *
 * 关键点：ribbon 与路口面共用 mouthOf() 产出的断面弦端点，顶点逐个重合，
 * 所以这里不需要任何"补缝"逻辑。
 */
import { computeTrims, siteGeom } from './build';
import { ringMetrics } from './ring';
import type { SiteGeom } from './build';
import { mouthOf, ribbonChunks } from './surface';
import type { Mouth } from './surface';
import type { Site } from './sites';
import {
  armCrosswalk,
  guideMarkings,
  segMarkings,
  stopMarkings,
  uturnArrow,
  uturnMarkings,
} from './paint';
import type { Nd, Topo } from './topo';
import type { V2 } from './geom';

export interface Scene {
  road: V2[][];
  /** 仅路口面（road 的子集，供质检分层看） */
  faces: V2[][];
  /** 环岛环道（外圈 + 内圈洞，nonzero 填充） */
  rings: V2[][];
  paint: V2[][];
  island: V2[][];
  /** 导流区：几何是底，渲染层负责斜纹 */
  gore: V2[][];
  /** 调试用：节点位置与角色 */
  nodes: { x: number; z: number; kind: string; role: string; deg: number }[];
  stats: { nodes: number; segs: number; road: number; paint: number; island: number; ms: number };
}

export type BBox = [number, number, number, number]; // minX, minZ, maxX, maxZ

export const inBox = (p: V2, b: BBox, pad = 0): boolean =>
  p[0] >= b[0] - pad && p[0] <= b[2] + pad && p[1] >= b[1] - pad && p[1] <= b[3] + pad;

export function segInBox(topo: Topo, segId: number, b: BBox, pad = 0): boolean {
  const s = topo.segs[segId];
  if (!s) return false;
  for (const p of s.pts) if (inBox(p, b, pad)) return true;
  return false;
}

export interface SceneOpts {
  paint?: boolean;
  markLen?: number;
  /** 只画这些 seg（离线导出用） */
  onlySegs?: Set<number>;
  /** 只画这些 site（单路口图版用） */
  onlySites?: Set<number>;
}

export function buildScene(topo: Topo, sites: Site[], box: BBox, opts: SceneOpts = {}): Scene {
  const t0 = performance.now();
  const withPaint = opts.paint !== false;

  const road: V2[][] = [];
  const faces: V2[][] = [];
  const rings: V2[][] = [];
  const paint: V2[][] = [];
  const island: V2[][] = [];
  const gore: V2[][] = [];
  const nodes: Scene['nodes'] = [];

  const tag = (polys: V2[][], kind: string): V2[][] => {
    for (const p of polys) (p as unknown as { kind: string }).kind = kind;
    return polys;
  };

  const inNodes: Nd[] = [];
  const inSites: Site[] = [];
  for (const site of sites) {
    if (opts.onlySites && !opts.onlySites.has(site.i)) continue;
    if (!inBox([site.cx, site.cz], box, 60)) {
      // 中心不在框内，但可能有一条腿伸进来
      let hit = false;
      for (const sl of site.legs) {
        if (inBox([sl.node.x, sl.node.z], box, 60)) {
          hit = true;
          break;
        }
      }
      if (!hit) continue;
    }
    inSites.push(site);
    for (const ni of site.nodes) {
      const nd = topo.nodes[ni];
      inNodes.push(nd);
      nodes.push({ x: nd.x, z: nd.z, kind: nd.kind, role: nd.role, deg: nd.effDeg });
    }
  }

  const geoms = new Map<number, SiteGeom>();
  const mouthOfLeg = new Map<number, Mouth>();
  const trimOfLeg = new Map<number, number>();
  const trimsBySeg = new Map<number, [number | null, number | null]>();

  const trims = computeTrims(topo, sites);
  for (const site of inSites) {
    const g = siteGeom(topo, site, trims);
    geoms.set(site.i, g);
    for (let k = 0; k < site.legs.length; k++) {
      const sl = site.legs[k];
      mouthOfLeg.set(sl.leg.i, g.legs[k].mouth);
      trimOfLeg.set(sl.leg.i, g.legs[k].trim);
      const t = trimsBySeg.get(sl.leg.seg) ?? [null, null];
      t[sl.leg.end] = g.legs[k].trim;
      trimsBySeg.set(sl.leg.seg, t);
    }
    if (g.face && g.face.length >= 3) {
      road.push(g.face);
      faces.push(g.face);
    }
    for (const is of g.islands) if (is.length >= 3) island.push(is);
    for (const gv of g.gore) if (gv.length >= 3) gore.push(gv);
  }

  // 环岛：用解析圆环铺面，环道 seg 不再单独画 ribbon
  const ringSegIds = new Set<number>();
  for (const seg of topo.segs) if (seg.ring) ringSegIds.add(seg.id);
  // 通用规则：环岛是实体，只要它的圆环与视口相交就画，不依赖哪些进口节点被选中
  const ringIds = new Set<number>();
  for (const rb of topo.rings) {
    const pad = rb.radius + Math.max(3.2, rb.ringWidth) + 10;
    if (!inBox([rb.center[0], rb.center[1]], box, pad)) continue;
    ringIds.add(rb.id);
    const m = ringMetrics(topo, rb);
    const ann = annulus(m);
    if (ann) {
      road.push(ann);
      rings.push(ann);
      // 中央岛：抬起的实体，不是黑洞
      const ri = Math.max(2, m.R - m.w / 2 - 0.25);
      const isl: V2[] = [];
      const N = Math.max(36, Math.ceil((Math.PI * 2 * ri) / 1.5));
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        isl.push([m.cx + Math.cos(a) * ri, m.cz + Math.sin(a) * ri]);
      }
      island.push(isl);
    }
  }

  // 路段
  const legAt = new Map<string, (typeof topo.legs)[number]>();
  for (const l of topo.legs) legAt.set(`${l.seg}:${l.end}`, l);
  let drawnSeg = 0;
  const focusSegs = opts.onlySites
    ? new Set<number>([...opts.onlySites].flatMap((i) => sites[i]?.legs.map((l) => l.leg.seg) ?? []))
    : null;
  for (const seg of topo.segs) {
    if (seg.ring) continue;
    if (focusSegs && !focusSegs.has(seg.id)) continue;
    if (opts.onlySegs && !opts.onlySegs.has(seg.id)) continue;
    if (!segInBox(topo, seg.id, box, 45)) continue;
    const l0 = legAt.get(`${seg.id}:0`);
    const l1 = legAt.get(`${seg.id}:1`);
    if (!l0 || !l1) continue;
    const t0s = trimsBySeg.get(seg.id);
    // 两端都不在任何已建 site 里（例如只看环岛、视野内没有路口节点）时，
    // 用默认 0.8m 弦长照常铺带 —— 宁可多画，也不能整条路凭空消失。
    if (t0s && t0s[0] === null && t0s[1] === null) continue;
    drawnSeg++;
    const mA = mouthOfLeg.get(l0.i) ?? mouthOf(topo, l0, t0s?.[0] ?? 0.8);
    const mB = mouthOfLeg.get(l1.i) ?? mouthOf(topo, l1, t0s?.[1] ?? 0.8);
    for (const poly of ribbonChunks(topo, seg, mA, mB, mA.trim, mB.trim, 150)) {
      if (poly.length >= 3) {
        (poly as unknown as { seg: number }).seg = seg.id;
        road.push(poly);
      }
    }
    if (withPaint) {
      const ps = tag(segMarkings(seg, mA.trim, mB.trim), 'seg');
      for (const q of ps) (q as unknown as { seg: number }).seg = seg.id;
      paint.push(...ps);
    }
  }

  if (withPaint) {
    for (const site of inSites) {
      const g = geoms.get(site.i);
      if (!g) continue;
      if (site.kind === 'junction') {
        // 只有「像样的路口」才画停止线/斑马线：支路口、小区口不画，
        // 否则密集城区会变成一片斑马线地毯。
        const major = site.legs.length >= 3 && Math.max(...site.legs.map((l) => l.leg.w)) >= 12 && site.legs.filter((l) => l.leg.w >= 7).length >= 3;
        const inMulti = new Set<number>();
        for (const arm of g.arms) if (arm.legs.length > 1) for (const mr of arm.legs) inMulti.add(mr.ref.leg.i);
        for (const mr of g.legs) {
          if (inMulti.has(mr.ref.leg.i)) continue;
          // 两个进口的断面弦互相压住时不画斑马线：分叉口两条腿贴得太近，
          // 各画一套会叠成十字网。
          const crowded = g.legs.some((o) => {
            if (o === mr) return false;
            const d = Math.hypot(o.mouth.L[0] - mr.mouth.L[0], o.mouth.L[1] - mr.mouth.L[1]);
            return d < (mr.mouth.w + o.mouth.w) * 0.42;
          });
          if (crowded) continue;
          if (major && mr.ref.leg.w >= 5.5) paint.push(...tag(stopMarkings(topo, mr, g), 'stop'));
          if (g.turns.some((t) => t.path.kind === 'uturn' && t.from === mr.ref.leg.i)) paint.push(...tag(uturnArrow(topo, mr, g, uturnSide(g, mr)), 'arrow'));
        }
        if (major) {
          for (const arm of g.arms) {
            if (arm.legs.length > 1) paint.push(...tag(armCrosswalk(arm), 'stop'));
          }
        }
        paint.push(...guideMarkings(g));
        paint.push(...tag(uturnMarkings(g), 'uturn'));
      } else if (site.kind === 'ring') {
        // 让行虚线暂不画：每个环上节点都会画一组，绕环一圈变成锯齿，比不画更乱
      }
    }
    for (const rb of topo.rings) {
      if (!ringIds.has(rb.id)) continue;
      paint.push(...ringMarkings(ringMetrics(topo, rb)));
    }
  }

  return {
    road,
    faces,
    rings,
    paint,
    island,
    gore,
    nodes,
    stats: {
      nodes: inNodes.length,
      segs: drawnSeg,
      road: road.length,
      paint: paint.length,
      island: island.length,
      ms: performance.now() - t0,
    },
  };
}

/** 掉头箭头应该画在靠分隔带的一侧 */
function uturnSide(g: SiteGeom, mr: (typeof g.legs)[number]): number {
  const leg = mr.ref.leg;
  for (const o of g.legs) {
    if (o === mr) continue;
    if (o.ref.node !== mr.ref.node) continue;
    const paired = o.ref.node.pairs.some(
      (p) => p.includes(mr.ref.k) && p.includes(o.ref.k)
    );
    if (!paired) continue;
    const s = Math.sign(
      (o.mouth.L[0] - mr.mouth.L[0]) * (leg.dir[1] * 1) + (o.mouth.L[1] - mr.mouth.L[1]) * (-leg.dir[0])
    );
    if (s) return s;
  }
  return 1;
}

/** 环道外圈 + 内圈洞 */
function annulus(m: { cx: number; cz: number; R: number; w: number }): V2[] | null {
  const cx = m.cx;
  const cz = m.cz;
  const w = m.w;
  const ro = m.R + w / 2;
  const ri = Math.max(2, m.R - w / 2);
  if (ro < 3) return null;
  const N = Math.max(48, Math.ceil((Math.PI * 2 * ro) / 1.2));
  const outer: V2[] = [];
  const inner: V2[] = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    outer.push([cx + Math.cos(a) * ro, cz + Math.sin(a) * ro]);
    inner.push([cx + Math.cos(a) * ri, cz + Math.sin(a) * ri]);
  }
  // 外圈逆时针、内圈顺时针 → nonzero 填充得到环
  return [...outer, ...inner.reverse()];
}

/** 环道标线：内外边线 +（够宽时）车道虚线圆 */
function ringMarkings(m: { cx: number; cz: number; R: number; w: number }): V2[][] {
  const out: V2[][] = [];
  const cx = m.cx;
  const cz = m.cz;
  const w = m.w;
  const circles: [number, number][] = [
    [m.R + w / 2 - 0.25, 0.08],
    [m.R - w / 2 + 0.25, 0.08],
  ];
  // 环内不再画中心虚线圆：环道够宽时它只会把环切成一圈乱线
  for (const [r, half] of circles) {
    const N = Math.max(40, Math.ceil((Math.PI * 2 * r) / 1.5));
    const a: V2[] = [];
    const b: V2[] = [];
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * Math.PI * 2;
      a.push([cx + Math.cos(t) * (r - half), cz + Math.sin(t) * (r - half)]);
      b.push([cx + Math.cos(t) * (r + half), cz + Math.sin(t) * (r + half)]);
    }
    out.push([...a, ...b.reverse()]);
  }
  return out;
}
