/**
 * 路口画廊导出：一次加载，逐块截图 → outputs/road2/NN-cat-name.png
 *
 * 页面连 127.0.0.1:5173：已在跑就复用，没跑自动起一个。
 * 用法：node tools/road2-gallery-shot.mjs [--cols=1] [--scale=2]
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import devServer from './lib/dev-server.cjs';

const { ensureDevServer, stopDevServer } = devServer;

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'outputs', 'road2');
const srv = await ensureDevServer({ root: ROOT, label: 'road2-gallery' });
const BASE = srv.url.replace(/\/$/, '');
const args = process.argv.slice(2);
const cols = Number((args.find((a) => a.startsWith('--cols=')) ?? '--cols=1').slice(7));
const scale = Number((args.find((a) => a.startsWith('--scale=')) ?? '--scale=2').slice(8));

const picks = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road2-gallery.json'), 'utf8')).picks;
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT, f));

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  protocolTimeout: 0,
  defaultViewport: { width: 1480, height: 1000, deviceScaleFactor: scale },
  args: ['--no-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => {
    const t = m.text();
    if (t.includes('Error') || t.includes('error')) console.log('[page]', t);
  });
  await page.goto(`${BASE}/road2-gallery.html?cols=${cols}`, { waitUntil: 'domcontentloaded', timeout: 0 });
  await page.waitForFunction('window.__ready === true && document.querySelectorAll(".card").length > 0', { timeout: 240000 });
  await new Promise((r) => setTimeout(r, 400));

  const n = await page.evaluate(() => document.querySelectorAll('.card').length);
  for (let i = 0; i < n; i++) {
    const el = await page.$(`#p${i}`);
    if (!el) continue;
    const safe = picks[i].name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 28);
    const file = path.join(OUT, `${String(i + 1).padStart(2, '0')}-${picks[i].cat}-${safe}.png`);
    await el.screenshot({ path: file });
    console.log(path.relative(ROOT, file));
  }
  console.log('done', n);
} finally {
  await browser.close();
  stopDevServer(srv.child);
}
