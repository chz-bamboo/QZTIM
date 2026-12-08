'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.qztim;
  const I18n = window.QZTI18n;
  const t = (key, vars) => I18n.t(key, vars);
  const DEFAULT_HOTKEY = api.defaultHotkey || 'Ctrl+Alt+Q';

  const state = {
    config: {},
    builtinAvatars: [],
    systemUser: '',
    activeHotkey: '',
    recordingHotkey: false,
    peers: [],
    groups: [],
    groupDraft: null,
    conversations: [],
    view: 'chats',
    activePeerId: null,
    messages: [],
    search: '',
    fileProgress: new Map(), // `${packetNo}:${fileId}` -> {received,total,done}
    avatarDraft: null,
    stats: {},
    mcastAddr: '239.255.42.42',
  };

  // ---------- 工具 ----------
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function hashCode(s) {
    let h = 0;
    for (let i = 0; i < String(s).length; i++) h = (h * 31 + String(s).charCodeAt(i)) | 0;
    return h;
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function timeHM(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function timeList(ts) {
    const d = new Date(ts), now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return timeHM(ts);
    const y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return t('chat.yesterday');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  }
  function timeFull(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${timeHM(ts)}`;
  }
  function formatSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }
  function avatarHtml(peer, size) {
    const p = peer || {};
    const s = size || 40;
    if (p.avatar && /^data:image\//.test(p.avatar)) {
      return `<span class="avatar" style="width:${s}px;height:${s}px"><img src="${escapeHtml(p.avatar)}" alt=""></span>`;
    }
    const name = p.nickname || p.user || '?';
    const ch = escapeHtml((name.trim().charAt(0) || '?').toUpperCase());
    const hue = Math.abs(hashCode(name)) % 360;
    return `<span class="avatar" style="width:${s}px;height:${s}px;background:hsl(${hue},48%,55%);font-size:${Math.round(s * 0.42)}px">${ch}</span>`;
  }
  function normalizePeer(p) {
    return {
      id: p.id, ip: p.ip, port: p.port || 2425,
      user: p.user, host: p.host,
      nickname: p.nickname || p.user || p.host,
      avatar: p.avatar || '',
      group: p.group || p.group_name || '',
      isLinux: !!(p.isLinux !== undefined ? p.isLinux : p.is_linux),
      lastSeen: p.lastSeen || p.last_seen || 0,
      online: p.online === undefined ? 1 : Number(p.online),
    };
  }
  function normalizeMessage(r) {
    return {
      id: r.id,
      peerId: r.peer_id !== undefined ? r.peer_id : r.peerId,
      direction: Number(r.direction),
      type: r.type,
      content: r.content,
      packetNo: r.packet_no !== undefined ? r.packet_no : (r.packetNo || 0),
      status: r.status || 'sent',
      sender: r.sender || '',
      at: r.at || Date.now(),
    };
  }
  function parseMeta(content) {
    try { return JSON.parse(content) || {}; } catch (_) { return { name: t('chat.fileMeta'), size: 0 }; }
  }
  function findPeer(id) { return state.peers.find((p) => p.id === id) || null; }
  function isGroupPeerId(id) { return String(id || '').startsWith('grp:'); }
  function groupIdOf(id) { return isGroupPeerId(id) ? String(id).slice(4) : ''; }
  function findGroup(id) { return state.groups.find((g) => g.id === id) || null; }
  function groupNameOf(peerId) {
    const g = findGroup(groupIdOf(peerId));
    return g ? g.name : '';
  }
  function myProfile() { return { nickname: state.config.nickname, avatar: state.config.avatar }; }
  function progressKey(packetNo, fileId) { return `${packetNo}:${fileId}`; }

  function toast(text, level) {
    const el = document.createElement('div');
    el.className = `toast ${level || 'info'}`;
    el.textContent = text;
    $('toastWrap').appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  // ---------- 渲染 ----------
  function renderRail() {
    $('myAvatarBtn').innerHTML = avatarHtml(myProfile(), 38);
    const n = state.peers.filter((p) => p.online).length;
    const badge = $('onlineBadge');
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.toggle('show', n > 0);
  }

  function matched(text) {
    const q = state.search.trim().toLowerCase();
    return !q || String(text || '').toLowerCase().includes(q);
  }

  function renderSidebar() {
    $('listChats').classList.toggle('hidden', state.view !== 'chats');
    $('listContacts').classList.toggle('hidden', state.view !== 'contacts');
    $('listGroups').classList.toggle('hidden', state.view !== 'groups');

    if (state.view === 'groups') {
      renderGroupList();
    } else if (state.view === 'chats') {
      const convs = state.conversations.filter((c) =>
        matched(c.nickname || c.peer_id) || matched(c.last_message) || matched(c.ip));
      $('listChats').innerHTML = convs.length ? convs.map((c) => {
        const peer = findPeer(c.peer_id);
        const name = peer ? peer.nickname : (c.nickname || groupNameOf(c.peer_id) || c.peer_id);
        const avatar = peer ? peer.avatar : c.avatar;
        return `<div class="list-item ${state.activePeerId === c.peer_id ? 'active' : ''}" data-peer="${escapeHtml(c.peer_id)}">
          ${avatarHtml({ nickname: name, avatar }, 40)}
          <div class="item-main">
            <div class="item-top"><span class="item-name">${escapeHtml(name)}</span>${Number(c.is_group) ? `<span class="group-tag">${t('sidebar.groupTag')}</span>` : ''}<span class="item-time">${timeList(c.last_at || Date.now())}</span></div>
            <div class="item-sub">${escapeHtml(c.last_message || '')}</div>
          </div>
          ${Number(c.unread) > 0 ? `<span class="item-badge">${Number(c.unread) > 99 ? '99+' : c.unread}</span>` : ''}
        </div>`;
      }).join('') : `<div class="empty-list">${state.search ? t('sidebar.noMatchChat') : t('sidebar.noChat')}</div>`;
    } else {
      const peers = state.peers.filter((p) => matched(p.nickname) || matched(p.ip) || matched(p.group));
      if (!peers.length) {
        $('listContacts').innerHTML = `<div class="empty-list">${state.search ? t('sidebar.noMatchPeer') : t('sidebar.noPeer')}</div>`;
        return;
      }
      const groups = new Map();
      for (const p of peers) {
        const g = p.online ? (p.group || t('sidebar.defaultGroup')) : t('sidebar.offlineGroup');
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(p);
      }
      $('listContacts').innerHTML = [...groups.entries()].map(([g, list]) =>
        `<div class="list-group-title">${escapeHtml(g)} (${list.length})</div>` + list.map((p) =>
          `<div class="list-item ${state.activePeerId === p.id ? 'active' : ''}" data-peer="${escapeHtml(p.id)}">
            <span class="online-dot ${p.online ? 'on' : ''}"></span>
            ${avatarHtml(p, 36)}
            <div class="item-main">
              <div class="item-top"><span class="item-name">${escapeHtml(p.nickname)}</span>${p.isLinux ? '<span class="item-ip">Linux</span>' : ''}</div>
              <div class="item-sub">${escapeHtml(p.ip || '')}${p.host ? ' · ' + escapeHtml(p.host) : ''}</div>
            </div>
          </div>`).join('')).join('');
    }
  }

  function myPeerId() { return `${state.config.user || ''}@${state.config.host || ''}`; }

  function renderChatHeader() {
    if (!state.activePeerId) return;
    const isGroup = isGroupPeerId(state.activePeerId);
    $('groupEditBtn').classList.toggle('hidden', !isGroup);
    if (isGroup) {
      const g = findGroup(groupIdOf(state.activePeerId));
      const count = g ? (g.memberCount !== undefined ? Number(g.memberCount) : (g.members || []).length) : 0;
      $('chatPeerAvatar').innerHTML = avatarHtml({ nickname: g ? g.name : t('chat.groupDefault') }, 36);
      $('chatPeerName').textContent = (g && g.name) || t('chat.groupDefault');
      $('chatPeerIp').textContent = t('chat.onlineCount', {
        count,
        open: g && Number(g.open) === 0 ? t('chat.closedRoom') : t('chat.openRoom'),
      });
      return;
    }
    const p = findPeer(state.activePeerId) || { id: state.activePeerId, nickname: state.activePeerId, ip: '' };
    $('chatPeerAvatar').innerHTML = avatarHtml(p, 36);
    $('chatPeerName').textContent = p.nickname || p.id;
    $('chatPeerIp').textContent = [p.ip, p.online ? t('chat.online') : t('chat.offline')].filter(Boolean).join(' · ');
  }

  // ---------- 群聊室（组播式：组播 + 可发现 + 主动加入） ----------
  function renderGroupList() {
    const fit = (g) => matched(g.name) || matched((g.members || []).map((m) => m.name || '').join(' '));
    const mine = state.groups.filter((g) => Number(g.joined) === 1 && fit(g));
    const found = state.groups.filter((g) => Number(g.joined) === 0 && fit(g));
    const item = (g, joined) => {
      const members = g.members || [];
      const count = g.memberCount !== undefined ? Number(g.memberCount) : members.length;
      const names = members.map((m) => m.name).filter(Boolean).slice(0, 3).join('、');
      const action = joined
        ? `<button class="item-more" data-group-edit="${escapeHtml(g.id)}" title="${t('chat.groupSettingsTitle')}">${t('group.settingsBtn')}</button>`
        : (Number(g.open) === 0
          ? `<span class="item-closed">${t('group.closed')}</span>`
          : `<button class="item-join" data-group-join="${escapeHtml(g.id)}">${t('group.join')}</button>`);
      return `<div class="list-item ${state.activePeerId === `grp:${g.id}` ? 'active' : ''}" data-peer="grp:${escapeHtml(g.id)}">
        ${avatarHtml({ nickname: g.name }, 40)}
        <div class="item-main">
          <div class="item-top"><span class="item-name">${escapeHtml(g.name)}</span>${g.kind === 'feiq' ? `<span class="feiq-tag">${t('group.compatTag')}</span>` : ''}<span class="item-time">${t('group.count', { count })}</span></div>
          <div class="item-sub">${escapeHtml(names || (joined ? t('group.noMembers') : t('group.openJoin')))}</div>
        </div>
        ${action}
      </div>`;
    };
    $('listGroups').innerHTML = `
      <div class="list-item group-new" data-group-create="1">${t('group.new')}</div>
      <div class="list-item group-new" data-group-join-feiq="1">${t('group.joinCompat')}</div>
      <p class="group-hint">${t('group.hint', { app: t('app.title') })}</p>
      <div class="list-group-title group-section">${t('group.mine', { count: mine.length })}</div>
      ${mine.map((g) => item(g, true)).join('') || `<div class="empty-list small">${t('group.noJoined')}</div>`}
      <div class="list-group-title group-section">${t('group.found', { count: found.length })}</div>
      ${found.map((g) => item(g, false)).join('') || `<div class="empty-list small">${t('group.noFound')}</div>`}
    `;
  }

  async function openGroupModal(groupId) {
    let g = groupId ? findGroup(groupId) : null;
    if (groupId) {
      // 列表里的成员数是动态的，编辑时重新拉一次完整信息
      try { g = (await api.getGroup(groupId)) || g; } catch (_) { /* 用本地缓存兜底 */ }
    }
    state.groupDraft = {
      id: g ? g.id : '',
      joined: g ? Number(g.joined) === 1 : true,
      memberIds: new Set((g ? (g.members || []) : [])
        .filter((m) => !m.isQztim)
        .map((m) => m.id)
        .filter((id) => id && id !== myPeerId())),
    };
    const editing = !!(g && g.id);
    $('groupModalTitle').textContent = editing ? t('group.settingsTitle') : t('group.newTitle');
    $('groupNameInput').value = g ? g.name : '';
    $('groupOpenInput').checked = g ? Number(g.open) !== 0 : true;
    $('groupMcastInput').value = (g && g.mcast) || '';
    $('groupMcastInput').placeholder = state.mcastAddr || '239.255.42.42';
    $('groupDeleteBtn').classList.toggle('hidden', !editing);
    $('groupLeaveBtn').classList.toggle('hidden', !editing || !state.groupDraft.joined);
    renderGroupPicker();
    renderGroupMemberList(g);
    $('groupModal').classList.remove('hidden');
    $('groupNameInput').focus();
  }

  function closeGroupModal() {
    state.groupDraft = null;
    $('groupModal').classList.add('hidden');
  }

  function openFeiqGroupModal() {
    $('feiqGroupIdInput').value = '';
    $('feiqGroupModal').classList.remove('hidden');
    $('feiqGroupIdInput').focus();
  }

  function closeFeiqGroupModal() {
    $('feiqGroupModal').classList.add('hidden');
  }

  async function joinFeiqGroupFromModal() {
    const id = $('feiqGroupIdInput').value.trim();
    if (!/^\d+$/.test(id)) { toast(t('group.digitsRequired'), 'warn'); return; }
    try {
      const g = await api.joinFeiqGroup(id);
      closeFeiqGroupModal();
      if (g) {
        const i = state.groups.findIndex((x) => x.id === g.id);
        if (i >= 0) state.groups[i] = { ...state.groups[i], ...g };
        else state.groups.unshift(g);
      }
      state.activeTab = 'groups';
      renderSidebar();
      toast(t('group.joinedToast', { id }), 'success');
      openChat(`grp:${id}`).catch(() => {});
    } catch (err) { toast(t('group.joinFail', { err: err.message }), 'error'); }
  }

  function renderGroupMemberList(g) {
    const list = g ? (g.members || []) : [];
    $('groupMemberList').innerHTML = list.length ? list.map((m) => `
      <div class="member-row">
        ${avatarHtml({ nickname: m.name || m.id }, 22)}
        <span class="member-name">${escapeHtml(m.name || m.id)}</span>
        ${m.isQztim ? `<span class="member-mark">${t('group.mark')}</span>` : `<span class="member-legacy">${t('group.memberLegacy')}</span>`}
      </div>`).join('') : `<div class="empty-list small">${t('group.noMembers')}</div>`;
  }

  function renderGroupPicker() {
    const selected = state.groupDraft ? state.groupDraft.memberIds : new Set();
    const peers = [...state.peers].sort((a, b) => (b.online - a.online) || String(a.nickname).localeCompare(String(b.nickname)));
    $('groupMemberPicker').innerHTML = peers.length ? peers.map((p) => `
      <label class="member-option">
        <input type="checkbox" data-member="${escapeHtml(p.id)}" ${selected.has(p.id) ? 'checked' : ''}>
        ${avatarHtml(p, 24)}
        <span class="member-name">${escapeHtml(p.nickname)}</span>
        ${p.isLinux ? `<span class="member-mark">${t('group.memberSelf', { app: t('app.title') })}</span>` : ''}
        <span class="member-ip">${escapeHtml(p.ip || '')}</span>
      </label>`).join('') : `<div class="empty-list small">${t('group.noUsers')}</div>`;
  }

  async function saveGroup() {
    const name = $('groupNameInput').value.trim();
    if (!name) { toast(t('group.nameRequired'), 'warn'); return; }
    const draft = state.groupDraft || { id: '', memberIds: new Set() };
    const args = {
      name,
      open: $('groupOpenInput').checked,
      mcast: $('groupMcastInput').value.trim(),
      memberIds: [...draft.memberIds],
    };
    const editing = !!draft.id;
    try {
      const g = editing
        ? await api.updateGroup(draft.id, args)
        : await api.createGroup(args);
      state.groups = await api.listGroups();
      closeGroupModal();
      renderSidebar();
      toast(editing ? t('group.updated') : t('group.created'), 'success');
      if (!editing) openChat(`grp:${g.id}`).catch(() => {});
    } catch (err) { toast(t('settings.saveFail', { err: err.message }), 'error'); }
  }

  async function joinGroupFromList(id) {
    const g = findGroup(id);
    try {
      await api.joinGroup(id);
      state.groups = await api.listGroups();
      renderSidebar();
      toast(t('group.joinedRoom', { name: g ? g.name : t('chat.groupDefault') }), 'success');
      openChat(`grp:${id}`).catch(() => {});
    } catch (err) { toast(t('group.joinFail', { err: err.message }), 'error'); }
  }

  async function leaveCurrentGroup() {
    const draft = state.groupDraft;
    if (!draft || !draft.id) return;
    const g = findGroup(draft.id);
    if (!window.confirm(t('group.leaveConfirm', { name: g ? g.name : t('chat.groupDefault') }))) return;
    try {
      await api.leaveGroup(draft.id);
      state.groups = await api.listGroups();
      closeGroupModal();
      renderSidebar();
      toast(t('group.left'), 'success');
    } catch (err) { toast(t('group.leaveFail', { err: err.message }), 'error'); }
  }

  async function removeGroup() {
    const draft = state.groupDraft;
    if (!draft || !draft.id) return;
    const g = findGroup(draft.id);
    if (!window.confirm(t('group.deleteConfirm', { name: g ? g.name : t('chat.groupDefault') }))) return;
    try {
      await api.deleteGroup(draft.id);
      state.groups = await api.listGroups();
      if (state.activePeerId === `grp:${draft.id}`) {
        state.activePeerId = null;
        $('chatView').classList.add('hidden');
        $('emptyView').classList.remove('hidden');
      }
      closeGroupModal();
      renderSidebar();
      toast(t('group.deleted'), 'success');
    } catch (err) { toast(t('group.deleteFail', { err: err.message }), 'error'); }
  }

  function fileCardHtml(m, meta) {
    const key = progressKey(m.packetNo, meta.fileId);
    const prog = state.fileProgress.get(key);
    const downloaded = !!(meta.downloaded || (m.direction === 0 && meta.localPath));
    const isMine = m.direction === 1;
    let actions;
    if (isMine) {
      actions = `<button class="file-btn secondary" data-action="open-local" data-path="${escapeHtml(meta.localPath || '')}">${t('chat.openLocal')}</button><span class="file-status">${t('chat.sent')}</span>`;
    } else if (downloaded) {
      actions = `<button class="file-btn secondary" data-action="open-local" data-path="${escapeHtml(meta.localPath || '')}">${t('chat.openFile')}</button><span class="file-status">${t('chat.downloaded')}</span>`;
    } else if (prog && !prog.done) {
      actions = `<span class="file-status" data-progress-key="${escapeHtml(key)}">${formatSize(prog.received)} / ${formatSize(prog.total || meta.size)}</span>`;
    } else {
      actions = `<button class="file-btn" data-action="download" data-peer="${escapeHtml(m.peerId)}" data-packet="${escapeHtml(m.packetNo)}" data-file="${escapeHtml(meta.fileId || '')}" data-name="${escapeHtml(meta.name || '')}" data-size="${escapeHtml(meta.size || 0)}" data-row="${m.id}">${t('chat.download')}</button>`;
    }
    const percent = prog && prog.total ? Math.min(100, Math.round(prog.received / prog.total * 100)) : 0;
    const progress = (!downloaded && !isMine && prog && !prog.done)
      ? `<div class="progress-track"><div class="progress-bar" data-progress-key="${escapeHtml(key)}" style="width:${percent}%"></div></div>` : '';
    return `<div class="file-card">
      <div class="file-top">
        <div class="file-icon"><svg viewBox="0 0 24 24"><path d="M6 2h8l5 5v15H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm7 1.5V8h4.5L13 3.5z"/></svg></div>
        <div style="min-width:0"><div class="file-name">${escapeHtml(meta.name || t('chat.fileMeta'))}</div><div class="file-size">${formatSize(meta.size)}</div></div>
      </div>
      <div class="file-actions">${actions}</div>
      ${progress}
    </div>`;
  }

  function messageHtml(m, prev) {
    let sep = '';
    if (!prev || m.at - prev.at > 5 * 60 * 1000) sep = `<div class="msg-time"><span>${timeFull(m.at)}</span></div>`;
    const mine = m.direction === 1;
    const peer = findPeer(m.peerId);
    const avatar = mine ? avatarHtml(myProfile(), 36)
      : avatarHtml(peer || { nickname: m.sender || m.peerId }, 36);
    let body;
    if (m.type === 'file') body = fileCardHtml(m, parseMeta(m.content));
    else if (m.type === 'system') body = `<div class="bubble" style="background:transparent;box-shadow:none;text-align:center;color:#999">${escapeHtml(m.content)}</div>`;
    else body = `<div class="bubble">${escapeHtml(m.content)}</div>`;
    const status = mine && m.status === 'sending' ? `<span>${t('chat.sending')}</span>` : (mine && m.status === 'read' ? `<span>${t('chat.read')}</span>` : '');
    const senderLine = (!mine && m.sender) ? `<div class="msg-sender">${escapeHtml(m.sender)}</div>` : '';
    return `${sep}<div class="msg ${mine ? 'mine' : 'theirs'}" data-row="${m.id}">
      ${avatar}
      <div class="msg-body">${senderLine}${body}<div class="msg-meta"><span>${timeHM(m.at)}</span>${status}</div></div>
    </div>`;
  }

  function renderMessages(keepScroll) {
    const el = $('messages');
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    const prev = el.scrollTop;
    el.innerHTML = state.messages.map((m, i) => messageHtml(m, state.messages[i - 1])).join('')
      || `<div class="empty-list" style="padding-top:60px">${t('chat.noMessages')}</div>`;
    if (keepScroll && !atBottom) el.scrollTop = prev;
    else el.scrollTop = el.scrollHeight;
  }

  function renderAll() {
    renderRail();
    renderSidebar();
    if (state.activePeerId) renderChatHeader();
  }

  // ---------- 会话操作 ----------
  async function openChat(peerId) {
    state.activePeerId = peerId;
    state.view = 'chats';
    document.querySelectorAll('.rail-item[data-view]').forEach((b) =>
      b.classList.toggle('active', b.dataset.view === 'chats'));
    if (!state.conversations.find((c) => c.peer_id === peerId)) {
      const p = findPeer(peerId);
      state.conversations.unshift({
        peer_id: peerId, last_message: '', last_at: Date.now(), unread: 0,
        nickname: p ? p.nickname : (groupNameOf(peerId) || peerId),
        avatar: p ? p.avatar : '', ip: p ? p.ip : '',
        is_group: isGroupPeerId(peerId) ? 1 : 0,
      });
    }
    $('emptyView').classList.add('hidden');
    $('chatView').classList.remove('hidden');
    renderAll();
    $('messages').innerHTML = '';
    const rows = await api.history(peerId, 0);
    // 期间用户可能切换了会话
    if (state.activePeerId !== peerId) return;
    state.messages = rows.map(normalizeMessage);
    renderMessages(false);
    await api.markRead(peerId).catch(() => {});
    const conv = state.conversations.find((c) => c.peer_id === peerId);
    if (conv) conv.unread = 0;
    renderSidebar();
  }

  async function sendCurrent() {
    const box = $('inputBox');
    const text = box.value.replace(/\s+$/, '');
    if (!text) return;
    if (!state.activePeerId) { toast(t('chat.noPeer'), 'warn'); return; }
    try {
      await api.sendText(state.activePeerId, text);
      box.value = '';
      updateSendBtn();
    } catch (err) { toast(t('chat.sendFail', { err: err.message }), 'error'); }
  }

  function updateSendBtn() {
    $('sendBtn').classList.toggle('ready', $('inputBox').value.trim().length > 0 && !!state.activePeerId);
  }

  // ---------- 事件 ----------
  function upsertPeer(raw) {
    const p = normalizePeer(raw);
    const i = state.peers.findIndex((x) => x.id === p.id);
    if (i >= 0) state.peers[i] = { ...state.peers[i], ...p };
    else state.peers.push(p);
  }

  function onMessageEvent(raw) {
    const m = normalizeMessage(raw);
    let conv = state.conversations.find((c) => c.peer_id === m.peerId);
    if (!conv) {
      const p = findPeer(m.peerId);
      conv = {
        peer_id: m.peerId, unread: 0,
        nickname: p ? p.nickname : (groupNameOf(m.peerId) || m.peerId),
        avatar: p ? p.avatar : '', ip: p ? p.ip : '',
        is_group: isGroupPeerId(m.peerId) ? 1 : 0,
      };
      state.conversations.unshift(conv);
    }
    conv.last_message = m.type === 'file' ? `[${t('chat.fileMeta')}]` : String(m.content || '').replace(/\n/g, ' ').slice(0, 80);
    conv.last_at = m.at;
    if (m.direction === 0 && m.peerId !== state.activePeerId) conv.unread = Number(conv.unread || 0) + 1;
    state.conversations.sort((a, b) => (b.last_at || 0) - (a.last_at || 0));

    if (m.peerId === state.activePeerId) {
      if (!state.messages.some((x) => x.id === m.id)) {
        state.messages.push(m);
        renderMessages(true);
      }
      if (m.direction === 0) api.markRead(m.peerId).catch(() => {});
      // 对端未回 RECVMSG 时，不把「发送中」一直挂着
      if (m.direction === 1 && m.status === 'sending') {
        setTimeout(() => {
          const row = state.messages.find((x) => x.id === m.id);
          if (row && row.status === 'sending') { row.status = 'sent'; renderMessages(true); }
        }, 3000);
      }
    }
    renderSidebar();
  }

  function handleEvent(evt) {
    if (!evt) return;
    const { type, payload: p } = evt;
    switch (type) {
      case 'peer':
        upsertPeer(p); renderAll();
        break;
      case 'peer-offline': {
        const peer = findPeer(p.id);
        if (peer) peer.online = 0;
        renderAll();
        break;
      }
      case 'message':
        onMessageEvent(p);
        break;
      case 'message-status': {
        let changed = false;
        for (const m of state.messages) {
          if (m.direction === 1 && String(m.packetNo) === String(p.packetNo)) { m.status = p.status; changed = true; }
        }
        if (changed) renderMessages(true);
        break;
      }
      case 'file-progress': {
        const key = progressKey(p.packetNo, p.fileId);
        state.fileProgress.set(key, { received: p.received, total: p.total, done: false });
        const percent = p.total ? Math.min(100, Math.round(p.received / p.total * 100)) : 0;
        document.querySelectorAll('[data-progress-key]').forEach((el) => {
          if (el.dataset.progressKey !== key) return;
          if (el.classList.contains('progress-bar')) el.style.width = `${percent}%`;
          else el.textContent = `${formatSize(p.received)} / ${formatSize(p.total)}`;
        });
        break;
      }
      case 'file-done': {
        const key = progressKey(p.packetNo, p.fileId);
        state.fileProgress.set(key, { received: 1, total: 1, done: true });
        for (const m of state.messages) {
          if (Number(m.id) !== Number(p.rowId)) continue;
          const meta = parseMeta(m.content);
          meta.localPath = p.localPath;
          meta.downloaded = true;
          m.content = JSON.stringify(meta);
        }
        renderMessages(true);
        toast(t('chat.fileSaved', { path: p.localPath }), 'success');
        break;
      }
      case 'group': {
        const i = state.groups.findIndex((g) => g.id === p.id);
        if (i >= 0) state.groups[i] = { ...state.groups[i], ...p };
        else state.groups.unshift(p);
        renderSidebar();
        if (state.activePeerId === `grp:${p.id}`) renderChatHeader();
        break;
      }
      case 'group-deleted': {
        state.groups = state.groups.filter((g) => g.id !== p.id);
        renderSidebar();
        break;
      }
      case 'status':
        $('statusBar').textContent = p.text || '';
        break;
      case 'hotkey':
        state.activeHotkey = p.active || '';
        renderHotkeyStatus();
        break;
      case 'toast':
        toast(p.text, p.level);
        break;
      case 'locale':
        I18n.setBundle(p);
        break;
      default: break;
    }
  }

  // ---------- 设置 ----------
  function fillSettings() {
    const c = state.config;
    $('cfgNickname').value = c.nickname || '';
    $('cfgGroup').value = c.group || '';
    $('cfgPort').value = c.port || 2425;
    $('cfgEncoding').value = c.encoding || 'gbk';
    $('cfgDownloadDir').value = c.downloadDir || '';
    $('cfgDataDir').value = c.dataDir || '';
    $('cfgBroadcastAddrs').value = (c.broadcastAddrs || []).join(', ');
    $('cfgAutoDownload').checked = !!c.autoDownload;
    $('cfgExtEnabled').checked = c.extEnabled !== false;
    $('cfgHotkey').value = c.hotkey || DEFAULT_HOTKEY;
    renderHotkeyStatus();
    state.avatarDraft = c.avatar || null;
    renderAvatarPreview();
    renderAvatarGrid();
    const s = state.stats || {};
    const hk = state.activeHotkey || c.hotkey || DEFAULT_HOTKEY;
    $('storageInfo').innerHTML = t('settings.storageInfo', {
      peers: s.peers ?? '-', messages: s.messages ?? '-', hotkey: escapeHtml(hk),
    });
  }

  function renderAvatarPreview() {
    $('cfgAvatarPreview').innerHTML = avatarHtml({ nickname: $('cfgNickname').value || state.config.nickname, avatar: state.avatarDraft }, 64);
  }

  function renderHotkeyStatus() {
    const el = $('cfgHotkeyStatus');
    if (!el || state.recordingHotkey) return; // 录制中由录制逻辑接管提示文案
    const wanted = state.config.hotkey || DEFAULT_HOTKEY;
    if (!state.activeHotkey) {
      el.textContent = t('settings.hotkeyNone');
    } else if (state.activeHotkey !== wanted) {
      el.textContent = t('settings.hotkeyBusy', { active: state.activeHotkey, wanted });
    } else {
      el.textContent = t('settings.hotkeyActive', { active: state.activeHotkey });
    }
  }

  /** 把键盘事件转成 "Ctrl+Alt+K" 形式；只有修饰键时返回 null */
  function keyEventToHotkey(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Meta');
    if (!mods.length) return null;
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
    const map = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };
    let key = map[e.key] || e.key;
    if (!key) return null;
    if (key.length === 1) key = key.toUpperCase();
    return [...mods, key].join('+');
  }

  /** 校验 + 落盘 + 重新注册由主进程统一完成，这里只负责回显 */
  async function applyHotkey(value, silent = false) {
    let r;
    try { r = await api.updateHotkey(value); }
    catch (err) { toast(t('settings.hotkeyFail', { err: err.message }), 'error'); return false; }
    if (!r.ok) {
      // 主进程返回的 reason 已按当前语言生成；老版本回退文案本地化
      const reason = r.reason || t('settings.hotkeyInvalid');
      toast(reason, /格式|保存|format|save/i.test(reason) ? 'error' : 'warn');
      return false;
    }
    state.activeHotkey = r.active || '';
    state.config.hotkey = r.value || value;
    $('cfgHotkey').value = state.config.hotkey;
    renderHotkeyStatus();
    if (!silent) toast(t('settings.hotkeyChanged', { hk: state.activeHotkey }), 'success');
    return true;
  }

  async function startRecordHotkey() {
    if (state.recordingHotkey) { await stopRecordHotkey(false); return; }
    state.recordingHotkey = true;
    const input = $('cfgHotkey');
    input.value = '';
    input.placeholder = t('settings.placeholderRecord');
    input.classList.add('recording');
    $('cfgHotkeyRecord').textContent = t('settings.recording');
    $('cfgHotkeyStatus').textContent = t('settings.recordHint');
    // 临时注销全局快捷键，否则按下当前生效的组合会被系统直接拦截
    try { await api.suspendHotkey(); } catch (_) { /* ignore */ }
    input.focus();
  }

  async function stopRecordHotkey(keepValue) {
    if (!state.recordingHotkey) return;
    state.recordingHotkey = false;
    const input = $('cfgHotkey');
    input.classList.remove('recording');
    input.placeholder = DEFAULT_HOTKEY;
    $('cfgHotkeyRecord').textContent = t('settings.record');
    if (!keepValue) input.value = state.config.hotkey || DEFAULT_HOTKEY;
    try { await api.resumeHotkey(); } catch (_) { /* ignore */ }
    renderHotkeyStatus();
  }

  function renderAvatarGrid() {
    const grid = $('avatarGrid');
    if (!grid) return;
    grid.innerHTML = state.builtinAvatars.map((a) =>
      `<button class="avatar-option ${state.avatarDraft === a.dataUrl ? 'selected' : ''}" data-avatar-id="${escapeHtml(a.id)}" title="${escapeHtml(a.name)}">
        <img src="${escapeHtml(a.dataUrl)}" alt="${escapeHtml(a.name)}"><span>${escapeHtml(a.name)}</span>
      </button>`).join('');
  }

  function openSettings() { fillSettings(); $('settingsModal').classList.remove('hidden'); }
  function closeSettings() {
    if (state.recordingHotkey) stopRecordHotkey(false);
    $('settingsModal').classList.add('hidden');
  }

  async function saveSettings() {
    const hotkeyValue = $('cfgHotkey').value.trim() || DEFAULT_HOTKEY;
    const patch = {
      nickname: $('cfgNickname').value.trim() || state.systemUser || t('settings.nickname'),
      group: $('cfgGroup').value.trim(),
      port: Number($('cfgPort').value) || 2425,
      encoding: $('cfgEncoding').value,
      downloadDir: $('cfgDownloadDir').value.trim(),
      dataDir: $('cfgDataDir').value.trim() || state.config.dataDir,
      broadcastAddrs: $('cfgBroadcastAddrs').value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
      autoDownload: $('cfgAutoDownload').checked,
      extEnabled: $('cfgExtEnabled').checked,
      avatar: state.avatarDraft || '',
    };
    const portChanged = patch.port !== state.config.port;
    const hotkeyChanged = hotkeyValue !== state.config.hotkey;
    try {
      // 快捷键由主进程统一校验 / 落盘 / 重注册；格式非法时阻止保存
      if (hotkeyChanged && !(await applyHotkey(hotkeyValue, true))) return;
      state.config = await api.updateConfig(patch);
      renderAll();
      renderHotkeyStatus();
      if (state.activePeerId) renderMessages(true);
      closeSettings();
      toast(t('settings.saved'), 'success');
      if (hotkeyChanged) toast(t('settings.hotkeyChanged', { hk: state.activeHotkey }), 'success');
      if (portChanged) toast(t('settings.portRestart'), 'warn');
    } catch (err) { toast(t('settings.saveFail', { err: err.message }), 'error'); }
  }

  function fileToAvatar(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(t('settings.readImageFail')));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error(t('settings.invalidImage')));
        img.onload = () => {
          // 头像要塞进 UDP 广播包，压缩到尽量小的 dataURL
          for (const [size, q] of [[64, 0.62], [52, 0.55], [44, 0.5]]) {
            const canvas = document.createElement('canvas');
            canvas.width = size; canvas.height = size;
            const ctx = canvas.getContext('2d');
            const side = Math.min(img.width, img.height);
            ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
            const url = canvas.toDataURL('image/jpeg', q);
            if (url.length <= 3800 || size === 44) { resolve(url); return; }
          }
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // ---------- UI 绑定 ----------
  function bindUI() {
    document.querySelectorAll('.rail-item[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        document.querySelectorAll('.rail-item[data-view]').forEach((b) => b.classList.toggle('active', b === btn));
        renderSidebar();
      });
    });
    $('refreshBtn').addEventListener('click', doRefresh);
    $('refreshBtnTop').addEventListener('click', doRefresh);
    $('searchInput').addEventListener('input', (e) => { state.search = e.target.value; renderSidebar(); });
    $('myAvatarBtn').addEventListener('click', openSettings);
    $('settingsBtn').addEventListener('click', openSettings);

    document.querySelectorAll('.list').forEach((list) => {
      list.addEventListener('click', (e) => {
        const edit = e.target.closest('[data-group-edit]');
        if (edit) { openGroupModal(edit.dataset.groupEdit); return; }
        const join = e.target.closest('[data-group-join]');
        if (join) { joinGroupFromList(join.dataset.groupJoin); return; }
        if (e.target.closest('[data-group-join-feiq]')) { openFeiqGroupModal(); return; }
        if (e.target.closest('[data-group-create]')) { openGroupModal(); return; }
        const item = e.target.closest('[data-peer]');
        if (item) openChat(item.dataset.peer).catch((err) => toast(err.message, 'error'));
      });
    });

    $('sendBtn').addEventListener('click', sendCurrent);
    $('inputBox').addEventListener('input', updateSendBtn);
    $('inputBox').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (!e.shiftKey && !e.isComposing))) {
        e.preventDefault(); sendCurrent();
      }
    });

    $('fileBtn').addEventListener('click', async () => {
      if (!state.activePeerId) { toast(t('chat.noPeer'), 'warn'); return; }
      try {
        const paths = await api.pickFiles();
        if (!paths.length) return;
        const r = await api.sendFiles(state.activePeerId, paths, '');
        toast(t('chat.filesCount', { count: r.count }), 'success');
      } catch (err) { toast(t('chat.sendFail', { err: err.message }), 'error'); }
    });

    $('broadcastBtn').addEventListener('click', async () => {
      const text = $('inputBox').value.trim();
      if (!text) { toast(t('chat.broadcastEmpty'), 'warn'); return; }
      try {
        await api.broadcastText(text);
        $('inputBox').value = '';
        updateSendBtn();
        toast(t('chat.broadcasted'), 'success');
      } catch (err) { toast(t('chat.broadcastFail', { err: err.message }), 'error'); }
    });

    $('clearBtn').addEventListener('click', async () => {
      if (!state.activePeerId) return;
      await api.clearHistory(state.activePeerId);
      state.messages = [];
      renderMessages(false);
      const conv = state.conversations.find((c) => c.peer_id === state.activePeerId);
      if (conv) { conv.last_message = ''; conv.unread = 0; }
      renderSidebar();
      toast(t('chat.historyCleared'), 'success');
    });

    $('messages').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'open-local') {
        if (!btn.dataset.path) { toast(t('chat.noPath'), 'warn'); return; }
        const r = await api.openPath(btn.dataset.path);
        if (r && r !== 'ok') toast(t('chat.openFailed', { err: r }), 'error');
        return;
      }
      if (action === 'download') {
        const key = progressKey(btn.dataset.packet, btn.dataset.file);
        state.fileProgress.set(key, { received: 0, total: Number(btn.dataset.size) || 0, done: false });
        renderMessages(true); // 立即切换成进度视图
        try {
          await api.downloadFile({
            peerId: btn.dataset.peer,
            packetNo: Number(btn.dataset.packet) || btn.dataset.packet,
            fileId: btn.dataset.file,
            name: btn.dataset.name,
            size: Number(btn.dataset.size) || 0,
            messageId: Number(btn.dataset.row),
          });
        } catch (err) {
          toast(t('sidebar.downloadFail', { err: err.message }), 'error');
          state.fileProgress.delete(key);
          renderMessages(true);
        }
      }
    });

    $('groupEditBtn').addEventListener('click', () => {
      const gid = groupIdOf(state.activePeerId);
      if (gid) openGroupModal(gid);
    });
    $('groupModalClose').addEventListener('click', closeGroupModal);
    $('groupCancelBtn').addEventListener('click', closeGroupModal);
    $('groupModal').addEventListener('click', (e) => { if (e.target === $('groupModal')) closeGroupModal(); });
    $('groupSaveBtn').addEventListener('click', saveGroup);
    $('groupDeleteBtn').addEventListener('click', removeGroup);
    $('groupLeaveBtn').addEventListener('click', leaveCurrentGroup);
    $('feiqGroupModalClose').addEventListener('click', closeFeiqGroupModal);
    $('feiqGroupCancelBtn').addEventListener('click', closeFeiqGroupModal);
    $('feiqGroupModal').addEventListener('click', (e) => { if (e.target === $('feiqGroupModal')) closeFeiqGroupModal(); });
    $('feiqGroupJoinBtn').addEventListener('click', joinFeiqGroupFromModal);
    $('feiqGroupIdInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinFeiqGroupFromModal(); });
    $('groupMemberPicker').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-member]');
      if (!cb || !state.groupDraft) return;
      if (cb.checked) state.groupDraft.memberIds.add(cb.dataset.member);
      else state.groupDraft.memberIds.delete(cb.dataset.member);
    });

    $('cfgLocale').addEventListener('change', async (e) => {
      try { await api.setLocale(e.target.value); }
      catch (err) { toast(t('settings.saveFail', { err: err.message }), 'error'); }
    });
    $('settingsClose').addEventListener('click', closeSettings);
    $('settingsCancel').addEventListener('click', closeSettings);
    $('settingsSave').addEventListener('click', saveSettings);
    $('settingsModal').addEventListener('click', (e) => { if (e.target === $('settingsModal')) closeSettings(); });
    $('cfgNickname').addEventListener('input', renderAvatarPreview);
    $('cfgPickAvatar').addEventListener('click', () => $('cfgAvatarInput').click());
    $('cfgResetAvatar').addEventListener('click', () => {
      const list = state.builtinAvatars;
      if (list.length) state.avatarDraft = list[Math.floor(Math.random() * list.length)].dataUrl;
      renderAvatarPreview();
      renderAvatarGrid();
    });
    $('avatarGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-avatar-id]');
      if (!btn) return;
      const hit = state.builtinAvatars.find((a) => a.id === btn.dataset.avatarId);
      if (!hit) return;
      state.avatarDraft = hit.dataUrl;
      renderAvatarPreview();
      renderAvatarGrid();
    });
    $('cfgAvatarInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        state.avatarDraft = await fileToAvatar(file);
        renderAvatarPreview();
      } catch (err) { toast(err.message, 'error'); }
      e.target.value = '';
    });
    $('cfgPickDir').addEventListener('click', async () => {
      const dir = await api.pickDir();
      if (dir) $('cfgDownloadDir').value = dir;
    });
    $('cfgOpenDataDir').addEventListener('click', () => api.openDataDir());
    $('cfgHotkeyRecord').addEventListener('click', startRecordHotkey);
    $('cfgHotkey').addEventListener('keydown', async (e) => {
      if (!state.recordingHotkey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { await stopRecordHotkey(false); return; }
      const combo = keyEventToHotkey(e);
      if (!combo) {
        $('cfgHotkeyStatus').textContent = t('settings.recordNeedKey');
        return;
      }
      $('cfgHotkey').value = combo;
      await stopRecordHotkey(true);
      await applyHotkey(combo);
    });
    $('cfgHotkeyReset').addEventListener('click', async () => {
      if (state.recordingHotkey) await stopRecordHotkey(false);
      $('cfgHotkey').value = DEFAULT_HOTKEY;
      await applyHotkey(DEFAULT_HOTKEY);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || state.recordingHotkey) return;
      if (!$('groupModal').classList.contains('hidden')) { closeGroupModal(); return; }
      closeSettings();
    });
  }

  async function doRefresh() {
    try { await api.refreshPeers(); toast(t('status.rescanned'), 'info'); }
    catch (err) { toast(err.message, 'error'); }
  }

  // ---------- 启动 ----------
  /** 语言变化后刷新动态文案（静态节点由 i18n.js 处理） */
  function applyLocale() {
    const appName = t('app.title');
    $('emptyHint').innerHTML = t('app.emptyHint', { hotkey: state.activeHotkey || DEFAULT_HOTKEY });
    $('avatarNote').innerHTML = t('settings.avatarNote');
    $('groupOpenLabel').textContent = t('group.open', { app: appName });
    $('groupOpenNote').textContent = t('group.openNote');
    $('groupInviteLabel').textContent = t('group.inviteOthers');
    $('groupInviteNote').textContent = t('group.inviteNote');
    renderLocaleSelect();
    if (!$('settingsModal').classList.contains('hidden')) fillSettings();
    renderAll();
    if (state.activePeerId) renderMessages(true);
  }

  function renderLocaleSelect() {
    const sel = $('cfgLocale');
    if (!sel) return;
    sel.innerHTML = I18n.getLocales().map((l) =>
      `<option value="${escapeHtml(l.code)}"${l.code === I18n.getLocale() ? ' selected' : ''}>${escapeHtml(l.name)}</option>`).join('');
  }

  async function init() {
    if (!api) { document.body.innerHTML = `<p style="padding:30px">${t('status.apiMissing')}</p>`; return; }
    // 先拉语言包，避免首屏闪中文
    try { I18n.setBundle(await api.i18nInfo()); } catch (_) { /* 用默认语言继续 */ }
    I18n.onChange(() => applyLocale());
    api.onEvent(handleEvent);
    bindUI();
    try {
      const boot = await api.bootstrap();
      state.config = boot.config || {};
      state.peers = (boot.peers || []).map(normalizePeer);
      state.groups = boot.groups || [];
      state.conversations = boot.conversations || [];
      state.stats = boot.stats || {};
      state.systemUser = boot.systemUser || '';
      state.builtinAvatars = boot.avatars || api.avatars || [];
      renderAll();
      updateSendBtn();
      $('hintText').textContent = t('status.noIp');
      if ((boot.localIps || []).length) $('hintText').textContent = boot.localIps.join(' / ');
      applyLocale();
      await api.rendererReady(); // 补发初始化期间的缓存事件
    } catch (err) {
      toast(t('status.initFail', { err: err.message }), 'error');
      $('statusBar').textContent = t('status.initError');
    }
  }

  init().catch((err) => {
    console.error('[QZTIM] UI initialization failed', err);
    const bar = document.getElementById('statusBar');
    if (bar) bar.textContent = t('status.initException', { err: err.message });
    const wrap = document.getElementById('toastWrap');
    if (wrap) {
      const el = document.createElement('div');
      el.className = 'toast error';
      el.textContent = t('status.uiException', { err: err.message });
      wrap.appendChild(el);
    }
  });
})();
