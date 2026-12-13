const fs = require('fs');
const path = require('path');

/**
 * 自适应解析产品 3.0 路径（同时支持开发运行态与绿色免安装便携态）
 * - 便携态：...\resources\app\main -> projectRoot 为 exe 所在根目录
 * - 开发态：...\desktop\main -> projectRoot 为工程根目录
 */
function resolveStudioPaths({ dirname = __dirname } = {}) {
  const desktopRoot = path.resolve(dirname, '..');
  const parentDir = path.dirname(desktopRoot);
  const isPortable =
    path.basename(desktopRoot).toLowerCase() === 'app' &&
    path.basename(parentDir).toLowerCase() === 'resources';
  const projectRoot = isPortable ? path.resolve(parentDir, '..') : path.resolve(desktopRoot, '..');

  const profileDir = path.join(projectRoot, 'profile-electron');
  const configDir = path.join(projectRoot, 'config');
  const stateDir = path.join(projectRoot, 'state');

  return {
    isPortable,
    desktopRoot,
    projectRoot,
    profileDir,
    windowStatePath: path.join(profileDir, 'window-state.json'),
    configDir,
    stateDir,
    studioConfigPath: path.join(configDir, 'studio.json'),
    dashboardSessionPath: path.join(stateDir, 'dashboard.session.json'),
    venvPythonPath: path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
    venvPythonwPath: path.join(projectRoot, '.venv', 'Scripts', 'pythonw.exe'),
    dashboardServerPath: path.join(projectRoot, 'launcher', 'dashboard_server.py'),
    bridgeDir: path.join(desktopRoot, 'bridge'),
    appIconPath: path.join(desktopRoot, 'assets', 'app-icon.ico'),
    codeSessionsDir: path.join(profileDir, 'code-sessions'),
    secretsFilePath: path.join(profileDir, 'secrets.bin'),
    usageStatsPath: path.join(profileDir, 'usage-stats.json'),
    engineConfigPath: path.join(profileDir, 'engine-config.json'),
  };
}

const resolved = resolveStudioPaths({ dirname: __dirname });
const IS_PORTABLE = resolved.isPortable;
const DESKTOP_ROOT = resolved.desktopRoot;
const PROJECT_ROOT = resolved.projectRoot;

// 独立 Electron 运行态持久化目录，严禁与产品 1.0 profile/ 混用
const PROFILE_DIR = resolved.profileDir;
const WINDOW_STATE_PATH = resolved.windowStatePath;

// 3.0 独立后端路径配置
const CONFIG_DIR = resolved.configDir;
const STATE_DIR = resolved.stateDir;
const STUDIO_CONFIG_PATH = resolved.studioConfigPath;
const DASHBOARD_SESSION_PATH = resolved.dashboardSessionPath;
const VENV_PYTHON_PATH = resolved.venvPythonPath;
const VENV_PYTHONW_PATH = resolved.venvPythonwPath;
const DASHBOARD_SERVER_PATH = resolved.dashboardServerPath;
const BRIDGE_DIR = resolved.bridgeDir;
const APP_ICON_PATH = resolved.appIconPath;
const CODE_SESSIONS_DIR = resolved.codeSessionsDir;
const SECRETS_FILE_PATH = resolved.secretsFilePath;
const USAGE_STATS_PATH = resolved.usageStatsPath;
const ENGINE_CONFIG_PATH = resolved.engineConfigPath;

const GEMINI_PARTITION = 'persist:gemini';
const GEMINI_HOME_URL = 'https://gemini.google.com/app';

const VALID_APP_THEMES = new Set(['dark', 'light']);
const VALID_GEMINI_SCALES = new Set([0.85, 0.92, 1]);

function normalizeAppTheme(val, legacyGeminiTheme) {
  if (VALID_APP_THEMES.has(val)) return val;
  if (legacyGeminiTheme === 'light') return 'light';
  return 'dark';
}

function normalizeGeminiScale(val) {
  const num = Number(val);
  return VALID_GEMINI_SCALES.has(num) ? num : 0.92;
}

function normalizeDrawerWidth(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 320) return 440;
  return Math.min(960, Math.round(num));
}

const DEFAULT_WINDOW_STATE = Object.freeze({
  width: 1380,
  height: 880,
  isMaximized: false,
  drawerOpen: false,
  drawerWidth: 440,
  minimizeToTray: false,
  globalHotkeyEnabled: false,
  globalHotkey: 'Alt+Shift+G',
  appTheme: 'dark',
  syncGeminiTheme: true,
  geminiScale: 0.92,
  activeMainView: 'web',
  sidebarCollapsed: false,
});

/**
 * 确保持久化目录存在
 */
function ensureProfileDir() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  return PROFILE_DIR;
}

/**
 * 安全读取窗口几何状态（损坏或缺失时降级默认值）
 */
function loadWindowState() {
  try {
    if (!fs.existsSync(WINDOW_STATE_PATH)) {
      return { ...DEFAULT_WINDOW_STATE };
    }
    const raw = fs.readFileSync(WINDOW_STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_WINDOW_STATE };
    }
    const syncGeminiTheme =
      typeof parsed.syncGeminiTheme === 'boolean'
        ? parsed.syncGeminiTheme
        : parsed.geminiTheme === 'native'
        ? false
        : DEFAULT_WINDOW_STATE.syncGeminiTheme;

    return {
      width: Number.isFinite(parsed.width) && parsed.width >= 960 ? parsed.width : DEFAULT_WINDOW_STATE.width,
      height: Number.isFinite(parsed.height) && parsed.height >= 640 ? parsed.height : DEFAULT_WINDOW_STATE.height,
      x: Number.isFinite(parsed.x) ? parsed.x : undefined,
      y: Number.isFinite(parsed.y) ? parsed.y : undefined,
      isMaximized: Boolean(parsed.isMaximized),
      drawerOpen: typeof parsed.drawerOpen === 'boolean' ? parsed.drawerOpen : DEFAULT_WINDOW_STATE.drawerOpen,
      drawerWidth: normalizeDrawerWidth(parsed.drawerWidth),
      minimizeToTray: Boolean(parsed.minimizeToTray),
      globalHotkeyEnabled: Boolean(parsed.globalHotkeyEnabled),
      globalHotkey: typeof parsed.globalHotkey === 'string' && parsed.globalHotkey ? parsed.globalHotkey : DEFAULT_WINDOW_STATE.globalHotkey,
      appTheme: normalizeAppTheme(parsed.appTheme, parsed.geminiTheme),
      syncGeminiTheme,
      geminiScale: normalizeGeminiScale(parsed.geminiScale),
      activeMainView: parsed.activeMainView === 'code' ? 'code' : 'web',
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
    };
  } catch {
    return { ...DEFAULT_WINDOW_STATE };
  }
}

/**
 * 安全持久化窗口几何状态与可选桌面偏好
 */
function saveWindowState(state) {
  try {
    ensureProfileDir();
    const existing = loadWindowState();
    const syncGeminiTheme =
      typeof state.syncGeminiTheme === 'boolean'
        ? state.syncGeminiTheme
        : state.geminiTheme === 'native'
        ? false
        : state.geminiTheme === 'studio-dark'
        ? true
        : existing.syncGeminiTheme;

    const payload = {
      width: Number.isFinite(state.width) ? Math.round(state.width) : DEFAULT_WINDOW_STATE.width,
      height: Number.isFinite(state.height) ? Math.round(state.height) : DEFAULT_WINDOW_STATE.height,
      x: Number.isFinite(state.x) ? Math.round(state.x) : undefined,
      y: Number.isFinite(state.y) ? Math.round(state.y) : undefined,
      isMaximized: Boolean(state.isMaximized),
      drawerOpen: typeof state.drawerOpen === 'boolean' ? state.drawerOpen : DEFAULT_WINDOW_STATE.drawerOpen,
      drawerWidth: state.drawerWidth !== undefined ? normalizeDrawerWidth(state.drawerWidth) : existing.drawerWidth,
      minimizeToTray: typeof state.minimizeToTray === 'boolean' ? state.minimizeToTray : existing.minimizeToTray,
      globalHotkeyEnabled: typeof state.globalHotkeyEnabled === 'boolean' ? state.globalHotkeyEnabled : existing.globalHotkeyEnabled,
      globalHotkey: typeof state.globalHotkey === 'string' && state.globalHotkey ? state.globalHotkey : existing.globalHotkey,
      appTheme: state.appTheme !== undefined ? normalizeAppTheme(state.appTheme, state.geminiTheme) : existing.appTheme,
      syncGeminiTheme,
      geminiScale: state.geminiScale !== undefined ? normalizeGeminiScale(state.geminiScale) : existing.geminiScale,
      activeMainView: state.activeMainView === 'web' || state.activeMainView === 'code' ? state.activeMainView : existing.activeMainView,
      sidebarCollapsed: typeof state.sidebarCollapsed === 'boolean' ? state.sidebarCollapsed : existing.sidebarCollapsed,
    };
    fs.writeFileSync(WINDOW_STATE_PATH, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // 窗口状态保存失败不影响应用退出
  }
}

module.exports = {
  IS_PORTABLE,
  PROJECT_ROOT,
  DESKTOP_ROOT,
  PROFILE_DIR,
  WINDOW_STATE_PATH,
  CONFIG_DIR,
  STATE_DIR,
  STUDIO_CONFIG_PATH,
  DASHBOARD_SESSION_PATH,
  VENV_PYTHON_PATH,
  VENV_PYTHONW_PATH,
  DASHBOARD_SERVER_PATH,
  BRIDGE_DIR,
  APP_ICON_PATH,
  CODE_SESSIONS_DIR,
  SECRETS_FILE_PATH,
  USAGE_STATS_PATH,
  ENGINE_CONFIG_PATH,
  GEMINI_PARTITION,
  GEMINI_HOME_URL,
  DEFAULT_WINDOW_STATE,
  resolveStudioPaths,
  ensureProfileDir,
  loadWindowState,
  saveWindowState,
};
