import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { nodeGeom } from '../../src/world/road3/build';
import { polyArea } from '../../src/world/road3/geom';
import type { V2 } from '../../src/world/road3/geom';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);

for (const id of [6529779488611456, 7817650348188819]) {
  const nd = topo.nodes.find((n) => n.id === id);
  if (!nd) continue;
  const g = nodeGeom(topo, nd);
  console.log(`\n=== node#${nd.i} ${nd.kind} deg=${nd.deg} (${nd.x},${nd.z}) ===`);
  nd.legs.forEach((li, k) => {
    const l = topo.legs[li];
    const m = g.mouths[k];
    console.log(
      ` leg${k} b=${((l.bearing * 180) / Math.PI).toFixed(0)}° trim=${g.trims[k].toFixed(2)} w=${m.w.toFixed(2)} ` +
        `L=(${(m.L[0] - nd.x).toFixed(2)},${(m.L[1] - nd.z).toFixed(2)}) R=(${(m.R[0] - nd.x).toFixed(2)},${(m.R[1] - nd.z).toFixed(2)})`
    );
  });
  const f = g.face!;
  console.log(` face ${f.length} pts area=${polyArea(f).toFixed(1)}`);
  // 自交检测
  const seg = (a: V2, b: V2, c: V2, d: V2) => {
    const cr = (p: V2, q: V2, r: V2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = cr(a, b, c), d2 = cr(a, b, d), d3 = cr(c, d, a), d4 = cr(c, d, b);
    return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
  };
  let hits = 0;
  for (let i = 0; i < f.length; i++) {
    for (let j = i + 2; j < f.length; j++) {
      if (i === 0 && j === f.length - 1) continue;
      if (seg(f[i], f[(i + 1) % f.length], f[j], f[(j + 1) % f.length])) {
        if (hits < 3) console.log(`  自交 edge${i}-${j}`);
        hits++;
      }
    }
  }
  console.log(` 自交对数 ${hits}`);
  // 最长的相邻边（用来找"直连"的长弦）
  let worst = 0, wi = 0;
  for (let i = 0; i < f.length; i++) {
    const a = f[i], b = f[(i + 1) % f.length];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d > worst) { worst = d; wi = i; }
  }
  const a = f[wi], b = f[(wi + 1) % f.length];
  console.log(` 最长边 ${worst.toFixed(2)}m at (${(a[0]-nd.x).toFixed(1)},${(a[1]-nd.z).toFixed(1)})→(${(b[0]-nd.x).toFixed(1)},${(b[1]-nd.z).toFixed(1)})`);
}

