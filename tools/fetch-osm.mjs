// 按网格分块抓取 Overpass 数据（带缓存/重试/多端点），供 merge-raw.mjs 合并。
// 用法: node tools/fetch-osm.mjs roads|layers|buildings|rail [tileDeg] [west south east north]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW = path.join(ROOT, 'data', 'raw');
const CACHE = path.join(RAW, 'osm');
fs.mkdirSync(CACHE, { recursive: true });

const kind = process.argv[2] || 'roads';
const tileDeg = parseFloat(process.argv[3] || '0.1');
const bbox = process.argv.length >= 8
  ? { west: +process.argv[4], south: +process.argv[5], east: +process.argv[6], north: +process.argv[7] }
  : { west: 112.186, south: 22.77, east: 112.883, north: 23.692 };

const QUERIES = {
  roads: (s, w, n, e) => `[out:json][timeout:120];way["highway"](${s},${w},${n},${e});out body;>;out skel qt;`,
  layers: (s, w, n, e) =>
    `[out:json][timeout:180];(` +
    `way["natural"~"^(water|wetland|wood|scrub|grassland|heath|bare_rock)$"](${s},${w},${n},${e});` +
    `way["waterway"~"^(river|canal)$"](${s},${w},${n},${e});` +
    `way["landuse"~"^(forest|residential|industrial|farmland|meadow|orchard|grass|quarry|landfill)$"](${s},${w},${n},${e});` +
    `way["leisure"~"^(park|garden|pitch|golf_course)$"](${s},${w},${n},${e});` +
    `way["place"~"^(island|islet)$"](${s},${w},${n},${e});` +
    `);out body;>;out skel qt;`,
  buildings: (s, w, n, e) => `[out:json][timeout:120];way["building"](${s},${w},${n},${e});out body;>;out skel qt;`,
  rail: (s, w, n, e) => `[out:json][timeout:60];way["railway"~"^(rail|light_rail)$"](${s},${w},${n},${e});out body;>;out skel qt;`,
};

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
];

const sleep = (ms) => {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
};

const q = QUERIES[kind];
if (!q) throw new Error(`unknown kind ${kind}`);

const nx = Math.ceil((bbox.east - bbox.west) / tileDeg - 1e-9);
const ny = Math.ceil((bbox.north - bbox.south) / tileDeg - 1e-9);
console.log(`${kind}: ${nx}x${ny} = ${nx * ny} tiles @ ${tileDeg}°`);

let done = 0;
let failed = 0;
for (let ix = 0; ix < nx; ix++) {
  for (let iy = 0; iy < ny; iy++) {
    const w = +(bbox.west + ix * tileDeg).toFixed(6);
    const e = +Math.min(bbox.east, bbox.west + (ix + 1) * tileDeg).toFixed(6);
    const s = +(bbox.south + iy * tileDeg).toFixed(6);
    const n = +Math.min(bbox.north, bbox.south + (iy + 1) * tileDeg).toFixed(6);
    const file = path.join(CACHE, `${kind}-t${ix}-${iy}.json`);
    if (fs.existsSync(file)) {
      try {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(j.elements)) {
          done++;
          continue;
        }
      } catch {}
      fs.rmSync(file, { force: true });
    }
    let ok = false;
    for (let attempt = 0; attempt < 6 && !ok; attempt++) {
      const ep = ENDPOINTS[attempt % ENDPOINTS.length];
      const tmp = file + '.part';
      try {
        execFileSync('curl.exe', [
          '-sS', '-m', '180', '-A', 'ZhaoqingDrive/1.0 (map build)',
          '-d', `data=${q(s, w, n, e)}`, ep, '-o', tmp,
        ], { stdio: 'ignore' });
        const txt = fs.readFileSync(tmp, 'utf8');
        const j = JSON.parse(txt);
        if (!Array.isArray(j.elements)) throw new Error('no elements');
        fs.renameSync(tmp, file);
        ok = true;
      } catch (err) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        process.stdout.write('x');
        sleep(2500 * (attempt + 1));
      }
    }
    if (!ok) {
      failed++;
      console.log(`\nfail tile ${ix},${iy} (${w},${s},${e},${n})`);
    } else {
      done++;
      process.stdout.write('.');
    }
  }
  console.log(`\nrow ${ix + 1}/${nx}  ok=${done} fail=${failed}`);
}
console.log(`\n${kind} done: ${done} ok, ${failed} failed`);
