// 远端：shell 脚本（列项目 / 列会话 / 读历史）与 transcript 解析。驱动 claude 进程见 claude.js。
'use strict';

const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";

// 先加载远端的登录环境（PATH 里才有 claude），登录 shell 的输出不能混进命令的 stdout。
// 与 ClaudeCopilot 插件远端模式用的是同一段。
const LOGIN = `
case "\${SHELL##*/}" in
  bash|zsh)
    exec 3>&1 4<&0
    exec "$SHELL" -ilc '
      cd -- "\${1:-$HOME}" || exit
      shift
      exec "$@" <&4 >&3 3>&- 4<&-
    ' claude-mobile "$@" </dev/null >/dev/null
    ;;
  *)
    cd -- "\${1:-$HOME}" >/dev/null || exit
    shift
    exec "$@"
    ;;
esac
`;
const loginCmd = (cwd, argv) => ['/bin/sh', '-c', LOGIN, 'claude-mobile', cwd || '', ...argv].map(q).join(' ');
const shScript = (script, ...args) => ['/bin/sh', '-c', script, 'sh', ...args].map(q).join(' ');

// 找到工作目录对应的 transcript 目录（与 CLI 相同：路径里非字母数字都换成 -；软链接两种都试）
const FIND_DIR = `
base="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"
enc() { printf %s "$1" | sed 's/[^a-zA-Z0-9]/-/g'; }
real=$(cd "$1" 2>/dev/null && pwd -P)
dir=""
for d in "$base/$(enc "$1")" "$base/$(enc "$real")"; do
  if [ -d "$d" ]; then dir="$d"; break; fi
done
`;

const Remote = {
  /** 远端有会话记录的项目（按最近使用排序），cwd 取自 transcript 里记录的真实路径。 */
  async projects() {
    const r = await Native.exec(shScript(`
base="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"
echo "@@HOME $HOME"
[ -d "$base" ] || exit 0
for d in $(ls -t "$base" 2>/dev/null | head -40); do
  f=$(ls -t "$base/$d"/*.jsonl 2>/dev/null | head -1)
  [ -n "$f" ] || continue
  cwd=$(grep -m1 -o '"cwd":"[^"]*"' "$f" | head -1)
  [ -n "$cwd" ] || continue
  n=$(ls "$base/$d"/*.jsonl 2>/dev/null | wc -l | tr -d ' ')
  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")
  printf '%s\\t%s\\t%s\\n' "$m" "$n" "$cwd"
done`));
    const out = [];
    let home = '';
    for (const line of r.stdout.split('\n')) {
      if (line.startsWith('@@HOME ')) { home = line.slice(7).trim(); continue; }
      const [m, n, cwdField] = line.split('\t');
      if (!cwdField) continue;
      try {
        const cwd = JSON.parse('{' + cwdField + '}').cwd;
        if (cwd && !out.some((p) => p.cwd === cwd)) out.push({ cwd, updatedAt: +m * 1000, count: +n });
      } catch { /* 跳过解析不了的 */ }
    }
    return { home, projects: out };
  },

  /** 某个项目的会话列表：id、修改时间、标题（自定义标题 > AI 标题 > 第一条提问）、最后一段回复（预览）。 */
  async sessions(cwd) {
    const r = await Native.exec(shScript(FIND_DIR + `
[ -n "$dir" ] || exit 0
ls -t "$dir"/*.jsonl 2>/dev/null | head -80 | while IFS= read -r f; do
  id=$(basename "$f" .jsonl)
  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")
  t=$(grep -o '"customTitle":"[^"]*\\|"aiTitle":"[^"]*' "$f" | tail -1)
  u=$(grep -o '"role":"user","content":"[^"]*\\|"role":"user","content":\\[{"type":"text","text":"[^"]*' "$f" | head -6 | tr '\\n' '\\036')
  a=$(tail -c 200000 "$f" | grep -o '"role":"assistant",[^[]*"content":\\[{"type":"text","text":"[^"]*' | tail -1 | cut -c 1-800)
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$id" "$m" "$t" "$u" "$a"
done`, cwd));
    const list = [];
    for (const line of r.stdout.split('\n')) {
      const [id, m, t, u, a] = line.split('\t');
      if (!id || !/^[\w-]+$/.test(id)) continue;
      let title = '';
      if (t) title = jsonStr(t.replace(/^"(customTitle|aiTitle)":"/, ''));
      if (!title && u) {
        for (const raw of u.split('\x1e')) {
          const s = cleanUserText(jsonStr(raw.replace(/^"role":"user","content":("|\[\{"type":"text","text":")/, '')));
          if (s && !isNoise(s)) { title = s; break; }
        }
      }
      const preview = a ? plainText(jsonStr(a.replace(/^"role":"assistant",.*?"content":\[\{"type":"text","text":"/, ''))) : '';
      list.push({ id, updatedAt: +m * 1000, title: (title || '新对话').replace(/\s+/g, ' ').slice(0, 80), preview: preview.slice(0, 140) });
    }
    return list;
  },

  /** 读某个会话的历史（大文件只读最后 4MB），解析成对话页用的条目。没有该会话返回 null。 */
  async history(cwd, sessionId) {
    const r = await Native.exec(shScript(FIND_DIR + `
f="$dir/$2.jsonl"
if [ -z "$dir" ] || [ ! -f "$f" ]; then echo "@@NOFILE"; exit 0; fi
size=$(wc -c < "$f" | tr -d ' ')
[ "$size" -gt 4000000 ] && echo "@@TRUNCATED"
tail -c 4000000 "$f"`, cwd, sessionId), 60000);
    if (r.stdout.startsWith('@@NOFILE')) return null;
    let text = r.stdout;
    if (text.startsWith('@@TRUNCATED')) text = text.slice(text.indexOf('\n', text.indexOf('\n') + 1) + 1); // 丢掉标记行和被截断的半行
    return slimHistory(parseTranscript(text));
  },
};

// ------------------------------------------------------------------ transcript 解析（与插件 session.ts 同一套规则，精简版）
function jsonStr(raw) {
  // grep 截出来的片段可能以半个转义符结尾，去掉后再按 JSON 字符串解析
  const s = raw.replace(/\\+$/, (m) => (m.length % 2 ? m.slice(1) : m));
  try { return JSON.parse('"' + s + '"'); } catch { return s; }
}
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
function parseTranscript(text) {
  const items = [];
  const toolIdx = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain) continue;
    const c = o.message && o.message.content;
    if (o.type === 'user') {
      if (typeof c === 'string') {
        if (o.isMeta || isNoise(c)) continue;
        const t = cleanUserText(c);
        if (t) items.push({ type: 'user', text: t });
      } else if (Array.isArray(c)) {
        let text = '';
        let images = 0;
        for (const b of c) {
          if (b.type === 'tool_result') {
            const i = toolIdx.get(b.tool_use_id);
            if (i != null) { items[i].result = stringify(b.content); items[i].isError = !!b.is_error; }
          } else if (b.type === 'text' && !o.isMeta && !isNoise(b.text)) {
            const t = cleanUserText(b.text);
            if (t) text += (text ? '\n' : '') + t;
          } else if (b.type === 'image') images++;
        }
        if (text || images) items.push({ type: 'user', text, images: images ? new Array(images).fill('') : undefined });
      }
    } else if (o.type === 'assistant' && Array.isArray(c)) {
      for (const b of c) {
        if (b.type === 'text' && b.text && b.text.trim()) items.push({ type: 'assistant_text', text: b.text });
        else if (b.type === 'thinking' && b.thinking) items.push({ type: 'thinking', text: b.thinking });
        else if (b.type === 'tool_use') { toolIdx.set(b.id, items.length); items.push({ type: 'tool', toolId: b.id, name: b.name, input: b.input || {} }); }
      }
    } else if (o.type === 'system' && o.subtype === 'turn_duration') {
      items.push({ type: 'turn_duration', durationMs: o.durationMs });
    } else if (o.type === 'system' && o.subtype === 'compact_boundary') {
      items.push({ type: 'compaction' });
    }
  }
  return items;
}
/** 只保留最近 40 轮，长文本截断（手机上看不了那么多）。 */
function slimHistory(items) {
  const userIdx = [];
  items.forEach((it, i) => { if (it.type === 'user') userIdx.push(i); });
  const omittedTurns = Math.max(0, userIdx.length - 40);
  const kept = items.slice(omittedTurns ? userIdx[omittedTurns] : 0);
  for (const it of kept) {
    if (it.type === 'tool' && it.result && it.result.length > 2000) it.result = it.result.slice(0, 2000) + '…';
    if (it.type === 'thinking' && it.text.length > 4000) it.text = it.text.slice(0, 4000) + '…';
  }
  return { items: kept, omittedTurns };
}
