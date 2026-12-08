'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { CMD, FILE_ATTR, IPMSG_DEFAULT_PORT } = require('./constants');
const { buildPacket, parsePacket, nextPacketNo } = require('./packet');

function uniquePath(dir, name) {
  const safe = String(name).replace(/[\\/\0:*?"<>|]/g, '_') || 'file.bin';
  let dest = path.join(dir, safe);
  if (!fs.existsSync(dest)) return dest;
  const ext = path.extname(safe);
  const base = path.basename(safe, ext);
  for (let i = 1; i < 999; i++) {
    const candidate = path.join(dir, `${base}(${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

class FileTransfer extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.port = opts.port || IPMSG_DEFAULT_PORT;
    this.user = opts.user || 'user';
    this.host = opts.host || 'localhost';
    this.encoding = opts.encoding || 'gbk';
    this.downloadDir = opts.downloadDir || path.join(require('os').homedir(), 'Downloads', 'QZTIM');
    this.offers = new Map();     // `${packetNo}:${fileId}` -> info
    this.shortIndex = new Map(); // 全局唯一 fileId -> info
    this.seq = 0;
    this.server = null;
  }

  configure({ downloadDir, encoding, port } = {}) {
    if (downloadDir) this.downloadDir = downloadDir;
    if (encoding) this.encoding = encoding;
    if (port) this.port = port;
  }

  async start() {
    if (this.server) return;
    const server = net.createServer((socket) => this.onConnection(socket));
    this.server = server;
    // 常驻监听器必须存在：否则运行期 error 事件会让 EventEmitter 抛出未捕获异常
    server.on('error', (err) => {
      if (this.listenerCount('error') > 0) this.emit('error', err);
    });
    try {
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          server.removeListener('error', onError);
          server.removeListener('listening', onListening);
        };
        const onError = (err) => { cleanup(); reject(err); };
        const onListening = () => { cleanup(); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(this.port, '0.0.0.0');
      });
    } catch (err) {
      this.server = null;
      try { server.close(); } catch (_) { /* ignore */ }
      throw err; // 交给上层降级或提示，绝不挂起 Promise
    }
    if (this.port === 0) this.port = server.address().port; // 系统随机分配时回读实际端口
    this.emit('listening', { port: this.port });
  }

  stop() {
    if (this.server) {
      try { this.server.close(); } catch (_) { /* ignore */ }
      this.server = null;
    }
  }

  onConnection(socket) {
    socket.setTimeout(20 * 1000);
    let header = Buffer.alloc(0);
    let timer = null;
    let handled = false;

    socket.on('data', (chunk) => {
      if (handled) return;
      header = Buffer.concat([header, chunk]);
      if (header.length > 64 * 1024) { socket.destroy(); return; }
      // TCP 上的 GETFILEDATA 包没有结束符：以 40ms 静默作为分包边界，
      // 既兼容分片，也兼容原版客户端/飞鸽一次性写入
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (handled) return;
        handled = true;
        const pkt = parsePacket(header, this.encoding);
        if (pkt && pkt.cmdNo === CMD.GETFILEDATA) this.serveFile(socket, pkt);
        else socket.destroy();
      }, 40);
    });
    socket.on('error', () => { /* 客户端中断，忽略 */ });
    socket.on('timeout', () => socket.destroy());
  }

  parseRequest(extra) {
    // GETFILEDATA 附加数据：<offer 包号>:<fileId>:<十六进制 offset>\0
    // 结尾的 \0 是 IPMSG 文本包惯例，必须先剔除再解析，否则 offset 会带上控制字符
    const segs = String(extra || '').replace(/\0/g, '')
      .split(':').map((s) => s.trim()).filter(Boolean);
    let packetNo = '';
    let fileId = '';
    let offset = 0;
    if (segs.length >= 3) {
      packetNo = segs[0]; fileId = segs[1]; offset = parseInt(segs[2], 16) || 0;
    } else if (segs.length === 2) {
      if (/^\d{6,}$/.test(segs[0])) { packetNo = segs[0]; fileId = segs[1]; }
      else { fileId = segs[0]; offset = parseInt(segs[1], 16) || 0; }
    } else if (segs.length === 1) {
      fileId = segs[0];
    }
    const info = (packetNo && this.offers.get(`${packetNo}:${fileId}`))
      || this.shortIndex.get(fileId)
      || [...this.offers.values()].find((f) => f.id === fileId);
    return { info, offset: Math.max(0, offset) };
  }

  serveFile(socket, pkt) {
    const { info, offset } = this.parseRequest(pkt.extra);
    if (!info || !fs.existsSync(info.path) || offset >= info.size) {
      socket.destroy();
      return;
    }
    const stream = fs.createReadStream(info.path, { start: offset });
    stream.on('error', () => socket.destroy());
    stream.on('end', () => socket.end());
    stream.pipe(socket);
    let sent = offset;
    stream.on('data', (c) => {
      sent += c.length;
      this.emit('upload-progress', {
        id: info.id, fileId: info.id, packetNo: info.packetNo,
        name: info.name, received: sent, sent, total: info.size,
      });
    });
  }

  /** 登记待发送文件，返回可在 SENDMSG 附件段中使用的条目 */
  registerFiles(filePaths) {
    const packetNo = nextPacketNo();
    const entries = [];
    for (const p of filePaths) {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      this.seq = (this.seq + 1) & 0xffff;
      // iptux 用 sscanf("%u") 按十进制解析 fileid，并在 GETFILEDATA 里回传该十进制值。
      // 因此 id 必须是十进制数字串，否则对方请求时与本地注册键对不上（传输出错/闪退）。
      const id = String(this.seq);
      const info = {
        id,
        packetNo,
        path: p,
        name: path.basename(p),
        size: st.size,
        mtime: Math.floor(st.mtimeMs / 1000),
        attr: FILE_ATTR.REGULAR,
      };
      this.offers.set(`${packetNo}:${id}`, info);
      this.shortIndex.set(id, info);
      entries.push(info);
    }
    return { packetNo, entries };
  }

  /** 主动拉取对端提供的文件 */
  requestFile({ ip, port, packetNo, fileId, name, size, destDir }) {
    return new Promise((resolve, reject) => {
      const dir = destDir || this.downloadDir;
      fs.mkdirSync(dir, { recursive: true });
      const dest = uniquePath(dir, name);
      const ws = fs.createWriteStream(dest);
      const socket = net.connect(port || this.port, ip);
      let received = 0;
      let done = false;
      const total = size || 0;

      const finish = () => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch (_) { /* ignore */ }
        ws.end(() => resolve({ path: dest, size: received }));
      };
      const fail = (err) => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch (_) { /* ignore */ }
        try { ws.destroy(); } catch (_) { /* ignore */ }
        reject(err);
      };

      socket.setTimeout(60 * 1000);
      socket.on('connect', () => {
        const buf = buildPacket({
          packetNo: nextPacketNo(),
          user: this.user,
          host: this.host,
          cmd: CMD.GETFILEDATA,
          // offset 官方为十六进制；结尾 \0 是 IPMSG 文本包惯例，IPMSG/iptux 均按此发送
          extra: `${packetNo}:${fileId}:0\0`,
          encoding: this.encoding,
        });
        socket.write(buf);
      });
      socket.on('data', (chunk) => {
        received += chunk.length;
        ws.write(chunk);
        this.emit('progress', { fileId, packetNo, name, received, total });
        if (total && received >= total) finish();
      });
      socket.on('end', finish);
      socket.on('error', fail);
      socket.on('timeout', () => fail(new Error('文件传输超时')));
      ws.on('error', fail);
    });
  }
}

module.exports = { FileTransfer, uniquePath };
