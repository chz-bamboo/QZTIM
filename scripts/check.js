'use strict';

// 全量 JS 语法检查（不执行代码，不依赖 Electron 二进制）
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.name.endsWith('.js')) files.push(p);
  }
}
for (const d of ['electron', path.join('renderer', 'js'), 'scripts']) {
  const full = path.join(root, d);
  if (fs.existsSync(full)) walk(full);
}

let bad = 0;
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    console.log(`  OK   ${path.relative(root, f)}`);
  } catch (err) {
    bad++;
    console.log(`  FAIL ${path.relative(root, f)}\n${err.stderr ? err.stderr.toString() : err.message}`);
  }
}
console.log(`\n语法检查：${files.length - bad}/${files.length} 个文件通过`);
process.exit(bad ? 1 : 0);
