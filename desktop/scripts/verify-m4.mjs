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

const { createSecretStore } = require('../main/secret-store');
const {
  createGeminiApiEngine,
  buildFunctionDeclarations,
  sanitizeSchemaForGemini,
  buildThinkingConfig,
  estimateTurnCostUsd,
} = require('../main/engines/gemini-api-engine');
const { createCodeOrchestrator } = require('../main/code-orchestrator');
const { scanAllWorkspacesHandoffs, buildWebHandoffCopyText } = require('../main/handoff-manager');

function testSecretStore() {
  console.log('[1/4] 测试 secret-store 密钥加密存盘与掩码脱敏...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-m4-sec-'));
  try {
    const secPath = path.join(tmpDir, 'secrets.bin');
    const store = createSecretStore({ filePath: secPath });
    assert.strictEqual(store.getSecretStatus().hasGeminiApiKey, false);

    const fakeGeminiKey = 'AIza' + 'SyTestSecretKey1234567890';
    store.setGeminiApiKey(fakeGeminiKey);
    const st = store.getSecretStatus();
    assert.strictEqual(st.hasGeminiApiKey, true);
    assert.ok(st.maskedKey.startsWith('AIzaSy') && st.maskedKey.endsWith('7890'));
    assert.ok(!fs.readFileSync(secPath, 'utf8').includes(fakeGeminiKey), '磁盘文件严禁出现明文密钥');
    assert.strictEqual(store.getGeminiApiKeyInternal(), fakeGeminiKey);

    store.clearGeminiApiKey();
    assert.strictEqual(store.getSecretStatus().hasGeminiApiKey, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testNativeApiEngineWithMockSse() {
  console.log('[2/4] 测试原生 Gemini API 引擎 SSE 流、Schema 清洗与多轮 Function Calling...');
  const cleaned = sanitizeSchemaForGemini({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    additionalProperties: false,
    properties: {
      path: { type: ['string', 'null'], default: 'a.txt', description: '目标路径' },
      mode: { anyOf: [{ type: 'string', enum: ['r', 'w'] }, { type: 'null' }] },
    },
    required: ['path', 'nonexistent'],
  });
  assert.strictEqual(cleaned.additionalProperties, undefined);
  assert.strictEqual(cleaned.$schema, undefined);
  assert.deepStrictEqual(cleaned.required, ['path']);
  assert.deepStrictEqual(buildThinkingConfig('gemini-3.1-pro-preview', 'high'), {
    includeThoughts: true,
    thinkingLevel: 'HIGH',
  });
  assert.deepStrictEqual(buildThinkingConfig('gemini-3-flash-preview', 'max'), {
    includeThoughts: true,
    thinkingLevel: 'HIGH',
  });
  assert.deepStrictEqual(buildThinkingConfig('gemini-4-neon', 'max'), {
    includeThoughts: true,
    thinkingLevel: 'XHIGH',
  });
  assert.deepStrictEqual(buildThinkingConfig('gemini-4-neon', 'off'), {
    includeThoughts: false,
    thinkingLevel: 'LOW',
  });
  assert.deepStrictEqual(buildThinkingConfig('gemini-2.5-pro', 'low'), {
    includeThoughts: true,
    thinkingBudget: 1024,
  });

  // 校验 <=200K 标准计价与 >200K 长上下文阶梯计价
  const shortCost = estimateTurnCostUsd('gemini-4-neon', { promptTokenCount: 100000, candidatesTokenCount: 10000 });
  const longCost = estimateTurnCostUsd('gemini-4-neon', { promptTokenCount: 250000, candidatesTokenCount: 10000 });
  assert.ok(Math.abs(shortCost - 0.32) < 1e-6, `100K 短上下文费率应保持 $2/$12 -> $0.32，实际 ${shortCost}`);
  assert.ok(Math.abs(longCost - 1.18) < 1e-6, `250K 长上下文应按阶梯 $4/$18 计价 -> $1.18，实际 ${longCost}`);

  // 回归校验：FunctionDeclaration 严禁含连字符 `-`，唯一短名去前缀，无参工具省略 parameters
  const declPack = buildFunctionDeclarations([
    { name: 'core-coder.read_files', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'core-exec.run_command', description: '跑命令', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
    { name: 'ext-demo-ops.service_status', description: '查状态', inputSchema: { type: 'object', properties: {} } },
    { name: 'a-mod.ping', description: 'A ping', inputSchema: { type: 'object', properties: {} } },
    { name: 'b-mod.ping', description: 'B ping', inputSchema: { type: 'object', properties: {} } },
  ]);
  for (const d of declPack.declarations) {
    assert.ok(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(d.name), `函数声明名不得包含连字符或点号: ${d.name}`);
  }
  const readFilesDecl = declPack.declarations.find((d) => d.name === 'read_files');
  const statusDecl = declPack.declarations.find((d) => d.name === 'service_status');
  assert.ok(readFilesDecl && readFilesDecl.parameters, '有参唯一工具应映射为短名 read_files');
  assert.ok(statusDecl && statusDecl.parameters === undefined, '无参工具应省略空 parameters');
  assert.strictEqual(declPack.nameMap.get('read_files'), 'core-coder.read_files');
  assert.strictEqual(declPack.nameMap.get('a_mod_ping'), 'a-mod.ping');
  assert.strictEqual(declPack.nameMap.get('b_mod_ping'), 'b-mod.ping');

  let callStep = 0;
  let splitStep = 0;
  let capStep = 0;
  const mockServer = http.createServer((req, res) => {
    if (req.url.startsWith('/v1beta/models?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            { name: 'models/gemini-3.1-pro-preview', displayName: 'Gemini 3.1 Pro', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576, thinking: true },
            { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        })
      );
      return;
    }

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const reqBody = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });

      if (reqBody.includes('测试分包与自愈')) {
        splitStep += 1;
        if (splitStep === 1) {
          // 模拟预览模型首轮仅输出思考后发生 MALFORMED_FUNCTION_CALL
          res.write(
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: { parts: [{ thought: true, text: '先检查畸形重试逻辑' }] },
                  finishReason: 'MALFORMED_FUNCTION_CALL',
                  finishMessage: 'Malformed function call: call:default_api:read_file{file_path:AGENTS.md}',
                },
              ],
              usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 20, thoughtsTokenCount: 20 },
            })}\r\n\r\n`
          );
          res.end();
          return;
        }
        assert.ok(
          reqBody.includes('read_file{file_path:AGENTS.md}') && reqBody.includes('read_files'),
          '畸形重试请求必须向模型反馈 finishMessage 与准确工具声明名'
        );
        // 第二次（自动自愈重试）：故意在多字节中文 UTF-8 与 \r\n\r\n 分隔符中间切片分包发送
        const frameBuf = Buffer.from(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: '跨包中文思考测试' },
                    { text: '跨包中文正文回复成功。' },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: { promptTokenCount: 520, candidatesTokenCount: 40, thoughtsTokenCount: 15 },
          })}\r\n\r\n`,
          'utf8'
        );
        const cut1 = frameBuf.indexOf(Buffer.from('跨包中文正文', 'utf8')) + 2;
        const crlfPos = frameBuf.lastIndexOf(Buffer.from('\r\n\r\n', 'utf8')) + 1;
        res.write(frameBuf.subarray(0, cut1));
        res.write(frameBuf.subarray(cut1, crlfPos));
        res.write(frameBuf.subarray(crlfPos));
        res.end();
        return;
      }

      if (reqBody.includes('测试达上限收尾总结')) {
        capStep += 1;
        const parsedReq = JSON.parse(reqBody);
        if (capStep === 1) {
          assert.ok(Array.isArray(parsedReq.tools) && parsedReq.tools.length > 0, '第 1 轮应带有 tools 声明');
          res.write(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ functionCall: { name: 'read_files', args: { path: 'x.txt' } } }] } }],
              usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20, thoughtsTokenCount: 0 },
            })}\n\n`
          );
          res.end();
          return;
        }
        assert.strictEqual(parsedReq.tools, undefined, '达步数上限后补发的总结请求绝不可再附带 tools');
        assert.ok(reqBody.includes('已达到步数上限'), '达步数上限后应明确要求模型做收尾总结');
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '已执行 read_files 读取 x.txt，核心改动已完成。' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 35, thoughtsTokenCount: 0 },
          })}\n\n`
        );
        res.end();
        return;
      }

      callStep += 1;
      if (callStep === 1) {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ thought: true, text: '先查看文件' }, { functionCall: { name: 'core-coder__read_file', args: { path: 'a.txt' } } }] } }],
            usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 80, thoughtsTokenCount: 40 },
          })}\n\n`
        );
        res.end();
      } else {
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: '已完成读取，文件一切正常。' }] } }],
            usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 60, thoughtsTokenCount: 10 },
          })}\n\n`
        );
        res.end();
      }
    });
  });

  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const port = mockServer.address().port;
  const api = createGeminiApiEngine({ baseUrl: `http://127.0.0.1:${port}` });

  try {
    const models = await api.fetchAvailableModels({ apiKey: 'mock-key' });
    assert.strictEqual(models.length, 1);
    assert.strictEqual(models[0].id, 'gemini-3.1-pro-preview');

    const events = [];
    const execTools = [];
    const res = await api.runTurn({
      apiKey: 'mock-key',
      model: 'gemini-3.1-pro-preview',
      thinkingLevel: 'high',
      mode: 'code',
      promptText: '读取 a.txt',
      mcpTools: [{ name: 'core-coder.read_file', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }],
      onEvent: (ev) => events.push(ev),
      onExecuteTool: async ({ toolName, args }) => {
        execTools.push({ toolName, args });
        return { ok: true, text: 'hello content' };
      },
    });
    assert.strictEqual(execTools.length, 1);
    assert.strictEqual(execTools[0].toolName, 'core-coder.read_file');
    assert.ok(events.some((e) => e.type === 'thought'));
    assert.ok(events.some((e) => e.type === 'text' && e.text.includes('已完成读取')));
    assert.ok(res.estimatedUsd > 0);

    // 回归校验：SSE 跨包 UTF-8 / CRLF 拆分 + MALFORMED_FUNCTION_CALL 单次自愈重试
    const splitEvents = [];
    const splitRes = await api.runTurn({
      apiKey: 'mock-key',
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'medium',
      mode: 'code',
      promptText: '测试分包与自愈',
      mcpTools: [{ name: 'core-coder.read_files', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }],
      onEvent: (ev) => splitEvents.push(ev),
    });
    assert.strictEqual(splitStep, 2, '发生 MALFORMED_FUNCTION_CALL 空正文时应自动干净重试 1 次');
    assert.strictEqual(splitRes.finishReason, 'STOP');
    assert.strictEqual(splitRes.hasVisibleText, true);
    assert.strictEqual(splitRes.parseErrorCount, 0);
    const mergedSplitText = splitEvents.filter((e) => e.type === 'text').map((e) => e.text).join('');
    assert.ok(mergedSplitText.includes('跨包中文正文回复成功'), '跨 TCP 分包的中文与 CRLF SSE 帧应无损还原');

    // 回归校验：达到 maxToolRounds 上限后，自动补发 1 次无工具收尾总结请求
    const capEvents = [];
    const capRes = await api.runTurn({
      apiKey: 'mock-key',
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'medium',
      mode: 'code',
      promptText: '测试达上限收尾总结',
      maxToolRounds: 1,
      mcpTools: [{ name: 'core-coder.read_files', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }],
      onEvent: (ev) => capEvents.push(ev),
      onExecuteTool: async () => ({ ok: true, text: 'x content' }),
    });
    assert.strictEqual(capStep, 2, '达到 maxToolRounds 后应补发 1 次无 tools 收尾总结');
    assert.strictEqual(capRes.hitMaxToolRounds, true);
    assert.strictEqual(capRes.hasVisibleText, true);
    const mergedCapText = capEvents.filter((e) => e.type === 'text').map((e) => e.text).join('');
    assert.ok(mergedCapText.includes('核心改动已完成'));
  } finally {
    mockServer.close();
  }
}

async function testOrchestratorEndToEnd() {
  console.log('[3/4] 测试 code-orchestrator 多会话、原地压缩、预算统计与 HANDOFF.md 互通...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-m4-orch-'));
  const wsDir = path.join(tmpDir, 'demo-repo');
  fs.mkdirSync(wsDir, { recursive: true });

  let failDistillOnce = false;
  let forceEmptyTurnOnce = false;
  let lastSeenMaxToolRounds = 0;
  let lastDistillPrompt = '';
  let lastDistillSystem = '';
  const mockApiEngine = {
    getDefaultModels: () => [{ id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro' }],
    runTurn: async ({ promptText, maxToolRounds, onEvent, onExecuteTool }) => {
      lastSeenMaxToolRounds = maxToolRounds;
      assert.ok(typeof promptText === 'string' && promptText.length > 0);
      if (forceEmptyTurnOnce) {
        forceEmptyTurnOnce = false;
        onEvent({ type: 'thought', text: '内部思考但未能构造出有效工具调用' });
        return {
          usage: { promptTokenCount: 1000, candidatesTokenCount: 0, thoughtsTokenCount: 80, latestContextTokens: 1000 },
          estimatedUsd: 0.01,
          finishReason: 'MALFORMED_FUNCTION_CALL',
          finishMessage: '',
          promptBlockReason: '',
          hasVisibleText: false,
          executedToolCount: 0,
        };
      }
      if (typeof onExecuteTool === 'function') {
        const tRes = await onExecuteTool({
          callId: 'tc_read_1',
          toolName: 'core-coder.read_files',
          args: { paths: ['README.md'] },
        });
        assert.strictEqual(tRes.ok, true, 'orchestrator 应在缺失实例 classifyToolRisk 时自动兜底正常执行工具');
        const tdRes = await onExecuteTool({
          callId: 'tc_todo_1',
          toolName: 'update_todo',
          args: {
            title: '重构登录执行清单',
            items: [
              { id: '1', content: '抽取 Token 校验函数', status: 'done' },
              { id: '2', content: '补充单元测试与回归校验', status: 'in_progress' },
            ],
          },
        });
        assert.strictEqual(tdRes.ok, true, 'orchestrator 应正常执行 update_todo 并持久化 todoState');
      }
      onEvent({ type: 'text', text: 'API 引擎已完成执行。' });
      return {
        usage: { promptTokenCount: 2000, candidatesTokenCount: 300, thoughtsTokenCount: 50, latestContextTokens: 2300 },
        estimatedUsd: 0.42,
      };
    },
    generateText: async ({ systemInstruction, promptText }) => {
      if (failDistillOnce) {
        throw new Error('模拟 429 限流触发降级');
      }
      lastDistillSystem = String(systemInstruction || '');
      lastDistillPrompt = String(promptText || '');
      assert.ok(promptText.includes('请整理以下会话'), '提纯提示词应包含完整会话脉络');
      return {
        text: [
          '# 跨 Agent 任务交接单：端到端实测会话',
          '',
          '## 1. 任务总目标',
          '重构登录逻辑并完成验证。',
          '',
          '## 2. 已完成工作与关键改动',
          '- 已完成首轮压缩与全量提纯测试。',
        ].join('\n'),
        usage: { promptTokenCount: 600, candidatesTokenCount: 120, thoughtsTokenCount: 0 },
        estimatedUsd: 0.01,
      };
    },
  };

  try {
    const store = createSecretStore({ filePath: path.join(tmpDir, 'secrets.bin') });
    store.setGeminiApiKey('AIzaMockTest');

    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'engine.json'),
      secretStore: store,
      apiEngine: mockApiEngine,
      mcpClient: {
        listTools: async () => [],
        callTool: async (name) => ({ ok: true, text: `mock read ok: ${name}` }),
      },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'demo',
        mountedWorkspaces: ['demo'],
        workspacePaths: { demo: wsDir },
        primaryGitBranch: 'main',
        policyMode: 'safe',
      }),
    });

    const sess = orch.createSession({ workspace: 'demo', model: 'gemini-3.1-pro-preview' });
    orch.renameSession(sess.id, '端到端实测会话');
    orch.pinSession(sess.id, true);
    assert.strictEqual(orch.listSessions({ query: '实测' }).length, 1);

    const apiRes = await orch.sendTurn(sess.id, { text: '请重构登录逻辑' });
    assert.strictEqual(apiRes.ok, true);
    assert.strictEqual(orch.getEngineConfig().maxToolRounds, 50, '默认 maxToolRounds 应为 50');
    assert.strictEqual(lastSeenMaxToolRounds, 50, '默认应将 maxToolRounds=50 透传给引擎');

    // 验证自定义 maxToolRounds 保存、边界夹紧与透传
    assert.strictEqual(orch.saveEngineConfig({ maxToolRounds: 80 }).maxToolRounds, 80);
    assert.strictEqual(orch.saveEngineConfig({ maxToolRounds: 999 }).maxToolRounds, 200);
    assert.strictEqual(orch.saveEngineConfig({ maxToolRounds: 1 }).maxToolRounds, 5);
    assert.strictEqual(orch.saveEngineConfig({ maxToolRounds: 50 }).maxToolRounds, 50);

    const quota = orch.getQuotaSummary();
    assert.strictEqual(quota.apiMonthUsd, 0.42);
    assert.ok(quota.apiRemainPercent < 100);
    const calibRes = orch.calibrateApiMonthUsd(12.34);
    assert.strictEqual(calibRes.ok, true);
    assert.strictEqual(orch.getQuotaSummary().apiMonthUsd, 12.34);
    orch.calibrateApiMonthUsd(0.42);

    const updated = orch.getSession(sess.id);
    assert.ok(updated.contextUsage.usedTokens === 2300);

    // 回归校验：仅输出 thought、无正文无工具调用时绝不静默标为 done
    forceEmptyTurnOnce = true;
    const emptyTurnRes = await orch.sendTurn(sess.id, { text: '触发畸形空回复检查' });
    assert.strictEqual(emptyTurnRes.ok, false, '空回复不得返回 ok: true');
    assert.strictEqual(emptyTurnRes.message.status, 'error');
    assert.strictEqual(emptyTurnRes.message.errorCode, 'MALFORMED_FUNCTION_CALL');
    assert.ok(
      emptyTurnRes.message.errorMessage && emptyTurnRes.message.errorMessage.includes('格式异常'),
      '空回复应附带清晰的中文错误说明与重试提示'
    );

    const cmpRes = await orch.compactSessionInPlace(sess.id);
    assert.strictEqual(cmpRes.ok, true);
    assert.strictEqual(cmpRes.distilled, true, '原地压缩有 Key 时应优先 AI 全量提纯');
    assert.strictEqual(cmpRes.session.messages[0].role, 'system-compact');

    const contRes = await orch.compressAndContinue(sess.id);
    assert.strictEqual(contRes.ok, true);
    assert.ok(contRes.session && contRes.session.id !== sess.id, '带摘要新开会话应创建新会话');
    assert.strictEqual(contRes.distilled, true, '带摘要新开会话有 Key 时应优先 AI 全量提纯');
    assert.strictEqual(contRes.session.messages[0].role, 'system-compact');
    assert.strictEqual(contRes.session.workspace, 'demo');
    assert.strictEqual(contRes.session.model, 'gemini-3.1-pro-preview');

    // 验证即使后续多轮超过 16 条对话，buildApiHistoryFromSession 依然永久保留摘要锚点
    for (let turn = 0; turn < 12; turn += 1) {
      contRes.session.messages.push({ id: `u_${turn}`, role: 'user', text: `第 ${turn + 1} 轮追问` });
      contRes.session.messages.push({ id: `a_${turn}`, role: 'assistant', text: `第 ${turn + 1} 轮回答` });
    }
    contRes.session.messages.push({ id: 'u_last', role: 'user', text: '最新提问' });
    const builtHist = orch.buildApiHistoryFromSession(contRes.session);
    assert.ok(builtHist.length <= 16);
    assert.ok(
      builtHist[0].parts && builtHist[0].parts[0] && builtHist[0].parts[0].text.includes('此前已提纯继承'),
      '长对话续聊后仍必须保留头部提纯摘要锚点'
    );

    // 在导出前写入项目 AGENTS.md、既有 HANDOFF.md 与 TASKS.md，校验提纯上下文补全与先读取后归档顺序
    fs.writeFileSync(
      path.join(wsDir, 'AGENTS.md'),
      '# 项目规约\n- VERIFY_CMD_MARKER: mvn test-compile\n- 红线：严禁修改 LegacyEntity.java\n',
      'utf8'
    );
    fs.mkdirSync(path.join(wsDir, '.agent-handoff'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, '.agent-handoff', 'HANDOFF.md'),
      '# 旧交接单\n- PREV_WHITELIST_MARKER: FlowSubmit.java\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(wsDir, '.agent-handoff', 'TASKS.md'),
      '- [ ] TASKS_ITEM_MARKER: 完成联调校验\n',
      'utf8'
    );

    const exp = await orch.exportSessionToHandoff(sess.id, { workspaceRoot: wsDir, alias: 'demo', gitBranch: 'main' });
    assert.strictEqual(exp.ok, true);
    assert.strictEqual(exp.distilled, true, '有可用 API Key 时应优先走 AI 全量提纯');
    assert.ok(exp.archivedPath && fs.existsSync(exp.archivedPath), '导出应先归档旧交接单至 history/');
    assert.ok(lastDistillSystem.includes('AGENTS.md') && lastDistillSystem.includes('todoState'), 'handoff 系统指令应引导结合规约与任务清单');
    assert.ok(lastDistillPrompt.includes('抽取 Token 校验函数') && lastDistillPrompt.includes('补充单元测试与回归校验'), '提纯提示词应注入 todoState 任务进度');
    assert.ok(lastDistillPrompt.includes('VERIFY_CMD_MARKER: mvn test-compile'), '提纯提示词应注入 AGENTS.md 验证命令参考');
    assert.ok(lastDistillPrompt.includes('PREV_WHITELIST_MARKER: FlowSubmit.java'), '提纯提示词应注入原有 HANDOFF.md 白名单约束');
    assert.ok(lastDistillPrompt.includes('TASKS_ITEM_MARKER: 完成联调校验'), '提纯提示词应注入 TASKS.md 任务参考');
    assert.ok(fs.existsSync(path.join(wsDir, '.agent-handoff', 'HANDOFF.md')));
    assert.ok(fs.readFileSync(path.join(wsDir, '.agent-handoff', 'HANDOFF.md'), 'utf8').includes('## 1. 任务总目标'));

    // 回归校验：AI 提纯失败时自动降级为离线全量结构化摘要，且旧交接单归档至 history/ 并保留 todoState
    failDistillOnce = true;
    const expFallback = await orch.exportSessionToHandoff(sess.id, { workspaceRoot: wsDir, alias: 'demo', gitBranch: 'main' });
    assert.strictEqual(expFallback.ok, true);
    assert.strictEqual(expFallback.distilled, false, '提纯失败应无缝降级为离线全量结构化摘要');
    assert.ok(expFallback.archivedPath && fs.existsSync(expFallback.archivedPath), '二次导出应自动归档旧 HANDOFF.md 至 history/');
    const fallbackBody = fs.readFileSync(path.join(wsDir, '.agent-handoff', 'HANDOFF.md'), 'utf8');
    assert.ok(fallbackBody.includes('## 2. 历史阶段压缩脉络'), '离线全量兜底应继承历史压缩摘要');
    assert.ok(fallbackBody.includes('抽取 Token 校验函数') && fallbackBody.includes('补充单元测试与回归校验'), '离线全量兜底应保留 todoState 清单');

    const imp = orch.importHandoffToSession({ workspaceRoot: wsDir, alias: 'demo' });
    assert.strictEqual(imp.ok, true);
    assert.ok(imp.session.messages.some((m) => m.text.includes('跨端交接单')));
    assert.ok(imp.session.contextUsage && imp.session.contextUsage.usedTokens > 0, '导入交接单后应估算更新 contextUsage');

    // 验证导入交接单后即使续聊超过 16 条对话，buildApiHistoryFromSession 依然锚定保留该交接单
    for (let turn = 0; turn < 12; turn += 1) {
      imp.session.messages.push({ id: `iu_${turn}`, role: 'user', text: `交接后续追问 ${turn + 1}` });
      imp.session.messages.push({ id: `ia_${turn}`, role: 'assistant', text: `交接后续回答 ${turn + 1}` });
    }
    imp.session.messages.push({ id: `iu_last`, role: 'user', text: '最终追问' });
    const impHist = orch.buildApiHistoryFromSession(imp.session);
    assert.ok(impHist.length <= 16);
    assert.ok(
      impHist[0].parts && impHist[0].parts[0] && impHist[0].parts[0].text.includes('已导入跨端交接单'),
      '交接单导入后长期续聊必须永久保留交接单锚点'
    );

    // 回归校验：删除全部会话到最后一个时，后端原子补建唯一 1 条替代会话，绝不出现 0 条或 2 条
    const allItems = orch.listSessions();
    let lastDelRes = null;
    for (const item of allItems) {
      lastDelRes = orch.deleteSession(item.id);
    }
    assert.ok(lastDelRes && lastDelRes.ok === true && lastDelRes.replacementSession, '删除最后一个会话时应返回唯一替代会话');
    const afterAllDeleted = orch.listSessions();
    assert.strictEqual(afterAllDeleted.length, 1, '删除最后一个会话后应仅保留 1 条新会话');
    assert.strictEqual(afterAllDeleted[0].id, lastDelRes.replacementSession.id);

    // 回归校验：scanAllWorkspacesHandoffs 与 buildWebHandoffCopyText
    const wsSecond = path.join(tmpDir, 'second-repo');
    fs.mkdirSync(path.join(wsSecond, '.agent-handoff'), { recursive: true });
    fs.writeFileSync(path.join(wsSecond, '.agent-handoff', 'HANDOFF.md'), '# 第二个项目交接单\ntoken: secret123456789\n', 'utf8');
    const scanned = scanAllWorkspacesHandoffs({ demo: wsDir, second: wsSecond }, 'demo');
    assert.strictEqual(scanned.length, 2, '应扫描出全部常用项目的 HANDOFF.md');
    const webCopy = buildWebHandoffCopyText(path.join(wsSecond, '.agent-handoff', 'HANDOFF.md'), 'second');
    assert.strictEqual(webCopy.ok, true);
    assert.ok(!webCopy.text.includes('secret123456789'), '复制文本应自动脱敏 token');
    assert.ok(webCopy.text.includes('第二个项目交接单'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testZeroBanRiskRedlines() {
  console.log('[4/4] 静态扫描守护：零网页自动化注入、零 CDP / webContents.debugger...');
  const winCode = fs.readFileSync(path.join(desktopRoot, 'main', 'window.js'), 'utf8');
  assert.ok(!winCode.includes('bridge-core.js'), 'window.js 严禁再向 geminiView 注入 bridge-core.js');
  assert.ok(!winCode.includes('webContents.debugger'), 'window.js 严禁使用 CDP debugger');

  const preloadCode = fs.readFileSync(path.join(desktopRoot, 'preload', 'gemini-preload.js'), 'utf8');
  assert.ok(!preloadCode.includes('__vibeBridge'), 'gemini-preload.js 严禁向 gemini.google.com 暴露自动化桥接对象');

  for (const sub of ['main', 'preload']) {
    const dir = path.join(desktopRoot, sub);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.js')) {
        const txt = fs.readFileSync(path.join(dir, entry.name), 'utf8');
        assert.ok(!txt.includes('webContents.debugger'), `${sub}/${entry.name} 不得包含 CDP 调用`);
      }
    }
  }
}

async function main() {
  testSecretStore();
  await testNativeApiEngineWithMockSse();
  await testOrchestratorEndToEnd();
  testZeroBanRiskRedlines();
  console.log('\n[PASS] M4 全部 4 项核心能力与零账号风控红线自动化验收通过！');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
