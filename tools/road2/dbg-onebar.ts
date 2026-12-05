import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';
import { pointInPoly, polyArea, dist } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const box: [number, number, number, number] = [32708, -19020, 32870, -18880];
const s = buildScene(topo, sites, box);
const P: [number, number] = [32833.3, -18967.5];
let k = 0;
for (const p of s.paint) {
  if (p.length > 6) continue;
  if (!pointInPoly(P, p)) continue;
  console.log('poly', p.length, 'area', polyArea(p).toFixed(2));
  console.log('  ', p.map((q) => `(${q[0].toFixed(2)},${q[1].toFixed(2)})`).join(' '));
  if (++k > 6) break;
}
// 该点附近有哪些 seg
for (const seg of topo.segs) {
  for (const q of seg.pts) {
    if (dist(q, P) < 30) {
      console.log(`seg ${seg.id} ${seg.cls} w=${seg.w} lanes=${seg.lanes} len=${seg.len.toFixed(1)} oneway=${seg.oneway} name=${seg.name} pts=${seg.pts.length} first=(${seg.pts[0][0].toFixed(1)},${seg.pts[0][1].toFixed(1)}) last=(${seg.pts[seg.pts.length-1][0].toFixed(1)},${seg.pts[seg.pts.length-1][1].toFixed(1)})`);
      break;
    }
  }
}

