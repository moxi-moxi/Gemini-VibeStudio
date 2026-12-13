'use strict';

/**
 * @ 文件引用预读与路径消歧（3.0）
 *
 * - 输入框里的 `@相对路径` 指主工作区根目录下的文件；
 * - `@别名/路径` 指会话已挂载的参考工作区（别名需存在于 roots 中）；
 * - 发送前由主进程预读文本内容并以结构化上下文块注入，超长截断，二进制与越界路径跳过。
 */

const fs = require('fs');
const path = require('path');

const MAX_REFS = 8;
const MAX_FILE_CHARS = 24000;
const MAX_TOTAL_CHARS = 60000;

const REF_REGEX = /(^|[\s([{（【"'“‘,，;；、。：:])@([^\s@"'`<>|*?，。；：、）】)\]}]+)/g;

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function looksBinary(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * 解析一个 @ 引用 token，返回 { alias, root, relPath, abs } 或 null。
 * roots: [{ alias, root, primary }]
 */
function resolveReference(token, roots) {
  const raw = String(token || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!raw) return null;
  const list = Array.isArray(roots) ? roots.filter((r) => r && r.root) : [];
  const primary = list.find((r) => r.primary) || list[0];

  const slash = raw.indexOf('/');
  if (slash > 0) {
    const head = raw.slice(0, slash);
    const tail = raw.slice(slash + 1);
    const hit = list.find((r) => !r.primary && r.alias === head);
    if (hit && tail) {
      const abs = path.resolve(hit.root, tail);
      if (isInside(hit.root, abs)) return { alias: hit.alias, root: hit.root, relPath: tail, abs };
    }
  }

  if (!primary) return null;
  const abs = path.resolve(primary.root, raw);
  if (!isInside(primary.root, abs)) return null;
  return { alias: primary.alias, root: primary.root, relPath: raw, abs };
}

/**
 * 展开文本中的 @ 引用。
 * 返回 { text, block, refs }：text 为去掉已解析引用 @ 前缀后的正文，block 为预读内容块（可能为空）。
 */
function expandAtReferences(rawText, roots, opts = {}) {
  const text = String(rawText || '');
  const maxRefs = Number(opts.maxRefs) > 0 ? Number(opts.maxRefs) : MAX_REFS;
  const maxFileChars = Number(opts.maxFileChars) > 0 ? Number(opts.maxFileChars) : MAX_FILE_CHARS;
  const maxTotalChars = Number(opts.maxTotalChars) > 0 ? Number(opts.maxTotalChars) : MAX_TOTAL_CHARS;

  const refs = [];
  const seen = new Set();
  let rewritten = text;
  let totalChars = 0;
  const sections = [];

  const matches = [];
  let m;
  REF_REGEX.lastIndex = 0;
  while ((m = REF_REGEX.exec(text)) !== null) {
    matches.push(m[2]);
  }

  for (const token of matches) {
    if (refs.length >= maxRefs) break;
    if (seen.has(token)) continue;
    seen.add(token);

    const resolved = resolveReference(token, roots);
    if (!resolved) continue;

    let stat;
    try {
      stat = fs.statSync(resolved.abs);
    } catch {
      continue;
    }
    const display = resolved.alias && roots.find((r) => r.alias === resolved.alias && !r.primary)
      ? `${resolved.alias}/${resolved.relPath}`
      : resolved.relPath;

    if (stat.isDirectory()) {
      let names = [];
      try {
        names = fs.readdirSync(resolved.abs).slice(0, 80);
      } catch {
        names = [];
      }
      refs.push({ token, relPath: display, kind: 'dir', ok: true });
      sections.push(`### @${display}（目录，前 ${names.length} 项）\n${names.join('\n')}`);
      rewritten = rewritten.split(`@${token}`).join(display);
      continue;
    }
    if (!stat.isFile()) continue;

    let buf;
    try {
      buf = fs.readFileSync(resolved.abs);
    } catch {
      refs.push({ token, relPath: display, kind: 'file', ok: false, reason: '读取失败' });
      continue;
    }
    if (looksBinary(buf)) {
      refs.push({ token, relPath: display, kind: 'file', ok: false, reason: '二进制文件已跳过' });
      sections.push(`### @${display}\n（二进制文件，未预读内容，大小 ${stat.size} 字节）`);
      rewritten = rewritten.split(`@${token}`).join(display);
      continue;
    }

    let content = buf.toString('utf8');
    let truncated = false;
    const remain = Math.max(0, maxTotalChars - totalChars);
    const cap = Math.min(maxFileChars, remain);
    if (cap <= 0) {
      refs.push({ token, relPath: display, kind: 'file', ok: false, reason: '超出总量上限，未预读' });
      sections.push(`### @${display}\n（已超出本轮预读总量上限，请按需使用 read_files 读取）`);
      rewritten = rewritten.split(`@${token}`).join(display);
      continue;
    }
    if (content.length > cap) {
      content = content.slice(0, cap);
      truncated = true;
    }
    totalChars += content.length;
    refs.push({ token, relPath: display, kind: 'file', ok: true, truncated, chars: content.length });
    sections.push(
      `### @${display}${truncated ? '（内容已截断，完整内容请用 read_files 读取）' : ''}\n\`\`\`\n${content}\n\`\`\``
    );
    rewritten = rewritten.split(`@${token}`).join(display);
  }

  if (sections.length === 0) {
    return { text, block: '', refs };
  }

  const block = [
    '【用户通过 @ 引用的文件（已自动预读）】',
    '说明：正文里的 `@路径` 已替换为纯路径，均相对于当前主工作区根目录；调用 read_files / edit_file 等工具时请直接使用该相对路径（不要带 `@` 前缀）。仅 `@别名/路径` 形式表示已挂载的参考工作区。',
    '',
    sections.join('\n\n'),
  ].join('\n');

  return { text: rewritten, block, refs };
}

module.exports = {
  resolveReference,
  expandAtReferences,
  MAX_REFS,
  MAX_FILE_CHARS,
  MAX_TOTAL_CHARS,
};
