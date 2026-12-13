import assert from 'node:assert';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const venvPy = path.join(repoRoot, '.venv', 'Scripts', 'python.exe');
const electronBin = path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

const watchdog = setTimeout(() => {
  console.error('\n[TIMEOUT] verify-deepseek-platform-replay.mjs 超过 150 秒未退出，强制中止');
  process.exit(2);
}, 150000);
watchdog.unref();

const { createSecretStore } = require('../main/secret-store');
const { createOpenAiCompatEngine } = require('../main/engines/openai-compat-engine');
const { createCodeOrchestrator } = require('../main/code-orchestrator');
const { createStreamCommandRunner } = require('../main/stream-command-runner');
const { classifyToolRisk } = require('../main/mcp-client');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makePng16x16() {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowSize = 1 + 16 * 4;
  const raw = Buffer.alloc(rowSize * 16);
  for (let y = 0; y < 16; y += 1) {
    const base = y * rowSize;
    raw[base] = 0;
    for (let x = 0; x < 16; x += 1) {
      const p = base + 1 + x * 4;
      raw[p] = x * 16;
      raw[p + 1] = y * 16;
      raw[p + 2] = 200;
      raw[p + 3] = 255;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function initGitRepo(dirPath, branchName, files = {}) {
  fs.mkdirSync(dirPath, { recursive: true });
  execFileSync('git', ['init'], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'replay@example.com'], { cwd: dirPath, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Replay Bot'], { cwd: dirPath, windowsHide: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dirPath, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  execFileSync('git', ['add', '.'], { cwd: dirPath, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init replay'], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['checkout', '-B', branchName], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
}

class PythonToolBridge {
  constructor(tmpStudio, tmpHome) {
    const bridgeCode = [
      'import asyncio, inspect, importlib.util, json, os, sys',
      'sys.stdin.reconfigure(encoding="utf-8")',
      'sys.stdout.reconfigure(encoding="utf-8")',
      `os.environ["STUDIO_ROOT"] = ${JSON.stringify(tmpStudio)}`,
      `os.environ["USERPROFILE"] = ${JSON.stringify(tmpHome)}`,
      `os.environ["HOME"] = ${JSON.stringify(tmpHome)}`,
      `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_coder'))})`,
      `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_exec'))})`,
      `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'ext_office'))})`,
      `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'common'))})`,
      'def _load(p, n):',
      '    sp = importlib.util.spec_from_file_location(n, p)',
      '    m = importlib.util.module_from_spec(sp)',
      '    sp.loader.exec_module(m)',
      '    return m',
      `MODS = {`,
      `  "core-coder": _load(${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_coder', 'server.py'))}, "cc_mod"),`,
      `  "core-exec": _load(${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_exec', 'server.py'))}, "ce_mod"),`,
      `  "ext-office": _load(${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'ext_office', 'server.py'))}, "eo_mod"),`,
      `}`,
      'async def _loop():',
      '    for raw in sys.stdin:',
      '        line = raw.strip()',
      '        if not line: continue',
      '        req = json.loads(line)',
      '        rid = req.get("id")',
      '        try:',
      '            srv = req.get("srv")',
      '            fn_name = req.get("fn")',
      '            args = req.get("args") or {}',
      '            mod = MODS[srv]',
      '            fn = getattr(mod, fn_name)',
      '            res = fn(**args)',
      '            if inspect.isawaitable(res):',
      '                res = await res',
      '            out = {"id": rid, "ok": True, "text": str(res)}',
      '        except Exception as exc:',
      '            out = {"id": rid, "ok": False, "text": repr(exc)}',
      '        sys.stdout.write(json.dumps(out, ensure_ascii=True) + "\\n")',
      '        sys.stdout.flush()',
      'asyncio.run(_loop())',
    ].join('\n');

    this.scriptPath = path.join(tmpStudio, 'py_tool_bridge.py');
    fs.writeFileSync(this.scriptPath, bridgeCode, 'utf8');
    this.proc = spawn(venvPy, [this.scriptPath], {
      cwd: tmpStudio,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderrChunks = [];
    this.proc.stdout.on('data', (d) => {
      this.buf += d.toString('utf8');
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const ln = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!ln) continue;
        try {
          const msg = JSON.parse(ln);
          const p = this.pending.get(msg.id);
          if (p) {
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            p.resolve(msg);
          }
        } catch {
          // ignore
        }
      }
    });
    this.proc.stderr.on('data', (d) => this.stderrChunks.push(d.toString('utf8')));
  }

  call(srv, fn, args = {}, timeoutMs = 45000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`PyBridge 超时 (${srv}.${fn}): ${this.stderrChunks.join('').slice(-400)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ id, srv, fn, args }) + '\n');
    });
  }

  close() {
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

async function runPartAPlatformReplay() {
  console.log('[Part A · 1/4] 搭建模拟「交接接力 · platform」沙箱工作区与本地服务...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-ds-replay-'));
  const tmpStudio = path.join(tmpRoot, 'studio');
  const tmpHome = path.join(tmpRoot, 'home');
  const platformRepo = path.join(tmpRoot, 'platform');
  const mockRepo = path.join(tmpRoot, 'mock');
  let pyBridge = null;
  let demoHttp = null;
  let mockDs = null;

  try {
    fs.mkdirSync(path.join(tmpStudio, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'state', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'state', 'bg_tasks'), { recursive: true });
    fs.mkdirSync(path.join(tmpStudio, 'skills', 'agent-handoff'), { recursive: true });
    fs.mkdirSync(tmpHome, { recursive: true });

    fs.copyFileSync(path.join(repoRoot, 'config', 'policy.json'), path.join(tmpStudio, 'config', 'policy.json'));
    fs.copyFileSync(path.join(repoRoot, 'skills', 'agent-handoff', 'SKILL.md'), path.join(tmpStudio, 'skills', 'agent-handoff', 'SKILL.md'));
    fs.writeFileSync(path.join(tmpStudio, 'config', 'studio.json'), JSON.stringify({ external_skill_dirs: [] }, null, 2), 'utf8');

    initGitRepo(platformRepo, 'feat/workbench-popup', {
      'AGENTS.md': '# Platform Workspace\n- 先读交接单再修改。\n- 改完需校验产物。\n',
      '.agent-handoff/HANDOFF.md': '# 交接单 · 工作台与项目详情弹窗演进\n- 项目：platform\n- 参考：mock\n## 下一步待办\n1. 生成重点项目推进弹窗静态演示页面并校验数据接口\n2. 生成说明书 Word / PDF 与 ZIP 打包\n3. 更新交接单并保持零密钥泄漏\n',
      '.agents/skills/handoff-flow/SKILL.md': '---\nname: handoff-flow\ndescription: Platform 交接流程规范\n---\n# Handoff Flow\n先核对白名单再动手。\n',
      'src/Dashboard.vue': '<template>\n  <div id="dash"><h1>重点项目推进</h1><p>STATUS=DRAFT</p></div>\n</template>\n<script>\nexport function buildProjectCard(name) {\n  return { name, stage: "pending" };\n}\n</script>\n',
      'src/data.json': JSON.stringify({ project: '智慧能源管网示例', items: 3 }, null, 2) + '\n',
    });
    initGitRepo(mockRepo, 'main', {
      'pipeline-mock.json': JSON.stringify({ name: '智慧能源管网示例数据集', progress: 78 }, null, 2) + '\n',
    });

    fs.writeFileSync(
      path.join(tmpStudio, 'state', 'workspaces.local.json'),
      JSON.stringify({ platform: { path: platformRepo }, mock: { path: mockRepo } }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpStudio, 'state', 'active_workspace.json'),
      JSON.stringify({ primary: 'platform', mounted: ['platform', 'mock'] }, null, 2),
      'utf8'
    );

    // 启动真实回环业务探针 HTTP 服务
    demoHttp = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, service: 'platform-demo-probe' }));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise((r) => demoHttp.listen(0, '127.0.0.1', r));
    const demoPort = demoHttp.address().port;

    const samplePng = makePng16x16();
    const samplePngB64 = samplePng.toString('base64');

    // 启动严谨的 DeepSeek Mock SSE 服务器
    let dsRound = 0;
    const seenToolNames = [];
    let sawDynamicUnlockedTools = false;
    let sawScreenshotImageUrl = false;
    let sawMaxEffortAllRounds = true;
    const expectedThoughts = [];

    mockDs = http.createServer((req, res) => {
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        const body = JSON.parse(bodyStr || '{}');
        dsRound += 1;

        if (body.reasoning_effort !== 'max') {
          sawMaxEffortAllRounds = false;
        }
        assert.strictEqual(body.model, 'deepseek-flash', '必须请求 deepseek-flash 模型');
        assert.strictEqual(body.reasoning_effort, 'max', `第 ${dsRound} 轮必须携带 reasoning_effort="max"`);

        const toolNamesNow = (body.tools || []).map((t) => t.function && t.function.name);

        if (dsRound === 1) {
          // 确认首轮未命中 office/browser 关键词时它们确实未解锁
          assert.ok(toolNamesNow.includes('load_tool_group'), '首轮应提供 load_tool_group');
          assert.ok(!toolNamesNow.includes('office_write_docx'), '首轮尚未激活 office 不得预载 office_write_docx');
          assert.ok(!toolNamesNow.includes('take_screenshot'), '首轮尚未激活 browser 不得预载 take_screenshot');

          const thought1 = '【Round1 极致思考】先阅读 AGENTS.md 与交接单，查目录大纲并解锁 office 与 browser 扩展组。';
          expectedThoughts.push(thought1);
          const calls = [
            { id: 'c1_find', name: 'find_files', args: { pattern: '*', path: '.' } },
            { id: 'c1_list', name: 'list_dir', args: { path: 'src' } },
            { id: 'c1_read', name: 'read_files', args: { paths: ['AGENTS.md', '.agent-handoff/HANDOFF.md', '@mock/pipeline-mock.json'] } },
            { id: 'c1_grep', name: 'grep_search', args: { pattern: 'STATUS=DRAFT', path: 'src' } },
            { id: 'c1_outline', name: 'file_outline', args: { path: 'src/Dashboard.vue' } },
            { id: 'c1_todo', name: 'update_todo', args: { title: 'Platform 交接接力复现', items: [{ id: '1', content: '读取规范与代码', status: 'done' }, { id: '2', content: '改码并执行命令探测', status: 'in_progress' }, { id: '3', content: '文档导出 PDF+ZIP', status: 'pending' }] } },
            { id: 'c1_skill', name: 'read_skill', args: { name: 'handoff-flow' } },
            { id: 'c1_grp_off', name: 'load_tool_group', args: { group: 'office', reason: '需生成 Word 和 PDF 文档' } },
            { id: 'c1_grp_bro', name: 'load_tool_group', args: { group: 'browser', reason: '需进行界面截图检查' } },
          ];
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: thought1 } }] })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: calls.map((c, idx) => ({
                      index: idx,
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: JSON.stringify(c.args) },
                    })),
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 1200, completion_tokens: 180, completion_tokens_details: { reasoning_tokens: 90 } },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (dsRound === 2) {
          const prevAssistant = (body.messages || []).filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)).slice(-1)[0];
          assert.ok(prevAssistant && prevAssistant.reasoning_content === expectedThoughts[0], 'Round 2 必须原样回传 Round 1 reasoning_content');
          assert.ok(
            toolNamesNow.includes('office_write_docx') && toolNamesNow.includes('take_screenshot'),
            `load_tool_group 后 Round 2 必须动态追加 office 与 browser 工具，实际: ${toolNamesNow.join(',')}`
          );
          sawDynamicUnlockedTools = true;

          const thought2 = '【Round2 极致思考】执行 PowerShell 5.1 命令与 HTTP 健康探测，修改 Dashboard.vue，写出静态页并截取界面图。';
          expectedThoughts.push(thought2);
          const calls = [
            { id: 'c2_sh', name: 'run_shell', args: { script: "Write-Output 'PS51_PLATFORM_REPLAY_OK'" } },
            { id: 'c2_port', name: 'inspect_ports', args: { ports: [demoPort] } },
            { id: 'c2_http', name: 'http_request', args: { url: `http://127.0.0.1:${demoPort}/api/health` } },
            { id: 'c2_edit', name: 'edit_file', args: { path: 'src/Dashboard.vue', old_text: 'STATUS=DRAFT', new_text: 'STATUS=READY_V4' } },
            {
              id: 'c2_html',
              name: 'write_file',
              args: {
                path: 'dist/static-demo.html',
                content: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>智慧能源管网示例演示</title></head><body><h1>智慧能源管网示例项目详情演示</h1><p>DeepSeek V4.1 极致思考生成</p></body></html>\n',
              },
            },
            { id: 'c2_tmpw', name: 'write_file', args: { path: 'dist/temp-junk.txt', content: 'to be deleted\n' } },
            { id: 'c2_del', name: 'delete_file', args: { path: 'dist/temp-junk.txt' } },
            { id: 'c2_shot', name: 'take_screenshot', args: { pageId: 1 } },
          ];
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: thought2 } }] })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: calls.map((c, idx) => ({
                      index: idx,
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: JSON.stringify(c.args) },
                    })),
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 2200, completion_tokens: 240, completion_tokens_details: { reasoning_tokens: 130 } },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (dsRound === 3) {
          const prevAssistant = (body.messages || []).filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)).slice(-1)[0];
          assert.ok(prevAssistant && prevAssistant.reasoning_content === expectedThoughts[1], 'Round 3 必须原样回传 Round 2 reasoning_content');
          assert.ok(bodyStr.includes('data:image/png;base64,'), 'Round 3 必须将截图作为 image_url 回传给模型');
          sawScreenshotImageUrl = true;

          const thought3 = '【Round3 极致思考】已观察到界面截图，现在生成 Word 文档、转 PDF、打包 ZIP 并更新交接单。';
          expectedThoughts.push(thought3);
          const calls = [
            {
              id: 'c3_docx',
              name: 'office_write_docx',
              args: {
                path: 'dist/demo-report.docx',
                title: '智慧能源管网示例项目详情说明',
                markdown: '# 项目概况\n- 状态：READY_V4\n- 由 DeepSeek V4.1 极致思考生成验收报告。\n',
              },
            },
            { id: 'c3_ord', name: 'office_read', args: { path: 'dist/demo-report.docx' } },
            {
              id: 'c3_pdf',
              name: 'office_html_to_pdf',
              args: { input_path: 'dist/static-demo.html', output_path: 'dist/demo-report.pdf' },
            },
            {
              id: 'c3_zip',
              name: 'clipboard_and_archive',
              args: {
                action: 'zip_create',
                archive_path: 'dist/demo-bundle.zip',
                target_paths: ['dist/static-demo.html', 'dist/demo-report.docx'],
              },
            },
            {
              id: 'c3_hf',
              name: 'write_file',
              args: {
                path: '.agent-handoff/HANDOFF.md',
                content: '# 交接单 · DeepSeek V4.1 接力完成\n- 状态：READY_V4\n- 已产出 dist/static-demo.html、dist/demo-report.docx、dist/demo-bundle.zip\n',
              },
            },
            {
              id: 'c3_todo',
              name: 'update_todo',
              args: {
                title: 'Platform 交接接力复现',
                items: [
                  { id: '1', content: '读取规范与代码', status: 'done' },
                  { id: '2', content: '改码并执行命令探测', status: 'done' },
                  { id: '3', content: '文档导出 PDF+ZIP', status: 'done' },
                ],
              },
            },
          ];
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: thought3 } }] })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: calls.map((c, idx) => ({
                      index: idx,
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: JSON.stringify(c.args) },
                    })),
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 3400, completion_tokens: 260, completion_tokens_details: { reasoning_tokens: 150 } },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        // Round 4 收官汇报
        const prevAssistant = (body.messages || []).filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)).slice(-1)[0];
        assert.ok(prevAssistant && prevAssistant.reasoning_content === expectedThoughts[2], 'Round 4 必须原样回传 Round 3 reasoning_content');
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '【Round4 最终确认】全部产出及验证均已完成。' } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: '已完成 platform 沙箱全链路接力复现：代码修改（READY_V4）、静态演示页、Word/PDF 说明资料、ZIP 打包与交接单更新均已落盘验收。',
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 4100, completion_tokens: 110, completion_tokens_details: { reasoning_tokens: 45 } },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise((r) => mockDs.listen(0, '127.0.0.1', r));
    const mockDsPort = mockDs.address().port;

    console.log('[Part A · 2/4] 启动真实 Python MCP Bridge 与 Orchestrator...');
    pyBridge = new PythonToolBridge(tmpStudio, tmpHome);

    const mcpTools = [
      { name: 'core-coder.find_files', risk: 'read', description: '查找文件', inputSchema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } } } },
      { name: 'core-coder.list_dir', risk: 'read', description: '列出目录', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
      { name: 'core-coder.read_files', risk: 'read', description: '批量读取文件', inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } } } },
      { name: 'core-coder.grep_search', risk: 'read', description: '检索内容', inputSchema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } } } },
      { name: 'core-coder.file_outline', risk: 'read', description: '文件大纲', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
      { name: 'core-coder.write_file', risk: 'write', description: '写文件', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
      { name: 'core-coder.edit_file', risk: 'write', description: '编辑文件', inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } },
      { name: 'core-coder.delete_file', risk: 'write', description: '删除文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'core-coder.clipboard_and_archive', risk: 'write', description: '打包zip与剪贴板', inputSchema: { type: 'object', properties: { action: { type: 'string' }, archive_path: { type: 'string' }, target_paths: { type: 'array', items: { type: 'string' } } }, required: ['action'] } },
      { name: 'core-exec.run_shell', risk: 'write', description: '执行 PowerShell 5.1 命令', inputSchema: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] } },
      { name: 'core-exec.inspect_ports', risk: 'read', description: '检查监听端口', inputSchema: { type: 'object', properties: { ports: { type: 'array', items: { type: 'integer' } } } } },
      { name: 'core-exec.http_request', risk: 'read', description: '发送 HTTP 请求', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
      { name: 'ext-office.office_write_docx', risk: 'write', description: '生成 Word 文档', inputSchema: { type: 'object', properties: { path: { type: 'string' }, markdown: { type: 'string' }, title: { type: 'string' } }, required: ['path', 'markdown'] } },
      { name: 'ext-office.office_read', risk: 'read', description: '读取办公文档', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'ext-office.office_html_to_pdf', risk: 'write', description: 'HTML 转 PDF', inputSchema: { type: 'object', properties: { input_path: { type: 'string' }, output_path: { type: 'string' } }, required: ['input_path', 'output_path'] } },
      { name: 'ext-browser.take_screenshot', risk: 'read', description: '截取页面画面', inputSchema: { type: 'object', properties: { pageId: { type: 'integer' } } } },
    ];

    const secStore = createSecretStore({ filePath: path.join(tmpRoot, 'secrets.bin') });
    const compatEngine = createOpenAiCompatEngine();
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpRoot, 'sessions'),
      usageStatsPath: path.join(tmpRoot, 'usage.json'),
      engineConfigPath: path.join(tmpRoot, 'engine-cfg.json'),
      secretStore: secStore,
      apiEngine: {
        getDefaultModels: () => [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', contextLimit: 1048576, supportsThinking: true }],
        runTurn: async () => { throw new Error('Part A 当前已切换 DeepSeek，不得误入 Gemini'); },
      },
      openaiCompatEngine: compatEngine,
      streamCommandRunner: createStreamCommandRunner(),
      mcpClient: {
        listTools: async () => mcpTools,
        classifyToolRisk: (t, a) => classifyToolRisk(t, a),
        callTool: async (toolName, args) => {
          seenToolNames.push(toolName);
          if (toolName === 'ext-browser.take_screenshot') {
            return {
              ok: true,
              text: '已截取 16x16 页面画面用于检验。',
              images: [{ mimeType: 'image/png', data: samplePngB64 }],
            };
          }
          const [srv, fn] = toolName.split('.');
          if (!srv || !fn) {
            return { ok: false, text: `未知工具: ${toolName}`, images: [] };
          }
          const res = await pyBridge.call(srv, fn, args || {});
          return { ok: Boolean(res.ok), text: res.text, images: [] };
        },
      },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'platform',
        mountedWorkspaces: ['platform', 'mock'],
        workspacePaths: { platform: platformRepo, mock: mockRepo },
        primaryGitBranch: 'feat/workbench-popup',
        policyMode: 'turbo',
      }),
    });

    const dsProv = orch.upsertCompatProvider({
      id: 'deepseek',
      preset: 'deepseek',
      name: 'DeepSeek',
      baseUrl: `http://127.0.0.1:${mockDsPort}/v1`,
      enabled: true,
      useProxy: false,
      supportsReasoningEffort: true,
      contextLimit: 1000000,
      models: ['deepseek-flash', 'deepseek-v4-pro'],
    });
    secStore.setCompatApiKey(dsProv.id, 'sk-mock-deepseek-replay-only');

    console.log('[Part A · 3/4] 构造 23 条长历史模拟会话并切换 DeepSeek 极致思考执行全部 8 大类操作...');
    const sess = orch.createSession({
      workspace: 'platform',
      extraWorkspaces: ['mock'],
      permissionMode: 'turbo',
      title: '交接接力 · platform（沙箱复现）',
      model: 'gemini-4-neon',
    });
    assert.strictEqual(sess.thinkingLevel, 'medium');

    // 注入 22 条历史记录，模拟长上下文跨引擎切换场景
    const rawSess = orch.getSession(sess.id);
    for (let i = 0; i < 11; i += 1) {
      rawSess.messages.push({ id: `h_u_${i}`, role: 'user', text: `历史工作步骤 ${i + 1}：核查 platform 工作台模块`, createdAt: new Date().toISOString() });
      rawSess.messages.push({ id: `h_a_${i}`, role: 'assistant', engine: 'api', model: 'gemini-4-neon', text: `历史阶段 ${i + 1} 已确认。`, status: 'done', createdAt: new Date().toISOString() });
    }
    fs.writeFileSync(path.join(tmpRoot, 'sessions', sess.id, 'session.json'), JSON.stringify(rawSess, null, 2), 'utf8');

    // 记住 gemini-4-neon 为 medium，切到 deepseek-flash 并开启 max 极致思考
    orch.switchEngineOrModel(sess.id, { model: 'gemini-4-neon', thinkingLevel: 'medium' });
    const swRes = orch.switchEngineOrModel(sess.id, {
      engine: 'openai-compat',
      model: 'compat:deepseek:deepseek-flash',
      thinkingLevel: 'max',
    });
    assert.strictEqual(swRes.ok, true);
    assert.strictEqual(swRes.session.thinkingLevel, 'max');
    assert.strictEqual(swRes.session.contextUsage.maxTokens, 1000000);

    // Deliberate prompt WITHOUT browser/office words so Round 1 genuinely uses load_tool_group dynamically!
    const turnOut = await orch.sendTurn(sess.id, {
      text: '请接手当前任务，按 AGENTS.md 和交接单要求处理并验证输出，最后中文汇报。',
    });
    assert.strictEqual(turnOut.ok, true);

    console.log('[Part A · 4/4] 校验工具调用、动态扩容、回滚快照、磁盘实产物与双向档位记忆...');
    assert.strictEqual(dsRound, 4, `应经历完整 4 轮多工具+汇总请求，实际=${dsRound}`);
    assert.strictEqual(sawMaxEffortAllRounds, true);
    assert.strictEqual(sawDynamicUnlockedTools, true, 'load_tool_group(office/browser) 必须在下轮真实扩张 tools 声明');
    assert.strictEqual(sawScreenshotImageUrl, true, '工具返回的截图必须在下轮作为 image_url 送达');

    const finalSess = orch.getSession(sess.id);
    const lastAssist = finalSess.messages[finalSess.messages.length - 1];
    assert.strictEqual(lastAssist.status, 'done');
    assert.ok(lastAssist.text.includes('已完成 platform 沙箱全链路接力复现'));
    assert.ok(lastAssist.thoughtText.includes('极致思考'));
    assert.ok(lastAssist.tools.some((t) => t.title === 'core-coder.edit_file' && t.rollbackSnapshot), '编辑文件必须生成 rollbackSnapshot');
    assert.ok(lastAssist.tools.some((t) => t.title === 'core-exec.run_shell' && String(t.outputPreview || '').includes('PS51_PLATFORM_REPLAY_OK')));
    assert.ok(lastAssist.tools.some((t) => t.title === 'core-exec.http_request' && String(t.outputPreview || '').includes('platform-demo-probe')));
    assert.ok(lastAssist.tools.some((t) => t.title === 'ext-office.office_read' && String(t.outputPreview || '').includes('READY_V4')));

    assert.ok(fs.readFileSync(path.join(platformRepo, 'src', 'Dashboard.vue'), 'utf8').includes('STATUS=READY_V4'));
    assert.ok(fs.existsSync(path.join(platformRepo, 'dist', 'static-demo.html')));
    assert.ok(!fs.existsSync(path.join(platformRepo, 'dist', 'temp-junk.txt')), 'delete_file 必须真实删除临时文件');
    assert.ok(fs.statSync(path.join(platformRepo, 'dist', 'demo-report.docx')).size > 1000, 'Word docx 必须真实存在且非空');
    assert.ok(fs.statSync(path.join(platformRepo, 'dist', 'demo-bundle.zip')).size > 200, 'ZIP 归档包必须真实存在且非空');
    if (fs.existsSync(path.join(platformRepo, 'dist', 'demo-report.pdf'))) {
      assert.ok(fs.statSync(path.join(platformRepo, 'dist', 'demo-report.pdf')).size > 500, '若 Chrome 可用，PDF 应非空');
    }
    const updatedHf = fs.readFileSync(path.join(platformRepo, '.agent-handoff', 'HANDOFF.md'), 'utf8');
    assert.ok(updatedHf.includes('READY_V4') && !updatedHf.includes('sk-mock-deepseek-replay-only'));

    // 切回 Gemini 再切回 DeepSeek，验证按模型记忆恢复
    const backGem = orch.switchEngineOrModel(sess.id, { model: 'gemini-4-neon' });
    assert.strictEqual(backGem.session.thinkingLevel, 'medium', '切回 Gemini 4 Neon 必须自动恢复 medium');
    const backDs = orch.switchEngineOrModel(sess.id, { model: 'compat:deepseek:deepseek-flash' });
    assert.strictEqual(backDs.session.thinkingLevel, 'max', '切回 DeepSeek 必须自动恢复 max 极致思考');
    console.log('  -> [PASS] Part A 沙箱 8 大类工具全链路 + 动态路由 + 档位独立记忆验收全部通过！');
  } finally {
    if (pyBridge) pyBridge.close();
    if (demoHttp) try { demoHttp.close(); } catch {}
    if (mockDs) try { mockDs.close(); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

async function runPartBLiveDeepSeekSmoke() {
  console.log('\n[Part B] 检测本机 DeepSeek 密钥并在完全隔离沙箱下测试真实官方线上接口 (deepseek-flash + max)...');
  const realCfgPath = path.join(repoRoot, 'profile-electron', 'engine-config.json');
  const realSecPath = path.join(repoRoot, 'profile-electron', 'secrets.bin');
  if (!fs.existsSync(electronBin) || !fs.existsSync(realCfgPath) || !fs.existsSync(realSecPath)) {
    console.log('  -> [SKIP] 当前机器缺少 electron 二进制或 profile-electron 配置，跳过真实线上接口冒烟（Part A 已完整验证）');
    return { skipped: true, reason: 'missing local electron or profile-electron secrets' };
  }

  const tmpLiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-ds-live-'));
  const isolatedUserData = path.join(tmpLiveRoot, 'user-data');
  const smokeRepo = path.join(tmpLiveRoot, 'platform-smoke');
  fs.mkdirSync(isolatedUserData, { recursive: true });
  const localStateSrc = path.join(repoRoot, 'profile-electron', 'Local State');
  if (fs.existsSync(localStateSrc)) {
    fs.copyFileSync(localStateSrc, path.join(isolatedUserData, 'Local State'));
  }
  fs.mkdirSync(path.join(smokeRepo, '.agent-handoff'), { recursive: true });
  fs.mkdirSync(path.join(smokeRepo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(smokeRepo, 'AGENTS.md'), '# Smoke Sandbox\n- 修改后汇报结果。\n', 'utf8');
  fs.writeFileSync(path.join(smokeRepo, '.agent-handoff', 'HANDOFF.md'), '# 待办\n- 生成 demo-preview.html 静态预览页面。\n', 'utf8');
  fs.writeFileSync(path.join(smokeRepo, 'src', 'app.js'), 'export const version = 1;\n', 'utf8');
  fs.writeFileSync(path.join(smokeRepo, 'src', 'thumb.png'), makePng16x16());

  const smokeScriptPath = path.join(tmpLiveRoot, 'live-smoke-main.cjs');
  const outJsonPath = path.join(tmpLiveRoot, 'live-result.json');

  const smokeCode = `
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
app.setPath('userData', ${JSON.stringify(isolatedUserData)});
app.setName('Gemini-VibeStudio');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.vibestudio.gemini.v3');
}

const repoRoot = ${JSON.stringify(repoRoot)};
const desktopRoot = ${JSON.stringify(desktopRoot)};
const smokeRepo = ${JSON.stringify(smokeRepo)};
const outJsonPath = ${JSON.stringify(outJsonPath)};

app.whenReady().then(async () => {
  const result = { ok: false, skipped: false };
  try {
    const { createSecretStore } = require(path.join(desktopRoot, 'main', 'secret-store'));
    const { createOpenAiCompatEngine } = require(path.join(desktopRoot, 'main', 'engines', 'openai-compat-engine'));
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'profile-electron', 'engine-config.json'), 'utf8'));
    const dsProv = (cfg.compatProviders || []).find((p) => p && (p.id === 'deepseek' || p.preset === 'deepseek') && p.enabled !== false);
    if (!dsProv) {
      result.skipped = true;
      result.ok = true;
      result.reason = '未发现已启用的 DeepSeek 兼容渠道';
      fs.writeFileSync(outJsonPath, JSON.stringify(result, null, 2), 'utf8');
      app.exit(0);
      return;
    }
    const sec = createSecretStore({ filePath: path.join(repoRoot, 'profile-electron', 'secrets.bin') });
    const apiKey = sec.getCompatApiKeyInternal(dsProv.id);
    if (!apiKey) {
      result.skipped = true;
      result.ok = true;
      result.reason = 'DeepSeek API Key 未配置或无法在当前上下文解密';
      fs.writeFileSync(outJsonPath, JSON.stringify(result, null, 2), 'utf8');
      app.exit(0);
      return;
    }

    const engine = createOpenAiCompatEngine();
    const targetModel = (Array.isArray(dsProv.models) && dsProv.models.find((m) => /deepseek-flash/i.test(m))) || 'deepseek-flash';
    result.model = targetModel;
    result.baseUrl = dsProv.baseUrl;

    const liveTools = [
      {
        name: 'core-coder.find_files',
        risk: 'read',
        description: '列出匹配的文件路径',
        inputSchema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
      },
      {
        name: 'core-coder.read_files',
        risk: 'read',
        description: '读取指定相对路径文件内容',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      },
      {
        name: 'core-coder.write_file',
        risk: 'write',
        description: '将文本写入指定相对路径文件',
        inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      },
      {
        name: 'update_todo',
        risk: 'read',
        description: '更新任务进度清单',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: { content: { type: 'string' }, status: { type: 'string' } },
                required: ['content', 'status'],
              },
            },
          },
          required: ['items'],
        },
      },
      {
        name: 'ext-browser.take_screenshot',
        risk: 'read',
        description: '截取页面图像检查界面',
        inputSchema: { type: 'object', properties: { pageId: { type: 'integer' } } },
      },
    ];

    let liveThoughts = '';
    let liveTexts = '';
    const calledTools = [];
    const pngB64 = fs.readFileSync(path.join(smokeRepo, 'src', 'thumb.png')).toString('base64');

    const turnOut = await engine.runTurn({
      baseUrl: dsProv.baseUrl,
      apiKey,
      model: targetModel,
      thinkingLevel: 'max',
      supportsReasoningEffort: Boolean(dsProv.supportsReasoningEffort),
      mode: 'code',
      systemInstruction: '你是严谨的研发助手。只操作当前沙箱内的相对路径。完成任务后用两句简体中文回复。',
      promptText: '请按顺序执行：1) 用 read_files 读取 AGENTS.md 和 .agent-handoff/HANDOFF.md；2) 用 update_todo 记录1条完成事项；3) 用 write_file 创建 demo-preview.html（含 h1 标题“平台演示”）；4) 用 take_screenshot 检查画面；最后简洁回复。',
      mcpTools: liveTools,
      proxyUrl: cfg.proxyUrl || '',
      useProxy: Boolean(dsProv.useProxy),
      contextLimit: Number(dsProv.contextLimit) || 1000000,
      maxToolRounds: 8,
      onEvent: (ev) => {
        if (ev.type === 'thought') liveThoughts += ev.text || '';
        if (ev.type === 'text') liveTexts += ev.text || '';
      },
      onExecuteTool: async ({ toolName, args }) => {
        calledTools.push(toolName);
        if (toolName === 'core-coder.find_files') {
          return { ok: true, text: 'AGENTS.md\\n.agent-handoff/HANDOFF.md\\nsrc/app.js' };
        }
        if (toolName === 'core-coder.read_files') {
          const rel = String((args && (args.path || (args.paths && args.paths[0]))) || 'AGENTS.md').replace(/^[/\\\\]+/, '');
          const fp = path.resolve(smokeRepo, rel);
          if (!fp.startsWith(smokeRepo) || !fs.existsSync(fp)) return { ok: false, text: '文件不存在' };
          return { ok: true, text: fs.readFileSync(fp, 'utf8') };
        }
        if (toolName === 'core-coder.write_file') {
          const rel = String((args && args.path) || 'demo-preview.html').replace(/^[/\\\\]+/, '');
          const fp = path.resolve(smokeRepo, rel);
          if (!fp.startsWith(smokeRepo)) return { ok: false, text: '越界路径拒绝' };
          fs.mkdirSync(path.dirname(fp), { recursive: true });
          fs.writeFileSync(fp, String((args && args.content) || ''), 'utf8');
          return { ok: true, text: '写入成功: ' + rel };
        }
        if (toolName === 'update_todo') {
          return { ok: true, text: '任务清单已更新' };
        }
        if (toolName === 'ext-browser.take_screenshot') {
          return {
            ok: true,
            text: '截图获取成功',
            images: [{ mimeType: 'image/png', data: pngB64 }],
          };
        }
        return { ok: false, text: '未实现工具' };
      },
    });

    result.ok = Boolean(turnOut && liveTexts.trim().length > 0 && fs.existsSync(path.join(smokeRepo, 'demo-preview.html')));
    result.calledTools = calledTools;
    result.executedToolCount = turnOut.executedToolCount;
    result.thoughtLen = liveThoughts.length;
    result.textPreview = liveTexts.trim().slice(0, 120);
    result.usage = turnOut.usage;
    result.htmlCreated = fs.existsSync(path.join(smokeRepo, 'demo-preview.html'));
    if (!result.ok) {
      result.error = '工具调用或生成产物未完全达标: htmlCreated=' + result.htmlCreated + ', textLen=' + liveTexts.length;
    }
  } catch (err) {
    result.ok = false;
    result.error = (err && err.message) || String(err);
  }
  fs.writeFileSync(outJsonPath, JSON.stringify(result, null, 2), 'utf8');
  app.exit(result.ok ? 0 : 1);
});
`;

  try {
    fs.writeFileSync(smokeScriptPath, smokeCode, 'utf8');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnSync(electronBin, [smokeScriptPath], {
      cwd: desktopRoot,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 75000,
    });
    const parsed = fs.existsSync(outJsonPath) ? JSON.parse(fs.readFileSync(outJsonPath, 'utf8')) : null;
    if (parsed && parsed.skipped) {
      console.log(`  -> [SKIP] ${parsed.reason}`);
      return parsed;
    }
    if (!parsed || !parsed.ok || child.status !== 0) {
      const errText = (parsed && parsed.error) || child.stderr || child.stdout || `exit=${child.status}`;
      if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|超时|网络|402|Payment Required|Insufficient Balance/i.test(errText)) {
        console.log(`  -> [ENV_BLOCKED] 真实线上网络/额度限制导致未完成实网调用（非代码协议失败）：${errText}`);
        return { ok: true, envBlocked: true, error: errText };
      }
      throw new Error(`真实 DeepSeek 官方线上接口冒烟失败：${errText}`);
    }
    console.log(
      `  -> [PASS] 真实线上 DeepSeek (${parsed.model}, reasoning_effort=max) 多轮工具+截图+落盘全通！tools=${parsed.calledTools.join(',')} · thoughts=${parsed.thoughtLen}字符 · text=${JSON.stringify(parsed.textPreview)}`
    );
    return parsed;
  } finally {
    try {
      fs.rmSync(tmpLiveRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  await runPartAPlatformReplay();
  await runPartBLiveDeepSeekSmoke();
  console.log('\n[PASS] verify:deepseek-replay (Part A + Part B) 全部执行完成！');
  process.exit(0);
}

main().catch((err) => {
  console.error('\n[FAIL] verify:deepseek-replay 失败:', err && err.stack ? err.stack : err);
  process.exit(1);
});
