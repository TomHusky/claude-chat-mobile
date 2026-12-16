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
// ------------------------------------------------------------------ 中转（可选）
// 有些机器只能从登录的这台电脑上访问（比如本机虚拟机的 127.0.0.1:52337）。配置了中转时，
// 所有远端命令都改成「在这台电脑上用 ssh 再执行一次」，claude 和会话都在跳过去的那台机器上。
// 私钥留在电脑上，手机不用保存。解析规则与 ClaudeCopilot 插件的「SSH 主机」设置一致。
const HOP_HINT = '中转命令要写成 ssh [参数] user@host 的形式，例如 ssh -p 52337 -i ~/key luowenjie@127.0.0.1';
// 能在本机执行命令的选项（ProxyCommand、LocalCommand 等）一律不接受
const HOP_OPTIONS = new Map([
  'Port', 'User', 'HostName', 'IdentityFile', 'IdentitiesOnly', 'CertificateFile', 'UserKnownHostsFile',
  'GlobalKnownHostsFile', 'StrictHostKeyChecking', 'ForwardAgent', 'ProxyJump', 'PreferredAuthentications',
  'PubkeyAuthentication', 'PasswordAuthentication', 'KbdInteractiveAuthentication', 'ConnectTimeout',
  'ServerAliveInterval', 'ServerAliveCountMax', 'Compression', 'AddressFamily', 'HostKeyAlias', 'LogLevel',
].map((n) => [n.toLowerCase(), n]));

function splitWords(input) {
  const words = [];
  let word = '', quote = '', started = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && /["\\]/.test(input[i + 1] || '')) word += input[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c; started = true;
    } else if (c === '\\' && /^\r?\n/.test(input.slice(i + 1, i + 3))) {
      i += input[i + 1] === '\r' ? 2 : 1; // 多行粘贴的续行符
    } else if (c === '\\' && /[\s"'\\]/.test(input[i + 1] || '')) {
      word += input[++i]; started = true;
    } else if (/\s/.test(c)) {
      if (started) { words.push(word); word = ''; started = false; }
    } else {
      word += c; started = true;
    }
  }
  if (quote) throw new Error('中转命令里的引号没有配对');
  if (started) words.push(word);
  return words;
}
const checkPort = (p) => {
  if (!/^\d{1,5}$/.test(p) || +p < 1 || +p > 65535) throw new Error(`中转端口无效：${p}`);
  return p;
};

/** 解析中转命令：ssh -p 52337 -i ~/key -o K=V user@host，也接受 user@host:端口、Host 别名。 */
function parseHop(input) {
  const words = splitWords(String(input || '').trim());
  if (words.length && /(^|[/\\])ssh(\.exe)?$/i.test(words[0])) words.shift();
  const options = [];
  let destination = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-') || w === '-') {
      if (destination) throw new Error(`中转命令里只能有一个主机，多出了「${w}」`);
      destination = w;
      continue;
    }
    const flag = w.slice(1, 2);
    if (['4', '6', 'C'].includes(flag) && w.length === 2) { options.push(w); continue; }
    if (/^-[TtqvAaxXYnN]+$/.test(w)) continue;
    if (!['p', 'i', 'l', 'J', 'o'].includes(flag)) throw new Error(`中转命令不支持参数 ${w}`);
    const v = w.length > 2 ? w.slice(2) : words[++i];
    if (v === undefined) throw new Error(`参数 ${w} 后面缺少值`);
    if (flag === 'p') options.push('-p', checkPort(v));
    else if (flag === 'i') options.push('-i', v);
    else if (flag === 'l') {
      if (!/^[\w.][\w.-]*$/.test(v)) throw new Error(`中转用户名无效：${v}`);
      options.push('-l', v);
    } else if (flag === 'J') {
      if (!/^[\w.@:[\]%,-]+$/.test(v)) throw new Error(`跳板机地址无效：${v}`);
      options.push('-J', v);
    } else {
      const m = /^([A-Za-z]+)\s*[=\s]\s*(.+)$/.exec(v);
      const name = m && HOP_OPTIONS.get(m[1].toLowerCase());
      if (!name || /[\r\n]/.test(m[2])) throw new Error(`中转命令不支持选项 -o ${v}`);
      options.push('-o', `${name}=${m[2].trim()}`);
    }
  }
  let m = /^ssh:\/\/([^/]+?)\/?$/.exec(destination);
  if (m) destination = m[1];
  m = /^(.*?)(\[[^\]]+\]|[^:@[\]]+):(\d+)$/.exec(destination);
  if (m && !m[1].includes(':')) {
    destination = m[1] + m[2].replace(/^\[(.*)\]$/, '$1');
    options.unshift('-p', checkPort(m[3]));
  }
  if (!destination || destination.startsWith('@') || !/^[\w.@:[\]%-]+$/.test(destination)) throw new Error(HOP_HINT);
  return { destination, options };
}
const hopLabel = (t) => { const i = t.options.indexOf('-p'); return i >= 0 ? `${t.destination}:${t.options[i + 1]}` : t.destination; };

let HOP = null; // 当前生效的中转（parseHop 的结果），连接前由 app.js 设置
function viaHop(cmd) {
  if (!HOP) return cmd;
  // 插件自己的这几项放在前面：ssh 以先出现的为准，粘贴的命令改不了它们。
  // 参数全部加引号；-i、IdentityFile、UserKnownHostsFile 里的 ~ 由 ssh 自己展开。
  return 'ssh ' + ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', ...HOP.options, HOP.destination, cmd]
    .map((a) => (/^-[A-Za-z0-9]$/.test(a) ? a : q(a))).join(' ');
}

const loginCmd = (cwd, argv) => viaHop(['/bin/sh', '-c', LOGIN, 'claude-mobile', cwd || '', ...argv].map(q).join(' '));
const shScript = (script, ...args) => viaHop(['/bin/sh', '-c', script, 'sh', ...args].map(q).join(' '));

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
    if (r.code) throw new Error('会话列表读取失败');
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
    if (r.code) throw new Error('历史记录读取失败');
    if (r.stdout.startsWith('@@NOFILE')) return null;
    let text = r.stdout;
    const truncated = text.startsWith('@@TRUNCATED');
    if (truncated) text = text.slice(text.indexOf('\n', text.indexOf('\n') + 1) + 1); // 丢掉标记行和被截断的半行
    const records = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { records.push(JSON.parse(line)); } catch { /* 跳过不完整的末行 */ }
    }
    return { groups: historyGroups(records), truncated };
  },
};

// ------------------------------------------------------------------ transcript 解析（与插件 session.ts 同一套规则，精简版）
function jsonStr(raw) {
  // grep 截出来的片段可能以半个转义符结尾，去掉后再按 JSON 字符串解析
  const s = raw.replace(/\\+$/, (m) => (m.length % 2 ? m.slice(1) : m));
  try { return JSON.parse('"' + s + '"'); } catch { return s; }
}
