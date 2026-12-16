'use strict';

// Mac 读取器和手机兼容模式共用相同的轮次边界、预览和工具摘要。
/** 回复预览用：去掉 Markdown 记号，压成一行。 */
const plainText = (s) => String(s)
  .replace(/```[\s\S]*?(```|$)/g, ' ')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[*_`#>|]+/g, '')
  .replace(/^\s*[-+]\s+/gm, '')
  .replace(/\s+/g, ' ')
  .trim();
const NOISE = /^(<command-|<local-command|<bash-|<task-notification|Caveat:|\[Request interrupted)/;
const isNoise = (s) => NOISE.test(String(s).trim());
function cleanUserText(s) {
  return String(s)
    .replace(/<user-attached-context>[\s\S]*?<\/user-attached-context>/g, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, '')
    .trim();
}
function stringify(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[图片]' : '')).join('\n');
  return c == null ? '' : JSON.stringify(c);
}

const baseName = (p) => String(p).split(/[\\/]/).pop();
function toolArg(p) {
  if (p.arg != null) return p.arg;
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

const HISTORY_PAGE_SIZE = 5;

// 工具返回值也会写成 user 记录。只有真正会显示的提问（包括纯图片）才计一轮。
function userEntry(record) {
  if (record.type !== 'user' || record.isSidechain) return null;
  const content = record.message?.content;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  if (!Array.isArray(blocks)) return null;
  const texts = [];
  let images = 0;
  for (const b of blocks) {
    if (b?.type === 'image') images++;
    if (b?.type === 'text' && !record.isMeta && b.text && !isNoise(b.text)) {
      const text = cleanUserText(b.text);
      if (text) texts.push(text);
    }
  }
  if (!texts.length && !images) return null;
  const item = { type: 'user', text: texts.join('\n') };
  if (images) item.images = Array(images).fill('');
  return item;
}

// 按提问分组，分页时把同一轮内的工具、压缩提示和回复放在一起。
function historyGroups(records) {
  const groups = [];
  const tools = new Map();
  let items = [];
  for (const record of records) {
    if (!record || record.isSidechain) continue;
    const content = record.message?.content;
    if (record.type === 'user') {
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type !== 'tool_result') continue;
          const tool = tools.get(block.tool_use_id);
          if (!tool) continue;
          tool.isError = !!block.is_error;
          tool.result = tool.isError ? stringify(block.content).slice(0, 1500) : '';
          tools.delete(block.tool_use_id);
        }
      }
      const user = userEntry(record);
      if (user) {
        if (groups.length) items = [];
        groups.push(items);
        items.push(user);
      }
    } else if (record.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === 'text' && b.text?.trim()) {
          items.push({ type: 'assistant_text', text: b.text });
        } else if (b?.type === 'thinking' && b.thinking) {
          items.push({ type: 'thinking', text: b.thinking.trim().slice(0, 600) });
        } else if (b?.type === 'tool_use') {
          const tool = { type: 'tool', toolId: b.id, name: b.name, arg: String(toolArg(b)).slice(0, 300) };
          tools.set(b.id, tool);
          items.push(tool);
        }
      }
    } else if (record.type === 'system' && record.subtype === 'turn_duration') {
      items.push({ type: 'turn_duration', durationMs: record.durationMs });
    } else if (record.type === 'system' && record.subtype === 'compact_boundary') {
      items.push({ type: 'compaction' });
    }
  }
  if (!groups.length && items.length) groups.push(items);
  return groups;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { HISTORY_PAGE_SIZE, userEntry, historyGroups, plainText };
}
