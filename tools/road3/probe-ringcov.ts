import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { ringMarkings } from "../../src/world/road3/paint3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const rb = t.rings.find((r: any) => r.id === 2);
const mk = ringMarkings(rb);
const byR = new Map<string, { n: number; len: number }>();
for (const p of mk) {
  const h = p.length / 2;
  const A = p.slice(0, h);
  let sx = 0, sz = 0;
  for (const q of p) { sx += q[0]; sz += q[1]; }
  const r = Math.hypot(sx / p.length - rb.center[0], sz / p.length - rb.center[1]);
  if (r < 5) continue;
  let len = 0;
  for (let i = 1; i < A.length; i++) len += Math.hypot(A[i][0] - A[i - 1][0], A[i][1] - A[i - 1][1]);
  const key = r.toFixed(1);
  const o = byR.get(key) ?? { n: 0, len: 0 };
  o.n++; o.len += len;
  byR.set(key, o);
}
for (const [k, v] of [...byR].sort((a, b) => +a[0] - +b[0])) {
  const circ = 2 * Math.PI * +k;
  console.log(`r=${k}  段数 ${v.n}  总长 ${v.len.toFixed(0)}m / 周长 ${circ.toFixed(0)}m  = ${((v.len / circ) * 100).toFixed(0)}%`);
}

