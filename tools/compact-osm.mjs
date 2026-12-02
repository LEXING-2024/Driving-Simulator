// 删除没有被任何 way 引用的 node，避免多轮合并后节点表越滚越大。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const file = process.argv[2];
if (!file) {
  console.error('usage: node tools/compact-osm.mjs <file.json>');
  process.exit(1);
}
const p = path.resolve(ROOT, file);
const j = JSON.parse(fs.readFileSync(p, 'utf8'));
const use = new Set();
for (const el of j.elements) if (el.type === 'way') for (const n of el.nodes || []) use.add(n);
const before = j.elements.length;
j.elements = j.elements.filter((el) => el.type !== 'node' || use.has(el.id));
fs.writeFileSync(p, JSON.stringify(j));
console.log(`${file}: ${before} -> ${j.elements.length} elements`);
