import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const desktopRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(desktopRoot, '..');
const { PROFILE_DIR } = require('../main/paths');
const {
  stripElectronBrandFromSecChUa,
  buildStealthHeadersConfig,
  sanitizeRequestHeaders,
  isAuthDomain,
  isGeminiWorkspaceUrl,
  isGeminiChatThemeRoute,
  isAllowedInAppPopup,
  getDomainIsolationState,
} = require('../main/google-auth');
const {
  mapCdpCookieToElectron,
} = require('../main/browser-auth-bridge');

function testPureFunctions() {
  console.log('[1/3] 运行防风控与登录桥纯函数单元测试...');

  const cfg = buildStealthHeadersConfig('156.0.8078.114');
  assert.strictEqual(cfg.chromeMajor, '156');
  assert.ok(!cfg.userAgent.includes('Electron'), 'UA 不得包含 Electron');
  assert.ok(cfg.userAgent.includes('Chrome/156.0.0.0'), 'UA 应包含对齐的主版本号');

  const stripped = stripElectronBrandFromSecChUa('"Not:A-Brand";v="8", "Chromium";v="156", "Electron";v="45"');
  assert.strictEqual(stripped, '"Not:A-Brand";v="8", "Chromium";v="156"');

  const mixedHeaders = {
    'user-agent': 'Mozilla/5.0 Electron/45.6.0 Chrome/156.0.0.0',
    'SEC-CH-UA': '"Not:A-Brand";v="8", "Electron";v="45", "Chromium";v="156"',
    'Sec-Ch-Ua-Full-Version-List': '"Electron";v="45.6.0", "Chromium";v="156.0.8078.114"',
    Cookie: 'SID=keep-me',
    Referer: 'https://gemini.google.com/',
  };

  const sanitized = sanitizeRequestHeaders(mixedHeaders, cfg);
  assert.strictEqual(sanitized['user-agent'], cfg.userAgent);
  assert.strictEqual(sanitized['User-Agent'], undefined, '不得产生大小写重复 User-Agent 头');
  assert.strictEqual(sanitized['SEC-CH-UA'], '"Not:A-Brand";v="8", "Chromium";v="156"', '应仅剔除 Electron 品牌，不伪造 Google Chrome');
  assert.strictEqual(sanitized['Sec-Ch-Ua-Full-Version-List'], '"Chromium";v="156.0.8078.114"');
  assert.strictEqual(sanitized.Cookie, 'SID=keep-me', '不得篡改 Cookie');
  assert.strictEqual(sanitized.Referer, 'https://gemini.google.com/', '不得篡改 Referer');

  // CDP Cookie 映射单元测试
  assert.strictEqual(
    mapCdpCookieToElectron({ name: 'other', value: '1', domain: '.example.com' }),
    null,
    '非 Google 域 Cookie 必须被过滤'
  );

  const mappedDomain = mapCdpCookieToElectron({
    name: '__Secure-1PSID',
    value: 'abc',
    domain: '.google.com',
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'None',
    expires: 1893456000,
  });
  assert.strictEqual(mappedDomain.url, 'https://google.com/');
  assert.strictEqual(mappedDomain.domain, '.google.com');
  assert.strictEqual(mappedDomain.sameSite, 'no_restriction');
  assert.strictEqual(mappedDomain.secure, true);

  const mappedHostPrefix = mapCdpCookieToElectron({
    name: '__Host-GAPS',
    value: 'xyz',
    domain: 'accounts.google.com',
    path: '/sub',
    secure: false,
    httpOnly: true,
    sameSite: 'Lax',
  });
  assert.strictEqual(mappedHostPrefix.url, 'https://accounts.google.com/');
  assert.strictEqual(mappedHostPrefix.path, '/');
  assert.strictEqual(mappedHostPrefix.domain, undefined, '__Host- Cookie 绝不能设置 domain');
  assert.strictEqual(mappedHostPrefix.secure, true);
  assert.strictEqual(mappedHostPrefix.sameSite, 'lax');

  // 认证域隔离判定
  assert.strictEqual(isAuthDomain('https://accounts.google.com/v3/signin'), true);
  assert.strictEqual(isAuthDomain('https://gds.google.com/web/chip'), true);
  assert.strictEqual(isAuthDomain('https://myaccount.google.com/'), true);
  assert.strictEqual(isAuthDomain('https://login.microsoftonline.com/oauth2'), true);
  assert.strictEqual(isAuthDomain('https://gemini.google.com/app'), false);

  assert.strictEqual(isGeminiWorkspaceUrl('https://gemini.google.com/app'), true);
  assert.strictEqual(isGeminiWorkspaceUrl('http://gemini.google.com/app'), false);
  assert.strictEqual(isGeminiWorkspaceUrl('https://accounts.google.com/'), false);

  // 对话主工作区主题路由白名单判定（官方功能子页如 /usage 不应覆盖底色）
  const chatThemeUrls = [
    'https://gemini.google.com/',
    'https://gemini.google.com/app',
    'https://gemini.google.com/app/chat-123',
    'https://gemini.google.com/u/0/app',
    'https://gemini.google.com/u/1/app/abc?hl=zh-CN',
    'https://gemini.google.com/gem/coding',
    'https://gemini.google.com/u/0/gem/coding/xyz',
  ];
  for (const url of chatThemeUrls) {
    assert.strictEqual(isGeminiChatThemeRoute(url), true, `对话工作区路由应启用主题融合: ${url}`);
  }

  const nonChatThemeUrls = [
    'https://gemini.google.com/usage',
    'https://gemini.google.com/u/0/usage',
    'https://gemini.google.com/settings',
    'https://gemini.google.com/saved-info',
    'https://gemini.google.com/scheduled',
    'https://gemini.google.com/mystuff',
    'https://gemini.google.com/gems',
    'https://gemini.google.com/gems/view',
    'https://gemini.google.com/app/download',
    'https://gemini.google.com/subscriptions',
    'https://accounts.google.com/',
    'http://gemini.google.com/app',
  ];
  for (const url of nonChatThemeUrls) {
    assert.strictEqual(isGeminiChatThemeRoute(url), false, `非对话官方子页或外部域必须保持原生样式: ${url}`);
  }

  assert.strictEqual(isAllowedInAppPopup('about:blank'), true);
  assert.strictEqual(isAllowedInAppPopup('https://accounts.google.com/o/oauth2/auth'), true);
  assert.strictEqual(isAllowedInAppPopup('https://example.com/external'), false);

  const authIso = getDomainIsolationState('https://accounts.google.com/ServiceLogin');
  assert.strictEqual(authIso.zone, 'auth-isolated');
  assert.strictEqual(authIso.injectAllowed, false);

  console.log('  -> 纯函数单元测试全部通过');
}

function testElectronRuntime() {
  console.log('[2/3] 启动真实 Electron 运行时进行 --m0-self-test 实测...');

  const electronExe = path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  assert.ok(fs.existsSync(electronExe), `未找到 Electron 可执行文件: ${electronExe}`);

  const run = spawnSync(electronExe, [desktopRoot, '--m0-self-test'], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });

  if (run.status !== 0) {
    throw new Error(`Electron 自检退出异常 (${run.status}):\nSTDOUT:\n${run.stdout}\nSTDERR:\n${run.stderr}`);
  }

  const line = run.stdout
    .split(/\r?\n/)
    .find((l) => l.startsWith('M0_SELF_TEST_RESULT='));
  assert.ok(line, `未在输出中找到 M0_SELF_TEST_RESULT:\n${run.stdout}`);

  const report = JSON.parse(line.slice('M0_SELF_TEST_RESULT='.length));

  assert.strictEqual(
    path.resolve(report.resolvedProductionProfileDir),
    path.resolve(PROFILE_DIR),
    '生产态 userData 必须配置为独立 profile-electron/'
  );
  assert.notStrictEqual(
    path.resolve(report.userDataPath),
    path.resolve(PROFILE_DIR),
    '--m0-self-test 必须运行在独立临时目录，严禁污染用户 profile-electron/'
  );
  assert.strictEqual(report.pageProbe.webdriver, false, 'navigator.webdriver 必须严格为 false');
  assert.ok(!report.pageProbe.userAgent.includes('Electron'), '页面侧 navigator.userAgent 不得含 Electron');
  assert.ok(
    report.capturedHttpHeaders && report.capturedHttpHeaders['user-agent'],
    '探针必须捕获真实 HTTP user-agent'
  );
  assert.ok(
    !report.capturedHttpHeaders['user-agent'].includes('Electron'),
    '真实 HTTP user-agent 不得含 Electron'
  );

  if (report.capturedHttpHeaders['sec-ch-ua']) {
    assert.ok(
      !report.capturedHttpHeaders['sec-ch-ua'].includes('Electron'),
      '真实 HTTP sec-ch-ua 不得含 Electron'
    );
    assert.ok(
      report.capturedHttpHeaders['sec-ch-ua'].includes(`v="${report.stealthConfig.chromeMajor}"`),
      '真实 HTTP sec-ch-ua 主版本必须与 UA 对齐'
    );
  }

  assert.ok(
    !report.simulatedGoogleHeaders['User-Agent'].includes('Electron') &&
      report.simulatedGoogleHeaders['sec-ch-ua'].includes(`v="${report.stealthConfig.chromeMajor}"`),
    'Google 域请求头净化输出必须消除 Electron 且主版本一致'
  );

  console.log(
    `  -> Electron ${report.versions.electron} (Chromium ${report.versions.chrome}) 运行时防风控实测全部通过`
  );
  console.log(`  -> 实测 HTTP User-Agent: ${report.capturedHttpHeaders['user-agent']}`);
  console.log(`  -> 实测 HTTP Sec-CH-UA : ${report.capturedHttpHeaders['sec-ch-ua'] || '(非安全上下文未发，Google HTTPS 模拟已过)'}`);
  console.log(`  -> 实测 navigator.webdriver: ${report.pageProbe.webdriver}`);
  console.log(`  -> 实测 userData 持久化路径: ${report.userDataPath}`);
}

function testCompliance() {
  console.log('[3/3] 执行工程合规性扫描（无开机自启、1.0 隔离）...');

  const filesToScan = [
    path.join(desktopRoot, 'main', 'index.js'),
    path.join(desktopRoot, 'main', 'google-auth.js'),
    path.join(desktopRoot, 'main', 'browser-auth-bridge.js'),
    path.join(desktopRoot, 'main', 'window.js'),
    path.join(desktopRoot, 'main', 'paths.js'),
    path.join(desktopRoot, 'preload', 'shell-preload.js'),
    path.join(projectRoot, 'Start-VibeStudio-v3.ps1'),
    path.join(projectRoot, 'Start-VibeStudio-v3.bat'),
  ];

  const forbiddenPatterns = [
    /setLoginItemSettings/i,
    /CurrentVersion\\+Run/i,
    /schtasks/i,
    /WScript\.Shell.*Startup/i,
  ];

  for (const file of filesToScan) {
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const pat of forbiddenPatterns) {
      assert.ok(!pat.test(text), `检测到禁止的自启动相关模式 ${pat} 于 ${file}`);
    }
  }

  console.log('  -> 合规性扫描全部通过（零自启动、1.0 目录完全隔离）');

  // 主题 CSS 守卫、Token 完备性与 SPA 路由同步静态校验
  for (const cssName of ['gemini-theme-dark.css', 'gemini-theme-light.css']) {
    const cssPath = path.join(desktopRoot, 'bridge', cssName);
    const cssText = fs.readFileSync(cssPath, 'utf8');
    assert.ok(cssText.includes(':root:has(chat-window,'), `${cssName} 必须包含 :root:has(chat-window, 守卫`);
    assert.ok(cssText.includes('--gm3-sys-color-background'), `${cssName} 必须包含 --gm3-sys-color-background`);
    assert.ok(cssText.includes('--gem-sys-color--background'), `${cssName} 必须包含 --gem-sys-color--background`);
  }
  const windowJsText = fs.readFileSync(path.join(desktopRoot, 'main', 'window.js'), 'utf8');
  assert.ok(
    /on\('did-navigate-in-page'[\s\S]{0,160}applyGeminiVisualTheme/.test(windowJsText),
    'window.js 必须在 did-navigate-in-page 触发 applyGeminiVisualTheme'
  );
  const settingsCenterText = fs.readFileSync(path.join(desktopRoot, 'renderer', 'settings-center.js'), 'utf8');
  const innerHtmlMatches = settingsCenterText.match(/mainEl\.innerHTML\s*=/g) || [];
  assert.strictEqual(innerHtmlMatches.length, 2, 'settings-center.js 中 mainEl.innerHTML = 必须严格保持 2 处');
  console.log('  -> 主题守卫与静态结构校验全部通过');
}

try {
  testPureFunctions();
  testElectronRuntime();
  testCompliance();
  console.log('\n[PASS] Gemini-VibeStudio v3 M0 自动化验证全部通过！');
} catch (err) {
  console.error('\n[FAIL]', err);
  process.exit(1);
}
