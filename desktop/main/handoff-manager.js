const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { buildCompactToolCatalogLines, sanitizeResultText } = require('../bridge/bridge-parser');

function getHandoffPaths(workspaceRoot) {
  const root = path.resolve(String(workspaceRoot || ''));
  const dir = path.join(root, '.agent-handoff');
  return {
    root,
    dir,
    handoffFile: path.join(dir, 'HANDOFF.md'),
    tasksFile: path.join(dir, 'TASKS.md'),
    memoryFile: path.join(dir, 'MEMORY.md'),
  };
}

function formatIsoLocal(dateObj) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
}

function sanitizeHandoffText(rawText) {
  if (!rawText) return '';
  return sanitizeResultText(String(rawText))
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[已脱敏:GoogleKey]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{20,}\b/g, '[已脱敏:GitHubToken]')
    .replace(/\bgithub_pat_[0-9A-Za-z_]{20,}\b/g, '[已脱敏:GitHubToken]')
    .replace(/\bsk-(?:proj-)?[0-9A-Za-z_-]{20,}\b/g, '[已脱敏:SecretKey]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, 'Bearer [已脱敏]')
    .replace(/(password|secret|token|cookie|sid|psid)\s*[:=]\s*["']?[^\s"'`]{8,}["']?/gi, '$1: [已脱敏]')
    .replace(/\r\n/g, '\n');
}

function ensureGitExcludeHandoff(workspaceRoot) {
  try {
    if (!workspaceRoot) return false;
    const gitDir = path.join(workspaceRoot, '.git');
    if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) return false;
    const infoDir = path.join(gitDir, 'info');
    const excludeFile = path.join(infoDir, 'exclude');
    fs.mkdirSync(infoDir, { recursive: true });
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
    if (!/^\s*\.agent-handoff\/?\s*$/m.test(existing)) {
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      fs.writeFileSync(excludeFile, `${existing}${prefix}.agent-handoff/\n`, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

function backupExistingHandoff(hp) {
  try {
    if (!hp || !hp.handoffFile || !fs.existsSync(hp.handoffFile)) return '';
    const raw = fs.readFileSync(hp.handoffFile, 'utf8').trim();
    if (!raw) return '';
    const d = new Date();
    const stamp =
      `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-` +
      `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
    const historyDir = path.join(hp.dir, 'history');
    fs.mkdirSync(historyDir, { recursive: true });
    let archivePath = path.join(historyDir, `HANDOFF-${stamp}.md`);
    let seq = 1;
    while (fs.existsSync(archivePath) && seq < 100) {
      archivePath = path.join(historyDir, `HANDOFF-${stamp}-${seq}.md`);
      seq += 1;
    }
    fs.copyFileSync(hp.handoffFile, archivePath);
    return archivePath;
  } catch {
    return '';
  }
}

function getWorkspaceGitBranch(workspaceRoot) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return '';
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: workspaceRoot,
      timeout: 2000,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function normalizeForCompare(targetPath) {
  const resolved = path.resolve(String(targetPath || ''));
  const normalized = resolved.replace(/[\\/]+$/, '') || resolved;
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function resolveWorkspaceFromFilePath(filePath, workspacePaths = {}) {
  if (!filePath || !workspacePaths || typeof workspacePaths !== 'object') {
    return { alias: '', workspaceRoot: '' };
  }
  const absFile = path.resolve(String(filePath));
  const normFile = normalizeForCompare(absFile);
  let best = { alias: '', workspaceRoot: '', len: -1 };

  for (const [alias, rawRoot] of Object.entries(workspacePaths)) {
    if (!rawRoot) continue;
    const absRoot = path.resolve(String(rawRoot));
    const normRoot = normalizeForCompare(absRoot);
    const sep = process.platform === 'win32' ? '\\' : path.sep;
    const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
    if (normFile === normRoot || normFile.startsWith(prefix)) {
      if (normRoot.length > best.len) {
        best = { alias, workspaceRoot: absRoot, len: normRoot.length };
      }
    }
  }
  return { alias: best.alias, workspaceRoot: best.workspaceRoot };
}

function hasConductorTracks(workspaceRoot) {
  try {
    if (!workspaceRoot) return false;
    const tracksFile = path.join(path.resolve(String(workspaceRoot)), 'conductor', 'tracks.md');
    return fs.existsSync(tracksFile) && fs.statSync(tracksFile).isFile();
  } catch {
    return false;
  }
}

function extractHandoffTitle(content) {
  const lines = String(content || '').split(/\r?\n/);
  for (const ln of lines) {
    const t = ln.trim();
    if (t.startsWith('#')) {
      return t.replace(/^#+\s*/, '').slice(0, 80);
    }
    if (t.length > 0) {
      return t.slice(0, 80);
    }
  }
  return '跨 Agent 任务交接单';
}

function inspectWorkspaceHandoff(workspaceRoot, alias = '') {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return {
      exists: false,
      alias: alias || '',
      filePath: '',
      updatedAt: '',
      sizeBytes: 0,
      title: '',
      preview: '',
      hasTasks: false,
      hasMemory: false,
      isConductorMode: false,
    };
  }

  const pathsObj = getHandoffPaths(workspaceRoot);
  const exists = fs.existsSync(pathsObj.handoffFile);
  const hasTasks = fs.existsSync(pathsObj.tasksFile);
  const hasMemory = fs.existsSync(pathsObj.memoryFile);
  const isConductorMode = hasConductorTracks(pathsObj.root);

  if (!exists) {
    return {
      exists: false,
      alias: alias || '',
      filePath: pathsObj.handoffFile,
      updatedAt: '',
      sizeBytes: 0,
      title: '',
      preview: '',
      hasTasks,
      hasMemory,
      isConductorMode,
    };
  }

  try {
    const stat = fs.statSync(pathsObj.handoffFile);
    const content = sanitizeHandoffText(fs.readFileSync(pathsObj.handoffFile, 'utf8'));
    return {
      exists: true,
      alias: alias || '',
      filePath: pathsObj.handoffFile,
      updatedAt: formatIsoLocal(stat.mtime),
      sizeBytes: stat.size,
      title: extractHandoffTitle(content),
      preview: content.slice(0, 600),
      hasTasks,
      hasMemory,
      isConductorMode,
    };
  } catch {
    return {
      exists: false,
      alias: alias || '',
      filePath: pathsObj.handoffFile,
      updatedAt: '',
      sizeBytes: 0,
      title: '',
      preview: '',
      hasTasks,
      hasMemory,
      isConductorMode,
    };
  }
}

function readWorkspaceHandoffContent(workspaceRoot, alias = '') {
  const status = inspectWorkspaceHandoff(workspaceRoot, alias);
  if (!status.exists) {
    return { ok: false, error: `工作区 @${alias || '当前'} 尚未找到 .agent-handoff/HANDOFF.md`, status };
  }
  try {
    const content = sanitizeHandoffText(fs.readFileSync(status.filePath, 'utf8'));
    return { ok: true, content, status };
  } catch (err) {
    return { ok: false, error: err.message || '读取交接单失败', status };
  }
}

/**
 * 构建自包含单步交接开场白（自带研发任务调度器协议、动作清单与交接单正文）
 */
function buildImportHandoffPrompt(workspaceRoot, alias = '', options = {}) {
  const res = readWorkspaceHandoffContent(workspaceRoot, alias);
  if (!res.ok) {
    return { ok: false, error: res.error };
  }

  let body = res.content;
  let truncated = false;
  if (body.length > 12500) {
    truncated = true;
    const head = body.slice(0, 9000);
    const tail = body.slice(-3000);
    body = `${head}\n\n... [中间部分内容过长已智能折叠 ${body.length - 12000} 字符，完整版请读取 .agent-handoff/HANDOFF.md] ...\n\n${tail}`;
  }

  const wsTag = alias ? `@${alias}` : '当前主工作区';
  const mountedList =
    Array.isArray(options.mountedWorkspaces) && options.mountedWorkspaces.length
      ? options.mountedWorkspaces.join(', ')
      : alias || '未指定';
  const tools = Array.isArray(options.tools) ? options.tools : [];
  const catalogLines = tools.length
    ? buildCompactToolCatalogLines(tools)
    : ['- core-coder.*: get_project_context(tree_depth), read_files(paths), edit_file(path), grep_search(pattern)', '- core-exec.*: run_command(command), inspect_ports(ports)'];

  const prompt = [
    `请扮演一个研发任务调度器，配合我继续推进项目工作区（主工作区：\`${wsTag}\`，已挂载：\`${mountedList}\`）。全程用简体中文回复，标识符、路径与命令保持原文。`,
    '',
    '当需要查文件、核查服务或执行操作时，请在回复末尾输出如下 `vibe_action` JSON 对象（`vibe_action` 写 `<分组>.<动作名>`；仅做确认或无需动作时直接文字回答）：',
    '```json',
    '{"vibe_action": "core-coder.read_files", "params": {"paths": [".agent-handoff/TASKS.md"]}}',
    '```',
    '',
    '### 可用动作清单',
    catalogLines.join('\n'),
    '',
    `### 项目交接笔记（\`.agent-handoff/HANDOFF.md\`）`,
    '```markdown',
    body,
    '```',
    '',
    '请先阅读上面这份交接笔记，用简体中文简要确认当前进度、关键约束和下一步待办后等待我指令（如需同步读取 `.agent-handoff/TASKS.md` 或检查服务状态，可在回复末尾直接输出对应的 `vibe_action` JSON 代码块）。',
  ].join('\n');

  return {
    ok: true,
    prompt,
    truncated,
    charCount: prompt.length,
    status: res.status,
  };
}

/**
 * 构建让 Gemini 导出最新交接单的标准指令
 */
function buildExportHandoffPrompt(alias = '') {
  const wsHint = alias ? `针对主工作区 @${alias} ` : '';
  return `请立即调用 \`core-coder.memory_and_skills(action='handoff_export')\` ${wsHint}自动识别工作流模式（普通项目写清允许修改的文件白名单、红线约束、剩余步骤与单条验证命令；若存在 \`conductor/tracks.md\` 则输出 10~15 行 Conductor 极简热切换指针），更新生成标准的 \`.agent-handoff/HANDOFF.md\` 交接单，以便使用「读 AGENTS.md 和交接单，先汇报等我指令」无缝切换至 Antigravity / WorkBuddy / CodeBuddy。`;
}

/**
 * 不经过模型直接把桌面端当前实时状态写入 .agent-handoff/HANDOFF.md
 */
function writeQuickHandoffSnapshot({
  workspaceRoot,
  alias = '',
  gitBranch = '',
  policyMode = 'safe',
  executionHistory = [],
} = {}) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return { ok: false, error: '当前主工作区目录不存在，无法写入交接单' };
  }

  const pathsObj = getHandoffPaths(workspaceRoot);
  fs.mkdirSync(pathsObj.dir, { recursive: true });
  ensureGitExcludeHandoff(pathsObj.root);
  const archivedPath = backupExistingHandoff(pathsObj);
  const resolvedBranch = String(gitBranch || '').trim() || getWorkspaceGitBranch(pathsObj.root);
  const isConductor = hasConductorTracks(pathsObj.root);

  const now = formatIsoLocal(new Date());
  const recentRows = (Array.isArray(executionHistory) ? executionHistory : []).slice(0, 10);
  const callsLines = recentRows.length
    ? recentRows
        .map((c) => {
          const tool = c.toolName || 'unknown';
          const st = c.status || 'unknown';
          const ts = c.timestamp || '';
          return `- \`${tool}\` · 状态：${st}${ts ? ` (${ts})` : ''}`;
        })
        .join('\n')
    : '- 暂无最近工具执行记录';

  const guidanceLines = isConductor
    ? [
        '- **推荐极简接棒口令**：新开干净会话直接发送 **`读 AGENTS.md 和交接单，先汇报等我指令`**。',
        '- 本项目存在 `conductor/tracks.md`，规范与任务总清单以 `conductor/` 为唯一真源；请先只读根目录 `AGENTS.md` 与对应 Track 的 `spec.md` / `plan.md`，简明汇报现状与待办并等待用户指令后再改码，验绿后直接勾选 `plan.md` 复选框。',
        '- 严禁记录或导出任何数据库明文口令、API Key、Token 与 Cookie 会话信息。',
      ]
    : [
        '- **推荐极简接棒口令**：新开干净会话直接发送 **`读 AGENTS.md 和交接单，先汇报等我指令`**（完成后发 **`按交接单和 git diff 做验收`** 复核）。',
        '- 请先只读根目录 `AGENTS.md`、本交接单与 `.agent-handoff/TASKS.md`（若存在）及最新 `git status`，简明汇报现状、白名单与验证命令后等待用户指令再施工。',
        '- 严禁记录或导出任何数据库明文口令、API Key、Token 与 Cookie 会话信息。',
      ];

  const content = [
    isConductor
      ? `# Gemini-VibeStudio 3.0 Conductor 热切换指针卡`
      : `# Gemini-VibeStudio 3.0 跨 Agent 任务交接单`,
    '',
    `- **生成时间**：${now}`,
    `- **来源客户端**：Gemini-VibeStudio 3.0 桌面端`,
    `- **协同模式**：${isConductor ? 'Conductor 极简指针模式（真源在 conductor/）' : '标准手术单白名单模式'}`,
    `- **主工作区**：${alias ? `@${alias}` : path.basename(pathsObj.root)}（\`${pathsObj.root}\`）`,
    `- **Git 分支**：${resolvedBranch || '非 Git 仓库或未知'}`,
    `- **执行安全策略**：${policyMode === 'turbo' ? 'Turbo 自动模式' : 'Safe Diff 审批模式'}`,
    '',
    '## 最近工具调用流水（已脱敏）',
    callsLines,
    '',
    '## 下一步交接指引',
    ...guidanceLines,
    '',
  ].join('\n');

  fs.writeFileSync(pathsObj.handoffFile, content, 'utf8');
  return {
    ok: true,
    filePath: pathsObj.handoffFile,
    archivedPath,
    status: inspectWorkspaceHandoff(workspaceRoot, alias),
  };
}

function scanAllWorkspacesHandoffs(workspacePaths = {}, primaryAlias = '') {
  const seenFiles = new Set();
  const list = [];
  if (!workspacePaths || typeof workspacePaths !== 'object') return list;

  for (const [alias, rawRoot] of Object.entries(workspacePaths)) {
    if (!rawRoot || !fs.existsSync(rawRoot)) continue;
    const hp = getHandoffPaths(rawRoot);
    const resolved = path.resolve(hp.handoffFile);
    if (seenFiles.has(resolved)) continue;
    seenFiles.add(resolved);
    if (!fs.existsSync(resolved)) continue;
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isFile() || stat.size === 0) continue;
      const content = sanitizeHandoffText(fs.readFileSync(resolved, 'utf8'));
      list.push({
        alias: alias || path.basename(hp.root),
        workspaceRoot: hp.root,
        filePath: resolved,
        mtimeMs: stat.mtimeMs,
        updatedAt: formatIsoLocal(stat.mtime),
        sizeBytes: stat.size,
        title: extractHandoffTitle(content),
        isPrimary: alias === primaryAlias,
      });
    } catch {
      // ignore unreadable file
    }
  }

  list.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  return list;
}

function copyFileToWindowsClipboard(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  if (!resolved || !fs.existsSync(resolved)) {
    return Promise.resolve({ ok: false, error: '交接单文件不存在或已被移除' });
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: '当前系统不支持文件剪贴板，请使用「改复制全文」' });
  }
  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$col = New-Object System.Collections.Specialized.StringCollection',
    '[void]$col.Add($env:VIBE_CLIP_FILE)',
    '[System.Windows.Forms.Clipboard]::SetFileDropList($col)',
  ].join('; ');
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      {
        env: { ...process.env, VIBE_CLIP_FILE: resolved },
        windowsHide: true,
        timeout: 8000,
      },
      (err, _stdout, stderr) => {
        if (err) {
          const msg = String(stderr || err.message || '').trim() || '写入系统文件剪贴板失败，请改用「改复制全文」';
          resolve({ ok: false, error: msg });
          return;
        }
        resolve({ ok: true, filePath: resolved, fileName: path.basename(resolved) });
      }
    );
  });
}

function buildWebHandoffCopyText(filePath, alias = '') {
  const resolved = path.resolve(String(filePath || ''));
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: false, error: '交接单文件不存在' };
  }
  try {
    const raw = sanitizeHandoffText(fs.readFileSync(resolved, 'utf8'));
    const body = raw.length > 14000 ? `${raw.slice(0, 10000)}\n\n... [中间过长内容已折叠 ${raw.length - 13000} 字] ...\n\n${raw.slice(-3000)}` : raw;
    const tag = alias ? `项目「${alias}」` : '当前项目';
    const text = [
      `以下是${tag}的跨端交接单（.agent-handoff/HANDOFF.md），请结合项目根目录 AGENTS.md，完整阅读并核对目标、允许修改的文件白名单与红线约束（或 conductor/ 真源）及剩余步骤后，先用简体中文简明汇报当前进度、关键约束与下一步待办，等待我的指令后再执行：`,
      '',
      body,
    ].join('\n');
    return { ok: true, text, fileName: path.basename(resolved), charCount: text.length };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '读取交接单失败' };
  }
}

module.exports = {
  getHandoffPaths,
  hasConductorTracks,
  sanitizeHandoffText,
  ensureGitExcludeHandoff,
  backupExistingHandoff,
  getWorkspaceGitBranch,
  resolveWorkspaceFromFilePath,
  inspectWorkspaceHandoff,
  readWorkspaceHandoffContent,
  scanAllWorkspacesHandoffs,
  copyFileToWindowsClipboard,
  buildWebHandoffCopyText,
  buildImportHandoffPrompt,
  buildExportHandoffPrompt,
  writeQuickHandoffSnapshot,
};
