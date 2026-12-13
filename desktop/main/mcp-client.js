const http = require('http');
const { getEndpoints } = require('./backend-manager');

// 只读/低风险工具后缀集合，其余均归为写文件或命令执行高风险工具
const READ_ONLY_TOOL_SUFFIXES = new Set([
  'get_project_context',
  'read_file',
  'read_files',
  'file_outline',
  'grep_search',
  'list_dir',
  'manage_workspaces',
  'memory_and_skills',
  'inspect_ports',
  'find_files',
  'office_scan',
  'platform_status',
  'platform_logs',
  'office_read',
  'office_ocr',
  'bg_task',
]);

/**
 * 判断工具调用的风险等级：'read' | 'write'
 */
function classifyToolRisk(toolName, args = {}) {
  const name = String(toolName || '').trim();
  if (name === 'load_tool_group' || name === 'update_todo' || name === 'ask_question' || name === 'read_skill') return 'read';
  const shortName = name.includes('.') ? name.split('.').slice(1).join('.') : name;

  if (shortName === 'memory_and_skills') {
    const action = String((args && args.action) || '').toLowerCase();
    return action === 'handoff_export' || action === 'memory_write' ? 'write' : 'read';
  }
  if (shortName === 'manage_workspaces') {
    const action = String((args && args.action) || 'list').toLowerCase();
    return action === 'list' || action === 'status' ? 'read' : 'write';
  }
  if (shortName === 'http_request') {
    const method = String((args && args.method) || 'GET').toUpperCase();
    return method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? 'read' : 'write';
  }
  if (shortName === 'bg_task') {
    const action = String((args && args.action) || 'status').toLowerCase();
    return action === 'list' || action === 'status' || action === 'logs' ? 'read' : 'write';
  }

  return READ_ONLY_TOOL_SUFFIXES.has(shortName) ? 'read' : 'write';
}

/**
 * 兼容解析 Streamable HTTP MCP 响应体（application/json 与 text/event-stream）
 */
function parseStreamableResponse(contentType, bodyText, targetId = null) {
  const text = String(bodyText || '').trim();
  if (!text) return null;

  if ((contentType || '').includes('text/event-stream') || /^event:\s*|^data:\s*/m.test(text)) {
    const messages = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') continue;
      try {
        messages.push(JSON.parse(jsonStr));
      } catch {
        // 忽略非 JSON SSE 心跳行
      }
    }
    if (targetId !== null) {
      const matched = messages.find((m) => m && m.id === targetId);
      if (matched) return matched;
    }
    return messages.length ? messages[messages.length - 1] : null;
  }

  const parsed = JSON.parse(text);
  if (Array.isArray(parsed) && targetId !== null) {
    return parsed.find((m) => m && m.id === targetId) || parsed[parsed.length - 1];
  }
  return parsed;
}

/**
 * 创建直连本地 127.0.0.1 Streamable HTTP MCP Proxy 的原生客户端（绝不经过系统代理）
 */
function createMcpClient() {
  let sessionId = '';
  let nextRpcId = 1;
  let cachedTools = [];

  function rawPost(rpcPayload, timeoutMs = 30000) {
    const ep = getEndpoints();
    const bodyStr = JSON.stringify(rpcPayload);
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
    };
    if (sessionId) {
      headers['mcp-session-id'] = sessionId;
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: ep.proxyHost,
          port: ep.proxyPort,
          path: ep.proxyPath,
          method: 'POST',
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const respSid = res.headers['mcp-session-id'];
            if (typeof respSid === 'string' && respSid) {
              sessionId = respSid;
            }
            const bodyText = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode || 0,
              contentType: String(res.headers['content-type'] || ''),
              bodyText,
            });
          });
        }
      );

      req.on('timeout', () => req.destroy(new Error('MCP Proxy 请求超时')));
      req.on('error', reject);
      req.write(bodyStr);
      req.end();
    });
  }

  async function initialize() {
    sessionId = '';
    const initId = nextRpcId++;
    const res = await rawPost(
      {
        jsonrpc: '2.0',
        id: initId,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: {
            name: 'gemini-vibestudio-desktop',
            version: '3.0.0',
          },
        },
      },
      15000
    );

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`MCP initialize 失败 (HTTP ${res.status}): ${res.bodyText.slice(0, 200)}`);
    }

    const msg = parseStreamableResponse(res.contentType, res.bodyText, initId);
    if (msg && msg.error) {
      throw new Error(msg.error.message || 'MCP initialize 返回错误');
    }

    // 发送 notifications/initialized 通知
    await rawPost(
      {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: {},
      },
      5000
    ).catch(() => {});

    return msg ? msg.result : {};
  }

  async function requestRpc(method, params = {}, timeoutMs = 30000) {
    if (!sessionId) {
      await initialize();
    }

    const id = nextRpcId++;
    let res = await rawPost({ jsonrpc: '2.0', id, method, params }, timeoutMs);

    // 若 Proxy 重启导致旧 sessionId 失效（常见 400/404），自动重连重试 1 次
    if (res.status === 400 || res.status === 404) {
      await initialize();
      const retryId = nextRpcId++;
      res = await rawPost({ jsonrpc: '2.0', id: retryId, method, params }, timeoutMs);
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`MCP ${method} 失败 (HTTP ${res.status}): ${res.bodyText.slice(0, 240)}`);
      }
      const retryMsg = parseStreamableResponse(res.contentType, res.bodyText, retryId);
      if (retryMsg && retryMsg.error) {
        throw new Error(retryMsg.error.message || `MCP ${method} 错误`);
      }
      return retryMsg ? retryMsg.result : {};
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`MCP ${method} 失败 (HTTP ${res.status}): ${res.bodyText.slice(0, 240)}`);
    }

    const msg = parseStreamableResponse(res.contentType, res.bodyText, id);
    if (msg && msg.error) {
      throw new Error(msg.error.message || `MCP ${method} 错误`);
    }
    return msg ? msg.result : {};
  }

  async function listTools(forceRefresh = false) {
    if (!forceRefresh && cachedTools.length > 0) {
      return cachedTools;
    }
    const result = await requestRpc('tools/list', {}, 25000);
    const tools = Array.isArray(result && result.tools) ? result.tools : [];
    cachedTools = tools.map((t) => ({
      name: t.name,
      description: t.description || '',
      inputSchema: t.inputSchema || {},
      risk: classifyToolRisk(t.name),
    }));
    return cachedTools;
  }

  function getCachedTools() {
    return cachedTools.slice();
  }

  function resetCache() {
    sessionId = '';
    cachedTools = [];
  }

  async function callTool(name, args = {}, timeoutMs = 120000) {
    const startMs = Date.now();
    try {
      const result = await requestRpc(
        'tools/call',
        {
          name,
          arguments: args && typeof args === 'object' ? args : {},
        },
        timeoutMs
      );
      const durationMs = Date.now() - startMs;
      const contentItems = Array.isArray(result && result.content) ? result.content : [];
      const textParts = [];
      const images = [];
      for (const item of contentItems) {
        if (!item) continue;
        if (item.type === 'text') {
          textParts.push(String(item.text || ''));
        } else if (item.type === 'image' && item.data) {
          const mimeType = String(item.mimeType || 'image/png');
          images.push({ mimeType, data: String(item.data) });
          textParts.push(`[截图 #${images.length} 已捕获 (${mimeType})]`);
        } else if (
          item.type === 'resource' &&
          item.resource &&
          item.resource.blob &&
          /^image\//i.test(String(item.resource.mimeType || ''))
        ) {
          const mimeType = String(item.resource.mimeType || 'image/png');
          images.push({ mimeType, data: String(item.resource.blob) });
          textParts.push(`[截图 #${images.length} 已捕获 (${mimeType})]`);
        } else {
          try {
            textParts.push(JSON.stringify(item));
          } catch {
            textParts.push(String(item || ''));
          }
        }
      }
      const text = textParts.join('\n').trim();
      const isError = Boolean(result && result.isError);
      return {
        ok: !isError,
        toolName: name,
        durationMs,
        isError,
        text: text || (isError ? '工具执行返回错误（无详细输出）' : '(执行成功，无文本输出)'),
        images,
      };
    } catch (err) {
      return {
        ok: false,
        toolName: name,
        durationMs: Date.now() - startMs,
        isError: true,
        text: `MCP 调用失败: ${err.message || String(err)}`,
        images: [],
      };
    }
  }

  return {
    initialize,
    listTools,
    getCachedTools,
    resetCache,
    callTool,
    classifyToolRisk,
  };
}

module.exports = {
  classifyToolRisk,
  parseStreamableResponse,
  createMcpClient,
};
