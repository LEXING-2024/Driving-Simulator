/**
 * road3 质检截图：把 lab 页按 preset / 指定坐标拍成 PNG。
 * 用法：
 *   node tools/road3-shot.mjs cross t multi
 *   node tools/road3-shot.mjs --x=7006 --z=796 --w=95 --name=big4 [--mouth=1] [--paint=0]
 * 页面连 127.0.0.1:5173：已在跑就复用，没跑自动起一个。
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import devServer from './lib/dev-server.cjs';

const { ensureDevServer, stopDevServer } = devServer;

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'road3');
const srv = await ensureDevServer({ root: ROOT, label: 'road3-shot' });
const BASE = srv.url.replace(/\/$/, '');
const argv = process.argv.slice(2);
const opt = new Map();
const presets = [];
for (const a of argv) {
  if (a.startsWith('--')) {
    const eq = a.indexOf('=');
    if (eq < 0) opt.set(a.slice(2), '1');
    else opt.set(a.slice(2, eq), a.slice(eq + 1));
  } else presets.push(a);
}
const list = opt.has('x')
  ? ['custom']
  : opt.has('preset')
    ? [opt.get('preset')]
    : presets.length
      ? presets
      : ['cross', 't', 'multi', 'ring', 'paired', 'taper', 'deadend', 'small'];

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
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  for (const p of list) {
    const q = new URLSearchParams();
    if (opt.has('x')) {
      q.set('x', opt.get('x'));
      q.set('z', opt.get('z'));
      q.set('w', opt.get('w') ?? '95');
    } else {
      q.set('preset', p);
      if (opt.has('w')) q.set('w', opt.get('w'));
    }
    for (const k of ['paint', 'walk', 'graph', 'mouth', 'layers', 'nomerge', 'notwins', 'nosplit']) if (opt.has(k)) q.set(k, opt.get(k));
    const name = opt.get('name') ?? (opt.has('x') ? 'custom' : p);
    await page.goto(`${BASE}/road3-lab.html?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 0 });
    await page.waitForFunction('window.__ready === true', { timeout: 180000 });
    // vite 可能在首帧后整页热重载；等 HUD 真的写出统计再截图
    await new Promise((r) => setTimeout(r, 900));
    await page.waitForFunction(() => (document.getElementById('hud')?.textContent ?? '').includes('路口'), { timeout: 180000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
    await new Promise((r) => setTimeout(r, 300));
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    const info = await page.evaluate(() => document.getElementById('info')?.textContent ?? '');
    const hud = await page.evaluate(() => document.getElementById('hud')?.textContent ?? '');
    console.log(`${name.padEnd(10)} ${path.relative(ROOT, file).padEnd(22)} | ${hud} | ${info}`);
  }
} finally {
  await browser.close();
  stopDevServer(srv.child);
}


