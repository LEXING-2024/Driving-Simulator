import * as THREE from 'three';
import type { ChunkRect } from '../road/RoadNetwork';

export interface ChunkSource {
  /** 分块边长（米）。 */
  size: number;
  /** 进入这个半径内的分块会被创建。 */
  loadRadius: number;
  /** 超出这个半径才销毁（比 loadRadius 大，留出迟滞，避免边界反复建删）。 */
  keepRadius: number;
  /** 每帧最多花多少毫秒建块。 */
  budgetMs?: number;
  build(rect: ChunkRect, key: string): THREE.Object3D | null;
  dispose?(key: string, obj: THREE.Object3D): void;
}

/**
 * 按玩家位置分块流式加载：只保留附近的分块，远处按需生成、离开后释放。
 * 用于道路、建筑这些"全图一次性构建"代价很高的图层。
 */
export class ChunkStream {
  private chunks = new Map<string, THREE.Object3D>();
  private parent: THREE.Object3D;
  private src: ChunkSource;
  private pending: { key: string; cx: number; cz: number; d: number }[] = [];
  private lastCx = Number.NaN;
  private lastCz = Number.NaN;
  private budgetMs: number;
  built = 0;
  disposed = 0;

  constructor(parent: THREE.Object3D, src: ChunkSource) {
    this.parent = parent;
    this.src = src;
    this.budgetMs = src.budgetMs ?? 6;
  }

  get count() {
    return this.chunks.size;
  }

  private rectOf(cx: number, cz: number): ChunkRect {
    const s = this.src.size;
    return { minX: cx * s, maxX: (cx + 1) * s, minZ: cz * s, maxZ: (cz + 1) * s };
  }

  /** 立刻构建某个格子（用于出生点预热）。 */
  buildNow(cx: number, cz: number) {
    const key = `${cx}_${cz}`;
    if (this.chunks.has(key)) return;
    this.buildOne({ key, cx, cz });
  }

  update(x: number, z: number, force = false) {
    const s = this.src.size;
    const cx = Math.floor(x / s);
    const cz = Math.floor(z / s);
    if (!force && cx === this.lastCx && cz === this.lastCz) {
      if (this.pending.length) this.flush();
      return;
    }
    this.lastCx = cx;
    this.lastCz = cz;
    const r = Math.ceil(this.src.loadRadius / s);
    const kr = Math.ceil(this.src.keepRadius / s);
    this.pending.length = 0;
    for (let ix = cx - r; ix <= cx + r; ix++) {
      for (let iz = cz - r; iz <= cz + r; iz++) {
        const key = `${ix}_${iz}`;
        if (this.chunks.has(key)) continue;
        const dx = (ix + 0.5) * s - x;
        const dz = (iz + 0.5) * s - z;
        const d = Math.hypot(dx, dz);
        if (d > this.src.loadRadius) continue;
        this.pending.push({ key, cx: ix, cz: iz, d });
      }
    }
    this.pending.sort((a, b) => a.d - b.d);
    // 卸载：超出保留半径的分块
    for (const [key, obj] of this.chunks) {
      if (obj === EMPTY) {
        const [ix, iz] = key.split('_').map(Number);
        if (Math.abs(ix - cx) > kr || Math.abs(iz - cz) > kr) this.chunks.delete(key);
        continue;
      }
      const [ix, iz] = key.split('_').map(Number);
      if (Math.abs(ix - cx) > kr || Math.abs(iz - cz) > kr) {
        this.parent.remove(obj);
        this.src.dispose?.(key, obj);
        disposeObject(obj);
        this.chunks.delete(key);
        this.disposed++;
      }
    }
    this.flush();
  }

  private buildOne(next: { key: string; cx: number; cz: number }) {
    const obj = this.src.build(this.rectOf(next.cx, next.cz), next.key);
    if (obj) {
      this.parent.add(obj);
      this.chunks.set(next.key, obj);
      this.built++;
    } else {
      // 空格子也记下来，避免每帧重复尝试
      this.chunks.set(next.key, EMPTY);
    }
  }

  private flush() {
    const t0 = performance.now();
    while (this.pending.length) {
      this.buildOne(this.pending.shift()!);
      if (performance.now() - t0 > this.budgetMs) break;
    }
  }

  /** 把当前排队的块全部建完（出生点预热用，避免首帧空白）。 */
  finishPending() {
    while (this.pending.length) this.buildOne(this.pending.shift()!);
  }
}

const EMPTY = new THREE.Object3D();
EMPTY.name = '__empty_chunk';

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh || (o as any).isInstancedMesh) {
      if (m.geometry) m.geometry.dispose();
    }
  });
}
