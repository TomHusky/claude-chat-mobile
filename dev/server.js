#!/usr/bin/env node
// 浏览器调试用：托管 web/ 页面，并在 /__bridge 提供与 APP 里 SSH 层相同的接口，
// 只不过命令直接在本机执行（相当于「SSH 到本机」）。用法：
//   node dev/server.js [端口，默认 5173]
// 然后浏览器打开 http://127.0.0.1:5173 ，主机随便填、密码随便填（填 wrong 可模拟密码错误）。
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.argv[2] || process.env.PORT || 5173);
const ROOT = path.join(__dirname, '..', 'web');
const SHELL = process.env.SHELL || '/bin/sh';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

const clients = new Set();
const procs = new Map();
let chSeq = 0;
let connected = false;

function push(msg) {
  const chunk = `data: ${JSON.stringify(msg)}\n\n`;
  for (const c of clients) c.write(chunk);
}

function handle(msg) {
  switch (msg.op) {
    case 'connect':
      if (msg.password === 'wrong') return { ok: false, error: 'SSH 登录失败：用户名或密码不对' };
      connected = true;
      return { ok: true, hostKey: 'dev' };
    case 'forgetHost':
      return { ok: true };
    case 'disconnect':
      connected = false;
      for (const p of procs.values()) p.kill('SIGTERM');
      procs.clear();
      return { ok: true };
    case 'exec':
      if (!connected) return { ok: false, error: '还没连接' };
      return new Promise((resolve) => {
        const p = spawn(SHELL, ['-c', msg.cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        p.stdout.on('data', (d) => { stdout += d; });
        p.stderr.on('data', (d) => { stderr += d; });
        p.on('close', (code) => resolve({ ok: true, code, stdout, stderr }));
        p.on('error', (e) => resolve({ ok: false, error: String(e) }));
      });
    case 'spawn': {
      if (!connected) return { ok: false, error: '还没连接' };
      const ch = ++chSeq;
      const p = spawn(SHELL, ['-c', msg.cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
      procs.set(ch, p);
      const lines = (stream, type) => {
        let buf = '';
        stream.setEncoding('utf8');
        stream.on('data', (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            push({ ch, type, data: buf.slice(0, i) });
            buf = buf.slice(i + 1);
          }
        });
        stream.on('end', () => { if (buf) push({ ch, type, data: buf }); });
      };
      lines(p.stdout, 'line');
      lines(p.stderr, 'stderr');
      p.stdin.on('error', () => {});
      p.on('close', (code) => { procs.delete(ch); setTimeout(() => push({ ch, type: 'exit', code }), 20); });
      return { ok: true, ch };
    }
    case 'write': {
      const p = procs.get(msg.ch);
      if (p) p.stdin.write(msg.data);
      return null;
    }
    case 'kill': {
      const p = procs.get(msg.ch);
      if (p) p.kill('SIGTERM');
      return null;
    }
    case 'drop': // 测试用：模拟网络断开
      connected = false;
      for (const p of procs.values()) p.kill('SIGTERM');
      procs.clear();
      setTimeout(() => push({ type: 'disconnected', error: '模拟断线' }), 50);
      return { ok: true };
  }
  return { ok: false, error: '未知操作 ' + msg.op };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__bridge/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': hi\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/__bridge/call' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      const msg = JSON.parse(body || '{}');
      const r = await handle(msg);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r ? { id: msg.id, ...r } : {}));
    });
    return;
  }
  const file = path.join(ROOT, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`调试服务已启动：http://127.0.0.1:${PORT}`));
