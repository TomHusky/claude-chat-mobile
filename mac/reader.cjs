#!/usr/bin/env node
'use strict';

// 安装到 ~/.local/lib/claude-mobile，保留 mac/ 与 web/ 的相对位置。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { HISTORY_PAGE_SIZE, userEntry, historyGroups, plainText } = require('../web/transcript.js');

const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const cache = path.join(os.homedir(), '.cache', 'claude-mobile', 'index-v1');
const digest = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
const sessionId = /^[\w-]{1,128}$/;

function projectDir(cwd) {
  if (!path.isAbsolute(cwd)) throw new Error('Invalid project');
  const paths = [cwd];
  if (fs.existsSync(cwd)) paths.push(fs.realpathSync(cwd));
  for (const dir of paths) {
    const encoded = dir.replace(/[^a-zA-Z0-9]/g, '-');
    const candidate = path.join(base, encoded);
    if (fs.lstatSync(candidate, { throwIfNoEntry: false })?.isDirectory()) return candidate;
  }
  return null;
}

// 以字节为单位定位，跨块的 UTF-8 字符等到整行到齐后再解码。
function* records(fd, start, end) {
  let offset = start;
  let lineStart = start;
  let fragments = [];
  while (offset < end) {
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, end - offset));
    const length = fs.readSync(fd, buffer, 0, buffer.length, offset);
    if (!length) throw new Error('Transcript changed while reading');
    const chunk = buffer.subarray(0, length);
    let pos = 0;
    while (pos < length) {
      const newline = chunk.indexOf(10, pos);
      if (newline === -1 && offset + length < end) {
        fragments.push(chunk.subarray(pos));
        break;
      }
      const part = chunk.subarray(pos, newline === -1 ? length : newline);
      const line = fragments.length ? Buffer.concat([...fragments, part]) : part;
      fragments = [];
      let record;
      try { record = JSON.parse(line.toString('utf8')); } catch { /* 空行或正在写入的末行 */ }
      if (record && !record.isSidechain) yield { offset: lineStart, record };
      pos = newline === -1 ? length : newline + 1;
      lineStart = offset + pos;
    }
    offset += length;
  }
}

function buildIndex(fd, size, revision) {
  const offsets = [];
  let custom = '', ai = '', first = '', preview = '';
  for (const { offset, record } of records(fd, 0, size)) {
    if (record.type === 'custom-title') custom = record.customTitle || '';
    if (record.type === 'ai-title') ai = record.aiTitle || '';
    if (record.type === 'user') {
      const user = userEntry(record);
      if (user) {
        offsets.push(offset);
        if (!first && user.text) first = user.text.slice(0, 512);
      }
    }
    if (record.type === 'assistant' && Array.isArray(record.message?.content)) {
      for (const b of record.message.content) {
        if (b?.type === 'text' && b.text?.trim()) preview = b.text.slice(0, 800);
      }
    }
  }
  const title = String(custom || ai || first || '新对话').replace(/\s+/g, ' ').trim().slice(0, 80);
  return { revision, offsets, title, preview: plainText(preview).slice(0, 140) };
}

function readIndex(fd, file, size, revision) {
  const location = path.join(cache, digest(file) + '.json');
  try {
    const cached = JSON.parse(fs.readFileSync(location, 'utf8'));
    if (cached.revision === revision && Array.isArray(cached.offsets)) return cached;
  } catch { /* 首次读取或缓存已失效 */ }
  const index = buildIndex(fd, size, revision);
  const temp = location + '.' + crypto.randomUUID();
  try {
    fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
    fs.writeFileSync(temp, JSON.stringify(index), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, location);
  } catch {
    // 缓存目录不可写时仍然可以打开原始会话。
    try { fs.unlinkSync(temp); } catch {}
  }
  return index;
}

function withSession(dir, id, read) {
  const file = path.join(dir, id + '.jsonl');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new Error('Invalid transcript');
    const revision = digest([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'));
    const size = Number(stat.size);
    const index = readIndex(fd, file, size, revision);
    return read({ fd, size, index, updatedAt: Number(stat.mtimeMs) });
  } finally {
    fs.closeSync(fd);
  }
}

function sessions(dir) {
  if (!dir) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const id = entry.name.slice(0, -6);
    if (!sessionId.test(id)) continue;
    const info = fs.lstatSync(path.join(dir, entry.name), { throwIfNoEntry: false });
    if (info?.isFile()) files.push({ id, mtime: info.mtimeMs });
  }
  const rows = [];
  for (const { id } of files.sort((a, b) => b.mtime - a.mtime).slice(0, 80)) {
    try {
      rows.push(withSession(dir, id, ({ index, updatedAt }) => ({
        id, updatedAt, title: index.title, preview: index.preview,
      })));
    } catch (err) {
      if (!['ENOENT', 'EACCES'].includes(err.code)) throw err;
    }
  }
  return rows;
}

function* pageRecords(fd, start, end) {
  for (const { record } of records(fd, start, end)) yield record;
}

function page(dir, id, before, expected) {
  if (!dir) return { missing: true };
  try {
    return withSession(dir, id, ({ fd, size, index }) => {
      const { offsets, revision } = index;
      if (before === '-' && revision === expected) return { unchanged: true };
      const end = before === '-' ? offsets.length : Number(before);
      if (before !== '-' && (revision !== expected || end > offsets.length)) return { stale: true };
      const start = Math.max(0, end - HISTORY_PAGE_SIZE);
      const from = start === 0 ? 0 : offsets[start];
      const to = end === offsets.length ? size : offsets[end];
      return { revision, before: start, rows: historyGroups(pageRecords(fd, from, to)) };
    });
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    throw err;
  }
}

function main([op, cwd, id, before, expected, tags]) {
  if (!['list', 'page'].includes(op) || !sessionId.test(id) ||
      !/^(-|[1-9]\d{0,11})$/.test(before) || !/^(-|[a-f0-9]{32})$/.test(expected) ||
      !/^(-|[a-f0-9]{32}(,[a-f0-9]{32}){0,79})$/.test(tags)) throw new Error('Invalid request');
  const dir = projectDir(cwd);
  const result = op === 'list' ? { rows: sessions(dir) } : page(dir, id, before, expected);
  // 顺序由当前快照决定，客户端已持有的记录只回传摘要。
  if (result.rows) {
    const known = new Set(tags.split(','));
    result.rows = result.rows.map(data => {
      const tag = digest(JSON.stringify(data));
      return known.has(tag) ? { tag } : { tag, data };
    });
  }
  process.stdout.write(JSON.stringify({ protocol: 1, ...result }));
}

try {
  main(process.argv.slice(2));
} catch {
  process.stderr.write('ClaudeCopilot: failed to read transcript\n');
  process.exitCode = 1;
}
