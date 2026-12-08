// start: modify cgz 2026-12-08 7za 代理：解压时排除 macOS 符号链接目录
// winCodeSign 工具包含 darwin/ 下的符号链接，普通权限 Windows 无法创建，
// 7za 会以 exit 2 失败。此代理在 x/e 解压时追加 -xr!darwin 跳过该目录。
// 仅在「被当作 7za.exe 启动的 node 进程」中生效，避免影响主构建进程。
const { spawnSync } = require('child_process');
const path = require('path');

if (/7za\.exe$/i.test(process.execPath)) {
  const real = path.join(__dirname, '..', 'node_modules/7zip-bin/win/x64/7za-real.exe');
  const sub = path.basename(process.argv[1] || '').replace(/\.exe$/i, '') || 'x';
  const args = [sub, ...process.argv.slice(2)];
  if (sub === 'x' || sub === 'e') args.push('-xr!darwin');
  const result = spawnSync(real, args, { stdio: 'inherit' });
  process.exit(result.status == null ? 1 : result.status);
}
// end: modify cgz 2026-12-08
