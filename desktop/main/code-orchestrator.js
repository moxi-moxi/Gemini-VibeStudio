const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  PROJECT_ROOT,
  CODE_SESSIONS_DIR,
  USAGE_STATS_PATH,
  ENGINE_CONFIG_PATH,
  STUDIO_CONFIG_PATH,
} = require('./paths');
const { buildToolCallDiffPreview, resolveSafeWorkspaceFile } = require('./diff-engine');
const { rollbackWorkspaceFile } = require('./workspace-explorer');
const { classifyToolRisk } = require('./mcp-client');
const { sanitizeResultText } = require('../bridge/bridge-parser');
const {
  getHandoffPaths,
  hasConductorTracks,
  sanitizeHandoffText,
  ensureGitExcludeHandoff,
  backupExistingHandoff,
  getWorkspaceGitBranch,
  resolveWorkspaceFromFilePath,
  readWorkspaceHandoffContent,
  inspectWorkspaceHandoff,
} = require('./handoff-manager');
const {
  normalizeBrainConfig,
  scanWorkspaceBrain,
  formatBrainPromptBlock,
  resolveSlashSkillPrompt,
  readSkillContent,
  findSkillByName,
} = require('./workspace-brain');
const { expandAtReferences } = require('./context-references');
const { TOOL_GROUPS, buildRoutedToolSet } = require('./tool-router');
const { suggestAllowPattern, matchCommandAllowlist } = require('./command-whitelist');
const { sortAndDisambiguateModels } = require('./engines/gemini-api-engine');
const {
  COMPAT_PROVIDER_PRESETS,
  normalizeBaseUrl,
  isLoopbackHost,
} = require('./engines/openai-compat-engine');

function parseCompatModelId(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('compat:')) {
    return { isCompat: false, providerId: '', modelId: s };
  }
  const rest = s.slice(7);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep >= rest.length - 1) {
    return { isCompat: false, providerId: '', modelId: s };
  }
  return {
    isCompat: true,
    providerId: rest.slice(0, sep).trim(),
    modelId: rest.slice(sep + 1).trim(),
  };
}

function formatCompatModelId(providerId, modelId) {
  const pid = String(providerId || '').trim();
  const mid = String(modelId || '').trim();
  if (!pid || !mid) return mid;
  return `compat:${pid}:${mid}`;
}

const VALID_THINKING_LEVELS = ['off', 'low', 'medium', 'high', 'max'];

function normalizeThinkingLevel(val, fallback = 'medium') {
  const lv = String(val || '').trim().toLowerCase();
  return VALID_THINKING_LEVELS.includes(lv) ? lv : fallback;
}

function normalizeModelThinkingPrefs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const modelKey = String(k || '').trim();
    const lv = normalizeThinkingLevel(v, '');
    if (modelKey && lv) {
      out[modelKey] = lv;
    }
  }
  return out;
}

function isDeepSeekProviderMeta(provider) {
  if (!provider || typeof provider !== 'object') return false;
  if (String(provider.preset || '').toLowerCase() === 'deepseek') return true;
  return /api\.deepseek\.com/i.test(String(provider.baseUrl || ''));
}

function clampThinkingForModel(cfg, modelStr, rawLevel, fallbackLevel = 'medium') {
  const cleanModel = String(modelStr || '').trim();
  const parsed = parseCompatModelId(cleanModel);
  let lv = normalizeThinkingLevel(rawLevel, fallbackLevel);
  if (parsed.isCompat) {
    const provider = (Array.isArray(cfg && cfg.compatProviders) ? cfg.compatProviders : []).find(
      (p) => p && p.id === parsed.providerId
    );
    if ((isDeepSeekProviderMeta(provider) || /deepseek-(flash|v4)/i.test(parsed.modelId)) && lv === 'medium') {
      lv = 'high';
    }
    return lv;
  }
  if (lv === 'max' && !/gemini-4/i.test(cleanModel)) {
    return 'high';
  }
  return lv;
}

function resolvePreferredThinkingForModel(cfg, modelStr, fallbackLevel = 'medium') {
  const cleanModel = String(modelStr || '').trim();
  const prefs = normalizeModelThinkingPrefs(cfg && cfg.modelThinkingPrefs);
  const parsed = parseCompatModelId(cleanModel);
  let resolved = '';

  if (cleanModel && prefs[cleanModel]) {
    resolved = prefs[cleanModel];
  } else if (parsed.isCompat) {
    const provider = (Array.isArray(cfg && cfg.compatProviders) ? cfg.compatProviders : []).find(
      (p) => p && p.id === parsed.providerId
    );
    if (isDeepSeekProviderMeta(provider) || /deepseek-(flash|v4)/i.test(parsed.modelId)) {
      resolved = 'high';
    }
  }

  if (!resolved) {
    resolved = normalizeThinkingLevel(fallbackLevel || (cfg && cfg.thinkingLevel), 'medium');
  }

  return clampThinkingForModel(cfg, cleanModel, resolved, fallbackLevel);
}

function getCompatPresetMeta(presetId) {
  return COMPAT_PROVIDER_PRESETS.find((p) => p.id === presetId) || null;
}

function isProviderKeyOptional(provider, normalizedUrl = '') {
  const presetMeta = provider && provider.preset ? getCompatPresetMeta(provider.preset) : null;
  if (presetMeta && presetMeta.needsKey === false) return true;
  const target = normalizedUrl || (provider && provider.baseUrl) || '';
  if (!target) return false;
  try {
    const u = new URL(target);
    return isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

function normalizeCompatProviders(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seenIds = new Set();
  const out = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    let id = String(raw.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) id = `compat_${out.length + 1}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const presetMeta = getCompatPresetMeta(raw.preset);
    const preset = presetMeta ? presetMeta.id : 'custom';
    let baseUrl = String(raw.baseUrl || '').trim();
    if (baseUrl) {
      try {
        baseUrl = normalizeBaseUrl(baseUrl);
      } catch {
        // 读盘时保留原始字符串，保存或发起调用时再严格报错
      }
    }
    const rawLimit = Number(raw.contextLimit);
    const contextLimit = Number.isFinite(rawLimit) && rawLimit >= 4096
      ? Math.min(2000000, Math.round(rawLimit))
      : (presetMeta && presetMeta.contextLimit) || 131072;
    const models = Array.isArray(raw.models)
      ? Array.from(new Set(raw.models.map((m) => String(m || '').trim()).filter(Boolean)))
      : [];
    const fetchedModels = Array.isArray(raw.fetchedModels)
      ? Array.from(new Set(raw.fetchedModels.map((m) => String(m || '').trim()).filter(Boolean)))
      : [];
    out.push({
      id,
      name: String(raw.name || (presetMeta && presetMeta.name) || id).trim().slice(0, 60) || id,
      preset,
      baseUrl,
      enabled: raw.enabled !== false,
      useProxy: Boolean(raw.useProxy),
      supportsReasoningEffort: Boolean(raw.supportsReasoningEffort),
      contextLimit,
      models,
      fetchedModels,
    });
  }
  return out;
}

/** 「设置 → 通用 → 附带通用工程工作流规则」开关（config/studio.json 的 inject_workflow_rules，默认开启） */
function readInjectWorkflowRules() {
  try {
    const raw = fs.readFileSync(STUDIO_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(raw);
    return cfg.inject_workflow_rules !== false;
  } catch {
    return true;
  }
}

/** 将 API / 网络 / 沙箱类原始英文报错翻译为中文可操作提示（保留原始摘要便于排查） */
function friendlyErrorMessage(rawMsg, err) {
  const raw = String(rawMsg || '执行出错');
  const code = String((err && err.code) || '');
  if (/^(?:兼容渠道|当前兼容模型|接口或模型未找到|无法连接到服务地址|尚未配置兼容渠道|所选兼容 OpenAI 渠道)/.test(raw)) {
    return raw;
  }
  const tail = (n = 200) => `（原始信息：${raw.slice(0, n)}）`;
  if (/experiencing high demand|overloaded|\b503\b|UNAVAILABLE/i.test(raw)) {
    return `当前所选模型高负载繁忙，请稍后点击「重试」或切换其他模型。${tail()}`;
  }
  if (/free_tier|Free Tier/i.test(raw) && /limit:\s*0\b/i.test(raw)) {
    return '当前 API Key 处于免费层（Free Tier），所选模型在免费层无可用额度（limit: 0）。请切换为 Flash 系列模型（如 Gemini 2.5 Flash），或前往 Google AI Studio 为该 Key 绑定结算账号开通付费层后重试。';
  }
  if (/exceeded your current quota|RESOURCE_EXHAUSTED|\b429\b/i.test(raw)) {
    return `当前 API Key 已触发请求频率或配额限制（429），请稍等片刻后点击「重试」或切换其他模型。${tail(220)}`;
  }
  if (/API_KEY_INVALID|API key not valid|invalid api key|\b401\b|UNAUTHENTICATED/i.test(raw)) {
    return `API Key 无效或已失效，请到「设置 → 账号与模型」重新填写并保存。${tail(120)}`;
  }
  if (/PERMISSION_DENIED|\b403\b|location is not supported|User location/i.test(raw)) {
    return `权限不足或当前网络地区不支持该接口（403），请检查 Key 权限或在「设置 → 账号与模型」配置可用代理。${tail(160)}`;
  }
  if (/\b404\b|NOT_FOUND|is not found for API version|models\/.+ is not found/i.test(raw)) {
    return `所选模型不存在或当前 Key 无权使用（404），请切换到模型列表中的其他模型。${tail(160)}`;
  }
  if (/\b400\b|INVALID_ARGUMENT/i.test(raw)) {
    return `请求参数被接口拒绝（400），可能是上下文过长或工具声明异常，建议先执行 /compact 压缩上下文后重试。${tail(220)}`;
  }
  if (/ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|socket hang up|network|fetch failed|timeout/i.test(raw) || /^(ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED)$/.test(code)) {
    return `网络连接异常或超时，请检查网络/代理设置后点击「重试」。${tail(160)}`;
  }
  if (/blocked directory in path|blocked filename/i.test(raw)) {
    return `该路径属于受保护目录或敏感文件，已被沙箱拦截。${tail(120)}`;
  }
  return raw;
}

/** 修改前快照：单文件上限 64MB，单会话快照目录总量上限 512MB（超限按时间从旧到新裁剪） */
const SNAPSHOT_MAX_FILE_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_DIR_MAX_BYTES = 512 * 1024 * 1024;

const WORKFLOW_RULES_BLOCK = [
  '【通用工程工作流规则】',
  '1. 先读后改：修改文件前先阅读相关代码与项目规约，沿用现有风格与目录结构，不臆造不存在的文件、函数或参数。',
  '2. 小步验证：每完成一组修改即运行构建/测试/语法检查并核对结果，未验证不得声称已完成。',
  '3. 全面测试三层验收：当用户要求“全面测试/全量测试/全面验收”时，必须按「① 主链路自动化验绿 → ② 异常/打断/竞态/跨视图逐模块源码审查（空值、超时、中途取消/Esc、快速连点与异步乱序、跨视图同步与遮挡）→ ③ 真机交互实操与逐屏目视验收（有界面项目严禁只做静态截图，须逐页/逐弹层/逐表单与核心组件真实点击、输入、切换、提交与取消并校验状态生效，覆盖常规/空态/展开/报错、所支持主题与窄屏视口并逐张核查排版交互；纯后端/CLI 改为真实启服或实跑命令并核查接口、日志与落盘）」三层全过并把新发现固化进回归校验后，方可宣称测试完成，且汇报中必须如实列出盲区。',
  '4. 最小改动与白名单纪律：只改与需求直接相关的内容，不顺手重构历史代码、字段或表结构；若交接单或 AGENTS.md 规定了允许修改的文件白名单与红线，严格在白名单内改动；若项目存在 conductor/tracks.md，以 conductor/ 为规范与任务真源；破坏性或不可逆操作先向用户确认。',
  '5. 接棒先汇报等指令：读取 AGENTS.md 与 .agent-handoff/HANDOFF.md 接棒时，默认先只读核对 git status、下一条待办、文件白名单/红线与拟用验证命令并简明汇报，停下等待用户明确指令后再修改代码（仅当用户首句显式要求“直接做下一条”时跳过等待）。',
  '6. 安全优先：不读取、输出或写入密钥/令牌/凭据；不绕过权限与沙箱限制。',
  '7. 清晰汇报：遇到阻塞或方向变化及时说明；完成后用简体中文简要总结改了什么、如何验证、有无遗留风险。',
].join('\n');

/**
 * 将空回复或非正常结束的 Gemini finishReason 转为清晰的中文可重试说明
 */
function formatEmptyTurnError({ finishReason = '', finishMessage = '', blockReason = '', hasThought = false } = {}) {
  const reason = String(finishReason || '').toUpperCase();
  const block = String(blockReason || '').toUpperCase();
  const msgSuffix = finishMessage ? `（详细信息：${String(finishMessage).slice(0, 180)}）` : '';

  if (reason === 'MALFORMED_FUNCTION_CALL' || reason === 'UNEXPECTED_TOOL_CALL') {
    return `模型在发起工具调用时返回了格式异常（${reason}），未能生成有效执行步骤。预览模型偶发此现象，请点击下方「重试」，或切换至 Gemini 3.1 Pro / Gemini 2.5 Pro 等模型后重试。${msgSuffix}`;
  }
  if (block || /^(SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII)$/i.test(reason)) {
    return `请求或响应被模型安全策略拦截（${block || reason}），未能输出内容。请调整指令表述或切换模型后重试。${msgSuffix}`;
  }
  if (reason === 'RECITATION') {
    return `响应触发了原文复述/版权限制（RECITATION），未能完整输出。请调整指令后点击「重试」。${msgSuffix}`;
  }
  if (reason === 'MAX_TOKENS') {
    return `模型内部思考或输出已达到单轮 Token 上限（MAX_TOKENS），未能继续给出正文或工具调用。请将思考深度调低（如调至“低”或“关”）或压缩上下文后点击「重试」。`;
  }
  if (hasThought) {
    return `模型仅返回了内部思考过程（finishReason: ${reason || 'NONE'}），未输出正文或工具调用。请点击下方「重试」或切换其他模型后重试。${msgSuffix}`;
  }
  return `模型本次未返回有效正文或工具调用（finishReason: ${reason || 'NONE'}）。请点击下方「重试」或切换其他模型后重试。${msgSuffix}`;
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function monthStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function createId(prefix = 'sess') {
  if (typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeMaxToolRounds(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 50;
  return Math.max(5, Math.min(200, Math.round(num)));
}

const DEFAULT_ENGINE_CONFIG = {
  defaultMode: 'code',
  defaultPermissionMode: 'safe', // 'read_only' | 'safe' | 'turbo'
  defaultEngine: 'api',
  defaultApiModel: 'gemini-4-neon',
  thinkingLevel: 'medium',
  maxToolRounds: 50,
  lastWorkspace: '',
  lastExtraWorkspaces: [],
  customModels: [],
  fetchedApiModels: [],
  compatProviders: [],
  modelThinkingPrefs: {},
  apiBudgetPreset: 'pro', // 'pro' ($10) | 'ultra' ($100) | 'custom' | 'unlimited'
  apiMonthBudgetUsd: 10,
  apiWarnUsd: 8,
  apiHardStop: false,
  proxyUrl: '',
  brainConfig: null,
  projectCommandAllowlist: {},
};

/**
 * 构建跨引擎无损续跑上下文摘要包
 */
function buildCrossEngineContextEnvelope(session, targetEngine) {
  if (!session || !Array.isArray(session.messages) || session.messages.length === 0) {
    return '';
  }
  const relevant = session.messages.filter(
    (m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'system-compact')
  );
  if (relevant.length === 0) return '';

  const recent = relevant.slice(-6);
  const touchedFiles = new Set();
  for (const m of relevant) {
    for (const t of Array.isArray(m.tools) ? m.tools : []) {
      if (t && t.preview && t.preview.displayPath) {
        touchedFiles.add(t.preview.displayPath);
      }
    }
    for (const att of Array.isArray(m.attachments) ? m.attachments : []) {
      if (att && att.path) touchedFiles.add(att.path);
    }
  }

  const lines = [
    `[跨引擎同会话接棒上下文 · 目标引擎: ${targetEngine === 'api' ? 'Gemini API (API Key)' : 'Gemini CLI (Google OAuth)'}]`,
    `会话标题：${session.title || '未命名会话'}`,
  ];
  if (touchedFiles.size > 0) {
    lines.push(`已涉及文件/附件：${Array.from(touchedFiles).slice(-20).join(', ')}`);
  }
  lines.push('--- 最近对话脉络 ---');
  for (const m of recent) {
    if (m.role === 'system-compact') {
      const sum = String(m.summaryText || '').trim();
      const clippedSum = sum.length > 2200 ? `${sum.slice(0, 1500)}\n...(已折叠 ${sum.length - 2000} 字)...\n${sum.slice(-500)}` : sum;
      if (clippedSum) lines.push(`历史压缩摘要: ${clippedSum}`);
      continue;
    }
    const speaker = m.role === 'user' ? '用户' : `助手(${m.engine === 'api' ? 'API' : 'CLI'}:${m.model || ''})`;
    const text = String(m.text || '').trim();
    const clipped = text.length > 2200 ? `${text.slice(0, 1500)}\n...(已折叠 ${text.length - 2000} 字)...\n${text.slice(-500)}` : text;
    if (clipped) {
      lines.push(`${speaker}: ${clipped}`);
    }
  }
  lines.push('--- 请直接承接以上上下文完成后续用户指令 ---');
  return lines.join('\n');
}

function createCodeOrchestrator({
  sessionsDir = CODE_SESSIONS_DIR,
  usageStatsPath = USAGE_STATS_PATH,
  engineConfigPath = ENGINE_CONFIG_PATH,
  secretStore,
  apiEngine,
  openaiCompatEngine = null,
  mcpClient,
  backendManager,
  streamCommandRunner = null,
  getWorkspaceContext = () => ({ primaryWorkspace: '', mountedWorkspaces: [], workspacePaths: {}, primaryGitBranch: '', policyMode: 'safe' }),
  onEmitEvent = () => {},
} = {}) {
  const activeRuns = new Map(); // sessionId -> { abortController, engine, interruptedForQueue, userHardStopped }
  const pendingApprovals = new Map(); // approvalId -> { sessionId, assistantMsgId, toolItem, resolve }
  const pendingQuestions = new Map(); // questionId -> { sessionId, assistantMsgId, questionItem, resolve }
  const activeCommandControllers = new Map(); // toolId -> { sessionId, abortController, detachController }
  const queuedTurns = new Map(); // sessionId -> Array<{ id, text, attachments, createdAt }>（仅存内存，防重启误发）

  function getQueuedTurns(sessionId) {
    const list = queuedTurns.get(sessionId);
    if (!Array.isArray(list) || list.length === 0) return [];
    return list.map((item) => ({
      id: item.id,
      text: item.text,
      attachments: Array.isArray(item.attachments) ? item.attachments : [],
      createdAt: item.createdAt,
    }));
  }

  function emitQueueUpdated(sessionId) {
    emitEvent({
      type: 'queue-updated',
      sessionId,
      queue: getQueuedTurns(sessionId),
    });
  }

  function ensureDirs() {
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.mkdirSync(path.dirname(usageStatsPath), { recursive: true });
  }

  function normalizeProjectAllowlistMap(rawMap) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
    const out = {};
    for (const [k, v] of Object.entries(rawMap)) {
      const key = String(k || '').trim();
      if (!key || !Array.isArray(v)) continue;
      const rules = Array.from(new Set(v.map((r) => String(r || '').trim()).filter(Boolean)));
      if (rules.length > 0) out[key] = rules;
    }
    return out;
  }

  function loadEngineConfig() {
    try {
      if (fs.existsSync(engineConfigPath)) {
        const parsed = JSON.parse(fs.readFileSync(engineConfigPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          const merged = { ...DEFAULT_ENGINE_CONFIG, ...parsed };
          merged.maxToolRounds = normalizeMaxToolRounds(merged.maxToolRounds);
          merged.brainConfig = normalizeBrainConfig(merged.brainConfig);
          merged.projectCommandAllowlist = normalizeProjectAllowlistMap(merged.projectCommandAllowlist);
          merged.compatProviders = normalizeCompatProviders(merged.compatProviders);
          merged.modelThinkingPrefs = normalizeModelThinkingPrefs(merged.modelThinkingPrefs);
          merged.thinkingLevel = normalizeThinkingLevel(merged.thinkingLevel, 'medium');
          return merged;
        }
      }
    } catch {
      // ignore
    }
    return {
      ...DEFAULT_ENGINE_CONFIG,
      compatProviders: [],
      modelThinkingPrefs: {},
      brainConfig: normalizeBrainConfig(null),
      projectCommandAllowlist: {},
    };
  }

  function resolveCompatTarget(cfg, modelStr) {
    const parsed = parseCompatModelId(modelStr);
    if (!parsed.isCompat) return null;
    const providers = Array.isArray(cfg && cfg.compatProviders) ? cfg.compatProviders : [];
    const provider = providers.find((p) => p && p.id === parsed.providerId);
    if (!provider || provider.enabled === false) {
      throw new Error('所选兼容 OpenAI 渠道不存在或已停用，请在模型选择或设置中心切换其他模型。');
    }
    const cleanBase = normalizeBaseUrl(provider.baseUrl);
    const apiKey = secretStore ? secretStore.getCompatApiKeyInternal(provider.id) : '';
    if (!apiKey && !isProviderKeyOptional(provider, cleanBase)) {
      throw new Error(`尚未配置兼容渠道「${provider.name}」的 API Key，请前往「设置 → 账号与模型」编辑填入。`);
    }
    return {
      provider,
      baseUrl: cleanBase,
      modelId: parsed.modelId,
      apiKey,
      useProxy: Boolean(provider.useProxy),
      supportsReasoningEffort: Boolean(provider.supportsReasoningEffort),
      contextLimit: Number(provider.contextLimit) || 131072,
    };
  }

  function isCompatDefaultModelValid(compatProviders, defaultModelStr) {
    const parsed = parseCompatModelId(defaultModelStr);
    if (!parsed.isCompat) return true;
    const found = (compatProviders || []).find((p) => p && p.id === parsed.providerId && p.enabled !== false);
    if (!found) return false;
    return Array.isArray(found.models) && found.models.includes(parsed.modelId);
  }

  function saveEngineConfig(partial) {
    ensureDirs();
    const curCfg = loadEngineConfig();
    const next = { ...curCfg, ...(partial || {}) };
    next.compatProviders = normalizeCompatProviders(next.compatProviders);
    if (partial && Object.prototype.hasOwnProperty.call(partial, 'modelThinkingPrefs')) {
      next.modelThinkingPrefs = normalizeModelThinkingPrefs(partial.modelThinkingPrefs);
    } else {
      next.modelThinkingPrefs = normalizeModelThinkingPrefs(curCfg.modelThinkingPrefs);
    }
    if (!isCompatDefaultModelValid(next.compatProviders, next.defaultApiModel)) {
      next.defaultApiModel = 'gemini-4-neon';
    }
    next.defaultEngine = parseCompatModelId(next.defaultApiModel).isCompat ? 'openai-compat' : 'api';
    if (!['pro', 'ultra5', 'ultra', 'custom', 'unlimited'].includes(next.apiBudgetPreset)) {
      next.apiBudgetPreset = 'pro';
    }
    if (next.apiBudgetPreset === 'pro' && !(partial && Object.prototype.hasOwnProperty.call(partial, 'apiMonthBudgetUsd'))) {
      next.apiMonthBudgetUsd = 10;
      if (!(partial && Object.prototype.hasOwnProperty.call(partial, 'apiWarnUsd'))) next.apiWarnUsd = 8;
    } else if (next.apiBudgetPreset === 'ultra5' && !(partial && Object.prototype.hasOwnProperty.call(partial, 'apiMonthBudgetUsd'))) {
      next.apiMonthBudgetUsd = 40;
      if (!(partial && Object.prototype.hasOwnProperty.call(partial, 'apiWarnUsd'))) next.apiWarnUsd = 32;
    } else if (next.apiBudgetPreset === 'ultra' && !(partial && Object.prototype.hasOwnProperty.call(partial, 'apiMonthBudgetUsd'))) {
      next.apiMonthBudgetUsd = 100;
      if (!(partial && Object.prototype.hasOwnProperty.call(partial, 'apiWarnUsd'))) next.apiWarnUsd = 80;
    }
    next.apiMonthBudgetUsd = Math.max(0.5, Number(next.apiMonthBudgetUsd) || 10);
    const defaultWarn = Number((next.apiMonthBudgetUsd * 0.8).toFixed(2));
    next.apiWarnUsd = Math.min(next.apiMonthBudgetUsd, Math.max(0.1, Number(next.apiWarnUsd) || defaultWarn));
    const hasDefaultModelPatch = Boolean(partial && Object.prototype.hasOwnProperty.call(partial, 'defaultApiModel'));
    const hasThinkingPatch = Boolean(partial && Object.prototype.hasOwnProperty.call(partial, 'thinkingLevel'));
    const hasPrefsPatch = Boolean(partial && Object.prototype.hasOwnProperty.call(partial, 'modelThinkingPrefs'));
    if (hasThinkingPatch && !hasPrefsPatch) {
      const syncedForDefault = clampThinkingForModel(next, next.defaultApiModel, next.thinkingLevel, 'medium');
      next.thinkingLevel = syncedForDefault;
      if (next.defaultApiModel) {
        next.modelThinkingPrefs = { ...(next.modelThinkingPrefs || {}), [next.defaultApiModel]: syncedForDefault };
      }
    } else if (hasPrefsPatch && !hasThinkingPatch && next.defaultApiModel && next.modelThinkingPrefs[next.defaultApiModel]) {
      next.thinkingLevel = clampThinkingForModel(next, next.defaultApiModel, next.modelThinkingPrefs[next.defaultApiModel], 'medium');
    } else if (hasDefaultModelPatch && !hasThinkingPatch && !hasPrefsPatch) {
      next.thinkingLevel = resolvePreferredThinkingForModel(next, next.defaultApiModel, next.thinkingLevel);
    } else {
      next.thinkingLevel = normalizeThinkingLevel(next.thinkingLevel, 'medium');
    }
    if (!['read_only', 'safe', 'turbo'].includes(next.defaultPermissionMode)) {
      next.defaultPermissionMode = 'safe';
    }
    next.maxToolRounds = normalizeMaxToolRounds(next.maxToolRounds);
    next.lastWorkspace = typeof next.lastWorkspace === 'string' ? next.lastWorkspace.trim() : '';
    next.lastExtraWorkspaces = Array.isArray(next.lastExtraWorkspaces)
      ? Array.from(new Set(next.lastExtraWorkspaces.map((x) => String(x || '').trim()).filter(Boolean)))
      : [];
    next.brainConfig = normalizeBrainConfig(next.brainConfig);
    next.projectCommandAllowlist = normalizeProjectAllowlistMap(next.projectCommandAllowlist);
    fs.writeFileSync(engineConfigPath, JSON.stringify(next, null, 2), 'utf8');
    emitEvent({ type: 'config-updated', config: next, quota: getQuotaSummary(), catalog: getModelCatalog() });
    return next;
  }

  function loadUsageStats() {
    const today = todayStr();
    const month = monthStr();
    const fallback = {
      day: today,
      cliUsedToday: 0,
      cliExhaustedToday: false,
      month,
      apiMonthUsd: 0,
      apiCalibratedAt: '',
      apiPromptTokens: 0,
      apiOutputTokens: 0,
      apiThoughtTokens: 0,
      apiCallsMonth: 0,
      compatCallsMonth: 0,
      compatPromptTokens: 0,
      compatOutputTokens: 0,
    };
    try {
      if (!fs.existsSync(usageStatsPath)) return fallback;
      const parsed = JSON.parse(fs.readFileSync(usageStatsPath, 'utf8'));
      const merged = { ...fallback, ...(parsed || {}) };
      if (merged.day !== today) {
        merged.day = today;
        merged.cliUsedToday = 0;
        merged.cliExhaustedToday = false;
      }
      if (merged.month !== month) {
        merged.month = month;
        merged.apiMonthUsd = 0;
        merged.apiCalibratedAt = '';
        merged.apiPromptTokens = 0;
        merged.apiOutputTokens = 0;
        merged.apiThoughtTokens = 0;
        merged.apiCallsMonth = 0;
        merged.compatCallsMonth = 0;
        merged.compatPromptTokens = 0;
        merged.compatOutputTokens = 0;
      }
      return merged;
    } catch {
      return fallback;
    }
  }

  function saveUsageStats(stats) {
    ensureDirs();
    fs.writeFileSync(usageStatsPath, JSON.stringify(stats, null, 2), 'utf8');
  }

  function recordApiUsage(usage = {}, estimatedUsd = 0) {
    const stats = loadUsageStats();
    stats.apiCallsMonth += 1;
    stats.apiPromptTokens += Number(usage.promptTokenCount) || 0;
    stats.apiOutputTokens += Number(usage.candidatesTokenCount) || 0;
    stats.apiThoughtTokens += Number(usage.thoughtsTokenCount) || 0;
    stats.apiMonthUsd = Number((stats.apiMonthUsd + (Number(estimatedUsd) || 0)).toFixed(6));
    saveUsageStats(stats);
    emitEvent({ type: 'quota-updated', quota: getQuotaSummary() });
    return stats;
  }

  function recordCompatUsage(usage = {}) {
    const stats = loadUsageStats();
    stats.compatCallsMonth = (Number(stats.compatCallsMonth) || 0) + 1;
    stats.compatPromptTokens = (Number(stats.compatPromptTokens) || 0) + (Number(usage.promptTokenCount) || 0);
    stats.compatOutputTokens = (Number(stats.compatOutputTokens) || 0) + (Number(usage.candidatesTokenCount) || 0);
    saveUsageStats(stats);
    emitEvent({ type: 'quota-updated', quota: getQuotaSummary() });
    return stats;
  }

  function calibrateApiMonthUsd(targetUsd) {
    const val = Number(targetUsd);
    if (!Number.isFinite(val) || val < 0 || val > 100000) {
      return { ok: false, error: '请输入 0 到 100000 之间的有效美元金额' };
    }
    const stats = loadUsageStats();
    stats.apiMonthUsd = Number(val.toFixed(6));
    stats.apiCalibratedAt = new Date().toISOString();
    saveUsageStats(stats);
    const quota = getQuotaSummary();
    emitEvent({ type: 'quota-updated', quota });
    return { ok: true, quota };
  }

  function getQuotaSummary() {
    const cfg = loadEngineConfig();
    const st = loadUsageStats();
    const providers = Array.isArray(cfg.compatProviders) ? cfg.compatProviders : [];
    const enabledProviders = providers.filter((p) => p && p.enabled !== false);
    const enabledCompatModels = enabledProviders.reduce(
      (acc, p) => acc + (Array.isArray(p.models) ? p.models.length : 0),
      0
    );
    const apiUnlimited = cfg.apiBudgetPreset === 'unlimited';
    const apiRemainPercent = apiUnlimited
      ? 100
      : Math.max(
          0,
          Math.min(100, Math.round(((cfg.apiMonthBudgetUsd - st.apiMonthUsd) / cfg.apiMonthBudgetUsd) * 100))
        );
    return {
      month: st.month,
      apiBudgetPreset: cfg.apiBudgetPreset || 'pro',
      apiUnlimited,
      apiMonthUsd: Number(st.apiMonthUsd.toFixed(3)),
      apiCalibratedAt: st.apiCalibratedAt || '',
      apiMonthBudgetUsd: cfg.apiMonthBudgetUsd,
      apiWarnUsd: cfg.apiWarnUsd,
      apiHardStop: Boolean(cfg.apiHardStop),
      apiRemainPercent,
      apiOverWarn: !apiUnlimited && st.apiMonthUsd >= cfg.apiWarnUsd,
      apiHardBlocked: Boolean(!apiUnlimited && cfg.apiHardStop && st.apiMonthUsd >= cfg.apiMonthBudgetUsd),
      apiPromptTokens: st.apiPromptTokens,
      apiOutputTokens: st.apiOutputTokens,
      apiThoughtTokens: st.apiThoughtTokens,
      apiCallsMonth: st.apiCallsMonth,
      compatCallsMonth: Number(st.compatCallsMonth) || 0,
      compatPromptTokens: Number(st.compatPromptTokens) || 0,
      compatOutputTokens: Number(st.compatOutputTokens) || 0,
      enabledCompatProviders: enabledProviders.length,
      enabledCompatModels,
    };
  }

  function emitEvent(payload) {
    try {
      onEmitEvent(payload);
    } catch {
      // ignore
    }
  }

  function getSessionDir(sessionId) {
    return path.join(sessionsDir, sessionId);
  }

  function getSessionFilePath(sessionId) {
    return path.join(getSessionDir(sessionId), 'session.json');
  }

  function resolveSessionModelContextLimit(cfg, modelStr) {
    const parsed = parseCompatModelId(modelStr);
    if (!parsed.isCompat) return 1048576;
    const found = (cfg && Array.isArray(cfg.compatProviders) ? cfg.compatProviders : []).find(
      (p) => p && p.id === parsed.providerId
    );
    return (found && Number(found.contextLimit)) || 131072;
  }

  function createEmptySessionObject(opts = {}) {
    const cfg = loadEngineConfig();
    const ws = getWorkspaceContext();
    const now = new Date().toISOString();
    const rawModel = String(opts.model || '').trim();
    const model =
      rawModel && rawModel !== 'auto-gemini-3'
        ? rawModel
        : cfg.defaultApiModel || 'gemini-4-neon';
    const parsedModel = parseCompatModelId(model);
    const engine = parsedModel.isCompat ? 'openai-compat' : 'api';
    const maxTokens = resolveSessionModelContextLimit(cfg, model);
    const inheritedWs = cfg.lastWorkspace !== undefined && cfg.lastWorkspace !== '' ? cfg.lastWorkspace : (ws.primaryWorkspace || '');
    const workspace = opts.workspace !== undefined ? String(opts.workspace || '') : inheritedWs;
    const extraWorkspaces = Array.isArray(opts.extraWorkspaces)
      ? opts.extraWorkspaces.filter((x) => x && x !== workspace)
      : (Array.isArray(cfg.lastExtraWorkspaces) ? cfg.lastExtraWorkspaces.filter((x) => x && x !== workspace) : []);
    const permissionMode = ['read_only', 'safe', 'turbo'].includes(opts.permissionMode)
      ? opts.permissionMode
      : opts.mode === 'plan'
      ? 'read_only'
      : (['read_only', 'safe', 'turbo'].includes(cfg.defaultPermissionMode) ? cfg.defaultPermissionMode : 'safe');
    return {
      id: createId('sess'),
      title: opts.title || '新会话',
      workspace,
      extraWorkspaces,
      permissionMode,
      pinned: false,
      // mode 由 permissionMode 唯一推导：read_only ↔ plan，其余 ↔ code
      mode: permissionMode === 'read_only' ? 'plan' : 'code',
      engine,
      model,
      thinkingLevel: opts.thinkingLevel
        ? normalizeThinkingLevel(opts.thinkingLevel, cfg.thinkingLevel)
        : resolvePreferredThinkingForModel(cfg, model, cfg.thinkingLevel),
      createdAt: now,
      updatedAt: now,
      needsCrossEngineEnvelope: false,
      sessionAllowlist: [],
      activeToolGroups: [],
      todoState: null,
      contextUsage: {
        usedTokens: 0,
        maxTokens,
        percent: 0,
        promptTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
      },
      lastInterruptedTurn: null,
      messages: [],
    };
  }

  function writeSession(session) {
    ensureDirs();
    const dir = getSessionDir(session.id);
    fs.mkdirSync(dir, { recursive: true });
    session.updatedAt = new Date().toISOString();
    fs.writeFileSync(getSessionFilePath(session.id), JSON.stringify(session, null, 2), 'utf8');
    return session;
  }

  function readSession(sessionId) {
    if (!sessionId) return null;
    try {
      const fp = getSessionFilePath(sessionId);
      if (!fs.existsSync(fp)) return null;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      // 历史 CLI 会话平滑迁移升级；compat:<providerId>:<modelId> 保留 openai-compat 引擎标识
      if (!parsed.model || parsed.model === 'auto-gemini-3') {
        const cfg = loadEngineConfig();
        parsed.model = cfg.defaultApiModel || 'gemini-4-neon';
      }
      const parsedModelInfo = parseCompatModelId(parsed.model);
      if (parsedModelInfo.isCompat) {
        parsed.engine = 'openai-compat';
      } else {
        parsed.engine = 'api';
      }
      // 重启/异常退出后的僵尸态收口：无活跃运行时，streaming/pending 的消息、工具、提问一律置为已中断
      if (!activeRuns.has(sessionId) && Array.isArray(parsed.messages)) {
        for (const m of parsed.messages) {
          if (!m || m.role !== 'assistant') continue;
          for (const t of Array.isArray(m.tools) ? m.tools : []) {
            if (t && (t.status === 'running' || t.status === 'pending-approval')) {
              t.status = 'error';
              t.outputPreview = t.outputPreview || '应用重启或异常退出，该步骤已中断';
            }
          }
          for (const q of Array.isArray(m.questions) ? m.questions : []) {
            if (q && q.status === 'pending') q.status = 'cancelled';
          }
          if (m.status === 'streaming') {
            m.status = 'stopped';
            if (!m.text) m.text = '（应用重启或异常退出，本轮生成已中断，可点「重试」继续）';
          }
        }
      }
      // mode 由 permissionMode 唯一推导（修复旧会话 /plan 锁死）
      if (['read_only', 'safe', 'turbo'].includes(parsed.permissionMode)) {
        parsed.mode = parsed.permissionMode === 'read_only' ? 'plan' : 'code';
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function summarizeSessionMeta(s) {
    const pendingCount = Array.isArray(s.messages)
      ? s.messages.reduce(
          (acc, m) =>
            acc + (Array.isArray(m.tools) ? m.tools.filter((t) => t && t.status === 'pending-approval').length : 0),
          0
        )
      : 0;
    return {
      id: s.id,
      title: s.title || '新会话',
      workspace: s.workspace || '',
      extraWorkspaces: Array.isArray(s.extraWorkspaces) ? s.extraWorkspaces : [],
      permissionMode: ['read_only', 'safe', 'turbo'].includes(s.permissionMode) ? s.permissionMode : 'safe',
      pinned: Boolean(s.pinned),
      mode: s.mode || 'code',
      engine: parseCompatModelId(s.model).isCompat ? 'openai-compat' : 'api',
      model: s.model && s.model !== 'auto-gemini-3' ? s.model : 'gemini-4-neon',
      thinkingLevel: s.thinkingLevel || 'medium',
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
      pendingCount,
      isRunning: activeRuns.has(s.id),
      contextUsage: s.contextUsage || { usedTokens: 0, maxTokens: 1048576, percent: 0 },
    };
  }

  function listSessions({ workspace = '', query = '' } = {}) {
    ensureDirs();
    const list = [];
    for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const s = readSession(entry.name);
      if (!s) continue;
      if (workspace && s.workspace !== workspace) continue;
      if (query) {
        const q = String(query).toLowerCase();
        const hay = `${s.title || ''} ${s.workspace || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push(summarizeSessionMeta(s));
    }
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    return list;
  }

  function createSession(opts = {}) {
    const sess = createEmptySessionObject(opts);
    writeSession(sess);
    emitEvent({ type: 'sessions-changed', activeSessionId: sess.id });
    return sess;
  }

  function renameSession(sessionId, title) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    sess.title = String(title || '').trim().slice(0, 80) || sess.title;
    writeSession(sess);
    emitEvent({ type: 'sessions-changed', activeSessionId: sessionId });
    return { ok: true, session: sess };
  }

  function pinSession(sessionId, pinned) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    sess.pinned = Boolean(pinned);
    writeSession(sess);
    emitEvent({ type: 'sessions-changed', activeSessionId: sessionId });
    return { ok: true, session: sess };
  }

  function deleteSession(sessionId) {
    queuedTurns.delete(sessionId);
    stopTurn(sessionId, { keepQueue: false });
    try {
      fs.rmSync(getSessionDir(sessionId), { recursive: true, force: true });
    } catch {
      // ignore
    }
    let replacementSession = null;
    if (listSessions().length === 0) {
      replacementSession = createEmptySessionObject({});
      writeSession(replacementSession);
    }
    emitEvent({
      type: 'sessions-changed',
      activeSessionId: replacementSession ? replacementSession.id : '',
    });
    return { ok: true, deletedId: sessionId, replacementSession };
  }

  function saveAttachment(sessionId, { name = 'attachment.png', mimeType = 'image/png', dataUrl = '', filePath = '' } = {}) {
    const sess = readSession(sessionId);
    if (!sess) throw new Error('会话不存在');
    const assetsDir = path.join(getSessionDir(sessionId), 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });

    if (filePath && fs.existsSync(filePath)) {
      const ext = path.extname(filePath).toLowerCase();
      const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext);
      let finalPath = path.resolve(filePath);
      if (isImage) {
        // 图片拷贝一份到会话 assets 目录，避免原文件被移动/删除后历史会话裂图；超大图直接拒绝
        const size = fs.statSync(finalPath).size;
        if (size > 25 * 1024 * 1024) {
          throw new Error(`图片超过 25MB（${(size / 1048576).toFixed(1)}MB），请先压缩后再添加`);
        }
        const copyName = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`;
        const copyPath = path.join(assetsDir, copyName);
        try {
          fs.copyFileSync(finalPath, copyPath);
          finalPath = copyPath;
        } catch {
          // 拷贝失败时退回引用原路径
        }
      }
      return {
        id: createId('att'),
        name: name || path.basename(filePath),
        path: finalPath,
        mimeType: isImage ? `image/${ext.slice(1).replace('jpg', 'jpeg')}` : mimeType || 'application/octet-stream',
        isImage,
      };
    }

    if (dataUrl && String(dataUrl).startsWith('data:')) {
      const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
      if (!m) throw new Error('无效图片数据');
      const actualMime = m[1];
      const ext = actualMime.includes('jpeg') ? '.jpg' : actualMime.includes('webp') ? '.webp' : '.png';
      const safeName = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`;
      const target = path.join(assetsDir, safeName);
      fs.writeFileSync(target, Buffer.from(m[2], 'base64'));
      return {
        id: createId('att'),
        name: name || safeName,
        path: target,
        mimeType: actualMime,
        isImage: true,
      };
    }

    throw new Error('附件缺少路径或图片内容');
  }

  function getModelCatalog() {
    const cfg = loadEngineConfig();
    const defaultsApi = apiEngine ? apiEngine.getDefaultModels() : [];
    const fetchedMap = new Map();
    for (const m of defaultsApi) fetchedMap.set(m.id, m);
    for (const m of Array.isArray(cfg.fetchedApiModels) ? cfg.fetchedApiModels : []) {
      if (m && m.id) fetchedMap.set(m.id, { ...m, group: 'api' });
    }
    for (const customId of Array.isArray(cfg.customModels) ? cfg.customModels : []) {
      const id = String(customId || '').trim();
      if (id && !fetchedMap.has(id)) {
        fetchedMap.set(id, {
          id,
          label: `${id} (自定义)`,
          group: 'api',
          contextLimit: 1048576,
          supportsThinking: true,
          isCustom: true,
        });
      }
    }
    const mergedModels = sortAndDisambiguateModels(Array.from(fetchedMap.values()));
    const secCompat = secretStore ? (secretStore.getSecretStatus().compatKeys || {}) : {};
    const compatModels = [];
    const compatProviders = (Array.isArray(cfg.compatProviders) ? cfg.compatProviders : []).map((p) => {
      const kInfo = secCompat[p.id] || { hasKey: false, maskedKey: '' };
      const needsKey = !isProviderKeyOptional(p, p.baseUrl);
      if (p.enabled !== false) {
        for (const mid of Array.isArray(p.models) ? p.models : []) {
          compatModels.push({
            id: formatCompatModelId(p.id, mid),
            rawModelId: mid,
            label: mid,
            providerId: p.id,
            providerName: p.name,
            preset: p.preset,
            baseUrl: p.baseUrl,
            engine: 'openai-compat',
            group: 'openai-compat',
            contextLimit: Number(p.contextLimit) || 131072,
            supportsThinking: Boolean(p.supportsReasoningEffort),
            tag: p.name,
          });
        }
      }
      return {
        ...p,
        hasKey: Boolean(kInfo.hasKey),
        maskedKey: kInfo.maskedKey || '',
        needsKey,
      };
    });
    return {
      apiModels: mergedModels,
      customModels: [...(cfg.customModels || [])],
      compatModels,
      compatProviders,
      compatPresets: COMPAT_PROVIDER_PRESETS.map((p) => ({ ...p, defaultModels: [...p.defaultModels] })),
      modelThinkingPrefs: { ...(cfg.modelThinkingPrefs || {}) },
      thinkingLevels: [
        { id: 'off', label: '关闭思考' },
        { id: 'low', label: '低 (快速)' },
        { id: 'medium', label: '中 (均衡)' },
        { id: 'high', label: '高 (深度推理)' },
        { id: 'max', label: '极致 (深度长链)' },
      ],
    };
  }

  function syncSessionsMaxTokensForProvider(providerId, contextLimit) {
    const cleanId = String(providerId || '').trim();
    const limitNum = Number(contextLimit);
    if (!cleanId || !Number.isFinite(limitNum) || limitNum < 4096 || !fs.existsSync(sessionsDir)) return;
    let entries = [];
    try {
      entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirEnt of entries) {
      if (!dirEnt.isDirectory()) continue;
      const sid = dirEnt.name;
      if (activeRuns.has(sid)) continue;
      const sess = readSession(sid);
      if (!sess) continue;
      const parsed = parseCompatModelId(sess.model);
      if (!parsed.isCompat || parsed.providerId !== cleanId) continue;
      const curMax = sess.contextUsage && Number(sess.contextUsage.maxTokens);
      if (curMax === limitNum) continue;
      updateSessionContextUsage(sess, {
        usedTokens: (sess.contextUsage && sess.contextUsage.usedTokens) || 0,
        maxTokens: limitNum,
      });
      writeSession(sess);
      emitEvent({ type: 'session-updated', session: sess });
    }
  }

  function upsertCompatProvider(payload = {}) {
    const cleanBase = normalizeBaseUrl(payload.baseUrl);
    const presetMeta = getCompatPresetMeta(payload.preset);
    const preset = presetMeta ? presetMeta.id : 'custom';
    const name = String(payload.name || (presetMeta && presetMeta.name) || '').trim().slice(0, 60);
    if (!name) {
      throw new Error('渠道名称不能为空');
    }

    const cfg = loadEngineConfig();
    const list = [...(cfg.compatProviders || [])];
    const reqId = String(payload.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    const existingIdx = reqId ? list.findIndex((p) => p.id === reqId) : -1;

    let providerId = reqId;
    if (!providerId) {
      if (preset !== 'custom' && !list.some((p) => p.id === preset)) {
        providerId = preset;
      } else {
        providerId = `${preset === 'custom' ? 'custom' : preset}_${createId('p').slice(-6)}`;
      }
    }

    const prevItem = existingIdx >= 0 ? list[existingIdx] : null;
    const rawModels = Array.isArray(payload.models)
      ? payload.models
      : prevItem && Array.isArray(prevItem.models)
      ? prevItem.models
      : [];
    const cleanModels = Array.from(new Set(rawModels.map((m) => String(m || '').trim()).filter(Boolean)));
    const rawFetched = Array.isArray(payload.fetchedModels)
      ? payload.fetchedModels
      : prevItem && Array.isArray(prevItem.fetchedModels)
      ? prevItem.fetchedModels
      : [];
    const cleanFetched = Array.from(new Set(rawFetched.map((m) => String(m || '').trim()).filter(Boolean)));
    const rawLimit = Number(payload.contextLimit);
    const contextLimit =
      Number.isFinite(rawLimit) && rawLimit >= 4096
        ? Math.min(2000000, Math.round(rawLimit))
        : (prevItem && prevItem.contextLimit) || (presetMeta && presetMeta.contextLimit) || 131072;

    const entry = {
      id: providerId,
      name,
      preset,
      baseUrl: cleanBase,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : prevItem ? prevItem.enabled !== false : true,
      useProxy: payload.useProxy !== undefined ? Boolean(payload.useProxy) : prevItem ? Boolean(prevItem.useProxy) : Boolean(presetMeta && presetMeta.useProxy),
      supportsReasoningEffort:
        payload.supportsReasoningEffort !== undefined
          ? Boolean(payload.supportsReasoningEffort)
          : prevItem
          ? Boolean(prevItem.supportsReasoningEffort)
          : Boolean(presetMeta && presetMeta.supportsReasoningEffort),
      contextLimit,
      models: cleanModels,
      fetchedModels: cleanFetched,
    };

    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      list.push(entry);
    }
    saveEngineConfig({ compatProviders: list });
    syncSessionsMaxTokensForProvider(providerId, contextLimit);
    return entry;
  }

  function toggleCompatProvider(id, enabled) {
    const cleanId = String(id || '').trim();
    const cfg = loadEngineConfig();
    const list = [...(cfg.compatProviders || [])];
    const idx = list.findIndex((p) => p && p.id === cleanId);
    if (idx < 0) return { ok: false, error: '未找到指定兼容渠道' };
    list[idx] = { ...list[idx], enabled: Boolean(enabled) };
    saveEngineConfig({ compatProviders: list });
    return { ok: true, provider: list[idx] };
  }

  function deleteCompatProvider(id) {
    const cleanId = String(id || '').trim();
    const cfg = loadEngineConfig();
    const list = (cfg.compatProviders || []).filter((p) => p && p.id !== cleanId);
    saveEngineConfig({ compatProviders: list });
    if (secretStore && typeof secretStore.clearCompatApiKey === 'function') {
      secretStore.clearCompatApiKey(cleanId);
    }
    return { ok: true };
  }

  function formatReadableModelForBubble(cfg, modelStr) {
    const parsed = parseCompatModelId(modelStr);
    if (!parsed.isCompat) return modelStr;
    const found = (cfg && Array.isArray(cfg.compatProviders) ? cfg.compatProviders : []).find(
      (p) => p && p.id === parsed.providerId
    );
    return found ? `${parsed.modelId} (${found.name})` : parsed.modelId;
  }

  function switchEngineOrModel(sessionId, { mode, engine, model, thinkingLevel } = {}) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    const cfg = loadEngineConfig();
    const prevEngine = sess.engine || (parseCompatModelId(sess.model).isCompat ? 'openai-compat' : 'api');
    const prevModel = sess.model;

    if (mode === 'plan' || mode === 'code') {
      sess.mode = mode;
      // 与 permissionMode 保持单一口径：plan → 仅只读；code 从只读恢复为每次确认
      if (mode === 'plan') sess.permissionMode = 'read_only';
      else if (sess.permissionMode === 'read_only') sess.permissionMode = 'safe';
    }
    if (typeof model === 'string' && model.trim() && model.trim() !== 'auto-gemini-3') {
      sess.model = model.trim();
    }
    const parsedTarget = parseCompatModelId(sess.model);
    if (parsedTarget.isCompat || engine === 'openai-compat') {
      sess.engine = parsedTarget.isCompat ? 'openai-compat' : 'api';
    } else {
      sess.engine = 'api';
    }
    const targetMaxTokens = resolveSessionModelContextLimit(cfg, sess.model);
    if (sess.contextUsage && sess.contextUsage.maxTokens !== targetMaxTokens) {
      updateSessionContextUsage(sess, {
        usedTokens: sess.contextUsage.usedTokens,
        maxTokens: targetMaxTokens,
      });
    }
    const explicitThinking = normalizeThinkingLevel(thinkingLevel, '');
    if (explicitThinking) {
      const allowsMaxThinking = parsedTarget.isCompat || /gemini-4/i.test(String(sess.model || ''));
      const normalizedForTarget = !allowsMaxThinking && explicitThinking === 'max' ? 'high' : explicitThinking;
      sess.thinkingLevel = normalizedForTarget;
      const nextPrefs = { ...(cfg.modelThinkingPrefs || {}), [sess.model]: normalizedForTarget };
      saveEngineConfig({ modelThinkingPrefs: nextPrefs });
    } else if (sess.model !== prevModel || !VALID_THINKING_LEVELS.includes(sess.thinkingLevel)) {
      sess.thinkingLevel = resolvePreferredThinkingForModel(cfg, sess.model, cfg.thinkingLevel);
    }

    const hasDialogue = sess.messages.some((m) => m.role === 'user' || m.role === 'assistant');
    if (hasDialogue && sess.model !== prevModel) {
      const nextText = `已切换模型 · ${formatReadableModelForBubble(cfg, sess.model)}`;
      const lastMsg = sess.messages[sess.messages.length - 1];
      if (lastMsg && lastMsg.role === 'system-switch') {
        lastMsg.toEngine = sess.engine;
        lastMsg.model = sess.model;
        lastMsg.text = nextText;
        lastMsg.createdAt = new Date().toISOString();
      } else {
        sess.messages.push({
          id: createId('sw'),
          role: 'system-switch',
          fromEngine: prevEngine,
          toEngine: sess.engine,
          model: sess.model,
          text: nextText,
          createdAt: new Date().toISOString(),
        });
      }
    }

    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    return { ok: true, session: sess };
  }

  function updateSessionContext(sessionId, { workspace, extraWorkspaces, permissionMode } = {}) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };

    const cfgUpdates = {};
    if (workspace !== undefined) {
      sess.workspace = String(workspace || '').trim();
      cfgUpdates.lastWorkspace = sess.workspace;
      if (!sess.workspace) {
        sess.extraWorkspaces = [];
        cfgUpdates.lastExtraWorkspaces = [];
      } else if (Array.isArray(sess.extraWorkspaces)) {
        sess.extraWorkspaces = sess.extraWorkspaces.filter((x) => x && x !== sess.workspace);
      }
    }
    if (Array.isArray(extraWorkspaces)) {
      const cleanExtras = Array.from(
        new Set(extraWorkspaces.map((x) => String(x || '').trim()).filter((x) => x && x !== sess.workspace))
      );
      sess.extraWorkspaces = cleanExtras;
      cfgUpdates.lastExtraWorkspaces = cleanExtras;
    }
    if (['read_only', 'safe', 'turbo'].includes(permissionMode)) {
      sess.permissionMode = permissionMode;
      sess.mode = permissionMode === 'read_only' ? 'plan' : 'code';
    }

    if (Object.keys(cfgUpdates).length > 0) {
      saveEngineConfig(cfgUpdates);
    }

    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    emitEvent({ type: 'sessions-changed', activeSessionId: sess.id });
    return { ok: true, session: sess };
  }

  function getAllowlistKey(sess, ws) {
    const alias = (sess && sess.workspace) || (ws && ws.primaryWorkspace) || '';
    const wsPath = alias && ws && ws.workspacePaths ? ws.workspacePaths[alias] : '';
    if (wsPath) return path.resolve(wsPath).replace(/\\/g, '/');
    return alias || '__global__';
  }

  function saveToolImages(sessionId, toolId, images = []) {
    if (!Array.isArray(images) || images.length === 0) return [];
    const outDir = path.join(getSessionDir(sessionId), 'tool-images');
    fs.mkdirSync(outDir, { recursive: true });
    const saved = [];
    images.slice(0, 6).forEach((img, idx) => {
      if (!img || !img.data) return;
      const mimeType = String(img.mimeType || 'image/png');
      const ext = mimeType.includes('jpeg') || mimeType.includes('jpg')
        ? '.jpg'
        : mimeType.includes('webp')
        ? '.webp'
        : mimeType.includes('gif')
        ? '.gif'
        : '.png';
      const safeToolId = String(toolId || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fileName = `${safeToolId}_${idx + 1}${ext}`;
      const absPath = path.join(outDir, fileName);
      try {
        const rawB64 = String(img.data).replace(/^data:[^;]+;base64,/, '');
        fs.writeFileSync(absPath, Buffer.from(rawB64, 'base64'));
        saved.push({
          path: absPath,
          mimeType,
          name: `工具截图 #${idx + 1}`,
        });
      } catch {
        // ignore broken base64
      }
    });
    return saved;
  }

  function inspectWorkspaceBrain(workspacePathOverride = '') {
    const cfg = loadEngineConfig();
    const ws = getWorkspaceContext();
    const rawOverride = String(workspacePathOverride || '').trim();
    const targetPath =
      rawOverride === '__global__'
        ? ''
        : rawOverride || (ws.primaryWorkspace && ws.workspacePaths ? ws.workspacePaths[ws.primaryWorkspace] : '') || '';
    return scanWorkspaceBrain({
      workspacePath: targetPath,
      brainConfig: cfg.brainConfig,
    });
  }

  function saveBrainConfig(partial = {}) {
    const cfg = loadEngineConfig();
    const nextBrain = normalizeBrainConfig({ ...(cfg.brainConfig || {}), ...(partial || {}) });
    const saved = saveEngineConfig({ brainConfig: nextBrain });
    return { ok: true, brainConfig: saved.brainConfig };
  }

  function listSlashItems(sessionId = '') {
    const sess = sessionId ? readSession(sessionId) : null;
    const ws = getWorkspaceContext();
    const alias = (sess && sess.workspace) || ws.primaryWorkspace || '';
    const targetPath = (alias && ws.workspacePaths ? ws.workspacePaths[alias] : '') || '';
    const cfg = loadEngineConfig();
    const brain = scanWorkspaceBrain({
      workspacePath: targetPath,
      brainConfig: cfg.brainConfig,
    });
    const builtinCommands = [
      { name: 'plan', kind: 'command', description: '切换为仅只读规划模式，或直接附带问题进行分析' },
      { name: 'code', kind: 'command', description: '切换为每次确认编码模式，或直接附带任务执行' },
      { name: 'compact', kind: 'command', description: 'AI 全量提纯并原地压缩当前会话上下文' },
      { name: 'handoff', kind: 'command', description: 'AI 全量提纯导出当前会话至 .agent-handoff/HANDOFF.md' },
      { name: 'clear', kind: 'command', description: '新建一个空白编码会话' },
      { name: 'review', kind: 'command', description: '填入结构化代码审查提示词，核查当前未提交变更' },
    ];
    const skillCommands = (brain.skills || []).map((sk) => ({
      name: sk.name,
      kind: 'skill',
      description: sk.description,
      scope: sk.scope,
      sourceLabel: sk.sourceLabel,
      filePath: sk.filePath,
    }));
    return { ok: true, commands: builtinCommands, skills: skillCommands };
  }

  function removeProjectAllowlistRule(workspaceKey, pattern) {
    const key = String(workspaceKey || '').trim();
    const pat = String(pattern || '').trim();
    if (!key || !pat) return { ok: false, error: '参数不完整' };
    const cfg = loadEngineConfig();
    const map = { ...(cfg.projectCommandAllowlist || {}) };
    if (!Array.isArray(map[key])) return { ok: true, config: cfg };
    const filtered = map[key].filter((r) => r !== pat);
    if (filtered.length > 0) map[key] = filtered;
    else delete map[key];
    const saved = saveEngineConfig({ projectCommandAllowlist: map });
    return { ok: true, config: saved };
  }

  function clearProjectAllowlist(workspaceKey = '') {
    const cfg = loadEngineConfig();
    const map = { ...(cfg.projectCommandAllowlist || {}) };
    const key = String(workspaceKey || '').trim();
    if (key) delete map[key];
    else for (const k of Object.keys(map)) delete map[k];
    const saved = saveEngineConfig({ projectCommandAllowlist: map });
    return { ok: true, config: saved };
  }

  /** 会话级命令免确认白名单：查看 / 撤销单条 / 一键清空 */
  function getSessionAllowlist(sessionId) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    const ws = getWorkspaceContext();
    const key = getAllowlistKey(sess, ws);
    const cfg = loadEngineConfig();
    return {
      ok: true,
      sessionRules: Array.isArray(sess.sessionAllowlist) ? [...sess.sessionAllowlist] : [],
      projectKey: key,
      projectRules: Array.isArray((cfg.projectCommandAllowlist || {})[key]) ? [...cfg.projectCommandAllowlist[key]] : [],
    };
  }

  function removeSessionAllowlistRule(sessionId, pattern) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    const pat = String(pattern || '').trim();
    if (!pat) return { ok: false, error: '参数不完整' };
    sess.sessionAllowlist = (Array.isArray(sess.sessionAllowlist) ? sess.sessionAllowlist : []).filter((r) => r !== pat);
    writeSession(sess);
    return getSessionAllowlist(sessionId);
  }

  function clearSessionAllowlist(sessionId) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    sess.sessionAllowlist = [];
    writeSession(sess);
    return getSessionAllowlist(sessionId);
  }

  function buildSystemInstructionForApi(sess, ws, effectivePerm = 'safe', extrasMeta = {}) {
    const extras = Array.isArray(sess.extraWorkspaces) ? sess.extraWorkspaces.filter((x) => x && x !== sess.workspace) : [];
    const wsPath = sess.workspace && ws.workspacePaths ? ws.workspacePaths[sess.workspace] : '';
    const wsDesc = sess.workspace
      ? `当前会话绑定主项目：${sess.workspace}${wsPath ? `（路径：${wsPath}）` : ''}${
          extras.length ? `；附加参考项目：${extras.join(', ')}` : ''
        }。`
      : '当前会话未绑定本地项目文件夹，请作为通用研发助手进行对话解答（请勿编造本地文件修改）。';
    const modeNote =
      effectivePerm === 'read_only'
        ? '当前会话处于【仅只读模式】：你只能查阅文件、检索代码或执行只读查询来分析与设计方案，严禁修改任何文件、写入数据库或执行变更型终端命令。'
        : effectivePerm === 'turbo'
        ? '当前会话处于【自动执行模式】：你可以直接调用工具阅读与修改代码、执行构建与验证命令并推进任务闭环。'
        : '当前会话处于【每次确认模式】：你可以自由读取与检索代码，所有文件修改或终端写入命令会弹出对比卡片由用户确认后执行。';
    const parts = [
      '你是 Gemini-VibeStudio 3.0 内置的高级软件工程研发助手，全程使用简体中文回复，代码标识符、文件路径、命令行与英文专有名词保留原文。',
      wsDesc,
      modeNote,
      '调用本地工具时，必须严格使用工具声明中的准确函数名与参数名（例如读取文件用 read_files(path=...)、获取项目概况用 get_project_context()、列目录用 list_dir、搜文件用 find_files、检索内容用 grep_search、修改文件用 edit_file/write_file、执行命令用 run_command；Git 状态与日志查询直接使用 run_command，不要调用不存在的 git_status/git_log），切勿臆造未声明的函数名（如 read_file）或参数名（如 file_path）。',
      '调用 run_shell 时运行在 Windows PowerShell 5.1 下：严禁使用 &&/|| 链式符（改用 ; 与 $LASTEXITCODE）；执行多行或含引号的 Python 逻辑时，禁止使用 python -c "..." 以免 PowerShell 双引号转义破坏代码，应先用 write_file 写脚本再经 run_command 运行，或用单引号 Here-String（@\' ... \'@ | python -）；执行 .ps1 脚本时直接调用 & \'脚本路径\' 由内置流式执行器实时回显并自动处理退出宽限释放，严禁再套 Start-Process -Wait -RedirectStandardOutput（会因后台子进程继承句柄导致外层死等）；纯环境探测脚本若允许个别检测项缺失，末尾可补 ; exit 0 避免被误判为命令失败。',
      '涉及多步骤的复杂研发任务时，主动使用 update_todo 维护实时任务进度清单；遇到需求歧义、架构取舍或需要用户拍板时，优先调用 ask_question 发起交互式选择题确认。',
    ];
    if (extrasMeta && extrasMeta.routingPromptNote) {
      parts.push(extrasMeta.routingPromptNote);
    }
    if (extrasMeta && extrasMeta.brainPromptBlock) {
      parts.push(extrasMeta.brainPromptBlock);
    }
    if (readInjectWorkflowRules()) {
      parts.push(WORKFLOW_RULES_BLOCK);
    }
    return parts.join('\n\n');
  }

  function buildApiHistoryFromSession(sess) {
    const history = [];
    let lastCompactIdx = -1;
    for (const m of sess.messages) {
      if (m.role === 'system-compact' && m.summaryText) {
        lastCompactIdx = history.length;
        history.push({ role: 'user', parts: [{ text: `以下是此前已提纯继承的会话历史脉络摘要：\n\n${m.summaryText}` }] });
        history.push({ role: 'model', parts: [{ text: '已完整了解前序目标、已定约束与改动脉络，请继续指示。' }] });
      } else if (
        m.role === 'user' &&
        (m.kind === 'handoff-import' || String(m.text || '').trim().startsWith('已导入跨端交接单'))
      ) {
        lastCompactIdx = history.length;
        history.push({ role: 'user', parts: [{ text: m.text }] });
        history.push({ role: 'model', parts: [{ text: '已只读加载跨端交接单，我将先核对并汇报现状、下一条待办、文件白名单与验证命令，待您明确指令后再修改代码。' }] });
      } else if (m.role === 'user' && m.text) {
        history.push({ role: 'user', parts: [{ text: m.text }] });
      } else if (m.role === 'assistant' && m.text) {
        history.push({ role: 'model', parts: [{ text: m.text }] });
      }
    }
    // 剔除刚刚追加的最后一条用户问题（由本轮主 prompt 发送）
    if (history.length > 0 && history[history.length - 1].role === 'user') {
      history.pop();
    }
    if (history.length <= 16) return history;
    const recentStart = history.length - 16;
    if (lastCompactIdx >= 0 && lastCompactIdx < recentStart && lastCompactIdx + 1 < history.length) {
      // 固定保留最近一条提纯摘要或交接单锚点，避免后续多轮对话将其挤出上下文窗口
      return [history[lastCompactIdx], history[lastCompactIdx + 1], ...history.slice(-14)];
    }
    return history.slice(-16);
  }

  function updateSessionContextUsage(sess, { usedTokens, maxTokens, promptTokens, outputTokens, thoughtTokens }) {
    const max = Number(maxTokens) || 1048576;
    const used = Math.max(0, Number(usedTokens) || 0);
    const percent = Math.min(100, Number(((used / max) * 100).toFixed(1)));
    sess.contextUsage = {
      usedTokens: used,
      maxTokens: max,
      percent,
      promptTokens: Number(promptTokens) || sess.contextUsage.promptTokens || 0,
      outputTokens: Number(outputTokens) || sess.contextUsage.outputTokens || 0,
      thoughtTokens: Number(thoughtTokens) || sess.contextUsage.thoughtTokens || 0,
    };
  }

  async function requestUserApproval(sessionId, assistantMsg, toolItem) {
    const approvalId = createId('apr');
    toolItem.approvalId = approvalId;
    toolItem.status = 'pending-approval';

    const sess = readSession(sessionId);
    if (sess) {
      const target = sess.messages.find((m) => m.id === assistantMsg.id);
      if (target) {
        const idx = target.tools.findIndex((t) => t.id === toolItem.id);
        if (idx >= 0) target.tools[idx] = toolItem;
        else target.tools.push(toolItem);
        writeSession(sess);
        emitEvent({ type: 'session-updated', session: sess });
      }
    }

    return new Promise((resolve) => {
      pendingApprovals.set(approvalId, {
        sessionId,
        assistantMsgId: assistantMsg.id,
        toolItem,
        resolve,
      });
    });
  }

  async function resolveApproval(
    approvalId,
    { approved, createSnapshot = false, allowScope = 'once', allowPattern = '', reason = '' } = {}
  ) {
    const entry = pendingApprovals.get(approvalId);
    if (!entry) return { ok: false, error: '审批单已失效或不存在' };
    pendingApprovals.delete(approvalId);

    const ws = getWorkspaceContext();
    const sessSnapshot = readSession(entry.sessionId);
    const targetWs = (sessSnapshot && sessSnapshot.workspace) || ws.primaryWorkspace || '';
    if (approved && createSnapshot && backendManager && targetWs) {
      try {
        await backendManager.dashboardRequest('POST', '/api/checkpoints/create', {
          workspace: targetWs,
          message: `修改前自动备份 · ${entry.toolItem.title}`,
        });
      } catch {
        // 无未提交修改或非 Git 仓库不阻断放行
      }
    }

    const cleanPattern = String(allowPattern || '').trim();
    if (approved && cleanPattern) {
      if (allowScope === 'session') {
        entry.toolItem.autoApprovedRule = cleanPattern;
      } else if (allowScope === 'project') {
        entry.toolItem.autoApprovedRule = cleanPattern;
        const cfg = loadEngineConfig();
        const wsKey = getAllowlistKey(sessSnapshot, ws);
        const map = { ...(cfg.projectCommandAllowlist || {}) };
        const prev = Array.isArray(map[wsKey]) ? map[wsKey] : [];
        map[wsKey] = Array.from(new Set([...prev, cleanPattern]));
        saveEngineConfig({ projectCommandAllowlist: map });
      }
    }

    entry.toolItem.status = approved ? 'running' : 'denied';
    if (!approved && reason) entry.toolItem.errorText = reason;

    const sess = readSession(entry.sessionId);
    if (sess) {
      if (approved && cleanPattern && allowScope === 'session') {
        const prevSess = Array.isArray(sess.sessionAllowlist) ? sess.sessionAllowlist : [];
        sess.sessionAllowlist = Array.from(new Set([...prevSess, cleanPattern]));
      }
      const target = sess.messages.find((m) => m.id === entry.assistantMsgId);
      if (target) {
        const idx = target.tools.findIndex((t) => t.id === entry.toolItem.id);
        if (idx >= 0) target.tools[idx] = entry.toolItem;
      }
      writeSession(sess);
      emitEvent({ type: 'session-updated', session: sess });
    }

    entry.resolve(Boolean(approved));
    return { ok: true };
  }

  async function answerQuestion(questionId, { answers = [], cancelled = false } = {}) {
    const entry = pendingQuestions.get(questionId);
    if (!entry) return { ok: false, error: '提问卡片已失效或已作答' };
    pendingQuestions.delete(questionId);

    const normalizedAnswers = Array.isArray(answers)
      ? answers.map((a) => ({
          question: String((a && a.question) || ''),
          selected: Array.isArray(a && a.selected) ? a.selected.map((s) => String(s)).filter(Boolean) : [],
          customText: String((a && a.customText) || '').trim(),
        }))
      : [];

    entry.questionItem.status = cancelled ? 'cancelled' : 'answered';
    entry.questionItem.answers = normalizedAnswers;
    entry.questionItem.answeredAt = new Date().toISOString();

    const sess = readSession(entry.sessionId);
    if (sess) {
      const target = sess.messages.find((m) => m.id === entry.assistantMsgId);
      if (target && Array.isArray(target.questions)) {
        const idx = target.questions.findIndex((q) => q && q.id === entry.questionItem.id);
        if (idx >= 0) target.questions[idx] = entry.questionItem;
        writeSession(sess);
        emitEvent({ type: 'session-updated', session: sess });
      }
    }

    entry.resolve({ cancelled: Boolean(cancelled), answers: normalizedAnswers });
    return { ok: true };
  }

  /** 快照目录总量上限：超限时按修改时间从旧到新删除 .bak，腾出本次快照空间 */
  function pruneSnapshotDir(snapDir, incomingBytes = 0) {
    try {
      const files = fs
        .readdirSync(snapDir)
        .filter((n) => n.endsWith('.bak'))
        .map((n) => {
          const fp = path.join(snapDir, n);
          const st = fs.statSync(fp);
          return { fp, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => a.mtime - b.mtime);
      let total = files.reduce((s, f) => s + f.size, 0) + incomingBytes;
      for (const f of files) {
        if (total <= SNAPSHOT_DIR_MAX_BYTES) break;
        try {
          fs.rmSync(f.fp, { force: true });
          total -= f.size;
        } catch {
          // 忽略单个删除失败
        }
      }
    } catch {
      // 裁剪失败不影响主流程
    }
  }

  function capturePreEditSnapshot(sessionId, toolItem, ws, sess) {
    const shortName = String((toolItem && toolItem.title) || '').split('.').pop();
    if (shortName !== 'edit_file' && shortName !== 'write_file') return null;
    const args = (toolItem && toolItem.args) || {};
    const targetPath = args.path || args.file_path || '';
    const resolved = resolveSafeWorkspaceFile(
      targetPath,
      args.workspace,
      (ws && ws.workspacePaths) || {},
      (sess && sess.workspace) || (ws && ws.primaryWorkspace) || ''
    );
    if (!resolved || resolved.blocked) return null;
    try {
      if (!fs.existsSync(resolved.absPath)) {
        return {
          existedBefore: false,
          targetPath,
          workspaceAlias: resolved.alias,
          displayPath: resolved.displayPath,
          backupPath: '',
        };
      }
      const stat = fs.statSync(resolved.absPath);
      if (!stat.isFile()) return null;
      if (stat.size > SNAPSHOT_MAX_FILE_BYTES) {
        // 超过上限不留存快照：标记原因，回滚时回退到 Git 单文件兜底，失败时给出明确说明
        return {
          existedBefore: true,
          targetPath,
          workspaceAlias: resolved.alias,
          displayPath: resolved.displayPath,
          backupPath: '',
          skippedReason: `文件超过 ${Math.round(SNAPSHOT_MAX_FILE_BYTES / 1048576)}MB，未留存修改前快照`,
        };
      }
      const snapDir = path.join(getSessionDir(sessionId), 'rollback-snapshots');
      fs.mkdirSync(snapDir, { recursive: true });
      pruneSnapshotDir(snapDir, stat.size);
      const safeId = String(toolItem.id || createId('snap')).replace(/[^a-zA-Z0-9_-]/g, '_');
      const backupPath = path.join(snapDir, `${safeId}.bak`);
      fs.copyFileSync(resolved.absPath, backupPath);
      return {
        existedBefore: true,
        targetPath,
        workspaceAlias: resolved.alias,
        displayPath: resolved.displayPath,
        backupPath,
      };
    } catch {
      return null;
    }
  }

  /** 解析某个写文件步骤对应的绝对路径（用于判断多步修改是否指向同一文件） */
  function resolveToolAbsPath(t, sess, ws) {
    const args = (t && t.args) || {};
    const targetPath =
      (t && t.rollbackSnapshot && t.rollbackSnapshot.targetPath) || args.path || args.file_path || '';
    const alias =
      (t && t.rollbackSnapshot && t.rollbackSnapshot.workspaceAlias) ||
      args.workspace ||
      (sess && sess.workspace) ||
      (ws && ws.primaryWorkspace) ||
      '';
    const r = resolveSafeWorkspaceFile(
      targetPath,
      alias,
      (ws && ws.workspacePaths) || {},
      (sess && sess.workspace) || (ws && ws.primaryWorkspace) || ''
    );
    if (!r || r.blocked || !r.absPath) return '';
    return process.platform === 'win32' ? r.absPath.toLowerCase() : r.absPath;
  }

  function rollbackToolFile(sessionId, toolId, { force = false } = {}) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    let targetTool = null;
    for (const m of sess.messages || []) {
      const found = (m && Array.isArray(m.tools) ? m.tools : []).find((t) => t && t.id === toolId);
      if (found) {
        targetTool = found;
        break;
      }
    }
    if (!targetTool) return { ok: false, error: '未找到对应的修改记录' };
    if (targetTool.rolledBack) return { ok: false, error: '该步骤已完成过回滚' };

    const ws = getWorkspaceContext();

    // 同一文件在本步之后若还有未回滚的写入，回滚本步会把这些后续修改一并撤销：先确认，确认后标记为"已被覆盖"
    const laterTools = [];
    {
      const myAbs = resolveToolAbsPath(targetTool, sess, ws);
      let passed = false;
      for (const m of sess.messages || []) {
        for (const t of m && Array.isArray(m.tools) ? m.tools : []) {
          if (!t) continue;
          if (t === targetTool || t.id === targetTool.id) {
            passed = true;
            continue;
          }
          if (!passed || t.rolledBack || t.status !== 'done') continue;
          const sn = String(t.title || '').split('.').pop();
          if (sn !== 'edit_file' && sn !== 'write_file') continue;
          if (myAbs && resolveToolAbsPath(t, sess, ws) === myAbs) laterTools.push(t);
        }
      }
    }
    if (laterTools.length > 0 && !force) {
      return {
        ok: false,
        code: 'LATER_EDITS',
        laterCount: laterTools.length,
        error: `该文件在本步之后还有 ${laterTools.length} 步未回滚的修改。回滚本步会让文件恢复到「本步修改之前」的状态，这些后续修改也会一并撤销，确定继续吗？`,
      };
    }
    const args = targetTool.args || {};
    const targetPath =
      (targetTool.rollbackSnapshot && targetTool.rollbackSnapshot.targetPath) ||
      args.path ||
      args.file_path ||
      (targetTool.preview && targetTool.preview.displayPath) ||
      '';
    const wsAlias =
      (targetTool.rollbackSnapshot && targetTool.rollbackSnapshot.workspaceAlias) ||
      args.workspace ||
      sess.workspace ||
      ws.primaryWorkspace ||
      '';

    const res = rollbackWorkspaceFile({
      targetPath,
      workspaceAlias: wsAlias,
      workspacePaths: ws.workspacePaths || {},
      primaryWorkspace: sess.workspace || ws.primaryWorkspace || '',
      snapshotInfo: targetTool.rollbackSnapshot || null,
    });
    if (!res.ok) return res;

    targetTool.rolledBack = true;
    targetTool.rollbackMode = res.mode || '';
    for (const t of laterTools) {
      t.rolledBack = true;
      t.rollbackMode = 'superseded';
    }
    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    return { ...res, session: sess };
  }

  function abortRunningTool(sessionId, toolId) {
    const entry = activeCommandControllers.get(toolId);
    if (!entry || (sessionId && entry.sessionId && entry.sessionId !== sessionId)) {
      return { ok: false, error: '未找到正在执行的命令任务' };
    }
    try {
      entry.abortController.abort();
      return { ok: true, sessionId, toolId };
    } catch (err) {
      return { ok: false, error: err.message || '中止失败' };
    }
  }

  function detachRunningTool(sessionId, toolId) {
    const entry = activeCommandControllers.get(toolId);
    if (!entry || (sessionId && entry.sessionId && entry.sessionId !== sessionId)) {
      return { ok: false, error: '未找到正在执行的命令任务' };
    }
    try {
      entry.detachController.abort();
      return { ok: true, sessionId, toolId };
    } catch (err) {
      return { ok: false, error: err.message || '转后台失败' };
    }
  }

  function cancelQueuedTurn(sessionId, queueId) {
    const list = queuedTurns.get(sessionId);
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, error: '待发队列为空', queue: [] };
    }
    const idx = list.findIndex((it) => it && it.id === queueId);
    if (idx < 0) {
      return { ok: false, error: '未找到对应的待发指令', queue: getQueuedTurns(sessionId) };
    }
    const [removed] = list.splice(idx, 1);
    if (list.length === 0) queuedTurns.delete(sessionId);
    else queuedTurns.set(sessionId, list);
    emitQueueUpdated(sessionId);
    return { ok: true, removed, queue: getQueuedTurns(sessionId) };
  }

  function interruptAndSendQueuedTurn(sessionId, queueId = '') {
    const list = queuedTurns.get(sessionId);
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, error: '待发队列为空', queue: [] };
    }
    let idx = queueId ? list.findIndex((it) => it && it.id === queueId) : 0;
    if (idx < 0) idx = 0;
    if (idx > 0) {
      const [picked] = list.splice(idx, 1);
      list.unshift(picked);
      queuedTurns.set(sessionId, list);
    }
    const activeRun = activeRuns.get(sessionId);
    if (activeRun) {
      activeRun.interruptedForQueue = true;
      stopTurn(sessionId, { keepQueue: true });
      emitQueueUpdated(sessionId);
      return { ok: true, interrupted: true, queue: getQueuedTurns(sessionId) };
    }
    const nextItem = list.shift();
    if (list.length === 0) queuedTurns.delete(sessionId);
    else queuedTurns.set(sessionId, list);
    emitQueueUpdated(sessionId);
    setImmediate(() => {
      sendTurn(sessionId, {
        text: nextItem.text,
        attachments: nextItem.attachments,
      }).catch(() => {});
    });
    return { ok: true, interrupted: false, queue: getQueuedTurns(sessionId) };
  }

  async function sendTurn(sessionId, { text = '', attachments = [], isRetryEnvelope = false, interrupt = false } = {}) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };

    const cleanText = String(text || '').trim();
    const cleanAtts = Array.isArray(attachments) ? attachments : [];
    if (!cleanText && cleanAtts.length === 0) {
      return { ok: false, error: '请输入指令或附加文件' };
    }

    const parsedModelMeta = parseCompatModelId(sess.model);
    sess.engine = parsedModelMeta.isCompat ? 'openai-compat' : 'api';

    const quotaBefore = getQuotaSummary();
    if (sess.engine === 'api' && quotaBefore.apiHardBlocked) {
      return {
        ok: false,
        code: 'BUDGET_BLOCKED',
        error: `本月 Gemini API 预算估算已达上限 ($${quotaBefore.apiMonthUsd}/$${quotaBefore.apiMonthBudgetUsd})，可在「设置 → 账号与模型」调整预算。`,
      };
    }

    if (activeRuns.has(sessionId)) {
      if (isRetryEnvelope) {
        return { ok: false, error: '当前会话正在生成中，请先停止' };
      }
      const list = queuedTurns.get(sessionId) || [];
      if (list.length >= 10) {
        return { ok: false, error: '当前会话待发队列已满（最多 10 条），请稍候或先清理队列' };
      }
      const queueItem = {
        id: createId('q'),
        text: cleanText,
        attachments: cleanAtts,
        createdAt: new Date().toISOString(),
      };
      if (interrupt) {
        list.unshift(queueItem);
        queuedTurns.set(sessionId, list);
        const curRun = activeRuns.get(sessionId);
        if (curRun) curRun.interruptedForQueue = true;
        stopTurn(sessionId, { keepQueue: true });
      } else {
        list.push(queueItem);
        queuedTurns.set(sessionId, list);
      }
      emitQueueUpdated(sessionId);
      return {
        ok: true,
        queued: true,
        interrupted: Boolean(interrupt),
        queueItem,
        queue: getQueuedTurns(sessionId),
      };
    }

    const cfg = loadEngineConfig();
    const ws = getWorkspaceContext();
    const effectivePerm = ['read_only', 'safe', 'turbo'].includes(sess.permissionMode)
      ? sess.permissionMode
      : (['read_only', 'safe', 'turbo'].includes(cfg.defaultPermissionMode) ? cfg.defaultPermissionMode : (ws.policyMode || 'safe'));

    // 首轮根据用户第一条提问自动生成简洁标题
    const isFirstUserMsg = !sess.messages.some((m) => m.role === 'user');
    if (isFirstUserMsg && cleanText) {
      sess.title = cleanText.replace(/\s+/g, ' ').slice(0, 32);
    }

    if (!isRetryEnvelope) {
      sess.messages.push({
        id: createId('msg'),
        role: 'user',
        text: cleanText,
        attachments: Array.isArray(attachments) ? attachments : [],
        createdAt: new Date().toISOString(),
      });
    }

    const assistantMsg = {
      id: createId('msg'),
      role: 'assistant',
      engine: sess.engine,
      model: sess.model,
      mode: sess.mode,
      thinkingLevel: sess.thinkingLevel,
      thoughtText: '',
      thoughtStartedAt: 0,
      thoughtDurationMs: 0,
      text: '',
      tools: [],
      questions: [],
      blocks: [],
      status: 'streaming',
      createdAt: new Date().toISOString(),
    };
    const abortController = new AbortController();
    const runMeta = {
      abortController,
      engine: sess.engine,
      interruptedForQueue: false,
      userHardStopped: false,
    };
    activeRuns.set(sessionId, runMeta);
    sess.messages.push(assistantMsg);
    sess.lastInterruptedTurn = { text: cleanText, attachments: Array.isArray(attachments) ? attachments : [] };
    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });

    const appendThoughtChunk = (delta) => {
      const txt = String(delta || '');
      if (!txt) return;
      if (!assistantMsg.thoughtStartedAt) assistantMsg.thoughtStartedAt = Date.now();
      assistantMsg.thoughtText += txt;
      assistantMsg.thoughtDurationMs = Date.now() - assistantMsg.thoughtStartedAt;
      const lastBlk = assistantMsg.blocks[assistantMsg.blocks.length - 1];
      if (lastBlk && lastBlk.type === 'thought') {
        lastBlk.text += txt;
        lastBlk.durationMs = assistantMsg.thoughtDurationMs;
      } else {
        assistantMsg.blocks.push({
          id: createId('blk'),
          type: 'thought',
          text: txt,
          startedAt: assistantMsg.thoughtStartedAt,
          durationMs: assistantMsg.thoughtDurationMs,
        });
      }
    };

    const appendTextChunk = (delta) => {
      const txt = String(delta || '');
      if (!txt) return;
      assistantMsg.text += txt;
      const lastBlk = assistantMsg.blocks[assistantMsg.blocks.length - 1];
      if (lastBlk && lastBlk.type === 'text') {
        lastBlk.text += txt;
      } else {
        assistantMsg.blocks.push({
          id: createId('blk'),
          type: 'text',
          text: txt,
        });
      }
    };

    const pushToolBlock = (toolItem) => {
      assistantMsg.tools.push(toolItem);
      assistantMsg.blocks.push({
        id: createId('blk'),
        type: 'tool',
        toolId: toolItem.id,
      });
    };

    const upsertTodoBlock = (todoState) => {
      const existing = [...assistantMsg.blocks].reverse().find((b) => b && b.type === 'todo');
      if (existing) {
        existing.title = todoState.title;
        existing.items = todoState.items;
      } else {
        assistantMsg.blocks.push({
          id: createId('blk'),
          type: 'todo',
          title: todoState.title,
          items: todoState.items,
        });
      }
    };

    const pushQuestionBlock = (questionItem) => {
      assistantMsg.questions.push(questionItem);
      assistantMsg.blocks.push({
        id: createId('blk'),
        type: 'question',
        questionId: questionItem.id,
      });
    };

    let flushTimer = null;
    const scheduleFlush = () => {
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        const cur = readSession(sessionId);
        if (!cur) return;
        const idx = cur.messages.findIndex((m) => m.id === assistantMsg.id);
        if (idx >= 0) {
          cur.messages[idx] = { ...assistantMsg };
          writeSession(cur);
          emitEvent({ type: 'session-stream', sessionId, message: assistantMsg, contextUsage: cur.contextUsage });
        }
      }, 80);
    };

    try {
      sess.needsCrossEngineEnvelope = false;
      const isCompatEngine = sess.engine === 'openai-compat' && parsedModelMeta.isCompat;
      let apiKey = '';
      let compatTarget = null;
      if (isCompatEngine) {
        if (!openaiCompatEngine || typeof openaiCompatEngine.runTurn !== 'function') {
          throw new Error('OpenAI 兼容协议引擎尚未初始化');
        }
        compatTarget = resolveCompatTarget(cfg, sess.model);
      } else {
        apiKey = secretStore ? secretStore.getGeminiApiKeyInternal() : '';
        if (!apiKey) {
          throw new Error('尚未配置 GEMINI_API_KEY（或切换已配置的兼容 OpenAI 渠道模型），请前往「设置 → 账号与模型」完成配置。');
        }
      }
      const allMcpTools = mcpClient ? await mcpClient.listTools().catch(() => []) : [];
      const primaryWsPath = (sess.workspace && ws.workspacePaths ? ws.workspacePaths[sess.workspace] : '') || '';
      const brainScan = scanWorkspaceBrain({
        workspacePath: primaryWsPath,
        brainConfig: cfg.brainConfig,
      });
      const brainPromptBlock = formatBrainPromptBlock(brainScan);
      const slashResolved = resolveSlashSkillPrompt(cleanText, brainScan.skills);
      // @ 文件引用：发送前预读内容并消歧路径（主工作区相对路径 + 已挂载参考工作区 @别名/路径）
      const atRoots = [];
      if (sess.workspace && ws.workspacePaths && ws.workspacePaths[sess.workspace]) {
        atRoots.push({ alias: sess.workspace, root: ws.workspacePaths[sess.workspace], primary: true });
      }
      for (const exAlias of Array.isArray(sess.extraWorkspaces) ? sess.extraWorkspaces : []) {
        if (ws.workspacePaths && ws.workspacePaths[exAlias]) {
          atRoots.push({ alias: exAlias, root: ws.workspacePaths[exAlias], primary: false });
        }
      }
      const atExpanded = expandAtReferences(slashResolved.augmentedPrompt || cleanText, atRoots);
      const apiPromptText = atExpanded.text || cleanText;
      const apiPromptWithRefs = atExpanded.block ? `${apiPromptText}\n\n${atExpanded.block}` : apiPromptText;
      const hasSkills = Array.isArray(brainScan.skills) && brainScan.skills.length > 0;

      const turnMode = effectivePerm === 'read_only' ? 'plan' : 'code';
      let currentRouted = buildRoutedToolSet({
        allTools: allMcpTools,
        activeGroups: Array.isArray(sess.activeToolGroups) ? sess.activeToolGroups : [],
        promptText: apiPromptText,
        mode: turnMode,
        hasSkills,
      });
      if (Array.isArray(currentRouted.resolvedGroups)) {
        sess.activeToolGroups = currentRouted.resolvedGroups.filter((g) => g !== 'core');
      }

      const historyContents = buildApiHistoryFromSession(sess);
      const systemInstruction = buildSystemInstructionForApi(sess, ws, effectivePerm, {
        brainPromptBlock,
        routingPromptNote: currentRouted.routingPromptNote,
      });
      const sharedOnEvent = (ev) => {
        if (ev.type === 'thought') {
          appendThoughtChunk(ev.text || '');
          scheduleFlush();
        } else if (ev.type === 'text') {
          appendTextChunk(ev.text || '');
          scheduleFlush();
        } else if (ev.type === 'context-usage') {
          const cur = readSession(sessionId) || sess;
          updateSessionContextUsage(cur, { usedTokens: ev.usedTokens, maxTokens: ev.maxTokens });
          sess.contextUsage = cur.contextUsage;
          writeSession(cur);
          scheduleFlush();
        }
      };
      const executeEngineTurn = isCompatEngine
        ? (sharedCallbacks) =>
            openaiCompatEngine.runTurn({
              baseUrl: compatTarget.baseUrl,
              apiKey: compatTarget.apiKey,
              model: compatTarget.modelId,
              thinkingLevel: sess.thinkingLevel,
              supportsReasoningEffort: compatTarget.supportsReasoningEffort,
              mode: turnMode,
              systemInstruction,
              historyContents,
              promptText: apiPromptWithRefs,
              attachments,
              mcpTools: currentRouted.selectedTools,
              proxyUrl: cfg.proxyUrl,
              useProxy: compatTarget.useProxy,
              contextLimit: compatTarget.contextLimit,
              maxToolRounds: cfg.maxToolRounds,
              signal: abortController.signal,
              ...sharedCallbacks,
            })
        : (sharedCallbacks) =>
            apiEngine.runTurn({
              apiKey,
              model: sess.model,
              thinkingLevel: sess.thinkingLevel,
              mode: turnMode,
              systemInstruction,
              historyContents,
              promptText: apiPromptWithRefs,
              attachments,
              mcpTools: currentRouted.selectedTools,
              proxyUrl: cfg.proxyUrl,
              maxToolRounds: cfg.maxToolRounds,
              signal: abortController.signal,
              ...sharedCallbacks,
            });
      const turnRes = await executeEngineTurn({
        onEvent: sharedOnEvent,
        onExecuteTool: async ({ callId, toolName, args }) => {
            if (toolName === 'update_todo') {
              const rawItems = Array.isArray(args && args.items) ? args.items : [];
              const validStatus = new Set(['pending', 'in_progress', 'done', 'skipped']);
              const cleanItems = rawItems
                .slice(0, 20)
                .map((it, idx) => ({
                  id: String((it && it.id) || `t_${idx + 1}`),
                  content: String((it && it.content) || '').trim(),
                  status: validStatus.has(String((it && it.status) || '')) ? String(it.status) : 'pending',
                }))
                .filter((it) => it.content);
              const nextTodo = {
                title: String((args && args.title) || '当前任务进度').trim() || '当前任务进度',
                items: cleanItems,
                updatedAt: new Date().toISOString(),
              };
              sess.todoState = nextTodo;
              const curSess = readSession(sessionId);
              if (curSess) {
                curSess.todoState = nextTodo;
                writeSession(curSess);
              }
              upsertTodoBlock(nextTodo);

              const doneCnt = cleanItems.filter((i) => i.status === 'done').length;
              const toolItem = {
                id: callId || createId('tool'),
                title: 'update_todo',
                args: args || {},
                kind: 'read',
                status: 'done',
                preview: null,
                outputPreview: `任务清单已更新：已完成 ${doneCnt}/${cleanItems.length} 项`,
              };
              pushToolBlock(toolItem);
              const curEmit = readSession(sessionId) || sess;
              const mIdx = curEmit.messages.findIndex((m) => m.id === assistantMsg.id);
              if (mIdx >= 0) curEmit.messages[mIdx] = { ...assistantMsg };
              curEmit.todoState = nextTodo;
              writeSession(curEmit);
              emitEvent({ type: 'session-updated', session: curEmit });
              return { ok: true, text: `任务清单已更新（已完成 ${doneCnt}/${cleanItems.length} 项）` };
            }

            if (toolName === 'ask_question') {
              const rawQs = Array.isArray(args && args.questions) ? args.questions : [];
              const cleanQs = rawQs
                .slice(0, 4)
                .map((q, idx) => ({
                  id: `q_${idx + 1}`,
                  question: String((q && q.question) || '').trim(),
                  options: Array.isArray(q && q.options)
                    ? q.options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 8)
                    : [],
                  multiSelect: Boolean(q && q.multiSelect),
                  allowCustom: q && typeof q.allowCustom === 'boolean' ? q.allowCustom : true,
                }))
                .filter((q) => q.question && q.options.length > 0);

              if (cleanQs.length === 0) {
                return { ok: false, text: 'ask_question 参数缺失：至少需要包含 1 个带选项的问题' };
              }

              const questionId = createId('ask');
              const questionItem = {
                id: questionId,
                title: String((args && args.title) || '需要你确认以下问题').trim(),
                questions: cleanQs,
                status: 'pending',
                answers: [],
                createdAt: new Date().toISOString(),
              };
              pushQuestionBlock(questionItem);

              const curBeforeAsk = readSession(sessionId) || sess;
              const mIdx = curBeforeAsk.messages.findIndex((m) => m.id === assistantMsg.id);
              if (mIdx >= 0) curBeforeAsk.messages[mIdx] = { ...assistantMsg };
              writeSession(curBeforeAsk);
              emitEvent({ type: 'session-updated', session: curBeforeAsk });

              const askRes = await new Promise((resolve) => {
                const onAbortAsk = () => {
                  if (!pendingQuestions.has(questionId)) return;
                  pendingQuestions.delete(questionId);
                  questionItem.status = 'cancelled';
                  resolve({ cancelled: true, answers: [] });
                };
                if (abortController.signal.aborted) {
                  questionItem.status = 'cancelled';
                  resolve({ cancelled: true, answers: [] });
                  return;
                }
                abortController.signal.addEventListener('abort', onAbortAsk, { once: true });
                pendingQuestions.set(questionId, {
                  sessionId,
                  assistantMsgId: assistantMsg.id,
                  questionItem,
                  resolve: (payload) => {
                    abortController.signal.removeEventListener('abort', onAbortAsk);
                    resolve(payload);
                  },
                });
              });

              if (askRes && askRes.cancelled) {
                return { ok: false, text: '用户取消或跳过了本次选择提问，请根据已有上下文继续处理或向用户说明。' };
              }
              const ansLines = (askRes.answers || []).map((a, idx) => {
                const picks = a.selected && a.selected.length ? a.selected.join('、') : '未勾选选项';
                const extra = a.customText ? `（补充说明：${a.customText}）` : '';
                return `${idx + 1}. ${a.question} -> 用户选择：${picks}${extra}`;
              });
              return {
                ok: true,
                text: `用户已确认以下选择：\n${ansLines.join('\n')}`,
              };
            }

            if (toolName === 'read_skill') {
              const skillName = String((args && args.name) || '').trim();
              const toolItem = {
                id: callId || createId('tool'),
                title: 'read_skill',
                args: args || {},
                kind: 'read',
                status: 'running',
                preview: null,
              };
              pushToolBlock(toolItem);
              scheduleFlush();
              const skill = findSkillByName(brainScan.skills, skillName);
              if (!skill) {
                toolItem.status = 'error';
                toolItem.outputPreview = `未找到技能：${skillName || '(空)'}，可用技能：${(brainScan.skills || []).slice(0, 30).map((s) => s.name).join(', ')}`;
                scheduleFlush();
                return { ok: false, text: toolItem.outputPreview };
              }
              const body = readSkillContent(skill, 30000);
              if (!body.ok) {
                toolItem.status = 'error';
                toolItem.outputPreview = `技能说明读取失败：${body.error}`;
                scheduleFlush();
                return { ok: false, text: toolItem.outputPreview };
              }
              toolItem.status = 'done';
              toolItem.outputPreview = `已读取技能 /${skill.name}（${body.content.length} 字符${body.truncated ? '，已截断' : ''}）`;
              scheduleFlush();
              return {
                ok: true,
                text: `<skill name="${skill.name}" path="${skill.filePath}">\n${body.content}\n</skill>${body.truncated ? '\n（内容过长已截断）' : ''}`,
              };
            }

            if (toolName === 'load_tool_group') {
              const targetGroup = String((args && args.group) || '').trim().toLowerCase();
              const toolItem = {
                id: callId || createId('tool'),
                title: 'load_tool_group',
                args: args || {},
                kind: 'read',
                status: 'running',
                preview: null,
              };
              pushToolBlock(toolItem);
              scheduleFlush();

              if (!targetGroup || !TOOL_GROUPS[targetGroup]) {
                toolItem.status = 'error';
                toolItem.outputPreview = `未知工具组: ${targetGroup || '(空)'}`;
                scheduleFlush();
                return { ok: false, text: toolItem.outputPreview };
              }

              const nextGroups = Array.from(new Set([...(sess.activeToolGroups || []), targetGroup]));
              sess.activeToolGroups = nextGroups;
              const curSess = readSession(sessionId);
              if (curSess) {
                curSess.activeToolGroups = nextGroups;
                writeSession(curSess);
              }
              currentRouted = buildRoutedToolSet({
                allTools: allMcpTools,
                activeGroups: nextGroups,
                promptText: apiPromptText,
                mode: turnMode,
                hasSkills,
              });
              const unlockedNames = currentRouted.selectedTools
                .filter((t) => t && t.name !== 'load_tool_group')
                .map((t) => t.name);
              const groupLabel = TOOL_GROUPS[targetGroup].label || targetGroup;
              const outText = `已激活「${groupLabel} (${targetGroup})」工具组，当前共可用 ${unlockedNames.length} 个工具：${unlockedNames.join(', ')}`;
              toolItem.status = 'done';
              toolItem.outputPreview = outText.slice(0, 1600);
              scheduleFlush();
              return {
                ok: true,
                text: outText,
                updatedTools: currentRouted.selectedTools,
              };
            }

            const risk =
              mcpClient && typeof mcpClient.classifyToolRisk === 'function'
                ? mcpClient.classifyToolRisk(toolName, args)
                : classifyToolRisk(toolName, args);
            const preview = buildToolCallDiffPreview({
              toolName,
              args,
              workspacePaths: ws.workspacePaths || {},
              primaryWorkspace: sess.workspace || ws.primaryWorkspace || '',
            });
            const shortTool = String(toolName || '').split('.').pop();
            const isCmdTool = shortTool === 'run_command' || shortTool === 'run_shell';
            const rawCmdText = isCmdTool ? String((args && (args.command || args.script)) || '').trim() : '';

            const toolItem = {
              id: callId || createId('tool'),
              title: toolName,
              args,
              kind: risk,
              status: 'running',
              preview,
              allowSuggestion: isCmdTool && rawCmdText ? suggestAllowPattern(rawCmdText) : null,
            };
            pushToolBlock(toolItem);
            scheduleFlush();

            if (effectivePerm === 'read_only' && risk !== 'read') {
              toolItem.status = 'denied';
              toolItem.outputPreview = '当前会话为「仅只读」模式，已阻止写入或修改操作';
              scheduleFlush();
              return {
                ok: false,
                text: '当前会话处于「仅只读」模式，严禁修改文件、写入数据库或执行变更型命令。请仅根据已查阅信息输出分析结论，或告知用户可在发送按钮旁将权限切为「每次确认」。',
              };
            }

            if (risk === 'write' && effectivePerm !== 'turbo') {
              let matchedRule = '';
              if (isCmdTool && rawCmdText) {
                const latestSess = readSession(sessionId) || sess;
                const latestCfg = loadEngineConfig();
                const wsKey = getAllowlistKey(latestSess, ws);
                const combinedRules = [
                  ...(Array.isArray(latestSess.sessionAllowlist) ? latestSess.sessionAllowlist : []),
                  ...(Array.isArray(latestCfg.projectCommandAllowlist && latestCfg.projectCommandAllowlist[wsKey])
                    ? latestCfg.projectCommandAllowlist[wsKey]
                    : []),
                ];
                matchedRule = matchCommandAllowlist(rawCmdText, combinedRules);
              }
              if (matchedRule) {
                toolItem.autoApprovedRule = matchedRule;
              } else {
                const allowed = await requestUserApproval(sessionId, assistantMsg, toolItem);
                if (!allowed) {
                  return { ok: false, text: '用户拒绝执行该操作' };
                }
              }
            }

            try {
              if (shortTool === 'edit_file' || shortTool === 'write_file') {
                toolItem.rollbackSnapshot = capturePreEditSnapshot(sessionId, toolItem, ws, sess);
              }
              const targetWsAlias = (args && args.workspace) || sess.workspace || ws.primaryWorkspace || '';
              const canStreamLocally = Boolean(
                isCmdTool &&
                  streamCommandRunner &&
                  typeof streamCommandRunner.execute === 'function' &&
                  targetWsAlias &&
                  ws.workspacePaths &&
                  ws.workspacePaths[targetWsAlias]
              );

              if (canStreamLocally) {
                const cmdAbort = new AbortController();
                const cmdDetach = new AbortController();
                const onParentAbort = () => cmdAbort.abort();
                abortController.signal.addEventListener('abort', onParentAbort, { once: true });
                activeCommandControllers.set(toolItem.id, {
                  sessionId,
                  abortController: cmdAbort,
                  detachController: cmdDetach,
                });
                toolItem.streaming = true;
                toolItem.canAbort = true;
                toolItem.canDetach = true;
                toolItem.streamLog = '';
                scheduleFlush();

                try {
                  const res = await streamCommandRunner.execute({
                    toolName: shortTool,
                    args,
                    workspacePaths: ws.workspacePaths || {},
                    primaryWorkspace: sess.workspace || ws.primaryWorkspace || '',
                    signal: cmdAbort.signal,
                    detachSignal: cmdDetach.signal,
                    onChunk: (chunk) => {
                      const cleanChunk = sanitizeResultText(String(chunk || ''));
                      if (!cleanChunk) return;
                      toolItem.streamLog = `${toolItem.streamLog || ''}${cleanChunk}`;
                      if (toolItem.streamLog.length > 12000) {
                        toolItem.streamLog = toolItem.streamLog.slice(-12000);
                      }
                      scheduleFlush();
                    },
                  });
                  toolItem.streaming = false;
                  toolItem.canAbort = false;
                  toolItem.canDetach = false;
                  toolItem.detached = Boolean(res.detached);
                  toolItem.pipeInherited = Boolean(res.pipeInherited);
                  toolItem.status = res.aborted ? 'denied' : res.ok ? 'done' : 'error';
                  const finalText = sanitizeResultText(String(res.text || ''));
                  toolItem.outputPreview = finalText.slice(0, 2400);
                  scheduleFlush();
                  return { ok: Boolean(res.ok), text: finalText, images: [] };
                } finally {
                  activeCommandControllers.delete(toolItem.id);
                  abortController.signal.removeEventListener('abort', onParentAbort);
                }
              }

              if (!mcpClient || typeof mcpClient.callTool !== 'function') {
                throw new Error('本地 MCP 工具服务尚未就绪');
              }
              const res = await mcpClient.callTool(toolName, args);
              toolItem.status = res.ok ? 'done' : 'error';
              toolItem.outputPreview = sanitizeResultText(String(res.text || '')).slice(0, 1600);
              const imgs = Array.isArray(res.images) ? res.images.filter((im) => im && im.data) : [];
              if (imgs.length > 0) {
                toolItem.images = saveToolImages(sessionId, toolItem.id, imgs);
              }
              scheduleFlush();
              return {
                ok: Boolean(res.ok),
                text: sanitizeResultText(String(res.text || '')),
                images: imgs,
              };
            } catch (err) {
              toolItem.streaming = false;
              toolItem.canAbort = false;
              toolItem.canDetach = false;
              toolItem.status = 'error';
              toolItem.outputPreview = err.message || '执行异常';
              scheduleFlush();
              return { ok: false, text: err.message || '执行异常' };
            }
          },
        });

      const u = (turnRes && turnRes.usage) || {};
      const contextLimit = compatTarget ? compatTarget.contextLimit : 1048576;
      updateSessionContextUsage(sess, {
        usedTokens: u.latestContextTokens || sess.contextUsage.usedTokens,
        maxTokens: contextLimit,
        promptTokens: u.promptTokenCount,
        outputTokens: u.candidatesTokenCount,
        thoughtTokens: u.thoughtsTokenCount,
      });
      if (isCompatEngine) {
        recordCompatUsage(u);
      } else {
        recordApiUsage(u, turnRes ? turnRes.estimatedUsd : 0);
      }

      const hasFinalText = Boolean(String(assistantMsg.text || '').trim());
      const finishReason = String((turnRes && turnRes.finishReason) || '').toUpperCase();
      const finishMessage = String((turnRes && turnRes.finishMessage) || '').trim();
      const blockReason = String((turnRes && turnRes.promptBlockReason) || '').toUpperCase();
      const hasThought = Boolean(String(assistantMsg.thoughtText || '').trim());

      if (!hasFinalText && assistantMsg.tools.length === 0) {
        assistantMsg.status = 'error';
        assistantMsg.errorCode = blockReason || finishReason || 'EMPTY_RESPONSE';
        assistantMsg.errorMessage = formatEmptyTurnError({
          finishReason,
          finishMessage,
          blockReason,
          hasThought,
        });
      } else if (
        !hasFinalText &&
        assistantMsg.tools.length > 0 &&
        (blockReason || (finishReason && finishReason !== 'STOP'))
      ) {
        assistantMsg.status = 'error';
        assistantMsg.errorCode = blockReason || finishReason;
        assistantMsg.errorMessage = formatEmptyTurnError({
          finishReason,
          finishMessage,
          blockReason,
          hasThought,
        });
      } else {
        if (!hasFinalText && assistantMsg.tools.length > 0) {
          const okCount = assistantMsg.tools.filter((t) => t && t.status === 'done').length;
          const errCount = assistantMsg.tools.filter((t) => t && (t.status === 'error' || t.status === 'denied')).length;
          assistantMsg.text = `已完成 ${assistantMsg.tools.length} 步工具执行（成功 ${okCount} 步${
            errCount > 0 ? `，失败/跳过 ${errCount} 步` : ''
          }）。模型未返回额外文字说明，可展开上方执行过程查看各步详情。`;
        }
        assistantMsg.status = 'done';
        sess.lastInterruptedTurn = null;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        assistantMsg.status = 'stopped';
        if (!assistantMsg.text) assistantMsg.text = '（已停止生成）';
      } else {
        const rawMsg = (err && err.message) || '执行出错';
        assistantMsg.status = 'error';
        assistantMsg.errorCode = err && err.code ? err.code : 'RUN_ERROR';
        assistantMsg.errorMessage = friendlyErrorMessage(rawMsg, err);
      }
    } finally {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      const interruptedForQueue = Boolean(runMeta.interruptedForQueue);
      const userHardStopped = Boolean(runMeta.userHardStopped);
      activeRuns.delete(sessionId);
      const latest = readSession(sessionId) || sess;
      const idx = latest.messages.findIndex((m) => m.id === assistantMsg.id);
      if (idx >= 0) latest.messages[idx] = assistantMsg;
      latest.contextUsage = sess.contextUsage;
      latest.lastInterruptedTurn = sess.lastInterruptedTurn;
      if (Array.isArray(sess.activeToolGroups)) latest.activeToolGroups = sess.activeToolGroups;
      writeSession(latest);
      emitEvent({
        type: 'session-updated',
        session: latest,
        quota: getQuotaSummary(),
        queuedTurns: getQueuedTurns(sessionId),
      });

      const shouldDrainQueue = interruptedForQueue || (!userHardStopped && assistantMsg.status === 'done');
      if (shouldDrainQueue && fs.existsSync(getSessionFilePath(sessionId))) {
        const qList = queuedTurns.get(sessionId);
        if (Array.isArray(qList) && qList.length > 0) {
          const nextItem = qList.shift();
          if (qList.length === 0) queuedTurns.delete(sessionId);
          else queuedTurns.set(sessionId, qList);
          emitQueueUpdated(sessionId);
          setImmediate(() => {
            sendTurn(sessionId, {
              text: nextItem.text,
              attachments: nextItem.attachments,
            }).catch(() => {});
          });
        }
      }
    }

    return { ok: assistantMsg.status === 'done', message: assistantMsg };
  }

  async function retryAssistantTurn(sessionId, assistantMsgId) {
    if (activeRuns.has(sessionId)) {
      return { ok: false, error: '当前会话正在生成中，请先停止' };
    }
    const sess = readSession(sessionId);
    if (!sess || !Array.isArray(sess.messages)) return { ok: false, error: '会话不存在' };
    const idx = sess.messages.findIndex((m) => m && m.id === assistantMsgId);
    if (idx < 0) return { ok: false, error: '未找到目标回复消息' };
    let prevUser = null;
    for (let i = idx - 1; i >= 0; i--) {
      if (sess.messages[i] && sess.messages[i].role === 'user') {
        prevUser = sess.messages[i];
        break;
      }
    }
    if (!prevUser) return { ok: false, error: '未找到对应的用户提问' };
    sess.messages = sess.messages.slice(0, idx);
    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    return sendTurn(sessionId, {
      text: prevUser.text || '',
      attachments: prevUser.attachments || [],
      isRetryEnvelope: true,
    });
  }

  async function editAndResend(sessionId, userMsgId, newText) {
    if (activeRuns.has(sessionId)) {
      return { ok: false, error: '当前会话正在生成中，请先停止' };
    }
    const clean = String(newText || '').trim();
    if (!clean) return { ok: false, error: '内容不能为空' };
    const sess = readSession(sessionId);
    if (!sess || !Array.isArray(sess.messages)) return { ok: false, error: '会话不存在' };
    const idx = sess.messages.findIndex((m) => m && m.id === userMsgId && m.role === 'user');
    if (idx < 0) return { ok: false, error: '未找到原提问消息' };
    const oldAtts = Array.isArray(sess.messages[idx].attachments) ? sess.messages[idx].attachments : [];
    sess.messages = sess.messages.slice(0, idx);
    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    return sendTurn(sessionId, { text: clean, attachments: oldAtts });
  }

  async function stopTurn(sessionId, { keepQueue = false } = {}) {
    let restoredQueue = [];
    const run = activeRuns.get(sessionId);
    if (!keepQueue) {
      if (run) run.userHardStopped = true;
      restoredQueue = getQueuedTurns(sessionId);
      if (restoredQueue.length > 0 || queuedTurns.has(sessionId)) {
        queuedTurns.delete(sessionId);
        emitQueueUpdated(sessionId);
      }
    }
    for (const [aprId, entry] of pendingApprovals.entries()) {
      if (entry && entry.sessionId === sessionId) {
        pendingApprovals.delete(aprId);
        entry.toolItem.status = 'denied';
        entry.toolItem.errorText = '会话已停止';
        entry.resolve(false);
      }
    }
    for (const [askId, entry] of pendingQuestions.entries()) {
      if (entry && entry.sessionId === sessionId) {
        pendingQuestions.delete(askId);
        entry.questionItem.status = 'cancelled';
        entry.resolve({ cancelled: true, answers: [] });
      }
    }
    if (!run) return { ok: false, restoredQueue };
    try {
      run.abortController.abort();
      return { ok: true, restoredQueue };
    } catch {
      return { ok: false, restoredQueue };
    }
  }

  async function compactSessionInPlace(sessionId) {
    if (activeRuns.has(sessionId)) {
      return { ok: false, error: '当前正在回复中，请等待完成后再压缩' };
    }
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '当前会话不存在' };
    const convMsgs = (sess.messages || []).filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'system-compact')
    );
    if (convMsgs.length < 2) {
      return { ok: false, error: '当前对话内容较少，暂无需压缩' };
    }

    const ws = getWorkspaceContext();
    const targetAlias = sess.workspace || ws.primaryWorkspace || '';
    const targetRoot = targetAlias && ws.workspacePaths ? ws.workspacePaths[targetAlias] : '';
    const dRes = await distillSessionContext(sess, {
      purpose: 'compact',
      workspaceRoot: targetRoot,
      alias: targetAlias,
      gitBranch: ws.primaryGitBranch || '',
    });
    if (!dRes.text) {
      return { ok: false, error: '未提取到可压缩的有效对话内容' };
    }

    const compactedCount = convMsgs.reduce(
      (acc, m) => acc + (m.role === 'system-compact' ? Math.max(1, Number(m.compactedCount) || 1) : 1),
      0
    );
    sess.messages = [
      {
        id: createId('cmp'),
        role: 'system-compact',
        title: dRes.distilled
          ? `已 AI 提纯压缩 ${compactedCount} 条历史对话`
          : `已按全量结构化摘要压缩 ${compactedCount} 条历史对话`,
        summaryText: dRes.text,
        compactedCount,
        distilled: dRes.distilled,
        distillModel: dRes.distillModel || '',
        createdAt: new Date().toISOString(),
      },
    ];
    const maxTokens = (sess.contextUsage && Number(sess.contextUsage.maxTokens)) || 1048576;
    const est = Math.max(120, Math.round(dRes.text.length * 0.45));
    sess.contextUsage = {
      usedTokens: est,
      maxTokens,
      percent: Math.min(100, Number(((est / maxTokens) * 100).toFixed(1))),
      promptTokens: est,
      outputTokens: 0,
      thoughtTokens: 0,
    };
    sess.needsCrossEngineEnvelope = true;
    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    emitEvent({ type: 'sessions-changed', activeSessionId: sess.id });
    return {
      ok: true,
      session: sess,
      compactedCount,
      distilled: dRes.distilled,
      distillModel: dRes.distillModel || '',
    };
  }

  async function compressAndContinue(sessionId) {
    if (activeRuns.has(sessionId)) {
      return { ok: false, error: '当前正在回复中，请等待完成后再带摘要新开会话' };
    }
    const oldSess = readSession(sessionId);
    if (!oldSess) return { ok: false, error: '原会话不存在' };

    const convMsgs = (oldSess.messages || []).filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'system-compact')
    );
    const compactedCount = convMsgs.reduce(
      (acc, m) => acc + (m.role === 'system-compact' ? Math.max(1, Number(m.compactedCount) || 1) : 1),
      0
    );

    const ws = getWorkspaceContext();
    const targetAlias = oldSess.workspace || ws.primaryWorkspace || '';
    const targetRoot = targetAlias && ws.workspacePaths ? ws.workspacePaths[targetAlias] : '';
    const dRes = convMsgs.length
      ? await distillSessionContext(oldSess, {
          purpose: 'continue',
          workspaceRoot: targetRoot,
          alias: targetAlias,
          gitBranch: (targetAlias === ws.primaryWorkspace ? ws.primaryGitBranch : '') || getWorkspaceGitBranch(targetRoot),
        })
      : { text: '', distilled: false, distillModel: '' };

    const nextSess = createSession({
      workspace: oldSess.workspace,
      extraWorkspaces: oldSess.extraWorkspaces,
      permissionMode: oldSess.permissionMode,
      title: `${(oldSess.title || '会话').slice(0, 22)} · 续`,
      mode: oldSess.mode,
      engine: oldSess.engine,
      model: oldSess.model,
      thinkingLevel: oldSess.thinkingLevel,
    });
    if (dRes.text) {
      nextSess.messages.push({
        id: createId('cmp'),
        role: 'system-compact',
        title: dRes.distilled
          ? `已 AI 全量提纯继承前序 ${compactedCount} 条历史对话`
          : `已按全量结构化摘要继承前序 ${compactedCount} 条历史对话`,
        summaryText: dRes.text,
        compactedCount,
        distilled: dRes.distilled,
        distillModel: dRes.distillModel || '',
        createdAt: new Date().toISOString(),
      });
      const maxTokens = (nextSess.contextUsage && Number(nextSess.contextUsage.maxTokens)) || 1048576;
      const est = Math.max(120, Math.round(dRes.text.length * 0.45));
      nextSess.contextUsage = {
        usedTokens: est,
        maxTokens,
        percent: Math.min(100, Number(((est / maxTokens) * 100).toFixed(1))),
        promptTokens: est,
        outputTokens: 0,
        thoughtTokens: 0,
      };
      nextSess.needsCrossEngineEnvelope = true;
      writeSession(nextSess);
      emitEvent({ type: 'sessions-changed', activeSessionId: nextSess.id });
    }
    return {
      ok: true,
      session: nextSess,
      compactedCount,
      distilled: Boolean(dRes.distilled),
      distillModel: dRes.distillModel || '',
    };
  }

  function collectWorkspaceGitSnapshot(workspaceRoot) {
    const out = { branch: '', statusShort: '', recentCommits: '' };
    if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return out;
    out.branch = getWorkspaceGitBranch(workspaceRoot);
    try {
      out.statusShort = execFileSync('git', ['status', '--short'], {
        cwd: workspaceRoot,
        timeout: 2000,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      out.statusShort = '';
    }
    try {
      out.recentCommits = execFileSync('git', ['log', '-n', '3', '--oneline'], {
        cwd: workspaceRoot,
        timeout: 2000,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      out.recentCommits = '';
    }
    return out;
  }

  function readSanitizedSnippet(filePath, maxChars) {
    if (!filePath || !fs.existsSync(filePath)) return '';
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return '';
      const raw = sanitizeHandoffText(fs.readFileSync(filePath, 'utf8')).trim();
      if (!raw) return '';
      if (raw.length <= maxChars) return raw;
      return `${raw.slice(0, maxChars)}\n...（后续内容已省略，完整请阅原文件）`;
    } catch {
      return '';
    }
  }

  function collectWorkspaceHandoffReference(workspaceRoot, isConductorMode) {
    if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
      return { agentsSummary: '', prevHandoff: '', tasksSummary: '' };
    }
    return {
      agentsSummary: readSanitizedSnippet(path.join(workspaceRoot, 'AGENTS.md'), 2400),
      prevHandoff: readSanitizedSnippet(path.join(workspaceRoot, '.agent-handoff', 'HANDOFF.md'), 2200),
      tasksSummary: !isConductorMode ? readSanitizedSnippet(path.join(workspaceRoot, '.agent-handoff', 'TASKS.md'), 1500) : '',
    };
  }

  function buildFullTranscriptForDistill(sess, maxChars = 48000) {
    const compactSummaries = [];
    const modifiedFiles = new Set();
    const readFiles = new Set();
    const executedCommands = [];
    const dialogueEntries = [];

    let todoSummary = '';
    const todoObj = sess && sess.todoState && typeof sess.todoState === 'object' ? sess.todoState : null;
    const todoItems = todoObj && Array.isArray(todoObj.items) ? todoObj.items : [];
    if (todoItems.length > 0) {
      const iconMap = { done: '[x]', in_progress: '[-]', pending: '[ ]' };
      const todoLines = [];
      if (todoObj.title) {
        todoLines.push(`清单标题：${sanitizeHandoffText(String(todoObj.title).trim())}`);
      }
      for (const it of todoItems) {
        if (!it) continue;
        const mark = iconMap[it.status] || '[ ]';
        const txt = sanitizeHandoffText(String(it.content || it.text || '').trim());
        if (txt) todoLines.push(`- ${mark} ${txt}`);
      }
      if (todoLines.length > 0) {
        todoSummary = todoLines.join('\n');
      }
    }

    for (const m of Array.isArray(sess.messages) ? sess.messages : []) {
      if (!m) continue;
      if (m.role === 'system-compact' && m.summaryText) {
        compactSummaries.push(sanitizeHandoffText(String(m.summaryText).trim()));
        continue;
      }
      for (const t of Array.isArray(m.tools) ? m.tools : []) {
        if (!t) continue;
        const tName = String(t.title || t.name || '').toLowerCase();
        const dp = t.preview && t.preview.displayPath ? String(t.preview.displayPath) : '';
        if (dp) {
          if (/edit|write|patch|create|delete/.test(tName)) modifiedFiles.add(dp);
          else readFiles.add(dp);
        }
        if (/run_command|run_shell|exec/.test(tName)) {
          const cmdRaw = t.args && (t.args.command || t.args.script || t.args.cmd);
          if (cmdRaw) {
            executedCommands.push(`- \`${String(cmdRaw).replace(/\s+/g, ' ').trim().slice(0, 140)}\` (${t.status || 'done'})`);
          }
        }
      }
      if (m.role === 'user' || m.role === 'assistant') {
        const clean = sanitizeHandoffText(String(m.text || '').trim());
        const errPart = m.errorMessage ? `\n[状态错误：${sanitizeHandoffText(m.errorMessage)}]` : '';
        const combined = `${clean}${errPart}`.trim();
        if (!combined) continue;
        const idx = dialogueEntries.length + 1;
        const roleLabel = m.role === 'user' ? `#${idx} 用户` : `#${idx} 助手${m.model ? ` (${m.model})` : ''}`;
        dialogueEntries.push({ idx, role: m.role, roleLabel, text: combined });
      }
    }

    const rawBlocks = dialogueEntries.map((d) => `### [${d.roleLabel}]\n${d.text}`);
    let dialogueSection = rawBlocks.join('\n\n');
    let truncatedMiddle = false;

    if (dialogueSection.length > maxChars && dialogueEntries.length > 8) {
      truncatedMiddle = true;
      const headCount = 4;
      const headBudget = Math.floor(maxChars * 0.25);
      const tailBudget = Math.floor(maxChars * 0.55);
      const midBudget = maxChars - headBudget - tailBudget;

      let headPart = '';
      for (let i = 0; i < headCount && i < dialogueEntries.length; i++) {
        const chunk = `### [${dialogueEntries[i].roleLabel}]\n${dialogueEntries[i].text.slice(0, 1800)}\n\n`;
        if ((headPart + chunk).length > headBudget) break;
        headPart += chunk;
      }

      const tailChunks = [];
      let tailLen = 0;
      let tailStartIdx = dialogueEntries.length;
      for (let i = dialogueEntries.length - 1; i >= headCount; i--) {
        const chunk = `### [${dialogueEntries[i].roleLabel}]\n${dialogueEntries[i].text.slice(0, 2200)}\n\n`;
        if (tailLen + chunk.length > tailBudget && tailChunks.length > 0) break;
        tailChunks.unshift(chunk);
        tailLen += chunk.length;
        tailStartIdx = i;
      }

      let midPart = '';
      for (let i = headCount; i < tailStartIdx; i++) {
        const txt = dialogueEntries[i].text.replace(/\s+/g, ' ').trim();
        const brief = txt.length > 260 ? `${txt.slice(0, 160)} ... ${txt.slice(-90)}` : txt;
        const line = `- [${dialogueEntries[i].roleLabel}] ${brief}\n`;
        if ((midPart + line).length > midBudget) {
          midPart += `- ...（中间其余 ${tailStartIdx - i} 条已提炼为前序脉络，重要结论均见前后上下文）\n`;
          break;
        }
        midPart += line;
      }

      dialogueSection = [
        headPart.trim(),
        midPart ? `### [中间轮次关键提要]\n${midPart.trim()}` : '',
        tailChunks.join('').trim(),
      ]
        .filter(Boolean)
        .join('\n\n');
    }

    return {
      compactSummaries,
      modifiedFiles: Array.from(modifiedFiles),
      readFiles: Array.from(readFiles).filter((f) => !modifiedFiles.has(f)),
      executedCommands: executedCommands.slice(-20),
      todoSummary,
      dialogueEntries,
      totalDialogueCount: dialogueEntries.length,
      dialogueSection,
      truncatedMiddle,
    };
  }

  function buildLocalFallbackHandoff(sess, meta, collected, fallbackReason = '') {
    const gitInfo = (meta && meta.git) || {};
    const firstUser = collected.dialogueEntries.find((d) => d.role === 'user');
    const note = fallbackReason
      ? `离线全量结构化摘要（未调用 AI 提纯：${fallbackReason}）`
      : '离线全量结构化摘要（保留首轮需求、压缩历史、全部改动与近期结论）';

    if (meta && meta.isConductorMode) {
      const shortTail = collected.dialogueEntries.slice(-4).map((d) => `### [${d.roleLabel}]\n${d.text.slice(0, 600)}`);
      return [
        `# Conductor 热切换指针卡：${sess.title || '编码会话'}`,
        '',
        `- **导出时间**：${meta.nowStr}`,
        `- **协同模式**：Conductor 极简指针模式（真源在 \`conductor/\`，严禁重复抄写 \`spec.md\` / \`plan.md\`）`,
        `- **生成方式**：${note}`,
        `- **来源引擎**：Gemini-VibeStudio 3.0 (${sess.model})`,
        `- **主工作区**：${meta.wsDesc} · **Git 分支**：${meta.branch}`,
        '',
        '## 1. 当前 Track / 涉及改动与命令',
        firstUser ? `- **当前关注**：${firstUser.text.replace(/\s+/g, ' ').slice(0, 260)}` : '- 请核对 `conductor/tracks.md` 定位当前活跃 Track 与 `[Ultra]`/`[Flash]` 任务编号',
        collected.modifiedFiles.length
          ? `- **本轮修改文件**：${collected.modifiedFiles.map((f) => `\`${f}\``).join('、')}`
          : '- **本轮修改文件**：暂无工具写入记录',
        ...(collected.todoSummary ? ['', '**当前会话任务清单 (todoState)**：', collected.todoSummary] : []),
        ...(collected.executedCommands.length ? ['', '**验证/执行过的命令**：', ...collected.executedCommands.slice(-8)] : []),
        '',
        '## 2. 当前未提交状态摘要',
        gitInfo.statusShort ? `\`\`\`text\n${gitInfo.statusShort.slice(0, 1000)}\n\`\`\`` : '- 工作区干净或非 Git 仓库',
        ...(shortTail.length ? ['', '## 3. 最近对话关键要点（已脱敏）', ...shortTail] : []),
        '',
        '## 4. 外部接棒与极简口令',
        '- **新会话接棒口令**：`读 AGENTS.md 和交接单，先汇报等我指令`（收尾验收口令：`按交接单和 git diff 做验收`）',
        '- 接棒先只读加载根目录 `AGENTS.md`、`conductor/tech-stack.md`、`conductor/workflow.md` 及对应 Track 的 `spec.md` / `plan.md` 并核对 `git status`，简明汇报当前进度与待办后等待用户指令再改码；获准执行且验绿后直接更新 `plan.md` 复选框。',
        '- 严禁将密码、API Key、Token 或 Cookie 写入交接文件。',
        '',
      ].join('\n');
    }

    const recentTail = collected.dialogueEntries.slice(-10).map((d) => `### [${d.roleLabel}]\n${d.text.slice(0, 1100)}`);

    return [
      `# 跨 Agent 任务交接单：${sess.title || '编码会话'}`,
      '',
      `- **导出时间**：${meta.nowStr}`,
      `- **协同模式**：标准手术单白名单模式`,
      `- **生成模式**：${note}`,
      `- **来源引擎**：Gemini-VibeStudio 3.0 (${sess.model})`,
      `- **主工作区**：${meta.wsDesc}`,
      `- **Git 分支**：${meta.branch}`,
      `- **会话规模**：共 ${collected.totalDialogueCount} 条对话记录`,
      '',
      '## 1. 原始任务目标（首轮需求）',
      firstUser ? firstUser.text.slice(0, 1500) : '- 未记录明确首轮用户提问',
      '',
      ...(collected.compactSummaries.length
        ? [
            '## 2. 历史阶段压缩脉络',
            collected.compactSummaries.map((s, idx) => `### 阶段摘要 #${idx + 1}\n${s.slice(0, 2200)}`).join('\n\n'),
            '',
          ]
        : []),
      '## 3. 全量改动文件、白名单参考与关键命令',
      collected.modifiedFiles.length
        ? collected.modifiedFiles.map((f) => `- [修改/写入] \`${f}\``).join('\n')
        : '- 暂未提取到写入类工具记录（请核对下方 Git 状态）',
      ...(collected.todoSummary ? ['', '**当前会话任务清单 (todoState)**：', collected.todoSummary] : []),
      ...(collected.readFiles.length ? ['', '**曾查阅参考的文件**：', ...collected.readFiles.slice(0, 20).map((f) => `- \`${f}\``)] : []),
      ...(collected.executedCommands.length ? ['', '**执行过的关键命令**：', ...collected.executedCommands] : []),
      '',
      '## 4. 最近关键对话与排障结论（已脱敏）',
      recentTail.join('\n\n') || '- 无对话记录',
      '',
      '## 5. 当前 Git 状态摘要',
      gitInfo.statusShort ? `\`\`\`text\n${gitInfo.statusShort.slice(0, 1800)}\n\`\`\`` : '- 工作区干净或非 Git 仓库',
      ...(gitInfo.recentCommits ? ['', '**最近提交**：', `\`\`\`text\n${gitInfo.recentCommits}\n\`\`\``] : []),
      '',
      '## 6. 外部接手指引',
      '- **极简接棒口令**：在新开干净会话发送 `读 AGENTS.md 和交接单，先汇报等我指令`；完成后发送 `按交接单和 git diff 做验收` 复核。',
      '- 接棒请先只读根目录 `AGENTS.md`、本交接单（核对允许修改的白名单文件与红线）与 `.agent-handoff/TASKS.md`（若存在）及 `git status`，简明汇报现状与待办并等待用户指令后再动手；获准修改后必跑验证命令。',
      '- 严禁将密码、API Key、Token 或 Cookie 写入交接文件。',
      '',
    ].join('\n');
  }

  async function distillSessionContext(
    sess,
    { purpose = 'handoff', workspaceRoot = '', alias = '', gitBranch = '' } = {}
  ) {
    const ws = getWorkspaceContext();
    const targetAlias = alias || sess.workspace || ws.primaryWorkspace || '';
    const targetRoot =
      workspaceRoot || (targetAlias && ws.workspacePaths ? ws.workspacePaths[targetAlias] : '') || '';
    const isConductorMode = Boolean(targetRoot && hasConductorTracks(targetRoot));
    const git = collectWorkspaceGitSnapshot(targetRoot);
    const collected = buildFullTranscriptForDistill(sess);
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const wsDesc = targetRoot
      ? `${targetAlias ? `@${targetAlias}` : path.basename(targetRoot)}（\`${targetRoot}\`）`
      : targetAlias
      ? `@${targetAlias}`
      : '通用纯对话会话';
    const branch =
      gitBranch ||
      git.branch ||
      (targetAlias && targetAlias === ws.primaryWorkspace ? ws.primaryGitBranch : '') ||
      '非 Git 仓库或未知';

    let body = '';
    let distilled = false;
    let distillModel = '';
    let fallbackReason = '';

    const apiKey = secretStore ? secretStore.getGeminiApiKeyInternal() : '';
    const hasContent = collected.totalDialogueCount > 0 || collected.compactSummaries.length > 0;
    const isHandoff = purpose === 'handoff';
    const refs =
      isHandoff && targetRoot
        ? collectWorkspaceHandoffReference(targetRoot, isConductorMode)
        : { agentsSummary: '', prevHandoff: '', tasksSummary: '' };
    const hasRefContext = Boolean(refs.agentsSummary || refs.prevHandoff || refs.tasksSummary || collected.todoSummary);

    const cfg = loadEngineConfig();
    const distillCandidates = [];
    const seenCandidates = new Set();
    const addCompatCandidate = (compatStr) => {
      if (!openaiCompatEngine || typeof openaiCompatEngine.generateText !== 'function') return;
      try {
        const tgt = resolveCompatTarget(cfg, compatStr);
        const key = `compat:${tgt.provider.id}:${tgt.modelId}`;
        if (tgt && !seenCandidates.has(key)) {
          seenCandidates.add(key);
          distillCandidates.push({
            kind: 'compat',
            target: tgt,
            displayName: `${tgt.modelId} (${tgt.provider.name})`,
          });
        }
      } catch {
        // 不可用兼容渠道跳过
      }
    };
    const addGeminiCandidates = () => {
      if (!apiKey || !apiEngine || typeof apiEngine.generateText !== 'function') return;
      const defaultGemini = parseCompatModelId(cfg.defaultApiModel).isCompat ? 'gemini-4-neon' : cfg.defaultApiModel;
      const sessGemini = parseCompatModelId(sess.model).isCompat ? '' : sess.model;
      for (const m of [sessGemini, defaultGemini, 'gemini-2.5-flash']) {
        if (!m) continue;
        const key = `gemini:${m}`;
        if (!seenCandidates.has(key)) {
          seenCandidates.add(key);
          distillCandidates.push({ kind: 'gemini', model: m, displayName: m });
        }
      }
    };

    if (parseCompatModelId(sess.model).isCompat) {
      addCompatCandidate(sess.model);
      addGeminiCandidates();
    } else {
      addGeminiCandidates();
    }
    for (const p of Array.isArray(cfg.compatProviders) ? cfg.compatProviders : []) {
      if (!p || p.enabled === false) continue;
      for (const mid of Array.isArray(p.models) ? p.models : []) {
        addCompatCandidate(formatCompatModelId(p.id, mid));
      }
    }

    if (distillCandidates.length > 0 && (hasContent || hasRefContext)) {
      const roleDesc = isHandoff
        ? isConductorMode
          ? 'Conductor 极简热切换指针卡 `.agent-handoff/HANDOFF.md`（10~15 行，绝不把 `conductor/` 里的 `spec.md`/`plan.md` 整份抄进来）'
          : '供下一位 AI Agent（Antigravity / WorkBuddy / CodeBuddy）按手术单精准施工的标准 `.agent-handoff/HANDOFF.md` 文档'
        : '供同一工作台内继任会话（原地压缩 / 带摘要新开会话）无缝继承全部上下文的工作脉络摘要';
      const systemInstruction = [
        `你是一名资深工程交接整理专家。请把提供的完整多轮研发会话记录与当前工作区状态，提纯为一份${roleDesc}。`,
        '严格要求：',
        '1. 全程使用简体中文，代码标识符、文件路径、命令行与英文报错保留原文。',
        isHandoff && isConductorMode
          ? '2. 本项目存在 `conductor/tracks.md`：以 `conductor/` 为规范与任务唯一真源，仅输出极简热切换指针（当前 track_id、当前 Task 编号与 `[Ultra]`/`[Flash]` 标签、当前未提交改动、单条验证命令与注意事项），严格控制精简，不要重复抄写计划明细。'
          : isHandoff
          ? '2. 请结合提供的 `AGENTS.md`、原有交接单约束、`todoState` 进度清单及本轮工具改动，完整保留：初始核心目标、已确认的技术方案、精准写清「允许修改的文件白名单与红线约束」（白名单精确到文件或目录）、所有已完成改动的文件/符号及实测结论、排障根因、未完成步骤与「单条可执行验证命令」。'
          : '2. 完整保留：初始核心目标、已确认的技术方案、允许修改的文件白名单与红线约束、所有已完成改动的文件/符号及实测结论、排障根因、未完成步骤与单条可执行验证命令。',
        '3. 剔除纯寒暄、已被推翻的无效试错和冗余刷屏输出，使文档紧凑精准但关键上下文零丢失。',
        '4. 严禁输出密码、API Key、Token、Cookie 等任何敏感凭证。',
        '5. 直接输出纯净 Markdown 正文，不要在最外层包裹 ```markdown 围栏。',
      ].join('\n');

      const sectionsList = isHandoff
        ? isConductorMode
          ? [
              '# Conductor 热切换指针卡：<Track/Task 简要>',
              '- 交接元信息（导出时间、来源、主工作区、Git 分支、真源提示：以 conductor/ 为准）',
              '- **当前 Track & Task**：<track_id / Task 编号与 [Ultra]/[Flash] 标签>',
              '- **当前未提交改动**：<关键修改文件摘要>',
              '- **本步验证命令**：<单条可执行命令>',
              '- **接棒注意事项与口令**：先只读 `AGENTS.md` 与 `conductor/` 对应 `spec.md`/`plan.md`，汇报现状与待办并等用户指令后再改码，验绿后勾选 `plan.md`；极简接棒口令 `读 AGENTS.md 和交接单，先汇报等我指令`',
            ]
          : [
              '# 跨 Agent 任务交接单：<概括标题>',
              '- 交接元信息（导出时间、来源、主工作区、Git 分支、覆盖轮次）',
              '## 1. 任务总目标',
              '## 2. 已完成工作与关键改动',
              '## 3. 允许修改的文件白名单与红线约束',
              '## 4. 未完成步骤（下一步行动清单）',
              '## 5. 单条可执行验证命令与当前 Git 状态',
              '## 6. 外部接手指引（先读 AGENTS.md，极简口令：`读 AGENTS.md 和交接单，先汇报等我指令` / 验收：`按交接单和 git diff 做验收`）',
            ]
        : [
            '# 前序会话工作脉络摘要：<概括标题>',
            '- 会话元信息（整理时间、主工作区、Git 分支、覆盖轮次）',
            '## 1. 核心目标与原始需求',
            '## 2. 已完成工作与关键改动（含文件路径/符号/验证结论）',
            '## 3. 已确认的决策、白名单偏好与约束红线',
            '## 4. 未完成待办与下一步行动',
            '## 5. 关键命令与当前工作区状态',
          ];

      const promptParts = [
        `请整理以下会话并按要求输出结构化摘要：`,
        `- 会话标题：${sess.title || '编码会话'}`,
        `- 整理时间：${nowStr}`,
        `- 协同模式：${isConductorMode ? 'Conductor 极简指针模式（检测到 conductor/tracks.md）' : '标准手术单白名单模式'}`,
        `- 来源模型：Gemini-VibeStudio 3.0 (${formatReadableModelForBubble(cfg, sess.model)})`,
        `- 主工作区：${wsDesc}`,
        `- Git 分支：${branch}`,
        `- 对话总轮次：${collected.totalDialogueCount}${collected.truncatedMiddle ? '（中段冗长输出已提要，首尾全保留）' : ''}`,
        '',
        ...(collected.compactSummaries.length
          ? ['### 历史压缩摘要（必须继承）', collected.compactSummaries.join('\n\n---\n\n'), '']
          : []),
        '### 工具涉及文件与执行命令记录',
        collected.modifiedFiles.length ? `- 修改/写入文件：${collected.modifiedFiles.join(', ')}` : '- 修改/写入文件：无直接工具记录',
        collected.readFiles.length ? `- 查阅文件：${collected.readFiles.slice(0, 25).join(', ')}` : '',
        collected.executedCommands.length ? `执行命令：\n${collected.executedCommands.join('\n')}` : '',
        '',
        ...(collected.todoSummary ? ['### 当前会话任务进度清单 (todoState)', collected.todoSummary, ''] : []),
        ...(refs.agentsSummary ? ['### 项目根 AGENTS.md 规约与验证命令参考（已脱敏截断）', refs.agentsSummary, ''] : []),
        ...(refs.prevHandoff ? ['### 原有 .agent-handoff/HANDOFF.md 约束与白名单参考（已脱敏截断）', refs.prevHandoff, ''] : []),
        ...(refs.tasksSummary ? ['### 现有共享任务清单 .agent-handoff/TASKS.md（已脱敏截断）', refs.tasksSummary, ''] : []),
        '### 工作区当前 Git 状态与最近提交',
        git.statusShort ? `git status --short:\n${git.statusShort.slice(0, 1500)}` : 'git status --short: 干净或非 Git 仓库',
        git.recentCommits ? `最近提交:\n${git.recentCommits}` : '',
        '',
        '### 完整对话记录',
        collected.dialogueSection || '（无文字对话记录）',
        '',
        '请按以下章节输出最终正文：',
        ...sectionsList,
      ]
        .filter((x) => x !== undefined && x !== null)
        .join('\n');

      for (const cand of distillCandidates) {
        try {
          const genRes =
            cand.kind === 'compat'
              ? await openaiCompatEngine.generateText({
                  baseUrl: cand.target.baseUrl,
                  apiKey: cand.target.apiKey,
                  model: cand.target.modelId,
                  systemInstruction,
                  promptText: promptParts,
                  proxyUrl: cfg.proxyUrl || '',
                  useProxy: cand.target.useProxy,
                  timeoutMs: 45000,
                  maxOutputTokens: 4096,
                })
              : await apiEngine.generateText({
                  apiKey,
                  model: cand.model,
                  systemInstruction,
                  promptText: promptParts,
                  proxyUrl: cfg.proxyUrl || '',
                  timeoutMs: 45000,
                  maxOutputTokens: 4096,
                });
          let cleaned = String((genRes && genRes.text) || '').trim();
          cleaned = cleaned.replace(/^```(?:markdown|md)?\s*\r?\n/i, '').replace(/\r?\n```\s*$/i, '').trim();
          cleaned = sanitizeHandoffText(cleaned);
          if (cleaned.length >= 80) {
            body = `${cleaned}\n`;
            distilled = true;
            distillModel = cand.displayName;
            if (genRes && genRes.usage) {
              if (cand.kind === 'compat') {
                recordCompatUsage(genRes.usage);
              } else {
                recordApiUsage(genRes.usage, genRes.estimatedUsd || 0);
              }
            }
            break;
          }
          fallbackReason = '模型返回内容过短';
        } catch (err) {
          fallbackReason = String((err && err.message) || '提纯请求失败').slice(0, 120);
        }
      }
    } else if (distillCandidates.length === 0) {
      fallbackReason = '未配置 Gemini API Key 或可用兼容渠道';
    } else if (!hasContent) {
      fallbackReason = '当前会话尚无对话记录';
    }

    if (!body && (hasContent || hasRefContext)) {
      body = buildLocalFallbackHandoff(sess, { nowStr, wsDesc, branch, git, isConductorMode }, collected, fallbackReason);
    }

    return {
      text: body,
      distilled,
      distillModel,
      fallbackReason,
      collected,
      git,
      meta: { nowStr, wsDesc, branch, targetRoot, targetAlias, isConductorMode, git },
    };
  }

  async function exportSessionToHandoff(sessionId, { workspaceRoot = '', alias = '', gitBranch = '' } = {}) {
    const sess = readSession(sessionId);
    if (!sess) return { ok: false, error: '会话不存在' };
    const ws = getWorkspaceContext();
    const targetAlias = alias || sess.workspace || ws.primaryWorkspace || '';
    const targetRoot =
      workspaceRoot || (ws.workspacePaths && ws.workspacePaths[targetAlias]) || '';
    if (!targetRoot || !fs.existsSync(targetRoot)) {
      return { ok: false, error: '当前未关联有效本地工作区目录，请先在工作区管理中添加项目路径' };
    }

    const dRes = await distillSessionContext(sess, {
      purpose: 'handoff',
      workspaceRoot: targetRoot,
      alias: targetAlias,
      gitBranch,
    });
    const body =
      dRes.text ||
      buildLocalFallbackHandoff(sess, dRes.meta, dRes.collected, dRes.fallbackReason || '当前会话尚无对话记录');

    const hp = getHandoffPaths(targetRoot);
    fs.mkdirSync(hp.dir, { recursive: true });
    ensureGitExcludeHandoff(targetRoot);
    const archivedPath = backupExistingHandoff(hp);
    fs.writeFileSync(hp.handoffFile, body, 'utf8');
    const pastePrompt = '读 AGENTS.md 和交接单，先汇报等我指令';
    return {
      ok: true,
      filePath: hp.handoffFile,
      archivedPath,
      isConductorMode: Boolean(dRes.meta && dRes.meta.isConductorMode),
      distilled: dRes.distilled,
      distillModel: dRes.distillModel,
      fallbackReason: dRes.fallbackReason,
      totalMessages: dRes.collected.totalDialogueCount,
      pastePrompt,
      status: inspectWorkspaceHandoff(targetRoot, targetAlias),
    };
  }

  function importHandoffToSession({ sessionId = '', filePath = '', workspaceRoot = '', alias = '' } = {}) {
    const ws = getWorkspaceContext();
    const matched = filePath ? resolveWorkspaceFromFilePath(filePath, ws.workspacePaths || {}) : { alias: '', workspaceRoot: '' };
    let sess = sessionId ? readSession(sessionId) : null;
    const targetAlias = alias || matched.alias || (sess && sess.workspace) || ws.primaryWorkspace || '';
    const targetRoot =
      workspaceRoot ||
      matched.workspaceRoot ||
      (targetAlias && ws.workspacePaths ? ws.workspacePaths[targetAlias] : '') ||
      '';
    const isConductorMode = Boolean(targetRoot && hasConductorTracks(targetRoot));

    let content = '';
    let sourceLabel = '.agent-handoff/HANDOFF.md';
    let resolvedSourceFile = '';
    if (filePath && fs.existsSync(filePath)) {
      resolvedSourceFile = path.resolve(filePath);
      content = sanitizeHandoffText(fs.readFileSync(resolvedSourceFile, 'utf8'));
      sourceLabel = path.basename(resolvedSourceFile);
    } else if (targetRoot) {
      const readRes = readWorkspaceHandoffContent(targetRoot, targetAlias);
      if (!readRes.ok) return readRes;
      content = readRes.content;
      resolvedSourceFile = (readRes.status && readRes.status.filePath) || '';
    } else {
      return { ok: false, error: '未指定工作区或交接文件路径' };
    }

    let tasksBlock = '';
    if (!isConductorMode && resolvedSourceFile) {
      const srcDir = path.dirname(resolvedSourceFile);
      const tasksPath = path.join(srcDir, 'TASKS.md');
      if (
        path.basename(resolvedSourceFile).toLowerCase() !== 'tasks.md' &&
        fs.existsSync(tasksPath)
      ) {
        try {
          const rawTasks = sanitizeHandoffText(fs.readFileSync(tasksPath, 'utf8')).trim();
          if (rawTasks) {
            const trimmedTasks =
              rawTasks.length > 3500
                ? `${rawTasks.slice(0, 3500)}\n... [TASKS.md 过长已截断，完整内容请读 .agent-handoff/TASKS.md]`
                : rawTasks;
            tasksBlock = `\n\n### 同目录共享任务清单（.agent-handoff/TASKS.md）\n${trimmedTasks}`;
          }
        } catch {
          // ignore unreadable TASKS.md
        }
      }
    }
    const conductorHint = isConductorMode
      ? '\n\n> [Conductor 模式] 检测到项目存在 `conductor/tracks.md`，规范与任务总清单以 `conductor/` 为唯一真源；请结合根目录 `AGENTS.md` 与对应 Track 的 `spec.md` / `plan.md` 施工，验绿后直接更新 `plan.md` 复选框。'
      : '';

    if (!sess) {
      sess = createSession({ workspace: targetAlias, title: `交接接力 · ${targetAlias || sourceLabel}` });
    } else if (!sess.workspace && targetAlias) {
      sess.workspace = targetAlias;
    }
    const maxMainChars = tasksBlock || conductorHint ? 9500 : 12000;
    const clippedContent =
      content.length > maxMainChars
        ? `${content.slice(0, maxMainChars)}\n\n... [HANDOFF.md 超长已截断（总 ${content.length} 字，已载入前 ${maxMainChars} 字），完整白名单与验证命令请调用 read_files 读取 ${sourceLabel}]`
        : content;
    const cleanBody = `${clippedContent}${tasksBlock}${conductorHint}`;
    const titleMatch = cleanBody.match(/^#\s+(.+)$/m);
    const cardTitle = titleMatch ? titleMatch[1].trim().slice(0, 60) : '跨端交接单';
    sess.messages.push({
      id: createId('imp'),
      role: 'user',
      kind: 'handoff-import',
      meta: {
        sourceLabel,
        title: cardTitle,
        charCount: cleanBody.length,
        hasTasks: Boolean(tasksBlock),
        isConductorMode,
        rawContent: cleanBody,
      },
      text: `已导入跨端交接单（来源：${sourceLabel}），请先阅读并确认下一步待办：\n\n\`\`\`markdown\n${cleanBody}\n\`\`\``,
      createdAt: new Date().toISOString(),
    });
    const maxTokens = (sess.contextUsage && Number(sess.contextUsage.maxTokens)) || 1048576;
    const est = Math.max(120, Math.round(cleanBody.length * 0.45));
    const nextUsed = ((sess.contextUsage && Number(sess.contextUsage.usedTokens)) || 0) + est;
    updateSessionContextUsage(sess, {
      usedTokens: nextUsed,
      maxTokens,
      promptTokens: nextUsed,
    });
    writeSession(sess);
    emitEvent({ type: 'session-updated', session: sess });
    emitEvent({ type: 'sessions-changed', activeSessionId: sess.id });
    return { ok: true, session: sess };
  }

  return {
    getEngineConfig: loadEngineConfig,
    saveEngineConfig,
    getQuotaSummary,
    calibrateApiMonthUsd,
    getModelCatalog,
    upsertCompatProvider,
    toggleCompatProvider,
    deleteCompatProvider,
    listSessions,
    getSession: readSession,
    createSession,
    renameSession,
    pinSession,
    deleteSession,
    saveAttachment,
    switchEngineOrModel,
    updateSessionContext,
    sendTurn,
    stopTurn,
    retryAssistantTurn,
    editAndResend,
    compactSessionInPlace,
    compressAndContinue,
    resolveApproval,
    answerQuestion,
    abortRunningTool,
    detachRunningTool,
    getQueuedTurns,
    cancelQueuedTurn,
    interruptAndSendQueuedTurn,
    rollbackToolFile,
    inspectWorkspaceBrain,
    saveBrainConfig,
    listSlashItems,
    removeProjectAllowlistRule,
    clearProjectAllowlist,
    getSessionAllowlist,
    removeSessionAllowlistRule,
    clearSessionAllowlist,
    exportSessionToHandoff,
    importHandoffToSession,
    buildCrossEngineContextEnvelope,
    buildApiHistoryFromSession,
  };
}

module.exports = {
  createCodeOrchestrator,
  buildCrossEngineContextEnvelope,
  DEFAULT_ENGINE_CONFIG,
  friendlyErrorMessage,
  parseCompatModelId,
  formatCompatModelId,
};
