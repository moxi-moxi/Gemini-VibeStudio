const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { BrowserWindow, WebContentsView, ipcMain, screen, clipboard, dialog, nativeTheme, Menu, shell } = require('electron');
const {
  PROJECT_ROOT,
  PROFILE_DIR,
  BRIDGE_DIR,
  APP_ICON_PATH,
  GEMINI_HOME_URL,
  loadWindowState,
  saveWindowState,
} = require('./paths');
const {
  attachOAuthWindowHandler,
  getDomainIsolationState,
  isAuthDomain,
  isGeminiWorkspaceUrl,
  isGeminiChatThemeRoute,
  inspectAuthSessionStatus,
} = require('./google-auth');
const {
  detectOfficialBrowser,
  createBrowserAuthBridge,
} = require('./browser-auth-bridge');
const { createMcpIpcHub } = require('./mcp-ipc');
const { createCommandPalette } = require('./command-palette');
const { createTrayController } = require('./tray');

const HEADER_HEIGHT = 42;
const APP_RAIL_WIDTH = 48;
const DEFAULT_DRAWER_WIDTH = 440;
const COLLAPSED_DRAWER_WIDTH = 0;
const HANDLE_VIEW_WIDTH = 16;
const HANDLE_VIEW_HEIGHT = 80;
const GOOGLE_SIGNIN_URL = 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp';

function clampWindowBoundsToDisplay(state) {
  const displays = screen.getAllDisplays();
  const width = Math.max(960, state.width || 1380);
  const height = Math.max(640, state.height || 880);

  if (!Number.isFinite(state.x) || !Number.isFinite(state.y)) {
    return { width, height };
  }

  const centerX = state.x + width / 2;
  const centerY = state.y + height / 2;
  const matched = displays.find((d) => {
    const b = d.workArea;
    return centerX >= b.x && centerX <= b.x + b.width && centerY >= b.y && centerY <= b.y + b.height;
  });

  if (!matched) {
    return { width, height };
  }

  return { x: state.x, y: state.y, width, height };
}

function createMainWindow({ app, geminiSession, stealthConfig, backendManager, mcpClient, testOptions = null }) {
  const isIsolatedTest = Boolean(testOptions && testOptions.isolatedTestMode);
  const showWindow = testOptions && typeof testOptions.showWindow === 'boolean' ? testOptions.showWindow : true;
  const effectiveGeminiUrl = (testOptions && testOptions.geminiHomeUrl) || GEMINI_HOME_URL;
  const savedState = isIsolatedTest
    ? {
        width: 1280,
        height: 800,
        isMaximized: false,
        drawerOpen: false,
        drawerWidth: DEFAULT_DRAWER_WIDTH,
        activeMainView: (testOptions && testOptions.initialMainView) === 'code' ? 'code' : 'web',
        sidebarCollapsed: false,
        appTheme: 'dark',
        syncGeminiTheme: true,
        geminiScale: 0.92,
      }
    : loadWindowState();
  const initialBounds = clampWindowBoundsToDisplay(savedState);
  // 右侧检查栏冷启动默认收起（0px 零竖条），默认先打开方案台 Gemini Web ('web')
  let drawerOpen = false;
  let preferredDrawerWidth =
    Number.isFinite(savedState.drawerWidth) && savedState.drawerWidth >= 320
      ? Math.min(960, Math.round(savedState.drawerWidth))
      : DEFAULT_DRAWER_WIDTH;
  let drawerWidth = COLLAPSED_DRAWER_WIDTH;
  let studioCenterOpen = false;
  let modalOverlayOpen = false;
  let activeMainView = savedState.activeMainView === 'code' ? 'code' : 'web';
  let sidebarCollapsed = Boolean(savedState.sidebarCollapsed);
  let suppressClipboardUntil = 0;
  let lastClipboardPlanHash = '';
  let clipboardDetecting = false;

  async function readClipboardTextSafe() {
    try {
      const raw = await Promise.resolve(clipboard.readText());
      return typeof raw === 'string' ? raw : '';
    } catch {
      return '';
    }
  }

  async function writeClipboardTextSafe(text) {
    const str = String(text || '');
    markInternalClipboardText(str);
    await Promise.resolve(clipboard.writeText(str));
  }

  async function syncClipboardBaseline() {
    try {
      const cur = (await readClipboardTextSafe()).trim();
      lastClipboardPlanHash = cur
        ? crypto.createHash('sha1').update(cur, 'utf8').digest('hex')
        : '';
    } catch {
      // ignore
    }
  }

  function markInternalClipboardText(txt = '') {
    suppressClipboardUntil = Date.now() + 1800;
    try {
      const clean = String(txt || '').trim();
      if (clean) {
        lastClipboardPlanHash = crypto.createHash('sha1').update(clean, 'utf8').digest('hex');
      } else {
        lastClipboardPlanHash = '';
        void syncClipboardBaseline();
      }
    } catch {
      // ignore
    }
  }

  void syncClipboardBaseline();
  let insertedThemeCssKey = null;
  let insertedTypoCssKey = null;
  let insertedScaleCssKey = null;
  let appliedThemeMode = 'none';
  let appliedTypoEnabled = false;
  let appliedScaleCss = '';
  let themeSyncChain = Promise.resolve();
  let desktopPrefs = {
    minimizeToTray: Boolean(savedState.minimizeToTray),
    globalHotkeyEnabled: Boolean(savedState.globalHotkeyEnabled),
    globalHotkey: savedState.globalHotkey || 'Alt+Shift+G',
    appTheme: savedState.appTheme === 'light' ? 'light' : 'dark',
    syncGeminiTheme: typeof savedState.syncGeminiTheme === 'boolean' ? savedState.syncGeminiTheme : true,
    geminiScale: Number.isFinite(savedState.geminiScale) ? savedState.geminiScale : 0.92,
  };

  let win = null;
  function syncNativeTheme() {
    const mode = desktopPrefs.appTheme === 'light' ? 'light' : 'dark';
    nativeTheme.themeSource = desktopPrefs.syncGeminiTheme ? mode : 'system';
    if (win && !win.isDestroyed()) {
      win.setBackgroundColor(mode === 'light' ? '#ffffff' : '#1e1e1e');
    }
  }
  syncNativeTheme();
  let lastLoadError = null;
  let isClosing = false;
  let forceQuit = false;

  win = new BrowserWindow({
    ...initialBounds,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    icon: fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined,
    backgroundColor: desktopPrefs.appTheme === 'light' ? '#ffffff' : '#1e1e1e',
    show: false,
    title: 'Gemini VibeStudio 3.0',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'shell-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (!isIsolatedTest && savedState.isMaximized) {
    win.maximize();
  }

  // gemini-preload.js 内置首行域名守卫，仅当命中 https://gemini.google.com 时暴露 __vibeBridge，认证域 100% 零注入
  const geminiView = new WebContentsView({
    webPreferences: {
      session: geminiSession,
      preload: path.join(__dirname, '..', 'preload', 'gemini-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.contentView.addChildView(geminiView);
  attachOAuthWindowHandler(geminiView.webContents, geminiSession, stealthConfig);

  // 惰性初始化已停用的透明悬浮把手，冷启动不再常驻多余 Chromium 渲染进程
  let handleView = null;
  function ensureHandleView() {
    if (handleView && !handleView.webContents.isDestroyed()) return handleView;
    handleView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'handle-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    handleView.setBackgroundColor('#00000000');
    win.contentView.addChildView(handleView);
    handleView.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'edge-handle.html'));
    handleView.webContents.on('before-input-event', handleHotkeys);
    handleView.webContents.on('did-finish-load', () => syncHandleViewState(0));
    return handleView;
  }

  Menu.setApplicationMenu(null);

  // 为 Gemini Web 视图附加原生右键上下文菜单（100% 零网页 JS 注入）
  geminiView.webContents.on('context-menu', (_event, params) => {
    const wc = geminiView.webContents;
    if (!wc || wc.isDestroyed() || win.isDestroyed()) return;
    const tpl = [];
    if (params.selectionText) {
      tpl.push({ label: '复制', role: 'copy' });
    }
    if (params.isEditable) {
      if (params.selectionText) tpl.push({ type: 'separator' });
      tpl.push(
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' }
      );
    }
    if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
      if (tpl.length) tpl.push({ type: 'separator' });
      const linkUrl = params.linkURL;
      tpl.push(
        {
          label: '在默认浏览器中打开链接',
          click: () => shell.openExternal(linkUrl).catch(() => {}),
        },
        {
          label: '复制链接地址',
          click: () => {
            void writeClipboardTextSafe(linkUrl);
            if (!win.isDestroyed()) {
              win.webContents.send('shell:command', { type: 'toast', toast: '已复制链接地址', tone: 'ok' });
            }
          },
        }
      );
    }
    if (params.mediaType === 'image') {
      if (tpl.length) tpl.push({ type: 'separator' });
      tpl.push({
        label: '复制图片',
        click: () => {
          if (!wc.isDestroyed()) {
            wc.copyImageAt(params.x, params.y);
            if (!win.isDestroyed()) {
              win.webContents.send('shell:command', { type: 'toast', toast: '已复制图片到剪贴板', tone: 'ok' });
            }
          }
        },
      });
      if (params.srcURL) {
        const srcUrl = params.srcURL;
        tpl.push({
          label: '图片另存为...',
          click: () => {
            if (!wc.isDestroyed()) wc.downloadURL(srcUrl);
          },
        });
      }
    }
    if (tpl.length) tpl.push({ type: 'separator' });
    tpl.push(
      {
        label: '后退',
        enabled: wc.navigationHistory.canGoBack(),
        click: () => {
          if (!wc.isDestroyed() && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        },
      },
      {
        label: '前进',
        enabled: wc.navigationHistory.canGoForward(),
        click: () => {
          if (!wc.isDestroyed() && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        },
      },
      {
        label: '刷新页面',
        click: () => {
          if (!wc.isDestroyed()) wc.reload();
        },
      },
      {
        label: '回到 Gemini 首页',
        click: () => {
          if (!wc.isDestroyed()) wc.loadURL(effectiveGeminiUrl);
        },
      }
    );
    Menu.buildFromTemplate(tpl).popup({ window: win });
  });

  if (!geminiSession.__vibeDownloadBound) {
    geminiSession.__vibeDownloadBound = true;
    geminiSession.on('will-download', (_event, item) => {
      item.once('done', (_doneEvt, state) => {
        if (state === 'completed' && win && !win.isDestroyed()) {
          win.webContents.send('shell:command', {
            type: 'toast',
            toast: `已保存文件：${item.getFilename()}`,
            tone: 'ok',
          });
        }
      });
    });
  }

  const officialBrowser = detectOfficialBrowser();
  const browserAuthBridge = createBrowserAuthBridge({
    geminiSession,
    profileDir: PROFILE_DIR,
    onStatusChange: () => scheduleEmitState(),
    onSyncComplete: async () => {
      const wc = geminiView.webContents;
      if (!wc.isDestroyed()) {
        wc.loadURL(effectiveGeminiUrl);
      }
      scheduleEmitState();
    },
  });

  const mcpIpcHub = createMcpIpcHub({
    backendManager,
    mcpClient,
    getMainWindow: () => win,
    getGeminiView: () => geminiView,
    getOfficialBrowser: () => officialBrowser,
    markInternalClipboardText,
    syncClipboardBaseline,
    testOptions,
    onStateUpdated: () => {
      scheduleEmitState();
      if (trayController) trayController.rebuildMenu();
    },
  });
  mcpIpcHub.registerHandlers();

  const trayController = isIsolatedTest
    ? null
    : createTrayController({
        getMainWindow: () => win,
        getStateSnapshot: () => mcpIpcHub.getSnapshotData(),
        onAction: async (action) => {
          if (action === 'new-code-session') {
            setActiveMainView('code');
            if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'new-code-session' });
          } else if (action === 'view-web') {
            setActiveMainView('web');
          } else if (action === 'view-code') {
            setActiveMainView('code');
          } else if (action === 'open-settings') {
            if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'open-studio', page: 'general' });
          } else if (action === 'restart-proxy') {
            await backendManager.restartProxy().catch(() => {});
            if (!win.isDestroyed()) {
              win.webContents.send('shell:command', { type: 'toast', toast: '已重启本地工具服务', tone: 'ok' });
            }
          } else if (action === 'quit') {
            forceQuit = true;
            if (!win.isDestroyed()) win.close();
          }
        },
      });

  if (trayController && (desktopPrefs.minimizeToTray || desktopPrefs.globalHotkeyEnabled)) {
    trayController.ensureTray();
  }
  if (trayController && desktopPrefs.globalHotkeyEnabled) {
    trayController.updateShortcut(true, desktopPrefs.globalHotkey);
  }

  const commandPalette = createCommandPalette({
    parentWindow: win,
    getCommandsPayload: () => {
      const snap = mcpIpcHub.getSnapshotData();
      const curDefaultPerm =
        (snap.engineStatus && snap.engineStatus.engineConfig && snap.engineStatus.engineConfig.defaultPermissionMode) ||
        (snap.policyMode === 'turbo' ? 'turbo' : 'safe');
      const permLabelMap = { read_only: '仅只读', safe: '每次确认', turbo: '自动执行' };
      const nextPermMap = { safe: 'turbo', turbo: 'read_only', read_only: 'safe' };
      const nextPerm = nextPermMap[curDefaultPerm] || 'safe';

      const cmds = [
        {
          id: 'view-web',
          group: '工作视图切换',
          title: '切换到「Gemini Web」（官方网页端）',
          subtitle: activeMainView === 'web' ? '当前所在视图 · 零风控先聊方案' : '官方网页端 · 零风控先聊方案',
          shortcut: 'Ctrl+1',
          keywords: 'web gemini 网页 方案',
        },
        {
          id: 'view-code',
          group: '工作视图切换',
          title: '切换到「编码工作台」（Gemini API）',
          subtitle: activeMainView === 'code' ? '当前所在视图 · 原生工具调用编码' : '原生 Gemini API 编码与 Diff 审阅',
          shortcut: 'Ctrl+2',
          keywords: 'code workbench api 编码 工作台',
        },
        {
          id: 'new-code-session',
          group: '会话与交接',
          title: '+ 新建会话',
          subtitle: '在编码工作台创建一条新会话并自动沿用上次项目',
          shortcut: 'Ctrl+N',
          keywords: 'new session 新建 对话 会话',
        },
        {
          id: 'import-handoff',
          group: '会话与交接',
          title: '导入跨端交接单 (.agent-handoff/HANDOFF.md)',
          subtitle: '载入交接单并预填只读对账口令，无缝接棒继续执行',
          keywords: 'import handoff 导入 交接单 接棒',
        },
        {
          id: 'export-handoff',
          group: '会话与交接',
          title: '导出当前会话交接单 (.agent-handoff/HANDOFF.md)',
          subtitle: 'AI 提纯当前会话脉络与变更并写入交接单',
          keywords: 'export handoff 导出 交接单',
        },
        {
          id: 'toggle-sidebar',
          group: '工作区布局',
          title: `${sidebarCollapsed ? '展开' : '收起'}左侧会话栏`,
          subtitle: '切换编码工作台左侧多会话列表显隐',
          shortcut: 'Ctrl+B',
          keywords: 'sidebar 侧边栏 会话栏 折叠',
        },
        {
          id: 'toggle-drawer',
          group: '工作区布局',
          title: `${drawerOpen ? '收起' : '展开'}右侧工作台（变更 / 文件 / 预览 / 备份）`,
          subtitle: '集中查看文件树、行级 Diff、本地页面预览与 Git 快照',
          shortcut: 'Alt+M',
          keywords: 'drawer 右侧 抽屉 变更 文件 预览 备份',
        },
        {
          id: 'toggle-mode',
          group: '安全策略与控制',
          title: `新建会话默认权限设为「${permLabelMap[nextPerm]}」`,
          subtitle: `当前默认策略：${permLabelMap[curDefaultPerm] || '每次确认'}（在 每次确认 / 自动执行 / 仅只读 间轮换）`,
          keywords: 'permission policy 权限 安全 只读 自动 确认',
        },
        {
          id: 'create-checkpoint',
          group: '项目备份',
          title: '为当前项目创建备份',
          subtitle: '为当前活跃编码会话的项目保存 Git 安全快照（不改提交历史）',
          keywords: 'checkpoint backup git 备份 快照',
        },
        {
          id: 'open-studio:general',
          group: '管理与设置 (Ctrl+,)',
          title: '通用设置（主题 / 字号 / 编码默认权限）',
          shortcut: 'Ctrl+,',
          keywords: 'settings general 通用 主题 字号 快捷方式 关于',
        },
        {
          id: 'open-studio:models',
          group: '管理与设置 (Ctrl+,)',
          title: '账号与模型（Gemini Web / Gemini API / 预算）',
          keywords: 'models account key api proxy 账号 模型 代理 预算',
        },
        {
          id: 'open-studio:workspaces',
          group: '管理与设置 (Ctrl+,)',
          title: '常用项目（本地项目文件夹与交接单管理）',
          keywords: 'workspaces projects 项目 目录 交接单',
        },
        {
          id: 'open-studio:extensions',
          group: '管理与设置 (Ctrl+,)',
          title: '扩展与技能（MCP 服务 / 规约与技能）',
          keywords: 'mcp extensions skills rules 扩展 技能 规约',
        },
        {
          id: 'open-studio:diagnostics',
          group: '管理与设置 (Ctrl+,)',
          title: '诊断与日志（运行概览 / 环境自检 / 实时日志）',
          keywords: 'diagnostics logs health 诊断 日志 自检 体检',
        },
        {
          id: 'toggle-app-theme',
          group: '视觉与排版',
          title: desktopPrefs.appTheme === 'light' ? '切换为深色主题' : '切换为浅色主题',
          subtitle: '同步切换工作台、设置中心与 Gemini Web 的外观主题',
          keywords: 'theme dark light 主题 深色 浅色',
        },
        {
          id: 'restart-proxy',
          group: '系统运维',
          title: '重启本地工具服务',
          subtitle: '重新拉起本地 MCP 网关并刷新工具能力清单',
          keywords: 'restart proxy mcp 工具服务 重启',
        },
        {
          id: 'reload-gemini',
          group: '系统运维',
          title: '刷新 Gemini Web 页面视图',
          shortcut: 'F5',
          keywords: 'reload refresh gemini web 刷新',
        },
      ];

      if (Array.isArray(snap.workspaceRows)) {
        for (const w of snap.workspaceRows) {
          if (!w || !w.alias) continue;
          const folderName = path.basename(String(w.path || '')) || w.alias;
          const label = folderName === w.alias ? `@${w.alias}` : `${folderName} (@${w.alias})`;
          cmds.push({
            id: 'switch-workspace',
            arg: w.alias,
            group: '切换项目',
            title: `切换当前会话项目：${label}`,
            subtitle: `${w.git_branch ? `[${w.git_branch}] ` : ''}${w.path || ''}`,
            keywords: `${folderName} ${w.alias} ${w.git_branch || ''} ${w.path || ''} workspace git 项目`,
          });
        }
      }

      return { commands: cmds, appTheme: desktopPrefs.appTheme, activeView: activeMainView };
    },
    onExecuteCommand: async (commandId, arg) => {
      const notify = (toast, tone = 'ok') => {
        if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'toast', toast, tone });
      };

      if (commandId === 'view-code') {
        setActiveMainView('code');
      } else if (commandId === 'view-web') {
        setActiveMainView('web');
      } else if (commandId === 'new-code-session') {
        setActiveMainView('code');
        if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'new-code-session' });
      } else if (commandId === 'import-handoff') {
        setActiveMainView('code');
        if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'import-handoff' });
      } else if (commandId === 'export-handoff') {
        setActiveMainView('code');
        if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'export-handoff' });
      } else if (commandId === 'toggle-sidebar') {
        if (activeMainView !== 'code') setActiveMainView('code');
        sidebarCollapsed = !sidebarCollapsed;
        persistWindowPrefs();
        scheduleEmitState();
      } else if (commandId === 'toggle-drawer') {
        if (activeMainView !== 'code') setActiveMainView('code');
        if (!win.isDestroyed()) win.webContents.send('shell:toggle-drawer');
      } else if (commandId === 'toggle-mode') {
        const snap = mcpIpcHub.getSnapshotData();
        const curDefaultPerm =
          (snap.engineStatus && snap.engineStatus.engineConfig && snap.engineStatus.engineConfig.defaultPermissionMode) ||
          (snap.policyMode === 'turbo' ? 'turbo' : 'safe');
        const nextPermMap = { safe: 'turbo', turbo: 'read_only', read_only: 'safe' };
        const permLabelMap = { read_only: '仅只读', safe: '每次确认', turbo: '自动执行' };
        const nextPerm = nextPermMap[curDefaultPerm] || 'safe';
        await mcpIpcHub.setDefaultPermissionMode(nextPerm);
        notify(`新建会话默认权限已切换为「${permLabelMap[nextPerm]}」`);
      } else if (commandId === 'create-checkpoint') {
        setActiveMainView('code');
        if (!win.isDestroyed()) {
          win.webContents.send('shell:command', { type: 'create-session-checkpoint' });
        }
      } else if (commandId === 'toggle-app-theme') {
        desktopPrefs.appTheme = desktopPrefs.appTheme === 'light' ? 'dark' : 'light';
        syncNativeTheme();
        await applyGeminiVisualTheme({ forceReapply: false });
        const snap = mcpIpcHub ? mcpIpcHub.getSnapshotData() : {};
        const pendingCount = Array.isArray(snap.executionHistory)
          ? snap.executionHistory.filter((item) => item.status === 'pending-approval').length
          : 0;
        syncHandleViewState(pendingCount);
        persistWindowPrefs();
        scheduleEmitState();
        notify(
          desktopPrefs.appTheme === 'light'
            ? '已切换为 Visual Studio Light 浅色主题'
            : '已切换为 Visual Studio Dark 深色主题'
        );
      } else if (commandId.startsWith('open-studio:')) {
        const page = commandId.slice('open-studio:'.length) || 'general';
        studioCenterOpen = true;
        layoutGeminiView();
        scheduleEmitState();
        if (!win.isDestroyed()) {
          win.webContents.send('shell:command', { type: 'open-studio', page });
        }
      } else if (commandId === 'switch-workspace' && arg) {
        try {
          await backendManager.dashboardRequest('POST', '/api/workspaces/primary', { alias: arg });
        } catch {
          // ignore
        }
        await mcpIpcHub.refreshBackendOverview().catch(() => {});
        scheduleEmitState();
        setActiveMainView('code');
        if (!win.isDestroyed()) {
          win.webContents.send('shell:command', { type: 'switch-session-workspace', alias: arg });
        }
      } else if (commandId === 'restart-proxy') {
        notify('正在重启本地工具服务...', 'warn');
        await backendManager.restartProxy();
        mcpClient.resetCache();
        await mcpClient.listTools(true).catch(() => {});
        mcpIpcHub.pushBridgeConfig();
        scheduleEmitState();
        notify('本地工具服务已重启并刷新能力清单');
      } else if (commandId === 'reload-gemini') {
        if (activeMainView !== 'web') setActiveMainView('web');
        if (!geminiView.webContents.isDestroyed()) geminiView.webContents.reload();
      }
      return { ok: true };
    },
  });

  function persistWindowPrefs() {
    if (isIsolatedTest || win.isDestroyed()) return;
    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    saveWindowState({
      ...bounds,
      isMaximized: win.isMaximized(),
      drawerOpen,
      drawerWidth: preferredDrawerWidth,
      activeMainView,
      sidebarCollapsed,
      ...desktopPrefs,
    });
  }

  async function detectClipboardPlan(forceTrigger = false, bypassSuppress = false) {
    if (clipboardDetecting || studioCenterOpen || win.isDestroyed()) return;
    if (!(isIsolatedTest && bypassSuppress) && Date.now() < suppressClipboardUntil) return;
    clipboardDetecting = true;
    try {
      const txt = (await readClipboardTextSafe()).trim();
      if (!txt || txt === '[object Promise]' || txt.length < 12 || txt.length > 80000) return;
      const hash = crypto.createHash('sha1').update(txt, 'utf8').digest('hex');
      if (hash === lastClipboardPlanHash) return;
      lastClipboardPlanHash = hash;
      if (activeMainView === 'web' || forceTrigger) {
        if (!win.isDestroyed()) {
          win.webContents.send('shell:command', {
            type: 'clipboard-plan-detected',
            text: txt,
            hash,
            preview: txt.replace(/\s+/g, ' ').slice(0, 80),
            fromView: activeMainView,
          });
        }
      }
    } catch {
      // ignore
    } finally {
      clipboardDetecting = false;
    }
  }

  function setActiveMainView(nextView) {
    const target = nextView === 'web' ? 'web' : 'code';
    const prev = activeMainView;
    activeMainView = target;
    studioCenterOpen = false;
    layoutGeminiView();
    persistWindowPrefs();
    scheduleEmitState();
    if (target === 'web') {
      void syncClipboardBaseline();
    } else if (target === 'code' && prev === 'web') {
      setTimeout(() => void detectClipboardPlan(true), 120);
    }
    if (mcpIpcHub && typeof mcpIpcHub.checkWorkspaceHandoffsForWeb === 'function') {
      setTimeout(() => mcpIpcHub.checkWorkspaceHandoffsForWeb().catch(() => {}), 150);
    }
    return activeMainView;
  }

  function buildChatAreaScaleCss(scaleValue) {
    const scale = Number(scaleValue);
    if (!Number.isFinite(scale) || scale === 1) return '';
    const bodySize = (14 * scale).toFixed(2);
    const tableSize = (13 * scale).toFixed(2);
    const codeSize = (12.5 * scale).toFixed(2);
    return `
      /* 纯 CSS 对话内容字号缩放（与编码工作台同源，100% 零 JS 注入且不触碰左侧导航栏） */
      bard-sidenav-content .markdown,
      bard-sidenav-content .markdown p,
      bard-sidenav-content .markdown li,
      bard-sidenav-content .model-response-text,
      bard-sidenav-content .model-response-text p,
      bard-sidenav-content .model-response-text li,
      bard-sidenav-content .query-text,
      bard-sidenav-content .query-text p,
      bard-sidenav-content .query-text-line,
      bard-sidenav-content rich-textarea .ql-editor,
      bard-sidenav-content rich-textarea .ql-editor p,
      main .markdown,
      main .markdown p,
      main .markdown li,
      main .model-response-text,
      main .model-response-text p,
      main .model-response-text li,
      main .query-text,
      main .query-text p,
      main .query-text-line,
      main rich-textarea .ql-editor,
      main rich-textarea .ql-editor p {
        font-size: ${bodySize}px !important;
      }

      bard-sidenav-content .markdown table,
      main .markdown table {
        font-size: ${tableSize}px !important;
      }

      bard-sidenav-content pre,
      bard-sidenav-content code,
      bard-sidenav-content .code-block code,
      main pre,
      main code,
      main .code-block code {
        font-size: ${codeSize}px !important;
      }

      bard-sidenav-content :not(pre) > code,
      main :not(pre) > code {
        font-size: 0.9em !important;
      }

      /* 锁定左侧导航栏与浮层保持标准比例 */
      html body bard-sidenav,
      html body bard-sidenav *,
      html body mat-sidenav,
      html body mat-sidenav *,
      html body side-navigation-content,
      html body side-navigation-content *,
      html body nav,
      html body nav *,
      html body [role="navigation"],
      html body [role="navigation"] *,
      html body .cdk-overlay-container,
      html body .cdk-overlay-container * {
        zoom: 1 !important;
      }
    `;
  }

  async function removeCssKeySafe(wc, key) {
    if (!key) return null;
    if (wc && !wc.isDestroyed()) {
      await wc.removeInsertedCSS(key).catch(() => {});
    }
    return null;
  }

  async function clearAppliedThemeCss(wc) {
    insertedThemeCssKey = await removeCssKeySafe(wc, insertedThemeCssKey);
    insertedTypoCssKey = await removeCssKeySafe(wc, insertedTypoCssKey);
    insertedScaleCssKey = await removeCssKeySafe(wc, insertedScaleCssKey);
    appliedThemeMode = 'none';
    appliedTypoEnabled = false;
    appliedScaleCss = '';
  }

  function applyGeminiVisualTheme(options = {}) {
    const forceReapply = Boolean(options && options.forceReapply);
    const nextTask = themeSyncChain
      .catch(() => {})
      .then(async () => {
        const wc = geminiView.webContents;
        if (!wc || wc.isDestroyed()) return;
        const currentUrl = wc.getURL();

        if (forceReapply) {
          await clearAppliedThemeCss(wc);
          // 显式重置 Chromium 持久化 zoomLevel 与 zoomFactor，彻底杜绝左栏缩小残留
          if (!wc.isDestroyed()) {
            wc.setZoomLevel(0);
            wc.setZoomFactor(1);
          }
        }

        // 严守红线：认证域与非 gemini.google.com 域名 100% 零注入
        if (!isGeminiWorkspaceUrl(currentUrl)) {
          await clearAppliedThemeCss(wc);
          return;
        }

        const wantTypo = Boolean(desktopPrefs.syncGeminiTheme);
        const wantThemeMode =
          wantTypo && isGeminiChatThemeRoute(currentUrl)
            ? (desktopPrefs.appTheme === 'light' ? 'light' : 'dark')
            : 'none';
        const wantScaleCss = buildChatAreaScaleCss(desktopPrefs.geminiScale);

        let changed = forceReapply;

        // 第一层：排版规则（仅按需增量切换）
        if (forceReapply || wantTypo !== appliedTypoEnabled) {
          insertedTypoCssKey = await removeCssKeySafe(wc, insertedTypoCssKey);
          if (wantTypo && !wc.isDestroyed()) {
            try {
              const typoCss = fs.readFileSync(path.join(BRIDGE_DIR, 'gemini-typography.css'), 'utf8');
              insertedTypoCssKey = await wc.insertCSS(typoCss);
              appliedTypoEnabled = Boolean(insertedTypoCssKey);
            } catch {
              insertedTypoCssKey = null;
              appliedTypoEnabled = false;
            }
          } else {
            appliedTypoEnabled = false;
          }
          changed = true;
        }

        // 第二层：深浅主题融合规则（仅对话主工作区路由生效，/usage 等官方功能子页自动撤回）
        if (forceReapply || wantThemeMode !== appliedThemeMode) {
          insertedThemeCssKey = await removeCssKeySafe(wc, insertedThemeCssKey);
          if (wantThemeMode !== 'none' && !wc.isDestroyed()) {
            const cssFile = wantThemeMode === 'light' ? 'gemini-theme-light.css' : 'gemini-theme-dark.css';
            try {
              const themeCss = fs.readFileSync(path.join(BRIDGE_DIR, cssFile), 'utf8');
              insertedThemeCssKey = await wc.insertCSS(themeCss);
              appliedThemeMode = insertedThemeCssKey ? wantThemeMode : 'none';
            } catch {
              insertedThemeCssKey = null;
              appliedThemeMode = 'none';
            }
          } else {
            appliedThemeMode = 'none';
          }
          changed = true;
        }

        // 第三层：局部对话区精准缩放（绝不动左栏与导航）
        if (forceReapply || wantScaleCss !== appliedScaleCss) {
          insertedScaleCssKey = await removeCssKeySafe(wc, insertedScaleCssKey);
          if (wantScaleCss && !wc.isDestroyed()) {
            try {
              insertedScaleCssKey = await wc.insertCSS(wantScaleCss);
              appliedScaleCss = insertedScaleCssKey ? wantScaleCss : '';
            } catch {
              insertedScaleCssKey = null;
              appliedScaleCss = '';
            }
          } else {
            appliedScaleCss = '';
          }
          changed = true;
        }

        if (changed && !wc.isDestroyed()) {
          wc.send('bridge:command', { type: 'sync-chat-scope' });
        }
      });
    themeSyncChain = nextTask;
    return nextTask;
  }

  function syncHandleViewState(_pendingCount = 0) {
    if (handleView && !handleView.webContents.isDestroyed()) {
      handleView.setVisible(false);
    }
  }

  function layoutGeminiView() {
    if (win.isDestroyed()) return;
    if (handleView && !handleView.webContents.isDestroyed()) {
      handleView.setVisible(false);
    }
    if (studioCenterOpen || modalOverlayOpen || Boolean(lastLoadError) || activeMainView !== 'web') {
      geminiView.setVisible(false);
      return;
    }
    geminiView.setVisible(true);
    const [contentWidth, contentHeight] = win.getContentSize();
    const viewWidth = Math.max(0, contentWidth - APP_RAIL_WIDTH);
    const viewHeight = Math.max(0, contentHeight - HEADER_HEIGHT);
    geminiView.setBounds({
      x: APP_RAIL_WIDTH,
      y: HEADER_HEIGHT,
      width: viewWidth,
      height: viewHeight,
    });
  }

  async function buildSnapshot() {
    const wc = geminiView.webContents;
    const currentUrl = !wc.isDestroyed() ? wc.getURL() : '';
    const title = !wc.isDestroyed() ? wc.getTitle() : '';
    const isLoading = !wc.isDestroyed() ? wc.isLoading() : false;
    const canGoBack = !wc.isDestroyed() ? wc.navigationHistory.canGoBack() : false;
    const canGoForward = !wc.isDestroyed() ? wc.navigationHistory.canGoForward() : false;
    const isolation = getDomainIsolationState(currentUrl);
    const authStatus = await inspectAuthSessionStatus(geminiSession, wc);

    return {
      url: currentUrl,
      title,
      isLoading,
      canGoBack,
      canGoForward,
      isMaximized: !win.isDestroyed() && win.isMaximized(),
      activeMainView,
      sidebarCollapsed,
      drawerWidth,
      preferredDrawerWidth,
      drawerOpen,
      studioCenterOpen,
      desktopPrefs: { ...desktopPrefs },
      isolation,
      isAuthBlockedOrSignin: isAuthDomain(currentUrl),
      authStatus,
      officialBrowser,
      bridgeAuthState: browserAuthBridge.getState(),
      ...(mcpIpcHub ? mcpIpcHub.getSnapshotData() : {}),
      loadError: lastLoadError,
      profileDir: PROFILE_DIR,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      },
      stealth: {
        userAgent: stealthConfig.userAgent,
        secChUa: stealthConfig.secChUa,
        secChUaFullVersionList: stealthConfig.secChUaFullVersionList,
        autoStartEnabled: false,
      },
    };
  }

  let emitTimer = null;
  function scheduleEmitState() {
    if (emitTimer) clearTimeout(emitTimer);
    emitTimer = setTimeout(async () => {
      if (win.isDestroyed()) return;
      try {
        const snapshot = await buildSnapshot();
        const pendingCount = Array.isArray(snapshot.executionHistory)
          ? snapshot.executionHistory.filter((item) => item.status === 'pending-approval').length
          : 0;
        syncHandleViewState(pendingCount);
        if (!win.isDestroyed()) {
          win.webContents.send('shell:state', snapshot);
        }
      } catch {
        // 忽略窗口销毁过程中的状态推送异常
      }
    }, 60);
  }

  function handleHotkeys(event, input) {
    if (input.type !== 'keyDown') return;
    if ((input.control || input.meta) && !input.alt && !input.shift && input.key.toLowerCase() === 'w') {
      event.preventDefault();
      return;
    }
    if (input.key === 'F5' || ((input.control || input.meta) && !input.alt && input.key.toLowerCase() === 'r')) {
      event.preventDefault();
      if (activeMainView === 'web' && !studioCenterOpen && !modalOverlayOpen && !geminiView.webContents.isDestroyed()) {
        if (input.shift) geminiView.webContents.reloadIgnoringCache();
        else geminiView.webContents.reload();
      }
      return;
    }
    if (input.control && !input.alt && !input.shift && input.key === '1') {
      setActiveMainView('web');
      return;
    }
    if (input.control && !input.alt && !input.shift && input.key === '2') {
      setActiveMainView('code');
      return;
    }
    if (input.control && !input.alt && !input.shift && input.key.toLowerCase() === 'n') {
      setActiveMainView('code');
      if (!win.isDestroyed()) win.webContents.send('shell:command', { type: 'new-code-session' });
      return;
    }
    if (input.control && !input.alt && !input.shift && input.key.toLowerCase() === 'b') {
      if (activeMainView === 'code' && !studioCenterOpen) {
        sidebarCollapsed = !sidebarCollapsed;
        persistWindowPrefs();
        scheduleEmitState();
      }
      return;
    }
    if (input.control && !input.alt && !input.shift && input.key.toLowerCase() === 'k') {
      commandPalette.toggle();
      return;
    }
    if (input.control && !input.alt && !input.shift && input.key === ',') {
      if (!win.isDestroyed()) {
        win.webContents.send('shell:command', { type: 'toggle-studio-center' });
      }
      return;
    }
    if (input.key === 'Escape' && (studioCenterOpen || modalOverlayOpen)) {
      if (!win.isDestroyed()) {
        win.webContents.send('shell:command', { type: 'studio-escape' });
      }
      return;
    }
    if (input.alt && !input.control && !input.shift && input.key.toLowerCase() === 'm') {
      if (!win.isDestroyed()) {
        win.webContents.send('shell:toggle-drawer');
      }
      return;
    }
    if (activeMainView === 'web' && !studioCenterOpen && !modalOverlayOpen) {
      if (input.alt && input.key === 'ArrowLeft') {
        if (!geminiView.webContents.isDestroyed() && geminiView.webContents.navigationHistory.canGoBack()) {
          geminiView.webContents.navigationHistory.goBack();
        }
        return;
      }
      if (input.alt && input.key === 'ArrowRight') {
        if (!geminiView.webContents.isDestroyed() && geminiView.webContents.navigationHistory.canGoForward()) {
          geminiView.webContents.navigationHistory.goForward();
        }
      }
    }
  }

  win.webContents.on('before-input-event', handleHotkeys);
  geminiView.webContents.on('before-input-event', handleHotkeys);

  geminiView.webContents.on('did-start-loading', () => {
    lastLoadError = null;
    layoutGeminiView();
    scheduleEmitState();
  });

  geminiView.webContents.on('did-stop-loading', () => {
    scheduleEmitState();
  });

  geminiView.webContents.on('dom-ready', () => {
    const wc = geminiView.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.setZoomLevel(0);
      wc.setZoomFactor(1);
    }
  });

  geminiView.webContents.on('did-finish-load', async () => {
    const wc = geminiView.webContents;
    if (wc.isDestroyed()) return;
    // 零风控红线：仅做可选视觉主题自适应，绝不注入任何 JS 脚本、CDP 或自动化逻辑
    // did-navigate 已为新文档完成全量初始化；did-finish-load 仅做增量补齐避免二次重插闪烁
    await applyGeminiVisualTheme({ forceReapply: false });
  });

  geminiView.webContents.on('did-navigate', () => {
    lastLoadError = null;
    applyGeminiVisualTheme({ forceReapply: true }).catch(() => {});
    scheduleEmitState();
  });

  geminiView.webContents.on('did-navigate-in-page', () => {
    applyGeminiVisualTheme({ forceReapply: false }).catch(() => {});
    scheduleEmitState();
  });

  geminiView.webContents.on('page-title-updated', () => {
    scheduleEmitState();
  });

  geminiView.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 为 ERR_ABORTED（正常重定向或页面中断），不视为失败
    if (!isMainFrame || errorCode === -3) return;
    lastLoadError = {
      errorCode,
      errorDescription,
      url: validatedURL,
    };
    layoutGeminiView();
    scheduleEmitState();
  });

  const clipboardWatchTimer = setInterval(() => {
    if (!win || win.isDestroyed() || isClosing) return;
    if (!win.isFocused() || studioCenterOpen) return;
    if (activeMainView === 'web') {
      void detectClipboardPlan(true);
    }
  }, 750);

  const handoffWatchTimer = setInterval(() => {
    if (!win || win.isDestroyed() || isClosing) return;
    if (!win.isFocused() || studioCenterOpen) return;
    if (mcpIpcHub && typeof mcpIpcHub.checkWorkspaceHandoffsForWeb === 'function') {
      mcpIpcHub.checkWorkspaceHandoffsForWeb().catch(() => {});
    }
  }, 2600);

  win.on('focus', () => {
    if (!studioCenterOpen) {
      if (activeMainView === 'web') {
        void detectClipboardPlan(false);
      } else {
        void syncClipboardBaseline();
      }
      if (mcpIpcHub && typeof mcpIpcHub.checkWorkspaceHandoffsForWeb === 'function') {
        mcpIpcHub.checkWorkspaceHandoffsForWeb().catch(() => {});
      }
    }
  });
  win.on('closed', () => {
    clearInterval(clipboardWatchTimer);
    clearInterval(handoffWatchTimer);
  });
  win.on('resize', layoutGeminiView);
  win.on('maximize', () => {
    layoutGeminiView();
    scheduleEmitState();
  });
  win.on('unmaximize', () => {
    layoutGeminiView();
    scheduleEmitState();
  });

  win.on('close', (event) => {
    if (!forceQuit && desktopPrefs.minimizeToTray) {
      event.preventDefault();
      if (trayController) trayController.ensureTray();
      win.hide();
      return;
    }
    if (isClosing) return;
    event.preventDefault();
    isClosing = true;
    browserAuthBridge.cancel();
    mcpIpcHub.dispose();
    commandPalette.destroy();
    if (trayController) trayController.destroy();

    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    saveWindowState({
      ...bounds,
      isMaximized: win.isMaximized(),
      drawerOpen,
      drawerWidth: preferredDrawerWidth,
      activeMainView,
      sidebarCollapsed,
      ...desktopPrefs,
    });

    geminiSession.cookies
      .flushStore()
      .catch(() => {})
      .finally(() => {
        if (!win.isDestroyed()) {
          win.destroy();
        }
      });
  });

  // 注册主壳 IPC（清理旧 handler 以防重复）
  const channels = [
    'shell:minimize',
    'shell:toggle-maximize',
    'shell:close',
    'shell:relaunch',
    'shell:set-drawer-width',
    'shell:set-studio-mode',
    'shell:set-modal-open',
    'shell:set-sidebar-collapsed',
    'shell:create-shortcut',
    'view:set-main',
    'clipboard:read-text',
    'shell:open-palette',
    'handle:toggle',
    'prefs:update',
    'nav:back',
    'nav:forward',
    'nav:reload',
    'nav:home',
    'nav:signin',
    'nav:clear-cache',
    'auth:browser-start',
    'auth:browser-sync',
    'auth:browser-cancel',
    'auth:browser-reset',
    'diag:get',
    'diag:copy',
  ];
  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle('shell:minimize', () => {
    if (!win.isDestroyed()) win.minimize();
  });

  ipcMain.handle('shell:toggle-maximize', () => {
    if (win.isDestroyed()) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });

  ipcMain.handle('shell:close', () => {
    if (!win.isDestroyed()) win.close();
  });

  ipcMain.handle('shell:open-palette', () => {
    commandPalette.toggle();
  });

  ipcMain.handle('prefs:update', async (_event, partial) => {
    if (partial && typeof partial === 'object') {
      if (typeof partial.minimizeToTray === 'boolean') {
        desktopPrefs.minimizeToTray = partial.minimizeToTray;
      }
      if (typeof partial.globalHotkeyEnabled === 'boolean') {
        desktopPrefs.globalHotkeyEnabled = partial.globalHotkeyEnabled;
      }
      if (partial.appTheme === 'dark' || partial.appTheme === 'light') {
        desktopPrefs.appTheme = partial.appTheme;
      }
      if (typeof partial.syncGeminiTheme === 'boolean') {
        desktopPrefs.syncGeminiTheme = partial.syncGeminiTheme;
      }
      // 兼容旧版偏好字段
      if (partial.geminiTheme === 'native') {
        desktopPrefs.syncGeminiTheme = false;
      } else if (partial.geminiTheme === 'studio-dark') {
        desktopPrefs.syncGeminiTheme = true;
      }
      if (partial.geminiScale !== undefined) {
        const s = Number(partial.geminiScale);
        if (s === 0.85 || s === 0.92 || s === 1) {
          desktopPrefs.geminiScale = s;
        }
      }
      if (trayController) {
        if (desktopPrefs.minimizeToTray || desktopPrefs.globalHotkeyEnabled) {
          trayController.ensureTray();
        } else {
          trayController.destroy();
        }
        trayController.updateShortcut(desktopPrefs.globalHotkeyEnabled, desktopPrefs.globalHotkey);
      }
      syncNativeTheme();
      await applyGeminiVisualTheme({ forceReapply: false });
      const snap = mcpIpcHub ? mcpIpcHub.getSnapshotData() : {};
      const pendingCount = Array.isArray(snap.executionHistory)
        ? snap.executionHistory.filter((item) => item.status === 'pending-approval').length
        : 0;
      syncHandleViewState(pendingCount);
      persistWindowPrefs();
      scheduleEmitState();
    }
    return { ...desktopPrefs };
  });

  ipcMain.handle('shell:relaunch', async () => {
    forceQuit = true;
    browserAuthBridge.cancel();
    mcpIpcHub.dispose();
    commandPalette.destroy();
    if (trayController) trayController.destroy();
    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    saveWindowState({
      ...bounds,
      isMaximized: win.isMaximized(),
      drawerOpen,
      drawerWidth: preferredDrawerWidth,
      activeMainView,
      sidebarCollapsed,
      ...desktopPrefs,
    });
    await geminiSession.cookies.flushStore().catch(() => {});
    if (backendManager) {
      await backendManager.stop().catch(() => {});
    }
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('shell:set-drawer-width', (_event, width) => {
    const nextWidth = Number(width);
    if (Number.isFinite(nextWidth) && nextWidth > COLLAPSED_DRAWER_WIDTH) {
      drawerOpen = true;
      drawerWidth = Math.max(320, Math.min(960, Math.round(nextWidth)));
      preferredDrawerWidth = drawerWidth;
      persistWindowPrefs();
    } else {
      drawerOpen = false;
      drawerWidth = COLLAPSED_DRAWER_WIDTH;
    }
    layoutGeminiView();
    scheduleEmitState();
    return drawerWidth;
  });

  ipcMain.handle('handle:toggle', () => {
    if (studioCenterOpen) return { ok: false, drawerOpen };
    drawerOpen = !drawerOpen;
    drawerWidth = drawerOpen ? preferredDrawerWidth : COLLAPSED_DRAWER_WIDTH;
    layoutGeminiView();
    scheduleEmitState();
    return { ok: true, drawerOpen, drawerWidth };
  });

  ipcMain.handle('shell:set-studio-mode', (_event, open) => {
    studioCenterOpen = Boolean(open);
    layoutGeminiView();
    scheduleEmitState();
    return { ok: true, studioCenterOpen };
  });

  ipcMain.handle('shell:set-modal-open', (_event, open) => {
    modalOverlayOpen = Boolean(open);
    layoutGeminiView();
    return { ok: true, modalOverlayOpen };
  });

  ipcMain.handle('view:set-main', async (_event, viewName) => {
    const prev = activeMainView;
    const active = setActiveMainView(viewName);
    if (active === 'web' && prev !== 'web') {
      await syncClipboardBaseline();
    }
    return { ok: true, activeMainView: active };
  });

  ipcMain.handle('shell:set-sidebar-collapsed', (_event, collapsed) => {
    sidebarCollapsed = Boolean(collapsed);
    persistWindowPrefs();
    scheduleEmitState();
    return { ok: true, sidebarCollapsed };
  });

  ipcMain.handle('shell:create-shortcut', async (_event, scopeInput) => {
    if (process.platform !== 'win32') {
      return { ok: false, error: '当前系统不支持创建 Windows .lnk 快捷方式' };
    }
    const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'create-shortcut.ps1');
    if (!fs.existsSync(scriptPath)) {
      return { ok: false, error: `未找到快捷方式脚本：${scriptPath}` };
    }
    const allowedScopes = new Set(['Desktop', 'ProjectRoot', 'StartMenu']);
    const rawList = Array.isArray(scopeInput) ? scopeInput : [scopeInput];
    const scopes = rawList.filter((s) => typeof s === 'string' && allowedScopes.has(s));
    if (scopes.length === 0) scopes.push('Desktop');

    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-Scope',
          scopes.join(','),
          '-RootDir',
          PROJECT_ROOT,
          '-Json',
        ],
        { windowsHide: true, encoding: 'utf8', timeout: 15000 },
        (err, stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: String(stderr || err.message || err).trim() });
            return;
          }
          try {
            const parsed = JSON.parse(String(stdout || '').trim().split(/\r?\n/).pop() || '{}');
            resolve({ ok: Boolean(parsed.ok), ...parsed });
          } catch (parseErr) {
            resolve({ ok: true, raw: String(stdout || '').trim() });
          }
        }
      );
    });
  });

  ipcMain.handle('clipboard:read-text', async () => readClipboardTextSafe());

  ipcMain.handle('nav:back', () => {
    const wc = geminiView.webContents;
    if (!wc.isDestroyed() && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    }
  });

  ipcMain.handle('nav:forward', () => {
    const wc = geminiView.webContents;
    if (!wc.isDestroyed() && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  });

  ipcMain.handle('nav:reload', () => {
    const wc = geminiView.webContents;
    if (!wc.isDestroyed()) wc.reload();
  });

  ipcMain.handle('nav:home', () => {
    const wc = geminiView.webContents;
    if (!wc.isDestroyed()) wc.loadURL(GEMINI_HOME_URL);
  });

  ipcMain.handle('nav:signin', () => {
    const wc = geminiView.webContents;
    if (!wc.isDestroyed()) wc.loadURL(GOOGLE_SIGNIN_URL);
  });

  ipcMain.handle('nav:clear-cache', async () => {
    await geminiSession.clearCache();
    const wc = geminiView.webContents;
    if (!wc.isDestroyed()) wc.reload();
  });

  ipcMain.handle('auth:browser-start', async () => browserAuthBridge.start());
  ipcMain.handle('auth:browser-sync', async () => browserAuthBridge.syncNow());
  ipcMain.handle('auth:browser-cancel', () => browserAuthBridge.cancel());
  ipcMain.handle('auth:browser-reset', () => browserAuthBridge.resetTrustedProfile());

  ipcMain.handle('diag:get', async () => buildSnapshot());

  ipcMain.handle('diag:copy', async (_event, text) => {
    if (typeof text === 'string' && text.length > 0) {
      await writeClipboardTextSafe(text);
      return true;
    }
    return false;
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')).then(() => {
    layoutGeminiView();
    if (showWindow) {
      win.show();
      win.setAlwaysOnTop(true);
      win.moveTop();
      win.focus();
      setTimeout(() => {
        if (!win.isDestroyed()) win.setAlwaysOnTop(false);
      }, 400);
    }
    geminiView.webContents.loadURL(effectiveGeminiUrl);
    if (mcpIpcHub && typeof mcpIpcHub.checkWorkspaceHandoffsForWeb === 'function') {
      setTimeout(() => mcpIpcHub.checkWorkspaceHandoffsForWeb().catch(() => {}), 900);
    }
    scheduleEmitState();
  });

  return {
    win,
    geminiView,
    layoutGeminiView,
    mcpIpcHub,
    scheduleEmitState,
    detectClipboardPlan,
    syncClipboardBaseline,
    setActiveMainView,
    getActiveMainView: () => activeMainView,
    getGeminiViewVisible: () => Boolean(geminiView && !geminiView.webContents.isDestroyed() && geminiView.getVisible()),
    getCommandPalettePayload: () => commandPalette.getCommandsPayload ? commandPalette.getCommandsPayload() : null,
  };
}

module.exports = {
  HEADER_HEIGHT,
  DEFAULT_DRAWER_WIDTH,
  COLLAPSED_DRAWER_WIDTH,
  createMainWindow,
};
