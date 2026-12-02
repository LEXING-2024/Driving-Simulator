// 合并分块抓取的 Overpass JSON，按 type:id 去重
import fs from 'node:fs';
import path from 'node:path';

const RAW = path.resolve(import.meta.dirname, '..', 'data', 'raw');
const kind = process.argv[2] || 'roads';
const base = path.join(RAW, `${kind}.json`);
const files = fs
  .readdirSync(RAW)
  .filter((f) => f.startsWith(`${kind}-`) && f.endsWith('.json'))
  .map((f) => path.join(RAW, f));
if (fs.existsSync(base)) files.unshift(base);

const map = new Map();
for (const file of files) {
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    console.warn('skip bad', path.basename(file));
    continue;
  }
  for (const el of j.elements || []) {
    const key = `${el.type}:${el.id}`;
    const old = map.get(key);
    if (!old) {
      map.set(key, el);
      continue;
    }
    if (el.type === 'way') {
      const a = old.nodes?.length || 0;
      const b = el.nodes?.length || 0;
      if (b > a) map.set(key, el);
    }
  }
}

const elements = [...map.values()];
fs.writeFileSync(base, JSON.stringify({ version: 0.6, generator: 'merged', elements }));
const ways = elements.filter((e) => e.type === 'way').length;
console.log(kind, 'files', files.length, 'elements', elements.length, 'ways', ways);
