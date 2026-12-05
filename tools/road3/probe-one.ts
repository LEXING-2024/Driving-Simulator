import fs from "node:fs"; import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
const R=process.cwd();
const world=JSON.parse(fs.readFileSync(path.join(R,"public/data/world.json"),"utf8"));
const tp=JSON.parse(fs.readFileSync(path.join(R,"public/data/road-topology.json"),"utf8"));
const t=buildTopo(world,tp);
const id=Number(process.env.ID||44748);
const s=(t.segs as any[]).find(x=>x.id===id);
console.log(`#${s.id} ${s.cls} w=${s.w} len=${s.len.toFixed(1)} 点数=${s.pts.length}`);
let acc=0;
for(let i=0;i<s.pts.length;i++){
  if(i) acc+=Math.hypot(s.pts[i][0]-s.pts[i-1][0], s.pts[i][1]-s.pts[i-1][1]);
  const a = i>0 ? [s.pts[i][0]-s.pts[i-1][0], s.pts[i][1]-s.pts[i-1][1]] : null;
  const b = i<s.pts.length-1 ? [s.pts[i+1][0]-s.pts[i][0], s.pts[i+1][1]-s.pts[i][1]] : null;
  let deg=0;
  if(a&&b){const la=Math.hypot(...a), lb=Math.hypot(...b); if(la>3&&lb>3) deg=Math.round(Math.acos(Math.max(-1,Math.min(1,(a[0]*b[0]+a[1]*b[1])/(la*lb))))*180/Math.PI);}
  console.log(`  [${i}] s=${acc.toFixed(1)} (${s.pts[i][0].toFixed(1)},${s.pts[i][1].toFixed(1)}) 转${deg}°`);
}

