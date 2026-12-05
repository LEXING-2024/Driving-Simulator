/**
 * 离线地形瓦片集。
 *
 * 目录约定（全部相对 `public/data/terrain/manifest.json`）：
 *   manifest.json
 *   5m/5m_<x0>_<z0>.bin
 *   1m/1m_<x0>_<z0>.bin
 *
 * 瓦片是 int16 little-endian 的规则高程栅格，按行优先存放：
 *   samples = (nx + 1) * (nz + 1)
 *   h = raw * heightScale + heightOffset
 *
 * 20m 是全图基础层，直接复用 `public/data/dem.bin`；5m/1m 是预烘焙后的最终
 * 地形高度（已包含路基、环岛和隧道洞口修正），运行时不再按道路矢量重算。
 */

export type TerrainTileStep = 1 | 5;

export interface TerrainTileMeta {
  id: string;
  step: TerrainTileStep;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** 栅格单元数；采样点数是 (nx+1)*(nz+1)。 */
  nx: number;
  nz: number;
  file: string;
  bytes: number;
  min: number;
  max: number;
}

export interface TerrainTileManifest {
  version: number;
  generated: string;
  format: 'int16-le';
  heightScale: number;
  heightOffset: number;
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  base: {
    step: number;
    file: string;
    width: number;
    height: number;
    scale: number;
    min: number;
    max: number;
  };
  tiles: TerrainTileMeta[];
}

export interface LoadedTerrainTile extends TerrainTileMeta {
  hs: Float32Array;
}

export interface TerrainTileZone {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  step: TerrainTileStep;
  tag: string;
  hs: Float32Array;
}

function rectOverlap(a: { x0: number; z0: number; x1: number; z1: number }, b: { x0: number; z0: number; x1: number; z1: number }) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
}

function clipRect(a: { x0: number; z0: number; x1: number; z1: number }, b: { x0: number; z0: number; x1: number; z1: number }) {
  const x0 = Math.max(a.x0, b.x0);
  const z0 = Math.max(a.z0, b.z0);
  const x1 = Math.min(a.x1, b.x1);
  const z1 = Math.min(a.z1, b.z1);
  return x1 > x0 + 1e-6 && z1 > z0 + 1e-6 ? { x0, z0, x1, z1 } : null;
}

export class TerrainTileSet {
  manifest: TerrainTileManifest;
  tiles: LoadedTerrainTile[] = [];

  private constructor(manifest: TerrainTileManifest) {
    this.manifest = manifest;
  }

  static async load(url = '/data/terrain/manifest.json'): Promise<TerrainTileSet> {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`terrain manifest HTTP ${res.status}`);
    const manifest = (await res.json()) as TerrainTileManifest;
    if (manifest.version !== 1 || manifest.format !== 'int16-le' || !Array.isArray(manifest.tiles)) {
      throw new Error('terrain manifest 格式不支持');
    }
    const set = new TerrainTileSet(manifest);
    const base = new URL(url, window.location.href);
    manifest.tiles.forEach((t) => {
      if (!t.id || (t.step !== 1 && t.step !== 5)) throw new Error(`terrain tile 元数据非法: ${t.id}`);
    });
    // 8MB 级别，全部读入内存；之后 buildNear() 只做同步取块，不产生网络等待。
    // tile 文件名不带 hash，`force-cache` 会在重烤后继续返回旧内容（修复看起来"没生效"）。
    // 用 manifest 的生成时间做版本号，manifest 一变 tile URL 就变，缓存自然失效。
    const ver = encodeURIComponent(manifest.generated || String(manifest.tiles.length));
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const i = cursor++;
        if (i >= manifest.tiles.length) return;
        const meta = manifest.tiles[i];
        const tileUrl = new URL(`${meta.file}?v=${ver}`, base).href;
        const r = await fetch(tileUrl, { cache: 'force-cache' });
        if (!r.ok) throw new Error(`terrain tile HTTP ${r.status}: ${meta.file}`);
        const buf = await r.arrayBuffer();
        const count = (meta.nx + 1) * (meta.nz + 1);
        if (buf.byteLength !== count * 2) {
          throw new Error(`terrain tile 字节数不符: ${meta.file} ${buf.byteLength}/${count * 2}`);
        }
        const view = new DataView(buf);
        const hs = new Float32Array(count);
        for (let k = 0; k < count; k++) {
          hs[k] = view.getInt16(k * 2, true) * manifest.heightScale + manifest.heightOffset;
        }
        set.tiles.push({ ...meta, hs });
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    set.tiles.sort((a, b) => a.step - b.step || a.x0 - b.x0 || a.z0 - b.z0);
    return set;
  }

  /** 取出与 near/detail/box 相交的瓦片，并裁成当前实际要建网格的子矩形。 */
  zonesFor(step: TerrainTileStep, detail: { x0: number; z0: number; x1: number; z1: number }, box: { x0: number; z0: number; x1: number; z1: number }): TerrainTileZone[] {
    const out: TerrainTileZone[] = [];
    for (const tile of this.tiles) {
      if (tile.step !== step) continue;
      const a = clipRect(tile, detail);
      if (!a) continue;
      const r = clipRect(a, box);
      if (!r) continue;
      // 边界必须落在 20m 网格上，和底网挖洞边界共用同一套坐标。
      const sx0 = tile.x0 + Math.floor((r.x0 - tile.x0) / 20) * 20;
      const sz0 = tile.z0 + Math.floor((r.z0 - tile.z0) / 20) * 20;
      const sx1 = tile.x0 + Math.ceil((r.x1 - tile.x0) / 20) * 20;
      const sz1 = tile.z0 + Math.ceil((r.z1 - tile.z0) / 20) * 20;
      const zone = this.extract(tile, { x0: sx0, z0: sz0, x1: sx1, z1: sz1 });
      if (zone) out.push(zone);
    }
    return out;
  }

  private extract(tile: LoadedTerrainTile, r: { x0: number; z0: number; x1: number; z1: number }): TerrainTileZone | null {
    const nx = Math.round((r.x1 - r.x0) / tile.step);
    const nz = Math.round((r.z1 - r.z0) / tile.step);
    if (nx < 1 || nz < 1) return null;
    const i0 = Math.round((r.x0 - tile.x0) / tile.step);
    const j0 = Math.round((r.z0 - tile.z0) / tile.step);
    const gw = tile.nx + 1;
    if (i0 < 0 || j0 < 0 || i0 + nx > tile.nx || j0 + nz > tile.nz) return null;
    const hs = new Float32Array((nx + 1) * (nz + 1));
    for (let j = 0; j <= nz; j++) {
      const src = (j0 + j) * gw + i0;
      hs.set(tile.hs.subarray(src, src + nx + 1), j * (nx + 1));
    }
    return { x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1, step: tile.step, tag: tile.id, hs };
  }
}

export function tilePath(step: TerrainTileStep, x0: number, z0: number) {
  const x = Math.round(x0);
  const z = Math.round(z0);
  return `${step}m/${step}m_${x}_${z}.bin`;
}

export function tileId(step: TerrainTileStep, x0: number, z0: number) {
  return `${step}m_${Math.round(x0)}_${Math.round(z0)}`;
}

export function rectsOverlap(a: { x0: number; z0: number; x1: number; z1: number }, b: { x0: number; z0: number; x1: number; z1: number }) {
  return rectOverlap(a, b);
}
