import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const show = (label: string, pred: (n: any) => boolean) => {
  const nd = topo.nodes.find(pred);
  if (!nd) return console.log(label, 'none');
  console.log(`${label.padEnd(12)} node#${nd.i} id=${nd.id} (${nd.x},${nd.z}) ${nd.kind} effDeg=${nd.effDeg} w=${nd.legs.map((li: number) => topo.legs[li].w).join('/')}`);
};
show('小十字', (n) => n.kind === 'cross' && n.effDeg === 4 && n.legs.every((li: number) => topo.legs[li].w <= 8));
show('小丁字', (n) => n.kind === 't' && n.effDeg === 3 && n.legs.every((li: number) => topo.legs[li].w <= 8));
show('尽头', (n) => n.role === 'deadend' && topo.legs[n.legs[0]].w >= 7 && topo.legs[n.legs[0]].w <= 8);
show('双幅起点', (n) => n.pairs.length > 0 && n.role !== 'junction');
show('掉头候选', (n) => n.role === 'junction' && n.legs.some((li: number) => { const l = topo.legs[li]; return !l.oneway && l.w - l.w / l.lanes >= 9.2; }));
show('环岛', (n) => n.role === 'ring');

