const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell, clipboard, ClipboardItem, Menu, nativeImage } = require('electron');
const {
  IS_PORTABLE,
  PROJECT_ROOT,
  DESKTOP_ROOT,
  PROFILE_DIR,
  STUDIO_CONFIG_PATH,
  BRIDGE_DIR,
} = require('./paths');
const { isGeminiWorkspaceUrl } = require('./google-auth');
const { classifyToolRisk } = require('./mcp-client');
const { buildToolCallDiffPreview, parseUnifiedDiff, isSensitivePath, resolveSafeWorkspaceFile } = require('./diff-engine');
const { buildStarterPrompt, buildGemInstructionsPrompt } = require('../bridge/bridge-parser');
const {
  inspectWorkspaceHandoff,
  readWorkspaceHandoffContent,
  scanAllWorkspacesHandoffs,
  copyFileToWindowsClipboard,
  buildWebHandoffCopyText,
  buildImportHandoffPrompt,
  buildExportHandoffPrompt,
  writeQuickHandoffSnapshot,
  getWorkspaceGitBranch,
  resolveWorkspaceFromFilePath,
} = require('./handoff-manager');
const { validateSelectorsObject, runStartupHealthCheck } = require('./health-check');
const { createSecretStore } = require('./secret-store');
const { createGeminiApiEngine, fetchAvailableModels } = require('./engines/gemini-api-engine');
const { createOpenAiCompatEngine } = require('./engines/openai-compat-engine');
const { createStreamCommandRunner } = require('./stream-command-runner');
const {
  listWorkspaceDir,
  readWorkspaceFilePreview,
  rollbackWorkspaceFile,
  validateLocalPreviewUrl,
  probeLocalDevPorts,
  createLocalPreviewServer,
  createDevPreviewProxyManager,
} = require('./workspace-explorer');
const { createCodeOrchestrator } = require('./code-orchestrator');

const SELECTORS_PATH = path.join(BRIDGE_DIR, 'selectors.json');

let APP_VERSION = '3.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, 'package.json'), 'utf8'));
  if (pkg && pkg.version) APP_VERSION = String(pkg.version);
} catch {
  // ignore
}

function loadSelectors() {
  try {
    const raw = fs.readFileSync(SELECTORS_PATH, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const check = validateSelectorsObject(parsed);
    return check.ok ? parsed : null;
  } catch {
    return null;
  }
}

function createMcpIpcHub({
  backendManager,
  mcpClient,
  getMainWindow,
  getGeminiView,
  getOfficialBrowser,
  markInternalClipboardText = () => {},
  syncClipboardBaseline = async () => {},
  testOptions = null,
  onStateUpdated,
}) {
  let selectors = loadSelectors() || {};
  let selectorsWatcher = null;
  let selectorsWatchTimer = null;
  let lastSelectorsWatchError = '';
  let cachedHealthReport = null;
  let currentMode = 'safe';
  let injectWorkflowRules = true;
  let mcpDirty = false;
  let primaryWorkspace = '';
  let primaryGitBranch = '';
  let primaryIsGit = false;
  let mountedWorkspaces = [];
  let workspacePaths = {};
  let workspaceRows = [];
  let executionHistory = [];
  let lastGuardAlert = '';
  let bridgeSettings = {
    paused: false,
    autoExecuteReadOnly: true,
    autoSendResults: true,
    autoInjectOnNewChat: false,
    autoAnchorUserPrompt: true,
  };
  let knownHandoffMtimes = new Map();
  let dismissedHandoffKeys = new Set();
  let handoffInitialized = false;

  async function writeClipboardTextAsync(text) {
    const str = String(text || '');
    markInternalClipboardText(str);
    await Promise.resolve(clipboard.writeText(str));
  }

  function markInternalHandoffWritten(filePath, { alias = '', notifyWeb = false } = {}) {
    if (!filePath) return;
    try {
      const resolved = path.resolve(String(filePath));
      if (!fs.existsSync(resolved)) return;
      const stat = fs.statSync(resolved);
      const items = scanAllWorkspacesHandoffs(workspacePaths, primaryWorkspace);
      for (const it of items) {
        if (it && it.filePath) {
          knownHandoffMtimes.set(path.resolve(it.filePath), it.mtimeMs);
        }
      }
      knownHandoffMtimes.set(resolved, stat.mtimeMs);
      dismissedHandoffKeys.add(`${resolved}:${stat.mtimeMs}`);
      handoffInitialized = true;
      if (notifyWeb) {
        let builtItem = items.find((it) => it && path.resolve(it.filePath) === resolved) || null;
        if (!builtItem) {
          let title = path.basename(resolved);
          try {
            const raw = fs.readFileSync(resolved, 'utf8');
            const m = raw.match(/^#\s+(.+)$/m);
            if (m && m[1]) title = m[1].trim().slice(0, 60);
          } catch {
            // ignore
          }
          const wsRoot =
            path.basename(path.dirname(resolved)) === '.agent-handoff'
              ? path.dirname(path.dirname(resolved))
              : path.dirname(resolved);
          builtItem = {
            alias: alias || path.basename(wsRoot),
            workspaceRoot: wsRoot,
            filePath: resolved,
            mtimeMs: stat.mtimeMs,
            updatedAt: '',
            sizeBytes: stat.size,
            title,
            isPrimary: alias ? alias === primaryWorkspace : true,
          };
        }
        const allList = items.length ? items : [builtItem];
        const mw = typeof getMainWindow === 'function' ? getMainWindow() : null;
        if (mw && !mw.isDestroyed()) {
          mw.webContents.send('shell:command', {
            type: 'web-handoff-detected',
            item: builtItem,
            allItems: allList,
            forView: 'web',
            source: 'internal-export',
          });
        }
      }
    } catch {
      // ignore
    }
  }

  function resolveHandoffTarget(arg = '') {
    const rawPath =
      typeof arg === 'string'
        ? arg
        : arg && typeof arg === 'object'
        ? arg.workspacePath || ''
        : '';
    const trimmed = String(rawPath || '').trim();
    if (trimmed && fs.existsSync(trimmed)) {
      const resolved = path.resolve(trimmed);
      const matched = resolveWorkspaceFromFilePath(resolved, workspacePaths);
      const alias = matched.alias || path.basename(resolved);
      const row = matched.alias
        ? workspaceRows.find((r) => r && r.alias === matched.alias)
        : workspaceRows.find((r) => r && r.path && path.resolve(r.path) === resolved);
      return {
        workspacePath: matched.workspaceRoot || resolved,
        alias,
        gitBranch: (row && row.git_branch) || getWorkspaceGitBranch(matched.workspaceRoot || resolved),
      };
    }
    const priPath = primaryWorkspace ? workspacePaths[primaryWorkspace] : '';
    return {
      workspacePath: priPath,
      alias: primaryWorkspace,
      gitBranch: primaryGitBranch,
    };
  }

  // ---- 密钥存储、原生 Gemini API 引擎与会话编排器 ----
  const secretStore = createSecretStore(
    testOptions && testOptions.secretsFilePath ? { filePath: testOptions.secretsFilePath } : {}
  );
  const apiEngine = createGeminiApiEngine();
  const openaiCompatEngine = createOpenAiCompatEngine();
  const streamCommandRunner = createStreamCommandRunner();
  const localPreviewServer = createLocalPreviewServer();
  const devPreviewProxy = createDevPreviewProxyManager();
  let codeOrchestrator = null;

  function emitCodeEvent(payload) {
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (win && !win.isDestroyed()) {
      win.webContents.send('code:event', payload);
    }
  }

  codeOrchestrator = createCodeOrchestrator({
    ...(testOptions && testOptions.sessionsDir ? { sessionsDir: testOptions.sessionsDir } : {}),
    ...(testOptions && testOptions.usageStatsPath ? { usageStatsPath: testOptions.usageStatsPath } : {}),
    ...(testOptions && testOptions.engineConfigPath ? { engineConfigPath: testOptions.engineConfigPath } : {}),
    secretStore,
    apiEngine,
    openaiCompatEngine,
    mcpClient,
    backendManager,
    streamCommandRunner,
    getWorkspaceContext: () => ({
      primaryWorkspace,
      mountedWorkspaces: [...mountedWorkspaces],
      workspacePaths: { ...workspacePaths },
      primaryGitBranch,
      policyMode: currentMode,
    }),
    onEmitEvent: (ev) => {
      emitCodeEvent(ev);
      if (ev && (ev.type === 'sessions-changed' || ev.type === 'quota-updated' || ev.type === 'config-updated' || ev.type === 'session-updated')) {
        emitState();
      }
    },
  });

  function emitState() {
    if (typeof onStateUpdated === 'function') {
      onStateUpdated();
    }
  }

  function runHealthCheckNow() {
    cachedHealthReport = runStartupHealthCheck({
      isPortable: IS_PORTABLE,
      projectRoot: PROJECT_ROOT,
      desktopRoot: DESKTOP_ROOT,
      profileDir: PROFILE_DIR,
      studioConfigPath: STUDIO_CONFIG_PATH,
      bridgeDir: BRIDGE_DIR,
      officialBrowser: typeof getOfficialBrowser === 'function' ? getOfficialBrowser() : {},
      backendStatus: backendManager.getStatus(),
    });
    return cachedHealthReport;
  }

  function startSelectorsWatcher() {
    if (selectorsWatcher) return;
    try {
      selectorsWatcher = fs.watch(SELECTORS_PATH, () => {
        if (selectorsWatchTimer) clearTimeout(selectorsWatchTimer);
        selectorsWatchTimer = setTimeout(() => {
          const nextSel = loadSelectors();
          if (nextSel) {
            selectors = nextSel;
            lastSelectorsWatchError = '';
            pushBridgeConfig();
            runHealthCheckNow();
            emitState();
          } else {
            lastSelectorsWatchError = 'selectors.json 格式或字段校验未通过，已保留上一次可用配置';
            runHealthCheckNow();
            emitState();
          }
        }, 350);
      });
    } catch {
      // 忽略目录监听异常
    }
  }

  function dispose() {
    if (selectorsWatchTimer) {
      clearTimeout(selectorsWatchTimer);
      selectorsWatchTimer = null;
    }
    if (selectorsWatcher) {
      try {
        selectorsWatcher.close();
      } catch {
        // 忽略关闭异常
      }
      selectorsWatcher = null;
    }
    if (localPreviewServer) {
      localPreviewServer.close();
      devPreviewProxy.close();
    }
  }

  function sendCommandToGemini(_cmd) {
    // 零风控红线：已停用对 gemini.google.com 的自动化 JS 注入与命令投递
    return false;
  }

  function syncWorkspaceMetadata(wsPayload) {
    if (!wsPayload || typeof wsPayload !== 'object') return;
    primaryWorkspace = wsPayload.primary || '';
    mountedWorkspaces = Array.isArray(wsPayload.mounted) ? wsPayload.mounted : [];
    if (Array.isArray(wsPayload.workspaces)) {
      workspaceRows = wsPayload.workspaces;
      const nextPaths = {};
      for (const w of wsPayload.workspaces) {
        if (w && w.alias && w.path) {
          nextPaths[w.alias] = w.path;
        }
      }
      workspacePaths = nextPaths;
      const priRow = wsPayload.workspaces.find((w) => w.alias === primaryWorkspace);
      primaryGitBranch = priRow && priRow.git_branch ? priRow.git_branch : '';
      primaryIsGit = Boolean(priRow && priRow.is_git);
    }
  }

  function buildToolRiskMap() {
    const map = {};
    for (const t of mcpClient.getCachedTools()) {
      map[t.name] = t.risk || classifyToolRisk(t.name);
    }
    return map;
  }

  function buildBridgeConfigPayload() {
    const tools = mcpClient.getCachedTools();
    const starterPrompt = buildStarterPrompt({
      primaryWorkspace,
      mountedWorkspaces,
      mode: currentMode,
      tools,
    });
    return {
      mode: currentMode,
      primaryWorkspace,
      mountedWorkspaces: [...mountedWorkspaces],
      selectors,
      settings: { ...bridgeSettings },
      toolRiskMap: buildToolRiskMap(),
      starterPrompt,
    };
  }

  function pushBridgeConfig() {
    sendCommandToGemini({
      type: 'config-update',
      payload: buildBridgeConfigPayload(),
    });
  }

  async function refreshBackendOverview() {
    const status = backendManager.getStatus();
    if (!status.dashboardRunning) return null;
    try {
      const [ov, wsFull] = await Promise.all([
        backendManager.dashboardRequest('GET', '/api/overview'),
        backendManager.dashboardRequest('GET', '/api/workspaces').catch(() => null),
      ]);
      if (ov && ov.policy) {
        if (ov.policy.mode) currentMode = ov.policy.mode;
        if (typeof ov.policy.inject_workflow_rules === 'boolean') {
          injectWorkflowRules = ov.policy.inject_workflow_rules;
        }
      }
      if (ov && ov.proxy) {
        mcpDirty = Boolean(ov.proxy.dirty);
      }
      if (wsFull) {
        syncWorkspaceMetadata(wsFull);
      } else if (ov && ov.workspaces) {
        syncWorkspaceMetadata(ov.workspaces);
      }
      if (ov && ov.proxy && ov.proxy.running && mcpClient.getCachedTools().length === 0) {
        await mcpClient.listTools(false).catch(() => {});
      }
      pushBridgeConfig();
      runHealthCheckNow();
      return ov;
    } catch {
      return null;
    }
  }

  function upsertHistory(record) {
    const idx = executionHistory.findIndex((item) => item.callId === record.callId);
    if (idx >= 0) {
      executionHistory[idx] = { ...executionHistory[idx], ...record };
    } else {
      executionHistory.unshift(record);
      if (executionHistory.length > 100) {
        executionHistory = executionHistory.slice(0, 100);
      }
    }
  }

  function getPrimaryHandoffStatus() {
    const priPath = primaryWorkspace ? workspacePaths[primaryWorkspace] : '';
    return inspectWorkspaceHandoff(priPath, primaryWorkspace);
  }

  function getSnapshotData() {
    const tools = mcpClient.getCachedTools();
    if (!cachedHealthReport) {
      runHealthCheckNow();
    }
    return {
      appVersion: APP_VERSION,
      isPortable: IS_PORTABLE,
      backendStatus: backendManager.getStatus(),
      policyMode: currentMode,
      injectWorkflowRules,
      mcpDirty,
      primaryWorkspace,
      primaryGitBranch,
      primaryIsGit,
      mountedWorkspaces,
      workspaceRows,
      toolCount: tools.length,
      executionHistory: executionHistory.slice(0, 50),
      bridgeSettings: { ...bridgeSettings },
      lastGuardAlert,
      handoffStatus: getPrimaryHandoffStatus(),
      healthReport: cachedHealthReport,
      selectorsWatchError: lastSelectorsWatchError,
      engineStatus: {
        secretStatus: secretStore.getSecretStatus(),
        engineConfig: codeOrchestrator.getEngineConfig(),
        quotaSummary: codeOrchestrator.getQuotaSummary(),
        modelCatalog: codeOrchestrator.getModelCatalog(),
      },
    };
  }

  function formatAttachedFilesForGemini(filePaths = []) {
    const blocks = [];
    for (const rawPath of filePaths.slice(0, 8)) {
      if (!rawPath || typeof rawPath !== 'string') continue;
      const resolved = path.resolve(rawPath);
      if (isSensitivePath(resolved)) {
        blocks.push(`- [已拦截敏感文件] ${path.basename(resolved)}`);
        continue;
      }

      // 优先映射为 @工作区别名/相对路径
      let matchedAlias = '';
      let matchedRel = '';
      for (const [alias, rootStr] of Object.entries(workspacePaths)) {
        const root = path.resolve(rootStr);
        if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) {
          matchedAlias = alias;
          matchedRel = path.relative(root, resolved).replace(/\\/g, '/');
          break;
        }
      }

      if (matchedAlias) {
        const ref = matchedRel ? `@${matchedAlias}/${matchedRel}` : `@${matchedAlias}`;
        blocks.push(`- 工作区引用：\`${ref}\``);
      } else {
        try {
          const stat = fs.statSync(resolved);
          if (stat.isDirectory()) {
            blocks.push(`- 外部目录：\`${resolved}\``);
          } else if (stat.size <= 64 * 1024) {
            const content = fs.readFileSync(resolved, 'utf8').slice(0, 5000);
            blocks.push(`- 外部文件 \`${path.basename(resolved)}\`（${resolved}）：\n\`\`\`\n${content}\n\`\`\``);
          } else {
            blocks.push(`- 外部文件：\`${resolved}\`（${Math.round(stat.size / 1024)} KB）`);
          }
        } catch {
          blocks.push(`- 路径：\`${resolved}\``);
        }
      }
    }

    if (!blocks.length) return '';
    return `请参考以下附加工程文件上下文：\n${blocks.join('\n')}`;
  }

  async function switchPolicyMode(modeOrConfig) {
    const body =
      typeof modeOrConfig === 'string'
        ? { mode: modeOrConfig }
        : modeOrConfig && typeof modeOrConfig === 'object'
        ? modeOrConfig
        : {};
    const res = await backendManager.dashboardRequest('POST', '/api/policy', body);
    if (res && res.mode) currentMode = res.mode;
    // 与新建会话默认权限（engine-config.defaultPermissionMode）保持单一口径：policy 切换同步写入
    if (res && res.mode && body && typeof body.mode === 'string') {
      try {
        const curCfg = codeOrchestrator.getEngineConfig();
        if (res.mode === 'turbo' && curCfg.defaultPermissionMode !== 'turbo') {
          codeOrchestrator.saveEngineConfig({ defaultPermissionMode: 'turbo' });
        } else if (res.mode !== 'turbo' && curCfg.defaultPermissionMode === 'turbo') {
          codeOrchestrator.saveEngineConfig({ defaultPermissionMode: 'safe' });
        }
      } catch {
        // 同步失败不影响策略切换本身
      }
    }
    if (res && typeof res.inject_workflow_rules === 'boolean') {
      injectWorkflowRules = res.inject_workflow_rules;
    }
    pushBridgeConfig();
    emitState();
    return res;
  }

  async function setDefaultPermissionMode(permMode) {
    const valid = ['read_only', 'safe', 'turbo'].includes(permMode) ? permMode : 'safe';
    codeOrchestrator.saveEngineConfig({ defaultPermissionMode: valid });
    const mappedPolicy = valid === 'turbo' ? 'turbo' : 'safe';
    try {
      await backendManager.dashboardRequest('POST', '/api/policy', { mode: mappedPolicy });
      currentMode = mappedPolicy;
    } catch {
      currentMode = mappedPolicy;
    }
    pushBridgeConfig();
    emitState();
    return { ok: true, permissionMode: valid, policyMode: currentMode };
  }

  async function togglePause(paused) {
    const nextPaused = typeof paused === 'boolean' ? paused : !bridgeSettings.paused;
    bridgeSettings = { ...bridgeSettings, paused: nextPaused };
    if (!nextPaused) {
      lastGuardAlert = '';
    } else {
      sendCommandToGemini({ type: 'emergency-stop' });
    }
    pushBridgeConfig();
    emitState();
    return { ok: true, paused: nextPaused };
  }

  async function injectStarter({ autoSend = false, newChat = false } = {}) {
    const gv = typeof getGeminiView === 'function' ? getGeminiView() : null;
    const currentUrl = gv && gv.webContents && !gv.webContents.isDestroyed() ? gv.webContents.getURL() : '';
    if (!isGeminiWorkspaceUrl(currentUrl)) {
      return {
        ok: false,
        error: '请先使用右侧「用官方 Chrome 安全登录」进入已登录的 Gemini 对话页面后再注入上下文',
      };
    }

    await refreshBackendOverview();
    if (!mountedWorkspaces.length) {
      return {
        ok: false,
        error: '当前尚未挂载任何工作区，请先在「工作区」标签中勾选至少一个工作区',
      };
    }
    const tools = await mcpClient.listTools(false).catch(() => mcpClient.getCachedTools());
    const promptText = buildStarterPrompt({
      primaryWorkspace,
      mountedWorkspaces,
      mode: currentMode,
      tools,
    });
    const sent = sendCommandToGemini({
      type: newChat ? 'new-chat-and-inject' : 'inject-text',
      text: promptText,
      autoSend: Boolean(autoSend),
    });
    return {
      ok: sent,
      charCount: promptText.length,
      toolCount: tools.length,
      autoSend: Boolean(autoSend),
      error: sent ? '' : '当前页面尚未就绪，请稍候 1 秒重试',
    };
  }

  async function importHandoffToGemini({ autoSend = false, newChat = false } = {}) {
    await refreshBackendOverview();
    const priPath = primaryWorkspace ? workspacePaths[primaryWorkspace] : '';
    const tools = await mcpClient.listTools(false).catch(() => mcpClient.getCachedTools());
    const built = buildImportHandoffPrompt(priPath, primaryWorkspace, {
      mountedWorkspaces,
      tools,
    });
    if (!built.ok) {
      return { ok: false, error: built.error };
    }
    const gv = typeof getGeminiView === 'function' ? getGeminiView() : null;
    const currentUrl = gv && gv.webContents && !gv.webContents.isDestroyed() ? gv.webContents.getURL() : '';
    if (!isGeminiWorkspaceUrl(currentUrl)) {
      return {
        ok: false,
        error: '请先进入已登录的 Gemini 对话页面后再读入交接单',
      };
    }
    const sent = sendCommandToGemini({
      type: newChat ? 'new-chat-and-inject' : 'inject-text',
      text: built.prompt,
      autoSend: Boolean(autoSend),
    });
    return {
      ok: sent,
      charCount: built.charCount,
      truncated: built.truncated,
      error: sent ? '' : '当前页面尚未就绪，请稍候 1 秒重试',
    };
  }

  async function exportHandoffViaGemini({ autoSend = false } = {}) {
    await refreshBackendOverview();
    const gv = typeof getGeminiView === 'function' ? getGeminiView() : null;
    const currentUrl = gv && gv.webContents && !gv.webContents.isDestroyed() ? gv.webContents.getURL() : '';
    if (!isGeminiWorkspaceUrl(currentUrl)) {
      return {
        ok: false,
        error: '请先进入已登录的 Gemini 对话页面后再发送导出交接指令',
      };
    }
    const text = buildExportHandoffPrompt(primaryWorkspace);
    const sent = sendCommandToGemini({
      type: 'inject-text',
      text,
      autoSend: Boolean(autoSend),
    });
    return {
      ok: sent,
      error: sent ? '' : '当前页面尚未就绪，请稍候 1 秒重试',
    };
  }

  function registerHandlers() {
    startSelectorsWatcher();
    const channels = [
      'bridge:get-config',
      'bridge:report-calls',
      'bridge:execute-call',
      'bridge:reject-call',
      'bridge:guard-alert',
      'bridge:toggle-pause',
      'bridge:new-chat-detected',
      'bridge:inject-starter',
      'bridge:copy-gem-prompt',
      'bridge:approve-call',
      'bridge:snapshot-and-approve',
      'bridge:deny-call',
      'bridge:update-settings',
      'bridge:clear-history',
      'bridge:reload-selectors',
      'bridge:get-selectors',
      'bridge:save-selectors',
      'bridge:attach-files',
      'bridge:pick-and-attach-files',
      'handoff:status',
      'handoff:read',
      'handoff:list-all',
      'handoff:copy-file',
      'handoff:copy-text',
      'handoff:dismiss-banner',
      'handoff:pick-file-for-web',
      'handoff:popup-menu',
      'handoff:import-to-gemini',
      'handoff:export-via-gemini',
      'handoff:write-snapshot',
      'handoff:open-file',
      'handoff:reveal-file',
      'health:check',
      'code:bootstrap',
      'code:sessions-list',
      'code:session-create',
      'code:session-get',
      'code:session-rename',
      'code:session-pin',
      'code:session-delete',
      'code:session-switch-engine',
      'code:send',
      'code:stop',
      'code:compact-in-place',
      'code:compress-continue',
      'code:approve',
      'code:deny',
      'code:answer-question',
      'code:abort-tool',
      'code:detach-tool',
      'code:queue-cancel',
      'code:queue-interrupt',
      'explorer:list-dir',
      'explorer:read-file',
      'explorer:open-file',
      'explorer:rollback-file',
      'preview:resolve-local-html',
      'preview:probe-ports',
      'preview:validate-url',
      'preview:proxy-url',
      'image:copy',
      'image:save-as',
      'code:attach-save',
      'code:attach-pick',
      'code:handoff-export',
      'code:handoff-import',
      'code:handoff-pick-import',
      'code:slash-items',
      'code:session-update-context',
      'code:list-workspace-files',
      'code:retry-turn',
      'code:edit-resend',
      'code:session-allowlist-list',
      'code:session-allowlist-remove',
      'code:session-allowlist-clear',
      'engine:allowlist-clear',
      'brain:inspect',
      'brain:save-config',
      'brain:pick-skill-dir',
      'brain:open-path',
      'engine:config-save',
      'engine:calibrate-usage',
      'engine:allowlist-remove',
      'engine:api-key-set',
      'engine:api-key-clear',
      'engine:api-models-fetch',
      'engine:custom-model-add',
      'engine:custom-model-remove',
      'engine:test-proxy',
      'ext:open-url',
      'workspace:list',
      'workspace:pick-folder',
      'workspace:add',
      'workspace:rename',
      'workspace:remove',
      'workspace:open-folder',
      'workspace:switch-primary',
      'workspace:toggle',
      'workspace:apply-preset',
      'workspace:preset-save',
      'workspace:preset-delete',
      'policy:set-mode',
      'mcp:list-servers',
      'mcp:list-templates',
      'mcp:toggle-server',
      'mcp:upsert-server',
      'mcp:delete-server',
      'mcp:import-workbuddy',
      'mcp:import-json',
      'mcp:list-ecosystem',
      'mcp:import-ecosystem',
      'mcp:restart-proxy',
      'mcp:list-tools',
      'mcp:call-tool',
      'git:checkpoints-list',
      'git:checkpoint-create',
      'git:checkpoint-diff',
      'git:checkpoint-restore',
      'git:checkpoint-delete',
      'logs:tail',
      'logs:clear',
      'ops:export-mcp',
      'ops:open-dir',
      'ops:doctor',
      'backend:overview',
      'backend:start',
    ];
    for (const ch of channels) {
      ipcMain.removeHandler(ch);
    }

    // ---- Gemini 页面桥接 IPC ----
    ipcMain.handle('bridge:get-config', async () => {
      if (mcpClient.getCachedTools().length === 0 && backendManager.getStatus().proxyRunning) {
        await mcpClient.listTools(false).catch(() => {});
      }
      return buildBridgeConfigPayload();
    });

    ipcMain.handle('bridge:report-calls', (_event, calls) => {
      if (!Array.isArray(calls)) return { ok: false };
      const now = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      for (const c of calls) {
        const risk = c.risk || classifyToolRisk(c.toolName, c.args);
        const diffPreview = buildToolCallDiffPreview({
          toolName: c.toolName,
          args: c.args || {},
          workspacePaths,
          primaryWorkspace,
        });
        upsertHistory({
          callId: c.callId,
          toolName: c.toolName,
          args: c.args || {},
          risk,
          status: c.status || 'queued',
          durationMs: 0,
          resultPreview: '',
          diffPreview,
          timestamp: now,
        });
      }
      emitState();
      return { ok: true };
    });

    ipcMain.handle('bridge:execute-call', async (_event, payload) => {
      const { callId, toolName, args, risk } = payload || {};
      const resolvedRisk = risk || classifyToolRisk(toolName, args);
      const now = new Date().toLocaleTimeString('zh-CN', { hour12: false });

      upsertHistory({
        callId,
        toolName,
        args: args || {},
        risk: resolvedRisk,
        status: 'running',
        durationMs: 0,
        resultPreview: '',
        timestamp: now,
      });
      emitState();

      const res = await mcpClient.callTool(toolName, args || {});
      upsertHistory({
        callId,
        status: res.ok ? 'done' : 'error',
        durationMs: res.durationMs || 0,
        resultPreview: String(res.text || '').slice(0, 1200),
      });
      // 若写入/Git 类操作完成，顺便刷新工作区 Git 分支信息
      if (resolvedRisk === 'write') {
        refreshBackendOverview().catch(() => {});
      }
      emitState();
      return res;
    });

    ipcMain.handle('bridge:reject-call', (_event, callId) => {
      upsertHistory({ callId, status: 'rejected' });
      emitState();
      return { ok: true };
    });

    ipcMain.handle('bridge:guard-alert', (_event, payload) => {
      bridgeSettings = { ...bridgeSettings, paused: true };
      lastGuardAlert = (payload && payload.reason) || '触发防失控熔断，已自动暂停工具自动提交';
      pushBridgeConfig();
      emitState();
      return { ok: true };
    });

    ipcMain.handle('bridge:toggle-pause', (_event, paused) => togglePause(paused));
    ipcMain.handle('bridge:new-chat-detected', () => ({ ok: true }));

    // ---- 主壳控制台 IPC ----
    ipcMain.handle('bridge:inject-starter', (_event, opts) => injectStarter(opts || {}));

    ipcMain.handle('bridge:copy-gem-prompt', async () => {
      const tools = await mcpClient.listTools(false).catch(() => mcpClient.getCachedTools());
      const gemPrompt = buildGemInstructionsPrompt({ tools });
      await writeClipboardTextAsync(gemPrompt);
      return {
        ok: true,
        charCount: gemPrompt.length,
        toolCount: tools.length,
      };
    });

    ipcMain.handle('bridge:approve-call', (_event, callId) => {
      const ok = sendCommandToGemini({ type: 'approve-call', callId });
      return { ok };
    });

    ipcMain.handle('bridge:snapshot-and-approve', async (_event, callId) => {
      let createdId = '';
      if (primaryWorkspace && primaryIsGit) {
        try {
          const snapRes = await backendManager.dashboardRequest('POST', '/api/checkpoints/create', {
            workspace: primaryWorkspace,
            message: `批准变更前自动快照 (${primaryWorkspace})`,
          });
          createdId = snapRes.created || '';
        } catch {
          // 工作区干净无未提交修改时允许直接继续批准
        }
      }
      const ok = sendCommandToGemini({ type: 'approve-call', callId });
      return { ok, snapshotId: createdId };
    });

    ipcMain.handle('bridge:deny-call', (_event, callId) => {
      const ok = sendCommandToGemini({ type: 'reject-call', callId });
      upsertHistory({ callId, status: 'rejected' });
      emitState();
      return { ok };
    });

    ipcMain.handle('bridge:update-settings', (_event, partial) => {
      if (partial && typeof partial === 'object') {
        bridgeSettings = {
          ...bridgeSettings,
          ...(typeof partial.paused === 'boolean' ? { paused: partial.paused } : {}),
          ...(typeof partial.autoExecuteReadOnly === 'boolean'
            ? { autoExecuteReadOnly: partial.autoExecuteReadOnly }
            : {}),
          ...(typeof partial.autoSendResults === 'boolean'
            ? { autoSendResults: partial.autoSendResults }
            : {}),
          ...(typeof partial.autoInjectOnNewChat === 'boolean'
            ? { autoInjectOnNewChat: partial.autoInjectOnNewChat }
            : {}),
          ...(typeof partial.autoAnchorUserPrompt === 'boolean'
            ? { autoAnchorUserPrompt: partial.autoAnchorUserPrompt }
            : {}),
        };
        pushBridgeConfig();
        emitState();
      }
      return { ...bridgeSettings };
    });

    ipcMain.handle('bridge:clear-history', () => {
      executionHistory = [];
      emitState();
      return { ok: true };
    });

    ipcMain.handle('bridge:reload-selectors', () => {
      const nextSel = loadSelectors();
      if (!nextSel) {
        return { ok: false, error: 'selectors.json 校验失败，已保留当前生效配置' };
      }
      selectors = nextSel;
      lastSelectorsWatchError = '';
      pushBridgeConfig();
      runHealthCheckNow();
      emitState();
      return { ok: true, selectors };
    });

    ipcMain.handle('bridge:get-selectors', () => {
      try {
        const text = fs.readFileSync(SELECTORS_PATH, 'utf8').replace(/^\uFEFF/, '');
        return { ok: true, path: SELECTORS_PATH, text };
      } catch (err) {
        return { ok: false, path: SELECTORS_PATH, text: JSON.stringify(selectors, null, 2), error: err.message };
      }
    });

    ipcMain.handle('bridge:save-selectors', (_event, text) => {
      try {
        const parsed = JSON.parse(String(text || ''));
        const check = validateSelectorsObject(parsed);
        if (!check.ok) {
          return { ok: false, error: check.error };
        }
        fs.writeFileSync(SELECTORS_PATH, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
        selectors = parsed;
        lastSelectorsWatchError = '';
        pushBridgeConfig();
        runHealthCheckNow();
        emitState();
        return { ok: true, selectors };
      } catch (err) {
        return { ok: false, error: `JSON 语法或保存失败：${err.message}` };
      }
    });

    ipcMain.handle('bridge:attach-files', (_event, filePaths) => {
      const snippet = formatAttachedFilesForGemini(filePaths);
      if (!snippet) return { ok: false, error: '未识别到有效文件' };
      const ok = sendCommandToGemini({ type: 'inject-text', text: snippet, autoSend: false, append: true });
      return { ok, count: Array.isArray(filePaths) ? filePaths.length : 0, error: ok ? '' : '请先打开已登录 Gemini 页面' };
    });

    ipcMain.handle('bridge:pick-and-attach-files', async () => {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const res = await dialog.showOpenDialog(win || undefined, {
        title: '选择要注入 Gemini 上下文的文件',
        properties: ['openFile', 'multiSelections'],
      });
      if (res.canceled || !res.filePaths.length) {
        return { ok: false, canceled: true };
      }
      const snippet = formatAttachedFilesForGemini(res.filePaths);
      const ok = sendCommandToGemini({ type: 'inject-text', text: snippet, autoSend: false, append: true });
      return { ok, count: res.filePaths.length, error: ok ? '' : '请先打开已登录 Gemini 页面' };
    });

    // ---- 工作区 / 策略 / MCP 管理 ----
    ipcMain.handle('backend:overview', async () => refreshBackendOverview());

    ipcMain.handle('backend:start', async () => {
      const st = await backendManager.start();
      await refreshBackendOverview();
      emitState();
      return st;
    });

    ipcMain.handle('workspace:list', async () => {
      const res = await backendManager.dashboardRequest('GET', '/api/workspaces');
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:pick-folder', async () => {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const res = await dialog.showOpenDialog(win || undefined, {
        title: '选择要添加的项目目录',
        properties: ['openDirectory'],
      });
      if (res.canceled || !res.filePaths || !res.filePaths.length) {
        return { ok: true, canceled: true, path: '' };
      }
      return { ok: true, canceled: false, path: res.filePaths[0] };
    });

    ipcMain.handle('workspace:add', async (_event, { path: dirPath, alias = '' } = {}) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/add', {
        path: String(dirPath || '').trim(),
        alias: String(alias || '').trim(),
      });
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:rename', async (_event, { oldAlias, newAlias } = {}) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/rename', {
        old_alias: String(oldAlias || '').trim(),
        new_alias: String(newAlias || '').trim(),
      });
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:remove', async (_event, alias) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/remove', { alias });
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:open-folder', async (_event, alias) =>
      backendManager.dashboardRequest('POST', '/api/workspaces/open-folder', { alias })
    );

    ipcMain.handle('workspace:switch-primary', async (_event, alias) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/primary', { alias });
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:toggle', async (_event, { alias, mounted }) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/toggle', { alias, mounted });
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:apply-preset', async (_event, name) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/preset/apply', { name });
      syncWorkspaceMetadata(res);
      pushBridgeConfig();
      emitState();
      return res;
    });

    ipcMain.handle('workspace:preset-save', async (_event, { name, aliases } = {}) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/preset/save', { name, aliases });
      syncWorkspaceMetadata(res);
      emitState();
      return res;
    });

    ipcMain.handle('workspace:preset-delete', async (_event, name) => {
      const res = await backendManager.dashboardRequest('POST', '/api/workspaces/preset/delete', { name });
      syncWorkspaceMetadata(res);
      emitState();
      return res;
    });

    ipcMain.handle('policy:set-mode', (_event, modeOrConfig) => switchPolicyMode(modeOrConfig));

    ipcMain.handle('mcp:list-servers', async () =>
      backendManager.dashboardRequest('GET', '/api/mcp/servers')
    );

    ipcMain.handle('mcp:list-templates', async () =>
      backendManager.dashboardRequest('GET', '/api/mcp/templates')
    );

    ipcMain.handle('mcp:toggle-server', async (_event, { id, enabled }) => {
      const res = await backendManager.dashboardRequest('POST', '/api/mcp/toggle', { id, enabled });
      mcpDirty = Boolean(res && res.dirty);
      emitState();
      return res;
    });

    ipcMain.handle('mcp:upsert-server', async (_event, payload) => {
      const res = await backendManager.dashboardRequest('POST', '/api/mcp/upsert', payload || {});
      mcpDirty = Boolean(res && res.dirty);
      emitState();
      return res;
    });

    ipcMain.handle('mcp:delete-server', async (_event, id) => {
      const res = await backendManager.dashboardRequest('POST', '/api/mcp/delete', { id });
      mcpDirty = Boolean(res && res.dirty);
      emitState();
      return res;
    });

    ipcMain.handle('mcp:import-workbuddy', async () => {
      const res = await backendManager.dashboardRequest('POST', '/api/mcp/import-workbuddy', {});
      mcpDirty = Boolean(res && res.dirty);
      emitState();
      return res;
    });

    ipcMain.handle('mcp:import-json', async (_event, payload = {}) => {
      const res = await backendManager.dashboardRequest('POST', '/api/mcp/import-json', payload || {});
      mcpDirty = Boolean(res && res.dirty);
      emitState();
      return res;
    });

    ipcMain.handle('mcp:list-ecosystem', async () =>
      backendManager.dashboardRequest('GET', '/api/mcp/ecosystem-sources')
    );

    ipcMain.handle('mcp:import-ecosystem', async (_event, source = 'all') => {
      const res = await backendManager.dashboardRequest('POST', '/api/mcp/import-ecosystem', { source });
      mcpDirty = Boolean(res && res.dirty);
      emitState();
      return res;
    });

    ipcMain.handle('mcp:restart-proxy', async () => {
      const res = await backendManager.restartProxy();
      mcpClient.resetCache();
      await mcpClient.listTools(true).catch(() => {});
      await refreshBackendOverview().catch(() => {});
      emitState();
      return res;
    });

    ipcMain.handle('mcp:list-tools', async (_event, forceRefresh = false) =>
      mcpClient.listTools(Boolean(forceRefresh))
    );

    ipcMain.handle('mcp:call-tool', async (_event, { name, args }) =>
      mcpClient.callTool(name, args || {})
    );

    // ---- Git 时光机 ----
    ipcMain.handle('git:checkpoints-list', async () =>
      backendManager.dashboardRequest('GET', '/api/checkpoints')
    );

    ipcMain.handle('git:checkpoint-create', async (_event, { workspace, message }) =>
      backendManager.dashboardRequest('POST', '/api/checkpoints/create', { workspace, message })
    );

    ipcMain.handle('git:checkpoint-diff', async (_event, { workspace, id }) => {
      const res = await backendManager.dashboardRequest('POST', '/api/checkpoints/diff', { workspace, id });
      return {
        ...res,
        parsed: parseUnifiedDiff(res.diff || ''),
      };
    });

    ipcMain.handle('git:checkpoint-restore', async (_event, { workspace, id }) =>
      backendManager.dashboardRequest('POST', '/api/checkpoints/restore', { workspace, id })
    );

    ipcMain.handle('git:checkpoint-delete', async (_event, { workspace, id }) =>
      backendManager.dashboardRequest('POST', '/api/checkpoints/delete', { workspace, id })
    );

    // ---- 日志与运维内嵌 ----
    ipcMain.handle('logs:tail', async (_event, { source = 'audit', q = '', tail = 180 } = {}) =>
      backendManager.dashboardRequest(
        'GET',
        `/api/logs?source=${encodeURIComponent(source)}&q=${encodeURIComponent(q)}&tail=${tail}`
      )
    );
    ipcMain.handle('logs:clear', async (_event, source) =>
      backendManager.dashboardRequest('POST', '/api/logs/clear', { source })
    );
    ipcMain.handle('ops:export-mcp', async () =>
      backendManager.dashboardRequest('POST', '/api/tools/export-mcp', {})
    );
    ipcMain.handle('ops:open-dir', async (_event, target) =>
      backendManager.dashboardRequest('POST', '/api/tools/open-dir', { target })
    );
    ipcMain.handle('ops:doctor', async () =>
      backendManager.dashboardRequest('POST', '/api/tools/doctor', {})
    );

    // ---- 跨 Agent 交接闭环 (.agent-handoff/HANDOFF.md) ----
    ipcMain.handle('handoff:status', async (_event, arg = '') => {
      await refreshBackendOverview().catch(() => {});
      const tgt = resolveHandoffTarget(arg);
      return tgt.workspacePath ? inspectWorkspaceHandoff(tgt.workspacePath, tgt.alias) : getPrimaryHandoffStatus();
    });

    ipcMain.handle('handoff:read', async (_event, arg = '') => {
      await refreshBackendOverview().catch(() => {});
      const rawStr = typeof arg === 'string' ? arg.trim() : arg && typeof arg === 'object' ? String(arg.filePath || arg.workspacePath || '').trim() : '';
      if (rawStr && fs.existsSync(rawStr) && fs.statSync(rawStr).isFile()) {
        const resolved = path.resolve(rawStr);
        const matched = resolveWorkspaceFromFilePath(resolved, workspacePaths);
        if (matched && matched.workspaceRoot) {
          return readWorkspaceHandoffContent(matched.workspaceRoot, matched.alias);
        }
        try {
          const stat = fs.statSync(resolved);
          const content = fs.readFileSync(resolved, 'utf8');
          return {
            ok: true,
            content,
            status: { exists: true, filePath: resolved, alias: path.basename(path.dirname(resolved)), sizeBytes: stat.size },
          };
        } catch (err) {
          return { ok: false, error: (err && err.message) || '读取文件失败' };
        }
      }
      const tgt = resolveHandoffTarget(arg);
      return readWorkspaceHandoffContent(tgt.workspacePath, tgt.alias);
    });

    ipcMain.handle('handoff:list-all', async () => {
      await refreshBackendOverview().catch(() => {});
      const items = scanAllWorkspacesHandoffs(workspacePaths, primaryWorkspace);
      for (const it of items) {
        knownHandoffMtimes.set(it.filePath, it.mtimeMs);
      }
      handoffInitialized = true;
      return { ok: true, items };
    });

    ipcMain.handle('handoff:copy-file', async (_event, { filePath = '' } = {}) => {
      const res = await copyFileToWindowsClipboard(filePath);
      if (res && res.ok) {
        markInternalClipboardText('');
        await syncClipboardBaseline();
        try {
          const stat = fs.statSync(res.filePath);
          knownHandoffMtimes.set(res.filePath, stat.mtimeMs);
          dismissedHandoffKeys.add(`${res.filePath}:${stat.mtimeMs}`);
        } catch {
          // ignore
        }
      }
      return res;
    });

    ipcMain.handle('handoff:copy-text', async (_event, { filePath = '', alias = '' } = {}) => {
      const res = buildWebHandoffCopyText(filePath, alias);
      if (res && res.ok && res.text) {
        await writeClipboardTextAsync(res.text);
        try {
          const resolved = path.resolve(String(filePath || ''));
          const stat = fs.statSync(resolved);
          knownHandoffMtimes.set(resolved, stat.mtimeMs);
          dismissedHandoffKeys.add(`${resolved}:${stat.mtimeMs}`);
        } catch {
          // ignore
        }
      }
      return res;
    });

    ipcMain.handle('handoff:dismiss-banner', (_event, { filePath = '', mtimeMs = 0 } = {}) => {
      if (filePath) {
        const resolved = path.resolve(String(filePath));
        const curMtime = Number(mtimeMs) || knownHandoffMtimes.get(resolved) || 0;
        if (curMtime) {
          knownHandoffMtimes.set(resolved, curMtime);
          dismissedHandoffKeys.add(`${resolved}:${curMtime}`);
        }
      }
      return { ok: true };
    });

    ipcMain.handle('handoff:pick-file-for-web', async () => {
      const mw = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const priPath = primaryWorkspace ? workspacePaths[primaryWorkspace] : '';
      const defaultPath = priPath && fs.existsSync(priPath) ? priPath : PROJECT_ROOT;
      const picked = await dialog.showOpenDialog(mw || undefined, {
        title: '选择要交接给 Gemini Web 的 Markdown 文件',
        defaultPath,
        filters: [{ name: 'Markdown / 文本文件', extensions: ['md', 'txt', 'markdown'] }],
        properties: ['openFile'],
      });
      if (picked.canceled || !picked.filePaths || !picked.filePaths.length) {
        return { ok: false, canceled: true };
      }
      const fp = path.resolve(picked.filePaths[0]);
      try {
        const stat = fs.statSync(fp);
        const content = fs.readFileSync(fp, 'utf8');
        const m = content.match(/^#\s+(.+)$/m);
        return {
          ok: true,
          item: {
            alias: path.basename(path.dirname(path.dirname(fp)) === '.agent-handoff' ? path.dirname(path.dirname(fp)) : path.dirname(fp)) || '自选文件',
            filePath: fp,
            mtimeMs: stat.mtimeMs,
            sizeBytes: stat.size,
            title: (m && m[1].trim().slice(0, 60)) || path.basename(fp),
          },
        };
      } catch (err) {
        return { ok: false, error: (err && err.message) || '读取文件失败' };
      }
    });

    ipcMain.handle('handoff:popup-menu', async (_event, { view = 'web', currentFilePath = '', preferredAlias = '', x, y } = {}) => {
      await refreshBackendOverview().catch(() => {});
      const items = scanAllWorkspacesHandoffs(workspacePaths, primaryWorkspace);
      for (const it of items) {
        knownHandoffMtimes.set(it.filePath, it.mtimeMs);
      }
      handoffInitialized = true;

      const resolvedCur = currentFilePath ? path.resolve(String(currentFilePath)) : '';
      const pref = String(preferredAlias || '').trim();
      const curItem =
        (resolvedCur && items.find((it) => it.filePath === resolvedCur)) ||
        (pref && items.find((it) => it.alias === pref)) ||
        items[0] ||
        null;
      const snapAlias = pref || (curItem && curItem.alias) || primaryWorkspace || '';
      const snapRoot = (snapAlias && workspacePaths[snapAlias]) || (curItem && curItem.workspaceRoot) || '';
      const mw = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (!mw || mw.isDestroyed()) return { ok: false };

      return new Promise((resolve) => {
        let pickedResult = { ok: false, canceled: true };
        const tpl = [];

        if (curItem) {
          if (view === 'web') {
            tpl.push(
              {
                label: `复制「@${curItem.alias}」HANDOFF.md 为文件（Ctrl+V 贴成附件）`,
                click: () => {
                  pickedResult = { ok: true, action: 'copy-file', item: curItem };
                },
              },
              {
                label: `改复制「@${curItem.alias}」交接单全文（直接粘贴文本）`,
                click: () => {
                  pickedResult = { ok: true, action: 'copy-text', item: curItem };
                },
              }
            );
          } else {
            tpl.push(
              {
                label: `导入「@${curItem.alias}」并新开交接会话`,
                click: () => {
                  pickedResult = { ok: true, action: 'import-new', item: curItem };
                },
              },
              {
                label: `导入「@${curItem.alias}」到当前会话`,
                click: () => {
                  pickedResult = { ok: true, action: 'import-current', item: curItem };
                },
              }
            );
          }
          tpl.push(
            {
              label: `在线预览「@${curItem.alias}」交接单`,
              click: () => {
                pickedResult = { ok: true, action: 'preview', item: curItem };
              },
            },
            {
              label: `打开「@${curItem.alias}」HANDOFF.md`,
              click: () => {
                pickedResult = { ok: true, action: 'open-file', item: curItem };
              },
            },
            {
              label: `在文件夹中显示「@${curItem.alias}」HANDOFF.md`,
              click: () => {
                pickedResult = { ok: true, action: 'reveal-file', item: curItem };
              },
            },
            { type: 'separator' }
          );
        }

        if (items.length > 0) {
          tpl.push({ label: '切换常用项目交接单', enabled: false });
          for (const it of items.slice(0, 8)) {
            tpl.push({
              label: `@${it.alias} · ${it.title || 'HANDOFF.md'}${it.updatedAt ? ` (${it.updatedAt.slice(5, 16)})` : ''}`,
              type: 'radio',
              checked: Boolean(curItem && it.filePath === curItem.filePath),
              click: () => {
                pickedResult = { ok: true, action: 'select-item', item: it, allItems: items };
              },
            });
          }
          tpl.push({ type: 'separator' });
        }

        if (snapAlias && snapRoot && fs.existsSync(snapRoot)) {
          tpl.push({
            label: `为「@${snapAlias}」写入离线状态快照`,
            click: () => {
              pickedResult = { ok: true, action: 'write-snapshot', alias: snapAlias, workspacePath: snapRoot };
            },
          });
        }
        tpl.push(
          {
            label: '复制极简接棒口令（先汇报等我指令）',
            click: () => {
              pickedResult = { ok: true, action: 'copy-prompt' };
            },
          },
          { type: 'separator' },
          {
            label: '从磁盘选择其他 Markdown 文件…',
            click: () => {
              pickedResult = { ok: true, action: 'pick-file' };
            },
          }
        );

        const menu = Menu.buildFromTemplate(tpl);
        const popOpts = { window: mw, callback: () => resolve(pickedResult) };
        if (Number.isFinite(Number(x)) && Number.isFinite(Number(y))) {
          popOpts.x = Math.round(Number(x));
          popOpts.y = Math.round(Number(y));
        }
        menu.popup(popOpts);
      });
    });

    ipcMain.handle('handoff:import-to-gemini', (_event, opts) => importHandoffToGemini(opts || {}));

    ipcMain.handle('handoff:export-via-gemini', (_event, opts) => exportHandoffViaGemini(opts || {}));

    ipcMain.handle('handoff:write-snapshot', async (_event, arg = '') => {
      await refreshBackendOverview().catch(() => {});
      const tgt = resolveHandoffTarget(arg);
      const res = writeQuickHandoffSnapshot({
        workspaceRoot: tgt.workspacePath,
        alias: tgt.alias,
        gitBranch: tgt.gitBranch,
        policyMode: currentMode,
        executionHistory,
      });
      if (res.ok) {
        if (res.filePath) markInternalHandoffWritten(res.filePath, { alias: tgt.alias, notifyWeb: true });
        emitState();
      }
      return res;
    });

    ipcMain.handle('handoff:open-file', async (_event, arg = '') => {
      await refreshBackendOverview().catch(() => {});
      const rawStr = typeof arg === 'string' ? arg.trim() : arg && typeof arg === 'object' ? String(arg.filePath || arg.workspacePath || '').trim() : '';
      if (rawStr && fs.existsSync(rawStr) && fs.statSync(rawStr).isFile()) {
        const absFile = path.resolve(rawStr);
        await shell.openPath(absFile);
        return { ok: true, filePath: absFile };
      }
      const tgt = resolveHandoffTarget(arg);
      const status = inspectWorkspaceHandoff(tgt.workspacePath, tgt.alias);
      if (status.exists && status.filePath) {
        await shell.openPath(status.filePath);
        return { ok: true, filePath: status.filePath };
      }
      return { ok: false, error: '该项目尚未生成 .agent-handoff/HANDOFF.md' };
    });

    ipcMain.handle('handoff:reveal-file', async (_event, arg = '') => {
      await refreshBackendOverview().catch(() => {});
      const rawStr = typeof arg === 'string' ? arg.trim() : arg && typeof arg === 'object' ? String(arg.filePath || arg.workspacePath || '').trim() : '';
      if (rawStr && fs.existsSync(rawStr) && fs.statSync(rawStr).isFile()) {
        const absFile = path.resolve(rawStr);
        shell.showItemInFolder(absFile);
        return { ok: true, filePath: absFile, mode: 'reveal' };
      }
      const tgt = resolveHandoffTarget(arg);
      const status = inspectWorkspaceHandoff(tgt.workspacePath, tgt.alias);
      if (status.exists && status.filePath) {
        shell.showItemInFolder(status.filePath);
        return { ok: true, filePath: status.filePath, mode: 'reveal' };
      }
      const handoffDir = tgt.workspacePath ? path.join(tgt.workspacePath, '.agent-handoff') : '';
      if (handoffDir && fs.existsSync(handoffDir)) {
        await shell.openPath(handoffDir);
        return { ok: true, filePath: handoffDir, mode: 'dir' };
      }
      if (tgt.workspacePath && fs.existsSync(tgt.workspacePath)) {
        await shell.openPath(tgt.workspacePath);
        return { ok: true, filePath: tgt.workspacePath, mode: 'dir' };
      }
      return { ok: false, error: '该项目尚未设置或目录不存在' };
    });

    // ---- 启动健康自检 ----
    ipcMain.handle('health:check', () => {
      const report = runHealthCheckNow();
      emitState();
      return report;
    });

    // ---- 双引擎编码台 & 多会话 & 配额 / 密钥 / 开箱向导 ----
    ipcMain.handle('code:bootstrap', async () => {
      await refreshBackendOverview().catch(() => {});
      let sessions = codeOrchestrator.listSessions();
      if (sessions.length === 0) {
        codeOrchestrator.createSession({});
        sessions = codeOrchestrator.listSessions();
      }
      const activeSession = codeOrchestrator.getSession(sessions[0].id);
      return {
        sessions,
        activeSession,
        queuedTurns: activeSession ? codeOrchestrator.getQueuedTurns(activeSession.id) : [],
        config: codeOrchestrator.getEngineConfig(),
        quota: codeOrchestrator.getQuotaSummary(),
        catalog: codeOrchestrator.getModelCatalog(),
        secretStatus: secretStore.getSecretStatus(),
      };
    });

    ipcMain.handle('code:sessions-list', (_event, filter = {}) =>
      codeOrchestrator.listSessions(filter || {})
    );

    ipcMain.handle('code:session-create', (_event, opts = {}) =>
      codeOrchestrator.createSession(opts || {})
    );

    ipcMain.handle('code:session-get', (_event, sessionId) => {
      const sess = codeOrchestrator.getSession(sessionId);
      if (!sess) return null;
      return {
        ...sess,
        queuedTurns: codeOrchestrator.getQueuedTurns(sessionId),
      };
    });

    ipcMain.handle('code:session-rename', (_event, { sessionId, title } = {}) =>
      codeOrchestrator.renameSession(sessionId, title)
    );

    ipcMain.handle('code:session-pin', (_event, { sessionId, pinned } = {}) =>
      codeOrchestrator.pinSession(sessionId, pinned)
    );

    ipcMain.handle('code:session-delete', (_event, sessionId) =>
      codeOrchestrator.deleteSession(sessionId)
    );

    ipcMain.handle('code:session-switch-engine', (_event, { sessionId, mode, engine, model, thinkingLevel } = {}) =>
      codeOrchestrator.switchEngineOrModel(sessionId, { mode, engine, model, thinkingLevel })
    );

    ipcMain.handle('code:session-update-context', async (_event, { sessionId, workspace, extraWorkspaces, permissionMode } = {}) => {
      const res = codeOrchestrator.updateSessionContext(sessionId, { workspace, extraWorkspaces, permissionMode });
      if (res && res.ok && (workspace !== undefined || Array.isArray(extraWorkspaces))) {
        const s = res.session;
        const neededAliases = new Set([s.workspace, ...(s.extraWorkspaces || [])].filter(Boolean));
        if (neededAliases.size > 0) {
          try {
            const cur = await backendManager.dashboardRequest('GET', '/api/workspaces');
            const alreadyMounted = new Set((cur && cur.mounted) || []);
            for (const al of neededAliases) {
              if (!alreadyMounted.has(al)) {
                await backendManager.dashboardRequest('POST', '/api/workspaces/toggle', { alias: al, mounted: true }).catch(() => {});
              }
            }
            if (s.workspace) {
              await backendManager.dashboardRequest('POST', '/api/workspaces/primary', { alias: s.workspace }).catch(() => {});
            }
            const ov = await refreshBackendOverview().catch(() => null);
            if (ov && ov.workspaces) syncWorkspaceMetadata(ov.workspaces);
          } catch {
            // 后端同步异常不阻断会话工作区绑定
          }
        }
        pushBridgeConfig();
      }
      emitState();
      return res;
    });

    ipcMain.handle('code:list-workspace-files', async (_event, { sessionId = '', q = '' } = {}) => {
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const targetAlias = (sess && sess.workspace) || '';
      if (!targetAlias) return { ok: true, workspace: '', files: [] };
      const extraAliases = Array.isArray(sess.extraWorkspaces) ? sess.extraWorkspaces.filter((x) => x && x !== targetAlias) : [];
      if (!workspacePaths[targetAlias] || extraAliases.some((a) => !workspacePaths[a])) {
        await refreshBackendOverview().catch(() => {});
      }
      if (!workspacePaths[targetAlias] || !fs.existsSync(workspacePaths[targetAlias])) {
        return { ok: true, workspace: targetAlias, files: [] };
      }
      const ignored = new Set(['node_modules', '.git', '.venv', 'venv', 'dist', 'build', '__pycache__', '.next', 'out', 'target', '.cache']);
      const query = String(q || '').trim().toLowerCase();

      // 主工作区返回相对路径；已挂载参考工作区返回 `别名/相对路径`（与后端 @alias/path 语法、@ 预读一致）
      const scanRoot = (rootDir, prefix) => {
        const out = [];
        const queue = [''];
        let scanned = 0;
        while (queue.length > 0 && scanned < 2200) {
          const relDir = queue.shift();
          const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
          let entries = [];
          try {
            entries = fs.readdirSync(absDir, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const ent of entries) {
            if (scanned >= 2200) break;
            scanned += 1;
            const name = ent.name;
            if (ignored.has(name)) continue;
            const relPath = relDir ? `${relDir}/${name}` : name;
            if (ent.isDirectory()) {
              queue.push(relPath);
            } else {
              const shown = prefix ? `${prefix}/${relPath}` : relPath;
              if (!query || shown.toLowerCase().includes(query)) {
                out.push(shown);
                if (out.length >= 60 && !query) break;
              }
            }
          }
        }
        return out;
      };

      let matched = scanRoot(workspacePaths[targetAlias], '');
      for (const alias of extraAliases) {
        const root = workspacePaths[alias];
        if (root && fs.existsSync(root)) matched = matched.concat(scanRoot(root, alias));
      }
      matched.sort((a, b) => a.length - b.length || a.localeCompare(b));
      return { ok: true, workspace: targetAlias, files: matched.slice(0, 30) };
    });

    ipcMain.handle('code:send', async (_event, { sessionId, text, attachments } = {}) =>
      codeOrchestrator.sendTurn(sessionId, { text, attachments })
    );

    ipcMain.handle('code:stop', async (_event, sessionId) =>
      codeOrchestrator.stopTurn(sessionId)
    );

    ipcMain.handle('code:retry-turn', async (_event, { sessionId, assistantMsgId } = {}) =>
      codeOrchestrator.retryAssistantTurn(sessionId, assistantMsgId)
    );

    ipcMain.handle('code:edit-resend', async (_event, { sessionId, userMsgId, text } = {}) =>
      codeOrchestrator.editAndResend(sessionId, userMsgId, text)
    );

    ipcMain.handle('code:compact-in-place', async (_event, sessionId) =>
      await codeOrchestrator.compactSessionInPlace(sessionId)
    );

    ipcMain.handle('code:compress-continue', async (_event, sessionId) =>
      await codeOrchestrator.compressAndContinue(sessionId)
    );

    ipcMain.handle(
      'code:approve',
      async (_event, { approvalId, createSnapshot = false, allowScope = 'once', allowPattern = '' } = {}) =>
        codeOrchestrator.resolveApproval(approvalId, {
          approved: true,
          createSnapshot: Boolean(createSnapshot),
          allowScope: allowScope || 'once',
          allowPattern: allowPattern || '',
        })
    );

    ipcMain.handle('code:deny', async (_event, { approvalId, reason = '' } = {}) =>
      codeOrchestrator.resolveApproval(approvalId, { approved: false, reason })
    );

    ipcMain.handle('code:answer-question', async (_event, { questionId, answers = [], cancelled = false } = {}) =>
      codeOrchestrator.answerQuestion(questionId, { answers, cancelled })
    );

    ipcMain.handle('code:abort-tool', (_event, { sessionId = '', toolId = '' } = {}) =>
      codeOrchestrator.abortRunningTool(sessionId, toolId)
    );

    ipcMain.handle('code:detach-tool', (_event, { sessionId = '', toolId = '' } = {}) =>
      codeOrchestrator.detachRunningTool(sessionId, toolId)
    );

    ipcMain.handle('code:queue-cancel', (_event, { sessionId = '', queueId = '' } = {}) =>
      codeOrchestrator.cancelQueuedTurn(sessionId, queueId)
    );

    ipcMain.handle('code:queue-interrupt', (_event, { sessionId = '', queueId = '' } = {}) =>
      codeOrchestrator.interruptAndSendQueuedTurn(sessionId, queueId)
    );

    ipcMain.handle('explorer:list-dir', async (_event, { workspaceAlias = '', relDir = '', sessionId = '' } = {}) => {
      if (Object.keys(workspacePaths).length === 0) await refreshBackendOverview().catch(() => {});
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const alias = workspaceAlias || (sess && sess.workspace) || primaryWorkspace || '';
      return listWorkspaceDir({
        workspaceAlias: alias,
        relDir,
        workspacePaths,
        primaryWorkspace: (sess && sess.workspace) || primaryWorkspace,
      });
    });

    ipcMain.handle('explorer:read-file', async (_event, { workspaceAlias = '', relPath = '', sessionId = '' } = {}) => {
      if (Object.keys(workspacePaths).length === 0) await refreshBackendOverview().catch(() => {});
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const alias = workspaceAlias || (sess && sess.workspace) || primaryWorkspace || '';
      return readWorkspaceFilePreview({
        workspaceAlias: alias,
        relPath,
        workspacePaths,
        primaryWorkspace: (sess && sess.workspace) || primaryWorkspace,
      });
    });

    ipcMain.handle(
      'explorer:open-file',
      async (_event, { workspaceAlias = '', relPath = '', sessionId = '', reveal = false } = {}) => {
        if (Object.keys(workspacePaths).length === 0) await refreshBackendOverview().catch(() => {});
        const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
        const primaryAlias = (sess && sess.workspace) || primaryWorkspace || '';
        const alias = workspaceAlias || primaryAlias;
        const resolved = resolveSafeWorkspaceFile(relPath, alias, workspacePaths, primaryAlias);
        if (!resolved) {
          return { ok: false, error: '目标文件未解析到当前已挂载工作区' };
        }
        if (resolved.blocked) {
          return { ok: false, error: '敏感文件已拦截，禁止外部打开' };
        }
        if (!fs.existsSync(resolved.absPath)) {
          return { ok: false, error: '目标文件不存在' };
        }
        if (reveal) {
          shell.showItemInFolder(resolved.absPath);
          return { ok: true };
        }
        const errMsg = await shell.openPath(resolved.absPath);
        return { ok: !errMsg, error: errMsg || '' };
      }
    );

    ipcMain.handle('explorer:rollback-file', async (_event, { sessionId = '', toolId = '', targetPath = '', workspaceAlias = '', force = false } = {}) => {
      if (sessionId && toolId) {
        const res = codeOrchestrator.rollbackToolFile(sessionId, toolId, { force: Boolean(force) });
        if (res && res.ok) emitState();
        return res;
      }
      return rollbackWorkspaceFile({
        targetPath,
        workspaceAlias: workspaceAlias || primaryWorkspace,
        workspacePaths,
        primaryWorkspace,
      });
    });

    ipcMain.handle('preview:resolve-local-html', async (_event, { workspaceAlias = '', relPath = '', sessionId = '' } = {}) => {
      if (Object.keys(workspacePaths).length === 0) await refreshBackendOverview().catch(() => {});
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const alias = workspaceAlias || (sess && sess.workspace) || primaryWorkspace || '';
      return localPreviewServer.resolveLocalHtmlPreview({
        workspaceAlias: alias,
        relPath,
        workspacePaths,
        primaryWorkspace: (sess && sess.workspace) || primaryWorkspace,
      });
    });

    ipcMain.handle('preview:probe-ports', async () => {
      const ports = await probeLocalDevPorts();
      return { ok: true, ports };
    });

    ipcMain.handle('preview:validate-url', (_event, rawUrl = '') => validateLocalPreviewUrl(rawUrl));

    ipcMain.handle('preview:proxy-url', async (_event, rawUrl = '') => {
      try {
        return await devPreviewProxy.getProxiedUrl(rawUrl, { ownPorts: [localPreviewServer.getPort()] });
      } catch (err) {
        return { ok: false, error: (err && err.message) || '代理启动失败' };
      }
    });

    // ---- 灯箱图片：复制到剪贴板 / 另存为（file:// 图片在渲染层画布无法导出，改由主进程读取原文件）----
    const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
    function resolveImageFileFromSrc(src) {
      const raw = String(src || '').trim();
      if (!raw) return null;
      let p = raw;
      if (/^file:\/\//i.test(raw)) {
        try {
          p = require('url').fileURLToPath(raw);
        } catch {
          return null;
        }
      }
      if (!IMAGE_EXTS.has(path.extname(p).toLowerCase())) return null;
      try {
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return null;
      } catch {
        return null;
      }
      return p;
    }

    ipcMain.handle('image:copy', async (_event, src = '') => {
      const p = resolveImageFileFromSrc(src);
      if (!p) return { ok: false, error: '图片文件不存在或类型不受支持' };
      try {
        const img = nativeImage.createFromPath(p);
        if (img.isEmpty()) return { ok: false, error: '图片解码失败，无法复制' };
        markInternalClipboardText('');
        if (typeof clipboard.write === 'function' && typeof ClipboardItem === 'function') {
          const pngBuf = img.toPNG();
          const blob = new Blob([pngBuf], { type: 'image/png' });
          await Promise.resolve(clipboard.write([new ClipboardItem({ 'image/png': blob })]));
        } else if (typeof clipboard.writeImage === 'function') {
          clipboard.writeImage(img);
        } else {
          return { ok: false, error: '当前运行环境不支持图片剪贴板写入' };
        }
        await syncClipboardBaseline();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err && err.message) || '复制失败' };
      }
    });

    ipcMain.handle('image:save-as', async (_event, { src = '', suggestedName = '' } = {}) => {
      const p = resolveImageFileFromSrc(src);
      if (!p) return { ok: false, error: '图片文件不存在或类型不受支持' };
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const ext = path.extname(p).toLowerCase();
      const baseName = String(suggestedName || path.basename(p)).replace(/[\\/:*?"<>|]+/g, '_') || path.basename(p);
      const defaultName = path.extname(baseName).toLowerCase() === ext ? baseName : `${baseName}${ext}`;
      const res = await dialog.showSaveDialog(win || undefined, {
        title: '另存图片',
        defaultPath: defaultName,
        filters: [{ name: '图片', extensions: [ext.slice(1)] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      try {
        fs.copyFileSync(p, res.filePath);
        return { ok: true, filePath: res.filePath };
      } catch (err) {
        return { ok: false, error: (err && err.message) || '保存失败' };
      }
    });

    ipcMain.handle('code:attach-save', (_event, { sessionId, name, mimeType, dataUrl, filePath } = {}) => {
      try {
        const saved = codeOrchestrator.saveAttachment(sessionId, { name, mimeType, dataUrl, filePath });
        return { ok: true, attachment: saved };
      } catch (err) {
        return { ok: false, error: err.message || '保存附件失败' };
      }
    });

    ipcMain.handle('code:attach-pick', async (_event, sessionId) => {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const res = await dialog.showOpenDialog(win || undefined, {
        title: '选择图片或代码文件附加到对话',
        properties: ['openFile', 'multiSelections'],
      });
      if (res.canceled || !res.filePaths || !res.filePaths.length) {
        return { ok: false, canceled: true, attachments: [] };
      }
      const list = [];
      for (const fp of res.filePaths.slice(0, 8)) {
        try {
          list.push(codeOrchestrator.saveAttachment(sessionId, { filePath: fp }));
        } catch {
          // ignore
        }
      }
      return { ok: list.length > 0, attachments: list };
    });

    ipcMain.handle('code:handoff-export', async (_event, { sessionId, copyPrompt = true } = {}) => {
      await refreshBackendOverview().catch(() => {});
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const targetAlias = (sess && sess.workspace) || primaryWorkspace || '';
      const targetRow = workspaceRows.find((r) => r && r.alias === targetAlias);
      const priPath = targetAlias ? workspacePaths[targetAlias] : '';
      const res = await codeOrchestrator.exportSessionToHandoff(sessionId, {
        workspaceRoot: priPath,
        alias: targetAlias,
        gitBranch: (targetRow && targetRow.git_branch) || getWorkspaceGitBranch(priPath),
      });
      if (res.ok && res.filePath) {
        markInternalHandoffWritten(res.filePath, { alias: targetAlias, notifyWeb: true });
      }
      if (res.ok && copyPrompt && res.pastePrompt) {
        await writeClipboardTextAsync(res.pastePrompt);
      }
      if (res.ok) emitState();
      return res;
    });

    ipcMain.handle('code:handoff-import', async (_event, { sessionId = '', filePath = '', workspaceAlias = '' } = {}) => {
      await refreshBackendOverview().catch(() => {});
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const matched = filePath ? resolveWorkspaceFromFilePath(filePath, workspacePaths) : { alias: '', workspaceRoot: '' };
      const reqAlias = String(workspaceAlias || '').trim();
      const validReqAlias = reqAlias && workspacePaths[reqAlias] ? reqAlias : '';
      const targetAlias = matched.alias || (sess && sess.workspace) || validReqAlias || primaryWorkspace || '';
      const priPath = (targetAlias && workspacePaths[targetAlias]) || matched.workspaceRoot || '';
      const res = codeOrchestrator.importHandoffToSession({
        sessionId,
        filePath,
        workspaceRoot: priPath,
        alias: targetAlias,
      });
      if (res.ok) emitState();
      return res;
    });

    ipcMain.handle('code:handoff-pick-import', async (_event, sessionId = '') => {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const res = await dialog.showOpenDialog(win || undefined, {
        title: '选择外部交接单或 Markdown 方案文件导入',
        filters: [{ name: 'Markdown / 文本', extensions: ['md', 'txt'] }],
        properties: ['openFile'],
      });
      if (res.canceled || !res.filePaths || !res.filePaths.length) {
        return { ok: false, canceled: true };
      }
      await refreshBackendOverview().catch(() => {});
      const pickedFile = res.filePaths[0];
      const sess = sessionId ? codeOrchestrator.getSession(sessionId) : null;
      const matched = resolveWorkspaceFromFilePath(pickedFile, workspacePaths);
      const targetAlias = matched.alias || (sess && sess.workspace) || primaryWorkspace || '';
      const targetRoot = (targetAlias && workspacePaths[targetAlias]) || matched.workspaceRoot || '';
      const impRes = codeOrchestrator.importHandoffToSession({
        sessionId,
        filePath: pickedFile,
        workspaceRoot: targetRoot,
        alias: targetAlias,
      });
      if (impRes.ok) emitState();
      return impRes;
    });

    ipcMain.handle('code:slash-items', async (_event, sessionId = '') =>
      codeOrchestrator.listSlashItems(sessionId)
    );

    ipcMain.handle('brain:inspect', async (_event, workspacePath = '') => {
      await refreshBackendOverview().catch(() => {});
      return codeOrchestrator.inspectWorkspaceBrain(workspacePath);
    });

    ipcMain.handle('brain:save-config', (_event, partial = {}) => {
      const res = codeOrchestrator.saveBrainConfig(partial || {});
      emitState();
      return res;
    });

    ipcMain.handle('brain:pick-skill-dir', async () => {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const res = await dialog.showOpenDialog(win || undefined, {
        title: '选择自定义技能根目录',
        properties: ['openDirectory'],
      });
      if (res.canceled || !Array.isArray(res.filePaths) || res.filePaths.length === 0) {
        return { ok: false, canceled: true, path: '' };
      }
      return { ok: true, canceled: false, path: res.filePaths[0] };
    });

    ipcMain.handle('brain:open-path', async (_event, { targetPath = '', revealParent = false } = {}) => {
      const raw = String(targetPath || '').trim();
      if (!raw) return { ok: false, error: '路径不能为空' };
      const abs = path.resolve(raw);
      if (!fs.existsSync(abs)) {
        return { ok: false, error: `路径不存在：${abs}` };
      }
      const ext = path.extname(abs).toLowerCase();
      if (new Set(['.exe', '.bat', '.cmd', '.ps1', '.vbs', '.msi', '.com', '.scr']).has(ext)) {
        return { ok: false, error: '安全限制：禁止直接打开可执行脚本或程序' };
      }
      try {
        const stat = fs.statSync(abs);
        if (stat.isDirectory()) {
          const openErr = await shell.openPath(abs);
          return openErr ? { ok: false, error: openErr } : { ok: true };
        }
        // 对于文件一律使用文件夹定位高亮，严禁直接执行关联程序
        shell.showItemInFolder(abs);
        return { ok: true, revealed: Boolean(revealParent || stat.isFile()) };
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      }
    });

    ipcMain.handle('engine:config-save', (_event, partial = {}) => {
      const saved = codeOrchestrator.saveEngineConfig(partial || {});
      return { ok: true, config: saved, quota: codeOrchestrator.getQuotaSummary() };
    });

    ipcMain.handle('engine:calibrate-usage', (_event, { monthUsd } = {}) => {
      const res = codeOrchestrator.calibrateApiMonthUsd(monthUsd);
      if (res && res.ok) emitState();
      return res;
    });

    ipcMain.handle('engine:allowlist-remove', (_event, { workspaceKey = '', pattern = '' } = {}) => {
      const res = codeOrchestrator.removeProjectAllowlistRule(workspaceKey, pattern);
      emitState();
      return res;
    });

    ipcMain.handle('engine:allowlist-clear', (_event, { workspaceKey = '' } = {}) => {
      const res = codeOrchestrator.clearProjectAllowlist(workspaceKey);
      emitState();
      return res;
    });

    ipcMain.handle('code:session-allowlist-list', (_event, sessionId = '') =>
      codeOrchestrator.getSessionAllowlist(sessionId)
    );
    ipcMain.handle('code:session-allowlist-remove', (_event, { sessionId = '', pattern = '' } = {}) =>
      codeOrchestrator.removeSessionAllowlistRule(sessionId, pattern)
    );
    ipcMain.handle('code:session-allowlist-clear', (_event, sessionId = '') =>
      codeOrchestrator.clearSessionAllowlist(sessionId)
    );

    ipcMain.handle('engine:api-key-set', async (_event, rawKey = '') => {
      const res = secretStore.setGeminiApiKey(rawKey);
      emitState();
      return res;
    });

    ipcMain.handle('engine:api-key-clear', () => {
      const res = secretStore.clearGeminiApiKey();
      emitState();
      return res;
    });

    ipcMain.handle('engine:api-models-fetch', async (_event, { apiKeyOverride = '', proxyOverride = '' } = {}) => {
      const key = String(apiKeyOverride || '').trim() || secretStore.getGeminiApiKeyInternal();
      const cfg = codeOrchestrator.getEngineConfig();
      const proxy = String(proxyOverride !== undefined ? proxyOverride : cfg.proxyUrl || '').trim();
      try {
        const models = await fetchAvailableModels({ apiKey: key, proxyUrl: proxy });
        codeOrchestrator.saveEngineConfig({ fetchedApiModels: models });
        emitState();
        return { ok: true, models, catalog: codeOrchestrator.getModelCatalog() };
      } catch (err) {
        return { ok: false, error: err.message || '拉取模型列表失败' };
      }
    });

    ipcMain.handle('engine:custom-model-add', (_event, modelId = '') => {
      const clean = String(modelId || '').trim();
      if (!clean) return { ok: false, error: '模型 ID 不能为空' };
      const cfg = codeOrchestrator.getEngineConfig();
      const next = Array.from(new Set([clean, ...(cfg.customModels || [])]));
      codeOrchestrator.saveEngineConfig({ customModels: next });
      emitState();
      return { ok: true, catalog: codeOrchestrator.getModelCatalog() };
    });

    ipcMain.handle('engine:custom-model-remove', (_event, modelId = '') => {
      const clean = String(modelId || '').trim();
      const cfg = codeOrchestrator.getEngineConfig();
      const next = (cfg.customModels || []).filter((id) => id !== clean);
      codeOrchestrator.saveEngineConfig({ customModels: next });
      emitState();
      return { ok: true, catalog: codeOrchestrator.getModelCatalog() };
    });

    ipcMain.handle('engine:compat-upsert', (_event, payload = {}) => {
      try {
        const saved = codeOrchestrator.upsertCompatProvider(payload || {});
        if (payload && typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
          secretStore.setCompatApiKey(saved.id, payload.apiKey.trim());
        } else if (payload && payload.clearKey) {
          secretStore.clearCompatApiKey(saved.id);
        }
        emitState();
        return {
          ok: true,
          provider: saved,
          config: codeOrchestrator.getEngineConfig(),
          catalog: codeOrchestrator.getModelCatalog(),
          secretStatus: secretStore.getSecretStatus(),
          quota: codeOrchestrator.getQuotaSummary(),
        };
      } catch (err) {
        return { ok: false, error: err.message || '保存兼容渠道失败' };
      }
    });

    ipcMain.handle('engine:compat-delete', (_event, id = '') => {
      try {
        const res = codeOrchestrator.deleteCompatProvider(id);
        emitState();
        return {
          ...res,
          config: codeOrchestrator.getEngineConfig(),
          catalog: codeOrchestrator.getModelCatalog(),
          secretStatus: secretStore.getSecretStatus(),
          quota: codeOrchestrator.getQuotaSummary(),
        };
      } catch (err) {
        return { ok: false, error: err.message || '删除兼容渠道失败' };
      }
    });

    ipcMain.handle('engine:compat-toggle', (_event, { id = '', enabled = true } = {}) => {
      try {
        const res = codeOrchestrator.toggleCompatProvider(id, enabled);
        emitState();
        return {
          ...res,
          config: codeOrchestrator.getEngineConfig(),
          catalog: codeOrchestrator.getModelCatalog(),
          quota: codeOrchestrator.getQuotaSummary(),
        };
      } catch (err) {
        return { ok: false, error: err.message || '切换兼容渠道状态失败' };
      }
    });

    ipcMain.handle('engine:compat-key-clear', (_event, id = '') => {
      const res = secretStore.clearCompatApiKey(id);
      emitState();
      return {
        ...res,
        catalog: codeOrchestrator.getModelCatalog(),
      };
    });

    ipcMain.handle(
      'engine:compat-fetch-models',
      async (_event, { providerId = '', baseUrl = '', apiKeyOverride = '', useProxy = false, proxyOverride = '' } = {}) => {
        const cfg = codeOrchestrator.getEngineConfig();
        const existing = providerId
          ? (cfg.compatProviders || []).find((p) => p && p.id === providerId)
          : null;
        const targetBase = String(baseUrl || (existing && existing.baseUrl) || '').trim();
        const typedKey = String(apiKeyOverride || '').trim();
        const key = typedKey || (providerId ? secretStore.getCompatApiKeyInternal(providerId) : '');
        const effectiveProxy = String(proxyOverride !== undefined && proxyOverride !== '' ? proxyOverride : cfg.proxyUrl || '').trim();
        const effectiveUseProxy = useProxy !== undefined ? Boolean(useProxy) : Boolean(existing && existing.useProxy);
        const startMs = Date.now();
        try {
          const models = await openaiCompatEngine.fetchAvailableModels({
            baseUrl: targetBase,
            apiKey: key,
            useProxy: effectiveUseProxy,
            proxyUrl: effectiveProxy,
          });
          if (existing) {
            codeOrchestrator.upsertCompatProvider({
              ...existing,
              fetchedModels: models.map((m) => m.id),
            });
            emitState();
          }
          return {
            ok: true,
            models,
            latencyMs: Date.now() - startMs,
            catalog: codeOrchestrator.getModelCatalog(),
          };
        } catch (err) {
          return {
            ok: false,
            latencyMs: Date.now() - startMs,
            error: err.message || '测试连接或拉取模型失败',
          };
        }
      }
    );

    ipcMain.handle('engine:test-proxy', async (_event, proxyOverride) => {
      const cfg = codeOrchestrator.getEngineConfig();
      const proxyUrl = String(proxyOverride !== undefined ? proxyOverride : cfg.proxyUrl || '').trim();
      const key = secretStore.getGeminiApiKeyInternal();
      const startMs = Date.now();
      try {
        if (key) {
          const models = await fetchAvailableModels({ apiKey: key, proxyUrl });
          return {
            ok: true,
            latencyMs: Date.now() - startMs,
            message: `Google Gemini API 连通正常（耗时 ${Date.now() - startMs}ms，可用模型 ${models.length} 个）`,
          };
        }
        // 无 Key 时测试访问公开发现端点验证网络可达性
        const https = require('https');
        const http = require('http');
        const tls = require('tls');
        await new Promise((resolve, reject) => {
          const testUrl = 'https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta';
          if (!proxyUrl) {
            const req = https.get(testUrl, { timeout: 10000 }, (res) => {
              res.resume();
              resolve(res.statusCode);
            });
            req.on('error', reject);
            req.on('timeout', () => req.destroy(new Error('连接超时')));
          } else {
            const u = new URL(proxyUrl.includes('://') ? proxyUrl : `http://${proxyUrl}`);
            const c = http.request({ host: u.hostname, port: Number(u.port) || 8080, method: 'CONNECT', path: 'generativelanguage.googleapis.com:443', timeout: 10000 });
            c.on('connect', (res, sock) => {
              if (res.statusCode !== 200) {
                sock.destroy();
                reject(new Error(`代理拒绝隧道 (HTTP ${res.statusCode})`));
                return;
              }
              const s = tls.connect({ socket: sock, servername: 'generativelanguage.googleapis.com' }, () => {
                s.destroy();
                resolve(200);
              });
              s.on('error', reject);
            });
            c.on('error', reject);
            c.end();
          }
        });
        return {
          ok: true,
          latencyMs: Date.now() - startMs,
          message: `Google API 网络通道可达（耗时 ${Date.now() - startMs}ms）`,
        };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - startMs,
          error: err.message || '无法访问 Google 服务，请检查网络代理配置',
        };
      }
    });

    ipcMain.handle('ext:open-url', async (_event, targetUrl = '') => {
      const s = String(targetUrl || '').trim();
      const isHttps = /^https:\/\//i.test(s);
      const isLocalHttp = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(s);
      if (!isHttps && !isLocalHttp) {
        return { ok: false, error: '仅支持打开 HTTPS 安全链接或本机 localhost 预览地址' };
      }
      await shell.openExternal(s);
      return { ok: true };
    });
  }

  async function checkWorkspaceHandoffsForWeb() {
    if (Object.keys(workspacePaths).length === 0) {
      await refreshBackendOverview().catch(() => {});
    }
    const items = scanAllWorkspacesHandoffs(workspacePaths, primaryWorkspace);
    const mw = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!handoffInitialized) {
      handoffInitialized = true;
      for (const it of items) {
        knownHandoffMtimes.set(it.filePath, it.mtimeMs);
      }
      const latest = items[0];
      if (
        latest &&
        Date.now() - latest.mtimeMs <= 15 * 60 * 1000 &&
        mw &&
        !mw.isDestroyed()
      ) {
        mw.webContents.send('shell:command', {
          type: 'web-handoff-detected',
          item: latest,
          allItems: items,
          forView: 'both',
          source: 'external',
        });
      }
      return items;
    }

    let freshItem = null;
    for (const it of items) {
      const prevMtime = knownHandoffMtimes.get(it.filePath) || 0;
      if (it.mtimeMs > prevMtime) {
        knownHandoffMtimes.set(it.filePath, it.mtimeMs);
        const key = `${it.filePath}:${it.mtimeMs}`;
        if (!dismissedHandoffKeys.has(key) && (!freshItem || it.mtimeMs > freshItem.mtimeMs)) {
          freshItem = it;
        }
      }
    }
    if (freshItem && mw && !mw.isDestroyed()) {
      mw.webContents.send('shell:command', {
        type: 'web-handoff-detected',
        item: freshItem,
        allItems: items,
        forView: 'both',
        source: 'external',
      });
    }
    return items;
  }

  return {
    registerHandlers,
    refreshBackendOverview,
    pushBridgeConfig,
    getSnapshotData,
    switchPolicyMode,
    setDefaultPermissionMode,
    togglePause,
    injectStarter,
    importHandoffToGemini,
    exportHandoffViaGemini,
    checkWorkspaceHandoffsForWeb,
    runHealthCheckNow,
    dispose,
  };
}

module.exports = {
  loadSelectors,
  createMcpIpcHub,
};
