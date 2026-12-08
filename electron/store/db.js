'use strict';

const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

// sql.js 是 SQLite 的 WASM 实现：无需 native 编译，Ubuntu 上 npm install 即可运行
// 数据库文件可直接用 sqlite3 / DB Browser 打开修改
function locateWasm() {
  const candidates = [];
  const fromDist = path.join(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  candidates.push(fromDist.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1'));
  candidates.push(fromDist);
  try {
    candidates.push(path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm'));
  } catch (_) { /* ignore */ }
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS peers (
  id TEXT PRIMARY KEY,
  ip TEXT,
  port INTEGER,
  user TEXT,
  host TEXT,
  nickname TEXT,
  avatar TEXT,
  group_name TEXT,
  is_linux INTEGER DEFAULT 0,
  last_seen INTEGER,
  online INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  peer_id TEXT,
  direction INTEGER,           -- 1=发出, 0=收到
  type TEXT,                    -- text | file | system
  content TEXT,                 -- 文本或文件信息 JSON
  packet_no INTEGER,
  status TEXT,                  -- sent | read | failed
  sender TEXT DEFAULT '',       -- 群消息发送者昵称（单聊为空）
  at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_peer ON messages(peer_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_packet ON messages(packet_no);
CREATE TABLE IF NOT EXISTS conversations (
  peer_id TEXT PRIMARY KEY,     -- 单聊为 peer id，群聊为 'grp:<群id>'
  last_message TEXT,
  last_at INTEGER,
  unread INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT,
  owner TEXT DEFAULT '',
  created_at INTEGER,
  open INTEGER DEFAULT 1,        -- 是否允许局域网内其它用户主动加入
  mcast TEXT DEFAULT '',         -- 组播地址（空 = 使用全局默认）
  joined INTEGER DEFAULT 1,      -- 我是否已加入（0 = 仅发现到的群）
  origin TEXT DEFAULT '',        -- 群主 peerId（判断能否解散）
  updated_at INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT,
  peer_id TEXT,
  nickname TEXT DEFAULT '',
  legacy INTEGER DEFAULT 0,      -- 1 = 手动邀请的原版兼容客户端/iptux 用户（降级为普通消息）
  PRIMARY KEY (group_id, peer_id)
);
`;

class Store {
  constructor() {
    this.db = null;
    this.dbPath = '';
    this.saveTimer = null;
  }

  async init(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'qztim.db');
    // 旧版数据库文件兼容：首次升级时复制为新文件名，历史消息不丢失
    const legacyDb = path.join(dataDir, 'lanq.db');
    if (!fs.existsSync(this.dbPath) && fs.existsSync(legacyDb)) {
      try { fs.copyFileSync(legacyDb, this.dbPath); } catch (_) { this.dbPath = legacyDb; }
    }
    const SQL = await initSqlJs({ locateFile: () => locateWasm() });
    const buf = fs.existsSync(this.dbPath) ? fs.readFileSync(this.dbPath) : null;
    this.db = new SQL.Database(buf);
    this.db.run(SCHEMA);
    // 旧库升级：补齐后加的列（sql.js 无 IF NOT EXISTS 的列语法）
    const ensureColumn = (table, name, ddl) => {
      const res = this.db.exec(`PRAGMA table_info(${table})`);
      const exists = res.length && res[0].values.some((r) => r[1] === name);
      if (!exists) this.db.run(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    ensureColumn('messages', 'sender', "sender TEXT DEFAULT ''");
    ensureColumn('groups', 'open', 'open INTEGER DEFAULT 1');
    ensureColumn('groups', 'mcast', "mcast TEXT DEFAULT ''");
    ensureColumn('groups', 'joined', 'joined INTEGER DEFAULT 1');
    ensureColumn('groups', 'origin', "origin TEXT DEFAULT ''");
    ensureColumn('groups', 'updated_at', 'updated_at INTEGER DEFAULT 0');
    ensureColumn('group_members', 'legacy', 'legacy INTEGER DEFAULT 0');
    ensureColumn('groups', 'kind', "kind TEXT DEFAULT 'qztim'"); // qztim | feiq（原版兼容客户端加密群）
    // 启动时把历史联系人置为离线，等待广播刷新
    this.db.run('UPDATE peers SET online = 0');
    this.scheduleSave();
    return this.dbPath;
  }

  all(sql, params = []) {
    const res = this.db.exec(sql, params);
    if (!res.length) return [];
    const { columns, values } = res[0];
    return values.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  run(sql, params = []) {
    this.db.run(sql, params);
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    if (!this.db) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    try {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      const tmp = `${this.dbPath}.tmp`;
      fs.writeFileSync(tmp, Buffer.from(this.db.export()));
      fs.renameSync(tmp, this.dbPath);
    } catch (err) {
      // 数据目录被移走 / 磁盘不可写时不要让进程崩溃
      console.warn('[store] 写盘失败:', err.message);
    }
  }

  /** 取消尚未触发的延迟写盘（测试或退出前调用） */
  close() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
  }

  // ---- 联系人 ----
  upsertPeer(p) {
    this.run(`INSERT INTO peers (id, ip, port, user, host, nickname, avatar, group_name, is_linux, last_seen, online)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(id) DO UPDATE SET
        ip=excluded.ip, port=excluded.port, user=excluded.user, host=excluded.host,
        nickname=excluded.nickname,
        avatar=CASE WHEN excluded.avatar != '' THEN excluded.avatar ELSE peers.avatar END,
        group_name=excluded.group_name, is_linux=excluded.is_linux,
        last_seen=excluded.last_seen, online=1`,
    [p.id, p.ip, p.port || 2425, p.user, p.host, p.nickname, p.avatar || '',
      p.group || '', p.isLinux ? 1 : 0, Date.now()]);
  }

  listPeers() {
    return this.all('SELECT * FROM peers ORDER BY online DESC, group_name, nickname');
  }

  setPeerOffline(id) {
    this.run('UPDATE peers SET online = 0 WHERE id = ?', [id]);
  }

  getPeer(id) {
    return this.get('SELECT * FROM peers WHERE id = ?', [id]);
  }

  // ---- 消息 ----
  insertMessage(m) {
    this.run(`INSERT INTO messages (peer_id, direction, type, content, packet_no, status, sender, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [m.peerId, m.direction, m.type, m.content, m.packetNo || 0, m.status || 'sent',
      m.sender || '', m.at || Date.now()]);
    const id = this.get('SELECT last_insert_rowid() AS id').id;
    const preview = m.type === 'file' ? '[文件]' : String(m.content || '').slice(0, 120);
    this.run(`INSERT INTO conversations (peer_id, last_message, last_at, unread)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(peer_id) DO UPDATE SET
        last_message=excluded.last_message, last_at=excluded.last_at,
        unread=conversations.unread + excluded.unread`,
    [m.peerId, preview, m.at || Date.now(), m.direction === 0 ? 1 : 0]);
    return id;
  }

  listMessages(peerId, limit = 200, beforeId = 0) {
    const where = beforeId ? 'AND id < ?' : '';
    const params = beforeId ? [peerId, beforeId, limit] : [peerId, limit];
    return this.all(`SELECT * FROM (
        SELECT * FROM messages WHERE peer_id = ? ${where} ORDER BY id DESC LIMIT ?
      ) ORDER BY id ASC`, params);
  }

  listConversations() {
    return this.all(`SELECT c.*,
        CASE WHEN c.peer_id LIKE 'grp:%' THEN g.name ELSE p.nickname END AS nickname,
        CASE WHEN c.peer_id LIKE 'grp:%' THEN 1 ELSE 0 END AS is_group,
        p.avatar, p.ip, p.online, p.group_name
      FROM conversations c
      LEFT JOIN peers p ON p.id = c.peer_id
      LEFT JOIN groups g ON g.id = SUBSTR(c.peer_id, 5)
      ORDER BY c.last_at DESC`);
  }

  markRead(peerId) {
    this.run('UPDATE conversations SET unread = 0 WHERE peer_id = ?', [peerId]);
  }

  setMessageStatus(packetNo, status) {
    this.run('UPDATE messages SET status = ? WHERE packet_no = ?', [status, packetNo]);
  }

  getMessageByPacketNo(packetNo) {
    return this.get('SELECT * FROM messages WHERE packet_no = ? ORDER BY id DESC LIMIT 1', [packetNo]);
  }

  clearHistory(peerId) {
    this.run('DELETE FROM messages WHERE peer_id = ?', [peerId]);
    this.run('DELETE FROM conversations WHERE peer_id = ?', [peerId]);
  }

  // ---- 群聊室（组播式：可发现、可加入、成员由广播自动同步） ----
  isGroupPeerId(peerId) {
    return String(peerId || '').startsWith('grp:');
  }

  groupIdOf(peerId) {
    return this.isGroupPeerId(peerId) ? String(peerId).slice(4) : '';
  }

  listGroups() {
    return this.all(`SELECT g.*,
        (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS legacy_count
      FROM groups g ORDER BY g.joined DESC, g.updated_at DESC, g.created_at DESC`);
  }

  /** 我已加入的群（用于广播公告与本地会话） */
  listJoinedGroups() {
    return this.listGroups().filter((g) => Number(g.joined) === 1);
  }

  getGroup(id) {
    return this.get('SELECT * FROM groups WHERE id = ?', [id]);
  }

  listGroupMembers(id) {
    return this.all('SELECT * FROM group_members WHERE group_id = ? ORDER BY nickname', [id]);
  }

  /** 手动邀请的原版兼容客户端 / iptux 成员（群消息对他们降级为普通单聊文本） */
  listLegacyMembers(id) {
    return this.all('SELECT * FROM group_members WHERE group_id = ? AND legacy = 1 ORDER BY nickname', [id]);
  }

  setGroupMembers(groupId, members = []) {
    this.run('DELETE FROM group_members WHERE group_id = ?', [groupId]);
    for (const m of members) {
      const id = typeof m === 'string' ? m : (m && m.id);
      const name = typeof m === 'string' ? '' : (m && m.name) || '';
      if (id) {
        this.run('INSERT OR IGNORE INTO group_members (group_id, peer_id, nickname, legacy) VALUES (?, ?, ?, 1)',
          [groupId, id, name]);
      }
    }
  }

  createGroup({ id, name, owner = '', members = [], open = true, mcast = '', origin = '', joined = true }) {
    this.run(`INSERT OR REPLACE INTO groups
      (id, name, owner, created_at, open, mcast, joined, origin, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, name, owner, Date.now(), open ? 1 : 0, mcast, joined ? 1 : 0, origin, Date.now()]);
    this.setGroupMembers(id, members);
    return this.getGroup(id);
  }

  updateGroup(id, { name, members, open, mcast } = {}) {
    if (name !== undefined) this.run('UPDATE groups SET name = ?, updated_at = ? WHERE id = ?', [name, Date.now(), id]);
    if (open !== undefined) this.run('UPDATE groups SET open = ?, updated_at = ? WHERE id = ?', [open ? 1 : 0, Date.now(), id]);
    if (mcast !== undefined) this.run('UPDATE groups SET mcast = ?, updated_at = ? WHERE id = ?', [mcast, Date.now(), id]);
    if (members) this.setGroupMembers(id, members);
    return this.getGroup(id);
  }

  /**
   * 从其它 QZTIM 的广播公告里登记一个群。
   * 本地尚无 -> 记为「发现到的群」(joined=0)，用户可在界面里主动加入；
   * 本地已有 -> 只更新元数据，不改动我的加入状态，避免把已加入的群踢出去。
   */
  upsertRemoteRoom({ id, name, owner = '', mcast = '', open = true }) {
    if (!id) return null;
    const existing = this.getGroup(id);
    if (existing) {
      this.run(`UPDATE groups SET name = ?, mcast = ?, open = ?, updated_at = ?,
          owner = CASE WHEN owner = '' OR owner IS NULL THEN ? ELSE owner END WHERE id = ?`,
      [String(name || existing.name), mcast || existing.mcast, open ? 1 : 0, Date.now(), owner, id]);
    } else {
      this.run(`INSERT INTO groups (id, name, owner, created_at, open, mcast, joined, origin, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [id, String(name || '未命名群'), owner, Date.now(), open ? 1 : 0, mcast, owner, Date.now()]);
    }
    return this.getGroup(id);
  }

  setRoomJoined(id, joined) {
    this.run('UPDATE groups SET joined = ?, updated_at = ? WHERE id = ?', [joined ? 1 : 0, Date.now(), id]);
    return this.getGroup(id);
  }

  /** 登记原版兼容客户端群聊室（group id 为十进制群号），重复收到只更新名称 */
  upsertFeiqGroup(id, name) {
    if (!id) return null;
    const existing = this.getGroup(id);
    if (existing) {
      this.run('UPDATE groups SET name = ?, updated_at = ? WHERE id = ?', [name || existing.name, Date.now(), id]);
    } else {
      this.run(`INSERT INTO groups (id, name, owner, created_at, open, mcast, joined, origin, updated_at, kind)
        VALUES (?, ?, '', ?, 1, '', 1, '', ?, 'feiq')`, [id, name || `兼容群 ${id}`, Date.now(), Date.now()]);
    }
    return this.getGroup(id);
  }

  deleteGroup(id) {
    const peerId = `grp:${id}`;
    this.run('DELETE FROM groups WHERE id = ?', [id]);
    this.run('DELETE FROM group_members WHERE group_id = ?', [id]);
    this.run('DELETE FROM messages WHERE peer_id = ?', [peerId]);
    this.run('DELETE FROM conversations WHERE peer_id = ?', [peerId]);
  }

  stats() {
    return {
      peers: this.get('SELECT COUNT(*) AS n FROM peers').n,
      messages: this.get('SELECT COUNT(*) AS n FROM messages').n,
      groups: this.get('SELECT COUNT(*) AS n FROM groups').n,
      file: this.dbPath,
    };
  }
}

module.exports = { Store };
