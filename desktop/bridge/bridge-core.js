(function () {
  if (
    typeof window === 'undefined' ||
    !window.location ||
    window.location.protocol !== 'https:' ||
    window.location.hostname !== 'gemini.google.com'
  ) {
    return;
  }

  if (window.__VibeBridgeInstalled) {
    return;
  }
  window.__VibeBridgeInstalled = true;

  const bridgeApi = window.__vibeBridge;
  const parser = window.__VibeBridgeParser;
  if (!bridgeApi || !parser) {
    return;
  }

  let state = {
    mode: 'safe',
    primaryWorkspace: '',
    mountedWorkspaces: [],
    selectors: {},
    settings: {
      paused: false,
      autoExecuteReadOnly: true,
      autoSendResults: true,
      autoInjectOnNewChat: false,
      autoAnchorUserPrompt: true,
    },
    toolRiskMap: {},
  };

  // callId -> { call, risk, status, cardEl, resultText, durationMs, resultSubmitted }
  const trackedCalls = new Map();
  // DOM 持久去重（绝不随路由 /app -> /app/<chatId> 清空）
  const processedCallIds = new Set();
  const stableProcessedCallKeys = new Set();
  const submittedResultHashes = new Map(); // resultHash -> timestamp
  const RESULT_DEDUP_TTL_MS = 90000;
  const responseNodeIds = new WeakMap();
  let nextResponseSeq = 1;
  let isExecutingBatch = false;
  let abortAutoSend = false;
  let bypassNativeAnchorOnce = false;
  let scanTimer = null;
  let lastUrl = window.location.href;
  let lastChatId = extractChatId(lastUrl);
  let autoInjectedUrl = '';

  // 防失控循环熔断器状态
  let recentAutoRuns = []; // [{ sig, time }]
  let consecutiveAutoRounds = 0;

  function extractChatId(urlStr) {
    try {
      const u = new URL(urlStr);
      const m = u.pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
      return m ? m[1] : '';
    } catch {
      return '';
    }
  }

  function findFirst(selectorList, root = document) {
    if (!Array.isArray(selectorList)) return null;
    for (const sel of selectorList) {
      try {
        const el = root.querySelector(sel);
        if (el) return el;
      } catch {
        // 忽略无效选择器
      }
    }
    return null;
  }

  function findAllByPriority(selectorList, root = document) {
    if (!Array.isArray(selectorList)) return [];
    for (const sel of selectorList) {
      try {
        const list = Array.from(root.querySelectorAll(sel));
        if (list.length > 0) return list;
      } catch {
        // 忽略无效选择器
      }
    }
    return [];
  }

  function isInsideUserQuery(el) {
    if (!el || !el.closest) return false;
    const uqList = state.selectors.userQueryContainer;
    if (!Array.isArray(uqList)) return false;
    for (const sel of uqList) {
      try {
        if (el.closest(sel)) return true;
      } catch {
        // 忽略无效选择器
      }
    }
    return false;
  }

  /**
   * 按优先级命中第一组非空回复容器，并剥离父子嵌套节点，杜绝重复扫描同一条回复
   */
  function findResponseContainers() {
    const matched = findAllByPriority(state.selectors.responseContainer);
    return matched.filter(
      (el) => !isInsideUserQuery(el) && !matched.some((other) => other !== el && other.contains(el))
    );
  }

  /**
   * 校验回复节点之后是否已经跟随了用户提问气泡（包括已回填的结果气泡）
   * 若后方已有用户气泡，绝对禁止再次自动触发或回填该旧回复
   */
  function hasFollowingUserQuery(responseEl) {
    const uqs = findAllByPriority(state.selectors.userQueryContainer);
    for (const uq of uqs) {
      if (uq === responseEl || responseEl.contains(uq)) continue;
      const pos = responseEl.compareDocumentPosition(uq);
      if ((pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
        return true;
      }
    }
    return false;
  }

  function getResponseNodeId(el) {
    if (el && el.dataset && el.dataset.vibeRespId) {
      return el.dataset.vibeRespId;
    }
    let rid = responseNodeIds.get(el);
    if (!rid) {
      rid = `r${nextResponseSeq++}`;
      responseNodeIds.set(el, rid);
      if (el && el.dataset) {
        el.dataset.vibeRespId = rid;
      }
    }
    return rid;
  }

  function markNodeCallProcessed(el, callId) {
    processedCallIds.add(callId);
    if (el && el.dataset) {
      const existing = el.dataset.vibeProcessed ? el.dataset.vibeProcessed.split(',') : [];
      if (!existing.includes(callId)) {
        existing.push(callId);
        el.dataset.vibeProcessed = existing.join(',');
      }
    }
  }

  function isNodeCallProcessed(el, callId) {
    if (processedCallIds.has(callId)) return true;
    if (el && el.dataset && el.dataset.vibeProcessed) {
      return el.dataset.vibeProcessed.split(',').includes(callId);
    }
    return false;
  }

  function markExistingResponsesHistorical() {
    const existing = findResponseContainers();
    for (const el of existing) {
      if (el && el.dataset) {
        el.dataset.vibeHistorical = '1';
      }
    }
  }

  function isGeminiStreaming() {
    const stopBtn = findFirst(state.selectors.stopButton);
    if (!stopBtn) return false;
    const style = window.getComputedStyle(stopBtn);
    return style.display !== 'none' && style.visibility !== 'hidden' && stopBtn.offsetParent !== null;
  }

  function extractCleanResponseText(containerEl) {
    const clone = containerEl.cloneNode(true);
    const cards = clone.querySelectorAll('.vibe-bridge-container');
    for (const c of cards) c.remove();
    return clone.innerText || clone.textContent || '';
  }

  function classifyRisk(toolName, args) {
    if (state.toolRiskMap && state.toolRiskMap[toolName]) {
      if (toolName.endsWith('.memory_and_skills') || toolName === 'memory_and_skills') {
        const act = String((args && args.action) || '').toLowerCase();
        return act === 'handoff_export' || act === 'memory_write' ? 'write' : 'read';
      }
      if (toolName.endsWith('.manage_workspaces') || toolName === 'manage_workspaces') {
        const act = String((args && args.action) || 'list').toLowerCase();
        return act === 'list' || act === 'status' ? 'read' : 'write';
      }
      return state.toolRiskMap[toolName];
    }
    const shortName = String(toolName || '').split('.').pop();
    const readSet = new Set([
      'get_project_context',
      'read_file',
      'read_files',
      'file_outline',
      'grep_search',
      'list_dir',
      'inspect_ports',
      'http_request',
      'platform_status',
      'platform_logs',
      'office_read',
      'office_ocr',
    ]);
    return readSet.has(shortName) ? 'read' : 'write';
  }

  function canAutoExecute(risk) {
    if (state.settings && state.settings.paused) return false;
    if (state.mode === 'turbo') return true;
    return Boolean(state.settings.autoExecuteReadOnly && risk === 'read');
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function hashText(str) {
    const s = String(str || '');
    if (typeof parser.hashFingerprint === 'function') {
      return parser.hashFingerprint(s);
    }
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function getEditorText(editor) {
    if (!editor) return '';
    return editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT'
      ? String(editor.value || '')
      : String(editor.innerText || editor.textContent || '');
  }

  function clearEditorContent(editor) {
    if (!editor) return;
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const proto = Object.getPrototypeOf(editor);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(editor, '');
      else editor.value = '';
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    let clearedByExec = false;
    try {
      editor.focus();
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      clearedByExec = document.execCommand('delete', false, null);
    } catch {
      clearedByExec = false;
    }
    if (!clearedByExec || getEditorText(editor).trim().length > 0) {
      while (editor.firstChild) {
        editor.removeChild(editor.firstChild);
      }
      const p = document.createElement('p');
      p.appendChild(document.createElement('br'));
      editor.appendChild(p);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: '' }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function hasSkillMentionInEditor(editor) {
    if (!editor) return false;
    const chipEl = editor.querySelector(
      '[contenteditable="false"], [data-mention], [class*="mention"], [class*="chip"], a[href*="/skill"], a[href*="/gem"]'
    );
    if (chipEl) return true;
    const t = getEditorText(editor).trim();
    if (!t.startsWith('@')) return false;
    const firstToken = t.split(/\s+/)[0] || '';
    return /^@[^\s/\\]{2,40}$/.test(firstToken);
  }

  function appendTextToEditorEnd(editor, textToAppend) {
    if (!editor) return false;
    const suffix = String(textToAppend || '');
    if (!suffix) return true;
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const cur = String(editor.value || '');
      const nextVal = cur + suffix;
      const proto = Object.getPrototypeOf(editor);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(editor, nextVal);
      else editor.value = nextVal;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    editor.focus();
    let inserted = false;
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      inserted = document.execCommand('insertText', false, suffix);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      const lines = suffix.split('\n');
      for (const line of lines) {
        const p = document.createElement('p');
        if (line.length === 0) {
          p.appendChild(document.createElement('br'));
        } else {
          p.textContent = line;
        }
        editor.appendChild(p);
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: suffix }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  }

  function hasVisibleMentionMenu() {
    if (typeof document === 'undefined') return false;
    const selectors = [
      '[role="listbox"]',
      '[role="menu"]',
      '[role="option"]',
      '.mat-mdc-autocomplete-panel',
      '.cdk-overlay-pane [role="option"]',
    ];
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (!el || typeof el.getBoundingClientRect !== 'function') continue;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return true;
      }
    }
    return false;
  }

  function shouldAutoAnchorText(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return false;
    if (
      trimmed.includes('[研发任务调度') ||
      trimmed.includes('请扮演一个研发任务调度器') ||
      trimmed.includes('以下是本地工具的实际执行结果') ||
      trimmed.includes('### 本地执行输出 ·') ||
      trimmed.includes('<function_results') ||
      trimmed.includes('vibe_action') ||
      trimmed.includes('.agent-handoff/HANDOFF.md')
    ) {
      return false;
    }
    const withoutLeadingMention = trimmed.replace(/^@[^\s/\\]*\s*/, '').trim();
    return withoutLeadingMention.length >= 2;
  }

  async function appendAnchorAndTriggerSend(editor) {
    if (!editor || typeof parser.buildAnchorSuffix !== 'function') return;
    const suffix = parser.buildAnchorSuffix({
      primaryWorkspace: state.primaryWorkspace || '',
      mountedWorkspaces: state.mountedWorkspaces || [],
    });
    const raw = getEditorText(editor);
    const joiner = raw.endsWith('\n\n') ? '' : raw.endsWith('\n') ? '\n' : '\n\n';
    appendTextToEditorEnd(editor, `${joiner}${suffix}`);

    bypassNativeAnchorOnce = true;
    setTimeout(() => {
      bypassNativeAnchorOnce = false;
    }, 500);

    for (let i = 0; i < 8; i += 1) {
      await sleep(50);
      const sendBtn = findFirst(state.selectors.sendButton);
      if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
        sendBtn.click();
        return;
      }
    }
  }

  function buildStableCallKey(containerIndex, cleanText, call) {
    const snippet = String(cleanText || '').replace(/\s+/g, ' ').trim().slice(0, 800);
    return `${containerIndex}:${hashText(snippet)}:${call.callId}`;
  }

  function hasRecentSubmittedResult(resultHash) {
    const now = Date.now();
    for (const [k, ts] of submittedResultHashes.entries()) {
      if (now - ts > RESULT_DEDUP_TTL_MS) {
        submittedResultHashes.delete(k);
      }
    }
    return submittedResultHashes.has(resultHash);
  }

  function isResultAlreadyInLatestUserQuery(formattedText) {
    const uqs = findAllByPriority(state.selectors.userQueryContainer);
    if (!uqs.length) return false;
    const latestUq = uqs[uqs.length - 1];
    const latestText = String(latestUq.innerText || latestUq.textContent || '');
    const hasResultMarker =
      latestText.includes('### 本地执行输出 ·') ||
      latestText.includes('以下是本地工具的实际执行结果') ||
      latestText.includes('<function_results');
    if (!hasResultMarker) return false;

    const normLatest = latestText.replace(/\s+/g, ' ');
    const xmlMatch = String(formattedText || '').match(/<result\s+name="[^"]+"[^>]*>([\s\S]{1,180})/);
    if (xmlMatch) {
      const probe = xmlMatch[0].replace(/\s+/g, ' ').trim().slice(0, 140);
      return Boolean(probe && normLatest.includes(probe));
    }
    const mdMatch = String(formattedText || '').match(/###\s*本地执行输出\s*·[^\n]+\n+`{3,4}[^\n]*\n([\s\S]{1,180})/);
    if (mdMatch) {
      const bodyProbe = mdMatch[1].replace(/\s+/g, ' ').trim().slice(0, 120);
      return Boolean(bodyProbe && normLatest.includes(bodyProbe));
    }
    return false;
  }

  function checkAndRecordAutoLoop(records) {
    const now = Date.now();
    recentAutoRuns = recentAutoRuns.filter((r) => now - r.time <= 45000);

    for (const rec of records) {
      const sig = `${rec.call.toolName}:${JSON.stringify(rec.call.args || {})}`;
      const dupCount = recentAutoRuns.filter((r) => r.sig === sig).length;
      if (dupCount >= 1) {
        return `检测到 45 秒内重复自动调用 ${rec.call.toolName}，已自动熔断并暂停自动提交`;
      }
      recentAutoRuns.push({ sig, time: now });
    }

    consecutiveAutoRounds += 1;
    if (consecutiveAutoRounds > 8) {
      return '连续自动调度已超过 8 轮安全阈值，已自动熔断并暂停自动提交';
    }
    return '';
  }

  async function triggerGuardPause(reason) {
    state.settings = { ...state.settings, paused: true };
    abortAutoSend = true;
    if (typeof bridgeApi.reportGuardAlert === 'function') {
      await bridgeApi.reportGuardAlert({ reason }).catch(() => {});
    }
  }

  /**
   * 兼容 Gemini rich-textarea (.ql-editor) 与标准 textarea 写入并触发 Angular/Lit 响应式更新
   */
  async function injectTextToGeminiInput(text, autoSend = false, append = false, options = {}) {
    const isToolResult = Boolean(options && options.isToolResult);
    const isManual = Boolean(options && options.isManual);
    const isBlockedByPause = () =>
      isManual ? abortAutoSend : abortAutoSend || Boolean(state.settings && state.settings.paused);

    let effectiveAutoSend = Boolean(autoSend);
    if (effectiveAutoSend && isBlockedByPause()) {
      return { ok: true, sent: false, skipped: 'paused' };
    }

    if (effectiveAutoSend && isGeminiStreaming()) {
      const maxChecks = isManual ? 240 : 17;
      const pollMs = isManual ? 250 : 150;
      let streamEnded = false;
      for (let w = 0; w < maxChecks; w += 1) {
        await sleep(pollMs);
        if (isBlockedByPause()) {
          return { ok: true, sent: false, skipped: 'paused' };
        }
        if (!isGeminiStreaming()) {
          streamEnded = true;
          break;
        }
      }
      if (streamEnded) {
        if (isManual) {
          await sleep(260);
        }
      } else if (isManual) {
        // 手动批准场景超时 60 秒仍未结束时，降级为仅预填输入框不自动点击发送
        effectiveAutoSend = false;
      } else {
        return { ok: true, sent: false, skipped: 'streaming' };
      }
    }

    const editor = findFirst(state.selectors.inputEditor);
    if (!editor) {
      return { ok: false, error: '未找到 Gemini 输入框，请检查 selectors.json' };
    }

    let finalText = String(text || '');
    if (append) {
      const existingText = getEditorText(editor);
      if (existingText.trim().length > 0) {
        finalText = `${existingText.replace(/\s+$/, '')}\n\n${finalText}`;
      }
    }

    const resultHash = hashText(finalText);
    if (isToolResult && !isManual) {
      if (hasRecentSubmittedResult(resultHash) || isResultAlreadyInLatestUserQuery(finalText)) {
        return { ok: true, sent: false, skipped: 'duplicate-result' };
      }
    }

    const currentRaw = getEditorText(editor);
    const currentTrimmed = currentRaw.trim();
    const alreadyInEditor = Boolean(currentTrimmed && hashText(currentTrimmed) === resultHash);
    const preserveSkillChip = Boolean(!isToolResult && !append && hasSkillMentionInEditor(editor));

    if (!alreadyInEditor) {
      if (preserveSkillChip) {
        const probe = finalText.trim().slice(0, 60);
        if (!probe || !currentTrimmed.includes(probe)) {
          const joiner = currentRaw.endsWith('\n') ? '' : '\n';
          appendTextToEditorEnd(editor, `${joiner}${finalText}`);
        }
      } else {
        editor.focus();

        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
          const proto = Object.getPrototypeOf(editor);
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(editor, finalText);
          else editor.value = finalText;
          editor.dispatchEvent(new Event('input', { bubbles: true }));
          editor.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          let insertedByExec = false;
          try {
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor);
            selection.removeAllRanges();
            selection.addRange(range);
            insertedByExec = document.execCommand('insertText', false, finalText);
          } catch {
            insertedByExec = false;
          }

          if (!insertedByExec) {
            while (editor.firstChild) {
              editor.removeChild(editor.firstChild);
            }
            const lines = finalText.split('\n');
            for (const line of lines) {
              const p = document.createElement('p');
              if (line.length === 0) {
                p.appendChild(document.createElement('br'));
              } else {
                p.textContent = line;
              }
              editor.appendChild(p);
            }
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: finalText }));
            editor.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
      }
    }

    if (!effectiveAutoSend || isBlockedByPause()) {
      return { ok: true, sent: false };
    }

    for (let i = 0; i < 15; i += 1) {
      await sleep(120);
      if (isBlockedByPause() || isGeminiStreaming()) {
        return { ok: true, sent: false };
      }
      const sendBtn = findFirst(state.selectors.sendButton);
      if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
        const beforeUserCount = findAllByPriority(state.selectors.userQueryContainer).length;
        bypassNativeAnchorOnce = true;
        setTimeout(() => {
          bypassNativeAnchorOnce = false;
        }, 500);
        sendBtn.click();
        if (isToolResult) {
          submittedResultHashes.set(resultHash, Date.now());
        }
        await sleep(320);
        const afterUserCount = findAllByPriority(state.selectors.userQueryContainer).length;
        if (afterUserCount > beforeUserCount || isGeminiStreaming()) {
          const leftTrimmed = getEditorText(editor).trim();
          const probePrefix = finalText.trim().slice(0, 120);
          if (
            leftTrimmed &&
            (hashText(leftTrimmed) === resultHash || (probePrefix && leftTrimmed.startsWith(probePrefix)))
          ) {
            clearEditorContent(editor);
          }
        }
        return { ok: true, sent: true };
      }
    }

    return { ok: true, sent: false, note: '文本已填入输入框，请手动按 Enter 或点击发送' };
  }

  function updateCardElement(record) {
    const card = record.cardEl;
    if (!card) return;
    card.setAttribute('data-status', record.status);

    const badge = card.querySelector('.vibe-bridge-badge');
    const actionsEl = card.querySelector('.vibe-bridge-actions');
    if (!badge || !actionsEl) return;

    const statusLabelMap = {
      queued: { text: '排队执行中', cls: 'vibe-bridge-badge' },
      running: { text: 'MCP 执行中...', cls: 'vibe-bridge-badge' },
      'pending-approval': { text: '待手动确认', cls: 'vibe-bridge-badge warn' },
      done: { text: `已完成 (${record.durationMs || 0}ms)`, cls: 'vibe-bridge-badge ok' },
      error: { text: '执行失败', cls: 'vibe-bridge-badge err' },
      rejected: { text: '已拒绝', cls: 'vibe-bridge-badge warn' },
    };

    const meta = statusLabelMap[record.status] || statusLabelMap.queued;
    badge.className = meta.cls;
    badge.textContent = meta.text;

    while (actionsEl.firstChild) actionsEl.removeChild(actionsEl.firstChild);

    if (record.status === 'pending-approval') {
      const approveBtn = document.createElement('button');
      approveBtn.className = 'vibe-bridge-btn primary';
      approveBtn.textContent = '批准执行并回填';
      approveBtn.onclick = () => {
        consecutiveAutoRounds = 0;
        executeTrackedBatch([record], true);
      };

      const rejectBtn = document.createElement('button');
      rejectBtn.className = 'vibe-bridge-btn danger';
      rejectBtn.textContent = '拒绝';
      rejectBtn.onclick = () => rejectTrackedCall(record.call.callId);

      actionsEl.appendChild(approveBtn);
      actionsEl.appendChild(rejectBtn);
    } else if (record.status === 'done' || record.status === 'error') {
      const reinjectBtn = document.createElement('button');
      reinjectBtn.className = 'vibe-bridge-btn';
      reinjectBtn.textContent = '仅回填结果';
      reinjectBtn.onclick = () => {
        const formatted = parser.formatFunctionResults([
          {
            toolName: record.call.toolName,
            ok: record.status === 'done',
            text: record.resultText || '',
          },
        ]);
        injectTextToGeminiInput(formatted, false, false, { isToolResult: true, isManual: true });
      };

      const rerunBtn = document.createElement('button');
      rerunBtn.className = 'vibe-bridge-btn';
      rerunBtn.textContent = '重新执行';
      rerunBtn.onclick = () => {
        consecutiveAutoRounds = 0;
        executeTrackedBatch([record], true);
      };

      actionsEl.appendChild(reinjectBtn);
      actionsEl.appendChild(rerunBtn);
    }
  }

  function createCardElement(record) {
    const card = document.createElement('div');
    card.className = 'vibe-bridge-card';
    card.setAttribute('data-call-id', record.call.callId);

    const header = document.createElement('div');
    header.className = 'vibe-bridge-header';

    const title = document.createElement('div');
    title.className = 'vibe-bridge-title';
    const icon = document.createElement('span');
    icon.textContent = record.risk === 'write' ? '⚠' : '⚡';
    const toolSpan = document.createElement('span');
    toolSpan.className = 'vibe-bridge-tool';
    toolSpan.textContent = record.call.toolName;
    title.appendChild(icon);
    title.appendChild(toolSpan);

    const badge = document.createElement('span');
    badge.className = 'vibe-bridge-badge';
    header.appendChild(title);
    header.appendChild(badge);

    const argsPre = document.createElement('pre');
    argsPre.className = 'vibe-bridge-args';
    argsPre.textContent = JSON.stringify(record.call.args || {}, null, 2);

    const actions = document.createElement('div');
    actions.className = 'vibe-bridge-actions';

    card.appendChild(header);
    card.appendChild(argsPre);
    card.appendChild(actions);

    record.cardEl = card;
    updateCardElement(record);
    return card;
  }

  async function rejectTrackedCall(callId) {
    const rec = trackedCalls.get(callId);
    if (!rec) return;
    rec.status = 'rejected';
    updateCardElement(rec);
    await bridgeApi.rejectCall(callId);
  }

  async function executeTrackedBatch(records, isManual = false) {
    if (!Array.isArray(records) || records.length === 0 || isExecutingBatch) return;
    if (!isManual && state.settings && state.settings.paused) return;

    isExecutingBatch = true;
    abortAutoSend = false;
    const results = [];
    const submittedRecords = [];

    try {
      for (const rec of records) {
        if (!isManual && (rec.status === 'done' || rec.status === 'running' || rec.resultSubmitted)) continue;
        if (!isManual && (abortAutoSend || (state.settings && state.settings.paused))) break;

        rec.status = 'running';
        updateCardElement(rec);
        const res = await bridgeApi.executeCall({
          callId: rec.call.callId,
          toolName: rec.call.toolName,
          args: rec.call.args,
          risk: rec.risk,
        });
        rec.status = res && res.ok ? 'done' : 'error';
        rec.durationMs = (res && res.durationMs) || 0;
        rec.resultText = (res && res.text) || '';
        updateCardElement(rec);
        submittedRecords.push(rec);
        results.push({
          toolName: rec.call.toolName,
          ok: Boolean(res && res.ok),
          text: rec.resultText,
        });
      }

      if (results.length > 0 && (isManual || (!abortAutoSend && !(state.settings && state.settings.paused)))) {
        const formatted = parser.formatFunctionResults(results);
        const shouldAutoSend = Boolean(state.settings.autoSendResults);
        if (shouldAutoSend && isManual && isGeminiStreaming()) {
          for (const rec of submittedRecords) {
            const badge = rec.cardEl && rec.cardEl.querySelector('.vibe-bridge-badge');
            if (badge) {
              badge.className = 'vibe-bridge-badge';
              badge.textContent = '等待回复结束自动发送...';
            }
          }
        }
        const injectRes = await injectTextToGeminiInput(formatted, shouldAutoSend, false, {
          isToolResult: true,
          isManual,
        });
        if (isManual) {
          for (const rec of submittedRecords) {
            updateCardElement(rec);
          }
        }
        if (injectRes && injectRes.ok) {
          for (const rec of submittedRecords) {
            rec.resultSubmitted = true;
          }
        }
      }
    } finally {
      setTimeout(() => {
        isExecutingBatch = false;
      }, 1200);
    }
  }

  function ensureCardContainer(responseEl) {
    let box = responseEl.querySelector(':scope > .vibe-bridge-container');
    if (!box) {
      box = document.createElement('div');
      box.className = 'vibe-bridge-container';
      responseEl.appendChild(box);
    }
    return box;
  }

  async function scanResponses() {
    if (isExecutingBatch || isGeminiStreaming()) {
      scheduleScan(550);
      return;
    }

    const containers = findResponseContainers();
    if (!containers.length) return;

    const newlyReported = [];
    const autoBatch = [];
    const lastContainer = containers[containers.length - 1];

    for (let idx = 0; idx < containers.length; idx += 1) {
      const containerEl = containers[idx];
      const cleanText = extractCleanResponseText(containerEl);
      if (
        !cleanText.includes('vibe_action') &&
        !cleanText.includes('vibeAction') &&
        !cleanText.includes('<function_calls')
      ) {
        continue;
      }

      const parsedCalls = parser.parseFunctionCalls(cleanText);
      if (!parsedCalls.length) continue;

      const respId = getResponseNodeId(containerEl);
      const isHistorical = Boolean(containerEl.dataset && containerEl.dataset.vibeHistorical === '1');
      const isLatestEligible =
        !isHistorical &&
        containerEl === lastContainer &&
        !hasFollowingUserQuery(containerEl);

      const cardBox = ensureCardContainer(containerEl);
      for (const call of parsedCalls) {
        const scopedId = `${respId}_${call.callId}`;
        const stableKey = buildStableCallKey(idx, cleanText, call);
        if (
          isNodeCallProcessed(containerEl, scopedId) ||
          trackedCalls.has(scopedId) ||
          stableProcessedCallKeys.has(stableKey)
        ) {
          continue;
        }
        markNodeCallProcessed(containerEl, scopedId);
        stableProcessedCallKeys.add(stableKey);

        const scopedCall = { ...call, callId: scopedId };
        const risk = classifyRisk(scopedCall.toolName, scopedCall.args);
        const allowAuto = isLatestEligible && canAutoExecute(risk);
        const initialStatus = allowAuto ? 'queued' : 'pending-approval';

        const record = {
          call: scopedCall,
          risk,
          status: initialStatus,
          durationMs: 0,
          resultText: '',
          resultSubmitted: false,
          cardEl: null,
        };
        trackedCalls.set(scopedId, record);
        cardBox.appendChild(createCardElement(record));

        newlyReported.push({
          callId: scopedId,
          toolName: scopedCall.toolName,
          args: scopedCall.args,
          risk,
          status: initialStatus,
        });

        if (initialStatus === 'queued') {
          autoBatch.push(record);
        }
      }
    }

    if (newlyReported.length > 0) {
      await bridgeApi.reportCalls(newlyReported);
    }

    if (autoBatch.length > 0) {
      const loopReason = checkAndRecordAutoLoop(autoBatch);
      if (loopReason) {
        for (const rec of autoBatch) {
          rec.status = 'pending-approval';
          updateCardElement(rec);
        }
        await triggerGuardPause(loopReason);
        return;
      }
      await executeTrackedBatch(autoBatch, false);
    }
  }

  function syncChatScopeMarkers() {
    if (typeof document === 'undefined' || !document.body) return;

    const vh = window.innerHeight || 800;
    const sidenavCandidates = Array.from(
      document.querySelectorAll('bard-sidenav, mat-sidenav, side-navigation-content, nav, [role="navigation"], aside')
    );

    const nextSidenav = new Set();
    let sidenavRight = 0;
    for (const el of sidenavCandidates) {
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 44 && r.width <= 460 && r.left <= 48 && r.height >= vh * 0.45) {
        nextSidenav.add(el);
        if (r.right > sidenavRight) sidenavRight = r.right;
      }
    }

    const overlapsSidenav = (el) => {
      if (!el) return true;
      if (el.closest && el.closest('.cdk-overlay-container')) return true;
      for (const sn of nextSidenav) {
        if (sn === el || sn.contains(el) || el.contains(sn)) return true;
      }
      return false;
    };

    const editor = findFirst(state.selectors.inputEditor);
    const isTopChrome = (el, rect) => {
      if (!el || !el.tagName) return false;
      if (editor && el.contains(editor)) return false;
      if (el.tagName === 'HEADER' || (el.matches && el.matches('top-bar-actions, .top-bar-actions, header.bard-header'))) {
        return true;
      }
      return rect.top <= 16 && rect.height > 0 && rect.height <= 84;
    };

    let chatRoot = null;
    const preferredRoots = Array.from(document.querySelectorAll('main, chat-window, bard-sidenav-content'));
    for (const cand of preferredRoots) {
      if (!cand || overlapsSidenav(cand)) continue;
      const r = cand.getBoundingClientRect();
      if (r.width >= 200 && r.left >= sidenavRight - 6) {
        chatRoot = cand;
        break;
      }
    }

    if (!chatRoot && editor) {
      let cur = editor;
      while (cur && cur.parentElement && cur.parentElement !== document.body && cur.parentElement !== document.documentElement) {
        const parent = cur.parentElement;
        if (overlapsSidenav(parent)) break;
        const pr = parent.getBoundingClientRect();
        if (pr.left < sidenavRight - 6) break;
        chatRoot = parent;
        cur = parent;
      }
    }

    let candidateBlocks = [];
    if (chatRoot) {
      let cursor = chatRoot;
      for (let depth = 0; depth < 3; depth++) {
        const visibleKids = Array.from(cursor.children || []).filter((k) => {
          if (!k || overlapsSidenav(k)) return false;
          const r = k.getBoundingClientRect();
          return r.width >= 40 && r.height >= 16;
        });
        if (visibleKids.length >= 2) {
          candidateBlocks = visibleKids;
          break;
        }
        if (visibleKids.length === 1) {
          cursor = visibleKids[0];
          candidateBlocks = [cursor];
        } else {
          break;
        }
      }
      if (!candidateBlocks.length && !overlapsSidenav(cursor)) {
        candidateBlocks = [cursor];
      }
    }

    const rawTargets = [];
    for (const block of candidateBlocks) {
      if (!block || overlapsSidenav(block)) continue;
      const r = block.getBoundingClientRect();
      if (r.width < 40 || r.height < 16) continue;
      if (r.left < sidenavRight - 6) continue;
      if (isTopChrome(block, r)) continue;
      rawTargets.push(block);
    }

    // 杜绝父子嵌套连乘缩放
    const nextTargets = new Set(
      rawTargets.filter((el) => !rawTargets.some((other) => other !== el && other.contains(el)))
    );

    const prevSidenav = document.querySelectorAll('[data-vibe-sidenav="true"]');
    for (const el of prevSidenav) {
      if (!nextSidenav.has(el)) el.removeAttribute('data-vibe-sidenav');
    }
    for (const el of nextSidenav) {
      if (el.getAttribute('data-vibe-sidenav') !== 'true') {
        el.setAttribute('data-vibe-sidenav', 'true');
      }
    }

    const prevTargets = document.querySelectorAll('[data-vibe-chat-scale="true"]');
    for (const el of prevTargets) {
      if (!nextTargets.has(el)) el.removeAttribute('data-vibe-chat-scale');
    }
    for (const el of nextTargets) {
      if (el.getAttribute('data-vibe-chat-scale') !== 'true') {
        el.setAttribute('data-vibe-chat-scale', 'true');
      }
    }

    markAmbientGlowLayers();
  }

  /**
   * 扫描主对话区内官方自带的径向渐变/模糊光晕氛围背景层并打标清除，保持素色极简画布
   */
  function markAmbientGlowLayers() {
    if (!document.body) return;
    const nextClear = new Set();
    const nextHide = new Set();
    const nextBefore = new Set();
    const nextAfter = new Set();

    const skipTags = new Set(['HTML', 'BODY', 'SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'BR', 'HR']);
    const skipClosest =
      'bard-sidenav, side-navigation-content, input-container, .bottom-container, input-area-v2, .text-input-field, .cdk-overlay-container, .vibe-bridge-container, .markdown, .model-response-text, .user-query-bubble-with-background, user-query, query-content, response-container, message-content, button, a';
    const interactiveOrContent =
      'input,textarea,button,a,[contenteditable],table,pre,code,p,li,h1,h2,h3,h4,input-area-v2,.ql-editor';

    const inspectPseudo = (el, pseudoName) => {
      try {
        const pcs = window.getComputedStyle(el, pseudoName);
        if (!pcs || pcs.content === 'none') return false;
        const pbg = (pcs.backgroundImage || '').toLowerCase();
        const pflt = (pcs.filter || '').toLowerCase();
        if (pbg && (pbg.includes('radial-gradient') || pbg.includes('conic-gradient') || pbg.includes('url('))) {
          return true;
        }
        if (pflt.includes('blur(')) return true;
      } catch {
        // 忽略伪元素读取异常
      }
      return false;
    };

    const allEls = Array.from(document.body.querySelectorAll('*'));
    for (const el of allEls) {
      if (!el || skipTags.has(el.tagName) || !el.getBoundingClientRect) continue;
      if (el.closest && el.closest(skipClosest)) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width < 220 || rect.height < 180) continue;

      let cs;
      try {
        cs = window.getComputedStyle(el);
      } catch {
        continue;
      }
      const bgImg = (cs.backgroundImage || '').toLowerCase();
      const filter = (cs.filter || '').toLowerCase();
      const tag = el.tagName;

      if (inspectPseudo(el, '::before')) nextBefore.add(el);
      if (inspectPseudo(el, '::after')) nextAfter.add(el);

      if (bgImg && bgImg !== 'none') {
        if (
          bgImg.includes('radial-gradient') ||
          bgImg.includes('conic-gradient') ||
          bgImg.includes('url(')
        ) {
          nextClear.add(el);
        }
      }

      const textLen = (el.innerText || '').trim().length;
      const hasContentChild =
        tag !== 'CANVAS' && tag !== 'SVG' && tag !== 'IMG' && Boolean(el.querySelector && el.querySelector(interactiveOrContent));

      if (tag === 'CANVAS' && rect.width >= 200 && rect.height >= 150) {
        nextHide.add(el);
        continue;
      }

      if (tag === 'SVG' && rect.width >= 220 && rect.height >= 160) {
        const hasGlowPrimitives = Boolean(
          el.querySelector && el.querySelector('radialGradient, linearGradient, feGaussianBlur')
        );
        if (hasGlowPrimitives) {
          nextHide.add(el);
          continue;
        }
      }

      if (
        tag === 'IMG' &&
        rect.width >= 260 &&
        rect.height >= 180 &&
        (cs.pointerEvents === 'none' || cs.position === 'absolute' || cs.position === 'fixed' || el.getAttribute('aria-hidden') === 'true')
      ) {
        nextHide.add(el);
        continue;
      }

      if (rect.width >= 200 && rect.height >= 150 && textLen === 0 && !hasContentChild) {
        const isBlurredGlow = filter.includes('blur(');
        const isDecorBg =
          (bgImg && bgImg !== 'none') &&
          (cs.position === 'absolute' || cs.position === 'fixed' || cs.pointerEvents === 'none');
        const isOverlayBox =
          (cs.position === 'absolute' || cs.position === 'fixed') &&
          cs.pointerEvents === 'none' &&
          cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          cs.backgroundColor !== 'transparent';
        if (isBlurredGlow || isDecorBg || isOverlayBox) {
          nextHide.add(el);
        }
      }
    }

    for (const el of document.querySelectorAll('[data-vibe-plain-bg]')) {
      const mode = el.getAttribute('data-vibe-plain-bg');
      if (mode === 'hide-glow' && !nextHide.has(el)) el.removeAttribute('data-vibe-plain-bg');
      else if (mode === 'clear-image' && !nextClear.has(el)) el.removeAttribute('data-vibe-plain-bg');
    }
    for (const el of document.querySelectorAll('[data-vibe-plain-before="true"]')) {
      if (!nextBefore.has(el)) el.removeAttribute('data-vibe-plain-before');
    }
    for (const el of document.querySelectorAll('[data-vibe-plain-after="true"]')) {
      if (!nextAfter.has(el)) el.removeAttribute('data-vibe-plain-after');
    }

    for (const el of nextClear) {
      if (!nextHide.has(el) && el.getAttribute('data-vibe-plain-bg') !== 'clear-image') {
        el.setAttribute('data-vibe-plain-bg', 'clear-image');
      }
    }
    for (const el of nextHide) {
      if (el.getAttribute('data-vibe-plain-bg') !== 'hide-glow') {
        el.setAttribute('data-vibe-plain-bg', 'hide-glow');
      }
    }
    for (const el of nextBefore) {
      if (el.getAttribute('data-vibe-plain-before') !== 'true') {
        el.setAttribute('data-vibe-plain-before', 'true');
      }
    }
    for (const el of nextAfter) {
      if (el.getAttribute('data-vibe-plain-after') !== 'true') {
        el.setAttribute('data-vibe-plain-after', 'true');
      }
    }
  }

  function scheduleScan(delayMs = 500) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      syncChatScopeMarkers();
      scanResponses().catch(() => {});
    }, delayMs);
  }

  function checkNewChatAutoStarter() {
    if (!state.settings.autoInjectOnNewChat || state.settings.paused) return;
    const url = window.location.href;
    if (url === autoInjectedUrl) return;
    const isFreshHome = /^https:\/\/gemini\.google\.com\/app\/?(\?.*)?$/.test(url);
    const hasResponses = findResponseContainers().length > 0;
    if (isFreshHome && !hasResponses && state.starterPrompt) {
      const editor = findFirst(state.selectors.inputEditor);
      if (editor && !(editor.innerText || editor.value || '').trim()) {
        autoInjectedUrl = url;
        injectTextToGeminiInput(state.starterPrompt, false);
      }
    }
  }

  bridgeApi.onCommand((cmd) => {
    if (!cmd || !cmd.type) return;
    if (cmd.type === 'config-update') {
      state = { ...state, ...cmd.payload };
      if (state.settings && state.settings.paused) {
        abortAutoSend = true;
      }
      return;
    }
    if (cmd.type === 'emergency-stop') {
      abortAutoSend = true;
      state.settings = { ...state.settings, paused: true };
      return;
    }
    if (cmd.type === 'inject-text') {
      consecutiveAutoRounds = 0;
      recentAutoRuns = [];
      injectTextToGeminiInput(cmd.text || '', Boolean(cmd.autoSend), Boolean(cmd.append));
      return;
    }
    if (cmd.type === 'approve-call') {
      const rec = trackedCalls.get(cmd.callId);
      if (rec && rec.status === 'pending-approval') {
        consecutiveAutoRounds = 0;
        executeTrackedBatch([rec], true);
      }
      return;
    }
    if (cmd.type === 'reject-call') {
      rejectTrackedCall(cmd.callId);
      return;
    }
    if (cmd.type === 'sync-chat-scope') {
      syncChatScopeMarkers();
      return;
    }
    if (cmd.type === 'new-chat-and-inject') {
      consecutiveAutoRounds = 0;
      recentAutoRuns = [];
      const editor = findFirst(state.selectors.inputEditor);
      const isFreshConversation = findResponseContainers().length === 0;
      if (isFreshConversation && hasSkillMentionInEditor(editor)) {
        // 已在空白新对话中选好 @Skill 芯片，不点新建对话冲掉芯片，直接原地追加并热身
        injectTextToGeminiInput(cmd.text || '', Boolean(cmd.autoSend));
        return;
      }
      const newBtn = findFirst(state.selectors.newChatButton);
      if (newBtn) newBtn.click();
      setTimeout(() => {
        injectTextToGeminiInput(cmd.text || '', Boolean(cmd.autoSend));
      }, 650);
    }
  });

  async function init() {
    try {
      const cfg = await bridgeApi.getBridgeConfig();
      if (cfg) {
        state = { ...state, ...cfg };
      }
    } catch {
      // 使用默认配置
    }

    // 页面首次挂载时若已在历史对话页，先把已有回复标为历史，防止一打开就自动重放旧调用
    markExistingResponsesHistorical();

    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((m) => {
        const t = m.target;
        return !(t && t.closest && t.closest('.vibe-bridge-container'));
      });
      if (!relevant) return;

      if (window.location.href !== lastUrl) {
        const nextUrl = window.location.href;
        const nextChatId = extractChatId(nextUrl);
        lastUrl = nextUrl;

        // 仅当从一个非空对话切换到另一个不同对话时，标记新载入页面的旧消息为历史；
        // 绝不在 /app -> /app/<id> 时清空 processedCallIds 或 trackedCalls！
        if (lastChatId && nextChatId && nextChatId !== lastChatId) {
          setTimeout(markExistingResponsesHistorical, 350);
          consecutiveAutoRounds = 0;
          recentAutoRuns = [];
          stableProcessedCallKeys.clear();
          submittedResultHashes.clear();
        }
        lastChatId = nextChatId;
        setTimeout(checkNewChatAutoStarter, 700);
      }
      scheduleScan(500);
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      syncChatScopeMarkers();
      setTimeout(syncChatScopeMarkers, 600);
      setTimeout(syncChatScopeMarkers, 1500);
      setTimeout(syncChatScopeMarkers, 3000);
      setTimeout(checkNewChatAutoStarter, 900);
      scheduleScan(650);
    }

    document.addEventListener(
      'keydown',
      (e) => {
        if (!state.settings || !state.settings.autoAnchorUserPrompt) return;
        if (bypassNativeAnchorOnce || isExecutingBatch) return;
        if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) {
          return;
        }
        if (hasVisibleMentionMenu()) {
          return;
        }
        const editor = findFirst(state.selectors.inputEditor);
        if (!editor) return;
        const target = e.target;
        if (!(target === editor || (target && editor.contains(target)))) return;
        const text = getEditorText(editor);
        if (!shouldAutoAnchorText(text)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        appendAnchorAndTriggerSend(editor).catch(() => {});
      },
      true
    );

    document.addEventListener(
      'click',
      (e) => {
        if (!state.settings || !state.settings.autoAnchorUserPrompt) return;
        if (bypassNativeAnchorOnce || isExecutingBatch) return;
        const sendBtn = findFirst(state.selectors.sendButton);
        if (!sendBtn || sendBtn.disabled || sendBtn.getAttribute('aria-disabled') === 'true') return;
        const target = e.target;
        if (!(target === sendBtn || (target && sendBtn.contains(target)))) return;
        const editor = findFirst(state.selectors.inputEditor);
        if (!editor) return;
        const text = getEditorText(editor);
        if (!shouldAutoAnchorText(text)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        appendAnchorAndTriggerSend(editor).catch(() => {});
      },
      true
    );
  }

  init();
})();
