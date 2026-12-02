import fs from 'node:fs';
const j = JSON.parse(fs.readFileSync('data/raw/layers.json','utf8'));
const rel = j.elements.filter(e=>e.type==='relation');
console.log('relations', rel.length);
for (const r of rel.slice(0,3)) console.log(JSON.stringify({tags:r.tags,members:r.members?.length, mem0:r.members?.[0]}).slice(0,500));
const water = j.elements.filter(e=>e.tags?.natural==='water');
console.log('water', water.length, 'closed ways', water.filter(w=>w.type==='way'&&w.geometry?.length>3&&w.geometry[0].lat===w.geometry.at(-1).lat).length);
const kinds={}; for (const w of j.elements) { const t=w.tags||{}; const k=t.landuse||t.leisure||t.natural||t.railway||t.waterway||t.man_made; if(k) kinds[k]=(kinds[k]||0)+1; }
console.log(kinds);
