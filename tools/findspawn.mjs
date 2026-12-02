import fs from 'node:fs';
const w = JSON.parse(fs.readFileSync('public/data/world.json','utf8'));
const names = ['端州四路','端州三路','天宁北路','星湖大道','信安大道','砚都大道','鼎湖大道','321国道','星湖西路'];
for (const n of names) {
  const rs = w.roads.filter(r=>r.n && r.n.includes(n)).slice(0,3);
  console.log(n, rs.length, rs.map(r=>({c:r.c,w:r.w,l:r.l,o:r.o,p:r.x[0]})));
}
// junctions near 112.47,23.05
const near = w.junctions.map(j=>({...j,d:Math.hypot(j.x+2870,j.z+220)})).sort((a,b)=>a.d-b.d).slice(0,5);
console.log('near junctions', near);
