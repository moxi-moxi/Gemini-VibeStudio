const { shell } = require('electron');

// 严格隔离的 Google 与第三方企业 SSO/MFA 认证域名：绝不注入任何业务脚本/CSS/DOM 监听
const AUTH_EXACT_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'gds.google.com',
  'myaccount.google.com',
  'signin.google.com',
  'consent.google.com',
  'ogs.google.com',
  'oauthaccountmanager.googleapis.com',
  'login.microsoftonline.com',
]);

const AUTH_SUFFIX_HOSTS = [
  '.okta.com',
  '.duosecurity.com',
  '.auth0.com',
  '.pingidentity.com',
];

// 关键登录 Cookie 名称（仅检测是否存在，严禁读取或记录明文值）
const GOOGLE_AUTH_COOKIE_NAMES = new Set([
  'SID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  'SAPISID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
]);

/**
 * 在 app.whenReady() 之前屏蔽 Blink 自动化指纹开关
 * 不向页面注入任何篡改脚本，从内核源头保证 navigator.webdriver === false
 */
function applyPreReadyChromiumFlags(app) {
  if (!app || !app.commandLine) return;
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
}

/**
 * 从 Sec-CH-UA / Sec-CH-UA-Full-Version-List 中仅剔除 Electron 品牌条目，
 * 保留 Chromium 原生品牌与 Grease Token，确保与页面侧 navigator.userAgentData 完全自洽
 */
function stripElectronBrandFromSecChUa(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') return headerValue;
  const parts = headerValue
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((entry) => !/electron/i.test(entry));
  return parts.join(', ');
}

/**
 * 基于当前 Electron 内置 Chromium 版本构建完全自洽的 UA 与 Client Hints 策略
 */
function buildStealthHeadersConfig(chromeVersion = process.versions.chrome || '156.0.0.0') {
  const safeFull = /^\d+\.\d+\.\d+\.\d+$/.test(String(chromeVersion))
    ? String(chromeVersion)
    : '156.0.0.0';
  const chromeMajor = safeFull.split('.')[0] || '156';

  const userAgent =
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
    `(KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;

  return {
    chromeFull: safeFull,
    chromeMajor,
    userAgent,
    secChUaPolicy: 'native-chromium-consistent',
    secChUa: `原生 Chromium ${chromeMajor} 自洽（无 Electron 冲突）`,
    secChUaFullVersionList: `Chromium ${safeFull}`,
  };
}

/**
 * 大小写不敏感地替换请求头字段，避免产生重复头；绝不触碰 Cookie/Origin/Referer/Sec-Fetch-*
 */
function upsertHeaderCaseInsensitive(headers, targetLowerName, defaultTitleName, value) {
  const existingKey = Object.keys(headers).find((k) => k.toLowerCase() === targetLowerName);
  if (existingKey) {
    headers[existingKey] = value;
  } else if (defaultTitleName) {
    headers[defaultTitleName] = value;
  }
}

/**
 * 净化请求头中的 Electron 指纹：
 * 1. User-Agent 统一净化为标准 Chrome UA Reduction 格式；
 * 2. 若存在 Sec-CH-UA / Sec-CH-UA-Full-Version-List，仅剔除 Electron 条目，不伪造与 JS 层矛盾的品牌。
 */
function sanitizeRequestHeaders(requestHeaders, stealthConfig) {
  const nextHeaders = { ...(requestHeaders || {}) };

  upsertHeaderCaseInsensitive(nextHeaders, 'user-agent', 'User-Agent', stealthConfig.userAgent);

  for (const key of Object.keys(nextHeaders)) {
    const lower = key.toLowerCase();
    if (lower === 'sec-ch-ua' || lower === 'sec-ch-ua-full-version-list') {
      const cleaned = stripElectronBrandFromSecChUa(nextHeaders[key]);
      if (cleaned) {
        nextHeaders[key] = cleaned;
      }
    }
  }

  return nextHeaders;
}

function parseUrlSafe(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  try {
    return new URL(urlStr);
  } catch {
    return null;
  }
}

/**
 * 判断 URL 是否属于必须“零注入严格隔离”的认证/账号域
 */
function isAuthDomain(urlStr) {
  const parsed = parseUrlSafe(urlStr);
  if (!parsed) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (AUTH_EXACT_HOSTS.has(host)) return true;
  if (AUTH_SUFFIX_HOSTS.some((suffix) => host.endsWith(suffix))) return true;
  if ((host === 'google.com' || host.endsWith('.google.com')) && parsed.pathname.startsWith('/signin')) {
    return true;
  }
  return false;
}

/**
 * 判断 URL 是否严格命中 Gemini 工作区
 */
function isGeminiWorkspaceUrl(urlStr) {
  const parsed = parseUrlSafe(urlStr);
  if (!parsed) return false;
  return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'gemini.google.com';
}

/**
 * 判断 URL 是否属于适合同步融合主题 CSS 的 Gemini 对话主工作区路由
 * （用量限额 /usage、设置 /settings 等官方功能子页自动保持原生样式）
 */
function isGeminiChatThemeRoute(urlStr) {
  if (!isGeminiWorkspaceUrl(urlStr)) return false;
  const parsed = parseUrlSafe(urlStr);
  if (!parsed) return false;
  const normalizedPath = parsed.pathname.toLowerCase().replace(/^\/u\/\d+(?=\/|$)/, '') || '/';
  if (normalizedPath === '/' || normalizedPath === '/app') {
    return true;
  }
  if (
    normalizedPath.startsWith('/app/') &&
    !/^\/app\/(download|settings|usage|subscriptions?|billing)(\/|$)/.test(normalizedPath)
  ) {
    return true;
  }
  if (normalizedPath.startsWith('/gem/')) {
    return true;
  }
  return false;
}

/**
 * 判定弹窗 URL 是否属于 OAuth / 二步验证 / Gemini 同源流，需应用内放行以保留 window.opener
 */
function isAllowedInAppPopup(urlStr) {
  if (!urlStr || urlStr === 'about:blank' || urlStr.startsWith('about:blank#')) {
    return true;
  }
  const parsed = parseUrlSafe(urlStr);
  if (!parsed || parsed.protocol !== 'https:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (isAuthDomain(urlStr) || isGeminiWorkspaceUrl(urlStr)) {
    return true;
  }
  if (host.endsWith('.google.com') || host === 'google.com') {
    const p = parsed.pathname.toLowerCase();
    return (
      p.includes('signin') ||
      p.includes('oauth') ||
      p.includes('servicelogin') ||
      p.includes('checkcookie') ||
      p.includes('account')
    );
  }
  return false;
}

/**
 * 返回当前 URL 的域隔离状态，供壳 UI 展示实时安全指示
 */
function getDomainIsolationState(urlStr) {
  if (!urlStr || urlStr === 'about:blank') {
    return {
      zone: 'blank',
      label: '正在连接 Gemini...',
      injectAllowed: false,
      isAuthIsolated: true,
    };
  }
  if (isAuthDomain(urlStr)) {
    return {
      zone: 'auth-isolated',
      label: '认证域 · 零注入隔离保护中',
      injectAllowed: false,
      isAuthIsolated: true,
    };
  }
  if (isGeminiWorkspaceUrl(urlStr)) {
    return {
      zone: 'gemini-workspace',
      label: 'Gemini 工作区 · VibeBridge 就绪',
      injectAllowed: true,
      isAuthIsolated: false,
    };
  }
  const parsed = parseUrlSafe(urlStr);
  if (parsed && parsed.hostname.toLowerCase().endsWith('.google.com')) {
    return {
      zone: 'google-service',
      label: `${parsed.hostname} · 零注入隔离`,
      injectAllowed: false,
      isAuthIsolated: true,
    };
  }
  return {
    zone: 'external',
    label: parsed ? parsed.hostname : '未知页面',
    injectAllowed: false,
    isAuthIsolated: true,
  };
}

/**
 * 为持久化 Gemini Session 配置 UA/Client Hints 净化与权限收敛
 */
function configureGeminiSession(geminiSession, app) {
  const stealthConfig = buildStealthHeadersConfig(process.versions.chrome);

  if (app) {
    app.userAgentFallback = stealthConfig.userAgent;
  }
  geminiSession.setUserAgent(stealthConfig.userAgent);

  geminiSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const sanitized = sanitizeRequestHeaders(details.requestHeaders, stealthConfig, details.url);
    callback({ requestHeaders: sanitized });
  });

  // 仅在 Gemini 工作区放行常规交互所需权限，认证域保持最小权限
  const allowedInGemini = new Set([
    'clipboard-read',
    'clipboard-write',
    'clipboard-sanitized-write',
    'media',
    'notifications',
  ]);
  geminiSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const currentUrl = webContents ? webContents.getURL() : '';
    if (isGeminiWorkspaceUrl(currentUrl) && allowedInGemini.has(permission)) {
      callback(true);
      return;
    }
    callback(false);
  });
  if (typeof geminiSession.setPermissionCheckHandler === 'function') {
    geminiSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      const originUrl =
        requestingOrigin ||
        (webContents && typeof webContents.isDestroyed === 'function' && !webContents.isDestroyed()
          ? webContents.getURL()
          : '');
      return isGeminiWorkspaceUrl(originUrl) && allowedInGemini.has(permission);
    });
  }

  return stealthConfig;
}

/**
 * 挂载原生 OAuth 弹窗放行策略（保持 window.opener 完整可用，且弹窗零业务 preload）
 */
function attachOAuthWindowHandler(webContents, geminiSession, stealthConfig) {
  if (!webContents || webContents.isDestroyed()) return;

  webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedInAppPopup(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 700,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: {
            session: geminiSession,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    }

    const parsed = parseUrlSafe(url);
    if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  webContents.on('did-create-window', (childWindow) => {
    if (!childWindow || childWindow.isDestroyed()) return;
    childWindow.setMenuBarVisibility(false);
    childWindow.webContents.setUserAgent(stealthConfig.userAgent);
    attachOAuthWindowHandler(childWindow.webContents, geminiSession, stealthConfig);
  });
}

/**
 * 隐私安全地检测当前 Google 登录态与页面反风控指纹（绝不碰认证域 DOM，绝不泄露 Cookie 明文）
 */
async function inspectAuthSessionStatus(geminiSession, activeWebContents) {
  let totalGoogleCookies = 0;
  let presentAuthCookies = [];

  try {
    const cookies = await geminiSession.cookies.get({ domain: 'google.com' });
    totalGoogleCookies = cookies.length;
    const seen = new Set();
    for (const c of cookies) {
      if (GOOGLE_AUTH_COOKIE_NAMES.has(c.name) && c.value && !seen.has(c.name)) {
        seen.add(c.name);
        presentAuthCookies.push(c.name);
      }
    }
  } catch {
    // 忽略瞬时 Cookie 查询异常
  }

  const hasLoginSession =
    presentAuthCookies.includes('SID') ||
    presentAuthCookies.includes('__Secure-1PSID') ||
    presentAuthCookies.includes('__Secure-3PSID');

  const currentUrl = activeWebContents && !activeWebContents.isDestroyed() ? activeWebContents.getURL() : '';
  let runtimeProbe = {
    skippedForAuthIsolation: true,
    webdriver: null,
    pageUserAgent: null,
    brands: [],
  };

  // 严格红线：仅在命中 gemini.google.com 工作区时做只读指纹自检；认证域绝对零执行
  if (activeWebContents && !activeWebContents.isDestroyed() && isGeminiWorkspaceUrl(currentUrl)) {
    try {
      const probed = await activeWebContents.executeJavaScript(
        `(() => ({
          webdriver: navigator.webdriver,
          pageUserAgent: navigator.userAgent,
          brands: navigator.userAgentData ? navigator.userAgentData.brands : []
        }))()`,
        true
      );
      runtimeProbe = {
        skippedForAuthIsolation: false,
        webdriver: probed.webdriver,
        pageUserAgent: probed.pageUserAgent,
        brands: Array.isArray(probed.brands) ? probed.brands : [],
      };
    } catch {
      runtimeProbe = {
        skippedForAuthIsolation: false,
        webdriver: null,
        pageUserAgent: null,
        brands: [],
      };
    }
  }

  return {
    hasLoginSession,
    presentAuthCookieNames: presentAuthCookies,
    totalGoogleCookies,
    runtimeProbe,
  };
}

module.exports = {
  AUTH_EXACT_HOSTS,
  GOOGLE_AUTH_COOKIE_NAMES,
  applyPreReadyChromiumFlags,
  stripElectronBrandFromSecChUa,
  buildStealthHeadersConfig,
  sanitizeRequestHeaders,
  isAuthDomain,
  isGeminiWorkspaceUrl,
  isGeminiChatThemeRoute,
  isAllowedInAppPopup,
  getDomainIsolationState,
  configureGeminiSession,
  attachOAuthWindowHandler,
  inspectAuthSessionStatus,
};
