import * as THREE from 'three';
import { Geo } from '../geo';
import { RoadNetwork } from '../road/RoadNetwork';
import type { Tokens } from '../types';
import { specFor, BridgeSpec } from '../road/bridgeSpec';

type C3 = [number, number, number];

/** 桥塔 / 钢桁架 / 拉索用的轻量合并网格，全部合成 1 个 draw call。 */
class Steel {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];
  private n = 0;

  private tri(a: number[], b: number[], c: number[], color: C3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(color[0], color[1], color[2]);
    }
    this.idx.push(this.n, this.n + 1, this.n + 2);
    this.n += 3;
  }

  private quad(a: number[], b: number[], c: number[], d: number[], color: C3) {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  /** 任意两点之间的方截面杆件（拉索、桁架斜杆、塔腿）。 */
  beam(a: number[], b: number[], w: number, h: number, color: C3) {
    let dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    // 选一个不跟杆件平行的参考向量
    let rx = 0, ry = 1, rz = 0;
    if (Math.abs(dy) > 0.94) { rx = 1; ry = 0; rz = 0; }
    // right = d × up
    let nx = dy * rz - dz * ry, ny = dz * rx - dx * rz, nz = dx * ry - dy * rx;
    let nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    // up2 = right × d
    const ux = ny * dz - nz * dy, uy = nz * dx - nx * dz, uz = nx * dy - ny * dx;
    const hw = w / 2, hh = h / 2;
    const p = (q: number[], sx: number, sy: number) => [
      q[0] + nx * hw * sx + ux * hh * sy,
      q[1] + ny * hw * sx + uy * hh * sy,
      q[2] + nz * hw * sx + uz * hh * sy,
    ];
    const a0 = p(a, -1, -1), a1 = p(a, 1, -1), a2 = p(a, 1, 1), a3 = p(a, -1, 1);
    const b0 = p(b, -1, -1), b1 = p(b, 1, -1), b2 = p(b, 1, 1), b3 = p(b, -1, 1);
    this.quad(a0, b0, b1, a1, color);
    this.quad(a1, b1, b2, a2, color);
    this.quad(a2, b2, b3, a3, color);
    this.quad(a3, b3, b0, a0, color);
    this.quad(b0, b3, b2, b1, color);
    this.quad(a0, a1, a2, a3, color);
  }

  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, color: C3, yaw = 0) {
    const hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const p = (dx: number, y: number, dz: number) => [cx + dx * c - dz * s, y, cz + dx * s + dz * c];
    const a0 = p(-hx, y0, -hz), b0 = p(hx, y0, -hz), c0 = p(hx, y0, hz), d0 = p(-hx, y0, hz);
    const a1 = p(-hx, y1, -hz), b1 = p(hx, y1, -hz), c1 = p(hx, y1, hz), d1 = p(-hx, y1, hz);
    this.quad(a1, d1, c1, b1, color);
    this.quad(a0, b0, c0, d0, color);
    this.quad(a0, a1, b1, b0, color);
    this.quad(d0, c0, c1, d1, color);
    this.quad(a0, d0, d1, a1, color);
    this.quad(b0, b1, c1, c0, color);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const WHITE: C3 = [0.84, 0.86, 0.87];
const BLUE: C3 = [0.28, 0.48, 0.66];
const STEEL: C3 = [0.55, 0.56, 0.54];
const STEEL_DARK: C3 = [0.38, 0.39, 0.38];
const CABLE: C3 = [0.78, 0.8, 0.82];

/** 跨江大桥的塔、索、桁架。桥面本身仍由 RoadNetwork 铺。 */
export class Bridges {
  group = new THREE.Group();

  constructor(geo: Geo, roads: RoadNetwork) {
    const best = new Map<string, { t: Tokens; score: number }>();
    for (const t of roads.tokens) {
      if (!t.b || !t.n) continue;
      const spec = specFor(t.n);
      if (!spec || spec.kind === 'girder') continue;
      let water = 0;
      for (const p of t.p) if (geo.isWater(p[0], p[1])) water++;
      if (water < 2) continue;
      const score = water * 100000 + t.d;
      const cur = best.get(t.n);
      if (!cur || score > cur.score) best.set(t.n, { t, score });
    }

    const b = new Steel();
    let count = 0;
    for (const [name, { t }] of best) {
      const spec = specFor(name);
      if (!spec) continue;
      const cum = [0];
      for (let i = 1; i < t.p.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
      }
      const total = cum[cum.length - 1];
      const wi: number[] = [];
      for (let i = 0; i < t.p.length; i++) if (geo.isWater(t.p[i][0], t.p[i][1])) wi.push(i);
      if (!wi.length) continue;
      const at = (s: number) => {
        const q = Math.max(0, Math.min(total, s));
        let lo = 0, hi = cum.length - 1;
        while (lo < hi - 1) {
          const mid = (lo + hi) >> 1;
          if (cum[mid] <= q) lo = mid; else hi = mid;
        }
        const seg = Math.max(1e-6, cum[hi] - cum[lo]);
        const k = (q - cum[lo]) / seg;
        return {
          x: t.p[lo][0] + (t.p[hi][0] - t.p[lo][0]) * k,
          z: t.p[lo][1] + (t.p[hi][1] - t.p[lo][1]) * k,
          y: t.elev[lo] + (t.elev[hi] - t.elev[lo]) * k,
          yaw: Math.atan2(t.p[hi][1] - t.p[lo][1], t.p[hi][0] - t.p[lo][0]),
        };
      };
      const midS = (cum[wi[0]] + cum[wi[wi.length - 1]]) / 2;

      if (spec.kind === 'cable') this.cable(b, spec, t, at, midS, total);
      else if (spec.kind === 'truss') this.truss(b, t, at, cum, wi, total);
      count++;
    }

    if (!count) return;
    const g = b.build();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.name = 'bridges';
    this.group.add(mesh);
    console.info(`[bridges] ${count} 座 / ${g.index ? g.index.count / 3 : 0} 三角面`);
  }

  private cable(b: Steel, spec: BridgeSpec, t: Tokens, at: (s: number) => { x: number; z: number; y: number; yaw: number }, midS: number, total: number) {
    const H = spec.towerH ?? 80;
    const span = Math.min(spec.mainSpan, total * 0.8);
    const towers = spec.towers ?? 2;
    const towerS: number[] = [];
    if (towers === 2) towerS.push(midS - span / 2, midS + span / 2);
    else {
      for (let i = 0; i < towers; i++) towerS.push(midS + (i - (towers - 1) / 2) * (span / Math.max(1, towers - 1)));
    }
    const halfW = Math.min(9, Math.max(6, t.w * 0.32));
    for (const s of towerS) {
      const p = at(s);
      const deck = p.y;
      // “帆”形塔：两条腿从桥面两侧收到塔顶，中间 12 道横梁
      const top = { x: p.x, z: p.z, y: deck + H };
      const left = { x: p.x - Math.sin(p.yaw) * halfW, z: p.z + Math.cos(p.yaw) * halfW, y: deck };
      const right = { x: p.x + Math.sin(p.yaw) * halfW, z: p.z - Math.cos(p.yaw) * halfW, y: deck };
      const topL = { x: top.x - Math.sin(p.yaw) * 1.4, z: top.z + Math.cos(p.yaw) * 1.4, y: top.y };
      const topR = { x: top.x + Math.sin(p.yaw) * 1.4, z: top.z - Math.cos(p.yaw) * 1.4, y: top.y };
      b.beam([left.x, deck, left.z], [topL.x, topL.y, topL.z], 2.2, 2.2, WHITE);
      b.beam([right.x, deck, right.z], [topR.x, topR.y, topR.z], 2.2, 2.2, WHITE);
      // 上段蓝色涂装（阅江塔是蓝白相间）
      b.beam(
        [left.x + (topL.x - left.x) * 0.72, deck + H * 0.72, left.z + (topL.z - left.z) * 0.72],
        [topL.x, topL.y, topL.z],
        2.35,
        2.35,
        BLUE
      );
      b.beam(
        [right.x + (topR.x - right.x) * 0.72, deck + H * 0.72, right.z + (topR.z - right.z) * 0.72],
        [topR.x, topR.y, topR.z],
        2.35,
        2.35,
        BLUE
      );
      // 蓝色饰带
      b.beam([left.x, deck + H * 0.55, left.z], [topL.x, topL.y - H * 0.2, topL.z], 0.35, 0.35, BLUE);
      b.beam([right.x, deck + H * 0.55, right.z], [topR.x, topR.y - H * 0.2, topR.z], 0.35, 0.35, BLUE);
      for (let k = 1; k <= 12; k++) {
        const f = k / 13;
        const a = [left.x + (topL.x - left.x) * f, deck + H * f, left.z + (topL.z - left.z) * f];
        const c = [right.x + (topR.x - right.x) * f, deck + H * f, right.z + (topR.z - right.z) * f];
        b.beam(a, c, 0.5, 0.6, WHITE);
      }
      b.box(top.x, top.y - 0.6, top.z, 4.2, 1.3, 4.2, WHITE, p.yaw);
      // 单索面：从塔顶扇到桥面中线
      for (const dir of [-1, 1]) {
        for (let k = 1; k <= 9; k++) {
          const ds = (span / 2) * (k / 9) * dir;
          const q = at(s + ds);
          b.beam([top.x, top.y - 1.2, top.z], [q.x, q.y + 0.6, q.z], 0.16, 0.16, CABLE);
        }
      }
      // 塔墩
      b.box(p.x, deck - 3.2, p.z, 5.4, 3.4, 5.4, [0.55, 0.55, 0.52], p.yaw);
    }
  }

  private truss(b: Steel, t: Tokens, at: (s: number) => { x: number; z: number; y: number; yaw: number }, cum: number[], wi: number[], total: number) {
    const s0 = Math.max(0, cum[wi[0]] - 30);
    const s1 = Math.min(total, cum[wi[wi.length - 1]] + 30);
    const step = 11;
    const h = 8.2;
    const halfW = t.w / 2 + 0.6;
    for (const side of [-1, 1]) {
      let prevTop: number[] | null = null;
      let prevBot: number[] | null = null;
      for (let s = s0; s <= s1; s += step) {
        const p = at(s);
        const nx = -Math.sin(p.yaw) * halfW * side;
        const nz = Math.cos(p.yaw) * halfW * side;
        const bot = [p.x + nx, p.y + 0.3, p.z + nz];
        const top = [p.x + nx, p.y + 0.3 + h, p.z + nz];
        b.beam(bot, top, 0.42, 0.42, STEEL);
        if (prevTop && prevBot) {
          b.beam(prevTop, top, 0.5, 0.5, STEEL_DARK);
          b.beam(prevBot, bot, 0.5, 0.5, STEEL);
          const up = Math.round((s - s0) / step) % 2 === 0;
          b.beam(prevBot, top, 0.34, 0.34, STEEL_DARK);
          if (up) b.beam(prevTop, bot, 0.34, 0.34, STEEL_DARK);
        }
        prevTop = top;
        prevBot = bot;
      }
    }
    // 横向联系
    for (let s = s0; s <= s1; s += step * 2) {
      const p = at(s);
      b.beam(
        [p.x - Math.sin(p.yaw) * halfW, p.y + h, p.z + Math.cos(p.yaw) * halfW],
        [p.x + Math.sin(p.yaw) * halfW, p.y + h, p.z - Math.cos(p.yaw) * halfW],
        0.4,
        0.4,
        STEEL
      );
    }
  }
}
