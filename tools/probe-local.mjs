// 模拟 finalizeProfiles(localOnly) 的收敛情况
import fs from 'fs';
import zlib from 'zlib';

const j = JSON.parse(zlib.gunzipSync(fs.readFileSync('public/data/road-bake.json.gz')));
const T = j.baseTokens;
const V = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)(_link)?$/;
const SP = { motorway: 0.035, trunk: 0.05, primary: 0.06, secondary: 0.07, tertiary: 0.08, residential: 0.12, living_street: 0.1, unclassified: 0.15, service: 0.15 };

function stepCount(t) {
  let n = 0;
  for (let i = 0; i < t.p.length - 1; i++) {
    const ds = Math.hypot(t.p[i + 1][0] - t.p[i][0], t.p[i + 1][1] - t.p[i][1]);
    if (ds <= 8 && Math.abs(t.elev[i + 1] - t.elev[i]) > 2) n++;
  }
  return n;
}

let tokens = 0, fixed = 0, remain = 0, skip = {};
const ex = [];
for (const t of T) {
  if (!V.test(t.c) || !t.elev || t.elev.length !== t.p.length || (t.d || 0) < 15) continue;
  if (!stepCount(t)) continue;
  tokens++;
  if (t.ra) { skip.ra = (skip.ra || 0) + 1; continue; }
  if (t.uturn) { skip.uturn = (skip.uturn || 0) + 1; continue; }
  if (!(SP[t.c] ?? 0.12)) { skip.spec = (skip.spec || 0) + 1; continue; }
  const s = [0];
  for (let i = 1; i < t.p.length; i++) s.push(s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
  const e = t.elev.slice();
  const before = stepCount(t);
  for (let guard = 0; guard < 8; guard++) {
    let worst = -1, worstK = -1;
    for (let i = 0; i < t.p.length - 1; i++) {
      const ds = s[i + 1] - s[i];
      if (ds > 12) continue;
      const dy = Math.abs(e[i + 1] - e[i]);
      if (dy > 1.2 && dy > worst) { worst = dy; worstK = i; }
    }
    if (worstK < 0) break;
    let a = worstK, b = worstK + 1;
    while (a > 0 && s[worstK] - s[a - 1] < 70) a--;
    while (b < t.p.length - 1 && s[b + 1] - s[worstK + 1] < 70) b++;
    const ya = e[a], yb = e[b];
    const L = Math.max(1e-3, s[b] - s[a]);
    for (let k = a + 1; k < b; k++) e[k] = ya + ((yb - ya) * (s[k] - s[a])) / L;
  }
  const t2 = { p: t.p, elev: e };
  const after = stepCount(t2);
  if (after) { remain++; if (ex.length < 8) ex.push([t.id, t.n, t.c, 'before', before, 'after', after, 'pts', t.p.length, 'd', t.d.toFixed(0)]); }
  else fixed++;
}
console.log('tokens', tokens, 'fixed', fixed, 'remain', remain, skip);
for (const x of ex) console.log(x.join(' | '));
