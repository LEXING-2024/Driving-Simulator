/** 找一条桥 / 一条隧的中心坐标：node tools/road2-run.mjs tools/road3/probe-brtu.ts */
import fs from 'node:fs';
import path from 'node:path';
import { buildTopo } from '../../src/world/road3/topo';

const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/world.json'), 'utf8'));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/road-topology.json'), 'utf8'));
const t = buildTopo(world, tp) as any;

for (const kind of ['br', 'tu']) {
  const list = t.segs.filter((s: any) => s[kind] && s.len > 60 && s.len < 600 && !s.ring).sort((a: any, b: any) => b.len - a.len);
  console.log(`\n${kind}: ${list.length} 条`);
  for (const s of list.slice(0, 5)) {
    const mid = s.pts[Math.floor(s.pts.length / 2)];
    console.log(`  seg#${s.id} way#${s.way} len=${s.len.toFixed(0)} w=${s.w} ${s.cls} ${s.name || '(无名)'} @ ${mid[0].toFixed(0)},${mid[1].toFixed(0)}`);
  }
}


