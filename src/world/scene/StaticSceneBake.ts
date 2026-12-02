import type { NatureBake } from './Nature';
import type { PropsBake } from './Props';

/**
 * Props / Nature 的构建期静态 bake。
 *
 * 这两类内容在启动时最贵的是“沿 54k token 扫描 + 空间查询”：
 * - 路灯：每个候选点 `roads.sample()`，约 2s
 * - 护栏：每个采样点两次 `isOnOtherCarriageway()`，约 7s
 * - 行道树：每个候选点查建筑/路面/水面，约 3s
 *
 * 它们的结果只跟 token 几何和规则有关，与玩家无关，所以构建期算好压成
 * `public/data/props-bake.json.gz` / `nature-bake.json.gz`，启动直接复用。
 * 版本不符时自动回退现算；改 `Props.ts` / `Nature.ts` / 路网几何后需重跑 bake。
 */
export const PROPS_BAKE_SCHEMA = 1;
export const PROPS_BAKE_VERSION = '2026-12-02.1';

async function loadGzipJson<T>(name: string): Promise<T | null> {
  if (typeof fetch !== 'function') return null;
  const base = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
  try {
    const res = await fetch(new URL(`data/${name}`, base).href, { cache: 'force-cache' });
    if (!res.ok || !res.body) return null;
    const json = res.headers.get('content-encoding')?.includes('gzip')
      ? res
      : new Response(res.body.pipeThrough(new DecompressionStream('gzip')));
    return (await json.json()) as T;
  } catch (err) {
    console.warn(`[bake] ${name} 读取失败，回退现算`, err);
    return null;
  }
}

let propsBake: Promise<PropsBake | null> | null = null;
let natureBake: Promise<NatureBake | null> | null = null;

export function loadPropsBake(): Promise<PropsBake | null> {
  if (propsBake) return propsBake;
  propsBake = (async () => {
    const data = await loadGzipJson<PropsBake>('props-bake.json.gz');
    if (!data) return null;
    if (data.schema !== PROPS_BAKE_SCHEMA || data.version !== PROPS_BAKE_VERSION) {
      console.warn(
        `[props] 构建期 bake 版本不符（${data.version} != ${PROPS_BAKE_VERSION}），回退现算`
      );
      return null;
    }
    if (!Array.isArray(data.lights) || !Array.isArray(data.guardrails)) return null;
    console.info(`[props] 使用构建期 bake：${data.lights.length} 路灯 / ${data.guardrails.length} 护栏段`);
    return data;
  })();
  return propsBake;
}

export function loadNatureBake(): Promise<NatureBake | null> {
  if (natureBake) return natureBake;
  natureBake = (async () => {
    const data = await loadGzipJson<NatureBake>('nature-bake.json.gz');
    if (!data) return null;
    if (data.schema !== PROPS_BAKE_SCHEMA || data.version !== PROPS_BAKE_VERSION) {
      console.warn(
        `[nature] 构建期 bake 版本不符（${data.version} != ${PROPS_BAKE_VERSION}），回退现算`
      );
      return null;
    }
    if (!Array.isArray(data.trees)) return null;
    console.info(`[nature] 使用构建期 bake：${data.trees.length} 棵树`);
    return data;
  })();
  return natureBake;
}
