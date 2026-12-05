/**
 * road3 · 运行时绘制层
 *
 * 数据层可以是 v3 的 `RoadData3`（默认）或旧的 `RoadNetwork`（`?road=v1`）。
 * 这一层只接管"画"：把 `buildScene3` 的多边形按 chunk 矩形装配成网格，
 * 高程读数据层 token 的 `elev`（唯一权威）。
 */
import * as THREE from 'three';
import { buildTopo, type Topo } from './topo';
import { buildSites } from './sites';
import type { Site } from './sites';
import { roadTopology } from '../road/roadTopology';
import type { ChunkRect } from '../road/roadSpec';
import type { Geo } from '../geo';
import { refineSites } from './sites3';
import { narrowTwins } from './fit3';
import { mergeShort } from './merge-short';
import { clusterSites } from './cluster3';
import { computeTrims3, solveSite } from './junction3';
import { buildScene3, makeCache, stripPoly } from './scene3';
import type { SceneCache } from './scene3';
import { buildMedians } from './median3';
import { buildSceneMeshes, makeMats3 } from './render3';
import { buildVertical } from './vertical3';
import { ElevField } from './field3';
import type { Mats3 } from './render3';

export class Road3Layer {
  readonly group = new THREE.Group();
  private topo!: any;
  private sites!: Site[];
  private trims!: Map<number, number>;
  private clusterOf!: Int32Array | null;
  private cache!: SceneCache;
  /** v1 或 v3 数据层：只需要 tokens / sample / roundabouts 这一组查询。 */
  private roads!: any;
  private medianPolys!: number[][][];
  /** 路口内部段：面积由整块路口面覆盖，不能再生成 ribbon / 人行道 / 标线。 */
  private innerSegs = new Set<number>();
  private mats: Mats3;
  private chunks = new Map<string, THREE.Group>();
  private yOf!: (x: number, z: number) => number;
  /** way 号 → token（world.roads[i].i 与 Seg.way 同一套 OSM id） */
  private byWay = new Map<number, any[]>();

  private constructor(roads: any, mats: Mats3) {
    this.roads = roads;
    this.mats = mats;
    this.group.name = 'road3';
  }

  static async create(
    geo: Geo,
    roads: any,
    yOf: (x: number, z: number) => number,
    prebuiltTopo?: Topo
  ): Promise<Road3Layer> {
    const tp = roadTopology();
    if (!tp && !prebuiltTopo) throw new Error('road3: road-topology.json 未加载');
    const L = new Road3Layer(roads, makeMats3());
    L.yOf = yOf;
    for (const t of L.roads.tokens) {
      const w = t.src;
      if (w == null) continue;
      const arr = L.byWay.get(w);
      if (arr) arr.push(t);
      else L.byWay.set(w, [t]);
    }
    const yield0 = () => new Promise<void>((r) => setTimeout(r, 0));

    let t = performance.now();
    if (prebuiltTopo) {
      L.topo = prebuiltTopo;
    } else {
      L.topo = buildTopo(geo.world as any, tp as any);
      await yield0();

      mergeShort(L.topo, false);
      narrowTwins(L.topo);
      // v1 里大量高架/匝道没有 bridge 标签，只是 elev 高于地面（Props 当年用 t.fill>6 判）。
      // v3 必须同样处理：整条 elev 抬高 >2.5m 的 seg 按桥渲染，否则 scene3 会把它压回地面，
      // 桥面就只剩几个带 br 的碎片，车也上不去。
      let vias = 0;
      // seg.id 与 v3 token 的 id 一一对应（data3 里就是按 seg 建 token 的）。
      const byId = new Map<string, any>();
      for (const t of L.roads.tokens) byId.set(String(t.id), t);
      for (const seg of L.topo.segs as any[]) {
        if (seg.br || seg.tu || seg.ring || seg.len < 45) continue;
        const mid = seg.pts[Math.floor(seg.pts.length / 2)];
        const yv = L.selfWay(mid[0], mid[1], seg.way);
        if (yv === null) continue;
        if (yv - L.yOf(mid[0], mid[1]) > 2.5) {
          seg.br = true;
          // token 的 b 必须同步。`ElevField` 的"地面场"是按 `t.b` 排除桥的：
          // 只改 seg.br 会让这条高架仍留在地面场里，把桥下辅路整片吸到桥面高度
          // （同一位置两条路标高打架 = 玩家报的"道路高度不一致"）。
          const tk = byId.get(String(seg.id));
          if (tk) tk.b = 1;
          vias++;
        }
      }
      if (vias) console.info('[road3] 无 bridge 标签的高架段 ' + vias + ' 条 → 按桥渲染');
    }
    /**
     * 反向清理：OSM 把跨涵洞 / 排水沟的短段也标了 `bridge=yes`，桥面其实就贴着地面。
     *
     * 这类段按桥画会有两个后果（鼎湖互通 4 条匝道 16010/16013/16015/16018 实测
     * 桥面 6.8~8.3m、地形 6.78~8.04m，差 0.02~0.06m）：
     *   1. `skipBrTu` 跳过带体 → 路面**没有标线、没有人行道**，只剩一块裸沥青板；
     *   2. `buildBridge` 还会给它画侧梁和桥墩，看起来像一段悬空的桥。
     * 桥面贴地（< 1.2m）就降级成普通地面路，带体 / 标线 / 人行道照常画。
     */
    {
      const bySeg = new Map<string, any>();
      for (const t of L.roads.tokens) bySeg.set(String(t.id), t);
      /**
       * 地面参照不能用 `terrain.heightAt`：create() 阶段远处的地形瓦片还没加载，
       * heightAt 会回退到远景网格（或 0），判据随机通过/失败（16013 一会儿降一会儿不降）。
       * 改用"地面路高程场"——它只由 `b=0 && u=0` 的 token 建，与瓦片无关。
       */
      const G = new ElevField();
      for (const t of L.roads.tokens) G.addToken(t, (q: any) => !q.b && !q.u);
      let flat = 0;
      for (const seg of L.topo.segs as any[]) {
        if (!seg.br || seg.tu) continue;
        const tk = bySeg.get(String(seg.id));
        if (!tk || !tk.elev || tk.elev.length < 2) continue;
        const mid = seg.pts[Math.floor(seg.pts.length / 2)];
        // 取 token 上离 seg 中点最近的采样点：`elev[len>>1]` 对 2 点 token 取到的是**端点**，
        // 短桥的端点标高能差 1.5m，判据会漏（16015/16018 就是这么漏掉的）。
        let bi = 0;
        let bd = Infinity;
        for (let i = 0; i < tk.p.length; i++) {
          const d = Math.hypot(tk.p[i][0] - mid[0], tk.p[i][1] - mid[1]);
          if (d < bd) { bd = d; bi = i; }
        }
        const yv = tk.elev[Math.min(bi, tk.elev.length - 1)];
        const g = G.near(mid[0], mid[1], 3);
        if (!g || g.d > 25) continue; // 附近没有地面路可参照（跨江/跨谷），保留成桥
        if (yv - g.y >= 1.2) continue;
        seg.br = false;
        tk.b = 0;
        flat++;
      }
      if (flat) console.info('[road3] 桥面贴地的假桥 ' + flat + ' 条 → 降级为地面路');
    }
    L.sites = refineSites(buildSites(L.topo), L.topo) as unknown as Site[];
    L.innerSegs = new Set<number>();
    /**
     * 只排除 `junction` 的内部段 —— 它们确实由整块路口面（collar/ring）覆盖。
     *
     * `pass` / `deadend` 站没有路口面，内部段被跳过后就没人铺了：路面直接断成
     * 一块草地（东进大道→肇庆大道 交接点 4330/-9481 实测，车开在草上）。
     */
    for (const st of L.sites) {
      if (st.kind !== 'junction') continue;
      for (const id of st.inner) L.innerSegs.add(id);
    }
    await yield0();

    L.trims = computeTrims3(L.topo, L.sites);
    const cl = clusterSites(L.topo, L.sites);
    L.clusterOf = cl.of;
    L.cache = makeCache(L.sites);
    await yield0();

    L.medianPolys = [];
    for (const m of buildMedians(L.topo) as any[]) {
      const p = stripPoly(m.pts, m.half);
      if (p) L.medianPolys.push(p as any);
    }
    console.info(
      `[road3] ${L.sites.length} 站 / ${cl.count} 组 / 中分带 ${L.medianPolys.length} 条 · ${Math.round(performance.now() - t)}ms`
    );
    return L;
  }

  /** 某条 way 自己的路面标高（垂足插值，14m 内有效）。 */
  private selfWay(x: number, z: number, way: number): number | null {
    const arr = this.byWay.get(way);
    if (!arr) return null;
    let best = Infinity;
    let by: number | null = null;
    for (const t of arr) {
      const P = t.p;
      const E = t.elev;
      for (let i = 0; i + 1 < P.length; i++) {
        const ax = P[i][0], az = P[i][1];
        const dx = P[i + 1][0] - ax, dz = P[i + 1][1] - az;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-9) continue;
        let tt = ((x - ax) * dx + (z - az) * dz) / l2;
        tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
        const d = Math.hypot(x - (ax + dx * tt), z - (az + dz * tt));
        if (d < best) { best = d; by = E[i] + (E[i + 1] - E[i]) * tt; }
      }
    }
    return best < 14 ? by : null;
  }
  /** 与 v1 的 chunk 对齐：一个 rect 一次 buildScene3，结果缓存。 */
  buildChunk(rect: ChunkRect): THREE.Group | null {
    const key = `${rect.minX},${rect.minZ},${rect.maxX},${rect.maxZ}`;
    const hit = this.chunks.get(key);
    if (hit) return hit;
    const t = performance.now();
    const sc = buildScene3(
      this.topo,
      this.sites,
      this.trims,
      [rect.minX, rect.minZ, rect.maxX, rect.maxZ],
      { clusterOf: this.clusterOf ?? undefined, medianPolys: this.medianPolys as any, skipBrTu: true, innerSegs: this.innerSegs },
      this.cache
    );
    const tr = performance.now();
    const f = this.fields(rect);
    const msRas = performance.now() - tr;
    const tMesh = performance.now();
    const g = buildSceneMeshes(sc, f.yOf, this.mats, f.yOfHi);
    // 桥隧由 v3 自己画：纵断面 + 桥面板/梁肋/桥墩 + 洞口两帮/过梁。
    const vt = buildVertical(this.topo, rect, f.vert);
    if (vt) g.add(vt);
    const msMesh = performance.now() - tMesh;
    g.name = `road3@${key}`;
    this.chunks.set(key, g);
    if (this.chunks.size > 18) {
      const first = this.chunks.keys().next().value as string;
      const old = this.chunks.get(first);
      if (old) disposeGroup(old);
      this.chunks.delete(first);
    }
    if ((globalThis as any).ROAD3_LOG) {
      console.info(
        `[road3] chunk ${key} · ${Math.round(performance.now() - t)}ms` +
          `（场景 ${Math.round(sc.stats.ms)} / 栅格 ${Math.round(msRas)} / 装配 ${Math.round(msMesh)}）· ${sc.stats.road} 面`
      );
    }
    return g;
  }

  /** 调试：当前缓存块数。 */
  get size(): number {
    return this.chunks.size;
  }

  /**
   * QA：解算全图站点，返回面积/边长异常的几何（只读，不建 mesh）。
   *
   * 玩家截图里出现"几十米见方的斜切大板"时，靠猜机位太慢：直接按面积把
   * 可疑的 ring / collar / walk / gore 捞出来，再按坐标去拍。
   */
  debugScene(rect: ChunkRect) {
    return buildScene3(
      this.topo,
      this.sites,
      this.trims,
      [rect.minX, rect.minZ, rect.maxX, rect.maxZ],
      { clusterOf: this.clusterOf ?? undefined, medianPolys: this.medianPolys as any, skipBrTu: true, innerSegs: this.innerSegs },
      this.cache
    );
  }

  debugGeom(minArea = 800, minEdge = 45) {
    const area = (poly: number[][]) => {
      let a = 0;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
      }
      return Math.abs(a / 2);
    };
    const maxEdge = (poly: number[][]) => {
      let m = 0;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        m = Math.max(m, Math.hypot(poly[i][0] - poly[j][0], poly[i][1] - poly[j][1]));
      }
      return m;
    };
    const hit: any[] = [];
    for (const st of this.sites) {
      let g = this.cache.geom.get(st.i);
      if (!g) {
        g = solveSite(this.topo, st, this.trims);
        this.cache.geom.set(st.i, g);
      }
      const parts: [string, number[][]][] = [];
      if (g.ring) parts.push(['ring', g.ring]);
      for (const c of g.collars) parts.push(['collar', c]);
      for (const c of g.walk) parts.push(['walk', c]);
      for (const c of g.gore) parts.push(['gore', c]);
      for (const c of g.islands) parts.push(['island', c]);
      for (const [tag, poly] of parts) {
        const a = area(poly);
        const e = maxEdge(poly);
        if (a < minArea && e < minEdge) continue;
        let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
        for (const q of poly) {
          if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0];
          if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1];
        }
        hit.push({
          site: st.i, kind: st.kind, tag, n: poly.length,
          a: Math.round(a), e: Math.round(e),
          x: Math.round(st.cx), z: Math.round(st.cz),
          bb: [Math.round(x0), Math.round(z0), Math.round(x1), Math.round(z1)],
        });
      }
    }
    hit.sort((a, b) => b.a - a.a);
    return hit;
  }

  /**
   * 块内高程：两条连续场
   *   ground  只含地面 token（桥/隧排除）—— 路面、人行道、标线用它
   *   all     全量 —— 桥面净空判定用（"下面还有一条路/桥"）
   * 都是线段级线性插值，不再有 3m 栅格的台阶。
   */
  private fields(rect: ChunkRect): {
    yOf: (x: number, z: number) => number;
    yOfHi: (x: number, z: number) => number;
    vert: { ground: (x: number, z: number) => number; self: (x: number, z: number) => number | null;
    selfOfWay: (x: number, z: number, way: number) => number | null; near: (x: number, z: number, skipWay: number) => any; onRoad: (x: number, z: number) => boolean };
  } {
    const G = new ElevField();
    const A = new ElevField();
    for (const t of this.roads.tokens) {
      const bb = t.bb;
      if (bb && (bb[2] < rect.minX - 160 || bb[0] > rect.maxX + 160 || bb[3] < rect.minZ - 160 || bb[1] > rect.maxZ + 160)) continue;
      A.addToken(t, () => true);
      G.addToken(t, (q) => !q.b && !q.u);
    }
    const fallback = this.yOf;
    const groundAt = (x: number, z: number) => {
      const h = G.near(x, z, 3);
      return h ? h.y : fallback(x, z);
    };
    // 桥上路口：路口面/人行道/标线在桥面上时用桥面标高，否则会整块掉到桥下。
    // 隧道同理：洞底比地面低几米，不带 tu 分支的话洞内路面会被画到地面上，
    // 洞口就只剩一个悬空的箱体框。
    const yOfHi = (x: number, z: number) => {
      const h = A.near(x, z, 2);
      if (h && h.d < 6) {
        if (h.br && h.y - groundAt(x, z) > 1.2) return h.y;
        if (h.tu) return h.y;
      }
      /**
       * 地面路不许低于地形。
       *
       * `groundAt` 取的是"最近一条地面路"的标高。路口附近两条不同标高的路
       * 挨在一起时（东进大道 6.31 / 侧路 5.44，中心线相距 11m），带体靠外的那
       * 半幅会取到**邻路**的标高，整条带子被拉斜；插值后低于地形 0.2~0.4m，
       * 地形就从路面里穿出来 —— 玩家看到的是"沥青整片消失、只剩白色标线浮在草地上"
       * （5389/-10273 实测：三角形顶点 6.25 / 5.44 / 6.25，插值 5.76 < 地形 5.97）。
       *
       * 兜底按地形抬到 +0.02：路面可能因此有一道很浅的折痕，但绝不会被地形吃掉。
       * 桥（br）和隧道（tu）在上面的分支已经返回，不受影响。
       */
      const g = groundAt(x, z);
      const t = this.yOf(x, z);
      // 只兜"差一点点"的情况（< 0.8m）。差几米的是山区挖方路（纵断面本来就低于
      // DEM 十几米），硬抬会把路面顶成一道斜坡墙，交给地形/纵断面那套逻辑处理。
      return t > g && t - g < 0.8 ? t + 0.02 : g;
    };
    return {
      yOf: groundAt,
      yOfHi,
      vert: {
        ground: groundAt,
        selfOfWay: (x: number, z: number, way: number) => this.selfWay(x, z, way),
        self: (x: number, z: number) => {
          const h = A.near(x, z, 2);
          return h ? h.y : null;
        },
        near: (x: number, z: number, skipWay: number) => A.near(x, z, 3, skipWay),
        // 桥墩避让：v1 的 sample 已经把桥/隧按层分好了，直接用
        onRoad: (x: number, z: number) => { const h = this.roads.sample(x, z, groundAt(x, z) + 0.4); return !!(h.onRoad && !h.bridge && !h.tunnel); },
      },
    };
  }
}

/** 释放一个 chunk 的几何（材质共享，不能 dispose）。 */
function disposeGroup(g: THREE.Object3D): void {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) m.geometry?.dispose();
  });
}











