// 驱动远端 claude 进程：和 Claude Agent SDK 一样用 stream-json 控制协议跟 CLI 对话。
// 把 CLI 的输出翻译成对话页认识的事件：busy / session / block_start / text_update /
// thinking_delta / tool_input / tool_result / permission_request / permission_resolved / result / error / status / exit
'use strict';

class ClaudeProc {
  constructor(opts) {
    this.opts = opts; // { cwd, sessionId, resume, model, permissionMode, claudePath, onEvent }
    this.sessionId = opts.sessionId;
    this.ch = null;
    this.ctlSeq = 0;
    this.ctl = new Map();
    this.inflight = 0;
    this.exited = false;
    this.stderr = '';
    this.msgId = null;
    this.textBlocks = []; // 等待 assistant 完整正文的流式文本块
    this.currentText = null;
    this.asks = new Map(); // requestId → { input, suggestions }
    this.pending = null; // 最近一条还没答复的授权 / 提问（重新打开对话时补弹）
    this.lastUsed = Date.now();
  }
  get busy() { return this.inflight > 0; }
  emit(e) {
    if (e.kind === 'permission_request') this.pending = e;
    if (e.kind === 'permission_resolved' && this.pending && this.pending.requestId === e.requestId) this.pending = null;
    this.opts.onEvent(this, e);
  }

  async start() {
    const o = this.opts;
    const argv = [o.claudePath || 'claude',
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio',
      '--permission-mode', o.permissionMode || 'default'];
    if (o.model) argv.push('--model', o.model);
    argv.push(o.resume ? `--resume=${o.sessionId}` : `--session-id=${o.sessionId}`);
    this.ch = await Native.spawn(loginCmd(o.cwd, argv), (ev) => this.onRaw(ev));
    try {
      await this.control({ subtype: 'initialize', hooks: {} }, 45000);
    } catch (err) {
      this.kill();
      const why = this.stderr.trim().split('\n').slice(-3).join(' ');
      throw new Error(why ? `claude 启动失败：${why}` : `claude 启动失败：${err.message}`);
    }
  }

  write(obj) {
    if (this.ch != null && !this.exited) Native.write(this.ch, JSON.stringify(obj) + '\n');
  }

  control(request, timeoutMs = 15000) {
    const request_id = `m_${++this.ctlSeq}`;
    return new Promise((resolve, reject) => {
      this.ctl.set(request_id, { resolve, reject });
      setTimeout(() => { if (this.ctl.delete(request_id)) reject(new Error('CLI 没有响应')); }, timeoutMs);
      this.write({ type: 'control_request', request_id, request });
    });
  }

  send(text) {
    this.lastUsed = Date.now();
    this.inflight++;
    this.emit({ kind: 'busy', busy: true });
    this.write({ type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text }] } });
  }
  interrupt() { return this.control({ subtype: 'interrupt' }).catch(() => {}); }
  setModel(model) { return this.control({ subtype: 'set_model', model: model || undefined }); }
  setPermissionMode(mode) { return this.control({ subtype: 'set_permission_mode', mode }); }

  /** 答复授权。remember=true 时一并应用 CLI 给的全部「总是允许」建议（管道里每段命令各一条，合起来才是这条命令）。 */
  respond(requestId, behavior, remember) {
    const ask = this.asks.get(requestId);
    if (!ask) return;
    this.asks.delete(requestId);
    let response;
    if (behavior === 'allow') {
      response = { behavior: 'allow', updatedInput: ask.input };
      if (remember && ask.suggestions.length) response.updatedPermissions = ask.suggestions;
    } else {
      response = { behavior: 'deny', message: '用户在手机上拒绝了这次操作' };
    }
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.emit({ kind: 'permission_resolved', requestId, behavior });
  }
  /** 答复 AskUserQuestion：answers 以问题原文为键；{} 表示跳过。 */
  answer(requestId, answers) {
    const ask = this.asks.get(requestId);
    if (!ask) return;
    this.asks.delete(requestId);
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'allow', updatedInput: { ...ask.input, answers } } } });
    this.emit({ kind: 'permission_resolved', requestId, behavior: 'allow' });
  }

  kill() {
    if (this.ch != null && !this.exited) Native.kill(this.ch);
  }

  startText(initial) {
    const block = { id: Symbol(), msgId: this.msgId, text: initial || '' };
    this.textBlocks.push(block);
    this.currentText = block;
    this.emit({ kind: 'block_start', blockType: 'text', blockId: block.id, text: block.text });
  }

  // 同一条消息可分多次返回 assistant。按顺序逐块校对，不能因前一块收到过增量就跳过后一块。
  reconcileText(msgId, text) {
    const index = this.textBlocks.findIndex(b => !msgId || !b.msgId || b.msgId === msgId);
    const block = index < 0 ? null : this.textBlocks.splice(index, 1)[0];
    if (!block) {
      if (text) this.emit({ kind: 'block_start', blockType: 'text', blockId: Symbol(), text });
      return;
    }
    if (this.currentText === block) this.currentText = null;
    if (block.text !== text) this.emit({ kind: 'text_update', blockId: block.id, text });
  }

  onRaw(ev) {
    if (ev.type === 'stderr') { this.stderr = (this.stderr + ev.data + '\n').slice(-4000); return; }
    if (ev.type === 'exit') {
      this.exited = true;
      for (const [, p] of this.ctl) p.reject(new Error(ev.error || 'claude 进程已退出'));
      this.ctl.clear();
      if (this.pending) this.emit({ kind: 'permission_resolved', requestId: this.pending.requestId, behavior: 'deny' });
      if (this.inflight > 0) {
        this.inflight = 0;
        const why = ev.error || this.stderr.trim().split('\n').slice(-2).join(' ');
        this.emit({ kind: 'error', message: `claude 进程意外退出${why ? '：' + why : ''}` });
        this.emit({ kind: 'busy', busy: false });
      }
      this.emit({ kind: 'exit' });
      return;
    }
    if (ev.type !== 'line') return;
    let m;
    try { m = JSON.parse(ev.data); } catch { return; } // 登录 shell 的杂音之类
    this.onMessage(m);
  }

  onMessage(m) {
    switch (m.type) {
      case 'control_response': {
        const r = m.response || {};
        const p = this.ctl.get(r.request_id);
        if (!p) return;
        this.ctl.delete(r.request_id);
        if (r.subtype === 'error') p.reject(new Error(r.error || 'CLI 拒绝了请求'));
        else p.resolve(r.response || {});
        return;
      }
      case 'control_request': {
        const req = m.request || {};
        if (req.subtype === 'can_use_tool') {
          const suggestions = req.permission_suggestions || [];
          this.asks.set(m.request_id, { input: req.input || {}, suggestions });
          this.emit({
            kind: 'permission_request',
            requestId: m.request_id,
            toolUseId: req.tool_use_id,
            toolName: req.tool_name,
            displayName: req.display_name,
            input: req.input || {},
            description: req.description,
            always: describeAlways(suggestions),
          });
        } else {
          // hook_callback 等没注册过的请求：直接放行，别让 CLI 干等
          this.write({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: req.subtype === 'hook_callback' ? { continue: true } : {} } });
        }
        return;
      }
      case 'control_cancel_request':
        if (this.asks.delete(m.request_id)) this.emit({ kind: 'permission_resolved', requestId: m.request_id, behavior: 'deny' });
        return;
      case 'system':
        if (m.subtype === 'init') {
          if (m.session_id) this.sessionId = m.session_id;
          this.emit({ kind: 'session', sessionId: m.session_id, model: m.model, permissionMode: m.permissionMode });
        } else if (m.subtype === 'status' && m.status === 'compacting') this.emit({ kind: 'compacting' });
        else if (m.subtype === 'compact_boundary') this.emit({ kind: 'compacted' });
        else if (m.subtype === 'api_retry') this.emit({ kind: 'status', label: `请求失败，正在第 ${m.attempt || ''} 次重试` });
        return;
      case 'stream_event': {
        if (m.parent_tool_use_id) return; // 子 Agent 的过程不展示
        const e = m.event || {};
        if (e.type === 'message_start') {
          this.msgId = e.message && e.message.id;
          this.currentText = null;
        } else if (e.type === 'content_block_start') {
          const t = e.content_block && e.content_block.type;
          if (t === 'text') this.startText(e.content_block.text);
          else if (t === 'thinking') this.emit({ kind: 'block_start', blockType: t });
        } else if (e.type === 'content_block_stop') {
          this.currentText = null;
        } else if (e.type === 'content_block_delta') {
          const d = e.delta || {};
          if (d.type === 'text_delta') {
            if (!this.currentText) this.startText('');
            const block = this.currentText;
            block.text += d.text;
            this.emit({ kind: 'text_update', blockId: block.id, text: block.text });
          } else if (d.type === 'thinking_delta') this.emit({ kind: 'thinking_delta', text: d.thinking });
        }
        return;
      }
      case 'assistant': {
        if (m.parent_tool_use_id) return;
        const msg = m.message || {};
        for (const b of msg.content || []) {
          if (b.type === 'tool_use') this.emit({ kind: 'tool_input', toolId: b.id, name: b.name, input: b.input || {} });
          else if (b.type === 'text' && typeof b.text === 'string') this.reconcileText(msg.id, b.text);
        }
        return;
      }
      case 'user': {
        if (m.parent_tool_use_id) return;
        const c = m.message && m.message.content;
        if (!Array.isArray(c)) return;
        for (const b of c) {
          if (b.type === 'tool_result') this.emit({ kind: 'tool_result', toolUseId: b.tool_use_id, content: stringify(b.content).slice(0, 2000), isError: !!b.is_error });
        }
        return;
      }
      case 'result':
        this.textBlocks.length = 0;
        this.currentText = null;
        this.msgId = null;
        this.inflight = Math.max(0, this.inflight - 1);
        this.emit({ kind: 'result', isError: !!m.is_error, durationMs: m.duration_ms });
        if (!this.inflight) this.emit({ kind: 'busy', busy: false });
        return;
    }
  }
}

/**
 * 把 CLI 的 permission_suggestions 合成一个「以后不再询问」选项的说明：
 * { rules: ['uptime', 'top', …], mode: 'acceptEdits' | undefined }；没有可记住的返回 null。
 */
function describeAlways(suggestions) {
  const rules = [];
  let mode;
  for (const s of suggestions || []) {
    if (s.type === 'addRules' || s.type === 'replaceRules') {
      for (const r of s.rules || []) {
        const name = r.ruleContent ? String(r.ruleContent).replace(/:\*$|\s\*$/, '') : r.toolName;
        if (name && !rules.includes(name)) rules.push(name);
      }
    } else if (s.type === 'addDirectories') {
      for (const d of s.directories || []) if (!rules.includes(d)) rules.push(d);
    } else if (s.type === 'setMode' && s.mode) {
      mode = s.mode;
    }
  }
  return rules.length || mode ? { rules, mode } : null;
}

/** 生成会话 id（新会话用 --session-id 指定，CLI 沿用这个 id）。 */
function newSessionId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
