const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const BAKE = path.join(ROOT, 'public', 'data', 'road-bake.json.gz');
// 备份不能放在 public 下：Vite 会把 public 整个复制到 dist，`.old` 这个
// 86MB 的临时文件也会被 copyDir 再复制一遍，Windows 上会报 EBADF 并让
// bake 的第一步 build 直接失败。放到 archive 里，public 只保留正式 bake。
const BACKUP_DIR = path.join(ROOT, 'archive');
const OLD = path.join(BACKUP_DIR, 'road-bake.json.gz.old');
const NEW = path.join(BACKUP_DIR, 'road-bake.json.gz.new');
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
    // 这里不能直接 spawnSync('taskkill')：本机 PowerShell 的 PATH 里没有
    // System32，会静默失败并留下 4185 preview 孤儿进程，下一次 bake 就
    // 因 strictPort 起不来。用绝对路径。
    spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), [
      '/pid',
      String(child.pid),
      '/T',
      '/F',
    ], { stdio: 'ignore' });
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
    let lastLog = 0;
    while (!cacheWritten) {
      // 冷启动完整构建在本机实测 4~9 分钟（26k 路口 + 54k token）。
      // 旧上限 240s 会在正常冷构建还没结束时误判超时，把 bake 回滚成旧文件。
      if (Date.now() - t0 > 900000) throw new Error('等待路网缓存写盘超时（900s）');
      if (Date.now() - lastLog > 30000) {
        console.log(`[bake] 等待冷构建写盘 ${Math.round((Date.now() - t0) / 1000)}s`);
        lastLog = Date.now();
      }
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
    // 外部进程可能恰好在收尾 build 时改源码：先把新 bake 留一份到 archive，
    // 避免 build 失败后 catch 把整轮计算结果回滚掉；也不能放 public，
    // 否则 Vite 会把这份 82MB 临时文件再复制一遍。
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.copyFileSync(BAKE, NEW);
    fs.rmSync(TMP, { force: true });
    console.log('GZ', (gz.length / 1048576).toFixed(1), 'MB');
  } finally {
    await browser.close();
  }
}

(async () => {
  // 上次 bake 在 build 阶段崩掉时，正式文件可能已被移走，先恢复。
  if (!fs.existsSync(BAKE) && fs.existsSync(OLD)) fs.renameSync(OLD, BAKE);
  if (fs.existsSync(BAKE)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    if (fs.existsSync(OLD)) fs.rmSync(OLD, { force: true });
    fs.renameSync(BAKE, OLD);
  }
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
    fs.rmSync(NEW, { force: true });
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
