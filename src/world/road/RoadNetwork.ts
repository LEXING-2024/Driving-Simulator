import * as THREE from 'three';
import { Geo } from '../geo';
import { MeshBuilder, addRibbon, addOffsetStrip, addPolygon } from '../geom';
import type { Tokens, WorldFile } from '../types';
import { clamp, smoothstep } from '../../core/math';
import { specFor } from './bridgeSpec';
import { tunnelSpecFor } from './tunnel-specs';
import {
  JunctionCache,
  JUNCTION_BAKE_SCHEMA,
  JUNCTION_BAKE_VERSION,
  bakedToToken,
  junctionCacheKey,
  tokenToBaked,
  type BakedJunction,
  type JunctionBakeData,
  type JunctionBakeStore,
} from './RoadJunctionCache';
import { DefaultJunctionStore } from './RoadBakeStatic';
import {
  fitAlignment,
  fitBridge,
  fitTunnel,
  hardLimitProfile,
  relaxSlopes,
  roadSpec,
  robustGround,
  stationsOf,
  type Pin,
  type ProfileSpec,
  type TunnelKind,
} from './alignment';
import {
  CLASS_SPEED,
  CURB_H,
  ROAD_LIFT,
  UNDER_LIFT,
  WALK_LIFT,
  isVehicleTunnelClass,
  tunnelClearance,
  tunnelPortalRamp,
  shoulderWidthFor,
} from './roadSpec';
import type { ChunkRect, SurfaceHit } from './roadSpec';
import { RoadSurfaceIndex } from './roadSurface';
import { RoadJunctionIndex } from './roadJunctionIndex';
import { createRoadMaterial, type RoadMaterialSet } from './roadMaterial';
import { buildRoadChunkMeshes } from './roadChunkMesh';
import { cornerBezierSolids, cornerSolids } from './roadCornerGeometry';
import { arrowGlyph, emitCrosswalk } from './roadMarkings';
import { corridorPolygon, expandPad, padGuides, padMedianFills } from './roadPadGeometry';
import { districtAt as queryDistrict, pickSpawn as querySpawn } from './roadQueries';
import { emitRoundaboutGeometry } from './roadRoundabout';
import { loadRoadTopology, matchTopoRoundabout, mouthsFromEntries, topoNodeAt } from './roadTopology';
import { equalizeCorridorElevations } from './roadCorridors';
import { buildNodeHeights, type NodeHeightInfo } from './roadNodeHeights';
import { flattenJunctionHeights } from './roadJunctionFlatten';
import type {
  ApproachPocket,
  ApproachUse,
  CrosswalkBand,
  JunctionArm,
  JunctionInfo,
  Roundabout,
} from './roadTypes';
import {
  convexHull,
  lineIntersect,
  pointInPoly,
  polygonArea,
  polySelfIntersects,
  resamplePath,
} from './roadGeometry';
import { junctionFace } from './roadJunctionFace';

/**
 * 路口整板总开关。
 * 关闭后 buildChunk 不再绘制任何 junctionPlate —— 路口只剩各条 ribbon 自己的端头，
 * 不会再有 lanes:0（无车道线）的灰补面压在车道线上。用于确认「裸 ribbon」的接缝情况。
 * 板的数据仍会生成（`this.junctionPlates`），ribbon 裁剪（`clip`）不受影响，可随时改回 true。
 */
const PLATES_ENABLED = true;

/**
 * ribbon 裁到路口面边界。关闭后 ribbon 直接伸进路口中心、与节点面重叠。
 * **必须与 PLATES_ENABLED 联动**：只在「画了节点面」时才允许裁，
 * 否则裁掉的那截没人补，路网会断成一根根独立棒子（实测过）。
 */
const CLIP_TO_FACE = false;

/** 标线（斑马线/停止线/箭头/导向虚线）。新绘制方法验证期间关闭。 */
const MARKINGS_ENABLED = false;

/** 新绘制方法：用拓扑 legs 求并集面，替代凸包 plateOutline。 */
const TOPO_FACE = true;

// 道路规格是独立模块；这里 re-export，保持 Terrain / Props / Vehicle / Stream
// 现有的 `from './road/RoadNetwork'` 入口不变。
export {
  CURB_H,
  ROAD_LIFT,
  UNDER_LIFT,
  WALK_LIFT,
  shoulderWidthFor,
} from './roadSpec';
export type { ChunkRect, SurfaceHit } from './roadSpec';

/**
 * 沿右侧法线平移折线（米）。只给单向幅的路基垫层用：
 * 路肩只铺右侧以后，垫层要跟着右移，左侧才不会露出一条深色薄板。
 * 法线约定与 `geom.addRibbon` 一致：[−dz, dx]（行进方向右侧）。
 */
function offsetPath(pts: number[][], off: number): number[][] {
  if (!off) return pts;
  const n = pts.length;
  const out: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[Math.min(n - 1, i + 1)];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      out[i] = i > 0 ? out[i - 1] : [pts[i][0], pts[i][1]];
      continue;
    }
    out[i] = [pts[i][0] + (-dz / len) * off, pts[i][1] + (dx / len) * off];
  }
  return out;
}


export class RoadNetwork {
  geo: Geo;
  data: WorldFile;
  tokens: Tokens[] = [];
  private surface: RoadSurfaceIndex;
  private nodeWidth = new Map<number, number>();
  connections = new Map<number, { token: Tokens; dir: 1 | -1 }[]>();
  private tokenByIndex: Tokens[] = [];
  /** buildSlipLanes 追加专用道之前的 token 数；缓存里 junctionInfo 的 tokenIndex 只指向这一段。 */
  private baseTokenCount = 0;
  /** buildElevations 算出的稳健路基（深路堑收边要在 finalizeProfiles 之后再兜一次，复用同一份）。 */
  private elevGround: Map<Tokens, number[]> | null = null;
  roadMesh!: THREE.Mesh;
  underMesh!: THREE.Mesh;
  markMesh!: THREE.Mesh;
  /**
   * 非路面区域的“可见地面”采样（World 注入 Terrain.heightAt）。
   * 缺省回退原始 DEM —— 但那样车会在视觉上平坦的地面里上下起伏。
   */
  groundSampler: ((x: number, z: number) => number) | null = null;
  /** 道路可视分块容器：所有道路网格按玩家位置按需创建/销毁。 */
  readonly group = new THREE.Group();
  /**
   * v3 外观层（`src/world/road3/`）。装上之后 `buildChunk` 整个交给它，
   * 数据/物理（token、sample、碰撞、道具、地形）仍走本类，不受影响。
   * 由 `World` 在 boot 时按 `?road3=1` 注入。
   */
  road3: { buildChunk(rect: ChunkRect): THREE.Group | null } | null = null;
  private mats?: RoadMaterialSet;
  private junctionInfo = new Map<number, JunctionInfo>();
  /** 拓扑 pairs 合并掉的双幅假腿数（诊断用）。 */
  private topoPairsMerged = 0;
  /** 路口编号网格与按位置查询；与 junctionInfo 共享同一份 Map 引用。 */
  private junctions: RoadJunctionIndex;
  /** 斑马线“行人上下文”网格：footway 点和建筑中心点，只在首次建路口时填一次。 */
  private walkGrid?: Map<string, number[]>;
  private buildingGrid?: Map<string, number[]>;
  private contextCell = 50;
  /** 20–30m 内、同一层的 OSM 节点先并成“路口群”，供统一收线/铺装使用。 */
  private junctionClusters = new Map<number, { x: number; z: number; y: number; radius: number; members: number[] }>();
  /** 大路口群内部短连接：只用于把成员铺面之间的缝隙补成连续走廊，不参与外圈进口。 */
  private groupLinks = new Map<number, Tokens[]>();
  /** 已生成进口口袋的 arm key（见 armKey）与几何。 */
  private pocketPlans = new Map<string, ApproachPocket>();
  /** buildApproachPockets 追加的 token；不写入路口缓存，启动时按几何重算。 */
  private pocketTokens: Tokens[] = [];
  /** 已有右转专用道的路口：同一进口不要再叠右转口袋。 */
  private slipInfoIds = new Set<number>();
  /** 诊断计数：jy 掉到 1m 以下（被判成"上下两层"取了低层）的路口数。 */
  private lowJunction = 0;
  /** 诊断计数：路口内被剔除的短地面接驳段（悬空深色窄板 / 黑楔子）。 */
  private droppedPathLink = 0;
  private clusterIdOf = new Map<number, number>();
  /** OSM 常把十字路口放在一条 way 的中间而不打断它：节点在 token 内部，不在 connections 里。
   *  这份索引把“节点正好落在某条 token 的中间顶点上”的情况也找出来，否则该方向没有斑马线/停止线，
   *  路口看起来只有两条腿有渠化。 */
  private throughAt = new Map<number, { t: Tokens }[]>();
  /** 运行时识别出的中央分隔带掉头弧（供进口导向箭头判断「内侧车道是否可掉头」）。 */
  private uturns: Tokens[] = [];
  /** 运行时识别出的环岛（同一座环岛的多条 OSM fragment 合并）。 */
  roundabouts: Roundabout[] = [];

  constructor(geo: Geo, cached?: JunctionBakeData) {
    this.geo = geo;
    this.data = geo.world;
    this.junctions = new RoadJunctionIndex(this.junctionInfo, geo);
    this.surface = new RoadSurfaceIndex(geo, {
      groundY: () => this.groundSampler,
      junctionLift: (x, z, tokenId) => this.junctions.liftAt(x, z, tokenId),
    });
    const t0 = performance.now();
    const mark = (label: string) => console.info(`[roads] ${label} ${Math.round(performance.now() - t0)}ms`);
    const restored =
      !!cached &&
      Array.isArray(cached.baseTokens) &&
      cached.baseTokens.length > 0 &&
      cached.baseTokens.length === cached.tokenCount;
    if (restored) {
      // 热启动：token 几何、重采样、纵断面、环岛/隧道派生字段都在缓存里，
      // 不再重算 54k 条路的几何与高程；只重建便宜的 adjacency 和渲染几何。
      this.tokens = cached!.baseTokens.map(bakedToToken);
      this.baseTokenCount = this.tokens.length;
      this.uturns = this.tokens.filter((t) => t.uturn);
      this.roundabouts = cached!.roundabouts.map((rb) => ({
        ...rb,
        mouths: rb.mouths?.map((m) => ({ ...m })),
      }));
      this.tokenByIndex = [];
      for (const t of this.tokens) {
        const i = t.src;
        if (i != null && Number.isFinite(i) && !this.tokenByIndex[i]) this.tokenByIndex[i] = t;
      }
      console.info(`[roads] 恢复 token 缓存：${this.tokens.length} 条 / ${this.roundabouts.length} 座环岛`);
      mark('tokens');
      mark('resample');
      mark('elevations');
    } else {
      if (cached) console.warn('[roads] token 缓存不完整，回退完整构建');
      this.buildTokens();
      this.dedupeTokens();
      // 同向重复映射要在减半之前剔掉：两条 14.6m 全宽叠在 3m 内时，
      // 先减半只会把其中一条变成 7.3m，另一条还是 14.6m，重叠照旧（T1）。
      this.dropParallelDuplicates();
      this.splitSharedWidthRoads();
      // 同名全宽双线：OSM 把同一条街的两个方向各画了一条 14.6m 全宽 way，中心线只差 3~6m。
      // 减半判据（20/80 分位）会因为两端分开而整条拒绝，结果两条全宽直接叠在一起。
      // 这里只处理「两幅都是 ≥10m 的多车道、同层、同名」的叠合对：各砍一半 → 合成一条 4 车道。
      this.splitOverlappingTwins();
      this.dedupeCoincidentTokens();
      this.mergeOverlappingCarriageways();
      // 合并把对向幅并成一条后，被砍半的那条可能已经没有对幅了，量一下再还原。
      this.restoreOrphanHalves();
      mark('tokens');
      this.resampleTokens(10);
      this.splitAtNodes();
      this.buildThroughIndex();
      this.alignJoints();
      this.relaxTokens();
      this.smoothTokens();
      this.curveUturnLinks();
      this.uturns = this.tokens.filter((t) => t.uturn);
      mark('resample');
      this.buildElevations();
      this.buildCorridors();
      this.alignParallelBridgeDecks();
      this.relieveBridgeApproachGrades();
      this.finalizeProfiles();
      // 全局限坡会按 hardMax 把抬起来的路段重新压回地里（山区盘山路一开始就是
      // 这样被留在山肚子里的），所以收口必须在它之后再兜一次；此时路口统一/
      // 拉平还没跑，端点被抬起也不会和相邻道路打架。
      this.closeDeepCuts(this.elevGround, '收口');
      this.elevGround = null;
      // 密采样 token 的单点“针尖”要在这里收口：baseTokens 是在上面这行之后拍快照的，
      // 放到 buildSurface 之后改就进不了 bake（qa 读的正是 baseTokens）。
      this.limitLocalSpikes();
      mark('elevations');
    }
    this.buildConnections();
    this.repairShortSteps();
    this.baseTokenCount = this.tokens.length;
    if (restored) {
      this.applyJunctionBake(cached!);
      // 缓存里只有 12m 内的普通簇；大路口群（罗隐路×东进大道辅路这种
      // 20~45m 短 token 连成的闭合环）必须在恢复后重新识别，
      // 否则热启动会退回“四个节点各铺一块板、各画一圈白条”的旧样子。
      this.buildLargeJunctionGroups();
      // 缓存里不保存 groupLinks（内部短 token 的走廊）；从成员节点和
      // token 的起止节点重建，否则第二次热启动后大路口中间会出现断缝。
      this.rebuildGroupLinks();
      this.addSyntheticCorridors();
    } else {
      // 各进口在路口处必须同一标高：在 buildJunctionInfo 取「最高进口」之前先拉平，
      // 否则 jy 只由最高的那条腿决定，其余腿在路口边缘低 1~6m，铺装接缝直接露台阶。
      // 必须在 buildConnections 之后（依赖 connections）、buildJunctionInfo 之前。
      this.unifyJunctionElevations();
      // 路口统一标高只处理地面臂（arms 过滤掉了桥/隧），桥头会被留在地面臂之上
      // 1~2m —— 东柯大道桥端实测 10.90 对 9.09。这里把桥头再焊一次。
      this.weldBridgeEnds();
      this.buildJunctionInfo();
      if (this.lowJunction) console.warn(`[junc-low] 共 ${this.lowJunction} 个路口 jy 掉到 1m 以下`);
      this.buildJunctionClusters();
      this.buildLargeJunctionGroups();
      this.flattenJunctions();
      // 路口拉平同样跳过桥/隧，最后一个能改标高的环节，焊完才不会被改回去。
      this.weldBridgeEnds();
      this.buildSlipLanes();
    }
    // 路口统一/拉平/桥头焊接之后仍可能因为“按 30~42m 平滑窗抬升”在窗口边缘留下
    // 几米的短坡，这里在出几何之前只做局部台阶扩散（不整体重限坡，避免改走进口标高）。
    this.finalizeProfiles(true);
    // 最后一个能改山岭洞门标高的 pass：桥面/引道/路口收口都已完成，
    // 这里把“隧道端—对接臂端”的残余高差焊掉。热启动直接用 bake 结果，不能重焊。
    if (!restored) this.weldTunnelPortals();
    mark('junctions');
    this.buildSurface();
    // 进口口袋要在 surface 之后：它要用真实 segs 判断“这一侧有没有别的车行道”，
    // 追加 token 后再补一次 seg 索引，车辆才能压上去。
    this.buildApproachPockets();
    for (const t of this.pocketTokens) this.indexTokenSurface(t);
    // 口袋会在进口处插点并重写 elev（但不补纵断面），是最后一批“≤8m 内 2m 跳变”
    // 的来源（实测 14 处，全部落在 trunk 进口）。这里再收一次局部台阶，
    // 只摊平窗口内部、两端不动，不会把路口进口标高改走。
    this.finalizeProfiles(true);
    // 最后一道：路口拉平 / 整板之后仍会有单点“针尖”被重新造出来（实测 33662 的
    // 7.2m/2.2m），这里再摊平一次。bake 导出的 baseTokens 持有的是同一批对象，
    // 这一步的改动会一起写进 road-bake.json.gz。
    this.limitLocalSpikes();
    // 整板的标高要采真实路面（this.sample 依赖 buildSurface 建好的 segs/grid），
    // 所以这两步必须排在 buildSurface 之后。
    this.snapGroundPaths();
    if (restored) this.rebuildPadCells();
    else this.buildJunctionPlates();
    mark('surface');
    this.ensureMaterials();
    mark('materials');
  }

  /**
   * 唯一入口：优先读磁盘里的路口缓存；没有/版本不符就完整构建一次并写回。
   *
   * @param options.store       可替换的缓存后端（默认先读构建期 bake，再读 IndexedDB）
   * @param options.forceRebuild 跳过读取，强制重算并覆盖缓存（改了几何代码但
   *                             源码指纹没覆盖到、或怀疑缓存坏了时用）
   */
  static async create(
    geo: Geo,
    options: { store?: JunctionBakeStore; forceRebuild?: boolean } = {}
  ): Promise<RoadNetwork> {
    // 拓扑实体必须在 buildRoundabouts 之前就绪：bake 导出页直接调 create，
    // 不经过 World.build，所以加载放这里而不是 World。
    await loadRoadTopology();
    const store = options.store ?? DefaultJunctionStore;
    // 在构造前固定 key：构造过程会往 geo.world.junctions 追加合成路口群，
    // 构造后再算 key 会和下次启动时不一致。
    const cacheKey = junctionCacheKey(geo);
    const cached = options.forceRebuild ? null : await store.load(geo, cacheKey);
    if (cached) {
      try {
        console.info('[roads] 使用磁盘路口缓存，跳过路口计算');
        return new RoadNetwork(geo, cached);
      } catch (err) {
        console.warn('[roads] 路口缓存应用失败，回退完整构建', err);
      }
    } else {
      console.info(
        options.forceRebuild ? '[roads] 强制重建路口缓存' : '[roads] 无路口缓存，本次完整计算并写盘'
      );
    }
    const net = new RoadNetwork(geo);
    // 首次构建的缓存可能很大（全量 token + 路口），不要在 World.build 期间序列化：
    // 那会跟 props/nature 抢主线程，把“到首页”硬生生拖长几十秒。
    // 等 main.ts 发出 realdrive:ready（菜单真正可交互）后再空闲写盘。
    const bake = () => {
      try {
        const data = net.exportJunctionBake();
        void store
          .save(geo, data, cacheKey)
          .then(() => console.info('[roads] 路网缓存已写入磁盘'))
          .catch((err) => console.warn('[roads] 路网缓存保存失败（不影响本次运行）', err));
      } catch (err) {
        console.warn('[roads] 路网缓存序列化失败（不影响本次运行）', err);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('realdrive:ready', () => setTimeout(bake, 1500), { once: true });
    } else {
      setTimeout(bake, 0);
    }
    return net;
  }

  /** 清空默认缓存后端；换成自定义 store 时传自己的 store。 */
  static async clearCache(store: JunctionBakeStore = JunctionCache): Promise<void> {
    await store.clear();
    console.info('[roads] 路口缓存已清空');
  }

  /** 取 token 对应的源 OSM way（拆分后的各段仍指向同一条）。 */
  private defOf(t: Tokens) {
    const i = t.src ?? Number(t.id);
    return Number.isFinite(i) ? this.data.roads[i] : undefined;
  }

  /** 调试/QA 读取完整 token 列表；运行时不要遍历它做逐帧查询。 */
  get tokenList() {
    return this.tokens;
  }

  getJunction(id: number) {
    return this.junctionInfo.get(id);
  }

  /** 导出“路口阶段”的最终结果。只含纯数据，不含 Three.js 对象。 */
  exportJunctionBake(): JunctionBakeData {
    const index = new Map<Tokens, number>();
    for (let i = 0; i < this.tokens.length; i++) index.set(this.tokens[i], i);
    const junctions: BakedJunction[] = [];
    for (const j of this.junctionInfo.values()) {
      if (j.id == null) continue;
      junctions.push({
        id: j.id,
        x: j.x,
        z: j.z,
        radius: j.radius,
        y: j.y,
        tokens: [...j.tokens],
        outside: j.outside.map((o) => {
          const { t, ...rest } = o;
          return { ...rest, tokenIndex: t ? (index.get(t) ?? -1) : -1 };
        }),
        corners: j.corners,
        solids: j.solids,
        suppress: j.suppress,
        median: j.median,
        kind: j.kind,
        markReach: j.markReach,
        synthetic: j.synthetic,
        fakeCrossing: j.fakeCrossing,
        noCrosswalk: j.noCrosswalk,
      });
    }
    return {
      schema: JUNCTION_BAKE_SCHEMA,
      version: JUNCTION_BAKE_VERSION,
      tokenCount: this.baseTokenCount,
      baseTokens: this.tokens.slice(0, this.baseTokenCount).map(tokenToBaked),
      junctions,
      clusters: [...this.junctionClusters.entries()].map(([id, c]) => ({ id, ...c })),
      clusterIdOf: [...this.clusterIdOf.entries()],
      plates: this.junctionPlates.map((p) => ({ ...p })),
      roundabouts: this.roundabouts.map((rb) => ({
        ...rb,
        mouths: rb.mouths?.map((m) => ({ ...m })),
      })),
      slipTokens: this.tokens
        .slice(this.baseTokenCount)
        .filter((t) => !t.id.startsWith('pocket-'))
        .map(tokenToBaked),
      slipIslands: this.slipIslands.map((s) => ({ p: s.p, y: s.y, outer: s.outer, inner: s.inner })),
      slipWalks: this.slipWalks.map((s) => ({ p: s.p, e: s.e.slice() })),
      slipArrows: this.slipArrows.map((s) => ({ ...s })),
    };
  }

  /** 把缓存应用回当前 token 数组；token 顺序必须与烘焙时一致。 */
  private applyJunctionBake(cached: JunctionBakeData) {
    if (cached.tokenCount !== this.baseTokenCount) {
      throw new Error(`路口缓存 token 数不符：${cached.tokenCount} != ${this.baseTokenCount}`);
    }
    console.info(
      `[roads] 应用路口缓存：${cached.junctions.length} 个路口 / ${cached.plates.length} 块整板 / ` +
        `${cached.slipTokens.length} 条专用道`
    );
    for (const b of cached.slipTokens) this.tokens.push(bakedToToken(b));

    this.junctionInfo.clear();
    for (const j of cached.junctions) {
      if (j.id == null) continue;
      const outside = j.outside.map((o) => {
        const { tokenIndex, ...rest } = o;
        return { ...rest, t: tokenIndex >= 0 ? this.tokens[tokenIndex] : undefined };
      });
      this.junctionInfo.set(j.id, {
        id: j.id,
        x: j.x,
        z: j.z,
        radius: j.radius,
        y: j.y,
        tokens: new Set(j.tokens),
        outside,
        corners: j.corners,
        solids: j.solids,
        suppress: j.suppress,
        median: j.median,
        kind: j.kind,
        markReach: j.markReach,
        synthetic: j.synthetic,
        fakeCrossing: j.fakeCrossing,
        noCrosswalk: j.noCrosswalk,
      });
    }
    this.junctions.rebuild();
    this.junctionClusters = new Map(
      cached.clusters.map((c) => [c.id, { x: c.x, z: c.z, y: c.y, radius: c.radius, members: c.members }])
    );
    this.clusterIdOf = new Map(cached.clusterIdOf);
    // 合成群/大路口群的板不能直接信任缓存：群成员可能变了，走廊长度也随 token 改。
    // 这里只丢掉负 id 的合成板；成员节点自己的正 id 板保留，随后只补走廊。
    this.junctionPlates = cached.plates.filter((p) => (p.id ?? 0) >= 0).map((p) => ({ ...p }));
    this.slipIslands = cached.slipIslands.map((s) => ({ p: s.p, y: s.y, outer: s.outer, inner: s.inner }));
    this.slipWalks = cached.slipWalks.map((s) => ({ p: s.p, e: s.e.slice() }));
    this.slipArrows = cached.slipArrows.map((s) => ({ ...s }));
  }


  private rebuildPadCells() {
    this.padCells.clear();
    const cell = 60;
    for (let i = 0; i < this.junctionPlates.length; i++) {
      const pl = this.junctionPlates[i];
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const [x, z] of pl.p) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      }
      const gx0 = Math.floor(x0 / cell), gx1 = Math.floor(x1 / cell);
      const gz0 = Math.floor(z0 / cell), gz1 = Math.floor(z1 / cell);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          let arr = this.padCells.get(key);
          if (arr) arr.push(i);
          else this.padCells.set(key, [i]);
        }
      }
    }
  }

  private buildTokens() {
    for (const r of this.data.roads) {
      if (r.x.length < 2) continue;
      const pts = r.x;
      let len = 0;
      const dist: number[] = [0];
      for (let i = 1; i < pts.length; i++) {
        len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        dist.push(len);
      }
      if (len < 1.5) continue;
      const width = clamp(r.w, 0.8, 46);
      const token: Tokens = {
        id: String(r.i),
        n: r.n,
        p: pts,
        w: width,
        b: r.b,
        u: r.u,
        o: r.o,
        l: r.l,
        c: r.c,
        src: r.i,
        sNode: r.id[0] ?? null,
        eNode: r.id[r.id.length - 1] ?? null,
        layer: r.y ?? 0,
        d: dist[dist.length - 1],
        laneW: width / Math.max(1, r.l),
        elev: [],
        maxHalf: 0,
        ra: r.r || 0,
      };
      token.maxHalf = width / 2;
      token.elev = new Array(pts.length).fill(0);
      this.tokens.push(token);
      this.tokenByIndex[r.i] = token;
      for (const node of [r.id[0], r.id[r.id.length - 1]]) {
        if (node == null) continue;
        this.nodeWidth.set(node, Math.max(this.nodeWidth.get(node) || 0, width / 2));
      }
    }
    // 分块包围盒：折线加密后点数多，逐块重算太贵，这里一次算好。
    for (const t of this.tokens) {
      let minX = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxZ = -Infinity;
      for (const p of t.p) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minZ) minZ = p[1];
        if (p[1] > maxZ) maxZ = p[1];
      }
      t.bb = [minX, minZ, maxX, maxZ];
    }
  }

  /** 长直线加密采样，避免线性高程插值偏离地形 */
  /**
   * OSM 里同一段路常被重复映射：主路 + 无名副本 + link，端点相同、中心线完全重合
   * （实测 id4 环岛旁 3326 四莲公路 / 3327 广封线 / 3325 三者距离 0.00m）。
   * 这些副本宽度还不一样，一起铺出来会在同一高度 z-fighting，宽的那条把窄条的
   * 车道线整片盖住，并露出硬直的楔形边——看起来就是“路硬生生糊上去”。
   *
   * 按首尾 OSM 节点分组，再逐点比对中心线；真正重合（最大偏差 ≤1.6m）的只保留
   * 最宽、有路名、点数最多的那一条。
   */
  private dedupeTokens() {
    const groups = new Map<string, Tokens[]>();
    for (const t of this.tokens) {
      if (t.id.length < 2) continue;
      const a = t.id[0], b = t.id[t.id.length - 1];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const list = groups.get(key);
      if (list) list.push(t);
      else groups.set(key, [t]);
    }
    const drop = new Set<Tokens>();
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      list.sort((x, y) => (y.w - x.w) || ((y.n ? 1 : 0) - (x.n ? 1 : 0)) || (y.p.length - x.p.length));
      const keep: Tokens[] = [];
      for (const t of list) {
        let dup = false;
        for (const k of keep) {
          let maxd = 0;
          for (const p of t.p) {
            let md = 1e9;
            for (const q of k.p) {
              const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
              if (d < md) md = d;
              if (md < 0.8) break;
            }
            if (md > maxd) maxd = md;
            if (maxd > 1.6) break;
          }
          if (maxd <= 1.6) { dup = true; break; }
        }
        if (dup) drop.add(t);
        else keep.push(t);
      }
    }
    if (drop.size) {
      this.tokens = this.tokens.filter((t) => !drop.has(t));
      console.info(`[roads] 去掉 ${drop.size} 条重合道路`);
    }
  }

  /**
   * 同名双向分幅路：OSM 把一条马路的两个方向拆成两条 way，但两条 way 的 width
   * 往往都写着整条路的总宽。实测 id4 旁“广封线”1149/1150 各 14.6m、中心线只隔
   * 10.87m，铺出来直接叠在一起，糊成一整块没有标线的黑斑。
   * 这里把并排、同名、同宽、间距远小于两倍半宽的两条各按半幅处理（车道数同时减半）。
   */
  private splitSharedWidthRoads() {
    const byName = new Map<string, Tokens[]>();
    for (const t of this.tokens) {
      if (t.w < 12 || t.b || t.u || t.ra) continue;
      if (!/^(motorway|trunk|primary|secondary|tertiary|unclassified)$/.test(t.c)) continue;
      // 无名路段也要处理：OSM 里同一条干路的两幅常常一条有名、一条没名（或两条都没名），
      // 只按名字配对时它们各按 14.6m 全宽铺，中心线只隔 10.9m，叠出一块 25m 宽、
      // 没有标线的黑板（id4 西侧 9 点方向那块）。无名按等级分组，靠其余几何条件判。
      const key = t.n || `@${t.c}`;
      const list = byName.get(key);
      if (list) list.push(t);
      else byName.set(key, [t]);
    }
    const halved = new Set<Tokens>();
    for (const list of byName.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const A = list[i], B = list[j];
          if (halved.has(A) || halved.has(B)) continue;
          if (Math.abs(A.w - B.w) > 2.5 || A.p.length < 2 || B.p.length < 2) continue;
          // 两条对向幅长度接近；长度差一倍以上的多半是主路 + 平行辅道，不能各减半。
          if (Math.abs(A.d - B.d) > Math.max(80, 0.45 * Math.max(A.d, B.d))) continue;
          // 用整条路的弦向量判平行：OSM 长路的头两个节点常常只是一小段弯头，
          // 拿首段方向会把真正并排的两幅判成不平行（实测 2574/2482 就是这样漏掉的）。
          let ax = A.p[A.p.length - 1][0] - A.p[0][0], az = A.p[A.p.length - 1][1] - A.p[0][1];
          let bx = B.p[B.p.length - 1][0] - B.p[0][0], bz = B.p[B.p.length - 1][1] - B.p[0][1];
          const al = Math.hypot(ax, az) || 1, bl = Math.hypot(bx, bz) || 1;
          ax /= al; az /= al; bx /= bl; bz /= bl;
          if (Math.abs(ax * bx + az * bz) < 0.86) continue;      // 必须近似平行
          // 只取“最近点对”会误判：两条幅常常在同一处汇入路口，最近点对落在端头，
          // 位移方向与走向平行，lat≈0 就被当成首尾相接，整条 30m 黑板留下来。
          // 改成沿 A 均匀取点、量到 B 折线的垂距，取中位数。
          const segDist = (px: number, pz: number, q: number[][]) => {
            let best = 1e9;
            for (let k = 0; k < q.length - 1; k++) {
              const ux = q[k + 1][0] - q[k][0], uz = q[k + 1][1] - q[k][1];
              const l2 = ux * ux + uz * uz || 1;
              let tt = ((px - q[k][0]) * ux + (pz - q[k][1]) * uz) / l2;
              tt = clamp(tt, 0, 1);
              const d = Math.hypot(px - (q[k][0] + ux * tt), pz - (q[k][1] + uz * tt));
              if (d < best) best = d;
            }
            return best;
          };
          // 两个方向各取 10 个采样点，用 20/80 分位判「整段都并排」：
          // 旧写法只看 A→B 的中位距，一条长 way 只要中段贴着就被整条减半，
          // 两端分开 15~21m 的那一段就成了孤零零的 2 车道（实测 27 条主干路，
          // 四莲公路/永安大道/迎宾路/商业大道全在内）。
          const dsAB: number[] = [];
          const dsBA: number[] = [];
          for (let k = 0; k <= 10; k++) {
            const ia = Math.round((k / 10) * (A.p.length - 1));
            dsAB.push(segDist(A.p[ia][0], A.p[ia][1], B.p));
            const ib = Math.round((k / 10) * (B.p.length - 1));
            dsBA.push(segDist(B.p[ib][0], B.p[ib][1], A.p));
          }
          dsAB.sort((p, q) => p - q);
          dsBA.sort((p, q) => p - q);
          const q20 = (a: number[]) => a[Math.floor((a.length - 1) * 0.2)];
          const q80 = (a: number[]) => a[Math.floor((a.length - 1) * 0.8)];
          // 并排的两幅必须真的叠在一起才算“同一条街的两幅被写了全宽”：中心线间距要小于
          // 两幅半宽之和（再留 1m 余量）。超过就是两条各自独立的分离式车行道，不能减半。
          // 反例（2026-12-03 用户报“东进大道只有 2 车道”）：东进大道 7666/9094、12891/13191
          // 两幅各 14.6m/4 车道、中心线相距 20~24m（中间 7m 中央绿化带），属于真·单向四车道。
          // 旧写法把 o=1 的允许间距放宽到半宽和 +9m，实测全图 3947 条 token（占 7%，
          // 迎宾大道/商业大道/工业大道这些主干路全在内）被砍成 7.3m/2 车道。
          // 不再要求“两端走向相反”：OSM way 的节点顺序与单行方向无关。
          const maxGap = (A.w + B.w) / 2 - 1;
          // 20 分位 <4 = 首尾相接（同一条路的两段），不是并排；80 分位超 maxGap = 至少有
          // 一段分开，整条减半会在那一段造出假 2 车道。
          if (q20(dsAB) < 4 || q20(dsBA) < 4) continue;
          if (q80(dsAB) > maxGap || q80(dsBA) > maxGap) continue;
          // 已经是半幅（l<3）的不再砍第二次：14.6/2 → 7.3/1 会造出 laneW 7.28 的假断面（S1）。
          if (A.l < 3 || B.l < 3) continue;
          for (const t of [A, B]) {
            t.w = Math.max(6.2, t.w / 2);
            t.l = Math.max(1, Math.round(t.l / 2));
            halved.add(t);
          }
        }
      }
    }
    if (halved.size) console.info(`[roads] ${halved.size} 条对向车道按半幅宽处理`);
  }

  /**
   * 同名全宽双线减半。
   *
   * `splitSharedWidthRoads` 用 20/80 分位判整条 way：只要两端有一处分得比半宽和还远
   * 就整条拒绝，免得把真·分离式主干路（两幅各 14.6、中距 18~21m）砍成假 2 车道。
   * 但反过来也有另一种数据：同一条街两个方向各画了一条 14.6m 全宽 way，中心线只差
   * 3~6m —— 两条路面直接叠在一起，20/80 分位会判“两端分开”而放过（实测 T1 的
   * 吉庆大道 11974/8965、永利大道 13920/13921、幸福路 4824/4825）。
   *
   * 这里只收「两幅都 ≥10m 的多车道、同层、同名（或一方无名）」的叠合对：
   * 各砍一半，等于把两条全宽双线还原成一条 4 车道。窄于 10m 的（匝道、支路）
   * 不动 —— 分流鼻端主线与匝道共用铺装是真实拓扑，不是重复。
   */
  private splitOverlappingTwins() {
    const cell = 48;
    const grid = new Map<string, Set<Tokens>>();
    for (const t of this.tokens) {
      if (t.p.length < 2 || t.ra || t.b || t.u) continue;
      if (t.w < 10) continue;
      const step = Math.max(1, Math.floor(t.p.length / 12));
      for (let i = 0; i < t.p.length; i += step) {
        const k = `${Math.floor(t.p[i][0] / cell)},${Math.floor(t.p[i][1] / cell)}`;
        let s = grid.get(k);
        if (!s) grid.set(k, (s = new Set()));
        s.add(t);
      }
    }
    const done = new Set<Tokens>();
    let fixed = 0;
    for (const A of this.tokens) {
      if (A.w < 10 || done.has(A) || A.ra || A.b || A.u || A.p.length < 2) continue;
      const cands = new Set<Tokens>();
      const step = Math.max(1, Math.floor(A.p.length / 12));
      for (let i = 0; i < A.p.length; i += step) {
        const gx = Math.floor(A.p[i][0] / cell), gz = Math.floor(A.p[i][1] / cell);
        for (let ax = gx - 1; ax <= gx + 1; ax++) {
          for (let az = gz - 1; az <= gz + 1; az++) {
            const s = grid.get(`${ax},${az}`);
            if (s) for (const b of s) if (b !== A) cands.add(b);
          }
        }
      }
      for (const B of cands) {
        if (done.has(B) || B.w < 10 || B.ra || B.b || B.u) continue;
        // 已经减半过的（l=2）不再减第二次，否则 14.6/2 会变成 7.3/1（S1 laneW 7.28）。
        if (A.l < 3 || B.l < 3) continue;
        if (A.n && B.n && A.n !== B.n) continue;
        if ((A.layer ?? 0) !== (B.layer ?? 0)) continue;
        if (Math.abs(A.w - B.w) > 2) continue;
        // 同向、反向都收：同向两条 14.6m 完全叠在一起（吉庆大道 11975/9162）时，
        // 各砍一半至少把“26m 宽的双层沥青”还原成一条 14.6m 的 4 车道；
        // 反向双幅（幸福路 4824/4825）同样是各画全宽。
        const gap = (A.w + B.w) / 2 - 1;
        // 取 A 的 7 个采样点量到 B 的中位距：落在 [2, gap] 才算并排叠合。
        const ds: number[] = [];
        for (let k = 1; k <= 7; k++) {
          const p = A.p[Math.round((k / 8) * (A.p.length - 1))];
          ds.push(this.nearestOnToken(B, p[0], p[1]).d);
        }
        ds.sort((x, y) => x - y);
        const med = ds[3];
        if (med < 2 || med > Math.min(gap, 6.5)) continue;
        for (const t of [A, B]) {
          t.w = Math.max(6.2, t.w / 2);
          t.l = Math.max(1, Math.round(t.l / 2));
          t.laneW = t.w / Math.max(1, t.l);
          t.maxHalf = t.w / 2;
          done.add(t);
        }
        fixed++;
        break;
      }
    }
    if (fixed) console.info(`[roads] 同名全宽双线减半 ${fixed} 对`);
  }

  /**
   * 几何去重：OSM 里同一段路会以不同 way 身份重复出现（首尾节点不同，所以按端点分组
   * 抓不到）。实测 id4 旁 3326 四莲公路 / 3327 广封线 / 3325 三者中心线距离 0.00m，
   * 1737 贞山大道与 2574 四莲公路同样重合。重叠铺两遍会在同一高度 z-fighting，
   * 宽的那条把窄条的车道线整片盖掉，并露出硬直楔形边。
   *
   * 用 30m 网格找候选，中心线最小距离 <2.5m、长度相近的判为同一条，保留最宽的一条。
   */
  private dedupeCoincidentTokens() {
    const cell = 30;
    const grid = new Map<string, Tokens[]>();
    const len = (t: Tokens) => {
      let s = 0;
      for (let i = 1; i < t.p.length; i++) s += Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
      return s;
    };
    for (const t of this.tokens) {
      if (t.b || t.u || t.ra || t.p.length < 2) continue;
      for (let i = 0; i < t.p.length; i += 4) {
        const k = `${Math.floor(t.p[i][0] / cell)}|${Math.floor(t.p[i][1] / cell)}`;
        const arr = grid.get(k);
        if (arr) arr.push(t);
        else grid.set(k, [t]);
      }
    }
    const seen = new Set<string>();
    const drop = new Set<Tokens>();
    for (const arr of grid.values()) {
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          const A = arr[i], B = arr[j];
          if (A === B || drop.has(A) || drop.has(B)) continue;
          const key = A.id < B.id ? `${A.id}|${B.id}` : `${B.id}|${A.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const la = len(A), lb = len(B);
          if (Math.abs(la - lb) > Math.max(30, 0.3 * Math.max(la, lb))) continue;
          // 只比“最近点”会把**只在路口端点相接**的两条路误判成重合：
          // `11217` 与 `10391` 都在 356 相交、`7751` 与 `7664` 都在 943 相交，
          // 端点距离 0，但一条是南北向辅路、一条是东西向罗隐路，根本不是同一条。
          // 旧写法因此把 `11217/7751` 整条删掉，356/943 就只剩三条腿。
          // 现在要求“大部分顶点都贴着对方”才算重合：真重复映射两条路的
          // 中心线全程并排，端点相接的交叉路只有端头一个点接近，会被排除。
          const nearFrac = (P: number[][], Q: number[][]): number => {
            let close = 0;
            let total = 0;
            for (let x = 0; x < P.length; x += 2) {
              let best = Infinity;
              for (let y = 0; y < Q.length - 1; y++) {
                const ux = Q[y + 1][0] - Q[y][0], uz = Q[y + 1][1] - Q[y][1];
                const l2 = ux * ux + uz * uz || 1;
                let tt = ((P[x][0] - Q[y][0]) * ux + (P[x][1] - Q[y][1]) * uz) / l2;
                tt = clamp(tt, 0, 1);
                const d = Math.hypot(P[x][0] - (Q[y][0] + ux * tt), P[x][1] - (Q[y][1] + uz * tt));
                if (d < best) best = d;
                if (best < 0.8) break;
              }
              if (best <= 2.5) close++;
              total++;
            }
            return total ? close / total : 0;
          };
          if (nearFrac(A.p, B.p) < 0.6 || nearFrac(B.p, A.p) < 0.6) continue;
          const keepA = A.w > B.w + 0.5 || (Math.abs(A.w - B.w) <= 0.5 && (A.n ? 1 : 0) >= (B.n ? 1 : 0));
          drop.add(keepA ? B : A);
        }
      }
    }
    if (drop.size) {
      this.tokens = this.tokens.filter((t) => !drop.has(t));
      console.info(`[roads] 几何去重 ${drop.size} 条`);
    }
  }

  /**
   * 同向重复映射（T1）：OSM 里同一段路被画了两遍（不同 way、中心线相距 1~3m），
   * 两条都按全宽铺，路面直接叠住、车道线互相盖。`dedupeCoincidentTokens` 只抓
   * 中心线 <2.5m 的，`mergeOverlappingCarriageways` 只抓反向的，同向这几对一直漏到烘焙里。
   *
   * 判据与 tools/qa-map.mjs 的 T1 一致：**两个方向**都有 ≥40% 的采样点落在对方路面内
   * （离对方中心线 < 半宽-1.5m）。只删一条：留宽的，宽度相同留长的，再相同留有名字的。
   */
  private dropParallelDuplicates() {
    const cell = 60;
    const grid = new Map<string, Set<Tokens>>();
    for (const t of this.tokens) {
      if (t.p.length < 2 || t.ra) continue;
      const step = Math.max(1, Math.floor(t.p.length / 12));
      for (let i = 0; i < t.p.length; i += step) {
        const k = `${Math.floor(t.p[i][0] / cell)},${Math.floor(t.p[i][1] / cell)}`;
        let s = grid.get(k);
        if (!s) grid.set(k, (s = new Set()));
        s.add(t);
      }
    }
    const drop = new Set<Tokens>();
    const frac = (P: Tokens, Q: Tokens) => {
      if (Q.maxHalf < 2) return 0;
      let inside = 0;
      let total = 0;
      for (let i = 0; i < P.p.length; i += 2) {
        const d = this.nearestOnToken(Q, P.p[i][0], P.p[i][1]).d;
        total++;
        if (d < Q.maxHalf - 1.5) inside++;
      }
      return total ? inside / total : 0;
    };
    for (const A of this.tokens) {
      if (A.p.length < 2 || A.ra || drop.has(A)) continue;
      const cands = new Set<Tokens>();
      const step = Math.max(1, Math.floor(A.p.length / 12));
      for (let i = 0; i < A.p.length; i += step) {
        const gx = Math.floor(A.p[i][0] / cell), gz = Math.floor(A.p[i][1] / cell);
        for (let ax = gx - 1; ax <= gx + 1; ax++) {
          for (let az = gz - 1; az <= gz + 1; az++) {
            const s = grid.get(`${ax},${az}`);
            if (s) for (const b of s) if (b !== A) cands.add(b);
          }
        }
      }
      for (const B of cands) {
        if (drop.has(A) || drop.has(B)) continue;
        if (A.id > B.id) continue; // 每对只处理一次
        if (A.n && B.n && A.n !== B.n) continue;
        // 跨线桥/高架与地面路本来就会投影重叠，不能当重复删掉。
        if ((A.layer ?? 0) !== (B.layer ?? 0)) continue;
        if (Math.abs(A.w - B.w) > 6) continue;
        if (Math.abs(A.d - B.d) > Math.max(100, 0.5 * Math.max(A.d, B.d))) continue;
        if (frac(A, B) < 0.4 || frac(B, A) < 0.4) continue;
        const keepA =
          A.w > B.w + 0.4
            ? true
            : A.w < B.w - 0.4
              ? false
              : A.d > B.d + 1
                ? true
                : A.d < B.d - 1
                  ? false
                  : !!(A.n && !B.n);
        drop.add(keepA ? B : A);
      }
    }
    if (!drop.size) return;
    this.tokens = this.tokens.filter((t) => !drop.has(t));
    console.info(`[roads] 同向重复映射 ${drop.size} 条`);
  }

  /**
   * S2 兜底：`splitSharedWidthRoads` 是按整条 way 的 20/80 分位配对的，分位仍可能在
   * 少数段落失真（或对幅被 dedupe / merge 换成了别的 token）。这里按 qa 的 S2 判据
   * 复核：减半后的 token 若在 `(wA+wB)/2-1` 内找不到同名、原始宽度 ≥1.4× 的对幅，
   * 就把宽度还原成 OSM 原值 —— 否则主干路会出现“孤零零一条 2 车道”。
   */
  private restoreOrphanHalves() {
    const cell = 64;
    const grid = new Map<string, Set<Tokens>>();
    for (const t of this.tokens) {
      if (t.p.length < 2) continue;
      const step = Math.max(1, Math.floor(t.p.length / 12));
      for (let i = 0; i < t.p.length; i += step) {
        const k = `${Math.floor(t.p[i][0] / cell)},${Math.floor(t.p[i][1] / cell)}`;
        let s = grid.get(k);
        if (!s) grid.set(k, (s = new Set()));
        s.add(t);
      }
    }
    let fixed = 0;
    for (const t of this.tokens) {
      const src = this.defOf(t);
      if (!src || !(src.w > 0)) continue;
      if (!(t.w < src.w - 0.4 && t.w <= src.w * 0.56)) continue;
      // 只在**一个**采样点找到对幅不算数：双幅路在路口处两幅会收拢到 13m 以内，
      // 曾经因此把 20m 中距的分幅判成“有对幅”，减半就留了下来（S2 残留 8 条）。
      // 要求 5 个采样点里至少 3 个都能在同侧找到对幅。
      let hits = 0;
      for (const f of [0.2, 0.35, 0.5, 0.65, 0.8]) {
        const pt = t.p[Math.round(f * (t.p.length - 1))];
        const gx = Math.floor(pt[0] / cell), gz = Math.floor(pt[1] / cell);
        let ok = false;
        for (let ax = gx - 1; ax <= gx + 1 && !ok; ax++) {
          for (let az = gz - 1; az <= gz + 1 && !ok; az++) {
            const s = grid.get(`${ax},${az}`);
            if (!s) continue;
            for (const o of s) {
              if (o === t) continue;
              if (o.n && t.n && o.n !== t.n) continue;
              const os = this.defOf(o);
              const ow = os && os.w > 0 ? os.w : o.w;
              if (ow < t.w * 1.4) continue;
              const maxGap = (src.w + ow) / 2 - 1;
              if (this.nearestOnToken(o, pt[0], pt[1]).d <= maxGap) {
                ok = true;
                break;
              }
            }
          }
        }
        if (ok) hits++;
      }
      if (hits >= 3) continue;
      t.w = src.w;
      t.l = src.l;
      t.laneW = t.w / Math.max(1, t.l);
      t.maxHalf = t.w / 2;
      fixed++;
    }
    if (fixed) console.info(`[roads] 减半孤幅还原 ${fixed} 条`);
  }

  /**
   * 双向重复（P0）：OSM 把一条双向路画成两条反向单行 way，中心线只隔 4~6m、
   * 各自却写着整条路宽度，铺出来两片沥青直接叠在一起（实测 3129/3570）。
   * `splitSharedWidthRoads` 只处理 w≥12 的，7.1m 的这两条漏掉；
   * `dedupeCoincidentTokens` 又因中心线距离 >2.5m 放过。
   * 这里把“反向 + 平行 + footprint 真正重叠”的一对合并成一条双向 token。
   * 只合并 footprint 重叠的（dmed < 半宽和 -1）；有中央分隔带的正常双幅路不会被并。
   */
  private mergeOverlappingCarriageways() {
    const eligible = (t: Tokens) =>
      !t.b && !t.u && !t.ra && !t.uturn && t.o === 1 && t.p.length >= 3 && t.d >= 60 && t.w >= 4;
    const cell = 60;
    const grid = new Map<string, Set<Tokens>>();
    for (const t of this.tokens) {
      if (!eligible(t)) continue;
      const step = Math.max(1, Math.floor(t.p.length / 16));
      for (let i = 0; i < t.p.length; i += step) {
        const k = `${Math.floor(t.p[i][0] / cell)},${Math.floor(t.p[i][1] / cell)}`;
        let s = grid.get(k);
        if (!s) {
          s = new Set();
          grid.set(k, s);
        }
        s.add(t);
      }
    }
    const drop = new Set<Tokens>();
    const merged = new Set<Tokens>();
    for (const A of this.tokens) {
      if (!eligible(A) || drop.has(A) || merged.has(A)) continue;
      const cands = new Set<Tokens>();
      const step = Math.max(1, Math.floor(A.p.length / 16));
      for (let i = 0; i < A.p.length; i += step) {
        const gx = Math.floor(A.p[i][0] / cell), gz = Math.floor(A.p[i][1] / cell);
        for (let ax = gx - 1; ax <= gx + 1; ax++) {
          for (let az = gz - 1; az <= gz + 1; az++) {
            const s = grid.get(`${ax},${az}`);
            if (s) for (const b of s) if (b !== A) cands.add(b);
          }
        }
      }
      let best: Tokens | null = null;
      let bestD = Infinity;
      for (const B of cands) {
        if (drop.has(B) || merged.has(B)) continue;
        if (A.id > B.id) continue; // 每对只处理一次
        if (Math.abs(A.w - B.w) > 2.5) continue;
        if (Math.abs(A.d - B.d) > Math.max(60, 0.3 * Math.max(A.d, B.d))) continue;
        let ax = A.p[A.p.length - 1][0] - A.p[0][0];
        let az = A.p[A.p.length - 1][1] - A.p[0][1];
        let bx = B.p[B.p.length - 1][0] - B.p[0][0];
        let bz = B.p[B.p.length - 1][1] - B.p[0][1];
        const al = Math.hypot(ax, az) || 1, bl = Math.hypot(bx, bz) || 1;
        ax /= al; az /= al; bx /= bl; bz /= bl;
        if (ax * bx + az * bz > -0.7) continue; // 必须反向；同向是重复映射，不是对向幅
        const ds: number[] = [];
        for (let k = 0; k <= 8; k++) {
          const idx = Math.round((k / 8) * (A.p.length - 1));
          ds.push(this.nearestOnToken(B, A.p[idx][0], A.p[idx][1]).d);
        }
        ds.sort((p, q) => p - q);
        const dmed = ds[Math.floor(ds.length / 2)];
        if (dmed < 2.5 || dmed > (A.w + B.w) / 2 - 1) continue;
        if (dmed < bestD) {
          bestD = dmed;
          best = B;
        }
      }
      if (!best) continue;
      const B = best;
      const wNew = bestD + (A.w + B.w) / 2;
      const p: number[][] = [];
      const elev: number[] = [];
      for (let i = 0; i < A.p.length; i++) {
        const q = this.nearestOnToken(B, A.p[i][0], A.p[i][1]);
        if (q.d < (A.w + B.w) / 2 + 6) {
          p.push([(A.p[i][0] + q.x) / 2, (A.p[i][1] + q.z) / 2]);
          elev.push(((A.elev[i] ?? 0) + q.y) / 2);
        } else {
          p.push([A.p[i][0], A.p[i][1]]);
          elev.push(A.elev[i] ?? 0);
        }
      }
      A.p = p;
      A.elev = elev;
      A.w = wNew;
      A.l = Math.max(2, A.l + B.l);
      A.o = 0;
      A.laneW = wNew / A.l;
      A.maxHalf = wNew / 2;
      A.d = 0;
      for (let i = 1; i < p.length; i++) A.d += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (const [px, pz] of p) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      A.bb = [minX, minZ, maxX, maxZ];
      if (!A.n && B.n) A.n = B.n;
      drop.add(B);
      merged.add(A);
      console.info(`[roads] 双向重复合并 ${A.id}/${B.id} d=${bestD.toFixed(1)} w=${wNew.toFixed(1)}`);
    }
    if (!drop.size) return;
    this.tokens = this.tokens.filter((t) => !drop.has(t));
    this.tokenByIndex = [];
    for (const t of this.tokens) {
      const i = t.src ?? Number(t.id);
      if (Number.isFinite(i) && !this.tokenByIndex[i]) this.tokenByIndex[i] = t;
    }
  }

  private resampleTokens(step: number) {
    for (const t of this.tokens) {
      if (t.p.length < 2) continue;
      const src = t.p;
      const out: number[][] = [];
      let total = 0;
      for (let i = 0; i < src.length - 1; i++) {
        const a = src[i];
        const b = src[i + 1];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        total += len;
        const n = Math.max(1, Math.ceil(len / step));
        const start = i === 0 ? 0 : 1;
        for (let k = start; k < n; k++) {
          const f = k / n;
          out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        }
      }
      out.push([src[src.length - 1][0], src[src.length - 1][1]]);
      t.p = out;
      t.d = total;
    }
  }

  /** 轻量拉普拉斯平滑：把 OSM 在单条 way 内部的硬折点抹圆，端点不动以免和路口脱开。 */
  private relaxTokens() {
    for (const t of this.tokens) {
      if (t.p.length < 3 || t.d < 12 || t.b || t.u) continue;
      const src = t.p.map((p) => [p[0], p[1]]);
      for (let i = 1; i < t.p.length - 1; i++) {
        const a = src[i - 1];
        const b = src[i];
        const c = src[i + 1];
        const dx1 = b[0] - a[0];
        const dz1 = b[1] - a[1];
        const dx2 = c[0] - b[0];
        const dz2 = c[1] - b[1];
        const turn = Math.abs(Math.atan2(dx1 * dz2 - dz1 * dx2, dx1 * dx2 + dz1 * dz2));
        if (turn < 0.02) continue;
        // 折角越硬，拉得越多，但单点位移限制在 0.6m 内，避免道路整体偏离 OSM。
        const k = Math.min(0.32, turn * 0.55);
        let nx = b[0] + ((a[0] + c[0]) * 0.5 - b[0]) * k;
        let nz = b[1] + ((a[1] + c[1]) * 0.5 - b[1]) * k;
        const mx = nx - b[0];
        const mz = nz - b[1];
        const ml = Math.hypot(mx, mz);
        if (ml > 0.6) {
          nx = b[0] + (mx / ml) * 0.6;
          nz = b[1] + (mz / ml) * 0.6;
        }
        t.p[i] = [nx, nz];
      }
    }
  }

  /**
   * 拓扑层（P2）：在路口节点处把 way 打断成 edge。
   *
   * 旧 `buildConnections()` 只登记每条 way 的首尾节点，节点落在 way 中间时
   * （全图 844 个）该 way 不进入转向图，车到路口不会转。
   * 这里按几何距离（≤2m）把 token 在路口节点处切开，并给每段写真实的 `sNode/eNode`，
   * 之后 `buildConnections / buildChains` 全部按“段”工作。
   * 桥梁/隧道/环岛/掉头弧和 <40m 的短连接不拆，避免破坏桥隧纵断面与掉头弧。
   */
  private splitAtNodes() {
    const js = this.data.junctions;
    if (!js.length) return;
    const cell = 40;
    const grid = new Map<string, { id: number; x: number; z: number }[]>();
    for (const j of js) {
      const k = `${Math.floor(j.x / cell)},${Math.floor(j.z / cell)}`;
      const arr = grid.get(k);
      if (arr) arr.push({ id: j.id, x: j.x, z: j.z });
      else grid.set(k, [{ id: j.id, x: j.x, z: j.z }]);
    }
    const out: Tokens[] = [];
    let splitCount = 0;
    for (const t of this.tokens) {
      if (t.b || t.u || t.ra || t.uturn || t.p.length < 4 || t.d < 40) {
        out.push(t);
        continue;
      }
      // 按“线段”找穿越点，而不是只看 10m 重采样点：路口落在两个采样点之间时，
      // 采样点到节点的距离可以到 5m，只查采样点会漏掉绝大多数（实测 844 个全漏）。
      const raw: { seg: number; t: number; id: number; x: number; z: number; d: number }[] = [];
      for (let i = 0; i < t.p.length - 1; i++) {
        const [x1, z1] = t.p[i];
        const [x2, z2] = t.p[i + 1];
        const dx = x2 - x1, dz = z2 - z1;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-6) continue;
        const gx = Math.floor((x1 + x2) / 2 / cell), gz = Math.floor((z1 + z2) / 2 / cell);
        let best: { seg: number; t: number; id: number; x: number; z: number; d: number } | null = null;
        for (let ax = gx - 1; ax <= gx + 1; ax++) {
          for (let az = gz - 1; az <= gz + 1; az++) {
            const arr = grid.get(`${ax},${az}`);
            if (!arr) continue;
            for (const j of arr) {
              const tt = ((j.x - x1) * dx + (j.z - z1) * dz) / l2;
              if (tt < 0.1 || tt > 0.9) continue;
              const px = x1 + dx * tt, pz = z1 + dz * tt;
              const d = Math.hypot(j.x - px, j.z - pz);
              if (d <= 2.0 && (!best || d < best.d)) best = { seg: i, t: tt, id: j.id, x: j.x, z: j.z, d };
            }
          }
        }
        if (best) raw.push(best);
      }
      if (!raw.length) {
        out.push(t);
        continue;
      }
      // 同一个路口只保留最近的一次穿越，再按沿路顺序重建折线并插入切点
      const byId = new Map<number, (typeof raw)[number]>();
      for (const c of raw) {
        const p = byId.get(c.id);
        if (!p || c.d < p.d) byId.set(c.id, c);
      }
      const ordered = [...byId.values()].sort((a, b) => a.seg - b.seg || a.t - b.t);
      const p2: number[][] = [t.p[0]];
      const elev2: number[] = [t.elev[0] ?? 0];
      const cutAt: { i: number; id: number; x: number; z: number }[] = [];
      let ci = 0;
      for (let seg = 0; seg < t.p.length - 1; seg++) {
        while (ci < ordered.length && ordered[ci].seg === seg) {
          const c = ordered[ci++];
          const last = p2[p2.length - 1];
          if (Math.hypot(c.x - last[0], c.z - last[1]) < 3) continue; // 别切出 1~2 个点的碎片段
          const y0 = t.elev[seg] ?? 0;
          const y1 = t.elev[seg + 1] ?? y0;
          p2.push([c.x, c.z]);
          elev2.push(y0 + (y1 - y0) * c.t);
          cutAt.push({ i: p2.length - 1, id: c.id, x: c.x, z: c.z });
        }
        p2.push(t.p[seg + 1]);
        elev2.push(t.elev[seg + 1] ?? t.elev[seg] ?? 0);
      }
      if (!cutAt.length) {
        out.push(t);
        continue;
      }
      t.p = p2;
      t.elev = elev2;
      const uniq = cutAt;
      const bounds = [0, ...uniq.map((c) => c.i), t.p.length - 1];
      for (let k = 0; k < bounds.length - 1; k++) {
        const a = bounds[k], b = bounds[k + 1];
        if (b <= a) continue;
        const p = t.p.slice(a, b + 1).map((q) => [q[0], q[1]]);
        const elev = t.elev.slice(a, b + 1);
        // 内部分界点吸附到路口节点，两段共用同一坐标，接缝不露缝
        if (k > 0) p[0] = [uniq[k - 1].x, uniq[k - 1].z];
        if (k < bounds.length - 2) p[p.length - 1] = [uniq[k].x, uniq[k].z];
        const part: Tokens = {
          ...t,
          p,
          elev,
          d: 0,
          sNode: k === 0 ? (t.sNode ?? null) : uniq[k - 1].id,
          eNode: k === bounds.length - 2 ? (t.eNode ?? null) : uniq[k].id,
          uw: t.uw ? t.uw.slice(a, b + 1) : undefined,
          trench: t.trench ? t.trench.slice(a, b + 1) : undefined,
          bb: undefined,
        };
        let len = 0;
        for (let i = 1; i < p.length; i++) len += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        part.d = len;
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const [px, pz] of p) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (pz < minZ) minZ = pz;
          if (pz > maxZ) maxZ = pz;
        }
        part.bb = [minX, minZ, maxX, maxZ];
        out.push(part);
        splitCount++;
        const jid = k < bounds.length - 2 ? uniq[k].id : uniq[k - 1].id;
        this.nodeWidth.set(jid, Math.max(this.nodeWidth.get(jid) || 0, t.w / 2));
      }
    }
    if (!splitCount) return;
    this.tokens = out;
    this.tokenByIndex = [];
    for (const t of out) {
      const i = t.src ?? Number(t.id);
      if (Number.isFinite(i) && !this.tokenByIndex[i]) this.tokenByIndex[i] = t;
    }
    console.info(`[roads] 路口打断 ${splitCount} 段`);
  }

  /**
   * 跨 way 的节点切向对齐：OSM 把一条连续道路拆成多条 way，逐条平滑会把硬折角留在
   * 两条 way 的接缝上。这里在“一进一出”的二度节点把两侧第一段拉到同一根切线上，
   * 再交给 smoothTokens() 做 Chaikin，弯道就不会一截一截地折。
   */
  private alignJoints() {
    const map = new Map<number, { t: Tokens; atStart: boolean }[]>();
    const add = (id: number, v: { t: Tokens; atStart: boolean }) => {
      const arr = map.get(id);
      if (arr) arr.push(v);
      else map.set(id, [v]);
    };
    for (const t of this.tokens) {
      if (!t || t.p.length < 2 || t.ra || t.b || t.u) continue;
      const first = t.sNode;
      const last = t.eNode;
      if (first != null) add(first, { t, atStart: true });
      if (last != null) add(last, { t, atStart: false });
    }
    for (const arr of map.values()) {
      if (arr.length !== 2) continue;
      const a = arr[0];
      const b = arr[1];
      if (a.atStart === b.atStart) continue; // 分叉/汇入，不做拉直
      const pa = a.atStart ? a.t.p[0] : a.t.p[a.t.p.length - 1];
      const pa1 = a.atStart ? a.t.p[1] : a.t.p[a.t.p.length - 2];
      const pb = b.atStart ? b.t.p[0] : b.t.p[b.t.p.length - 1];
      const pb1 = b.atStart ? b.t.p[1] : b.t.p[b.t.p.length - 2];
      const la = Math.hypot(pa1[0] - pa[0], pa1[1] - pa[1]);
      const lb = Math.hypot(pb1[0] - pb[0], pb1[1] - pb[1]);
      if (la < 0.5 || lb < 0.5) continue;
      const ax = (pa1[0] - pa[0]) / la;
      const az = (pa1[1] - pa[1]) / la;
      const bx = (pb1[0] - pb[0]) / lb;
      const bz = (pb1[1] - pb[1]) / lb;
      const cross = ax * bz - az * bx;
      const dot = Math.max(-1, Math.min(1, -(ax * bx + az * bz)));
      const angle = Math.abs(Math.atan2(cross, dot));
      if (angle < 0.035 || angle > 1.35) continue;
      // 让两侧都朝同一根“道路切线”走：a 侧向外、b 侧相反。
      let ux = ax - bx;
      let uz = az - bz;
      const ul = Math.hypot(ux, uz) || 1;
      ux /= ul;
      uz /= ul;
      if (a.atStart) a.t.p[1] = [pa[0] + ux * la, pa[1] + uz * la];
      else a.t.p[a.t.p.length - 2] = [pa[0] + ux * la, pa[1] + uz * la];
      if (b.atStart) b.t.p[1] = [pb[0] - ux * lb, pb[1] - uz * lb];
      else b.t.p[b.t.p.length - 2] = [pb[0] - ux * lb, pb[1] - uz * lb];
    }
  }

  /**
   * 中心线圆滑：OSM 折线在弯道/路口是硬折角，直接拉带宽会看到明显棱角。
   * 用 Chaikin 切角（端点保持不动，保证和路口/相邻路段接得上），再做一次近共线点压缩。
   */
  private smoothTokens() {
    for (const t of this.tokens) {
      if (t.p.length < 3 || t.d < 8) continue;
      let maxTurn = 0;
      for (let i = 1; i < t.p.length - 1; i++) {
        const ax = t.p[i][0] - t.p[i - 1][0];
        const az = t.p[i][1] - t.p[i - 1][1];
        const bx = t.p[i + 1][0] - t.p[i][0];
        const bz = t.p[i + 1][1] - t.p[i][1];
        const cross = Math.abs(ax * bz - az * bx);
        const dot = ax * bx + az * bz;
        maxTurn = Math.max(maxTurn, Math.abs(Math.atan2(cross, dot)));
      }
      if (maxTurn < 0.035) continue; // 基本是直线，没必要加密
      const passes = maxTurn > 0.32 ? 2 : 1;
      let pts = t.p;
      for (let pass = 0; pass < passes; pass++) {
        const out: number[][] = [pts[0]];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const dx = b[0] - a[0];
          const dz = b[1] - a[1];
          if (Math.hypot(dx, dz) < 0.15) continue;
          out.push([a[0] + dx * 0.24, a[1] + dz * 0.24]);
          out.push([a[0] + dx * 0.76, a[1] + dz * 0.76]);
        }
        out.push(pts[pts.length - 1]);
        pts = out;
      }
      // 压掉重复点和直线段中间的多余点，避免网格顶点数翻几倍。
      const filtered: number[][] = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        const prev = filtered[filtered.length - 1];
        const p = pts[i];
        const next = pts[i + 1];
        if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.45) continue;
        const ax = p[0] - prev[0];
        const az = p[1] - prev[1];
        const bx = next[0] - p[0];
        const bz = next[1] - p[1];
        const turn = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
        if (turn < 0.008) continue;
        filtered.push(p);
      }
      filtered.push(pts[pts.length - 1]);
      t.p = filtered;
      let total = 0;
      for (let i = 1; i < t.p.length; i++) total += Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
      t.d = total;
      if (t.elev.length !== t.p.length) t.elev.length = t.p.length;
    }
  }

  /**
   * 中央分隔带掉头/回转连接段：OSM 常把它画成跨分隔带的一条直线（10~50m），
   * 直接铺出来就是一根斜插在双向车道之间的直棍，车要原地拧 180°。
   * 这里识别“两端分别接在两条反向车道上、自身近似垂直穿过分隔带”的短连接，
   * 把中心线改成半圆：入口切线顺着来车方向，出口切线顺着对向车道，半径=跨距/2。
   */
  private curveUturnLinks() {
    // 只处理真正横穿中央分隔带的掉头开口：两端节点在机动车路网里都只有两条路
    // （开口 + 一条反向车道）。四岔路口内部那些斜向连接（端州四路/迎宾大道这种
    // 四个角各一根短棍）度数都是 3~4，是路口铺面，不是掉头，绝不能弯成半圆。
    const VEH = /^(motorway|trunk|primary|secondary|tertiary)$/;
    const norm = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const nodeRoads = new Map<number, Tokens[]>();
    const nodeWays = new Map<number, Set<number>>();
    for (const t of this.tokens) {
      if (!VEH.test(t.c) || t.b || t.u || t.ra) continue;
      const r = this.defOf(t);
      if (!r || r.id.length < 2) continue;
      for (const id of [r.id[0], r.id[r.id.length - 1]]) {
        if (id == null) continue;
        let arr = nodeRoads.get(id);
        if (!arr) {
          arr = [];
          nodeRoads.set(id, arr);
        }
        arr.push(t);
        let set = nodeWays.get(id);
        if (!set) {
          set = new Set<number>();
          nodeWays.set(id, set);
        }
        set.add(Number(t.id));
      }
    }
    const outward = (t: Tokens, node: number): number | null => {
      const r = this.defOf(t);
      if (!r || r.id.length < 2) return null;
      const first = r.id[0];
      const last = r.id[r.id.length - 1];
      if (first === node) return this.headingAt(t, 1);
      if (last === node) return norm(this.headingAt(t, 1) + Math.PI);
      return null;
    };
    let count = 0;
    const uniq = (arr: Tokens[], skip: Tokens): Tokens[] => {
      const seen = new Set<number>();
      const out: Tokens[] = [];
      for (const x of arr) {
        const id = Number(x.id);
        if (id === Number(skip.id) || seen.has(id)) continue;
        seen.add(id);
        out.push(x);
      }
      return out;
    };
    // 真正的“路中掉头”：节点上除了掉头连接本身，还必须有同名的直行续段。
    // 只有连接 + 一条断头路的是道路尽头/回车道端头，按用户要求不动。
    const hasContinuation = (x: Tokens, arr: Tokens[], node: number): boolean => {
      const ox = outward(x, node);
      if (ox === null || !x.n) return false;
      for (const y of arr) {
        if (y === x || Number(y.id) === Number(x.id) || !y.n || y.n !== x.n) continue;
        const oy = outward(y, node);
        if (oy === null) continue;
        if (Math.cos(norm(ox - oy)) < -0.6) return true;
      }
      return false;
    };
    // 一段短连接如果两端都接着「同一条直线的续段」，它本身就是那条路的
    // 直行穿越段，不是中央分隔带掉头。`11457`（东进大道辅路跨罗隐路）就是
    // 这种形态：北接无名辅路 `11217`、南接无名辅路 `7751`，三段方位角都在
    // 16° 左右。掉头连接在端点上与主路近似垂直，不会被这条判据误伤。
    const throughLeg = (tk: Tokens, node: number): boolean => {
      const od = outward(tk, node);
      if (od === null) return false;
      for (const x of nodeRoads.get(node) || []) {
        if (x === tk || Number(x.id) === Number(tk.id)) continue;
        const ox = outward(x, node);
        if (ox === null) continue;
        // 近似反向 = 从节点看出去，连接段与另一条路在同一条直线上。
        if (Math.abs(norm(od - ox)) > Math.PI - 0.22) return true;
      }
      return false;
    };
    for (const t of this.tokens) {
      if (!VEH.test(t.c) || t.b || t.u || t.ra) continue;
      if (t.d < 5 || t.d > 50 || t.w < 6) continue;
      const r = this.defOf(t);
      if (!r || r.id.length < 2) continue;
      const a = r.id[0];
      const b = r.id[r.id.length - 1];
      if (a == null || b == null || a === b) continue;
      const atA = nodeRoads.get(a) || [];
      const atB = nodeRoads.get(b) || [];
      if ((nodeWays.get(a)?.size ?? 0) < 3 || (nodeWays.get(b)?.size ?? 0) < 3) continue;
      // 直行穿越段优先于掉头判定：两端都共线续段时，这条短连接必须保留为
      // 正常道路，不能被弯成半圆，也不能被下面的 `junctionAhead` 删掉。
      if (throughLeg(t, a) && throughLeg(t, b)) continue;
      const A: number[] = t.p[0];
      const B: number[] = t.p[t.p.length - 1];
      const dx = B[0] - A[0];
      const dz = B[1] - A[1];
      const dist = Math.hypot(dx, dz);
      if (dist < 4 || dist > 45) continue;
      const candA = uniq(atA, t).filter((x) => hasContinuation(x, atA, a));
      const candB = uniq(atB, t).filter((x) => hasContinuation(x, atB, b));
      if (!candA.length || !candB.length) continue;
      const d = Math.atan2(dx, -dz);
      let hit: { hA: number; hB: number; an: Tokens; bn: Tokens } | null = null;
      for (const ra of candA) {
        const oa = outward(ra, a);
        if (oa === null || !ra.n) continue;
        const hA = norm(oa + Math.PI);
        for (const rb of candB) {
          if (Number(rb.id) === Number(ra.id) || !rb.n || rb.n !== ra.n) continue;
          const hB = outward(rb, b);
          if (hB === null) continue;
          const diff = Math.abs(norm(hA - hB));
          const along = Math.abs(Math.cos(norm(d - hA)));
          if (diff < 2.6 || along > 0.45) continue;
          if (t.n && t.n !== ra.n) continue;
          if (!hit || diff > Math.abs(norm(hit.hA - hit.hB))) hit = { hA, hB, an: ra, bn: rb };
        }
      }
      if (!hit) continue;
      // 掉头口两端的节点上只能出现“同一条路”：连接 + 该路的前后两段。
      // 只要节点上还挂着另一条有名有姓的路（总部四路、创新四路这种），这里就是
      // 路口内的导流/右转短连接，不是路中掉头口，弯成半圆会把整个路口糊死。
      const sameRoadOnly = (arr: Tokens[], keep: Tokens, name: string): boolean => {
        for (const x of arr) {
          if (x === t || x === keep) continue;
          if (Number(x.id) === Number(t.id) || Number(x.id) === Number(keep.id)) continue;
          if (x.n && x.n !== name) return false;
        }
        return true;
      };
      if (!sameRoadOnly(atA, hit.an, hit.an.n) || !sameRoadOnly(atB, hit.bn, hit.bn.n)) continue;
      // 掉头口不能挂在多岔路口的进口上。`943124369032209` 这类节点本身只有两条
      // 罗隐路（看着像干净的中分带开口），但其中一条 `10707` 是 40m 外十字
      // `750142128997122` 的东臂。把 37m 的连接弯成半圆，弧线会直接替代十字东臂，
      // 十字看起来就成一个 U 形环路。判据：端点上的另一条路，其远端是 4 臂以上
      // 路口且在 60m 内 —— 这不是路中掉头，是路口进口处的转向连接。
      // 以前这里 `t.drop = true`，等于把整条腿从运行时路网删掉，三岔口永远
      // 补不回第四条腿（`11457` 就是这么消失的）。现在只放弃曲线化，保留原
      // 直线连接；它可能是直行穿越段，也可能只是路口内的短连接，但都不该删。
      const mx0 = (A[0] + B[0]) / 2;
      const mz0 = (A[1] + B[1]) / 2;
      const junctionAhead = (node: number): boolean => {
        for (const x of nodeRoads.get(node) || []) {
          if (x === t) continue;
          const rr = this.defOf(x);
          if (!rr || rr.id.length < 2 || x.d > 80) continue;
          const first = rr.id[0];
          const last = rr.id[rr.id.length - 1];
          const far = first === node ? last : last === node ? first : null;
          if (far == null) continue;
          if ((nodeWays.get(far)?.size ?? 0) < 4) continue;
          const fp = first === far ? rr.x[0] : rr.x[rr.x.length - 1];
          if (Math.hypot(fp[0] - mx0, fp[1] - mz0) < 60) return true;
        }
        return false;
      };
      if (junctionAhead(a) || junctionAhead(b)) continue;
      // 真正的路中掉头口是一段“干净”的中央分隔带开口：半圆弧里不能再压着别的路。
      // 旧写法用 R+6m 当净空，连两侧车行道自己的采样点都算进去，13 个候选全被挡死
      // （实测 U-turn 0 处）。这里只查“严格落在弧内”的点：两条被连接的车行道在半径 R
      // 的圆周上，不会误判；真正横穿开口的路才会落在里面。
      const R = dist / 2;
      const clearR = Math.max(2.5, R - 1.2);
      const nearEnds = (px: number, pz: number) =>
        Math.min(Math.hypot(px - A[0], pz - A[1]), Math.hypot(px - B[0], pz - B[1])) < 2.5;
      let blocked = false;
      for (const x of this.tokens) {
        if (x === t || x === hit.an || x === hit.bn) continue;
        if (x.n && x.n === hit.an.n) continue;
        for (const [px, pz] of x.p) {
          if (Math.hypot(px - mx0, pz - mz0) < clearR && !nearEnds(px, pz)) {
            blocked = true;
            break;
          }
        }
        if (blocked) break;
      }
      if (blocked) continue;
      // 只有分幅的干路才有“路中掉头口”；7m 左右一块板的支路端头/回车场不是掉头开口。
      // 阈值必须 ≤ 半幅宽：`splitSharedWidthRoads` 会把 14.6m 的对向幅各减半成 7.3m，
      // 用 11m 判就一条都过不了（实测全图 0 处），而真实干路的中分带开口正是这种半幅。
      if (Math.min(hit.an.w, hit.bn.w) < 5.5) continue;
      if (R < 2.2 || R > 22) continue;
      const ux = Math.sin(hit.hA);
      const uz = -Math.cos(hit.hA);
      let wx = dx;
      let wz = dz;
      const alongU = wx * ux + wz * uz;
      wx -= ux * alongU;
      wz -= uz * alongU;
      const wl = Math.hypot(wx, wz);
      if (wl < 0.01) continue;
      wx /= wl;
      wz /= wl;
      const mx = (A[0] + B[0]) / 2;
      const mz = (A[1] + B[1]) / 2;
      const N = Math.max(12, Math.ceil((Math.PI * R) / 1.8));
      const pts: number[][] = [];
      for (let i = 0; i <= N; i++) {
        const ang = (i / N) * Math.PI;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        pts.push([mx + R * (-ca * wx + sa * ux), mz + R * (-ca * wz + sa * uz)]);
      }
      // 掉头口只有一条车道；不跟着主路全宽，避免 4~8m 的小半径弧摊成一坨黑饼。
      const laneW = Math.min(4.2, Math.max(3.0, R * 0.85));
      t.p = pts;
      t.d = Math.PI * R;
      t.elev = new Array(pts.length).fill(0);
      t.uw = new Array(pts.length).fill(laneW);
      t.w = laneW;
      t.l = 1;
      t.o = 1;
      t.uturn = true;
      let minX = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxZ = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[1]);
        maxZ = Math.max(maxZ, p[1]);
      }
      t.bb = [minX, minZ, maxX, maxZ];
      count++;
    }
    console.info(`[roads] U-turn 曲线化 ${count} 处`);
  }

  /**
   * 同名双幅路（中央分隔带两侧各一条 way）各自拟合纵断面，结果是两幅差 1~3m：
   * 一条 18.6、一条 21.1，俯拍就是贴着路面的一堵 2.5m 黑墙，看着"路叠在一起"。
   * 这里把「同名 + 平行 + 横向相邻」的两幅标高拉回平均。桥/隧/环岛/掉头弧不参与，
   * 高差 > 8m 的明显不是同一层（高架 vs 地面），也不动。
   */
  private mateCarriageways() {
    const byName = new Map<string, Tokens[]>();
    for (const t of this.tokens) {
      if (!t.n || !t.elev || t.elev.length !== t.p.length || t.p.length < 2) continue;
      if (t.b || t.u || t.ra || t.uturn) continue;
      if (/^(footway|pedestrian|path|steps|cycleway|track)$/.test(t.c)) continue;
      const arr = byName.get(t.n);
      if (arr) arr.push(t);
      else byName.set(t.n, [t]);
    }
    let pairs = 0;
    for (const list of byName.values()) {
      if (list.length < 2) continue;
      for (let a = 0; a < list.length; a++) {
        for (let b = a + 1; b < list.length; b++) {
          const A = list[a];
          const B = list[b];
          const dxa = A.p[A.p.length - 1][0] - A.p[0][0];
          const dza = A.p[A.p.length - 1][1] - A.p[0][1];
          const dxb = B.p[B.p.length - 1][0] - B.p[0][0];
          const dzb = B.p[B.p.length - 1][1] - B.p[0][1];
          const la = Math.hypot(dxa, dza) || 1;
          const lb = Math.hypot(dxb, dzb) || 1;
          if (Math.abs((dxa * dxb + dza * dzb) / (la * lb)) < 0.86) continue; // 不平行
          const sep = (A.w + B.w) / 2 + 6;
          // bbox 预筛
          let fixed = 0;
          for (let i = 0; i < A.p.length; i++) {
            const ax = A.p[i][0];
            const az = A.p[i][1];
            let best = -1;
            let bestD = sep;
            for (let j = 0; j < B.p.length; j++) {
              const d = Math.hypot(ax - B.p[j][0], az - B.p[j][1]);
              if (d < bestD) { bestD = d; best = j; }
            }
            if (best < 0) continue;
            const dy = A.elev[i] - B.elev[best];
            if (Math.abs(dy) < 0.35 || Math.abs(dy) > 8) continue;
            // 只往平均走一半，三遍之后收敛到 1/8 以内，且不会把正常起拱拉平
            A.elev[i] -= dy * 0.5;
            B.elev[best] += dy * 0.5;
            fixed++;
          }
          if (fixed >= 3) pairs++;
        }
      }
    }
    if (pairs) console.info(`[roads] 双幅找平 ${pairs} 对`);
  }

  /**
   * 城市路段"去驼峰"：20m DEM 在城区被楼房/树冠污染（屋顶顶点落进格点），
   * 逐点跟 DEM 的结果是每 100m 起伏 5~9m 的驼峰 —— 车在城里一直在上下坡。
   * 只对**有建筑的路段**（80m 内 ≥5 栋）生效：把纵断面沿里程做 ±60m 两次盒滤波，
   * 两端 45m 内平滑收回原标高（保证和路口/相邻段接得上），再按 4% 限坡。
   * 山区、乡道、桥、隧一律不动。
   */
  private settleUrbanProfile() {
    const cell = 100;
    const count = new Map<string, number>();
    for (const b of this.data.buildings || []) {
      const p = b.p;
      if (!p || p.length < 3) continue;
      let sx = 0;
      let sz = 0;
      for (const q of p) {
        sx += q[0];
        sz += q[1];
      }
      const k = `${Math.floor(sx / p.length / cell)},${Math.floor(sz / p.length / cell)}`;
      count.set(k, (count.get(k) || 0) + 1);
    }
    const density = (x: number, z: number) => {
      const gx = Math.floor(x / cell);
      const gz = Math.floor(z / cell);
      let n = 0;
      for (let a = gx - 1; a <= gx + 1; a++) {
        for (let b = gz - 1; b <= gz + 1; b++) n += count.get(`${a},${b}`) || 0;
      }
      return n;
    };
    const blur = (y: number[], s: number[], r: number) => {
      const out = new Array<number>(y.length);
      for (let i = 0; i < y.length; i++) {
        let sum = 0;
        let w = 0;
        for (let j = i; j >= 0 && s[i] - s[j] <= r; j--) { sum += y[j]; w++; }
        for (let j = i + 1; j < y.length && s[j] - s[i] <= r; j++) { sum += y[j]; w++; }
        out[i] = w ? sum / w : y[i];
      }
      return out;
    };
    const END = 45;
    let tokens = 0;
    for (const t of this.tokens) {
      if (t.b || t.u || t.ra || t.uturn) continue;
      if (!/^(motorway|trunk|primary|secondary|tertiary|residential|service|unclassified|living_street)$/.test(t.c)) continue;
      if (!t.elev || t.elev.length !== t.p.length || t.p.length < 4 || t.d < 90) continue;
      const mid = t.p[Math.floor(t.p.length / 2)];
      if (density(mid[0], mid[1]) < 5) continue;
      const s = stationsOf(t.p);
      const L = s[s.length - 1];
      let y = blur(blur(t.elev.slice(), s, 60), s, 60);
      // 两端收回原标高，避免把路口/桥头拉离
      for (let i = 0; i < y.length; i++) {
        const dEnd = Math.min(s[i], L - s[i]);
        if (dEnd >= END) continue;
        const u = dEnd / END;
        const w = u * u * (3 - 2 * u);
        y[i] = t.elev[i] * (1 - w) + y[i] * w;
      }
      y = hardLimitProfile(s, y, 0.04);
      for (let i = 0; i < y.length; i++) {
        const dEnd = Math.min(s[i], L - s[i]);
        if (dEnd >= END) continue;
        const u = dEnd / END;
        const w = u * u * (3 - 2 * u);
        y[i] = t.elev[i] * (1 - w) + y[i] * w;
      }
      t.elev = y;
      tokens++;
    }
    if (tokens) console.info(`[roads] 城区纵断面去驼峰 ${tokens} 条`);
  }

  /**
   * 短段错台修复：30~160m 的短 way 两端被钉在两个高差 8~17m 的路口上，拟合出来
   * 就是 50%~150% 的墙（实测最陡 146%、56% 的一批）。这类短段没有展线空间，只能
   * 让两端各让 3m，把陡墙压成坡；剩下的高差交给 unifyJunctionElevations 沿邻路消化。
   */
  private repairShortSteps() {
    let n = 0;
    for (const t of this.tokens) {
      if (t.b || t.u || t.ra || t.uturn) continue;
      if (!t.elev || t.elev.length !== t.p.length || t.p.length < 2) continue;
      if (t.d < 12 || t.d > 160) continue;
      const a = t.elev[0];
      const b = t.elev[t.elev.length - 1];
      const dy = b - a;
      const allow = Math.max(1.2, 0.1 * t.d);
      if (Math.abs(dy) <= allow) continue;
      const fix = Math.min(3.0, (Math.abs(dy) - allow) / 2);
      if (fix < 0.4) continue;
      const sg = Math.sign(dy);
      const na = a + sg * fix;
      const nb = b - sg * fix;
      const s = stationsOf(t.p);
      const L = s[s.length - 1] || 1;
      const e = t.elev.slice();
      for (let i = 0; i < e.length; i++) e[i] = na + ((nb - na) * s[i]) / L;
      t.elev = e;
      n++;
    }
    if (n) console.info(`[roads] 短段错台修复 ${n} 条`);
  }

  private buildElevations() {
    const t0 = performance.now();
    let tunnelCoverWarn = 0;
    this.nodeInfo = this.buildNodeHeights();
    // 每条 token 的稳健路基：横向 3 点取中值 + 5 点中值滤波，先把 20m DEM 的格点噪声压掉。
    const ground = new Map<Tokens, number[]>();
    for (const t of this.tokens) {
      ground.set(t, robustGround(t.p, Math.max(1, t.w / 2), (x, z) => this.geo.groundAt(x, z)));
    }
    this.elevGround = ground;
    const chains = this.buildChains(ground);
    // 路网级纵坡松弛：单条 way 两端都钉在地面时，可能出现"30m 爬 17m"的几何无解段。
    // 现实里这是高架/路堤，不是 58% 的坡——把节点标高在路网图上互相让一点，
    // 让整条走廊用几公里消化这段高差，再由地形去挖填。
    this.relaxNodeHeights(chains);
    const rings = new Map<number, Tokens[]>();
    for (const t of this.tokens) {
      if (t.ra) {
        if (!rings.has(t.ra)) rings.set(t.ra, []);
        rings.get(t.ra)!.push(t);
        t.elev = ground.get(t)!.slice();
      }
    }

    // ---- 桥梁：先按地面算一遍，收集桥头需要的引道抬高 ----
    const lifts = new Map<string, number>();
    const bridgeFit = new Map<Tokens, { y: number[]; liftA: number; liftB: number; short: number }>();
    for (const t of this.tokens) {
      if (!t.b) continue;
      const g = ground.get(t)!;
      const ends = this.endHeights(t, g);
      const gg = g.slice();
      gg[0] = ends[0];
      gg[gg.length - 1] = ends[1];
      const fit = this.fitBridgeToken(t, gg);
      bridgeFit.set(t, fit);
      const ka = this.endKey(t, true);
      const kb = this.endKey(t, false);
      if (fit.liftA > 0.02) lifts.set(ka, Math.max(lifts.get(ka) || 0, Math.min(8, fit.liftA)));
      if (fit.liftB > 0.02) lifts.set(kb, Math.max(lifts.get(kb) || 0, Math.min(8, fit.liftB)));
    }
    this.propagateLift(chains, lifts);

    // ---- 地面链：跨 way 连续，路口/桥台为硬约束 ----
    for (const ch of chains) {
      const pins: Pin[] = [
        { i: 0, y: this.keyHeight(ch.keyA, ch.ground[0]) + (lifts.get(ch.keyA) || 0) },
        { i: ch.ground.length - 1, y: this.keyHeight(ch.keyB, ch.ground[ch.ground.length - 1]) + (lifts.get(ch.keyB) || 0) },
      ];
      for (let i = 1; i < ch.pts.length - 1; i++) {
        const j = this.junctionNear(ch.pts[i][0], ch.pts[i][1], 3.0);
        if (j) pins.push({ i, y: j.y });
      }
      const y = fitAlignment(ch.s, ch.ground, ch.spec, pins);
      for (const part of ch.parts) {
        // 接缝重合点被跳过时，链上的点数会比 token 少 1；必须按实际点数切，
        // 否则后面每个 part 的标高整体错位一格，相邻 10m 会出现几米的假台阶。
        const seg = y.slice(part.off, part.off + part.count);
        if (part.rev) seg.reverse();
        while (seg.length < part.t.p.length) {
          if (part.rev) seg.push(seg[seg.length - 1]);
          else seg.unshift(seg[0]);
        }
        part.t.elev = seg;
      }
    }

    // 先把地面道路在同一个 OSM 节点上的标高统一，再拟合桥隧；
    // 否则桥两端会继承两个相差几十米的端点，11m 的小桥被拉成 400% 的墙。
    this.unifyGroundNodes();

    // ---- 桥：桥头用抬高后的引道标高重算，净空由桥面起拱满足 ----
    for (const t of this.tokens) {
      if (!t.b) continue;
      const g = ground.get(t)!.slice();
      // 40m 以内的是涵洞/小桥，不起拱、不做净空，直接跟地形走：
      // 真给它们 5m 通航净空，11m 的桥会被拉成 400% 的土墙。
      // 但两端仍必须钉到相邻道路的标高（endHeights），否则山地小桥会贴着
      // 谷底而两端道路在山上，151m 的错台就是这么来的。
      if (t.d < 40) {
        const ends = this.endHeights(t, g);
        const gg = g.slice();
        gg[0] = ends[0];
        gg[gg.length - 1] = ends[1];
        t.elev = fitAlignment(stationsOf(t.p), gg, roadSpec(t.c));
        continue;
      }
      const ends = this.endHeights(t, g);
      g[0] = ends[0] + (lifts.get(this.endKey(t, true)) || 0);
      g[g.length - 1] = ends[1] + (lifts.get(this.endKey(t, false)) || 0);
      const fit = this.fitBridgeToken(t, g, bridgeFit.get(t));
      t.elev = fit.y;
    }

    // ---- 隧道：先把 OSM 拆开的 tunnel=yes 串成一条，再整条拟合 ----
    // OSM 常把一条长隧道拆成 2~6 个 way（分幅、分段），旧写法逐 token 独立
    // 分类/拟合，内部接缝会被误判成明挖，隧道中段突然下挖 4~7m；
    // 下沉隧道的 OSM 范围又通常只标闭口段，旧写法把敞开引道塞进闭口段里，
    // 洞顶于是高过地面。这里按“整条隧道”统一分类、统一纵断面。
    const tunnelStats = this.fitTunnelRuns(ground);
    this.wireStepPortals();
    tunnelCoverWarn += tunnelStats.coverWarn;

    // ---- 掉头弧：短、单向，跟地面但限坡 ----
    for (const t of this.tokens) {
      if (!t.uturn) continue;
      const s = stationsOf(t.p);
      t.elev = fitAlignment(s, ground.get(t)!, roadSpec('service'));
    }

    this.buildRoundaboutElevations(rings);
    this.buildRoundaboutMouths();
    this.blendRoundaboutApproaches();

    // ---- 极端填挖兜底：只处理“整条路悬在谷上方 35m 以上”的病态样本 ----
    // 正常路堤/高架不动（threshold 以下原样保留）；一旦超过阈值，整条（含端点）
    // 压回地面包络，否则端点会把错台带给相邻道路。山区长链跨谷是主要来源：
    // 设计坡度 8% 压不住 2.5km 内 160m 的落差，整条路就被抬成空中走廊。
    let extreme = 0;
    for (const t of this.tokens) {
      if (!t.elev || t.elev.length !== t.p.length || t.p.length < 4) continue;
      if (t.b || t.u || t.ra || t.uturn) continue;
      const g = ground.get(t);
      if (!g) continue;
      let hi = -Infinity;
      let lo = Infinity;
      for (let i = 0; i < g.length; i++) {
        const d = t.elev[i] - g[i];
        if (d > hi) hi = d;
        if (d < lo) lo = d;
      }
      if (hi <= 35 && lo >= -40) continue;
      const soft = /^(path|footway|pedestrian|cycleway|track|motorway|trunk)/.test(t.c);
      const capFill = soft ? 30 : 22;
      const capCut = soft ? 35 : 28;
      const e = t.elev.slice();
      for (let i = 0; i < e.length; i++) e[i] = clamp(e[i], g[i] - capCut, g[i] + capFill);
      t.elev = hardLimitProfile(stationsOf(t.p), e, roadSpec(t.c).hardMax ?? 0.12);
      extreme++;
    }
    if (extreme) console.info(`[roads] 极端填挖兜底 ${extreme} 条`);

    // ---- 深路堑收边：所有地面道路都不该有几十米的裸挖方 ----
    // 东进大道 id=1588：1229m 里 36 个点压在 14~23m 深的山体里，u=0、tunnelKind 空、
    // trench 也空 —— 既不是隧道也不是下沉槽。OSM 没给 tunnel 标签，fitAlignment 又只能
    // 按 5% 限坡爬，跟不上这一段 10% 的山体抬升，路就被留在山肚子里；Terrain 随后
    // 沿路基挖方，切出一条 20m 深的峡谷。真实世界这种地形要么打隧道、要么展线，
    // 不会直着切山。这里把挖深压到 10m 以内，多出来的高差交给限坡摊到两端。
    //
    // 2026-12-04：原先只治 motorway/trunk/primary/secondary，注释写"乡道、步道、
    // 盘山路允许深挖方"。实测全图 881 条 token 挖深 >12m，其中 tertiary/unclassified/
    // residential/path 占绝大多数（鼎湖山问鼎路 elev 比 DEM 低 43.8m），Terrain 沿
    // 路基压出来的不是"深挖方"而是 30~40m 高的竖直崖壁（玩家报"山体笔直上天"）。
    // 现在按等级统一收口：机动车道 10m，步道/骑行道 14m（人行小径允许更陡的切坡）。
    // 桥、隧、下沉隧道引道（trench）一律不动。
    this.closeDeepCuts(ground, '初算');

    // ---- 最终硬限坡：构造物/接缝都算完后，按各等级物理极限再投影一次 ----
    // 桥、隧不参与地面道路的 hardMax，但也不能放任两端高差把桥面拉成 300% 的斜墙：
    // 桥给 10%（含引桥），隧道给 5%，只削掉真正的病态段，正常起拱与洞口坡不受影响。
    let hardFixed = 0;
    for (const t of this.tokens) {
      if (!t.elev || t.elev.length !== t.p.length) continue;
      const spec = roadSpec(t.c);
      if (spec.clampInfeasible === false) continue;
      const hm = t.u ? 0.08 : t.b ? 0.25 : spec.hardMax ?? spec.maxGrade;
      const s = stationsOf(t.p);
      const before = t.elev;
      const after = hardLimitProfile(s, before, hm);
      let changed = false;
      for (let i = 0; i < after.length; i++) {
        if (Math.abs(after[i] - before[i]) > 0.05) { changed = true; break; }
      }
      if (changed) {
        t.elev = after;
        hardFixed++;
      }
    }
    console.info(`[roads] 硬限坡修正 ${hardFixed} 条`);
    this.mateCarriageways();
    this.settleUrbanProfile();
    this.weldBridgeEnds();
    // ---- 填挖分类：路面相对原地面差多少 ----
    // 「哪里是高架、哪里是路堤（基围）、哪里是路堑」全部由这一个量决定，后续渲染
    // （护栏、桥墩、挡墙）和物理（下穿净空）都读 t.fill，不要各自再拿 DEM 现算一遍。
    let filled = 0;
    let viaCount = 0;
    for (const t of this.tokens) {
      if (!t.elev || t.elev.length !== t.p.length) continue;
      if (/^(footway|pedestrian|path|steps|cycleway)$/.test(t.c)) continue;
      let mx = 0;
      for (let i = 0; i < t.p.length; i++) {
        const g = this.geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT;
        const d = t.elev[i] - g;
        if (d > mx) mx = d;
      }
      t.fill = mx;
      if (!t.b && !t.u && mx > 2.0) {
        filled++;
        if (mx > 6.0) viaCount++;
      }
    }
    console.info(`[roads] 填方路段 ${filled} 条（其中高差 >6m 的高架/桥头 ${viaCount} 条）`);
    let worstRes = 0;
    let worstTag = '';
    let worstVeh = 0;
    let worstVehTag = '';
    for (const t of this.tokens) {
      if (!t.elev || t.elev.length !== t.p.length) continue;
      const veh = /^(motorway|trunk|primary|secondary|tertiary|residential|service|unclassified|living_street|busway|.*_link)$/.test(t.c);
      for (let i = 1; i < t.p.length; i++) {
        const d = Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
        if (d < 1) continue;
        const g = Math.abs((t.elev[i] - t.elev[i - 1]) / d);
        if (g > worstRes) {
          worstRes = g;
          worstTag = `${t.id}/${t.c}/i${i}/${d.toFixed(1)}m`;
        }
        if (veh && g > worstVeh) {
          worstVeh = g;
          worstVehTag = `${t.id}/${t.c}/i${i}/${d.toFixed(1)}m`;
        }
      }
    }
    console.info(`[roads] 残余最大坡度 ${(worstRes * 100).toFixed(1)}% (${worstTag}) / 机动车 ${(worstVeh * 100).toFixed(1)}% (${worstVehTag})`);
    console.info(
      `[roads] 纵断面 ${Math.round(performance.now() - t0)}ms / 链 ${chains.length} / 桥 ${bridgeFit.size} / 隧道覆土告警 ${tunnelCoverWarn}`
    );
  }

  /**
   * 主辅路 / 对向幅的横向高程均衡（P1）。
   *
   * 问题根因：每条 token 各自按 DEM 拟合纵断面，主线和辅路虽然在同一水平面上，
   * 却会差 0.3~1.5m（东进大道 vs 东进大道辅路实测中位 0.5~0.8m）。
   * 这里按“同名去掉 辅路/匝道/连接线 后缀 + 同 layer + 平行 + 横向距离”分组，
   * 逐对把重叠段拉回同一标高，坡差限制在 2% 以内；桥梁/隧道不参与。
   */
  private buildCorridors() {
    equalizeCorridorElevations(this.tokens, this.geo);
  }

  /**
   * 桥头短引道坡度舒缓。
   *
   * OSM 常把一条辅路在路口处切成两段，桥头那一小段只有 30~60m，
   * 却要独自消化 2~3m 的桥头抬升，结果形成 6%~8% 的陡坡，
   * 与旁边已经提前起坡的主线形成很大的视觉高差（大冲东进大道辅路就是这种）。
   *
   * 这里只处理「短于 90m、坡度明显超过设计值、另一端是路口」的地面引道：
   * 把上游路口整体抬高，再把抬升量沿相交道路按 120m 渐收；
   * 引道本身按全长渐收，桥头端点保持不动，所以不动桥面净空。
   */
  private relieveBridgeApproachGrades() {
    const ends = new Map<string, { t: Tokens; i: number }[]>();
    const bridgeEnd = new Set<string>();
    for (const t of this.tokens) {
      if (!t.elev || t.elev.length !== t.p.length || t.p.length < 2) continue;
      for (const atStart of [true, false]) {
        const i = atStart ? 0 : t.p.length - 1;
        const k = this.endKey(t, atStart);
        const list = ends.get(k) ?? [];
        list.push({ t, i });
        ends.set(k, list);
        if (t.b && !t.u) bridgeEnd.add(k);
      }
    }
    if (!bridgeEnd.size) return;

    const lifts = new Map<string, number>();
    for (const t of this.tokens) {
      if (t.b || t.u || t.ra || t.uturn || t.p.length < 2) continue;
      if (!t.elev || t.elev.length !== t.p.length) continue;
      const n = t.p.length;
      const s = stationsOf(t.p);
      const d = s[n - 1] - s[0];
      // 只治短引道；长引道本来就能把高差摊开。
      if (d < 8 || d > 90) continue;
      const spec = roadSpec(t.c);
      const threshold = Math.max(0.045, (spec.maxGrade ?? 0.05) * 0.9);
      for (const atStart of [true, false]) {
        const iB = atStart ? 0 : n - 1;
        const kB = this.endKey(t, atStart);
        if (!bridgeEnd.has(kB)) continue;
        const iO = atStart ? n - 1 : 0;
        const kO = this.endKey(t, !atStart);
        if ((ends.get(kO)?.length ?? 0) < 2) continue;
        const grade = (t.elev[iB] - t.elev[iO]) / d;
        if (grade <= threshold) continue;
        // 目标 2.5%：既不明显改变桥头标高，也避免把路口抬成一座小土山。
        const delta = Math.min(2.2, (grade - 0.025) * d);
        if (delta < 0.25) continue;
        lifts.set(kO, Math.max(lifts.get(kO) ?? 0, delta));
      }
    }
    if (!lifts.size) return;

    const touched = new Set<Tokens>();
    for (const [k, delta] of lifts) {
      for (const e of ends.get(k) ?? []) {
        const t = e.t;
        if (t.b || t.u || t.ra || t.uturn) continue;
        if (!t.elev || t.elev.length !== t.p.length) continue;
        const n = t.p.length;
        const s = stationsOf(t.p);
        const total = s[n - 1] - s[0];
        if (total < 1) continue;
        // 如果这条 token 的另一端就是桥头，抬升必须在桥头收为零。
        const oppKey = this.endKey(t, e.i !== 0);
        const taper = bridgeEnd.has(oppKey) ? total : Math.min(120, total);
        for (let j = 0; j < n; j++) {
          const dist = Math.abs(s[j] - s[e.i]);
          if (dist >= taper) continue;
          const w = 1 - smoothstep(0, taper, dist);
          if (w <= 0) continue;
          t.elev[j] += delta * w;
          touched.add(t);
        }
      }
    }
    for (const t of touched) {
      let mx = 0;
      for (let i = 0; i < t.p.length; i++) {
        const g = this.geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT;
        const d = t.elev[i] - g;
        if (d > mx) mx = d;
      }
      t.fill = mx;
    }
    console.info(`[roads] 桥头短引道舒缓 ${lifts.size} 个节点 / ${touched.size} 条`);
  }

  /**
   * 同一路名的平行桥面找平（对向幅/双幅桥）。
   *
   * `fitBridge` 是按每条 token 各自的地面/水面净空独立拟合的，两条并排的
   * 对向幅桥会各自起拱：大冲东进大道 8930/8932 东端桥台实测 10.62 vs 8.48，
   * 相差 2.14m；桥头引道也因此一个高一个低。这里只**抬高较低的那条**，
   * 不降低较高桥（避免减少净空），并把抬高量沿相邻地面引道按 120m 渐收。
   *
   * 只配对：同名、同等级、同宽度、同 layer、都是单行桥、平行且中心距 4~40m、
   * 纵向重叠 >40m。高差 >4.0m 的视为不同结构，不碰。
   */
  private alignParallelBridgeDecks() {
    const bridges = this.tokens.filter(
      (t) =>
        t.b === 1 &&
        !t.u &&
        !t.ra &&
        !t.uturn &&
        !!t.n &&
        t.o === 1 &&
        t.p.length >= 2 &&
        !!t.elev &&
        t.elev.length === t.p.length,
    );
    if (bridges.length < 2) return;
    const groups = new Map<string, Tokens[]>();
    for (const t of bridges) {
      const k = `${t.n}|${t.c}|${Math.round(t.w * 2)}|${t.layer ?? 0}`;
      const arr = groups.get(k);
      if (arr) arr.push(t);
      else groups.set(k, [t]);
    }
    const stations = (t: Tokens) => {
      const s = [0];
      for (let i = 1; i < t.p.length; i++) {
        s.push(s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
      }
      return s;
    };
    const nearest = (t: Tokens, x: number, z: number) => {
      let best = { d: Infinity, y: 0 };
      for (let i = 0; i < t.p.length - 1; i++) {
        const ax = t.p[i][0], az = t.p[i][1];
        const bx = t.p[i + 1][0], bz = t.p[i + 1][1];
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz || 1;
        let u = ((x - ax) * dx + (z - az) * dz) / l2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u));
        if (d < best.d) best = { d, y: t.elev[i] + (t.elev[i + 1] - t.elev[i]) * u };
      }
      return best;
    };
    const smooth = (a: number[]) => {
      if (a.length < 3) return a.slice();
      const out = a.slice();
      for (let i = 1; i < a.length - 1; i++) out[i] = (a[i - 1] + a[i] * 2 + a[i + 1]) / 4;
      out[0] = a[0];
      out[a.length - 1] = a[a.length - 1];
      return out;
    };
    const canGrade = (t: Tokens, delta: number[], maxGrade: number) => {
      const s = stations(t);
      for (let i = 0; i < t.p.length - 1; i++) {
        const ds = s[i + 1] - s[i];
        if (ds < 0.5) continue;
        // 只约束“找平新增”的坡度，不拿原有纵坡否决：桥面本身可能是 9% 的
        // 既有陡坡，要求整条都 ≤8% 会让所有这类桥永远配不上对，而这正是
        // 用户看到“平行桥面一高一低”的原因。新增坡度 ≤ 允许坡度即可。
        const gAdd = Math.abs(delta[i + 1] - delta[i]) / ds;
        if (gAdd > maxGrade * 1.05) return false;
      }
      return true;
    };
    // 把抬升量本身压成可行纵坡：最近点采样会在个别点跳 0.5m，直接抬高会
    // 在桥面上留下一道 20% 的折角。这里对 delta 做双向限坡，保留中段抬升。
    const limitDelta = (t: Tokens, delta: number[], maxGrade: number) => {
      const s = stations(t);
      const out = delta.slice();
      for (let pass = 0; pass < 4; pass++) {
        for (let i = 1; i < out.length; i++) {
          const cap = maxGrade * Math.max(0.5, s[i] - s[i - 1]);
          if (out[i] - out[i - 1] > cap) out[i] = out[i - 1] + cap;
        }
        for (let i = out.length - 2; i >= 0; i--) {
          const cap = maxGrade * Math.max(0.5, s[i + 1] - s[i]);
          if (out[i] - out[i + 1] > cap) out[i] = out[i + 1] + cap;
        }
      }
      return out.map((v) => Math.max(0, v));
    };
    const touched = new Set<Tokens>();
    let pairs = 0;
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      for (let ai = 0; ai < list.length; ai++) {
        for (let bi = ai + 1; bi < list.length; bi++) {
          const A = list[ai], B = list[bi];
          if (Math.abs(A.w - B.w) > 1.5) continue;
          if (A.p.length < 2 || B.p.length < 2) continue;
          const ax = A.p[A.p.length - 1][0] - A.p[0][0];
          const az = A.p[A.p.length - 1][1] - A.p[0][1];
          const bx = B.p[B.p.length - 1][0] - B.p[0][0];
          const bz = B.p[B.p.length - 1][1] - B.p[0][1];
          const al = Math.hypot(ax, az) || 1;
          const bl = Math.hypot(bx, bz) || 1;
          const ux = ax / al, uz = az / al;
          if (Math.abs(ux * (bx / bl) + uz * (bz / bl)) < 0.94) continue;
          if (A.bb && B.bb) {
            if (A.bb[2] < B.bb[0] - 40 || B.bb[2] < A.bb[0] - 40) continue;
            if (A.bb[3] < B.bb[1] - 40 || B.bb[3] < A.bb[1] - 40) continue;
          }
          const ds: number[] = [];
          const gaps: number[] = [];
          for (let k = 0; k <= 8; k++) {
            const p = A.p[Math.round((k / 8) * (A.p.length - 1))];
            const q = nearest(B, p[0], p[1]);
            ds.push(q.d);
            gaps.push(q.y - A.elev[Math.round((k / 8) * (A.p.length - 1))]);
          }
          ds.sort((p, q) => p - q);
          const dmed = ds[4];
          if (dmed < 4 || dmed > 40) continue;
          const maxGap = Math.max(...gaps.map(Math.abs));
          if (maxGap < 0.35 || maxGap > 4.0) continue;
          // 纵向重叠：B 的两端投影到 A 的走向上，与 A 的全长求交。
          const proj = (x: number, z: number) => (x - A.p[0][0]) * ux + (z - A.p[0][1]) * uz;
          const b0 = proj(B.p[0][0], B.p[0][1]);
          const b1 = proj(B.p[B.p.length - 1][0], B.p[B.p.length - 1][1]);
          if (Math.min(al, Math.max(b0, b1)) - Math.max(0, Math.min(b0, b1)) < 40) continue;
          const rawA = A.p.map((p, i) => {
            const q = nearest(B, p[0], p[1]);
            return q.d <= dmed + 18 ? Math.max(0, q.y - A.elev[i]) : 0;
          });
          const rawB = B.p.map((p, i) => {
            const q = nearest(A, p[0], p[1]);
            return q.d <= dmed + 18 ? Math.max(0, q.y - B.elev[i]) : 0;
          });
          const maxGrade = Math.max(0.08, roadSpec(A.c).maxGrade ?? 0.05);
          const dA = limitDelta(A, smooth(rawA), maxGrade);
          const dB = limitDelta(B, smooth(rawB), maxGrade);
          if (!canGrade(A, dA, maxGrade) || !canGrade(B, dB, maxGrade)) continue;
          let changed = false;
          for (let i = 0; i < A.p.length; i++) {
            if (dA[i] > 0.02) { A.elev[i] += dA[i]; changed = true; }
          }
          for (let i = 0; i < B.p.length; i++) {
            if (dB[i] > 0.02) { B.elev[i] += dB[i]; changed = true; }
          }
          if (changed) {
            touched.add(A);
            touched.add(B);
            pairs++;
          }
        }
      }
    }
    if (!pairs || !touched.size) return;

    // 桥端抬高量传给相邻地面引道；只在同一 OSM 节点且方向连续时传，
    // 避免把横向交叉路也抬起来。桥端与地面端保持同一标高，`weldBridgeEnds`
    // 之后才不会把刚抬高的桥面又焊回去。
    const ends = new Map<string, { t: Tokens; atStart: boolean }[]>();
    for (const t of this.tokens) {
      if (t.b || t.u || t.ra || t.uturn || !t.elev || t.elev.length !== t.p.length || t.p.length < 2) continue;
      for (const atStart of [true, false]) {
        // 按坐标归并，和 `weldBridgeEnds` 一致：拆分/裁剪出来的 token 常常没有
        // sNode/eNode，按 OSM 节点 id 会漏掉几何上完全重合的桥头引道。
        const p = t.p[atStart ? 0 : t.p.length - 1];
        const k = `${p[0].toFixed(2)}|${p[1].toFixed(2)}`;
        const arr = ends.get(k);
        const e = { t, atStart };
        if (arr) arr.push(e);
        else ends.set(k, [e]);
      }
    }
    const raisedGround = new Set<Tokens>();
    const lift = (t: Tokens, atStart: boolean, delta: number) => {
      if (delta <= 0.02 || !t.elev || t.elev.length !== t.p.length) return;
      const s = stations(t);
      const total = s[s.length - 1] - s[0];
      if (total < 1) return;
      const taper = Math.min(120, total);
      for (let i = 0; i < t.p.length; i++) {
        const dist = Math.abs(s[i] - s[atStart ? 0 : s.length - 1]);
        if (dist >= taper) continue;
        const w = 1 - smoothstep(0, taper, dist);
        if (w <= 0) continue;
        t.elev[i] += delta * w;
        raisedGround.add(t);
      }
    };
    for (const br of touched) {
      for (const atStart of [true, false]) {
        const i = atStart ? 0 : br.p.length - 1;
        // 本轮之前的桥面标高由 `touched` 里的旧值无法直接拿到；用地面端当前
        // 桥面与相邻地面端的差来估计抬升量，宁可少传也不重复累加。
        const bp = br.p[i];
        const k = `${bp[0].toFixed(2)}|${bp[1].toFixed(2)}`;
        const here = br.elev[i];
        for (const e of ends.get(k) ?? []) {
          if (e.t === br) continue;
          const gi = e.atStart ? 0 : e.t.elev.length - 1;
          const bridgeOut = atStart
            ? [br.p[0][0] - br.p[1][0], br.p[0][1] - br.p[1][1]]
            : [br.p[br.p.length - 1][0] - br.p[br.p.length - 2][0], br.p[br.p.length - 1][1] - br.p[br.p.length - 2][1]];
          const groundOut = e.atStart
            ? [e.t.p[0][0] - e.t.p[1][0], e.t.p[0][1] - e.t.p[1][1]]
            : [e.t.p[e.t.p.length - 1][0] - e.t.p[e.t.p.length - 2][0], e.t.p[e.t.p.length - 1][1] - e.t.p[e.t.p.length - 2][1]];
          const bl = Math.hypot(bridgeOut[0], bridgeOut[1]) || 1;
          const gl = Math.hypot(groundOut[0], groundOut[1]) || 1;
          const dot = (bridgeOut[0] * groundOut[0] + bridgeOut[1] * groundOut[1]) / (bl * gl);
          if (Math.abs(dot) < 0.55) continue;
          const delta = here - e.t.elev[gi];
          if (delta > 0.02) lift(e.t, e.atStart, delta);
        }
      }
    }
    for (const t of raisedGround) {
      let mx = 0;
      for (let i = 0; i < t.p.length; i++) {
        const g = this.geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT;
        mx = Math.max(mx, t.elev[i] - g);
      }
      t.fill = mx;
    }
    console.info(`[roads] 平行桥面找平 ${pairs} 对 / 引道 ${raisedGround.size} 条`);
  }

  /**
   * 深路堑收边：把地面道路的裸挖方压回阈值内（机动车道 10m / 步道 14m）。
   *
   * 真实世界山区道路遇到几十米高的山体，要么打隧道、要么展线，不会直着切下去。
   * 但 `fitAlignment` 只能按等级限坡爬，OSM 折线又被 `smoothTokens` 抹圆，
   * 盘山路/乡道在陡坡段会被留在山肚子里 20~44m；`Terrain.buildRoadTop` 随后
   * 沿路基把 20m 栅格压到路面标高，就在坡地上切出几十米高的竖直崖壁
   * （2026-12-04 实测：问鼎路 elev 190.9 / DEM 234.8，切深 43.8m，5m 瓦片上是
   * 一排等距的齿状竖壁）。这里按等级把挖深收口，多出来的高差交给限坡摊到两端。
   *
   * 阈值之外整条不动：填方、正常路堑、桥隧一律不碰。`tag` 只用于区分两次调用。
   */
  private closeDeepCuts(ground: Map<Tokens, number[]> | null, tag: string) {
    if (!ground) return;
    let closed = 0;
    let worst = 0;
    for (const t of this.tokens) {
      // 注意：`t.trench` 可能是全 0 的数组（lowerTunnelApproach 会给沿线的每条都
      // 建一份痕迹数组），空数组在 JS 里也是 truthy —— 直接判 `t.trench` 会把整条
      // 路跳过。只认真正挖过 0.5m 以上的。
      if (t.trench && Math.max(...t.trench) > 0.5) continue;
      if (t.b || t.u || t.tunnelKind || t.ra || t.uturn) continue;
      // 不能直接 `t.elev.length !== t.p.length` 就 continue —— attachToRing /
      // clipAtRoundabout 会给 p 插点而 elev 只补了首值，长度不一致的正是这种
      // 被处理过的进口段。短的按末值补齐再算，不要让整条漏掉。
      if (!t.elev || t.p.length < 4) continue;
      while (t.elev.length < t.p.length) t.elev.push(t.elev[t.elev.length - 1] ?? 0);
      t.elev.length = t.p.length;
      // 人行/骑行小径允许更陡的切坡（现实里就是贴着山壁的栈道），但也不能几十米。
      const trail = /^(path|footway|pedestrian|cycleway|steps|track)$/.test(t.c);
      const capCut = trail ? 14 : 10;
      const g = ground.get(t);
      if (!g) continue;
      // 逐点算 DEM 并存下来复用。最深的那几个点常在 240m 长直段上（地面陡升 24m），
      // 任何等间隔抽样都会跳过它们。
      const hAt: number[] = new Array(g.length);
      let worstH = 0;
      for (let i = 0; i < g.length; i++) {
        const h = Math.max(g[i], this.geo.heightAt(t.p[i][0], t.p[i][1]));
        hAt[i] = h;
        const d = h - t.elev[i];
        if (d > worstH) worstH = d;
      }
      if (worstH <= capCut) continue;
      const s = stationsOf(t.p);
      const e = t.elev.slice();
      for (let i = 0; i < e.length; i++) e[i] = Math.max(e[i], hAt[i] - capCut);
      // 抬完之后再限坡；限坡会把个别点重新压回地里，最后再兜一次底。
      const after = hardLimitProfile(s, e, roadSpec(t.c).hardMax ?? 0.12);
      for (let i = 0; i < after.length; i++) after[i] = Math.max(after[i], hAt[i] - capCut);
      t.elev = after;
      // 填方分类要跟着重算：Props 的护栏按 t.fill 生成，bake:props 也读它。
      let mx = 0;
      for (let i = 0; i < t.p.length; i++) {
        const d = t.elev[i] - (this.geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT);
        if (d > mx) mx = d;
      }
      t.fill = mx;
      closed++;
      if (worstH > worst) worst = worstH;
    }
    if (closed) console.info(`[roads] 深路堑收边(${tag}) ${closed} 条，最深 ${worst.toFixed(1)}m`);
  }

  /**
   * 最终纵断面收口。
   *
   * `buildElevations()` 内部那次硬限坡（1723 行附近）跑在 mateCarriageways /
   * settleUrbanProfile / weldBridgeEnds **之前**，而 buildCorridors（同名主辅路
   * 横向均衡）和 relieveBridgeApproachGrades（桥头引道抬升）又在它之后改高程。
   * 这些后加的逐点偏移没有任何限坡约束，就会在长 token 中段留下 2–6m / <10m 的
   * 局部台阶（实测 975 处，763 处离最近路口 >150m），驾驶时是一次明显的“跳一下”。
   *
   * 这里在全部高程 pass 之后再投影一次：两端仍钉死（路口/桥头标高不能动），
   * 只把中间点摊开；坡度改完重算 t.fill，避免填挖分类沿用旧值。
   */
  private finalizeProfiles(localOnly = false) {
    let fixed = 0;
    for (const t of this.tokens) {
      if (!t.elev || t.p.length < 2) continue;
      if (t.ra || t.uturn) continue;
      // attachToRing / clipAtRoundabout / 进口口袋会给 p 插点而不补 elev，
      // 长度不一致的 token 之前被整条跳过 —— 它们的台阶就一直留到了烘焙里。
      // 短的按末值补齐、长的截断后再限坡。
      if (t.elev.length !== t.p.length) {
        while (t.elev.length < t.p.length) t.elev.push(t.elev[t.elev.length - 1] ?? 0);
        t.elev.length = t.p.length;
      }
      const spec = roadSpec(t.c);
      if (spec.clampInfeasible === false) continue;
      const hm = t.u ? 0.08 : t.b ? 0.25 : spec.hardMax ?? spec.maxGrade;
      const s = stationsOf(t.p);
      if (localOnly) {
        // 路口统一/拉平之后只做“局部台阶”扩散：把 ≤12m 内的 >1.2m 跳变，
        // 在它前后各 70m 的窗口里拉成直线，窗口两端的标高保持不动。
        // 不动整条 token，就不会把路口进口/穿越点的标高改走（P2a 不回升）。
        let hit = 0;
        for (let guard = 0; guard < 12; guard++) {
          let worst = -1, worstK = -1;
          for (let i = 0; i < t.p.length - 1; i++) {
            const ds = s[i + 1] - s[i];
            if (ds > 12) continue;
            const dy = Math.abs(t.elev[i + 1] - t.elev[i]);
            if (dy > 1.2 && dy > worst) { worst = dy; worstK = i; }
          }
          if (worstK < 0) break;
          let a = worstK, b = worstK + 1;
          // 不能只按 70m 站距扩窗：OSM 采样点常常一两百米一个，窗口会只剩两三格，
          // 两端自己的 10m 高差就变成“无法摊开的固定端”。至少要保证两侧各 2 个点。
          while (a > 0 && (s[worstK] - s[a - 1] < 120 || worstK - a < 2)) a--;
          while (b < t.p.length - 1 && (s[b + 1] - s[worstK + 1] < 120 || b - worstK < 2)) b++;
          const ya = t.elev[a], yb = t.elev[b];
          const L = Math.max(1e-3, s[b] - s[a]);
          for (let k = a + 1; k < b; k++) t.elev[k] = ya + ((yb - ya) * (s[k] - s[a])) / L;
          hit++;
        }
        if (!hit) continue;
        fixed++;
      } else {
        const before = t.elev;
        const after = hardLimitProfile(s, before, hm);
        let changed = false;
        for (let i = 0; i < after.length; i++) {
          if (Math.abs(after[i] - before[i]) > 0.03) { changed = true; break; }
        }
        if (!changed) continue;
        t.elev = after;
        fixed++;
      }
      let mx = 0;
      for (let i = 0; i < t.p.length; i++) {
        const g = this.geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT;
        const d = t.elev[i] - g;
        if (d > mx) mx = d;
      }
      t.fill = mx;
    }
    if (fixed) console.info(`[roads] 纵断面${localOnly ? '台阶收口' : '收口'} ${fixed} 条（重限坡并重算 fill）`);
  }


  /** 节点高程索引：同一路口 24m 内、地面相差 <2.2m 的 OSM 节点并成一组，取中值。 */
  private buildNodeHeights() {
    return buildNodeHeights(this.data.junctions, this.geo);
  }

  private nodeInfo!: NodeHeightInfo;

  /** 路网纵坡松弛后的节点标高（优先于 DEM 出图的路口标高）。 */
  private alignHeight: Map<string, number> | null = null;

  /**
   * 以链为边、链端节点为点，做限坡约束松弛。
   * 只约束机动车道：山道/台阶本来就可能 20%~45%，不能拿它去拖动整个路网。
   */
  private relaxNodeHeights(chains: {
    keyA: string;
    keyB: string;
    length: number;
    maxGrade: number;
    ground: number[];
    parts: { t: Tokens }[];
  }[]) {
    const DRIVE = new Set([
      'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential',
      'unclassified', 'living_street', 'service', 'busway',
      'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
    ]);
    interface Edge { a: string; b: string; len: number; g: number }
    const edges: Edge[] = [];
    const h = new Map<string, number>();
    const seed = new Map<string, number>();
    const put = (k: string, v: number) => {
      if (!h.has(k)) { h.set(k, v); seed.set(k, v); }
      return h.get(k)!;
    };
    for (const ch of chains) {
      const a = ch.keyA, b = ch.keyB;
      put(a, this.keyHeight(a, ch.ground[0]));
      put(b, this.keyHeight(b, ch.ground[ch.ground.length - 1]));
      if (!DRIVE.has(ch.parts[0].t.c)) continue;
      if (ch.length < 2) continue;
      edges.push({ a, b, len: ch.length, g: ch.maxGrade });
    }
    // 端点缺少 DEM 兜底时，用链自身地面端补上（keyHeight 对非路口会退化为 0）。
    for (const ch of chains) {
      if (!seed.has(ch.keyA)) h.set(ch.keyA, ch.ground[0]);
      if (!seed.has(ch.keyB)) h.set(ch.keyB, ch.ground[ch.ground.length - 1]);
    }
    const inc = new Map<string, number[]>();
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      let a = inc.get(e.a); if (!a) { a = []; inc.set(e.a, a); } a.push(i);
      let b = inc.get(e.b); if (!b) { b = []; inc.set(e.b, b); } b.push(i);
    }
    const inq = new Uint8Array(edges.length);
    const q: number[] = [];
    const push = (i: number) => {
      if (inq[i]) return;
      inq[i] = 1;
      q.push(i);
    };
    for (let i = 0; i < edges.length; i++) push(i);
    // 单节点相对 DEM 的最大位移。26m 会把山脚的路整体挖成 20m 深槽，
    // 并把桥头拉离地面；6m 相当于一层路堑/路堤，超出的高差交回真实陡坡。
    const CAP = 6;
    let guard = 0;
    let moved = 0;
    while (q.length && guard++ < 240000) {
      const ei = q.pop()!;
      inq[ei] = 0;
      const e = edges[ei];
      const ha = h.get(e.a)!;
      const hb = h.get(e.b)!;
      const over = Math.abs(hb - ha) - e.g * e.len;
      if (over <= 0.02) continue;
      const sg = hb > ha ? 1 : -1;
      const da = (-sg * over) / 2;
      const db = (sg * over) / 2;
      const sa = seed.get(e.a)!, sb = seed.get(e.b)!;
      const na = Math.max(sa - CAP, Math.min(sa + CAP, ha + da));
      const nb = Math.max(sb - CAP, Math.min(sb + CAP, hb + db));
      if (Math.abs(na - ha) < 1e-4 && Math.abs(nb - hb) < 1e-4) continue;
      h.set(e.a, na);
      h.set(e.b, nb);
      moved++;
      for (const k of inc.get(e.a) || []) push(k);
      for (const k of inc.get(e.b) || []) push(k);
    }
    this.alignHeight = h;
    if (moved > 0) {
      let maxShift = 0;
      for (const [k, v] of h) maxShift = Math.max(maxShift, Math.abs(v - (seed.get(k) ?? v)));
      console.info(`[roads] 纵坡松弛 ${moved} 次 / 节点 ${h.size} / 最大调整 ${maxShift.toFixed(1)}m`);
    }
  }

  /** 落在 (x,z) 3m 内的路口高程（跨路口的 token 中间顶点也要被钉住）。 */
  private junctionNear(x: number, z: number, tol: number): { y: number } | null {
    const gx = Math.floor(x / 60), gz = Math.floor(z / 60);
    let best: { y: number } | null = null;
    let bd = tol;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = this.nodeInfo.grid.get(`${gx + dx},${gz + dz}`);
        if (!arr) continue;
        for (const nd of arr) {
          const d = Math.hypot(nd.x - x, nd.z - z);
          if (d < bd) {
            bd = d;
            best = { y: nd.y };
          }
        }
      }
    }
    return best;
  }

  private keyHeight(key: string, fallback: number) {
    const ah = this.alignHeight;
    if (ah) {
      const v = ah.get(key);
      if (v !== undefined) return v;
    }
    const v = this.nodeInfo.byKey.get(key);
    return v === undefined ? fallback : v;
  }

  private endKey(t: Tokens, atStart: boolean): string {
    const r = this.defOf(t);
    const id = atStart ? (t.sNode ?? r?.id[0]) : (t.eNode ?? r?.id[r.id?.length - 1]);
    if (id != null) return `n${id}`;
    const p = atStart ? t.p[0] : t.p[t.p.length - 1];
    return `p${Math.round(p[0] * 10)}_${Math.round(p[1] * 10)}`;
  }

  private endHeights(t: Tokens, g: number[]): [number, number] {
    return [
      this.keyHeight(this.endKey(t, true), g[0]),
      this.keyHeight(this.endKey(t, false), g[g.length - 1]),
    ];
  }

  /**
   * 端点标高统一：同一 OSM 节点上的所有地面道路，标高取中值再互相靠拢，
   * 每次最多挪 4m，挪完把差值摊进整条路（不限端点）。
   * 山区的土路/村道常在同一点差二三十米，这一遍把错台变成顺坡。
   */
  private unifyGroundNodes() {
    const ah = this.alignHeight ?? (this.alignHeight = new Map<string, number>());
    const groups = new Map<string, { t: Tokens; i: number }[]>();
    for (const t of this.tokens) {
      if (t.b || t.u || !t.elev || t.elev.length !== t.p.length) continue;
      const ends: [number, boolean][] = [[0, true], [t.p.length - 1, false]];
      for (const [i, atStart] of ends) {
        const k = this.endKey(t, atStart);
        const list = groups.get(k) ?? [];
        list.push({ t, i });
        groups.set(k, list);
      }
    }
    const touched = new Set<Tokens>();
    for (let iter = 0; iter < 8; iter++) {
      let moved = 0;
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        const ys = list.map((e) => e.t.elev[e.i]).sort((a, b) => a - b);
        const m = ys[ys.length >> 1];
        for (const e of list) {
          const d = m - e.t.elev[e.i];
          if (Math.abs(d) < 0.02) continue;
          e.t.elev[e.i] += clamp(d, -4, 4) * 0.85;
          touched.add(e.t);
          moved++;
        }
      }
      if (!moved) break;
      for (const t of touched) {
        const spec = roadSpec(t.c);
        t.elev = relaxSlopes(stationsOf(t.p), t.elev, spec.hardMax ?? spec.maxGrade);
      }
    }
    for (const t of touched) {
      ah.set(this.endKey(t, true), t.elev[0]);
      ah.set(this.endKey(t, false), t.elev[t.p.length - 1]);
    }
    if (touched.size) console.info(`[roads] 节点标高统一 ${touched.size} 条`);
  }

  /**
   * 把 token 串成“链”：只在度为 2、同名同级、宽度相近的接缝处相连。
   * 纵断面按整条链拟合，跨 OSM way 的坡度才连续，不会每 100m 一个折角。
   */
  private buildChains(ground: Map<Tokens, number[]>) {
    interface Part {
      t: Tokens;
      rev: boolean;
      off: number;
      /** 该 token 实际写进链的点数（接缝重合点会被跳过，可能比 t.p.length 少 1） */
      count: number;
    }
    interface Chain {
      parts: Part[];
      pts: number[][];
      ground: number[];
      s: number[];
      spec: ProfileSpec;
      keyA: string;
      keyB: string;
      length: number;
      maxGrade: number;
    }
    const eligible = (t: Tokens) => !t.b && !t.u && !t.ra && !t.uturn && t.p.length >= 2;
    const keyOf = (t: Tokens, end: 0 | 1) => this.endKey(t, end === 0);
    const adj = new Map<string, { t: Tokens; end: 0 | 1 }[]>();
    for (const t of this.tokens) {
      if (!eligible(t)) continue;
      for (const end of [0, 1] as const) {
        const k = keyOf(t, end);
        let a = adj.get(k);
        if (!a) {
          a = [];
          adj.set(k, a);
        }
        a.push({ t, end });
      }
    }
    const compat = (a: Tokens, b: Tokens) =>
      a.c === b.c && Math.abs(a.w - b.w) <= 4.5 && (!a.n || !b.n || a.n === b.n);
    const used = new Set<Tokens>();
    const chains: Chain[] = [];
    for (const seed of this.tokens) {
      if (!eligible(seed) || used.has(seed)) continue;
      used.add(seed);
      const seq: { t: Tokens; rev: boolean }[] = [{ t: seed, rev: false }];
      // 向前接
      for (const forward of [true, false] as const) {
        while (true) {
          const last = seq[forward ? seq.length - 1 : 0];
          const t = last.t;
          const end: 0 | 1 = forward ? (last.rev ? 0 : 1) : last.rev ? 1 : 0;
          const k = keyOf(t, end);
          const arr = adj.get(k) || [];
          if (arr.length !== 2) break;
          const other = arr.find((e) => e.t !== t);
          if (!other || used.has(other.t) || !compat(t, other.t)) break;
          used.add(other.t);
          const rev = other.end === 1;
          if (forward) seq.push({ t: other.t, rev });
          else seq.unshift({ t: other.t, rev });
        }
      }
      const pts: number[][] = [];
      const gr: number[] = [];
      const parts: Part[] = [];
      for (const q of seq) {
        const src = q.t.p;
        const gsrc = ground.get(q.t)!;
        const off = pts.length;
        let count = 0;
        for (let i = 0; i < src.length; i++) {
          const j = q.rev ? src.length - 1 - i : i;
          const p = src[j];
          if (i === 0 && pts.length) {
            const prev = pts[pts.length - 1];
            if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.05) continue;
          }
          pts.push([p[0], p[1]]);
          gr.push(gsrc[j]);
          count++;
        }
        parts.push({ t: q.t, rev: q.rev, off, count });
      }
      if (pts.length < 2) continue;
      const s = stationsOf(pts);
      const spec = roadSpec(seq[0].t.c);
      const first = seq[0];
      const lastQ = seq[seq.length - 1];
      const keyA = keyOf(first.t, first.rev ? 1 : 0);
      const keyB = keyOf(lastQ.t, lastQ.rev ? 0 : 1);
      chains.push({ parts, pts, ground: gr, s, spec, keyA, keyB, length: s[s.length - 1], maxGrade: spec.maxGrade });
    }
    return chains;
  }

  /**
   * 桥头引道抬高沿链扩散：远端抬升量 = 近端 - 限坡×链长。
   * 这样跨江大桥的引道是连续路堤，而不是在桥台处突然抬高 5m。
   */
  /**
   * 桥头接缝焊接。
   *
   * `fitBridge` 里引道抬升被 `Math.min(6, lift)`（以及 lifts 表的 8m）卡住，桥面端点
   * 常常比对接的引道高出 0.3~10m；渲染出来就是桥台处一道立着的缝，看起来"没连上"。
   * 实测 4810 个桥端里 4010 个与引道差 >0.3m、p50 1.08m。
   *
   * 这里把同一个 OSM 节点上的桥端与地面端拉到同一标高，差值两侧各摊一部分：
   * 桥面允许 8% 坡、最多用 45% 桥长；引道允许 0.8×限坡、最多 400m。
   * 单侧分摊长度必须留在 token 内（另一端的接缝不能被带跑）。
   * 差值 >12m 的不动 —— 那些是 OSM 把高架直接接到谷底道路上的数据错接，
   * 硬焊会把 380m 的桥拽下 70m，比留一道缝更糟。
   */
  private weldBridgeEnds() {
    const ends = new Map<string, { t: Tokens; i: number; dx: number; dz: number }[]>();
    for (const t of this.tokens) {
      if (!t.elev || t.elev.length !== t.p.length) continue;
      for (const atStart of [true, false]) {
        const i = atStart ? 0 : t.p.length - 1;
        // 按坐标归并，不按 OSM 节点 id：有些 token 没有 sNode/eNode（拆分/裁剪产物），
        // 用 id 归并会把「几何上完全重合」的两端分到两组，缝就焊不上。
        const p = t.p[i];
        const q = t.p[atStart ? Math.min(1, t.p.length - 1) : Math.max(0, t.p.length - 2)];
        const dx = p[0] - q[0];
        const dz = p[1] - q[1];
        const l = Math.hypot(dx, dz) || 1;
        const k = `${p[0].toFixed(2)}|${p[1].toFixed(2)}`;
        const list = ends.get(k) ?? [];
        list.push({ t, i, dx: dx / l, dz: dz / l });
        ends.set(k, list);
      }
    }
    const taper = (t: Tokens, i: number, delta: number, grade: number, reach: number) => {
      if (Math.abs(delta) < 0.02) return;
      const s = stationsOf(t.p);
      const n = t.elev.length;
      const total = Math.min(reach, Math.abs(delta) / Math.max(0.005, grade));
      if (total < 1) return;
      const atStart = i === 0;
      // 必须从被焊的那一端开始向里走：从 0 开始遍历时，末端点的 dist 恒等于全长，
      // 第一轮就 break，末端的桥头永远焊不上（东柯大道 B 端 10.90 对 9.09 就是这么留下的）。
      for (let step = 0; step < n; step++) {
        const j = atStart ? step : n - 1 - step;
        const dist = atStart ? s[j] - s[0] : s[n - 1] - s[j];
        if (dist >= total) break;
        t.elev[j] += delta * (1 - smoothstep(0, total, dist));
      }
    };
    let welded = 0;
    let partial = 0;
    let skipped = 0;
    for (const list of ends.values()) {
      if (list.length < 2) continue;
      for (const e of list) {
        if (!e.t.b || e.t.u) continue;
        // 对接臂 = 走向最共线的那一条（路口里常有三四条腿，取中值会焊到隔壁去）。
        // 注意 OSM 的 way 方向是任意的，只能比共线程度，不能比正负。
        let best: (typeof list)[number] | null = null;
        let bestScore = 0.6;
        for (const o of list) {
          if (o.t === e.t) continue;
          const score = Math.abs(e.dx * o.dx + e.dz * o.dz);
          if (score > bestScore) {
            bestScore = score;
            best = o;
          }
        }
        // 没有共线臂时退一步：取高差最小的那条，多半就是同一个接头。
        if (!best) {
          let bd = Infinity;
          for (const o of list) {
            if (o.t === e.t) continue;
            const dd = Math.abs(o.t.elev[o.i] - e.t.elev[e.i]);
            if (dd < bd) {
              bd = dd;
              best = o;
            }
          }
        }
        if (!best) continue;
        const d = best.t.elev[best.i] - e.t.elev[e.i];
        if (Math.abs(d) < 0.05) continue;
        if (Math.abs(d) > 12) {
          skipped++;
          continue;
        }
        // 只动桥面：引道可能同时是别的接缝的一端，改它会牵动别处；
        // 桥台处桥面本来就该落在引道标高上，往下让是物理正确的方向。
        const reach = 0.45 * e.t.d;
        const move = clamp(d, -0.08 * reach, 0.08 * reach);
        taper(e.t, e.i, move, 0.08, reach);
        if (Math.abs(d - move) > 0.05) partial++;
        welded++;
      }
    }
    console.info(`[roads] 桥头接缝焊接 ${welded} 处（分摊不足 ${partial} / 跨层跳过 ${skipped}）`);
  }

  /** 重算单条 token 的填方高度（`Props` 的桥墩/高架判定依赖它）。 */
  private refreshFill(t: Tokens) {
    if (!t.elev || t.elev.length !== t.p.length) return;
    let mx = 0;
    for (let i = 0; i < t.p.length; i++) {
      const g = this.geo.heightAt(t.p[i][0], t.p[i][1]) - ROAD_LIFT;
      const d = t.elev[i] - g;
      if (d > mx) mx = d;
    }
    t.fill = mx;
  }

  /**
   * 最后一个纵断面收口：山岭隧道洞门与对接臂的接缝焊接。
   *
   * 前面的 `alignParallelBridgeDecks()`、`relieveBridgeApproachGrades()`、
   * `weldBridgeEnds()`、`finalizeProfiles()` 都可能再次改动桥头/引道高程，
   * 即使 `fitTunnelRuns()` 里已经按臂端定过洞门，最后仍可能被拉开 0.5~5m。
   * 这里只处理 `mountain`（明挖/下沉隧道的下坡是设计产物），两侧各让一半：
   * 隧道端按 3% 限坡、最多用 60% 洞长；对接臂按 3%、最多用 80% 长度。
   *
   * 只在 fresh build 调用；热启动直接使用已 bake 的 token，不能每次启动重焊。
   */
  private weldTunnelPortals() {
    let welds = 0;
    let partial = 0;
    const touched = new Set<Tokens>();
    for (const t of this.tokens) {
      if (t.tunnelKind !== 'mountain' || !t.u || !t.elev || t.elev.length !== t.p.length) continue;
      if (!isVehicleTunnelClass(t.c)) continue;
      for (const end of [0, 1] as const) {
        const arm = this.portalArm(t, end === 0);
        if (!arm) continue;
        const i = end === 0 ? 0 : t.elev.length - 1;
        let gap = arm.y - t.elev[i];
        if (Math.abs(gap) < 0.05) continue;
        let moved = false;
        // 两轮足够：第一轮各让一半，第二轮吃掉 taper 截断后的残差。
        for (let iter = 0; iter < 2 && Math.abs(gap) > 0.05; iter++) {
          const dt = this.shiftTokenEnd(t, end, gap * 0.5, 0.03, 0.6);
          const ty = t.elev[i];
          const da = this.shiftTokenEnd(arm.t, arm.end, ty - arm.y, 0.03, 0.8, true);
          if (Math.abs(dt) > 0.01 || Math.abs(da) > 0.01) moved = true;
          arm.y += da;
          gap = arm.y - t.elev[i];
        }
        if (moved) {
          welds++;
          touched.add(t);
          touched.add(arm.t);
        }
        if (Math.abs(gap) > 0.1) partial++;
      }
    }
    for (const t of touched) {
      if (t.tunnelKind === 'mountain') {
        t.coverTop = Math.max(...t.elev) + (t.clearance ?? 5.6);
      }
      this.refreshFill(t);
    }
    if (welds) console.info(`[tunnel] 洞口接缝焊接 ${welds} 处（残留 ${partial} 处 >0.1m）`);
  }

  private propagateLift(chains: { keyA: string; keyB: string; length: number; maxGrade: number }[], lifts: Map<string, number>) {
    for (let it = 0; it < 30; it++) {
      let changed = false;
      for (const ch of chains) {
        const a = lifts.get(ch.keyA) || 0;
        const b = lifts.get(ch.keyB) || 0;
        const allow = ch.maxGrade * ch.length;
        if (a > 0.02 && b < a - allow) {
          const v = Math.min(8, a - allow);
          lifts.set(ch.keyB, v);
          changed = true;
        }
        if (b > 0.02 && a < b - allow) {
          const v = Math.min(8, b - allow);
          lifts.set(ch.keyA, v);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  /** 端点处指向“路外”的单位方向（沿路线离开该端）。 */
  private tunnelOutward(t: Tokens, end: 0 | 1): [number, number] {
    const n = t.p.length;
    const i = end === 0 ? 0 : n - 1;
    const j = end === 0 ? 1 : n - 2;
    const dx = t.p[i][0] - t.p[j][0];
    const dz = t.p[i][1] - t.p[j][1];
    const l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  }

  /** 折线上某个里程处的地面标高（线性插值 + groundAt）。 */
  private groundAtStation(pts: number[][], s: number[], dist: number): number {
    let lo = 0, hi = s.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid] <= dist) lo = mid;
      else hi = mid;
    }
    const span = Math.max(1e-6, s[hi] - s[lo]);
    const f = Math.min(1, Math.max(0, (dist - s[lo]) / span));
    const x = pts[lo][0] + (pts[hi][0] - pts[lo][0]) * f;
    const z = pts[lo][1] + (pts[hi][1] - pts[lo][1]) * f;
    return this.geo.groundAt(x, z);
  }

  /**
   * 洞口对接臂：共用同一坐标、方向连续的桥面 / 地面路端点。
   * 桥在这一步之前已经拟合完，直接读它的 `elev`；找不到返回 null。
   *
   * 注意：这里只负责找“哪条 token、哪一端”，不再按高差做二次筛选。
   * 真正的筛选必须在纵断面链里完成——桥面比洞口地形高十几米时，它仍然是
   * 高速的对接臂；以前用 `|arm - 地形| <= 10m` 直接拒绝，才会留下洞门错台。
   */
  private portalArm(t: Tokens, atStart: boolean): { t: Tokens; end: 0 | 1; y: number } | null {
    const p = atStart ? t.p[0] : t.p[t.p.length - 1];
    const out = this.tunnelOutward(t, atStart ? 0 : 1);
    let best: { t: Tokens; end: 0 | 1; y: number; score: number } | null = null;
    for (const c of this.tokens) {
      if (c === t || c.u || !c.elev || c.elev.length !== c.p.length) continue;
      for (const end of [0, 1] as const) {
        const q = end === 0 ? c.p[0] : c.p[c.p.length - 1];
        if (Math.abs(q[0] - p[0]) > 12 || Math.abs(q[1] - p[1]) > 12) continue;
        const gap = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (gap > 12) continue;
        const away = this.tunnelOutward(c, end);
        const dot = -(away[0] * out[0] + away[1] * out[1]);
        if (dot < 0.5) continue;
        const score = dot - gap * 0.08;
        if (!best || score > best.score) {
          best = {
            t: c,
            end,
            y: c.elev[end === 0 ? 0 : c.elev.length - 1],
            score,
          };
        }
      }
    }
    return best ? { t: best.t, end: best.end, y: best.y } : null;
  }

  /**
   * 从 token 的一端向里做一段平滑抬高/压低，返回实际生效的位移。
   *
   * `smoothstep` 的导数是 1.5，因此 `reach = 1.7 * |delta| / maxGrade`
   * 可以把这段过渡控制在限坡以内。端头吃满 delta，到 reach 处归零。
   * 长度不够时按 `maxReachFrac` 截断，宁可少移一点，也不把整条桥/隧拉成陡墙。
   */
  private shiftTokenEnd(
    t: Tokens,
    end: 0 | 1,
    delta: number,
    maxGrade: number,
    maxReachFrac = 0.8,
    linear = false
  ): number {
    if (!t.elev || t.p.length < 2 || Math.abs(delta) < 0.01) return 0;
    while (t.elev.length < t.p.length) t.elev.push(t.elev[t.elev.length - 1] ?? 0);
    t.elev.length = t.p.length;
    const s = stationsOf(t.p);
    const n = t.p.length;
    const L = s[n - 1] - s[0];
    if (L < 2) return 0;
    // 桥梁/引道可以用“等坡度线性过渡”：3% 就是 3%，不在 smoothstep 的
    // 1.5 倍导数上再打一次折。隧道端仍用 smoothstep，避免洞内出现折角。
    const cap = linear ? maxGrade * L * maxReachFrac : (maxGrade * L * maxReachFrac) / 1.5;
    const d = clamp(delta, -cap, cap);
    if (Math.abs(d) < 0.01) return 0;
    const reach = linear
      ? Math.min(L * maxReachFrac, Math.max(1, Math.abs(d) / maxGrade))
      : Math.min(L * maxReachFrac, Math.max(1, (1.7 * Math.abs(d)) / maxGrade));
    if (reach < 1) return 0;
    const atStart = end === 0;
    for (let k = 0; k < n; k++) {
      const i = atStart ? k : n - 1 - k;
      const dist = atStart ? s[i] - s[0] : s[n - 1] - s[i];
      if (dist >= reach) break;
      const k2 = linear ? 1 - dist / reach : 1 - smoothstep(0, reach, dist);
      t.elev[i] += d * k2;
    }
    return d;
  }

  /**
   * 山岭隧道两个洞口的初始标高与“桥/隧同链”修正。
   *
   * 规则：
   * 1. 有对接臂就直接用臂端标高，不再把它和洞口地形比 10m；
   * 2. 两洞口高差超过隧道 3% 限坡能消化的范围时，先压低较高一侧的桥面/
   *    引道，再抬高较低一侧；单侧最多用到 80% 长度，避免把桥的另一端拽走；
   * 3. 仍然分摊不下时返回 residual，由上层日志报出，不再偷偷把洞门按到地形上。
   */
  private mountainPortalHeights(
    armA: { t: Tokens; end: 0 | 1; y: number } | null,
    armB: { t: Tokens; end: 0 | 1; y: number } | null,
    d: number,
    keyA: number,
    keyB: number,
    terrainA: number,
    terrainB: number
  ): { yA: number; yB: number; shifted: number; residual: number } {
    let yA = armA ? armA.y : clamp(keyA, terrainA - 1.5, terrainA + 1.0);
    let yB = armB ? armB.y : clamp(keyB, terrainB - 1.5, terrainB + 1.0);
    // 给竖曲线留 0.2% 余量：3% 是洞内设计上限，不是端点到端点的硬上限。
    const allowed = 0.028 * Math.max(1, d);
    let excess = Math.abs(yB - yA) - allowed;
    let shifted = 0;
    if (excess <= 0.05) return { yA, yB, shifted, residual: 0 };

    if (armA && armB) {
      const high = yB > yA ? armB : armA;
      const low = yB > yA ? armA : armB;
      const down = this.shiftTokenEnd(high.t, high.end, -excess, 0.03, 0.8, true);
      if (Math.abs(down) > 0.01) {
        high.y += down;
        shifted++;
        excess -= Math.abs(down);
      }
      if (excess > 0.05) {
        const up = this.shiftTokenEnd(low.t, low.end, excess, 0.03, 0.8, true);
        if (Math.abs(up) > 0.01) {
          low.y += up;
          shifted++;
          excess -= Math.abs(up);
        }
      }
      yA = armA.y;
      yB = armB.y;
    } else if (armA || armB) {
      const arm = (armA ?? armB)!;
      const other = armA ? yB : yA;
      const dir = other > arm.y ? 1 : -1;
      const move = this.shiftTokenEnd(arm.t, arm.end, dir * excess, 0.03, 0.8, true);
      if (Math.abs(move) > 0.01) {
        arm.y += move;
        shifted++;
        excess -= Math.abs(move);
      }
      yA = armA ? armA.y : yA;
      yB = armB ? armB.y : yB;
    }
    return { yA, yB, shifted, residual: Math.max(0, excess) };
  }

  /**
   * 把 OSM 里被拆开的 tunnel=yes way 串成完整隧道再拟合。
   *
   * 旧实现逐 token 独立分类：一条 5km 山岭隧道被拆成 2~6 段后，中段两端都在
   * 山体里、局部起伏不足 14m，就被判成 `cut`，于是隧道中间突然下挖 4~7m；
   * 每段又各自在端点建洞门，长度看起来一段一段。
   *
   * 新实现：
   * - 按端点 + 同名同级 + 方向连续把 token 串成 run，整条拟合一次；
   * - `mountain` 的洞口由“路面以上实际覆土 ≥1.2m”反推，洞门不再落在山脚外；
   * - `cut`（明挖/下沉）把 OSM 范围当作闭口段，洞身整体压到地下，
   *   敞开引道延伸到相邻地面道路（`lowerTunnelApproach`），不再把引道塞进闭口段；
   * - 短于 55m 且没有地形起伏的“隧道”（涵洞、地下通道）不再生成隧道结构。
   */
  private fitTunnelRuns(ground: Map<Tokens, number[]>) {
    const stats = { coverWarn: 0, skipped: 0, cut: 0, mountain: 0, armShift: 0, residual: 0 };
    const ts = this.tokens.filter((t) => t.u && t.p.length >= 2);
    const adj = new Map<string, { t: Tokens; end: 0 | 1 }[]>();
    for (const t of ts) {
      for (const end of [0, 1] as const) {
        const k = this.endKey(t, end === 0);
        let a = adj.get(k);
        if (!a) { a = []; adj.set(k, a); }
        a.push({ t, end });
      }
    }
    const same = (a: Tokens, b: Tokens) =>
      a.c === b.c && Math.abs(a.w - b.w) <= 6 && (!a.n || !b.n || a.n === b.n);
    const used = new Set<Tokens>();
    const runs: { seq: { t: Tokens; rev: boolean }[]; parts: { t: Tokens; rev: boolean; off: number; count: number; s0: number; len: number }[]; pts: number[][]; g: number[]; s: number[] }[] = [];
    for (const seed of ts) {
      if (used.has(seed)) continue;
      used.add(seed);
      const seq: { t: Tokens; rev: boolean }[] = [{ t: seed, rev: false }];
      for (const forward of [true, false] as const) {
        while (true) {
          const q = forward ? seq[seq.length - 1] : seq[0];
          const end: 0 | 1 = forward ? (q.rev ? 0 : 1) : (q.rev ? 1 : 0);
          const k = this.endKey(q.t, end === 0);
          const out = this.tunnelOutward(q.t, end);
          let best: { t: Tokens; rev: boolean; dot: number } | null = null;
          for (const c of adj.get(k) || []) {
            if (c.t === q.t || used.has(c.t) || !same(q.t, c.t)) continue;
            const away = this.tunnelOutward(c.t, c.end);
            // `away` 指向接缝（沿候选路回到 joint）；连续方向是它的反向。
            const dot = -(away[0] * out[0] + away[1] * out[1]);
            if (dot < 0.5) continue;
            if (!best || dot > best.dot) best = { t: c.t, rev: c.end === 1, dot };
          }
          if (!best) break;
          used.add(best.t);
          if (forward) seq.push({ t: best.t, rev: best.rev });
          else seq.unshift({ t: best.t, rev: best.rev });
        }
      }
      const pts: number[][] = [];
      const g: number[] = [];
      const parts: { t: Tokens; rev: boolean; off: number; count: number; s0: number; len: number }[] = [];
      for (const q of seq) {
        const src = q.t.p;
        const gs = ground.get(q.t)!;
        const off = pts.length;
        let count = 0;
        for (let i = 0; i < src.length; i++) {
          const j = q.rev ? src.length - 1 - i : i;
          const p = src[j];
          if (i === 0 && pts.length) {
            const prev = pts[pts.length - 1];
            if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.05) continue;
          }
          pts.push([p[0], p[1]]);
          g.push(gs[j]);
          count++;
        }
        parts.push({ t: q.t, rev: q.rev, off, count, s0: 0, len: 0 });
      }
      if (pts.length < 2) continue;
      const s = stationsOf(pts);
      for (const part of parts) {
        part.s0 = s[part.off];
        part.len = s[part.off + part.count - 1] - part.s0;
      }
      runs.push({ seq, parts, pts, g, s });
    }

    // 地面道路端点索引：给明挖隧道找敞开引道
    const jointAll = new Map<string, { t: Tokens; end: 0 | 1 }[]>();
    // 跨 OSM 节点的接缝兜底：同一个路口两侧常是两个 node id，endKey 对不上，
    // 官方长引道就会在路口前断掉。这里再按 32m 网格存一份端点，供 choose 就近找。
    const jointNear = new Map<string, { t: Tokens; end: 0 | 1 }[]>();
    for (const t of this.tokens) {
      if (t.u || t.b || t.ra || t.uturn || t.p.length < 2) continue;
      for (const end of [0, 1] as const) {
        const k = this.endKey(t, end === 0);
        let a = jointAll.get(k);
        if (!a) { a = []; jointAll.set(k, a); }
        a.push({ t, end });
        const p = end === 0 ? t.p[0] : t.p[t.p.length - 1];
        const gk = `${Math.floor(p[0] / 32)},${Math.floor(p[1] / 32)}`;
        let b = jointNear.get(gk);
        if (!b) { b = []; jointNear.set(gk, b); }
        b.push({ t, end });
      }
    }

    for (const run of runs) {
      const spec = tunnelSpecFor(run.parts.map((p) => ({ id: p.t.id, n: p.t.n })));
      const CLR = spec?.clearance ?? 5.6;
      const first = run.seq[0];
      const last = run.seq[run.seq.length - 1];
      const keyA = this.endKey(first.t, first.rev ? false : true);
      const keyB = this.endKey(last.t, last.rev ? true : false);
      const nRaw = run.g.length;
      const d = run.s[nRaw - 1];
      // ---- 地面按 25m 重采样，和几何点密度解耦 ----
      // OSM 的 tunnel=yes way 常被切得只剩两三个点跨几公里（广佛肇高速有一条
      // 5 点 / 4235m 的弦，其中一段 3890m 无节点）。旧写法直接拿几何点的地面
      // 分类，`inlandMax` 在 0.14d~0.86d 区间一个样本都取不到，`relief` 退化成 0，
      // 4.2km 的山岭隧道被判成「明挖」，洞身压到全线最低地面以下 60m —— 洞口
      // 于是成了 50m 深的天坑，桥面（125m）和洞口（51m）之间留一道 73m 立墙。
      // 分类和拟合都改用这份等距剖面，几何点多稀疏都不影响隧道形态。
      const sr: number[] = [];
      const gg: number[] = [];
      const m = Math.max(2, Math.ceil(d / 25) + 1);
      for (let k = 0; k < m; k++) {
        const sk = (d * k) / (m - 1);
        sr.push(sk);
        gg.push(this.groundAtStation(run.pts, run.s, sk));
      }
      const gtA = gg[0], gtB = gg[m - 1]; // 洞口原始地形（keyHeight 之前）
      const keyYA = this.keyHeight(keyA, run.g[0]);
      const keyYB = this.keyHeight(keyB, run.g[nRaw - 1]);
      gg[0] = keyYA;
      gg[m - 1] = keyYB;
      const n = m;
      // 洞口对接臂：桥面 / 引道端点。隧道纵断面必须从它起步，不能各自拟合。
      const armA = this.portalArm(first.t, first.rev ? false : true);
      const armB = this.portalArm(last.t, last.rev ? true : false);
      const h0 = gg[0], h1 = gg[n - 1];
      let inlandMax = -Infinity;
      for (let i = 0; i < n; i++) {
        const sm = sr[i];
        if (sm > d * 0.14 && sm < d * 0.86) inlandMax = Math.max(inlandMax, gg[i]);
      }
      if (!Number.isFinite(inlandMax)) inlandMax = Math.max(h0, h1);
      const relief = inlandMax - Math.max(h0, h1);
      let kind: TunnelKind | null = d < 55 && relief < 5 ? null : relief >= 13 && d >= 130 ? 'mountain' : 'cut';
      let y: number[] | null = null;
      let pa = 0;
      let pb = d;

      if (kind === 'mountain') {
        // 洞口标高不再和洞口地形做 10m 比较：桥面/引道就是这条路的对接臂。
        // 二广高速桥面比洞口地形高 15~21m，旧规则把真实桥面拒绝掉，洞门被按到
        // 地形上，才留下“洞口突然下坡”的错台。这里把桥 + 隧当成一条纵断面链：
        // 先取臂端标高；两洞高差超过 3% 可消化范围时，把超出部分反向分摊到
        // 较高一侧的桥/引道，再分摊到较低一侧。
        const saveArmA = armA ? armA.t.elev.slice() : null;
        const saveArmB = armB ? armB.t.elev.slice() : null;
        let portal = this.mountainPortalHeights(armA, armB, d, keyYA, keyYB, gtA, gtB);
        gg[0] = portal.yA;
        gg[n - 1] = portal.yB;
        stats.armShift += portal.shifted;
        stats.residual += portal.residual;
        if (portal.residual > 0.5) {
          console.warn(
            `[tunnel] ${first.t.n || first.t.id} 洞口高差 ${portal.residual.toFixed(1)}m 分摊不下：` +
              `桥/引道长度不足，洞内纵坡已接近 3%`
          );
        }
        let fit = fitTunnel(sr, gg, roadSpec(first.t.c), { clearance: CLR, kind: 'mountain', cover: 6 });

        // 如果“洞门抬到桥面”会让洞身悬在地面以上（二广高速 37/1202 这种
        // 桥面比洞口地形高 15~21m 的短隧道），不要直接把它降级成明挖 ——
        // 那样桥还停在 56m、隧道已经压到 38m，反而制造更大的错台。
        // 先把对接臂往洞口地形拉（桥/引道 6%，留 2% 余量），再重新分摊一次；
        // 只有拉完仍无覆土，才退回明挖。
        if (fit.minCover < 0.6 && d < 320) {
          const terrA = clamp(keyYA, gtA - 1.5, gtA + 1.0);
          const terrB = clamp(keyYB, gtB - 1.5, gtB + 1.0);
          let moved = 0;
          if (armA) {
            const da = this.shiftTokenEnd(armA.t, armA.end, terrA - armA.y, 0.06, 0.9, true);
            if (Math.abs(da) > 0.01) {
              armA.y += da;
              moved++;
            }
          }
          if (armB) {
            const db = this.shiftTokenEnd(armB.t, armB.end, terrB - armB.y, 0.06, 0.9, true);
            if (Math.abs(db) > 0.01) {
              armB.y += db;
              moved++;
            }
          }
          if (moved) {
            portal = this.mountainPortalHeights(armA, armB, d, keyYA, keyYB, gtA, gtB);
            gg[0] = portal.yA;
            gg[n - 1] = portal.yB;
            stats.armShift += portal.shifted;
            stats.residual += portal.residual;
            const fit2 = fitTunnel(sr, gg, roadSpec(first.t.c), {
              clearance: CLR,
              kind: 'mountain',
              cover: 6,
            });
            if (fit2.minCover >= 0.6) fit = fit2;
            else moved = 0;
          }
          if (!moved) {
            kind = 'cut';
            y = null;
            // 这条 run 最终不是山岭隧道，刚才为对接桥面做的臂端调整要撤回，
            // 否则明挖/下沉引道会被一条“已经按山岭隧道抬过的桥”接走。
            if (armA && saveArmA) armA.t.elev = saveArmA;
            if (armB && saveArmB) armB.t.elev = saveArmB;
            gg[0] = keyYA;
            gg[n - 1] = keyYB;
          }
        }
        if (kind === 'mountain') {
          y = fit.y;
          // 洞口就在 OSM 隧道段的两端：这里就是山脚。不要再往山体里退
          // （曾经按“洞顶以上 1.2m 覆土”找洞口，九源隧道要退 164m、埋深 87m，
          // 结果在悬崖上切出一条 20m 宽、160m 长的天沟）。
          // 第一段箱体高出路面 5.6m 是洞门墙，不是浮在平地上的盒子；山体随后自然抬升。
          pa = 0;
          pb = d;
        }
      }

      if (kind === 'cut') {
        // 明挖/下沉隧道：OSM 范围是闭口段，洞身整体压到地下，引道交给相邻道路。
        const highway = first.t.c === 'motorway' || first.t.c === 'trunk';
        const depth = d < 120 ? 6.8 : highway ? 7.8 : 7.2;
        let low = Infinity;
        for (let i = 0; i < n; i++) low = Math.min(low, gg[i]);
        let base = low - depth;
        // 洞口两端必须真的埋在地面以下。短涵洞常常一端挂在桥头/低洼地上，
        // 洞身按全线最低点压下去后，洞口反而高出地面 6m —— 这就是“浮在路边的水泥盒”。
        const portalMin = Math.min(gg[0], gg[n - 1]);
        if (d < 120) {
          if (gg[0] - (base + CLR) < 0.25 || gg[n - 1] - (base + CLR) < 0.25) {
            kind = null;
            y = null;
          }
        } else if (base + CLR > portalMin - 0.7) {
          base = portalMin - CLR - 0.7;
        }
        // 埋深护栏：明挖隧道不可能从地下十几米处开口。洞顶低于两端最低地面
        // 12m 以上，说明它根本不是明挖 —— 是「几个点跨几公里」的山岭隧道被
        // 误判（广佛肇 4.2km / 洞口埋深 49m）。这种情况宁可不按隧道修、
        // 跟着地面走，也不能在山上挖一个 50m 深的天坑。
        if (kind) {
          // 反过来的护栏：明挖隧道必须整段都埋在土里。二广高速那几段
          // 283m/434m 的「隧道」洞顶其实一直露在地面以上，画出来就是两口
          // 搁在谷底的水泥箱子。全段埋在土里的断面不足 60% 就直接不按隧道修。
          let buried = 0;
          for (let i = 0; i < n; i++) if (gg[i] - (base + CLR) >= 0.6) buried++;
          if (buried / n < 0.6) {
            kind = null;
            y = null;
          }
        }
        if (kind) {
          const deep = Math.min(gg[0], gg[n - 1]) - (base + CLR);
          if (d > 900 || deep > 12) {
            kind = null;
            y = null;
          }
        }
        if (kind) {
          y = new Array<number>(n).fill(base);
          pa = 0;
          pb = d;
        }
      }

      if (!kind || !y) {
        stats.skipped++;
        for (const part of run.parts) {
          const t = part.t;
          t.elev = fitAlignment(stationsOf(t.p), ground.get(t)!, roadSpec(t.c));
          t.tunnelKind = undefined;
          t.portalA = 0;
          t.portalB = t.d;
          t.clearance = undefined;
          t.coverTop = undefined;
          // 非车行等级的短洞（涵洞/台阶通道/车库入口）不够长做隧道，就直接当
          // 地面步道：u=0 让地形跟着它压路基，否则 u=1 的窄条会悬在坡面上。
          if (!isVehicleTunnelClass(t.c)) {
            t.u = 0;
            t.layer = 0;
          }
        }
        continue;
      }

      if (kind === 'mountain') stats.mountain++;
      else stats.cut++;

      // 把等距剖面上的标高按里程插值回每个 token 的点。
      // 不能再按 part.off/count 切片：剖面已经重采样，点数和几何点无关。
      const ys = y;
      const yAt = (sg: number) => {
        let lo = 0, hi = n - 1;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (sr[mid] <= sg) lo = mid;
          else hi = mid;
        }
        const span = Math.max(1e-6, sr[hi] - sr[lo]);
        const f = Math.min(1, Math.max(0, (sg - sr[lo]) / span));
        return ys[lo] + (ys[hi] - ys[lo]) * f;
      };
      for (const part of run.parts) {
        const t = part.t;
        const local = stationsOf(t.p);
        const elevScale = part.len > 0.5 ? part.len / Math.max(1e-6, t.d) : 1;
        const elev = new Array<number>(t.p.length);
        for (let i = 0; i < t.p.length; i++) {
          const sl = local[i] * elevScale;
          const sg = part.s0 + (part.rev ? part.len - sl : sl);
          elev[i] = yAt(Math.min(d, Math.max(0, sg)));
        }
        t.elev = elev;
        t.clearance = tunnelClearance(t.c);
        t.tunnelKind = kind;
        t.coverTop = Math.max(...elev) + CLR;
        const scale = part.len > 0.5 ? t.d / part.len : 1;
        if (kind === 'mountain') {
          let la = (pa - part.s0) * scale;
          let lb = (pb - part.s0) * scale;
          if (part.rev) {
            const na = t.d - lb;
            const nb = t.d - la;
            la = na;
            lb = nb;
          }
          t.portalA = clamp(la, 0, t.d);
          t.portalB = clamp(lb, 0, t.d);
          if (t.portalB - t.portalA < 8) t.tunnelKind = undefined;
        } else {
          t.portalA = 0;
          t.portalB = t.d;
        }
      }

      if (kind === 'cut' && isVehicleTunnelClass(first.t.c)) {
        const depth = d < 120 ? 6.8 : first.t.c === 'motorway' || first.t.c === 'trunk' ? 7.8 : 7.2;
        // 官方总长优先：总长 = 闭口段 + 两端敞开引道。OSM 只标闭口段，
        // 缺的引道按 (官方总长 - OSM 闭口段) / 2 反推；没有官方资料才退回坡率估算。
        const need = spec?.officialLength ? Math.max(0, spec.officialLength - d) : 0;
        const ramp = need > 0
          ? Math.min(420, Math.max(90, need / 2))
          : Math.min(260, Math.max(90, depth / 0.035));
        const fp = run.parts[0];
        const lp = run.parts[run.parts.length - 1];
        const usedA = this.lowerTunnelApproach(fp.t, !fp.rev, y[0], ramp, jointAll, jointNear);
        const usedB = this.lowerTunnelApproach(lp.t, lp.rev, y[n - 1], ramp, jointAll, jointNear);
        if (spec?.officialLength) {
          const total = d + usedA + usedB;
          console.info(
            `[tunnel-spec] ${spec.name} 官方 ${spec.officialLength}m / 闭口 ${d.toFixed(0)}m / 当前 ${total.toFixed(0)}m` +
              `（引道 ${usedA.toFixed(0)}+${usedB.toFixed(0)}m）`
          );
        }
      }
      // 非车行等级（地下人行通道 / 车库坡道 / 地下公交站）只保留“埋在地下”的洞身，
      // 不拉敞开引道：它们没有连续的车行纵断面，硬拉一段 200m 的同类道路下坡，
      // 就会把广场/建筑地面整片压低。
      // 但隧道本身仍要“挖”：只在隧道 token 自己的两端做局部坡道，
      // 让洞口从地面下到洞身，不动相邻地面道路，也不在建筑庭院里开天窗。
      if (kind === 'cut' && !isVehicleTunnelClass(first.t.c)) {
        const internalAt = (t: Tokens, atStart: boolean) =>
          (adj.get(this.endKey(t, atStart)) || []).some(
            (o) => o.t !== t && !isVehicleTunnelClass(o.t.c)
          );
        for (let idx = 0; idx < run.parts.length; idx++) {
          const part = run.parts[idx];
          const isFirst = idx === 0;
          const isLast = idx === run.parts.length - 1;
          const single = isFirst && isLast;
          // 只有整条 run 的外端才是洞口；和另一段隧道共用的 OSM 节点是内部接缝，
          // 不能在那里做坡道/开洞，否则一段连续的地下通道会在中间冒出一个出入口。
          const a = (single || (isFirst && !part.rev)) && !internalAt(part.t, true);
          const b = (single || (isLast && !part.rev)) && !internalAt(part.t, false);
          this.shapeTunnelPortalRamp(part.t, a, b);
        }
      }
      if (kind === 'mountain') {
        for (let i = 0; i < n; i++) if (gg[i] - y[i] < 2.5) stats.coverWarn++;
      }
    }
    if (stats.skipped || runs.length) {
      console.info(
        `[roads] 隧道 ${runs.length} 组：山岭 ${stats.mountain} / 明挖 ${stats.cut} / 短洞跳过 ${stats.skipped}` +
          ` / 洞口接臂 ${stats.armShift} / 残留 ${stats.residual.toFixed(1)}m`
      );
    }
    return stats;
  }

  /**
   * 把 `steps` 入口接到相邻的非车行隧道：台阶本身降为地面坡道（u=0），
   * 标高从外端地面降到隧道洞身；隧道那一端打开成洞口。
   *
   * 18590/18599 这类广场下的行人通道在 OSM 里由“长 footway 隧道 + 短 steps
   * 出入口”组成。steps 被短洞规则降成地面后，footway 两端都成了内部接缝，
   * 整条通道就被埋死、没有入口。这里把三者的标高接起来，台阶就是挖开的
   * 行人坡道，footway 在台阶脚下开洞，但不会在广场中间挖竖井。
   */
  private wireStepPortals(): void {
    const tunnels = this.tokens.filter(
      (t) => t.u && t.tunnelKind && !isVehicleTunnelClass(t.c) && t.p.length >= 2
    );
    if (!tunnels.length) return;
    for (const s of this.tokens) {
      if (s.c !== 'steps' || s.u || s.p.length < 2) continue;
      let best: { q: Tokens; qEnd: 0 | 1; sEnd: 0 | 1; d: number } | null = null;
      for (const q of tunnels) {
        for (const qEnd of [0, 1] as const) {
          const qp = qEnd ? q.p[q.p.length - 1] : q.p[0];
          for (const sEnd of [0, 1] as const) {
            const sp = sEnd ? s.p[s.p.length - 1] : s.p[0];
            const d = Math.hypot(qp[0] - sp[0], qp[1] - sp[1]);
            if (d < 1.5 && (!best || d < best.d)) best = { q, qEnd, sEnd, d };
          }
        }
      }
      if (!best) continue;
      const { q, qEnd, sEnd } = best;
      const qy = q.elev[qEnd ? q.elev.length - 1 : 0];
      const other = sEnd ? s.p[0] : s.p[s.p.length - 1];
      const gy = this.geo.groundAt(other[0], other[1]);
      const n = s.p.length;
      const cum: number[] = new Array(n);
      cum[0] = 0;
      for (let i = 1; i < n; i++) {
        cum[i] = cum[i - 1] + Math.hypot(s.p[i][0] - s.p[i - 1][0], s.p[i][1] - s.p[i - 1][1]);
      }
      const total = cum[n - 1] || 1;
      for (let i = 0; i < n; i++) {
        const f = sEnd ? (total - cum[i]) / total : cum[i] / total;
        s.elev[i] = gy + (qy - gy) * smoothstep(0, 1, clamp(f, 0, 1));
      }
      s.u = 0;
      s.layer = 0;
      s.tunnelKind = undefined;
      s.clearance = undefined;
      s.portalInternal = undefined;

      // 台阶接的那一端是洞口，台阶外端是地面入口。
      if (qEnd === 0) {
        q.portalA = 0;
        q.portalInternal = [false, q.portalInternal?.[1] ?? false];
      } else {
        q.portalB = q.d;
        q.portalInternal = [q.portalInternal?.[0] ?? false, false];
      }
    }
  }

  /**
   * 让洞口从地面平滑下到洞身。**不碰相邻地面道路** —— 这是当初广场被
   * 整片压低的根因（`lowerTunnelApproach` 会沿同类 service/footway 一路下压）。
   *
   * `portalA/B` 同步收到坡道末端，这样地形只挖坡道和洞身，不在建筑庭院里
   * 开一圈天窗；`coverTop` 只按洞身内部重算，避免坡道抬到地面后被
   * `cutIsBuried` 误判成“路基”。
   */
  private shapeTunnelPortalRamp(t: Tokens, shapeA = true, shapeB = true): void {
    if (t.tunnelKind !== 'cut' || t.p.length < 3 || t.d < 12 || t.elev.length !== t.p.length) return;
    if (!shapeA && !shapeB) return;
    const n = t.p.length;
    const first = t.p[0];
    const last = t.p[n - 1];
    const gA = this.geo.groundAt(first[0], first[1]);
    const gB = this.geo.groundAt(last[0], last[1]);
    const bA = t.elev[0];
    const bB = t.elev[n - 1];
    const runA = shapeA ? Math.min(t.d * 0.35, tunnelPortalRamp(t.c, gA - bA)) : 0;
    const runB = shapeB ? Math.min(t.d * 0.35, tunnelPortalRamp(t.c, gB - bB)) : 0;
    if (runA < 2 && runB < 2) {
      t.portalInternal = [!shapeA, !shapeB];
      return;
    }

    const s: number[] = new Array(n);
    s[0] = 0;
    for (let i = 1; i < n; i++) {
      s[i] = s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
    }
    const total = s[n - 1] || t.d;
    for (let i = 0; i < n; i++) {
      if (runA >= 2 && s[i] < runA) {
        const f = clamp(s[i] / runA, 0, 1);
        t.elev[i] = gA + (bA - gA) * smoothstep(0, 1, f);
      }
      if (runB >= 2 && total - s[i] < runB) {
        const f = clamp((total - s[i]) / runB, 0, 1);
        t.elev[i] = gB + (bB - gB) * smoothstep(0, 1, f);
      }
    }
    t.portalA = runA >= 2 ? runA : 0;
    t.portalB = runB >= 2 ? total - runB : total;
    t.portalInternal = [runA < 2, runB < 2];

    // 覆土只按真正埋在地下的洞身内部计算；洞口坡道本来就在地面，
    // 把它算进 coverTop 会让 Terrain.cutIsBuried() 判成“不是隧道”。
    let roof = -Infinity;
    for (let i = 0; i < n; i++) {
      if (s[i] >= t.portalA - 0.01 && s[i] <= t.portalB + 0.01) roof = Math.max(roof, t.elev[i]);
    }
    if (!Number.isFinite(roof)) roof = Math.max(bA, bB);
    t.coverTop = roof + (t.clearance || tunnelClearance(t.c));
  }

  /**
   * 下沉隧道敞开引道：从洞门沿相邻地面道路把路面压低，再在 `ramp` 内抬回原标高。
   * 只改 `elev` 和 `trench`，地形由 `Terrain.buildRoadTop()` 跟着路基下挖。
   */
  private lowerTunnelApproach(
    portal: Tokens,
    atStart: boolean,
    bottomY: number,
    rampLen: number,
    jointAll: Map<string, { t: Tokens; end: 0 | 1 }[]>,
    jointNear: Map<string, { t: Tokens; end: 0 | 1 }[]>
  ): number {
    const out = this.tunnelOutward(portal, atStart ? 0 : 1);
    const used = new Set<Tokens>([portal]);
    const choose = (
      from: Tokens,
      end: 0 | 1,
      dir: [number, number]
    ): { t: Tokens; end: 0 | 1; dot: number; score: number } | null => {
      let best: { t: Tokens; end: 0 | 1; dot: number; score: number } | null = null;
      const consider = (c: { t: Tokens; end: 0 | 1 }, exact: boolean, gap = 0) => {
        if (c.t === from || used.has(c.t)) return;
        // OSM 双幅隧道常把洞身画成 14.6m、引道画成 7.3m（白坭），
        // 共用节点时按 10m 容差；跨节点兜底仍严格 6m，避免串到支路。
        if (Math.abs(c.t.w - from.w) > (exact ? 10 : 6)) return;
        const sameClass = c.t.c === from.c;
        const nearClass =
          !exact && gap <= 30 &&
          ((from.c === 'trunk' && c.t.c === 'secondary') || (from.c === 'secondary' && c.t.c === 'trunk'));
        if (!sameClass && !nearClass) return;
        // 共用一个 OSM 节点时，道路在中途改名是正常的（白坭隧道两侧叫梅西大道），
        // 不能因为名字不同就断链；只有跨节点兜底才要求同名，避免串到路口支路。
        if (!exact && from.n && c.t.n && from.n !== c.t.n) return;
        const away = this.tunnelOutward(c.t, c.end);
        // `away` 指向接缝，车辆离开接缝的方向取反。
        const dot = -(away[0] * dir[0] + away[1] * dir[1]);
        if (dot < (exact ? 0.45 : 0.6)) return;
        // 跨节点兜底时优先“离得近”的接续路，避免在并行辅路/对向幅里挑错。
        const score = dot - gap / 40;
        if (!best || score > best.score) best = { t: c.t, end: c.end, dot, score };
      };
      for (const c of jointAll.get(this.endKey(from, end === 0)) || []) consider(c, true);
      if (best) return best;
      // 跨节点兜底：同一个路口两侧 OSM node id 不同时，找 30m 内方向连续的同类道路。
      const p = end === 0 ? from.p[0] : from.p[from.p.length - 1];
      const gx = Math.floor(p[0] / 32);
      const gz = Math.floor(p[1] / 32);
      for (let ax = gx - 1; ax <= gx + 1; ax++) {
        for (let az = gz - 1; az <= gz + 1; az++) {
          for (const c of jointNear.get(`${ax},${az}`) || []) {
            const q = c.end === 0 ? c.t.p[0] : c.t.p[c.t.p.length - 1];
            const gap = Math.hypot(q[0] - p[0], q[1] - p[1]);
            if (gap > 30) continue;
            consider(c, false, gap);
          }
        }
      }
      return best;
    };
    let cur = choose(portal, atStart ? 0 : 1, out);
    if (!cur) return 0;
    const chain: { t: Tokens; start: 0 | 1; len: number }[] = [];
    let guard = 0;
    let prevDir = out;
    while (cur && guard++ < 12) {
      const t = cur.t;
      let len = 0;
      for (let i = 1; i < t.p.length; i++) len += Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
      if (len < 1) break;
      chain.push({ t, start: cur.end, len });
      used.add(t);
      const far: 0 | 1 = cur.end === 0 ? 1 : 0;
      prevDir = this.tunnelOutward(t, far);
      cur = choose(t, far, prevDir);
      if (!cur) break;
      if (chain.reduce((a, b) => a + b.len, 0) >= rampLen) break;
    }
    if (!chain.length) return 0;
    let total = 0;
    for (const c of chain) total += c.len;
    const ramp = Math.min(rampLen, total);
    if (ramp < 12) return 0;
    const first = chain[0];
    const firstIdx = first.start === 0 ? 0 : first.t.p.length - 1;
    const drop = first.t.elev[firstIdx] - bottomY;
    if (drop < 0.6) return 0;
    let dist = 0;
    for (const c of chain) {
      const t = c.t;
      const m = t.p.length;
      const orig = t.elev.slice();
      const cum = new Array<number>(m).fill(0);
      for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
      const trench = t.trench ?? new Array<number>(m).fill(0);
      for (let i = 0; i < m; i++) {
        const local = c.start === 0 ? cum[i] : cum[m - 1] - cum[i];
        const dd = dist + local;
        if (dd >= ramp) continue;
        const k = 1 - smoothstep(0, ramp, dd);
        const nv = orig[i] - drop * k;
        t.elev[i] = nv;
        trench[i] = Math.max(trench[i], orig[i] - nv);
      }
      t.trench = trench;
      dist += cum[m - 1];
    }
    return ramp;
  }


  private fitBridgeToken(
    t: Tokens,
    ground: number[],
    prev?: { y: number[]; liftA: number; liftB: number; short: number }
  ) {
    const spec = roadSpec(t.c);
    const s = stationsOf(t.p);
    const n = t.p.length;
    const water: boolean[] = new Array(n);
    let waterY = -Infinity;
    let anyWater = false;
    for (let i = 0; i < n; i++) {
      const [x, z] = t.p[i];
      const w = this.geo.isWater(x, z);
      water[i] = w;
      if (w) {
        anyWater = true;
        waterY = Math.max(waterY, this.geo.waterLevelAt(x, z));
      }
    }
    const spec0 = specFor(t.n);
    let clearance = spec0 ? spec0.clear + 1.6 : this.isHighway(t) ? 6.2 : 4.6;
    // 十几米的短桥其实是涵洞/小桥，按通航净空起拱会变成 400% 的土包。
    if (t.d < 40) clearance = Math.min(clearance, 1.2 + t.d * 0.045);

    // 陆上桥的结构净高：规范目标（高速/快速 5.0、主干 4.5、其余 3.5），
    // 再按「桥长一半 × 0.85×限坡」折算实际能爬多高 —— 桥太短就不要硬顶，
    // 否则纵坡超限，桥台两头会出现断崖。折算后仍有下限 0.9m（涵洞级）。
    const targetClear = this.isHighway(t) ? 5.0 : /^(primary|secondary)$/.test(t.c) ? 4.5 : 3.5;
    const climbCap = 0.85 * (spec.maxGrade ?? 0.05) * (t.d / 2) * 1.2;
    const minLand = Math.min(targetClear, Math.max(0.9, climbCap));

    const fit = fitBridge(s, ground, spec, {
      water,
      waterY: anyWater ? waterY : 0,
      clearance,
      deck: 1.4,
      minLand,
    });
    if (fit.short > 0.5) console.info(`[roads] 桥 ${t.n || t.id} 净空受桥长限制，仍差 ${fit.short.toFixed(1)}m`);
    void prev;
    return fit;
  }


  /** 同一座环岛使用一个平面标高，中心岛、环道、进口道在节点处不再各高各低。 */
  private buildRoundaboutElevations(rings: Map<number, Tokens[]>) {
    for (const [id, list] of rings) {
      let sx = 0, sz = 0, n = 0;
      const heights: number[] = [];
      for (const t of list) {
        for (const [x, z] of t.p) {
          sx += x;
          sz += z;
          n++;
          heights.push(this.geo.groundAt(x, z));
        }
      }
      if (!n) continue;
      const cx = sx / n;
      const cz = sz / n;
      let rr = 0;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const t of list) {
        for (const [x, z] of t.p) {
          rr += Math.hypot(x - cx, z - cz);
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z);
          maxZ = Math.max(maxZ, z);
        }
      }
      rr /= n;
      const bw = maxX - minX;
      const bh = maxZ - minZ;
      // OSM 偶有把一小段主路误标成 junction=roundabout；这种“环岛”只有 2 个点、
      // 半径上百米，直接当环岛会生成一个巨大的中心岛，必须剔除。
      const bogus = rr > 72 || Math.max(bw, bh) / Math.max(1, Math.min(bw, bh)) > 2.2 ||
        (list.length === 1 && list[0].p.length <= 2 && list[0].d > 80);
      if (bogus) {
        for (const t of list) {
          t.ra = 0;
          // 桥/隧的纵断面已按净空拟合过，这里只摘掉环岛标记，不能再用地面标高覆盖。
          if (t.b || t.u) continue;
          const s = stationsOf(t.p);
          const g = t.p.map((p) => this.geo.groundAt(p[0], p[1]));
          t.elev = fitAlignment(s, g, roadSpec(t.c));
        }
        continue;
      }
      heights.sort((a, b) => a - b);
      const y = heights[Math.floor(heights.length * 0.5)] + 0.12;
      let w = 0;
      for (const t of list) {
        t.elev.fill(y);
        t.rcx = cx;
        t.rcz = cz;
        t.rr = rr;
        w = Math.max(w, t.w);
      }
      // OSM 给环道标的是 4 车道 14.6m；以前一律压到 9.2m，结果环道比进口还窄，
      // 俯拍像“一条细环套着大草岛”。按实际车道宽度取 13m（4 车道），
      // 小环岛仍按 3 车道收窄，避免细环硬塞 4 条线。
      const ringW = Math.min(13.0, w);
      for (const t of list) t.w = Math.min(t.w, ringW);
      const ringLanes = Math.min(4, Math.max(2, Math.floor(ringW / 3.2)));
      this.roundabouts.push({ id, x: cx, z: cz, r: rr, y, w: ringW, lanes: ringLanes });
    }
  }

  /**
   * 进口道在环岛外缘必须顺到环道标高，否则环道和进口各按各的纵坡落地，
   * 接缝处会出现 0.3~1m 的台阶。按距外缘 26m 做 smoothstep 过渡。
   */
  private blendRoundaboutApproaches() {
    if (!this.roundabouts.length) return;
    for (const t of this.tokens) {
      if (t.ra || t.b || t.u) continue;
      for (const rb of this.roundabouts) {
        const ro = rb.r + rb.w / 2;
        for (let i = 0; i < t.p.length; i++) {
          const d = Math.hypot(t.p[i][0] - rb.x, t.p[i][1] - rb.z);
          if (d > ro + 26 || d < ro - 3) continue;
          const k = clamp(1 - (d - ro) / 26, 0, 1);
          const w = k * k * (3 - 2 * k);
          t.elev[i] = t.elev[i] * (1 - w) + rb.y * w;
        }
      }
    }
  }

  /**
   * 识别每座环岛的进口“嘴”。OSM 把环岛进口/出口拆成一条条单向 link，
   * 端点多落在环道外缘附近；这里按端点方位归并成嘴，后面用它断开外缘白线、
   * 画让行虚线，避免一圈白线横着切在每一条进出路上。
   */
  private buildRoundaboutMouths() {
    if (!this.roundabouts.length) return;
    for (const rb of this.roundabouts) {
      const ro = rb.r + rb.w / 2;
      const cand: { bearing: number; width: number }[] = [];
      for (const t of this.tokens) {
        if (t.ra || t.p.length < 2) continue;
        const n = t.p.length;
        const d0 = Math.hypot(t.p[0][0] - rb.x, t.p[0][1] - rb.z);
        const d1 = Math.hypot(t.p[n - 1][0] - rb.x, t.p[n - 1][1] - rb.z);
        const atStart = d0 <= d1;
        const d = atStart ? d0 : d1;
        const far = Math.max(d0, d1);
        // 真正的进口：一端贴在环道附近，另一端要伸出去；只是从环岛旁边擦过的路不算。
        // 窗口必须给到 ro+24：OSM 的 link 常在离环缘 10~20m 处就断（id4 东侧 3326 在
        // ro+10.8、东南 3327 在 ro+16），卡 ro+6 会让这些进口整个漏掉——不鼓包、不断
        // 外缘白线、也没有让行虚线，俯拍就是“环是环、路是路”各画各的。
        if (d < ro - 12 || d > ro + 24 || far < ro + 30) continue;
        const p = atStart ? t.p[0] : t.p[n - 1];
        const bearing = Math.atan2(p[0] - rb.x, -(p[1] - rb.z));
        cand.push({ bearing, width: t.w });
      }
      cand.sort((a, b) => a.bearing - b.bearing);
      const mouths: { bearing: number; width: number }[] = [];
      for (const c of cand) {
        let merged = false;
        for (const m of mouths) {
          let da = c.bearing - m.bearing;
          while (da > Math.PI) da -= Math.PI * 2;
          while (da < -Math.PI) da += Math.PI * 2;
          // 同一股进口被 OSM 拆成多条 link 时，8° 内归并成一个嘴。
          if (Math.abs(da) < 0.14) {
            m.width = Math.max(m.width, c.width);
            m.bearing = (m.bearing + c.bearing) / 2;
            merged = true;
            break;
          }
        }
        if (!merged) mouths.push({ bearing: c.bearing, width: Math.min(rb.w + 0.7, c.width) });
      }
      for (const m of mouths) m.width = Math.min(m.width, rb.w + 0.7);
      // 环道出口/入口的方向在 OSM 单向 link 里并不可靠，只保留“有路接进来”的方位，
      // 用于断开外缘白线、人行道；不再维护 entry 标志。
      rb.mouths = mouths;
      // 拓扑实体可用时，用精确 entries 覆盖"按端点距离猜"的 mouths。
      // entries 来自拓扑层（环上节点 + 出腿，双幅/多腿已合并），比 ro±24m 的几何筛准。
      const trb = matchTopoRoundabout(rb.x, rb.z, rb.r, rb.id);
      if (trb && trb.entries.length >= 2) {
        rb.mouths = mouthsFromEntries(trb, rb.w);
        rb.topoId = trb.id;
        rb.entries = trb.entries.map((e) => ({
          angle: e.angle,
          outBearing: e.outBearing,
          w: e.w,
          legs: e.legs.map((l) => ({ ...l })),
        }));
      }
    }
    const hit = this.roundabouts.filter((r) => r.topoId !== undefined);
    const miss = this.roundabouts.filter((r) => r.topoId === undefined);
    console.info(
      `[roads] 环岛 ${this.roundabouts.length} 个，拓扑覆盖 ${hit.length}（id ${hit.map((r) => r.id).join(',')}）` +
        ` / 未覆盖 ${miss.length}（${miss.map((r) => `${r.id}:R${r.r.toFixed(1)}@${r.x.toFixed(0)},${r.z.toFixed(0)}`).join(' ')}）`
    );
  }

  private ringMouthAt(rb: Roundabout, a: number, extra = 0) {
    if (!rb.mouths || !rb.mouths.length) return false;
    const ro = rb.r + rb.w / 2;
    const b = a + Math.PI / 2;
    for (const m of rb.mouths) {
      let da = b - m.bearing;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      // 断开宽度不得超过环道本身的宽度：OSM 把同一股进出口拆成两条 link 时
      // 归并取的是最大宽度，直接用它会在环道上抹掉一圈比进口还宽的白线缺口，
      // 俯拍就是一块没有车道线的黑板。
      const mw = Math.min(m.width, rb.w + 0.4);
      const half = Math.asin(Math.min(0.94, (mw / 2) / ro));
      if (Math.abs(da) < half + extra) return true;
    }
    return false;
  }

  /** 沿 token 的里程取点（线性插值）。 */
  pointAtDist(t: Tokens, s: number): [number, number] {
    let acc = 0;
    const q = clamp(s, 0, t.d);
    for (let i = 1; i < t.p.length; i++) {
      const a = t.p[i - 1];
      const b = t.p[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      if (acc + len >= q) {
        const f = (q - acc) / len;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
      acc += len;
    }
    const last = t.p[t.p.length - 1];
    return [last[0], last[1]];
  }

  elevAtDist(t: Tokens, s: number) {
    let acc = 0;
    const q = clamp(s, 0, t.d);
    for (let i = 1; i < t.p.length; i++) {
      const a = t.p[i - 1];
      const b = t.p[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      if (acc + len >= q) {
        const f = (q - acc) / len;
        return t.elev[i - 1] + (t.elev[i] - t.elev[i - 1]) * f;
      }
      acc += len;
    }
    return t.elev[t.elev.length - 1];
  }

  private isHighway(t: Tokens) {
    return t.c === 'motorway' || t.c === 'trunk' || t.c === 'primary' || t.c === 'secondary';
  }

  private buildConnections() {
    // 按“段”登记，而不是按原始 way：splitAtNodes 之后，从节点中间穿过的路
    // 已经变成两段，首尾节点就是路口节点，转向图才看得到这条腿。
    for (const t of this.tokens) {
      if (t.drop) continue;
      const s = t.sNode;
      const e = t.eNode;
      if (s != null) {
        if (!this.connections.has(s)) this.connections.set(s, []);
        this.connections.get(s)!.push({ token: t, dir: 1 });
      }
      if (e != null) {
        if (!this.connections.has(e)) this.connections.set(e, []);
        this.connections.get(e)!.push({ token: t, dir: -1 });
      }
    }
  }

  /**
   * 平交路口各进口必须落在同一个标高上。DEM 逐点采样会让同一个路口的不同方向差 20~60cm，
   * 铺面接缝、斑马线悬空/埋进沥青都是这个原因。这里以路口为圆心，把各进口端点在 30m 内
   * 用 smoothstep 拉平到同一高度；立交/桥梁（高差>2.5m）不动。
   */
  private unifyJunctionElevations() {
    for (let pass = 0; pass < 3; pass++) {
      for (const j of this.data.junctions) {
        const arms = (this.connections.get(j.id) || []).filter((c) => !c.token.b && !c.token.u);
        if (arms.length < 2) continue;
        const vals: number[] = [];
        for (const c of arms) {
          const t = c.token;
          const i = c.dir === 1 ? 0 : t.elev.length - 1;
          if (Number.isFinite(t.elev[i])) vals.push(t.elev[i]);
        }
        if (vals.length < 2) continue;
        vals.sort((a, b) => a - b);
        // 旧逻辑：高差 > 2.5m 直接跳过对齐。城区相邻两条路各自从 DEM 采样，
        // 相差 3~6m 是常态，跳过的结果就是两条 ribbon 在路口硬错台 ——
        // 车过路口会"跳一下"，铺装接缝还露出一条台阶。实测邻路错台 p99 4.9m。
        // 现在改成按高差给 blend：差多少就用多长的坡去消化，只有真正的
        // 立交/桥隧（>14m）才放过。
        const span = vals[vals.length - 1] - vals[0];
        if (span > 14) continue;
        const blend = Math.min(150, 30 + span * 14);
        const target = vals[Math.floor(vals.length / 2)];
        for (const c of arms) {
          const t = c.token;
          const n = t.p.length;
          const start = c.dir === 1 ? 0 : n - 1;
          const step = c.dir === 1 ? 1 : -1;
          let acc = 0;
          for (let k = start, m = 0; k >= 0 && k < n; k += step, m++) {
            if (m > 0) {
              const a = t.p[k - step];
              const b = t.p[k];
              acc += Math.hypot(b[0] - a[0], b[1] - a[1]);
            }
            if (acc > blend) break;
            const u = 1 - acc / blend;
            const w = u * u * (3 - 2 * u);
            t.elev[k] = t.elev[k] + (target - t.elev[k]) * w;
          }
        }
      }
    }
  }

  /** 建立“路口节点 → 从该点穿过的 token 顶点”索引（只收内部顶点，端点交给 connections）。 */
  private buildThroughIndex() {
    const cell = 32;
    const grid = new Map<string, { id: number; x: number; z: number }[]>();
    for (const j of this.data.junctions) {
      const gx = Math.floor(j.x / cell);
      const gz = Math.floor(j.z / cell);
      const key = `${gx},${gz}`;
      let arr = grid.get(key);
      if (!arr) {
        arr = [];
        grid.set(key, arr);
      }
      arr.push({ id: j.id, x: j.x, z: j.z });
    }
    for (const t of this.tokens) {
      if (t.p.length < 3 || t.b || t.u || t.uturn) continue;
      for (let i = 1; i < t.p.length - 1; i++) {
        const [x, z] = t.p[i];
        const gx = Math.floor(x / cell);
        const gz = Math.floor(z / cell);
        for (let ax = gx - 1; ax <= gx + 1; ax++) {
          for (let az = gz - 1; az <= gz + 1; az++) {
            const arr = grid.get(`${ax},${az}`);
            if (!arr) continue;
            for (const j of arr) {
              if (Math.hypot(j.x - x, j.z - z) > 2.4) continue;
              let list = this.throughAt.get(j.id);
              if (!list) {
                list = [];
                this.throughAt.set(j.id, list);
              }
              list.push({ t });
            }
          }
        }
      }
    }
  }

  /** 在 token 折线上找离 (x,z) 最近的点，返回位置、切向和插值标高。 */
  private nearestOnToken(t: Tokens, x: number, z: number) {
    let best = { d: Infinity, x: t.p[0][0], z: t.p[0][1], tx: 1, tz: 0, y: t.elev[0] ?? 0, i: 0 };
    for (let i = 0; i < t.p.length - 1; i++) {
      const a = t.p[i];
      const b = t.p[i + 1];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const l2 = dx * dx + dz * dz || 1;
      let u = ((x - a[0]) * dx + (z - a[1]) * dz) / l2;
      u = Math.max(0, Math.min(1, u));
      const px = a[0] + dx * u;
      const pz = a[1] + dz * u;
      const d = Math.hypot(x - px, z - pz);
      if (d < best.d) {
        const l = Math.sqrt(l2);
        best = { d, x: px, z: pz, tx: dx / l, tz: dz / l, y: (t.elev[i] ?? 0) + ((t.elev[i + 1] ?? 0) - (t.elev[i] ?? 0)) * u, i };
      }
    }
    return best;
  }

  /**
   * 低级道路路口不画人行横道：全部进口都是 service / residential / living_street /
   * unclassified / track，且最宽进口不足 9.5m。只要有一条 motorway~tertiary
   * （含 _link），或本身是较宽的城市支路，就仍按正常路口画。
   * 这不是按“看起来像不像”猜，而是按 OSM 等级 + 实际宽度判：低等级窄路
   * 没有人行横道，主干路/次干路/支路正常保留。
   */
  private isMinorCrossing(outside: { t?: Tokens; width: number }[]): boolean {
    const arms = outside.filter((o) => !!o.t);
    if (!arms.length) return true;
    const major = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;
    if (arms.some((o) => major.test(o.t!.c))) return false;
    const maxW = Math.max(...arms.map((o) => o.width));
    return maxW < 9.5;
  }

  /** 把行人上下文（独立 footway 点、建筑中心点）各建一次 50m 网格。 */
  private ensureContextGrids() {
    if (this.walkGrid && this.buildingGrid) return;
    const walk = new Map<string, number[]>();
    const bld = new Map<string, number[]>();
    const push = (m: Map<string, number[]>, x: number, z: number) => {
      const key = `${Math.floor(x / this.contextCell)},${Math.floor(z / this.contextCell)}`;
      let a = m.get(key);
      if (!a) m.set(key, (a = []));
      a.push(x, z);
    };
    const walkKinds = new Set(['footway', 'pedestrian', 'cycleway', 'steps', 'path']);
    for (const t of this.tokens) {
      if (!walkKinds.has(t.c) || t.d < 4) continue;
      for (const p of t.p) push(walk, p[0], p[1]);
    }
    for (const b of this.geo.world.buildings) {
      if (!b.p.length) continue;
      let x = 0;
      let z = 0;
      for (const q of b.p) {
        x += q[0];
        z += q[1];
      }
      push(bld, x / b.p.length, z / b.p.length);
    }
    this.walkGrid = walk;
    this.buildingGrid = bld;
  }

  private nearContext(grid: Map<string, number[]>, x: number, z: number, r: number): boolean {
    const i0 = Math.floor((x - r) / this.contextCell);
    const i1 = Math.floor((x + r) / this.contextCell);
    const j0 = Math.floor((z - r) / this.contextCell);
    const j1 = Math.floor((z + r) / this.contextCell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const a = grid.get(`${i},${j}`);
        if (!a) continue;
        for (let n = 0; n < a.length; n += 2) {
          if (Math.hypot(a[n] - x, a[n + 1] - z) <= r) return true;
        }
      }
    }
    return false;
  }

  /**
   * 低需求路口降噪：两车道（最宽进口 < 9.5m）且 20m 内没有独立人行道、
   * 40m 内没有建筑时，不画斑马线。9.5m 是 3 车道门槛（2×3.5+0.6=7.6，
   * 3×3.5+0.6=11.1）；不是按道路等级开口子，否则 primary+residential 的
   * 两车道 T 会全部回来。建筑只是城区辅助证据，不单独作为主判据。
   */
  private isQuietCrossing(x: number, z: number, outside: JunctionArm[]): boolean {
    const arms = outside.filter((o) => !!o.t);
    if (!arms.length) return true;
    const maxW = Math.max(...arms.map((o) => o.width));
    if (maxW >= 9.5) return false;
    this.ensureContextGrids();
    if (this.nearContext(this.walkGrid!, x, z, 20)) return false;
    if (this.nearContext(this.buildingGrid!, x, z, 40)) return false;
    return true;
  }

  private nearRoundabout(x: number, z: number, pad = 8): boolean {
    return this.roundabouts.some((rb) => Math.hypot(x - rb.x, z - rb.z) < rb.r + rb.w / 2 + pad);
  }

  private buildJunctionInfo() {
    // 进口识别只认机动车道。**必须带上市区连接线（`*_link`）**：
    // 全图有 2556 条 primary/secondary/tertiary/motorway/trunk_link 挂在路口端点上，
    // 之前用 `^(motorway|...|service)$` 锚定匹配会把它们全过滤掉，
    // 4653 个三岔以上的路口里 2110 个（45%）因此少腿，斑马线跟着缺一条边。
    // motorway_link / trunk_link 仍然排除：高速匝道口没有行人过街。
    const CLASS_RE = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|primary_link|secondary_link|tertiary_link)$/;
    for (const j of this.data.junctions) {
      let radius = (this.nodeWidth.get(j.id) || 5) + 3.8;
      const outside: JunctionArm[] = [];
      // 记录已收进口的「方向 + 端点位置」。去重必须同时看这两个量：
      // 只看方向时，**双向分离式道路 / 对向车道那两幅 way 方向完全一致**，第二幅
      // 会被当成重复直接吞掉 —— 结果就是一条路只有一侧有斑马线，另一侧（常常是
      // 对向车道那幅）一条白杠都没有（用户报"有对向车道却没有"就是这个）。
      // 同一个 OSM 节点上真正重复的 way，端点是几乎重合的（< 2.5m），用距离兜住。
      const seen: { b: number; x: number; z: number; w: number }[] = [];
      const pushArm = (px: number, pz: number, qx: number, qz: number, width: number, tok?: Tokens) => {
        let ox = qx - px;
        let oz = qz - pz;
        const len = Math.hypot(ox, oz) || 1;
        ox /= len;
        oz /= len;
        // 进口朝向：正常情况用 `pts[0]→pts[1]`（真实行车方向，两幅平行、能对齐）；
        // 只有 way 在路口节点上带**急弯**时才改用「路口中心 → 进口点」——
        // 那种 way 的 `pts[0]→pts[1]` 是弯道切向，会把整组斑马线画歪
        // （实测正隆一街四条腿全被画成南北向，而路本身是 30°/60° 斜交）。
        // GB 5768.3 5.8.4：白条应与行车方向平行。
        const bearingPQ = Math.atan2(ox, -oz);
        const dx2 = px - j.x;
        const dz2 = pz - j.z;
        const dl = Math.hypot(dx2, dz2);
        const bearingC = dl >= 3 ? Math.atan2(dx2 / dl, -dz2 / dl) : bearingPQ;
        let dBend = Math.abs(Math.atan2(Math.sin(bearingPQ - bearingC), Math.cos(bearingPQ - bearingC)));
        if (dBend > Math.PI / 2) dBend = Math.PI - dBend;
        const bearing = dBend > 0.78 ? bearingC : bearingPQ;
        // 同一条路被 OSM 拆成两个相邻节点（相距 3~6m）时，两条臂方向几乎相同、
        // 宽度也相同 —— 必须只留一条，否则同一个断面会叠出前后两排白条。
        // 分幅路的对向幅虽然也平行，但宽度通常差 2m 以上，不会被误吞。
        const dup = seen.some((s) => {
          const da = Math.abs(Math.atan2(Math.sin(bearing - s.b), Math.cos(bearing - s.b)));
          const dd = Math.hypot(px - s.x, pz - s.z);
          return da < 0.2 && dd < 6 && Math.abs(s.w - width) < 1.5;
        });
        if (dup) return;
        seen.push({ b: bearing, x: px, z: pz, w: width });
        outside.push({ x: px, z: pz, width, bearing, t: tok });
      };
      // 直接用 connections 索引（节点 id -> 相连道路）取进口，避免对每个路口全量扫描两万条道路。
      for (const conn of this.connections.get(j.id) || []) {
        const r = conn.token;
        if (r.b || r.u || r.uturn) continue;
        if (!CLASS_RE.test(r.c)) continue;
        const first = conn.dir === 1;
        const pts = r.p;
        if (pts.length < 2) continue;
        const p = first ? pts[0] : pts[pts.length - 1];
        const q = first ? pts[Math.min(1, pts.length - 1)] : pts[Math.max(0, pts.length - 2)];
        pushArm(p[0], p[1], q[0], q[1], r.w, r);
      }
      // 节点落在 way 中间的情况：该 way 从路口穿过去，connections 里没有它，
      // 但它同样有两个进口，必须补上，否则只有两条腿有斑马线/停止线。
      const through = this.throughAt.get(j.id) || [];
      for (const { t } of through) {
        if (t.b || t.u || !CLASS_RE.test(t.c)) continue;
        const hit = this.nearestOnToken(t, j.x, j.z);
        if (hit.d > 3.2) continue;
        if (Math.abs(hit.y - this.geo.heightAt(j.x, j.z)) > 3.0) continue;
        const reach = 12;
        pushArm(hit.x, hit.z, hit.x - hit.tx * reach, hit.z - hit.tz * reach, t.w);
        pushArm(hit.x, hit.z, hit.x + hit.tx * reach, hit.z + hit.tz * reach, t.w);
      }
      // ── 拓扑层双幅合并 ──
      // 一条分离式道路的两个半幅在同一个 OSM 节点上各挂一个 token 端点，
      // outside 里就变成两条方向几乎相同、间距 8~20m 的假腿。几何去重
      // （方向差<0.2 && 距离<6 && 宽度差<1.5）只吃得掉 6m 以内的，
      // 分离式主干路中距普遍 10~20m，全部漏网 —— 4 岔算成 5/6 岔，
      // 半径、斑马线、转角、整板全跟着错。
      // 拓扑层已按「平行 + 横向 3~16m + 同层 + 宽度差」判过并给出 pairs（每组 2~3 条腿），
      // 这里按组精确合并：保留最宽的一条，bearing 取组内向量和。
      const tn = topoNodeAt(j.x, j.z);
      if (tn && tn.pairs.length && outside.length >= 3) {
        const kill = new Set<number>();
        const pickArm = (target: number) => {
          let best = -1;
          let bd = 0.3;
          for (let i = 0; i < outside.length; i++) {
            if (kill.has(i)) continue;
            const da = Math.abs(
              Math.atan2(Math.sin(outside[i].bearing - target), Math.cos(outside[i].bearing - target))
            );
            if (da < bd) {
              bd = da;
              best = i;
            }
          }
          return best;
        };
        for (const grp of tn.pairs) {
          if (grp.length < 2) continue;
          const idx: number[] = [];
          for (const li of grp) {
            const leg = tn.legs[li];
            if (!leg) continue;
            const i = pickArm(leg.bearing);
            if (i >= 0 && !idx.includes(i)) idx.push(i);
          }
          if (idx.length < 2) continue;
          // 只合并机动车道 token，且宽度差 < 10m（防止吞掉真支路）
          const arms = idx.filter((i) => outside[i].t && !outside[i].t!.b && !outside[i].t!.u);
          if (arms.length < 2) continue;
          const ws = arms.map((i) => outside[i].width);
          if (Math.max(...ws) - Math.min(...ws) > 10) continue;
          let sx = 0;
          let sz = 0;
          let keep = arms[0];
          for (const i of arms) {
            sx += Math.sin(outside[i].bearing);
            sz += Math.cos(outside[i].bearing);
            if (outside[i].width > outside[keep].width) keep = i;
          }
          outside[keep].bearing = Math.atan2(sx, sz);
          outside[keep].width = Math.max(...ws);
          for (const i of arms) if (i !== keep) kill.add(i);
        }
        for (const i of [...kill].sort((a, b) => b - a)) outside.splice(i, 1);
        if (kill.size) this.topoPairsMerged += kill.size;
      }
      // ── 拆掉 OSM 内部短连接，避免把“两个 T 形错位口”误当成一个 6 岔 ──
      // 现实中的多岔（≥5）几乎都会改造成 ≤4 岔，或拆成两个 T 形错位口；
      // 直接按一个巨型路口铺装，会出现中间停车线、斑马线悬空、冲突点爆炸。
      // 但“只有一根短腿”的 4 岔不是内部连接：`943/356` 的 `11457` 只有 23.9m，
      // 它正是东进大道辅路跨罗隐路的第四条腿。旧写法把任何 <28m 的腿都筛掉，
      // 结果两个节点都变成三岔（绿色 3 就是这么来的）。只有**两根及以上**短腿
      // 时才当作分幅路中间的连接段/错位 T 形口处理。
      const shortArms = outside.filter((o) => o.t && o.t.d < 28);
      const longArms = outside.filter((o) => !o.t || o.t.d >= 28);
      // 两根短腿还必须大致相对，才是“横穿节点的内部连接”；两根同向短腿
      // 可能是两条真实的窄支路，不能一起丢掉。
      let pairedShort = false;
      for (let a = 0; a < shortArms.length && !pairedShort; a++) {
        for (let b = a + 1; b < shortArms.length; b++) {
          const da = Math.abs(Math.atan2(
            Math.sin(shortArms[a].bearing - shortArms[b].bearing),
            Math.cos(shortArms[a].bearing - shortArms[b].bearing)
          ));
          if (da > Math.PI - 0.4) {
            pairedShort = true;
            break;
          }
        }
      }
      let connectorJunction = false;
      if (shortArms.length >= 2 && pairedShort && longArms.length >= 2 && longArms.length < outside.length) {
        outside.splice(0, outside.length, ...longArms);
      } else if (longArms.length <= 1 && shortArms.length >= 2) {
        // 两侧都只剩短连接段：这是两个 T 形口之间的“排序区”节点，不是路口。
        connectorJunction = true;
      }
      if (connectorJunction) continue;
      // 进口宽度可能比 nodeWidth 大（穿过式 way 没有端点记账），按实际进口重算路口半径。
      // 这个半径只用于把斑马线/停止线退到路口外缘，不再拿来铺一整块路口大方块。
      // 现实主干路停车线距路口中心约 12~18m；给 3.2m 的缘石外余量即可。
      for (const o of outside) {
        radius = Math.max(radius, o.width / 2 + 3.2);
      }
      radius = Math.min(radius, 14);
      // 「路口外缘」按每条进口各算一次，不能拿统一 radius 顶。
      // radius 是按最宽进口算的（≤14m），对中等/窄进口常常小于真实路缘圆角的弧顶，
      // 斑马线就会压到转角人行道上 —— 用户报的"感觉斑马线很靠前"就是这个。
      // 弧顶距离与 cornerSolids() 用的是同一套公式，改一处必须同步另一处。
      const useCorners = outside.length >= 3;
      // 路口铺面（mouth 凸包）是**看得见的沥青**，它沿每条进口方向伸到 radius + 3。
      // 斑马线近端必须落在它外面 —— 旧的兜底值 radius + 2.4 比铺面还近 0.6m，
      // 白条前半截就直接压进路口铺面里（用户报"斑马线跑到路口里面"）。
      // 凸包只对**横向与自己重叠**的嘴角生效：别的进口的嘴角虽然更远，但在横向之外，
      // 拿它当边界会把窄进口的斑马线无理由推到十几米开外。
      const mouth: number[][] = [];
      for (const b of outside) {
        const bdx = Math.sin(b.bearing);
        const bdz = -Math.cos(b.bearing);
        const bnx = -bdz;
        const bnz = bdx;
        const half = b.width / 2;
        const rr = radius + 3.0;
        mouth.push([j.x + bdx * rr + bnx * half, j.z + bdz * rr + bnz * half]);
        mouth.push([j.x + bdx * rr - bnx * half, j.z + bdz * rr - bnz * half]);
      }
      const cornersHull = mouth.length >= 4 ? convexHull([...mouth, [j.x, j.z]]) : undefined;
      // 车道线要一直收到「停止线以外」为止，不能只收到 radius + 8.5：
      // 斑马线+停止线常常落在 radius + 9~14m 处，收线范围不够时，本路（以及
      // 紧贴着的相邻幅）的车道线会直接穿过斑马线，看起来像斑马线被划了一道
      // （用户报"有个斑马线怪怪的"）。这里按每条进口的实际 edge + 进深算。
      let markReach = radius + 8.5;
      for (const o of outside) {
        const ux = Math.sin(o.bearing);
        const uz = -Math.cos(o.bearing);
        const nAx = -uz;
        const nAz = ux;
        let edge = radius + 2.4; // 兜底：与改动前一致（统一圆盘外 2.4m 缘石余量）
        if (useCorners) {
          for (const b of outside) {
            if (b === o) continue;
            let da = b.bearing - o.bearing;
            while (da <= -Math.PI) da += Math.PI * 2;
            while (da > Math.PI) da -= Math.PI * 2;
            if (Math.abs(da) < 0.45 || Math.abs(da) > 2.7) continue;
            const uBx = Math.sin(b.bearing);
            const uBz = -Math.cos(b.bearing);
            const nBx = -uBz;
            const nBz = uBx;
            // 路缘线必须从**路口中心**起画，不能用 o.x/b.x（那两个点已经在路口外
            // 十几米处）。从外推点起画，交点会随外推距离一起变远，`edge` 越算越大
            // （实测一条腿 19.19m，斑马线直接被推到 36m 外、`midHit` 判失败整组消失）。
            const sA = (b.x - j.x) * nAx + (b.z - j.z) * nAz >= 0 ? 1 : -1;
            const sB = (o.x - j.x) * nBx + (o.z - j.z) * nBz >= 0 ? 1 : -1;
            const c = lineIntersect(
              j.x + nAx * sA * (o.width / 2), j.z + nAz * sA * (o.width / 2), ux, uz,
              j.x + nBx * sB * (b.width / 2), j.z + nBz * sB * (b.width / 2), uBx, uBz
            );
            if (!c) continue;
            const rr = clamp(Math.min(o.width, b.width) * 0.45, 4.5, 7.5);
            // 弧顶沿本进口方向的投影 + 圆角半径 + 1.8m 人行道
            const t = (c[0] - j.x) * ux + (c[1] - j.z) * uz + rr + 1.8;
            if (t > edge) edge = t;
          }
          edge = Math.min(edge, radius + 8);
          // 硬边界：斑马线近端不能埋进已经铺出来的路口沥青里（脚点画出多高就要让多远）。
          if (cornersHull) {
            for (const p of cornersHull) {
              const rx = p[0] - j.x;
              const rz = p[1] - j.z;
              if (Math.abs(rx * nAx + rz * nAz) > o.width / 2 + 0.6) continue;
              const along = rx * ux + rz * uz + 0.5;
              if (along > edge) edge = along;
            }
          }
        }
        const band = Math.min(5.2, Math.max(3.0, o.width * 0.72));
        markReach = Math.max(markReach, edge + band + 1.4);
        // 记住未平移的端点与 edge：双幅路「两幅的斑马线要对齐」需要跨节点把这个值统一。
        o.bx = o.x;
        o.bz = o.z;
        o.edge = edge;
        o.x += ux * (edge + 0.2);
        o.z += uz * (edge + 0.2);
      }
      // 路口铺面高度与相连“地面道路”的路面取齐，避免每个路口都有一道 10cm 台阶；
      // 桥梁/隧道端点的标高可能是桥面或隧道底，不能拿来当路口高度。
      const tops: number[] = [];
      for (const c of this.connections.get(j.id) || []) {
        if (c.token.b || c.token.u) continue;
        const i = c.dir === 1 ? 0 : c.token.elev.length - 1;
        const v = c.token.elev[i];
        // 路面基准只抬 6cm：地形路基写在 t.elev 上，抬 0.36 会让整条路变成半米高的水泥台。
        // 抬升量必须与 addRibbon(roadB) / sample() 的常数完全一致，三处任一不同就是错台。
        if (Number.isFinite(v)) tops.push(v + ROAD_LIFT);
      }
      for (const { t } of through) {
        if (t.b || t.u) continue;
        const hit = this.nearestOnToken(t, j.x, j.z);
        if (hit.d <= 3.2 && Number.isFinite(hit.y)) tops.push(hit.y + ROAD_LIFT);
      }
      tops.sort((a, b) => a - b);
      let jy = this.geo.heightAt(j.x, j.z) + ROAD_LIFT;
      let spread = 0;
      // 进口标高里会混进 0 附近的脏值（个别 token 的高程没算出来，elev≈0 → +ROAD_LIFT=0.06）。
      // 一旦进去，spread 就被撑到十几米，路口被当成“上下两层”而取低层 0.06，
      // 整块转角铺面/转角人行道/斑马线全部画到地底 —— 实测全图 1936 个路口中招。
      // 先用 DEM 地面高程做一层同层过滤：只留离地面 10m 以内的进口。
      const gh = this.geo.heightAt(j.x, j.z) + ROAD_LIFT;
      let pick = tops.filter((v) => Math.abs(v - gh) <= 10);
      if (!pick.length) pick = tops;
      if (pick.length) {
        // 普通路口取最高进口再抬 3cm：铺面必须盖住所有方向的路面条带和车道线。
        // 立交/分离式路口（高差 >2m）仍跟随低层道路，避免把匝道标高抬到主路上。
        spread = pick[pick.length - 1] - pick[0];
        jy = spread > 2.0 ? pick[0] : pick[pick.length - 1] + 0.03;
      }
      const jTokens = new Set((this.connections.get(j.id) || []).map((c) => c.token.id));
      for (const { t } of through) jTokens.add(t.id);
      // 诊断：进口标高里有 0 附近的脏值会把 spread 撑过 2m，路口被判成"上下两层"、
      // jy 取到 0.06，整块转角铺面/转角人行道/斑马线全部画到地下。这里先统计出来。
      if (jy < 1) {
        this.lowJunction++;
        if (this.lowJunction <= 8) {
          console.info(
            `[junc-low] id=${j.id} y=${jy.toFixed(2)} spread=${spread.toFixed(1)} tops=[${tops
              .slice(0, 8)
              .map((v) => v.toFixed(1))
              .join(',')}] arms=${outside.length}`
          );
        }
      }
      const isRb = [...jTokens].some((id) => (this.tokenByIndex[Number(id)]?.ra || 0) > 0);
      let kind = isRb ? 'roundabout' : 'cross';
      if (!isRb) {
        // 相邻进口的最小夹角：三岔的斜交 T、四岔的斜十字都要先算出来，
        // 否则会被 outside.length 的分支提前判成 t/cross，再画一条斜跨路口的假斑马线。
        let minAngle = Math.PI;
        for (let a = 0; a < outside.length; a++) {
          for (let b = a + 1; b < outside.length; b++) {
            const d = Math.abs(Math.atan2(Math.sin(outside[a].bearing - outside[b].bearing), Math.cos(outside[a].bearing - outside[b].bearing)));
            minAngle = Math.min(minAngle, d);
          }
        }
        // `spread` 是进口高程差（米），不是角度。>2m 通常意味着「上下两层」。
        // 但地面平交口两条路都贴地时，桥面 token / 标高噪声混进 `tops` 也能凑出 >2m，
        // 一判 grade，整块路口几何（铺面 / 圆角 / 斑马线 / 转角人行道）全部不画 ——
        // 实测正隆一街这个纯地面十字就这么整片消失了。所以必须**同时存在桥或隧 token**
        // 才允许判分离式；纯地面路口无论高差多大都按平交处理。
        // 旧写法还有 `|| spread > 5.0` 的兜底：一条陡坡 service 以 16m 高差接进路口
        // 也会被判成 grade，而 flattenJunctionHeights() 明确跳过 grade，结果就是
        // 45.75 vs 29.07 的 16.7m 断崖。纯地面高差必须进入焊接/重分类，不能靠
        // “判成 grade 就不管”掩盖。
        const hasGradeLayer = [...jTokens].some((id) => {
          const tk = this.tokenByIndex[Number(id)];
          return !!tk && (!!tk.b || !!tk.u || (tk.layer || 0) !== 0);
        });
        if (spread > 2.0 && hasGradeLayer) kind = 'grade';
        else if (outside.length >= 5) kind = 'multi';
        else if (outside.length === 3) kind = minAngle < Math.PI / 3.2 ? 'skew' : 't';
        else if (outside.length >= 2 && minAngle < Math.PI / 3.2) kind = 'skew';
      }
      // 路口铺面凸包已在算 edge 之前生成（cornersHull），这里只写进 info。
      const corners = cornersHull;
      // 「不是真路口」的点：OSM 常在一条主干路的分幅之间插一个短连接（或匝道引道），
      // 这些节点有 3 条腿，或 4 条腿但其中一条是二三十米的跨路连接，会被判成
      // 三岔/十字并画一整套斑马线/停止线 —— 但它们离真正的大路口只有二三十米，
      // 白条就落在路口沥青中央，俯视像一堆乱码（端州四路×星湖大道就是这个形态）。
      // 判据：具名机动车道不足 2 条，且没有「无 token 的穿过式进口」。
      const namedRoads = new Set(
        outside.filter((o) => o.t && o.t.n && !/_link$/.test(o.t.c)).map((o) => o.t!.n)
      );
      const hasUntokenedArm = outside.some((o) => !o.t);
      // 只按“具名道路数”判会把「主干路 + 无名支路」的真三岔口误杀：
      // 端州四路×体育西路、南江大道×无名路都是 4/3 条腿、等级不同，却被当成
      // 同一條路的分幅连接，整套斑马线不画。等级（去掉 _link 后缀）不同即真路口。
      const armClasses = new Set(outside.filter((o) => o.t).map((o) => o.t!.c.replace(/_link$/, '')));
      // 4 岔也可能不是真的人行过街口：`943/356` 是「一条具名罗隐路 + 一条无名
      // 同等级辅路 + 一根 23.9m 的跨路连接」。这种只有一根短腿、且只有一条具名路
      // 的 4 岔，是分幅路/匝道之间的连接，不画斑马线；但两根都是长腿的真十字
      // （例如两条具名次干路相交）仍要画，不能被一刀切掉。
      const hasShortArm = outside.some((o) => o.t && o.t.d < 28);
      const shortConnectorCross =
        outside.length === 4 && hasShortArm && namedRoads.size <= 1 && armClasses.size <= 1 && !hasUntokenedArm;
      const fakeCrossing =
        (outside.length === 3 && namedRoads.size <= 1 && armClasses.size <= 1 && !hasUntokenedArm) ||
        shortConnectorCross;
      // 低级窄路（service / residential / living_street / unclassified / track）
      // 的十字、T 字口不铺斑马线；两车道且无行人上下文的路口也降噪。
      // 主干路/较宽支路/有独立人行道或城区建筑的路口保留。
      const noCrosswalk =
        fakeCrossing || this.isMinorCrossing(outside) || this.isQuietCrossing(j.x, j.z, outside);
      // 斑马线的硬边界：路口核心凸包 + 转角沥青 + 转角人行道，全部是**已经铺出来的实体**。
      const solids: { p: number[][]; x0: number; x1: number; z0: number; z1: number }[] = [];
      const addSolid = (p: number[][]) => {
        if (p.length < 3) return;
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const q of p) {
          if (q[0] < x0) x0 = q[0];
          if (q[0] > x1) x1 = q[0];
          if (q[1] < z0) z0 = q[1];
          if (q[1] > z1) z1 = q[1];
        }
        solids.push({ p, x0, x1, z0, z1 });
      };
      if (corners) addSolid(corners);
      if (useCorners) {
        const sortedOs = outside.slice().sort((a, b) => a.bearing - b.bearing);
        const cg = cornerSolids(j.x, j.z, sortedOs);
        for (const q of cg.road) addSolid(q);
        for (const q of cg.walk) addSolid(q);
        // 贝塞尔那套转角人行道是**另一种圆角形态**，也要算进来，
        // 否则斜交/浅夹角处斑马线会压到它上面（白条一半在人行道砖上）。
        for (const q of cornerBezierSolids(j.x, j.z, sortedOs)) addSolid(q);
      }
      this.junctionInfo.set(j.id, { id: j.id, x: j.x, z: j.z, radius, y: jy, tokens: jTokens, outside, corners, solids, kind, suppress: isRb, markReach, fakeCrossing, noCrosswalk });
      this.junctions.add(j.id, j.x, j.z);
    }
    // OSM 常把一个大型斜交路口拆成 4~6 个相距 20~35m 的节点（每个转向/分幅各一个）。
    // 如果每个节点都画铺面和斑马线，会叠成一大块黑饼和一圈悬空白条。
    // 这类密集节点只保留道路本身，铺面/斑马线交给主节点或干脆不画。
    const infos = [...this.junctionInfo.values()];
    // 34m 内邻路口计数也必须走网格：26,370 个路口两两比较是 6.9 亿次 hypot，
    // 单这一小段就能吃掉冷启动十几秒。cell 取 34，3×3 邻格已覆盖半径。
    const NEAR_CELL = 34;
    const nearGrid = new Map<string, number[]>();
    for (let i = 0; i < infos.length; i++) {
      const key = `${Math.floor(infos[i].x / NEAR_CELL)},${Math.floor(infos[i].z / NEAR_CELL)}`;
      let bucket = nearGrid.get(key);
      if (!bucket) nearGrid.set(key, (bucket = []));
      bucket.push(i);
    }
    for (let i = 0; i < infos.length; i++) {
      const A = infos[i];
      const gx = Math.floor(A.x / NEAR_CELL);
      const gz = Math.floor(A.z / NEAR_CELL);
      let near = 0;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = nearGrid.get(`${gx + ox},${gz + oz}`);
          if (!bucket) continue;
          for (const k of bucket) {
            if (k === i) continue;
            if (Math.hypot(A.x - infos[k].x, A.z - infos[k].z) < 34) near++;
          }
        }
      }
      // 只有 3 个及以上节点挤在一起、或 5 岔以上的异形路口，才视为“被拆开/过度复杂”的路口；
      // 普通相邻两个路口照常铺装。
      // 另外：3 岔口如果第三条腿是一条很短、无名的宽连接段，它多半是分幅路的
      // 中央开口/错位交叉连接，不是真正的支路 T 口。这种节点只补缝，不做转角。
      const medianLink =
        infos[i].outside.length === 3 &&
        infos[i].outside.some((o) => o.t && !o.t.n && o.t.d < 28 && o.t.w >= 10) &&
        infos[i].outside.filter((o) => !!o.t?.n).length >= 2;
      if (medianLink || (near >= 2 && infos[i].outside.length >= 4) || infos[i].outside.length >= 5) {
        infos[i].suppress = true;
      }
      if (medianLink) infos[i].median = true;
    }
    // 被抑制的节点不画斑马线/停止线，收线范围也就回到旧值，避免把路口外的
    // 车道线白白收掉一大片。
    for (const inf of this.junctionInfo.values()) {
      // 抑制节点没有斑马线，车道线收到路口嘴边即可；以前收到 radius+8.5，
      // 会在路口外留下 5~8m 的“悬空白线残段”。
      // 抑制节点（多岔/分幅密集节点）不画装饰，但车道线必须一直收到
      // 各进口的“嘴”以外，否则会直接穿过整块路口沥青（用户截图里的黑块里
      // 一条条白线就是这个）。不能只收到 radius + 2。
      if (inf.suppress) {
        let reach = inf.radius + 2.0;
        for (const o of inf.outside) {
          reach = Math.max(reach, Math.hypot(o.x - inf.x, o.z - inf.z) + 1.5);
        }
        inf.markReach = reach;
      }
    }
    // ── 双幅路的斑马线必须对齐 ──
    // 双向分离式道路的每一幅各挂一个 OSM 节点（甚至分属两个 junction），各自算 edge：
    // edge = max(radius + 2.4, 各相邻角弧顶投影 + r + 1.8)，而两幅的 radius 和相邻角都不同，
    // 实测差 3~8m。于是同一个断面上两条斑马线前后错开，俯视一眼就看出来没对齐
    // （用户报"道路的斑马线有些要对上"）。
    // 这里做一遍全局对齐：凡是「方向平行（<0.3rad）+ 端点并排（连线近似垂直于道路，
    // |along| < 0.6）+ 横向间距 3~16m」的两条进口，取两者 edge 的较大值一起往外推。
    // 只对齐「并排的两幅」，前后相邻的两个接缝节点（along 接近 1）不参与。
    {
      type Arm = {
        inf: { markReach?: number };
        o: { x: number; z: number; width: number; bearing: number; bx?: number; bz?: number; edge?: number };
      };
      const arms: Arm[] = [];
      for (const inf of this.junctionInfo.values()) {
        if (inf.suppress) continue;
        for (const o of inf.outside) {
          if (o.edge == null || o.bx == null) continue;
          arms.push({ inf, o });
        }
      }
      const cell = 16;
      const grid = new Map<string, Arm[]>();
      for (const a of arms) {
        const k = `${Math.floor(a.o.bx! / cell)},${Math.floor(a.o.bz! / cell)}`;
        let arr = grid.get(k);
        if (!arr) {
          arr = [];
          grid.set(k, arr);
        }
        arr.push(a);
      }
      const parent = arms.map((_, i) => i);
      const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
      const link = (i: number, k: number) => {
        const a = find(i);
        const b = find(k);
        if (a !== b) parent[a] = b;
      };
      const idx = new Map<Arm, number>();
      arms.forEach((a, i) => idx.set(a, i));
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i];
        const gx = Math.floor(a.o.bx! / cell);
        const gz = Math.floor(a.o.bz! / cell);
        const ux = Math.sin(a.o.bearing);
        const uz = -Math.cos(a.o.bearing);
        for (let ix = gx - 1; ix <= gx + 1; ix++) {
          for (let iz = gz - 1; iz <= gz + 1; iz++) {
            for (const b of grid.get(`${ix},${iz}`) || []) {
              if (b === a) continue;
              let da = Math.abs(a.o.bearing - b.o.bearing);
              if (da > Math.PI) da = Math.PI * 2 - da;
              if (da > 0.3) continue;
              const dx = b.o.bx! - a.o.bx!;
              const dz = b.o.bz! - a.o.bz!;
              const dd = Math.hypot(dx, dz);
              if (dd < 3 || dd > 16) continue;
              // 并排：连线近似垂直于道路走向。前后关系（along≈1）是接缝，不对齐。
              if (Math.abs((dx * ux + dz * uz) / dd) > 0.6) continue;
              link(i, idx.get(b)!);
            }
          }
        }
      }
      // 用并查集把「连续并排的 2~3 幅」并成一组，整组取同一个 max edge。
      // 只取最近的一个 mate 做两两对齐会漏掉三条幅并列的情况（实测剩 1 对差 0.88m）。
      const groupMax = new Map<number, number>();
      for (let i = 0; i < arms.length; i++) {
        const r = find(i);
        groupMax.set(r, Math.max(groupMax.get(r) ?? 0, arms[i].o.edge!));
      }
      for (let i = 0; i < arms.length; i++) {
        const e = groupMax.get(find(i))!;
        const x = arms[i];
        if ((x.o.edge ?? 0) >= e - 0.01) continue;
        const vx = Math.sin(x.o.bearing);
        const vz = -Math.cos(x.o.bearing);
        x.o.edge = e;
        x.o.x = x.o.bx! + vx * (e + 0.2);
        x.o.z = x.o.bz! + vz * (e + 0.2);
        const band = Math.min(5.2, Math.max(3.0, x.o.width * 0.72));
        x.inf.markReach = Math.max(x.inf.markReach ?? 0, e + band + 1.4);
      }
    }
    // 密集路口的“内部节点”不画斑马线：它们不是独立的人行过街点，而是
    // 分幅路/匝道之间 30~50m 的连接节点。铺装、转角仍按原逻辑保留。
    this.suppressInternalCrosswalks();
  }

  /**
   * 把每个进口在路口范围内的标高压到同一个平面。
   * 之前各条路带各按各的纵坡穿过路口，斜交口会有一条 10~30cm 高的路带斜着
   * 切过斑马线（看起来像一条黑胶带），停止线/斑马线也被顶穿。真实路口是一个平面。
   */
  /**
   * 把 8m 内、同一层（高差 ≤1.8m）的 OSM 节点并成一个路口群。
   * 只做“逻辑合并”：统一标高、统一收线范围；几何仍由各条 ribbon 的并集组成，
   * 不铺整块黑圆盘。立体交叉（grade）与环岛不参与。
   */
  /**
   * 只对斑马线生效的密集路口降噪，不改变路口铺面/转角/连接。
   *
   * 典型形态：东进大道辅路×罗隐路一带被 OSM 拆成 943/356/750/697 等节点，
   * 彼此由 24~43m 的短 token 相连，但都不在 12m 的 buildJunctionClusters 里。
   * 判据不是“距离近”一条，而是：
   *   1. 路口有 4 条及以上进口（T 形口不参与）；
   *   2. 50m 内至少 2 个由短 token（≤70m）相连的邻路口；
   *   3. 本节点所有进口 token 都短于 70m（没有真正向外延伸的道路）。
   * 三条同时满足 = 这个节点是密集路口群的内部连接点，不画斑马线。
   *
   * 之后再对“仍可画”的节点做一次同组去重：如果 55m 内存在一个由短 token
   * 相连、且等级/宽度更高的节点，本节点不画，避免一对接口画两套。
   */
  private suppressInternalCrosswalks() {
    const infos = [...this.junctionInfo.values()].filter(
      (j) =>
        !j.synthetic &&
        j.id != null &&
        j.outside.length >= 3 &&
        !j.noCrosswalk &&
        (j.kind === 'cross' || j.kind === 't' || j.kind === 'skew' || j.kind === 'multi')
    );
    if (infos.length < 2) return;

    const shortLink = (a: JunctionInfo, b: JunctionInfo) => {
      for (const oa of a.outside) {
        if (!oa.t || oa.t.d > 70) continue;
        for (const ob of b.outside) {
          if (ob.t && ob.t.id === oa.t.id) return true;
        }
      }
      return false;
    };
    const score = (j: JunctionInfo) => {
      const maxW = Math.max(0, ...j.outside.map((o) => o.width));
      const named = j.outside.filter((o) => !!o.t?.n).length;
      // 非连接线（不是 *_link / service）的进口越多，越像真正的平面路口；
      // 不能只按最宽进口排，否则 14.6m 的匝道口会压过主路口。
      const nonLink = j.outside.filter((o) => {
        const c = o.t?.c || '';
        return !c.endsWith('_link') && c !== 'service';
      }).length;
      return nonLink * 35 + maxW * 3 + named * 5 + j.radius;
    };

    const CELL = 50;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < infos.length; i++) {
      const key = `${Math.floor(infos[i].x / CELL)},${Math.floor(infos[i].z / CELL)}`;
      let arr = grid.get(key);
      if (!arr) grid.set(key, (arr = []));
      arr.push(i);
    }
    const near: number[][] = infos.map(() => []);
    for (let i = 0; i < infos.length; i++) {
      const A = infos[i];
      const gx = Math.floor(A.x / CELL);
      const gz = Math.floor(A.z / CELL);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          for (const k of grid.get(`${gx + ox},${gz + oz}`) || []) {
            if (k === i) continue;
            const B = infos[k];
            if (Math.hypot(A.x - B.x, A.z - B.z) > 55) continue;
            if (shortLink(A, B)) near[i].push(k);
          }
        }
      }
    }

    // 第一遍：内部节点
    for (let i = 0; i < infos.length; i++) {
      const j = infos[i];
      const hasOuter = j.outside.some((o) => !o.t || o.t.d >= 70);
      if (j.outside.length >= 4 && near[i].length >= 2 && !hasOuter) j.noCrosswalk = true;
    }

    // 第二遍：同一密集组里只保留分数更高的节点，低分节点不再重复画。
    const order = infos
      .map((j, i) => ({ j, i, s: score(j) }))
      .sort((a, b) => b.s - a.s);
    for (const { j, i } of order) {
      if (j.noCrosswalk) continue;
      for (const k of near[i]) {
        const B = infos[k];
        if (B.noCrosswalk) continue;
        if (score(B) > score(j) + 1e-6) {
          j.noCrosswalk = true;
          break;
        }
      }
    }

    // 第三遍：4 腿节点在 90m 内成组时只保留一个。
    // 这一层专门处理“同一处互通被拆成两个 4 腿节点、相距 70~90m”的情况
    // （750 与 387 相距 75.7m，共享 10706，但 token 已超过 70m，
    //  第一遍的短连接判据抓不到）。保留非连接线更多、路幅更宽、
    // 有路名的那个节点，避免同一段路画两套白条。
    const four = infos.filter((j) => j.outside.length >= 4 && !j.noCrosswalk);
    if (four.length >= 2) {
      const FAR = 90;
      const fgrid = new Map<string, number[]>();
      for (let i = 0; i < four.length; i++) {
        const key = `${Math.floor(four[i].x / FAR)},${Math.floor(four[i].z / FAR)}`;
        let arr = fgrid.get(key);
        if (!arr) fgrid.set(key, (arr = []));
        arr.push(i);
      }
      const parent = four.map((_, i) => i);
      const find = (a: number): number => {
        while (parent[a] !== a) {
          parent[a] = parent[parent[a]];
          a = parent[a];
        }
        return a;
      };
      const union = (a: number, b: number) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      };
      for (let i = 0; i < four.length; i++) {
        const A = four[i];
        const gx = Math.floor(A.x / FAR);
        const gz = Math.floor(A.z / FAR);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oz = -1; oz <= 1; oz++) {
            for (const k of fgrid.get(`${gx + ox},${gz + oz}`) || []) {
              if (k <= i) continue;
              const B = four[k];
              if (Math.hypot(A.x - B.x, A.z - B.z) <= FAR) union(i, k);
            }
          }
        }
      }
      const groups = new Map<number, number[]>();
      for (let i = 0; i < four.length; i++) {
        const r = find(i);
        let arr = groups.get(r);
        if (!arr) groups.set(r, (arr = []));
        arr.push(i);
      }
      for (const idx of groups.values()) {
        if (idx.length < 2) continue;
        let best = idx[0];
        for (const i of idx) if (score(four[i]) > score(four[best])) best = i;
        for (const i of idx) if (i !== best) four[i].noCrosswalk = true;
      }
    }
  }

  /**
   * 大路口群：OSM 把一座平面大交叉口拆成 4 个节点、节点之间用 20~45m 的
   * 无名/同一条主路的短 token 连成一个闭合环（罗隐路 × 东进大道辅路就是
   * 943/356/750/697 四点一圈）。12m 的 `buildJunctionClusters` 抓不到，
   * 这种必须单独归并，否则每个节点各铺一块板、各画一圈白条。
   *
   * 判据不是“距离近”一条：
   * 1. 短 token 两端都落在候选路口上；
   * 2. 无名连接 ≤65m，具名主路 ≤30m（避免把同一条大道上相邻两个真路口串起来）；
   * 3. 整个组件必须有环（边数 ≥ 节点数），纯链状不合并；
   * 4. 跨度 ≤100m、成员 ≤8，且同层。
   *
   * 这样只会合并“闭合的互通/分幅路连接环”，不会把一条路上连续的路口吞掉。
   */
  private buildLargeJunctionGroups() {
    const entries = [...this.junctionInfo.entries()].filter(
      ([id, j]) =>
        !j.synthetic &&
        !this.clusterIdOf.has(id) &&
        j.kind !== 'roundabout' &&
        j.kind !== 'grade' &&
        // 只把真正的四腿节点当大路口群的角点。2/3 腿节点多是匝道口、
        // 分幅路接缝或内部穿越点；把它们拉进来会让群的外圈腿变得不可控。
        j.outside.length >= 4
    );
    if (entries.length < 3) return;
    const idx = new Map<number, number>();
    for (let i = 0; i < entries.length; i++) idx.set(entries[i][0], i);
    const parent = entries.map((_, i) => i);
    const find = (a: number): number => {
      while (parent[a] !== a) {
        parent[a] = parent[parent[a]];
        a = parent[a];
      }
      return a;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    // 节点中心网格：token 的 sNode/eNode 偶尔缺失，用 12m 内最近节点兜底。
    const NCELL = 20;
    const ngrid = new Map<string, number[]>();
    for (let i = 0; i < entries.length; i++) {
      const key = `${Math.floor(entries[i][1].x / NCELL)},${Math.floor(entries[i][1].z / NCELL)}`;
      let bucket = ngrid.get(key);
      if (!bucket) ngrid.set(key, (bucket = []));
      bucket.push(i);
    }
    const resolveNode = (nid: number | null | undefined, x: number, z: number): number | null => {
      if (nid != null && idx.has(nid)) return idx.get(nid)!;
      const gx = Math.floor(x / NCELL);
      const gz = Math.floor(z / NCELL);
      let best = -1;
      let bd = 12;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          for (const i of ngrid.get(`${gx + ox},${gz + oz}`) || []) {
            const d = Math.hypot(entries[i][1].x - x, entries[i][1].z - z);
            if (d < bd) {
              bd = d;
              best = i;
            }
          }
        }
      }
      return best >= 0 ? best : null;
    };

    type Edge = { a: number; b: number; t: Tokens };
    const edges: Edge[] = [];
    const edgeKeys = new Set<string>();
    for (const t of this.tokens) {
      if (t.d < 3 || t.d > 50) continue;
      if (t.b || t.u || t.ra || t.uturn) continue;
      if (/footway|pedestrian|path|cycleway|steps|track/.test(t.c)) continue;
      // 具名主路只有很短（OSM 在同一座路口里拆出来的 20~45m 段）才允许当内部连接；
      // 43m 的 10707、9120 这类分幅连接也只在 50m 内认。57m 的 10706 是通往
      // 隔壁匝道口的引道，放进来会把 551/387 两个节点一起吞进群。
      if (t.n && t.d > 45) continue;
      const a = resolveNode(t.sNode, t.p[0][0], t.p[0][1]);
      const b = resolveNode(t.eNode, t.p[t.p.length - 1][0], t.p[t.p.length - 1][1]);
      if (a == null || b == null || a === b) continue;
      if (Math.abs((entries[a][1].y ?? 0) - (entries[b][1].y ?? 0)) > 3) continue;
      const ek = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (edgeKeys.has(ek)) continue;
      edgeKeys.add(ek);
      union(a, b);
      edges.push({ a, b, t });
    }

    const membersOf = new Map<number, number[]>();
    for (let i = 0; i < entries.length; i++) {
      const r = find(i);
      let arr = membersOf.get(r);
      if (!arr) membersOf.set(r, (arr = []));
      arr.push(i);
    }
    const edgeCount = new Map<number, number>();
    for (const e of edges) {
      const r = find(e.a);
      edgeCount.set(r, (edgeCount.get(r) || 0) + 1);
    }

    let cid = Math.max(0, ...this.junctionClusters.keys()) + 1;
    let made = 0;
    for (const [root, list] of membersOf) {
      if (list.length < 3 || list.length > 8) continue;
      // 必须有环：4 点矩形是 4 边、3 点三角是 3 边；一条路上的 3 个连续路口只有 2 条边。
      if ((edgeCount.get(root) || 0) < list.length) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const i of list) {
        const j = entries[i][1];
        minX = Math.min(minX, j.x);
        maxX = Math.max(maxX, j.x);
        minZ = Math.min(minZ, j.z);
        maxZ = Math.max(maxZ, j.z);
      }
      if (maxX - minX > 100 || maxZ - minZ > 100) continue;
      const ms = list.map((i) => entries[i][1]);
      const internal = edges.filter((e) => find(e.a) === root).map((e) => e.t);
      this.createSyntheticGroup(ms, cid, internal);
      made++;
      cid++;
    }
    if (made) console.info(`[roads] 大路口群 ${made} 处（内部短连接并成一个交通面）`);
  }

  /**
   * 用一组真实节点生成一个 synthetic 路口：只保留通向群外的进口，
   * 内部短 token 全部剔除；铺面由 buildJunctionPlates 的成员板 + groupLinks 走廊拼成。
   */
  private createSyntheticGroup(ms: JunctionInfo[], cid: number, internal: Tokens[]) {
    if (!ms.length) return;
    let x = 0, z = 0, y = 0;
    for (const m of ms) {
      x += m.x;
      z += m.z;
      y = Math.max(y, m.y ?? 0);
    }
    x /= ms.length;
    z /= ms.length;
    const internalIds = new Set(internal.map((t) => t.id));
    let radius = 0;
    for (const m of ms) radius = Math.max(radius, Math.hypot(m.x - x, m.z - z) + m.radius);
    this.junctionClusters.set(cid, { x, z, y, radius, members: ms.map((m) => m.id!).filter((v) => v != null) });
    this.groupLinks.set(cid, internal);
    for (const m of ms) {
      if (m.id != null) this.clusterIdOf.set(m.id, cid);
      m.y = y;
      m.markReach = Math.max(m.markReach ?? 0, radius + 12);
    }

    const arms: JunctionArm[] = [];
    const cand: { bx: number; bz: number; along: number; bearing: number; width: number; t?: Tokens; r: number }[] = [];
    for (const m of ms) {
      for (const o of m.outside) {
        // 群内部连接不是进口：不能因为它长 43m 就当成外圈腿。
        if (o.t && (internalIds.has(o.t.id) || o.t.d < 12)) continue;
        if (o.t) {
          const p0 = o.t.p[0];
          const p1 = o.t.p[o.t.p.length - 1];
          const far = Math.hypot(p0[0] - m.x, p0[1] - m.z) > Math.hypot(p1[0] - m.x, p1[1] - m.z) ? p0 : p1;
          if (ms.some((mm) => mm !== m && Math.hypot(far[0] - mm.x, far[1] - mm.z) < 14)) continue;
        }
        const bx = o.bx ?? o.x;
        const bz = o.bz ?? o.z;
        const ux = Math.sin(o.bearing);
        const uz = -Math.cos(o.bearing);
        const along = (bx - x) * ux + (bz - z) * uz;
        cand.push({ bx, bz, along, bearing: o.bearing, width: o.width, t: o.t, r: along + (o.edge ?? 0) });
      }
    }
    const rs = cand.map((c) => c.r).sort((a, b) => a - b);
    const rMed = rs.length ? rs[Math.floor(rs.length / 2)] : radius + 2;
    const R = Math.min(Math.max(radius + 2, Math.min(rMed, radius + 4)), radius + 6);
    for (const c of cand) {
      const ux = Math.sin(c.bearing);
      const uz = -Math.cos(c.bearing);
      const dist = Math.max(R - c.along, 2);
      let px = c.bx + ux * dist;
      let pz = c.bz + uz * dist;
      let bearing = c.bearing;
      if (c.t && c.t.p.length >= 2) {
        let bestErr = Infinity;
        let bi = -1;
        for (let i = 0; i < c.t.p.length; i++) {
          const q = c.t.p[i];
          const dd = Math.hypot(q[0] - x, q[1] - z);
          if (dd < radius * 0.45) continue;
          const err = Math.abs(dd - R);
          if (err < bestErr) {
            bestErr = err;
            bi = i;
          }
        }
        if (bi >= 0 && bestErr < 9) {
          const q = c.t.p[bi];
          px = q[0];
          pz = q[1];
          const ia = Math.max(0, bi - 1);
          const ib = Math.min(c.t.p.length - 1, bi + 1);
          const a = c.t.p[ia];
          const b = c.t.p[ib];
          const da = Math.hypot(a[0] - x, a[1] - z);
          const db = Math.hypot(b[0] - x, b[1] - z);
          const s = db >= da ? 1 : -1;
          bearing = Math.atan2((b[0] - a[0]) * s, -(b[1] - a[1]) * s);
        }
      }
      const dup = arms.find((a) => {
        let da = Math.abs(a.bearing - bearing);
        if (da > Math.PI) da = Math.PI * 2 - da;
        if (da >= 0.35) return false;
        const ax = Math.sin(a.bearing);
        const az = -Math.cos(a.bearing);
        const lat = Math.abs((px - a.x) * -az + (pz - a.z) * ax);
        return lat < 3.0;
      });
      if (dup) {
        if (c.width > dup.width) {
          dup.width = c.width;
          dup.t = c.t;
        }
        continue;
      }
      arms.push({ x: px, z: pz, width: c.width, bearing, t: c.t, bx: c.bx, bz: c.bz, edge: dist });
    }
    if (arms.length < 3) {
      // 拓扑上成了环但外圈腿不足 3 条：这不是一座可通行的路口群，
      // 撤销 clusterIdOf，否则成员节点会被 buildJunctionPlates 跳过而完全没板。
      this.junctionClusters.delete(cid);
      this.groupLinks.delete(cid);
      for (const m of ms) if (m.id != null) this.clusterIdOf.delete(m.id);
      return;
    }
    // 群内的成员节点已经并进同一个交通面，任何一个成员都不再单独画一圈斑马线。
    // 之前只给部分成员置了 noCrosswalk，750 这条 11.1m 进口一直在路口中间画白杠。
    // 放在 arms>=3 校验之后：被撤销的群不能留下被误抑制的成员。
    for (const m of ms) m.noCrosswalk = true;
    const sid = -(1000000 + cid);
    this.junctionInfo.set(sid, {
      id: sid,
      x,
      z,
      radius,
      y,
      tokens: new Set<string>(),
      outside: arms,
      kind: 'multi',
      suppress: false,
      markReach: R + 7.5,
      synthetic: true,
      noCrosswalk: this.isMinorCrossing(arms) || this.isQuietCrossing(x, z, arms),
    });
    this.data.junctions.push({ id: sid, x, z });
    this.junctions.add(sid, x, z);
  }

  private buildJunctionClusters() {
    // 2 腿节点也要进合并候选：OSM 把一个十字拆成两个节点时，其中一半常常只剩 2 条臂
    // （另外两条被拆到隔壁节点上）。把它排除掉，这个群就只剩 1 个成员 → 不建合成路口，
    // 两个节点各画一组、沿路错开 4m，白条叠成前后两排。
    const entries = [...this.junctionInfo.entries()].filter(([, j]) => j.kind !== 'roundabout' && j.kind !== 'grade' && j.outside.length >= 2);
    const parent = new Map<number, number>();
    for (const [id] of entries) parent.set(id, id);
    const find = (a: number): number => {
      let r = a;
      while (parent.get(r) !== r) r = parent.get(r)!;
      while (parent.get(a) !== r) {
        const n = parent.get(a)!;
        parent.set(a, r);
        a = n;
      }
      return r;
    };
    const union = (a: number, b: number) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    // 旧实现是 entries 两两全量比较：26k 个路口 ≈ 3.4 亿次 hypot + heightAt，
    // 单线程要跑几分钟。真正会合并的只有 12m 内的点，用 12m 网格只查 3×3 邻格，
    // 合并集合与旧实现完全一致（旧的 gap>30 分支本来也不会 union）。
    const CELL = 12;
    const grid = new Map<string, number[]>();
    const keyOf = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
    for (let i = 0; i < entries.length; i++) {
      const [id, A] = entries[i];
      const gx = Math.floor(A.x / CELL);
      const gz = Math.floor(A.z / CELL);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = grid.get(`${gx + ox},${gz + oz}`);
          if (!bucket) continue;
          for (const k of bucket) {
            const B = entries[k][1];
            const gap = Math.hypot(A.x - B.x, A.z - B.z);
            if (gap > CELL) continue;
            if (Math.abs(this.geo.heightAt(A.x, A.z) - this.geo.heightAt(B.x, B.z)) > 3) continue;
            union(id, entries[k][0]);
          }
        }
      }
      const key = keyOf(A.x, A.z);
      let bucket = grid.get(key);
      if (!bucket) grid.set(key, (bucket = []));
      bucket.push(i);
    }
    const groups = new Map<number, number[]>();
    for (const [id] of entries) {
      const r = find(id);
      const arr = groups.get(r) || [];
      arr.push(id);
      groups.set(r, arr);
    }
    let cid = 1;
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const ms = members.map((id) => this.junctionInfo.get(id)!);
      let x = 0, z = 0, y = 0;
      for (const m of ms) {
        x += m.x;
        z += m.z;
        y = Math.max(y, m.y ?? 0);
      }
      x /= ms.length;
      z /= ms.length;
      let radius = 0;
      for (const m of ms) radius = Math.max(radius, Math.hypot(m.x - x, m.z - z) + m.radius);
      const cluster = { x, z, y, radius, members };
      this.junctionClusters.set(cid, cluster);
      for (const id of members) {
        this.clusterIdOf.set(id, cid);
        const m = this.junctionInfo.get(id)!;
        m.y = y;
        // 整个路口群统一收线，避免车道线在群内另一条路上重新出现。
        m.markReach = Math.max(m.markReach ?? 0, radius + 12);
      }
      // 只保留“真正通向群外”的进口：短连接段（td < 32m）和另一端落在群内
      // 另一个节点附近的，都是 OSM 拆节点留下的内部接缝，不能画斑马线。
      const arms: { x: number; z: number; width: number; bearing: number; t?: Tokens; bx?: number; bz?: number; edge?: number }[] = [];
      const cand: { bx: number; bz: number; along: number; bearing: number; width: number; t?: Tokens; r: number }[] = [];
      for (const m of ms) {
        for (const o of m.outside) {
          // 只有「极短的连接段」才是群内部接缝（OSM 把十字拆成两个节点时留下的
          // 4.2m 连接 way），必须丢掉；`through` 臂（o.t == null，路直接穿过节点、
          // 没在节点处断开）就是这个方向的真实进口。把它也过滤掉，另一个方向就
          // 一条进口都不剩 —— 实测正隆一街只剩 2 个方向，另两组斑马线直接消失。
          if (o.t && o.t.d < 32) continue;
          if (o.t) {
            const p0 = o.t.p[0];
            const p1 = o.t.p[o.t.p.length - 1];
            const far = Math.hypot(p0[0] - m.x, p0[1] - m.z) > Math.hypot(p1[0] - m.x, p1[1] - m.z) ? p0 : p1;
            if (ms.some((mm) => mm !== m && Math.hypot(far[0] - mm.x, far[1] - mm.z) < 14)) continue;
          }
          const bx = o.bx ?? o.x;
          const bz = o.bz ?? o.z;
          const ux = Math.sin(o.bearing);
          const uz = -Math.cos(o.bearing);
          const along = (bx - x) * ux + (bz - z) * uz;
          cand.push({ bx, bz, along, bearing: o.bearing, width: o.width, t: o.t, r: along + (o.edge ?? 0) });
        }
      }
      // 整个路口群共用**同一个外缘半径 R**：每条臂沿自己方向的落点坐标都等于 R，
      // 四条臂才落在同一个圈上（斑马线齐平）。R 取「各进口自己算出的外缘」的最大值，
      // 不能只补偿 along —— 那样 R 会小于真实路口外缘，斑马线又压回铺面里；
      // 也不能各用各的 o.edge，同一个路口四条斑马线会前后差好几米。
      // 单条进口的 edge 偶尔异常大（相邻进口的嘴角投影到自己方向上，形成了 19m 的
      // 假边界）。取 max 会把这个值放大到所有进口，四条斑马线一起退到 30m 外；
      // 取中位数再夹一层上限，异常值只影响它自己那条腿。
      const rs = cand.map((c) => c.r).sort((a, b) => a - b);
      const rMed = rs.length ? rs[Math.floor(rs.length / 2)] : radius + 2;
      // 群外缘取「群半径 + 2m」这条硬边界，不要被某条异常大的 o.edge 拉出去。
      // 以前取 median 再 cap radius+12，6 岔群半径 30m 时斑马线被推到 42m 外，
      // 那里两条分幅车行道已经分开/拐弯，白条落在草地上被整组跳过 —— 看起来就是“少一条腿”。
      const R = Math.min(Math.max(radius + 2, Math.min(rMed, radius + 4)), radius + 6);
      for (const c of cand) {
        const ux = Math.sin(c.bearing);
        const uz = -Math.cos(c.bearing);
        const dist = Math.max(R - c.along, 2);
        let px = c.bx + ux * dist;
        let pz = c.bz + uz * dist;
        let bearing = c.bearing;
        // 分幅路在群外缘已经分开/拐弯，按 token 端点直线外推会落到分隔带或草地上。
        // 有 token 的进口沿真实折线找「离群心 R 最近」的那个点，保证斑马线踩在路面上。
        if (c.t && c.t.p.length >= 2) {
          let bestErr = Infinity;
          let bi = -1;
          for (let i = 0; i < c.t.p.length; i++) {
            const q = c.t.p[i];
            const dd = Math.hypot(q[0] - x, q[1] - z);
            if (dd < radius * 0.45) continue;
            const err = Math.abs(dd - R);
            if (err < bestErr) {
              bestErr = err;
              bi = i;
            }
          }
          if (bi >= 0 && bestErr < 9) {
            const q = c.t.p[bi];
            px = q[0];
            pz = q[1];
            const ia = Math.max(0, bi - 1);
            const ib = Math.min(c.t.p.length - 1, bi + 1);
            const a = c.t.p[ia];
            const b = c.t.p[ib];
            const da = Math.hypot(a[0] - x, a[1] - z);
            const db = Math.hypot(b[0] - x, b[1] - z);
            const s = db >= da ? 1 : -1;
            bearing = Math.atan2((b[0] - a[0]) * s, -(b[1] - a[1]) * s);
          }
        }
        const dup = arms.find((a) => {
          let da = Math.abs(a.bearing - bearing);
          if (da > Math.PI) da = Math.PI * 2 - da;
          if (da >= 0.35) return false;
          // 同一条路被 OSM 拆成两段时，两条臂在**法向上几乎重合**，只在沿路方向
          // 差几米。用点距（<7m）判不出来：实测两条臂相距 8.6m，被当成两个不同
          // 进口，同一条路上叠出前后错位的两排白条，对面方向却一条都没有。
          const ax = Math.sin(a.bearing);
          const az = -Math.cos(a.bearing);
          const lat = Math.abs((px - a.x) * -az + (pz - a.z) * ax);
          return lat < 3.0;
        });
        if (dup) {
          if (c.width > dup.width) {
            dup.width = c.width;
            dup.t = c.t;
          }
          continue;
        }
        arms.push({ x: px, z: pz, width: c.width, bearing, t: c.t, bx: c.bx, bz: c.bz, edge: dist });
      }
      // 用“合成路口”统一铺装这个群：斑马线/停止线只画在外圈真实进口上。
      // id 用负数，避免和 OSM 节点冲突；地形压平会跳过它。
      if (arms.length >= 3) {
        const sid = -(1000000 + cid);
        this.junctionInfo.set(sid, {
          id: sid,
          x,
          z,
          radius,
          y,
          tokens: new Set<string>(),
          outside: arms,
          kind: 'multi',
          suppress: false,
          // 斑马线/停止线整组落在 `R + bandLen + 0.9` 以内；`radius + 14` 在
          // R 被拉大（群里有宽路口）时就短了，车道线会直接穿过白条。
          markReach: R + 7.5,
          synthetic: true,
          noCrosswalk: this.isMinorCrossing(arms) || this.isQuietCrossing(x, z, arms),
        });
        this.data.junctions.push({ id: sid, x, z });
        this.junctions.add(sid, x, z);
      }
      cid++;
    }
  }

  private flattenJunctions() {
    flattenJunctionHeights(this.junctionInfo, this.tokens);
  }

  /** 这个点是否落在路口进口区，用来在斑马线前收掉车道线。 */
  private junctionMarkAt(x: number, z: number, y: number) {
    // 环道本身已有独立车道线；进口道的线不能压到环道上，否则入口处会出现
    // 一排横向白线/斜线，看起来像环岛标线画错了。
    // 只压到环缘内侧 0.8m：进口现在会伸进环道铺面以下，标线必须一路画到环缘，
    // 否则让行线前会有 8m 完全没有车道线的大黑块（俯拍特别显眼）。
    for (const rb of this.roundabouts) {
      if (Math.hypot(x - rb.x, z - rb.z) < rb.r + rb.w / 2 + 0.8) return true;
    }
    return this.junctions.markAt(x, z, y);
  }

  /**
   * 右转专用道（slip lane）+ 渠化岛。
   *
   * 真实的大型交叉口在「进入路口后向右转」的那个角上，会把右转从信号里分出来：
   * 一条 4.5~5.5m 的专用道绕着转角走，与直行车道之间用一块抬起的三角渠化岛隔开。
   * 之前的做法只有 1/4 圆沥青圆角（r ≈ 5~7.5m），右转车必须先进路口再拐，既不像
   * 现实、也让右转与直行在同一块铺面上互相卡。
   *
   * 生成条件全部来自几何，不写死任何一条路：
   * - 相邻两臂夹角 0.9~2.4 rad，且确实是右转（cross(-uA, uB) > 0.25）
   * - 两臂宽度 ≥ 7m（支路不设专用道），路缘交点距路口中心 19~46m（有空间）
   * - 专用道起点必须落在斑马线以外（s1 > edge + 8），不能压到行人过街
   * - 渠化岛面积 ≥ 30m²
   */
  private buildSlipLanes() {
    const W = 5.0;
    const islandW = 3.2;
    let made = 0;
    let skippedNarrow = 0;
    let skippedTaken = 0;
    for (const info of this.junctionInfo.values()) {
      // 合成路口群（大交叉口被拆成多个节点时合并出来的负 id）正是最需要渠化的地方，
      // 不能排除；它有自己的外圈进口点，几何一样成立。
      if (info.suppress || info.fakeCrossing) continue;
      if (!info.kind || !/^(cross|multi|skew|t)$/.test(info.kind)) continue;
      if (info.outside.length < 3 || info.outside.length > 4) continue;
      const jy = info.y ?? this.geo.heightAt(info.x, info.z) + ROAD_LIFT;
      const os = info.outside.slice().sort((a, b) => a.bearing - b.bearing);
      const m = os.length;
      for (let i = 0; i < m; i++) {
        const A = os[i];
        // 右转 = 按顺时针取**前一条**臂：罗盘角顺时针增大，A 进（-uA）转右出 B（uB）。
        const B = os[(i - 1 + m) % m];
        let sw0 = B.bearing - A.bearing;
        while (sw0 <= -Math.PI) sw0 += Math.PI * 2;
        while (sw0 > Math.PI) sw0 -= Math.PI * 2;
        if (Math.abs(sw0) < 0.9 || Math.abs(sw0) > 2.4) continue;
        if (Math.min(A.width, B.width) < 9.5) continue;
        const uAx = Math.sin(A.bearing), uAz = -Math.cos(A.bearing);
        const uBx = Math.sin(B.bearing), uBz = -Math.cos(B.bearing);
        const nAx = -uAz, nAz = uAx, nBx = -uBz, nBz = uBx;
        const sA = ((B.x - A.x) * nAx + (B.z - A.z) * nAz) >= 0 ? 1 : -1;
        const sB = ((A.x - B.x) * nBx + (A.z - B.z) * nBz) >= 0 ? 1 : -1;
        // 两条路缘线的交点 = 这个转角的理论尖角（与 cornerSolids 同一套算法）
        const C = lineIntersect(
          A.x + nAx * sA * (A.width / 2), A.z + nAz * sA * (A.width / 2), uAx, uAz,
          B.x + nBx * sB * (B.width / 2), B.z + nBz * sB * (B.width / 2), uBx, uBz
        );
        if (!C) continue;
        if (Math.hypot(C[0] - info.x, C[1] - info.z) > 60) continue;
        // 从尖角指向各自进口外侧的单位向量（uA/uB 的方向不保证朝外，这里显式定）
        let dAx = uAx, dAz = uAz;
        if ((A.x - C[0]) * dAx + (A.z - C[1]) * dAz < 0) { dAx = -dAx; dAz = -dAz; }
        let dBx = uBx, dBz = uBz;
        if ((B.x - C[0]) * dBx + (B.z - C[1]) * dBz < 0) { dBx = -dBx; dBz = -dBz; }
        // 尖角处两条路缘的夹角：太尖（<55°）做不出岛，太平（>150°）等于直行，都不做
        const cosT = dAx * dBx + dAz * dBz;
        if (cosT > 0.55 || cosT < -0.87) continue;
        // 缘石半径必须与 cornerSolids 完全一致，否则岛会压进转角铺面
        const r = clamp(Math.min(A.width, B.width) * 0.45, 4.5, 7.5);
        const rw = r + 1.8;                     // 转角人行道外缘
        const R = rw + islandW + W / 2;         // 专用道中心线半径（圆心＝尖角 C）
        const a1 = Math.atan2(dAz, dAx);
        const a2 = Math.atan2(dBz, dBx);
        let sw = a1 - a2;
        while (sw <= -Math.PI) sw += Math.PI * 2;
        while (sw > Math.PI) sw -= Math.PI * 2;
        if (Math.abs(sw) < 0.9) continue;
        // 两端沿弧再各多走一小段，让端头钻进各自车行道里（埋进去才没有断头）
        const extOf = (w: number) => {
          const room = w / 2 - W / 2 - 0.6;
          if (room <= 0) return 0;
          return Math.min(0.42, room / (R * Math.abs(sw)));
        };
        const extA = extOf(A.width);
        const extB = extOf(B.width);
        if (extA < 0.10 || extB < 0.10) { skippedNarrow++; continue; }
        const T0 = -extB;
        const T1 = 1 + extA;
        const N = 26;
        const at = (t: number, rad: number): [number, number] => {
          const ang = a2 + sw * t;
          return [C[0] + Math.cos(ang) * rad, C[1] + Math.sin(ang) * rad];
        };
        const pts: number[][] = [];
        for (let k = 0; k <= N; k++) pts.push(at(T0 + ((T1 - T0) * k) / N, R));
        // 高程：转角内侧统一取路口基准面（这条路完全落在路口的平整范围里）
        const elev = new Array(pts.length).fill(jy + 0.05 - ROAD_LIFT);
        // 渠化岛 = 人行道外缘(rw) 与 专用道内缘(R-W/2) 之间的环形扇区
        const island: number[][] = [];
        const outerArc: number[][] = [];
        const innerArc: number[][] = [];
        const Mi = 14;
        for (let k = 0; k <= Mi; k++) outerArc.push(at(k / Mi, R - W / 2));
        for (let k = 0; k <= Mi; k++) innerArc.push(at(k / Mi, r + 0.1));
        for (const q of outerArc) island.push(q);
        for (let k = Mi; k >= 0; k--) island.push(innerArc[k]);
        const area = polygonArea(island);
        if (area < 22) { skippedNarrow++; continue; }
        // 转角是不是真的空着：合成路口群把相距几十米的几个节点并成一个 id 求几何，
        // 它的“转角”可能正好压在另一条车行道（甚至两条）上。岛和专用道铺上去就会
        // 横穿那条路 —— 俯拍是一条黑带从绿岛中间穿过去，比不渠化更难看。
        if (this.cornerOccupied(island, pts, A, B)) { skippedTaken++; continue; }
        // 专用道外侧的人行道，把转角临街区一侧补齐
        const walkPts: number[][] = [];
        for (let k = 0; k <= Mi; k++) walkPts.push(at(k / Mi, R + W / 2 + 0.95));
        this.slipIslands.push({ p: island, y: jy + 0.22, outer: outerArc, inner: innerArc });
        const sgn = sw > 0 ? 1 : -1;
        const angMid = a2 + sw * 0.5;
        this.slipArrows.push({
          x: C[0] + Math.cos(angMid) * R,
          z: C[1] + Math.sin(angMid) * R,
          dx: sgn * Math.sin(angMid),
          dz: -sgn * Math.cos(angMid),
          y: jy,
        });
        this.slipWalks.push({ p: walkPts, e: new Array(walkPts.length).fill(jy + CURB_H - WALK_LIFT) });
        // ── 可行驶面：合成一条 token，交给 sample()/车辆物理 ──
        const len = stationsOf(pts)[pts.length - 1];
        const tok: Tokens = {
          id: `slip-${info.id}-${i}`,
          n: '',
          p: pts,
          w: W,
          b: 0,
          u: 0,
          o: 1,
          l: 1,
          c: 'service',
          d: len,
          laneW: W,
          elev,
          maxHalf: W / 2,
        };
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const [px, pz] of pts) {
          minX = Math.min(minX, px);
          maxX = Math.max(maxX, px);
          minZ = Math.min(minZ, pz);
          maxZ = Math.max(maxZ, pz);
        }
        tok.bb = [minX, minZ, maxX, maxZ];
        this.tokens.push(tok);
        if (info.id != null) this.slipInfoIds.add(info.id);
        made++;
      }
    }
    console.info(`[roads] 右转专用道 ${made} 条 / 渠化岛 ${this.slipIslands.length} 处（窄口跳过 ${skippedNarrow} / 转角被占用跳过 ${skippedTaken}）`);
  }

  /**
   * 转角是否已被别的车行道占用。两条判据：
   * ① 渠化岛多边形被某条车行道中心线穿过累计 > 2.5m；
   * ② 专用道弧线中段（离两条进口锚点都足够远的那一段）落在别的车行道半幅以内。
   * 端头伸进本进口的部分不参与判定 —— 那本来就是压在自家车行道上。
   */
  private cornerOccupied(
    island: number[][],
    arc: number[][],
    A: { x: number; z: number; width: number },
    B: { x: number; z: number; width: number }
  ) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of island) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const pad = 16;
    for (const t of this.tokens) {
      if (t.id.startsWith('slip-') || t.drop || t.b || t.u) continue;
      if (/footway|pedestrian|path|cycleway|steps|track/.test(t.c)) continue;
      if (!t.bb) continue;
      if (t.bb[2] < minX - pad || t.bb[0] > maxX + pad || t.bb[3] < minZ - pad || t.bb[1] > maxZ + pad) continue;
      let inside = 0;
      for (let i = 1; i < t.p.length; i++) {
        const a = t.p[i - 1];
        const b = t.p[i];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(L / 1.5));
        const step = L / steps;
        for (let k = 0; k <= steps; k++) {
          const x = a[0] + ((b[0] - a[0]) * k) / steps;
          const z = a[1] + ((b[1] - a[1]) * k) / steps;
          if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
          if (pointInPoly(x, z, island)) inside += step;
        }
      }
      if (inside > 2.5) return true;
    }
    for (const [x, z] of arc) {
      if (Math.hypot(x - A.x, z - A.z) < A.width / 2 + 2) continue;
      if (Math.hypot(x - B.x, z - B.z) < B.width / 2 + 2) continue;
      const nc = this.nearestCenter(x, z, 26);
      if (nc && nc.d < nc.half - 0.3) return true;
    }
    return false;
  }

  /** 右转专用道铺面由合成 token 绘制；渠化岛与外侧人行道各留一份几何。 */
  private slipIslands: { p: number[][]; y: number; outer: number[][]; inner: number[][] }[] = [];
  private slipWalks: { p: number[][]; e: number[] }[] = [];
  /** 专用道上的右转箭头（位置 + 行进方向）。 */
  private slipArrows: { x: number; z: number; dx: number; dz: number; y: number }[] = [];

  // ───────────────────────── 路口整板 ─────────────────────────
  /**
   * 地面人行道 / 过街接驳段的纵断面按端点插值，两端一旦分属不同标高的路口，
   * 中间就会高出路面 0.5~1.5m，铺出来是压在沥青上的一块深色浮板（俯拍最显眼）。
   * 这些点其实都落在别人的铺面里：把采样点高度吸到那个路面上，
   * 只在同一层（高差 ≤ 2.5m，且不是头顶的桥）生效。
   */
  private snapGroundPaths() {
    let tokens = 0;
    let pts = 0;
    for (const t of this.tokens) {
      if (!/footway|pedestrian|path|cycleway|steps/.test(t.c)) continue;
      if (t.b || t.u) continue;
      let changed = false;
      for (let i = 0; i < t.p.length; i++) {
        const x = t.p[i][0];
        const z = t.p[i][1];
        const hit = this.surface.sample(x, z, t.elev[i]);
        if (!hit.onRoad) continue;
        if (hit.token === t) continue;
        if (hit.token?.b && hit.y > t.elev[i] + 0.6) continue;
        if (hit.y < t.elev[i] - 2.5) continue;
        if (Math.abs(hit.y - t.elev[i]) > 0.08) {
          t.elev[i] = hit.y;
          changed = true;
          pts++;
        }
      }
      if (changed) tokens++;
    }
    if (tokens) console.info(`[roads] 人行道贴地 ${tokens} 条 / ${pts} 点`);
  }

  /**
   * 最后一道纵断面收口：局部“针尖”。
   *
   * 密采样 token（2~4m 一点）里，任何一道后置 pass 单点改高程都会留一根针
   * （实测 33662：242 点，前后 2.4m 站距坡度正常，中间 7.2m 内跳 2.2m，
   * 折合 30%，开过去是明显的“弹一下”）。`finalizeProfiles` 的局部窗口
   * 要求窗口两端站距 ≥2 点、跨度 120m，密采样长 token 上会判成“可接受”，
   * 所以这里用一条更窄、只看单点的收口兜底。
   *
   * 只处理车行道、只修 |dy|>1.8 且站距 ≤9m 的点，窗口 ±5 点、两端标高钉死，
   * 不整条重限坡，路口进口标高不会被改走。
   */
  private limitLocalSpikes() {
    let fixed = 0;
    for (const t of this.tokens) {
      if (!t.elev || t.p.length < 6) continue;
      if (t.ra || t.uturn || t.b || t.u) continue;
      if (/footway|pedestrian|path|cycleway|steps/.test(t.c)) continue;
      const s = stationsOf(t.p);
      let hit = 0;
      for (let guard = 0; guard < 4; guard++) {
        let bad = -1;
        for (let i = 0; i < t.p.length - 1; i++) {
          const ds = s[i + 1] - s[i];
          if (ds > 9) continue;
          if (Math.abs(t.elev[i + 1] - t.elev[i]) > 1.8) { bad = i; break; }
        }
        if (bad < 0) break;
        const a = Math.max(0, bad - 5);
        const b = Math.min(t.p.length - 1, bad + 6);
        if (b - a < 4) break;
        const ya = t.elev[a], yb = t.elev[b];
        const L = Math.max(1e-3, s[b] - s[a]);
        for (let k = a + 1; k < b; k++) t.elev[k] = ya + ((yb - ya) * (s[k] - s[a])) / L;
        hit++;
      }
      if (hit) fixed++;
    }
    if (fixed) console.info(`[roads] 局部针尖摊平 ${fixed} 条`);
  }

  /**
   * 路口整板：把各进口在路口内的铺装合成**一块**多边形，一次铺平。
   *
   * 以前每条进口的 ribbon 各自铺到自己的 OSM 节点：三四条不同宽度、不同角度的沥青带
   * 在中心互相压叠，每条带子各自收边，俯拍就是一片刀口交错的深色板块 —— 看着"完全不像
   * 路口"。真实路口是一整块连通铺装，边界只由各进口的路缘弧组成，所以这里：
   *
   *   边界 = 各进口外缘（路口嘴边那两个路缘点）连线，
   *          相邻进口之间接一段缘石圆弧（圆心 = 两条路缘线交点 C，半径 r 与 cornerSolids 同一套）。
   *
   * 铺在 `jy + 0.05`：比 ribbon 顶面高约 5cm、比转角扇形高 10mm、比斑马线低 10mm，
   * 底下的重叠带子/刀口/拼缝全被这一块盖住，标线和斑马线仍露在最上面。
   * 只对「3 条以上进口、非环岛、非分离式立交」的路口生成；多边形自交或面积过小整处跳过
   * （宁可维持现状，也不要铺出一块乱飞的板）。
   */
  private buildJunctionPlates() {
    let made = 0;
    let skipped = 0;
    let clusterMade = 0;
    let fallback = 0;
    let unionMade = 0;
    let unionTried = 0;
    let unionNull = 0;
    type PadInfo = {
      id?: number;
      x: number;
      z: number;
      y?: number;
      radius: number;
      kind?: string;
      synthetic?: boolean;
      outside: { x: number; z: number; width: number; bearing: number }[];
      corners?: number[][];
    };
    const push = (info: PadInfo, asCluster = false) => {
      let p = this.plateOutline(info);
      // 只对 pad 轮廓可靠的十字/T/斜交做“ribbon 裁到板边”：多岔/合成群的 pad 不是
      // 一组共享边，裁完会露出中央分隔带楔形或大块斜切黑面，保留 ribbon 从板下穿过更稳。
      let clipped = !info.synthetic && info.outside.length >= 3 &&
        (info.kind === 'cross' || info.kind === 't' || info.kind === 'skew');
      let fallbackPad = false;
      // ── 拓扑并集面优先 ──
      // plateOutline 是各进口嘴角点的凸包：三岔/五岔/斜交/双幅一律取最外包围，
      // 凹角、双幅中间的绿化带、相邻腿之间的空地全被圈进铺装 —— 这就是那块
      // 又大又斜的灰补丁。拓扑的 legs 给出了每条腿的精确方向和宽度，
      // 它们的并集边界与 ribbon 的外边同源（都是 w/2），铺上去正好齐缝。
      let unionFace = false;
      const tn = topoNodeAt(info.x, info.z);
      if (TOPO_FACE && !info.synthetic && tn && tn.legs.length >= 2) {
        unionTried++;
        const f = junctionFace(tn);
        if (!f) unionNull++;
        if (f && f.area >= 30) {
          const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
          p = { p: f.p, y: jy + 0.06, w: f.w };
          // 并集边界可靠，可以放心把 ribbon 裁到它上面
          clipped = true;
          unionFace = true;
          unionMade++;
        }
      }
      // 自交/面积超限的板不硬铺，但也不能让进口 ribbon 在路口处留一个三角洞：
      // 用 buildJunctionInfo 已经算好的“进口嘴边点 + 中心”凸包兜底。
      if (!p && info.corners && info.corners.length >= 3) {
        const maxW = Math.max(...info.outside.map((o) => o.width));
        const area = polygonArea(info.corners);
        if (area >= 40 && area <= 9 * maxW * maxW) {
          const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
          p = { p: info.corners, y: jy + 0.06, w: maxW };
          clipped = false;
          fallbackPad = true;
          fallback++;
        }
      }
      if (!p) { skipped++; return; }
      // 整板略向外扩 2m：ribbon 端头裁到板边后，2m 采样/转角圆弧的毫米级差
      // 不会再露出一条草缝；扩出来的部分压在路缘/人行道下面，由更高的 walk 盖住。
      // 合成路口群的成员节点不扩：几十个小板各自外扩会在大路口里连成一大块黑板。
      // 拓扑并集面不扩：它的边界就是腿矩形的外边，扩 2m 会把铺装铺到路肩上去。
      const poly = expandPad(p.p, asCluster || unionFace ? 0 : 2.0);
      const extra = asCluster || fallbackPad ? [] : padMedianFills(info.outside, info.x, info.z);
      const guides = !asCluster && !fallbackPad ? padGuides(info.outside) : [];
      this.junctionPlates.push({ id: info.id, x: info.x, z: info.z, p: poly, y: p.y, w: p.w, clip: clipped, extra, guides });
      made++;
    };
    for (const info of this.junctionInfo.values()) {
      if (!info.kind || !/^(cross|multi|skew|t)$/.test(info.kind)) continue;
      if (info.median) continue;
      // ── 拓扑 effDeg 闸门：2 腿及以下不是路口 ──
      // 2 腿节点是 way 端点对接 / 路段接缝，`kind` 会回落成 `cross` 骗过上面的正则，
      // 于是每几十米就在一条连续主干路上铺一块 `lanes:0` 的整板 —— 没有车道线的
      // 灰补丁把车道线整段切断（东进大道实测最明显）。桥头/洞口/分层是真实分界，仍要板。
      const tn = topoNodeAt(info.x, info.z);
      if (tn && tn.effDeg <= 2 && tn.kind !== 'bridgehead' && tn.kind !== 'grade' && tn.kind !== 'tunnelportal') {
        continue;
      }
      // 环岛环上/环缘的节点不铺整板：pad 轮廓（还外扩 2m）会横切环道，
      // 把整个环盖成一块没有车道线的黑板——r=22 那种多环串联实测最明显。
      // 环道本身是连续 ribbon，不需要整板补缝。
      if (this.roundabouts.some((rb) => Math.hypot(info.x - rb.x, info.z - rb.z) < rb.r + rb.w / 2 + 12)) continue;
      // 合成路口群（把相距几十米的节点并成一个负 id 的大路口）**不铺整板**：
      // 它的进口远在不同的节点上，按它自己的外缘闭合会把整块街区圈进铺装里。
      // 但群里最乱的地方恰恰是各个真实节点：所以逐个 member 节点铺小整板，
      // 一块一块把每个节点处压叠的 ribbon 端头盖住。
      if (info.synthetic) {
        const cid = -(info.id ?? 0) - 1000000;
        const cl = this.junctionClusters.get(cid);
        if (!cl) { skipped++; continue; }
        for (const mid of cl.members) {
          const mi = this.junctionInfo.get(mid);
          if (!mi || mi.median) continue;
          push(mi, true);
          clusterMade++;
        }
        // 成员板之间那 24~43m 的内部短连接也要铺上，否则四块板是一圈“断开的小岛”。
        // 走廊只压在内部 token 上，不填矩形中心，所以四个转角街区仍然保持绿地。
        for (const t of this.groupLinks.get(cid) || []) {
          const poly = corridorPolygon(t.p, t.w + 1.3);
          if (poly.length < 3 || polySelfIntersects(poly)) { skipped++; continue; }
          const mid = t.p[Math.floor(t.p.length / 2)];
          this.junctionPlates.push({
            id: info.id,
            x: mid[0],
            z: mid[1],
            p: poly,
            y: cl.y + 0.055,
            w: t.w,
          });
          clusterMade++;
        }
        continue;
      }
      // 群成员只由上面的 synthetic 分支统一铺一次小板；这里再铺一遍
      // 会在同一个位置生成两块同高板，俯视时互相闪烁、也浪费顶点。
      if (info.id != null && this.clusterIdOf.has(info.id)) continue;
      push(info);
    }
    // 整板空间索引（60m 格）：clipAtPads 每 2m 采一点，不能线性扫全表。
    this.rebuildPadCells();
    console.info(`[roads] 路口整板 ${made} 处（其中凸包兜底 ${fallback} / 合成路口群的成员节点 ${clusterMade} / 自交或过小跳过 ${skipped}）`);
    console.info(
      `[roads] 拓扑并集面 ${unionMade} 处 / 尝试 ${unionTried} / 轮廓失败 ${unionNull}（其余退回凸包）`
    );
    if (this.topoPairsMerged) {
      console.info(`[roads] 拓扑双幅合并 ${this.topoPairsMerged} 条假腿（按拓扑 pairs，几何去重漏掉的中距 8~20m 那一批）`);
    }
  }

  /** 热启动时从缓存 cluster 的成员节点重建内部短 token 走廊。 */
  private rebuildGroupLinks() {
    if (!this.junctionClusters.size) return;
    for (const [cid, cl] of this.junctionClusters) {
      if (cl.members.length < 3 || this.groupLinks.has(cid)) continue;
      const ms = new Set(cl.members);
      const links: Tokens[] = [];
      for (const t of this.tokens) {
        if (t.d < 3 || t.d > 50 || t.b || t.u || t.ra || t.uturn) continue;
        if (/footway|pedestrian|path|cycleway|steps|track/.test(t.c)) continue;
        if (t.n && t.d > 45) continue;
        if (t.sNode == null || t.eNode == null) continue;
        if (ms.has(t.sNode) && ms.has(t.eNode)) links.push(t);
      }
      if (links.length) this.groupLinks.set(cid, links);
    }
  }

  /**
   * 热启动时只补合成群内部走廊：成员节点自己的板已经在缓存里，
   * 重新铺整块会因为轮廓不可靠又把街区圈进去。
   */
  private addSyntheticCorridors() {
    let made = 0;
    for (const info of this.junctionInfo.values()) {
      if (!info.synthetic || info.id == null) continue;
      const cid = -info.id - 1000000;
      const cl = this.junctionClusters.get(cid);
      if (!cl) continue;
      for (const t of this.groupLinks.get(cid) || []) {
        const poly = corridorPolygon(t.p, t.w + 1.3);
        if (poly.length < 3 || polySelfIntersects(poly)) continue;
        const mid = t.p[Math.floor(t.p.length / 2)];
        this.junctionPlates.push({ id: info.id, x: mid[0], z: mid[1], p: poly, y: cl.y + 0.055, w: t.w });
        made++;
      }
    }
    if (made) console.info(`[roads] 合成路口群走廊板 ${made} 块（热启动）`);
  }

  /** 生成单个路口的整板轮廓；返回 null 表示这处几何不可靠，不铺。 */
  private plateOutline(info: {
    x: number;
    z: number;
    y?: number;
    radius: number;
    outside: { x: number; z: number; width: number; bearing: number }[];
  }): { p: number[][]; y: number; w: number } | null {
    const os = info.outside.slice().sort((a, b) => a.bearing - b.bearing);
    const m = os.length;
    if (m < 3) return null;
    const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
    const maxW = Math.max(...os.map((o) => o.width));
    // 进口太窄（多半是群内接缝/错位支路）：它的"嘴边"点没有意义，整处不铺
    const half = os.map((o) => Math.max(2.6, o.width / 2));
    const ux = os.map((o) => Math.sin(o.bearing));
    const uz = os.map((o) => -Math.cos(o.bearing));
    const nx = os.map((_, i) => -uz[i]);
    const nz = os.map((_, i) => ux[i]);
    const R: number[][] = [];
    const L: number[][] = [];
    for (let i = 0; i < m; i++) {
      R.push([os[i].x + nx[i] * half[i], os[i].z + nz[i] * half[i]]);
      L.push([os[i].x - nx[i] * half[i], os[i].z - nz[i] * half[i]]);
    }
    const poly: number[][] = [];
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      // 进口嘴边（从左路缘到右路缘），顺时针绕一圈
      poly.push(L[i], R[i]);
      // 本进口右路缘 × 下一条进口左路缘 的交点 = 转角尖点
      const C = lineIntersect(R[i][0], R[i][1], ux[i], uz[i], L[j][0], L[j][1], ux[j], uz[j]);
      if (!C) continue;
      const ax = R[i][0] - C[0], az = R[i][1] - C[1];
      const bx = L[j][0] - C[0], bz = L[j][1] - C[1];
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      if (la < 1.5 || lb < 1.5) continue;
      const cosT = clamp((ax * bx + az * bz) / (la * lb), -1, 1);
      const th = Math.acos(cosT);
      const tanH = Math.tan(th / 2);
      // 两条路缘几乎平行（近直行）或夹角过锐：不做弧，直接用直线连
      if (!(tanH > 0.08) || th > 2.75) continue;
      const r = clamp(Math.min(os[i].width, os[j].width) * 0.45, 4.5, 7.5);
      // 切点距尖点的距离 = r / tan(θ/2)，夹到路边长度以内
      const ct = Math.min(r / tanH, la * 0.92, lb * 0.92);
      if (!(ct > 0.8)) continue;
      const Ti: [number, number] = [C[0] + (ax / la) * ct, C[1] + (az / la) * ct];
      const Tj: [number, number] = [C[0] + (bx / lb) * ct, C[1] + (bz / lb) * ct];
      // 圆心 = 尖点沿角平分线退 r / sin(θ/2)
      const mx = ax / la + bx / lb;
      const mz = az / la + bz / lb;
      const ml = Math.hypot(mx, mz);
      poly.push(Ti);
      if (ml > 0.08) {
        const dc = r / Math.max(0.22, Math.sin(th / 2));
        const ox = C[0] + (mx / ml) * dc;
        const oz = C[1] + (mz / ml) * dc;
        const a0 = Math.atan2(Ti[1] - oz, Ti[0] - ox);
        const a1 = Math.atan2(Tj[1] - oz, Tj[0] - ox);
        let da = a1 - a0;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        const seg = Math.max(3, Math.ceil(Math.abs(da) / 0.24));
        for (let k = 1; k < seg; k++) {
          const t = a0 + (da * k) / seg;
          poly.push([ox + Math.cos(t) * r, oz + Math.sin(t) * r]);
        }
      }
      poly.push(Tj);
    }
    if (poly.length < 5) return null;
    const area = polygonArea(poly);
    // 面积闸：真实路口铺装大致在「最宽进口 × 最宽进口」量级以内，超过 9 倍说明
    // 轮廓把某个街区圈进去了（多岔/群组），宁可跳过。
    if (area < 40 || area > 9 * maxW * maxW) return null;
    if (polySelfIntersects(poly)) return null;
    // 铺装标高不能信 `info.y`：群组里各节点的 y 是"最高进口"，而 flattenJunctions
    // 可能把实际 ribbon 拉到另一层，差 2~3m 时整板就悬在半空（俯拍一块浮空黑板）。
    // 直接采这块板覆盖到的真实路面，取最高点再抬 5cm；高差超过 1m 说明它跨了台阶，不铺。
    let ymax = -Infinity;
    let ymin = Infinity;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of poly) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const gx = Math.max(2, Math.min(6, Math.ceil((maxX - minX) / 5)));
    const gz = Math.max(2, Math.min(6, Math.ceil((maxZ - minZ) / 5)));
    for (let a = 0; a <= gx; a++) {
      for (let b = 0; b <= gz; b++) {
        const px = minX + ((maxX - minX) * a) / gx;
        const pz = minZ + ((maxZ - minZ) * b) / gz;
        if (!pointInPoly(px, pz, poly)) continue;
        const hit = this.surface.sample(px, pz, jy);
        if (!hit.onRoad) continue;
        const hy = hit.y;
        if (hy > ymax) ymax = hy;
        if (hy < ymin) ymin = hy;
      }
    }
    if (!Number.isFinite(ymax)) return null;
    if (ymax - ymin > 1.0) return null;
    // 板面必须压在斑马线之下（斑马线 = jy + 0.16 左右）。以前取 ymax+0.05，
    // 进口里只要有一小段高出 jy 半米，整块板就浮到斑马线上面，把白条全盖掉。
    return { p: poly, y: Math.min(ymax + 0.05, jy + 0.06), w: maxW };
  }

  /** 路口整板几何（构造期一次算好，buildChunk 按分块裁剪后直接铺）。 */
  private junctionPlates: { id?: number; x: number; z: number; p: number[][]; y: number; w: number; clip?: boolean; extra?: number[][][]; guides?: number[][][] }[] = [];
  /** 整板空间索引：clipAtPads 每 2m 采样一次，不能线性扫 2000 块板。 */
  private padCells = new Map<string, number[]>();

  private addClusterCorners(
    info: { x: number; z: number; radius: number; y?: number; outside: { x: number; z: number; width: number; bearing: number }[] },
    walkB: MeshBuilder
  ) {
    if (info.outside.length < 3) return;
    const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
    const os = info.outside.slice().sort((a, b) => a.bearing - b.bearing);
    for (let i = 0; i < os.length; i++) {
      const A = os[i];
      const B = os[(i + 1) % os.length];
      let da = B.bearing - A.bearing;
      while (da <= -Math.PI) da += Math.PI * 2;
      while (da > Math.PI) da -= Math.PI * 2;
      if (Math.abs(da) < 0.55 || Math.abs(da) > 2.2) continue;
      const uAx = Math.sin(A.bearing), uAz = -Math.cos(A.bearing);
      const uBx = Math.sin(B.bearing), uBz = -Math.cos(B.bearing);
      const nAx = -uAz, nAz = uAx, nBx = -uBz, nBz = uBx;
      // 取朝向另一条进口的那一侧路缘
      const sA = ((B.x - A.x) * nAx + (B.z - A.z) * nAz) >= 0 ? 1 : -1;
      const sB = ((A.x - B.x) * nBx + (A.z - B.z) * nBz) >= 0 ? 1 : -1;
      const C = lineIntersect(
        A.x + nAx * sA * (A.width / 2), A.z + nAz * sA * (A.width / 2), uAx, uAz,
        B.x + nBx * sB * (B.width / 2), B.z + nBz * sB * (B.width / 2), uBx, uBz
      );
      if (!C) continue;
      const cj = Math.hypot(C[0] - info.x, C[1] - info.z);
      if (cj < info.radius * 0.55 || cj > info.radius + 30) continue;
      const theta = Math.acos(clamp(uAx * uBx + uAz * uBz, -1, 1));
      if (theta < 0.55 || theta > 2.2) continue;
      const tanHalf = Math.max(0.12, Math.tan(theta / 2));
      const t = clamp(Math.min(A.width, B.width) * 0.55 / tanHalf, 2.5, 10);
      const P1: [number, number] = [C[0] + uAx * t, C[1] + uAz * t];
      const P2: [number, number] = [C[0] + uBx * t, C[1] + uBz * t];
      const steps = Math.max(6, Math.ceil(t / 1.2));
      const arc: number[][] = [];
      for (let k = 0; k <= steps; k++) {
        const s = k / steps;
        const w0 = (1 - s) * (1 - s);
        const w1 = 2 * (1 - s) * s;
        const w2 = s * s;
        arc.push([w0 * P1[0] + w1 * C[0] + w2 * P2[0], w0 * P1[1] + w1 * C[1] + w2 * P2[1]]);
      }
      const poly = [[C[0], C[1]], ...arc];
      let area = 0;
      let far = 0;
      for (let k = 0; k < poly.length; k++) {
        const q = poly[k];
        const nq = poly[(k + 1) % poly.length];
        area += q[0] * nq[1] - nq[0] * q[1];
        far = Math.max(far, Math.hypot(q[0] - info.x, q[1] - info.z));
      }
      area = Math.abs(area) / 2;
      // 退化/过大的角会变成白色扇子或盖住整条进口，直接丢掉。
      if (area < 0.8 || area > 260 || far > info.radius + 26) continue;
      addPolygon(walkB, poly, jy + 0.12, {
        lanes: 1,
        oneway: 1,
        kind: 1,
        bridge: 0,
        width: 1.8,
      });
    }
  }

  /**
   * 宽进口的渠化岛：只在单幅单向、宽度 ≥9.5m 的进口上做，
   * 放在进车方向右侧（右转车道与直行车道之间），从停止线外开始向上游收尖。
   * 双向单幅路不做，避免把岛放到对向车道上。
   */
  private addClusterIslands(
    info: { x: number; z: number; y?: number; outside: { x: number; z: number; width: number; bearing: number; t?: Tokens; edge?: number }[] },
    islandB: MeshBuilder
  ) {
    const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
    for (const o of info.outside) {
      const t = o.t;
      if (!t || t.o !== 1 || o.width < 9.5) continue;
      const ux = Math.sin(o.bearing);
      const uz = -Math.cos(o.bearing);
      const nx = -uz;
      const nz = ux;
      const band = Math.min(5.2, Math.max(3.0, o.width * 0.72));
      const d0 = (o.edge ?? 0) + band + 3.0;
      const len = Math.min(12, Math.max(7, o.width * 0.65));
      const off = o.width / 2 - 2.2;
      if (off < 2.2) continue;
      const px = (d: number, lat: number) => [o.x + ux * d + nx * lat, o.z + uz * d + nz * lat] as [number, number];
      const c0 = px(d0, off);
      const c1 = px(d0 + len, off);
      const h0 = this.surface.sample(c0[0], c0[1], info.y);
      const h1 = this.surface.sample(c1[0], c1[1], info.y);
      if (!h0.onRoad || !h1.onRoad || h0.dist > h0.width / 2 || h1.dist > h1.width / 2) continue;
      const a = px(d0, off - 1.0);
      const b = px(d0, off + 1.0);
      const c = px(d0 + len, off + 0.25);
      const d = px(d0 + len, off - 0.25);
      addPolygon(islandB, [a, b, c, d], jy + 0.14, { lanes: 0, oneway: 0, kind: 0, bridge: 0, width: 1.8 });
    }
  }

  /**
   * 合成路口群的斑马线：不靠横断面扫描（分幅路的短支路端点会让 `sample.dist`
   * 突然变大，扫描只剩 2m，整条斑马线被判失败），而是直接沿每条“外圈进口”
   * 的 token 中心线放一组，宽度取 token 实际宽度。这样 5 岔/6 岔每条腿都有，
   * 内部短连接段不会重复画。
   */
  /**
   * 一个进口断面上「一整组斑马线」的几何 —— 全项目只有这一份判据。
   *
   * 扫描本幅 + 紧邻对向幅 → 合并分段 → 宽度夹取 → 用已经铺出来的实体把整条带子推出去。
   * `buildChunk`（真实节点）和 `addClusterCrosswalks`（合成簇）都调它，
   * 任何一条判据只改这里，不会再出现"一边改了、另一边还是老逻辑"的错位。
   *
   * 返回 null 表示这个进口不该画（进口太短 / 扫不到路面 / 宽度不足）。
   * 注意：外推**会就地修改 `o.x/o.z/o.edge`**，调用方要拿返回值里的 `ox/oz` 做去重。
   */
  private crosswalkBand(
    info: {
      x: number;
      z: number;
      y?: number;
      radius: number;
      outside: JunctionArm[];
      solids?: { x0: number; x1: number; z0: number; z1: number; p: number[][] }[];
    },
    o: JunctionArm,
    _surfY: (px: number, pz: number) => number,
    minTokenLen?: number
  ): CrosswalkBand | null {
    // 太短的进口放不下「停止线 + 斑马线」，它多半是群内连接段/错位支路；
    // 硬画会把白条压进核心，甚至和相邻腿叠成白扇子。
    if (minTokenLen !== undefined && o.t && o.t.d < minTokenLen) return null;

    const dirx = Math.sin(o.bearing);
    const dirz = -Math.cos(o.bearing);
    const nx = -dirz;
    const nz = dirx;
    // 斑马线进深（沿车行方向，也就是行人通道宽度）。扫描位置要用它。
    const bandLen = Math.min(5.2, Math.max(3.0, o.width * 0.72));
    // 扫描点必须落在斑马线自己要铺的那一段（o + dir × bandLen/2），
    // 不能前移固定 6m：斜交、短进口处 6m 已经越过本进口、扎进横向道路或下一个路口。
    const px0 = o.x + dirx * (bandLen * 0.5);
    const pz0 = o.z + dirz * (bandLen * 0.5);

    const tokHeading = (tk: Tokens) => {
      const a0 = tk.p[0];
      const a1 = tk.p[tk.p.length - 1];
      return Math.atan2(a1[0] - a0[0], -(a1[1] - a0[1]));
    };
    const isPara = (tk: Tokens) => {
      let da = Math.abs(tokHeading(tk) - o.bearing);
      if (da > Math.PI) da = Math.PI * 2 - da;
      return da < 0.5 || da > Math.PI - 0.5;
    };

    // ── 扫描本幅 + 紧邻的对向幅 ──
    // 双向分离式道路（中央分隔带，或 OSM 把一条路拆成两条平行 way）在路口断面上
    // 是两条平行 token，宽度常常不同（主幅 7m / 对向幅 5m）。只认同宽（±2.2m）时
    // 另一幅被整体过滤，斑马线只铺一半、对向车道一条白杠都没有。
    // 并入另一幅的硬闸：① 方向平行；② 宽度差 <12m；③ 只并紧邻一段（间隙 ≤4m、
    // 总宽 ≤ 2×本幅+10m），不链式合并；④ 含 s=0 的本段必须盖住本幅中心。
    const segs: { a: number; b: number; par: boolean }[] = [];
    let runStart: number | null = null;
    let runPara = false;
    for (let s = -8; s <= 8.001; s += 0.5) {
      const hit = this.surface.sample(px0 + nx * s, pz0 + nz * s, info.y);
      const tk = hit.token;
      const onRoad = hit.onRoad && !!tk && hit.dist <= hit.width / 2 + 0.2;
      const dw = onRoad ? Math.abs(tk!.w - o.width) : 0;
      const par = onRoad && dw >= 2.2 && dw < 12 && isPara(tk!);
      const on = onRoad && (dw < 2.2 || par);
      if (on && runStart === null) {
        runStart = s;
        runPara = par;
      } else if (on && par) runPara = true;
      if (!on && runStart !== null) {
        segs.push({ a: runStart, b: s, par: runPara });
        runStart = null;
        runPara = false;
      }
    }
    if (runStart !== null) segs.push({ a: runStart, b: 8, par: runPara });

    let bestW = 0;
    let bestA = 0;
    let bestB = 0;
    let bestPar = false;
    let bestSpans: { a: number; b: number }[] = [];
    for (let i = 0; i < segs.length; i++) {
      const s0 = segs[i];
      const n1 = segs[i + 1];
      // 只有「本段或右邻是对向幅」才合并；两段都是同宽段时**不要合并**，
      // 斜交路口扫到的第二段多半是隔壁那条腿，合并后中心会偏出 2m。
      const canMerge =
        !!n1 && (s0.par || n1.par) && n1.a - s0.b <= 4.0 && n1.b - s0.a <= o.width * 2 + 10;
      const a = s0.a;
      const b = canMerge ? n1.b : s0.b;
      const par = canMerge ? s0.par || n1.par : s0.par;
      const spans = canMerge
        ? [{ a: s0.a, b: s0.b }, { a: n1.a, b: n1.b }]
        : [{ a: s0.a, b: s0.b }];
      const w = b - a;
      const ov = Math.min(b, o.width / 2 + 1) - Math.max(a, -o.width / 2 - 1);
      if (ov < 1) continue;
      if (!par && !(a <= 0.5 && b >= -0.5)) continue;
      if (w > bestW) {
        bestW = w;
        bestA = a;
        bestB = b;
        bestPar = par;
        bestSpans = spans;
      }
    }
    if (bestW < 3.2) return null;

    let shift = (bestA + bestB) / 2;
    // 没有并入对向幅时必须夹回本幅：斜交路口扫描法向会扫到隔壁那条腿的路面。
    const halfW = bestPar ? Math.min(bestW / 2, 14) : Math.min(bestW / 2, o.width / 2);
    if (!bestPar) {
      const lim = Math.max(0, o.width / 2 - halfW);
      shift = Math.min(Math.max(shift, -lim), lim);
    }

    // ── 最后一道：用「已经铺出来的实体」把整条带子推出去 ──
    // 只判带子任一采样点落进路口核心凸包 / 转角沥青 / 转角人行道，就整组外移 0.5m
    // 重试（最多 6m）。不看几岔、不看斜交、不看几幅，也不依赖 radius+2.4 之类常数。
    if (info.solids && info.solids.length) {
      const latStep = Math.max(0.6, halfW / 3);
      for (let guard = 0; guard < 12; guard++) {
        let clash = false;
        for (let t = 0.15; t <= bandLen + 1.15 && !clash; t += 0.5) {
          const bx = o.x + dirx * t;
          const bz = o.z + dirz * t;
          for (let u = -halfW; u <= halfW + 0.01; u += latStep) {
            const x = bx + nx * (shift + u);
            const z = bz + nz * (shift + u);
            for (const s of info.solids) {
              if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
              if (pointInPoly(x, z, s.p)) {
                clash = true;
                break;
              }
            }
            if (clash) break;
          }
        }
        if (!clash) break;
        o.x += dirx * 0.5;
        o.z += dirz * 0.5;
        o.edge = (o.edge ?? 0) + 0.5;
      }
    }

    // 停止线只画在**本幅**（含 s=0 的那一段）上，不能横跨中央分隔带。
    let stopA = -o.width / 2;
    let stopB = o.width / 2;
    for (const sp of bestSpans) {
      if (sp.a <= 0.5 && sp.b >= -0.5) {
        stopA = Math.max(sp.a, -o.width / 2);
        stopB = Math.min(sp.b, o.width / 2);
        break;
      }
    }

    return {
      ox: o.x,
      oz: o.z,
      dirx,
      dirz,
      nx,
      nz,
      bandLen,
      halfW,
      shift,
      spans: bestSpans,
      stopA,
      stopB,
    };
  }

  /** 把 `crosswalkBand` 给出的一组几何写成白条 + 停止线。 */
  /**
   * 进口导向箭头（GB 5768.3 6.2）。
   *
   * 真实路口在停止线前 3~8m 有一排箭头，每个进口车道一个，箭头类型由该车道允许的
   * 转向决定：内侧车道左转（或掉头）、中间直行、外侧右转。以前整个路口只有斑马线和
   * 停止线，没有导向箭头，看上去像一块空地 —— 这里按「进口实际车道数 + 各臂相对方位」
   * 程序化推导，不针对任何一条道路写死。
   */
  /** 从已恢复的 slip token id 反推哪些路口已有右转专用道（缓存热启动用）。 */
  private rebuildSlipInfoIds() {
    if (this.slipInfoIds.size) return;
    for (const t of this.tokens) {
      if (!t.id.startsWith('slip-')) continue;
      const m = /^slip-(-?\d+)-/.exec(t.id);
      if (m) this.slipInfoIds.add(Number(m[1]));
    }
  }

  /** 取进口外侧的一段 token 中心线（从 o.x/o.z 往群外走），用于口袋几何。 */
  private armCenterline(o: { x: number; z: number; bearing: number; t?: Tokens }, length: number): number[][] {
    const t = o.t;
    const ux = Math.sin(o.bearing);
    const uz = -Math.cos(o.bearing);
    if (!t || t.p.length < 2) return [[o.x, o.z]];
    let bi = 0;
    let bd = Infinity;
    for (let i = 0; i < t.p.length; i++) {
      const d = Math.hypot(t.p[i][0] - o.x, t.p[i][1] - o.z);
      if (d < bd) { bd = d; bi = i; }
    }
    // 判断 token 的哪一头朝群外：从 o 往两端看，和 bearing 同向的那一头。
    const forward = bi < t.p.length - 1 &&
      ((t.p[bi + 1][0] - o.x) * ux + (t.p[bi + 1][1] - o.z) * uz) >= 0;
    const seq: number[][] = [];
    if (forward) {
      for (let i = bi; i < t.p.length; i++) seq.push(t.p[i]);
    } else {
      for (let i = bi; i >= 0; i--) seq.push(t.p[i]);
    }
    const out: number[][] = [[o.x, o.z]];
    let total = 0;
    let prev = out[0];
    for (const q of seq) {
      const seg = Math.hypot(q[0] - prev[0], q[1] - prev[1]);
      if (seg < 1e-6) continue;
      total += seg;
      if (total <= length + 0.01) out.push(q);
      else {
        const k = (length - (total - seg)) / seg;
        out.push([prev[0] + (q[0] - prev[0]) * k, prev[1] + (q[1] - prev[1]) * k]);
        break;
      }
      prev = q;
      if (total >= length) break;
    }
    return out.length >= 2 ? out : [[o.x, o.z]];
  }

  /**
   * 口袋外缘是否压到别的车行道。不能用 `sample()` 判：它故意把每条 token
   * 的认路半径放宽了 1.8m，正好等于口袋的半宽，永远会返回“在本路上”。
   * 这里直接查 90m 段网格的真实半宽。
   */
  private nearOtherRoad(px: number, pz: number, exclude: Tokens, extra: number): boolean {
    return this.surface.nearOtherRoad(px, pz, exclude, extra);
  }

  /** 口袋断面净空检查：内缘不吃对向/相邻车行道，外缘不压建筑、水面。 */
  private pocketClear(
    o: { x: number; z: number; width: number; bearing: number; t?: Tokens },
    u: ApproachUse,
    info: { y?: number },
    side: number,
    width: number,
    length: number,
    taper: number
  ): boolean {
    for (const s of [10, 22, 30]) {
      const f = 1 - smoothstep(0, 1, (s - (length - taper)) / taper);
      // 口袋中心线始终贴着本幅路缘：宽度收窄时只把外侧收回来，
      // 不能把整个偏移乘 f 一路滑到道路中心（那样最后 10m 全压在原车道上）。
      const inner = u.halfW + 0.2;
      const outer = Math.max(inner, u.halfW + width * f - 0.2);
      for (const edge of [inner, outer]) {
        const px = o.x + u.ux * s + u.nx * side * edge;
        const pz = o.z + u.uz * s + u.nz * side * edge;
        if (this.nearOtherRoad(px, pz, o.t!, 0.35)) return false;
        if (this.nearContext(this.buildingGrid!, px, pz, 4)) return false;
        if (this.surface.sample(px, pz, info.y).water) return false;
      }
    }
    return true;
  }

  /**
   * 3→4 进口口袋：只在真实需要转向、且这一侧没有别的车行道/建筑时生成。
   * 生成的是可行驶 token（不是一层贴图），宽 3.0~3.6m、长 34m、前 10m 渐变回归主路。
   */
  private buildApproachPockets() {
    this.rebuildSlipInfoIds();
    this.pocketPlans.clear();
    this.pocketTokens = [];
    this.ensureContextGrids();
    let made = 0;
    for (const info of this.junctionInfo.values()) {
      if (info.kind === 'roundabout' || info.kind === 'grade') continue;
      if (info.suppress || info.median || info.outside.length < 3) continue;
      if (info.id != null && this.clusterIdOf.has(info.id) && !info.synthetic) continue;
      let perJunction = 0;
      for (const o of info.outside) {
        if (perJunction >= 2) break;
        if (!o.t || o.t.b || o.t.u || o.t.uturn) continue;
        const u = this.computeApproachUse(info, o);
        if (!u || u.nl < 3) continue;
        const key = this.armKey(o);
        if (this.pocketPlans.has(key)) continue;
        const width = clamp(u.laneW, 3.0, 3.6);
        const length = 34;
        const taper = 10;
        const halfW = u.halfW;
        // 同一条进口可能有左/右两个可加宽方向：先试转向侧，被对向幅/建筑
        // 挡住就换另一侧；两侧都不行就不做，绝不硬铺到草地或对向车道上。
        const cands: { use: 'l' | 'r' | 'u'; side: number }[] = [];
        if (u.oneway && u.left) cands.push({ use: u.hasUturn ? 'u' : 'l', side: -1 });
        if (u.right) cands.push({ use: 'r', side: u.oneway ? 1 : -1 });
        let use: 'l' | 'r' | 'u' | null = null;
        let side = 0;
        for (const c of cands) {
          if (c.use === 'r' && this.slipInfoIds.has(info.id ?? 0)) continue;
          if (!this.pocketClear(o, u, info, c.side, width, length, taper)) continue;
          use = c.use;
          side = c.side;
          break;
        }
        if (!use) continue;
        const base = this.armCenterline(o, length);
        if (base.length < 2) continue;
        // 短连接 token 可能只有两个端点。口袋宽度是「先等宽、后 10m 收窄」，
        // 只靠两个端点会把 34m 做成一个全程渐变的三角尖，必须每 4m 加密。
        const dense: number[][] = [base[0]];
        for (let i = 1; i < base.length; i++) {
          const ax = base[i - 1][0];
          const az = base[i - 1][1];
          const bx = base[i][0];
          const bz = base[i][1];
          const seg = Math.hypot(bx - ax, bz - az);
          const n = Math.max(1, Math.ceil(seg / 4));
          for (let k = 1; k <= n; k++) {
            dense.push([ax + (bx - ax) * (k / n), az + (bz - az) * (k / n)]);
          }
        }
        const pts: number[][] = [];
        const elev: number[] = [];
        const widths: number[] = [];
        let acc = 0;
        for (let i = 0; i < dense.length; i++) {
          if (i > 0) acc += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
          const f = 1 - smoothstep(0, 1, (acc - (length - taper)) / taper);
          const px = dense[i][0] + u.nx * side * (halfW + (width / 2) * f);
          const pz = dense[i][1] + u.nz * side * (halfW + (width / 2) * f);
          // 口袋是贴着本进口加宽的，纵断面必须跟本 token 走，不能采到旁边
          // 草地/对向幅的高程，否则出口处会翘起或埋进地面。
          const own = this.nearestOnToken(o.t!, dense[i][0], dense[i][1]);
          pts.push([px, pz]);
          elev.push(own.y);
          widths.push(Math.max(0.45, width * f));
        }
        const tok: Tokens = {
          id: `pocket-${info.id ?? 0}-${made}`,
          n: '',
          p: pts,
          elev,
          w: width,
          b: 0,
          u: 0,
          o: 1,
          l: 1,
          c: 'service',
          d: length,
          laneW: width,
          maxHalf: width / 2,
          pw: widths,
        };
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const [px, pz] of pts) {
          minX = Math.min(minX, px);
          maxX = Math.max(maxX, px);
          minZ = Math.min(minZ, pz);
          maxZ = Math.max(maxZ, pz);
        }
        tok.bb = [minX, minZ, maxX, maxZ];
        this.tokens.push(tok);
        this.pocketTokens.push(tok);
        this.pocketPlans.set(key, { side, width, length, taper, use });
        made++;
        perJunction++;
      }
    }
    if (made) console.info(`[roads] 进口转向口袋 ${made} 条（3→4 车道渐变）`);
  }

  /** 进口 arm 的稳定 key（分组/缓存恢复后仍能找回同一个口袋）。 */
  private armKey(o: { t?: Tokens; bearing: number }): string {
    return `${o.t?.id ?? 'through'}:${o.bearing.toFixed(3)}`;
  }

  /**
   * 一个进口的基础车道计划：只回答“有几条车道、每条允许什么方向”，
   * 不生成任何几何。口袋是否存在由 `pocketPlans` 决定，避免箭头和实际铺装脱节。
   */
  private computeApproachUse(
    info: {
      x: number;
      z: number;
      radius: number;
      outside: { x: number; z: number; width: number; bearing: number; t?: Tokens; edge?: number }[];
    },
    o: { x: number; z: number; width: number; bearing: number; t?: Tokens; edge?: number }
  ): ApproachUse | null {
    const t = o.t;
    if (!t || t.b || t.u || t.uturn) return null;
    if (!/^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway|primary_link|secondary_link|tertiary_link)$/.test(t.c)) return null;
    const laneW = t.laneW > 0.5 ? t.laneW : o.width / Math.max(1, t.l);
    if (laneW < 2.3) return null;
    const oneway = t.o === 1;
    // 单向整幅都是本方向；双向只取右半幅。这里 `laneSpan` 是本方向
    // 实际可排车道的总宽，而 `halfW` 始终是几何半宽（到中心线的距离），
    // 两者不能混：口袋要贴在路缘上，用 laneSpan 当半宽会飘到路外 5.5m。
    const laneSpan = oneway ? o.width : o.width / 2;
    const nl = Math.round(clamp(laneSpan / laneW, 1, 6));
    if (nl * laneW < 3.0) return null;
    const halfW = o.width / 2;
    const laneWidth = laneSpan / nl;
    const ux = Math.sin(o.bearing);
    const uz = -Math.cos(o.bearing);
    const nx = -uz;
    const nz = ux;
    const tx = -ux;
    const tz = -uz;
    let through = false;
    let left = false;
    let right = false;
    for (const b of info.outside) {
      if (b === o) continue;
      const wx = Math.sin(b.bearing);
      const wz = -Math.cos(b.bearing);
      const dot = tx * wx + tz * wz;
      const cross = tx * wz - tz * wx;
      if (dot < -0.55) through = true;
      else if (Math.abs(dot) < 0.62) {
        if (cross < 0) left = true;
        else right = true;
      }
    }
    if (!through && !left && !right) return null;
    const hasUturn =
      left &&
      this.uturns.some((u) => {
        const a = u.p[0];
        const b = u.p[u.p.length - 1];
        // 掉头弧必须在这一条进口本身附近，不能用群中心判：大路口群半径
        // 60m，群中心会把“另一条腿的掉头弧”算到这一条腿上。
        return Math.min(Math.hypot(a[0] - o.x, a[1] - o.z), Math.hypot(b[0] - o.x, b[1] - o.z)) < 55;
      });
    const plan: ('s' | 'l' | 'r' | 'u')[] = [];
    if (nl === 1) plan.push(through ? 's' : left ? 'l' : 'r');
    else if (nl === 2) {
      // 两车道进口不要把左转和右转各占一条、直行反而没箭头。
      // 有直行时保留一条直行，另一条给左转（优先）或右转。
      if (left && through) plan.push('l', 's');
      else if (through && right) plan.push('s', 'r');
      else plan.push(left ? 'l' : through ? 's' : 'r', right ? 'r' : through ? 's' : 'l');
    } else {
      plan.push(hasUturn ? 'u' : left ? 'l' : through ? 's' : 'r');
      for (let i = 1; i < nl - 1; i++) plan.push(through ? 's' : left ? 'l' : 'r');
      plan.push(right ? 'r' : through ? 's' : left ? 'l' : 'r');
    }
    return {
      uses: plan,
      nl,
      oneway,
      halfW,
      laneW: laneWidth,
      ux,
      uz,
      nx,
      nz,
      tx,
      tz,
      left,
      right,
      through,
      hasUturn,
    };
  }

  private addApproachArrows(
    info: {
      x: number;
      z: number;
      radius: number;
      outside: { x: number; z: number; width: number; bearing: number; t?: Tokens; edge?: number }[];
    },
    o: { x: number; z: number; width: number; bearing: number; t?: Tokens; edge?: number },
    markB: MeshBuilder,
    surfY: (px: number, pz: number) => number
  ) {
    if (!MARKINGS_ENABLED) return;
    const u = this.computeApproachUse(info, o);
    if (!u) return;
    const band = Math.min(5.2, Math.max(3.0, o.width * 0.72));
    const dA = band + 4.4;
    const px0 = o.x + u.ux * dA;
    const pz0 = o.z + u.uz * dA;
    const lw = u.laneW;
    const pocket = this.pocketPlans.get(this.armKey(o));
    // 掉头口袋已经是一条独立掉头车道，基础车道的第一条不能再画一个掉头，
    // 否则同一条进口会出现两个掉头箭头。改成左转/直行，掉头只留给口袋。
    const plan = u.uses.slice();
    if (pocket?.use === 'u' && plan[0] === 'u') plan[0] = u.left ? 'l' : 's';
    for (let i = 0; i < u.nl; i++) {
      // 单向：车道从左到右排；双向：只排右半幅，内侧靠中心线。
      const lat = u.oneway ? (i - (u.nl - 1) / 2) * lw : -(i + 0.5) * lw;
      arrowGlyph(markB, px0 + u.nx * lat, pz0 + u.nz * lat, u.tx, u.tz, plan[i], surfY);
    }
    if (pocket) {
      const lat = pocket.side * (u.halfW + pocket.width / 2);
      arrowGlyph(markB, px0 + u.nx * lat, pz0 + u.nz * lat, u.tx, u.tz, pocket.use, surfY);
    }
  }

  private addClusterCrosswalks(
    info: { id?: number; x: number; z: number; radius: number; y?: number; noCrosswalk?: boolean; outside: { x: number; z: number; width: number; bearing: number; t?: Tokens; bx?: number; bz?: number; edge?: number }[] },
    markB: MeshBuilder
  ) {
    if (info.noCrosswalk) return;
    // 环岛环道/环缘上的合成簇不画横道；进口斑马线由环外节点负责。
    if (this.nearRoundabout(info.x, info.z, 8)) return;
    const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
    const used = new Set<string>();
    const placed: { x: number; z: number; b: number }[] = [];
    const surfY = (px: number, pz: number) => Math.max(this.surface.sample(px, pz, info.y).y, jy + 0.06);
    for (const o of info.outside) {
      const t = o.t;
      // 匝道/连接线不是真正的路口进口，不铺斑马线也不画导向箭头。
      if (t && /_link$/.test(t.c)) continue;
      // through 臂（OSM 在节点处把 way 断开、端点没有 token）以前被整条跳过，
      // 4 岔路口只出 2 组斑马线就是这么来的。没有 token 就按 o.width 画，
      // 后面的 `midHit` 会验一次是不是真在路面上，铺到草地上一样跳过。
      const key = t ? t.id : `b${o.bearing.toFixed(3)}`;
      if (used.has(key)) continue;
      used.add(key);
      // 群外圈进口已经统一落在 R 圈上，方向也是沿 token 的真实走向；
      // 这里直接用进口宽度铺一条整幅横道，不再做断面扫描。
      // 扫描法在“两条分幅车行道 + 中央分隔带”的断面上会只认到一幅，
      // 另一幅被判成隔壁腿而整组丢掉 —— 6 条腿最后只剩 4 组就是这么来的。
      const dirx = Math.sin(o.bearing);
      const dirz = -Math.cos(o.bearing);
      const nx = -dirz;
      const nz = dirx;
      const bandLen = Math.min(5.2, Math.max(3.0, o.width * 0.72));
      const halfW = o.width / 2;
      const g = {
        ox: o.x,
        oz: o.z,
        dirx,
        dirz,
        nx,
        nz,
        bandLen,
        halfW,
        shift: 0,
        spans: [{ a: -halfW, b: halfW }],
        stopA: -halfW,
        stopB: halfW,
      };
      // 外圈 arm 偶尔会落到两条分幅之间的草地/分隔带上（token 在 20m 外拐弯），
      // 铺之前用 sample 验一次中心，避免草地上出现一排白条。
      const midHit = this.surface.sample(g.ox + g.dirx * (g.bandLen / 2), g.oz + g.dirz * (g.bandLen / 2), info.y);
      if (!midHit.onRoad || !midHit.token || midHit.dist > midHit.width / 2 + 1.5) continue;
      placed.push({ x: g.ox, z: g.oz, b: o.bearing });
      const cw = t ? Math.min(o.width, t.w) : o.width;
      emitCrosswalk(markB, g, cw, surfY, t && t.o === 0 ? [-cw / 2, 0] : undefined);
      this.addApproachArrows({ x: info.x, z: info.z, radius: info.radius, outside: info.outside }, o, markB, surfY);
    }
  }

  private addJunctionCorners(
    info: { x: number; z: number; y?: number; outside: { x: number; z: number; width: number; bearing: number }[]; synthetic?: boolean },
    walkB: MeshBuilder
  ) {
    if (info.outside.length < 3) return;
    const jy = info.y ?? this.geo.heightAt(info.x, info.z) + 0.52;
    const os = info.outside.slice().sort((a, b) => a.bearing - b.bearing);
    // 转角人行道只有一份几何（`cornerBezierSolids`）：这里负责画，`buildJunctionInfo`
    // 拿同一份坐标做斑马线避让。以前是"这里画一套、避让按另一套算"，
    // 斑马线压到人行道砖上就是这么来的。
    for (const poly of cornerBezierSolids(info.x, info.z, os, info.synthetic)) {
      addPolygon(walkB, poly, jy + 0.12, { lanes: 1, oneway: 1, kind: 1, bridge: 0, width: 1.8 });
    }
  }

  /** 沿折线等距采样，并在路口范围内断开，返回可铺人行道的连续段 */
  /** 采样点被哪条别的机动车道盖住（没有则 null）。 */
  private coveringCarriageway(x: number, z: number, own: Tokens): Tokens | null {
    return this.surface.coveringCarriageway(x, z, own);
  }

  /** 人行道/路肩/护栏采样点是否压到别的机动车道 */
  private onOtherCarriageway(x: number, z: number, own: Tokens) {
    return this.coveringCarriageway(x, z, own) !== null;
  }

  /** 供 Props（护栏/灯杆）复用的遮挡判定。 */
  isOnOtherCarriageway(x: number, z: number, own: Tokens) {
    return this.onOtherCarriageway(x, z, own);
  }

  /**
   * 两条车道带在边界处重叠时，只能有一条画边线：
   * 否则两边都判“被覆盖” → 都不画，接缝处只剩一条黑缝；
   * 或者两边都画 → 两条白线并排。
   * 归属按“更宽优先，同宽按 id”，保证结果与遍历顺序无关。
   */
  private ownsBoundary(own: Tokens, other: Tokens): boolean {
    if (own.w > other.w + 0.5) return true;
    if (other.w > own.w + 0.5) return false;
    return own.id <= other.id;
  }

  /**
   * 每个站点的标线许可位：1=左边线，2=右边线，4=车道线/中心线。
   * 不再只按“是否在路口”一刀切，而是看该侧/中心是否被别的车行道盖住。
   * 这是“两条路直接贴上去、重叠白线很乱”的根因修复点。
   */
  private markMaskAt(pts: number[][], i: number, own: Tokens, wHere: number): number {
    const n = pts.length;
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let nx = -(b[1] - a[1]);
    let nz = b[0] - a[0];
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const [x, z] = pts[i];
    const half = wHere / 2;
    let mask = 0;
    // u=0 是左侧（addRibbon 的右法线取负方向），与 shader 的 uv.x=0.028 对应。
    const left = this.coveringCarriageway(x + nx * (half + 0.6), z + nz * (half + 0.6), own);
    if (!left || this.ownsBoundary(own, left)) mask |= 1;
    const right = this.coveringCarriageway(x - nx * (half + 0.6), z - nz * (half + 0.6), own);
    if (!right || this.ownsBoundary(own, right)) mask |= 2;
    const center = this.coveringCarriageway(x, z, own);
    if (!center || this.ownsBoundary(own, center)) mask |= 4;
    return mask;
  }

  /**
   * 把一条偏移带裁成“不压到别的车行道”的连续段。
   * 路肩/护栏以前整条铺，跨到并行辅路或对向幅上就是一道插进去的灰条/栏杆。
   */
  private clipOffsetByOther(pts: number[][], elev: number[], own: Tokens, offset: number) {
    const n = pts.length;
    const runs: { p: number[][]; e: number[] }[] = [];
    let cp: number[][] = [];
    let ce: number[] = [];
    const flush = () => {
      if (cp.length >= 2) runs.push({ p: cp, e: ce });
      cp = [];
      ce = [];
    };
    const at = (i: number) => {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[Math.min(n - 1, i + 1)];
      let nx = -(p1[1] - p0[1]);
      let nz = p1[0] - p0[0];
      const nl = Math.hypot(nx, nz) || 1;
      nx /= nl;
      nz /= nl;
      return [pts[i][0] + nx * offset, pts[i][1] + nz * offset];
    };
    for (let i = 0; i < n; i++) {
      const q = at(i);
      if (this.onOtherCarriageway(q[0], q[1], own)) flush();
      else {
        cp.push(q);
        ce.push(elev[i] ?? 0);
      }
      if (i < n - 1) {
        const qn = at(i + 1);
        if (this.onOtherCarriageway((q[0] + qn[0]) / 2, (q[1] + qn[1]) / 2, own)) flush();
      }
    }
    flush();
    return runs;
  }


  /**
   * 点是否落在某块路口整板内。整板是各进口嘴边点 + 转角弧围成的共享边界，
   * 用它裁 approach ribbon，路面与板面就在同一条线上收口，不再靠“整板盖住”。
   */
  private padAtPoint(x: number, z: number): { p: number[][]; y: number; w: number } | null {
    const cell = 60;
    const arr = this.padCells.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
    if (!arr) return null;
    for (const idx of arr) {
      const pl = this.junctionPlates[idx];
      if (pl.clip === false) continue;
      if (pointInPoly(x, z, pl.p)) return pl;
    }
    return null;
  }

  /** 把一条 approach 折线裁到 pad 边界之外；返回若干“板外”连续段。 */
  private clipAtPads(pts: number[][], elev: number[]) {
    // 拓扑绘制：ribbon 不裁，直接伸进路口中心与节点面重叠。
    // 裁到面边是「分离式」画法的做法，需要面精确铺满被裁掉的那截；
    // 只要面的边界和裁剪判据有一点不一致，就会露缝。重叠反而永远不断。
    if (!CLIP_TO_FACE) return [{ p: pts, e: elev }] as { p: number[][]; e: number[] }[];
    const n = pts.length;
    if (n < 2) return [] as { p: number[][]; e: number[] }[];
    const runs: { p: number[][]; e: number[] }[] = [];
    let curP: number[][] = [];
    let curE: number[] = [];
    const flush = () => {
      if (curP.length >= 2) runs.push({ p: curP, e: curE });
      curP = [];
      curE = [];
    };
    const inside = (x: number, z: number) => this.padAtPoint(x, z) !== null;
    let prevInside = inside(pts[0][0], pts[0][1]);
    if (!prevInside) {
      curP.push([pts[0][0], pts[0][1]]);
      curE.push(elev[0]);
    }
    for (let i = 1; i < n; i++) {
      const [x, z] = pts[i];
      const nowInside = inside(x, z);
      if (nowInside !== prevInside) {
        // 在两个采样点之间二分出与板边的交点，避免 2~5m 的缺口/重叠
        let lo = 0, hi = 1;
        const [px, pz] = pts[i - 1];
        for (let k = 0; k < 14; k++) {
          const mid = (lo + hi) / 2;
          const im = inside(px + (x - px) * mid, pz + (z - pz) * mid);
          if (im === prevInside) lo = mid;
          else hi = mid;
        }
        const t = (lo + hi) / 2;
        const bx = px + (x - px) * t;
        const bz = pz + (z - pz) * t;
        const be = elev[i - 1] + (elev[i] - elev[i - 1]) * t;
        if (prevInside) {
          // 从板内出来：上一段结束，从交点开始新的一段
          flush();
          curP.push([bx, bz]);
          curE.push(be);
        } else {
          // 进入板内：把交点收进当前段，然后断开
          curP.push([bx, bz]);
          curE.push(be);
          flush();
        }
      }
      if (!nowInside) {
        curP.push([x, z]);
        curE.push(elev[i]);
      }
      prevInside = nowInside;
    }
    flush();
    return runs;
  }

  private clipPathByJunctions(pts: number[][], elev: number[], own: Tokens) {
    const n = pts.length;
    if (n < 2) return [] as { p: number[][]; e: number[] }[];
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[n - 1];
    if (total < 4) return [];
    const at = (d: number) => {
      let i = 0;
      while (i < n - 2 && cum[i + 1] < d) i++;
      const seg = Math.max(0.001, cum[i + 1] - cum[i]);
      const t = clamp((d - cum[i]) / seg, 0, 1);
      return {
        x: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
        z: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
        e: elev[i] + (elev[i + 1] - elev[i]) * t,
      };
    };
    const runs: { p: number[][]; e: number[] }[] = [];
    let curP: number[][] = [];
    let curE: number[] = [];
    const flush = () => {
      if (curP.length >= 2) {
        let len = 0;
        for (let i = 1; i < curP.length; i++) len += Math.hypot(curP[i][0] - curP[i - 1][0], curP[i][1] - curP[i - 1][1]);
        if (len >= 4) runs.push({ p: curP, e: curE });
      }
      curP = [];
      curE = [];
    };
    const step = 2;
    const nearRing = (x: number, z: number) => this.roundabouts.some((rb) => Math.hypot(x - rb.x, z - rb.z) < rb.r + rb.w / 2 + 30);
    for (let d = 0; d <= total; d += step) {
      const q = at(Math.min(total, d));
      if (this.junctions.near(q.x, q.z, 14.0) || nearRing(q.x, q.z) || this.onOtherCarriageway(q.x, q.z, own)) flush();
      else {
        curP.push([q.x, q.z]);
        curE.push(q.e);
      }
    }
    const last = at(total);
    if (this.junctions.near(last.x, last.z, 14.0) || nearRing(last.x, last.z) || this.onOtherCarriageway(last.x, last.z, own)) flush();
    else {
      curP.push([last.x, last.z]);
      curE.push(last.e);
    }
    flush();
    return runs;
  }

  /**
   * 环岛进口在最后 30m 内把 14.6m 的分幅路收成环道宽度（约 9.2m）。
   * 之前进口一直保持全宽撞上环道，圆环外会切出一排尖黑三角，白线也横着插进环道。
   * 真实环岛的进口是逐渐收窄的喇叭口，这里按沿线里程做 smoothstep 收窄。
   */
  private ringApproachWidths(t: Tokens, pts: number[][]) {
    // 真实环岛的进口在让行线前会向外张开（喇叭口），这里把最后 26m 放宽 4m，
    // 环道铺面只覆盖到圆周，所以张开的部分全在环外，不会盖住环道标线。
    const n = pts.length;
    if (n < 2) return undefined as number[] | undefined;
    let total = 0;
    const cum = [0];
    for (let i = 1; i < n; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cum.push(total);
    }
    let out: number[] | undefined;
    for (const rb of this.roundabouts) {
      const ro = rb.r + rb.w / 2;
      const d0 = Math.hypot(pts[0][0] - rb.x, pts[0][1] - rb.z);
      const d1 = Math.hypot(pts[n - 1][0] - rb.x, pts[n - 1][1] - rb.z);
      const nearStart = d0 <= d1;
      const dn = Math.min(d0, d1);
      const df = Math.max(d0, d1);
      if (dn > ro + 26 || df < ro + 8) continue;
      const target = Math.min(t.w, rb.w);
      // 只有“本身就和环道差不多宽”的进口才在嘴部微微外张 1.4m，做出一个浅浅的喇叭口；
      // 并排的两个半幅（7.3m）各自外张会在嘴部叠成一块 20m 宽、没有标线的黑板，必须不张。
      const widen = 0;
      // 收窄只在环外这段路里做：长进口 40m 内收到环道宽，短 link 有几步就收几步。
      const span = Math.max(8, Math.min(40, df - dn));
      const w = pts.map((_, i) => {
        const s = nearStart ? cum[i] : total - cum[i];
        // 只收窄、不外张。之前最后 16m 再加 2.5m 的做法，会让并排的两条对向半幅在嘴部
        // 各涨到 20m、叠成一整块没有标线的黑板（用户反复说的“黑色楔形”）。
        const k = clamp(1 - (s - (dn - ro)) / span, 0, 1);
        const sm = k * k * (3 - 2 * k);
        const base = t.w + (target - t.w) * sm;
        const f = clamp(1 - (s - (dn - ro)) / 12, 0, 1);
        const fm = f * f * (3 - 2 * f);
        return base + widen * fm;
      });
      // 环边的短碎段（<60m、单向）在 OSM 里常照主干全宽 14.6m 画，实际只是一条
      // 单车道引道；两段首尾相接、夹角十几度时，两条 14.6m 宽的带子会叠出一个
      // 锯齿状轮廓（id4 东侧 3~4 点钟那块）。压到半幅宽，才像“一条引道”。
      if (t.d < 60 && t.o === 1) {
        const cap = Math.max(6.2, rb.w * 0.56);
        for (let i = 0; i < n; i++) w[i] = Math.min(w[i], cap);
      }
      // 外侧端头接的那条路如果更窄（OSM 的 link 常照主干全宽 14.6m 画，接上的是
      // 7.3m 的半幅路），就在外侧把宽度收到那条路的宽度：否则环边会多出一块比它
      // 接的路还宽、又没有车道线的黑色平板（id4 东侧 3~4 点钟那块就是 3327）。
      const outer = nearStart ? pts[n - 1] : pts[0];
      let nw = 0;
      for (const o of this.tokens) {
        if (o === t || o.ra || o.b || o.u || o.uturn) continue;
        const m = o.p.length;
        if (Math.hypot(o.p[0][0] - outer[0], o.p[0][1] - outer[1]) < 3 ||
          Math.hypot(o.p[m - 1][0] - outer[0], o.p[m - 1][1] - outer[1]) < 3) nw = Math.max(nw, o.w);
      }
      if (nw > 1 && nw < t.w - 0.4) {
        const taper = Math.min(20, Math.max(6, total * 0.5));
        for (let i = 0; i < n; i++) {
          const s = nearStart ? total - cum[i] : cum[i];
          const k = clamp(s / taper, 0, 1);
          const sm = k * k * (3 - 2 * k);
          w[i] += (nw - w[i]) * sm;
        }
      }
      out = out ? out.map((v, i) => Math.min(v, w[i])) : w;
    }
    return out;
  }

  /**
   * 把进口端头沿自身走向伸进环道铺面以下（半径 ro-2），两头都看。
   * OSM 里两个方向的 way 各自画一段、首尾错开十几米是常态，只补“最近的那一头”
   * 会留下一条 5~15m 的草地缝；两头都按走向往里送，缝就被后一段路盖掉了。
   * 判定用“这一头的走向是否基本指向环心”，与环道相切经过的路不会被拉进来。
   */
  private attachToRing(pts: number[][], elev: number[], armW: number) {
    let p = pts, e = elev;
    for (const rb of this.roundabouts) {
      const ro = rb.r + rb.w / 2;
      const ri = Math.max(0.8, rb.r - rb.w / 2);
      const rt = ro - 1.0;
      for (let side = 0; side < 2; side++) {
        const n = p.length;
        if (n < 2) break;
        const atStart = side === 0;
        const end = atStart ? p[0] : p[n - 1];
        const prev = atStart ? p[1] : p[n - 2];
        const de = Math.hypot(end[0] - rb.x, end[1] - rb.z);
        if (de <= rt + 0.05 || de > ro + 40) continue;
        let ox = end[0] - prev[0], oz = end[1] - prev[1];
        const ol = Math.hypot(ox, oz);
        if (ol < 0.2) continue;
        ox /= ol; oz /= ol;
        const cx = rb.x - end[0], cz = rb.z - end[1];
        const cl = Math.hypot(cx, cz) || 1;
        // 端头走向必须基本指向环心：dot = 走向 · (环心−端头)。斜着汇入可以（>0.25≈75°），
        // 与环道相切掠过的（dot≈0）不能拉，否则会横着犁进环道。
        const dot = ox * (cx / cl) + oz * (cz / cl);
        if (dot < 0.25) continue;
        const fx = ox, fz = oz;
        // 端头是**平口**：只把中心线送到 rt，斜交进口的另一个角还在环外，
        // 环缘与平口之间就留一条月牙形草缝（用户反复说的“草地缝”）。
        // 这里对端帽两个角分别求与半径 rt 圆的近侧交点，取更远的那个作为延长量，
        // 保证整个端帽都埋进环道铺面以下；多出来的部分被环道盖住，看不到。
        const half = Math.min(armW, rb.w) / 2;
        const nx = -oz, nz = ox;
        let tMax = -1;
        for (const s of [-1, 1]) {
          const ax = end[0] + nx * half * s, az = end[1] + nz * half * s;
          const dx = ax - rb.x, dz = az - rb.z;
          const b = dx * fx + dz * fz;
          const cc = dx * dx + dz * dz - rt * rt;
          const disc = b * b - cc;
          if (disc <= 0) { tMax = -1; break; }
          const t = -b - Math.sqrt(disc);
          if (!(t > -30) || t > 30) { tMax = -1; break; }
          tMax = Math.max(tMax, t);
        }
        if (tMax < 0.2) continue;
        // 中心线不许越过中心岛：端帽最多压到环道内侧边缘。
        const allow = Math.max(0.5, de - ri - 0.5);
        const tExt = Math.min(tMax, allow);
        const q: [number, number] = [end[0] + fx * tExt, end[1] + fz * tExt];
        // 伸进环道的这段必须落在环道基准面上：如果照抄端头标高（有些 link 的 DEM
        // 比环岛高 0.3~0.6m，blend 又够不到它的端点），这段就会**浮在环道之上**，
        // 俯拍是一块压在环道内缘上的黑色方形补丁（id7 西侧 9 点方向那块）。
        const en = rb.y;
        if (atStart) { p = [q, ...p]; e = [en, ...e]; }
        else { p = [...p, q]; e = [...e, en]; }
      }
    }
    return { p, e };
  }

  /**
   * 把进口折线裁到环道外缘以外。OSM 的 link 常常一直画到环岛圆心，
   * 收窄后的尖端若还留在圆内、且标高高于环道，就会在环道上盖出黑块并吃掉外缘白线。
   */
  private clipAtRoundabout(pts: number[][], elev: number[]) {
    let p = pts, e = elev;
    for (const rb of this.roundabouts) {
      const n = p.length;
      if (n < 2) break;
      const ro = rb.r + rb.w / 2;
      const d0 = Math.hypot(p[0][0] - rb.x, p[0][1] - rb.z);
      const d1 = Math.hypot(p[n - 1][0] - rb.x, p[n - 1][1] - rb.z);
      const nearStart = d0 <= d1;
      const dn = Math.min(d0, d1);
      const df = Math.max(d0, d1);
      if (dn > ro + 45 || df < ro + 8) continue;
      const seq = nearStart ? p : p.slice().reverse();
      const se = nearStart ? e : e.slice().reverse();
      const cut = ro + 0.3;
      // 端点在外面的“往后接一段”不在这里做：这里的射线求交在接近相切时会得到一个
      // 几十米长的反向交点，铺出来就是一根横穿环道的黑刺（实测 1、4、7 点钟方向）。
      // 延长统一交给 attachToRing：只认基本朝环心走的端头，且沿端头自身走向送进去。
      let k0 = -1;
      for (let i = 1; i < seq.length; i++) {
        const dPrev = Math.hypot(seq[i - 1][0] - rb.x, seq[i - 1][1] - rb.z);
        const dCur = Math.hypot(seq[i][0] - rb.x, seq[i][1] - rb.z);
        if (dPrev < cut && dCur >= cut) {
          const tt = (cut - dPrev) / Math.max(0.001, dCur - dPrev);
          const q = [seq[i - 1][0] + (seq[i][0] - seq[i - 1][0]) * tt, seq[i - 1][1] + (seq[i][1] - seq[i - 1][1]) * tt];
          seq.splice(0, i, q);
          se.splice(0, i, se[i - 1] + (se[i] - se[i - 1]) * tt);
          k0 = 0;
          break;
        }
      }
      if (k0 < 0) continue;
      p = nearStart ? seq : seq.slice().reverse();
      e = nearStart ? se : se.slice().reverse();
    }
    // 端点“沿径向补到环缘”的旧做法已删：径向补点和道路自身走向无关，
    // 斜交进口会拐出一个折角、近似相切的路会被拽成一根横刺。
    // 现在统一由 attachToRing 沿端头走向延长。
    // 兜底：任何点落进环道范围内的地面路，都按“环外连续段”切开，只保留最长的一段。
    // OSM 里有大量连接点画在环道中线、甚至横穿环岛的 way，只靠上面的单次裁剪
    // 会漏掉“从外进环再出去”的斜穿路，表现为一条黑带横在环道上。
    for (const rb of this.roundabouts) {
      const ro = rb.r + rb.w / 2;
      if (!p.some(([x, z]) => Math.hypot(x - rb.x, z - rb.z) < ro + 0.8)) continue;
      const runs: { p: number[][]; e: number[]; len: number }[] = [];
      let cp: number[][] = [], ce: number[] = [], cl = 0;
      const flush = () => {
        if (cp.length >= 2) runs.push({ p: cp, e: ce, len: cl });
        cp = []; ce = []; cl = 0;
      };
      for (let i = 0; i < p.length; i++) {
        const d = Math.hypot(p[i][0] - rb.x, p[i][1] - rb.z);
        if (d >= ro + 0.8) {
          if (cp.length) cl += Math.hypot(p[i][0] - cp[cp.length - 1][0], p[i][1] - cp[cp.length - 1][1]);
          cp.push(p[i]); ce.push(e[i]);
        } else flush();
      }
      flush();
      if (!runs.length) { p = []; e = []; continue; }
      runs.sort((a, b) => b.len - a.len);
      p = runs[0].p; e = runs[0].e;
      // 贴着环缘“擦过去”的过境路被切成一段很短的弧，会在环外留下一条月牙形黑刺。
      // 判据：残留段短、两端都紧贴环缘、整体走向与径向近乎垂直（切向）。真正的
      // 短 link 是径向插进来的（dot 大），不能误删，否则进口又接不上了。
      const r0 = p[0], r1 = p[p.length - 1];
      const dA = Math.hypot(r0[0] - rb.x, r0[1] - rb.z);
      const dB = Math.hypot(r1[0] - rb.x, r1[1] - rb.z);
      if (runs[0].len < 26 && dA < ro + 12 && dB < ro + 12) {
        const vx = r1[0] - r0[0], vz = r1[1] - r0[1];
        const vl = Math.hypot(vx, vz) || 1;
        const mx = (r0[0] + r1[0]) / 2 - rb.x, mz = (r0[1] + r1[1]) / 2 - rb.z;
        const ml = Math.hypot(mx, mz) || 1;
        const radial = Math.abs((vx / vl) * (mx / ml) + (vz / vl) * (mz / ml));
        if (radial < 0.55) { p = []; e = []; continue; }
      }
    }
    // 进口末端 20m 内把标高压到环道基准面：OSM link 的 DEM 标高常常比环岛高半米，
    // 不压平就会在交汇处形成一块高出来的黑台，盖住环道外缘白线。
    for (const rb of this.roundabouts) {
      const ro = rb.r + rb.w / 2;
      for (let i = 0; i < p.length; i++) {
        const d = Math.hypot(p[i][0] - rb.x, p[i][1] - rb.z);
        if (d > ro + 20) continue;
        const k = 1 - clamp((d - (ro + 4)) / 16, 0, 1);
        const sm = k * k * (3 - 2 * k);
        e[i] = e[i] * (1 - sm) + rb.y * sm;
      }
    }
    return { p, e };
  }

  /**
   * 构建一块道路可视几何。rect 为空时构建整图（导出/兼容用）。
   * 分块构建让进图时只铺设玩家周围几公里，远处的道路等靠近了再生成。
   */
  buildChunk(rect?: ChunkRect, only?: 'brtu'): THREE.Group | null {
    const brtu = only === 'brtu';
    // v3 外观层接管：一个 chunk 一次 buildScene3 + 三角化。
    // 整图导出（rect 为空）仍走 v1 —— 导出页要的是 bake 的 token 数据，不是渲染。
    if (this.road3 && rect && !brtu) return this.road3.buildChunk(rect);
    const roadB = new MeshBuilder();
    const underB = new MeshBuilder();
    const markB = new MeshBuilder();
    const walkB = new MeshBuilder();
    const islandB = new MeshBuilder();
    const slipB = new MeshBuilder();
    const contains = (x: number, z: number) => !rect || (x >= rect.minX - 30 && x <= rect.maxX + 30 && z >= rect.minZ - 30 && z <= rect.maxZ + 30);
    if (!brtu) emitRoundaboutGeometry(roadB, markB, this.roundabouts, contains, (rb, a, extra) => this.ringMouthAt(rb, a, extra));

    for (const t of this.tokens) {
      if (t.ra) continue;
      if (brtu && !t.b && !t.u) continue;
      if (rect && t.bb) {
        const bb = t.bb;
        if (bb[2] < rect.minX - 30 || bb[0] > rect.maxX + 30 || bb[3] < rect.minZ - 30 || bb[1] > rect.maxZ + 30) continue;
      }
      // OSM 偶有把公园内部 service/footway 画进环岛中心岛；中心岛不是车道，整条剔除。
      // 结果按 token 缓存一次，避免每个分块都重算（全局 3.4 万条 × 百来个点 × 32 座环岛）。
      if (t.drop === undefined) {
        let islandHits = 0;
        let run = 0;
        let maxRun = 0;
        for (const [x, z] of t.p) {
          let inside = false;
          for (const rb of this.roundabouts) {
            if (Math.hypot(x - rb.x, z - rb.z) < rb.r - rb.w / 2 - 0.5) {
              inside = true;
              break;
            }
          }
          if (inside) {
            islandHits++;
            run++;
            if (run > maxRun) maxRun = run;
          } else run = 0;
        }
        // 只按“整条基本都在岛上”判会漏掉绕岛一圈再出去的步道：它在草地上压出
        // 一条横穿中心的细黑线。再加一条：连续 2 个点落进岛内也算。
        t.drop = islandHits > t.p.length * 0.6 || maxRun >= 2;
      }
      if (t.drop) continue;
      // 环缘上的短碎段：OSM 把进出环岛的一小段单行引道单独画成 20~40m 的 way，
      // 整段都落在环道宽度范围内，两边又常常各画一条、首尾搭在一起。它们铺出来
      // 就是环外一块 25~30m 宽、没有车道线、端头悬空的黑色三角（id4 东侧 3~4 点钟）。
      // 环道本身是整圆铺面、进口主线另有 ribbon，这些碎段直接不画。
      if (!t.b && !t.u && !t.uturn && t.d < 45) {
        let inside = 0;
        let nearRb: { r: number; w: number } | null = null;
        for (const [px, pz] of t.p) {
          const rb = this.roundabouts.find((r) => Math.hypot(px - r.x, pz - r.z) < r.r + r.w / 2 + 16);
          if (rb) { inside++; nearRb = rb; }
        }
        // 整段都贴在环缘上的短碎段，宽度一律按单车道引道算：OSM 常照主干全宽 14.6m
        // 画，两条首尾相接时会在环外叠出一块 25~30m、没有车道线的黑色三角。
        if (inside === t.p.length && nearRb) {
          const cap = Math.max(6.2, nearRb.w * 0.56);
          if (t.w > cap) { t.w = cap; t.l = Math.max(1, Math.round(t.l / 2)); }
        }
      }
      const isPath = /footway|pedestrian|path|cycleway|steps|track/.test(t.c);
      // 路口内的短地面接驳段：OSM 常把「两段人行道之间的过街连接」单独画成 2~3 个点的 way，
      // 长度 8~12m、横穿路口。它们自己的纵断面是各自端点插值的，落在路口里就比路面高出
      // 0.5~1.5m，铺出来是一条悬在路口铺面之上的深色窄板 —— 俯拍就是俗称的“黑楔子”。
      // 现实中这一小段对应缘石坡道 + 斑马线，斑马线已经单独画了，这里不再铺面。
      if (isPath && !t.b && !t.u && t.d < 32) {
        const mid = t.p[Math.floor(t.p.length / 2)];
        if (this.junctions.near(mid[0], mid[1], 8)) { this.droppedPathLink++; continue; }
      }
      // 地面步道按沥青路面绘制，避免灰色人行道材质横铺在机动车道上；天桥仍用铺装
      const renderKind = isPath ? (t.b ? 1 : 4) : 0;
      const attrs = {
        lanes: t.l,
        oneway: t.o,
        kind: renderKind,
        bridge: t.b,
        width: t.w,
      };
      // 标线速度档（aMark 位 8）：设计速度 ≥60km/h 的道路虚线用 6m 实 9m 空，其余 2m 实 4m 空。
      // link 等级不在 CLASS_SPEED 表里，剥掉后缀按主等级取；查不到按 40km/h 兜底。
      const fastMark = (CLASS_SPEED[t.c.replace(/_link$/, '')] || 40) >= 60 ? 8 : 0;
      // 路口附近的车道线必须在路口边缘断开；OSM 采样点常常几十米一个，
      // 只在原顶点上标 0/1 会让两个路口外顶点的线整段穿过路口。
      let rp = t.p, re = t.elev;
      if (!t.uturn && t.d > 8 && t.p.some(([x, z]) => this.junctions.near(x, z, 22) ||
        this.roundabouts.some((rb) => Math.hypot(x - rb.x, z - rb.z) < rb.r + rb.w / 2 + 8))) {
        const rs = resamplePath(t.p, t.elev, 5.0);
        rp = rs.p;
        re = rs.e;
      }
      rp = rp.map(([x, z]) => [x, z]);
      const rc = this.clipAtRoundabout(rp, re);
      rp = rc.p;
      re = rc.e;
      if (rp.length < 2) continue;
      // 最后一道保险：OSM 的 link 常常在离环缘几米到十几米处就断（缺段/两条 way 首尾
      // 错开），前面按“交点”裁剪只要端点判定稍有出入就漏。这里对任一端头沿**自身走向**
      // 直接伸进环道边缘以内 2m，端帽整个藏在环道铺面下面，草地缝就没了。
      // 只处理基本朝环心走的那一头；与环道相切掠过的路不拉，否则会横穿环道。
      if (!t.ra && !t.b && !t.u && !t.uturn && !isPath && t.w >= 5) {
        const at = this.attachToRing(rp, re, t.w);
        rp = at.p;
        re = at.e;
      }
      // 进口已按环道宽度收窄，端头与圆周的缝隙只有几十厘米，不再补喇叭口平板。
      // 之前那块补面是独立平板，没有路拱和车辙磨损，俯拍会显示成一块发黑的补丁。
      // 地面道路如果仍然从环道内部穿过（两端都在环外、中间扎进圆内），这是 OSM
      // 把一条过境路硬穿过环岛的脏数据；保留它会在环道上盖出一条黑带。桥/隧保留。
      if (!t.b && !t.u && rp.length > 2) {
        let crossed = false;
        for (const rb of this.roundabouts) {
          const ro = rb.r + rb.w / 2;
          const e0 = Math.hypot(rp[0][0] - rb.x, rp[0][1] - rb.z);
          const e1 = Math.hypot(rp[rp.length - 1][0] - rb.x, rp[rp.length - 1][1] - rb.z);
          if (e0 < ro + 4 || e1 < ro + 4) continue;
          if (rp.some(([x, z]) => Math.hypot(x - rb.x, z - rb.z) < ro - 1)) { crossed = true; break; }
        }
        if (crossed) continue;
      }
      // 掉头弧必须比相邻车行道高一点点：它的半圆整个落在两侧车行道的 ribbon 里，
      // 同高就会被完全盖住（只剩两条 37cm 浮空白边线，像地上画了个白圈）。
      const lift = t.uturn ? ROAD_LIFT + 0.016 : isPath && !t.b ? ROAD_LIFT + 0.005 : ROAD_LIFT;
      // 路肩 / 边缘带：铺在行车道外缘。aLanes=0 → 不画任何标线，由片元按 aKind=5 上深灰。
      // 比路面低 3mm：两条 ribbon 在 w/2 处正好对接，共面会出头发丝缝的 z-fighting。
      // 掉头弧与环岛弧不铺：那里的外缘是圆弧收口，外扩会盖到环道上。
      const shW = t.uturn || t.ra ? 0 : shoulderWidthFor(t.c, t.b, t.u, t.w);
      // P2b：approach ribbon 裁到路口整板的共享边界，板内不再铺第二遍沥青。
      // 桥/隧/环岛/掉头弧从板上方/下方通过，不能裁。
      const roadRuns = !t.b && !t.u && !t.ra && !t.uturn && t.d > 8 && !t.id.startsWith('pocket-')
        ? this.clipAtPads(rp, re)
        : [{ p: rp, e: re }];
      for (const rr of roadRuns) {
        const rp2 = rr.p, re2 = rr.e;
        if (rp2.length < 2) continue;
        const ringWRes = this.ringApproachWidths(t, rp2);
        // 标线许可位（1=左 2=右 4=中心 8=高速度档）：只在“这一侧没有别的车行道”时才画。
        // 两条 ribbon 并排/重叠时由 markMaskAt 的 owner 规则保证只画一次。
        const marks = rp2.map(([x, z], i) =>
          this.junctionMarkAt(x, z, re2[i] + ROAD_LIFT)
            ? 0
            : (this.markMaskAt(rp2, i, t, (ringWRes && ringWRes[i]) || t.w) | fastMark)
        );
        addRibbon(roadB, rp2, re2, attrs.width, lift, attrs, undefined, 1, marks, ringWRes ?? t.uw ?? t.pw);
        if (shW > 0 && !isPath) {
          const shAttrs = { lanes: 0, oneway: 1, kind: 5, bridge: t.b, width: shW };
          // 单向幅只铺外侧（右侧）硬路肩：内侧是中央分隔带，现实里只留 0.5~0.75m 左侧余宽，
          // 两侧都铺会在中央分隔带边上多出 2.5m 无标线沥青（用户报“车道左边多出一部分道路”）。
          // 与上面人行道 `t.o === 1 && t.w >= 11 ? [1] : [-1, 1]` 同一约定：+1 是行进方向右侧。
          for (const side of t.o === 1 ? [1] : [-1, 1]) {
            // 逐段裁：只铺“这一侧 0.6m 内没有别的车行道”的区间。
            // 以前整条铺，跨到并行辅路/对向幅上就是一道插进去的灰条。
            for (const run of this.clipOffsetByOther(rp2, re2, t, side * (t.w / 2 + shW / 2))) {
              if (run.p.length < 2) continue;
              addRibbon(roadB, run.p, run.e, shW, lift - 0.003, shAttrs);
            }
          }
        }
        // 进口与环道之间的“圆润感”由环道外缘在嘴部鼓出（flareAt）负责：
        // 进口端头藏在鼓包下面，露出来的边界是一条连续外凸曲线，不再需要补面/白弧。
        // 掉头弧画两条白色边线。否则整条弧都压在主干路沥青里，俯视/驾驶都看不出
        // 这里有一个掉头开口；边线只比路面高 1.5cm，不产生台阶。
        if (t.uturn) {
          for (const side of [-1, 1]) {
            addOffsetStrip(markB, rp2, re2, side * (t.w / 2 - 0.08), 0.14, 0.090, {
              lanes: 0,
              oneway: 1,
              kind: 0,
              bridge: 0,
              width: 0.12,
            });
          }
        }
        // 路基垫层：盖住相邻车道之间的接缝与地形破面
        if (!isPath && !t.uturn) {
          // 掉头弧的垫层也要跟着收窄，否则恒定 t.w+1 会在半圆中心糊出一个实心圆盘。
          // 有路肩时垫层要一并外扩 2×shW，否则路肩外缘是一块悬空的薄板（低角度看得到边缘）。
          // 单向幅只有右侧有路肩：垫层右移 shW/2、只外扩 shW，左侧仍旧只多 0.5m，
          // 否则中央分隔带一侧会露出 1.75m 深色垫层，看着还是一条“多出来的路”。
          const oneSide = t.o === 1 && shW > 0;
          const underExtra = oneSide ? shW : 2 * shW;
          const widthArr = ringWRes ?? t.uw ?? t.pw;
          const underW = widthArr
            ? widthArr.map((w) => w + 0.9 + underExtra)
            : undefined;
          addRibbon(underB, oneSide ? offsetPath(rp2, shW / 2) : rp2, re2, t.w + 1.0 + underExtra, UNDER_LIFT, {
            lanes: 0,
            oneway: 1,
            kind: 4,
            bridge: t.b,
            width: t.w + 1.0 + underExtra,
          }, undefined, 1, undefined, underW);
        }
      }
      // 人行道：机动车道两侧 2.4m，路口处断开留出转角
      const vehicleRoad = !isPath && !t.b && !t.u && !t.uturn && t.w >= 6 &&
        /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)$/.test(t.c);
      if (vehicleRoad && (!!t.n || t.w >= 9)) {
        // 两端都不接路口的孤立/断头路段不铺人行道，避免路端出现悬空水泥板
        const a0 = t.p[0];
        const a1 = t.p[t.p.length - 1];
        if (!this.junctions.near(a0[0], a0[1], 6) && !this.junctions.near(a1[0], a1[1], 6)) continue;
        const runs = this.clipPathByJunctions(t.p, t.elev, t);
        // 人行道必须在环缘断开：它比进口路面高 15cm，直接铺到环道上是**压在环道铺面之上**
        // 的浅灰条，俯拍就是环缘上一块缺口/灰弧（用户说的“环岛边上一圈灰块”）。
        const walkRuns: { p: number[][]; e: number[]; len: number }[] = [];
        for (const run of runs) {
          let cp: number[][] = [], ce: number[] = [];
          const flush = () => {
            if (cp.length >= 2) walkRuns.push({ p: cp, e: ce, len: 0 });
            cp = []; ce = [];
          };
          for (let i = 0; i < run.p.length; i++) {
            const [x, z] = run.p[i];
            const nearRing = this.roundabouts.some((rb) => Math.hypot(x - rb.x, z - rb.z) < rb.r + rb.w / 2 + 1.2);
            if (nearRing) flush();
            else { cp.push(run.p[i]); ce.push(run.e[i]); }
          }
          flush();
        }
        const sides = t.o === 1 && t.w >= 11 ? [1] : [-1, 1];
        for (const run of walkRuns) {
          // 不再额外收缩：run 已经精确裁到路口边缘，再 slice 会在每个路口留出一块 6~8m 的灰板缺口。
          for (const side of sides) {
            addOffsetStrip(
              walkB,
              run.p,
              run.e,
              side * (t.w / 2 + shW + 0.95),
              1.8,
              // 路缘石高度 CURB_H（15cm）。路面基准是 ROAD_LIFT，人行道铺在路面之上一个路缘石，
              // 写死 0.42 会让它高过路面本身，车压上去像撞墙。
              WALK_LIFT,
              { lanes: 1, oneway: 1, kind: 1, bridge: 0, width: 1.8 }
            );
          }
        }
      }
    }

    // 路口整板：一块连通的铺装面，盖住各条进口 ribbon 在节点处的重叠、刀口与拼缝。
    // 必须在 ribbon 之后铺、且比它们高一截（+0.05），否则盖不住。
    for (const pl of PLATES_ENABLED ? this.junctionPlates : []) {
      if (!contains(pl.x, pl.z)) continue;
      // 双幅路中间的中央分隔带鼻端：补一块到路口中心的沥青，避免楔形草缝。
      for (const q of pl.extra ?? []) {
        addPolygon(roadB, q, pl.y - 0.006, { lanes: 0, oneway: 1, kind: 0, bridge: 0, width: pl.w });
      }
      addPolygon(roadB, pl.p, pl.y, { lanes: 0, oneway: 1, kind: 0, bridge: 0, width: pl.w });
      // 十字路口导向虚线（只在整板上，不跨斑马线/停止线）
      if (!MARKINGS_ENABLED) continue;
      for (const g of pl.guides ?? []) {
        if (g.length < 2) continue;
        addRibbon(markB, g, new Array(g.length).fill(pl.y + 0.012), 0.14, 0.02, {
          lanes: 0, oneway: 1, kind: 0, bridge: 0, width: 0.14,
        });
      }
    }

    // 路口核心区：把所有进口在节点处留下的尖角/空洞补成一块连续沥青。
    // 只补“所有车道条带的交集”，尺寸受最窄进口限制，不会盖到路口外的绿化带。
    // 遍历 junctionInfo 而不是 data.junctions：合成路口群的负 id 节点只存在于
    // junctionInfo 里，走缓存时不会再执行 buildJunctionClusters 往 data.junctions 追加。
    // 用 RoadJunctionIndex 先按 chunk 裁剪，避免每个分块都扫 26k 个路口。
    for (const j of brtu ? [] : this.junctions.candidates(rect)) {
      if (j.id == null) continue;
      if (!contains(j.x, j.z)) continue;
      const info = j;
      // 环岛和分离式立交没有“平交路口核心区”，环道/跨线桥本身就是连续铺面。
      if (info.kind === 'roundabout' || info.kind === 'grade') continue;
      // 环岛边缘的节点也一律不补转角：那里的“进口”是环道本身，
      // 补出来会是一块横跨环道的黑多边形。
      if (this.roundabouts.some((rb) => Math.hypot(j.x - rb.x, j.z - rb.z) < rb.r + rb.w / 2 + 120)) continue;
      // 路口不再额外铺一块“核心区”多边形：真实路口就是几条路带在节点处的并集。
      // 之前用半平面交集补核心区，分幅路/斜交口的几条平行车行道之间会被整片填黑，
      // 看上去像一块 35m 的黑色广场；并集本身已经是连续的，补面只会盖住分隔带。
      const r = info.radius;
      // 合成路口群：只画外圈斑马线/停止线，几何仍由各条 ribbon 并集构成。
      if (info.synthetic) {
        this.addClusterCorners(info, walkB);
        this.addClusterIslands(info, islandB);
        this.addClusterCrosswalks(info, markB);
        continue;
      }
      // 多岔/分幅节点也要做外侧转角圆角；只跳过中央分隔带开口（median），
      // 那里两条主路幅之间的横向连接不能被行人铺装堵住。
      // 已并入路口群的节点不再逐个做角：群内接缝多，逐个做会互相穿插；
      // 群的外轮廓交给各条进口 ribbon 自己收边（复杂路口按“群”统一收线）。
      const inCluster = info.id !== undefined && this.clusterIdOf.has(info.id);
      if (!info.median && !inCluster) this.addJunctionCorners(info, walkB);
      // 5 岔以上的单节点路口仍要画斑马线：它的进口位置本来就退到路口嘴边，
      // 只要不压到相邻进口，就不该整块沥青一条白杠都没有。
      // 被拆成多节点的路口群（inCluster）暂不逐节点画，避免同一断面重复/埋进沥青。
      if (info.suppress && (info.median || inCluster)) continue;

      // 斑马线与停止线：十字、T 字、斜交、多岔都要有；环岛和分离式立交不画。
      // **必须 ≥ 3 条进口**：2 腿以下的节点是路段接缝/way 端点对接，不是路口，
      // 画出来只是路中间一条莫名其妙的横杠（全图约 1850 个这种节点）。
      // **合成路口（synthetic，cluster 合并出来的负 id 节点）由它统一画外圈那一组**：
      // cluster 内的真实节点被 `inCluster` 挡掉，两边只能有一个画。
      if (info.outside.length >= 3 && r >= 5 && !info.noCrosswalk && !info.fakeCrossing && !info.suppress && !this.nearRoundabout(j.x, j.z, 8) && (info.kind === 'cross' || info.kind === 't' || info.kind === 'skew' || info.kind === 'multi') && !info.median && !inCluster) {
        const jy = info.y ?? this.geo.heightAt(j.x, j.z) + 0.52;
        // 斑马线必须压在路口铺面之上；斜交路口相邻两个进口很近时只画一条，
        // 否则两组白杠会在同一个角上叠成一片白格子。
        const surfY = (px: number, pz: number) => Math.max(this.surface.sample(px, pz, info.y).y, jy + 0.06);
        const used: { x: number; z: number; b: number }[] = [];
        for (const o of info.outside) {
          // 去重只针对「同一个转角里两组白杠叠成白格子」：方向差小且落点近。
          // 分幅路两幅的落点通常相距 12m 以上，不会被这条误杀。
          const skip = used.some((p) => {
            let da = Math.abs(o.bearing - p.b);
            if (da > Math.PI) da = Math.PI * 2 - da;
            return da < 0.6 && Math.hypot(o.x - p.x, o.z - p.z) < 10;
          });
          if (skip) continue;
          let g = o.g;
          if (g === undefined) {
            g = this.crosswalkBand(info, o, surfY);
            o.g = g;
          }
          if (!g) continue;
          used.push({ x: g.ox, z: g.oz, b: o.bearing });
          emitCrosswalk(markB, g, o.width, surfY, o.t && o.t.o === 0 ? [-o.width / 2, 0] : undefined);
          this.addApproachArrows(info, o, markB, surfY);
        }
      }
      // 斜交/多岔的渠化交给完整的圆角铺面和斑马线；不再往路面上塞孤立的灰色三角块。
    }

    // 环岛过街：环岛在 junctionInfo 里被整体跳过（没有平交进口，kind='roundabout' 也不画斑马线），
    // 但拓扑里每个 entry 就是一条真实的人行过街断面。按 outBearing 在环道外缘再往外 1.2m
    // 铺一组白条，不画停止线（环岛进口是让行）。没有拓扑 entries 时保持原样（一条都不画）。
    for (const rb of brtu ? [] : this.roundabouts) {
      if (!rb.entries || rb.entries.length < 2) continue;
      if (!contains(rb.x, rb.z)) continue;
      const ry = rb.y ?? this.geo.heightAt(rb.x, rb.z) + 0.52;
      const surfY = (px: number, pz: number) => Math.max(this.surface.sample(px, pz, ry).y, ry + 0.06);
      const ro = rb.r + rb.w / 2 + 1.2;
      for (const en of rb.entries) {
        const dx = Math.sin(en.outBearing);
        const dz = -Math.cos(en.outBearing);
        // entry 在环上的落点用 angle（环道参数角），不是 outBearing（出腿方向）。
        // 用 outBearing 会把白条甩到进口道 20~40m 外，像路中间凭空一排斑马线。
        const ex = rb.x + Math.sin(en.angle) * ro;
        const ez = rb.z - Math.cos(en.angle) * ro;
        const bandLen = Math.min(5.2, Math.max(3.0, en.w * 0.72));
        const halfW = Math.min(en.w, rb.w + 3.2) / 2;
        if (halfW < 1.6) continue;
        emitCrosswalk(
          markB,
          {
            ox: ex + dx * (bandLen / 2),
            oz: ez + dz * (bandLen / 2),
            dirx: dx,
            dirz: dz,
            nx: -dz,
            nz: dx,
            bandLen,
            halfW,
            shift: 0,
            spans: [{ a: -halfW, b: halfW }],
            stopA: 0,
            stopB: 0,
          },
          halfW * 2,
          surfY,
          undefined,
          true
        );
      }
    }

    // 右转专用道与直行车道之间的渠化岛：抬起的实体三角岛，压在转角铺面之上。
    for (const isl of brtu ? [] : this.slipIslands) {
      let cx = 0;
      let cz = 0;
      for (const q of isl.p) {
        cx += q[0];
        cz += q[1];
      }
      cx /= isl.p.length;
      cz /= isl.p.length;
      if (!contains(cx, cz)) continue;
      // 岛面单独一套材质（绿化岛），和地面/铺装都能区分开
      addPolygon(slipB, isl.p, isl.y, { lanes: 0, oneway: 1, kind: 1, bridge: 0, width: 2 });
      // 岛缘白色边线：渠化岛靠它才“立”起来，否则和地面同色，俯视就是一个洞
      for (const arc of [isl.outer, isl.inner]) {
        addRibbon(markB, arc, new Array(arc.length).fill(isl.y - 0.02), 0.18, 0.02, {
          lanes: 0, oneway: 1, kind: 0, bridge: 0, width: 0.18,
        });
      }
    }
    // 专用道外侧的人行道，把转角临街区一侧补齐
    for (const sw of brtu ? [] : this.slipWalks) {
      const mid = sw.p[Math.floor(sw.p.length / 2)];
      if (!contains(mid[0], mid[1])) continue;
      addRibbon(walkB, sw.p, sw.e, 1.8, WALK_LIFT, { lanes: 0, oneway: 1, kind: 1, bridge: 0, width: 1.8 });
    }
    // 专用道地面的右转箭头（每个专用道一个）
    for (const a of brtu ? [] : this.slipArrows) {
      if (!contains(a.x, a.z)) continue;
      arrowGlyph(markB, a.x, a.z, a.dx, a.dz, 'r', () => a.y - 0.06);
    }
    this.ensureMaterials();
    return buildRoadChunkMeshes({ road: roadB, under: underB, mark: markB, walk: walkB, island: islandB, slip: slipB }, this.mats!);
  }

  /** 一次性构建整图道路（导出/兼容路径，运行时用分块流式构建）。 */
  buildFull() {
    const g = this.buildChunk();
    if (g) {
      this.group.add(g);
      this.roadMesh = g.getObjectByName('road') as THREE.Mesh;
      this.underMesh = g.getObjectByName('under') as THREE.Mesh;
      this.markMesh = g.getObjectByName('mark') as THREE.Mesh;
      this.walkMesh = g.getObjectByName('walk') as THREE.Mesh;
    }
  }

  private ensureMaterials() {
    if (this.mats) return;
    this.mats = {
      road: createRoadMaterial(),
      under: new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.98, metalness: 0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      mark: new THREE.MeshBasicMaterial({ color: 0xf7f6ef, transparent: true, opacity: 0.93, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      walk: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.94,
        metalness: 0,
        vertexColors: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
      island: new THREE.MeshBasicMaterial({ color: 0x8f8a7e, side: THREE.DoubleSide }),
      slip: new THREE.MeshBasicMaterial({ color: 0x5e6a48, side: THREE.DoubleSide }),
    };
    // 占位网格：外部代码（设置湿滑度、调试统计）仍可通过 roadMesh.material 拿到共享材质。
    this.roadMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mats.road);
    this.underMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mats.under);
    this.markMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mats.mark);
    this.walkMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mats.walk);
  }

  /** 共享材质（所有分块共用一套，改一次全图生效）。 */
  get roadMaterialRef() {
    this.ensureMaterials();
    return this.mats!.road;
  }

  walkMesh!: THREE.Mesh;

  private buildSurface() {
    this.surface.build(this.tokens);
  }

  private indexTokenSurface(t: Tokens) {
    this.surface.addToken(t);
  }


  /** 查询任意点到最近道路中心线的距离与路面基准高程（用于地形压平，防止地形吞路）。 */
  nearestCenter(x: number, z: number, maxDist = 18) {
    return this.surface.nearestCenter(x, z, maxDist);
  }

  sample(x: number, z: number, yHint?: number): SurfaceHit {
    return this.surface.sample(x, z, yHint);
  }

  speedLimit(t: Tokens) {
    const base = CLASS_SPEED[t.c] ?? 40;
    return base;
  }

  headingAt(t: Tokens, dir: 1 | -1) {
    const i = dir === 1 ? t.p.length - 2 : 1;
    const j = dir === 1 ? t.p.length - 1 : 0;
    return Math.atan2(t.p[j][0] - t.p[i][0], -(t.p[j][1] - t.p[i][1]));
  }

  /** 地图选出生点：返回离点击位置最近的可行驶道路中心线位置。 */
  pickSpawn(x: number, z: number, max = 1200) {
    return querySpawn(this.tokens, x, z, max);
  }

  private districtCache = new Map<string, string>();

  /** 按行政区边界判断所在区县（端州/鼎湖/高要/四会），查不到再退回旧的经验分区。 */
  districtAt(x: number, z: number) {
    return queryDistrict(this.data.districts, x, z, this.districtCache);
  }

  /** 更新材质时间 */
  update(time: number) {
    const mat = this.roadMesh.material as THREE.ShaderMaterial;
    mat.uniforms.uTime.value = time;
  }
}





















