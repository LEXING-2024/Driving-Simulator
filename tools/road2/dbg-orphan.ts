import fs from 'node:fs';
import { buildTopo } from '../../src/world/road3/topo';
import { buildSites } from '../../src/world/road3/sites';
import { buildScene } from '../../src/world/road3/scene';

const world = JSON.parse(fs.readFileSync('public/data/world.json', 'utf8'));
const topoJson = JSON.parse(fs.readFileSync('public/data/road-topology.json', 'utf8'));
const topo = buildTopo(world, topoJson);
const sites = buildSites(topo);
const s = buildScene(topo, sites, [6864, -11111, 6974, -10871]);
const rip = new Set<number>();
for (const p of s.road) { const id = (p as unknown as { seg?: number }).seg; if (id !== undefined) rip.add(id); }
const marked = new Set<number>();
for (const p of s.paint) { const id = (p as unknown as { seg?: number }).seg; if (id !== undefined) marked.add(id); }
let orphan = 0;
for (const id of marked) if (!rip.has(id)) { orphan++; if (orphan < 8) console.log('orphan seg', id, topo.segs[id].cls, topo.segs[id].len.toFixed(0), topo.segs[id].name); }
console.log('road polys', s.road.length, 'segs with ribbon', rip.size, 'segs with paint', marked.size, 'paint without ribbon', orphan);
let tagged = 0;
for (const p of s.road) if ((p as unknown as { seg?: number }).seg !== undefined) tagged++;
console.log('tagged road polys', tagged, 'faces', s.faces.length, 'rings', s.rings.length);

