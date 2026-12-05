import fs from "node:fs"; import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const R=process.cwd();
const world=JSON.parse(fs.readFileSync(path.join(R,"public/data/world.json"),"utf8"));
const tp=JSON.parse(fs.readFileSync(path.join(R,"public/data/road-topology.json"),"utf8"));
const t=buildTopo(world,tp);
for(const id of (process.env.IDS||"15479,15480,15476,15336,15490,18271").split(",").map(Number)){
  const s=(t.segs as any[]).find(x=>x.id===id); if(!s){console.log(id,"缺");continue;}
  const p0=s.pts[0], p1=s.pts[s.pts.length-1];
  console.log(`#${id} way=${s.way} ${s.cls} ${s.name||"-"} w=${s.w} l=${s.lanes} one=${s.oneway?1:0} L${s.layer??0} len=${s.len.toFixed(0)} n=${s.pts.length} from=${s.from} to=${s.to}  A=(${p0[0].toFixed(1)},${p0[1].toFixed(1)}) B=(${p1[0].toFixed(1)},${p1[1].toFixed(1)})`);
}

