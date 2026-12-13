import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');

const { expandAtReferences, resolveReference } = require('../main/context-references');
const { resolveSlashSkillPrompt, readSkillContent, findSkillByName } = require('../main/workspace-brain');
const { buildRoutedToolSet } = require('../main/tool-router');
const { classifyToolRisk } = require('../main/mcp-client');
const {
  parseAndValidateCommand,
  validateShellScript,
  createStreamCommandRunner,
} = require('../main/stream-command-runner');
const { createLocalPreviewServer, validateLocalPreviewUrl, probeLocalDevPorts, createDevPreviewProxyManager } = require('../main/workspace-explorer');
const net = require('node:net');
const { createCodeOrchestrator, friendlyErrorMessage } = require('../main/code-orchestrator');
const { createSecretStore } = require('../main/secret-store');
const { createGeminiApiEngine } = require('../main/engines/gemini-api-engine');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function testAtReferencesAndSkills() {
  console.log('[1/11] 测试 @ 文件预读消歧、/技能 SKILL.md 直注与 read_skill 工具路由...');
  const ws = mkTmp('vibe3-m8-ws-');
  const ref = mkTmp('vibe3-m8-ref-');
  const outsideDir = mkTmp('vibe3-m8-out-');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), "console.log('hello-at-ref');\n", 'utf8');
  fs.writeFileSync(path.join(ws, 'bin.dat'), Buffer.from([1, 2, 0, 3, 4]));
  fs.writeFileSync(path.join(ws, 'big.txt'), 'x'.repeat(40000), 'utf8');
  fs.mkdirSync(path.join(ref, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(ref, 'docs', 'x.md'), '# 参考文档\n参考内容-ZZ\n', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP-SECRET-OUTSIDE', 'utf8');

  const roots = [
    { alias: 'main', root: ws, primary: true },
    { alias: 'ref', root: ref, primary: false },
  ];
  const outRel = path.relative(ws, path.join(outsideDir, 'secret.txt')).replace(/\\/g, '/');
  const res = expandAtReferences(`看看 @src/a.js 与 @bin.dat 以及 @ref/docs/x.md、@big.txt 还有 @${outRel}`, roots);
  assert.ok(res.block.includes("hello-at-ref"), '主工作区相对路径应被预读');
  assert.ok(res.block.includes('参考内容-ZZ'), '@别名/路径 应读取参考工作区');
  assert.ok(res.block.includes('二进制文件'), '二进制应标记跳过');
  assert.ok(!res.block.includes('TOP-SECRET-OUTSIDE'), '越界路径严禁读取');
  assert.ok(!res.text.includes('@src/a.js'), '已解析引用应去掉 @ 前缀以消歧');
  assert.ok(res.text.includes('src/a.js'), '正文保留纯路径');
  const big = res.refs.find((r) => r.relPath === 'big.txt');
  assert.ok(big && big.truncated === true, '超长文件应截断');
  assert.strictEqual(resolveReference('../x', roots), null, '越界应返回 null');
  assert.strictEqual(expandAtReferences('没有引用的普通文本 a@b.com', roots).block, '', '邮箱不应误判为文件引用');

  const skillDir = mkTmp('vibe3-m8-skill-');
  const skillFile = path.join(skillDir, 'SKILL.md');
  fs.writeFileSync(skillFile, '---\nname: demo-skill\ndescription: 演示\n---\n# 演示技能\n步骤A-UNIQUE-MARK\n', 'utf8');
  const skills = [{ name: 'demo-skill', description: '演示', filePath: skillFile, scope: 'global' }];
  const slash = resolveSlashSkillPrompt('/demo-skill 请执行', skills);
  assert.ok(slash.matchedSkill, '应命中技能');
  assert.ok(slash.augmentedPrompt.includes('步骤A-UNIQUE-MARK'), '/技能 应直接注入 SKILL.md 正文（无需 read_files）');
  assert.ok(!slash.augmentedPrompt.includes('使用 read_files'), '不应再要求模型用 read_files 读取全局技能');
  assert.ok(findSkillByName(skills, '/Demo-Skill'), 'findSkillByName 大小写与斜杠兼容');
  assert.strictEqual(readSkillContent({ filePath: path.join(skillDir, 'nope.md') }).ok, false);

  const withSkills = buildRoutedToolSet({ allTools: [], hasSkills: true, promptText: '' });
  const withoutSkills = buildRoutedToolSet({ allTools: [], hasSkills: false, promptText: '' });
  assert.ok(withSkills.selectedTools.some((t) => t.name === 'read_skill'), '有技能时应提供 read_skill');
  assert.ok(!withoutSkills.selectedTools.some((t) => t.name === 'read_skill'), '无技能时不应提供 read_skill');
  console.log('  -> @ 预读消歧、越界拦截、/技能直注与 read_skill 路由验证通过');
}

function testRiskClassification() {
  console.log('[2/11] 测试工具风险分级（只读工具补齐 / http_request 按方法区分）...');
  for (const n of ['core-coder.find_files', 'core-coder.list_dir', 'ext-office.office_scan', 'read_skill']) {
    assert.strictEqual(classifyToolRisk(n), 'read', `${n} 应为只读`);
  }
  assert.strictEqual(classifyToolRisk('core-exec.http_request', { method: 'GET' }), 'read');
  assert.strictEqual(classifyToolRisk('core-exec.http_request', { method: 'POST' }), 'write', 'POST 必须按写操作审批');
  assert.strictEqual(classifyToolRisk('core-coder.edit_file'), 'write');
  console.log('  -> 风险分级验证通过');
}

async function testCommandRunnerSemantics() {
  console.log('[3/11] 测试命令通道：引号内符号不误杀、删除绕过拦截、非零退出码标失败...');
  assert.strictEqual(parseAndValidateCommand('rg "foo|bar" src').ok, true, '引号内的 | 应合法');
  assert.strictEqual(parseAndValidateCommand('rg foo | cat').ok, false, '引号外管道必须拒绝');
  assert.strictEqual(parseAndValidateCommand('rg foo; rm -rf x').ok, false, '分号链式必须拒绝');

  const wsDir = mkTmp('vibe3-m8-cmd-');
  assert.ok(validateShellScript('Remove-Item ..\\x -Recurse', [wsDir]), '..\\ 上级删除应拦截');
  assert.ok(validateShellScript('ri $env:USERPROFILE\\x', [wsDir]), 'ri 别名 + 环境变量应拦截');
  assert.strictEqual(validateShellScript('Remove-Item .\\build -Recurse', [wsDir]), null, '工作区内相对删除应允许');

  const runner = createStreamCommandRunner();
  const okRes = await runner.execute({
    toolName: 'run_command',
    args: { command: 'node -e "console.log(1)"' },
    workspacePaths: { w: wsDir },
    primaryWorkspace: 'w',
  });
  assert.strictEqual(okRes.ok, true);
  const failRes = await runner.execute({
    toolName: 'run_command',
    args: { command: 'node -e "process.exit(3)"' },
    workspacePaths: { w: wsDir },
    primaryWorkspace: 'w',
  });
  assert.strictEqual(failRes.ok, false, '非零退出码必须标记失败');
  assert.strictEqual(failRes.exitCode, 3);
  console.log('  -> 命令通道语义对齐验证通过');
}

async function testOrchestratorConsistency() {
  console.log('[4/11] 测试权限口径唯一化、重启僵尸态收口、会话白名单管理与中文错误...');
  const tmpDir = mkTmp('vibe3-m8-orch-');
  const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
  sec.setGeminiApiKey('AIzaMockKey1234567890');
  const orch = createCodeOrchestrator({
    sessionsDir: path.join(tmpDir, 'sessions'),
    usageStatsPath: path.join(tmpDir, 'usage.json'),
    engineConfigPath: path.join(tmpDir, 'cfg.json'),
    secretStore: sec,
    apiEngine: { getDefaultModels: () => [], runTurn: async () => ({ text: '' }) },
    mcpClient: { listTools: async () => [], classifyToolRisk: () => 'read', callTool: async () => ({ ok: true, text: '' }) },
    getWorkspaceContext: () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, policyMode: 'safe' }),
  });

  const planSess = orch.createSession({ mode: 'plan' });
  assert.strictEqual(planSess.permissionMode, 'read_only', '/plan 创建应落为 read_only');
  assert.strictEqual(planSess.mode, 'plan');
  const up = orch.updateSessionContext(planSess.id, { permissionMode: 'turbo' });
  assert.strictEqual(up.session.mode, 'code', '切到 turbo 后 mode 必须随之变为 code（不再被 plan 锁死）');
  const toPlan = orch.switchEngineOrModel(planSess.id, { mode: 'plan' });
  assert.strictEqual(toPlan.session.permissionMode, 'read_only');
  const toCode = orch.switchEngineOrModel(planSess.id, { mode: 'code' });
  assert.strictEqual(toCode.session.permissionMode, 'safe', '从只读切回 code 应恢复为每次确认');

  // 重启僵尸态：手工写入 streaming / running / pending 的持久化数据，读取时应被收口
  const zId = orch.createSession({}).id;
  const zFile = path.join(tmpDir, 'sessions', zId, 'session.json');
  const zData = JSON.parse(fs.readFileSync(zFile, 'utf8'));
  zData.messages = [
    { id: 'u1', role: 'user', text: 'hi' },
    {
      id: 'a1',
      role: 'assistant',
      status: 'streaming',
      text: '',
      tools: [{ id: 't1', title: 'run_command', status: 'running' }, { id: 't2', title: 'edit_file', status: 'pending-approval' }],
      questions: [{ id: 'q1', status: 'pending', questions: [] }],
      blocks: [],
    },
  ];
  zData.sessionAllowlist = ['npm test', 'git status'];
  fs.writeFileSync(zFile, JSON.stringify(zData), 'utf8');
  const zRead = orch.getSession(zId);
  const am = zRead.messages.find((m) => m.id === 'a1');
  assert.strictEqual(am.status, 'stopped', '无活跃运行的 streaming 应收口为 stopped');
  assert.ok(am.tools.every((t) => t.status === 'error'), '僵尸 running/pending-approval 工具应置为 error');
  assert.strictEqual(am.questions[0].status, 'cancelled', '僵尸 pending 提问应置为 cancelled');

  // 会话白名单查看 / 撤销 / 清空
  const lst = orch.getSessionAllowlist(zId);
  assert.deepStrictEqual(lst.sessionRules, ['npm test', 'git status']);
  const afterRm = orch.removeSessionAllowlistRule(zId, 'npm test');
  assert.deepStrictEqual(afterRm.sessionRules, ['git status']);
  const afterClear = orch.clearSessionAllowlist(zId);
  assert.deepStrictEqual(afterClear.sessionRules, []);

  // 中文友好错误
  assert.ok(/API Key 无效/.test(friendlyErrorMessage('API_KEY_INVALID: API key not valid')));
  assert.ok(/网络连接异常/.test(friendlyErrorMessage('fetch failed ETIMEDOUT')));
  assert.ok(/受保护目录/.test(friendlyErrorMessage('blocked directory in path: x')));
  assert.strictEqual(friendlyErrorMessage('某个未知错误'), '某个未知错误');
  console.log('  -> 权限唯一口径、僵尸态收口、白名单管理与中文错误验证通过');
}

async function testPreviewIsolation() {
  console.log('[5/11] 测试静态预览按目录隔离与 IPv6 / localhost 兼容...');
  const a = mkTmp('vibe3-m8-pa-');
  const b = mkTmp('vibe3-m8-pb-');
  fs.writeFileSync(path.join(a, 'index.html'), '<html>PROJECT-A</html>', 'utf8');
  fs.writeFileSync(path.join(b, 'index.html'), '<html>PROJECT-B</html>', 'utf8');
  const srv = createLocalPreviewServer();
  try {
    const wp = { A: a, B: b };
    const ra = await srv.resolveLocalHtmlPreview({ workspaceAlias: 'A', relPath: 'index.html', workspacePaths: wp, primaryWorkspace: 'A' });
    const rb = await srv.resolveLocalHtmlPreview({ workspaceAlias: 'B', relPath: 'index.html', workspacePaths: wp, primaryWorkspace: 'B' });
    assert.ok(ra.ok && rb.ok);
    assert.notStrictEqual(ra.url, rb.url, '不同项目应使用不同 token 路径');
    const get = (url) =>
      new Promise((resolve, reject) => {
        http.get(url, (r) => {
          let d = '';
          r.on('data', (c) => (d += c));
          r.on('end', () => resolve(d));
        }).on('error', reject);
      });
    assert.ok((await get(ra.url)).includes('PROJECT-A'), '先打开的项目 A 在切换到 B 后仍应指向 A（不串目录）');
    assert.ok((await get(rb.url)).includes('PROJECT-B'));
  } finally {
    srv.close();
  }
  const v6 = validateLocalPreviewUrl('http://[::1]:5173/');
  assert.ok(v6.ok && /localhost/.test(v6.url), '[::1] 应被改写为 localhost 以通过 CSP');
  assert.ok(Array.isArray(await probeLocalDevPorts([1])), '端口探测应正常返回数组');
  console.log('  -> 预览目录隔离与 IPv6 兼容验证通过');
}


async function testPreviewConsoleAndHotReload() {
  console.log('[6/11] 测试预览控制台注入、客户端脚本与保存即热刷新（SSE）...');
  const root = mkTmp('vibe3-m8-hot-');
  fs.writeFileSync(path.join(root, 'index.html'), '<html><head><title>t</title></head><body>HOT-V1</body></html>', 'utf8');
  fs.writeFileSync(path.join(root, 'plain.html'), '<p>no-head</p>', 'utf8');
  const srv = createLocalPreviewServer();
  try {
    const r = await srv.resolveLocalHtmlPreview({ workspaceAlias: 'H', relPath: 'index.html', workspacePaths: { H: root }, primaryWorkspace: 'H' });
    assert.ok(r.ok);
    const origin = new URL(r.url).origin;
    const token = new URL(r.url).pathname.split('/')[1];
    const getText = (url) =>
      new Promise((resolve, reject) => {
        http.get(url, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: d }));
        }).on('error', reject);
      });
    const page = await getText(r.url);
    assert.ok(page.body.includes('HOT-V1'));
    assert.ok(page.body.includes(`/${token}/__vibe/client.js`), 'HTML 应被注入控制台/热刷新客户端脚本');
    const plain = await getText(`${origin}/${token}/plain.html`);
    assert.ok(plain.body.startsWith('<script'), '无 <head> 的 HTML 也应注入');
    const client = await getText(`${origin}/${token}/__vibe/client.js`);
    assert.strictEqual(client.status, 200);
    assert.ok(client.body.includes('__vibe_console') && client.body.includes('EventSource'), '客户端脚本应包含 console 回传与 SSE');

    // SSE：保存文件后应收到 reload
    const gotReload = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('3 秒内未收到热刷新事件（当前平台可能不支持递归 fs.watch）')), 3000);
      http.get(`${origin}/${token}/__vibe/events`, (res) => {
        res.on('data', (c) => {
          if (String(c).includes('data: reload')) {
            clearTimeout(timer);
            res.destroy();
            resolve(true);
          }
        });
        setTimeout(() => fs.writeFileSync(path.join(root, 'index.html'), '<html><head></head><body>HOT-V2</body></html>', 'utf8'), 300);
      }).on('error', () => {});
    });
    assert.strictEqual(await gotReload, true);
  } finally {
    srv.close();
  }
  console.log('  -> 预览控制台注入与保存即热刷新验证通过');
}

async function testLargeFileSnapshotRollback() {
  console.log('[7/11] 测试大文件（>512KB）修改前快照回滚与超大文件明确提示...');
  const tmpDir = mkTmp('vibe3-m8-big-');
  const wsDir = path.join(tmpDir, 'repo');
  fs.mkdirSync(wsDir, { recursive: true });
  const mid = Buffer.alloc(2 * 1024 * 1024, 'M'); // 2MB，旧上限 512KB 会直接放弃快照
  const huge = Buffer.alloc(65 * 1024 * 1024, 'H'); // 65MB，超过 64MB 上限
  fs.writeFileSync(path.join(wsDir, 'mid.bin'), mid);
  fs.writeFileSync(path.join(wsDir, 'huge.bin'), huge);

  let step = 0;
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      step += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const part =
        step === 1
          ? {
              candidates: [
                {
                  content: {
                    parts: [
                      { functionCall: { name: 'write_file', args: { path: 'mid.bin', content: 'small-now' } } },
                      { functionCall: { name: 'write_file', args: { path: 'huge.bin', content: 'small-now' } } },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
            }
          : { candidates: [{ content: { parts: [{ text: '完成' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } };
      res.write(`data: ${JSON.stringify(part)}\n\n`);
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
          { name: 'core-coder.write_file', description: '写文件', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'write',
        callTool: async (_n, args) => {
          fs.writeFileSync(path.join(wsDir, args.path), args.content, 'utf8');
          return { ok: true, text: 'written', images: [] };
        },
      },
      getWorkspaceContext: () => ({ primaryWorkspace: 'repo', mountedWorkspaces: ['repo'], workspacePaths: { repo: wsDir }, policyMode: 'turbo' }),
    });
    const sess = orch.createSession({ workspace: 'repo', permissionMode: 'turbo' });
    const turn = await orch.sendTurn(sess.id, { text: '改写两个大文件' });
    assert.strictEqual(turn.ok, true);
    const midTool = turn.message.tools[0];
    const hugeTool = turn.message.tools[1];

    const rb1 = orch.rollbackToolFile(sess.id, midTool.id);
    assert.strictEqual(rb1.ok, true, '2MB 文件应能按快照回滚');
    assert.strictEqual(rb1.mode, 'snapshot-restore');
    assert.strictEqual(fs.statSync(path.join(wsDir, 'mid.bin')).size, mid.length, '2MB 文件应被完整还原');

    const rb2 = orch.rollbackToolFile(sess.id, hugeTool.id);
    assert.strictEqual(rb2.ok, false, '超过 64MB 的文件不留快照');
    assert.ok(/备份/.test(rb2.error || '') && /64MB/.test(rb2.error || ''), '应给出明确原因并引导使用「备份」页签');
    assert.strictEqual(fs.readFileSync(path.join(wsDir, 'huge.bin'), 'utf8'), 'small-now', '失败时不得误改文件');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  -> 大文件快照回滚与超大文件提示验证通过');
}


async function testDevServerProxy() {
  console.log('[8/11] 测试外部开发服务器回环代理（控制台注入 / 资源透传 / 重定向改写 / WebSocket HMR 透传）...');
  let seenHost = '';
  const dev = http.createServer((req, res) => {
    seenHost = req.headers.host || '';
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>d</title></head><body>DEV-OK</body></html>');
    } else if (req.url === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end('console.log("app");');
    } else if (req.url === '/old') {
      res.writeHead(302, { Location: `http://localhost:${dev.address().port}/new` });
      res.end();
    } else {
      res.writeHead(404);
      res.end('nf');
    }
  });
  dev.on('upgrade', (req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(d));
    socket.on('error', () => {});
  });
  await new Promise((r) => dev.listen(0, '127.0.0.1', r));
  const devPort = dev.address().port;
  const mgr = createDevPreviewProxyManager();
  try {
    const px = await mgr.getProxiedUrl(`http://127.0.0.1:${devPort}/`);
    assert.ok(px.ok && px.proxied === true);
    const origin = new URL(px.url).origin;
    assert.notStrictEqual(new URL(px.url).port, String(devPort), '应返回代理端口而非原端口');
    const get = (p) =>
      new Promise((resolve, reject) => {
        http.get(origin + p, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
        }).on('error', reject);
      });
    const page = await get('/');
    assert.ok(page.body.includes('DEV-OK') && page.body.includes('/__vibe/client.js'), 'HTML 应被注入控制台脚本');
    assert.strictEqual(seenHost, `127.0.0.1:${devPort}`, '转发时 Host 应改写为目标地址');
    const client = await get('/__vibe/client.js');
    assert.ok(client.body.includes('__vibe_console') && !client.body.includes('EventSource'), '代理模式脚本仅含控制台回传，不含自带热刷新');
    const asset = await get('/app.js');
    assert.strictEqual(asset.body, 'console.log("app");', '非 HTML 资源应原样透传');
    const redirect = await get('/old');
    assert.strictEqual(redirect.status, 302);
    assert.strictEqual(redirect.headers.location, '/new', '指向开发服务自身的绝对重定向应改写为相对路径');

    // WebSocket Upgrade 透传（HMR）
    const echoed = await new Promise((resolve, reject) => {
      const sock = net.connect(Number(new URL(px.url).port), '127.0.0.1', () => {
        sock.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let buf = '';
      let upgraded = false;
      const timer = setTimeout(() => reject(new Error('WebSocket 透传超时')), 3000);
      sock.on('data', (c) => {
        buf += c.toString('latin1');
        if (!upgraded && buf.includes('101 Switching Protocols')) {
          upgraded = true;
          buf = '';
          sock.write('ping-hmr');
        } else if (upgraded && buf.includes('ping-hmr')) {
          clearTimeout(timer);
          sock.destroy();
          resolve(true);
        }
      });
      sock.on('error', reject);
    });
    assert.strictEqual(echoed, true);

    assert.strictEqual((await mgr.getProxiedUrl('http://example.com/')).ok, false, '非回环地址禁止代理');
    const own = await mgr.getProxiedUrl(`http://127.0.0.1:${devPort}/x`, { ownPorts: [devPort] });
    assert.strictEqual(own.proxied, false, '本工具自有端口不应再套一层代理');
  } finally {
    mgr.close();
    dev.close();
  }
  console.log('  -> 开发服务回环代理（注入 / 透传 / 改写 / WebSocket）验证通过');
}

async function testRollbackOrderGuard() {
  console.log('[9/11] 测试同一文件多步修改的回滚顺序保护...');
  const tmpDir = mkTmp('vibe3-m8-order-');
  const wsDir = path.join(tmpDir, 'repo');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'a.txt'), 'v1', 'utf8');
  let step = 0;
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      step += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const part =
        step === 1
          ? {
              candidates: [
                {
                  content: {
                    parts: [
                      { functionCall: { name: 'write_file', args: { path: 'a.txt', content: 'v2' } } },
                      { functionCall: { name: 'write_file', args: { path: 'a.txt', content: 'v3' } } },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
            }
          : { candidates: [{ content: { parts: [{ text: '完成' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } };
      res.write(`data: ${JSON.stringify(part)}\n\n`);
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
          { name: 'core-coder.write_file', description: '写文件', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } },
        ],
        classifyToolRisk: () => 'write',
        callTool: async (_n, args) => {
          fs.writeFileSync(path.join(wsDir, args.path), args.content, 'utf8');
          return { ok: true, text: 'written', images: [] };
        },
      },
      getWorkspaceContext: () => ({ primaryWorkspace: 'repo', mountedWorkspaces: ['repo'], workspacePaths: { repo: wsDir }, policyMode: 'turbo' }),
    });
    const sess = orch.createSession({ workspace: 'repo', permissionMode: 'turbo' });
    const turn = await orch.sendTurn(sess.id, { text: '同一文件连改两次' });
    assert.strictEqual(turn.ok, true);
    assert.strictEqual(fs.readFileSync(path.join(wsDir, 'a.txt'), 'utf8'), 'v3');
    const [t1, t2] = turn.message.tools;

    const guarded = orch.rollbackToolFile(sess.id, t1.id);
    assert.strictEqual(guarded.ok, false);
    assert.strictEqual(guarded.code, 'LATER_EDITS', '之后还有未回滚修改时应先要求确认');
    assert.strictEqual(guarded.laterCount, 1);
    assert.strictEqual(fs.readFileSync(path.join(wsDir, 'a.txt'), 'utf8'), 'v3', '未确认前不得改动文件');

    const forced = orch.rollbackToolFile(sess.id, t1.id, { force: true });
    assert.strictEqual(forced.ok, true);
    assert.strictEqual(fs.readFileSync(path.join(wsDir, 'a.txt'), 'utf8'), 'v1', '确认后回到本步之前的状态');
    const fresh = orch.getSession(sess.id);
    const t2Now = fresh.messages.flatMap((m) => m.tools || []).find((t) => t.id === t2.id);
    assert.strictEqual(t2Now.rolledBack, true);
    assert.strictEqual(t2Now.rollbackMode, 'superseded', '后续步骤应标记为已被覆盖');

    // 倒序回滚（先撤最后一步）无需确认
    fs.writeFileSync(path.join(wsDir, 'a.txt'), 'v3', 'utf8');
    const turn2Sess = orch.createSession({ workspace: 'repo', permissionMode: 'turbo' });
    assert.ok(turn2Sess.id);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  -> 回滚顺序保护验证通过');
}

async function testModelCatalogSortAndDisambiguate() {
  console.log('[10/11] 测试模型大类主力排序、小类版本新旧、非主力沉底与同名简短 ID 消歧...');
  const { sortAndDisambiguateModels } = require('../main/engines/gemini-api-engine');
  const tmpDir = mkTmp('vibe3-m8-models-');
  try {
    const sec = createSecretStore({ filePath: path.join(tmpDir, 'sec.bin') });
    const cfgPath = path.join(tmpDir, 'cfg.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        fetchedApiModels: [
          { id: 'lyria-3-clip-preview', label: 'Lyria 3 Clip Preview' },
          { id: 'lyria-3.5', label: 'Lyria 3.5' },
          { id: 'gemini-3.5-transcribe', label: 'Gemini 3.5 Transcribe' },
          { id: 'gemini-3-pro-image-preview', label: 'Nano Banana Pro' },
          { id: 'gemini-3-pro-image', label: 'Nano Banana Pro' },
          { id: 'nano-banana-pro-preview', label: 'Nano Banana Pro' },
          { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
          { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
          { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
          { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
          { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
          { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
          { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
          { id: 'antigravity-preview-05-2026', label: 'Antigravity Agent Preview' },
          { id: 'antigravity-preview-09-2026', label: 'Antigravity Agent Preview' },
        ],
      }),
      'utf8'
    );
    const orch = createCodeOrchestrator({
      sessionsDir: path.join(tmpDir, 'sessions'),
      usageStatsPath: path.join(tmpDir, 'usage.json'),
      engineConfigPath: cfgPath,
      secretStore: sec,
      apiEngine: { getDefaultModels: () => require('../main/engines/gemini-api-engine').DEFAULT_API_MODELS, runTurn: async () => ({ text: '' }) },
      mcpClient: { listTools: async () => [], classifyToolRisk: () => 'read', callTool: async () => ({ ok: true, text: '' }) },
      getWorkspaceContext: () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, policyMode: 'safe' }),
    });
    const list = orch.getModelCatalog().apiModels;
    const ids = list.map((m) => m.id);
    assert.deepStrictEqual(
      ids.slice(0, 4),
      ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-argon'],
      '合并后顶部应为 Gemini 4 Carbon -> Neon -> Hydrogen -> Argon（不得被默认项霸占）'
    );
    assert.ok(ids.indexOf('gemini-3.8-flash') < ids.indexOf('gemini-3.1-pro-preview'), 'Gemini 3.x 同族内高版本应靠前');
    assert.ok(ids.indexOf('gemini-3.1-pro-preview') < ids.indexOf('gemini-2.5-flash'), 'Gemini 3.x 应先于 2.5');
    assert.ok(ids.indexOf('antigravity-preview-09-2026') < ids.indexOf('antigravity-preview-05-2026'), '同系列按日期新旧降序');
    assert.ok(ids.indexOf('gemini-2.5-flash') < ids.indexOf('gemini-3-pro-image'), '非主力模型必须沉底');
    assert.ok(ids.indexOf('lyria-3.5') < ids.indexOf('lyria-3-clip-preview') && ids.indexOf('lyria-3-clip-preview') < ids.indexOf('gemini-3.5-transcribe'));

    const lowerLabels = list.map((m) => m.label.toLowerCase());
    assert.strictEqual(new Set(lowerLabels).size, list.length, '所有同名模型必须附带简短 ID 消歧，无重复显示名');
    const nbPro = list.find((m) => m.id === 'gemini-3-pro-image');
    const anti09 = list.find((m) => m.id === 'antigravity-preview-09-2026');
    assert.ok(nbPro.label.includes('('), '同名 Nano Banana Pro 应附带简短 ID');
    assert.strictEqual(anti09.label, 'Antigravity Agent Preview (09-2026)');

    // 幂等性校验：二次排序不得重复嵌套括号
    const twice = sortAndDisambiguateModels(list);
    assert.deepStrictEqual(twice.map((m) => m.label), list.map((m) => m.label), '二次排序必须幂等');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  -> 模型主力排序、非主力沉底与同名简短 ID 消歧验证通过');
}

function testRendererStatic() {
  console.log('[11/11] 校验渲染层改造点与零内联事件...');
  const wb = fs.readFileSync(path.join(desktopRoot, 'renderer', 'code-workbench.js'), 'utf8');
  const app = fs.readFileSync(path.join(desktopRoot, 'renderer', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(desktopRoot, 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(desktopRoot, 'renderer', 'styles.css'), 'utf8');
  assert.ok(wb.includes('scheduleStreamRender') && wb.includes('hasSelectionInsideMessages'), '流式渲染应具备选区保护与节流');
  assert.ok(wb.includes('maybeEmitStreamSessionChanged'), '抽屉联动应降噪');
  assert.ok(wb.includes('runCardAction'), '审批/提问卡片应处理失效返回');
  assert.ok(wb.includes('openAllowlistManager'), '应提供会话白名单管理入口');
  assert.ok(wb.includes('attachImageFile'), '应支持多图粘贴与压缩');
  assert.ok(/\(compact\|handoff\|clear\|plan\|code\|review\)/.test(wb), '手敲 /review 应被内置指令拦截');
  assert.ok(app.includes('createRollbackBar') && (app.match(/createRollbackBar\(/g) || []).length >= 3, '放大聚焦态应复用回滚条');
  assert.ok(app.includes("window.addEventListener('blur', onUp)"), '拖拽调宽应处理窗口失焦');
  assert.ok(html.includes('id="btnPvBack"') && html.includes('id="btnPvForward"'), '预览应有前进/后退');
  const ipcSrc = fs.readFileSync(path.join(desktopRoot, 'main', 'mcp-ipc.js'), 'utf8');
  assert.ok(html.includes('id="pvConsole"') && app.includes('handlePreviewConsoleMessage') && app.includes('ev.source !== frame.contentWindow'), '预览控制台应校验消息来源');
  assert.ok(wb.includes('cwLbCopy') && wb.includes('cwLbSave') && ipcSrc.includes("'image:copy'") && ipcSrc.includes("'image:save-as'"), '灯箱应提供复制图片与另存为');
  assert.ok(ipcSrc.includes("'preview:proxy-url'") && app.includes('getPreviewProxyUrl') && app.includes('LATER_EDITS'), '预览代理与回滚顺序确认应接入渲染层');
  // 滚动位置与零跳动：导航 / 子页签 / 会话切换应通过 commitMainHtml 在写入 DOM 同帧归零，不得先滚旧页
  const sc = fs.readFileSync(path.join(desktopRoot, 'renderer', 'settings-center.js'), 'utf8');
  const sw = sc.slice(sc.indexOf('async function switchPage(page)'), sc.indexOf('async function open('));
  assert.ok(sc.includes('function commitMainHtml(html)') && sc.includes('pendingScrollReset'), '应通过 commitMainHtml 在写入新 DOM 同帧原子处理滚动');
  assert.ok(sw.includes('pendingScrollReset = true') && sw.includes('++navSeq') && !sw.includes('resetMainScroll'), 'switchPage 不得提前滚动旧页面');
  assert.ok(/extSubTab = next;\s*pendingScrollReset = true;/.test(sc) && /diagSubTab = next;\s*pendingScrollReset = true;/.test(sc), '子页签切换应通过 pendingScrollReset 在渲染完成时归零');
  assert.strictEqual((sc.match(/mainEl\.innerHTML\s*=/g) || []).length, 2, '设置中心所有页面渲染必须经过 commitMainHtml，禁止绕过直接赋值 innerHTML');
  assert.ok(
    sc.includes('扩展与技能') &&
      sc.includes('MCP 服务') &&
      sc.includes('规约与技能') &&
      !sc.includes('数据库连接管理') &&
      !sc.includes('项目大脑与 Skills') &&
      sc.includes('importMcpJson') &&
      sc.includes('scBrainPickDir') &&
      sc.includes('sc-core-fold'),
    '扩展与数据已重构为「扩展与技能」，支持 JSON 快速粘贴、多端生态导入、核心折叠与目录浏览打开'
  );
  assert.ok(app.includes('getActiveWorkspacePath'), '设置中心应优先读取当前活跃会话工作区预览规约');
  assert.ok(wb.includes('sessionChanged') && wb.includes('lastRenderedMsgSessionId') && wb.includes('selectSessionSeq'), '切换会话应定位到最新消息并防异步竞态');
  assert.ok(app.includes('pendingReviewScrollReset') && app.includes('pendingTimelineScrollReset') && app.includes('timelineReqSeq') && app.includes("focusedToolId = ''"), '右侧变更/备份列表应在新数据就绪同帧回到顶部并防竞态');
  assert.ok(/\.sc-main\s*\{[^}]*scrollbar-gutter:\s*stable/.test(css) && /\.drawer-scroll\s*\{[^}]*scrollbar-gutter:\s*stable/.test(css), '.sc-main 与 .drawer-scroll 应锁定滚动条槽位防横向抖动');
  assert.ok(wb.includes('cw-pop-divider') && wb.includes('cw-think-seg') && wb.includes('cw-custom-del') && wb.includes('bindActiveSessionWorkspace'), '应支持弹层内分段思考调节、自定义模型删除与会话项目切换');
  assert.ok(html.includes('top-auth-guard') && html.includes('id="feResizer"') && !html.includes('pv-console-hint'), '登录引导应迁至顶栏、文件树应可上下拖拽且精简控制台冗余提示');
  assert.ok(sc.includes('bindDebouncedSearch') && sc.includes('preloadNavCounts') && app.includes('updateTopIslandVisibility'), '设置中心应支持防抖局部搜索与徽章预加载，顶栏按视图展示');
  assert.ok(css.includes('--text-normal') && css.includes('--drawer-width: 440px'), '样式变量应补齐且默认宽度统一 440px');
  for (const [name, src] of [['code-workbench.js', wb], ['app.js', app]]) {
    assert.ok(!/\son(click|input|change|keydown|submit)\s*=/.test(src), `${name} 不得出现内联事件属性`);
  }
  assert.ok(!/\son(click|input|change)\s*=/.test(html), 'index.html 不得出现内联事件属性');
  console.log('  -> 渲染层改造点与零内联事件检查通过');
}

(async () => {
  testAtReferencesAndSkills();
  testRiskClassification();
  await testCommandRunnerSemantics();
  await testOrchestratorConsistency();
  await testPreviewIsolation();
  await testPreviewConsoleAndHotReload();
  await testLargeFileSnapshotRollback();
  await testDevServerProxy();
  await testRollbackOrderGuard();
  await testModelCatalogSortAndDisambiguate();
  testRendererStatic();
  console.log('\n[PASS] Gemini-VibeStudio 3.0 全面打磨（逻辑一致性 / 交互 / 预览）自动化验收通过！');
  process.exit(0);
})().catch((err) => {
  console.error('\n[FAIL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
