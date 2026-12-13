import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');

const watchdog = setTimeout(() => {
  console.error('\n[TIMEOUT] verify-e2e-vibe-handoff.mjs 超过 45 秒未退出，强制中止');
  process.exit(2);
}, 45000);
watchdog.unref();

const {
  hasConductorTracks,
  sanitizeHandoffText,
  resolveWorkspaceFromFilePath,
  scanAllWorkspacesHandoffs,
  buildWebHandoffCopyText,
  writeQuickHandoffSnapshot,
  getWorkspaceGitBranch,
} = require('../main/handoff-manager');
const { detectIntentGroups } = require('../main/tool-router');
const { suggestAllowPattern } = require('../main/command-whitelist');
const { createStreamCommandRunner } = require('../main/stream-command-runner');
const { createSecretStore } = require('../main/secret-store');
const { createGeminiApiEngine } = require('../main/engines/gemini-api-engine');
const { createCodeOrchestrator } = require('../main/code-orchestrator');
const {
  validateLocalPreviewUrl,
  createDevPreviewProxyManager,
} = require('../main/workspace-explorer');

function initGitRepo(dirPath, branchName, initialFiles = {}) {
  fs.mkdirSync(dirPath, { recursive: true });
  execFileSync('git', ['init'], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dirPath, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'E2E Tester'], { cwd: dirPath, windowsHide: true });
  for (const [rel, text] of Object.entries(initialFiles)) {
    const fp = path.join(dirPath, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, text, 'utf8');
  }
  execFileSync('git', ['add', '.'], { cwd: dirPath, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['checkout', '-B', branchName], { cwd: dirPath, windowsHide: true, stdio: 'ignore' });
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function runScenarioA(tmpRoot) {
  console.log('[1/3] 场景 A：Antigravity / WorkBuddy / VS Code → Gemini-VibeStudio 3.0 接棒...');

  const mainDir = path.join(tmpRoot, 'main-repo');
  const subDir = path.join(tmpRoot, 'sub-repo');
  const subV2Dir = path.join(tmpRoot, 'sub-repo-v2');

  initGitRepo(mainDir, 'main', { 'README.md': '# Main Repo\n主仓库说明\n', 'app.js': 'const v = 0;\n' });
  initGitRepo(subDir, 'feat/handoff-test', { 'note.txt': '副仓库关键约束：必须保留向后兼容\n' });
  initGitRepo(subV2Dir, 'feat/v2', { 'README.md': '# Sub v2\n' });

  const wsPaths = { main: mainDir, sub: subDir, sub2: subV2Dir };

  // 1) 同前缀路径最长匹配反推（sub-repo-v2 不得误匹配 sub）
  const v2Handoff = path.join(subV2Dir, '.agent-handoff', 'HANDOFF.md');
  fs.mkdirSync(path.dirname(v2Handoff), { recursive: true });
  fs.writeFileSync(v2Handoff, '# v2 测试交接\n', 'utf8');
  const hitV2 = resolveWorkspaceFromFilePath(v2Handoff, wsPaths);
  assert.strictEqual(hitV2.alias, 'sub2', `前缀相近目录必须命中 sub2，实际: ${hitV2.alias}`);

  // 2) 写入 sub-repo 外部交接单（含多种高危敏感凭证样本）+ TASKS.md + MEMORY.md
  const subHandoffDir = path.join(subDir, '.agent-handoff');
  fs.mkdirSync(subHandoffDir, { recursive: true });
  const subHandoffPath = path.join(subHandoffDir, 'HANDOFF.md');
  const leakGoogle = 'AIza' + 'SyTestFakeGoogleApiKey1234567890ABCD';
  const leakGhp = 'ghp_' + 'TestFakeGitHubTokenValue1234567890AB';
  const leakSk = 'sk-proj-TestFakeSecretKeyValue1234567890ABCD';
  const leakBearer = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9Fake';

  fs.writeFileSync(
    subHandoffPath,
    [
      '# 跨 Agent 任务交接单：副仓接口联调',
      '- 来源端: WorkBuddy IDE',
      `- 泄露样例1: ${leakGoogle}`,
      `- 泄露样例2: ${leakGhp}`,
      `- 泄露样例3: ${leakSk}`,
      `- 泄露样例4: ${leakBearer}`,
      '- 数据库配置: password="SuperSecretPassword99"',
      '## 剩余步骤',
      '1. 完成分页参数校验并补单元测试。',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(subHandoffDir, 'TASKS.md'),
    '- [x] 搭建基础路由\n- [ ] 完成分页参数校验 (T-202)\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(subHandoffDir, 'MEMORY.md'),
    '# 项目长期记忆\n- MEMORY_MARKER_7788: 所有接口返回必须带 requestId 字段。\n',
    'utf8'
  );

  // 3) 扫描与纯文本脱敏校验
  const scanned = scanAllWorkspacesHandoffs(wsPaths, 'main');
  const subEntry = scanned.find((x) => x.alias === 'sub');
  assert.ok(subEntry, '应扫描出 @sub 的交接单');
  const webCopy = buildWebHandoffCopyText(subHandoffPath, 'sub');
  assert.strictEqual(webCopy.ok, true);
  for (const secret of [leakGoogle, leakGhp, leakSk, 'SuperSecretPassword99', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9Fake']) {
    assert.ok(!webCopy.text.includes(secret), `Web 交接复制文本不得包含明文凭证: ${secret}`);
  }
  assert.ok(sanitizeHandoffText(leakBearer).includes('[已脱敏]'));

  // 4) 新开交接会话导入（验证自动反推 alias=sub、脱敏、TASKS.md 附入、MEMORY.md 命中及 20 轮不挤丢锚点）
  const sec = createSecretStore({ filePath: path.join(tmpRoot, 'sec-a.bin') });
  const orch = createCodeOrchestrator({
    sessionsDir: path.join(tmpRoot, 'sessions-a'),
    usageStatsPath: path.join(tmpRoot, 'usage-a.json'),
    engineConfigPath: path.join(tmpRoot, 'cfg-a.json'),
    secretStore: sec,
    apiEngine: createGeminiApiEngine({ baseUrl: 'http://127.0.0.1:9' }),
    mcpClient: { listTools: async () => [], classifyToolRisk: () => 'read' },
    getWorkspaceContext: () => ({
      primaryWorkspace: 'main',
      mountedWorkspaces: ['main', 'sub', 'sub2'],
      workspacePaths: wsPaths,
      primaryGitBranch: 'main',
      policyMode: 'safe',
    }),
  });

  const impRes = orch.importHandoffToSession({ sessionId: '', filePath: subHandoffPath });
  assert.strictEqual(impRes.ok, true, '指定 filePath 导入必须成功');
  assert.strictEqual(impRes.session.workspace, 'sub', `指定 filePath 新建会话应自动绑定 @sub，实际: ${impRes.session.workspace}`);

  // 4b) 多项目下仅指定首选 alias=sub 导入（不传 filePath）不得误读 @main，且超长交接单必须输出明确截断补读提示
  fs.mkdirSync(path.join(mainDir, '.agent-handoff'), { recursive: true });
  fs.writeFileSync(path.join(mainDir, '.agent-handoff', 'HANDOFF.md'), '# 主仓交接单\nMAIN_ONLY_MARKER\n', 'utf8');
  const impSubByAlias = orch.importHandoffToSession({ sessionId: '', filePath: '', workspaceRoot: subDir, alias: 'sub' });
  assert.strictEqual(impSubByAlias.ok, true);
  assert.strictEqual(impSubByAlias.session.workspace, 'sub');
  assert.ok(impSubByAlias.session.messages[0].text.includes('副仓接口联调'), '指定 @sub 导入不得误读 @main');
  assert.ok(!impSubByAlias.session.messages[0].text.includes('MAIN_ONLY_MARKER'));

  const longHandoffPath = path.join(tmpRoot, 'LONG_HANDOFF.md');
  fs.writeFileSync(longHandoffPath, `# 超长交接单\n${'A'.repeat(13000)}\nTAIL_VERIFY_CMD\n`, 'utf8');
  const impLong = orch.importHandoffToSession({ sessionId: '', filePath: longHandoffPath, alias: 'sub' });
  assert.strictEqual(impLong.ok, true);
  assert.ok(impLong.session.messages[0].text.includes('HANDOFF.md 超长已截断'), '超长交接单必须附加截断提示');
  assert.ok(impLong.session.messages[0].text.includes('read_files'), '超长截断提示必须引导调用 read_files 补读完整约束');

  const preloadCode = fs.readFileSync(path.join(desktopRoot, 'preload', 'shell-preload.js'), 'utf8');
  const ipcCode = fs.readFileSync(path.join(desktopRoot, 'main', 'mcp-ipc.js'), 'utf8');
  const wbCode = fs.readFileSync(path.join(desktopRoot, 'renderer', 'code-workbench.js'), 'utf8');
  assert.ok(preloadCode.includes('workspaceAlias'), 'shell-preload 必须透传 workspaceAlias');
  assert.ok(ipcCode.includes('workspaceAlias') && ipcCode.includes('validReqAlias'), 'mcp-ipc 必须优先尊重当前会话工作区别名');
  assert.ok(ipcCode.includes('matched.alias || (sess && sess.workspace) || validReqAlias'), '明确选定交接单文件时 matched.alias 应优先于旧会话绑定项目');
  assert.ok(wbCode.includes('importSessionHandoff(targetId, \'\', preferredWs)'), 'code-workbench 导入时必须带上当前会话项目别名');
  assert.ok(wbCode.includes('canReuseBlankActive'), '空白会话点击导入交接单应复用当前空白会话，保留已选模型与权限');
  const impMsg = impRes.session.messages[0];
  assert.strictEqual(impMsg.kind, 'handoff-import');
  assert.strictEqual(impMsg.meta.hasTasks, true, '应自动附入同目录 TASKS.md');
  assert.ok(impMsg.text.includes('T-202'), '导入正文应包含 TASKS.md 待办项');
  for (const secret of [leakGoogle, leakGhp, leakSk, 'SuperSecretPassword99']) {
    assert.ok(!impMsg.text.includes(secret), `导入会话不得保留敏感凭证: ${secret}`);
  }

  const brain = orch.inspectWorkspaceBrain(subDir);
  assert.ok(
    brain.rules.some((r) => /MEMORY\.md$/i.test(r.relPath)),
    'inspectWorkspaceBrain 应加载 .agent-handoff/MEMORY.md'
  );

  // 追加 20 轮普通消息，确认 buildApiHistoryFromSession 保留交接单锚点且配对 model 回复
  for (let i = 1; i <= 20; i += 1) {
    impRes.session.messages.push({ id: `u${i}`, role: 'user', text: `第 ${i} 轮追问` });
    impRes.session.messages.push({ id: `a${i}`, role: 'assistant', text: `第 ${i} 轮回答` });
  }
  impRes.session.messages.push({ id: 'u21', role: 'user', text: '最新一轮追问' });
  const hist = orch.buildApiHistoryFromSession(impRes.session);
  assert.strictEqual(hist[0].role, 'user');
  assert.ok(hist[0].parts[0].text.includes('T-202'), '超过 16 轮对话后仍必须保留首条交接单锚点');
  assert.strictEqual(hist[1].role, 'model', '交接单锚点后必须紧跟 model 确认回复，防止双 user 400');

  // 5) 工具意图路由
  assert.ok(
    detectIntentGroups('帮我查一下 Antigravity 记忆黑板里上次会话记录').includes('memory'),
    'memory 工具组正则应命中常见跨端检索表达'
  );

  console.log('  -> 场景 A 全部断言通过（路径反推、脱敏、TASKS.md、MEMORY.md、长对话锚点、路由命中）');
  return { mainDir, subDir, wsPaths };
}

async function runScenarioBC(tmpRoot, { mainDir, subDir, wsPaths }) {
  console.log('[2/3] 场景 B：VibeCoding 全流程（/plan 只读、@引用、Todo/Ask、Diff 审批+备份、多步顺序回滚、白名单+链式拦截、代理预览、/compact）...');

  let scriptIndex = 0;
  let capturedPlanPrompt = '';
  let capturedSystemInst = '';
  let checkpointsCreated = [];
  const sseQueue = [];

  function pushSseResponse(partsList, { finishReason = 'STOP' } = {}) {
    sseQueue.push({ partsList, finishReason });
  }

  const sseServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const parsed = JSON.parse(bodyStr || '{}');
      const isNonStreamGenerate = String(req.url || '').includes(':generateContent') && !String(req.url || '').includes('streamGenerateContent');

      if (isNonStreamGenerate) {
        const distilledMd = [
          '# 跨 Agent 任务交接单：全流程验收提纯版',
          '',
          `- 来源与工作区：${bodyStr.includes('feat/handoff-test') ? 'sub (feat/handoff-test)' : 'Gemini-VibeStudio 3.0'}`,
          '',
          '## 1. 任务总目标',
          '完成 VibeCoding 研发闭环与跨端交接单验证。',
          '',
          '## 2. 已完成工作与关键改动',
          '- 已核验只读分析、Diff 修改与安全命令执行。',
          '',
          '## 3. 已确认的决策与约束红线',
          '- 严禁写入明文密钥；保持 .git/info/exclude 忽略 .agent-handoff/。',
          '',
          '## 4. 未完成步骤（下一步行动清单）',
          '1. 在下一客户端继续验证剩余接口。',
        ].join('\n');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: distilledMd }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 240, candidatesTokenCount: 90 },
          })
        );
        return;
      }

      const next = sseQueue[scriptIndex] || { partsList: [{ text: '已完成。' }], finishReason: 'STOP' };
      scriptIndex += 1;

      if (bodyStr.includes('PLAN_PROBE_TAG')) {
        capturedPlanPrompt = JSON.stringify(parsed.contents || []);
        capturedSystemInst = JSON.stringify(parsed.systemInstruction || {});
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { parts: next.partsList },
              finishReason: next.finishReason,
            },
          ],
          usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 40, thoughtsTokenCount: 15 },
        })}\n\n`
      );
      res.end();
    });
  });
  await new Promise((r) => sseServer.listen(0, '127.0.0.1', r));

  // 启动一个本地 mock Vite 开发服务器测回环反向代理与 console 桥注入
  const devUpstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>DevMock</title></head><body><h1>Mock Vite App</h1></body></html>');
  });
  await new Promise((r) => devUpstream.listen(0, '127.0.0.1', r));
  const devProxyMgr = createDevPreviewProxyManager();

  try {
    const sec = createSecretStore({ filePath: path.join(tmpRoot, 'sec-bc.bin') });
    sec.setGeminiApiKey('AIza' + 'SyTestFakeLocalUnitKey1234567890');
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${sseServer.address().port}` });
    const streamRunner = createStreamCommandRunner();

    fs.writeFileSync(path.join(mainDir, 'check.js'), 'console.log("SAFE_CHECK_OK");\n', 'utf8');

    let orchRef = null;
    const handledApprovals = new Set();
    const handledQuestions = new Set();
    let nextApprovalAction = { approved: true, createSnapshot: true };
    let laterEditsSawApprove = false;

    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpRoot, 'sessions-bc'),
      usageStatsPath: path.join(tmpRoot, 'usage-bc.json'),
      engineConfigPath: path.join(tmpRoot, 'cfg-bc.json'),
      secretStore: sec,
      apiEngine: api,
      streamCommandRunner: streamRunner,
      backendManager: {
        dashboardRequest: async (method, urlPath, body) => {
          if (method === 'POST' && urlPath === '/api/checkpoints/create') {
            checkpointsCreated.push(body);
            return { ok: true, created: 'ck-mock-1' };
          }
          return { ok: true };
        },
      },
      mcpClient: {
        listTools: async () => [
          {
            name: 'core-coder.read_files',
            description: '读取文件',
            inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } } },
          },
          {
            name: 'core-coder.write_file',
            description: '写入文件',
            inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } },
          },
          {
            name: 'core-exec.run_command',
            description: '运行单条命令',
            inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
          },
        ],
        classifyToolRisk: (name) => (String(name).includes('read_files') ? 'read' : 'write'),
        callTool: async (name, args) => {
          if (name.endsWith('write_file')) {
            const abs = path.resolve(mainDir, args.path);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, String(args.content || ''), 'utf8');
            return { ok: true, text: `已写入 ${args.path}`, images: [] };
          }
          return { ok: true, text: 'ok', images: [] };
        },
      },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'main',
        mountedWorkspaces: ['main', 'sub'],
        workspacePaths: wsPaths,
        primaryGitBranch: 'main',
        policyMode: 'safe',
      }),
      onEmitEvent: (ev) => {
        if (!ev || !ev.session || !orchRef) return;
        for (const m of ev.session.messages || []) {
          for (const q of m.questions || []) {
            if (q.status === 'pending' && !handledQuestions.has(q.id)) {
              handledQuestions.add(q.id);
              setTimeout(() => {
                orchRef.answerQuestion(q.id, {
                  answers: [{ question: q.questions[0].question, selected: ['方案B'] }],
                });
              }, 15);
            }
          }
          for (const t of m.tools || []) {
            if (t.status === 'pending-approval' && t.approvalId && !handledApprovals.has(t.approvalId)) {
              handledApprovals.add(t.approvalId);
              laterEditsSawApprove = true;
              const act = nextApprovalAction;
              setTimeout(() => {
                orchRef.resolveApproval(t.approvalId, act);
              }, 15);
            }
          }
        }
      },
    });
    orchRef = orch;

    // 1) /plan 仅只读模式：@主仓 + @副仓/文件 预读 + 拦截 write_file
    const sess = orch.createSession({ workspace: 'main', extraWorkspaces: ['sub'], permissionMode: 'read_only', mode: 'plan' });
    pushSseResponse([{ functionCall: { name: 'write_file', args: { path: 'app.js', content: 'const hacked = 1;' } } }]);
    pushSseResponse([{ text: '在只读模式下写操作已被拦下，仅输出方案建议。' }]);
    const tPlan = await orch.sendTurn(sess.id, {
      text: 'PLAN_PROBE_TAG 请结合 @README.md 与 @sub/note.txt 分析并尝试写入 app.js',
    });
    assert.strictEqual(tPlan.ok, true);
    assert.ok(capturedPlanPrompt.includes('主仓库说明'), '@README.md 应自动预读注入上下文');
    assert.ok(capturedPlanPrompt.includes('必须保留向后兼容'), '@sub/note.txt 副仓引用应自动预读注入');
    assert.strictEqual(tPlan.message.tools[0].status, 'denied', '/plan 只读模式下 write_file 必须被拦截拒绝');
    assert.strictEqual(fs.readFileSync(path.join(mainDir, 'app.js'), 'utf8'), 'const v = 0;\n', '只读模式下原文件绝不能被篡改');

    // 2) update_todo + ask_question 挂起作答恢复
    orch.updateSessionContext(sess.id, { permissionMode: 'safe' });
    pushSseResponse([
      {
        functionCall: {
          name: 'update_todo',
          args: { title: 'Vibe 实战清单', items: [{ id: '1', content: '确认方案', status: 'in_progress' }] },
        },
      },
    ]);
    pushSseResponse([
      {
        functionCall: {
          name: 'ask_question',
          args: { questions: [{ header: '选型', question: '请选择实现路径', options: [{ label: '方案A' }, { label: '方案B' }] }] },
        },
      },
    ]);
    pushSseResponse([{ text: '收到你的选择 方案B，继续推进实现。' }]);
    const tAsk = await orch.sendTurn(sess.id, { text: '先制定计划并向我确认' });
    assert.strictEqual(tAsk.ok, true);
    assert.strictEqual(orch.getSession(sess.id).todoState.title, 'Vibe 实战清单');
    assert.strictEqual(tAsk.message.questions[0].status, 'answered');

    // 3) safe 模式 Diff 审批 + 先备份再改 + 连续两步编辑与顺序回滚保护
    nextApprovalAction = { approved: true, createSnapshot: true };
    pushSseResponse([{ functionCall: { name: 'write_file', args: { path: 'app.js', content: 'const v = 1;\n' } } }]);
    pushSseResponse([{ functionCall: { name: 'write_file', args: { path: 'app.js', content: 'const v = 2;\n' } } }]);
    pushSseResponse([{ text: '已完成两步写入。' }]);
    const tEdit = await orch.sendTurn(sess.id, { text: '分两步改写 app.js' });
    assert.strictEqual(tEdit.ok, true);
    assert.strictEqual(fs.readFileSync(path.join(mainDir, 'app.js'), 'utf8'), 'const v = 2;\n');
    assert.ok(checkpointsCreated.length >= 1, '「先备份再改」应触发 /api/checkpoints/create');

    const [editTool1, editTool2] = tEdit.message.tools.filter((t) => String(t.title).endsWith('write_file'));
    assert.ok(editTool1.preview && editTool1.preview.kind === 'diff', '应生成 write_file Diff 预览');
    // 先故意回滚第 1 步，必须触发 LATER_EDITS 保护
    const rbEarly = orch.rollbackToolFile(sess.id, editTool1.id);
    assert.strictEqual(rbEarly.ok, false);
    assert.strictEqual(rbEarly.code, 'LATER_EDITS', '同文件后续仍有修改时，回滚前置步骤必须返回 LATER_EDITS');
    // 按倒序回滚第 2 步 → 第 1 步
    assert.strictEqual(orch.rollbackToolFile(sess.id, editTool2.id).ok, true);
    assert.strictEqual(fs.readFileSync(path.join(mainDir, 'app.js'), 'utf8'), 'const v = 1;\n');
    assert.strictEqual(orch.rollbackToolFile(sess.id, editTool1.id).ok, true);
    assert.strictEqual(fs.readFileSync(path.join(mainDir, 'app.js'), 'utf8'), 'const v = 0;\n', '连续两步回滚后必须 100% 恢复最初状态');

    // 4) 命令白名单记住与链式危险命令强制拦截
    const sugg = suggestAllowPattern('node check.js');
    assert.strictEqual(sugg.risky, false);
    nextApprovalAction = { approved: true, allowScope: 'session', allowPattern: sugg.pattern };
    pushSseResponse([{ functionCall: { name: 'run_command', args: { command: 'node check.js' } } }]);
    pushSseResponse([{ text: '首次检查完成。' }]);
    const tCmd1 = await orch.sendTurn(sess.id, { text: '运行 check.js' });
    assert.strictEqual(tCmd1.ok, true);
    assert.ok((tCmd1.message.tools[0].streamLog || '').includes('SAFE_CHECK_OK'));

    // 二次相同命令必须命中会话白名单、完全无需弹窗审批（重置 laterEditsSawApprove 检测）
    laterEditsSawApprove = false;
    pushSseResponse([{ functionCall: { name: 'run_command', args: { command: 'node check.js' } } }]);
    pushSseResponse([{ text: '二次免确认检查通过。' }]);
    const tCmd2 = await orch.sendTurn(sess.id, { text: '再跑一次 check.js' });
    assert.strictEqual(tCmd2.ok, true);
    assert.strictEqual(laterEditsSawApprove, false, '命中会话白名单的安全命令不应弹出审批卡片');
    assert.ok(tCmd2.message.tools[0].autoApprovedRule, '应记录命中的白名单规则');

    // 含 && 链式命令即使前半段相同，仍不得免确认放行且会被拒绝/拦截
    laterEditsSawApprove = false;
    nextApprovalAction = { approved: false, reason: '链式测试拒批' };
    pushSseResponse([{ functionCall: { name: 'run_command', args: { command: 'node check.js && whoami' } } }]);
    pushSseResponse([{ text: '链式命令未获放行。' }]);
    const tCmdChain = await orch.sendTurn(sess.id, { text: '运行链式命令' });
    assert.strictEqual(tCmdChain.ok, true);
    assert.strictEqual(laterEditsSawApprove, true, '含 && 链式符的命令严禁走白名单自动放行');

    // 5) 开发服务器回环反向代理与 console 桥注入
    const devPort = devUpstream.address().port;
    const rawDevUrl = `http://127.0.0.1:${devPort}/`;
    assert.strictEqual(validateLocalPreviewUrl(rawDevUrl).ok, true);
    assert.strictEqual(validateLocalPreviewUrl('https://evil.example.com').ok, false);
    const proxied = await devProxyMgr.getProxiedUrl(rawDevUrl, { ownPorts: [] });
    assert.strictEqual(proxied.ok, true);
    assert.strictEqual(proxied.proxied, true);
    const proxiedHtml = await new Promise((resolve, reject) => {
      http.get(proxied.url, (r) => {
        const b = [];
        r.on('data', (c) => b.push(c));
        r.on('end', () => resolve(Buffer.concat(b).toString('utf8')));
      }).on('error', reject);
    });
    assert.ok(proxiedHtml.includes('/__vibe/client.js') && proxiedHtml.includes('Mock Vite App'), '回环代理必须自动注入 console 捕获脚本并透传页面');
    const clientBridgeJs = await new Promise((resolve, reject) => {
      const u = new URL('/__vibe/client.js', proxied.url);
      http.get(u, (r) => {
        const b = [];
        r.on('data', (c) => b.push(c));
        r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(b).toString('utf8') }));
      }).on('error', reject);
    });
    assert.strictEqual(clientBridgeJs.status, 200);
    assert.ok(clientBridgeJs.body.includes('postMessage') || clientBridgeJs.body.includes('console'));

    // 6) /compact 原地压缩 & compressAndContinue 带摘要新开会话
    const contRes = await orch.compressAndContinue(sess.id);
    assert.strictEqual(contRes.ok, true);
    assert.strictEqual(contRes.distilled, true, 'compressAndContinue 应命中蒸馏摘要接口');
    assert.notStrictEqual(contRes.session.id, sess.id, '带摘要续跑必须创建新会话并完整保留原会话');
    assert.strictEqual(contRes.session.messages[0].role, 'system-compact');
    const cmpRes = await orch.compactSessionInPlace(sess.id);
    assert.strictEqual(cmpRes.ok, true);
    assert.strictEqual(cmpRes.distilled, true, '/compact 原地压缩应命中蒸馏摘要接口');
    assert.strictEqual(cmpRes.session.messages[0].role, 'system-compact');
    assert.ok(cmpRes.session.contextUsage && cmpRes.session.contextUsage.usedTokens >= 120);

    // 7) 绑定 @sub 的会话（包含真实落盘消息），供场景 C 验证跨项目导出不借用 @main 分支
    const subSess = orch.createSession({ workspace: 'sub', permissionMode: 'safe', title: '副仓导出验真' });
    pushSseResponse([{ text: '已在 @sub 完成分页参数检查。' }]);
    const subTurn = await orch.sendTurn(subSess.id, { text: '检查副仓交接单需求' });
    assert.strictEqual(subTurn.ok, true);

    console.log('  -> 场景 B 全部断言通过（VibeCoding 核心编排、回滚、白名单、回环代理与压缩全闭环）');
    return { orch, sess, subSessId: subSess.id, capturedSystemInst };
  } finally {
    devProxyMgr.close();
    devUpstream.close();
    if (typeof devUpstream.closeAllConnections === 'function') devUpstream.closeAllConnections();
    sseServer.close();
    if (typeof sseServer.closeAllConnections === 'function') sseServer.closeAllConnections();
  }
}

async function runScenarioC(tmpRoot, { mainDir, subDir, wsPaths }, { orch, subSessId }) {
  console.log('[3/3] 场景 C：Gemini-VibeStudio 3.0 → Antigravity / WorkBuddy / VS Code 导出、Python MCP、技能安装脚本校验...');

  // 1) 导出绑定 @sub 的会话（故意不传 gitBranch，强制检验 distillSessionContext 自动实采 @sub 的 feat/handoff-test 分支而不借用 @main 的 main）
  const exp1 = await orch.exportSessionToHandoff(subSessId, {
    workspaceRoot: subDir,
    alias: 'sub',
  });
  assert.strictEqual(exp1.ok, true);
  assert.ok(exp1.archivedPath && fs.existsSync(exp1.archivedPath), '原有 HANDOFF.md 必须先备份归档到 .agent-handoff/history/');
  const exportedMd = fs.readFileSync(path.join(subDir, '.agent-handoff', 'HANDOFF.md'), 'utf8');
  assert.ok(exportedMd.includes('feat/handoff-test'), `导出交接单必须采集当前目标仓库分支 feat/handoff-test，实际内容片段:\n${exportedMd.slice(0, 400)}`);
  assert.ok(fs.readFileSync(path.join(subDir, '.git', 'info', 'exclude'), 'utf8').includes('.agent-handoff/'), '必须自动写入 .git/info/exclude');

  // 2) 离线兜底快照（故意不传 gitBranch，检验自动采目标分支与先备份）
  const quickRes = writeQuickHandoffSnapshot({
    workspaceRoot: subDir,
    alias: 'sub',
    gitBranch: '',
    policyMode: 'safe',
    executionHistory: [],
  });
  assert.strictEqual(quickRes.ok, true);
  assert.ok(quickRes.archivedPath && fs.existsSync(quickRes.archivedPath), 'writeQuickHandoffSnapshot 必须先归档旧交接单');
  const quickMd = fs.readFileSync(quickRes.filePath, 'utf8');
  assert.ok(quickMd.includes('feat/handoff-test'), 'writeQuickHandoffSnapshot 必须实采目标仓库分支');
  assert.ok(quickMd.includes('读 AGENTS.md 和交接单，先汇报等我指令'), '普通模式快照应包含极简接棒口令');
  assert.strictEqual(exp1.pastePrompt, '读 AGENTS.md 和交接单，先汇报等我指令', 'exportSessionToHandoff 复制口令应对齐极简 3 口令');
  assert.strictEqual(exp1.isConductorMode, false);

  // 2b) 双模式切换校验：Conductor 工程（存在 conductor/tracks.md）导出/导入/离线快照
  assert.strictEqual(hasConductorTracks(subDir), false);
  const condDir = path.join(tmpRoot, 'conductor-repo');
  initGitRepo(condDir, 'main', {
    'AGENTS.md': '# Conductor Bridge\n',
    'conductor/tracks.md': '# Tracks Registry\n- [~] track-01\n',
  });
  fs.mkdirSync(path.join(condDir, '.agent-handoff'), { recursive: true });
  fs.writeFileSync(path.join(condDir, '.agent-handoff', 'TASKS.md'), '- [ ] OLD_TASKS_SHOULD_NOT_MIX\n', 'utf8');
  assert.strictEqual(hasConductorTracks(condDir), true);

  const condOrch = createCodeOrchestrator({
    sessionsDir: path.join(tmpRoot, 'sessions-cond'),
    usageStatsPath: path.join(tmpRoot, 'usage-cond.json'),
    engineConfigPath: path.join(tmpRoot, 'cfg-cond.json'),
    secretStore: createSecretStore({ filePath: path.join(tmpRoot, 'sec-cond.bin') }),
    apiEngine: createGeminiApiEngine({ baseUrl: 'http://127.0.0.1:9' }),
    mcpClient: { listTools: async () => [], classifyToolRisk: () => 'read' },
    getWorkspaceContext: () => ({
      primaryWorkspace: 'cond',
      mountedWorkspaces: ['cond'],
      workspacePaths: { cond: condDir },
      primaryGitBranch: 'main',
      policyMode: 'safe',
    }),
  });
  const condSess = condOrch.createSession({ workspace: 'cond', title: 'Conductor 指针测试' });
  // 顺便验证：空对话直接导出不得抛出 TypeError (meta.git undefined)
  const emptyExp = await condOrch.exportSessionToHandoff(condSess.id, { workspaceRoot: condDir, alias: 'cond' });
  assert.strictEqual(emptyExp.ok, true, '空会话降级导出必须安全完成，不得崩于 meta.git');
  condSess.messages.push({ id: 'cu1', role: 'user', text: '推进 track-01 Task 2.1 [Flash]' });
  condSess.messages.push({ id: 'ca1', role: 'assistant', text: '准备导出热切换指针' });
  // 写入持久化会话供 exportSessionToHandoff 读取（真实存储路径为 <id>/session.json）
  fs.mkdirSync(path.join(tmpRoot, 'sessions-cond', condSess.id), { recursive: true });
  fs.writeFileSync(
    path.join(tmpRoot, 'sessions-cond', condSess.id, 'session.json'),
    JSON.stringify(condSess, null, 2),
    'utf8'
  );
  const condExp = await condOrch.exportSessionToHandoff(condSess.id, { workspaceRoot: condDir, alias: 'cond' });
  assert.strictEqual(condExp.ok, true);
  assert.strictEqual(condExp.isConductorMode, true, '存在 conductor/tracks.md 时必须识别为 Conductor 模式');
  assert.strictEqual(condExp.pastePrompt, '读 AGENTS.md 和交接单，先汇报等我指令');
  const condExportedMd = fs.readFileSync(condExp.filePath, 'utf8');
  assert.ok(condExportedMd.includes('Conductor') && condExportedMd.includes('conductor/'), 'Conductor 导出应包含指针提示与 conductor/ 真源说明');

  const condImp = condOrch.importHandoffToSession({ workspaceRoot: condDir, alias: 'cond' });
  assert.strictEqual(condImp.ok, true);
  const condImpMsg = condImp.session.messages[0];
  assert.strictEqual(condImpMsg.meta.isConductorMode, true);
  assert.strictEqual(condImpMsg.meta.hasTasks, false, 'Conductor 模式导入不应混入旧 TASKS.md');
  assert.ok(!condImpMsg.text.includes('OLD_TASKS_SHOULD_NOT_MIX'), 'Conductor 模式卡片绝不可注入 TASKS.md');
  assert.ok(condImpMsg.text.includes('[Conductor 模式]'), 'Conductor 模式应附带真源提示');

  const quickCondRes = writeQuickHandoffSnapshot({ workspaceRoot: condDir, alias: 'cond', policyMode: 'safe' });
  assert.strictEqual(quickCondRes.ok, true);
  assert.strictEqual(quickCondRes.status.isConductorMode, true);
  const quickCondMd = fs.readFileSync(quickCondRes.filePath, 'utf8');
  assert.ok(quickCondMd.includes('Conductor 极简指针模式'), '离线快照应区分 Conductor 极简指针模式');

  // 3) 隔离 STUDIO_ROOT 测试 Python core_coder.memory_and_skills
  const tmpStudio = path.join(tmpRoot, 'iso-studio');
  const tmpHome = path.join(tmpRoot, 'iso-home');
  fs.mkdirSync(path.join(tmpStudio, 'config'), { recursive: true });
  fs.mkdirSync(path.join(tmpStudio, 'state'), { recursive: true });
  fs.mkdirSync(path.join(tmpStudio, 'skills', 'agent-handoff'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'config', 'policy.json'), path.join(tmpStudio, 'config', 'policy.json'));
  fs.writeFileSync(
    path.join(tmpStudio, 'config', 'studio.json'),
    JSON.stringify({ external_skill_dirs: [] }, null, 2),
    'utf8'
  );
  fs.copyFileSync(
    path.join(repoRoot, 'skills', 'agent-handoff', 'SKILL.md'),
    path.join(tmpStudio, 'skills', 'agent-handoff', 'SKILL.md')
  );
  fs.writeFileSync(
    path.join(tmpStudio, 'state', 'workspaces.local.json'),
    JSON.stringify({ sub: { path: subDir }, cond: { path: condDir } }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(tmpStudio, 'state', 'active_workspace.json'),
    JSON.stringify({ primary: 'sub', mounted: ['sub', 'cond'] }, null, 2),
    'utf8'
  );

  // 在隔离 home 下放置多行 YAML description: >- 技能，验证 _skill_desc 不输出字面量 >-
  const multiSkillDir = path.join(tmpHome, '.workbuddy', 'skills', 'demo-multiline');
  fs.mkdirSync(multiSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(multiSkillDir, 'SKILL.md'),
    '---\nname: demo-multiline\ndescription: >-\n  这是多行 YAML 技能描述第一句\n  用于测试折叠提取\n---\n\n# 正文\n',
    'utf8'
  );

  const venvPy = path.join(repoRoot, '.venv', 'Scripts', 'python.exe');
  const pyCode = [
    'import os, sys, pathlib',
    `os.environ["STUDIO_ROOT"] = ${JSON.stringify(tmpStudio)}`,
    `os.environ["USERPROFILE"] = ${JSON.stringify(tmpHome)}`,
    `os.environ["HOME"] = ${JSON.stringify(tmpHome)}`,
    `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'mcp', 'servers', 'core_coder'))})`,
    'import server as CC',
    'k_google = "AIza" + "SyTestFakeGoogleKey9876543210ABC"',
    'k_ghp = "ghp_" + "FakeTokenValue1234567890ABC"',
    'r_exp = CC.memory_and_skills(action="handoff_export", workspace="sub", whitelist="src/OrderService.java", goal=f"完成测试 {k_google}", completed=f"验证 {k_ghp}", next_steps="下一步联调")',
    'assert "已生成" in r_exp and "读 AGENTS.md 和交接单，先汇报等我指令" in r_exp, r_exp',
    'r_rd = CC.memory_and_skills(action="handoff_read", workspace="sub")',
    'assert "来源端: Gemini-VibeStudio 3.0" in r_rd and "允许修改的文件白名单" in r_rd and "OrderService.java" in r_rd, r_rd',
    'assert k_google not in r_rd and k_ghp not in r_rd, r_rd',
    'r_cexp = CC.memory_and_skills(action="handoff_export", workspace="cond", track_info="track-01 / Task 2.1 [Flash]", verify_cmds="mvn test-compile")',
    'assert "已生成" in r_cexp, r_cexp',
    'r_crd = CC.memory_and_skills(action="handoff_read", workspace="cond")',
    'assert "Conductor 热切换指针卡" in r_crd and "track-01 / Task 2.1 [Flash]" in r_crd and "读 AGENTS.md 和交接单，先汇报等我指令" in r_crd, r_crd',
    'r_tsk = CC.memory_and_skills(action="tasks_write", workspace="sub", content="- [x] PY测试写入 password=MySecret12345\\n")',
    'assert "已写入" in r_tsk',
    'assert "MySecret12345" not in CC.memory_and_skills(action="tasks_read", workspace="sub")',
    'r_sk = CC.memory_and_skills(action="list_skills", workspace="sub")',
    'assert "agent-handoff" in r_sk and "demo-multiline" in r_sk, r_sk',
    'assert "这是多行 YAML 技能描述第一句" in r_sk, r_sk',
    'assert "]: >-" not in r_sk and ": >-" not in r_sk, r_sk',
    'pathlib.Path(os.environ["STUDIO_ROOT"], "state", "active_workspace.json").write_text("{\\"primary\\": \\"\\", \\"mounted\\": []}", encoding="utf-8")',
    'r_sk_empty = CC.memory_and_skills(action="list_skills")',
    'assert "agent-handoff" in r_sk_empty and "demo-multiline" in r_sk_empty, r_sk_empty',
    'r_ld_empty = CC.memory_and_skills(action="load_skill", skill_name="agent-handoff")',
    'assert "Gemini-VibeStudio 3.0" in r_ld_empty, r_ld_empty',
    'print("PY_CORE_CODER_E2E_OK")',
  ].join('\n');

  const pyRes = spawnSync(venvPy, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.strictEqual(pyRes.status, 0, `Python core_coder 隔离测试失败:\nstdout=${pyRes.stdout}\nstderr=${pyRes.stderr}`);
  assert.ok(pyRes.stdout.includes('PY_CORE_CODER_E2E_OK'));

  // 4) install-handoff-skill.ps1 用 -HomeOverride 在隔离目录中验证 4 端同步及字节编码
  const ps1Path = path.join(repoRoot, 'scripts', 'install-handoff-skill.ps1');
  const batPath = path.join(repoRoot, 'scripts', 'share-assets', 'Install-Handoff-Skill.bat');
  const ps1Buf = fs.readFileSync(ps1Path);
  assert.strictEqual(ps1Buf[0] === 0xEF && ps1Buf[1] === 0xBB && ps1Buf[2] === 0xBF, true, 'install-handoff-skill.ps1 必须带 UTF-8 BOM');
  assert.strictEqual(/(^|[^\r])\n/.test(ps1Buf.slice(3).toString('utf8')), false, 'install-handoff-skill.ps1 严禁裸 LF 换行');

  const batBuf = fs.readFileSync(batPath);
  assert.strictEqual(Array.from(batBuf).some((b) => b > 127), false, 'Install-Handoff-Skill.bat 必须纯 ASCII');
  assert.strictEqual(/(^|[^\r])\n/.test(batBuf.toString('latin1')), false, 'Install-Handoff-Skill.bat 必须 CRLF 换行');

  const psOut = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path, '-HomeOverride', tmpHome, '-Targets', 'antigravity,gemini,workbuddy,codebuddy'],
    { encoding: 'utf8', windowsHide: true }
  );
  assert.strictEqual(psOut.status, 0, `install-handoff-skill.ps1 执行失败:\n${psOut.stdout}\n${psOut.stderr}`);
  const expectedHash = sha256(path.join(repoRoot, 'skills', 'agent-handoff', 'SKILL.md'));
  for (const rel of [
    '.agents/skills/agent-handoff/SKILL.md',
    '.gemini/config/skills/agent-handoff/SKILL.md',
    '.workbuddy/skills/agent-handoff/SKILL.md',
    '.codebuddy/skills/agent-handoff/SKILL.md',
  ]) {
    const targetFile = path.join(tmpHome, rel);
    assert.ok(fs.existsSync(targetFile), `缺少安装目标: ${rel}`);
    assert.strictEqual(sha256(targetFile), expectedHash, `${rel} SHA256 必须与源文件一致`);
  }

  console.log('  -> 场景 C 全部断言通过（导出分支/归档/exclude、Python MCP 多行技能与脱敏、4 端脚本同步与字节编码）');
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-e2e-'));
try {
  const ctxA = await runScenarioA(tmpRoot);
  const ctxB = await runScenarioBC(tmpRoot, ctxA);
  await runScenarioC(tmpRoot, ctxA, ctxB);
  console.log('\n[PASS] Gemini-VibeStudio 3.0 跨 Agent 双向交接 & VibeCoding 全流程端到端实战验收全部通过！');
} catch (err) {
  console.error('\n[FAIL]', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
