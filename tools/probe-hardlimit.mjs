// 复算：对含台阶的 token 再跑一次 hardLimit，看能否消除（判断 finalize 是否漏掉它）
import fs from 'fs';
import zlib from 'zlib';

const j = JSON.parse(zlib.gunzipSync(fs.readFileSync('public/data/road-bake.json.gz')));
const T = j.baseTokens;
const V = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)(_link)?$/;

function clampSlope(y, ds, maxGrade, fixA, fixB) {
  const n = y.length;
  for (let it = 0; it < 400; it++) {
    let worst = 0;
    for (let i = 0; i < n - 1; i++) {
      const dy = y[i + 1] - y[i];
      const lim = maxGrade * ds[i];
      const over = Math.abs(dy) - lim;
      if (over <= 2e-4) continue;
      worst = Math.max(worst, over);
      const sg = dy > 0 ? 1 : -1;
      const canA = !(fixA && i === 0), canB = !(fixB && i + 1 === n - 1);
      if (canA && canB) { y[i] += (sg * over) / 2; y[i + 1] -= (sg * over) / 2; }
      else if (canA) y[i] += sg * over;
      else if (canB) y[i + 1] -= sg * over;
    }
    if (worst < 8e-4) break;
  }
}
function hardLimit(s, y, hm) {
  const out = y.slice();
  const n = out.length;
  const L = Math.max(1e-6, s[n - 1] - s[0]);
  if (Math.abs(out[n - 1] - out[0]) > hm * L) {
    const y0 = out[0], y1 = out[n - 1];
    if (y0 <= y1) for (let i = 0; i < n; i++) out[i] = y0 + hm * (s[i] - s[0]);
    else for (let i = 0; i < n; i++) out[i] = y1 + hm * (s[n - 1] - s[i]);
    return out;
  }
  const ds = [];
  for (let i = 0; i < n - 1; i++) ds.push(Math.max(0.5, s[i + 1] - s[i]));
  clampSlope(out, ds, hm, true, true);
  return out;
}

const candidates = [];
for (const t of T) {
  if (!V.test(t.c) || !t.elev || t.elev.length !== t.p.length) continue;
  for (let i = 0; i < t.p.length - 1; i++) {
    const ds = Math.hypot(t.p[i + 1][0] - t.p[i][0], t.p[i + 1][1] - t.p[i][1]);
    const dy = Math.abs(t.elev[i + 1] - t.elev[i]);
    if (ds <= 8 && dy > 2) { candidates.push({ t, i, ds, dy }); break; }
  }
}
console.log('tokens with step', candidates.length);
let fixedByHard = 0, still = 0;
const samples = [];
for (const c of candidates) {
  const t = c.t;
  const s = [0];
  for (let i = 1; i < t.p.length; i++) s.push(s[i - 1] + Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]));
  const hm = t.u ? 0.08 : t.b ? 0.25 : ({ motorway: 0.035, trunk: 0.05, primary: 0.06, secondary: 0.07, tertiary: 0.08, residential: 0.12, living_street: 0.1, unclassified: 0.15, service: 0.15 }[t.c] ?? 0.12);
  const out = hardLimit(s, t.elev, hm);
  let bad = 0;
  for (let i = 0; i < out.length - 1; i++) {
    const ds = s[i + 1] - s[i];
    if (ds <= 8 && Math.abs(out[i + 1] - out[i]) > 2) bad++;
  }
  if (bad) { still++; if (samples.length < 8) samples.push([t.id, t.n, t.c, 'stillBad', bad, 'elevLen', t.elev.length, 'pLen', t.p.length, 'ra', t.ra, 'b', t.b, 'u', t.u, 'd', t.d.toFixed(0)]); }
  else fixedByHard++;
}
console.log('hardLimit 可消除', fixedByHard, '仍残留', still);
for (const s of samples) console.log(s.join(' | '));
