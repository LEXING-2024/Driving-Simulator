import type { Geo } from '../geo';
import {
  JUNCTION_BAKE_SCHEMA,
  JUNCTION_BAKE_VERSION,
  JunctionCache,
  type JunctionBakeData,
  type JunctionBakeStore,
} from './RoadJunctionCache';

/**
 * 构建期预烘焙产物。
 *
 * `tools/bake-roads.mjs` 在开发机上完整跑一次 RoadNetwork，把
 * token / 纵断面 / 路口 / 整板全部算好，压成 `public/data/road-bake.json.gz`。
 * 正式启动优先读这个文件，不再现场跑 buildTokens/buildElevations/buildJunctionInfo。
 *
 * 文件版本由 `JUNCTION_BAKE_VERSION`（含源码指纹）校验：
 * 改了路网几何代码后必须重新 bake，否则自动回退到 IndexedDB / 现算。
 */
let staticBake: Promise<JunctionBakeData | null> | null = null;

function bakeUrl() {
  const base = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
  return new URL('data/road-bake.json.gz', base).href;
}

export function loadStaticBake(): Promise<JunctionBakeData | null> {
  if (staticBake) return staticBake;
  staticBake = (async () => {
    if (typeof fetch !== 'function') return null;
    try {
      const res = await fetch(bakeUrl(), { cache: 'force-cache' });
      if (!res.ok || !res.body) {
        console.info('[roads] 未找到构建期路网 bake，回退运行时缓存/现算');
        return null;
      }
      const json = res.headers.get('content-encoding')?.includes('gzip')
        ? res
        : new Response(res.body.pipeThrough(new DecompressionStream('gzip')));
      const data = (await json.json()) as JunctionBakeData;
      if (data.schema !== JUNCTION_BAKE_SCHEMA) {
        console.warn(`[roads] 构建期 bake schema 不符：${data.schema} != ${JUNCTION_BAKE_SCHEMA}`);
        return null;
      }
      if (data.version !== JUNCTION_BAKE_VERSION) {
        console.warn(
          `[roads] 构建期 bake 版本过期：${data.version} != ${JUNCTION_BAKE_VERSION}，回退现算`
        );
        return null;
      }
      if (!Array.isArray(data.baseTokens) || !data.baseTokens.length) return null;
      console.info(
        `[roads] 使用构建期路网 bake：${data.baseTokens.length} token / ` +
          `${data.junctions.length} 路口 / ${data.plates.length} 整板`
      );
      return data;
    } catch (err) {
      console.warn('[roads] 构建期路网 bake 读取失败，回退运行时缓存/现算', err);
      return null;
    }
  })();
  return staticBake;
}

/** 构建期 bake 优先；没有/版本不符时退回 IndexedDB 运行时缓存。 */
export const DefaultJunctionStore: JunctionBakeStore = {
  async load(geo: Geo, key?: string) {
    return (await loadStaticBake()) ?? JunctionCache.load(geo, key);
  },
  save(geo: Geo, data: JunctionBakeData, key?: string) {
    return JunctionCache.save(geo, data, key);
  },
  clear() {
    return JunctionCache.clear();
  },
};
