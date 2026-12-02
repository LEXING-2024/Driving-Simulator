import { Geo } from '../world/geo';
import { projectLonLat } from '../world/projection';
import { Vehicle } from '../vehicle/Vehicle';
import type { AreaDef, BuildingDef, RailDef, RoadDef } from '../world/types';

export type MapTheme = 'dark' | 'light';

interface Palette {
  bg: string;
  land: string;
  nature: string;
  grass: string;
  farm: string;
  park: string;
  water: string;
  waterEdge: string;
  waterLine: string;
  building: string;
  buildingEdge: string;
  island: string;
  islandEdge: string;
  rock: string;
  sand: string;
  casing: string;
  path: string;
  service: string;
  residential: string;
  tertiary: string;
  secondary: string;
  primary: string;
  trunk: string;
  motorway: string;
  rail: string;
  railEdge: string;
  railHigh: string;
  railHighEdge: string;
  railInter: string;
  railInterEdge: string;
  railUrban: string;
  railUrbanEdge: string;
  railService: string;
  boundary: string;
  boundaryFill: string;
  label: string;
  labelSub: string;
  halo: string;
  player: string;
  playerGlow: string;
  accent: string;
  reliefGreen: string;
  reliefShade: string;
  reliefLight: string;
}

const PALETTES: Record<MapTheme, Palette> = {
  dark: {
    bg: '#080b10',
    land: '#10161c',
    nature: '#193725',
    grass: '#182d1f',
    farm: '#1b2b1e',
    park: '#1b3a25',
    water: '#0a3045',
    waterEdge: '#1d5b74',
    waterLine: '#1d4b5f',
    building: '#222a31',
    buildingEdge: '#2c363e',
    island: '#1c3b27',
    islandEdge: '#31583a',
    rock: '#343a36',
    sand: '#4b432e',
    casing: '#070a0e',
    path: 'rgba(150,158,156,0.30)',
    service: 'rgba(126,136,142,0.46)',
    residential: 'rgba(160,169,174,0.70)',
    tertiary: 'rgba(198,196,180,0.84)',
    secondary: 'rgba(225,212,177,0.94)',
    primary: '#e6c17d',
    trunk: '#f0a65b',
    motorway: '#ff7c3c',
    rail: '#b9b1a5',
    railEdge: '#38352f',
    railHigh: '#ef6047',
    railHighEdge: '#3b1714',
    railInter: '#5cc0d8',
    railInterEdge: '#12333d',
    railUrban: '#72d39a',
    railUrbanEdge: '#173a26',
    railService: '#6f6d68',
    boundary: '#f0a25a',
    boundaryFill: 'rgba(255,122,40,0.055)',
    label: '#f4eee2',
    labelSub: 'rgba(244,238,226,0.66)',
    halo: 'rgba(6,9,13,0.92)',
    player: '#ff5a2a',
    playerGlow: 'rgba(255,90,42,0.55)',
    accent: '#ff9d3d',
    reliefGreen: '#2f6b42',
    reliefShade: '#000000',
    reliefLight: '#dce8d7',
  },
  light: {
    bg: '#dfe3dd',
    land: '#f1efe6',
    nature: '#bcd6a5',
    grass: '#d2e3c0',
    farm: '#e6e1c2',
    park: '#b7d69b',
    water: '#a9d2e4',
    waterEdge: '#6faec7',
    waterLine: '#7db2c3',
    building: '#e5dfd2',
    buildingEdge: '#cfc7b8',
    island: '#c3dca9',
    islandEdge: '#8aab76',
    rock: '#d3ccbe',
    sand: '#e8d7ac',
    casing: '#d6cfc2',
    path: 'rgba(115,112,102,0.34)',
    service: 'rgba(255,255,255,0.90)',
    residential: '#fffdf7',
    tertiary: '#f6e8c8',
    secondary: '#f1d59d',
    primary: '#ecc36c',
    trunk: '#e5a34b',
    motorway: '#d97936',
    rail: '#6f6a60',
    railEdge: '#fffdf7',
    railHigh: '#c74930',
    railHighEdge: '#fffdf7',
    railInter: '#2f8ea9',
    railInterEdge: '#fffdf7',
    railUrban: '#3f8f60',
    railUrbanEdge: '#fffdf7',
    railService: '#9c958a',
    boundary: '#c46a2e',
    boundaryFill: 'rgba(196,106,46,0.05)',
    label: '#25241f',
    labelSub: 'rgba(37,36,31,0.64)',
    halo: 'rgba(255,253,247,0.92)',
    player: '#d94122',
    playerGlow: 'rgba(217,65,34,0.42)',
    accent: '#b85618',
    reliefGreen: '#77a265',
    reliefShade: '#3b4a37',
    reliefLight: '#fffdf3',
  },
};

interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface RoadFeature {
  r: RoadDef;
  b: Bounds;
  key: string;
}

interface AreaFeature {
  a: AreaDef;
  b: Bounds;
}

interface BuildingFeature {
  b: BuildingDef;
  bb: Bounds;
}

interface RailFeature {
  r: RailDef;
  b: Bounds;
}

interface View {
  k: number;
  x: number;
  y: number;
}

interface RenderOptions {
  minimap?: boolean;
  labels?: boolean;
  player?: boolean;
  chrome?: boolean;
  relief?: boolean;
  worldClip?: Bounds;
  background?: boolean;
}

/** 道路索引网格边长（米）。2km：小地图 800m 半径命中 1–4 格，全图视图退化成全量。 */
const ROAD_INDEX_CELL = 2000;

interface RoadStyle {
  w: number;
  key: keyof Palette;
  casing?: boolean;
  dash?: number[];
  /** 低于该缩放级别不绘制（px/m）。用于「放大才显示细路」的分级抽稀。 */
  minK?: number;
}

interface RailStyle {
  color: keyof Palette;
  edge: keyof Palette;
  width: number;
  dash?: number[];
  minK?: number;
}

const RAIL_STYLES: Record<string, RailStyle> = {
  high_speed: { color: 'railHigh', edge: 'railHighEdge', width: 2.1 },
  intercity: { color: 'railInter', edge: 'railInterEdge', width: 1.8 },
  normal: { color: 'rail', edge: 'railEdge', width: 1.25, dash: [7, 5] },
  light_rail: { color: 'railUrban', edge: 'railUrbanEdge', width: 1.35, dash: [2, 4] },
  subway: { color: 'railUrban', edge: 'railUrbanEdge', width: 1.6, dash: [1, 5] },
  tram: { color: 'railUrban', edge: 'railUrbanEdge', width: 1.2, dash: [1, 3] },
  service: { color: 'railService', edge: 'railEdge', width: 0.72, dash: [2, 4], minK: 0.055 },
};

const ROAD_ORDER = [
  'footway',
  'path',
  'cycleway',
  'steps',
  'pedestrian',
  'track',
  'service',
  'living_street',
  'residential',
  'unclassified',
  'tertiary',
  'secondary',
  'primary',
  'trunk',
  'motorway',
];

const ROAD_STYLES: Record<string, RoadStyle> = {
  footway: { w: 0.42, key: 'path', casing: false, minK: 0.14 },
  path: { w: 0.42, key: 'path', casing: false, dash: [2, 3], minK: 0.14 },
  cycleway: { w: 0.48, key: 'path', casing: false, dash: [4, 3], minK: 0.14 },
  steps: { w: 0.5, key: 'path', casing: false, dash: [1, 2], minK: 0.16 },
  pedestrian: { w: 0.6, key: 'path', casing: false, minK: 0.12 },
  track: { w: 0.52, key: 'path', casing: false, dash: [3, 3], minK: 0.14 },
  service: { w: 0.66, key: 'service', casing: false, minK: 0.1 },
  living_street: { w: 0.82, key: 'residential', minK: 0.062 },
  residential: { w: 0.94, key: 'residential', minK: 0.062 },
  unclassified: { w: 0.86, key: 'residential', minK: 0.062 },
  tertiary: { w: 1.35, key: 'tertiary', minK: 0.034 },
  secondary: { w: 1.95, key: 'secondary', minK: 0.013 },
  primary: { w: 2.65, key: 'primary' },
  trunk: { w: 3.35, key: 'trunk' },
  motorway: { w: 4.1, key: 'motorway' },
};

/** 小地图车心在竖直方向的占比。0.5 = 正中；>0.5 让前方（车头方向）多留出视野。 */
const MINI_ANCHOR_Y = 0.6;

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

const normClass = (c: string) => {
  if (ROAD_STYLES[c]) return c;
  if (c === 'bridleway') return 'path';
  if (c === 'raceway') return 'track';
  if (c === 'busway') return 'service';
  if (/^motorway/.test(c)) return 'motorway';
  if (/^trunk/.test(c)) return 'trunk';
  if (/^primary/.test(c)) return 'primary';
  if (/^secondary/.test(c)) return 'secondary';
  if (/^tertiary/.test(c)) return 'tertiary';
  return 'residential';
};

const intersect = (a: Bounds, b: Bounds) =>
  a.maxX >= b.minX && a.minX <= b.maxX && a.maxZ >= b.minZ && a.minZ <= b.maxZ;

export class MapRenderer {
  geo: Geo;
  theme: MapTheme = 'dark';
  pickEnabled = false;
  onPick?: (x: number, z: number) => void;

  private frame: Bounds;
  private roads = new Map<string, RoadFeature[]>();
  private roadLabels: { name: string; x: number; z: number; a: number; b: Bounds }[] = [];
  private land: AreaFeature[] = [];
  private water: AreaFeature[] = [];
  private islands: AreaFeature[] = [];
  private islandLabels: { name: string; x: number; z: number }[] = [];
  private buildings: BuildingFeature[] = [];
  private rails: RailFeature[] = [];
  private waterways: RailFeature[] = [];
  private bigCanvas?: HTMLCanvasElement;
  private pauseCanvas?: HTMLCanvasElement;
  private reliefCanvas?: HTMLCanvasElement;
  private reliefImg?: ImageData;
  private reliefImgKey = '';
  private bigView: View = { k: 0, x: 0, y: 0 };
  private pauseView: View = { k: 0, x: 0, y: 0 };
  private bigSize = '';
  private pauseSize = '';
  private lastV?: Vehicle;
  private viewW = 1;
  private viewH = 1;
  private dragging = false;
  private dragX = 0;
  private dragY = 0;
  private dragMoved = false;
  private dragCanvas?: HTMLCanvasElement;
  /** 道路空间索引：styleKey → 网格 → 特征。缺了它每次重绘要全量扫 3.4 万条路。 */
  private roadCells = new Map<string, Map<string, RoadFeature[]>>();
  /** 小地图当前缩放（px/m），随车速平滑变化。 */
  private miniK = 0;
  private miniLastX = NaN;
  private miniLastZ = NaN;

  constructor(geo: Geo) {
    this.geo = geo;
    const b = geo.bounds;
    this.frame = { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
    this.build();
  }

  /** 把一条路登记进 2km 网格（跨格的路会登记多次，取候选时用 Set 去重）。 */
  private indexRoad(f: RoadFeature) {
    let byCell = this.roadCells.get(f.key);
    if (!byCell) {
      byCell = new Map();
      this.roadCells.set(f.key, byCell);
    }
    const c = ROAD_INDEX_CELL;
    const x0 = Math.floor(f.b.minX / c);
    const x1 = Math.floor(f.b.maxX / c);
    const z0 = Math.floor(f.b.minZ / c);
    const z1 = Math.floor(f.b.maxZ / c);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const k = `${x},${z}`;
        let arr = byCell.get(k);
        if (!arr) {
          arr = [];
          byCell.set(k, arr);
        }
        arr.push(f);
      }
    }
  }

  /** 只回传与视口相交的网格里的路。全图视图会退化为全量，但那时 LOD 已把细路砍掉了。 */
  private roadCandidates(key: string, view: View, opts: RenderOptions, pad: number): RoadFeature[] {
    const byCell = this.roadCells.get(key);
    if (!byCell) return [];
    const c = ROAD_INDEX_CELL;
    let minX: number;
    let maxX: number;
    let minZ: number;
    let maxZ: number;
    if (opts.worldClip) {
      minX = opts.worldClip.minX;
      maxX = opts.worldClip.maxX;
      minZ = opts.worldClip.minZ;
      maxZ = opts.worldClip.maxZ;
    } else {
      minX = this.frame.minX + (-pad - view.x) / view.k;
      maxX = this.frame.minX + (this.viewW + pad - view.x) / view.k;
      minZ = this.frame.minZ + (-pad - view.y) / view.k;
      maxZ = this.frame.minZ + (this.viewH + pad - view.y) / view.k;
    }
    const x0 = Math.floor(minX / c);
    const x1 = Math.floor(maxX / c);
    const z0 = Math.floor(minZ / c);
    const z1 = Math.floor(maxZ / c);
    const out: RoadFeature[] = [];
    const seen = new Set<RoadFeature>();
    if ((x1 - x0 + 1) * (z1 - z0 + 1) >= byCell.size) {
      for (const arr of byCell.values()) {
        for (const f of arr) {
          if (seen.has(f)) continue;
          seen.add(f);
          out.push(f);
        }
      }
      return out;
    }
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const arr = byCell.get(`${x},${z}`);
        if (!arr) continue;
        for (const f of arr) {
          if (seen.has(f)) continue;
          seen.add(f);
          out.push(f);
        }
      }
    }
    return out;
  }

  private makeBounds(points: number[][] | undefined): Bounds | null {
    if (!points || !points.length) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of points) {
      if (!p || p.length < 2) continue;
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[1]);
      maxZ = Math.max(maxZ, p[1]);
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, maxX, minZ, maxZ };
  }

  private build() {
    const w = this.geo.world;

    // 视野框优先使用真实行政区边界，保证鼎湖最东端、最北端一定在画面内。
    let dMinX = Infinity;
    let dMaxX = -Infinity;
    let dMinZ = Infinity;
    let dMaxZ = -Infinity;
    for (const d of w.districts ?? []) {
      for (const ring of d.rings) {
        for (const p of ring) {
          dMinX = Math.min(dMinX, p[0]);
          dMaxX = Math.max(dMaxX, p[0]);
          dMinZ = Math.min(dMinZ, p[1]);
          dMaxZ = Math.max(dMaxZ, p[1]);
        }
      }
    }
    if (Number.isFinite(dMinX)) {
      this.frame = {
        minX: dMinX - 700,
        maxX: dMaxX + 700,
        minZ: dMinZ - 700,
        maxZ: dMaxZ + 700,
      };
    }

    for (const a of w.land ?? []) {
      const b = this.makeBounds(a.p);
      if (b) this.land.push({ a, b });
    }
    for (const a of w.water ?? []) {
      const b = this.makeBounds(a.p);
      if (b) this.water.push({ a, b });
    }
    for (const a of w.islands ?? []) {
      const b = this.makeBounds(a.p);
      if (!b) continue;
      this.islands.push({ a, b });
      if (a.n) {
        this.islandLabels.push({
          name: a.n,
          x: (b.minX + b.maxX) / 2,
          z: (b.minZ + b.maxZ) / 2,
        });
      }
    }
    for (const b of w.buildings ?? []) {
      const bb = this.makeBounds(b.p);
      if (bb) this.buildings.push({ b, bb });
    }
    for (const r of w.rail ?? []) {
      const b = this.makeBounds(r.p);
      if (!b) continue;
      if (r.k === 'waterway') this.waterways.push({ r, b });
      else this.rails.push({ r, b });
    }

    for (const r of w.roads ?? []) {
      if (!r.x || r.x.length < 2) continue;
      const b = this.makeBounds(r.x);
      if (!b) continue;
      const key = normClass(r.c);
      let arr = this.roads.get(key);
      if (!arr) {
        arr = [];
        this.roads.set(key, arr);
      }
      arr.push({ r, b, key });
      this.indexRoad({ r, b, key });

      if (r.n && /^(motorway|trunk|primary|secondary)$/.test(key) && r.x.length >= 2) {
        const mid = Math.floor(r.x.length / 2);
        const p0 = r.x[Math.max(0, mid - 1)];
        const p1 = r.x[Math.min(r.x.length - 1, mid + 1)];
        let a = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
        if (Math.cos(a) < 0) a += Math.PI;
        this.roadLabels.push({ name: r.n, x: r.x[mid][0], z: r.x[mid][1], a, b });
      }
    }
  }

  setTheme(theme: MapTheme) {
    this.theme = theme;
    document.documentElement.dataset.mapTheme = theme;
    this.refresh();
  }

  private get p() {
    return PALETTES[this.theme];
  }

  private containView(W: number, H: number, pad: { l: number; r: number; t: number; b: number }): View {
    const fw = this.frame.maxX - this.frame.minX;
    const fh = this.frame.maxZ - this.frame.minZ;
    const aw = Math.max(60, W - pad.l - pad.r);
    const ah = Math.max(60, H - pad.t - pad.b);
    const k = Math.min(aw / fw, ah / fh);
    return {
      k,
      x: pad.l + (aw - fw * k) / 2,
      y: pad.t + (ah - fh * k) / 2,
    };
  }

  private prepare(canvas: HTMLCanvasElement) {
    const rect = canvas.getBoundingClientRect();
    const W = Math.max(1, Math.round(rect.width));
    const H = Math.max(1, Math.round(rect.height));
    // 大地图是矢量绘制，1.5× 已经足够锐利；再往上只是白烧 2 倍的 canvas 填充成本。
    const dpr = Math.min(canvas.id === 'minimap' ? 2 : 1.5, window.devicePixelRatio || 1);
    const bw = Math.floor(W * dpr);
    const bh = Math.floor(H * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, W, H };
  }

  private visible(b: Bounds, view: View, opts: RenderOptions, pad = 40) {
    if (opts.worldClip) return intersect(b, opts.worldClip);
    const x0 = view.x + (b.minX - this.frame.minX) * view.k;
    const x1 = view.x + (b.maxX - this.frame.minX) * view.k;
    const y0 = view.y + (b.minZ - this.frame.minZ) * view.k;
    const y1 = view.y + (b.maxZ - this.frame.minZ) * view.k;
    return x1 >= -pad && x0 <= this.viewW + pad && y1 >= -pad && y0 <= this.viewH + pad;
  }

  private drawPolygon(ctx: CanvasRenderingContext2D, p: number[][], view: View, fill: string, stroke?: string, lw = 1) {
    if (!p || p.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(view.x + (p[0][0] - this.frame.minX) * view.k, view.y + (p[0][1] - this.frame.minZ) * view.k);
    for (let i = 1; i < p.length; i++) {
      ctx.lineTo(view.x + (p[i][0] - this.frame.minX) * view.k, view.y + (p[i][1] - this.frame.minZ) * view.k);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
  }

  private line(ctx: CanvasRenderingContext2D, p: number[][], view: View) {
    ctx.beginPath();
    ctx.moveTo(view.x + (p[0][0] - this.frame.minX) * view.k, view.y + (p[0][1] - this.frame.minZ) * view.k);
    for (let i = 1; i < p.length; i++) {
      ctx.lineTo(view.x + (p[i][0] - this.frame.minX) * view.k, view.y + (p[i][1] - this.frame.minZ) * view.k);
    }
  }

  private drawRoadLayer(
    ctx: CanvasRenderingContext2D,
    key: string,
    view: View,
    opts: RenderOptions,
    color: string,
    width: number,
    dash?: number[]
  ) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (dash) ctx.setLineDash(dash);
    // 同一层所有路合成一条 path 再 stroke 一次：
    // 逐条 stroke 时全图要 1.8 万次，单次重绘 ~110ms；合并后降到个位数毫秒。
    // 线宽/dash/颜色本来就按层统一，所以视觉完全一致。
    ctx.beginPath();
    let any = false;
    for (const f of this.roadCandidates(key, view, opts, 24)) {
      if (!this.visible(f.b, view, opts, 24)) continue;
      // 整条路在屏幕上都不足 2px：画出来只是噪点，直接跳过（全图视图下能砍掉一大半细路）。
      if ((f.b.maxX - f.b.minX) * view.k < 1.6 && (f.b.maxZ - f.b.minZ) * view.k < 1.6) continue;
      const p = f.r.x;
      if (!p || p.length < 2) continue;
      let lx = 0;
      let ly = 0;
      let started = false;
      for (let i = 0; i < p.length; i++) {
        const sx = view.x + (p[i][0] - this.frame.minX) * view.k;
        const sy = view.y + (p[i][1] - this.frame.minZ) * view.k;
        if (!started) {
          ctx.moveTo(sx, sy);
          lx = sx;
          ly = sy;
          started = true;
          continue;
        }
        // 屏幕上相邻点不足 0.7px 就丢掉：全图视图下一次重绘原本要 45 万次 lineTo。
        // 末尾点永远保留，否则路会短一截。
        if (i < p.length - 1 && Math.abs(sx - lx) < 0.7 && Math.abs(sy - ly) < 0.7) continue;
        ctx.lineTo(sx, sy);
        lx = sx;
        ly = sy;
      }
      any = true;
    }
    if (any) ctx.stroke();
    if (dash) ctx.setLineDash([]);
  }

  /**
   * 面要素绘制。**不要**把几千个多边形合并成一条 path 再 fill：
   * Canvas2D 对超大自交路径的扫描线填充会退化（实测合并 5272 片水面后单次 900ms+），
   * 逐片 fill 反而只要 ~22ms。所以这里维持逐片绘制，靠「屏幕上小于 2px 的面直接跳过」降载。
   */
  private drawTerrain(ctx: CanvasRenderingContext2D, view: View, opts: RenderOptions) {
    const p = this.p;
    const tiny = (b: Bounds, minPx = 1.6) =>
      (b.maxX - b.minX) * view.k < minPx && (b.maxZ - b.minZ) * view.k < minPx;
    for (const f of this.land) {
      if (!this.visible(f.b, view, opts)) continue;
      if (tiny(f.b)) continue;
      const k = Number(f.a.k);
      const color =
        k === 3
          ? p.nature
          : k === 5
            ? p.farm
            : k === 6
              ? p.park
              : k === 10
                ? p.rock
                : k === 11
                  ? p.sand
                  : p.grass;
      this.drawPolygon(ctx, f.a.p, view, color);
    }

    if (opts.relief !== false && !opts.minimap) this.drawRelief(ctx, view, opts);

    for (const f of this.water) {
      if (!this.visible(f.b, view, opts)) continue;
      // 小水塘在屏幕上不足 2.4px 时只是一粒噪点，全图视图下直接跳过（能砍掉大部分 fill）。
      if (tiny(f.b, 2.4)) continue;
      this.drawPolygon(ctx, f.a.p, view, p.water, p.waterEdge, 0.8);
      // 水域关系里的 inner ring 是湖心岛 / 江心洲，不能继续铺水。
      for (const hole of f.a.h ?? []) {
        if (hole.length < 3) continue;
        this.drawPolygon(ctx, hole, view, p.island, p.islandEdge, 0.7);
      }
    }
    for (const f of this.waterways) {
      if (!this.visible(f.b, view, opts)) continue;
      if (tiny(f.b)) continue;
      ctx.strokeStyle = p.waterLine;
      ctx.lineWidth = 1.2;
      this.line(ctx, f.r.p, view);
      ctx.stroke();
    }
    for (const f of this.islands) {
      if (!this.visible(f.b, view, opts, 60)) continue;
      this.drawPolygon(ctx, f.a.p, view, p.island, p.islandEdge, 0.8);
    }
  }

  /** DEM 程序化地形晕渲：每次按当前视口重算，不放大低分辨率截图。 */
  private drawRelief(ctx: CanvasRenderingContext2D, view: View, opts: RenderOptions) {
    // 晕渲的采样密度按缩放级别走：全图（k<0.02）时地形缩到 1/200，step 12 与 step 4 肉眼无差，
    // 但采样量差 9 倍（全图重绘 20.7ms → ~3ms）。放大到城区才需要 step 4 的细节。
    // 拖动中再降到一档：地形是低频信息，拖动时看不出来。
    const vk = view.k;
    const baseStep = vk < 0.02 ? 12 : vk < 0.08 ? 7 : 4;
    const step = this.dragging ? Math.min(16, Math.max(8, baseStep * 2)) : baseStep;
    const W = this.viewW;
    const H = this.viewH;
    const gw = Math.max(2, Math.ceil(W / step));
    const gh = Math.max(2, Math.ceil(H / step));
    if (!this.reliefCanvas) this.reliefCanvas = document.createElement('canvas');
    const rc = this.reliefCanvas;
    if (rc.width !== gw || rc.height !== gh) {
      rc.width = gw;
      rc.height = gh;
    }
    const rctx = rc.getContext('2d')!;
    const key = `${gw}x${gh}`;
    if (!this.reliefImg || this.reliefImgKey !== key) {
      this.reliefImg = rctx.createImageData(gw, gh);
      this.reliefImgKey = key;
    }
    const img = this.reliefImg;
    const data = img.data;
    data.fill(0);
    const dark = this.theme === 'dark';
    const base = dark ? [46, 104, 64] : [92, 138, 78];
    const gb = this.geo.bounds;
    // 先把高度存成网格，法线用相邻格高度差求。
    // 原实现每个像素要 5 次 heightAt（中心 + 东西南北各 16m），全屏 8 万像素就是 40 万次插值 —— 单次重绘 ~35ms 全耗在这。
    // 改成 1 次 heightAt/像素 + 邻格差，法线视觉强度按格子实际米数换算，效果等价。
    const hs = new Float32Array(gw * gh);
    const ok = new Uint8Array(gw * gh);
    const edgeCache = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        const wx = this.frame.minX + ((gx + 0.5) * step - view.x) / view.k;
        const wz = this.frame.minZ + ((gy + 0.5) * step - view.y) / view.k;
        const edge = Math.min(wx - gb.minX, gb.maxX - wx, wz - gb.minZ, gb.maxZ - wz);
        hs[i] = this.geo.heightAt(wx, wz);
        if (edge <= 0) continue;
        if (opts.worldClip && !intersect({ minX: wx, maxX: wx, minZ: wz, maxZ: wz }, opts.worldClip)) continue;
        if (hs[i] < 18) continue;
        ok[i] = 1;
        edgeCache[i] = edge;
      }
    }
    const cellM = step / Math.max(1e-6, view.k);
    const shadeK = 0.055 * (cellM / 16);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        if (!ok[i]) continue;
        const h = hs[i];
        const l = gx > 0 && ok[i - 1] ? hs[i - 1] : h;
        const r = gx < gw - 1 && ok[i + 1] ? hs[i + 1] : h;
        const u = gy > 0 && ok[i - gw] ? hs[i - gw] : h;
        const d = gy < gh - 1 && ok[i + gw] ? hs[i + gw] : h;
        const shade = clamp((l - r + (u - d)) * shadeK, -1, 1);
        const tint = clamp((h - 20) / 110, 0, 1);
        const bright = clamp(1 + shade * 0.30, 0.65, 1.35);
        const fade = clamp(edgeCache[i] / 700, 0, 1);
        const alpha = (dark ? 0.30 : 0.34) * (0.55 + 0.45 * tint) * fade;
        const o = i * 4;
        data[o] = Math.min(255, base[0] * bright);
        data[o + 1] = Math.min(255, base[1] * bright);
        data[o + 2] = Math.min(255, base[2] * bright);
        data[o + 3] = Math.round(alpha * 255);
      }
    }
    rctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(rc, 0, 0, W, H);
    ctx.restore();
  }

  private drawRail(ctx: CanvasRenderingContext2D, view: View, opts: RenderOptions) {
    const p = this.p;
    for (const f of this.rails) {
      if (!this.visible(f.b, view, opts)) continue;
      const type =
        f.r.t ??
        (f.r.k === 'light_rail' || f.r.k === 'subway' || f.r.k === 'tram' ? f.r.k : 'normal');
      const style = RAIL_STYLES[type] ?? RAIL_STYLES.normal;
      if (style.minK && view.k < style.minK) continue;
      const s = clamp(view.k * 34, 0.78, 1.55);
      if (style.dash) ctx.setLineDash(style.dash.map((n) => n * s));
      ctx.strokeStyle = p[style.edge];
      ctx.lineWidth = style.width * s + 1.15;
      this.line(ctx, f.r.p, view);
      ctx.stroke();
      ctx.strokeStyle = p[style.color];
      ctx.lineWidth = style.width * s;
      this.line(ctx, f.r.p, view);
      ctx.stroke();
      if (style.dash) ctx.setLineDash([]);
    }
  }

  private drawBuildings(ctx: CanvasRenderingContext2D, view: View, opts: RenderOptions) {
    if (view.k < 0.055) return;
    const p = this.p;
    for (const f of this.buildings) {
      if (!this.visible(f.bb, view, opts)) continue;
      this.drawPolygon(ctx, f.b.p, view, p.building, p.buildingEdge, 0.45);
    }
  }

  private drawRoads(ctx: CanvasRenderingContext2D, view: View, opts: RenderOptions) {
    const p = this.p;
    const ref = 0.026;
    const widthScale = clamp(Math.pow(view.k / ref, 0.28), 0.72, 2.05);
    for (const key of ROAD_ORDER) {
      const features = this.roads.get(key);
      if (!features) continue;
      const style = ROAD_STYLES[key];
      if (!style) continue;
      if (style.minK && view.k < style.minK) continue;
      const width = Math.max(0.35, style.w * widthScale);
      if (style.dash) {
        this.drawRoadLayer(ctx, key, view, opts, p[style.key], width, style.dash);
      } else {
        // 全图视图（k<0.012）不画 casing：2km 宽的画面里 1px 的描边看不出来，
        // 但它是每层多一次 stroke、全图重绘多 ~12ms 的纯开销。
        if (style.casing !== false && width > 0.7 && view.k >= 0.012) {
          this.drawRoadLayer(ctx, key, view, opts, p.casing, width + clamp(width * 0.55, 0.7, 2.6));
        }
        this.drawRoadLayer(ctx, key, view, opts, p[style.key], width);
      }
    }
  }

  private drawBoundaries(ctx: CanvasRenderingContext2D, view: View) {
    const p = this.p;
    for (const d of this.geo.world.districts ?? []) {
      ctx.beginPath();
      for (const ring of d.rings) {
        if (ring.length < 3) continue;
        ctx.moveTo(view.x + (ring[0][0] - this.frame.minX) * view.k, view.y + (ring[0][1] - this.frame.minZ) * view.k);
        for (let i = 1; i < ring.length; i++) {
          ctx.lineTo(view.x + (ring[i][0] - this.frame.minX) * view.k, view.y + (ring[i][1] - this.frame.minZ) * view.k);
        }
        ctx.closePath();
      }
      ctx.fillStyle = p.boundaryFill;
      ctx.fill('evenodd');
      ctx.strokeStyle = p.boundary;
      ctx.lineWidth = clamp(view.k * 22, 1.1, 2.1);
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, view: View, W: number, H: number, v: Vehicle) {
    const p = this.p;
    const big = view.k > 0.06;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 四套标签（行政区 / 手写地标 / 岛屿 / 路名）共用一块占位表：
    // 之前各画各的，"四会" 压 "四会城区"、"鼎湖山" 压 "鼎湖区"。
    // 顺序即优先级，被压住的后者直接不画。
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const reserve = (cx: number, cy: number, w: number, h: number) => {
      const x0 = cx - w / 2;
      const x1 = cx + w / 2;
      const y0 = cy - h / 2;
      const y1 = cy + h / 2;
      for (const r of placed) {
        if (x0 < r.x1 && x1 > r.x0 && y0 < r.y1 && y1 > r.y0) return false;
      }
      placed.push({ x0, y0, x1, y1 });
      return true;
    };

    for (const d of this.geo.world.districts ?? []) {
      const x = view.x + (d.center[0] - this.frame.minX) * view.k;
      let y = view.y + (d.center[1] - this.frame.minZ) * view.k;
      if (x < -80 || x > W + 80 || y < -50 || y > H + 50) continue;
      const px = view.x + (v.x - this.frame.minX) * view.k;
      const py = view.y + (v.z - this.frame.minZ) * view.k;
      let lx = x;
      if (Math.hypot(x - px, y - py) < 96) {
        lx -= big ? 66 : 54;
        y -= big ? 52 : 44;
      }
      ctx.font = `700 ${big ? 17 : 14}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      const lw = ctx.measureText(d.name).width;
      if (!reserve(lx, y + 6, lw + 6, big ? 38 : 32)) continue;
      ctx.lineWidth = 3;
      ctx.strokeStyle = p.halo;
      ctx.strokeText(d.name, lx, y);
      ctx.fillStyle = p.label;
      ctx.fillText(d.name, lx, y);
      const EN: Record<string, string> = {
        '端州区': 'DUANZHOU',
        '鼎湖区': 'DINGHU',
        '高要区': 'GAOYAO',
        '四会市': 'SIHUI',
      };
      const en = EN[d.name] || '';
      ctx.font = `600 ${big ? 8 : 7}px Bahnschrift, "Arial Narrow", sans-serif`;
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.halo;
      ctx.strokeText(en, lx, y + (big ? 17 : 14));
      ctx.fillStyle = p.labelSub;
      ctx.fillText(en, lx, y + (big ? 17 : 14));
    }

    const marks: [string, number, number, boolean][] = [
      ['七星岩', 112.478, 23.078, true],
      ['鼎湖山', 112.555, 23.175, true],
      ['肇庆东站', 112.61, 23.19, false],
      ['四会城区', 112.735, 23.33, false],
      ['高要南岸', 112.46, 23.028, false],
      ['金利', 112.78, 23.08, false],
      ['大沙', 112.795, 23.26, false],
      ['贞山', 112.70, 23.305, true],
      ['西江', 112.47, 23.025, true],
    ];
    ctx.font = `600 ${big ? 11 : 10}px "Microsoft YaHei", sans-serif`;
    for (const [name, lon, lat, isNature] of marks) {
      const [wx, wz] = projectLonLat(lon, lat);
      const x = view.x + (wx - this.frame.minX) * view.k;
      const y = view.y + (wz - this.frame.minZ) * view.k;
      if (x < -40 || y < -30 || x > W + 40 || y > H + 30) continue;
      const ty = y - (big ? 11 : 9);
      const tw = ctx.measureText(name).width;
      if (!reserve(x, ty, tw + 4, 14)) continue;
      ctx.beginPath();
      ctx.arc(x, y, big ? 3 : 2.4, 0, Math.PI * 2);
      ctx.fillStyle = isNature ? p.park : p.labelSub;
      ctx.fill();
      ctx.strokeStyle = p.halo;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = p.halo;
      ctx.strokeText(name, x, ty);
      ctx.fillStyle = p.labelSub;
      ctx.fillText(name, x, ty);
    }

    const majorIslands = new Set(['砚洲岛', '琴沙岛', '沙洲岛', '老鸦洲']);
    const showAllIslands = view.k >= 0.04;
    const islandSeen = new Set<string>();
    let islandCount = 0;
    ctx.font = `600 ${big ? 10 : 9}px "Microsoft YaHei", sans-serif`;
    for (const l of this.islandLabels) {
      if (islandCount >= 14) break;
      if (islandSeen.has(l.name)) continue;
      if (!showAllIslands && !majorIslands.has(l.name)) continue;
      const x = view.x + (l.x - this.frame.minX) * view.k;
      const y = view.y + (l.z - this.frame.minZ) * view.k;
      if (x < 16 || y < 16 || x > W - 16 || y > H - 16) continue;
      const tw = ctx.measureText(l.name).width;
      if (!reserve(x, y, tw + 4, 13)) continue;
      islandSeen.add(l.name);
      islandCount++;
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = p.halo;
      ctx.strokeText(l.name, x, y);
      ctx.fillStyle = p.label;
      ctx.fillText(l.name, x, y);
    }

    if (view.k < 0.068) return;
    const used = new Set<string>();
    let count = 0;
    ctx.font = `600 ${big ? 10.5 : 9.5}px "Microsoft YaHei", sans-serif`;
    for (const l of this.roadLabels) {
      if (count >= 26) break;
      if (used.has(l.name)) continue;
      const x = view.x + (l.x - this.frame.minX) * view.k;
      const y = view.y + (l.z - this.frame.minZ) * view.k;
      if (x < 20 || y < 20 || x > W - 20 || y > H - 20) continue;
      const tw = ctx.measureText(l.name).width;
      if (!reserve(x, y - 4, tw + 4, 13)) continue;
      used.add(l.name);
      count++;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(l.a);
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = p.halo;
      ctx.strokeText(l.name, 0, -4);
      ctx.fillStyle = p.labelSub;
      ctx.fillText(l.name, 0, -4);
      ctx.restore();
    }
  }

  private drawPlayer(ctx: CanvasRenderingContext2D, view: View, v: Vehicle) {
    const x = view.x + (v.x - this.frame.minX) * view.k;
    const y = view.y + (v.z - this.frame.minZ) * view.k;
    const s = clamp(view.k * 110, 9, 16);
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, s * 1.55, 0, Math.PI * 2);
    ctx.fillStyle = this.theme === 'dark' ? 'rgba(255,90,42,0.12)' : 'rgba(217,65,34,0.10)';
    ctx.fill();
    ctx.strokeStyle = this.theme === 'dark' ? 'rgba(255,157,61,0.38)' : 'rgba(184,86,24,0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.rotate(v.heading);
    ctx.fillStyle = this.p.player;
    ctx.shadowColor = this.p.playerGlow;
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.moveTo(0, -s);
    ctx.lineTo(s * 0.68, s * 0.78);
    ctx.lineTo(0, s * 0.38);
    ctx.lineTo(-s * 0.68, s * 0.78);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,255,255,0.82)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  private drawScale(ctx: CanvasRenderingContext2D, W: number, H: number, view: View) {
    const p = this.p;
    const target = clamp(W * 0.13, 80, 150);
    const raw = target / view.k;
    const pw = Math.pow(10, Math.floor(Math.log10(Math.max(1, raw))));
    const choices = [1, 2, 5, 10].map((n) => n * pw);
    let meters = choices[0];
    for (const m of choices) {
      if (m <= raw) meters = m;
    }
    const len = meters * view.k;
    const x = W - 28;
    const y = H - 26;
    ctx.strokeStyle = p.labelSub;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - len, y);
    ctx.lineTo(x, y);
    ctx.moveTo(x - len, y - 4);
    ctx.lineTo(x - len, y + 4);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.stroke();
    ctx.font = '600 9px Bahnschrift, "Arial Narrow", sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = p.labelSub;
    ctx.fillText(meters >= 1000 ? `${meters / 1000} km` : `${meters} m`, x, y - 7);
  }

  private drawCompass(ctx: CanvasRenderingContext2D, W: number, H: number) {
    const p = this.p;
    const x = W - 42;
    const y = H - 72;
    ctx.beginPath();
    ctx.arc(x, y, 15, 0, Math.PI * 2);
    ctx.fillStyle = this.theme === 'dark' ? 'rgba(8,11,16,0.66)' : 'rgba(255,253,247,0.68)';
    ctx.fill();
    ctx.strokeStyle = p.labelSub;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, y - 10);
    ctx.lineTo(x + 4, y + 3);
    ctx.lineTo(x, y + 1);
    ctx.lineTo(x - 4, y + 3);
    ctx.closePath();
    ctx.fillStyle = p.accent;
    ctx.fill();
    ctx.font = '700 8px Bahnschrift, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = p.label;
    ctx.fillText('N', x, y + 10);
  }

  private renderWorld(ctx: CanvasRenderingContext2D, W: number, H: number, view: View, v: Vehicle, opts: RenderOptions) {
    const p = this.p;
    this.viewW = W;
    this.viewH = H;
    if (opts.background !== false) {
      ctx.fillStyle = p.bg;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = p.land;
      ctx.fillRect(0, 0, W, H);
    }
    this.drawTerrain(ctx, view, opts);
    this.drawRail(ctx, view, opts);
    this.drawBuildings(ctx, view, opts);
    this.drawRoads(ctx, view, opts);
    this.drawBoundaries(ctx, view);
    if (opts.labels !== false) this.drawLabels(ctx, view, W, H, v);
    if (opts.player !== false) this.drawPlayer(ctx, view, v);
    if (opts.chrome !== false) {
      this.drawScale(ctx, W, H, view);
      this.drawCompass(ctx, W, H);
    }
  }

  private attach(canvas: HTMLCanvasElement, kind: 'big' | 'pause') {
    if (canvas.dataset.mapBound === '1') return;
    canvas.dataset.mapBound = '1';
    canvas.style.cursor = 'grab';
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const view = kind === 'big' ? this.bigView : this.pauseView;
        if (!view.k) return;
        const r = canvas.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        const k = clamp(view.k * Math.exp(-e.deltaY * 0.00135), 0.006, 1.3);
        view.x = x - (x - view.x) * (k / view.k);
        view.y = y - (y - view.y) * (k / view.k);
        view.k = k;
        this.redraw(kind);
      },
      { passive: false }
    );
    canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.dragMoved = false;
      this.dragX = e.clientX;
      this.dragY = e.clientY;
      this.dragCanvas = canvas;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging || this.dragCanvas !== canvas) return;
      const view = kind === 'big' ? this.bigView : this.pauseView;
      view.x += e.clientX - this.dragX;
      view.y += e.clientY - this.dragY;
      if (Math.abs(e.clientX - this.dragX) + Math.abs(e.clientY - this.dragY) > 3) this.dragMoved = true;
      this.dragX = e.clientX;
      this.dragY = e.clientY;
      this.redraw(kind);
    });
    const end = (e: PointerEvent) => {
      this.dragging = false;
      this.dragCanvas = undefined;
      canvas.style.cursor = this.pickEnabled && kind === 'big' ? 'crosshair' : 'grab';
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* noop */
      }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('click', (e) => {
      if (kind !== 'big' || !this.pickEnabled || this.dragMoved) return;
      const [x, z] = this.pickWorld(canvas, e.clientX, e.clientY);
      this.onPick?.(x, z);
    });
    canvas.addEventListener('dblclick', (e) => {
      if (this.pickEnabled && kind === 'big') return;
      const view = kind === 'big' ? this.bigView : this.pauseView;
      if (!view.k) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const k = clamp(view.k * 1.8, 0.006, 1.3);
      view.x = x - (x - view.x) * (k / view.k);
      view.y = y - (y - view.y) * (k / view.k);
      view.k = k;
      this.redraw(kind);
    });
  }

  private redrawTick: number | null = null;
  private pendingKind: 'big' | 'pause' | null = null;

  /** 合并同一帧内的多次重绘请求：拖动时 pointermove 会高频触发，直接重绘会卡死主线程。 */
  private redraw(kind: 'big' | 'pause') {
    this.pendingKind = kind;
    if (this.redrawTick != null) return;
    this.redrawTick = requestAnimationFrame(() => {
      this.redrawTick = null;
      const k = this.pendingKind;
      this.pendingKind = null;
      if (k === 'big' && this.bigCanvas && this.lastV) this.drawBig(this.bigCanvas, this.lastV, false);
      if (k === 'pause' && this.pauseCanvas && this.lastV) this.drawPause(this.pauseCanvas, this.lastV, false);
    });
  }

  refresh() {
    if (this.bigCanvas && this.lastV) this.drawBig(this.bigCanvas, this.lastV, false);
    if (this.pauseCanvas && this.lastV) this.drawPause(this.pauseCanvas, this.lastV, false);
  }

  zoomBy(f: number) {
    if (!this.bigCanvas || !this.bigView.k) return;
    const r = this.bigCanvas.getBoundingClientRect();
    const view = this.bigView;
    const x = r.width / 2;
    const y = r.height / 2;
    const k = clamp(view.k * f, 0.006, 1.3);
    view.x = x - (x - view.x) * (k / view.k);
    view.y = y - (y - view.y) * (k / view.k);
    view.k = k;
    this.redraw('big');
  }

  zoomPauseBy(f: number) {
    if (!this.pauseCanvas || !this.pauseView.k) return;
    const r = this.pauseCanvas.getBoundingClientRect();
    const shell = document.querySelector('.pause-shell') as HTMLElement | null;
    const left = shell && window.innerWidth > 860 ? shell.getBoundingClientRect().right - r.left : 0;
    const view = this.pauseView;
    const x = left + (r.width - left) / 2;
    const y = r.height / 2;
    const k = clamp(view.k * f, 0.006, 1.3);
    view.x = x - (x - view.x) * (k / view.k);
    view.y = y - (y - view.y) * (k / view.k);
    view.k = k;
    this.redraw('pause');
  }

  resetView() {
    this.bigView.k = 0;
  }

  resetPauseView() {
    this.pauseView.k = 0;
  }

  /** 屏幕坐标 → 世界坐标（大图当前视图）。 */
  pickWorld(canvas: HTMLCanvasElement, clientX: number, clientY: number): [number, number] {
    const r = canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    const view = this.bigView;
    return [this.frame.minX + (x - view.x) / view.k, this.frame.minZ + (y - view.y) / view.k];
  }

  setPickMode(on: boolean, onPick?: (x: number, z: number) => void) {
    this.pickEnabled = on;
    this.onPick = on ? onPick : undefined;
    if (this.bigCanvas) this.bigCanvas.style.cursor = on ? 'crosshair' : 'grab';
  }

  drawBig(canvas: HTMLCanvasElement, v: Vehicle, reset = false) {
    this.attach(canvas, 'big');
    this.bigCanvas = canvas;
    this.lastV = v;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const { ctx, W, H } = this.prepare(canvas);
    const key = `${W}x${H}`;
    if (reset || !this.bigView.k || this.bigSize !== key) {
      this.bigView = this.containView(W, H, { l: 28, r: 28, t: 28, b: 54 });
      this.bigSize = key;
    }
    this.renderWorld(ctx, W, H, this.bigView, v, { labels: true, player: true, chrome: true });
  }

  drawPause(canvas: HTMLCanvasElement, v: Vehicle, reset = false) {
    this.attach(canvas, 'pause');
    this.pauseCanvas = canvas;
    this.lastV = v;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const { ctx, W, H } = this.prepare(canvas);
    const key = `${W}x${H}`;
    const shell = document.querySelector('.pause-shell') as HTMLElement | null;
    let left = 0;
    if (shell && window.innerWidth > 860) {
      const sr = shell.getBoundingClientRect();
      const cr = canvas.getBoundingClientRect();
      left = Math.max(0, sr.right - cr.left);
    }
    if (reset || !this.pauseView.k || this.pauseSize !== key) {
      this.pauseView = this.containView(W, H, { l: left + 22, r: 22, t: 46, b: 58 });
      this.pauseSize = key;
    }
    this.renderWorld(ctx, W, H, this.pauseView, v, { labels: true, player: true, chrome: true });
  }

  /**
   * 指北针：**圆心压在小地图内框那条线上绕圈**（GTA 风格），圆盘位置 = 世界北在屏幕上的方向。
   *
   * 轨道是「从车心射一条方向的射线，与内框的圆角矩形求交」——
   * 不是椭圆（椭圆在四个角会往里缩），也不是直角矩形（角上圆心会离那条线 4px）。
   * 直边段圆心严格落在 `pad` 那条线上，角上沿 `rc` 的圆弧过渡，整圈都咬线。
   *
   * `pad = 18`：CSS `.minimap-ring` 的 `inset: 10px`，按显示宽 200px → canvas 360px
   * 换算（×1.8）得来。圆盘 `R = 17 < pad`，所以直边上圆盘外沿距 canvas 边框 1px，
   * 角上最远点距 CSS 圆角圆心 42.2px < 43.2px——两头都不会被 `overflow:hidden` 切掉。
   *
   * 注意语义：**圆盘在哪 = 世界北在哪个方向**。车头正朝北时它才在正上方；
   * 朝东北 17° 时它会在左上 17° 的位置 —— 这是对的，不是 bug。
   */
  private drawNorthMark(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    cx: number,
    cy: number,
    a: number,
  ) {
    const R = 17;
    // 圆心轨道就是内框那条线本身，不再往外偏移 R
    const pad = 18;
    // 内框的圆角：CSS 24px（外框）− 10px（inset）= 14px，换算到 canvas 是 25.2
    const rc = 25.2;
    const dx = Math.sin(a);
    const dy = -Math.cos(a);

    // ① 先与直边矩形 x∈[pad, W-pad]、y∈[pad, H-pad] 求交
    const tx = dx > 1e-6 ? (W - pad - cx) / dx : dx < -1e-6 ? (pad - cx) / dx : Infinity;
    const ty = dy > 1e-6 ? (H - pad - cy) / dy : dy < -1e-6 ? (pad - cy) / dy : Infinity;
    const t = Math.min(Math.abs(tx), Math.abs(ty));
    let nx = cx + dx * t;
    let ny = cy + dy * t;

    // ② 交点落在角区域里 → 改成与那个角的圆弧求交，圆心才会贴着圆角走
    const left = nx < pad + rc;
    const right = nx > W - pad - rc;
    const top = ny < pad + rc;
    const bottom = ny > H - pad - rc;
    if ((left || right) && (top || bottom)) {
      const kx = left ? pad + rc : W - pad - rc;
      const ky = top ? pad + rc : H - pad - rc;
      const ox = cx - kx;
      const oy = cy - ky;
      const b = ox * dx + oy * dy;
      const disc = b * b - (ox * ox + oy * oy - rc * rc);
      if (disc > 0) {
        const t2 = -b + Math.sqrt(disc); // 取较远的那个交点（车心永远在圆外）
        nx = cx + dx * t2;
        ny = cy + dy * t2;
      }
    }

    ctx.save();
    // 圆盘必须一眼看出是「控件」而不是地图上的一个地名：实底 + accent 描边 + 投影浮起。
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 9;
    ctx.beginPath();
    ctx.arc(nx, ny, R, 0, Math.PI * 2);
    ctx.fillStyle = this.theme === 'dark' ? 'rgba(9,10,14,0.95)' : 'rgba(252,250,245,0.97)';
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = this.p.accent;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 盘内一个朝外的短针，强化「这是方向标」而不是一个字
    ctx.beginPath();
    ctx.moveTo(nx + Math.sin(a) * (R - 2), ny - Math.cos(a) * (R - 2));
    ctx.lineTo(nx + Math.sin(a + 2.4) * (R - 8), ny - Math.cos(a + 2.4) * (R - 8));
    ctx.lineTo(nx + Math.sin(a - 2.4) * (R - 8), ny - Math.cos(a - 2.4) * (R - 8));
    ctx.closePath();
    ctx.fillStyle = this.p.accent;
    ctx.globalAlpha = 0.3;
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.fillStyle = this.p.accent;
    ctx.font = '700 16px Bahnschrift, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 1.5);
    ctx.restore();
  }

  drawMinimap(canvas: HTMLCanvasElement, v: Vehicle, rotate: boolean) {
    const W = canvas.width;
    const H = canvas.height;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 圆角由 CSS 的 .minimap-wrap（border-radius + overflow:hidden）负责，
    // canvas 只铺满矩形，避免两层圆角半径不一致在四角露出缝隙。
    ctx.fillStyle = this.p.bg;
    ctx.fillRect(0, 0, W, H);

    // 缩放随车速动态：慢速贴近看细节，高速拉远看前方；指数平滑避免抽动。
    // 基准 0.60 px/m = 静止时横向约 600m、车心到顶约 418m —— 城市里能看到 4~5 个路口，
    // 再小（如 0.27）会把整个区缩进一张图，路口全挤成一根线，反而看不清走哪条道。
    const speed = Math.abs(v.speedKmh);
    const kTarget = (0.6 * (W / 360)) / (1 + Math.min(80, speed) * 0.012);
    if (!this.miniK) this.miniK = kTarget;
    const jumped =
      Number.isFinite(this.miniLastX) && Math.hypot(v.x - this.miniLastX, v.z - this.miniLastZ) > 260;
    this.miniK = jumped ? kTarget : this.miniK + (kTarget - this.miniK) * 0.14;
    this.miniLastX = v.x;
    this.miniLastZ = v.z;
    const k = this.miniK;

    // 车心：横向正中，纵向偏下（MINI_ANCHOR_Y），让车头方向多占一截视野
    const cx = W / 2;
    const cy = H * MINI_ANCHOR_Y;

    const view: View = {
      k,
      x: cx - (v.x - this.frame.minX) * k,
      y: cy - (v.z - this.frame.minZ) * k,
    };
    const radius = (Math.hypot(W, H) / 2 / k) * 1.05;
    const clip: Bounds = { minX: v.x - radius, maxX: v.x + radius, minZ: v.z - radius, maxZ: v.z + radius };

    ctx.save();
    if (rotate) {
      ctx.translate(cx, cy);
      ctx.rotate(-v.heading);
      ctx.translate(-cx, -cy);
    }
    this.renderWorld(ctx, W, H, view, v, {
      background: false,
      minimap: true,
      labels: false,
      player: false,
      chrome: false,
      worldClip: clip,
    });

    ctx.restore();

    // 玩家箭头（不再画视野扇形：扇形会盖住前方路网，正是驾驶时最需要看清的地方）
    // 尺寸按画布宽度等比，约占总宽 6%（显示后 12×16px）：再小在深色路网上就只剩一个红点。
    const s = W / 360;
    ctx.save();
    ctx.translate(cx, cy);
    if (!rotate) ctx.rotate(v.heading);
    ctx.fillStyle = this.p.player;
    ctx.shadowColor = this.p.playerGlow;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(0, -17 * s);
    ctx.lineTo(11 * s, 12.5 * s);
    ctx.lineTo(0, 6.5 * s);
    ctx.lineTo(-11 * s, 12.5 * s);
    ctx.closePath();
    ctx.fill();
    // 深色描边：去掉扇形后箭头要自己撑起辨识度，压在深色路网上也看得清
    ctx.shadowBlur = 0;
    ctx.strokeStyle = this.theme === 'dark' ? 'rgba(8,9,12,0.8)' : 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    // 指北针：沿边框内侧绕圈，位置 = 世界北在屏幕上的方向
    this.drawNorthMark(ctx, W, H, cx, cy, rotate ? -v.heading : 0);
  }
}
