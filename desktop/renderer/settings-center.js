(() => {
  const { esc, showToast, openModal, closeModal, confirmDialog, colorLogLine } = window.VibeUI;

  const PAGES = [
    { id: 'general', label: '通用设置', icon: 'sliders' },
    { id: 'models', label: '账号与模型', icon: 'bolt' },
    { id: 'workspaces', label: '常用项目', icon: 'folder' },
    { id: 'extensions', label: '扩展与技能', icon: 'plug' },
    { id: 'diagnostics', label: '诊断与日志', icon: 'terminal' },
  ];

  const NAV_ICONS = {
    bolt: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M13 2L4.5 13.5h6.2l-1.2 8.5 8.5-11.5h-6.2L13 2z" stroke-linejoin="round"/></svg>',
    folder: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>',
    plug: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 7V3m6 4V3M7 7h10v4a5 5 0 0 1-10 0V7zm5 9v5"/></svg>',
    terminal: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 10l3 3-3 3m5 0h5"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0A1.65 1.65 0 0 0 9 3.09V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0A1.65 1.65 0 0 0 20.91 11H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  };

  function createSettingsCenter() {
    let containerEl = null;
    let navEl = null;
    let mainEl = null;
    let footerCloseBtn = null;
    let onCloseCb = null;
    let onDataChangedCb = null;
    let getActiveWorkspacePathCb = null;

    let activePage = 'general';
    let extSubTab = 'mcp'; // 'mcp' | 'brain'
    let diagSubTab = 'overview'; // 'overview' | 'logs'
    let lastSnapshot = null;

    // 各页数据状态缓存
    let overviewData = null;
    let wsData = null;
    let wsHandoffMap = new Map();
    let wsSearch = '';
    let wsFilter = 'all'; // 'all' | 'handoff'
    let diagBootData = null;
    let mcpData = null;
    let mcpTemplates = [];
    let mcpCat = 'all';
    let mcpSearch = '';
    let cachedTools = [];
    let toolSearch = '';
    const expandedMcpTools = new Set();
    let brainData = null;
    let brainSelectedWsPath = null;
    let skillSearch = '';
    let logSource = 'audit';
    let logQuery = '';
    let logOnlyErr = false;
    let logAuto = false;
    let logTimer = null;
    let logLines = [];
    let healthDetailsOpen = null;
    let advancedDiagOpen = false;
    let apiGuideOpen = false;
    let compatFoldOpen = false;
    let allowlistFoldOpen = false;
    let brainSourcesOpen = false;
    let lastModelsSnapshotAuthSig = '';
    let modelsRenderSeq = 0;

    function getSnapshotAuthSig(snap) {
      if (!snap || typeof snap !== 'object') return '';
      return JSON.stringify({
        a: snap.authStatus || null,
        b: snap.bridgeAuthState || null,
        o: snap.officialBrowser || null,
      });
    }

    function bindDebouncedSearch(inputEl, onSearch, delay = 180) {
      if (!inputEl) return;
      let timer = null;
      let composing = false;
      const run = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          onSearch(inputEl.value || '');
        }, delay);
      };
      inputEl.addEventListener('compositionstart', () => {
        composing = true;
      });
      inputEl.addEventListener('compositionend', () => {
        composing = false;
        run();
      });
      inputEl.addEventListener('input', () => {
        if (composing) return;
        run();
      });
    }

    function formatUsageTokensCompact(n) {
      const v = Number(n) || 0;
      if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
      if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
      return String(Math.round(v));
    }

    function formatUsdShort(val) {
      const v = Number(val) || 0;
      if (v > 0 && v < 0.1) return `$${v.toFixed(4)}`;
      if (v === 0) return '$0.00';
      return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
    }

    function getDefaultModelThinkProfile(defaultModelId, apiModels, compatModels, cfg) {
      const clean = String(defaultModelId || 'gemini-4-neon').trim();
      const isCompat = clean.startsWith('compat:');
      const prefs = (cfg && cfg.modelThinkingPrefs && typeof cfg.modelThinkingPrefs === 'object') ? cfg.modelThinkingPrefs : {};
      const globalFallback = ['off', 'low', 'medium', 'high', 'max'].includes(cfg && cfg.thinkingLevel)
        ? cfg.thinkingLevel
        : 'medium';

      if (isCompat) {
        const meta = (compatModels || []).find((m) => m && m.id === clean) || null;
        if (meta && meta.supportsThinking === false) {
          return { configurable: false, isDeepSeek: false, options: [], effectiveLevel: 'off' };
        }
        const rawId = String((meta && meta.rawModelId) || clean.split(':').slice(2).join(':') || clean).toLowerCase();
        const isDs = Boolean(
          (meta && String(meta.preset || '').toLowerCase() === 'deepseek') ||
            (meta && /api\.deepseek\.com/i.test(String(meta.baseUrl || ''))) ||
            /deepseek-(flash|v4)/i.test(rawId)
        );
        const options = isDs
          ? [
              { id: 'off', label: '关闭思考' },
              { id: 'low', label: '低' },
              { id: 'high', label: '高' },
              { id: 'max', label: '极致', tip: 'DeepSeek 128K 长链思考推理' },
            ]
          : [
              { id: 'off', label: '关闭思考' },
              { id: 'low', label: '低' },
              { id: 'medium', label: '中' },
              { id: 'high', label: '高' },
              { id: 'max', label: '极致', tip: '最高深度长链推理（不兼容时自动降级高档）' },
            ];
        let eff = prefs[clean] || (isDs ? 'high' : globalFallback);
        if (isDs && eff === 'medium') eff = 'high';
        if (!options.some((o) => o.id === eff)) eff = options[0].id;
        return { configurable: true, isDeepSeek: isDs, options, effectiveLevel: eff };
      }

      const matched = (apiModels || []).find((m) => m && m.id === clean);
      const supports = matched && typeof matched.supportsThinking === 'boolean'
        ? matched.supportsThinking
        : /gemini-(2\.5|3|4)/i.test(clean);
      if (!supports) {
        return { configurable: false, isDeepSeek: false, options: [], effectiveLevel: 'off' };
      }
      const isG4 = /gemini-4/i.test(clean);
      const options = isG4
        ? [
            { id: 'off', label: '关闭思考' },
            { id: 'low', label: '低' },
            { id: 'medium', label: '中' },
            { id: 'high', label: '高' },
            { id: 'max', label: '极致', tip: 'Gemini 4 Extra High (XHIGH)' },
          ]
        : [
            { id: 'off', label: '关闭思考' },
            { id: 'low', label: '低' },
            { id: 'medium', label: '中' },
            { id: 'high', label: '高' },
          ];
      let eff = prefs[clean] || globalFallback;
      if (!isG4 && eff === 'max') eff = 'high';
      if (!options.some((o) => o.id === eff)) eff = 'medium';
      return { configurable: true, isDeepSeek: false, options, effectiveLevel: eff };
    }

    function formatContextLimitLabel(val) {
      const n = Number(val) || 131072;
      if (n >= 1000000) return '1M';
      if (n === 400000) return '400K';
      if (n === 262144) return '256K';
      if (n === 200000) return '200K';
      if (n === 131072) return '128K';
      if (n === 65536) return '64K';
      if (n % 1024 === 0) return `${n / 1024}K`;
      if (n % 1000 === 0) return `${n / 1000}K`;
      return `${Math.round(n / 1024)}K`;
    }

    function updateExtSubTabBadgesInDom() {
      if (!mainEl || activePage !== 'extensions') return;
      const mcpList = mcpData && Array.isArray(mcpData.servers) ? mcpData.servers : [];
      const mcpEnabled = mcpList.filter((s) => s.enabled).length;
      const mcpTotal = mcpList.length;
      const skillCount = (brainData && Array.isArray(brainData.skills) && brainData.skills.length) || 0;
      const tMcp = mainEl.querySelector('.sc-subtab[data-ext-tab="mcp"]');
      const tBr = mainEl.querySelector('.sc-subtab[data-ext-tab="brain"]');
      if (tMcp) tMcp.textContent = `MCP 服务${mcpTotal ? ` (${mcpEnabled}/${mcpTotal})` : ''}`;
      if (tBr) tBr.textContent = `规约与技能${skillCount ? ` (${skillCount})` : ''}`;
    }

    async function preloadNavCounts() {
      try {
        const tasks = [];
        if (!wsData) tasks.push(window.vibeShell.listWorkspaces().then((r) => { wsData = r; }).catch(() => {}));
        if (!mcpData) tasks.push(window.vibeShell.listMcpServers().then((r) => { mcpData = r; }).catch(() => {}));
        if (!brainData) {
          const activeWsPath = typeof getActiveWorkspacePathCb === 'function' ? String(getActiveWorkspacePathCb() || '').trim() : '';
          tasks.push(window.vibeShell.inspectWorkspaceBrain(activeWsPath || '__global__').then((r) => {
            brainData = { ...(r || {}), _fromSession: Boolean(activeWsPath) };
          }).catch(() => {}));
        }
        if (tasks.length) {
          await Promise.all(tasks);
          if (containerEl && !containerEl.hidden) {
            renderNav();
            updateExtSubTabBadgesInDom();
          }
        }
      } catch {
        // ignore
      }
    }

    function normalizePageTarget(rawPage) {
      const p = String(rawPage || '').trim();
      if (p === 'engines' || p === 'account' || p === 'models') return { page: 'models' };
      if (p === 'workspaces') return { page: 'workspaces' };
      if (p === 'mcp' || p === 'databases') return { page: 'extensions', extSub: 'mcp' };
      if (p === 'brain' || p === 'skills') return { page: 'extensions', extSub: 'brain' };
      if (p === 'extensions') return { page: 'extensions' };
      if (p === 'overview') return { page: 'diagnostics', diagSub: 'overview' };
      if (p === 'handoff') return { page: 'workspaces' };
      if (p === 'ops' || p === 'logs') return { page: 'diagnostics', diagSub: 'logs' };
      if (p === 'diagnostics') return { page: 'diagnostics' };
      if (p === 'general') return { page: 'general' };
      return { page: 'general' };
    }

    function stopTimers() {
      if (logTimer) {
        clearInterval(logTimer);
        logTimer = null;
      }
      logAuto = false;
    }

    function notifyChanged() {
      if (typeof onDataChangedCb === 'function') {
        onDataChangedCb();
      }
    }

    function renderNav() {
      if (!navEl) return;
      const mcpDirty = Boolean((mcpData && mcpData.dirty) || (lastSnapshot && lastSnapshot.mcpDirty));
      const wsCount =
        (wsData && Array.isArray(wsData.workspaces) && wsData.workspaces.length) ||
        (lastSnapshot && Array.isArray(lastSnapshot.workspaceRows) && lastSnapshot.workspaceRows.length) ||
        0;
      const mcpCount =
        (mcpData && Array.isArray(mcpData.servers) && mcpData.servers.filter((s) => s.enabled).length) || 0;

      navEl.innerHTML = PAGES.map((p) => {
        let extra = '';
        if (p.id === 'workspaces' && wsCount > 0) {
          extra = `<span class="sc-nav-badge">${wsCount}</span>`;
        } else if (p.id === 'extensions') {
          extra = mcpDirty
            ? '<span class="sc-dirty-dot" title="MCP 配置已修改，需要重启 Proxy 生效"></span>'
            : mcpCount > 0
            ? `<span class="sc-nav-badge">${mcpCount}</span>`
            : '';
        }
        return `
          <button type="button" class="sc-nav-item${activePage === p.id ? ' active' : ''}" data-sc-page="${p.id}">
            <span class="sc-nav-icon">${NAV_ICONS[p.icon] || ''}</span>
            <span>${esc(p.label)}</span>
            ${extra}
          </button>
        `;
      }).join('');

      navEl.querySelectorAll('.sc-nav-item').forEach((btn) => {
        btn.addEventListener('click', () => switchPage(btn.dataset.scPage));
      });
    }

    let navSeq = 0;
    let navLoadingSeq = 0;
    let pendingScrollReset = false;

    /**
     * 原子提交 .sc-main 内容并在同一同步帧处理滚动位置：
     * - 导航切换（pendingScrollReset=true）时同步置为 0，杜绝"先闪回旧页顶部再异步换新页"的跳动；
     * - 页内操作或后台快照刷新时保持当前 scrollTop 不变。
     */
    function commitMainHtml(html) {
      if (!mainEl) return;
      if (pendingScrollReset) {
        pendingScrollReset = false;
        mainEl.innerHTML = html;
        mainEl.scrollTop = 0;
      } else {
        const keepTop = mainEl.scrollTop;
        mainEl.innerHTML = html;
        mainEl.scrollTop = keepTop;
      }
    }

    async function switchPage(page) {
      const mapped = normalizePageTarget(page);
      if (mapped.extSub) extSubTab = mapped.extSub;
      if (mapped.diagSub) diagSubTab = mapped.diagSub;
      if (mapped.page === 'extensions' && extSubTab === 'brain') {
        skillSearch = '';
      }

      if ((mapped.page !== 'diagnostics' || diagSubTab !== 'logs') && logTimer) {
        stopTimers();
      }
      activePage = PAGES.some((p) => p.id === mapped.page) ? mapped.page : 'models';
      pendingScrollReset = true;
      const seq = ++navSeq;
      navLoadingSeq = seq;
      renderNav();
      if (!mainEl) return;

      try {
        if (activePage === 'models') await renderModelsPage(seq);
        else if (activePage === 'workspaces') await loadWorkspaces(seq);
        else if (activePage === 'extensions') await loadExtensions(seq);
        else if (activePage === 'diagnostics') await loadDiagnosticsPage(seq);
        else if (activePage === 'general') await renderGeneralPage(seq);
      } finally {
        if (navLoadingSeq === seq) navLoadingSeq = 0;
      }
    }

    async function open(page = 'general', snapshot = null) {
      if (snapshot) lastSnapshot = snapshot;
      const wasHidden = Boolean(containerEl && containerEl.hidden);
      await switchPage(page || activePage);
      if (containerEl && wasHidden) {
        containerEl.hidden = false;
        if (mainEl) mainEl.scrollTop = 0;
      }
      preloadNavCounts();
    }

    function close() {
      stopTimers();
      if (containerEl) containerEl.hidden = true;
    }

    function setSnapshot(snapshot) {
      lastSnapshot = snapshot;
      if (!containerEl || containerEl.hidden) return;
      renderNav();
      // 正在切页、模态框开启或焦点位于输入控件内时不打断重绘
      if (navLoadingSeq !== 0) return;
      if (window.VibeUI && typeof window.VibeUI.isModalOpen === 'function' && window.VibeUI.isModalOpen()) {
        return;
      }
      const ae = document.activeElement;
      if (ae && containerEl.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
        return;
      }
      if (activePage === 'models') {
        const nextAuthSig = getSnapshotAuthSig(snapshot);
        if (nextAuthSig && nextAuthSig !== lastModelsSnapshotAuthSig) {
          renderModelsPage(navSeq);
        }
      } else if (activePage === 'general') {
        renderGeneralPage(navSeq);
      } else if (activePage === 'diagnostics' && diagSubTab === 'overview' && overviewData) {
        renderDiagnosticsPage();
      }
    }

    // ================= 账号与模型 (models) =================
    async function renderModelsPage(expectedSeq = navSeq) {
      if (!mainEl) return;
      const renderSeq = ++modelsRenderSeq;
      const [boot, diagSnap] = await Promise.all([
        window.vibeShell.codeBootstrap().catch(() => ({})),
        lastSnapshot ? Promise.resolve(lastSnapshot) : window.vibeShell.getDiagnostics().catch(() => ({})),
      ]);
      if (expectedSeq !== navSeq || renderSeq !== modelsRenderSeq || activePage !== 'models') return;
      lastSnapshot = diagSnap || lastSnapshot || {};
      lastModelsSnapshotAuthSig = getSnapshotAuthSig(lastSnapshot);

      const sec = boot.secretStatus || {};
      const cfg = boot.config || {};
      const quota = boot.quota || {};
      const catalog = boot.catalog || { apiModels: [], compatModels: [], compatProviders: [], compatPresets: [], thinkingLevels: [] };
      const apiModels = Array.isArray(catalog.apiModels) ? catalog.apiModels : [];
      const compatModels = Array.isArray(catalog.compatModels) ? catalog.compatModels : [];
      const compatProviders = Array.isArray(catalog.compatProviders) ? catalog.compatProviders : [];
      const compatPresets = Array.isArray(catalog.compatPresets) ? catalog.compatPresets : [];
      const defaultApiModel = cfg.defaultApiModel || 'gemini-4-neon';
      const hasDefaultInList =
        apiModels.some((m) => m && m.id === defaultApiModel) ||
        compatModels.some((m) => m && m.id === defaultApiModel);
      const enabledCompatProvidersCount = compatProviders.filter((p) => p && p.enabled !== false).length;
      const shouldOpenCompat = Boolean(compatFoldOpen || compatProviders.length > 0);
      const compatUsageText = `兼容渠道本月已调用 ${Number(quota.compatCallsMonth) || 0} 次 · 输入 ${Number(quota.compatPromptTokens || 0).toLocaleString()} / 输出 ${Number(quota.compatOutputTokens || 0).toLocaleString()} Tokens`;
      const thinkProfile = getDefaultModelThinkProfile(defaultApiModel, apiModels, compatModels, cfg);
      const thinkingLevel = thinkProfile.effectiveLevel;
      const thinkingOptions = thinkProfile.options;

      const apiReady = Boolean(sec.hasGeminiApiKey);
      const maskedSuffix = sec.maskedKey ? ` (${esc(sec.maskedKey)})` : '';

      const auth = (lastSnapshot && lastSnapshot.authStatus) || {};
      const hasWebLogin = Boolean(auth.hasLoginSession);
      const official = (lastSnapshot && lastSnapshot.officialBrowser) || {};
      const shortBrowser = official.found && official.name && official.name.includes('Edge') ? 'Edge' : 'Chrome';
      const bridge = (lastSnapshot && lastSnapshot.bridgeAuthState) || {};
      const showBridgeStatuses = new Set(['launching', 'waiting-login', 'syncing', 'error', 'cancelled', 'success']);
      const showBridgeBox = Boolean(bridge.status && showBridgeStatuses.has(bridge.status) && bridge.message);
      const activeWaiting = bridge.status === 'launching' || bridge.status === 'waiting-login' || bridge.status === 'syncing';

      let preset = cfg.apiBudgetPreset || 'pro';
      if (!['pro', 'ultra5', 'ultra', 'custom', 'unlimited'].includes(preset)) preset = 'pro';
      const isUnlimited = preset === 'unlimited' || Boolean(quota.apiUnlimited);
      const monthBudgetVal =
        Number(cfg.apiMonthBudgetUsd) > 0
          ? Number(cfg.apiMonthBudgetUsd)
          : preset === 'ultra'
          ? 100
          : preset === 'ultra5'
          ? 40
          : 10;
      const warnBudgetVal = Number(cfg.apiWarnUsd) > 0 ? Number(cfg.apiWarnUsd) : Number((monthBudgetVal * 0.8).toFixed(2));
      const apiMonthUsdVal = Number(quota.apiMonthUsd || 0);
      const budgetSummary = isUnlimited
        ? `${formatUsdShort(apiMonthUsdVal)}（不限预算）`
        : `${formatUsdShort(apiMonthUsdVal)} / $${monthBudgetVal}`;
      const apiModelsCount = (catalog.apiModels || []).length;
      const apiUsageCompactText = `${Number(quota.apiCallsMonth) || 0} 次 · 入 ${formatUsageTokensCompact(quota.apiPromptTokens)} / 出 ${formatUsageTokensCompact(quota.apiOutputTokens)}`;
      const apiUsageTooltip = `${quota.apiCalibratedAt ? '已校准基线' : '仅本客户端本地估算'} · 思考 ${formatUsageTokensCompact(quota.apiThoughtTokens)} · 不含其他端消耗，实际扣费与封顶以 Google Cloud 账单为准（点「校准」可对齐真实账单）`;

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">账号与模型</h1>
            <p class="sc-page-desc">统一管理 Gemini Web 官方账号、Gemini API 密钥预算、可选兼容 OpenAI 模型与网络代理</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scEngRefresh">刷新状态</button>
          </div>
        </div>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>Gemini Web（官方网页端 · 安全隔离）</h2>
              <p class="sc-card-sub">对 accounts.google.com 与 gemini.google.com 保持零脚本注入、零 CDP 自动化；如遇风控或 Passkey 校验，可借道本机正版 ${esc(shortBrowser)} 登录并持久同步会话</p>
            </div>
            <span class="sc-tag ${hasWebLogin ? 'ok' : 'warn'}">${hasWebLogin ? '✓ 已登录 · 免登持久化' : '○ 未登录 · 待登录'}</span>
          </div>

          <div class="sc-auth-actions">
            <button type="button" class="btn-primary-sm" id="scAccOfficialAuth" ${official.found ? '' : 'disabled'}>
              用官方 ${esc(shortBrowser)} 安全登录
            </button>
            <button type="button" class="btn-ghost" id="scAccClearCache">仅清页面缓存</button>
            <button type="button" class="btn-ghost" id="scAccResetBridge">重置官方登录桥目录</button>
          </div>

          ${
            showBridgeBox
              ? `<div class="bridge-auth-box ${bridge.status === 'error' ? 'error' : ''}" style="margin-top: 12px;">
                  <div class="bridge-auth-msg">${esc(bridge.message)}</div>
                  ${
                    activeWaiting
                      ? `<div class="bridge-auth-actions">
                          <button type="button" class="btn-mini-ok" id="scAccBridgeSync" ${bridge.status === 'syncing' ? 'disabled' : ''}>立即同步</button>
                          <button type="button" class="btn-mini-ghost" id="scAccBridgeCancel">取消</button>
                        </div>`
                      : ''
                  }
                </div>`
              : ''
          }
        </div>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>Gemini API（编码工作台引擎 · 模型与预算）</h2>
              <p class="sc-card-sub">直连原生 Gemini API 模型、调节思考深度并联动本地工程工具；密钥仅通过系统级 DPAPI 加密存盘</p>
            </div>
            <span class="sc-tag ${apiReady ? 'ok' : 'warn'}">${apiReady ? `✓ 已加密${maskedSuffix}` : '○ 待配置 Key'}${apiModelsCount ? ` · ${apiModelsCount} 模型` : ''}</span>
          </div>

          <details class="sc-guide-fold sc-fold" id="scApiGuideFold" ${apiGuideOpen ? 'open' : ''}>
            <summary>
              <span>API Key 与订阅开发者权益绑定指引（如 Google AI Pro / Ultra 赠金）</span>
            </summary>
            <div style="margin-top: 10px;">
              <div class="sc-guide-steps">
                <div class="sc-guide-step">
                  <strong>1. 关联 Cloud Billing 结算账号</strong>：在 Google Cloud Console 创建或关联支持外币支付的 Billing 账号（若有订阅赠金，系统将优先抵扣赠金）。
                </div>
                <div class="sc-guide-step">
                  <strong>2. 激活订阅开发者额度（可选）</strong>：Google AI Pro（$10/月）、Ultra 5x（$40/月）与 Ultra 20x（$100/月）含对应月度 Gemini API 赠金，可在 Google AI Studio 或 Developer Program 权益页领取并绑定上述 Billing（家庭组共享成员不享此权益）。
                </div>
                <div class="sc-guide-step">
                  <strong>3. 生成 API Key</strong>：在 Google AI Studio 确认所选项目已绑定结算账号，创建或复制 GEMINI_API_KEY。
                </div>
                <div class="sc-guide-step">
                  <strong>4. 保存并同步模型</strong>：在下方填入 Key 加密保存，点击「测试并拉取可用模型」即可动态更新模型目录。
                </div>
              </div>
              <div class="sc-auth-actions" style="margin-top: 10px;">
                <button type="button" class="btn-ghost" data-ext-url="https://console.cloud.google.com/billing">1. Cloud Billing ↗</button>
                <button type="button" class="btn-ghost" data-ext-url="https://developers.google.com/program">2. Developer Program 权益 ↗</button>
                <button type="button" class="btn-ghost" data-ext-url="https://aistudio.google.com/apikey">3. Google AI Studio ↗</button>
              </div>
            </div>
          </details>

          <div class="sc-inline-row" style="margin: 12px 0 12px;">
            <input type="password" id="scApiKeyInput" class="search-input flex-1 mono" placeholder="${apiReady ? `已加密存储${maskedSuffix} · 输入新 Key 可覆盖` : '粘贴 AIza... 开头的 GEMINI_API_KEY'}" />
            <button type="button" class="btn-primary-sm" id="scApiKeySave">加密保存</button>
            <button type="button" class="btn-ghost" id="scApiFetchModels">测试并拉取可用模型</button>
            ${apiReady ? '<button type="button" class="btn-mini-danger" id="scApiKeyClear">清除 Key</button>' : ''}
          </div>

          <div class="kv-list" style="margin-top: 10px;">
            <div class="sc-kv-subhead first">新建会话默认配置</div>
            <div class="kv-row">
              <span class="kv-key">新建会话默认模型</span>
              <span class="kv-val" style="display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap;">
                <select id="scDefaultApiModel" class="sc-select" style="width:auto;min-width:240px;max-width:340px;" title="选择新建编码会话时默认使用的模型">
                  ${!hasDefaultInList ? `<option value="${esc(defaultApiModel)}" selected>${esc(defaultApiModel)}</option>` : ''}
                  ${
                    compatModels.length > 0
                      ? `<optgroup label="Gemini API 模型">
                          ${apiModels
                            .map((m) => `<option value="${esc(m.id)}" ${m.id === defaultApiModel ? 'selected' : ''}>${esc(m.label || m.id)}</option>`)
                            .join('')}
                        </optgroup>
                        <optgroup label="兼容 OpenAI 渠道">
                          ${compatModels
                            .map((m) => `<option value="${esc(m.id)}" ${m.id === defaultApiModel ? 'selected' : ''}>${esc(m.rawModelId || m.label)} (${esc(m.providerName)})</option>`)
                            .join('')}
                        </optgroup>`
                      : apiModels
                          .map((m) => `<option value="${esc(m.id)}" ${m.id === defaultApiModel ? 'selected' : ''}>${esc(m.label || m.id)}</option>`)
                          .join('')
                  }
                </select>
              </span>
            </div>
            <div class="kv-row">
              <span class="kv-key">新建会话思考深度</span>
              <span class="kv-val">
                ${
                  thinkProfile.configurable
                    ? `<div class="sc-chips" style="justify-content: flex-end;">
                        ${thinkingOptions
                          .map(
                            (opt) =>
                              `<button type="button" class="sc-chip ${thinkingLevel === opt.id ? 'active' : ''}" data-sc-think="${opt.id}"${opt.tip ? ` title="${esc(opt.tip)}"` : ''}>${opt.label}</button>`
                          )
                          .join('')}
                      </div>`
                    : '<span class="muted">当前默认模型不支持思考深度调节</span>'
                }
              </span>
            </div>

            <div class="sc-kv-subhead">本月用量与预算护栏</div>
            <div class="kv-row">
              <span class="kv-key" title="${esc(apiUsageTooltip)}">本月预估消耗</span>
              <span class="kv-val sc-usage-inline" title="${esc(apiUsageTooltip)}">
                <span class="sc-usage-meta mono">${esc(apiUsageCompactText)}</span>
                <strong class="mono">${esc(budgetSummary)}</strong>
                <button type="button" class="btn-mini-ghost" id="scCalibrateUsageBtn" title="${esc(apiUsageTooltip)}">校准</button>
              </span>
            </div>
            <div class="kv-row">
              <span class="kv-key">订阅档位与预算模式</span>
              <span class="kv-val">
                <div class="sc-chips" style="justify-content: flex-end;">
                  <button type="button" class="sc-chip ${preset === 'pro' ? 'active' : ''}" data-sc-preset="pro">AI Pro ($10)</button>
                  <button type="button" class="sc-chip ${preset === 'ultra5' ? 'active' : ''}" data-sc-preset="ultra5">Ultra 5x ($40)</button>
                  <button type="button" class="sc-chip ${preset === 'ultra' ? 'active' : ''}" data-sc-preset="ultra">Ultra 20x ($100)</button>
                  <button type="button" class="sc-chip ${preset === 'custom' ? 'active' : ''}" data-sc-preset="custom">自定义</button>
                  <button type="button" class="sc-chip ${preset === 'unlimited' ? 'active' : ''}" data-sc-preset="unlimited">不限预算</button>
                </div>
              </span>
            </div>
            ${
              isUnlimited
                ? `<div class="kv-row">
                    <span class="kv-key">月度预算护栏</span>
                    <span class="kv-val muted">当前不设预算上限，按 Google Cloud 实际账单计费</span>
                  </div>`
                : `<div class="kv-row" id="scBudgetCustomRow">
                    <span class="kv-key">月度预算护栏 ($)</span>
                    <span class="kv-val" style="display:flex;gap:10px;align-items:center;justify-content:flex-end;flex-wrap:wrap;">
                      <span>提醒阈值</span>
                      <input type="number" step="0.5" min="0.1" id="scBudgetWarn" class="search-input compact mono" style="width:78px;" value="${esc(warnBudgetVal)}" />
                      <span>月上限</span>
                      <input type="number" step="1" min="0.5" id="scBudgetMax" class="search-input compact mono" style="width:78px;" value="${esc(monthBudgetVal)}" />
                      <button type="button" class="btn-ghost-sm" id="scSaveBudget">保存预算</button>
                    </span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">达上限暂停 API</span>
                    <span class="kv-val sc-kv-stack">
                      <label class="sc-inline-switch" title="本月预估费用达到月上限时自动暂停继续发起 Gemini API 请求（即时生效）">
                        <span class="switch sm"><input type="checkbox" id="scBudgetHardStop" ${cfg.apiHardStop ? 'checked' : ''}><span class="slider"></span></span>
                        <span id="scBudgetHardStopLabel">${cfg.apiHardStop ? '已开启：达上限自动拦截' : '已关闭：仅提醒，不拦截请求'}</span>
                      </label>
                    </span>
                  </div>`
            }
          </div>
        </div>

        <details class="sc-card sc-advanced-fold" id="scCompatFold" ${shouldOpenCompat ? 'open' : ''}>
          <summary>
            <div class="sc-summary-left">
              <span class="sc-summary-title">兼容 OpenAI 协议模型（可选）</span>
              <span class="sc-tag ${enabledCompatProvidersCount > 0 ? 'ok' : ''}">${
                compatProviders.length === 0
                  ? '未配置'
                  : `已启用 ${enabledCompatProvidersCount}/${compatProviders.length} 渠道 · ${compatModels.length} 个模型`
              }</span>
            </div>
            <div class="sc-head-actions">
              <button type="button" class="btn-mini-ghost" id="scCompatAddBtn">+ 添加渠道</button>
            </div>
          </summary>

          <p class="sc-card-sub" style="margin-top:8px;">
            作为 Gemini 月度 API 预算耗尽时的平滑补充，支持标准 OpenAI <code>/v1/chat/completions</code> 协议（DeepSeek / 硅基流动 / 阿里云百炼 / OpenRouter / 本地 Ollama 等），调用不计入也不受 Gemini 预算限制。
          </p>

          ${
            compatProviders.length === 0
              ? `<div class="sc-compat-preset-row">
                  <span style="font-size:12px;color:var(--text-muted);margin-right:4px;">一键添加常用预设：</span>
                  ${compatPresets
                    .map(
                      (pr) =>
                        `<button type="button" class="sc-chip sc-compat-quick-preset" data-preset-id="${esc(pr.id)}">+ ${esc(pr.name)}</button>`
                    )
                    .join('')}
                </div>`
              : `<div class="sc-compat-usage-bar">
                  <span>密钥独立加密存盘 · 不计入 Gemini 月预算</span>
                  <span class="mono">${esc(compatUsageText)}</span>
                </div>
                <div class="sc-compat-list">
                  ${compatProviders
                    .map((p) => {
                      const isOn = p.enabled !== false;
                      const keyBadge = p.hasKey
                        ? `<span class="sc-tag ok">已加密 (${esc(p.maskedKey)})</span>`
                        : p.needsKey
                        ? '<span class="sc-tag warn">未填 Key</span>'
                        : '<span class="sc-tag">免 Key</span>';
                      const modChips = Array.isArray(p.models) && p.models.length > 0
                        ? p.models.map((mid) => `<span class="sc-compat-chip mono">${esc(mid)}</span>`).join('')
                        : '<span style="font-size:11.5px;color:var(--warn-fg);">尚未勾选模型（点击编辑选择）</span>';
                      return `
                        <div class="sc-compat-row${isOn ? '' : ' is-disabled'}" data-compat-id="${esc(p.id)}">
                          <div class="sc-compat-row-main">
                            <div class="sc-compat-row-title">
                              <span>${esc(p.name)}</span>
                              ${keyBadge}
                              ${p.useProxy ? '<span class="sc-tag">经代理</span>' : ''}
                              ${p.supportsReasoningEffort ? '<span class="sc-tag">支持思考档位</span>' : ''}
                            </div>
                            <div class="sc-compat-row-sub mono">${esc(p.baseUrl)} · 上下文 ${esc(formatContextLimitLabel(p.contextLimit))}</div>
                            <div class="sc-compat-models-chips">${modChips}</div>
                          </div>
                          <div class="sc-compat-row-actions">
                            <label class="switch sm" title="${isOn ? '停用该渠道' : '启用该渠道'}">
                              <input type="checkbox" class="sc-compat-toggle" data-compat-id="${esc(p.id)}" ${isOn ? 'checked' : ''} />
                              <span class="slider"></span>
                            </label>
                            <button type="button" class="btn-mini-ghost sc-compat-edit" data-compat-id="${esc(p.id)}">编辑</button>
                            <button type="button" class="btn-mini-danger sc-compat-del" data-compat-id="${esc(p.id)}">删除</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </details>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>网络代理与连通性</h2>
              <p class="sc-card-sub">用于 Google OAuth 与 Gemini API 出网通信（本机 127.0.0.1 MCP 服务始终直连）</p>
            </div>
          </div>
          <div class="sc-inline-row">
            <input type="text" id="scProxyInput" class="search-input flex-1 mono" value="${esc(cfg.proxyUrl || '')}" placeholder="留空自动沿用系统环境变量 HTTPS_PROXY；或填写 http://127.0.0.1:7890" />
            <button type="button" class="btn-primary-sm" id="scSaveProxy">保存代理</button>
            <button type="button" class="btn-ghost" id="scTestProxy">测试 Google 连通性</button>
          </div>
          <div id="scProxyTestResult" class="sc-card-sub" style="margin-top:8px;"></div>
        </div>
      `);

      document.getElementById('scEngRefresh').addEventListener('click', async () => {
        lastSnapshot = await window.vibeShell.getDiagnostics().catch(() => lastSnapshot);
        await renderModelsPage();
      });

      const guideFold = document.getElementById('scApiGuideFold');
      if (guideFold) {
        guideFold.addEventListener('toggle', () => {
          apiGuideOpen = guideFold.open;
        });
      }

      const defaultModelSel = document.getElementById('scDefaultApiModel');
      if (defaultModelSel) {
        defaultModelSel.addEventListener('change', async () => {
          const nextModel = defaultModelSel.value;
          await window.vibeShell.saveEngineConfig({ defaultApiModel: nextModel });
          notifyChanged();
          const chosen = apiModels.find((m) => m && m.id === nextModel);
          const chosenCompat = compatModels.find((m) => m && m.id === nextModel);
          const displayLabel = chosen
            ? chosen.label || nextModel
            : chosenCompat
            ? `${chosenCompat.rawModelId || chosenCompat.label} (${chosenCompat.providerName})`
            : nextModel;
          showToast(`新建会话默认模型已设为「${displayLabel}」`);
          await renderModelsPage();
        });
      }

      const compatFold = document.getElementById('scCompatFold');
      if (compatFold) {
        compatFold.addEventListener('toggle', () => {
          compatFoldOpen = compatFold.open;
        });
      }

      const openCompatProviderModal = (existingProvider = null, initialPresetId = '') => {
        const isNew = !existingProvider;
        const pickPresetObj = (pid) => compatPresets.find((pr) => pr.id === pid) || null;
        const initPreset = initialPresetId
          ? pickPresetObj(initialPresetId)
          : existingProvider
          ? pickPresetObj(existingProvider.preset)
          : pickPresetObj('deepseek') || compatPresets[0] || null;
        const getManualPlaceholder = (pr) => {
          const ex = pr && Array.isArray(pr.defaultModels) && pr.defaultModels[0];
          return ex ? `手动补充 Model ID（如 ${ex}）` : '手动补充 Model ID';
        };

        const state = {
          id: existingProvider ? existingProvider.id : '',
          preset: existingProvider ? existingProvider.preset : (initPreset ? initPreset.id : 'custom'),
          name: existingProvider ? existingProvider.name : (initPreset ? initPreset.name : ''),
          baseUrl: existingProvider ? existingProvider.baseUrl : (initPreset ? initPreset.baseUrl : ''),
          enabled: existingProvider ? existingProvider.enabled !== false : true,
          useProxy: existingProvider ? Boolean(existingProvider.useProxy) : Boolean(initPreset && initPreset.useProxy),
          supportsReasoningEffort: existingProvider
            ? Boolean(existingProvider.supportsReasoningEffort)
            : Boolean(initPreset && initPreset.supportsReasoningEffort),
          contextLimit: existingProvider
            ? Number(existingProvider.contextLimit) || 131072
            : (initPreset && initPreset.contextLimit) || 131072,
          hasStoredKey: Boolean(existingProvider && existingProvider.hasKey),
          maskedKey: (existingProvider && existingProvider.maskedKey) || '',
          clearKey: false,
          fetchedModels: existingProvider && Array.isArray(existingProvider.fetchedModels)
            ? Array.from(new Set(existingProvider.fetchedModels.filter(Boolean)))
            : [],
          selectedModels: new Set(
            existingProvider && Array.isArray(existingProvider.models)
              ? existingProvider.models.filter(Boolean)
              : []
          ),
          hasFetched: Boolean(existingProvider && Array.isArray(existingProvider.fetchedModels) && existingProvider.fetchedModels.length > 0),
          filterText: '',
          filterTab: 'all',
          showAllRows: false,
        };
        let fetchSeq = 0;

        openModal({
          title: isNew ? '添加兼容 OpenAI 渠道' : `编辑兼容渠道：${existingProvider.name}`,
          wide: true,
          closeOnBackdrop: false,
          bodyHtml: `
            <div class="sc-form-row">
              <label class="sc-form-label">常用预设（点击一键填充推荐地址与默认参数）</label>
              <div class="sc-chips" id="mCompatPresetChips">
                ${compatPresets
                  .map(
                    (pr) =>
                      `<button type="button" class="sc-chip ${state.preset === pr.id ? 'active' : ''}" data-m-preset="${esc(pr.id)}">${esc(pr.name)}</button>`
                  )
                  .join('')}
              </div>
              <div id="mCompatPresetHint" class="sc-card-sub" style="margin-top:4px;">${esc((initPreset && initPreset.hint) || '')}</div>
            </div>
            <div class="sc-form-grid-2">
              <div class="sc-form-row">
                <label class="sc-form-label">渠道名称</label>
                <input type="text" id="mCompatName" class="sc-input" value="${esc(state.name)}" placeholder="例如 DeepSeek / 本地 Ollama" />
              </div>
              <div class="sc-form-row">
                <label class="sc-form-label">上下文窗口上限</label>
                <select id="mCompatCtxLimit" class="sc-select">
                  <option value="65536" ${state.contextLimit === 65536 ? 'selected' : ''}>64K (65,536)</option>
                  <option value="131072" ${state.contextLimit === 131072 ? 'selected' : ''}>128K (131,072)</option>
                  <option value="200000" ${state.contextLimit === 200000 ? 'selected' : ''}>200K (200,000)</option>
                  <option value="262144" ${state.contextLimit === 262144 ? 'selected' : ''}>256K (262,144)</option>
                  <option value="400000" ${state.contextLimit === 400000 ? 'selected' : ''}>400K (400,000)</option>
                  <option value="1000000" ${state.contextLimit >= 1000000 ? 'selected' : ''}>1M (1,000,000)</option>
                  ${![65536, 131072, 200000, 262144, 400000].includes(state.contextLimit) && state.contextLimit < 1000000 ? `<option value="${state.contextLimit}" selected>${esc(formatContextLimitLabel(state.contextLimit))} (${state.contextLimit.toLocaleString()})</option>` : ''}
                </select>
              </div>
            </div>
            <div class="sc-form-row">
              <label class="sc-form-label">接口 Base URL（填至 /v1 即可，支持 https:// 或本机/局域网 http://）</label>
              <input type="text" id="mCompatBaseUrl" class="sc-input mono" value="${esc(state.baseUrl)}" placeholder="https://api.deepseek.com/v1" />
            </div>
            <div class="sc-form-row">
              <label class="sc-form-label" style="display:flex;align-items:center;justify-content:space-between;">
                <span>API Key（使用系统级加密保存；本地 Ollama 等免认证服务可留空）</span>
                ${state.hasStoredKey ? '<button type="button" class="btn-mini-ghost" id="mCompatClearKey">清除已存 Key</button>' : ''}
              </label>
              <input type="password" id="mCompatKey" class="sc-input mono" placeholder="${
                state.hasStoredKey
                  ? `已加密存储 (${esc(state.maskedKey)}) · 留空保持不变，输入新 Key 可覆盖`
                  : '输入 sk-... API Key（本地免 Key 服务留空）'
              }" />
            </div>
            <div class="sc-inline-row" style="gap:18px;flex-wrap:wrap;margin-bottom:10px;">
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                <input type="checkbox" id="mCompatUseProxy" ${state.useProxy ? 'checked' : ''} /> 经全局代理访问（127.0.0.1 本机始终直连）
              </label>
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                <input type="checkbox" id="mCompatReasoning" ${state.supportsReasoningEffort ? 'checked' : ''} /> 请求支持 reasoning_effort 思考档位参数
              </label>
            </div>
            <div class="sc-form-row sc-compat-model-section">
              <div class="sc-compat-sec-head">
                <div class="sc-compat-sec-title">
                  <span class="sc-form-label" style="margin-bottom:0;">启用模型</span>
                  <span class="sc-compat-summary-badge" id="mCompatModelSummary">尚未拉取</span>
                </div>
                <button type="button" class="btn-ghost-sm" id="mCompatFetchBtn">测试并拉取可用模型</button>
              </div>
              <div id="mCompatFetchStatus" class="sc-card-sub" style="margin:4px 0 6px;"></div>

              <div class="sc-compat-selected-bar" id="mCompatSelectedBar" hidden>
                <div class="sc-compat-sel-head">
                  <span class="sc-compat-sel-title" id="mCompatSelectedTitle">已启用 (0)</span>
                  <button type="button" class="link-btn sc-compat-clear-btn" id="mCompatClearSelected">清空</button>
                </div>
                <div class="sc-compat-sel-pills" id="mCompatSelectedPills"></div>
              </div>

              <div class="sc-compat-list-box" id="mCompatCandidateCard">
                <div class="sc-compat-list-toolbar" id="mCompatListToolbar" hidden>
                  <div class="sc-compat-list-head-row">
                    <span class="sc-compat-list-caption" id="mCompatListCaption">可用模型（点击勾选启用）</span>
                    <button type="button" class="btn-mini-ghost" id="mCompatPickRecommended" hidden>一键勾选推荐</button>
                  </div>
                  <div class="sc-compat-filter-bar" id="mCompatFilterBar" hidden>
                    <input type="text" id="mCompatModelFilter" class="search-input compact sc-compat-filter-input" placeholder="输入关键词筛选可用模型..." />
                    <div class="sc-compat-tabs" id="mCompatFilterTabs" role="tablist">
                      <button type="button" class="sc-compat-tab active" data-filter-tab="all">全部</button>
                      <button type="button" class="sc-compat-tab" data-filter-tab="recommended" id="mCompatTabRec" hidden>推荐</button>
                      <button type="button" class="sc-compat-tab" data-filter-tab="selected" id="mCompatTabSel">已选 (0)</button>
                    </div>
                  </div>
                </div>
                <div id="mCompatModelListWrap"></div>
              </div>

              <div class="sc-inline-row sc-compat-manual-bar">
                <input type="text" id="mCompatManualInput" class="search-input compact flex-1 mono" placeholder="${esc(getManualPlaceholder(initPreset))}" />
                <button type="button" class="btn-ghost-sm" id="mCompatManualAdd">添加</button>
              </div>
            </div>
          `,
          footerHtml: `
            <button type="button" class="btn-ghost" id="mCompatCancel">取消</button>
            <button type="button" class="btn-primary-sm" id="mCompatSave">保存渠道</button>
          `,
          onMount: () => {
            const nameEl = document.getElementById('mCompatName');
            const baseEl = document.getElementById('mCompatBaseUrl');
            const ctxEl = document.getElementById('mCompatCtxLimit');
            const keyEl = document.getElementById('mCompatKey');
            const proxyEl = document.getElementById('mCompatUseProxy');
            const reasonEl = document.getElementById('mCompatReasoning');
            const hintEl = document.getElementById('mCompatPresetHint');
            const summaryEl = document.getElementById('mCompatModelSummary');
            const selectedBarEl = document.getElementById('mCompatSelectedBar');
            const selectedTitleEl = document.getElementById('mCompatSelectedTitle');
            const selectedPillsEl = document.getElementById('mCompatSelectedPills');
            const clearSelectedBtn = document.getElementById('mCompatClearSelected');
            const toolbarEl = document.getElementById('mCompatListToolbar');
            const captionEl = document.getElementById('mCompatListCaption');
            const pickRecBtn = document.getElementById('mCompatPickRecommended');
            const filterBarEl = document.getElementById('mCompatFilterBar');
            const filterEl = document.getElementById('mCompatModelFilter');
            const filterTabsEl = document.getElementById('mCompatFilterTabs');
            const tabRecEl = document.getElementById('mCompatTabRec');
            const tabSelEl = document.getElementById('mCompatTabSel');
            const listWrapEl = document.getElementById('mCompatModelListWrap');
            const manualEl = document.getElementById('mCompatManualInput');
            const fetchBtn = document.getElementById('mCompatFetchBtn');
            const fetchStatusEl = document.getElementById('mCompatFetchStatus');
            const clearKeyBtn = document.getElementById('mCompatClearKey');

            const formatModelIdHtml = (mid) => {
              const s = String(mid || '');
              const slashIdx = s.indexOf('/');
              if (slashIdx <= 0 || slashIdx >= s.length - 1) return `<span>${esc(s)}</span>`;
              return `<span class="sc-compat-pick-vendor">${esc(s.slice(0, slashIdx + 1))}</span><span>${esc(s.slice(slashIdx + 1))}</span>`;
            };

            const getOrderedCandidateInfo = () => {
              const rawPool = Array.from(new Set((state.fetchedModels || []).filter(Boolean)));
              const curPr = pickPresetObj(state.preset);
              const defList = curPr && Array.isArray(curPr.defaultModels) ? curPr.defaultModels : [];
              const recOrdered = [];
              const recLowerSet = new Set();
              for (const defId of defList) {
                const targetLower = String(defId || '').toLowerCase();
                const hit = rawPool.find((id) => id === defId) || rawPool.find((id) => id.toLowerCase() === targetLower);
                if (hit && !recLowerSet.has(hit.toLowerCase())) {
                  recOrdered.push(hit);
                  recLowerSet.add(hit.toLowerCase());
                }
              }
              const rest = rawPool.filter((id) => !recLowerSet.has(id.toLowerCase()));
              return {
                ordered: [...recOrdered, ...rest],
                recOrdered,
                recExactSet: new Set(recOrdered),
              };
            };

            const renderModelSection = () => {
              const selList = Array.from(state.selectedModels);
              const fetchedCount = state.fetchedModels.length;

              if (summaryEl) {
                if (fetchedCount > 0) {
                  summaryEl.textContent = `共 ${fetchedCount} 个可用 · 已启用 ${selList.length} 个`;
                  summaryEl.classList.toggle('is-ok', selList.length > 0);
                } else if (selList.length > 0) {
                  summaryEl.textContent = `已手动启用 ${selList.length} 个`;
                  summaryEl.classList.add('is-ok');
                } else {
                  summaryEl.textContent = '尚未拉取';
                  summaryEl.classList.remove('is-ok');
                }
              }

              if (selectedBarEl && selectedTitleEl && selectedPillsEl) {
                selectedBarEl.hidden = selList.length === 0;
                selectedTitleEl.textContent = `已启用 (${selList.length})`;
                selectedPillsEl.innerHTML = selList
                  .map(
                    (mid) =>
                      `<button type="button" class="sc-compat-sel-pill mono" data-m-unpick="${esc(mid)}" title="点击移除 ${esc(mid)}"><span>✓ ${esc(mid)}</span><span class="sc-compat-sel-x" aria-hidden="true">×</span></button>`
                  )
                  .join('');
                selectedPillsEl.querySelectorAll('[data-m-unpick]').forEach((pillBtn) => {
                  pillBtn.addEventListener('click', () => {
                    const mid = pillBtn.dataset.mUnpick || '';
                    if (!mid) return;
                    state.selectedModels.delete(mid);
                    renderModelSection();
                  });
                });
              }

              if (!listWrapEl) return;
              const prevListEl = listWrapEl.querySelector('.sc-compat-pick-list');
              const prevScrollTop = prevListEl ? prevListEl.scrollTop : 0;

              if (fetchedCount === 0) {
                if (toolbarEl) toolbarEl.hidden = true;
                if (filterBarEl) filterBarEl.hidden = true;
                if (pickRecBtn) pickRecBtn.hidden = true;
                const emptyText =
                  selList.length > 0
                    ? `当前已手动启用 ${selList.length} 个模型；如需查看服务端完整模型池，可点击右上「测试并拉取可用模型」。`
                    : '填好接口地址与 API Key 后点击右上「测试并拉取可用模型」，或在下方直接输入 Model ID 添加。';
                listWrapEl.innerHTML = `<div class="sc-compat-empty">${esc(emptyText)}</div>`;
                return;
              }

              const { ordered, recOrdered, recExactSet } = getOrderedCandidateInfo();
              if (recOrdered.length === 0 && state.filterTab === 'recommended') {
                state.filterTab = 'all';
              }

              if (toolbarEl) toolbarEl.hidden = false;
              if (captionEl) {
                captionEl.textContent = `可用模型（点击勾选 · 共 ${ordered.length} 个）`;
              }
              if (pickRecBtn) {
                if (recOrdered.length > 0) {
                  pickRecBtn.hidden = false;
                  const allRecSelected = recOrdered.every((id) => state.selectedModels.has(id));
                  pickRecBtn.disabled = allRecSelected;
                  pickRecBtn.textContent = allRecSelected ? '已勾选推荐' : `一键勾选推荐 (${recOrdered.length})`;
                } else {
                  pickRecBtn.hidden = true;
                }
              }

              const showFilterControls = ordered.length > 8 || Boolean(state.filterText.trim());
              if (filterBarEl) {
                filterBarEl.hidden = !showFilterControls;
              }
              if (showFilterControls && filterTabsEl) {
                const allBtn = filterTabsEl.querySelector('[data-filter-tab="all"]');
                if (allBtn) allBtn.textContent = `全部 (${ordered.length})`;
                if (tabRecEl) {
                  tabRecEl.hidden = recOrdered.length === 0;
                  tabRecEl.textContent = `推荐 (${recOrdered.length})`;
                }
                if (tabSelEl) tabSelEl.textContent = `已选 (${selList.length})`;
                filterTabsEl.querySelectorAll('[data-filter-tab]').forEach((tabBtn) => {
                  tabBtn.classList.toggle('active', tabBtn.dataset.filterTab === state.filterTab);
                });
              }

              let visible = ordered;
              if (showFilterControls && state.filterTab === 'recommended') {
                visible = ordered.filter((id) => recExactSet.has(id));
              } else if (showFilterControls && state.filterTab === 'selected') {
                visible = ordered.filter((id) => state.selectedModels.has(id));
              }
              const q = state.filterText.trim().toLowerCase();
              if (q) {
                visible = visible.filter((id) => id.toLowerCase().includes(q));
              }

              if (visible.length === 0) {
                const noMatchMsg =
                  state.filterTab === 'selected'
                    ? '当前可用列表中尚未勾选任何模型，点击「全部」或下方手动补充'
                    : '没有匹配的模型 ID，可尝试调整关键词或切换分组';
                listWrapEl.innerHTML = `<div class="sc-compat-empty">${esc(noMatchMsg)}</div>`;
                return;
              }

              const capLimit = 80;
              const initialSlice = 60;
              const shouldTruncate =
                visible.length > capLimit && !q && state.filterTab === 'all' && !state.showAllRows;
              const renderRows = shouldTruncate ? visible.slice(0, initialSlice) : visible;
              const hiddenCount = visible.length - renderRows.length;

              const rowsHtml = renderRows
                .map((mid) => {
                  const active = state.selectedModels.has(mid);
                  const isRec = recExactSet.has(mid);
                  return `<button type="button" class="sc-compat-pick-row${active ? ' active' : ''}" data-m-pick="${esc(mid)}" title="${esc(mid)}">
                    <span class="sc-compat-pick-chk" aria-hidden="true">${active ? '✓' : ''}</span>
                    <span class="sc-compat-pick-id mono">${formatModelIdHtml(mid)}</span>
                    ${isRec ? '<span class="sc-compat-rec-badge">推荐</span>' : ''}
                  </button>`;
                })
                .join('');

              const moreHtml = shouldTruncate
                ? `<button type="button" class="sc-compat-show-more" id="mCompatShowAllBtn">展开全部剩余 ${hiddenCount} 个模型（或输入关键词精准筛选）</button>`
                : '';

              listWrapEl.innerHTML = `<div class="sc-compat-pick-list">${rowsHtml}${moreHtml}</div>`;
              const nextListEl = listWrapEl.querySelector('.sc-compat-pick-list');
              if (nextListEl) nextListEl.scrollTop = prevScrollTop;

              listWrapEl.querySelectorAll('[data-m-pick]').forEach((btn) => {
                btn.addEventListener('click', () => {
                  const mid = btn.dataset.mPick || '';
                  if (!mid) return;
                  if (state.selectedModels.has(mid)) state.selectedModels.delete(mid);
                  else state.selectedModels.add(mid);
                  renderModelSection();
                });
              });

              const showAllBtn = document.getElementById('mCompatShowAllBtn');
              if (showAllBtn) {
                showAllBtn.addEventListener('click', () => {
                  state.showAllRows = true;
                  renderModelSection();
                });
              }
            };
            renderModelSection();

            if (clearSelectedBtn) {
              clearSelectedBtn.addEventListener('click', () => {
                state.selectedModels.clear();
                renderModelSection();
              });
            }

            if (pickRecBtn) {
              pickRecBtn.addEventListener('click', () => {
                const { recOrdered } = getOrderedCandidateInfo();
                for (const id of recOrdered) state.selectedModels.add(id);
                renderModelSection();
              });
            }

            if (filterTabsEl) {
              filterTabsEl.querySelectorAll('[data-filter-tab]').forEach((tabBtn) => {
                tabBtn.addEventListener('click', () => {
                  state.filterTab = tabBtn.dataset.filterTab || 'all';
                  renderModelSection();
                });
              });
            }

            document.getElementById('mCompatPresetChips').querySelectorAll('[data-m-preset]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const pid = btn.dataset.mPreset || 'custom';
                const pr = pickPresetObj(pid);
                if (!pr) return;
                state.preset = pr.id;
                state.name = pr.name;
                state.baseUrl = pr.baseUrl;
                state.useProxy = Boolean(pr.useProxy);
                state.supportsReasoningEffort = Boolean(pr.supportsReasoningEffort);
                state.contextLimit = pr.contextLimit || 131072;
                if (nameEl) nameEl.value = state.name;
                if (baseEl) baseEl.value = state.baseUrl;
                if (proxyEl) proxyEl.checked = state.useProxy;
                if (reasonEl) reasonEl.checked = state.supportsReasoningEffort;
                if (manualEl) manualEl.placeholder = getManualPlaceholder(pr);
                if (ctxEl) {
                  const targetCtx = state.contextLimit >= 1000000 ? '1000000' : String(state.contextLimit);
                  const hasOption = Array.from(ctxEl.options).some((op) => op.value === targetCtx);
                  ctxEl.value = hasOption ? targetCtx : '131072';
                }
                if (hintEl) hintEl.textContent = pr.hint || '';
                document.getElementById('mCompatPresetChips').querySelectorAll('[data-m-preset]').forEach((c) => {
                  c.classList.toggle('active', c.dataset.mPreset === pid);
                });
                renderModelSection();
              });
            });

            if (clearKeyBtn) {
              clearKeyBtn.addEventListener('click', () => {
                state.clearKey = !state.clearKey;
                clearKeyBtn.textContent = state.clearKey ? '撤销清除 Key' : '清除已存 Key';
                if (keyEl) {
                  keyEl.placeholder = state.clearKey
                    ? '保存后将移除该渠道已存 API Key'
                    : `已加密存储 (${state.maskedKey}) · 留空保持不变，输入新 Key 可覆盖`;
                }
              });
            }

            if (filterEl) {
              let filterComposing = false;
              filterEl.addEventListener('compositionstart', () => {
                filterComposing = true;
              });
              filterEl.addEventListener('compositionend', () => {
                filterComposing = false;
                state.filterText = filterEl.value || '';
                state.showAllRows = false;
                renderModelSection();
              });
              filterEl.addEventListener('input', () => {
                if (filterComposing) return;
                state.filterText = filterEl.value || '';
                state.showAllRows = false;
                renderModelSection();
              });
            }

            const addManualModel = () => {
              const mid = (manualEl ? manualEl.value : '').trim();
              if (!mid) return showToast('请输入 Model ID', 'warn');
              state.selectedModels.add(mid);
              if (manualEl) manualEl.value = '';
              renderModelSection();
            };
            document.getElementById('mCompatManualAdd').addEventListener('click', addManualModel);
            if (manualEl) {
              manualEl.addEventListener('keydown', (e) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addManualModel();
                }
              });
            }

            fetchBtn.addEventListener('click', async () => {
              const seq = ++fetchSeq;
              const typedBase = (baseEl ? baseEl.value : '').trim();
              const typedKey = (keyEl ? keyEl.value : '').trim();
              const useProxyNow = Boolean(proxyEl && proxyEl.checked);
              const proxyInputEl = document.getElementById('scProxyInput');
              const proxyOverride = proxyInputEl ? proxyInputEl.value.trim() : '';

              fetchBtn.disabled = true;
              fetchBtn.textContent = '拉取测试中...';
              if (fetchStatusEl) {
                fetchStatusEl.textContent = '正在请求 /models 验证接口连通性...';
                fetchStatusEl.style.color = 'var(--text-secondary)';
              }
              const res = await window.vibeShell.fetchCompatModels({
                providerId: state.id,
                baseUrl: typedBase,
                apiKeyOverride: typedKey,
                useProxy: useProxyNow,
                proxyOverride,
              });
              if (seq !== fetchSeq || !document.getElementById('mCompatFetchBtn')) return;
              fetchBtn.disabled = false;
              fetchBtn.textContent = '测试并拉取可用模型';

              if (res && res.ok) {
                const ids = Array.from(new Set((res.models || []).map((m) => m.id).filter(Boolean)));
                state.fetchedModels = ids;
                state.hasFetched = true;
                state.filterTab = 'all';
                state.showAllRows = false;
                if (fetchStatusEl) {
                  fetchStatusEl.textContent =
                    ids.length > 0
                      ? `✓ 连通正常（耗时 ${res.latencyMs || 0}ms，拉取到 ${ids.length} 个模型，请点选需要启用的模型）`
                      : `✓ 接口连通正常（耗时 ${res.latencyMs || 0}ms），但未返回模型列表，请在下方手动补充`;
                  fetchStatusEl.style.color = 'var(--ok)';
                }
                renderModelSection();
              } else {
                if (fetchStatusEl) {
                  fetchStatusEl.textContent = `✕ ${(res && res.error) || '连接或拉取模型失败'}`;
                  fetchStatusEl.style.color = 'var(--danger)';
                }
              }
            });

            document.getElementById('mCompatCancel').addEventListener('click', closeModal);
            document.getElementById('mCompatSave').addEventListener('click', async () => {
              const cleanName = (nameEl ? nameEl.value : '').trim();
              const cleanBase = (baseEl ? baseEl.value : '').trim();
              const typedKey = (keyEl ? keyEl.value : '').trim();
              if (!cleanName) return showToast('请填写渠道名称', 'warn');
              if (!cleanBase) return showToast('请填写接口 Base URL', 'warn');

              const saveBtn = document.getElementById('mCompatSave');
              if (saveBtn) saveBtn.disabled = true;
              const res = await window.vibeShell.upsertCompatProvider({
                id: state.id,
                preset: state.preset,
                name: cleanName,
                baseUrl: cleanBase,
                enabled: state.enabled,
                useProxy: Boolean(proxyEl && proxyEl.checked),
                supportsReasoningEffort: Boolean(reasonEl && reasonEl.checked),
                contextLimit: Number(ctxEl ? ctxEl.value : state.contextLimit) || 131072,
                models: Array.from(state.selectedModels),
                fetchedModels: state.fetchedModels,
                apiKey: typedKey,
                clearKey: state.clearKey && !typedKey,
              });
              if (!document.getElementById('mCompatSave')) return;
              if (!res || !res.ok) {
                if (saveBtn) saveBtn.disabled = false;
                return showToast((res && res.error) || '保存失败', 'err');
              }
              compatFoldOpen = true;
              closeModal();
              notifyChanged();
              showToast(
                state.selectedModels.size > 0
                  ? `已保存渠道「${cleanName}」（${state.selectedModels.size} 个模型已就绪）`
                  : `已保存渠道「${cleanName}」（提示：暂未勾选模型）`
              );
              await renderModelsPage();
            });
          },
        });
      };

      const addCompatBtn = document.getElementById('scCompatAddBtn');
      if (addCompatBtn) {
        addCompatBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openCompatProviderModal(null, 'deepseek');
        });
      }

      mainEl.querySelectorAll('.sc-compat-quick-preset').forEach((btn) => {
        btn.addEventListener('click', () => {
          openCompatProviderModal(null, btn.dataset.presetId || 'deepseek');
        });
      });

      mainEl.querySelectorAll('.sc-compat-toggle').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const pid = chk.dataset.compatId || '';
          const res = await window.vibeShell.toggleCompatProvider(pid, chk.checked);
          if (res && res.ok) {
            notifyChanged();
            showToast(chk.checked ? '已启用该兼容渠道' : '已停用该兼容渠道');
            await renderModelsPage();
          } else {
            showToast((res && res.error) || '切换状态失败', 'err');
          }
        });
      });

      mainEl.querySelectorAll('.sc-compat-edit').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pid = btn.dataset.compatId || '';
          const target = compatProviders.find((p) => p && p.id === pid);
          if (target) openCompatProviderModal(target);
        });
      });

      mainEl.querySelectorAll('.sc-compat-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const pid = btn.dataset.compatId || '';
          const target = compatProviders.find((p) => p && p.id === pid);
          if (!target) return;
          const ok = await confirmDialog(
            '删除兼容渠道',
            `确定删除兼容渠道「${target.name}」并清除本地加密保存的 API Key 吗？`,
            true,
            '确认删除'
          );
          if (!ok) return;
          const res = await window.vibeShell.deleteCompatProvider(pid);
          if (res && res.ok) {
            notifyChanged();
            showToast(`已删除兼容渠道「${target.name}」`);
            await renderModelsPage();
          } else {
            showToast((res && res.error) || '删除失败', 'err');
          }
        });
      });

      mainEl.querySelectorAll('.sc-chip[data-sc-think]').forEach((chip) => {
        chip.addEventListener('click', async () => {
          const lv = chip.dataset.scThink;
          await window.vibeShell.saveEngineConfig({ thinkingLevel: lv });
          notifyChanged();
          const opt = thinkingOptions.find((x) => x.id === lv);
          showToast(`新建会话默认思考深度已设为「${(opt && opt.label) || lv}」`);
          await renderModelsPage();
        });
      });

      mainEl.querySelectorAll('[data-ext-url]').forEach((btn) => {
        btn.addEventListener('click', () => window.vibeShell.openExternalUrl(btn.dataset.extUrl));
      });

      document.getElementById('scApiKeySave').addEventListener('click', async () => {
        const rawKey = (document.getElementById('scApiKeyInput').value || '').trim();
        if (!rawKey) {
          showToast('请先输入 API Key', 'warn');
          return;
        }
        await window.vibeShell.setGeminiApiKey(rawKey);
        showToast('已使用系统级加密存盘 GEMINI_API_KEY');
        notifyChanged();
        await renderModelsPage();
      });

      const clearKeyBtn = document.getElementById('scApiKeyClear');
      if (clearKeyBtn) {
        clearKeyBtn.addEventListener('click', async () => {
          const ok = await confirmDialog('清除 Gemini API Key', '确定清除本机已加密保存的 GEMINI_API_KEY 吗？清除后编码工作台将暂停 API 请求直到重新填入。', true, '确认清除');
          if (!ok) return;
          await window.vibeShell.clearGeminiApiKey();
          showToast('已移除本地 GEMINI_API_KEY');
          notifyChanged();
          await renderModelsPage();
        });
      }

      document.getElementById('scApiFetchModels').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const typedKey = (document.getElementById('scApiKeyInput').value || '').trim();
        const typedProxy = (document.getElementById('scProxyInput').value || '').trim();
        btn.disabled = true;
        btn.textContent = '拉取中...';
        if (typedKey) {
          await window.vibeShell.setGeminiApiKey(typedKey);
        }
        const res = await window.vibeShell.fetchApiModels({ apiKeyOverride: typedKey, proxyOverride: typedProxy });
        if (res && res.ok) {
          showToast(`连接成功！已动态同步 ${res.models.length} 个可用模型`);
          notifyChanged();
          await renderModelsPage();
        } else {
          showToast((res && res.error) || '连接或拉取失败', 'err');
          btn.disabled = false;
          btn.textContent = '测试并拉取可用模型';
        }
      });

      // 多档位预算预设切换与即时开关/校验
      const calibrateBtn = document.getElementById('scCalibrateUsageBtn');
      if (calibrateBtn) {
        calibrateBtn.addEventListener('click', () => {
          openModal({
            title: '校准本月 Google API 已用金额',
            closeOnBackdrop: false,
            bodyHtml: `
              <div class="sc-form-grid">
                <div class="sc-form-row">
                  <label>Google Cloud 本月实际已用美元 ($)</label>
                  <input type="number" step="0.01" min="0" max="100000" id="mCalibrateUsdInput" class="search-input mono" value="${esc(Number(apiMonthUsdVal || 0).toFixed(2))}" />
                  <div class="muted" style="font-size:11.5px;margin-top:4px;">${
                    isUnlimited
                      ? '因其他客户端、网页测试或长上下文阶梯扣费不在本机统计内，录入账单真实消耗后可令本月预估消耗与 Google Cloud 账单保持一致。'
                      : `因其他客户端、网页测试或长上下文阶梯扣费不在本机统计内，录入账单真实消耗后可令本地 $${monthBudgetVal} 护栏准确对齐。`
                  }</div>
                </div>
              </div>
            `,
            footerHtml: `
              <button type="button" class="btn-ghost" id="mCalibrateCancel">取消</button>
              <button type="button" class="btn-primary-sm" id="mCalibrateConfirm">确认校准</button>
            `,
            onMount: () => {
              const inp = document.getElementById('mCalibrateUsdInput');
              const cancelBtn = document.getElementById('mCalibrateCancel');
              const okBtn = document.getElementById('mCalibrateConfirm');
              if (inp) {
                inp.focus();
                inp.select();
                inp.addEventListener('keydown', (e) => {
                  if (e.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (okBtn) okBtn.click();
                  }
                });
              }
              if (cancelBtn) cancelBtn.addEventListener('click', () => closeModal());
              if (okBtn) {
                okBtn.addEventListener('click', async () => {
                  const raw = inp ? inp.value.trim() : '';
                  const num = Number(raw);
                  if (!raw || !Number.isFinite(num) || num < 0 || num > 100000) {
                    showToast('请输入 0 到 100000 之间的有效美元金额', 'warn');
                    return;
                  }
                  const res = await window.vibeShell.calibrateApiUsage(num);
                  if (res && res.ok) {
                    closeModal();
                    notifyChanged();
                    showToast(`本月 Google API 已用基线已校准为 $${num.toFixed(2)}`);
                    await renderModelsPage();
                  } else {
                    showToast((res && res.error) || '校准失败', 'err');
                  }
                });
              }
            },
          });
        });
      }

      let selectedPreset = preset;
      const wasUnlimitedPreset = preset === 'unlimited';
      mainEl.querySelectorAll('.sc-chip[data-sc-preset]').forEach((chip) => {
        chip.addEventListener('click', async () => {
          const next = chip.dataset.scPreset;
          selectedPreset = next;
          const payload = { apiBudgetPreset: next };
          if (next === 'pro') {
            payload.apiMonthBudgetUsd = 10;
            payload.apiWarnUsd = 8;
            if (wasUnlimitedPreset) payload.apiHardStop = true;
          } else if (next === 'ultra5') {
            payload.apiMonthBudgetUsd = 40;
            payload.apiWarnUsd = 32;
            if (wasUnlimitedPreset) payload.apiHardStop = true;
          } else if (next === 'ultra') {
            payload.apiMonthBudgetUsd = 100;
            payload.apiWarnUsd = 80;
            if (wasUnlimitedPreset) payload.apiHardStop = true;
          } else if (next === 'custom') {
            if (wasUnlimitedPreset) payload.apiHardStop = true;
          } else if (next === 'unlimited') {
            payload.apiHardStop = false;
          }
          await window.vibeShell.saveEngineConfig(payload);
          notifyChanged();
          const labelMap = {
            pro: 'AI Pro ($10/月)',
            ultra5: 'Ultra 5x ($40/月)',
            ultra: 'Ultra 20x ($100/月)',
            custom: '自定义预算额度',
            unlimited: '不限预算（按实际账单计费）',
          };
          showToast(`已切换预算档位：${labelMap[next] || next}`);
          await renderModelsPage();
          if (next === 'custom') {
            const maxInputAfter = document.getElementById('scBudgetMax');
            if (maxInputAfter) {
              maxInputAfter.focus();
              maxInputAfter.select();
            }
          }
        });
      });

      const hardStopInput = document.getElementById('scBudgetHardStop');
      if (hardStopInput) {
        hardStopInput.addEventListener('change', async () => {
          const checked = Boolean(hardStopInput.checked);
          await window.vibeShell.saveEngineConfig({ apiHardStop: checked });
          notifyChanged();
          showToast(checked ? '已开启：达月上限时自动暂停 Gemini API 请求' : '已关闭：仅提醒，达上限不拦截请求');
          const lblSpan = document.getElementById('scBudgetHardStopLabel');
          if (lblSpan) lblSpan.textContent = checked ? '已开启：达上限自动拦截' : '已关闭：仅提醒，不拦截请求';
        });
      }

      const warnEl = document.getElementById('scBudgetWarn');
      const maxEl = document.getElementById('scBudgetMax');
      const saveBudgetBtn = document.getElementById('scSaveBudget');
      const markBudgetDirty = () => {
        if (!saveBudgetBtn) return;
        const w = Number(warnEl && warnEl.value);
        const m = Number(maxEl && maxEl.value);
        const dirty = w !== Number(warnBudgetVal) || m !== Number(monthBudgetVal);
        saveBudgetBtn.classList.toggle('is-dirty', dirty);
      };
      [warnEl, maxEl].forEach((inp) => {
        if (!inp) return;
        inp.addEventListener('input', markBudgetDirty);
        inp.addEventListener('keydown', (e) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter' && saveBudgetBtn) {
            e.preventDefault();
            saveBudgetBtn.click();
          }
        });
      });

      if (saveBudgetBtn) {
        saveBudgetBtn.addEventListener('click', async () => {
          const warnRaw = warnEl ? warnEl.value.trim() : '';
          const maxRaw = maxEl ? maxEl.value.trim() : '';
          const warn = Number(warnRaw);
          const max = Number(maxRaw);
          if (!warnRaw || !maxRaw || !Number.isFinite(warn) || !Number.isFinite(max) || warn <= 0 || max < 0.5) {
            showToast('提醒阈值须 > $0，月上限须 ≥ $0.5', 'warn');
            return;
          }
          if (warn > max) {
            showToast('提醒阈值不能高于月上限，请调整后再保存', 'warn');
            return;
          }
          const hardStop = selectedPreset === 'unlimited' ? false : Boolean(hardStopInput && hardStopInput.checked);
          let savePreset = selectedPreset;
          if (savePreset !== 'unlimited') {
            if (max === 10 && warn === 8) savePreset = 'pro';
            else if (max === 40 && warn === 32) savePreset = 'ultra5';
            else if (max === 100 && warn === 80) savePreset = 'ultra';
            else savePreset = 'custom';
          }
          await window.vibeShell.saveEngineConfig({
            apiBudgetPreset: savePreset,
            apiWarnUsd: warn,
            apiMonthBudgetUsd: max,
            apiHardStop: hardStop,
          });
          notifyChanged();
          showToast(savePreset === 'unlimited' ? '已保存为不限预算模式' : `已保存预算护栏（$${warn} 提醒 / $${max} 上限）`);
          await renderModelsPage();
        });
      }

      document.getElementById('scSaveProxy').addEventListener('click', async () => {
        const proxyUrl = (document.getElementById('scProxyInput').value || '').trim();
        await window.vibeShell.saveEngineConfig({ proxyUrl });
        showToast(proxyUrl ? `已设置代理：${proxyUrl}` : '已恢复自动读取系统环境变量代理');
      });

      document.getElementById('scTestProxy').addEventListener('click', async () => {
        const out = document.getElementById('scProxyTestResult');
        const proxyUrl = (document.getElementById('scProxyInput').value || '').trim();
        out.textContent = '正在探测 Google API 连通性...';
        const res = await window.vibeShell.testEngineProxy(proxyUrl);
        out.textContent = res.ok ? `✓ ${res.message}` : `✕ 连通失败：${res.error}`;
        out.style.color = res.ok ? 'var(--ok)' : 'var(--danger)';
      });

      document.getElementById('scAccOfficialAuth').addEventListener('click', () => {
        window.vibeShell.startOfficialBrowserAuth();
      });

      const syncBtn = document.getElementById('scAccBridgeSync');
      if (syncBtn) syncBtn.addEventListener('click', () => window.vibeShell.syncOfficialBrowserAuth());
      const cancelBtn = document.getElementById('scAccBridgeCancel');
      if (cancelBtn) cancelBtn.addEventListener('click', () => window.vibeShell.cancelOfficialBrowserAuth());

      document.getElementById('scAccClearCache').addEventListener('click', async () => {
        await window.vibeShell.clearGeminiCache();
        showToast('已清理页面缓存（登录凭证保持不变）');
      });

      document.getElementById('scAccResetBridge').addEventListener('click', async () => {
        const ok = await confirmDialog(
          '重置官方登录桥目录',
          '确定清空受信任浏览器的独立登录桥缓存目录吗？（下次用 Chrome/Edge 登录需要重新验证 Google 账号）',
          true,
          '确认重置'
        );
        if (!ok) return;
        await window.vibeShell.resetOfficialBrowserAuth();
        showToast('已清理官方登录桥受信任设备目录', 'warn');
      });
    }

    // ================= 2. 工作区管理 (workspaces) =================
    function rebuildWsHandoffMap(items = []) {
      wsHandoffMap = new Map();
      for (const it of Array.isArray(items) ? items : []) {
        if (!it) continue;
        if (it.alias) wsHandoffMap.set(it.alias, it);
        if (it.workspaceRoot) wsHandoffMap.set(String(it.workspaceRoot).toLowerCase(), it);
      }
    }

    async function loadWorkspaces(expectedSeq = navSeq) {
      try {
        const [wsRes, hfRes] = await Promise.all([
          window.vibeShell.listWorkspaces(),
          window.vibeShell.listAllHandoffs().catch(() => ({ items: [] })),
        ]);
        wsData = wsRes || { workspaces: [], mounted: [], primary: '', presets: {} };
        rebuildWsHandoffMap(hfRes && hfRes.items);
      } catch {
        wsData = { workspaces: [], mounted: [], primary: '', presets: {} };
        wsHandoffMap = new Map();
      }
      if (expectedSeq !== navSeq || activePage !== 'workspaces') return;
      renderNav();
      renderWorkspaces();
    }

    async function openProjectHandoffModal(wsItem) {
      if (!wsItem || !wsItem.path) return;
      let curRead = await window.vibeShell.readHandoff(wsItem.path).catch(() => null);
      const getStatusMeta = () => {
        const st = (curRead && curRead.status) || {};
        const exists = Boolean(curRead && curRead.ok && st.exists);
        const subText = exists
          ? `已就绪 · 更新于 ${esc(st.updatedAt || '--')} · ${st.sizeBytes || 0} 字节`
          : '尚未生成 .agent-handoff/HANDOFF.md';
        const previewText = exists
          ? String(curRead.content || '')
          : '该项目尚未生成 .agent-handoff/HANDOFF.md。\n\n可在编码工作台对话中点击右上角 ↑ / 输入 /handoff 导出，或点击下方「写入离线快照」快速创建交接单。';
        return { exists, subText, previewText };
      };

      const meta = getStatusMeta();
      openModal({
        title: `项目交接单：@${esc(wsItem.alias || '')}`,
        wide: true,
        bodyHtml: `
          <div style="margin-bottom:10px;">
            <div class="mono" style="font-size:12px;opacity:.75;word-break:break-all;">${esc(wsItem.path)}</div>
            <div id="scPmHfMeta" style="font-size:12px;margin-top:4px;opacity:.9;">${meta.subText}</div>
          </div>
          <pre class="sc-log-viewer mono" id="scPmHfPre" style="height:240px;">${esc(meta.previewText)}</pre>
          <div class="sc-hf-snap-warn" id="scPmHfSnapWarn" hidden>
            <div class="sc-hf-snap-warn-text"><strong>覆盖提醒：</strong>当前项目已有交接单。离线快照仅记录分支与近期工具流水，不含对话目标、白名单与验证命令（旧单会归档至 <code>history/</code>）。完整交接建议用编码工作台 <code>↑</code> 导出或发口令。</div>
            <button type="button" class="btn-mini-ghost" id="scPmHfSnapCancel">取消</button>
          </div>
        `,
        footerHtml: `
          <button type="button" class="btn-primary-sm" id="scPmHfSnap">写入离线快照</button>
          <button type="button" class="btn-ghost" id="scPmHfOpen" ${meta.exists ? '' : 'disabled'}>打开交接单</button>
          <button type="button" class="btn-ghost" id="scPmHfReveal">在文件夹中显示</button>
          <button type="button" class="btn-ghost" id="scPmHfPrompt">复制接棒口令</button>
          <button type="button" class="btn-ghost" id="scPmHfClose">关闭</button>
        `,
        onMount: () => {
          let pendingOverwrite = false;
          const resetSnapConfirm = () => {
            pendingOverwrite = false;
            const warnEl = document.getElementById('scPmHfSnapWarn');
            const snapBtn = document.getElementById('scPmHfSnap');
            if (warnEl) warnEl.hidden = true;
            if (snapBtn) {
              snapBtn.textContent = '写入离线快照';
              snapBtn.classList.remove('btn-danger-solid');
              snapBtn.classList.add('btn-primary-sm');
            }
          };

          const refreshView = async () => {
            curRead = await window.vibeShell.readHandoff(wsItem.path).catch(() => null);
            const nextMeta = getStatusMeta();
            const metaEl = document.getElementById('scPmHfMeta');
            const preEl = document.getElementById('scPmHfPre');
            const openBtn = document.getElementById('scPmHfOpen');
            if (metaEl) metaEl.textContent = nextMeta.subText;
            if (preEl) preEl.textContent = nextMeta.previewText;
            if (openBtn) openBtn.disabled = !nextMeta.exists;
            resetSnapConfirm();
          };

          document.getElementById('scPmHfSnapCancel').addEventListener('click', resetSnapConfirm);
          document.getElementById('scPmHfSnap').addEventListener('click', async () => {
            const curExists = getStatusMeta().exists;
            if (curExists && !pendingOverwrite) {
              pendingOverwrite = true;
              const warnEl = document.getElementById('scPmHfSnapWarn');
              const snapBtn = document.getElementById('scPmHfSnap');
              if (warnEl) warnEl.hidden = false;
              if (snapBtn) {
                snapBtn.textContent = '确认覆盖写入';
                snapBtn.classList.remove('btn-primary-sm');
                snapBtn.classList.add('btn-danger-solid');
              }
              return;
            }
            const res = await window.vibeShell.writeHandoffSnapshot(wsItem.path);
            if (res && res.ok) {
              await refreshView();
              await loadWorkspaces(navSeq);
              notifyChanged();
              showToast(`已为 @${wsItem.alias} 写入 .agent-handoff/HANDOFF.md`);
            } else {
              resetSnapConfirm();
              showToast((res && res.error) || '写入失败', 'err');
            }
          });
          document.getElementById('scPmHfOpen').addEventListener('click', async () => {
            const res = await window.vibeShell.openHandoffFile(wsItem.path);
            if (res && !res.ok) showToast(res.error || '打开交接单失败', 'warn');
          });
          document.getElementById('scPmHfReveal').addEventListener('click', async () => {
            const res = await window.vibeShell.revealHandoffFile(wsItem.path);
            if (res && !res.ok) showToast(res.error || '打开目录失败', 'warn');
          });
          document.getElementById('scPmHfPrompt').addEventListener('click', async () => {
            await window.vibeShell.copyDiagnostics('读 AGENTS.md 和交接单，先汇报等我指令');
            showToast('已复制极简接棒口令：读 AGENTS.md 和交接单，先汇报等我指令');
          });
          document.getElementById('scPmHfClose').addEventListener('click', closeModal);
        },
      });
    }

    function renderWorkspaces() {
      if (!mainEl) return;
      const d = wsData || { workspaces: [], mounted: [], primary: '' };
      const getFolderTitle = (w) => {
        if (w.path) {
          const segs = String(w.path).split(/[\\/]/).filter(Boolean);
          if (segs.length) return segs[segs.length - 1];
        }
        return w.alias || '未命名目录';
      };
      const isItemWithHandoff = (w) => {
        if (!w) return false;
        const hfMeta = wsHandoffMap.get(w.alias) || (w.path ? wsHandoffMap.get(String(w.path).toLowerCase()) : null);
        return Boolean(hfMeta || w.has_handoff);
      };
      const allWsList = Array.isArray(d.workspaces) ? d.workspaces : [];
      const totalWsCount = allWsList.length;
      const handoffWsCount = allWsList.filter(isItemWithHandoff).length;
      if (wsFilter === 'handoff' && handoffWsCount === 0) wsFilter = 'all';
      const renderRow = (w) => {
        const hfMeta = wsHandoffMap.get(w.alias) || (w.path ? wsHandoffMap.get(String(w.path).toLowerCase()) : null);
        const hasHandoff = Boolean(hfMeta || w.has_handoff);
        const hfTime = hfMeta && hfMeta.updatedAt ? ` · ${hfMeta.updatedAt.slice(5, 16)}` : '';
        return `
        <div class="sc-item-row">
          <div class="sc-item-main">
            <div class="sc-item-title">
              <span>${esc(getFolderTitle(w))}</span>
              <span class="sc-tag mono">@${esc(w.alias)}</span>
              ${w.git_branch ? `<span class="sc-tag mono">⎇ ${esc(w.git_branch)}</span>` : ''}
              ${w.has_rules || w.has_agents ? '<span class="sc-tag ok">含项目规约</span>' : ''}
              ${hasHandoff ? `<span class="sc-tag warn">交接单${esc(hfTime)}</span>` : ''}
            </div>
            <div class="sc-item-sub mono">${esc(w.path || '')}</div>
          </div>
          <div class="sc-item-actions">
            <button type="button" class="btn-mini-ghost sc-ws-open" data-alias="${esc(w.alias)}">打开目录</button>
            <button type="button" class="btn-mini-ghost sc-ws-handoff${hasHandoff ? ' has-handoff' : ''}" data-alias="${esc(w.alias)}">交接单</button>
            <button type="button" class="btn-mini-ghost sc-ws-rename" data-alias="${esc(w.alias)}">改别名</button>
            <button type="button" class="btn-mini-danger sc-ws-remove" data-alias="${esc(w.alias)}">移除</button>
          </div>
        </div>
      `;
      };
      const renderWorkspaceRowsHtml = () => {
        const q = wsSearch.trim().toLowerCase();
        const filtered = allWsList.filter((w) => {
          if (wsFilter === 'handoff' && !isItemWithHandoff(w)) return false;
          if (!q) return true;
          return `${w.alias || ''} ${w.path || ''} ${w.git_branch || ''}`.toLowerCase().includes(q);
        });
        return filtered.length
          ? `<div class="sc-item-list">${filtered.map(renderRow).join('')}</div>`
          : `<div class="sc-card sc-empty-guide"><h3>${q || wsFilter === 'handoff' ? '未找到匹配项目' : '暂无常用项目'}</h3><p>${q || wsFilter === 'handoff' ? '可切换筛选或换个关键字搜索，或清空搜索条件。' : '点击右上角「+ 添加文件夹」或直接在对话左下角选择本地文件夹即可自动收录。'}</p></div>`;
      };

      const bindWorkspaceRowActions = () => {
        mainEl.querySelectorAll('.sc-ws-handoff').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const alias = btn.dataset.alias;
            const item = (d.workspaces || []).find((w) => w && w.alias === alias);
            if (item) await openProjectHandoffModal(item);
          });
        });

        mainEl.querySelectorAll('.sc-ws-open').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await window.vibeShell.openWorkspaceFolder(btn.dataset.alias);
            } catch (err) {
              showToast(err.message || '打开目录失败', 'err');
            }
          });
        });

        mainEl.querySelectorAll('.sc-ws-rename').forEach((btn) => {
          btn.addEventListener('click', () => {
            const oldAlias = btn.dataset.alias;
            openModal({
              title: `修改项目别名：@${oldAlias}`,
              closeOnBackdrop: false,
              bodyHtml: `
                <div class="sc-form-row">
                  <label class="sc-form-label">新别名（仅改工具内 @引用 名称，不改磁盘目录名；支持英文/数字/连字符/中文）</label>
                  <input class="sc-input mono" id="mRenVal" value="${esc(oldAlias)}" />
                </div>
              `,
              footerHtml: `
                <button type="button" class="btn-ghost" id="mRenNo">取消</button>
                <button type="button" class="btn-primary-sm" id="mRenOk">确认修改</button>
              `,
              onMount: () => {
                const renInp = document.getElementById('mRenVal');
                const submitRen = async () => {
                  const newAlias = (renInp ? renInp.value : '').trim();
                  if (!newAlias || newAlias === oldAlias) return closeModal();
                  try {
                    wsData = await window.vibeShell.renameWorkspace(oldAlias, newAlias);
                    closeModal();
                    renderNav();
                    renderWorkspaces();
                    notifyChanged();
                    showToast(`已将别名修改为 @${newAlias}`);
                  } catch (err) {
                    showToast(err.message || '修改别名失败', 'err');
                  }
                };
                document.getElementById('mRenNo').addEventListener('click', closeModal);
                document.getElementById('mRenOk').addEventListener('click', submitRen);
                if (renInp) {
                  renInp.focus();
                  renInp.select();
                  renInp.addEventListener('keydown', (e) => {
                    if (e.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      submitRen();
                    }
                  });
                }
              },
            });
          });
        });

        mainEl.querySelectorAll('.sc-ws-remove').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const alias = btn.dataset.alias;
            const ok = await confirmDialog(
              '移除项目',
              `确定从常用项目列表中移除「@${alias}」吗？（仅从列表移除，绝不会删除磁盘上的任何文件）`,
              true,
              '确认移除'
            );
            if (!ok) return;
            wsData = await window.vibeShell.removeWorkspace(alias);
            renderNav();
            renderWorkspaces();
            notifyChanged();
            showToast(`已移除 @${alias}`);
          });
        });
      };

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">常用项目</h1>
            <p class="sc-page-desc">收录常用的本地项目文件夹，在对话输入框左下角一键选用（从列表中移除不会删除磁盘文件）</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scWsAddManual">粘贴路径添加</button>
            <button type="button" class="btn-primary-sm" id="scWsAddFolder">+ 添加文件夹</button>
          </div>
        </div>

        <div class="sc-toolbar">
          <input class="sc-input sc-search-box" id="scWsSearchInput" placeholder="搜索项目名、路径或 Git 分支…" value="${esc(wsSearch)}" />
          <div class="sc-chips">
            <button type="button" class="sc-chip ${wsFilter === 'all' ? 'active' : ''}" data-ws-filter="all">全部 (${totalWsCount})</button>
            <button type="button" class="sc-chip ${wsFilter === 'handoff' ? 'active' : ''}" data-ws-filter="handoff">含交接单 (${handoffWsCount})</button>
          </div>
        </div>

        <div id="scWsListWrap">${renderWorkspaceRowsHtml()}</div>
      `);

      bindWorkspaceRowActions();

      mainEl.querySelectorAll('.sc-chip[data-ws-filter]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const next = chip.dataset.wsFilter === 'handoff' ? 'handoff' : 'all';
          if (next === wsFilter) return;
          wsFilter = next;
          mainEl.querySelectorAll('.sc-chip[data-ws-filter]').forEach((c) => {
            c.classList.toggle('active', c.dataset.wsFilter === wsFilter);
          });
          const wrap = document.getElementById('scWsListWrap');
          if (wrap) {
            wrap.innerHTML = renderWorkspaceRowsHtml();
            bindWorkspaceRowActions();
          }
        });
      });

      bindDebouncedSearch(document.getElementById('scWsSearchInput'), (val) => {
        wsSearch = val;
        const wrap = document.getElementById('scWsListWrap');
        if (wrap) {
          wrap.innerHTML = renderWorkspaceRowsHtml();
          bindWorkspaceRowActions();
        }
      });

      document.getElementById('scWsAddFolder').addEventListener('click', async () => {
        try {
          const pick = await window.vibeShell.pickWorkspaceFolder();
          if (!pick || pick.canceled || !pick.path) return;
          wsData = await window.vibeShell.addWorkspace(pick.path, '');
          renderNav();
          renderWorkspaces();
          notifyChanged();
          showToast('已添加到常用项目');
        } catch (err) {
          showToast(err.message || '添加项目失败', 'err');
        }
      });

      document.getElementById('scWsAddManual').addEventListener('click', () => {
        openModal({
          title: '粘贴路径添加项目',
          closeOnBackdrop: false,
          bodyHtml: `
            <div class="sc-form-row">
              <label class="sc-form-label">目录路径（必填）</label>
              <input class="sc-input mono" id="mWsPath" placeholder="例如 C:\\Projects\\my-app" />
            </div>
            <div class="sc-form-row">
              <label class="sc-form-label">项目别名（可选，留空自动取文件夹名）</label>
              <input class="sc-input" id="mWsAlias" placeholder="例如 my-app" />
            </div>
          `,
          footerHtml: `
            <button type="button" class="btn-ghost" id="mWsCancel">取消</button>
            <button type="button" class="btn-primary-sm" id="mWsOk">添加项目</button>
          `,
          onMount: () => {
            const pathInp = document.getElementById('mWsPath');
            const aliasInp = document.getElementById('mWsAlias');
            const submitWs = async () => {
              const p = (pathInp ? pathInp.value : '').trim();
              const a = (aliasInp ? aliasInp.value : '').trim();
              if (!p) return showToast('请输入有效的目录路径', 'warn');
              try {
                wsData = await window.vibeShell.addWorkspace(p, a);
                closeModal();
                renderNav();
                renderWorkspaces();
                notifyChanged();
                showToast(`已添加到常用项目：@${wsData.registered || ''}`);
              } catch (err) {
                showToast(err.message || '添加失败', 'err');
              }
            };
            document.getElementById('mWsCancel').addEventListener('click', closeModal);
            document.getElementById('mWsOk').addEventListener('click', submitWs);
            [pathInp, aliasInp].forEach((elInp) => {
              if (!elInp) return;
              elInp.addEventListener('keydown', (e) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitWs();
                }
              });
            });
          },
        });
      });

      // 局部渲染函数在 commitMainHtml 前声明
    }

    // ================= 3. 扩展与技能 (extensions: mcp | brain) =================
    async function loadExtensions(expectedSeq = navSeq) {
      if (extSubTab === 'brain') {
        await loadBrain(expectedSeq);
      } else {
        extSubTab = 'mcp';
        await loadMcp(expectedSeq);
      }
    }

    function renderExtSubTabsHtml() {
      const mcpList = mcpData && Array.isArray(mcpData.servers) ? mcpData.servers : [];
      const mcpEnabled = mcpList.filter((s) => s.enabled).length;
      const mcpTotal = mcpList.length;
      const skillCount = (brainData && Array.isArray(brainData.skills) && brainData.skills.length) || 0;
      return `
        <div class="sc-subtabs">
          <button type="button" class="sc-subtab ${extSubTab === 'mcp' ? 'active' : ''}" data-ext-tab="mcp">
            MCP 服务${mcpTotal ? ` (${mcpEnabled}/${mcpTotal})` : ''}
          </button>
          <button type="button" class="sc-subtab ${extSubTab === 'brain' ? 'active' : ''}" data-ext-tab="brain">
            规约与技能${skillCount ? ` (${skillCount})` : ''}
          </button>
        </div>
      `;
    }

    function bindExtSubTabs() {
      mainEl.querySelectorAll('.sc-subtab[data-ext-tab]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const next = btn.dataset.extTab;
          if (next === extSubTab) return;
          extSubTab = next;
          pendingScrollReset = true;
          if (next === 'brain') skillSearch = '';
          const seq = ++navSeq;
          navLoadingSeq = seq;
          try {
            await loadExtensions(seq);
          } finally {
            if (navLoadingSeq === seq) navLoadingSeq = 0;
          }
        });
      });
    }

    async function loadMcp(expectedSeq = navSeq) {
      try {
        const [srvRes, tplRes, toolsRes] = await Promise.all([
          window.vibeShell.listMcpServers(),
          mcpTemplates.length ? Promise.resolve({ templates: mcpTemplates }) : window.vibeShell.listMcpTemplates(),
          window.vibeShell.listMcpTools(false).catch(() => []),
        ]);
        mcpData = srvRes;
        if (tplRes && Array.isArray(tplRes.templates)) mcpTemplates = tplRes.templates;
        if (Array.isArray(toolsRes)) cachedTools = toolsRes;
      } catch {
        mcpData = { servers: [], dirty: false };
      }
      if (expectedSeq !== navSeq || activePage !== 'extensions' || extSubTab !== 'mcp') return;
      renderNav();
      renderMcp();
    }

    function previewMcpJsonInput(rawText) {
      const txt = String(rawText || '').trim();
      if (!txt) return { ok: false, empty: true, msg: '支持标准 {"mcpServers": {...}}、{"servers": {...}} 或单条 {"command": "...", "args": [...]}' };
      let obj = null;
      try {
        obj = JSON.parse(txt);
      } catch (e) {
        return { ok: false, empty: false, msg: `JSON 语法错误：${e.message}` };
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { ok: false, empty: false, msg: '顶层必须是 JSON 对象' };
      }
      let entries = [];
      if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
        entries = Object.entries(obj.mcpServers);
      } else if (obj.servers && typeof obj.servers === 'object' && !Array.isArray(obj.servers)) {
        entries = Object.entries(obj.servers);
      } else if (obj.command || obj.url || obj.serverUrl || obj.httpUrl) {
        entries = [['自动命名服务', obj]];
      } else {
        entries = Object.entries(obj);
      }
      const valid = entries.filter(
        ([, v]) => v && typeof v === 'object' && (v.command || v.url || v.serverUrl || v.httpUrl)
      );
      if (!valid.length) {
        return { ok: false, empty: false, msg: '未检测到有效 MCP 条目（需包含 command 或 url）' };
      }
      const summary = valid
        .slice(0, 4)
        .map(([k, v]) => `${k} (${v.url || v.serverUrl || v.httpUrl ? 'HTTP' : 'STDIO'})`)
        .join('、');
      return {
        ok: true,
        count: valid.length,
        msg: `已识别 ${valid.length} 个服务：${summary}${valid.length > 4 ? '…' : ''}`,
      };
    }

    function renderMcp() {
      if (!mainEl) return;
      const d = mcpData || { servers: [], dirty: false };
      const servers = d.servers || [];
      const catNames = { all: '全部', 'builtin-ext': '内置扩展', connector: '第三方连接器', core: '系统核心' };
      const counts = {
        all: servers.length,
        'builtin-ext': servers.filter((s) => s.category === 'builtin-ext').length,
        connector: servers.filter((s) => s.category === 'connector').length,
        core: servers.filter((s) => s.category === 'core').length,
      };

      const toolsByServer = new Map();
      for (const t of cachedTools) {
        const nm = String((t && t.name) || '');
        const dotIdx = nm.indexOf('.');
        if (dotIdx <= 0) continue;
        const srvId = nm.slice(0, dotIdx);
        if (!toolsByServer.has(srvId)) toolsByServer.set(srvId, []);
        toolsByServer.get(srvId).push(t);
      }

      const renderSrv = (s) => {
        const srvTools = toolsByServer.get(s.id) || [];
        const isExpanded = expandedMcpTools.has(s.id);
        let statusBadge = '';
        if (!s.enabled) {
          statusBadge = '<span class="sc-mcp-status off"><i class="sc-mcp-dot"></i>已停用</span>';
        } else if (srvTools.length > 0) {
          statusBadge = `<button type="button" class="sc-mcp-status ready sc-mcp-tools-toggle" data-id="${esc(s.id)}" title="点击展开该服务提供的工具"><i class="sc-mcp-dot"></i>已连接 · ${srvTools.length} 个工具 ${isExpanded ? '▴' : '▾'}</button>`;
        } else if (d.dirty) {
          statusBadge = '<span class="sc-mcp-status warn"><i class="sc-mcp-dot"></i>待重启同步</span>';
        } else {
          statusBadge = '<span class="sc-mcp-status warn"><i class="sc-mcp-dot"></i>未加载工具</span>';
        }

        const toolsPanelHtml =
          isExpanded && srvTools.length > 0
            ? `<div class="sc-srv-tools-panel">
                ${srvTools
                  .map(
                    (t) => `
                  <div class="sc-tool-chip">
                    <div class="sc-tool-chip-name mono">${t.risk === 'read' ? '[只读] ' : '[受控] '}${esc(t.name.slice(s.id.length + 1))}</div>
                    <div class="sc-tool-chip-desc" title="${esc(t.description || '')}">${esc(t.description || '')}</div>
                  </div>`
                  )
                  .join('')}
              </div>`
            : '';

        return `
          <div class="sc-srv-card">
            <div class="sc-item-row ${s.enabled ? '' : 'is-dim'}">
              <label class="switch" title="${s.enabled ? '关闭此服务' : '启用此服务'}">
                <input type="checkbox" class="sc-mcp-toggle" data-id="${esc(s.id)}" ${s.enabled ? 'checked' : ''}>
                <span class="slider"></span>
              </label>
              <div class="sc-item-main">
                <div class="sc-item-title">
                  <span>${esc(s.name || s.id)}</span>
                  <span class="sc-tag mono">${esc(s.id)}</span>
                  <span class="sc-tag">${esc((s.transport || 'stdio').toUpperCase())}</span>
                  ${statusBadge}
                </div>
                <div class="sc-item-sub">${esc(s.description || (s.transport === 'url' ? s.url : `${s.command || ''} ${(s.args || []).join(' ')}`))}</div>
              </div>
              <div class="sc-item-actions">
                <button type="button" class="btn-mini-ghost sc-mcp-edit" data-id="${esc(s.id)}">编辑</button>
                ${
                  s.category === 'core'
                    ? '<span class="sc-tag">受保护</span>'
                    : s.category === 'builtin-ext'
                    ? ''
                    : `<button type="button" class="btn-mini-danger sc-mcp-del" data-id="${esc(s.id)}">删除</button>`
                }
              </div>
            </div>
            ${toolsPanelHtml}
          </div>
        `;
      };

      const renderMcpListHtml = () => {
        const q = mcpSearch.trim().toLowerCase();
        const filterList = (arr) =>
          arr.filter(
            (s) =>
              !q ||
              (s.name || '').toLowerCase().includes(q) ||
              (s.id || '').toLowerCase().includes(q) ||
              (s.description || '').toLowerCase().includes(q)
          );
        let html = '';
        if (mcpCat === 'all') {
          for (const cat of ['builtin-ext', 'connector']) {
            const sub = filterList(servers.filter((s) => s.category === cat));
            if (sub.length) {
              html += `<div class="sc-section-label">${catNames[cat]} (${sub.length})</div><div class="sc-item-list">${sub.map(renderSrv).join('')}</div>`;
            }
          }
          const coreSub = filterList(servers.filter((s) => s.category === 'core'));
          if (coreSub.length) {
            if (q) {
              html += `<div class="sc-section-label">${catNames.core} (${coreSub.length})</div><div class="sc-item-list">${coreSub.map(renderSrv).join('')}</div>`;
            } else {
              html += `
                <details class="sc-core-fold">
                  <summary>系统核心工具 (${coreSub.length} 个 · 内置底座受保护)</summary>
                  <div class="sc-item-list" style="margin-top: 8px;">${coreSub.map(renderSrv).join('')}</div>
                </details>`;
            }
          }
        } else {
          const sub = filterList(servers.filter((s) => s.category === mcpCat));
          if (sub.length) {
            html = `<div class="sc-item-list">${sub.map(renderSrv).join('')}</div>`;
          }
        }
        return (
          html ||
          '<div class="sc-card sc-empty-guide"><p>没有匹配的 MCP 服务，可点击右上角「+ 新增 MCP」快速粘贴 JSON 或从「导入 / 导出」迁移现有工具。</p></div>'
        );
      };

      const renderToolsGridHtml = () => {
        const tq = toolSearch.trim().toLowerCase();
        const filteredTools = cachedTools.filter(
          (t) => !tq || (t.name || '').toLowerCase().includes(tq) || (t.description || '').toLowerCase().includes(tq)
        );
        return (
          filteredTools
            .slice(0, 120)
            .map(
              (t) => `
            <div class="sc-tool-chip">
              <div class="sc-tool-chip-name mono">${t.risk === 'read' ? '[只读] ' : '[受控] '}${esc(t.name)}</div>
              <div class="sc-tool-chip-desc" title="${esc(t.description || '')}">${esc(t.description || '')}</div>
            </div>`
            )
            .join('') || '<div class="empty-hint">暂无匹配工具</div>'
        );
      };

      const bindMcpRowActions = () => {
        mainEl.querySelectorAll('.sc-mcp-toggle').forEach((chk) => {
          chk.addEventListener('change', async () => {
            mcpData = await window.vibeShell.toggleMcpServer(chk.dataset.id, chk.checked);
            renderNav();
            renderMcp();
            notifyChanged();
          });
        });
        mainEl.querySelectorAll('.sc-mcp-tools-toggle').forEach((btn) => {
          btn.addEventListener('click', () => {
            const sid = btn.dataset.id;
            if (!sid) return;
            if (expandedMcpTools.has(sid)) expandedMcpTools.delete(sid);
            else expandedMcpTools.add(sid);
            renderMcp();
          });
        });
        mainEl.querySelectorAll('.sc-mcp-edit').forEach((btn) => {
          btn.addEventListener('click', () => {
            const srv = servers.find((x) => x.id === btn.dataset.id);
            if (srv) openMcpModal(srv);
          });
        });
        mainEl.querySelectorAll('.sc-mcp-del').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const ok = await confirmDialog('删除连接器', `确定删除 MCP 服务「${btn.dataset.id}」吗？`, true, '确认删除');
            if (!ok) return;
            mcpData = await window.vibeShell.deleteMcpServer(btn.dataset.id);
            expandedMcpTools.delete(btn.dataset.id);
            renderNav();
            renderMcp();
            notifyChanged();
            showToast('已删除 MCP 服务');
          });
        });
      };

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">扩展与技能</h1>
            <p class="sc-page-desc">统一管理 MCP 工具服务、标准 JSON 快速接入、多端生态配置及项目规约与技能</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scMcpIo">导入 / 导出</button>
            <button type="button" class="btn-ghost" id="scMcpRestart">重启工具服务</button>
            <button type="button" class="btn-primary-sm" id="scMcpAdd">+ 新增 MCP</button>
          </div>
        </div>

        ${renderExtSubTabsHtml()}

        ${d.dirty ? `
          <div class="sc-banner-warn">
            <span><strong>配置已修改：</strong>MCP 服务启停或配置变更尚未同步到正在运行的本地工具服务。</span>
            <button type="button" class="btn-primary-sm" id="scMcpApply">立即应用并重启</button>
          </div>` : ''}

        <div class="sc-toolbar">
          <input class="sc-input sc-search-box" id="scMcpSearchInput" placeholder="搜索 MCP 名称、ID 或功能说明…" value="${esc(mcpSearch)}" />
          <div class="sc-chips">
            ${Object.entries(catNames)
              .map(([k, v]) => `<button type="button" class="sc-chip ${mcpCat === k ? 'active' : ''}" data-sc-cat="${k}">${v} (${counts[k]})</button>`)
              .join('')}
          </div>
        </div>

        <div id="scMcpListWrap">${renderMcpListHtml()}</div>

        <details class="sc-card sc-tools-fold" ${toolSearch ? 'open' : ''}>
          <summary>全部已加载工具索引（共 ${cachedTools.length} 个）</summary>
          <div style="margin-top: 10px;">
            <input class="sc-input" id="scToolSearchInput" placeholder="跨服务检索工具名或描述…" value="${esc(toolSearch)}" style="margin-bottom: 10px;" />
            <div class="sc-tools-grid" id="scToolsGrid">${renderToolsGridHtml()}</div>
          </div>
        </details>
      `);

      bindExtSubTabs();
      bindMcpRowActions();

      const doRestart = async () => {
        showToast('正在重启本地工具服务并重新握手能力目录...', 'warn');
        await window.vibeShell.restartProxy();
        await loadMcp();
        notifyChanged();
        showToast(`本地工具服务已重启（已加载 ${cachedTools.length} 个工具）`);
      };
      document.getElementById('scMcpRestart').addEventListener('click', doRestart);
      const applyBtn = document.getElementById('scMcpApply');
      if (applyBtn) applyBtn.addEventListener('click', doRestart);

      bindDebouncedSearch(document.getElementById('scMcpSearchInput'), (val) => {
        mcpSearch = val;
        const wrap = document.getElementById('scMcpListWrap');
        if (wrap) {
          wrap.innerHTML = renderMcpListHtml();
          bindMcpRowActions();
        }
      });

      bindDebouncedSearch(document.getElementById('scToolSearchInput'), (val) => {
        toolSearch = val;
        const grid = document.getElementById('scToolsGrid');
        if (grid) {
          grid.innerHTML = renderToolsGridHtml();
        }
      });

      mainEl.querySelectorAll('.sc-chip[data-sc-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mcpCat = btn.dataset.scCat;
          renderMcp();
        });
      });

      document.getElementById('scMcpAdd').addEventListener('click', () => openMcpModal(null, 'json'));
      document.getElementById('scMcpIo').addEventListener('click', () => openMcpIoModal());
    }

    async function openMcpIoModal() {
      let sources = [];
      try {
        const res = await window.vibeShell.listMcpEcosystem();
        if (res && Array.isArray(res.sources)) sources = res.sources;
      } catch {
        sources = [];
      }

      openModal({
        title: '导入 / 导出 MCP 配置',
        wide: true,
        closeOnBackdrop: false,
        bodyHtml: `
          <div class="sc-modal-tip">从本机其他 AI 编程工具直接同步 <code>mcpServers</code>（默认未启用并自动跳过自循环冲突项），或导出通用 JSON 配置。</div>
          <div class="sc-section-label" style="margin-top: 4px;">从本机其他工具导入</div>
          <div class="sc-item-list" id="scEcoList">
            ${
              sources.length
                ? sources
                    .map(
                      (src) => `
                  <div class="sc-item-row ${src.exists ? '' : 'is-dim'}">
                    <div class="sc-item-main">
                      <div class="sc-item-title">
                        <span>${esc(src.label)}</span>
                        <span class="sc-tag ${src.exists && src.count > 0 ? 'ok' : ''}">${
                        src.exists ? (src.count > 0 ? `发现 ${src.count} 个可用服务` : '无新增服务') : '未检测到配置'
                      }</span>
                      </div>
                      <div class="sc-item-sub mono">${esc(src.path)}</div>
                    </div>
                    <div class="sc-item-actions">
                      <button type="button" class="btn-mini-ghost sc-eco-one" data-src="${esc(src.id)}" ${
                        src.exists && src.count > 0 ? '' : 'disabled'
                      }>导入</button>
                    </div>
                  </div>`
                    )
                    .join('')
                : '<div class="empty-hint">暂未探测到本机其他工具配置</div>'
            }
          </div>
          <div class="sc-section-label" style="margin-top: 14px;">通用 JSON 迁移</div>
          <div class="sc-action-grid">
            <div class="sc-action-tile">
              <div>
                <div class="sc-action-name">粘贴标准 mcpServers JSON</div>
                <div class="sc-action-desc">直接粘贴任意文档中的 STDIO / HTTP 配置片段</div>
              </div>
              <button type="button" class="btn-primary-sm" id="scIoToJson">去粘贴</button>
            </div>
            <div class="sc-action-tile">
              <div>
                <div class="sc-action-name">导出通用配置</div>
                <div class="sc-action-desc">生成适用于 Antigravity / WorkBuddy / Cursor 的 JSON 并打开目录</div>
              </div>
              <button type="button" class="btn-ghost-sm" id="scIoExport">导出并打开</button>
            </div>
          </div>
        `,
        footerHtml: `
          <button type="button" class="btn-ghost" id="scIoImportAll" ${
            sources.some((s) => s.exists && s.count > 0) ? '' : 'disabled'
          }>导入全部已发现端</button>
          <button type="button" class="btn-primary-sm" id="scIoClose">关闭</button>
        `,
        onMount: () => {
          const runEcosystemImport = async (sourceId, label) => {
            try {
              const r = await window.vibeShell.importMcpEcosystem(sourceId);
              mcpData = r;
              renderNav();
              renderMcp();
              notifyChanged();
              closeModal();
              showToast(
                r && r.added && r.added.length
                  ? `已从 ${label} 导入 ${r.added.length} 个 MCP 服务（默认未启用，按需开启）`
                  : `${label} 中没有可新增的服务（已存在项已跳过）`
              );
            } catch (err) {
              showToast(err.message || '导入失败', 'err');
            }
          };

          document.querySelectorAll('.sc-eco-one').forEach((btn) => {
            btn.addEventListener('click', () => runEcosystemImport(btn.dataset.src, btn.dataset.src));
          });
          document.getElementById('scIoImportAll').addEventListener('click', () => runEcosystemImport('all', '已发现工具'));
          document.getElementById('scIoToJson').addEventListener('click', () => {
            closeModal();
            openMcpModal(null, 'json');
          });
          document.getElementById('scIoExport').addEventListener('click', async () => {
            const r = await window.vibeShell.exportMcpConfig();
            await window.vibeShell.openOpsDir('exported');
            showToast(`已导出 ${(r && r.servers && r.servers.length) || 0} 个模块到 state\\exported`);
          });
          document.getElementById('scIoClose').addEventListener('click', closeModal);
        },
      });
    }

    function openMcpModal(srv, initialTab = 'json') {
      const isNew = !srv;
      let activeTab = isNew ? (initialTab === 'form' ? 'form' : 'json') : 'form';
      const state = {
        id: srv?.id || '',
        name: srv?.name || '',
        category: srv?.category || 'connector',
        enabled: srv?.enabled ?? false,
        description: srv?.description || '',
        transport: srv?.transport || 'stdio',
        command: srv?.command || '',
        args: [...(srv?.args || [])],
        env: Object.entries(srv?.env || {}),
        url: srv?.url || '',
        headers: Object.entries(srv?.headers || {}),
      };

      const tplHtml =
        isNew && mcpTemplates.length
          ? `<div class="sc-form-row">
              <label class="sc-form-label">常用 MCP 快速模板（点击自动填表并补充密钥/路径）</label>
              <div class="sc-chips">${mcpTemplates.map((t, i) => `<button type="button" class="sc-chip tpl-pick" data-idx="${i}">${esc(t.name)}</button>`).join('')}</div>
            </div>`
          : '';

      const tabsHtml = isNew
        ? `<div class="sc-modal-tabs">
            <button type="button" class="sc-modal-tab ${activeTab === 'json' ? 'active' : ''}" data-mcp-tab="json">JSON 快速粘贴</button>
            <button type="button" class="sc-modal-tab ${activeTab === 'form' ? 'active' : ''}" data-mcp-tab="form">表单配置</button>
          </div>`
        : '';

      openModal({
        title: isNew ? '新增 MCP 服务' : `编辑服务：${srv.id}`,
        wide: true,
        closeOnBackdrop: false,
        bodyHtml: `
          ${tabsHtml}
          ${tplHtml}
          <div id="mMcpPaneJson" ${activeTab === 'json' ? '' : 'hidden'}>
            <div class="sc-form-row">
              <label class="sc-form-label">粘贴标准 MCP JSON（兼容 Cursor / Claude / Antigravity / README 示例）</label>
              <textarea class="sc-json-area mono" id="mMcpJsonInput" rows="10" placeholder='{&#10;  "mcpServers": {&#10;    "github": {&#10;      "command": "npx",&#10;      "args": ["-y", "@modelcontextprotocol/server-github"],&#10;      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_..." }&#10;    }&#10;  }&#10;}'></textarea>
              <div class="sc-json-preview" id="mMcpJsonPreview">支持标准 {"mcpServers": {...}}、{"servers": {...}} 或单条 {"command": "...", "args": [...]}</div>
            </div>
            <div class="sc-inline-row" style="gap: 18px; flex-wrap: wrap;">
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                <input type="checkbox" id="mMcpJsonEnable" checked /> 导入后立即启用
              </label>
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                <input type="checkbox" id="mMcpJsonOverwrite" /> 覆盖同名已有非核心连接器
              </label>
            </div>
          </div>
          <div id="mMcpPaneForm" ${activeTab === 'form' ? '' : 'hidden'}>
            <div class="sc-form-grid-2">
              <div class="sc-form-row">
                <label class="sc-form-label">ID（唯一英文标识）</label>
                <input class="sc-input mono" id="fMcpId" value="${esc(state.id)}" ${isNew ? '' : 'readonly'} placeholder="如 conn-github" />
              </div>
              <div class="sc-form-row">
                <label class="sc-form-label">显示名称</label>
                <input class="sc-input" id="fMcpName" value="${esc(state.name)}" placeholder="显示名称" />
              </div>
            </div>
            <div class="sc-form-grid-2">
              <div class="sc-form-row">
                <label class="sc-form-label">传输类型</label>
                <select class="sc-select" id="fMcpTr">
                  <option value="stdio">STDIO 本地进程</option>
                  <option value="url">HTTP / SSE 远程接口</option>
                </select>
              </div>
              <div class="sc-form-row">
                <label class="sc-form-label">所属分类</label>
                <select class="sc-select" id="fMcpCat" ${state.category === 'core' ? 'disabled' : ''}>
                  ${state.category === 'core' ? '<option value="core">系统核心（受保护）</option>' : ''}
                  <option value="builtin-ext">内置扩展</option>
                  <option value="connector">第三方连接器</option>
                </select>
              </div>
            </div>
            <div class="sc-form-row">
              <label class="sc-form-label">说明</label>
              <input class="sc-input" id="fMcpDesc" value="${esc(state.description)}" />
            </div>
            <div id="secMcpStdio">
              <div class="sc-form-row">
                <label class="sc-form-label">启动命令 (command)</label>
                <input class="sc-input mono" id="fMcpCmd" value="${esc(state.command)}" placeholder="例如 npx、uvx 或 python" />
              </div>
              <div class="sc-form-row">
                <label class="sc-form-label">命令参数（逐行） <button type="button" class="btn-mini-ghost" id="mAddArg">+ 添加参数</button></label>
                <div class="sc-kv-edit-list" id="mArgsList"></div>
              </div>
              <div class="sc-form-row">
                <label class="sc-form-label">环境变量（键值对） <button type="button" class="btn-mini-ghost" id="mAddEnv">+ 添加变量</button></label>
                <div class="sc-kv-edit-list" id="mEnvList"></div>
              </div>
            </div>
            <div id="secMcpUrl" hidden>
              <div class="sc-form-row">
                <label class="sc-form-label">服务端 URL</label>
                <input class="sc-input mono" id="fMcpUrl" value="${esc(state.url)}" placeholder="https://.../mcp" />
              </div>
              <div class="sc-form-row">
                <label class="sc-form-label">请求头 Headers <button type="button" class="btn-mini-ghost" id="mAddHdr">+ 添加请求头</button></label>
                <div class="sc-kv-edit-list" id="mHdrList"></div>
              </div>
            </div>
          </div>
        `,
        footerHtml: `
          <button type="button" class="btn-ghost" id="mMcpNo">取消</button>
          <button type="button" class="btn-primary-sm" id="mMcpSave">${activeTab === 'json' ? '一键导入' : '保存配置'}</button>
        `,
        onMount: () => {
          const trEl = document.getElementById('fMcpTr');
          const catEl = document.getElementById('fMcpCat');
          const saveBtn = document.getElementById('mMcpSave');
          const paneJson = document.getElementById('mMcpPaneJson');
          const paneForm = document.getElementById('mMcpPaneForm');
          trEl.value = state.transport;
          if (catEl) catEl.value = state.category;

          const switchTab = (tab) => {
            if (!isNew) return;
            activeTab = tab === 'form' ? 'form' : 'json';
            document.querySelectorAll('.sc-modal-tab[data-mcp-tab]').forEach((b) => {
              b.classList.toggle('active', b.dataset.mcpTab === activeTab);
            });
            if (paneJson) paneJson.hidden = activeTab !== 'json';
            if (paneForm) paneForm.hidden = activeTab !== 'form';
            if (saveBtn) saveBtn.textContent = activeTab === 'json' ? '一键导入' : '保存配置';
          };

          document.querySelectorAll('.sc-modal-tab[data-mcp-tab]').forEach((b) => {
            b.addEventListener('click', () => switchTab(b.dataset.mcpTab));
          });

          const jsonInputEl = document.getElementById('mMcpJsonInput');
          const jsonPreviewEl = document.getElementById('mMcpJsonPreview');
          if (jsonInputEl && jsonPreviewEl) {
            jsonInputEl.addEventListener('input', () => {
              const pr = previewMcpJsonInput(jsonInputEl.value);
              jsonPreviewEl.textContent = pr.msg;
              jsonPreviewEl.className = `sc-json-preview ${pr.ok ? 'ok' : pr.empty ? '' : 'err'}`;
            });
          }

          const syncVis = () => {
            const isUrl = trEl.value === 'url';
            document.getElementById('secMcpStdio').hidden = isUrl;
            document.getElementById('secMcpUrl').hidden = !isUrl;
          };
          trEl.addEventListener('change', syncVis);

          const renderArgs = () => {
            const box = document.getElementById('mArgsList');
            box.innerHTML = state.args
              .map(
                (a, i) => `
                <div class="sc-kv-edit-row">
                  <input class="sc-input mono arg-in" data-i="${i}" value="${esc(a)}" />
                  <button type="button" class="btn-mini-danger arg-del" data-i="${i}">×</button>
                </div>`
              )
              .join('');
            box.querySelectorAll('.arg-in').forEach((el) => {
              el.addEventListener('input', () => {
                state.args[Number(el.dataset.i)] = el.value;
              });
            });
            box.querySelectorAll('.arg-del').forEach((el) => {
              el.addEventListener('click', () => {
                state.args.splice(Number(el.dataset.i), 1);
                renderArgs();
              });
            });
          };

          const renderKV = (boxId, arr) => {
            const box = document.getElementById(boxId);
            box.innerHTML = arr
              .map(
                ([k, v], i) => `
                <div class="sc-kv-edit-row">
                  <input class="sc-input mono kv-k" data-i="${i}" placeholder="键" value="${esc(k)}" />
                  <input class="sc-input mono kv-v" data-i="${i}" placeholder="值" value="${esc(v)}" />
                  <button type="button" class="btn-mini-danger kv-del" data-i="${i}">×</button>
                </div>`
              )
              .join('');
            box.querySelectorAll('.kv-k').forEach((el) => {
              el.addEventListener('input', () => {
                arr[Number(el.dataset.i)][0] = el.value;
              });
            });
            box.querySelectorAll('.kv-v').forEach((el) => {
              el.addEventListener('input', () => {
                arr[Number(el.dataset.i)][1] = el.value;
              });
            });
            box.querySelectorAll('.kv-del').forEach((el) => {
              el.addEventListener('click', () => {
                arr.splice(Number(el.dataset.i), 1);
                renderKV(boxId, arr);
              });
            });
          };

          document.getElementById('mAddArg').addEventListener('click', () => {
            state.args.push('');
            renderArgs();
          });
          document.getElementById('mAddEnv').addEventListener('click', () => {
            state.env.push(['', '']);
            renderKV('mEnvList', state.env);
          });
          document.getElementById('mAddHdr').addEventListener('click', () => {
            state.headers.push(['', '']);
            renderKV('mHdrList', state.headers);
          });

          document.querySelectorAll('.tpl-pick').forEach((btn) => {
            btn.addEventListener('click', () => {
              const t = mcpTemplates[Number(btn.dataset.idx)];
              if (!t) return;
              switchTab('form');
              document.getElementById('fMcpName').value = t.name;
              const idInput = document.getElementById('fMcpId');
              if (!idInput.value) {
                idInput.value = 'conn-' + t.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
              }
              document.getElementById('fMcpDesc').value = t.description || '';
              trEl.value = t.transport || 'stdio';
              document.getElementById('fMcpCmd').value = t.command || '';
              document.getElementById('fMcpUrl').value = t.url || '';
              state.args = [...(t.args || [])];
              state.env = Object.entries(t.env || {});
              state.headers = Object.entries(t.headers || {});
              renderArgs();
              renderKV('mEnvList', state.env);
              renderKV('mHdrList', state.headers);
              syncVis();
            });
          });

          renderArgs();
          renderKV('mEnvList', state.env);
          renderKV('mHdrList', state.headers);
          syncVis();

          document.getElementById('mMcpNo').addEventListener('click', closeModal);
          saveBtn.addEventListener('click', async () => {
            try {
              if (activeTab === 'json') {
                const jsonText = (jsonInputEl ? jsonInputEl.value : '').trim();
                const overwrite = Boolean(document.getElementById('mMcpJsonOverwrite')?.checked);
                const enabled = Boolean(document.getElementById('mMcpJsonEnable')?.checked);
                const r = await window.vibeShell.importMcpJson({ json_text: jsonText, overwrite, enabled });
                mcpData = r;
                closeModal();
                renderNav();
                renderMcp();
                notifyChanged();
                const changedCount = (r.added?.length || 0) + (r.updated?.length || 0);
                const skippedCount = r.skipped?.length || 0;
                showToast(
                  changedCount > 0
                    ? `已导入 ${changedCount} 个 MCP 服务${skippedCount ? `（跳过 ${skippedCount} 个同名项）` : ''}，重启本地服务生效`
                    : `全部 ${skippedCount} 个同名服务已跳过（勾选覆盖可更新）`,
                  changedCount > 0 ? 'ok' : 'warn'
                );
                return;
              }
              const id = document.getElementById('fMcpId').value.trim();
              const payload = {
                id,
                name: document.getElementById('fMcpName').value.trim() || id,
                category: state.category === 'core' ? 'core' : (catEl ? catEl.value : state.category),
                enabled: isNew ? true : state.enabled,
                description: document.getElementById('fMcpDesc').value.trim(),
                transport: trEl.value,
              };
              if (payload.transport === 'url') {
                payload.url = document.getElementById('fMcpUrl').value.trim();
                payload.headers = Object.fromEntries(state.headers.filter(([k]) => k.trim()));
              } else {
                payload.command = document.getElementById('fMcpCmd').value.trim();
                payload.args = state.args.filter((x) => x.trim() !== '');
                payload.env = Object.fromEntries(state.env.filter(([k]) => k.trim()));
              }
              mcpData = await window.vibeShell.upsertMcpServer(payload);
              closeModal();
              renderNav();
              renderMcp();
              notifyChanged();
              showToast('已保存 MCP 服务配置（需重启本地服务生效）');
            } catch (err) {
              showToast(err.message || '保存配置失败', 'err');
            }
          });
        },
      });
    }

    async function loadBrain(expectedSeq = navSeq) {
      try {
        const activeWsPath = typeof getActiveWorkspacePathCb === 'function' ? String(getActiveWorkspacePathCb() || '').trim() : '';
        if (!wsData) {
          wsData = await window.vibeShell.listWorkspaces().catch(() => ({ workspaces: [] }));
        }
        const wsList = (wsData && Array.isArray(wsData.workspaces)) ? wsData.workspaces : [];
        const validSelected =
          brainSelectedWsPath === '__global__' ||
          (brainSelectedWsPath && wsList.some((w) => w && w.path === brainSelectedWsPath));
        if (!validSelected) {
          brainSelectedWsPath = activeWsPath && wsList.some((w) => w && w.path === activeWsPath) ? activeWsPath : '__global__';
        }
        const res = await window.vibeShell.inspectWorkspaceBrain(brainSelectedWsPath);
        brainData = { ...(res || {}), _fromSession: Boolean(activeWsPath && brainSelectedWsPath === activeWsPath) };
      } catch {
        brainData = { workspacePath: '', _fromSession: false, config: { enableProjectRules: true, enableSkillsIndex: true, skillSources: [] }, rules: [], totalRuleChars: 0, skills: [], sources: [] };
      }
      if (expectedSeq !== navSeq || activePage !== 'extensions' || extSubTab !== 'brain') return;
      renderNav();
      renderBrainPage();
    }

    function renderSkillChipsHtml(list, query = '') {
      const sq = String(query || '').trim().toLowerCase();
      const filtered = (Array.isArray(list) ? list : []).filter(
        (sk) =>
          !sq ||
          (sk.name || '').toLowerCase().includes(sq) ||
          (sk.description || '').toLowerCase().includes(sq) ||
          (sk.sourceLabel || '').toLowerCase().includes(sq) ||
          (sk.scope || '').toLowerCase().includes(sq)
      );
      if (!filtered.length) {
        return '<div class="empty-hint">暂无匹配技能</div>';
      }
      return filtered
        .slice(0, 200)
        .map(
          (sk) => `
        <div class="sc-tool-chip">
          <div class="sc-tool-chip-name mono">/${esc(sk.name)} <span style="opacity:.65;">[${esc(sk.sourceLabel || sk.scope)}]</span></div>
          <div class="sc-tool-chip-desc" title="${esc(sk.description || '')}">${esc(sk.description || '')}</div>
        </div>`
        )
        .join('');
    }

    function renderBrainPage() {
      if (!mainEl) return;
      const d = brainData || { workspacePath: '', _fromSession: false, config: {}, rules: [], totalRuleChars: 0, skills: [], sources: [] };
      const cfg = d.config || { enableProjectRules: true, enableSkillsIndex: true, skillSources: [] };
      const sources = Array.isArray(d.sources) ? d.sources : [];
      const rules = Array.isArray(d.rules) ? d.rules : [];
      const skills = Array.isArray(d.skills) ? d.skills : [];
      const injectRules =
        typeof (lastSnapshot && lastSnapshot.injectWorkflowRules) === 'boolean'
          ? lastSnapshot.injectWorkflowRules
          : true;
      const enabledSrcCount = sources.filter((s) => s && s.enabled !== false).length;
      const totalSrcCount = sources.length;

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">扩展与技能</h1>
            <p class="sc-page-desc">管理项目规约自动加载（AGENTS.md / CLAUDE.md / GEMINI.md / Rules / MEMORY.md）与多端技能目录，输入框键入 / 即刻唤起</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scBrainRefresh">重新扫描</button>
          </div>
        </div>

        ${renderExtSubTabsHtml()}

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>规约与技能命中预览</h2>
              <p class="sc-card-sub">${d.workspacePath ? `当前预览目标：${esc(d.workspacePath)}` : '当前仅预览全局与内置技能（不关联具体项目，对话时按各自绑定项目自动加载）'}</p>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <select id="scBrainWsSelect" class="sc-select" style="width:auto;min-width:210px;max-width:300px;" title="切换要预览规约与技能命中的项目">
                <option value="__global__" ${brainSelectedWsPath === '__global__' ? 'selected' : ''}>仅全局（不关联具体项目）</option>
                ${((wsData && Array.isArray(wsData.workspaces)) ? wsData.workspaces : [])
                  .map((w) => {
                    const activeWsPath = typeof getActiveWorkspacePathCb === 'function' ? String(getActiveWorkspacePathCb() || '').trim() : '';
                    const isSessionWs = Boolean(activeWsPath && w.path === activeWsPath);
                    const folderName = w.path ? String(w.path).split(/[\\/]/).filter(Boolean).pop() : w.alias;
                    return `<option value="${esc(w.path || '')}" ${brainSelectedWsPath === w.path ? 'selected' : ''}>@${esc(w.alias)} · ${esc(folderName)}${isSessionWs ? '（当前会话）' : ''}</option>`;
                  })
                  .join('')}
              </select>
              <span class="sc-tag ok">规约 ${rules.length} 份 (${d.totalRuleChars || 0} 字) · 技能 ${skills.length} 个</span>
            </div>
          </div>
          <div class="kv-list">
            <div class="kv-row stack">
              <span class="kv-key">已加载规约与记忆（点击在资源管理器定位）</span>
              <div class="sc-rule-links">
                ${
                  rules.length
                    ? rules
                        .map(
                          (r) =>
                            `<button type="button" class="sc-rule-link mono" data-rule-path="${esc(r.absPath || '')}" title="打开所在位置：${esc(r.absPath || r.relPath)}">${esc(r.relPath)} (${r.chars}字)</button>`
                        )
                        .join('')
                    : `<span class="muted">${d.workspacePath ? '该目录下未发现规约文件' : '选择上方具体项目后，可预览该项目的 AGENTS.md / MEMORY.md / Rules 命中情况'}</span>`
                }
              </div>
            </div>
          </div>
        </div>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>自动装载策略</h2>
              <p class="sc-card-sub">技能仅在系统提示词注入精简简介，命中任务或输入 /技能名 时才按需读取完整 SKILL.md，兼顾准确率与 Token 成本</p>
            </div>
          </div>
          <div class="sc-switch-list">
            <label class="sc-switch-item">
              <div>
                <div class="sc-switch-name">自动加载项目规约与长期记忆</div>
                <div class="sc-switch-desc">按每个会话各自绑定的主项目扫描其下的 AGENTS.md、CLAUDE.md、GEMINI.md、.agent-handoff/MEMORY.md 及 .cursor/.codebuddy/rules</div>
              </div>
              <span class="switch"><input type="checkbox" id="scBrainRulesChk" ${cfg.enableProjectRules !== false ? 'checked' : ''}><span class="slider"></span></span>
            </label>
            <label class="sc-switch-item">
              <div>
                <div class="sc-switch-name">自动索引多端技能并启用 / 斜杠补全</div>
                <div class="sc-switch-desc">按来源目录优先顺序索引，重名技能以项目级优先覆盖全局目录</div>
              </div>
              <span class="switch"><input type="checkbox" id="scBrainSkillsChk" ${cfg.enableSkillsIndex !== false ? 'checked' : ''}><span class="slider"></span></span>
            </label>
            <label class="sc-switch-item">
              <div>
                <div class="sc-switch-name">附带通用工程工作流规则</div>
                <div class="sc-switch-desc">每轮自动附带先读后改、小步验证、最小改动与简体中文汇报工程规范</div>
              </div>
              <span class="switch"><input type="checkbox" id="scChkWorkflowRules" ${injectRules ? 'checked' : ''}><span class="slider"></span></span>
            </label>
          </div>
        </div>

        <details class="sc-card sc-tools-fold" id="scBrainSourcesFold" ${brainSourcesOpen ? 'open' : ''}>
          <summary>技能来源目录管理（已启用 ${enabledSrcCount}/${totalSrcCount} 个目录）</summary>
          <div style="margin-top: 10px;">
            <p class="sc-card-sub" style="margin-bottom: 10px;">启用或停用对应工具端的技能目录，也可浏览添加自定义技能根目录或一键打开目录管理 SKILL.md</p>
            <div class="sc-brain-src-list">
              ${sources
                .map((src) => {
                  const isProjDynamic = src.path === '__PROJECT__' || Boolean(src.isProjectDynamic);
                  const openTarget = src.openPath || (!isProjDynamic ? src.resolvedPath : '');
                  const canOpenDir = Boolean(openTarget && (src.exists || (isProjDynamic && d.workspacePath)));
                  const tagHtml =
                    isProjDynamic && !d.workspacePath
                      ? '<span class="sc-tag">随会话自动扫描</span>'
                      : `<span class="sc-tag ${src.exists ? 'ok' : ''}">${src.exists ? `已就绪 · ${src.count || 0} 个` : '目录未找到'}</span>`;
                  return `
                <div class="sc-item-row ${src.enabled !== false ? '' : 'is-dim'}">
                  <label class="switch" title="${src.enabled !== false ? '停用该技能来源目录' : '启用该技能来源目录'}">
                    <input type="checkbox" class="sc-brain-src-chk" data-src-id="${esc(src.id)}" ${src.enabled !== false ? 'checked' : ''}>
                    <span class="slider"></span>
                  </label>
                  <div class="sc-item-main">
                    <div class="sc-item-title">
                      <span>${esc(src.label || src.id)}</span>
                      ${tagHtml}
                    </div>
                    <div class="sc-item-sub mono">${esc(src.resolvedPath || src.path || '')}</div>
                  </div>
                  <div class="sc-item-actions">
                    ${
                      canOpenDir
                        ? `<button type="button" class="btn-mini-ghost sc-brain-src-open" data-path="${esc(openTarget)}">打开目录</button>`
                        : ''
                    }
                    ${
                      !src.builtin
                        ? `<button type="button" class="btn-mini-danger sc-brain-src-del" data-src-id="${esc(src.id)}" data-src-label="${esc(src.label || src.id)}">移除</button>`
                        : ''
                    }
                  </div>
                </div>`;
                })
                .join('')}
            </div>
            <div class="sc-inline-row" style="margin-top: 12px;">
              <input type="text" id="scBrainAddLabel" class="sc-input" style="width: 150px;" placeholder="来源名称（可选）" />
              <input type="text" id="scBrainAddPath" class="sc-input flex-1 mono" placeholder="自定义技能根目录绝对路径，例如 D:\\MySkills" />
              <button type="button" class="btn-ghost-sm" id="scBrainPickDir">浏览…</button>
              <button type="button" class="btn-primary-sm" id="scBrainAddBtn">添加目录</button>
            </div>
          </div>
        </details>

        <details class="sc-card sc-tools-fold" id="scSkillsFold" ${skillSearch ? 'open' : ''}>
          <summary>已索引技能目录（共 ${skills.length} 个）</summary>
          <div style="margin-top: 10px;">
            <input class="sc-input" id="scSkillSearchInput" placeholder="过滤技能名、来源或简介…" value="${esc(skillSearch)}" style="margin-bottom: 10px;" />
            <div class="sc-tools-grid" id="scSkillsGrid">${renderSkillChipsHtml(skills, skillSearch)}</div>
          </div>
        </details>
      `);

      bindExtSubTabs();

      document.getElementById('scBrainRefresh').addEventListener('click', () => loadBrain());

      const srcFold = document.getElementById('scBrainSourcesFold');
      if (srcFold) {
        srcFold.addEventListener('toggle', () => {
          brainSourcesOpen = srcFold.open;
        });
      }

      const brainWsSel = document.getElementById('scBrainWsSelect');
      if (brainWsSel) {
        brainWsSel.addEventListener('change', async (e) => {
          brainSelectedWsPath = e.target.value || '__global__';
          await loadBrain();
        });
      }

      mainEl.querySelectorAll('.sc-brain-src-open').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = await window.vibeShell.openBrainPath(btn.dataset.path, false);
          if (!res || !res.ok) showToast((res && res.error) || '打开目录失败', 'err');
        });
      });

      mainEl.querySelectorAll('.sc-rule-link').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const p = btn.dataset.rulePath;
          if (!p) return;
          const res = await window.vibeShell.openBrainPath(p, true);
          if (!res || !res.ok) showToast((res && res.error) || '定位规约文件失败', 'err');
        });
      });

      const pickBtn = document.getElementById('scBrainPickDir');
      if (pickBtn) {
        pickBtn.addEventListener('click', async () => {
          const picked = await window.vibeShell.pickSkillDir();
          if (picked && picked.ok && picked.path) {
            const pathInput = document.getElementById('scBrainAddPath');
            const labelInput = document.getElementById('scBrainAddLabel');
            if (pathInput) pathInput.value = picked.path;
            if (labelInput && !labelInput.value.trim()) {
              labelInput.value = picked.path.split(/[\\/]/).filter(Boolean).pop() || '';
            }
          }
        });
      }

      const skillSearchEl = document.getElementById('scSkillSearchInput');
      if (skillSearchEl) {
        skillSearchEl.addEventListener('input', (e) => {
          skillSearch = e.target.value;
          const gridEl = document.getElementById('scSkillsGrid');
          if (gridEl) {
            gridEl.innerHTML = renderSkillChipsHtml(skills, skillSearch);
          }
        });
      }

      document.getElementById('scBrainRulesChk').addEventListener('change', async (e) => {
        await window.vibeShell.saveBrainConfig({ enableProjectRules: e.target.checked });
        await loadBrain();
        showToast(e.target.checked ? '已开启项目规约自动加载' : '已关闭项目规约自动加载');
      });

      document.getElementById('scBrainSkillsChk').addEventListener('change', async (e) => {
        await window.vibeShell.saveBrainConfig({ enableSkillsIndex: e.target.checked });
        await loadBrain();
        showToast(e.target.checked ? '已开启多端技能分层索引' : '已关闭多端技能分层索引');
      });

      document.getElementById('scChkWorkflowRules').addEventListener('change', async (e) => {
        await window.vibeShell.setPolicyConfig({ inject_workflow_rules: e.target.checked });
        lastSnapshot = { ...(lastSnapshot || {}), injectWorkflowRules: e.target.checked };
        showToast(e.target.checked ? '已开启通用工程工作流规则' : '已关闭通用工程工作流规则');
      });

      mainEl.querySelectorAll('.sc-brain-src-chk').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const nextSources = (cfg.skillSources || []).map((s) =>
            s && s.id === chk.dataset.srcId ? { ...s, enabled: chk.checked } : s
          );
          await window.vibeShell.saveBrainConfig({ skillSources: nextSources });
          await loadBrain();
          showToast('已更新技能目录开关');
        });
      });

      mainEl.querySelectorAll('.sc-brain-src-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const srcLabel = btn.dataset.srcLabel || btn.dataset.srcId || '该目录';
          const ok = await confirmDialog(
            '移除自定义技能目录',
            `确定移除自定义技能目录「${srcLabel}」吗？（仅从索引列表移除，不会删除磁盘文件）`,
            true,
            '确认移除'
          );
          if (!ok) return;
          const nextSources = (cfg.skillSources || []).filter((s) => s && s.id !== btn.dataset.srcId);
          await window.vibeShell.saveBrainConfig({ skillSources: nextSources });
          await loadBrain();
          showToast('已移除自定义技能目录');
        });
      });

      document.getElementById('scBrainAddBtn').addEventListener('click', async () => {
        const labelIn = (document.getElementById('scBrainAddLabel').value || '').trim();
        const pathIn = (document.getElementById('scBrainAddPath').value || '').trim();
        if (!pathIn) {
          showToast('请输入或选择技能目录路径', 'warn');
          return;
        }
        const nextSources = [
          ...(cfg.skillSources || []),
          {
            id: `custom-${Date.now()}`,
            label: labelIn || pathIn.split(/[\\/]/).filter(Boolean).pop() || '自定义技能',
            path: pathIn,
            enabled: true,
            builtin: false,
          },
        ];
        await window.vibeShell.saveBrainConfig({ skillSources: nextSources });
        await loadBrain();
        showToast('已添加并扫描自定义技能目录');
      });
    }

    // ================= 4. 诊断与日志 (diagnostics: overview | handoff | logs) =================
    async function runDoctorModal() {
      showToast('正在运行环境深度体检…', 'warn');
      try {
        const r = await window.vibeShell.runDoctor();
        openModal({
          title: '环境深度体检结果 (Doctor)',
          wide: true,
          bodyHtml: `<pre class="sc-log-viewer mono" style="height: 320px;">${esc((r && r.output) || '无输出')}</pre>`,
          footerHtml: '<button type="button" class="btn-primary-sm" id="scDocClose">关闭</button>',
          onMount: () => {
            document.getElementById('scDocClose').addEventListener('click', closeModal);
          },
        });
      } catch (err) {
        showToast(err.message || '体检执行失败', 'err');
      }
    }

    async function openSelectorsEditor() {
      const res = await window.vibeShell.getSelectors();
      openModal({
        title: '热编辑 DOM 选择器配置 (selectors.json)',
        wide: true,
        closeOnBackdrop: false,
        bodyHtml: `
          <p class="sc-modal-tip">路径：<code class="mono">${esc(res.path || '')}</code>。保存后立即校验并热推送到当前 Gemini 页面，无需重启客户端。</p>
          <textarea class="sc-code-editor mono" id="mSelectorsText" spellcheck="false">${esc(res.text || '')}</textarea>
        `,
        footerHtml: `
          <button type="button" class="btn-ghost" id="mSelCancel">取消</button>
          <button type="button" class="btn-primary-sm" id="mSelSave">校验并热应用</button>
        `,
        onMount: () => {
          document.getElementById('mSelCancel').addEventListener('click', closeModal);
          document.getElementById('mSelSave').addEventListener('click', async () => {
            const text = document.getElementById('mSelectorsText').value;
            const saveRes = await window.vibeShell.saveSelectors(text);
            if (!saveRes || !saveRes.ok) {
              showToast((saveRes && saveRes.error) || '校验失败', 'err');
              return;
            }
            closeModal();
            showToast('selectors.json 校验通过并已热生效');
          });
        },
      });
    }

    function renderDiagSubTabsHtml() {
      return `
        <div class="sc-subtabs">
          <button type="button" class="sc-subtab ${diagSubTab !== 'logs' ? 'active' : ''}" data-diag-tab="overview">运行概览与体检</button>
          <button type="button" class="sc-subtab ${diagSubTab === 'logs' ? 'active' : ''}" data-diag-tab="logs">运行与审计日志</button>
        </div>
      `;
    }

    function bindDiagSubTabs() {
      mainEl.querySelectorAll('.sc-subtab[data-diag-tab]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const next = btn.dataset.diagTab;
          if (next === diagSubTab) return;
          if (next !== 'logs' && logTimer) stopTimers();
          diagSubTab = next;
          pendingScrollReset = true;
          const seq = ++navSeq;
          navLoadingSeq = seq;
          try {
            await loadDiagnosticsPage(seq);
          } finally {
            if (navLoadingSeq === seq) navLoadingSeq = 0;
          }
        });
      });
    }

    async function loadDiagnosticsPage(expectedSeq = navSeq) {
      if (diagSubTab === 'handoff') diagSubTab = 'overview';
      const targetSub = diagSubTab;
      try {
        if (targetSub === 'overview') {
          const [ov, diag, boot] = await Promise.all([
            window.vibeShell.refreshBackendOverview().catch(() => null),
            window.vibeShell.getDiagnostics().catch(() => null),
            window.vibeShell.codeBootstrap().catch(() => null),
          ]);
          overviewData = ov;
          if (diag) lastSnapshot = diag;
          if (boot) diagBootData = boot;
        } else if (targetSub === 'logs') {
          const logRes = await window.vibeShell.tailLogs({ source: logSource, q: logQuery, tail: 260 }).catch(() => null);
          logLines = (logRes && logRes.lines) || [];
        }
      } catch {
        // ignore
      }
      if (expectedSeq !== navSeq || activePage !== 'diagnostics' || diagSubTab !== targetSub) return;
      renderDiagnosticsPage();
    }

    function renderDiagnosticsPage() {
      if (!mainEl) return;
      if (diagSubTab === 'logs') {
        renderDiagLogs();
        return;
      }

      const ov = overviewData || {};
      const snap = lastSnapshot || {};
      const proxyRunning = Boolean((snap.backendStatus && snap.backendStatus.proxyRunning) || (ov.proxy && ov.proxy.running));
      const mcpDirty = typeof snap.mcpDirty === 'boolean' ? snap.mcpDirty : Boolean(ov.proxy && ov.proxy.dirty);
      const enabledServers = (ov.proxy && ov.proxy.enabled_servers) || 0;
      const totalServers = (ov.proxy && ov.proxy.total_servers) || 0;
      const auth = snap.authStatus || {};
      const hasLogin = Boolean(auth.hasLoginSession);
      const cookieCount = auth.totalGoogleCookies || 0;
      const keyNames = Array.isArray(auth.presentAuthCookieNames) ? auth.presentAuthCookieNames : [];
      const official = snap.officialBrowser || {};
      const probe = auth.runtimeProbe || {};
      const chromeMajor = (snap.versions && snap.versions.chrome ? snap.versions.chrome.split('.')[0] : '') || '--';

      let wdText = '等待工作区就绪...';
      let wdCls = '';
      if (probe.skippedForAuthIsolation) {
        wdText = '认证域保护中（跳过探针）';
        wdCls = 'ok';
      } else if (probe.webdriver === false) {
        wdText = 'false（已隐身）';
        wdCls = 'ok';
      } else if (probe.webdriver === true) {
        wdText = 'true（异常标记）';
        wdCls = 'danger';
      }

      const health = snap.healthReport || null;
      const healthItems = (health && Array.isArray(health.items) && health.items) || [];
      const healthAllOk = Boolean(health && health.overall === 'ok');
      const healthTagCls = !health ? '' : health.overall === 'ok' ? 'ok' : health.overall === 'error' ? 'danger' : 'warn';
      const healthSummaryText = health
        ? `${health.passedCount}/${health.totalCount} 项${healthAllOk ? '正常' : '需关注'}${health.checkedAt ? ` · ${esc(health.checkedAt)}` : ''}`
        : '点击自检查看状态';
      const shouldExpandHealth =
        typeof healthDetailsOpen === 'boolean' ? healthDetailsOpen : true;

      const engSnap = (snap && snap.engineStatus) || {};
      const bootSec = (diagBootData && diagBootData.secretStatus) || engSnap.secretStatus || {};
      const bootCfg = (diagBootData && diagBootData.config) || engSnap.engineConfig || {};
      const bootQuota = (diagBootData && diagBootData.quota) || engSnap.quotaSummary || engSnap.quota || {};
      const bootCatalog = (diagBootData && diagBootData.catalog) || engSnap.modelCatalog || {};
      const apiKeyReady = Boolean(bootSec.hasGeminiApiKey);
      const compatList = Array.isArray(bootCatalog.compatProviders) ? bootCatalog.compatProviders : [];
      const enabledCompatCount = compatList.filter((p) => p && p.enabled !== false && Array.isArray(p.models) && p.models.length > 0).length;
      const compatSuffix = enabledCompatCount > 0 ? ` · 兼容渠道 ${enabledCompatCount} 个已启用` : '';
      const apiMonthUsdStr = Number(bootQuota.apiMonthUsd || 0).toFixed(4);
      const apiModelCount = Array.isArray(bootCatalog.apiModels) ? bootCatalog.apiModels.length : 0;
      const isApiUnlimited = bootCfg.apiBudgetPreset === 'unlimited' || Boolean(bootQuota.apiUnlimited);
      const apiBudgetLimit = Number(bootCfg.apiMonthBudgetUsd) > 0 ? Number(bootCfg.apiMonthBudgetUsd) : bootCfg.apiBudgetPreset === 'ultra' ? 100 : 10;
      const apiSubText = apiKeyReady
        ? `${isApiUnlimited ? `本月 $${apiMonthUsdStr} · 不限预算` : `本月 $${apiMonthUsdStr} / $${apiBudgetLimit}`}${apiModelCount ? ` · ${apiModelCount} 个模型` : ''}${compatSuffix}`
        : enabledCompatCount > 0
        ? `仅启用兼容渠道 (${enabledCompatCount} 个) · 可前往账号与模型配置 Gemini Key`
        : '点击前往账号与模型填入 API Key';
      const healthKpiVal = health ? `${health.passedCount}/${health.totalCount} 项${healthAllOk ? '正常' : '需关注'}` : '待自检';
      const healthKpiCls = !health ? '' : healthAllOk ? 'ok' : health.overall === 'error' ? 'danger' : 'warn';
      const healthKpiSub = health
        ? `${health.checkedAt ? `检测于 ${esc(health.checkedAt)} · ` : ''}点击查看自检明细`
        : '点击展开并执行环境自检';

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">诊断与日志</h1>
            <p class="sc-page-desc">查看实时运行指标、环境健康自检与底层隔离指纹</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scOvRefresh">刷新指标</button>
            <button type="button" class="btn-primary-sm" id="scOvRestartProxy">重启工具服务</button>
          </div>
        </div>

        ${renderDiagSubTabsHtml()}

        ${mcpDirty ? `
          <div class="sc-banner-warn">
            <span><strong>配置待同步：</strong>扩展模块配置已更改，重启服务后加载最新工具目录。</span>
            <button type="button" class="btn-primary-sm" id="scOvApplyProxy">立即重启应用</button>
          </div>` : ''}

        <div class="sc-kpi-grid">
          <div class="sc-kpi-card clickable" id="scOvGoMcp">
            <div class="sc-kpi-label">本地工具服务</div>
            <div class="sc-kpi-val ${proxyRunning ? 'ok' : 'warn'}">${proxyRunning ? '运行中' : '启动中'}</div>
            <div class="sc-kpi-sub">已启用 ${enabledServers}/${totalServers} 个扩展 · ${snap.toolCount || 0} 个能力</div>
          </div>
          <div class="sc-kpi-card clickable" id="scOvGoWeb">
            <div class="sc-kpi-label">Gemini Web 会话</div>
            <div class="sc-kpi-val ${hasLogin ? 'ok' : 'warn'}">${hasLogin ? '已登录' : '未登录'}</div>
            <div class="sc-kpi-sub">${hasLogin ? '会话已持久保存于独立配置目录' : '点击进入账号与模型完成登录'}</div>
          </div>
          <div class="sc-kpi-card clickable" id="scOvGoApi">
            <div class="sc-kpi-label">Gemini API 通道</div>
            <div class="sc-kpi-val ${(apiKeyReady || enabledCompatCount > 0) ? 'ok' : 'warn'}">${apiKeyReady ? '已就绪' : (enabledCompatCount > 0 ? '兼容通道就绪' : '未配置 Key')}</div>
            <div class="sc-kpi-sub">${esc(apiSubText)}</div>
          </div>
          <div class="sc-kpi-card clickable" id="scOvGoHealth">
            <div class="sc-kpi-label">运行环境健康</div>
            <div class="sc-kpi-val ${healthKpiCls}">${esc(healthKpiVal)}</div>
            <div class="sc-kpi-sub">${healthKpiSub}</div>
          </div>
        </div>

        <details class="sc-card sc-health-details" id="scOvHealthDetails" ${shouldExpandHealth ? 'open' : ''}>
          <summary>
            <div class="sc-summary-left">
              <span class="sc-summary-title">运行环境健康</span>
              <span class="sc-tag ${healthTagCls}">${healthSummaryText}</span>
            </div>
            <div class="sc-head-actions">
              <button type="button" class="btn-mini-ghost" id="scOvHealthReRun">重新自检</button>
              <button type="button" class="btn-mini-ghost" id="scOvDoctor">深度体检</button>
            </div>
          </summary>
          <div class="sc-health-list">
            ${
              healthItems.length
                ? healthItems
                    .map(
                      (item) => `
                <div class="sc-health-row">
                  <div class="sc-health-main">
                    <div class="sc-health-name">${esc(item.name)}</div>
                    <div class="sc-health-detail">${esc(item.detail)}${item.hint ? ` · 建议：${esc(item.hint)}` : ''}</div>
                  </div>
                  <span class="sc-tag ${item.status === 'ok' ? 'ok' : item.status === 'error' ? 'danger' : 'warn'}">${
                    item.status === 'ok' ? '就绪' : item.status === 'error' ? '异常' : '提示'
                  }</span>
                </div>`
                    )
                    .join('')
                : '<div class="empty-hint">点击「重新自检」立即执行启动健康校验</div>'
            }
          </div>
        </details>

        <details class="sc-card sc-advanced-fold" id="scAccAdvDetails" ${advancedDiagOpen ? 'open' : ''}>
          <summary>
            <div class="sc-summary-left">
              <span class="sc-summary-title">高级内核安全诊断</span>
              <span class="sc-tag">Electron ${esc(snap.versions?.electron || '--')}</span>
              <span class="sc-tag ${wdCls}">${esc(wdText)}</span>
            </div>
            <div class="sc-head-actions">
              <button type="button" class="btn-mini-ghost" id="scAccCopyDiag">复制脱敏诊断</button>
            </div>
          </summary>

          <div style="margin-top: 12px;">
            <div class="kv-list">
              <div class="kv-row"><span class="kv-key">内核版本</span><span class="kv-val mono">Electron ${esc(snap.versions?.electron || '--')} · Chromium ${esc(chromeMajor)}</span></div>
              <div class="kv-row"><span class="kv-key">自动化指纹屏蔽 (webdriver)</span><span class="kv-val ${wdCls}">${esc(wdText)}</span></div>
              <div class="kv-row"><span class="kv-key">认证域零注入隔离</span><span class="kv-val ok">已锁定（零脚本 / 零 preload）</span></div>
              <div class="kv-row"><span class="kv-key">随系统开机自启</span><span class="kv-val ok">已永久禁用（纯手动按需启动）</span></div>
              <div class="kv-row"><span class="kv-key">官方安全登录桥</span><span class="kv-val ${official.found ? 'ok' : 'warn'}">${official.found ? esc(`${official.name}（可用）`) : '未检测到 Chrome / Edge'}</span></div>
              <div class="kv-row"><span class="kv-key">Google 会话凭证</span><span class="kv-val ${hasLogin ? 'ok' : 'warn'}">${
                hasLogin ? esc(`已登录（命中 ${keyNames.length} 个核心凭证，共 ${cookieCount} 项）`) : esc(cookieCount > 0 ? `未登录（暂存 ${cookieCount} 项基础 Cookie）` : '尚未登录')
              }</span></div>
              <div class="kv-row stack"><span class="kv-key">净化 User-Agent</span><code class="kv-code">${esc(snap.stealth?.userAgent || '--')}</code></div>
              <div class="kv-row stack"><span class="kv-key">Client Hints 策略</span><code class="kv-code">${esc(snap.stealth?.secChUa || '--')}</code></div>
              <div class="kv-row stack"><span class="kv-key">独立持久化目录</span><code class="kv-code">${esc(snap.profileDir || '--')}</code></div>
            </div>
          </div>
        </details>
      `);

      bindDiagSubTabs();

      document.getElementById('scOvRefresh').addEventListener('click', loadDiagnosticsPage);
      const doRestart = async () => {
        showToast('正在重启本地工具服务...', 'warn');
        await window.vibeShell.restartProxy();
        await loadDiagnosticsPage();
        renderNav();
        showToast('工具服务已重启并刷新清单');
      };
      document.getElementById('scOvRestartProxy').addEventListener('click', doRestart);
      const applyBtn = document.getElementById('scOvApplyProxy');
      if (applyBtn) applyBtn.addEventListener('click', doRestart);

      document.getElementById('scOvGoMcp').addEventListener('click', () => switchPage('mcp'));
      document.getElementById('scOvGoApi').addEventListener('click', () => switchPage('models'));
      document.getElementById('scOvGoWeb').addEventListener('click', () => switchPage('models'));

      const healthDetails = document.getElementById('scOvHealthDetails');
      document.getElementById('scOvGoHealth').addEventListener('click', () => {
        healthDetailsOpen = true;
        if (healthDetails) {
          healthDetails.open = true;
          healthDetails.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
      healthDetails.addEventListener('toggle', () => {
        healthDetailsOpen = healthDetails.open;
      });

      document.getElementById('scOvDoctor').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        runDoctorModal();
      });
      document.getElementById('scOvHealthReRun').addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rep = await window.vibeShell.runHealthCheck();
        lastSnapshot = { ...(lastSnapshot || {}), healthReport: rep };
        renderDiagnosticsPage();
        showToast(`自检完成：${rep.passedCount}/${rep.totalCount} 项就绪`, rep.overall === 'ok' ? 'ok' : 'warn');
      });

      const advDetails = document.getElementById('scAccAdvDetails');
      advDetails.addEventListener('toggle', () => {
        advancedDiagOpen = advDetails.open;
      });
      document.getElementById('scAccCopyDiag').addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = await window.vibeShell.getDiagnostics();
        const safeReport = {
          timestamp: new Date().toISOString(),
          versions: latest.versions,
          isolation: latest.isolation,
          stealth: latest.stealth,
          profileDir: latest.profileDir,
          backendStatus: latest.backendStatus,
          primaryWorkspace: latest.primaryWorkspace,
          primaryGitBranch: latest.primaryGitBranch,
          policyMode: latest.policyMode,
          toolCount: latest.toolCount,
          hasLoginSession: latest.authStatus?.hasLoginSession,
          runtimeProbe: latest.authStatus?.runtimeProbe,
        };
        await window.vibeShell.copyDiagnostics(JSON.stringify(safeReport, null, 2));
        showToast('已复制脱敏诊断报告（不含任何 Cookie 或口令）');
      });
    }

    function renderDiagLogs() {
      const srcs = { audit: '操作审计', proxy: '工具服务输出 (Proxy)', proxy_err: '工具服务错误', launcher: '启动器日志' };
      const shown = logOnlyErr
        ? logLines.filter((ln) => /BLOCKED|ERROR|FAIL|CRIT|Traceback|异常/i.test(ln))
        : logLines;

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">诊断与日志</h1>
            <p class="sc-page-desc">本地运行日志与操作审计记录实时检索</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scOpsOpenLogs">打开日志目录</button>
            <button type="button" class="btn-ghost" id="scOpsOpenCfg">打开配置目录</button>
          </div>
        </div>

        ${renderDiagSubTabsHtml()}

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>运行与审计日志检索</h2>
              <p class="sc-card-sub">本地服务输出实时检索与快速拷贝</p>
            </div>
            <div class="sc-head-actions">
              <button type="button" class="btn-mini-ghost" id="scLgRefresh">刷新</button>
              <button type="button" class="btn-mini-ghost" id="scLgCopy">复制当前日志</button>
              <button type="button" class="btn-mini-danger" id="scLgClear">清空当前</button>
            </div>
          </div>

          <div class="sc-log-toolbar">
            <div class="sc-log-toolbar-row">
              <div class="sc-chips">
                ${Object.entries(srcs)
                  .map(([k, v]) => `<button type="button" class="sc-chip ${logSource === k ? 'active' : ''}" data-sc-src="${k}">${v}</button>`)
                  .join('')}
              </div>
            </div>
            <div class="sc-log-toolbar-row">
              <input class="sc-input sc-search-box" id="scLgSearch" placeholder="过滤关键字…" value="${esc(logQuery)}" />
              <button type="button" class="sc-chip ${logOnlyErr ? 'active' : ''}" id="scLgErrOnly">仅看异常</button>
              <button type="button" class="sc-chip ${logAuto ? 'active' : ''}" id="scLgAuto">自动刷新 (3s)</button>
            </div>
          </div>

          <div class="sc-log-viewer mono" id="scLogBox">${
            shown.length ? shown.map(colorLogLine).join('<br/>') : '<span class="muted">（暂无匹配日志记录）</span>'
          }</div>
        </div>
      `);

      bindDiagSubTabs();

      const box = document.getElementById('scLogBox');
      if (box) box.scrollTop = box.scrollHeight;

      document.getElementById('scOpsOpenLogs').addEventListener('click', () => window.vibeShell.openOpsDir('logs'));
      document.getElementById('scOpsOpenCfg').addEventListener('click', () => window.vibeShell.openOpsDir('config'));

      mainEl.querySelectorAll('.sc-chip[data-sc-src]').forEach((btn) => {
        btn.addEventListener('click', () => {
          logSource = btn.dataset.scSrc;
          loadDiagnosticsPage();
        });
      });

      const renderLogsContent = () => {
        const shown = logOnlyErr
          ? logLines.filter((ln) => /BLOCKED|ERROR|FAIL|CRIT|Traceback|异常/i.test(ln))
          : logLines;
        return shown.length ? shown.map(colorLogLine).join('<br/>') : '<span class="muted">（暂无匹配日志记录）</span>';
      };

      const lgSearchEl = document.getElementById('scLgSearch');
      bindDebouncedSearch(lgSearchEl, async (val) => {
        logQuery = val;
        try {
          const logRes = await window.vibeShell.tailLogs({ source: logSource, q: logQuery, tail: 260 });
          if (activePage !== 'diagnostics' || diagSubTab !== 'logs') return;
          logLines = (logRes && logRes.lines) || [];
          const logBox = document.getElementById('scLogBox');
          if (logBox) {
            logBox.innerHTML = renderLogsContent();
            logBox.scrollTop = logBox.scrollHeight;
          }
        } catch {
          // ignore
        }
      });

      document.getElementById('scLgErrOnly').addEventListener('click', () => {
        logOnlyErr = !logOnlyErr;
        renderDiagLogs();
      });

      document.getElementById('scLgAuto').addEventListener('click', () => {
        if (logTimer) {
          clearInterval(logTimer);
          logTimer = null;
        }
        logAuto = !logAuto;
        if (logAuto) {
          logTimer = setInterval(() => {
            if (activePage === 'diagnostics' && diagSubTab === 'logs' && containerEl && !containerEl.hidden) {
              loadDiagnosticsPage();
            }
          }, 3000);
        }
        renderDiagLogs();
      });

      document.getElementById('scLgRefresh').addEventListener('click', loadDiagnosticsPage);

      document.getElementById('scLgCopy').addEventListener('click', async () => {
        if (!shown.length) return showToast('当前没有可复制的日志', 'warn');
        await window.vibeShell.copyDiagnostics(shown.join('\n'));
        showToast(`已复制 ${shown.length} 行日志`);
      });

      document.getElementById('scLgClear').addEventListener('click', async () => {
        const ok = await confirmDialog('清空当前日志', `确定清空「${srcs[logSource]}」吗？`, true, '确认清空');
        if (!ok) return;
        await window.vibeShell.clearLogs(logSource);
        await loadDiagnosticsPage();
        showToast('日志已清空');
      });
    }

    // ================= 5. 通用设置 (general) =================
    async function renderGeneralPage(expectedSeq = navSeq) {
      if (!mainEl) return;
      const [snap, ov, boot] = await Promise.all([
        lastSnapshot ? Promise.resolve(lastSnapshot) : window.vibeShell.getDiagnostics().catch(() => ({})),
        overviewData ? Promise.resolve(overviewData) : window.vibeShell.refreshBackendOverview().catch(() => null),
        window.vibeShell.codeBootstrap().catch(() => ({})),
      ]);
      if (expectedSeq !== navSeq || activePage !== 'general') return;
      lastSnapshot = snap || {};
      overviewData = ov || overviewData;

      const prefs = lastSnapshot.desktopPrefs || {};
      const appTheme = prefs.appTheme === 'light' ? 'light' : 'dark';
      const syncGeminiTheme = typeof prefs.syncGeminiTheme === 'boolean' ? prefs.syncGeminiTheme : true;
      const cfg = (boot && boot.config) || {};
      const maxToolRoundsVal = Math.max(5, Math.min(200, Math.round(Number(cfg.maxToolRounds) || 50)));
      const allowlistMap = (cfg.projectCommandAllowlist && typeof cfg.projectCommandAllowlist === 'object')
        ? cfg.projectCommandAllowlist
        : {};
      const allowlistEntries = Object.entries(allowlistMap).filter(([, arr]) => Array.isArray(arr) && arr.length > 0);
      const allowlistHtml = allowlistEntries.length
        ? `<div class="sc-allowlist-wrap">
            <div class="sc-allowlist-toolbar"><button type="button" class="btn-mini-ghost" id="scAllowClearAll">清空全部项目免确认规则</button></div>
            ${allowlistEntries
              .map(
                ([wsKey, rules]) => `
              <div class="sc-allowlist-group">
                <div class="sc-allowlist-ws mono">${esc(wsKey === '__global__' ? '全局默认（未绑定项目）' : wsKey)}</div>
                <div class="sc-allowlist-chips">
                  ${rules
                    .map(
                      (pat) => `
                    <span class="sc-allow-chip mono">
                      <span>${esc(pat)}</span>
                      <button type="button" class="sc-allow-chip-del" data-ws-key="${esc(wsKey)}" data-pat="${esc(pat)}" title="移除该免确认规则">×</button>
                    </span>`
                    )
                    .join('')}
                </div>
              </div>`
              )
              .join('')}
          </div>`
        : '<div class="empty-hint" style="margin-top:8px;">暂无已记住的项目级命令免确认规则（在命令审批卡片点击「本项目记住」即可添加）</div>';
      const defaultPerm = ['read_only', 'safe', 'turbo'].includes(cfg.defaultPermissionMode)
        ? cfg.defaultPermissionMode
        : ((lastSnapshot.policyMode === 'turbo' || (ov && ov.policy && ov.policy.mode === 'turbo')) ? 'turbo' : 'safe');

      commitMainHtml(`
        <div class="sc-page-head">
          <div>
            <h1 class="sc-page-title">通用设置</h1>
            <p class="sc-page-desc">外观主题、对话字号比例、新会话默认权限与桌面客户端行为</p>
          </div>
          <div class="sc-head-actions">
            <button type="button" class="btn-ghost" id="scAccRelaunch">重启客户端</button>
          </div>
        </div>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>外观与阅读体验</h2>
              <p class="sc-card-sub">全软件采用 Visual Studio Dark / Light 双主题体系，并保持 Google 认证域 100% 零注入</p>
            </div>
          </div>

          <div class="theme-cards" style="margin-bottom: 10px;">
            <button type="button" class="theme-card ${appTheme === 'dark' ? 'active' : ''}" data-sc-app-theme="dark">
              <span class="theme-swatch dark" aria-hidden="true">
                <span class="sw-side"></span>
                <span class="sw-main"><span class="sw-bar"></span><span class="sw-bar s2"></span></span>
              </span>
              <span class="theme-meta">
                <span class="theme-name">Visual Studio Dark</span>
                <span class="theme-desc">深炭灰护眼工作区 · 沉稳聚焦</span>
              </span>
            </button>
            <button type="button" class="theme-card ${appTheme === 'light' ? 'active' : ''}" data-sc-app-theme="light">
              <span class="theme-swatch light" aria-hidden="true">
                <span class="sw-side"></span>
                <span class="sw-main"><span class="sw-bar"></span><span class="sw-bar s2"></span></span>
              </span>
              <span class="theme-meta">
                <span class="theme-name">Visual Studio Light</span>
                <span class="theme-desc">纯净浅白工作区 · 明晰通透</span>
              </span>
            </button>
          </div>

          <div class="sc-switch-list">
            <label class="sc-switch-item">
              <div>
                <div class="sc-switch-name">同步适配 Gemini Web 样式</div>
                <div class="sc-switch-desc">开启后在对话主区同步当前深浅素色主题、去除发光底图并优化雅黑与代码排版（用量限额、设置等官方子页自动保持原生样式）；关闭后网页区 100% 保持官方原版</div>
              </div>
              <span class="switch"><input type="checkbox" id="scChkSyncGeminiTheme" ${syncGeminiTheme ? 'checked' : ''}><span class="slider"></span></span>
            </label>
            <div class="sc-switch-item static">
              <div>
                <div class="sc-switch-name">对话区字号比例</div>
                <div class="sc-switch-desc">同步调节 Gemini Web 与编码工作台对话区的正文字号和间距（两侧栏保持原生尺寸不变）</div>
              </div>
              <div class="sc-chips">
                <button type="button" class="sc-chip ${Number(prefs.geminiScale) === 0.85 ? 'active' : ''}" data-sc-scale="0.85">小 (85%)</button>
                <button type="button" class="sc-chip ${(!prefs.geminiScale || Number(prefs.geminiScale) === 0.92) ? 'active' : ''}" data-sc-scale="0.92">适中 (92% · 推荐)</button>
                <button type="button" class="sc-chip ${Number(prefs.geminiScale) === 1 ? 'active' : ''}" data-sc-scale="1">标准 (100%)</button>
              </div>
            </div>
          </div>
        </div>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>编码执行与安全默认项</h2>
              <p class="sc-card-sub">决定新开会话时的默认权限级别、最大工具轮数与已记住的命令免确认白名单（已有会话均可单独调节）</p>
            </div>
          </div>
          <div class="mode-cards mode-cards-3" style="margin-bottom: 12px;">
            <button type="button" class="mode-card ${defaultPerm === 'read_only' ? 'active' : ''}" data-sc-perm="read_only">
              <div class="mode-card-title">
                <span>仅只读</span>
                <span class="sc-tag">安全查代码</span>
              </div>
              <p>只允许读取文件、搜索与只读查库；阻止一切文件修改、写库和变更型终端命令。</p>
            </button>
            <button type="button" class="mode-card ${defaultPerm === 'safe' ? 'active' : ''}" data-sc-perm="safe">
              <div class="mode-card-title">
                <span>每次确认</span>
                <span class="sc-tag ok">推荐</span>
              </div>
              <p>读操作自动完成；修改文件或运行变更命令前先看红绿对比，支持「先备份再改」。</p>
            </button>
            <button type="button" class="mode-card ${defaultPerm === 'turbo' ? 'active' : ''}" data-sc-perm="turbo">
              <div class="mode-card-title">
                <span>自动执行</span>
                <span class="sc-tag warn">高效率</span>
              </div>
              <p>常规写文件与构建测试全自动推进；保留越界路径与高危命令拦截保护。</p>
            </button>
          </div>
          <div class="sc-switch-list">
            <div class="sc-switch-item static">
              <div>
                <div class="sc-switch-name">单条指令最大工具轮数</div>
                <div class="sc-switch-desc">单次提问允许模型往返调用工具的最大轮数（每轮可并发调用多个工具，达上限后自动总结进度；范围 5–200，默认 50）</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex:0 0 auto;">
                <input type="number" id="scMaxToolRounds" min="5" max="200" step="1" class="search-input compact mono" style="width:76px;" value="${esc(maxToolRoundsVal)}" />
                <span style="font-size:12px;color:var(--text-muted);">轮</span>
                <button type="button" class="btn-ghost-sm" id="scSaveMaxToolRounds">保存</button>
              </div>
            </div>
            <details class="sc-tools-fold sc-allow-fold" id="scAllowFold" ${allowlistFoldOpen ? 'open' : ''}>
              <summary>项目命令免确认白名单（共 ${allowlistEntries.reduce((sum, [, r]) => sum + r.length, 0)} 条规则）</summary>
              <div style="margin-top: 8px;">
                <div class="sc-switch-desc" style="margin-bottom:6px;">「每次确认」模式下已记住的安全命令前缀将自动放行（含管道/链式或高危命令除外）</div>
                ${allowlistHtml}
              </div>
            </details>
          </div>
        </div>

        <div class="sc-card">
          <div class="sc-card-head">
            <div>
              <h2>桌面客户端行为</h2>
              <p class="sc-card-sub">纯手动按需启动，严禁任何系统开机自启动写入</p>
            </div>
          </div>
          <div class="sc-switch-list">
            <label class="sc-switch-item">
              <div>
                <div class="sc-switch-name">关闭主窗口时最小化到系统托盘</div>
                <div class="sc-switch-desc">开启后点击右上角 × 仅隐藏窗口（可在托盘右键彻底退出）</div>
              </div>
              <span class="switch"><input type="checkbox" id="scChkTray" ${prefs.minimizeToTray ? 'checked' : ''}><span class="slider"></span></span>
            </label>
            <label class="sc-switch-item">
              <div>
                <div class="sc-switch-name">启用全局唤起热键 (Alt+Shift+G)</div>
                <div class="sc-switch-desc">在任意 Windows 应用中一键前置并聚焦 VibeStudio</div>
              </div>
              <span class="switch"><input type="checkbox" id="scChkHotkey" ${prefs.globalHotkeyEnabled ? 'checked' : ''}><span class="slider"></span></span>
            </label>
            <div class="sc-switch-item static">
              <div>
                <div class="sc-switch-name">创建桌面快捷方式</div>
                <div class="sc-switch-desc">在 Windows 桌面创建带品牌图标和任务栏身份标识的应用快捷方式</div>
              </div>
              <button type="button" class="btn-ghost-sm" id="scBtnCreateShortcut">创建到桌面</button>
            </div>
          </div>
        </div>

        <div class="sc-card">
          <div class="sc-about-card">
            <div class="sc-about-brand">
              <div class="sc-about-logo" aria-hidden="true">
                <img src="../assets/app-icon-64.png" width="48" height="48" alt="" />
              </div>
              <div class="sc-about-meta">
                <div class="sc-about-title-row">
                  <span class="sc-about-title">Gemini-VibeStudio</span>
                  <span class="sc-about-ver">v${esc((lastSnapshot && lastSnapshot.appVersion) || '3.0.0')}</span>
                </div>
                <div class="sc-about-desc">Gemini Web 方案推演 · 原生 API 编码工作台 · 跨 Agent 协同开发</div>
              </div>
            </div>
            <div class="sc-about-pills">
              <span class="sc-about-pill author">作者：MOX</span>
              <span class="sc-about-pill">纯本地隔离运行</span>
              <span class="sc-about-pill">零开机自启</span>
            </div>
          </div>
        </div>
      `);

      document.getElementById('scAccRelaunch').addEventListener('click', () => window.vibeShell.relaunch());

      document.getElementById('scChkTray').addEventListener('change', async (e) => {
        await window.vibeShell.updateDesktopPrefs({ minimizeToTray: e.target.checked });
        showToast(e.target.checked ? '已开启关闭最小化至系统托盘' : '已关闭最小化至系统托盘');
      });

      document.getElementById('scChkHotkey').addEventListener('change', async (e) => {
        await window.vibeShell.updateDesktopPrefs({ globalHotkeyEnabled: e.target.checked });
        showToast(e.target.checked ? '已启用全局唤起热键 Alt+Shift+G' : '已关闭全局唤起热键');
      });

      const btnShortcut = document.getElementById('scBtnCreateShortcut');
      if (btnShortcut) {
        btnShortcut.addEventListener('click', async () => {
          if (typeof window.vibeShell.createDesktopShortcut !== 'function') {
            showToast('当前环境暂不支持创建快捷方式', 'warn');
            return;
          }
          const origLabel = btnShortcut.textContent;
          btnShortcut.disabled = true;
          btnShortcut.textContent = '正在创建...';
          try {
            const res = await window.vibeShell.createDesktopShortcut(['Desktop']);
            if (res && res.ok) {
              showToast('已在桌面创建「Gemini-VibeStudio 3.0」快捷方式');
            } else {
              showToast(`创建失败：${(res && res.error) || '未知错误'}`, 'error');
            }
          } catch (err) {
            showToast(`创建失败：${err && err.message ? err.message : err}`, 'error');
          } finally {
            btnShortcut.disabled = false;
            btnShortcut.textContent = origLabel;
          }
        });
      }

      mainEl.querySelectorAll('.theme-card[data-sc-app-theme]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const appThemeNext = btn.dataset.scAppTheme;
          document.documentElement.dataset.theme = appThemeNext === 'light' ? 'light' : 'dark';
          const updated = await window.vibeShell.updateDesktopPrefs({ appTheme: appThemeNext });
          lastSnapshot = { ...(lastSnapshot || {}), desktopPrefs: updated };
          await renderGeneralPage();
          showToast(
            appThemeNext === 'light'
              ? '已切换为 Visual Studio Light 浅色主题'
              : '已切换为 Visual Studio Dark 深色主题'
          );
        });
      });

      document.getElementById('scChkSyncGeminiTheme').addEventListener('change', async (e) => {
        const updated = await window.vibeShell.updateDesktopPrefs({ syncGeminiTheme: e.target.checked });
        lastSnapshot = { ...(lastSnapshot || {}), desktopPrefs: updated };
        showToast(
          e.target.checked ? '已开启 Gemini Web 样式同步适配' : '已还原 Gemini Web 为 100% 官方原版样式'
        );
      });

      mainEl.querySelectorAll('.sc-chip[data-sc-scale]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const geminiScale = Number(btn.dataset.scScale);
          document.documentElement.style.setProperty('--chat-scale', String(geminiScale));
          const updated = await window.vibeShell.updateDesktopPrefs({ geminiScale });
          lastSnapshot = { ...(lastSnapshot || {}), desktopPrefs: updated };
          await renderGeneralPage();
          showToast(`对话区文字与界面比例已切换为 ${Math.round(geminiScale * 100)}%`);
        });
      });

      mainEl.querySelectorAll('.mode-card[data-sc-perm]').forEach((card) => {
        card.addEventListener('click', async () => {
          const nextPerm = card.dataset.scPerm;
          await window.vibeShell.saveEngineConfig({ defaultPermissionMode: nextPerm });
          await window.vibeShell.setPolicyMode(nextPerm === 'turbo' ? 'turbo' : 'safe').catch(() => {});
          lastSnapshot = { ...(lastSnapshot || {}), policyMode: nextPerm === 'turbo' ? 'turbo' : 'safe' };
          overviewData = await window.vibeShell.refreshBackendOverview().catch(() => overviewData);
          notifyChanged();
          await renderGeneralPage();
          const labelMap = { read_only: '仅只读', safe: '每次确认', turbo: '自动执行' };
          showToast(`新建会话默认权限已设为「${labelMap[nextPerm] || nextPerm}」`);
        });
      });

      const allowFold = document.getElementById('scAllowFold');
      if (allowFold) {
        allowFold.addEventListener('toggle', () => {
          allowlistFoldOpen = allowFold.open;
        });
      }

      const roundsInput = document.getElementById('scMaxToolRounds');
      const saveRoundsBtn = document.getElementById('scSaveMaxToolRounds');
      const commitMaxToolRounds = async () => {
        const raw = Number(roundsInput ? roundsInput.value : 50);
        if (!Number.isFinite(raw) || raw <= 0) {
          showToast('请输入 5 到 200 之间的有效整数', 'warn');
          return;
        }
        const saved = await window.vibeShell.saveEngineConfig({ maxToolRounds: raw });
        const savedVal = (saved && Number(saved.maxToolRounds)) || Math.max(5, Math.min(200, Math.round(raw)));
        if (roundsInput) roundsInput.value = String(savedVal);
        notifyChanged();
        showToast(`已保存：单条指令最大工具轮数为 ${savedVal} 轮`);
      };
      if (saveRoundsBtn) saveRoundsBtn.addEventListener('click', commitMaxToolRounds);
      if (roundsInput) {
        roundsInput.addEventListener('keydown', (e) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            commitMaxToolRounds();
          }
        });
      }

      const allowClearAllBtn = document.getElementById('scAllowClearAll');
      if (allowClearAllBtn) {
        allowClearAllBtn.addEventListener('click', async () => {
          const ok = await confirmDialog('清空项目命令白名单', '确定清空所有项目的「命令免确认」规则吗？清空后相应命令将再次弹出审批卡片。', true, '确认清空');
          if (!ok) return;
          await window.vibeShell.clearProjectAllowlist('');
          notifyChanged();
          await renderGeneralPage();
          showToast('已清空全部项目级命令免确认规则');
        });
      }

      mainEl.querySelectorAll('.sc-allow-chip-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const wsKey = btn.dataset.wsKey || '';
          const pat = btn.dataset.pat || '';
          await window.vibeShell.removeProjectAllowlistRule(wsKey, pat);
          notifyChanged();
          await renderGeneralPage();
          showToast(`已移除白名单规则：${pat}`);
        });
      });
    }

    function init({ container, nav, main, footerCloseBtn: closeBtnEl, onClose, onDataChanged, getActiveWorkspacePath }) {
      containerEl = container;
      navEl = nav;
      mainEl = main;
      footerCloseBtn = closeBtnEl;
      onCloseCb = onClose;
      onDataChangedCb = onDataChanged;
      getActiveWorkspacePathCb = getActiveWorkspacePath || null;

      if (footerCloseBtn) {
        footerCloseBtn.addEventListener('click', () => {
          if (typeof onCloseCb === 'function') onCloseCb();
        });
      }
    }

    return {
      init,
      open,
      close,
      switchPage,
      setSnapshot,
      openSelectorsEditor,
      getActivePage: () => activePage,
      stopTimers,
    };
  }

  window.VibeSettingsCenter = createSettingsCenter();
})();
