// start: modify cgz 2026-12-08 纯 Node 生成 deb，绕开对 Ruby fpm 的依赖
// 用法：先 electron-builder --linux dir --x64 生成 dist/linux-unpacked，再 node scripts/build-deb.js
// deb = ar(debian-binary, control.tar.gz, data.tar.gz)，跨平台可构建。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const unpacked = path.join(dist, 'linux-unpacked');
const pkg = require('../package.json');
const version = pkg.version;
const outFile = path.join(dist, `QZTIM-${version}-amd64.deb`);

// 先让 electron-builder 生成 linux-unpacked（dir target 不依赖 Ruby fpm）
if (!process.argv.includes('--no-pack')) {
  const cli = require.resolve('electron-builder/cli.js');
  const r = spawnSync(process.execPath, [cli, '--linux', 'dir', '--x64'], {
    cwd: root, env: process.env, stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.error('electron-builder --linux dir 失败');
    process.exit(r.status || 1);
  }
}

if (!fs.existsSync(unpacked)) {
  console.error('缺少 dist/linux-unpacked，无法打包 deb');
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const depends = [
  'libgtk-3-0', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libgbm1', 'libdrm2',
  'libatspi2.0-0 | libatspi2.0-0t64', 'libasound2 | libasound2t64',
].join(', ');

function collect(dir, base, list) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = `${base}/${name}`;
    const st = fs.lstatSync(full);
    if (st.isDirectory()) {
      list.push({ type: 'dir', path: rel, mode: 0o755 });
      collect(full, rel, list);
    } else if (st.isSymbolicLink()) {
      list.push({ type: 'symlink', path: rel, link: fs.readlinkSync(full), mode: 0o777 });
    } else if (st.isFile()) {
      const executable = /(^|\/)(qztim|QZTIM|chrome-sandbox|chrome_crashpad_handler|[^/]*\.so(\..*)?|[^/]*\.bin|[^/]*\.sh)$/.test(rel);
      list.push({ type: 'file', path: rel, full, mode: executable ? 0o755 : 0o644, size: st.size });
    }
  }
  return list;
}

// USTAR 头
function tarHeader(name, mode, size, mtime, type, link) {
  const buf = Buffer.alloc(512);
  const put = (str, off, len) => buf.write(String(str), off, len, 'utf8');
  let fileName = name;
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf('/', 155);
    if (cut > 0) { prefix = name.slice(0, cut); fileName = name.slice(cut + 1); }
  }
  put(fileName, 0, 100);
  put(mode.toString(8).padStart(7, '0') + '\0', 100, 8);
  put('0'.padStart(7, '0') + '\0', 108, 8);
  put('0'.padStart(7, '0') + '\0', 116, 8);
  put(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  put(Math.floor(mtime).toString(8).padStart(11, '0') + '\0', 136, 12);
  buf.fill(0x20, 148, 156);
  buf[156] = type.charCodeAt(0);
  if (link) put(link, 157, 100);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put('root', 265, 32);
  put('root', 297, 32);
  if (prefix) put(prefix, 345, 155);
  let sum = 0;
  for (const b of buf) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return buf;
}

function buildTar(entries) {
  const chunks = [];
  for (const e of entries) {
    const isDir = e.type === 'dir';
    const size = isDir ? 0 : (e.size || 0);
    chunks.push(tarHeader(e.path, e.mode, size, now, isDir ? '5' : (e.type === 'symlink' ? '2' : '0'), e.link));
    if (e.type === 'file' && size > 0) {
      const data = fs.readFileSync(e.full);
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 1 });
}

function arEntry(name, data) {
  const header = Buffer.alloc(60, 0x20);
  header.write(`${name}/`, 0, 16, 'utf8');
  header.write(String(now), 16, 12, 'utf8');
  header.write('0', 28, 6, 'utf8');
  header.write('0', 34, 6, 'utf8');
  header.write('100644', 40, 8, 'utf8');
  header.write(String(data.length), 48, 10, 'utf8');
  header.write('`\n', 58, 2, 'utf8');
  const pad = data.length % 2 ? Buffer.from('\n') : Buffer.alloc(0);
  return Buffer.concat([header, data, pad]);
}

// ---- data.tar.gz ----
const dataEntries = [{ type: 'dir', path: './opt', mode: 0o755 }, { type: 'dir', path: './opt/QZTIM', mode: 0o755 }];
collect(unpacked, './opt/QZTIM', dataEntries);
dataEntries.push(
  { type: 'dir', path: './usr', mode: 0o755 },
  { type: 'dir', path: './usr/share', mode: 0o755 },
  { type: 'dir', path: './usr/share/applications', mode: 0o755 },
  { type: 'dir', path: './usr/share/icons', mode: 0o755 },
  { type: 'dir', path: './usr/share/icons/hicolor', mode: 0o755 },
  { type: 'dir', path: './usr/share/icons/hicolor/512x512', mode: 0o755 },
  { type: 'dir', path: './usr/share/icons/hicolor/512x512/apps', mode: 0o755 },
);

const tmpDir = path.join(dist, '.deb-staging');
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

const desktop = [
  '[Desktop Entry]',
  'Type=Application',
  'Name=齐讯 QZTIM',
  'Comment=局域网即时通讯客户端（兼容 IPMSG / 飞秋协议）',
  'Exec=/opt/QZTIM/qztim %U',
  'Icon=qztim',
  'Terminal=false',
  'Categories=Network;InstantMessaging;',
  'StartupWMClass=QZTIM',
  '',
].join('\n');
const desktopFile = path.join(tmpDir, 'qztim.desktop');
const iconFile = path.join(tmpDir, 'qztim.png');
fs.writeFileSync(desktopFile, desktop, 'utf8');
fs.copyFileSync(path.join(root, 'build', 'icon.png'), iconFile);
dataEntries.push({ type: 'file', path: './usr/share/applications/qztim.desktop', full: desktopFile, mode: 0o644, size: Buffer.byteLength(desktop) });
const iconStat = fs.statSync(iconFile);
dataEntries.push({ type: 'file', path: './usr/share/icons/hicolor/512x512/apps/qztim.png', full: iconFile, mode: 0o644, size: iconStat.size });

const dataTar = buildTar(dataEntries);

// ---- control.tar.gz ----
const totalSize = dataEntries.reduce((n, e) => n + (e.size || 0), 0);
const control = [
  'Package: qztim',
  `Version: ${version}`,
  'Section: net',
  'Priority: optional',
  'Architecture: amd64',
  'Maintainer: QZTIM contributors',
  `Homepage: ${pkg.homepage}`,
  `Installed-Size: ${Math.ceil(totalSize / 1024)}`,
  `Depends: ${depends}`,
  'Description: 齐讯 QZTIM - 开源局域网即时通讯客户端',
  ' 兼容 IPMSG / 飞秋协议，支持局域网发现、聊天、文件传输。',
  '',
].join('\n');

const postinst = [
  '#!/bin/sh',
  'set -e',
  'chmod 755 /opt/QZTIM/qztim /opt/QZTIM/chrome_crashpad_handler',
  'chmod 4755 /opt/QZTIM/chrome-sandbox 2>/dev/null || true',
  'ln -sf /opt/QZTIM/qztim /usr/bin/qztim',
  'command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true',
  'command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t /usr/share/icons/hicolor || true',
  'exit 0',
  '',
].join('\n');
const prerm = ['#!/bin/sh', 'rm -f /usr/bin/qztim', 'exit 0', ''].join('\n');

const md5lines = dataEntries
  .filter((e) => e.type === 'file')
  .map((e) => `${crypto.createHash('md5').update(fs.readFileSync(e.full)).digest('hex')}  ${e.path.replace(/^\.\//, '')}`);
const md5sums = md5lines.join('\n') + '\n';

const controlFiles = { control, postinst, prerm, md5sums };
const controlEntries = [];
for (const [name, content] of Object.entries(controlFiles)) {
  const file = path.join(tmpDir, name);
  fs.writeFileSync(file, content, 'utf8');
  controlEntries.push({ type: 'file', path: `./${name}`, full: file, mode: name === 'control' || name === 'md5sums' ? 0o644 : 0o755, size: Buffer.byteLength(content) });
}
const controlTar = buildTar(controlEntries);

// ---- ar ----
const deb = Buffer.concat([
  Buffer.from('!<arch>\n', 'ascii'),
  arEntry('debian-binary', Buffer.from('2.0\n', 'ascii')),
  arEntry('control.tar.gz', controlTar),
  arEntry('data.tar.gz', dataTar),
]);
fs.writeFileSync(outFile, deb);
fs.rmSync(tmpDir, { recursive: true, force: true });

console.log(`已生成 ${path.relative(root, outFile)}（${(deb.length / 1024 / 1024).toFixed(1)} MiB，${dataEntries.length} 个条目）`);
// end: modify cgz 2026-12-08
