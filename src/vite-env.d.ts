/// <reference types="vite/client" />

declare module 'virtual:road-cache-version' {
  /** dev / build 时由 vite.config.ts 计算的源码指纹。 */
  export const ROAD_CACHE_SOURCE_HASH: string;
}
