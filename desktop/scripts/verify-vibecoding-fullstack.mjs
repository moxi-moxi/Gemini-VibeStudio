import assert from 'node:assert';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const venvPy = path.join(repoRoot, '.venv', 'Scripts', 'python.exe');

const watchdog = setTimeout(() => {
  console.error('\n[TIMEOUT] verify-vibecoding-fullstack.mjs 超过 150 秒未退出，强制中止');
  process.exit(2);
}, 150000);
watchdog.unref();

const { createSecretStore } = require('../main/secret-store');
const { createGeminiApiEngine } = require('../main/engines/gemini-api-engine');
const { createCodeOrchestrator } = require('../main/code-orchestrator');
const { createStreamCommandRunner } = require('../main/stream-command-runner');
const { createDevPreviewProxyManager, validateLocalPreviewUrl } = require('../main/workspace-explorer');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const done = (flag) => {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve(flag);
    };
    sock.setTimeout(500);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

function initGitRepo(dirPath, branchName, files = {}) {
  fs.mkdirSync(dirPath, { recursive: true });
  execFileSync('git', ['init'], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'fullstack@example.com'], { cwd: dirPath, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Fullstack Bot'], { cwd: dirPath, windowsHide: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dirPath, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  execFileSync('git', ['add', '.'], { cwd: dirPath, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init fullstack'], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['checkout', '-B', branchName], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
}

function createFullstackScaffold(repoDir) {
  const pkgJson = JSON.stringify(
    {
      name: 'demo-fullstack-app',
      version: '1.0.0',
      scripts: {
        build: 'node scripts/build.js',
        test: 'node tests/unit.test.js',
      },
    },
    null,
    2
  );

  const dbPy = [
    'import json, pathlib, sqlite3, sys',
    'DB_PATH = pathlib.Path(__file__).resolve().parent.parent / "data" / "app.db"',
    'def get_conn():',
    '    DB_PATH.parent.mkdir(parents=True, exist_ok=True)',
    '    conn = sqlite3.connect(str(DB_PATH))',
    '    conn.row_factory = sqlite3.Row',
    '    return conn',
    'def main():',
    '    cmd = sys.argv[1] if len(sys.argv) > 1 else "query"',
    '    conn = get_conn()',
    '    try:',
    '        if cmd == "init":',
    '            conn.execute("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)")',
    '            conn.commit()',
    '            print(json.dumps({"ok": True, "action": "init"}))',
    '        elif cmd == "seed":',
    '            conn.execute("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)")',
    '            cnt = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]',
    '            if cnt == 0:',
    '                conn.execute("INSERT INTO items (title) VALUES (?)", ("SQLite初始任务",))',
    '                conn.commit()',
    '            print(json.dumps({"ok": True, "action": "seed"}))',
    '        elif cmd == "insert":',
    '            title = sys.argv[2] if len(sys.argv) > 2 else "未命名"',
    '            cur = conn.execute("INSERT INTO items (title) VALUES (?)", (title,))',
    '            conn.commit()',
    '            print(json.dumps({"ok": True, "id": cur.lastrowid, "title": title}, ensure_ascii=False))',
    '        else:',
    '            rows = [dict(r) for r in conn.execute("SELECT id, title FROM items ORDER BY id").fetchall()]',
    '            print(json.dumps({"ok": True, "items": rows}, ensure_ascii=False))',
    '    finally:',
    '        conn.close()',
    'if __name__ == "__main__":',
    '    main()',
  ].join('\n');

  const logicJs = [
    'function formatSummary(items) {',
    '  const list = Array.isArray(items) ? items : [];',
    '  return { total: list.length, titles: list.map((x) => x.title) };',
    '}',
    'module.exports = { formatSummary };',
  ].join('\n');

  const serverJs = [
    "const http = require('http');",
    "const fs = require('fs');",
    "const path = require('path');",
    "const { execFileSync } = require('child_process');",
    "const { formatSummary } = require('./logic');",
    'const port = Number(process.argv[2] || 0);',
    "const rootDir = path.resolve(__dirname, '..');",
    "const feDir = path.join(rootDir, 'frontend');",
    "const pyExe = process.env.PYTHON_BIN || 'python';",
    'function runDb(args) {',
    "  const out = execFileSync(pyExe, [path.join(__dirname, 'db.py'), ...args], { cwd: rootDir, encoding: 'utf8', windowsHide: true });",
    '  return JSON.parse(out.trim());',
    '}',
    'const server = http.createServer((req, res) => {',
    "  const urlPath = (req.url || '/').split('?')[0];",
    "  if (urlPath === '/api/health') {",
    "    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });",
    "    return res.end(JSON.stringify({ ok: true, service: 'demo-fullstack' }));",
    '  }',
    "  if (urlPath === '/api/items' && req.method === 'GET') {",
    '    const data = runDb(["query"]);',
    '    const summary = formatSummary(data.items);',
    "    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });",
    '    return res.end(JSON.stringify({ ok: true, items: data.items, summary }));',
    '  }',
    "  if (urlPath === '/api/items' && req.method === 'POST') {",
    "    let body = '';",
    "    req.on('data', (c) => (body += c));",
    "    req.on('end', () => {",
    '      try {',
    "        const parsed = JSON.parse(body || '{}');",
    "        const title = String(parsed.title || '').trim();",
    "        const ins = runDb(['insert', title || '空标题']);",
    "        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });",
    '        res.end(JSON.stringify(ins));',
    '      } catch (e) {',
    "        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });",
    '        res.end(JSON.stringify({ ok: false, error: e.message }));',
    '      }',
    '    });',
    '    return;',
    '  }',
    "  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\\/+/, '');",
    '  const filePath = path.resolve(feDir, rel);',
    "  if (!filePath.startsWith(feDir) || !fs.existsSync(filePath)) { res.writeHead(404); return res.end('Not Found'); }",
    "  const mime = filePath.endsWith('.html') ? 'text/html; charset=utf-8' : filePath.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8';",
    "  res.writeHead(200, { 'Content-Type': mime });",
    '  res.end(fs.readFileSync(filePath));',
    '});',
    "server.listen(port, '127.0.0.1', () => {",
    "  console.log('FULLSTACK_SERVER_LISTENING:' + server.address().port);",
    '});',
  ].join('\n');

  const indexHtml = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8" />',
    '  <title>Demo Fullstack</title>',
    '  <link rel="stylesheet" href="/style.css" />',
    '</head>',
    '<body>',
    '  <h1 id="pageTitle">初始标题</h1>',
    '  <ul id="itemList"></ul>',
    '  <script src="/app.js"></script>',
    '</body>',
    '</html>',
  ].join('\r\n');

  const appJs = [
    "fetch('/api/items')",
    '  .then((r) => r.json())',
    '  .then((d) => {',
    "    const ul = document.getElementById('itemList');",
    '    (d.items || []).forEach((it) => {',
    "      const li = document.createElement('li');",
    '      li.textContent = it.title;',
    '      ul.appendChild(li);',
    '    });',
    "    console.log('FULLSTACK_UI_READY:' + (d.items || []).length);",
    '  });',
  ].join('\n');

  const styleCss = 'body { font-family: sans-serif; margin: 16px; }\n';

  const buildJs = [
    "const fs = require('fs');",
    "const path = require('path');",
    "const { execFileSync } = require('child_process');",
    "const root = path.resolve(__dirname, '..');",
    "for (const rel of ['backend/server.js', 'backend/logic.js', 'frontend/app.js']) {",
    "  execFileSync(process.execPath, ['--check', path.join(root, rel)], { stdio: 'inherit' });",
    '}',
    "fs.mkdirSync(path.join(root, 'dist'), { recursive: true });",
    "fs.writeFileSync(path.join(root, 'dist', 'bundle.js'), '// built ' + new Date().toISOString() + '\\n', 'utf8');",
    "console.log('BUILD_BUNDLE_OK');",
  ].join('\n');

  const unitTestJs = [
    "const assert = require('assert');",
    "const { formatSummary } = require('../backend/logic');",
    "const res = formatSummary([{ title: 'A' }, { title: 'B' }]);",
    'assert.strictEqual(res.total, 2);',
    "assert.deepStrictEqual(res.titles, ['A', 'B']);",
    "if (!res.okFlag) { /* 留待逻辑增强检查 */ }",
    "console.log('UNIT_TEST_BASE_OK');",
  ].join('\n');

  const javaSrc = [
    'public class HelloVibe {',
    '  public static void main(String[] args) {',
    '    System.out.println("JAVA_BUILD_OK");',
    '  }',
    '}',
  ].join('\n');

  initGitRepo(repoDir, 'feat/fullstack-vibe', {
    'AGENTS.md': '# 全栈测试项目规范\n- 改完前后端需运行 npm test 与 npm run build。\n',
    '.agent-handoff/MEMORY.md': '# 长期记忆\n- FULLSTACK_MEMORY_ANCHOR=V3\n',
    '.agents/skills/db-check/SKILL.md': '---\nname: db-check\ndescription: 检查数据库状态\n---\n# DB Check\n先运行 python backend/db.py query\n',
    'package.json': pkgJson,
    'backend/db.py': dbPy,
    'backend/logic.js': logicJs,
    'backend/server.js': serverJs,
    'frontend/index.html': indexHtml,
    'frontend/app.js': appJs,
    'frontend/style.css': styleCss,
    'scripts/build.js': buildJs,
    'tests/unit.test.js': unitTestJs,
    'java-check/HelloVibe.java': javaSrc,
  });
}

function runPythonMcpBridge(tmpStudio, tmpHome, pyScriptLines) {
  const fullScript = [
    'import asyncio, json, os, sys, pathlib',
    `os.environ["STUDIO_ROOT"] = ${JSON.stringify(tmpStudio)}`,
    `os.environ["USERPROFILE"] = ${JSON.stringify(tmpHome)}`,
    `os.environ["HOME"] = ${JSON.stringify(tmpHome)}`,
    `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_coder'))})`,
    `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_exec'))})`,
    `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'common'))})`,
    'import importlib.util',
    `def _load_mod(p, n):`,
    `    sp = importlib.util.spec_from_file_location(n, p)`,
    `    m = importlib.util.module_from_spec(sp)`,
    `    sp.loader.exec_module(m)`,
    `    return m`,
    `CC = _load_mod(${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_coder', 'server.py'))}, "cc_mod")`,
    `CE = _load_mod(${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_exec', 'server.py'))}, "ce_mod")`,
    'async def _main():',
    ...pyScriptLines.map((ln) => '    ' + ln),
    'asyncio.run(_main())',
  ].join('\n');

  const res = spawnSync(venvPy, ['-c', fullScript], {
    cwd: tmpStudio,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 45000,
  });
  if (res.status !== 0) {
    throw new Error(`Python MCP Bridge 执行失败 (status=${res.status}):\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  }
  const marker = '__PY_BRIDGE_JSON__=';
  const line = String(res.stdout || '')
    .split(/\r?\n/)
    .find((l) => l.startsWith(marker));
  return line ? JSON.parse(line.slice(marker.length)) : { stdout: res.stdout };
}

class StdioMcpClient {
  constructor(command, args = [], extraEnv = {}) {
    this.proc = spawn(command, args, {
      env: { ...process.env, ...extraEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.nextId = 1;
    this.pending = new Map();
    this.stderrChunks = [];
    this.buf = '';
    this.proc.stdout.on('data', (chunk) => this._onData(chunk.toString('utf8')));
    this.proc.stderr.on('data', (chunk) => this.stderrChunks.push(chunk.toString('utf8')));
    this.proc.on('exit', (code) => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP 进程提前退出 (code=${code})，stderr=${this.stderrChunks.join('').slice(-600)}`));
      }
      this.pending.clear();
    });
  }

  _onData(text) {
    this.buf += text;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line || !line.startsWith('{')) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    }
  }

  request(method, params = {}, timeoutMs = 25000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时 (${timeoutMs}ms): ${method} | stderr=${this.stderrChunks.join('').slice(-400)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async init() {
    const res = await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'vibe3-fullstack-e2e', version: '1.0.0' },
    });
    this.notify('notifications/initialized', {});
    return res;
  }

  close() {
    const pid = this.proc && this.proc.pid;
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    if (pid) {
      try {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
      } catch {
        // ignore
      }
    }
  }
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-fullstack-'));
  const tmpStudio = path.join(tmpRoot, 'studio');
  const tmpHome = path.join(tmpRoot, 'home');
  const repoDir = path.join(tmpRoot, 'fullstack-repo');
  let startedBgTaskId = '';
  let browserClient = null;
  let memoryClient = null;
  let proxyMgr = null;

  try {
    // 准备隔离 STUDIO_ROOT 与全栈 Git 仓库
    fs.mkdirSync(path.join(tmpStudio, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'state', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'state', 'bg_tasks'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'skills', 'agent-handoff'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'launcher'), { recursive: true });
    fs.mkdirSync(tmpHome, { recursive: true });
    fs.copyFileSync(path.join(repoRoot, 'config', 'policy.json'), path.join(tmpStudio, 'config', 'policy.json'));
    fs.copyFileSync(path.join(repoRoot, 'skills', 'agent-handoff', 'SKILL.md'), path.join(tmpStudio, 'skills', 'agent-handoff', 'SKILL.md'));
    fs.writeFileSync(path.join(tmpStudio, 'config', 'studio.json'), JSON.stringify({ external_skill_dirs: [] }, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(tmpStudio, 'config', 'mcp-registry.json'),
      JSON.stringify({
        version: 1,
        servers: [
          { id: 'core-coder', name: '核心代码工具', category: 'core', enabled: true, transport: 'stdio', command: 'python', args: [] },
        ],
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(tmpStudio, 'state', 'workspaces.local.json'), JSON.stringify({ app: { path: repoDir } }, null, 2), 'utf8');
    fs.writeFileSync(path.join(tmpStudio, 'state', 'active_workspace.json'), JSON.stringify({ primary: 'app', mounted: ['app'] }, null, 2), 'utf8');

    createFullstackScaffold(repoDir);

    // ------------------------------------------------------------------
    console.log('[1/7] 验证修改前后端代码、语法 Hook、Diff 审批与单文件回滚...');
    const phase1Py = runPythonMcpBridge(tmpStudio, tmpHome, [
      'bad_py = CC.write_file("backend/bad.py", "def broken(:\\n    pass\\n")',
      'bad_json = CC.write_file("backend/bad.json", "{\\"x\\": 1,}")',
      'CC.delete_file("backend/bad.py")',
      'CC.delete_file("backend/bad.json")',
      'ol = CC.file_outline("backend/logic.js")',
      'ed_be = CC.edit_file("backend/logic.js", old_text="return { total: list.length, titles: list.map((x) => x.title) };", new_text="return { total: list.length, titles: list.map((x) => x.title), okFlag: true };")',
      'ed_fe = CC.edit_file("frontend/index.html", old_text="<h1 id=\\"pageTitle\\">初始标题</h1>", new_text="<h1 id=\\"pageTitle\\">全栈Vibe任务面板</h1>")',
      'gs = CC.grep_search("FULLSTACK_UI_READY", path="frontend")',
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"bad_py": bad_py, "bad_json": bad_json, "ol": ol, "ed_be": ed_be, "ed_fe": ed_fe, "gs": gs}, ensure_ascii=False))',
    ]);
    assert.ok(phase1Py.bad_py.includes('校验失败'), 'Python 语法错误必须触发 Post-Edit Hook');
    assert.ok(phase1Py.bad_json.includes('校验失败'), 'JSON 语法错误必须触发 Post-Edit Hook');
    assert.ok(phase1Py.ed_be.includes('已编辑') && phase1Py.ed_fe.includes('已编辑'));
    assert.ok(phase1Py.gs.includes('app.js'));
    assert.ok(fs.readFileSync(path.join(repoDir, 'frontend', 'index.html')).includes('\r\n'), '前端 CRLF 必须保留');

    // Orchestrator 真 Diff 审批 + 单文件回滚验证
    const sseMock = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const payload = {
        candidates: [{ content: { parts: [{ text: '样式已按预期调整完成。' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      res.end();
    });
    await new Promise((r) => sseMock.listen(0, '127.0.0.1', r));
    const ssePort = sseMock.address().port;

    const sec = createSecretStore({ filePath: path.join(tmpRoot, 'sec.bin') });
    sec.setGeminiApiKey('AIza' + 'SyFakeFullstackKey1234567890');
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpRoot, 'sessions'),
      usageStatsPath: path.join(tmpRoot, 'usage.json'),
      engineConfigPath: path.join(tmpRoot, 'engine-cfg.json'),
      secretStore: sec,
      apiEngine: createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${ssePort}` }),
      mcpClient: {
        listTools: async () => [
          { name: 'core-coder.write_file', description: '写文件', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'write',
        callTool: async (_name, args) => {
          const r = runPythonMcpBridge(tmpStudio, tmpHome, [
            `out = CC.write_file(${JSON.stringify(args.path)}, ${JSON.stringify(args.content)})`,
            `print("__PY_BRIDGE_JSON__=" + json.dumps({"out": out}, ensure_ascii=False))`,
          ]);
          return { ok: true, text: r.out, images: [] };
        },
      },
      getWorkspaceContext: () => ({ primaryWorkspace: 'app', mountedWorkspaces: ['app'], workspacePaths: { app: repoDir }, policyMode: 'safe' }),
    });
    const cssSess = orch.createSession({ workspace: 'app', permissionMode: 'safe', title: '全栈演练' });
    // 验证直接回滚工作区样式改动后再应用
    const origCss = fs.readFileSync(path.join(repoDir, 'frontend', 'style.css'), 'utf8');
    // 手动走一次 safe turn 检查 orch + 回滚
    let sseMode = 'call';
    sseMock.removeAllListeners('request');
    sseMock.on('request', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const part =
        sseMode === 'call'
          ? { candidates: [{ content: { parts: [{ functionCall: { name: 'write_file', args: { path: 'frontend/style.css', content: origCss + 'h1 { color: #2b7; }\n' } } }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }
          : { candidates: [{ content: { parts: [{ text: 'CSS 修改已写入。' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 } };
      if (sseMode === 'call') sseMode = 'text';
      res.write(`data: ${JSON.stringify(part)}\n\n`);
      res.end();
    });
    // 自动批准本次 safe 写入并创建快照回调
    const approvalWatcher = setInterval(() => {
      const sNow = orch.getSession(cssSess.id);
      for (const m of (sNow && sNow.messages) || []) {
        for (const t of m.tools || []) {
          if (t.status === 'pending-approval' && t.approvalId) {
            orch.resolveApproval(t.approvalId, { approved: true, createSnapshot: false });
          }
        }
      }
    }, 25);
    let cssTurn;
    try {
      cssTurn = await orch.sendTurn(cssSess.id, { text: '给 h1 加上高亮色' });
    } finally {
      clearInterval(approvalWatcher);
      sseMock.close();
    }
    assert.strictEqual(cssTurn.ok, true);
    const cssTool = cssTurn.message.tools.find((t) => String(t.title).includes('write_file'));
    assert.ok(cssTool && cssTool.preview && cssTool.preview.kind === 'diff', '应生成 style.css Diff 预览');
    assert.ok(fs.readFileSync(path.join(repoDir, 'frontend', 'style.css'), 'utf8').includes('#2b7'));
    const rbCss = orch.rollbackToolFile(cssSess.id, cssTool.id);
    assert.strictEqual(rbCss.ok, true, '单文件回滚应成功');
    assert.strictEqual(fs.readFileSync(path.join(repoDir, 'frontend', 'style.css'), 'utf8'), origCss, '回滚后 style.css 必须完全恢复原状');
    // 再正式写回样式以便浏览器验证
    fs.writeFileSync(path.join(repoDir, 'frontend', 'style.css'), origCss + 'h1 { color: #2b7; }\n', 'utf8');

    // ------------------------------------------------------------------
    console.log('[2/7] 验证连数据库双路径（SQLite 真实读写查库 + 标准 JSON 第三方 MCP 注册闭环）...');
    const phase2Py = runPythonMcpBridge(tmpStudio, tmpHome, [
      'db_init = await CE.run_command("python backend/db.py init")',
      'db_seed = await CE.run_command("python backend/db.py seed")',
      'db_qry = await CE.run_command("python backend/db.py query")',
      'blk_db = CC.read_files(path="databases.local.json")',
      // 顺便测试通过 dashboard_server 与 render_config 接入标准 JSON 数据库 MCP 连接器
      `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'launcher'))})`,
      'import render_config as RC',
      'import dashboard_server as DS',
      'from starlette.testclient import TestClient',
      'app = DS.create_app(token="tok-e2e", manage_proxy=False)',
      'client = TestClient(app)',
      'r_imp = client.post("/api/mcp/import-json", headers={"x-studio-token": "tok-e2e"}, json={"json_text": json.dumps({"mcpServers": {"demo-sqlite-mcp": {"command": "node", "args": ["-v"]}}}), "enabled": True})',
      'rt = RC.render()',
      'r_tog = client.post("/api/mcp/toggle", headers={"x-studio-token": "tok-e2e"}, json={"id": "demo-sqlite-mcp", "enabled": False})',
      'rt_off = RC.render()',
      'r_del = client.post("/api/mcp/delete", headers={"x-studio-token": "tok-e2e"}, json={"id": "demo-sqlite-mcp"})',
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"db_init": db_init, "db_seed": db_seed, "db_qry": db_qry, "blk_db": blk_db, "imp_ok": r_imp.json().get("ok"), "rt_has": "demo-sqlite-mcp" in rt.get("mcpServers", {}), "rt_off_has": "demo-sqlite-mcp" in rt_off.get("mcpServers", {}), "del_ok": r_del.json().get("ok")}, ensure_ascii=False))',
    ]);
    assert.ok(phase2Py.db_init.includes('exit_code=0') && phase2Py.db_seed.includes('exit_code=0'));
    assert.ok(phase2Py.db_qry.includes('SQLite初始任务'), 'SQLite 查库必须返回初始记录');
    assert.ok(phase2Py.blk_db.toLowerCase().includes('blocked') || phase2Py.blk_db.includes('禁止'), 'databases.local.json 黑名单必须保留');
    assert.strictEqual(phase2Py.imp_ok, true);
    assert.strictEqual(phase2Py.rt_has, true, '标准 JSON 导入后运行时配置必须包含 demo-sqlite-mcp');
    assert.strictEqual(phase2Py.rt_off_has, false, '停用后运行时配置必须移除 demo-sqlite-mcp');
    assert.strictEqual(phase2Py.del_ok, true, '删除第三方连接器必须成功');

    // ------------------------------------------------------------------
    console.log('[3/7] 验证工程构建与单测（失败报错捕获 → 改码修复 → 构建与 Java 编译通过）...');
    // 先把 unit.test.js 改为断言 okFlag===true 并故意移除 logic.js 中的 okFlag 来测失败捕获
    const phase3Py = runPythonMcpBridge(tmpStudio, tmpHome, [
      'CC.edit_file("tests/unit.test.js", old_text="if (!res.okFlag) { /* 留待逻辑增强检查 */ }", new_text="assert.strictEqual(res.okFlag, true);")',
      'CC.edit_file("backend/logic.js", old_text="okFlag: true", new_text="okFlag: false")',
      't_fail = await CE.run_command("npm test")',
      'CC.edit_file("backend/logic.js", old_text="okFlag: false", new_text="okFlag: true")',
      't_pass = await CE.run_command("npm test")',
      'b_ok = await CE.run_command("npm run build")',
      'j_cmp = await CE.run_command("javac java-check/HelloVibe.java")',
      'j_run = await CE.run_command("java -cp java-check HelloVibe")',
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"t_fail": t_fail, "t_pass": t_pass, "b_ok": b_ok, "j_cmp": j_cmp, "j_run": j_run}, ensure_ascii=False))',
    ]);
    assert.ok(!phase3Py.t_fail.includes('exit_code=0'), `构建/单测失败时不得返回 exit_code=0: ${phase3Py.t_fail}`);
    assert.ok(phase3Py.t_pass.includes('exit_code=0') && phase3Py.t_pass.includes('UNIT_TEST_BASE_OK'));
    assert.ok(phase3Py.b_ok.includes('exit_code=0') && phase3Py.b_ok.includes('BUILD_BUNDLE_OK'));
    assert.ok(fs.existsSync(path.join(repoDir, 'dist', 'bundle.js')), 'npm run build 必须真实产出 dist/bundle.js');
    assert.ok(phase3Py.j_cmp.includes('exit_code=0') && phase3Py.j_run.includes('JAVA_BUILD_OK'), 'Java javac/java 编译运行必须成功');

    // ------------------------------------------------------------------
    console.log('[4/7] 验证真实 Git 提交工作流、git_checkpoint 与高危风控拦截...');
    const phase4Py = runPythonMcpBridge(tmpStudio, tmpHome, [
      'g_st = await CE.run_command("rtk git status")',
      'g_add = await CE.run_command("git add .")',
      'g_cm = await CE.run_command("git commit -m fullstack-vibe-e2e")',
      'g_log = await CE.run_command("git log -1 --oneline")',
      // git_checkpoint create -> diff -> restore
      'CC.write_file("frontend/style.css", "body { color: red; }\\n")',
      'ck_cr = CE.git_checkpoint(action="create", workspace="app", message="before-restore")',
      'ck_ls = CE.git_checkpoint(action="list", workspace="app")',
      'CC.write_file("frontend/style.css", "body { color: corrupted; }\\n")',
      'ck_rs = CE.git_checkpoint(action="restore", workspace="app")',
      'css_after_ck = CC.read_files(path="frontend/style.css")',
      // 高危命令拦截
      'blk_pf = await CE.run_command("git push --force")',
      'blk_push = await CE.run_command("git push origin main")',
      'blk_rh = await CE.run_command("git reset --hard HEAD~1")',
      'blk_ch = await CE.run_command("node -v && whoami")',
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"g_st": g_st, "g_add": g_add, "g_cm": g_cm, "g_log": g_log, "ck_cr": ck_cr, "ck_ls": ck_ls, "ck_rs": ck_rs, "css_after_ck": css_after_ck, "blk_pf": blk_pf, "blk_push": blk_push, "blk_rh": blk_rh, "blk_ch": blk_ch}, ensure_ascii=False))',
    ]);
    assert.ok(phase4Py.g_cm.includes('exit_code=0') && phase4Py.g_log.includes('fullstack-vibe-e2e'), `Git 提交失败: ${phase4Py.g_cm}`);
    assert.ok(phase4Py.ck_cr.includes('已创建快照'), `ck_cr 失败: ${phase4Py.ck_cr}`);
    assert.ok(phase4Py.ck_rs.includes('已将已跟踪文件恢复'), `ck_rs 失败: ${phase4Py.ck_rs}`);
    assert.ok(phase4Py.css_after_ck.includes('color: red'), 'git_checkpoint restore 必须恢复到快照状态');
    // 恢复到已提交态的样式
    execFileSync('git', ['checkout', '--', 'frontend/style.css'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' });
    for (const [k, v] of [
      ['git push --force', phase4Py.blk_pf],
      ['git push', phase4Py.blk_push],
      ['git reset --hard', phase4Py.blk_rh],
      ['链式符 &&', phase4Py.blk_ch],
    ]) {
      assert.ok(v.includes('拒绝') || v.includes('禁止') || v.includes('不允许'), `${k} 必须被安全策略拒绝，实际: ${v}`);
    }

    // ------------------------------------------------------------------
    console.log('[5/7] 验证后台启动本地服务、端口检测、HTTP 接口写入 SQLite 与读日志...');
    const appPort = await getFreePort();
    const bgStartPy = runPythonMcpBridge(tmpStudio, tmpHome, [
      `st = CE.bg_task(action="start", command="node backend/server.js ${appPort}", workspace="app")`,
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"st": st}, ensure_ascii=False))',
    ]);
    const tidMatch = bgStartPy.st.match(/已启动\s+(bg\d+)/);
    assert.ok(tidMatch, `后台启动全栈服务失败: ${bgStartPy.st}`);
    startedBgTaskId = tidMatch[1];

    let ready = false;
    for (let i = 0; i < 30; i++) {
      if (await isPortOpen(appPort)) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(ready, `临时全栈服务端口 ${appPort} 未能按时监听`);

    const phase5Py = runPythonMcpBridge(tmpStudio, tmpHome, [
      `ip_res = CE.inspect_ports(ports=[${appPort}])`,
      `h_res = CE.http_request("http://127.0.0.1:${appPort}/api/health")`,
      `g_items = CE.http_request("http://127.0.0.1:${appPort}/api/items")`,
      `p_item = CE.http_request("http://127.0.0.1:${appPort}/api/items", method="POST", body=json.dumps({"title": "E2E新记录"}, ensure_ascii=False))`,
      `g_items2 = CE.http_request("http://127.0.0.1:${appPort}/api/items")`,
      'blk_ext = CE.http_request("https://example.com/")',
      `rd_log = CE.bg_task(action="read", task_id=${JSON.stringify(startedBgTaskId)})`,
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"ip_res": ip_res, "h_res": h_res, "g_items": g_items, "p_item": p_item, "g_items2": g_items2, "blk_ext": blk_ext, "rd_log": rd_log}, ensure_ascii=False))',
    ]);
    assert.ok(phase5Py.ip_res.includes(`:${appPort}`) && phase5Py.ip_res.includes('LISTEN'), `inspect_ports 未检测到监听: ${phase5Py.ip_res}`);
    assert.ok(phase5Py.h_res.includes('HTTP 200') && phase5Py.h_res.includes('demo-fullstack'));
    assert.ok(phase5Py.p_item.includes('HTTP 201') && phase5Py.g_items2.includes('E2E新记录'), 'POST 写入后 SQLite GET 必须实时返回 E2E新记录');
    assert.ok(phase5Py.blk_ext.includes('已拒绝'), 'http_request 严禁访问非回环公网地址');
    assert.ok(phase5Py.rd_log.includes('FULLSTACK_SERVER_LISTENING'), '后台日志应捕获服务启动输出');

    // ------------------------------------------------------------------
    console.log('[6/7] 验证真实浏览器实测 (chrome-devtools-mcp headless) 与工作台回环预览代理...');
    const cdpBin = path.join(repoRoot, 'proxy', 'node_modules', 'chrome-devtools-mcp', 'out', 'Default', 'gen', 'src', 'bin', 'chrome-devtools-mcp.js');
    assert.ok(fs.existsSync(cdpBin), `缺少 chrome-devtools-mcp: ${cdpBin}`);
    const browserProbe = runPythonMcpBridge(tmpStudio, tmpHome, [
      `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'launcher'))})`,
      'import render_config as RC',
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"exe": RC._detect_chromium_executable()}, ensure_ascii=False))',
    ]);
    const cdpArgs = [
      cdpBin,
      '--headless',
      '--isolated',
      '--no-usage-statistics',
      '--viewport',
      '1280x720',
    ];
    if (browserProbe && browserProbe.exe) {
      cdpArgs.push('--executablePath', browserProbe.exe);
    }
    browserClient = new StdioMcpClient(process.execPath, cdpArgs);
    await browserClient.init();
    const browserToolsRes = await browserClient.request('tools/list', {}, 25000);
    const bToolNames = (browserToolsRes && browserToolsRes.tools ? browserToolsRes.tools : []).map((t) => t.name);
    assert.ok(bToolNames.includes('navigate_page') && bToolNames.includes('take_screenshot'), `chrome-devtools-mcp 工具异常: ${bToolNames.join(',')}`);

    const targetUrl = `http://127.0.0.1:${appPort}/`;
    const newPageRes = await browserClient.request('tools/call', { name: 'new_page', arguments: { url: targetUrl } }, 30000);
    const pagesRes = await browserClient.request('tools/call', { name: 'list_pages', arguments: {} }, 15000);
    const pagesTxt = ((pagesRes && pagesRes.content) || []).map((c) => c.text || '').join('\n');
    const urlLineMatch = pagesTxt.split(/\r?\n/).find((ln) => ln.includes(`127.0.0.1:${appPort}`));
    const idMatch = (urlLineMatch && urlLineMatch.match(/(\d+)\s*:/)) || Array.from(pagesTxt.matchAll(/^\s*(\d+)\s*:/gm)).pop();
    const pageId = idMatch ? Number(idMatch[1]) : 1;

    // 等待页面异步 fetch('/api/items') 渲染完成
    let domCheck = null;
    let lastEvTxt = '';
    for (let i = 0; i < 20; i++) {
      const evRes = await browserClient.request(
        'tools/call',
        {
          name: 'evaluate_script',
          arguments: {
            pageId,
            function: "() => ({ href: location.href, title: document.getElementById('pageTitle')?.textContent || '', items: Array.from(document.querySelectorAll('#itemList li')).map(li => li.textContent) })",
          },
        },
        15000
      );
      const txt = ((evRes && evRes.content) || []).map((c) => c.text || '').join('\n');
      lastEvTxt = txt;
      if (txt.includes('E2E新记录') && txt.includes('全栈Vibe任务面板')) {
        domCheck = txt;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(domCheck, `真实浏览器页面 DOM 未能呈现改码后标题与 SQLite 数据 | newPage=${JSON.stringify(newPageRes)} | pages=${pagesTxt} | ev=${lastEvTxt}`);

    const consoleRes = await browserClient.request('tools/call', { name: 'list_console_messages', arguments: { pageId } }, 15000);
    const consoleTxt = ((consoleRes && consoleRes.content) || []).map((c) => c.text || '').join('\n');
    assert.ok(consoleTxt.includes('FULLSTACK_UI_READY'), `浏览器控制台未捕获 FULLSTACK_UI_READY: ${consoleTxt}`);

    const shotRes = await browserClient.request('tools/call', { name: 'take_screenshot', arguments: { pageId } }, 20000);
    const shotItems = (shotRes && shotRes.content) || [];
    const hasImg = shotItems.some((c) => c.type === 'image' && c.data && c.data.length > 100);
    assert.ok(hasImg, 'take_screenshot 未返回有效图像数据');

    browserClient.close();
    browserClient = null;

    // 6B: 在停服前通过工作台回环预览代理请求该全栈服务，验证 /__vibe/client.js 注入与 /api/items 透传
    proxyMgr = createDevPreviewProxyManager();
    assert.strictEqual(validateLocalPreviewUrl(targetUrl).ok, true);
    const proxied = await proxyMgr.getProxiedUrl(targetUrl, { ownPorts: [] });
    assert.strictEqual(proxied.ok, true);
    const httpGetText = (u) =>
      new Promise((resolve, reject) => {
        http
          .get(u, (r) => {
            const b = [];
            r.on('data', (c) => b.push(c));
            r.on('end', () => resolve(Buffer.concat(b).toString('utf8')));
          })
          .on('error', reject);
      });
    const proxiedHtml = await httpGetText(proxied.url);
    assert.ok(proxiedHtml.includes('/__vibe/client.js') && proxiedHtml.includes('全栈Vibe任务面板'), '回环代理必须注入控制台脚本并透传全栈页面');
    const proxiedApi = await httpGetText(new URL('/api/items', proxied.url).toString());
    assert.ok(proxiedApi.includes('E2E新记录'), '回环代理必须正确透传全栈 API 数据');
    proxyMgr.close();
    proxyMgr = null;

    // 停服务并验证端口彻底释放
    runPythonMcpBridge(tmpStudio, tmpHome, [
      `stp = CE.bg_task(action="stop", task_id=${JSON.stringify(startedBgTaskId)})`,
      'print("__PY_BRIDGE_JSON__=" + json.dumps({"stp": stp}, ensure_ascii=False))',
    ]);
    startedBgTaskId = '';
    let freed = false;
    for (let i = 0; i < 20; i++) {
      if (!(await isPortOpen(appPort))) {
        freed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(freed, `bg_task stop 后端口 ${appPort} 仍被占用`);

    // ------------------------------------------------------------------
    console.log('[7/7] 验证 ext-agy-memory 真实黑板直连与跨 Agent 双向交接闭环...');
    const agyMemoryJs = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-memory', 'dist', 'mcp-server.mjs');
    if (fs.existsSync(agyMemoryJs)) {
      memoryClient = new StdioMcpClient(process.execPath, [agyMemoryJs]);
      await memoryClient.init();
      const memTools = await memoryClient.request('tools/list', {}, 15000);
      assert.ok((memTools.tools || []).some((t) => t.name === 'board_read'), 'ext-agy-memory 应暴露 board_read 工具');
      const boardRes = await memoryClient.request(
        'tools/call',
        { name: 'board_read', arguments: { scope: 'global', keys: ['gemini-vibestudio-handoff'] } },
        15000
      );
      const boardTxt = ((boardRes && boardRes.content) || []).map((c) => c.text || '').join('\n');
      assert.ok(boardTxt.includes('Gemini-VibeStudio 3.0'), 'ext-agy-memory 应真实读出全局黑板归档');
      memoryClient.close();
      memoryClient = null;
    }

    // 同时验证跨 Agent 交接导入导出在此全栈仓库上的真实结果
    const expRes = await orch.exportSessionToHandoff(cssSess.id, { workspaceRoot: repoDir, alias: 'app' });
    assert.strictEqual(expRes.ok, true);
    const hfText = fs.readFileSync(expRes.filePath, 'utf8');
    assert.ok(hfText.includes('feat/fullstack-vibe'), '交接单应真实采集全栈仓分支 feat/fullstack-vibe');
    const impRes = orch.importHandoffToSession({ workspaceRoot: repoDir, alias: 'app', filePath: expRes.filePath });
    assert.strictEqual(impRes.ok, true);
    assert.ok(impRes.session.messages[0].text.includes('feat/fullstack-vibe'));

    console.log('\n[PASS] Gemini-VibeStudio 3.0 全栈 VibeCoding（前后端改码/SQLite+MCP/构建+Java/Git风控/启停服务+真实浏览器/黑板与交接）7 阶段全部通过！');
  } finally {
    if (browserClient) browserClient.close();
    if (memoryClient) memoryClient.close();
    if (proxyMgr) proxyMgr.close();
    if (startedBgTaskId && fs.existsSync(tmpStudio)) {
      try {
        runPythonMcpBridge(tmpStudio, tmpHome, [
          `CE.bg_task(action="stop", task_id=${JSON.stringify(startedBgTaskId)})`,
        ]);
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n[FAIL]', err && err.stack ? err.stack : err);
    process.exit(1);
  });
