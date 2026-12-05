/** road2 的 Node 侧探针：esbuild 打包 TS 后直接跑，不依赖浏览器。 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const entry = process.argv[2] || 'tools/road2/probe.ts';
const out = path.join(ROOT, '.tmp', 'road2-run.mjs');
fs.mkdirSync(path.dirname(out), { recursive: true });
await build({
  entryPoints: [path.join(ROOT, entry)],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
});
const r = spawnSync(process.execPath, [out], { cwd: ROOT, stdio: 'inherit' });
process.exit(r.status ?? 1);
