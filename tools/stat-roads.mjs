import fs from 'node:fs';
const files = process.argv.slice(2);
const byType = new Map();
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const nodes = new Map();
  for (const e of j.elements) if (e.type === 'node') nodes.set(e.id, [e.lon, e.lat]);
  for (const e of j.elements) {
    if (e.type !== 'way') continue;
    const t = e.tags || {};
    const hw = t.highway || 'other';
    const ids = e.nodes || [];
    let len = 0;
    for (let i = 1; i < ids.length; i++) {
      const a = nodes.get(ids[i - 1]);
      const b = nodes.get(ids[i]);
      if (!a || !b) continue;
      len += Math.hypot((b[0] - a[0]) * 102400, (b[1] - a[1]) * 110540);
    }
    const s = byType.get(hw) || { n: 0, km: 0 };
    s.n++;
    s.km += len / 1000;
    byType.set(hw, s);
  }
}
const rows = [...byType.entries()].sort((a, b) => b[1].km - a[1].km);
let total = 0;
for (const [k, v] of rows) {
  total += v.km;
  console.log(k.padEnd(16), String(v.n).padStart(6), v.km.toFixed(0).padStart(7), 'km');
}
console.log('TOTAL'.padEnd(16), rows.reduce((s, r) => s + r[1].n, 0), total.toFixed(0), 'km');
