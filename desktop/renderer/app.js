const COLLAPSED_WIDTH = 0;
let currentDrawerWidth = 440;
let isResizingDrawer = false;
const { esc, showToast, confirmDialog, renderDiffBox, openModal, closeModal, isModalOpen } = window.VibeUI;
const settingsCenter = window.VibeSettingsCenter;

const PERM_LABEL_MAP = {
  read_only: '仅只读',
  safe: '每次确认',
  turbo: '自动执行',
};

const els = {
  loadingBar: document.getElementById('loadingBar'),
  btnSidebarCollapse: document.getElementById('btnSidebarCollapse'),
  btnSidebarExpand: document.getElementById('btnSidebarExpand'),
  btnHome: document.getElementById('btnHome'),
  navGroup: document.getElementById('navGroup'),
  btnBack: document.getElementById('btnBack'),
  btnForward: document.getElementById('btnForward'),
  btnReload: document.getElementById('btnReload'),
  btnWebHome: document.getElementById('btnWebHome'),
  btnTopHandoffTrigger: document.getElementById('btnTopHandoffTrigger'),
  webHandoffDot: document.getElementById('webHandoffDot'),
  topWebToast: document.getElementById('topWebToast'),
  topWebToastMsg: document.getElementById('topWebToastMsg'),
  wvLoadingState: document.getElementById('wvLoadingState'),
  wvErrorState: document.getElementById('wvErrorState'),
  wvErrorDetail: document.getElementById('wvErrorDetail'),
  btnWvRetryLoad: document.getElementById('btnWvRetryLoad'),
  btnWvOpenProxy: document.getElementById('btnWvOpenProxy'),
  topWorkspaceBadge: document.getElementById('topWorkspaceBadge'),
  topWorkspaceText: document.getElementById('topWorkspaceText'),
  topGitBranch: document.getElementById('topGitBranch'),
  topControlIsland: document.getElementById('topControlIsland'),
  topPermBadge: document.getElementById('topPermBadge'),
  topModeText: document.getElementById('topModeText'),
  topMcpSep: document.getElementById('topMcpSep'),
  pillMcp: document.getElementById('pillMcp'),
  topMcpDot: document.getElementById('topMcpDot'),
  topMcpText: document.getElementById('topMcpText'),
  zonePill: document.getElementById('zonePill'),
  zoneText: document.getElementById('zoneText'),
  topSmartPill: document.getElementById('topSmartPill'),
  topSmartMain: document.getElementById('topSmartMain'),
  topSmartLabel: document.getElementById('topSmartLabel'),
  topSmartMore: document.getElementById('topSmartMore'),
  topSmartClose: document.getElementById('topSmartClose'),
  btnCmdPalette: document.getElementById('btnCmdPalette'),
  btnThemeToggle: document.getElementById('btnThemeToggle'),
  btnToggleDrawer: document.getElementById('btnToggleDrawer'),
  topPendingBadge: document.getElementById('topPendingBadge'),
  btnMin: document.getElementById('btnMin'),
  btnMax: document.getElementById('btnMax'),
  btnClose: document.getElementById('btnClose'),

  // 左侧 48px 极简三入口导航轨
  btnRailCode: document.getElementById('btnRailCode'),
  btnRailWeb: document.getElementById('btnRailWeb'),
  btnRailSettings: document.getElementById('btnRailSettings'),
  railPendingBadge: document.getElementById('railPendingBadge'),
  railSetupDot: document.getElementById('railSetupDot'),
  railDirtyDot: document.getElementById('railDirtyDot'),

  // 主工作舞台
  sessionSidebar: document.getElementById('sessionSidebar'),
  codeWorkbenchEl: document.getElementById('codeWorkbench'),
  webviewPlaceholder: document.getElementById('webviewPlaceholder'),

  // 右侧按需滑出工作台（变更 / 文件 / 预览 / 备份）
  inspectorDrawer: document.getElementById('inspectorDrawer'),
  drawerResizer: document.getElementById('drawerResizer'),
  btnCloseRightDrawer: document.getElementById('btnCloseRightDrawer'),
  rightReviewContent: document.getElementById('rightReviewContent'),
  fileTreeFilter: document.getElementById('fileTreeFilter'),
  btnRefreshFiles: document.getElementById('btnRefreshFiles'),
  btnToggleHiddenFiles: document.getElementById('btnToggleHiddenFiles'),
  btnCollapseAllDirs: document.getElementById('btnCollapseAllDirs'),
  fileTreeContainer: document.getElementById('fileTreeContainer'),
  feResizer: document.getElementById('feResizer'),
  filePreviewPane: document.getElementById('filePreviewPane'),
  pvUrlInput: document.getElementById('pvUrlInput'),
  btnPvGo: document.getElementById('btnPvGo'),
  btnPvReload: document.getElementById('btnPvReload'),
  btnPvBack: document.getElementById('btnPvBack'),
  btnPvForward: document.getElementById('btnPvForward'),
  pvStatus: document.getElementById('pvStatus'),
  pvConsole: document.getElementById('pvConsole'),
  btnPvConsoleToggle: document.getElementById('btnPvConsoleToggle'),
  btnPvConsoleClear: document.getElementById('btnPvConsoleClear'),
  pvConsoleBody: document.getElementById('pvConsoleBody'),
  pvConsoleCount: document.getElementById('pvConsoleCount'),
  btnPvProbe: document.getElementById('btnPvProbe'),
  btnPvExtOpen: document.getElementById('btnPvExtOpen'),
  pvPortsRow: document.getElementById('pvPortsRow'),
  pvEmptyHint: document.getElementById('pvEmptyHint'),
  pvFrameWrap: document.getElementById('pvFrameWrap'),
  localPreviewFrame: document.getElementById('localPreviewFrame'),
  authGuardBanner: document.getElementById('authGuardBanner'),
  btnGuardChromeAuth: document.getElementById('btnGuardChromeAuth'),
  btnGuardOpenAccount: document.getElementById('btnGuardOpenAccount'),
  pendingBadge: document.getElementById('pendingBadge'),

  // 历史备份面板
  btnRefreshTimeline: document.getElementById('btnRefreshTimeline'),
  cpCurrentWsLabel: document.getElementById('cpCurrentWsLabel'),
  cpCurrentWsDesc: document.getElementById('cpCurrentWsDesc'),
  cpMessageInput: document.getElementById('cpMessageInput'),
  btnCreateCheckpoint: document.getElementById('btnCreateCheckpoint'),
  cpDiffCard: document.getElementById('cpDiffCard'),
  cpDiffTitle: document.getElementById('cpDiffTitle'),
  btnCloseCpDiff: document.getElementById('btnCloseCpDiff'),
  cpDiffStat: document.getElementById('cpDiffStat'),
  cpDiffViewer: document.getElementById('cpDiffViewer'),
  checkpointList: document.getElementById('checkpointList'),

  // 全幅宽屏设置中心
  studioCenter: document.getElementById('studioCenter'),
  studioNav: document.getElementById('studioNav'),
  studioMain: document.getElementById('studioMain'),
  btnStudioFooterClose: document.getElementById('btnStudioFooterClose'),
  scSideCredit: document.getElementById('scSideCredit'),
  scSideCreditVer: document.getElementById('scSideCreditVer'),
};

let activeMainView = 'web';
let sidebarCollapsed = false;
let drawerOpen = false;
let studioOpen = false;
let activeTab = 'review';
let currentAppTheme = 'dark';
let lastWorkspaceSig = '';
let latestSnapshot = null;
let currentActiveSession = null;
let currentSessionWsMeta = null;
let focusedToolId = '';
let reviewFileFilter = '';
const expandedReviewToolIds = new Set();
let userOpenedStudioOnce = false;
let pendingReviewScrollReset = false;
let pendingTimelineScrollReset = false;
let timelineReqSeq = 0;
let selectedDiffCheckpointId = '';
let lastDoneEditSig = '';

function updateTopIslandVisibility() {
  const showSessionSegs = !studioOpen && activeMainView === 'code';
  if (els.topWorkspaceBadge) els.topWorkspaceBadge.hidden = !showSessionSegs;
  const midSep = els.topWorkspaceBadge ? els.topWorkspaceBadge.nextElementSibling : null;
  if (midSep && midSep.classList && midSep.classList.contains('island-sep')) {
    midSep.hidden = !showSessionSegs;
  }
  if (els.topPermBadge) els.topPermBadge.hidden = !showSessionSegs;
  const mcpNeedShow = Boolean(els.pillMcp && !els.pillMcp.hidden);
  if (els.topMcpSep) els.topMcpSep.hidden = !(showSessionSegs && mcpNeedShow);
  if (els.topControlIsland) els.topControlIsland.hidden = !(showSessionSegs || mcpNeedShow);
}

function getFolderDisplayName(wsRowOrAlias) {
  if (!wsRowOrAlias) return '';
  if (typeof wsRowOrAlias === 'string') return wsRowOrAlias;
  if (wsRowOrAlias.path) {
    const parts = String(wsRowOrAlias.path).split(/[\\/]/).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return wsRowOrAlias.alias || '';
}

function updateTopHudFromSession(session, wsMeta) {
  currentActiveSession = session || null;
  currentSessionWsMeta = wsMeta || null;

  const snap = latestSnapshot || {};
  const wsAlias = (session && session.workspace) || '';
  let resolvedMeta = wsMeta;
  if (!resolvedMeta && wsAlias && Array.isArray(snap.workspaceRows)) {
    resolvedMeta = snap.workspaceRows.find((r) => r && r.alias === wsAlias) || null;
  }

  const displayName = resolvedMeta ? getFolderDisplayName(resolvedMeta) : wsAlias;
  if (els.topWorkspaceText) {
    els.topWorkspaceText.textContent = displayName || '未选择项目';
  }
  if (els.topWorkspaceBadge) {
    els.topWorkspaceBadge.title = resolvedMeta && resolvedMeta.path
      ? `当前会话项目：${resolvedMeta.path}（可在左下角切换）`
      : '当前会话尚未绑定项目文件夹（可在左下角选择）';
  }
  if (els.topPermBadge) {
    els.topPermBadge.title = '当前会话权限状态（在输入栏右下角调整）';
  }
  if (els.topGitBranch) {
    const branch = (resolvedMeta && resolvedMeta.git_branch) || '';
    els.topGitBranch.hidden = !branch;
    els.topGitBranch.textContent = branch;
  }

  const perm = (session && PERM_LABEL_MAP[session.permissionMode]) ? session.permissionMode : 'safe';
  if (els.topPermBadge && els.topModeText) {
    els.topPermBadge.className = `island-seg readonly mode-seg ${perm}`;
    els.topModeText.textContent = PERM_LABEL_MAP[perm];
  }
}

function extractPreviewFileLocation(previewObj, fallbackAlias = '') {
  const dp = previewObj && (previewObj.relPath || previewObj.displayPath);
  if (!dp || typeof dp !== 'string') return null;
  const m = dp.match(/^@([\w\-\.\u4e00-\u9fff]+)[\\/](.+)$/);
  if (m) return { wsAlias: m[1], relPath: m[2] };
  return { wsAlias: fallbackAlias || '', relPath: dp };
}

function createReviewJumpFileBtn(tool, sess) {
  if (!tool || !tool.preview || tool.preview.kind !== 'diff') return null;
  const loc = extractPreviewFileLocation(tool.preview, (sess && sess.workspace) || '');
  if (!loc || !loc.relPath) return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-mini-ghost';
  btn.textContent = '查看文件';
  btn.title = '切换到「文件」页签并预览该文件';
  btn.addEventListener('click', async () => {
    switchTab('files');
    await openWorkspaceFilePreview(loc.relPath, loc.wsAlias);
  });
  return btn;
}

/** 单文件操作条（查看文件 + 单文件回滚，普通折叠项与"右侧放大聚焦"卡片共用） */
function createRollbackBar(tool, sess, { includeJump = true } = {}) {
  const bar = document.createElement('div');
  bar.className = 'chg-rollback-bar';
  if (includeJump) {
    const jumpBtn = createReviewJumpFileBtn(tool, sess);
    if (jumpBtn) bar.appendChild(jumpBtn);
  }
  const rbBtn = document.createElement('button');
  rbBtn.type = 'button';
  rbBtn.className = tool.rolledBack ? 'btn-mini-ghost' : 'btn-mini-danger';
  rbBtn.textContent = tool.rolledBack ? (tool.rollbackMode === 'superseded' ? '已被后续回滚覆盖' : '已回滚') : '回滚此文件';
  rbBtn.disabled = Boolean(tool.rolledBack);
  rbBtn.addEventListener('click', async () => {
    const ok = await confirmDialog(
      '单文件一键回滚',
      `确定将「${(tool.preview && tool.preview.displayPath) || tool.title}」回滚到本步修改前状态吗？`,
      true,
      '确认回滚'
    );
    if (!ok) return;
    rbBtn.disabled = true;
    let res = await window.vibeShell.rollbackToolFile({
      sessionId: sess.id,
      toolId: tool.id,
    });
    if (res && res.code === 'LATER_EDITS') {
      const goOn = await confirmDialog('该文件之后还有修改', res.error, true, '强制回滚');
      if (!goOn) {
        rbBtn.disabled = false;
        return;
      }
      res = await window.vibeShell.rollbackToolFile({
        sessionId: sess.id,
        toolId: tool.id,
        force: true,
      });
    }
    if (res && res.ok) {
      tool.rolledBack = true;
      showToast(res.message || '文件已回滚');
      renderSessionChangesDrawer();
      await refreshFilesAndPreviewAfterMutation(true);
    } else {
      rbBtn.disabled = false;
      showToast((res && res.error) || '回滚失败', 'warn');
    }
  });
  bar.appendChild(rbBtn);
  return bar;
}

async function handleDrawerApprovalClick(btn, card, actionFn) {
  if (btn) btn.disabled = true;
  let res = null;
  try {
    res = await actionFn();
  } catch (err) {
    res = { ok: false, error: (err && err.message) || '操作失败' };
  }
  if (res && res.ok === false) {
    showToast((res && res.error) || '该审批已失效（应用重启或本轮已结束）', 'warn');
    if (card) {
      card.classList.add('is-expired');
      card.querySelectorAll('button').forEach((b) => {
        b.disabled = true;
      });
    }
    const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
    if (sess && sess.id && window.vibeShell.getCodeSession) {
      const fresh = await window.vibeShell.getCodeSession(sess.id).catch(() => null);
      const sessObj = fresh && (fresh.session || fresh);
      if (sessObj && sessObj.id === sess.id) {
        currentActiveSession = sessObj;
        renderSessionChangesDrawer();
      }
    }
  }
}

function renderSessionChangesDrawer() {
  if (!els.rightReviewContent) return;
  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const msgs = (sess && Array.isArray(sess.messages)) ? sess.messages : [];
  const toolDiffs = [];
  for (const m of msgs) {
    for (const t of Array.isArray(m.tools) ? m.tools : []) {
      if (t && t.preview) toolDiffs.push(t);
    }
  }

  els.rightReviewContent.textContent = '';
  if (!toolDiffs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.textContent = '当前会话暂无文件修改记录。AI 改动文件后，可在此集中查看红绿对比或确认执行。';
    els.rightReviewContent.appendChild(empty);
    return;
  }

  // 待确认排最前，其余按时间倒序展示最近变更
  const pending = toolDiffs.filter((t) => t.status === 'pending-approval');
  const finished = toolDiffs.filter((t) => t.status !== 'pending-approval').reverse();
  const orderedAll = [...pending, ...finished];

  const getFileKey = (t) => (t.preview && (t.preview.relPath || t.preview.displayPath)) || t.title || '其他变更';
  const fileCounts = new Map();
  for (const t of orderedAll) {
    const k = getFileKey(t);
    fileCounts.set(k, (fileCounts.get(k) || 0) + 1);
  }
  if (reviewFileFilter && !fileCounts.has(reviewFileFilter)) {
    reviewFileFilter = '';
  }

  const ordered = reviewFileFilter ? orderedAll.filter((t) => getFileKey(t) === reviewFileFilter) : orderedAll;

  // 顶部汇总统计与全部展开/折叠栏
  let sumAdded = 0;
  let sumRemoved = 0;
  const collapsibleIds = [];
  for (const t of ordered) {
    if (t.preview && t.preview.kind === 'diff') {
      sumAdded += Number(t.preview.added) || 0;
      sumRemoved += Number(t.preview.removed) || 0;
    }
    const isFocused = focusedToolId && t.id === focusedToolId;
    const isPending = t.status === 'pending-approval';
    if (!isPending && !isFocused && t.id) collapsibleIds.push(t.id);
  }
  const summaryBar = document.createElement('div');
  summaryBar.className = 'review-summary-bar';
  const summaryText = document.createElement('span');
  summaryText.className = 'review-summary-text mono';
  summaryText.textContent = `共 ${ordered.length} 处 · +${sumAdded} -${sumRemoved}`;
  summaryBar.appendChild(summaryText);
  if (collapsibleIds.length > 0) {
    const anyCollapsed = collapsibleIds.some((id) => !expandedReviewToolIds.has(id));
    const toggleAllBtn = document.createElement('button');
    toggleAllBtn.type = 'button';
    toggleAllBtn.className = 'btn-mini-ghost';
    toggleAllBtn.textContent = anyCollapsed ? '全部展开' : '全部折叠';
    toggleAllBtn.addEventListener('click', () => {
      if (anyCollapsed) {
        for (const id of collapsibleIds) expandedReviewToolIds.add(id);
      } else {
        for (const id of collapsibleIds) expandedReviewToolIds.delete(id);
      }
      renderSessionChangesDrawer();
    });
    summaryBar.appendChild(toggleAllBtn);
  }
  els.rightReviewContent.appendChild(summaryBar);

  if (fileCounts.size > 1) {
    const filterBar = document.createElement('div');
    filterBar.className = 'review-filter-bar';
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = `review-filter-chip${!reviewFileFilter ? ' active' : ''}`;
    allChip.textContent = `全部 (${orderedAll.length})`;
    allChip.addEventListener('click', () => {
      reviewFileFilter = '';
      renderSessionChangesDrawer();
    });
    filterBar.appendChild(allChip);
    for (const [k, cnt] of fileCounts.entries()) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `review-filter-chip mono${reviewFileFilter === k ? ' active' : ''}`;
      const shortName = k.split(/[\\/]/).pop() || k;
      chip.textContent = `${shortName} (${cnt})`;
      chip.title = k;
      chip.addEventListener('click', () => {
        reviewFileFilter = reviewFileFilter === k ? '' : k;
        renderSessionChangesDrawer();
      });
      filterBar.appendChild(chip);
    }
    els.rightReviewContent.appendChild(filterBar);
  }

  for (const tool of ordered) {
    const isFocused = focusedToolId && tool.id === focusedToolId;
    const isPending = tool.status === 'pending-approval';

    if (isPending || isFocused) {
      const card = document.createElement('div');
      card.className = `flow-item${isFocused ? ' focused' : ''}`;
      card.setAttribute('data-status', tool.status || 'done');

      const top = document.createElement('div');
      top.className = 'flow-top';
      const badge = document.createElement('span');
      badge.className = `sc-tag ${isPending ? 'warn' : tool.status === 'done' ? 'ok' : ''}`;
      badge.textContent = isPending ? '待确认' : tool.status === 'done' ? '已修改' : '已跳过';
      const nm = document.createElement('span');
      nm.className = 'flow-name mono';
      nm.textContent = (tool.preview && tool.preview.displayPath) || tool.title || '文件变更';
      top.appendChild(badge);
      top.appendChild(nm);
      card.appendChild(top);

      card.appendChild(renderDiffBox(tool.preview));

      if (!isPending && tool.status === 'done' && tool.preview && tool.preview.kind === 'diff') {
        card.appendChild(createRollbackBar(tool, sess, { includeJump: true }));
      } else if (tool.preview && tool.preview.kind === 'diff') {
        const jumpBtn = createReviewJumpFileBtn(tool, sess);
        if (jumpBtn) {
          const bar = document.createElement('div');
          bar.className = 'chg-rollback-bar';
          bar.appendChild(jumpBtn);
          card.appendChild(bar);
        }
      }

      if (isPending && tool.approvalId) {
        const actions = document.createElement('div');
        actions.className = 'flow-actions';

        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'btn-mini-ok';
        okBtn.textContent = '同意修改';
        okBtn.addEventListener('click', () =>
          handleDrawerApprovalClick(okBtn, card, () => window.vibeShell.approveCodeTool(tool.approvalId, false))
        );

        const snapBtn = document.createElement('button');
        snapBtn.type = 'button';
        snapBtn.className = 'btn-mini-ghost';
        snapBtn.textContent = '先备份再改';
        snapBtn.addEventListener('click', () =>
          handleDrawerApprovalClick(snapBtn, card, () => window.vibeShell.approveCodeTool(tool.approvalId, true))
        );

        const noBtn = document.createElement('button');
        noBtn.type = 'button';
        noBtn.className = 'btn-mini-danger';
        noBtn.textContent = '拒绝';
        noBtn.addEventListener('click', () =>
          handleDrawerApprovalClick(noBtn, card, () => window.vibeShell.denyCodeTool(tool.approvalId, '用户在右侧变更栏拒绝修改'))
        );

        actions.appendChild(okBtn);
        actions.appendChild(snapBtn);
        actions.appendChild(noBtn);
        card.appendChild(actions);
      }
      els.rightReviewContent.appendChild(card);
    } else {
      const det = document.createElement('details');
      det.className = 'chg-item';
      if (tool.id && expandedReviewToolIds.has(tool.id)) {
        det.open = true;
      }
      if (tool.id) {
        det.addEventListener('toggle', () => {
          if (det.open) expandedReviewToolIds.add(tool.id);
          else expandedReviewToolIds.delete(tool.id);
        });
      }
      const sum = document.createElement('summary');
      sum.className = 'chg-summary';

      const pathSpan = document.createElement('span');
      pathSpan.className = 'chg-path mono';
      pathSpan.textContent = (tool.preview && tool.preview.displayPath) || tool.title || '文件修改';

      const statSpan = document.createElement('span');
      statSpan.className = 'chg-stat mono';
      const added = Number(tool.preview && tool.preview.added) || 0;
      const removed = Number(tool.preview && tool.preview.removed) || 0;
      statSpan.textContent = tool.status === 'denied' ? '已拒绝' : `+${added} -${removed}`;

      sum.appendChild(pathSpan);
      sum.appendChild(statSpan);
      det.appendChild(sum);

      const body = document.createElement('div');
      body.className = 'chg-body';
      if (tool.status === 'done' && tool.preview && tool.preview.kind === 'diff') {
        body.appendChild(createRollbackBar(tool, sess, { includeJump: true }));
      } else if (tool.preview && tool.preview.kind === 'diff') {
        const jumpBtn = createReviewJumpFileBtn(tool, sess);
        if (jumpBtn) {
          const bar = document.createElement('div');
          bar.className = 'chg-rollback-bar';
          bar.appendChild(jumpBtn);
          body.appendChild(bar);
        }
      }
      body.appendChild(renderDiffBox(tool.preview));
      det.appendChild(body);
      els.rightReviewContent.appendChild(det);
    }
  }
  if (pendingReviewScrollReset) {
    pendingReviewScrollReset = false;
    const rp = document.getElementById('panel-review');
    if (rp) rp.scrollTop = 0;
  }
}

function openRightReviewTool(tool) {
  if (!tool) return;
  if (studioOpen) closeStudioCenter();
  focusedToolId = tool.id || '';
  drawerOpen = true;
  els.inspectorDrawer.classList.remove('collapsed');
  els.btnToggleDrawer.classList.add('active');
  switchTab('review');
  window.vibeShell.setDrawerWidth(currentDrawerWidth);
}

const codeWorkbench = window.VibeCodeWorkbench.createCodeWorkbench({
  onOpenStudio: (page) => openStudioCenter(page),
  onOpenWebView: () => switchMainView('web'),
  onOpenRightReview: (tool) => openRightReviewTool(tool),
  onSyncPendingCount: (countInfo) => {
    const total = typeof countInfo === 'object' && countInfo !== null ? Number(countInfo.total) || 0 : Number(countInfo) || 0;
    const toolApprovals =
      typeof countInfo === 'object' && countInfo !== null ? Number(countInfo.toolApprovals) || 0 : total;
    els.pendingBadge.hidden = toolApprovals === 0;
    els.pendingBadge.textContent = String(toolApprovals);
    els.topPendingBadge.hidden = toolApprovals === 0;
    els.topPendingBadge.textContent = String(toolApprovals);
    if (els.railPendingBadge) {
      els.railPendingBadge.hidden = total === 0;
      els.railPendingBadge.textContent = String(total);
    }
  },
  onActiveSessionChanged: (session, wsMeta) => {
    const prevWs = currentActiveSession && currentActiveSession.workspace;
    const prevSessionId = currentActiveSession && currentActiveSession.id;
    const prevExtra = currentActiveSession && Array.isArray(currentActiveSession.extraWorkspaces)
      ? currentActiveSession.extraWorkspaces
      : [];
    const prevTreeSig = `${prevWs || ''}|${prevExtra.join(',')}`;

    updateTopHudFromSession(session, wsMeta);
    const nextWs = session && session.workspace;
    const nextExtra = session && Array.isArray(session.extraWorkspaces) ? session.extraWorkspaces : [];
    const nextTreeSig = `${nextWs || ''}|${nextExtra.join(',')}`;
    const nextSessionId = session && session.id;
    const sessionSwitched = prevSessionId !== nextSessionId;
    const wsSwitched = prevWs !== nextWs || prevTreeSig !== nextTreeSig;

    // 计算当前会话已完成写/改/删文件工具的签名，用于在流式输出期间精准触发文件树同步而不打断用户搜索或阅读
    const nextDoneEditSig = (() => {
      const msgs = (session && Array.isArray(session.messages)) ? session.messages : [];
      const doneParts = [];
      for (const m of msgs) {
        for (const t of Array.isArray(m.tools) ? m.tools : []) {
          if (t && t.preview && t.preview.kind === 'diff' && t.status && t.status !== 'pending-approval' && t.status !== 'running') {
            doneParts.push(`${t.id}:${t.status}:${t.rolledBack ? 1 : 0}`);
          }
        }
      }
      return doneParts.join('|');
    })();

    if (sessionSwitched) {
      // 切换到另一个会话：标记滚动复位，留待新内容写入同一同步帧时再归零，避免旧内容先弹顶闪跳
      focusedToolId = '';
      reviewFileFilter = '';
      expandedReviewToolIds.clear();
      selectedDiffCheckpointId = '';
      lastDoneEditSig = nextDoneEditSig;
      if (els.cpDiffCard) els.cpDiffCard.hidden = true;
      pendingReviewScrollReset = true;
      pendingTimelineScrollReset = true;
      for (const pid of ['panel-review', 'panel-timeline']) {
        const panel = document.getElementById(pid);
        if (panel && !panel.classList.contains('active')) panel.scrollTop = 0;
      }
    }
    if (wsSwitched) {
      expandedFileDirs.clear();
      dirEntriesCache.clear();
      selectedFileRel = '';
      selectedFileWsAlias = '';
      currentPreviewFile = null;
      lastFileTreeFilterResults = [];
      lastFileTreeWsSig = nextTreeSig;
      filePreviewReqSeq += 1;
      fileTreeSearchReqSeq += 1;
      if (els.fileTreeFilter) els.fileTreeFilter.value = '';
      if (els.cpDiffCard) els.cpDiffCard.hidden = true;
    }

    const hadNewMutation = !sessionSwitched && !wsSwitched && nextDoneEditSig !== lastDoneEditSig;
    lastDoneEditSig = nextDoneEditSig;

    if (drawerOpen) {
      if (activeTab === 'review') renderSessionChangesDrawer();
      else if (activeTab === 'files') {
        if (wsSwitched || sessionSwitched) loadWorkspaceFileTree(wsSwitched);
        else if (hadNewMutation) refreshFilesAndPreviewAfterMutation(true);
      } else if (activeTab === 'timeline' && (wsSwitched || sessionSwitched)) {
        loadTimelineData();
      }
    } else if (hadNewMutation) {
      dirEntriesCache.clear();
    }
  },
});

settingsCenter.init({
  container: els.studioCenter,
  nav: els.studioNav,
  main: els.studioMain,
  footerCloseBtn: els.btnStudioFooterClose,
  onClose: () => closeStudioCenter(),
  getActiveWorkspacePath: () => {
    if (currentSessionWsMeta && currentSessionWsMeta.path) return currentSessionWsMeta.path;
    const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
    const wsAlias = (sess && sess.workspace) || '';
    if (wsAlias && latestSnapshot && Array.isArray(latestSnapshot.workspaceRows)) {
      const hit = latestSnapshot.workspaceRows.find((r) => r && r.alias === wsAlias);
      if (hit && hit.path) return hit.path;
    }
    return '';
  },
  onDataChanged: async () => {
    await window.vibeShell.refreshBackendOverview().catch(() => {});
    if (codeWorkbench && typeof codeWorkbench.refreshWorkspaceCatalog === 'function') {
      await codeWorkbench.refreshWorkspaceCatalog().catch(() => {});
    }
    if (drawerOpen && activeTab === 'timeline') await loadTimelineData();
  },
});

function applyAppThemeToShell(themeName) {
  const next = themeName === 'light' ? 'light' : 'dark';
  const changed = document.documentElement.dataset.theme !== next;
  currentAppTheme = next;
  if (changed) {
    document.documentElement.classList.add('vibe-theme-switching');
  }
  document.documentElement.dataset.theme = currentAppTheme;
  if (changed) {
    void document.documentElement.offsetHeight;
    setTimeout(() => {
      document.documentElement.classList.remove('vibe-theme-switching');
    }, 50);
  }
  if (els.btnThemeToggle) {
    const isLight = currentAppTheme === 'light';
    els.btnThemeToggle.title = isLight
      ? '切换主题（当前：浅色 · 点击切至深色）'
      : '切换主题（当前：深色 · 点击切至浅色）';
  }
}

function applyChatScaleToShell(scaleVal) {
  const n = Number(scaleVal);
  const safe = [0.85, 0.92, 1].includes(n) ? n : 0.92;
  document.documentElement.style.setProperty('--chat-scale', String(safe));
}

function syncViewChrome() {
  const isWeb = activeMainView === 'web';
  if (!isWeb || studioOpen) hideTopWebToast();
  els.navGroup.hidden = studioOpen || !isWeb;
  els.btnToggleDrawer.hidden = studioOpen || isWeb;
  els.btnToggleDrawer.disabled = studioOpen || isWeb;

  els.btnRailWeb.classList.toggle('active', !studioOpen && isWeb);
  els.btnRailCode.classList.toggle('active', !studioOpen && !isWeb);
  els.btnRailSettings.classList.toggle('active', studioOpen);

  els.sessionSidebar.hidden = isWeb || sidebarCollapsed;
  if (els.btnSidebarExpand) {
    els.btnSidebarExpand.hidden = isWeb || studioOpen || !sidebarCollapsed;
  }
  els.codeWorkbenchEl.hidden = isWeb;
  els.webviewPlaceholder.hidden = !isWeb;
  els.inspectorDrawer.hidden = isWeb;
  if (!isWeb) {
    els.inspectorDrawer.classList.toggle('collapsed', !drawerOpen);
  }
  updateTopIslandVisibility();
  if (typeof renderTopSmartPill === 'function') {
    renderTopSmartPill();
  }
}

const topSmartState = {
  handoff: null, // { item, allItems, updatedAtMs, forView, source }
  clipboard: null, // { text, preview, hash, updatedAtMs }
  activeKind: '', // '' | 'handoff' | 'clipboard' | 'guided'
  unreadHandoff: false,
  guidedText: '',
  guidedTimer: null,
};

let topWebToastTimer = null;
function hideTopWebToast() {
  if (topWebToastTimer) {
    clearTimeout(topWebToastTimer);
    topWebToastTimer = null;
  }
  if (els.topWebToast) els.topWebToast.hidden = true;
}

window.addEventListener('vibe:toast', (ev) => {
  const detail = (ev && ev.detail) || {};
  const msg = String(detail.message || '').trim();
  const tone = detail.tone || 'ok';
  if (!msg || !els.topWebToast || !els.topWebToastMsg) return;
  if (activeMainView !== 'web' || studioOpen || isModalOpen()) return;
  hideTopWebToast();
  els.topWebToast.dataset.tone = tone;
  els.topWebToast.title = msg;
  els.topWebToastMsg.textContent = msg.length > 42 ? `${msg.slice(0, 40)}…` : msg;
  els.topWebToast.hidden = false;
  const ttl = tone === 'err' ? 4200 : tone === 'warn' ? 3600 : 2800;
  topWebToastTimer = setTimeout(() => {
    topWebToastTimer = null;
    if (els.topWebToast) els.topWebToast.hidden = true;
  }, ttl);
});

function clearTopSmartGuided() {
  if (topSmartState.guidedTimer) {
    clearTimeout(topSmartState.guidedTimer);
    topSmartState.guidedTimer = null;
  }
  topSmartState.guidedText = '';
}

function syncSingleHandoffTrigger() {
  if (!els.btnTopHandoffTrigger) return;
  const pillVisible = Boolean(els.topSmartPill && !els.topSmartPill.hidden);
  els.btnTopHandoffTrigger.hidden = studioOpen || pillVisible;
  if (els.webHandoffDot) {
    els.webHandoffDot.hidden = !topSmartState.unreadHandoff || pillVisible;
  }
}

function renderTopSmartPill() {
  if (!els.topSmartPill) return;
  let shouldShow = false;
  const kind = topSmartState.activeKind;

  if (!studioOpen && kind === 'guided') {
    shouldShow = true;
    els.topSmartPill.classList.add('is-guided');
    if (els.topSmartLabel) els.topSmartLabel.textContent = topSmartState.guidedText || '已完成';
    if (els.topSmartMain) els.topSmartMain.title = topSmartState.guidedText || '';
    if (els.topSmartMore) els.topSmartMore.hidden = true;
  } else if (!studioOpen && kind === 'handoff' && topSmartState.handoff && topSmartState.handoff.item) {
    const hState = topSmartState.handoff;
    if (hState.forView !== 'web' || activeMainView === 'web') {
      const it = hState.item;
      const aliasTag = it.alias ? `@${it.alias} ` : '';
      const isWeb = activeMainView === 'web';
      const isInternalExport = hState.source === 'internal-export';
      shouldShow = true;
      els.topSmartPill.classList.remove('is-guided');
      if (els.topSmartLabel) {
        els.topSmartLabel.textContent = isWeb
          ? `${aliasTag}${isInternalExport ? '刚导出交接单' : '新交接单'} · 复制文件`
          : `${aliasTag}新交接单 · 导入新会话`;
      }
      if (els.topSmartMain) {
        els.topSmartMain.title = isWeb
          ? `点击复制 ${it.filePath} 为系统文件，直接在下方输入框 Ctrl+V 贴成附件`
          : `点击从 ${it.filePath} 新开一条交接接力会话`;
      }
      if (els.topSmartMore) els.topSmartMore.hidden = false;
    }
  } else if (!studioOpen && kind === 'clipboard' && topSmartState.clipboard && topSmartState.clipboard.text) {
    const cb = topSmartState.clipboard;
    const isWeb = activeMainView === 'web';
    shouldShow = true;
    els.topSmartPill.classList.remove('is-guided');
    if (els.topSmartLabel) {
      els.topSmartLabel.textContent = isWeb
        ? '载入刚复制方案 →'
        : `刚复制内容 (${cb.text.length}字) · 粘贴到输入框`;
    }
    if (els.topSmartMain) {
      els.topSmartMain.title = isWeb
        ? '一键切到编码工作台并自动填入输入框聚焦'
        : `点击粘贴到编码工作台输入框（${cb.preview || ''}）`;
    }
    if (els.topSmartMore) els.topSmartMore.hidden = true;
  }

  els.topSmartPill.hidden = !shouldShow;
  syncSingleHandoffTrigger();
}

function showTopHandoffPill(item, allItems = [], { unreadDot = false, forView = 'both', source = 'external' } = {}) {
  if (!item) return;
  clearTopSmartGuided();
  topSmartState.clipboard = null;
  topSmartState.handoff = {
    item,
    allItems: Array.isArray(allItems) && allItems.length ? allItems : [item],
    updatedAtMs: Date.now(),
    forView: forView === 'web' ? 'web' : 'both',
    source: source === 'internal-export' ? 'internal-export' : 'external',
  };
  topSmartState.activeKind = 'handoff';
  if (unreadDot) topSmartState.unreadHandoff = true;
  renderTopSmartPill();
}

function showTopClipboardPill(cmd) {
  const txt = cmd && typeof cmd.text === 'string' ? cmd.text.trim() : '';
  if (!txt || txt === '[object Promise]') return;
  clearTopSmartGuided();
  topSmartState.clipboard = {
    text: txt,
    preview: cmd.preview || txt.replace(/\s+/g, ' ').slice(0, 80),
    hash: cmd.hash || '',
    updatedAtMs: Date.now(),
  };
  topSmartState.activeKind = 'clipboard';
  renderTopSmartPill();
}

function dismissTopSmartPill(markHandoffDismiss = true) {
  const prevKind = topSmartState.activeKind;
  clearTopSmartGuided();
  if (markHandoffDismiss && prevKind === 'handoff' && topSmartState.handoff && topSmartState.handoff.item) {
    const it = topSmartState.handoff.item;
    if (window.vibeShell.dismissWebHandoffBanner) {
      window.vibeShell.dismissWebHandoffBanner(it.filePath, it.mtimeMs).catch(() => {});
    }
  }
  if (prevKind === 'clipboard') {
    topSmartState.clipboard = null;
    if (topSmartState.handoff && topSmartState.handoff.item) {
      const allowRestore = topSmartState.handoff.forView !== 'web' || activeMainView === 'web';
      if (allowRestore) {
        topSmartState.activeKind = 'handoff';
        renderTopSmartPill();
        return;
      }
    }
  }
  if (prevKind === 'handoff' || prevKind === 'guided') {
    topSmartState.unreadHandoff = false;
  }
  topSmartState.activeKind = '';
  renderTopSmartPill();
}

async function copyHandoffFileWithGuide(item) {
  if (!item) return;
  const res = await window.vibeShell.copyHandoffFileToClipboard(item.filePath).catch(() => null);
  if (res && res.ok) {
    topSmartState.unreadHandoff = false;
    clearTopSmartGuided();
    topSmartState.activeKind = 'guided';
    topSmartState.guidedText = `✓ 已复制文件 · 输入框 Ctrl+V 粘贴附件`;
    renderTopSmartPill();
    showToast(`已复制 ${item.alias ? `@${item.alias} ` : ''}HANDOFF.md 文件 — 请点左侧新对话，在下方输入框 Ctrl+V 贴成附件并附一句「先读交接单汇报待办，等我指令」`);
    topSmartState.guidedTimer = setTimeout(() => {
      if (topSmartState.activeKind === 'guided') {
        topSmartState.activeKind = '';
        renderTopSmartPill();
      }
    }, 6000);
  } else {
    showToast((res && res.error) || '复制为文件失败，请点 ▾ 选「改复制交接单全文」', 'warn');
  }
}

async function copyHandoffTextWithGuide(item) {
  if (!item) return;
  const res = await window.vibeShell.copyHandoffTextToClipboard(item.filePath, item.alias || '').catch(() => null);
  if (res && res.ok) {
    topSmartState.unreadHandoff = false;
    clearTopSmartGuided();
    topSmartState.activeKind = 'guided';
    topSmartState.guidedText = `✓ 已复制全文 (${res.charCount || ''}字) · 输入框 Ctrl+V 发送`;
    renderTopSmartPill();
    showToast('已复制交接单全文 — 请点左侧新对话，在下方输入框按 Ctrl+V 发送即可');
    topSmartState.guidedTimer = setTimeout(() => {
      if (topSmartState.activeKind === 'guided') {
        topSmartState.activeKind = '';
        renderTopSmartPill();
      }
    }, 5500);
  } else {
    showToast((res && res.error) || '复制交接单失败', 'warn');
  }
}

async function executeHandoffMenuResult(menuRes) {
  if (!menuRes || !menuRes.ok) return;
  const { action, item, allItems } = menuRes;
  if (action === 'copy-file' && item) {
    await copyHandoffFileWithGuide(item);
  } else if (action === 'copy-text' && item) {
    await copyHandoffTextWithGuide(item);
  } else if (action === 'import-new' && item) {
    await switchMainView('code');
    if (await codeWorkbench.importHandoffByFile(item.filePath, false)) {
      dismissTopSmartPill(true);
    }
  } else if (action === 'import-current' && item) {
    await switchMainView('code');
    if (await codeWorkbench.importHandoffByFile(item.filePath, true)) {
      dismissTopSmartPill(true);
    }
  } else if (action === 'preview' && item) {
    const targetArg = item.filePath || item.workspaceRoot || '';
    const res = await window.vibeShell.readHandoff(targetArg).catch(() => null);
    if (!res || !res.ok) {
      showToast((res && res.error) || '读取交接单失败', 'warn');
      return;
    }
    const labelAlias = (res.status && res.status.alias) || item.alias || '';
    openModal({
      title: `交接单预览${labelAlias ? `：@${esc(labelAlias)}` : ''}`,
      wide: true,
      bodyHtml: `<pre class="sc-log-viewer mono" style="height:360px;">${esc(res.content || '')}</pre>`,
      footerHtml: `
        <button type="button" class="btn-ghost" id="topHfPrevOpen">打开交接单</button>
        <button type="button" class="btn-ghost" id="topHfPrevReveal">在文件夹中显示</button>
        <button type="button" class="btn-primary-sm" id="topHfPrevClose">关闭</button>
      `,
      onMount: () => {
        document.getElementById('topHfPrevOpen').addEventListener('click', async () => {
          const r = await window.vibeShell.openHandoffFile(targetArg);
          if (r && !r.ok) showToast(r.error || '打开失败', 'warn');
        });
        document.getElementById('topHfPrevReveal').addEventListener('click', async () => {
          const r = await window.vibeShell.revealHandoffFile(targetArg);
          if (r && !r.ok) showToast(r.error || '定位失败', 'warn');
        });
        document.getElementById('topHfPrevClose').addEventListener('click', closeModal);
      },
    });
  } else if (action === 'open-file' && item) {
    const r = await window.vibeShell.openHandoffFile(item.filePath || item.workspaceRoot || '').catch(() => null);
    if (r && !r.ok) showToast(r.error || '打开失败', 'warn');
  } else if (action === 'reveal-file' && item) {
    const r = await window.vibeShell.revealHandoffFile(item.filePath || item.workspaceRoot || '').catch(() => null);
    if (r && !r.ok) showToast(r.error || '定位目录失败', 'warn');
  } else if (action === 'write-snapshot' && menuRes.workspacePath) {
    const existing = await window.vibeShell.readHandoff(menuRes.workspacePath).catch(() => null);
    if (existing && existing.ok && existing.status && existing.status.exists) {
      const confirmed = await confirmDialog(
        '确认覆盖现有交接单？',
        `「@${menuRes.alias || ''}」已有 .agent-handoff/HANDOFF.md（更新于 ${existing.status.updatedAt || '--'}）。离线状态快照仅记录分支与近期工具流水，不含对话目标、白名单与验证命令；继续写入将先归档旧单至 history/ 再覆盖。如需保留完整上下文，建议在编码工作台点击 ↑ 或发送「更新交接单，写清白名单和验证命令」。`,
        true,
        '确认覆盖写入'
      );
      if (!confirmed) return;
    }
    const r = await window.vibeShell.writeHandoffSnapshot(menuRes.workspacePath).catch(() => null);
    if (r && r.ok) {
      showToast(`已为 @${menuRes.alias || ''} 写入离线交接单快照`);
    } else {
      showToast((r && r.error) || '写入离线快照失败', 'err');
    }
  } else if (action === 'copy-prompt') {
    await window.vibeShell.copyDiagnostics('读 AGENTS.md 和交接单，先汇报等我指令');
    showToast('已复制极简接棒口令：读 AGENTS.md 和交接单，先汇报等我指令');
  } else if (action === 'select-item' && item) {
    showTopHandoffPill(item, allItems || [item], { unreadDot: false });
  } else if (action === 'pick-file') {
    const picked = await window.vibeShell.pickHandoffFileForWeb().catch(() => null);
    if (picked && picked.ok && picked.item) {
      const existingAll = (topSmartState.handoff && topSmartState.handoff.allItems) || [];
      const merged = [picked.item, ...existingAll.filter((x) => x.filePath !== picked.item.filePath)];
      showTopHandoffPill(picked.item, merged, { unreadDot: false });
    }
  }
}

async function switchMainView(viewName) {
  const next = viewName === 'web' ? 'web' : 'code';
  if (studioOpen) await closeStudioCenter();
  if (next === 'web' && topSmartState.activeKind === 'clipboard') {
    topSmartState.clipboard = null;
    topSmartState.activeKind =
      topSmartState.handoff && topSmartState.handoff.item ? 'handoff' : '';
  }
  activeMainView = next;
  syncViewChrome();
  await window.vibeShell.setMainView(next);
}

async function openStudioCenter(page = 'general') {
  studioOpen = true;
  syncViewChrome();
  await window.vibeShell.setStudioMode(true);
  await settingsCenter.open(page, latestSnapshot);
}

async function closeStudioCenter() {
  studioOpen = false;
  settingsCenter.close();
  syncViewChrome();
  await window.vibeShell.setStudioMode(false);
  if (drawerOpen) {
    if (activeTab === 'review') renderSessionChangesDrawer();
    else if (activeTab === 'timeline') loadTimelineData();
  }
}

function switchTab(tabName) {
  activeTab = ['review', 'files', 'preview', 'timeline'].includes(tabName) ? tabName : 'review';
  document.querySelectorAll('.drawer-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${activeTab}`);
  });
  if (activeTab === 'review') renderSessionChangesDrawer();
  else if (activeTab === 'files') loadWorkspaceFileTree(false);
  else if (activeTab === 'preview') probeLocalPorts();
  else if (activeTab === 'timeline') loadTimelineData();
}

document.querySelectorAll('.drawer-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ================= M7.3 文件浏览 & 本地页面预览 =================
const expandedFileDirs = new Set();
const dirEntriesCache = new Map();
let fileTreeRootAlias = '';
let lastFileTreeWsSig = '';
let selectedFileRel = '';
let selectedFileWsAlias = '';
let currentPreviewFile = null;
let filePreviewMdMode = 'preview'; // 'preview' | 'source'
let fileFilterDebounce = null;
let filePreviewReqSeq = 0;
let fileTreeSearchReqSeq = 0;
let lastFileTreeFilterResults = [];
let hideDotFiles = false;
try {
  hideDotFiles = localStorage.getItem('vibe_fe_hide_dot') === '1';
} catch {
  hideDotFiles = false;
}
let currentFeTreePct = 38;
let currentPreviewUrl = '';
let currentPreviewFrameUrl = '';
const previewHistory = [];
let previewHistoryIdx = -1;
let previewLoadTimer = null;
const previewConsoleItems = [];
let previewConsoleOpen = false;

function makeDirKey(wsAlias, relDir = '') {
  return `${wsAlias || ''}::${relDir || ''}`;
}

function syncHiddenFilesButtonUi() {
  if (!els.btnToggleHiddenFiles) return;
  els.btnToggleHiddenFiles.classList.toggle('active', !hideDotFiles);
  els.btnToggleHiddenFiles.setAttribute('aria-pressed', String(!hideDotFiles));
  els.btnToggleHiddenFiles.title = hideDotFiles
    ? '当前隐藏 . 开头配置项（点击显示）'
    : '当前显示 . 开头配置项（点击隐藏）';
}
syncHiddenFilesButtonUi();

function getFileNodeIconSvg(isDir, isOpen, ext = '') {
  if (isDir) {
    if (isOpen) {
      return '<svg class="fe-ico dir-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3l1.3 1.4H13a1.2 1.2 0 0 1 1.2 1.2v1M1.8 6.5h11.8l-1 5.6A1.2 1.2 0 0 1 11.4 13H2.9a1.2 1.2 0 0 1-1.2-1.1z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    }
    return '<svg class="fe-ico dir-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3l1.3 1.4H13A1.2 1.2 0 0 1 14.2 5.6v6.2A1.2 1.2 0 0 1 13 13H3a1.2 1.2 0 0 1-1.2-1.2z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  }
  const e = String(ext || '').toLowerCase();
  if (/\.(png|jpe?g|webp|gif|svg|ico|bmp)$/.test(e)) {
    return '<svg class="fe-ico file-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.4" stroke="currentColor" stroke-width="1.15"/><circle cx="5.7" cy="6" r="1.1" fill="currentColor"/><path d="M3.2 11.6l3-3 2.1 2 2.2-2.4 2.3 3.4" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  if (/\.(js|mjs|cjs|ts|tsx|jsx|java|py|go|rs|c|cpp|h|cs|php|rb|vue|sql|sh|ps1)$/.test(e)) {
    return '<svg class="fe-ico file-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><path d="M3.5 2.2h6l3 3v8.6a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/><path d="M6.1 8L4.7 9.4l1.4 1.4M9.9 8l1.4 1.4-1.4 1.4M8.5 7.4l-1 4" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  return '<svg class="fe-ico file-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><path d="M3.5 2.2h6l3 3v8.6a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/><path d="M5.2 8.2h5.6M5.2 10.7h4" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>';
}

function escapeHtmlBasic(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightCodeLine(line, ext = '') {
  const escLine = escapeHtmlBasic(line);
  const e = String(ext || '').toLowerCase();
  if (!escLine) return '&nbsp;';
  const trimmed = escLine.trimStart();
  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('* ') ||
    trimmed.startsWith('&lt;!--') ||
    ((e === '.sql') && trimmed.startsWith('--')) ||
    ((e === '.py' || e === '.sh' || e === '.yml' || e === '.yaml' || e === '.ps1' || e === '.properties' || e === '.toml') && trimmed.startsWith('#'))
  ) {
    return `<span class="hl-com">${escLine}</span>`;
  }
  const tokens = [];
  let out = escLine.replace(/(&quot;[^&]*?&quot;|'[^']*?'|`[^`]*?`)/g, (m) => {
    const id = `\u0001S${tokens.length}\u0001`;
    tokens.push(`<span class="hl-str">${m}</span>`);
    return id;
  });
  out = out.replace(
    /\b(const|let|var|function|async|await|return|if|else|for|while|switch|case|break|continue|import|export|from|default|class|extends|implements|interface|package|public|private|protected|static|final|abstract|void|enum|boolean|int|long|double|float|String|type|readonly|new|try|catch|finally|throw|throws|this|super|def|elif|pass|with|as|in|not|and|or|true|false|null|undefined|None|True|False|SELECT|FROM|WHERE|INSERT|INTO|UPDATE|DELETE|CREATE|ALTER|DROP|TABLE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|ORDER|BY|HAVING|LIMIT|VALUES|SET|DISTINCT|UNION|NOT|NULL|AND|OR|AS)\b/g,
    '<span class="hl-kw">$1</span>'
  );
  out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="hl-num">$1</span>');
  tokens.forEach((html, idx) => {
    out = out.replace(`\u0001S${idx}\u0001`, html);
  });
  return out;
}

function toSafeFileSrc(absPath) {
  const norm = String(absPath || '').replace(/\\/g, '/');
  const encoded = encodeURI(norm).replace(/#/g, '%23').replace(/\?/g, '%3F');
  if (/^[A-Za-z]:\//.test(norm)) return `file:///${encoded}`;
  return encoded.startsWith('file://') ? encoded : `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
}

function formatBytesSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function renderFilePreviewPane({ preserveScrollTop = null } = {}) {
  if (!els.filePreviewPane) return;
  const f = currentPreviewFile;
  if (!f) {
    els.filePreviewPane.innerHTML =
      '<div class="fe-preview-empty"><div class="empty-hint">点击上方文件即可只读预览代码、Markdown 或图片，并一键 @ 引用到输入框</div></div>';
    return;
  }

  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const isExtraRef = Boolean(f.alias && sess && sess.workspace && f.alias !== sess.workspace);
  const shownPath = isExtraRef ? `@${f.alias}/${f.relPath}` : f.relPath;
  const atArg = isExtraRef ? `${f.alias}/${f.relPath}` : f.relPath;

  const mdToggleBtn = f.isMarkdown
    ? `<button type="button" class="btn-mini-ghost" id="btnFeToggleMd">${filePreviewMdMode === 'preview' ? '看源码' : '看预览'}</button>`
    : '';
  const htmlPreviewBtn = f.isHtml
    ? '<button type="button" class="btn-mini-ok" id="btnFeOpenPreview">预览页面 ↗</button>'
    : '';

  let bodyHtml = '';
  if (f.isImage) {
    bodyHtml = `<div class="fe-img-box fe-img-checker"><img src="${escapeHtmlBasic(toSafeFileSrc(f.absPath))}" alt="${escapeHtmlBasic(shownPath)}" /></div>`;
  } else if (f.isBinary) {
    bodyHtml = `<div class="empty-hint">二进制文件（${escapeHtmlBasic(formatBytesSize(f.size))}），暂不支持文本预览</div>`;
  } else if (f.isMarkdown && filePreviewMdMode === 'preview' && window.VibeCodeWorkbench && window.VibeCodeWorkbench.renderMarkdown) {
    const rendered = window.VibeCodeWorkbench.renderMarkdown(f.content || '');
    bodyHtml = `<div class="fe-md-wrap cw-md-body">${rendered.html || ''}</div>`;
  } else {
    const lines = String(f.content || '').replace(/\r\n/g, '\n').split('\n');
    const maxRenderLines = Math.min(lines.length, 2500);
    const rows = [];
    for (let i = 0; i < maxRenderLines; i += 1) {
      rows.push(
        `<div class="fe-code-row"><span class="fe-ln mono">${i + 1}</span><span class="fe-lc mono">${highlightCodeLine(lines[i], f.ext)}</span></div>`
      );
    }
    const truncNote = f.truncated || lines.length > maxRenderLines
      ? '<div class="fe-trunc-note">文件较大，仅展示前段内容预览</div>'
      : '';
    bodyHtml = `<div class="fe-code-wrap">${rows.join('')}${truncNote}</div>`;
  }

  els.filePreviewPane.innerHTML = `
    <div class="fe-preview-head">
      <div class="fe-preview-path mono" title="${escapeHtmlBasic(f.absPath || shownPath)}">${escapeHtmlBasic(shownPath)}</div>
      <div class="fe-preview-actions">
        <button type="button" class="btn-mini-ghost" id="btnFeInsertAt" title="插入 @引用 到输入框">@ 引用</button>
        <button type="button" class="btn-mini-ghost" id="btnFeCopyPath" title="复制完整路径">复制路径</button>
        <button type="button" class="btn-mini-ghost" id="btnFeRevealFile" title="在系统文件管理器中定位">定位</button>
        <button type="button" class="btn-mini-ghost" id="btnFeSysOpen" title="使用系统默认程序打开">打开</button>
        ${mdToggleBtn}
        ${htmlPreviewBtn}
      </div>
    </div>
    <div class="fe-preview-meta mono">${escapeHtmlBasic(formatBytesSize(f.size))}${f.truncated ? ' · 已截断前 256KB' : ''}</div>
    <div class="fe-preview-body">${bodyHtml}</div>
  `;

  if (Number.isFinite(preserveScrollTop) && preserveScrollTop > 0) {
    const bodyEl = els.filePreviewPane.querySelector('.fe-preview-body');
    if (bodyEl) bodyEl.scrollTop = preserveScrollTop;
  }

  const atBtn = document.getElementById('btnFeInsertAt');
  if (atBtn) {
    atBtn.addEventListener('click', () => {
      if (codeWorkbench && typeof codeWorkbench.insertAtReference === 'function') {
        codeWorkbench.insertAtReference(atArg);
        showToast(`已插入 @${atArg}`);
      }
    });
  }
  const cpBtn = document.getElementById('btnFeCopyPath');
  if (cpBtn) {
    cpBtn.addEventListener('click', async () => {
      await window.vibeShell.copyDiagnostics(f.absPath || shownPath);
      showToast('已复制文件路径');
    });
  }
  const revealBtn = document.getElementById('btnFeRevealFile');
  if (revealBtn) {
    revealBtn.addEventListener('click', async () => {
      const r = await window.vibeShell.openWorkspaceFile({
        workspaceAlias: f.alias || (sess && sess.workspace) || '',
        relPath: f.relPath,
        sessionId: (sess && sess.id) || '',
        reveal: true,
      }).catch(() => null);
      if (r && !r.ok) showToast(r.error || '定位失败', 'warn');
    });
  }
  const sysOpenBtn = document.getElementById('btnFeSysOpen');
  if (sysOpenBtn) {
    sysOpenBtn.addEventListener('click', async () => {
      const r = await window.vibeShell.openWorkspaceFile({
        workspaceAlias: f.alias || (sess && sess.workspace) || '',
        relPath: f.relPath,
        sessionId: (sess && sess.id) || '',
        reveal: false,
      }).catch(() => null);
      if (r && !r.ok) showToast(r.error || '打开失败', 'warn');
    });
  }
  const mdBtn = document.getElementById('btnFeToggleMd');
  if (mdBtn) {
    mdBtn.addEventListener('click', () => {
      filePreviewMdMode = filePreviewMdMode === 'preview' ? 'source' : 'preview';
      renderFilePreviewPane();
    });
  }
  const pvBtn = document.getElementById('btnFeOpenPreview');
  if (pvBtn) {
    pvBtn.addEventListener('click', async () => {
      const curSess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
      const res = await window.vibeShell.resolveLocalHtmlPreview({
        workspaceAlias: f.alias || (curSess && curSess.workspace) || '',
        relPath: f.relPath,
        sessionId: (curSess && curSess.id) || '',
      });
      if (res && res.ok && res.url) {
        switchTab('preview');
        loadLocalPreviewUrl(res.url);
      } else {
        showToast((res && res.error) || '无法启动本地 HTML 预览', 'warn');
      }
    });
  }
}

function syncSelectedFileNodeHighlight() {
  if (!els.fileTreeContainer) return;
  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const primaryAlias = (sess && sess.workspace) || '';
  els.fileTreeContainer.querySelectorAll('.fe-node.file').forEach((btn) => {
    const nodeWs = btn.dataset.wsAlias || primaryAlias;
    const nodeRel = btn.dataset.pureRel || btn.dataset.fileRel || '';
    const active = Boolean(selectedFileRel) && nodeWs === (selectedFileWsAlias || primaryAlias) && nodeRel === selectedFileRel;
    btn.classList.toggle('active', active);
  });
}

async function openWorkspaceFilePreview(rawPath, workspaceAliasOverride = '', { preserveScroll = false, silentNotFound = false } = {}) {
  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  if (!sess || !sess.workspace) return;

  let targetAlias = workspaceAliasOverride || sess.workspace;
  let cleanRel = String(rawPath || '').trim();
  const atMatch = cleanRel.match(/^@([\w\-\.\u4e00-\u9fff]+)[\\/](.+)$/);
  if (atMatch) {
    targetAlias = atMatch[1];
    cleanRel = atMatch[2];
  } else if (!workspaceAliasOverride && Array.isArray(sess.extraWorkspaces)) {
    for (const extra of sess.extraWorkspaces) {
      if (extra && extra !== sess.workspace && (cleanRel.startsWith(`${extra}/`) || cleanRel.startsWith(`${extra}\\`))) {
        targetAlias = extra;
        cleanRel = cleanRel.slice(extra.length + 1);
        break;
      }
    }
  }

  const prevScroll = preserveScroll && els.filePreviewPane
    ? (els.filePreviewPane.querySelector('.fe-preview-body')?.scrollTop || 0)
    : null;

  const reqSeq = ++filePreviewReqSeq;
  selectedFileRel = cleanRel;
  selectedFileWsAlias = targetAlias;
  // 仅同步高亮类，绝不重绘整棵 DOM 树，保住搜索结果列表与当前滚动位置
  syncSelectedFileNodeHighlight();

  const res = await window.vibeShell.readWorkspaceFilePreview({
    workspaceAlias: targetAlias,
    relPath: cleanRel,
    sessionId: sess.id,
  });
  if (reqSeq !== filePreviewReqSeq) return;
  if (res && res.ok) {
    selectedFileWsAlias = res.alias || targetAlias;
    selectedFileRel = res.relPath || cleanRel;
    syncSelectedFileNodeHighlight();
    currentPreviewFile = res;
    if (!preserveScroll) filePreviewMdMode = 'preview';
    renderFilePreviewPane({ preserveScrollTop: prevScroll });
  } else if (silentNotFound) {
    currentPreviewFile = null;
    selectedFileRel = '';
    selectedFileWsAlias = '';
    syncSelectedFileNodeHighlight();
    renderFilePreviewPane();
  } else {
    showToast((res && res.error) || '读取文件失败', 'warn');
  }
}

function bindFileTreeNodeEvents(sess, primaryAlias) {
  els.fileTreeContainer.querySelectorAll('.fe-node.dir').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetWs = btn.dataset.wsAlias || primaryAlias;
      const rel = btn.dataset.dirRel || '';
      const cacheKey = makeDirKey(targetWs, rel);
      if (expandedFileDirs.has(cacheKey)) {
        expandedFileDirs.delete(cacheKey);
        renderFileTreeNodes();
      } else {
        expandedFileDirs.add(cacheKey);
        if (!dirEntriesCache.has(cacheKey)) {
          const res = await window.vibeShell.listWorkspaceDir({
            workspaceAlias: targetWs,
            relDir: rel,
            sessionId: sess.id,
          });
          if (res && res.ok) dirEntriesCache.set(cacheKey, res.entries || []);
        }
        renderFileTreeNodes();
      }
    });
  });

  els.fileTreeContainer.querySelectorAll('.fe-node.file').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetWs = btn.dataset.wsAlias || primaryAlias;
      const pureRel = btn.dataset.pureRel || btn.dataset.fileRel || '';
      openWorkspaceFilePreview(pureRel, targetWs);
    });
  });
}

function renderFilteredFileList(files, sess) {
  if (!els.fileTreeContainer) return;
  const primaryAlias = (sess && sess.workspace) || '';
  const extraSet = new Set(Array.isArray(sess && sess.extraWorkspaces) ? sess.extraWorkspaces.filter((a) => a && a !== primaryAlias) : []);

  const parsedItems = (files || []).map((fp) => {
    let wsAlias = primaryAlias;
    let pureRel = fp;
    const slashIdx = fp.indexOf('/');
    if (slashIdx > 0) {
      const head = fp.slice(0, slashIdx);
      if (extraSet.has(head)) {
        wsAlias = head;
        pureRel = fp.slice(slashIdx + 1);
      }
    }
    const baseName = pureRel.split('/').pop() || pureRel;
    const dotIdx = baseName.lastIndexOf('.');
    const ext = dotIdx > 0 ? baseName.slice(dotIdx).toLowerCase() : '';
    const isHidden = pureRel.split('/').some((seg) => seg.startsWith('.'));
    return { raw: fp, wsAlias, pureRel, ext, isHidden };
  }).filter((item) => !hideDotFiles || !item.isHidden);

  if (!parsedItems.length) {
    els.fileTreeContainer.innerHTML = hideDotFiles && files && files.length
      ? '<div class="empty-hint">匹配文件均为 . 开头配置项，点击上方「.项」可显示</div>'
      : '<div class="empty-hint">未找到匹配文件</div>';
    return;
  }

  els.fileTreeContainer.innerHTML = parsedItems
    .map((it) => {
      const isSel = selectedFileRel === it.pureRel && (selectedFileWsAlias || primaryAlias) === it.wsAlias;
      return `
        <button type="button" class="fe-node file${isSel ? ' active' : ''}${it.isHidden ? ' is-hidden' : ''}" data-ws-alias="${escapeHtmlBasic(it.wsAlias)}" data-pure-rel="${escapeHtmlBasic(it.pureRel)}" data-file-rel="${escapeHtmlBasic(it.raw)}" title="${escapeHtmlBasic(it.raw)}">
          ${getFileNodeIconSvg(false, false, it.ext)}
          <span class="fe-name mono">${escapeHtmlBasic(it.raw)}</span>
        </button>`;
    })
    .join('');

  els.fileTreeContainer.querySelectorAll('.fe-node.file').forEach((btn) => {
    btn.addEventListener('click', () => {
      openWorkspaceFilePreview(btn.dataset.pureRel || btn.dataset.fileRel, btn.dataset.wsAlias || primaryAlias);
    });
  });
}

function renderFileTreeNodes() {
  if (!els.fileTreeContainer) return;
  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const wsAlias = (sess && sess.workspace) || '';
  if (!wsAlias) {
    els.fileTreeContainer.innerHTML = '<div class="empty-hint">请先在左下角选择本地项目文件夹</div>';
    return;
  }

  const rootKey = makeDirKey(wsAlias, '');
  const rootEntries = dirEntriesCache.get(rootKey) || [];
  const extraAliases = Array.isArray(sess.extraWorkspaces)
    ? sess.extraWorkspaces.filter((a) => a && a !== wsAlias)
    : [];

  if (rootEntries.length === 0 && extraAliases.length === 0) {
    els.fileTreeContainer.innerHTML = '<div class="empty-hint">目录为空或暂无可浏览文件</div>';
    return;
  }

  const rows = [];
  const walk = (targetAlias, relDir, depth) => {
    const list = dirEntriesCache.get(makeDirKey(targetAlias, relDir)) || [];
    for (const ent of list) {
      const isHidden = Boolean(ent.isHidden || (ent.name && ent.name.startsWith('.')));
      if (hideDotFiles && isHidden) continue;
      if (ent.isDir) {
        const dirKey = makeDirKey(targetAlias, ent.relPath);
        const isOpen = expandedFileDirs.has(dirKey);
        rows.push(`
          <button type="button" class="fe-node dir${isOpen ? ' open' : ''}${isHidden ? ' is-hidden' : ''}" data-ws-alias="${escapeHtmlBasic(targetAlias)}" data-dir-rel="${escapeHtmlBasic(ent.relPath)}" style="padding-left:${8 + depth * 13}px">
            <span class="fe-caret">${isOpen ? '▾' : '▸'}</span>
            ${getFileNodeIconSvg(true, isOpen)}
            <span class="fe-name">${escapeHtmlBasic(ent.name)}</span>
          </button>
        `);
        if (isOpen) {
          walk(targetAlias, ent.relPath, depth + 1);
        }
      } else {
        const isSel = selectedFileRel === ent.relPath && (selectedFileWsAlias || wsAlias) === targetAlias;
        const dataRelAttr = targetAlias === wsAlias ? ent.relPath : `@${targetAlias}/${ent.relPath}`;
        rows.push(`
          <button type="button" class="fe-node file${isSel ? ' active' : ''}${isHidden ? ' is-hidden' : ''}" data-ws-alias="${escapeHtmlBasic(targetAlias)}" data-pure-rel="${escapeHtmlBasic(ent.relPath)}" data-file-rel="${escapeHtmlBasic(dataRelAttr)}" style="padding-left:${8 + depth * 13 + 13}px" title="${escapeHtmlBasic(dataRelAttr)}">
            ${getFileNodeIconSvg(false, false, ent.ext)}
            <span class="fe-name mono">${escapeHtmlBasic(ent.name)}</span>
          </button>
        `);
      }
    }
  };
  walk(wsAlias, '', 0);

  if (rows.length === 0 && rootEntries.length > 0 && hideDotFiles) {
    rows.push('<div class="empty-hint" style="padding: 8px 12px;">当前目录仅含 . 开头配置项，点击上方「.项」可显示</div>');
  }

  // 已挂载参考目录：追加在主项目树下方按折叠根展示
  if (extraAliases.length > 0) {
    rows.push('<div class="fe-section-head">参考目录</div>');
    for (const extra of extraAliases) {
      const extraRootKey = makeDirKey(extra, '');
      const isOpen = expandedFileDirs.has(extraRootKey);
      const extraMeta = latestSnapshot && Array.isArray(latestSnapshot.workspaceRows)
        ? latestSnapshot.workspaceRows.find((r) => r && r.alias === extra)
        : null;
      const extraLabel = extraMeta ? `@${extra} (${getFolderDisplayName(extraMeta)})` : `@${extra}`;
      rows.push(`
        <button type="button" class="fe-node dir ref-root${isOpen ? ' open' : ''}" data-ws-alias="${escapeHtmlBasic(extra)}" data-dir-rel="" style="padding-left:8px" title="${escapeHtmlBasic((extraMeta && extraMeta.path) || extraLabel)}">
          <span class="fe-caret">${isOpen ? '▾' : '▸'}</span>
          ${getFileNodeIconSvg(true, isOpen)}
          <span class="fe-name">${escapeHtmlBasic(extraLabel)}</span>
        </button>
      `);
      if (isOpen) {
        walk(extra, '', 1);
      }
    }
  }

  els.fileTreeContainer.innerHTML = rows.join('');
  bindFileTreeNodeEvents(sess, wsAlias);
}

async function refreshFilesAndPreviewAfterMutation(reloadPreview = true) {
  dirEntriesCache.clear();
  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  if (sess && sess.workspace && drawerOpen && activeTab === 'files') {
    const q = (els.fileTreeFilter && els.fileTreeFilter.value ? els.fileTreeFilter.value : '').trim();
    if (q) {
      await loadWorkspaceFileTree(false);
    } else {
      const validKeys = [makeDirKey(sess.workspace, '')];
      for (const key of expandedFileDirs) {
        const sep = key.indexOf('::');
        if (sep >= 0) validKeys.push(key);
      }
      await Promise.all(
        validKeys.map(async (key) => {
          const sep = key.indexOf('::');
          const wsAlias = key.slice(0, sep);
          const relDir = key.slice(sep + 2);
          const res = await window.vibeShell.listWorkspaceDir({
            workspaceAlias: wsAlias,
            relDir,
            sessionId: sess.id,
          }).catch(() => null);
          if (res && res.ok) dirEntriesCache.set(key, res.entries || []);
        })
      );
      renderFileTreeNodes();
    }
  }
  if (reloadPreview && currentPreviewFile && sess && sess.workspace) {
    await openWorkspaceFilePreview(
      currentPreviewFile.relPath,
      currentPreviewFile.alias || sess.workspace,
      { preserveScroll: true, silentNotFound: true }
    );
  }
}

async function loadWorkspaceFileTree(forceRefresh = false) {
  if (!els.fileTreeContainer) return;
  const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const wsAlias = (sess && sess.workspace) || '';
  if (!wsAlias) {
    els.fileTreeContainer.innerHTML = '<div class="empty-hint">请先在左下角选择本地项目文件夹</div>';
    renderFilePreviewPane();
    return;
  }

  const q = (els.fileTreeFilter && els.fileTreeFilter.value ? els.fileTreeFilter.value : '').trim();
  if (q) {
    const sSeq = ++fileTreeSearchReqSeq;
    const searchRes = await window.vibeShell.listWorkspaceFiles({ sessionId: sess.id, q }).catch(() => null);
    if (sSeq !== fileTreeSearchReqSeq) return;
    const latestQ = (els.fileTreeFilter && els.fileTreeFilter.value ? els.fileTreeFilter.value : '').trim();
    if (latestQ !== q) return;
    const files = (searchRes && searchRes.ok && Array.isArray(searchRes.files)) ? searchRes.files : [];
    lastFileTreeFilterResults = files;
    renderFilteredFileList(files, sess);
    return;
  }

  lastFileTreeFilterResults = [];
  if (forceRefresh || fileTreeRootAlias !== wsAlias) {
    dirEntriesCache.clear();
    if (fileTreeRootAlias !== wsAlias) {
      expandedFileDirs.clear();
      selectedFileRel = '';
      selectedFileWsAlias = '';
      currentPreviewFile = null;
    }
    fileTreeRootAlias = wsAlias;
  }

  const rootKey = makeDirKey(wsAlias, '');
  if (!dirEntriesCache.has(rootKey)) {
    const res = await window.vibeShell.listWorkspaceDir({
      workspaceAlias: wsAlias,
      relDir: '',
      sessionId: sess.id,
    });
    if (res && res.ok) {
      dirEntriesCache.set(rootKey, res.entries || []);
    } else {
      els.fileTreeContainer.innerHTML = `<div class="empty-hint">${escapeHtmlBasic((res && res.error) || '加载目录失败')}</div>`;
      return;
    }
  }
  renderFileTreeNodes();
  if (!currentPreviewFile || (els.filePreviewPane && !els.filePreviewPane.querySelector('.fe-preview-head'))) {
    renderFilePreviewPane();
  }
}

function updatePreviewNavButtons() {
  if (els.btnPvBack) els.btnPvBack.disabled = previewHistoryIdx <= 0;
  if (els.btnPvForward) els.btnPvForward.disabled = previewHistoryIdx < 0 || previewHistoryIdx >= previewHistory.length - 1;
}

/** 页面控制台：仅渲染来自预览 iframe 的 __vibe_console 消息（统一用 textContent，杜绝注入） */
function renderPreviewConsole() {
  if (!els.pvConsoleBody) return;
  const errCount = previewConsoleItems.filter((i) => i.level === 'error').length;
  if (els.pvConsoleCount) {
    els.pvConsoleCount.hidden = previewConsoleItems.length === 0;
    els.pvConsoleCount.textContent = String(previewConsoleItems.length);
    els.pvConsoleCount.dataset.tone = errCount > 0 ? 'err' : '';
  }
  if (els.btnPvConsoleToggle) els.btnPvConsoleToggle.setAttribute('aria-expanded', String(previewConsoleOpen));
  if (els.btnPvConsoleClear) els.btnPvConsoleClear.disabled = previewConsoleItems.length === 0;
  if (els.pvConsole) els.pvConsole.classList.toggle('open', previewConsoleOpen);
  els.pvConsoleBody.hidden = !previewConsoleOpen;
  if (!previewConsoleOpen) return;
  els.pvConsoleBody.textContent = '';
  if (previewConsoleItems.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pv-console-empty';
    empty.textContent = '暂无输出';
    els.pvConsoleBody.appendChild(empty);
    return;
  }
  for (const it of previewConsoleItems) {
    const row = document.createElement('div');
    row.className = `pv-console-row ${it.level}`;
    const tag = document.createElement('span');
    tag.className = 'pv-console-tag';
    tag.textContent = it.level === 'error' ? '错误' : it.level === 'warn' ? '警告' : it.level === 'info' ? '信息' : '日志';
    const txt = document.createElement('span');
    txt.className = 'pv-console-text mono';
    txt.textContent = it.text;
    row.appendChild(tag);
    row.appendChild(txt);
    if ((it.level === 'error' || it.level === 'warn') && codeWorkbench && typeof codeWorkbench.insertPromptText === 'function') {
      const fixBtn = document.createElement('button');
      fixBtn.type = 'button';
      fixBtn.className = 'pv-console-fix-btn';
      fixBtn.textContent = '发给 AI';
      fixBtn.title = '将该报错内容填入输入框，让 AI 协助修复';
      fixBtn.addEventListener('click', () => {
        const levelLabel = it.level === 'error' ? '错误' : '警告';
        const pageLabel = currentPreviewUrl || '当前预览页面';
        codeWorkbench.insertPromptText(
          `本地预览页面（${pageLabel}）控制台出现${levelLabel}：\n\`\`\`\n${it.text}\n\`\`\`\n请帮我定位并修复该问题。`
        );
        showToast('已将控制台信息填入输入框');
      });
      row.appendChild(fixBtn);
    }
    els.pvConsoleBody.appendChild(row);
  }
  els.pvConsoleBody.scrollTop = els.pvConsoleBody.scrollHeight;
}

function handlePreviewConsoleMessage(ev) {
  const frame = els.localPreviewFrame;
  if (!frame || ev.source !== frame.contentWindow) return;
  const d = ev.data;
  if (!d || d.type !== '__vibe_console') return;
  const level = ['log', 'info', 'warn', 'error'].includes(d.level) ? d.level : 'log';
  previewConsoleItems.push({ level, text: String(d.text || '').slice(0, 2000) });
  if (previewConsoleItems.length > 200) previewConsoleItems.splice(0, previewConsoleItems.length - 200);
  if (level === 'error' && !previewConsoleOpen) previewConsoleOpen = true; // 出现错误自动展开
  renderPreviewConsole();
}

function setPreviewStatus(text, tone = '') {
  if (!els.pvStatus) return;
  els.pvStatus.hidden = !text;
  els.pvStatus.textContent = text || '';
  els.pvStatus.dataset.tone = tone;
}

/** 载入预览 URL：先显示加载中；iframe 无 load 回调（服务未启动 / 拒绝连接）时给出中文提示 */
function navigatePreviewFrame(url, { force = false } = {}) {
  const frame = els.localPreviewFrame;
  if (!frame) return;
  previewConsoleItems.length = 0;
  renderPreviewConsole();
  if (previewLoadTimer) clearTimeout(previewLoadTimer);
  setPreviewStatus('加载中…', 'loading');
  previewLoadTimer = setTimeout(() => {
    setPreviewStatus('页面长时间无响应：请确认本地服务已启动、端口正确（可点「探测端口」）', 'warn');
  }, 8000);
  if (force || frame.src === url) {
    // 同 URL（含仅 #hash 不同）直接赋值不会触发真实重载：先清空再赋值
    frame.src = 'about:blank';
    setTimeout(() => {
      frame.src = url;
    }, 30);
  } else {
    frame.src = url;
  }
}

async function loadLocalPreviewUrl(rawUrl, { pushHistory = true } = {}) {
  const checked = await window.vibeShell.validatePreviewUrl(rawUrl).catch(() => null);
  if (!checked || !checked.ok) {
    showToast((checked && checked.error) || '仅允许 localhost / 127.0.0.1 本地预览', 'warn');
    return;
  }
  currentPreviewUrl = checked.url;
  if (pushHistory && previewHistory[previewHistoryIdx] !== currentPreviewUrl) {
    previewHistory.splice(previewHistoryIdx + 1);
    previewHistory.push(currentPreviewUrl);
    previewHistoryIdx = previewHistory.length - 1;
  }
  updatePreviewNavButtons();
  if (els.pvUrlInput) els.pvUrlInput.value = currentPreviewUrl;
  if (els.pvEmptyHint) els.pvEmptyHint.hidden = true;
  if (els.pvFrameWrap) els.pvFrameWrap.hidden = false;
  // 外部 localhost 开发服务器经本地回环代理加载，以便捕获页面控制台；代理失败时直接加载原地址
  currentPreviewFrameUrl = currentPreviewUrl;
  try {
    const px = await window.vibeShell.getPreviewProxyUrl(currentPreviewUrl);
    if (px && px.ok && px.url) currentPreviewFrameUrl = px.url;
  } catch {
    // 代理不可用时降级直连
  }
  navigatePreviewFrame(currentPreviewFrameUrl);
}

async function probeLocalPorts() {
  if (!els.pvPortsRow) return;
  const res = await window.vibeShell.probePreviewPorts().catch(() => null);
  const ports = (res && res.ok && Array.isArray(res.ports)) ? res.ports : [];
  if (!ports.length) {
    els.pvPortsRow.innerHTML = '<span class="pv-port-empty">未检出常用开发端口（可直接输入地址或在文件树打开 .html）</span>';
    return;
  }
  els.pvPortsRow.innerHTML = ports
    .map((p) => `<button type="button" class="pv-port-chip mono" data-pv-url="${escapeHtmlBasic(p.url)}">:${p.port}</button>`)
    .join('');
  els.pvPortsRow.querySelectorAll('.pv-port-chip').forEach((btn) => {
    btn.addEventListener('click', () => loadLocalPreviewUrl(btn.dataset.pvUrl));
  });
}

// ================= 历史备份渲染（自动锁定当前会话项目） =================
async function loadTimelineData() {
  const reqSeq = ++timelineReqSeq;
  if (els.cpDiffCard) els.cpDiffCard.hidden = true;
  try {
    const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
    const targetWs = (sess && sess.workspace) || '';
    const data = await window.vibeShell.listCheckpoints();
    if (reqSeq !== timelineReqSeq) return;
    const gitWs = Array.isArray(data.git_workspaces) ? data.git_workspaces : [];

    let resolvedMeta = currentSessionWsMeta;
    if (!resolvedMeta && targetWs && latestSnapshot && Array.isArray(latestSnapshot.workspaceRows)) {
      resolvedMeta = latestSnapshot.workspaceRows.find((r) => r && r.alias === targetWs) || null;
    }
    const displayName = resolvedMeta ? getFolderDisplayName(resolvedMeta) : targetWs;
    const isGit = Boolean(targetWs && gitWs.includes(targetWs));

    if (els.cpCurrentWsLabel) {
      els.cpCurrentWsLabel.textContent = displayName || '未绑定项目';
    }
    if (els.cpCurrentWsDesc) {
      if (!targetWs) {
        els.cpCurrentWsDesc.textContent = '请先在输入栏左下角选择一个本地项目文件夹。';
      } else if (!isGit) {
        els.cpCurrentWsDesc.textContent = `项目「${displayName}」未初始化 Git，暂不支持历史备份还原。`;
      } else {
        els.cpCurrentWsDesc.textContent = '不改动 Git 提交历史，还原前会自动留存当前改动。';
      }
    }
    if (els.btnCreateCheckpoint) {
      els.btnCreateCheckpoint.disabled = !isGit;
    }

    els.checkpointList.textContent = '';
    const ckMap = data.checkpoints || {};
    const list = (targetWs && Array.isArray(ckMap[targetWs]) ? ckMap[targetWs] : []).slice().reverse();

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = targetWs
        ? '当前项目暂无历史备份。大改前可先点「创建备份」，或在确认修改时点「先备份再改」。'
        : '绑定本地项目文件夹后即可查看或创建历史备份。';
      els.checkpointList.appendChild(empty);
      if (pendingTimelineScrollReset) {
        pendingTimelineScrollReset = false;
        const tp = document.getElementById('panel-timeline');
        if (tp) tp.scrollTop = 0;
      }
      return;
    }

    for (const ck of list) {
      const item = document.createElement('div');
      item.className = `ws-item${selectedDiffCheckpointId === ck.id ? ' is-comparing' : ''}`;
      item.dataset.ckId = ck.id;
      const info = document.createElement('div');
      info.className = 'ws-info';
      const nm = document.createElement('div');
      nm.className = 'ws-name mono';
      nm.textContent = ck.message || ck.id;
      const pt = document.createElement('div');
      pt.className = 'ws-path';
      pt.textContent = `${ck.time || ''} · ${ck.id}`;
      info.appendChild(nm);
      info.appendChild(pt);

      const ops = document.createElement('div');
      ops.className = 'ws-ops';

      const diffBtn = document.createElement('button');
      diffBtn.type = 'button';
      diffBtn.className = 'btn-mini-ghost';
      diffBtn.textContent = '对比';
      diffBtn.addEventListener('click', async () => {
        try {
          const d = await window.vibeShell.diffCheckpoint(targetWs, ck.id);
          selectedDiffCheckpointId = ck.id;
          els.checkpointList.querySelectorAll('.ws-item').forEach((elItem) => {
            elItem.classList.toggle('is-comparing', elItem.dataset.ckId === ck.id);
          });
          els.cpDiffCard.hidden = false;
          els.cpDiffTitle.textContent = `${displayName} · 差异对比`;
          els.cpDiffStat.textContent = d.stat || '（与当前目录无差异）';
          els.cpDiffViewer.textContent = '';
          const lines = (d.parsed && d.parsed.lines) || [];
          for (const ln of lines) {
            const row = document.createElement('div');
            row.className = `diff-line ${ln.type}`;
            row.textContent = ln.text;
            els.cpDiffViewer.appendChild(row);
          }
          els.cpDiffCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (err) {
          showToast(err.message || '读取备份对比失败', 'warn');
        }
      });

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn-mini-ok';
      restoreBtn.textContent = '还原';
      restoreBtn.addEventListener('click', async () => {
        const ok = await confirmDialog(
          '还原项目备份',
          `确定将「${displayName}」还原到备份「${ck.message || ck.id}」吗？（还原前会自动备份当前改动）`,
          true,
          '确认还原'
        );
        if (!ok) return;
        try {
          const r = await window.vibeShell.restoreCheckpoint(targetWs, ck.id);
          showToast(`已还原至备份 ${ck.id}${r.backup ? `（原状态已另存为 ${r.backup}）` : ''}`);
          selectedDiffCheckpointId = '';
          await Promise.all([loadTimelineData(), refreshFilesAndPreviewAfterMutation(true)]);
        } catch (err) {
          showToast(err.message || '还原失败', 'warn');
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-mini-danger';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        const ok = await confirmDialog(
          '删除项目备份',
          `确定永久删除「${displayName}」的备份「${ck.message || ck.id}」吗？`,
          true,
          '确认删除'
        );
        if (!ok) return;
        await window.vibeShell.deleteCheckpoint(targetWs, ck.id);
        if (selectedDiffCheckpointId === ck.id) selectedDiffCheckpointId = '';
        await loadTimelineData();
        showToast('已删除备份');
      });

      ops.appendChild(diffBtn);
      ops.appendChild(restoreBtn);
      ops.appendChild(delBtn);
      item.appendChild(info);
      item.appendChild(ops);
      els.checkpointList.appendChild(item);
    }
    if (pendingTimelineScrollReset) {
      pendingTimelineScrollReset = false;
      const tp = document.getElementById('panel-timeline');
      if (tp) tp.scrollTop = 0;
    }
  } catch (err) {
    if (reqSeq !== timelineReqSeq || !els.checkpointList) return;
    els.checkpointList.textContent = '';
    const errBox = document.createElement('div');
    errBox.className = 'tl-error-box';
    const msg = document.createElement('div');
    msg.className = 'empty-hint';
    msg.textContent = `读取备份记录失败：${(err && err.message) || '本地工具服务未就绪'}`;
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn-mini-ghost';
    retryBtn.textContent = '重新加载';
    retryBtn.addEventListener('click', loadTimelineData);
    errBox.appendChild(msg);
    errBox.appendChild(retryBtn);
    els.checkpointList.appendChild(errBox);
  }
}

// ================= 全局状态同步 =================
function renderState(snapshot) {
  if (!snapshot) return;
  latestSnapshot = snapshot;

  const prefs = snapshot.desktopPrefs || {};
  applyAppThemeToShell(prefs.appTheme || 'dark');
  applyChatScaleToShell(prefs.geminiScale);

  if (snapshot.activeMainView === 'web' || snapshot.activeMainView === 'code') {
    activeMainView = snapshot.activeMainView;
  }
  if (typeof snapshot.sidebarCollapsed === 'boolean') {
    sidebarCollapsed = snapshot.sidebarCollapsed;
  }

  drawerOpen = Boolean(snapshot.drawerOpen);
  if (!isResizingDrawer && Number.isFinite(snapshot.preferredDrawerWidth) && snapshot.preferredDrawerWidth >= 320) {
    currentDrawerWidth = snapshot.preferredDrawerWidth;
    document.documentElement.style.setProperty('--drawer-width', `${currentDrawerWidth}px`);
  }
  els.btnToggleDrawer.classList.toggle('active', drawerOpen);

  if (typeof snapshot.studioCenterOpen === 'boolean' && snapshot.studioCenterOpen !== studioOpen) {
    studioOpen = snapshot.studioCenterOpen;
    if (studioOpen) settingsCenter.open(settingsCenter.getActivePage(), snapshot);
    else settingsCenter.close();
  }
  syncViewChrome();

  els.loadingBar.classList.toggle('active', Boolean(snapshot.isLoading));
  els.btnBack.disabled = !snapshot.canGoBack;
  els.btnForward.disabled = !snapshot.canGoForward;
  if (els.wvLoadingState && els.wvErrorState) {
    const err = snapshot.loadError;
    if (err && err.errorCode) {
      els.wvLoadingState.hidden = true;
      els.wvErrorState.hidden = false;
      if (els.wvErrorDetail) {
        els.wvErrorDetail.textContent = `连接失败（${err.errorDescription || '网络错误'} · ${err.errorCode}）。若需要代理访问 Google，请先配置或开启本机代理后点击重新加载。`;
      }
    } else {
      els.wvLoadingState.hidden = false;
      els.wvErrorState.hidden = true;
    }
  }

  const nextWorkspaceSig = `${snapshot.primaryWorkspace || ''}|${(snapshot.mountedWorkspaces || []).join(',')}|${snapshot.primaryGitBranch || ''}`;
  if (nextWorkspaceSig !== lastWorkspaceSig) {
    const hadPrevious = lastWorkspaceSig !== '';
    lastWorkspaceSig = nextWorkspaceSig;
    if (hadPrevious && drawerOpen && activeTab === 'timeline') {
      loadTimelineData();
    }
  }

  if (els.railDirtyDot) els.railDirtyDot.hidden = !snapshot.mcpDirty;

  // MCP 状态平时静默，仅启动中/异常/待重启时温和提醒
  const bs = snapshot.backendStatus || {};
  const needShowMcp = bs.state === 'error' || !bs.proxyRunning || Boolean(snapshot.mcpDirty);
  if (els.pillMcp && els.topMcpSep) {
    els.pillMcp.hidden = !needShowMcp;
    els.topMcpSep.hidden = !needShowMcp;
    if (bs.state === 'error') {
      els.topMcpDot.className = 'mcp-dot err';
      els.topMcpText.textContent = '工具服务异常';
    } else if (snapshot.mcpDirty) {
      els.topMcpDot.className = 'mcp-dot loading';
      els.topMcpText.textContent = '扩展待重启';
    } else {
      els.topMcpDot.className = 'mcp-dot loading';
      els.topMcpText.textContent = '工具启动中';
    }
  }

  const es = snapshot.engineStatus || {};
  const needSetup = !(es.secretStatus && es.secretStatus.hasGeminiApiKey);
  if (els.railSetupDot) els.railSetupDot.hidden = !needSetup || Boolean(snapshot.mcpDirty);

  const zone = snapshot.isolation?.zone || 'blank';
  const hasLogin = Boolean(snapshot.authStatus && snapshot.authStatus.hasLoginSession);
  const showAuthGuard = activeMainView === 'web' && !studioOpen && Boolean(snapshot.isAuthBlockedOrSignin && !hasLogin);
  els.zonePill.hidden = showAuthGuard || activeMainView !== 'web' || studioOpen || zone !== 'auth-isolated';

  const official = snapshot.officialBrowser || {};
  if (official.found) {
    const shortName = official.name.includes('Chrome') ? 'Chrome' : 'Edge';
    els.btnGuardChromeAuth.textContent = `用官方 ${shortName} 安全登录`;
    els.btnGuardChromeAuth.disabled = false;
  } else {
    els.btnGuardChromeAuth.disabled = true;
  }
  els.authGuardBanner.hidden = !showAuthGuard;

  if (els.scSideCreditVer && snapshot.appVersion) {
    els.scSideCreditVer.textContent = `Gemini-VibeStudio · v${snapshot.appVersion}`;
  } else if (els.scSideCredit && snapshot.appVersion) {
    els.scSideCredit.textContent = `Gemini-VibeStudio · v${snapshot.appVersion}`;
  }
  updateTopIslandVisibility();

  codeWorkbench.syncFromMainSnapshot(snapshot);
  updateTopHudFromSession(currentActiveSession || (codeWorkbench.getActiveSession && codeWorkbench.getActiveSession()), currentSessionWsMeta);
  settingsCenter.setSnapshot(snapshot);
}

async function toggleDrawer() {
  if (studioOpen || activeMainView === 'web') return;
  const nextOpen = !drawerOpen;
  drawerOpen = nextOpen;
  if (!nextOpen) focusedToolId = '';
  els.inspectorDrawer.classList.toggle('collapsed', !nextOpen);
  els.btnToggleDrawer.classList.toggle('active', nextOpen);
  if (nextOpen) {
    if (activeTab === 'review') renderSessionChangesDrawer();
    else if (activeTab === 'files') loadWorkspaceFileTree(false);
    else if (activeTab === 'preview') probeLocalPorts();
    else if (activeTab === 'timeline') loadTimelineData();
  }
  await window.vibeShell.setDrawerWidth(nextOpen ? currentDrawerWidth : COLLAPSED_WIDTH);
}

// ================= 事件绑定 =================
async function toggleSidebarCollapsed() {
  if (activeMainView !== 'code' || studioOpen) return;
  sidebarCollapsed = !sidebarCollapsed;
  syncViewChrome();
  await window.vibeShell.setSidebarCollapsed(sidebarCollapsed);
}

if (els.btnSidebarCollapse) els.btnSidebarCollapse.addEventListener('click', toggleSidebarCollapsed);
if (els.btnSidebarExpand) els.btnSidebarExpand.addEventListener('click', toggleSidebarCollapsed);

els.btnHome.addEventListener('click', () => {
  if (studioOpen) closeStudioCenter();
  else if (activeMainView === 'web') window.vibeShell.goHome();
  else switchMainView('web');
});
els.btnRailCode.addEventListener('click', () => switchMainView('code'));
els.btnRailWeb.addEventListener('click', () => switchMainView('web'));
els.btnRailSettings.addEventListener('click', () => {
  if (studioOpen) {
    closeStudioCenter();
    return;
  }
  let targetPage = settingsCenter.getActivePage();
  if (!userOpenedStudioOnce) {
    userOpenedStudioOnce = true;
    const es = latestSnapshot && latestSnapshot.engineStatus;
    const hasKey = Boolean(es && es.secretStatus && es.secretStatus.hasGeminiApiKey);
    if (latestSnapshot && latestSnapshot.mcpDirty) targetPage = 'extensions';
    else if (!hasKey) targetPage = 'models';
  }
  openStudioCenter(targetPage);
});

els.btnBack.addEventListener('click', () => window.vibeShell.goBack());
els.btnForward.addEventListener('click', () => window.vibeShell.goForward());
els.btnReload.addEventListener('click', () => window.vibeShell.reload());
els.btnWebHome.addEventListener('click', () => window.vibeShell.goHome());
els.btnToggleDrawer.addEventListener('click', toggleDrawer);
els.btnCloseRightDrawer.addEventListener('click', () => {
  if (drawerOpen) toggleDrawer();
});
els.btnCmdPalette.addEventListener('click', () => window.vibeShell.openCommandPalette());
els.btnThemeToggle.addEventListener('click', async () => {
  const nextTheme = currentAppTheme === 'light' ? 'dark' : 'light';
  const updated = await window.vibeShell.updateDesktopPrefs({ appTheme: nextTheme });
  applyAppThemeToShell((updated && updated.appTheme) || nextTheme);
  showToast(
    nextTheme === 'light'
      ? '已切换为浅色主题'
      : '已切换为深色主题'
  );
});
els.btnMin.addEventListener('click', () => window.vibeShell.minimize());
els.btnMax.addEventListener('click', () => window.vibeShell.toggleMaximize());
els.btnClose.addEventListener('click', () => window.vibeShell.close());

if (els.pillMcp) {
  els.pillMcp.addEventListener('click', () => openStudioCenter('extensions'));
}

if (els.topSmartMain) {
  els.topSmartMain.addEventListener('click', async () => {
    const kind = topSmartState.activeKind;
    if (kind === 'handoff' && topSmartState.handoff && topSmartState.handoff.item) {
      const it = topSmartState.handoff.item;
      if (activeMainView === 'web') {
        await copyHandoffFileWithGuide(it);
      } else {
        if (await codeWorkbench.importHandoffByFile(it.filePath, false)) {
          dismissTopSmartPill(true);
        }
      }
    } else if (kind === 'clipboard' && topSmartState.clipboard && topSmartState.clipboard.text) {
      const txt = topSmartState.clipboard.text;
      if (activeMainView === 'web') {
        await switchMainView('code');
        codeWorkbench.insertPromptText(txt);
        showToast('已一键载入刚复制方案到输入框');
      } else {
        codeWorkbench.insertPromptText(txt);
        showToast('已粘贴到输入框');
      }
      dismissTopSmartPill(false);
    }
  });
}

async function openHandoffMenuAtButton(anchorEl) {
  if (!anchorEl) return;
  const rect = anchorEl.getBoundingClientRect();
  const curPath = topSmartState.handoff && topSmartState.handoff.item ? topSmartState.handoff.item.filePath : '';
  const activeSess = currentActiveSession || (codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const preferredAlias = (activeSess && activeSess.workspace) || '';
  const menuRes = await window.vibeShell.popupHandoffMenu({
    view: activeMainView,
    currentFilePath: curPath,
    preferredAlias,
    x: Math.round(rect.left),
    y: Math.round(rect.bottom + 4),
  }).catch(() => null);
  await executeHandoffMenuResult(menuRes);
}

if (els.topSmartMore) {
  els.topSmartMore.addEventListener('click', () => openHandoffMenuAtButton(els.topSmartMore));
}

if (els.topSmartClose) {
  els.topSmartClose.addEventListener('click', () => dismissTopSmartPill(true));
}

if (els.btnWvRetryLoad) {
  els.btnWvRetryLoad.addEventListener('click', () => window.vibeShell.reload());
}
if (els.btnWvOpenProxy) {
  els.btnWvOpenProxy.addEventListener('click', () => openStudioCenter('models'));
}
if (els.btnTopHandoffTrigger) {
  els.btnTopHandoffTrigger.addEventListener('click', () => openHandoffMenuAtButton(els.btnTopHandoffTrigger));
}

// 右侧工作台边缘拖拽调宽与记忆
if (els.drawerResizer && els.inspectorDrawer) {
  els.drawerResizer.addEventListener('mousedown', (e) => {
    if (!drawerOpen || e.button !== 0) return;
    e.preventDefault();
    isResizingDrawer = true;
    const startX = e.clientX;
    const startW = currentDrawerWidth;
    els.inspectorDrawer.classList.add('resizing');
    document.body.classList.add('drawer-resizing-active');

    const onMove = (mv) => {
      if (!isResizingDrawer) return;
      const dx = startX - mv.clientX;
      const maxW = Math.min(960, Math.max(360, Math.floor(window.innerWidth * 0.65)));
      currentDrawerWidth = Math.max(320, Math.min(maxW, Math.round(startW + dx)));
      document.documentElement.style.setProperty('--drawer-width', `${currentDrawerWidth}px`);
    };

    const onUp = async () => {
      if (!isResizingDrawer) return;
      isResizingDrawer = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      els.inspectorDrawer.classList.remove('resizing');
      document.body.classList.remove('drawer-resizing-active');
      await window.vibeShell.setDrawerWidth(currentDrawerWidth);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  });
}

// 文件树与预览区上下拖拽调高
if (els.feResizer && els.fileTreeContainer) {
  try {
    const savedPct = Number(localStorage.getItem('vibe_fe_tree_pct'));
    if (Number.isFinite(savedPct) && savedPct >= 18 && savedPct <= 72) {
      currentFeTreePct = savedPct;
      els.fileTreeContainer.style.flex = `0 0 ${savedPct}%`;
    }
  } catch {
    // ignore
  }
  els.feResizer.addEventListener('mousedown', (e) => {
    const split = els.fileTreeContainer.parentElement;
    if (!split || e.button !== 0) return;
    e.preventDefault();
    const splitRect = split.getBoundingClientRect();
    let lastPct = currentFeTreePct;
    let moved = false;
    els.feResizer.classList.add('resizing');
    document.body.classList.add('fe-resizing-active');
    const onMove = (mv) => {
      if (!splitRect.height) return;
      moved = true;
      const pct = Math.max(18, Math.min(72, ((mv.clientY - splitRect.top) / splitRect.height) * 100));
      lastPct = Math.round(pct);
      els.fileTreeContainer.style.flex = `0 0 ${lastPct}%`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      els.feResizer.classList.remove('resizing');
      document.body.classList.remove('fe-resizing-active');
      if (!moved) return;
      currentFeTreePct = lastPct;
      try {
        localStorage.setItem('vibe_fe_tree_pct', String(lastPct));
      } catch {
        // ignore
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  });
}

// 文件浏览与页面预览交互绑定
if (els.btnRefreshFiles) {
  els.btnRefreshFiles.addEventListener('click', () => refreshFilesAndPreviewAfterMutation(true));
}
if (els.btnToggleHiddenFiles) {
  els.btnToggleHiddenFiles.addEventListener('click', () => {
    hideDotFiles = !hideDotFiles;
    try {
      localStorage.setItem('vibe_fe_hide_dot', hideDotFiles ? '1' : '0');
    } catch {
      // ignore
    }
    syncHiddenFilesButtonUi();
    const q = (els.fileTreeFilter && els.fileTreeFilter.value ? els.fileTreeFilter.value : '').trim();
    if (q) {
      const sess = currentActiveSession || (codeWorkbench && codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
      if (sess) renderFilteredFileList(lastFileTreeFilterResults, sess);
    } else {
      renderFileTreeNodes();
    }
  });
}
if (els.btnCollapseAllDirs) {
  els.btnCollapseAllDirs.addEventListener('click', () => {
    if (expandedFileDirs.size === 0) return;
    expandedFileDirs.clear();
    const q = (els.fileTreeFilter && els.fileTreeFilter.value ? els.fileTreeFilter.value : '').trim();
    if (q && els.fileTreeFilter) {
      els.fileTreeFilter.value = '';
      loadWorkspaceFileTree(false);
    } else {
      renderFileTreeNodes();
    }
  });
}
if (els.fileTreeFilter) {
  els.fileTreeFilter.addEventListener('input', () => {
    if (fileFilterDebounce) clearTimeout(fileFilterDebounce);
    fileFilterDebounce = setTimeout(() => loadWorkspaceFileTree(false), 140);
  });
  els.fileTreeFilter.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && els.fileTreeFilter.value) {
      e.preventDefault();
      els.fileTreeFilter.value = '';
      if (fileFilterDebounce) clearTimeout(fileFilterDebounce);
      loadWorkspaceFileTree(false);
    }
  });
}
if (els.btnPvGo && els.pvUrlInput) {
  els.btnPvGo.addEventListener('click', () => loadLocalPreviewUrl(els.pvUrlInput.value));
  els.pvUrlInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      loadLocalPreviewUrl(els.pvUrlInput.value);
    }
  });
}
if (els.btnPvReload) {
  els.btnPvReload.addEventListener('click', () => {
    if (els.localPreviewFrame && currentPreviewUrl) navigatePreviewFrame(currentPreviewFrameUrl || currentPreviewUrl, { force: true });
  });
}
if (els.btnPvBack) {
  els.btnPvBack.addEventListener('click', () => {
    if (previewHistoryIdx <= 0) return;
    previewHistoryIdx -= 1;
    loadLocalPreviewUrl(previewHistory[previewHistoryIdx], { pushHistory: false });
  });
}
if (els.btnPvForward) {
  els.btnPvForward.addEventListener('click', () => {
    if (previewHistoryIdx >= previewHistory.length - 1) return;
    previewHistoryIdx += 1;
    loadLocalPreviewUrl(previewHistory[previewHistoryIdx], { pushHistory: false });
  });
}
window.addEventListener('message', handlePreviewConsoleMessage);
if (els.btnPvConsoleToggle) {
  els.btnPvConsoleToggle.addEventListener('click', () => {
    previewConsoleOpen = !previewConsoleOpen;
    renderPreviewConsole();
  });
}
if (els.btnPvConsoleClear) {
  els.btnPvConsoleClear.addEventListener('click', () => {
    previewConsoleItems.length = 0;
    renderPreviewConsole();
  });
}
if (els.localPreviewFrame) {
  els.localPreviewFrame.addEventListener('load', () => {
    if (els.localPreviewFrame.src === 'about:blank') return;
    if (previewLoadTimer) clearTimeout(previewLoadTimer);
    setPreviewStatus('');
  });
}
if (els.btnPvProbe) {
  els.btnPvProbe.addEventListener('click', probeLocalPorts);
}
if (els.btnPvExtOpen) {
  els.btnPvExtOpen.addEventListener('click', async () => {
    if (!currentPreviewUrl) return showToast('请先加载本地预览页面', 'warn');
    const res = await window.vibeShell.openExternalUrl(currentPreviewUrl);
    if (res && !res.ok) showToast(res.error || '打开失败', 'warn');
  });
}
document.querySelectorAll('.pv-vp-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const vp = btn.dataset.vp || 'desktop';
    document.querySelectorAll('.pv-vp-btn').forEach((b) => b.classList.toggle('active', b === btn));
    if (els.pvFrameWrap) {
      els.pvFrameWrap.className = `pv-frame-wrap ${vp}`;
    }
  });
});

// 历史备份面板交互
els.btnRefreshTimeline.addEventListener('click', loadTimelineData);
els.btnCloseCpDiff.addEventListener('click', () => {
  els.cpDiffCard.hidden = true;
  selectedDiffCheckpointId = '';
  if (els.checkpointList) {
    els.checkpointList.querySelectorAll('.ws-item.is-comparing').forEach((elItem) => {
      elItem.classList.remove('is-comparing');
    });
  }
});
if (els.cpMessageInput && els.btnCreateCheckpoint) {
  els.cpMessageInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !els.btnCreateCheckpoint.disabled) {
      e.preventDefault();
      els.btnCreateCheckpoint.click();
    }
  });
}
els.btnCreateCheckpoint.addEventListener('click', async () => {
  const sess = currentActiveSession || (codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
  const ws = (sess && sess.workspace) || '';
  if (!ws) return showToast('请先选择项目文件夹', 'warn');
  try {
    const res = await window.vibeShell.createCheckpoint(ws, els.cpMessageInput.value.trim());
    els.cpMessageInput.value = '';
    await loadTimelineData();
    showToast(`已保存备份 ${res.created || ''}`);
  } catch (err) {
    showToast(err.message || '当前项目没有未提交改动', 'warn');
  }
});

// Smart Auth Guard 引导
els.btnGuardChromeAuth.addEventListener('click', () => {
  openStudioCenter('models');
  window.vibeShell.startOfficialBrowserAuth();
});
els.btnGuardOpenAccount.addEventListener('click', () => openStudioCenter('models'));

// 主进程推送联动
window.vibeShell.onStateChange(renderState);
window.vibeShell.onToggleDrawerShortcut(toggleDrawer);
window.vibeShell.onShellCommand(async (cmd) => {
  if (!cmd || !cmd.type) return;
  if (cmd.type === 'toast') showToast(cmd.toast, cmd.tone || 'ok');
  else if (cmd.type === 'new-code-session') {
    await switchMainView('code');
    await codeWorkbench.createNewSession();
  } else if (cmd.type === 'import-handoff') {
    await switchMainView('code');
    if (codeWorkbench && typeof codeWorkbench.handleImportHandoff === 'function') {
      await codeWorkbench.handleImportHandoff(false);
    }
  } else if (cmd.type === 'export-handoff') {
    await switchMainView('code');
    if (codeWorkbench && typeof codeWorkbench.handleExportHandoff === 'function') {
      await codeWorkbench.handleExportHandoff();
    }
  } else if (cmd.type === 'clipboard-plan-detected') {
    showTopClipboardPill(cmd);
  } else if (cmd.type === 'web-handoff-detected' && cmd.item) {
    showTopHandoffPill(cmd.item, cmd.allItems || [cmd.item], {
      unreadDot: true,
      forView: cmd.forView || 'both',
      source: cmd.source || 'external',
    });
  } else if (cmd.type === 'open-studio') {
    await openStudioCenter(cmd.page || 'general');
  } else if (cmd.type === 'toggle-studio-center') {
    if (studioOpen) await closeStudioCenter();
    else await openStudioCenter(settingsCenter.getActivePage());
  } else if (cmd.type === 'studio-escape') {
    if (isModalOpen()) closeModal();
    else if (studioOpen) await closeStudioCenter();
  } else if (cmd.type === 'refresh-workspace') {
    if (codeWorkbench && codeWorkbench.refreshWorkspaceCatalog) {
      await codeWorkbench.refreshWorkspaceCatalog();
    }
    if (drawerOpen && activeTab === 'timeline') await loadTimelineData();
  } else if (cmd.type === 'switch-session-workspace') {
    if (codeWorkbench && codeWorkbench.refreshWorkspaceCatalog) {
      await codeWorkbench.refreshWorkspaceCatalog();
    }
    if (codeWorkbench && typeof codeWorkbench.bindActiveSessionWorkspace === 'function') {
      await codeWorkbench.bindActiveSessionWorkspace(cmd.alias || '');
    }
    if (drawerOpen && activeTab === 'timeline') await loadTimelineData();
  } else if (cmd.type === 'create-session-checkpoint') {
    const sess = currentActiveSession || (codeWorkbench.getActiveSession && codeWorkbench.getActiveSession());
    const ws = (sess && sess.workspace) || (latestSnapshot && latestSnapshot.primaryWorkspace) || '';
    if (!ws) {
      showToast('请先为当前对话绑定本地项目文件夹', 'warn');
    } else {
      try {
        const res = await window.vibeShell.createCheckpoint(ws, '命令面板快捷备份');
        if (drawerOpen && activeTab === 'timeline') await loadTimelineData();
        showToast(`已为 @${ws} 保存备份 ${res.created || ''}`);
      } catch (err) {
        showToast((err && err.message) || '当前项目不是 Git 仓库或无未提交改动', 'warn');
      }
    }
  } else if (cmd.type === 'refresh-timeline') {
    if (drawerOpen && activeTab === 'timeline') loadTimelineData();
  }
});

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (e.defaultPrevented) return;
  e.preventDefault();
  const rawFiles = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
  const paths = rawFiles
    .map((f) => (window.vibeShell.getPathForFile ? window.vibeShell.getPathForFile(f) : '') || f.path)
    .filter(Boolean);
  if (paths.length && activeMainView === 'code') {
    codeWorkbench.attachFilesByPaths(paths);
  }
});

(async () => {
  const snap = await window.vibeShell.getDiagnostics().catch(() => null);
  await codeWorkbench.init();
  if (snap) renderState(snap);
})();
