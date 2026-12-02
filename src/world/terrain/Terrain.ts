import * as THREE from 'three';
import { Geo } from '../geo';
import type { RoadNetwork } from '../road/RoadNetwork';
import { ROAD_LIFT } from '../road/RoadNetwork';
import { hash2, clamp } from '../../core/math';

const URBAN = [
  { x: -2870, z: -220, r: 3600 },
  { x: 7200, z: -12700, r: 3000 },
  { x: -2400, z: 3100, r: 2400 },
];

export class Terrain {
  geo: Geo;
  group = new THREE.Group();
  private far!: THREE.Mesh;
  private near!: THREE.Mesh;
  private nearGeo!: THREE.BufferGeometry;
  private nearCenter = new THREE.Vector2(1e9, 1e9);
  private nearSize = 2800;
  private quality: 'low' | 'medium' | 'high' = 'medium';
  /** 近景网格必须对齐 DEM 节点（16m），否则三角插值误差会戳穿路面 */
  private step = 16;
  /** DEM 节点级的“路面高度”栅格，用于把近景压到路面以下，避免近处路段被地形盖住 */
  private roadTop: Float32Array | null = null;
  private roadNode: Uint8Array | null = null;
  /** 顶点颜色按 DEM 节点缓存（颜色只和位置有关），重建时省掉坡度计算 */
  private colorCache = new Map<number, number[]>();
  private roads?: RoadNetwork;
  /** 近景隧道遮罩：在片元里挖掉洞身内的地形，避免 16m 网格把土三角伸进隧道。 */
  private maskRes = 1024;
  private maskData = new Uint8Array(1024 * 1024 * 4);
  private maskTex: THREE.DataTexture;
  private maskMin = new THREE.Vector2();
  private maskSize = new THREE.Vector2(1, 1);
  private maskRange = 520;
  private maskBase = -60;
  mat: THREE.MeshStandardMaterial;
  private farMat: THREE.MeshStandardMaterial;
  /**
   * 远景在近景块范围内挖洞（避免 70m 粗网格戳穿近景与路面）。
   * 必须用片元 discard，不能用 `material.clippingPlanes`：裁剪面在 three.js 里是**交集**，
   * 4 个面只会「只保留」近景方块，方块外整片世界会被裁光（远景消失、露出黑底）。
   * half 是半边长，由 nearSize/2 驱动；center 与 nearCenter 同一个对象（uniform 直接引用）。
   */
  private nearCutHalf = { value: 1400 };

  constructor(geo: Geo) {
    this.geo = geo;
    this.mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      map: this.detailTexture(),
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.farMat = this.mat.clone();
    this.installNearCut(this.farMat);
    this.maskTex = new THREE.DataTexture(this.maskData, this.maskRes, this.maskRes, THREE.RGBAFormat);
    this.maskTex.minFilter = THREE.NearestFilter;
    this.maskTex.magFilter = THREE.NearestFilter;
    this.maskTex.needsUpdate = true;
    this.installTunnelMask(this.mat);
    this.step = geo.meta.step;
    // 构造期不铺几何：路网还没建，先算一遍会被 setRoads() 全量推倒重来。
    // buildFar/buildNear 在首次创建 mesh 时自行挂到 group，setRoads() 只替换 geometry。
  }

  private installTunnelMask(mat: THREE.MeshStandardMaterial) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uMask = { value: this.maskTex };
      shader.uniforms.uMaskMin = { value: this.maskMin };
      shader.uniforms.uMaskSize = { value: this.maskSize };
      shader.uniforms.uMaskRange = { value: this.maskRange };
      shader.uniforms.uMaskBase = { value: this.maskBase };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTunnelWorld;')
        .replace('void main() {', 'void main() {\n  vTunnelWorld = (modelMatrix * vec4(position, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uMask;
          uniform vec2 uMaskMin;
          uniform vec2 uMaskSize;
          uniform float uMaskRange;
          uniform float uMaskBase;
          varying vec3 vTunnelWorld;`
        )
        .replace(
          'void main() {',
          `void main() {
          vec2 maskUv = (vTunnelWorld.xz - uMaskMin) / max(uMaskSize, vec2(0.001));
          if (maskUv.x >= 0.0 && maskUv.x <= 1.0 && maskUv.y >= 0.0 && maskUv.y <= 1.0) {
            float m = texture2D(uMask, maskUv).r;
            if (m > 0.002) {
              float roof = m * uMaskRange + uMaskBase;
              if (vTunnelWorld.y < roof - 0.04) discard;
            }
          }`
        );
    };
    mat.customProgramCacheKey = () => 'terrain-tunnel-mask-v1';
  }

  /**
   * 远景挖洞：片元落在近景方块内就 discard。
   * （`clippingPlanes` 是交集语义，做不到"挖掉一个矩形"，只能用 discard。）
   */
  private installNearCut(mat: THREE.MeshStandardMaterial) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNearCutCenter = { value: this.nearCenter };
      shader.uniforms.uNearCutHalf = this.nearCutHalf;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vNearCutPos;')
        .replace(
          'void main() {',
          'void main() {\n  vNearCutPos = (modelMatrix * vec4(position, 1.0)).xz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec2 uNearCutCenter;
          uniform float uNearCutHalf;
          varying vec2 vNearCutPos;`
        )
        .replace(
          'void main() {',
          `void main() {
          if (abs(vNearCutPos.x - uNearCutCenter.x) < uNearCutHalf &&
              abs(vNearCutPos.y - uNearCutCenter.y) < uNearCutHalf) discard;`
        );
    };
    mat.customProgramCacheKey = () => 'terrain-far-near-cut-v1';
  }

  /** 明挖隧道洞顶必须在两端地面以下，否则它只是普通路基，不能按隧道开槽/遮罩。 */
  private cutIsBuried(t: import('../types').Tokens) {
    if (t.tunnelKind !== 'cut' || t.coverTop == null) return true;
    const p0 = t.p[0];
    const p1 = t.p[t.p.length - 1];
    const g = Math.min(this.geo.groundAt(p0[0], p0[1]), this.geo.groundAt(p1[0], p1[1]));
    return t.coverTop <= g + 0.35;
  }

  /** 把当前近景块内的明挖隧道暗埋段 / 山岭隧道洞口路堑写成一张 512² 遮罩。 */
  private updateTunnelMask(x0: number, z0: number, size: number) {
    const data = this.maskData;
    data.fill(0);
    const res = this.maskRes;
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (!t.u || !t.tunnelKind) continue;
        if (!this.cutIsBuried(t)) continue;
        const isCut = t.tunnelKind === 'cut';
        const spans: [number, number][] = [];
        if (isCut) {
          spans.push([Math.max(0, (t.portalA ?? 0) - 14), Math.min(t.d, (t.portalB ?? t.d) + 14)]);
        } else {
          // 山岭隧道只处理洞口 26m：把洞口以上、洞顶以下的土皮 discard 掉，
          // 让路堑和洞门真正露出来。不能再沿整条隧道开槽（那是 4.8km 的大沟）。
          spans.push([0, Math.min(t.d, 26)]);
          spans.push([Math.max(0, t.d - 26), t.d]);
        }
        const rad = isCut ? t.w / 2 + 5.5 : t.w / 2 + 5.0;
        for (const [s0, s1] of spans) {
          if (s1 <= s0) continue;
          for (let s = s0; s <= s1 + 0.01; s += 4) {
            const ss = Math.min(s, s1);
            const [x, z] = this.roads.pointAtDist(t, ss);
            if (x < x0 - rad || z < z0 - rad || x > x0 + size + rad || z > z0 + size + rad) continue;
            const roof = isCut
              ? this.roads.elevAtDist(t, ss) + (t.clearance || 5.6)
              : this.roads.elevAtDist(t, ss) + (t.clearance || 5.6) + 0.4;
            const enc = Math.max(1, Math.min(255, Math.round(((roof - this.maskBase) / this.maskRange) * 255)));
            const ci = Math.floor(((x - x0) / size) * res);
            const cj = Math.floor(((z - z0) / size) * res);
            const r = Math.ceil((rad / size) * res);
            for (let j = cj - r; j <= cj + r; j++) {
              if (j < 0 || j >= res) continue;
              for (let i = ci - r; i <= ci + r; i++) {
                if (i < 0 || i >= res) continue;
                const px = x0 + ((i + 0.5) / res) * size;
                const pz = z0 + ((j + 0.5) / res) * size;
                if (Math.hypot(px - x, pz - z) > rad) continue;
                const k = (j * res + i) * 4;
                if (data[k] < enc) {
                  data[k] = enc;
                  data[k + 1] = enc;
                  data[k + 2] = enc;
                  data[k + 3] = 255;
                }
              }
            }
          }
        }
      }
    }
    this.maskMin.set(x0, z0);
    this.maskSize.set(size, size);
    this.maskTex.needsUpdate = true;
  }

  private detailTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d')!;
    // 基准必须接近白。map 是乘算，底色偏灰（旧版 #9a9a90）会把整块地面压暗成"裸泥"，
    // 城区看起来不像水泥、城外看起来不像土。
    ctx.fillStyle = '#eceae4';
    ctx.fillRect(0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.93 + Math.random() * 0.07;
      img.data[i] = clamp(236 * n, 0, 255);
      img.data[i + 1] = clamp(234 * n, 0, 255);
      img.data[i + 2] = clamp(228 * n, 0, 255);
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // 铺装分缝：256/3 ≈ 85px 一格，配 uv = x/6 就是 2m 一块的水泥板。
    // 没有这圈缝，贴地看地面是一整片均匀噪点，分不出远近。
    ctx.strokeStyle = 'rgba(118,114,106,0.34)';
    ctx.lineWidth = 1.6;
    for (let i = 1; i < 3; i++) {
      const p = Math.round((size / 3) * i) + 0.5;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
    }
    // 细碎砂砾/污渍
    for (let i = 0; i < 700; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      ctx.fillStyle = Math.random() > 0.5 ? 'rgba(96,96,88,0.10)' : 'rgba(255,255,252,0.12)';
      ctx.fillRect(x, y, Math.random() * 2.4 + 1, Math.random() * 2.4 + 1);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    // 细节乘子必须按线性读，不能当 sRGB 贴图 —— 否则 0.93 的亮度会被再压一次。
    tex.colorSpace = THREE.NoColorSpace;
    return tex;
  }

  private colorAt(x: number, z: number, h: number) {
    const slope = this.geo.slopeAt(x, z).slope;
    let urban = false;
    let dmin = 1e9;
    for (const u of URBAN) {
      const d = Math.hypot(x - u.x, z - u.z);
      dmin = Math.min(dmin, d);
      if (d < u.r) urban = true;
    }
    const n = hash2(x * 0.013, z * 0.013);
    const n2 = hash2(x * 0.11 + 9, z * 0.11 - 4);
    let r: number, g: number, b: number;
    if (urban && h < 80) {
      // 城区铺装：偏冷的水泥灰。旧值 (0.47,0.46,0.43) 乘上被压暗的细节贴图后是深褐，
      // 贴地看就是一片裸泥。
      r = 0.37 + n * 0.04;
      g = 0.37 + n * 0.04;
      b = 0.36 + n * 0.03;
    } else if (h > 120) {
      r = 0.17 + n * 0.05;
      g = 0.22 + n * 0.06;
      b = 0.14 + n * 0.04;
    } else {
      r = 0.26 + n * 0.07;
      g = 0.30 + n * 0.08;
      b = 0.19 + n * 0.05;
    }
    if (slope > 0.5) {
      const k = clamp((slope - 0.5) / 0.5, 0, 1) * 0.7;
      r = r * (1 - k) + (0.36 + n2 * 0.08) * k;
      g = g * (1 - k) + (0.34 + n2 * 0.07) * k;
      b = b * (1 - k) + (0.30 + n2 * 0.06) * k;
    }
    if (h < 12 && dmin > 1200) {
      r *= 0.9;
      g *= 0.94;
      b *= 0.9;
    }
    return [r, g, b];
  }

  /**
   * 远景网格只有 ~70m 精度，线性插值经常高于真实地形，而路面只比 DEM 高 0.5m，
   * 于是山坡上的路会被远景“吞掉”。这里逐条地面道路采样：凡是三角形插值高度
   * 高于路面的，就把该三角形三个角点整体下压，保证远景不会盖住任何一条路。
   */
  private clearRoadPokes(hs: Float32Array, gw: number, gh: number, dx: number, dz: number) {
    const bounds = this.geo.bounds;
    const MARGIN = 0.9;
    const lower = (x: number, z: number, roadY: number) => {
      const fx = (x - bounds.minX) / dx;
      const fz = (z - bounds.minZ) / dz;
      if (fx < 0 || fz < 0 || fx >= gw - 1 || fz >= gh - 1) return;
      const i = Math.min(gw - 2, Math.floor(fx));
      const j = Math.min(gh - 2, Math.floor(fz));
      const tx = fx - i;
      const tz = fz - j;
      // 与 buildFar 的三角划分一致：(a,c,b) 与 (b,c,d)
      let ia: number;
      let ib: number;
      let ic: number;
      let wa: number;
      let wb: number;
      let wc: number;
      if (tx + tz <= 1) {
        ia = j * gw + i;
        ic = (j + 1) * gw + i;
        ib = j * gw + i + 1;
        wa = 1 - tx - tz;
        wc = tz;
        wb = tx;
      } else {
        ib = j * gw + i + 1;
        ic = (j + 1) * gw + i;
        ia = (j + 1) * gw + i + 1;
        wb = 1 - tz;
        wc = 1 - tx;
        wa = tx + tz - 1;
      }
      const h = wa * hs[ia] + wb * hs[ib] + wc * hs[ic];
      const need = roadY - MARGIN;
      if (h > need) {
        // 只压“本来就贴着路面”的顶点。旧写法按三角形插值高差 d 把三个顶点整体下压，
        // 山脚一条低路会让同一个三角形里的 200m 山峰也跟着掉到 100m —— 九源隧道
        // 周围的山就是这样被削平的，洞门于是悬在平台上。单个顶点高差超过 18m 的
        // 是山体本身，不是 poke，不能动。
        for (const iv of [ia, ib, ic]) {
          const dh = hs[iv] - need;
          if (dh > 0 && dh <= 18) hs[iv] = need;
        }
      }
    };
    if (this.roads) {
      // 依据实际（已平滑的）路面标高下压，避免平滑后的路被远景粗网格重新盖住
      for (const t of this.roads.tokens) {
        if (t.b || t.u) continue;
        const pts = t.p;
        for (let k = 0; k < pts.length - 1; k++) {
          const [x1, z1] = pts[k];
          const [x2, z2] = pts[k + 1];
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.01) continue;
          const n = Math.max(1, Math.ceil(len / 6));
          // 远景粗网格也要按**当前**路面基准下压。旧值 0.36 是 ROAD_LIFT 改成 0.06
          // 之前的路面高度，会让远景地形比近景路面高出 0.30m，远处整条路像被土埋住。
          const y1 = t.elev[k] + ROAD_LIFT;
          const y2 = t.elev[k + 1] + ROAD_LIFT;
          for (let s = 0; s <= n; s++) {
            const f = s / n;
            lower(x1 + (x2 - x1) * f, z1 + (z2 - z1) * f, y1 + (y2 - y1) * f);
          }
        }
      }
      return;
    }
    for (const r of this.geo.world.roads) {
      if (r.b || r.u) continue; // 桥梁高于地面，隧道本来就该被地形盖住
      const pts = r.x;
      for (let k = 0; k < pts.length - 1; k++) {
        const [x1, z1] = pts[k];
        const [x2, z2] = pts[k + 1];
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.01) continue;
        const n = Math.max(1, Math.ceil(len / 6));
        for (let s = 0; s <= n; s++) {
          const f = s / n;
          const x = x1 + (x2 - x1) * f;
          const z = z1 + (z2 - z1) * f;
          lower(x, z, this.geo.heightAt(x, z) + 0.52);
        }
      }
    }
  }

  /**
   * 把每条地面道路的**实际路基标高**写到 DEM 节点栅格上（取最小值），
   * 并标记“路基节点”。近景网格与 DEM 节点对齐后，路基节点直接填/挖到 `elev - 0.02`，
   * 邻近节点只挖不填，两者之间的三角面自然形成路堤/路堑边坡。
   * 注意：路面本体在 `elev + ROAD_LIFT`（RoadNetwork.ts），这里不要再加额外的负偏移，
   * 否则路基与路面之间会露出半米高的土墙。
   */
  private buildRoadTop() {
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const rt = new Float32Array(m.width * m.height).fill(Infinity);
    const rn = new Uint8Array(m.width * m.height);
    const inv = 1 / this.step;
    const mark = (x: number, z: number, y: number) => {
      const i = Math.round((x - b.minX) * inv);
      const j = Math.round((z - b.minZ) * inv);
      if (i < 0 || j < 0 || i >= m.width || j >= m.height) return;
      const idx = j * m.width + i;
      if (y < rt[idx]) rt[idx] = y;
      rn[idx] = 1;
    };
    if (this.roads) {
      for (const t of this.roads.tokens) {
        if (t.b || t.u) continue; // 桥、隧道不参与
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
    } else {
      // 路网还没构建时的兜底（之后 setRoads 会重建）
      for (const r of this.geo.world.roads) {
        if (r.b || r.u) continue;
        const pts = r.x;
        for (let k = 0; k < pts.length - 1; k++) {
          const [x1, z1] = pts[k];
          const [x2, z2] = pts[k + 1];
          const len = Math.hypot(x2 - x1, z2 - z1);
          if (len < 0.01) continue;
          const n = Math.max(1, Math.ceil(len / 6));
          for (let s = 0; s <= n; s++) {
            const f = s / n;
            const x = x1 + (x2 - x1) * f;
            const z = z1 + (z2 - z1) * f;
            mark(x, z, this.geo.heightAt(x, z) + 0.16);
          }
        }
      }
    }
    this.roadTop = rt;
    this.roadNode = rn;
  }

  private isRoadNode(x: number, z: number) {
    const rn = this.roadNode;
    if (!rn) return false;
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const i = Math.round((x - b.minX) / this.step);
    const j = Math.round((z - b.minZ) / this.step);
    if (i < 0 || j < 0 || i >= m.width || j >= m.height) return false;
    return rn[j * m.width + i] === 1;
  }

  /** 顶点处 3×3 邻域内的最低路面标高 */
  private roadTopNear(x: number, z: number): number {
    const rt = this.roadTop;
    if (!rt) return Infinity;
    const m = this.geo.meta;
    const b = this.geo.bounds;
    const ci = Math.round((x - b.minX) / this.step);
    const cj = Math.round((z - b.minZ) / this.step);
    let best = Infinity;
    for (let j = cj - 1; j <= cj + 1; j++) {
      if (j < 0 || j >= m.height) continue;
      for (let i = ci - 1; i <= ci + 1; i++) {
        if (i < 0 || i >= m.width) continue;
        const v = rt[j * m.width + i];
        if (v < best) best = v;
      }
    }
    return best;
  }

  /** 把环岛范围削成一个低于路面的平台，边缘 14m 内 smoothstep 接回原地形。 */
  private flattenRoundabouts(hs: Float32Array, x0: number, z0: number, step: number, n: number, gw: number) {
    if (!this.roads || !this.roads.roundabouts.length) return;
    for (const rb of this.roads.roundabouts) {
      const outer = rb.r + rb.w / 2;
      const base = rb.y - 0.3;
      const reach = outer + 26;
      const i0 = Math.max(0, Math.floor((rb.x - reach - x0) / step));
      const i1 = Math.min(n, Math.ceil((rb.x + reach - x0) / step));
      const j0 = Math.max(0, Math.floor((rb.z - reach - z0) / step));
      const j1 = Math.min(n, Math.ceil((rb.z + reach - z0) / step));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const x = x0 + i * step;
          const z = z0 + j * step;
          const d = Math.hypot(x - rb.x, z - rb.z);
          if (d > reach) continue;
          const k = Math.max(0, Math.min(1, (d - outer) / 26));
          const t = k * k * (3 - 2 * k);
          const kk = j * gw + i;
          const h = hs[kk];
          const target = base + (h - base) * t;
          if (h > target) hs[kk] = target;
        }
      }
    }
  }

  /**
   * 只挖隧道真正露天的部分：
   * - 明挖/下沉式：两端敞开引道 + 洞口，暗埋段不挖；
   * - 山岭隧道：只在洞口挖 10m 左右的洞门槽，绝不沿线开 4.8km 的大沟；
   * - 浅埋短隧道：只挖洞口，不做假纵坡。
   */
  private carveTunnelOpenings(hs: Float32Array, x0: number, z0: number, step: number, n: number, gw: number) {
    if (!this.roads) return;
    const lower = (x: number, z: number, y: number, rad: number) => {
      const fi = (x - x0) / step;
      const fj = (z - z0) / step;
      const r = Math.ceil(rad / step);
      const i0 = Math.max(0, Math.floor(fi) - r);
      const i1 = Math.min(n, Math.ceil(fi) + r);
      const j0 = Math.max(0, Math.floor(fj) - r);
      const j1 = Math.min(n, Math.ceil(fj) + r);
      for (let jj = j0; jj <= j1; jj++) {
        for (let ii = i0; ii <= i1; ii++) {
          const dx = x0 + ii * step - x;
          const dz = z0 + jj * step - z;
          if (dx * dx + dz * dz > rad * rad) continue;
          const kk = jj * gw + ii;
          if (hs[kk] > y) hs[kk] = y;
        }
      }
    };
    for (const t of this.roads.tokens) {
      if (!t.u || t.p.length < 2 || !t.tunnelKind) continue;
      if (!this.cutIsBuried(t)) continue;
      const half = t.w / 2 + (t.tunnelKind === 'mountain' ? 5.0 : 2.8);
      const spans: [number, number][] = [];
      if (t.tunnelKind === 'cut') {
        spans.push([0, t.portalA || 0]);
        spans.push([t.portalB || t.d, t.d]);
      } else {
        // 山岭隧道洞口要切出一段真正的路堑，否则 20m 网格的最后一排土三角
        // 会像一块绿布一样糊在洞门上，从外面看就是“洞口被山体埋住”。
        spans.push([0, Math.min(t.d, 26)]);
        spans.push([Math.max(0, t.d - 26), t.d]);
      }
      // 洞口槽：所有隧道都需要把洞门从地形里“切”出来，否则洞门会被山体埋住。
      const a = t.portalA ?? 0;
      const b = t.portalB ?? t.d;
      spans.push([Math.max(0, a - 8), Math.min(t.d, a + 4)]);
      spans.push([Math.max(0, b - 4), Math.min(t.d, b + 8)]);
      for (const [s0, s1] of spans) {
        if (s1 <= s0) continue;
        for (let s = s0; s <= s1 + 0.01; s += 3.5) {
          const [x, z] = this.roads.pointAtDist(t, Math.min(s, s1));
          const y = this.roads.elevAtDist(t, Math.min(s, s1)) - 0.12;
          lower(x, z, y, half);
        }
      }
      // 暗埋段不再用几何挖沟：由近景材质的隧道遮罩按洞顶标高 discard 掉地形片元，
      // 这样既不会留下 16m 网格的土三角，也不会把整段山体挖成一条大沟。
    }
  }

  private buildFar() {
    const bounds = this.geo.bounds;
    const nx = 384;
    const nz = 432;
    const gw = nx + 1;
    const gh = nz + 1;
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const dx = (bounds.maxX - bounds.minX) / nx;
    const dz = (bounds.maxZ - bounds.minZ) / nz;
    const hs = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        hs[j * gw + i] = this.geo.heightAt(bounds.minX + i * dx, bounds.minZ + j * dz) - 0.22;
      }
    }
    this.clearRoadPokes(hs, gw, gh, dx, dz);
    // 远景网格 70m 一格，单个三角形就能从环道中间顶出来一大块土（俯拍是一条黑带）。
    // 环岛附近的远景顶点一律压到环道面以下，这块区域由近景网格负责。
    if (this.roads) {
      for (const rb of this.roads.roundabouts) {
        const outer = rb.r + rb.w / 2;
        const reach = outer + 30;
        const i0 = Math.max(0, Math.floor((rb.x - reach - bounds.minX) / dx));
        const i1 = Math.min(gw - 1, Math.ceil((rb.x + reach - bounds.minX) / dx));
        const j0 = Math.max(0, Math.floor((rb.z - reach - bounds.minZ) / dz));
        const j1 = Math.min(gh - 1, Math.ceil((rb.z + reach - bounds.minZ) / dz));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const x = bounds.minX + i * dx;
            const z = bounds.minZ + j * dz;
            if (Math.hypot(x - rb.x, z - rb.z) > reach) continue;
            const k = j * gw + i;
            const cap = rb.y - 0.3;
            if (hs[k] > cap) hs[k] = cap;
          }
        }
      }
    }
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        const x = bounds.minX + i * dx;
        const z = bounds.minZ + j * dz;
        pos.push(x, hs[j * gw + i], z);
        uv.push(x / 26, z / 26);
        const c = this.colorAt(x, z, this.geo.heightAt(x, z));
        col.push(c[0], c[1], c[2]);
      }
    }
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = j * gw + i;
        const bb = a + 1;
        const c = a + gw;
        const d = c + 1;
        idx.push(a, c, bb, bb, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    if (this.far) {
      this.far.geometry.dispose();
      this.far.geometry = g;
    } else {
      this.far = new THREE.Mesh(g, this.farMat);
      this.far.receiveShadow = true;
      this.far.renderOrder = 0;
      this.group.add(this.far);
    }
  }

  setRoads(roads: RoadNetwork) {
    this.roads = roads;
    // 路网标高（已平滑）确定后，重建路基栅格与远景，避免远景按旧 DEM 标高戳穿路面
    this.buildRoadTop();
    this.buildFar();
    this.buildNear(this.nearCenter.x, this.nearCenter.y);
  }

  private buildNear(cx: number, cz: number) {
    const step = this.step;
    const n = Math.ceil(this.nearSize / step);
    const size = n * step;
    const b = this.geo.bounds;
    // 对齐到 DEM 节点：x0 = minX + k*step，保证三角网与高程数据同相位
    const x0 = b.minX + Math.round((cx - size / 2 - b.minX) / step) * step;
    const z0 = b.minZ + Math.round((cz - size / 2 - b.minZ) / step) * step;
    this.updateTunnelMask(x0, z0, size);
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const gw = n + 1;
    const hs = new Float32Array(gw * gw);
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        hs[j * gw + i] = this.nodeHeight(x0 + i * step, z0 + j * step);
      }
    }
    // 环岛整体是一个平面，先把中心岛和环道下的地形削平，再向外 14m 顺坡，
    // 否则山坡会从环道中间顶出来，看起来像铺面被地形切成几块。
    this.flattenRoundabouts(hs, x0, z0, step, n, gw);
    // 隧道不再沿线开堑沟：山岭隧道保持山体完整，只挖出洞口；
    // 明挖/下沉式只挖敞开引道和洞口，暗埋段上面仍然有土。
    this.carveTunnelOpenings(hs, x0, z0, step, n, gw);
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const x = x0 + i * step;
        const z = z0 + j * step;
        const h = hs[j * gw + i];
        pos.push(x, h, z);
        uv.push(x / 6, z / 6);
        // 顶点与 DEM 节点一一对应，颜色缓存起来，避免每次重建都重算坡度
        const ni = Math.round((x - b.minX) / step);
        const nj = Math.round((z - b.minZ) / step);
        const key = nj * this.geo.meta.width + ni;
        let c = this.colorCache.get(key);
        if (!c) {
          c = this.colorAt(x, z, h);
          this.colorCache.set(key, c);
          if (this.colorCache.size > 300000) this.colorCache.clear();
        }
        col.push(c[0], c[1], c[2]);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        const b = a + 1;
        const c = a + n + 1;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    if (this.nearGeo) this.nearGeo.dispose();
    this.nearGeo = g;
    if (!this.near) {
      this.near = new THREE.Mesh(g, this.mat);
      this.near.receiveShadow = true;
      this.near.renderOrder = 1;
      this.group.add(this.near);
    } else {
      this.near.geometry = g;
    }
    this.nearCenter.set(x0 + size / 2, z0 + size / 2);
    this.updateNearCut();
  }

  /** 让远景的挖洞跟随近景块（uniform 驱动，不需要重建几何） */
  private updateNearCut() {
    this.nearCutHalf.value = this.nearSize / 2;
  }

  /** 近景单个节点的高度（与 heightAt 的三角插值共用同一套节点规则）。 */
  private nodeHeight(x: number, z: number) {
    let h = this.geo.groundAt(x, z) - 0.03;
    const rt = this.roadTopNear(x, z);
    if (rt < Infinity) {
      const cap = rt - 0.02;
      if (this.isRoadNode(x, z)) h = cap;
      else if (h > cap) h = cap;
    }
    return h;
  }

  /**
   * 玩家眼睛看到的那个地面高度（车辆/交通/相机贴地都用它）。
   *
   * 必须和 buildNear 用同一套节点规则和三角剖分：`groundAt` 是重建后的城区地面场，
   * 而 `geo.heightAt` 是原始 DEM。两者在城区能差 0.2–3m，车若读 DEM 就会在
   * 视觉上完全平坦的路面上"爬坡/下陷"。
   */
  heightAt(x: number, z: number): number {
    const step = this.step;
    const b = this.geo.bounds;
    const fx = (x - b.minX) / step;
    const fz = (z - b.minZ) / step;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = clamp(fx - i, 0, 1);
    const tz = clamp(fz - j, 0, 1);
    const x0 = b.minX + i * step;
    const z0 = b.minZ + j * step;
    const ha = this.nodeHeight(x0, z0);
    const hb = this.nodeHeight(x0 + step, z0);
    const hc = this.nodeHeight(x0, z0 + step);
    // 与 buildNear 相同：(a,c,b) 覆盖 tx+tz<=1，其余由 (b,c,d) 覆盖。
    if (tx + tz <= 1) return ha * (1 - tx - tz) + hb * tx + hc * tz;
    const hd = this.nodeHeight(x0 + step, z0 + step);
    return hd * (tx + tz - 1) + hb * (1 - tz) + hc * (1 - tx);
  }

  update(px: number, pz: number) {
    if (this.nearCenter.distanceTo(new THREE.Vector2(px, pz)) > 160) {
      const snap = 16;
      this.buildNear(Math.round(px / snap) * snap, Math.round(pz / snap) * snap);
    }
  }

  setQuality(level: 'low' | 'medium' | 'high') {
    if (level === this.quality) return;
    this.quality = level;
    this.nearSize = level === 'low' ? 2400 : level === 'high' ? 3200 : 2800;
    const c = this.nearCenter;
    this.buildNear(c.x, c.y);
  }
}
