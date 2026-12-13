const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { CONFIG_DIR, PROJECT_ROOT, STATE_DIR } = require('./paths');

const AUDIT_SECRET_RE = /(password|passwd|pwd|token|secret|api[_-]?key)\s*[=:]\s*\S+/gi;

/** 与 mcp/common/audit.py 同格式写入 state/logs/audit.log（失败静默） */
function writeAudit(tool, detail, auditPath = path.join(STATE_DIR, 'logs', 'audit.log')) {
  try {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const clean = String(detail || '').replace(/[\r\n]+/g, ' ').replace(AUDIT_SECRET_RE, '$1=***').slice(0, 500);
    fs.mkdirSync(path.dirname(auditPath), { recursive: true });
    fs.appendFileSync(auditPath, `[${ts}] ${tool} | ${clean}\n`, 'utf8');
  } catch {
    // ignore audit failure
  }
}

/** 去掉引号内内容（保留引号本身），用于只检查引号外的管道/重定向/链式符号 */
function stripQuotedSegments(cmd) {
  return String(cmd || '').replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (m) => m[0] + m[m.length - 1]);
}

function isInsideRoot(rootAbs, target) {
  const a = process.platform === 'win32' ? rootAbs.toLowerCase() : rootAbs;
  const b = process.platform === 'win32' ? target.toLowerCase() : target;
  return b === a || b.startsWith(`${a}${path.sep}`);
}

const RTK_SAFE_BUILTIN = new Set([
  'ls',
  'tree',
  'read',
  'smart',
  'json',
  'deps',
  'find',
  'diff',
  'log',
  'grep',
  'wc',
  'gain',
  'pipeline',
  'methods',
  'tasks',
  'recall',
]);
const RTK_WRAP_EXEC = new Set(['err', 'test', 'summary', 'run', 'bypass']);

function loadPolicyConfig(policyPath = path.join(CONFIG_DIR, 'policy.json')) {
  try {
    if (fs.existsSync(policyPath)) {
      const parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore broken policy
  }
  return {
    allow_commands: ['rtk', 'git', 'npm', 'npx', 'pnpm', 'node', 'python', 'pip', 'pytest', 'mvn', 'java', 'javac', 'rg'],
    forbidden_shell_tokens: ['&', '|', ';', '>', '<', '`', '$(', '\n', '\r'],
    git_policy: { read_only_subcommands: [], local_write_subcommands: [], blocked_patterns: [], allow_push: false },
    shell_policy: { enabled: true, blocked_patterns: [] },
    head_chars: 4000,
    tail_chars: 11500,
  };
}

function compilePolicyRegex(rawPat) {
  let pat = String(rawPat || '');
  let flags = '';
  if (pat.startsWith('(?i)')) {
    pat = pat.slice(4);
    flags = 'i';
  }
  try {
    return new RegExp(pat, flags);
  } catch {
    return null;
  }
}

function smartTruncate(text, headChars = 4000, tailChars = 11500) {
  const s = String(text || '');
  if (s.length <= headChars + tailChars + 80) return s;
  const omitted = s.length - headChars - tailChars;
  return `${s.slice(0, headChars)}\n...（已省略中间 ${omitted} 字）...\n${s.slice(-tailChars)}`;
}

function tokenizePosixFalse(cmd) {
  const tokens = [];
  const s = String(cmd || '').trim();
  let cur = '';
  let inToken = false;
  let quote = '';

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
      } else {
        cur += ch;
      }
      inToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = '';
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (quote) {
    return { ok: false, error: '命令语法错误: 引号未闭合' };
  }
  if (inToken) {
    tokens.push(cur);
  }
  return { ok: true, tokens };
}

function commandHead(tok) {
  let base = path.basename(String(tok || '')).toLowerCase();
  for (const ext of ['.exe', '.cmd', '.bat']) {
    if (base.endsWith(ext)) {
      base = base.slice(0, -ext.length);
      break;
    }
  }
  return base;
}

function validateGitSubcommand(args, policy) {
  const gp = (policy && policy.git_policy) || {};
  const joined = args.join(' ');
  for (const pat of Array.isArray(gp.blocked_patterns) ? gp.blocked_patterns : []) {
    const re = compilePolicyRegex(pat);
    if (re && re.test(joined)) {
      return `已拒绝：高危 Git 操作被策略拦截 (${pat})`;
    }
  }
  const sub = args.find((a) => a && !a.startsWith('-')) || '';
  if (sub === 'push' && !gp.allow_push) {
    return '已拒绝：策略默认禁止 git push（可在 config/policy.json 将 git_policy.allow_push 设为 true）';
  }
  const ro = new Set(Array.isArray(gp.read_only_subcommands) ? gp.read_only_subcommands : []);
  const lw = new Set(Array.isArray(gp.local_write_subcommands) ? gp.local_write_subcommands : []);
  if (!sub || ro.has(sub) || lw.has(sub) || sub === 'push') {
    return null;
  }
  return `已拒绝：未登记的 Git 子命令 '${sub}'`;
}

function validateTokenList(tokens, policy, allowSet) {
  if (!Array.isArray(tokens) || tokens.length === 0) return '空命令';
  const head = commandHead(tokens[0]);
  if (!allowSet.has(head)) {
    return `已拒绝。允许的命令: ${Array.from(allowSet).sort().join(', ')}`;
  }
  if (head === 'rtk') {
    const args = tokens.slice(1);
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      if (args[i] === '--version' || args[i] === '-V' || args[i] === '--help' || args[i] === '-h') {
        return null;
      }
      i += 1;
    }
    if (i >= args.length) return null;
    const sub = commandHead(args[i]);
    const rest = args.slice(i + 1);
    if (RTK_SAFE_BUILTIN.has(sub)) return null;
    if (RTK_WRAP_EXEC.has(sub)) {
      const inner = [...rest];
      while (inner.length > 0 && inner[0].startsWith('-')) inner.shift();
      if (inner.length === 0) return null;
      return validateTokenList(inner, policy, allowSet);
    }
    if (allowSet.has(sub) && sub !== 'rtk') {
      return validateTokenList([args[i], ...rest], policy, allowSet);
    }
    return `已拒绝：rtk 子命令 '${sub}' 不在允许范围内`;
  }
  if (head === 'git') {
    return validateGitSubcommand(tokens.slice(1), policy);
  }
  return null;
}

function parseAndValidateCommand(command, policy = loadPolicyConfig()) {
  const cmd = String(command || '').trim();
  if (!cmd) return { ok: false, error: '空命令' };

  const forbidden = Array.isArray(policy.forbidden_shell_tokens) ? policy.forbidden_shell_tokens : [];
  const cmdOutsideQuotes = stripQuotedSegments(cmd);
  for (const tok of forbidden) {
    if (tok && cmdOutsideQuotes.includes(tok)) {
      return {
        ok: false,
        error: '已拒绝：run_command 不允许管道/重定向/链式符号，请改用 run_shell（需策略放行）',
      };
    }
  }

  const parsed = tokenizePosixFalse(cmd);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (!parsed.tokens.length) return { ok: false, error: '空命令' };

  const allowSet = new Set(Array.isArray(policy.allow_commands) ? policy.allow_commands.map((x) => String(x).toLowerCase()) : []);
  const err = validateTokenList(parsed.tokens, policy, allowSet);
  if (err) return { ok: false, error: err };

  return { ok: true, tokens: parsed.tokens };
}

function validateShellScript(script, allowedRoots = [], policy = loadPolicyConfig()) {
  const s = String(script || '');
  const sp = (policy && policy.shell_policy) || {};
  if (sp.enabled === false) {
    return 'run_shell 已被策略禁用';
  }
  for (const pat of Array.isArray(sp.blocked_patterns) ? sp.blocked_patterns : []) {
    const re = compilePolicyRegex(pat);
    if (re && re.test(s)) {
      return `已拒绝：命中高危模式 (${pat})`;
    }
  }

  const normRoots = (Array.isArray(allowedRoots) ? allowedRoots : [])
    .filter(Boolean)
    .map((r) => path.resolve(String(r)).replace(/\//g, '\\').toLowerCase());

  const delCmdRe = /\b(remove-item|ri|del|erase|rd|rmdir|rm)\b([^\n|;]*)/gi;
  let m = null;
  while ((m = delCmdRe.exec(s)) !== null) {
    const tail = m[2] || '';
    if (/(^|[\s"'\\/])\.\.([\\/]|\s|"|'|$)|\$env:|\$\{?env:|%[A-Za-z_]+%|(^|\s)~[\\/]?/i.test(tail)) {
      return '已拒绝：删除操作不允许使用上级目录(..)、环境变量或 ~ 路径，请使用工作区内的明确相对或绝对路径';
    }
    const absMatches = tail.match(/[A-Za-z]:[\\/][^\s"']*|"[^"]*[A-Za-z]:[\\/][^"]*"|'[^']*[A-Za-z]:[\\/][^']*'/g) || [];
    for (const rawAbs of absMatches) {
      const cleaned = rawAbs.replace(/^["']|["']$/g, '');
      const absMatch = cleaned.match(/[A-Za-z]:[\\/].*/);
      if (!absMatch) continue;
      const resolvedLower = path.resolve(absMatch[0]).replace(/\//g, '\\').toLowerCase();
      const inside = normRoots.some((root) => resolvedLower === root || resolvedLower.startsWith(`${root}\\`));
      if (!inside) {
        return `已拒绝：删除操作的目标超出已挂载工作区: ${resolvedLower}`;
      }
    }
  }
  return null;
}

function resolveSafeCwd({ cwd = '.', workspace = '', workspacePaths = {}, primaryWorkspace = '' } = {}) {
  let targetAlias = String(workspace || '').trim();
  let rel = String(cwd || '.').trim() || '.';

  const atMatch = rel.match(/^@([\w\-.\u4e00-\u9fff]+)(?:[\\/](.*))?$/);
  if (atMatch) {
    targetAlias = atMatch[1];
    rel = atMatch[2] || '.';
  }

  if (!targetAlias) {
    targetAlias = String(primaryWorkspace || '').trim();
  }
  if (!targetAlias) {
    const keys = Object.keys(workspacePaths || {});
    if (keys.length === 1) targetAlias = keys[0];
  }

  const rootStr = targetAlias && workspacePaths ? workspacePaths[targetAlias] : '';
  if (!rootStr) {
    return { ok: false, error: '未绑定有效项目工作区或工作区不存在' };
  }

  const rootAbs = path.resolve(rootStr);
  const resolved = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(rootAbs, rel);
  if (!isInsideRoot(rootAbs, resolved)) {
    return { ok: false, error: `工作目录越出已挂载工作区: ${resolved}` };
  }
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return { ok: false, error: `不是目录: ${resolved}` };
    }
  } catch (err) {
    return { ok: false, error: `目录不可访问: ${err.message}` };
  }

  return { ok: true, cwd: resolved, alias: targetAlias, root: rootAbs };
}

function buildExecEnv(workspaceRoot = '', projectRoot = PROJECT_ROOT) {
  const env = { ...process.env };
  const prepend = [];
  const runtimeDir = path.join(projectRoot, 'runtime');
  if (fs.existsSync(runtimeDir)) prepend.push(runtimeDir);
  // Python 路由与 mcp/common/python_env.py 一致：<ws>/.venv -> <ws>/venv -> 系统 Python，绝不注入 VibeStudio 自身 .venv
  if (workspaceRoot) {
    for (const d of ['.venv', 'venv']) {
      const wsVenv = path.join(workspaceRoot, d, 'Scripts');
      if (fs.existsSync(wsVenv)) {
        prepend.push(wsVenv);
        break;
      }
    }
  }
  delete env.VIRTUAL_ENV;
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  const selfVenv = path.join(projectRoot, '.venv', 'Scripts').toLowerCase();
  const sanitize = (p) =>
    String(p || '')
      .split(path.delimiter)
      .filter((seg) => seg && seg.toLowerCase().replace(/[\\/]+$/, '') !== selfVenv)
      .join(path.delimiter);
  env.PATH = sanitize(env.PATH || env.Path || '');
  env.Path = env.PATH;

  const curPath = env.PATH || env.Path || '';
  const mergedPath = [...prepend, curPath].filter(Boolean).join(path.delimiter);
  env.PATH = mergedPath;
  env.Path = mergedPath;
  env.PYTHONIOENCODING = 'utf-8';
  return env;
}

function resolveExecutable(cmdToken, pathValue = '') {
  const raw = String(cmdToken || '').trim();
  if (!raw) return '';
  if (path.isAbsolute(raw) || raw.includes('\\') || raw.includes('/')) {
    return fs.existsSync(raw) ? raw : '';
  }

  const exts = path.extname(raw) ? [''] : ['.exe', '.cmd', '.bat', ''];
  const dirs = String(pathValue || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${raw}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore
      }
    }
  }
  return '';
}

function killProcessTree(pid) {
  return new Promise((resolve) => {
    if (!pid) {
      resolve();
      return;
    }
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

function createStreamCommandRunner({ policyPath = path.join(CONFIG_DIR, 'policy.json'), projectRoot = PROJECT_ROOT } = {}) {
  function execute({
    toolName = 'run_command',
    args = {},
    workspacePaths = {},
    primaryWorkspace = '',
    signal = null,
    detachSignal = null,
    exitGraceMs = 450,
    onChunk = () => {},
  } = {}) {
    const shortName = String(toolName || '').split('.').pop();
    const policy = loadPolicyConfig(policyPath);
    const headChars = Number(policy.head_chars) || 4000;
    const tailChars = Number(policy.tail_chars) || 11500;
    const rawTimeout = Number(args && args.timeout);
    const timeoutSec = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.max(5, Math.min(900, rawTimeout)) : 180;
    const rawGrace = Number(exitGraceMs);
    const safeExitGraceMs = Number.isFinite(rawGrace) && rawGrace > 0 ? Math.max(80, Math.min(3000, rawGrace)) : 450;

    const cwdRes = resolveSafeCwd({
      cwd: (args && args.cwd) || '.',
      workspace: (args && args.workspace) || '',
      workspacePaths,
      primaryWorkspace,
    });
    if (!cwdRes.ok) {
      writeAudit(`${shortName}_BLOCKED`, cwdRes.error);
      return Promise.resolve({ ok: false, exitCode: -1, aborted: false, timedOut: false, text: `错误: ${cwdRes.error}` });
    }

    const env = buildExecEnv(cwdRes.root, projectRoot);
    let spawnBin = '';
    let spawnArgs = [];

    if (shortName === 'run_shell') {
      const script = String((args && args.script) || '');
      const allowedRoots = Object.values(workspacePaths || {}).filter(Boolean);
      const err = validateShellScript(script, allowedRoots, policy);
      if (err) {
        writeAudit('run_shell_BLOCKED', script.slice(0, 200));
        return Promise.resolve({ ok: false, exitCode: -1, aborted: false, timedOut: false, text: err });
      }
      writeAudit('run_shell', `@${cwdRes.alias} cwd=${cwdRes.cwd} script=${script.slice(0, 300)}`);
      const pre =
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';";
      spawnBin = 'powershell.exe';
      spawnArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${pre}${script}`];
    } else {
      const command = String((args && args.command) || '');
      const checked = parseAndValidateCommand(command, policy);
      if (!checked.ok) {
        writeAudit('run_command_BLOCKED', command.slice(0, 200));
        return Promise.resolve({ ok: false, exitCode: -1, aborted: false, timedOut: false, text: checked.error });
      }
      writeAudit('run_command', `@${cwdRes.alias} cwd=${cwdRes.cwd} cmd=${command}`);
      const exe = resolveExecutable(checked.tokens[0], env.PATH);
      if (!exe) {
        return Promise.resolve({
          ok: false,
          exitCode: -1,
          aborted: false,
          timedOut: false,
          text: `未在 PATH 中找到命令: ${checked.tokens[0]}`,
        });
      }
      const lowerExe = exe.toLowerCase();
      if (process.platform === 'win32' && (lowerExe.endsWith('.cmd') || lowerExe.endsWith('.bat'))) {
        spawnBin = process.env.ComSpec || 'cmd.exe';
        spawnArgs = ['/d', '/c', exe, ...checked.tokens.slice(1)];
      } else {
        spawnBin = exe;
        spawnArgs = checked.tokens.slice(1);
      }
    }

    return new Promise((resolve) => {
      if (signal && signal.aborted) {
        resolve({
          ok: false,
          exitCode: -1,
          aborted: true,
          timedOut: false,
          detached: false,
          pipeInherited: false,
          text: '已中止命令执行',
        });
        return;
      }

      let settled = false;
      let aborted = false;
      let timedOut = false;
      let detached = false;
      let exited = false;
      let exitedCode = 0;
      let output = '';
      let exitGraceTimer = null;
      let timer = null;
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');

      let child = null;
      try {
        child = spawn(spawnBin, spawnArgs, {
          cwd: cwdRes.cwd,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        resolve({
          ok: false,
          exitCode: -1,
          aborted: false,
          timedOut: false,
          detached: false,
          pipeInherited: false,
          text: `错误: ${err.message}`,
        });
        return;
      }

      const appendPiece = (piece) => {
        if (!piece) return;
        output += piece;
        if (output.length > 200000) {
          output = output.slice(-160000);
        }
        try {
          onChunk(piece);
        } catch {
          // ignore observer error
        }
      };

      const releasePipesAndUnref = () => {
        try {
          if (child.stdout) {
            child.stdout.removeAllListeners('data');
            child.stdout.destroy();
          }
        } catch {
          // ignore
        }
        try {
          if (child.stderr) {
            child.stderr.removeAllListeners('data');
            child.stderr.destroy();
          }
        } catch {
          // ignore
        }
        try {
          if (typeof child.unref === 'function') child.unref();
        } catch {
          // ignore
        }
      };

      const onAbort = () => {
        if (settled || aborted || detached) return;
        aborted = true;
        if (exitGraceTimer) {
          clearTimeout(exitGraceTimer);
          exitGraceTimer = null;
        }
        killProcessTree(child.pid).catch(() => {});
      };

      const onDetach = () => {
        if (settled || detached || aborted || timedOut) return;
        detached = true;
        finish(0, { detached: true });
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (detachSignal) {
        if (detachSignal.aborted) {
          setImmediate(onDetach);
        } else {
          detachSignal.addEventListener('abort', onDetach, { once: true });
        }
      }

      timer = setTimeout(() => {
        if (settled || detached) return;
        timedOut = true;
        if (exitGraceTimer) {
          clearTimeout(exitGraceTimer);
          exitGraceTimer = null;
        }
        killProcessTree(child.pid).catch(() => {});
      }, timeoutSec * 1000);

      if (child.stdout) {
        child.stdout.on('error', () => {});
        child.stdout.on('data', (buf) => appendPiece(outDecoder.write(buf)));
      }
      if (child.stderr) {
        child.stderr.on('error', () => {});
        child.stderr.on('data', (buf) => appendPiece(errDecoder.write(buf)));
      }

      const finish = (code, extra = {}) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (exitGraceTimer) {
          clearTimeout(exitGraceTimer);
          exitGraceTimer = null;
        }
        if (signal) signal.removeEventListener('abort', onAbort);
        if (detachSignal) detachSignal.removeEventListener('abort', onDetach);

        const isDetached = Boolean(detached || extra.detached);
        const isPipeInherited = Boolean(extra.pipeInherited);

        if (child.stdout) child.stdout.removeAllListeners('data');
        if (child.stderr) child.stderr.removeAllListeners('data');
        appendPiece(outDecoder.end());
        appendPiece(errDecoder.end());

        if (isDetached || isPipeInherited) {
          releasePipesAndUnref();
        }

        const cleanOut = output.trim();
        const pidVal = child && child.pid ? child.pid : 0;

        if (isDetached) {
          const msg = cleanOut
            ? `命令已由用户转入后台继续运行（PID=${pidVal}，未终止进程）。转后台前已捕获输出：\n${cleanOut}`
            : `命令已由用户转入后台继续运行（PID=${pidVal}，未终止进程）。`;
          writeAudit(`${shortName}_detached`, `@${cwdRes.alias} pid=${pidVal}`);
          resolve({
            ok: true,
            exitCode: 0,
            aborted: false,
            timedOut: false,
            detached: true,
            pipeInherited: false,
            pid: pidVal,
            text: smartTruncate(msg, headChars, tailChars),
          });
          return;
        }
        if (aborted) {
          const msg = cleanOut ? `已中止命令执行\n${cleanOut}` : '已中止命令执行';
          resolve({
            ok: false,
            exitCode: -1,
            aborted: true,
            timedOut: false,
            detached: false,
            pipeInherited: false,
            text: smartTruncate(msg, headChars, tailChars),
          });
          return;
        }
        if (timedOut) {
          const msg = `超时 (${timeoutSec}s)，已终止进程树\n${cleanOut}`;
          resolve({
            ok: false,
            exitCode: -1,
            aborted: false,
            timedOut: true,
            detached: false,
            pipeInherited: false,
            text: smartTruncate(msg, headChars, tailChars),
          });
          return;
        }
        const exitCode = typeof code === 'number' ? code : 0;
        const baseFormatted = cleanOut ? `exit_code=${exitCode}\n${cleanOut}` : `exit_code=${exitCode}, 无输出`;
        if (isPipeInherited) {
          const msg = `${baseFormatted}\n（主命令已退出，部分后台子进程仍在运行，已自动释放输出管道）`;
          writeAudit(`${shortName}_exit_pipe_released`, `@${cwdRes.alias} exit_code=${exitCode}`);
          resolve({
            ok: exitCode === 0,
            exitCode,
            aborted: false,
            timedOut: false,
            detached: false,
            pipeInherited: true,
            pid: pidVal,
            text: smartTruncate(msg, headChars, tailChars),
          });
          return;
        }
        writeAudit(`${shortName}_exit`, `@${cwdRes.alias} exit_code=${exitCode}`);
        resolve({
          ok: exitCode === 0,
          exitCode,
          aborted: false,
          timedOut: false,
          detached: false,
          pipeInherited: false,
          text: smartTruncate(baseFormatted, headChars, tailChars),
        });
      };

      child.on('error', (err) => {
        appendPiece(`\n进程启动失败: ${err.message}`);
        finish(-1);
      });
      child.on('exit', (code, sig) => {
        if (settled || detached || aborted || timedOut) return;
        exited = true;
        exitedCode = typeof code === 'number' ? code : (sig ? -1 : 0);
        if (exitGraceTimer) clearTimeout(exitGraceTimer);
        exitGraceTimer = setTimeout(() => {
          if (!settled && !detached && !aborted && !timedOut) {
            finish(exitedCode, { pipeInherited: true });
          }
        }, safeExitGraceMs);
      });
      child.on('close', (code) => {
        if (settled || detached) return;
        if (exitGraceTimer) {
          clearTimeout(exitGraceTimer);
          exitGraceTimer = null;
        }
        finish(typeof code === 'number' ? code : (exited ? exitedCode : 0));
      });
    });
  }

  return {
    execute,
  };
}

module.exports = {
  loadPolicyConfig,
  parseAndValidateCommand,
  validateShellScript,
  resolveSafeCwd,
  smartTruncate,
  createStreamCommandRunner,
};
