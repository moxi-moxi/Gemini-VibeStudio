const fs = require('fs');
const path = require('path');

const REQUIRED_SELECTOR_KEYS = [
  'inputEditor',
  'sendButton',
  'stopButton',
  'responseContainer',
  'userQueryContainer',
];

function validateSelectorsObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'selectors.json 根节点必须为 JSON 对象' };
  }
  const missing = [];
  const invalid = [];
  for (const key of REQUIRED_SELECTOR_KEYS) {
    if (!(key in obj)) {
      missing.push(key);
    } else if (!Array.isArray(obj[key]) || obj[key].length === 0 || obj[key].some((x) => typeof x !== 'string' || !x.trim())) {
      invalid.push(key);
    }
  }
  if (missing.length > 0) {
    return { ok: false, error: `缺少必需选择器字段：${missing.join(', ')}` };
  }
  if (invalid.length > 0) {
    return { ok: false, error: `以下选择器字段必须为非空字符串数组：${invalid.join(', ')}` };
  }
  return { ok: true, error: '' };
}

function safeReadJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

/**
 * 毫秒级无卡顿启动健康自检
 */
function runStartupHealthCheck({
  isPortable = false,
  projectRoot,
  desktopRoot,
  profileDir,
  studioConfigPath,
  bridgeDir,
  officialBrowser = {},
  backendStatus = {},
} = {}) {
  const items = [];

  // 1. 运行时与便携形态
  items.push({
    id: 'runtime',
    name: '桌面客户端运行时',
    status: 'ok',
    detail: `Electron ${process.versions.electron || '--'} (${isPortable ? '绿色便携态' : '开发工程态'})`,
    hint: `根目录：${projectRoot}`,
  });

  // 2. 独立持久化目录读写检查
  let profileOk = false;
  let profileDetail = profileDir;
  try {
    fs.mkdirSync(profileDir, { recursive: true });
    fs.accessSync(profileDir, fs.constants.R_OK | fs.constants.W_OK);
    profileOk = true;
  } catch (err) {
    profileDetail = err.message || profileDir;
  }
  items.push({
    id: 'profile',
    name: '独立会话目录 (profile-electron)',
    status: profileOk ? 'ok' : 'error',
    detail: profileOk ? '目录可读写（已与 1.0 完全隔离）' : `不可读写：${profileDetail}`,
    hint: profileOk ? '' : '请检查目录权限或磁盘只读属性',
  });

  // 3. Python .venv
  const pyExe = path.join(projectRoot, '.venv', 'Scripts', 'python.exe');
  const pyOk = fs.existsSync(pyExe);
  items.push({
    id: 'python',
    name: 'Python 独立虚拟环境 (.venv)',
    status: pyOk ? 'ok' : 'warn',
    detail: pyOk ? '已就绪 (.venv/Scripts/python.exe)' : '未找到 .venv（可在目标机运行 scripts/doctor.ps1 重建）',
    hint: pyOk ? '' : '运行 scripts\\doctor.ps1 可自动初始化 Python 环境与依赖',
  });

  // 4. Proxy 依赖
  const proxyEntry = path.join(
    projectRoot,
    'proxy',
    'node_modules',
    '@srbhptl39',
    'mcp-superassistant-proxy',
    'dist',
    'index.js'
  );
  const proxyOk = fs.existsSync(proxyEntry);
  items.push({
    id: 'proxy_deps',
    name: '本地 MCP Proxy 运行依赖',
    status: proxyOk ? 'ok' : 'error',
    detail: proxyOk ? '已就绪' : '缺少 proxy/node_modules 依赖',
    hint: proxyOk ? '' : '请在 proxy 目录执行 npm install 或运行 scripts/doctor.ps1',
  });

  // 5. RTK 工具
  const rtkExe = path.join(projectRoot, 'runtime', 'rtk.exe');
  const rtkOk = fs.existsSync(rtkExe);
  items.push({
    id: 'rtk',
    name: 'RTK 命令输出压缩器',
    status: rtkOk ? 'ok' : 'warn',
    detail: rtkOk ? '已就绪 (runtime/rtk.exe)' : '未找到 runtime/rtk.exe（核心功能仍可运行）',
    hint: rtkOk ? '' : '按需将 rtk.exe 放入 runtime 目录',
  });

  // 6. studio.json 与 mcp-registry.json
  let cfgStatus = 'ok';
  let cfgDetail = '配置文件结构有效';
  let cfgHint = '';
  try {
    const stu = safeReadJson(studioConfigPath);
    const regPath = path.join(path.dirname(studioConfigPath), 'mcp-registry.json');
    const reg = safeReadJson(regPath);
    const srvCount = Array.isArray(reg.servers) ? reg.servers.length : 0;
    const pPort = (stu.proxy && stu.proxy.port) || 33006;
    const dPort = (stu.dashboard && stu.dashboard.port) || 33007;
    cfgDetail = `端口 ${pPort}/${dPort} · 已注册 ${srvCount} 个 MCP 模块`;
  } catch (err) {
    cfgStatus = 'error';
    cfgDetail = `配置解析失败：${err.message}`;
    cfgHint = '请检查 config/studio.json 与 config/mcp-registry.json JSON 格式';
  }
  items.push({
    id: 'studio_config',
    name: '核心工程配置 (studio / registry)',
    status: cfgStatus,
    detail: cfgDetail,
    hint: cfgHint,
  });

  // 7. selectors.json 校验
  let selStatus = 'ok';
  let selDetail = 'DOM 选择器配置完整（支持热更新）';
  let selHint = '';
  const selPath = path.join(bridgeDir || path.join(desktopRoot, 'bridge'), 'selectors.json');
  try {
    const selObj = safeReadJson(selPath);
    const res = validateSelectorsObject(selObj);
    if (!res.ok) {
      selStatus = 'error';
      selDetail = res.error;
      selHint = '可在「运维与日志」中在线修复并热保存 selectors.json';
    } else {
      selDetail = `v${selObj.version || 1} · 5 组核心语义选择器完备`;
    }
  } catch (err) {
    selStatus = 'error';
    selDetail = `selectors.json 解析失败：${err.message}`;
    selHint = '请检查 desktop/bridge/selectors.json JSON 语法';
  }
  items.push({
    id: 'selectors',
    name: 'VibeBridge 选择器配置',
    status: selStatus,
    detail: selDetail,
    hint: selHint,
  });

  // 8. 官方浏览器安全登录桥
  const authOk = Boolean(officialBrowser && officialBrowser.found);
  items.push({
    id: 'auth_bridge',
    name: 'Google 受信任浏览器登录桥',
    status: authOk ? 'ok' : 'warn',
    detail: authOk ? `${officialBrowser.name} 可用` : '未检测到 Chrome / Edge',
    hint: authOk ? '' : '推荐安装官方 Chrome 以支持 Passkey 安全登录同步',
  });

  // 9. 本地后台服务状态
  const dashUp = Boolean(backendStatus && backendStatus.dashboardRunning);
  const proxyUp = Boolean(backendStatus && backendStatus.proxyRunning);
  let backendItemStatus = 'warn';
  let backendDetail = '后端启动中...';
  if (backendStatus && backendStatus.state === 'error') {
    backendItemStatus = 'error';
    backendDetail = backendStatus.error || '后端启动异常';
  } else if (dashUp && proxyUp) {
    backendItemStatus = 'ok';
    backendDetail = 'Dashboard 与 MCP Proxy 均已就绪';
  }
  items.push({
    id: 'backend',
    name: '本地托管后端与 MCP 网关',
    status: backendItemStatus,
    detail: backendDetail,
    hint: backendItemStatus === 'ok' ? '' : '如长期未就绪请查看「运维与日志」中的启动器日志',
  });

  const passedCount = items.filter((i) => i.status === 'ok').length;
  const hasError = items.some((i) => i.status === 'error');
  const hasWarn = items.some((i) => i.status === 'warn');

  return {
    overall: hasError ? 'error' : hasWarn ? 'warn' : 'ok',
    passedCount,
    totalCount: items.length,
    checkedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    items,
  };
}

module.exports = {
  REQUIRED_SELECTOR_KEYS,
  validateSelectorsObject,
  runStartupHealthCheck,
};
