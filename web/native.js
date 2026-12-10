// 页面与「SSH 层」之间的通道。两种实现，接口相同：
//   - APP 里：Android 外壳注入的 window.CCMNative（Kotlin + JSch 真正走 SSH）
//   - 浏览器调试：dev/server.js 提供的 /__bridge（在本机直接执行命令，模拟远端）
//
// 接口：
//   Native.connect({host, port, user, password, privateKey, passphrase}) → { hostKey }
//   Native.exec(cmd)                → { code, stdout, stderr }
//   Native.spawn(cmd, onEvent)      → 通道号；onEvent({type:'line'|'stderr'|'exit', data|code})
//   Native.write(ch, text)          往进程 stdin 写
//   Native.kill(ch)                 结束进程
//   Native.disconnect() / Native.forgetHost(host, port)
'use strict';

const Native = (() => {
  const pending = new Map(); // 请求 id → {resolve, reject}
  const streams = new Map(); // 通道号 → onEvent
  const early = new Map(); // 应答到达前就先到的进程输出（调试服务里 SSE 可能比 fetch 应答快）
  let seq = 0;

  function onMessage(msg) {
    if (msg.ch != null && msg.type) {
      const cb = streams.get(msg.ch);
      if (cb) {
        cb(msg);
        if (msg.type === 'exit') streams.delete(msg.ch);
      } else {
        if (!early.has(msg.ch)) early.set(msg.ch, []);
        early.get(msg.ch).push(msg);
      }
      return;
    }
    if (msg.type === 'disconnected') {
      for (const [, cb] of streams) cb({ type: 'exit', code: -1, error: msg.error || '连接已断开' });
      streams.clear();
      if (Native.onDisconnect) Native.onDisconnect(msg.error || '连接已断开');
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg);
    else p.reject(new Error(msg.error || '操作失败'));
  }

  // ---- 两种后端 ----
  const android = typeof window.CCMNative !== 'undefined';
  let devEvents = null;
  function send(obj) {
    if (android) {
      window.CCMNative.call(JSON.stringify(obj));
      return;
    }
    fetch('/__bridge/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) })
      .then((r) => r.json())
      .then((m) => { if (m && m.id != null) onMessage(m); })
      .catch((e) => onMessage({ id: obj.id, ok: false, error: '调试服务没开：' + e.message }));
  }
  if (android) {
    // 原生层会把多条消息合并成数组一次推过来
    window.__ccmNative = (json) => {
      const v = typeof json === 'string' ? JSON.parse(json) : json;
      for (const m of Array.isArray(v) ? v : [v]) onMessage(m);
    };
  } else {
    devEvents = new EventSource('/__bridge/events');
    devEvents.onmessage = (ev) => onMessage(JSON.parse(ev.data));
  }

  function request(op, args, timeoutMs) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (timeoutMs) {
        setTimeout(() => {
          if (pending.delete(id)) reject(new Error('操作超时'));
        }, timeoutMs);
      }
      send({ id, op, ...args });
    });
  }

  return {
    mode: android ? 'android' : 'dev',
    onDisconnect: null,
    connect: (cfg) => request('connect', cfg, 30000),
    disconnect: () => request('disconnect', {}, 5000).catch(() => {}),
    /** 忘掉记住的主机指纹（服务器重装后指纹会变）。 */
    forgetHost: (host, port) => request('forgetHost', { host, port }, 5000),
    exec: (cmd, timeoutMs = 30000) => request('exec', { cmd }, timeoutMs),
    async spawn(cmd, onEvent) {
      const r = await request('spawn', { cmd }, 20000);
      streams.set(r.ch, onEvent);
      const buffered = early.get(r.ch) || [];
      early.delete(r.ch);
      for (const m of buffered) onMessage(m);
      return r.ch;
    },
    write: (ch, data) => send({ op: 'write', ch, data }),
    kill: (ch) => send({ op: 'kill', ch }),
  };
})();
