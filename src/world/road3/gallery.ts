/**
 * road2 路口画廊：把真实路网里挑出来的复杂路口，用新拓扑方法逐个渲染成图版。
 *
 * 每块图版 = 一个 site（或一个环岛）的正射图 + 标题 + 数据脚注 + 比例尺。
 * 渲染走 draw.ts，与质检页同一套代码，所以图上看到的就是几何真值。
 *
 * URL:
 *   ?one=<n>     只渲染第 n 块，铺满窗口（截图用）
 *   ?cols=<n>    网格列数（默认 3）
 */
import { buildTopo } from './topo';
import { buildSites } from './sites';
import { buildScene } from './scene';
import type { BBox } from './scene';
import { drawScaleBar, drawScene } from './draw';
import type { View } from './draw';

interface Pick {
  id: number;
  name: string;
  cat: string;
  x: number;
  z: number;
  halfW: number;
  score: number;
  deg: number;
  note: string;
}

const CAT_LABEL: Record<string, string> = {
  cross: '十字路口',
  star: '多岔星形路口',
  multi: '多岔路口',
  t: '丁字路口',
  ring: '环岛',
  dual: '双幅路',
  uturn: '掉头口',
  ramp: '匝道汇入',
};

async function loadJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return (await r.json()) as T;
}

function main(): void {
  const params = new URLSearchParams(location.search);
  const one = params.get('one');
  const cols = Number(params.get('cols') ?? 3);

  (async () => {
    const [world, topoJson, gallery] = await Promise.all([
      loadJson<{ roads: never[] }>('data/world.json'),
      loadJson<never>('data/road-topology.json'),
      loadJson<{ picks: Pick[] }>('data/road2-gallery.json'),
    ]);
    const topo = buildTopo(world as never, topoJson as never);
    const sites = buildSites(topo);

    const picks = gallery.picks;
    const root = document.getElementById('grid') as HTMLDivElement;
    const list = one !== null ? [picks[Number(one)]] : picks;
    if (one !== null) {
      root.style.gridTemplateColumns = '1fr';
      document.body.classList.add('single');
    } else {
      root.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    }

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const idx = one !== null ? Number(one) : i;
      const card = document.createElement('div');
      card.className = 'card';
      card.id = `p${idx}`;
      const title = document.createElement('div');
      title.className = 'title';
      title.innerHTML = `<b>${String(idx + 1).padStart(2, '0')}</b> ${p.name}<span>${CAT_LABEL[p.cat] ?? p.cat}</span>`;
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = p.note;
      const wrap = document.createElement('div');
      wrap.className = 'canvasWrap';
      const canvas = document.createElement('canvas');
      wrap.appendChild(canvas);
      card.append(title, sub, wrap);
      root.appendChild(card);

      canvas.style.width = '100%';
      canvas.style.aspectRatio = '4 / 3';
      canvas.style.display = 'block';
      const view: View = { cx: p.x, cz: p.z, halfW: p.halfW };
      const box: BBox = [p.x - p.halfW, p.z - (p.halfW * 3) / 4, p.x + p.halfW, p.z + (p.halfW * 3) / 4];
      const focus = new Set<number>();
      if (p.id >= 0) focus.add(p.id);
      const s = buildScene(topo, sites, box, focus.size ? { onlySites: focus } : {});
      drawScene(canvas, s, view, { circle: true });
      drawScaleBar(canvas, view);
    }
    (window as unknown as { __ready: boolean }).__ready = true;
  })();
}

main();
