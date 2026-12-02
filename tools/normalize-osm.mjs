// 把 Overpass `out tags geom` 结果转成项目通用的 nodes+ways 结构。
// 多个输入文件共享同一张坐标→node id 表，保证跨文件（高要南/北、四会）的路口拓扑能接上。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.length < 2) {
  console.error('usage: node tools/normalize-osm.mjs <out.json> <in1.json> [in2.json ...]');
  process.exit(1);
}
const output = args[0];
const inputs = args.slice(1);

const ways = new Map();
const nodeIds = new Map();
const nodes = [];

/** 53 位坐标哈希：同一坐标在任何文件里都得到同一个 id，跨文件拓扑自然接上。 */
function hash53(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const nodeIdAt = (lon, lat) => {
  const key = `${lon.toFixed(7)},${lat.toFixed(7)}`;
  let id = nodeIds.get(key);
  if (id == null) {
    id = 1_000_000_000_000 + (hash53(key) % 8_000_000_000_000_000);
    nodeIds.set(key, id);
    nodes.push({ type: 'node', id, lat: +lat.toFixed(7), lon: +lon.toFixed(7) });
  }
  return id;
};

for (const input of inputs) {
  const src = JSON.parse(fs.readFileSync(path.resolve(ROOT, input), 'utf8'));
  for (const el of src.elements || []) {
    if (el.type !== 'way') continue;
    let ids;
    if (el.geometry) ids = el.geometry.map((g) => nodeIdAt(g.lon, g.lat));
    else if (el.nodes) ids = el.nodes;
    else continue;
    if (ids.length < 2) continue;
    const prev = ways.get(el.id);
    if (!prev || ids.length > prev.nodes.length) ways.set(el.id, { type: 'way', id: el.id, tags: el.tags || {}, nodes: ids });
  }
}

fs.mkdirSync(path.dirname(path.resolve(ROOT, output)), { recursive: true });
fs.writeFileSync(path.resolve(ROOT, output), JSON.stringify({ version: 0.6, generator: 'normalize-osm', elements: [...ways.values(), ...nodes] }));
console.log(`${output}: ways ${ways.size}, nodes ${nodes.length}, bytes ${(fs.statSync(path.resolve(ROOT, output)).size / 1e6).toFixed(2)}MB`);
