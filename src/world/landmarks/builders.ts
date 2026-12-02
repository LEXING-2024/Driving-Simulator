import { C, C3, LandmarkGeo, Site, Solid, terrace } from './kit';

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

/** 鼎湖山牌坊：六柱五间、花岗岩、灰瓦叠檐、叶剑英题"鼎湖山"。 */
function buildDinghu(s: Site) {
  const [x, z] = P.dinghu;
  // 世界模式保留真实广场与 -73.8° 朝向；展厅模式必须正对 +Z，否则拍到的是侧棱。
  const tx = s.gallery ? x : 6727.3;
  const tz = s.gallery ? z : -12143.9;
  const tYaw = s.gallery ? 0 : (16.2 * Math.PI) / 180;
  s.b.setYaw(tx, tz, tYaw);
  const y = terrace(s, tx, tz, s.gallery ? 46 : 80, s.gallery ? 24 : 26, 32, {
    pave: true,
    trees: 0,
    maxH: 0.2,
    flush: true,
    treeRow: 'sides',
  });
  s.b.clearYaw();

  const yaw = s.gallery ? 0 : (-73.8 * Math.PI) / 180;
  s.b.setYaw(x, z, yaw);

  const colX = [-15, -9.6, -4.2, 4.2, 9.6, 15];
  const colH = [7.4, 9.2, 11.0, 11.0, 9.2, 7.4];
  for (let i = 0; i < colX.length; i++) {
    const px = x + colX[i];
    const h = colH[i];
    s.b.box(px, y, z, 2.8, 0.85, 2.8, C.graniteDark);
    s.b.box(px, y + 0.85, z, 1.9, h - 0.85, 1.9, C.granite);
    // 柱身凹槽与束带
    s.b.box(px - 0.56, y + 0.9, z + 0.96, 0.18, h - 1.3, 0.04, C.graniteLine);
    s.b.box(px + 0.56, y + 0.9, z + 0.96, 0.18, h - 1.3, 0.04, C.graniteLine);
    s.b.box(px, y + h * 0.42, z, 2.0, 0.22, 2.0, C.graniteDark);
    s.b.box(px, y + h * 0.78, z, 2.0, 0.18, 2.0, C.graniteDark);
    // 柱头斗拱
    s.b.box(px, y + h - 0.55, z, 2.1, 0.3, 2.1, C.graniteDark);
    for (let k = 0; k < 3; k++) {
      s.b.box(px - 0.62 + k * 0.62, y + h - 0.25, z + 0.55, 0.3, 0.34, 0.66, C.granite);
    }
    // 柱顶石兽
    s.b.box(px, y + h + 0.05, z, 0.48, 0.5, 0.42, C.graniteDark);
  }
  const beam = (x0: number, x1: number, yy: number) => {
    const w = x1 - x0;
    s.b.box((x0 + x1) / 2, yy, z, w, 0.72, 1.15, C.granite);
    s.b.box((x0 + x1) / 2, yy + 0.72, z, w + 0.3, 0.18, 1.34, C.graniteDark);
    // 雕花板
    const n = Math.max(2, Math.round(w / 1.4));
    for (let i = 0; i < n; i++) {
      const px = x0 + 0.5 + ((w - 1.0) * i) / Math.max(1, n - 1);
      s.b.box(px, yy + 0.16, z + 0.58, 0.55, 0.4, 0.05, C.graniteDark);
      s.b.box(px, yy + 0.22, z + 0.6, 0.32, 0.2, 0.04, C.granite);
    }
  };
  beam(x - 4.2, x + 4.2, y + 10.2);
  beam(x - 9.6, x - 4.2, y + 8.4);
  beam(x + 4.2, x + 9.6, y + 8.4);
  beam(x - 15, x - 9.6, y + 6.6);
  beam(x + 9.6, x + 15, y + 6.6);

  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  s.plaques.push({
    text: '鼎湖山',
    x: x - 0.62 * sn,
    y: y + 10.38,
    z: z + 0.62 * c,
    w: 5.2,
    h: 1.7,
    bg: '#3b3a35',
    fg: '#efd08a',
    rot: -yaw,
  });
  const band = (cx: number, yy: number, w: number) => {
    s.b.box(cx, yy, z, w * 0.9, 0.46, 1.5, C.graniteDark);
    for (let i = 0; i < 8; i++) {
      s.b.box(cx - w * 0.37 + i * ((w * 0.74) / 7), yy + 0.46, z + 0.62, 0.34, 0.28, 0.55, C.granite);
    }
  };
  band(x, y + 10.55, 10.6);
  band(x - 6.9, y + 8.8, 6.2);
  band(x + 6.9, y + 8.8, 6.2);
  band(x - 12.3, y + 7.0, 5.8);
  band(x + 12.3, y + 7.0, 5.8);
  // 灰瓦叠檐（真实是灰瓦，不是石片）
  const roof = (cx: number, yy: number, w: number, d: number, h: number) => {
    s.b.roofHip(cx, yy, z, w, d, h, C.tileBlue, {
      ridge: w * 0.55,
      upturn: 0.34,
      tiles: 0.52,
      ridgeColor: C.tileDark,
      ornament: false,
    });
    // 燕尾脊：脊端向外上方挑起，做成分段收细的尾巴，不是烟囱
    for (const sx of [-1, 1]) {
      const bx = cx + sx * (w * 0.36);
      s.b.box(bx, yy + h + 0.02, z, 0.62, 0.26, 0.3, C.tileDark);
      s.b.box(bx + sx * 0.22, yy + h + 0.24, z, 0.5, 0.28, 0.26, C.tileDark);
      s.b.box(bx + sx * 0.42, yy + h + 0.46, z, 0.36, 0.3, 0.22, C.tileDark);
      s.b.box(bx + sx * 0.58, yy + h + 0.68, z, 0.2, 0.26, 0.18, C.tileDark);
    }
  };
  roof(x, y + 11.0, 12.6, 5.8, 2.8);
  roof(x - 6.9, y + 9.2, 7.4, 4.4, 2.0);
  roof(x + 6.9, y + 9.2, 7.4, 4.4, 2.0);
  roof(x - 12.3, y + 7.4, 6.4, 4.0, 1.75);
  roof(x + 12.3, y + 7.4, 6.4, 4.0, 1.75);

  s.b.stoneLion(x - 3.4, y, z + 3.4, 1.3, Math.PI);
  s.b.stoneLion(x + 3.4, y, z + 3.4, 1.3, Math.PI);
  s.b.box(x, y - 0.15, z + 1.4, 27, 0.15, 1.2, C.granite);
  s.b.clearYaw();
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

/** 肇庆东站：现代玻璃盒子 + 弧形屋面 + 站台雨棚。 */
function buildEastStation(s: Site) {
  const [x, z] = P.east;
  const y = terrace(s, x, z, s.gallery ? 152 : 160, s.gallery ? 74 : 80, 60, { maxH: 0.7, flush: true });
  // 站房基座 + 主体
  s.b.box(x, y - 0.4, z, 124, 1.2, 36, C.stoneDark);
  s.b.box(x, y + 0.8, z, 120, 16, 32, C.concrete);
  // 玻璃幕墙（前后）
  for (const sz of [-1, 1]) {
    s.b.gloss = true;
    s.b.box(x, y + 1.2, z + sz * 16.15, 116, 14.4, 0.3, [0.31, 0.42, 0.51]);
    s.b.gloss = false;
    // 竖梃（白色金属肋，做出幕墙节奏）
    for (let i = 0; i <= 38; i++) {
      const px = x - 58 + i * (116 / 38);
      s.b.box(px, y + 1.2, z + sz * 16.36, 0.18, 14.4, 0.28, C.white);
    }
    // 横梃
    for (const hy of [5.0, 9.4, 13.4]) {
      s.b.box(x, y + hy, z + sz * 16.38, 116, 0.2, 0.3, C.white);
    }
  }
  // 侧墙玻璃
  for (const sx of [-1, 1]) s.b.box(x + sx * 60.15, y + 1.2, z, 0.3, 14.4, 31, [0.31, 0.42, 0.51]);
  // 弧形屋面：沿 X 的横向拱（正面能看到完整拱线），真正连续的曲面带
  const rise = 7.2;
  const seg = 24;
  const halfW = 62;
  s.b.gloss = true;
  for (let i = 0; i < seg; i++) {
    const x0 = -halfW + (2 * halfW * i) / seg;
    const x1 = -halfW + (2 * halfW * (i + 1)) / seg;
    const y0 = y + 17 + rise * Math.cos((x0 / halfW) * (Math.PI / 2));
    const y1 = y + 17 + rise * Math.cos((x1 / halfW) * (Math.PI / 2));
    s.b.quadW(
      [x + x0, y0, z - 17],
      [x + x0, y0, z + 17],
      [x + x1, y1, z + 17],
      [x + x1, y1, z - 17],
      C.metalRoof,
      [x, y + 12, z]
    );
  }
  s.b.gloss = false;
  // 屋面直立锁边：沿弧长每 2.4m 一道通长肋（沿 Z 通长）
  for (let i = 1; i < 18; i++) {
    const xx = -halfW + (2 * halfW * i) / 18;
    const yy = y + 17 + rise * Math.cos((xx / halfW) * (Math.PI / 2));
    s.b.box(x + xx, yy + 0.01, z, 0.16, 0.14, 34, C.concrete);
  }
  // 屋面端头封板（弧形轮廓）
  for (const sz of [-1, 1]) {
    const pz = z + sz * 17;
    for (let i = 0; i < seg; i++) {
      const x0 = -halfW + (2 * halfW * i) / seg;
      const x1 = -halfW + (2 * halfW * (i + 1)) / seg;
      const y0 = y + 17 + rise * Math.cos((x0 / halfW) * (Math.PI / 2));
      const y1 = y + 17 + rise * Math.cos((x1 / halfW) * (Math.PI / 2));
      s.b.triW([x + x0, y + 16.7, pz], [x + x0, y0, pz], [x + x1, y1, pz], C.concrete, [x, y + 20, z]);
      s.b.triW([x + x0, y + 16.7, pz], [x + x1, y1, pz], [x + x1, y + 16.7, pz], C.concrete, [x, y + 20, z]);
    }
  }
  // 入口门斗：玻璃幕墙中间开一个 22m 宽的石材门框，别让立面只有一片网格
  s.b.box(x, y + 0.8, z + 16.3, 24, 9.2, 0.7, C.white);
  s.b.box(x, y + 1.0, z + 16.42, 21.4, 8.4, 0.5, C.glass);
  for (let i = 0; i < 4; i++) {
    const px = x - 8.0 + i * 5.3;
    s.b.box(px, y + 1.0, z + 16.58, 0.22, 8.4, 0.18, C.white);
    s.b.box(px, y + 4.9, z + 16.6, 0.1, 0.6, 0.08, C.gold);
  }
  s.b.box(x, y + 9.4, z + 16.55, 23, 0.5, 0.35, C.white);
  // 入口雨棚：厚檐 + 金属收边 + 一排圆柱
  s.b.box(x, y + 11.6, z + 23, 46, 1.2, 9, C.white);
  s.b.box(x, y + 12.8, z + 23, 48, 0.4, 10.5, C.metalRoof);
  for (let i = -2; i <= 2; i++) {
    s.b.prism(x + i * 9.4, y, z + 26.5, 0.42, 11.6, C.concrete, 12, 0.38);
  }
  // 站台雨棚
  const platW = s.gallery ? 128 : 196;
  s.b.box(x, y + 9.4, z - 34, platW, 0.7, 16, C.white);
  for (let i = -5; i <= 5; i++) {
    s.b.prism(x + i * (platW / 10), y, z - 34, 0.42, 9.4, C.concrete, 18, 0.36);
  }
  // 站名：放在雨棚檐口上方，正对广场
  s.plaques.push({
    text: '肇庆东站', x, y: y + 13.6, z: z + 16.72, w: 26, h: 3.4, bg: '#16212c', fg: '#f4f8fa',
  });
  // 站前广场
  s.b.box(x, y - 0.35, z + 46, 150, 0.35, 44, C.concrete);
  for (let i = 0; i < 10; i++) s.b.box(x, y + 0.01, z + 26 + i * 4, 148, 0.02, 0.12, C.concreteDark);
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
  row: 0 | 1;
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
  { id: 'dinghu', name: '鼎湖山牌坊', en: 'Dinghushan Archway', height: 14, build: buildDinghu, row: 1 },
  { id: 'baogong', name: '包公祠', en: 'Bao Gong Shrine', height: 18, build: buildBaogong, row: 1 },
  { id: 'qingyun', name: '庆云寺', en: 'Qingyun Temple', height: 26, build: buildQingyun, row: 1 },
  { id: 'liuzu', name: '六祖寺', en: 'Liuzu Temple', height: 30, build: buildLiuzu, row: 1 },
  { id: 'east', name: '肇庆东站', en: 'Zhaoqing East Station', height: 24, build: buildEastStation, row: 1 },
];

export function buildLandmark(def: LandmarkDef, geo: LandmarkGeo, opts?: { gallery?: boolean; demo?: boolean }) {
  const s: Site = { b: new Solid(), geo, plaques: [], gallery: opts?.gallery, demo: opts?.demo };
  def.build(s);
  return s;
}


