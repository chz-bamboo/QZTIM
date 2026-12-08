'use strict';

// 原版客户端（FeiQ）原版群聊室协议
// 参考：兼容加密群消息逆向（blog/pigercc、lyuehh）、兼容加密群聊协议文档
//
// 关键点：
//   1. 兼容加密群走 UDP 组播 226.81.9.8:2425，与 IPMSG 单播体系独立
//   2. 群消息是 blowfish-CBC 加密的，key = 发送方 MAC 的 12 位 ASCII 字符串，IV=0
//   3. 明文：QUNMSGMARK#<群号hex>_<序号>#<正文>{格式信息}
//   4. 群号在协议里是 8 位十六进制（如 332464220 -> 13D1005C），原版客户端 UI 显示十进制
//
// 兼容加密群包文本格式（逆向样本）：
//   1_lbt6_<头像>#128#<MAC12>#0#0#<密文长度>#4001#9:<包号>:<用户名>:<主机>:4194339:<密文>

const { encryptCBC, decryptCBC } = require('./blowfish');

const FEIQ_MCAST_ADDR = '226.81.9.8';
const FEIQ_MCAST_PORT = 2425;
const FEIQ_GROUP_CMD = 4194339;      // 兼容加密群消息命令字
const QUNMSGMARK = 'QUNMSGMARK';
const FEIQ_LBT_VERSION = '1_lbt6_0';

/** 群号：原版客户端 UI 十进制 -> 协议十六进制（8 位大写） */
function groupIdToHex(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return '';
  // 已是十六进制字符串（含 a-f 或长度 8）
  if (/^[0-9a-fA-F]{8}$/.test(s)) return s.toUpperCase();
  if (/^\d+$/.test(s)) {
    try {
      const h = BigInt(s).toString(16).toUpperCase();
      return h.padStart(8, '0');
    } catch (_) { /* fall through */ }
  }
  return s.toUpperCase();
}

/** 群号：协议字段 -> 原版客户端 UI 十进制字符串（兼容 hex 与十进制两种字段形式） */
function groupIdToDec(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return s;
  // 含 a-f 字母，或正好 8 位（IPMSG 扩展协议习惯 8 位 hex）-> 按十六进制解析
  const hexLike = (/[a-fA-F]/.test(s) && /^[0-9a-fA-F]+$/.test(s)) || /^\d{8}$/.test(s);
  if (hexLike) {
    try { return String(parseInt(s, 16) >>> 0); } catch (_) { /* fall through */ }
  }
  // 其余（如 9 位十进制 332464220）视作十进制原样返回
  return s;
}

/** 构造群消息明文：QUNMSGMARK#<群号hex>_<序号>#<正文>{*} */
function buildGroupPlaintext(groupIdHex, text, seq = 1, format = '*') {
  const body = String(text == null ? '' : text);
  return `${QUNMSGMARK}#${groupIdHex}_${seq}#${body}{${format}}`;
}

/** 解析群消息明文，返回 { groupIdHex, seq, text, format } */
function parseGroupPlaintext(plainBuf) {
  let s;
  if (Buffer.isBuffer(plainBuf)) s = plainBuf.toString('utf8');
  else s = String(plainBuf || '');
  // 原版客户端明文可能是 GBK 中文，UTF-8 解码乱码时退回 latin1 交由上层转码
  const idx = s.indexOf(QUNMSGMARK);
  if (idx < 0) return null;
  const body = s.slice(idx + QUNMSGMARK.length + 1); // 跳过 '#'
  const hash = body.indexOf('#');
  if (hash < 0) return null;
  const head = body.slice(0, hash);                 // <群号hex>_<序号>
  const rest = body.slice(hash + 1);                // <正文>{格式}
  const us = head.indexOf('_');
  const groupIdHex = us < 0 ? head : head.slice(0, us);
  const seq = us < 0 ? 1 : (parseInt(head.slice(us + 1), 10) || 1);
  const rb = rest.lastIndexOf('{');
  const text = rb >= 0 && rest.endsWith('}') ? rest.slice(0, rb) : rest;
  const format = rb >= 0 && rest.endsWith('}') ? rest.slice(rb + 1, -1) : '*';
  if (!groupIdHex) return null;
  return { groupIdHex, seq, text, format };
}

/** 构造完整兼容加密群包（Buffer），extra 为明文 Buffer */
function buildGroupPacket({ packetNo, user, host, mac, avatar = 0, plaintext }) {
  const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext || ''), 'utf8');
  const cipher = encryptCBC(plainBuf, Buffer.from(mac, 'ascii'));
  const head = `${FEIQ_LBT_VERSION}_${avatar}#128#${mac}#0#0#${cipher.length}#4001#9:${packetNo}:${user}:${host}:${FEIQ_GROUP_CMD}:`;
  const headBuf = Buffer.from(head, 'latin1');
  return Buffer.concat([headBuf, cipher]);
}

/** 解析兼容加密群包，返回 { packetNo, user, host, mac, cmd, plaintext, rinfo } 或 null */
function parseGroupPacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 40) return null;
  const txt = buf.toString('latin1');
  if (!txt.startsWith('1_lbt')) return null;
  const cmdMatch = /:(\d{7}):/ .exec(txt); // 4194339 等 7 位命令字
  if (!cmdMatch || Number(cmdMatch[1]) !== FEIQ_GROUP_CMD) return null;
  const macMatch = /#([0-9A-Fa-f]{12})#/.exec(txt);
  if (!macMatch) return null;
  const mac = macMatch[1];
  const segs = txt.split(':');
  if (segs.length < 6) return null;
  const packetNo = segs[1];
  const user = segs[2];
  const host = segs[3];
  // 密文在命令字之后的最后一个 ':' 之后
  const cmdIdx = txt.lastIndexOf(`:${cmdMatch[1]}:`);
  const cipher = buf.slice(cmdIdx + cmdMatch[1].length + 2);
  if (!cipher.length || cipher.length % 8 !== 0) return null;
  const plaintext = decryptCBC(cipher, Buffer.from(mac, 'ascii'));
  return { packetNo, user, host, mac, cmd: FEIQ_GROUP_CMD, plaintext };
}

/** 从兼容加密群包解密出群消息语义 */
function decodeGroupMessage(buf) {
  const pkt = parseGroupPacket(buf);
  if (!pkt) return null;
  const msg = parseGroupPlaintext(pkt.plaintext);
  if (!msg) return null;
  return { ...pkt, ...msg, groupIdDec: groupIdToDec(msg.groupIdHex) };
}

module.exports = {
  FEIQ_MCAST_ADDR, FEIQ_MCAST_PORT, FEIQ_GROUP_CMD, QUNMSGMARK, FEIQ_LBT_VERSION,
  groupIdToHex, groupIdToDec, buildGroupPlaintext, parseGroupPlaintext,
  buildGroupPacket, parseGroupPacket, decodeGroupMessage,
  encryptCBC, decryptCBC,
};
