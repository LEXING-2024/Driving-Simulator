import * as THREE from 'three';
import { Geo } from '../geo';
import { LANDMARK_KEEPOUT, WALL_ROADS } from '../Landmarks';

/**
 * 建筑总开关。
 * false = 真实 OSM 楼与程序化补建楼都不生成、不渲染、不参与碰撞（碰撞也没意义，
 * 看不见的墙只会让车莫名其妙停住）。城区贴地/路网调试期间保持关闭。
 */
export const RENDER_BUILDINGS = false;

/** 地标占地范围内不生成任何建筑（OSM 楼和程序化补建都跳过）。 */
function inLandmark(x: number, z: number, pad = 0) {
  for (const k of LANDMARK_KEEPOUT) {
    if (Math.hypot(x - k.x, z - k.z) < k.r + pad) return true;
  }
  return false;
}
import { MeshBuilder } from '../geom';
import type { BuildingDef } from '../types';
import { hash2 } from '../../core/math';
import type { ChunkRect } from '../road/RoadNetwork';

function facadeTextures() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  const e = document.createElement('canvas');
  e.width = e.height = S;
  const ectx = e.getContext('2d')!;
  ctx.fillStyle = '#d8d5ce';
  ctx.fillRect(0, 0, S, S);
  ectx.fillStyle = '#000';
  ectx.fillRect(0, 0, S, S);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const px = 18 + x * 60;
      const py = 14 + y * 60;
      ctx.fillStyle = '#6d7a80';
      ctx.fillRect(px, py, 38, 36);
      ctx.fillStyle = 'rgba(255,255,255,0.15)';
      ctx.fillRect(px, py, 38, 5);
      ctx.strokeStyle = 'rgba(40,36,30,0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(px, py, 38, 36);
      const lit = hash2(x * 9 + y * 3, y * 7 + x) > 0.55;
      if (lit) {
        ectx.fillStyle = `rgba(255, ${170 + Math.floor(hash2(x, y) * 50)}, 110, ${0.5 + hash2(y, x) * 0.5})`;
        ectx.fillRect(px + 2, py + 2, 34, 32);
      }
    }
  }
  // 雨渍
  ctx.fillStyle = 'rgba(40,44,48,0.10)';
  for (let i = 0; i < 18; i++) ctx.fillRect(Math.random() * S, 0, 2 + Math.random() * 4, S);
  // 楼层分隔线：4 行窗 = 4 层，每层压一条横线 + 顶部檐口。
  // 没有这两样，墙面是整块米白，一栋 6 层的楼贴地看就是一个纸盒。
  ctx.fillStyle = 'rgba(74,66,56,0.22)';
  for (let r = 1; r < 4; r++) ctx.fillRect(0, r * 60 + 2, S, 3);
  ctx.fillStyle = 'rgba(58,52,44,0.34)';
  ctx.fillRect(0, S - 7, S, 7);
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;
  const em = new THREE.CanvasTexture(e);
  em.wrapS = em.wrapT = THREE.RepeatWrapping;
  em.anisotropy = 4;
  em.colorSpace = THREE.SRGBColorSpace;
  return { map, em };
}

function shopTextures() {
  const W = 256;
  const H = 128;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const e = document.createElement('canvas');
  e.width = W;
  e.height = H;
  const ectx = e.getContext('2d')!;
  ctx.fillStyle = '#4a4741';
  ctx.fillRect(0, 0, W, H);
  ectx.fillStyle = '#000';
  ectx.fillRect(0, 0, W, H);
  // 两间店面：玻璃橱窗 + 招牌
  for (let i = 0; i < 2; i++) {
    const x = 8 + i * 124;
    ctx.fillStyle = i === 0 ? '#3d3028' : '#283238';
    ctx.fillRect(x, 12, 112, 26);
    ctx.fillStyle = i === 0 ? '#c08f56' : '#6f9aa6';
    ctx.globalAlpha = 0.85;
    ctx.fillRect(x + 7, 20, 30, 8);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#33414c';
    ctx.fillRect(x, 42, 112, 74);
    ctx.fillStyle = 'rgba(120, 160, 175, 0.28)';
    ctx.fillRect(x + 4, 46, 48, 66);
    ctx.fillStyle = 'rgba(255, 214, 150, 0.12)';
    ctx.fillRect(x + 58, 46, 50, 66);
    ctx.strokeStyle = 'rgba(20,22,24,0.9)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x, 42, 112, 74);
    ctx.fillStyle = '#0c0d0f';
    ctx.fillRect(x + 50, 42, 5, 74);
    if (i === 0) {
      ectx.fillStyle = 'rgba(255, 170, 80, 0.9)';
      ectx.fillRect(x + 7, 20, 30, 8);
      ectx.fillStyle = 'rgba(255, 214, 150, 0.45)';
      ectx.fillRect(x + 4, 46, 48, 66);
    } else {
      ectx.fillStyle = 'rgba(120, 210, 255, 0.9)';
      ectx.fillRect(x + 7, 20, 30, 8);
      ectx.fillStyle = 'rgba(150, 210, 240, 0.35)';
      ectx.fillRect(x + 58, 46, 50, 66);
    }
  }
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;
  const em = new THREE.CanvasTexture(e);
  em.wrapS = em.wrapT = THREE.RepeatWrapping;
  em.colorSpace = THREE.SRGBColorSpace;
  return { map, em };
}

export interface Box {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  poly: number[][];
}

interface BuildingItem {
  pts: number[][];
  base: number;
  /** 台基顶面：外扩 1.5m 的灰台，楼体从这里起，跨坡的楼就不会悬空/被吞。 */
  pad: number;
  top: number;
  wallBase: number;
  tint: number;
  pal: [number, number, number];
  r: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class Buildings {
  geo: Geo;
  group = new THREE.Group();
  meshes: THREE.Mesh[] = [];
  wallMat!: THREE.MeshStandardMaterial;
  shopMat: THREE.MeshStandardMaterial | null = null;
  roofMat!: THREE.MeshStandardMaterial;
  private grid = new Map<string, number[]>();
  private boxes: Box[] = [];
  private items: BuildingItem[] = [];
  private cell = 60;
  /** 宋城墙沿线线段：墙上不能压楼，也不能让补建街区骑到墙身。 */
  private wallSegs: [number, number, number, number][] = [];

  /** 点到宋城墙中心线的距离是否小于 lim。 */
  private nearWall(x: number, z: number, pad = 0) {
    const lim = 11 + pad;
    for (const [x1, z1, x2, z2] of this.wallSegs) {
      const dx = x2 - x1, dz = z2 - z1;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 1e-6 ? ((x - x1) * dx + (z - z1) * dz) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(x - (x1 + dx * t), z - (z1 + dz * t)) < lim) return true;
    }
    return false;
  }

  /** 建筑层是否启用（关闭时连分块流都不该建）。 */
  get enabled() {
    return RENDER_BUILDINGS;
  }

  constructor(geo: Geo) {
    this.geo = geo;
    if (!RENDER_BUILDINGS) {
      console.info('[buildings] 已关闭：不生成 OSM 楼，也不做程序化补建');
      return;
    }
    this.prepare();
  }

  /** 只做碰撞索引与逐栋基础数据，几何按分块懒生成。 */
  private prepare() {
    const { map, em } = facadeTextures();
    const shop = shopTextures();
    this.wallMat = new THREE.MeshStandardMaterial({
      map,
      emissiveMap: em,
      emissive: new THREE.Color(0xffb36b),
      emissiveIntensity: 0.04,
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.06,
    });
    this.shopMat = new THREE.MeshStandardMaterial({
      map: shop.map,
      emissiveMap: shop.em,
      emissive: new THREE.Color(0xffc07a),
      // 白天默认不自发光。若 World.setTime() 在 buildings 建好之前就跑过，
      // 这里没兜住的话店铺招牌会一直亮着（贴地看是一条黑底黄灯的 LED 带）。
      emissiveIntensity: 0,
      vertexColors: true,
      roughness: 0.45,
      metalness: 0.15,
    });
    this.roofMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.05 });

    const defs = this.geo.world.buildings as BuildingDef[];
    // 先把宋城墙中心线抽出来，后面两层建筑都要避让
    this.wallSegs = [];
    for (const r of this.geo.world.roads) {
      if (!r.n || !WALL_ROADS.includes(r.n)) continue;
      const p = r.x;
      for (let i = 1; i < p.length; i++) {
        if (p[i - 1][0] < -5250 || p[i - 1][0] > -3650 || p[i][0] < -5250 || p[i][0] > -3650) continue;
        if (p[i - 1][1] < -380 || p[i - 1][1] > 280 || p[i][1] < -380 || p[i][1] > 280) continue;
        this.wallSegs.push([p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]]);
      }
    }
    console.info(`[wall] keepout segs ${this.wallSegs.length}`);
    const palette: [number, number, number][] = [
      [1.0, 0.97, 0.9],
      [0.86, 0.89, 0.9],
      [0.97, 0.91, 0.82],
      [0.8, 0.85, 0.87],
      [0.93, 0.87, 0.8],
    ];
    let bi = 0;
    for (const b of defs) {
      const pts = b.p;
      if (pts.length < 3) continue;
      let cx = 0;
      let cz = 0;
      let minH = Infinity;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pts) {
        cx += p[0];
        cz += p[1];
        minH = Math.min(minH, this.geo.groundAt(p[0], p[1]));
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[1]);
        maxZ = Math.max(maxZ, p[1]);
      }
      cx /= pts.length;
      cz /= pts.length;
      // 崇禧塔、阅江楼这些地标要自己建模，OSM 里的附属房先让位，别穿模。
      if (inLandmark(cx, cz)) continue;
      if (this.nearWall(cx, cz)) continue;
      const base = minH - 0.25;
      const top = this.geo.groundAt(cx, cz) + b.h;
      if (top - base < 1) continue;
      // 明暗差拉大。旧值 0.86–1.02 时，一整排 OSM 沿街楼是同一种米白，
      // 贴地看就是一道连续白墙，"一栋一栋"完全读不出来。
      const tint = 0.72 + b.r * 0.3;
      const pal = palette[Math.floor(b.r * palette.length) % palette.length];
      const bandH = Math.min(4.4, Math.max(2.2, b.h * 0.34));
      const wallBase = base + bandH;
      const pad = base + 0.8;
      this.items.push({ pts, base, pad, top, wallBase, tint, pal, r: b.r, minX, maxX, minZ, maxZ });
      // 碰撞
      const idx = this.boxes.length;
      this.boxes.push({ minX, maxX, minZ, maxZ, poly: pts });
      for (let gx = Math.floor(minX / this.cell); gx <= Math.floor(maxX / this.cell); gx++) {
        for (let gz = Math.floor(minZ / this.cell); gz <= Math.floor(maxZ / this.cell); gz++) {
          const key = `${gx},${gz}`;
          let arr = this.grid.get(key);
          if (!arr) {
            arr = [];
            this.grid.set(key, arr);
          }
          arr.push(idx);
        }
      }
      bi++;
    }
    console.info(`[buildings] ${bi} 栋（分块生成）`);
  }


  /** 生成一块建筑几何；不传矩形则整图。 */
  buildChunk(rect?: ChunkRect): THREE.Group | null {
    if (!RENDER_BUILDINGS) return null;
    const wall = new MeshBuilder();
    const roof = new MeshBuilder();
    const shopB = new MeshBuilder();
    const wallCol: number[] = [];
    const roofCol: number[] = [];
    const shopCol: number[] = [];
    for (const it of this.items) {
      if (rect && (it.maxX < rect.minX - 20 || it.minX > rect.maxX + 20 || it.maxZ < rect.minZ - 20 || it.minZ > rect.maxZ + 20)) continue;
      const { pts, pad, top, wallBase, tint, pal, r } = it;
      const b = { r };
      // 底层商铺
      let s = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len < 0.4) continue;
        const u0 = s / 6.0;
        const u1 = (s + len) / 6.0;
        const a0 = shopB.vertex(p[0], pad, p[1], u0, 0);
        const b0 = shopB.vertex(q[0], pad, q[1], u1, 0);
        const c0 = shopB.vertex(q[0], wallBase, q[1], u1, 1);
        const d0 = shopB.vertex(p[0], wallBase, p[1], u0, 1);
        shopB.quad(a0, b0, c0, d0);
        const sv = tint * (0.82 + b.r * 0.12);
        for (let k = 0; k < 4; k++) shopCol.push(sv, sv * 0.99, sv * 0.96);
        s += len;
      }
      // 墙体
      s = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (len < 0.4) continue;
        const u0 = s / 10.0;
        const u1 = (s + len) / 10.0;
        const v0 = wallBase / 12.8;
        const v1 = top / 12.8;
        const a = wall.vertex(p[0], wallBase, p[1], u0, v0);
        const bb = wall.vertex(q[0], wallBase, q[1], u1, v0);
        const c = wall.vertex(q[0], top, q[1], u1, v1);
        const d = wall.vertex(p[0], top, p[1], u0, v1);
        wall.quad(a, bb, c, d);
        for (let k = 0; k < 4; k++) {
          wallCol.push(tint * pal[0], tint * pal[1], tint * pal[2]);
        }
        s += len;
      }
      // 屋顶
      const shape = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(shape, []);
      const y = top + 0.04;
      const rb = roof.count;
      for (const p of pts) roof.vertex(p[0], y, p[1], p[0] / 8, p[1] / 8, 0, 1, 0);
      for (const tr of tris) roof.tri(rb + tr[0], rb + tr[2], rb + tr[1]);
      for (let k = 0; k < pts.length; k++) roofCol.push(0.19 + b.r * 0.05, 0.19 + b.r * 0.05, 0.18 + b.r * 0.05);
      // 台基：外扩 1.5m 的灰台，顶面 pad；侧面往下埋 2.5m，跨坡时把楼脚和地面之间的缝盖住。
      // 没有这一圈，跨坡楼要么悬空（底面高于坡脚），要么被地形吞掉一截。
      if (pts.length >= 3 && pts.length <= 10) {
        let pcx = 0, pcz = 0;
        for (const p of pts) { pcx += p[0]; pcz += p[1]; }
        pcx /= pts.length; pcz /= pts.length;
        const ext = 1.5;
        const poly: number[][] = pts.map((p) => {
          const dx = p[0] - pcx, dz = p[1] - pcz;
          const L = Math.hypot(dx, dz) || 1;
          return [p[0] + (dx / L) * ext, p[1] + (dz / L) * ext];
        });
        const pTris = THREE.ShapeUtils.triangulateShape(poly.map((p) => new THREE.Vector2(p[0], p[1])), []);
        const pTop = roof.count;
        for (const p of poly) roof.vertex(p[0], pad, p[1], p[0] / 8, p[1] / 8, 0, 1, 0);
        for (const tr of pTris) roof.tri(pTop + tr[0], pTop + tr[2], pTop + tr[1]);
        for (let k = 0; k < poly.length; k++) roofCol.push(0.31, 0.30, 0.28);
        for (let i = 0; i < poly.length; i++) {
          const p = poly[i], q = poly[(i + 1) % poly.length];
          const va = roof.vertex(p[0], pad, p[1], 0, 0);
          const vb = roof.vertex(q[0], pad, q[1], 1, 0);
          const vc = roof.vertex(q[0], pad - 2.5, q[1], 1, 1);
          const vd = roof.vertex(p[0], pad - 2.5, p[1], 0, 1);
          roof.quad(va, vb, vc, vd);
          for (let k = 0; k < 4; k++) roofCol.push(0.25, 0.24, 0.23);
        }
      }
    }
    if (!wall.count && !roof.count) return null;

    const group = new THREE.Group();
    if (wall.count) {
      const wg = wall.build();
      wg.setAttribute('color', new THREE.Float32BufferAttribute(wallCol, 3));
      const wm = new THREE.Mesh(wg, this.wallMat);
      wm.receiveShadow = true;
      wm.castShadow = false;
      wm.name = 'wall';
      group.add(wm);
    }
    if (shopB.count) {
      const sg = shopB.build();
      sg.setAttribute('color', new THREE.Float32BufferAttribute(shopCol, 3));
      const sm = new THREE.Mesh(sg, this.shopMat!);
      sm.receiveShadow = true;
      sm.name = 'shop';
      group.add(sm);
    }
    if (roof.count) {
      const rg = roof.build();
      rg.setAttribute('color', new THREE.Float32BufferAttribute(roofCol, 3));
      const rm = new THREE.Mesh(rg, this.roofMat);
      rm.receiveShadow = true;
      rm.name = 'roof';
      group.add(rm);
    }
    return group;
  }

  /** 0 = 白天，1 = 深夜；窗光随天色变化 */
  setNight(level: number) {
    if (!RENDER_BUILDINGS) return;
    const k = Math.max(0, Math.min(1, level));
    if (this.wallMat) this.wallMat.emissiveIntensity = 0.04 + k * 0.86;
    // 白天必须彻底关掉自发光：商铺贴图里那两条暖橙/亮青招牌本来就很饱和，
    // 再叠 0.08 的 emissive，贴地看就是一条黑底黄灯的 LED 灯带。
    if (this.shopMat) this.shopMat.emissiveIntensity = k * 1.05;
  }

  /** 圆与建筑轮廓碰撞，返回推出向量 */
  collide(x: number, z: number, radius: number): { x: number; z: number } | null {
    if (!RENDER_BUILDINGS) return null;
    const key = `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`;
    const arr = this.grid.get(key);
    if (!arr) return null;
    for (const idx of arr) {
      const b = this.boxes[idx];
      if (x < b.minX - radius || x > b.maxX + radius || z < b.minZ - radius || z > b.maxZ + radius) continue;
      let best = null as { x: number; z: number; d: number } | null;
      for (let i = 0, j = b.poly.length - 1; i < b.poly.length; j = i++) {
        const ax = b.poly[j][0];
        const az = b.poly[j][1];
        const bx = b.poly[i][0];
        const bz = b.poly[i][1];
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz || 1;
        let t = ((x - ax) * dx + (z - az) * dz) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = ax + dx * t;
        const pz = az + dz * t;
        const d = Math.hypot(x - px, z - pz);
        if (!best || d < best.d) best = { x: px, z: pz, d };
      }
      if (best && best.d < radius) {
        const nx = (x - best.x) / (best.d || 1);
        const nz = (z - best.z) / (best.d || 1);
        return { x: nx * (radius - best.d), z: nz * (radius - best.d) };
      }
    }
    return null;
  }
}
