// 环岛专项：统计 + 出图（全图分布 / 复杂环岛局部 / 大冲）
// 用法：node tools/draw-roundabouts.mjs
import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';

const OUT = '.qa';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const W = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const T = JSON.parse(fs.readFileSync(`${OUT}/topology.json`, 'utf8'));

const CLS_COLOR = {
  motorway: '#ff6b6b', trunk: '#ffa94d', primary: '#ffd43b',
  secondary: '#69db7c', tertiary: '#4dabf7',
  residential: '#7a8794', unclassified: '#6b7684',
  living_street: '#5c6672', service: '#4a535e',
  primary_link: '#ffd43b', secondary_link: '#69db7c', tertiary_link: '#4dabf7', trunk_link: '#ffa94d',
};
const CLS_RANK = { motorway: 7, trunk: 6, primary: 5, secondary: 4, tertiary: 3, residential: 2, unclassified: 2, living_street: 1, service: 1 };
const VEH = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway|.*_link)$/;
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// ---------- 环岛分组 ----------
const groups = new Map();
for (const r of W.roads) {
  if (!r.r) continue;
  if (!groups.has(r.r)) groups.set(r.r, []);
  groups.get(r.r).push(r);
}

const nodeById = new Map(T.nodes.map((n) => [n.id, n]));
const segById = new Map(T.segs.map((s) => [s.id, s]));

const rings = [];
for (const [id, list] of groups) {
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9, len = 0;
  const cls = new Set(), names = new Set();
  let wsum = 0, wn = 0;
  for (const r of list) {
    for (let i = 1; i < r.x.length; i++) len += Math.hypot(r.x[i][0] - r.x[i - 1][0], r.x[i][1] - r.x[i - 1][1]);
    for (const [x, z] of r.x) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
    cls.add(r.c); if (r.n) names.add(r.n); wsum += r.w; wn++;
  }
  const R = Math.max(maxX - minX, maxZ - minZ) / 2;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  if (R > 60) continue; // 五马岗桥误标

  // 环上/环内拓扑节点
  const ringNodes = T.nodes.filter((n) => Math.hypot(n.x - cx, n.z - cz) < R + 8);
  // 出腿：环上节点的 leg 指向环外
  const exitSegs = new Set();
  let exitNoTarget = 0;
  for (const n of ringNodes) {
    for (const l of n.legs) {
      const s = segById.get(l.seg);
      if (!s) continue;
      const otherId = s.from === n.id ? s.to : s.from;
      const other = nodeById.get(otherId);
      if (!other) { exitNoTarget++; continue; }
      if (Math.hypot(other.x - cx, other.z - cz) > R + 10) exitSegs.add(l.seg);
    }
  }
  const degHist = {};
  for (const n of ringNodes) degHist[n.deg] = (degHist[n.deg] || 0) + 1;

  rings.push({
    r: id, ways: list.length, R, cx, cz, len, cls: [...cls], names: [...names],
    w: wsum / wn, ringNodes, degHist, exits: exitSegs.size, exitNoTarget,
    isolated: exitSegs.size === 0,
  });
}
rings.sort((a, b) => b.R - a.R);

console.log('=== 环岛总表（' + rings.length + ' 个，按半径降序） ===');
console.log('rank  r   R(m)  way  环上Node  出腿  孤立  等级            中心');
let isoCnt = 0;
for (let i = 0; i < rings.length; i++) {
  const o = rings[i];
  if (o.isolated) isoCnt++;
  console.log(
    `${String(i + 1).padStart(2)}  ${String(o.r).padStart(2)}  ${String(o.R.toFixed(1)).padStart(5)}  ${String(o.ways).padStart(2)}   ${String(o.ringNodes.length).padStart(2)}       ${String(o.exits).padStart(2)}   ${o.isolated ? 'YES' : ' - '}   ${o.cls.join('/').padEnd(16)} (${o.cx.toFixed(0)},${o.cz.toFixed(0)})`
  );
}
console.log(`\n环上无任何拓扑 Node：${rings.filter((o) => o.ringNodes.length === 0).length} 个`);
console.log(`出腿 0 条（孤立环）：${isoCnt} 个`);
console.log(`环上节点全是 deg2（自闭合、无支路）：${rings.filter((o) => o.ringNodes.length > 0 && Object.keys(o.degHist).every((d) => d === '2')).length} 个`);
const multiNode = rings.filter((o) => o.ringNodes.length >= 4);
console.log(`环上 >=4 个 Node（被拆成多个路口）：${multiNode.length} 个，合计 ${multiNode.reduce((a, o) => a + o.ringNodes.length, 0)} 个 Node`);

fs.writeFileSync(`${OUT}/roundabout-stats.json`, JSON.stringify(rings.map((o) => ({
  r: o.r, ways: o.ways, R: +o.R.toFixed(1), cx: +o.cx.toFixed(1), cz: +o.cz.toFixed(1), len: +o.len.toFixed(1),
  cls: o.cls, names: o.names, w: +o.w.toFixed(1), ringNodes: o.ringNodes.length, degHist: o.degHist, exits: o.exits, isolated: o.isolated,
})), null, 1));

// ---------- 全图 ----------
function overviewFig() {
  const IW = 2400, IH = 1800, PAD = 60;
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const r of W.roads) {
    if (!VEH.test(r.c)) continue;
    for (const [x, z] of r.x) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
  }
  const sc = Math.min((IW - PAD * 2) / (maxX - minX), (IH - PAD * 2) / (maxZ - minZ));
  const ox = (IW - (maxX - minX) * sc) / 2 - minX * sc;
  const oz = (IH - (maxZ - minZ) * sc) / 2 - minZ * sc;
  const X = (x) => +(x * sc + ox).toFixed(1);
  const Z = (z) => +(z * sc + oz).toFixed(1);

  let base = '';
  const order = [...W.roads].filter((r) => VEH.test(r.c) && CLS_COLOR[r.c]).sort((a, b) => (CLS_RANK[a.c] || 0) - (CLS_RANK[b.c] || 0));
  for (const r of order) {
    const d = r.x.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Z(p[1])}`).join('');
    base += `<path d="${d}" stroke="${CLS_COLOR[r.c]}" stroke-width="1.5" fill="none" opacity="0.45"/>`;
  }

  let body = '';
  const labeled = rings.filter((o) => o.R >= 16);
  for (const o of rings) {
    const px = X(o.cx), pz = Z(o.cz);
    const rp = Math.max(3.2, o.R * sc);
    const col = o.isolated ? '#ff4d4f' : o.ringNodes.length >= 4 ? '#ffd43b' : '#4dd4ff';
    body += `<circle cx="${px}" cy="${pz}" r="${rp.toFixed(1)}" fill="none" stroke="${col}" stroke-width="2.4" opacity="0.95"/>`;
    body += `<circle cx="${px}" cy="${pz}" r="2.6" fill="${col}"/>`;
  }
  for (const o of labeled) {
    const px = X(o.cx), pz = Z(o.cz);
    const col = o.isolated ? '#ff4d4f' : '#c8d3de';
    const t = `r${o.r} R${o.R.toFixed(0)} ${o.ways}way`;
    body += `<text x="${(px + 8).toFixed(1)}" y="${(pz - 7).toFixed(1)}" fill="${col}" font-size="13" font-family="Microsoft YaHei">${t}</text>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IW}" height="${IH}" viewBox="0 0 ${IW} ${IH}">
  <rect width="${IW}" height="${IH}" fill="#0b1016"/>
  <text x="${IW / 2}" y="52" fill="#e6edf3" font-size="34" text-anchor="middle" font-family="Microsoft YaHei">肇庆全图环岛 · ${rings.length} 个 r 分组</text>
  <text x="${IW / 2}" y="86" fill="#7d8b99" font-size="18" text-anchor="middle" font-family="Microsoft YaHei">圆 = 环岛（按真实半径缩放）· 黄 = 环上 ≥4 个拓扑 Node · 蓝 = 环上 1–3 个 · 红 = 与路网零连接</text>
  ${base}
  ${body}
  <g transform="translate(60,${IH - 200})">
    <rect width="330" height="150" fill="#111820" stroke="#243040" rx="6"/>
    <text x="16" y="30" fill="#8b98a5" font-size="17" font-family="Microsoft YaHei">颜色</text>
    <circle cx="30" cy="58" r="6" fill="none" stroke="#ffd43b" stroke-width="2.4"/><text x="50" y="64" fill="#c8d3de" font-size="16" font-family="Microsoft YaHei">环上 ≥4 Node（被拆成多路口）</text>
    <circle cx="30" cy="90" r="6" fill="none" stroke="#4dd4ff" stroke-width="2.4"/><text x="50" y="96" fill="#c8d3de" font-size="16" font-family="Microsoft YaHei">环上 1–3 Node</text>
    <circle cx="30" cy="122" r="6" fill="none" stroke="#ff4d4f" stroke-width="2.4"/><text x="50" y="128" fill="#c8d3de" font-size="16" font-family="Microsoft YaHei">零连接（OSM 未共享节点）</text>
  </g>
</svg>`;
}

// ---------- 单环岛局部 ----------
function ringFig(o, half, note) {
  const IW = 1400, IH = 1400;
  const sc = IW / (half * 2);
  const X = (x) => +((x - o.cx + half) * sc).toFixed(1);
  const Z = (z) => +((z - o.cz + half) * sc).toFixed(1);
  const inBox = (p) => Math.abs(p[0] - o.cx) <= half && Math.abs(p[1] - o.cz) <= half;

  let body = '';
  for (const s of T.segs) {
    const pts = s.pts.filter(inBox);
    if (pts.length < 2) continue;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Z(p[1])}`).join('');
    const col = CLS_COLOR[s.c] || '#667';
    body += `<path d="${d}" stroke="${col}" stroke-width="${Math.max(4, (s.w || 6) * sc * 0.55).toFixed(1)}" fill="none" opacity="0.22"/>`;
    body += `<path d="${d}" stroke="${col}" stroke-width="1.5" fill="none" opacity="0.9"/>`;
  }

  // 环带
  const ro = (o.R + o.w / 2) * sc, ri = Math.max(1, (o.R - o.w / 2) * sc);
  const px = X(o.cx), pz = Z(o.cz);
  body += `<path d="M${(px - ro).toFixed(1)} ${pz.toFixed(1)}A${ro.toFixed(1)} ${ro.toFixed(1)} 0 1 0 ${(px + ro).toFixed(1)} ${pz.toFixed(1)}A${ro.toFixed(1)} ${ro.toFixed(1)} 0 1 0 ${(px - ro).toFixed(1)} ${pz.toFixed(1)}ZM${(px - ri).toFixed(1)} ${pz.toFixed(1)}A${ri.toFixed(1)} ${ri.toFixed(1)} 0 1 1 ${(px + ri).toFixed(1)} ${pz.toFixed(1)}A${ri.toFixed(1)} ${ri.toFixed(1)} 0 1 1 ${(px - ri).toFixed(1)} ${pz.toFixed(1)}Z" fill="#ffd43b" fill-rule="evenodd" opacity="0.16"/>`;
  body += `<circle cx="${px}" cy="${pz}" r="${ri.toFixed(1)}" fill="#0b1016" opacity="0.6"/>`;

  // 环上节点 + 出腿
  let marks = '';
  for (const n of o.ringNodes) {
    const nx = X(n.x), nz = Z(n.z);
    const col = n.deg >= 4 ? '#4dd4ff' : '#ffd43b';
    marks += `<circle cx="${nx}" cy="${nz}" r="${n.deg >= 4 ? 9 : 7}" fill="${col}" opacity="0.95"/>`;
    marks += `<text x="${nx}" y="${(nz + 4).toFixed(1)}" fill="#0b1016" font-size="11" text-anchor="middle" font-family="Consolas,monospace" font-weight="700">${n.deg}</text>`;
    for (const l of n.legs) {
      const s = segById.get(l.seg);
      if (!s) continue;
      const other = nodeById.get(s.from === n.id ? s.to : s.from);
      if (!other) continue;
      const dOut = Math.hypot(other.x - o.cx, other.z - o.cz);
      if (dOut <= o.R + 10) continue;
      const ux = Math.sin(l.bearing), uz = -Math.cos(l.bearing);
      const L = 70;
      const ex = nx + ux * L, ez = nz + uz * L;
      marks += `<line x1="${nx}" y1="${nz}" x2="${ex.toFixed(1)}" y2="${ez.toFixed(1)}" stroke="${CLS_COLOR[l.c] || '#98a'}" stroke-width="3" opacity="1"/>`;
      marks += `<circle cx="${ex.toFixed(1)}" cy="${ez.toFixed(1)}" r="4" fill="${CLS_COLOR[l.c] || '#98a'}"/>`;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IW}" height="${IH}" viewBox="0 0 ${IW} ${IH}">
  <rect width="${IW}" height="${IH}" fill="#0b1016"/>
  <text x="40" y="50" fill="#e6edf3" font-size="26" font-family="Microsoft YaHei">环岛 r=${o.r} · R=${o.R.toFixed(1)}m · ${o.ways} 条 way</text>
  <text x="40" y="80" fill="#ffd43b" font-size="16" font-family="Microsoft YaHei">${esc(note)}</text>
  ${body}
  ${marks}
  <text x="40" y="${IH - 34}" fill="#5f6b78" font-size="14" font-family="Consolas,monospace">中心 (${o.cx.toFixed(0)}, ${o.cz.toFixed(0)}) · 视野 ${(half * 2).toFixed(0)}m · 圆内数字 = 该 Node 腿数 · 射线 = 出腿方向</text>
</svg>`;
}

// ---------- 区域图（大冲） ----------
function areaFig(cx, cz, half, title, sub, drawTitle = true) {
  const IW = 1400, IH = 1400;
  const sc = IW / (half * 2);
  const X = (x) => +((x - cx + half) * sc).toFixed(1);
  const Z = (z) => +((z - cz + half) * sc).toFixed(1);
  const inBox = (p) => Math.abs(p[0] - cx) <= half && Math.abs(p[1] - cz) <= half;

  let body = '';
  const list = [...W.roads].filter((r) => VEH.test(r.c) && CLS_COLOR[r.c]).sort((a, b) => (CLS_RANK[a.c] || 0) - (CLS_RANK[b.c] || 0));
  for (const r of list) {
    if (!r.x.some(inBox)) continue;
    const d = r.x.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Z(p[1])}`).join('');
    const isBridge = r.b === 1;
    const isLink = /_link$/.test(r.c);
    const col = isBridge ? '#eef4fb' : CLS_COLOR[r.c];
    const wid = Math.max(4, r.w * sc * 0.55);
    if (isBridge) {
      body += `<path d="${d}" stroke="#0b1016" stroke-width="${(wid + 6).toFixed(1)}" fill="none" opacity="0.9"/>`;
      body += `<path d="${d}" stroke="${col}" stroke-width="${wid.toFixed(1)}" fill="none" opacity="0.8"/>`;
      body += `<path d="${d}" stroke="#8fa6bd" stroke-width="1.2" fill="none" stroke-dasharray="6 5" opacity="0.95"/>`;
    } else {
      body += `<path d="${d}" stroke="${col}" stroke-width="${wid.toFixed(1)}" fill="none" opacity="0.2"/>`;
      body += `<path d="${d}" stroke="${col}" stroke-width="1.5" fill="none"${isLink ? ' stroke-dasharray="8 5"' : ''} opacity="0.92"/>`;
    }
  }

  let marks = '';
  const near = T.nodes.filter((n) => Math.abs(n.x - cx) <= half && Math.abs(n.z - cz) <= half && n.deg >= 3).sort((a, b) => b.deg - a.deg);
  const kept = [];
  for (const n of near) {
    const nx = X(n.x), nz = Z(n.z);
    if (kept.some((k) => Math.hypot(X(k.x) - nx, Z(k.z) - nz) < 54)) continue;
    kept.push(n);
    const col = n.deg >= 5 ? '#ff4dd2' : n.deg === 4 ? '#4dd4ff' : '#ffd43b';
    const R = n.deg >= 5 ? 14 : n.deg === 4 ? 11 : 8;
    marks += `<circle cx="${nx}" cy="${nz}" r="${R + 6}" fill="none" stroke="${col}" stroke-width="1.2" opacity="0.4"/>`;
    marks += `<circle cx="${nx}" cy="${nz}" r="${R}" fill="${col}" opacity="0.95"/>`;
    marks += `<text x="${nx}" y="${(nz + 4).toFixed(1)}" fill="#0b1016" font-size="12" text-anchor="middle" font-family="Consolas,monospace" font-weight="700">${n.deg}</text>`;
    const label = `${n.deg}腿`;
    marks += `<text x="${nx}" y="${(nz - R - 8).toFixed(1)}" fill="${col}" font-size="14" text-anchor="middle" font-family="Microsoft YaHei">${label}</text>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IW}" height="${IH}" viewBox="0 0 ${IW} ${IH}">
  <rect width="${IW}" height="${IH}" fill="#0b1016"/>
  ${drawTitle ? `<text x="40" y="82" fill="#e6edf3" font-size="26" font-family="Microsoft YaHei">${esc(title)}</text>
  <text x="40" y="112" fill="#7d8b99" font-size="15" font-family="Microsoft YaHei">${half * 2}m 内 deg≥4 节点 ${T.nodes.filter((n) => Math.abs(n.x - cx) <= half && Math.abs(n.z - cz) <= half && n.deg >= 4).length} 个 · 白/虚线圈 = 桥（b=1）· 细虚线 = 匝道（*_link）</text>` : ''}
  ${body}
  ${marks}
  <g transform="translate(40,${IH - 128})">
    <rect x="-12" y="-26" width="380" height="104" fill="#111820" stroke="#243040" rx="6" opacity="0.92"/>
    <text x="0" y="2" fill="#eef4fb" font-size="15" font-family="Microsoft YaHei">白 = 桥 / 高架（b=1）</text>
    <text x="0" y="32" fill="#c8d3de" font-size="15" font-family="Microsoft YaHei">细虚线 = 匝道（*_link）</text>
    <text x="0" y="62" fill="#c8d3de" font-size="15" font-family="Microsoft YaHei">实心圆 = Node，数字 = 腿数</text>
  </g>
  <text x="40" y="${IH - 22}" fill="#5f6b78" font-size="13" font-family="Consolas,monospace">中心 (${cx.toFixed(0)}, ${cz.toFixed(0)}) · 视野 ${(half * 2).toFixed(0)}m</text>
</svg>`;
}

// ---------- 截图 ----------
async function shot(svg, name, w, h, header = '') {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#0b1016;overflow:hidden}svg{display:block}${header ? '.hdr{position:absolute;left:40px;z-index:5;font-family:"Microsoft YaHei",sans-serif}' : ''}</style></head><body>${header}${svg}</body></html>`;
  const f = `${OUT}/${name}.html`;
  fs.writeFileSync(f, html);
  const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu'], defaultViewport: { width: w, height: h } });
  const page = await browser.newPage();
  await page.goto('file:///' + path.resolve(f).replace(/\\/g, '/'), { waitUntil: 'load' });
  await page.screenshot({ path: `${OUT}/${name}.png` });
  await browser.close();
  console.log('wrote', `${OUT}/${name}.png`);
}

// ---------- 执行 ----------
const tasks = [];
tasks.push(['环岛全图', overviewFig(), 'roundabout-overview', 2400, 1800]);

// 固定挑 4 个：节点最多 + 多腿最多 + 最典型
const PICKS = [21, 4, 22, 14];
const top = PICKS.map((id) => rings.find((o) => o.r === id)).filter(Boolean);
top.forEach((o, i) => {
  const half = Math.max(120, Math.min(420, o.R * 4));
  const note = `拓扑上被拆成 ${o.ringNodes.length} 个独立 Node（deg: ${JSON.stringify(o.degHist)}），出腿 ${o.exits} 条`;
  tasks.push([`环岛 ${i + 1} r=${o.r}`, ringFig(o, half, note), `roundabout-ring-${i + 1}-r${o.r}`, 1400, 1400]);
});

// 大冲
const dachongHeader = `<div class="hdr" style="top:28px;color:#e6edf3;font-size:26px">大冲 · 东进大道 × 鼎湖大道（立交，不是路口）</div>
<div class="hdr" style="top:72px;color:#ffd43b;font-size:15px">1240m 内 deg≥4 节点 6 个 · 白/虚线圈 = 桥（b=1）· 细虚线 = 匝道（*_link）</div>`;
tasks.push(['大冲', areaFig(4300, -9426, 620, '', null, false), 'roundabout-dachong', 1400, 1400, dachongHeader]);

for (const [label, svg, name, w, h, header] of tasks) {
  console.log('drawing', label, '->', name);
  await shot(svg, name, w, h, header);
}
console.log('done');
