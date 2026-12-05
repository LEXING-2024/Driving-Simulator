/**
 * road3 · 数据层（v3 接管路网数据）
 *
 * v3 不再只是"外观层"：本类把 v3 的拓扑（`buildTopo` + `mergeShort` +
 * `narrowTwins`）整理成一份**唯一的 token 路网**，供绘制、车辆物理、地形、
 * 道具、规则共用。宽度修正与短段合并直接作用在这份数据上，不再只是画的时候
 * 收窄。
 *
 * 纵断面目前由 v1 已经拟合好的路面标高投影过来（同一 OSM way 优先、跨 way
 * 退回最近路面）。这样桥/隧/堤顶的高度仍然沿用已验证的 v1 结果，等 v3 自己
 * 的 `buildAll` 纵断面验收后再替换。
 */
import * as THREE from 'three';
import type { Geo } from '../geo';
import type { Tokens } from '../types';
import type { RoadNetwork } from '../road/RoadNetwork';
import { CLASS_SPEED, ROAD_LIFT, tunnelClearance, type SurfaceHit } from '../road/roadSpec';
import type { ChunkRect } from '../road/roadSpec';
import { RoadSurfaceIndex } from '../road/roadSurface';
import { pickSpawn as querySpawn, districtAt as queryDistrict } from '../road/roadQueries';
import type { Roundabout } from '../road/roadTypes';
import { roadTopology } from '../road/roadTopology';
import { buildTopo, type Topo } from './topo';
import { mergeShort } from './merge-short';
import { narrowTwins } from './fit3';
import { ElevField } from './field3';

export interface ChunkPainter {
  buildChunk(rect: ChunkRect): THREE.Group | null;
}

export class RoadData3 {
  readonly geo: Geo;
  readonly topo: Topo;
  readonly tokens: Tokens[] = [];
  readonly group = new THREE.Group();
  readonly roundabouts: Roundabout[];
  /** 与 v1 同名的可见地面采样口，World 注入 Terrain.heightAt。 */
  groundSampler: ((x: number, z: number) => number) | null = null;
  /** v3 绘制层；装载后 buildChunk 全部交给它。 */
  road3: ChunkPainter | null = null;
  /** 兼容 v1 的材质入口（时段/雾更新用）。v3 材质不吃这组 uniform。 */
  readonly roadMaterialRef: THREE.ShaderMaterial | null;
  /** v1 的占位网格，仅供设置面板改共享材质（湿滑/夜雨 uniform）时取 material。 */
  readonly roadMesh: THREE.Mesh;
  readonly underMesh: THREE.Mesh;
  readonly markMesh: THREE.Mesh;
  readonly walkMesh: THREE.Mesh;

  private readonly surface: RoadSurfaceIndex;
  private readonly districtCache = new Map<string, string>();

  private constructor(
    geo: Geo,
    topo: Topo,
    roundabouts: Roundabout[],
    donor: RoadNetwork
  ) {
    this.geo = geo;
    this.topo = topo;
    this.roundabouts = roundabouts;
    this.roadMaterialRef = donor.roadMaterialRef ?? null;
    this.roadMesh = donor.roadMesh;
    this.underMesh = donor.underMesh;
    this.markMesh = donor.markMesh;
    this.walkMesh = donor.walkMesh;
    this.group.name = 'road-data3';
    this.surface = new RoadSurfaceIndex(geo, {
      groundY: () => this.groundSampler,
      // v3 的 token 高程已经带着 v1 的路口抬升，这里不再二次抬高。
      junctionLift: () => ({ y: -Infinity, w: 0 }),
    });
  }

  static async build(geo: Geo, donor: RoadNetwork): Promise<RoadData3> {
    const tp = roadTopology();
    if (!tp) throw new Error('road3: road-topology.json 未加载');
    const topo = buildTopo(geo.world as any, tp as any);
    mergeShort(topo, false);
    narrowTwins(topo);

    // v1 的纵断面线段场：同 way 优先，跨 way 退回最近路面。
    const field = new ElevField();
    for (const t of donor.tokens) field.addToken(t, () => true);

    const groundAt = (x: number, z: number) => geo.groundAt(x, z);
    /**
     * 按 v1 的判据推断隧道结构类型：沿线 25m 重采样地面，内陆最高点比两端
     * 最高洞口高出 13m 以上、且长度 ≥130m 的是山岭隧道，其余按明挖/下沉。
     * v1 在 `RoadNetwork` 里用同一套阈值；两边判据必须一致，否则同一条隧道
     * 在 v1/v3 下的洞口开挖形状会不同。
     */
    const inferTunnelKind = (
      pts: number[][],
      d: number,
      ground: (x: number, z: number) => number
    ): 'cut' | 'mountain' => {
      const n = Math.max(2, Math.ceil(d / 25) + 1);
      const gs = new Array<number>(n);
      const last = pts.length - 1;
      for (let k = 0; k < n; k++) {
        const fi = (k / (n - 1)) * last;
        const i = Math.min(last - 1, Math.max(0, Math.floor(fi)));
        const u = fi - i;
        gs[k] = ground(
          pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u,
          pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u
        );
      }
      let inlandMax = -Infinity;
      for (let k = 0; k < n; k++) {
        const s = (d * k) / (n - 1);
        if (s > d * 0.14 && s < d * 0.86) inlandMax = Math.max(inlandMax, gs[k]);
      }
      if (!Number.isFinite(inlandMax)) inlandMax = Math.max(gs[0], gs[n - 1]);
      const relief = inlandMax - Math.max(gs[0], gs[n - 1]);
      return relief >= 13 && d >= 130 ? 'mountain' : 'cut';
    };
    const elevOf = (x: number, z: number, way: number): number => {
      const h = field.nearWay(x, z, way, 3);
      if (h && h.d < 24) return h.y;
      const n = field.near(x, z, 2);
      if (n && n.d < 10) return n.y;
      return groundAt(x, z) + ROAD_LIFT;
    };

    // v1 里大量高架/匝道没有 bridge 标签，只是标高被抬起来了；先按同一 way 的
    // 已拟合标高判一次，v3 的桥/墩才会跟着出现。
    for (const seg of topo.segs) {
      if (seg.br || seg.tu || seg.ring || seg.len < 45) continue;
      const mid = seg.pts[Math.floor(seg.pts.length / 2)];
      if (elevOf(mid[0], mid[1], seg.way) - groundAt(mid[0], mid[1]) > 2.5) seg.br = true;
    }

    const data = new RoadData3(geo, topo, donor.roundabouts, donor);
    const tokens = data.tokens;
    let totalLen = 0;
    let maxLen = 0;

    for (const seg of topo.segs) {
      if (seg.dead) continue;
      const p = seg.pts as unknown as number[][];
      const elev = new Array<number>(p.length);
      let maxFill = -Infinity;
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < p.length; i++) {
        const y = elevOf(p[i][0], p[i][1], seg.way);
        elev[i] = y;
        const f = y - groundAt(p[i][0], p[i][1]);
        if (f > maxFill) maxFill = f;
        const q = p[i];
        if (q[0] < minX) minX = q[0];
        if (q[0] > maxX) maxX = q[0];
        if (q[1] < minZ) minZ = q[1];
        if (q[1] > maxZ) maxZ = q[1];
      }
      const t: Tokens = {
        id: String(seg.id),
        n: seg.name,
        p,
        w: seg.w,
        b: seg.br ? 1 : 0,
        u: seg.tu ? 1 : 0,
        o: seg.oneway ? 1 : 0,
        l: seg.lanes,
        c: seg.cls,
        src: seg.way,
        sNode: seg.from ?? null,
        eNode: seg.to ?? null,
        layer: seg.layer,
        d: seg.len,
        laneW: seg.w / Math.max(1, seg.lanes),
        elev,
        maxHalf: seg.w / 2,
        ra: seg.ring || undefined,
        bb: [minX, minZ, maxX, maxZ],
        fill: maxFill,
        clearance: seg.tu ? 5.6 : undefined,
      };
      if (seg.tu) {
        // 洞身整段参与地形遮罩；没有 v1 的分段门址时按整段处理。
        t.portalA = 0;
        t.portalB = seg.len;
        /**
         * v3 的拓扑段只带 `u`（OSM tunnel 标签），没有 v1 拟合出来的隧道语义。
         * 缺了 `tunnelKind`，`Terrain.markTunnelConnections()` 第一句就 continue：
         * 所有非车行隧道被判成"孤立洞身"，洞口不开挖、遮罩不生效、1m 洞口块
         * 整批消失 —— 20m 底网就在洞口旁挖出 20m 见方、4~5m 深的大坑。
         * 这里用 v1 同一套判据（沿线地面 relief）把 kind / 净空 / 洞顶补回来。
         */
        t.clearance = tunnelClearance(seg.cls);
        t.tunnelKind = inferTunnelKind(p, seg.len, groundAt);
        t.coverTop = Math.max(...elev) + t.clearance;
        /**
         * 明挖隧道必须真的埋在土里。
         *
         * 洞顶高于两端地面时它只是普通路基/涵洞：`Terrain.cutIsBuried()` 会拒绝开挖，
         * 但 `buildVertical` 仍会按隧道画箱体 —— 结果就是路面上方悬空一个黑箱，
         * 路面还在箱子前面断掉（肇庆大道 busway 实测 cover 15.8 / 地面 10）。
         * 这里直接降级成普通地面路：清掉隧道语义、`u=0` 让 `skipBrTu` 不再跳过
         * 它的路面 ribbon，纵断面也改回地面标高。
         */
        if (t.tunnelKind === 'cut' && t.coverTop != null) {
          const last = p.length - 1;
          const g = Math.min(geo.heightAt(p[0][0], p[0][1]), geo.heightAt(p[last][0], p[last][1]));
          if (t.coverTop > g + 0.35) {
            t.tunnelKind = undefined;
            t.coverTop = undefined;
            t.clearance = undefined;
            t.portalA = 0;
            t.portalB = seg.len;
            t.u = 0;
            for (let i = 0; i < elev.length; i++) elev[i] = groundAt(p[i][0], p[i][1]) + ROAD_LIFT;
          }
        }
      }
      tokens.push(t);
      totalLen += seg.len;
      if (seg.len > maxLen) maxLen = seg.len;
    }

    data.surface.build(tokens);
    console.info(
      `[road3] 数据层 ${tokens.length} token · ${topo.segs.length} seg · ${topo.nodes.length} 节点 · ` +
        `${Math.round(totalLen / 1000)}km · 最长 ${Math.round(maxLen)}m`
    );
    return data;
  }

  pointAtDist(t: Tokens, s: number): [number, number] {
    let acc = 0;
    const q = Math.max(0, Math.min(s, t.d));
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
    const q = Math.max(0, Math.min(s, t.d));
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

  sample(x: number, z: number, yHint?: number): SurfaceHit {
    return this.surface.sample(x, z, yHint);
  }

  nearestCenter(x: number, z: number, maxDist = 18) {
    return this.surface.nearestCenter(x, z, maxDist);
  }

  speedLimit(t: Tokens) {
    return CLASS_SPEED[t.c] ?? 40;
  }

  headingAt(t: Tokens, dir: 1 | -1) {
    const i = dir === 1 ? t.p.length - 2 : 1;
    const j = dir === 1 ? t.p.length - 1 : 0;
    return Math.atan2(t.p[j][0] - t.p[i][0], -(t.p[j][1] - t.p[i][1]));
  }

  pickSpawn(x: number, z: number, max = 1200) {
    return querySpawn(this.tokens, x, z, max);
  }

  districtAt(x: number, z: number) {
    return queryDistrict(this.geo.world.districts ?? [], x, z, this.districtCache);
  }

  /** 与 v1 同名：该点是否压到“另一条幅”的路面（护栏/口袋判重）。 */
  isOnOtherCarriageway(x: number, z: number, own: Tokens) {
    const h = this.sample(x, z, own.elev?.[0]);
    if (!h.onRoad || !h.token || h.token === own) return false;
    return Math.abs((h.token.layer ?? 0) - (own.layer ?? 0)) < 0.5;
  }

  buildChunk(rect: ChunkRect): THREE.Group | null {
    return this.road3 ? this.road3.buildChunk(rect) : null;
  }

  update(_time: number) {
    // v3 材质是标准材质，没有 uTime；保留接口给 World。
  }
}
