/**
 * 纵断面设计（vertical alignment）。
 *
 * 现实道路不是"贴着 DEM 起伏的一条带子"：它有设计纵坡、竖曲线、路口共同标高、
 * 桥梁通航净空、隧道覆土与引道坡度。这里把这几件事拆成纯函数，既给 RoadNetwork
 * 用，也能在 Node 里拿真实 world.json 做全量校验（不依赖 three）。
 *
 * 规范依据：
 *   CJJ 37-2012《城市道路工程设计规范》6.3 纵断面设计：最大纵坡一般值
 *     100→3% / 80→4% / 60→5% / 50→5.5% / 40→6% / 30→7% / 20→8%
 *     竖曲线最小长度 210/170/120/100/90/60/50 m
 *   CJJ 37-2012 6.3.2 最小纵坡 0.3%
 *   桥梁：桥上纵坡 ≤4%，桥头引道 ≤5%（JTG 2112-2021 6.0.x）
 *   隧道：纵坡 ≤3%（城市道路隧道），隧道内非机动车道 ≤2.5%
 *   公路：JTG D20-2017 竖曲线半径（凸 10000/4500/…，凹 4500/3000/…）
 */

export interface ProfileSpec {
  /** 最大纵坡（小数） */
  maxGrade: number;
  /** 竖曲线最小长度（m） */
  minCurve: number;
  /** 凸形竖曲线半径（m） */
  crestR: number;
  /** 凹形竖曲线半径（m） */
  sagR: number;
  /**
   * 几何无解时允许的"物理极限坡度"（不是设计坡度）。
   * 现实中的山区支路/厂区道路确实有 12%~15%，但高速不可能有 58%。
   */
  hardMax?: number;
  /**
   * 几何无解（两端高差超过限坡可爬距离）时，是否强制压到限坡。
   * 机动车道必须压：宁可两端做挡土墙，也不能出现 58% 的高速公路。
   * 山道/台阶本来就是陡的，保留真实地形。
   */
  clampInfeasible?: boolean;
}

const DEFAULT_SPEC: ProfileSpec = { maxGrade: 0.08, minCurve: 60, crestR: 400, sagR: 400, hardMax: 0.12, clampInfeasible: true };

/** OSM highway → 设计速度对应的纵坡与竖曲线指标。 */
export function roadSpec(c: string): ProfileSpec {
  const link = c.endsWith('_link');
  const base = link ? c.slice(0, -5) : c;
  let spec: ProfileSpec;
  switch (base) {
    case 'motorway': spec = { maxGrade: 0.03, minCurve: 210, crestR: 10000, sagR: 4500, hardMax: 0.035 }; break;
    case 'trunk': spec = { maxGrade: 0.04, minCurve: 170, crestR: 4500, sagR: 2700, hardMax: 0.05 }; break;
    case 'primary': spec = { maxGrade: 0.05, minCurve: 150, crestR: 1800, sagR: 1500, hardMax: 0.06 }; break;
    case 'secondary': spec = { maxGrade: 0.055, minCurve: 130, crestR: 1350, sagR: 1050, hardMax: 0.07 }; break;
    case 'tertiary': spec = { maxGrade: 0.06, minCurve: 110, crestR: 600, sagR: 700, hardMax: 0.08 }; break;
    case 'busway': spec = { maxGrade: 0.06, minCurve: 110, crestR: 600, sagR: 700, hardMax: 0.08 }; break;
    case 'residential': spec = { maxGrade: 0.07, minCurve: 85, crestR: 400, sagR: 400, hardMax: 0.12 }; break;
    case 'living_street': spec = { maxGrade: 0.08, minCurve: 60, crestR: 150, sagR: 150, hardMax: 0.10 }; break;
    case 'service':
    case 'unclassified': spec = { maxGrade: 0.08, minCurve: 60, crestR: 150, sagR: 150, hardMax: 0.15 }; break;
    case 'footway':
    case 'pedestrian':
      return { maxGrade: 0.18, minCurve: 20, crestR: 50, sagR: 50, hardMax: 0.22, clampInfeasible: true };
    case 'path': return { maxGrade: 0.25, minCurve: 20, crestR: 50, sagR: 50, hardMax: 0.35, clampInfeasible: true };
    case 'steps': return { maxGrade: 0.45, minCurve: 6, crestR: 6, sagR: 6, hardMax: 0.5, clampInfeasible: true };
    case 'cycleway': return { maxGrade: 0.08, minCurve: 40, crestR: 200, sagR: 200, hardMax: 0.12, clampInfeasible: true };
    case 'track': return { maxGrade: 0.15, minCurve: 40, crestR: 100, sagR: 100, hardMax: 0.22, clampInfeasible: true };
    default: spec = DEFAULT_SPEC;
  }
  if (!link) return spec;
  // 匝道/连接线允许比主线陡 1 个百分点（现实匝道常见 4%~6%）。
  return {
    ...spec,
    maxGrade: spec.maxGrade + 0.01,
    hardMax: (spec.hardMax ?? spec.maxGrade) + 0.02,
    minCurve: Math.max(40, spec.minCurve * 0.7),
  };
}

/** 铁路纵坡：高铁 20‰、普速 12‰、城轨 35‰。 */
export function railSpec(t?: string): ProfileSpec {
  switch (t) {
    case 'high_speed': return { maxGrade: 0.02, minCurve: 300, crestR: 25000, sagR: 15000 };
    case 'intercity': return { maxGrade: 0.02, minCurve: 250, crestR: 20000, sagR: 12000 };
    case 'normal': return { maxGrade: 0.012, minCurve: 200, crestR: 10000, sagR: 5000 };
    case 'light_rail': return { maxGrade: 0.035, minCurve: 120, crestR: 3000, sagR: 2000 };
    case 'subway': return { maxGrade: 0.03, minCurve: 120, crestR: 3000, sagR: 2000 };
    case 'tram': return { maxGrade: 0.06, minCurve: 60, crestR: 800, sagR: 600 };
    default: return { maxGrade: 0.02, minCurve: 200, crestR: 10000, sagR: 5000 };
  }
}

export function stationsOf(pts: number[][]): number[] {
  const s = new Array<number>(pts.length);
  s[0] = 0;
  for (let i = 1; i < pts.length; i++) {
    s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return s;
}

/** 中值滤波：去掉 DEM 的建筑/树冠孤立尖点，保留真实坡向。 */
export function medianFilter(v: number[], radius = 2): number[] {
  const n = v.length;
  if (n < 3 || radius <= 0) return v.slice();
  const out = new Array<number>(n);
  const win: number[] = [];
  for (let i = 0; i < n; i++) {
    win.length = 0;
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    for (let k = a; k <= b; k++) win.push(v[k]);
    win.sort((p, q) => p - q);
    out[i] = win[Math.floor(win.length / 2)];
  }
  return out;
}

/**
 * 路基高程：沿横断面取 3 个点（中心 + 两侧各 3m）取中值，再做 5 点中值滤波。
 * 只取中心点会被 20m DEM 的格点噪声带偏，横向取样能把"路在堤上/在堑里"抹平。
 */
export function robustGround(
  pts: number[][],
  halfWidth: number,
  sample: (x: number, z: number) => number
): number[] {
  const n = pts.length;
  const raw = new Array<number>(n);
  const off = Math.max(0.8, Math.min(3.2, halfWidth * 0.6));
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let nx = -(b[1] - a[1]);
    let nz = b[0] - a[0];
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    const [x, z] = pts[i];
    const h0 = sample(x, z);
    const h1 = sample(x + nx * off, z + nz * off);
    const h2 = sample(x - nx * off, z - nz * off);
    raw[i] = h0 + h1 + h2 - Math.max(h0, h1, h2) - Math.min(h0, h1, h2);
  }
  const out = medianFilter(raw, 2);
  // DEM 里存在几十米宽的水塘/矿坑/NoData 空洞，落在里面的短 way 会被整条拉到 -20m，
  // 与相邻道路形成 50m 错台。用 30/60m 环上的中值做一次"填坑削峰"。
  const ring = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < n; i++) {
    const [x, z] = pts[i];
    const hs: number[] = [];
    for (const r of [30, 60]) {
      for (const k of ring) {
        const a = (k / 8) * Math.PI * 2;
        hs.push(sample(x + Math.cos(a) * r, z + Math.sin(a) * r));
      }
    }
    hs.sort((p, q) => p - q);
    const med = hs[hs.length >> 1];
    if (Math.abs(out[i] - med) > 12) out[i] = med;
  }
  return out;
}

/**
 * 只修坡度形状、不固定端点：用于"节点标高已统一、要把差值摊进整条路"的场合。
 */
export function relaxSlopes(s: number[], y: number[], maxGrade: number): number[] {
  const out = y.slice();
  if (out.length < 2) return out;
  const ds = new Array<number>(out.length - 1);
  for (let i = 0; i < out.length - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  clampSlope(out, ds, maxGrade, false, false);
  return out;
}

/**
 * 限坡。两端可固定（路口/桥台），其余点按超限量对半分摊。
 * 若两端高差本身超过 maxGrade×L（几何上无解），保持直线并在返回里体现为超坡。
 */
function clampSlope(y: number[], ds: number[], maxGrade: number, fixA: boolean, fixB: boolean) {
  const n = y.length;
  if (n < 2) return;
  for (let it = 0; it < 400; it++) {
    let worst = 0;
    for (let i = 0; i < n - 1; i++) {
      const dy = y[i + 1] - y[i];
      const lim = maxGrade * ds[i];
      const over = Math.abs(dy) - lim;
      if (over <= 2e-4) continue;
      worst = Math.max(worst, over);
      const sg = dy > 0 ? 1 : -1;
      const canA = !(fixA && i === 0);
      const canB = !(fixB && i + 1 === n - 1);
      // 投影式超松弛在长链上会振荡（实测 5km 山道仍有 14.7% 坡），这里用纯 Gauss-Seidel。
      const k = 1.0;
      if (canA && canB) {
        y[i] += (sg * over * k) / 2;
        y[i + 1] -= (sg * over * k) / 2;
      } else if (canA) {
        y[i] += sg * over * k;
      } else if (canB) {
        y[i + 1] -= sg * over * k;
      }
    }
    if (worst < 8e-4) break;
  }
}

/**
 * 竖曲线：在"坡度域"做三角核平滑再积分。等效于每个变坡点插入一段圆曲线，
 * 曲线长度取该等级的最小竖曲线长度；端点标高靠线性修正拉回，不会跑偏。
 */
function curveSmooth(
  s: number[],
  y: number[],
  minCurve: number,
  fixA: boolean,
  fixB: boolean
) {
  const n = y.length;
  if (n < 3) return;
  const ds = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  const g = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) g[i] = (y[i + 1] - y[i]) / ds[i];
  const avg = (s[n - 1] - s[0]) / Math.max(1, n - 1);
  let k = Math.max(1, Math.round(minCurve / (2 * avg)));
  k = Math.min(k, Math.max(1, Math.floor((n - 1) / 2)));
  const sm = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    let sum = 0;
    let wsum = 0;
    for (let j = -k; j <= k; j++) {
      const q = Math.max(0, Math.min(n - 2, i + j));
      const w = k + 1 - Math.abs(j);
      sum += g[q] * w;
      wsum += w;
    }
    sm[i] = sum / wsum;
  }
  const out = new Array<number>(n);
  out[0] = y[0];
  for (let i = 0; i < n - 1; i++) out[i + 1] = out[i] + sm[i] * ds[i];
  const total = Math.max(1, s[n - 1] - s[0]);
  // 起点固定时，终点漂移按里程线性摊回去；两端都固定时同样处理。
  const drift = (out[n - 1] - y[n - 1]);
  for (let i = 0; i < n; i++) out[i] -= (drift * (s[i] - s[0])) / total;
  if (!fixA) out[0] = y[0];
  if (!fixB) out[n - 1] = y[n - 1];
  for (let i = 0; i < n; i++) y[i] = out[i];
}

/**
 * 坡度域平滑：等效于在每个变坡点插入竖曲线。平滑后的坡度仍在 [min,max] 内
 * （凸组合不会越过原极值），因此不会破坏限坡。
 */
function smoothGrades(g: number[], ds: number[], minCurve: number) {
  const n = g.length;
  if (n < 3) return;
  let total = 0;
  for (let i = 0; i < n; i++) total += ds[i];
  const avg = total / n;
  let k = Math.max(1, Math.round(minCurve / (2 * Math.max(1, avg))));
  k = Math.min(k, Math.max(1, Math.floor(n / 2) - 1));
  if (k < 1) return;
  const src = g.slice();
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let wsum = 0;
    for (let j = -k; j <= k; j++) {
      const q = Math.max(0, Math.min(n - 1, i + j));
      const w = k + 1 - Math.abs(j);
      sum += src[q] * w;
      wsum += w;
    }
    g[i] = sum / wsum;
  }
}

/**
 * 水量分配：把所有坡度整体加/减一个常数，使 Σg·ds 精确等于目标高差，
 * 同时每段仍被夹在 ±maxGrade 内。可行时必定返回 true（容量和 ≥ 需求）。
 */
function adjustGrades(g: number[], ds: number[], maxGrade: number, delta: number): boolean {
  let need = delta;
  const n = g.length;
  const free: boolean[] = new Array(n).fill(true);
  for (let guard = 0; guard < n + 2 && Math.abs(need) > 1e-4; guard++) {
    const dir = need > 0 ? 1 : -1;
    let sumDs = 0;
    let minCap = Infinity;
    for (let i = 0; i < n; i++) {
      if (!free[i]) continue;
      const cap = dir > 0 ? maxGrade - g[i] : g[i] + maxGrade;
      if (cap <= 1e-7) {
        free[i] = false;
        continue;
      }
      sumDs += ds[i];
      if (cap < minCap) minCap = cap;
    }
    if (sumDs <= 1e-9 || !Number.isFinite(minCap)) return false;
    const c = Math.abs(need) / sumDs;
    const add = Math.min(c, minCap);
    for (let i = 0; i < n; i++) if (free[i]) g[i] += dir * add;
    need -= dir * add * sumDs;
    if (add >= minCap - 1e-9) {
      for (let i = 0; i < n; i++) if (free[i] && (dir > 0 ? maxGrade - g[i] : g[i] + maxGrade) <= 1e-7) free[i] = false;
    }
  }
  return Math.abs(need) <= 1e-3;
}

function fitSpan(
  s: number[],
  ground: number[],
  spec: ProfileSpec,
  y0: number,
  y1: number
): number[] {
  const n = ground.length;
  const out = new Array<number>(n);
  const L = Math.max(1e-6, s[n - 1] - s[0]);
  const line = () => {
    for (let i = 0; i < n; i++) out[i] = y0 + ((y1 - y0) * (s[i] - s[0])) / L;
    return out;
  };
  if (n < 2) return line();
  // 几何上无解（两端高差超过最大坡度能爬的距离）。
  // 机动车道：以两端平均标高为中心，压成一条满坡短坡道，两端用挡土墙/挖填消化；
  // 否则会出现 5m 爬 50m 的"垂直公路"。山道保留真实陡坡。
  if (Math.abs(y1 - y0) > spec.maxGrade * L * 1.001) {
    if (spec.clampInfeasible === false) return line();
    const need = Math.abs(y1 - y0) / L;
    const hm = spec.hardMax ?? spec.maxGrade;
    // 只比设计坡度略陡（need ≤ 物理极限）：拿地面做初值、两端钉死、按 need 限坡，
    // 让中段用挖填消化。旧写法直接按 hardMax 从低端一路爬，6km 的 8.26% 山路
    // 会被抬到 15%，终点比地面高 400m —— 整条路悬在空中。
    if (need <= hm) {
      const y = ground.slice();
      y[0] = y0;
      y[n - 1] = y1;
      const ds2 = new Array<number>(n - 1);
      for (let i = 0; i < n - 1; i++) ds2[i] = Math.max(0.5, s[i + 1] - s[i]);
      // 用物理极限（而不是 need 本身）限坡：绝大多数段本来就低于它，
      // 只有真正的陡坎被压平，收敛快且贴合地面。
      for (let it = 0; it < 2; it++) {
        clampSlope(y, ds2, hm, true, true);
        curveSmooth(s, y, Math.min(spec.minCurve, L * 0.8), true, true);
        y[0] = y0;
        y[n - 1] = y1;
      }
      clampSlope(y, ds2, hm, true, true);
      return y;
    }
    // 真超物理极限：保留低端接地面，把高端"削"下来：视觉上是一段伸进山体的路堑/挡土墙，
    // 只有高端一处错台；比两端各错一半、或把整条路抬到空中更容易藏。
    if (y0 <= y1) {
      for (let i = 0; i < n; i++) out[i] = y0 + hm * (s[i] - s[0]);
    } else {
      for (let i = 0; i < n; i++) out[i] = y1 + hm * (s[n - 1] - s[i]);
    }
    return out;
  }
  if (n < 3) return line();

  const ds = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  // 以"地面坡度"为设计初值：先限坡，再做竖曲线平滑，最后水量分配精确回到两端标高。
  const g = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const v = (ground[i + 1] - ground[i]) / ds[i];
    g[i] = Math.max(-spec.maxGrade, Math.min(spec.maxGrade, v));
  }
  smoothGrades(g, ds, Math.min(spec.minCurve, L * 0.8));
  let end = y0;
  for (let i = 0; i < n - 1; i++) end += g[i] * ds[i];
  adjustGrades(g, ds, spec.maxGrade, y1 - end);
  out[0] = y0;
  for (let i = 0; i < n - 1; i++) out[i + 1] = out[i] + g[i] * ds[i];
  // 数值收尾：把积分累计误差摊掉（不改变坡度形状）。
  const drift = y1 - out[n - 1];
  if (Math.abs(drift) > 1e-5) {
    const per = drift / L;
    for (let i = 0; i < n; i++) out[i] += per * (s[i] - s[0]);
  }
  out[0] = y0;
  out[n - 1] = y1;
  return out;
}

export interface Pin {
  i: number;
  y: number;
}

/**
 * 一条连续纵断面（可跨多条 OSM way）。pins 是硬约束：路口、桥台、隧道洞口。
 * 没有 pin 的端点按地面标高固定，保证与相邻链衔接。
 */
export function fitAlignment(
  s: number[],
  ground: number[],
  spec: ProfileSpec,
  pins: Pin[] = []
): number[] {
  const n = ground.length;
  if (n < 2) return ground.slice();
  const ps: Pin[] = [];
  const seen = new Set<number>();
  for (const p of pins) {
    const i = Math.max(0, Math.min(n - 1, Math.round(p.i)));
    if (seen.has(i)) continue;
    seen.add(i);
    ps.push({ i, y: p.y });
  }
  ps.sort((a, b) => a.i - b.i);
  if (!ps.length || ps[0].i !== 0) ps.unshift({ i: 0, y: ground[0] });
  if (ps[ps.length - 1].i !== n - 1) ps.push({ i: n - 1, y: ground[n - 1] });

  const out = new Array<number>(n);
  for (let p = 0; p < ps.length - 1; p++) {
    const a = ps[p].i;
    const b = ps[p + 1].i;
    if (b <= a) continue;
    const ss: number[] = [];
    const gg: number[] = [];
    for (let i = a; i <= b; i++) {
      ss.push(s[i] - s[a]);
      gg.push(ground[i]);
    }
    const yy = fitSpan(ss, gg, spec, ps[p].y, ps[p + 1].y);
    for (let i = a; i <= b; i++) out[i] = yy[i - a];
  }
  for (let i = 0; i < n; i++) if (!Number.isFinite(out[i])) out[i] = ground[i];
  return out;
}

export interface BridgeOptions {
  /** 每个采样点是否在水面上 */
  water: boolean[];
  /** 水面标高（无水时忽略） */
  waterY: number;
  /** 通航/被交路净高（m，梁底到水面/路面） */
  clearance: number;
  /** 梁高 + 铺装（桥面到梁底），默认 1.4m */
  deck?: number;
  /**
   * 陆上桥的最小结构净高（m，地面到梁底）。
   * 旧逻辑对非跨水桥只要求 ground + 0.25m，短桥、旱桥因此全贴着地面走，
   * 既没有墩、也没有落差。这里给一个按等级和桥长折算的下限。
   */
  minLand?: number;
}

export interface BridgeFit {
  y: number[];
  /** 两端需要抬高的引道高度（m），用于把桥头引道做成路堤 */
  liftA: number;
  liftB: number;
  /** 受桥长限制、净空仍不足的量（m），0 表示满足 */
  short: number;
}

/**
 * 桥面纵断面：两端接引道，中间按净空需求起拱；坡度受等级限制。
 * 若桥长不足以在限坡内抬起，返回需要抬高的引道量，由调用方把引道做成路堤。
 */
export function fitBridge(
  s: number[],
  ground: number[],
  spec: ProfileSpec,
  opt: BridgeOptions
): BridgeFit {
  const n = ground.length;
  const d = Math.max(1, s[n - 1] - s[0]);
  const deck = opt.deck ?? 1.4;
  // 桥端落在水里时，ground 是河床底，拿它当标高会把桥面按到水下。
  // 这时改用“水面 + 岸边净空”作为端部基准。
  const endBase = (i: number) =>
    opt.water[i] ? Math.max(ground[i], opt.waterY + Math.min(3, opt.clearance) + deck) : ground[i];
  let y0 = endBase(0);
  let y1 = endBase(n - 1);
  let liftA = 0;
  let liftB = 0;
  let short = 0;
  let y = ground.slice();
  // 陆上净高只对「旱桥」生效。跨水桥的控制净高在水面，两端落在岸上属桥台，
  // 本来就该贴着地面收敛；若也按 4.5m 起拱，整座桥会被抬高一整层（端州四路实测被抬到 13m）。
  const landMin = opt.water.some(Boolean) ? 0.25 : Math.max(0.25, opt.minLand ?? 0);

  for (let attempt = 0; attempt < 3; attempt++) {
    const lin = new Array<number>(n);
    for (let i = 0; i < n; i++) lin[i] = y0 + ((y1 - y0) * (s[i] - s[0])) / d;
    let need = 0;
    let needAt = 0;
    let overLand = 0;
    for (let i = 0; i < n; i++) {
      const req = opt.water[i]
        ? opt.waterY + opt.clearance + deck
        : ground[i] + landMin;
      const gap = req - lin[i];
      if (gap > need) {
        need = gap;
        needAt = s[i] - s[0];
      }
      if (!opt.water[i] && gap > overLand) overLand = gap;
    }
    if (need <= 0.03) {
      y = lin;
      break;
    }
    // 两端各留一段引桥/路堤，单侧最大坡度控制在 0.85×限坡。
    const maxRamp = Math.min(needAt, d - needAt);
    let ramp = Math.min(d * 0.46, Math.max(24, (1.6 * need) / (0.85 * spec.maxGrade)));
    ramp = Math.max(12, Math.min(ramp, Math.max(12, maxRamp)));
    const hcap = (0.85 * spec.maxGrade * ramp) / 1.5;
    const lift = Math.max(0, need - hcap);
    if (lift > 0.05) {
      // 桥头引道抬高；单次最多抬 6m。
      // 注意：把这个上限放大到 30m 试过，结果更糟 —— 引道链普遍只有 100~300m，
      // 按 3.5% 限坡根本爬不上 30m，fitSpan 只能削高端，于是断崖从「桥台一处」
      // 变成「桥台 + 引道接缝两处」（共享节点错台 280 → 705）。真高架需要的是
      // 把引道本身升格成引桥（b=1），不是抬地面路。
      const add = Math.min(6, lift);
      if (attempt === 0) {
        liftA = add;
        liftB = add;
      } else {
        liftA = Math.max(liftA, add);
        liftB = Math.max(liftB, add);
      }
      y0 = endBase(0) + liftA;
      y1 = endBase(n - 1) + liftB;
      short = Math.max(0, lift - add);
    }
    for (let i = 0; i < n; i++) {
      const sm = s[i] - s[0];
      const hump = smoothstep(0, ramp, sm) * smoothstep(0, ramp, d - sm);
      y[i] = lin[i] + need * hump;
    }
  }
  // 结构层：限坡 + 竖曲线，不再向地面回拉。
  const ds = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  for (let it = 0; it < 2; it++) {
    clampSlope(y, ds, spec.maxGrade, true, true);
    curveSmooth(s, y, Math.min(spec.minCurve, d * 0.8), true, true);
  }
  clampSlope(y, ds, spec.maxGrade, true, true);
  // 兜底：跨水段任何一点都不得低于水面 + 1.5m（桥下要能过船/过水）。
  for (let i = 0; i < n; i++) if (opt.water[i]) y[i] = Math.max(y[i], opt.waterY + 1.5);
  return { y, liftA, liftB, short };
}

export type TunnelKind = 'mountain' | 'cut' | 'shallow';

export interface TunnelFit {
  y: number[];
  kind: TunnelKind;
  portalA: number;
  portalB: number;
  coverTop: number;
  /** 洞身最小覆土（m） */
  minCover: number;
}

/** 隧道纵断面：洞内 ≤3%，洞口接地面，山岭隧道保证覆土，明挖隧道控制引道坡度。 */
export function fitTunnel(
  s: number[],
  ground: number[],
  spec: ProfileSpec,
  opt: { clearance: number; kind: TunnelKind; cover?: number }
): TunnelFit {
  const n = ground.length;
  const d = Math.max(1, s[n - 1] - s[0]);
  const clearance = opt.clearance;
  const cover = opt.cover ?? 6;
  const y0 = ground[0];
  const y1 = ground[n - 1];
  const kind = opt.kind;
  let y = new Array<number>(n);
  let minCover = Infinity;

  if (kind === 'cut') {
    const open = Math.min(160, Math.max(45, d * 0.38));
    const depth = Math.min(7.5, Math.max(4.2, open * 0.045));
    const bottom = Math.min(y0, y1) - depth;
    const ramp = Math.min(open, depth / 0.045);
    for (let i = 0; i < n; i++) {
      const sm = s[i] - s[0];
      let v: number;
      if (sm < ramp) v = y0 + (bottom - y0) * smoothstep(0, ramp, sm);
      else if (sm > d - ramp) v = y1 + (bottom - y1) * smoothstep(0, ramp, d - sm);
      else v = bottom;
      y[i] = v;
    }
    const cutSpec: ProfileSpec = { maxGrade: Math.min(spec.maxGrade, 0.045), minCurve: 60, crestR: 400, sagR: 400, clampInfeasible: true };
    y = fitSpan(s, y, cutSpec, y0, y1);
    return { y, kind, portalA: ramp, portalB: Math.max(ramp, d - ramp), coverTop: Math.max(...y) + clearance, minCover: 0 };
  }

  if (kind === 'mountain') {
    const lin = new Array<number>(n);
    for (let i = 0; i < n; i++) lin[i] = y0 + ((y1 - y0) * (s[i] - s[0])) / d;
    const capAt = (i: number) => {
      const sm = s[i] - s[0];
      // 洞口不需要覆土（本来就在地表），覆土只约束洞身。
      if (sm < d * 0.12 || sm > d * 0.88) return Infinity;
      // `cover` 是洞顶以上的岩土厚度，不是路面以上的厚度：路面到洞顶还有
      // clearance。旧写法少减了一个 clearance，5.6m 净空的隧道实际只剩 0.4m
      // 覆土，20m 地形网格一戳就穿，洞口段更是把混凝土箱体露在山坡外。
      return ground[i] - cover - clearance;
    };
    for (let i = 0; i < n; i++) y[i] = Math.min(lin[i], capAt(i));
    y[0] = y0;
    y[n - 1] = y1;
    const tunSpec: ProfileSpec = { maxGrade: 0.03, minCurve: 160, crestR: 4000, sagR: 3000, clampInfeasible: true };
    for (let round = 0; round < 4; round++) {
      y = fitSpan(s, y, tunSpec, y[0], y[n - 1]);
      y[0] = y0;
      y[n - 1] = y1;
      for (let i = 1; i < n - 1; i++) y[i] = Math.min(y[i], capAt(i));
    }
    let maxY = -Infinity;
    for (let i = 1; i < n - 1; i++) {
      minCover = Math.min(minCover, ground[i] - (y[i] + clearance));
      if (y[i] > maxY) maxY = y[i];
    }
    return { y, kind, portalA: 0, portalB: d, coverTop: maxY + clearance, minCover: Number.isFinite(minCover) ? minCover : cover };
  }

  // 浅埋/短隧道：跟地面，但必须限坡，不能造 20% 假坡。
  const shallowSpec: ProfileSpec = { maxGrade: Math.min(spec.maxGrade, 0.05), minCurve: 60, crestR: 400, sagR: 400, clampInfeasible: true };
  y = fitSpan(s, ground, shallowSpec, ground[0], ground[ground.length - 1]);
  for (let i = 1; i < n - 1; i++) minCover = Math.min(minCover, ground[i] - y[i]);
  return { y, kind, portalA: Math.min(10, d * 0.2), portalB: Math.max(0, d - Math.min(10, d * 0.2)), coverTop: Math.max(...y) + clearance, minCover: Number.isFinite(minCover) ? minCover : 0 };
}

/**
 * 最后一道硬限坡：任何构造物（桥/隧/环岛/接缝）算完都可能留下超限段，
 * 这里按物理极限坡度再投影一次。两端可行就保持两端；不可行就保留低端、
 * 把高端削下来（山区 DEM 的断崖只能这样藏）。
 */
export function hardLimitProfile(s: number[], y: number[], maxGrade: number): number[] {
  const n = y.length;
  if (n < 2) return y.slice();
  const out = y.slice();
  const L = Math.max(1e-6, s[n - 1] - s[0]);
  if (Math.abs(y1of(out) - out[0]) > maxGrade * L) {
    const y0 = out[0], y1 = out[n - 1];
    if (y0 <= y1) {
      for (let i = 0; i < n; i++) out[i] = y0 + maxGrade * (s[i] - s[0]);
    } else {
      for (let i = 0; i < n; i++) out[i] = y1 + maxGrade * (s[n - 1] - s[i]);
    }
    return out;
  }
  const ds = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  clampSlope(out, ds, maxGrade, true, true);
  return out;
}

function y1of(a: number[]) {
  return a[a.length - 1];
}

/** smoothstep（0..1），x 超出范围时夹紧。 */export function smoothstep(a: number, b: number, x: number): number {
  if (a === b) return x < a ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 由限坡和竖曲线长度反算等效竖曲线半径（m），用于验收。 */
export function curveRadius(s: number[], y: number[]): { minR: number; minLen: number } {
  let minR = Infinity;
  let minLen = Infinity;
  for (let i = 1; i < y.length - 1; i++) {
    const d1 = Math.max(0.5, s[i] - s[i - 1]);
    const d2 = Math.max(0.5, s[i + 1] - s[i]);
    const g1 = (y[i] - y[i - 1]) / d1;
    const g2 = (y[i + 1] - y[i]) / d2;
    const dg = Math.abs(g2 - g1);
    if (dg > 1e-6) {
      const L = (d1 + d2) / 2;
      minR = Math.min(minR, L / dg);
      minLen = Math.min(minLen, L);
    }
  }
  return { minR: Number.isFinite(minR) ? minR : Infinity, minLen: Number.isFinite(minLen) ? minLen : 0 };
}
