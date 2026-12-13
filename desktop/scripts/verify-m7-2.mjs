import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');

const {
  parseAndValidateCommand,
  validateShellScript,
  resolveSafeCwd,
  createStreamCommandRunner,
} = require('../main/stream-command-runner');
const { createGeminiApiEngine } = require('../main/engines/gemini-api-engine');
const { createSecretStore } = require('../main/secret-store');
const { createCodeOrchestrator } = require('../main/code-orchestrator');

async function testTimelineBlocksAndTodo() {
  console.log('[1/5] 测试真实时间轴 blocks[] 顺序穿插与 update_todo 动态清单...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-m72-tl-'));
  let sseStep = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      sseStep += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sseStep === 1) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: '先制定步骤并规划清单' },
                    { text: '好的，我先列出任务清单并读取文件。' },
                    {
                      functionCall: {
                        name: 'update_todo',
                        args: {
                          title: 'M7.2 联调清单',
                          items: [
                            { id: '1', content: '制定计划', status: 'done' },
                            { id: '2', content: '读取配置文件', status: 'in_progress' },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25, thoughtsTokenCount: 10 },
          })}\n\n`
        );
      } else if (sseStep === 2) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: '现在读取文件：' },
                    { functionCall: { name: 'read_files', args: { path: 'package.json' } } },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 20 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '全部读取并验证完成。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 160, candidatesTokenCount: 15 },
          })}\n\n`
        );
      }
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${server.address().port}` });
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    sec.setGeminiApiKey('AIzaMockKey1234567890');

    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      mcpClient: {
        listTools: async () => [
          { name: 'core-coder.read_files', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'read',
        callTool: async () => ({ ok: true, text: '{"name":"demo"}', images: [] }),
      },
      getWorkspaceContext: () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, policyMode: 'safe' }),
    });

    const sess = orch.createSession({ permissionMode: 'safe' });
    const res = await orch.sendTurn(sess.id, { text: '开始执行两步任务' });
    assert.strictEqual(res.ok, true);

    const blocks = res.message.blocks;
    assert.ok(Array.isArray(blocks) && blocks.length >= 6, `应记录真实穿插块序列，当前: ${blocks.length}`);
    const types = blocks.map((b) => b.type);
    // 期望大致顺序：thought -> text -> todo -> tool(update_todo) -> text -> tool(read_files) -> text
    const firstTextIdx = types.indexOf('text');
    const todoIdx = types.indexOf('todo');
    const secondTextIdx = types.indexOf('text', firstTextIdx + 1);
    const lastTextIdx = types.lastIndexOf('text');
    assert.ok(types[0] === 'thought', '首块应为 thought');
    assert.ok(firstTextIdx > 0 && todoIdx > firstTextIdx, '应在说明文字后插入 todo 块');
    assert.ok(secondTextIdx > todoIdx && lastTextIdx > secondTextIdx, '后续说明文字应独立成块与工具调用穿插');

    const loaded = orch.getSession(sess.id);
    assert.ok(loaded.todoState && loaded.todoState.title === 'M7.2 联调清单');
    assert.strictEqual(loaded.todoState.items.length, 2);
    assert.strictEqual(loaded.todoState.items[0].status, 'done');

    console.log('  -> 真实时间轴 blocks[] 穿插与 update_todo 持久化验证通过');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testAskQuestionFlowAndStop() {
  console.log('[2/5] 测试 ask_question 挂起/作答恢复与 stopTurn 取消防死锁...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-m72-ask-'));
  let sseStep = 0;
  let modelSawAnswer = false;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      sseStep += 1;
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (sseStep === 2 && bodyStr.includes('PostgreSQL')) {
        modelSawAnswer = true;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sseStep === 1 || sseStep === 3) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'ask_question',
                        args: {
                          title: '请选择数据库方案',
                          questions: [
                            {
                              question: '使用哪种存储引擎？',
                              options: ['PostgreSQL', 'SQLite'],
                              multiSelect: false,
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '好的，将按你的选择采用 PostgreSQL 继续设计。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 20 },
          })}\n\n`
        );
      }
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${server.address().port}` });
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    sec.setGeminiApiKey('AIzaMockKey1234567890');

    let orchRef = null;
    let mode = 'answer';
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      mcpClient: { listTools: async () => [], classifyToolRisk: () => 'read', callTool: async () => ({ ok: true, text: '' }) },
      getWorkspaceContext: () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, policyMode: 'safe' }),
      onEmitEvent: (ev) => {
        if (ev.type === 'session-updated' && ev.session) {
          for (const m of ev.session.messages || []) {
            for (const q of m.questions || []) {
              if (q && q.status === 'pending') {
                setImmediate(() => {
                  if (mode === 'answer') {
                    orchRef.answerQuestion(q.id, {
                      answers: [{ question: q.questions[0].question, selected: ['PostgreSQL'], customText: '开启连接池' }],
                      cancelled: false,
                    });
                  } else if (mode === 'stop') {
                    orchRef.stopTurn(ev.session.id);
                  }
                });
              }
            }
          }
        }
      },
    });
    orchRef = orch;

    const sess = orch.createSession({ permissionMode: 'safe' });
    const turn1 = await orch.sendTurn(sess.id, { text: '帮我选数据库' });
    assert.strictEqual(turn1.ok, true);
    assert.strictEqual(modelSawAnswer, true, '用户选择结果必须准确回传模型');
    assert.ok(turn1.message.questions[0].status === 'answered');
    assert.ok(turn1.message.blocks.some((b) => b.type === 'question'));

    // 验证挂起中调用 stopTurn 可干净取消而不死锁
    mode = 'stop';
    const turn2 = await orch.sendTurn(sess.id, { text: '再问一次后停止' });
    assert.strictEqual(turn2.ok, false);
    assert.strictEqual(turn2.message.status, 'stopped');
    assert.strictEqual(turn2.message.questions[0].status, 'cancelled');

    console.log('  -> ask_question 挂起恢复与 stopTurn 取消验证通过');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testStreamCommandRunner() {
  console.log('[3/5] 测试 stream-command-runner 策略守卫、实时分片输出与中止进程树...');
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-cmd-'));
  try {
    // 1) 策略校验
    assert.strictEqual(parseAndValidateCommand('node --version').ok, true);
    assert.strictEqual(parseAndValidateCommand('node -e "1" && whoami').ok, false, 'run_command 必须拒绝链式符');
    assert.strictEqual(parseAndValidateCommand('whoami').ok, false, '非白名单命令必须拒绝');
    assert.strictEqual(parseAndValidateCommand('git push --force').ok, false, '高危 git 命令必须拒绝');
    assert.ok(validateShellScript('Invoke-Expression "ls"', [tmpWs]) !== null, 'run_shell 必须拦截 iex');
    assert.ok(validateShellScript('Remove-Item C:\\Windows\\Temp\\x -Recurse', [tmpWs]) !== null, '越界删除必须拦截');
    assert.strictEqual(resolveSafeCwd({ cwd: '../../etc', workspace: 'demo', workspacePaths: { demo: tmpWs } }).ok, false);

    // 2) 真实分片流式输出
    const streamScript = path.join(tmpWs, 'stream_test.js');
    const hangScript = path.join(tmpWs, 'hang_test.js');
    fs.writeFileSync(streamScript, 'console.log(111);\nsetTimeout(() => console.log(222), 80);\n', 'utf8');
    fs.writeFileSync(hangScript, 'console.log("START");\nsetInterval(() => {}, 1000);\n', 'utf8');

    const runner = createStreamCommandRunner();
    const chunks = [];
    const okRes = await runner.execute({
      toolName: 'run_command',
      args: { command: 'node stream_test.js', workspace: 'demo' },
      workspacePaths: { demo: tmpWs },
      primaryWorkspace: 'demo',
      onChunk: (c) => chunks.push(c),
    });
    assert.strictEqual(okRes.ok, true, `执行应成功，实际输出: ${okRes.text}`);
    assert.strictEqual(okRes.exitCode, 0);
    assert.ok(chunks.join('').includes('111') && chunks.join('').includes('222'));

    // 3) 实时中止正在运行的长时间命令
    const abortCtrl = new AbortController();
    const startMs = Date.now();
    const longPromise = runner.execute({
      toolName: 'run_command',
      args: { command: 'node hang_test.js', workspace: 'demo' },
      workspacePaths: { demo: tmpWs },
      primaryWorkspace: 'demo',
      signal: abortCtrl.signal,
      onChunk: (c) => {
        if (c.includes('START')) {
          setTimeout(() => abortCtrl.abort(), 60);
        }
      },
    });
    const abortRes = await longPromise;
    assert.strictEqual(abortRes.aborted, true, '中止信号必须终止子进程并标 aborted=true');
    assert.ok(Date.now() - startMs < 5000, '中止必须迅速结束，不能等待 180s 超时');

    // 4) 子进程继承管道时，主进程退出后在宽限期内自动释放管道且不误杀后台子进程
    const bgHoldJs = path.join(tmpWs, 'bg_hold.js');
    const bgPidFile = path.join(tmpWs, 'bg_hold.pid');
    const parentSpawnJs = path.join(tmpWs, 'parent_spawn_bg.js');
    fs.writeFileSync(
      bgHoldJs,
      `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(bgPidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`,
      'utf8'
    );
    fs.writeFileSync(
      parentSpawnJs,
      `const fs = require('fs'); const { spawn } = require('child_process'); const c = spawn(process.execPath, [${JSON.stringify(bgHoldJs)}], { detached: true, stdio: 'inherit' }); c.unref(); const wait = () => { if (fs.existsSync(${JSON.stringify(bgPidFile)})) { console.log('PARENT_DONE'); setTimeout(() => process.exit(0), 40); } else { setTimeout(wait, 20); } }; wait();\n`,
      'utf8'
    );

    let bgHoldPid = 0;
    try {
      const pipeStart = Date.now();
      const pipeRes = await runner.execute({
        toolName: 'run_command',
        args: { command: 'node parent_spawn_bg.js', workspace: 'demo' },
        workspacePaths: { demo: tmpWs },
        primaryWorkspace: 'demo',
        exitGraceMs: 250,
      });
      assert.strictEqual(pipeRes.ok, true, `主命令 exit 0 必须按成功返回: ${pipeRes.text}`);
      assert.strictEqual(pipeRes.exitCode, 0);
      assert.strictEqual(pipeRes.pipeInherited, true, '子进程继承 stdout 时应触发宽限释放 pipeInherited=true');
      assert.ok(pipeRes.text.includes('PARENT_DONE'), '必须保留主命令真实输出');
      assert.ok(pipeRes.text.includes('已自动释放输出管道'));
      assert.ok(Date.now() - pipeStart < 5000, '不得死等 180s 超时');
      if (fs.existsSync(bgPidFile)) {
        bgHoldPid = Number(fs.readFileSync(bgPidFile, 'utf8').trim()) || 0;
        assert.ok(bgHoldPid > 0, '后台子进程 PID 应有效');
        process.kill(bgHoldPid, 0);
      }
    } finally {
      if (bgHoldPid > 0) {
        try { process.kill(bgHoldPid, 'SIGKILL'); } catch {}
      }
    }

    // 5) 前台常驻进程手动触发 detachSignal：不杀进程直接释放继续运行
    const detachCtrl = new AbortController();
    const detachStart = Date.now();
    let detachedPid = 0;
    try {
      const detachRes = await runner.execute({
        toolName: 'run_command',
        args: { command: 'node hang_test.js', workspace: 'demo' },
        workspacePaths: { demo: tmpWs },
        primaryWorkspace: 'demo',
        detachSignal: detachCtrl.signal,
        onChunk: (c) => {
          if (c.includes('START')) {
            setTimeout(() => detachCtrl.abort(), 60);
          }
        },
      });
      detachedPid = Number(detachRes.pid) || 0;
      assert.strictEqual(detachRes.ok, true, '转后台继续必须返回 ok=true');
      assert.strictEqual(detachRes.detached, true, '必须标记 detached=true');
      assert.strictEqual(detachRes.aborted, false);
      assert.ok(detachedPid > 0, '转后台应返回后台进程 PID');
      assert.ok(Date.now() - detachStart < 4000, '转后台必须立即返回');
      process.kill(detachedPid, 0);
    } finally {
      if (detachedPid > 0) {
        try { process.kill(detachedPid, 'SIGKILL'); } catch {}
      }
    }

    console.log('  -> 流式命令执行器策略拦截、实时流、exit宽限收口、转后台与树中止验证通过');
  } finally {
    await new Promise((r) => setTimeout(r, 120));
    fs.rmSync(tmpWs, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 });
  }
}

async function testOrchestratorCommandStreamingAndAbort() {
  console.log('[4/5] 测试 orchestrator 流式命令日志推送与单步 abortRunningTool...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-m72-orch-'));
  const wsDir = path.join(tmpDir, 'ws');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'hang_orch.js'), 'console.log("STREAM_READY");\nsetInterval(() => {}, 1000);\n', 'utf8');
  let sseStep = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      sseStep += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sseStep === 1) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'run_command',
                        args: { command: 'node hang_orch.js' },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 15 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '命令已按请求中止。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 15 },
          })}\n\n`
        );
      }
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${server.address().port}` });
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    sec.setGeminiApiKey('AIzaMockKey1234567890');
    const runner = createStreamCommandRunner();

    let sawStreamLog = false;
    let abortedOnce = false;
    let orchRef = null;
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      streamCommandRunner: runner,
      mcpClient: {
        listTools: async () => [
          { name: 'core-exec.run_command', description: '运行命令', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'write',
      },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'ws',
        mountedWorkspaces: ['ws'],
        workspacePaths: { ws: wsDir },
        policyMode: 'turbo',
      }),
      onEmitEvent: (ev) => {
        if (ev.type === 'session-stream' && ev.message) {
          for (const t of ev.message.tools || []) {
            if (t && t.streaming && String(t.streamLog || '').includes('STREAM_READY')) {
              sawStreamLog = true;
              if (!abortedOnce) {
                abortedOnce = true;
                orchRef.abortRunningTool(ev.sessionId, t.id);
              }
            }
          }
        }
      },
    });
    orchRef = orch;

    const sess = orch.createSession({ workspace: 'ws', permissionMode: 'turbo' });
    const res = await orch.sendTurn(sess.id, { text: '跑一个持续输出命令' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(sawStreamLog, true, '必须实时通过 session-stream 推送 streamLog 分片');
    assert.strictEqual(abortedOnce, true, '单步 abortRunningTool 必须生效');
    assert.strictEqual(res.message.tools[0].status, 'denied');
    console.log('  -> orchestrator 实时命令流推送与单步中止验证通过');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testOrchestratorDetachQueueAndInterrupt() {
  console.log('[4b/5] 测试 orchestrator 转后台、运行中排队续发、取消、立即插队与停止退回...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-m72-queue-'));
  const wsDir = path.join(tmpDir, 'ws');
  fs.mkdirSync(wsDir, { recursive: true });
  const srvPidFile = path.join(wsDir, 'bg_srv.pid');
  fs.writeFileSync(
    path.join(wsDir, 'bg_srv.js'),
    `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(srvPidFile)}, String(process.pid)); console.log('SRV_UP'); setInterval(() => {}, 1000);\n`,
    'utf8'
  );

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });

      if (bodyStr.includes('第2步检查接口')) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'QUEUED_FOLLOWUP_DONE' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 12 },
          })}\n\n`
        );
      } else if (bodyStr.includes('启动后台服务')) {
        if (bodyStr.includes('functionResponse')) {
          res.write(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text: '服务已转后台，准备下一轮检查。' }] }, finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 15 },
            })}\n\n`
          );
        } else {
          res.write(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ functionCall: { name: 'run_command', args: { command: 'node bg_srv.js' } } }] } }],
              usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 10 },
            })}\n\n`
          );
        }
      } else if (bodyStr.includes('挂起任务A') || bodyStr.includes('加急插队')) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'ask_question',
                        args: {
                          title: '暂停确认',
                          questions: [{ question: '是否继续？', options: ['继续'] }],
                        },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 110, candidatesTokenCount: 15 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'DEFAULT_OK' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 8 },
          })}\n\n`
        );
      }
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let bgSrvPid = 0;
  try {
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${server.address().port}` });
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    sec.setGeminiApiKey('AIzaMockKey1234567890');
    const runner = createStreamCommandRunner();

    const queueEvents = [];
    let orchRef = null;
    let s1Handled = false;
    let s2InitialPendingHandled = false;
    let s2UrgentPendingHandled = false;
    let s2StopPromise = null;

    const s1 = { id: null };
    const s2 = { id: null };

    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      streamCommandRunner: runner,
      mcpClient: {
        listTools: async () => [
          { name: 'core-exec.run_command', description: '运行命令', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'write',
      },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'ws',
        mountedWorkspaces: ['ws'],
        workspacePaths: { ws: wsDir },
        policyMode: 'turbo',
      }),
      onEmitEvent: (ev) => {
        if (ev.type === 'queue-updated') {
          queueEvents.push({ sid: ev.sessionId, len: (ev.queue || []).length });
        }
        if (ev.type === 'session-stream' && ev.sessionId === s1.id && !s1Handled && ev.message) {
          for (const t of ev.message.tools || []) {
            if (t && t.streaming && String(t.streamLog || '').includes('SRV_UP')) {
              s1Handled = true;
              setImmediate(async () => {
                const qRes = await orchRef.sendTurn(s1.id, { text: '第2步检查接口' });
                assert.strictEqual(qRes.ok, true);
                assert.strictEqual(qRes.queued, true);
                assert.strictEqual(orchRef.getQueuedTurns(s1.id).length, 1);
                const dRes = orchRef.detachRunningTool(s1.id, t.id);
                assert.strictEqual(dRes.ok, true);
              });
            }
          }
        }
        if (ev.type === 'session-updated' && ev.session && ev.session.id === s2.id) {
          const msgs = ev.session.messages || [];
          const hasUrgentUser = msgs.some((m) => m && m.role === 'user' && String(m.text || '').includes('加急插队'));
          const lastAsst = msgs[msgs.length - 1];
          const hasPendingQ = lastAsst && lastAsst.role === 'assistant' && (lastAsst.questions || []).some((q) => q && q.status === 'pending');

          if (!hasUrgentUser && hasPendingQ && !s2InitialPendingHandled) {
            s2InitialPendingHandled = true;
            setImmediate(async () => {
              const q1 = await orchRef.sendTurn(s2.id, { text: '低优1' });
              const q2 = await orchRef.sendTurn(s2.id, { text: '加急插队' });
              const q3 = await orchRef.sendTurn(s2.id, { text: '待删3' });
              assert.strictEqual(q1.queued && q2.queued && q3.queued, true);
              const cancelRes = orchRef.cancelQueuedTurn(s2.id, q3.queueItem.id);
              assert.strictEqual(cancelRes.ok, true);
              assert.strictEqual(cancelRes.queue.length, 2);
              const intRes = orchRef.interruptAndSendQueuedTurn(s2.id, q2.queueItem.id);
              assert.strictEqual(intRes.ok, true);
              assert.strictEqual(intRes.interrupted, true);
            });
          } else if (hasUrgentUser && hasPendingQ && !s2UrgentPendingHandled) {
            s2UrgentPendingHandled = true;
            setImmediate(() => {
              s2StopPromise = orchRef.stopTurn(s2.id);
            });
          }
        }
      },
    });
    orchRef = orch;

    // 验证 Case A：转后台 + 排队自动消费
    const sess1 = orch.createSession({ workspace: 'ws', permissionMode: 'turbo' });
    s1.id = sess1.id;
    const t1Res = await orch.sendTurn(s1.id, { text: '启动后台服务' });
    assert.strictEqual(t1Res.ok, true);
    assert.strictEqual(t1Res.message.tools[0].detached, true, '转后台工具必须标记 detached=true');
    assert.strictEqual(t1Res.message.tools[0].status, 'done');

    const waitUntil = async (fn, ms = 6000) => {
      const start = Date.now();
      while (Date.now() - start < ms) {
        if (fn()) return true;
        await new Promise((r) => setTimeout(r, 40));
      }
      return false;
    };

    const drained = await waitUntil(() => {
      const latest = orch.getSession(s1.id);
      return latest && latest.messages.some((m) => m.role === 'assistant' && m.status === 'done' && String(m.text || '').includes('QUEUED_FOLLOWUP_DONE'));
    });
    assert.strictEqual(drained, true, '第 1 轮结束后必须自动出队续发第 2 轮');
    assert.strictEqual(orch.getQueuedTurns(s1.id).length, 0);
    if (fs.existsSync(srvPidFile)) {
      bgSrvPid = Number(fs.readFileSync(srvPidFile, 'utf8').trim()) || 0;
      assert.ok(bgSrvPid > 0);
      process.kill(bgSrvPid, 0);
    }

    // 验证 Case B：取消 + 立即插队 + stopTurn 清队列退回
    const sess2 = orch.createSession({ workspace: 'ws', permissionMode: 'turbo' });
    s2.id = sess2.id;
    const t2Res = await orch.sendTurn(s2.id, { text: '挂起任务A' });
    assert.strictEqual(t2Res.message.status, 'stopped', '立即插队必须安全中止当前挂起轮');

    const urgentStopped = await waitUntil(() => {
      const latest = orch.getSession(s2.id);
      const hasUrgent = latest && latest.messages.some((m) => m.role === 'user' && String(m.text || '').includes('加急插队'));
      const last = latest && latest.messages[latest.messages.length - 1];
      return hasUrgent && last && last.role === 'assistant' && last.status === 'stopped' && s2StopPromise !== null;
    });
    assert.strictEqual(urgentStopped, true, '立即插队必须优先发起「加急插队」并可被 stopTurn 停止');
    const stopRes = await s2StopPromise;
    assert.strictEqual(stopRes.ok, true);
    assert.ok(Array.isArray(stopRes.restoredQueue) && stopRes.restoredQueue.length === 1 && stopRes.restoredQueue[0].text === '低优1', `停止后应退回剩余队列: ${JSON.stringify(stopRes)}`);
    assert.strictEqual(orch.getQueuedTurns(s2.id).length, 0);
    assert.ok(queueEvents.length >= 3, '应触发多次 queue-updated 事件');
    console.log('  -> orchestrator 转后台、运行中排队续发、取消、立即插队与停止退回验证通过');
  } finally {
    if (bgSrvPid > 0) {
      try { execFileSync('taskkill', ['/PID', String(bgSrvPid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
      try { process.kill(bgSrvPid, 'SIGKILL'); } catch {}
    }
    server.close();
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 }); } catch {}
  }
}

function testRendererZeroInlineAndCompatibility() {
  console.log('[5/5] 校验 M7.2 渲染层零内联事件与旧会话兜底兼容...');
  const rendererDir = path.join(desktopRoot, 'renderer');
  for (const name of fs.readdirSync(rendererDir)) {
    if (!/\.(html|js)$/i.test(name)) continue;
    const text = fs.readFileSync(path.join(rendererDir, name), 'utf8');
    assert.ok(!/\son(click|change|input)\s*=/i.test(text), `${name} 严禁包含内联事件`);
  }
  const cwCode = fs.readFileSync(path.join(rendererDir, 'code-workbench.js'), 'utf8');
  assert.ok(cwCode.includes('renderAssistantBlocks') && cwCode.includes('renderToolTimeline'), '必须同时保留时间轴与旧会话兜底渲染');
  assert.ok(cwCode.includes('renderTodoDock') && cwCode.includes('renderQuestionCard'), '必须包含 Todo 进度条与选择题卡片');
  console.log('  -> 渲染层零内联事件与兼容检查通过');
}

try {
  await testTimelineBlocksAndTodo();
  await testAskQuestionFlowAndStop();
  await testStreamCommandRunner();
  await testOrchestratorCommandStreamingAndAbort();
  await testOrchestratorDetachQueueAndInterrupt();
  testRendererZeroInlineAndCompatibility();
  console.log('\n[PASS] Gemini-VibeStudio 3.0 M7.2 全套自动化验收通过！');
} catch (err) {
  console.error('\n[FAIL]', err);
  process.exit(1);
}
