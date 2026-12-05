// 从 world.json 编译路网拓扑：Node / Segment / Route / Turn 四层。
// 用法：node tools/build-topology.mjs
// 输出：.qa/topology.json、.qa/topology-stats.json
import fs from 'fs';

const SRC = 'public/data/world.json';
const OUT_DIR = '.qa';

const world = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const roads = world.roads;
const VEH = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway)$/;
const CLASS_RANK = {
  motorway: 7, trunk: 6, primary: 5, secondary: 4, tertiary: 3,
  residential: 2, unclassified: 2, living_street: 1, service: 1, busway: 3,
  footway: 0, pedestrian: 0, path: 0, cycleway: 0, steps: 0, track: 0,
};

const t0 = Date.now();

// ---------- 1. 节点引用索引 ----------
// 一个 OSM 节点被 >=2 条 way 引用，才是拓扑节点；只被 1 条引用的是 way 内部点。
const nodeRefs = new Map();
for (const r of roads) {
  if (!VEH.test(r.c)) continue;   // 拓扑只由车行道构成；人行道/步道/自行车道不进图
  const ids = r.id || [];
  const xs = r.x || [];
  const n = Math.min(ids.length, xs.length);
  for (let k = 0; k < n; k++) {
    const id = ids[k];
    if (!Number.isFinite(id)) continue;
    let e = nodeRefs.get(id);
    if (!e) {
      nodeRefs.set(id, (e = { ways: new Set(), ends: 0, mid: 0, x: xs[k][0], z: xs[k][1] }));
    }
    e.ways.add(r.i);
    if (k === 0 || k === n - 1) e.ends++;
    else e.mid++;
  }
}

const isTopoNode = (id) => {
  const e = nodeRefs.get(id);
  if (!e) return false;
  // 被 2 条以上 way 引用 = 节点；被 1 条但作为 way 端点且落在这里多次（环线）也保留
  return e.ways.size >= 2;
};

// ---------- 2. 切段 ----------
const segs = [];
let wayIdx = 0;
for (const r of roads) {
  if (!VEH.test(r.c)) continue;
  const ids = r.id || [];
  const xs = r.x || [];
  const n = Math.min(ids.length, xs.length);
  if (n < 2) continue;
  const cuts = [];
  for (let k = 1; k < n - 1; k++) {
    if (isTopoNode(ids[k])) cuts.push(k);
  }
  const bounds = [0, ...cuts, n - 1];
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i], b = bounds[i + 1];
    if (b <= a) continue;
    const pts = [];
    for (let k = a; k <= b; k++) pts.push([xs[k][0], xs[k][1]]);
    let L = 0;
    for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (L < 0.5) continue;
    const fromNode = a === 0 ? (Number.isFinite(ids[0]) ? ids[0] : null) : ids[a];
    const toNode = b === n - 1 ? (Number.isFinite(ids[n - 1]) ? ids[n - 1] : null) : ids[b];
    segs.push({
      id: segs.length,
      way: r.i,
      route: -1,
      from: fromNode,
      to: toNode,
      a: pts[0],
      b: pts[pts.length - 1],
      pts,
      L,
      w: r.w,
      l: r.l,
      c: r.c,
      o: r.o,
      br: r.b,
      tu: r.u,
      ra: r.r || 0,
      layer: r.y,
      name: r.n || '',
    });
  }
  wayIdx++;
}

// ---------- 3. 节点构建 ----------
const nodes = new Map();
const addLeg = (nodeId, segId, end) => {
  if (nodeId == null) return;
  let nd = nodes.get(nodeId);
  if (!nd) {
    const e = nodeRefs.get(nodeId);
    nodes.set(nodeId, (nd = {
      id: nodeId, x: e?.x ?? 0, z: e?.z ?? 0,
      legs: [], kind: '', deg: 0, level: 0,
    }));
  }
  // 同一条 segment 只登记一次
  if (!nd.legs.some((l) => l.seg === segId)) nd.legs.push({ seg: segId, end });
};
for (const s of segs) {
  addLeg(s.from, s.id, 0);
  addLeg(s.to, s.id, 1);
}

// ---------- 4. leg 方向 ----------
const bearingOf = (s, end) => {
  // 从节点指向 segment 内部
  const p = s.pts;
  if (end === 0) {
    const q = p[Math.min(3, p.length - 1)];
    return Math.atan2(q[0] - p[0][0], -(q[1] - p[0][1]));
  }
  const k = p.length - 1;
  const q = p[Math.max(0, k - 3)];
  return Math.atan2(q[0] - p[k][0], -(q[1] - p[k][1]));
};
for (const nd of nodes.values()) {
  for (const leg of nd.legs) {
    const s = segs[leg.seg];
    leg.bearing = bearingOf(s, leg.end);
    leg.w = s.w;
    leg.l = s.l;
    leg.c = s.c;
    leg.o = s.o;
    leg.br = s.br;
    leg.tu = s.tu;
    leg.layer = s.layer;
    leg.name = s.name;
    leg.segLen = s.L;
  }
  nd.deg = nd.legs.length;
}

// ---------- 5. 节点分类 ----------
const norm = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const VEH_SET = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service', 'busway']);
for (const nd of nodes.values()) {
  const legs = nd.legs;
  const vlegs = legs.filter((l) => VEH_SET.has(l.c));
  const hasBridge = legs.some((l) => l.br);
  const hasTunnel = legs.some((l) => l.tu);
  const hasLink = legs.some((l) => /_link$/.test(l.c) || l.c === 'service');
  // 层：layer + 桥隧 + 相对高差（这里只有 layer 与 b/u 可用）
  const layers = new Set(legs.map((l) => l.layer + (l.br ? 1 : 0) - (l.tu ? 1 : 0)));
  nd.level = layers.size > 1 ? 99 : [...layers][0] || 0;
  if (vlegs.length < 2) nd.kind = 'end';
  else if (hasTunnel) nd.kind = 'tunnelportal';
  else if (hasBridge) nd.kind = 'bridgehead';
  else if (layers.size > 1) nd.kind = 'grade';
  else if (nd.deg === 2) nd.kind = 'joint';
  else if (nd.deg === 3) nd.kind = 't';
  else if (nd.deg === 4) nd.kind = 'cross';
  else if (nd.deg >= 5) nd.kind = 'multi';
  else nd.kind = 'other';
}

// 拓扑节点 = 至少 2 条车行道腿；'end'（悬空端）不进图
const topoNodes = new Map([...nodes].filter(([, n]) => n.kind !== 'end'));

// ---------- 6. Route 聚合 ----------
// 按 name+class+layer+o 分组，组内按端点相接串链。无名段不强行聚合。
const groups = new Map();
for (const s of segs) {
  if (!s.name) continue;
  const key = `${s.name}|${s.c}|${s.layer}|${s.o}`;
  let a = groups.get(key);
  if (!a) groups.set(key, (a = []));
  a.push(s);
}
const routes = [];
let routeId = 0;
for (const [key, arr] of groups) {
  const byNode = new Map();
  for (const s of arr) {
    for (const n of [s.from, s.to]) {
      if (n == null) continue;
      let l = byNode.get(n);
      if (!l) byNode.set(n, (l = []));
      l.push(s);
    }
  }
  const used = new Set();
  for (const seed of arr) {
    if (used.has(seed.id)) continue;
    const chain = [seed];
    used.add(seed.id);
    // 向两端扩展
    for (const dir of [0, 1]) {
      let cur = seed;
      let endNode = dir === 0 ? cur.from : cur.to;
      while (endNode != null) {
        const cands = (byNode.get(endNode) || []).filter((x) => !used.has(x.id));
        if (cands.length !== 1) break;
        const nxt = cands[0];
        used.add(nxt.id);
        if (dir === 0) chain.unshift(nxt); else chain.push(nxt);
        cur = nxt;
        endNode = dir === 0 ? nxt.from : nxt.to;
      }
    }
    const L = chain.reduce((s, x) => s + x.L, 0);
    const r = {
      id: routeId++, name: seed.name, cls: seed.c, layer: seed.layer,
      oneway: seed.o, segs: chain.map((x) => x.id), length: L,
    };
    for (const x of chain) x.route = r.id;
    routes.push(r);
  }
}
// 无名段不强行成 route：保留 route = -1，统计时单列
let unnamedSegs = 0;
for (const s of segs) if (s.route < 0) unnamedSegs++;

// ---------- 7. Turn 生成 ----------
const turns = [];
let allowedTurns = 0, bannedTurns = 0;
for (const nd of nodes.values()) {
  if (nd.deg < 3) continue;
  for (let i = 0; i < nd.legs.length; i++) {
    for (let j = 0; j < nd.legs.length; j++) {
      if (i === j) continue;
      const A = nd.legs[i], B = nd.legs[j];
      // 进入方向 = A 的 bearing 反向；离开 = B 的 bearing
      const inB = norm(A.bearing + Math.PI);
      const d = norm(B.bearing - inB);
      const ad = Math.abs(d);
      let mv;
      if (ad < Math.PI / 4) mv = 't';
      else if (ad > (Math.PI * 3) / 4) mv = 'u';
      else mv = d > 0 ? 'r' : 'l';
      // allowed
      let ok = true, why = '';
      // 单行：车沿 A 驶向节点 → A 必须能从它的 end 端顺向到达（o=1 时只有 end=1 合法）
      if (A.o === 1 && A.end !== 1) { ok = false; why = 'oneway-in'; }
      // 单行：从节点驶入 B → 必须沿 B 的正向出发（o=1 时只有 end=0 合法）
      if (B.o === 1 && B.end !== 0) { ok = false; why = 'oneway-out'; }
      const ra = CLASS_RANK[A.c] ?? 0, rb = CLASS_RANK[B.c] ?? 0;
      if (Math.abs(ra - rb) > 2) { ok = false; why = 'class-gap'; }
      if (A.tu || B.tu) { ok = false; why = 'tunnel'; }
      if (!VEH_SET.has(A.c) || !VEH_SET.has(B.c)) { ok = false; why = 'non-veh'; }
      if (mv === 'u') { ok = false; why = 'uturn'; }   // 平交口默认禁止掉头，有专用开口另算
      if (ok) allowedTurns++; else bannedTurns++;
      turns.push({ n: nd.id, from: i, to: j, mv, ok, why, lanes: Math.min(A.l, B.l) });
    }
  }
}

// ---------- 8. 统计 ----------
const kindHist = {};
for (const nd of topoNodes.values()) kindHist[nd.kind] = (kindHist[nd.kind] || 0) + 1;
const degHist = {};
for (const nd of topoNodes.values()) degHist[nd.deg] = (degHist[nd.deg] || 0) + 1;
const mvHist = {};
for (const t of turns) mvHist[t.mv] = (mvHist[t.mv] || 0) + 1;
const routeLen = routes.map((r) => r.length).sort((a, b) => a - b);
const pct = (p) => routeLen[Math.min(routeLen.length - 1, Math.floor(routeLen.length * p))] || 0;

const stats = {
  source: SRC,
  ways: roads.length,
  rawNodes: nodeRefs.size,
  topoNodes: topoNodes.size,
  endNodes: nodes.size - topoNodes.size,
  segments: segs.length,
  routes: routes.length,
  unnamedSegs,
  turns: turns.length,
  allowedTurns,
  bannedTurns,
  totalKm: +(segs.reduce((s, x) => s + x.L, 0) / 1000).toFixed(1),
  kindHist,
  degHist,
  mvHist,
  routeLen: { p50: +pct(0.5).toFixed(0), p90: +pct(0.9).toFixed(0), max: +(routeLen[routeLen.length - 1] || 0).toFixed(0) },
  ms: Date.now() - t0,
};
console.log(JSON.stringify(stats, null, 1));

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(`${OUT_DIR}/topology-stats.json`, JSON.stringify(stats, null, 1));

// 完整拓扑（局部图用）：所有 deg>=2 节点 + 所有 segment，几何抽稀到 20m
const thin = (pts, step = 20) => {
  if (pts.length <= 2) return pts.map((p) => [+p[0].toFixed(1), +p[1].toFixed(1)]);
  const out = [[+pts[0][0].toFixed(1), +pts[0][1].toFixed(1)]];
  let acc = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc >= step) {
      out.push([+pts[i][0].toFixed(1), +pts[i][1].toFixed(1)]);
      acc = 0;
    }
  }
  const last = pts[pts.length - 1];
  out.push([+last[0].toFixed(1), +last[1].toFixed(1)]);
  return out;
};
const nodeOut = (n) => ({
  id: n.id, x: +n.x.toFixed(1), z: +n.z.toFixed(1), kind: n.kind, deg: n.deg, level: n.level,
  legs: n.legs.map((l) => ({ seg: l.seg, end: l.end, bearing: +l.bearing.toFixed(3), w: l.w, l: l.l, c: l.c, o: l.o, br: l.br, tu: l.tu })),
});
const segOut = (s) => ({
  id: s.id, way: s.way, route: s.route, from: s.from, to: s.to,
  a: s.a.map((v) => +v.toFixed(1)), b: s.b.map((v) => +v.toFixed(1)),
  pts: thin(s.pts),
  L: +s.L.toFixed(1), w: s.w, l: s.l, c: s.c, o: s.o, br: s.br, tu: s.tu, r: s.ra, name: s.name,
});
const full = {
  nodes: [...topoNodes.values()].map(nodeOut),
  segs: segs.map(segOut),
  routes: routes.filter((r) => r.length >= 200).map((r) => ({ id: r.id, name: r.name, cls: r.cls, length: +r.length.toFixed(0), segs: r.segs.length })),
};
fs.writeFileSync(`${OUT_DIR}/topology.json`, JSON.stringify(full));
console.log(`full: nodes ${full.nodes.length} segs ${full.segs.length} routes ${full.routes.length}  ${(fs.statSync(`${OUT_DIR}/topology.json`).size / 1e6).toFixed(1)}MB`);

// 全图用精简集：只保留 3+ 腿节点
const keepNodes = [...topoNodes.values()].filter((n) => n.deg >= 3);
const keepIds = new Set(keepNodes.map((n) => n.id));
const keepSegs = segs.filter((s) => (s.from != null && keepIds.has(s.from)) || (s.to != null && keepIds.has(s.to)));
const slim = {
  nodes: keepNodes.map(nodeOut),
  segs: keepSegs.map(segOut),
  routes: full.routes,
};
fs.writeFileSync(`${OUT_DIR}/topology-slim.json`, JSON.stringify(slim));
console.log(`slim: nodes ${slim.nodes.length} segs ${slim.segs.length} routes ${slim.routes.length}  ${(fs.statSync(`${OUT_DIR}/topology-slim.json`).size / 1e6).toFixed(1)}MB`);
