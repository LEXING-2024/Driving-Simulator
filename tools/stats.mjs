import fs from 'node:fs';
for (const f of ['roads','layers','buildings']) {
  const j = JSON.parse(fs.readFileSync(`data/raw/${f}.json`,'utf8'));
  console.log(f, 'elements', j.elements.length);
  const ways = j.elements.filter(e=>e.type==='way');
  console.log(' ways', ways.length, 'nodes', j.elements.filter(e=>e.type==='node').length);
  const hw={}, rw={};
  for (const w of ways) { if (w.tags?.highway) hw[w.tags.highway]=(hw[w.tags.highway]||0)+1; if (w.tags?.railway) rw[w.tags.railway]=(rw[w.tags.railway]||0)+1; }
  console.log(' highway', hw);
  if (Object.keys(rw).length) console.log(' railway', rw);
}
