// start: modify cgz 2026-12-08 打包后写入 exe 图标与版本信息，绕开 winCodeSign 符号链接问题
const fs = require('fs');
const path = require('path');
const { executeAppBuilder } = require('builder-util');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const exe = path.join(context.appOutDir, 'QZTIM.exe');
  const icon = path.join(__dirname, '..', 'build', 'icon.ico');
  if (!fs.existsSync(exe) || !fs.existsSync(icon)) return;

  const pkg = require('../package.json');
  const version = pkg.version;
  const args = [
    exe,
    '--set-version-string', 'FileDescription', '群智讯 QZTIM',
    '--set-version-string', 'ProductName', 'QZTIM',
    '--set-version-string', 'LegalCopyright', pkg.build.copyright,
    '--set-file-version', version,
    '--set-product-version', `${version}.0`,
    '--set-version-string', 'InternalName', 'QZTIM',
    '--set-icon', icon,
  ];
  await executeAppBuilder(['rcedit', '--args', JSON.stringify(args)]);
  console.log('[afterPack] 已写入 exe 图标与版本信息');
};
// end: modify cgz 2026-12-08
