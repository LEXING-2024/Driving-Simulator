/**
 * road3 · 场景装配
 *
 * 输出纯数据（世界米制 [x,z]），2D 质检页和 3D 渲染层共用同一份：
 *   road    沥青（带子 + 路口面 + 环岛 collar + 灯泡）
 *   walk    人行道（带子两侧 + 路口转角）
 *   island  实体岛（中央分隔带）
 *   paint   标线
 *
 * 水密性的来源只有一条：**带子和路口面都调用 makeMouth 取弦**。
 * 这里没有任何"补缝"逻辑 —— 有缝就说明两边取的不是同一组数。
 */
import { inBoxPad } from './box';
import type { Box } from './box';
import type { Mouth3, SiteGeom3 } from './junction3';
import { solveSite } from './junction3';
import { ribbonChunks, sectionsOf, walkChunks } from './ribbon3';
import type { Sec3 } from './ribbon3';
import { collarDashes, clipBand, cutDisc, mergeLine, mouthLaneDashes, mouthMarkings, ptAt, ringMarkings, ringOuterEdge, segMarkings } from './paint3';
import type { Leg, Nd, Topo } from './topo';
import type { Site } from './sites';
import type { V2 } from './geom';
import { ccw, pointInPoly } from './geom';
import { buildMedians } from './median3';

export interface Scene3 {
  road: V2[][];
  face: V2[][];
  walk: V2[][];
  island: V2[][];
  /** 中央绿化带（分离式双幅之间）。单独一层：颜色比环岛草岛更绿，
   *  绘制顺序在 walk 之后、沥青之前 —— 让路口面和带体把它盖掉。 */
  median: V2[][];
  paint: V2[][];
  /** 中心双黄线（2D 里单独上黄色；3D 由 shader 按掩码上色） */
  paintY: V2[][];
  nodes: { x: number; z: number; kind: string; role: string; deg: number; fallback: string }[];
  mouths: Mouth3[];
  stats: { sites: number; segs: number; road: number; walk: number; paint: number; ms: number };
}

export interface Opts3 {
  paint?: boolean;
  walk?: boolean;
  islands?: boolean;
  /** 只画这些 seg（离线导出用） */
  onlySegs?: Set<number>;
  /** 组内互连的腿（cluster3）：这些口不画斑马线，只留综合体最外一圈 */
  internalLegs?: Set<number>;
  /** 站 -> 综合体组号（cluster3.of），用于把组内口判成非过街 */
  clusterOf?: Int32Array;
  /** 分离式双幅之间的中分带（median3），默认开 */
  medians?: boolean;
  /** 预先算好的中分带多边形（boot 里算一次，翻页/缩放不再重算） */
  medianPolys?: V2[][];
  /**
   * 跳过桥/隧段：3D 里桥隧交给 v1 的 token 几何（桥面纵坡、隧道内衬、洞口、
   * 桥墩护栏都在那边），v3 只画地面。2D 质检页不开这一项。
   */
  skipBrTu?: boolean;
  /** 路口内部段：整段跳过，面积交给整块路口面 */
  innerSegs?: Set<number>;
}

/** 跨帧复用：路口几何 + 腿→site 索引 */
export interface SceneCache {
  geom: Map<number, SiteGeom3>;
  siteOfLeg: Map<number, number>;
  legOf: Map<string, Leg>;
}

export function makeCache(sites: Site[]): SceneCache {
  const siteOfLeg = new Map<number, number>();
  for (const s of sites) for (const sl of s.legs) siteOfLeg.set(sl.leg.i, s.i);
  return { geom: new Map(), siteOfLeg, legOf: new Map() };
}

export function buildScene3(
  topo: Topo,
  sites: Site[],
  trims: Map<number, number>,
  box: Box,
  opts: Opts3 = {},
  cache?: SceneCache
): Scene3 {
  const t0 = performance.now();
  const withPaint = opts.paint !== false;
  const withWalk = opts.walk !== false;
  const cc = cache ?? makeCache(sites);
  for (const l of topo.legs) cc.legOf.set(`${l.seg}:${l.end}`, l);

  const inView = new Set<number>();
  for (const s of sites) if (inBoxPad([s.cx, s.cz], box, 80)) inView.add(s.i);

  /*
   * 路口综合体：同组的站把彼此的节点摊出来。一个口如果离**同组别的站**的节点很近，
   * 说明它落在综合体内部，车是"路口里拐个弯"，不是过街 —— 不画斑马线。
   * 这样一个 25m 见方里并出来的综合体只剩最外一圈人行过街，不会 3~4 排白杠叠一片。
   */
  const mateNodes = new Map<number, number[]>();
  if (opts.clusterOf) {
    for (const sj of inView) {
      const root = opts.clusterOf[sj];
      const arr = mateNodes.get(root) ?? [];
      arr.push(sj);
      mateNodes.set(root, arr);
    }
  }

  /*
   * 综合体「外圈」判据（拓扑版，替代 20m 半径的近似）。
   *
   * 20m 半径只能挡住"离邻站节点很近"的口；密老城这片 8~10 站、跨度 50m 的组里，
   * 中间的口离任何节点都 20m 出头，照样漏出来 —— 一个综合体里 4~6 条斑马线。
   *
   * 这里把**组内所有站的节点**投成世界坐标、求凸包：口中心落在凸包内部（离边界
   * > 2.5m）就是综合体内部的断面，不画斑马线；只有贴着凸包边界的口才是"过街"。
   * 3 站以下的组不启用（双节点路口的两幅本来就该各有一条，凸包会把它们误杀）。
   */
  const groupHull = new Map<number, V2[]>();
  if (opts.clusterOf) {
    const byGroup = new Map<number, number[]>();
    for (const sj of inView) {
      const root = opts.clusterOf[sj];
      const arr = byGroup.get(root) ?? [];
      arr.push(sj);
      byGroup.set(root, arr);
    }
    for (const [root, list] of byGroup) {
      if (list.length < 3) continue;
      const pts: V2[] = [];
      for (const sj of list) for (const nd of sites[sj].nodes) {
        const q = topo.nodes[nd];
        if (q) pts.push([q.x, q.z]);
      }
      if (pts.length < 3) continue;
      const h = convexHull(pts);
      if (h.length >= 3) groupHull.set(root, h);
    }
  }

  // 视野内所有 seg 的两端 site 都要有断面弦，否则带子会被整条跳过
  const needed = new Set<number>(inView);
  /*
   * 综合体成组装配：同组的所有站都要解出几何。
   *
   * 现在斑马线还是"每个站给自己的口画"，只是判据一条条加。真正的装配层判据是
   * **口落不落在同组别的站的路口面里** —— 只要邻居的面盖住这个口，这个口就不是
   * 外圈过街。要判这一条，就得先把同组所有站的面都解出来（之前 `cc.geom` 里
   * 只有视野内的站，邻居的面常常还没解，判据形同虚设）。
   */
  const matesOf = new Map<number, number[]>();
  if (opts.clusterOf) {
    for (const s of sites) {
      const root = opts.clusterOf[s.i];
      const arr = matesOf.get(root) ?? [];
      arr.push(s.i);
      matesOf.set(root, arr);
    }
    for (const si of inView) {
      for (const sj of matesOf.get(opts.clusterOf[si]) ?? []) needed.add(sj);
    }
  }
  const segsIn: number[] = [];
  for (const seg of topo.segs) {
    if (seg.ring) continue;
    // 只跳过**桥**：桥面由 buildVertical 的桥面板画，带体再铺一层会双份。
    // 隧道不能跳：箱体只有侧墙/顶板，没有洞底路面，跳掉之后从洞口看进去是一个
    // 悬空的黑框（肇庆大道明挖隧道实测）。隧道带体的高程由 yOfHi 的 tu 分支给洞底。
    if (opts.skipBrTu && seg.br) continue;
    if (opts.innerSegs?.has(seg.id)) continue;
    if (opts.onlySegs && !opts.onlySegs.has(seg.id)) continue;
    if (!segInBox(topo, seg.id, box, 60)) continue;
    const la = cc.legOf.get(`${seg.id}:0`);
    const lb = cc.legOf.get(`${seg.id}:1`);
    if (!la || !lb) continue;
    const sa = cc.siteOfLeg.get(la.i);
    const sb = cc.siteOfLeg.get(lb.i);
    if (sa === undefined || sb === undefined) continue;
    segsIn.push(seg.id);
    needed.add(sa);
    needed.add(sb);
  }

  const road: V2[][] = [];
  const face: V2[][] = [];
  const walk: V2[][] = [];
  const island: V2[][] = [];
  const median: V2[][] = [];
  const paint: V2[][] = [];
  const paintY: V2[][] = [];
  const nodes: Scene3['nodes'] = [];
  const mouths: Mouth3[] = [];
  const mouthByLeg = new Map<number, Mouth3>();
  const ringIds = new Set<number>();
  /**
   * 标记"板块"：路口面 / 导流岛 / 环道。装配层只给这些多边形整块一个标高；
   * 沿路 ribbon 必须逐顶点取高程，否则 150m 带子在纵坡上会被压成一级台阶。
   */
  const asSlab = (p: V2[]): V2[] => {
    (p as unknown as { kind: string }).kind = 'slab';
    return p;
  };
  let solved = 0;

  for (const si of needed) {
    let g = cc.geom.get(si);
    if (!g) {
      g = solveSite(topo, sites[si], trims);
      cc.geom.set(si, g);
      solved++;
    }
    for (const m of g.mouths) {
      mouths.push(m);
      mouthByLeg.set(m.leg.i, m);
    }
    if (!inView.has(si)) continue;
    for (const ni of g.site.nodes) {
      const nd: Nd = topo.nodes[ni];
      nodes.push({ x: nd.x, z: nd.z, kind: nd.kind, role: nd.role, deg: nd.effDeg, fallback: g.fallback });
    }
    if (g.site.ring !== null) ringIds.add(g.site.ring);
    if (g.ring) {
      road.push(asSlab(g.ring));
      face.push(g.ring);
    }
    for (const c of g.collars) road.push(asSlab(c));
    // 导流岛：斜交岔口之间的三角楔子铺沥青，上面刷白斜纹
    for (const c of g.gore) road.push(asSlab(c));
    if (withPaint) for (const c of g.gorePaint) paint.push(c);
    for (const w of g.walk) walk.push(w);
    for (const is of g.islands) island.push(is);
  }

  /*
   * 分离式双幅之间的中分带（median3）。
   *
   * 只补"两条对向单行幅之间的长条空地"：鼻端 20m 已经在 `medianIslands` 里，
   * 这里给的是中段那几百米。没有它，每条单行带内部那条 `v = 0` 的同向分界
   * 虚线会被读成"双向路的中心线画成了虚线"（用户问的就是这个）。
   */
  if (opts.medians !== false) {
    const pre = opts.medianPolys;
    if (pre) {
      // 预算是全图一张表。不分块过滤的话，每个 chunk 都会把 2 千多条中分带
      // 全部塞进网格 —— 3D 分块下顶点数直接翻 8 倍，高程查询还会大范围落空。
      for (const p of pre) {
        let mnX = Infinity;
        let mnZ = Infinity;
        let mxX = -Infinity;
        let mxZ = -Infinity;
        for (const q of p) {
          if (q[0] < mnX) mnX = q[0];
          if (q[0] > mxX) mxX = q[0];
          if (q[1] < mnZ) mnZ = q[1];
          if (q[1] > mxZ) mxZ = q[1];
        }
        if (mxX < box[0] - 20 || mnX > box[2] + 20 || mxZ < box[1] - 20 || mnZ > box[3] + 20) continue;
        median.push(p);
      }
    } else {
      for (const m of buildMedians(topo)) {
        const poly = stripPoly(m.pts, m.half);
        if (poly) median.push(poly);
      }
    }
  }

  // 环岛环道
  const ringDiscs: { c: V2; ro: number; ri: number; id: number }[] = [];
  /** 环 id → 真实进出口角（由各臂与 r=ro 的交点算，不是 rb.entries.angle） */
  const ringCuts = new Map<number, { a: number; h: number }[]>();
  /** 环 id → 圆心/外缘半径，进口补分道虚线时要用 */
  const ringGeo = new Map<number, { c: V2; ro: number }>();
  for (const rb of topo.rings) {
    if (!ringIds.has(rb.id)) continue;
    const ann = annulus(rb.center, rb.radius, rb.ringWidth);
    if (ann) {
      road.push(asSlab(ann));
      face.push(ann);
    }
    // 中心岛用整圆显式画出来：只靠环带的内孔，兜底多边形一压就成一片叶子
    const ri = Math.max(2, rb.radius - Math.max(3.2, rb.ringWidth) / 2);
    const isl = disc(rb.center, ri);
    if (isl) island.push(isl);
    // 岛缘石：1m 的浅色圈。注意 lab3 的绘制顺序是 walk → 沥青 → 岛 → 标线，
    // 所以这圈现在其实被环道沥青盖住了（看不见），只在 2D 下用 `layer=island` 的描边代替。
    // 环道铺装仍是完整的 14.6m（26.2~40.8），不要靠移动这圈去调车道宽 —— 调的是标线。
    const kerb = annulus(rb.center, ri + 0.5, 1.0);
    if (kerb) walk.push(kerb);
    ringDiscs.push({ c: rb.center as V2, ro: rb.radius + Math.max(3.2, rb.ringWidth) / 2, ri, id: rb.id });
    ringGeo.set(rb.id, { c: rb.center as V2, ro: rb.radius + Math.max(3.2, rb.ringWidth) / 2 });
    if (withPaint) paint.push(...ringMarkings(rb));

  }
  const ringPaintFrom = paint.length;

  // 路段
  /**
   * 环道自己的 OSM way 不能再当"进口带体"画一遍。
   *
   * 实测 site#80（环 id=2，center 28302.3/-21160.7，radius 33.5，宽 14.6）：
   * 东滘线的 seg#69 / #4297 沿环心半径 32.6~33.6 走了 54~58m —— 那就是**环道本体**
   * （OSM 把环形车道也命名为东滘线）。它们以前既被 annulus 铺一次，又被带体铺一次，
   * 于是环上多出一圈深色重影、每个进口外侧还有一块 20~66m² 的 collar 补丁。
   * 判据只看几何：整条点的半径都贴着 radius ±4 就是环道，交给 annulus 画。
   */
  const ringsHere = topo.rings.filter((r) => ringIds.has(r.id));
  const isRingArc = (seg: { pts: number[][]; len: number }): boolean => {
    if (!ringsHere.length || seg.len > 400 || seg.pts.length < 2) return false;
    let hit = 0;
    for (const p of seg.pts) {
      for (const rb of ringsHere) {
        const d = Math.hypot(p[0] - rb.center[0], p[1] - rb.center[1]);
        if (Math.abs(d - rb.radius) <= 4) {
          hit++;
          break;
        }
      }
    }
    return hit / seg.pts.length >= 0.86;
  };
  let drawn = 0;
  /**
   * 没有路口断面弦时的兜底带：用中心线直接拉一条不 trim 的 ribbon。
   *
   * 隧道口 / 断头路 / chunk 边缘的段常常拿不到 `mouthByLeg`（端点的站不在本块视野内，
   * 或洞口站没解出断面弦）。旧写法 `if (!la || !lb) continue;` 会把整条路面跳过 ——
   * 玩家看到的就是"路断在隧道前，下面一片草地、只剩几条标线浮着"。
   * 与路口面重叠的部分会被 face 层（lift 0.004）盖住，不会露出双层。
   */
  const rawSections = (seg: { pts: number[][]; w: number }): Sec3[] => {
    const pts = seg.pts;
    const out: Sec3[] = [];
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[Math.min(pts.length - 1, i + 1)];
      let dx = p1[0] - p0[0];
      let dz = p1[1] - p0[1];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
      if (i) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      out.push({ p: [pts[i][0], pts[i][1]], dir: [dx, dz], hL: seg.w / 2, hR: seg.w / 2, s });
    }
    return out;
  };
  for (const id of segsIn) {
    const seg = topo.segs[id];
    if (seg.dead) continue; // 短段合并里被并进邻段，几何已经不存在
    if (isRingArc(seg)) continue;
    const la = mouthByLeg.get((cc.legOf.get(`${id}:0`) as Leg).i);
    const lb = mouthByLeg.get((cc.legOf.get(`${id}:1`) as Leg).i);
    if (!la || !lb) {
      const raw = rawSections(seg as unknown as { pts: number[][]; w: number });
      if (raw.length >= 2) {
        drawn++;
        road.push(...ribbonChunks(raw, 150));
        if (withWalk && seg.w >= 5.4 && !seg.br && !seg.tu) {
          walk.push(...walkChunks(raw, 1, 150));
          if (!seg.oneway) walk.push(...walkChunks(raw, -1, 150));
        }
      }
      continue;
    }
    const secs: Sec3[] = sectionsOf(topo, seg, la, lb, 2);
    if ((globalThis as any).ROAD3_LOG && seg.tu) console.info(`[road3] tunnel seg ${id} secs=${secs.length} w=${seg.w}`);
    if (secs.length < 2) continue;
    drawn++;
    road.push(...ribbonChunks(secs, 150));
    if (withWalk && seg.w >= 5.4 && !seg.br && !seg.tu) {
      walk.push(...walkChunks(secs, 1, 150));
      if (!seg.oneway) walk.push(...walkChunks(secs, -1, 150));
    }
    if (withPaint) {
      /*
       * 进口臂在环外缘 ro 处被 `cutDisc` 切开。切点若正好落在虚线空档里，
       * 环边到第一条短划之间就会空 4~6m（看着"连接道路没有虚线"）。
       * 这里先算出切点的里程传给 `segMarkings`，让它把相位挪到"一段短划
       * 正好在切点收尾"，切完就是齐边的一条线。
       */
      let cutAt: number | undefined;
      if (ringDiscs.length) {
        for (const d of ringDiscs) {
          for (const rev of [false, true]) {
            if (cutAt !== undefined) break;
            const pts = rev ? [...seg.pts].reverse() : seg.pts;
            const rEnd = Math.hypot(pts[0][0] - d.c[0], pts[0][1] - d.c[1]);
            if (rEnd < d.ro - 2) continue; // 这一端不在环上
            let acc = 0;
            for (let i = 1; i < pts.length; i++) {
              const a = pts[i - 1];
              const b = pts[i];
              const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
              const fa = Math.hypot(a[0] - d.c[0], a[1] - d.c[1]) - d.ro;
              const fb = Math.hypot(b[0] - d.c[0], b[1] - d.c[1]) - d.ro;
              if ((fa < 0) !== (fb < 0)) {
                const t = fa / (fa - fb);
                acc += L * t;
                const total = secs[secs.length - 1].s;
                cutAt = rev ? total - acc : acc;
                // 记下这个进出口的世界极角（切点），环外缘分段用它，不用 rb.entries
                const px = a[0] + (b[0] - a[0]) * t;
                const pz = a[1] + (b[1] - a[1]) * t;
                const arr = ringCuts.get(d.id) ?? [];
                arr.push({ a: Math.atan2(pz - d.c[1], px - d.c[0]), h: (seg.w / 2 + 0.9) / d.ro });
                ringCuts.set(d.id, arr);
                break;
              }
              acc += L;
            }
          }
        }
      }
      const yFrom = paintY.length; // 双黄线是 segMarkings 直接写进 paintY 的，单独切
      const mk = segMarkings(topo, seg, secs, paintY, cutAt);
      if (ringDiscs.length) {
        // 贯通路段（OSM 把主路直接画过环心）的车道线不许进环道圆盘：
        // 按**环外缘** ro 切，而不是岛半径 ri —— 只切岛的话，线还在环带上横着。
        for (const poly of mk) {
          let parts: V2[][] = [poly];
          for (const d of ringDiscs) {
            const next: V2[][] = [];
            for (const p of parts) next.push(...cutDisc(p, d.c, d.ro - 0.15));
            parts = next;
          }
          paint.push(...parts);
        }
        // 双黄线同样要切：之前只切了白线（`mk`），黄线直接进 paintY，
        // 于是进口臂的双黄会一路冲进环带，横穿环道
        for (let i = paintY.length - 1; i >= yFrom; i--) {
          let parts: V2[][] = [paintY[i]];
          for (const d of ringDiscs) {
            const next: V2[][] = [];
            for (const p of parts) next.push(...cutDisc(p, d.c, d.ro - 0.15));
            parts = next;
          }
          paintY.splice(i, 1, ...parts);
        }
        /*
         * 进口臂的「最后一格」：臂的折线画到环道中线，段标线按 ro 切开后，
         * 如果切点正好落在某个虚线空档里，环外缘到第一条短划之间就空 4~6m，
         * 读起来是"连接道路没有虚线"。这里在切点补一段 3.5m 短划。
         *
         * 判据必须收紧，否则 OSM 里"只是拿一个节点搭在环上"的 way 也会被当成
         * 进口，在环外缘撒出一圈斜短杠：
         *   1. 该段车道数 ≥2、宽 ≥7m；
         *   2. 断面 dir 与径向夹角小（|cos| > 0.7），即真的朝环心开进去；
         *   3. 断面半径离 ro 不超过 1.2m。
         */
        for (const d of ringDiscs) {
          if (seg.w < 7) continue;
          if (Math.hypot(seg.pts[0][0] - d.c[0], seg.pts[0][1] - d.c[1]) > d.ro - 2 &&
              Math.hypot(seg.pts[seg.pts.length - 1][0] - d.c[0], seg.pts[seg.pts.length - 1][1] - d.c[1]) > d.ro - 2) continue;
          void d;
        }
        const e0 = secs[0];
        const e1 = secs[secs.length - 1];
        for (const d of ringDiscs) {
          paint.push(...collarDashes(e0, [-e0.dir[0], -e0.dir[1]], d.c, d.ro));
          paint.push(...collarDashes(e1, e1.dir, d.c, d.ro));
        }
      } else {
        paint.push(...mk);
      }
    }
  }

  /*
   * 贯通路段的标线已经在段循环里按环外缘切过（见上面的 `cutDisc`），
   * 这里不再重复处理整个 paint 数组。
   */

  // 进口带体的车道线不能画进环道：环岛自己的标线在 ringMarkings 里，
  // 进口那条中心虚线一路穿过去就成了横贯环岛的几道白杠（画在中心岛草地上更明显）
  if (withPaint && ringDiscs.length) {
    for (let i = paint.length - 1; i >= ringPaintFrom; i--) {
      const poly = paint[i];
      let sx = 0;
      let sz = 0;
      for (const p of poly) {
        sx += p[0];
        sz += p[1];
      }
      const cx = sx / poly.length;
      const cz = sz / poly.length;
      for (const d of ringDiscs) {
        if (Math.hypot(cx - d.c[0], cz - d.c[1]) < d.ro - 0.6) {
          paint.splice(i, 1);
          break;
        }
      }
    }
  }

  /*
   * 环岛外缘：按各条臂与 r=ro 的**真实交点角度**分段。
   * 之前用的是 `rb.entries.angle`，那不是世界极角（实测偏 40° 以上），
   * 于是虚线段落在没有路的地方 —— 就是"虚线位置和道路对不上"。
   */
  if (withPaint) {
    for (const rb of ringsHere) paint.push(...ringOuterEdge(rb, ringCuts.get(rb.id) ?? []));
  }

  // 进车口标线
  if (withPaint) {
    interface Cand {
      si: number;
      m: Mouth3;
      w: number;
      ux: number;
      uz: number;
      g: SiteGeom3;
    }
    const cands: Cand[] = [];
    for (const si of inView) {
      const g = cc.geom.get(si);
      if (!g) continue;
      if (!(g.stop && g.ring)) {
        // 环岛自己的 "腿" 是环道弧线（对应的是环道分段接缝，不是进口），不画
        continue;
      }
      // 相邻两个站的面会互相压住（并站综合体、双节点路口）：口被对面盖住就不画。
      // 只看**同组**的站：全图的站都收进来会把"同一条街另一侧"的合法过街也判掉。
      const others: V2[][] = [];
      const mate = opts.clusterOf ? (matesOf.get(opts.clusterOf[si]) ?? []) : [];
      for (const [sj, gj] of cc.geom) {
        if (sj === si || !gj.ring) continue;
        if (mate.length && !mate.includes(sj)) continue;
        others.push(gj.ring);
      }
      for (const m of g.mouths) {
        if (!canCross(g, m)) continue;
        // 组内腿：两端都在同一个路口综合体里，这一断面不是「过街」而是路口内部
        if (opts.internalLegs?.has(m.leg.i)) continue;
        /*
         * 环岛进口：臂的带体在「弦」上就结束，弦到环外缘之间是 collar 喇叭口
         * （属于路口面），`segMarkings` 够不到、`cutDisc` 又把它清空 —— 于是每条
         * 进出口外侧都空 5~7m。这一段是**分道虚线**，不是过街，随口一起补。
         * 必须放在 `onRing/buried` 过滤之前：环岛进口的 mouth 正好被那两条判据
         * 当成"埋在面里"整条跳过。
         */
        for (const d of ringDiscs) {
          const rc = Math.hypot(m.pc[0] - d.c[0], m.pc[1] - d.c[1]);
          if (rc > d.ro + 0.5 && rc < d.ro + 14) {
            paint.push(...mouthLaneDashes(m, d.c, d.ro));
            break;
          }
        }
        /*
         * 综合体内部断面的三条判据（20m 半径 / 朝邻站开 / 组节点凸包内）。
         * 它们只负责**先筛掉明显内部的**，真正的"一圈"由下面的按组挑选决定。
         */
        if (opts.clusterOf) {
          const mates = mateNodes.get(opts.clusterOf[si]) ?? [];
          let inner = false;
          for (const sj of mates) {
            if (sj === si) continue;
            for (const nd of sites[sj].nodes) {
              const q = topo.nodes[nd];
              if (q && Math.hypot(q.x - m.pc[0], q.z - m.pc[1]) < 20) {
                inner = true;
                break;
              }
            }
            if (inner) break;
          }
          if (inner) continue;
          const nx = m.pc[0] - m.node.x;
          const nz = m.pc[1] - m.node.z;
          const nl = Math.hypot(nx, nz) || 1;
          let toward = false;
          for (const sj of mates) {
            if (sj === si) continue;
            for (const nd of sites[sj].nodes) {
              const q = topo.nodes[nd];
              if (!q) continue;
              const dx = q.x - m.node.x;
              const dz = q.z - m.node.z;
              const d = Math.hypot(dx, dz);
              if (d < 4 || d > 30) continue;
              if ((nx * dx + nz * dz) / (nl * d) > 0.6) {
                toward = true;
                break;
              }
            }
            if (toward) break;
          }
          if (toward) continue;
          const hull = groupHull.get(opts.clusterOf[si]);
          if (hull && pointInPoly(m.pc, hull) && edgeDist(hull, m.pc) > 2.5) continue;
        }
        // 只有「口就是环的一条边」时斑马线才在路口外缘；凸包/星形兜底的面
        // 会把口整个包进面里，斑马线就变成面中央的一排白杠
        if (!onRing(g.ring, m) || buried(g.ring, m)) continue;
        let hidden = false;
        for (const o of others) {
          if (buried(o, m)) {
            hidden = true;
            break;
          }
        }
        if (hidden) continue;
        const ux = m.PL[0] - m.PR[0];
        const uz = m.PL[1] - m.PR[1];
        const ul = Math.hypot(ux, uz) || 1;
        cands.push({ si, m, w: m.half.L + m.half.R, ux: ux / ul, uz: uz / ul, g });
      }
    }

    /*
     * 按**组**挑选，而不是每个口各自画 —— 这是"装配"与"判据"的区别。
     *
     * 同一个综合体（组）里，同一条街的两侧、相邻两个站朝同一方向的口，只保留
     * 最宽的那一条：距离 < 20m 且弦方向同向（dot > 0.7）就判为重复。
     * 反方向（dot < -0.7）的是同一条路的**另一侧**人行过街，要保留 —— 那不是重复。
     *
     * 挑选是**全图一张候选表**，不按组切开：两个组在同一个街口各出一个口时，
     * 按组选就会各留一条，变成并排两条斜斑马（实测 417 条，比改前还多）。
     */
    const chosen: Cand[] = [];
    const all = cands.slice().sort((a, b) => b.w - a.w);
    for (const c of all) {
      /*
       * 「多路口汇合」综合体不设人行过街。
       *
       * 两个以上 OSM 节点并成一个站、又有 5 条以上腿时（高速/快速路汇合、
       * 双幅各自一个节点的喇叭口），面是碎片拼的（实测这种站 faces=18），
       * 每条腿的 d 由自己那侧的缘石半径算，斑马线就散成一片、互不对齐。
       * 现实这种地方也没有一条一条的过街 —— 只有安全岛和导流线。
       */
      if (c.g.site.nodes.length >= 2 && c.g.site.legs.length >= 5) continue;
      let bad = false;
      for (const a of chosen) {
        if (a.m.leg.seg === c.m.leg.seg && Math.abs(a.m.d - c.m.d) < 12) {
          bad = true;
          break;
        }
        if (Math.hypot(a.m.pc[0] - c.m.pc[0], a.m.pc[1] - c.m.pc[1]) >= 20) continue;
        if (a.ux * c.ux + a.uz * c.uz > 0.7) {
          bad = true;
          break;
        }
      }
      if (!bad) chosen.push(c);
    }

    /*
     * 同一进口方向上的成对腿（分离式双幅 / OSM 里同一条路被拆成两条 way）。
     *
     * 这两种在画面上是"同一处过街"，但各自算 d、各自铺白条：
     *   - 两幅几乎贴住（净空 < 2m）→ 其实是同一条路，只画一次（留宽的）；
     *   - 中间真有中分带 → 两条都留，但把窄的那条沿路轴挪到与宽的**同一桩号**，
     *     否则同一个断面的两段斑马线一前一后（用户："位置对不上"）。
     */
    const skip = new Set<Cand>();
    const station = new Map<Cand, number>();
    for (let i = 0; i < chosen.length; i++) {
      for (let j = i + 1; j < chosen.length; j++) {
        const a = chosen[i];
        const b = chosen[j];
        if (a.si !== b.si) continue;
        if (Math.abs(a.ux * b.ux + a.uz * b.uz) < 0.985) continue;
        const dist = Math.hypot(a.m.pc[0] - b.m.pc[0], a.m.pc[1] - b.m.pc[1]);
        if (dist < 2 || dist > 26) continue;
        const wide = a.w >= b.w ? a : b;
        const narrow = wide === a ? b : a;
        if (skip.has(narrow) || skip.has(wide)) continue;
        const gap = dist - (a.w + b.w) / 2;
        if (gap < 2.0) {
          skip.add(narrow);
          continue;
        }
        const dt = (wide.m.pc[0] - narrow.m.pc[0]) * narrow.m.dir[0] + (wide.m.pc[1] - narrow.m.pc[1]) * narrow.m.dir[1];
        if (Math.abs(dt) > 0.6 && Math.abs(dt) <= 3.0) station.set(narrow, narrow.m.d + dt);
      }
    }

    const markFromP = paint.length;
    const markFromY = paintY.length;

    for (const c of chosen) {
      if (skip.has(c)) continue;
      const m = c.m;
      paint.push(...mouthMarkings(topo, m, { d: station.get(c) }));
      for (const d of ringDiscs) {
        const rc = Math.hypot(m.pc[0] - d.c[0], m.pc[1] - d.c[1]);
        if (rc > d.ro + 0.5 && rc < d.ro + 14) {
          paint.push(...mouthLaneDashes(m, d.c, d.ro));
          break;
        }
      }
      paint.push(...mergeLine(topo, m, c.g.mouths));
    }

    /*
     * 斑马线挪到带体上以后，那条路自己的**中心黄线 / 车道虚线 / 边线**会从
     * 斑马线中间穿过去（之前斑马线在面里，线到弦就断了，所以看不到）。
     * 画完过街之后，把落在「斑马线 + 停止线」这块矩形里的**旧标线**清掉：
     * 现实里过街带范围内是干净的，中心线到停止线前就结束。
     *
     * 只清 `markFrom` 之前的（段标线），不清刚画上去的白条本身；
     * 用 40m 网格把矩形分桶，避免每条线都比一遍全表。
     */
    const quads = crossQuads(topo, chosen, skip, station);
    if (quads.length) {
      const CELLQ = 40;
      const qgrid = new Map<string, number[]>();
      quads.forEach((q, i) => {
        const [x0, z0, x1, z1] = q.bb;
        for (let gx = Math.floor(x0 / CELLQ); gx <= Math.floor(x1 / CELLQ); gx++) {
          for (let gz = Math.floor(z0 / CELLQ); gz <= Math.floor(z1 / CELLQ); gz++) {
            const k = gx + ',' + gz;
            const arr = qgrid.get(k);
            if (arr) arr.push(i);
            else qgrid.set(k, [i]);
          }
        }
      });
      /** 这条带子附近有没有过街矩形（只看 bbox 覆盖的格子） */
      const near = (poly: V2[]): number[] => {
        let x0 = Infinity;
        let z0 = Infinity;
        let x1 = -Infinity;
        let z1 = -Infinity;
        for (const p of poly) {
          if (p[0] < x0) x0 = p[0];
          if (p[0] > x1) x1 = p[0];
          if (p[1] < z0) z0 = p[1];
          if (p[1] > z1) z1 = p[1];
        }
        const set = new Set<number>();
        for (let gx = Math.floor(x0 / CELLQ); gx <= Math.floor(x1 / CELLQ); gx++) {
          for (let gz = Math.floor(z0 / CELLQ); gz <= Math.floor(z1 / CELLQ); gz++) {
            for (const i of qgrid.get(gx + ',' + gz) ?? []) set.add(i);
          }
        }
        return [...set];
      };
      const cutList = (arr: V2[][], from: number): void => {
        for (let i = from - 1; i >= 0; i--) {
          const nearQ = near(arr[i]);
          if (!nearQ.length) continue;
          const keep = (p: V2): boolean => {
            for (const q of nearQ) if (pointInPoly(p, quads[q].poly)) return false;
            return true;
          };
          const pieces = clipBand(arr[i], keep);
          if (pieces.length === 1 && pieces[0] === arr[i]) continue;
          arr.splice(i, 1, ...pieces);
        }
      };
      cutList(paint, markFromP);
      cutList(paintY, markFromY);
    }
  }

  return {
    road,
    face,
    walk,
    island,
    median,
    paint,
    paintY,
    nodes,
    mouths,
    stats: {
      sites: inView.size,
      segs: drawn,
      road: road.length,
      walk: walk.length,
      paint: paint.length,
      ms: performance.now() - t0,
    },
  };
}

/** 不需要行人过街的道路：高速/快速路主线与匝道、公交专用道 */
const NO_PED = /^(motorway|motorway_link|trunk_link|busway)$/;
/** 有一腿是这类 = 这座节点是立交互通，不是给人走的路口 */
const INTERCHANGE = /^(motorway|motorway_link|trunk_link)$/;

/**
 * 每条过街在带体上占的矩形（斑马线 + 停止线），用于把穿过去的旧标线清掉。
 * 用腿的 (s, v) 取四角，弯道上也是跟着断面走的四边形。
 */
function crossQuads(
  topo: Topo,
  chosen: { m: Mouth3; w: number }[],
  skip: Set<unknown>,
  station: Map<unknown, number>,
): { poly: V2[]; bb: [number, number, number, number] }[] {
  const out: { poly: V2[]; bb: [number, number, number, number] }[] = [];
  for (const c of chosen) {
    if (skip.has(c)) continue;
    const m = c.m;
    const d = station.get(c) ?? m.d;
    const depth = Math.max(3, Math.min(5.2, c.w * 0.72));
    const s0 = d - 0.05;
    const s1 = d + 0.35 + depth + 1.4;
    const poly: V2[] = [
      ptAt(topo, m.leg, s0, m.half.L),
      ptAt(topo, m.leg, s0, -m.half.R),
      ptAt(topo, m.leg, s1, -m.half.R),
      ptAt(topo, m.leg, s1, m.half.L),
    ];
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (const p of poly) {
      x0 = Math.min(x0, p[0]);
      x1 = Math.max(x1, p[0]);
      z0 = Math.min(z0, p[1]);
      z1 = Math.max(z1, p[1]);
    }
    out.push({ poly, bb: [x0, z0, x1, z1] });
  }
  return out;
}

/**
 * 这个口配不配画斑马线 —— 按「道路怎么用」判，不是每条腿都画。
 *
 *  - 立交互通（任一腿是高速/快速路主线或匝道）整个节点不设人行过街；
 *  - 匝道口不画（斑马线横穿一条只给车走的汇入车道没有意义）；
 *  - 桥面、隧道口不画（没有落脚的人行道）；
 *  - 纯步行/自行车道（path/cycleway/steps/track）不画，行人本来就在上面走。
 */
function canCross(g: { site: Site; mouths: { leg: Leg }[] }, m: { leg: Leg }): boolean {
  if (g.site.legs.length < 3) return false; // deadend / 2 腿折点：没有"横过一条路"的对象
  if (g.site.legs.some((sl) => INTERCHANGE.test(sl.leg.cls))) return false;
  if (NO_PED.test(m.leg.cls)) return false;
  if (/_link$/.test(m.leg.cls)) return false; // 匝道口：只给车汇入，不设过街
  if (m.leg.br || m.leg.tu) return false;
  if (/^(footway|pedestrian|path|cycleway|steps|track)$/.test(m.leg.cls)) return false;
  /*
   * 支路不设人行过街（用户："不是每条路都要斑马线"）。
   * 老城里 service/living_street 的岔口只有 4~6m 宽，斑马线画出来是一条
   * 十几厘米宽的白杠，还跟停止线叠在一起；现实这种巷口就是"车让人"。
   */
  if (/^service$/.test(m.leg.cls)) return false;
  if (m.leg.w < 5.5) return false;
  /*
   * 太宽的断面不画：超过 20m（6 车道以上）的一条斑马线在现实里必须配安全岛，
   * 这里没有岛，铺出来就是一块盖住整条路的白板。
   */
  if (m.leg.w > 20) return false;
  return true;
}

// 口的弦中点是否被面彻底包住（凸包/星形兜底时口会落在面内部）
function buried(ring: V2[], m: { PL: V2; PR: V2 }): boolean {
  const p: V2 = [(m.PL[0] + m.PR[0]) / 2, (m.PL[1] + m.PR[1]) / 2];
  if (!pointInPoly(p, ring)) return false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const L = vx * vx + vy * vy;
    let t = L > 1e-9 ? ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    if (Math.hypot(a[0] + vx * t - p[0], a[1] + vy * t - p[1]) < 0.4) return false;
  }
  return true;
}

// 口的两端是否就是环上相邻的一条边（正常面一定成立）
function onRing(ring: V2[], m: { PL: V2; PR: V2 }): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) continue;
    const d1 = Math.hypot(a[0] - m.PL[0], a[1] - m.PL[1]) + Math.hypot(b[0] - m.PR[0], b[1] - m.PR[1]);
    const d2 = Math.hypot(a[0] - m.PR[0], a[1] - m.PR[1]) + Math.hypot(b[0] - m.PL[0], b[1] - m.PL[1]);
    if (Math.min(d1, d2) < 0.05) return true;
  }
  return false;
}

/**
 * 中分带中心线 + 半宽 → 一条闭合带（左行进、右行进反向回来）。
 *
 * 两端各 `TAPER` 米把半宽收到 0：两端是伸进路口的**鼻端**，会被后画的沥青
 * 盖掉；不收窄的话末端是一条平头，路口前会看到一块绿色方角。
 */
export function stripPoly(pts: V2[], half: number): V2[] | null {
  if (pts.length < 2 || !(half > 0.4)) return null;
  const TAPER = 6;
  const acc: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = acc[acc.length - 1];
  const left: V2[] = [];
  const right: V2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let tx = b[0] - a[0];
    let tz = b[1] - a[1];
    const l = Math.hypot(tx, tz) || 1;
    tx /= l;
    tz /= l;
    const ramp = Math.max(0, Math.min(1, acc[i] / TAPER, (total - acc[i]) / TAPER));
    const h = half * (0.15 + 0.85 * ramp);
    left.push([p[0] - tz * h, p[1] + tx * h]);
    right.push([p[0] + tz * h, p[1] - tx * h]);
  }
  const head = left[0];
  const tail = left[left.length - 1];
  if (Math.hypot(head[0] - tail[0], head[1] - tail[1]) < 0.6) return null;
  return ccw([...left, ...right.reverse()]);
}

/** 凸包（Andrew monotone chain），输入世界坐标 [x,z] */
function convexHull(pts: V2[]): V2[] {
  const p = pts.slice().sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  const cross = (o: V2, a: V2, b: V2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: V2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: V2[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** 点到多边形边界的最小距离（内部为正、外部也返回正数，配合 pointInPoly 用） */
function edgeDist(poly: V2[], p: V2): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const vx = b[0] - a[0];
    const vz = b[1] - a[1];
    const L = vx * vx + vz * vz;
    let t = L > 1e-9 ? ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / L : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(a[0] + vx * t - p[0], a[1] + vz * t - p[1]);
    if (d < best) best = d;
  }
  return best;
}

// 中心岛：整圆（顺带做逆时针，非零绕向填充才不会挖出洞）
function disc(center: [number, number], r: number): V2[] | null {
  if (!(r > 1.2)) return null;
  const n = Math.max(48, Math.ceil((Math.PI * 2 * r) / 1.2));
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r]);
  }
  return ccw(out);
}

function annulus(center: [number, number], radius: number, ringWidth: number): V2[] | null {  const [cx, cz] = center;
  const w = Math.max(3.2, ringWidth);
  const ro = radius + w / 2;
  const ri = Math.max(2, radius - w / 2);
  if (ro < 3) return null;
  const N = Math.max(64, Math.ceil((Math.PI * 2 * ro) / 1.0));
  const outer: V2[] = [];
  const inner: V2[] = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    outer.push([cx + Math.cos(a) * ro, cz + Math.sin(a) * ro]);
    inner.push([cx + Math.cos(a) * ri, cz + Math.sin(a) * ri]);
  }
  return ccw([...outer, ...inner.reverse()]);
}

export function segInBox(topo: Topo, segId: number, b: Box, pad = 0): boolean {
  const s = topo.segs[segId];
  if (!s) return false;
  for (const p of s.pts) if (inBoxPad(p, b, pad)) return true;
  return false;
}




