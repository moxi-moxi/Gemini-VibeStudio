const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const GOOGLE_SIGNIN_CONTINUE_URL =
  'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp';

// 仅同步以下必要域名的会话 Cookie，绝不读取或导入其他站点的任何 Cookie
const ALLOWED_COOKIE_DOMAINS = [
  'google.com',
  '.google.com',
  'gemini.google.com',
  '.gemini.google.com',
  '.gstatic.com',
  '.googleusercontent.com',
];

const CORE_SESSION_COOKIE_NAMES = new Set(['SID', '__Secure-1PSID', '__Secure-3PSID']);

function getOfficialBrowserCandidates() {
  const localAppData = process.env.LOCALAPPDATA || '';
  return [
    {
      name: 'Google Chrome',
      paths: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      ],
    },
    {
      name: 'Microsoft Edge',
      paths: [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ],
    },
  ];
}

/**
 * 探测本机已安装的正版签名官方浏览器（优先 Google Chrome，其次 Microsoft Edge）
 */
function detectOfficialBrowser() {
  for (const candidate of getOfficialBrowserCandidates()) {
    for (const exePath of candidate.paths) {
      if (exePath && fs.existsSync(exePath)) {
        return {
          found: true,
          name: candidate.name,
          executablePath: exePath,
        };
      }
    }
  }
  return {
    found: false,
    name: '',
    executablePath: '',
  };
}

function isAllowedCookieDomain(domain) {
  if (!domain || typeof domain !== 'string') return false;
  const lower = domain.toLowerCase();
  if (ALLOWED_COOKIE_DOMAINS.includes(lower)) return true;
  return lower.endsWith('.google.com') || lower.endsWith('.gstatic.com') || lower.endsWith('.googleusercontent.com');
}

/**
 * 将 CDP Storage.getCookies 返回条目映射为 Electron session.cookies.set 参数；
 * 不属于 Google/Gemini 域的 Cookie 返回 null 予以过滤。
 */
function mapCdpCookieToElectron(cdpCookie) {
  if (!cdpCookie || typeof cdpCookie.name !== 'string' || !cdpCookie.name) return null;
  if (!isAllowedCookieDomain(cdpCookie.domain)) return null;

  const isHostPrefix = cdpCookie.name.startsWith('__Host-');
  const isSecurePrefix = cdpCookie.name.startsWith('__Secure-');
  const secure = Boolean(cdpCookie.secure || isHostPrefix || isSecurePrefix);
  const rawDomain = String(cdpCookie.domain);
  const isDomainCookie = !isHostPrefix && rawDomain.startsWith('.');
  const host = rawDomain.replace(/^\./, '');
  const cookiePath = isHostPrefix ? '/' : (cdpCookie.path || '/');
  const scheme = secure ? 'https' : 'http';
  const url = `${scheme}://${host}${cookiePath.startsWith('/') ? cookiePath : `/${cookiePath}`}`;

  let sameSite = 'unspecified';
  if (cdpCookie.sameSite === 'Strict') {
    sameSite = 'strict';
  } else if (cdpCookie.sameSite === 'Lax') {
    sameSite = 'lax';
  } else if (cdpCookie.sameSite === 'None') {
    sameSite = secure ? 'no_restriction' : 'lax';
  }

  const mapped = {
    url,
    name: cdpCookie.name,
    value: typeof cdpCookie.value === 'string' ? cdpCookie.value : '',
    path: cookiePath,
    secure,
    httpOnly: Boolean(cdpCookie.httpOnly),
    sameSite,
  };

  if (isDomainCookie) {
    mapped.domain = rawDomain;
  }

  if (typeof cdpCookie.expires === 'number' && Number.isFinite(cdpCookie.expires) && cdpCookie.expires > 0) {
    mapped.expirationDate = cdpCookie.expires;
  }

  return mapped;
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function httpGetJsonLoopback(port, urlPath, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('CDP HTTP 探测超时')));
    req.on('error', reject);
  });
}

/**
 * 纯 Node 原生 RFC6455 环回单次 CDP JSON-RPC 客户端（直连 127.0.0.1，零外部依赖、不受系统代理干扰）
 */
function cdpSend(wsUrl, method, params = {}, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({
      host: parsed.hostname || '127.0.0.1',
      port: Number(parsed.port),
    });

    let settled = false;
    let upgraded = false;
    let recvBuffer = Buffer.alloc(0);
    const requestId = 1;

    const timer = setTimeout(() => {
      finish(new Error(`CDP 指令 ${method} 超时`));
    }, timeoutMs);

    function finish(err, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // 忽略销毁错误
      }
      if (err) reject(err);
      else resolve(result);
    }

    function sendMaskedTextFrame(text) {
      const payload = Buffer.from(text, 'utf8');
      const maskKey = crypto.randomBytes(4);
      let header;
      if (payload.length < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81;
        header[1] = 0x80 | payload.length;
      } else if (payload.length < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(payload.length), 2);
      }
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i += 1) {
        masked[i] = payload[i] ^ maskKey[i % 4];
      }
      socket.write(Buffer.concat([header, maskKey, masked]));
    }

    function tryParseFrames() {
      let messageFragments = [];
      while (recvBuffer.length >= 2) {
        const firstByte = recvBuffer[0];
        const secondByte = recvBuffer[1];
        const fin = (firstByte & 0x80) !== 0;
        const opcode = firstByte & 0x0f;
        const isMasked = (secondByte & 0x80) !== 0;
        let payloadLen = secondByte & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (recvBuffer.length < offset + 2) return;
          payloadLen = recvBuffer.readUInt16BE(offset);
          offset += 2;
        } else if (payloadLen === 127) {
          if (recvBuffer.length < offset + 8) return;
          payloadLen = Number(recvBuffer.readBigUInt64BE(offset));
          offset += 8;
        }

        if (isMasked) offset += 4;
        if (recvBuffer.length < offset + payloadLen) return;

        const payload = recvBuffer.subarray(offset, offset + payloadLen);
        recvBuffer = recvBuffer.subarray(offset + payloadLen);

        if (opcode === 0x08) {
          finish(new Error('CDP WebSocket 连接已关闭'));
          return;
        }
        if (opcode === 0x09 || opcode === 0x0a) {
          continue;
        }

        messageFragments.push(payload);
        if (fin && (opcode === 0x01 || opcode === 0x00)) {
          const fullText = Buffer.concat(messageFragments).toString('utf8');
          messageFragments = [];
          try {
            const msg = JSON.parse(fullText);
            if (msg.id === requestId) {
              if (msg.error) {
                finish(new Error(msg.error.message || 'CDP 返回错误'));
              } else {
                finish(null, msg.result || {});
              }
              return;
            }
          } catch {
            // 忽略无关事件帧
          }
        }
      }
    }

    socket.on('connect', () => {
      const handshake =
        `GET ${parsed.pathname}${parsed.search} HTTP/1.1\r\n` +
        `Host: ${parsed.host}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`;
      socket.write(handshake);
    });

    socket.on('data', (chunk) => {
      recvBuffer = Buffer.concat([recvBuffer, chunk]);
      if (!upgraded) {
        const headerEnd = recvBuffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const headerText = recvBuffer.subarray(0, headerEnd).toString('utf8');
        if (!/^HTTP\/1\.1 101 /i.test(headerText)) {
          finish(new Error('CDP WebSocket 握手失败'));
          return;
        }
        upgraded = true;
        recvBuffer = recvBuffer.subarray(headerEnd + 4);
        sendMaskedTextFrame(JSON.stringify({ id: requestId, method, params }));
      }
      if (upgraded) {
        tryParseFrames();
      }
    });

    socket.on('error', (err) => finish(err));
    socket.on('close', () => {
      if (!settled) finish(new Error('CDP 连接意外断开'));
    });
  });
}

function safeRemoveDir(dirPath) {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {
    // Windows 句柄延迟释放时允许静默忽略
  }
}

/**
 * 创建官方浏览器受信任设备安全登录桥生命周期管理器
 * 采用持久化独立目录 official-auth-profile/ 保留 Google 受信任设备指纹，
 * 既绝不碰用户日常 Chrome 与 1.0 profile/，又让后续续期可静默秒通。
 */
function createBrowserAuthBridge({ geminiSession, profileDir, onStatusChange, onSyncComplete }) {
  const trustedProfileDir = path.join(profileDir, 'official-auth-profile');
  // 清理早期版本遗留的临时目录
  safeRemoveDir(path.join(profileDir, 'auth-browser-temp'));

  let childProc = null;
  let debugPort = 0;
  let pollTimer = null;
  let isSyncing = false;

  let state = {
    status: 'idle',
    browserName: '',
    message: '',
    importedCount: 0,
  };

  function updateState(partial) {
    state = { ...state, ...partial };
    if (typeof onStatusChange === 'function') {
      onStatusChange(getState());
    }
  }

  function getState() {
    return { ...state };
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function stopChildOnly() {
    stopPolling();
    const proc = childProc;
    childProc = null;
    debugPort = 0;
    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch {
        // 忽略进程已退出异常
      }
    }
  }

  async function fetchAllCookiesFromBrowser() {
    if (!debugPort) throw new Error('登录桥调试端口未就绪');
    const versionInfo = await httpGetJsonLoopback(debugPort, '/json/version');
    if (!versionInfo || !versionInfo.webSocketDebuggerUrl) {
      throw new Error('未能获取官方浏览器 CDP 入口');
    }
    const res = await cdpSend(versionInfo.webSocketDebuggerUrl, 'Storage.getCookies', {});
    return Array.isArray(res.cookies) ? res.cookies : [];
  }

  function countCoreCookies(cookies) {
    const matched = new Set();
    for (const c of cookies) {
      if (isAllowedCookieDomain(c.domain) && CORE_SESSION_COOKIE_NAMES.has(c.name) && c.value) {
        matched.add(c.name);
      }
    }
    return matched;
  }

  async function syncNow() {
    if (isSyncing) return { ok: false, reason: 'sync-in-progress' };
    if (!debugPort) {
      updateState({ status: 'error', message: '官方登录窗口未运行，请重新点击发起登录' });
      return { ok: false, reason: 'not-running' };
    }

    isSyncing = true;
    updateState({ status: 'syncing', message: '正在从官方浏览器同步 Google 登录态至独立内核...' });

    try {
      const rawCookies = await fetchAllCookiesFromBrowser();
      const coreMatched = countCoreCookies(rawCookies);
      const hasCoreSession =
        coreMatched.has('SID') ||
        coreMatched.has('__Secure-1PSID') ||
        coreMatched.has('__Secure-3PSID');

      if (!hasCoreSession) {
        updateState({
          status: 'waiting-login',
          message: '尚未检测到完成登录的 Google 凭证，请先在弹出的 Chrome 窗口完成登录后再点「立即同步」',
        });
        return { ok: false, reason: 'no-core-cookies' };
      }

      let importedCount = 0;
      for (const c of rawCookies) {
        const mapped = mapCdpCookieToElectron(c);
        if (!mapped) continue;
        try {
          await geminiSession.cookies.set(mapped);
          importedCount += 1;
        } catch {
          // 跳过个别不兼容的辅助 Cookie
        }
      }

      await geminiSession.cookies.flushStore();
      stopChildOnly();

      updateState({
        status: 'success',
        importedCount,
        message: `已安全同步 ${importedCount} 项凭证至独立内核（受信任设备态已保留），正在载入 Gemini 工作区...`,
      });

      if (typeof onSyncComplete === 'function') {
        await onSyncComplete({ importedCount, coreMatched: Array.from(coreMatched) });
      }

      return { ok: true, importedCount };
    } catch (err) {
      updateState({
        status: 'waiting-login',
        message: `同步重试提示：${err.message || '浏览器尚未就绪'}`,
      });
      return { ok: false, reason: err.message };
    } finally {
      isSyncing = false;
    }
  }

  async function pollOnce() {
    if (!debugPort || isSyncing) return;
    try {
      const targets = await httpGetJsonLoopback(debugPort, '/json/list', 1500);
      const reachedGemini =
        Array.isArray(targets) &&
        targets.some((t) => typeof t.url === 'string' && t.url.startsWith('https://gemini.google.com'));
      if (!reachedGemini) return;

      const cookies = await fetchAllCookiesFromBrowser();
      const coreMatched = countCoreCookies(cookies);
      if (coreMatched.has('SID') && (coreMatched.has('__Secure-1PSID') || coreMatched.has('__Secure-3PSID'))) {
        await syncNow();
      }
    } catch {
      // 浏览器冷启动阶段 CDP 端口尚未监听属于正常现象，下一秒继续轮询
    }
  }

  async function start() {
    if (childProc && !childProc.killed) {
      return getState();
    }

    const browser = detectOfficialBrowser();
    if (!browser.found) {
      updateState({
        status: 'error',
        browserName: '',
        message: '未在本机检测到官方 Google Chrome 或 Microsoft Edge',
      });
      return getState();
    }

    fs.mkdirSync(trustedProfileDir, { recursive: true });

    try {
      debugPort = await getFreeLoopbackPort();
    } catch (err) {
      updateState({
        status: 'error',
        browserName: browser.name,
        message: `分配本地环回端口失败：${err.message}`,
      });
      return getState();
    }

    updateState({
      status: 'launching',
      browserName: browser.name,
      importedCount: 0,
      message: `正在启动官方 ${browser.name} 受信任安全登录窗口...`,
    });

    const args = [
      `--user-data-dir=${trustedProfileDir}`,
      `--remote-debugging-port=${debugPort}`,
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--window-size=560,760',
      GOOGLE_SIGNIN_CONTINUE_URL,
    ];

    const proc = spawn(browser.executablePath, args, {
      detached: false,
      stdio: 'ignore',
    });
    childProc = proc;

    proc.on('exit', () => {
      if (childProc === proc) {
        stopPolling();
        childProc = null;
        debugPort = 0;
        if (state.status !== 'success' && state.status !== 'syncing') {
          updateState({
            status: 'cancelled',
            message: '官方登录窗口已关闭，如需继续请重新发起登录',
          });
        }
      }
    });

    proc.on('error', (err) => {
      if (childProc === proc) {
        stopChildOnly();
        updateState({
          status: 'error',
          message: `启动 ${browser.name} 失败：${err.message}`,
        });
      }
    });

    updateState({
      status: 'waiting-login',
      browserName: browser.name,
      message: `请在弹出的官方 ${browser.name} 窗口完成 Google 登录与 PIN/密钥验证；进入 Gemini 后将自动同步`,
    });

    stopPolling();
    pollTimer = setInterval(pollOnce, 600);
    return getState();
  }

  function cancel() {
    stopChildOnly();
    updateState({
      status: 'idle',
      message: '',
    });
    return getState();
  }

  function resetTrustedProfile() {
    stopChildOnly();
    safeRemoveDir(trustedProfileDir);
    updateState({
      status: 'idle',
      message: '已清理受信任登录桥设备记录，下次登录将重新验证身份',
    });
    return getState();
  }

  return {
    getState,
    start,
    syncNow,
    cancel,
    resetTrustedProfile,
  };
}

module.exports = {
  GOOGLE_SIGNIN_CONTINUE_URL,
  ALLOWED_COOKIE_DOMAINS,
  detectOfficialBrowser,
  mapCdpCookieToElectron,
  createBrowserAuthBridge,
};
