import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const { createSecretStore } = require('../main/secret-store');
const {
  COMPAT_PROVIDER_PRESETS,
  normalizeBaseUrl,
  sanitizeSchemaForOpenAi,
  buildOpenAiTools,
  createThinkStreamParser,
  createOpenAiCompatEngine,
} = require('../main/engines/openai-compat-engine');
const {
  createCodeOrchestrator,
  parseCompatModelId,
  formatCompatModelId,
} = require('../main/code-orchestrator');

function testPresetsAndValidators() {
  console.log('[1/5] 测试 5 通用预设、URL 安全校验、Schema 清洗与 <think> 跨包流解析...');
  const ids = COMPAT_PROVIDER_PRESETS.map((p) => p.id);
  assert.deepStrictEqual(ids, ['deepseek', 'siliconflow', 'dashscope', 'openrouter', 'ollama', 'custom']);
  assert.strictEqual(COMPAT_PROVIDER_PRESETS.find((p) => p.id === 'ollama').needsKey, false);

  const dsPreset = COMPAT_PROVIDER_PRESETS.find((p) => p.id === 'deepseek');
  assert.strictEqual(dsPreset.supportsReasoningEffort, true);
  assert.strictEqual(dsPreset.contextLimit, 1000000);
  assert.deepStrictEqual(dsPreset.defaultModels, ['deepseek-flash', 'deepseek-v4-pro']);

  const sfPreset = COMPAT_PROVIDER_PRESETS.find((p) => p.id === 'siliconflow');
  assert.strictEqual(sfPreset.supportsReasoningEffort, true);
  assert.strictEqual(sfPreset.contextLimit, 1000000);
  assert.deepStrictEqual(sfPreset.defaultModels, ['deepseek-ai/DeepSeek-V4.1-Flash', 'deepseek-ai/DeepSeek-V4-Pro', 'zai-org/GLM-5.3']);

  const dashPreset = COMPAT_PROVIDER_PRESETS.find((p) => p.id === 'dashscope');
  assert.strictEqual(dashPreset.supportsReasoningEffort, true);
  assert.strictEqual(dashPreset.contextLimit, 1000000);
  assert.deepStrictEqual(dashPreset.defaultModels, ['qwen3-coder-plus', 'qwen3.7-plus', 'qwen-plus']);

  const orPreset = COMPAT_PROVIDER_PRESETS.find((p) => p.id === 'openrouter');
  assert.strictEqual(orPreset.useProxy, true);
  assert.strictEqual(orPreset.supportsReasoningEffort, true);
  assert.strictEqual(orPreset.contextLimit, 1000000);
  assert.deepStrictEqual(orPreset.defaultModels, ['anthropic/claude-sonnet-5', 'openai/gpt-5.4', 'deepseek/deepseek-v4-flash']);

  const olPreset = COMPAT_PROVIDER_PRESETS.find((p) => p.id === 'ollama');
  assert.strictEqual(olPreset.useProxy, false);
  assert.strictEqual(olPreset.supportsReasoningEffort, true);
  assert.strictEqual(olPreset.contextLimit, 131072);
  assert.deepStrictEqual(olPreset.defaultModels, ['qwen3-coder:30b', 'glm-4.7-flash']);

  assert.strictEqual(normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions'), 'https://api.deepseek.com/v1');
  assert.strictEqual(normalizeBaseUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1');
  assert.strictEqual(normalizeBaseUrl('http://192.168.1.50:8000/v1/models'), 'http://192.168.1.50:8000/v1');
  assert.throws(() => normalizeBaseUrl(''), /不能为空/);
  assert.throws(() => normalizeBaseUrl('file:///etc/passwd'), /协议/);
  assert.throws(() => normalizeBaseUrl('javascript:alert(1)'), /协议/);
  assert.throws(() => normalizeBaseUrl('http://api.example.com/v1'), /公网渠道仅支持 HTTPS/);

  const schema = sanitizeSchemaForOpenAi({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'OBJECT',
    properties: {
      path: { type: ['string', 'null'], description: '文件路径' },
      mode: { anyOf: [{ type: 'string', enum: ['a', 'b'] }, { type: 'null' }] },
    },
    required: ['path', 'missing_field'],
  });
  assert.strictEqual(schema.$schema, undefined);
  assert.strictEqual(schema.type, 'object');
  assert.strictEqual(schema.properties.path.type, 'string');
  assert.deepStrictEqual(schema.required, ['path']);

  const built = buildOpenAiTools([
    { name: 'core-coder.read_files', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'a.ping', description: 'A', inputSchema: { type: 'object', properties: {} } },
    { name: 'b.ping', description: 'B', inputSchema: { type: 'object', properties: {} } },
  ]);
  assert.strictEqual(built.nameMap.get('read_files'), 'core-coder.read_files');
  assert.strictEqual(built.nameMap.get('a_ping'), 'a.ping');
  assert.strictEqual(built.nameMap.get('b_ping'), 'b.ping');

  let thoughtOut = '';
  let textOut = '';
  const parser = createThinkStreamParser(
    (t) => { thoughtOut += t; },
    (x) => { textOut += x; }
  );
  for (const ch of ['先', '<thi', 'nk>内部', '思考</th', 'ink>正文<', 'strong>保留']) {
    parser.push(ch);
  }
  parser.flush();
  assert.strictEqual(thoughtOut, '内部思考');
  assert.strictEqual(textOut, '先正文<strong>保留');

  assert.deepStrictEqual(parseCompatModelId('compat:ollama:qwen2.5-coder:7b'), {
    isCompat: true,
    providerId: 'ollama',
    modelId: 'qwen2.5-coder:7b',
  });
  assert.strictEqual(formatCompatModelId('deepseek', 'deepseek-chat'), 'compat:deepseek:deepseek-chat');
}

function testSecretStoreCompatKeys() {
  console.log('[2/5] 测试 secret-store 多兼容渠道密钥加密存盘与脱敏隔离...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-compat-sec-'));
  try {
    const secFile = path.join(tmpDir, 'secrets.bin');
    const store = createSecretStore({ filePath: secFile });
    assert.strictEqual(store.getSecretStatus().hasAnyCompatKey, false);

    store.setGeminiApiKey('AIzaSyGeminiKey12345678');
    store.setCompatApiKey('deepseek', 'sk-deepseek-secret-998877');
    store.setCompatApiKey('openrouter', 'sk-or-v1-secret-112233');

    const st = store.getSecretStatus();
    assert.strictEqual(st.hasGeminiApiKey, true);
    assert.strictEqual(st.hasAnyCompatKey, true);
    assert.strictEqual(st.compatKeys.deepseek.hasKey, true);
    assert.ok(st.compatKeys.deepseek.maskedKey.endsWith('8877'));
    assert.strictEqual(store.getCompatApiKeyInternal('deepseek'), 'sk-deepseek-secret-998877');

    const diskRaw = fs.readFileSync(secFile, 'utf8');
    assert.ok(!diskRaw.includes('sk-deepseek-secret-998877'), '磁盘文件严禁明文出现兼容密钥');
    assert.ok(!diskRaw.includes('sk-or-v1-secret-112233'), '磁盘文件严禁明文出现兼容密钥');

    store.clearCompatApiKey('deepseek');
    assert.strictEqual(store.getCompatApiKeyInternal('deepseek'), '');
    assert.strictEqual(store.getCompatApiKeyInternal('openrouter'), 'sk-or-v1-secret-112233');
    assert.strictEqual(store.getGeminiApiKeyInternal(), 'AIzaSyGeminiKey12345678');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function startMockOpenAiServer() {
  let multiToolRound = 0;
  let malformedArgRound = 0;
  let capRound = 0;
  let planChecked = false;
  let abortHit = false;
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (req.url === '/v1/models') {
      assert.strictEqual(auth, 'Bearer sk-mock-compat-key');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'mock-coder', owned_by: 'mock' },
            { id: 'mock-reasoner', owned_by: 'mock' },
            { id: 'text-embedding-3-small', owned_by: 'mock' },
            { id: 'whisper-1', owned_by: 'mock' },
            { id: 'dall-e-3', owned_by: 'mock' },
            { id: 'bge-reranker-large', owned_by: 'mock' },
          ],
        })
      );
      return;
    }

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
      const lastUserText = JSON.stringify(body.messages[body.messages.length - 1] || {});

      if (body.stream === false) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '<think>先核对要保留的锚点</think>\n# 跨 Agent 任务交接单：兼容渠道实测\n- 已完成 Mock OpenAI 兼容通道集成并验证流式、工具调用与白名单约束。\n## 1. 任务总目标\n确保兼容 OpenAI 模型可用且隔离。\n## 2. 已完成工作与关键改动\n- desktop/main/engines/openai-compat-engine.js 已接入。\n## 3. 允许修改的文件白名单与红线约束\n- 仅限白名单内文件，禁止泄露密钥。\n## 4. 未完成步骤\n- 持续监控线上稳定性。\n## 5. 单条可执行验证命令与当前 Git 状态\n- npm run verify:compat\n## 6. 外部接手指引\n- 读 AGENTS.md 和交接单，先汇报等我指令',
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 320, completion_tokens: 140 },
          })
        );
        return;
      }

      if (bodyStr.includes('TEST_THINKING_OFF_NONE')) {
        assert.strictEqual(body.reasoning_effort, 'none', 'off 思考深度在支持 reasoning_effort 时应发送 none');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '关闭思考模式直出完成。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 40, completion_tokens: 8 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_THINKING_MAX_NATIVE')) {
        assert.strictEqual(body.reasoning_effort, 'max', '极致思考模式应原样发送 reasoning_effort=max');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '极致深度长链推导中...' } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '极致思考模式完成。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 60, completion_tokens: 24, completion_tokens_details: { reasoning_tokens: 18 } },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_THINKING_MAX_DOWNGRADE_HIGH')) {
        if (body.reasoning_effort === 'max') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid value for reasoning_effort: unsupported value max' } }));
          return;
        }
        assert.strictEqual(body.reasoning_effort, 'high', 'max 400 后应自动降级到 high 重试');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'max 降级 high 重试成功。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 55, completion_tokens: 12 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_IMAGE_AUTO_FALLBACK')) {
        const hasImageUrlPart = (body.messages || []).some(
          (m) => Array.isArray(m.content) && m.content.some((c) => c && c.type === 'image_url')
        );
        if (hasImageUrlPart) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'This model does not support image_url multimodal input' } }));
          return;
        }
        assert.ok(bodyStr.includes('已省略截图'), '降级重试请求应保留文字占位并去除 image_url');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '图片降级纯文本续跑成功。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 50, completion_tokens: 12 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_REASONING_EFFORT_400_FALLBACK') && body.reasoning_effort !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }));
        return;
      }

      if (bodyStr.includes('TEST_STREAM_OPTIONS_400') && body.stream_options) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }));
        return;
      }

      if (bodyStr.includes('TEST_IMAGE_REJECT_400')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'This model does not support image_url multimodal content' } }));
        return;
      }

      if (bodyStr.includes('TEST_PLAN_FILTER')) {
        planChecked = true;
        const names = (body.tools || []).map((t) => t.function.name);
        assert.ok(names.includes('read_files'), 'plan 模式应包含只读工具');
        assert.ok(!names.includes('edit_file'), 'plan 模式严禁传递写工具');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '只读规划完成。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 50, completion_tokens: 10 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_ABORT_STREAM')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '开始输出一半' } }] })}\n\n`);
        const timer = setTimeout(() => {
          if (!res.destroyed) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '不应该看到这里' }, finish_reason: 'stop' }] })}\n\n`);
            res.end();
          }
        }, 5000);
        req.on('close', () => {
          abortHit = true;
          clearTimeout(timer);
        });
        return;
      }

      if (bodyStr.includes('TEST_MAX_ROUNDS')) {
        capRound += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (capRound <= 2) {
          assert.ok(Array.isArray(body.tools) && body.tools.length > 0);
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: `call_cap_${capRound}`, type: 'function', function: { name: 'read_files', arguments: '{"path":"a.txt"}' } },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 20 },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        assert.strictEqual(body.tools, undefined, '达轮次上限后收尾请求绝不得附带 tools');
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '达到轮次上限后的总结收尾完成。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 130, completion_tokens: 18 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_MALFORMED_ARG')) {
        malformedArgRound += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (malformedArgRound === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, id: 'call_bad', type: 'function', function: { name: 'read_files', arguments: '{bad_json' } }],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        assert.ok(lastUserText.includes('参数 JSON 解析失败'), '应向模型返回 JSON 解析错误提示以自我修正');
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '已修正参数并完成。' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 90, completion_tokens: 15 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (bodyStr.includes('TEST_MULTI_TOOL_AND_SPLIT')) {
        multiToolRound += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (multiToolRound === 1) {
          assert.strictEqual(body.reasoning_effort, 'high', '支持 reasoning_effort 时应携带档位');
          // 刻意把 tool_calls.arguments 与 reasoning_content 拆成多帧 SSE
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '第一步推理：' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_files', arguments: '{"path":' } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"demo.txt"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 200, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 12 } } })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        // 第 2 轮检查多轮工具回传 reasoning_content + 携带截图 image_url + 再发跨包 UTF-8 <think> + 正文
        const prevAssistantToolMsg = (body.messages || []).find(
          (m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0
        );
        assert.ok(prevAssistantToolMsg, '第 2 轮请求必须包含上一轮 assistant tool_calls 消息');
        assert.strictEqual(
          prevAssistantToolMsg.reasoning_content,
          '第一步推理：',
          'DeepSeek V4.1 多轮工具调用必须原样回传上一轮的 reasoning_content，否则官网接口会报 400'
        );
        assert.ok(bodyStr.includes('data:image/png;base64,'), '工具返回截图应随 user image_url 附带给模型');
        const sseChunk1 = Buffer.from(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '<thi' } }] })}\r\n\r\ndata: ${JSON.stringify({ choices: [{ delta: { content: 'nk>中文跨包思考' } }] })}\r\n\r\n`,
          'utf8'
        );
        const sseChunk2 = Buffer.from(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '</think>跨包中文最终答复成功。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 50 } })}\r\n\r\ndata: [DONE]\r\n\r\n`,
          'utf8'
        );
        const cut = sseChunk2.indexOf(Buffer.from('跨包中文最终', 'utf8')) + 2;
        res.write(sseChunk1);
        res.write(sseChunk2.subarray(0, cut));
        res.write(sseChunk2.subarray(cut));
        res.end();
        return;
      }

      // 默认通用 SSE 响应
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '快速思考。' } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: `兼容通道回复：收到 ${body.model}` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 25 },
        })}\n\n`
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
    getFlags: () => ({ planChecked, abortHit }),
  };
}

async function testEngineDirect(mock) {
  console.log('[3/5] 测试 OpenAI 兼容引擎（/models 过滤、SSE 思考/正文、工具调用、Plan过滤、400回退、限轮与中止）...');
  const engine = createOpenAiCompatEngine();
  const models = await engine.fetchAvailableModels({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
  });
  const modelIds = models.map((m) => m.id);
  assert.deepStrictEqual(modelIds, ['mock-coder', 'mock-reasoner'], '应过滤掉 embedding / whisper / dall-e / reranker');

  const tools = [
    { name: 'core-coder.read_files', risk: 'read', description: '读文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'core-coder.edit_file', risk: 'write', description: '改文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'load_tool_group', risk: 'read', description: '加载组', inputSchema: { type: 'object', properties: { group: { type: 'string' } } } },
  ];

  // 1) 多轮工具 + 思考 + 跨包 UTF-8 + 截图回传 + reasoning_effort
  let thoughts = '';
  let texts = '';
  let sawCtx = false;
  const r1 = await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-reasoner',
    thinkingLevel: 'high',
    supportsReasoningEffort: true,
    mode: 'code',
    promptText: 'TEST_MULTI_TOOL_AND_SPLIT',
    mcpTools: tools,
    onEvent: (ev) => {
      if (ev.type === 'thought') thoughts += ev.text;
      if (ev.type === 'text') texts += ev.text;
      if (ev.type === 'context-usage') sawCtx = true;
    },
    onExecuteTool: async ({ toolName, args }) => {
      assert.strictEqual(toolName, 'core-coder.read_files');
      assert.deepStrictEqual(args, { path: 'demo.txt' });
      return {
        ok: true,
        text: 'demo ok',
        images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
        updatedTools: tools,
      };
    },
  });
  assert.ok(thoughts.includes('第一步推理：') && thoughts.includes('中文跨包思考'));
  assert.strictEqual(texts, '跨包中文最终答复成功。');
  assert.strictEqual(sawCtx, true);
  assert.strictEqual(r1.executedToolCount, 1);
  assert.strictEqual(r1.usage.thoughtsTokenCount, 12);

  // 2) Plan 模式只读过滤
  let planTxt = '';
  await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    mode: 'plan',
    promptText: 'TEST_PLAN_FILTER',
    mcpTools: tools,
    onEvent: (ev) => { if (ev.type === 'text') planTxt += ev.text; },
  });
  assert.strictEqual(planTxt, '只读规划完成。');
  assert.strictEqual(mock.getFlags().planChecked, true);

  // 3) stream_options 400 自动回退重试
  let fallbackTxt = '';
  await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    promptText: 'TEST_STREAM_OPTIONS_400',
    mcpTools: [],
    onEvent: (ev) => { if (ev.type === 'text') fallbackTxt += ev.text; },
  });
  assert.ok(fallbackTxt.includes('收到 mock-coder'));

  // 3b) thinkingLevel='off' 发送 reasoning_effort='none' 及 400 自动降级重试
  let offTxt = '';
  await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    thinkingLevel: 'off',
    supportsReasoningEffort: true,
    promptText: 'TEST_THINKING_OFF_NONE',
    mcpTools: [],
    onEvent: (ev) => { if (ev.type === 'text') offTxt += ev.text; },
  });
  assert.strictEqual(offTxt, '关闭思考模式直出完成。');

  let effortFallbackTxt = '';
  await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    thinkingLevel: 'off',
    supportsReasoningEffort: true,
    promptText: 'TEST_REASONING_EFFORT_400_FALLBACK',
    mcpTools: [],
    onEvent: (ev) => { if (ev.type === 'text') effortFallbackTxt += ev.text; },
  });
  assert.ok(effortFallbackTxt.includes('收到 mock-coder'));

  // 3c) thinkingLevel='max' 发送 reasoning_effort='max' 与不支持 max 时 400 自动降级为 high
  let maxTxt = '';
  const maxRes = await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-reasoner',
    thinkingLevel: 'max',
    supportsReasoningEffort: true,
    promptText: 'TEST_THINKING_MAX_NATIVE',
    mcpTools: [],
    onEvent: (ev) => { if (ev.type === 'text') maxTxt += ev.text; },
  });
  assert.strictEqual(maxTxt, '极致思考模式完成。');
  assert.strictEqual(maxRes.usage.thoughtsTokenCount, 18);

  let maxDowngradeTxt = '';
  await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    thinkingLevel: 'max',
    supportsReasoningEffort: true,
    promptText: 'TEST_THINKING_MAX_DOWNGRADE_HIGH',
    mcpTools: [],
    onEvent: (ev) => { if (ev.type === 'text') maxDowngradeTxt += ev.text; },
  });
  assert.strictEqual(maxDowngradeTxt, 'max 降级 high 重试成功。');

  // 4) 图片遇 400 自动降级纯文本续跑 + 彻底拒绝时保留友好报错
  let imgFallbackTxt = '';
  await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    promptText: 'TEST_IMAGE_AUTO_FALLBACK',
    attachments: [{ isImage: true, path: path.join(process.cwd(), 'package.json'), mimeType: 'image/png' }],
    onEvent: (ev) => { if (ev.type === 'text') imgFallbackTxt += ev.text; },
  });
  assert.strictEqual(imgFallbackTxt, '图片降级纯文本续跑成功。');

  await assert.rejects(
    () =>
      engine.runTurn({
        baseUrl: mock.baseUrl,
        apiKey: 'sk-mock-compat-key',
        model: 'mock-coder',
        promptText: 'TEST_IMAGE_REJECT_400',
        attachments: [{ isImage: true, path: path.join(process.cwd(), 'package.json'), mimeType: 'image/png' }],
      }),
    /不支持图片输入/
  );

  // 5) 畸形 tool_calls JSON 容错
  let malTxt = '';
  const malRes = await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    promptText: 'TEST_MALFORMED_ARG',
    mcpTools: tools,
    onEvent: (ev) => { if (ev.type === 'text') malTxt += ev.text; },
  });
  assert.strictEqual(malRes.parseErrorCount, 1);
  assert.strictEqual(malTxt, '已修正参数并完成。');

  // 6) maxToolRounds 上限无工具收尾
  let capTxt = '';
  const capRes = await engine.runTurn({
    baseUrl: mock.baseUrl,
    apiKey: 'sk-mock-compat-key',
    model: 'mock-coder',
    promptText: 'TEST_MAX_ROUNDS',
    maxToolRounds: 2,
    mcpTools: tools,
    onEvent: (ev) => { if (ev.type === 'text') capTxt += ev.text; },
    onExecuteTool: async () => ({ ok: true, text: 'ok' }),
  });
  assert.strictEqual(capRes.hitMaxToolRounds, true);
  assert.strictEqual(capTxt, '达到轮次上限后的总结收尾完成。');

  // 7) AbortSignal 中途断流
  const ac = new AbortController();
  let abortChunkSeen = false;
  await assert.rejects(
    () =>
      engine.runTurn({
        baseUrl: mock.baseUrl,
        apiKey: 'sk-mock-compat-key',
        model: 'mock-coder',
        promptText: 'TEST_ABORT_STREAM',
        signal: ac.signal,
        onEvent: (ev) => {
          if (ev.type === 'text' && !abortChunkSeen) {
            abortChunkSeen = true;
            setTimeout(() => ac.abort(), 30);
          }
        },
      }),
    (err) => err && err.name === 'AbortError'
  );
  await new Promise((r) => setTimeout(r, 80));
  assert.strictEqual(mock.getFlags().abortHit, true);
}

async function testOrchestratorIntegration(mock) {
  console.log('[4/5] 测试编排器（纯兼容渠道开工、预算隔离、同会话 Gemini<->兼容互切、AI提纯压缩/交接、删渠道回退）...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-compat-orch-'));
  const wsDir = path.join(tmpDir, 'demo-repo');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'README.md'), '# Demo Repo\n', 'utf8');

  try {
    const store = createSecretStore({ filePath: path.join(tmpDir, 'secrets.bin') });
    // 刻意不配 Gemini Key，只配兼容渠道与开启 Gemini 硬预算阻断
    const compatEngine = createOpenAiCompatEngine();
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: path.join(tmpDir, 'engine.json'),
      secretStore: store,
      apiEngine: {
        getDefaultModels: () => [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', contextLimit: 1048576, supportsThinking: true }],
        runTurn: async () => { throw new Error('不应在兼容轮次调用 Gemini'); },
      },
      openaiCompatEngine: compatEngine,
      mcpClient: { listTools: async () => [], classifyToolRisk: () => 'read' },
      getWorkspaceContext: () => ({
        primaryWorkspace: 'demo',
        mountedWorkspaces: ['demo'],
        workspacePaths: { demo: wsDir },
        primaryGitBranch: 'main',
        policyMode: 'safe',
      }),
    });

    // 模拟 Gemini 月度硬预算耗尽（$11 / $10 且开启 hardStop）
    fs.writeFileSync(
      path.join(tmpDir, 'usage.json'),
      JSON.stringify({
        day: new Date().toISOString().slice(0, 10),
        month: new Date().toISOString().slice(0, 7),
        apiMonthUsd: 11.0,
        apiPromptTokens: 1000,
        apiOutputTokens: 200,
        apiThoughtTokens: 0,
        apiCallsMonth: 5,
      }),
      'utf8'
    );
    orch.saveEngineConfig({
      apiBudgetPreset: 'pro',
      apiMonthBudgetUsd: 10,
      apiHardStop: true,
    });
    assert.strictEqual(orch.getQuotaSummary().apiHardBlocked, true);

    const savedProvider = orch.upsertCompatProvider({
      id: 'mock',
      preset: 'custom',
      name: 'Mock OpenAI',
      baseUrl: mock.baseUrl,
      enabled: true,
      supportsReasoningEffort: true,
      contextLimit: 65536,
      models: ['mock-coder', 'mock-reasoner'],
    });
    store.setCompatApiKey(savedProvider.id, 'sk-mock-compat-key');

    const catalog = orch.getModelCatalog();
    assert.strictEqual(catalog.compatModels.length, 2);
    assert.strictEqual(catalog.compatModels[0].id, 'compat:mock:mock-coder');

    const sess = orch.createSession({ workspace: 'demo', model: 'compat:mock:mock-coder' });
    assert.strictEqual(sess.engine, 'openai-compat');
    assert.strictEqual(sess.contextUsage.maxTokens, 65536);

    // 尽管 Gemini 已触发 apiHardBlocked，兼容渠道照常运行！
    const turnOut = await orch.sendTurn(sess.id, { text: '你好兼容渠道' });
    assert.strictEqual(turnOut.ok, true);
    const reloaded = orch.getSession(sess.id);
    assert.strictEqual(reloaded.engine, 'openai-compat');
    const lastAssistant = reloaded.messages[reloaded.messages.length - 1];
    assert.strictEqual(lastAssistant.status, 'done');
    assert.ok(lastAssistant.text.includes('收到 mock-coder'));

    // 检查预算隔离：Gemini 未增，兼容独立统计增加
    const qAfter = orch.getQuotaSummary();
    assert.strictEqual(qAfter.apiCallsMonth, 5);
    assert.strictEqual(qAfter.apiMonthUsd, 11);
    assert.strictEqual(qAfter.compatCallsMonth, 1);
    assert.ok(qAfter.compatPromptTokens > 0);
    assert.ok(qAfter.compatOutputTokens > 0);

    // 同会话 Gemini <-> 兼容模型切换、按模型独立记忆思考档位与历史无损
    orch.switchEngineOrModel(sess.id, { model: 'gemini-4-neon', thinkingLevel: 'low' });
    assert.strictEqual(orch.getSession(sess.id).engine, 'api');
    assert.strictEqual(orch.getSession(sess.id).thinkingLevel, 'low');
    assert.strictEqual(orch.getSession(sess.id).contextUsage.maxTokens, 1048576);
    orch.switchEngineOrModel(sess.id, { model: 'compat:mock:mock-reasoner', thinkingLevel: 'max' });
    assert.strictEqual(orch.getSession(sess.id).thinkingLevel, 'max');
    // 切回 Gemini 不带 thinkingLevel，应自动恢复 low，而非沿用兼容的 max
    orch.switchEngineOrModel(sess.id, { model: 'gemini-4-neon' });
    assert.strictEqual(orch.getSession(sess.id).thinkingLevel, 'low');
    // 新建 Gemini 会话也应继承记住的 low
    const freshGeminiSess = orch.createSession({ workspace: 'demo', model: 'gemini-4-neon' });
    assert.strictEqual(freshGeminiSess.thinkingLevel, 'low');
    // 再切回 mock-reasoner 不带 thinkingLevel，应恢复记住的 max
    orch.switchEngineOrModel(sess.id, { model: 'compat:mock:mock-reasoner' });
    const switchedBack = orch.getSession(sess.id);
    assert.strictEqual(switchedBack.thinkingLevel, 'max');
    assert.strictEqual(orch.getModelCatalog().modelThinkingPrefs['compat:mock:mock-reasoner'], 'max');
    assert.strictEqual(orch.getModelCatalog().modelThinkingPrefs['gemini-4-neon'], 'low');
    assert.strictEqual(switchedBack.engine, 'openai-compat');
    assert.strictEqual(switchedBack.contextUsage.maxTokens, 65536);
    assert.ok(switchedBack.messages.some((m) => m.role === 'system-switch' && m.text.includes('mock-reasoner (Mock OpenAI)')));
    const historyCheck = orch.buildApiHistoryFromSession(switchedBack);
    assert.ok(historyCheck.some((h) => JSON.stringify(h).includes('收到 mock-coder')));

    // 就地更新兼容渠道 contextLimit 时不丢失 API Key 且同步更新现有兼容会话的 contextUsage.maxTokens
    orch.upsertCompatProvider({
      id: 'mock',
      preset: 'custom',
      name: 'Mock OpenAI',
      baseUrl: mock.baseUrl,
      enabled: true,
      supportsReasoningEffort: true,
      contextLimit: 262144,
      models: ['mock-coder', 'mock-reasoner'],
    });
    assert.strictEqual(store.getCompatApiKeyInternal('mock'), 'sk-mock-compat-key', '修改 contextLimit 后加密 Key 必须完好');
    const syncedSess = orch.getSession(sess.id);
    assert.strictEqual(syncedSess.contextUsage.maxTokens, 262144, '兼容渠道更新 contextLimit 后必须实时同步同渠道会话上限');
    const expectedPct = Math.min(100, Number((((syncedSess.contextUsage.usedTokens || 0) / 262144) * 100).toFixed(1)));
    assert.strictEqual(syncedSess.contextUsage.percent, expectedPct, '同步更新 contextLimit 后百分比应重算一致');

    // 设置页修改默认模型/思考深度双向同步 + 预算护栏夹紧 + 校准本月已用金额
    const savedCfg = orch.saveEngineConfig({ defaultApiModel: 'gemini-4-neon', thinkingLevel: 'max' });
    assert.strictEqual(savedCfg.thinkingLevel, 'max');
    assert.strictEqual(savedCfg.modelThinkingPrefs['gemini-4-neon'], 'max', 'saveEngineConfig 修改默认思考深度应同步更新对应模型的 modelThinkingPrefs');
    assert.strictEqual(orch.createSession({ workspace: 'demo' }).thinkingLevel, 'max', '新建会话应立即拿到设置页更新后的默认思考深度');
    orch.saveEngineConfig({ thinkingLevel: 'medium' });
    assert.strictEqual(orch.getEngineConfig().modelThinkingPrefs['gemini-4-neon'], 'medium');
    assert.strictEqual(orch.createSession({ workspace: 'demo' }).thinkingLevel, 'medium');
    orch.saveEngineConfig({ defaultApiModel: 'gemini-4-neon', thinkingLevel: 'max' });
    const switchG3 = orch.saveEngineConfig({ defaultApiModel: 'gemini-3-flash-preview' });
    assert.strictEqual(switchG3.thinkingLevel, 'high', '从支持 max 的默认模型切到 Gemini 3 时 thinkingLevel 应回退为 high 而非残留 max');
    const switchDsCfg = orch.saveEngineConfig({ defaultApiModel: 'compat:mock:mock-coder' });
    assert.ok(['high', 'max', 'medium', 'low', 'off'].includes(switchDsCfg.thinkingLevel), '切到兼容默认模型应自动对齐有效记忆档位');
    orch.saveEngineConfig({ defaultApiModel: 'gemini-4-neon', thinkingLevel: 'medium' });

    const ultra5Cfg = orch.saveEngineConfig({ apiBudgetPreset: 'ultra5' });
    assert.strictEqual(ultra5Cfg.apiMonthBudgetUsd, 40, 'ultra5 预设上限应为 $40');
    assert.strictEqual(ultra5Cfg.apiWarnUsd, 32, 'ultra5 预设提醒阈值应为 $32');
    const clampedBudgetCfg = orch.saveEngineConfig({ apiMonthBudgetUsd: 30, apiWarnUsd: 50 });
    assert.strictEqual(clampedBudgetCfg.apiWarnUsd, 30, 'saveEngineConfig 应夹紧提醒阈值使之不超过月上限');
    const badCalib = orch.calibrateApiMonthUsd(-5);
    assert.strictEqual(badCalib.ok, false, '负数校准应被拒绝');
    const okCalib = orch.calibrateApiMonthUsd(15.5);
    assert.strictEqual(okCalib.ok, true);
    assert.strictEqual(okCalib.quota.apiMonthUsd, 15.5, '校准本月已用金额应立即反映到 quota 摘要');
    assert.ok(Boolean(okCalib.quota.apiCalibratedAt), '校准应写入 apiCalibratedAt 时间戳');
    orch.calibrateApiMonthUsd(11);

    // /compact 原地压缩、带摘要新开与 ↑ 导出交接单全由兼容通道 AI 提纯
    const expRes = await orch.exportSessionToHandoff(sess.id);
    assert.strictEqual(expRes.ok, true);
    assert.strictEqual(expRes.distilled, true);
    const hfText = fs.readFileSync(expRes.filePath, 'utf8');
    assert.ok(hfText.includes('跨 Agent 任务交接单'));
    assert.ok(!hfText.includes('sk-mock-compat-key'), '交接单绝不可写入明文密钥');

    const cmpRes = await orch.compactSessionInPlace(sess.id);
    assert.strictEqual(cmpRes.ok, true);
    assert.strictEqual(cmpRes.distilled, true);

    const contRes = await orch.compressAndContinue(sess.id);
    assert.strictEqual(contRes.ok, true);
    assert.strictEqual(contRes.distilled, true);
    assert.strictEqual(contRes.session.engine, 'openai-compat');

    // 删除渠道后默认模型安全回退 gemini-4-neon 且清掉密钥
    orch.saveEngineConfig({ defaultApiModel: 'compat:mock:mock-coder' });
    assert.strictEqual(orch.getEngineConfig().defaultApiModel, 'compat:mock:mock-coder');
    orch.deleteCompatProvider('mock');
    assert.strictEqual(orch.getEngineConfig().defaultApiModel, 'gemini-4-neon');
    assert.strictEqual(store.getCompatApiKeyInternal('mock'), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function run() {
  testPresetsAndValidators();
  testSecretStoreCompatKeys();
  const mock = await startMockOpenAiServer();
  try {
    await testEngineDirect(mock);
    await testOrchestratorIntegration(mock);
  } finally {
    await mock.close();
  }
  console.log('[5/5] verify:compat 全部兼容协议与双引擎隔离断言通过！');
}

run().catch((err) => {
  console.error('verify:compat FAILED:', err);
  process.exit(1);
});
