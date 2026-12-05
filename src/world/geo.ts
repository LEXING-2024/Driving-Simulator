import type { AreaDef, DemMeta, WorldFile } from './types';

const pointInPoly = (x: number, z: number, poly: number[][]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const hit = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi;
    if (hit) inside = !inside;
  }
  return inside;
};

export class Geo {
  meta!: DemMeta;
  heights!: Float32Array;
  /** int16 编码时的高度网格（0.1m 量化），优先于 heights 使用。 */
  private h16: Int16Array | null = null;
  private hScale = 1;
  world!: WorldFile;
  private waterPolys: { poly: number[][]; holes: number[][][]; minX: number; maxX: number; minZ: number; maxZ: number; level: number }[] = [];
  private waterGrid = new Map<string, number[]>();
  private cell = 400;
  private levelCache = new WeakMap<number[][], number>();
  /**
   * 共享地面场（只存城区 bbox 的分块，1 格 2 字节）。约束外的格是哨兵 -32768，直接回退 DEM。
   * 全图存一份 Float32 要 75MB，核显共享显存会被挤爆（shader 编译直接 OOM 黑屏）。
   */
  private gbox: { x0: number; z0: number; w: number; h: number; data: Int16Array }[] = [];
  /** 建筑 footprint 索引（含 bbox），给“洞口是否落在建筑里”这类低频查询用。 */
  private bldIndex: { p: number[][]; minX: number; maxX: number; minZ: number; maxZ: number }[] | null = null;

  /**
   * 水位（唯一实现）。水面 mesh、桥面标高、桥墩入水深度、铁路跨水高度全读这个值。
   * 必须在多边形**内部**采样：边界点落在岸坡/堤顶，取边界会把水抬到淹岸；
   * 取单个中心点又可能落在江心洲上。这里栅格采样后取 30 分位。
   */
  levelForArea(pts: number[][], holes: number[][][] = []) {
    const cached = this.levelCache.get(pts);
    if (cached !== undefined) return cached;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[1]);
      maxZ = Math.max(maxZ, p[1]);
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxZ - minZ);
    const n = Math.max(3, Math.min(9, Math.round(Math.sqrt((w * h) / 90000)) + 3));
    const hs: number[] = [];
    for (let i = 1; i < n; i++) {
      for (let j = 1; j < n; j++) {
        const x = minX + (w * i) / n;
        const z = minZ + (h * j) / n;
        if (!pointInPoly(x, z, pts)) continue;
        let inHole = false;
        for (const hole of holes) {
          if (hole.length >= 3 && pointInPoly(x, z, hole)) {
            inHole = true;
            break;
          }
        }
        if (!inHole) hs.push(this.heightAt(x, z));
      }
    }
    let level: number;
    if (hs.length >= 3) {
      hs.sort((a, b) => a - b);
      level = hs[Math.floor((hs.length - 1) * 0.3)] + 0.06;
    } else {
      level = this.heightAt(pts[0][0], pts[0][1]) - 0.1;
    }
    this.levelCache.set(pts, level);
    return level;
  }

  private buildWaterIndex(areas: AreaDef[]) {
    this.waterPolys = [];
    for (const a of areas) {
      if (!a.p || a.p.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of a.p) {
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[1]);
        maxZ = Math.max(maxZ, p[1]);
      }
      const idx = this.waterPolys.length;
      const level = this.levelForArea(a.p, a.h ?? []);
      this.waterPolys.push({ poly: a.p, holes: a.h ?? [], minX, maxX, minZ, maxZ, level });
      const x0 = Math.floor(minX / this.cell);
      const x1 = Math.floor(maxX / this.cell);
      const z0 = Math.floor(minZ / this.cell);
      const z1 = Math.floor(maxZ / this.cell);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const key = `${x},${z}`;
          let arr = this.waterGrid.get(key);
          if (!arr) {
            arr = [];
            this.waterGrid.set(key, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  /**
   * 把一小片已知是平地的地方按固定标高整平，覆盖 DEM。
   *
   * 鼎湖山脚一带的 DEM 误差有 ±3m 级（山脚 DSM 混入了树冠/建筑），
   * 实际牌坊广场和门前路口是平的。不整平的话：
   *   terrace() 取最高点 → 台面被抬到 9m，南侧罗隐路只有 6.5m，广场浮空 2m。
   * DEM 在 Geo.load 里改，Terrain 和 RoadNetwork 之后都读 heightAt，因此一起变平。
   */
  private flattenPads() {
    const pads = [
      {
        // 鼎湖山牌坊 + 罗隐路/东进大道整个入口片区（约 480×300m）
        poly: [
          [6520, -12320],
          [7000, -12320],
          [7000, -12020],
          [6520, -12020],
        ],
        level: 6.8,
        feather: 50,
      },
    ];
    const m = this.meta;
    const xWest = (m.west - m.origin.lon) * m.metersPerLon;
    const zNorth = -(m.north - m.origin.lat) * m.metersPerLat;
    const edit = (idx: number, target: number) => {
      if (this.h16) {
        this.h16[idx] = Math.round(target / this.hScale);
      } else {
        this.heights[idx] = target;
      }
    };
    const read = (idx: number) => (this.h16 ? this.h16[idx] * this.hScale : this.heights[idx]);
    let n = 0;
    for (const pad of pads) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pad.poly) {
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[1]);
        maxZ = Math.max(maxZ, p[1]);
      }
      const i0 = Math.max(0, Math.floor((minX - pad.feather - xWest) / m.step));
      const i1 = Math.min(m.width - 1, Math.ceil((maxX + pad.feather - xWest) / m.step));
      const j0 = Math.max(0, Math.floor((minZ - pad.feather - zNorth) / m.step));
      const j1 = Math.min(m.height - 1, Math.ceil((maxZ + pad.feather - zNorth) / m.step));
      const inside = (x: number, z: number) => {
        let hit = false;
        for (let a = 0, b = pad.poly.length - 1; a < pad.poly.length; b = a++) {
          const xa = pad.poly[a][0], za = pad.poly[a][1];
          const xb = pad.poly[b][0], zb = pad.poly[b][1];
          if (za > z !== zb > z && x < ((xb - xa) * (z - za)) / (zb - za) + xa) hit = !hit;
        }
        return hit;
      };
      const edgeDist = (x: number, z: number) => {
        let d = Infinity;
        for (let a = 0, b = pad.poly.length - 1; a < pad.poly.length; b = a++) {
          const xa = pad.poly[a][0], za = pad.poly[a][1];
          const xb = pad.poly[b][0], zb = pad.poly[b][1];
          const dx = xb - xa, dz = zb - za;
          const l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((x - xa) * dx + (z - za) * dz) / l2));
          d = Math.min(d, Math.hypot(x - (xa + dx * t), z - (za + dz * t)));
        }
        return d;
      };
      for (let j = j0; j <= j1; j++) {
        const z = zNorth + j * m.step;
        for (let i = i0; i <= i1; i++) {
          const x = xWest + i * m.step;
          const d = edgeDist(x, z);
          const inn = inside(x, z);
          if (!inn && d > pad.feather) continue;
          const t = inn ? 1 : 1 - d / pad.feather;
          const w = t * t * (3 - 2 * t);
          const idx = j * m.width + i;
          const h = read(idx);
          edit(idx, h + (pad.level - h) * w);
          n++;
        }
      }
    }
    console.info(`[ground] 广场整平 ${n} 个 DEM 节点 → 6.8m`);
  }

  async load(onProgress?: (p: number, label: string) => void) {
    onProgress?.(0.04, '读取地形高程');
    const metaRes = await fetch('./data/dem.json');
    if (!metaRes.ok) throw new Error('dem.json 加载失败');
    this.meta = await metaRes.json();
    const binRes = await fetch('./data/dem.bin');
    if (!binRes.ok) throw new Error('dem.bin 加载失败');
    const buf = await binRes.arrayBuffer();
    if (this.meta.encoding === 'int16') {
      this.h16 = new Int16Array(buf);
      this.hScale = this.meta.scale ?? 0.1;
      this.heights = new Float32Array(0);
    } else {
      this.heights = new Float32Array(buf);
      this.h16 = null;
      this.hScale = 1;
    }
    onProgress?.(0.16, '读取真实路网');
    const worldRes = await fetch('./data/world.json');
    if (!worldRes.ok) throw new Error('world.json 加载失败');
    this.world = await worldRes.json();
    onProgress?.(0.4, '整理水系与街区');
    this.buildWaterIndex(this.world.water);
    onProgress?.(0.41, '整平牌坊广场');
    this.flattenPads();
    onProgress?.(0.42, '重建城区地面场');
    if (!/[?&]noground/.test(location.search)) this.buildGroundField(this.world);
    onProgress?.(0.45, '准备渲染');
    return this;
  }

  /**
   * 重建城区地面场。三步：
   *   1. 道路按等级限坡（快速路 4% / 主干 5% / 次干 6% / 支路 8%），改动 >8m 的点剔除（那是盘山路，不是平地）
   *   2. 建筑 footprint 内取 P20 作为该楼地面高度，权重 ×2
   *   3. 控制点铺到 DEM 网格 → 多源 BFS 扩散（600m）→ 2 轮 80m 平滑 → 只在建筑 mask 内替换
   *
   * 只在 7 个城区锚点 bbox 内做；mask 外严格保留 DEM 原值。
   */
  private buildGroundField(world: WorldFile) {
    const tStart = performance.now();
    const m = this.meta;
    const W = m.width, H = m.height, STEP = m.step;
    const b = this.bounds;
    if (!world.roads || !world.buildings) return;
    const readH = (idx: number) => (this.h16 ? this.h16[idx] * this.hScale : this.heights[idx]);
    this.gbox = [];

    // ---- 建筑密度 mask：200m 格 ≥2 栋，8 邻域 ≥6 格再膨胀一格 ----
    const BC = 200;
    const BW = Math.ceil((b.maxX - b.minX) / BC) + 1;
    const BH = Math.ceil((b.maxZ - b.minZ) / BC) + 1;
    const cnt = new Int32Array(BW * BH);
    for (const bl of world.buildings) {
      const np = bl.p.length || 1;
      let sx = 0, sz = 0;
      for (const q of bl.p) { sx += q[0]; sz += q[1]; }
      const gi = Math.floor((sx / np - b.minX) / BC);
      const gj = Math.floor((sz / np - b.minZ) / BC);
      if (gi < 0 || gi >= BW || gj < 0 || gj >= BH) continue;
      cnt[gj * BW + gi]++;
    }
    let mk = new Uint8Array(BW * BH);
    for (let i = 0; i < mk.length; i++) mk[i] = cnt[i] >= 2 ? 1 : 0;
    {
      const t = mk.slice();
      for (let j = 1; j < BH - 1; j++) {
        for (let i = 1; i < BW - 1; i++) {
          if (mk[j * BW + i]) continue;
          let c = 0;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) c += mk[(j + dj) * BW + i + di];
          if (c >= 6) t[j * BW + i] = 1;
        }
      }
      mk = t;
    }
    const maskAt = (x: number, z: number) => {
      const gx = (x - b.minX) / BC, gz = (z - b.minZ) / BC;
      const i = Math.max(0, Math.min(BW - 2, Math.floor(gx)));
      const j = Math.max(0, Math.min(BH - 2, Math.floor(gz)));
      const u = Math.max(0, Math.min(1, gx - i));
      const v = Math.max(0, Math.min(1, gz - j));
      return (mk[j * BW + i] * (1 - u) + mk[j * BW + i + 1] * u) * (1 - v)
        + (mk[(j + 1) * BW + i] * (1 - u) + mk[(j + 1) * BW + i + 1] * u) * v;
    };

    const ANCH: [number, number, number][] = [
      [-2870, -220, 3600], [7200, -12700, 3400], [-2400, 3100, 2800],
      [33800, -31050, 3600], [25000, -25800, 3000], [4900, 21300, 3000], [11200, 9600, 2600],
    ];
    const CLASS_SLOPE: Record<string, number> = {
      motorway: 0.04, trunk: 0.05, primary: 0.05, secondary: 0.06,
      tertiary: 0.07, residential: 0.08, living_street: 0.08, unclassified: 0.08, service: 0.08, busway: 0.06,
    };
    const PATHC = new Set(['footway', 'pedestrian', 'path', 'steps', 'cycleway', 'track']);
    const CUT_LIMIT = 8;
    const STR = 0.9;

    for (const [cx, cz, rad] of ANCH) {
      const pad = 700;
      const i0 = Math.max(0, Math.floor((cx - rad - pad - b.minX) / STEP));
      const i1 = Math.min(W - 1, Math.ceil((cx + rad + pad - b.minX) / STEP));
      const j0 = Math.max(0, Math.floor((cz - rad - pad - b.minZ) / STEP));
      const j1 = Math.min(H - 1, Math.ceil((cz + rad + pad - b.minZ) / STEP));
      const lw = i1 - i0 + 1, lh = j1 - j0 + 1;
      if (lw < 6 || lh < 6) continue;
      const lx0 = b.minX + i0 * STEP, lz0 = b.minZ + j0 * STEP;
      const gh = new Float32Array(lw * lh);
      const gw = new Float32Array(lw * lh);
      const put = (x: number, z: number, y: number, w: number) => {
        const gi = Math.round((x - lx0) / STEP), gj = Math.round((z - lz0) / STEP);
        if (gi < 0 || gj < 0 || gi >= lw || gj >= lh) return;
        const k = gj * lw + gi;
        gh[k] += y * w; gw[k] += w;
      };
      const sampOrig = (x: number, z: number) => {
        const fi = (x - b.minX) / STEP, fj = (z - b.minZ) / STEP;
        const i = Math.max(0, Math.min(W - 2, Math.floor(fi)));
        const j = Math.max(0, Math.min(H - 2, Math.floor(fj)));
        const tx = Math.max(0, Math.min(1, fi - i)), tz = Math.max(0, Math.min(1, fj - j));
        const row = j * W + i;
        return (readH(row) * (1 - tx) + readH(row + 1) * tx) * (1 - tz)
          + (readH(row + W) * (1 - tx) + readH(row + W + 1) * tx) * tz;
      };
      // 陡坡护栏：原始地面坡度 >25% 的点不是平地（山脚、堤坡、崖边），不进控制场，
      // 否则会把北岭山南麓的坡地住宅当成台地压掉 20 多米。
      const steepAt = (x: number, z: number) => {
        const e = 14;
        const gx2 = (sampOrig(x + e, z) - sampOrig(x - e, z)) / (2 * e);
        const gz2 = (sampOrig(x, z + e) - sampOrig(x, z - e)) / (2 * e);
        return Math.hypot(gx2, gz2) > 0.25;
      };
      // ---- 道路：10m 重采样 → 双向限坡 → 取平均 ----
      for (const r of world.roads) {
        if (r.b || r.u) continue;
        if (PATHC.has(r.c)) continue;
        const p = r.x;
        if (!p || p.length < 2) continue;
        let mnX = Infinity, mxX = -Infinity, mnZ = Infinity, mxZ = -Infinity;
        for (const q of p) {
          if (q[0] < mnX) mnX = q[0]; if (q[0] > mxX) mxX = q[0];
          if (q[1] < mnZ) mnZ = q[1]; if (q[1] > mxZ) mxZ = q[1];
        }
        if (mxX < lx0 || mnX > lx0 + (lw - 1) * STEP || mxZ < lz0 || mnZ > lz0 + (lh - 1) * STEP) continue;
        const px: number[] = [], pz: number[] = [], ds: number[] = [];
        let acc = 0;
        let lx = p[0][0], lz = p[0][1];
        px.push(lx); pz.push(lz); ds.push(0);
        for (let k = 0; k < p.length - 1; k++) {
          const ax = p[k][0], az = p[k][1], bx = p[k + 1][0], bz = p[k + 1][1];
          const seg = Math.hypot(bx - ax, bz - az);
          if (seg < 1e-6) continue;
          const nSub = Math.max(1, Math.round(seg / 10));
          for (let s = 1; s <= nSub; s++) {
            const t = s / nSub;
            const nx = ax + (bx - ax) * t, nz = az + (bz - az) * t;
            acc += Math.hypot(nx - lx, nz - lz);
            px.push(nx); pz.push(nz); ds.push(acc);
            lx = nx; lz = nz;
          }
        }
        const np = px.length;
        if (np < 3) continue;
        const hs = new Float64Array(np);
        for (let i = 0; i < np; i++) hs[i] = sampOrig(px[i], pz[i]);
        let range = 0;
        { let mn = Infinity, mx = -Infinity; for (const v of hs) { if (v < mn) mn = v; if (v > mx) mx = v; } range = mx - mn; }
        const maxS = CLASS_SLOPE[r.c] ?? 0.08;
        const fx = new Float64Array(np), bx = new Float64Array(np);
        fx[0] = hs[0];
        for (let i = 1; i < np; i++) {
          const lim = maxS * Math.max(1, ds[i] - ds[i - 1]);
          fx[i] = fx[i - 1] + Math.max(-lim, Math.min(lim, hs[i] - fx[i - 1]));
        }
        bx[np - 1] = hs[np - 1];
        for (let i = np - 2; i >= 0; i--) {
          const lim = maxS * Math.max(1, ds[i + 1] - ds[i]);
          bx[i] = bx[i + 1] + Math.max(-lim, Math.min(lim, hs[i] - bx[i + 1]));
        }
        // 短程小落差：直接拉直线，避免限坡迭代残留缓包
        const straight = acc > 100 && range < Math.min(10, Math.max(3.5, acc * 0.02));
        for (let i = 0; i < np; i++) {
          const y = straight ? hs[0] + (hs[np - 1] - hs[0]) * (ds[i] / Math.max(1, acc)) : (fx[i] + bx[i]) * 0.5;
          if (!straight && Math.abs(y - hs[i]) > CUT_LIMIT) continue;
          if (Math.abs(y - hs[i]) > 0.8 && steepAt(px[i], pz[i])) continue;
          put(px[i], pz[i], y, 1);
        }
      }
      // ---- 建筑：footprint 内 P20，权重 ×2 ----
      for (const bl of world.buildings) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const q of bl.p) {
          if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0];
          if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1];
        }
        if (x1 < lx0 || x0 > lx0 + (lw - 1) * STEP || z1 < lz0 || z0 > lz0 + (lh - 1) * STEP) continue;
        if (x1 - x0 < 1 || z1 - z0 < 1) continue;
        const st = Math.max(2, Math.min(6, (x1 - x0) / 8));
        const vals: number[] = [];
        for (let x = x0; x <= x1; x += st) for (let z = z0; z <= z1; z += st) vals.push(sampOrig(x, z));
        if (vals.length < 3) continue;
        vals.sort((p, q) => p - q);
        // 陡坡上的楼（footprint 内高差 / 短边 > 25%）不参与重建，它脚下本来就该是坡
        const span = Math.max(4, Math.min(x1 - x0, z1 - z0));
        if ((vals[vals.length - 1] - vals[0]) / span > 0.25) continue;
        put((x0 + x1) / 2, (z0 + z1) / 2, vals[Math.floor(vals.length * 0.2)], 2);
      }

      // ---- 多源 BFS（600m = 30 格） ----
      const nn = lw * lh;
      const near = new Int32Array(nn).fill(-1);
      const q = new Int32Array(nn);
      let qh = 0, qt = 0;
      for (let k = 0; k < nn; k++) if (gw[k] > 0) { near[k] = 0; q[qt++] = k; }
      if (!qt) continue;
      const NB = [-1, 1, -lw, lw, -lw - 1, -lw + 1, lw - 1, lw + 1];
      while (qh < qt) {
        const k = q[qh++];
        const d = near[k];
        if (d >= 30) continue;
        const ki = k % lw;
        for (let nb = 0; nb < 8; nb++) {
          const j2 = k + NB[nb];
          if (j2 < 0 || j2 >= nn) continue;
          if (nb >= 4 && (ki === 0 || ki === lw - 1)) continue;
          if (near[j2] < 0) { near[j2] = d + 1; q[qt++] = j2; }
        }
      }
      const val = new Float32Array(nn);
      const known = new Uint8Array(nn);
      for (let k = 0; k < nn; k++) if (gw[k] > 0) { val[k] = gh[k] / gw[k]; known[k] = 1; }
      for (let t = 0; t < qt; t++) {
        const k = q[t];
        if (known[k]) continue;
        const ki = k % lw;
        let sum = 0, c = 0;
        for (let nb = 0; nb < 8; nb++) {
          const j2 = k + NB[nb];
          if (j2 < 0 || j2 >= nn) continue;
          if (nb >= 4 && (ki === 0 || ki === lw - 1)) continue;
          if (known[j2] && near[j2] === near[k] - 1) { sum += val[j2]; c++; }
        }
        if (!c) continue;
        val[k] = sum / c; known[k] = 1;
      }
      // ---- 2 轮 R=2（80m）盒式 ----
      const t1 = new Float32Array(nn), t2 = new Float32Array(nn);
      {
        const R = 2, K = 2 * R + 1;
        for (let j = 0; j < lh; j++) {
          let a = 0;
          for (let i = -R; i <= R; i++) a += val[j * lw + Math.max(0, Math.min(lw - 1, i))];
          for (let i = 0; i < lw; i++) {
            t1[j * lw + i] = a / K;
            a -= val[j * lw + Math.max(0, Math.min(lw - 1, i - R))];
            a += val[j * lw + Math.max(0, Math.min(lw - 1, i + R + 1))];
          }
        }
        for (let i = 0; i < lw; i++) {
          let a = 0;
          for (let j = -R; j <= R; j++) a += t1[Math.max(0, Math.min(lh - 1, j)) * lw + i];
          for (let j = 0; j < lh; j++) {
            t2[j * lw + i] = a / K;
            a -= t1[Math.max(0, Math.min(lh - 1, j - R)) * lw + i];
            a += t1[Math.max(0, Math.min(lh - 1, j + R + 1)) * lw + i];
          }
        }
        for (let j = 0; j < lh; j++) {
          let a = 0;
          for (let i = -R; i <= R; i++) a += t2[j * lw + Math.max(0, Math.min(lw - 1, i))];
          for (let i = 0; i < lw; i++) {
            t1[j * lw + i] = a / K;
            a -= t2[j * lw + Math.max(0, Math.min(lw - 1, i - R))];
            a += t2[j * lw + Math.max(0, Math.min(lw - 1, i + R + 1))];
          }
        }
        for (let i = 0; i < lw; i++) {
          let a = 0;
          for (let j = -R; j <= R; j++) a += t1[Math.max(0, Math.min(lh - 1, j)) * lw + i];
          for (let j = 0; j < lh; j++) {
            t2[j * lw + i] = a / K;
            a -= t1[Math.max(0, Math.min(lh - 1, j - R)) * lw + i];
            a += t1[Math.max(0, Math.min(lh - 1, j + R + 1)) * lw + i];
          }
        }
      }
      // ---- 应用（只在 mask 内），写进本地 Int16 分块 ----
      const gb = new Int16Array(lw * lh).fill(-32768);
      let any = false;
      for (let j = 0; j < lh; j++) {
        for (let i = 0; i < lw; i++) {
          const k = j * lw + i;
          if (near[k] < 0) continue;
          const X = lx0 + i * STEP, Z = lz0 + j * STEP;
          const mv = maskAt(X, Z);
          if (mv <= 0.001) continue;
          const idx = (j0 + j) * W + (i0 + i);
          const kk = mv * STR;
          gb[k] = Math.round((readH(idx) * (1 - kk) + t2[k] * kk) * 10);
          any = true;
        }
      }
      if (any) this.gbox.push({ x0: lx0, z0: lz0, w: lw, h: lh, data: gb });
    }
    console.info(`[ground] 地面场 ${(performance.now() - tStart).toFixed(0)}ms / ${this.gbox.length} 块`);
  }

  /**
   * 用真实路基标高把地面场沿路网走廊再压一次。
   * 地面场建在 Geo 构造期，只认识 DEM；路面标高要到 RoadNetwork 才有（含路口并高、限坡平滑），
   * 两者能差 0.15m —— 地标台基、建筑裙边就会比路面高出一圈细台阶。
   * 这里按 token 采样点把所在 20m 格写成 min(原值, elev-0.05)，只下压不抬升，路侧自然顺坡。
   */
  carveRoads(
    tokens: {
      p: number[][];
      elev: number[];
      w?: number;
      c?: string;
      b: number;
      u: number;
      bb?: [number, number, number, number];
    }[]
  ) {
    const STEP = this.meta.step;
    const t0 = performance.now();
    let n = 0;
    /**
     * 隧道洞口 6m 内的 steps 是**地下通道的出入口楼梯**，不是地面道路：
     * 它们的 `elev` 是梯段标高（比地面低 3~8m），按 20m 格角压下去会在洞口旁
     * 压出一个 20m 见方、4~5m 深的方坑（端州四路地下通道实测 5.04 vs 周围 9.01，
     * 1m 瓦片逐点继承 groundAt 后就是一个大坑）。
     * 这类 token 交给 `Terrain.carveTunnelOpenings` 用窄半径挖槽，这里必须整条跳过。
     */
    const portalPts: number[][] = [];
    for (const t of tokens) {
      if (!t.u || t.p.length < 2) continue;
      portalPts.push(t.p[0], t.p[t.p.length - 1]);
    }
    // 必须只算一次：这段在 13 个地面分块 × 5.2 万 token 的内层循环里，
    // 就地判断会退化成 27 亿次 hypot，直接卡死启动。
    const portalStep = new Set<object>();
    if (portalPts.length) {
      for (const t of tokens) {
        if (t.c !== 'steps' || t.p.length < 2) continue;
        const q0 = t.p[0];
        const q1 = t.p[t.p.length - 1];
        for (const r of portalPts) {
          if (Math.hypot(q0[0] - r[0], q0[1] - r[1]) < 12 || Math.hypot(q1[0] - r[0], q1[1] - r[1]) < 12) {
            portalStep.add(t);
            break;
          }
        }
      }
    }
    /**
     * 下沉引道（隧道敞开段）：`u=0` 的普通道路，但纵断面被拉到自然地面以下。
     * 这类 token **不能压地面场** —— 它自己就是要被挖开的，压下去会让 1m 瓦片
     * 继承一个 20m 宽、几米深的浅坑（东进大道隧道北引道实测 elev -0.43 / DEM 6.78，
     * 引道被地形埋掉 7m，玩家看到的是草地而不是路面）。
     * 判据用**原始 DEM**，不能用 `groundAt` —— groundAt 已经被这里压过了。
     */
    const sunken = new Set<object>();
    for (const t of tokens) {
      if (t.u || t.b || t.p.length < 2 || !t.elev || t.elev.length < 2) continue;
      // 只认贴着隧道洞口的：全图低于 DEM 2m 的挖方路有 1400+ 条，全跳过会把
      // 山区路堑整片留在 20m 栅格上，反而多出一堆台阶。
      let near = false;
      for (const q of [t.p[0], t.p[t.p.length - 1]]) {
        for (const r of portalPts) {
          if (Math.hypot(q[0] - r[0], q[1] - r[1]) < 300) { near = true; break; }
        }
        if (near) break;
      }
      if (!near) continue;
      const k = t.p.length >> 1;
      if (t.elev[k] < this.heightAt(t.p[k][0], t.p[k][1]) - 2) sunken.add(t);
    }
    // 先补全 bbox：Tokens.bb 是可选的，缺了就会退化成"每个分块都扫全部 token"，
    // 13 个地面分块 × 130 万采样点直接卡死启动（实测 4 分钟以上）。
    const tb = tokens.map((t) => {
      if (t.bb) return t.bb;
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const q of t.p) {
        if (q[0] < x0) x0 = q[0];
        if (q[0] > x1) x1 = q[0];
        if (q[1] < z0) z0 = q[1];
        if (q[1] > z1) z1 = q[1];
      }
      t.bb = [x0, z0, x1, z1];
      return t.bb;
    });
    for (const g of this.gbox) {
      const maxX = g.x0 + (g.w - 1) * STEP;
      const maxZ = g.z0 + (g.h - 1) * STEP;
      for (let ti = 0; ti < tokens.length; ti++) {
        const t = tokens[ti];
        if (t.b || t.u || t.p.length < 2) continue;
        if (portalStep.has(t)) continue; // 洞口楼梯：elev 是梯段标高，不是地面
        if (sunken.has(t)) continue; // 下沉引道：本身要被挖开，不能压地面场
        const bb = tb[ti];
        if (bb[2] < g.x0 || bb[0] > maxX || bb[3] < g.z0 || bb[1] > maxZ) continue;
        const half = (t.w ?? 6) / 2;
        // 一个格角离中线超过「半宽 + 路肩 2m + 半格」就不可能还压在这条路下面，
        // 不能再把它的标高写过去。旧写法把整格四角无条件压到 target：窄路（尤其
        // 下沉引道 11m 宽、路床 -1.2）会把 20m 格角一路压到 15~20m 外，
        // 隔壁地面道路脚下的地面场被拉到 -1.2，烤进 1m 瓦片就是一个大坑。
        const reach = half + 2 + STEP * 0.5;
        // 横向采样：路中 + 两侧路肩。只压中线会在 20m 网格上漏格，
        // 路口处留下棋盘状 +0.1m 的小鼓包（路侧那道细台阶）。
        const offs = [0, half + 2, -(half + 2)];
        for (let i = 0; i < t.p.length; i++) {
          const p0 = t.p[Math.max(0, i - 1)];
          const p1 = t.p[Math.min(t.p.length - 1, i + 1)];
          let tx = p1[0] - p0[0];
          let tz = p1[1] - p0[1];
          const tl = Math.hypot(tx, tz) || 1;
          tx /= tl;
          tz /= tl;
          const target = Math.round((t.elev[i] - 0.06) * 10);
          for (const off of offs) {
            const x = t.p[i][0] - tz * off;
            const z = t.p[i][1] + tx * off;
            const fx = (x - g.x0) / STEP;
            const fz = (z - g.z0) / STEP;
            if (fx < 0 || fz < 0 || fx > g.w - 1 || fz > g.h - 1) continue;
            // 四个角点全压：避免对角走向的道路隔一格漏一格
            const i0 = Math.floor(fx);
            const j0 = Math.floor(fz);
            for (let dj = 0; dj < 2; dj++) {
              for (let di = 0; di < 2; di++) {
                const gi = i0 + di;
                const gj = j0 + dj;
                if (gi < 0 || gj < 0 || gi > g.w - 1 || gj > g.h - 1) continue;
                const cx = g.x0 + gi * STEP;
                const cz = g.z0 + gj * STEP;
                if (Math.hypot(cx - t.p[i][0], cz - t.p[i][1]) > reach) continue;
                const k = gj * g.w + gi;
                if (g.data[k] === -32768 || target < g.data[k]) {
                  g.data[k] = target;
                  n++;
                }
              }
            }
          }
        }
      }
    }
    console.info(`[ground] 路面走廊下压 ${n} 格 / ${(performance.now() - t0).toFixed(0)}ms`);
  }

  /** 重建后的地面高程。约束外逐位等于 DEM；未生成时回退 heightAt。 */
  groundAt(x: number, z: number): number {
    const m = this.meta;
    const STEP = m.step;
    for (const g of this.gbox) {
      const fx = (x - g.x0) / STEP, fz = (z - g.z0) / STEP;
      if (fx < 0 || fz < 0 || fx > g.w - 1 || fz > g.h - 1) continue;
      const i = Math.min(g.w - 2, Math.floor(fx));
      const j = Math.min(g.h - 2, Math.floor(fz));
      const tx = fx - i, tz = fz - j;
      const k = j * g.w + i;
      const a = g.data[k], bb = g.data[k + 1], c = g.data[k + g.w], d = g.data[k + g.w + 1];
      if (a === -32768 || bb === -32768 || c === -32768 || d === -32768) return this.heightAt(x, z);
      return ((a * (1 - tx) + bb * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz) * 0.1;
    }
    return this.heightAt(x, z);
  }

  get bounds() {
    const m = this.meta;
    return {
      minX: (m.west - m.origin.lon) * m.metersPerLon,
      maxX: (m.east - m.origin.lon) * m.metersPerLon,
      minZ: -(m.north - m.origin.lat) * m.metersPerLat,
      maxZ: -(m.south - m.origin.lat) * m.metersPerLat,
    };
  }

  heightAt(x: number, z: number): number {
    const m = this.meta;
    const h = this.heights;
    const xWest = (m.west - m.origin.lon) * m.metersPerLon;
    const zNorth = -(m.north - m.origin.lat) * m.metersPerLat;
    const fi = (x - xWest) / m.step;
    const fj = (z - zNorth) / m.step;
    // 世界路网比 DEM 覆盖略大。超出瓦片时不能直接返回全图 min/max：
    // 那会让东/北边缘外几公里的所有道路瞬间变成 966m 高山（广昆、广佛肇、大旺大桥的假高架就是这么来的）。
    // 改为夹到最外一圈像元做双线性，高程沿边缘连续延伸，桥面纵断面也不会再出现几百 % 的假坡。
    const i = Math.min(m.width - 2, Math.max(0, Math.floor(fi)));
    const j = Math.min(m.height - 2, Math.max(0, Math.floor(fj)));
    const tx = Math.max(0, Math.min(1, fi - i));
    const tz = Math.max(0, Math.min(1, fj - j));
    const row = j * m.width + i;
    if (this.h16) {
      const q = this.h16;
      const s = this.hScale;
      const a = q[row];
      const b = q[row + 1];
      const c = q[row + m.width];
      const d = q[row + m.width + 1];
      return ((a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz) * s;
    }
    const a = h[row];
    const b = h[row + 1];
    const c = h[row + m.width];
    const d = h[row + m.width + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }

  /**
   * 点是否落在建筑 footprint 内（pad>0 时把外墙外扩 pad 米也算）。
   * 只给隧道洞口/地形开挖这类一次性判断用，不参与逐帧物理。
   */
  isInsideBuilding(x: number, z: number, pad = 0): boolean {
    if (!this.world?.buildings?.length) return false;
    if (!this.bldIndex) {
      const list: { p: number[][]; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
      for (const b of this.world.buildings) {
        const p = b.p;
        if (!p || p.length < 3) continue;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const q of p) {
          if (q[0] < minX) minX = q[0];
          if (q[0] > maxX) maxX = q[0];
          if (q[1] < minZ) minZ = q[1];
          if (q[1] > maxZ) maxZ = q[1];
        }
        list.push({ p, minX, maxX, minZ, maxZ });
      }
      this.bldIndex = list;
    }
    for (const b of this.bldIndex) {
      if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue;
      if (pointInPoly(x, z, b.p)) return true;
      if (pad <= 0) continue;
      // pad 用“到多边形边”的距离，避免只测包围盒把建筑外的洞口误判成建筑内。
      for (let i = 0, j = b.p.length - 1; i < b.p.length; j = i++) {
        const ax = b.p[j][0], az = b.p[j][1];
        const bx = b.p[i][0], bz = b.p[i][1];
        const dx = bx - ax, dz = bz - az;
        const len2 = dx * dx + dz * dz || 1;
        let u = ((x - ax) * dx + (z - az) * dz) / len2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const px = ax + dx * u, pz = az + dz * u;
        if (Math.hypot(x - px, z - pz) <= pad) return true;
      }
    }
    return false;
  }

  normalAt(x: number, z: number): [number, number, number] {    const e = 2.5;
    const hl = this.heightAt(x - e, z);
    const hr = this.heightAt(x + e, z);
    const hd = this.heightAt(x, z - e);
    const hu = this.heightAt(x, z + e);
    const nx = hl - hr;
    const nz = hd - hu;
    const ny = 2 * e;
    const len = Math.hypot(nx, ny, nz);
    return [nx / len, ny / len, nz / len];
  }

  slopeAt(x: number, z: number) {
    const [nx, ny, nz] = this.normalAt(x, z);
    return { slope: Math.acos(Math.max(-1, Math.min(1, ny))), nx, nz };
  }

  /** 水体命中查询的唯一实现：isWater / waterLevelAt 都走这里，避免两套多边形判定漂移。 */
  private waterPolyAt(x: number, z: number) {
    const key = `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`;
    const arr = this.waterGrid.get(key);
    if (!arr) return null;
    for (const idx of arr) {
      const w = this.waterPolys[idx];
      if (x < w.minX || x > w.maxX || z < w.minZ || z > w.maxZ) continue;
      if (!pointInPoly(x, z, w.poly)) continue;
      let inHole = false;
      for (const hole of w.holes) {
        if (pointInPoly(x, z, hole)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) return w;
    }
    return null;
  }

  isWater(x: number, z: number) {
    return this.waterPolyAt(x, z) !== null;
  }

  waterLevelAt(x: number, z: number) {
    return this.waterPolyAt(x, z)?.level ?? 4;
  }
}
