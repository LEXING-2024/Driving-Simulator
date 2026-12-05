import fs from 'fs';
import zlib from 'zlib';

const j = JSON.parse(zlib.gunzipSync(fs.readFileSync('public/data/road-bake.json.gz')));
const cands = j.baseTokens.filter((x) => String(x.id) === '81' && x.n === '广封线');
const t = cands.find((x) => {
  for (let i = 0; i < x.p.length - 1; i++) {
    const ds = Math.hypot(x.p[i + 1][0] - x.p[i][0], x.p[i + 1][1] - x.p[i][1]);
    if (ds <= 8 && Math.abs(x.elev[i + 1] - x.elev[i]) > 2) return true;
  }
  return false;
});
console.log('cands', cands.length, 'pts', t.p.length, 'd', t.d.toFixed(0), 'ra', t.ra, 'uturn', t.uturn, 'b', t.b, 'u', t.u);
const s = [0];
for (let i = 1; i < t.p.length; i++) s.push(s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
const e = t.elev.slice();
const steps = () => {
  const out = [];
  for (let i = 0; i < t.p.length - 1; i++) {
    const ds = s[i + 1] - s[i];
    if (ds <= 12 && Math.abs(e[i + 1] - e[i]) > 1.2) out.push([i, +ds.toFixed(2), +(e[i + 1] - e[i]).toFixed(2), +s[i].toFixed(0)]);
  }
  return out;
};
console.log('before', steps());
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
  while (a > 0 && (s[worstK] - s[a - 1] < 120 || worstK - a < 2)) a--;
  while (b < t.p.length - 1 && (s[b + 1] - s[worstK + 1] < 120 || b - worstK < 2)) b++;
  const ya = e[a], yb = e[b];
  const L = Math.max(1e-3, s[b] - s[a]);
  console.log('iter', guard, 'step', worstK, 'window', a, b, 's', s[a].toFixed(0), s[b].toFixed(0), 'dy', (yb - ya).toFixed(1));
  for (let k = a + 1; k < b; k++) e[k] = ya + ((yb - ya) * (s[k] - s[a])) / L;
  console.log(' after', steps().slice(0, 5));
}
