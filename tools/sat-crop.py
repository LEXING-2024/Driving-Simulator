#!/usr/bin/env python
"""端州 z18 卫星图裁切 + 路网叠加，用于按真实影像核对路口/车道/桥头/高架。

用法:
  python tools/sat-crop.py --rect -6000,-3000,-1000,500 --out .tmp/sat.png --px 1400
  python tools/sat-crop.py --at -2900,-220 --half 260 --out .tmp/j1.png --px 1200 --label

坐标：世界米制，x 东、z 南（北为负），与项目一致。
"""
import argparse, json, math, os
from PIL import Image, ImageDraw, ImageFont

Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REF = os.path.join(ROOT, 'reference', '端州_z18')

# 整幅拼接参数（来自 manifest）
LON0, LON1 = 112.398376, 112.549438
LAT0, LAT1 = 23.173189, 23.03677      # 北, 南
FULL_W, FULL_H = 28160, 27648
M_LON, M_LAT = 102432.60368753257, 110540.0
OLON, OLAT = 112.5, 23.05

X0 = (LON0 - OLON) * M_LON
X1 = (LON1 - OLON) * M_LON
Z0 = -(LAT0 - OLAT) * M_LAT
Z1 = -(LAT1 - OLAT) * M_LAT
MPP = 0.549

QUADS = [
    ('NW', 0, 0, '端州_z18_1_NW.jpg'),
    ('NE', 14080, 0, '端州_z18_2_NE.jpg'),
    ('SW', 0, 13824, '端州_z18_3_SW.jpg'),
    ('SE', 14080, 13824, '端州_z18_4_SE.jpg'),
]

CLASS_COL = {
    'motorway': (255, 90, 90), 'trunk': (255, 130, 60), 'primary': (255, 210, 60),
    'secondary': (120, 230, 120), 'tertiary': (90, 200, 240), 'residential': (200, 200, 255),
}


def world_to_full(x, z):
    return (x - X0) / MPP, (z - Z0) / MPP


def load_crop(cx0, cz0, cx1, cz1):
    """按世界矩形拼一张裁切图（只读命中的象限）。"""
    fx0, fz0 = world_to_full(cx0, cz0)
    fx1, fz1 = world_to_full(cx1, cz1)
    w = max(2, int(round(fx1 - fx0)))
    h = max(2, int(round(fz1 - fz0)))
    out = Image.new('RGB', (w, h), (14, 17, 20))
    for name, ox, oy, fn in QUADS:
        qx0, qy0 = ox, oy
        qx1, qy1 = ox + 14080, oy + 13824
        ix0, iy0 = max(fx0, qx0), max(fz0, qy0)
        ix1, iy1 = min(fx1, qx1), min(fz1, qy1)
        if ix1 <= ix0 or iy1 <= iy0:
            continue
        im = Image.open(os.path.join(REF, fn))
        im = im.crop((int(ix0 - qx0), int(iy0 - qy0), int(ix1 - qx0), int(iy1 - qy0)))
        out.paste(im, (int(ix0 - fx0), int(iy0 - fz0)))
    return out, fx0, fz0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rect', help='x0,z0,x1,z1 世界坐标')
    ap.add_argument('--at', help='中心 x,z')
    ap.add_argument('--half', type=float, default=300)
    ap.add_argument('--out', default='.tmp/sat.png')
    ap.add_argument('--px', type=int, default=1400)
    ap.add_argument('--label', action='store_true')
    ap.add_argument('--grid', type=int, default=100, help='网格间距（米），0 关闭')
    ap.add_argument('--roads', default='public/data/world.json')
    ap.add_argument('--alpha', type=int, default=150)
    args = ap.parse_args()

    if args.rect:
        cx0, cz0, cx1, cz1 = [float(v) for v in args.rect.split(',')]
    else:
        ax, az = [float(v) for v in args.at.split(',')]
        cx0, cz0, cx1, cz1 = ax - args.half, az - args.half, ax + args.half, az + args.half

    img, fx0, fz0 = load_crop(cx0, cz0, cx1, cz1)
    sw, sh = img.size
    scale = args.px / max(sw, sh)
    if scale < 1:
        img = img.resize((max(1, int(sw * scale)), max(1, int(sh * scale))), Image.LANCZOS)
    sw, sh = img.size
    sx = sw / (cx1 - cx0)
    sz = sh / (cz1 - cz0)
    print(f'crop world {cx0:.0f},{cz0:.0f} .. {cx1:.0f},{cz1:.0f}  src {int(cx1-cx0)/MPP:.0f}x{int(cz1-cz0)/MPP:.0f}px -> {sw}x{sh}  1px={1/sx:.2f}m')

    ov = Image.new('RGBA', img.size, (0, 0, 0, 0))
    dr = ImageDraw.Draw(ov)
    try:
        font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 14)
        fontb = ImageFont.truetype('C:/Windows/Fonts/msyhbd.ttc', 15)
    except Exception:
        font = fontb = ImageFont.load_default()

    def P(x, z):
        return ((x - cx0) * sx, (z - cz0) * sz)

    # 网格
    if args.grid:
        g = args.grid
        gx = math.floor(cx0 / g) * g
        while gx <= cx1:
            px = (gx - cx0) * sx
            dr.line([(px, 0), (px, sh)], fill=(255, 255, 255, 55), width=1)
            dr.text((px + 3, 4), f'{gx:.0f}', font=font, fill=(255, 255, 255, 190))
            gx += g
        gz = math.floor(cz0 / g) * g
        while gz <= cz1:
            py = (gz - cz0) * sz
            dr.line([(0, py), (sw, py)], fill=(255, 255, 255, 55), width=1)
            dr.text((3, py + 1), f'{gz:.0f}', font=font, fill=(255, 255, 255, 190))
            gz += g

    world = json.load(open(os.path.join(ROOT, args.roads), encoding='utf-8'))
    a = args.alpha
    lanes_labels = []
    for r in world['roads']:
        pts = r['x']
        if not pts:
            continue
        xs = [p[0] for p in pts]
        zs = [p[1] for p in pts]
        if max(xs) < cx0 or min(xs) > cx1 or max(zs) < cz0 or min(zs) > cz1:
            continue
        c = r['c']
        base = c.replace('_link', '')
        col = CLASS_COL.get(base, (150, 150, 160))
        w = 4 if base in ('motorway', 'trunk') else 3 if base in ('primary', 'secondary') else 2
        if c in ('footway', 'path', 'steps', 'cycleway', 'pedestrian'):
            col, w = (140, 140, 150), 1
        seg_col = tuple(col) + (a,)
        if r.get('b'):
            seg_col = (255, 0, 200, 230)
        elif r.get('u'):
            seg_col = (0, 220, 255, 230)
        line = [P(p[0], p[1]) for p in pts]
        if len(line) > 1:
            dr.line(line, fill=seg_col, width=w)
        # 车道数标签：只标机动车道且足够长
        if args.label and not r.get('b') and not r.get('u') and c not in ('footway', 'path', 'steps', 'cycleway', 'pedestrian'):
            if r.get('l', 0) >= 4 and len(line) > 2:
                mid = line[len(line) // 2]
                lanes_labels.append((mid, f"{r['l']}L", r.get('w', 0), r.get('n', '')))
    for (mx, my), txt, wid, nm in lanes_labels:
        dr.rectangle([mx - 11, my - 8, mx + 11, my + 8], fill=(0, 0, 0, 170))
        dr.text((mx - 8, my - 7), txt, font=font, fill=(255, 255, 210, 255))

    img = Image.alpha_composite(img.convert('RGBA'), ov).convert('RGB')
    os.makedirs(os.path.dirname(os.path.abspath(args.out)) or '.', exist_ok=True)
    img.save(args.out, quality=90)
    print('saved', args.out)


if __name__ == '__main__':
    main()
