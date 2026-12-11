// ClaudeCopilot 移动端：对话（历史 + 实时事件）、输入框、底部弹层（模型 / 权限模式 / 授权 / 提问）。
'use strict';

// ------------------------------------------------------------------ 数据模型
// turn = { user, parts: [{t:'think'|'tool'|'text', ...}], done, stopped, durMs, open, error, status, divider, el }
let cur = null; // { sid, title, turns, busy, pending, omitted, ctxPct, queue }
const newTurn = (user) => ({ user, parts: [], done: false, startedAt: Date.now() });

function turnsFromHistory(items, busy) {
  const turns = [];
  let t = null;
  for (const it of items) {
    if (it.type === 'user') {
      t = newTurn(it.text + (it.images && it.images.length ? `  [图片 ×${it.images.length}]` : ''));
      turns.push(t);
      continue;
    }
    if (it.type === 'compaction') { turns.push({ divider: '上下文已压缩', parts: [], done: true }); t = null; continue; }
    if (!t) { t = newTurn(null); turns.push(t); }
    if (it.type === 'assistant_text') t.parts.push({ t: 'text', text: it.text });
    else if (it.type === 'thinking') t.parts.push({ t: 'think', text: it.text, secs: it.secs });
    else if (it.type === 'tool') t.parts.push({ t: 'tool', id: it.toolId, name: it.name, label: it.displayName, input: it.input || {}, result: it.result, err: it.isError, done: it.result !== undefined || it.permission === 'deny' });
    else if (it.type === 'turn_duration') t.durMs = it.durationMs;
  }
  for (const x of turns) x.done = true;
  const last = turns[turns.length - 1];
  if (busy && last && !last.divider) last.done = false;
  return turns;
}

async function loadSession(sid, quiet) {
  const keep = cur && cur.sid === sid ? cur : null;
  cur = {
    sid,
    title: keep?.title || state?.sessions?.find((s) => s.id === sid)?.title || '',
    turns: keep?.turns || [],
    busy: !!keep?.busy,
    pending: keep?.pending || null,
    omitted: keep?.omitted || 0,
    ctxPct: keep?.ctxPct,
    queue: keep?.queue || [],
    anchor: keep?.anchor || null,
  };
  paintChatMeta();
  if (!keep) $('#msgs').innerHTML = '<div class="empty">正在加载…</div>';
  try {
    const p = procs.get(sid);
    const snap = await Remote.history(prefs.project, sid);
    if (!cur || cur.sid !== sid) return;
    if (!snap && !p) { $('#msgs').innerHTML = '<div class="empty">这个会话不在当前项目里</div>'; return; }
    // 正在回复的会话：已经画在页面上的这一轮比磁盘上的新，别用历史覆盖它
    if (keep && p && p.busy) { renderAll(true); if (cur.pending) openAsk(cur.pending); return; }
    cur.turns = turnsFromHistory(snap ? snap.items : [], !!(p && p.busy));
    cur.busy = !!(p && p.busy);
    cur.omitted = snap ? snap.omittedTurns : 0;
    cur.pending = (p && p.pending) || null;
    paintChatMeta();
    renderAll(true);
    if (cur.pending && $('#chat').classList.contains('on')) openAsk(cur.pending);
    else if (sheetKind === 'ask') closeSheet();
  } catch (err) {
    if (!quiet) $('#msgs').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function openNew() {
  cur = { sid: null, title: '新会话', turns: [], busy: false, pending: null, omitted: 0, queue: [] };
  paintChatMeta();
  $('#msgs').innerHTML = `<div class="empty">在 ${esc(shortPath(prefs.project))} 里开始新会话</div>`;
}

function lastTurn() {
  let t = cur.turns[cur.turns.length - 1];
  if (!t || t.divider || t.done) {
    t = newTurn(null);
    cur.turns.push(t);
    renderAll();
  }
  return t;
}
function lastPart(t, type) {
  const p = t.parts[t.parts.length - 1];
  if (p && p.t === type) return p;
  const np = type === 'text' ? { t: 'text', text: '' } : { t: 'think', text: '', startedAt: Date.now() };
  t.parts.push(np);
  return np;
}
function closeThinking(t) {
  for (const p of t.parts) if (p.t === 'think' && p.startedAt && p.secs == null) p.secs = Math.max(1, Math.round((Date.now() - p.startedAt) / 1000));
}
function finishTurn(stopped) {
  const t = cur.turns[cur.turns.length - 1];
  if (!t || t.divider || t.done) return;
  closeThinking(t);
  t.done = true;
  if (stopped) t.stopped = true;
  if (t.durMs == null && t.startedAt) t.durMs = Date.now() - t.startedAt;
  for (const p of t.parts) if (p.t === 'tool' && !p.done) { p.done = true; p.cancelled = true; }
  t.status = '';
  mark(t);
}

// 插件转来的会话事件（和电脑上聊天面板收到的是同一份）
function onSessionEvent(sid, e) {
  if (!cur || cur.sid !== sid) return;
  let t;
  switch (e.kind) {
    case 'reload': // 电脑上还原 / 重载了历史
      if (!cur.busy) loadSession(sid, true);
      break;
    case 'user': {
      // 自己发的那条已经画上了，确认即可；电脑上发的才新开一轮
      const mine = cur.turns.find((x) => x.localPending && x.user === e.text);
      if (mine) { mine.localPending = false; mark(mine); }
      else { cur.turns.push(newTurn(e.text)); renderAll(); }
      break;
    }
    case 'busy':
      cur.busy = e.busy;
      if (e.busy) mark(lastTurn());
      else finishTurn(false);
      paintComposer();
      if (!e.busy) flushQueue();
      break;
    case 'status':
      t = lastTurn(); t.status = e.label; mark(t);
      break;
    case 'block_start':
      t = lastTurn(); t.status = '';
      if (e.blockType === 'text') t.parts.push({ t: 'text', text: '' });
      else if (e.blockType === 'thinking') t.parts.push({ t: 'think', text: '', startedAt: Date.now() });
      mark(t);
      break;
    case 'text_delta':
      t = lastTurn(); lastPart(t, 'text').text += e.text; mark(t);
      break;
    case 'text_snap':
      t = lastTurn(); lastPart(t, 'text').text = e.text; mark(t);
      break;
    case 'thinking_delta':
      t = lastTurn(); lastPart(t, 'think').text += e.text; mark(t);
      break;
    case 'tool_input': {
      t = lastTurn();
      const p = t.parts.find((x) => x.t === 'tool' && x.id === e.toolId);
      if (p) { p.input = e.input || {}; p.label = e.displayName || p.label; }
      else t.parts.push({ t: 'tool', id: e.toolId, name: e.name, label: e.displayName, input: e.input || {}, done: false });
      closeThinking(t);
      mark(t);
      break;
    }
    case 'tool_result':
      for (let i = cur.turns.length - 1; i >= 0; i--) {
        const p = cur.turns[i].parts.find((x) => x.t === 'tool' && x.id === e.toolUseId);
        if (p) { p.result = e.content; p.err = e.isError; p.done = true; mark(cur.turns[i]); break; }
      }
      break;
    case 'permission_request':
      cur.pending = e;
      if ($('#chat').classList.contains('on')) openAsk(e);
      break;
    case 'permission_resolved':
      if (cur.pending && cur.pending.requestId === e.requestId) {
        cur.pending = null;
        if (sheetKind === 'ask') closeSheet();
      }
      break;
    case 'result':
      t = cur.turns[cur.turns.length - 1];
      if (t && !t.divider) {
        if (e.durationMs) t.durMs = e.durationMs;
        if (e.isError) t.error = t.error || '这一轮出错了';
      }
      cur.busy = false;
      finishTurn(false);
      paintComposer();
      flushQueue();
      break;
    case 'error':
      t = cur.turns[cur.turns.length - 1];
      if (t && !t.divider && !t.done) { t.error = e.message; mark(t); }
      else toast(e.message, true);
      break;
    case 'notice':
      if (e.message) toast(e.message);
      break;
    case 'context':
      if (e.total && e.used > 0) { cur.ctxPct = Math.max(1, Math.round((e.used / e.total) * 100)); paintChatMeta(); }
      break;
    case 'compacting':
      toast('正在压缩上下文…');
      break;
    case 'compacted':
      cur.turns.push({ divider: '上下文已压缩', parts: [], done: true });
      renderAll();
      break;
    case 'rate_limit':
      if (e.level === 'exhausted') toast(`${e.limitLabel} 额度已用完${e.resetsAt ? '，' + new Date(e.resetsAt * 1000).toLocaleString() + ' 重置' : ''}`, true);
      break;
  }
}

// ------------------------------------------------------------------ 渲染（只重画有变化的那一轮）
const dirty = new Set();
let raf = 0;
function mark(t) {
  dirty.add(t);
  // 不用 requestAnimationFrame：页面不可见（APP 切后台）时它不触发，回来会看到过时的画面
  if (!raf) raf = setTimeout(flush, 30);
}
function flush() {
  raf = 0;
  if (!cur) { dirty.clear(); return; }
  const stick = nearBottom();
  for (const t of dirty) {
    if (!t.el || !t.el.isConnected) { dirty.clear(); renderAll(stick); return; }
    t.el.innerHTML = turnHtml(t);
  }
  dirty.clear();
  fitTail();
  if (stick) scrollBottom();
}
function renderAll(toBottom) {
  if (!cur) return;
  const box = $('#msgs');
  box.innerHTML = '';
  if (cur.omitted) box.insertAdjacentHTML('beforeend', `<div class="older">更早的 ${cur.omitted} 轮对话请在电脑上查看</div>`);
  if (!cur.turns.length) box.insertAdjacentHTML('beforeend', '<div class="empty">还没有消息</div>');
  for (const t of cur.turns) {
    const el = document.createElement('div');
    el.style.display = 'contents';
    el.innerHTML = turnHtml(t);
    t.el = el;
    box.appendChild(el);
  }
  box.insertAdjacentHTML('beforeend', '<div class="tail"></div>');
  fitTail();
  if (toBottom !== false) scrollBottom();
}
const scroller = () => $('#chat-scroll');
const nearBottom = () => { const s = scroller(); return s.scrollHeight - s.scrollTop - s.clientHeight < 120; };
const scrollBottom = () => { const s = scroller(); s.scrollTop = s.scrollHeight; };

// 刚发出的那条消息（cur.anchor）要能滚到屏幕顶部：在末尾垫一段占位，内容长过一屏后占位归零
function fitTail() {
  const tail = $('#msgs .tail');
  if (!tail) return;
  const me = cur?.anchor?.el?.isConnected && cur.anchor.el.querySelector('.me');
  if (!me) { tail.style.height = '0px'; return; }
  const sc = scroller();
  const top = me.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
  const contentEnd = tail.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
  tail.style.height = Math.max(0, sc.clientHeight - (contentEnd - top) - 16 - 12) + 'px';
}
scroller().addEventListener('scroll', () => {
  const s = scroller();
  $('#jump').hidden = s.scrollHeight - s.scrollTop - s.clientHeight < 240;
}, { passive: true });
$('#jump').addEventListener('click', () => scroller().scrollTo({ top: scroller().scrollHeight, behavior: 'smooth' }));
window.addEventListener('resize', () => { if (cur) { const stick = nearBottom(); fitTail(); if (stick) scrollBottom(); } });

function turnHtml(t) {
  if (t.divider) return `<div class="divider">${esc(t.divider)}</div>`;
  let h = '';
  if (t.user != null) h += `<div class="me${t.localPending ? ' pending' : ''}">${esc(t.user)}</div>`;
  const parts = t.parts;
  // 回答结果 = 最后一段文字（其后没有工具调用）；其余都是执行过程，结束后自动折叠
  const lp = parts[parts.length - 1];
  const replyIdx = lp && lp.t === 'text' ? parts.length - 1 : -1;
  const steps = parts.filter((p, i) => i !== replyIdx && !((p.t === 'text' || p.t === 'think') && !p.text.trim()));
  const live = !t.done;
  let body = '';
  if (steps.length || live) {
    let sum;
    if (live) {
      const lastTool = [...steps].reverse().find((p) => p.t === 'tool');
      const doing = t.status
        || (lastTool && !lastTool.done ? `${toolTitle(lastTool)}${toolArg(lastTool) ? ' · ' + toolArg(lastTool) : ''}`
          : (steps.length ? `第 ${steps.length + 1} 步` : '思考中'));
      sum = `<span class="spin" aria-hidden="true"></span><span class="lbl">执行中 · ${esc(doing)}</span>`;
    } else {
      const ic = t.stopped || t.error ? `<span class="no-ic">${IC.x}</span>` : `<span class="ok-ic">${IC.check}</span>`;
      const dur = t.durMs ? ` · 用时 ${fmtDur(t.durMs)}` : '';
      sum = `${ic}<span class="lbl">${t.stopped ? '已停止' : '已执行'} ${steps.length} 步${dur}</span>`;
    }
    const open = t.open ?? live;
    body += `<details class="steps" data-turn${open ? ' open' : ''}><summary>${sum}${IC.chev}</summary><div class="steps-body">${steps.map(stepHtml).join('')}</div></details>`;
  }
  if (replyIdx >= 0 && parts[replyIdx].text.trim()) body += `<div class="reply">${md(parts[replyIdx].text)}${live ? '<span class="caret"></span>' : ''}</div>`;
  if (t.error) body += `<div class="err-note">${esc(t.error)}</div>`;
  if (t.stopped) body += '<div class="stop-note">已手动停止</div>';
  if (body) h += `<div class="turn">${body}</div>`;
  return h;
}
function stepHtml(p) {
  if (p.t === 'think') return `<div class="step step-think">${p.secs ? `思考 ${p.secs}s · ` : ''}${esc(p.text.trim().slice(0, 600))}</div>`;
  if (p.t === 'text') return `<div class="step step-text">${md(p.text)}</div>`;
  const arg = toolArg(p);
  const badge = !p.done ? '<span class="spin" aria-hidden="true"></span>' : p.err ? `<span class="no-ic">${IC.x}</span>` : '';
  const res = p.done && p.result && p.err ? `<pre>${esc(String(p.result).slice(0, 1500))}</pre>` : '';
  return `<div class="tool${p.err ? ' err' : ''}"><div class="tool-h"><b>${esc(toolTitle(p))}</b><span class="arg grow ellipsis">${esc(arg)}</span>${badge}</div>${res}</div>`;
}
const baseName = (p) => String(p).split(/[\\/]/).pop();
const toolTitle = (p) => p.label || p.name;
function toolArg(p) {
  const i = p.input || {};
  switch (p.name) {
    case 'Bash': return i.description || i.command || '';
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': return i.file_path ? baseName(i.file_path) : '';
    case 'NotebookEdit': return i.notebook_path ? baseName(i.notebook_path) : '';
    case 'Grep': case 'Glob': return i.pattern || '';
    case 'WebFetch': return i.url || '';
    case 'WebSearch': return i.query || '';
    case 'Agent': case 'Task': return i.description || '';
    case 'TodoWrite': return '更新待办';
    case 'AskUserQuestion': return (i.questions && i.questions[0] && i.questions[0].question) || '';
  }
  const v = Object.values(i).find((x) => typeof x === 'string');
  return v ? v.slice(0, 80) : '';
}
const fmtDur = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

// 只记录用户亲手点开 / 收起：重绘时带 open 属性的 <details> 也会触发 toggle 事件，不能算用户操作
$('#msgs').addEventListener('click', (e) => {
  const sum = e.target.closest('summary');
  const d = sum && sum.parentElement;
  if (!d || !d.hasAttribute('data-turn') || !cur) return;
  const t = cur.turns.find((x) => x.el && x.el.contains(d));
  if (t) setTimeout(() => { t.open = d.open; }, 0);
});

// 极简 Markdown：先抽出代码块并转义，再处理行内代码 / 粗体 / 链接 / 标题 / 列表 / 引用
function md(src) {
  const blocks = [];
  let s = String(src).replace(/```[^\n]*\n([\s\S]*?)(?:```|$)/g, (_, code) => { blocks.push(code.replace(/\n$/, '')); return `\u0000${blocks.length - 1}\u0000`; });
  s = esc(s);
  const inline = (x) => x
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s"]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  let list = null;
  let para = [];
  const endList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  const endPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  for (const line of s.split('\n')) {
    const code = /^\u0000(\d+)\u0000$/.exec(line.trim());
    if (code) { endPara(); endList(); out.push(`<pre><code>${esc(blocks[+code[1]])}</code></pre>`); continue; }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) { endPara(); endList(); out.push(`<h4>${inline(h[1])}</h4>`); continue; }
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      endPara();
      const tag = ul ? 'ul' : 'ol';
      if (list && list.tag !== tag) endList();
      if (!list) list = { tag, items: [] };
      list.items.push((ul || ol)[1]);
      continue;
    }
    const q = /^&gt;\s?(.*)$/.exec(line);
    if (q) { endPara(); endList(); out.push(`<blockquote>${inline(q[1])}</blockquote>`); continue; }
    if (!line.trim()) { endPara(); endList(); continue; }
    endList();
    para.push(line);
  }
  endPara();
  endList();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(blocks[+i])}</code>`);
}

// ------------------------------------------------------------------ 顶部与输入框
function paintChatMeta() {
  if (!cur) return;
  const live = state?.sessions?.find((s) => s.id === cur.sid);
  if (live && live.title) cur.title = live.title;
  $('#chat-title').textContent = cur.title || (cur.sid ? '未命名会话' : '新会话');
  const model = state ? modelName(state.model) : '';
  $('#chat-sub').textContent = [model, cur.ctxPct != null ? `上下文 ${cur.ctxPct}%` : ''].filter(Boolean).join(' · ');
  $('#model-chip-text').textContent = state ? modelName(state.model) : '默认模型';
  $('#mode-chip-text').textContent = state ? modeName(state.permissionMode) : '发送前确认';
  paintComposer();
}
function paintComposer() {
  const busy = !!cur?.busy;
  const hasText = !!$('#input').value.trim();
  const stop = busy && !hasText;
  $('#send').innerHTML = stop ? IC.stop : IC.up;
  $('#send').setAttribute('aria-label', stop ? '停止' : busy ? '回复结束后发送' : '发送');
  $('#input').placeholder = busy ? '回复中，可排队下一条…' : '给 Claude 发消息';
  const q = cur?.queue?.length || 0;
  $('#queued').hidden = !q;
  $('#queued').textContent = q ? `已排队 ${q} 条，本轮结束后自动发送` : '';
}
const input = $('#input');
input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
  paintComposer();
});
$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!cur) return;
  const text = input.value.trim();
  if (!text) {
    if (cur.busy && cur.sid) {
      finishTurn(true);
      cur.busy = false;
      paintComposer();
      const p = procs.get(cur.sid);
      if (p) await p.interrupt();
    }
    return;
  }
  input.value = '';
  input.style.height = 'auto';
  if (cur.busy) { cur.queue.push(text); paintComposer(); return; }
  await sendText(text);
});
async function sendText(text) {
  const t = newTurn(text);
  t.localPending = true;
  cur.turns.push(t);
  cur.anchor = t;
  cur.busy = true;
  paintComposer();
  renderAll(false);
  scroller().scrollTo({ top: scroller().scrollHeight, behavior: 'smooth' });
  try {
    const isNew = !cur.sid;
    if (isNew) {
      cur.sid = newSessionId();
      history.replaceState(null, '', '#chat/' + encodeURIComponent(cur.sid));
    }
    const sid = cur.sid;
    if (!procs.has(sid)) { t.status = isNew ? '正在远端启动 claude' : '正在恢复会话'; mark(t); }
    const p = await procFor(sid, isNew, text);
    if (!cur || cur.sid !== sid) return;
    t.status = '';
    t.localPending = false;
    p.send(text);
  } catch (err) {
    t.localPending = false;
    t.error = '没有发出去：' + err.message;
    t.done = true;
    cur.busy = false;
    mark(t);
    paintComposer();
  }
}
function flushQueue() {
  if (!cur || cur.busy || !cur.queue.length) return;
  const next = cur.queue.shift();
  paintComposer();
  setTimeout(() => sendText(next), 300);
}

// ------------------------------------------------------------------ 底部弹层
let sheetKind = null;
let question = null;
let verFamily = null;
function openSheet(kind, html) {
  sheetKind = kind;
  const sh = $('#sheet');
  sh.classList.toggle('ask', kind === 'ask' && !html.includes('data-answer'));
  sh.innerHTML = '<div class="grab"></div>' + html;
  sh.hidden = false;
  $('#backdrop').hidden = false;
  sh.scrollTop = 0;
}
function closeSheet() {
  sheetKind = null;
  question = null;
  $('#sheet').hidden = true;
  $('#backdrop').hidden = true;
}
$('#backdrop').addEventListener('click', () => { if (sheetKind !== 'ask') closeSheet(); });
const sheetHead = (title, back) => `<div style="display:flex;align-items:center;gap:4px">${back ? `<button class="icon-btn" data-act="back" aria-label="返回" style="margin-left:-12px">${IC.back}</button>` : ''}<h2 class="grow">${esc(title)}</h2><button class="icon-btn" data-act="close" aria-label="关闭" style="margin-right:-12px">${IC.close}</button></div>`;
const optRow = (attrs, on, name, desc, extra = '', cls = '') =>
  `<div class="opt-row"><button class="opt${cls}" role="radio" aria-checked="${on}" ${attrs}><span class="check">${on ? IC.bigCheck : ''}</span><span class="grow"><div class="nm">${esc(name)}</div>${desc ? `<div class="ds">${esc(desc)}</div>` : ''}</span></button>${extra}</div>`;

function openModels() {
  const now = state?.model ?? '';
  const fam = verFamily && MODELS.find((m) => m.id === verFamily);
  let html;
  if (fam) {
    html = sheetHead(`${fam.label.replace('Claude ', '')} 版本`, true) +
      '<div class="sub" style="margin-top:-8px;font-size:13px">默认跟随最新版本，CLI 升级后自动切到新版</div><div class="opts" role="radiogroup">' +
      fam.versions.map(([id, label, date]) => optRow(`data-model="${esc(id)}"`, id === now, label, date ? `${date} 发布` : '最新 · 跟随更新')).join('') + '</div>';
  } else {
    const curFam = modelFamily(now);
    html = sheetHead('切换模型') + '<div class="sub" style="margin-top:-8px;font-size:13px">对正在运行的会话立即生效，新会话也用它</div><div class="opts" role="radiogroup">' +
      MODELS.map((m) => {
        const on = curFam === m;
        const extra = on && m.versions ? `<button class="ver-btn" data-vers="${m.id}" aria-label="选择版本">${esc(modelName(now))}${IC.chev}</button>` : '';
        return optRow(`data-model="${esc(m.id)}"`, on, m.label, m.desc, extra);
      }).join('') + '</div>';
  }
  openSheet('model', html);
}
function openModes() {
  const now = state?.permissionMode ?? 'default';
  openSheet('mode', sheetHead('权限模式') + '<div class="sub" style="margin-top:-8px;font-size:13px">对正在运行的会话立即生效，新会话也用它</div><div class="opts" role="radiogroup">' +
    MODES.map((m) => optRow(`data-mode="${m.id}"`, m.id === now, m.title, m.desc, '', m.danger ? ' danger' : '')).join('') + '</div>');
}
async function setConfig(body, okMsg) {
  Object.assign(prefs, body);
  savePrefs();
  rebuildState();
  const live = [...procs.values()].filter((p) => !p.exited);
  const results = await Promise.allSettled(live.map((p) => (body.model !== undefined ? p.setModel(body.model) : p.setPermissionMode(body.permissionMode))));
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length) toast(`有 ${failed.length} 个会话没能切换：${failed[0].reason.message}`, true);
  else if (okMsg) toast(okMsg);
}
$('#model-chip').addEventListener('click', () => { verFamily = null; openModels(); });
$('#mode-chip').addEventListener('click', openModes);

const MODE_SHORT = { acceptEdits: '自动接受文件修改', plan: '规划模式', bypassPermissions: '绕过权限', auto: 'Auto 模式', default: '发送前确认' };
let askRemember = false;
function openAsk(req) {
  if (req.toolName === 'AskUserQuestion') { openQuestion(req); return; }
  const i = req.input || {};
  let tag = `使用 ${req.displayName || req.toolName}`;
  let icon = IC.term;
  let desc = req.description || '';
  let body = '';
  const code = (txt) => {
    const t = String(txt ?? '').slice(0, 6000);
    const long = t.split('\n').length > 3 || t.length > 120;
    return `<div class="cmd${long ? ' clip' : ''}"><pre>${esc(t)}</pre>${long ? '<button class="more" data-act="more">展开</button>' : ''}</div>`;
  };
  if (req.toolName === 'Bash') {
    tag = '运行命令';
    desc = i.description || desc;
    body = code(i.command || '');
  } else if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(req.toolName)) {
    tag = req.toolName === 'Write' ? '写入文件' : '修改文件';
    icon = IC.pen;
    const file = i.file_path || i.notebook_path || '';
    desc = desc || baseName(file);
    const preview = req.toolName === 'Write' ? i.content
      : i.old_string != null ? `- ${String(i.old_string).split('\n').join('\n- ')}\n+ ${String(i.new_string ?? '').split('\n').join('\n+ ')}`
      : Array.isArray(i.edits) ? `${i.edits.length} 处修改` : '';
    body = `<div class="ask-file">${esc(file)}</div>` + (preview ? code(preview) : '');
  } else {
    body = code(i.url || i.query || i.pattern || JSON.stringify(i, null, 2));
  }
  askRemember = false;
  const al = req.always;
  let always = '';
  if (al) {
    let text;
    if (al.rules.length) {
      const shown = al.rules.slice(0, 3).map((r) => `<code>${esc(r)}</code>`).join(' ');
      const unit = req.toolName === 'Bash' ? '条命令' : '项';
      text = `以后不再询问 ${shown}${al.rules.length > 3 ? ` 等 ${al.rules.length} ${unit}` : ''}`;
    } else {
      text = `本会话切换到「${esc(MODE_SHORT[al.mode] || al.mode)}」，不再逐个询问`;
    }
    always = `<button class="always" data-act="remember" role="checkbox" aria-checked="false"><span class="box"></span><span class="nm">${text}</span></button>`;
  }
  openSheet('ask', `<div class="ask-h"><span class="ask-tag">${icon.replace(/width="20" height="20"/, 'width="12" height="12"').replace(/stroke-width="2"/, 'stroke-width="2.6"')}${esc(tag)}</span><span class="ellipsis">${esc(cur?.title || '')}</span><button class="ask-x" data-act="later" aria-label="稍后处理">${IC.close.replace(/width="20" height="20"/, 'width="16" height="16"')}</button></div>
    ${desc ? `<div class="ask-desc">${esc(desc)}</div>` : ''}${body}${always}
    <div class="ask-btns"><button class="btn" data-deny>拒绝</button><button class="btn primary" data-allow>允许</button></div>`);
}
function openQuestion(req) {
  const qs = (req.input && req.input.questions) || [];
  question = { qs, picks: qs.map(() => new Set()) };
  const html = `<div style="display:flex;align-items:center;gap:12px"><div class="badge">${IC.ask}</div><div class="grow"><h2>Claude 想问你</h2><div class="sub ellipsis">${esc(cur?.title || '')}</div></div></div>` +
    qs.map((q, qi) => `<div style="display:flex;flex-direction:column;gap:10px;flex-shrink:0">
      <div class="q-title">${q.header ? `<span class="sub" style="display:block;margin:0 0 2px">${esc(q.header)}${q.multiSelect ? ' · 可多选' : ''}</span>` : ''}${esc(q.question)}</div>
      <div class="opts">${(q.options || []).map((o, oi) => optRow(`data-q="${qi}" data-o="${oi}"`, false, o.label, o.description)).join('')}</div>
      <input class="q-input" data-custom="${qi}" placeholder="其他（自己填写）">
    </div>`).join('') +
    `<div class="row2"><button class="btn" data-skip>跳过</button><button class="btn primary" data-answer>提交</button></div>
    <button class="link-btn" data-act="later">稍后处理</button>`;
  openSheet('ask', html);
}

$('#sheet').addEventListener('click', async (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'close' || act === 'later') { closeSheet(); return; }
  if (act === 'back') { verFamily = null; openModels(); return; }
  if (act === 'more') {
    const box = el.closest('.cmd');
    box.classList.toggle('open');
    el.textContent = box.classList.contains('open') ? '收起' : '展开';
    return;
  }
  if (act === 'remember') {
    askRemember = !askRemember;
    el.setAttribute('aria-checked', String(askRemember));
    el.querySelector('.box').innerHTML = askRemember ? IC.check : '';
    return;
  }
  if (sheetKind === 'project') {
    if (el.dataset.project) await switchProject(el.dataset.project);
    else if (act === 'custom-dir') await switchProject($('#custom-dir').value);
    return;
  }
  if (sheetKind === 'model') {
    if (el.dataset.vers) { verFamily = el.dataset.vers; openModels(); return; }
    if (el.dataset.model != null) {
      const id = el.dataset.model;
      // 点已选中的系列不改版本；点别的系列默认用最新版
      if (!verFamily && modelFamily(id) === modelFamily(state?.model ?? '')) { closeSheet(); return; }
      closeSheet();
      await setConfig({ model: id }, `已切换到 ${modelName(id)}`);
    }
    return;
  }
  if (sheetKind === 'mode') {
    const m = el.dataset.mode;
    if (!m) return;
    if (m === 'bypassPermissions' && !confirm('绕过权限后 Claude 执行任何操作都不再询问，确定吗？')) return;
    closeSheet();
    await setConfig({ permissionMode: m }, `已切换到「${modeName(m)}」`);
    return;
  }
  if (sheetKind !== 'ask' || !cur || !cur.pending) return;
  const req = cur.pending;
  const p = procs.get(cur.sid);
  if (el.dataset.q != null && question) {
    const qi = +el.dataset.q;
    const oi = +el.dataset.o;
    const q = question.qs[qi];
    const set = question.picks[qi];
    const label = q.options[oi].label;
    if (q.multiSelect) { if (set.has(label)) set.delete(label); else set.add(label); }
    else { set.clear(); set.add(label); }
    el.closest('.opts').querySelectorAll('.opt').forEach((b, i) => {
      const on = set.has(q.options[i].label);
      b.setAttribute('aria-checked', String(on));
      b.querySelector('.check').innerHTML = on ? IC.bigCheck : '';
    });
    return;
  }
  if (!p) { cur.pending = null; closeSheet(); toast('这个请求已经失效（claude 进程已结束）', true); return; }
  try {
    if (el.hasAttribute('data-deny')) {
      p.respond(req.requestId, 'deny');
    } else if (el.hasAttribute('data-allow')) {
      p.respond(req.requestId, 'allow', askRemember);
    } else if (el.hasAttribute('data-skip')) {
      p.answer(req.requestId, {});
    } else if (el.hasAttribute('data-answer') && question) {
      const answers = {};
      question.qs.forEach((q, qi) => {
        const picks = [...question.picks[qi]];
        const custom = $(`#sheet [data-custom="${qi}"]`).value.trim();
        if (custom) picks.push(custom);
        answers[q.question] = q.multiSelect ? picks : (picks[0] || '');
      });
      p.answer(req.requestId, answers);
    } else {
      return;
    }
    cur.pending = null;
    closeSheet();
  } catch (err) {
    toast(err.message, true);
  }
});

// ------------------------------------------------------------------ 启动
boot();
