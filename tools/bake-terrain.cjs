// 生成可离线分发的 5m/1m 地形瓦片：
//   npm run bake:terrain
// 输出：public/data/terrain/manifest.json + 5m/*.bin + 1m/*.bin
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { ensureDevServer, stopDevServer } = require('./lib/dev-server.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'data', 'terrain');
// 临时目录必须放在项目根外：Vite 会监听项目树（包括 public 和根目录），
// 写文件会触发整页 reload，page.evaluate 的上下文随之销毁。
const TMP = path.join(path.dirname(ROOT), 'terrain-bake-tmp');

function safePath(file) {
  const p = path.resolve(TMP, file);
  if (!p.startsWith(path.resolve(TMP) + path.sep)) throw new Error('bad tile path: ' + file);
  return p;
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  let dev = null;
  let browser = null;
  let URL = '';
  try {
    const srv = await ensureDevServer({ root: ROOT, label: 'terrain-bake' });
    dev = srv.child;
    URL = srv.url;

    const profile = path.join(path.dirname(ROOT), `terrain-chrome-${Date.now()}`);
    fs.rmSync(profile, { recursive: true, force: true });
    browser = await puppeteer.launch({
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: 'new',
      protocolTimeout: 0,
      userDataDir: profile,
      // --disable-gpu：烘焙只算 CPU 高度，不需要真实显卡；开着硬件加速时
      // 本机（浏览器同时开着十几个页面）D3D11 会 GL_OUT_OF_MEMORY，渲染进程
      // 直接被回收，表现为 Target closed。
      args: ['--no-sandbox', '--disable-gpu', '--js-flags=--max-old-space-size=6144', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
      defaultViewport: { width: 1280, height: 800 },
    });
    const page = await browser.newPage();
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) console.log('[terrain-bake] navigated', f.url());
    });
    page.on('console', (m) => {
      const t = m.text();
      if (t.includes('[terrain]') || t.includes('[terrain-bake]') || t.includes('[boot]')) console.log(t);
    });
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message.slice(0, 300)));

    const tileBuffers = new Map();
    // 页面内先入队，Node 分批取走写盘。不要用 exposeFunction 逐块回调：
    // 500+ 次 CDP 往返会让渲染进程在长任务末尾被导航/回收，evaluate 上下文直接销毁。
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.__rd && window.__rd.world && window.__rd.world.terrain && window.__rd.world.terrain.roads, { timeout: 900000 });
    await page.waitForFunction(() => document.querySelector('.load-status')?.textContent?.includes('准备就绪'), { timeout: 900000 });
    console.log('[terrain-bake] export tiles');

    await page.evaluate(() => {
      const terrain = window.__rd.world.terrain;
      window.__terrainBake = { queue: [], done: false, error: null, manifest: null };
      terrain.exportTileSet(async (file, b64) => {
        window.__terrainBake.queue.push({ file, b64 });
      }).then((m) => {
        window.__terrainBake.manifest = m;
        window.__terrainBake.done = true;
      }).catch((e) => {
        window.__terrainBake.error = String(e && e.stack ? e.stack : e);
      });
    });

    let manifest = null;
    let lastLog = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, 400));
      const batch = await page.evaluate(() => {
        const q = window.__terrainBake.queue;
        return q.splice(0, 24);
      });
      for (const item of batch) tileBuffers.set(item.file, Buffer.from(item.b64, 'base64'));
      const state = await page.evaluate(() => ({
        done: window.__terrainBake.done,
        error: window.__terrainBake.error,
        queued: window.__terrainBake.queue.length,
        received: window.__terrainBake.manifest ? window.__terrainBake.manifest.tiles.length : 0,
      }));
      if (state.error) throw new Error(state.error);
      if (state.done) {
        // 最后一轮 compute 可能已经把 done 置真，但队列里还有没取走的块。
        for (;;) {
          const rest = await page.evaluate(() => window.__terrainBake.queue.splice(0, 64));
          if (!rest.length) break;
          for (const item of rest) tileBuffers.set(item.file, Buffer.from(item.b64, 'base64'));
        }
        manifest = await page.evaluate(() => window.__terrainBake.manifest);
        if (tileBuffers.size !== manifest.tiles.length) {
          throw new Error(`瓦片数量不完整: ${tileBuffers.size}/${manifest.tiles.length}`);
        }
        break;
      }
      if (Date.now() - lastLog > 10000) {
        console.log(`[terrain-bake] … ${tileBuffers.size} tiles received`);
        lastLog = Date.now();
      }
    }

    for (const [file, buf] of tileBuffers) {
      const p = safePath(file);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, buf);
    }
    fs.writeFileSync(path.join(TMP, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const bytes = manifest.tiles.reduce((n, t) => n + t.bytes, 0);
    console.log(`[terrain-bake] ${manifest.tiles.length} tiles / ${(bytes / 1048576).toFixed(2)} MB raw`);
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.renameSync(TMP, OUT);
    console.log(`[terrain-bake] done -> ${OUT}`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    stopDevServer(dev);
  }
}

main();
