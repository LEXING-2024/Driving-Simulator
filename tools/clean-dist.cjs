/**
 * 构建前清空 dist 的运行期产物。
 *
 * 本机的 dist 是指向 C:\rd-dist 的 junction；Vite 自带的 emptyDir 在 Windows
 * junction 上偶尔会抛 ENOTEMPTY。这里用带重试的递归删除，并保留 dist 目录本身
 * （以及 junction 指向关系），只清 assets / data / 顶层 html。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const distLink = path.join(root, 'dist');
// dist 可能是指向 C:\rd-dist 的 junction。Windows 下通过 junction 删除子目录会
// 返回成功但实际不生效，必须解析到真实路径再清。
const dist = fs.existsSync(distLink) ? fs.realpathSync(distLink) : distLink;

function rm(target) {
  if (!fs.existsSync(target)) return;
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    return;
  } catch {
    // 退化为逐项删除：某些 Windows 句柄会让 rmdir 报 ENOTEMPTY
  }
  let stat;
  try { stat = fs.lstatSync(target); } catch { return; }
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(target)) rm(path.join(target, name));
    try { fs.rmdirSync(target); } catch { /* 仍被占用则留给下一次构建 */ }
  } else {
    try { fs.unlinkSync(target); } catch { /* 同上 */ }
  }
}

if (!fs.existsSync(dist)) process.exit(0);
for (const name of ['assets', 'data']) rm(path.join(dist, name));
for (const name of fs.readdirSync(dist)) {
  if (name.endsWith('.html')) rm(path.join(dist, name));
}
console.log('[clean-dist] cleared assets / data / html');
