#!/usr/bin/env node
/**
 * qa-map.mjs —— 全图结构体检（拓扑 / 断面 / 纵断面 / 地形）
 *
 * 数据源优先用构建期 bake（public/data/road-bake.json.gz，含运行时真实 elev），
 * 没有 bake 时回退 world.json（此时纵断面跳过）。
 *
 * 用法：
 *   node tools/qa-map.mjs                     全量，输出 qa-report.json + qa-report.md
 *   node tools/qa-map.mjs --only=profile      只跑某一层（topology,cross,profile,terrain）
 *   node tools/qa-map.mjs --max=40            每项检查最多保留多少条样本
 *   node tools/qa-map.mjs --strict            有 P0 时退出码 1（给 CI 用）
 *   node tools/qa-map.mjs --out=archive/qa/x  自定义输出前缀
 *
 * 判据写在每项检查的 title 里，改阈值只改文件顶部的 THRESH。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { roadSpec } from './lib/alignment.mjs';

const ROOT = process.cwd();
const BAKE = path.join(ROOT, 'public', 'data', 'road-bake.json.gz');
const WORLD = path.join(ROOT, 'public', 'data', 'world.json');
const DEM_META = path.join(ROOT, 'public', 'data', 'dem.json');
const DEM_BIN = path.join(ROOT, 'public', 'data', 'dem.bin');

const THRESH = {
  overlapFrac: 0.4,        // 一条路上 >40% 的采样点落在另一条路面内 → 判重叠
  overlapMargin: 1.5,      // 必须压进去 1.5m 以上（少于这个算贴边）
  deadEndDist: 5,          // 端点 5m 内没有任何其它路面 → 断头
  seamWarn: 0.35,          // 路口接缝高差
  seamBad: 0.8,
  gradeTol: 0.006,         // 纵坡容差 0.6%
  gradeBadMul: 1.6,        // 超过 hardMax 1.6 倍算 P0
  edgePoke: 0.8,           // 地形高出路缘 0.8m
  centerPoke: 0.35,        // 地形高出路面中心 0.35m
  bermDrop: 6.0,           // 路肩外 6.8m 内地形下落超过 6m → 路堤过陡
  bridgeClear: 2.0,        // 桥下净空低于 2m 且 fill>5 → 桥被埋
  bridgeBuried: -0.2,      // 地形高于桥面 → 直接穿模
};

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
const arg = (k, d = null) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const flag = (k) => argv.includes(`--${k}`);
const ONLY = (arg('only', 'topology,cross,profile,terrain') || '').split(',').map((s) => s.trim()).filter(Boolean);
const MAX = Number(arg('max', 40));
const OUT = arg('out', 'qa-report');

// ---------------------------------------------------------------- 基础
const sevRank = { P0: 0, P1: 1, P2: 2 };
const checks = [];
function addCheck(id, layer, title, severity, count, unit, samples = [], stats = {}) {
  if (!count) {
    checks.push({ id, layer, title, severity, count: 0, unit, samples: [], stats });
    return;
  }
  samples.sort((a, b) => (b.v ?? 0) - (a.v ?? 0));
  checks.push({ id, layer, title, severity, count, unit, samples: samples.slice(0, MAX), stats });
}

function q(arr, p) {
  if (!arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
}
const f1 = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

function loadBake() {
  if (!fs.existsSync(BAKE)) return null;
  const t0 = Date.now();
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(BAKE)));
  console.log(`[qa] bake ${(fs.statSync(BAKE).size / 1048576).toFixed(1)}MB 解析 ${Date.now() - t0}ms`);
  return j;
}

// 空间网格（按点查询，返回附近条目）
class Grid {
  constructor(cell) { this.cell = cell; this.map = new Map(); }
  key(i, j) { return `${i},${j}`; }
  insert(x, z, item) {
    const i = Math.floor(x / this.cell), j = Math.floor(z / this.cell);
    const k = this.key(i, j);
    let a = this.map.get(k);
    if (!a) { a = []; this.map.set(k, a); }
    a.push(item);
  }
  near(x, z, r, cb) {
    const i0 = Math.floor((x - r) / this.cell), i1 = Math.floor((x + r) / this.cell);
    const j0 = Math.floor((z - r) / this.cell), j1 = Math.floor((z + r) / this.cell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const a = this.map.get(this.key(i, j));
        if (a) for (const it of a) cb(it);
      }
    }
  }
}

function distToSeg(px, pz, x1, z1, x2, z2) {
  const dx = x2 - x1, dz = z2 - z1;
  const L2 = dx * dx + dz * dz;
  if (L2 < 1e-9) return Math.hypot(px - x1, pz - z1);
  let t = ((px - x1) * dx + (pz - z1) * dz) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + dx * t), pz - (z1 + dz * t));
}

const VEHICLE = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway)(_link)?$/;
const isVehicle = (c) => VEHICLE.test(c || '');
const isPath = (c) => /^(footway|pedestrian|path|cycleway|steps|track)$/.test(c || '');

// ---------------------------------------------------------------- 体检：拓扑
function checkTopology(tokens, junctions, world) {
  const byId = new Map(tokens.map((t) => [String(t.id), t]));

  // T3 退化
  {
    const bad = [];
    for (const t of tokens) {
      const n = t.p?.length || 0;
      const w = t.w || 0, l = t.l || 0;
      if (n < 2 || !(t.d > 2) || !(w > 0) || !(l >= 1)) {
        bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: Math.abs(t.d || 0), x: t.p?.[0]?.[0], z: t.p?.[0]?.[1], msg: `p=${n} d=${f1(t.d)} w=${w} l=${l}` });
      }
    }
    addCheck('T3', 'topology', '退化 token（点数 <2 / 长度 <2m / 宽或车道数非法）', 'P2', bad.length, '条', bad);
  }

  // 段网格（供重叠 / 断头 / 漏挂复用）
  const segGrid = new Grid(48);
  const segs = [];
  for (const t of tokens) {
    if (!t.p || t.p.length < 2) continue;
    const pts = t.p;
    for (let k = 0; k < pts.length - 1; k++) {
      const [x1, z1] = pts[k];
      const [x2, z2] = pts[k + 1];
      if (Math.hypot(x2 - x1, z2 - z1) < 1.0) continue;
      const s = { x1, z1, x2, z2, tid: String(t.id), layer: t.layer || 0, c: t.c };
      segs.push(s);
      // 插入 bbox 覆盖的格子
      const i0 = Math.floor(Math.min(x1, x2) / 48), i1 = Math.floor(Math.max(x1, x2) / 48);
      const j0 = Math.floor(Math.min(z1, z2) / 48), j1 = Math.floor(Math.max(z1, z2) / 48);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const key = segGrid.key(i, j);
        let a = segGrid.map.get(key);
        if (!a) { a = []; segGrid.map.set(key, a); }
        a.push(s);
      }
    }
  }

  // T1 重叠：两条可行驶道路的路面真正压在一起
  {
    const pairs = new Map(); // key -> {a,b,hits,samples,wA,wB}
    for (const t of tokens) {
      if (!isVehicle(t.c) || t.b || t.u || !t.p || t.p.length < 2) continue;
      const pts = t.p;
      let acc = 0, run = 0;
      const half = Math.min(t.maxHalf || t.w / 2, 14);
      for (let k = 0; k < pts.length - 1; k++) {
        const [x1, z1] = pts[k];
        const [x2, z2] = pts[k + 1];
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.5) continue;
        const steps = Math.max(1, Math.ceil(len / 20));
        const tx = (x2 - x1) / len, tz = (z2 - z1) / len;
        for (let s = 0; s < steps; s++) {
          const f = (s + 0.5) / steps;
          const px = x1 + (x2 - x1) * f, pz = z1 + (z2 - z1) * f;
          acc++;
          let hit = null;
          segGrid.near(px, pz, 48, (o) => {
            if (o.tid === String(t.id)) return;
            if (String(t.id) > o.tid) return; // 每对只从 id 小的一侧数一次
            if ((o.layer || 0) !== (t.layer || 0)) return;
            const ot = byId.get(o.tid);
            if (!ot || !isVehicle(ot.c)) return;
            // 被 splitSharedWidthRoads 砍半的同名双幅是「一条街的两半」，重叠是设计意图
            const srcA = world.roads?.[t.src], srcB = world.roads?.[ot.src];
            const halvedA = srcA && t.o === 1 && t.w <= srcA.w * 0.56;
            const halvedB = srcB && ot.o === 1 && ot.w <= srcB.w * 0.56;
            if (halvedA && halvedB) return;
            const odx = o.x2 - o.x1, odz = o.z2 - o.z1;
            const ol = Math.hypot(odx, odz) || 1;
            if (Math.abs((tx * odx + tz * odz) / ol) < 0.7) return; // 只比平行
            const d = distToSeg(px, pz, o.x1, o.z1, o.x2, o.z2);
            const lim = Math.min(half, (ot.maxHalf || ot.w / 2)) - THRESH.overlapMargin;
            if (d < lim && (!hit || d < hit.d)) hit = { d, o, ot };
          });
          if (hit) {
            const key = String(t.id) < hit.o.tid ? `${t.id}|${hit.o.tid}` : `${hit.o.tid}|${t.id}`;
            let p = pairs.get(key);
            if (!p) { p = { a: String(t.id), b: hit.o.tid, hits: 0, samples: 0, d: [] }; pairs.set(key, p); }
            p.hits++; p.samples = Math.max(p.samples, acc); p.d.push(hit.d);
          }
          run = hit ? run + 1 : 0;
        }
        if (run > 40) break; // 已经确认整段重叠，不再扫
      }
      // 把 samples 记成该 token 的采样总数
      for (const p of pairs.values()) if (p.a === String(t.id)) p.samples = Math.max(p.samples, acc);
    }
    const bad = [];
    for (const p of pairs.values()) {
      const frac = p.samples ? p.hits / p.samples : 0;
      if (frac < THRESH.overlapFrac || p.hits < 4) continue;
      const a = byId.get(p.a), b = byId.get(p.b);
      // 匝道（*_link）与主线在分流鼻端共用一段铺装，这是 OSM 的真实拓扑
      // （减速车道从鼻端就开始并排），不是重复绘制；两侧都是匝道的 Y 形分岔同理。
      // 这类对只记进 pairCount，不算 T1。
      if (/_link$/.test(a?.c || '') || /_link$/.test(b?.c || '')) continue;
      bad.push({
        id: `${p.a}/${p.b}`, n: `${a?.n || '(无名)'} × ${b?.n || '(无名)'}`, c: a?.c, v: Math.round(frac * 100),
        x: a?.p?.[0]?.[0], z: a?.p?.[0]?.[1],
        msg: `重叠 ${Math.round(frac * 100)}%  宽 ${f1(a?.w)}/${f1(b?.w)}  中位距 ${f1(q(p.d, 0.5))}m`,
      });
    }
    addCheck('T1', 'topology', `同层平行道路路面重叠（>${THRESH.overlapFrac * 100}% 采样点压进对方路面 ${THRESH.overlapMargin}m 以上）`, 'P1', bad.length, '对', bad, {
      pairCount: pairs.size,
    });
  }

  // T2 断头：干道端点附近没有任何其它路面
  {
    const bad = [];
    for (const t of tokens) {
      if (!/^(motorway|trunk|primary|secondary|tertiary)(_link)?$/.test(t.c || '') || !t.p || t.p.length < 2) continue;
      if (t.ra) continue;
      for (const end of [0, t.p.length - 1]) {
        const [x, z] = t.p[end];
        let best = Infinity, nearName = '';
        segGrid.near(x, z, 10, (o) => {
          if (o.tid === String(t.id)) return;
          const d = distToSeg(x, z, o.x1, o.z1, o.x2, o.z2);
          if (d < best) { best = d; nearName = byId.get(o.tid)?.n || ''; }
        });
        if (best > THRESH.deadEndDist) {
          bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: Number.isFinite(best) ? best : 999, x, z, msg: Number.isFinite(best) ? `最近路面 ${f1(best)}m（${nearName || '无名'}）` : '10m 内没有任何路面' });
        }
      }
    }
    addCheck('T2', 'topology', `干道断头端点（${THRESH.deadEndDist}m 内无其它路面，环岛除外）`, 'P2', bad.length, '处', bad);
  }

  // T4 路口进口映射失效：outside 里的 tokenIndex 必须能落到一条真的停在路口的 token 上
  {
    const bad = [];
    let synthetic = 0;
    for (const j of junctions) {
      for (const o of j.outside || []) {
        if ((o.tokenIndex | 0) < 0) { synthetic++; continue; } // -1 = 合成进口（渠化/展宽），没有对应 token
        const t = tokens[o.tokenIndex];
        const id = t ? String(t.id) : '?';
        let why = '';
        if (!t) why = `tokenIndex ${o.tokenIndex} 越界（共 ${tokens.length}）`;
        else if (!t.p || t.p.length < 2) why = 'token 几何缺失';
        else {
          const d0 = Math.hypot(t.p[0][0] - j.x, t.p[0][1] - j.z);
          const d1 = Math.hypot(t.p[t.p.length - 1][0] - j.x, t.p[t.p.length - 1][1] - j.z);
          if (Math.min(d0, d1) > (j.radius || 0) + 25) why = `端点离路口 ${f1(Math.min(d0, d1))}m（半径 ${f1(j.radius)}）`;
          else if (!isVehicle(t.c) && !/^(footway|pedestrian|path|cycleway|steps)$/.test(t.c || '')) why = `等级异常 ${t.c}`;
        }
        if (!why && !(o.width >= 2)) why = `进口宽度 ${f1(o.width)}m`;
        if (why) {
          bad.push({ id: `${j.id}/${id}`, n: t?.n || '(无名)', c: t?.c, v: Math.abs((o.width || 0) - 3.5), x: j.x, z: j.z, msg: why });
        }
      }
    }
    addCheck('T4', 'topology', '路口进口映射失效（outside.tokenIndex 越界 / 端点远离 / 进口过窄）', 'P1', bad.length, '处', bad, { synthetic });
  }
}

// ---------------------------------------------------------------- 体检：断面
function checkCross(tokens, world) {
  const byId = new Map(tokens.map((t) => [String(t.id), t]));
  const roads = world.roads || [];

  // S1 断面自洽
  {
    const bad = [];
    for (const t of tokens) {
      if (!isVehicle(t.c)) continue;
      const w = t.w || 0, l = t.l || 0;
      const laneW = l > 0 ? w / l : 0;
      // laneW 上限 4.6：4.4m 单车道是真实存在的（山区单车道、高速匝道），
      // 之前卡 4.1 把汕湛高速匝道这种正常断面判成畸形。
      if (w > 46.05 || w < 2.4 || l > 8 || laneW < 2.3 || laneW > 4.6) {
        bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: Math.abs(laneW - 3.5), x: t.p?.[0]?.[0], z: t.p?.[0]?.[1], msg: `w=${f1(w)} l=${l} laneW=${laneW.toFixed(2)}` });
      }
    }
    addCheck('S1', 'cross', '断面自洽（w/lane 合理、w≤46、l≤8、2.3≤w/l≤4.6）', 'P1', bad.length, '条', bad);
  }

  // S2 被砍半回归：token 宽度只有 OSM 原值一半时，必须真的和对向幅压在一起
  {
    const halved = [];
    for (const t of tokens) {
      if (t.o !== 1 || !isVehicle(t.c)) continue;
      const src = roads[t.src];
      if (!src || !(src.w > 0)) continue;
      if (t.w < src.w - 0.4 && t.w <= src.w * 0.56) halved.push(t);
    }
    // 段网格：放全部机动车 token —— 对幅通常是全宽 token，不能只放被砍半的
    const hGrid = new Grid(64);
    for (const t of tokens) {
      if (!isVehicle(t.c) || !t.p || t.p.length < 2) continue;
      for (let k = 0; k < t.p.length - 1; k++) {
        const [x1, z1] = t.p[k], [x2, z2] = t.p[k + 1];
        if (Math.hypot(x2 - x1, z2 - z1) < 1) continue;
        const s = { x1, z1, x2, z2, t };
        const i0 = Math.floor(Math.min(x1, x2) / 64), i1 = Math.floor(Math.max(x1, x2) / 64);
        const j0 = Math.floor(Math.min(z1, z2) / 64), j1 = Math.floor(Math.max(z1, z2) / 64);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
          const key = hGrid.key(i, j);
          let a = hGrid.map.get(key);
          if (!a) { a = []; hGrid.map.set(key, a); }
          a.push(s);
        }
      }
    }
    const bad = [];
    for (const t of halved) {
      if (!t.p || t.p.length < 2) continue;
      const bestPer = new Map();
      for (let k = 0; k < t.p.length - 1; k++) {
        const [x1, z1] = t.p[k], [x2, z2] = t.p[k + 1];
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.5) continue;
        const steps = Math.max(1, Math.ceil(len / 12));
        for (let s = 0; s < steps; s++) {
          const f = (s + 0.5) / steps;
          const px = x1 + (x2 - x1) * f, pz = z1 + (z2 - z1) * f;
          hGrid.near(px, pz, 70, (o) => {
            const ot = o.t;
            if (ot === t) return;
            if (ot.src === t.src) return;              // 同一条 OSM way 的相邻分段，不是对向幅
            if (ot.n && t.n && ot.n !== t.n) return;   // 有名字时必须同名
            // 对幅判据也看“砍半前”的宽度：两幅都被砍半时当前宽度只剩 7.3
            const ow = roads[ot.src]?.w > 0 ? roads[ot.src].w : ot.w;
            if (ow < t.w * 1.4) return;
            const d = distToSeg(px, pz, o.x1, o.z1, o.x2, o.z2);
            const key = `${ot.id}#${ot.src}`;
            const cur = bestPer.get(key);
            if (!cur || d < cur.d) bestPer.set(key, { d, ot });
          });
        }
      }
      let best = Infinity, other = null;
      for (const v of bestPer.values()) if (v.d < best) { best = v.d; other = v.ot; }
      // 判据必须用“砍半前”的原始宽度：splitSharedWidthRoads 是按 (wA+wB)/2-1 判的，
      // 用砍半后的 7.3 去算只会得到 6.3m，把 13.5m 间距的合法配对全判成回归。
      const srcT = roads[t.src], srcO = other ? roads[other.src] : null;
      const wA = srcT?.w > 0 ? srcT.w : (t.w || 0) * 2;
      const wB = srcO?.w > 0 ? srcO.w : (other?.w || 0) * 2;
      const maxGap = (wA + wB) / 2 - 1;
      if (!other || best > Math.max(maxGap, 1)) {
        const m = t.p[Math.floor(t.p.length / 2)];
        bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: other ? best - maxGap : 999, x: m[0], z: m[1], msg: other ? `原宽 ${f1(wA)}→${f1(t.w)}，最近对幅 ${f1(best)}m > 允许 ${f1(maxGap)}m（${other.id}）` : '找不到同向对幅' });
      }
    }
    addCheck('S2', 'cross', '单向幅砍半回归（半宽必须与同向对幅真的重叠）', 'P0', bad.length, '条', bad, { halved: halved.length });
  }

  // S3 同路名相邻 token 宽度阶跃
  {
    const bad = [];
    const grid = new Grid(64);
    for (const t of tokens) {
      if (!isVehicle(t.c) || !t.p?.length) continue;
      grid.insert(t.p[0][0], t.p[0][1], t);
      grid.insert(t.p[t.p.length - 1][0], t.p[t.p.length - 1][1], t);
    }
    const seen = new Set();
    for (const t of tokens) {
      if (!isVehicle(t.c) || !t.n || !t.p?.length) continue;
      for (const end of [0, t.p.length - 1]) {
        const [x, z] = t.p[end];
        grid.near(x, z, 12, (o) => {
          if (String(o.id) === String(t.id) || o.n !== t.n) return;
          if (Math.abs((o.w || 0) - (t.w || 0)) < 6) return;
          const oe = Math.hypot(x - o.p[0][0], z - o.p[0][1]) < Math.hypot(x - o.p[o.p.length - 1][0], z - o.p[o.p.length - 1][1]) ? 0 : o.p.length - 1;
          const d = Math.hypot(x - o.p[oe][0], z - o.p[oe][1]);
          if (d > 3) return;
          const key = [String(t.id), String(o.id)].sort().join('|');
          if (seen.has(key)) return;
          seen.add(key);
          bad.push({ id: key, n: t.n, c: t.c, v: Math.abs((o.w || 0) - (t.w || 0)), x, z, msg: `${f1(t.w)}m → ${f1(o.w)}m（${t.l}→${o.l} 车道）` });
        });
      }
    }
    addCheck('S3', 'cross', '同名相邻路段宽度阶跃 >6m', 'P2', bad.length, '处', bad);
  }

  // S4 高速/快速路车道数异常
  {
    const bad = [];
    for (const t of tokens) {
      if (/^motorway$/.test(t.c || '') && (t.l || 0) < 2) {
        bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: 2 - (t.l || 0), x: t.p?.[0]?.[0], z: t.p?.[0]?.[1], msg: `motorway l=${t.l} w=${f1(t.w)}` });
      }
    }
    addCheck('S4', 'cross', '高速公路车道数 <2', 'P2', bad.length, '条', bad);
  }
}

// ---------------------------------------------------------------- 体检：纵断面
function checkProfile(tokens, junctions) {
  // P3 高程非法
  {
    const bad = [];
    for (const t of tokens) {
      if (!t.elev) continue;
      for (let i = 0; i < t.elev.length; i++) {
        if (!Number.isFinite(t.elev[i])) {
          bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: 999, x: t.p?.[i]?.[0], z: t.p?.[i]?.[1], msg: `elev[${i}] 非有限值` });
          break;
        }
      }
    }
    addCheck('P3', 'profile', '高程非法（NaN / Infinity）', 'P0', bad.length, '条', bad);
  }

  // P1 连续纵坡：只看 ≥20m 窗口，避免把单个采样点噪声当坡度
  {
    const bad = [];
    const gradeStats = [];
    for (const t of tokens) {
      if (!t.p || !t.elev || t.p.length < 3 || !isVehicle(t.c)) continue;
      const spec = roadSpec(t.c);
      const hard = spec.hardMax ?? spec.maxGrade;
      const s = [0];
      for (let i = 1; i < t.p.length; i++) s.push(s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
      let anchor = 0, worst = 0, worstAt = 0, worstWin = 0;
      for (let i = 1; i < t.p.length; i++) {
        const d = s[i] - s[anchor];
        if (d < 20) continue;
        const g = Math.abs(t.elev[i] - t.elev[anchor]) / d;
        gradeStats.push(g);
        if (g > worst) { worst = g; worstAt = i; worstWin = d; }
        anchor = i;
      }
      if (worst > hard + THRESH.gradeTol) {
        bad.push({
          id: String(t.id), n: t.n || '(无名)', c: t.c, v: worst * 100,
          x: t.p[worstAt]?.[0], z: t.p[worstAt]?.[1],
          msg: `连续坡度 ${(worst * 100).toFixed(1)}% / 限 ${(hard * 100).toFixed(1)}%（窗口 ${worstWin.toFixed(0)}m）`,
        });
      }
    }
    addCheck('P1', 'profile', '连续纵坡（≥20m 窗口）超过等级 hardMax', 'P1', bad.length, '条', bad, {
      p50: +(q(gradeStats, 0.5) * 100).toFixed(2),
      p90: +(q(gradeStats, 0.9) * 100).toFixed(2),
      p99: +(q(gradeStats, 0.99) * 100).toFixed(2),
      max: +(q(gradeStats, 1) * 100).toFixed(2),
    });
  }

  // P1a 局部台阶：≤8m 内高差 >2m —— 这是车会“撞墙/起飞”的级别
  {
    const bad = [];
    for (const t of tokens) {
      if (!t.p || !t.elev || t.p.length < 2 || !isVehicle(t.c)) continue;
      if ((t.d || 0) < 15) continue; // 路口连接 stub（几米长），不是可行驶道路
      for (let i = 0; i < t.p.length - 1; i++) {
        const ds = Math.hypot(t.p[i + 1][0] - t.p[i][0], t.p[i + 1][1] - t.p[i][1]);
        if (ds > 8) continue;
        // 发卡/急弯：前后段方向差 >60° 时，短水平距离上的高差是回头弯本来的爬升，
        // 不是纵断面台阶（山地 tertiary 上大量“2.6m 内 5m”都属这一类）。
        if (i > 0 && i < t.p.length - 2) {
          const a1 = Math.atan2(t.p[i][1] - t.p[i - 1][1], t.p[i][0] - t.p[i - 1][0]);
          const a2 = Math.atan2(t.p[i + 2][1] - t.p[i + 1][1], t.p[i + 2][0] - t.p[i + 1][0]);
          let dd = Math.abs(a2 - a1) % (Math.PI * 2);
          if (dd > Math.PI) dd = Math.PI * 2 - dd;
          if (dd > 1.05) continue;
        }
        const dy = Math.abs(t.elev[i + 1] - t.elev[i]);
        if (dy > 2.0) {
          bad.push({
            id: `${t.id}:${i}`, n: t.n || '(无名)', c: t.c, v: dy,
            x: t.p[i][0], z: t.p[i][1],
            msg: `${ds.toFixed(1)}m 内高差 ${dy.toFixed(1)}m（${(dy / Math.max(ds, 0.1) * 100).toFixed(0)}%）`,
          });
        }
      }
    }
    addCheck('P1a', 'profile', '局部台阶（≤8m 内高差 >2m）', 'P0', bad.length, '处', bad);
  }

  // P2 路口接缝：用 outside 进口（tokenIndex 精确），不看有歧义的 junction.tokens
  {
    const bad = [];
    let arms = 0;
    for (const j of junctions) {
      for (const o of j.outside || []) {
        if ((o.tokenIndex | 0) < 0) continue;
        const t = tokens[o.tokenIndex];
        if (!t || !t.p?.length || !t.elev?.length) continue;
        if (t.b || t.u || (t.layer || 0) !== 0) continue;
        const d0 = Math.hypot(t.p[0][0] - j.x, t.p[0][1] - j.z);
        const d1 = Math.hypot(t.p[t.p.length - 1][0] - j.x, t.p[t.p.length - 1][1] - j.z);
        const end = d0 <= d1 ? 0 : t.p.length - 1;
        if (Math.min(d0, d1) > (j.radius || 0) + 2) continue;
        arms++;
        const dy = Math.abs(t.elev[end] - j.y);
        if (dy > THRESH.seamWarn) {
          bad.push({
            id: `${t.id}@${j.id}`, n: t.n || '(无名)', c: t.c, v: dy,
            x: j.x, z: j.z,
            msg: `进口端点 ${t.elev[end].toFixed(2)} vs 路口 ${j.y.toFixed(2)}，差 ${dy.toFixed(2)}m`,
          });
        }
      }
    }
    addCheck('P2', 'profile', `路口接缝高差 >${THRESH.seamWarn}m`, 'P1', bad.length, '处', bad, { arms });
    const p0 = bad.filter((b) => b.v > THRESH.seamBad);
    if (p0.length) addCheck('P2a', 'profile', `路口接缝高差 >${THRESH.seamBad}m（断崖）`, 'P0', p0.length, '处', p0);
  }

  // P4 竖向折角（相邻段坡度变化 >12%，舒适性）
  {
    const bad = [];
    for (const t of tokens) {
      if (!t.p || !t.elev || t.p.length < 3 || !isVehicle(t.c)) continue;
      let prev = null;
      for (let i = 0; i < t.p.length - 1; i++) {
        const ds = Math.hypot(t.p[i + 1][0] - t.p[i][0], t.p[i + 1][1] - t.p[i][1]);
        if (ds < 2 || ds > 16) { prev = null; continue; }
        const g = (t.elev[i + 1] - t.elev[i]) / ds;
        if (prev !== null) {
          const dg = Math.abs(g - prev);
          if (dg > 0.12) {
            bad.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: dg * 100, x: t.p[i][0], z: t.p[i][1], msg: `10m 内坡度变化 ${(dg * 100).toFixed(1)}%` });
            break;
          }
        }
        prev = g;
      }
    }
    addCheck('P4', 'profile', '竖向折角（相邻段坡度变化 >12%）', 'P2', bad.length, '条', bad);
  }
}

// ---------------------------------------------------------------- 体检：地形
function loadDem() {
  if (!fs.existsSync(DEM_META) || !fs.existsSync(DEM_BIN)) return null;
  const meta = JSON.parse(fs.readFileSync(DEM_META, 'utf8'));
  const buf = fs.readFileSync(DEM_BIN);
  const W = meta.width, H = meta.height, STEP = meta.step, SC = meta.scale ?? 1;
  const dem = meta.encoding === 'int16'
    ? new Int16Array(buf.buffer, buf.byteOffset, W * H)
    : new Float32Array(buf.buffer, buf.byteOffset, W * H);
  const minX = (meta.west - meta.origin.lon) * meta.metersPerLon;
  const zNorth = -(meta.north - meta.origin.lat) * meta.metersPerLat;
  const heightAt = (x, z) => {
    const fi = (x - minX) / STEP, fj = (z - zNorth) / STEP;
    if (fi < 0 || fj < 0 || fi >= W - 1 || fj >= H - 1) return NaN;
    const i = Math.floor(fi), j = Math.floor(fj);
    const tx = fi - i, tz = fj - j;
    const row = j * W + i;
    const a = dem[row], b = dem[row + 1], c = dem[row + W], d = dem[row + W + 1];
    return ((a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz) * SC;
  };
  return { meta, heightAt, at: (i, j) => dem[j * W + i] * SC };
}

function checkTerrain(tokens, junctions) {
  const dem = loadDem();
  if (!dem) { console.log('[qa] dem.json/dem.bin 缺失，跳过 terrain'); return; }
  const { meta, heightAt } = dem;
  const W = meta.width, H = meta.height, STEP = meta.step;
  const SC = meta.scale ?? 1;
  const minX = (meta.west - meta.origin.lon) * meta.metersPerLon;
  const zNorth = -(meta.north - meta.origin.lat) * meta.metersPerLat;

  // ---- 复刻 Terrain.buildRoadTop：把每条地面道路的路基标高写到 DEM 节点 ----
  const rt = new Float32Array(W * H).fill(Infinity);
  const rn = new Uint8Array(W * H);
  const mark = (x, z, y) => {
    const i = Math.round((x - minX) / STEP);
    const j = Math.round((z - zNorth) / STEP);
    if (i < 0 || j < 0 || i >= W || j >= H) return;
    const idx = j * W + i;
    if (y < rt[idx]) rt[idx] = y;
    rn[idx] = 1;
  };
  for (const t of tokens) {
    if (t.b || t.u || !t.p || !t.elev) continue;
    const pts = t.p;
    for (let k = 0; k < pts.length - 1; k++) {
      const [x1, z1] = pts[k];
      const [x2, z2] = pts[k + 1];
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 0.01) continue;
      const n = Math.max(1, Math.ceil(len / 6));
      for (let s = 0; s <= n; s++) {
        const f = s / n;
        mark(x1 + (x2 - x1) * f, z1 + (z2 - z1) * f, t.elev[k] + (t.elev[k + 1] - t.elev[k]) * f);
      }
    }
  }

  // ---- 复刻 Terrain.nodeHeight：3×3 最低路基标高封顶 ----
  const nodeH = (i, j) => {
    let h = dem.at(i, j) - 0.03;
    let best = Infinity;
    for (let jj = j - 1; jj <= j + 1; jj++) {
      if (jj < 0 || jj >= H) continue;
      for (let ii = i - 1; ii <= i + 1; ii++) {
        if (ii < 0 || ii >= W) continue;
        const v = rt[jj * W + ii];
        if (v < best) best = v;
      }
    }
    if (best < Infinity) {
      const cap = best - 0.02;
      if (rn[j * W + i] === 1) h = cap;
      else if (h > cap) h = cap;
    }
    return h;
  };

  // ---- 复刻 Terrain.heightAt：与近景网格相同的三角剖分 ----
  const visualH = (x, z) => {
    const fx = (x - minX) / STEP, fz = (z - zNorth) / STEP;
    if (fx < 0 || fz < 0 || fx >= W - 1 || fz >= H - 1) return NaN;
    const i = Math.floor(fx), j = Math.floor(fz);
    const tx = Math.min(1, Math.max(0, fx - i)), tz = Math.min(1, Math.max(0, fz - j));
    const ha = nodeH(i, j), hb = nodeH(i + 1, j), hc = nodeH(i, j + 1);
    if (tx + tz <= 1) return ha * (1 - tx - tz) + hb * tx + hc * tz;
    const hd = nodeH(i + 1, j + 1);
    return hd * (tx + tz - 1) + hb * (1 - tz) + hc * (1 - tx);
  };

  const jGrid = new Grid(64);
  for (const j of junctions) jGrid.insert(j.x, j.z, j);
  const nearJunction = (x, z) => {
    let hit = false;
    jGrid.near(x, z, 40, (j) => {
      if (Math.hypot(x - j.x, z - j.z) < (j.radius || 0) + 14) hit = true;
    });
    return hit;
  };

  const pokeCenter = [], pokeEdge = [], fillHigh = [], bridgeLow = [], bridgeBuried = [];
  let sampled = 0, nan = 0, bridgeSampled = 0;

  for (const t of tokens) {
    if (!t.p || t.p.length < 2 || !isVehicle(t.c)) continue;
    const pts = t.p;
    const half = t.maxHalf || t.w / 2;
    const isBridge = !!t.b && !t.u;
    if (t.u) continue;

    for (let k = 0; k < pts.length - 1; k++) {
      const [x1, z1] = pts[k];
      const [x2, z2] = pts[k + 1];
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 0.5) continue;
      const steps = Math.max(1, Math.round(len / (isBridge ? 10 : 12)));
      const dirx = (x2 - x1) / len, dirz = (z2 - z1) / len;
      const nx = -dirz, nz = dirx;
      for (let s = 0; s < steps; s++) {
        const f = (s + 0.5) / steps;
        const along = (k + f) / Math.max(1, pts.length - 1);
        // 桥台/桥头 12m 与两端 20% 跨径不查净空：引桥本来就是贴着地面爬起来的
        if (isBridge && (along * t.d < 12 || (1 - along) * t.d < 12 || along < 0.2 || along > 0.8)) continue;
        const x = x1 + (x2 - x1) * f, z = z1 + (z2 - z1) * f;
        const elev = t.elev[k] + (t.elev[k + 1] - t.elev[k]) * f;
        if (!Number.isFinite(elev)) continue;
        if (nearJunction(x, z)) continue;

        if (isBridge) {
          bridgeSampled++;
          const hc = heightAt(x, z);
          if (!Number.isFinite(hc)) { nan++; continue; }
          const clear = elev - hc;
          if (clear < THRESH.bridgeBuried) {
            bridgeBuried.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: -clear, x, z, msg: `地形高出桥面 ${(-clear).toFixed(1)}m（fill=${f1(t.fill)}）` });
          } else if (clear < THRESH.bridgeClear && (t.fill || 0) > 5) {
            bridgeLow.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: THRESH.bridgeClear - clear, x, z, msg: `桥下净空 ${clear.toFixed(1)}m（fill=${f1(t.fill)}）` });
          }
          continue;
        }

        sampled++;
        const hc = visualH(x, z);
        if (!Number.isFinite(hc)) { nan++; continue; }

        if (hc > elev + THRESH.centerPoke) {
          pokeCenter.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: hc - elev, x, z, msg: `中心线地形高出路面 ${(hc - elev).toFixed(2)}m` });
        }
        let edgeMax = -Infinity;
        for (const side of [-1, 1]) {
          const ex = x + nx * (half + 1.2) * side;
          const ez = z + nz * (half + 1.2) * side;
          const he = visualH(ex, ez);
          if (!Number.isFinite(he)) continue;
          if (he > edgeMax) edgeMax = he;
          if (he > elev + THRESH.edgePoke) {
            pokeEdge.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: he - elev, x: ex, z: ez, msg: `路缘外 1.2m 地形高出路面 ${(he - elev).toFixed(2)}m` });
          }
        }
        void edgeMax;
      }
    }
  }

  // 地面道路被抬成“高架”：fill 是 token 沿线 max(elev - DEM)
  let fillKm = 0;
  for (const t of tokens) {
    if (!isVehicle(t.c) || t.b || t.u || !(t.fill > 8) || !(t.d > 50)) continue;
    fillKm += (t.d || 0) / 1000;
    const m = t.p[Math.floor(t.p.length / 2)];
    fillHigh.push({ id: String(t.id), n: t.n || '(无名)', c: t.c, v: t.fill, x: m[0], z: m[1], msg: `地面道路最大填高 ${f1(t.fill)}m（${(t.d / 1000).toFixed(2)}km）` });
  }

  addCheck('G1', 'terrain', `地形穿过路面中心（视觉地形高出 ${THRESH.centerPoke}m）`, 'P0', pokeCenter.length, '处', pokeCenter, { sampled });
  addCheck('G2', 'terrain', `地形冒过路缘（视觉地形高出 ${THRESH.edgePoke}m）`, 'P0', pokeEdge.length, '处', pokeEdge, { sampled });
  addCheck('G3', 'terrain', '地面道路填高 >8m（疑似被抬成高架，需看是否为山岭路堑/桥头引道）', 'P2', fillHigh.length, '条', fillHigh, { sampled, fillKm: Math.round(fillKm) });
  addCheck('G4', 'terrain', `桥下净空不足 <${THRESH.bridgeClear}m（fill>5，已排除桥台 12m）`, 'P1', bridgeLow.length, '处', bridgeLow, { bridgeSampled });
  addCheck('G5', 'terrain', '地形高于桥面（桥被埋，已排除桥台 12m）', 'P0', bridgeBuried.length, '处', bridgeBuried, { bridgeSampled });
  console.log(`[qa] terrain 地面采样 ${sampled} 点 / 桥下 ${bridgeSampled} 点，DEM 越界 ${nan}`);
}

// ---------------------------------------------------------------- 报告
function report(tokens, junctions, world) {
  const bySev = { P0: 0, P1: 0, P2: 0 };
  for (const c of checks) if (c.count) bySev[c.severity] = (bySev[c.severity] || 0) + c.count;
  const byLayer = {};
  for (const c of checks) {
    if (!c.count) continue;
    byLayer[c.layer] = byLayer[c.layer] || { P0: 0, P1: 0, P2: 0, checks: 0 };
    byLayer[c.layer][c.severity] += c.count;
    byLayer[c.layer].checks++;
  }
  const out = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    inputs: {
      tokens: tokens.length,
      junctions: junctions.length,
      roads: (world.roads || []).length,
      bake: fs.existsSync(BAKE) ? fs.statSync(BAKE).size : 0,
    },
    summary: { bySeverity: bySev, byLayer, checks: checks.length },
    checks: checks.map((c) => ({
      id: c.id, layer: c.layer, title: c.title, severity: c.severity,
      count: c.count, unit: c.unit, stats: c.stats,
      topNames: topNames(c.samples),
      samples: c.samples,
    })),
  };
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(`${OUT}.json`, JSON.stringify(out, null, 1));
  fs.writeFileSync(`${OUT}.md`, toMarkdown(out));
  return out;
}

function topNames(samples, k = 6) {
  const m = new Map();
  for (const s of samples) m.set(s.n || '(无名)', (m.get(s.n || '(无名)') || 0) + 1);
  // 样本被截断了，这里只是"样本里的分布"，真实排序靠 count
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([n, c]) => `${n}×${c}`);
}

function toMarkdown(out) {
  const L = [];
  const s = out.summary;
  L.push(`# 全图体检报告`);
  L.push('');
  L.push(`生成：${out.generatedAt}`);
  L.push('');
  L.push(`数据：token ${out.inputs.tokens} · 路口 ${out.inputs.junctions} · OSM 路 ${out.inputs.roads}`);
  L.push('');
  L.push(`**P0 ${s.bySeverity.P0} · P1 ${s.bySeverity.P1} · P2 ${s.bySeverity.P2}**`);
  L.push('');
  L.push(`| 层 | P0 | P1 | P2 | 检查项 |`);
  L.push(`| --- | --- | --- | --- | --- |`);
  for (const [k, v] of Object.entries(s.byLayer)) L.push(`| ${k} | ${v.P0} | ${v.P1} | ${v.P2} | ${v.checks} |`);
  L.push('');
  const order = { P0: 0, P1: 1, P2: 2 };
  const list = out.checks.filter((c) => c.count).sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);
  for (const c of list) {
    L.push(`## [${c.severity}] ${c.id} ${c.title}`);
    L.push('');
    L.push(`**${c.count} ${c.unit}**${Object.keys(c.stats || {}).length ? ' · ' + Object.entries(c.stats).map(([k, v]) => `${k}=${v}`).join(' · ') : ''}`);
    L.push('');
    for (const sm of c.samples.slice(0, 10)) {
      L.push(`- \`${sm.id}\` ${sm.n}（${sm.c || '-'}）@ ${f1(sm.x)}, ${f1(sm.z)} — ${sm.msg}`);
    }
    if (c.count > c.samples.length) L.push(`- …（仅列前 ${c.samples.length} 条，完整见 JSON）`);
    L.push('');
  }
  return L.join('\n');
}

// ---------------------------------------------------------------- main
(function main() {
  if (!fs.existsSync(WORLD)) { console.error('缺少 public/data/world.json'); process.exit(2); }
  const world = JSON.parse(fs.readFileSync(WORLD, 'utf8'));
  const bake = loadBake();
  const tokens = bake ? bake.baseTokens : (world.roads || []).map((r) => ({
    id: r.i, n: r.n, p: r.x, elev: null, w: r.w, l: r.l, c: r.c, o: r.o, b: r.b, u: r.u,
    d: 0, maxHalf: r.w / 2, src: r.i, layer: r.y || 0,
  }));
  const junctions = bake ? bake.junctions : (world.junctions || []);
  if (!bake) console.log('[qa] 未找到 road-bake.json.gz：纵断面与真实标高不可用，仅跑拓扑/断面');

  const t0 = Date.now();
  if (ONLY.includes('topology')) checkTopology(tokens, junctions, world);
  if (ONLY.includes('cross')) checkCross(tokens, world);
  if (ONLY.includes('profile')) {
    if (bake) checkProfile(tokens, junctions);
    else console.log('[qa] 跳过 profile（需要 bake 的真实 elev）');
  }
  if (ONLY.includes('terrain')) {
    if (bake) checkTerrain(tokens, junctions);
    else console.log('[qa] 跳过 terrain（需要 bake 的真实 elev）');
  }

  const out = report(tokens, junctions, world);
  const s = out.summary.bySeverity;
  console.log('');
  console.log('层    检查项  P0      P1      P2');
  for (const c of out.checks) {
    if (!c.count) continue;
    console.log(`${c.layer.padEnd(9)} ${c.id.padEnd(4)} ${String(c.severity === 'P0' ? c.count : '').padStart(6)} ${String(c.severity === 'P1' ? c.count : '').padStart(6)} ${String(c.severity === 'P2' ? c.count : '').padStart(6)}  ${c.title}`);
  }
  console.log('');
  console.log(`P0 ${s.P0} · P1 ${s.P1} · P2 ${s.P2}   用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`→ ${OUT}.json / ${OUT}.md`);
  if (flag('strict') && s.P0 > 0) process.exitCode = 1;
})();
