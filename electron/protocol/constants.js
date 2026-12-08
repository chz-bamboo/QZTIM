'use strict';

// IP Messenger / 原版客户端 协议常量
// 参考：IPMSG 官方 ipmsg.h（prot-eng.txt）、iptux 源码、原版客户端 UDP 2425 兼容实现

const IPMSG_VERSION = 1;
const IPMSG_DEFAULT_PORT = 2425;

// 命令字（低 8 位为命令，高位为选项标志）
const CMD = {
  NOOPERATION: 0x00,
  BR_ENTRY: 0x01,        // 上线广播
  BR_EXIT: 0x02,         // 下线广播
  ANSENTRY: 0x03,        // 上线应答
  BR_ABSENCE: 0x04,      // 离开/状态广播
  BR_ISGETLIST: 0x10,
  OKGETLIST: 0x11,
  GETLIST: 0x12,
  ANSLIST: 0x13,
  SENDMSG: 0x20,         // 发送消息
  RECVMSG: 0x21,         // 收到消息回执
  READMSG: 0x30,         // 已读通知
  DELMSG: 0x31,
  ANSREADMSG: 0x32,
  GETINFO: 0x40,
  ANSINFO: 0x41,
  GETFILEDATA: 0x60,     // TCP 请求文件数据
  RELEASEFILES: 0x61,
  GETDIRFILES: 0x62,
};

// 选项标志：全部为高位（>= 0x100），绝不能落进低 8 位命令号
// 数值严格取自官方 ipmsg.h，早期版本把 SENDMSG 专用选项误写成 0x4/0x8/0x40/0x80，
// 会与命令号重叠（如 SENDMSG|BROADCASTOPT 变成 0x24），导致广播/组播对端无法识别。
const OPT = {
  // 所有命令通用
  ABSENCEOPT: 0x00000100,
  SERVEROPT: 0x00000200,
  DIALUPOPT: 0x00010000,
  FILEATTACHOPT: 0x00200000,  // 消息带附件
  ENCRYPTOPT: 0x00400000,
  UTF8OPT: 0x00800000,        // 正文为 UTF-8
  CAPUTF8OPT: 0x01000000,     // 声明支持 UTF-8
  CLIPBOARDOPT: 0x08000000,
  // SENDMSG 专用（与通用选项同值，靠命令上下文区分）
  SENDCHECKOPT: 0x00000100,   // 要求对端回 RECVMSG 送达回执
  SECRETOPT: 0x00000200,
  BROADCASTOPT: 0x00000400,
  MULTICASTOPT: 0x00000800,
  NOPOPUPOPT: 0x00001000,
  AUTORETOPT: 0x00002000,
  RETRYOPT: 0x00004000,
  PASSWORDOPT: 0x00008000,
  NOLOGOPT: 0x00020000,
  NEWMUTIOPT: 0x00040000,
  NOADDLISTOPT: 0x00080000,
  READCHECKOPT: 0x00100000,   // 要求对端回已读通知
};

// 附件属性
const FILE_ATTR = {
  REGULAR: 0x01,
  DIRECTORY: 0x02,
};

// 附件列表分隔符：官方 ipmsg.h 的 FILELIST_SEPARATOR = (char)0x7，即 '\a'
// 消息正文与附件列表之间用 '\0'，多个附件之间用 '\a'，每个条目以 ':' 结尾
const FILELIST_SEP = '\x07';

// 广播包私有扩展标记（昵称/头像/分组/文件端口/群聊室）
// 放在附加数据的后续 \0 段中；IPMSG/飞鸽/iptux 只读第一段昵称、第二段分组名
const EXT_TAG = 'QZT1';

// 群消息私有扩展段标记：放在 SENDMSG 附加数据的最后一个 \0 段中。
// 只发给同样支持该扩展的 QZTIM 客户端；原版兼容客户端/iptux 的包里绝不能出现，否则解析崩溃。
const GROUP_TAG = 'QZTG1';

// 组播式群聊室：组播地址（239.x 为私有管理范围，不与原版客户端默认组播冲突）
const DEFAULT_MCAST_ADDR = '239.255.42.42';

// 心跳 / 用户超时
const HEARTBEAT_INTERVAL_MS = 60 * 1000;
const PEER_TIMEOUT_MS = 3 * 60 * 1000;
const SWEEP_INTERVAL_MS = 30 * 1000;

module.exports = {
  IPMSG_VERSION,
  IPMSG_DEFAULT_PORT,
  CMD,
  OPT,
  FILE_ATTR,
  FILELIST_SEP,
  EXT_TAG,
  GROUP_TAG,
  DEFAULT_MCAST_ADDR,
  HEARTBEAT_INTERVAL_MS,
  PEER_TIMEOUT_MS,
  SWEEP_INTERVAL_MS,
};
