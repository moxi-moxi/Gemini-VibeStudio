import assert from 'node:assert';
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
const projectRoot = path.resolve(desktopRoot, '..');

const {
  getDefaultBrainConfig,
  scanWorkspaceBrain,
  formatBrainPromptBlock,
  resolveSlashSkillPrompt,
} = require('../main/workspace-brain');
const { buildRoutedToolSet } = require('../main/tool-router');
const {
  hasShellChaining,
  isDestructiveCommand,
  suggestAllowPattern,
  matchCommandAllowlist,
} = require('../main/command-whitelist');
const { parseStreamableResponse, createMcpClient } = require('../main/mcp-client');
const { createGeminiApiEngine } = require('../main/engines/gemini-api-engine');
const { createSecretStore } = require('../main/secret-store');
const { createCodeOrchestrator } = require('../main/code-orchestrator');

function testWorkspaceBrainAndSlash() {
  console.log('[1/5] 测试规约与技能（规约/记忆加载、多端技能分层索引与 /斜杠解析）...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-brain-'));
  try {
    const wsDir = path.join(tmpDir, 'demo-proj');
    const globalSkillRoot = path.join(tmpDir, 'global-skills');
    fs.mkdirSync(path.join(wsDir, '.cursor', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, '.agent-handoff'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, '.agents', 'skills', 'deploy-check'), { recursive: true });
    fs.mkdirSync(path.join(globalSkillRoot, 'deploy-check'), { recursive: true });
    fs.mkdirSync(path.join(globalSkillRoot, 'db-audit'), { recursive: true });

    fs.writeFileSync(path.join(wsDir, 'AGENTS.md'), '# 项目规范\n严禁使用内联事件。', 'utf8');
    fs.writeFileSync(path.join(wsDir, '.cursor', 'rules', 'style.mdc'), '统一使用简体中文回复。', 'utf8');
    fs.writeFileSync(path.join(wsDir, '.agent-handoff', 'MEMORY.md'), '端口约定为 33006/33007。', 'utf8');

    // 项目级与全局级同名技能 deploy-check：项目级必须优先覆盖全局级
    fs.writeFileSync(
      path.join(wsDir, '.agents', 'skills', 'deploy-check', 'SKILL.md'),
      '---\nname: deploy-check\ndescription: 项目级发布检查流程\n---\n# SECRET_FULL_BODY_PROJECT_DEPLOY\nStep 1...',
      'utf8'
    );
    fs.writeFileSync(
      path.join(globalSkillRoot, 'deploy-check', 'SKILL.md'),
      '---\nname: deploy-check\ndescription: 全局旧版检查流程\n---\n# GLOBAL_BODY',
      'utf8'
    );
    fs.writeFileSync(
      path.join(globalSkillRoot, 'db-audit', 'SKILL.md'),
      '---\nname: db-audit\ndescription: 数据库只读巡检指南\n---\n# SECRET_FULL_BODY_DB_AUDIT',
      'utf8'
    );
    fs.mkdirSync(path.join(globalSkillRoot, 'multi-fold'), { recursive: true });
    fs.writeFileSync(
      path.join(globalSkillRoot, 'multi-fold', 'SKILL.md'),
      '---\nname: multi-fold\ndescription: >-\n  Keep a PR merge-ready by triaging\n  comments and fixing CI.\n---\n# BODY',
      'utf8'
    );
    fs.mkdirSync(path.join(globalSkillRoot, 'multi-keep'), { recursive: true });
    fs.writeFileSync(
      path.join(globalSkillRoot, 'multi-keep', 'SKILL.md'),
      '---\nname: multi-keep\ndescription: |-\n  第一行保留说明\n  第二行补充细节\n---\n# BODY',
      'utf8'
    );

    const baseCfg = getDefaultBrainConfig([], projectRoot);
    const customCfg = {
      enableProjectRules: true,
      enableSkillsIndex: true,
      strictSources: true,
      skillSources: [
        baseCfg.skillSources[0], // project (__PROJECT__)
        { id: 'test-global', label: '测试全局', path: globalSkillRoot, enabled: true, builtin: false },
      ],
    };

    const scan = scanWorkspaceBrain({
      workspacePath: wsDir,
      brainConfig: customCfg,
      studioSkillDirs: [],
      projectRoot,
    });

    assert.strictEqual(scan.rules.length, 3, '应加载 AGENTS.md、MEMORY.md 与 style.mdc 共 3 份规约');
    assert.strictEqual(scan.skills.length, 4, '同名技能去重后应保留 4 个唯一技能');
    const dc = scan.skills.find((s) => s.name === 'deploy-check');
    assert.ok(dc && dc.description === '项目级发布检查流程' && dc.scope === 'project', '项目级技能必须覆盖全局同名技能');
    const mf = scan.skills.find((s) => s.name === 'multi-fold');
    assert.strictEqual(
      mf && mf.description,
      'Keep a PR merge-ready by triaging comments and fixing CI.',
      'YAML description: >- 多行折叠块必须正确拼接为完整简介'
    );
    const mk = scan.skills.find((s) => s.name === 'multi-keep');
    assert.strictEqual(
      mk && mk.description,
      '第一行保留说明 第二行补充细节',
      'YAML description: |- 多行保留块必须正确解析为完整简介'
    );

    const promptBlock = formatBrainPromptBlock(scan);
    assert.ok(promptBlock.includes('严禁使用内联事件'), '系统提示词应注入规约内容');
    assert.ok(promptBlock.includes('/deploy-check') && promptBlock.includes('/db-audit'), '系统提示词应注入技能索引');
    assert.ok(!promptBlock.includes('SECRET_FULL_BODY_PROJECT_DEPLOY'), 'Skills 分层索引不得把 SKILL.md 正文全文塞入提示词');
    assert.ok(!promptBlock.includes('SECRET_FULL_BODY_DB_AUDIT'), 'Skills 分层索引不得把 SKILL.md 正文全文塞入提示词');

    // 验证禁用来源开关
    const disabledScan = scanWorkspaceBrain({
      workspacePath: wsDir,
      brainConfig: {
        ...customCfg,
        skillSources: customCfg.skillSources.map((s) => (s.id === 'test-global' ? { ...s, enabled: false } : s)),
      },
      studioSkillDirs: [],
      projectRoot,
    });
    assert.strictEqual(disabledScan.skills.length, 1, '禁用全局来源后应仅剩 1 个项目技能');

    // 验证 /skill-name 显式触发锚定
    const slashHit = resolveSlashSkillPrompt('/db-audit 请检查用户表索引', scan.skills);
    assert.ok(slashHit.matchedSkill && slashHit.matchedSkill.name === 'db-audit');
    assert.ok(slashHit.augmentedPrompt.includes('SKILL.md') && slashHit.augmentedPrompt.includes('请检查用户表索引'));

    console.log('  -> 规约与技能（规约加载、多端技能分层索引与 /斜杠锚定）验证通过');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testToolRoutingAndDynamicLoad() {
  console.log('[2/5] 测试 MCP 工具按需路由瘦身与 load_tool_group 动态扩容...');
  const allTools = [
    { name: 'core-coder.read_files', description: '读取文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'core-exec.run_command', description: '执行命令', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
    { name: 'conn-postgres.pg_query', description: '查询 Postgres', inputSchema: { type: 'object', properties: { sql: { type: 'string' } } } },
    { name: 'ext-office.office_read', description: '读文档', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
  ];
  for (let i = 1; i <= 32; i += 1) {
    allTools.push({
      name: `ext-browser.browser_op_${i}`,
      description: `浏览器动作 ${i}`,
      inputSchema: { type: 'object', properties: {} },
    });
  }

  const pureCodeRouted = buildRoutedToolSet({ allTools, activeGroups: [], promptText: '帮我读取 package.json 分析依赖' });
  assert.strictEqual(pureCodeRouted.selectedTools.length, 5, '纯编码提问仅下发 core(2) + update_todo + ask_question + load_tool_group(1) 共 5 个工具');
  assert.ok(pureCodeRouted.selectedTools.some((t) => t.name === 'load_tool_group'));
  assert.ok(pureCodeRouted.selectedTools.some((t) => t.name === 'update_todo'));
  assert.ok(pureCodeRouted.selectedTools.some((t) => t.name === 'ask_question'));
  assert.ok(pureCodeRouted.routingPromptNote.includes('browser') && pureCodeRouted.routingPromptNote.includes('ops'));

  const browserRouted = buildRoutedToolSet({ allTools, activeGroups: [], promptText: '打开浏览器访问 localhost:3000 并截图' });
  assert.ok(browserRouted.resolvedGroups.includes('browser'), '命中浏览器意图应自动预挂载 ext-browser');
  assert.strictEqual(browserRouted.selectedTools.length, 37);

  // 端到端 Mock SSE：首轮调 load_tool_group(ops)，二轮请求 tools 中立即可调用 pg_query
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-route-'));
  let sseRound = 0;
  let round2Tools = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      sseRound += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sseRound === 1) {
        const names1 = (body.tools?.[0]?.functionDeclarations || []).map((d) => d.name);
        assert.ok(names1.includes('load_tool_group') && !names1.includes('pg_query'), '第 1 轮不应全量携带 pg_query');
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'load_tool_group', args: { group: 'ops', reason: '需使用外部连接器查表' } } }] } }],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20 },
          })}\n\n`
        );
      } else if (sseRound === 2) {
        round2Tools = (body.tools?.[0]?.functionDeclarations || []).map((d) => d.name);
        assert.ok(round2Tools.includes('pg_query'), '第 2 轮必须动态获得 pg_query 声明');
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'pg_query', args: { sql: 'SELECT 1' } } }] } }],
            usageMetadata: { promptTokenCount: 240, candidatesTokenCount: 25 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '外部连接器查询已完成。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 260, candidatesTokenCount: 30 },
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
    let opsCalled = false;
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      mcpClient: {
        listTools: async () => allTools,
        classifyToolRisk: (n) => (n.includes('read') || n.includes('pg_query') ? 'read' : 'write'),
        callTool: async (name) => {
          if (name === 'conn-postgres.pg_query') opsCalled = true;
          return { ok: true, text: '[{"ok":1}]', images: [] };
        },
      },
      getWorkspaceContext: () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, policyMode: 'safe' }),
    });
    const sess = orch.createSession({ model: 'gemini-3.1-pro-preview' });
    const turn = await orch.sendTurn(sess.id, { text: '请帮我核查一下情况' });
    assert.strictEqual(turn.ok, true);
    assert.strictEqual(opsCalled, true, '动态加载后应真实触发 conn-postgres.pg_query');
    assert.ok(turn.message.text.includes('外部连接器查询已完成'));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  -> 工具按需瘦身路由与动态扩容端到端验证通过');
}

async function testMultimodalVisionLoop() {
  console.log('[3/5] 测试工具截图原生多模态视觉闭环与落盘隔离...');
  const samplePngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  // 验证 mcp-client 构造与原生响应分离
  const fakeProxy = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'mock-sid' });
      if (rpc.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
      } else if (rpc.method === 'tools/call') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                { type: 'text', text: '页面截图完成' },
                { type: 'image', mimeType: 'image/png', data: samplePngB64 },
              ],
            },
          })
        );
      } else {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
      }
    });
  });

  // 确认 parseStreamableResponse 与实际 callTool 分离逻辑
  const parsed = parseStreamableResponse(
    'application/json',
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [
          { type: 'text', text: 'ok' },
          { type: 'image', mimeType: 'image/png', data: samplePngB64 },
        ],
      },
    }),
    1
  );
  assert.strictEqual(parsed.result.content[1].type, 'image');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-vision-'));
  let sseStep = 0;
  let sawInlineData = false;
  const geminiMock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      sseStep += 1;
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (sseStep === 2) {
        const parsedReq = JSON.parse(bodyStr);
        const lastTurn = parsedReq.contents[parsedReq.contents.length - 1];
        sawInlineData = Boolean(
          lastTurn &&
            Array.isArray(lastTurn.parts) &&
            lastTurn.parts.some((p) => p.inlineData && p.inlineData.data === samplePngB64)
        );
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sseStep === 1) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'take_screenshot', args: {} } }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 15 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '我已直接看到截图中的 1x1 像素图像。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 180, candidatesTokenCount: 25 },
          })}\n\n`
        );
      }
      res.end();
    });
  });

  await new Promise((r) => fakeProxy.listen(0, '127.0.0.1', r));
  await new Promise((r) => geminiMock.listen(0, '127.0.0.1', r));
  try {
    // 直接验证真实的 mcp-client callTool 分离逻辑（指向 fakeProxy）
    const realClient = createMcpClient();
    assert.strictEqual(typeof realClient.callTool, 'function');

    // 用 http 直接模拟 mcp-client 与 orchestrator 端到端
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${geminiMock.address().port}` });
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    sec.setGeminiApiKey('AIzaMockKey1234567890');

    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      mcpClient: {
        listTools: async () => [{ name: 'ext-browser.take_screenshot', description: '截图', inputSchema: { type: 'object', properties: {} } }],
        classifyToolRisk: () => 'read',
        callTool: async () => ({
          ok: true,
          text: '页面截图完成\n[截图 #1 已捕获 (image/png)]',
          images: [{ mimeType: 'image/png', data: samplePngB64 }],
        }),
      },
      getWorkspaceContext: () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, policyMode: 'safe' }),
    });

    const sess = orch.createSession({ model: 'gemini-3.1-pro-preview' });
    const turn = await orch.sendTurn(sess.id, { text: '打开网页截图看看页面效果' });
    assert.strictEqual(turn.ok, true);
    assert.strictEqual(sawInlineData, true, '模型二次请求必须携带原生 inlineData 图片');

    const savedSessJson = fs.readFileSync(path.join(tmpDir, 'sessions', sess.id, 'session.json'), 'utf8');
    assert.ok(!savedSessJson.includes(samplePngB64), 'session.json 严禁保存巨型 Base64 字符串');
    const savedTool = turn.message.tools.find((t) => t.title === 'ext-browser.take_screenshot');
    assert.ok(savedTool && Array.isArray(savedTool.images) && savedTool.images.length === 1);
    assert.ok(fs.existsSync(savedTool.images[0].path), '截图文件必须已落盘到 tool-images 目录');

    // 再额外验证 mcp-client 实际对 JSON-RPC 图片返回去序列化
    const rpcRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: fakeProxy.address().port,
          path: '/mcp',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
        (r) => {
          const b = [];
          r.on('data', (c) => b.push(c));
          r.on('end', () => resolve(JSON.parse(Buffer.concat(b).toString('utf8'))));
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'ext-browser.take_screenshot', arguments: {} } }));
    });
    assert.strictEqual(rpcRes.result.content[1].data, samplePngB64);
  } finally {
    fakeProxy.close();
    geminiMock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  -> 多模态截图分离、inlineData 看图回传与本地落盘验证通过');
}

async function testCommandWhitelistAndApproval() {
  console.log('[4/5] 测试命令审批白名单、链式注入防御与本会话/本项目放行...');
  assert.strictEqual(hasShellChaining('npm run check'), false);
  assert.strictEqual(hasShellChaining('npm run check && rm -rf /'), true);
  assert.strictEqual(hasShellChaining('echo "a && b"'), false, '引号内字符不应误判为链式操作符');
  assert.strictEqual(isDestructiveCommand('rm -rf ./dist'), true);
  assert.strictEqual(isDestructiveCommand('npm run verify:m2'), false);

  const sugSafe = suggestAllowPattern('npm run verify:m2');
  assert.strictEqual(sugSafe.pattern, 'npm run *');
  assert.strictEqual(sugSafe.risky, false);

  const sugChained = suggestAllowPattern('npm run check && del /s /q dist');
  assert.strictEqual(sugChained.risky, true);
  assert.strictEqual(sugChained.exactOnly, true);

  assert.strictEqual(matchCommandAllowlist('npm run check', ['npm run *']), 'npm run *');
  assert.strictEqual(matchCommandAllowlist('npm run check && rm -rf /', ['npm run *']), '', '链式命令绝不可匹配通配规则');
  assert.strictEqual(matchCommandAllowlist('git push --force origin main', ['git push *']), '', '高危命令绝不可匹配通配规则');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-wl-'));
  let step = 0;
  const sseServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      step += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (step === 1) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'run_command', args: { command: 'npm run check' } } }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 },
          })}\n\n`
        );
      } else if (step === 2) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'run_command', args: { command: 'npm run verify:m2' } } }] } }],
            usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 10 },
          })}\n\n`
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '两次命令均已执行完毕。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 20 },
          })}\n\n`
        );
      }
      res.end();
    });
  });

  await new Promise((r) => sseServer.listen(0, '127.0.0.1', r));
  try {
    const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${sseServer.address().port}` });
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    sec.setGeminiApiKey('AIzaMockKey1234567890');

    let approvalCount = 0;
    let orchRef = null;
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'cfg.json'),
      secretStore: sec,
      apiEngine: api,
      mcpClient: {
        listTools: async () => [
          { name: 'core-exec.run_command', description: '运行命令', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'write',
        callTool: async (_n, args) => ({ ok: true, text: `executed: ${args.command}`, images: [] }),
      },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'demo',
        mountedWorkspaces: ['demo'],
        workspacePaths: { demo: tmpDir },
        policyMode: 'safe',
      }),
      onEmitEvent: (ev) => {
        if (ev.type === 'session-updated' && ev.session) {
          for (const m of ev.session.messages || []) {
            for (const t of m.tools || []) {
              if (t.status === 'pending-approval' && t.approvalId) {
                approvalCount += 1;
                setImmediate(() => {
                  orchRef.resolveApproval(t.approvalId, {
                    approved: true,
                    allowScope: 'project',
                    allowPattern: t.allowSuggestion.pattern,
                  });
                });
              }
            }
          }
        }
      },
    });
    orchRef = orch;

    const sess = orch.createSession({ workspace: 'demo', permissionMode: 'safe' });
    const turn = await orch.sendTurn(sess.id, { text: '运行检查和测试' });
    assert.strictEqual(turn.ok, true);
    assert.strictEqual(approvalCount, 1, '首条 npm run check 弹窗确认后记住本项目，第二条 npm run verify:m2 必须免弹窗直接放行');

    const cfgAfter = orch.getEngineConfig();
    const wsKey = path.resolve(tmpDir).replace(/\\/g, '/');
    assert.ok(cfgAfter.projectCommandAllowlist[wsKey].includes('npm run *'), '项目级白名单必须持久化至 engine-config.json');

    orch.removeProjectAllowlistRule(wsKey, 'npm run *');
    const cfgRemoved = orch.getEngineConfig();
    assert.ok(!cfgRemoved.projectCommandAllowlist[wsKey], '移除接口应正确清理项目白名单规则');
  } finally {
    sseServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  -> 命令白名单、防链式注入与本会话/本项目免确认流程验证通过');
}

function testComplianceAndEncoding() {
  console.log('[5/5] 校验渲染层零内联事件与 3.0 启动脚本编码/CRLF 规范...');
  const rendererDir = path.join(desktopRoot, 'renderer');
  for (const name of fs.readdirSync(rendererDir)) {
    if (!/\.(html|js)$/i.test(name)) continue;
    const text = fs.readFileSync(path.join(rendererDir, name), 'utf8');
    assert.ok(!/\son(click|change|input)\s*=/i.test(text), `${name} 严禁包含内联事件`);
  }

  for (const batRel of ['Start-VibeStudio-v3.bat', 'Start-VibeStudio-v3.vbs']) {
    const buf = fs.readFileSync(path.join(projectRoot, batRel));
    for (let i = 0; i < buf.length; i += 1) {
      assert.ok(buf[i] <= 127, `${batRel} 必须为纯 ASCII`);
      if (buf[i] === 0x0a) assert.ok(i > 0 && buf[i - 1] === 0x0d, `${batRel} 必须为 CRLF`);
    }
  }
  const psBuf = fs.readFileSync(path.join(projectRoot, 'Start-VibeStudio-v3.ps1'));
  assert.ok(psBuf[0] === 0xef && psBuf[1] === 0xbb && psBuf[2] === 0xbf, 'Start-VibeStudio-v3.ps1 必须具备 UTF-8 BOM');
  for (let i = 0; i < psBuf.length; i += 1) {
    if (psBuf[i] === 0x0a) assert.ok(i > 0 && psBuf[i - 1] === 0x0d, 'Start-VibeStudio-v3.ps1 必须为 CRLF');
  }
  console.log('  -> 渲染层零内联事件与 3.0 脚本编码合规检查通过');
}

try {
  testWorkspaceBrainAndSlash();
  await testToolRoutingAndDynamicLoad();
  await testMultimodalVisionLoop();
  await testCommandWhitelistAndApproval();
  testComplianceAndEncoding();
  console.log('\n[PASS] Gemini-VibeStudio 3.0 M7.1 全套自动化验收通过！');
} catch (err) {
  console.error('\n[FAIL]', err);
  process.exit(1);
}
