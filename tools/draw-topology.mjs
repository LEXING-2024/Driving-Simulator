// 把拓扑数据画成图：全图（slim）+ 局部（full：多岔 / 环岛 / 桥头）。
// 用法：node tools/draw-topology.mjs
import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';

const OUT = '.qa';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const slim = JSON.parse(fs.readFileSync(`${OUT}/topology-slim.json`, 'utf8'));
const full = JSON.parse(fs.readFileSync(`${OUT}/topology.json`, 'utf8'));

const CLS_COLOR = {
  motorway: '#ff6b6b', trunk: '#ffa94d', primary: '#ffd43b',
  secondary: '#69db7c', tertiary: '#4dabf7',
  residential: '#7a8794', unclassified: '#6b7684',
  living_street: '#5c6672', service: '#4a535e', busway: '#4dabf7',
};
const CLS_W = { motorway: 2.6, trunk: 2.2, primary: 1.9, secondary: 1.5, tertiary: 1.2 };
const CLS_RANK = { motorway: 7, trunk: 6, primary: 5, secondary: 4, tertiary: 3, residential: 2, unclassified: 2, living_street: 1, service: 1, busway: 3 };

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// ---------- 全图 ----------
function overview() {
  const W = 2400, H = 2400, PAD = 70;
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const s of slim.segs) for (const p of s.pts) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
  }
  const sc = Math.min((W - PAD * 2) / (maxX - minX), (H - PAD * 2) / (maxZ - minZ));
  const ox = (W - (maxX - minX) * sc) / 2 - minX * sc;
  const oz = (H - (maxZ - minZ) * sc) / 2 - minZ * sc;
  const X = (x) => +(x * sc + ox).toFixed(1);
  const Z = (z) => +(z * sc + oz).toFixed(1);

  let body = '';
  const order = [...slim.segs].sort((a, b) => (CLS_RANK[a.c] || 0) - (CLS_RANK[b.c] || 0));
  for (const s of order) {
    if (!CLS_COLOR[s.c]) continue;
    const d = s.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Z(p[1])}`).join('');
    const w = CLS_W[s.c] || 0.55;
    body += `<path d="${d}" stroke="${CLS_COLOR[s.c]}" stroke-width="${w}" fill="none" opacity="${CLS_W[s.c] ? 0.95 : 0.42}"/>`;
  }
  for (const n of slim.nodes) {
    const r = n.deg >= 5 ? 3.6 : n.deg === 4 ? 2.2 : 1.2;
    const col = n.deg >= 5 ? '#ff4dd2' : n.deg === 4 ? '#4dd4ff' : '#c8d3de';
    body += `<circle cx="${X(n.x)}" cy="${Z(n.z)}" r="${r}" fill="${col}" opacity="0.92"/>`;
  }

  const legend = [
    ['motorway', '高速'], ['trunk', '快速'], ['primary', '主干'],
    ['secondary', '次干'], ['tertiary', '支路'], ['residential', '居住区'], ['service', '服务道'],
  ].map(([c, label], i) => `
    <g transform="translate(70,${150 + i * 30})">
      <rect x="0" y="-8" width="34" height="4" fill="${CLS_COLOR[c]}"/>
      <text x="46" y="0" fill="#c8d3de" font-size="19" font-family="Microsoft YaHei">${label} ${c}</text>
    </g>`).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#0b1016"/>
  <text x="${W / 2}" y="66" fill="#e6edf3" font-size="38" text-anchor="middle" font-family="Microsoft YaHei" >肇庆路网拓扑 · Node / Segment</text>
  <text x="${W / 2}" y="108" fill="#7d8b99" font-size="19" text-anchor="middle" font-family="Microsoft YaHei">${slim.segs.length.toLocaleString()} 段车行道 · ${slim.nodes.length.toLocaleString()} 个 3 腿以上节点 · ${slim.routes.length.toLocaleString()} 条命名 Route</text>
  ${body}
  ${legend}
  <g transform="translate(${W - 350},${H - 220})">
    <rect width="280" height="160" fill="#111820" stroke="#243040" rx="6"/>
    <text x="18" y="34" fill="#8b98a5" font-size="18" font-family="Microsoft YaHei">节点（按腿数）</text>
    <circle cx="30" cy="68" r="1.5" fill="#c8d3de"/><text x="48" y="74" fill="#c8d3de" font-size="17" font-family="Microsoft YaHei">3 腿 T 形</text>
    <circle cx="30" cy="100" r="2.4" fill="#4dd4ff"/><text x="48" y="106" fill="#c8d3de" font-size="17" font-family="Microsoft YaHei">4 腿 十字</text>
    <circle cx="30" cy="132" r="4" fill="#ff4dd2"/><text x="48" y="138" fill="#c8d3de" font-size="17" font-family="Microsoft YaHei">5+ 腿 多岔</text>
  </g>
</svg>`;
}

// ---------- 局部 ----------
function local(cx, cz, half, title, sub, data = full) {
  const W = 1400, H = 1400;
  const sc = W / (half * 2);
  const X = (x) => +((x - cx + half) * sc).toFixed(1);
  const Z = (z) => +((z - cz + half) * sc).toFixed(1);
  const inBox = (p) => Math.abs(p[0] - cx) <= half && Math.abs(p[1] - cz) <= half;

  let body = '';
  for (const s of data.segs) {
    const pts = s.pts.filter(inBox);
    if (pts.length < 2) continue;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Z(p[1])}`).join('');
    const col = CLS_COLOR[s.c] || '#556';
    const wid = Math.max(3, (s.w || 6) * sc * 0.6);
    body += `<path d="${d}" stroke="${col}" stroke-width="${wid.toFixed(1)}" fill="none" opacity="0.28"/>`;
    body += `<path d="${d}" stroke="${col}" stroke-width="1.4" fill="none" opacity="0.95"/>`;
  }

  // 环岛：按 r 分组画成圆环（中央岛挖空）
  const ringGroups = new Map();
  for (const s of data.segs) {
    if (!s.r || !s.pts.some(inBox)) continue;
    let g = ringGroups.get(s.r);
    if (!g) ringGroups.set(s.r, (g = []));
    g.push(s);
  }
  for (const [, arr] of ringGroups) {
    let cx0 = 0, cz0 = 0, cnt = 0, rmax = 0;
    for (const s of arr) for (const p of s.pts) { cx0 += p[0]; cz0 += p[1]; cnt++; }
    cx0 /= cnt; cz0 /= cnt;
    for (const s of arr) for (const p of s.pts) rmax = Math.max(rmax, Math.hypot(p[0] - cx0, p[1] - cz0));
    const wid = arr.reduce((a, s) => a + (s.w || 7), 0) / arr.length;
    const ro = rmax + wid / 2, ri = Math.max(0.5, rmax - wid / 2);
    const cxp = X(cx0), czp = Z(cz0);
    const rps = ro * sc, rpi = ri * sc;
    body += `<path d="M${(cxp - rps).toFixed(1)} ${czp.toFixed(1)}A${rps.toFixed(1)} ${rps.toFixed(1)} 0 1 0 ${(cxp + rps).toFixed(1)} ${czp.toFixed(1)}A${rps.toFixed(1)} ${rps.toFixed(1)} 0 1 0 ${(cxp - rps).toFixed(1)} ${czp.toFixed(1)}ZM${(cxp - rpi).toFixed(1)} ${czp.toFixed(1)}A${rpi.toFixed(1)} ${rpi.toFixed(1)} 0 1 1 ${(cxp + rpi).toFixed(1)} ${czp.toFixed(1)}A${rpi.toFixed(1)} ${rpi.toFixed(1)} 0 1 1 ${(cxp - rpi).toFixed(1)} ${czp.toFixed(1)}Z" fill="#ffd43b" fill-rule="evenodd" opacity="0.22"/>`;
    body += `<circle cx="${cxp.toFixed(1)}" cy="${czp.toFixed(1)}" r="${rpi.toFixed(1)}" fill="#0b1016" opacity="0.55"/>`;
  }

  const near = data.nodes
    .filter((n) => Math.abs(n.x - cx) <= half * 0.92 && Math.abs(n.z - cz) <= half * 0.92 && n.deg >= 3)
    .sort((a, b) => b.deg - a.deg);
  // 密集节点去重：40px 内只保留腿数最大的那个的标签
  const kept = [];
  for (const n of near) {
    const px0 = X(n.x), pz0 = Z(n.z);
    if (kept.some((k) => Math.hypot(X(k.x) - px0, Z(k.z) - pz0) < 46)) continue;
    kept.push(n);
  }

  const taken = [];
  const hits = (r) => taken.some((t) => !(r.x2 < t.x1 || r.x1 > t.x2 || r.y2 < t.y1 || r.y1 > t.y2));

  let marks = '';
  for (const n of near) {
    const px = X(n.x), pz = Z(n.z);
    const R = n.deg >= 5 ? 13 : n.deg === 4 ? 10 : 7;
    const col = n.deg >= 5 ? '#ff4dd2' : n.deg === 4 ? '#4dd4ff' : '#ffd43b';
    for (const leg of n.legs) {
      const b = leg.bearing;
      const ux = Math.sin(b), uz = -Math.cos(b);
      const L = 46;
      const ex = px + ux * L, ez = pz + uz * L;
      marks += `<line x1="${px}" y1="${pz}" x2="${ex.toFixed(1)}" y2="${ez.toFixed(1)}" stroke="${CLS_COLOR[leg.c] || '#98a'}" stroke-width="2.6" opacity="0.95"/>`;
      marks += `<circle cx="${ex.toFixed(1)}" cy="${ez.toFixed(1)}" r="2.8" fill="${CLS_COLOR[leg.c] || '#98a'}"/>`;
    }
    marks += `<circle cx="${px}" cy="${pz}" r="${R}" fill="${col}" opacity="0.95"/>`;
    marks += `<circle cx="${px}" cy="${pz}" r="${R + 5}" fill="none" stroke="${col}" stroke-width="1.2" opacity="0.45"/>`;
    if (!kept.includes(n)) continue;

    const label = n.deg >= 5 ? `${n.deg}腿 多岔` : n.deg === 4 ? '4腿 十字' : '3腿 T形';
    const lw = label.length * 10;
    const ly = pz < 130 ? pz + R + 26 : pz - R - 12;
    const box = { x1: px - lw / 2, x2: px + lw / 2, y1: ly - 16, y2: ly + 5 };
    if (pz > 110 && !hits(box)) {
      taken.push(box);
      marks += `<text x="${px}" y="${ly.toFixed(1)}" fill="${col}" font-size="17" text-anchor="middle" font-family="Microsoft YaHei" font-weight="600">${label}</text>`;
    }
    // id 只对 5+ 腿节点显示，且避让
    if (n.deg >= 5) {
      const idText = String(n.id);
      const iw = idText.length * 8;
      const iy = ly > pz ? ly + 24 : ly - 24;
      const ibox = { x1: px - iw / 2, x2: px + iw / 2, y1: iy - 13, y2: iy + 3 };
      if (!hits(ibox)) {
        taken.push(ibox);
        marks += `<text x="${px}" y="${iy.toFixed(1)}" fill="#8b98a5" font-size="13" text-anchor="middle" font-family="Consolas,monospace">${idText}</text>`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#0b1016"/>
  <text x="40" y="52" fill="#e6edf3" font-size="26" font-family="Microsoft YaHei" >${esc(title)}</text>
  <text x="40" y="82" fill="#7d8b99" font-size="15" font-family="Microsoft YaHei">${esc(sub)}</text>
  ${body}
  ${marks}
  <text x="40" y="${H - 34}" fill="#5f6b78" font-size="14" font-family="Consolas,monospace">中心 (${cx.toFixed(0)}, ${cz.toFixed(0)}) · 视野 ${(half * 2).toFixed(0)}m · 宽线=路面宽度 · 细线=中心线 · 射线=Leg 方向 · 圆=Node</text>
</svg>`;
}

// ---------- Turn 图：一个路口的所有转向关系 ----------
function turnFig(node, data, half) {
  const W = 1200, H = 1200;
  const sc = W / (half * 2);
  const X = (x) => +((x - node.x + half) * sc).toFixed(1);
  const Z = (z) => +((z - node.z + half) * sc).toFixed(1);
  const px = X(node.x), pz = Z(node.z);
  const inBox = (p) => Math.abs(p[0] - node.x) <= half && Math.abs(p[1] - node.z) <= half;

  let body = '';
  for (const s of data.segs) {
    const pts = s.pts.filter(inBox);
    if (pts.length < 2) continue;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Z(p[1])}`).join('');
    body += `<path d="${d}" stroke="${CLS_COLOR[s.c] || '#556'}" stroke-width="2" fill="none" opacity="0.28"/>`;
  }

  const R = 330;
  const legs = node.legs.map((l) => {
    const ux = Math.sin(l.bearing), uz = -Math.cos(l.bearing);
    return { ...l, ux, uz, ex: px + ux * R, ez: pz + uz * R };
  });

  let arcs = '';
  const MV = { t: ['#69db7c', '直行'], r: ['#ffa94d', '右转'], l: ['#4dabf7', '左转'], u: ['#ff6b6b', '掉头'] };
  const RAD = { t: 0.52, r: 0.72, l: 0.92, u: 1.1 };
  const norm = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  for (let i = 0; i < legs.length; i++) {
    for (let j = 0; j < legs.length; j++) {
      if (i === j) continue;
      const A = legs[i], B = legs[j];
      const inB = norm(A.bearing + Math.PI);
      const d = norm(B.bearing - inB);
      const ad = Math.abs(d);
      const mv = ad < Math.PI / 4 ? 't' : ad > (Math.PI * 3) / 4 ? 'u' : d > 0 ? 'r' : 'l';
      let ok = true;
      if (A.o === 1 && A.end !== 1) ok = false;
      if (B.o === 1 && B.end !== 0) ok = false;
      if (mv === 'u') ok = false;
      const k = RAD[mv];
      const ax = px + A.ux * R * k, az = pz + A.uz * R * k;
      const bx = px + B.ux * R * k, bz = pz + B.uz * R * k;
      // 控制点取两端中点再向外推，弧贴在外侧角上，不穿路口中心
      const m0x = (ax + bx) / 2, m0z = (az + bz) / 2;
      const vx = m0x - px, vz = m0z - pz;
      const vl = Math.hypot(vx, vz) || 1;
      const mx = m0x + (vx / vl) * 34, mz = m0z + (vz / vl) * 34;
      const col = MV[mv][0];
      arcs += `<path d="M${ax.toFixed(1)} ${az.toFixed(1)} Q${mx.toFixed(1)} ${mz.toFixed(1)} ${bx.toFixed(1)} ${bz.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${ok ? 2.6 : 1.4}" opacity="${ok ? 0.85 : 0.3}" ${ok ? '' : 'stroke-dasharray="6 6"'}/>`;
    }
  }

  let legMarks = '';
  for (const l of legs) {
    const col = CLS_COLOR[l.c] || '#98a';
    legMarks += `<line x1="${px}" y1="${pz}" x2="${l.ex.toFixed(1)}" y2="${l.ez.toFixed(1)}" stroke="${col}" stroke-width="9" opacity="0.16"/>`;
    legMarks += `<line x1="${px}" y1="${pz}" x2="${l.ex.toFixed(1)}" y2="${l.ez.toFixed(1)}" stroke="${col}" stroke-width="2" opacity="0.9"/>`;
    legMarks += `<circle cx="${l.ex.toFixed(1)}" cy="${l.ez.toFixed(1)}" r="5" fill="${col}"/>`;
    const tx = px + l.ux * (R + 34), tz = pz + l.uz * (R + 34);
    const anchor = l.ux > 0.3 ? 'start' : l.ux < -0.3 ? 'end' : 'middle';
    legMarks += `<text x="${tx.toFixed(1)}" y="${tz.toFixed(1)}" fill="${col}" font-size="17" text-anchor="${anchor}" font-family="Microsoft YaHei" font-weight="600">${esc(l.c)} ${l.l}车道 ${l.o ? '单行' : '双向'}</text>`;
  }

  const legend = [['t', '直行'], ['r', '右转'], ['l', '左转'], ['u', '掉头']]
    .map(([k, name], i) => `<g transform="translate(40,${H - 150 + i * 26})"><rect x="0" y="-9" width="30" height="3" fill="${MV[k][0]}"/><text x="40" y="0" fill="#c8d3de" font-size="16" font-family="Microsoft YaHei">${name}</text></g>`)
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#0b1016"/>
  <text x="40" y="52" fill="#e6edf3" font-size="26" font-family="Microsoft YaHei" font-weight="700">转向关系图 · Node ${node.id}</text>
  <text x="40" y="82" fill="#7d8b99" font-size="15" font-family="Microsoft YaHei">${node.deg} 腿 · ${legs.length * (legs.length - 1)} 个 Turn · 实线=允许，虚线=禁止（单行/掉头）</text>
  ${body}
  ${arcs}
  ${legMarks}
  <circle cx="${px}" cy="${pz}" r="14" fill="#ff4dd2"/>
  <circle cx="${px}" cy="${pz}" r="22" fill="none" stroke="#ff4dd2" stroke-width="1.4" opacity="0.5"/>
  ${legend}
</svg>`;
}

// ---------- 截图 ----------
async function shot(svg, name, w, h) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#0b1016;overflow:hidden}</style></head><body>${svg}</body></html>`;
  const file = `${OUT}/${name}.html`;
  fs.writeFileSync(file, html);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new', protocolTimeout: 240000,
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
    defaultViewport: { width: w, height: h },
  });
  const page = await browser.newPage();
  const abs = path.resolve(file).replace(/\\/g, '/');
  await page.goto('file:///' + abs, { waitUntil: 'load', timeout: 120000 });
  await new Promise((r) => setTimeout(r, 500));
  await page.screenshot({ path: `${OUT}/${name}.png` });
  await browser.close();
  console.log(`[shot] ${name}.png  ${w}x${h}`);
}

// 选一个桥头：bridgehead 且 3 腿以上
const bh = full.nodes.find((n) => n.kind === 'bridgehead' && n.deg >= 3 && Math.abs(n.x) < 12000 && n.z > -30000);
console.log('[bridgehead]', bh ? `${bh.id} @ ${bh.x},${bh.z} deg=${bh.deg}` : 'none');

// 选一个 4 腿十字做转向图：端州附近、等级高、四条腿都是车行道
const crosses = full.nodes
  .filter((n) => n.kind === 'cross' && n.deg === 4 && n.legs.every((l) => l.o === 0))
  .sort((a, b) => {
    const rank = (x) => x.legs.reduce((s, l) => s + (CLS_RANK[l.c] || 0), 0);
    const da = Math.hypot(a.x + 2500, a.z + 2500);
    const db = Math.hypot(b.x + 2500, b.z + 2500);
    return (rank(b) - rank(a)) * 10 + (da - db) / 1000;
  });
const crossNode = crosses[0];
console.log('[cross]', crossNode ? `${crossNode.id} @ ${crossNode.x},${crossNode.z}` : 'none');

const jobs = [];
jobs.push(['topology-overview', overview(), 2400, 2400]);
jobs.push(['topology-local-multi', local(-869, -6264, 105, '多岔口拓扑 · 5 腿 Node', '中心是 5 腿 multi；四周是 T 形与十字；射线是每条 Leg 的实际方向'), 1400, 1400]);
jobs.push(['topology-local-roundabout', local(-2096, -1819, 120, '环岛拓扑 · Roundabout r=22', '环道 8 条 way / 半径约 30m；环岛应是单一 face，进口边线与其求交'), 1400, 1400]);
if (bh) jobs.push(['topology-local-bridge', local(bh.x, bh.z, 180, `桥头拓扑 · Bridgehead ${bh.id}`, '桥腿（b=1）与地面腿挂在同一 Node；层不同，不能当平交处理'), 1400, 1400]);
if (crossNode) jobs.push(['topology-local-turns', turnFig(crossNode, full, 150), 1200, 1200]);

for (const [name, svg, w, h] of jobs) await shot(svg, name, w, h);
console.log('done');
