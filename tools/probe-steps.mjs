// P1a 残留台阶与路口距离
import fs from 'fs';
import zlib from 'zlib';

const j = JSON.parse(zlib.gunzipSync(fs.readFileSync('public/data/road-bake.json.gz')));
const T = j.baseTokens, J = j.junctions;
const V = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)(_link)?$/;
const b = { r15: 0, r30: 0, r60: 0, far: 0 };
let tot = 0;
const ex = [];
for (const t of T) {
  if (!V.test(t.c || '') || !t.elev || t.elev.length < 2 || (t.d || 0) < 15) continue;
  for (let i = 0; i < t.p.length - 1; i++) {
    const ds = Math.hypot(t.p[i + 1][0] - t.p[i][0], t.p[i + 1][1] - t.p[i][1]);
    const dy = Math.abs(t.elev[i + 1] - t.elev[i]);
    if (!(ds <= 8 && dy > 2)) continue;
    if (i > 0 && i < t.p.length - 2) {
      const a1 = Math.atan2(t.p[i][1] - t.p[i - 1][1], t.p[i][0] - t.p[i - 1][0]);
      const a2 = Math.atan2(t.p[i + 2][1] - t.p[i + 1][1], t.p[i + 2][0] - t.p[i + 1][0]);
      let dd = Math.abs(a2 - a1) % (Math.PI * 2);
      if (dd > Math.PI) dd = Math.PI * 2 - dd;
      if (dd > 1.05) continue;
    }
    tot++;
    const mx = (t.p[i][0] + t.p[i + 1][0]) / 2, mz = (t.p[i][1] + t.p[i + 1][1]) / 2;
    let dj = 1e9;
    for (const q of J) dj = Math.min(dj, Math.hypot(mx - q.x, mz - q.z));
    if (dj <= 15) b.r15++;
    else if (dj <= 30) b.r30++;
    else if (dj <= 60) b.r60++;
    else b.far++;
    if (ex.length < 8) ex.push([t.id, t.n || '(无名)', t.c, ds.toFixed(1), dy.toFixed(1), dj.toFixed(0)]);
  }
}
console.log(tot, b);
for (const e of ex) console.log(e.join(' | '));
