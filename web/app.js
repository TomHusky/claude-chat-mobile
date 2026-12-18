// ClaudeCopilot 移动端：SSH 连接、项目与会话列表、远端 claude 进程管理、路由。对话与弹层见 chat.js。
'use strict';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LOGO = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><g stroke-width="2.2" stroke-linecap="round"><line x1="16" y1="12" x2="23" y2="12" stroke="#e74c3c"/><line x1="15.46" y1="14" x2="21.53" y2="17.5" stroke="#e67e22"/><line x1="14" y1="15.46" x2="17.5" y2="21.53" stroke="#f1c40f"/><line x1="12" y1="16" x2="12" y2="23" stroke="#2ecc71"/><line x1="10" y1="15.46" x2="6.5" y2="21.53" stroke="#27ae60"/><line x1="8.54" y1="14" x2="2.47" y2="17.5" stroke="#1abc9c"/><line x1="8" y1="12" x2="1" y2="12" stroke="#00bcd4"/><line x1="8.54" y1="10" x2="2.47" y2="6.5" stroke="#3498db"/><line x1="10" y1="8.54" x2="6.5" y2="2.47" stroke="#5b6cf0"/><line x1="12" y1="8" x2="12" y2="1" stroke="#8e44ad"/><line x1="14" y1="8.54" x2="17.5" y2="2.47" stroke="#c0399b"/><line x1="15.46" y1="10" x2="21.53" y2="6.5" stroke="#e84393"/></g></svg>';
$('#logo-big').innerHTML = LOGO.replace('width="22" height="22"', 'width="28" height="28"');

const IC = {
  check: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  x: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  chev: '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  bigCheck: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  close: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  term: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 17 6-6-6-6"/><path d="M12 19h8"/></svg>',
  pen: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  ask: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14"/><path d="M12 17h.01"/></svg>',
  sun: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  bubble: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  alert: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.5"/></svg>',
  folder: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  stop: '<span style="width:10px;height:10px;border-radius:2px;background:currentColor;display:block"></span>',
  up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>',
};

// 模型与权限模式：和 ClaudeCopilot 插件里的列表一致
const MODELS = [
  { id: '', label: '默认模型', short: '默认模型', desc: '使用 CLI 默认模型' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', short: 'Fable 5.2', desc: '深度推理与长程任务', versions: [['claude-fable-5-2', 'Fable 5.2', ''], ['fable', 'Fable 默认', ''], ['claude-fable-5', 'Fable 5', '2026-06']] },
  { id: 'opus', label: 'Claude Opus 5.5', short: 'Opus 5.5', desc: '长程编码 · 企业级任务', versions: [['opus', 'Opus 5.5', ''], ['claude-opus-5', 'Opus 5', '2026-07'], ['claude-opus-4-8', 'Opus 4.8', '2026-05'], ['claude-opus-4-7', 'Opus 4.7', '2026-04'], ['claude-opus-4-6', 'Opus 4.6', '2026-02'], ['claude-opus-4-5', 'Opus 4.5', '2025-11']] },
  { id: 'sonnet', label: 'Claude Sonnet 5', short: 'Sonnet 5', desc: '均衡 · 日常编码', versions: [['sonnet', 'Sonnet 5', ''], ['claude-sonnet-4-6', 'Sonnet 4.6', '2026-02'], ['claude-sonnet-4-5', 'Sonnet 4.5', '2025-09']] },
  { id: 'haiku', label: 'Claude Haiku 4.5', short: 'Haiku 4.5', desc: '最快 · 轻量任务' },
];
const MODES = [
  { id: 'default', title: '发送前确认', desc: '每次编辑或执行命令前请求你确认' },
  { id: 'acceptEdits', title: '自动编辑', desc: '直接编辑文件，执行命令仍需确认' },
  { id: 'plan', title: '规划模式', desc: '先探索代码并给出方案，再开始编辑' },
  { id: 'auto', title: 'Auto 模式', desc: '自动为每个任务选择合适的权限' },
  { id: 'bypassPermissions', title: '绕过权限', desc: '跳过所有权限检查（危险）', danger: true },
];
const modelFamily = (id) => MODELS.find((m) => m.id === id || (m.versions || []).some((v) => v[0] === id));
const modelName = (id) => {
  const f = modelFamily(id ?? '');
  if (!f) return id;
  const v = (f.versions || []).find((x) => x[0] === id);
  return v ? v[1] : f.short;
};
const modeName = (id) => MODES.find((m) => m.id === id)?.title ?? id;

// ------------------------------------------------------------------ 本地保存的设置
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const save = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let ssh = load('ccm.ssh', null); // { host, port, user, password, privateKey, passphrase, claudePath }
const prefs = Object.assign({ model: '', permissionMode: 'default', project: '', theme: 'dark' }, load('ccm.prefs', {}));
const savePrefs = () => save('ccm.prefs', prefs);

// ------------------------------------------------------------------ 主题：深色 / 浅色（纸张）
function applyTheme() {
  const light = prefs.theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]').content = light ? '#f5f0e4' : '#111214';
  $('#theme-btn').innerHTML = light ? IC.moon : IC.sun;
  $('#theme-btn').setAttribute('aria-label', light ? '切换到深色' : '切换到浅色');
  try { window.CCMUi?.setTheme(light); } catch {} // APP 里同步系统栏图标和底色
}
$('#theme-btn').addEventListener('click', () => {
  prefs.theme = prefs.theme === 'light' ? 'dark' : 'light';
  savePrefs();
  applyTheme();
});
applyTheme();

// 对话页和列表页共用的会话状态
let state = null; // { host, project, model, permissionMode, sessions: [{id,title,updatedAt,status,waiting}] }
let projects = [];
let home = '';
let online = false;
let connecting = null;

// ------------------------------------------------------------------ 连接
// 首次填写 SSH 连接时的默认值
const DEFAULTS = { host: '192.168.2.188', port: 22, user: 'luowenjie', claudePath: '/Users/luowenjie/.local/bin/claude' };

function fillForm() {
  const s = ssh || {};
  $('#ssh-review').hidden = !s.needsReview;
  $('#f-host').value = s.host || DEFAULTS.host;
  $('#f-port').value = s.port || DEFAULTS.port;
  $('#f-user').value = s.user || DEFAULTS.user;
  $('#f-pass').value = '';
  $('#f-key').value = s.privateKey || '';
  $('#f-claude').value = s.claudePath || DEFAULTS.claudePath;
  $('#key-box').hidden = !s.privateKey;
  $('#f-hop').value = s.hop || '';
  $('#hop-box').hidden = !s.hop;
}
$('#toggle-key').addEventListener('click', () => { $('#key-box').hidden = !$('#key-box').hidden; });
$('#toggle-hop').addEventListener('click', () => { $('#hop-box').hidden = !$('#hop-box').hidden; });

$('#connect-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#connect-err');
  errEl.textContent = '';
  const host = $('#f-host').value.trim();
  const user = $('#f-user').value.trim();
  const password = $('#f-pass').value;
  const privateKey = $('#f-key').value.trim();
  if (!host) { errEl.textContent = '请填写主机地址'; return; }
  if (!user) { errEl.textContent = '请填写用户名'; return; }
  const port = Number($('#f-port').value) || 22;
  const sameHost = ssh && ssh.host === host && ssh.user === user && (ssh.port || 22) === port;
  const keepPass = sameHost ? ssh.password : '';
  if (!password && !privateKey && !keepPass) { errEl.textContent = '请填写密码，或者使用私钥'; return; }
  const hop = $('#hop-box').hidden ? '' : $('#f-hop').value.trim();
  if (hop) { try { parseHop(hop); } catch (err) { errEl.textContent = err.message; return; } }
  const next = {
    host,
    port,
    user,
    password: password || keepPass || '',
    privateKey,
    passphrase: privateKey ? password || (sameHost && privateKey === ssh.privateKey ? ssh.passphrase : '') : '',
    claudePath: $('#f-claude').value.trim() || DEFAULTS.claudePath,
    hop,
  };
  const btn = $('#connect-btn');
  btn.disabled = true;
  btn.textContent = '连接中…';
  try {
    try {
      await connect(next);
    } catch (err) {
      // 服务器重装后指纹会变；也可能是被冒充，所以必须让人确认
      if (!/指纹/.test(err.message) || !confirm(`${err.message}。\n\n如果确认是自己的机器重装或换了系统，可以信任新的指纹继续连接。要信任吗？`)) throw err;
      await Native.forgetHost(next.host, next.port);
      await connect(next);
    }
    ssh = next;
    save('ccm.ssh', ssh);
    paintConn();
    go('#home', true);
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = '连接';
  }
});

async function connect(cfg) {
  if (connecting) return connecting;
  connecting = (async () => {
    try {
      HOP = cfg.hop ? parseHop(cfg.hop) : null;
      const { hostKey } = await Native.connect(cfg);
      online = true;
      if (HOP) await checkHop(cfg);
      // 检查远端有没有 claude
      const probe = await Native.exec(loginCmd('', ['/bin/sh', '-c', `command -v ${q(cfg.claudePath || 'claude')} || echo @@NOCLAUDE`]));
      if (probe.code || /@@NOCLAUDE/.test(probe.stdout)) {
        throw new Error(`已登录，但远端找不到 ${cfg.claudePath || 'claude'} 命令。请在远端安装 Claude Code，或在「claude 路径」里填完整路径`);
      }
      const r = await Remote.projects();
      projects = r.projects;
      home = r.home;
      if (!prefs.project || (HOP && projects.length === 1 && !projects.some(p => p.cwd === prefs.project))) prefs.project = projects[0]?.cwd || home;
      savePrefs();
      reader = new SessionReader(cfg, hostKey);
      sessionsCache = [];
      state = { host: cfg.host, project: prefs.project, model: prefs.model, permissionMode: prefs.permissionMode, sessions: [] };
      paintConn();
      await refreshSessions();
    } catch (err) {
      online = false;
      Native.disconnect();
      throw err;
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

// 先单独试一下中转，失败时给出看得懂的原因（不然后面每一步都会莫名其妙地失败）
async function checkHop(cfg) {
  const r = await Native.exec(shScript('echo @@HOPOK'));
  if (/@@HOPOK/.test(r.stdout)) return;
  const err = (r.stderr || '').trim().split('\n').filter(Boolean).pop() || `ssh 退出码 ${r.code}`;
  const why = /Host key verification failed|No .* host key is known/i.test(err) ? '电脑还不认识那台机器的主机指纹，请先在电脑终端里用这条 ssh 命令登录一次'
    : /Permission denied/i.test(err) ? '那台机器拒绝了登录，请确认这条命令在电脑终端里不用输密码就能登录'
    : /Connection refused|timed out|No route|Could not resolve/i.test(err) ? '电脑连不上那台机器，确认它已开机、端口没变'
    : /not accessible|No such file/i.test(err) ? '电脑上找不到命令里的私钥或 known_hosts 文件'
    : '';
  throw new Error(`已登录 ${cfg.host}，但从它再连 ${hopLabel(HOP)} 失败${why ? '：' + why : ''}。\n（${err}）`);
}

let retryTimer = null;
Native.onDisconnect = (why) => {
  if (!state) return;
  reader = null;
  online = false;
  paintConn();
  for (const p of procs.values()) p.kill();
  procs.clear();
  clearTimeout(retryTimer);
  retryTimer = setTimeout(reconnect, 3000);
  if (why) toast('与远端的连接断开了，正在重连…', true);
};
async function reconnect() {
  if (online || !ssh || ssh.needsReview) return;
  try {
    await connect(ssh);
    if (cur && cur.sid) loadSession(cur.sid, true);
  } catch {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(reconnect, 5000);
  }
}

function logout() {
  clearTimeout(retryTimer);
  for (const p of procs.values()) p.kill();
  procs.clear();
  Native.disconnect();
  reader = null;
  readingCache.clear();
  sessionsCache = [];
  online = false;
  state = null;
  cur = null;
  if (ssh) { ssh = { ...ssh, password: '', passphrase: '' }; save('ccm.ssh', ssh); }
  fillForm();
  go('#connect', true);
}
$('#disconnect-btn').addEventListener('click', () => {
  if (!confirm('断开连接？正在运行的会话会停止，之后需要重新输入密码。')) return;
  logout();
});

function paintConn() {
  syncStatus();
  const label = ssh ? `${ssh.user}@${ssh.host}${ssh.hop && HOP ? ' → ' + hopLabel(HOP) : ''}` : '远端';
  $('#conn-dot').classList.toggle('off', !online);
  $('#conn-text').textContent = online ? label : `${label} · 重连中…`;
  $('#chat-banner').hidden = online;
  $('#chat-banner').textContent = '与远端的连接中断，正在重连…';
}

// ------------------------------------------------------------------ 会话列表与进程
const procs = new Map(); // sessionId → ClaudeProc（本 APP 在远端启动的 claude）
const MAX_PROCS = 4;
let sessionsCache = [];
let reader = null;
let listRequest = 0;

async function refreshSessions() {
  if (!online || !state || !reader) return;
  const current = reader;
  const cwd = prefs.project;
  const request = ++listRequest;
  const key = current.key(cwd, null);
  const cached = readingCache.get(key);
  if (cached && !sessionsCache.length) {
    sessionsCache = cached.rows.map(row => row.data);
    rebuildState();
  }
  try {
    const page = await current.read(cwd, null, cached);
    if (current !== reader || request !== listRequest || prefs.project !== cwd) return;
    sessionsCache = page.rows.map(row => row.data);
    readingCache.put(key, page);
    rebuildState();
  } catch (err) {
    if (current !== reader || request !== listRequest) return;
    toast('读取会话列表失败：' + err.message, true);
    rebuildState();
  }
}
function rebuildState() {
  if (!state) return;
  const list = sessionsCache.map((s) => ({ ...s }));
  // 刚新建、还没写进 transcript 的会话也要显示
  for (const [sid, p] of procs) {
    if (p.opts.cwd === prefs.project && !list.some((s) => s.id === sid)) list.unshift({ id: sid, title: p.title || '新会话', updatedAt: p.lastUsed });
  }
  for (const s of list) {
    const p = procs.get(s.id);
    s.status = p?.pending ? 'waiting' : p?.busy ? 'running' : 'idle';
    if (p?.pending) s.waiting = describeAsk(p.pending);
  }
  state = { host: ssh?.host || '', project: prefs.project, model: prefs.model, permissionMode: prefs.permissionMode, sessions: list };
  syncStatus();
  paintHome();
  paintChatMeta();
}
let rebuildTimer = null;
const touch = () => { if (!rebuildTimer) rebuildTimer = setTimeout(() => { rebuildTimer = null; rebuildState(); }, 200); };

function describeAsk(p) {
  const i = p.input || {};
  if (p.toolName === 'AskUserQuestion') return `回答问题：${(i.questions?.[0]?.question || '').slice(0, 60)}`;
  const raw = typeof i.command === 'string' ? i.command : typeof i.file_path === 'string' ? String(i.file_path).split('/').pop() : typeof i.url === 'string' ? i.url : '';
  return `${p.displayName || p.toolName}${raw ? '：' + raw.replace(/\s+/g, ' ').slice(0, 80) : ''}`;
}

/** 拿到（必要时启动）某个会话的远端 claude 进程。 */
async function procFor(sid, isNew, firstText) {
  let p = procs.get(sid);
  if (p && !p.exited) { p.lastUsed = Date.now(); return p; }
  // 超出上限：结束最久没用、且空闲的那个
  if (procs.size >= MAX_PROCS) {
    const idle = [...procs.values()].filter((x) => !x.busy && !x.pending).sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if (idle) { idle.kill(); procs.delete(idle.sessionId); }
  }
  p = new ClaudeProc({
    cwd: prefs.project,
    sessionId: sid,
    resume: !isNew,
    model: prefs.model,
    permissionMode: prefs.permissionMode,
    claudePath: ssh?.claudePath,
    onEvent: onProcEvent,
  });
  if (isNew && firstText) p.title = firstText.replace(/\s+/g, ' ').slice(0, 60);
  procs.set(sid, p);
  touch();
  try {
    await p.start();
  } catch (err) {
    procs.delete(sid);
    touch();
    throw err;
  }
  return p;
}
function onProcEvent(p, e) {
  if (e.kind === 'exit') { if (procs.get(p.sessionId) === p) procs.delete(p.sessionId); touch(); return; }
  if (procs.get(p.sessionId) !== p) return;
  alertInBackground(p, e);
  onSessionEvent(p.sessionId, e);
  if (e.kind === 'busy' || e.kind === 'permission_request' || e.kind === 'permission_resolved') touch();
  if (e.kind === 'result') setTimeout(refreshSessions, 800); // 新会话的标题、时间
}

// ------------------------------------------------------------------ APP 在后台：常驻通知文字 + 提醒
const Ui = window.CCMUi || null;
const titleOf = (sid) => state?.sessions?.find((s) => s.id === sid)?.title || procs.get(sid)?.title || '会话';
function alertInBackground(p, e) {
  if (!Ui) return;
  const sid = p.sessionId;
  try {
    if (e.kind === 'permission_request') Ui.notify(sid, `等你授权 · ${titleOf(sid)}`, describeAsk(e));
    else if (e.kind === 'permission_resolved') Ui.clearNotify(sid);
    else if (e.kind === 'result' && document.hidden) Ui.notify(sid, `回复完成 · ${titleOf(sid)}`, e.isError ? '这一轮出错了，点开查看' : '点开查看回复');
  } catch {}
}
let lastStatus = '';
function syncStatus() {
  if (!Ui || !ssh) return;
  const label = `${ssh.user}@${ssh.host}`;
  const list = [...procs.values()];
  const waiting = list.filter((p) => p.pending).length;
  const running = list.filter((p) => p.busy && !p.pending).length;
  const text = !online ? `连接中断，正在重连 ${label}…`
    : [`已连接 ${label}`, running ? `${running} 个会话回复中` : '', waiting ? `${waiting} 个等你授权` : ''].filter(Boolean).join(' · ');
  if (text === lastStatus) return;
  lastStatus = text;
  try { Ui.setStatus(text); } catch {}
}
// 回到前台：只清掉当前会话的提醒。连接是否还在交给原生层的心跳判断——
// 以前在这里限时 6 秒探测、超时就判断线，熄屏后网络恢复慢时会把好好的连接（和正在回复的 claude）一起断掉。
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !online || !ssh) return;
  if (cur?.sid) try { Ui?.clearNotify(cur.sid); } catch {}
});

function sessRow(s) {
  const av = s.status === 'running' ? `<span class="av running">${IC.term}<span class="ring"></span></span>`
    : s.status === 'waiting' ? `<span class="av waiting">${IC.alert}</span>`
    : `<span class="av">${IC.bubble}</span>`;
  const pv = s.status === 'waiting' ? `等你允许：${s.waiting}` : s.preview || (s.status === 'running' ? '正在回复…' : '');
  const pill = s.status === 'waiting' ? '<span class="pill waiting">等你授权</span>' : s.status === 'running' ? '<span class="pill running">回复中</span>' : '';
  return `<a class="card" href="#chat/${encodeURIComponent(s.id)}">${av}<span class="grow"><span class="t"><span class="name ellipsis">${esc(s.title || '新对话')}</span><span class="when">${esc(when(s.updatedAt))}</span></span>${pv ? `<span class="pv">${esc(pv)}</span>` : ''}${pill}</span></a>`;
}
/** 列表分组：进行中（回复中 / 等授权）置顶，其余按今天 / 昨天 / 更早。 */
function sessGroup(s) {
  if (s.status !== 'idle') return '进行中';
  const d = new Date(s.updatedAt);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (d >= today) return '今天';
  if (d >= today - 86400000) return '昨天';
  return '更早';
}
function when(ms) {
  const d = new Date(ms);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
const shortPath = (p) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p) || '~';
const projectName = (p) => (p && p !== home ? p.split('/').filter(Boolean).pop() : '主目录');

function paintHome() {
  paintConn();
  if (!state) { $('#home-body').innerHTML = '<div class="empty">正在连接…</div>'; return; }
  const all = state.sessions || [];
  $('#home-project').textContent = projectName(state.project);
  $('#home-path').textContent = `${shortPath(state.project)} · ${all.length} 个会话`;
  const kw = $('#search').value.trim().toLowerCase();
  const list = kw ? all.filter((s) => `${s.title} ${s.preview || ''}`.toLowerCase().includes(kw)) : all;
  const order = ['进行中', '今天', '昨天', '更早'];
  const groups = new Map(order.map((g) => [g, []]));
  for (const s of list) groups.get(sessGroup(s)).push(s);
  // 进行中里等授权的排前面
  groups.get('进行中').sort((a, b) => (a.status === 'waiting' ? 0 : 1) - (b.status === 'waiting' ? 0 : 1));
  let html = '';
  for (const [g, items] of groups) if (items.length) html += `<div class="grp">${g}</div>${items.map(sessRow).join('')}`;
  if (!all.length) html += '<div class="empty">这个目录还没有会话<br>点右下角「新会话」开始</div>';
  else if (!list.length) html += '<div class="empty">没有匹配的会话</div>';
  html += '<div style="height:96px"></div>';
  $('#home-body').innerHTML = html;
}
$('#search').addEventListener('input', () => paintHome());
$('#refresh-btn').addEventListener('click', () => { refreshSessions(); toast('已刷新'); });

// ------------------------------------------------------------------ 切换项目（工作目录）
$('#project-btn').addEventListener('click', openProjects);
function openProjects() {
  const rows = projects.map((p) => optRow(`data-project="${esc(p.cwd)}"`, p.cwd === prefs.project, projectName(p.cwd), `${shortPath(p.cwd)} · ${p.count} 个会话`)).join('');
  openSheet('project', sheetHead('切换项目') +
    '<div class="sub" style="margin-top:-8px;font-size:13px">claude 会在所选目录里运行</div>' +
    (rows ? `<div class="opts" role="radiogroup">${rows}</div>` : '') +
    `<div style="display:flex;gap:8px"><input class="q-input" id="custom-dir" placeholder="其他目录，例如 ~/work/app" autocapitalize="off" spellcheck="false" style="flex:1;min-width:0;width:auto"><button class="btn" style="width:72px;height:46px;flex-shrink:0" data-act="custom-dir">打开</button></div>`);
}
async function switchProject(dir) {
  let cwd = dir.trim();
  if (!cwd) return;
  if (cwd === '~' || cwd.startsWith('~/')) cwd = home + cwd.slice(1);
  const r = await Native.exec(shScript('cd "$1" 2>/dev/null && pwd || echo @@NODIR', cwd));
  if (r.code || /@@NODIR/.test(r.stdout)) { toast('远端没有这个目录', true); return; }
  prefs.project = r.stdout.trim().split('\n').pop();
  savePrefs();
  closeSheet();
  sessionsCache = [];
  cur = null;
  rebuildState();
  await refreshSessions();
}

// ------------------------------------------------------------------ 路由：#home、#chat/<会话 id>、#chat/new
function go(hash, replace) {
  if (replace) history.replaceState(null, '', hash);
  else location.hash = hash;
  route();
}
function route() {
  closeSheet();
  if (!ssh || !state) { show('connect'); return; }
  const h = location.hash || '#home';
  const m = /^#chat\/(.+)$/.exec(h);
  if (m) {
    const entering = !$('#chat').classList.contains('on');
    show('chat');
    const sid = decodeURIComponent(m[1]);
    if (sid === 'new') openNew();
    else if (!cur || cur.sid !== sid || (entering && !cur.busy && !cur.pending)) loadSession(sid);
    else if (cur.pending) openAsk(cur.pending);
    return;
  }
  show('home');
  paintHome();
}
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
}
addEventListener('hashchange', route);

// ------------------------------------------------------------------ 提示条
let toastTimer = null;
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', !!isErr);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isErr ? 4500 : 2200);
}

// 旧共享模式会忽略跳板和 CLI 路径。保留 SSH 参数，确认连接成功后由新配置替换。
async function boot() {
  if (ssh && typeof ssh === 'object' && 'followCode' in ssh) {
    if (ssh.followCode) ssh.needsReview = true;
    delete ssh.followCode;
    save('ccm.ssh', ssh);
  }
  save('ccm.prefs.code', null);
  fillForm();
  if (ssh && !ssh.needsReview && (ssh.password || ssh.privateKey)) {
    show('home');
    $('#home-body').innerHTML = '<div class="empty">正在连接…</div>';
    try {
      await connect(ssh);
    } catch (err) {
      $('#connect-err').textContent = err.message;
    }
  }
  route();
}
