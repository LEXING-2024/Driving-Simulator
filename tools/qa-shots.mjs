// 黄金图回归：30 个固定机位（司机视角）截图 + 与基线逐像素 diff
//
//   node tools/qa-shots.mjs --update     # 建立/更新基线
//   node tools/qa-shots.mjs              # 拍当前图并与基线比较
//
// 页面连 127.0.0.1:5173：已在跑就复用，没跑自动起一个，跑完只关自己起的。
// 要用别的地址：--url=http://127.0.0.1:5173/
//
// 机位第一次运行会从 bake 里按“路名 + 里程比例”解析成具体坐标，
// 写进 .qa/shots/cameras.json；之后一直复用，保证基线稳定。
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import puppeteer from 'puppeteer-core';
import { PNG } from 'pngjs';
import devServer from './lib/dev-server.cjs';

const { ensureDevServer, stopDevServer } = devServer;

const ROOT = path.resolve(import.meta.dirname, '..');
const BAKE = path.join(ROOT, 'public/data/road-bake.json.gz');
const DIR = path.join(ROOT, '.qa/shots');
const GOLD = path.join(DIR, 'golden');
const CUR = path.join(DIR, 'current');
const CAMS = path.join(DIR, 'cameras.json');
const EXPLICIT_URL = process.argv.find((a) => a.startsWith('--url='));
const PORT = Number(process.env.RD_PORT || 5173);
let URL = EXPLICIT_URL ? EXPLICIT_URL.slice(6) : `http://127.0.0.1:${PORT}/`;
const UPDATE = process.argv.includes('--update');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const W = 1600, H = 900;

// 30 个机位：路名 + 里程比例（0=起点，1=终点）。找不到的路名会自动用“最长未用干道”补位。
const SPEC = [
  ['东进大道', 0.5], ['东进大道辅路', 0.5], ['鼎湖大道', 0.5], ['端州四路', 0.5],
  ['端州一路', 0.5], ['星湖大道', 0.5], ['宋城一路', 0.5], ['天宁北路', 0.55],
  ['建设路', 0.5], ['人民中路', 0.5], ['工农北路', 0.5], ['阅江大桥', 0.5],
  ['肇庆大桥', 0.5], ['西江大桥', 0.5], ['广佛肇高速', 0.35], ['汕湛高速', 0.4],
  ['二广高速', 0.5], ['珠三角环线高速', 0.5], ['四会大道', 0.5], ['四会大道南', 0.5],
  ['大旺大道', 0.5], ['迎宾大道', 0.5], ['商业大道', 0.5], ['工业大道', 0.5],
  ['时代大街', 0.5], ['吉庆大道', 0.5], ['永利大道', 0.5], ['贞山大道', 0.5],
  ['广封线', 0.45], ['大青线', 0.5],
];

const slug = (s) => s.replace(/[\\/:*?"<>|\s]+/g, '_');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildCameras() {
  if (fs.existsSync(CAMS)) {
    const old = JSON.parse(fs.readFileSync(CAMS, 'utf8'));
    if (Array.isArray(old) && old.length) return old;
  }
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(BAKE)));
  const T = j.baseTokens.filter((t) => t.p && t.p.length > 4 && !t.u);
  const used = new Set();
  const out = [];
  const dirAt = (t, i) => {
    const a = t.p[Math.max(0, i - 1)], b = t.p[Math.min(t.p.length - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  };
  const push = (name, t, frac) => {
    const i = Math.max(1, Math.min(t.p.length - 2, Math.round(frac * (t.p.length - 1))));
    const [dx, dz] = dirAt(t, i);
    out.push({ name, id: String(t.id), x: +t.p[i][0].toFixed(1), z: +t.p[i][1].toFixed(1), dx: +dx.toFixed(4), dz: +dz.toFixed(4) });
    used.add(t);
  };
  for (const [name, frac] of SPEC) {
    const list = T.filter((t) => t.n === name && !used.has(t)).sort((a, b) => (b.d || 0) - (a.d || 0));
    if (list.length) push(name, list[0], frac);
    else console.log(`[shots] 找不到路名「${name}」，稍后用最长干道补位`);
  }
  // 补足 30 个：按长度取未使用的命名干道
  const rest = T.filter((t) => !used.has(t) && t.n && /^(motorway|trunk|primary|secondary|tertiary)$/.test(t.c))
    .sort((a, b) => (b.d || 0) - (a.d || 0));
  for (const t of rest) {
    if (out.length >= 30) break;
    push(t.n, t, 0.5);
  }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CAMS, JSON.stringify(out, null, 1));
  console.log(`[shots] 机位 ${out.length} 个 → ${path.relative(ROOT, CAMS)}`);
  return out;
}

function diffPng(a, b) {
  const A = PNG.sync.read(fs.readFileSync(a));
  const B = PNG.sync.read(fs.readFileSync(b));
  if (A.width !== B.width || A.height !== B.height) return { pct: 100, mean: 255, note: '尺寸不一致' };
  let bad = 0, sum = 0;
  const n = A.width * A.height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = Math.max(
      Math.abs(A.data[o] - B.data[o]),
      Math.abs(A.data[o + 1] - B.data[o + 1]),
      Math.abs(A.data[o + 2] - B.data[o + 2])
    );
    sum += d;
    if (d > 16) bad++;
  }
  return { pct: (bad / n) * 100, mean: sum / n };
}

let devChild = null;
(async () => {
  if (!EXPLICIT_URL) {
    const srv = await ensureDevServer({ root: ROOT, label: 'shots' });
    URL = srv.url;
    devChild = srv.child;
  }
  fs.mkdirSync(GOLD, { recursive: true });
  fs.mkdirSync(CUR, { recursive: true });
  const cams = buildCameras().filter((c) => !ONLY || c.name.includes(ONLY));
  let b = null, p = null;
  // 每 8 个机位换一次 page：13 次 preload 之后 WebGL 上下文/显存会累积，
  // 上一个版本就是在第 13 个机位崩掉（window.__rd 变 undefined）。
  const boot = async () => {
    b = await puppeteer.launch({
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      headless: 'new', protocolTimeout: 300000,
      args: ['--no-sandbox', '--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=d3d11', `--window-size=${W},${H}`],
      defaultViewport: { width: W, height: H },
    });
    p = await b.newPage();
    p.on('pageerror', (e) => console.log('PAGEERR', e.message.slice(0, 160)));
    await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await p.waitForFunction(() => document.querySelector('.load-status')?.textContent.includes('准备就绪'), { timeout: 300000 });
    await p.waitForFunction(() => window.__rd?.world?.roads && window.__rd?.freeCam, { timeout: 180000 });
    await sleep(1200);
    await p.evaluate(() => window.__rd.ui.start());
    await sleep(1500);
  };
  const reboot = async () => {
    try { await p?.close(); } catch { /* ignore */ }
    try { await b?.close(); } catch { /* ignore */ }
    await boot();
  };
  await boot();

  // 单个机位：定位 → 等分块建好 → 摆自由视角 → 截图
  const shoot = async (c) => {
    const y = await p.evaluate((x, z) => {
      const rd = window.__rd;
      rd.vehicle.x = x; rd.vehicle.z = z;
      rd.world.preload(x, z);
      const hit = rd.world.roads.sample(x, z, 500);
      return hit ? hit.y : rd.world.geo.heightAt(x, z);
    }, c.x, c.z);
    await sleep(6000);
    await p.evaluate((x, z, y, dx, dz) => {
      window.__rd.freeCam(x - dx * 7, y + 2.6, z - dz * 7, x + dx * 90, y + 1.0, z + dz * 90);
    }, c.x, c.z, y, c.dx, c.dz);
    await sleep(1400);
    return y;
  };

  const rows = [];
  for (let i = 0; i < cams.length; i++) {
    const c = cams[i];
    if (i > 0 && i % 8 === 0) await reboot();
    let y;
    try {
      y = await shoot(c);
    } catch (e) {
      console.log('RETRY', c.name, e.message.slice(0, 100));
      await reboot();
      y = await shoot(c);
    }
    const file = `${slug(c.name)}.png`;
    const gold = path.join(GOLD, file);
    const cur = path.join(CUR, file);
    await p.screenshot({ path: UPDATE || !fs.existsSync(gold) ? gold : cur });
    if (UPDATE || !fs.existsSync(gold)) {
      rows.push({ name: c.name, file, status: 'baseline', pct: 0, mean: 0 });
      console.log('baseline', c.name, `y=${y.toFixed(1)}`);
      continue;
    }
    const d = diffPng(gold, cur);
    rows.push({ name: c.name, file, status: d.pct > 1.5 ? 'changed' : 'ok', ...d });
    console.log(d.pct > 1.5 ? 'CHANGED' : 'ok', c.name, `diff ${d.pct.toFixed(2)}% mean ${d.mean.toFixed(2)}`);
  }
  await b.close();

  const changed = rows.filter((r) => r.status === 'changed');
  const out = { generatedAt: new Date().toISOString(), total: rows.length, changed: changed.length, rows };
  fs.writeFileSync(path.join(DIR, 'report.json'), JSON.stringify(out, null, 1));
  const md = [
    '# 黄金图回归', '',
    `生成：${out.generatedAt}`, '',
    `机位 ${rows.length} · 变化 ${changed.length}`, '',
    '| 机位 | 状态 | 像素差 | 平均差 |', '| --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.name} | ${r.status} | ${r.pct.toFixed(2)}% | ${r.mean.toFixed(2)} |`),
  ].join('\n');
  fs.writeFileSync(path.join(DIR, 'report.md'), md);
  console.log(`\n[shots] ${rows.length} 机位 / ${changed.length} 变化 → .qa/shots/report.md`);
  if (changed.length && !UPDATE) process.exitCode = 1;
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => stopDevServer(devChild));
