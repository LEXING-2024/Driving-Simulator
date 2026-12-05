import type { Geo } from '../geo';
import type { Tokens } from '../types';
import { ROAD_CACHE_SOURCE_HASH } from 'virtual:road-cache-version';

/**
 * 路口/路网烘焙数据的缓存协议版本。
 *
 * `2026-12-02.3` 起连 token 化、重采样和纵断面一起落盘：热启动不再重算
 * 54k 条 token 的几何与高程。后面的源码指纹由 vite.config.ts 在 dev/build
 * 时自动计算，改了 RoadNetwork / geom / geo / math 后旧缓存自动失效。
 */
export const JUNCTION_BAKE_VERSION = `2026-12-02.3+${ROAD_CACHE_SOURCE_HASH}`;
export const JUNCTION_BAKE_SCHEMA = 3;

export interface BakedArm {
  x: number;
  z: number;
  width: number;
  bearing: number;
  bx?: number;
  bz?: number;
  edge?: number;
  /** 对应 this.tokens 的下标；-1 表示 through（没有 token 引用）。 */
  tokenIndex: number;
}

export interface BakedSolid {
  p: number[][];
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface BakedJunction {
  id?: number;
  x: number;
  z: number;
  radius: number;
  y?: number;
  tokens: string[];
  outside: BakedArm[];
  corners?: number[][];
  solids?: BakedSolid[];
  suppress?: boolean;
  median?: boolean;
  kind?: string;
  markReach?: number;
  synthetic?: boolean;
  fakeCrossing?: boolean;
  noCrosswalk?: boolean;
}

export interface BakedPlate {
  id?: number;
  x: number;
  z: number;
  p: number[][];
  y: number;
  w: number;
  clip?: boolean;
  extra?: number[][][];
  guides?: number[][][];
}

export interface BakedCluster {
  id: number;
  x: number;
  z: number;
  y: number;
  radius: number;
  members: number[];
}

export interface BakedSlipIsland {
  p: number[][];
  y: number;
  outer: number[][];
  inner: number[][];
}

export interface BakedSlipWalk {
  p: number[][];
  e: number[];
}

export interface BakedSlipArrow {
  x: number;
  z: number;
  dx: number;
  dz: number;
  y: number;
}

export interface BakedRoundabout {
  id: number;
  x: number;
  z: number;
  r: number;
  y: number;
  w: number;
  lanes: number;
  mouths?: { bearing: number; width: number }[];
}

/** 只用于 buildSlipLanes 追加的右转专用道 token。 */
export interface BakedToken {
  id: string;
  n: string;
  p: number[][];
  elev: number[];
  w: number;
  b: number;
  u: number;
  o: number;
  l: number;
  c: string;
  d: number;
  laneW: number;
  maxHalf: number;
  bb?: [number, number, number, number];
  src?: number;
  sNode?: number | null;
  eNode?: number | null;
  layer?: number;
  ra?: number;
  rcx?: number;
  rcz?: number;
  rr?: number;
  tunnelKind?: 'mountain' | 'cut' | 'shallow';
  portalA?: number;
  portalB?: number;
  portalInternal?: [boolean, boolean];
  coverTop?: number;
  clearance?: number;
  trench?: number[];
  uturn?: boolean;
  uw?: number[];
  drop?: boolean;
  fill?: number;
}

export interface JunctionBakeData {
  schema: number;
  version: string;
  tokenCount: number;
  /** 基础 token 的完整几何 + 最终纵断面（token 化 / 重采样 / 纵断面全部跳过）。 */
  baseTokens: BakedToken[];
  junctions: BakedJunction[];
  clusters: BakedCluster[];
  clusterIdOf: [number, number][];
  plates: BakedPlate[];
  roundabouts: BakedRoundabout[];
  slipTokens: BakedToken[];
  slipIslands: BakedSlipIsland[];
  slipWalks: BakedSlipWalk[];
  slipArrows: BakedSlipArrow[];
}

/**
 * 路口烘焙数据的存取接口。
 *
 * 默认实现是浏览器 IndexedDB 的 `JunctionCache`；以后要换成
 * 构建期 `roads.bin` / 远程 CDN / 内存 mock，只要实现这三个方法，
 * 传给 `RoadNetwork.create(geo, { store })` 即可，不用改 RoadNetwork。
 */
export interface JunctionBakeStore {
  load(geo: Geo, key?: string): Promise<JunctionBakeData | null>;
  save(geo: Geo, data: JunctionBakeData, key?: string): Promise<void>;
  clear(): Promise<void>;
}

export function junctionCacheKey(geo: Geo): string {
  const w = geo.world;
  const m = geo.meta;
  // 注意：buildJunctionClusters() 会往 w.junctions 追加合成路口群节点，
  // 构建完成后 w.junctions.length 会从源数据的 26192 变成 27815。
  // 缓存 key 必须用不可变的 stats.junctions，否则「保存时」和「下次读取时」
  // 拿到两个不同的 key，缓存永远不命中。
  const junctionCount = w.stats?.junctions ?? w.junctions.length;
  return [
    'v2',
    JUNCTION_BAKE_VERSION,
    w.roads.length,
    junctionCount,
    w.buildings?.length ?? 0,
    w.stats?.km ?? 0,
    m.width,
    m.height,
    m.step,
  ].join('|');
}

const DB_NAME = 'realdrive.roadcache';
const STORE = 'junction';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class JunctionCache {
  static async load(geo: Geo, key = junctionCacheKey(geo)): Promise<JunctionBakeData | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const db = await openDb();
      const tx = db.transaction(STORE, 'readonly');
      const done = transactionDone(tx);
      const data = await requestToPromise(tx.objectStore(STORE).get(key));
      await done;
      db.close();
      if (!data || data.schema !== JUNCTION_BAKE_SCHEMA || data.version !== JUNCTION_BAKE_VERSION) {
        console.info(`[roads] 路口缓存未命中（${key}）`);
        return null;
      }
      console.info(`[roads] 路口缓存命中（${key}）`);
      return data as JunctionBakeData;
    } catch (err) {
      console.warn('[roads] 路口缓存读取失败，回退现算', err);
      return null;
    }
  }

  static async save(geo: Geo, data: JunctionBakeData, key = junctionCacheKey(geo)): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await openDb();
      const tx = db.transaction(STORE, 'readwrite');
      const done = transactionDone(tx);
      tx.objectStore(STORE).put(data, key);
      await done;
      db.close();
      console.info(
        `[roads] 路口缓存已写入 IndexedDB（${data.junctions.length} 个路口 / ` +
          `${data.plates.length} 块整板 / ${data.tokenCount} 条基础 token）`
      );
    } catch (err) {
      console.warn('[roads] 路口缓存写入失败（不影响本次运行）', err);
    }
  }

  static async clear(): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore(STORE).clear();
    await done;
    db.close();
  }
}

export function tokenToBaked(t: Tokens): BakedToken {
  return {
    id: t.id,
    n: t.n,
    p: t.p,
    elev: t.elev,
    w: t.w,
    b: t.b,
    u: t.u,
    o: t.o,
    l: t.l,
    c: t.c,
    d: t.d,
    laneW: t.laneW,
    maxHalf: t.maxHalf,
    bb: t.bb,
    src: t.src,
    sNode: t.sNode,
    eNode: t.eNode,
    layer: t.layer,
    ra: t.ra,
    rcx: t.rcx,
    rcz: t.rcz,
    rr: t.rr,
    tunnelKind: t.tunnelKind,
    portalA: t.portalA,
    portalB: t.portalB,
    portalInternal: t.portalInternal,
    coverTop: t.coverTop,
    clearance: t.clearance,
    trench: t.trench,
    uturn: t.uturn,
    uw: t.uw,
    drop: t.drop,
    fill: t.fill,
  };
}

export function bakedToToken(b: BakedToken): Tokens {
  return {
    id: b.id,
    n: b.n,
    p: b.p,
    elev: b.elev,
    w: b.w,
    b: b.b,
    u: b.u,
    o: b.o,
    l: b.l,
    c: b.c,
    d: b.d,
    laneW: b.laneW,
    maxHalf: b.maxHalf,
    bb: b.bb,
    src: b.src,
    sNode: b.sNode,
    eNode: b.eNode,
    layer: b.layer,
    ra: b.ra,
    rcx: b.rcx,
    rcz: b.rcz,
    rr: b.rr,
    tunnelKind: b.tunnelKind,
    portalA: b.portalA,
    portalB: b.portalB,
    portalInternal: b.portalInternal,
    coverTop: b.coverTop,
    clearance: b.clearance,
    trench: b.trench,
    uturn: b.uturn,
    uw: b.uw,
    drop: b.drop,
    fill: b.fill,
  };
}
