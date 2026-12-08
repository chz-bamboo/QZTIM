'use strict';

const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const {
  CMD, EXT_TAG, IPMSG_DEFAULT_PORT, DEFAULT_MCAST_ADDR,
  HEARTBEAT_INTERVAL_MS, PEER_TIMEOUT_MS, SWEEP_INTERVAL_MS,
} = require('./constants');
const { buildPacket, parsePacket, splitExtra, nextPacketNo, fixMisreadUtf8 } = require('./packet');
const {
  FEIQ_MCAST_ADDR, FEIQ_MCAST_PORT, decodeGroupMessage,
} = require('./feiqgroup');

// 计算本机所有 IPv4 接口的子网广播地址
// Linux 上 255.255.255.255 未必能送达，必须同时发子网定向广播；Windows 同理
function localBroadcastAddresses() {
  const set = new Set(['255.255.255.255']);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4) continue;
      set.add(ip.map((v, i) => (v | (~mask[i] & 0xff)) & 0xff).join('.'));
    }
  }
  return [...set];
}

function localIPv4Addresses() {
  const list = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) list.push(a.address);
    }
  }
  return list;
}

// 取本机第一个非回环网卡的 MAC（去冒号、大写），兼容加密群消息用它作 blowfish key
function localMacAddress() {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.mac && a.mac !== '00:00:00:00:00:00' && !String(a.mac).startsWith('00:00:00')) {
        return String(a.mac).replace(/[:-]/g, '').toUpperCase();
      }
    }
  }
  return '000000000000';
}

class Discovery extends EventEmitter {
  /**
   * port        协议端口（广播/单播目标，默认 2425）
   * bindPort    主监听端口，也是本端发包源端口（端口被占用时由上层指定备用值）
   * listenPorts 额外旁听端口（兼容模式下同时旁听 2425，接收原版客户端广播）
   * filePort    本端 TCP 文件服务端口，随广播扩展告知其它 Linux 客户端
   * rooms       我已加入的群聊室列表，随广播宣告，供局域网内其它 QZTIM 发现/同步成员
   */
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.port = opts.port || IPMSG_DEFAULT_PORT;
    this.bindPort = opts.bindPort || this.port;
    this.targetPort = opts.targetPort || this.port;
    this.listenPorts = opts.listenPorts || [];
    this.filePort = opts.filePort || this.bindPort;
    this.encoding = opts.encoding || 'gbk';
    this.user = opts.user || os.userInfo().username || 'user';
    this.host = opts.host || os.hostname();
    this.nickname = opts.nickname || this.user;
    this.group = opts.group || '';
    this.avatar = opts.avatar || '';
    this.extEnabled = opts.extEnabled !== false;
    this.extraBroadcastAddrs = opts.broadcastAddrs || [];
    this.rooms = opts.rooms || [];
    this.mcastAddr = opts.mcastAddr || DEFAULT_MCAST_ADDR;
    this.mcastPort = opts.mcastPort || this.targetPort;
    this.mcastEnabled = opts.mcastEnabled !== false;
    // 原版兼容客户端加密群聊室：独立组播组 226.81.9.8:2425
    this.feiqGroupEnabled = opts.feiqGroupEnabled !== false;
    this.feiqMac = String(opts.feiqMac || localMacAddress()).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (this.feiqMac.length !== 12) this.feiqMac = '000000000000';

    this.peers = new Map();
    this.feiqMcastSocket = null;
    this.ownPacketNos = new Set();
    this.ownPacketQueue = [];
    this.sockets = [];
    this.socket = null;          // 主 socket，用于发送
    this.mcastSocket = null;     // 组播接收 socket（不可用时退化为纯单播）
    this.timers = [];
    this.running = false;
  }

  updateProfile({ nickname, group, avatar, encoding, broadcastAddrs, extEnabled, rooms, mcastAddr, mcastPort } = {}) {
    if (nickname !== undefined) this.nickname = nickname;
    if (group !== undefined) this.group = group;
    if (avatar !== undefined) this.avatar = avatar;
    if (encoding !== undefined) this.encoding = encoding;
    if (broadcastAddrs !== undefined) this.extraBroadcastAddrs = broadcastAddrs;
    if (extEnabled !== undefined) this.extEnabled = extEnabled;
    if (rooms !== undefined) this.rooms = rooms;
    if (mcastAddr !== undefined) this.mcastAddr = mcastAddr;
    if (mcastPort !== undefined) this.mcastPort = mcastPort;
  }

  /**
   * 附加数据布局（兼容优先）：
   *   第 1 段 昵称      —— IPMSG/飞鸽/iptux 都读这一段
   *   第 2 段 分组名    —— IPMSG 标准字段，IPMSG/iptux 按此分组显示用户
   *   后续段 私有扩展   —— QZT1 标记 + JSON（头像、文件端口、群聊室列表）
   * 早期版本把 QZT1 直接放在第 2 段，导致对端把 "QZT1" 当成分组名，这里已修正。
   */
  selfExtra() {
    const nickname = String(this.nickname || this.user).replace(/[\0:]/g, ' ');
    const groupName = String(this.group || '').replace(/[\0:]/g, ' ');
    if (!this.extEnabled) return `${nickname}\0${groupName}\0`;
    const ext = { v: 2, n: nickname, fp: this.filePort };
    if (groupName) ext.g = groupName;
    // 头像缩略图放进广播包，避免额外拉取请求；超过 4KB 只传指纹
    if (this.avatar && this.avatar.length <= 4096) ext.a = this.avatar;
    else if (this.avatar) ext.ah = crypto.createHash('md5').update(this.avatar).digest('hex').slice(0, 12);
    // 群聊室公告：谁宣告了某个群，谁就是该群成员，成员列表由此自动同步
    if (this.rooms && this.rooms.length) {
      ext.r = this.rooms.slice(0, 12).map((r) => ({
        i: r.id, n: String(r.name || '').slice(0, 40),
        o: r.owner || '', m: r.mcast || '', x: r.open ? 1 : 0,
      }));
    }
    return `${nickname}\0${groupName}\0${EXT_TAG}\0${JSON.stringify(ext)}\0`;
  }

  markOwn(packetNo) {
    this.ownPacketNos.add(packetNo);
    this.ownPacketQueue.push(packetNo);
    if (this.ownPacketQueue.length > 2000) {
      this.ownPacketNos.delete(this.ownPacketQueue.shift());
    }
  }

  async bindSocket(sock, port, address) {
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      sock.once('error', onError);
      const done = () => {
        sock.removeListener('error', onError);
        try { sock.setBroadcast(true); } catch (_) { /* ignore */ }
        resolve();
      };
      try {
        if (address) sock.bind(port, address, done);
        else sock.bind(port, '0.0.0.0', done);
      } catch (err) { reject(err); }
    });
  }

  async start() {
    if (this.running) return;
    const ports = [...new Set([this.bindPort, ...this.listenPorts])];
    for (const p of ports) {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.__port = p;
      sock.on('error', (err) => this.emit('error', err));
      sock.on('message', (buf, rinfo) => this.onMessage(buf, rinfo));
      try {
        await this.bindSocket(sock, p);
        this.sockets.push(sock);
      } catch (err) {
        try { sock.close(); } catch (_) { /* ignore */ }
        this.emit('socket-skip', { port: p, err });
      }
    }
    if (!this.sockets.length) throw new Error(`UDP 端口 ${ports.join('/')} 均无法绑定`);
    this.socket = this.sockets.find((s) => s.__port === this.bindPort) || this.sockets[0];
    if (this.bindPort === 0) {
      this.bindPort = this.socket.address().port;
      this.filePort = this.bindPort;
    }
    await this.startMulticast();
    await this.startFeiqGroupMulticast();
    this.running = true;
    this.emit('listening', { port: this.bindPort, ports: this.sockets.map((s) => s.__port), addresses: localIPv4Addresses() });

    // 上线广播：宣告自己，同时触发对端 ANSENTRY 应答
    this.broadcast(CMD.BR_ENTRY, this.selfExtra());
    // 部分兼容客户端只在收到 ISGETLIST 后才回列表
    this.broadcast(CMD.BR_ISGETLIST, this.selfExtra());

    this.timers.push(setInterval(() => {
      this.broadcast(CMD.BR_ENTRY, this.selfExtra());
    }, HEARTBEAT_INTERVAL_MS));
    this.timers.push(setInterval(() => this.sweep(), SWEEP_INTERVAL_MS));
  }

  /** 加入群聊组播组；不可用时静默降级为纯单播，不影响上线 */
  async startMulticast() {
    if (!this.mcastEnabled || !this.mcastAddr) return;
    // 先试 0.0.0.0（Linux 可与主 socket 共存）；Windows 上退而绑定组播地址本身
    for (const bindAddr of [undefined, this.mcastAddr]) {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('message', (buf, rinfo) => this.onMessage(buf, rinfo));
      sock.on('error', (err) => this.emit('debug', `multicast socket: ${err.message}`));
      try {
        await this.bindSocket(sock, this.mcastPort, bindAddr);
        try { sock.setMulticastTTL(2); } catch (_) { /* ignore */ }
        sock.addMembership(this.mcastAddr);
        this.mcastSocket = sock;
        this.emit('debug', `群聊组播已加入 ${this.mcastAddr}:${this.mcastPort}`);
        return;
      } catch (err) {
        try { sock.close(); } catch (_) { /* ignore */ }
        this.emit('debug', `群聊组播备选绑定失败：${err.message}`);
      }
    }
    this.emit('debug', '群聊组播不可用，改用单播兜底');
  }

  /**
   * 加入原版兼容客户端群聊室组播 226.81.9.8:2425。
   * 原版客户端自己独占 2425，这里用 reuseAddr 绑定同一端口；Windows 上若仍失败则仅保留发送能力，
   * 接收降级（可在设置里退出原版客户端后重试）。
   */
  async startFeiqGroupMulticast() {
    if (!this.feiqGroupEnabled) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (buf, rinfo) => {
      const msg = decodeGroupMessage(buf);
      if (msg) this.emit('feiq-group-message', msg, rinfo);
    });
    sock.on('error', (err) => this.emit('debug', `兼容加密群组播 socket: ${err.message}`));
    try {
      await this.bindSocket(sock, FEIQ_MCAST_PORT);
      sock.addMembership(FEIQ_MCAST_ADDR);
      this.feiqMcastSocket = sock;
      this.emit('debug', `兼容加密群组播已加入 ${FEIQ_MCAST_ADDR}:${FEIQ_MCAST_PORT} MAC=${this.feiqMac}`);
    } catch (err) {
      // 绑定失败不影响其它功能：仍可用 sockets[0] 发兼容加密群消息
      try { sock.close(); } catch (_) { /* ignore */ }
      this.emit('debug', `兼容加密群组播监听不可用（原版客户端可能占用 2425）：${err.message}`);
    }
  }

  /** 发送原版兼容客户端群消息（组播），buf 为 buildGroupPacket 的结果 */
  sendFeiqGroup(buf) {
    const sock = this.feiqMcastSocket || this.socket;
    if (!sock) return false;
    try {
      sock.send(buf, FEIQ_MCAST_PORT, FEIQ_MCAST_ADDR, (err) => {
        if (err) this.emit('send-error', { addr: FEIQ_MCAST_ADDR, err });
      });
      return true;
    } catch (err) {
      this.emit('send-error', { addr: FEIQ_MCAST_ADDR, err });
      return false;
    }
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.socket) {
      try { this.broadcast(CMD.BR_EXIT, this.selfExtra()); } catch (_) { /* ignore */ }
    }
    if (this.mcastSocket) {
      try { this.mcastSocket.dropMembership(this.mcastAddr); } catch (_) { /* ignore */ }
      try { this.mcastSocket.close(); } catch (_) { /* ignore */ }
      this.mcastSocket = null;
    }
    if (this.feiqMcastSocket) {
      try { this.feiqMcastSocket.dropMembership(FEIQ_MCAST_ADDR); } catch (_) { /* ignore */ }
      try { this.feiqMcastSocket.close(); } catch (_) { /* ignore */ }
      this.feiqMcastSocket = null;
    }
    for (const s of this.sockets) {
      try { s.close(); } catch (_) { /* ignore */ }
    }
    this.sockets = [];
    this.socket = null;
    this.running = false;
  }

  refresh() {
    this.broadcast(CMD.BR_ISGETLIST, this.selfExtra());
    this.broadcast(CMD.BR_ENTRY, this.selfExtra());
  }

  broadcast(cmd, extra) {
    return this.broadcastWithNo(cmd, extra, nextPacketNo());
  }

  broadcastWithNo(cmd, extra, packetNo = nextPacketNo()) {
    const buf = buildPacket({
      packetNo, user: this.user, host: this.host, cmd, extra, encoding: this.encoding,
    });
    this.markOwn(packetNo); // 记录包号，避免处理自己的广播
    const targets = new Set([...localBroadcastAddresses(), ...this.extraBroadcastAddrs]);
    for (const addr of targets) {
      try {
        this.socket.send(buf, this.targetPort, addr, (err) => {
          if (err) this.emit('send-error', { addr, err });
        });
      } catch (err) {
        this.emit('send-error', { addr, err });
      }
    }
    return packetNo;
  }

  /** 群聊室：向组播地址发一份，所有加入该组的 QZTIM 同时收到 */
  multicast(cmd, extra, packetNo = nextPacketNo(), addr) {
    const target = addr || this.mcastAddr;
    const sock = this.mcastSocket || this.socket;
    if (!sock || !target) return false;
    const buf = buildPacket({
      packetNo, user: this.user, host: this.host, cmd, extra, encoding: this.encoding,
    });
    this.markOwn(packetNo);
    try {
      sock.send(buf, this.mcastPort, target, (err) => {
        if (err) this.emit('send-error', { addr: target, err });
      });
      return true;
    } catch (err) {
      this.emit('send-error', { addr: target, err });
      return false;
    }
  }

  unicast(ip, cmd, extra, port = this.targetPort, packetNo = nextPacketNo()) {
    const buf = buildPacket({
      packetNo, user: this.user, host: this.host, cmd, extra, encoding: this.encoding,
    });
    this.markOwn(packetNo);
    return new Promise((resolve) => {
      try {
        this.socket.send(buf, port, ip, (err) => {
          if (err) this.emit('send-error', { addr: ip, err });
          resolve({ ok: !err, packetNo });
        });
      } catch (err) {
        this.emit('send-error', { addr: ip, err });
        resolve({ ok: false, packetNo });
      }
    });
  }

  onMessage(buf, rinfo) {
    const pkt = parsePacket(buf, this.encoding);
    if (!pkt) return;
    if (this.ownPacketNos.has(pkt.packetNo)) return; // 自己发出的包（含组播回环）

    const ext = parsePeerExtra(pkt.extra);
    const peer = {
      id: `${pkt.user}@${pkt.host}`,
      ip: rinfo.address,
      port: rinfo.port,
      user: pkt.user,
      host: pkt.host,
      nickname: ext.nickname || pkt.user || pkt.host,
      avatar: ext.avatar || '',
      avatarHash: ext.avatarHash || '',
      group: ext.group || '',
      isLinux: ext.isLinux,
      filePort: ext.filePort || 0,
      rooms: ext.rooms || [],
      encoding: pkt.encoding,
      lastSeen: Date.now(),
      online: true,
    };

    switch (pkt.cmdNo) {
      case CMD.BR_ENTRY:
        this.addPeer(peer);
        this.unicast(peer.ip, CMD.ANSENTRY, this.selfExtra(), rinfo.port);
        break;
      case CMD.ANSENTRY:
      case CMD.BR_ABSENCE:
        this.addPeer(peer);
        break;
      case CMD.BR_ISGETLIST:
        this.addPeer(peer);
        this.unicast(peer.ip, CMD.ANSENTRY, this.selfExtra(), rinfo.port);
        break;
      case CMD.BR_EXIT:
        this.removePeer(peer.id);
        break;
      case CMD.GETINFO:
        this.unicast(peer.ip, CMD.ANSINFO, this.selfExtra(), rinfo.port);
        break;
      default:
        this.addPeer(peer, true); // 静默更新 lastSeen
        break;
    }

    this.emit('packet', pkt, rinfo, peer);
  }

  addPeer(peer, silent = false) {
    const prev = this.peers.get(peer.id);
    this.peers.set(peer.id, { ...(prev || {}), ...peer, online: true, lastSeen: Date.now() });
    if (!silent || !prev) this.emit('peer', this.peers.get(peer.id));
    else this.emit('peer-update', this.peers.get(peer.id));
  }

  removePeer(id) {
    if (!this.peers.has(id)) return;
    const peer = this.peers.get(id);
    this.peers.delete(id);
    this.emit('peer-offline', { id, peer });
  }

  sweep() {
    const now = Date.now();
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > PEER_TIMEOUT_MS) this.removePeer(id);
    }
  }

  listPeers() { return [...this.peers.values()]; }
  getPeer(id) { return this.peers.get(id); }
}

// 解析广播包附加数据中的昵称、分组名与私有扩展
function parsePeerExtra(extra) {
  const segs = splitExtra(extra);
  const result = {
    nickname: '', avatar: '', avatarHash: '', group: '',
    isLinux: false, filePort: 0, rooms: [],
  };
  const tags = [EXT_TAG, 'LNQ1', 'LQF1'];
  const matchTag = (seg) => tags.find((t) => seg.startsWith(t));
  if (segs.length && segs[0] && !matchTag(segs[0])) {
    result.nickname = segs[0].trim();
  }
  // 第 2 段是 IPMSG 标准分组名（IPMSG / 飞鸽 / iptux 都用它分组显示）
  if (segs.length > 1 && segs[1] && !matchTag(segs[1]) && !segs[1].trim().startsWith('{')
      && segs[1].length <= 64 && segs[1].indexOf('\x07') === -1) {
    result.group = segs[1].trim();
  }
  for (const seg of segs) {
    const tag = matchTag(seg);
    if (!tag) continue;
    tryParse(seg.slice(tag.length).replace(/^:/, ''), result);
  }
  // 兼容旧版标记与 JSON 分处两段的情况
  for (let i = 0; i < segs.length - 1; i++) {
    if (tags.includes(segs[i])) tryParse(segs[i + 1], result);
  }
  if (!result.nickname && segs.length) result.nickname = segs[0];
  result.nickname = fixMisreadUtf8(result.nickname);
  result.group = fixMisreadUtf8(result.group);
  return result;
}

function tryParse(s, result) {
  if (!s || !s.trim().startsWith('{')) return;
  try {
    const o = JSON.parse(s);
    if (o.n) result.nickname = o.n;
    if (o.a) result.avatar = o.a;
    if (o.ah) result.avatarHash = o.ah;
    if (o.g) result.group = o.g;
    if (o.fp) result.filePort = Number(o.fp) || 0;
    if (Array.isArray(o.r)) {
      result.rooms = o.r.filter((r) => r && r.i).map((r) => ({
        id: String(r.i), name: String(r.n || ''), owner: String(r.o || ''),
        mcast: String(r.m || ''), open: !!r.x,
      }));
    }
    result.isLinux = true;
  } catch (_) { /* 非本客户端扩展，忽略 */ }
}

module.exports = { Discovery, localBroadcastAddresses, localIPv4Addresses, parsePeerExtra };
