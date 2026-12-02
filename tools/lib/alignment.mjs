// src/world/alignment.ts
var DEFAULT_SPEC = { maxGrade: 0.08, minCurve: 60, crestR: 400, sagR: 400, hardMax: 0.12, clampInfeasible: true };
function roadSpec(c) {
  const link = c.endsWith("_link");
  const base = link ? c.slice(0, -5) : c;
  let spec;
  switch (base) {
    case "motorway":
      spec = { maxGrade: 0.03, minCurve: 210, crestR: 1e4, sagR: 4500, hardMax: 0.035 };
      break;
    case "trunk":
      spec = { maxGrade: 0.04, minCurve: 170, crestR: 4500, sagR: 2700, hardMax: 0.05 };
      break;
    case "primary":
      spec = { maxGrade: 0.05, minCurve: 150, crestR: 1800, sagR: 1500, hardMax: 0.06 };
      break;
    case "secondary":
      spec = { maxGrade: 0.055, minCurve: 130, crestR: 1350, sagR: 1050, hardMax: 0.07 };
      break;
    case "tertiary":
      spec = { maxGrade: 0.06, minCurve: 110, crestR: 600, sagR: 700, hardMax: 0.08 };
      break;
    case "busway":
      spec = { maxGrade: 0.06, minCurve: 110, crestR: 600, sagR: 700, hardMax: 0.08 };
      break;
    case "residential":
      spec = { maxGrade: 0.07, minCurve: 85, crestR: 400, sagR: 400, hardMax: 0.12 };
      break;
    case "living_street":
      spec = { maxGrade: 0.08, minCurve: 60, crestR: 150, sagR: 150, hardMax: 0.1 };
      break;
    case "service":
    case "unclassified":
      spec = { maxGrade: 0.08, minCurve: 60, crestR: 150, sagR: 150, hardMax: 0.15 };
      break;
    case "footway":
    case "pedestrian":
      return { maxGrade: 0.18, minCurve: 20, crestR: 50, sagR: 50, hardMax: 0.22, clampInfeasible: true };
    case "path":
      return { maxGrade: 0.25, minCurve: 20, crestR: 50, sagR: 50, hardMax: 0.35, clampInfeasible: true };
    case "steps":
      return { maxGrade: 0.45, minCurve: 6, crestR: 6, sagR: 6, hardMax: 0.5, clampInfeasible: true };
    case "cycleway":
      return { maxGrade: 0.08, minCurve: 40, crestR: 200, sagR: 200, hardMax: 0.12, clampInfeasible: true };
    case "track":
      return { maxGrade: 0.15, minCurve: 40, crestR: 100, sagR: 100, hardMax: 0.22, clampInfeasible: true };
    default:
      spec = DEFAULT_SPEC;
  }
  if (!link) return spec;
  return {
    ...spec,
    maxGrade: spec.maxGrade + 0.01,
    hardMax: (spec.hardMax ?? spec.maxGrade) + 0.02,
    minCurve: Math.max(40, spec.minCurve * 0.7)
  };
}
function railSpec(t) {
  switch (t) {
    case "high_speed":
      return { maxGrade: 0.02, minCurve: 300, crestR: 25e3, sagR: 15e3 };
    case "intercity":
      return { maxGrade: 0.02, minCurve: 250, crestR: 2e4, sagR: 12e3 };
    case "normal":
      return { maxGrade: 0.012, minCurve: 200, crestR: 1e4, sagR: 5e3 };
    case "light_rail":
      return { maxGrade: 0.035, minCurve: 120, crestR: 3e3, sagR: 2e3 };
    case "subway":
      return { maxGrade: 0.03, minCurve: 120, crestR: 3e3, sagR: 2e3 };
    case "tram":
      return { maxGrade: 0.06, minCurve: 60, crestR: 800, sagR: 600 };
    default:
      return { maxGrade: 0.02, minCurve: 200, crestR: 1e4, sagR: 5e3 };
  }
}
function stationsOf(pts) {
  const s = new Array(pts.length);
  s[0] = 0;
  for (let i = 1; i < pts.length; i++) {
    s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return s;
}
function medianFilter(v, radius = 2) {
  const n = v.length;
  if (n < 3 || radius <= 0) return v.slice();
  const out = new Array(n);
  const win = [];
  for (let i = 0; i < n; i++) {
    win.length = 0;
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    for (let k = a; k <= b; k++) win.push(v[k]);
    win.sort((p, q) => p - q);
    out[i] = win[Math.floor(win.length / 2)];
  }
  return out;
}
function robustGround(pts, halfWidth, sample) {
  const n = pts.length;
  const raw = new Array(n);
  const off = Math.max(0.8, Math.min(3.2, halfWidth * 0.6));
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let nx = -(b[1] - a[1]);
    let nz = b[0] - a[0];
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    const [x, z] = pts[i];
    const h0 = sample(x, z);
    const h1 = sample(x + nx * off, z + nz * off);
    const h2 = sample(x - nx * off, z - nz * off);
    raw[i] = h0 + h1 + h2 - Math.max(h0, h1, h2) - Math.min(h0, h1, h2);
  }
  const out = medianFilter(raw, 2);
  const ring = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < n; i++) {
    const [x, z] = pts[i];
    const hs = [];
    for (const r of [30, 60]) {
      for (const k of ring) {
        const a = k / 8 * Math.PI * 2;
        hs.push(sample(x + Math.cos(a) * r, z + Math.sin(a) * r));
      }
    }
    hs.sort((p, q) => p - q);
    const med = hs[hs.length >> 1];
    if (Math.abs(out[i] - med) > 12) out[i] = med;
  }
  return out;
}
function clampSlope(y, ds, maxGrade, fixA, fixB) {
  const n = y.length;
  if (n < 2) return;
  for (let it = 0; it < 400; it++) {
    let worst = 0;
    for (let i = 0; i < n - 1; i++) {
      const dy = y[i + 1] - y[i];
      const lim = maxGrade * ds[i];
      const over = Math.abs(dy) - lim;
      if (over <= 2e-4) continue;
      worst = Math.max(worst, over);
      const sg = dy > 0 ? 1 : -1;
      const canA = !(fixA && i === 0);
      const canB = !(fixB && i + 1 === n - 1);
      const k = 1;
      if (canA && canB) {
        y[i] += sg * over * k / 2;
        y[i + 1] -= sg * over * k / 2;
      } else if (canA) {
        y[i] += sg * over * k;
      } else if (canB) {
        y[i + 1] -= sg * over * k;
      }
    }
    if (worst < 8e-4) break;
  }
}
function curveSmooth(s, y, minCurve, fixA, fixB) {
  const n = y.length;
  if (n < 3) return;
  const ds = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  const g = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) g[i] = (y[i + 1] - y[i]) / ds[i];
  const avg = (s[n - 1] - s[0]) / Math.max(1, n - 1);
  let k = Math.max(1, Math.round(minCurve / (2 * avg)));
  k = Math.min(k, Math.max(1, Math.floor((n - 1) / 2)));
  const sm = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    let sum = 0;
    let wsum = 0;
    for (let j = -k; j <= k; j++) {
      const q = Math.max(0, Math.min(n - 2, i + j));
      const w = k + 1 - Math.abs(j);
      sum += g[q] * w;
      wsum += w;
    }
    sm[i] = sum / wsum;
  }
  const out = new Array(n);
  out[0] = y[0];
  for (let i = 0; i < n - 1; i++) out[i + 1] = out[i] + sm[i] * ds[i];
  const total = Math.max(1, s[n - 1] - s[0]);
  const drift = out[n - 1] - y[n - 1];
  for (let i = 0; i < n; i++) out[i] -= drift * (s[i] - s[0]) / total;
  if (!fixA) out[0] = y[0];
  if (!fixB) out[n - 1] = y[n - 1];
  for (let i = 0; i < n; i++) y[i] = out[i];
}
function smoothGrades(g, ds, minCurve) {
  const n = g.length;
  if (n < 3) return;
  let total = 0;
  for (let i = 0; i < n; i++) total += ds[i];
  const avg = total / n;
  let k = Math.max(1, Math.round(minCurve / (2 * Math.max(1, avg))));
  k = Math.min(k, Math.max(1, Math.floor(n / 2) - 1));
  if (k < 1) return;
  const src = g.slice();
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let wsum = 0;
    for (let j = -k; j <= k; j++) {
      const q = Math.max(0, Math.min(n - 1, i + j));
      const w = k + 1 - Math.abs(j);
      sum += src[q] * w;
      wsum += w;
    }
    g[i] = sum / wsum;
  }
}
function adjustGrades(g, ds, maxGrade, delta) {
  let need = delta;
  const n = g.length;
  const free = new Array(n).fill(true);
  for (let guard = 0; guard < n + 2 && Math.abs(need) > 1e-4; guard++) {
    const dir = need > 0 ? 1 : -1;
    let sumDs = 0;
    let minCap = Infinity;
    for (let i = 0; i < n; i++) {
      if (!free[i]) continue;
      const cap = dir > 0 ? maxGrade - g[i] : g[i] + maxGrade;
      if (cap <= 1e-7) {
        free[i] = false;
        continue;
      }
      sumDs += ds[i];
      if (cap < minCap) minCap = cap;
    }
    if (sumDs <= 1e-9 || !Number.isFinite(minCap)) return false;
    const c = Math.abs(need) / sumDs;
    const add = Math.min(c, minCap);
    for (let i = 0; i < n; i++) if (free[i]) g[i] += dir * add;
    need -= dir * add * sumDs;
    if (add >= minCap - 1e-9) {
      for (let i = 0; i < n; i++) if (free[i] && (dir > 0 ? maxGrade - g[i] : g[i] + maxGrade) <= 1e-7) free[i] = false;
    }
  }
  return Math.abs(need) <= 1e-3;
}
function fitSpan(s, ground, spec, y0, y1) {
  const n = ground.length;
  const out = new Array(n);
  const L = Math.max(1e-6, s[n - 1] - s[0]);
  const line = () => {
    for (let i = 0; i < n; i++) out[i] = y0 + (y1 - y0) * (s[i] - s[0]) / L;
    return out;
  };
  if (n < 2) return line();
  if (Math.abs(y1 - y0) > spec.maxGrade * L * 1.001) {
    if (spec.clampInfeasible === false) return line();
    const hm = spec.hardMax ?? spec.maxGrade;
    if (y0 <= y1) {
      for (let i = 0; i < n; i++) out[i] = y0 + hm * (s[i] - s[0]);
    } else {
      for (let i = 0; i < n; i++) out[i] = y1 + hm * (s[n - 1] - s[i]);
    }
    return out;
  }
  if (n < 3) return line();
  const ds = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  const g = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const v = (ground[i + 1] - ground[i]) / ds[i];
    g[i] = Math.max(-spec.maxGrade, Math.min(spec.maxGrade, v));
  }
  smoothGrades(g, ds, Math.min(spec.minCurve, L * 0.8));
  let end = y0;
  for (let i = 0; i < n - 1; i++) end += g[i] * ds[i];
  adjustGrades(g, ds, spec.maxGrade, y1 - end);
  out[0] = y0;
  for (let i = 0; i < n - 1; i++) out[i + 1] = out[i] + g[i] * ds[i];
  const drift = y1 - out[n - 1];
  if (Math.abs(drift) > 1e-5) {
    const per = drift / L;
    for (let i = 0; i < n; i++) out[i] += per * (s[i] - s[0]);
  }
  out[0] = y0;
  out[n - 1] = y1;
  return out;
}
function fitAlignment(s, ground, spec, pins = []) {
  const n = ground.length;
  if (n < 2) return ground.slice();
  const ps = [];
  const seen = /* @__PURE__ */ new Set();
  for (const p of pins) {
    const i = Math.max(0, Math.min(n - 1, Math.round(p.i)));
    if (seen.has(i)) continue;
    seen.add(i);
    ps.push({ i, y: p.y });
  }
  ps.sort((a, b) => a.i - b.i);
  if (!ps.length || ps[0].i !== 0) ps.unshift({ i: 0, y: ground[0] });
  if (ps[ps.length - 1].i !== n - 1) ps.push({ i: n - 1, y: ground[n - 1] });
  const out = new Array(n);
  for (let p = 0; p < ps.length - 1; p++) {
    const a = ps[p].i;
    const b = ps[p + 1].i;
    if (b <= a) continue;
    const ss = [];
    const gg = [];
    for (let i = a; i <= b; i++) {
      ss.push(s[i] - s[a]);
      gg.push(ground[i]);
    }
    const yy = fitSpan(ss, gg, spec, ps[p].y, ps[p + 1].y);
    for (let i = a; i <= b; i++) out[i] = yy[i - a];
  }
  for (let i = 0; i < n; i++) if (!Number.isFinite(out[i])) out[i] = ground[i];
  return out;
}
function fitBridge(s, ground, spec, opt) {
  const n = ground.length;
  const d = Math.max(1, s[n - 1] - s[0]);
  const deck = opt.deck ?? 1.4;
  const endBase = (i) => opt.water[i] ? Math.max(ground[i], opt.waterY + Math.min(3, opt.clearance) + deck) : ground[i];
  let y0 = endBase(0);
  let y1 = endBase(n - 1);
  let liftA = 0;
  let liftB = 0;
  let short = 0;
  let y = ground.slice();
  for (let attempt = 0; attempt < 3; attempt++) {
    const lin = new Array(n);
    for (let i = 0; i < n; i++) lin[i] = y0 + (y1 - y0) * (s[i] - s[0]) / d;
    let need = 0;
    let needAt = 0;
    let overLand = 0;
    for (let i = 0; i < n; i++) {
      const req = opt.water[i] ? opt.waterY + opt.clearance + deck : ground[i] + 0.25;
      const gap = req - lin[i];
      if (gap > need) {
        need = gap;
        needAt = s[i] - s[0];
      }
      if (!opt.water[i] && gap > overLand) overLand = gap;
    }
    if (need <= 0.03) {
      y = lin;
      break;
    }
    const maxRamp = Math.min(needAt, d - needAt);
    let ramp = Math.min(d * 0.46, Math.max(24, 1.6 * need / (0.85 * spec.maxGrade)));
    ramp = Math.max(12, Math.min(ramp, Math.max(12, maxRamp)));
    const hcap = 0.85 * spec.maxGrade * ramp / 1.5;
    const lift = Math.max(0, need - hcap);
    if (lift > 0.05) {
      const add = Math.min(6, lift);
      if (attempt === 0) {
        liftA = add;
        liftB = add;
      } else {
        liftA = Math.max(liftA, add);
        liftB = Math.max(liftB, add);
      }
      y0 = endBase(0) + liftA;
      y1 = endBase(n - 1) + liftB;
      short = Math.max(0, lift - add);
    }
    for (let i = 0; i < n; i++) {
      const sm = s[i] - s[0];
      const hump = smoothstep(0, ramp, sm) * smoothstep(0, ramp, d - sm);
      y[i] = lin[i] + need * hump;
    }
  }
  const ds = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  for (let it = 0; it < 2; it++) {
    clampSlope(y, ds, spec.maxGrade, true, true);
    curveSmooth(s, y, Math.min(spec.minCurve, d * 0.8), true, true);
  }
  clampSlope(y, ds, spec.maxGrade, true, true);
  for (let i = 0; i < n; i++) if (opt.water[i]) y[i] = Math.max(y[i], opt.waterY + 1.5);
  return { y, liftA, liftB, short };
}
function fitTunnel(s, ground, spec, opt) {
  const n = ground.length;
  const d = Math.max(1, s[n - 1] - s[0]);
  const clearance = opt.clearance;
  const cover = opt.cover ?? 6;
  const y0 = ground[0];
  const y1 = ground[n - 1];
  const kind = opt.kind;
  let y = new Array(n);
  let minCover = Infinity;
  if (kind === "cut") {
    const open = Math.min(160, Math.max(45, d * 0.38));
    const depth = Math.min(7.5, Math.max(4.2, open * 0.045));
    const bottom = Math.min(y0, y1) - depth;
    const ramp = Math.min(open, depth / 0.045);
    for (let i = 0; i < n; i++) {
      const sm = s[i] - s[0];
      let v;
      if (sm < ramp) v = y0 + (bottom - y0) * smoothstep(0, ramp, sm);
      else if (sm > d - ramp) v = y1 + (bottom - y1) * smoothstep(0, ramp, d - sm);
      else v = bottom;
      y[i] = v;
    }
    const cutSpec = { maxGrade: Math.min(spec.maxGrade, 0.045), minCurve: 60, crestR: 400, sagR: 400, clampInfeasible: true };
    y = fitSpan(s, y, cutSpec, y0, y1);
    return { y, kind, portalA: ramp, portalB: Math.max(ramp, d - ramp), coverTop: Math.max(...y) + clearance, minCover: 0 };
  }
  if (kind === "mountain") {
    const lin = new Array(n);
    for (let i = 0; i < n; i++) lin[i] = y0 + (y1 - y0) * (s[i] - s[0]) / d;
    const capAt = (i) => {
      const sm = s[i] - s[0];
      if (sm < d * 0.12 || sm > d * 0.88) return Infinity;
      return ground[i] - cover;
    };
    for (let i = 0; i < n; i++) y[i] = Math.min(lin[i], capAt(i));
    y[0] = y0;
    y[n - 1] = y1;
    const tunSpec = { maxGrade: 0.03, minCurve: 160, crestR: 4e3, sagR: 3e3, clampInfeasible: true };
    for (let round = 0; round < 4; round++) {
      y = fitSpan(s, y, tunSpec, y[0], y[n - 1]);
      y[0] = y0;
      y[n - 1] = y1;
      for (let i = 1; i < n - 1; i++) y[i] = Math.min(y[i], capAt(i));
    }
    for (let i = 1; i < n - 1; i++) minCover = Math.min(minCover, ground[i] - y[i]);
    return { y, kind, portalA: 0, portalB: d, coverTop: Math.max(y0, y1) + clearance + 0.6, minCover: Number.isFinite(minCover) ? minCover : cover };
  }
  const shallowSpec = { maxGrade: Math.min(spec.maxGrade, 0.05), minCurve: 60, crestR: 400, sagR: 400, clampInfeasible: true };
  y = fitSpan(s, ground, shallowSpec, ground[0], ground[ground.length - 1]);
  for (let i = 1; i < n - 1; i++) minCover = Math.min(minCover, ground[i] - y[i]);
  return { y, kind, portalA: Math.min(10, d * 0.2), portalB: Math.max(0, d - Math.min(10, d * 0.2)), coverTop: Math.max(...y) + clearance, minCover: Number.isFinite(minCover) ? minCover : 0 };
}
function hardLimitProfile(s, y, maxGrade) {
  const n = y.length;
  if (n < 2) return y.slice();
  const out = y.slice();
  const L = Math.max(1e-6, s[n - 1] - s[0]);
  if (Math.abs(y1of(out) - out[0]) > maxGrade * L) {
    const y0 = out[0], y1 = out[n - 1];
    if (y0 <= y1) {
      for (let i = 0; i < n; i++) out[i] = y0 + maxGrade * (s[i] - s[0]);
    } else {
      for (let i = 0; i < n; i++) out[i] = y1 + maxGrade * (s[n - 1] - s[i]);
    }
    return out;
  }
  const ds = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) ds[i] = Math.max(0.5, s[i + 1] - s[i]);
  clampSlope(out, ds, maxGrade, true, true);
  return out;
}
function y1of(a) {
  return a[a.length - 1];
}
function smoothstep(a, b, x) {
  if (a === b) return x < a ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function curveRadius(s, y) {
  let minR = Infinity;
  let minLen = Infinity;
  for (let i = 1; i < y.length - 1; i++) {
    const d1 = Math.max(0.5, s[i] - s[i - 1]);
    const d2 = Math.max(0.5, s[i + 1] - s[i]);
    const g1 = (y[i] - y[i - 1]) / d1;
    const g2 = (y[i + 1] - y[i]) / d2;
    const dg = Math.abs(g2 - g1);
    if (dg > 1e-6) {
      const L = (d1 + d2) / 2;
      minR = Math.min(minR, L / dg);
      minLen = Math.min(minLen, L);
    }
  }
  return { minR: Number.isFinite(minR) ? minR : Infinity, minLen: Number.isFinite(minLen) ? minLen : 0 };
}
export {
  curveRadius,
  fitAlignment,
  fitBridge,
  fitTunnel,
  hardLimitProfile,
  medianFilter,
  railSpec,
  roadSpec,
  robustGround,
  smoothstep,
  stationsOf
};
