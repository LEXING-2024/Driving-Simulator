// 全项目唯一的 dev server 入口：127.0.0.1:5173。
//
// 所有需要页面的脚本（qa-shots / road2-shot / road3-shot / bake-terrain …）都走这里：
//   - 5173 上已经有 vite 在跑 → 直接复用，绝不再起第二个；
//   - 没有 → 起一个 `--strictPort` 的实例，脚本结束时只关自己起的那个。
//
// 探测用 `/@vite/client`：这个路径只有 Vite dev server 会返回 200，
// 端口被别的 HTTP 服务占用时不会被误判成“已有 dev server”。
const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const DEFAULT_PORT = 5173;
const ROOT = path.resolve(__dirname, '..', '..');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function probe(port = DEFAULT_PORT, timeout = 800) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/@vite/client', timeout },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureDevServer({ port = DEFAULT_PORT, root = ROOT, timeout = 90000, label = 'dev' } = {}) {
  if (await probe(port)) {
    console.log(`[${label}] 复用已在运行的 dev server → http://127.0.0.1:${port}/`);
    return { port, url: `http://127.0.0.1:${port}/`, child: null, reused: true };
  }

  console.log(`[${label}] 启动 dev server → http://127.0.0.1:${port}/`);
  const child = spawn(NPM, ['run', 'dev', '--', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });

  const t0 = Date.now();
  for (;;) {
    if (await probe(port, 500)) break;
    if (child.exitCode !== null) {
      throw new Error(`dev server 启动失败（退出码 ${child.exitCode}）：端口 ${port} 可能被别的程序占用`);
    }
    if (Date.now() - t0 > timeout) {
      stopDevServer(child);
      throw new Error(`dev server 启动超时（${port}）`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { port, url: `http://127.0.0.1:${port}/`, child, reused: false };
}

function stopDevServer(child) {
  if (!child) return; // 复用的实例不归本脚本管，不要关
  if (process.platform === 'win32') {
    spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

module.exports = { DEFAULT_PORT, probe, ensureDevServer, stopDevServer };
