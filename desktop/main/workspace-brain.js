const fs = require('fs');
const os = require('os');
const path = require('path');
const { PROJECT_ROOT, STUDIO_CONFIG_PATH } = require('./paths');
const { isSensitivePath } = require('./diff-engine');

const PROJECT_RULE_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.agent-handoff/MEMORY.md'];
const PROJECT_RULE_DIRS = ['.cursor/rules', '.codebuddy/rules'];
const PROJECT_SKILL_SUBDIRS = ['.agents/skills', '.codebuddy/skills', '.cursor/skills'];

function readStudioExternalSkillDirs() {
  try {
    if (!fs.existsSync(STUDIO_CONFIG_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(STUDIO_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(parsed && parsed.external_skill_dirs) ? parsed.external_skill_dirs : [];
  } catch {
    return [];
  }
}

function expandSkillPath(rawPath, projectRoot = PROJECT_ROOT) {
  const s = String(rawPath || '').trim();
  if (!s || s === '__PROJECT__') return s;
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) {
    return path.resolve(os.homedir(), s.slice(2));
  }
  if (path.isAbsolute(s)) return path.resolve(s);
  return path.resolve(projectRoot, s);
}

function normalizePathKey(p, projectRoot = PROJECT_ROOT) {
  const s = String(p || '').trim();
  if (!s || s === '__PROJECT__') return s;
  return expandSkillPath(s, projectRoot).replace(/\\/g, '/').toLowerCase();
}

function getDefaultBrainConfig(studioSkillDirs = readStudioExternalSkillDirs(), projectRoot = PROJECT_ROOT) {
  const defaults = [
    { id: 'project', label: '项目内技能（按会话绑定项目扫描）', path: '__PROJECT__', enabled: true, builtin: true },
    { id: 'studio', label: '内置工作台技能', path: path.join(projectRoot, 'skills'), enabled: true, builtin: true },
    { id: 'agents-global', label: '全局 .agents 技能', path: path.join(os.homedir(), '.agents', 'skills'), enabled: true, builtin: true },
    { id: 'gemini-global', label: 'Antigravity / Gemini 技能', path: path.join(os.homedir(), '.gemini', 'config', 'skills'), enabled: true, builtin: true },
    { id: 'workbuddy-global', label: 'WorkBuddy 技能', path: path.join(os.homedir(), '.workbuddy', 'skills'), enabled: true, builtin: true },
    { id: 'codebuddy-global', label: 'CodeBuddy 技能', path: path.join(os.homedir(), '.codebuddy', 'skills'), enabled: true, builtin: true },
  ];

  const seen = new Set(defaults.map((d) => normalizePathKey(d.path, projectRoot)));
  const extras = Array.isArray(studioSkillDirs) ? studioSkillDirs : [];
  extras.forEach((rawDir, idx) => {
    const clean = String(rawDir || '').trim();
    if (!clean) return;
    const key = normalizePathKey(clean, projectRoot);
    if (seen.has(key)) return;
    seen.add(key);
    defaults.push({
      id: `studio-ext-${idx + 1}`,
      label: `配置扩展目录 (${path.basename(clean) || clean})`,
      path: expandSkillPath(clean, projectRoot),
      enabled: true,
      builtin: false,
    });
  });

  return {
    enableProjectRules: true,
    enableSkillsIndex: true,
    skillSources: defaults,
  };
}

function normalizeBrainConfig(rawConfig, studioSkillDirs = readStudioExternalSkillDirs(), projectRoot = PROJECT_ROOT) {
  if (rawConfig && rawConfig.strictSources && Array.isArray(rawConfig.skillSources)) {
    return {
      enableProjectRules: rawConfig.enableProjectRules !== false,
      enableSkillsIndex: rawConfig.enableSkillsIndex !== false,
      strictSources: true,
      skillSources: rawConfig.skillSources
        .filter((s) => s && s.path)
        .map((item, idx) => {
          const rawPath = String(item.path).trim();
          return {
            id: String(item.id || `src-${idx + 1}`),
            label: String(item.label || path.basename(rawPath) || '自定义目录'),
            path: rawPath === '__PROJECT__' ? '__PROJECT__' : expandSkillPath(rawPath, projectRoot),
            enabled: item.enabled !== false,
            builtin: Boolean(item.builtin),
          };
        }),
    };
  }

  const base = getDefaultBrainConfig(studioSkillDirs, projectRoot);
  if (!rawConfig || typeof rawConfig !== 'object') return base;

  const enableProjectRules = rawConfig.enableProjectRules !== false;
  const enableSkillsIndex = rawConfig.enableSkillsIndex !== false;

  const incoming = Array.isArray(rawConfig.skillSources) ? rawConfig.skillSources : [];
  const byId = new Map();
  const byPath = new Map();
  for (const item of incoming) {
    if (!item || !item.path) continue;
    if (item.id) byId.set(String(item.id), item);
    byPath.set(normalizePathKey(item.path, projectRoot), item);
  }

  const merged = [];
  const seenKeys = new Set();
  for (const def of base.skillSources) {
    const key = normalizePathKey(def.path, projectRoot);
    const hit = byId.get(def.id) || byPath.get(key);
    seenKeys.add(key);
    merged.push({
      ...def,
      enabled: hit ? hit.enabled !== false : def.enabled,
    });
  }

  for (const item of incoming) {
    if (!item || !item.path) continue;
    const rawPath = String(item.path).trim();
    const key = normalizePathKey(rawPath, projectRoot);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    merged.push({
      id: String(item.id || `custom-${merged.length + 1}`),
      label: String(item.label || path.basename(rawPath) || '自定义目录'),
      path: rawPath === '__PROJECT__' ? '__PROJECT__' : expandSkillPath(rawPath, projectRoot),
      enabled: item.enabled !== false,
      builtin: false,
    });
  }

  return {
    enableProjectRules,
    enableSkillsIndex,
    skillSources: merged,
  };
}

function scanProjectRules(workspacePath, { maxPerFile = 6000, maxTotal = 16000 } = {}) {
  const root = String(workspacePath || '').trim();
  if (!root || !fs.existsSync(root)) {
    return { rules: [], totalChars: 0 };
  }

  const resolvedRoot = path.resolve(root);
  const candidates = [];

  for (const rel of PROJECT_RULE_FILES) {
    candidates.push({
      relPath: rel.replace(/\\/g, '/'),
      absPath: path.resolve(resolvedRoot, rel),
    });
  }

  for (const dirRel of PROJECT_RULE_DIRS) {
    const dirAbs = path.resolve(resolvedRoot, dirRel);
    try {
      if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) continue;
      const entries = fs.readdirSync(dirAbs, { withFileTypes: true })
        .filter((e) => e.isFile() && /\.(md|mdc)$/i.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        const rel = `${dirRel}/${e.name}`.replace(/\\/g, '/');
        candidates.push({
          relPath: rel,
          absPath: path.join(dirAbs, e.name),
        });
      }
    } catch {
      // 忽略无权限目录
    }
  }

  const rules = [];
  let totalChars = 0;
  const seenAbs = new Set();

  for (const item of candidates) {
    if (totalChars >= maxTotal) break;
    if (seenAbs.has(item.absPath)) continue;
    seenAbs.add(item.absPath);
    if (isSensitivePath(item.relPath) || isSensitivePath(item.absPath)) continue;

    try {
      if (!fs.existsSync(item.absPath) || !fs.statSync(item.absPath).isFile()) continue;
      const raw = fs.readFileSync(item.absPath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!raw) continue;

      const remaining = Math.max(0, maxTotal - totalChars);
      const allowedCap = Math.min(maxPerFile, remaining);
      if (allowedCap < 80) break;

      const truncated = raw.length > allowedCap;
      const content = truncated
        ? `${raw.slice(0, allowedCap)}\n...(已截断，完整内容请使用 read_files 读取 ${item.relPath})...`
        : raw;

      rules.push({
        relPath: item.relPath,
        absPath: item.absPath,
        content,
        chars: raw.length,
        truncated,
      });
      totalChars += content.length;
    } catch {
      // ignore read failure
    }
  }

  return { rules, totalChars };
}

function parseSkillFrontmatter(mdText, fallbackName = '') {
  const clean = String(mdText || '').replace(/^\uFEFF/, '');
  let name = String(fallbackName || '').trim();
  let description = '';
  let bodyText = clean;

  const fmMatch = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    const fmBlock = fmMatch[1];
    bodyText = clean.slice(fmMatch[0].length);
    const lines = fmBlock.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      let val = (kv[2] || '').trim();
      const isBlockScalar = /^[|>](?:[+-]|\d+[+-]?|[+-]\d+)?(?:\s+#.*)?$/.test(val);
      if (isBlockScalar) {
        const blockLines = [];
        let j = i + 1;
        while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === '')) {
          blockLines.push(lines[j].trim());
          j += 1;
        }
        val = blockLines.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        i = j - 1;
      } else if (
        val === '' &&
        i + 1 < lines.length &&
        /^\s+\S/.test(lines[i + 1]) &&
        !/^\s+(?:-\s|[a-zA-Z0-9_-]+\s*:)/.test(lines[i + 1])
      ) {
        const blockLines = [];
        let j = i + 1;
        while (j < lines.length && (/^\s+/.test(lines[j]) || lines[j].trim() === '')) {
          blockLines.push(lines[j].trim());
          j += 1;
        }
        val = blockLines.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        i = j - 1;
      } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key === 'name' && val) name = val.trim();
      if (key === 'description' && val) description = val.trim();
    }
  }

  if (!description) {
    const bodyLines = bodyText.split(/\r?\n/).map((l) => l.trim());
    const firstValid = bodyLines.find((l) => l && !l.startsWith('#') && !l.startsWith('<!--'));
    description = firstValid ? firstValid.slice(0, 140) : '本地技能文档（按需读取执行）';
  } else if (description.length > 180) {
    description = `${description.slice(0, 177)}...`;
  }

  return {
    name: name || fallbackName || 'unnamed-skill',
    description,
  };
}

function collectSkillsFromRootDir(rootDir, { sourceId, sourceLabel, scope, seenNames, skills }) {
  if (!rootDir || !fs.existsSync(rootDir)) return { exists: false, count: 0 };
  let count = 0;
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const skillDir = path.join(rootDir, entry.name);
      let skillFile = '';
      try {
        const files = fs.readdirSync(skillDir);
        const match = files.find((f) => f.toLowerCase() === 'skill.md');
        if (match) skillFile = path.join(skillDir, match);
      } catch {
        continue;
      }
      if (!skillFile) continue;

      try {
        const raw = fs.readFileSync(skillFile, 'utf8');
        const meta = parseSkillFrontmatter(raw, entry.name);
        const normName = meta.name.toLowerCase();
        count += 1;
        if (seenNames.has(normName)) continue;
        seenNames.add(normName);
        skills.push({
          name: meta.name,
          description: meta.description,
          filePath: skillFile,
          sourceId,
          sourceLabel,
          scope,
        });
      } catch {
        // ignore broken skill file
      }
    }
    return { exists: true, count };
  } catch {
    return { exists: false, count: 0 };
  }
}

function scanSkillsIndex({ workspacePath = '', brainConfig, studioSkillDirs, projectRoot = PROJECT_ROOT } = {}) {
  const cfg = normalizeBrainConfig(brainConfig, studioSkillDirs, projectRoot);
  const skills = [];
  const seenNames = new Set();
  const sources = [];

  for (const src of cfg.skillSources) {
    if (!src) continue;
    const enabled = src.enabled !== false;

    if (src.path === '__PROJECT__') {
      const wsRoot = String(workspacePath || '').trim();
      let anyExists = false;
      let totalCount = 0;
      let firstExistingSubDir = '';
      if (wsRoot && fs.existsSync(wsRoot)) {
        for (const sub of PROJECT_SKILL_SUBDIRS) {
          const absSub = path.join(wsRoot, sub);
          const dirExists = fs.existsSync(absSub);
          if (dirExists) {
            anyExists = true;
            if (!firstExistingSubDir) firstExistingSubDir = absSub;
          }
          if (enabled && dirExists) {
            const r = collectSkillsFromRootDir(absSub, {
              sourceId: src.id,
              sourceLabel: src.label,
              scope: 'project',
              seenNames,
              skills,
            });
            totalCount += r.count;
          }
        }
      }
      sources.push({
        ...src,
        openPath: wsRoot ? (firstExistingSubDir || wsRoot) : '',
        resolvedPath: wsRoot
          ? `${wsRoot} (.agents/.codebuddy/.cursor/skills)`
          : '随各会话绑定的主项目自动扫描 (.agents/.codebuddy/.cursor/skills)',
        exists: anyExists,
        count: totalCount,
        isProjectDynamic: true,
        hasBoundWorkspace: Boolean(wsRoot),
      });
      continue;
    }

    const resolved = expandSkillPath(src.path, projectRoot);
    let exists = false;
    let count = 0;
    try {
      exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    } catch {
      exists = false;
    }

    if (enabled && exists) {
      const r = collectSkillsFromRootDir(resolved, {
        sourceId: src.id,
        sourceLabel: src.label,
        scope: src.id === 'studio' ? 'studio' : 'global',
        seenNames,
        skills,
      });
      count = r.count;
    } else if (exists) {
      try {
        count = fs.readdirSync(resolved, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
      } catch {
        count = 0;
      }
    }

    sources.push({
      ...src,
      resolvedPath: resolved,
      exists,
      count,
    });
  }

  return { skills, sources, config: cfg };
}

function scanWorkspaceBrain({ workspacePath = '', brainConfig, studioSkillDirs, projectRoot = PROJECT_ROOT } = {}) {
  const cfg = normalizeBrainConfig(brainConfig, studioSkillDirs, projectRoot);
  const rulesRes = cfg.enableProjectRules
    ? scanProjectRules(workspacePath)
    : { rules: [], totalChars: 0 };
  const skillsRes = cfg.enableSkillsIndex
    ? scanSkillsIndex({ workspacePath, brainConfig: cfg, studioSkillDirs, projectRoot })
    : {
        skills: [],
        sources: cfg.skillSources.map((s) => {
          if (s.path === '__PROJECT__') {
            const wsRoot = String(workspacePath || '').trim();
            return {
              ...s,
              openPath: wsRoot || '',
              resolvedPath: wsRoot
                ? `${wsRoot} (.agents/.codebuddy/.cursor/skills)`
                : '随各会话绑定的主项目自动扫描 (.agents/.codebuddy/.cursor/skills)',
              exists: Boolean(wsRoot),
              count: 0,
              isProjectDynamic: true,
              hasBoundWorkspace: Boolean(wsRoot),
            };
          }
          const resolved = expandSkillPath(s.path, projectRoot);
          return {
            ...s,
            resolvedPath: resolved,
            exists: fs.existsSync(resolved),
            count: 0,
          };
        }),
        config: cfg,
      };

  return {
    workspacePath: String(workspacePath || ''),
    config: cfg,
    rules: rulesRes.rules,
    totalRuleChars: rulesRes.totalChars,
    skills: skillsRes.skills,
    sources: skillsRes.sources,
  };
}

function formatBrainPromptBlock(scanResult) {
  if (!scanResult) return '';
  const blocks = [];

  if (Array.isArray(scanResult.rules) && scanResult.rules.length > 0) {
    const ruleLines = ['【项目规约与长期记忆（自动加载，执行任务时必须遵守）】'];
    for (const r of scanResult.rules) {
      ruleLines.push(`### ${r.relPath}`);
      ruleLines.push(r.content);
    }
    blocks.push(ruleLines.join('\n'));
  }

  if (Array.isArray(scanResult.skills) && scanResult.skills.length > 0) {
    const skillLines = [
      '【可用技能索引（按需读取）】',
      '以下是当前可用技能的名称与简介；当用户任务命中某技能时，请先调用 `read_skill(name=技能名)` 读取该技能的 `SKILL.md` 全文，再按其规范执行（用户显式输入 `/技能名` 时，技能全文已随本轮请求直接注入，无需重复读取）：',
    ];
    for (const sk of scanResult.skills.slice(0, 60)) {
      skillLines.push(`- /${sk.name}：${sk.description}`);
    }
    blocks.push(skillLines.join('\n'));
  }

  return blocks.join('\n\n');
}

function resolveSlashSkillPrompt(rawPromptText, skills = []) {
  const text = String(rawPromptText || '');
  const trimmed = text.trim();
  if (!trimmed.startsWith('/') || !Array.isArray(skills) || skills.length === 0) {
    return { matchedSkill: null, augmentedPrompt: text };
  }

  const m = trimmed.match(/^\/([a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return { matchedSkill: null, augmentedPrompt: text };

  const slug = m[1].toLowerCase();
  const rest = String(m[2] || '').trim();
  const matched = skills.find((s) => s && String(s.name || '').toLowerCase() === slug);
  if (!matched) {
    return { matchedSkill: null, augmentedPrompt: text };
  }

  const body = readSkillContent(matched);
  const directive = [
    `[已显式触发技能 /${matched.name}]`,
    body.ok
      ? `以下是该技能的完整说明（来自 ${matched.filePath}），请严格遵循其中的步骤与约束处理用户请求：\n<skill name="${matched.name}">\n${body.content}\n</skill>${body.truncated ? '\n（技能说明过长已截断，可调用 read_skill 获取完整内容）' : ''}`
      : `技能说明文件读取失败（${body.error}），请凭技能简介「${matched.description}」尽力处理，并向用户说明。`,
    '',
    rest ? `用户请求：${rest}` : `用户调用了技能 /${matched.name}，请按该技能流程引导或执行。`,
  ].join('\n');

  return {
    matchedSkill: matched,
    augmentedPrompt: directive,
  };
}

const SKILL_MAX_CHARS = 14000;

/** 读取已扫描技能的 SKILL.md 正文（仅限扫描索引内的路径，天然绕开工作区沙箱） */
function readSkillContent(skill, maxChars = SKILL_MAX_CHARS) {
  if (!skill || !skill.filePath) return { ok: false, error: '技能不存在', content: '', truncated: false };
  try {
    const raw = fs.readFileSync(skill.filePath, 'utf8').replace(/^\uFEFF/, '');
    if (raw.length > maxChars) {
      return { ok: true, content: raw.slice(0, maxChars), truncated: true };
    }
    return { ok: true, content: raw, truncated: false };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e), content: '', truncated: false };
  }
}

function findSkillByName(skills = [], name = '') {
  const slug = String(name || '').trim().replace(/^\//, '').toLowerCase();
  if (!slug || !Array.isArray(skills)) return null;
  return skills.find((s) => s && String(s.name || '').toLowerCase() === slug) || null;
}

module.exports = {
  getDefaultBrainConfig,
  normalizeBrainConfig,
  scanProjectRules,
  parseSkillFrontmatter,
  scanSkillsIndex,
  scanWorkspaceBrain,
  formatBrainPromptBlock,
  resolveSlashSkillPrompt,
  readSkillContent,
  findSkillByName,
};
