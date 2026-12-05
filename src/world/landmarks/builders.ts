import { C, C3, LandmarkGeo, Site, Solid, terrace } from './kit';
import { buildDinghuPaifang } from './dinghu-paifang';

/**
 * 肇庆四区县的真实地标。坐标一律 WGS84。
 *
 * 设计原则（2026-12 版本）：
 * 1. 形制优先于雕花：塔的层数/收分、牌坊的开间/叠檐、殿宇的台基—柱网—举折屋面，
 *    这些决定"像不像"，细部只做瓦垄、斗拱、栏杆、券脸、门窗这类能读出尺度的构件。
 * 2. 每座地标都按"正面 +Z"建造；世界模式用真实经纬度与地形高度，
 *    展厅模式（Site.gallery）用扁平地面 + 同一套 builder，两边不会漂移。
 * 3. 材质分两个桶：石/木为哑光，琉璃瓦/金饰/玻璃为高光。
 */

type C3T = C3;

const M_LON = 102432.6036875;
const M_LAT = 110540;

export function lonLatToXZ(lon: number, lat: number): [number, number] {
  return [(lon - 112.5) * M_LON, -(lat - 23.05) * M_LAT];
}

export const P = {
  chongxi: lonLatToXZ(112.47778, 23.04722),
  yuejiang: lonLatToXZ(112.46667, 23.04722),
  qixing: lonLatToXZ(112.4643, 23.0572),
  wenchang: lonLatToXZ(112.4675, 23.0479),
  liqiao: [-4830, 20] as [number, number],
  piyun: [-4520, -200] as [number, number],
  meian: [-5860, -640] as [number, number],
  baogong: [-7210, 305] as [number, number],
  dinghu: [6765.6, -12132.8] as [number, number],
  qingyun: lonLatToXZ(112.552437, 23.174957),
  liuzu: lonLatToXZ(112.6491, 23.3227),
  east: lonLatToXZ(112.657667, 23.216528),
  dinghudong: lonLatToXZ(112.65417, 23.21583),
  zhaoqing: lonLatToXZ(112.44444, 23.08444),
  dinghushan: lonLatToXZ(112.54750694, 23.15536500),
  yjBridge: lonLatToXZ(112.4686, 23.0392),
  xjBridge: lonLatToXZ(112.4375, 23.0358),
  wenming: lonLatToXZ(112.4586, 23.0311),
  ngBridge: lonLatToXZ(112.402, 23.065),
  jinma: lonLatToXZ(112.72, 23.17),
  jiangzhao: lonLatToXZ(112.63, 23.1),
};

/** 地标占地范围：Buildings 不再补建程序化街区。 */
export const LANDMARK_KEEPOUT: { x: number; z: number; r: number }[] = [
  { x: P.chongxi[0], z: P.chongxi[1], r: 46 },
  { x: P.yuejiang[0], z: P.yuejiang[1], r: 66 },
  { x: P.qixing[0], z: P.qixing[1], r: 48 },
  { x: P.wenchang[0], z: P.wenchang[1], r: 26 },
  { x: P.liqiao[0], z: P.liqiao[1], r: 40 },
  { x: P.piyun[0], z: P.piyun[1], r: 34 },
  { x: P.meian[0], z: P.meian[1], r: 56 },
  { x: P.baogong[0], z: P.baogong[1], r: 56 },
  { x: P.dinghu[0], z: P.dinghu[1], r: 46 },
  { x: P.qingyun[0], z: P.qingyun[1], r: 80 },
  { x: P.liuzu[0], z: P.liuzu[1], r: 95 },
  { x: P.east[0], z: P.east[1], r: 140 },
  { x: -4500, z: 20, r: 60 },
  { x: -4200, z: 20, r: 60 },
  { x: -5000, z: -90, r: 60 },
  { x: -3900, z: -90, r: 60 },
  { x: -4500, z: -200, r: 60 },
];

export const WALL_ROADS = ['宋城一路', '宋城二路', '城中路', '康乐南路', '睦民路', '正东路'];

/* --------------------------------- 构件 --------------------------------- */

/** 带前廊、格子门窗、斗拱与举折屋面的殿宇。 */
function hall(
  s: Site,
  x: number,
  z: number,
  y: number,
  w: number,
  d: number,
  h: number,
  opts: {
    wall?: C3T;
    roof?: C3T;
    tileRows?: number;
    columns?: boolean;
    plaque?: string;
    plaqueY?: number;
    steps?: boolean;
  } = {}
) {
  const wall = opts.wall ?? C.red;
  const roof = opts.roof ?? C.tile;
  const base = y;
  // 台明
  s.b.box(x, base - 0.35, z, w + 2.4, 0.35, d + 2.4, C.stone);
  // 墙身
  s.b.box(x, base, z, w, h, d, wall);
  s.b.box(x, base + h - 0.42, z, w + 0.12, 0.42, d + 0.12, C.plaster);
  // 正面檐柱
  if (opts.columns !== false) {
    const n = Math.max(2, Math.round(w / 3.8));
    for (let i = 0; i <= n; i++) {
      const px = x - w / 2 + 0.7 + ((w - 1.4) * i) / n;
      s.b.box(px, base, z + d / 2 + 0.55, 0.46, 0.35, 0.46, C.stoneDark);
      s.b.prism(px, base + 0.35, z + d / 2 + 0.55, 0.185, h, C.redColumn, 14, 0.165);
    }
    // 额枋
    s.b.box(x, base + h - 1.0, z + d / 2 + 0.55, w + 0.7, 0.75, 0.36, C.blueDeep);
    s.b.box(x, base + h - 0.3, z + d / 2 + 0.55, w + 0.9, 0.18, 0.42, C.gold);
  }
  // 门窗
  if (w > 10) {
    s.b.doorPanel(x, base, z + d / 2 + 0.06, Math.min(3.6, w * 0.24), Math.min(h - 1.2, 3.8), C.redDark);
    for (const sx of [-1, 1]) {
      s.b.latticeWindow(x + sx * Math.min(w * 0.28, 4.6), base + 0.7, z + d / 2 + 0.06, 2.4, 2.2, C.wood, C.woodDark);
    }
  }
  // 斗拱 + 屋面
  if (w > 9) s.b.dougongRect(x, base + h - 0.1, z, w + 1.8, d + 1.8, C.green, C.gold);
  const roofY = base + h + 0.35 + (w > 9 ? 0.3 : 0);
  s.b.roofGable(x, roofY, z, w + 3.2, d + 3.2, Math.max(3.0, d * 0.56), roof, {
    tiles: opts.tileRows ?? (w > 14 ? 0.62 : 0),
    upturn: Math.min(1.6, w * 0.05),
    gableWall: wall,
    ridgeColor: roof === C.tile ? C.tileDark : C.tileWarm,
  });
  if (opts.steps !== false) s.b.stairs(x, base, z + d / 2 + 1.2, Math.min(w * 0.5, 12), 3, 0.16, 0.42, C.stone, 1);
  if (opts.plaque) {
    s.plaques.push({
      text: opts.plaque,
      x,
      y: base + h - 0.6,
      z: z + d / 2 + 1.02,
      w: Math.min(4.2, w * 0.34),
      h: 1.1,
      bg: '#1a2a3c',
      fg: '#efd9a4',
    });
  }
}

/** 两坡屋面 + 柱廊的简易廊房。 */
function wing(
  s: Site,
  x: number,
  z: number,
  y: number,
  w: number,
  d: number,
  h: number,
  opts: { wall?: C3T; roof?: C3T; winFrame?: C3T; face?: 1 | -1 } = {}
) {
  const wall = opts.wall ?? C.red;
  const roof = opts.roof ?? C.tile;
  s.b.box(x, y - 0.25, z, w + 1.6, 0.25, d + 1.6, C.stone);
  s.b.box(x, y, z, w, h, d, wall);
  s.b.box(x, y + h - 0.35, z, w + 0.1, 0.35, d + 0.1, C.plaster);
  s.b.roofGable(x, y + h + 0.15, z, w + 2.2, d + 2.2, Math.max(2.2, w * 0.5), roof, {
    gableWall: wall,
    upturn: 0.5,
    tiles: 0.6,
  });
  const face = opts.face ?? 1;
  const fx = x + face * (w / 2 + 0.05);
  // 正对院子的那面：三扇朱红隔扇 + 两侧格子窗（厢房实景就是这么开的）
  const doorW = Math.min(4.6, d * 0.44);
  const doorH = Math.min(h - 0.7, 3.2);
  s.b.box(fx, y + 0.02, z, 0.1, doorH, doorW, C.redColumn);
  for (let i = 0; i <= 3; i++) {
    s.b.box(fx + face * 0.035, y + 0.02, z - doorW / 2 + (doorW / 3) * i, 0.06, doorH, 0.07, C.redDark);
  }
  s.b.box(fx, y + 0.02, z, 0.16, 0.06, doorW + 0.16, C.stoneDark);
  s.b.box(fx, y + doorH, z, 0.16, 0.12, doorW + 0.16, C.redDark);
  for (const pz of [z - d * 0.36, z + d * 0.36]) {
    s.b.latticeWindow(fx, y + 0.8, pz, 1.9, 1.7, opts.winFrame ?? C.wood, C.woodDark);
  }
}

/* ------------------------------- 单体地标 ------------------------------- */

/** 崇禧塔：八角九层楼阁式砖塔，总高 57.5m，塔身朱红、每层白色腰线。 */
function buildChongxi(s: Site) {
  const [x, z] = P.chongxi;
  const y = terrace(s, x, z, s.gallery ? 23 : 30, s.gallery ? 23 : 30, 12, { maxH: 0.9, pave: true });
  s.b.prism(x, y, z, 8.8, 0.5, C.stone, 8);
  s.b.prism(x, y + 0.5, z, 8.1, 0.75, C.stoneDark, 8);
  s.b.railingRing(x, y + 0.5, z, 8.45, 8, 0.85, C.stone);
  let yy = y + 1.25;
  const sides = 8;
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const r = 6.2 - 2.7 * t;
    const h = 5.2 - 2.0 * t;
    // 石色须弥座（只留一道，别再叠顶腰线）
    s.b.prism(x, yy, z, r + 0.22, 0.5, C.stone, sides);
    // 白灰塔身：实景是"白塔身 + 红棕腰带"，不是整塔通红
    s.b.prism(x, yy + 0.5, z, r, h - 0.5, C.towerWhite, sides);
    // 上下两道红棕腰带（照片里每层最醒目的横向色带）
    s.b.prism(x, yy + 0.5, z, r + 0.035, 0.34, C.trimRed, sides);
    s.b.prism(x, yy + h - 1.02, z, r + 0.035, 0.5, C.trimRed, sides);
    // 八角倚柱
    for (let k = 0; k < sides; k++) {
      const a = ((k + 0.5) / sides) * Math.PI * 2;
      s.b.prism(x + Math.cos(a) * (r - 0.06), yy + 0.84, z + Math.sin(a) * (r - 0.06), 0.24, h - 1.16, C.trimRed, 4);
    }
    // 四个正面的券门 / 假门：红棕门套 + 深色门洞
    const apo = r * Math.cos(Math.PI / sides);
    const dh = Math.min(2.5, h - 1.0);
    for (let k = 0; k < 4; k++) {
      const a = ((k + 0.5) / 4) * Math.PI * 2;
      const px = x + Math.cos(a) * (apo + 0.04);
      const pz = z + Math.sin(a) * (apo + 0.04);
      const yaw = a + Math.PI / 2;
      s.b.boxRot(px, yy + 0.84, pz, 1.62, dh + 0.16, 0.14, C.trimRed, yaw);
      s.b.boxRot(px, yy + 0.92, pz + 0, 1.3, dh - 0.1, 0.1, C.woodDark, yaw);
      s.b.boxRot(px, yy + 0.84, pz, 1.9, 0.18, 0.24, C.stone, yaw);
    }
    // 白色平座带：崇禧塔"红身白腰"的辨识度全靠这条，别删
    s.b.prism(x, yy + h - 0.42, z, r + 0.42, 0.42, C.stone, sides);
    // 平座栏杆（白石栏板）
    s.b.railingRing(x, yy + h, z, r + 0.56, sides, 0.66, C.stone);
    // 斗拱在 57m 高的塔上读不出形，反而会在檐口撒一圈金点，索性不做
    // 腰檐（贴着塔身出檐，不要做成大盘子）
    s.b.eaveRing(x, yy + h, z, r + 0.45, r + 1.62, 0.8, sides, C.tileSlate, {
      upturn: 0.58,
      tiles: 0.4,
    });
    yy += h + 0.72;
  }
  // 塔顶
  s.b.eaveRing(x, yy, z, 3.1, 4.0, 0.72, sides, C.tileSlate, { upturn: 0.46, tiles: 0.4 });
  s.b.roofPyramid(x, yy + 0.35, z, 4.0, 4.6, sides, C.tileSlate, { tiles: 0.4, upturn: 0.35 });
  s.b.prism(x, yy + 4.9, z, 0.95, 1.1, C.gold, sides, 0.72);
  for (let k = 0; k < 3; k++) s.b.prism(x, yy + 6.0 + k * 0.42, z, 0.62 - k * 0.13, 0.1, C.goldBright, sides);
  s.b.prism(x, yy + 6.3, z, 0.32, 4.4, C.gold, sides, 0.06);
  s.b.prism(x, yy + 10.7, z, 0.15, 1.1, C.goldBright, sides);
}

/** 七星岩牌坊：四柱三门、三层七叠绿琉璃、朱红圆柱、彩画额枋。 */
function buildQixing(s: Site) {
  const [x, z] = P.qixing;
  const y = terrace(s, x, z, s.gallery ? 38 : 92, s.gallery ? 24 : 70, 26, {
    pave: true,
    trees: 0,
    maxH: 0.2,
    flush: true,
  });
  const W = 17.5;
  const colH = 6.9;
  const baseH = 1.0;
  const colX = [-W / 2 + 0.85, -2.9, 2.9, W / 2 - 0.85];
  for (const dx of colX) {
    // 花篮柱础：下枋 + 束腰 + 鼓墩
    s.b.box(x + dx, y, z, 1.08, 0.35, 1.08, C.stone);
    s.b.prism(x + dx, y + 0.35, z, 0.52, 0.34, C.stoneDark, 8, 0.38);
    s.b.prism(x + dx, y + 0.69, z, 0.64, 0.31, C.stone, 8, 0.5);
    // 朱红圆柱（16 面，轻微收分）
    s.b.prism(x + dx, y + baseH, z, 0.34, colH, C.redColumn, 16, 0.3);
    s.b.prism(x + dx, y + baseH + colH - 0.3, z, 0.375, 0.28, C.gold, 16, 0.345);
  }
  const beamY = y + baseH + colH;
  // 下层额枋：深蓝底 + 上下金线 + 彩画板
  s.b.box(x, beamY, z, W + 1.0, 1.05, 1.05, C.blueDeep);
  s.b.box(x, beamY + 0.05, z + 0.54, W + 0.7, 0.1, 0.06, C.gold);
  s.b.box(x, beamY + 0.9, z + 0.54, W + 0.7, 0.1, 0.06, C.gold);
  for (let i = 0; i < 11; i++) {
    const px = x - W / 2 + 1.1 + i * ((W - 2.2) / 10);
    // 小金团花，别做成蓝绿棋盘
    s.b.box(px, beamY + 0.48, z + 0.56, 0.22, 0.22, 0.05, C.gold);
    s.b.box(px, beamY + 0.48, z + 0.575, 0.1, 0.1, 0.03, C.greenGlazeDark);
  }
  // 上层彩画枋：三层叠色（压低彩度，别做成红绿蓝棋盘）
  s.b.box(x, beamY + 1.05, z, W + 0.4, 0.55, 0.9, C.redDark);
  s.b.box(x, beamY + 1.6, z, W + 0.2, 0.5, 0.82, C.blueDeep);
  s.b.box(x, beamY + 2.1, z, W, 0.42, 0.76, C.greenGlazeDark);
  // 三条白垫板把三层彩画隔开：实景是青绿彩画压在粉白地上，不是一整块深色板
  for (const [dy, dw] of [
    [1.06, W + 0.44],
    [1.61, W + 0.24],
    [2.11, W + 0.04],
  ] as const) {
    s.b.box(x, beamY + dy, z, dw, 0.075, 0.86, C.plaster);
  }
  // 枋心：每间一根朱红枋心，两端留青绿箍头
  for (const [cx0, cw] of [
    [-5.0, 4.4],
    [0, 4.4],
    [5.0, 4.4],
  ] as const) {
    s.b.box(x + cx0, beamY + 1.62, z + 0.42, cw, 0.34, 0.04, C.redColumn);
    s.b.box(x + cx0, beamY + 1.62, z + 0.44, cw - 0.5, 0.18, 0.03, C.gold);
  }
  for (let i = 0; i < 9; i++) {
    const px = x - W / 2 + 1.0 + i * ((W - 2.0) / 8);
    s.b.box(px, beamY + 1.16, z + 0.485, 0.14, 0.14, 0.03, C.gold);
    s.b.box(px, beamY + 1.7, z + 0.445, 0.14, 0.14, 0.03, C.gold);
    s.b.box(px, beamY + 2.16, z + 0.41, 0.14, 0.14, 0.03, C.gold);
  }
  // 雀替（柱头两侧的金绿托木）
  for (const dx of colX) {
    for (const sx of [-1, 1]) {
      s.b.boxRot(x + dx + sx * 0.62, beamY - 0.62, z + 0.15, 1.2, 0.62, 0.35, C.green, (sx * Math.PI) / 4);
      s.b.boxRot(x + dx + sx * 0.62, beamY - 0.66, z + 0.34, 0.9, 0.16, 0.2, C.gold, (sx * Math.PI) / 4);
    }
  }
  // 斗拱（收进下层檐口以内，别让金斗从瓦面上冒出来）
  s.b.dougongRect(x, beamY + 2.52, z, 9.2, 3.2, C.green, C.gold, 9);
  // 垫板：斗拱与屋面之间填实，避免一条黑影
  s.b.box(x, beamY + 2.72, z, 13.2, 0.2, 0.72, C.redDark);
  s.b.box(x, beamY + 2.7, z + 0.38, 13.0, 0.05, 0.04, C.gold);
  // 中门匾额
  s.plaques.push({
    text: '七星岩', x, y: beamY + 1.78, z: z + 0.62, w: 3.6, h: 1.0, bg: '#122238', fg: '#f3d58c',
  });
  // 三层七叠绿琉璃：重檐做法 —— 下层檐 + 围脊 + 上层主屋顶
  const roofY = beamY + 3.15;
  s.b.gloss = true;
  // 中间：下层檐
  s.b.roofHip(x, roofY, z, 8.8, 3.2, 0.95, C.greenGlaze, {
    ridge: 6.0, upturn: 0.07, tiles: 0.42, ridgeColor: C.greenGlazeDark, ornament: false, tileEnds: false, eave: C.goldTrim, eaveH: 0.12,
  });
  // 围脊彩画带：宽度要落在下层檐的正脊上，太宽会把下层屋面切成托盘
  s.b.box(x, roofY + 0.95, z, 6.2, 0.27, 2.6, C.blueDeep);
  s.b.box(x, roofY + 1.1, z + 1.32, 6.0, 0.08, 0.05, C.gold);
  // 上层主屋顶
  s.b.roofHip(x, roofY + 1.22, z, 8.0, 2.8, 1.45, C.greenGlaze, {
    ridge: 5.2, upturn: 0.09, tiles: 0.4, ridgeColor: C.greenGlazeDark, ornament: true, tileEnds: false, eave: C.goldTrim, eaveH: 0.12,
  });
  // 两侧：下层檐 + 短围脊 + 上层屋顶
  for (const sx of [-1, 1]) {
    s.b.roofHip(x + sx * 7.0, roofY - 0.22, z, 5.0, 2.9, 0.75, C.greenGlaze, {
      ridge: 3.0, upturn: 0.06, tiles: 0.4, ridgeColor: C.greenGlazeDark, ornament: false, tileEnds: false, eave: C.goldTrim, eaveH: 0.12,
    });
    s.b.box(x + sx * 6.85, roofY + 0.55, z, 2.9, 0.23, 2.2, C.blueDeep);
    s.b.roofHip(x + sx * 6.8, roofY + 0.78, z, 4.2, 2.5, 1.0, C.greenGlaze, {
      ridge: 2.2, upturn: 0.07, tiles: 0.36, ridgeColor: C.greenGlazeDark, ornament: false, tileEnds: false, eave: C.goldTrim, eaveH: 0.12,
    });
  }
  s.b.gloss = false;
  // 正脊宝珠 + 两端鳌鱼：七星岩牌坊的标志性剪影
  s.b.prism(x, roofY + 2.68, z, 0.36, 0.16, C.greenGlazeDark, 8, 0.1);
  s.b.prism(x, roofY + 2.8, z, 0.24, 0.46, C.gold, 8, 0.08);
  s.b.prism(x, roofY + 3.2, z, 0.1, 0.26, C.gold, 8, 0.04);
  s.b.chiwen(x - 2.6, roofY + 2.66, z, 0.7, C.greenGlazeDark);
  s.b.chiwen(x + 2.6, roofY + 2.66, z, 0.7, C.greenGlazeDark);
  s.b.stoneLion(x - 13.4, y, z + 2.2, 0.92, 0);
  s.b.stoneLion(x + 13.4, y, z + 2.2, 0.92, 0);
}

/** 肇庆站（端州·睦岗）：白色飘带 + 通高玻璃幕墙的现代站房，站名红字立在檐带上。 */
function buildZhaoqingStation(s: Site) {
  const [x, z] = P.zhaoqing;
  const y = terrace(s, x, z, s.gallery ? 196 : 206, s.gallery ? 92 : 96, 60, {
    maxH: 0.6,
    flush: true,
    steps: false,
  });
  const W = 168;
  const D = 30;
  const H = 19.4;
  // 台明
  s.b.box(x, y - 0.5, z, W + 8, 1.0, D + 10, C.stoneDark);
  s.b.box(x, y + 0.5, z, W + 2.4, 0.2, D + 2.4, C.stone);
  const base = y + 0.7;
  // 主体：白色盒体后退，正立面整体玻璃
  s.b.box(x, base, z - 1.6, W, H, D - 3.2, C.white);
  s.b.gloss = true;
  s.b.box(x, base + 0.9, z + D / 2 - 0.12, W - 2.6, 13.2, 0.3, C.glass);
  s.b.gloss = false;
  // 横梃（四道）
  for (const hy of [6.9, 10.4, 13.9]) {
    s.b.box(x, base + hy, z + D / 2 + 0.08, W - 2.4, 0.16, 0.3, C.white);
  }
  // 竖梃：2.2m 一根，直通上下
  const nv = Math.round(W / 3.0);
  for (let i = 0; i <= nv; i++) {
    const px = x - W / 2 + 1.3 + ((W - 2.6) * i) / nv;
    s.b.box(px, base + 0.9, z + D / 2 + 0.12, 0.13, 13.2, 0.32, C.white);
  }
  // 上部白色飘带 + 压顶
  s.b.box(x, base + 14.2, z, W + 1.6, 5.2, D + 1.6, C.white);
  // 挑出的檐口，给立面压出一道深阴影
  s.b.box(x, base + 19.4, z + 0.7, W + 3.2, 0.7, D + 3.4, C.white);
  s.b.box(x, base + 20.1, z + 0.7, W + 2.4, 0.3, D + 2.6, C.concrete);
  // 两端上翘的翼（实景两翼略高于中间）
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 2; k++) {
      s.b.box(
        x + sx * (W / 2 - 2.6 - k * 0.3),
        base + 19.42 + 0.5 * k,
        z,
        5.2 - 1.6 * k,
        0.5,
        D + 1.4,
        C.white
      );
    }
  }
  // 下部：通长雨棚 + 柱廊（实景入口是一整排细柱和一道薄檐）
  s.b.box(x, base + 6.6, z + D / 2 + 3.6, W - 6, 0.75, 7.4, C.white);
  s.b.box(x, base + 7.35, z + D / 2 + 3.6, W - 6, 0.16, 7.8, C.concrete);
  for (let px = -W / 2 + 8; px <= W / 2 - 8; px += 7.6) {
    s.b.box(x + px, base, z + D / 2 + 6.8, 0.62, 6.6, 0.62, C.white);
  }
  // 入口门斗（玻璃，退在雨棚下）
  s.b.gloss = true;
  s.b.box(x, base + 0.05, z + D / 2 + 0.2, 34, 4.6, 0.32, C.glassDark);
  s.b.gloss = false;
  s.b.box(x, base + 4.65, z + D / 2 + 0.3, 36, 0.5, 0.5, C.white);
  // 底层整面深色玻璃（柱廊后面是候车厅）
  s.b.gloss = true;
  s.b.box(x, base + 0.1, z + D / 2 - 0.2, W - 4, 3.8, 0.3, C.glassDark);
  s.b.gloss = false;
  // 站名：红字立在飘带上沿
  s.plaques.push({
    text: '肇 庆 站',
    x,
    y: base + 16.6,
    z: z + D / 2 + 1.15,
    w: 32,
    h: 5.0,
    bg: '#e6e3d6',
    fg: '#b3141a',
    border: 'none',
    font: '"Microsoft YaHei","PingFang SC","SimHei",sans-serif',
  });
  // 屋面设备与两侧白墙收口
  s.b.box(x - 46, base + 19.75, z - 4, 12, 1.6, 8, C.concrete);
  s.b.box(x + 52, base + 19.75, z - 6, 9, 1.3, 6, C.concrete);
  // 广场灯杆
  for (let i = -3; i <= 3; i++) {
    if (i === 0) continue;
    s.b.box(x + i * 22, y, z + D / 2 + 16, 0.28, 9.5, 0.28, C.tileDark);
    s.b.box(x + i * 22, y + 9.5, z + D / 2 + 16, 1.2, 0.22, 0.5, C.tileDark);
  }
}

/** 鼎湖山站（鼎湖·坑口）：白色长条站房，通长横窗带，站名红字立在女儿墙上。 */
function buildDinghushanStation(s: Site) {
  const [x, z] = P.dinghushan;
  const y = terrace(s, x, z, s.gallery ? 172 : 182, s.gallery ? 84 : 90, 60, {
    maxH: 0.5,
    flush: true,
    steps: false,
  });
  const W = 108;
  const D = 22;
  const H = 12.8;
  // 台明与站前平台
  s.b.box(x, y - 0.4, z, W + 8, 0.8, D + 9, C.stoneDark);
  s.b.box(x, y + 0.4, z, W + 2, 0.2, D + 2, C.stone);
  const base = y + 0.6;
  // 主体白盒
  s.b.box(x, base, z, W, H, D, C.white);
  // 上层通长横窗带（实景是连续玻璃带 + 细横梃）
  s.b.gloss = true;
  s.b.box(x, base + 7.0, z + D / 2 + 0.06, W - 2.0, 2.6, 0.24, C.glass);
  s.b.gloss = false;
  for (const hy of [7.0, 8.3, 9.6]) {
    s.b.box(x, base + hy, z + D / 2 + 0.18, W - 1.6, 0.14, 0.3, C.white);
  }
  const nw = Math.round(W / 2.4);
  for (let i = 0; i <= nw; i++) {
    s.b.box(x - W / 2 + 1.2 + ((W - 2.4) * i) / nw, base + 7.0, z + D / 2 + 0.2, 0.12, 2.6, 0.3, C.white);
  }
  // 女儿墙与压顶
  // 下层横窗带（实景上下两条连续玻璃带）
  s.b.gloss = true;
  s.b.box(x, base + 4.4, z + D / 2 + 0.06, W - 2.0, 1.6, 0.24, C.glassDark);
  s.b.gloss = false;
  for (let i = 0; i <= nw; i++) {
    s.b.box(x - W / 2 + 1.2 + ((W - 2.4) * i) / nw, base + 4.4, z + D / 2 + 0.18, 0.12, 1.6, 0.28, C.white);
  }
  s.b.box(x, base + 9.9, z, W + 1.2, 1.9, D + 1.2, C.white);
  s.b.box(x, base + 11.8, z, W + 2.0, 0.35, D + 2.0, C.concrete);
  // 底层：入口玻璃与雨棚
  s.b.gloss = true;
  s.b.box(x, base + 0.05, z + D / 2 + 0.1, 40, 4.4, 0.3, C.glass);
  s.b.gloss = false;
  for (let px = -20; px <= 20; px += 5) {
    s.b.box(x + px, base, z + D / 2 + 0.24, 0.16, 4.4, 0.28, C.white);
  }
  s.b.box(x, base + 4.6, z + D / 2 + 2.6, 46, 0.6, 5.4, C.white);
  for (let px = -20; px <= 20; px += 10) {
    s.b.box(x + px, base, z + D / 2 + 4.9, 0.5, 4.6, 0.5, C.white);
  }
  // 侧翼低体量（照片左侧有一截单层附属房）
  s.b.box(x - W / 2 - 11, base, z + 2, 22, 5.4, D - 4, C.white);
  s.b.box(x - W / 2 - 11, base + 5.4, z + 2, 22.8, 0.3, D - 3.2, C.concrete);
  // 站前斜向楼梯（照片里最醒目的斜跑）
  for (let i = 0; i < 10; i++) {
    s.b.box(x + 26 - i * 0.46, base + 0.05 + i * 0.34, z + D / 2 + 5.2 + i * 0.52, 6.4, 0.3, 0.56, C.concrete);
  }
  for (const sx of [-1, 1]) {
    s.b.box(x + 26 + sx * 3.1, base + 0.6, z + D / 2 + 8.0, 0.2, 3.6, 6.2, C.metalRoof);
  }
  // 站名红字
  s.plaques.push({
    text: '鼎 湖 山 站',
    x: x + 4,
    y: base + 11.0,
    z: z + D / 2 + 0.9,
    w: 34,
    h: 3.2,
    bg: '#f0efe8',
    fg: '#b3141a',
    border: 'none',
    font: '"Microsoft YaHei","PingFang SC","SimHei",sans-serif',
  });
  // 广场灯杆与绿化台
  for (let i = -2; i <= 2; i++) {
    if (i === 0) continue;
    s.b.box(x + i * 26, y, z + D / 2 + 15, 0.24, 8.6, 0.24, C.metalRoof);
    s.b.box(x + i * 26, y + 8.6, z + D / 2 + 15, 1.0, 0.2, 0.4, C.metalRoof);
  }
  s.b.box(x - 30, y, z + D / 2 + 12, 24, 0.5, 6, C.stone);
  s.b.box(x + 34, y, z + D / 2 + 12, 18, 0.5, 6, C.stone);
}

/**
 * 鼎湖山牌坊：六柱五间石牌楼，花岗岩、青灰筒瓦重檐，中央匾额"鼎湖山"。
 * 形制与细部在 dinghu-paifang.ts；这里只负责在世界里定位与定向。
 *
 * 世界朝向：牌坊面朝东进大道（方位 16.2°），因此局部 +Z 要转到该方向，
 * 结构再绕 -73.8°。台明与结构共用同一个 yaw，不再各转各的。
 */
function buildDinghu(s: Site) {
  const [x, z] = P.dinghu;
  buildDinghuPaifang(s, {
    x: s.gallery ? x : 6727.3,
    z: s.gallery ? z : -12143.9,
    yaw: s.gallery ? 0 : (-73.8 * Math.PI) / 180,
  });
}
/** 阅江楼：石头岗上的四合院式楼阁，北楼最高，南门次之。 */
function buildYuejiang(s: Site) {
  const [x, z] = P.yuejiang;
  const y = terrace(s, x, z, s.gallery ? 64 : 58, s.gallery ? 54 : 50, 24, { maxH: 1.4, pave: true, steps: false });
  // 石头岗台基：实景是从广场起一整跑十几级的大台阶，台基高约 3m
  const PH = 3.0;
  s.b.box(x, y, z - 1, 58, PH, 46, C.stoneDark);
  s.b.box(x, y + PH, z - 1, 56, 0.3, 44, C.stone);
  // 台面石缝
  for (let i = -3; i <= 3; i++) s.b.box(x, y + PH + 0.3, z + i * 6, 55, 0.02, 0.08, C.stoneLine);
  s.b.grandStair(x, y + PH, z + 21.6, 15, 15, 0.2, 0.38, C.stone, { rail: true });
  // 台缘三面栏板（前面让开台阶）
  s.b.railLine(x - 26.5, y + PH + 0.3, z - 1, 42, 0.95, C.stone, 'z');
  s.b.railLine(x + 26.5, y + PH + 0.3, z - 1, 42, 0.95, C.stone, 'z');
  s.b.railLine(x, y + PH + 0.3, z - 22, 52, 0.95, C.stone, 'x');
  const b = y + PH + 0.3;
  // 北（后）楼：重檐
  hall(s, x, z - 16, b, 34, 12, 7.4, {
    plaque: '阅江楼',
    tileRows: 0.6,
    steps: false,
    wall: C.brickBlue,
    roof: C.roofCharcoal,
  });
  s.b.roofHip(x, b + 7.55, z - 16, 36, 15, 1.5, C.roofCharcoal, { ridge: 24, upturn: 0.9, tiles: 0.55, ridgeColor: C.ridgeLight });
  // 上层楼身
  s.b.box(x, b + 8.8, z - 16, 27, 4.2, 9.2, C.brickBlue);
  s.b.box(x, b + 12.6, z - 16, 27.2, 0.4, 9.4, C.plaster);
  s.b.railingRect(x, b + 8.85, z - 16, 28.2, 10.4, 0.85, C.woodDark);
  for (let i = 0; i < 7; i++) {
    const px = x - 10.5 + i * 3.5;
    s.b.latticeWindow(px, b + 9.5, z - 16 + 4.66, 2.2, 2.0, C.redColumn, C.woodDark);
  }
  s.b.dougongRect(x, b + 12.75, z - 16, 29, 11, C.green, C.gold);
  s.b.roofHip(x, b + 13.15, z - 16, 31, 13, 3.6, C.roofCharcoal, {
    ridge: 19, upturn: 1.0, tiles: 0.6, ridgeColor: C.ridgeLight,
  });
  // 正脊上的脊兽：实景是一排小塑像 + 两端鳌鱼，远看是断续的浅色点，不能省
  for (let i = 0; i < 7; i++) {
    const px = x - 6.6 + i * 2.2;
    s.b.prism(px, b + 16.62, z - 16, 0.11, 0.34, C.ridgeLight, 6, 0.06);
    s.b.prism(px, b + 16.96, z - 16, 0.07, 0.16, C.ridgeLight, 6, 0.03);
  }
  // 南门楼：实景是两层门楼（下层三门、上层五间），不是单层大殿
  const gz = z + 17;
  s.b.box(x, b, gz, 20, 5.0, 9, C.brickBlue);
  s.b.box(x, b + 4.6, gz, 20.2, 0.4, 9.2, C.plaster);
  // 实景：整个正面几乎全是朱红隔扇，不是三道门板
  for (const dx of [-6.6, 0, 6.6]) {
    s.b.latticeBand(x + dx, b, gz + 4.56, 5.7, 3.9, 4, C.redColumn, C.woodDark);
  }
  for (const dx of [-3.35, 3.35]) {
    s.b.prism(x + dx, b, gz + 4.7, 0.16, 4.6, C.redColumn, 14, 0.15);
  }
  // 门上小匾（红底金字的"阅江楼"横匾）
  s.plaques.push({ text: '阅江楼', x, y: b + 4.35, z: gz + 4.62, w: 3.4, h: 0.62, bg: '#8e2a22', fg: '#e8c46a' });
  // 实景正面是一整片隔扇，中间没有独立檐柱；只在两端收两颗角柱
  for (const dx of [-9.4, 9.4]) {
    s.b.box(x + dx, b, gz + 4.72, 0.42, 5.0, 0.42, C.redColumn);
    s.b.box(x + dx, b, gz + 4.72, 0.62, 0.34, 0.62, C.stoneDark);
  }
  s.b.dougongRect(x, b + 4.9, gz, 22, 10.5, C.green, C.gold);
  s.b.roofHip(x, b + 5.2, gz, 24, 13.6, 1.42, C.roofCharcoal, {
    ridge: 17,
    upturn: 0.6,
    tiles: 0.55,
    ornament: false,
    ridgeColor: C.ridgeLight,
  });
  // 上层
  s.b.box(x, b + 5.9, gz, 17.6, 4.2, 7.6, C.brickBlue);
  s.b.box(x, b + 9.9, gz, 17.8, 0.35, 7.8, C.plaster);
  // 上层也是一整排隔扇，只在两端留青砖端墙
  s.b.latticeBand(x, b + 6.35, gz + 3.86, 15.4, 2.3, 9, C.redColumn, C.woodDark);
  s.b.box(x, b + 10.0, gz, 18.6, 0.8, 8.2, C.blueDeep);
  s.b.box(x, b + 10.04, gz + 4.16, 18.4, 0.08, 0.05, C.gold);
  s.b.box(x, b + 10.68, gz + 4.16, 18.4, 0.08, 0.05, C.gold);
  s.b.dougongRect(x, b + 10.9, gz, 19.6, 9.0, C.green, C.gold);
  s.b.roofHip(x, b + 11.2, gz, 22, 11, 2.5, C.roofCharcoal, {
    ridge: 15,
    upturn: 0.85,
    tiles: 0.55,
    ridgeColor: C.ridgeLight,
  });
  s.b.stairs(x, b, gz + 5.6, 16, 5, 0.2, 0.5, C.stone, 1);
  // 实景是白底黑字大匾，挂在两层窗楣之上
  s.plaques.push({ text: '阅江楼', x, y: b + 9.32, z: gz + 3.92, w: 4.6, h: 1.0, bg: '#efe6d2', fg: '#1e1810' });
  // 东西厢房：实景是青砖墙 + 灰瓦 + 正面一个砖雕月洞窗
  wing(s, x - 22, z + 2, b, 8, 26, 5.2, { wall: C.brickBlue, roof: C.tile, winFrame: C.redColumn });
  wing(s, x + 22, z + 2, b, 8, 26, 5.2, { wall: C.brickBlue, roof: C.tile, winFrame: C.redColumn, face: -1 });
  for (const sx of [-1, 1]) {
    s.b.roundWindow(x + sx * 22, b + 3.1, z + 2 + 13.06, 0.9, C.stoneLine, C.woodDark);
    // 山墙博风板（白灰勾边）
    s.b.box(x + sx * 22, b + 5.15, z + 2 + 13.02, 8.2, 0.22, 0.12, C.plaster);
  }
  // 庭院
  s.b.box(x, b - 0.05, z + 4, 32, 0.16, 24, C.stone);
  for (let i = 0; i < 5; i++) s.b.box(x, b + 0.11, z - 4 + i * 5, 30, 0.02, 0.12, C.stoneLine);
  s.b.tree(x - 13, b, z + 14, 8, C.green);
  s.b.tree(x + 13, b, z + 14, 8, C.green);
  s.b.stoneLion(x - 7.8, y, z + 27.6, 1.15, Math.PI);
  s.b.stoneLion(x + 7.8, y, z + 27.6, 1.15, Math.PI);
}

/** 丽谯楼：红台基 + 券拱门洞 + 上层红楼，俗称"红楼"。 */
function buildLiqiao(s: Site) {
  const [x, z] = P.liqiao;
  const y = terrace(s, x, z, s.gallery ? 42 : 34, s.gallery ? 28 : 22, 12, { maxH: 0.8, pave: true });
  const W = 30, D = 16, H = 7.0;
  const aw = 4.6, ah = 4.9;
  // 台基：只在门洞两侧与顶部砌，不能整块盖住券洞
  s.b.box(x - (W + aw) / 4, y, z, (W - aw) / 2, H, D, C.brick);
  s.b.box(x + (W + aw) / 4, y, z, (W - aw) / 2, H, D, C.brick);
  s.b.box(x, y + ah, z, aw, H - ah, D, C.brick);
  // 石质基座（同样让开券洞）
  for (const sx of [-1, 1]) {
    s.b.box(x + sx * ((W + aw) / 4), y, z, (W - aw) / 2 + 0.2, 1.0, D + 0.4, C.stoneDark);
  }
  // 砖缝：两边墩子按 0.5m 一皮，券顶以上通长砌，才有砖城的层数
  const pw = (W - aw) / 2;
  for (let i = 1; i < 13; i++) {
    const ly = y + i * 0.5;
    if (ly > y + H - 0.2) break;
    for (const sx of [-1, 1]) {
      s.b.box(x + sx * ((W + aw) / 4), ly, z + D / 2 + 0.014, pw - 0.06, 0.045, 0.05, [0.42, 0.32, 0.26]);
    }
    if (ly > y + ah + 0.15) s.b.box(x, ly, z + D / 2 + 0.014, aw, 0.045, 0.05, [0.42, 0.32, 0.26]);
  }
  for (let i = 0; i < 9; i++) {
    for (const sx of [-1, 1]) {
      const px = x + sx * ((W + aw) / 4) + (i % 2 === 0 ? -1 : 1) * (pw / 2 - 0.4);
      s.b.box(px, y + 1.1, z + D / 2 + 0.016, 0.05, 5.2, 0.05, [0.42, 0.32, 0.26]);
    }
  }
  // 台顶城垛：没有这圈垛口，城台就是一块大砖墩
  for (let i = 0; i < 15; i++) {
    const px = x - 14 + i * 2.0;
    if (Math.abs(px - x) < aw / 2 + 1.2) continue;
    s.b.box(px, y + H - 0.75, z + D / 2 + 0.05, 1.2, 1.15, 0.6, C.brick);
  }
  // 券拱门洞：内壁用中灰砖，别做成纯黑洞口
  s.b.archOpening(x, y, z, aw, ah, D + 0.2, C.stone, C.brickDark);
  // 上层红楼
  const yy = y + H;
  s.b.box(x, yy, z, 24.6, 0.38, 12.6, C.stone);
  s.b.box(x, yy + 0.38, z, 24, 5.0, 12, C.red);
  s.b.box(x, yy + 4.6, z, 24.2, 0.4, 12.2, C.plaster);
  // 前廊柱
  for (let i = 0; i <= 6; i++) {
    if (i === 3) continue;
    const px = x - 10.5 + i * 3.5;
    s.b.prism(px, yy, z + 6.4, 0.18, 5.0, C.redColumn, 14, 0.16);
  }
  s.b.railingRect(x, yy + 0.15, z + 6.0, 23, 0.2, 0.7, C.woodDark);
  for (let i = 0; i < 5; i++) {
    s.b.latticeWindow(x - 8.8 + i * 4.4, yy + 1.2, z + 6.06, 2.6, 2.4, C.wood, C.woodDark);
  }
  s.b.dougongRect(x, yy + 4.95, z, 26, 13, C.green, C.gold);
  // 下层腰檐：实景是重檐，第一层顶上只有一圈短檐，不能直接封顶
  s.b.roofHip(x, yy + 5.35, z, 28, 15, 1.35, C.tile, {
    ridge: 10, upturn: 0.45, tiles: 0.6, ridgeColor: C.tileDark, ornament: false,
  });
  // 二层楼身：面阔三间、进深一间，四面槛窗
  const y2 = yy + 6.05;
  s.b.box(x, y2, z, 17.4, 3.35, 9.2, C.red);
  s.b.box(x, y2 + 3.2, z, 17.6, 0.3, 9.4, C.plaster);
  for (let i = 0; i < 5; i++) {
    s.b.prism(x - 7.2 + i * 3.6, y2, z + 4.66, 0.155, 3.3, C.redColumn, 14, 0.14);
  }
  s.b.railingRect(x, y2 + 0.1, z + 4.5, 16.6, 0.2, 0.62, C.woodDark);
  for (let i = 0; i < 3; i++) {
    s.b.latticeWindow(x - 5.2 + i * 5.2, y2 + 1.0, z + 4.62, 2.8, 1.9, C.wood, C.woodDark);
  }
  s.b.dougongRect(x, y2 + 3.35, z, 19, 10.2, C.green, C.gold);
  s.b.roofHip(x, y2 + 3.72, z, 21.5, 11.6, 2.85, C.tile, {
    ridge: 13, upturn: 0.5, tiles: 0.58, ridgeColor: C.tileDark,
  });
  s.plaques.push({ text: '丽谯楼', x, y: y2 + 2.1, z: z + 4.86, w: 3.2, h: 0.86, bg: '#201a17', fg: '#f0d49a' });
}

/** 披云楼：宋城墙西北段上的三层红楼，每层带平座与翼角。 */
function buildPiyun(s: Site) {
  const [x, z] = P.piyun;
  const y0 = s.geo.groundAt(x, z);
  // 城墙基座（展厅里也靠它站住）
  const wy = y0 - 0.6;
  s.b.boxRot(x, wy, z, 38, 7.4, 12, C.brickBlue, 0);
  s.b.boxRot(x, wy, z, 38.4, 1.2, 12.4, C.stoneDark, 0);
  s.b.boxRot(x, wy + 7.4, z, 38.4, 0.35, 12.4, C.stone, 0);
  // 城垛要压在外墙皮上，别埋进墙里
  for (let i = 0; i < 14; i++) {
    const px = x - 17.5 + i * 2.7;
    if (Math.abs(px - (x - 8.6)) < 3.1) continue;
    s.b.boxRot(px, wy + 7.75, z + 5.75, 1.5, 0.9, 0.5, C.brickBlue, 0);
  }
  for (let i = 0; i < 13; i++) {
    s.b.box(x, wy + 0.62 + i * 0.54, z + 5.98, 38, 0.045, 0.06, C.stoneLine);
  }
  // 每隔 6m 一道竖缝，砖砌的错缝感靠横竖两套缝一起读
  for (let i = 0; i < 6; i++) {
    s.b.boxRot(x - 15 + i * 6, wy + 3.7, z + 5.99, 0.06, 7.2, 0.05, C.stoneLine, 0);
  }
  const y = wy + 7.75;
  s.b.box(x, y, z, 22, 0.9, 10, C.stone);
  // 台面压面石一圈，别让平台读成一整块白板
  s.b.box(x, y + 0.82, z + 4.72, 22.3, 0.16, 0.5, C.stoneLine);
  s.b.box(x, y + 0.82, z - 4.72, 22.3, 0.16, 0.5, C.stoneLine);
  s.b.box(x - 11.08, y + 0.82, z, 0.5, 0.16, 9.9, C.stoneLine);
  s.b.box(x + 11.08, y + 0.82, z, 0.5, 0.16, 9.9, C.stoneLine);
  // 上城的石踏步：从地面一路登到台面（实景就是登城道）
  s.b.stairs(x - 8.6, y, z + 6.05, 4.8, 47, 0.171, 0.3, C.stone, 1);
  s.b.stairs(x - 8.6, y + 0.9, z - 4.6, 4.8, 3, 0.3, 0.34, C.stone, -1);
  for (let i = 0; i < 47; i++) {
    const top = y - (i + 1) * 0.171;
    const hgt = top - (y0 - 0.2);
    if (hgt > 0.1) s.b.box(x - 8.6, y0 - 0.2, z + 6.05 + i * 0.3 + 0.15, 4.6, hgt, 0.3, C.stoneDark);
  }
  s.b.railingRect(x, y + 0.9, z, 22, 9.6, 0.85, C.stone);
  let yy = y + 0.9;
  for (let i = 0; i < 3; i++) {
    const k = 1 - i * 0.12;
    const w = 15 * k, d = 8.5 * k, h = 3.5;
    s.b.box(x, yy, z, w, h, d, C.orangeRed);
    s.b.box(x, yy + h - 0.35, z, w + 0.1, 0.35, d + 0.1, C.plaster);
    // 前廊柱
    for (let j = 0; j <= 4; j++) {
      const px = x - w / 2 + 0.6 + ((w - 1.2) * j) / 4;
      s.b.prism(px, yy, z + d / 2 + 0.35, 0.22, h, C.redColumn, 18, 0.2);
    }
    for (let j = 0; j < 4; j++) {
      s.b.latticeWindow(x - w * 0.3 + j * (w * 0.2), yy + 0.8, z + d / 2 + 0.06, w * 0.14, 1.9, C.wood, C.woodDark);
    }
    s.b.railingRect(x, yy + h, z, w + 2.6, d + 2.6, 0.8, C.woodDark);
    s.b.dougongRect(x, yy + h - 0.05, z, w + 1.6, d + 1.6, C.green, C.gold);
    // 实景的"披雲樓"匾挂在二层明间，不在顶层
    if (i === 2) {
      s.plaques.push({
        text: '披云楼',
        x,
        y: yy + 2.3,
        z: z + d / 2 + 0.32,
        w: 4.2,
        h: 1.1,
        bg: '#efe6d2',
        fg: '#1e1810',
      });
    }
    s.b.roofHip(x, yy + h + 0.3, z, w + 2.2, d + 2.2, 2.0 + i * 0.2, C.tileOrange, {
      ridge: w * 0.5, upturn: 0.55, tiles: 0.55, ridgeColor: C.greenGlazeDark,
    });
    yy += h + 2.0 + i * 0.2;
  }
}

/** 梅庵：山门 + 大雄宝殿 + 两廊。 */
function buildMeian(s: Site) {
  const [x, z] = P.meian;
  const y = terrace(s, x, z, s.gallery ? 50 : 46, s.gallery ? 44 : 40, 22, { maxH: 1.2, pave: true });
  hall(s, x, z + 15, y, 16, 8, 5.4, { plaque: '梅庵', tileRows: 0.6, steps: true });
  hall(s, x, z - 4, y, 26, 14, 8.2, { tileRows: 0.62, steps: true, plaque: '大雄宝殿' });
  wing(s, x - 16, z + 6, y, 7, 20, 4.8);
  wing(s, x + 16, z + 6, y, 7, 20, 4.8);
  s.b.box(x, y, z + 6, 20, 0.14, 18, C.stone);
  s.b.censer(x, y, z + 26, 0.68);
  s.b.tree(x - 19, y, z + 16, 9, C.green);
  s.b.tree(x + 19, y, z + 16, 9, C.green);
}

/** 包公祠：门厅 + 正殿 + 两侧厢房。 */
function buildBaogong(s: Site) {
  const [x, z] = P.baogong;
  const y = terrace(s, x, z, s.gallery ? 50 : 46, s.gallery ? 44 : 40, 22, { maxH: 1.2, pave: true });
  hall(s, x, z + 15, y, 20, 9, 6.0, { plaque: '包公祠', tileRows: 0.6, steps: true });
  hall(s, x, z - 5, y, 28, 14, 8.6, { tileRows: 0.62, steps: true, plaque: '正气堂' });
  wing(s, x - 17, z + 4, y, 8, 22, 5.2);
  wing(s, x + 17, z + 4, y, 8, 22, 5.2);
  s.b.box(x, y, z + 6, 22, 0.14, 20, C.stone);
  s.b.censer(x, y, z + 27, 0.72);
  s.b.tree(x - 20, y, z + 17, 9, C.green);
  s.b.tree(x + 20, y, z + 17, 9, C.green);
}

/** 庆云寺：五级台地、五进殿，依山而建。 */
function buildQingyun(s: Site) {
  const [x, z] = P.qingyun;
  const y0 = terrace(s, x, z, s.gallery ? 54 : 50, s.gallery ? 52 : 48, 26, { maxH: 1.2, pave: true });
  for (let i = 0; i < 5; i++) {
    const zz = z + 22 - i * 11;
    const yy = y0 + i * 2.1;
    // 台地
    s.b.box(x, yy - 1.4, zz, 40 - i * 1.5, 1.4, 12, C.stoneDark);
    s.b.box(x, yy - 0.02, zz, 38 - i * 1.5, 0.05, 11, C.stone);
    hall(s, x, zz, yy, 26 - i * 1.6, 9, 5.4, {
      tileRows: 0.6,
      steps: i === 0,
      plaque: i === 2 ? '大雄宝殿' : i === 0 ? '庆云寺' : undefined,
    });
    // 两侧配殿
    s.b.box(x - 14.5, yy, zz, 5.5, 4.2, 8, C.red);
    s.b.box(x + 14.5, yy, zz, 5.5, 4.2, 8, C.red);
    s.b.roofGable(x - 14.5, yy + 4.2, zz, 7, 9.6, 1.9, C.tile, { gableWall: C.red });
    s.b.roofGable(x + 14.5, yy + 4.2, zz, 7, 9.6, 1.9, C.tile, { gableWall: C.red });
    // 台地之间的踏步
    if (i < 4) s.b.stairs(x, yy, zz - 6.2, 7, 4, 0.5, 0.5, C.stone, -1);
  }
  // 山门
  hall(s, x, z + 33, y0 - 2.1, 15, 8, 5.2, { plaque: '庆云寺', tileRows: 0.55 });
  // 古树
  s.b.tree(x - 22, y0, z + 18, 10, C.green);
  s.b.tree(x + 22, y0, z + 12, 11, C.green);
}

/** 六祖寺：山门—天王殿—大雄宝殿三进，配钟鼓楼。 */
function buildLiuzu(s: Site) {
  const [x, z] = P.liuzu;
  const y = terrace(s, x, z, s.gallery ? 92 : 88, s.gallery ? 78 : 74, 34, { maxH: 1.4, pave: true });
  hall(s, x, z + 32, y, 28, 10, 8.0, { plaque: '六祖寺', tileRows: 0.62, steps: true });
  hall(s, x, z + 10, y, 22, 10, 6.8, { tileRows: 0.6, steps: true, plaque: '天王殿' });
  hall(s, x, z - 12, y, 40, 20, 13.0, { tileRows: 0.65, steps: true, plaque: '大雄宝殿' });
  wing(s, x - 28, z - 2, y, 10, 28, 6.4);
  wing(s, x + 28, z - 2, y, 10, 28, 6.4);
  // 钟楼 / 鼓楼
  for (const sx of [-1, 1]) {
    const bx = x + sx * 22, bz = z + 20;
    s.b.box(bx, y, bz, 7, 4.2, 7, C.red);
    s.b.box(bx, y + 4.2, bz, 7.2, 0.3, 7.2, C.plaster);
    s.b.railingRect(bx, y + 4.5, bz, 7.6, 7.6, 0.75, C.woodDark);
    s.b.prism(bx, y + 4.5, bz, 0.3, 3.0, C.redColumn, 18);
    s.b.roofPyramid(bx, y + 7.5, bz, 5.2, 2.2, 4, C.tile, { tiles: 0.6, upturn: 0.7 });
  }
  s.b.box(x, y, z + 4, 48, 0.16, 40, C.stone);
  for (let i = 0; i < 7; i++) s.b.box(x, y + 0.17, z - 12 + i * 6, 46, 0.02, 0.14, C.stoneLine);
  s.b.censer(x, y, z + 22, 1.6);
  for (const dx of [-16, 16]) s.b.prism(x + dx, y, z + 25, 0.9, 7.0, C.stone, 8);
  s.b.tree(x - 34, y, z + 24, 10, C.green);
  s.b.tree(x + 34, y, z + 24, 10, C.green);
}

/** 肇庆东站：150m 长、26 开间的弧形站房，白石竖肋 + 通高玻璃，站名红字直接压在白色檐口上。 */
function buildEastStation(s: Site) {
  const [x, z] = P.east;
  const y = terrace(s, x, z, s.gallery ? 176 : 186, s.gallery ? 92 : 96, 60, {
    maxH: 0.7,
    flush: true,
    steps: false,
  });
  const W = 150;
  const D = 36;
  const H = 16.2;
  // 台明
  s.b.box(x, y - 0.55, z, W + 7, 1.1, D + 7, C.stoneDark);
  s.b.box(x, y + 0.55, z, W + 2.4, 0.28, D + 2.4, C.stone);
  const base = y + 0.83;
  // 主体
  s.b.box(x, base, z, W, H, D, C.concrete);
  const bays = 22;
  for (const sz of [-1, 1]) {
    // 通高玻璃退进 0.6m，竖肋凸出 —— 实景的比例是"肋宽 1m、玻璃间 4.8m"
    s.b.gloss = true;
    s.b.box(x, base + 0.9, z + sz * (D / 2 - 0.12), W - 2.2, H - 1.3, 0.28, C.glass);
    s.b.gloss = false;
    for (const hy of [4.4, 8.1, 11.8]) {
      s.b.box(x, base + hy, z + sz * (D / 2 + 0.02), W - 2.0, 0.18, 0.34, C.white);
    }
    for (let i = 0; i <= bays; i++) {
      const px = x - W / 2 + (W * i) / bays;
      s.b.box(px, base, z + sz * (D / 2 + 0.16), 1.16, H, 0.8, C.white);
      s.b.box(px, base, z + sz * (D / 2 + 0.2), 1.2, 1.15, 0.78, C.concreteDark);
    }
    // 玻璃分棂（每间 6 根）
    for (let i = 0; i < bays; i++) {
      const bx = x - W / 2 + (W * (i + 0.5)) / bays;
      for (let k = 0; k < 7; k++) {
        s.b.box(bx - 1.9 + k * 0.63, base + 0.9, z + sz * (D / 2 + 0.06), 0.085, H - 1.3, 0.16, C.white);
      }
    }
  }
  // 侧墙
  for (const sx of [-1, 1]) {
    s.b.box(x + sx * (W / 2 + 0.02), base, z, 0.4, H, D - 4, C.concrete);
    s.b.gloss = true;
    s.b.box(x + sx * (W / 2 + 0.24), base + 0.9, z, 0.2, H - 1.3, D - 7, C.glass);
    s.b.gloss = false;
  }
  // 屋面：中间高、两端微翘的弧面（端砚的砚池边）
  const half = W / 2 + 3.2;
  const seg = 34;
  const roofZ = D / 2 + 2.6;
  const rise = 7.4;
  const arcY = (px: number) => {
    const t = Math.max(-1, Math.min(1, px / half));
    const a = Math.abs(t);
    const up = a <= 0.84 ? 0 : (1.4 * (a - 0.84)) / 0.16;
    return base + H + 0.35 + rise * Math.cos((t * Math.PI) / 2) + up * up;
  };
  s.b.gloss = true;
  for (let i = 0; i < seg; i++) {
    const x0 = -half + (2 * half * i) / seg;
    const x1 = -half + (2 * half * (i + 1)) / seg;
    const y0 = arcY(x0);
    const y1 = arcY(x1);
    s.b.quadW(
      [x + x0, y0, z - roofZ],
      [x + x0, y0, z + roofZ],
      [x + x1, y1, z + roofZ],
      [x + x1, y1, z - roofZ],
      C.tileDark,
      [x, base + 10, z]
    );
  }
  s.b.gloss = false;
  // 直立锁边
  for (let i = 1; i < 26; i++) {
    const xx = -half + (2 * half * i) / 26;
    s.b.box(x + xx, arcY(xx) + 0.02, z, 0.15, 0.12, roofZ * 2 - 0.4, C.concrete);
  }
  // 檐口白色封边 + 两端翘角收头
  for (const sz of [-1, 1]) {
    const pz = z + sz * roofZ;
    for (let i = 0; i < seg; i++) {
      const x0 = -half + (2 * half * i) / seg;
      const x1 = -half + (2 * half * (i + 1)) / seg;
      const y0 = arcY(x0);
      const y1 = arcY(x1);
      s.b.quadW([x + x0, y0, pz], [x + x0, y0 - 2.6, pz], [x + x1, y1 - 2.6, pz], [x + x1, y1, pz], C.white, [
        x,
        base + 8,
        pz + sz,
      ]);
      s.b.quadW([x + x0, y0 - 2.6, pz], [x + x0, base + H - 0.3, pz], [x + x1, base + H - 0.3, pz], [x + x1, y1 - 2.6, pz], C.white, [
        x,
        base + 6,
        pz + sz,
      ]);
    }
  }
  for (const sx of [-1, 1]) {
    const px = x + sx * half;
    const py = arcY(sx * half);
    s.b.box(px, py - 1.3, z, 0.34, 2.6, roofZ * 2, C.white);
    s.b.quadW([px, py - 2.6, z - roofZ], [px, py - 2.6, z + roofZ], [px, base + H - 0.3, z + roofZ], [px, base + H - 0.3, z - roofZ], C.concrete, [x + sx * 6, base + 8, z]);
  }
  // 入口门斗：中轴 3 间下挖，石材门框 + 深色玻璃 + 门廊柱
  s.b.gloss = true;
  s.b.box(x, base, z + D / 2 - 2.0, 30, 10.6, 0.4, C.glassDark);
  s.b.gloss = false;
  for (const sx of [-1, 1]) {
    s.b.box(x + sx * 15.2, base, z + D / 2 - 1.0, 1.0, 10.6, 2.2, C.white);
  }
  s.b.box(x, base + 10.6, z + D / 2 - 1.0, 31.4, 0.9, 2.6, C.white);
  for (let i = -2; i <= 2; i++) {
    s.b.box(x + i * 5.8, base, z + D / 2 - 1.86, 0.22, 10.2, 0.28, C.white);
  }
  // 入口雨棚：只在门斗上方挑 7m，别做成一片横贯广场的大板
  s.b.box(x, base + 10.6, z + D / 2 - 0.95, 31.4, 1.4, 2.2, C.white);
  s.b.box(x, base + 4.3, z + D / 2 - 1.74, 29.6, 0.22, 0.3, C.white);
  s.b.box(x, base + 12.0, z + D / 2 + 0.7, 33, 0.5, 3.4, C.white);
  // 站台雨棚（在主站房背后，低一档）
  const platW = s.gallery ? 150 : 208;
  s.b.box(x, base + 8.6, z - 33, platW, 0.75, 18, C.white);
  s.b.box(x, base + 9.35, z - 33, platW + 1.2, 0.18, 18.6, C.tileDark);
  for (let i = -6; i <= 6; i++) {
    s.b.prism(x + i * (platW / 12), y, z - 33, 0.4, 8.6, C.concrete, 14, 0.36);
  }
  // 站名：红字直接挂在白色檐口上（不是深色匾）
  s.plaques.push({
    text: '肇庆东站',
    x,
    y: arcY(0) - 1.32,
    z: z + roofZ + 0.09,
    w: 26,
    h: 2.2,
    bg: '#f4f3ec',
    fg: '#b3141a',
    border: 'none',
    font: '"Microsoft YaHei","PingFang SC",sans-serif',
  });
  // 站前广场
  s.b.box(x, y - 0.4, z + 52, 168, 0.4, 50, C.concrete);
  for (let i = 0; i < 11; i++) s.b.box(x, y + 0.01, z + 30 + i * 4.2, 166, 0.02, 0.14, C.concreteDark);
}

/** 鼎湖东站：两片"船帆"白色曲面雨棚夹一条城际站台，与肇庆东站垂直换乘。 */
function buildDinghudong(s: Site) {
  const [x, z] = P.dinghudong;
  const y = terrace(s, x, z, s.gallery ? 176 : 186, s.gallery ? 122 : 130, 46, {
    maxH: 0.6,
    flush: true,
    steps: false,
  });
  // 站台层：整块抬高 5.4m 的岛式站台（实景是跨线高架站）
  s.b.box(x, y, z, 156, 5.4, 46, C.concrete);
  s.b.box(x, y + 5.4, z, 158, 0.24, 48, C.stone);
  for (const sz of [-1, 1]) {
    s.b.gloss = true;
    s.b.box(x, y + 0.9, z + sz * 23.1, 150, 3.5, 0.2, C.glassDark);
    s.b.gloss = false;
    for (let i = -7; i <= 7; i++) s.b.box(x + i * 10.8, y, z + sz * 23.3, 0.5, 5.4, 0.4, C.white);
  }
  for (const sz of [-1, 1]) {
    // 两条城际轨道：道床 + 双侧钢轨
    s.b.box(x, y + 5.66, z + sz * 15, 162, 0.18, 4.6, C.concreteDark);
    for (const r of [-0.7175, 0.7175]) {
      s.b.box(x, y + 5.9, z + sz * 15 + r, 162, 0.16, 0.14, C.tileDark);
    }
  }
  // 中央站厅：夹在两片帆棚之间的玻璃脊
  const hallY = y + 10.2;
  s.b.box(x, hallY, z, 36, 5.0, 24, C.white);
  for (const sz of [-1, 1]) {
    s.b.gloss = true;
    s.b.box(x, hallY + 0.7, z + sz * 12.1, 34, 4.0, 0.26, C.glass);
    s.b.gloss = false;
    for (let i = -5; i <= 5; i++) {
      s.b.box(x + i * 3.2, hallY, z + sz * 12.3, 0.24, 5.0, 0.3, C.white);
    }
  }
  s.b.box(x, hallY + 5.3, z, 40, 0.7, 27, C.white);
  // 两片帆形雨棚：平面是带圆角的超椭圆（n=4），外沿下翻、四角下垂
  const sail = (cx: number, cz: number, rx: number, rz: number, cy: number) => {
    const seg2 = 44;
    const rings = 3;
    const drop = 2.6;
    const ux = (t: number, a: number) =>
      Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.5) * rx * t;
    const uz = (t: number, a: number) =>
      Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.5) * rz * t;
    const py = (t: number) => cy - drop * Math.pow(Math.abs(t), 2.6);
    const pt = (t: number, a: number): [number, number, number] => [
      x + cx + ux(t, a),
      py(t),
      z + cz + uz(t, a),
    ];
    s.b.gloss = true;
    for (let r = 0; r < rings; r++) {
      const t0 = r / rings;
      const t1 = (r + 1) / rings;
      for (let i = 0; i < seg2; i++) {
        const a0 = (i / seg2) * Math.PI * 2;
        const a1 = ((i + 1) / seg2) * Math.PI * 2;
        s.b.quadW(pt(t0, a0), pt(t0, a1), pt(t1, a1), pt(t1, a0), C.white, [x + cx, cy - 5, z + cz]);
      }
    }
    // 檐口下翻 1.1m，形成厚边
    for (let i = 0; i < seg2; i++) {
      const a0 = (i / seg2) * Math.PI * 2;
      const a1 = ((i + 1) / seg2) * Math.PI * 2;
      const A = pt(1, a0);
      const B = pt(1, a1);
      s.b.quadW(A, B, [B[0], B[1] - 1.1, B[2]], [A[0], A[1] - 1.1, A[2]], C.white, [x + cx, cy - 6, z + cz]);
    }
    // 平底吊顶
    const cyBot = cy - drop - 1.15;
    for (let i = 0; i < seg2; i++) {
      const a0 = (i / seg2) * Math.PI * 2;
      const a1 = ((i + 1) / seg2) * Math.PI * 2;
      s.b.triW(
        [x + cx, cyBot, z + cz],
        [x + cx + ux(0.99, a0), cyBot, z + cz + uz(0.99, a0)],
        [x + cx + ux(0.99, a1), cyBot, z + cz + uz(0.99, a1)],
        C.concrete,
        [x + cx, cyBot - 4, z + cz]
      );
    }
    // 三角形天窗：蓝绿玻璃嵌板，随机散布但位置固定
    const spots = [
      [-0.52, 0.33, 1.5],
      [-0.18, -0.52, 1.2],
      [0.16, 0.6, 1.35],
      [0.48, -0.28, 1.6],
      [0.6, 0.48, 1.05],
      [-0.6, -0.14, 1.15],
      [0.02, 0.12, 1.5],
      [0.33, 0.14, 0.9],
      [-0.33, 0.02, 0.85],
      [0.72, 0.06, 0.9],
      [-0.74, 0.1, 0.8],
    ] as const;
    s.b.gloss = true;
    for (const [st, sa, sc] of spots) {
      const a = sa * Math.PI;
      const cyy = py(st) + 0.06;
      const px = x + cx + ux(st, a);
      const pz = z + cz + uz(st, a);
      const vr = 2.6 * sc;
      const pts = [0, 1, 2].map((k) => {
        const ang = a + (k * Math.PI * 2) / 3;
        return [px + Math.cos(ang) * vr, cyy, pz + Math.sin(ang) * vr * 0.7];
      });
      s.b.triW(pts[0], pts[1], pts[2], [0.34, 0.52, 0.56], [px, cyy - 3, pz]);
    }
    s.b.gloss = false;
    // 支撑柱
    for (const [sx2, sz2] of [
      [-0.58, -0.52],
      [0.58, -0.52],
      [-0.58, 0.52],
      [0.58, 0.52],
      [0, 0],
    ] as const) {
      s.b.prism(
        x + cx + sx2 * rx * 0.62,
        y + 5.64,
        z + cz + sz2 * rz * 0.62,
        0.55,
        cyBot - y - 5.64,
        C.white,
        12,
        0.48
      );
    }
  };
  // 帆棚下的站厅体量：白墙 + 通高玻璃幕墙 + 竖梃，别让棚子悬在空架子上
  for (const cx of [-40, 40]) {
    s.b.box(x + cx, y + 5.62, z, 56, 8.3, 42, C.concrete);
    s.b.gloss = true;
    for (const sz of [-1, 1]) {
      s.b.box(x + cx, y + 6.5, z + sz * 21.1, 56, 7.0, 0.24, C.glass);
      s.b.box(x + cx + 28.1, y + 6.5, z, 0.24, 7.0, 41, C.glass);
      s.b.box(x + cx - 28.1, y + 6.5, z, 0.24, 7.0, 41, C.glass);
    }
    s.b.gloss = false;
    for (let i = -4; i <= 4; i++) {
      for (const sz of [-1, 1]) {
        s.b.box(x + cx + i * 7, y + 5.62, z + sz * 21.3, 0.34, 8.3, 0.36, C.white);
      }
    }
    for (const sx of [-1, 1]) {
      for (let k = -3; k <= 3; k++) {
        s.b.box(x + cx + sx * 28.3, y + 5.62, z + k * 6.6, 0.36, 8.3, 0.34, C.white);
      }
    }
  }
  sail(-40, 0, 34, 27, y + 17.4);
  sail(40, 0, 34, 27, y + 17.4);
  // 站前的步行天桥与站名牌（照片里红字压在白色栏板上）
  s.b.box(x, y + 4.9, z + 29, 112, 1.2, 4.2, C.white);
  s.b.box(x, y + 6.1, z + 31, 112, 2.6, 0.45, C.white);
  s.b.gloss = true;
  s.b.box(x, y + 6.1, z + 31.05, 104, 1.7, 0.1, C.glassDark);
  s.b.gloss = false;
  for (let i = -6; i <= 6; i++) {
    s.b.prism(x + i * 18.6, y, z + 29, 0.55, 4.9, C.white, 10, 0.42);
  }
  // 站前绿坡与踏步（照片里是三层台地草坡）
  for (let i = 0; i < 3; i++) {
    s.b.box(x, y - 0.45, z + 40 + i * 9, 118 - i * 10, 0.5, 9, C.green);
    s.b.box(x, y - 0.2, z + 36.5 + i * 9, 118 - i * 10, 0.5, 4, C.stone);
  }
  s.b.stairs(x, y + 0.2, z + 54, 20, 6, 0.18, 0.4, C.stone, 1);
  s.plaques.push({
    text: '鼎湖东站',
    x,
    y: y + 7.4,
    z: z + 31.3,
    w: 20,
    h: 2.2,
    bg: '#f4f3ec',
    fg: '#b3141a',
    border: 'none',
    font: '"Microsoft YaHei","PingFang SC",sans-serif',
  });
}
/** 阅江大桥：双塔单索面斜拉桥，主跨 320m、塔高 83.8m、桥宽 33.5m、通航净高 18m。 */
function buildYjBridge(s: Site) {
  const [x, z] = P.yjBridge;
  const deck = 20;
  const L = 1000;
  const W = 33.5;
  // 展廊里的江面：一条深色水带，让桥不是摆在一块石地上
  s.b.gloss = true;
  s.b.box(x, 0.02, z, L + 60, 0.05, 120, [0.17, 0.30, 0.32]);
  s.b.gloss = false;
  s.b.box(x, -0.6, z + 62, L + 60, 1.2, 6, C.stoneDark);
  s.b.box(x, -0.6, z - 62, L + 60, 1.2, 6, C.stoneDark);
  // 主梁：中央箱梁 + 两侧挑臂
  s.b.box(x, deck - 1.6, z, L, 2.8, 12.6, C.concrete);
  s.b.box(x, deck - 0.6, z, L, 1.2, W, C.concrete);
  s.b.box(x, deck + 0.02, z, L, 0.1, W - 2.6, C.concreteDark);
  for (const sz of [-1, 1]) {
    s.b.box(x, deck + 0.55, z + sz * (W / 2 - 0.34), L, 1.1, 0.68, C.white);
  }
  // 单索面：中央索区隔离带（拉索都锚在这条带上）
  s.b.box(x, deck + 0.5, z, L, 1.0, 1.7, C.white);
  // 路灯
  for (let i = -19; i <= 19; i++) {
    if (Math.abs(i) < 3) continue;
    for (const sz of [-1, 1]) {
      const px = x + i * 26;
      s.b.prism(px, deck + 1.1, z + sz * (W / 2 - 1.6), 0.17, 8.6, C.tileDark, 8);
      s.b.box(px, deck + 9.6, z + sz * (W / 2 - 2.9), 0.18, 0.16, 2.8, C.tileDark);
    }
  }
  // 塔：主跨 320（塔位 ±160），塔高 83.8（自桥面起），顺桥向"眼睛"开孔
  const T = 6.4;
  const yT = deck + 83.8;
  const ho = (t: number) => 2.2 + 13.2 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.92)), 0.5);
  const eye0 = 0.2;
  const eye1 = 0.86;
  const hi = (t: number) =>
    0.7 + 8.4 * Math.pow(Math.sin((Math.PI * (t - eye0)) / (eye1 - eye0)), 0.7);
  const yOf = (t: number) => yT * t;
  const N = 30;
  const tower = (cx: number) => {
    for (let i = 0; i < N; i++) {
      const t0 = i / N;
      const t1 = (i + 1) / N;
      const y0 = yOf(t0);
      const y1 = yOf(t1);
      const o0 = ho(t0);
      const o1 = ho(t1);
      const inEye = t0 > eye0 && t1 < eye1;
      for (const za of [z - T / 2, z + T / 2]) {
        if (inEye) {
          const a0 = hi(t0);
          const a1 = hi(t1);
          s.b.quadW([cx + o0, y0, za], [cx + o1, y1, za], [cx + a1, y1, za], [cx + a0, y0, za], C.white, [cx, y0, z]);
          s.b.quadW([cx - a0, y0, za], [cx - a1, y1, za], [cx - o1, y1, za], [cx - o0, y0, za], C.white, [cx, y0, z]);
        } else {
          s.b.quadW([cx - o0, y0, za], [cx - o1, y1, za], [cx + o1, y1, za], [cx + o0, y0, za], C.white, [cx, y0, z]);
        }
      }
      // 外缘厚度 + 孔内壁
      for (const sx of [-1, 1]) {
        s.b.quadW(
          [cx + sx * o0, y0, z - T / 2],
          [cx + sx * o1, y1, z - T / 2],
          [cx + sx * o1, y1, z + T / 2],
          [cx + sx * o0, y0, z + T / 2],
          C.white,
          [cx, y0, z]
        );
        if (inEye) {
          const a0 = hi(t0);
          const a1 = hi(t1);
          s.b.quadW(
            [cx + sx * a0, y0, z - T / 2],
            [cx + sx * a1, y1, z - T / 2],
            [cx + sx * a1, y1, z + T / 2],
            [cx + sx * a0, y0, z + T / 2],
            C.white,
            [cx, y0, z]
          );
        }
      }
    }
    // 塔身下段（桥面以下收成独柱）+ 承台
    s.b.prism(cx, 0, z, 10.5, deck - 3.0, C.white, 16, 6.2);
    s.b.prism(cx, 0, z, 13.0, 2.0, C.stoneDark, 18, 12.0);
  };
  tower(x - 160);
  tower(x + 160);
  // 斜拉索：每塔每侧 12 根，单索面（z 中央），锚固在塔身上部
  for (const cx of [x - 160, x + 160]) {
    for (let i = 0; i < 12; i++) {
      const t = 0.60 + i * 0.021;
      const yTop = yOf(t);
      const ax = cx + (i % 2 === 0 ? 0.6 : -0.6);
      const d = 14 + i * 9.2;
      for (const sx of [-1, 1]) {
        s.b.bar([ax, yTop, z], [cx + sx * d, deck + 1.3, z], 0.17, 0.17, C.white);
      }
    }
  }
  // 引桥墩（避开主塔）
  for (let i = -11; i <= 11; i++) {
    const px = x + i * 45;
    const dx = Math.abs(px - x);
    if (Math.abs(dx - 160) < 36 || dx > 470) continue;
    for (const sz of [-1, 1]) s.b.prism(px, 0, z + sz * 5.4, 1.95, deck - 2.0, C.concrete, 10);
    s.b.box(px, deck - 2.4, z, 3.2, 1.0, 13.4, C.concrete);
  }
}

/** 肇庆西江大桥：1987 年通车的公铁两用钢桁架桥，公路在上、单线铁路在下，全长 1576m。 */
function buildXjBridge(s: Site) {
  const [x, z] = P.xjBridge;
  const L = 1576;
  const roadY = 26;
  const railY = 12;
  const half = 8.4;
  const panel = 11;
  const n = Math.round(L / panel);
  // 展廊里的江面
  s.b.gloss = true;
  s.b.box(x, 0.02, z, L + 60, 0.05, 130, [0.17, 0.30, 0.32]);
  s.b.gloss = false;
  s.b.box(x, -0.6, z + 67, L + 60, 1.2, 6, C.stoneDark);
  s.b.box(x, -0.6, z - 67, L + 60, 1.2, 6, C.stoneDark);
  // 公路桥面（车行道 9m + 两侧 1m 人行道）
  s.b.box(x, roadY, z, L, 0.85, 15.2, C.concrete);
  s.b.box(x, roadY + 0.44, z, L, 0.08, 13.8, C.concreteDark);
  for (const sz of [-1, 1]) {
    s.b.box(x, roadY + 0.86, z + sz * 7.4, L, 1.05, 0.55, C.white);
  }
  // 铁路层：道床 + 单线双轨，两侧各 3m 非机动车道
  s.b.box(x, railY, z, L, 0.55, 5.6, C.concreteDark);
  for (const r of [-0.7175, 0.7175]) s.b.box(x, railY + 0.62, z + r, L, 0.18, 0.14, C.tileDark);
  for (const sz of [-1, 1]) s.b.box(x, railY + 0.3, z + sz * 6.4, L, 0.32, 3.0, C.concrete);
  // 两片钢桁架：上下弦 + 竖杆 + 斜腹杆
  const top = roadY - 0.45;
  const bot = railY - 0.25;
  for (const sz of [-1, 1]) {
    const zz = z + sz * half;
    s.b.box(x, top, zz, L, 0.95, 0.95, C.tileDark);
    s.b.box(x, bot, zz, L, 1.05, 1.05, C.tileDark);
    for (let i = 0; i <= n; i++) {
      const px = x - L / 2 + i * panel;
      s.b.box(px, bot, zz, 0.72, top - bot, 0.72, C.tileDark);
      if (i < n) {
        const dir = i % 2 === 0 ? 1 : -1;
        s.b.bar([px, bot, zz], [px + panel * dir, top, zz], 0.5, 0.5, C.tileDark);
      }
    }
  }
  // 下平联：每个节间一道横梁
  for (let i = 0; i <= n; i++) {
    s.b.box(x - L / 2 + i * panel, bot, z, 0.6, 0.6, half * 2, C.tileDark);
  }
  // 重力式桥墩（每 10 个节间一座，含主通航孔两侧）
  for (let i = 0; i <= n; i += 10) {
    const px = x - L / 2 + i * panel;
    s.b.box(px, 0, z, 9.4, railY - 0.5, 14.5, C.concrete);
    s.b.box(px, railY - 0.5, z, 11.2, 1.2, 16.2, C.concrete);
  }
}

/** 文明塔：高要南岸的明代八角七层楼阁式砖塔，高约 45m，青砖塔身、红砂岩腰檐。 */
function buildWenming(s: Site) {
  const [x, z] = P.wenming;
  const y = terrace(s, x, z, s.gallery ? 24 : 30, s.gallery ? 24 : 30, 12, { maxH: 0.8, pave: true });
  s.b.prism(x, y, z, 7.4, 0.55, C.stone, 8);
  s.b.prism(x, y + 0.55, z, 6.8, 0.8, C.stoneDark, 8);
  s.b.railingRing(x, y + 0.55, z, 7.1, 8, 0.8, C.stone);
  let yy = y + 1.35;
  const sides = 8;
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const r = 5.0 - 1.85 * t;
    const h = 4.5 - 1.35 * t;
    // 须弥座 + 青砖塔身
    s.b.prism(x, yy, z, r + 0.2, 0.34, C.stone, sides);
    s.b.prism(x, yy + 0.34, z, r, h - 0.34, C.concrete, sides);
    // 转角倚柱（红砂岩）
    for (let k = 0; k < sides; k++) {
      const a = ((k + 0.5) / sides) * Math.PI * 2;
      s.b.prism(x + Math.cos(a) * (r - 0.05), yy + 0.5, z + Math.sin(a) * (r - 0.05), 0.22, h - 0.6, C.trimRed, 4);
    }
    // 四面券门（明层设门，暗层做假门）
    const apo = r * Math.cos(Math.PI / sides);
    const dh = Math.min(2.4, h - 1.1);
    for (let k = 0; k < 4; k++) {
      const a = ((k + 0.5) / 4) * Math.PI * 2;
      const px = x + Math.cos(a) * (apo + 0.03);
      const pz = z + Math.sin(a) * (apo + 0.03);
      const yaw = a + Math.PI / 2;
      s.b.boxRot(px, yy + 0.62, pz, 1.42, dh + 0.14, 0.12, C.trimRed, yaw);
      s.b.boxRot(px, yy + 0.7, pz, 1.1, dh - 0.08, 0.08, C.woodDark, yaw);
    }
    // 腰檐：红砂岩檐口 + 灰瓦
    s.b.eaveRing(x, yy + h, z, r + 0.34, r + 1.5, 0.62, sides, C.tileSlate, {
      upturn: 0.42,
      tiles: 0.42,
    });
    yy += h + 0.62;
  }
  // 攒尖顶 + 塔刹
  s.b.roofPyramid(x, yy, z, 3.15, 3.9, sides, C.tileSlate, { tiles: 0.42, upturn: 0.34 });
  s.b.prism(x, yy + 3.9, z, 0.9, 0.9, C.stoneDark, sides, 0.7);
  s.b.prism(x, yy + 4.8, z, 0.62, 0.16, C.gold, sides);
  for (let k = 0; k < 3; k++) s.b.prism(x, yy + 5.0 + k * 0.36, z, 0.5 - k * 0.11, 0.1, C.goldBright, sides);
  s.b.prism(x, yy + 5.2, z, 0.26, 3.6, C.gold, sides, 0.05);
  s.b.prism(x, yy + 8.8, z, 0.13, 0.9, C.goldBright, sides);
  s.plaques.push({ text: '文明塔', x, y: y + 2.3, z: z + 5.6, w: 3.0, h: 0.9, bg: '#1b2a3a', fg: '#eddaa8' });
}

/** 南广铁路西江特大桥：450m 中承式钢箱提篮拱，全长 618.3m，红色拱肋、双线铁路从拱中穿过。 */
function buildNgBridge(s: Site) {
  const [x, z] = P.ngBridge;
  const L = 618.3;
  const span = 450;
  const hs = span / 2;
  const deckY = 36;
  const crown = 97;
  const RED: [number, number, number] = [0.60, 0.17, 0.14];
  // 江面
  s.b.gloss = true;
  s.b.box(x, 0.02, z, L + 80, 0.05, 150, [0.17, 0.30, 0.32]);
  s.b.gloss = false;
  s.b.box(x, -0.6, z + 76, L + 80, 1.2, 6, C.stoneDark);
  s.b.box(x, -0.6, z - 76, L + 80, 1.2, 6, C.stoneDark);
  // 桥面：双线铁路箱梁 + 四道轨
  s.b.box(x, deckY, z, L, 3.2, 13.4, C.concrete);
  s.b.box(x, deckY + 3.2, z, L, 0.08, 12.0, C.concreteDark);
  s.b.box(x, deckY - 0.5, z, L, 0.6, 14.6, C.concreteDark);
  for (const r of [-4.4, -3.0, 3.0, 4.4]) {
    s.b.box(x, deckY + 3.3, z + r, L, 0.18, 0.14, C.tileDark);
  }
  // 拱肋：抛物线 + 提篮（拱脚 ±15、拱顶 ±6）
  const arcY = (u: number) => 2.0 + (crown - 2.0) * (1 - u * u);
  const ribZ = (u: number) => 6 + 9 * u * u;
  const N = 40;
  for (const sx of [-1, 1]) {
    for (let i = 0; i < N; i++) {
      const u0 = -1 + (2 * i) / N;
      const u1 = -1 + (2 * (i + 1)) / N;
      const y0 = arcY(u0);
      const y1 = arcY(u1);
      const z0 = z + sx * ribZ(u0);
      const z1 = z + sx * ribZ(u1);
      const p0 = x + hs * u0;
      const p1 = x + hs * u1;
      const d0 = 4.6 - 1.6 * Math.abs(u0);
      const d1 = 4.6 - 1.6 * Math.abs(u1);
      const w = 2.1;
      // 四个面：外/内/上/下
      s.b.quadW([p0, y0 - d0, z0 - w], [p1, y1 - d1, z1 - w], [p1, y1 + d1, z1 - w], [p0, y0 + d0, z0 - w], RED, [x, y0, z]);
      s.b.quadW([p0, y0 - d0, z0 + w], [p1, y1 - d1, z1 + w], [p1, y1 + d1, z1 + w], [p0, y0 + d0, z0 + w], RED, [x, y0, z]);
      s.b.quadW([p0, y0 + d0, z0 - w], [p1, y1 + d1, z1 - w], [p1, y1 + d1, z1 + w], [p0, y0 + d0, z0 + w], RED, [x, y0, z]);
      s.b.quadW([p0, y0 - d0, z0 - w], [p1, y1 - d1, z1 - w], [p1, y1 - d1, z1 + w], [p0, y0 - d0, z0 + w], RED, [x, y0, z]);
    }
  }
  // 吊杆：拱肋到桥面，竖向密排
  for (let i = -14; i <= 14; i++) {
    const px = x + (i * span) / 30;
    const u = (px - x) / hs;
    const ay = arcY(u);
    if (ay < deckY + 3) continue;
    for (const sx of [-1, 1]) {
      s.b.bar([px, ay, z + sx * ribZ(u)], [px, deckY + 0.6, z + sx * ribZ(u)], 0.16, 0.16, C.white);
    }
  }
  // 拱脚与端墩
  for (const sx of [-1, 1]) {
    s.b.box(x + sx * hs, 0, z, 13, deckY, 30, C.concrete);
    s.b.box(x + sx * (hs - 3), deckY - 1.6, z, 10, 1.6, 22, C.concrete);
  }
  // 引桥墩
  for (let i = 1; i <= 4; i++) {
    for (const sx of [-1, 1]) {
      const px = x + sx * (hs + i * 24);
      if (Math.abs(px - x) > L / 2) continue;
      s.b.prism(px, 0, z + 4.6, 2.0, deckY - 1.1, C.concrete, 10);
      s.b.prism(px, 0, z - 4.6, 2.0, deckY - 1.1, C.concrete, 10);
      s.b.box(px, deckY - 1.4, z, 2.4, 0.8, 12, C.concrete);
    }
  }
}

/** 金马大桥：独塔双索面组合梁斜拉桥，H 形塔高 132m，主桥 736m，全长 1936.6m，桥宽 23.75m。 */
function buildJinmaBridge(s: Site) {
  const [x, z] = P.jinma;
  const L = 1936.6;
  const deck = 26;
  const W = 23.75;
  const towerX = x + 150;
  // 江面
  s.b.gloss = true;
  s.b.box(x, 0.02, z, L + 60, 0.05, 150, [0.17, 0.30, 0.32]);
  s.b.gloss = false;
  s.b.box(x, -0.6, z + 76, L + 60, 1.2, 6, C.stoneDark);
  s.b.box(x, -0.6, z - 76, L + 60, 1.2, 6, C.stoneDark);
  // 主梁
  s.b.box(x - 40, deck - 1.3, z, L - 20, 2.4, 13.5, C.concrete);
  s.b.box(x - 40, deck - 0.3, z, L - 20, 0.7, W, C.concrete);
  s.b.box(x - 40, deck + 0.06, z, L - 20, 0.08, W - 2.4, C.concreteDark);
  for (const sz of [-1, 1]) {
    s.b.box(x - 40, deck + 0.55, z + sz * (W / 2 - 0.3), L - 20, 1.1, 0.6, C.white);
  }
  // 独塔：H 形，132m，三道横梁
  const yT = 132;
  for (const sz of [-1, 1]) {
    const zz = z + sz * 12;
    s.b.box(towerX, 0, zz, 5.2, yT, 4.2, C.concrete);
    s.b.prism(towerX, 0, zz, 8.6, 3.0, C.stoneDark, 12, 7.4);
  }
  for (const [yy, hh] of [
    [yT - 4, 5.5],
    [yT * 0.62, 4.4],
    [8, 3.4],
  ] as const) {
    s.b.box(towerX, yy, z, 7.2, hh, 26, C.concrete);
  }
  // 双索面：两侧各 14 根，主跨长、边跨短
  for (const sz of [-1, 1]) {
    const zz = z + sz * 10.6;
    for (let i = 0; i < 24; i++) {
      const ty = yT * (0.46 + i * 0.021);
      const dx = 20 + i * 18;
      s.b.bar([towerX - 1.4, ty, zz], [towerX - dx, deck + 1.4, zz], 0.16, 0.16, C.white);
      s.b.bar([towerX + 1.4, ty, zz], [towerX + Math.min(dx * 0.2, 78), deck + 1.4, zz], 0.16, 0.16, C.white);
    }
  }
  // 引桥墩
  for (let i = -14; i <= 14; i++) {
    const px = x + i * 62;
    if (Math.abs(px - towerX) < 30) continue;
    if (Math.abs(px - x) > L / 2 - 30) continue;
    for (const sz of [-1, 1]) s.b.prism(px, 0, z + sz * 4.9, 1.9, deck - 2.1, C.concrete, 10);
    s.b.box(px, deck - 2.4, z, 3.0, 0.9, 12.2, C.concrete);
  }
}

/** 江肇西江特大桥：三塔双索面斜拉桥，主跨 2×320m，塔高 100m、通航净高 18m。 */
function buildJiangzhaoBridge(s: Site) {
  const [x, z] = P.jiangzhao;
  const L = 980;
  const deck = 22;
  const W = 33;
  // 江面
  s.b.gloss = true;
  s.b.box(x, 0.02, z, L + 60, 0.05, 140, [0.17, 0.30, 0.32]);
  s.b.gloss = false;
  s.b.box(x, -0.6, z + 71, L + 60, 1.2, 6, C.stoneDark);
  s.b.box(x, -0.6, z - 71, L + 60, 1.2, 6, C.stoneDark);
  // 主梁
  s.b.box(x, deck - 1.4, z, L, 2.6, 13.2, C.concrete);
  s.b.box(x, deck - 0.4, z, L, 0.9, W, C.concrete);
  s.b.box(x, deck + 0.04, z, L, 0.08, W - 2.4, C.concreteDark);
  for (const sz of [-1, 1]) {
    s.b.box(x, deck + 0.55, z + sz * (W / 2 - 0.32), L, 1.1, 0.64, C.white);
  }
  s.b.box(x, deck + 0.5, z, L, 0.9, 1.5, C.white);
  const yT = deck + 100;
  // 三座 H 形塔
  for (const cx of [x - 320, x, x + 320]) {
    for (const sz of [-1, 1]) {
      const zz = z + sz * 11;
      s.b.box(cx, 0, zz, 4.4, yT, 3.6, C.white);
    }
    for (const [yy, hh] of [
      [yT - 5, 4.6],
      [yT * 0.6, 3.6],
      [deck + 8, 3.0],
    ] as const) {
      s.b.box(cx, yy, z, 4.6, hh, 22.4, C.white);
    }
    s.b.prism(cx, 0, z, 12.0, 2.2, C.stoneDark, 16, 11.0);
  }
  // 双索面
  for (const cx of [x - 320, x, x + 320]) {
    for (const sz of [-1, 1]) {
      const zz = z + sz * 12.4;
      for (let i = 0; i < 11; i++) {
        const ty = yT * (0.58 + i * 0.033);
        const dx = 22 + i * 13;
        for (const sx of [-1, 1]) {
          if (cx + sx * dx > x + L / 2 || cx + sx * dx < x - L / 2) continue;
          s.b.bar([cx + sx * 1.2, ty, zz], [cx + sx * dx, deck + 1.4, zz], 0.15, 0.15, C.white);
        }
      }
    }
  }
  // 引桥墩
  for (let i = -9; i <= 9; i++) {
    const px = x + i * 52;
    if (Math.min(Math.abs(px - (x - 320)), Math.abs(px - x), Math.abs(px - (x + 320))) < 26) continue;
    if (Math.abs(px - x) > L / 2 - 26) continue;
    for (const sz of [-1, 1]) s.b.prism(px, 0, z + sz * 5.2, 1.95, deck - 2.2, C.concrete, 10);
    s.b.box(px, deck - 2.5, z, 3.1, 0.9, 13.2, C.concrete);
  }
}

/** 文昌阁：六角三层，形似竖立的毛笔。 */
function buildWenchang(s: Site) {
  const [x, z] = P.wenchang;
  const y = terrace(s, x, z, 18, 18, 9, { maxH: 0.6, pave: true, steps: false });
  // 六角石台基 + 栏杆 + 正面踏跺
  s.b.prism(x, y, z, 4.35, 0.92, C.stone, 6);
  s.b.prism(x, y + 0.92, z, 4.05, 0.16, C.stoneDark, 6);
  s.b.railingRing(x, y + 1.08, z, 3.9, 6, 0.8, C.stone);
  s.b.stairs(x, y, z + 4.55, 3.4, 5, 0.17, 0.46, C.stone, 1);

  let yy = y + 1.08;
  const rad = [3.95, 3.55, 3.15];
  for (let i = 0; i < 3; i++) {
    const r = rad[i];
    const h = i === 2 ? 3.05 : 3.3;
    // 平座栏杆浮在瓦面上反而更假；改做一道深色楼板枋，读得出层间关系
    if (i > 0) s.b.prism(x, yy - 0.08, z, r + 0.66, 0.16, C.woodDark, 6);
    // 墙身 + 上下白腰带
    s.b.prism(x, yy, z, r, h, C.red, 6);
    s.b.prism(x, yy + h - 0.18, z, r + 0.03, 0.18, C.plaster, 6);
    s.b.prism(x, yy, z, r + 0.03, 0.12, C.plaster, 6);
    // 六面门窗：面心在 30°+k·60°，坐在棱角上只会露一条黑缝
    const ap = r * Math.cos(Math.PI / 6);
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + (k / 6) * Math.PI * 2;
      const yaw = Math.PI / 2 - a;
      const px = x + Math.cos(a) * (ap + 0.08);
      const pz = z + Math.sin(a) * (ap + 0.08);
      const isDoor = i === 0 && k === 5; // +Z 面开板门
      const w = isDoor ? 1.5 : 1.2;
      const hh = isDoor ? 2.5 : 1.35;
      const y0 = yy + (isDoor ? 0 : 1.0);
      s.b.boxRot(px, y0, pz, w + 0.3, hh + 0.26, 0.1, C.stone, yaw);
      s.b.boxRot(
        x + Math.cos(a) * (ap + 0.14),
        y0 + 0.13,
        z + Math.sin(a) * (ap + 0.14),
        w,
        hh,
        0.08,
        isDoor ? C.redDark : C.wood,
        yaw
      );
      if (!isDoor) {
        // 窗棂：竖三横二，别让窗芯是一整块木板
        for (const f of [-0.36, 0, 0.36]) {
          s.b.boxRot(
            x + Math.cos(a) * (ap + 0.2) - Math.sin(a) * w * f,
            y0 + 0.13,
            z + Math.sin(a) * (ap + 0.2) + Math.cos(a) * w * f,
            0.07,
            hh,
            0.05,
            C.woodDark,
            yaw
          );
        }
        for (const f of [-0.28, 0.28]) {
          s.b.boxRot(
            x + Math.cos(a) * (ap + 0.2),
            y0 + 0.13 + hh * (0.5 + f),
            z + Math.sin(a) * (ap + 0.2),
            w,
            0.07,
            0.05,
            C.woodDark,
            yaw
          );
        }
      }
    }
    // 斗拱环收在檐下，别让金斗从瓦面上冒出来
    s.b.dougongRing(x, yy + h - 0.62, z, r + 0.3, 6, C.greenGlazeDark, C.gold);
    // 腰檐
    s.b.eaveRing(x, yy + h, z, r + 0.45, r + 1.55, 0.55, 6, C.tileBlue, {
      upturn: 0.28,
      tiles: 0.45,
    });
    // 上一层的平座栏杆已在下层循环开头落位
    yy += h + 0.42;
  }
  // 攒尖顶 + 宝顶
  s.b.roofPyramid(x, yy, z, 3.95, 3.4, 6, C.tileBlue, { tiles: 0.45, upturn: 0.4 });
  s.b.prism(x, yy + 3.3, z, 0.34, 0.34, C.greenGlazeDark, 6);
  s.b.prism(x, yy + 3.64, z, 0.24, 0.62, C.gold, 6);
  s.b.prism(x, yy + 4.26, z, 0.13, 0.95, C.goldBright, 6, 0.02);
  s.plaques.push({ text: '文昌阁', x, y: y + 3.1, z: z + 3.52, w: 2.2, h: 0.7, bg: '#1b2a3a', fg: '#eddaa8' });
}

/* ------------------------------- 宋城墙 ------------------------------- */

/** 一段真实走向的城墙：收分、砖缝、雉堞、箭孔、马道。 */
function wallAlong(s: Site, pts: number[][], outward: [number, number], shift = 0, gate?: [number, number]) {
  const p: number[][] = [];
  for (const q of pts) {
    if (!p.length || Math.hypot(q[0] - p[p.length - 1][0], q[1] - p[p.length - 1][1]) > 0.5) p.push(q);
  }
  if (p.length < 2) return;
  let y = Infinity;
  for (const q of p) y = Math.min(y, s.geo.groundAt(q[0], q[1]));
  y -= 0.6;
  const TH = 5.4;
  const H = 7.2;
  const ox = outward[0] * shift;
  const oz = outward[1] * shift;
  for (let i = 1; i < p.length; i++) {
    const x1 = p[i - 1][0], z1 = p[i - 1][1];
    const x2 = p[i][0], z2 = p[i][1];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 0.4) continue;
    const ux = (x2 - x1) / len, uz = (z2 - z1) / len;
    const yaw = Math.atan2(uz, ux);
    let segs: [number, number][] = [[0, len]];
    if (gate) {
      const t = (gate[0] - x1) * ux + (gate[1] - z1) * uz;
      const perp = Math.abs((gate[0] - x1) * uz - (gate[1] - z1) * ux);
      if (perp < 16 && t > -9 && t < len + 9) {
        segs = [[0, Math.max(0, t - 9)], [Math.min(len, t + 9), len]];
      }
    }
    for (const [a, b] of segs) {
      if (b - a < 1) continue;
      const steps = Math.max(1, Math.ceil((b - a) / 4));
      for (let k = 0; k < steps; k++) {
        const t0 = a + ((b - a) * k) / steps;
        const t1 = a + ((b - a) * (k + 1)) / steps;
        const tm = (t0 + t1) / 2;
        const px = x1 + ux * tm + ox;
        const pz = z1 + uz * tm + oz;
        const segLen = t1 - t0;
        // 主体（下宽上窄）
        s.b.boxRot(px, y + 1.2, pz, segLen + 0.12, H - 1.2, TH - 0.8, C.brickGrey, yaw);
        s.b.boxRot(px, y, pz, segLen + 0.15, 1.2, TH, C.stoneDark, yaw);
        // 马道
        s.b.boxRot(px, y + H, pz, segLen + 0.2, 0.3, TH - 1.2, C.stone, yaw);
        // 砖缝
        for (let c = 1; c <= 8; c++) {
          s.b.boxRot(px, y + 1.2 + c * 0.85, pz + outward[1] * (TH / 2 - 0.4), segLen, 0.06, 0.08, C.stoneLine, yaw);
        }
        // 外侧雉堞（每 2.5m 一个垛口）
        const n = Math.max(1, Math.round(segLen / 2.5));
        for (let m = 0; m < n; m++) {
          const tt = ((m + 0.5) / n) * segLen;
          const mx = x1 + ux * (t0 + tt) + ox + outward[0] * (TH / 2 - 0.42);
          const mz = z1 + uz * (t0 + tt) + oz + outward[1] * (TH / 2 - 0.42);
          s.b.boxRot(mx, y + H + 0.3, mz, 1.5, 0.95, 0.55, C.brickGrey, yaw);
          s.b.boxRot(mx, y + H + 0.3, mz, 1.3, 0.25, 0.44, C.stoneDark, yaw);
        }
        // 内侧女墙
        s.b.boxRot(
          px - outward[0] * (TH / 2 - 0.35),
          y + H + 0.3,
          pz - outward[1] * (TH / 2 - 0.35),
          segLen,
          0.75,
          0.5,
          C.brickGrey,
          yaw
        );
        // 箭孔
        if (k % 2 === 0) {
          s.b.boxRot(px + outward[0] * (TH / 2 - 0.46), y + 3.4, pz + outward[1] * (TH / 2 - 0.46), 0.18, 0.8, 0.06, C.woodDark, yaw);
        }
      }
    }
  }
}

/** 宋城墙：沿真实路网闭环。展厅模式用一段 L 形示范墙。 */
function buildSongWall(s: Site) {
  if (s.demo || !s.geo.roads || !s.geo.roads.length) {
    const demo = [
      [[-62, 2], [-8, 2]],
      [[8, 2], [56, 2]],
      [[56, 2], [56, -44]],
    ];
    for (const line of demo) wallAlong(s, line, line[0][1] === 2 ? [0, 1] : [1, 0], 0);
    // 城门：城台 + 券洞 + 城楼（原来只是一块平板压在缺口上，读不出"城门"）
    const GH = 8.6, GD = 7.2, OW = 6.6, SPR = 2.3, R = 3.3;
    for (const sx of [-1, 1]) {
      const pw = (17.6 - OW) / 2;
      s.b.box(sx * (OW / 2 + pw / 2), -0.6, 2, pw, GH + 0.6, GD, C.brickGrey);
      s.b.box(sx * (OW / 2 + pw / 2), GH - 0.35, 2, pw + 0.1, 0.35, GD + 0.3, C.stone);
    }
    // 券上墙：0.55m 竖条拟合半圆，正面才是有弧度的门洞
    const N = 12;
    for (let i = 0; i < N; i++) {
      const x0 = -R + (i / N) * 2 * R;
      const x1 = -R + ((i + 1) / N) * 2 * R;
      const xm = (x0 + x1) / 2;
      const ya = SPR + Math.sqrt(Math.max(0, R * R - xm * xm));
      s.b.box(xm, ya, 2, x1 - x0 + 0.03, GH - 0.35 - ya, GD, C.brickGrey);
    }
    // 券脸石圈（沿弧线摆小段，远看是一圈白石）
    for (let i = 0; i < 10; i++) {
      const am = Math.PI * ((i + 0.5) / 10);
      const px = Math.cos(am) * (R + 0.18);
      const py = SPR + Math.sin(am) * (R + 0.18);
      for (const sz of [-1, 1]) {
        s.b.box(px, py - 0.22, 2 + sz * (GD / 2 - 0.1), 0.62, 0.44, 0.2, C.stone);
      }
    }
    for (const sx of [-1, 1]) {
      s.b.box(sx * (R + 0.18), 0, 2 - GD / 2 + 0.1, 0.42, SPR + 0.2, 0.2, C.stone);
      s.b.box(sx * (R + 0.18), 0, 2 + GD / 2 - 0.1, 0.42, SPR + 0.2, 0.2, C.stone);
    }
    // 门洞内壁（压暗，读成进深）
    s.b.box(0, 0, 2, OW - 0.2, SPR + R - 0.2, GD - 0.9, C.woodDark);
    // 马道 + 城楼台明
    s.b.box(0, GH, 2, 17.6, 0.35, GD - 0.4, C.stone);
    // 城楼
    s.b.box(0, GH + 0.35, 2, 12.6, 0.5, 5.6, C.stoneDark);
    s.b.box(0, GH + 0.85, 2, 11.2, 3.6, 4.6, C.red);
    s.b.box(0, GH + 4.25, 2, 11.4, 0.3, 4.8, C.plaster);
    for (let i = 0; i <= 6; i++) {
      const px = -5.1 + i * 1.7;
      s.b.box(px, GH + 0.85, 2 + 2.55, 0.34, 3.4, 0.34, C.redColumn);
    }
    s.b.dougongRect(0, GH + 4.45, 2, 12.2, 5.2, C.green, C.gold);
    s.b.roofHip(0, GH + 4.85, 2, 14.4, 6.6, 2.2, C.tile, {
      ridge: 8.5,
      upturn: 0.62,
      tiles: 0.58,
      ridgeColor: C.tileDark,
    });
    s.b.railingRect(0, GH + 0.35, 2, 13, 5.8, 0.65, C.woodDark);
    s.plaques.push({ text: '宋城墙', x: 0, y: GH + 2.1, z: 2 + 2.36, w: 3.2, h: 0.9, bg: '#1c232b', fg: '#e8d6a6' });
    return;
  }
  const roads = s.geo.roads;
  const collect = (names: string[], x0: number, x1: number, z0: number, z1: number) => {
    const out: number[][][] = [];
    for (const r of roads) {
      if (!r.n || !names.includes(r.n) || r.b || r.u) continue;
      const q = r.x.filter((pt) => pt[0] >= x0 && pt[0] <= x1 && pt[1] >= z0 && pt[1] <= z1);
      if (q.length >= 2) out.push(q);
    }
    return out;
  };
  const dedupe = (polys: number[][][], axis: 0 | 1, dir: 1 | -1) => {
    const key = axis === 0 ? 1 : 0;
    const span = (q: number[][]) => {
      let a = Infinity, b = -Infinity;
      for (const pt of q) { if (pt[key] < a) a = pt[key]; if (pt[key] > b) b = pt[key]; }
      return [a, b] as [number, number];
    };
    const mean = (q: number[][]) => q.reduce((a, pt) => a + pt[axis], 0) / q.length;
    const arr = polys.slice().sort((a, b) => dir * (mean(a) - mean(b)));
    const kept: number[][][] = [];
    const spans: [number, number][] = [];
    for (const q of arr) {
      const sp = span(q);
      let dup = false;
      for (const k of spans) {
        const ov = Math.min(sp[1], k[1]) - Math.max(sp[0], k[0]);
        if (ov > 0.6 * Math.min(sp[1] - sp[0], k[1] - k[0])) { dup = true; break; }
      }
      if (!dup) { kept.push(q); spans.push(sp); }
    }
    return kept;
  };
  const north = dedupe(collect(['宋城一路', '宋城二路'], -5100, -3851, -320, -150), 1, -1);
  const south = dedupe(collect(['城中路'], -5100, -3800, -10, 150), 1, 1);
  const east = dedupe(collect(['睦民路'], -3900, -3780, -260, 220), 0, 1);
  const west = dedupe(collect(['康乐南路'], -5100, -5000, -250, 40), 0, -1);
  const se = collect(['正东路'], -4000, -3800, 120, 200);
  for (const q of north) wallAlong(s, q, [0, -1], 7);
  for (const q of east) wallAlong(s, q, [1, 0], 7);
  for (const q of south) wallAlong(s, q, [0, 1], 7, P.liqiao);
  for (const q of se) wallAlong(s, q, [0.7, 0.7], 7);
  for (const q of west) wallAlong(s, q, [-1, 0], 7);

  const endOf = (polys: number[][][], axis: 0 | 1, dir: 1 | -1) => {
    let best: number[] | null = null;
    for (const q of polys) for (const pt of q) {
      if (!best || dir * (pt[axis] - best[axis]) > 0) best = pt;
    }
    return best;
  };
  const nW = endOf(north, 0, -1);
  const wN = endOf(west, 1, -1);
  const wS = endOf(west, 1, 1);
  const sW = endOf(south, 0, -1);
  if (nW && wN) wallAlong(s, [nW, wN], [0, -1], 7);
  if (wS && sW) wallAlong(s, [wS, sW], [-1, 0], 7);
}

/* -------------------------------- 注册表 -------------------------------- */

export interface LandmarkDef {
  id: string;
  name: string;
  en: string;
  /** 名义总高（m），用于展厅标签 */
  height: number;
  build: (s: Site) => void;
  /** 展厅行：0 = 北排，1 = 南排 */
  /** 0/1 = 地标大道两排，2 = 桥区（沿 Z 并排、各自居中） */
  row: number;
}

export const LANDMARK_DEFS: LandmarkDef[] = [
  { id: 'piyun', name: '披云楼', en: 'Piyun Tower', height: 28, build: buildPiyun, row: 0 },
  { id: 'chongxi', name: '崇禧塔', en: 'Chongxi Pagoda', height: 57.5, build: buildChongxi, row: 0 },
  { id: 'yuejiang', name: '阅江楼', en: 'Yuejiang Tower', height: 26, build: buildYuejiang, row: 0 },
  { id: 'liqiao', name: '丽谯楼', en: 'Liqiao Tower', height: 18, build: buildLiqiao, row: 0 },
  { id: 'wenchang', name: '文昌阁', en: 'Wenchang Pavilion', height: 15, build: buildWenchang, row: 0 },
  { id: 'meian', name: '梅庵', en: 'Mei An Temple', height: 16, build: buildMeian, row: 0 },
  { id: 'songwall', name: '宋城墙', en: 'Song City Wall', height: 9, build: buildSongWall, row: 0 },
  { id: 'qixing', name: '七星岩牌坊', en: 'Qixingyan Archway', height: 12.5, build: buildQixing, row: 1 },
  { id: 'dinghu', name: '鼎湖山牌坊', en: 'Dinghushan Archway', height: 17.0, build: buildDinghu, row: 1 },
  { id: 'baogong', name: '包公祠', en: 'Bao Gong Shrine', height: 18, build: buildBaogong, row: 1 },
  { id: 'qingyun', name: '庆云寺', en: 'Qingyun Temple', height: 26, build: buildQingyun, row: 1 },
  { id: 'liuzu', name: '六祖寺', en: 'Liuzu Temple', height: 30, build: buildLiuzu, row: 1 },
  { id: 'east', name: '肇庆东站', en: 'Zhaoqing East Station', height: 24, build: buildEastStation, row: 1 },
  { id: 'dinghudong', name: '鼎湖东站', en: 'Dinghudong Station', height: 18, build: buildDinghudong, row: 1 },
    { id: 'zhaoqing', name: '肇庆站', en: 'Zhaoqing Railway Station', height: 21, build: buildZhaoqingStation, row: 1 },
    { id: 'dinghushan', name: '鼎湖山站', en: 'Dinghushan Railway Station', height: 14, build: buildDinghushanStation, row: 1 },
  { id: 'wenming', name: '文明塔', en: 'Wenming Pagoda', height: 45, build: buildWenming, row: 0 },
  { id: 'yjbridge', name: '阅江大桥', en: 'Yuejiang Bridge', height: 104, build: buildYjBridge, row: 2 },
  { id: 'xjbridge', name: '西江大桥', en: 'Xijiang Bridge', height: 26, build: buildXjBridge, row: 2 },
  { id: 'ngbridge', name: '南广铁路西江特大桥', en: 'Nanguang Arch Bridge', height: 97, build: buildNgBridge, row: 2 },
  { id: 'jinma', name: '金马大桥', en: 'Jinma Bridge', height: 132, build: buildJinmaBridge, row: 2 },
  { id: 'jiangzhao', name: '江肇西江特大桥', en: 'Jiangzhao Bridge', height: 122, build: buildJiangzhaoBridge, row: 2 },
];

export function buildLandmark(def: LandmarkDef, geo: LandmarkGeo, opts?: { gallery?: boolean; demo?: boolean }) {
  const s: Site = { b: new Solid(), geo, plaques: [], gallery: opts?.gallery, demo: opts?.demo };
  def.build(s);
  return s;
}



