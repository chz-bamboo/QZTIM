'use strict';

/**
 * 内置原创卡通头像：全部由基本几何图形（圆 / 椭圆 / 矩形 / 路径）程序化绘制。
 * 不含任何第三方图片、字体、emoji 或受版权保护的卡通形象，可随本项目一同开源。
 * 输出为 data:image/svg+xml;base64,...，体积小到可直接放进 UDP 广播包。
 */

const wrap = (bg, inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="24" fill="${bg}"/>${inner}</svg>`;

const SHAPES = [
  {
    id: 'mint', name: '薄荷团子', bg: '#d9f5ea',
    inner: `<circle cx="64" cy="70" r="40" fill="#f6fffb"/>
      <circle cx="50" cy="64" r="5" fill="#2b3a36"/><circle cx="78" cy="64" r="5" fill="#2b3a36"/>
      <path d="M52 82 Q64 92 76 82" stroke="#2b3a36" stroke-width="4" fill="none" stroke-linecap="round"/>
      <circle cx="42" cy="76" r="5" fill="#ffb3b3" opacity=".8"/><circle cx="86" cy="76" r="5" fill="#ffb3b3" opacity=".8"/>`,
  },
  {
    id: 'cat', name: '橘猫', bg: '#ffe6c7',
    inner: `<path d="M36 46 L40 18 L60 34 Z" fill="#f5a65b"/><path d="M92 46 L88 18 L68 34 Z" fill="#f5a65b"/>
      <circle cx="64" cy="70" r="40" fill="#ffc47c"/>
      <circle cx="50" cy="64" r="5" fill="#4a3324"/><circle cx="78" cy="64" r="5" fill="#4a3324"/>
      <path d="M60 78 L64 82 L68 78 Z" fill="#e07a5f"/>
      <path d="M64 82 Q58 90 52 84 M64 82 Q70 90 76 84" stroke="#4a3324" stroke-width="2.5" fill="none" stroke-linecap="round"/>
      <path d="M30 72 L44 74 M30 80 L44 80 M98 72 L84 74 M98 80 L84 80" stroke="#4a3324" stroke-width="2.5" stroke-linecap="round" opacity=".75"/>`,
  },
  {
    id: 'bear', name: '蓝熊', bg: '#dbe7ff',
    inner: `<circle cx="38" cy="40" r="16" fill="#5b8def"/><circle cx="90" cy="40" r="16" fill="#5b8def"/>
      <circle cx="38" cy="40" r="8" fill="#a9c6ff"/><circle cx="90" cy="40" r="8" fill="#a9c6ff"/>
      <circle cx="64" cy="72" r="40" fill="#7aa5f5"/>
      <circle cx="50" cy="66" r="5" fill="#243b6b"/><circle cx="78" cy="66" r="5" fill="#243b6b"/>
      <ellipse cx="64" cy="82" rx="10" ry="8" fill="#eaf1ff"/><circle cx="64" cy="79" r="4" fill="#243b6b"/>
      <path d="M64 83 Q64 90 58 90 M64 83 Q64 90 70 90" stroke="#243b6b" stroke-width="2.5" fill="none" stroke-linecap="round"/>`,
  },
  {
    id: 'frog', name: '青蛙', bg: '#e2f7d5',
    inner: `<circle cx="64" cy="74" r="40" fill="#7ed957"/>
      <circle cx="46" cy="48" r="16" fill="#ffffff"/><circle cx="82" cy="48" r="16" fill="#ffffff"/>
      <circle cx="46" cy="48" r="7" fill="#26352a"/><circle cx="82" cy="48" r="7" fill="#26352a"/>
      <path d="M46 84 Q64 98 82 84" stroke="#26352a" stroke-width="4" fill="none" stroke-linecap="round"/>
      <circle cx="38" cy="76" r="5" fill="#ff9aa2" opacity=".7"/><circle cx="90" cy="76" r="5" fill="#ff9aa2" opacity=".7"/>`,
  },
  {
    id: 'rabbit', name: '紫兔', bg: '#efe3ff',
    inner: `<ellipse cx="48" cy="34" rx="10" ry="24" fill="#c9a7ff"/><ellipse cx="80" cy="34" rx="10" ry="24" fill="#c9a7ff"/>
      <ellipse cx="48" cy="34" rx="5" ry="16" fill="#f0e4ff"/><ellipse cx="80" cy="34" rx="5" ry="16" fill="#f0e4ff"/>
      <circle cx="64" cy="78" r="36" fill="#e6d7ff"/>
      <circle cx="52" cy="72" r="5" fill="#4a356b"/><circle cx="76" cy="72" r="5" fill="#4a356b"/>
      <circle cx="64" cy="84" r="4" fill="#e07aa5"/>
      <path d="M64 88 Q58 94 52 89 M64 88 Q70 94 76 89" stroke="#4a356b" stroke-width="2.5" fill="none" stroke-linecap="round"/>`,
  },
  {
    id: 'chick', name: '小鸡', bg: '#fff2c9',
    inner: `<path d="M58 28 Q64 14 70 28" stroke="#f2a900" stroke-width="5" fill="none" stroke-linecap="round"/>
      <circle cx="64" cy="72" r="40" fill="#ffdc6b"/>
      <circle cx="50" cy="64" r="5" fill="#5a4310"/><circle cx="78" cy="64" r="5" fill="#5a4310"/>
      <path d="M56 80 L64 90 L72 80 Z" fill="#f5a623"/>
      <circle cx="40" cy="76" r="5" fill="#ff9a8b" opacity=".7"/><circle cx="88" cy="76" r="5" fill="#ff9a8b" opacity=".7"/>`,
  },
  {
    id: 'robot', name: '小机器人', bg: '#fde3ef',
    inner: `<line x1="64" y1="22" x2="64" y2="36" stroke="#8b6f9e" stroke-width="4"/><circle cx="64" cy="19" r="6" fill="#ffd166"/>
      <rect x="28" y="36" width="72" height="64" rx="18" fill="#f4c2d7"/>
      <rect x="42" y="56" width="14" height="14" rx="4" fill="#3d3450"/><rect x="72" y="56" width="14" height="14" rx="4" fill="#3d3450"/>
      <path d="M48 84 H80" stroke="#3d3450" stroke-width="4" stroke-linecap="round"/>`,
  },
  {
    id: 'panda', name: '熊猫', bg: '#e6e9ef',
    inner: `<circle cx="38" cy="40" r="15" fill="#3c4250"/><circle cx="90" cy="40" r="15" fill="#3c4250"/>
      <circle cx="64" cy="72" r="40" fill="#ffffff"/>
      <ellipse cx="50" cy="66" rx="11" ry="13" fill="#3c4250"/><ellipse cx="78" cy="66" rx="11" ry="13" fill="#3c4250"/>
      <circle cx="50" cy="66" r="4" fill="#ffffff"/><circle cx="78" cy="66" r="4" fill="#ffffff"/>
      <ellipse cx="64" cy="84" rx="6" ry="4" fill="#3c4250"/>
      <path d="M64 88 Q58 94 53 89 M64 88 Q70 94 75 89" stroke="#3c4250" stroke-width="2.5" fill="none" stroke-linecap="round"/>`,
  },
];

function toDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

const AVATARS = SHAPES.map((s) => ({
  id: s.id,
  name: s.name,
  dataUrl: toDataUrl(wrap(s.bg, s.inner)),
}));

function randomAvatar() {
  return AVATARS[Math.floor(Math.random() * AVATARS.length)].dataUrl;
}

module.exports = { AVATARS, randomAvatar, toDataUrl };
