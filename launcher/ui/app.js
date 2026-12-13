(() => {
  const TOKEN = document.querySelector('meta[name="vibe-token"]')?.content || "";
  const S = {
    tab: "overview",
    overview: null,
    wsData: null,
    wsSearch: "",
    mcpData: null,
    mcpTemplates: [],
    mcpCat: "all",
    mcpSearch: "",
    checkpoints: {},
    gitWorkspaces: [],
    ckSelectedWs: "",
    logSource: "audit",
    logQuery: "",
    logOnlyErr: false,
    logAuto: false,
    logTimer: null,
    logLines: [],
  };

  // ---------------- 工具函数 ----------------
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (id) => document.getElementById(id);

  async function api(path, body = null) {
    const opts = { headers: { "X-Studio-Token": TOKEN } };
    if (body !== null) {
      opts.method = "POST";
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(path, opts);
    const data = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!r.ok || data.ok === false) throw new Error(data.error || data.message || `请求失败 (${r.status})`);
    return data;
  }

  function toast(msg, type = "ok") {
    const icons = { ok: "✓", warn: "!", err: "✕" };
    const durations = { ok: 3500, warn: 4500, err: 5500 };
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${icons[type] || "i"}</span><span class="toast-msg">${esc(msg)}</span><button type="button" class="toast-close" title="关闭">×</button>`;
    $("toastStack").appendChild(el);
    const remove = () => { if (el.parentNode) el.remove(); };
    let timer = setTimeout(remove, durations[type] || 3800);
    el.onmouseenter = () => clearTimeout(timer);
    el.onmouseleave = () => { timer = setTimeout(remove, 2000); };
    el.querySelector(".toast-close").onclick = () => { clearTimeout(timer); remove(); };
  }

  function openModal(title, bodyHtml, footHtml, wide = false) {
    $("modalBox").className = wide ? "modal modal-wide" : "modal";
    $("modalBox").innerHTML = `<div class="modal-head"><h3>${esc(title)}</h3><button class="btn btn-ghost btn-sm" id="modalCloseBtn">✕</button></div>`
      + `<div>${bodyHtml}</div>`
      + (footHtml ? `<div class="modal-foot">${footHtml}</div>` : "");
    $("modalBackdrop").classList.remove("hidden");
    $("modalCloseBtn").onclick = closeModal;
  }
  function closeModal() { $("modalBackdrop").classList.add("hidden"); $("modalBox").innerHTML = ""; }
  $("modalBackdrop").onclick = (e) => { if (e.target === $("modalBackdrop")) closeModal(); };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("modalBackdrop").classList.contains("hidden")) closeModal(); });

  async function confirmDialog(title, msg) {
    return new Promise((resolve) => {
      openModal(title, `<p style="margin:4px 0;color:var(--text-2);line-height:1.6">${esc(msg)}</p>`,
        `<button class="btn" id="cfmNo">取消</button><button class="btn btn-danger" id="cfmYes">确认</button>`);
      $("cfmNo").onclick = () => { closeModal(); resolve(false); };
      $("cfmYes").onclick = () => { closeModal(); resolve(true); };
    });
  }

  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("vibe_theme", t);
    $("btnThemeToggle").textContent = t === "dark" ? "浅色主题" : "深色主题";
  }
  applyTheme(localStorage.getItem("vibe_theme") || "light");
  $("btnThemeToggle").onclick = () => applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");

  // ---------------- 侧边栏通用动作 ----------------
  async function refreshBadge() {
    try {
      const ov = await api("/api/overview");
      S.overview = ov;
      const dot = $("statusDot");
      dot.className = "dot " + (ov.proxy.running ? "up" : "down");
      $("statusText").textContent = ov.proxy.running ? `Proxy 运行中 (${ov.proxy.enabled_servers})` : "Proxy 未运行";
      $("navWsCount").textContent = ov.workspaces.mounted.length;
      $("navDirtyDot").classList.toggle("hidden", !ov.proxy.dirty);
    } catch {}
  }

  async function doOpenGemini(forceGuide = false) {
    try {
      const r = await api("/api/gemini/open", { force_guide: forceGuide });
      if (r.guide) {
        openModal("首次扩展加载引导（Chrome 158+）",
          `<p style="color:var(--text-2);line-height:1.65">已为你打开独立 Profile 浏览器窗口（<code>chrome://extensions</code> 与 Gemini），并已将扩展目录复制到剪贴板：</p>
          <div class="card mono" style="font-size:12px;padding:10px;background:var(--surface-2)">${esc(r.ext_dir)}</div>
          <ol style="line-height:1.75;padding-left:18px;color:var(--text-2)">
            <li>在 <code>chrome://extensions</code> 页面打开右上角 <b>开发者模式</b>；</li>
            <li>点击 <b>加载已解压的扩展程序</b> 并直接粘贴路径；</li>
            <li>切到 Gemini 标签页登录 Google，在 MCP 侧边栏填入地址 <code>${esc(r.proxy_url)}</code>，选 <b>Streamable HTTP</b> 后点击 Connect。</li>
          </ol>`,
          `<button class="btn btn-primary" id="btnGuideOk">知道了</button>`);
        $("btnGuideOk").onclick = closeModal;
      } else {
        toast("已唤起 Gemini 独立应用窗口");
      }
    } catch (e) { toast(e.message, "err"); }
  }

  function openCustomInstructionsModal() {
    const txt = S.overview?.custom_instructions || "";
    openModal("在扩展中一次性配置 Custom Instructions",
      `<p style="color:var(--text-2);line-height:1.6;margin-top:0">无需每次开对话手动复制粘贴，只需在 <b>MCP-SuperAssistant-G</b> 侧边栏配置一次即可永久自动带入新对话：</p>
       <ol style="line-height:1.7;padding-left:18px;color:var(--text-2);margin:8px 0">
         <li>展开 Gemini 窗口右侧扩展侧边栏，进入设置开启 <b>Custom Instructions</b>；</li>
         <li>粘贴下方精简指令并保存。之后每次注入工具都会自动附带纪律。</li>
       </ol>
       <textarea class="textarea mono" rows="7" readonly style="font-size:12px;line-height:1.55">${esc(txt)}</textarea>`,
      `<button class="btn" id="ciClose">关闭</button><button class="btn btn-primary" id="ciCopy">复制指令</button>`);
    $("ciClose").onclick = closeModal;
    $("ciCopy").onclick = async () => {
      await api("/api/clipboard/copy", { text: txt });
      toast("已复制自定义指令，请贴到扩展的 Custom Instructions");
    };
  }

  async function doRestartProxy() {
    const btn = $("btnSideRestart");
    btn.classList.add("spinning");
    toast("正在应用配置并重启 Proxy…", "warn");
    try {
      const r = await api("/api/proxy/restart", {});
      await refreshBadge();
      if (S.tab === "overview") renderOverview();
      if (S.tab === "mcp") await loadMcp(true);
      toast(r.running ? "Proxy 重启成功（请在 Gemini 扩展侧边栏点一下重连）" : (r.message || "Proxy 已触发重启"), r.running ? "ok" : "warn");
    } catch (e) { toast(e.message, "err"); }
    finally { btn.classList.remove("spinning"); }
  }

  $("btnSideOpenGemini").onclick = () => doOpenGemini(false);
  $("btnSideGuide").onclick = () => doOpenGemini(true);
  $("btnSideRestart").onclick = () => doRestartProxy();

  // ---------------- 导航切换 ----------------
  function stopLogAuto() {
    if (S.logTimer) { clearInterval(S.logTimer); S.logTimer = null; }
  }

  document.querySelectorAll("#navList .nav-item").forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab);
  });

  async function switchTab(tab) {
    S.tab = tab;
    if (tab !== "logs") stopLogAuto();
    document.querySelectorAll("#navList .nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "overview") { S.overview = await api("/api/overview"); renderOverview(); }
    if (tab === "workspaces") await loadWorkspaces();
    if (tab === "mcp") await loadMcp();
    if (tab === "ops") await loadOps();
    if (tab === "logs") await loadLogs();
  }

  // ================ 1. 概览 ================
  function renderOverview() {
    const o = S.overview;
    if (!o) return;
    const mountedRows = o.workspaces.workspaces.filter((w) => w.mounted);
    const envLabels = { python: "Python .venv", node: "Node.js", rtk: "RTK 1.3", extension: "SuperAssistant 扩展", chrome: "Chrome/Edge", git: "Git", ksql: "Kingbase CLI", mysql: "MySQL CLI", redis_cli: "Redis CLI" };
    $("mainArea").innerHTML = `
      <div class="page-head">
        <div><h1 class="page-title">工作台概览</h1><p class="page-desc">基于 Gemini 网页版独立额度的本地工程控制台</p></div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>本地 MCP 代理服务</span>
          <span class="tag ${o.proxy.running ? "tag-ok" : "tag-danger"}">${o.proxy.running ? "监听正常" : "未运行"} · 已启用 ${o.proxy.enabled_servers}/${o.proxy.total_servers} 个模块</span>
        </div>
        <div class="input-inline">
          <input class="input mono" readonly value="${esc(o.proxy.url)}" id="ovUrlInput" />
          <button class="btn" id="ovCopyUrl">复制地址</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>审批与护栏策略（热生效）</span>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <button class="btn btn-sm btn-ghost" id="ovCustomInst" title="配合扩展自动将纪律带入新对话">配置扩展自定义指令（首配一次）</button>
            <label style="display:flex;align-items:center;gap:8px;font-weight:500;font-size:12.5px;color:var(--text-2);cursor:pointer">
              <span>自动向 get_project_context 注入工程纪律</span>
              <label class="switch"><input type="checkbox" id="ovInjectRules" ${o.policy.inject_workflow_rules ? "checked" : ""}><span class="slider"></span></label>
            </label>
          </div>
        </div>
        <div class="mode-cards">
          <button class="mode-card ${o.policy.mode === "safe" ? "active" : ""}" id="modeSafe">
            <h4>Safe 半自动（推荐）</h4>
            <p>文件读取/搜索流畅放行；写改文件与高风险 Shell 保留安全审计与人工确认节奏，最不易触发网页风控。</p>
          </button>
          <button class="mode-card ${o.policy.mode === "turbo" ? "active" : ""}" id="modeTurbo">
            <h4>Turbo 全自动闭环</h4>
            <p>配合扩展自动执行开关实现全自动循环；本地仍保留防越界删改、Git 强推拦截等不可绕过底线护栏。</p>
          </button>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-title"><span>当前已挂载工作区 (${mountedRows.length})</span><button class="btn btn-sm" id="ovGoWs">管理工作区</button></div>
          <div class="item-list">
            ${mountedRows.length ? mountedRows.map((w) => `
              <div class="item-row ${w.primary ? "is-primary" : ""}" style="padding:9px 12px">
                <div class="item-main">
                  <div class="item-title"><span>${esc(w.alias)}</span>${w.primary ? '<span class="tag tag-primary">主工作区</span>' : ""}</div>
                  <div class="item-sub mono">${esc(w.path)}</div>
                </div>
                <div class="item-actions">
                  <button class="btn btn-sm ov-open-dir" data-alias="${esc(w.alias)}">打开目录</button>
                </div>
              </div>`).join("") : '<p style="color:var(--text-3)">暂未挂载工作区，请前往工作区页面添加。</p>'}
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>本机环境就绪状态</span>
            <div style="display:flex;align-items:center;gap:6px">
              <span class="tag ${o.extension_loaded ? "tag-ok" : "tag-warn"}">${o.extension_loaded ? "扩展已记住" : "扩展待首次加载"}</span>
              ${!o.extension_loaded ? '<button class="btn btn-sm btn-primary" id="ovGuideNow">立即引导</button>' : ""}
            </div>
          </div>
          <div class="env-grid">
            ${Object.entries(envLabels).map(([k, lbl]) => `
              <div class="env-item"><span>${esc(lbl)}</span><span class="tag ${o.env[k] ? "tag-ok" : "tag-warn"}">${o.env[k] ? "就绪" : "缺失"}</span></div>`).join("")}
          </div>
        </div>
      </div>`;

    $("ovCopyUrl").onclick = async () => { await api("/api/clipboard/copy", { text: o.proxy.url }); toast("已复制 MCP 地址"); };
    $("ovCustomInst").onclick = openCustomInstructionsModal;
    $("ovGoWs").onclick = () => switchTab("workspaces");
    if (!o.extension_loaded && $("ovGuideNow")) $("ovGuideNow").onclick = () => doOpenGemini(true);
    document.querySelectorAll(".ov-open-dir").forEach((el) => {
      el.onclick = () => api("/api/workspaces/open-folder", { alias: el.dataset.alias }).catch((e) => toast(e.message, "err"));
    });
    $("modeSafe").onclick = () => setPolicy({ mode: "safe" });
    $("modeTurbo").onclick = () => setPolicy({ mode: "turbo" });
    $("ovInjectRules").onchange = (e) => setPolicy({ inject_workflow_rules: e.target.checked });
  }

  async function setPolicy(patch) {
    try {
      await api("/api/policy", patch);
      S.overview = await api("/api/overview");
      renderOverview();
      toast("策略已热更新，即刻生效");
    } catch (e) { toast(e.message, "err"); }
  }

  // ================ 2. 工作区 ================
  async function loadWorkspaces() {
    S.wsData = await api("/api/workspaces");
    renderWorkspaces();
  }

  function renderWorkspaces() {
    const d = S.wsData;
    const q = S.wsSearch.trim().toLowerCase();
    const filtered = d.workspaces.filter((w) => !q || w.alias.toLowerCase().includes(q) || w.path.toLowerCase().includes(q));
    const mountedList = filtered.filter((w) => w.mounted).sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0));
    const unmountedList = filtered.filter((w) => !w.mounted);
    const presets = Object.entries(d.presets || {});
    const mountedKey = [...(d.mounted || [])].sort().join(",");

    const renderRow = (w, dim = false) => `
      <div class="item-row ${w.primary ? "is-primary" : ""} ${dim ? "is-dim" : ""}">
        <label class="switch" title="${w.mounted ? "点击卸载（不删文件）" : "点击挂载"}">
          <input type="checkbox" class="ws-toggle" data-alias="${esc(w.alias)}" ${w.mounted ? "checked" : ""}>
          <span class="slider"></span>
        </label>
        <div class="item-main">
          <div class="item-title">
            <span>${esc(w.alias)}</span>
            ${w.primary ? '<span class="tag tag-primary">主工作区</span>' : ""}
            ${w.is_git ? `<span class="tag">Git: ${esc(w.git_branch || "HEAD")}</span>` : ""}
            ${w.has_rules ? '<span class="tag tag-ok">含项目规约</span>' : ""}
            ${w.has_handoff ? '<span class="tag tag-warn">含交接单</span>' : ""}
            ${!w.exists ? '<span class="tag tag-danger">目录不存在</span>' : ""}
          </div>
          <div class="item-sub mono">${esc(w.path)}</div>
        </div>
        <div class="item-actions">
          ${!w.primary ? `<button class="btn btn-sm ws-primary" data-alias="${esc(w.alias)}">设为主工作区</button>` : ""}
          <button class="btn btn-sm ws-open" data-alias="${esc(w.alias)}">打开目录</button>
          <button class="btn btn-sm ws-rename" data-alias="${esc(w.alias)}">重命名</button>
          <button class="btn btn-sm btn-danger ws-remove" data-alias="${esc(w.alias)}">移除</button>
        </div>
      </div>`;

    $("mainArea").innerHTML = `
      <div class="page-head">
        <div><h1 class="page-title">多工作区管理</h1><p class="page-desc">支持同时挂载多个项目目录（热生效，对话中用 @别名/路径 直达）</p></div>
        <div class="head-actions">
          <button class="btn" id="wsAddManual">粘贴路径添加</button>
          <button class="btn btn-primary" id="wsAddFolder">+ 添加文件夹</button>
        </div>
      </div>

      <div class="toolbar">
        <input class="input search-box" placeholder="搜索工作区名称或路径…" value="${esc(S.wsSearch)}" id="wsSearchInput" />
        <div class="chips">
          <span style="font-size:12px;color:var(--text-3)">预设组：</span>
          ${presets.map(([name, arr]) => {
            const isAct = [...arr].sort().join(",") === mountedKey;
            return `<span class="chip ${isAct ? "active" : ""}" data-preset="${esc(name)}" title="成员: ${esc(arr.join(", "))}">
              <span>${esc(name)} (${arr.length})</span>
              <span class="chip-del" data-del-preset="${esc(name)}" title="删除预设">×</span>
            </span>`;
          }).join("")}
          <button class="btn btn-sm" id="wsSavePreset">+ 存为预设</button>
        </div>
      </div>

      ${filtered.length ? `
        ${mountedList.length ? `<div class="section-label">已挂载工作区 (${mountedList.length})</div><div class="item-list">${mountedList.map((w) => renderRow(w, false)).join("")}</div>` : ""}
        ${unmountedList.length ? `<div class="section-label">未挂载工作区 (${unmountedList.length})</div><div class="item-list">${unmountedList.map((w) => renderRow(w, true)).join("")}</div>` : ""}
      ` : '<div class="card"><p style="color:var(--text-3);margin:0">没有匹配的工作区，点击右上角「+ 添加文件夹」立即添加。</p></div>'}`;

    $("wsSearchInput").oninput = (e) => { S.wsSearch = e.target.value; renderWorkspaces(); };
    $("wsAddFolder").onclick = async () => {
      try {
        toast("请在系统文件夹弹窗中选择项目目录…", "warn");
        const pick = await api("/api/dialog/folder", {});
        if (pick.cancelled || !pick.path) return;
        const r = await api("/api/workspaces/add", { path: pick.path });
        S.wsData = r; renderWorkspaces(); refreshBadge();
        toast(`已添加并挂载工作区：${r.registered}`);
      } catch (e) { toast(e.message, "err"); }
    };
    $("wsAddManual").onclick = () => {
      openModal("粘贴路径添加工作区",
        `<div class="form-row"><label class="form-label">目录路径（必填）</label><input class="input mono" id="mWsPath" placeholder="例如 C:\\Projects\\my-app" /></div>
         <div class="form-row"><label class="form-label">别名（可选，留空自动用文件夹名）</label><input class="input" id="mWsAlias" placeholder="留空自动生成" /></div>`,
        `<button class="btn" id="mWsCancel">取消</button><button class="btn btn-primary" id="mWsOk">添加并挂载</button>`);
      $("mWsCancel").onclick = closeModal;
      $("mWsOk").onclick = async () => {
        try {
          const r = await api("/api/workspaces/add", { path: $("mWsPath").value.trim(), alias: $("mWsAlias").value.trim() });
          closeModal(); S.wsData = r; renderWorkspaces(); refreshBadge();
          toast(`已添加并挂载：${r.registered}`);
        } catch (e) { toast(e.message, "err"); }
      };
    };
    $("wsSavePreset").onclick = () => {
      const mounted = d.mounted || [];
      if (!mounted.length) return toast("请先至少挂载一个工作区", "warn");
      openModal("保存为工作区预设组",
        `<p style="color:var(--text-2);margin-top:0">将把当前已挂载的 <b>${esc(mounted.join("、"))}</b> 存为预设组：</p>
         <div class="form-row"><label class="form-label">预设名称</label><input class="input" id="mPresetName" placeholder="例如 全栈联调" /></div>`,
        `<button class="btn" id="mPrNo">取消</button><button class="btn btn-primary" id="mPrYes">保存</button>`);
      $("mPrNo").onclick = closeModal;
      $("mPrYes").onclick = async () => {
        try {
          S.wsData = await api("/api/workspaces/preset/save", { name: $("mPresetName").value.trim(), aliases: mounted });
          closeModal(); renderWorkspaces(); toast("预设已保存");
        } catch (e) { toast(e.message, "err"); }
      };
    };
    document.querySelectorAll(".chip[data-preset]").forEach((el) => {
      el.onclick = async (e) => {
        if (e.target.dataset.delPreset) {
          e.stopPropagation();
          S.wsData = await api("/api/workspaces/preset/delete", { name: e.target.dataset.delPreset });
          renderWorkspaces(); toast("已删除预设"); return;
        }
        S.wsData = await api("/api/workspaces/preset/apply", { name: el.dataset.preset });
        renderWorkspaces(); refreshBadge(); toast(`已切换预设：${el.dataset.preset}`);
      };
    });
    document.querySelectorAll(".ws-toggle").forEach((el) => {
      el.onchange = async () => {
        S.wsData = await api("/api/workspaces/toggle", { alias: el.dataset.alias, mounted: el.checked });
        renderWorkspaces(); refreshBadge();
        toast(`${el.dataset.alias} ${el.checked ? "已挂载" : "已卸载"}（热生效）`);
      };
    });
    document.querySelectorAll(".ws-primary").forEach((el) => {
      el.onclick = async () => {
        S.wsData = await api("/api/workspaces/primary", { alias: el.dataset.alias });
        renderWorkspaces(); refreshBadge(); toast(`已设 ${el.dataset.alias} 为主工作区`);
      };
    });
    document.querySelectorAll(".ws-open").forEach((el) => {
      el.onclick = () => api("/api/workspaces/open-folder", { alias: el.dataset.alias }).catch((e) => toast(e.message, "err"));
    });
    document.querySelectorAll(".ws-rename").forEach((el) => {
      el.onclick = () => {
        const old = el.dataset.alias;
        openModal(`重命名工作区：${old}`,
          `<div class="form-row"><label class="form-label">新名称（支持中英文/数字/连字符）</label><input class="input" id="mRenVal" value="${esc(old)}" /></div>`,
          `<button class="btn" id="mRenNo">取消</button><button class="btn btn-primary" id="mRenOk">确认修改</button>`);
        $("mRenNo").onclick = closeModal;
        $("mRenOk").onclick = async () => {
          try {
            S.wsData = await api("/api/workspaces/rename", { old_alias: old, new_alias: $("mRenVal").value.trim() });
            closeModal(); renderWorkspaces(); refreshBadge(); toast("重命名成功");
          } catch (e) { toast(e.message, "err"); }
        };
      };
    });
    document.querySelectorAll(".ws-remove").forEach((el) => {
      el.onclick = async () => {
        const a = el.dataset.alias;
        if (!(await confirmDialog("移除工作区", `确定从工作区列表中移除「${a}」吗？（仅从配置移除，不会删除磁盘上的任何文件）`))) return;
        S.wsData = await api("/api/workspaces/remove", { alias: a });
        renderWorkspaces(); refreshBadge(); toast(`已移除 ${a}`);
      };
    });
  }

  // ================ 3. MCP 与连接器 (B7) ================
  async function loadMcp(skipTpl = false) {
    S.mcpData = await api("/api/mcp/servers");
    if (!skipTpl && !S.mcpTemplates.length) {
      S.mcpTemplates = (await api("/api/mcp/templates")).templates || [];
    }
    renderMcp();
  }

  function renderMcp() {
    const d = S.mcpData;
    const catNames = { all: "全部", core: "通用核心", "builtin-ext": "内置扩展", connector: "第三方连接器" };
    const counts = {
      all: d.servers.length,
      core: d.servers.filter((s) => s.category === "core").length,
      "builtin-ext": d.servers.filter((s) => s.category === "builtin-ext").length,
      connector: d.servers.filter((s) => s.category === "connector").length,
    };
    const q = S.mcpSearch.trim().toLowerCase();
    const filterList = (arr) => arr.filter((s) => !q || s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q));

    const renderSrv = (s) => `
      <div class="item-row ${s.enabled ? "" : "is-dim"}">
        <label class="switch">
          <input type="checkbox" class="mcp-toggle" data-id="${esc(s.id)}" ${s.enabled ? "checked" : ""}>
          <span class="slider"></span>
        </label>
        <div class="item-main">
          <div class="item-title">
            <span>${esc(s.name)}</span>
            <span class="tag mono">${esc(s.id)}</span>
            <span class="tag ${s.category === "core" ? "tag-primary" : ""}">${esc(catNames[s.category] || s.category)}</span>
            <span class="tag">${esc((s.transport || "stdio").toUpperCase())}</span>
          </div>
          <div class="item-sub">${esc(s.description || (s.transport === "url" ? s.url : `${s.command} ${(s.args || []).join(" ")}`))}</div>
        </div>
        <div class="item-actions">
          <button class="btn btn-sm mcp-edit" data-id="${esc(s.id)}">编辑</button>
          ${s.category !== "core" ? `<button class="btn btn-sm btn-danger mcp-del" data-id="${esc(s.id)}">删除</button>` : '<span class="tag">受保护</span>'}
        </div>
      </div>`;

    let bodyHtml = "";
    if (S.mcpCat === "all") {
      for (const cat of ["core", "builtin-ext", "connector"]) {
        const sub = filterList(d.servers.filter((s) => s.category === cat));
        if (sub.length) {
          bodyHtml += `<div class="section-label">${catNames[cat]} (${sub.length})</div><div class="item-list">${sub.map(renderSrv).join("")}</div>`;
        }
      }
      if (!bodyHtml) bodyHtml = '<div class="card"><p style="color:var(--text-3);margin:0">没有匹配的模块。</p></div>';
    } else {
      const sub = filterList(d.servers.filter((s) => s.category === S.mcpCat));
      bodyHtml = sub.length ? `<div class="item-list">${sub.map(renderSrv).join("")}</div>`
        : '<div class="card"><p style="color:var(--text-3);margin:0">该分类下暂无模块，可点击右上角「+ 新增连接器」或「从 WorkBuddy 导入」。</p></div>';
    }

    $("mainArea").innerHTML = `
      <div class="page-head">
        <div><h1 class="page-title">MCP 模块与连接器</h1><p class="page-desc">按需开关工具模块（不用的扩展关闭可节省上下文额度），支持可视化接入第三方 MCP</p></div>
        <div class="head-actions">
          <button class="btn" id="mcpImportWb">从 WorkBuddy 导入</button>
          <button class="btn btn-primary" id="mcpAdd">+ 新增连接器</button>
        </div>
      </div>

      ${d.dirty ? `<div class="banner-warn">
        <span><b>配置已修改</b>：启用状态或连接器配置尚未同步到正在运行的 Proxy。</span>
        <button class="btn btn-primary btn-sm" id="mcpApplyBanner">立即应用并重启 Proxy</button>
      </div>` : ""}

      <div class="toolbar">
        <input class="input search-box" placeholder="搜索模块名称、ID 或说明…" value="${esc(S.mcpSearch)}" id="mcpSearchInput" />
        <div class="chips">
          ${Object.entries(catNames).map(([k, v]) => `<button class="chip ${S.mcpCat === k ? "active" : ""}" data-cat="${k}">${v} (${counts[k]})</button>`).join("")}
        </div>
      </div>
      ${bodyHtml}`;

    if (d.dirty) $("mcpApplyBanner").onclick = () => doRestartProxy();
    $("mcpSearchInput").oninput = (e) => { S.mcpSearch = e.target.value; renderMcp(); };
    document.querySelectorAll(".chip[data-cat]").forEach((el) => {
      el.onclick = () => { S.mcpCat = el.dataset.cat; renderMcp(); };
    });
    $("mcpAdd").onclick = () => openMcpModal(null);
    $("mcpImportWb").onclick = async () => {
      try {
        const r = await api("/api/mcp/import-workbuddy", {});
        S.mcpData = r; renderMcp(); refreshBadge();
        toast(r.added.length ? `已导入 ${r.added.length} 个（默认未启用，按需勾选）` : "没有发现新可导入项");
      } catch (e) { toast(e.message, "err"); }
    };
    document.querySelectorAll(".mcp-toggle").forEach((el) => {
      el.onchange = async () => {
        S.mcpData = await api("/api/mcp/toggle", { id: el.dataset.id, enabled: el.checked });
        renderMcp(); refreshBadge();
      };
    });
    document.querySelectorAll(".mcp-edit").forEach((el) => {
      el.onclick = () => openMcpModal(d.servers.find((x) => x.id === el.dataset.id));
    });
    document.querySelectorAll(".mcp-del").forEach((el) => {
      el.onclick = async () => {
        if (!(await confirmDialog("删除连接器", `确定删除「${el.dataset.id}」？`))) return;
        S.mcpData = await api("/api/mcp/delete", { id: el.dataset.id });
        renderMcp(); refreshBadge(); toast("已删除");
      };
    });
  }

  function openMcpModal(srv) {
    const isNew = !srv;
    const state = {
      id: srv?.id || "", name: srv?.name || "", category: srv?.category || "connector",
      enabled: srv?.enabled ?? false, description: srv?.description || "",
      transport: srv?.transport || "stdio",
      command: srv?.command || "", args: [...(srv?.args || [])],
      env: Object.entries(srv?.env || {}),
      url: srv?.url || "", headers: Object.entries(srv?.headers || {}),
    };

    const tplHtml = isNew ? `<div class="form-row"><label class="form-label">常用连接器快速模板</label>
      <div class="chips">${S.mcpTemplates.map((t, i) => `<button type="button" class="chip tpl-pick" data-idx="${i}">${esc(t.name)}</button>`).join("")}</div></div>` : "";

    openModal(isNew ? "新增连接器" : `编辑模块：${srv.id}`, `${tplHtml}
      <div class="form-grid-2">
        <div class="form-row"><label class="form-label">ID（唯一英文标识）</label><input class="input mono" id="fId" value="${esc(state.id)}" ${isNew ? "" : "readonly"} /></div>
        <div class="form-row"><label class="form-label">显示名称</label><input class="input" id="fName" value="${esc(state.name)}" /></div>
      </div>
      <div class="form-grid-2">
        <div class="form-row"><label class="form-label">传输类型</label>
          <select class="select" id="fTr"><option value="stdio">STDIO 本地进程</option><option value="url">HTTP / SSE 远程接口</option></select>
        </div>
        <div class="form-row"><label class="form-label">说明</label><input class="input" id="fDesc" value="${esc(state.description)}" /></div>
      </div>
      <div id="secStdio">
        <div class="form-row"><label class="form-label">启动命令（command）</label><input class="input mono" id="fCmd" value="${esc(state.command)}" placeholder="例如 npx 或 python" /></div>
        <div class="form-row"><label class="form-label">命令参数（逐行，无需引号/JSON） <button type="button" class="btn btn-sm" id="addArg">+ 添加参数</button></label><div class="kv-list" id="argsList"></div></div>
        <div class="form-row"><label class="form-label">环境变量（键值对） <button type="button" class="btn btn-sm" id="addEnv">+ 添加变量</button></label><div class="kv-list" id="envList"></div></div>
      </div>
      <div id="secUrl">
        <div class="form-row"><label class="form-label">服务端 URL</label><input class="input mono" id="fUrl" value="${esc(state.url)}" placeholder="https://.../mcp" /></div>
        <div class="form-row"><label class="form-label">请求头 Headers <button type="button" class="btn btn-sm" id="addHdr">+ 添加请求头</button></label><div class="kv-list" id="hdrList"></div></div>
      </div>`,
      `<button class="btn" id="mMcpNo">取消</button><button class="btn btn-primary" id="mMcpSave">保存配置</button>`);

    $("fTr").value = state.transport;
    const syncVis = () => {
      const isUrl = $("fTr").value === "url";
      $("secStdio").classList.toggle("hidden", isUrl);
      $("secUrl").classList.toggle("hidden", !isUrl);
    };
    $("fTr").onchange = syncVis;

    const renderArgs = () => {
      $("argsList").innerHTML = state.args.map((a, i) => `<div class="kv-row"><input class="input mono arg-in" data-i="${i}" value="${esc(a)}"/><button type="button" class="btn btn-sm btn-danger arg-del" data-i="${i}">×</button></div>`).join("");
      document.querySelectorAll(".arg-in").forEach((el) => { el.oninput = () => state.args[+el.dataset.i] = el.value; });
      document.querySelectorAll(".arg-del").forEach((el) => { el.onclick = () => { state.args.splice(+el.dataset.i, 1); renderArgs(); }; });
    };
    const renderKV = (boxId, arr) => {
      $(boxId).innerHTML = arr.map(([k, v], i) => `<div class="kv-row"><input class="input mono kv-k" data-i="${i}" placeholder="键" value="${esc(k)}"/><input class="input mono kv-v" data-i="${i}" placeholder="值" value="${esc(v)}"/><button type="button" class="btn btn-sm btn-danger kv-del" data-i="${i}">×</button></div>`).join("");
      $(boxId).querySelectorAll(".kv-k").forEach((el) => { el.oninput = () => arr[+el.dataset.i][0] = el.value; });
      $(boxId).querySelectorAll(".kv-v").forEach((el) => { el.oninput = () => arr[+el.dataset.i][1] = el.value; });
      $(boxId).querySelectorAll(".kv-del").forEach((el) => { el.onclick = () => { arr.splice(+el.dataset.i, 1); renderKV(boxId, arr); }; });
    };

    $("addArg").onclick = () => { state.args.push(""); renderArgs(); };
    $("addEnv").onclick = () => { state.env.push(["", ""]); renderKV("envList", state.env); };
    $("addHdr").onclick = () => { state.headers.push(["", ""]); renderKV("hdrList", state.headers); };

    document.querySelectorAll(".tpl-pick").forEach((btn) => {
      btn.onclick = () => {
        const t = S.mcpTemplates[+btn.dataset.idx];
        $("fName").value = t.name;
        if (!$("fId").value) $("fId").value = "conn-" + t.name.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
        $("fDesc").value = t.description || "";
        $("fTr").value = t.transport || "stdio";
        $("fCmd").value = t.command || "";
        $("fUrl").value = t.url || "";
        state.args = [...(t.args || [])];
        state.env = Object.entries(t.env || {});
        state.headers = Object.entries(t.headers || {});
        renderArgs(); renderKV("envList", state.env); renderKV("hdrList", state.headers); syncVis();
      };
    });

    renderArgs(); renderKV("envList", state.env); renderKV("hdrList", state.headers); syncVis();
    $("mMcpNo").onclick = closeModal;
    $("mMcpSave").onclick = async () => {
      try {
        const payload = {
          id: $("fId").value.trim(), name: $("fName").value.trim() || $("fId").value.trim(),
          category: state.category, enabled: state.enabled, description: $("fDesc").value.trim(),
          transport: $("fTr").value,
        };
        if (payload.transport === "url") {
          payload.url = $("fUrl").value.trim();
          payload.headers = Object.fromEntries(state.headers.filter(([k]) => k.trim()));
        } else {
          payload.command = $("fCmd").value.trim();
          payload.args = state.args.filter((x) => x.trim() !== "");
          payload.env = Object.fromEntries(state.env.filter(([k]) => k.trim()));
        }
        S.mcpData = await api("/api/mcp/upsert", payload);
        closeModal(); renderMcp(); refreshBadge(); toast("已保存模块配置");
      } catch (e) { toast(e.message, "err"); }
    };
  }

  // ================ 5. 迁移与运维 ================
  async function loadOps() {
    const ck = await api("/api/checkpoints");
    S.checkpoints = ck.checkpoints || {};
    S.gitWorkspaces = ck.git_workspaces || [];
    if (!S.ckSelectedWs || !S.gitWorkspaces.includes(S.ckSelectedWs)) {
      S.ckSelectedWs = S.gitWorkspaces.includes(ck.primary) ? ck.primary : (S.gitWorkspaces[0] || "");
    }
    renderOps();
  }

  function colorDiff(diffText) {
    return esc(diffText).split("\n").map((ln) => {
      if (ln.startsWith("+") && !ln.startsWith("+++")) return `<span class="diff-add">${ln}</span>`;
      if (ln.startsWith("-") && !ln.startsWith("---")) return `<span class="diff-del">${ln}</span>`;
      if (ln.startsWith("@@") || ln.startsWith("diff --git")) return `<span class="diff-hunk">${ln}</span>`;
      return ln;
    }).join("\n");
  }

  function renderOps() {
    const ckList = [];
    for (const [ws, arr] of Object.entries(S.checkpoints || {})) {
      if (!Array.isArray(arr)) continue;
      for (const c of [...arr].reverse()) ckList.push({ ws, ...c });
    }
    const tile = (id, name, desc, btnText, primary = false) => `
      <div class="action-tile">
        <div class="action-info">
          <div class="action-name">${esc(name)}</div>
          <div class="action-desc">${esc(desc)}</div>
        </div>
        <button class="btn ${primary ? "btn-primary" : ""}" id="${id}">${esc(btnText)}</button>
      </div>`;

    $("mainArea").innerHTML = `
      <div class="page-head">
        <div><h1 class="page-title">跨端迁移与运维</h1><p class="page-desc">Antigravity / WorkBuddy 配置互通、环境体检、绿色打包与 Git 安全快照操作台</p></div>
        <div class="head-actions">
          <button class="btn" id="opsRefreshCk">刷新快照</button>
        </div>
      </div>

      <div class="card">
        <div class="ops-group-title">跨端协同（Antigravity / WorkBuddy）</div>
        <div class="action-grid">
          ${tile("tlExport", "导出 MCP 工具配置", "生成 Antigravity 与 WorkBuddy 可直接合并复用的 mcpServers JSON", "立即导出", true)}
          ${tile("tlHandoffPrompt", "复制会话交接指令", "切到 Antigravity 或 WorkBuddy 前发给 Gemini，生成 .agent-handoff/HANDOFF.md", "复制指令")}
        </div>

        <div class="ops-group-title">打包与环境维护</div>
        <div class="action-grid">
          ${tile("tlDoctor", "环境体检（Doctor）", "检查 Python、Node、RTK、Chrome、Word 与 OCR 状态", "开始体检")}
          ${tile("tlPack", "打包绿色便携版", "自动剔除登录态与敏感配置，生成可拷到其他电脑使用的 ZIP", "生成 ZIP")}
        </div>

        <div class="ops-group-title">目录与旧版清理</div>
        <div class="action-grid">
          ${tile("tlCfgDir", "配置目录（config）", "查看或修改 studio.json、policy.json、mcp-registry.json", "打开目录")}
          ${tile("tlScriptDir", "脚本目录（scripts）", "包含禁用旧 MCPBridge 开机任务的 cleanup-legacy-mcp-bridge.bat", "打开目录")}
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <div>
            <span>Git 安全快照操作台</span>
            <span style="font-size:12px;font-weight:400;color:var(--text-2);margin-left:8px">大改前无损存档当前未提交代码，改乱可查看差异并一键恢复</span>
          </div>
          <span class="tag">${ckList.length} 条</span>
        </div>

        <div class="toolbar" style="margin-bottom:12px">
          ${S.gitWorkspaces.length ? `
            <select class="select" id="ckWsSel" style="width:170px">
              ${S.gitWorkspaces.map((w) => `<option value="${esc(w)}" ${w === S.ckSelectedWs ? "selected" : ""}>@${esc(w)}</option>`).join("")}
            </select>
            <input class="input search-box" id="ckMsgIn" placeholder="快照备注（例如 重构登录前）" />
            <button class="btn btn-primary" id="ckCreateBtn">+ 创建快照</button>
          ` : '<span style="font-size:12.5px;color:var(--text-3)">当前已挂载的工作区均非 Git 仓库，挂载 Git 项目后可在此直接创建快照。</span>'}
        </div>

        ${ckList.length ? `<div class="item-list">${ckList.map((c) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span class="tag tag-primary">@${esc(c.ws)}</span>
                <span class="mono">${esc(c.id)}</span>
                <span>${esc(c.message || "安全快照")}</span>
              </div>
              <div class="item-sub">${esc(c.time)}</div>
            </div>
            <div class="item-actions">
              <button class="btn btn-sm ck-diff" data-ws="${esc(c.ws)}" data-id="${esc(c.id)}">查看差异</button>
              <button class="btn btn-sm ck-restore" data-ws="${esc(c.ws)}" data-id="${esc(c.id)}">恢复</button>
              <button class="btn btn-sm btn-danger ck-del" data-ws="${esc(c.ws)}" data-id="${esc(c.id)}">删除</button>
            </div>
          </div>`).join("")}</div>` : '<p style="color:var(--text-3);margin:0">暂无快照（仅当工作区有未提交改动时可创建）。</p>'}
      </div>`;

    $("opsRefreshCk").onclick = () => loadOps();
    $("tlExport").onclick = async () => {
      const r = await api("/api/tools/export-mcp", {});
      await api("/api/tools/open-dir", { target: "exported" });
      toast(`已导出 ${r.servers.length} 个模块到 state\\exported`);
    };
    $("tlHandoffPrompt").onclick = async () => {
      await api("/api/clipboard/copy", { text: "请按当前项目规约更新交接单（若有 conductor/tracks.md 仅写热切换指针，否则写清允许修改的文件白名单、红线与单条验证命令），可调用 core-coder.memory_and_skills(action='handoff_export') 落盘 .agent-handoff/HANDOFF.md，严禁写入密码或 Token；接棒端切入时默认先只读汇报、等我指令再动手。" });
      toast("已复制交接指令，发送给 Gemini 即可生成交接单");
    };
    $("tlCfgDir").onclick = () => api("/api/tools/open-dir", { target: "config" });
    $("tlScriptDir").onclick = () => api("/api/tools/open-dir", { target: "scripts" });
    $("tlDoctor").onclick = async () => {
      toast("正在运行环境体检…", "warn");
      const r = await api("/api/tools/doctor", {});
      openModal("环境体检结果", `<pre class="log-viewer" style="height:320px;min-height:200px">${esc(r.output)}</pre>`, `<button class="btn btn-primary" id="docOk">关闭</button>`, true);
      $("docOk").onclick = closeModal;
    };
    $("tlPack").onclick = async () => {
      toast("正在打包绿色便携版 ZIP，请稍候…", "warn");
      const r = await api("/api/tools/pack-portable", {});
      openModal("绿色版打包完成", `<pre class="log-viewer" style="height:220px;min-height:160px">${esc(r.output)}</pre>`, `<button class="btn btn-primary" id="pkOk">关闭</button>`);
      $("pkOk").onclick = closeModal;
    };

    if ($("ckWsSel")) $("ckWsSel").onchange = (e) => { S.ckSelectedWs = e.target.value; };
    if ($("ckCreateBtn")) {
      $("ckCreateBtn").onclick = async () => {
        try {
          const r = await api("/api/checkpoints/create", { workspace: $("ckWsSel").value, message: $("ckMsgIn").value.trim() });
          S.checkpoints = r.checkpoints || {};
          renderOps();
          toast(`已创建快照 ${r.created}`);
        } catch (e) { toast(e.message, "warn"); }
      };
    }
    document.querySelectorAll(".ck-diff").forEach((el) => {
      el.onclick = async () => {
        try {
          const r = await api("/api/checkpoints/diff", { workspace: el.dataset.ws, id: el.dataset.id });
          const content = r.diff ? colorDiff(r.diff) : '<span style="color:#9CA3AF">(当前工作区与该快照完全一致，无差异)</span>';
          openModal(`快照差异：@${el.dataset.ws} · ${el.dataset.id}`,
            `${r.stat ? `<pre class="mono" style="font-size:12px;color:var(--text-2);margin:0 0 10px;white-space:pre-wrap">${esc(r.stat)}</pre>` : ""}
             <pre class="diff-viewer mono">${content}</pre>`,
            `<button class="btn btn-primary" id="dfOk">关闭</button>`, true);
          $("dfOk").onclick = closeModal;
        } catch (e) { toast(e.message, "err"); }
      };
    });
    document.querySelectorAll(".ck-restore").forEach((el) => {
      el.onclick = async () => {
        if (!(await confirmDialog("恢复 Git 快照", `确定将 @${el.dataset.ws} 的已跟踪文件恢复到快照「${el.dataset.id}」吗？（恢复前会自动另存一个当前状态备份）`))) return;
        try {
          const r = await api("/api/checkpoints/restore", { workspace: el.dataset.ws, id: el.dataset.id });
          S.checkpoints = r.checkpoints || {};
          renderOps();
          toast(`已恢复到快照 ${r.restored}` + (r.backup ? `（原状态已备份为 ${r.backup}）` : ""));
        } catch (e) { toast(e.message, "err"); }
      };
    });
    document.querySelectorAll(".ck-del").forEach((el) => {
      el.onclick = async () => {
        const r = await api("/api/checkpoints/delete", { workspace: el.dataset.ws, id: el.dataset.id });
        S.checkpoints = r.checkpoints || {};
        renderOps(); toast("已删除快照记录");
      };
    });
  }

  // ================ 6. 运行日志 ================
  async function loadLogs() {
    const lg = await api(`/api/logs?source=${encodeURIComponent(S.logSource)}&q=${encodeURIComponent(S.logQuery)}&tail=260`);
    S.logLines = lg.lines || [];
    renderLogs();
  }

  function colorLine(ln) {
    let s = esc(ln);
    s = s.replace(/^(\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\])/, '<span class="log-ts">$1</span>');
    if (/BLOCKED|ERROR|FAIL|CRIT|Traceback|异常/i.test(ln)) s = `<span class="log-err">${s}</span>`;
    else if (/Successfully|ready|Listening|exit_code=0/i.test(ln)) s = `<span class="log-ok">${s}</span>`;
    return s;
  }

  function renderLogs() {
    const srcs = { audit: "操作审计", proxy: "Proxy 输出", proxy_err: "Proxy 错误", launcher: "启动器日志" };
    const shown = S.logOnlyErr
      ? S.logLines.filter((ln) => /BLOCKED|ERROR|FAIL|CRIT|Traceback|异常/i.test(ln))
      : S.logLines;

    $("mainArea").innerHTML = `
      <div class="page-head">
        <div><h1 class="page-title">运行日志</h1><p class="page-desc">审计与本地服务实时输出检索</p></div>
        <div class="head-actions">
          <button class="btn" id="lgCopy">复制日志</button>
          <button class="btn" id="lgOpenDir">打开日志目录</button>
          <button class="btn btn-danger" id="lgClear">清空当前日志</button>
        </div>
      </div>

      <div class="toolbar">
        <div class="chips">
          ${Object.entries(srcs).map(([k, v]) => `<button class="chip ${S.logSource === k ? "active" : ""}" data-src="${k}">${v}</button>`).join("")}
        </div>
        <input class="input search-box" placeholder="过滤关键字…" value="${esc(S.logQuery)}" id="lgSearch" />
        <button class="chip ${S.logOnlyErr ? "active" : ""}" id="lgErrOnly">仅看异常</button>
        <button class="chip ${S.logAuto ? "active" : ""}" id="lgAutoRefresh">自动刷新 (3s)</button>
        <button class="btn" id="lgRefresh">刷新</button>
      </div>

      <div class="log-viewer mono" id="logBox">${shown.length ? shown.map(colorLine).join("<br/>") : '<span style="color:#6B7280">(暂无匹配日志记录)</span>'}</div>`;

    const box = $("logBox"); box.scrollTop = box.scrollHeight;
    document.querySelectorAll(".chip[data-src]").forEach((el) => {
      el.onclick = () => { S.logSource = el.dataset.src; loadLogs(); };
    });
    $("lgSearch").oninput = (e) => { S.logQuery = e.target.value; loadLogs(); };
    $("lgErrOnly").onclick = () => { S.logOnlyErr = !S.logOnlyErr; renderLogs(); };
    $("lgAutoRefresh").onclick = () => {
      S.logAuto = !S.logAuto;
      stopLogAuto();
      if (S.logAuto) S.logTimer = setInterval(() => { if (S.tab === "logs") loadLogs(); }, 3000);
      renderLogs();
    };
    $("lgRefresh").onclick = () => loadLogs();
    $("lgCopy").onclick = async () => {
      if (!shown.length) return toast("当前没有可复制的日志", "warn");
      await api("/api/clipboard/copy", { text: shown.join("\n") });
      toast(`已复制 ${shown.length} 行日志`);
    };
    $("lgOpenDir").onclick = () => api("/api/tools/open-dir", { target: "logs" });
    $("lgClear").onclick = async () => {
      if (!(await confirmDialog("清空日志", `确定清空 ${srcs[S.logSource]} ？`))) return;
      await api("/api/logs/clear", { source: S.logSource }); loadLogs(); toast("日志已清空");
    };
  }

  // 启动轮询 & 首屏渲染
  refreshBadge();
  switchTab("overview");
  setInterval(() => refreshBadge(), 4000);
})();
