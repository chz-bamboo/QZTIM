// start: modify cgz 2026-12-08 Windows 一键打包：绕开 winCodeSign 符号链接问题
// electron-builder 在普通权限 Windows 上解压 winCodeSign 工具会因其内部的
// macOS 符号链接失败。构建期间临时用 7za-proxy.js 代理 7za（解压时跳过 darwin/），
// 构建结束恢复原始 7za，不污染 node_modules。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const binDir = path.join(root, 'node_modules', '7zip-bin', 'win', 'x64');
const seven = path.join(binDir, '7za.exe');
const real = path.join(binDir, '7za-real.exe');
const proxy = path.join(__dirname, '7za-proxy.js').replace(/\\/g, '/');
const cli = require.resolve('electron-builder/cli.js');

let installed = false;
if (process.platform === 'win32' && fs.existsSync(seven) && fs.existsSync(proxy)) {
  try {
    if (!fs.existsSync(real)) fs.copyFileSync(seven, real);
    // 真 7za 约 1.2 MB；若已是 node.exe 代理（>50 MB）则不重复复制
    if (fs.statSync(seven).size < 50 * 1024 * 1024) fs.copyFileSync(process.execPath, seven);
    installed = true;
  } catch (err) {
    console.warn('[build-win] 7za 代理安装失败，回退原生行为：', err.message);
  }
}

const env = { ...process.env };
if (installed) {
  env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --require ${proxy}`.trim();
  if (!env.CSC_IDENTITY_AUTO_DISCOVERY) env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
}

const result = spawnSync(process.execPath, [cli, '--win', '--x64'], {
  cwd: root, env, stdio: 'inherit',
});

// 恢复原始 7za
if (installed && fs.existsSync(real)) {
  try { fs.copyFileSync(real, seven); } catch (_) { /* ignore */ }
}
process.exit(result.status == null ? 1 : result.status);
// end: modify cgz 2026-12-08
