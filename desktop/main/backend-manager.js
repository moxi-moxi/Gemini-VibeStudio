const fs = require('fs');
const http = require('http');
const { spawn, execFile } = require('child_process');
const {
  PROJECT_ROOT,
  STUDIO_CONFIG_PATH,
  DASHBOARD_SESSION_PATH,
  VENV_PYTHON_PATH,
  VENV_PYTHONW_PATH,
  DASHBOARD_SERVER_PATH,
} = require('./paths');

function readStudioConfig() {
  try {
    const raw = fs.readFileSync(STUDIO_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getEndpoints() {
  const cfg = readStudioConfig();
  const dash = cfg.dashboard || {};
  const proxy = cfg.proxy || {};
  return {
    dashboardHost: dash.host || '127.0.0.1',
    dashboardPort: Number(dash.port) || 33007,
    proxyHost: proxy.host || '127.0.0.1',
    proxyPort: Number(proxy.port) || 33006,
    proxyPath: proxy.path || '/mcp',
  };
}

function readDashboardToken() {
  try {
    const raw = fs.readFileSync(DASHBOARD_SESSION_PATH, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.token === 'string' ? parsed.token : '';
  } catch {
    return '';
  }
}

function httpJsonLoopback({ host, port, method = 'GET', reqPath, headers = {}, body = null, timeoutMs = 6000 }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }

    const req = http.request(
      {
        host,
        port,
        path: reqPath,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            json = { raw: text };
          }
          resolve({ status: res.statusCode || 0, data: json, raw: text });
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error(`请求 ${reqPath} 超时`)));
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function taskkillTree(pid) {
  return new Promise((resolve) => {
    if (!pid) {
      resolve();
      return;
    }
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

function createBackendManager({ onStatusChange } = {}) {
  let proc = null;
  let startedByUs = false;
  let stopping = false;
  let status = {
    state: 'stopped', // stopped | starting | running | error
    dashboardRunning: false,
    proxyRunning: false,
    dashboardUrl: '',
    proxyUrl: '',
    error: '',
  };

  function emit(partial) {
    status = { ...status, ...partial };
    if (typeof onStatusChange === 'function') {
      onStatusChange(getStatus());
    }
  }

  function getStatus() {
    return { ...status };
  }

  async function healthCheck() {
    const ep = getEndpoints();
    try {
      const res = await httpJsonLoopback({
        host: ep.dashboardHost,
        port: ep.dashboardPort,
        method: 'GET',
        reqPath: '/api/health',
        timeoutMs: 1200,
      });
      if (res.status === 200 && res.data && res.data.ok) {
        return {
          dashboardRunning: true,
          proxyRunning: Boolean(res.data.proxy_running),
        };
      }
    } catch {
      // 未监听
    }
    return { dashboardRunning: false, proxyRunning: false };
  }

  async function start({ waitForProxy = true, timeoutMs = 25000 } = {}) {
    const ep = getEndpoints();
    const dashboardUrl = `http://${ep.dashboardHost}:${ep.dashboardPort}`;
    const proxyUrl = `http://${ep.proxyHost}:${ep.proxyPort}${ep.proxyPath}`;

    const already = await healthCheck();
    if (already.dashboardRunning) {
      emit({
        state: 'running',
        dashboardRunning: true,
        proxyRunning: already.proxyRunning,
        dashboardUrl,
        proxyUrl,
        error: '',
      });
      return getStatus();
    }

    if (!fs.existsSync(VENV_PYTHON_PATH)) {
      emit({
        state: 'error',
        dashboardUrl,
        proxyUrl,
        error: `未找到独立 Python 虚拟环境：${VENV_PYTHON_PATH}`,
      });
      return getStatus();
    }

    if (!fs.existsSync(DASHBOARD_SERVER_PATH)) {
      emit({
        state: 'error',
        dashboardUrl,
        proxyUrl,
        error: `未找到控制中心后端入口：${DASHBOARD_SERVER_PATH}`,
      });
      return getStatus();
    }

    stopping = false;
    emit({
      state: 'starting',
      dashboardRunning: false,
      proxyRunning: false,
      dashboardUrl,
      proxyUrl,
      error: '',
    });

    const pythonExec = fs.existsSync(VENV_PYTHONW_PATH) ? VENV_PYTHONW_PATH : VENV_PYTHON_PATH;
    const child = spawn(pythonExec, [DASHBOARD_SERVER_PATH], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        STUDIO_ROOT: PROJECT_ROOT,
        PYTHONIOENCODING: 'utf-8',
      },
    });
    proc = child;
    startedByUs = true;

    child.on('exit', (code) => {
      if (proc === child) {
        proc = null;
        if (!stopping) {
          emit({
            state: 'error',
            dashboardRunning: false,
            proxyRunning: false,
            error: `托管后端意外退出 (code=${code})`,
          });
        } else {
          emit({
            state: 'stopped',
            dashboardRunning: false,
            proxyRunning: false,
          });
        }
      }
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (stopping || (proc === null && startedByUs)) break;
      const h = await healthCheck();
      if (h.dashboardRunning && (!waitForProxy || h.proxyRunning)) {
        emit({
          state: 'running',
          dashboardRunning: true,
          proxyRunning: h.proxyRunning,
          dashboardUrl,
          proxyUrl,
          error: '',
        });
        return getStatus();
      }
      await sleep(300);
    }

    const finalH = await healthCheck();
    if (finalH.dashboardRunning) {
      emit({
        state: 'running',
        dashboardRunning: true,
        proxyRunning: finalH.proxyRunning,
        dashboardUrl,
        proxyUrl,
        error: finalH.proxyRunning ? '' : '控制中心已启动，MCP Proxy 仍在冷启动中',
      });
      return getStatus();
    }

    emit({
      state: 'error',
      dashboardRunning: false,
      proxyRunning: false,
      error: '等待托管后端就绪超时，请检查 state/logs/ 目录日志',
    });
    return getStatus();
  }

  async function dashboardRequest(method, apiPath, body = null, timeoutMs = 10000) {
    const ep = getEndpoints();
    const token = readDashboardToken();
    const res = await httpJsonLoopback({
      host: ep.dashboardHost,
      port: ep.dashboardPort,
      method,
      reqPath: apiPath,
      headers: token ? { 'x-studio-token': token } : {},
      body,
      timeoutMs,
    });
    if (res.status >= 400) {
      const msg = (res.data && (res.data.error || res.data.detail)) || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return res.data;
  }

  async function restartProxy() {
    const res = await dashboardRequest('POST', '/api/proxy/restart', {}, 25000);
    const h = await healthCheck();
    emit({
      dashboardRunning: h.dashboardRunning,
      proxyRunning: Boolean(res.running || h.proxyRunning),
    });
    return res;
  }

  async function stop() {
    stopping = true;
    const pid = proc && !proc.killed ? proc.pid : 0;

    if (startedByUs) {
      try {
        await dashboardRequest('POST', '/api/app/shutdown', {}, 2500);
      } catch {
        // 忽略关闭通知异常，后续用 taskkill 兜底
      }

      const deadline = Date.now() + 2500;
      while (proc && Date.now() < deadline) {
        await sleep(150);
      }
      if (pid) {
        await taskkillTree(pid);
      }
    }

    proc = null;
    startedByUs = false;
    emit({
      state: 'stopped',
      dashboardRunning: false,
      proxyRunning: false,
    });
  }

  return {
    getEndpoints,
    getStatus,
    healthCheck,
    start,
    stop,
    dashboardRequest,
    restartProxy,
  };
}

module.exports = {
  readStudioConfig,
  getEndpoints,
  createBackendManager,
};
