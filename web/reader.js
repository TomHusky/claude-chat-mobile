'use strict';

// 缓存精简后的列表和读过的分页。限额按 UTF-16 字符计，给连接配置留出空间。
const readingCache = {
  prefix: 'ccm.read.v1.',
  get(key) {
    try {
      const page = JSON.parse(localStorage.getItem(this.prefix + key));
      return Array.isArray(page?.rows) && page.rows.every(r => r && r.data != null) ? page : null;
    } catch { return null; }
  },
  put(key, page) {
    try {
      const name = this.prefix + key;
      const text = JSON.stringify({ ...page, savedAt: Date.now() });
      localStorage.removeItem(name);
      if (text.length > 600000) return;
      let size = text.length;
      const entries = [];
      for (const k of Object.keys(localStorage)) {
        if (!k.startsWith(this.prefix)) continue;
        const value = localStorage.getItem(k);
        size += value.length;
        entries.push({ key: k, time: JSON.parse(value).savedAt, size: value.length });
      }
      for (const old of entries.sort((a, b) => a.time - b.time)) {
        if (size <= 1200000) break;
        localStorage.removeItem(old.key);
        size -= old.size;
      }
      localStorage.setItem(name, text);
    } catch { /* 存储已满时仍可使用远程结果 */ }
  },
  remove(key) {
    try { localStorage.removeItem(this.prefix + key); } catch {}
  },
  clear() {
    try {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(this.prefix)) localStorage.removeItem(k);
      }
    } catch {}
  },
};

class SessionReader {
  constructor(cfg, hostKey) {
    this.scope = [cfg.host, cfg.port || 22, cfg.user, cfg.hop || '', hostKey];
    this.available = true;
  }

  key(cwd, sid, cursor) {
    return JSON.stringify([...this.scope, cwd, sid, cursor?.revision, cursor?.before]);
  }

  async read(cwd, sid, cached, cursor) {
    if (this.available) {
      const tags = cached?.rows.map(row => row.tag).filter(Boolean) || [];
      const args = [sid ? 'page' : 'list', cwd, sid || '-', cursor?.before || '-',
        cursor?.revision || cached?.revision || '-', tags.join(',') || '-'];
      const cmd = '"$HOME/.local/lib/claude-mobile/mac/reader.cjs" ' + args.map(q).join(' ');
      const response = await Native.exec(viaHop(cmd), 60000);
      if (response.code === 0) {
        const page = JSON.parse(response.stdout);
        if (page.protocol !== 1) throw new Error('会话读取器版本不匹配');
        if (page.unchanged && cached) return cached;
        if (page.missing || page.stale) return page;
        const known = new Map((cached?.rows || []).map(row => [row.tag, row.data]));
        for (const row of page.rows) {
          if (row.data == null) row.data = known.get(row.tag);
          if (row.data == null) throw new Error('会话缓存已失效，请重新打开');
        }
        return page;
      }
      const oldRelay = response.stderr?.includes('This SSH endpoint accepts ClaudeCopilot Mobile requests only');
      if (response.code !== 127 && !oldRelay) {
        throw new Error('读取会话失败，请确认项目目录和读取权限');
      }
      this.available = false;
    }

    // 没有安装读取器的直连电脑和旧中转仍支持原有的 SSH 读取方式。
    if (!sid) return { rows: (await Remote.sessions(cwd)).map(data => ({ data })) };
    const legacy = await Remote.history(cwd, sid);
    if (!legacy) return { missing: true };
    const end = cursor?.before ?? legacy.groups.length;
    if (end > legacy.groups.length) return { stale: true };
    const start = Math.max(0, end - HISTORY_PAGE_SIZE);
    return {
      rows: legacy.groups.slice(start, end).map(data => ({ data })),
      before: start, truncated: legacy.truncated,
    };
  }
}
