// 将 OSM 原始数据编译为项目世界数据：道路/铁路/水系/绿地/建筑/路口
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW = path.join(ROOT, 'data', 'raw');
const OUT = path.join(ROOT, 'public', 'data');
fs.mkdirSync(OUT, { recursive: true });

const ORIGIN = { lon: 112.5, lat: 23.05 };
const M_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const M_LAT = 110540;
const proj = (lon, lat) => [
  Math.round((lon - ORIGIN.lon) * M_LON * 10) / 10,
  Math.round(-(lat - ORIGIN.lat) * M_LAT * 10) / 10,
];

const ROAD_SPEC = {
  motorway: { lane: 3.75, lanes: 4, speed: 120, sidewalk: 0 },
  motorway_link: { lane: 3.5, lanes: 2, speed: 60, sidewalk: 0 },
  trunk: { lane: 3.5, lanes: 4, speed: 100, sidewalk: 0 },
  trunk_link: { lane: 3.5, lanes: 2, speed: 50, sidewalk: 0 },
  primary: { lane: 3.5, lanes: 4, speed: 60, sidewalk: 1 },
  primary_link: { lane: 3.5, lanes: 2, speed: 40, sidewalk: 0 },
  secondary: { lane: 3.5, lanes: 4, speed: 50, sidewalk: 1 },
  secondary_link: { lane: 3.5, lanes: 2, speed: 40, sidewalk: 0 },
  tertiary: { lane: 3.25, lanes: 2, speed: 40, sidewalk: 1 },
  tertiary_link: { lane: 3.25, lanes: 2, speed: 30, sidewalk: 0 },
  residential: { lane: 3.0, lanes: 2, speed: 30, sidewalk: 1 },
  living_street: { lane: 3.0, lanes: 2, speed: 20, sidewalk: 1 },
  unclassified: { lane: 3.25, lanes: 2, speed: 30, sidewalk: 1 },
  service: { lane: 2.75, lanes: 2, speed: 20, sidewalk: 0 },
  services: { lane: 2.75, lanes: 2, speed: 20, sidewalk: 0 },
  busway: { lane: 3.5, lanes: 2, speed: 60, sidewalk: 0 },
  track: { lane: 3.0, lanes: 1, speed: 20, sidewalk: 0 },
};
const PATH_SPEC = {
  footway: { lane: 2.0, lanes: 1, speed: 0, sidewalk: 0 },
  pedestrian: { lane: 5.0, lanes: 1, speed: 0, sidewalk: 0 },
  path: { lane: 1.5, lanes: 1, speed: 0, sidewalk: 0 },
  cycleway: { lane: 2.5, lanes: 1, speed: 0, sidewalk: 0 },
  steps: { lane: 2.0, lanes: 1, speed: 0, sidewalk: 0 },
  raceway: { lane: 3.0, lanes: 1, speed: 0, sidewalk: 0 },
};
const VEHICLE = new Set(Object.keys(ROAD_SPEC));
const PATHS = new Set(Object.keys(PATH_SPEC));
const IGNORE = new Set(['construction', 'proposed', 'platform', 'corridor', 'elevator', 'emergency_bay']);

const num = (v, d) => {
  if (v == null) return d;
  const n = parseFloat(String(v).replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : d;
};

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

// ---------- 读取基础设施 ----------
const infra = JSON.parse(fs.readFileSync(path.join(RAW, 'roads.json'), 'utf8'));
const nodeMap = new Map();
for (const el of infra.elements) if (el.type === 'node') nodeMap.set(el.id, [el.lon, el.lat]);

const readRaw = (name) => {
  const p = path.join(RAW, name);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : { elements: [] };
};
// 图层/建筑文件里的节点也要进表：它们的 node id 由坐标哈希得到，和路网文件天然一致。
const layersRaw = readRaw('layers.json');
const extraRaw = readRaw('islands-nature.json');
const buildingsRaw = readRaw('buildings.json');
for (const src of [layersRaw, extraRaw, buildingsRaw])
  for (const el of src.elements) if (el.type === 'node') nodeMap.set(el.id, [el.lon, el.lat]);

/** way → 经纬度点列：优先 geometry，其次按 nodes 查全局 nodeMap。 */
const wayLL = (el) => {
  if (el.geometry) return el.geometry.map((g) => [g.lon, g.lat]);
  const out = [];
  for (const n of el.nodes || []) {
    const ll = nodeMap.get(n);
    if (ll) out.push(ll);
  }
  return out;
};
const wayPts = (el) => wayLL(el).map(([lon, lat]) => proj(lon, lat));

const roads = [];
const nodeUse = new Map();
let wayId = 0;

for (const el of infra.elements) {
  if (el.type !== 'way') continue;
  const t = el.tags || {};
  const hw = t.highway;
  if (!hw || IGNORE.has(hw)) continue;
  const spec = VEHICLE.has(hw) ? ROAD_SPEC[hw] : PATH_SPEC[hw];
  if (!spec) continue;
  const isPath = !VEHICLE.has(hw);
  const ptsLL = (el.nodes || []).map((n) => nodeMap.get(n)).filter(Boolean);
  if (ptsLL.length < 2) continue;

  const pts = ptsLL.map(([lon, lat]) => proj(lon, lat));
  const oneway = t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.junction === 'roundabout';
  const bridge = t.bridge === 'yes' || t.bridge === 'viaduct' || t.bridge === 'boardwalk' || t.man_made === 'bridge';
  const tunnel = t.tunnel === 'yes' || t.tunnel === 'building_passage' || hw === 'corridor';
  const layer = num(t.layer, bridge ? 1 : tunnel ? -1 : 0);

  let lanes = Math.max(1, Math.round(num(t.lanes, spec.lanes)));
  let width = num(t.width, 0);
  if (width > 0) {
    lanes = Math.max(1, Math.round(width / spec.lane));
  } else {
    width = lanes * spec.lane + (isPath ? 0 : 0.6);
  }
  // 中国城市道路车道数上限修正
  if (!isPath && width > 46) {
    width = 46;
    lanes = Math.max(2, Math.round(width / spec.lane));
  }

  const nodes = [];
  for (let i = 0; i < el.nodes.length; i++) {
    if (!nodeMap.has(el.nodes[i])) continue;
    nodes.push(el.nodes[i]);
  }
  if (nodes.length !== pts.length) {
    // 跳过缺失节点，保持对齐
    const kept = [];
    for (let i = 0; i < el.nodes.length; i++) {
      const ll = nodeMap.get(el.nodes[i]);
      if (ll) kept.push({ n: el.nodes[i], p: proj(ll[0], ll[1]) });
    }
    pts.length = 0;
    nodes.length = 0;
    for (const k of kept) {
      pts.push(k.p);
      nodes.push(k.n);
    }
    if (pts.length < 2) continue;
  }

  // 路口判据必须数“方向”，不能数“被几条 way 引用”。
  // OSM 常把丁字/十字路口放在一条 way 的中间而不打断它：这时主路只贡献 1 次引用，
  // 支路再贡献 1 次，合计 2 < 阈值 3 —— 路口不成立 → 主路不会被 split → 支路车到点没有候选，
  // 整条支路在拓扑上等于死胡同（实测 16376 个真实路口被这样漏掉，占 3 向以上节点的 75%）。
  // 按方向计：端点贡献 1 个方向，中间穿过贡献 2 个（左右各一），阈值 3 的语义就变成“三岔以上”。
  // 链式接缝（两条 way 首尾相接）仍是 1+1=2，不会被误判成路口。
  if (!isPath)
    for (let i = 0; i < nodes.length; i++)
      nodeUse.set(nodes[i], (nodeUse.get(nodes[i]) || 0) + (i === 0 || i === nodes.length - 1 ? 1 : 2));

  let name = t['name:zh'] || t.name || '';
  if (name.length > 24) name = name.slice(0, 24);

  roads.push({
    i: wayId++,
    c: hw,
    n: name,
    w: Math.round(width * 10) / 10,
    l: lanes,
    o: oneway ? 1 : 0,
    b: bridge ? 1 : 0,
    u: tunnel ? 1 : 0,
    y: layer,
    p: hw === 'primary' || hw === 'secondary' || hw === 'trunk' || hw === 'motorway' ? 1 : 0,
    s: num(t.maxspeed, spec.speed),
    rb: t.junction === 'roundabout' ? 1 : 0,
    x: pts,
    id: nodes,
  });
}

// ---------- 环岛分组：OSM 常把一座环岛拆成多条 way，按共享节点做并查集 ----------
{
  const parent = new Map();
  const find = (a) => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(a) !== r) {
      const n = parent.get(a);
      parent.set(a, r);
      a = n;
    }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const owner = new Map();
  for (let i = 0; i < roads.length; i++) {
    if (!roads[i].rb) continue;
    parent.set(i, i);
    for (const n of roads[i].id) {
      if (n == null) continue;
      if (owner.has(n)) union(i, owner.get(n));
      else owner.set(n, i);
    }
  }
  const groups = new Map();
  let rid = 1;
  for (let i = 0; i < roads.length; i++) {
    if (!roads[i].rb) continue;
    const root = find(i);
    if (!groups.has(root)) groups.set(root, rid++);
    roads[i].r = groups.get(root);
  }
  for (const r of roads) delete r.rb;
  console.log(`环形交叉口：${groups.size} 座 / ${roads.filter((r) => r.r).length} 条 way`);
}

// ---------- 路口节点（被 3 条以上机动车道共用） ----------
const junctionNodes = [];
for (const [id, count] of nodeUse) {
  if (count < 3) continue;
  const ll = nodeMap.get(id);
  if (!ll) continue;
  const [x, z] = proj(ll[0], ll[1]);
  junctionNodes.push({ id, x, z });
}

// ---------- 图层 ----------
const layers = layersRaw;
// 补充抓取：岛屿（砚洲岛、琴沙岛、星湖诸岛）和 natural=wood/scrub/grassland。
// 这些不改变路网，只补齐水面之上的陆地和山体植被。
const extraLayers = extraRaw;

const ringsFromRelation = (rel) => {
  const segs = [];
  for (const m of rel.members || []) {
    if (m.type !== 'way' || !m.geometry) continue;
    if (m.role === 'inner') continue;
    const pts = m.geometry.map((g) => proj(g.lon, g.lat));
    if (pts.length >= 2) segs.push(pts);
  }
  return joinRings(segs);
};

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

/** 水域关系按 outer 分组，并把落在该 outer 内的 inner 内环作为洞保留。 */
function waterRelationParts(rel) {
  const outerSegs = [];
  const innerSegs = [];
  for (const m of rel.members || []) {
    if (m.type !== 'way' || !m.geometry) continue;
    const pts = m.geometry.map((g) => proj(g.lon, g.lat));
    if (pts.length < 2) continue;
    (m.role === 'inner' ? innerSegs : outerSegs).push(pts);
  }
  const outerRings = joinRings(outerSegs);
  const innerRings = joinRings(innerSegs);
  return outerRings.map((outer) => ({
    outer,
    holes: innerRings.filter((hole) => pointInRing(hole[0][0], hole[0][1], outer)),
  }));
}

function joinRings(segs) {
  const rings = [];
  const used = new Set();
  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    const ring = segs[i].slice();
    used.add(i);
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < segs.length; j++) {
        if (used.has(j)) continue;
        const s = segs[j];
        const d1 = dist2(ring[ring.length - 1], s[0]);
        const d2 = dist2(ring[ring.length - 1], s[s.length - 1]);
        const d3 = dist2(ring[0], s[0]);
        const d4 = dist2(ring[0], s[s.length - 1]);
        const m = Math.min(d1, d2, d3, d4);
        if (m > 4) continue;
        if (m === d1) ring.push(...s.slice(1));
        else if (m === d2) ring.push(...s.slice(0, -1).reverse());
        else if (m === d3) ring.unshift(...s.slice(0, -1));
        else ring.unshift(...s.slice(1).reverse());
        used.add(j);
        changed = true;
      }
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
const polyLen = (p) => {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return s;
};

const water = [];
const land = [];
const islands = [];
const rail = [];

function addArea(el, tag, kind, name) {
  let pts = null;
  if (el.type === 'way') pts = wayPts(el);
  if (!pts || pts.length < 3) return;
  if (pts.length > 180) pts = decimate(pts, 180);
  if (tag === 'water') water.push({ k: kind, n: name || '', p: pts });
  else land.push({ k: kind, p: pts });
}

const railType = (t) => {
  if (t.railway === 'light_rail') return 'light_rail';
  if (t.railway === 'subway') return 'subway';
  if (t.railway === 'tram') return 'tram';
  if (t.service === 'yard' || t.service === 'spur' || t.service === 'siding' || t.service === 'crossover') return 'service';
  if (t.highspeed === 'yes' || num(t.maxspeed, 0) >= 250) return 'high_speed';
  if (t.usage === 'main' && num(t.maxspeed, 0) >= 200) return 'intercity';
  return 'normal';
};

for (const el of layers.elements) {
  const t = el.tags || {};
  if (el.type === 'relation' && t.natural === 'water') {
    for (const part of waterRelationParts(el)) {
      const outer = part.outer.length > 220 ? decimate(part.outer, 220) : part.outer;
      const holes = part.holes.map((h) => (h.length > 160 ? decimate(h, 160) : h));
      water.push({
        k: t.water === 'river' ? 'river' : 'lake',
        n: t.name || '',
        p: outer,
        ...(holes.length ? { h: holes } : {}),
      });
    }
    continue;
  }
  if (el.type !== 'way') continue;
  const pts = wayPts(el);
  if (pts.length < 2) continue;
  if (t.railway && /^(rail|light_rail|subway|tram)$/.test(t.railway)) {
    rail.push({
      k: t.railway,
      t: railType(t),
      b: t.bridge === 'yes' || t.bridge === 'viaduct' ? 1 : 0,
      u: t.tunnel === 'yes' ? 1 : 0,
      y: num(t.layer, t.bridge ? 1 : 0),
      n: t.name || '',
      p: pts,
    });
    continue;
  }
  if (t.natural === 'water') {
    if (pts.length >= 3) water.push({ k: t.water === 'river' ? 'river' : 'lake', n: t.name || '', p: pts });
    continue;
  }
  if (t.waterway) {
    // 河流中心线也保留，用于水面细节
    if (pts.length >= 2 && (t.waterway === 'river' || t.waterway === 'canal')) {
      rail.push({ k: 'waterway', p: pts, b: 0, u: 0, y: 0, n: t.name || '' });
    }
    continue;
  }
  const kind = t.landuse || t.leisure || '';
  if (kind) {
    const map = {
      residential: 0,
      commercial: 1,
      retail: 1,
      industrial: 2,
      forest: 3,
      grass: 4,
      meadow: 4,
      farmland: 5,
      orchard: 5,
      park: 6,
      garden: 6,
      nature_reserve: 3,
      cemetery: 7,
      school: 8,
      university: 8,
      pitch: 9,
      golf_course: 4,
    };
    if (map[kind] !== undefined && pts.length >= 4) land.push({ k: map[kind], p: pts });
  }
}

// 补充图层：岛屿 + natural 植被
for (const el of extraLayers.elements) {
  const t = el.tags || {};
  const rings =
    el.type === 'relation'
      ? ringsFromRelation(el)
      : el.type === 'way'
        ? [wayPts(el)]
        : [];
  if (!rings.length) continue;

  if (t.place === 'island' || t.place === 'islet') {
    for (const ring of rings) {
      if (ring.length < 3) continue;
      islands.push({
        k: 'island',
        n: t.name || '',
        p: ring.length > 200 ? decimate(ring, 200) : ring,
      });
    }
    continue;
  }

  const natural = t.natural;
  const naturalKind =
    natural === 'wood' || natural === 'scrub' || natural === 'heath'
      ? 3
      : natural === 'grassland'
        ? 4
        : natural === 'bare_rock'
          ? 10
          : natural === 'sand' || natural === 'beach'
            ? 11
            : null;
  if (naturalKind == null) continue;
  for (const ring of rings) {
    if (ring.length < 4) continue;
    land.push({ k: naturalKind, p: ring.length > 220 ? decimate(ring, 220) : ring });
  }
}

// ---------- 建筑 ----------
const bj = buildingsRaw;
const buildings = [];
for (const el of bj.elements) {
  if (el.type !== 'way') continue;
  const pts = wayPts(el);
  if (pts.length < 4) continue;
  if (pts.length > 42) continue;
  const area = Math.abs(ringArea(pts));
  if (area < 18 || area > 40000) continue;
  const t = el.tags || {};
  let h = num(t.height, 0);
  if (!h) {
    const lv = num(t['building:levels'], 0);
    h = lv ? lv * 3.2 + 1.2 : 0;
  }
  if (!h) {
    const r = hash(String(el.id));
    if (t.building === 'house' || t.building === 'hut' || t.building === 'shed') h = 4 + r * 2;
    else if (t.building === 'industrial' || t.building === 'warehouse') h = 7 + r * 5;
    else if (t.building === 'apartments') h = 16 + r * 26;
    else h = 7 + r * 10 + Math.min(area / 600, 12);
  }
  // 端州/鼎湖中心区加成
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const d1 = Math.hypot(cx + 2900, cz - 200);
  const d2 = Math.hypot(cx - 7300, cz + 11500);
  const core = Math.min(d1, d2);
  if (core < 900 && h < 12) h = 12 + hash(String(el.id) + 'h') * 22;
  const bt = t.building || '';
  const am = t.amenity || '';
  let use = 0;
  if (/^(school|college|university|kindergarten)$/.test(bt) || /^(school|college|university|kindergarten)$/.test(am)) use = 1;
  else if (/^(hospital|clinic)$/.test(bt) || /^(hospital|clinic)$/.test(am)) use = 2;
  else if (/^(government|civic|public)$/.test(bt) || /^(townhall|public_building)$/.test(am)) use = 3;
  else if (bt === 'marketplace' || am === 'marketplace') use = 4;
  else if (bt === 'parking' || am === 'parking') use = 5;
  buildings.push({
    p: pts,
    h: Math.round(h * 10) / 10,
    k: /commercial|retail|office|hotel/.test(t.building || '') ? 1 : /industrial|warehouse/.test(t.building || '') ? 2 : 0,
    r: Math.round(hash(String(el.id)) * 100) / 100,
    ...(use ? { u: use } : {}),
  });
}

// ---------- 简化 ----------
function decimate(pts, maxPts) {
  if (pts.length <= maxPts) return pts;
  const step = pts.length / maxPts;
  const out = [];
  for (let i = 0; i < maxPts - 1; i++) out.push(pts[Math.floor(i * step)]);
  out.push(pts[pts.length - 1]);
  return out;
}
function ringArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return a / 2;
}

// ---------- 行政区边界（阿里 DataV，完整端州/鼎湖） ----------
const districts = [];
try {
  const dg = JSON.parse(fs.readFileSync(path.join(RAW, 'districts-zhaoqing.json'), 'utf8'));
  const simp = (ring, tol = 10) => {
    const out = [ring[0]];
    let last = ring[0];
    for (let i = 1; i < ring.length; i++) {
      if (Math.hypot(ring[i][0] - last[0], ring[i][1] - last[1]) >= tol || i === ring.length - 1) {
        out.push(ring[i]);
        last = ring[i];
      }
    }
    return out;
  };
  for (const f of dg.features) {
    const name = f.properties?.name;
    if (!['端州区', '鼎湖区', '高要区', '四会市'].includes(name)) continue;
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const rings = [];
    for (const poly of polys) {
      for (const ring of poly) {
        const pts = ring.map(([lon, lat]) => proj(lon, lat));
        if (pts.length >= 4) rings.push(simp(pts));
      }
    }
    const c = f.properties.center || (() => {
      // 数据源没有 center 时用最大环的顶点均值兜底，避免标签全堆在原点
      let best = [];
      for (const poly of polys) for (const ring of poly) if (ring.length > best.length) best = ring;
      let sx = 0, sy = 0;
      for (const [lon, lat] of best) { sx += lon; sy += lat; }
      return best.length ? [sx / best.length, sy / best.length] : [ORIGIN.lon, ORIGIN.lat];
    })();
    districts.push({ name, adcode: f.properties.adcode, center: proj(c[0], c[1]), rings });
  }
} catch (e) {
  console.warn('districts skipped', e.message);
}

// ---------- 道路抽稀 ----------
function simplifyRoad(r) {
  const p = r.x;
  if (p.length <= 3) return r;
  const keep = [0];
  let last = p[0];
  for (let i = 1; i < p.length - 1; i++) {
    const d = Math.hypot(p[i][0] - last[0], p[i][1] - last[1]);
    if (d > 14) {
      keep.push(i);
      last = p[i];
    }
  }
  keep.push(p.length - 1);
  r.x = keep.map((i) => p[i]);
  r.id = keep.map((i) => r.id[i]);
  return r;
}
for (const r of roads) simplifyRoad(r);

// 小水塘（<250㎡）在驾驶视角几乎不可见，却要各占一块几何，直接剔除换取帧率。
for (let i = water.length - 1; i >= 0; i--) {
  const w = water[i];
  if (w.k === 'river') continue;
  if (Math.abs(ringArea(w.p)) < 250) water.splice(i, 1);
}

const stats = {
  roads: roads.length,
  vehicleRoads: roads.filter((r) => VEHICLE.has(r.c)).length,
  pathRoads: roads.filter((r) => PATHS.has(r.c)).length,
  bridges: roads.filter((r) => r.b).length,
  tunnels: roads.filter((r) => r.u).length,
  rails: rail.length,
  water: water.length,
  land: land.length,
  islands: islands.length,
  buildings: buildings.length,
  junctions: junctionNodes.length,
  districts: districts.length,
  km: Math.round(roads.reduce((s, r) => s + polyLen(r.x), 0) / 1000),
};

fs.writeFileSync(
  path.join(OUT, 'world.json'),
  JSON.stringify({ origin: ORIGIN, districts, roads, junctions: junctionNodes, rail, water, land, islands, buildings, stats })
);
console.log(stats);
console.log('world.json', (fs.statSync(path.join(OUT, 'world.json')).size / 1e6).toFixed(2), 'MB');
