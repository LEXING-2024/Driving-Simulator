/**
 * road2 质检截图：把 lab 页按 preset 逐一拍成 PNG。
 * 用法：
 *   node tools/road2-shot.mjs                 # 全部 preset
 *   node tools/road2-shot.mjs cross t         # 指定
 *   node tools/road2-shot.mjs --url="?x=..&z=..&w=.."
 * 页面连 127.0.0.1:5173：已在跑就复用，没跑自动起一个。
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import devServer from './lib/dev-server.cjs';

const { ensureDevServer, stopDevServer } = devServer;

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'road2');
const srv = await ensureDevServer({ root: ROOT, label: 'road2-shot' });
const BASE = srv.url.replace(/\/$/, '');
const args = process.argv.slice(2);
const urlArg = args.find((a) => a.startsWith('--url='));
const presets = args.filter((a) => !a.startsWith('--'));
const list = urlArg ? ['custom'] : presets.length ? presets : ['cross', 't', 'deadend', 'fork', 'uturn', 'ring', 'multi'];

fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  protocolTimeout: 0,
  defaultViewport: { width: 1280, height: 900, deviceScaleFactor: 1 },
  args: ['--no-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});

try {
  const page = await browser.newPage();
  page.on('console', (m) => {
    const t = m.text();
    if (t.includes('error') || t.includes('Error')) console.log('[page]', t);
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));

  for (const p of list) {
    const q = urlArg ? urlArg.slice(6) : `?preset=${p}`;
    const url = `${BASE}/road2-lab.html${q}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 0 });
    await page.waitForFunction('window.__ready === true', { timeout: 120000 });
    await new Promise((r) => setTimeout(r, 250));
    const name = urlArg ? 'custom' : p;
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    const info = await page.evaluate(() => document.getElementById('info')?.textContent ?? '');
    const hud = await page.evaluate(() => document.getElementById('hud')?.textContent ?? '');
    console.log(`${name.padEnd(9)} ${path.relative(ROOT, file)}  | ${info} | ${hud}`);
  }
} finally {
  await browser.close();
  stopDevServer(srv.child);
}
