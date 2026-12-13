const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, session, globalShortcut, clipboard } = require('electron');
const { PROFILE_DIR, GEMINI_PARTITION, ensureProfileDir } = require('./paths');
const {
  applyPreReadyChromiumFlags,
  configureGeminiSession,
  sanitizeRequestHeaders,
} = require('./google-auth');
const { createMainWindow } = require('./window');
const { createBackendManager } = require('./backend-manager');
const { createMcpClient } = require('./mcp-client');

const isSelfTest = process.argv.includes('--m0-self-test');
const isHandoffWindowE2E = process.argv.includes('--handoff-window-e2e');
const isIsolatedTestMode = isSelfTest || isHandoffWindowE2E;
let isolatedTestProfileDir = '';

// 严守隔离红线：自检模式绝不触碰用户真实 profile-electron/，防止并发占用 Cookies 锁破坏登录态
if (isIsolatedTestMode) {
  isolatedTestProfileDir = path.join(os.tmpdir(), `vibe-selftest-${process.pid}-${Date.now()}`);
  fs.mkdirSync(isolatedTestProfileDir, { recursive: true });
  app.setPath('userData', isolatedTestProfileDir);
} else {
  ensureProfileDir();
  app.setPath('userData', PROFILE_DIR);
}
app.setName('Gemini-VibeStudio');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.vibestudio.gemini.v3');
}
applyPreReadyChromiumFlags(app);

/**
 * M0 真实运行时自检：启动本地 HTTP 环回探针，验证真实请求头与页面指纹
 */
async function runM0SelfTest() {
  const geminiSession = session.fromPartition(GEMINI_PARTITION);
  const stealthConfig = configureGeminiSession(geminiSession, app);

  let capturedHeaders = null;
  const server = http.createServer((req, res) => {
    if (req.url === '/probe') {
      capturedHeaders = { ...req.headers };
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>M0 Probe</title></head><body>ok</body></html>');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const probeUrl = `http://127.0.0.1:${address.port}/probe`;

  const probeWin = new BrowserWindow({
    show: false,
    width: 640,
    height: 480,
    webPreferences: {
      session: geminiSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  try {
    await probeWin.loadURL(probeUrl);
    const pageProbe = await probeWin.webContents.executeJavaScript(
      `(() => ({
        webdriver: navigator.webdriver,
        userAgent: navigator.userAgent,
        brands: navigator.userAgentData ? navigator.userAgentData.brands : []
      }))()`,
      true
    );

    // 同步模拟验证 https://accounts.google.com 的 onBeforeSendHeaders 净化产出
    const simulatedGoogleHeaders = sanitizeRequestHeaders(
      {
        'User-Agent': `Mozilla/5.0 Electron/${process.versions.electron}`,
        'sec-ch-ua': `"Not:A-Brand";v="8", "Chromium";v="${stealthConfig.chromeMajor}", "Electron";v="45"`,
        'sec-ch-ua-full-version-list': `"Chromium";v="${stealthConfig.chromeFull}", "Electron";v="45.6.0"`,
      },
      stealthConfig
    );

    const result = {
      userDataPath: app.getPath('userData'),
      resolvedProductionProfileDir: PROFILE_DIR,
      isolatedTestUserData: isolatedTestProfileDir,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
      },
      stealthConfig,
      capturedHttpHeaders: capturedHeaders,
      simulatedGoogleHeaders,
      pageProbe,
    };

    process.stdout.write(`M0_SELF_TEST_RESULT=${JSON.stringify(result)}\n`);
  } finally {
    if (!probeWin.isDestroyed()) probeWin.destroy();
    server.close();
    if (isolatedTestProfileDir) {
      try {
        fs.rmSync(isolatedTestProfileDir, { recursive: true, force: true });
      } catch {
        // 忽略临时目录句柄释放延迟
      }
    }
  }
}

/**
 * 真实 Electron 45 窗口级双视图交接与异步剪贴板端到端验收（全隔离临时目录，不触碰真实运行态）
 */
async function runHandoffWindowE2E() {
  const assert = require('assert');
  const { execFileSync } = require('child_process');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-electron-e2e-'));
  const demoWs = path.join(tmpRoot, 'demo-project');
  const tmpProfile = path.join(tmpRoot, 'profile-tmp');
  const tmpSessions = path.join(tmpProfile, 'code-sessions');
  const tmpSecrets = path.join(tmpProfile, 'secrets.bin');
  const tmpUsage = path.join(tmpProfile, 'usage-stats.json');
  const tmpEngineCfg = path.join(tmpProfile, 'engine-config.json');
  fs.mkdirSync(demoWs, { recursive: true });
  fs.mkdirSync(tmpSessions, { recursive: true });
  fs.writeFileSync(
    tmpEngineCfg,
    JSON.stringify({
      defaultApiModel: 'gemini-4-neon',
      thinkingLevel: 'medium',
      fetchedApiModels: [
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
        { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
        { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
      ],
    }),
    'utf8'
  );
  fs.mkdirSync(path.join(demoWs, '.agents', 'skills', 'demo-sk'), { recursive: true });
  fs.writeFileSync(path.join(demoWs, 'README.md'), '# Demo E2E Project\n', 'utf8');
  fs.writeFileSync(path.join(demoWs, 'AGENTS.md'), '# Agents\n- 只改允许修改的文件\n', 'utf8');
  fs.writeFileSync(path.join(demoWs, 'index.html'), '<!doctype html><html><body><h1>Demo</h1></body></html>\n', 'utf8');
  fs.writeFileSync(path.join(demoWs, 'app.js'), 'console.log("demo-app");\n', 'utf8');
  fs.writeFileSync(
    path.join(demoWs, '.agents', 'skills', 'demo-sk', 'SKILL.md'),
    '---\nname: demo-sk\ndescription: 真机界面测试技能\n---\n# Demo Skill\n',
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: demoWs, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: demoWs, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'E2E UI'], { cwd: demoWs, windowsHide: true });
  execFileSync('git', ['add', '.'], { cwd: demoWs, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init ui e2e'], { cwd: demoWs, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['checkout', '-B', 'feat/ui-e2e'], { cwd: demoWs, windowsHide: true, stdio: 'ignore' });

  const tmpPng = path.join(demoWs, 'pixel.png');
  fs.writeFileSync(
    tmpPng,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      'base64'
    )
  );

  const mockServer = http.createServer((req, res) => {
    const reqPath = String(req.url || '/').split('?')[0];
    if (reqPath === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const models = [
        { id: 'vendor/alpha-01', owned_by: 'mock' },
        { id: 'vendor/alpha-02', owned_by: 'mock' },
        { id: 'vendor/alpha-03', owned_by: 'mock' },
        { id: 'vendor/beta-04', owned_by: 'mock' },
        { id: 'vendor/model-05', owned_by: 'mock' },
        { id: 'deepseek-v4-pro', owned_by: 'deepseek' },
        { id: 'vendor/gamma-06', owned_by: 'mock' },
        { id: 'vendor/gamma-07', owned_by: 'mock' },
        { id: 'vendor/delta-08', owned_by: 'mock' },
        { id: 'deepseek-flash', owned_by: 'deepseek' },
        { id: 'vendor/epsilon-09', owned_by: 'mock' },
        { id: 'vendor/epsilon-10', owned_by: 'mock' },
        { id: 'vendor/zeta-11', owned_by: 'mock' },
        { id: 'vendor/zeta-12', owned_by: 'mock' },
        { id: 'vendor/omega-13', owned_by: 'mock' },
      ];
      return res.end(JSON.stringify({ data: models }));
    }
    if (reqPath === '/preview-demo.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        '<!doctype html><html><head><title>PreviewMock</title></head><body><h1 id="pvH1">Preview OK</h1><script>console.log("PREVIEW_IFRAME_OK");</script></body></html>'
      );
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Gemini Mock</title></head><body>ok</body></html>');
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;
  const mockWebUrl = `http://127.0.0.1:${mockPort}/app`;
  const mockPreviewUrl = `http://127.0.0.1:${mockPort}/preview-demo.html`;

  let origClip = '';
  try {
    origClip = String((await Promise.resolve(clipboard.readText())) || '');
  } catch {
    origClip = '';
  }

  let created = null;
  let resultPayload = { ok: false, steps: [], error: '' };
  try {
    const wsMeta = {
      primary: 'demo',
      mounted: ['demo'],
      workspaces: [
        { alias: 'demo', path: demoWs, is_git: true, git_branch: 'feat/ui-e2e', has_rules: true, has_agents: true },
      ],
    };
    const mockServers = [
      { id: 'core-coder', name: '核心代码工具', category: 'core', enabled: true, transport: 'stdio', command: 'python', args: [] },
      { id: 'ext-office', name: '办公文档/图片/OCR', category: 'builtin-ext', enabled: true, transport: 'stdio', command: 'python', args: [] },
      { id: 'conn-demo', name: '示例连接器', category: 'connector', enabled: false, transport: 'url', url: 'http://127.0.0.1:9999/mcp' },
    ];
    const mockBackendManager = {
      getStatus: () => ({ dashboardRunning: true, proxyRunning: true, dashboardPort: 0, proxyPort: 0 }),
      start: async () => ({ dashboardRunning: true, proxyRunning: true }),
      restartProxy: async () => ({ ok: true }),
      stop: async () => {},
      dashboardRequest: async (method, urlPath, body) => {
        if (method === 'GET' && urlPath === '/api/overview') {
          return {
            ok: true,
            policy: { mode: 'safe', inject_workflow_rules: true },
            proxy: { running: true, dirty: false, enabled_servers: 2, total_servers: 3 },
            workspaces: wsMeta,
          };
        }
        if (method === 'GET' && urlPath === '/api/workspaces') {
          return wsMeta;
        }
        if (method === 'GET' && urlPath === '/api/mcp/servers') {
          return { ok: true, servers: mockServers, dirty: false };
        }
        if (method === 'GET' && urlPath === '/api/mcp/templates') {
          return { ok: true, templates: [] };
        }
        if (method === 'POST' && urlPath === '/api/mcp/toggle') {
          const hit = mockServers.find((s) => s.id === (body && body.id));
          if (hit) hit.enabled = Boolean(body.enabled);
          return { ok: true, servers: mockServers, dirty: true };
        }
        if (method === 'GET' && String(urlPath).startsWith('/api/logs')) {
          return { ok: true, lines: ['[INFO] 127.0.0.1:33006 Proxy ready', '[INFO] audit: test ok'] };
        }
        if (method === 'GET' && urlPath === '/api/checkpoints') {
          return { ok: true, checkpoints: { demo: [] }, git_workspaces: ['demo'], primary: 'demo' };
        }
        return { ok: true, workspaces: wsMeta };
      },
    };
    const mockMcpClient = {
      getCachedTools: () => [],
      listTools: async () => [],
      classifyToolRisk: () => 'read',
      resetCache: () => {},
    };

    const e2eSession = session.fromPartition(`persist:e2e-test-${Date.now()}`);
    const stealthConfig = configureGeminiSession(e2eSession, app);
    created = createMainWindow({
      app,
      geminiSession: e2eSession,
      stealthConfig,
      backendManager: mockBackendManager,
      mcpClient: mockMcpClient,
      testOptions: {
        isolatedTestMode: true,
        showWindow: false,
        initialMainView: 'web',
        geminiHomeUrl: mockWebUrl,
        sessionsDir: tmpSessions,
        secretsFilePath: tmpSecrets,
        usageStatsPath: tmpUsage,
        engineConfigPath: tmpEngineCfg,
      },
    });

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const execShell = (code) => created.win.webContents.executeJavaScript(code, true);
    const waitUntil = async (fn, desc, timeoutMs = 8000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const val = await fn();
        if (val) return val;
        await sleep(60);
      }
      const diagState = await execShell(
        `(() => ({ activeView: document.getElementById('btnRailWeb')?.classList.contains('active') ? 'web' : 'code', pillHidden: document.getElementById('topSmartPill')?.hidden, pillLabel: document.getElementById('topSmartLabel')?.textContent, studioHidden: document.getElementById('studioCenter')?.hidden, drawerCollapsed: document.getElementById('inspectorDrawer')?.classList.contains('collapsed'), pvSrc: document.getElementById('localPreviewFrame')?.src || '', pvStatus: document.getElementById('pvStatus')?.textContent || '', pvBody: document.getElementById('pvConsoleBody')?.textContent || '', pvCount: document.getElementById('pvConsoleCount')?.textContent || '', toastStack: document.getElementById('toastStack')?.innerText || '' }))()`
      ).catch(() => ({}));
      throw new Error(`等待超时：${desc} | diag=${JSON.stringify(diagState)}`);
    };

    await created.mcpIpcHub.refreshBackendOverview();

    // 等待渲染页 DOM 与 codeWorkbench.init() 就绪
    await waitUntil(
      () =>
        execShell(
          `(() => Boolean(window.vibeShell && document.getElementById('cwPromptInput') && document.getElementById('topSmartPill') && document.getElementById('cwSessionList') && !document.getElementById('cwSessionList').textContent.includes('正在加载会话')))()`
        ).catch(() => false),
      '渲染页与 codeWorkbench 初始化就绪'
    );
    await sleep(300);

    // 场景 1：Electron 45 异步剪贴板文本读写 + PNG ClipboardItem 复制
    await Promise.resolve(clipboard.writeText('验证文本-Electron45-OK'));
    const clipRead = await execShell('window.vibeShell.readClipboardText()');
    assert.strictEqual(clipRead, '验证文本-Electron45-OK', 'render readClipboardText 不得返回 [object Promise]');
    assert.ok(!String(clipRead).includes('[object Promise]'), '不得出现 [object Promise]');

    const imgCopyRes = await execShell(`window.vibeShell.copyImageFile(${JSON.stringify(tmpPng)})`);
    assert.ok(imgCopyRes && imgCopyRes.ok === true, `image:copy 应成功，实际: ${JSON.stringify(imgCopyRes)}`);
    assert.strictEqual(await Promise.resolve(clipboard.has('image/png')), true, '系统剪贴板应包含 image/png');
    resultPayload.steps.push('S1_ELECTRON45_CLIPBOARD_AND_IMAGE_OK');

    // 场景 2：Gemini Web -> 编码工作台 方案载入闭环
    await Promise.resolve(clipboard.writeText('切换前旧文本-切入Web时不应误弹为方案内容'));
    await execShell(`document.getElementById('btnRailCode').click()`);
    await waitUntil(() => created.getActiveMainView() === 'code', '切到 code 视图');
    const codeRightRects = await execShell(`(() => {
      const dr = document.getElementById('btnToggleDrawer')?.getBoundingClientRect();
      const cmd = document.getElementById('btnCmdPalette')?.getBoundingClientRect();
      const th = document.getElementById('btnThemeToggle')?.getBoundingClientRect();
      return {
        dr: dr ? { left: dr.left, right: dr.right } : null,
        cmd: cmd ? { left: cmd.left, right: cmd.right } : null,
        th: th ? { left: th.left, right: th.right } : null,
      };
    })()`);
    assert.ok(
      codeRightRects.dr && codeRightRects.cmd && codeRightRects.dr.right <= codeRightRects.cmd.left + 1,
      `收起侧栏按钮应位于命令面板左侧: ${JSON.stringify(codeRightRects)}`
    );
    await execShell(`document.getElementById('btnRailWeb').click()`);
    await waitUntil(() => created.getActiveMainView() === 'web', '切到 web 视图');
    const webRightRects = await execShell(`(() => {
      const cmd = document.getElementById('btnCmdPalette')?.getBoundingClientRect();
      const th = document.getElementById('btnThemeToggle')?.getBoundingClientRect();
      return {
        cmd: cmd ? { left: cmd.left, right: cmd.right } : null,
        th: th ? { left: th.left, right: th.right } : null,
      };
    })()`);
    assert.ok(
      webRightRects.cmd &&
        Math.abs(webRightRects.cmd.left - codeRightRects.cmd.left) <= 0.5 &&
        Math.abs(webRightRects.cmd.right - codeRightRects.cmd.right) <= 0.5 &&
        webRightRects.th &&
        Math.abs(webRightRects.th.left - codeRightRects.th.left) <= 0.5 &&
        Math.abs(webRightRects.th.right - codeRightRects.th.right) <= 0.5,
      `双视图切换时右侧命令面板/主题按钮应保持 0px 位移: code=${JSON.stringify(codeRightRects)} web=${JSON.stringify(webRightRects)}`
    );
    await sleep(120);
    await created.detectClipboardPlan(true, true);
    await sleep(120);
    const pillBeforeCopy = await execShell(`document.getElementById('topSmartPill').hidden`);
    assert.strictEqual(pillBeforeCopy, true, '切入 web 前的旧剪贴板内容不得误弹胶囊');

    const webPlan = '## 架构方案\n1. 修复 Electron 45 异步剪贴板\n2. 打通双视图交接闭环';
    await Promise.resolve(clipboard.writeText(webPlan));
    await created.detectClipboardPlan(true, true);
    await waitUntil(
      () =>
        execShell(
          `(() => { const p = document.getElementById('topSmartPill'); const l = document.getElementById('topSmartLabel'); return p && !p.hidden && l ? l.textContent : ''; })()`
        ),
      'web 视图出现载入方案胶囊'
    );
    const webClipLabel = await execShell(`document.getElementById('topSmartLabel').textContent`);
    assert.strictEqual(webClipLabel, '载入刚复制方案 →', `预期「载入刚复制方案 →」，实际: ${webClipLabel}`);
    assert.strictEqual(
      await execShell(`document.getElementById('btnTopHandoffTrigger')?.hidden`),
      true,
      '方案 A：顶部胶囊展开时应隐藏小交接图标'
    );

    // 验证 Web 视图下打开 confirmDialog 会自动隐藏 geminiView 且按 Esc 安全 resolve(false)
    await waitUntil(() => created.getGeminiViewVisible() === true, 'Web 视图常态 geminiView 应可见');
    await execShell(
      `(() => { window.__e2eDlgRes = 'pending'; window.VibeUI.confirmDialog('Web遮挡校验', '按ESC安全取消').then((v) => { window.__e2eDlgRes = v; }); })()`
    );
    await waitUntil(() => created.getGeminiViewVisible() === false, '打开弹窗时 geminiView 应自动隐藏防遮挡');
    await execShell(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitUntil(() => execShell(`window.__e2eDlgRes === false`), 'confirmDialog 按 Esc 必须 resolve(false) 而不是悬空');
    await waitUntil(() => created.getGeminiViewVisible() === true, '关闭弹窗后 geminiView 恢复可见');

    await execShell(`document.getElementById('cwPromptInput').value = ''`);
    await execShell(`document.getElementById('topSmartMain').click()`);
    await waitUntil(
      () =>
        execShell(
          `(() => { const ta = document.getElementById('cwPromptInput'); return ta && ta.value.includes('## 架构方案'); })()`
        ),
      '点击载入胶囊后应切回 code 并填入输入框'
    );
    assert.strictEqual(created.getActiveMainView(), 'code', '点击载入后视图应切到 code');
    const promptVal = await execShell(`document.getElementById('cwPromptInput').value`);
    assert.ok(!promptVal.includes('[object Promise]'), '输入框内容严禁出现 [object Promise]');
    assert.strictEqual(await execShell(`document.getElementById('topSmartPill').hidden`), true, '载入后应自动收起胶囊');
    assert.strictEqual(
      await execShell(`document.getElementById('btnTopHandoffTrigger')?.hidden`),
      false,
      '方案 A：胶囊收起后恢复顶部唯一交接图标按钮'
    );
    resultPayload.steps.push('S2_WEB_TO_CODE_CLIPBOARD_PLAN_OK');

    // 场景 3：真人点按编码工作台控件 + / 与 @ 菜单 + 点击右上角按钮导出 -> Gemini Web 闭环
    await execShell(`document.getElementById('cwPromptInput').value = ''`);
    await execShell(`document.getElementById('btnNewSession').click()`);
    await waitUntil(
      () => execShell(`Boolean(document.getElementById('btnCwWorkspacePicker') && document.querySelectorAll('.ss-item').length >= 1)`),
      '点击新建会话按钮生效'
    );

    // 点选工作区弹层 -> @demo
    await execShell(`document.getElementById('btnCwWorkspacePicker').click()`);
    const wsPicked = await waitUntil(
      () =>
        execShell(
          `(() => { const b = document.querySelector('#cwWorkspacePopover [data-ws-pick="demo"]'); if (!b) return false; b.click(); return true; })()`
        ),
      '工作区弹层点选 demo'
    );
    assert.strictEqual(wsPicked, true);
    await waitUntil(
      () => execShell(`(document.getElementById('topWorkspaceText')?.textContent || '').includes('demo-project')`),
      '顶栏项目胶囊联动显示 demo-project'
    );

    // 点开新版两级模型弹层：校验初始隐藏二级浮卡、绿√前置且列对齐、移出自动收起、就地改上下文、按模型记忆档位
    await execShell(`window.vibeShell.upsertCompatProvider({
      id: 'mockcompat',
      preset: 'deepseek',
      name: 'MockDeepSeek',
      baseUrl: ${JSON.stringify(`http://127.0.0.1:${mockPort}/v1`)},
      enabled: true,
      supportsReasoningEffort: true,
      contextLimit: 131072,
      models: ['deepseek-flash'],
      apiKey: 'sk-e2e-compat-mock',
    })`);
    await sleep(80);
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    const modelPopoverAudit = await waitUntil(
      () =>
        execShell(
          `(() => {
            const pop = document.getElementById('cwModelPopover');
            if (!pop || pop.hidden) return null;
            const items = Array.from(pop.querySelectorAll('[data-pick-model]'));
            if (items.length < 2) return null;
            const headTitle = pop.querySelector('.cw-model-head .cw-pop-title span')?.textContent.trim() || '';
            const footerBtn = document.getElementById('btnPopManageCompat');
            const subCard = document.getElementById('cwModelSubCard');
            const secToggle = document.getElementById('btnToggleSecondaryModels');
            const activeRow = pop.querySelector('.cw-pop-item.active');
            const checkSlot = activeRow ? activeRow.querySelector('.cw-pop-check-slot.cw-pop-check') : null;
            const nameEl = activeRow ? activeRow.querySelector('.cw-pop-name') : null;
            const checkBeforeName = Boolean(
              checkSlot &&
                nameEl &&
                checkSlot.textContent.trim() === '✓' &&
                checkSlot.getBoundingClientRect().right <= nameEl.getBoundingClientRect().left + 1
            );
            return {
              ids: items.map((el) => el.dataset.pickModel),
              headTitle,
              hasCustomInput: Boolean(document.getElementById('inpPopCustomModel') || document.getElementById('btnPopAddCustom')),
              subInitiallyHidden: Boolean(subCard && subCard.hidden === true),
              checkBeforeName,
              footerHeight: footerBtn ? Math.round(footerBtn.getBoundingClientRect().height) : 999,
              secExpanded: secToggle ? secToggle.getAttribute('aria-expanded') : null,
            };
          })()`
        ),
      '两级模型弹层展开并列出排序后的主力模型'
    );
    assert.ok(
      modelPopoverAudit.headTitle.startsWith('切换模型'),
      `模型弹层主标题应以「切换模型」开头，实际: ${modelPopoverAudit.headTitle}`
    );
    assert.strictEqual(modelPopoverAudit.hasCustomInput, false, '自定义 Gemini 模型入口必须已彻底隐藏');
    assert.strictEqual(modelPopoverAudit.subInitiallyHidden, true, '初始打开模型弹层时右侧二级浮卡必须默认隐藏');
    assert.strictEqual(modelPopoverAudit.checkBeforeName, true, '绿色 ✓ 必须位于模型名称左侧并占定宽槽位');
    assert.ok(modelPopoverAudit.footerHeight <= 42, `底部管理入口不得折行（实测高度 ${modelPopoverAudit.footerHeight}px）`);
    if (modelPopoverAudit.secExpanded !== null) {
      assert.strictEqual(modelPopoverAudit.secExpanded, 'false', '非主力/专项模型分组默认必须折叠');
    }
    const modelIds = modelPopoverAudit.ids;
    assert.strictEqual(modelIds[0], 'gemini-4-carbon', `首位应为 gemini-4-carbon，实际顺序: ${modelIds.join(', ')}`);
    assert.strictEqual(modelIds[1], 'gemini-4-neon', `次位应为 gemini-4-neon，实际顺序: ${modelIds.join(', ')}`);

    // 悬停 Neon（当前模型）与 Carbon（非当前模型）弹出二级浮卡，检查描述不重复、方向文案正确与官方固定标注；移出后自动隐藏
    await execShell(`(() => {
      const neonRow = document.querySelector('#cwModelPopover [data-pick-model="gemini-4-neon"]');
      neonRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    })()`);
    const neonSubInfo = await waitUntil(
      () =>
        execShell(`(() => {
          const sub = document.getElementById('cwModelSubCard');
          if (!sub || sub.hidden) return null;
          const title = sub.querySelector('.cw-sub-title')?.textContent.trim() || '';
          const desc = sub.querySelector('.cw-sub-desc')?.textContent.trim() || '';
          const hint = sub.querySelector('.cw-sub-hint')?.textContent.trim() || '';
          const ctxText = sub.querySelector('.cw-sub-ctx-val')?.textContent.trim() || '';
          const segs = Array.from(sub.querySelectorAll('.cw-think-seg')).map((b) => ({
            lv: b.dataset.thinkLv,
            text: b.textContent.trim(),
          }));
          if (!title.includes('Neon')) return null;
          return { title, desc, hint, ctxText, segs };
        })()`),
      '悬浮左列 Neon 行后右卡弹出并展示 Neon 详情'
    );
    assert.notStrictEqual(neonSubInfo.desc, neonSubInfo.title, '二级卡模型描述不得重复显示标题自身');
    assert.ok(neonSubInfo.hint.includes('当前已启用'), `当前已启用模型应展示当前已启用提示: ${neonSubInfo.hint}`);
    assert.ok(neonSubInfo.ctxText.includes('官方固定'), `Gemini 原生模型应标明官方固定上下文: ${neonSubInfo.ctxText}`);
    assert.strictEqual(neonSubInfo.segs.length, 5, 'Gemini 4 Neon 二级浮卡必须提供 5 档思考（含极致 XHIGH）');
    assert.ok(neonSubInfo.segs.some((s) => s.lv === 'max' && s.text === '极致'), 'Gemini 4 Neon 必须包含极致 (XHIGH) 档位');

    await execShell(`(() => {
      const carbonRow = document.querySelector('#cwModelPopover [data-pick-model="gemini-4-carbon"]');
      carbonRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    })()`);
    const carbonHint = await waitUntil(
      () =>
        execShell(`(() => {
          const sub = document.getElementById('cwModelSubCard');
          if (!sub || sub.hidden) return '';
          const title = sub.querySelector('.cw-sub-title')?.textContent.trim() || '';
          if (!title.includes('Carbon')) return '';
          return sub.querySelector('.cw-sub-hint')?.textContent.trim() || '';
        })()`),
      '悬浮左列非当前模型 Carbon 后右卡切为 Carbon 详情'
    );
    assert.ok(carbonHint.includes('上方档位') && !carbonHint.includes('以下档位'), `文案方向应指向上方档位: ${carbonHint}`);

    // 鼠标移出整个模型弹窗 -> 二级浮卡约 180ms 后应自动隐藏
    await execShell(`document.getElementById('cwModelPopover').dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))`);
    await waitUntil(
      () => execShell(`Boolean(document.getElementById('cwModelSubCard')?.hidden === true)`),
      '移出模型弹窗后二级浮卡必须自动消失'
    );

    // 点击左列切换到 Carbon 后，再悬停 Neon 点选「低」档位并校验记住与恢复
    await execShell(`document.querySelector('#cwModelPopover [data-pick-model="gemini-4-carbon"]').click()`);
    await waitUntil(
      () => execShell(`(document.getElementById('cwModelLabel')?.textContent || '').includes('Carbon')`),
      '切入 Gemini 4 Carbon'
    );
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    await waitUntil(() => execShell(`!document.getElementById('cwModelPopover').hidden`), '重新打开模型弹层准备切 Neon 低档位');

    // 再次悬停 Neon 点选「低」档位并校验记住、切到 carbon 后切回 neon 自动恢复「低」
    await execShell(`(() => {
      const neonRow = document.querySelector('#cwModelPopover [data-pick-model="gemini-4-neon"]');
      neonRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    })()`);
    await waitUntil(
      () =>
        execShell(
          `(() => { const s = document.getElementById('cwModelSubCard'); return Boolean(s && !s.hidden && (s.querySelector('.cw-sub-title')?.textContent || '').includes('Neon')); })()`
        ),
      '再次悬浮 Neon 后右卡重新弹出'
    );
    await execShell(`document.querySelector('#cwModelSubCard .cw-think-seg[data-think-lv="max"]').click()`);
    await waitUntil(
      () =>
        execShell(
          `(document.getElementById('cwModelLabel')?.textContent || '').includes('Neon') && (document.getElementById('cwModelThinkTag')?.textContent || '') === '极致'`
        ),
      '右卡点选 Gemini 4 Neon 极致档位后立即切换并记住 XHIGH 档位'
    );
    await execShell(`document.querySelector('#cwModelSubCard .cw-think-seg[data-think-lv="low"]').click()`);
    await waitUntil(
      () =>
        execShell(
          `(document.getElementById('cwModelLabel')?.textContent || '').includes('Neon') && (document.getElementById('cwModelThinkTag')?.textContent || '') === '低'`
        ),
      '右卡点选低档位后立即切换 Neon 并记住档位'
    );

    // 验证兼容渠道模型在二级卡内就地切换上下文上限并联动底栏进度环
    await execShell(`document.querySelector('#cwModelPopover [data-pick-model="compat:mockcompat:deepseek-flash"]').click()`);
    await waitUntil(
      () => execShell(`(document.getElementById('cwModelLabel')?.textContent || '').includes('deepseek-flash')`),
      '切入兼容渠道模型 deepseek-flash'
    );
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    await waitUntil(() => execShell(`!document.getElementById('cwModelPopover').hidden`), '切入兼容模型后重新打开模型弹窗');
    const scrolledToActive = await execShell(`(() => {
      const scrollEl = document.querySelector('#cwModelPopover .cw-model-scroll');
      const activeRow = scrollEl ? scrollEl.querySelector('.cw-pop-item.active') : null;
      if (!scrollEl || !activeRow) return null;
      const sRect = scrollEl.getBoundingClientRect();
      const aRect = activeRow.getBoundingClientRect();
      return {
        modelId: activeRow.dataset.pickModel || '',
        scrollable: scrollEl.scrollHeight > scrollEl.clientHeight,
        scrollTop: scrollEl.scrollTop,
        inViewport: aRect.top >= sRect.top - 2 && aRect.bottom <= sRect.bottom + 2,
      };
    })()`);
    assert.ok(scrolledToActive && scrolledToActive.modelId === 'compat:mockcompat:deepseek-flash', '重开弹窗须激活对应兼容模型行');
    assert.strictEqual(scrolledToActive.inViewport, true, '重开模型列表时必须自动滚动使当前已选模型落入可视区域内');
    if (scrolledToActive.scrollable) {
      assert.ok(scrolledToActive.scrollTop > 0, '重开模型列表后滚动条不应停在顶部 0px');
    }
    await execShell(`(() => {
      const dsRow = document.querySelector('#cwModelPopover [data-pick-model="compat:mockcompat:deepseek-flash"]');
      dsRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    })()`);
    await waitUntil(
      () => execShell(`Boolean(document.querySelector('#cwModelSubCard .cw-ctx-seg[data-sub-ctx-limit="262144"]'))`),
      '悬停兼容模型二级卡展示 6 档就地上下文芯片'
    );
    await execShell(`document.querySelector('#cwModelSubCard .cw-ctx-seg[data-sub-ctx-limit="262144"]').click()`);
    await waitUntil(
      () =>
        execShell(`(() => {
          const btn256 = document.querySelector('#cwModelSubCard .cw-ctx-seg[data-sub-ctx-limit="262144"]');
          const ctxStrong = document.querySelector('#cwModelSubCard .cw-sub-ctx-val strong')?.textContent.trim() || '';
          return Boolean(btn256 && btn256.classList.contains('active') && ctxStrong === '256K');
        })()`),
      '就地点击 256K 后二级卡读数与高亮即时更新'
    );
    if (scrolledToActive.scrollable) {
      const topAfterRedraw = await execShell(`document.querySelector('#cwModelPopover .cw-model-scroll')?.scrollTop || 0`);
      assert.ok(topAfterRedraw > 0, `重绘后模型列表不应跳回顶部，实际 scrollTop=${topAfterRedraw}`);
    }
    await execShell(`document.getElementById('cwModelPopover').querySelector('[data-pick-model="gemini-4-carbon"]').click()`);
    await waitUntil(
      () => execShell(`(document.getElementById('cwModelLabel')?.textContent || '').includes('Carbon')`),
      '点击左列切换回 Gemini 4 Carbon'
    );
    await execShell(`window.vibeShell.deleteCompatProvider('mockcompat')`);
    await sleep(60);

    // 重新打开弹窗并点左列 neon 行验证自动恢复刚记住的「低」档位，最后切回 carbon 验证
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    await waitUntil(() => execShell(`!document.getElementById('cwModelPopover').hidden`), '再次打开模型弹层');
    await execShell(`document.querySelector('#cwModelPopover [data-pick-model="gemini-4-neon"]').click()`);
    await waitUntil(
      () =>
        execShell(
          `(document.getElementById('cwModelLabel')?.textContent || '').includes('Neon') && (document.getElementById('cwModelThinkTag')?.textContent || '') === '低'`
        ),
      '从其他模型切回 Neon 时自动恢复其记忆档位「低」'
    );
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    await waitUntil(() => execShell(`!document.getElementById('cwModelPopover').hidden`), '第三次打开模型弹层');
    await execShell(`document.querySelector('#cwModelPopover [data-pick-model="gemini-4-carbon"]').click()`);
    await waitUntil(
      () => execShell(`(document.getElementById('cwModelLabel')?.textContent || '').includes('Carbon')`),
      '底部模型标签更新为 Gemini 4 Carbon'
    );

    // 验证统一 A / B 类底栏弹框：固定头不遮挡、通栏底栏、标准齿轮 SVG 与 14px 左边缘垂直对齐
    await execShell(`document.getElementById('btnCwWorkspacePicker').click()`);
    const wsPopAudit = await waitUntil(
      () =>
        execShell(`(() => {
          const pop = document.getElementById('cwWorkspacePopover');
          if (!pop || pop.hidden) return null;
          const head = pop.querySelector('.cw-ws-head');
          const list = pop.querySelector('.cw-ws-list');
          const footer = pop.querySelector('.cw-pop-footer');
          const pickName = pop.querySelector('.cw-ws-name');
          const footerSvg = pop.querySelector('.cw-pop-footer-title svg');
          if (!head || !list || !footer || !pickName || !footerSvg) return null;
          const hRect = head.getBoundingClientRect();
          const lRect = list.getBoundingClientRect();
          const nRect = pickName.getBoundingClientRect();
          const fRect = footerSvg.getBoundingClientRect();
          return {
            noOverlap: hRect.bottom <= lRect.top + 1,
            alignDiff: Math.abs(nRect.left - fRect.left),
          };
        })()`),
      '工作区弹框采用独立固定搜索头、通栏底栏与 14px 垂直左对齐'
    );
    assert.strictEqual(wsPopAudit.noOverlap, true, '搜索头绝不可与首行项目发生重叠截断');
    assert.ok(wsPopAudit.alignDiff <= 2, `工作区名与底栏图标左边缘应对齐，偏差=${wsPopAudit.alignDiff}`);
    await execShell(`document.body.click()`);

    await execShell(`document.getElementById('btnCwContextMeter').click()`);
    const ctxPopAudit = await waitUntil(
      () =>
        execShell(`(() => {
          const pop = document.getElementById('cwContextPopover');
          if (!pop || pop.hidden) return null;
          const bar = pop.querySelector('.cw-meter-bar .cw-meter-fill');
          const footer = pop.querySelector('.cw-pop-footer');
          const label = pop.querySelector('.cw-meter-label');
          const b1 = document.getElementById('btnPopCompactInPlace');
          const b2 = document.getElementById('btnPopCompressNew');
          const iconSvg = b1 ? b1.querySelector('svg') : null;
          if (!bar || !footer || !label || !b1 || !b2 || !iconSvg) return null;
          const lRect = label.getBoundingClientRect();
          const iRect = iconSvg.getBoundingClientRect();
          return {
            hasLightAction1: b1.classList.contains('cw-pop-footer-btn'),
            hasLightAction2: b2.classList.contains('cw-pop-footer-btn'),
            hasBadge: Boolean(pop.querySelector('.cw-pop-badge')),
            alignDiff: Math.abs(lRect.left - iRect.left),
          };
        })()`),
      '上下文占用意弹框呈现极细进度条、通栏底栏与 14px 对齐'
    );
    assert.strictEqual(ctxPopAudit.hasLightAction1 && ctxPopAudit.hasLightAction2 && ctxPopAudit.hasBadge, true);
    assert.ok(ctxPopAudit.alignDiff <= 2, `上下文指标与底栏图标左边缘应对齐，偏差=${ctxPopAudit.alignDiff}`);

    await execShell(`document.getElementById('btnCwQuotaMeter').click()`);
    const quotaPopAudit = await waitUntil(
      () =>
        execShell(`(() => {
          const pop = document.getElementById('cwQuotaPopover');
          if (!pop || pop.hidden) return null;
          const btn = document.getElementById('btnPopOpenModelSettings');
          const footer = pop.querySelector('.cw-pop-footer');
          const bar = pop.querySelector('.cw-meter-bar .cw-meter-fill');
          const label = pop.querySelector('.cw-meter-label');
          const gearSvg = btn ? btn.querySelector('svg') : null;
          if (!btn || !footer || !bar || !label || !gearSvg) return null;
          const lRect = label.getBoundingClientRect();
          const gRect = gearSvg.getBoundingClientRect();
          return {
            hasLightBtn: btn.classList.contains('cw-pop-footer-btn'),
            hasBadge: Boolean(pop.querySelector('.cw-pop-badge')),
            hasStandardGear: gearSvg.getAttribute('viewBox') === '0 0 24 24',
            alignDiff: Math.abs(lRect.left - gRect.left),
          };
        })()`),
      '预算概览弹框呈现极细进度条、通栏底栏、标准齿轮 SVG 与 14px 对齐'
    );
    assert.strictEqual(quotaPopAudit.hasLightBtn && quotaPopAudit.hasBadge && quotaPopAudit.hasStandardGear, true);
    assert.ok(quotaPopAudit.alignDiff <= 2, `预算指标与底栏图标左边缘应对齐，偏差=${quotaPopAudit.alignDiff}`);
    // 关闭顶部 Toast 不得冒泡误关已打开的输入栏浮层
    await execShell(`(() => { window.VibeUI.showToast('防止误关弹框探针'); const b = document.querySelector('#toastStack .vibe-toast-close'); if (b) b.click(); })()`);
    assert.strictEqual(await execShell(`document.getElementById('cwQuotaPopover').hidden`), false, '点击 Toast 关闭按钮不得误关正在打开的弹框');
    // 已打开 B 类预算弹框时触发校准/quota-updated 必须实时刷新弹框内容
    await execShell(`window.vibeShell.calibrateApiUsage(7.77)`);
    await waitUntil(
      () => execShell(`(document.getElementById('cwQuotaPopover')?.textContent || '').includes('$7.77')`),
      '已打开预算弹框接收到 quota-updated 时应实时刷新显示金额'
    );
    await execShell(`window.vibeShell.calibrateApiUsage(0)`);
    await execShell(`document.body.click()`);

    // 点开权限弹层验证通栏底栏白名单，并切到仅只读再切回每次确认，验证顶栏联动
    await execShell(`document.getElementById('btnCwPermPicker').click()`);
    const permFootOk = await waitUntil(
      () => execShell(`Boolean(document.querySelector('#cwPermPopover .cw-pop-footer #btnCwAllowlistManage'))`),
      '权限弹层白名单入口收进通栏底栏'
    );
    assert.strictEqual(permFootOk, true);
    await waitUntil(
      () => execShell(`(() => { const b = document.querySelector('#cwPermPopover [data-pick-perm="read_only"]'); if (!b) return false; b.click(); return true; })()`),
      '切到仅只读'
    );
    await waitUntil(() => execShell(`document.getElementById('topModeText')?.textContent === '仅只读'`), '顶栏权限显示仅只读');
    await execShell(`document.getElementById('btnCwPermPicker').click()`);
    await waitUntil(
      () => execShell(`(() => { const b = document.querySelector('#cwPermPopover [data-pick-perm="safe"]'); if (!b) return false; b.click(); return true; })()`),
      '切回每次确认'
    );
    await waitUntil(() => execShell(`document.getElementById('topModeText')?.textContent === '每次确认'`), '顶栏权限恢复每次确认');

    // 验证手敲 /plan 和 /code 回车后同步刷新顶栏状态岛
    await execShell(
      `(() => {
        const ta = document.getElementById('cwPromptInput');
        ta.value = '/plan';
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`
    );
    await waitUntil(() => execShell(`document.getElementById('topModeText')?.textContent === '仅只读'`), '手敲 /plan 同步更新顶栏权限为仅只读');
    await execShell(
      `(() => {
        const ta = document.getElementById('cwPromptInput');
        ta.value = '/code';
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`
    );
    await waitUntil(() => execShell(`document.getElementById('topModeText')?.textContent === '每次确认'`), '手敲 /code 同步恢复顶栏权限为每次确认');

    // 验证跨会话草稿严格隔离
    await execShell(
      `(() => {
        const ta = document.getElementById('cwPromptInput');
        ta.value = 'DRAFT_SESSION_A_KEEP_888';
      })()`
    );
    const prevSessId = await execShell(`document.querySelector('.ss-item.active')?.dataset.ssId || ''`);
    await execShell(`document.getElementById('btnNewSession').click()`);
    await waitUntil(
      () => execShell(`(() => { const act = document.querySelector('.ss-item.active')?.dataset.ssId || ''; return act && act !== ${JSON.stringify(prevSessId)}; })()`),
      '新建第二个会话检验草稿隔离'
    );
    assert.strictEqual(await execShell(`document.getElementById('cwPromptInput').value`), '', '新会话不得残留上一会话草稿');
    await execShell(`document.querySelector(${JSON.stringify(`.ss-item[data-ss-id="${prevSessId}"]`)})?.click()`);
    await waitUntil(
      () => execShell(`(document.getElementById('cwPromptInput')?.value || '') === 'DRAFT_SESSION_A_KEEP_888'`),
      '切回原会话应无损恢复之前草稿'
    );
    await execShell(`document.getElementById('cwPromptInput').value = ''`);

    // 验证输入框 / 技能补全与 @ 文件引用补全
    await execShell(
      `(() => {
        const ta = document.getElementById('cwPromptInput');
        ta.focus();
        ta.value = '/';
        ta.setSelectionRange(1, 1);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`
    );
    const slashText = await waitUntil(
      () =>
        execShell(
          `(() => { const p = document.getElementById('cwSlashPopover'); return p && !p.hidden ? p.textContent : ''; })()`
        ),
      '/ 斜杠补全菜单弹出'
    );
    assert.ok(slashText.includes('demo-sk') && slashText.includes('/handoff'), `斜杠菜单应含项目技能与内置指令: ${slashText}`);

    await execShell(
      `(() => {
        const ta = document.getElementById('cwPromptInput');
        ta.value = '@';
        ta.setSelectionRange(1, 1);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`
    );
    const atText = await waitUntil(
      () =>
        execShell(
          `(() => { const p = document.getElementById('cwAtPopover'); return p && !p.hidden && p.textContent.includes('index.html') ? p.textContent : ''; })()`
        ),
      '@ 文件引用补全菜单弹出并列出 index.html'
    );
    assert.ok(atText.includes('index.html'));
    await execShell(
      `(() => {
        const ta = document.getElementById('cwPromptInput');
        ta.value = '';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`
    );

    // 真人点击对话区右上角 ↑ 按钮导出交接单
    const handoffFilePath = path.join(demoWs, '.agent-handoff', 'HANDOFF.md');
    if (fs.existsSync(handoffFilePath)) fs.unlinkSync(handoffFilePath);
    await execShell(`document.getElementById('btnCwExportHandoff').click()`);
    await waitUntil(() => fs.existsSync(handoffFilePath), '点击 ↑ 导出交接单落盘 HANDOFF.md');
    await sleep(160);
    assert.strictEqual(await execShell(`document.getElementById('topSmartPill').hidden`), true, '导出后在 code 视图不得自己打扰自己');

    await execShell(`document.getElementById('btnRailWeb').click()`);
    await waitUntil(() => created.getActiveMainView() === 'web', '导出后切到 web 视图');
    const exportedPillLabel = await waitUntil(
      () =>
        execShell(
          `(() => { const p = document.getElementById('topSmartPill'); const l = document.getElementById('topSmartLabel'); return p && !p.hidden && l ? l.textContent : ''; })()`
        ),
      'web 视图应亮起刚导出交接单胶囊'
    );
    assert.strictEqual(exportedPillLabel, '@demo 刚导出交接单 · 复制文件', `实际: ${exportedPillLabel}`);

    await execShell(`document.getElementById('topSmartMain').click()`);
    const guidedLabel = await waitUntil(
      () =>
        execShell(
          `(() => { const l = document.getElementById('topSmartLabel'); return l && l.textContent.includes('已复制文件') ? l.textContent : ''; })()`
        ),
      '点击后应显示已复制文件引导'
    );
    assert.ok(guidedLabel.includes('已复制文件'));
    assert.strictEqual(created.getActiveMainView(), 'web', '点击复制交接单文件后必须停留在 web 视图，绝不能切回 code');

    const copyTextRes = await execShell(
      `window.vibeShell.copyHandoffTextToClipboard(${JSON.stringify(handoffFilePath)}, 'demo')`
    );
    assert.ok(copyTextRes && copyTextRes.ok === true, '改复制交接单全文应成功');
    const clipFullText = String((await Promise.resolve(clipboard.readText())) || '');
    assert.ok(clipFullText.includes('以下是项目「demo」的跨端交接单'));

    await execShell(`document.getElementById('topSmartClose').click()`);
    await sleep(80);
    await created.detectClipboardPlan(true, true);
    await sleep(120);
    assert.strictEqual(await execShell(`document.getElementById('topSmartPill').hidden`), true, '内部全文去重防误弹');
    resultPayload.steps.push('S3_CODE_WORKBENCH_UI_AND_EXPORT_TO_WEB_OK');

    // 场景 4：外部工具写入新 HANDOFF.md + TASKS.md -> 双视图自适应 & 真人点击胶囊一键导入新会话
    const extNow = new Date(Date.now() + 5000);
    fs.writeFileSync(
      path.join(demoWs, '.agent-handoff', 'TASKS.md'),
      '- [x] 前端原型\n- [ ] UI_E2E_TASK_901 对接真实窗口\n',
      'utf8'
    );
    fs.writeFileSync(
      handoffFilePath,
      '# 外部工具新更新交接单\n\n- **状态**：UI_HANDOFF_MARKER_404 外部 Agent 已推进下一阶段\n',
      'utf8'
    );
    fs.utimesSync(handoffFilePath, extNow, extNow);
    await created.mcpIpcHub.checkWorkspaceHandoffsForWeb();
    const extWebLabel = await waitUntil(
      () =>
        execShell(
          `(() => { const p = document.getElementById('topSmartPill'); const l = document.getElementById('topSmartLabel'); return p && !p.hidden && l && l.textContent.includes('新交接单') ? l.textContent : ''; })()`
        ),
      '外部更新 HANDOFF.md 后 web 视图亮起新交接单胶囊'
    );
    assert.strictEqual(extWebLabel, '@demo 新交接单 · 复制文件');

    await execShell(`document.getElementById('btnRailCode').click()`);
    await waitUntil(() => created.getActiveMainView() === 'code', '切回 code 视图');
    const extCodeLabel = await waitUntil(
      () =>
        execShell(
          `(() => { const p = document.getElementById('topSmartPill'); const l = document.getElementById('topSmartLabel'); return p && !p.hidden && l && l.textContent.includes('导入新会话') ? l.textContent : ''; })()`
        ),
      'code 视图自适应切换为导入新会话'
    );
    assert.strictEqual(extCodeLabel, '@demo 新交接单 · 导入新会话');

    // 在空白新会话真人点击切好权限与模型，再通过顶栏胶囊导入交接单，确认直接复用该空白会话且保留已选模型与权限
    const beforeBlankSid = await execShell(`document.querySelector('.ss-item.active')?.dataset.ssId || ''`);
    await execShell(`document.getElementById('btnNewSession').click()`);
    const blankPrefSid = await waitUntil(
      () => execShell(`(() => {
        const act = document.querySelector('.ss-item.active');
        const sid = act ? act.dataset.ssId : '';
        return sid && sid !== ${JSON.stringify(beforeBlankSid)} && document.querySelectorAll('#cwMessages .cw-msg').length === 0 ? sid : '';
      })()`),
      '新建空白会话准备检验顶栏导入复用'
    );
    await execShell(`document.getElementById('btnCwPermPicker').click()`);
    await waitUntil(
      () => execShell(`(() => { const b = document.querySelector('#cwPermPopover [data-pick-perm="turbo"]'); if (!b) return false; b.click(); return true; })()`),
      '空白会话点击切到自动执行权限'
    );
    await waitUntil(() => execShell(`document.getElementById('topModeText')?.textContent === '自动执行'`), '空白会话切换为自动执行权限');
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    await waitUntil(
      () => execShell(`(() => { const m = document.querySelector('#cwModelPopover [data-pick-model="gemini-4-carbon"]'); if (!m) return false; m.click(); return true; })()`),
      '空白会话点击切到 Gemini 4 Carbon 模型'
    );
    await waitUntil(() => execShell(`(document.getElementById('cwModelLabel')?.textContent || '').includes('Carbon')`), '空白会话显示 Carbon 模型');

    // 真人点击顶栏胶囊 -> 直接复用空白会话、渲染交接单卡片并预填极简接棒指令
    await execShell(`document.getElementById('topSmartMain').click()`);
    const importedCardCheck = await waitUntil(
      () =>
        execShell(
          `(() => {
            const card = document.querySelector('.cw-handoff-card');
            const ta = document.getElementById('cwPromptInput');
            const activeSid = document.querySelector('.ss-item.active')?.dataset.ssId || '';
            const permText = document.getElementById('cwPermLabel')?.textContent?.trim() || '';
            const modelText = document.getElementById('cwModelLabel')?.textContent?.trim() || '';
            if (!card || !ta) return null;
            if (!card.textContent.includes('UI_HANDOFF_MARKER_404')) return null;
            return { cardText: card.textContent, prompt: ta.value, activeSid, permText, modelText };
          })()`
        ),
      '点击导入新会话胶囊后渲染交接单卡片并预填只读口令'
    );
    assert.strictEqual(importedCardCheck.activeSid, blankPrefSid, '顶栏导入交接单遇到空白会话应直接复用而不新开多余空会话');
    assert.strictEqual(importedCardCheck.permText, '自动执行', '复用空白会话导入交接单后必须保留原选权限');
    assert.ok(importedCardCheck.modelText.includes('Carbon'), `复用空白会话导入交接单后必须保留原选模型，实际: ${importedCardCheck.modelText}`);
    assert.ok(importedCardCheck.cardText.includes('UI_HANDOFF_MARKER_404'));
    assert.ok(
      importedCardCheck.prompt.startsWith('读 AGENTS.md 和交接单，先汇报等我指令') &&
        importedCardCheck.prompt.includes('先只读核对 git status'),
      `预填口令不符合只读接棒要求: ${importedCardCheck.prompt}`
    );
    const handoffGeom = await execShell(`(() => {
      const card = document.querySelector('.cw-handoff-card');
      const hint = document.querySelector('.cw-handoff-ready-hint');
      const sum = document.querySelector('.cw-handoff-summary');
      const vw = window.innerWidth;
      if (!card || !hint || !sum) return { ok: false, reason: 'missing_elements' };
      const snap = () => {
        const cr = card.getBoundingClientRect();
        const hr = hint.getBoundingClientRect();
        return {
          open: Boolean(card.open),
          cardRect: { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom },
          hintRect: { left: hr.left, right: hr.right, top: hr.top, bottom: hr.bottom },
          stacked: hr.top >= cr.bottom - 1,
          withinViewport: cr.right <= vw - 4 && hr.right <= vw - 4,
          vw,
        };
      };
      const collapsed = snap();
      sum.click();
      const expanded = snap();
      sum.click();
      return { ok: true, collapsed, expanded };
    })()`);
    assert.ok(
      handoffGeom.ok &&
        handoffGeom.collapsed.stacked &&
        handoffGeom.collapsed.withinViewport &&
        handoffGeom.expanded.open &&
        handoffGeom.expanded.stacked &&
        handoffGeom.expanded.withinViewport,
      `交接单卡片折叠/展开态与底部提示条必须纵向堆叠且不右溢出: ${JSON.stringify(handoffGeom)}`
    );
    resultPayload.steps.push('S4_EXTERNAL_HANDOFF_UI_IMPORT_OK');

    // 场景 5：右侧工作台四页签真人点击（展开 → 文件浏览预览 → 预览页面控制台捕获 → 备份 → 收起）
    await execShell(`document.getElementById('btnToggleDrawer').click()`);
    await waitUntil(
      () => execShell(`!document.getElementById('inspectorDrawer').classList.contains('collapsed')`),
      '展开右侧工作台'
    );
    await sleep(100);
    const barNoOverlap = await execShell(`(() => {
      const m = document.getElementById('btnCwModelPicker')?.getBoundingClientRect();
      const c = document.getElementById('btnCwContextMeter')?.getBoundingClientRect();
      const w = document.getElementById('btnCwWorkspacePicker')?.getBoundingClientRect();
      if (!m || !c || !w) return { ok: false, reason: 'missing_bar_controls' };
      const sameRowClear = m.right <= c.left - 1;
      const wrappedClean = c.top >= m.bottom - 1;
      return { ok: (sameRowClear || wrappedClean) && w.width >= 72, sameRowClear, wrappedClean, m, c, wsWidth: w.width };
    })()`);
    assert.ok(
      barNoOverlap.ok,
      `右抽屉展开时输入底栏不得碰撞重叠或压扁项目选择器: ${JSON.stringify(barNoOverlap)}`
    );
    await execShell(`document.getElementById('btnCwModelPicker').click()`);
    const drawerModelPopOk = await waitUntil(
      () =>
        execShell(`(() => {
          const cw = document.getElementById('codeWorkbench');
          const pop = document.getElementById('cwModelPopover');
          const card = pop ? pop.querySelector('.cw-model-main-card') : null;
          if (!cw || !pop || pop.hidden || !card) return null;
          const cwStyle = getComputedStyle(cw);
          const cr = card.getBoundingClientRect();
          return {
            overflow: cwStyle.overflow,
            cwZ: Number(cwStyle.zIndex) || 0,
            within: cr.right <= window.innerWidth + 2 && cr.width >= 280,
          };
        })()`),
      '右抽屉展开时模型弹框必须完整浮出不被工作区裁切或遮挡'
    );
    assert.strictEqual(drawerModelPopOk.overflow, 'visible');
    assert.ok(drawerModelPopOk.cwZ >= 65 && drawerModelPopOk.within, JSON.stringify(drawerModelPopOk));
    await execShell(`document.body.click()`);
    await execShell(`document.querySelector('.drawer-tab[data-tab="files"]').click()`);
    const emptyHintBeforeClick = await waitUntil(
      () => execShell(`document.getElementById('filePreviewPane')?.textContent || ''`),
      '读取文件预览区初始空态提示'
    );
    assert.ok(
      emptyHintBeforeClick.includes('上方文件') && !emptyHintBeforeClick.includes('左侧文件'),
      `空态提示应指向「上方文件」而非「左侧文件」: ${emptyHintBeforeClick}`
    );

    const clickedFile = await waitUntil(
      () =>
        execShell(
          `(() => { const f = document.querySelector('#fileTreeContainer .fe-node.file[data-file-rel="app.js"]'); if (!f) return false; f.click(); return true; })()`
        ),
      '文件树加载并点击 app.js'
    );
    assert.strictEqual(clickedFile, true);
    await waitUntil(
      () => execShell(`(document.getElementById('filePreviewPane')?.textContent || '').includes('demo-app')`),
      '文件预览区展示 app.js 源码'
    );

    // 验证过滤文件后点击预览，搜索结果不会消失且预览正常刷新
    await execShell(
      `(() => {
        const inp = document.getElementById('fileTreeFilter');
        inp.value = 'app';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`
    );
    const filteredAppBtn = await waitUntil(
      () =>
        execShell(
          `(() => {
            const nodes = Array.from(document.querySelectorAll('#fileTreeContainer .fe-node.file'));
            return nodes.length === 1 && nodes[0].dataset.fileRel === 'app.js';
          })()`
        ),
      '过滤框输入 app 筛选出唯一 app.js 结果'
    );
    assert.strictEqual(filteredAppBtn, true);
    await execShell(`document.querySelector('#fileTreeContainer .fe-node.file[data-file-rel="app.js"]')?.click()`);
    const searchKeptAfterClick = await waitUntil(
      () =>
        execShell(
          `(() => {
            const inp = document.getElementById('fileTreeFilter');
            const nodes = document.querySelectorAll('#fileTreeContainer .fe-node');
            const prevText = document.getElementById('filePreviewPane')?.textContent || '';
            return inp && inp.value === 'app' && nodes.length === 1 && prevText.includes('demo-app');
          })()`
        ),
      '点击搜索结果预览后搜索框与筛选结果保持不变'
    );
    assert.strictEqual(searchKeptAfterClick, true);
    await execShell(
      `(() => {
        const inp = document.getElementById('fileTreeFilter');
        inp.value = '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`
    );
    await waitUntil(
      () => execShell(`document.querySelectorAll('#fileTreeContainer .fe-node').length > 1`),
      '清空过滤词恢复完整目录树'
    );
    const iconAndToggleOk = await execShell(
      `(() => {
        const hasSvgIcon = Boolean(document.querySelector('#fileTreeContainer .fe-node .fe-ico'));
        const toggleBtn = document.getElementById('btnToggleHiddenFiles');
        const beforeHasDot = Array.from(document.querySelectorAll('#fileTreeContainer .fe-node .fe-name')).some((el) => el.textContent.trim() === '.agent-handoff');
        toggleBtn.click();
        const afterHideDot = Array.from(document.querySelectorAll('#fileTreeContainer .fe-node .fe-name')).some((el) => el.textContent.trim() === '.agent-handoff');
        toggleBtn.click();
        const afterRestoreDot = Array.from(document.querySelectorAll('#fileTreeContainer .fe-node .fe-name')).some((el) => el.textContent.trim() === '.agent-handoff');
        return { ok: hasSvgIcon && beforeHasDot && !afterHideDot && afterRestoreDot, hasSvgIcon, beforeHasDot, afterHideDot, afterRestoreDot };
      })()`
    );
    assert.ok(iconAndToggleOk && iconAndToggleOk.ok, `文件树图标与点项开关异常: ${JSON.stringify(iconAndToggleOk)}`);

    await execShell(`document.querySelector('.drawer-tab[data-tab="preview"]').click()`);
    await execShell(
      `(() => {
        const inp = document.getElementById('pvUrlInput');
        inp.value = ${JSON.stringify(mockPreviewUrl)};
        document.getElementById('btnPvGo').click();
      })()`
    );
    await waitUntil(
      () =>
        execShell(
          `(() => { const c = document.getElementById('pvConsoleCount'); return c && !c.hidden && Number(c.textContent) >= 1; })()`
        ),
      '预览页签经回环代理加载并捕获 iframe console 角标计数'
    );
    await execShell(`document.getElementById('btnPvConsoleToggle').click()`);
    const pvConsoleText = await waitUntil(
      () =>
        execShell(
          `(() => { const b = document.getElementById('pvConsoleBody'); return b && !b.hidden && b.textContent.includes('PREVIEW_IFRAME_OK') ? b.textContent : ''; })()`
        ),
      '点击展开页面控制台展示 PREVIEW_IFRAME_OK'
    );
    assert.ok(pvConsoleText.includes('PREVIEW_IFRAME_OK'));

    await execShell(`document.querySelector('.drawer-tab[data-tab="timeline"]').click()`);
    await waitUntil(
      () => execShell(`(document.getElementById('cpCurrentWsLabel')?.textContent || '').includes('demo')`),
      '备份页签绑定当前会话项目'
    );
    await execShell(`document.getElementById('btnCloseRightDrawer').click()`);
    await waitUntil(
      () => execShell(`document.getElementById('inspectorDrawer').classList.contains('collapsed')`),
      '关闭右侧工作台'
    );
    const drawerHiddenStyle = await execShell(`(() => {
      const st = getComputedStyle(document.getElementById('inspectorDrawer'));
      return { visibility: st.visibility, pointerEvents: st.pointerEvents };
    })()`);
    assert.strictEqual(drawerHiddenStyle.visibility, 'hidden', `收起态右侧抽屉应不可见: ${JSON.stringify(drawerHiddenStyle)}`);
    assert.strictEqual(drawerHiddenStyle.pointerEvents, 'none', `收起态右侧抽屉应禁用指针交互: ${JSON.stringify(drawerHiddenStyle)}`);
    resultPayload.steps.push('S5_RIGHT_DRAWER_TABS_AND_PREVIEW_OK');

    // 场景 6：设置中心全部 5 个一级页面 + 子页签 + 弹窗真人点击巡检
    await execShell(`document.getElementById('btnRailSettings').click()`);
    const sideCreditText = await waitUntil(
      () =>
        execShell(
          `(() => { const sc = document.getElementById('studioCenter'); const cr = document.getElementById('scSideCredit'); return sc && !sc.hidden && cr ? cr.textContent : ''; })()`
        ),
      '打开设置中心（未配 Key 时智能落地账号与模型）'
    );
    assert.ok(sideCreditText.includes('Author') && sideCreditText.includes('MOX'), `侧栏应含作者署名: ${sideCreditText}`);

    // 6.1 显式点击切入「通用设置」
    await execShell(`document.querySelector('.sc-nav-item[data-sc-page="general"]').click()`);
    const genOk = await waitUntil(
      () =>
        execShell(
          `(() => { const m = document.getElementById('studioMain')?.textContent || ''; return m.includes('编码执行与安全默认项') && m.includes('作者：MOX'); })()`
        ),
      '通用设置渲染编码执行与安全默认项及作者信息'
    );
    assert.strictEqual(genOk, true);

    // 6.2 账号与模型
    await execShell(`document.querySelector('.sc-nav-item[data-sc-page="models"]').click()`);
    const modelsOrderOk = await waitUntil(
      () =>
        execShell(
          `(() => {
            const h2s = Array.from(document.querySelectorAll('#studioMain .sc-card h2')).map((x) => x.textContent.trim());
            const sel = document.getElementById('scDefaultApiModel');
            if (!sel || h2s.length < 3) return false;
            return h2s[0].includes('Gemini Web') && h2s[1].includes('Gemini API') && h2s[2].includes('网络代理');
          })()`
        ),
      '账号与模型卡片顺序为先 Gemini Web 再 Gemini API'
    );
    assert.strictEqual(modelsOrderOk, true);
    await execShell(`document.querySelector('#studioMain .sc-chip[data-sc-preset="unlimited"]').click()`);
    await waitUntil(
      () => execShell(`!document.getElementById('scBudgetCustomRow') && document.getElementById('studioMain').textContent.includes('当前不设预算上限')`),
      '选中不限预算时隐藏限额输入框'
    );
    await execShell(`document.getElementById('scCalibrateUsageBtn').click()`);
    const unlimitedCalibHint = await waitUntil(
      () =>
        execShell(`(() => {
          const inp = document.getElementById('mCalibrateUsdInput');
          if (!inp) return '';
          return inp.parentElement ? inp.parentElement.textContent : '';
        })()`),
      '不限预算模式点击校准打开弹窗'
    );
    assert.ok(!unlimitedCalibHint.includes('护栏'), `不限预算模式校准弹窗不应出现护栏误导文案，实际=${unlimitedCalibHint}`);
    await execShell(`document.getElementById('mCalibrateCancel').click()`);
    await waitUntil(() => execShell(`!document.getElementById('mCalibrateUsdInput')`), '关闭不限预算模式校准弹窗');
    await execShell(`document.querySelector('#studioMain .sc-chip[data-sc-preset="ultra5"]').click()`);
    await waitUntil(() => execShell(`document.getElementById('scBudgetMax')?.value === '40' && document.getElementById('scBudgetWarn')?.value === '32'`), '选中 Ultra 5x ($40) 自动设定 $32/$40 护栏');
    const usageRowHeight = await execShell(`document.getElementById('scCalibrateUsageBtn')?.closest('.kv-row')?.getBoundingClientRect().height || 999`);
    assert.ok(usageRowHeight <= 52, `本月预估消耗行应压矮呈单行紧凑高度，实际 ${usageRowHeight}px`);
    await execShell(`document.querySelector('#studioMain .sc-chip[data-sc-preset="pro"]').click()`);
    await waitUntil(() => execShell(`Boolean(document.getElementById('scBudgetCustomRow') && document.getElementById('scBudgetHardStop')?.checked && document.getElementById('scBudgetMax')?.value === '10')`), '切回 Pro 档恢复预算护栏行并自动恢复达上限拦截开关');

    // 验证图 1 面板修复项：即时切换达上限开关、warn>max 校验拦截、校准已用金额、默认思考深度双向同步并影响新建会话
    await execShell(`document.getElementById('scBudgetHardStop').click()`);
    await waitUntil(
      () => execShell(`window.vibeShell.codeBootstrap().then((b) => Boolean(b && b.config && b.config.apiHardStop === false))`),
      '拨动达上限开关无需点保存预算即实时落盘为 false'
    );
    await execShell(`document.getElementById('scBudgetHardStop').click()`);
    await waitUntil(
      () => execShell(`window.vibeShell.codeBootstrap().then((b) => Boolean(b && b.config && b.config.apiHardStop === true))`),
      '再次拨动达上限开关实时恢复为 true'
    );
    await execShell(`(() => {
      const w = document.getElementById('scBudgetWarn');
      const m = document.getElementById('scBudgetMax');
      w.value = '25';
      m.value = '10';
      document.getElementById('scSaveBudget').click();
    })()`);
    await sleep(120);
    const budgetAfterBad = await execShell(`window.vibeShell.codeBootstrap().then((b) => b && b.config && { w: b.config.apiWarnUsd, m: b.config.apiMonthBudgetUsd })`);
    assert.strictEqual(budgetAfterBad.m, 10, 'warn > max 时绝不能保存非法预算');
    assert.strictEqual(budgetAfterBad.w, 8, 'warn > max 时提醒阈值应保持原值 8');

    await execShell(`document.getElementById('scCalibrateUsageBtn').click()`);
    await waitUntil(() => execShell(`Boolean(document.getElementById('mCalibrateUsdInput'))`), '打开校准本月已用金额弹窗');
    await execShell(`(() => {
      const inp = document.getElementById('mCalibrateUsdInput');
      inp.value = '12.34';
      document.getElementById('mCalibrateConfirm').click();
    })()`);
    await waitUntil(
      () => execShell(`(document.getElementById('studioMain')?.textContent || '').includes('$12.34')`),
      '校准金额确认后即时刷新账号与模型页读数'
    );
    await execShell(`window.vibeShell.calibrateApiUsage(0)`);
    await waitUntil(
      () => execShell(`window.vibeShell.codeBootstrap().then((b) => Number(b?.quota?.apiMonthUsd || 0) === 0)`),
      '测试完毕将校准金额归零'
    );

    await execShell(`(() => {
      const sel = document.getElementById('scDefaultApiModel');
      sel.value = 'gemini-4-neon';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitUntil(() => execShell(`document.querySelectorAll('#studioMain .sc-chip[data-sc-think]').length === 5`), 'Gemini 4 默认模型展示 5 档思考深度');
    await execShell(`document.querySelector('#studioMain .sc-chip[data-sc-think="max"]').click()`);
    await waitUntil(
      () => execShell(`window.vibeShell.codeBootstrap().then((b) => b?.config?.modelThinkingPrefs?.['gemini-4-neon'] === 'max')`),
      '点击默认思考深度极致同步更新 modelThinkingPrefs'
    );
    const createdSessThink = await execShell(`window.vibeShell.createCodeSession({}).then((s) => s && s.thinkingLevel)`);
    assert.strictEqual(createdSessThink, 'max', '新建会话必须继承设置页选定的默认思考深度（不受旧记忆残留覆盖）');
    await execShell(`document.querySelector('#studioMain .sc-chip[data-sc-think="medium"]').click()`);
    await waitUntil(
      () => execShell(`window.vibeShell.codeBootstrap().then((b) => b?.config?.modelThinkingPrefs?.['gemini-4-neon'] === 'medium')`),
      '还原默认思考深度为中'
    );

    // 验证兼容渠道添加表单弹窗防遮罩误关、初始干净空态、预设联动与拉取后全灰纵向列表/筛选/绿态激活
    await execShell(`document.getElementById('scCompatAddBtn').click()`);
    const initCompatModal = await waitUntil(
      () =>
        execShell(`(() => {
          const base = document.getElementById('mCompatBaseUrl');
          const manual = document.getElementById('mCompatManualInput');
          const empty = document.querySelector('#mCompatModelListWrap .sc-compat-empty');
          if (!base || !manual || !empty) return null;
          return {
            baseUrl: base.value,
            manualPh: manual.placeholder,
            rowCount: document.querySelectorAll('.sc-compat-pick-row').length,
            selBarHidden: Boolean(document.getElementById('mCompatSelectedBar')?.hidden),
            filterBarHidden: Boolean(document.getElementById('mCompatFilterBar')?.hidden),
          };
        })()`),
      '打开兼容渠道弹窗并核对初始干净空态'
    );
    assert.strictEqual(initCompatModal.rowCount, 0, '未拉取前下方绝不可预先列出或勾选模型');
    assert.strictEqual(initCompatModal.selBarHidden, true, '初始已启用绿胶囊栏必须隐藏');
    assert.strictEqual(initCompatModal.filterBarHidden, true, '未拉取前筛选条必须隐藏');
    assert.ok(initCompatModal.manualPh.includes('deepseek-flash'), `手动输入框应随预设提示占位符: ${initCompatModal.manualPh}`);

    const presetCheck = await execShell(`(() => {
      const ctxOpts = Array.from(document.querySelectorAll('#mCompatCtxLimit option')).map((o) => o.value);
      document.querySelector('[data-m-preset="openrouter"]').click();
      const orUrl = document.getElementById('mCompatBaseUrl').value;
      const orCtx = document.getElementById('mCompatCtxLimit').value;
      const orPh = document.getElementById('mCompatManualInput').placeholder;
      document.querySelector('[data-m-preset="siliconflow"]').click();
      const sfPh = document.getElementById('mCompatManualInput').placeholder;
      document.querySelector('[data-m-preset="deepseek"]').click();
      return {
        ctxOpts,
        orUrl,
        orCtx,
        orPh,
        sfPh,
        rowsStillZero: document.querySelectorAll('.sc-compat-pick-row').length === 0,
      };
    })()`);
    assert.deepStrictEqual(presetCheck.ctxOpts, ['65536', '131072', '200000', '262144', '400000', '1000000']);
    assert.strictEqual(presetCheck.orUrl, 'https://openrouter.ai/api/v1');
    assert.strictEqual(presetCheck.orCtx, '1000000');
    assert.ok(presetCheck.orPh.includes('anthropic/claude-sonnet-5'));
    assert.ok(presetCheck.sfPh.includes('deepseek-ai/DeepSeek-V4.1-Flash'));
    assert.strictEqual(presetCheck.rowsStillZero, true, '切换预设不得伪造模型勾选');

    // 手动补充 Model ID -> 上方亮起绿胶囊并可点清空
    await execShell(`(() => {
      const inp = document.getElementById('mCompatManualInput');
      inp.value = 'manual-e2e-model';
      document.getElementById('mCompatManualAdd').click();
    })()`);
    await waitUntil(
      () => execShell(`Boolean(!document.getElementById('mCompatSelectedBar')?.hidden && document.querySelector('[data-m-unpick="manual-e2e-model"]'))`),
      '手动添加模型后上方亮起已启用绿胶囊'
    );
    await execShell(`document.getElementById('mCompatClearSelected').click()`);
    await waitUntil(() => execShell(`document.getElementById('mCompatSelectedBar').hidden === true`), '点击清空后已启用绿胶囊栏隐藏');

    // 填入本地 Mock /v1 地址点击拉取 15 个模型 -> 校验全灰纵向列表、推荐置顶、按需筛选与点中变绿
    await execShell(`(() => {
      document.getElementById('mCompatBaseUrl').value = ${JSON.stringify(`http://127.0.0.1:${mockPort}/v1`)};
      document.getElementById('mCompatFetchBtn').click();
    })()`);
    const fetchedAudit = await waitUntil(
      () =>
        execShell(`(() => {
          const rows = Array.from(document.querySelectorAll('.sc-compat-pick-row'));
          if (rows.length !== 15) return null;
          return {
            count: rows.length,
            activeCount: rows.filter((r) => r.classList.contains('active')).length,
            firstTwo: rows.slice(0, 2).map((r) => ({ id: r.dataset.mPick, hasRec: Boolean(r.querySelector('.sc-compat-rec-badge')) })),
            filterVisible: !document.getElementById('mCompatFilterBar')?.hidden,
            selHidden: Boolean(document.getElementById('mCompatSelectedBar')?.hidden),
          };
        })()`),
      '拉取 15 个模型后渲染全灰纵向单行滚动列表与自动展开筛选栏'
    );
    assert.strictEqual(fetchedAudit.activeCount, 0, '刚拉取出来的可用模型默认必须全部未选中（灰态）');
    assert.strictEqual(fetchedAudit.selHidden, true, '用户点选之前已启用栏应仍隐藏');
    assert.strictEqual(fetchedAudit.filterVisible, true, '候选模型 > 8 时搜索筛选栏应自动显示');
    assert.deepStrictEqual(
      fetchedAudit.firstTwo,
      [
        { id: 'deepseek-flash', hasRec: true },
        { id: 'deepseek-v4-pro', hasRec: true },
      ],
      '预设主力模型必须自动排在最前且附带推荐标识'
    );

    // 搜索关键词过滤验证
    await execShell(`(() => {
      const f = document.getElementById('mCompatModelFilter');
      f.value = 'model-05';
      f.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitUntil(
      () => execShell(`(() => { const rows = document.querySelectorAll('.sc-compat-pick-row'); return rows.length === 1 && rows[0].dataset.mPick === 'vendor/model-05'; })()`),
      '关键词过滤正确匹配唯一行'
    );
    await execShell(`(() => {
      const f = document.getElementById('mCompatModelFilter');
      f.value = '';
      f.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitUntil(() => execShell(`document.querySelectorAll('.sc-compat-pick-row').length === 15`), '清空搜索词恢复 15 行');

    // 点击行变绿 + 一键勾选推荐验证
    await execShell(`document.querySelector('.sc-compat-pick-row[data-m-pick="vendor/model-05"]').click()`);
    await waitUntil(
      () =>
        execShell(`Boolean(document.querySelector('.sc-compat-pick-row[data-m-pick="vendor/model-05"].active') && document.querySelector('[data-m-unpick="vendor/model-05"]'))`),
      '点击灰色模型行后立刻变绿激活并同步至上方已启用栏'
    );
    await execShell(`document.getElementById('mCompatPickRecommended').click()`);
    await waitUntil(
      () =>
        execShell(`Boolean(document.querySelector('.sc-compat-pick-row[data-m-pick="deepseek-flash"].active') && document.querySelector('.sc-compat-pick-row[data-m-pick="deepseek-v4-pro"].active') && document.getElementById('mCompatPickRecommended').disabled)`),
      '点击一键勾选推荐后两项推荐均变绿启用'
    );

    await execShell(`(() => {
      const bd = document.getElementById('modalBackdrop');
      bd.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      bd.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`);
    await sleep(100);
    assert.strictEqual(
      await execShell(`document.getElementById('modalBackdrop').hidden`),
      false,
      '表单弹窗点击外部遮罩绝不能关闭弹窗导致丢失输入'
    );
    await execShell(`document.getElementById('mCompatCancel').click()`);
    await waitUntil(() => execShell(`document.getElementById('modalBackdrop').hidden`), '点取消关闭兼容渠道弹窗');

    // 6.3 常用项目（含 4 按钮顺序、含交接单筛选与交接单预览弹窗）
    await execShell(`document.querySelector('.sc-nav-item[data-sc-page="workspaces"]').click()`);
    const wsBtnsOrder = await waitUntil(
      () =>
        execShell(
          `(() => {
            const btns = Array.from(document.querySelectorAll('#scWsListWrap .sc-item-actions button')).map((b) => b.textContent.trim());
            return btns.length === 4 ? btns : null;
          })()`
        ),
      '常用项目卡片渲染 4 个按钮'
    );
    assert.deepStrictEqual(wsBtnsOrder, ['打开目录', '交接单', '改别名', '移除']);
    await execShell(`document.querySelector('#studioMain .sc-chip[data-ws-filter="handoff"]').click()`);
    assert.strictEqual(
      await execShell(`document.querySelectorAll('#scWsListWrap .sc-item-row').length >= 1`),
      true,
      '含交接单筛选应保留存在交接单的项目'
    );
    await execShell(`document.querySelector('#scWsListWrap .sc-ws-handoff').click()`);
    const hfModalTxt = await waitUntil(
      () => execShell(`(() => { const p = document.getElementById('scPmHfPre'); return p && p.textContent.includes('UI_HANDOFF_MARKER_404') ? p.textContent : ''; })()`),
      '打开项目交接单预览弹窗'
    );
    assert.ok(hfModalTxt.includes('UI_HANDOFF_MARKER_404'));
    await execShell(`document.getElementById('scPmHfClose').click()`);
    await waitUntil(() => execShell(`document.getElementById('modalBackdrop').hidden`), '关闭交接单弹窗');

    // 6.4 扩展与技能（MCP 服务 + 规约与技能）
    await execShell(`document.querySelector('.sc-nav-item[data-sc-page="extensions"]').click()`);
    const mcpCheck = await waitUntil(
      () =>
        execShell(
          `(() => {
            const tab = document.querySelector('.sc-subtab[data-ext-tab="mcp"]')?.textContent.trim() || '';
            const restartBtn = document.getElementById('scMcpRestart')?.textContent.trim() || '';
            const hasExtOffice = Boolean(document.querySelector('.sc-mcp-edit[data-id="ext-office"]'));
            if (!hasExtOffice) return null;
            return {
              tab,
              restartBtn,
              builtinHasDel: Boolean(document.querySelector('.sc-mcp-del[data-id="ext-office"]')),
              connectorHasDel: Boolean(document.querySelector('.sc-mcp-del[data-id="conn-demo"]')),
            };
          })()`
        ),
      'MCP 服务页渲染与内置防误删'
    );
    assert.strictEqual(mcpCheck.tab, 'MCP 服务 (2/3)');
    assert.strictEqual(mcpCheck.restartBtn, '重启工具服务');
    assert.strictEqual(mcpCheck.builtinHasDel, false, '内置扩展不应显示红色删除按钮');
    assert.strictEqual(mcpCheck.connectorHasDel, true, '第三方连接器应显示删除按钮');

    await execShell(`document.querySelector('.sc-subtab[data-ext-tab="brain"]').click()`);
    const brainCheck = await waitUntil(
      () =>
        execShell(
          `(() => {
            const firstH2 = document.querySelector('#studioMain .sc-card h2')?.textContent.trim() || '';
            const srcFold = document.getElementById('scBrainSourcesFold');
            if (!srcFold || !firstH2) return null;
            return { firstH2, foldOpen: srcFold.open };
          })()`
        ),
      '规约与技能页加载完成'
    );
    assert.strictEqual(brainCheck.firstH2, '规约与技能命中预览');
    assert.strictEqual(brainCheck.foldOpen, false, '技能来源目录管理默认必须折叠');
    await execShell(`document.querySelector('#scBrainSourcesFold > summary').click()`);
    const switchOnly = await execShell(
      `(() => {
        const chks = Array.from(document.querySelectorAll('.sc-brain-src-chk'));
        return chks.length > 0 && chks.every((c) => Boolean(c.closest('label.switch')));
      })()`
    );
    assert.strictEqual(switchOnly, true, '展开后的技能来源开关必须全部使用 .switch 拨动开关');

    // 6.5 诊断与日志
    await execShell(`document.querySelector('.sc-nav-item[data-sc-page="diagnostics"]').click()`);
    const diagCheck = await waitUntil(
      () =>
        execShell(
          `(() => {
            const kpis = Array.from(document.querySelectorAll('#studioMain .sc-kpi-card .sc-kpi-label')).map((el) => el.textContent.trim());
            const hDet = document.getElementById('scOvHealthDetails');
            const aDet = document.getElementById('scAccAdvDetails');
            if (kpis.length !== 4 || !hDet || !aDet) return null;
            return { kpis, healthOpen: hDet.open, advOpen: aDet.open };
          })()`
        ),
      '诊断概览页加载完成'
    );
    assert.deepStrictEqual(diagCheck.kpis, ['本地工具服务', 'Gemini Web 会话', 'Gemini API 通道', '运行环境健康']);
    assert.strictEqual(diagCheck.healthOpen, true, '运行环境健康必须默认展开');
    assert.strictEqual(diagCheck.advOpen, false, '高级内核安全诊断默认折叠');
    await execShell(`document.getElementById('scAccCopyDiag').click()`);
    await sleep(100);
    assert.strictEqual(
      await execShell(`document.getElementById('scAccAdvDetails').open`),
      false,
      '点击标题栏上的复制脱敏诊断不得触发展开折叠卡'
    );

    await execShell(`document.querySelector('.sc-subtab[data-diag-tab="logs"]').click()`);
    const logsCheck = await waitUntil(
      () =>
        execShell(
          `Boolean(document.querySelector('.sc-log-toolbar') && document.getElementById('scLogBox')?.textContent.includes('Proxy ready'))`
        ),
      '日志子页签两行工具栏与日志展示正常'
    );
    assert.strictEqual(logsCheck, true);

    await execShell(`document.getElementById('btnStudioFooterClose').click()`);
    await waitUntil(() => execShell(`document.getElementById('studioCenter').hidden === true`), '返回应用关闭设置中心');
    resultPayload.steps.push('S6_SETTINGS_CENTER_ALL_FIVE_PAGES_OK');

    // 验证 Ctrl+K 命令面板数据与中文文案优化
    const palPayload = created.getCommandPalettePayload ? created.getCommandPalettePayload() : null;
    assert.ok(palPayload && Array.isArray(palPayload.commands), '命令面板载荷应非空');
    const palJson = JSON.stringify(palPayload.commands);
    assert.ok(!palJson.includes('safe / auto / read-only'), '命令面板不应残留英文策略描述');
    assert.ok(palPayload.commands.some((c) => c.id === 'import-handoff'), '命令面板应包含导入交接单');
    assert.ok(palPayload.commands.some((c) => c.id === 'export-handoff'), '命令面板应包含导出交接单');
    assert.ok(palPayload.commands.some((c) => c.id === 'toggle-sidebar'), '命令面板应包含折叠会话栏');
    assert.ok(palPayload.commands.some((c) => c.id === 'toggle-drawer'), '命令面板应包含展开右侧工作台');
    resultPayload.steps.push('S7_COMMAND_PALETTE_PAYLOAD_OK');

    resultPayload.ok = true;
    process.stdout.write(`HANDOFF_WINDOW_E2E_RESULT=${JSON.stringify(resultPayload)}\n`);
  } catch (err) {
    resultPayload.ok = false;
    resultPayload.error = (err && err.stack) || String(err);
    console.error('HANDOFF_WINDOW_E2E_ERROR:', resultPayload.error);
  } finally {
    if (process.env.VIBE_E2E_RESULT_FILE) {
      try {
        fs.writeFileSync(process.env.VIBE_E2E_RESULT_FILE, JSON.stringify(resultPayload, null, 2), 'utf8');
      } catch {
        // ignore
      }
    }
    try {
      if (origClip) await Promise.resolve(clipboard.writeText(origClip));
      else clipboard.clear();
    } catch {
      // ignore
    }
    try {
      if (created && created.mcpIpcHub && typeof created.mcpIpcHub.dispose === 'function') {
        created.mcpIpcHub.dispose();
      }
    } catch {
      // ignore
    }
    try {
      if (created && created.win && !created.win.isDestroyed()) created.win.destroy();
    } catch {
      // ignore
    }
    try {
      mockServer.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
    if (isolatedTestProfileDir) {
      try {
        fs.rmSync(isolatedTestProfileDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
  return resultPayload.ok;
}

if (isSelfTest) {
  app
    .whenReady()
    .then(runM0SelfTest)
    .then(() => app.exit(0))
    .catch((err) => {
      console.error('M0_SELF_TEST_ERROR:', err);
      app.exit(1);
    });
} else if (isHandoffWindowE2E) {
  app
    .whenReady()
    .then(runHandoffWindowE2E)
    .then((ok) => app.exit(ok ? 0 : 1))
    .catch((err) => {
      console.error('HANDOFF_WINDOW_E2E_ERROR:', err);
      app.exit(1);
    });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    let mainWindowRef = null;
    let mainController = null;
    let isQuitting = false;

    const mcpClient = createMcpClient();
    const backendManager = createBackendManager({
      onStatusChange: () => {
        if (mainController && mainController.scheduleEmitState) {
          mainController.scheduleEmitState();
        }
      },
    });

    app.on('second-instance', () => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        if (!mainWindowRef.isVisible()) mainWindowRef.show();
        if (mainWindowRef.isMinimized()) mainWindowRef.restore();
        mainWindowRef.focus();
      }
    });

    app.whenReady().then(() => {
      const geminiSession = session.fromPartition(GEMINI_PARTITION);
      const stealthConfig = configureGeminiSession(geminiSession, app);
      const created = createMainWindow({
        app,
        geminiSession,
        stealthConfig,
        backendManager,
        mcpClient,
      });
      mainWindowRef = created.win;
      mainController = created;

      // 异步拉起 3.0 独立后端，不阻塞首屏秒开
      backendManager
        .start()
        .then(async (st) => {
          if (st.dashboardRunning) {
            await created.mcpIpcHub.refreshBackendOverview();
            created.scheduleEmitState();
          }
        })
        .catch(() => {});
    });

    app.on('before-quit', (event) => {
      if (isQuitting) return;
      event.preventDefault();
      isQuitting = true;
      try {
        globalShortcut.unregisterAll();
      } catch {
        // ignore
      }
      try {
        // 优雅释放本地静态预览服务端口、桥接定时器等资源
        if (mainController && mainController.mcpIpcHub && typeof mainController.mcpIpcHub.dispose === 'function') {
          mainController.mcpIpcHub.dispose();
        }
      } catch {
        // ignore
      }
      backendManager
        .stop()
        .catch(() => {})
        .finally(() => {
          app.exit(0);
        });
    });

    app.on('window-all-closed', () => {
      app.quit();
    });
  }
}
