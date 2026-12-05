import { C3, MAT, Site, siteY } from './kit';

/**
 * 鼎湖山牌坊（肇庆鼎湖山景区入口 · 罗隐路 / 东进大道口）。
 *
 * 形制按现场照片定：六柱五间，明间最高（重檐歇山 + 石匾"鼎湖山"），
 * 次间、梢间逐级递落，各是一段独立的歇山小楼；台明三级须弥座，正面一整跑踏步。
 *
 * 尺寸（本文件内局部坐标，y=0 为台面）：
 *   通面阔 26.56（明间净跨 7.0、次间 4.2、梢间 2.4，柱 1.06 见方）
 *   进深   5.86（前后两排柱，中距 4.84）
 *   通高   16.9（台面到正脊燕尾尖；正脊 16.05）
 *
 * 全部构件用 Solid 的盒 / 棱台 / 棱柱 / 任意四边形拼，走 MAT.stone（花岗岩）与
 * MAT.tile（青灰筒瓦）两个材质桶，因此不需要 UV —— 贴图按世界坐标三平面投影。
 *
 * 写实靠三件事，而不是堆面数：
 *   1. 石作分件：每块石料都有 2cm 的凹缝，立柱分段收分、四角倒棱；
 *   2. 木/石作过渡：额枋分"花板（莲瓣浮雕）+ 大额枋 + 压顶"三层，柱头有雀替；
 *   3. 屋面构造：举折曲面、翼角起翘、筒瓦垄、瓦当、连檐椽子、正脊燕尾、垂脊走兽。
 */

export interface PaifangAnchor {
  x: number;
  z: number;
  /** 结构朝向：局部 +Z 转到世界方向的偏角（弧度）。 */
  yaw: number;
}

type P3 = [number, number, number];

/* ------------------------------- 配色 ------------------------------- */

/** 花岗岩：浅暖灰，粗粒。实景不是青石，太阳下偏米白，背光偏蓝灰。 */
const GR = {
  face: [0.800, 0.786, 0.742] as C3,
  face2: [0.744, 0.730, 0.688] as C3,
  shade: [0.628, 0.616, 0.582] as C3,
  joint: [0.500, 0.492, 0.468] as C3,
  carve: [0.706, 0.692, 0.652] as C3,
  carveHi: [0.846, 0.832, 0.792] as C3,
  base: [0.596, 0.586, 0.556] as C3,
};

/** 青灰筒瓦：实景瓦面是冷灰带一点暖，瓦当/滴水略浅。 */
const RF = {
  tile: [0.500, 0.508, 0.512] as C3,
  hi: [0.552, 0.558, 0.562] as C3,
  lo: [0.412, 0.420, 0.426] as C3,
  eave: [0.588, 0.590, 0.584] as C3,
  ridge: [0.438, 0.443, 0.440] as C3,
  soffit: [0.820, 0.806, 0.780] as C3,
  inceil: [0.315, 0.318, 0.322] as C3,
};

/* ------------------------------- 主体 ------------------------------- */

export function buildDinghuPaifang(s: Site, anchor: PaifangAnchor) {
  const b = s.b;
  const AX = anchor.x;
  const AZ = anchor.z;
  const yaw = anchor.yaw;
  // 台面标高：世界模式取广场实测地面（罗隐路一带被整平到 6.8m），展厅取 0。
  const Y = (s.gallery ? 0 : siteY(s.geo, AX, AZ, 16)) + 0.82;

  const X = (lx: number) => AX + lx;
  const Z = (lz: number) => AZ + lz;
  const YY = (ly: number) => Y + ly;
  const cw = Math.cos(yaw);
  const sw = Math.sin(yaw);
  /** 局部点 → 世界点（匾额这类独立网格要自己算朝向）。 */
  const P = (lx: number, ly: number, lz: number): P3 => [
    AX + lx * cw - lz * sw,
    Y + ly,
    AZ + lx * sw + lz * cw,
  ];

  b.setYaw(AX, AZ, yaw);
  b.setMat(MAT.stone);

  /* ------------------------------ 基本尺寸 ------------------------------ */
  const PW = 1.06; // 柱截面
  const BAY = [2.4, 4.2, 7.0, 4.2, 2.4]; // 净跨：梢 / 次 / 明 / 次 / 梢
  const HB = (6 * PW + BAY.reduce((a, v) => a + v, 0)) / 2; // 13.28
  const PX: number[] = [];
  {
    let cur = -HB + PW / 2;
    PX.push(cur);
    for (let i = 0; i < 5; i++) {
      cur += PW / 2 + BAY[i] + PW / 2;
      PX.push(cur);
    }
  }
  const rowZ = [2.42, -2.42];

  // 柱顶标高按实景立面反推：明间柱顶顶到腰檐下皮，次间柱顶到次间檐口，
  // 梢间柱顶到梢间檐口；三段屋面因此层层咬合，不再各自悬空。
  const H_OUT = 7.17;
  const H_MID = 8.47;
  const H_MAIN = 11.90;
  const H = [H_OUT, H_MID, H_MAIN, H_MAIN, H_MID, H_OUT];

  /* ------------------------------ 小工具 ------------------------------ */


  const box = (lx: number, ly: number, lz: number, w: number, h: number, d: number, col: C3) =>
    b.box(X(lx), YY(ly), Z(lz), w, h, d, col);
  const prism = (lx: number, ly: number, lz: number, r: number, h: number, col: C3, sides = 8, r1 = r) =>
    b.prism(X(lx), YY(ly), Z(lz), r, h, col, sides, r1);
  const frustum = (
    lx: number,
    ly: number,
    lz: number,
    w0: number,
    d0: number,
    w1: number,
    d1: number,
    h: number,
    col: C3
  ) => b.frustum(X(lx), YY(ly), Z(lz), w0, d0, w1, d1, h, col);

  /** 带厚度的脊 / 博风板：沿三维折线拉一条"上表面 + 两侧面"的带。 */
  const band = (pts: P3[], halfW: number, h: number, col: C3) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      const dx = q[0] - p[0];
      const dz = q[2] - p[2];
      const l = Math.hypot(dx, dz) || 1;
      const nx = (-dz / l) * halfW;
      const nz = (dx / l) * halfW;
      const a0: P3 = [p[0] + nx, p[1], p[2] + nz];
      const b0: P3 = [q[0] + nx, q[1], q[2] + nz];
      const c0: P3 = [q[0] - nx, q[1], q[2] - nz];
      const d0: P3 = [p[0] - nx, p[1], p[2] - nz];
      const A: P3 = [a0[0], a0[1] + h, a0[2]];
      const B: P3 = [b0[0], b0[1] + h, b0[2]];
      const Cc: P3 = [c0[0], c0[1] + h, c0[2]];
      const D: P3 = [d0[0], d0[1] + h, d0[2]];
      const mx = (p[0] + q[0]) / 2;
      const my = (p[1] + q[1]) / 2;
      const mz = (p[2] + q[2]) / 2;
      b.quadW(A, B, Cc, D, col, [mx, my + h * 0.5, mz]);
      b.quadW(a0, b0, B, A, col, [mx, my + h * 0.4, mz]);
      b.quadW(d0, D, Cc, c0, col, [mx, my + h * 0.4, mz]);
    }
  };

  /* ------------------------------ 台明 ------------------------------ */

  b.core = false;
  // 牌坊前广场：只在世界模式铺，展厅里保持展台干净（也免得撑大展位）
  if (!s.gallery) {
    box(0, -0.81, 0, 64, 0.06, 48, GR.base);
    for (let gx = -30; gx <= 30; gx += 6) box(gx, -0.80, 0, 0.06, 0.03, 47.6, GR.shade);
    for (let gz = -22; gz <= 22; gz += 6) box(0, -0.80, gz, 63.6, 0.03, 0.06, GR.shade);
  }
  // 散水
  box(0, -0.92, 0, 34.0, 0.10, 19.0, GR.joint);
  // 须弥座三级：下枋 — 束腰 — 上枋
  box(0, -0.80, 0, 30.8, 0.28, 13.0, GR.base);
  box(0, -0.52, 0, 30.2, 0.22, 12.4, GR.shade);
  box(0, -0.30, 0, 30.6, 0.24, 12.8, GR.face2);
  // 台面
  box(0, -0.06, 0, 30.4, 0.06, 12.6, GR.face);
  // 压顶石：台缘一圈略亮的石条，把台面收住
  for (const sx of [-1, 1]) box(sx * 15.1, -0.14, 0, 0.24, 0.14, 12.62, GR.face2);
  for (const sz of [-1, 1]) box(0, -0.14, sz * 6.22, 30.34, 0.14, 0.24, GR.face2);
  // 台面石缝：3m 方格
  for (let gx = -13.5; gx <= 13.5; gx += 3) box(gx, -0.002, 0, 0.05, 0.012, 12.4, GR.joint);
  for (let gz = -5.4; gz <= 5.4; gz += 3) box(0, -0.002, gz, 30.2, 0.012, 0.05, GR.joint);
  // 正面大踏步（一整跑，5 级）
  b.grandStair(X(0), YY(0), Z(6.24), 20.6, 7, 0.117, 0.30, GR.face, { rail: false });

  /* ------------------------------ 立柱 ------------------------------ */

  b.core = true;
  const jointY: number[][] = [];
  for (let i = 0; i < 6; i++) {
    const ys: number[] = [];
    for (let y = 1.85; y < H[i] - 1.1; y += 1.62) ys.push(y);
    jointY.push(ys);
  }

  const pier = (lx: number, lz: number, h: number, idx: number) => {
    // 柱础：方座 + 覆盆 + 地栿
    box(lx, -0.02, lz, PW + 0.74, 0.20, PW + 0.74, GR.base);
    prism(lx, 0.18, lz, (PW + 0.52) * 0.71, 0.14, GR.shade, 16, (PW + 0.52) * 0.62);
    box(lx, 0.32, lz, PW + 0.16, 0.05, PW + 0.16, GR.face2);

    // 柱身：下段稍粗、上段收分（石柱的"收分"就是这个）
    const hs = 0.37 + (h - 0.37) * 0.56;
    box(lx, 0.37, lz, PW, hs - 0.37, PW, GR.face);
    box(lx, hs, lz, PW - 0.05, h - hs, PW - 0.05, GR.face);
    box(lx, hs - 0.05, lz, PW + 0.010, 0.035, PW + 0.010, GR.shade);

    // 四角倒棱：每条棱一块浅色窄条，光一打就有石棱
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        box(lx + sx * (PW / 2 - 0.05), 0.37, lz + sz * (PW / 2 - 0.05), 0.1, h - 0.37, 0.1, GR.face2);
      }
    }
    // 石缝：每 1.62m 一道凹缝（比柱面宽 1.2cm，形成一圈阴影）
    for (const jy of jointY[idx]) {
      box(lx, jy, lz, PW + 0.010, 0.022, PW + 0.010, GR.shade);
    }
    // 正面浅浮雕框（上下横线 + 两侧立线），框内留素面石板
    if (h > 5.2) {
      const y0 = 1.3;
      const y1 = h - 1.25;
      for (const sz of [-1, 1]) {
        const zz = lz + sz * (PW / 2 + 0.008);
        box(lx, y0, zz, PW - 0.22, 0.045, 0.014, GR.carve);
        box(lx, y1, zz, PW - 0.22, 0.045, 0.014, GR.carve);
        for (const sx of [-1, 1]) {
          box(lx + sx * (PW / 2 - 0.16), y0, zz, 0.045, y1 - y0, 0.014, GR.carve);
        }
      }
    }

    // 柱头：斗座 / 云头（短柱做云头，长柱直接进斗拱）
    if (h < H_MAIN) {
      box(lx, h - 0.06, lz, PW + 0.24, 0.18, PW + 0.24, GR.face2);
      box(lx, h + 0.12, lz, PW + 0.10, 0.24, PW + 0.10, GR.face);
      // 云头：两侧内卷
      for (const sx of [-1, 1]) {
        box(lx + sx * (PW / 2 + 0.02), h + 0.30, lz, 0.18, 0.15, 0.42, GR.face2);
        box(lx + sx * (PW / 2 - 0.02), h + 0.42, lz, 0.12, 0.12, 0.30, GR.carve);
      }
      box(lx, h + 0.36, lz, PW - 0.02, 0.16, PW - 0.02, GR.carveHi);
    }
  };

  for (let i = 0; i < 6; i++) {
    for (const rz of rowZ) pier(PX[i], rz, H[i], i);
  }

  /* --------------------------- 柱基座石雕麒麟 --------------------------- */

  /**
   * 柱基座石雕麒麟：蹲伏抱柱，前腿直立、后腿盘坐，鬃毛一圈小卷，
   * 头顶双角、口衔须、背起火焰纹、尾上卷。全部用方盒/棱柱叠出来，
   * 尺度按 k 缩放（k=1 时座宽 1.7m、通高约 1.55m）。
   */
  const qilin = (lx: number, lz: number, k: number) => {
    const y0 = 0;
    const K = (v: number) => v * k;
    // 须弥座：下枋 — 束腰 — 上枋，座上再一层薄垫石（座是方的，保持石活感）
    box(lx, y0, lz, K(1.72), K(0.14), K(1.16), GR.base);
    box(lx, y0 + K(0.14), lz, K(1.56), K(0.12), K(1.02), GR.shade);
    box(lx, y0 + K(0.26), lz, K(1.70), K(0.12), K(1.12), GR.face2);
    box(lx, y0 + K(0.38), lz, K(1.48), K(0.05), K(0.96), GR.base);
    const gy = y0 + K(0.43);

    // 躯干：主腹用 12 边棱柱（圆的），胸臀用棱台叠出起伏——斜面才像凿出来的石头
    prism(lx, gy + K(0.10), lz, K(0.31), K(0.50), GR.face, 12, K(0.26));
    frustum(lx, gy + K(0.26), lz + K(0.22), K(0.50), K(0.36), K(0.42), K(0.28), K(0.32), GR.face);
    frustum(lx, gy + K(0.22), lz - K(0.30), K(0.52), K(0.38), K(0.44), K(0.30), K(0.34), GR.face2);
    // 脊：一道窄脊棱，从臀压到肩
    frustum(lx, gy + K(0.52), lz - K(0.02), K(0.15), K(0.52), K(0.11), K(0.40), K(0.10), GR.face2);

    // 前腿：直立撑地，上粗下细，爪分三趾
    for (const sx of [-1, 1]) {
      frustum(lx + sx * K(0.19), gy + K(0.02), lz + K(0.26), K(0.22), K(0.26), K(0.17), K(0.22), K(0.40), GR.face);
      frustum(lx + sx * K(0.19), gy, lz + K(0.33), K(0.19), K(0.28), K(0.16), K(0.22), K(0.10), GR.face2);
      for (const tx of [-1, 0, 1]) {
        box(lx + sx * K(0.19) + tx * K(0.052), gy, lz + K(0.46), K(0.042), K(0.06), K(0.10), GR.shade);
      }
      // 后腿：盘坐的臀股用棱柱，前伸的足
      prism(lx + sx * K(0.27), gy, lz - K(0.30), K(0.16), K(0.30), GR.face2, 8, K(0.14));
      frustum(lx + sx * K(0.23), gy, lz - K(0.06), K(0.20), K(0.28), K(0.16), K(0.22), K(0.13), GR.face);
    }

    // 颈：略后仰；头：下宽上窄，额平
    frustum(lx, gy + K(0.58), lz + K(0.16), K(0.34), K(0.36), K(0.28), K(0.28), K(0.30), GR.face);
    frustum(lx, gy + K(0.84), lz + K(0.22), K(0.40), K(0.36), K(0.29), K(0.28), K(0.26), GR.face);
    frustum(lx, gy + K(0.90), lz + K(0.42), K(0.26), K(0.22), K(0.21), K(0.14), K(0.15), GR.face2); // 吻
    box(lx, gy + K(0.86), lz + K(0.48), K(0.17), K(0.05), K(0.09), GR.joint); // 口
    box(lx, gy + K(0.76), lz + K(0.44), K(0.13), K(0.11), K(0.09), GR.face2); // 颌须
    for (const sx of [-1, 1]) {
      box(lx + sx * K(0.105), gy + K(0.99), lz + K(0.44), K(0.075), K(0.065), K(0.05), GR.joint); // 眼
      prism(lx + sx * K(0.205), gy + K(1.02), lz + K(0.24), K(0.045), K(0.15), GR.face2, 6, K(0.015)); // 耳
      prism(lx + sx * K(0.10), gy + K(1.06), lz + K(0.22), K(0.05), K(0.22), GR.carve, 6, K(0.012)); // 角
    }

    // 鬃毛：头后一圈小卷，压住颈肩
    for (let i = 0; i < 11; i++) {
      const a = -1.2 + (i / 10) * 2.4;
      prism(
        lx + Math.sin(a) * K(0.28),
        gy + K(0.76) + Math.cos(a) * K(0.14),
        lz + K(0.08) - Math.cos(a) * K(0.05),
        K(0.072),
        K(0.17),
        GR.carve,
        6,
        K(0.03)
      );
    }

    // 尾：三段棱柱从臀部上卷
    prism(lx, gy + K(0.26), lz - K(0.50), K(0.085), K(0.30), GR.shade, 8, K(0.075));
    prism(lx, gy + K(0.54), lz - K(0.56), K(0.10), K(0.24), GR.shade, 8, K(0.085));
    prism(lx, gy + K(0.76), lz - K(0.50), K(0.11), K(0.16), GR.face2, 8, K(0.06));

    // 火焰纹：脊背上三片
    for (let i = 0; i < 3; i++) {
      box(lx - K(0.16) + i * K(0.16), gy + K(0.62), lz - K(0.14), K(0.075), K(0.18), K(0.06), GR.carve);
    }
  };
  // 六根前柱的柱基：每根柱脚一尊石雕麒麟，蹲伏抱柱，正面朝广场
  for (const px of PX) qilin(px, rowZ[0] + 0.66, 0.80);

  /* --------------------------- 花板与额枋 --------------------------- */

  /** 莲瓣 / 如意头浮雕：一只扇贝形的浅刻，牌坊额枋上连续一排。 */
  const palmette = (lx: number, ly: number, lz: number, w: number, h: number, dir: number) => {
    // 凹进的底框
    box(lx, ly, lz + dir * 0.005, w, h, 0.02, GR.shade);
    // 7 片花瓣：从下方中心向两侧放射
    const n = 7;
    const hub: P3 = [X(lx), YY(ly + h * 0.06), Z(lz + dir * 0.035)];
    for (let i = 0; i < n; i++) {
      const a0 = -1.28 + (i / n) * 2.56;
      const a1 = -1.28 + ((i + 1) / n) * 2.56;
      const r = h * 0.94;
      const p1: P3 = [X(lx) + Math.sin(a0) * w * 0.50, YY(ly + h * 0.06) + Math.cos(a0) * r, Z(lz + dir * 0.045)];
      const p2: P3 = [X(lx) + Math.sin(a1) * w * 0.50, YY(ly + h * 0.06) + Math.cos(a1) * r, Z(lz + dir * 0.045)];
      const p3: P3 = [X(lx) + Math.sin(a1) * w * 0.34, YY(ly + h * 0.06) + Math.cos(a1) * r * 0.62, Z(lz + dir * 0.045)];
      const p4: P3 = [X(lx) + Math.sin(a0) * w * 0.34, YY(ly + h * 0.06) + Math.cos(a0) * r * 0.62, Z(lz + dir * 0.045)];
      b.quadW(hub, p1, p2, p3, GR.carve, [X(lx), YY(ly), Z(lz + dir * 0.2)]);
      b.quadW(hub, p3, p4, hub, GR.face2, [X(lx), YY(ly), Z(lz + dir * 0.2)]);
    }
  };

  /** 雀替：梁端三级递收的托木，带卷杀。 */
  const queti = (lx: number, ly: number, lz: number, dir: number) => {
    box(lx, ly, lz + dir * 0.02, 1.18, 0.30, 0.30, GR.face2);
    box(lx, ly - 0.28, lz + dir * 0.02, 0.96, 0.28, 0.28, GR.face2);
    box(lx, ly - 0.54, lz + dir * 0.02, 0.72, 0.26, 0.26, GR.shade);
    box(lx, ly - 0.78, lz + dir * 0.02, 0.48, 0.26, 0.24, GR.shade);
    // 卷杀的圆头（用多棱柱近似）
    prism(lx, ly - 1.0, lz + dir * 0.02, 0.16, 0.2, GR.carve, 8, 0.1);
  };

  /** 一间额枋：大额枋（下，素面 + 线脚）→ 花板（上，一排莲瓣）→ 压顶。 */
  const beam = (i: number, yOpen: number) => {
    const x0 = PX[i];
    const x1 = PX[i + 1];
    const cx = (x0 + x1) / 2;
    const w = x1 - x0 + PW + 0.04;
    for (const rz of rowZ) {
      const dir = rz > 0 ? 1 : -1;
      // 大额枋：实景是一整条素面花岗岩大梁，上下各一道浅线脚
      box(cx, yOpen, rz, w, 0.62, 1.14, GR.face);
      box(cx, yOpen + 0.09, rz, w, 0.05, 1.18, GR.shade);
      box(cx, yOpen + 0.54, rz, w + 0.06, 0.06, 1.20, GR.face2);
      // 花板：压在大额枋上的一排莲瓣浮雕，进深比梁略薄
      box(cx, yOpen + 0.62, rz, w - 0.14, 0.68, 1.00, GR.carve);
      box(cx, yOpen + 0.62, rz, w - 0.14, 0.05, 1.04, GR.shade);
      // 莲瓣：每 0.56m 一只，实景就是这个密度
      const n = Math.max(1, Math.round((w - 0.44) / 0.56));
      for (let k = 0; k < n; k++) {
        const px = cx - ((w - 0.52) / 2) + ((w - 0.52) * k) / Math.max(1, n - 1);
        palmette(px, yOpen + 0.70, rz + dir * 0.50, 0.50, 0.40, dir);
        palmette(px, yOpen + 0.70, rz - dir * 0.50, 0.50, 0.40, -dir);
      }
      // 压顶
      box(cx, yOpen + 1.30, rz, w + 0.14, 0.12, 1.24, GR.face2);
      // 雀替
      queti(cx - w / 2 + 0.62, yOpen + 0.60, rz + 0.5, 1);
      queti(cx + w / 2 - 0.62, yOpen + 0.60, rz + 0.5, 1);
    }
    // 穿插枋：把前后两排柱拉成整体（侧看才站得住）
    box(cx, yOpen + 0.95, 0, 0.66, 0.5, 4.9, GR.face2);
    box(cx, yOpen + 0.95, 0, 0.72, 0.06, 4.96, GR.shade);
  };

  // 梢间：柱顶 7.17；次间：8.47；明间：11.90（顶到腰檐下皮）
  beam(0, 5.75);
  beam(4, 5.75);
  beam(1, 7.05);
  beam(3, 7.05);
  beam(2, 8.00);

  /* ------------------------------ 斗拱 ------------------------------ */

  const dougong = (lx: number, ly: number, lz: number, dir: number, s = 0.74) => {
    const k = (v: number) => v * s;
    // 坐斗
    frustum(lx, ly, lz, k(0.42), k(0.42), k(0.34), k(0.34), k(0.22), GR.face2);
    // 泥道拱（顺身拱）
    box(lx, ly + k(0.22), lz, k(0.86), k(0.12), k(0.20), GR.face);
    for (const sx of [-1, 1]) frustum(lx + sx * k(0.38), ly + k(0.34), lz, k(0.24), k(0.22), k(0.18), k(0.16), k(0.12), GR.face2);
    // 华拱（出跳两跳）
    box(lx, ly + k(0.22), lz + dir * k(0.20), k(0.24), k(0.12), k(0.52), GR.face);
    box(lx, ly + k(0.34), lz + dir * k(0.26), k(0.26), k(0.13), k(0.86), GR.face);
    // 昂：两级向下斜出（用小盒叠出斜面）
    box(lx, ly + k(0.40), lz + dir * k(0.40), k(0.22), k(0.11), k(0.40), GR.face2);
    box(lx, ly + k(0.34), lz + dir * k(0.56), k(0.20), k(0.10), k(0.34), GR.face2);
    // 令拱 + 散斗
    box(lx, ly + k(0.47), lz + dir * k(0.44), k(0.64), k(0.11), k(0.20), GR.face);
    for (const sx of [-1, 1]) frustum(lx + sx * k(0.30), ly + k(0.58), lz + dir * k(0.44), k(0.18), k(0.17), k(0.14), k(0.13), k(0.10), GR.face2);
    // 耍头
    box(lx, ly + k(0.58), lz + dir * k(0.36), k(0.28), k(0.15), k(1.02), GR.face2);
  };

  const dougongRow = (x0: number, x1: number, ly: number, lz: number, step = 0.94) => {
    const w = x1 - x0;
    const n = Math.max(2, Math.round(w / step));
    const dir = lz > 0 ? 1 : -1;
    for (let i = 0; i <= n; i++) {
      const px = x0 + ((w * (i + 0.5)) / (n + 1));
      dougong(px, ly, lz, dir);
    }
  };

  // 各间的斗拱带（前后两排）：坐在压顶上，拱顶正好托住檐口
  const dgY = [7.19, 8.49, 11.00];
  for (const rz of rowZ) {
    dougongRow(PX[0], PX[1], dgY[0], rz);
    dougongRow(PX[4], PX[5], dgY[0], rz);
    dougongRow(PX[1], PX[2], dgY[1], rz);
    dougongRow(PX[3], PX[4], dgY[1], rz);
    dougongRow(PX[2], PX[3], dgY[2], rz, 0.62);
  }
  // 斗拱下的普拍枋 / 上の撩檐枋
  const fang = (x0: number, x1: number, ly: number, h: number, d: number, col: C3) => {
    const cx = (x0 + x1) / 2;
    for (const rz of rowZ) {
      box(cx, ly, rz, x1 - x0 + PW, h, d, col);
    }
  };
  fang(PX[0], PX[1], 7.79, 0.16, 1.3, GR.face2);
  fang(PX[4], PX[5], 7.79, 0.16, 1.3, GR.face2);
  fang(PX[1], PX[2], 9.09, 0.16, 1.3, GR.face2);
  fang(PX[3], PX[4], 9.09, 0.16, 1.3, GR.face2);
  fang(PX[2], PX[3], 11.62, 0.16, 1.3, GR.face2);

  /* ------------------------------ 匾额 ------------------------------ */

  // 明间匾额：石框 + 内凹匾心，正面刻"鼎湖山"
  const PLY0 = 9.45;
  const PLY1 = 10.95;
  const PLW = 6.30;
  const pz = rowZ[0] + 0.58;
  // 石框（上下左右四条，外沿做出枭混线脚）
  box(0, PLY0 - 0.16, pz, PLW + 0.86, 0.16, 0.20, GR.face2);
  box(0, PLY1, pz, PLW + 0.98, 0.18, 0.22, GR.face);
  for (const sx of [-1, 1]) {
    box(sx * (PLW / 2 + 0.43), PLY0, pz, 0.86, PLY1 - PLY0, 0.20, GR.face);
    box(sx * (PLW / 2 + 0.43), PLY0, pz + 0.02, 0.72, 0.16, 0.24, GR.face2);
    box(sx * (PLW / 2 + 0.43), PLY1 - 0.16, pz + 0.02, 0.72, 0.16, 0.24, GR.face2);
    // 匾额两侧石柱：一块内凹的雕花板（实景是浮雕云鹤，这里做卷云团花）
    const cx0 = sx * (PLW / 2 + 0.43);
    box(cx0, PLY0 + 0.20, pz + 0.09, 0.60, PLY1 - PLY0 - 0.40, 0.03, GR.carveHi);
    box(cx0, PLY0 + 0.20, pz + 0.10, 0.48, PLY1 - PLY0 - 0.40, 0.03, GR.carve);
    for (const dy3 of [0.30, 0.52, 0.74]) {
      const rx = 0.16 - Math.abs(dy3 - 0.52) * 0.28;
      box(cx0, PLY0 + dy3, pz + 0.12, 0.34, 0.05, 0.04, GR.carveHi);
      for (const sx2 of [-1, 1]) {
        box(cx0 + sx2 * (0.10 + rx * 0.4), PLY0 + dy3 + 0.03, pz + 0.12, 0.12, 0.09, 0.04, GR.carveHi);
      }
    }
    box(cx0, PLY0 + 0.36, pz + 0.12, 0.14, 0.14, 0.045, GR.face);
  }
  // 匾心（内凹 6cm 的石板）
  box(0, PLY0, pz - 0.06, PLW, PLY1 - PLY0, 0.10, GR.carve);
  box(0, PLY0, pz - 0.08, PLW + 0.2, 0.06, 0.14, GR.shade);
  box(0, PLY1 - 0.06, pz - 0.08, PLW + 0.2, 0.06, 0.14, GR.shade);

  const plaqueZ = pz + 0.06;
  const p0 = P(0, (PLY0 + PLY1) / 2 + 0.04, plaqueZ);
  s.plaques.push({
    text: '鼎湖山',
    x: p0[0],
    y: p0[1],
    z: p0[2],
    w: 5.30,
    h: 1.20,
    bg: '#c9c3b2',
    fg: '#8a6c2c',
    border: 'none',
    font: '"KaiTi","STKaiti","STSong",serif',
    rot: -yaw,
  });
  // 落款：叶剑英题
  const p1 = P(PLW * 0.19, PLY0 + 0.34, plaqueZ);
  s.plaques.push({
    text: '叶剑英题',
    x: p1[0],
    y: p1[1],
    z: p1[2],
    w: 1.5,
    h: 0.26,
    bg: '#c9c3b2',
    fg: '#4a4438',
    border: 'none',
    font: '"KaiTi","STKaiti","SimSun",serif',
    rot: -yaw,
  });

  /* ------------------------------ 屋面 ------------------------------ */

  b.setMat(MAT.tile);

  interface RoofOpts {
    lx: number;
    lz: number;
    yE: number;
    w: number;
    d: number;
    rise: number;
    rw: number;
    up?: number;
    fin?: boolean;
    ts?: number;
    tiers?: boolean;
    fs?: number;
  }

  const roof = (o: RoofOpts) => {
    const yE0 = o.yE;
    const hw = o.w / 2;
    const hd = o.d / 2;
    // 歇山收山：山花从檐口往里退约一 step（1.45m），脊长随之定；rw 只做兜底
    // 歇山：下部四坡收到 (hwU, hdU)，上面再起两坡；纯庑殿（腰檐）：一路收到 hdU=0。
    const gable = o.tiers !== false;
    const hwU = Math.max(0.55, Math.min(o.w / 2 - 1.45, o.rw / 2 + 0.4));
    const hdU = gable ? Math.max(0.3, hd * 0.62) : 0;
    const ts = gable ? (o.ts ?? 0.42) : 1;
    const up = o.up ?? Math.min(0.62, o.w * 0.043);

    // 生起：檐口向角部缓缓抬高（不是只抬翼角，整条檐线都是浅曲线）
    const sheng = (px: number) => 0.075 * Math.pow(Math.min(1, Math.abs(px) / hw), 4);
    const yLow = (sl: number) => o.yE + o.rise * ts * Math.pow(sl, 1.5);
    const yUp = (su: number) => o.yE + o.rise * (ts + (1 - ts) * Math.pow(su, 1.22));
    const lift = (px: number, pz: number, sl: number) => {
      const k = Math.max(0, 1 - Math.min(hw - Math.abs(px), hd - Math.abs(pz)) / 3.0);
      return up * k * k * Math.pow(Math.max(0, 1 - sl), 2.2);
    };

    // 下部四坡
    const NS = 6;
    const NU = 16;
    const pL = (side: number, u: number, sl: number): P3 => {
      const hx = hw + (hwU - hw) * sl;
      const hz = hd + (hdU - hd) * sl;
      let px: number;
      let pz2: number;
      if (side === 0) {
        px = -hx + 2 * hx * u;
        pz2 = hz;
      } else if (side === 1) {
        px = hx;
        pz2 = -hz + 2 * hz * u;
      } else if (side === 2) {
        px = hx - 2 * hx * u;
        pz2 = -hz;
      } else {
        px = -hx;
        pz2 = hz - 2 * hz * u;
      }
      return [X(o.lx + px), YY(yLow(sl) + lift(px, pz2, sl) + sheng(px)), Z(o.lz + pz2)];
    };
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < NS; i++) {
        const s0 = i / NS;
        const s1 = (i + 1) / NS;
        for (let j = 0; j < NU; j++) {
          const u0 = j / NU;
          const u1 = (j + 1) / NU;
          b.quadW(pL(side, u0, s0), pL(side, u1, s0), pL(side, u1, s1), pL(side, u0, s1), RF.tile, [
            X(o.lx),
            yLow(s0) - 1.2,
            Z(o.lz),
          ]);
        }
      }
    }
    // 上部两坡（歇山）
    const pU = (side: number, u: number, su: number): P3 => {
      const hz = hdU * (1 - su);
      const px = -hwU + 2 * hwU * u;
      const pz2 = side === 0 ? hz : -hz;
      return [X(o.lx + px), YY(yUp(su) + sheng(px) * 0.7), Z(o.lz + pz2)];
    };
    for (const side of gable ? [0, 2] : []) {
      for (let i = 0; i < NS; i++) {
        const s0 = i / NS;
        const s1 = (i + 1) / NS;
        for (let j = 0; j < NU; j++) {
          const u0 = j / NU;
          const u1 = (j + 1) / NU;
          b.quadW(pU(side, u0, s0), pU(side, u1, s0), pU(side, u1, s1), pU(side, u0, s1), RF.tile, [
            X(o.lx),
            yUp(0) - 1.2,
            Z(o.lz),
          ]);
        }
      }
    }

    // 山花：两端垂直三角面，向内凹 12cm（凹进的部分自然形成博风板的厚度）
    for (const sx of gable ? [-1, 1] : []) {
      for (let i = 0; i < NS; i++) {
        const s0 = i / NS;
        const s1 = (i + 1) / NS;
        const h0 = hdU * (1 - s0);
        const h1 = hdU * (1 - s1);
        const x0 = X(o.lx + sx * (hwU - 0.06));
        const y0 = YY(yUp(s0));
        const y1 = YY(yUp(s1));
        b.quadW(
          [x0, y0, Z(o.lz - h0)],
          [x0, y0, Z(o.lz + h0)],
          [x0, y1, Z(o.lz + h1)],
          [x0, y1, Z(o.lz - h1)],
          GR.face2,
          [X(o.lx), y0 - 1, Z(o.lz)]
        );
      }
      // 山花上的悬鱼（小方板）
      box(o.lx + sx * (hwU - 0.02), yUp(0.42) - 0.05, o.lz, 0.10, 0.34, 0.30, GR.face2);
    }

    // 博风板：沿山花外沿一条竖板，上端到脊
    for (const sx of gable ? [-1, 1] : []) {
      const pts: P3[] = [];
      for (let i = 0; i <= 8; i++) {
        const su = i / 8;
        pts.push([X(o.lx + sx * hwU), YY(yUp(su)), Z(o.lz - hdU * (1 - su))]);
      }
      band(pts, 0.11, 0.36, GR.face2);
      const pts2: P3[] = [];
      for (let i = 0; i <= 8; i++) {
        const su = i / 8;
        pts2.push([X(o.lx + sx * hwU), YY(yUp(su)), Z(o.lz + hdU * (1 - su))]);
      }
      band(pts2, 0.11, 0.36, GR.face2);
    }

    // 筒瓦垄：板瓦上一条条凸起的筒瓦，沿坡度直上；到戗脊处收头。实景瓦垄中距约 0.24m
    const gap = 0.245;
    const eF = Math.max(0.05, hd - hdU);
    const eS = Math.max(0.05, hw - hwU);
    const nTile = Math.floor((hw * 2 - 0.1) / gap);
    for (let k = 0; k <= nTile; k++) {
      const px = Math.max(-hw + 0.09, Math.min(hw - 0.09, -hw + (k + 0.5) * gap));
      for (const sgn of [1, -1]) {
        const pts: P3[] = [];
        const zStop = 0.07;
        const steps = 9;
        for (let i = 0; i <= steps; i++) {
          const az = hd + (zStop - hd) * (i / steps);
          const zz = sgn * az;
          const sF = (hd - Math.abs(zz)) / eF;
          const sS = (hw - Math.abs(px)) / eS;
          // 越过戗脊（且不在山花宽度内）就到另一坡了，收头
          if (Math.min(sF, sS) > 1.0 && Math.abs(px) > hwU) break;
          let yy: number;
          if (gable && Math.abs(zz) <= hdU) {
            yy = yUp(1 - Math.abs(zz) / hdU);
          } else {
            const sl = Math.max(0, Math.min(1, Math.min(sF, sS)));
            yy = yLow(sl) + lift(px, zz, sl);
          }
          pts.push([X(o.lx + px), YY(yy + 0.05), Z(o.lz + zz)]);
        }
        if (pts.length > 1) band(pts, 0.040, 0.038, RF.hi);
      }
    }
    // 戗脊（四角垂脊）
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pts: P3[] = [];
        for (let i = 0; i <= 7; i++) {
          const sl = i / 7;
          const px = sx * (hw + (hwU - hw) * sl);
          const pz2 = sz * (hd + (hdU - hd) * sl);
          pts.push([X(o.lx + px), YY(yLow(sl) + lift(px, pz2, sl) + 0.02), Z(o.lz + pz2)]);
        }
        band(pts, 0.11, 0.17, RF.ridge);
        // 檐角走兽：沿垂脊尾段蹲三只，紧贴脊线
        for (let b3 = 0; b3 < 3; b3++) {
          const sl = 0.035 + b3 * 0.062;
          const px = sx * (hw + (hwU - hw) * sl);
          const pz2 = sz * (hd + (hdU - hd) * sl);
          box(o.lx + px, yLow(sl) + lift(px, pz2, sl) + 0.09, o.lz + pz2, 0.15, 0.17, 0.15, RF.ridge);
        }
      }
    }

    // 檐口：连檐 + 椽子 + 瓦当
    const eaveRing: P3[] = [];
    for (let j = 0; j <= 24; j++) {
      const u = j / 24;
      const px = -hw + 2 * hw * u;
      eaveRing.push([X(o.lx + px), YY(yLow(0) + lift(px, hd, 0) + sheng(px)), Z(o.lz + hd)]);
    }
    const eaveRingB: P3[] = [];
    for (let j = 0; j <= 24; j++) {
      const u = j / 24;
      const px = -hw + 2 * hw * u;
      eaveRingB.push([X(o.lx + px), YY(yLow(0) + lift(px, -hd, 0) + sheng(px)), Z(o.lz - hd)]);
    }
    band(eaveRing, 0.10, 0.22, RF.eave);
    band(eaveRingB, 0.10, 0.22, RF.eave);
    // 檐下天花：石牌坊的屋面是整块实心石板，不留空腔（空腔从下往上看是死黑的）
    box(o.lx, yE0 + 0.02, o.lz, o.w - 1.0, 0.18, o.d - 1.0, RF.inceil);
    // 椽头：投影到檐下的一排小方头
    for (let j = 0; j < 26; j++) {
      const u = (j + 0.5) / 26;
      const px = -hw + 2 * hw * u;
      const yy = yLow(0) + lift(px, hd, 0) + sheng(px);
      box(o.lx + px, yy - 0.34, o.lz + hd - 0.24, 0.1, 0.13, 0.16, RF.lo);
      const yy2 = yLow(0) + lift(px, -hd, 0) + sheng(px);
      box(o.lx + px, yy2 - 0.34, o.lz - hd + 0.24, 0.1, 0.13, 0.16, RF.lo);
      // 瓦当
      box(o.lx + px, yy - 0.01, o.lz + hd - 0.01, 0.09, 0.10, 0.05, RF.eave);
      box(o.lx + px, yy2 - 0.01, o.lz - hd + 0.01, 0.09, 0.10, 0.05, RF.eave);
    }

    // 正脊
    const yR = yUp(1);
    const ridgePts: P3[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      ridgePts.push([X(o.lx - hwU + 2 * hwU * t), YY(yR + 0.02), Z(o.lz)]);
    }
    band(ridgePts, 0.26, 0.34, RF.ridge);
    band(ridgePts, 0.15, 0.5, RF.ridge);
    // 脊上小瓦当一皮
    for (let i = 0; i < 10; i++) {
      const px = -hwU + (2 * hwU * (i + 0.5)) / 10;
      box(o.lx + px, yR + 0.46, o.lz, 0.2, 0.08, 0.32, RF.lo);
    }

    // 燕尾：正脊两端上挑的鱼尾
    if (o.fin !== false) {
      const fs = o.fs ?? 1;
      for (const sx of [-1, 1]) {
        // 燕尾：从脊端连续上挑的薄刃（分段多、每段短，才不会看成楼梯）
        const N = 15;
        for (let i = 0; i < N; i++) {
          const t = i / (N - 1);
          const dx = (0.78 * Math.pow(t, 1.15) + 0.10 * t) * fs;
          const y0 = yR + (0.26 + 1.30 * Math.pow(t, 1.25)) * fs;
          const w = (0.36 - 0.26 * t) * fs;
          const h = (0.30 - 0.13 * t) * fs;
          const d = (0.17 - 0.05 * t) * fs;
          box(o.lx + sx * (hwU + dx), y0, o.lz, w, h, d, RF.ridge);
        }
        // 尾尖反向外挑，收成鱼尾的勾
        box(o.lx + sx * (hwU + 0.64 * fs), yR + 1.30 * fs, o.lz, 0.28 * fs, 0.15 * fs, 0.13 * fs, RF.ridge);
      }
      // 脊顶两根细铁杆（实景是避雷针 / 旗杆）
      for (const sx of [-1, 1]) {
        if (o.fin === true) box(o.lx + sx * 0.5, yR + 0.4, o.lz, 0.035, 1.35, 0.035, RF.ridge);
      }
    }

    b.setMat(MAT.stone);
  };

  // 梢间 / 次间小楼：檐口咬住上一级的脊，读起来才是一座牌楼而不是三座小亭子
  roof({ lx: (PX[0] + PX[1]) / 2 - 0.35, lz: 0, yE: 7.86, w: 5.0, d: 6.4, rise: 1.20, rw: 1.8, up: 0.60, fs: 0.62 });
  roof({ lx: (PX[4] + PX[5]) / 2 + 0.35, lz: 0, yE: 7.86, w: 5.0, d: 6.4, rise: 1.20, rw: 1.8, up: 0.60, fs: 0.62 });
  roof({ lx: (PX[1] + PX[2]) / 2 - 0.40, lz: 0, yE: 9.16, w: 6.6, d: 6.9, rise: 1.45, rw: 2.4, up: 0.68, fs: 0.82 });
  roof({ lx: (PX[3] + PX[4]) / 2 + 0.40, lz: 0, yE: 9.16, w: 6.6, d: 6.9, rise: 1.45, rw: 2.4, up: 0.68, fs: 0.82 });

  /* --------------------------- 明间重檐 --------------------------- */

  // 下檐（腰檐）：一圈薄瓦檐压在匾额上
  roof({ lx: 0, lz: 0, yE: 11.85, w: 9.9, d: 7.4, rise: 0.72, rw: 2.8, up: 0.52, fin: false, ts: 0.5, tiers: false });

  // 上层：腰檐之上不是实墙，而是一圈石枋 + 花板 + 斗拱，四面透空（实景能看见天）
  b.setMat(MAT.stone);
  box(0, 12.28, 0, 6.5, 0.26, 4.3, GR.face2); // 承托石枋
  for (const rz of [1.95, -1.95]) {
    const dir = rz > 0 ? 1 : -1;
    box(0, 12.54, rz, 6.3, 0.42, 0.24, GR.carve); // 花板
    const n2 = 11;
    for (let k = 0; k < n2; k++) {
      const px = -2.82 + (5.64 * k) / (n2 - 1);
      palmette(px, 12.59, rz + dir * 0.13, 0.38, 0.30, dir);
    }
  }
  box(0, 12.96, 0, 6.5, 0.12, 4.3, GR.face2); // 上枋
  // 山面：花板 + 简化斗拱，把上层围成四面的笼子（不然 3/4 角看过去是通透的）
  for (const rx of [-1, 1]) {
    box(rx * 3.12, 12.54, 0, 0.24, 0.42, 3.55, GR.carve);
    box(rx * 3.14, 12.74, 0, 0.26, 0.045, 3.55, GR.carveHi);
    for (let i = 0; i < 4; i++) {
      const pz2 = -1.32 + (2.64 * i) / 3;
      box(rx * 3.02, 13.08, pz2, 0.30, 0.16, 0.44, GR.face2);
      box(rx * 3.10, 13.24, pz2, 0.34, 0.14, 0.34, GR.face);
      box(rx * 3.17, 13.38, pz2, 0.30, 0.14, 0.26, GR.face2);
    }
    box(rx * 3.10, 13.52, 0, 0.34, 0.20, 3.9, GR.face); // 山面撩檐枋
    // 角柱：把花板、上枋、撩檐枋串起来
    for (const sz of [-1, 1]) box(rx * 3.02, 12.28, sz * 1.98, 0.34, 1.34, 0.34, GR.face);
  }
  // 斗拱：前后各 7 攒，拱顶直接托上檐
  for (const rz of [1.9, -1.9]) {
    const dir = rz > 0 ? 1 : -1;
    for (let i = 0; i < 7; i++) {
      dougong(-2.7 + (5.4 * i) / 6, 13.08, rz, dir);
    }
  }

  // 上檐
  roof({ lx: 0, lz: 0, yE: 13.85, w: 8.7, d: 6.7, rise: 1.52, rw: 3.1, up: 0.72, fin: true, fs: 1 });

  b.setMat(-1);
  b.core = true;
  b.clearYaw();
}




























