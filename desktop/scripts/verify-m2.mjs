import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');
const { computeLineDiff, parseUnifiedDiff, buildToolCallDiffPreview } = require('../main/diff-engine');
const { createBackendManager } = require('../main/backend-manager');

function testDiffEngine() {
  console.log('[1/3] 运行 M2 行级红绿 Diff 引擎单元测试...');

  const diff = computeLineDiff(
    'line1\noldLine\nline3\nline4',
    'line1\nnewLineA\nnewLineB\nline3\nline4'
  );
  assert.strictEqual(diff.removed, 1);
  assert.strictEqual(diff.added, 2);
  assert.strictEqual(diff.hunks.length, 1);

  const unified = parseUnifiedDiff(
    'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n const b = 3;'
  );
  assert.strictEqual(unified.removed, 1);
  assert.strictEqual(unified.added, 1);
  assert.strictEqual(unified.lines[0].type, 'file');
  assert.strictEqual(unified.lines[3].type, 'hunk');

  // 使用隔离临时工作区测试 edit_file / write_file / .env 黑名单拦截 / run_command
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-m2-diff-'));
  try {
    const demoFile = path.join(tmpWs, 'demo.js');
    fs.writeFileSync(demoFile, 'const x = 1;\nconst y = 2;\n', 'utf8');

    const editPreview = buildToolCallDiffPreview({
      toolName: 'core-coder.edit_file',
      args: { path: 'demo.js', old_text: 'const y = 2;', new_text: 'const y = 99;' },
      workspacePaths: { demo: tmpWs },
      primaryWorkspace: 'demo',
    });
    assert.strictEqual(editPreview.kind, 'diff');
    assert.strictEqual(editPreview.added, 1);
    assert.strictEqual(editPreview.removed, 1);

    const newFilePreview = buildToolCallDiffPreview({
      toolName: 'core-coder.write_file',
      args: { path: '@demo/new.txt', content: 'hello\nworld' },
      workspacePaths: { demo: tmpWs },
      primaryWorkspace: 'demo',
    });
    assert.strictEqual(newFilePreview.kind, 'diff');
    assert.strictEqual(newFilePreview.isNewFile, true);
    assert.strictEqual(newFilePreview.added, 2);

    const blockedPreview = buildToolCallDiffPreview({
      toolName: 'core-coder.write_file',
      args: { path: '.env', content: 'SECRET=1' },
      workspacePaths: { demo: tmpWs },
      primaryWorkspace: 'demo',
    });
    assert.strictEqual(blockedPreview.kind, 'note');
    assert.ok(blockedPreview.message.includes('黑名单'), '敏感文件必须拦截预览');

    const cmdPreview = buildToolCallDiffPreview({
      toolName: 'core-exec.run_command',
      args: { command: 'rtk git status' },
      workspacePaths: { demo: tmpWs },
      primaryWorkspace: 'demo',
    });
    assert.strictEqual(cmdPreview.kind, 'command');
    assert.strictEqual(cmdPreview.command, 'rtk git status');
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }

  console.log('  -> M2 Diff 引擎与敏感拦截单元测试全部通过');
}

async function testM2BackendApis() {
  console.log('[2/3] 运行 M2 时光机、分支元数据、数据库脱敏与日志接口端到端实测...');

  const backendManager = createBackendManager();
  const wasRunning = (await backendManager.healthCheck()).dashboardRunning;

  try {
    const st = await backendManager.start({ waitForProxy: true, timeoutMs: 30000 });
    assert.strictEqual(st.dashboardRunning, true, 'Dashboard 必须就绪');

    const wsData = await backendManager.dashboardRequest('GET', '/api/workspaces');
    assert.strictEqual(wsData.ok, true);
    assert.ok(Array.isArray(wsData.workspaces) && wsData.workspaces.length > 0);
    const hasGitMeta = wsData.workspaces.some((w) => Object.prototype.hasOwnProperty.call(w, 'git_branch'));
    assert.strictEqual(hasGitMeta, true, '工作区列表必须包含 git_branch 元数据');

    const cpData = await backendManager.dashboardRequest('GET', '/api/checkpoints');
    assert.strictEqual(cpData.ok, true);
    assert.ok(Array.isArray(cpData.git_workspaces));

    const ecoData = await backendManager.dashboardRequest('GET', '/api/mcp/ecosystem-sources');
    assert.strictEqual(ecoData.ok, true);
    assert.ok(Array.isArray(ecoData.sources) && ecoData.sources.length >= 4, '应返回多端生态探测列表');

    const logData = await backendManager.dashboardRequest('GET', '/api/logs?source=audit&tail=20');
    assert.strictEqual(logData.ok, true);
    assert.ok(Array.isArray(logData.lines));

    const tplData = await backendManager.dashboardRequest('GET', '/api/mcp/templates');
    assert.strictEqual(tplData.ok, true);
    assert.ok(Array.isArray(tplData.templates));

    // 使用隔离临时目录验证工作区 add -> rename -> remove（结束后彻底清理）
    const tmpWsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-ws-verify-'));
    const origAlias = `vibe-verify-${Date.now()}`;
    const renamedAlias = `${origAlias}-ren`;
    try {
      const addRes = await backendManager.dashboardRequest('POST', '/api/workspaces/add', {
        path: tmpWsDir,
        alias: origAlias,
      });
      assert.strictEqual(addRes.ok, true);
      assert.ok(addRes.workspaces.some((w) => w.alias === origAlias), '新增临时工作区必须出现在列表');

      const renRes = await backendManager.dashboardRequest('POST', '/api/workspaces/rename', {
        old_alias: origAlias,
        new_alias: renamedAlias,
      });
      assert.strictEqual(renRes.ok, true);
      assert.ok(renRes.workspaces.some((w) => w.alias === renamedAlias), '重命名后新别名必须生效');

      const remRes = await backendManager.dashboardRequest('POST', '/api/workspaces/remove', {
        alias: renamedAlias,
      });
      assert.strictEqual(remRes.ok, true);
      assert.ok(!remRes.workspaces.some((w) => w.alias === renamedAlias), '移除后不应再出现在列表');
    } finally {
      fs.rmSync(tmpWsDir, { recursive: true, force: true });
    }

    // 验证临时 MCP JSON 快速导入 -> 删除（不影响现有注册表）
    const tmpMcpId = `vibe-verify-mcp-${Date.now()}`;
    try {
      const impRes = await backendManager.dashboardRequest('POST', '/api/mcp/import-json', {
        json_text: JSON.stringify({
          mcpServers: {
            [tmpMcpId]: { command: 'node', args: ['-v'] },
          },
        }),
        enabled: false,
      });
      assert.strictEqual(impRes.ok, true);
      assert.ok(impRes.added.includes(tmpMcpId), '临时 MCP JSON 导入项必须存在');
    } finally {
      const delRes = await backendManager.dashboardRequest('POST', '/api/mcp/delete', {
        id: tmpMcpId,
      });
      assert.strictEqual(delRes.ok, true);
      assert.ok(!delRes.servers.some((s) => s.id === tmpMcpId), '临时 MCP 连接器必须清理干净');
    }

    console.log('  -> M2 时光机/工作区CRUD/MCP模板与JSON导入/日志 API 实测全部通过');
  } finally {
    if (!wasRunning) {
      await backendManager.stop();
    }
  }
}

function testM2Compliance() {
  console.log('[3/3] 执行 M2 交互链路与合规性静态扫描...');

  const shellPreloadCode = fs.readFileSync(path.join(desktopRoot, 'preload', 'shell-preload.js'), 'utf8');
  assert.ok(shellPreloadCode.includes('webUtils.getPathForFile'), 'Electron 45 拖拽必须使用 webUtils.getPathForFile');

  const appCode = fs.readFileSync(path.join(desktopRoot, 'renderer', 'app.js'), 'utf8');
  assert.ok(appCode.includes('window.vibeShell.getPathForFile'), '拖拽处理必须通过 getPathForFile 获取磁盘路径');
  assert.ok(appCode.includes('lastWorkspaceSig'), '主工作区变动时必须自动刷新右侧面板');

  // CSP 严禁内联事件属性检查
  const uiFiles = [
    path.join(desktopRoot, 'renderer', 'index.html'),
    path.join(desktopRoot, 'renderer', 'edge-handle.html'),
    path.join(desktopRoot, 'renderer', 'ui-kit.js'),
    path.join(desktopRoot, 'renderer', 'settings-center.js'),
    path.join(desktopRoot, 'renderer', 'app.js'),
    path.join(desktopRoot, 'renderer', 'edge-handle.js'),
  ];
  for (const uf of uiFiles) {
    const content = fs.readFileSync(uf, 'utf8');
    assert.ok(!/\son(click|change|input)\s*=/i.test(content), `CSP 违规：在 ${uf} 中检测到内联事件处理器`);
  }

  // 校验默认收起右侧工作台、VS Dark / Light 双主题及三段式安全注入
  const { DEFAULT_WINDOW_STATE } = require('../main/paths');
  assert.strictEqual(DEFAULT_WINDOW_STATE.drawerOpen, false, '右侧工作台必须默认收起');
  assert.strictEqual(DEFAULT_WINDOW_STATE.appTheme, 'dark', '默认主题必须为 Visual Studio Dark (dark)');
  assert.strictEqual(DEFAULT_WINDOW_STATE.syncGeminiTheme, true, '默认必须开启 Gemini 网页配色同步');
  assert.strictEqual(DEFAULT_WINDOW_STATE.geminiScale, 0.92, '默认缩放比例必须为 0.92');

  const typoCssPath = path.join(desktopRoot, 'bridge', 'gemini-typography.css');
  const darkCssPath = path.join(desktopRoot, 'bridge', 'gemini-theme-dark.css');
  const lightCssPath = path.join(desktopRoot, 'bridge', 'gemini-theme-light.css');
  const toolCardsCssPath = path.join(desktopRoot, 'bridge', 'tool-cards.css');
  assert.ok(fs.existsSync(typoCssPath), 'gemini-typography.css 必须存在');
  assert.ok(fs.existsSync(darkCssPath), 'gemini-theme-dark.css 必须存在');
  assert.ok(fs.existsSync(lightCssPath), 'gemini-theme-light.css 必须存在');
  assert.ok(fs.existsSync(toolCardsCssPath), 'tool-cards.css 必须存在');

  const typoCss = fs.readFileSync(typoCssPath, 'utf8');
  const darkCss = fs.readFileSync(darkCssPath, 'utf8');
  const lightCss = fs.readFileSync(lightCssPath, 'utf8');
  const toolCardsCss = fs.readFileSync(toolCardsCssPath, 'utf8');
  assert.ok(typoCss.includes('font-size: 14px') && typoCss.includes('Cascadia Code'), 'gemini-typography.css 必须定义专业正文与等宽代码字体');
  assert.ok(darkCss.includes('#1e1e1e') && darkCss.includes('--gem-sys-color--surface'), 'gemini-theme-dark.css 必须包含 VS Dark 底色与双连字符 Token');
  assert.ok(lightCss.includes('#ffffff') && lightCss.includes('--gem-sys-color--surface'), 'gemini-theme-light.css 必须包含 VS Light 底色与双连字符 Token');
  assert.ok(toolCardsCss.includes('prefers-color-scheme: light'), 'tool-cards.css 必须支持深浅双色自适应');

  const stylesCss = fs.readFileSync(path.join(desktopRoot, 'renderer', 'styles.css'), 'utf8');
  const paletteCss = fs.readFileSync(path.join(desktopRoot, 'renderer', 'palette.css'), 'utf8');
  const handleHtml = fs.readFileSync(path.join(desktopRoot, 'renderer', 'edge-handle.html'), 'utf8');
  assert.ok(stylesCss.includes("html[data-theme='light']") && stylesCss.includes('#1e1e1e'), 'styles.css 必须同时定义 VS Dark 与 VS Light 变量');
  assert.ok(paletteCss.includes("html[data-theme='light']"), 'palette.css 必须支持深浅双主题');
  assert.ok(handleHtml.includes("html[data-theme='light']"), 'edge-handle.html 必须支持深浅双主题');

  const windowCode = fs.readFileSync(path.join(desktopRoot, 'main', 'window.js'), 'utf8');
  assert.ok(windowCode.includes('applyGeminiVisualTheme'), 'window.js 必须具备 applyGeminiVisualTheme');
  assert.ok(windowCode.includes('buildChatAreaScaleCss'), 'window.js 必须通过局部 CSS 仅缩放右侧对话区而不动左侧栏');
  assert.ok(windowCode.includes('wc.setZoomLevel(0)'), 'window.js 必须显式重置 Chromium zoomLevel');
  assert.ok(windowCode.includes('wc.setZoomFactor(1)'), 'window.js 必须保持全局 ZoomFactor 为 1');
  assert.ok(!windowCode.includes('infinite-scroller > *'), 'buildChatAreaScaleCss 不得包含会误伤左栏的 infinite-scroller > *');
  assert.ok(!windowCode.includes('.bottom-container'), 'buildChatAreaScaleCss 不得包含泛化的 .bottom-container');
  assert.ok(windowCode.includes('if (!isGeminiWorkspaceUrl(currentUrl))'), '主题注入与缩放必须严格守卫认证域');
  assert.ok(windowCode.includes("handleView.setBackgroundColor('#00000000')"), '悬浮把手视图必须设置透明底色');
  assert.ok(windowCode.includes('COLLAPSED_DRAWER_WIDTH = 0'), '收起态不得在页面右侧留出全高竖条');
  assert.ok(fs.existsSync(path.join(desktopRoot, 'renderer', 'edge-handle.html')), 'edge-handle.html 必须存在');

  const bridgeCoreCode = fs.readFileSync(path.join(desktopRoot, 'bridge', 'bridge-core.js'), 'utf8');
  assert.ok(bridgeCoreCode.includes('syncChatScopeMarkers'), 'bridge-core.js 必须具备 syncChatScopeMarkers 精准锚定');
  assert.ok(bridgeCoreCode.includes('data-vibe-chat-scale'), 'bridge-core.js 必须使用 data-vibe-chat-scale 标记');

  const files = [
    path.join(desktopRoot, 'main', 'diff-engine.js'),
    path.join(desktopRoot, 'main', 'tray.js'),
    path.join(desktopRoot, 'main', 'command-palette.js'),
    path.join(desktopRoot, 'preload', 'palette-preload.js'),
    path.join(desktopRoot, 'renderer', 'palette.js'),
  ];
  const forbidden = [/setLoginItemSettings/i, /CurrentVersion\\+Run/i, /schtasks/i];
  for (const f of files) {
    const txt = fs.readFileSync(f, 'utf8');
    for (const pat of forbidden) {
      assert.ok(!pat.test(txt), `检测到禁止的自启动模式 ${pat} 于 ${f}`);
    }
  }
  console.log('  -> M2 交互链路与合规性扫描全部通过（零自启动、无敏感泄漏）');
}

(async () => {
  try {
    testDiffEngine();
    await testM2BackendApis();
    testM2Compliance();
    console.log('\n[PASS] Gemini-VibeStudio v3 M2 全套自动化验证全部通过！');
  } catch (err) {
    console.error('\n[FAIL]', err);
    process.exit(1);
  }
})();
