import fs from "node:fs"; import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { buildSites } from "../../src/world/road3/sites";
import { narrowTwins } from "../../src/world/road3/fit3";
import { computeTrims3, solveSite } from "../../src/world/road3/junction3";
const R=process.cwd();
const world=JSON.parse(fs.readFileSync(path.join(R,"public/data/world.json"),"utf8"));
const tp=JSON.parse(fs.readFileSync(path.join(R,"public/data/road-topology.json"),"utf8"));
const t=buildTopo(world,tp); narrowTwins(t);
const sites=buildSites(t); const trims=computeTrims3(t,sites as any);
const s=(sites as any[]).find((x:any)=>Math.hypot(x.cx-7005.9,x.cz-795.5)<6);
const g=solveSite(t,s,trims);
const nd=[s.nodes[0].x??t.nodes[s.nodes[0]].x, s.nodes[0].z??t.nodes[s.nodes[0]].z] as any;
for(const c of g.corners as any[]){
  if(c.kind!=='arc'){console.log(`corner ${c.a}-${c.b} chamfer`);continue;}
  const dC=Math.hypot(c.C[0]-nd[0],c.C[1]-nd[1]);
  const dO=Math.hypot(c.O[0]-nd[0],c.O[1]-nd[1]);
  console.log(`corner ${c.a}-${c.b} R=${c.R.toFixed(2)} t=${c.t.toFixed(2)} sweep=${c.sweep.toFixed(2)} |C-node|=${dC.toFixed(2)} |O-node|=${dO.toFixed(2)} TA=(${c.TA[0].toFixed(1)},${c.TA[1].toFixed(1)}) TB=(${c.TB[0].toFixed(1)},${c.TB[1].toFixed(1)})`);
}
console.log(`node=(${nd[0]},${nd[1]}) ring 点数=${g.ring?g.ring.length:0}`);

