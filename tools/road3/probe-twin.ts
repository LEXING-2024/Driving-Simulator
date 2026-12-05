import fs from "node:fs";
import path from "node:path";
import { buildTopo } from "../../src/world/road3/topo";
import { narrowTwins } from "../../src/world/road3/fit3";
const ROOT = process.cwd();
const world = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/world.json"), "utf8"));
const tp = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/road-topology.json"), "utf8"));
const t = buildTopo(world, tp) as any;
const st = narrowTwins(t);
let bdn = 0, skn = 0, yn = 0;
for (const s of t.segs) {
  const a = s as any;
  if (a.r3bd) bdn++;
  if (a.r3skip) skn++;
  if (a.r3y) yn++;
}
console.log("pairs", st.pairs, "segs", st.segs, "bd", bdn, "skip", skn, "yellow", yn);
let c = 0;
for (const s of t.segs) {
  const a = s as any;
  if ((a.r3bd || a.r3skip) && c < 5) {
    console.log(`  #${s.id} ${s.cls}${s.name ? "/" + s.name : ""} w=${s.w.toFixed(1)} bd=${a.r3bd ?? 0} skip=${a.r3skip ?? 0} y=${a.r3y ?? 0}`);
    c++;
  }
}

