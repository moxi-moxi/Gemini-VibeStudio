const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('vibeShell', {
  getPathForFile: (file) => {
    try {
      return (webUtils && webUtils.getPathForFile(file)) || '';
    } catch {
      return '';
    }
  },
  minimize: () => ipcRenderer.invoke('shell:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('shell:toggle-maximize'),
  close: () => ipcRenderer.invoke('shell:close'),
  relaunch: () => ipcRenderer.invoke('shell:relaunch'),
  setDrawerWidth: (width) => ipcRenderer.invoke('shell:set-drawer-width', width),
  setStudioMode: (open) => ipcRenderer.invoke('shell:set-studio-mode', Boolean(open)),
  setModalOpen: (open) => ipcRenderer.invoke('shell:set-modal-open', Boolean(open)),
  setMainView: (viewName) => ipcRenderer.invoke('view:set-main', viewName),
  setSidebarCollapsed: (collapsed) => ipcRenderer.invoke('shell:set-sidebar-collapsed', Boolean(collapsed)),
  createDesktopShortcut: (scopes) => ipcRenderer.invoke('shell:create-shortcut', scopes),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
  openExternalUrl: (url) => ipcRenderer.invoke('ext:open-url', url),
  openCommandPalette: () => ipcRenderer.invoke('shell:open-palette'),
  updateDesktopPrefs: (partial) => ipcRenderer.invoke('prefs:update', partial),

  goBack: () => ipcRenderer.invoke('nav:back'),
  goForward: () => ipcRenderer.invoke('nav:forward'),
  reload: () => ipcRenderer.invoke('nav:reload'),
  goHome: () => ipcRenderer.invoke('nav:home'),
  openGoogleSignIn: () => ipcRenderer.invoke('nav:signin'),
  clearGeminiCache: () => ipcRenderer.invoke('nav:clear-cache'),

  startOfficialBrowserAuth: () => ipcRenderer.invoke('auth:browser-start'),
  syncOfficialBrowserAuth: () => ipcRenderer.invoke('auth:browser-sync'),
  cancelOfficialBrowserAuth: () => ipcRenderer.invoke('auth:browser-cancel'),
  resetOfficialBrowserAuth: () => ipcRenderer.invoke('auth:browser-reset'),

  // M1 / M2 后端与工作区 / 策略 / MCP CRUD
  refreshBackendOverview: () => ipcRenderer.invoke('backend:overview'),
  startBackend: () => ipcRenderer.invoke('backend:start'),
  listWorkspaces: () => ipcRenderer.invoke('workspace:list'),
  pickWorkspaceFolder: () => ipcRenderer.invoke('workspace:pick-folder'),
  addWorkspace: (dirPath, alias = '') => ipcRenderer.invoke('workspace:add', { path: dirPath, alias }),
  renameWorkspace: (oldAlias, newAlias) => ipcRenderer.invoke('workspace:rename', { oldAlias, newAlias }),
  removeWorkspace: (alias) => ipcRenderer.invoke('workspace:remove', alias),
  openWorkspaceFolder: (alias) => ipcRenderer.invoke('workspace:open-folder', alias),
  switchPrimaryWorkspace: (alias) => ipcRenderer.invoke('workspace:switch-primary', alias),
  toggleWorkspace: (alias, mounted) => ipcRenderer.invoke('workspace:toggle', { alias, mounted }),
  applyWorkspacePreset: (name) => ipcRenderer.invoke('workspace:apply-preset', name),
  saveWorkspacePreset: (name, aliases) => ipcRenderer.invoke('workspace:preset-save', { name, aliases }),
  deleteWorkspacePreset: (name) => ipcRenderer.invoke('workspace:preset-delete', name),
  setPolicyMode: (mode) => ipcRenderer.invoke('policy:set-mode', mode),
  setPolicyConfig: (partial) => ipcRenderer.invoke('policy:set-mode', partial),
  listMcpServers: () => ipcRenderer.invoke('mcp:list-servers'),
  listMcpTemplates: () => ipcRenderer.invoke('mcp:list-templates'),
  toggleMcpServer: (id, enabled) => ipcRenderer.invoke('mcp:toggle-server', { id, enabled }),
  upsertMcpServer: (payload) => ipcRenderer.invoke('mcp:upsert-server', payload),
  deleteMcpServer: (id) => ipcRenderer.invoke('mcp:delete-server', id),
  importWorkbuddyMcp: () => ipcRenderer.invoke('mcp:import-workbuddy'),
  importMcpJson: (payload) => ipcRenderer.invoke('mcp:import-json', payload),
  listMcpEcosystem: () => ipcRenderer.invoke('mcp:list-ecosystem'),
  importMcpEcosystem: (source = 'all') => ipcRenderer.invoke('mcp:import-ecosystem', source),
  restartProxy: () => ipcRenderer.invoke('mcp:restart-proxy'),
  listMcpTools: (forceRefresh = false) => ipcRenderer.invoke('mcp:list-tools', forceRefresh),
  callMcpTool: (name, args) => ipcRenderer.invoke('mcp:call-tool', { name, args }),

  injectStarter: (options = {}) => ipcRenderer.invoke('bridge:inject-starter', options),
  copyGemPrompt: () => ipcRenderer.invoke('bridge:copy-gem-prompt'),
  approveCall: (callId) => ipcRenderer.invoke('bridge:approve-call', callId),
  snapshotAndApproveCall: (callId) => ipcRenderer.invoke('bridge:snapshot-and-approve', callId),
  denyCall: (callId) => ipcRenderer.invoke('bridge:deny-call', callId),
  updateBridgeSettings: (partial) => ipcRenderer.invoke('bridge:update-settings', partial),
  toggleBridgePause: (paused) => ipcRenderer.invoke('bridge:toggle-pause', paused),
  clearExecutionHistory: () => ipcRenderer.invoke('bridge:clear-history'),
  reloadSelectors: () => ipcRenderer.invoke('bridge:reload-selectors'),
  getSelectors: () => ipcRenderer.invoke('bridge:get-selectors'),
  saveSelectors: (text) => ipcRenderer.invoke('bridge:save-selectors', text),
  attachFiles: (filePaths) => ipcRenderer.invoke('bridge:attach-files', filePaths),
  pickAndAttachFiles: () => ipcRenderer.invoke('bridge:pick-and-attach-files'),

  // 跨 Agent 交接闭环 & 启动健康自检
  getHandoffStatus: (workspacePath = '') => ipcRenderer.invoke('handoff:status', workspacePath),
  readHandoff: (workspacePath = '') => ipcRenderer.invoke('handoff:read', workspacePath),
  listAllHandoffs: () => ipcRenderer.invoke('handoff:list-all'),
  copyHandoffFileToClipboard: (filePath) => ipcRenderer.invoke('handoff:copy-file', { filePath }),
  copyHandoffTextToClipboard: (filePath, alias = '') =>
    ipcRenderer.invoke('handoff:copy-text', { filePath, alias }),
  dismissWebHandoffBanner: (filePath, mtimeMs) =>
    ipcRenderer.invoke('handoff:dismiss-banner', { filePath, mtimeMs }),
  pickHandoffFileForWeb: () => ipcRenderer.invoke('handoff:pick-file-for-web'),
  popupHandoffMenu: (opts = {}) => ipcRenderer.invoke('handoff:popup-menu', opts),
  importHandoffToGemini: (options = {}) => ipcRenderer.invoke('handoff:import-to-gemini', options),
  exportHandoffViaGemini: (options = {}) => ipcRenderer.invoke('handoff:export-via-gemini', options),
  writeHandoffSnapshot: (workspacePath = '') => ipcRenderer.invoke('handoff:write-snapshot', workspacePath),
  openHandoffFile: (workspacePath = '') => ipcRenderer.invoke('handoff:open-file', workspacePath),
  revealHandoffFile: (workspacePath = '') => ipcRenderer.invoke('handoff:reveal-file', workspacePath),
  runHealthCheck: () => ipcRenderer.invoke('health:check'),

  // Git 时光机
  listCheckpoints: () => ipcRenderer.invoke('git:checkpoints-list'),
  createCheckpoint: (workspace, message) => ipcRenderer.invoke('git:checkpoint-create', { workspace, message }),
  diffCheckpoint: (workspace, id) => ipcRenderer.invoke('git:checkpoint-diff', { workspace, id }),
  restoreCheckpoint: (workspace, id) => ipcRenderer.invoke('git:checkpoint-restore', { workspace, id }),
  deleteCheckpoint: (workspace, id) => ipcRenderer.invoke('git:checkpoint-delete', { workspace, id }),

  // 日志与运维工具
  tailLogs: (opts = 'audit', tailLegacy = 180) => {
    if (typeof opts === 'string') {
      return ipcRenderer.invoke('logs:tail', { source: opts, q: '', tail: tailLegacy });
    }
    return ipcRenderer.invoke('logs:tail', opts || {});
  },
  clearLogs: (source) => ipcRenderer.invoke('logs:clear', source),
  exportMcpConfig: () => ipcRenderer.invoke('ops:export-mcp'),
  openOpsDir: (target) => ipcRenderer.invoke('ops:open-dir', target),
  runDoctor: () => ipcRenderer.invoke('ops:doctor'),

  getDiagnostics: () => ipcRenderer.invoke('diag:get'),
  copyDiagnostics: (text) => ipcRenderer.invoke('diag:copy', text),

  // 双引擎编码台 & 多会话 & 额度/密钥
  codeBootstrap: () => ipcRenderer.invoke('code:bootstrap'),
  listCodeSessions: (filter = {}) => ipcRenderer.invoke('code:sessions-list', filter),
  createCodeSession: (opts = {}) => ipcRenderer.invoke('code:session-create', opts),
  getCodeSession: (sessionId) => ipcRenderer.invoke('code:session-get', sessionId),
  renameCodeSession: (sessionId, title) => ipcRenderer.invoke('code:session-rename', { sessionId, title }),
  pinCodeSession: (sessionId, pinned) => ipcRenderer.invoke('code:session-pin', { sessionId, pinned }),
  deleteCodeSession: (sessionId) => ipcRenderer.invoke('code:session-delete', sessionId),
  switchSessionEngine: (payload) => ipcRenderer.invoke('code:session-switch-engine', payload),
  updateSessionContext: (payload) => ipcRenderer.invoke('code:session-update-context', payload),
  listWorkspaceFiles: (opts = {}) => ipcRenderer.invoke('code:list-workspace-files', opts),
  sendCodeTurn: (payload) => ipcRenderer.invoke('code:send', payload),
  stopCodeTurn: (sessionId) => ipcRenderer.invoke('code:stop', sessionId),
  retryAssistantTurn: (sessionId, assistantMsgId) =>
    ipcRenderer.invoke('code:retry-turn', { sessionId, assistantMsgId }),
  editAndResendCodeTurn: (sessionId, userMsgId, text) =>
    ipcRenderer.invoke('code:edit-resend', { sessionId, userMsgId, text }),
  compactSessionInPlace: (sessionId) => ipcRenderer.invoke('code:compact-in-place', sessionId),
  compressAndContinueSession: (sessionId) => ipcRenderer.invoke('code:compress-continue', sessionId),
  approveCodeTool: (approvalId, optsOrBool = false) => {
    const payload =
      optsOrBool && typeof optsOrBool === 'object'
        ? { approvalId, ...optsOrBool }
        : { approvalId, createSnapshot: Boolean(optsOrBool) };
    return ipcRenderer.invoke('code:approve', payload);
  },
  denyCodeTool: (approvalId, reason = '') => ipcRenderer.invoke('code:deny', { approvalId, reason }),
  answerCodeQuestion: (questionId, { answers = [], cancelled = false } = {}) =>
    ipcRenderer.invoke('code:answer-question', { questionId, answers, cancelled }),
  abortCodeTool: (sessionId, toolId) => ipcRenderer.invoke('code:abort-tool', { sessionId, toolId }),
  detachCodeTool: (sessionId, toolId) => ipcRenderer.invoke('code:detach-tool', { sessionId, toolId }),
  cancelQueuedTurn: (sessionId, queueId) => ipcRenderer.invoke('code:queue-cancel', { sessionId, queueId }),
  interruptQueuedTurn: (sessionId, queueId) => ipcRenderer.invoke('code:queue-interrupt', { sessionId, queueId }),
  listWorkspaceDir: (opts = {}) => ipcRenderer.invoke('explorer:list-dir', opts),
  readWorkspaceFilePreview: (opts = {}) => ipcRenderer.invoke('explorer:read-file', opts),
  openWorkspaceFile: (opts = {}) => ipcRenderer.invoke('explorer:open-file', opts),
  rollbackToolFile: (opts = {}) => ipcRenderer.invoke('explorer:rollback-file', opts),
  resolveLocalHtmlPreview: (opts = {}) => ipcRenderer.invoke('preview:resolve-local-html', opts),
  probePreviewPorts: () => ipcRenderer.invoke('preview:probe-ports'),
  validatePreviewUrl: (rawUrl) => ipcRenderer.invoke('preview:validate-url', rawUrl),
  getPreviewProxyUrl: (rawUrl) => ipcRenderer.invoke('preview:proxy-url', rawUrl),
  copyImageFile: (src) => ipcRenderer.invoke('image:copy', src),
  saveImageFileAs: (src, suggestedName = '') => ipcRenderer.invoke('image:save-as', { src, suggestedName }),
  saveCodeAttachment: (payload) => ipcRenderer.invoke('code:attach-save', payload),
  pickCodeAttachments: (sessionId) => ipcRenderer.invoke('code:attach-pick', sessionId),
  exportSessionHandoff: (sessionId, copyPrompt = true) =>
    ipcRenderer.invoke('code:handoff-export', { sessionId, copyPrompt }),
  importSessionHandoff: (sessionId = '', filePath = '', workspaceAlias = '') =>
    ipcRenderer.invoke('code:handoff-import', { sessionId, filePath, workspaceAlias }),
  pickAndImportHandoff: (sessionId = '') => ipcRenderer.invoke('code:handoff-pick-import', sessionId),
  listSlashItems: (sessionId = '') => ipcRenderer.invoke('code:slash-items', sessionId),
  inspectWorkspaceBrain: (workspacePath = '') => ipcRenderer.invoke('brain:inspect', workspacePath),
  saveBrainConfig: (partial = {}) => ipcRenderer.invoke('brain:save-config', partial),
  pickSkillDir: () => ipcRenderer.invoke('brain:pick-skill-dir'),
  openBrainPath: (targetPath, revealParent = false) =>
    ipcRenderer.invoke('brain:open-path', { targetPath, revealParent }),

  saveEngineConfig: (partial = {}) => ipcRenderer.invoke('engine:config-save', partial),
  calibrateApiUsage: (monthUsd) => ipcRenderer.invoke('engine:calibrate-usage', { monthUsd }),
  removeProjectAllowlistRule: (workspaceKey, pattern) =>
    ipcRenderer.invoke('engine:allowlist-remove', { workspaceKey, pattern }),
  clearProjectAllowlist: (workspaceKey = '') => ipcRenderer.invoke('engine:allowlist-clear', { workspaceKey }),
  getSessionAllowlist: (sessionId = '') => ipcRenderer.invoke('code:session-allowlist-list', sessionId),
  removeSessionAllowlistRule: (sessionId, pattern) =>
    ipcRenderer.invoke('code:session-allowlist-remove', { sessionId, pattern }),
  clearSessionAllowlist: (sessionId = '') => ipcRenderer.invoke('code:session-allowlist-clear', sessionId),
  setGeminiApiKey: (rawKey) => ipcRenderer.invoke('engine:api-key-set', rawKey),
  clearGeminiApiKey: () => ipcRenderer.invoke('engine:api-key-clear'),
  fetchApiModels: (opts = {}) => ipcRenderer.invoke('engine:api-models-fetch', opts),
  addCustomModel: (modelId) => ipcRenderer.invoke('engine:custom-model-add', modelId),
  removeCustomModel: (modelId) => ipcRenderer.invoke('engine:custom-model-remove', modelId),
  upsertCompatProvider: (payload = {}) => ipcRenderer.invoke('engine:compat-upsert', payload),
  deleteCompatProvider: (id) => ipcRenderer.invoke('engine:compat-delete', id),
  toggleCompatProvider: (id, enabled) => ipcRenderer.invoke('engine:compat-toggle', { id, enabled }),
  clearCompatApiKey: (id) => ipcRenderer.invoke('engine:compat-key-clear', id),
  fetchCompatModels: (opts = {}) => ipcRenderer.invoke('engine:compat-fetch-models', opts),
  testEngineProxy: (proxyUrl) => ipcRenderer.invoke('engine:test-proxy', proxyUrl),

  onCodeEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('code:event', handler);
    return () => ipcRenderer.removeListener('code:event', handler);
  },

  onStateChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('shell:state', handler);
    return () => ipcRenderer.removeListener('shell:state', handler);
  },
  onToggleDrawerShortcut: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = () => callback();
    ipcRenderer.on('shell:toggle-drawer', handler);
    return () => ipcRenderer.removeListener('shell:toggle-drawer', handler);
  },
  onShellCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('shell:command', handler);
    return () => ipcRenderer.removeListener('shell:command', handler);
  },
});
