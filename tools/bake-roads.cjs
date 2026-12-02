const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const BAKE = path.join(ROOT, 'public', 'data', 'road-bake.json.gz');
const OLD = BAKE + '.old';
const TMP = BAKE + '.tmp';
const PORT = 4185;
const URL = `http://127.0.0.1:${PORT}/`;
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.status}`);
}

function waitHttp(url, timeout = 30000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) resolve();
        else retry();
      });
      req.on('error', retry);
      req.setTimeout(2000, () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - t0 > timeout) reject(new Error('preview server timeout'));
      else setTimeout(tick, 300);
    };
    tick();
  });
}

function killTree(child) {
  if (!child) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

/** 删除 public 与 dist 里的 .old 副本；dist 可能是指向 C:\rd-dist 的 junction。 */
function removeOldBakes() {
  const targets = [OLD];
  try {
    const realDist = fs.existsSync(path.join(ROOT, 'dist')) ? fs.realpathSync(path.join(ROOT, 'dist')) : null;
    if (realDist) targets.push(path.join(realDist, 'data', 'road-bake.json.gz.old'));
  } catch { /* ignore */ }
  for (const p of targets) {
    try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
  }
}

async function exportFromBrowser() {
  const profile = path.join(ROOT, '.qa', `chrome-bake-${Date.now()}`);
  fs.rmSync(profile, { recursive: true, force: true });
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: 'new',
    protocolTimeout: 0,
    userDataDir: profile,
    args: [
      '--no-sandbox',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess',
    ],
    defaultViewport: { width: 1600, height: 862 },
  });
  try {
    const page = await browser.newPage();
    let cacheWritten = false;
    page.on('console', (m) => {
      const t = m.text();
      if (t.includes('[roads] 路网缓存已写入磁盘')) cacheWritten = true;
      if (t.startsWith('[roads]') || t.startsWith('[boot]')) console.log(t);
    });
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 0 });
    const t0 = Date.now();
    while (!cacheWritten) {
      if (Date.now() - t0 > 240000) throw new Error('等待路网缓存写盘超时');
      await new Promise((r) => setTimeout(r, 1000));
    }

    const fd = fs.openSync(TMP, 'w');
    try {
      await page.exposeFunction('writeBakeChunk', (b64, offset) => {
        const buf = Buffer.from(b64, 'base64');
        fs.writeSync(fd, buf, 0, buf.length, offset);
      });
      await page.goto(`${URL}__bake-export.html`, { waitUntil: 'domcontentloaded', timeout: 0 });
      const meta = await page.evaluate(() => window.runExport());
      console.log('META', JSON.stringify(meta));
    } finally {
      fs.closeSync(fd);
    }
    // 导出页写的是未压缩 JSON（浏览器里 276MB 的 CompressionStream 会爆内存），
    // 压缩放到 Node 侧做。
    const gz = zlib.gzipSync(fs.readFileSync(TMP), { level: 9 });
    fs.writeFileSync(BAKE, gz);
    fs.rmSync(TMP, { force: true });
    console.log('GZ', (gz.length / 1048576).toFixed(1), 'MB');
  } finally {
    await browser.close();
  }
}

(async () => {
  if (fs.existsSync(BAKE)) fs.renameSync(BAKE, OLD);
  let preview = null;
  try {
    console.log('[bake] build without static bake');
    run(NPM, ['run', 'build']);
    console.log('[bake] start preview');
    preview = spawn(NPM, ['run', 'preview', '--', '--port', String(PORT), '--strictPort'], {
      cwd: ROOT,
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });
    await waitHttp(URL);
    console.log('[bake] compute and export');
    await exportFromBrowser();
    console.log('[bake] rebuild with static bake');
    run(NPM, ['run', 'build']);
    removeOldBakes();
    console.log(`[bake] done: ${(fs.statSync(BAKE).size / 1048576).toFixed(1)} MB`);
  } catch (err) {
    console.error(err);
    if (fs.existsSync(OLD)) {
      fs.rmSync(BAKE, { force: true });
      fs.renameSync(OLD, BAKE);
    }
    process.exitCode = 1;
  } finally {
    killTree(preview);
  }
})();
