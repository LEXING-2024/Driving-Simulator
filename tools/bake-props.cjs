const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const PORT = 4186;
const URL = `http://127.0.0.1:${PORT}/`;
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const OUT_DIR = path.join(ROOT, 'public', 'data');

function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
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
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
}

function writeGzip(name, obj) {
  const raw = Buffer.from(JSON.stringify(obj));
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(path.join(OUT_DIR, name), gz);
  console.log(`${name}: raw ${(raw.length / 1048576).toFixed(1)}MB → gz ${(gz.length / 1048576).toFixed(2)}MB`);
}

(async () => {
  run(NPM, ['run', 'build']);
  const preview = spawn(NPM, ['run', 'preview', '--', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  const profile = path.join(ROOT, '.qa', `chrome-props-${Date.now()}`);
  fs.rmSync(profile, { recursive: true, force: true });
  try {
    await waitHttp(URL);
    const browser = await puppeteer.launch({
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: 'new',
      protocolTimeout: 0,
      userDataDir: profile,
      args: [
        '--no-sandbox', '--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=default',
        '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-features=CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess',
      ],
      defaultViewport: { width: 1600, height: 862 },
    });
    try {
      const page = await browser.newPage();
      page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
      await page.goto(`${URL}?dumpProps=1`, { waitUntil: 'domcontentloaded', timeout: 0 });
      let ready = false;
      for (let i = 0; i < 360; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        ready = await page.evaluate(() => {
          const w = window.__rd && window.__rd.world;
          return !!(w && w.props && w.props.guardrailPlan && w.props.guardrailPlan.length && w.nature);
        }).catch(() => false);
        if (ready) break;
      }
      if (!ready) throw new Error('等待 Props/Nature 现算超时');
      const data = await page.evaluate(() => {
        const w = window.__rd.world;
        return {
          props: {
            schema: 1,
            version: '2026-12-02.1',
            lights: w.props.lightPoints,
            guardrails: w.props.guardrailPlan,
          },
          nature: {
            schema: 1,
            version: '2026-12-02.1',
            trees: w.nature.treePositions,
          },
        };
      });
      console.log(`lights ${data.props.lights.length} / guardrailRuns ${data.props.guardrails.length} / trees ${data.nature.trees.length}`);
      writeGzip('props-bake.json.gz', data.props);
      writeGzip('nature-bake.json.gz', data.nature);
    } finally {
      await browser.close();
    }
  } finally {
    killTree(preview);
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
