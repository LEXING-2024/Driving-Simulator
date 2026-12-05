import * as THREE from 'three';
import { Geo } from '../geo';
import { LANDMARK_KEEPOUT, WALL_ROADS } from '../Landmarks';
import { MeshBuilder } from '../geom';
import type { BuildingDef } from '../types';
import type { ChunkRect } from '../road/RoadNetwork';
import { SiteContext, classifyBuilding } from './buildings/style';
import { buildBuilding } from './buildings/archetypes';
import { createBuildingMaterials } from './buildings/materials';
import type { BuildEnv, BuildingItem, Quality, WallKind } from './buildings/types';

/**
 * 建筑总开关。
 * false = 真实 OSM 楼与程序化补建楼都不生成、不渲染、不参与碰撞（碰撞也没意义，
 * 看不见的墙只会让车莫名其妙停住）。
 */
export const RENDER_BUILDINGS = true;

/** 地标占地范围内不生成任何建筑（OSM 楼和程序化补建都跳过）。 */
function inLandmark(x: number, z: number, pad = 0) {
  for (const k of LANDMARK_KEEPOUT) {
    if (Math.hypot(x - k.x, z - k.z) < k.r + pad) return true;
  }
  return false;
}

export interface Box {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  poly: number[][];
}

interface ChunkData {
  rect: ChunkRect;
  cx: number;
  cz: number;
  itemIndex: number[];
  massing: THREE.Group;
  detail: THREE.Group | null;
  detailBuilt: boolean;
}

const DETAIL_DIST: Record<Quality, number> = {
  low: 0,
  medium: 620,
  high: 1200,
};

/**
 * 程序化城市建筑。
 *
 * 分块流负责"哪些楼存在"，本类负责"每栋楼长什么样"：
 *  - `prepare()` 只做分类与碰撞索引（一次 6000 栋，几十毫秒）；
 *  - `buildChunk()` 先出远景体量（纹理墙 + 屋顶 + 女儿墙），保证任何距离都有城市轮廓；
 *  - 玩家接近后 `update()` 再懒生成近景细节（阳台、空调、招牌、屋顶设备），
 *    远离时只隐藏不销毁，回来不用重算。
 *
 * 这样出生点 preload 不会一次生成全图细节，画质档也只影响"近景要不要长出来"，
 * 不会改变碰撞和天际线。
 */
export class Buildings {
  geo: Geo;
  group = new THREE.Group();
  meshes: THREE.Mesh[] = [];
  wallMat!: THREE.MeshStandardMaterial;
  shopMat: THREE.MeshStandardMaterial | null = null;
  roofMat!: THREE.MeshStandardMaterial;
  trimMat!: THREE.MeshStandardMaterial;
  glassMat!: THREE.MeshStandardMaterial;
  metalMat!: THREE.MeshStandardMaterial;
  signMat!: THREE.MeshBasicMaterial;
  foliageMat!: THREE.MeshStandardMaterial;

  quality: Quality = 'medium';
  night = 0;

  private wallMats: Record<WallKind, THREE.MeshStandardMaterial> = {} as Record<WallKind, THREE.MeshStandardMaterial>;
  private grid = new Map<string, number[]>();
  private boxes: Box[] = [];
  private items: BuildingItem[] = [];
  private cell = 60;
  private detailDist = DETAIL_DIST.medium;
  private wallSegs: [number, number, number, number][] = [];
  private lastDetailAt = 0;
  private buildErrors = 0;

  get enabled() {
    return RENDER_BUILDINGS;
  }

  constructor(geo: Geo) {
    this.geo = geo;
    this.group.name = 'buildings';
    if (!RENDER_BUILDINGS) {
      console.info('[buildings] 已关闭：不生成 OSM 楼，也不做程序化补建');
      return;
    }
    this.prepare();
  }

  /** 点到宋城墙中心线的距离是否小于 lim。 */
  private nearWall(x: number, z: number, pad = 0) {
    const lim = 11 + pad;
    for (const [x1, z1, x2, z2] of this.wallSegs) {
      const dx = x2 - x1;
      const dz = z2 - z1;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 1e-6 ? ((x - x1) * dx + (z - z1) * dz) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(x - (x1 + dx * t), z - (z1 + dz * t)) < lim) return true;
    }
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* 材质                                                                */
  /* ------------------------------------------------------------------ */

  private prepareMaterials() {
    const mats = createBuildingMaterials();
    this.wallMats = mats.walls;
    // 兼容旧调用点：默认用住宅立面。
    this.wallMat = mats.walls.res;
    this.shopMat = mats.shop;
    this.roofMat = mats.roof;
    this.trimMat = mats.trim;
    this.glassMat = mats.glass;
    this.metalMat = mats.metal;
    this.signMat = mats.sign;
    this.foliageMat = mats.foliage;
  }

  /* ------------------------------------------------------------------ */
  /* 分类 / 碰撞索引                                                     */
  /* ------------------------------------------------------------------ */

  private prepare() {
    this.prepareMaterials();

    const defs = this.geo.world.buildings as BuildingDef[];
    this.wallSegs = [];
    for (const r of this.geo.world.roads) {
      if (!r.n || !WALL_ROADS.includes(r.n)) continue;
      const p = r.x;
      for (let i = 1; i < p.length; i++) {
        if (p[i - 1][0] < -5250 || p[i - 1][0] > -3650 || p[i][0] < -5250 || p[i][0] > -3650) continue;
        if (p[i - 1][1] < -380 || p[i - 1][1] > 280 || p[i][1] < -380 || p[i][1] > 280) continue;
        this.wallSegs.push([p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]]);
      }
    }

    const site = new SiteContext(this.geo);
    const counts = new Map<string, number>();
    const massingCounts = new Map<string, number>();
    let bi = 0;
    let tall = 0;
    for (const b of defs) {
      const pts = b.p;
      if (pts.length < 3) continue;
      let cx = 0;
      let cz = 0;
      let minH = Infinity;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of pts) {
        cx += p[0];
        cz += p[1];
        minH = Math.min(minH, this.geo.groundAt(p[0], p[1]));
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[1]);
        maxZ = Math.max(maxZ, p[1]);
      }
      cx /= pts.length;
      cz /= pts.length;
      if (inLandmark(cx, cz)) continue;
      if (this.nearWall(cx, cz)) continue;

      const info = site.info(pts);
      const style = classifyBuilding(pts, b.h, b.k, b.r, info, b.u ?? 0);
      const base = minH - 0.25;
      const pad = base + 0.55;
      const top = this.geo.groundAt(cx, cz) + b.h;
      if (top - pad < 1.2) continue;
      const item: BuildingItem = {
        pts,
        base,
        pad,
        top,
        h: b.h,
        area: style.area,
        cx,
        cz,
        minX,
        maxX,
        minZ,
        maxZ,
        k: b.k,
        r: b.r,
        style,
      };
      this.items.push(item);

      const idx = this.boxes.length;
      this.boxes.push({ minX, maxX, minZ, maxZ, poly: pts });
      for (let gx = Math.floor(minX / this.cell); gx <= Math.floor(maxX / this.cell); gx++) {
        for (let gz = Math.floor(minZ / this.cell); gz <= Math.floor(maxZ / this.cell); gz++) {
          const key = `${gx},${gz}`;
          let arr = this.grid.get(key);
          if (!arr) {
            arr = [];
            this.grid.set(key, arr);
          }
          arr.push(idx);
        }
      }
      counts.set(style.arch, (counts.get(style.arch) ?? 0) + 1);
      massingCounts.set(style.massing ?? 'single', (massingCounts.get(style.massing ?? 'single') ?? 0) + 1);
      if (b.h > 40) tall++;
      bi++;
    }
    site.clear();
    console.info(
      `[buildings] ${bi} 栋 / ${counts.size} 种原型 / ${tall} 栋 >40m · ` +
        [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => `${k} ${v}`)
          .join(' · ')
    );
    console.info(
      `[buildings] 体量语法 · ` +
        [...massingCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => `${k} ${v}`)
          .join(' · ')
    );
  }

  /* ------------------------------------------------------------------ */
  /* 分块                                                                */
  /* ------------------------------------------------------------------ */

  private env(level: 0 | 1 | 2): BuildEnv {
    return {
      wall: new MeshBuilder(),
      wallCol: [],
      glass: new MeshBuilder(),
      glassCol: [],
      trim: new MeshBuilder(),
      trimCol: [],
      roof: new MeshBuilder(),
      roofCol: [],
      metal: new MeshBuilder(),
      metalCol: [],
      shop: new MeshBuilder(),
      shopCol: [],
      sign: new MeshBuilder(),
      signCol: [],
      foliage: new MeshBuilder(),
      foliageCol: [],
      level,
    };
  }

  private addMesh(g: THREE.Group, b: MeshBuilder, cols: number[], mat: THREE.Material, name: string, cast: boolean) {
    if (!b.count) return;
    const geo = b.build();
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.receiveShadow = true;
    m.castShadow = cast;
    g.add(m);
  }

  private assembleByWall(items: BuildingItem[], level: 0 | 1 | 2, name: string, cast: boolean) {
    const byKind: Record<WallKind, MeshBuilder> = {
      office: new MeshBuilder(),
      res: new MeshBuilder(),
      old: new MeshBuilder(),
      tile: new MeshBuilder(),
      industrial: new MeshBuilder(),
    };
    const byCol: Record<WallKind, number[]> = { office: [], res: [], old: [], tile: [], industrial: [] };
    const env = this.env(level);
    for (const it of items) {
      const target = byKind[it.style.wall];
      const targetArr = byCol[it.style.wall];
      // 临时把 env.wall 指到本族，buildBuilding 只认 env.wall。
      const prev = env.wall;
      const prevCol = env.wallCol;
      env.wall = target;
      env.wallCol = targetArr;
      try {
        buildBuilding(it, env);
      } catch (e) {
        if (this.buildErrors < 8) {
          console.warn(`[buildings] 原型 ${it.style.arch} 生成失败 @ ${Math.round(it.cx)},${Math.round(it.cz)}`, e);
        }
        this.buildErrors++;
      }
      env.wall = prev;
      env.wallCol = prevCol;
    }
    const g = this.assembleBase(env, name, cast);
    for (const kind of ['office', 'res', 'old', 'tile', 'industrial'] as WallKind[]) {
      this.addMesh(g, byKind[kind], byCol[kind], this.wallMats[kind], `wall-${kind}`, cast);
    }
    return g;
  }

  private assembleBase(env: BuildEnv, name: string, _cast: boolean) {
    const g = new THREE.Group();
    g.name = name;
    this.addMesh(g, env.glass, env.glassCol, this.glassMat, 'glass', false);
    // 线脚/阳台/招牌只做受光，不投影：近景几万个小盒子进 shadow pass 会直接把帧率打穿。
    this.addMesh(g, env.trim, env.trimCol, this.trimMat, 'trim', false);
    this.addMesh(g, env.roof, env.roofCol, this.roofMat, 'roof', false);
    this.addMesh(g, env.metal, env.metalCol, this.metalMat, 'metal', false);
    this.addMesh(g, env.shop, env.shopCol, this.shopMat!, 'shop', false);
    this.addMesh(g, env.sign, env.signCol, this.signMat, 'sign', false);
    this.addMesh(g, env.foliage, env.foliageCol, this.foliageMat, 'foliage', false);
    return g;
  }

  /** 生成一块远景体量；真正的细节等玩家靠近再补。 */
  buildChunk(rect?: ChunkRect): THREE.Group | null {
    if (!RENDER_BUILDINGS) return null;
    const items: BuildingItem[] = [];
    const idxs: number[] = [];
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (rect && (it.maxX < rect.minX - 20 || it.minX > rect.maxX + 20 || it.maxZ < rect.minZ - 20 || it.minZ > rect.maxZ + 20)) continue;
      items.push(it);
      idxs.push(i);
    }
    if (!items.length) return null;
    const massing = this.assembleByWall(items, 0, 'massing', false);
    if (!massing.children.length) return null;
    const g = new THREE.Group();
    g.name = 'building-chunk';
    const cx = rect ? (rect.minX + rect.maxX) / 2 : 0;
    const cz = rect ? (rect.minZ + rect.maxZ) / 2 : 0;
    const data: ChunkData = {
      rect: rect ?? { minX: -1e9, maxX: 1e9, minZ: -1e9, maxZ: 1e9 },
      cx,
      cz,
      itemIndex: idxs,
      massing,
      detail: null,
      detailBuilt: false,
    };
    g.userData.chunk = data;
    g.add(massing);
    return g;
  }

  private buildDetail(g: THREE.Group, data: ChunkData) {
    if (data.detailBuilt || this.quality === 'low') return;
    const items = data.itemIndex.map((i) => this.items[i]);
    // 老城/镇区一个分块常有 400+ 栋，L2 的防盗网/晾衣杆/外挂楼梯会把显存打爆；
    // 高画质也在密集块回落到 L1，稀疏块才用 L2。
    const level: 1 | 2 = this.quality === 'high' && items.length <= 150 ? 2 : 1;
    const t0 = performance.now();
    const detail = this.assembleByWall(items, level, 'detail', true);
    data.detail = detail;
    data.detailBuilt = true;
    if (detail.children.length) g.add(detail);
    this.lastDetailAt = performance.now();
    console.info(
      `[buildings] 近景细节 L${level} @ ${Math.round(data.cx)},${Math.round(data.cz)} · ` +
        `${items.length} 栋 · ${Math.round(performance.now() - t0)}ms`
    );
  }

  /* ------------------------------------------------------------------ */
  /* 每帧                                                                */
  /* ------------------------------------------------------------------ */

  update(px: number, pz: number) {
    if (!RENDER_BUILDINGS) return;
    const dist = this.detailDist;
    for (const o of this.group.children) {
      const data = o.userData.chunk as ChunkData | undefined;
      if (!data) continue;
      const d = Math.hypot(data.cx - px, data.cz - pz);
      const near = dist > 0 && d < dist;
      if (data.detail) data.detail.visible = near;
      data.massing.visible = !near || !data.detail;
      if (near && !data.detailBuilt) {
        // 只补最近的一块；一帧一块，避免一次生成整圈细节。
        const now = performance.now();
        if (now - this.lastDetailAt > 60) {
          this.buildDetail(o as THREE.Group, data);
          data.detail && (data.detail.visible = true);
          data.massing.visible = false;
        }
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 画质 / 夜景                                                         */
  /* ------------------------------------------------------------------ */

  setQuality(q: Quality) {
    this.quality = q;
    this.detailDist = DETAIL_DIST[q];
    if (q === 'low') {
      for (const o of this.group.children) {
        const data = o.userData.chunk as ChunkData | undefined;
        if (!data) continue;
        if (data.detail) data.detail.visible = false;
        data.massing.visible = true;
      }
    }
  }

  /** 0 = 白天，1 = 深夜；窗光 / 招牌 / 大堂玻璃随天色变化 */
  setNight(level: number) {
    if (!RENDER_BUILDINGS) return;
    const k = Math.max(0, Math.min(1, level));
    this.night = k;
    for (const key of Object.keys(this.wallMats) as WallKind[]) {
      const m = this.wallMats[key];
      if (m) m.emissiveIntensity = 0.04 + k * (key === 'office' ? 0.74 : key === 'industrial' ? 0.66 : 0.6);
    }
    if (this.shopMat) this.shopMat.emissiveIntensity = 0.16 + k * 0.92;
    if (this.signMat) this.signMat.color.setScalar(0.72 + k * 0.28);
    if (this.glassMat) this.glassMat.emissiveIntensity = 0.03 + k * 0.32;
  }

  /* ------------------------------------------------------------------ */
  /* 碰撞                                                                */
  /* ------------------------------------------------------------------ */

  /** 圆与建筑轮廓碰撞，返回推出向量 */
  collide(x: number, z: number, radius: number): { x: number; z: number } | null {
    if (!RENDER_BUILDINGS) return null;
    const key = `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`;
    const arr = this.grid.get(key);
    if (!arr) return null;
    for (const idx of arr) {
      const b = this.boxes[idx];
      if (x < b.minX - radius || x > b.maxX + radius || z < b.minZ - radius || z > b.maxZ + radius) continue;
      let best = null as { x: number; z: number; d: number } | null;
      for (let i = 0, j = b.poly.length - 1; i < b.poly.length; j = i++) {
        const ax = b.poly[j][0];
        const az = b.poly[j][1];
        const bx = b.poly[i][0];
        const bz = b.poly[i][1];
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz || 1;
        let t = ((x - ax) * dx + (z - az) * dz) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = ax + dx * t;
        const pz = az + dz * t;
        const d = Math.hypot(x - px, z - pz);
        if (!best || d < best.d) best = { x: px, z: pz, d };
      }
      if (best && best.d < radius) {
        const nx = (x - best.x) / (best.d || 1);
        const nz = (z - best.z) / (best.d || 1);
        return { x: nx * (radius - best.d), z: nz * (radius - best.d) };
      }
    }
    return null;
  }
}
