/**
 * road3 · 双幅贴合（消除对向/并行车道的**铺面重叠**）
 *
 * 现象：OSM 里一条双幅路常被画成两条 way，各自 `w` 是全宽（例如 2 车道 7.1m），
 * 但两条中心线只隔 5~6m。于是两条带子各自 7.1m 宽，中间叠住 1.5~2m —— 屏幕上
 * 是一条更深的双描边 + 中线错位，用户报的「对向车道重叠」就是它。
 *
 * 做法：只改**宽度**，不动中心线（动中心线会让整条路错位、路口对不上）。
 * 对每一对「同层、非桥隧、不共用节点、平行贴合」的段，取其中心线最近距离 d，
 * 把两段按同一比例缩到 `2d - 0.2`（正好相切，留 0.2m 缝给描边），
 * 单段最多缩 45%。宽度一改，`secOf` 的车道宽跟着变，路口 mouth 也用新宽度，
 * 水密关系不变。
 *
 * 必须在 `buildSites` / `computeTrims3` 之前调用。
 */
import type { Topo } from './topo';

const CELL = 48;
const STEP = 10;
/** 最多缩到原宽的 55% */
const MIN_K = 0.72;
/** 缝隙：相切后再留 0.2m，避免描边叠出一条深线 */
const GAP = 0.2;

interface Cand {
  i: number;
  cells: string[];
}

function ptSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + dx * t;
  const qz = az + dz * t;
  return Math.hypot(px - qx, pz - qz);
}

/** 采样点的整体朝向（首段 / 末段平均），用于判平行 */
function dirOf(pts: number[][]): [number, number] | null {
  if (pts.length < 2) return null;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 1e-6) return null;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
}

/** 采样点（每 STEP 米一个，含首末） */
function sample(pts: number[][], step = STEP): number[][] {
  const out: number[][] = [];
  let next = 0;
  let acc = 0;
  out.push(pts[0]);
  next = step;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d < 1e-9) continue;
    while (next <= acc + d) {
      const u = (next - acc) / d;
      out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      next += step;
    }
    acc += d;
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > 1e-6) out.push(last);
  return out;
}

export interface FitStat {
  pairs: number;
  segs: number;
  /** 全图被缩掉的总宽度（米） */
  saved: number;
  /** 收缩超过 25% / 15% 的段数 */
  deep: number;
  mid: number;
}

export function narrowTwins(topo: Topo, verbose = false): FitStat {
  if ((globalThis as unknown as { ROAD3_NOTWINS?: boolean }).ROAD3_NOTWINS) return { pairs: 0, segs: 0, saved: 0, deep: 0, mid: 0 };
  const segs = topo.segs;
  const grid = new Map<string, number[]>();
  const cand: Cand[] = [];
  const samples: number[][][] = [];

  for (const s of segs) {
    if (s.ring || s.tu || s.len < 10) {
      samples[s.id] = [];
      continue;
    }
    const sp = sample(s.pts);
    samples[s.id] = sp;
    const cells = new Set<string>();
    for (const p of sp) {
      cells.add(Math.floor(p[0] / CELL) + ',' + Math.floor(p[1] / CELL));
    }
    const arr = [...cells];
    cand[s.id] = { i: s.id, cells: arr };
    for (const c of arr) {
      const list = grid.get(c);
      if (list) list.push(s.id);
      else grid.set(c, [s.id]);
    }
  }

  const k = new Float64Array(segs.length).fill(1);
  const seen = new Set<string>();
  const pairs: { a: number; b: number; d: number; len: number }[] = [];
  /**
   * 贴合侧的标记（位掩码：1 = 左 / +v，2 = 右 / −v）：
   *   - `bd` 由 id 小的那段负责画这条贴合边界线（不能两边都画，否则又是双线）
   *   - `sk` 另一段把自己那侧的边线**跳过**
   *   - `y`  两条幅方向相反（对向分离）时边界画成黄色，同向则白实线
   * 只在内存对象上挂字段，不改 road2 的类型。
   */
  const bd = new Map<number, number>();
  const sk = new Map<number, number>();
  const yl = new Map<number, number>();
  const bit = (side: number): number => (side > 0 ? 1 : 2);

  for (const A of cand) {
    if (!A) continue;
    const sa = segs[A.i];
    const list = new Set<number>();
    for (const c of A.cells) for (const j of grid.get(c) ?? []) if (j !== A.i) list.add(j);

    for (const j of list) {
      const key = A.i < j ? A.i + ':' + j : j + ':' + A.i;
      if (seen.has(key)) continue;
      seen.add(key);
      const sb = segs[j];
      if (sb.ring || sb.tu || sb.len < 10) continue;
      if (Math.abs(sa.layer - sb.layer) > 0.5) continue;
      if (sa.way === sb.way) continue;
      // 共用节点 = 在路口相接，由路口面负责，不算重叠
      if (sa.from === sb.from || sa.from === sb.to || sa.to === sb.from || sa.to === sb.to) continue;
      // 一桥一地：不同平面
      if (sa.br !== sb.br) continue;
      /*
       * 只处理「同一条街被画了两遍」：同路名，或同名/同等级同车道数。
       * 不加这条，主干道旁边贴着的辅路/匝道会把主干道一起缩窄 —— 用户看到的就是
       * 同一条路一段宽一段窄（截图里左侧那条）。
       */
      const sameName = !!sa.name && sa.name === sb.name;
      const sameSpec = sa.cls === sb.cls && sa.lanes === sb.lanes && Math.abs(sa.w - sb.w) < 1.2;
      if (!sameName && !sameSpec) continue;
      // 必须近似平行（两条路几度交叉时不算"贴在一起"）
      {
        const da = dirOf(samples[A.i]);
        const db = dirOf(samples[j]);
        if (da && db && Math.abs(da[0] * db[1] - da[1] * db[0]) > 0.18) continue;
      }

      const need = (sa.w + sb.w) / 2 - 0.4;
      const spa = samples[A.i];
      const spb = samples[j];
      if (!spa.length || !spb.length) continue;

      let dmin = Infinity;
      let cover = 0;
      let bestP: number[] = spa[0];
      let bestQ: number[] = spb[0];
      for (const p of spa) {
        let best = Infinity;
        let bq = spb[0];
        for (let m = 1; m < spb.length; m++) {
          const q = ptSeg(p[0], p[1], spb[m - 1][0], spb[m - 1][1], spb[m][0], spb[m][1]);
          if (q < best) {
            best = q;
            // 记录最近点，用来判「贴的是哪一侧」
            const dx = spb[m][0] - spb[m - 1][0];
            const dz = spb[m][1] - spb[m - 1][1];
            const l2 = dx * dx + dz * dz || 1;
            let t = ((p[0] - spb[m - 1][0]) * dx + (p[1] - spb[m - 1][1]) * dz) / l2;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            bq = [spb[m - 1][0] + dx * t, spb[m - 1][1] + dz * t];
          }
          if (best < 0.3) break;
        }
        if (best < dmin) {
          dmin = best;
          bestP = p;
          bestQ = bq;
        }
        if (best < need) cover += STEP;
      }
      const shorter = Math.min(sa.len, sb.len);
      if (cover < 12 || cover < 0.3 * shorter) continue;
      if (dmin < 1.2) continue; // 完全重线：留给去重，不在这里缩

      const target = 2 * dmin - GAP;
      let f = target / (sa.w + sb.w);
      f = f < MIN_K ? MIN_K : f > 1 ? 1 : f;
      if (f < 0.995) {
        pairs.push({ a: A.i, b: j, d: dmin, len: cover });
        if (f < k[A.i]) k[A.i] = f;
        if (f < k[j]) k[j] = f;

        // 哪一侧贴住对面：left(d) = (dz, −dx)，点在左侧时点积为正
        const da = dirOf(spa);
        const db = dirOf(spb);
        if (da && db) {
          const va = [bestQ[0] - bestP[0], bestQ[1] - bestP[1]];
          const vb = [bestP[0] - bestQ[0], bestP[1] - bestQ[1]];
          const sideA = va[0] * da[1] - va[1] * da[0] >= 0 ? 1 : -1;
          const sideB = vb[0] * db[1] - vb[1] * db[0] >= 0 ? 1 : -1;
          const opp = da[0] * db[0] + da[1] * db[1] < 0;
          const lo = A.i < j ? A.i : j;
          const hi = A.i < j ? j : A.i;
          const sideLo = lo === A.i ? sideA : sideB;
          const sideHi = lo === A.i ? sideB : sideA;
          bd.set(lo, (bd.get(lo) ?? 0) | bit(sideLo));
          sk.set(hi, (sk.get(hi) ?? 0) | bit(sideHi));
          if (opp) yl.set(lo, (yl.get(lo) ?? 0) | bit(sideLo));
        }
      }
    }
  }

  let n = 0;
  let saved = 0;
  let deep = 0;
  let mid = 0;
  for (const s of segs) {
    const f = k[s.id];
    if (f >= 0.995) continue;
    const old = s.w;
    s.w = Math.max(2.2, old * f);
    saved += old - s.w;
    n++;
    if (f < 0.75) deep++;
    else if (f < 0.85) mid++;
  }
  if (n) {
    for (const leg of topo.legs) {
      const f = k[leg.seg];
      if (f < 0.995) leg.w = segs[leg.seg].w;
    }
  }
  // 把贴合侧标记挂到 seg 上，paint3 读它决定"哪一侧的边线不画 / 画成黄色"
  for (const [id, m] of bd) {
    const s = segs[id] as unknown as { r3bd?: number };
    s.r3bd = (s.r3bd ?? 0) | m;
  }
  for (const [id, m] of sk) (segs[id] as unknown as { r3skip?: number }).r3skip = m;
  for (const [id, m] of yl) (segs[id] as unknown as { r3y?: number }).r3y = m;
  if (verbose) {
    pairs.sort((p, q) => q.len - p.len);
    for (const p of pairs.slice(0, 12)) {
      const sa = segs[p.a];
      const sb = segs[p.b];
      console.log(
        `  #${p.a} ${sa.cls}${sa.name ? '/' + sa.name : ''} ${sa.w.toFixed(1)}m × #${p.b} ${sb.cls}${sb.name ? '/' + sb.name : ''} ${sb.w.toFixed(1)}m  d=${p.d.toFixed(1)} 长${Math.round(p.len)}m`,
      );
    }
  }
  return { pairs: pairs.length, segs: n, saved, deep, mid };
}


