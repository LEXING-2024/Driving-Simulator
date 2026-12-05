/**
 * road3 · 3D 装配
 *
 * 把 `buildScene3` 输出的平面多边形（世界米制 x/z）抬成网格：
 *   road/face → 沥青     walk → 人行道     island → 草岛     median → 中央绿化带
 *   paint/paintY → 白/黄标线（贴地薄片）
 *
 * 高程不在这里算：调用方给 `yOf(x,z)`。v1 的 token `elev` 是唯一权威，
 * 这里只负责加"层间抬升"（人行道 0.14 / 草岛 0.06 / 标线 0.03）。
 */
import * as THREE from 'three';
import type { Scene3 } from './scene3';

export type YOf = (x: number, z: number) => number;

export interface Mats3 {
  road: THREE.Material;
  face: THREE.Material;
  walk: THREE.Material;
  island: THREE.Material;
  median: THREE.Material;
  paint: THREE.Material;
  paintY: THREE.Material;
}

/** 与 lab3 的色号一一对应，3D 里只换成标准材质吃光照。 */
export const COLORS3 = {
  road: 0x33363c,
  face: 0x2d3036,
  walk: 0xcfccc2,
  island: 0x5b6152,
  median: 0x3d5c34,
  paint: 0xecebe2,
  paintY: 0xe8c44a,
} as const;

export function makeMats3(): Mats3 {
  /**
   * 铺装层必须带多边形偏移。
   *
   * 地形在路基处只比路面低 0.02m（`Terrain.nodeHeight` 的 `own - 0.02`），
   * 而相机 near=0.5 / far=12000 在 1km 外的深度精度只有百米级 ——
   * 从高空俯视时 z-fighting 一律地形赢，路面整片消失、只剩标线浮着
   * （大冲互通 900m 俯视实测）。负偏移把铺装往相机方向推几个单位，
   * 不改变几何高度，也不影响 `sample()` 的贴地。
   */
  const solid = (c: number, rough: number) =>
    new THREE.MeshStandardMaterial({
      color: c,
      roughness: rough,
      metalness: 0,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
  return {
    road: solid(COLORS3.road, 0.96),
    face: solid(COLORS3.face, 0.96),
    walk: solid(COLORS3.walk, 0.92),
    island: solid(COLORS3.island, 0.98),
    median: solid(COLORS3.median, 0.98),
    paint: new THREE.MeshBasicMaterial({ color: COLORS3.paint }),
    paintY: new THREE.MeshBasicMaterial({ color: COLORS3.paintY }),
  };
}

const TMP_A = new THREE.Vector2();
const TMP_B = new THREE.Vector2();

/**
 * 带体多边形是"左岸正向 + 右岸反向"的闭合环（`ribbon3` 就是这么写的），
 * 对折成四边形条带 O(n) 就够；只有不是条带时才退回通用三角化。
 * 1200m 的一条带子有 1000+ 顶点，走 `triangulateShape` 是 2s/chunk 的元凶。
 */
function stripIndices(poly: number[][], minPerp = 0.35, minOk = 0.8): number[] | null {
  const n = poly.length;
  if (n < 6 || n % 2) return null;
  const h = n / 2;
  // 抽 12 组验证：左 k 与右 k 的连线应当近似垂直于走向
  const step = Math.max(1, Math.floor(h / 12));
  let ok = 0;
  let tot = 0;
  for (let k = 0; k + 1 < h; k += step) {
    const L0 = poly[k];
    const L1 = poly[k + 1];
    const R0 = poly[n - 1 - k];
    const dx = L1[0] - L0[0];
    const dz = L1[1] - L0[1];
    const sx = L0[0] - R0[0];
    const sz = L0[1] - R0[1];
    const dl = Math.hypot(dx, dz);
    const ds = Math.hypot(sx, sz);
    if (dl < 1e-6 || ds < 1e-6) continue;
    tot++;
    if (Math.abs((dx * sx + dz * sz) / (dl * ds)) < minPerp) ok++;
  }
  if (tot < 3 || ok / tot < minOk) return null;
  const out: number[] = [];
  for (let k = 0; k + 1 < h; k++) {
    const a = k; // L[k]
    const b = k + 1; // L[k+1]
    const c = n - 2 - k; // R[k+1]
    const d = n - 1 - k; // R[k]
    out.push(a, c, b, a, d, c);
  }
  return out;
}

/**
 * 一批多边形 → 一个 Mesh。
 * 三角化用 `ShapeUtils`（项目里没有 earcut 依赖），法线一律朝上：
 * 多边形角序是 (x,z) 平面的 CCW，映射到 three 的 x/y 之后绕向反了，所以
 * 每个面按 a,c,b 写，等价于把法线翻回 +Y。
 */
function polyMesh(polys: number[][][], yOf: YOf, lift: number, mat: THREE.Material, flat = false, lockStep = 0): THREE.Mesh | null {
  const pos: number[] = [];
  const nrm: number[] = [];
  let tris = 0;
  for (const poly of polys) {
    const n = poly.length;
    if (n < 3) continue;
    // 一个多边形的顶点高程只算一次：条带是 6 点/四边形，直接调会把同一顶点问 3 遍。
    const ys = new Float32Array(n);
    /**
     * 只有"板块"（路口面 / 导流岛 / 环道）需要整块一个标高 —— 它们本来就是平面铺装，
     * 逐顶点取高程会在"桥面 ↔ 桥下地面"之间把整块拉成白斜面。
     *
     * 沿路 ribbon **绝不能按整块高差压平**：150m 的带子在 3% 纵坡上高差 4.5m，
     * 旧的 `hi - lo > 0.6 → 整块取中点` 会把每个 chunk 压成一级台阶。
     */
    const slab = flat || (poly as unknown as { kind?: string }).kind === 'slab';
    /**
     * 带体判据要在算高程之前拿到：只有确认是"左岸 + 右岸"的条带，才按断面中点
     * 取一次高程；转角人行道（chamferWalk）这类多边形顶点数也是偶数，但配对
     * 关系不是断面，按中点取会算错。
     */
    const strip0 = slab ? null : stripIndices(poly);
    if (slab) {
      let cx = 0, cz = 0;
      for (const p of poly) { cx += p[0]; cz += p[1]; }
      ys.fill(yOf(cx / n, cz / n) + lift);
    } else {
      for (let i = 0; i < n; i++) ys[i] = yOf(poly[i][0], poly[i][1]) + lift;
      /**
       * 断面横向必须是**平的**：高程按断面中点取一次，左右缘石共用。
       *
       * 带体是"左岸正向 + 右岸反向"，逐顶点取高程会让靠外那半幅采到**邻路**：
       * 路口两侧两条路标高差 0.8m 时（东进大道 6.31 / 侧路 5.44），整条带子被
       * 拉成横向斜板，插值后低于地形 —— 玩家看到"沥青消失、白色标线浮在草地上"
       * （5389/-10273 实测三角形 6.25 / 5.66 / 6.25，插值 5.89 < 地形 5.97）。
       * 按中点取高程同时也把"跨层"问题一起解决了：中点永远落在本路中心线上。
       */
      if (strip0) {
        const h = n / 2;
        for (let k = 0; k < h; k++) {
          const a = poly[k];
          const b = poly[n - 1 - k];
          const yc = yOf((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) + lift;
          ys[k] = yc;
          ys[n - 1 - k] = yc;
        }
      }
      /**
       * 跨层保护：看**相邻顶点**的高差突变，不看整块 hi-lo。
       *
       * 纵坡是渐变的（2m 采样、3% 坡 → 相邻高差 0.06m），整块高差再大也不能压平；
       * 真正的跨层是"这块的顶点一半落在桥面、一半落在桥下地面"，相邻高差会突然
       * 跳几米 —— 这时逐顶点会把三角形拉成白色尖刺（肇庆大道桥头实测）。
       * 命中时按中位数锁定整块，落在多数顶点所在的那一层。
       */
      if (lockStep > 0) {
        let jump = 0;
        for (let i = 1; i < n; i++) {
          const d = Math.abs(ys[i] - ys[i - 1]);
          if (d > jump) jump = d;
        }
        if (jump > lockStep) {
          const sorted = Array.from(ys).sort((a, b) => a - b);
          ys.fill(sorted[sorted.length >> 1]);
        }
      }
    }
    const put = (idx: number) => {
      const p = poly[idx];
      pos.push(p[0], ys[idx], p[1]);
      nrm.push(0, 1, 0);
    };
    // 快路：标线绝大多数是三角/四边形，走 ShapeUtils 是纯浪费（实测占 70% 时间）。
    if (n === 3) {
      for (const idx of [0, 2, 1]) put(idx);
      tris++;
      continue;
    }
    if (n === 4) {
      for (const idx of [0, 2, 1, 0, 3, 2]) put(idx);
      tris += 2;
      continue;
    }
    /**
     * 带体优先走四边形条带。第一遍用严格判据，失败再放宽一次：
     * 弯道 / 斜交路口口的断面本身是斜的，严格判据（垂直度 <0.35、命中率 ≥0.8）
     * 会把一条**正常带子**判成非带体，退到 `triangulateShape`；一旦它抛错，
     * 扇心兜底会从首顶点拉出一串几十米长的薄三角，插值高度横切弯道，
     * 路面就掉到地形以下 —— 玩家看到"沥青消失、标线浮在草地上"
     * （东进大道 5389/-10273 实测：三角形顶点 6.25/5.44/6.25，插值 5.76 < 地形 5.97）。
     * 条带四边形对轻微斜交永远有效，放宽比换算法安全。
     */
    let strip = strip0;
    if (!strip) strip = stripIndices(poly, 0.12, 0.45);
    if (strip) {
      for (const idx of strip) put(idx);
      tris += strip.length / 3;
      continue;
    }
    const contour: THREE.Vector2[] = [];
    for (const p of poly) contour.push(new THREE.Vector2(p[0], p[1]));
    let faces: number[][];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, []);
    } catch {
      /**
       * 三角化失败时**不能整块跳过** —— 那块多边形会直接消失，露出下面的地形。
       * 路口面 / 导流区 / 分岔楔子这些凹多边形最容易触发，玩家看到的就是路面中间
       * 一块草地（东进大道→肇庆大道交接点 4330/-9481、大冲分岔口都踩过）。
       * 兜底：以首顶点为扇心连一圈，绕向按 a,c,b（与上面快路一致，法线朝上）。
       * 凹多边形可能有轻微越界，但比留一个洞好。
       */
      for (let k = 1; k + 1 < n; k++) {
        put(0);
        put(k + 1);
        put(k);
        tris++;
      }
      continue;
    }
    for (const f of faces) {
      for (let k = 0; k < 3; k++) {
        const idx = f[k === 1 ? 2 : k === 2 ? 1 : 0];
        if (poly[idx]) put(idx);
      }
      tris++;
    }
  }
  if (!tris) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mat);
  m.castShadow = false;
  m.receiveShadow = true;
  m.matrixAutoUpdate = false;
  return m;
}

/** Scene3 → Group。层间抬升按"看到的顺序"排：沥青 < 草岛 < 标线 < 人行道。 */
export function buildSceneMeshes(sc: Scene3, yOf: YOf, mats: Mats3, yOfHi: YOf = yOf): THREE.Group {
  const g = new THREE.Group();
  const push = (m: THREE.Mesh | null) => {
    if (m) g.add(m);
  };
  // 沥青也用 yOfHi：桥上的路口面若只有 face/walk/paint 抬升、沥青留在地面，
  // 两者相差 5~10m，同一块铺装的三角会被拉成一片白碎片（肇庆大道桥上实测）。
  // yOfHi 自带"近旁 6m 有桥且高出地面 >1.2m"的门槛，桥下地面路不会被吸上去。
  // road 不锁层：桥的 ribbon 已被 skipBrTu 跳过，剩下的地面路/隧道洞身都是真实纵坡
  // （隧道洞口从地面 8.6m 下到洞底 2.5m，相邻高差本来就大，锁层会把洞身压回地面）。
  push(polyMesh(sc.road, yOfHi, 0.0, mats.road, false, 2));
  push(polyMesh(sc.face, yOfHi, 0.004, mats.face, true));
  push(polyMesh(sc.median, yOfHi, 0.05, mats.median, false, 2));
  push(polyMesh(sc.island, yOfHi, 0.06, mats.island, true));
  // 标线做了一层 0.03 的抬升 + polygonOffset，斜看不会和沥青打架。
  for (const mm of [mats.paint, mats.paintY]) {
    mm.polygonOffset = true;
    mm.polygonOffsetFactor = -2;
    mm.polygonOffsetUnits = -2;
  }
  // 标线 / 人行道逐顶点（按质心取高程会在纵坡上一段段掉下去），
  // 但跨层阈值收到 1.5m：一块标线里只要有一个相邻高差跳 1.5m 以上，
  // 就是跨了桥面/地面两层，必须锁定整块，否则拉成白尖刺。
  push(polyMesh(sc.paint, yOfHi, 0.03, mats.paint, false, 1.5));
  push(polyMesh(sc.paintY, yOfHi, 0.03, mats.paintY, false, 1.5));
  push(polyMesh(sc.walk, yOfHi, 0.14, mats.walk, false, 1.5));
  g.matrixAutoUpdate = false;
  return g;
}

/** 多边形质心（调试/剔除用）。 */
export function polyCentroid(p: number[][]): [number, number] {
  let x = 0;
  let z = 0;
  for (const q of p) {
    x += q[0];
    z += q[1];
  }
  return [x / p.length, z / p.length];
}

/** 点是否落在多边形内（2D），装配层剪裁用。 */
export function inPoly(p: number[][], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const xi = p[i][0];
    const zi = p[i][1];
    const xj = p[j][0];
    const zj = p[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

export { TMP_A, TMP_B };


