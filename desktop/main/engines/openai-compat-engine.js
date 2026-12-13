const fs = require('fs');
const http = require('http');
const https = require('https');
const tls = require('tls');
const { StringDecoder } = require('string_decoder');
const { URL } = require('url');

/**
 * 常用 OpenAI 兼容协议预设（5 通用一键预设 + 自定义）
 */
const COMPAT_PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    useProxy: false,
    needsKey: true,
    supportsReasoningEffort: true,
    contextLimit: 1000000,
    defaultModels: ['deepseek-flash', 'deepseek-v4-pro'],
    hint: '官网直连无需代理；deepseek-flash (V4.1) 与 deepseek-v4-pro 原生支持 1M 上下文、多轮思考流与 max 极致思考',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 (SiliconFlow)',
    baseUrl: 'https://api.siliconflow.cn/v1',
    useProxy: false,
    needsKey: true,
    supportsReasoningEffort: true,
    contextLimit: 1000000,
    defaultModels: ['deepseek-ai/DeepSeek-V4.1-Flash', 'deepseek-ai/DeepSeek-V4-Pro', 'zai-org/GLM-5.3'],
    hint: '国内聚合前沿开源旗舰，直连稳定；DeepSeek-V4 系列原生支持 1M 上下文与 reasoning_effort',
  },
  {
    id: 'dashscope',
    name: '阿里云百炼 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    useProxy: false,
    needsKey: true,
    supportsReasoningEffort: true,
    contextLimit: 1000000,
    defaultModels: ['qwen3-coder-plus', 'qwen3.7-plus', 'qwen-plus'],
    hint: '通义千问官方兼容接口（支持 1M 与思考档位）；专属业务空间可改为 https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    useProxy: true,
    needsKey: true,
    supportsReasoningEffort: true,
    contextLimit: 1000000,
    defaultModels: ['anthropic/claude-sonnet-5', 'openai/gpt-5.4', 'deepseek/deepseek-v4-flash'],
    hint: '聚合 Claude / GPT / DeepSeek 最新旗舰（1M 上下文与统一 reasoning_effort），国内建议经代理访问',
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    useProxy: false,
    needsKey: false,
    supportsReasoningEffort: true,
    contextLimit: 131072,
    defaultModels: ['qwen3-coder:30b', 'glm-4.7-flash'],
    hint: '本机离线推理免 Key（127.0.0.1 始终直连）；Ollama /v1 已原生支持 reasoning_effort 思考档位',
  },
  {
    id: 'custom',
    name: '自定义渠道',
    baseUrl: '',
    useProxy: false,
    needsKey: true,
    supportsReasoningEffort: false,
    contextLimit: 131072,
    defaultModels: [],
    hint: '支持 vLLM、LM Studio、OneAPI 等任意标准 OpenAI /v1 协议端点',
  },
];

function stripIpv6Brackets(hostname) {
  return String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
}

function isLoopbackHost(hostname) {
  const host = stripIpv6Brackets(hostname);
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isPrivateNetworkHost(hostname) {
  const host = stripIpv6Brackets(hostname);
  if (isLoopbackHost(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * 校验并规范化 OpenAI 兼容渠道 Base URL
 * - 仅允许 https:// 或 本机/局域网 http://
 * - 自动去除末尾多余斜杠以及误填的 /chat/completions 或 /models 后缀
 */
function normalizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('Base URL 不能为空');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Base URL 格式无效，请填写完整 URL（例如 https://api.deepseek.com/v1）');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Base URL 仅支持 HTTPS 或本机/局域网 HTTP 协议');
  }
  if (parsed.protocol === 'http:' && !isPrivateNetworkHost(parsed.hostname)) {
    throw new Error('公网渠道仅支持 HTTPS 协议；HTTP 仅限 localhost / 127.0.0.1 或局域网内网地址');
  }
  let cleanPath = String(parsed.pathname || '').replace(/\/+$/, '');
  cleanPath = cleanPath.replace(/\/(?:chat\/completions|models)$/i, '').replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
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
 * 发起支持直连与 HTTP CONNECT 隧道代理的兼容协议 HTTP(S) 请求
 */
function performCompatHttpRequest({
  targetUrl,
  method = 'GET',
  headers = {},
  bodyStr = '',
  proxyUrl = '',
  useProxy = false,
  timeoutMs = 30000,
  signal = null,
  onStreamChunk = null,
} = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error(`请求地址无效：${targetUrl}`));
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const effectiveProxy = useProxy ? resolveProxyUrl(proxyUrl) : '';
    const shouldProxy = Boolean(effectiveProxy && !isLoopbackHost(parsed.hostname));

    const reqHeaders = { ...headers };
    if (bodyStr) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(bodyStr, 'utf8'));
    }

    let settled = false;
    let activeReq = null;
    let activeTunnel = null;
    let activeTls = null;

    const cleanupSignals = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      cleanupSignals();
      reject(err);
    };

    const onAbort = () => {
      try {
        if (activeReq) activeReq.destroy(new Error('ABORTED'));
        if (activeTls) activeTls.destroy();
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

    function sendOverOptions(transport, reqOpts) {
      activeReq = transport.request(reqOpts, (res) => {
        const chunks = [];
        const utf8Decoder = typeof onStreamChunk === 'function' ? new StringDecoder('utf8') : null;
        res.on('data', (chunk) => {
          if (utf8Decoder) {
            const textChunk = utf8Decoder.write(chunk);
            if (textChunk) {
              onStreamChunk(textChunk, res.statusCode || 200, res.headers);
            }
          } else {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          if (utf8Decoder) {
            const tail = utf8Decoder.end();
            if (tail) {
              onStreamChunk(tail, res.statusCode || 200, res.headers);
            }
          }
          cleanupSignals();
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            bodyText: chunks.length ? Buffer.concat(chunks).toString('utf8') : '',
          });
        });
        res.on('error', (err) => {
          finishError(err);
        });
      });

      activeReq.on('timeout', () => {
        activeReq.destroy(new Error(`请求 ${parsed.pathname} 超时`));
      });
      activeReq.on('error', (err) => {
        finishError(err);
      });

      if (bodyStr) activeReq.write(bodyStr, 'utf8');
      activeReq.end();
    }

    if (!shouldProxy) {
      sendOverOptions(isHttps ? https : http, {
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

    let proxyParsed;
    try {
      proxyParsed = new URL(effectiveProxy.includes('://') ? effectiveProxy : `http://${effectiveProxy}`);
    } catch {
      finishError(new Error(`代理地址格式无效：${effectiveProxy}`));
      return;
    }

    if (!isHttps) {
      sendOverOptions(http, {
        hostname: proxyParsed.hostname,
        port: proxyParsed.port ? Number(proxyParsed.port) : 8080,
        path: parsed.href,
        method,
        headers: { ...reqHeaders, Host: parsed.host },
        timeout: timeoutMs,
      });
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

    connectReq.on('timeout', () => {
      connectReq.destroy(new Error(`连接代理 ${effectiveProxy} 超时`));
    });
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
      activeTls = tlsSocket;
      tlsSocket.on('error', (err) => finishError(err));
      sendOverOptions(https, {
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
      finishError(new Error(`无法连接网络代理 ${effectiveProxy}: ${err.message}`));
    });
    connectReq.end();
  });
}

/**
 * 递归清洗为 OpenAI Function Calling 兼容的标准小写 JSON Schema
 */
function sanitizeSchemaForOpenAi(rawSchema, depth = 0) {
  if (!rawSchema || typeof rawSchema !== 'object' || depth > 8) {
    return { type: 'string' };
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

  const lowerType = String(rawType).toLowerCase();
  const allowedTypes = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
  const finalType = allowedTypes.has(lowerType) ? lowerType : 'string';

  const result = { type: finalType };
  if (typeof source.description === 'string' && source.description.trim()) {
    result.description = source.description.trim().slice(0, 500);
  }
  if (Array.isArray(source.enum) && source.enum.length > 0 && (finalType === 'string' || finalType === 'number' || finalType === 'integer')) {
    result.enum = source.enum.slice(0, 40);
  }

  if (finalType === 'array') {
    result.items = sanitizeSchemaForOpenAi(source.items || { type: 'string' }, depth + 1);
  } else if (finalType === 'object') {
    const props = {};
    if (source.properties && typeof source.properties === 'object') {
      for (const [k, v] of Object.entries(source.properties)) {
        props[k] = sanitizeSchemaForOpenAi(v, depth + 1);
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

function encodeOpenAiToolName(mcpName) {
  let s = String(mcpName || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!/^[a-zA-Z_]/.test(s)) {
    s = `fn_${s}`;
  }
  return s.slice(0, 64);
}

function buildOpenAiTools(mcpTools = []) {
  const nameMap = new Map();
  const tools = [];
  const validTools = (Array.isArray(mcpTools) ? mcpTools : []).filter((t) => t && t.name);

  const shortCounts = new Map();
  const shortNames = validTools.map((t) => {
    const rawName = String(t.name);
    const shortPart = rawName.includes('.') ? rawName.split('.').slice(1).join('_') : rawName;
    const safeShort = encodeOpenAiToolName(shortPart);
    shortCounts.set(safeShort, (shortCounts.get(safeShort) || 0) + 1);
    return safeShort;
  });

  const usedApiNames = new Set();
  for (let i = 0; i < validTools.length; i += 1) {
    const t = validTools[i];
    const rawName = String(t.name);
    const safeShort = shortNames[i];
    let apiName = (shortCounts.get(safeShort) || 0) === 1 ? safeShort : encodeOpenAiToolName(rawName);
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
    const fullEncoded = encodeOpenAiToolName(rawName);
    if (!nameMap.has(fullEncoded)) nameMap.set(fullEncoded, rawName);

    const cleanedParams = sanitizeSchemaForOpenAi(t.inputSchema || { type: 'object', properties: {} });
    const parameters =
      cleanedParams.type === 'object'
        ? cleanedParams
        : { type: 'object', properties: {} };

    tools.push({
      type: 'function',
      function: {
        name: apiName,
        description: String(t.description || rawName).slice(0, 600),
        parameters,
      },
    });
  }
  return { tools, nameMap };
}

/**
 * 将工作台通用历史记录（Gemini contents 格式）无损转为 OpenAI messages[]
 */
function convertHistoryToOpenAiMessages(systemInstruction = '', historyContents = [], promptText = '', attachments = []) {
  const messages = [];
  const cleanSys = String(systemInstruction || '').trim();
  if (cleanSys) {
    messages.push({ role: 'system', content: cleanSys });
  }

  const pushMessageMerged = (role, contentItems) => {
    if (!Array.isArray(contentItems) || contentItems.length === 0) return;
    const hasImage = contentItems.some((c) => c && c.type === 'image_url');
    const finalContent = hasImage
      ? contentItems
      : contentItems
          .filter((c) => c && c.type === 'text' && c.text)
          .map((c) => c.text)
          .join('\n');
    if (!finalContent || (Array.isArray(finalContent) && finalContent.length === 0)) return;

    const prev = messages[messages.length - 1];
    if (prev && prev.role === role && role !== 'system') {
      if (typeof prev.content === 'string' && typeof finalContent === 'string') {
        prev.content = `${prev.content}\n\n${finalContent}`;
      } else {
        const prevArr = typeof prev.content === 'string' ? [{ type: 'text', text: prev.content }] : prev.content;
        const curArr = typeof finalContent === 'string' ? [{ type: 'text', text: finalContent }] : finalContent;
        prev.content = [...prevArr, ...curArr];
      }
      return;
    }
    messages.push({ role, content: finalContent });
  };

  for (const item of Array.isArray(historyContents) ? historyContents : []) {
    if (!item || !Array.isArray(item.parts)) continue;
    const role = item.role === 'model' ? 'assistant' : 'user';
    const contentItems = [];
    for (const p of item.parts) {
      if (!p) continue;
      if (p.thought === true) continue;
      if (typeof p.text === 'string' && p.text) {
        contentItems.push({ type: 'text', text: p.text });
      } else if (role === 'user' && p.inlineData && p.inlineData.data) {
        const mime = p.inlineData.mimeType || 'image/png';
        contentItems.push({
          type: 'image_url',
          image_url: { url: `data:${mime};base64,${p.inlineData.data}` },
        });
      }
    }
    pushMessageMerged(role, contentItems);
  }

  const curItems = [];
  if (promptText) {
    curItems.push({ type: 'text', text: String(promptText) });
  }
  for (const att of Array.isArray(attachments) ? attachments : []) {
    if (!att || !att.path) continue;
    if (att.isImage && fs.existsSync(att.path)) {
      try {
        const b64 = fs.readFileSync(att.path).toString('base64');
        const mime = att.mimeType || 'image/png';
        curItems.push({
          type: 'image_url',
          image_url: { url: `data:${mime};base64,${b64}` },
        });
        continue;
      } catch {
        // ignore read error
      }
    }
    curItems.push({ type: 'text', text: `\n[附加文件: ${att.name || att.path} (${att.path})]` });
  }
  if (curItems.length === 0) {
    curItems.push({ type: 'text', text: '请开始。' });
  }
  pushMessageMerged('user', curItems);
  return messages;
}

/**
 * 流式 <think>...</think> 拆解状态机（安全处理跨 chunk 截断的标签）
 */
function createThinkStreamParser(onThought, onText) {
  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';
  let inThink = false;
  let buffer = '';

  const trailingPrefixLen = (str, tag) => {
    const maxCheck = Math.min(str.length, tag.length - 1);
    for (let k = maxCheck; k >= 1; k -= 1) {
      if (str.endsWith(tag.slice(0, k))) {
        return k;
      }
    }
    return 0;
  };

  const push = (chunk) => {
    const s = String(chunk || '');
    if (!s) return;
    buffer += s;
    while (buffer.length > 0) {
      if (!inThink) {
        const idx = buffer.indexOf(OPEN_TAG);
        if (idx >= 0) {
          if (idx > 0 && typeof onText === 'function') {
            onText(buffer.slice(0, idx));
          }
          buffer = buffer.slice(idx + OPEN_TAG.length);
          inThink = true;
          continue;
        }
        const holdLen = trailingPrefixLen(buffer, OPEN_TAG);
        const safeLen = buffer.length - holdLen;
        if (safeLen > 0 && typeof onText === 'function') {
          onText(buffer.slice(0, safeLen));
        }
        buffer = buffer.slice(safeLen);
        break;
      } else {
        const idx = buffer.indexOf(CLOSE_TAG);
        if (idx >= 0) {
          if (idx > 0 && typeof onThought === 'function') {
            onThought(buffer.slice(0, idx));
          }
          buffer = buffer.slice(idx + CLOSE_TAG.length);
          inThink = false;
          continue;
        }
        const holdLen = trailingPrefixLen(buffer, CLOSE_TAG);
        const safeLen = buffer.length - holdLen;
        if (safeLen > 0 && typeof onThought === 'function') {
          onThought(buffer.slice(0, safeLen));
        }
        buffer = buffer.slice(safeLen);
        break;
      }
    }
  };

  const flush = () => {
    if (!buffer) return;
    const rem = buffer;
    buffer = '';
    if (inThink) {
      if (typeof onThought === 'function') onThought(rem);
    } else if (typeof onText === 'function') {
      onText(rem);
    }
  };

  return { push, flush };
}

function stripThinkTags(rawText) {
  return String(rawText || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function parseToolArgumentsJson(rawArgsStr) {
  const s = String(rawArgsStr || '').trim();
  if (!s) return { ok: true, args: {} };
  const tryParse = (txt) => {
    const parsed = JSON.parse(txt);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, args: parsed };
    }
    return null;
  };
  try {
    const res = tryParse(s);
    if (res) return res;
  } catch {
    // try soft cleanup
  }
  const cleaned = s
    .replace(/^```(?:json)?\s*\r?\n?/i, '')
    .replace(/\r?\n?```\s*$/i, '')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
  try {
    const res = tryParse(cleaned);
    if (res) return res;
  } catch {
    // still invalid
  }
  return { ok: false, args: {}, raw: s };
}

function formatCompatHttpError(status, rawBody = '', { model = '', hasImageInput = false } = {}) {
  let detail = '';
  try {
    const parsed = JSON.parse(rawBody || '{}');
    detail =
      (parsed && parsed.error && parsed.error.message) ||
      (parsed && parsed.message) ||
      '';
  } catch {
    detail = '';
  }
  if (!detail && rawBody) {
    detail = String(rawBody).replace(/\s+/g, ' ').trim().slice(0, 220);
  }
  const suffix = detail ? `（${detail.slice(0, 220)}）` : '';

  if (status === 401 || status === 403) {
    return `兼容渠道鉴权失败（HTTP ${status}），请检查 API Key 是否正确、有效或账户余额充足${suffix}`;
  }
  if (status === 404) {
    return `接口或模型未找到（HTTP 404，当前模型 ${model || '--'}），请确认 Base URL 是否完整（通常含 /v1）或所选模型 ID 是否可用${suffix}`;
  }
  if (status === 429) {
    return `兼容渠道触发请求频率限制或配额耗尽（HTTP 429），请稍后点击「重试」或切换其他模型${suffix}`;
  }
  if (
    status === 400 &&
    (hasImageInput || /image_url|vision|multimodal|image input|does not support image/i.test(detail)) &&
    /image|vision|multimodal|content.*array|expected.*string/i.test(detail)
  ) {
    return `当前兼容模型（${model || '纯文本模型'}）不支持图片输入，请移除图片附件或切换支持视觉理解的模型${suffix}`;
  }
  if (status === 400) {
    return `兼容渠道请求参数被拒绝（HTTP 400）${suffix}`;
  }
  if (status >= 500) {
    return `兼容渠道服务端暂时异常（HTTP ${status}），请稍后重试${suffix}`;
  }
  return `兼容渠道请求失败（HTTP ${status}）${suffix}`;
}

function isNonChatModelId(id) {
  const low = String(id || '').toLowerCase();
  if (!low) return true;
  return (
    /(^|[-_/])(embedding|embed|rerank|reranker|whisper|tts|moderation|bge-)([-_/]|$)/.test(low) ||
    low.includes('dall-e') ||
    low.includes('text-embedding') ||
    low.includes('speech-to-text') ||
    low.includes('text-to-speech')
  );
}

/**
 * 拉取 OpenAI 兼容渠道可用模型列表 GET <baseUrl>/models
 */
async function fetchAvailableCompatModels({
  baseUrl,
  apiKey = '',
  proxyUrl = '',
  useProxy = false,
  timeoutMs = 15000,
} = {}) {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const url = `${cleanBase}/models`;
  const headers = { Accept: 'application/json' };
  const cleanKey = String(apiKey || '').trim();
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

  let res;
  try {
    res = await performCompatHttpRequest({
      targetUrl: url,
      method: 'GET',
      headers,
      proxyUrl,
      useProxy,
      timeoutMs,
    });
  } catch (err) {
    if (err && err.code === 'ECONNREFUSED') {
      throw new Error(`无法连接到服务地址 ${cleanBase}（连接被拒绝，请确认本地服务或端口已启动）`);
    }
    throw err;
  }

  if (res.status < 200 || res.status >= 300) {
    const err = new Error(formatCompatHttpError(res.status, res.bodyText, {}));
    err.status = res.status;
    throw err;
  }

  let parsed = {};
  try {
    parsed = JSON.parse(res.bodyText || '{}');
  } catch {
    throw new Error('接口返回的模型列表不是合法 JSON');
  }
  const rawList = Array.isArray(parsed.data)
    ? parsed.data
    : Array.isArray(parsed.models)
    ? parsed.models
    : [];

  const dedup = new Map();
  for (const item of rawList) {
    const id = typeof item === 'string' ? item.trim() : String((item && (item.id || item.name)) || '').trim();
    if (!id || isNonChatModelId(id)) continue;
    if (!dedup.has(id)) {
      dedup.set(id, {
        id,
        label: id,
        ownedBy: (item && item.owned_by) || '',
      });
    }
  }
  return Array.from(dedup.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function createOpenAiCompatEngine() {
  async function runSingleStreamTurn({
    baseUrl,
    apiKey = '',
    model,
    thinkingLevel = 'medium',
    supportsReasoningEffort = false,
    includeReasoningEffort = true,
    messages = [],
    openAiTools = [],
    includeStreamOptions = true,
    proxyUrl = '',
    useProxy = false,
    contextLimit = 131072,
    hasImageInput = false,
    signal = null,
    onEvent = null,
  }) {
    const targetUrl = `${baseUrl}/chat/completions`;
    const bodyObj = {
      model,
      messages,
      stream: true,
    };
    if (includeStreamOptions) {
      bodyObj.stream_options = { include_usage: true };
    }
    if (Array.isArray(openAiTools) && openAiTools.length > 0) {
      bodyObj.tools = openAiTools;
      bodyObj.tool_choice = 'auto';
    }
    if (supportsReasoningEffort && includeReasoningEffort) {
      const lv = String(thinkingLevel || '').toLowerCase();
      if (lv === 'off') {
        bodyObj.reasoning_effort = 'none';
      } else if (lv === 'low' || lv === 'medium' || lv === 'high' || lv === 'max') {
        bodyObj.reasoning_effort = lv;
      }
    }

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    let sseBuffer = '';
    let errorBuffer = '';
    let rawFallbackBuffer = '';
    let respStatus = 0;
    let sawSseData = false;
    let finishReason = '';
    let hasVisibleText = false;
    let roundReasoningContent = '';
    let usageSummary = null;
    const toolCallMap = new Map(); // index -> { index, id, name, arguments }

    const emitThought = (delta) => {
      if (!delta) return;
      roundReasoningContent += delta;
      if (typeof onEvent === 'function') onEvent({ type: 'thought', text: delta });
    };
    const emitText = (delta) => {
      if (!delta) return;
      if (delta.trim()) hasVisibleText = true;
      if (typeof onEvent === 'function') onEvent({ type: 'text', text: delta });
    };
    const thinkParser = createThinkStreamParser(emitThought, emitText);

    const consumeParsedPayload = (payload) => {
      if (!payload || typeof payload !== 'object') return;
      if (payload.usage && typeof payload.usage === 'object') {
        const u = payload.usage;
        const promptTokens = Number(u.prompt_tokens) || 0;
        const completionTokens = Number(u.completion_tokens) || 0;
        const reasoningTokens = Number(u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0;
        const cachedTokens = Number(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
        usageSummary = {
          promptTokenCount: promptTokens,
          candidatesTokenCount: completionTokens,
          thoughtsTokenCount: reasoningTokens,
          cachedContentTokenCount: cachedTokens,
          latestContextTokens: promptTokens + completionTokens,
        };
        if (typeof onEvent === 'function' && promptTokens > 0) {
          onEvent({
            type: 'context-usage',
            usedTokens: promptTokens,
            maxTokens: Number(contextLimit) || 131072,
          });
        }
      }

      const choices = Array.isArray(payload.choices) ? payload.choices : [];
      const choice = choices[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = String(choice.finish_reason);

      const delta = choice.delta || choice.message || {};
      const reasoningChunk = delta.reasoning_content || delta.reasoning;
      if (typeof reasoningChunk === 'string' && reasoningChunk) {
        emitThought(reasoningChunk);
      }
      if (typeof delta.content === 'string' && delta.content) {
        thinkParser.push(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          if (!tc) continue;
          const idx = Number.isFinite(Number(tc.index)) ? Number(tc.index) : toolCallMap.size;
          let entry = toolCallMap.get(idx);
          if (!entry) {
            entry = {
              index: idx,
              id: '',
              name: '',
              arguments: '',
            };
            toolCallMap.set(idx, entry);
          }
          if (tc.id && !entry.id) entry.id = String(tc.id);
          if (tc.function && typeof tc.function.name === 'string' && tc.function.name) {
            entry.name += tc.function.name;
          }
          if (tc.function && typeof tc.function.arguments === 'string') {
            entry.arguments += tc.function.arguments;
          }
        }
      }
    };

    const processSseFrame = (frameText) => {
      const lines = frameText.split(/\r?\n/);
      const dataLines = [];
      for (const ln of lines) {
        if (ln.startsWith('data:')) {
          dataLines.push(ln.slice(5).replace(/^ /, ''));
        }
      }
      if (dataLines.length === 0) return;
      sawSseData = true;
      const payloadStr = dataLines.join('\n').trim();
      if (!payloadStr || payloadStr === '[DONE]') return;
      try {
        consumeParsedPayload(JSON.parse(payloadStr));
      } catch {
        // 忽略非 JSON SSE 心跳/注释分包
      }
    };

    try {
      await performCompatHttpRequest({
        targetUrl,
        method: 'POST',
        headers,
        bodyStr: JSON.stringify(bodyObj),
        proxyUrl,
        useProxy,
        timeoutMs: 120000,
        signal,
        onStreamChunk: (chunkText, statusCode) => {
          respStatus = statusCode;
          if (statusCode >= 400) {
            errorBuffer += chunkText;
            return;
          }
          if (!sawSseData && rawFallbackBuffer.length < 262144) {
            rawFallbackBuffer += chunkText;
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
    } catch (err) {
      if (err && err.code === 'ECONNREFUSED') {
        throw new Error(`无法连接到服务地址 ${baseUrl}（连接被拒绝，请确认本地服务或端口已启动）`);
      }
      throw err;
    }

    if (respStatus >= 400) {
      const err = new Error(formatCompatHttpError(respStatus, errorBuffer, { model, hasImageInput }));
      err.status = respStatus;
      err.rawBody = errorBuffer;
      if (respStatus === 429) err.code = 'QUOTA_EXCEEDED';
      throw err;
    }

    const remainingSse = sseBuffer.replace(/\r\n/g, '\n');
    if (remainingSse.trim()) {
      processSseFrame(remainingSse);
    }

    // 兜底：部分兼容实现忽略 stream:true 直接返回 JSON 对象
    if (!sawSseData && rawFallbackBuffer.trim().startsWith('{')) {
      try {
        consumeParsedPayload(JSON.parse(rawFallbackBuffer));
      } catch {
        // ignore
      }
    }

    thinkParser.flush();

    const orderedToolCalls = Array.from(toolCallMap.values())
      .sort((a, b) => a.index - b.index)
      .filter((tc) => tc.name);

    return {
      toolCalls: orderedToolCalls,
      reasoningContent: roundReasoningContent,
      finishReason,
      hasVisibleText,
      usageMetadata: usageSummary || {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
        thoughtsTokenCount: 0,
        cachedContentTokenCount: 0,
        latestContextTokens: 0,
      },
    };
  }

  async function runTurn({
    baseUrl,
    apiKey = '',
    model,
    thinkingLevel = 'medium',
    supportsReasoningEffort = false,
    mode = 'code',
    systemInstruction = '',
    historyContents = [],
    promptText = '',
    attachments = [],
    mcpTools = [],
    proxyUrl = '',
    useProxy = false,
    contextLimit = 131072,
    maxToolRounds = 50,
    signal = null,
    onEvent = null,
    onExecuteTool = null,
  } = {}) {
    const cleanBase = normalizeBaseUrl(baseUrl);
    const cleanModel = String(model || '').trim();
    if (!cleanModel) {
      throw new Error('未指定兼容模型 ID');
    }
    const effectiveMaxToolRounds = Math.max(1, Math.min(200, Math.round(Number(maxToolRounds) || 50)));
    const cleanKey = String(apiKey || '').trim();

    let nameMap = new Map();
    let activeTools = [];
    const rebuildTools = (toolsList) => {
      const effectiveTools =
        mode === 'plan'
          ? (Array.isArray(toolsList) ? toolsList : []).filter((t) => t && t.risk === 'read')
          : toolsList;
      const built = buildOpenAiTools(effectiveTools);
      nameMap = built.nameMap;
      activeTools = built.tools;
    };
    rebuildTools(mcpTools);

    const stripImagesFromMessages = (msgs = []) =>
      (Array.isArray(msgs) ? msgs : []).map((m) => {
        if (!m || !Array.isArray(m.content)) return m;
        const parts = [];
        for (const part of m.content) {
          if (part && part.type === 'image_url') {
            parts.push('[当前兼容模型不支持图片输入，已省略截图，请仅依据文字上下文继续]');
          } else if (part && part.type === 'text' && part.text) {
            parts.push(part.text);
          }
        }
        return {
          ...m,
          content: parts.join('\n') || '请继续。',
        };
      });

    const messages = convertHistoryToOpenAiMessages(systemInstruction, historyContents, promptText, attachments);
    let hasImageInput =
      (Array.isArray(attachments) && attachments.some((a) => a && a.isImage)) ||
      messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c && c.type === 'image_url'));

    let allowStreamOptions = true;
    let allowReasoningEffort = Boolean(supportsReasoningEffort);
    let effectiveThinkingLevel = String(thinkingLevel || 'medium').toLowerCase();
    let stripImages = false;
    let totalPromptTokens = 0;
    let totalOutputTokens = 0;
    let totalThoughtTokens = 0;
    let totalCachedTokens = 0;
    let latestPromptTokens = 0;
    let hasVisibleText = false;
    let executedToolCount = 0;
    let parseErrorCount = 0;
    let lastFinishReason = '';
    let hitMaxToolRounds = false;
    let pendingFinalSummary = false;

    const invokeStreamWithFallback = async (toolsPayload) => {
      let roundVisibleText = '';
      const wrappedOnEvent = (ev) => {
        if (ev && ev.type === 'text' && ev.text) {
          roundVisibleText += ev.text;
        }
        if (typeof onEvent === 'function') onEvent(ev);
      };
      for (let attempt = 0; attempt < 5; attempt += 1) {
        roundVisibleText = '';
        try {
          const payloadMessages = stripImages ? stripImagesFromMessages(messages) : messages;
          const res = await runSingleStreamTurn({
            baseUrl: cleanBase,
            apiKey: cleanKey,
            model: cleanModel,
            thinkingLevel: effectiveThinkingLevel,
            supportsReasoningEffort,
            includeReasoningEffort: allowReasoningEffort,
            messages: payloadMessages,
            openAiTools: toolsPayload,
            includeStreamOptions: allowStreamOptions,
            proxyUrl,
            useProxy,
            contextLimit,
            hasImageInput: hasImageInput && !stripImages,
            signal,
            onEvent: wrappedOnEvent,
          });
          return { ...res, roundVisibleText };
        } catch (err) {
          const errDetail = String((err && (err.rawBody || err.message)) || '');
          if (
            allowStreamOptions &&
            err &&
            err.status === 400 &&
            /stream_options|include_usage|unknown|unrecognized/i.test(errDetail)
          ) {
            allowStreamOptions = false;
            continue;
          }
          if (
            allowReasoningEffort &&
            err &&
            err.status === 400 &&
            /reasoning_effort|effort|invalid.*(none|max)|unsupported.*value/i.test(errDetail)
          ) {
            if (effectiveThinkingLevel === 'max') {
              effectiveThinkingLevel = 'high';
            } else {
              allowReasoningEffort = false;
            }
            continue;
          }
          if (
            hasImageInput &&
            !stripImages &&
            err &&
            err.status === 400 &&
            /image_url|vision|multimodal|image.*not.*support|does not support image|content.*must be.*string/i.test(errDetail)
          ) {
            stripImages = true;
            continue;
          }
          throw err;
        }
      }
      throw new Error('兼容渠道请求失败');
    };

    for (let round = 0; round < effectiveMaxToolRounds; round += 1) {
      if (signal && signal.aborted) {
        const abortErr = new Error('已停止当前生成');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const turnRes = await invokeStreamWithFallback(activeTools);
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
      if (turnRes.finishReason) lastFinishReason = turnRes.finishReason;
      if (turnRes.hasVisibleText) hasVisibleText = true;

      if (turnRes.toolCalls.length === 0) {
        if (turnRes.roundVisibleText) {
          messages.push({ role: 'assistant', content: turnRes.roundVisibleText });
        }
        break;
      }

      const openAiAssistantToolCalls = turnRes.toolCalls.map((tc, idx) => ({
        id: tc.id || `call_${Date.now()}_${round}_${idx}`,
        type: 'function',
        function: {
          name: tc.name,
          arguments: tc.arguments || '{}',
        },
      }));

      const assistantToolMsg = {
        role: 'assistant',
        content: turnRes.roundVisibleText ? turnRes.roundVisibleText : null,
        tool_calls: openAiAssistantToolCalls,
      };
      if (turnRes.reasoningContent) {
        assistantToolMsg.reasoning_content = turnRes.reasoningContent;
      }
      messages.push(assistantToolMsg);

      const pendingImages = [];
      for (const tc of openAiAssistantToolCalls) {
        const parsedArgs = parseToolArgumentsJson(tc.function.arguments);
        const realToolName = nameMap.get(tc.function.name) || tc.function.name.replace(/__/g, '.');
        let toolExecResult = { ok: false, text: '未提供工具执行器' };

        if (!parsedArgs.ok) {
          parseErrorCount += 1;
          toolExecResult = {
            ok: false,
            text: `参数 JSON 解析失败，请确保提供合法的 JSON 对象参数（原始参数片段：${String(parsedArgs.raw || '').slice(0, 120)}）`,
          };
        } else if (typeof onExecuteTool === 'function') {
          toolExecResult = await onExecuteTool({
            callId: tc.id,
            toolName: realToolName,
            args: parsedArgs.args,
          });
        }

        executedToolCount += 1;
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: String((toolExecResult && toolExecResult.text) || (toolExecResult && toolExecResult.ok ? '执行成功' : '执行失败')),
        });

        if (toolExecResult && Array.isArray(toolExecResult.images) && toolExecResult.images.length > 0) {
          for (const img of toolExecResult.images) {
            if (img && img.data && pendingImages.length < 4) {
              pendingImages.push(img);
            }
          }
        }
        if (toolExecResult && Array.isArray(toolExecResult.updatedTools)) {
          rebuildTools(toolExecResult.updatedTools);
        }
      }

      if (pendingImages.length > 0) {
        hasImageInput = true;
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: '以下是上述工具返回的视觉截图，请直接基于画面内容观察、核查并回答：' },
            ...pendingImages.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType || 'image/png'};base64,${img.data}` },
            })),
          ],
        });
      }

      if (round === effectiveMaxToolRounds - 1) {
        hitMaxToolRounds = true;
        pendingFinalSummary = true;
      }
    }

    if (pendingFinalSummary && !(signal && signal.aborted)) {
      messages.push({
        role: 'user',
        content: '本轮工具调用已达到步数上限，请勿再调用工具，直接用简体中文总结已完成的文件修改、命令或数据变更、验证结果，以及如仍有未完成事项的下一步建议。',
      });
      const summaryRes = await invokeStreamWithFallback([]);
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
      if (summaryRes.finishReason) lastFinishReason = summaryRes.finishReason;
      if (summaryRes.hasVisibleText) hasVisibleText = true;
    }

    const mappedFinish = String(lastFinishReason || '').toUpperCase();
    const normalizedFinish = mappedFinish === 'LENGTH' ? 'MAX_TOKENS' : mappedFinish === 'STOP' || mappedFinish === 'TOOL_CALLS' ? 'STOP' : mappedFinish;

    return {
      usage: {
        promptTokenCount: totalPromptTokens,
        candidatesTokenCount: totalOutputTokens,
        thoughtsTokenCount: totalThoughtTokens,
        cachedContentTokenCount: totalCachedTokens,
        latestContextTokens: latestPromptTokens,
      },
      estimatedUsd: 0,
      finishReason: normalizedFinish,
      finishMessage: '',
      promptBlockReason: '',
      hasVisibleText,
      executedToolCount,
      parseErrorCount,
      hitMaxToolRounds,
    };
  }

  /**
   * 轻量非流式文本生成（供 /compact、带摘要新开会话、↑ 交接单提纯使用）
   */
  async function generateText({
    baseUrl,
    apiKey = '',
    model,
    systemInstruction = '',
    promptText = '',
    proxyUrl = '',
    useProxy = false,
    timeoutMs = 45000,
    maxOutputTokens = 4096,
    signal = null,
  } = {}) {
    const cleanBase = normalizeBaseUrl(baseUrl);
    const cleanModel = String(model || '').trim();
    if (!cleanModel) throw new Error('未指定兼容模型 ID');

    const messages = [];
    if (String(systemInstruction || '').trim()) {
      messages.push({ role: 'system', content: String(systemInstruction) });
    }
    messages.push({ role: 'user', content: String(promptText || '') });

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const cleanKey = String(apiKey || '').trim();
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

    const res = await performCompatHttpRequest({
      targetUrl: `${cleanBase}/chat/completions`,
      method: 'POST',
      headers,
      bodyStr: JSON.stringify({
        model: cleanModel,
        messages,
        stream: false,
        temperature: 0.2,
        max_tokens: maxOutputTokens,
      }),
      proxyUrl,
      useProxy,
      timeoutMs,
      signal,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(formatCompatHttpError(res.status, res.bodyText, { model: cleanModel }));
    }

    const json = JSON.parse(res.bodyText || '{}');
    const choice = Array.isArray(json.choices) ? json.choices[0] : null;
    const rawContent = (choice && choice.message && choice.message.content) || '';
    const text = stripThinkTags(rawContent);
    const u = json.usage || {};
    const promptTokens = Number(u.prompt_tokens) || 0;
    const completionTokens = Number(u.completion_tokens) || 0;
    const reasoningTokens = Number(u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0;
    const cachedTokens = Number(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
    return {
      text,
      usage: {
        promptTokenCount: promptTokens,
        candidatesTokenCount: completionTokens,
        thoughtsTokenCount: reasoningTokens,
        cachedContentTokenCount: cachedTokens,
        latestContextTokens: promptTokens,
      },
      estimatedUsd: 0,
    };
  }

  return {
    getPresets: () => COMPAT_PROVIDER_PRESETS.map((p) => ({ ...p, defaultModels: [...p.defaultModels] })),
    fetchAvailableModels: fetchAvailableCompatModels,
    runTurn,
    generateText,
  };
}

module.exports = {
  COMPAT_PROVIDER_PRESETS,
  normalizeBaseUrl,
  isLoopbackHost,
  sanitizeSchemaForOpenAi,
  buildOpenAiTools,
  convertHistoryToOpenAiMessages,
  createThinkStreamParser,
  fetchAvailableCompatModels,
  createOpenAiCompatEngine,
};
