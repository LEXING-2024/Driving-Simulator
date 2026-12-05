import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * 在 dev / build 时把「会影响路口几何的源码」算成一个短 hash。
 * RoadJunctionCache 把它拼进缓存版本号，改完 RoadNetwork / geom / math
 * 后无需手动 bump 版本，下一次启动自动判定旧缓存失效。
 */
function roadCacheVersionPlugin(): Plugin {
  const virtualId = 'virtual:road-cache-version';
  const resolved = '\0' + virtualId;
  const files = [
    'src/world/road/RoadNetwork.ts',
    'src/world/road/RoadJunctionCache.ts',
    'src/world/road/roadGeometry.ts',
    'src/world/road/roadPadGeometry.ts',
    'src/world/road/roadCornerGeometry.ts',
    'src/world/road/roadCorridors.ts',
    'src/world/road/roadNodeHeights.ts',
    'src/world/road/roadJunctionFlatten.ts',
    'src/world/road/roadSpec.ts',
    'src/world/road/alignment.ts',
    'src/world/road/bridgeSpec.ts',
    'src/world/road/tunnel-specs.ts',
    'src/world/geom.ts',
    'src/world/geo.ts',
    'src/world/types.ts',
    'src/core/math.ts',
  ].map((f) => resolve(__dirname, f));

  const hash = () => {
    const h = createHash('sha1');
    for (const f of files) {
      h.update(f);
      h.update(readFileSync(f));
    }
    return h.digest('hex').slice(0, 12);
  };

  return {
    name: 'road-cache-version',
    resolveId(id) {
      if (id === virtualId) return resolved;
    },
    load(id) {
      if (id === resolved) {
        return `export const ROAD_CACHE_SOURCE_HASH = ${JSON.stringify(hash())};`;
      }
    },
    handleHotUpdate(ctx) {
      if (files.includes(resolve(ctx.file))) {
        const mod = ctx.server.moduleGraph.getModuleById(resolved);
        if (mod) ctx.server.moduleGraph.invalidateModule(mod);
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [roadCacheVersionPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 全项目只允许一个 dev server。端口被占时直接报错，不要自动 +1 起第二个，
    // 否则 5173 上那个还在跑、新脚本又悄悄连到 5174，等于凭空多出一个 vite。
    strictPort: true,
    // .qa / .tmp / tools 是我们自己的校验脚本与打包产物；Vite 默认监听整个项目根目录，
    // 每跑一次 Node 校验就会全量热重载页面，导致启动统计被打断。
    // reference/ 是 1.9 万张 z18 卫星瓦片（19002 个文件）：chokidar 启动时全量扫描，
    // 会让 dev server 卡住几十秒到几分钟、期间 HTTP 完全不应答 —— 必须排除。
    // dist/ 是每次 build 都会整目录重写的产物，也不该参与热更新。
    watch: {
      ignored: ['**/.qa/**', '**/.tmp/**', '**/tools/**', '**/reference/**', '**/dist/**', '**/archive/**', '**/public/data/**'],
    },
  },
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        gallery: resolve(__dirname, 'gallery.html'),
        buildings: resolve(__dirname, 'buildings.html'),
        car: resolve(__dirname, 'car.html'),
      },
    },
  },
});
