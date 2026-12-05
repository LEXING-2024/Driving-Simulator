// 路网拓扑 v2：Node / Segment / Route / Turn + Roundabout / GradeEdge / Ramp
// 相对 v1 增加：
//   1) roundabouts[]  环岛作为 face，环上节点降级为 entry（双幅出腿合并）
//   2) gradeEdges[]   b=1 / 隧道的连续跨层边，两端 bridgehead 不再当平面路口
//   3) ramps[]        *_link 连接跨层边与地面（含 snapOffset）
//   4) 节点 effDeg    双幅合腿后的有效度数（deg 仍保留原始值）
// 用法：node tools/build-topology-v2.mjs
import fs from 'fs';

const SRC = 'public/data/world.json';
const OUT = '.qa';
const world = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const roads = world.roads;
const VEH = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|busway|(motorway|trunk|primary|secondary|tertiary)_link)$/;
const RANK = { motorway: 7, trunk: 6, primary: 5, secondary: 4, tertiary: 3, residential: 2, unclassified: 2, living_street: 1, service: 1, busway: 3, motorway_link: 6, trunk_link: 5, primary_link: 4, secondary_link: 3, tertiary_link: 2 };
const t0 = Date.now();
const norm = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// ---------- 1. 节点引用 ----------
const nodeRefs = new Map();
for (const r of roads) {
  if (!VEH.test(r.c)) continue;
  const ids = r.id || [], xs = r.x || [];
  const n = Math.min(ids.length, xs.length);
  for (let k = 0; k < n; k++) {
    const id = ids[k];
    if (!Number.isFinite(id)) continue;
    let e = nodeRefs.get(id);
    if (!e) nodeRefs.set(id, (e = { ways: new Set(), x: xs[k][0], z: xs[k][1] }));
    e.ways.add(r.i);
  }
}
const isTopo = (id) => (nodeRefs.get(id)?.ways.size || 0) >= 2;

// ---------- 2. 切段 ----------
const segs = [];
for (const r of roads) {
  if (!VEH.test(r.c)) continue;
  const ids = r.id || [], xs = r.x || [];
  const n = Math.min(ids.length, xs.length);
  if (n < 2) continue;
  const cuts = [];
  for (let k = 1; k < n - 1; k++) if (isTopo(ids[k])) cuts.push(k);
  const bounds = [0, ...cuts, n - 1];
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i], b = bounds[i + 1];
    if (b <= a) continue;
    const pts = [];
    for (let k = a; k <= b; k++) pts.push([xs[k][0], xs[k][1]]);
    let L = 0;
    for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (L < 0.5) continue;
    segs.push({
      id: segs.length, way: r.i, from: a === 0 ? ids[0] ?? null : ids[a], to: b === n - 1 ? ids[n - 1] ?? null : ids[b],
      pts, L, w: r.w, l: r.l, c: r.c, o: r.o, br: r.b, tu: r.u, ra: r.r || 0, layer: r.y, name: r.n || '',
      ring: null, gate: null, ramp: null,
    });
  }
}
const segById = new Map(segs.map((s) => [s.id, s]));

// ---------- 3. 节点 + legs ----------
const nodes = new Map();
const addLeg = (id, segId, end) => {
  if (id == null) return;
  let nd = nodes.get(id);
  if (!nd) {
    const e = nodeRefs.get(id);
    nodes.set(id, (nd = { id, x: e?.x ?? 0, z: e?.z ?? 0, legs: [], deg: 0, effDeg: 0, kind: '', level: 0, entryOf: null, pairs: [] }));
  }
  if (!nd.legs.some((l) => l.seg === segId)) nd.legs.push({ seg: segId, end });
};
for (const s of segs) { addLeg(s.from, s.id, 0); addLeg(s.to, s.id, 1); }

const bearingOf = (s, end) => {
  const p = s.pts;
  if (end === 0) { const q = p[Math.min(3, p.length - 1)]; return Math.atan2(q[0] - p[0][0], -(q[1] - p[0][1])); }
  const k = p.length - 1, q = p[Math.max(0, k - 3)];
  return Math.atan2(q[0] - p[k][0], -(q[1] - p[k][1]));
};
// 段上距节点 dist 米的点（沿段方向），用于量双幅的横向间距
const pointAt = (s, end, dist) => {
  const pts = end === 0 ? s.pts : [...s.pts].reverse();
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc + d >= dist) {
      const t = d > 0 ? (dist - acc) / d : 0;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    }
    acc += d;
  }
  return pts[pts.length - 1];
};
for (const nd of nodes.values()) {
  for (const l of nd.legs) {
    const s = segById.get(l.seg);
    l.bearing = bearingOf(s, l.end);
    l.w = s.w; l.l = s.l; l.c = s.c; l.o = s.o; l.br = s.br; l.tu = s.tu; l.layer = s.layer || 0; l.name = s.name;
    l.far = l.end === 0 ? s.pts[s.pts.length - 1] : s.pts[0];
    l.near25 = pointAt(s, l.end, 25);
  }
  nd.deg = nd.legs.length;
}

// ---------- 4. 环岛实体 ----------
// 以 world.json 的 r 分组为起点；半径 > 60m 判定为误标（五马岗桥）
const rawRings = new Map();
for (const r of roads) {
  if (!r.r) continue;
  if (!rawRings.has(r.r)) rawRings.set(r.r, []);
  rawRings.get(r.r).push(r);
}
const roundabouts = [];
for (const [rid, list] of rawRings) {
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9, len = 0;
  for (const r of list) {
    for (let i = 1; i < r.x.length; i++) len += Math.hypot(r.x[i][0] - r.x[i - 1][0], r.x[i][1] - r.x[i - 1][1]);
    for (const [x, z] of r.x) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
  }
  const R = Math.max(maxX - minX, maxZ - minZ) / 2;
  if (R > 60) { console.log(`  skip r=${rid} R=${R.toFixed(0)}m (mislabeled bridge)`); continue; }
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const ringSegs = segs.filter((s) => s.ra === rid);
  if (!ringSegs.length) continue;
  const ringNodeIds = new Set();
  for (const s of ringSegs) { if (s.from != null) ringNodeIds.add(s.from); if (s.to != null) ringNodeIds.add(s.to); }
  const ringNodes = [...ringNodeIds].map((id) => nodes.get(id)).filter(Boolean);
  for (const nd of ringNodes) nd.entryOf = rid;
  for (const s of ringSegs) s.ring = rid;

  // 出腿：环上节点里指向环道 seg 之外的 leg
  const ringSegIds = new Set(ringSegs.map((s) => s.id));
  const exits = [];
  for (const nd of ringNodes) {
    for (const l of nd.legs) {
      if (ringSegIds.has(l.seg)) continue;
      exits.push({ node: nd, leg: l });
    }
  }
  // Entry 合并：出环方向平行 + 环上夹角小 + 横向贴近 + 同层 + 宽度差 < 6
  const used = new Set();
  const entries = [];
  for (let i = 0; i < exits.length; i++) {
    if (used.has(i)) continue;
    const A = exits[i];
    const grp = [A]; used.add(i);
    const angA = Math.atan2(A.node.x - cx, -(A.node.z - cz));
    for (let j = i + 1; j < exits.length; j++) {
      if (used.has(j)) continue;
      const B = exits[j];
      const db = Math.abs(norm(A.leg.bearing - B.leg.bearing));
      if (db > 0.44 && Math.abs(db - Math.PI) < Math.PI - 0.44) continue;
      if (Math.abs(A.leg.layer - B.leg.layer) > 0.5) continue;
      if (Math.abs(A.leg.w - B.leg.w) > 10) continue;
      // 环上相邻：用弦长判定（8 等分环岛相邻弦长 ~26m，双幅出口间距 4~20m）
      const chord = Math.hypot(A.node.x - B.node.x, A.node.z - B.node.z);
      if (chord > 26) continue;
      grp.push(B); used.add(j);
    }
    const n0 = grp[0];
    const ang = Math.atan2(n0.node.x - cx, -(n0.node.z - cz));
    entries.push({
      id: entries.length,
      angle: +ang.toFixed(3),
      nodes: grp.map((g) => g.node.id),
      legs: grp.map((g) => ({ seg: g.leg.seg, end: g.leg.end, bearing: +g.leg.bearing.toFixed(3), w: g.leg.w, l: g.leg.l, c: g.leg.c })),
      outBearing: +(grp.reduce((a, g) => a + g.leg.bearing, 0) / grp.length).toFixed(3),
      w: Math.max(...grp.map((g) => g.leg.w)),
    });
  }
  entries.sort((a, b) => a.angle - b.angle);
  // 环带宽度取环道段中位数
  const ws = ringSegs.map((s) => s.w).sort((a, b) => a - b);
  roundabouts.push({
    id: rid, center: [+cx.toFixed(1), +cz.toFixed(1)], radius: +R.toFixed(1),
    ringWidth: ws[Math.floor(ws.length / 2)] || 7,
    cls: [...new Set(ringSegs.map((s) => s.c))],
    ways: [...new Set(ringSegs.map((s) => s.way))],
    ringSegs: ringSegs.map((s) => s.id),
    nodes: ringNodes.map((n) => n.id),
    entries,
    length: +len.toFixed(1),
  });
}
roundabouts.sort((a, b) => b.radius - a.radius);

// ---------- 5. 双幅合腿（普通节点，环上节点跳过） ----------
function lateralOf(nd, legA, farB) {
  const ux = Math.sin(legA.bearing), uz = -Math.cos(legA.bearing);
  const dx = farB[0] - nd.x, dz = farB[1] - nd.z;
  const along = dx * ux + dz * uz;
  const lat = Math.abs(dx * (-uz) + dz * ux);
  return { along, lat };
}
for (const nd of nodes.values()) {
  if (nd.entryOf != null) { nd.effDeg = nd.legs.length; continue; }
  if (nd.legs.length < 2) { nd.effDeg = nd.legs.length; continue; }
  const used = new Set();
  const pairs = [];
  for (let i = 0; i < nd.legs.length; i++) {
    if (used.has(i)) continue;
    const A = nd.legs[i];
    const grp = [i]; used.add(i);
    for (let j = i + 1; j < nd.legs.length; j++) {
      if (used.has(j)) continue;
      const B = nd.legs[j];
      const db = Math.abs(norm(A.bearing - B.bearing));
      if (db > 0.35) continue;
      if (Math.abs(A.layer - B.layer) > 0.5) continue;
      if (A.c !== B.c) continue;
      const { along, lat } = lateralOf(nd, A, B.near25);
      const named = A.name && A.name === B.name;
      // 有名同街：宽差 < 6、横向 1.5~18m、纵向 -10~80m
      // 无名：更严（宽差 < 2、横向 3~12m、纵向 15~60m、方向差 < 8°）
      const okPair = named
        ? Math.abs(A.w - B.w) < 6 && lat >= 1.5 && lat <= 18 && along >= -10 && along <= 80
        : db < 0.26 && Math.abs(A.w - B.w) < 8 && lat >= 3 && lat <= 14 && along >= 10 && along <= 70;
      if (!okPair) continue;
      grp.push(j); used.add(j);
    }
    if (grp.length > 1) pairs.push(grp);
  }
  nd.pairs = pairs;
  nd.effDeg = nd.legs.length - pairs.reduce((a, g) => a + (g.length - 1), 0);
  // 保护：合并后不能低于 2（否则是把分叉/发卡弯当成双幅了）
  if (nd.effDeg < 2 && nd.legs.length >= 2) { nd.pairs = []; nd.effDeg = nd.legs.length; }
}

// ---------- 6. GradeEdge（跨层连续边） ----------
const gateParent = new Map();
const findG = (x) => { while (gateParent.get(x) !== x) { gateParent.set(x, gateParent.get(gateParent.get(x))); x = gateParent.get(x); } return x; };
const unionG = (a, b) => { const ra = findG(a), rb = findG(b); if (ra !== rb) gateParent.set(ra, rb); };
const gateCand = segs.filter((s) => s.br || s.tu);
for (const s of gateCand) gateParent.set(s.id, s.id);
const nodeToGateSegs = new Map();
for (const s of gateCand) {
  for (const n of [s.from, s.to]) {
    if (n == null) continue;
    if (!nodeToGateSegs.has(n)) nodeToGateSegs.set(n, []);
    nodeToGateSegs.get(n).push(s);
  }
}
for (const [, arr] of nodeToGateSegs) {
  // 同一节点上、桥/隧属性一致、层一致的段串起来
  for (let i = 1; i < arr.length; i++) {
    if (arr[i].br === arr[0].br && arr[i].tu === arr[0].tu && arr[i].layer === arr[0].layer) unionG(arr[i].id, arr[0].id);
  }
}
const gateGroups = new Map();
for (const s of gateCand) {
  const root = findG(s.id);
  if (!gateGroups.has(root)) gateGroups.set(root, []);
  gateGroups.get(root).push(s);
}
const gradeEdges = [];
for (const [, arr] of gateGroups) {
  const ids = new Set(arr.map((s) => s.id));
  const endNodes = [];
  for (const s of arr) for (const n of [s.from, s.to]) if (n != null && !endNodes.includes(n)) endNodes.push(n);
  // 端点 = 只被本组一条 seg 引用的节点
  const degInGroup = new Map();
  for (const s of arr) for (const n of [s.from, s.to]) if (n != null) degInGroup.set(n, (degInGroup.get(n) || 0) + 1);
  const ends = [...degInGroup].filter(([, d]) => d === 1).map(([n]) => n);
  const L = arr.reduce((a, s) => a + s.L, 0);
  const ge = {
    id: gradeEdges.length,
    segs: [...ids],
    from: ends[0] ?? null,
    to: ends[1] ?? null,
    level: arr[0].layer ?? 1,
    cls: arr[0].c,
    bridge: !!arr[0].br,
    tunnel: !!arr[0].tu,
    length: +L.toFixed(1),
    span: +(Math.hypot(
      (nodeRefs.get(ends[0])?.x ?? 0) - (nodeRefs.get(ends[1])?.x ?? 0),
      (nodeRefs.get(ends[0])?.z ?? 0) - (nodeRefs.get(ends[1])?.z ?? 0),
    )).toFixed(1),
  };
  for (const s of arr) s.gate = ge.id;
  gradeEdges.push(ge);
}

// ---------- 7. Ramp（匝道连接跨层与地面） ----------
const rampCand = segs.filter((s) => /_link$/.test(s.c));
const gateEndSet = new Set();
for (const ge of gradeEdges) { if (ge.from != null) gateEndSet.add(ge.from); if (ge.to != null) gateEndSet.add(ge.to); }
const ramps = [];
console.log(`[ramp] candidates=${rampCand.length} gateEnds=${gateEndSet.size}`);
let dbgBothGate = 0, dbgBothGround = 0, dbgMixed = 0, dbgNoNode = 0;
const snapDist = [], dbgNearMiss = [];
for (const s of rampCand) {
  const ends = [s.from, s.to].filter((n) => n != null);
  let gateSide = null, groundSide = null, snap = null;
  if (!ends.some((n) => nodes.get(n))) { dbgNoNode++; continue; }
  for (const n of ends) {
    if (gateEndSet.has(n)) { gateSide = n; continue; }
    // 空间吸附：找 200m 内最近的 gradeEdge 端点
    const nd = nodes.get(n);
    if (!nd) continue;
    let best = null, bd = 1e9;
    for (const ge of gradeEdges) {
      for (const e of [ge.from, ge.to]) {
        if (e == null) continue;
        const p = nodeRefs.get(e);
        if (!p) continue;
        const d = Math.hypot(p.x - nd.x, p.z - nd.z);
        if (d < bd) { bd = d; best = { ge, e, d }; }
      }
    }
    if (best && bd <= 35) { gateSide = n; snap = +bd.toFixed(1); snapDist.push(bd); }
    else {
      groundSide = n;
      if (best && bd <= 150) dbgNearMiss.push(+bd.toFixed(1));
    }
  }
  if (gateSide != null && groundSide != null) dbgMixed++;
  else if (gateSide != null) dbgBothGate++;
  else dbgBothGround++;
  if (gateSide != null && groundSide != null) {
    s.ramp = ramps.length;
    ramps.push({
      id: ramps.length, seg: s.id, from: gateSide, to: groundSide,
      snapOffset: snap, length: +s.L.toFixed(1), w: s.w, cls: s.c,
    });
  }
}
snapDist.sort((a, b) => a - b);
dbgNearMiss.sort((a, b) => a - b);
const sq = (p) => (snapDist.length ? +snapDist[Math.floor(snapDist.length * p)].toFixed(1) : null);
const nq = (p) => (dbgNearMiss.length ? +dbgNearMiss[Math.floor(dbgNearMiss.length * p)].toFixed(1) : null);
console.log(`[ramp] mixed=${dbgMixed} bothGate=${dbgBothGate} bothGround=${dbgBothGround} noNode=${dbgNoNode} snap p50=${sq(0.5)} p90=${sq(0.9)} max=${snapDist.length ? +snapDist[snapDist.length - 1].toFixed(1) : null} nearMiss(35-150m) n=${dbgNearMiss.length} p50=${nq(0.5)}`);

// ---------- 8. 节点分类（用 effDeg） ----------
const VEH_SET = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service', 'busway', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
for (const nd of nodes.values()) {
  const legs = nd.legs;
  const vlegs = legs.filter((l) => VEH_SET.has(l.c));
  const layers = new Set(legs.map((l) => l.layer + (l.br ? 1 : 0) - (l.tu ? 1 : 0)));
  nd.level = layers.size > 1 ? 99 : [...layers][0] || 0;
  if (nd.entryOf != null) nd.kind = 'ring-entry';
  else if (vlegs.length < 2) nd.kind = 'end';
  else if (legs.some((l) => l.tu)) nd.kind = 'tunnelportal';
  else if (legs.some((l) => l.br)) nd.kind = 'bridgehead';
  else if (layers.size > 1) nd.kind = 'grade';
  else if (nd.effDeg === 2) nd.kind = 'joint';
  else if (nd.effDeg === 3) nd.kind = 't';
  else if (nd.effDeg === 4) nd.kind = 'cross';
  else if (nd.effDeg >= 5) nd.kind = 'multi';
  else nd.kind = 'other';
}
const topoNodes = new Map([...nodes].filter(([, n]) => n.kind !== 'end'));
// 跨层腿标记：b=1 / u=1 的腿单独标出，运行时"计入腿数、不计入同层标高"
for (const nd of nodes.values()) {
  nd.gradeLegs = nd.legs.map((l, i) => (l.br || l.tu ? i : -1)).filter((i) => i >= 0);
  nd.sameLevelDeg = nd.deg - nd.gradeLegs.length;
}

// ---------- 9. Turn（转向矩阵；环上节点不生成，环岛走 entry→entry） ----------
//
// v2 原实现只做统计，并且把 mv==='u' 一律 ban。这条 ban 是错的：
//
//   mv==='u' 的条件是 B.bearing ≈ A.bearing（向外同向），不是"行驶同向"。
//   从 A 驶入（行进方向 = A.bearing+π）、从 B 驶出（行进方向 = B.bearing），
//   两者夹角 ≈180° —— 这正是**掉头**。
//
//   而"两条腿向外同向"有两种完全不同的来源，必须靠 pairs 区分：
//     · 同一 pair 内  → 同一条街的双幅，中间是中央分隔带 → 掉头口，合法
//     · 不在同一 pair → 分叉口（主路分出辅路/匝道）→ 180° 回身不存在，ban
//
//   第三层筛选：pair 只是"同街双幅"，能不能掉头还看
//     · 该节点是不是真路口（effDeg≥3）。effDeg=2 的是分隔带端点，没有开口。
//     · 两条内侧车道中心的间距是否够 2×R_MIN（小客车最小转弯半径 4.6m）。
//       这个半径直接就是掉头弧的半径，下游画弧时不用再猜。
const R_MIN = 4.6;
/** 量掉头半径的站位：紧贴路口外侧，和掉头弧的实际位置一致 */
const UTURN_STATION = 5;

const dirV = (b) => [Math.sin(b), -Math.cos(b)];
const leftV = (d) => [d[1], -d[0]];
const dot2 = (a, b) => a[0] * b[0] + a[1] * b[1];

/** 一条腿在站位上、靠另一条腿那一侧的内侧车道中心 */
function innerLaneCenter(nd, leg, side) {
  const d = dirV(leg.bearing);
  const n = leftV(d);
  const laneW = leg.w / Math.max(1, leg.l);
  const off = leg.w / 2 - laneW / 2;
  return [nd.x + d[0] * UTURN_STATION + n[0] * side * off, nd.z + d[1] * UTURN_STATION + n[1] * side * off];
}

/** 掉头半径 = 两条内侧车道中心距的一半 */
function uturnRadius(nd, A, B) {
  const dA = dirV(A.bearing);
  const dB = dirV(B.bearing);
  const nA = leftV(dA);
  // B 在 A 的哪一侧：决定两侧的"内侧车道"往哪偏
  const side = Math.sign(dot2([dB[0] - dA[0], dB[1] - dA[1]], nA)) || 1;
  const ia = innerLaneCenter(nd, A, side);
  const ib = innerLaneCenter(nd, B, -side);
  return Math.hypot(ia[0] - ib[0], ia[1] - ib[1]) / 2;
}

let allowed = 0, banned = 0, uturns = 0;
const turnByKind = {};
const banReasons = {};
const turns = [];
for (const nd of nodes.values()) {
  if (nd.deg < 3 || nd.entryOf != null) continue;
  // legIndex -> pair 组号（pairs 里存的是 legs 的下标）
  const pairOf = new Map();
  (nd.pairs || []).forEach((g, gi) => g.forEach((li) => pairOf.set(li, gi)));
  const isJunction = nd.kind === 't' || nd.kind === 'cross' || nd.kind === 'multi';

  for (let i = 0; i < nd.legs.length; i++) {
    for (let j = 0; j < nd.legs.length; j++) {
      if (i === j) continue;
      const A = nd.legs[i], B = nd.legs[j];
      const inB = norm(A.bearing + Math.PI);
      const d = norm(B.bearing - inB), ad = Math.abs(d);
      const mv = ad < Math.PI / 4 ? 't' : ad > (Math.PI * 3) / 4 ? 'u' : d > 0 ? 'r' : 'l';

      let ok = true, why = '', R = null;
      if (A.o === 1 && A.end !== 1) { ok = false; why = 'A-not-in'; }
      else if (B.o === 1 && B.end !== 0) { ok = false; why = 'B-not-out'; }
      else if (Math.abs((RANK[A.c] ?? 0) - (RANK[B.c] ?? 0)) > 2) { ok = false; why = 'rank'; }
      else if (A.tu || B.tu) { ok = false; why = 'tunnel'; }
      else if (mv === 'u') {
        const samePair = pairOf.has(i) && pairOf.get(i) === pairOf.get(j);
        if (!samePair) { ok = false; why = 'u-fork'; }
        else if (!isJunction) { ok = false; why = 'u-no-opening'; }
        else {
          R = uturnRadius(nd, A, B);
          if (R < R_MIN) { ok = false; why = 'u-tight'; }
        }
      }

      if (ok) {
        allowed++;
        if (mv === 'u') uturns++;
        turns.push(R === null ? { n: nd.id, f: i, t: j, m: mv } : { n: nd.id, f: i, t: j, m: mv, r: +R.toFixed(2) });
      } else {
        banned++;
        banReasons[why] = (banReasons[why] || 0) + 1;
      }
      turnByKind[nd.kind] = (turnByKind[nd.kind] || 0) + 1;
    }
  }
}
console.log(`[turn] allowed=${allowed} banned=${banned} uturn=${uturns} ${JSON.stringify(banReasons)}`);

// ---------- 10. 统计 + 输出 ----------
const kindHist = {}, degHist = {}, effHist = {};
for (const nd of topoNodes.values()) {
  kindHist[nd.kind] = (kindHist[nd.kind] || 0) + 1;
  degHist[nd.deg] = (degHist[nd.deg] || 0) + 1;
  effHist[nd.effDeg] = (effHist[nd.effDeg] || 0) + 1;
}
const stats = {
  ways: roads.length, rawNodes: nodeRefs.size,
  topoNodes: topoNodes.size, endNodes: nodes.size - topoNodes.size,
  segments: segs.length,
  roundabouts: roundabouts.length,
  ringNodes: roundabouts.reduce((a, r) => a + r.nodes.length, 0),
  ringEntries: roundabouts.reduce((a, r) => a + r.entries.length, 0),
  ringExits: roundabouts.reduce((a, r) => a + r.entries.reduce((b, e) => b + e.legs.length, 0), 0),
  gradeEdges: gradeEdges.length,
  gradeBridge: gradeEdges.filter((g) => g.bridge).length,
  gradeTunnel: gradeEdges.filter((g) => g.tunnel).length,
  ramps: ramps.length,
  rampSnapped: ramps.filter((r) => r.snapOffset != null).length,
  pairsMerged: [...nodes.values()].reduce((a, n) => a + n.pairs.reduce((b, g) => b + g.length - 1, 0), 0),
  turns: allowed + banned, allowed, banned, uturns, banReasons, turnByKind,
  totalKm: +(segs.reduce((a, s) => a + s.L, 0) / 1000).toFixed(1),
  kindHist, degHist, effHist,
  ms: Date.now() - t0,
};
console.log(JSON.stringify(stats, null, 1));
fs.writeFileSync(`${OUT}/topology-v2-stats.json`, JSON.stringify(stats, null, 1));

const thin = (pts, step = 20) => {
  if (pts.length <= 2) return pts.map((p) => [+p[0].toFixed(1), +p[1].toFixed(1)]);
  const out = [[+pts[0][0].toFixed(1), +pts[0][1].toFixed(1)]];
  let acc = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc >= step) { out.push([+pts[i][0].toFixed(1), +pts[i][1].toFixed(1)]); acc = 0; }
  }
  const last = pts[pts.length - 1];
  out.push([+last[0].toFixed(1), +last[1].toFixed(1)]);
  return out;
};
const nodeOut = (n) => ({
  id: n.id, x: +n.x.toFixed(1), z: +n.z.toFixed(1), kind: n.kind, deg: n.deg, effDeg: n.effDeg, level: n.level,
  entryOf: n.entryOf, pairs: n.pairs, gradeLegs: n.gradeLegs, sameLevelDeg: n.sameLevelDeg,
  legs: n.legs.map((l) => ({ seg: l.seg, end: l.end, bearing: +l.bearing.toFixed(3), w: l.w, l: l.l, c: l.c, o: l.o, br: l.br, tu: l.tu })),
});
const segOut = (s) => ({
  id: s.id, way: s.way, from: s.from, to: s.to,
  a: [+s.pts[0][0].toFixed(1), +s.pts[0][1].toFixed(1)],
  b: [+s.pts[s.pts.length - 1][0].toFixed(1), +s.pts[s.pts.length - 1][1].toFixed(1)],
  pts: thin(s.pts), L: +s.L.toFixed(1), w: s.w, l: s.l, c: s.c, o: s.o, br: s.br, tu: s.tu,
  ring: s.ring, gate: s.gate, ramp: s.ramp, name: s.name,
});
const v2 = {
  version: 2,
  generatedAt: new Date().toISOString(),
  nodes: [...topoNodes.values()].map(nodeOut),
  segs: segs.map(segOut),
  roundabouts,
  gradeEdges,
  ramps,
  turns,
};
fs.writeFileSync(`${OUT}/topology-v2.json`, JSON.stringify(v2));
console.log(`v2: nodes ${v2.nodes.length} segs ${v2.segs.length} rings ${roundabouts.length} gates ${gradeEdges.length} ramps ${ramps.length} ${(fs.statSync(`${OUT}/topology-v2.json`).size / 1e6).toFixed(1)}MB`);

// ---------- 11. 运行时精简实体（进 public/data） ----------
// 只保留"运行时无法从 token 反推"的信息：环岛实体、跨层边、匝道、**全量节点的腿集合**。
// 腿集合是全量拓扑接入的关键：运行时 buildJunctionInfo 靠 12/22/34m 网格几何扫描猜腿，
// 双幅算两腿、桥头只有 2 腿、环上 8 节点各自成路口都是这么来的。这里把构建期
// 按 OSM 节点 id 精确聚合的结果直接给出去，运行时按坐标认领即可。
// seg/end 一并导出：运行时 token 是 way 再切段的，与拓扑 seg 不一一对应，
// 但留着可以追溯每条腿来自哪一段拓扑边，排查时不用回头重跑构建器。
// 全量导出：36,949 个节点的腿集合一条不裁。用户明确要完整拓扑，
// 体积换正确性——未压缩 12~15MB，gzip 后约 2~3MB，一次性加载可接受。
// ---------- 几何内嵌 ----------
// 之前这份文件只描述"谁连谁"，几何要靠下游拿 seg 编号回 world.json 重新切一遍。
// 两次切分只要有一点不一致（节点坐标按 0.1m 取整、way 顺序、过滤规则），
// 画出来就会在接头处错位甚至整段消失 —— 这就是"拓扑是连的、路却是断的"的根。
// 现在把折线直接写进来：拓扑文件自己就是几何的唯一真源。
//
// 编码：flat 整数数组，单位 0.1m（dm），首点绝对、其后差分。
//   221k 个点 → 约 2MB，比逐个 [x,z] 浮点省一半以上；解出来是 cm 级精度，
//   远高于 OSM 原始数据（1e-7°≈1cm）不会损失可见精度。
const encPts = (pts) => {
  const out = [];
  let px = 0, pz = 0;
  for (let i = 0; i < pts.length; i++) {
    const cx = Math.round(pts[i][0] * 10);
    const cz = Math.round(pts[i][1] * 10);
    if (i === 0) { out.push(cx, cz); } else { out.push(cx - px, cz - pz); }
    px = cx; pz = cz;
  }
  return out;
};

// 断面弦位置（停止线 / 缘石回转起点）。这是**几何事实**，不是渲染偏好：
// 把它算在构建期，下游就不必各自实现一遍 trim 规则，也就不会各算各的。
const TRIM_CLASS_MIN = {
  motorway: 10, trunk: 10, primary: 9, secondary: 8, tertiary: 7,
  residential: 5.5, living_street: 5, unclassified: 5.5, service: 4.5, busway: 7,
  motorway_link: 6, trunk_link: 6, primary_link: 5, secondary_link: 5, tertiary_link: 4.5,
};
function trimOfLeg(nd, i) {
  if (nd.kind === 'end') return 0;
  if (!(nd.kind === 't' || nd.kind === 'cross' || nd.kind === 'multi')) return 0.8;
  const leg = nd.legs[i];
  const grade = new Set(nd.gradeLegs);
  let otherMax = leg.w;
  for (let k = 0; k < nd.legs.length; k++) {
    if (k === i || grade.has(k) !== grade.has(i)) continue;
    if (nd.legs[k].w > otherMax) otherMax = nd.legs[k].w;
  }
  const lo = Math.max(TRIM_CLASS_MIN[leg.c] ?? 5.5, leg.w / 2 + 1.2);
  const want = Math.max(lo, otherMax / 2 + 2);
  const segLen = segById.get(leg.seg)?.L ?? 1e6;
  // 双幅路的一个路口会被拆成 2~4 个节点，彼此只隔 10~20m；
  // 各自的 trim 必须被段长压住，否则相邻两块面互相吃掉、中间只剩一条缝。
  return +Math.max(2, Math.min(16, want, segLen * 0.45)).toFixed(2);
}

const nodeList = [...nodes.values()];
const nodeIndex = new Map(nodeList.map((n, i) => [n.id, i]));
const entNodes = nodeList.map((n) => ({
  id: n.id,
  x: +n.x.toFixed(1),
  z: +n.z.toFixed(1),
  kind: n.kind,
  deg: n.deg,
  effDeg: n.effDeg,
  level: n.level,
  sameLevelDeg: n.sameLevelDeg,
  entryOf: n.entryOf,
  pairs: n.pairs,
  gradeLegs: n.gradeLegs,
  legs: n.legs.map((l, i) => ({
    seg: l.seg,
    end: l.end,
    bearing: +l.bearing.toFixed(3),
    w: +l.w.toFixed(1),
    l: l.l,
    c: l.c,
    o: l.o,
    br: l.br,
    tu: l.tu,
    // 断面弦距节点中心的距离：ribbon 截到这里，路口面从这里开始
    trim: trimOfLeg(n, i),
  })),
}));
const ent = {
  version: 2,
  generatedAt: new Date().toISOString(),
  roundabouts: roundabouts.map((r) => ({
    id: r.id, center: r.center, radius: r.radius, ringWidth: r.ringWidth, cls: r.cls,
    entries: r.entries.map((e) => ({
      id: e.id, angle: e.angle, outBearing: e.outBearing, w: e.w,
      nodes: e.nodes.map((nid) => {
        const n = nodes.get(nid);
        return n ? [+n.x.toFixed(1), +n.z.toFixed(1)] : null;
      }).filter(Boolean),
      legs: e.legs.map((l) => ({ bearing: l.bearing, w: l.w, l: l.l, c: l.c })),
    })),
  })),
  gradeEdges: gradeEdges.map((g) => {
    const a = g.from != null ? nodeRefs.get(g.from) : null;
    const b = g.to != null ? nodeRefs.get(g.to) : null;
    return {
      id: g.id, level: g.level, cls: g.cls, bridge: g.bridge, tunnel: g.tunnel,
      length: g.length,
      from: a ? [+a.x.toFixed(1), +a.z.toFixed(1)] : null,
      to: b ? [+b.x.toFixed(1), +b.z.toFixed(1)] : null,
    };
  }),
  ramps: ramps.map((r) => {
    const s = segById.get(r.seg);
    const a = nodes.get(r.from), b = nodes.get(r.to);
    return {
      id: r.id, cls: r.cls, w: r.w, length: r.length, snapOffset: r.snapOffset,
      a: a ? [+a.x.toFixed(1), +a.z.toFixed(1)] : null,
      b: b ? [+b.x.toFixed(1), +b.z.toFixed(1)] : null,
      pts: s ? thin(s.pts, 30) : null,
    };
  }),
  // 掉头口：第 9 段判出来的 u 型转向，只有这几处是真的"两幅之间回身"。
  // 半径 r 就是掉头弧半径，运行时可以直接画弧，不用再猜。
  uturns: turns.filter((t) => t.m === 'u').map((t) => ({ n: t.n, f: t.f, t: t.t, r: t.r })),
  // 几何：每条边的中心折线。
  //
  // 用「列名 + 行数组」而不是对象数组：45,593 条边如果每条都写一遍
  // "id"/"a"/"b"/"w"/… 这些键名，光键名就吃掉 2.7MB；端点若写 OSM node id
  // （16 位数字）又是 1.5MB。改成列式 + 下标后同一个文件小 4MB 左右。
  //
  //   a / b  = 在 nodes[] 里的下标（不是 OSM id；节点的 id 字段才是 OSM id）
  //   p      = [x0,z0,dx,dz,...]，单位 0.1m，首点绝对、其后差分
  //   ra/gp/rp = 环岛号 / 跨层边号 / 匝道号，0 表示没有
  geom: {
    unit: 'dm',
    codec: 'delta',
    cols: ['id', 'a', 'b', 'w', 'l', 'c', 'o', 'br', 'tu', 'L', 'ra', 'gp', 'rp', 'p'],
    rows: segs.map((g) => [
      g.id,
      nodeIndex.get(g.from),
      nodeIndex.get(g.to),
      g.w, g.l, g.c, g.o, g.br, g.tu,
      +g.L.toFixed(1),
      g.ring ?? 0, g.gate ?? 0, g.ramp ?? 0,
      encPts(g.pts),
    ]),
  },
  nodes: entNodes,
};
fs.mkdirSync('public/data', { recursive: true });
fs.writeFileSync('public/data/road-topology.json', JSON.stringify(ent));
console.log(`entities: rings ${ent.roundabouts.length} gates ${ent.gradeEdges.length} ramps ${ent.ramps.length} nodes ${ent.nodes.length} ${(fs.statSync('public/data/road-topology.json').size / 1e6).toFixed(2)}MB -> public/data/road-topology.json`);
console.log(`ring nodes ${stats.ringNodes} -> ${stats.ringEntries} entries; pairs merged ${stats.pairsMerged}`);
