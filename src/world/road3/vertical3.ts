/**
 * road3 · 竖向构件（桥 / 隧）
 *
 * 高程来源：`ElevField`（v1 token 的 `elev` 按线段连续插值），桥隧在此基础上
 * 只做"净空/坡度"约束，不另算一套纵断面。
 *
 * 规则：
 *   桥面 ≥ 沿线地面 + 5.2m；≥ 跨越的任意道路/桥面 + 5.0m（下方要能过车）
 *   引桥坡度 ≤ 5%，长度按高差反算，两端落到地面上 0.2m
 *   桥墩每 30m 一根，离地 <2.5m 不落墩，**落在任何路面上的墩一律不建**
 *   隧道埋深 7m，洞口 18m 内抬到地面下 0.6m；门脸是"两帮 + 过梁"，不是一堵实墙
 */
import * as THREE from 'three';
import type { Seg, Topo } from './topo';
import type { V2 } from './geom';
import type { ChunkRect } from '../road/roadSpec';
import type { NearHit } from './field3';

export const BR_LIFT = 5.2;
export const BR_CLEAR = 5.0;
export const BR_GIRDER = 0.85;
export const TU_DEPTH = 7.0;
const MAX_GRADE = 0.05;
const PIER_STEP = 30;

const smooth = (t: number) => t * t * (3 - 2 * t);

export interface VertCtx {
  /** 地面（不含桥隧） */
  ground: (x: number, z: number) => number;
  /** 全量最近中心线（含桥隧）——桥面/隧道自身的真实标高来自这里 */
  self: (x: number, z: number) => number | null;
  /** 自己这条 way 的标高（路口处不会被别的路抢走） */
  selfOfWay: (x: number, z: number, way: number) => number | null;
  /** 任意层的最近中心线（用来判"下面还有路/桥"），skipWay 排除自身 */
  near: (x: number, z: number, skipWay: number) => NearHit | null;
  /** 是否压在路面上（桥墩避让） */
  onRoad: (x: number, z: number) => boolean;
}

interface Builder {
  pos: number[];
}
function quad(b: Builder, a: V2, ya: number, c: V2, yc: number, d: V2, yd: number, e: V2, ye: number): void {
  b.pos.push(a[0], ya, a[1], c[0], yc, c[1], d[0], yd, d[1]);
  b.pos.push(a[0], ya, a[1], d[0], yd, d[1], e[0], ye, e[1]);
}
function meshOf(b: Builder, color: number, rough = 0.95): THREE.Mesh | null {
  if (!b.pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, side: THREE.DoubleSide }));
  m.castShadow = false;
  m.receiveShadow = true;
  m.matrixAutoUpdate = false;
  return m;
}

function arcLen(pts: V2[]): number[] {
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return s;
}
function normalAt(pts: V2[], i: number): V2 {
  const a = pts[Math.max(0, i - 1)];
  const b = pts[Math.min(pts.length - 1, i + 1)];
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l = Math.hypot(dx, dz) || 1;
  return [dz / l, -dx / l];
}
const at = (pts: V2[], s: number[], d: number): { x: number; z: number; i: number } => {
  let i = 1;
  while (i < s.length - 1 && s[i] < d) i++;
  const t = (d - s[i - 1]) / Math.max(1e-6, s[i] - s[i - 1]);
  return { x: pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, z: pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t, i };
};

/** 纵坡限制：两趟扫描，把 >5% 的段落压回去。 */
function clampGrade(y: number[], s: number[], maxG = MAX_GRADE): void {
  for (let i = 1; i < y.length; i++) {
    const lim = maxG * (s[i] - s[i - 1]);
    if (y[i] - y[i - 1] > lim) y[i] = y[i - 1] + lim;
    else if (y[i - 1] - y[i] > lim) y[i] = y[i - 1] - lim;
  }
  for (let i = y.length - 2; i >= 0; i--) {
    const lim = maxG * (s[i + 1] - s[i]);
    if (y[i] - y[i + 1] > lim) y[i] = y[i + 1] + lim;
  }
}

/** 桥面 / 隧底纵断面。 */
export function verticalProfile(seg: Seg, ctx: VertCtx): number[] {
  const pts = seg.pts;
  const s = arcLen(pts);
  const n = pts.length;
  const g = pts.map((p) => ctx.ground(p[0], p[1]));
  const out = new Array<number>(n);
  const way = seg.way;

  if (seg.br) {
    // 1) 真实桥面 = token 自己的 elev（v1 纵断面已经算好了桥面与引桥）
    const deck = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const own = ctx.selfOfWay(pts[i][0], pts[i][1], way) ?? ctx.self(pts[i][0], pts[i][1]);
      deck[i] = own === null ? g[i] + BR_LIFT : own;
    }
    // 2) 跨越其它道路/桥：下面要留净空
    for (let i = 0; i < n; i++) {
      const hit = ctx.near(pts[i][0], pts[i][1], way);
      if (hit && hit.d < 9 && !hit.tu) {
        /**
         * 只对**真正跨越**的邻路抬净空，并排的不算。
         *
         * 鼎湖互通 (7105,-13074) 有 4 条并排匝道，中心线相距 13~16m，`near()` 在
         * 9m 半径内必然命中邻桥（垂距 6.5m）。旧写法把它们当成"从下面穿过"，
         * 每条都按 `邻桥 + 6.2m` 抬升 —— 48m 长的短桥被抬到 12~13m，两端没有
         * 引桥，玩家看到的就是一排**悬空黑板**，路和桥完全接不上。
         *
         * 判据用方向余弦：|cos| ≥ 0.9（夹角 < 26°）视为并排/汇入，不抬。
         */
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(n - 1, i + 1)];
        const ux = b[0] - a[0];
        const uz = b[1] - a[1];
        const ul = Math.hypot(ux, uz) || 1;
        const cos = Math.abs((ux / ul) * hit.dx + (uz / ul) * hit.dz);
        if (cos < 0.9) deck[i] = Math.max(deck[i], hit.y + (hit.br ? BR_CLEAR + 1.2 : BR_CLEAR));
      }
      deck[i] = Math.max(deck[i], g[i] + 0.15);
    }
    // 3) 轻平滑（3 点两次），再按 5% 限坡；桥面本身不做长引桥重造——
    //    引桥是 v1 `relieveBridgeApproachGrades` 的产物，这里只修净空造成的台阶。
    let cur = deck;
    for (let pass = 0; pass < 2; pass++) {
      const nn = cur.slice();
      for (let i = 1; i < n - 1; i++) nn[i] = (cur[i - 1] + cur[i] * 2 + cur[i + 1]) / 4;
      cur = nn;
    }
    for (let i = 0; i < n; i++) out[i] = Math.max(cur[i], g[i] + 0.1);
    clampGrade(out, s);
    return out;
  }

  if (seg.tu) {
    /**
     * 洞底标高必须由"洞顶留覆土"反算，不能直接取 `地面 - 0.6`。
     *
     * 旧写法把洞口洞底抬到地面下 0.6m，再加 `H = 5.4` 的洞高，洞顶就冲到
     * 地面上 4.8m —— 玩家看到的就是路面上方悬空一个黑箱，箱底还漏光
     * （肇庆大道 31819/31833 实测 cover 8.24 / 地形 9.4）。
     * 改成 `cap = 地面 - H - 0.5`：洞顶永远在地面下 0.5m，箱体被土埋住。
     */
    for (let i = 0; i < n; i++) {
      const own = ctx.selfOfWay(pts[i][0], pts[i][1], way) ?? ctx.self(pts[i][0], pts[i][1]);
      const cap = g[i] - TUNNEL_H - 0.5;
      const body = own === null ? Math.min(g[i] - TU_DEPTH, cap) : Math.min(own, cap);
      out[i] = body;
    }
    const len = s[n - 1] || 1;
    const ramp = Math.min(18, len * 0.4);
    for (let i = 0; i < n; i++) {
      const d = Math.min(s[i], len - s[i]);
      if (d >= ramp) continue;
      const t = smooth(d / Math.max(0.5, ramp));
      const cap = g[i] - TUNNEL_H - 0.5;
      out[i] = cap + (out[i] - cap) * t;
    }
    clampGrade(out, s, 0.08);
    return out;
  }

  for (let i = 0; i < n; i++) out[i] = g[i] + 0.02;
  return out;
}

function inRect(seg: Seg, rect: ChunkRect): boolean {
  let mnX = Infinity;
  let mnZ = Infinity;
  let mxX = -Infinity;
  let mxZ = -Infinity;
  for (const p of seg.pts) {
    if (p[0] < mnX) mnX = p[0];
    if (p[0] > mxX) mxX = p[0];
    if (p[1] < mnZ) mnZ = p[1];
    if (p[1] > mxZ) mxZ = p[1];
  }
  return !(mxX < rect.minX - 10 || mnX > rect.maxX + 10 || mxZ < rect.minZ - 10 || mnZ > rect.maxZ + 10);
}

/** 桥隧构件按块裁剪：一条 7.8km 的桥不能在 40 个块里各建一遍（显存直接爆）。 */
const inside = (r: ChunkRect, x: number, z: number, pad = 26) =>
  x > r.minX - pad && x < r.maxX + pad && z > r.minZ - pad && z < r.maxZ + pad;

/** 折线按 ≤step 加密（4 点 599m 的桥直接出 3 个 200m 大面，必然一折一折）。 */
function densify(pts: V2[], y: number[], step = 10): { P: V2[]; Y: number[] } {
  const P: V2[] = [pts[0]];
  const Y: number[] = [y[0]];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dz = pts[i][1] - pts[i - 1][1];
    const d = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      P.push([pts[i - 1][0] + dx * f, pts[i - 1][1] + dz * f]);
      Y.push(y[i - 1] + (y[i] - y[i - 1]) * f);
    }
  }
  return { P, Y };
}

/** 轴对齐盒子：n 是横桥向，hd 沿桥向。 */
function boxAt(b: Builder, cx: number, cz: number, n: V2, hw: number, hd: number, yt: number, yb: number): void {
  const ux = -n[1];
  const uz = n[0];
  const c: V2[] = [
    [cx + n[0] * hw + ux * hd, cz + n[1] * hw + uz * hd],
    [cx - n[0] * hw + ux * hd, cz - n[1] * hw + uz * hd],
    [cx - n[0] * hw - ux * hd, cz - n[1] * hw - uz * hd],
    [cx + n[0] * hw - ux * hd, cz + n[1] * hw - uz * hd],
  ];
  for (let i = 0; i < 4; i++) {
    const p = c[i];
    const q = c[(i + 1) % 4];
    quad(b, p, yt, q, yt, q, yb, p, yb);
  }
  quad(b, c[0], yt, c[1], yt, c[2], yt, c[3], yt);
}

/** 桥：桥面板 + 边梁（封闭梁肋）+ 盖梁 + 独立墩柱。 */
function buildBridge(seg: Seg, y0: number[], ctx: VertCtx, rect: ChunkRect): THREE.Group {
  const g = new THREE.Group();
  const raw = seg.pts;
  // 两端各外延 8m：路口把 token 收在 trim 线以内，桥面只在 seg 端点停就会露出断口。
  const ext = (a: V2, b: V2): V2 => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    return [b[0] + (dx / l) * 8, b[1] + (dz / l) * 8];
  };
  const pts0: V2[] = [ext(raw[1] ?? raw[0], raw[0]), ...raw, ext(raw[raw.length - 2] ?? raw[0], raw[raw.length - 1])];
  const yExt = [y0[0], ...y0, y0[y0.length - 1]];
  const { P: pts, Y: y } = densify(pts0, yExt, 10);
  const half = seg.w / 2;
  const gd = Math.min(2.4, Math.max(1.0, seg.w * 0.14)); // 边梁深度
  const deck: Builder = { pos: [] };
  const side: Builder = { pos: [] };
  const piers: Builder = { pos: [] };
  const s = arcLen(pts);

  for (let i = 0; i + 1 < pts.length; i++) {
    if (!inside(rect, (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2)) continue;
    const n0 = normalAt(pts, i);
    const n1 = normalAt(pts, i + 1);
    const l0: V2 = [pts[i][0] + n0[0] * half, pts[i][1] + n0[1] * half];
    const r0: V2 = [pts[i][0] - n0[0] * half, pts[i][1] - n0[1] * half];
    const l1: V2 = [pts[i + 1][0] + n1[0] * half, pts[i + 1][1] + n1[1] * half];
    const r1: V2 = [pts[i + 1][0] - n1[0] * half, pts[i + 1][1] - n1[1] * half];
    quad(deck, l0, y[i], l1, y[i + 1], r1, y[i + 1], r0, y[i]);
    // 两侧边梁
    quad(side, l0, y[i], l0, y[i] - gd, l1, y[i + 1] - gd, l1, y[i + 1]);
    quad(side, r0, y[i] - gd, r0, y[i], r1, y[i + 1], r1, y[i + 1] - gd);
    // 梁底封闭，桥下不再是空壳
    quad(side, l0, y[i] - gd, l1, y[i + 1] - gd, r1, y[i + 1] - gd, r0, y[i] - gd);
  }

  const len = s[s.length - 1] || 0;
  for (let d = 12; d < len - 6; d += PIER_STEP) {
    const p = at(pts, s, d);
    if (!inside(rect, p.x, p.z, 8)) continue;
    const py = y[p.i] ?? y[0];
    const gy = ctx.ground(p.x, p.z);
    if (py - gy < 2.0) continue;
    // 墩位压在车行道上就跳（跨路口靠加大跨径）
    if (ctx.onRoad(p.x, p.z)) continue;
    const n = normalAt(pts, p.i);
    const top = py - gd;
    // 盖梁
    boxAt(piers, p.x, p.z, n, Math.min(half * 0.98, 9), 0.55, top, top - 0.85);
    // 墩柱
    const colTop = top - 0.85;
    const colBot = gy - 0.8;
    if (colTop - colBot > 0.8) boxAt(piers, p.x, p.z, n, Math.min(1.5, half * 0.45), 0.9, colTop, colBot);
  }

  const mDeck = meshOf(deck, 0x33363c);
  const mSide = meshOf(side, 0x9a9c9f);
  const mPier = meshOf(piers, 0x8b8e93);
  // 桥面/边梁/盖梁必须双面：法线朝下时单面材质从驾驶视角直接透视，只剩盖梁悬空
  for (const m of [mDeck, mSide, mPier]) {
    const mat = (m as any)?.material;
    if (mat) { mat.side = 2; mat.shadowSide = 2; }
  }
  if (mDeck) g.add(mDeck);
  if (mSide) g.add(mSide);
  if (mPier) g.add(mPier);
  return g;
}

/** 隧：洞身衬砌 + 洞内路面 + 洞口"两帮 + 过梁"。 */
const TUNNEL_H = 5.4;

function buildTunnel(seg: Seg, y: number[], ctx: VertCtx, rect: ChunkRect): THREE.Group {
  const g = new THREE.Group();
  const pts = seg.pts;
  const half = seg.w / 2 + 0.35;
  const walls: Builder = { pos: [] };
  const bore: Builder = { pos: [] };
  const H = TUNNEL_H;

  for (let i = 0; i + 1 < pts.length; i++) {
    if (!inside(rect, (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2)) continue;
    const n0 = normalAt(pts, i);
    const n1 = normalAt(pts, i + 1);
    const l0: V2 = [pts[i][0] + n0[0] * half, pts[i][1] + n0[1] * half];
    const r0: V2 = [pts[i][0] - n0[0] * half, pts[i][1] - n0[1] * half];
    const l1: V2 = [pts[i + 1][0] + n1[0] * half, pts[i + 1][1] + n1[1] * half];
    const r1: V2 = [pts[i + 1][0] - n1[0] * half, pts[i + 1][1] - n1[1] * half];
    quad(walls, l0, y[i], l0, y[i] + H, l1, y[i + 1] + H, l1, y[i + 1]);
    quad(walls, r0, y[i] + H, r0, y[i], r1, y[i + 1], r1, y[i + 1] + H);
    quad(walls, l0, y[i] + H, r0, y[i] + H, r1, y[i + 1] + H, l1, y[i + 1] + H);
    quad(bore, l0, y[i] + 0.02, l1, y[i + 1] + 0.02, r1, y[i + 1] + 0.02, r0, y[i] + 0.02);
  }

  // 门脸：两帮 + 过梁（中间必须留洞，不能是一堵整墙）
  for (const end of [0, 1]) {
    const i = end === 0 ? 0 : pts.length - 1;
    if (!inside(rect, pts[i][0], pts[i][1], 8)) continue;
    const j = end === 0 ? 1 : pts.length - 2;
    const n = normalAt(pts, i);
    const dx = pts[i][0] - pts[j][0];
    const dz = pts[i][1] - pts[j][1];
    const dl = Math.hypot(dx, dz) || 1;
    const ux = dx / dl;
    const uz = dz / dl;
    const w = half + 0.7;
    // 门脸顶必须压到地面以下：旧值 `ground + 0.2` 比地形高 0.2m，
    // 在洞口外露出一圈悬空的"框"（玩家看到的就是路面上方悬着一个黑箱）。
    // 压到 -0.2 后门脸被土埋住，只剩洞口本身露出来。
    const gy = Math.max(ctx.ground(pts[i][0], pts[i][1]) - 0.2, y[i] + H + 0.6);
    const yb = y[i] - 0.4;
    const p = (a: number, b: number): V2 => [pts[i][0] + n[0] * a + ux * b, pts[i][1] + n[1] * a + uz * b];
    const t = 0.55; // 门脸厚度
    const inner = half;
    // 左帮
    quad(walls, p(-w, 0), yb, p(-inner, 0), yb, p(-inner, t), gy, p(-w, t), gy);
    // 右帮
    quad(walls, p(inner, 0), yb, p(w, 0), yb, p(w, t), gy, p(inner, t), gy);
    // 过梁（洞顶以上）
    quad(walls, p(-inner, 0), y[i] + H, p(inner, 0), y[i] + H, p(inner, t), gy, p(-inner, t), gy);
  }

  const mW = meshOf(walls, 0x83868c);
  const mB = meshOf(bore, 0x2b2e33);
  if (mW) g.add(mW);
  if (mB) g.add(mB);
  return g;
}

/** 一个 chunk 内的全部桥隧构件。 */
export function buildVertical(topo: Topo, rect: ChunkRect, ctx: VertCtx): THREE.Group | null {
  const g = new THREE.Group();
  g.name = 'road3-vertical';
  for (const seg of topo.segs) {
    if (!seg.br && !seg.tu) continue;
    if (seg.ring) continue;
    if (!inRect(seg, rect)) continue;
    const y = verticalProfile(seg, ctx);
    g.add(seg.br ? buildBridge(seg, y, ctx, rect) : buildTunnel(seg, y, ctx, rect));
  }
  return g.children.length ? g : null;
}




