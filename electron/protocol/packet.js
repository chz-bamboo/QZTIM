'use strict';

const iconv = require('iconv-lite');
const { IPMSG_VERSION, OPT } = require('./constants');

// 中文 Windows 版原版客户端默认使用 GBK；UTF8OPT 标志出现时按 UTF-8 解析
const DEFAULT_ENCODING = 'gbk';

function encodeText(str, encoding = DEFAULT_ENCODING) {
  const s = str == null ? '' : String(str);
  if (encoding === 'utf8') return Buffer.from(s, 'utf8');
  return iconv.encode(s, 'gbk');
}

// 部分原版客户端版本正文用 UTF-8 却不带 UTF8OPT，按 GBK 解会出现这批典型乱码字
const UTF8_MISREAD = /[鏈嶅姟鍣ㄥ锛鏄鐨勬垜浣犲ソ澶╂皵鏃堕棿鏂囦欢鏀跺埌璇峰嬁鎵撳紑]/;

function decodeText(buf, encoding = DEFAULT_ENCODING) {
  if (!buf || !buf.length) return '';
  if (encoding === 'utf8') return buf.toString('utf8');
  const gbk = iconv.decode(buf, 'gbk');
  if (!UTF8_MISREAD.test(gbk)) return gbk;
  // 出现典型乱码特征时，再试一次严格 UTF-8；合法且含中文才采用，避免误伤正常 GBK 文本
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\ufffd') && /[\u3400-\u9fff]/.test(utf8)) return utf8;
  return gbk;
}

// 按冒号切出前 5 个字段，其余原样作为附加数据（附加数据中允许出现冒号）
// GBK 低字节 >= 0x40、UTF-8 多字节 >= 0x80，均不会与 0x3a(':') 冲突
function splitFields(buf) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < buf.length && parts.length < 5; i++) {
    if (buf[i] === 0x3a) {
      parts.push(buf.subarray(start, i));
      start = i + 1;
    }
  }
  parts.push(buf.subarray(start));
  return parts;
}

/**
 * 还原「UTF-8 字节被误当 GBK 解码后又被按 GBK 再次编码」的文本。
 * 个别兼容客户端会出现这种双重编码，表现为昵称/正文里出现 鏈嶅姟鍣 之类的乱码字。
 */
function fixMisreadUtf8(text) {
  if (!text || !UTF8_MISREAD.test(text)) return text;
  try {
    const bytes = iconv.encode(text, 'gbk');
    // 双重编码是有损的（奇数长度 UTF-8 末字节会被替换成 '?'），
    // 去掉替换符与尾部残缺字符，尽量还原出可读部分
    const fixed = bytes.toString('utf8').replace(/\ufffd/g, '').replace(/\?+$/, '');
    if (/[\u3400-\u9fff]/.test(fixed)) return fixed;
  } catch (_) { /* ignore */ }
  return text;
}

function parseNumber(buf) {
  const s = buf.toString('ascii').trim();
  if (!s) return 0;
  const n = /[a-f]/i.test(s) && /^[0-9a-f]+$/i.test(s)
    ? parseInt(s, 16)
    : parseInt(s, 10);
  return Number.isFinite(n) ? n >>> 0 : 0;
}

let counter = Math.floor(Math.random() * 0xffff);
function nextPacketNo() {
  counter = (counter + 1) & 0xffff;
  return (((Math.floor(Date.now() / 1000) & 0xffff) << 16) | counter) >>> 0;
}

/**
 * 解析 UDP / TCP 上的 IPMSG 包
 * @param {Buffer} buf
 * @param {string} encoding 默认编码（gbk / utf8）
 */
function parsePacket(buf, encoding = DEFAULT_ENCODING) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  const f = splitFields(buf);
  if (f.length < 6) return null;

  const version = parseNumber(f[0]);
  const packetNo = parseNumber(f[1]);
  const cmd = parseNumber(f[4]);
  // 原版客户端带 UTF8OPT 时正文按 UTF-8 解码
  const bodyEncoding = (cmd & OPT.UTF8OPT) ? 'utf8' : encoding;

  return {
    version,
    packetNo,
    user: decodeText(f[2], bodyEncoding),
    host: decodeText(f[3], bodyEncoding),
    cmd,
    cmdNo: cmd & 0xff,
    opt: cmd & ~0xff,
    extra: decodeText(f[5], bodyEncoding),
    extraBuffer: Buffer.from(f[5]),
    encoding: bodyEncoding,
  };
}

/**
 * 构造 IPMSG 包
 * extra 可以是字符串（按 encoding 编码）或 Buffer（原样使用）
 */
function buildPacket({ packetNo = nextPacketNo(), user, host, cmd, extra = '', encoding = DEFAULT_ENCODING }) {
  const colon = Buffer.from(':');
  const pieces = [
    Buffer.from(String(IPMSG_VERSION), 'ascii'), colon,
    Buffer.from(String(packetNo >>> 0), 'ascii'), colon,
    encodeText(user, encoding), colon,
    encodeText(host, encoding), colon,
    Buffer.from(String(cmd >>> 0), 'ascii'), colon,
    Buffer.isBuffer(extra) ? extra : encodeText(extra, encoding),
  ];
  return Buffer.concat(pieces);
}

// 附加数据按 \0 分段（丢弃尾部空段）
function splitExtra(extra) {
  return String(extra || '').split('\0').filter((s, i, arr) => s !== '' || i < arr.length - 1);
}

module.exports = {
  DEFAULT_ENCODING,
  encodeText,
  decodeText,
  fixMisreadUtf8,
  parsePacket,
  buildPacket,
  splitFields,
  splitExtra,
  nextPacketNo,
};
