'use strict';

// 纯 JS Blowfish 实现（不依赖 Node/OpenSSL 的 legacy provider，Electron 打包后开箱即用）
// 标准算法：16 轮 Feistel，P[18] + S[4][256]，初始常量取 π 的十六进制小数。
// 兼容加密群聊室用 Blowfish-CBC、IV=0、key=发送方 MAC 的 12 位 ASCII，故这里提供 CBC 封装。

const { INIT_HEX } = require('./bf-init');

function initTables() {
  const P = new Uint32Array(18);
  const S = new Uint32Array(4 * 256);
  for (let i = 0; i < 1042; i++) {
    const v = parseInt(INIT_HEX.slice(i * 8, i * 8 + 8), 16) >>> 0;
    if (i < 18) P[i] = v;
    else S[i - 18] = v;
  }
  return { P, S };
}

const F = (S, x) => {
  const a = (x >>> 24) & 0xff;
  const b = (x >>> 16) & 0xff;
  const c = (x >>> 8) & 0xff;
  const d = x & 0xff;
  let r = (S[a] + S[256 + b]) >>> 0;
  r = (r ^ S[512 + c]) >>> 0;
  r = (r + S[768 + d]) >>> 0;
  return r;
};

class Blowfish {
  constructor(key) {
    const { P, S } = initTables();
    this.P = P;
    this.S = S;
    this.setKey(key);
  }

  setKey(key) {
    const kb = Buffer.isBuffer(key) ? key : Buffer.from(String(key || ''), 'binary');
    const P = this.P, S = this.S;
    let k = 0;
    for (let i = 0; i < 18; i++) {
      let d = 0;
      for (let j = 0; j < 4; j++) {
        d = ((d << 8) | (kb[k % kb.length] & 0xff)) >>> 0;
        k++;
      }
      P[i] = (P[i] ^ d) >>> 0;
    }
    let L = 0, R = 0;
    for (let i = 0; i < 18; i += 2) {
      [L, R] = this._encipher(L, R);
      P[i] = L; P[i + 1] = R;
    }
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 256; j += 2) {
        [L, R] = this._encipher(L, R);
        S[i * 256 + j] = L;
        S[i * 256 + j + 1] = R;
      }
    }
  }

  _encipher(L, R) {
    const P = this.P, S = this.S;
    for (let i = 0; i < 16; i++) {
      L = (L ^ P[i]) >>> 0;
      R = (F(S, L) ^ R) >>> 0;
      [L, R] = [R, L];
    }
    [L, R] = [R, L];
    R = (R ^ P[16]) >>> 0;
    L = (L ^ P[17]) >>> 0;
    return [L, R];
  }

  _decipher(L, R) {
    const P = this.P, S = this.S;
    for (let i = 17; i > 1; i--) {
      L = (L ^ P[i]) >>> 0;
      R = (F(S, L) ^ R) >>> 0;
      [L, R] = [R, L];
    }
    [L, R] = [R, L];
    R = (R ^ P[1]) >>> 0;
    L = (L ^ P[0]) >>> 0;
    return [L, R];
  }

  encryptBlock(buf, off = 0) {
    let L = ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
    let R = ((buf[off + 4] << 24) | (buf[off + 5] << 16) | (buf[off + 6] << 8) | buf[off + 7]) >>> 0;
    [L, R] = this._encipher(L, R);
    buf[off] = (L >>> 24) & 0xff; buf[off + 1] = (L >>> 16) & 0xff;
    buf[off + 2] = (L >>> 8) & 0xff; buf[off + 3] = L & 0xff;
    buf[off + 4] = (R >>> 24) & 0xff; buf[off + 5] = (R >>> 16) & 0xff;
    buf[off + 6] = (R >>> 8) & 0xff; buf[off + 7] = R & 0xff;
  }

  decryptBlock(buf, off = 0) {
    let L = ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
    let R = ((buf[off + 4] << 24) | (buf[off + 5] << 16) | (buf[off + 6] << 8) | buf[off + 7]) >>> 0;
    [L, R] = this._decipher(L, R);
    buf[off] = (L >>> 24) & 0xff; buf[off + 1] = (L >>> 16) & 0xff;
    buf[off + 2] = (L >>> 8) & 0xff; buf[off + 3] = L & 0xff;
    buf[off + 4] = (R >>> 24) & 0xff; buf[off + 5] = (R >>> 16) & 0xff;
    buf[off + 6] = (R >>> 8) & 0xff; buf[off + 7] = R & 0xff;
  }
}

// 原版客户端的 Blowfish 使用 CBC 模式、IV 全 0、尾部补 0 到 8 的倍数（PKCS5 在原版客户端实现中等价于补零）
function encryptCBC(plaintext, key) {
  const bf = new Blowfish(key);
  const pad = (8 - (plaintext.length % 8)) % 8;
  const buf = Buffer.alloc(plaintext.length + pad);
  plaintext.copy ? plaintext.copy(buf) : Buffer.from(plaintext).copy(buf);
  let prev = Buffer.alloc(8);
  for (let off = 0; off < buf.length; off += 8) {
    for (let i = 0; i < 8; i++) buf[off + i] ^= prev[i];
    bf.encryptBlock(buf, off);
    prev = buf.slice(off, off + 8);
  }
  return buf;
}

function decryptCBC(ciphertext, key) {
  if (!ciphertext.length || ciphertext.length % 8 !== 0) return Buffer.alloc(0);
  const bf = new Blowfish(key);
  const buf = Buffer.from(ciphertext);
  let prev = Buffer.alloc(8);
  for (let off = 0; off < buf.length; off += 8) {
    const cur = Buffer.from(buf.slice(off, off + 8)); // 必须拷贝：slice 是视图，解密会原地改写
    bf.decryptBlock(buf, off);
    for (let i = 0; i < 8; i++) buf[off + i] ^= prev[i];
    prev = cur;
  }
  let end = buf.length;
  while (end > 0 && buf[end - 1] === 0) end--;
  return buf.slice(0, end);
}

module.exports = { Blowfish, encryptCBC, decryptCBC };
