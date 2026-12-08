'use strict';

/**
 * 程序化生成原创应用图标：圆角渐变底 + 白色 Q 字母（圆环 + 斜向尾巴）
 * + 环内三个局域网节点 + 尾端在线状态点。
 * 全部为自绘几何图形，不引用任何第三方素材 / 字体 / emoji / 商标。
 * 产物：build/icon.png (512) 与 build/icon.ico (16~256 多尺寸)。
 * 运行：npm run icons（npm install 后会自动执行）
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { AVATARS } = require('../electron/assets/avatars');

const OUT_DIR = path.join(__dirname, '..', 'build');

// ---- 形状 ----
function inRoundRect(px, py, x, y, w, h, r) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const dx = Math.max(x + r - px, 0, px - (x + w - r));
  const dy = Math.max(y + r - py, 0, py - (y + h - r));
  return dx * dx + dy * dy <= r * r;
}
function inCircle(px, py, cx, cy, r) {
  const dx = px - cx, dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}
function inRing(px, py, cx, cy, rOuter, rInner) {
  const d2 = (px - cx) ** 2 + (py - cy) ** 2;
  return d2 <= rOuter * rOuter && d2 >= rInner * rInner;
}
// 到线段距离 <= r 的胶囊（用于 Q 的斜向尾巴）
function inCapsule(px, py, ax, ay, bx, by, r) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  const dx = px - (ax + t * vx), dy = py - (ay + t * vy);
  return dx * dx + dy * dy <= r * r;
}
function lerp(a, b, t) { return a + (b - a) * t; }

const GREEN = [7, 193, 96];
const WHITE = [255, 255, 255];

function over(dst, color, a) {
  if (a <= 0) return dst;
  const na = a + dst[3] * (1 - a);
  if (na <= 0) return [0, 0, 0, 0];
  return [
    (color[0] * a + dst[0] * dst[3] * (1 - a)) / na,
    (color[1] * a + dst[1] * dst[3] * (1 - a)) / na,
    (color[2] * a + dst[2] * dst[3] * (1 - a)) / na,
    na,
  ];
}

// 归一化坐标 (0..1) 上逐层绘制，返回 [r,g,b,a]
function shade(px, py) {
  let c = [0, 0, 0, 0];
  // 背景圆角方块 + 青绿→蓝渐变
  if (inRoundRect(px, py, 0.035, 0.035, 0.93, 0.93, 0.235)) {
    const t = Math.min(1, Math.max(0, (px + py) / 2));
    c = over(c, [lerp(24, 11, t), lerp(194, 116, t), lerp(156, 217, t)], 1);
  }
  // Q 的圆环（QZTIM 首字母）
  if (inRing(px, py, 0.45, 0.445, 0.255, 0.170)) c = over(c, WHITE, 1);
  // Q 的斜向尾巴，从环内穿出右下
  if (inCapsule(px, py, 0.565, 0.560, 0.735, 0.730, 0.045)) c = over(c, WHITE, 1);
  // 环内三个节点（消息 / 局域网发现）
  for (const cx of [0.365, 0.45, 0.535]) {
    if (inCircle(px, py, cx, 0.445, 0.036)) c = over(c, GREEN, 1);
  }
  // 尾端的在线状态点
  if (inCircle(px, py, 0.735, 0.730, 0.038)) c = over(c, GREEN, 1);
  return c;
}

function renderRGBA(size, supersample) {
  const S = supersample;
  const W = size * S;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const px = (x * S + sx + 0.5) / W;
          const py = (y * S + sy + 0.5) / W;
          const [r, g, b, a] = shade(px, py);
          sr += r * a; sg += g * a; sb += b * a; sa += a;
        }
      }
      const a = sa / (S * S);
      const i = (y * size + x) * 4;
      out[i] = a > 0 ? Math.round(sr / sa) : 0;
      out[i + 1] = a > 0 ? Math.round(sg / sa) : 0;
      out[i + 2] = a > 0 ? Math.round(sb / sa) : 0;
      out[i + 3] = Math.round(a * 255);
    }
  }
  return out;
}

// ---- PNG 编码（无依赖） ----
let crcTable = null;
function makeCrcTable() {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
}
function crc32(buf) {
  if (!crcTable) crcTable = makeCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(size, rgba) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- ICO 容器（内嵌 PNG，Vista+ 与 electron-builder 均支持） ----
function buildICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + 16 * entries.length;
  entries.forEach((e, i) => {
    const o = i * 16;
    const dim = e.size >= 256 ? 0 : e.size;
    dir[o] = dim; dir[o + 1] = dim;
    dir[o + 2] = 0; dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);   // color planes
    dir.writeUInt16LE(32, o + 6);  // bits per pixel
    dir.writeUInt32LE(e.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const entries = sizes.map((size) => ({
    size,
    png: encodePNG(size, renderRGBA(size, size <= 128 ? 4 : 3)),
  }));
  const big = encodePNG(512, renderRGBA(512, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), big);
  fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), buildICO(entries));
  writePreview();
  console.log(`已生成原创图标：build/icon.png (512x512)、build/icon.ico (${sizes.join('/')})`);
  console.log('已生成素材预览：build/avatars-preview.html');
}

// 便于人工确认外观的静态预览页（不参与打包）
function writePreview() {
  const cards = AVATARS.map((a) =>
    `<div class="card"><img src="${a.dataUrl}" alt="${a.name}"><span>${a.name}</span></div>`).join('');
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>群智讯 QZTIM · 原创素材预览</title>
<style>
  body{margin:0;padding:36px;background:#f5f6f8;color:#1a1a1a;font-family:-apple-system,"Noto Sans CJK SC","Microsoft YaHei",sans-serif}
  h1{font-size:22px;margin:0 0 6px}h2{font-size:15px;margin:32px 0 14px;color:#4a4a50}
  p{color:#8b8b8f;font-size:13px;line-height:1.7;margin:0 0 22px}
  .hero{display:flex;align-items:center;gap:18px;background:#fff;border-radius:12px;padding:20px 24px;box-shadow:0 1px 3px rgba(0,0,0,.05)}
  .hero img{width:88px;height:88px}.hero b{font-size:17px}
  .grid{display:grid;grid-template-columns:repeat(4,160px);gap:14px}
  .card{background:#fff;border-radius:12px;padding:16px 10px 12px;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.05)}
  .card img{width:88px;height:88px;border-radius:12px}.card span{display:block;margin-top:10px;font-size:13px;color:#4a4a50}
  .note{margin-top:28px;font-size:12px;color:#9a9a9e}
</style></head><body>
<h1>群智讯 QZTIM · 原创素材预览</h1>
<p>应用图标与内置头像均由本仓库代码程序化绘制（基本几何图形），不含任何第三方素材、字体、emoji 或商标，随项目按 MIT 许可证开源。</p>
<div class="hero"><img src="icon.png" alt="应用图标"><div><b>应用图标</b><br><span style="color:#8b8b8f;font-size:13px">圆角渐变底 + 白色 Q 字母（圆环 + 斜尾巴）<br>环内三节点代表局域网发现，尾端绿点代表在线状态<br>PNG 512×512 / ICO 16~256 / SVG</span></div></div>
<h2>内置卡通头像（8 个）</h2>
<div class="grid">${cards}</div>
<div class="note">未设置头像时，应用会在首次启动随机选一个并写入 config.json；也可在「设置 → 个人资料」里选择或上传自定义图片。</div>
</body></html>`;
  fs.writeFileSync(path.join(OUT_DIR, 'avatars-preview.html'), html, 'utf8');
}

main();
