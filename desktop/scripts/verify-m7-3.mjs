import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');

const {
  listWorkspaceDir,
  readWorkspaceFilePreview,
  rollbackWorkspaceFile,
  validateLocalPreviewUrl,
  probeLocalDevPorts,
  createLocalPreviewServer,
} = require('../main/workspace-explorer');
const { DEFAULT_WINDOW_STATE } = require('../main/paths');
const { createGeminiApiEngine } = require('../main/engines/gemini-api-engine');
const { createSecretStore } = require('../main/secret-store');
const { createCodeOrchestrator } = require('../main/code-orchestrator');

function testWorkspaceExplorerAndSensitivity() {
  console.log('[1/5] 测试工作区目录懒加载、点项沉底排序、参考目录跨别名读取与敏感文件拦截...');
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-exp-'));
  const refWs = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-exp-ref-'));
  try {
    fs.mkdirSync(path.join(tmpWs, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, '.vscode'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, '.git'), { recursive: true });

    fs.writeFileSync(path.join(tmpWs, 'src', 'app.js'), 'const a = 1;\nconsole.log(a);\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'README.md'), '# 测试标题\n说明正文', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.gitignore'), 'node_modules\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.env'), 'SECRET=12345', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'node_modules', 'pkg', 'index.js'), 'ignored', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'bin.dat'), Buffer.from([0x01, 0x00, 0x02, 0x03]));
    fs.writeFileSync(path.join(tmpWs, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(refWs, 'note.txt'), 'ref-workspace-note-ok', 'utf8');

    const rootList = listWorkspaceDir({
      workspaceAlias: 'demo',
      relDir: '',
      workspacePaths: { demo: tmpWs },
    });
    assert.strictEqual(rootList.ok, true);
    const names = rootList.entries.map((e) => e.name);
    assert.ok(names.includes('src') && names.includes('README.md') && names.includes('.vscode') && names.includes('.gitignore'));
    assert.ok(!names.includes('node_modules') && !names.includes('.git'), '应过滤 node_modules 和 .git');
    assert.ok(!names.includes('.env'), '敏感文件 .env 不应出现在文件树中');
    // 排序断言：普通目录(src) -> 点开头目录(.vscode) -> 普通文件 -> 点开头文件(.gitignore)
    assert.ok(names.indexOf('src') < names.indexOf('.vscode'), '普通业务目录应排在点开头目录前面');
    assert.ok(names.indexOf('.vscode') < names.indexOf('bin.dat'), '目录应排在文件前面');
    assert.ok(names.indexOf('README.md') < names.indexOf('.gitignore'), '普通文件应排在点开头文件前面');
    assert.strictEqual(rootList.entries.find((e) => e.name === '.vscode').isHidden, true);
    assert.strictEqual(rootList.entries.find((e) => e.name === 'src').isHidden, false);

    // 越界目录拦截
    const escapeDir = listWorkspaceDir({
      workspaceAlias: 'demo',
      relDir: '../',
      workspacePaths: { demo: tmpWs },
    });
    assert.strictEqual(escapeDir.ok, false);

    // 敏感文件读取拦截
    const envRead = readWorkspaceFilePreview({
      workspaceAlias: 'demo',
      relPath: '.env',
      workspacePaths: { demo: tmpWs },
    });
    assert.strictEqual(envRead.ok, false);

    // 文本、Markdown、图片、二进制识别
    const jsRead = readWorkspaceFilePreview({ workspaceAlias: 'demo', relPath: 'src/app.js', workspacePaths: { demo: tmpWs } });
    assert.strictEqual(jsRead.ok, true);
    assert.ok(jsRead.content.includes('console.log'));

    // 参考目录搜索返回无 @ 前缀路径 `ref/note.txt` 时也应精准解析到参考目录
    const refRead = readWorkspaceFilePreview({
      workspaceAlias: 'demo',
      relPath: 'ref/note.txt',
      workspacePaths: { demo: tmpWs, ref: refWs },
    });
    assert.strictEqual(refRead.ok, true, `参考目录文件预览应成功: ${refRead.error || ''}`);
    assert.strictEqual(refRead.alias, 'ref');
    assert.ok(refRead.content.includes('ref-workspace-note-ok'));

    const mdRead = readWorkspaceFilePreview({ workspaceAlias: 'demo', relPath: 'README.md', workspacePaths: { demo: tmpWs } });
    assert.strictEqual(mdRead.isMarkdown, true);

    const binRead = readWorkspaceFilePreview({ workspaceAlias: 'demo', relPath: 'bin.dat', workspacePaths: { demo: tmpWs } });
    assert.strictEqual(binRead.isBinary, true);

    const imgRead = readWorkspaceFilePreview({ workspaceAlias: 'demo', relPath: 'logo.png', workspacePaths: { demo: tmpWs } });
    assert.strictEqual(imgRead.isImage, true);

    console.log('  -> 工作区浏览排序、参考目录跨别名预览、越界敏感拦截与多格式预览验证通过');
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(refWs, { recursive: true, force: true });
  }
}

async function testSingleFileRollbackSnapshotAndGit() {
  console.log('[2/5] 测试单文件一键回滚（修改前快照恢复 + 新建文件清理 + Git 兜底）...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-rb-'));
  const wsDir = path.join(tmpDir, 'repo');
  fs.mkdirSync(wsDir, { recursive: true });

  try {
    // 1) Git 兜底单文件回滚
    execFileSync('git', ['init'], { cwd: wsDir, windowsHide: true, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsDir, windowsHide: true });
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: wsDir, windowsHide: true });
    const trackedFile = path.join(wsDir, 'main.txt');
    fs.writeFileSync(trackedFile, 'v1-original', 'utf8');
    execFileSync('git', ['add', 'main.txt'], { cwd: wsDir, windowsHide: true });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, windowsHide: true, stdio: 'ignore' });

    fs.writeFileSync(trackedFile, 'v2-modified', 'utf8');
    const gitRb = rollbackWorkspaceFile({
      targetPath: 'main.txt',
      workspaceAlias: 'repo',
      workspacePaths: { repo: wsDir },
    });
    assert.strictEqual(gitRb.ok, true);
    assert.strictEqual(gitRb.mode, 'git-restore');
    assert.strictEqual(fs.readFileSync(trackedFile, 'utf8'), 'v1-original');

    // 2) orchestrator 自动快照 + rollbackToolFile 端到端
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
                      { functionCall: { name: 'write_file', args: { path: 'main.txt', content: 'v3-by-ai' } } },
                      { functionCall: { name: 'write_file', args: { path: 'new_ai.txt', content: 'brand-new' } } },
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
              candidates: [{ content: { parts: [{ text: '已写入两个文件。' }] }, finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 10 },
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
            { name: 'core-coder.write_file', description: '写文件', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } },
          ],
          classifyToolRisk: () => 'write',
          callTool: async (_name, args) => {
            fs.writeFileSync(path.join(wsDir, args.path), args.content, 'utf8');
            return { ok: true, text: 'written', images: [] };
          },
        },
        getWorkspaceContext: () => ({
          primaryWorkspace: 'repo',
          mountedWorkspaces: ['repo'],
          workspacePaths: { repo: wsDir },
          policyMode: 'turbo',
        }),
      });

      const sess = orch.createSession({ workspace: 'repo', permissionMode: 'turbo' });
      const turn = await orch.sendTurn(sess.id, { text: '修改 main.txt 并新建 new_ai.txt' });
      assert.strictEqual(turn.ok, true);
      assert.strictEqual(fs.readFileSync(trackedFile, 'utf8'), 'v3-by-ai');
      assert.strictEqual(fs.existsSync(path.join(wsDir, 'new_ai.txt')), true);

      const editTool = turn.message.tools[0];
      const newTool = turn.message.tools[1];
      const rb1 = orch.rollbackToolFile(sess.id, editTool.id);
      assert.strictEqual(rb1.ok, true);
      assert.strictEqual(rb1.mode, 'snapshot-restore');
      assert.strictEqual(fs.readFileSync(trackedFile, 'utf8'), 'v1-original');

      const rb2 = orch.rollbackToolFile(sess.id, newTool.id);
      assert.strictEqual(rb2.ok, true);
      assert.strictEqual(rb2.mode, 'snapshot-remove-new');
      assert.strictEqual(fs.existsSync(path.join(wsDir, 'new_ai.txt')), false);
    } finally {
      server.close();
    }

    console.log('  -> 单文件快照回滚、新建文件清理与 Git 兜底回滚验证通过');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testLocalPreviewSecurityAndServer() {
  console.log('[3/5] 测试本地页面预览安全校验与静态 HTTP 服务...');
  assert.strictEqual(validateLocalPreviewUrl('localhost:5173/').ok, true);
  assert.strictEqual(validateLocalPreviewUrl('http://127.0.0.1:3000/app').ok, true);
  assert.strictEqual(validateLocalPreviewUrl('https://evil.example.com').ok, false, '严禁预览公网地址');
  assert.strictEqual(validateLocalPreviewUrl('javascript:alert(1)').ok, false, '严禁脚本协议');
  assert.strictEqual(validateLocalPreviewUrl('file:///C:/Windows/win.ini').ok, false, '严禁 file:// 协议');

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe3-pv-'));
  const srv = createLocalPreviewServer();
  try {
    fs.writeFileSync(path.join(tmpWs, 'demo.html'), '<h1>Hello VibeStudio 3.0</h1>', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.env'), 'TOP_SECRET=1', 'utf8');

    const resolved = await srv.resolveLocalHtmlPreview({
      workspaceAlias: 'pv',
      relPath: 'demo.html',
      workspacePaths: { pv: tmpWs },
    });
    assert.strictEqual(resolved.ok, true);
    assert.ok(resolved.url.startsWith('http://127.0.0.1:'));

    const htmlRes = await new Promise((resolve, reject) => {
      http.get(resolved.url, (r) => {
        const b = [];
        r.on('data', (c) => b.push(c));
        r.on('end', () => resolve({ status: r.statusCode, text: Buffer.concat(b).toString('utf8') }));
      }).on('error', reject);
    });
    assert.strictEqual(htmlRes.status, 200);
    assert.ok(htmlRes.text.includes('Hello VibeStudio 3.0'));

    const envRes = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${resolved.port}/.env`, (r) => {
        r.resume();
        resolve(r.statusCode);
      }).on('error', reject);
    });
    assert.strictEqual(envRes, 403, '静态预览服务必须 403 拦截 .env 敏感文件');

    const probed = await probeLocalDevPorts([resolved.port]);
    assert.strictEqual(probed.length, 1);
    assert.strictEqual(probed[0].port, resolved.port);

    console.log('  -> 本地页面预览 URL 校验、静态服务与端口探测验证通过');
  } finally {
    srv.close();
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
}

function testDrawerStateAndCspCompliance() {
  console.log('[4/5] 校验右侧工作台默认状态红线与 index.html CSP 隔离策略...');
  assert.strictEqual(DEFAULT_WINDOW_STATE.drawerOpen, false, 'M2 红线：右侧工作台冷启动必须默认收起');
  assert.ok(
    DEFAULT_WINDOW_STATE.drawerWidth >= 320 && DEFAULT_WINDOW_STATE.drawerWidth <= 960,
    '默认抽屉宽度应在合理区间'
  );

  const html = fs.readFileSync(path.join(desktopRoot, 'renderer', 'index.html'), 'utf8');
  assert.ok(
    html.includes("frame-src 'self' http://127.0.0.1:* http://localhost:*"),
    'index.html CSP 的 frame-src 必须严格限定为本机回环地址'
  );
  assert.ok(html.includes('id="drawerResizer"') && html.includes('id="localPreviewFrame"'));
  console.log('  -> 默认状态红线与 CSP 隔离策略检查通过');
}

function testRendererZeroInline() {
  console.log('[5/5] 校验 M7.3 渲染层零内联事件...');
  const rendererDir = path.join(desktopRoot, 'renderer');
  for (const name of fs.readdirSync(rendererDir)) {
    if (!/\.(html|js)$/i.test(name)) continue;
    const text = fs.readFileSync(path.join(rendererDir, name), 'utf8');
    assert.ok(!/\son(click|change|input)\s*=/i.test(text), `${name} 严禁包含内联事件`);
  }
  console.log('  -> 渲染层全量零内联事件静态扫描通过');
}

try {
  testWorkspaceExplorerAndSensitivity();
  await testSingleFileRollbackSnapshotAndGit();
  await testLocalPreviewSecurityAndServer();
  testDrawerStateAndCspCompliance();
  testRendererZeroInline();
  console.log('\n[PASS] Gemini-VibeStudio 3.0 M7.3 全套自动化验收通过！');
} catch (err) {
  console.error('\n[FAIL]', err);
  process.exit(1);
}
