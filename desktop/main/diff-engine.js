const fs = require('fs');
const path = require('path');

// 严禁在 Diff 审阅预览中读取任何敏感凭证文件
const BLOCKED_PATH_PATTERNS = [
  /(^|[\\/])\.env(\.|$)/i,
  /databases\.local\.json$/i,
  /(^|[\\/])\.git([\\/]|$)/i,
  /id_rsa|id_ed25519|\.pem$|\.key$/i,
];

function isSensitivePath(relOrAbsPath) {
  const s = String(relOrAbsPath || '');
  return BLOCKED_PATH_PATTERNS.some((re) => re.test(s));
}

function splitLines(text) {
  return String(text || '').replace(/\r\n/g, '\n').split('\n');
}

/**
 * 基于行级 LCS 动态规划计算紧凑上下文 Hunk Diff；超长文本自动降级窗口对比防止卡顿
 */
function computeLineDiff(oldText, newText, { contextLines = 3, maxLines = 180 } = {}) {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const ops = [];
  if (aMid.length === 0 && bMid.length === 0) {
    return { added: 0, removed: 0, truncated: false, hunks: [] };
  }

  // 若差异块乘积过大，降级为块级删除+新增预览以保证毫秒级响应
  if (aMid.length * bMid.length > 160000 || aMid.length > 600 || bMid.length > 600) {
    for (let i = Math.max(0, prefix - contextLines); i < prefix; i += 1) {
      ops.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: a[i] });
    }
    for (let i = 0; i < aMid.length; i += 1) {
      ops.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
    }
    for (let j = 0; j < bMid.length; j += 1) {
      ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
    }
    for (let k = 0; k < Math.min(contextLines, suffix); k += 1) {
      const oa = a.length - suffix + k + 1;
      const nb = b.length - suffix + k + 1;
      ops.push({ type: 'ctx', oldLine: oa, newLine: nb, text: a[a.length - suffix + k] });
    }
  } else {
    const m = aMid.length;
    const n = bMid.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (aMid[i] === bMid[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    const fullOps = [];
    for (let i = 0; i < prefix; i += 1) {
      fullOps.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: a[i] });
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        fullOps.push({ type: 'ctx', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        fullOps.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
        i += 1;
      } else {
        fullOps.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
        j += 1;
      }
    }
    while (i < m) {
      fullOps.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
      i += 1;
    }
    while (j < n) {
      fullOps.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
      j += 1;
    }
    for (let k = 0; k < suffix; k += 1) {
      const oa = a.length - suffix + k + 1;
      const nb = b.length - suffix + k + 1;
      fullOps.push({ type: 'ctx', oldLine: oa, newLine: nb, text: a[a.length - suffix + k] });
    }

    // 仅提取变更周边 contextLines 行窗口
    const keep = new Uint8Array(fullOps.length);
    for (let idx = 0; idx < fullOps.length; idx += 1) {
      if (fullOps[idx].type !== 'ctx') {
        const start = Math.max(0, idx - contextLines);
        const end = Math.min(fullOps.length - 1, idx + contextLines);
        for (let w = start; w <= end; w += 1) keep[w] = 1;
      }
    }
    for (let idx = 0; idx < fullOps.length; idx += 1) {
      if (keep[idx]) ops.push(fullOps[idx]);
    }
  }

  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'add') added += 1;
    else if (op.type === 'del') removed += 1;
  }

  const truncated = ops.length > maxLines;
  const visibleLines = truncated ? ops.slice(0, maxLines) : ops;

  return {
    added,
    removed,
    truncated,
    hunks: visibleLines.length ? [{ lines: visibleLines }] : [],
  };
}

/**
 * 解析 Git Unified Diff 文本为带行类型的结构化清单，供 Git 时光机渲染红绿视图
 */
function parseUnifiedDiff(diffText, maxLines = 240) {
  const rawLines = splitLines(diffText);
  const parsed = [];
  let added = 0;
  let removed = 0;

  for (const line of rawLines) {
    if (parsed.length >= maxLines) break;
    if (line.startsWith('diff --git ') || line.startsWith('+++ ') || line.startsWith('--- ')) {
      parsed.push({ type: 'file', text: line });
    } else if (line.startsWith('@@')) {
      parsed.push({ type: 'hunk', text: line });
    } else if (line.startsWith('+')) {
      added += 1;
      parsed.push({ type: 'add', text: line });
    } else if (line.startsWith('-')) {
      removed += 1;
      parsed.push({ type: 'del', text: line });
    } else {
      parsed.push({ type: 'ctx', text: line });
    }
  }

  return {
    added,
    removed,
    truncated: rawLines.length > maxLines,
    lines: parsed,
  };
}

/**
 * 在已挂载工作区内安全解析目标文件路径（防越界、防敏感文件）
 */
function resolveSafeWorkspaceFile(rawPath, workspaceArg, workspacePaths = {}, primaryWorkspace = '') {
  if (!rawPath || typeof rawPath !== 'string') return null;
  let alias = workspaceArg || primaryWorkspace;
  let rel = rawPath;

  const atMatch = rawPath.match(/^@([\w\-\.\u4e00-\u9fff]+)(?:[\\/](.*))?$/);
  if (atMatch) {
    alias = atMatch[1];
    rel = atMatch[2] || '.';
  }

  let rootStr = workspacePaths[alias];
  if (!rootStr) return null;
  let root = path.resolve(rootStr);
  let resolved = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(root, rel);

  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    return null;
  }

  // 搜索参考目录返回 `alias/path/to/file`（无 @ 前缀）时：若主项目内不存在该路径，检查首段是否命中其他已挂载工作区别名
  if (!atMatch && !path.isAbsolute(rel) && !fs.existsSync(resolved)) {
    const slashMatch = String(rawPath).match(/^([\w\-\.\u4e00-\u9fff]+)[\\/](.+)$/);
    if (slashMatch) {
      const candAlias = slashMatch[1];
      const candRest = slashMatch[2];
      if (candAlias !== alias && workspacePaths[candAlias]) {
        const candRoot = path.resolve(workspacePaths[candAlias]);
        const candResolved = path.resolve(candRoot, candRest);
        if (
          (candResolved === candRoot || candResolved.startsWith(`${candRoot}${path.sep}`)) &&
          fs.existsSync(candResolved)
        ) {
          alias = candAlias;
          root = candRoot;
          resolved = candResolved;
        }
      }
    }
  }

  const relFromRoot = path.relative(root, resolved);
  if (isSensitivePath(relFromRoot) || isSensitivePath(resolved)) {
    return { blocked: true, displayPath: `@${alias}/${relFromRoot.replace(/\\/g, '/')}` };
  }

  return {
    blocked: false,
    alias,
    absPath: resolved,
    displayPath: `@${alias}/${relFromRoot.replace(/\\/g, '/')}`,
  };
}

/**
 * 为待审批写文件/执行命令工具生成行级红绿 Diff 或风险审阅预览
 */
function buildToolCallDiffPreview({ toolName, args = {}, workspacePaths = {}, primaryWorkspace = '' }) {
  const shortName = String(toolName || '').split('.').pop();

  if (shortName === 'run_command' || shortName === 'run_shell') {
    const cmd = args.command || args.script || '';
    return {
      kind: 'command',
      toolName: shortName,
      command: String(cmd),
      workspace: args.workspace || primaryWorkspace || '主工作区',
      warning: shortName === 'run_shell' ? 'Shell 管道脚本（建议确认后执行）' : '本地命令执行（请核验命令安全）',
    };
  }

  if (shortName === 'edit_file' || shortName === 'write_file') {
    const targetPath = args.path || args.file_path || '';
    const resolved = resolveSafeWorkspaceFile(targetPath, args.workspace, workspacePaths, primaryWorkspace);
    if (!resolved) {
      return {
        kind: 'note',
        displayPath: String(targetPath || '未指定路径'),
        message: '目标路径未解析到当前已挂载工作区',
      };
    }
    if (resolved.blocked) {
      return {
        kind: 'note',
        displayPath: resolved.displayPath,
        message: '命中安全黑名单路径，已禁止预览文件内容',
      };
    }

    let oldText = '';
    let fileExists = false;
    try {
      if (fs.existsSync(resolved.absPath) && fs.statSync(resolved.absPath).isFile()) {
        fileExists = true;
        oldText = fs.readFileSync(resolved.absPath, 'utf8');
      }
    } catch {
      fileExists = false;
    }

    let newText = oldText;
    if (shortName === 'write_file') {
      newText = String(args.content ?? '');
    } else {
      const edits = Array.isArray(args.edits) && args.edits.length > 0
        ? args.edits
        : (args.old_text !== undefined ? [{ old_text: args.old_text, new_text: args.new_text ?? '' }] : []);

      for (const ed of edits) {
        const oldPiece = String(ed.old_text ?? '');
        const newPiece = String(ed.new_text ?? '');
        if (oldPiece && newText.includes(oldPiece)) {
          newText = newText.replace(oldPiece, newPiece);
        }
      }
    }

    const diff = computeLineDiff(oldText, newText, { contextLines: 3, maxLines: 140 });
    return {
      kind: 'diff',
      displayPath: resolved.displayPath,
      isNewFile: !fileExists,
      added: diff.added,
      removed: diff.removed,
      truncated: diff.truncated,
      hunks: diff.hunks,
    };
  }

  return null;
}

module.exports = {
  isSensitivePath,
  computeLineDiff,
  parseUnifiedDiff,
  resolveSafeWorkspaceFile,
  buildToolCallDiffPreview,
};
