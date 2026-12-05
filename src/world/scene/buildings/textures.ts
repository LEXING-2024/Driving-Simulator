import * as THREE from 'three';
import { hash2 } from '../../../core/math';
import type { WallKind } from './types';

/**
 * 立面贴图。
 *
 * 每种墙族一张 512×256 的"两跨 × 两层"贴图 + 一张同尺寸自发光图 + 一张法线图。
 * UV 由 `kit.addWalls()` 按真实米数写入（u = 沿墙米数 / (bayW*2)，v = 高度 / (floorH*2)），
 * 所以层高 2.9m 的住宅和层高 4.2m 的写字楼共用一个材质也不会把窗台拉歪。
 *
 * 颜色全部走顶点色：贴图本身接近中性灰，片区/楼龄只改 tint，
 * 这样 6 套材质就能铺满全图，不会出现"每栋楼一个材质"的 draw call 灾难。
 */

export interface FacadeTex {
  map: THREE.CanvasTexture;
  em: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
}

interface WinRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const litColor = (warm: boolean, k: number) =>
  warm ? `rgba(255,${Math.round(196 + k * 40)},${Math.round(128 + k * 50)},${0.55 + k * 0.4})` : `rgba(${Math.round(176 + k * 40)},${Math.round(212 + k * 30)},255,${0.5 + k * 0.4})`;

function makeNormals(wins: WinRect[], W: number, H: number, strength = 2.2) {
  const hgt = new Float32Array(W * H);
  const inside = (x: number, y: number, r: WinRect, pad: number) =>
    x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let h = 0.55;
      for (const r of wins) {
        if (inside(x, y, r, 0)) {
          h = 0.12;
          if (x < r.x + 3 || x > r.x + r.w - 3 || y < r.y + 3 || y > r.y + r.h - 3) h = 0.8;
          break;
        }
        if (inside(x, y, r, 3)) {
          h = 0.8;
          break;
        }
      }
      hgt[y * W + x] = h;
    }
  }
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const l = hgt[y * W + Math.max(0, x - 1)];
      const r = hgt[y * W + Math.min(W - 1, x + 1)];
      const u = hgt[Math.max(0, y - 1) * W + x];
      const d = hgt[Math.min(H - 1, y + 1) * W + x];
      let nx = (l - r) * strength;
      let ny = (d - u) * strength;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * W + x) * 4;
      img.data[i] = Math.round((nx * 0.5 + 0.5) * 255);
      img.data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      img.data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function baseCanvas(W: number, H: number) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const e = document.createElement('canvas');
  e.width = W;
  e.height = H;
  const ctx = c.getContext('2d')!;
  const ectx = e.getContext('2d')!;
  ectx.fillStyle = '#000';
  ectx.fillRect(0, 0, W, H);
  return { c, ctx, e, ectx };
}

function grime(ctx: CanvasRenderingContext2D, W: number, H: number, n: number, alpha: number) {
  for (let i = 0; i < n; i++) {
    const x = hash2(i * 3.7, 1.3) * W;
    const w = 1 + hash2(i, 4.2) * 3;
    const y0 = hash2(i * 1.9, 8.1) * H * 0.4;
    ctx.fillStyle = `rgba(48,46,42,${alpha * (0.35 + hash2(i, 9.1) * 0.65)})`;
    ctx.fillRect(x, y0, w, H - y0);
  }
}

/** 两跨两层的标准层立面。 */
export function facadeTexture(kind: WallKind): FacadeTex {
  const W = 512;
  const H = 256;
  const { c, ctx, e, ectx } = baseCanvas(W, H);
  const wins: WinRect[] = [];
  const bayW = W / 2;
  const floorH = H / 2;

  if (kind === 'office') {
    ctx.fillStyle = '#c9cdce';
    ctx.fillRect(0, 0, W, H);
    for (let f = 0; f < 2; f++) {
      for (let b = 0; b < 2; b++) {
        const x = b * bayW + 18;
        const y = f * floorH + 16;
        const w = bayW - 36;
        const h = floorH - 42;
        // 玻璃幕墙：竖向渐变 + 斜向反光
        const gr = ctx.createLinearGradient(x, y, x, y + h);
        gr.addColorStop(0, '#7d929b');
        gr.addColorStop(0.45, '#4b616d');
        gr.addColorStop(1, '#2f424c');
        ctx.fillStyle = gr;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = 'rgba(210,232,238,0.16)';
        ctx.beginPath();
        ctx.moveTo(x + 6, y + h);
        ctx.lineTo(x + w * 0.42, y);
        ctx.lineTo(x + w * 0.58, y);
        ctx.lineTo(x + 6, y + h);
        ctx.fill();
        // 竖梃 / 横梃
        ctx.fillStyle = '#aeb6b8';
        ctx.fillRect(x + w / 2 - 2, y, 4, h);
        ctx.fillRect(x + w / 4 - 1, y, 2, h);
        ctx.fillRect(x + (w * 3) / 4 - 1, y, 2, h);
        ctx.fillRect(x, y + h * 0.52, w, 3);
        ctx.strokeStyle = '#77848a';
        ctx.lineWidth = 3;
        ctx.strokeRect(x, y, w, h);
        wins.push({ x, y, w, h });
        // 层间实体带 + 阴影线
        ctx.fillStyle = '#b9bfc0';
        ctx.fillRect(0, f * floorH + floorH - 24, W, 24);
        ctx.fillStyle = 'rgba(60,68,72,0.35)';
        ctx.fillRect(0, f * floorH + floorH - 24, W, 4);
        // 夜景：一部分窗亮，一部分只亮半边（办公室加班）
        if (hash2(b * 5 + f * 13, f * 7 + 2) > 0.46) {
          const k = hash2(b + 4, f + 9);
          ectx.fillStyle = litColor(false, k);
          ectx.fillRect(x + 4, y + 4, w - 8, h - 8);
          if (k > 0.55) {
            ectx.fillStyle = 'rgba(0,0,0,0.55)';
            ectx.fillRect(x + 4, y + 4, (w - 8) * (0.25 + k * 0.3), h - 8);
          }
        }
      }
    }
  } else if (kind === 'res') {
    ctx.fillStyle = '#d9d4ca';
    ctx.fillRect(0, 0, W, H);
    for (let f = 0; f < 2; f++) {
      // 楼层线
      ctx.fillStyle = 'rgba(84,78,70,0.18)';
      ctx.fillRect(0, f * floorH + floorH - 5, W, 4);
      for (let b = 0; b < 2; b++) {
        const x = b * bayW + 46;
        const y = f * floorH + 24;
        const w = bayW - 92;
        const h = floorH - 58;
        // 窗套、窗台
        ctx.fillStyle = '#b7b0a4';
        ctx.fillRect(x - 6, y - 6, w + 12, h + 12);
        ctx.fillStyle = '#6f7d84';
        ctx.fillRect(x, y, w, h);
        const gr = ctx.createLinearGradient(x, y, x + w, y + h);
        gr.addColorStop(0, 'rgba(255,255,255,0.20)');
        gr.addColorStop(0.6, 'rgba(255,255,255,0.02)');
        gr.addColorStop(1, 'rgba(30,44,52,0.35)');
        ctx.fillStyle = gr;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#9a9488';
        ctx.fillRect(x + w / 2 - 2, y, 4, h);
        ctx.fillRect(x, y + h * 0.45, w, 3);
        ctx.fillStyle = '#cfc8bc';
        ctx.fillRect(x - 9, y + h + 4, w + 18, 6);
        // 窗下空调位（贴图里先垫一块，近景还会有实体机）
        if (hash2(b * 9 + f * 3, 7.7) > 0.55) {
          ctx.fillStyle = '#8d908d';
          ctx.fillRect(x + w - 22, y + h + 7, 30, 16);
          ctx.fillStyle = '#5f6462';
          ctx.fillRect(x + w - 18, y + h + 10, 22, 9);
        }
        wins.push({ x, y, w, h });
        if (hash2(b * 11 + f * 17, f * 5 + 3) > 0.52) {
          const k = hash2(b + 8, f + 1);
          ectx.fillStyle = litColor(true, k);
          ectx.fillRect(x + 3, y + 3, w - 6, h - 6);
        }
        // 阳台栏板投影（上部楼层读得出"这里是阳台"）
        if (f === 0 && hash2(b * 4, 2.2) > 0.35) {
          ctx.fillStyle = 'rgba(70,64,58,0.28)';
          ctx.fillRect(x - 14, f * floorH + floorH - 20, w + 28, 6);
        }
      }
    }
    grime(ctx, W, H, 14, 0.055);
  } else if (kind === 'old') {
    // 岭南骑楼 / 老城商住楼：青砖或抹灰墙、石质窗套、拱窗、木窗棂。
    ctx.fillStyle = '#bdb4a5';
    ctx.fillRect(0, 0, W, H);
    // 砖缝
    for (let y = 0; y < H; y += 11) {
      ctx.fillStyle = 'rgba(74,68,60,0.16)';
      ctx.fillRect(0, y, W, 1);
      const off = (Math.floor(y / 11) % 2) * 22;
      for (let x = off; x < W; x += 44) {
        ctx.fillStyle = 'rgba(74,68,60,0.10)';
        ctx.fillRect(x, y, 1, 11);
      }
    }
    // 壁柱：把两跨分开，远景也能读出开间
    for (let b = 1; b < 2; b++) {
      ctx.fillStyle = 'rgba(226,216,196,0.25)';
      ctx.fillRect(b * bayW - 7, 0, 14, H);
      ctx.fillStyle = 'rgba(80,72,62,0.16)';
      ctx.fillRect(b * bayW - 9, 0, 3, H);
    }
    const arch = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h);
      ctx.closePath();
    };
    for (let f = 0; f < 2; f++) {
      // 楼层线脚 + 齿状装饰
      ctx.fillStyle = '#a99d88';
      ctx.fillRect(0, f * floorH + floorH - 18, W, 5);
      for (let x = 4; x < W; x += 18) {
        ctx.fillStyle = 'rgba(238,228,208,0.55)';
        ctx.fillRect(x, f * floorH + floorH - 13, 6, 5);
      }
      for (let b = 0; b < 2; b++) {
        const x = b * bayW + 60;
        const y = f * floorH + 30;
        const w = bayW - 120;
        const h = floorH - 66;
        // 石质拱形窗套
        arch(x - 8, y - 10, w + 16, h + 16, 22);
        ctx.fillStyle = '#b8ab92';
        ctx.fill();
        ctx.strokeStyle = 'rgba(72,63,52,0.38)';
        ctx.lineWidth = 3;
        ctx.stroke();
        // 玻璃
        arch(x, y, w, h, 15);
        const gr = ctx.createLinearGradient(x, y, x + w, y + h);
        gr.addColorStop(0, '#66777b');
        gr.addColorStop(0.5, '#3d4d51');
        gr.addColorStop(1, '#253438');
        ctx.fillStyle = gr;
        ctx.fill();
        ctx.fillStyle = 'rgba(224,232,226,0.16)';
        ctx.fillRect(x + 4, y + 4, w * 0.28, h - 8);
        // 木窗棂：中梃 + 两道横档
        ctx.strokeStyle = '#5d4b39';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(x + w / 2, y + 2);
        ctx.lineTo(x + w / 2, y + h);
        ctx.moveTo(x, y + h * 0.38);
        ctx.lineTo(x + w, y + h * 0.38);
        ctx.moveTo(x, y + h * 0.7);
        ctx.lineTo(x + w, y + h * 0.7);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(230,220,200,0.42)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 3, y + 4);
        ctx.lineTo(x + w - 3, y + 4);
        ctx.stroke();
        // 石窗台
        ctx.fillStyle = '#c8bca4';
        ctx.fillRect(x - 8, y + h + 5, w + 16, 6);
        wins.push({ x, y, w, h });
        if (hash2(b * 7 + f * 19, 1.1) > 0.58) {
          ectx.fillStyle = litColor(true, hash2(b, f) * 0.7);
          ectx.fillRect(x + 4, y + 4, w - 8, h - 8);
        }
      }
    }
    // 顶部檐口
    ctx.fillStyle = 'rgba(226,216,196,0.4)';
    ctx.fillRect(0, 0, W, 7);
    ctx.fillStyle = 'rgba(68,62,54,0.22)';
    ctx.fillRect(0, 7, W, 3);
    grime(ctx, W, H, 26, 0.11);
    ctx.fillStyle = 'rgba(38,34,30,0.18)';
    ctx.fillRect(0, H - 8, W, 8);
  } else if (kind === 'tile') {
    // 广东城镇自建房 / 城中村：小瓷砖外墙 + 深色铝合金窗 + 防盗网。
    // 贴图保持接近中性，具体白、米黄、粉、灰蓝由顶点色 tint。
    ctx.fillStyle = '#d7d4cb';
    ctx.fillRect(0, 0, W, H);
    const tw = 12;
    const th = 6;
    for (let y = 0, row = 0; y < H; y += th, row++) {
      const off = (row % 2) * (tw / 2);
      for (let x = -tw; x < W + tw; x += tw) {
        const v = 208 + hash2(x * 0.13 + row * 7.1, y * 0.17) * 28;
        ctx.fillStyle = `rgb(${v},${v - 2},${v - 6})`;
        ctx.fillRect(x + off, y, tw - 1, th - 1);
      }
      ctx.fillStyle = 'rgba(92,88,80,0.18)';
      ctx.fillRect(0, y, W, 1);
    }
    for (let f = 0; f < 2; f++) {
      ctx.fillStyle = 'rgba(82,78,72,0.24)';
      ctx.fillRect(0, f * floorH + floorH - 4, W, 3);
      for (let b = 0; b < 2; b++) {
        const x = b * bayW + 48;
        const y = f * floorH + 25;
        const w = bayW - 96;
        const h = floorH - 58;
        // 窗套：深色铝合金框 + 外凸窗台
        ctx.fillStyle = '#666b6b';
        ctx.fillRect(x - 5, y - 5, w + 10, h + 10);
        const gr = ctx.createLinearGradient(x, y, x + w, y + h);
        gr.addColorStop(0, '#6d858c');
        gr.addColorStop(0.5, '#455a61');
        gr.addColorStop(1, '#2f4148');
        ctx.fillStyle = gr;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = 'rgba(226,240,242,0.14)';
        ctx.fillRect(x + 3, y + 3, w * 0.24, h - 6);
        // 推拉窗中梃
        ctx.fillStyle = '#8b9392';
        ctx.fillRect(x + w * 0.5 - 1, y, 3, h);
        ctx.fillRect(x, y + h * 0.52, w, 2);
        // 防盗网：这是广东街景里最容易辨认的一层细节
        ctx.strokeStyle = 'rgba(28,32,32,0.82)';
        ctx.lineWidth = 2;
        for (let gx = x + 9; gx < x + w - 4; gx += 15) {
          ctx.beginPath();
          ctx.moveTo(gx, y + 2);
          ctx.lineTo(gx, y + h - 2);
          ctx.stroke();
        }
        for (let gy = y + 14; gy < y + h - 6; gy += 26) {
          ctx.beginPath();
          ctx.moveTo(x + 2, gy);
          ctx.lineTo(x + w - 2, gy);
          ctx.stroke();
        }
        // 窗台
        ctx.fillStyle = '#b7b1a5';
        ctx.fillRect(x - 8, y + h + 4, w + 16, 5);
        // 空调外机阴影位（近景还会放实体）
        if (hash2(b * 7 + f * 5, 3.7) > 0.45) {
          ctx.fillStyle = '#85898a';
          ctx.fillRect(x + w - 30, y + h + 9, 34, 17);
          ctx.fillStyle = '#5e6465';
          ctx.fillRect(x + w - 26, y + h + 12, 25, 10);
        }
        wins.push({ x, y, w, h });
        if (hash2(b * 13 + f * 21, f * 3 + 5) > 0.48) {
          ectx.fillStyle = litColor(true, hash2(b + 3, f + 7));
          ectx.fillRect(x + 3, y + 3, w - 6, h - 6);
        }
      }
      // 落水管 + 墙面污渍
      for (let b = 0; b < 2; b++) {
        const px = b * bayW + 18;
        ctx.fillStyle = 'rgba(96,100,98,0.62)';
        ctx.fillRect(px, f * floorH, 3, floorH);
        ctx.fillStyle = 'rgba(60,58,52,0.08)';
        ctx.fillRect(px - 2, f * floorH, 7, floorH);
      }
    }
    grime(ctx, W, H, 10, 0.05);
  } else {
    ctx.fillStyle = '#c3c7c6';
    ctx.fillRect(0, 0, W, H);
    for (let x = 0; x < W; x += 10) {
      ctx.fillStyle = x % 20 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(70,76,78,0.14)';
      ctx.fillRect(x, 0, 3, H);
      ctx.fillStyle = 'rgba(50,54,56,0.08)';
      ctx.fillRect(x + 7, 0, 2, H);
    }
    for (let f = 0; f < 2; f++) {
      const y = f * floorH + 22;
      const h = 46;
      ctx.fillStyle = '#5c7078';
      ctx.fillRect(18, y, W - 36, h);
      ctx.fillStyle = 'rgba(220,238,244,0.18)';
      ctx.fillRect(18, y, W - 36, 8);
      ctx.fillStyle = '#9aa2a3';
      for (let x = 18; x < W - 18; x += 32) ctx.fillRect(x, y, 3, h);
      ctx.fillRect(18, y + h / 2, W - 36, 2);
      wins.push({ x: 18, y, w: W - 36, h });
      // 墙裙
      ctx.fillStyle = 'rgba(72,76,76,0.22)';
      ctx.fillRect(0, f * floorH + floorH - 16, W, 16);
      if (hash2(f, 3.3) > 0.5) {
        ectx.fillStyle = litColor(false, hash2(f, 8) * 0.55);
        ectx.fillRect(20, y + 3, W - 40, h - 6);
      }
      // 锈迹
      for (let i = 0; i < 6; i++) {
        const x = hash2(i * 2.1 + f, 5.5) * W;
        ctx.fillStyle = `rgba(126,82,52,${0.05 + hash2(i, f) * 0.1})`;
        ctx.fillRect(x, f * floorH + 8 + hash2(i, 1) * 40, 2 + hash2(i, 2) * 3, floorH - 20);
      }
    }
  }

  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;
  const em = new THREE.CanvasTexture(e);
  em.wrapS = em.wrapT = THREE.RepeatWrapping;
  em.anisotropy = 4;
  em.colorSpace = THREE.SRGBColorSpace;
  const normal = makeNormals(wins, W, H, kind === 'industrial' ? 1.2 : 2.2);
  return { map, em, normal };
}

/** 底层商铺：三间店面 / 9m 一个循环。 */
export function shopTexture() {
  const W = 384;
  const H = 128;
  const { c, ctx, e, ectx } = baseCanvas(W, H);
  const shops = [
    { frame: '#b6b0a4', glass: '#7d9aa2', inner: '#d8ae6d', sign: '#315d4a', signText: '#f4f8ef', door: '#465456', closed: false, name: '便利超市' },
    { frame: '#a99a89', glass: '#6f8e97', inner: '#dfa468', sign: '#9a3d2b', signText: '#fff0db', door: '#3d4749', closed: false, name: '茶餐厅' },
    { frame: '#c3c0b8', glass: '#71878c', inner: '#c7d7d6', sign: '#2f4f69', signText: '#e9f2f8', door: '#4d5a5e', closed: true, name: '五金建材' },
  ];
  for (let i = 0; i < 3; i++) {
    const x = i * 128;
    const s = shops[i];
    // 墙体/柱面：柱边压暗，避免三家店连成一整块贴图
    ctx.fillStyle = s.frame;
    ctx.fillRect(x, 0, 128, H);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(x, 0, 5, H);
    ctx.fillStyle = 'rgba(30,30,30,0.24)';
    ctx.fillRect(x + 123, 0, 5, H);
    // 招牌带：直接用中文店名，近景读得出是真实街店
    ctx.fillStyle = s.sign;
    ctx.fillRect(x + 5, 4, 118, 24);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(x + 5, 24, 118, 4);
    ctx.fillStyle = s.signText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 15px "Microsoft YaHei","PingFang SC",sans-serif';
    ctx.fillText(s.name, x + 64, 15);
    // 招牌下的卷帘盒 / 线缆
    ctx.fillStyle = 'rgba(48,50,50,0.8)';
    ctx.fillRect(x + 4, 28, 120, 4);
    ctx.fillStyle = 'rgba(30,32,32,0.45)';
    ctx.fillRect(x + 92, 4, 2, 26);
    const gx = x + 7;
    const gy = 34;
    const gw = 114;
    const gh = 84;
    if (!s.closed) {
      // 开放店面：玻璃 + 室内货架/桌椅 + 侧门
      const gr = ctx.createLinearGradient(gx, gy, gx, gy + gh);
      gr.addColorStop(0, 'rgba(214,235,239,0.9)');
      gr.addColorStop(0.45, s.glass);
      gr.addColorStop(1, 'rgba(38,52,56,0.96)');
      ctx.fillStyle = gr;
      ctx.fillRect(gx, gy, gw, gh);
      ctx.fillStyle = s.inner;
      ctx.globalAlpha = 0.4;
      ctx.fillRect(gx + 6, gy + 9, gw - 40, 10);
      ctx.globalAlpha = 0.22;
      for (let k = 0; k < 3; k++) ctx.fillRect(gx + 8, gy + 28 + k * 16, gw - 46, 3);
      for (let k = 0; k < 9; k++) {
        const bx = gx + 10 + (k % 5) * 17;
        const by = gy + 32 + Math.floor(k / 5) * 20;
        ctx.globalAlpha = 0.3 + (k % 3) * 0.1;
        ctx.fillStyle = k % 2 === 0 ? '#e8c387' : '#7fb5c4';
        ctx.fillRect(bx, by, 8, 9);
      }
      ctx.globalAlpha = 1;
      // 门
      ctx.fillStyle = s.door;
      ctx.fillRect(gx + gw - 30, gy + 4, 27, gh - 4);
      ctx.fillStyle = 'rgba(210,235,240,0.32)';
      ctx.fillRect(gx + gw - 26, gy + 10, 19, 46);
      ctx.fillStyle = '#d8c9a0';
      ctx.fillRect(gx + gw - 8, gy + 50, 2, 10);
      // 玻璃分格与框
      ctx.strokeStyle = 'rgba(24,28,30,0.88)';
      ctx.lineWidth = 3;
      ctx.strokeRect(gx, gy, gw, gh);
      ctx.fillStyle = 'rgba(230,238,240,0.32)';
      ctx.fillRect(gx + 2, gy + 2, 3, gh - 4);
      ctx.fillStyle = 'rgba(20,24,26,0.55)';
      ctx.fillRect(gx + 37, gy, 3, gh);
      ctx.fillRect(gx + 76, gy, 3, gh);
      // 夜间：招牌 + 橱窗暖光
      ectx.fillStyle = i === 0 ? 'rgba(120,220,190,0.9)' : 'rgba(255,170,100,0.92)';
      ectx.fillRect(x + 5, 4, 118, 24);
      ectx.fillStyle = i === 0 ? 'rgba(255,222,165,0.68)' : 'rgba(255,198,132,0.7)';
      ectx.fillRect(gx + 3, gy + 3, gw - 36, gh - 6);
      ectx.fillStyle = 'rgba(255,255,255,0.42)';
      ectx.fillRect(gx + gw - 27, gy + 8, 19, 44);
    } else {
      // 关闭的卷帘门：横向瓦楞 + 招租纸条 + 侧门
      ctx.fillStyle = '#6f7676';
      ctx.fillRect(gx, gy, gw, gh);
      for (let y = gy + 2; y < gy + gh; y += 7) {
        ctx.fillStyle = (y / 7) % 2 < 1 ? 'rgba(220,226,224,0.2)' : 'rgba(38,42,42,0.2)';
        ctx.fillRect(gx + 1, y, gw - 2, 3);
      }
      ctx.strokeStyle = 'rgba(32,34,34,0.7)';
      ctx.lineWidth = 4;
      ctx.strokeRect(gx, gy, gw, gh);
      ctx.fillStyle = '#d9c9a0';
      ctx.fillRect(gx + gw / 2 - 20, gy + 34, 40, 23);
      ctx.fillStyle = '#5a4b35';
      ctx.textAlign = 'center';
      ctx.font = '700 9px "Microsoft YaHei",sans-serif';
      ctx.fillText('旺铺招租', gx + gw / 2, gy + 48);
      ctx.fillStyle = s.door;
      ctx.fillRect(gx + gw - 26, gy + 4, 23, gh - 4);
      // 夜间只亮招牌和招租纸
      ectx.fillStyle = 'rgba(120,160,180,0.75)';
      ectx.fillRect(x + 5, 4, 118, 24);
      ectx.fillStyle = 'rgba(230,216,176,0.45)';
      ectx.fillRect(gx + gw / 2 - 20, gy + 34, 40, 23);
    }
    // 底部踢脚 / 台阶阴影 / 排水渍
    ctx.fillStyle = 'rgba(20,20,20,0.38)';
    ctx.fillRect(x + 3, H - 5, 122, 5);
    ctx.fillStyle = 'rgba(46,44,40,0.12)';
    ctx.fillRect(x + 3, H - 13, 122, 8);
  }
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;
  const em = new THREE.CanvasTexture(e);
  em.wrapS = em.wrapT = THREE.RepeatWrapping;
  em.anisotropy = 8;
  em.colorSpace = THREE.SRGBColorSpace;
  return { map, em };
}

/** 屋面：沥青防水 + 分格缝 + 碎石。 */
export function roofTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#6b6b68';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 5200; i++) {
    const x = hash2(i * 0.71, 1.3) * S;
    const y = hash2(i, 4.7) * S;
    const v = 70 + hash2(i, 9.1) * 70;
    ctx.fillStyle = `rgba(${v},${v},${v - 2},${0.12 + hash2(i, 2.2) * 0.2})`;
    ctx.fillRect(x, y, 1 + hash2(i, 5) * 2, 1 + hash2(i, 6) * 2);
  }
  ctx.strokeStyle = 'rgba(30,30,30,0.28)';
  ctx.lineWidth = 2;
  for (let k = 0; k < 2; k++) {
    const y = 64 + k * 128;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y);
    ctx.stroke();
  }
  for (let k = 0; k < 2; k++) {
    const x = 64 + k * 128;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, S);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 混凝土线脚 / 台基。 */
export function trimTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#c9c6bd';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 1600; i++) {
    const x = hash2(i * 1.7, 2.9) * S;
    const y = hash2(i, 7.3) * S;
    const v = 150 + hash2(i, 3.1) * 80;
    ctx.fillStyle = `rgba(${v},${v},${v - 4},0.10)`;
    ctx.fillRect(x, y, 1, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const SIGN_COLS = 5;
export const SIGN_ROWS = 4;
export const SIGN_COUNT = SIGN_COLS * SIGN_ROWS;

/**
 * 招牌图集：4×4 格，一格一块招牌。
 * 近景只贴一块，远景也不会出现"整栋楼贴同一张字"的复读感。
 */
export function signAtlas() {
  const W = 1280;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, W, H);
  const defs: { text: string; sub: string; bg: string; fg: string; border: string }[] = [
    { text: '端州百货', sub: 'ZHAOQING', bg: '#a52121', fg: '#f7e6c8', border: '#d9b270' },
    { text: '星湖酒店', sub: 'HOTEL', bg: '#122b45', fg: '#d9e9f5', border: '#7fa8c4' },
    { text: '中国银行', sub: 'BANK OF CHINA', bg: '#f2f2ee', fg: '#a51f24', border: '#c9c4ba' },
    { text: '茶餐厅', sub: 'CAFE', bg: '#c9772a', fg: '#fff4de', border: '#f0c78a' },
    { text: '五金建材', sub: 'HARDWARE', bg: '#2f6b3a', fg: '#eaf4e2', border: '#9bc48d' },
    { text: '汽车维修', sub: 'AUTO SERVICE', bg: '#1d4f7a', fg: '#e3f0f8', border: '#7fb0cf' },
    { text: '人民医院', sub: 'HOSPITAL', bg: '#f3f3ef', fg: '#1f6e4c', border: '#b9cec2' },
    { text: '实验小学', sub: 'SCHOOL', bg: '#f2f1e8', fg: '#1f56a8', border: '#bcc8dd' },
    { text: '购物中心', sub: 'SHOPPING MALL', bg: '#7a2440', fg: '#ffe9ee', border: '#d08fa3' },
    { text: '农商银行', sub: 'RURAL BANK', bg: '#2b6e57', fg: '#ecf7f0', border: '#8fc4ae' },
    { text: '海鲜酒楼', sub: 'SEAFOOD', bg: '#9e2c25', fg: '#ffe8c9', border: '#e0a36d' },
    { text: '便利超市', sub: 'MARKET', bg: '#d8a51e', fg: '#2b2313', border: '#f2d27a' },
    { text: '家具城', sub: 'FURNITURE', bg: '#4b2f62', fg: '#f1e6fa', border: '#a98cc0' },
    { text: '电子厂', sub: 'ELECTRONICS', bg: '#3a4147', fg: '#d8e2e8', border: '#8e9aa2' },
    { text: '物流园', sub: 'LOGISTICS', bg: '#235a7d', fg: '#e3f2fa', border: '#82b4cd' },
    { text: '端州大厦', sub: 'TOWER', bg: '#2a2f35', fg: '#e8d9bd', border: '#b39a6c' },
    { text: '沙县小吃', sub: 'SNACK', bg: '#b23a28', fg: '#fff0d8', border: '#e0a36d' },
    { text: '美宜佳', sub: 'MINI MART', bg: '#d52b2b', fg: '#fff4ec', border: '#f0a29a' },
    { text: '大参林', sub: 'PHARMACY', bg: '#1f7a4e', fg: '#edf8ef', border: '#8fc4a8' },
    { text: '中国移动', sub: 'CHINA MOBILE', bg: '#1a5fa8', fg: '#eaf4ff', border: '#86b6e2' },
  ];
  const cw = W / SIGN_COLS;
  const ch = H / SIGN_ROWS;
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    const col = i % SIGN_COLS;
    const row = Math.floor(i / SIGN_COLS);
    const x = col * cw;
    const y = row * ch;
    ctx.fillStyle = d.bg;
    ctx.fillRect(x + 3, y + 3, cw - 6, ch - 6);
    ctx.strokeStyle = d.border;
    ctx.lineWidth = 5;
    ctx.strokeRect(x + 8, y + 8, cw - 16, ch - 16);
    ctx.fillStyle = d.fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const size = d.text.length >= 4 ? 52 : 62;
    ctx.font = `700 ${size}px "Microsoft YaHei","PingFang SC",sans-serif`;
    ctx.fillText(d.text, x + cw / 2, y + ch * 0.44);
    ctx.font = '600 17px "Arial",sans-serif';
    ctx.globalAlpha = 0.72;
    ctx.fillText(d.sub, x + cw / 2, y + ch * 0.78);
    ctx.globalAlpha = 1;
  }
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
