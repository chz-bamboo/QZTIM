'use strict';

const { EventEmitter } = require('events');
const { CMD, OPT, GROUP_TAG, FILELIST_SEP } = require('./constants');
const { nextPacketNo, fixMisreadUtf8 } = require('./packet');

/** 群消息私有扩展段：放在 SENDMSG 附加数据的最后一个 \0 段 */
function groupSegment(group) {
  return `${GROUP_TAG}:${JSON.stringify(group || {})}`;
}
function parseGroupSegment(seg) {
  if (!seg || !seg.startsWith(`${GROUP_TAG}:`)) return null;
  try {
    const g = JSON.parse(seg.slice(GROUP_TAG.length + 1));
    return g && g.id ? g : null;
  } catch (_) { return null; }
}

/**
 * 解析 IPMSG 文件附件条目
 * 标准格式：<hex id>:<文件名>:<hex size>:<hex mtime>:<hex attr>:
 * 文件名中的 ':' 按标准转义为 '::'；size / mtime / attr 均为十六进制。
 */
function parseFileEntry(seg) {
  if (!seg || seg.indexOf(':') === -1) return null;
  // 先把转义的 '::' 换成占位符，避免被切碎
  const p = String(seg).replace(/::/g, '\u0001').split(':');
  if (p.length < 3) return null;
  const id = p[0].trim();
  const name = p[1].replace(/\u0001/g, ':');
  const size = parseInt(p[2], 16);
  if (!id || !name || !Number.isFinite(size)) return null;
  return {
    id,
    name,
    size,
    mtime: parseInt(p[3] || '0', 16) || 0,
    attr: parseInt(p[4] || '0', 16) || 0,
  };
}

/** 按标准 IPMSG 格式输出附件条目；size/mtime/attr 必须十六进制，否则 iptux 会解析错甚至崩溃 */
function formatFileEntry(entry) {
  const mtime = Math.floor(entry.mtime || Date.now() / 1000).toString(16);
  const attr = (entry.attr || 1).toString(16);
  const size = (Number(entry.size) || 0).toString(16);
  const name = String(entry.name).replace(/:/g, '::');
  return `${entry.id}:${name}:${size}:${mtime}:${attr}:`;
}

/**
 * 把 SENDMSG 的附加数据拆成 正文 / 群信息 / 附件列表。
 * 兼容两种布局：
 *   标准 IPMSG（IPMSG/iptux/飞鸽）：<正文>\0<条目1>\a<条目2>\a
 *   旧版 QZTIM：                  <正文>\0<条目1>\0<条目2>\0[QZTG1:...]
 */
function parseMessageExtra(extra, hasFiles) {
  const segs = String(extra || '').split('\0');
  const text = fixMisreadUtf8(segs[0] || '');
  let group = null;
  const files = [];
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg) continue;
    const g = parseGroupSegment(seg);
    if (g) { group = g; continue; }
    if (!hasFiles) continue;
    for (const item of seg.split(FILELIST_SEP)) {
      const f = parseFileEntry(item);
      if (f) files.push(f);
    }
  }
  return { text, group, files };
}

class Messenger extends EventEmitter {
  constructor(discovery, opts = {}) {
    super();
    this.discovery = discovery;
    this.encoding = opts.encoding || 'gbk';
    this.port = opts.port || 2425;
    this.pending = new Map(); // packetNo -> { text, peerId, at }
    discovery.on('packet', (pkt, rinfo, peer) => this.handlePacket(pkt, rinfo, peer));
  }

  setEncoding(encoding) {
    this.encoding = encoding;
  }

  handlePacket(pkt, rinfo, peer) {
    switch (pkt.cmdNo) {
      case CMD.SENDMSG: {
        const hasFiles = !!(pkt.opt & OPT.FILEATTACHOPT);
        const { text, group, files } = parseMessageExtra(pkt.extra, hasFiles);
        // 群消息由组播 + 单播兜底重复投递，不回 RECVMSG，避免回执风暴
        if (!group) {
          this.discovery.unicast(peer.ip, CMD.RECVMSG, String(pkt.packetNo), rinfo.port);
        }
        this.emit('message', {
          peer,
          packetNo: pkt.packetNo,
          text,
          files,
          group,
          isBroadcast: !!(pkt.opt & (OPT.BROADCASTOPT | OPT.MULTICASTOPT)),
          at: Date.now(),
        });
        break;
      }
      case CMD.RECVMSG: {
        const no = Number(String(pkt.extra).split(':')[0]);
        this.emit('ack', { packetNo: no, peer });
        break;
      }
      case CMD.READMSG: {
        const no = Number(String(pkt.extra).split(':')[0]);
        this.emit('read', { packetNo: no, peer });
        this.discovery.unicast(peer.ip, CMD.ANSREADMSG, String(pkt.packetNo), rinfo.port);
        break;
      }
      case CMD.ANSREADMSG: {
        const no = Number(String(pkt.extra).split(':')[0]);
        this.emit('read', { packetNo: no, peer });
        break;
      }
      default:
        break;
    }
  }

  /**
   * 发送文本消息，返回 packetNo。
   * packetNo 可指定（群聊室用同一个包号做组播/单播去重）；group 非空时附带私有群段。
   */
  sendText(peer, text, { readCheck = false, group = null, packetNo = 0, cmdOpt = 0 } = {}) {
    const no = packetNo || nextPacketNo();
    let cmd = CMD.SENDMSG | cmdOpt;
    if (readCheck) cmd |= OPT.SENDCHECKOPT;
    if (this.encoding === 'utf8') cmd |= OPT.UTF8OPT;
    const extra = group ? `${String(text)}\0${groupSegment(group)}` : String(text);
    this.discovery.unicast(peer.ip, cmd, extra, peer.port || this.port, no);
    this.pending.set(no, { peerId: peer.id, at: Date.now() });
    return no;
  }

  /** 广播消息（所有人） */
  broadcastText(text) {
    let cmd = CMD.SENDMSG | OPT.BROADCASTOPT;
    if (this.encoding === 'utf8') cmd |= OPT.UTF8OPT;
    const packetNo = nextPacketNo();
    this.discovery.broadcastWithNo(cmd, String(text), packetNo);
    return packetNo;
  }

  /**
   * 群聊室组播：发一份 UDP 到组播地址，所有加入该组的 QZTIM 都能收到。
   * 返回是否真的发出了组播包（组播不可用时上层退化为逐成员单播）。
   */
  sendMulticast(text, group, packetNo, mcastAddr) {
    if (!this.discovery.multicast) return false;
    let cmd = CMD.SENDMSG | OPT.MULTICASTOPT;
    if (this.encoding === 'utf8') cmd |= OPT.UTF8OPT;
    const extra = `${String(text)}\0${groupSegment(group)}`;
    return this.discovery.multicast(cmd, extra, packetNo || nextPacketNo(), mcastAddr);
  }

  /**
   * 发送带附件的消息。
   * 关键：给非 QZTIM（IPMSG/iptux/飞鸽）的包必须是纯标准格式
   *   <正文>\0<条目1>\a<条目2>\a
   * 不含任何私有段；group 仅在发给 QZTIM 时附加，且放在 \0 之后、附件列表之外。
   */
  sendMessageWithFiles(peer, text, fileEntries, packetNo, group = null) {
    const fileList = fileEntries.map(formatFileEntry).join(FILELIST_SEP) + FILELIST_SEP;
    const extra = group
      ? `${String(text || '')}\0${fileList}\0${groupSegment(group)}`
      : `${String(text || '')}\0${fileList}`;
    const cmd = CMD.SENDMSG | OPT.FILEATTACHOPT
      | (this.encoding === 'utf8' ? OPT.UTF8OPT : 0)
      | OPT.SENDCHECKOPT;
    this.discovery.unicast(peer.ip, cmd, extra, peer.port || this.port, packetNo);
    this.pending.set(packetNo, { peerId: peer.id, at: Date.now() });
    return packetNo;
  }

  /** 已读回执 */
  sendReadNotify(peer, packetNo) {
    const cmd = CMD.READMSG | OPT.READCHECKOPT;
    this.discovery.unicast(peer.ip, cmd, String(packetNo), peer.port || this.port);
  }
}

module.exports = {
  Messenger,
  parseFileEntry,
  formatFileEntry,
  parseMessageExtra,
  groupSegment,
  parseGroupSegment,
};
