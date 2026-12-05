import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { mouthOf, ribbonChunks, profilesOf, widthAt } from '../../src/world/road3/surface';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const nd = topo.nodes.find((n) => n.id === 6529779488611456)!;
const g = nodeGeom(topo, nd);
console.log('node', nd.id, nd.kind, 'x,z', nd.x, nd.z);
nd.legs.forEach((li, k) => {
  const leg = topo.legs[li];
  const seg = topo.segs[leg.seg];
  const p = profilesOf(topo).get(leg.seg)!;
  const m = g.mouths[k];
  console.log(
    `leg${k} seg#${leg.seg} end=${leg.end} segLen=${seg.len.toFixed(1)} trim=${m.trim.toFixed(2)} ` +
      `prof[w=${p.w} wa=${p.wa} wb=${p.wb} ta=${p.ta.toFixed(0)} tb=${p.tb.toFixed(0)}] ` +
      `wAtTrim=${widthAt(p, leg.end === 0 ? m.trim : seg.len - m.trim).toFixed(2)} mouthW=${m.w.toFixed(2)}`
  );
  const l0 = topo.legs.find((l) => l.seg === leg.seg && l.end === 0)!;
  const l1 = topo.legs.find((l) => l.seg === leg.seg && l.end === 1)!;
  const mA = l0.i === leg.i ? m : mouthOf(topo, l0, 0.8);
  const mB = l1.i === leg.i ? m : mouthOf(topo, l1, 0.8);
  const ch = ribbonChunks(topo, seg, mA, mB, mA.trim, mB.trim, 150);
  const band = leg.end === 0 ? ch[0] : ch[ch.length - 1];
  const a = band[0];
  const b = band[Math.floor(band.length / 2)];
  console.log(`   chunks=${ch.length} band[0]=(${a[0].toFixed(2)},${a[1].toFixed(2)}) mid=(${b[0].toFixed(2)},${b[1].toFixed(2)}) chordLen=${Math.hypot(band[0][0]-band[band.length-1][0], band[0][1]-band[band.length-1][1]).toFixed(2)}`);
});

