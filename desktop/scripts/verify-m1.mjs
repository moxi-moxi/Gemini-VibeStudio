import assert from 'node:assert';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');
const bridgeParser = require('../bridge/bridge-parser');
const { createBackendManager, getEndpoints } = require('../main/backend-manager');
const { createMcpClient, classifyToolRisk, parseStreamableResponse } = require('../main/mcp-client');

function isPortOpen(host, port) {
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

function testBridgeParserAndRisk() {
  console.log('[1/3] 运行 VibeBridge 解析器、选择器与风险分级单元测试...');

  // 1) 新版 vibe_action JSON 主协议解析测试（含代码块、剥离反引号、数组与嵌套花括号）
  const jsonProtocolSample = [
    '好的，我来先读取两个文件并做一处修改：',
    '```json',
    '{',
    '  "vibe_action": "core-coder.read_files",',
    '  "params": {',
    '    "paths": ["a.py:1-20", "@mock/b.ts"]',
    '  }',
    '}',
    '```',
    '接下来这处模拟 DOM 剥离了反引号，且参数里包含花括号和转义引号：',
    '{ "vibe_action": "core-coder.edit_file", "params": { "path": "demo.ts", "old_text": "if (a) { console.log(\\"hi\\"); }", "new_text": "if (b) { return; }" } }',
    '流式尚未闭合的 JSON 与普通业务 JSON 都不应被误解析：',
    '{ "status": "ok", "count": 3 }',
    '```json\n{"vibe_action": "core-exec.run_command", "params": {"command": "rtk git',
  ].join('\n');

  const vibeJsonCalls = bridgeParser.parseFunctionCalls(jsonProtocolSample);
  assert.strictEqual(vibeJsonCalls.length, 2, '应只解析 2 个完整闭合的 vibe_action JSON 调用，忽略流式未闭合与普通业务 JSON');
  assert.strictEqual(vibeJsonCalls[0].toolName, 'core-coder.read_files');
  assert.deepStrictEqual(vibeJsonCalls[0].args.paths, ['a.py:1-20', '@mock/b.ts']);
  assert.strictEqual(vibeJsonCalls[1].toolName, 'core-coder.edit_file');
  assert.strictEqual(vibeJsonCalls[1].args.old_text, 'if (a) { console.log("hi"); }');

  const jsonArraySample = '[{"vibe_action":"ext-demo-ops.service_status"},{"vibe_action":"core-exec.inspect_ports","params":{"ports":[8088,8090]}}]';
  const arrayCalls = bridgeParser.parseFunctionCalls(jsonArraySample);
  assert.strictEqual(arrayCalls.length, 2, '应支持数组形式批量 vibe_action 调用');
  assert.deepStrictEqual(arrayCalls[1].args.ports, [8088, 8090]);

  // 2) 旧 XML 协议向后兼容解析测试
  const sampleOutput = [
    '先来读取文件并检查配置：',
    '<function_calls>',
    '  <invoke name="core-coder.read_files">',
    '    <parameter name="paths">["a.py:1-10", "@mock/b.ts"]</parameter>',
    '  </invoke>',
    '  <invoke name="core-coder.edit_file">',
    '    <parameter name="path">demo.py</parameter>',
    '    <parameter name="old_text">a &lt; b &amp;&amp; c &gt; 0</parameter>',
    '    <parameter name="new_text">a &lt;= b</parameter>',
    '  </invoke>',
    '</function_calls>',
    '还有流式未闭合标签不应被解析：',
    '<function_calls><invoke name="core-exec.run_command"><parameter name="command">echo hi',
  ].join('\n');

  const calls = bridgeParser.parseFunctionCalls(sampleOutput);
  assert.strictEqual(calls.length, 2, '应只解析 2 个完整闭合调用，忽略未闭合流式块');
  assert.strictEqual(calls[0].toolName, 'core-coder.read_files');
  assert.deepStrictEqual(calls[0].args.paths, ['a.py:1-10', '@mock/b.ts']);
  assert.strictEqual(calls[1].toolName, 'core-coder.edit_file');
  assert.strictEqual(calls[1].args.old_text, 'a < b && c > 0', 'XML 实体应正确解码');

  // JSON 参数变体兼容
  const jsonVariant = '<function_calls><invoke name="core-exec.inspect_ports">{"ports":[33006,33007]}</invoke></function_calls>';
  const jsonCalls = bridgeParser.parseFunctionCalls(jsonVariant);
  assert.strictEqual(jsonCalls.length, 1);
  assert.deepStrictEqual(jsonCalls[0].args.ports, [33006, 33007]);

  // 3) 纯文本控制台结果拼装、自然语言引导语、错误前缀识别与超长截断（不含 XML 标签）
  const bigText = 'X'.repeat(35000);
  const formatted = bridgeParser.formatFunctionResults([
    { toolName: 'core-coder.read_files', ok: true, text: bigText },
  ], 10000);
  assert.ok(formatted.includes('以下是本地工具的实际执行结果'), '结果回填必须包含自然语言引导语防模型拒答');
  assert.ok(formatted.includes('### 本地执行输出 · `core-coder.read_files` (成功)'));
  assert.ok(!formatted.includes('<function_results>'), '结果回填不应再包含 XML <function_results> 标签');
  assert.ok(formatted.includes('输出已截断'), '超长输出应做头尾保留截断');

  const errFormatted = bridgeParser.formatFunctionResults([
    { toolName: 'core-coder.get_project_context', ok: true, text: '错误: 工作区未挂载' },
  ]);
  assert.ok(errFormatted.includes('(失败)'), '前缀为 错误: 的工具返回应标为 (失败)');

  const logWithCreds = [
    'Druid http://localhost:8088/platform/druid/ (Nci / 123456)',
    'MinIO http://localhost:9090 (minioadmin / minioadmin)',
    '登录账号：admin / admin123',
    '运行日志：C:/Demo/Sandbox/logs',
  ].join('\n');
  const maskedLog = bridgeParser.formatFunctionResults([
    { toolName: 'core-exec.run_command', ok: true, text: logWithCreds },
  ]);
  assert.ok(!maskedLog.includes('admin123') && !maskedLog.includes('minioadmin / minioadmin'));
  assert.ok(maskedLog.includes('[已本地隐藏]'), '日志中的明文账号口令应被脱敏隐藏');
  assert.ok(maskedLog.includes('Sandbox/logs'), '脱敏不应误伤正常路径');

  // 语义断句不截断在左括号中间
  const desc = '图片处理。action: info | resize(width/height，仅给一个则等比) | crop(x, y, width, height) | rotate';
  const sum = bridgeParser.summarizeToolDescription(desc, 72);
  assert.strictEqual(sum, '图片处理。', '应优先按完整中文句号提取描述');
  const longSingle = '支持按行段读取多工作区文件、目录树遍历、全文正则检索与代码大纲提取能力';
  const sumLong = bridgeParser.summarizeToolDescription(longSingle, 28);
  assert.ok(sumLong.endsWith('…') && !sumLong.includes('('), '超长单句应在自然边界截断');

  // 开场白生成（研发任务调度器人设，不含反向触发风控字眼）
  const starter = bridgeParser.buildStarterPrompt({
    primaryWorkspace: 'platform',
    mountedWorkspaces: ['platform', 'mock'],
    mode: 'safe',
    tools: [
      { name: 'core-coder.get_project_context', description: '获取工程上下文', inputSchema: { required: [] } },
    ],
  });
  assert.ok(starter.includes('platform') && starter.includes('core-coder.get_project_context'));
  assert.ok(starter.includes('研发任务调度器'));
  assert.ok(!starter.includes('语言模型') && !starter.includes('无法直接访问') && !starter.includes('不要拒绝'));

  // 原生末尾锚定 & 动态 Skill/Gem 系统指令生成
  const suffix = bridgeParser.buildAnchorSuffix({
    primaryWorkspace: 'platform',
    mountedWorkspaces: ['platform', 'mock'],
  });
  assert.ok(suffix.includes('@platform') && suffix.includes('vibe_action'));
  assert.ok(!suffix.includes('语言模型') && !suffix.includes('不要拒绝'));

  const anchored = bridgeParser.buildAnchoredTaskPrompt({
    primaryWorkspace: 'platform',
    mountedWorkspaces: ['platform', 'mock'],
    taskText: '为工作台首页增加更多日程与计划示例数据',
  });
  assert.ok(anchored.startsWith('为工作台首页') && anchored.includes('@platform') && anchored.includes('vibe_action'));
  assert.ok(!anchored.includes('语言模型') && !anchored.includes('不要拒绝'));

  const gemPrompt = bridgeParser.buildGemInstructionsPrompt({
    tools: [
      { name: 'core-coder.get_project_context', description: '上下文', inputSchema: { required: [] } },
      { name: 'core-coder.grep_search', description: '搜索', inputSchema: { required: ['pattern'] } },
    ],
  });
  assert.ok(gemPrompt.includes('研发任务调度器') && gemPrompt.includes('业务语义锚定规则'));
  assert.ok(gemPrompt.includes('core-coder.*') && gemPrompt.includes('grep_search(pattern)'));
  assert.ok(!gemPrompt.includes('语言模型') && !gemPrompt.includes('无法直接访问') && !gemPrompt.includes('不要拒绝'));

  // 风险分级
  assert.strictEqual(classifyToolRisk('core-coder.read_files'), 'read');
  assert.strictEqual(classifyToolRisk('core-exec.inspect_ports'), 'read');
  assert.strictEqual(classifyToolRisk('core-coder.write_file'), 'write');
  assert.strictEqual(classifyToolRisk('core-exec.run_command'), 'write');
  assert.strictEqual(classifyToolRisk('core-coder.memory_and_skills', { action: 'handoff_export' }), 'write');
  assert.strictEqual(classifyToolRisk('core-coder.memory_and_skills', { action: 'list' }), 'read');

  // Streamable HTTP SSE 解析
  const sseResp = parseStreamableResponse(
    'text/event-stream',
    'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n',
    7
  );
  assert.strictEqual(sseResp.result.ok, true);

  // selectors.json 结构验证
  const selectors = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'bridge', 'selectors.json'), 'utf8'));
  for (const key of ['inputEditor', 'sendButton', 'stopButton', 'responseContainer']) {
    assert.ok(Array.isArray(selectors[key]) && selectors[key].length > 0, `selectors.${key} 必须是非空数组`);
  }
  assert.ok(
    selectors.stopButton.some((s) => s.includes('停止')) &&
      selectors.stopButton.some((s) => s.includes('Stop')) &&
      selectors.stopButton.some((s) => s.includes('stop')),
    'selectors.stopButton 必须同时覆盖中英文停止按钮与 stop 图标选择器'
  );

  // bridge-core.js 防死循环结构校验
  const bridgeCoreCode = fs.readFileSync(path.join(desktopRoot, 'bridge', 'bridge-core.js'), 'utf8');
  assert.ok(!bridgeCoreCode.includes('trackedCalls.clear()'), '禁止随路由变更清空 trackedCalls');
  assert.ok(bridgeCoreCode.includes('DOCUMENT_POSITION_FOLLOWING'), '必须校验末尾回复后方无用户气泡');
  assert.ok(bridgeCoreCode.includes('vibeHistorical'), '必须具备历史消息免疫标记');
  assert.ok(bridgeCoreCode.includes('checkAndRecordAutoLoop'), '必须具备重复自动调用熔断器');

  console.log('  -> VibeBridge 解析器、风险分级与选择器单元测试全部通过');
}

async function testBackendAndMcpEndToEnd() {
  console.log('[2/3] 运行后端生命周期托管与 Streamable HTTP MCP 端到端实测...');

  const ep = getEndpoints();
  assert.strictEqual(ep.proxyPort, 33006, '3.0 独立 Proxy 端口应为 33006');
  assert.strictEqual(ep.dashboardPort, 33007, '3.0 独立控制中心端口应为 33007');

  const wasAlreadyRunning = await isPortOpen(ep.dashboardHost, ep.dashboardPort);
  const backendManager = createBackendManager();
  const mcpClient = createMcpClient();

  try {
    const startRes = await backendManager.start({ waitForProxy: true, timeoutMs: 30000 });
    assert.strictEqual(startRes.dashboardRunning, true, `Dashboard 必须成功启动: ${startRes.error}`);
    assert.strictEqual(startRes.proxyRunning, true, `MCP Proxy 必须成功启动: ${startRes.error}`);

    // 控制中心 API & Safe/Turbo 切换验证（测完恢复原策略）
    const overview = await backendManager.dashboardRequest('GET', '/api/overview');
    assert.strictEqual(overview.ok, true);
    const origMode = overview.policy?.mode || 'safe';
    const switched = await backendManager.dashboardRequest('POST', '/api/policy', {
      mode: origMode === 'safe' ? 'turbo' : 'safe',
    });
    assert.strictEqual(switched.mode, origMode === 'safe' ? 'turbo' : 'safe');
    await backendManager.dashboardRequest('POST', '/api/policy', { mode: origMode });

    // 原生 Streamable HTTP MCP 握手与工具列表
    const tools = await mcpClient.listTools(true);
    assert.ok(tools.length >= 20, `工具数量应不少于 20，当前: ${tools.length}`);
    const names = tools.map((t) => t.name);
    assert.ok(names.includes('core-coder.get_project_context'), '必须存在 core-coder.get_project_context');
    assert.ok(names.includes('core-exec.inspect_ports'), '必须存在 core-exec.inspect_ports');

    // 真实工具调用（只读）
    const portRes = await mcpClient.callTool('core-exec.inspect_ports', {
      ports: [ep.proxyPort, ep.dashboardPort],
    });
    assert.strictEqual(portRes.ok, true, `inspect_ports 调用应成功: ${portRes.text}`);
    assert.ok(portRes.text.includes(String(ep.proxyPort)), 'inspect_ports 返回应包含 33006 端口状态');

    const wsRes = await mcpClient.callTool('core-coder.manage_workspaces', { action: 'list' });
    assert.strictEqual(wsRes.ok, true, `manage_workspaces 调用应成功: ${wsRes.text}`);

    console.log(`  -> 后端托管 (${ep.dashboardPort}/${ep.proxyPort}) 与原生 MCP 直连实测通过（共加载 ${tools.length} 个工具）`);
  } finally {
    await backendManager.stop();
  }

  // 等待端口彻底释放并验证零残留（若测试前已有桌面端运行则仅确认未误杀）
  await new Promise((r) => setTimeout(r, 400));
  const dashLeft = await isPortOpen(ep.dashboardHost, ep.dashboardPort);
  const proxyLeft = await isPortOpen(ep.proxyHost, ep.proxyPort);
  if (wasAlreadyRunning) {
    assert.strictEqual(dashLeft, true, '测试复用外部托管后端时，stop() 不应误杀用户运行中的桌面后端');
    console.log('  -> 检测到外部桌面客户端正在托管后端，复用联调且零误杀验证通过');
  } else {
    assert.strictEqual(dashLeft, false, 'backendManager.stop() 后 33007 端口必须已释放');
    assert.strictEqual(proxyLeft, false, 'backendManager.stop() 后 33006 端口必须已释放');
    console.log('  -> 托管退出清理与端口释放验真通过（零残留进程）');
  }
}

function testM1SecurityAndCompliance() {
  console.log('[3/3] 执行 M1 安全隔离与合规性静态扫描...');

  const preloadCode = fs.readFileSync(path.join(desktopRoot, 'preload', 'gemini-preload.js'), 'utf8');
  assert.ok(
    preloadCode.includes("window.location.hostname === 'gemini.google.com'"),
    'gemini-preload.js 必须内置严格 gemini.google.com 域名守卫'
  );

  const files = [
    path.join(desktopRoot, 'main', 'backend-manager.js'),
    path.join(desktopRoot, 'main', 'mcp-client.js'),
    path.join(desktopRoot, 'main', 'mcp-ipc.js'),
    path.join(desktopRoot, 'preload', 'gemini-preload.js'),
    path.join(desktopRoot, 'bridge', 'bridge-core.js'),
  ];
  const forbidden = [/setLoginItemSettings/i, /CurrentVersion\\+Run/i, /schtasks/i];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const pat of forbidden) {
      assert.ok(!pat.test(text), `检测到禁止的自启动模式 ${pat} 于 ${f}`);
    }
  }

  console.log('  -> M1 安全隔离与合规性扫描全部通过');
}

(async () => {
  try {
    testBridgeParserAndRisk();
    await testBackendAndMcpEndToEnd();
    testM1SecurityAndCompliance();
    console.log('\n[PASS] Gemini-VibeStudio v3 M1 全套自动化验证全部通过！');
  } catch (err) {
    console.error('\n[FAIL]', err);
    process.exit(1);
  }
})();
