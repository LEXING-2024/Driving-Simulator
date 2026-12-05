/**
 * road2 · 正射渲染器（2D 工程图风格）。
 *
 * 只做一件事：把 scene 里的多边形按世界米制画到 canvas。三处讲究：
 *
 * 1. **路缘**用「膨胀」而不是描边：把所有路面先画进离屏遮罩，再按 8 个方向
 *    平移绘制成浅灰底，最后盖一层沥青。这样相邻路面之间不会出现内部接缝，
 *    只有并集的外轮廓上有一圈路缘 —— 也正好是现实里的缘石。
 * 2. **导流区斜纹**用 clip 填在 gore 多边形里，几何层只给轮廓。
 * 3. 所有多边形逐个 fill 再描同色 1px 边：Canvas 抗锯齿会让共享边两侧各只有
 *    50% 覆盖率，叠加后只有 75%，缝上会留一条暗线；同色描边把这条缝补掉。
 */
import type { Scene } from './scene';
import type { V2 } from './geom';

export interface View {
  cx: number;
  cz: number;
  halfW: number;
}

export interface DrawTheme {
  bg: string;
  asphalt: string;
  asphaltAlt: string;
  curb: string;
  paint: string;
  island: string;
  islandEdge: string;
  gore: string;
  shadow: string;
}

export const PLAN_DARK: DrawTheme = {
  bg: '#0d0e10',
  asphalt: '#2b2d31',
  asphaltAlt: '#35383e',
  curb: '#6b6e75',
  paint: '#e8e6dc',
  island: '#3d453c',
  islandEdge: '#7d837a',
  gore: '#33363a',
  shadow: 'rgba(0,0,0,0.55)',
};

export interface DrawOpts {
  theme?: DrawTheme;
  /** 画路缘膨胀层 */
  curb?: boolean;
  /** 画标线 */
  paint?: boolean;
  /** 背景（null = 透明，便于拼图） */
  bg?: string | null;
  /** 裁成圆形图幅（单路口图版用） */
  circle?: boolean;
}

type Ctx = CanvasRenderingContext2D;

function tracePoly(ctx: Ctx, p: V2[], sx: (x: number) => number, sz: (z: number) => number): void {
  ctx.beginPath();
  ctx.moveTo(sx(p[0][0]), sz(p[0][1]));
  for (let i = 1; i < p.length; i++) ctx.lineTo(sx(p[i][0]), sz(p[i][1]));
  ctx.closePath();
}

export function drawScene(canvas: HTMLCanvasElement, scene: Scene, view: View, opts: DrawOpts = {}): void {
  const theme = opts.theme ?? PLAN_DARK;
  const withCurb = opts.curb !== false;
  const withPaint = opts.paint !== false;
  const W = canvas.clientWidth || canvas.width;
  const H = canvas.clientHeight || canvas.height;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
  }
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const scale = W / (view.halfW * 2);
  const sx = (x: number) => (x - view.cx) * scale + W / 2;
  const sz = (z: number) => (z - view.cz) * scale + H / 2;

  const bg = opts.bg === undefined ? theme.bg : opts.bg;
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  if (opts.circle) {
    const r = (Math.min(W, H) / 2 - 6) * dpr;
    ctx.save();
    ctx.beginPath();
    ctx.arc((W * dpr) / 2, (H * dpr) / 2, r, 0, Math.PI * 2);
    ctx.clip();
  }

  const drawPolys = (ctx2: Ctx, polys: V2[][], color: string, stroke = true) => {
    ctx2.fillStyle = color;
    ctx2.strokeStyle = color;
    ctx2.lineWidth = stroke ? 1 : 0;
    ctx2.lineJoin = 'round';
    for (const p of polys) {
      if (p.length < 3) continue;
      tracePoly(ctx2, p, sx, sz);
      ctx2.fill();
      if (stroke) ctx2.stroke();
    }
  };

  if (withCurb) {
    // 离屏遮罩：路面并集
    const off = document.createElement('canvas');
    off.width = canvas.width;
    off.height = canvas.height;
    const oc = off.getContext('2d') as CanvasRenderingContext2D;
    oc.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPolys(oc, scene.road, '#fff', false);

    const tint = (color: string): HTMLCanvasElement => {
      const c = document.createElement('canvas');
      c.width = off.width;
      c.height = off.height;
      const c2 = c.getContext('2d') as CanvasRenderingContext2D;
      c2.drawImage(off, 0, 0);
      c2.globalCompositeOperation = 'source-in';
      c2.fillStyle = color;
      c2.fillRect(0, 0, c.width, c.height);
      return c;
    };

    // 组装时按设备像素工作，避免 dpr 变换重复缩放
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const band = (img: HTMLCanvasElement, meters: number, alpha = 1) => {
      const r = Math.max(1, meters * scale * dpr);
      ctx.globalAlpha = alpha;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        ctx.drawImage(img, Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.globalAlpha = 1;
    };
    band(tint(theme.shadow), 1.1, 0.38);
    band(tint(theme.curb), 0.55);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPolys(ctx, scene.road, theme.asphalt);
  } else {
    drawPolys(ctx, scene.road, theme.asphalt);
  }

  // 环岛环道：稍亮一点，读得出是实体
  if (scene.rings.length) drawPolys(ctx, scene.rings, theme.asphaltAlt);

  // 抬起的中央分隔带
  for (const p of scene.island) {
    if (p.length < 3) continue;
    tracePoly(ctx, p, sx, sz);
    ctx.fillStyle = theme.island;
    ctx.fill();
    ctx.strokeStyle = theme.islandEdge;
    ctx.lineWidth = 0.5 * scale;
    ctx.stroke();
  }

  // 导流区：底 + 斜纹
  for (const g of scene.gore) {
    if (g.length < 3) continue;
    tracePoly(ctx, g, sx, sz);
    ctx.fillStyle = theme.gore;
    ctx.fill();
    ctx.save();
    tracePoly(ctx, g, sx, sz);
    ctx.clip();
    ctx.strokeStyle = theme.paint;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 0.42 * scale;
    let minX = 1e9;
    let maxX = -1e9;
    let minZ = 1e9;
    let maxZ = -1e9;
    for (const q of g) {
      minX = Math.min(minX, q[0]);
      maxX = Math.max(maxX, q[0]);
      minZ = Math.min(minZ, q[1]);
      maxZ = Math.max(maxZ, q[1]);
    }
    const span = Math.hypot(maxX - minX, maxZ - minZ) + 10;
    for (let t = 0; t < span * 2.2; t += 2.6) {
      ctx.beginPath();
      ctx.moveTo(sx(minX - 5 + t), sz(minZ - 5));
      ctx.lineTo(sx(minX - 5 + t - span), sz(minZ - 5 + span));
      ctx.stroke();
    }
    ctx.restore();
  }

  if (withPaint) {
    // 标线只允许出现在「路面并集」之内：先画到离屏，再用路面遮罩 destination-in 裁掉
    // 越界部分。这正是没有布尔并集时，压住「线乱」的最直接办法。
    if (withCurb && scene.road.length) {
      const off2 = document.createElement('canvas');
      off2.width = canvas.width;
      off2.height = canvas.height;
      const oc2 = off2.getContext('2d') as CanvasRenderingContext2D;
      oc2.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPolys(oc2, scene.paint, theme.paint, false);
      oc2.setTransform(1, 0, 0, 1, 0, 0);
      oc2.globalCompositeOperation = 'destination-in';
      const mask = document.createElement('canvas');
      mask.width = canvas.width;
      mask.height = canvas.height;
      const mc = mask.getContext('2d') as CanvasRenderingContext2D;
      mc.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPolys(mc, scene.road, '#fff', false);
      oc2.drawImage(mask, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(off2, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else drawPolys(ctx, scene.paint, theme.paint, false);
  }
  if (opts.circle) {
    ctx.restore();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, Math.min(W, H) / 2 - 6, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/** 比例尺 + 指北针（图版用） */
export function drawScaleBar(canvas: HTMLCanvasElement, view: View, color = 'rgba(255,255,255,.55)'): void {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const scale = W / (view.halfW * 2);
  const px = Math.min(180, Math.max(70, W * 0.12));
  const meters = Math.max(5, Math.round(px / scale / 5) * 5);
  const x = 22;
  const y = H - 26;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + meters * scale, y);
  ctx.moveTo(x, y - 4);
  ctx.lineTo(x, y + 4);
  ctx.moveTo(x + meters * scale, y - 4);
  ctx.lineTo(x + meters * scale, y + 4);
  ctx.stroke();
  ctx.font = '11px ui-monospace, Consolas, monospace';
  ctx.fillText(`${meters} m`, x + meters * scale + 8, y + 4);
  ctx.restore();
}
