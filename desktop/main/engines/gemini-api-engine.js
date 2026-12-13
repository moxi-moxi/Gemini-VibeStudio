const fs = require('fs');
const http = require('http');
const https = require('https');
const tls = require('tls');
const { StringDecoder } = require('string_decoder');
const { URL } = require('url');

const DEFAULT_API_BASE = 'https://generativelanguage.googleapis.com';

const DEFAULT_API_MODELS = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', group: 'api', tag: '', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', group: 'api', tag: '', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', group: 'api', tag: '', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', group: 'api', tag: 'Preview', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro', group: 'api', tag: 'Preview', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', group: 'api', tag: 'Preview', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', group: 'api', tag: '', contextLimit: 1048576, supportsThinking: true },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', group: 'api', tag: '', contextLimit: 1048576, supportsThinking: true },
];

/**
 * 估算单轮费用（美元/百万 Token，仅用于本地 $10 赠金预算预警）
 */
function estimateTurnCostUsd(modelId, usage = {}) {
  const id = String(modelId || '').toLowerCase();
  const promptTokens = Number(usage.promptTokenCount) || 0;
  const cachedTokens = Number(usage.cachedContentTokenCount) || 0;
  let inPerM = 1.25;
  let outPerM = 10.0;
  if (id.includes('flash-lite')) {
    inPerM = 0.1;
    outPerM = 0.4;
  } else if (id.includes('flash')) {
    inPerM = 0.3;
    outPerM = 2.5;
  } else if (id.includes('3.1-pro') || id.includes('3-pro') || id.includes('4-')) {
    const isLongCtx = promptTokens > 200000;
    inPerM = isLongCtx ? 4.0 : 2.0;
    outPerM = isLongCtx ? 18.0 : 12.0;
  } else if (promptTokens > 200000) {
    inPerM = 4.0;
    outPerM = 18.0;
  }
  const billableIn = Math.max(0, promptTokens - cachedTokens) + cachedTokens * 0.25;
  const outTokens = (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0);
  return (billableIn / 1e6) * inPerM + (outTokens / 1e6) * outPerM;
}

/**
 * 递归将标准 JSON Schema 清洗为 Gemini API 接受的 FunctionDeclaration Schema 子集
 */
function sanitizeSchemaForGemini(rawSchema, depth = 0) {
  if (!rawSchema || typeof rawSchema !== 'object' || depth > 8) {
    return { type: 'STRING' };
  }

  let source = rawSchema;
  if (Array.isArray(source.anyOf) || Array.isArray(source.oneOf)) {
    const branchList = source.anyOf || source.oneOf;
    const picked = branchList.find((b) => b && b.type && b.type !== 'null') || branchList[0];
    if (picked && typeof picked === 'object') {
      source = { description: source.description, ...picked };
    }
  }

  let rawType = source.type;
  if (Array.isArray(rawType)) {
    rawType = rawType.find((t) => t !== 'null') || rawType[0];
  }
  if (!rawType) {
    if (source.properties) rawType = 'object';
    else if (source.items) rawType = 'array';
    else rawType = 'string';
  }

  const upperType = String(rawType).toUpperCase();
  const allowedTypes = new Set(['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT']);
  const finalType = allowedTypes.has(upperType) ? upperType : 'STRING';

  const result = { type: finalType };
  if (typeof source.description === 'string' && source.description.trim()) {
    result.description = source.description.trim().slice(0, 500);
  }
  if (Array.isArray(source.enum) && source.enum.length > 0 && finalType === 'STRING') {
    result.enum = source.enum.map((v) => String(v));
  }

  if (finalType === 'ARRAY') {
    result.items = sanitizeSchemaForGemini(source.items || { type: 'string' }, depth + 1);
  } else if (finalType === 'OBJECT') {
    const props = {};
    if (source.properties && typeof source.properties === 'object') {
      for (const [k, v] of Object.entries(source.properties)) {
        props[k] = sanitizeSchemaForGemini(v, depth + 1);
      }
    }
    result.properties = props;
    if (Array.isArray(source.required)) {
      const validReq = source.required.filter((r) => Object.prototype.hasOwnProperty.call(props, r));
      if (validReq.length > 0) {
        result.required = validReq;
      }
    }
  }
  return result;
}

function encodeToolName(mcpName) {
  let s = String(mcpName || '').replace(/[^a-zA-Z0-9_]/g, '_');
  if (!/^[a-zA-Z_]/.test(s)) {
    s = `fn_${s}`;
  }
  return s.slice(0, 64);
}

function buildFunctionDeclarations(mcpTools = []) {
  const nameMap = new Map();
  const declarations = [];
  const validTools = (Array.isArray(mcpTools) ? mcpTools : []).filter((t) => t && t.name);

  // 统计短名频次，若无冲突则优先采用简洁短名（如 read_files），大幅降低模型拼写出错率
  const shortCounts = new Map();
  const shortNames = validTools.map((t) => {
    const rawName = String(t.name);
    const shortPart = rawName.includes('.') ? rawName.split('.').slice(1).join('_') : rawName;
    const safeShort = encodeToolName(shortPart);
    shortCounts.set(safeShort, (shortCounts.get(safeShort) || 0) + 1);
    return safeShort;
  });

  const usedApiNames = new Set();
  for (let i = 0; i < validTools.length; i += 1) {
    const t = validTools[i];
    const rawName = String(t.name);
    const safeShort = shortNames[i];
    let apiName = (shortCounts.get(safeShort) || 0) === 1 ? safeShort : encodeToolName(rawName);
    if (usedApiNames.has(apiName)) {
      let suffix = 2;
      const base = apiName.slice(0, 60);
      while (usedApiNames.has(`${base}_${suffix}`)) {
        suffix += 1;
      }
      apiName = `${base}_${suffix}`;
    }
    usedApiNames.add(apiName);

    nameMap.set(apiName, rawName);
    const legacyName = rawName.replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/\./g, '__');
    const underscoreFull = encodeToolName(rawName);
    if (!nameMap.has(legacyName)) nameMap.set(legacyName, rawName);
    if (!nameMap.has(underscoreFull)) nameMap.set(underscoreFull, rawName);

    const cleanedParams = sanitizeSchemaForGemini(t.inputSchema || { type: 'object', properties: {} });
    const decl = {
      name: apiName,
      description: String(t.description || rawName).slice(0, 600),
    };
    if (cleanedParams.type !== 'OBJECT' || Object.keys(cleanedParams.properties || {}).length > 0) {
      decl.parameters = cleanedParams;
    }
    declarations.push(decl);
  }
  return { declarations, nameMap };
}

function buildThinkingConfig(modelId, thinkingLevel = 'medium') {
  const lv = String(thinkingLevel || 'medium').trim().toLowerCase();
  const id = String(modelId || '').toLowerCase();
  const isGemini4 = /gemini-4/i.test(id);
  const isGemini3 = /gemini-3/i.test(id);

  if (isGemini4) {
    if (lv === 'off') {
      // Gemini 4 系列按 thinkingConfig.thinkingLevel 规范发送，不传 MINIMAL / thinkingBudget
      return { includeThoughts: false, thinkingLevel: 'LOW' };
    }
    const levelMap4 = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH', max: 'XHIGH' };
    return { includeThoughts: true, thinkingLevel: levelMap4[lv] || 'MEDIUM' };
  }

  if (isGemini3) {
    if (lv === 'off') {
      // 3 系列 Pro 不允许完全关思考时按 LOW 兼容；Flash 支持 MINIMAL
      return { includeThoughts: false, thinkingLevel: id.includes('flash') ? 'MINIMAL' : 'LOW' };
    }
    const levelMap3 = { low: 'LOW', medium: 'MEDIUM', high: 'HIGH', max: 'HIGH' };
    return { includeThoughts: true, thinkingLevel: levelMap3[lv] || 'MEDIUM' };
  }

  // Gemini 2.5 系列按 budget 映射
  if (lv === 'off') {
    return { includeThoughts: false, thinkingBudget: 0 };
  }
  const budgetMap = { low: 1024, medium: 8192, high: 24576, max: 24576 };
  return { includeThoughts: true, thinkingBudget: budgetMap[lv] || 8192 };
}

function resolveProxyUrl(explicitProxy = '') {
  const p = String(explicitProxy || '').trim();
  if (p) return p;
  return (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ''
  ).trim();
}

/**
 * 发起支持直连或 HTTP CONNECT 隧道代理的 HTTPS 请求
 */
function performHttpsRequest({
  targetUrl,
  method = 'GET',
  headers = {},
  bodyStr = '',
  proxyUrl = '',
  timeoutMs = 30000,
  signal = null,
  onStreamChunk = null,
} = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const isHttps = parsed.protocol === 'https:';
    const effectiveProxy = resolveProxyUrl(proxyUrl);
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    const useProxy = Boolean(effectiveProxy && isHttps && !isLoopback);

    const reqHeaders = { ...headers };
    if (bodyStr) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(bodyStr, 'utf8'));
    }

    let settled = false;
    let activeReq = null;
    let activeTunnel = null;

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const onAbort = () => {
      try {
        if (activeReq) activeReq.destroy(new Error('ABORTED'));
        if (activeTunnel) activeTunnel.destroy();
      } catch {
        // ignore
      }
      const abortErr = new Error('已停止当前生成');
      abortErr.name = 'AbortError';
      finishError(abortErr);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    function sendOverOptions(reqOpts) {
      const transport = isHttps ? https : http;
      activeReq = transport.request(reqOpts, (res) => {
        const chunks = [];
        const utf8Decoder = typeof onStreamChunk === 'function' ? new StringDecoder('utf8') : null;
        res.on('data', (chunk) => {
          if (utf8Decoder) {
            const textChunk = utf8Decoder.write(chunk);
            if (textChunk) {
              onStreamChunk(textChunk, res.statusCode || 200);
            }
          } else {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          if (utf8Decoder) {
            const tail = utf8Decoder.end();
            if (tail) {
              onStreamChunk(tail, res.statusCode || 200);
            }
          }
          if (signal) signal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            bodyText: chunks.length ? Buffer.concat(chunks).toString('utf8') : '',
          });
        });
        res.on('error', (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          finishError(err);
        });
      });

      activeReq.on('timeout', () => {
        activeReq.destroy(new Error(`请求 ${parsed.pathname} 超时`));
      });
      activeReq.on('error', (err) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        finishError(err);
      });

      if (bodyStr) activeReq.write(bodyStr, 'utf8');
      activeReq.end();
    }

    if (!useProxy) {
      sendOverOptions({
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      });
      return;
    }

    // 通过 HTTP CONNECT 隧道访问外部 HTTPS 接口
    let proxyParsed;
    try {
      proxyParsed = new URL(effectiveProxy.includes('://') ? effectiveProxy : `http://${effectiveProxy}`);
    } catch (e) {
      finishError(new Error(`代理地址格式无效：${effectiveProxy}`));
      return;
    }

    const targetPort = parsed.port ? Number(parsed.port) : 443;
    const connectReq = http.request({
      host: proxyParsed.hostname,
      port: proxyParsed.port ? Number(proxyParsed.port) : 8080,
      method: 'CONNECT',
      path: `${parsed.hostname}:${targetPort}`,
      timeout: timeoutMs,
    });
    activeReq = connectReq;

    connectReq.on('connect', (res, socket) => {
      activeTunnel = socket;
      if (res.statusCode !== 200) {
        socket.destroy();
        finishError(new Error(`代理 CONNECT 握手失败 (HTTP ${res.statusCode})`));
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: parsed.hostname,
      });
      sendOverOptions({
        hostname: parsed.hostname,
        port: targetPort,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
        createConnection: () => tlsSocket,
      });
    });
    connectReq.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      finishError(new Error(`无法连接网络代理 ${effectiveProxy}: ${err.message}`));
    });
    connectReq.end();
  });
}

/**
 * 判定是否为非编码主力模型（生图 / 多模态实验 Omni / 开源小模型 Gemma / 具身操控 / 音乐转写音频）
 */
function isSecondaryModel(id) {
  const s = String(id || '').toLowerCase();
  return (
    /(?:^|-)image(?:$|-)|nano-banana/i.test(s) ||
    /^gemini-omni-/i.test(s) ||
    /^gemma-/i.test(s) ||
    /robotics|computer-use/i.test(s) ||
    /lyria|transcribe|audio/i.test(s)
  );
}

function extractVersionScore(id) {
  const s = String(id || '').toLowerCase();
  // nano-banana-3 / 2.1 / pro / 2 / 2-lite / image
  if (/(?:^|-)image(?:$|-)|nano-banana/i.test(s)) {
    if (/nano-banana-3\b/i.test(s)) return 30000;
    const nb = s.match(/nano-banana-(\d+)(?:\.(\d+))?/i);
    if (nb) return Number(nb[1]) * 10000 + (Number(nb[2]) || 0) * 1000;
    if (/pro-image|nano-banana-pro/i.test(s)) return 20500;
    if (/3\.1-flash-lite-image/i.test(s)) return 19000;
    if (/3\.1-flash-image/i.test(s)) return 20000;
    return 10000;
  }
  // omni-1.2 / 1.1 / flash
  if (/^gemini-omni-/i.test(s)) {
    const om = s.match(/omni-(\d+)(?:\.(\d+))?/i);
    return om ? Number(om[1]) * 1000 + (Number(om[2]) || 0) : 1000;
  }
  // gemma-4-31b -> 代次 + 参数量
  if (/^gemma-/i.test(s)) {
    const gm = s.match(/gemma-(\d+)(?:\.(\d+))?/i);
    const b = s.match(/(\d+)\s*b\b/i);
    const gen = gm ? Number(gm[1]) * 1000 + (Number(gm[2]) || 0) : 0;
    const params = b ? Number(b[1]) : 0;
    return gen * 100 + params;
  }
  // lyria-3.5 / 3-pro / 3-clip
  if (/lyria/i.test(s)) {
    const lm = s.match(/lyria-(\d+)(?:\.(\d+))?/i);
    return lm ? Number(lm[1]) * 1000 + (Number(lm[2]) || 0) * 100 : 0;
  }
  // robotics-er-2 -> 2000
  if (/robotics/i.test(s)) {
    const rb = s.match(/robotics-[a-z-]*?(\d+)(?:\.(\d+))?/i);
    return rb ? Number(rb[1]) * 1000 + (Number(rb[2]) || 0) : 0;
  }
  // 通用 gemini-X.Y / -X
  const gm = s.match(/gemini-(\d+)(?:\.(\d+))?/i);
  return gm ? Number(gm[1]) * 1000 + (Number(gm[2]) || 0) : 0;
}

function extractDateScore(id) {
  const s = String(id || '').toLowerCase();
  if (/latest$/.test(s)) return 999999;
  const my = s.match(/\b(\d{2})-(20\d{2})\b/);
  if (my) return Number(my[2]) * 100 + Number(my[1]);
  const ym = s.match(/\b(20\d{2})-(\d{2})\b/);
  if (ym) return Number(ym[1]) * 100 + Number(ym[2]);
  return 0;
}

function computeModelSortKey(model) {
  const id = String((model && model.id) || '').toLowerCase();
  const baseLabel = String((model && (model.baseLabel || model.label)) || id).toLowerCase();

  let tier = 46;
  let secondary = false;

  // 非主力沉底分区（tier 70+）
  if (/(?:^|-)image(?:$|-)|nano-banana/i.test(id)) {
    tier = 70;
    secondary = true;
  } else if (/^gemini-omni-/i.test(id)) {
    tier = 72;
    secondary = true;
  } else if (/^gemma-/i.test(id)) {
    tier = 74;
    secondary = true;
  } else if (/robotics|computer-use/i.test(id)) {
    tier = 76;
    secondary = true;
  } else if (/lyria/i.test(id)) {
    tier = 78;
    secondary = true;
  } else if (/transcribe|audio/i.test(id)) {
    tier = 79;
    secondary = true;
  } else if (/^gemini-4(?:\.\d+)?-carbon\b/i.test(id)) {
    tier = 10;
  } else if (/^gemini-4(?:\.\d+)?-neon\b/i.test(id)) {
    tier = 11;
  } else if (/^gemini-4(?:\.\d+)?-hydrogen\b/i.test(id)) {
    tier = 12;
  } else if (/^gemini-4(?:\.\d+)?-argon\b/i.test(id)) {
    tier = 13;
  } else if (/^gemini-4(?:\.\d+)?\b/i.test(id)) {
    tier = 15;
  } else if (/^gemini-3(?:\.\d+)?\b/i.test(id)) {
    tier = 20;
  } else if (/^gemini-2\.5\b/i.test(id)) {
    tier = 30;
  } else if (/^gemini-(?:pro|flash|flash-lite)-latest$/i.test(id)) {
    tier = 40;
  } else if (/^antigravity-/i.test(id)) {
    tier = 42;
  } else if (/^deep-research-/i.test(id)) {
    tier = 44;
  }

  let spec = 25;
  if (/customtools/i.test(id)) spec = 15;
  else if (/(?:^|-)pro(?:$|-)|\bmax\b/i.test(id)) spec = 10;
  else if (/(?:^|-)flash-lite(?:$|-)/i.test(id)) spec = 30;
  else if (/(?:^|-)flash(?:$|-)/i.test(id)) spec = 20;
  else if (/transcribe/i.test(id)) spec = 32;
  else if (/clip/i.test(id)) spec = 28;

  let stability = 0;
  if (/(?:^|-)exp(?:$|-)/i.test(id)) stability = 3;
  else if (/preview/i.test(id)) stability = 2;
  else if (/latest/i.test(id)) stability = 1;

  // 若 Nano Banana 家族以 baseLabel 为同系列兜底
  const version = extractVersionScore(id);
  const dateScore = extractDateScore(id);
  const isCustom = Boolean(model && model.isCustom);

  return {
    tier,
    secondary,
    version,
    spec,
    stability,
    dateScore,
    isCustom: isCustom ? 1 : 0,
    id,
    baseLabel,
  };
}

function compareModelKeys(a, b) {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.version !== b.version) return b.version - a.version;
  if (a.spec !== b.spec) return a.spec - b.spec;
  if (a.stability !== b.stability) return a.stability - b.stability;
  if (a.dateScore !== b.dateScore) return b.dateScore - a.dateScore;
  if (a.isCustom !== b.isCustom) return a.isCustom - b.isCustom;
  return a.id.localeCompare(b.id);
}

/**
 * 统一对模型列表进行优先级排序、标记非主力模型（isSecondary），
 * 并为同名模型自动附带简短 ID 消歧（保留 baseLabel 保证幂等）。
 */
function sortAndDisambiguateModels(models = []) {
  const list = (Array.isArray(models) ? models : [])
    .filter((m) => m && m.id)
    .map((m) => {
      const baseLabel = String(m.baseLabel || m.label || m.id).trim();
      const key = computeModelSortKey({ ...m, baseLabel });
      return {
        item: {
          ...m,
          baseLabel,
          isSecondary: key.secondary,
        },
        key,
      };
    });

  list.sort((a, b) => compareModelKeys(a.key, b.key));

  // 同名模型分组消歧
  const labelGroups = new Map();
  for (const row of list) {
    const k = row.item.baseLabel.toLowerCase();
    if (!labelGroups.has(k)) labelGroups.set(k, []);
    labelGroups.get(k).push(row.item);
  }

  for (const group of labelGroups.values()) {
    if (group.length <= 1) {
      group[0].label = group[0].baseLabel;
      continue;
    }
    // 尝试提取公共连字符前缀段（如 antigravity-preview-05-2026 -> 05-2026）
    const splitList = group.map((g) => String(g.id).split('-'));
    let commonLen = 0;
    const minSegs = Math.min(...splitList.map((s) => s.length));
    while (commonLen < minSegs) {
      const tok = splitList[0][commonLen];
      if (splitList.every((segs) => segs[commonLen] === tok)) {
        commonLen += 1;
      } else {
        break;
      }
    }
    const trimmedSuffixes = splitList.map((segs) => segs.slice(commonLen).join('-'));
    const canUseSuffix =
      commonLen > 0 &&
      trimmedSuffixes.every((s) => Boolean(s)) &&
      new Set(trimmedSuffixes.map((s) => s.toLowerCase())).size === group.length;

    group.forEach((g, idx) => {
      const shortId = canUseSuffix ? trimmedSuffixes[idx] : String(g.id).replace(/^gemini-/i, '');
      g.label = `${g.baseLabel} (${shortId})`;
    });
  }

  return list.map((row) => row.item);
}

/**
 * 拉取当前 API Key 实际可用的全量 Gemini 模型列表
 */
async function fetchAvailableModels({ apiKey, proxyUrl = '', baseUrl = DEFAULT_API_BASE } = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Error('尚未填写 GEMINI_API_KEY');
  }
  const cleanBase = String(baseUrl || DEFAULT_API_BASE).replace(/\/+$/, '');
  const res = await performHttpsRequest({
    targetUrl: `${cleanBase}/v1beta/models?pageSize=100`,
    method: 'GET',
    headers: {
      'x-goog-api-key': cleanKey,
      Accept: 'application/json',
    },
    proxyUrl,
    timeoutMs: 18000,
  });

  if (res.status < 200 || res.status >= 300) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const parsedErr = JSON.parse(res.bodyText);
      if (parsedErr && parsedErr.error && parsedErr.error.message) {
        errMsg = parsedErr.error.message;
      }
    } catch {
      // keep status
    }
    throw new Error(`拉取模型列表失败：${errMsg}`);
  }

  const json = JSON.parse(res.bodyText || '{}');
  const rawModels = Array.isArray(json.models) ? json.models : [];
  const filtered = rawModels
    .filter((m) => {
      if (!m || !m.name) return false;
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) return false;
      const shortId = m.name.replace(/^models\//, '');
      return !/embedding|imagen|veo|aqa|tts/i.test(shortId);
    })
    .map((m) => {
      const id = m.name.replace(/^models\//, '');
      return {
        id,
        label: m.displayName || id,
        baseLabel: m.displayName || id,
        group: 'api',
        description: String(m.description || '').slice(0, 120),
        contextLimit: Number(m.inputTokenLimit) || 1048576,
        outputLimit: Number(m.outputTokenLimit) || 65536,
        supportsThinking: Boolean(m.thinking) || /gemini-(2\.5|3|4)/i.test(id),
      };
    });

  return sortAndDisambiguateModels(filtered);
}

function createGeminiApiEngine({ baseUrl = DEFAULT_API_BASE } = {}) {
  const effectiveBase = String(baseUrl || DEFAULT_API_BASE).replace(/\/+$/, '');

  async function runSingleStreamTurn({
    apiKey,
    model,
    thinkingLevel,
    systemInstruction,
    contents,
    functionDeclarations,
    proxyUrl,
    signal,
    onEvent,
  }) {
    const url = `${effectiveBase}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const body = {
      contents,
      generationConfig: {
        temperature: 0.2,
        thinkingConfig: buildThinkingConfig(model, thinkingLevel),
      },
    };
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }
    if (Array.isArray(functionDeclarations) && functionDeclarations.length > 0) {
      body.tools = [{ functionDeclarations }];
    }

    let sseBuffer = '';
    let errorBuffer = '';
    let respStatus = 200;
    const rawModelParts = [];
    const functionCalls = [];
    let latestUsage = null;
    let finishReason = '';
    let finishMessage = '';
    let promptBlockReason = '';
    let hasText = false;
    let parseErrorCount = 0;

    const processSseFrame = (frameText) => {
      const dataLines = [];
      for (const line of frameText.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (!dataLines.length) return;
      const jsonStr = dataLines.join('\n').trim();
      if (!jsonStr || jsonStr === '[DONE]') return;

      let chunkObj = null;
      try {
        chunkObj = JSON.parse(jsonStr);
      } catch {
        parseErrorCount += 1;
        return;
      }
      if (chunkObj.promptFeedback && chunkObj.promptFeedback.blockReason) {
        promptBlockReason = String(chunkObj.promptFeedback.blockReason);
      }
      if (chunkObj.usageMetadata) {
        latestUsage = chunkObj.usageMetadata;
        if (typeof onEvent === 'function') {
          const prompt = Number(latestUsage.promptTokenCount) || 0;
          const out = Number(latestUsage.candidatesTokenCount) || 0;
          onEvent({
            type: 'context-usage',
            usedTokens: prompt + out,
            maxTokens: 1048576,
          });
        }
      }

      const candidate = Array.isArray(chunkObj.candidates) ? chunkObj.candidates[0] : null;
      if (candidate) {
        if (candidate.finishReason) {
          finishReason = String(candidate.finishReason);
        }
        if (candidate.finishMessage) {
          finishMessage = String(candidate.finishMessage);
        }
      }
      const parts = candidate && candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
      for (const p of parts) {
        if (!p || typeof p !== 'object') continue;
        // 完整保留原 part（包含 thoughtSignature）以便下轮 Function Response 回传
        rawModelParts.push(p);

        if (p.thought && typeof p.text === 'string' && p.text) {
          if (typeof onEvent === 'function') {
            onEvent({ type: 'thought', text: p.text });
          }
        } else if (typeof p.text === 'string' && p.text) {
          hasText = true;
          if (typeof onEvent === 'function') {
            onEvent({ type: 'text', text: p.text });
          }
        }
        if (p.functionCall && p.functionCall.name) {
          const rawCallId = typeof p.functionCall.id === 'string' ? p.functionCall.id : '';
          functionCalls.push({
            id: rawCallId || `call_${Date.now()}_${functionCalls.length}`,
            rawCallId,
            apiName: p.functionCall.name,
            args: p.functionCall.args && typeof p.functionCall.args === 'object' ? p.functionCall.args : {},
          });
        }
      }
    };

    await performHttpsRequest({
      targetUrl: url,
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      bodyStr: JSON.stringify(body),
      proxyUrl,
      timeoutMs: 120000,
      signal,
      onStreamChunk: (chunkText, statusCode) => {
        respStatus = statusCode;
        if (statusCode >= 400) {
          errorBuffer += chunkText;
          return;
        }
        sseBuffer = (sseBuffer + chunkText).replace(/\r\n/g, '\n');
        let sep = sseBuffer.indexOf('\n\n');
        while (sep !== -1) {
          const frame = sseBuffer.slice(0, sep);
          sseBuffer = sseBuffer.slice(sep + 2);
          processSseFrame(frame);
          sep = sseBuffer.indexOf('\n\n');
        }
      },
    });

    if (respStatus >= 400) {
      let msg = `Gemini API 请求失败 (HTTP ${respStatus})`;
      try {
        const parsed = JSON.parse(errorBuffer);
        if (parsed && parsed.error && parsed.error.message) {
          msg = parsed.error.message;
        }
      } catch {
        if (errorBuffer.trim()) msg = errorBuffer.trim().slice(0, 300);
      }
      const err = new Error(msg);
      err.status = respStatus;
      if (respStatus === 429) err.code = 'QUOTA_EXCEEDED';
      throw err;
    }

    const remainingSse = sseBuffer.replace(/\r\n/g, '\n');
    if (remainingSse.trim()) {
      processSseFrame(remainingSse);
    }

    return {
      rawModelParts,
      functionCalls,
      finishReason,
      finishMessage,
      promptBlockReason,
      hasText,
      parseErrorCount,
      usageMetadata: latestUsage || { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0 },
    };
  }

  /**
   * 运行完整单回合（含多轮 Function Calling 工具执行与审批闭环）
   */
  async function runTurn({
    apiKey,
    model = 'gemini-4-neon',
    thinkingLevel = 'medium',
    mode = 'code',
    systemInstruction = '',
    historyContents = [],
    promptText = '',
    attachments = [],
    mcpTools = [],
    proxyUrl = '',
    signal = null,
    maxToolRounds = 50,
    onEvent = null,
    onExecuteTool = null,
  } = {}) {
    const effectiveMaxToolRounds = Math.max(1, Math.min(200, Math.round(Number(maxToolRounds) || 50)));
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey) {
      const err = new Error('尚未配置 GEMINI_API_KEY，无法使用赠金原生 API 引擎。');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }

    let nameMap = new Map();
    let activeDeclarations = [];
    const rebuildDeclarations = (toolsList) => {
      // plan 模式统一按 risk === 'read' 过滤（含 load_tool_group / update_todo / ask_question / read_skill 等内置只读工具）
      const effectiveTools =
        mode === 'plan'
          ? (Array.isArray(toolsList) ? toolsList : []).filter((t) => t && t.risk === 'read')
          : toolsList;
      const built = buildFunctionDeclarations(effectiveTools);
      nameMap = built.nameMap;
      activeDeclarations = built.declarations;
    };
    rebuildDeclarations(mcpTools);

    const userParts = [];
    if (promptText) {
      userParts.push({ text: promptText });
    }
    for (const att of Array.isArray(attachments) ? attachments : []) {
      if (!att || !att.path) continue;
      if (att.isImage && fs.existsSync(att.path)) {
        try {
          userParts.push({
            inlineData: {
              mimeType: att.mimeType || 'image/png',
              data: fs.readFileSync(att.path).toString('base64'),
            },
          });
          continue;
        } catch {
          // ignore
        }
      }
      userParts.push({ text: `\n[附加文件: ${att.name || att.path} (${att.path})]` });
    }
    if (userParts.length === 0) {
      userParts.push({ text: '请开始。' });
    }

    const contents = [
      ...(Array.isArray(historyContents) ? historyContents : []),
      { role: 'user', parts: userParts },
    ];

    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalThoughtTokens = 0;
    let totalCachedTokens = 0;
    let totalEstimatedUsd = 0;
    let latestPromptTokens = 0;
    let hasVisibleText = false;
    let executedToolCount = 0;
    let lastFinishReason = '';
    let lastFinishMessage = '';
    let lastPromptBlockReason = '';
    let totalParseErrors = 0;
    let malformedRetryCount = 0;
    let hitMaxToolRounds = false;
    let pendingFinalSummary = false;

    let activeThinkingLevel = thinkingLevel;
    const callStreamWithXhighFallback = async (callArgs) => {
      try {
        return await runSingleStreamTurn({
          ...callArgs,
          thinkingLevel: activeThinkingLevel,
        });
      } catch (err) {
        const errMsg = String((err && err.message) || '');
        if (
          err &&
          err.status === 400 &&
          String(activeThinkingLevel || '').toLowerCase() === 'max' &&
          /gemini-4/i.test(String(model || '')) &&
          /xhigh|thinking|INVALID_ARGUMENT/i.test(errMsg)
        ) {
          activeThinkingLevel = 'high';
          if (typeof onEvent === 'function') {
            onEvent({
              type: 'status',
              text: '当前 Gemini 4 模型暂不支持 XHIGH 极致档，已自动降级为 HIGH 高思考档位继续...',
            });
          }
          return await runSingleStreamTurn({
            ...callArgs,
            thinkingLevel: activeThinkingLevel,
          });
        }
        throw err;
      }
    };

    for (let round = 0; round < effectiveMaxToolRounds; round++) {
      if (signal && signal.aborted) {
        const abortErr = new Error('已停止当前生成');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const turnRes = await callStreamWithXhighFallback({
        apiKey: cleanKey,
        model,
        systemInstruction,
        contents,
        functionDeclarations: activeDeclarations,
        proxyUrl,
        signal,
        onEvent,
      });

      const u = turnRes.usageMetadata || {};
      const pTok = Number(u.promptTokenCount) || 0;
      const cTok = Number(u.candidatesTokenCount) || 0;
      const tTok = Number(u.thoughtsTokenCount) || 0;
      const cacheTok = Number(u.cachedContentTokenCount) || 0;

      latestPromptTokens = pTok + cTok;
      totalPromptTokens += pTok;
      totalOutputTokens += cTok;
      totalThoughtTokens += tTok;
      totalCachedTokens += cacheTok;
      totalEstimatedUsd += estimateTurnCostUsd(model, u);
      totalParseErrors += Number(turnRes.parseErrorCount) || 0;
      if (turnRes.finishReason) lastFinishReason = turnRes.finishReason;
      if (turnRes.finishMessage) lastFinishMessage = turnRes.finishMessage;
      if (turnRes.promptBlockReason) lastPromptBlockReason = turnRes.promptBlockReason;
      if (turnRes.hasText) hasVisibleText = true;

      if (
        turnRes.functionCalls.length === 0 &&
        !turnRes.hasText &&
        (turnRes.finishReason === 'MALFORMED_FUNCTION_CALL' || turnRes.finishReason === 'UNEXPECTED_TOOL_CALL') &&
        malformedRetryCount < 1
      ) {
        malformedRetryCount += 1;
        const declaredNames = activeDeclarations.slice(0, 24).map((d) => d.name).join(', ');
        contents.push({
          role: 'model',
          parts: [{ text: '（上一次工具调用未能通过格式校验，准备按准确声明重新调用）' }],
        });
        contents.push({
          role: 'user',
          parts: [
            {
              text: `系统校验提示：你刚才发起的工具调用格式或名称不合法${
                turnRes.finishMessage ? `（${turnRes.finishMessage}）` : ''
              }。请严格仅从已声明的工具列表中选择完全匹配的函数名和参数名重新调用（例如读取文件请用 read_files 并传 path 参数，不要使用未声明的 read_file 或 file_path）。当前可用核心工具包括：${declaredNames}。请直接重新执行。`,
            },
          ],
        });
        continue;
      }

      if (turnRes.rawModelParts.length > 0) {
        contents.push({ role: 'model', parts: turnRes.rawModelParts });
      }

      if (turnRes.functionCalls.length === 0) {
        break;
      }

      const responseParts = [];
      for (const fc of turnRes.functionCalls) {
        const realToolName = nameMap.get(fc.apiName) || fc.apiName.replace(/__/g, '.');
        let toolExecResult = { ok: false, text: '未提供工具执行器' };
        if (typeof onExecuteTool === 'function') {
          toolExecResult = await onExecuteTool({
            callId: fc.id,
            toolName: realToolName,
            args: fc.args,
          });
        }
        executedToolCount += 1;
        const fnRespPayload = {
          name: fc.apiName,
          response: toolExecResult.ok
            ? { result: toolExecResult.text || '执行成功' }
            : { error: toolExecResult.text || '执行失败' },
        };
        if (fc.rawCallId) {
          fnRespPayload.id = fc.rawCallId;
        }
        responseParts.push({ functionResponse: fnRespPayload });
        if (Array.isArray(toolExecResult.images) && toolExecResult.images.length > 0) {
          const validImgs = toolExecResult.images.filter((img) => img && img.data).slice(0, 4);
          if (validImgs.length > 0) {
            responseParts.push({
              text: '以下是上述工具返回的视觉截图，请直接基于画面内容观察、核查并回答：',
            });
            for (const img of validImgs) {
              responseParts.push({
                inlineData: {
                  mimeType: img.mimeType || 'image/png',
                  data: img.data,
                },
              });
            }
          }
        }
        if (Array.isArray(toolExecResult.updatedTools)) {
          rebuildDeclarations(toolExecResult.updatedTools);
        }
      }
      contents.push({ role: 'user', parts: responseParts });
      if (round === effectiveMaxToolRounds - 1) {
        hitMaxToolRounds = true;
        pendingFinalSummary = true;
      }
    }

    if (pendingFinalSummary && !(signal && signal.aborted)) {
      const lastEntry = contents[contents.length - 1];
      const summaryDirective = {
        text: '本轮工具调用已达到步数上限，请勿再调用工具，直接用简体中文总结已完成的文件修改、命令或数据变更、验证结果，以及如仍有未完成事项的下一步建议。',
      };
      if (lastEntry && lastEntry.role === 'user' && Array.isArray(lastEntry.parts)) {
        lastEntry.parts.push(summaryDirective);
      } else {
        contents.push({ role: 'user', parts: [summaryDirective] });
      }

      const summaryRes = await runSingleStreamTurn({
        apiKey: cleanKey,
        model,
        thinkingLevel,
        systemInstruction,
        contents,
        functionDeclarations: [],
        proxyUrl,
        signal,
        onEvent,
      });

      const su = summaryRes.usageMetadata || {};
      const spTok = Number(su.promptTokenCount) || 0;
      const scTok = Number(su.candidatesTokenCount) || 0;
      const stTok = Number(su.thoughtsTokenCount) || 0;
      const scacheTok = Number(su.cachedContentTokenCount) || 0;

      latestPromptTokens = spTok + scTok;
      totalPromptTokens += spTok;
      totalOutputTokens += scTok;
      totalThoughtTokens += stTok;
      totalCachedTokens += scacheTok;
      totalEstimatedUsd += estimateTurnCostUsd(model, su);
      totalParseErrors += Number(summaryRes.parseErrorCount) || 0;
      if (summaryRes.finishReason) lastFinishReason = summaryRes.finishReason;
      if (summaryRes.finishMessage) lastFinishMessage = summaryRes.finishMessage;
      if (summaryRes.promptBlockReason) lastPromptBlockReason = summaryRes.promptBlockReason;
      if (summaryRes.hasText) hasVisibleText = true;
    }

    const usageSummary = {
      promptTokenCount: totalPromptTokens,
      candidatesTokenCount: totalOutputTokens,
      thoughtsTokenCount: totalThoughtTokens,
      cachedContentTokenCount: totalCachedTokens,
      latestContextTokens: latestPromptTokens,
    };
    return {
      usage: usageSummary,
      estimatedUsd: Number(totalEstimatedUsd.toFixed(6)),
      finishReason: lastFinishReason,
      finishMessage: lastFinishMessage,
      promptBlockReason: lastPromptBlockReason,
      hasVisibleText,
      executedToolCount,
      parseErrorCount: totalParseErrors,
      hitMaxToolRounds,
    };
  }

  /**
   * 轻量单次文本生成（无工具调用，用于长会话交接单提纯摘要）
   */
  async function generateText({
    apiKey,
    model = 'gemini-2.5-flash',
    systemInstruction = '',
    promptText = '',
    proxyUrl = '',
    timeoutMs = 45000,
    maxOutputTokens = 4096,
    signal = null,
  } = {}) {
    if (!apiKey) throw new Error('未配置 Gemini API Key');
    const url = `${effectiveBase}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const bodyObj = {
      contents: [{ role: 'user', parts: [{ text: String(promptText || '') }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens,
      },
    };
    const thinkingCfg = buildThinkingConfig(model, 'low');
    if (thinkingCfg) {
      thinkingCfg.includeThoughts = false;
      bodyObj.generationConfig.thinkingConfig = thinkingCfg;
    }
    if (systemInstruction) {
      bodyObj.systemInstruction = { parts: [{ text: String(systemInstruction) }] };
    }

    const res = await performHttpsRequest({
      targetUrl: url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      bodyStr: JSON.stringify(bodyObj),
      proxyUrl,
      timeoutMs,
      signal,
    });
    if (res.status < 200 || res.status >= 300) {
      let msg = `Gemini API 请求失败 (HTTP ${res.status})`;
      try {
        const j = JSON.parse(res.bodyText || '{}');
        if (j && j.error && j.error.message) msg = j.error.message;
      } catch {
        if (res.bodyText) msg = `${msg}: ${res.bodyText.slice(0, 260)}`;
      }
      throw new Error(msg);
    }

    const json = JSON.parse(res.bodyText || '{}');
    const candidate = Array.isArray(json.candidates) ? json.candidates[0] : null;
    const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : [];
    const text = parts
      .filter((p) => p && !p.thought && typeof p.text === 'string')
      .map((p) => p.text)
      .join('');
    const usage = json.usageMetadata || {};
    const usageSummary = {
      promptTokenCount: Number(usage.promptTokenCount) || 0,
      candidatesTokenCount: Number(usage.candidatesTokenCount) || 0,
      thoughtsTokenCount: Number(usage.thoughtsTokenCount) || 0,
      cachedContentTokenCount: Number(usage.cachedContentTokenCount) || 0,
      latestContextTokens: Number(usage.promptTokenCount) || 0,
    };
    return {
      text: String(text || '').trim(),
      usage: usageSummary,
      estimatedUsd: estimateTurnCostUsd(model, usageSummary),
    };
  }

  return {
    getDefaultModels: () => DEFAULT_API_MODELS.map((m) => ({ ...m })),
    fetchAvailableModels: (opts) => fetchAvailableModels({ ...opts, baseUrl: effectiveBase }),
    sortAndDisambiguateModels,
    runTurn,
    generateText,
  };
}

module.exports = {
  DEFAULT_API_BASE,
  DEFAULT_API_MODELS,
  createGeminiApiEngine,
  fetchAvailableModels,
  sortAndDisambiguateModels,
  isSecondaryModel,
  buildFunctionDeclarations,
  sanitizeSchemaForGemini,
  buildThinkingConfig,
  estimateTurnCostUsd,
};
