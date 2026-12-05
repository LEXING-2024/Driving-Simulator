import * as THREE from 'three';
import { Geo } from '../geo';
import type { RoadNetwork } from '../road/RoadNetwork';
import { ROAD_LIFT } from '../road/RoadNetwork';
import { isVehicleTunnelClass } from '../road/roadSpec';
import { hash2, clamp, smoothstep } from '../../core/math';
import {
  TerrainTileSet,
  TerrainTileManifest,
  TerrainTileMeta,
  tileId,
  tilePath,
} from './TerrainTiles';

const URBAN = [
  { x: -2870, z: -220, r: 3600 },
  { x: 7200, z: -12700, r: 3000 },
  { x: -2400, z: 3100, r: 2400 },
];

type TerrainRect = {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
};

interface TerrainZone extends TerrainRect {
  step: 5 | 1;
  tag: string;
  /** 离线瓦片对应的最终高度；为空表示运行时现算。 */
  hs?: Float32Array;
}

interface TerrainTile extends TerrainRect {
  step: 1 | 5 | 20;
  nx: number;
  nz: number;
  hs: Float32Array;
  mesh: THREE.Mesh;
}

/**
 * 5m 城区块。直接覆盖 `URBAN` 里的端州 / 鼎湖核心，不要求整块都在近景里：
 * buildNear 会把它们裁到当前 2800m 近景框，只有框内的瓦片才生成几何。
 */
const URBAN_5M: TerrainRect[] = [
  // 端州：约 6.0km × 6.0km
  { x0: -5870, z0: -3220, x1: 130, z1: 2780 },
  // 鼎湖：约 5.2km × 5.2km
  { x0: 4600, z0: -15300, x1: 9800, z1: -10100 },
];

/**
 * 1m 重点块。隧道洞身/洞口会在 collectZones() 里按 token 动态追加，
 * 这里只放两个固定片区：鼎湖山牌坊、大冲。
 */
const KEY_1M: TerrainRect[] = [
  // 鼎湖山牌坊 + 东进大道隧道北洞口
  { x0: 6600, z0: -12330, x1: 7050, z1: -11960 },
  // 大冲互通 + 主辅路 / 平行桥面
  { x0: 4200, z0: -9900, x1: 4850, z1: -9350 },
];

/** 高精度瓦片边缘的裙边深度：盖住不同步长之间的 T 形接缝。 */
const TILE_SKIRT = 2.6;

function rectsOverlap(a: TerrainRect, b: TerrainRect) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
}

function rectContains(r: TerrainRect, x: number, z: number) {
  return x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
}

export class Terrain {
  geo: Geo;
  group = new THREE.Group();
  private far!: THREE.Mesh;
  private nearGroup = new THREE.Group();
  private nearTiles: TerrainTile[] = [];
  private activeZones: TerrainZone[] = [];
  private nearCenter = new THREE.Vector2(1e9, 1e9);
  private nearSize = 2800;
  private quality: 'low' | 'medium' | 'high' = 'medium';
  /** 预烘焙 5m/1m 瓦片；没有 manifest 时退回运行时按矢量生成。 */
  private tileSet: TerrainTileSet | null = null;
  /** 20m 底图步长。5m/1m 块在此基础上按区域加密，不改变全局底图。 */
  private step = 20;
  /** DEM 节点级的“路面高度”栅格，用于把近景压到路面以下，避免近处路段被地形盖住 */
  private roadTop: Float32Array | null = null;
  private roadNode: Uint8Array | null = null;
  /** 顶点颜色按 DEM 节点缓存（颜色只和位置有关），重建时省掉坡度计算 */
  private colorCache = new Map<number, number[]>();
  private roads?: RoadNetwork;
  /** 非车行隧道里，洞口真正接上地面道路的那些（否则只是埋在地下的洞身）。 */
  private tunnelConnected = new WeakSet<import('../types').Tokens>();
  /**
   * 接在隧道洞口 6m 内的 `steps`：地下通道的出入口楼梯。
   *
   * 它们的 `elev` 是梯段标高（比地面低 3~8m），**不是地面**。旧逻辑把它们当普通
   * 地面道路写进 `buildRoadTop` 的 20m 路基栅格与 `carveRoads` 的地面场，
   * 一个 2m 宽的楼梯会在洞口旁压出 20m 见方、4~5m 深的大坑（端州四路地下通道
   * 实测 groundAt 5.04 / DEM 9.01）。这类 token 改由 `carveTunnelOpenings`
   * 沿梯段挖窄槽，两侧接回自然地面。
   */
  private stepAtPortal = new WeakSet<import('../types').Tokens>();
  /**
   * 下沉引道（隧道敞开段）：`u=0` 的普通道路，纵断面被拉到自然地面以下。
   *
   * v1 用 `t.trench` 标记这类 token，v3 数据层没有这个字段（它是 v1 拟合时
   * 顺手记的下挖深度），于是 v3 下所有下沉引道都不挖地形 —— 引道被地形埋掉
   * 几米，玩家看到草地、车开下去直接陷进去（东进大道北引道实测 elev -0.43 /
   * DEM 6.78）。这里用**原始 DEM** 重新判定，与 `Geo.carveRoads` 同一套判据。
   */
  private sunkenApproach = new WeakSet<import('../types').Tokens>();
  /**
   * 洞口附近的带 `trench` 的下沉引道。
   * 这些路不能进 `buildRoadTop` 的 20m 走廊下压：3×3 邻域会把洞口两侧
   * 压成 60m 宽的低地，1m 瓦片继承后就是一个大坑（鼎湖山牌坊前隧道）。
   */
  private trenchNearCut = new WeakSet<import('../types').Tokens>();
  /** 下沉引道按 100m 网格索引：回填时判断某点是否还落在**任何**一条引道的开挖带里。 */
  private trenchGrid: Map<number, import('../types').Tokens[]> | null = null;
  /** 近景隧道遮罩：在片元里挖掉洞身内的地形，避免粗网格把土三角伸进隧道。 */
  private maskRes = 1024;
  private maskData = new Uint8Array(1024 * 1024 * 4);
  private maskTex: THREE.DataTexture;
  private maskMin = new THREE.Vector2();
  private maskSize = new THREE.Vector2(1, 1);
  private maskRange = 200;
  private maskBase = -60;
  mat: THREE.MeshStandardMaterial;
  private skirtMat: THREE.MeshStandardMaterial;
  private farMat: THREE.MeshStandardMaterial;
  /**
   * 远景在近景块范围内挖洞（避免 70m 粗网格戳穿近景与路面）。
   * 必须用片元 discard，不能用 `material.clippingPlanes`：裁剪面在 three.js 里是**交集**，
   * 4 个面只会「只保留」近景方块，方块外整片世界会被裁光（远景消失、露出黑底）。
   * half 是半边长，由 nearSize/2 驱动；center 与 nearCenter 同一个对象（uniform 直接引用）。
   */
  private nearCutHalf = { value: 1400 };

  constructor(geo: Geo) {
    this.geo = geo;
    this.mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      map: this.detailTexture(),
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.farMat = this.mat.clone();
    this.skirtMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      map: this.mat.map,
      side: THREE.DoubleSide,
    });
    this.installNearCut(this.farMat);
    this.maskTex = new THREE.DataTexture(this.maskData, this.maskRes, this.maskRes, THREE.RGBAFormat);
    this.maskTex.minFilter = THREE.NearestFilter;
    this.maskTex.magFilter = THREE.NearestFilter;
    this.maskTex.needsUpdate = true;
    this.installTunnelMask(this.mat);
    this.step = geo.meta.step;
    this.nearGroup.name = 'terrain-near';
    this.group.add(this.nearGroup);
    // 构造期不铺几何：路网还没建，先算一遍会被 setRoads() 全量推倒重来。
    // buildFar/buildNear 在首次创建 mesh 时自行挂到 group，setRoads() 只替换 geometry。
  }

  /**
   * 读取预烘焙的 5m/1m 瓦片。失败不阻塞启动：没有 manifest 时继续按
   * `dem.bin + groundAt + 道路/隧道矢量` 现场生成，开发模式和旧包仍可用。
   */
  async loadTileSet(url = '/data/terrain/manifest.json') {
    try {
      this.tileSet = await TerrainTileSet.load(url);
      if (this.nearCenter.x < 1e8) this.buildNear(this.nearCenter.x, this.nearCenter.y);
      const diskMB = this.tileSet.tiles.reduce((n, t) => n + t.bytes, 0) / 1048576;
      console.info(`[terrain] 离线瓦片 ${this.tileSet.tiles.length} 块，${diskMB.toFixed(2)}MB`);
    } catch (err) {
      this.tileSet = null;
      console.warn('[terrain] 离线瓦片未加载，使用运行时生成:', err instanceof Error ? err.message : err);
    }
  }

  get tileset() {
    return this.tileSet;
  }

  private installTunnelMask(mat: THREE.MeshStandardMaterial) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uMask = { value: this.maskTex };
      shader.uniforms.uMaskMin = { value: this.maskMin };
      shader.uniforms.uMaskSize = { value: this.maskSize };
      shader.uniforms.uMaskRange = { value: this.maskRange };
      shader.uniforms.uMaskBase = { value: this.maskBase };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTunnelWorld;')
        .replace('void main() {', 'void main() {\n  vTunnelWorld = (modelMatrix * vec4(position, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uMask;
          uniform vec2 uMaskMin;
          uniform vec2 uMaskSize;
          uniform float uMaskRange;
          uniform float uMaskBase;
          varying vec3 vTunnelWorld;`
        )
        .replace(
          'void main() {',
          `void main() {
          vec2 maskUv = (vTunnelWorld.xz - uMaskMin) / max(uMaskSize, vec2(0.001));
          if (maskUv.x >= 0.0 && maskUv.x <= 1.0 && maskUv.y >= 0.0 && maskUv.y <= 1.0) {
            float m = texture2D(uMask, maskUv).r;
            if (m > 0.002) {
              float roof = m * uMaskRange + uMaskBase;
              if (vTunnelWorld.y < roof - 0.04) discard;
            }
          }`
        );
    };
    mat.customProgramCacheKey = () => 'terrain-tunnel-mask-v1';
  }

  /**
   * 远景挖洞：片元落在近景方块内就 discard。
   * （`clippingPlanes` 是交集语义，做不到"挖掉一个矩形"，只能用 discard。）
   */
  private installNearCut(mat: THREE.MeshStandardMaterial) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNearCutCenter = { value: this.nearCenter };
      shader.uniforms.uNearCutHalf = this.nearCutHalf;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vNearCutPos;')
        .replace(
          'void main() {',
          'void main() {\n  vNearCutPos = (modelMatrix * vec4(position, 1.0)).xz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec2 uNearCutCenter;
          uniform float uNearCutHalf;
          varying vec2 vNearCutPos;`
        )
        .replace(
          'void main() {',
          `void main() {
          if (abs(vNearCutPos.x - uNearCutCenter.x) < uNearCutHalf &&
              abs(vNearCutPos.y - uNearCutCenter.y) < uNearCutHalf) discard;`
        );
    };
    mat.customProgramCacheKey = () => 'terrain-far-near-cut-v1';
  }

  /** 明挖隧道洞顶必须在两端地面以下，否则它只是普通路基，不能按隧道开槽/遮罩。 */
  private cutIsBuried(t: import('../types').Tokens) {
    if (t.tunnelKind !== 'cut' || t.coverTop == null) return true;
    const p0 = t.p[0];
    const p1 = t.p[t.p.length - 1];
    // 必须比**自然地面**：`groundAt` 是“路面走廊下压”后的地面场，洞口就落在
    // 它自己下沉引道的路床上（实测鼎湖山牌坊前隧道两端都是 -1.2）。
    // 拿 groundAt 比，洞顶 4.38 永远高于地面，这条明挖隧道会被判成“没埋住”，
    // 于是开槽/回填/遮罩整套逻辑全被跳过 —— 洞口两侧留下一个大坑。
    const g = Math.min(this.geo.heightAt(p0[0], p0[1]), this.geo.heightAt(p1[0], p1[1]));
    return t.coverTop <= g + 0.35;
  }

  /**
   * 洞口是否落在建筑 footprint 内（含外墙 1.5m）。
   * 地下车库坡道/设备管廊的洞口常在建筑室内或墙脚，按隧道去挖地形会把
   * 庭院/广场切出一个天窗；这类只保留地下洞身，不在地面开口。
   * 行人隧道/服务隧道只要洞口在建筑外，就正常开挖、正常建洞口。
   */
  private portalInBuilding(t: import('../types').Tokens): boolean {
    if (!this.geo?.world?.buildings?.length) return false;
    const p0 = t.p[0];
    const p1 = t.p[t.p.length - 1];
    return (
      this.geo.isInsideBuilding(p0[0], p0[1], 1.5) ||
      this.geo.isInsideBuilding(p1[0], p1[1], 1.5)
    );
  }

  /** 洞口是否真的接到地面道路（不是草地/站场内部的孤立洞身）。 */
  private portalTouchesSurface(t: import('../types').Tokens): boolean {
    if (!this.roads) return false;
    const internal = t.portalInternal || [false, false];
    const ends: number[] = [];
    if (!internal[0]) ends.push(t.portalA ?? 0);
    if (!internal[1]) ends.push(t.portalB ?? t.d);
    for (const s of ends) {
      if (this.hasStepAt(t, s)) return true;
      const [x, z] = this.roads.pointAtDist(t, s);
      const e = this.roads.elevAtDist(t, s);
      // yHint 必须用**自然地面**，不能用洞口标高：地下通道的洞底比地面低 4~7m
      // （端州四路 18590 洞底 2.59 / 地面 9.5），按 `e + 2.5` 采样只会命中隧道
      // 自身（`hit.tunnel === true`），地面道路永远找不到。结果所有非车行隧道
      // 都被判成"孤立洞身"，`collectZones` / `allBakeZones` 不生成 1m 洞口块，
      // 20m 底网就把洞口挖成 20m 见方、4~5m 深的大坑。
      const g = Math.max(this.geo.groundAt(x, z), e);
      const hit = this.roads.sample(x, z, g + 2.5);
      if (hit.onRoad && !hit.tunnel) return true;
    }
    return false;
  }

  /** 洞口是否接了一段 `steps` 入口（广场地下通道的楼梯口）。 */
  private hasStepAt(t: import('../types').Tokens, s: number): boolean {
    if (!this.roads) return false;
    const [x, z] = this.roads.pointAtDist(t, s);
    for (const q of this.roads.tokens) {
      if (q.c !== 'steps' || q.u || q.p.length < 2) continue;
      const p0 = q.p[0];
      const p1 = q.p[q.p.length - 1];
      if (Math.hypot(p0[0] - x, p0[1] - z) < 1.5) return true;
      if (Math.hypot(p1[0] - x, p1[1] - z) < 1.5) return true;
    }
    return false;
  }

  private markTunnelConnections() {
    if (!this.roads) return;
    let n = 0;
    for (const t of this.roads.tokens) {
      if (!t.u || !t.tunnelKind || t.p.length < 2) continue;
      if (isVehicleTunnelClass(t.c)) continue;
      if (t.c === 'busway') continue;
      if (this.portalInBuilding(t)) continue;
      if (this.portalTouchesSurface(t)) {
        this.tunnelConnected.add(t);
        n++;
      }
    }
    console.info(`[terrain] tunnelConnected ${n}`);
  }

  /**
   * 标记接在**会被真正开挖的**隧道洞口 6m 内的 `steps`。
   *
   * 条件必须与 `carveTunnelOpenings` 的隧道筛选逐条一致：只有那条隧道真的挖了洞口，
   * 这里才把它的楼梯从 20m 路基栅格 / 地面场里摘出来 —— 否则楼梯既没被压平、
   * 也没被挖槽，会整段埋进地形。
   */
  private markStepAtPortal() {
    this.stepAtPortal = new WeakSet();
    if (!this.roads) return;
    const roads = this.roads;
    const portals: number[][] = [];
    for (const t of roads.tokens) {
      if (!t.u || t.p.length < 2 || !t.tunnelKind) continue;
      if (this.portalInBuilding(t)) continue;
      if (!isVehicleTunnelClass(t.c) && !this.tunnelConnected.has(t)) continue;
      if (!this.cutIsBuried(t)) continue;
      const internal = t.portalInternal || [false, false];
      if (!internal[0]) portals.push(roads.pointAtDist(t, t.portalA ?? 0));
      if (!internal[1]) portals.push(roads.pointAtDist(t, t.portalB ?? t.d));
    }
    if (!portals.length) return;
    let n = 0;
    for (const q of roads.tokens) {
      if (q.c !== 'steps' || q.u || q.p.length < 2) continue;
      const q0 = q.p[0];
      const q1 = q.p[q.p.length - 1];
      for (const r of portals) {
        if (Math.hypot(q0[0] - r[0], q0[1] - r[1]) < 12 || Math.hypot(q1[0] - r[0], q1[1] - r[1]) < 12) {
          this.stepAtPortal.add(q);
          n++;
          break;
        }
      }
    }
    console.info(`[terrain] stepAtPortal ${n} / portals ${portals.length}`);
  }

  /** 标出下沉引道（低于自然地面 2m 以上、且贴着隧道洞口的地面路）。 */
  private markSunkenApproaches() {
    this.sunkenApproach = new WeakSet();
    if (!this.roads) return;
    // 只认"隧道洞口 300m 内"的：全图低于 DEM 2m 的地面路有 1400+ 条（山区挖方路），
    // 每条都跑 restoreOutside(42m 半径) 会把烘焙从 2 分钟拖到 14 分钟。
    const portals: number[][] = [];
    for (const t of this.roads.tokens) {
      if (!t.u || t.p.length < 2) continue;
      portals.push(t.p[0], t.p[t.p.length - 1]);
    }
    if (!portals.length) return;
    let n = 0;
    for (const t of this.roads.tokens) {
      if (t.u || t.b || t.p.length < 2 || !t.elev || t.elev.length < 2) continue;
      let near = false;
      for (const q of [t.p[0], t.p[t.p.length - 1]]) {
        for (const r of portals) {
          if (Math.hypot(q[0] - r[0], q[1] - r[1]) < 300) { near = true; break; }
        }
        if (near) break;
      }
      if (!near) continue;
      const k = t.p.length >> 1;
      if (t.elev[k] < this.geo.heightAt(t.p[k][0], t.p[k][1]) - 2) {
        this.sunkenApproach.add(t);
        n++;
      }
    }
    if (n) console.info(`[terrain] sunkenApproach ${n}`);
  }

  /** 标出洞口 220m 内的下沉引道；这些路改由窄半径 carve，不走 roadTop 大走廊。 */
  private markTrenchNearCut() {
    this.trenchNearCut = new WeakSet();
    if (!this.roads) return;
    const cuts = this.roads.tokens.filter(
      (u) => u.u && u.tunnelKind === 'cut' && u.p.length >= 2 && isVehicleTunnelClass(u.c)
    );
    for (const t of this.roads.tokens) {
      if (!t.trench || !t.trench.length || t.u || t.p.length < 2) continue;
      let near = false;
      for (const u of cuts) {
        for (const s of [0, u.d]) {
          const [px, pz] = this.roads.pointAtDist(u, s);
          for (const q of [t.p[0], t.p[t.p.length - 1]]) {
            if (Math.hypot(px - q[0], pz - q[1]) < 220) {
              near = true;
              break;
            }
          }
          if (near) break;
        }
        if (near) break;
      }
      if (near) this.trenchNearCut.add(t);
    }
    this.buildTrenchGrid();
  }

  /** 100m 网格建下沉引道索引：回填必须跳过**所有**引道的开挖带，不只是最近那一条。 */
  private buildTrenchGrid() {
    const grid = new Map<number, import('../types').Tokens[]>();
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (!this.trenchNearCut.has(t) || t.p.length < 2) continue;
        let x0 = Infinity;
        let z0 = Infinity;
        let x1 = -Infinity;
        let z1 = -Infinity;
        for (const p of t.p) {
          if (p[0] < x0) x0 = p[0];
          if (p[1] < z0) z0 = p[1];
          if (p[0] > x1) x1 = p[0];
          if (p[1] > z1) z1 = p[1];
        }
        for (let ix = Math.floor((x0 - 24) / 100); ix <= Math.floor((x1 + 24) / 100); ix++) {
          for (let iz = Math.floor((z0 - 24) / 100); iz <= Math.floor((z1 + 24) / 100); iz++) {
            const k = ix * 100003 + iz;
            let a = grid.get(k);
            if (!a) grid.set(k, (a = []));
            a.push(t);
          }
        }
      }
    }
    this.trenchGrid = grid;
  }

  /** 点是否还落在某条下沉引道的开挖带里（带内只许保持挖开，任何回填都要跳过）。 */
  private nearTrench(x: number, z: number, pad: number): boolean {
    const a = this.trenchGrid?.get(Math.floor(x / 100) * 100003 + Math.floor(z / 100));
    if (!a) return false;
    for (const t of a) {
      const lim = t.w / 2 + pad;
      const p = t.p;
      for (let i = 0; i < p.length - 1; i++) {
        const ax = p[i][0];
        const az = p[i][1];
        const vx = p[i + 1][0] - ax;
        const vz = p[i + 1][1] - az;
        const L2 = vx * vx + vz * vz || 1;
        let s = ((x - ax) * vx + (z - az) * vz) / L2;
        s = s < 0 ? 0 : s > 1 ? 1 : s;
        const dx = x - (ax + vx * s);
        const dz = z - (az + vz * s);
        if (dx * dx + dz * dz <= lim * lim) return true;
      }
    }
    return false;
  }

  /** 把当前近景块内的明挖隧道暗埋段 / 山岭隧道洞口路堑写成一张 512² 遮罩。 */
  private updateTunnelMask(x0: number, z0: number, size: number) {
    const data = this.maskData;
    data.fill(0);
    const res = this.maskRes;
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (!t.u || !t.tunnelKind) continue;
        if (this.portalInBuilding(t)) continue;
        if (!isVehicleTunnelClass(t.c) && !this.tunnelConnected.has(t)) continue;
        if (!this.cutIsBuried(t)) continue;
        const isCut = t.tunnelKind === 'cut';
        const internal = t.portalInternal || [false, false];
        const a = internal[0] ? 0 : t.portalA ?? 0;
        const b = internal[1] ? t.d : t.portalB ?? t.d;
        const spans: [number, number][] = [];
        if (isCut) {
          // 明挖段：只遮暗埋段本体。两端各退 2m，让洞口面由挡墙/箱体收口，
          // 不能从洞口第一米就用全半径 discard —— 那会把洞门外一圈地形挖空。
          if (b - a > 4) spans.push([a + 2, b - 2]);
        } else {
          // 山岭隧道：只遮洞身内部（两端各让 30m 给路堑）。
          spans.push([a + 30, b - 30]);
        }
        // 明挖隧道只剔除洞身内部（行车道）的地形；挡墙在 w/2+1.5，
        // 遮罩半径必须留在挡墙内侧。旧值 w/2+4.7 会在地形上多挖掉
        // 挡墙外 3.2m，墙体挡不住，驾驶视角就是一条黑洞。
        const baseRad = isCut ? t.w / 2 + 0.6 : t.w / 2 + 3.0;
        const maxRad = baseRad + 20;
        for (const [s0, s1] of spans) {
          if (s1 <= s0) continue;
          for (let s = s0; s <= s1 + 0.01; s += 4) {
            const ss = Math.min(s, s1);
            const [x, z] = this.roads.pointAtDist(t, ss);
            if (x < x0 - maxRad || z < z0 - maxRad || x > x0 + size + maxRad || z > z0 + size + maxRad) continue;
            // 洞口 12m 内把遮罩半径渐收到 0：地形由 1m 洞口块和挡墙收口，
            // 不再让遮罩在洞口硬切一个半圆黑洞。
            const fade = isCut
              ? smoothstep(0, 12, Math.min(ss - a, b - ss))
              : 1;
            const rad = baseRad * fade;
            if (rad < 0.5) continue;
            const roof = isCut
              ? this.roads.elevAtDist(t, ss) + (t.clearance || 5.6)
              : this.roads.elevAtDist(t, ss) + (t.clearance || 5.6) + 0.4;
            const enc = Math.max(1, Math.min(255, Math.round(((roof - this.maskBase) / this.maskRange) * 255)));
            const ci = Math.floor(((x - x0) / size) * res);
            const cj = Math.floor(((z - z0) / size) * res);
            const r = Math.ceil((rad / size) * res);
            for (let j = cj - r; j <= cj + r; j++) {
              if (j < 0 || j >= res) continue;
              for (let i = ci - r; i <= ci + r; i++) {
                if (i < 0 || i >= res) continue;
                const px = x0 + ((i + 0.5) / res) * size;
                const pz = z0 + ((j + 0.5) / res) * size;
                if (Math.hypot(px - x, pz - z) > rad) continue;
                const k = (j * res + i) * 4;
                if (data[k] < enc) {
                  data[k] = enc;
                  data[k + 1] = enc;
                  data[k + 2] = enc;
                  data[k + 3] = 255;
                }
              }
            }
          }
        }
      }
    }
    this.maskMin.set(x0, z0);
    this.maskSize.set(size, size);
    this.maskTex.needsUpdate = true;
  }

  private detailTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d')!;
    // 基准必须接近白。map 是乘算，底色偏灰（旧版 #9a9a90）会把整块地面压暗成"裸泥"，
    // 城区看起来不像水泥、城外看起来不像土。
    ctx.fillStyle = '#eceae4';
    ctx.fillRect(0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.93 + Math.random() * 0.07;
      img.data[i] = clamp(236 * n, 0, 255);
      img.data[i + 1] = clamp(234 * n, 0, 255);
      img.data[i + 2] = clamp(228 * n, 0, 255);
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // 铺装分缝：256/3 ≈ 85px 一格，配 uv = x/6 就是 2m 一块的水泥板。
    // 没有这圈缝，贴地看地面是一整片均匀噪点，分不出远近。
    ctx.strokeStyle = 'rgba(118,114,106,0.34)';
    ctx.lineWidth = 1.6;
    for (let i = 1; i < 3; i++) {
      const p = Math.round((size / 3) * i) + 0.5;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
    }
    // 细碎砂砾/污渍
    for (let i = 0; i < 700; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      ctx.fillStyle = Math.random() > 0.5 ? 'rgba(96,96,88,0.10)' : 'rgba(255,255,252,0.12)';
      ctx.fillRect(x, y, Math.random() * 2.4 + 1, Math.random() * 2.4 + 1);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    // 细节乘子必须按线性读，不能当 sRGB 贴图 —— 否则 0.93 的亮度会被再压一次。
    tex.colorSpace = THREE.NoColorSpace;
    return tex;
  }

  private colorAt(x: number, z: number, h: number) {
    const slope = this.geo.slopeAt(x, z).slope;
    let urban = false;
    let dmin = 1e9;
    for (const u of URBAN) {
      const d = Math.hypot(x - u.x, z - u.z);
      dmin = Math.min(dmin, d);
      if (d < u.r) urban = true;
    }
    const n = hash2(x * 0.013, z * 0.013);
    const n2 = hash2(x * 0.11 + 9, z * 0.11 - 4);
    let r: number, g: number, b: number;
    if (urban && h < 80) {
      // 城区铺装：偏冷的水泥灰。旧值 (0.47,0.46,0.43) 乘上被压暗的细节贴图后是深褐，
      // 贴地看就是一片裸泥。
      r = 0.37 + n * 0.04;
      g = 0.37 + n * 0.04;
      b = 0.36 + n * 0.03;
    } else if (h > 120) {
      r = 0.17 + n * 0.05;
      g = 0.22 + n * 0.06;
      b = 0.14 + n * 0.04;
    } else {
      r = 0.26 + n * 0.07;
      g = 0.30 + n * 0.08;
      b = 0.19 + n * 0.05;
    }
    if (slope > 0.5) {
      const k = clamp((slope - 0.5) / 0.5, 0, 1) * 0.7;
      r = r * (1 - k) + (0.36 + n2 * 0.08) * k;
      g = g * (1 - k) + (0.34 + n2 * 0.07) * k;
      b = b * (1 - k) + (0.30 + n2 * 0.06) * k;
    }
    if (h < 12 && dmin > 1200) {
      r *= 0.9;
      g *= 0.94;
      b *= 0.9;
    }
    return [r, g, b];
  }

  /**
   * 远景网格只有 ~70m 精度，线性插值经常高于真实地形，而路面只比 DEM 高 0.5m，
   * 于是山坡上的路会被远景“吞掉”。这里逐条地面道路采样：凡是三角形插值高度
   * 高于路面的，就把该三角形三个角点整体下压，保证远景不会盖住任何一条路。
   */
  private clearRoadPokes(hs: Float32Array, gw: number, gh: number, dx: number, dz: number) {
    const bounds = this.geo.bounds;
    const MARGIN = 0.9;
    const lower = (x: number, z: number, roadY: number) => {
      const fx = (x - bounds.minX) / dx;
      const fz = (z - bounds.minZ) / dz;
      if (fx < 0 || fz < 0 || fx >= gw - 1 || fz >= gh - 1) return;
      const i = Math.min(gw - 2, Math.floor(fx));
      const j = Math.min(gh - 2, Math.floor(fz));
      const tx = fx - i;
      const tz = fz - j;
      // 与 buildFar 的三角划分一致：(a,c,b) 与 (b,c,d)
      let ia: number;
      let ib: number;
      let ic: number;
      let wa: number;
      let wb: number;
      let wc: number;
      if (tx + tz <= 1) {
        ia = j * gw + i;
        ic = (j + 1) * gw + i;
        ib = j * gw + i + 1;
        wa = 1 - tx - tz;
        wc = tz;
        wb = tx;
      } else {
        ib = j * gw + i + 1;
        ic = (j + 1) * gw + i;
        ia = (j + 1) * gw + i + 1;
        wb = 1 - tz;
        wc = 1 - tx;
        wa = tx + tz - 1;
      }
      const h = wa * hs[ia] + wb * hs[ib] + wc * hs[ic];
      const need = roadY - MARGIN;
      if (h > need) {
        // 只压“本来就贴着路面”的顶点。旧写法按三角形插值高差 d 把三个顶点整体下压，
        // 山脚一条低路会让同一个三角形里的 200m 山峰也跟着掉到 100m —— 九源隧道
        // 周围的山就是这样被削平的，洞门于是悬在平台上。单个顶点高差超过 18m 的
        // 是山体本身，不是 poke，不能动。
        for (const iv of [ia, ib, ic]) {
          const dh = hs[iv] - need;
          if (dh > 0 && dh <= 18) hs[iv] = need;
        }
      }
    };
    if (this.roads) {
      // 依据实际（已平滑的）路面标高下压，避免平滑后的路被远景粗网格重新盖住
      for (const t of this.roads.tokens) {
        if (t.b || t.u) continue;
        const pts = t.p;
        for (let k = 0; k < pts.length - 1; k++) {
          const [x1, z1] = pts[k];
          const [x2, z2] = pts[k + 1];
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.01) continue;
          const n = Math.max(1, Math.ceil(len / 6));
          // 远景粗网格也要按**当前**路面基准下压。旧值 0.36 是 ROAD_LIFT 改成 0.06
          // 之前的路面高度，会让远景地形比近景路面高出 0.30m，远处整条路像被土埋住。
          const y1 = t.elev[k] + ROAD_LIFT;
          const y2 = t.elev[k + 1] + ROAD_LIFT;
          for (let s = 0; s <= n; s++) {
            const f = s / n;
            lower(x1 + (x2 - x1) * f, z1 + (z2 - z1) * f, y1 + (y2 - y1) * f);
          }
        }
      }
      return;
    }
    for (const r of this.geo.world.roads) {
      if (r.b || r.u) continue; // 桥梁高于地面，隧道本来就该被地形盖住
      const pts = r.x;
      for (let k = 0; k < pts.length - 1; k++) {
        const [x1, z1] = pts[k];
        const [x2, z2] = pts[k + 1];
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.01) continue;
        const n = Math.max(1, Math.ceil(len / 6));
        for (let s = 0; s <= n; s++) {
          const f = s / n;
          const x = x1 + (x2 - x1) * f;
          const z = z1 + (z2 - z1) * f;
          lower(x, z, this.geo.heightAt(x, z) + 0.52);
        }
      }
    }
  }

  /**
   * 把每条地面道路的**实际路基标高**写到 DEM 节点栅格上（取最小值），
   * 并标记“路基节点”。近景网格与 DEM 节点对齐后，路基节点直接填/挖到 `elev - 0.02`，
   * 邻近节点只挖不填，两者之间的三角面自然形成路堤/路堑边坡。
   * 注意：路面本体在 `elev + ROAD_LIFT`（RoadNetwork.ts），这里不要再加额外的负偏移，
   * 否则路基与路面之间会露出半米高的土墙。
   */
  private buildRoadTop() {
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const rt = new Float32Array(m.width * m.height).fill(Infinity);
    const rn = new Uint8Array(m.width * m.height);
    const inv = 1 / this.step;
    const mark = (x: number, z: number, y: number) => {
      const i = Math.round((x - b.minX) * inv);
      const j = Math.round((z - b.minZ) * inv);
      if (i < 0 || j < 0 || i >= m.width || j >= m.height) return;
      const idx = j * m.width + i;
      if (y < rt[idx]) rt[idx] = y;
      rn[idx] = 1;
    };
    if (this.roads) {
      for (const t of this.roads.tokens) {
        // 桥、隧道、洞口下沉引道、洞口楼梯、下沉引道不参与 20m 走廊下压。
        // steps 的 elev 是梯段标高（低于地面 3~8m），2m 宽的楼梯会把经过的
        // 每个 20m 节点压到梯底，1m 瓦片继承后就是洞口旁一个 20m 见方的方坑。
        if (t.b || t.u || this.trenchNearCut.has(t) || this.stepAtPortal.has(t) || this.sunkenApproach.has(t)) continue;
        const pts = t.p;
        for (let k = 0; k < pts.length - 1; k++) {
          const [x1, z1] = pts[k];
          const [x2, z2] = pts[k + 1];
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.01) continue;
          const n = Math.max(1, Math.ceil(len / 6));
          for (let s = 0; s <= n; s++) {
            const f = s / n;
            mark(x1 + (x2 - x1) * f, z1 + (z2 - z1) * f, t.elev[k] + (t.elev[k + 1] - t.elev[k]) * f);
          }
        }
      }
    } else {
      // 路网还没构建时的兜底（之后 setRoads 会重建）
      for (const r of this.geo.world.roads) {
        if (r.b || r.u) continue;
        const pts = r.x;
        for (let k = 0; k < pts.length - 1; k++) {
          const [x1, z1] = pts[k];
          const [x2, z2] = pts[k + 1];
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.01) continue;
          const n = Math.max(1, Math.ceil(len / 6));
          for (let s = 0; s <= n; s++) {
            const f = s / n;
            const x = x1 + (x2 - x1) * f;
            const z = z1 + (z2 - z1) * f;
            mark(x, z, this.geo.heightAt(x, z) + 0.16);
          }
        }
      }
    }
    this.roadTop = rt;
    this.roadNode = rn;
  }

  private isRoadNode(x: number, z: number) {
    const rn = this.roadNode;
    if (!rn) return false;
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const i = Math.round((x - b.minX) / this.step);
    const j = Math.round((z - b.minZ) / this.step);
    if (i < 0 || j < 0 || i >= m.width || j >= m.height) return false;
    return rn[j * m.width + i] === 1;
  }

  /**
   * 顶点处 3×3 邻域内的最低路面标高（路面外按距离放宽）。
   *
   * 早期版本直接取 3×3 的**最小值**，等于把 60m×60m 的地面整体压到路面标高：
   * 在 30° 坡地上，坡上一侧被削出 40~60m 宽的平底槽，槽壁就是几十米高的竖直
   * 崖壁（用户报的“山体笔直上天”）。现在只在 `FREE` 米内压到路面，再往外按
   * `SLOPE`（1:0.8，约 39°）允许抬升，挖方自然变成一道斜坡。
   */
  private roadTopNear(x: number, z: number): number {
    const rt = this.roadTop;
    if (!rt) return Infinity;
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const ci = Math.round((x - b.minX) / this.step);
    const cj = Math.round((z - b.minZ) / this.step);
    const FREE = 12;
    const SLOPE = 0.8;
    let best = Infinity;
    for (let j = cj - 1; j <= cj + 1; j++) {
      if (j < 0 || j >= m.height) continue;
      for (let i = ci - 1; i <= ci + 1; i++) {
        if (i < 0 || i >= m.width) continue;
        const v0 = rt[j * m.width + i];
        if (v0 === Infinity || v0 >= best) continue;
        const dx = x - (b.minX + i * this.step);
        const dz = z - (b.minZ + j * this.step);
        const d2 = dx * dx + dz * dz;
        const v = d2 <= FREE * FREE ? v0 : v0 + (Math.sqrt(d2) - FREE) * SLOPE;
        if (v < best) best = v;
      }
    }
    return best;
  }

  /**
   * 顶点自己所在 20m 格点的路基标高。
   * 路面格点必须用它而不是 3×3 最小值：盘山路的相邻两幅可能差几十米，
   * 取最小值会把上面那幅的路床压到下面那幅的高度，路面直接悬空。
   */
  private roadTopAt(x: number, z: number): number {
    const rt = this.roadTop;
    if (!rt) return Infinity;
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const i = Math.round((x - b.minX) / this.step);
    const j = Math.round((z - b.minZ) / this.step);
    if (i < 0 || j < 0 || i >= m.width || j >= m.height) return Infinity;
    return rt[j * m.width + i];
  }

  /** 把环岛范围削成一个低于路面的平台，边缘 14m 内 smoothstep 接回原地形。 */
  private flattenRoundabouts(hs: Float32Array, x0: number, z0: number, step: number, nx: number, nz: number, gw: number) {
    if (!this.roads || !this.roads.roundabouts.length) return;
    for (const rb of this.roads.roundabouts) {
      const outer = rb.r + rb.w / 2;
      const base = rb.y - 0.3;
      const reach = outer + 26;
      const i0 = Math.max(0, Math.floor((rb.x - reach - x0) / step));
      const i1 = Math.min(nx, Math.ceil((rb.x + reach - x0) / step));
      const j0 = Math.max(0, Math.floor((rb.z - reach - z0) / step));
      const j1 = Math.min(nz, Math.ceil((rb.z + reach - z0) / step));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const x = x0 + i * step;
          const z = z0 + j * step;
          const d = Math.hypot(x - rb.x, z - rb.z);
          if (d > reach) continue;
          const k = Math.max(0, Math.min(1, (d - outer) / 26));
          const t = k * k * (3 - 2 * k);
          const kk = j * gw + i;
          const h = hs[kk];
          const target = base + (h - base) * t;
          if (h > target) hs[kk] = target;
        }
      }
    }
  }

  /**
   * 把路床外侧的竖直切方摊成 1:1 边坡。
   *
   * `nodeHeight()` 是逐点硬压：顶上 3×3 邻域里有路基就直接压到路面标高。坡地上
   * 这就等于沿路切出一条 60m 宽的平底槽，槽壁是竖直的 —— 20m 底图上是 20m 一级
   * 的台阶，5m/1m 瓦片里就是玩家报的“山体笔直上天”。
   *
   * 这里在采样完的**高度场**上做松弛（不碰 `nodeHeight`，避免把路基算错）：
   * 只在“切方一侧”（高于附近路床）的节点上迭代 `h = min(h, 邻域最低 + step)`，
   * 也就是把崖壁削成 1:1 的坡；路基格点（`rn`）与填方一侧一律不动，
   * 所以永远不会把路面埋掉。
   */
  private relaxRoadCutSlopes(
    hs: Float32Array, x0: number, z0: number, step: number, nx: number, nz: number, gw: number
  ) {
    const rn = this.roadNode;
    const rt = this.roadTop;
    if (!rn || !rt) return;
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const cell = this.step; // 20m 路基栅格
    const RAD = 4; // 80m：足够覆盖 10m 挖深 + 60m 平底槽 + 一个网格的余量
    const bw = Math.round((nx * step) / cell) + 1;
    const bh = Math.round((nz * step) / cell) + 1;
    const bi0 = Math.round((x0 - b.minX) / cell);
    const bj0 = Math.round((z0 - b.minZ) / cell);
    // 1) 20m 掩膜：块内（含 halo）哪些格点离路基 ≤RAD 格
    let msk = new Uint8Array(bw * bh);
    for (let j = 0; j < bh; j++) {
      const gj = bj0 + j;
      if (gj < 0 || gj >= m.height) continue;
      for (let i = 0; i < bw; i++) {
        const gi = bi0 + i;
        if (gi < 0 || gi >= m.width) continue;
        if (rn[gj * m.width + gi]) msk[j * bw + i] = 1;
      }
    }
    // 八邻域膨胀 RAD 次（RAD 最多 4 次，20m 栅格上开销可以忽略）
    for (let r = 0; r < RAD; r++) {
      const next = new Uint8Array(msk);
      for (let j = 0; j < bh; j++) {
        for (let i = 0; i < bw; i++) {
          if (!msk[j * bw + i]) continue;
          for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= bh) continue;
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              if (ii < 0 || ii >= bw) continue;
              next[jj * bw + ii] = 1;
            }
          }
        }
      }
      msk = next;
    }
    // 2) 收集切方一侧的节点；路基格点/低于路床的填方侧直接跳过
    const list: number[] = [];
    const caps = new Float32Array(gw * (nz + 1));
    for (let j = 1; j < nz; j++) {
      for (let i = 1; i < nx; i++) {
        const mi = Math.floor((i * step) / cell + 1e-6);
        const mj = Math.floor((j * step) / cell + 1e-6);
        if (mi < 0 || mj < 0 || mi >= bw || mj >= bh || !msk[mj * bw + mi]) continue;
        const x = x0 + i * step;
        const z = z0 + j * step;
        if (this.isRoadNode(x, z)) continue;
        const cap = this.roadTopNear(x, z);
        if (cap === Infinity) continue;
        const k = j * gw + i;
        if (hs[k] <= cap + 0.4) continue;
        caps[k] = cap;
        list.push(k);
      }
    }
    if (!list.length) return;
    // 3) 只削不填：每轮把高差压到 step（1:1），且不低于附近路床
    const maxDH = step;
    for (let iter = 0; iter < 96; iter++) {
      let changed = 0;
      for (const k of list) {
        const h = hs[k];
        const lo = Math.min(hs[k - 1], hs[k + 1], hs[k - gw], hs[k + gw]);
        const lim = Math.max(caps[k] + 0.02, lo + maxDH);
        if (h > lim + 0.005) {
          hs[k] = lim;
          changed++;
        }
      }
      if (!changed) break;
    }
  }

  /**
   * 只挖隧道真正露天的部分：
   * - 明挖/下沉式：两端敞开引道 + 洞口，暗埋段不挖；
   * - 山岭隧道：只在洞口挖 10m 左右的洞门槽，绝不沿线开 4.8km 的大沟；
   * - 浅埋短隧道：只挖洞口，不做假纵坡。
   */
  private carveTunnelOpenings(hs: Float32Array, x0: number, z0: number, step: number, nx: number, nz: number, gw: number) {
    if (!this.roads) return;
    // 洞口槽开挖：中心压到路面标高，外侧 2 个网格步长内 smoothstep 接回原地形。
    // 旧写法是硬 min（`if (hs > y) hs = y`），20m 网格上只要圈住一两个节点，
    // 相邻节点原地不动，就形成一圈 20m 见方、几十米高的竖直台阶；边界上
    // 恰好没被圈到的那个节点更会立成一根 50m 高的针（广佛肇桥头那处就是）。
    const lower = (x: number, z: number, y: number, rad: number, clr: number, blendMul = 2) => {
      const blend = step * blendMul;
      // 粗糙网格（5m/20m）上，挡墙外 1.25m 处正好落着下一个格点：只按 rad 挖，
      // 那个格点仍是原地形，双线性插值就从路面边缘外 1.6m 处开始爬坡，把路面
      // 边缘埋进土里（实测 5m 块上 5.35m 处被抬到 2.7m）。多放一格，让挡墙外
      // 的第一个格点也压到路床，坡面整体外移一格。
      const rr = rad + (step > 1.5 ? step * 0.6 : 0);
      const reach = rr + blend;
      const fi = (x - x0) / step;
      const fj = (z - z0) / step;
      const r = Math.ceil(reach / step);
      const i0 = Math.max(0, Math.floor(fi) - r);
      const i1 = Math.min(nx, Math.ceil(fi) + r);
      const j0 = Math.max(0, Math.floor(fj) - r);
      const j1 = Math.min(nz, Math.ceil(fj) + r);
      for (let jj = j0; jj <= j1; jj++) {
        for (let ii = i0; ii <= i1; ii++) {
          const dx = x0 + ii * step - x;
          const dz = z0 + jj * step - z;
          const dist = Math.hypot(dx, dz);
          if (dist > reach) continue;
          const kk = jj * gw + ii;
          // 限深：洞口槽最多比原地形低「净空 + 12m」。纵断面万一再算错，
          // 也只会挖出一条路堑，不会把山体挖成 50m 深的天坑。
          const floor = this.geo.groundAt(x0 + ii * step, z0 + jj * step) - (clr + 12);
          const target = dist <= rr ? y : y + (hs[kk] - y) * smoothstep(rr, reach, dist);
          const capped = Math.max(target, floor);
          if (hs[kk] > capped) hs[kk] = capped;
        }
      }
    };
    /**
     * 明挖洞口外侧必须恢复到原始地面。
     *
     * buildRoadTop 用 20m 节点 + 3×3 邻域把整条下沉引道压到路床标高，
     * 1m 块逐点采样时会继承这一圈 40~60m 宽的低地：挡墙外就是一条
     * 与路面同高、宽十几米的黑槽。这里只在挡墙外侧把地形抬回 groundAt，
     * 墙内（行车道）保持路床，墙外恢复广场/山脚。
     */
    const restoreOutside = (x: number, z: number, tx: number, tz: number, shoulder: number, reach: number, self?: import('../types').Tokens) => {
      const fi = (x - x0) / step;
      const fj = (z - z0) / step;
      const r = Math.ceil(reach / step);
      const i0 = Math.max(0, Math.floor(fi) - r);
      const i1 = Math.min(nx, Math.ceil(fi) + r);
      const j0 = Math.max(0, Math.floor(fj) - r);
      const j1 = Math.min(nz, Math.ceil(fj) + r);
      // 5m/20m 块上挡墙到路缘只剩 1.25m、不到一个格距：墙内那一个格点由
      // nearTrench() 整体跳过（不抬），这里仍从挡墙起坡即可，墙不用外移 ——
      // 外移会在墙外留一条 5m 宽、与路床同深的环形低槽。
      const sh = shoulder;
      for (let jj = j0; jj <= j1; jj++) {
        for (let ii = i0; ii <= i1; ii++) {
          const nx = x0 + ii * step;
          const nz = z0 + jj * step;
          const dx = nx - x;
          const dz = nz - z;
          const along = dx * tx + dz * tz;
          if (Math.abs(along) > 2.2 + step) continue;
          const lat = Math.abs(dx * tz - dz * tx);
          if (lat <= sh || lat > reach) continue;
          const kk = jj * gw + ii;
          // 分离式隧道两幅的洞门常常前后错开 5~15m：另一幅的墙外回填如果
          // 落到本幅车道上，会把已经挖开的洞门重新抬回原地形。墙外只跳过
          // **隧道本体**；不能跳过所有 onRoad —— 洞口附近的新园六街、罗隐路
          // 等地面道路一旦把回填整段跳过，就会留下一个几十米宽的低槽，
          // 看起来像地面塌陷（鼎湖山牌坊前隧道就是这个）。
          const hit = this.roads?.sample(nx, nz);
          if (hit?.tunnel) continue;
          // 下沉引道自身的行车道保持挖开后的高度，只回填挡墙外的地形。
          if (hit?.token && this.trenchNearCut.has(hit.token)) continue;
          if (self && hit?.token === self) continue;
          // 回填目标必须是**自然地面**。groundAt 是“路面走廊下压”后的地面场，
          // 下沉引道自己的路床就压在里面（实测洞口两侧 20~40m 都是 -1.2），
          // 拿它当目标等于原样留着那个坑 —— 鼎湖山牌坊前隧道就是这样。
          // 只有真的铺着地面道路的点才压到该路的路床以下，避免回填把路面埋掉。
          let g = this.geo.heightAt(nx, nz) - 0.03;
          const road = this.roads?.sample(nx, nz, g);
          const onGround = !!road?.onRoad && !road.tunnel && !road.bridge;
          if (onGround) {
            const half = Math.max(0.5, road.width / 2);
            const q = Math.min(1, road.dist / half);
            const bed = road.y - ROAD_LIFT + q * q * 0.035;
            if (bed - 0.02 < g) g = bed - 0.02;
          } else if (this.nearTrench(nx, nz, 1.25 + (step > 1.5 ? step * 0.6 : 0.1))) {
            // 不在任何地面道路上，但还落在某条下沉引道的开挖带里：不能按原地形抬
            // 回去。双幅引道中间的窄条、挡墙外一格之内都可能属于另一幅的槽，
            // 抬回去会把路面边缘埋掉（实测 5m 块上北引道东侧 5.3m 处被抬到 2.7m）；
            // 反过来压得太宽又会在墙外留一条深槽，所以只在「非道路」点上跳过。
            continue;
          }
          // 墙外只留 0.25m 可见压顶，随后接回原地形：留 2m 会在墙后
          // 形成一条低槽，从洞内看墙顶外侧是一条蓝色天空缝；抬到墙顶
          // 又会把挡墙整个埋掉。0.25m 既能压住墙脚黑缝，也不漏天。
          const berm = g - 0.25;
          const want = berm + (g - berm) * smoothstep(sh, Math.max(reach, sh + 1), lat);
          if (hs[kk] < want) hs[kk] = want;
        }
      }
    };
    for (const t of this.roads.tokens) {
      if (!t.u || t.p.length < 2 || !t.tunnelKind) continue;
      // 建筑内的车库坡道/设备管廊不在地面开口；其余行人/服务/自行车隧道
      // 仍要挖洞口，不能一律跳过。
      if (this.portalInBuilding(t)) continue;
      if (!isVehicleTunnelClass(t.c) && !this.tunnelConnected.has(t)) continue;
      if (!this.cutIsBuried(t)) continue;
      const isCut = t.tunnelKind === 'cut';
      // 明挖洞口的开挖半径必须比挡墙小：挡墙在 w/2+1.15，开挖只到 w/2+0.6，
      // 墙外保留原地形。旧值 +2.8 会在墙外挖出一条 1.3m 宽、路床深的窄槽，
      // 从广场看就是墙脚一条黑色“坑”。
      const half = t.w / 2 + (t.tunnelKind === 'mountain' ? 2.6 : isCut ? 0.6 : 2.8);
      const blendMul = t.tunnelKind === 'mountain' ? 1.1 : isCut ? 0.25 : 2;
      const spans: [number, number][] = [];
      const internal = t.portalInternal || [false, false];
      if (t.tunnelKind === 'cut') {
        if (!internal[0]) spans.push([0, t.portalA || 0]);
        if (!internal[1]) spans.push([t.portalB || t.d, t.d]);
      } else {
        // 山岭隧道洞口只切一个 12m 的洞门缺口。旧写法 26m 长 + 53m 半径过渡
        // （=== 106m 宽的大平台）会把整段山脚削平：洞口外一片平地，衬砌箱体
        // 悬在平地上方，广佛肇对向幅洞口就是这么来的。缺口收窄后山体在洞门
        // 后面就立起来，衬砌自然被埋回去。
        if (!internal[0]) spans.push([0, Math.min(t.d, 12)]);
        if (!internal[1]) spans.push([Math.max(0, t.d - 12), t.d]);
      }
      // 洞口槽：所有隧道都需要把洞门从地形里“切”出来，否则洞门会被山体埋住。
      const a = t.portalA ?? 0;
      const b = t.portalB ?? t.d;
      if (!internal[0]) spans.push([Math.max(0, a - 8), Math.min(t.d, a + 4)]);
      if (!internal[1]) spans.push([Math.max(0, b - 4), Math.min(t.d, b + 8)]);
      for (const [s0, s1] of spans) {
        if (s1 <= s0) continue;
        for (let s = s0; s <= s1 + 0.01; s += 3.5) {
          const ss = Math.min(s, s1);
          const [x, z] = this.roads.pointAtDist(t, ss);
          const [xa, za] = this.roads.pointAtDist(t, Math.max(0, ss - 1));
          const [xb, zb] = this.roads.pointAtDist(t, Math.min(t.d, ss + 1));
          let tx = xb - xa;
          let tz = zb - za;
          const tl = Math.hypot(tx, tz) || 1;
          tx /= tl;
          tz /= tl;
          const e = this.roads.elevAtDist(t, ss);
          const y = e - 0.12;
          lower(x, z, y, half, t.clearance || 5.6, blendMul);
          if (t.tunnelKind === 'cut') {
            restoreOutside(x, z, tx, tz, t.w / 2 + 1.25, t.w / 2 + 30, t);
          }
        }
      }
      // 明挖暗埋段：沿**整段洞身**只做墙外回填（挖洞不在这里做，洞身由遮罩处理）。
      // 洞顶以上的地形本来就是原地形，但洞口往里 20~40m 常被引道的 20m 路床光晕
      // 压成一条与路床同高的低槽，箱体两侧就成了“悬空”的深沟（鼎湖山牌坊前隧道）。
      if (isCut && b - a > 8) {
        for (let s = a; s <= b + 0.01; s += 3.5) {
          const ss = Math.min(s, b);
          const [x, z] = this.roads.pointAtDist(t, ss);
          const [xa, za] = this.roads.pointAtDist(t, Math.max(0, ss - 1));
          const [xb, zb] = this.roads.pointAtDist(t, Math.min(t.d, ss + 1));
          let tx = xb - xa;
          let tz = zb - za;
          const tl = Math.hypot(tx, tz) || 1;
          restoreOutside(x, z, tx / tl, tz / tl, t.w / 2 + 1.25, t.w / 2 + 30, t);
        }
      }
      // 暗埋段不再用几何挖沟：由近景材质的隧道遮罩按洞顶标高 discard 掉地形片元，
      // 这样既不会留下 16m 网格的土三角，也不会把整段山体挖成一条大沟。
    }

    // 下沉引道（普通道路 token，带 trench 数组）两侧同样有挡墙。
    // 它们不是 tunnel token，上面的隧道循环管不到；不恢复墙外地面，
    // 1m 块会继承 buildRoadTop 的 20m 路床低地，墙脚还是一条黑槽。
    // 注意：这些引道不能走 buildRoadTop 的 20m 宽走廊下压（见下方标记），
    // 否则会在洞口附近形成一个几十米宽、和路面同高的低槽，看起来像地面塌陷。
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (t.u || t.p.length < 2) continue;
        if (!this.trenchNearCut.has(t) && !this.sunkenApproach.has(t)) continue;
        for (let s = 0; s <= t.d + 0.01; s += 3.5) {
          const ss = Math.min(s, t.d);
          const [x, z] = this.roads.pointAtDist(t, ss);
          const [xa, za] = this.roads.pointAtDist(t, Math.max(0, ss - 1));
          const [xb, zb] = this.roads.pointAtDist(t, Math.min(t.d, ss + 1));
          let tx = xb - xa;
          let tz = zb - za;
          const tl = Math.hypot(tx, tz) || 1;
          tx /= tl;
          tz /= tl;
          const e = this.roads.elevAtDist(t, ss);
          // 先用窄半径把引道本身挖出来，再把挡墙外抬回原地形。
          // 20m 底图一格是 20m，靠 roadTop 的 3×3 邻域只能挖出 60m 宽的大坑。
          lower(x, z, e - 0.12, t.w / 2 + 0.6, 1.0, 0.25);
          restoreOutside(x, z, tx, tz, t.w / 2 + 1.25, t.w / 2 + 42, t);
        }
      }
    }

    // 洞口楼梯（接在隧道洞口 6m 内的 steps）：沿梯段挖一条与楼梯同宽的窄槽。
    // 这些 token 已从 buildRoadTop / carveRoads 摘出（elev 是梯段标高，不是地面），
    // 不挖槽就整段埋在地形里。只在 1m 块上挖：5m/20m 块的 blend 会被放大成
    // 10~20m 的大坑，而楼梯本身只有 2m 宽 —— 覆盖由 collectZones 的
    // `tunnel-step` 1m 块保证。
    if (this.roads && step <= 1.5) {
      for (const t of this.roads.tokens) {
        if (t.c !== 'steps' || t.u || t.p.length < 2) continue;
        if (!this.stepAtPortal.has(t)) continue;
        for (let s = 0; s <= t.d + 0.01; s += 3.5) {
          const ss = Math.min(s, t.d);
          const [x, z] = this.roads.pointAtDist(t, ss);
          const e = this.roads.elevAtDist(t, ss);
          // 槽底贴梯段；blend 6m → 槽宽 3.2m、两侧各 6m 缓坡接回自然地面。
          lower(x, z, e - 0.12, t.w / 2 + 0.6, 1.0, 6);
        }
      }
    }
  }

  private buildFar() {
    const bounds = this.geo.bounds;
    const nx = 384;
    const nz = 432;
    const gw = nx + 1;
    const gh = nz + 1;
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const dx = (bounds.maxX - bounds.minX) / nx;
    const dz = (bounds.maxZ - bounds.minZ) / nz;
    const hs = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        hs[j * gw + i] = this.geo.heightAt(bounds.minX + i * dx, bounds.minZ + j * dz) - 0.22;
      }
    }
    this.clearRoadPokes(hs, gw, gh, dx, dz);
    // 远景网格 70m 一格，单个三角形就能从环道中间顶出来一大块土（俯拍是一条黑带）。
    // 环岛附近的远景顶点一律压到环道面以下，这块区域由近景网格负责。
    if (this.roads) {
      for (const rb of this.roads.roundabouts) {
        const outer = rb.r + rb.w / 2;
        const reach = outer + 30;
        const i0 = Math.max(0, Math.floor((rb.x - reach - bounds.minX) / dx));
        const i1 = Math.min(gw - 1, Math.ceil((rb.x + reach - bounds.minX) / dx));
        const j0 = Math.max(0, Math.floor((rb.z - reach - bounds.minZ) / dz));
        const j1 = Math.min(gh - 1, Math.ceil((rb.z + reach - bounds.minZ) / dz));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const x = bounds.minX + i * dx;
            const z = bounds.minZ + j * dz;
            if (Math.hypot(x - rb.x, z - rb.z) > reach) continue;
            const k = j * gw + i;
            const cap = rb.y - 0.3;
            if (hs[k] > cap) hs[k] = cap;
          }
        }
      }
    }
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        const x = bounds.minX + i * dx;
        const z = bounds.minZ + j * dz;
        pos.push(x, hs[j * gw + i], z);
        uv.push(x / 26, z / 26);
        const c = this.colorAt(x, z, this.geo.heightAt(x, z));
        col.push(c[0], c[1], c[2]);
      }
    }
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = j * gw + i;
        const bb = a + 1;
        const c = a + gw;
        const d = c + 1;
        idx.push(a, c, bb, bb, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    if (this.far) {
      this.far.geometry.dispose();
      this.far.geometry = g;
    } else {
      this.far = new THREE.Mesh(g, this.farMat);
      this.far.receiveShadow = true;
      this.far.renderOrder = 0;
      this.group.add(this.far);
    }
  }

  setRoads(roads: RoadNetwork) {
    this.roads = roads;
    this.markTunnelConnections();
    this.markStepAtPortal();
    this.markSunkenApproaches();
    this.markTrenchNearCut();
    // 路网标高（已平滑）确定后，重建路基栅格与远景，避免远景按旧 DEM 标高戳穿路面
    this.buildRoadTop();
    this.buildFar();
    // nearCenter 初始是 1e9：此时还没有玩家位置，先不生成一张远在世界外的近景。
    // 第一帧 World.update() 会按玩家位置调用 buildNear。
    if (this.nearCenter.x < 1e8) this.buildNear(this.nearCenter.x, this.nearCenter.y);
  }

  /** 把绝对坐标矩形扩到指定网格（以 geo.bounds.min 为原点）。 */
  private snapRect(r: TerrainRect, grid: number): TerrainRect {
    const b = this.geo.bounds;
    const x0 = b.minX + Math.floor((r.x0 - b.minX) / grid) * grid;
    const x1 = b.minX + Math.ceil((r.x1 - b.minX) / grid) * grid;
    const z0 = b.minZ + Math.floor((r.z0 - b.minZ) / grid) * grid;
    const z1 = b.minZ + Math.ceil((r.z1 - b.minZ) / grid) * grid;
    return { x0, z0, x1, z1 };
  }

  private clipRect(r: TerrainRect, box: TerrainRect): TerrainRect | null {
    const x0 = Math.max(r.x0, box.x0);
    const z0 = Math.max(r.z0, box.z0);
    const x1 = Math.min(r.x1, box.x1);
    const z1 = Math.min(r.z1, box.z1);
    return x1 > x0 + 1e-6 && z1 > z0 + 1e-6 ? { x0, z0, x1, z1 } : null;
  }

  /** 合并相互重叠的 1m 区域，避免同一块地形被画两遍。 */
  private mergeZones(zones: TerrainZone[]): TerrainZone[] {
    const out = zones.slice();
    let changed = true;
    let guard = 0;
    // 全图烘焙时 1m 区域可能超过 400 块；原来的 64 次上限会留下完全重叠的块。
    while (changed && guard++ < Math.max(256, zones.length * 4)) {
      changed = false;
      outer: for (let i = 0; i < out.length; i++) {
        for (let j = i + 1; j < out.length; j++) {
          if (out[i].step !== out[j].step) continue;
          if (!rectsOverlap(out[i], out[j])) continue;
          out[i] = {
            x0: Math.min(out[i].x0, out[j].x0),
            z0: Math.min(out[i].z0, out[j].z0),
            x1: Math.max(out[i].x1, out[j].x1),
            z1: Math.max(out[i].z1, out[j].z1),
            step: out[i].step,
            tag: out[i].tag,
          };
          out.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
    return out;
  }

  /** 1m 长条（隧道洞身）切成 300m 以内的块，避免单块顶点过多。 */
  private splitZone(z: TerrainZone, maxSize: number): TerrainZone[] {
    if (z.x1 - z.x0 <= maxSize && z.z1 - z.z0 <= maxSize) return [z];
    const out: TerrainZone[] = [];
    for (let x = z.x0; x < z.x1 - 0.01; x += maxSize) {
      for (let zz = z.z0; zz < z.z1 - 0.01; zz += maxSize) {
        out.push({
          x0: x,
          z0: zz,
          x1: Math.min(z.x1, x + maxSize),
          z1: Math.min(z.z1, zz + maxSize),
          step: z.step,
          tag: z.tag,
        });
      }
    }
    return out;
  }

  /**
   * 当前近景框内实际需要的高精度区域。
   * - 5m：端州 / 鼎湖城区
   * - 1m：牌坊、大冲、山岭隧道洞口、明挖/下沉隧道整条洞身两侧
   */
  private collectZones(x0: number, z0: number, size: number) {
    const near = { x0, z0, x1: x0 + size, z1: z0 + size };
    const zones: TerrainZone[] = [];
    for (const r of URBAN_5M) {
      if (rectsOverlap(near, r)) zones.push({ ...r, step: 5, tag: 'urban' });
    }
    for (const r of KEY_1M) {
      if (rectsOverlap(near, r)) zones.push({ ...r, step: 1, tag: 'key' });
    }
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (!t.u || !t.tunnelKind || t.p.length < 2) continue;
        if (this.portalInBuilding(t)) continue;
        if (!isVehicleTunnelClass(t.c) && !this.tunnelConnected.has(t)) continue;
        const vehicle = isVehicleTunnelClass(t.c);
        const mountain = t.tunnelKind === 'mountain';
        // 车行明挖 / 下沉：整条洞身两侧都要 1m，不能只做洞口。
        // 行人/服务隧道只补洞口 50m 块，避免 621m 的慢行道也铺一张 1m 大网。
        if (!mountain && vehicle) {
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (const p of t.p) {
            if (p[0] < minX) minX = p[0];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] < minZ) minZ = p[1];
            if (p[1] > maxZ) maxZ = p[1];
          }
          const pad = t.w / 2 + 18;
          const body = { x0: minX - pad, z0: minZ - pad, x1: maxX + pad, z1: maxZ + pad };
          if (rectsOverlap(near, body)) zones.push({ ...body, step: 1, tag: 'tunnel-body' });
        }
        // 洞口：山岭只做洞口；明挖也补一块，覆盖洞门外引道。
        const a = t.portalA ?? 0;
        const b = t.portalB ?? t.d;
        const internal = t.portalInternal || [false, false];
        const ends: number[] = [];
        if (!internal[0]) ends.push(a);
        if (!internal[1] && Math.abs(b - a) > 0.5) ends.push(b);
        for (const s of ends) {
          const [px, pz] = this.roads.pointAtDist(t, s);
          const portal = { x0: px - 50, z0: pz - 50, x1: px + 50, z1: pz + 50 };
          if (rectsOverlap(near, portal)) zones.push({ ...portal, step: 1, tag: 'tunnel-portal' });
        }
      }
      // 洞口楼梯：沿 token bbox 铺 1m 块。楼梯只有 2m 宽，5m/20m 块上的
      // blend 会把窄槽放大成 10~20m 的大坑，必须由 1m 块接管。
      for (const t of this.roads.tokens) {
        if (!this.stepAtPortal.has(t) || t.p.length < 2) continue;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const p of t.p) {
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[1] < minZ) minZ = p[1];
          if (p[1] > maxZ) maxZ = p[1];
        }
        const pad = 30;
        const rect = { x0: minX - pad, z0: minZ - pad, x1: maxX + pad, z1: maxZ + pad };
        if (rectsOverlap(near, rect)) zones.push({ ...rect, step: 1, tag: 'tunnel-step' });
      }
    }
    // 1m 区域先按 20m 网格对齐，再合并、切块：切块边界必须正好落在
    // 20m 格线上，否则每块各自 snap 会互相重叠 20m，地形被画两遍。
    const aligned = zones.map((z) => ({ ...this.snapRect(z, 20), step: z.step, tag: z.tag }));
    const merged = this.mergeZones(aligned);
    const finalZones: TerrainZone[] = [];
    for (const z of merged) {
      const pieces = z.step === 1 ? this.splitZone(z, 300) : [z];
      for (const p of pieces) {
        if (rectsOverlap(near, p)) finalZones.push(p);
      }
    }
    finalZones.sort((a, b) => a.step - b.step);
    this.activeZones = finalZones;
  }

  /** 全图需要落盘的 5m/1m 区域，按 manifest 的固定分块尺寸切开。 */
  private allBakeZones(): TerrainZone[] {
    const out5: TerrainZone[] = [];
    for (const r of URBAN_5M) {
      const z: TerrainZone = { ...this.snapRect(r, 20), step: 5, tag: 'urban' };
      out5.push(...this.splitZone(z, 600));
    }
    const one: TerrainZone[] = [];
    for (const r of KEY_1M) one.push({ ...this.snapRect(r, 20), step: 1, tag: 'key' });
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (!t.u || !t.tunnelKind || t.p.length < 2) continue;
        if (this.portalInBuilding(t)) continue;
        if (!isVehicleTunnelClass(t.c) && !this.tunnelConnected.has(t)) continue;
        const vehicle = isVehicleTunnelClass(t.c);
        const mountain = t.tunnelKind === 'mountain';
        if (!mountain && vehicle) {
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (const p of t.p) {
            if (p[0] < minX) minX = p[0];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] < minZ) minZ = p[1];
            if (p[1] > maxZ) maxZ = p[1];
          }
          const pad = t.w / 2 + 18;
          one.push({ x0: minX - pad, z0: minZ - pad, x1: maxX + pad, z1: maxZ + pad, step: 1, tag: 'tunnel-body' });
        }
        const a = t.portalA ?? 0;
        const b = t.portalB ?? t.d;
        const internal = t.portalInternal || [false, false];
        const ends: number[] = [];
        if (!internal[0]) ends.push(a);
        if (!internal[1] && Math.abs(b - a) > 0.5) ends.push(b);
        for (const s of ends) {
          const [px, pz] = this.roads.pointAtDist(t, s);
          one.push({ x0: px - 50, z0: pz - 50, x1: px + 50, z1: pz + 50, step: 1, tag: 'tunnel-portal' });
        }
      }
      // 洞口楼梯：与 collectZones 同步，保证烘焙包里有 1m 窄槽块。
      for (const t of this.roads.tokens) {
        if (!this.stepAtPortal.has(t) || t.p.length < 2) continue;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const p of t.p) {
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[1] < minZ) minZ = p[1];
          if (p[1] > maxZ) maxZ = p[1];
        }
        const pad = 30;
        one.push({ x0: minX - pad, z0: minZ - pad, x1: maxX + pad, z1: maxZ + pad, step: 1, tag: 'tunnel-step' });
      }
    }
    const merged = this.mergeZones(one.map((z) => ({ ...this.snapRect(z, 20), step: 1, tag: z.tag })));
    const out1: TerrainZone[] = [];
    for (const z of merged) out1.push(...this.splitZone(z, 300));
    return [...out5, ...out1];
  }

  /**
   * 生成一套可直接分发的 5m/1m 瓦片。写文件由调用方负责：
   * 页面端只算出 base64，Node 工具负责落盘和写 manifest。
   */
  async exportTileSet(writeTile: (file: string, base64: string) => Promise<void>): Promise<TerrainTileManifest> {
    if (!this.roads) throw new Error('exportTileSet 必须在 setRoads 之后调用');
    const scale = 0.1;
    const zones = this.allBakeZones();
    const manifest: TerrainTileManifest = {
      version: 1,
      generated: new Date().toISOString(),
      format: 'int16-le',
      heightScale: scale,
      heightOffset: 0,
      bounds: {
        minX: this.geo.bounds.minX,
        minZ: this.geo.bounds.minZ,
        maxX: this.geo.bounds.maxX,
        maxZ: this.geo.bounds.maxZ,
      },
      base: {
        step: this.geo.meta.step,
        file: '../dem.bin',
        width: this.geo.meta.width,
        height: this.geo.meta.height,
        scale: this.geo.meta.scale ?? 0.1,
        min: this.geo.meta.min,
        max: this.geo.meta.max,
      },
      tiles: [],
    };
    const toB64 = (bytes: Uint8Array) => {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
      }
      return btoa(s);
    };
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const { hs, min, max } = this.bakeTileHeights(z.x0, z.z0, z.x1, z.z1, z.step);
      const raw = new Uint8Array(hs.length * 2);
      const dv = new DataView(raw.buffer);
      for (let k = 0; k < hs.length; k++) {
        const v = Math.max(-32768, Math.min(32767, Math.round((hs[k] - manifest.heightOffset) / scale)));
        dv.setInt16(k * 2, v, true);
      }
      const file = tilePath(z.step, z.x0, z.z0);
      const meta: TerrainTileMeta = {
        id: tileId(z.step, z.x0, z.z0),
        step: z.step,
        x0: z.x0,
        z0: z.z0,
        x1: z.x1,
        z1: z.z1,
        nx: Math.round((z.x1 - z.x0) / z.step),
        nz: Math.round((z.z1 - z.z0) / z.step),
        file,
        bytes: raw.byteLength,
        min,
        max,
      };
      manifest.tiles.push(meta);
      await writeTile(file, toB64(raw));
      if (i === 0 || (i + 1) % 20 === 0 || i === zones.length - 1) {
        console.info(`[terrain-bake] ${i + 1}/${zones.length} ${file}`);
      }
    }
    manifest.tiles.sort((a, b) => a.step - b.step || a.x0 - b.x0 || a.z0 - b.z0);
    return manifest;
  }

  /** 烘焙单块时外扩 80m 作为 halo，保证块边界处的 smoothing 与相邻块一致。 */
  private bakeTileHeights(x0: number, z0: number, x1: number, z1: number, step: 1 | 5 | 20) {
    const halo = 80;
    const sx0 = x0 - halo;
    const sz0 = z0 - halo;
    const sx1 = x1 + halo;
    const sz1 = z1 + halo;
    const nx = Math.round((sx1 - sx0) / step);
    const nz = Math.round((sz1 - sz0) / step);
    const gw = nx + 1;
    const hs = new Float32Array(gw * (nz + 1));
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) hs[j * gw + i] = this.nodeHeight(sx0 + i * step, sz0 + j * step);
    }
    this.flattenRoundabouts(hs, sx0, sz0, step, nx, nz, gw);
    // 路床外侧的竖直切方先摊成 1:1 边坡，再挖隧道洞口 —— 洞口断面必须是设计形状，
    // 不能被边坡松弛改宽。
    this.relaxRoadCutSlopes(hs, sx0, sz0, step, nx, nz, gw);
    this.carveTunnelOpenings(hs, sx0, sz0, step, nx, nz, gw);
    const ox = Math.round((x0 - sx0) / step);
    const oz = Math.round((z0 - sz0) / step);
    const onx = Math.round((x1 - x0) / step);
    const onz = Math.round((z1 - z0) / step);
    const out = new Float32Array((onx + 1) * (onz + 1));
    let min = Infinity;
    let max = -Infinity;
    for (let j = 0; j <= onz; j++) {
      for (let i = 0; i <= onx; i++) {
        const v = hs[(oz + j) * gw + ox + i];
        out[j * (onx + 1) + i] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return { hs: out, min, max };
  }

  private buildNear(cx: number, cz: number) {    if (!Number.isFinite(cx) || !Number.isFinite(cz) || Math.abs(cx) > 1e7 || Math.abs(cz) > 1e7) return;
    const baseStep: 20 = 20;
    const n = Math.ceil(this.nearSize / baseStep);
    const size = n * baseStep;
    const b = this.geo.bounds;
    // 对齐到 20m 底图节点；所有 5m/1m 区域也按 20m 对齐，保证挖洞边界能对上。
    const x0 = b.minX + Math.round((cx - size / 2 - b.minX) / baseStep) * baseStep;
    const z0 = b.minZ + Math.round((cz - size / 2 - b.minZ) / baseStep) * baseStep;
    this.updateTunnelMask(x0, z0, size);
    const box = { x0, z0, x1: x0 + size, z1: z0 + size };

    // 清掉上一帧近景瓦片，材质/纹理共享，不 dispose material。
    for (const tile of this.nearTiles) {
      this.nearGroup.remove(tile.mesh);
      tile.mesh.geometry.dispose();
    }
    this.nearTiles = [];

    // 先算出本帧真正会生成的 5m/1m 块，底网只在这些块下面挖洞。
    // 不能按 activeZones 的整块挖：5m 块只做玩家周围 800m，远处仍要 20m 兜底。
    const detail5 = {
      x0: cx - 800,
      z0: cz - 800,
      x1: cx + 800,
      z1: cz + 800,
    };
    const detail1 = {
      x0: cx - 600,
      z0: cz - 600,
      x1: cx + 600,
      z1: cz + 600,
    };
    let p5: TerrainZone[];
    let p1: TerrainZone[];
    if (this.tileSet) {
      // 离线瓦片已经带最终高度，直接取块；不再调 nodeHeight / carve。
      p5 = this.tileSet.zonesFor(5, detail5, box);
      p1 = this.tileSet.zonesFor(1, detail1, box);
    } else {
      this.collectZones(x0, z0, size);
      p5 = [];
      for (const z of this.activeZones) {
        if (z.step !== 5) continue;
        const a = this.clipRect(z, detail5);
        if (!a) continue;
        const r = this.clipRect(a, box);
        if (r) p5.push({ ...this.snapRect(r, baseStep), step: 5, tag: z.tag });
      }
      p1 = [];
      for (const z of this.activeZones) {
        if (z.step !== 1) continue;
        const a = this.clipRect(z, detail1);
        if (!a) continue;
        const r = this.clipRect(a, box);
        if (r) p1.push({ ...this.snapRect(r, baseStep), step: 1, tag: z.tag });
      }
    }
    const baseHoles = [...p5, ...p1];
    const base = this.buildTile(x0, z0, x0 + size, z0 + size, baseStep, baseHoles, false);
    if (base) this.nearTiles.push(base);

    // 5m 城区块：1m 区域内不生成 5m 三角形。
    for (const r of p5) {
      const holes = p1.filter((k) => rectsOverlap(k, r));
      const tile = this.buildTile(r.x0, r.z0, r.x1, r.z1, 5, holes, true, r.hs);
      if (tile) this.nearTiles.push(tile);
    }

    // 1m 重点块 / 隧道洞口 / 明挖洞身。
    for (const r of p1) {
      const tile = this.buildTile(r.x0, r.z0, r.x1, r.z1, 1, [], true, r.hs);
      if (tile) this.nearTiles.push(tile);
    }

    this.nearTiles.sort((a, b) => a.step - b.step);
    this.nearCenter.set(x0 + size / 2, z0 + size / 2);
    this.updateNearCut();
  }

  /**
   * 生成一块地形网格。holes 是已经按本块 step 对齐的矩形：
   * 方块中心落在 holes 内的 quad 不生成，由更高精度块补上。
   */
  private buildTile(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    step: 1 | 5 | 20,
    holes: TerrainRect[],
    skirt: boolean,
    baked?: Float32Array
  ): TerrainTile | null {
    const nx = Math.round((x1 - x0) / step);
    const nz = Math.round((z1 - z0) / step);
    if (nx < 1 || nz < 1) return null;
    const gw = nx + 1;
    const gh = nz + 1;
    let hs: Float32Array;
    if (baked) {
      if (baked.length !== gw * gh) return null;
      hs = baked;
    } else {
      // 与离线瓦片走同一条采样路径（含 80m halo）：边坡松弛、环岛平台、洞口开挖
      // 都需要块外上下文，否则相邻块在接缝处会算出不同的坡度。
      hs = this.bakeTileHeights(x0, z0, x1, z1, step).hs;
    }

    const pos = new Float32Array(gw * gh * 3);
    const uv = new Float32Array(gw * gh * 2);
    const col = new Float32Array(gw * gh * 3);
    const b = this.geo.bounds;
    const mw = this.geo.meta.width;
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        const x = x0 + i * step;
        const z = z0 + j * step;
        const k = j * gw + i;
        pos[k * 3] = x;
        pos[k * 3 + 1] = hs[k];
        pos[k * 3 + 2] = z;
        uv[k * 2] = x / 6;
        uv[k * 2 + 1] = z / 6;
        // 颜色按 20m DEM 节点缓存：颜色是低频信息，1m 顶点共享同一格颜色即可。
        const ni = Math.round((x - b.minX) / this.step);
        const nj = Math.round((z - b.minZ) / this.step);
        const key = nj * mw + ni;
        let c = this.colorCache.get(key);
        if (!c) {
          c = this.colorAt(x, z, hs[k]);
          this.colorCache.set(key, c);
          if (this.colorCache.size > 400000) this.colorCache.clear();
        }
        col[k * 3] = c[0];
        col[k * 3 + 1] = c[1];
        col[k * 3 + 2] = c[2];
      }
    }
    const idx = new Uint32Array(nx * nz * 6);
    let ic = 0;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const cx = x0 + (i + 0.5) * step;
        const cz = z0 + (j + 0.5) * step;
        let hole = false;
        for (const h of holes) {
          if (cx > h.x0 && cx < h.x1 && cz > h.z0 && cz < h.z1) { hole = true; break; }
        }
        if (hole) continue;
        const a = j * gw + i;
        const bb = a + 1;
        const c = a + gw;
        const d = c + 1;
        idx[ic++] = a; idx[ic++] = c; idx[ic++] = bb;
        idx[ic++] = bb; idx[ic++] = c; idx[ic++] = d;
      }
    }
    if (!ic) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx.subarray(0, ic), 1));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.mat);
    mesh.name = `terrain-near-${step}m`;
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    this.nearGroup.add(mesh);
    const tile: TerrainTile = { x0, z0, x1, z1, step, nx, nz, hs, mesh };
    if (skirt) this.addTileSkirt(tile);
    return tile;
  }

  /** 高精度块外沿向下垂一圈裙边，盖住与粗网格之间的 T 形接缝。 */
  private addTileSkirt(tile: TerrainTile) {
    const { x0, z0, x1, z1, step, nx, nz, hs } = tile;
    const gw = nx + 1;
    const pos: number[] = [];
    const col: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const top = (i: number, j: number) => hs[j * gw + i];
    const push = (x: number, y: number, z: number) => {
      const v = pos.length / 3;
      pos.push(x, y, z);
      uv.push(x / 6, z / 6);
      const c = this.colorAt(x, z, y);
      col.push(c[0] * 0.92, c[1] * 0.92, c[2] * 0.92);
      return v;
    };
    const edge = (ax: number, az: number, ay: number, bx: number, bz: number, by: number) => {
      const a = push(ax, ay, az);
      const b = push(bx, by, bz);
      const c = push(bx, by - TILE_SKIRT, bz);
      const d = push(ax, ay - TILE_SKIRT, az);
      idx.push(a, c, b, a, d, c);
    };
    // 上/下边（j=0 / j=nz）
    for (let i = 0; i < nx; i++) {
      edge(x0 + i * step, z0, top(i, 0), x0 + (i + 1) * step, z0, top(i + 1, 0));
      edge(x0 + (i + 1) * step, z1, top(i + 1, nz), x0 + i * step, z1, top(i, nz));
    }
    // 左/右边（i=0 / i=nx）
    for (let j = 0; j < nz; j++) {
      edge(x0, z0 + (j + 1) * step, top(0, j + 1), x0, z0 + j * step, top(0, j));
      edge(x1, z0 + j * step, top(nx, j), x1, z0 + (j + 1) * step, top(nx, j + 1));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, this.skirtMat);
    mesh.name = 'terrain-skirt';
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    tile.mesh.add(mesh);
  }


  /** 让远景的挖洞跟随近景块（uniform 驱动，不需要重建几何） */
  private updateNearCut() {
    this.nearCutHalf.value = this.nearSize / 2;
  }

  /** 近景单个节点的高度（与 heightAt 的三角插值共用同一套节点规则）。 */
  private nodeHeight(x: number, z: number) {
    let h = this.geo.groundAt(x, z) - 0.03;
    const rt = this.roadTopNear(x, z);
    if (rt < Infinity) {
      const cap = rt - 0.02;
      if (this.isRoadNode(x, z)) {
        // 路基格点钉死在本格的路面标高：不能被相邻更低的那幅拖下去（悬空路面）。
        const own = this.roadTopAt(x, z);
        if (own < Infinity) h = own - 0.02;
        else if (h > cap) h = cap;
      } else if (h > cap) h = cap;
    }
    return h;
  }

  /**
   * 玩家眼睛看到的那个地面高度（车辆/交通/相机贴地都用它）。
   *
   * 优先读当前近景最高精度瓦片的 `hs`，和渲染三角网完全同一套节点；
   * 没有高精度瓦片时退回 20m 底图。这样 5m/1m 块不会出现“画面更细、
   * 轮胎还踩 20m”的错位。
   */
  heightAt(x: number, z: number): number {
    for (const tile of this.nearTiles) {
      if (!rectContains(tile, x, z)) continue;
      return this.sampleTile(tile, x, z);
    }
    return this.baseHeightAt(x, z);
  }

  private sampleTile(tile: TerrainTile, x: number, z: number) {
    const { x0, z0, step, nx, nz, hs } = tile;
    const fx = clamp((x - x0) / step, 0, nx);
    const fz = clamp((z - z0) / step, 0, nz);
    const i = Math.min(nx - 1, Math.floor(fx));
    const j = Math.min(nz - 1, Math.floor(fz));
    const tx = clamp(fx - i, 0, 1);
    const tz = clamp(fz - j, 0, 1);
    const gw = nx + 1;
    const ha = hs[j * gw + i];
    const hb = hs[j * gw + i + 1];
    const hc = hs[(j + 1) * gw + i];
    const hd = hs[(j + 1) * gw + i + 1];
    if (tx + tz <= 1) return ha * (1 - tx - tz) + hb * tx + hc * tz;
    return hd * (tx + tz - 1) + hb * (1 - tz) + hc * (1 - tx);
  }

  /** 没有近景瓦片时的 20m 兜底（远处/加载前）。 */
  private baseHeightAt(x: number, z: number): number {
    const step = this.step;
    const b = this.geo.bounds;
    const fx = (x - b.minX) / step;
    const fz = (z - b.minZ) / step;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = clamp(fx - i, 0, 1);
    const tz = clamp(fz - j, 0, 1);
    const x0 = b.minX + i * step;
    const z0 = b.minZ + j * step;
    const ha = this.nodeHeight(x0, z0);
    const hb = this.nodeHeight(x0 + step, z0);
    const hc = this.nodeHeight(x0, z0 + step);
    // 与 buildTile 相同：(a,c,b) 覆盖 tx+tz<=1，其余由 (b,c,d) 覆盖。
    if (tx + tz <= 1) return ha * (1 - tx - tz) + hb * tx + hc * tz;
    const hd = this.nodeHeight(x0 + step, z0 + step);
    return hd * (tx + tz - 1) + hb * (1 - tz) + hc * (1 - tx);
  }

  update(px: number, pz: number) {
    if (this.nearCenter.distanceTo(new THREE.Vector2(px, pz)) > 160) {
      const snap = this.step;
      this.buildNear(Math.round(px / snap) * snap, Math.round(pz / snap) * snap);
    }
  }

  setQuality(level: 'low' | 'medium' | 'high') {
    if (level === this.quality) return;
    this.quality = level;
    this.nearSize = level === 'low' ? 2400 : level === 'high' ? 3200 : 2800;
    const c = this.nearCenter;
    if (c.x < 1e8) this.buildNear(c.x, c.y);
  }
}
