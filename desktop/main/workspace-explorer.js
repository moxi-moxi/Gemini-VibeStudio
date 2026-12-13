const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isSensitivePath, resolveSafeWorkspaceFile } = require('./diff-engine');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  'out',
  'target',
  '.cache',
  '.idea',
]);

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico', '.bmp']);

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function resolveWorkspaceRoot(workspaceAlias, workspacePaths = {}, primaryWorkspace = '') {
  const alias = String(workspaceAlias || primaryWorkspace || '').trim();
  if (!alias || !workspacePaths || !workspacePaths[alias]) {
    return null;
  }
  const rootAbs = path.resolve(String(workspacePaths[alias]));
  try {
    if (!fs.existsSync(rootAbs) || !fs.statSync(rootAbs).isDirectory()) {
      return null;
    }
  } catch {
    return null;
  }
  return { alias, rootAbs };
}

function listWorkspaceDir({ workspaceAlias = '', relDir = '', workspacePaths = {}, primaryWorkspace = '' } = {}) {
  const ws = resolveWorkspaceRoot(workspaceAlias, workspacePaths, primaryWorkspace);
  if (!ws) {
    return { ok: false, error: '当前未绑定有效项目文件夹', entries: [] };
  }

  const cleanRel = String(relDir || '').trim();
  const targetDir = cleanRel ? path.resolve(ws.rootAbs, cleanRel) : ws.rootAbs;
  if (targetDir !== ws.rootAbs && !targetDir.startsWith(`${ws.rootAbs}${path.sep}`)) {
    return { ok: false, error: '路径越界，已拦截', entries: [] };
  }

  const relFromRoot = path.relative(ws.rootAbs, targetDir).replace(/\\/g, '/');
  if (relFromRoot && isSensitivePath(relFromRoot)) {
    return { ok: false, error: '敏感目录已禁止浏览', entries: [] };
  }

  let dirEntries = [];
  try {
    dirEntries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: `读取目录失败: ${err.message}`, entries: [] };
  }

  const items = [];
  for (const ent of dirEntries) {
    const name = ent.name;
    if (ent.isDirectory() && IGNORED_DIRS.has(name)) continue;
    const itemRel = relFromRoot ? `${relFromRoot}/${name}` : name;
    if (isSensitivePath(itemRel)) continue;

    const absItem = path.join(targetDir, name);
    let size = 0;
    if (ent.isFile()) {
      try {
        size = fs.statSync(absItem).size;
      } catch {
        size = 0;
      }
    }
    items.push({
      name,
      relPath: itemRel,
      isDir: ent.isDirectory(),
      isHidden: name.startsWith('.'),
      size,
      ext: ent.isDirectory() ? '' : path.extname(name).toLowerCase(),
    });
  }

  items.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    const aDot = Boolean(a.isHidden);
    const bDot = Boolean(b.isHidden);
    if (aDot !== bDot) return aDot ? 1 : -1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    ok: true,
    alias: ws.alias,
    rootPath: ws.rootAbs,
    relDir: relFromRoot,
    entries: items.slice(0, 300),
    truncated: items.length > 300,
  };
}

function readWorkspaceFilePreview({
  workspaceAlias = '',
  relPath = '',
  workspacePaths = {},
  primaryWorkspace = '',
  maxBytes = 262144,
} = {}) {
  const resolved = resolveSafeWorkspaceFile(relPath, workspaceAlias, workspacePaths, primaryWorkspace);
  if (!resolved) {
    return { ok: false, error: '目标文件未解析到当前已挂载工作区' };
  }
  if (resolved.blocked) {
    return { ok: false, error: '命中敏感文件安全策略，已禁止预览内容' };
  }

  try {
    if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
      return { ok: false, error: '目标文件不存在或不是常规文件' };
    }
  } catch (err) {
    return { ok: false, error: err.message || '无法访问文件' };
  }

  const stat = fs.statSync(resolved.absPath);
  const ext = path.extname(resolved.absPath).toLowerCase();
  const rootAbs = path.resolve(workspacePaths[resolved.alias]);
  const relNorm = path.relative(rootAbs, resolved.absPath).replace(/\\/g, '/');

  if (IMAGE_EXTS.has(ext)) {
    return {
      ok: true,
      alias: resolved.alias,
      relPath: relNorm,
      absPath: resolved.absPath,
      displayPath: resolved.displayPath,
      ext,
      size: stat.size,
      isImage: true,
      isBinary: false,
      isMarkdown: false,
      isHtml: false,
      content: '',
      truncated: false,
    };
  }

  const fd = fs.openSync(resolved.absPath, 'r');
  try {
    const readCap = Math.min(stat.size, maxBytes + 1);
    const buf = Buffer.alloc(readCap);
    const bytesRead = fs.readSync(fd, buf, 0, readCap, 0);
    const slice = buf.subarray(0, bytesRead);

    // 检测前 8KB 是否包含 NUL 字节判断二进制文件
    const probeLen = Math.min(bytesRead, 8192);
    for (let i = 0; i < probeLen; i += 1) {
      if (slice[i] === 0) {
        return {
          ok: true,
          alias: resolved.alias,
          relPath: relNorm,
          absPath: resolved.absPath,
          displayPath: resolved.displayPath,
          ext,
          size: stat.size,
          isImage: false,
          isBinary: true,
          isMarkdown: false,
          isHtml: false,
          content: '',
          truncated: false,
        };
      }
    }

    const truncated = stat.size > maxBytes || bytesRead > maxBytes;
    const textBuf = truncated ? slice.subarray(0, maxBytes) : slice;
    return {
      ok: true,
      alias: resolved.alias,
      relPath: relNorm,
      absPath: resolved.absPath,
      displayPath: resolved.displayPath,
      ext,
      size: stat.size,
      isImage: false,
      isBinary: false,
      isMarkdown: /\.(md|markdown|mdc)$/i.test(ext),
      isHtml: /\.(html|htm)$/i.test(ext),
      content: textBuf.toString('utf8'),
      truncated,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function moveFileToRollbackTrash(absPath) {
  const trashDir = path.join(os.tmpdir(), 'vibestudio-rollback-trash');
  fs.mkdirSync(trashDir, { recursive: true });
  const base = path.basename(absPath);
  const dest = path.join(trashDir, `${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${base}`);
  fs.copyFileSync(absPath, dest);
  fs.unlinkSync(absPath);
  return dest;
}

function rollbackWorkspaceFile({
  targetPath = '',
  workspaceAlias = '',
  workspacePaths = {},
  primaryWorkspace = '',
  snapshotInfo = null,
} = {}) {
  const resolved = resolveSafeWorkspaceFile(targetPath, workspaceAlias, workspacePaths, primaryWorkspace);
  if (!resolved) {
    return { ok: false, error: '目标文件未解析到当前已挂载工作区' };
  }
  if (resolved.blocked) {
    return { ok: false, error: '敏感文件已拦截，禁止回滚操作' };
  }

  const rootAbs = path.resolve(workspacePaths[resolved.alias]);
  const relGit = path.relative(rootAbs, resolved.absPath).replace(/\\/g, '/');

  // 策略 1：优先使用该步执行前留存的精准快照
  if (snapshotInfo && typeof snapshotInfo === 'object') {
    if (snapshotInfo.existedBefore === true && snapshotInfo.backupPath && fs.existsSync(snapshotInfo.backupPath)) {
      fs.mkdirSync(path.dirname(resolved.absPath), { recursive: true });
      fs.copyFileSync(snapshotInfo.backupPath, resolved.absPath);
      return {
        ok: true,
        mode: 'snapshot-restore',
        displayPath: resolved.displayPath,
        message: `已按修改前快照还原 ${resolved.displayPath}`,
      };
    }
    if (snapshotInfo.existedBefore === false) {
      if (fs.existsSync(resolved.absPath)) {
        moveFileToRollbackTrash(resolved.absPath);
      }
      return {
        ok: true,
        mode: 'snapshot-remove-new',
        displayPath: resolved.displayPath,
        message: `已清理本次新建的文件 ${resolved.displayPath}`,
      };
    }
    if (snapshotInfo.existedBefore === true && !snapshotInfo.backupPath && snapshotInfo.skippedReason) {
      // 超大文件未留快照：不回退到 Git HEAD（可能覆盖其他未提交改动），明确提示改用「备份」页签
      return {
        ok: false,
        error: `${snapshotInfo.skippedReason}；为避免覆盖其他未提交改动，请改用右侧「备份」页签的 Git 快照恢复`,
      };
    }
  }

  // 策略 2：Git 单文件回滚兜底
  try {
    const insideGit = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: rootAbs,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (insideGit === 'true') {
      let isTracked = false;
      try {
        execFileSync('git', ['ls-files', '--error-unmatch', relGit], {
          cwd: rootAbs,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        isTracked = true;
      } catch {
        isTracked = false;
      }

      if (isTracked) {
        execFileSync('git', ['checkout', 'HEAD', '--', relGit], {
          cwd: rootAbs,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return {
          ok: true,
          mode: 'git-restore',
          displayPath: resolved.displayPath,
          message: `已通过 Git HEAD 还原 ${resolved.displayPath}`,
        };
      }

      if (fs.existsSync(resolved.absPath)) {
        moveFileToRollbackTrash(resolved.absPath);
        return {
          ok: true,
          mode: 'untracked-remove',
          displayPath: resolved.displayPath,
          message: `已移除未跟踪的新建文件 ${resolved.displayPath}`,
        };
      }
    }
  } catch {
    // 非 Git 仓库或 git 不可用
  }

  return {
    ok: false,
    error: '未找到该步骤的修改前快照，且当前项目非 Git 仓库，无法自动单文件回滚',
  };
}

function validateLocalPreviewUrl(rawUrl) {
  let s = String(rawUrl || '').trim();
  if (!s) {
    return { ok: false, url: '', error: '请输入本地预览地址（如 http://localhost:3000）' };
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(s)) {
    s = `http://${s}`;
  }
  let parsed = null;
  try {
    parsed = new URL(s);
  } catch {
    return { ok: false, url: '', error: 'URL 格式无效' };
  }
  if (parsed.protocol !== 'http:') {
    return { ok: false, url: '', error: '页面预览仅允许 http:// 本地回环地址，禁止公网或脚本协议' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
    return { ok: false, url: '', error: '安全隔离限制：右侧预览仅支持 localhost / 127.0.0.1 本地服务' };
  }
  if (host === '::1' || host === '[::1]') {
    parsed.hostname = 'localhost';
  }
  return { ok: true, url: parsed.toString(), error: '' };
}

function probeSinglePort(port, timeoutMs = 180, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

async function probeLocalDevPorts(ports = [3000, 5173, 5174, 4173, 8080, 8081, 8090, 8000, 8888, 9000, 3001, 3002, 4200]) {
  const results = await Promise.all(
    ports.map(async (p) => {
      if (await probeSinglePort(p, 180, '127.0.0.1')) return { port: p, open: true, host: '127.0.0.1' };
      // 仅监听 IPv6 ::1 的开发服务（部分 Vite / Next 默认行为），用 localhost 访问
      if (await probeSinglePort(p, 180, '::1')) return { port: p, open: true, host: 'localhost' };
      return { port: p, open: false, host: '' };
    })
  );
  return results.filter((r) => r.open).map((r) => ({ port: r.port, url: `http://${r.host}:${r.port}/` }));
}

/**
 * 注入到静态预览 HTML 的轻量客户端：把 console / 未捕获错误通过 postMessage 回传给宿主（右侧「预览」控制台），
 * 并通过 SSE 监听项目文件保存事件实现热刷新。仅对本工具自己托管的静态页面生效（外部开发服务器自带 HMR 且跨源无法捕获）。
 */
const PREVIEW_CLIENT_CONSOLE_LINES = [
  'function fmt(a){try{return typeof a==="string"?a:(a instanceof Error?(a.stack||a.message):JSON.stringify(a));}catch(e){return String(a);}}',
  'function send(level,text){try{parent.postMessage({type:"__vibe_console",level:level,text:String(text).slice(0,2000)},"*");}catch(e){}}',
  '["log","info","warn","error"].forEach(function(k){var o=console[k];console[k]=function(){try{send(k,Array.prototype.map.call(arguments,fmt).join(" "));}catch(e){}return o.apply(console,arguments);};});',
  'window.addEventListener("error",function(e){send("error",(e.message||"脚本错误")+" ("+(e.filename||"").split("/").slice(-1)[0]+":"+(e.lineno||0)+")");});',
  'window.addEventListener("unhandledrejection",function(e){send("error","未处理的 Promise 拒绝："+fmt(e.reason));});',
];
const PREVIEW_CLIENT_RELOAD_LINE =
  'try{var base=location.pathname.split("/")[1];var es=new EventSource("/"+base+"/__vibe/events");es.onmessage=function(m){if(m.data==="reload"){send("info","检测到文件保存，已自动刷新");location.reload();}};}catch(e){}';
/** 静态托管页：控制台回传 + 保存即热刷新（SSE） */
const PREVIEW_CLIENT_JS = ['(function(){', ...PREVIEW_CLIENT_CONSOLE_LINES, PREVIEW_CLIENT_RELOAD_LINE, '})();'].join('\n');
/** 经本地回环代理的开发服务页：仅控制台回传（热更新由开发服务器自带 HMR 负责） */
const PREVIEW_CLIENT_CONSOLE_JS = ['(function(){', ...PREVIEW_CLIENT_CONSOLE_LINES, '})();'].join('\n');

const PREVIEW_WATCH_IGNORE = /(^|[\\/])(node_modules|\.git|\.venv|venv|dist|build|__pycache__|\.next|out|target|\.cache)([\\/]|$)/;

function createLocalPreviewServer() {
  let server = null;
  let listenPort = 0;
  let currentRoot = '';
  const roots = new Map();
  const watchers = new Map(); // token -> { watcher, clients:Set, timer }
  let activeToken = '';

  function ensureWatcher(token) {
    if (watchers.has(token)) return watchers.get(token);
    const entry = { watcher: null, clients: new Set(), timer: null };
    const rootDir = roots.get(token);
    if (rootDir) {
      try {
        entry.watcher = fs.watch(rootDir, { recursive: true }, (_evt, fname) => {
          if (fname && PREVIEW_WATCH_IGNORE.test(String(fname))) return;
          if (entry.timer) clearTimeout(entry.timer);
          entry.timer = setTimeout(() => {
            entry.timer = null;
            for (const c of entry.clients) {
              try {
                c.write('data: reload\n\n');
              } catch {
                // 客户端已断开
              }
            }
          }, 200);
        });
        entry.watcher.on('error', () => {});
      } catch {
        entry.watcher = null; // 当前平台不支持递归监听时静默降级为手动刷新
      }
    }
    watchers.set(token, entry);
    return entry;
  }

  function setRoot(dirPath) {
    currentRoot = dirPath ? path.resolve(String(dirPath)) : '';
  }

  /** 每个项目根目录分配稳定短 token，避免跨项目切换预览时旧页面相对资源串到新项目 */
  function registerRoot(dirPath) {
    const abs = path.resolve(String(dirPath));
    const token = `w${crypto.createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 8)}`;
    roots.set(token, abs);
    return token;
  }

  async function ensureStarted() {
    if (server && listenPort > 0) return listenPort;
    server = http.createServer((req, res) => {
      // 兜底根目录仅用于未带 token 的旧式路径；带 token 的请求按各自项目根目录隔离解析
      let rootDir = currentRoot && fs.existsSync(currentRoot) ? currentRoot : '';
      let tokenPrefixed = false;

      let reqPath = '/';
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        reqPath = decodeURIComponent(u.pathname || '/');
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      const tokenMatch = reqPath.match(/^\/(w[0-9a-f]{8})(\/.*)?$/);
      if (tokenMatch && roots.has(tokenMatch[1])) {
        rootDir = roots.get(tokenMatch[1]);
        reqPath = tokenMatch[2] || '/';
        tokenPrefixed = true;
        activeToken = tokenMatch[1];
      }
      if (!rootDir || !fs.existsSync(rootDir)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(tokenPrefixed ? '预览根目录已失效' : '未绑定本地项目根目录');
        return;
      }
      const rel = reqPath.replace(/^\/+/, '');
      if (tokenPrefixed && rel === '__vibe/client.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(PREVIEW_CLIENT_JS);
        return;
      }
      if (tokenPrefixed && rel === '__vibe/events') {
        const entry = ensureWatcher(activeToken);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        });
        res.write('retry: 1500\n\n');
        entry.clients.add(res);
        req.on('close', () => entry.clients.delete(res));
        return;
      }
      const servedToken = tokenPrefixed ? activeToken : '';
      let target = rel ? path.resolve(rootDir, rel) : rootDir;
      if (target !== rootDir && !target.startsWith(`${rootDir}${path.sep}`)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const relFromRoot = path.relative(rootDir, target).replace(/\\/g, '/');
      if (relFromRoot && isSensitivePath(relFromRoot)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      try {
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
          const idxFile = path.join(target, 'index.html');
          if (fs.existsSync(idxFile) && fs.statSync(idxFile).isFile()) {
            target = idxFile;
          } else {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Directory listing disabled');
            return;
          }
        }
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(target).toLowerCase();
        if (servedToken && (ext === '.html' || ext === '.htm')) {
          let htmlText = fs.readFileSync(target, 'utf8');
          const tag = `<script src="/${servedToken}/__vibe/client.js"></script>`;
          htmlText = /<head[^>]*>/i.test(htmlText) ? htmlText.replace(/<head[^>]*>/i, (m) => `${m}${tag}`) : `${tag}${htmlText}`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(htmlText);
          return;
        }
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(target).pipe(res);
      } catch {
        res.writeHead(500);
        res.end('Internal Server Error');
      }
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        listenPort = server.address().port;
        resolve();
      });
    });
    return listenPort;
  }

  async function resolveLocalHtmlPreview({ workspaceAlias = '', relPath = '', workspacePaths = {}, primaryWorkspace = '' } = {}) {
    const resolved = resolveSafeWorkspaceFile(relPath, workspaceAlias, workspacePaths, primaryWorkspace);
    if (!resolved || resolved.blocked) {
      return { ok: false, error: 'HTML 文件路径无效或受保护' };
    }
    if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
      return { ok: false, error: '目标 HTML 文件不存在' };
    }
    const rootAbs = path.resolve(workspacePaths[resolved.alias]);
    setRoot(rootAbs);
    const token = registerRoot(rootAbs);
    const port = await ensureStarted();
    const relUrl = path.relative(rootAbs, resolved.absPath).replace(/\\/g, '/');
    const encodedPath = relUrl.split('/').map((seg) => encodeURIComponent(seg)).join('/');
    return {
      ok: true,
      port,
      url: `http://127.0.0.1:${port}/${token}/${encodedPath}`,
      relPath: relUrl,
    };
  }

  function close() {
    if (server) {
      try {
        server.close();
      } catch {
        // ignore
      }
      server = null;
      listenPort = 0;
    }
    for (const entry of watchers.values()) {
      try {
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.watcher) entry.watcher.close();
        for (const c of entry.clients) c.end();
      } catch {
        // ignore
      }
    }
    watchers.clear();
    roots.clear();
  }

  return {
    getPort: () => listenPort,
    setRoot,
    ensureStarted,
    resolveLocalHtmlPreview,
    close,
  };
}

/**
 * 外部开发服务器（Vite / Next / webpack-dev-server 等，仅限 localhost / 127.0.0.1 / ::1）的本地回环反向代理：
 * - 仅监听 127.0.0.1 的随机端口，每个目标 host:port 一个代理实例，页面仍处于代理根路径下（绝对路径资源可正常加载）；
 * - 对 text/html 响应注入 /__vibe/client.js（仅控制台回传），其余内容原样透传；
 * - 透传 WebSocket Upgrade，保证 HMR 热更新可用；改写 Host / Origin / Referer 以通过开发服务器的主机校验。
 */
function injectConsoleClientTag(buf) {
  const latin = buf.toString('latin1');
  const tag = '<script src="/__vibe/client.js"></script>';
  const m = /<head[^>]*>/i.exec(latin);
  const out = m ? latin.slice(0, m.index + m[0].length) + tag + latin.slice(m.index + m[0].length) : tag + latin;
  return Buffer.from(out, 'latin1');
}

function createDevPreviewProxyManager() {
  const proxies = new Map(); // `${host}:${port}` -> { server, port }
  const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

  function startProxy(targetHost, targetPort) {
    const hostForHeader = targetHost.includes(':') ? `[${targetHost}]` : targetHost;
    const hostHeader = `${hostForHeader}:${targetPort}`;
    const originHeader = `http://${hostHeader}`;
    const selfLocationRe = new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${targetPort}`, 'i');

    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const pathOnly = String(req.url || '/').split('?')[0];
        if (pathOnly === '/__vibe/client.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(PREVIEW_CLIENT_CONSOLE_JS);
          return;
        }
        const headers = { ...req.headers, host: hostHeader, 'accept-encoding': 'identity' };
        delete headers['if-none-match'];
        delete headers['if-modified-since'];
        if (headers.origin) headers.origin = originHeader;
        if (headers.referer) headers.referer = String(headers.referer).replace(/^https?:\/\/[^/]+/i, originHeader);

        const preq = http.request(
          { host: targetHost, port: targetPort, method: req.method, path: req.url, headers },
          (pres) => {
            const outHeaders = { ...pres.headers };
            if (outHeaders.location) outHeaders.location = String(outHeaders.location).replace(selfLocationRe, '');
            const ct = String(pres.headers['content-type'] || '');
            if (/text\/html/i.test(ct)) {
              const chunks = [];
              pres.on('data', (c) => chunks.push(c));
              pres.on('end', () => {
                const body = injectConsoleClientTag(Buffer.concat(chunks));
                delete outHeaders['transfer-encoding'];
                delete outHeaders['content-encoding'];
                outHeaders['content-length'] = String(body.length);
                res.writeHead(pres.statusCode || 200, outHeaders);
                res.end(body);
              });
            } else {
              res.writeHead(pres.statusCode || 200, outHeaders);
              pres.pipe(res);
            }
          }
        );
        preq.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('本地开发服务无响应，请确认服务已启动且端口正确');
        });
        res.on('close', () => preq.destroy());
        req.pipe(preq);
      });

      server.on('upgrade', (req, socket, head) => {
        const upstream = net.connect(targetPort, targetHost, () => {
          let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
          const rh = req.rawHeaders;
          for (let i = 0; i < rh.length; i += 2) {
            const k = rh[i];
            let v = rh[i + 1];
            const lk = k.toLowerCase();
            if (lk === 'host') v = hostHeader;
            else if (lk === 'origin') v = originHeader;
            raw += `${k}: ${v}\r\n`;
          }
          raw += '\r\n';
          upstream.write(raw);
          if (head && head.length) upstream.write(head);
          socket.pipe(upstream);
          upstream.pipe(socket);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
        socket.on('close', () => upstream.destroy());
      });

      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
  }

  /**
   * 返回应在 iframe 中加载的 URL：外部开发服务器 → 本地代理 URL；本工具自己的静态预览端口 / 非回环地址 → 原样不代理。
   */
  async function getProxiedUrl(rawUrl, { ownPorts = [] } = {}) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || ''));
    } catch {
      return { ok: false, error: 'URL 格式无效' };
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(host)) {
      return { ok: false, error: '仅支持 http 本地回环地址' };
    }
    const port = Number(parsed.port || 80);
    const own = new Set([...ownPorts.filter(Boolean).map(Number), ...Array.from(proxies.values()).map((p) => p.port)]);
    if (own.has(port)) return { ok: true, url: parsed.toString(), proxied: false };

    const key = `${host}:${port}`;
    let entry = proxies.get(key);
    if (!entry) {
      const server = await startProxy(host, port);
      entry = { server, port: server.address().port };
      proxies.set(key, entry);
    }
    return {
      ok: true,
      proxied: true,
      url: `http://127.0.0.1:${entry.port}${parsed.pathname}${parsed.search}${parsed.hash}`,
    };
  }

  function close() {
    for (const entry of proxies.values()) {
      try {
        entry.server.close();
        if (typeof entry.server.closeAllConnections === 'function') entry.server.closeAllConnections();
      } catch {
        // ignore
      }
    }
    proxies.clear();
  }

  return { getProxiedUrl, close };
}

module.exports = {
  createDevPreviewProxyManager,
  IGNORED_DIRS,
  listWorkspaceDir,
  readWorkspaceFilePreview,
  rollbackWorkspaceFile,
  validateLocalPreviewUrl,
  probeLocalDevPorts,
  createLocalPreviewServer,
};
