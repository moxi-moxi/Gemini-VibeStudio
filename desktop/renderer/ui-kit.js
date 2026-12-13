(() => {
  const ICON_MAP = { ok: '✓', warn: '!', err: '✕' };

  /**
   * HTML 字符安全转义，防范 XSS
   */
  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        default:
          return '&#39;';
      }
    });
  }

  /**
   * 顶部居中高质感 Toast 堆栈通知（在 Gemini Web 视图下同步派发给顶栏芯片以防被网页视图遮挡）
   */
  function showToast(message, tone = 'ok') {
    if (!message) return;
    try {
      window.dispatchEvent(new CustomEvent('vibe:toast', { detail: { message: String(message), tone } }));
    } catch {
      // ignore
    }
    const stack = document.getElementById('toastStack');
    if (!stack) return;

    while (stack.children.length >= 3) {
      stack.firstElementChild.remove();
    }

    const toast = document.createElement('div');
    toast.className = `vibe-toast ${tone}`;

    const icon = document.createElement('span');
    icon.className = 'vibe-toast-icon';
    icon.textContent = ICON_MAP[tone] || 'i';

    const msgEl = document.createElement('span');
    msgEl.className = 'vibe-toast-msg';
    msgEl.textContent = String(message);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'vibe-toast-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭提示');

    let timer = null;
    const dismiss = (ev) => {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (timer) clearTimeout(timer);
      if (toast.parentNode) toast.remove();
    };
    closeBtn.addEventListener('click', dismiss);

    toast.appendChild(icon);
    toast.appendChild(msgEl);
    toast.appendChild(closeBtn);
    stack.appendChild(toast);

    const ttl = tone === 'err' ? 5200 : tone === 'warn' ? 3800 : 2800;
    timer = setTimeout(dismiss, ttl);
  }

  let activeEscHandler = null;
  let activeOnClose = null;

  function isModalOpen() {
    const backdrop = document.getElementById('modalBackdrop');
    return Boolean(backdrop && !backdrop.hidden);
  }

  function closeModal() {
    const backdrop = document.getElementById('modalBackdrop');
    const wasOpen = Boolean(backdrop && !backdrop.hidden);
    if (backdrop) {
      backdrop.onmousedown = null;
      backdrop.onclick = null;
      backdrop.hidden = true;
      backdrop.textContent = '';
    }
    if (activeEscHandler) {
      window.removeEventListener('keydown', activeEscHandler);
      activeEscHandler = null;
    }
    const onCloseCb = activeOnClose;
    activeOnClose = null;
    if (wasOpen && window.vibeShell && typeof window.vibeShell.setModalOpen === 'function') {
      window.vibeShell.setModalOpen(false).catch(() => {});
    }
    if (typeof onCloseCb === 'function') {
      try {
        onCloseCb();
      } catch {
        // ignore
      }
    }
  }

  /**
   * 打开通用暗色高定模态框（全程禁用内联事件，严格符合 CSP；打开时自动隐藏底层 WebContentsView 防遮挡）
   */
  function openModal({
    title = '',
    bodyHtml = '',
    footerHtml = '',
    wide = false,
    closeOnBackdrop = true,
    onMount = null,
    onClose = null,
  } = {}) {
    const backdrop = document.getElementById('modalBackdrop');
    if (!backdrop) return null;

    closeModal();
    activeOnClose = typeof onClose === 'function' ? onClose : null;
    backdrop.hidden = false;
    if (window.vibeShell && typeof window.vibeShell.setModalOpen === 'function') {
      window.vibeShell.setModalOpen(true).catch(() => {});
    }
    backdrop.innerHTML = `
      <div class="vibe-modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">
        <div class="vibe-modal-head">
          <h3>${esc(title)}</h3>
          <button type="button" class="vibe-modal-x" id="vibeModalCloseX" aria-label="关闭弹窗">×</button>
        </div>
        <div class="vibe-modal-body" id="vibeModalBody">${bodyHtml}</div>
        ${footerHtml ? `<div class="vibe-modal-foot" id="vibeModalFoot">${footerHtml}</div>` : ''}
      </div>
    `;

    const closeX = document.getElementById('vibeModalCloseX');
    if (closeX) closeX.addEventListener('click', closeModal);

    let downOnBackdrop = false;
    backdrop.onmousedown = (e) => {
      downOnBackdrop = e.target === backdrop;
    };
    backdrop.onclick = (e) => {
      const shouldClose = Boolean(closeOnBackdrop && downOnBackdrop && e.target === backdrop);
      downOnBackdrop = false;
      if (shouldClose) closeModal();
    };

    activeEscHandler = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', activeEscHandler);

    if (typeof onMount === 'function') {
      onMount(backdrop);
    }
    return backdrop;
  }

  /**
   * 二次确认弹窗，替代原生 window.confirm（点遮罩或按 Esc 同样安全 resolve(false)）
   */
  function confirmDialog(title, message, danger = true, confirmText = '确认继续') {
    return new Promise((resolve) => {
      let settled = false;
      const finishOnly = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const done = (val) => {
        if (settled) return;
        settled = true;
        activeOnClose = null;
        closeModal();
        resolve(val);
      };

      const backdrop = openModal({
        title,
        bodyHtml: `<p class="modal-confirm-msg">${esc(message)}</p>`,
        footerHtml: `
          <button type="button" class="btn-ghost" id="vibeConfirmNo">取消</button>
          <button type="button" class="${danger ? 'btn-danger-solid' : 'btn-primary'}" id="vibeConfirmYes">${esc(confirmText || '确认继续')}</button>
        `,
        onClose: () => finishOnly(false),
        onMount: () => {
          const noBtn = document.getElementById('vibeConfirmNo');
          const yesBtn = document.getElementById('vibeConfirmYes');
          const closeX = document.getElementById('vibeModalCloseX');
          if (noBtn) noBtn.addEventListener('click', () => done(false));
          if (closeX) closeX.addEventListener('click', () => done(false));
          if (yesBtn) yesBtn.addEventListener('click', () => done(true));
        },
      });

      if (!backdrop) finishOnly(false);
    });
  }

  /**
   * 工具调用或写入操作的行级红绿 Diff 渲染
   */
  function renderDiffBox(diffPreview) {
    if (!diffPreview) return null;

    if (diffPreview.kind === 'command') {
      const box = document.createElement('div');
      box.className = 'cmd-review-box';
      const warn = document.createElement('div');
      warn.className = 'cmd-review-warn';
      warn.textContent = `⚠ ${diffPreview.warning}（@${diffPreview.workspace}）`;
      const code = document.createElement('pre');
      code.className = 'cmd-review-code';
      code.textContent = diffPreview.command || '';
      box.appendChild(warn);
      box.appendChild(code);
      return box;
    }

    if (diffPreview.kind === 'note') {
      const box = document.createElement('div');
      box.className = 'cmd-review-box';
      const warn = document.createElement('div');
      warn.className = 'cmd-review-warn';
      warn.textContent = `${diffPreview.displayPath}：${diffPreview.message}`;
      box.appendChild(warn);
      return box;
    }

    if (diffPreview.kind === 'diff') {
      const box = document.createElement('div');
      box.className = 'diff-box';

      const head = document.createElement('div');
      head.className = 'diff-box-head';
      const fp = document.createElement('span');
      fp.className = 'diff-file-path';
      fp.textContent = `${diffPreview.isNewFile ? '[新建] ' : ''}${diffPreview.displayPath}`;
      const counts = document.createElement('span');
      counts.className = 'diff-counts';
      const addSpan = document.createElement('span');
      addSpan.className = 'add';
      addSpan.textContent = `+${diffPreview.added || 0}`;
      const delSpan = document.createElement('span');
      delSpan.className = 'del';
      delSpan.textContent = `-${diffPreview.removed || 0}`;
      counts.appendChild(addSpan);
      counts.appendChild(delSpan);
      head.appendChild(fp);
      head.appendChild(counts);
      box.appendChild(head);

      const viewer = document.createElement('div');
      viewer.className = 'diff-viewer';
      const hunks = Array.isArray(diffPreview.hunks) ? diffPreview.hunks : [];
      for (const h of hunks) {
        for (const ln of h.lines || []) {
          const row = document.createElement('div');
          row.className = `diff-line ${ln.type}`;
          const num = document.createElement('span');
          num.className = 'diff-ln';
          num.textContent = ln.type === 'del' ? String(ln.oldLine || '') : String(ln.newLine || ln.oldLine || '');
          const sign = document.createElement('span');
          sign.className = 'diff-sign';
          sign.textContent = ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' ';
          const txt = document.createElement('span');
          txt.textContent = ln.text || '';
          row.appendChild(num);
          row.appendChild(sign);
          row.appendChild(txt);
          viewer.appendChild(row);
        }
      }
      box.appendChild(viewer);
      return box;
    }

    return null;
  }

  /**
   * 审计/Proxy 日志语法高亮渲染
   */
  function colorLogLine(line) {
    let s = esc(line);
    s = s.replace(/^(\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\])/, '<span class="log-ts">$1</span>');
    if (/BLOCKED|ERROR|FAIL|CRIT|Traceback|异常/i.test(line)) {
      return `<span class="log-err">${s}</span>`;
    }
    if (/Successfully|ready|Listening|exit_code=0|SYNCED/i.test(line)) {
      return `<span class="log-ok">${s}</span>`;
    }
    return s;
  }

  window.VibeUI = {
    esc,
    showToast,
    openModal,
    closeModal,
    isModalOpen,
    confirmDialog,
    renderDiffBox,
    colorLogLine,
  };
})();
