// 把 Overpass 的「水系关系」原始结果并进 layers.json。
// normalize-osm 只保留 way，西江/星湖这类 multpolygon 水体在 relation 里，必须单独合并。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const target = path.join(ROOT, 'data/raw/layers.json');
const layer = JSON.parse(fs.readFileSync(target, 'utf8'));
let extraFiles = process.argv.slice(2);
// 不带参数时自动扫描 data/raw/osm 下的水系原始结果，方便 `npm run data:water` 一把重跑。
if (!extraFiles.length) {
  const dir = path.join(ROOT, 'data/raw/osm');
  extraFiles = fs
    .readdirSync(dir)
    .filter((f) => /water|river|lake/i.test(f) && f.endsWith('.json'))
    .map((f) => path.posix.join('data/raw/osm', f));
}
if (!extraFiles.length) {
  console.error('usage: node tools/merge-water.mjs [raw1.json ...]  (无参数时扫描 data/raw/osm/*water*.json)');
  process.exit(1);
}

const seen = new Set(layer.elements.map((el) => `${el.type}:${el.id}`));
let addedRel = 0;
let addedWay = 0;
for (const f of extraFiles) {
  const src = JSON.parse(fs.readFileSync(path.resolve(ROOT, f), 'utf8'));
  for (const el of src.elements || []) {
    const key = `${el.type}:${el.id}`;
    if (seen.has(key)) continue;
    const t = el.tags || {};
    const isWater = t.natural === 'water' || t.waterway === 'riverbank';
    if (!isWater) continue;
    if (el.type === 'relation') {
      if (!(el.members || []).some((m) => m.geometry)) continue;
      addedRel++;
    } else if (el.type === 'way') {
      if (!el.geometry) continue;
      addedWay++;
    } else continue;
    seen.add(key);
    layer.elements.push(el);
  }
}
fs.writeFileSync(target, JSON.stringify(layer));
console.log(`layers.json +relations ${addedRel} +ways ${addedWay} -> elements ${layer.elements.length}`);
