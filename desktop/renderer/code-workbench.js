(() => {
  const { esc, showToast, renderDiffBox, confirmDialog, openModal, closeModal } = window.VibeUI;

  const CIRC_CTX = 40.84;

  // 统一全工作台单色线性 SVG（齿轮与左侧导航设置按钮严格同款）
  const GEAR_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.8"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/></svg>';
  const FOLDER_PICK_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.5a1 1 0 0 1 1-1h3l1.3 1.5H13a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7Z"/></svg>';
  const UNBIND_WS_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.2h10a1 1 0 0 1 1 1v5.6a1 1 0 0 1-1 1H6.5L3.5 14v-2.2H3a1 1 0 0 1-1-1V5.2a1 1 0 0 1 1-1Z"/></svg>';
  const ALLOWLIST_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l5 2v4c0 3.2-2.1 5.6-5 6.4-2.9-.8-5-3.2-5-6.4v-4l5-2Z"/><path d="M5.8 8l1.5 1.5 3-3"/></svg>';

  const THINK_LABELS = {
    off: '关',
    low: '低',
    medium: '中',
    high: '高',
    max: '极致',
  };

  const SUB_CTX_OPTIONS = [
    { val: 65536, label: '64K' },
    { val: 131072, label: '128K' },
    { val: 200000, label: '200K' },
    { val: 262144, label: '256K' },
    { val: 400000, label: '400K' },
    { val: 1000000, label: '1M' },
  ];

  function normalizeMetaMatchText(s) {
    return String(s || '').toLowerCase().replace(/[\s_\-.:/()（）]+/g, '').trim();
  }

  function isRedundantModelDesc(desc, shownName, modelId) {
    const cleanDesc = String(desc || '').trim();
    if (!cleanDesc) return true;
    const normDesc = normalizeMetaMatchText(cleanDesc);
    if (normDesc.length < 8) return true;
    if (normDesc === normalizeMetaMatchText(shownName)) return true;
    if (modelId && normDesc === normalizeMetaMatchText(modelId)) return true;
    return false;
  }

  const PERM_OPTIONS = [
    { id: 'read_only', label: '仅只读', badge: '安全看代码', desc: '仅查阅文件与数据，禁止修改与执行命令' },
    { id: 'safe', label: '每次确认', badge: '推荐', desc: '修改文件或执行命令前弹窗对比确认' },
    { id: 'turbo', label: '自动执行', badge: '高效率', desc: '常规读写与构建测试自动推进' },
  ];

  const PERM_LABEL_MAP = {
    read_only: '仅只读',
    safe: '每次确认',
    turbo: '自动执行',
  };

  const SVG_ICONS = {
    export: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none"><path d="M8 10V2.5M5 5.5l3-3 3 3M3 12.5h10" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pin: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none"><path d="M8 2.2l1.7 3.5 3.8.5-2.7 2.7.6 3.8L8 10.9l-3.4 1.8.6-3.8-2.7-2.7 3.8-.5L8 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>',
    pinFilled: '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M8 2.2l1.7 3.5 3.8.5-2.7 2.7.6 3.8L8 10.9l-3.4 1.8.6-3.8-2.7-2.7 3.8-.5L8 2.2Z"/></svg>',
    rename: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none"><path d="M11.3 2.7l2 2-7.5 7.5-2.6.6.6-2.6 7.5-7.5Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>',
    del: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    copy: '<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none"><rect x="5.2" y="5.2" width="8" height="8" rx="1.4" stroke="currentColor" stroke-width="1.3"/><path d="M10.8 5.2V3.8A1.4 1.4 0 0 0 9.4 2.4H3.8A1.4 1.4 0 0 0 2.4 3.8v5.6a1.4 1.4 0 0 0 1.4 1.4h1.4" stroke="currentColor" stroke-width="1.3"/></svg>',
    retry: '<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none"><path d="M13.2 7.5A5.2 5.2 0 1 1 11.7 4.2M13.2 2.6v2.6h-2.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    file: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.25"/><path d="M9 2.3v3.3h3.3" stroke="currentColor" stroke-width="1.25"/></svg>',
  };

  function getAttachmentImageSrc(att) {
    if (!att) return '';
    if (att.previewUrl) return String(att.previewUrl);
    if (!att.path) return '';
    const norm = String(att.path).replace(/\\/g, '/');
    const encoded = encodeURI(norm).replace(/#/g, '%23').replace(/\?/g, '%3F');
    if (/^[A-Za-z]:\//.test(norm)) return `file:///${encoded}`;
    return encoded.startsWith('file://') ? encoded : `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
  }

  function openImagePreviewModal(title, src, gallery = [], startIndex = 0) {
    if (!src) return;
    const prev = document.getElementById('cwLightboxOverlay');
    if (prev) prev.remove();

    const galleryList = Array.isArray(gallery) && gallery.length > 1
      ? gallery.filter((g) => g && g.src)
      : [{ title, src }];
    let galleryIdx = Math.max(0, Math.min(galleryList.length - 1, Number(startIndex) || 0));
    const multi = galleryList.length > 1;

    const overlay = document.createElement('div');
    overlay.id = 'cwLightboxOverlay';
    overlay.className = 'cw-lightbox-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
      <div class="cw-lightbox-bar">
        <div class="cw-lightbox-meta">
          <span class="cw-lightbox-title" id="cwLbTitle" title="${esc(title || '图片预览')}">${esc(title || '图片预览')}</span>
          <span class="cw-lightbox-info" id="cwLbInfo">加载中...</span>
          ${multi ? '<span class="cw-lightbox-info" id="cwLbCounter"></span>' : ''}
        </div>
        <div class="cw-lightbox-actions">
          ${multi ? '<button type="button" class="cw-lightbox-btn" id="cwLbPrev" title="上一张 (←)">上一张</button><button type="button" class="cw-lightbox-btn" id="cwLbNext" title="下一张 (→)">下一张</button>' : ''}
          <button type="button" class="cw-lightbox-btn" id="cwLbCopy" title="复制图片到剪贴板">复制图片</button>
          <button type="button" class="cw-lightbox-btn" id="cwLbSave" title="另存为…">另存为</button>
          <button type="button" class="cw-lightbox-btn" id="cwLbToggleMode" hidden>1:1 原尺寸</button>
          <button type="button" class="cw-lightbox-close" id="cwLbClose" title="关闭 (Esc)" aria-label="关闭预览">×</button>
        </div>
      </div>
      <div class="cw-lightbox-stage" id="cwLbStage">
        <img class="cw-lightbox-img" id="cwLbImg" src="${esc(galleryList[galleryIdx].src)}" alt="${esc(galleryList[galleryIdx].title || '预览图片')}" draggable="false" />
      </div>
    `;
    document.body.appendChild(overlay);

    const stage = overlay.querySelector('#cwLbStage');
    const img = overlay.querySelector('#cwLbImg');
    const infoEl = overlay.querySelector('#cwLbInfo');
    const toggleBtn = overlay.querySelector('#cwLbToggleMode');
    const closeBtn = overlay.querySelector('#cwLbClose');
    const titleEl = overlay.querySelector('#cwLbTitle');
    const counterEl = overlay.querySelector('#cwLbCounter');
    const prevBtn = overlay.querySelector('#cwLbPrev');
    const nextBtn = overlay.querySelector('#cwLbNext');
    const copyBtn = overlay.querySelector('#cwLbCopy');
    const saveBtn = overlay.querySelector('#cwLbSave');

    let naturalW = 0;
    let naturalH = 0;
    let fitScale = 1;
    let scale = 1;
    let mode = 'fit'; // 'fit' | 'actual' | 'custom'
    let offsetX = 0;
    let offsetY = 0;

    let dragging = false;
    let dragMoved = false;
    let startX = 0;
    let startY = 0;
    let baseOffsetX = 0;
    let baseOffsetY = 0;

    function calcStageFit() {
      const availW = Math.max(240, window.innerWidth - 48);
      const availH = Math.max(200, window.innerHeight - 104);
      if (!naturalW || !naturalH) return { availW, availH, nextFit: 1 };
      return {
        availW,
        availH,
        nextFit: Math.min(1, availW / naturalW, availH / naturalH),
      };
    }

    function applyTransform() {
      if (!naturalW || !naturalH) return;
      const { availW, availH, nextFit } = calcStageFit();
      fitScale = nextFit;
      if (mode === 'fit') {
        scale = fitScale;
        offsetX = 0;
        offsetY = 0;
      } else if (mode === 'actual') {
        scale = 1;
      }

      const renderW = Math.round(naturalW * scale);
      const renderH = Math.round(naturalH * scale);
      const pannable = renderW > availW + 2 || renderH > availH + 2;
      if (!pannable) {
        offsetX = 0;
        offsetY = 0;
      }

      img.style.width = `${renderW}px`;
      img.style.height = `${renderH}px`;
      img.style.transform = `translate3d(${Math.round(offsetX)}px, ${Math.round(offsetY)}px, 0)`;
      img.classList.add('is-ready');
      img.classList.toggle('is-pannable', pannable);

      if (infoEl) {
        infoEl.textContent = `${naturalW} × ${naturalH} · ${Math.round(scale * 100)}%`;
      }
      if (toggleBtn) {
        if (fitScale >= 0.999 && Math.abs(scale - 1) < 0.01) {
          toggleBtn.hidden = false;
          toggleBtn.disabled = true;
          toggleBtn.textContent = '已为原尺寸';
        } else {
          toggleBtn.hidden = false;
          toggleBtn.disabled = false;
          toggleBtn.textContent = mode === 'fit' ? '1:1 原尺寸' : '适应窗口';
        }
      }
    }

    function closeLightbox() {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (overlay.parentNode) overlay.remove();
    }

    function onKeyDown(e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeLightbox();
      } else if (multi && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        e.stopPropagation();
        showAt(galleryIdx + (e.key === 'ArrowRight' ? 1 : -1));
      }
    }

    function showAt(nextIdx) {
      if (!multi) return;
      galleryIdx = (nextIdx + galleryList.length) % galleryList.length;
      const cur = galleryList[galleryIdx];
      naturalW = 0;
      naturalH = 0;
      mode = 'fit';
      offsetX = 0;
      offsetY = 0;
      img.classList.remove('is-ready');
      if (infoEl) infoEl.textContent = '加载中...';
      if (titleEl) {
        titleEl.textContent = cur.title || '图片预览';
        titleEl.title = cur.title || '图片预览';
      }
      if (counterEl) counterEl.textContent = `${galleryIdx + 1} / ${galleryList.length}`;
      img.alt = cur.title || '预览图片';
      img.src = cur.src;
    }

    function onResize() {
      applyTransform();
    }

    function onMouseMove(e) {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved = true;
      offsetX = baseOffsetX + dx;
      offsetY = baseOffsetY + dy;
      applyTransform();
    }

    function onMouseUp() {
      if (!dragging) return;
      dragging = false;
      img.classList.remove('is-dragging');
      if (dragMoved) {
        setTimeout(() => {
          dragMoved = false;
        }, 0);
      }
    }

    img.addEventListener('load', () => {
      naturalW = img.naturalWidth || 0;
      naturalH = img.naturalHeight || 0;
      mode = 'fit';
      offsetX = 0;
      offsetY = 0;
      applyTransform();
    });

    img.addEventListener('error', () => {
      if (infoEl) infoEl.textContent = '图片加载失败';
    });

    if (img.complete && img.naturalWidth > 0) {
      naturalW = img.naturalWidth;
      naturalH = img.naturalHeight;
      applyTransform();
    }

    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        if (toggleBtn.disabled) return;
        mode = mode === 'fit' ? 'actual' : 'fit';
        offsetX = 0;
        offsetY = 0;
        applyTransform();
      });
    }

    if (closeBtn) closeBtn.addEventListener('click', closeLightbox);
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const cur = galleryList[galleryIdx];
        const res = await window.vibeShell.copyImageFile(cur.src).catch((e) => ({ ok: false, error: (e && e.message) || '复制失败' }));
        showToast(res && res.ok ? '图片已复制到剪贴板' : (res && res.error) || '复制失败', res && res.ok ? 'ok' : 'warn');
      });
    }
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const cur = galleryList[galleryIdx];
        const res = await window.vibeShell.saveImageFileAs(cur.src, cur.title || '').catch((e) => ({ ok: false, error: (e && e.message) || '保存失败' }));
        if (res && res.ok) showToast('图片已保存');
        else if (res && !res.canceled) showToast((res && res.error) || '保存失败', 'warn');
      });
    }
    if (prevBtn) prevBtn.addEventListener('click', () => showAt(galleryIdx - 1));
    if (nextBtn) nextBtn.addEventListener('click', () => showAt(galleryIdx + 1));
    if (counterEl) counterEl.textContent = `${galleryIdx + 1} / ${galleryList.length}`;

    img.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (!naturalW || !naturalH || fitScale >= 0.999) return;
      mode = mode === 'fit' ? 'actual' : 'fit';
      offsetX = 0;
      offsetY = 0;
      applyTransform();
    });

    img.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !img.classList.contains('is-pannable')) return;
      e.preventDefault();
      dragging = true;
      dragMoved = false;
      startX = e.clientX;
      startY = e.clientY;
      baseOffsetX = offsetX;
      baseOffsetY = offsetY;
      img.classList.add('is-dragging');
    });

    if (stage) {
      stage.addEventListener(
        'wheel',
        (e) => {
          if (!naturalW || !naturalH) return;
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
          const minScale = Math.min(0.25, fitScale);
          const nextScale = Math.max(minScale, Math.min(3, scale * factor));
          if (Math.abs(nextScale - fitScale) < 0.025 && e.deltaY > 0) {
            mode = 'fit';
            offsetX = 0;
            offsetY = 0;
          } else {
            mode = 'custom';
            scale = nextScale;
          }
          applyTransform();
        },
        { passive: false }
      );
    }

    overlay.addEventListener('click', (e) => {
      if (dragMoved) return;
      if (e.target === overlay || e.target === stage) closeLightbox();
    });

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  /**
   * 健壮状态机 Markdown 解析器（CommonMark 代码围栏 + 行内代码隔离 + GFM 表格 + 列表/引用/安全链接）
   */
  function renderMarkdown(mdText) {
    const raw = String(mdText || '');
    if (!raw) return { html: '', codeBlocks: [] };

    const codeBlocks = [];

    const formatInlineSegment = (text) => {
      const withBrToken = text.replace(/<br\s*\/?>/gi, '\u0001BR\u0001');
      let out = esc(withBrToken);
      out = out.replace(/\u0001BR\u0001/g, '<br />');
      out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
        return `<a class="cw-md-link" href="#" data-ext-href="${url}" title="${url}">${label}</a>`;
      });
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/(^|[^\*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
      out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
      return out;
    };

    const formatInline = (str) => {
      const s = String(str || '');
      let res = '';
      let i = 0;
      let plainStart = 0;
      while (i < s.length) {
        if (s[i] === '`') {
          let tickLen = 1;
          while (s[i + tickLen] === '`') tickLen += 1;
          const opener = s.slice(i, i + tickLen);
          const closeIdx = s.indexOf(opener, i + tickLen);
          if (closeIdx !== -1 && !s.slice(i + tickLen, closeIdx).includes('\n')) {
            if (i > plainStart) {
              res += formatInlineSegment(s.slice(plainStart, i));
            }
            const codeText = s.slice(i + tickLen, closeIdx).trim();
            res += `<code class="cw-inline-code">${esc(codeText)}</code>`;
            i = closeIdx + tickLen;
            plainStart = i;
            continue;
          }
          i += tickLen;
        } else {
          i += 1;
        }
      }
      if (plainStart < s.length) {
        res += formatInlineSegment(s.slice(plainStart));
      }
      return res;
    };

    const splitTableCells = (line) => {
      let s = line.trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
      const cells = [];
      let cur = '';
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '|') {
          cur += '|';
          i += 1;
        } else if (s[i] === '|') {
          cells.push(cur.trim());
          cur = '';
        } else {
          cur += s[i];
        }
      }
      cells.push(cur.trim());
      return cells;
    };

    const isTableRow = (line) => {
      const t = line.trim();
      if (!t || !t.includes('|')) return false;
      return /^\|?.*\|/.test(t);
    };

    const parseTableAligns = (line) => {
      const t = line.trim();
      if (!t.includes('|') || !t.includes('-')) return null;
      const cells = splitTableCells(t);
      if (!cells.length) return null;
      const aligns = [];
      for (const c of cells) {
        if (!/^:?-{1,}:?$/.test(c)) return null;
        if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
        else if (c.endsWith(':')) aligns.push('right');
        else aligns.push('left');
      }
      return aligns;
    };

    const lines = raw.split(/\r?\n/);
    const out = [];
    let listTag = '';
    let quoteLines = [];
    let paraLines = [];

    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let fenceLang = 'text';
    let fenceLines = [];

    const flushPara = () => {
      if (!paraLines.length) return;
      out.push(`<p class="cw-md-p">${paraLines.map((ln) => formatInline(ln)).join('<br />')}</p>`);
      paraLines = [];
    };

    const flushList = () => {
      if (!listTag) return;
      out.push(`</${listTag}>`);
      listTag = '';
    };

    const flushQuote = () => {
      if (!quoteLines.length) return;
      out.push(`<blockquote class="cw-md-quote">${quoteLines.map((ln) => formatInline(ln)).join('<br />')}</blockquote>`);
      quoteLines = [];
    };

    const flushFence = () => {
      const code = fenceLines.join('\n');
      codeBlocks.push({ lang: fenceLang, code });
      out.push(
        `<div class="cw-code-block"><div class="cw-code-head"><span class="mono">${esc(fenceLang)}</span><button type="button" class="cw-copy-code-btn" title="复制代码">复制</button></div><pre><code>${esc(code)}</code></pre></div>`
      );
      inFence = false;
      fenceChar = '';
      fenceLen = 0;
      fenceLang = 'text';
      fenceLines = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (inFence) {
        const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(line)) {
          flushFence();
        } else {
          fenceLines.push(line);
        }
        continue;
      }

      const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        const fenceTok = openMatch[1];
        const rest = openMatch[2] || '';
        if (!(fenceTok[0] === '`' && rest.includes('`'))) {
          flushPara();
          flushList();
          flushQuote();
          inFence = true;
          fenceChar = fenceTok[0];
          fenceLen = fenceTok.length;
          fenceLang = (rest.trim().split(/\s+/)[0]) || 'text';
          fenceLines = [];
          continue;
        }
      }

      const trimmed = line.trim();

      if (!trimmed) {
        flushPara();
        flushList();
        flushQuote();
        continue;
      }

      if (isTableRow(trimmed) && i + 1 < lines.length) {
        const aligns = parseTableAligns(lines[i + 1]);
        if (aligns) {
          flushPara();
          flushList();
          flushQuote();
          const headers = splitTableCells(trimmed);
          i += 1;
          const rows = [];
          while (i + 1 < lines.length && lines[i + 1].trim() && isTableRow(lines[i + 1])) {
            if (/^\s{0,3}(`{3,}|~{3,})/.test(lines[i + 1])) break;
            i += 1;
            rows.push(splitTableCells(lines[i]));
          }
          const colCount = Math.max(headers.length, aligns.length);
          const thHtml = Array.from({ length: colCount }, (_, idx) => {
            const al = aligns[idx] || 'left';
            return `<th style="text-align:${al};">${formatInline(headers[idx] || '')}</th>`;
          }).join('');
          const trHtml = rows
            .map(
              (r) =>
                `<tr>${Array.from({ length: colCount }, (_, idx) => {
                  const al = aligns[idx] || 'left';
                  return `<td style="text-align:${al};">${formatInline(r[idx] || '')}</td>`;
                }).join('')}</tr>`
            )
            .join('');
          out.push(
            `<div class="cw-md-table-wrap"><table class="cw-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`
          );
          continue;
        }
      }

      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(trimmed)) {
        flushPara();
        flushList();
        flushQuote();
        out.push('<hr class="cw-md-hr" />');
        continue;
      }

      const headMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headMatch) {
        flushPara();
        flushList();
        flushQuote();
        const lv = headMatch[1].length;
        out.push(`<h${lv} class="cw-md-h cw-md-h${lv}">${formatInline(headMatch[2])}</h${lv}>`);
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        flushPara();
        flushList();
        quoteLines.push(trimmed.replace(/^>\s?/, ''));
        continue;
      }
      flushQuote();

      const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
      if (ulMatch) {
        flushPara();
        if (listTag !== 'ul') {
          flushList();
          out.push('<ul class="cw-md-ul">');
          listTag = 'ul';
        }
        out.push(`<li>${formatInline(ulMatch[1])}</li>`);
        continue;
      }

      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        flushPara();
        if (listTag !== 'ol') {
          flushList();
          out.push('<ol class="cw-md-ol">');
          listTag = 'ol';
        }
        out.push(`<li>${formatInline(olMatch[1])}</li>`);
        continue;
      }

      flushList();
      paraLines.push(trimmed);
    }

    if (inFence) flushFence();
    flushPara();
    flushQuote();
    flushList();

    return { html: out.join(''), codeBlocks };
  }

  function extractHandoffImport(m) {
    if (!m || m.role !== 'user') return null;
    if (m.kind === 'handoff-import' && m.meta) {
      return {
        sourceLabel: m.meta.sourceLabel || '.agent-handoff/HANDOFF.md',
        title: m.meta.title || '跨端交接单',
        charCount: m.meta.charCount || String(m.meta.rawContent || m.text || '').length,
        rawContent: m.meta.rawContent || m.text || '',
      };
    }
    const raw = String(m.text || '').trim();
    if (!raw.startsWith('已导入跨端交接单')) return null;
    const firstNewline = raw.indexOf('\n');
    const firstLine = firstNewline >= 0 ? raw.slice(0, firstNewline) : raw;
    const body = firstNewline >= 0 ? raw.slice(firstNewline + 1).trim() : raw;
    const srcMatch = firstLine.match(/来源[：:]\s*([^）)]+)/);
    const titleMatch = body.match(/^#\s+(.+)$/m);
    return {
      sourceLabel: (srcMatch && srcMatch[1].trim()) || '.agent-handoff/HANDOFF.md',
      title: (titleMatch && titleMatch[1].trim()) || '跨端交接单',
      charCount: body.length || raw.length,
      rawContent: body || raw,
    };
  }

  function folderDisplayName(wsRowOrAlias) {
    if (!wsRowOrAlias) return '';
    if (typeof wsRowOrAlias === 'string') return wsRowOrAlias;
    if (wsRowOrAlias.path) {
      const parts = String(wsRowOrAlias.path).split(/[\\/]/).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
    return wsRowOrAlias.alias || '';
  }

  function createCodeWorkbench({
    onOpenStudio,
    onOpenWebView,
    onOpenRightReview,
    onSyncPendingCount,
    onActiveSessionChanged,
  } = {}) {
    const els = {
      root: document.getElementById('codeWorkbench'),
      sidebar: document.getElementById('sessionSidebar'),
      btnNewSession: document.getElementById('btnNewSession'),
      btnSidebarImport: document.getElementById('btnSidebarImportHandoff'),
      btnSessionSearchToggle: document.getElementById('btnSessionSearchToggle'),
      btnSidebarCollapse: document.getElementById('btnSidebarCollapse'),
      btnSidebarExpand: document.getElementById('btnSidebarExpand'),
      ssSearchWrap: document.getElementById('ssSearchWrap'),
      sessionSearch: document.getElementById('cwSessionSearch'),
      sessionList: document.getElementById('cwSessionList'),
      sessionTitle: document.getElementById('cwSessionTitle'),
      btnExportHandoff: document.getElementById('btnCwExportHandoff'),
      todoDock: document.getElementById('cwTodoDock'),
      messages: document.getElementById('cwMessages'),
      composerBox: document.getElementById('cwComposerBox'),
      atPopover: document.getElementById('cwAtPopover'),
      slashPopover: document.getElementById('cwSlashPopover'),
      queueBar: document.getElementById('cwQueueBar'),
      attachments: document.getElementById('cwAttachments'),
      promptInput: document.getElementById('cwPromptInput'),
      btnWorkspacePicker: document.getElementById('btnCwWorkspacePicker'),
      workspaceLabel: document.getElementById('cwWorkspaceLabel'),
      workspacePopover: document.getElementById('cwWorkspacePopover'),
      btnPermPicker: document.getElementById('btnCwPermPicker'),
      permLabel: document.getElementById('cwPermLabel'),
      permPopover: document.getElementById('cwPermPopover'),
      btnModelPicker: document.getElementById('btnCwModelPicker'),
      engineDot: document.getElementById('cwEngineDot'),
      modelLabel: document.getElementById('cwModelLabel'),
      modelThinkTag: document.getElementById('cwModelThinkTag'),
      modelPopover: document.getElementById('cwModelPopover'),
      btnAttach: document.getElementById('btnCwAttach'),
      btnContextMeter: document.getElementById('btnCwContextMeter'),
      ctxRingArc: document.getElementById('cwCtxRingArc'),
      ctxPctText: document.getElementById('cwCtxPctText'),
      contextPopover: document.getElementById('cwContextPopover'),
      btnQuotaMeter: document.getElementById('btnCwQuotaMeter'),
      apiQuotaArc: document.getElementById('cwApiQuotaArc'),
      quotaPctText: document.getElementById('cwQuotaPctText'),
      quotaPopover: document.getElementById('cwQuotaPopover'),
      btnSend: document.getElementById('btnCwSend'),
      btnStop: document.getElementById('btnCwStop'),
    };

    let initialized = false;
    let sessions = [];
    let activeSession = null;
    let engineConfig = {};
    let quotaSummary = {};
    let modelCatalog = { apiModels: [], compatModels: [], compatProviders: [], customModels: [], thinkingLevels: [] };
    let secretStatus = { hasGeminiApiKey: false };
    let workspaceState = { workspaces: [], mounted: [], primary: '', presets: {} };
    let pendingAttachments = [];
    let openPopover = ''; // '' | 'workspace' | 'perm' | 'model' | 'context' | 'quota'
    let modelSecondaryOpen = false;
    let modelHoverTimer = null;
    let modelLeaveTimer = null;
    let modelPreviewId = '';
    let modelSubCardVisible = false;
    let modelThinkSeq = 0;
    let modelCtxSeq = 0;
    let wsPopoverSeq = 0;
    let modelFetchSeq = 0;
    let wsSearchQuery = '';
    let currentShellSnap = null;
    let showAllSessions = false;
    let editingUserMsgId = '';
    let exportingHandoff = false;
    let compactingSession = false;
    const detailsOpenState = new Map();
    const sessionDrafts = new Map(); // sessionId -> { text, attachments }
    const sessionQueues = new Map(); // sessionId -> Array<{ id, text, attachments }>
    let todoDockExpanded = false;
    let todoDismissedKey = '';
    const questionDrafts = new Map(); // questionId -> { items: [{ selected: Set, customText: '' }] }

    // @ 文件引用自动补全状态
    let atOpen = false;
    let atFiles = [];
    let atIndex = 0;
    let atMatchRange = null; // { start, end }
    let atDebounceTimer = null;
    let atSearchReqSeq = 0;

    // / 斜杠指令与技能自动补全状态
    let slashOpen = false;
    let slashItems = [];
    let slashFiltered = [];
    let slashIndex = 0;
    let slashMatchRange = null;
    let slashLoadedKey = '';

    function formatTokens(n) {
      const v = Number(n) || 0;
      if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
      if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
      return String(v);
    }

    function formatRelativeTime(isoStr) {
      if (!isoStr) return '';
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return '';
      const diffMs = Math.max(0, Date.now() - d.getTime());
      const mins = Math.floor(diffMs / 60000);
      if (mins < 1) return '刚刚';
      if (mins < 60) return `${mins}分钟前`;
      const hours = Math.floor(mins / 60);
      if (hours < 24) return `${hours}小时前`;
      const days = Math.floor(hours / 24);
      if (days < 7) return `${days}天前`;
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${mm}/${dd}`;
    }

    function findWorkspaceMeta(alias) {
      if (!alias) return null;
      const list = (workspaceState && workspaceState.workspaces) || (currentShellSnap && currentShellSnap.workspaceRows) || [];
      return list.find((w) => w && w.alias === alias) || null;
    }

    function emitActiveSessionChanged() {
      if (typeof onActiveSessionChanged === 'function') {
        const wsMeta = activeSession && activeSession.workspace ? findWorkspaceMeta(activeSession.workspace) : null;
        onActiveSessionChanged(activeSession, wsMeta);
      }
    }

    function isCompatModelId(modelId) {
      return String(modelId || '').trim().startsWith('compat:');
    }

    function findCompatModelMeta(modelId) {
      const clean = String(modelId || '').trim();
      if (!clean.startsWith('compat:')) return null;
      const list = Array.isArray(modelCatalog.compatModels) ? modelCatalog.compatModels : [];
      return list.find((m) => m && m.id === clean) || null;
    }

    function extractCompatRawName(modelId) {
      const s = String(modelId || '').trim();
      if (!s.startsWith('compat:')) return s;
      const rest = s.slice(7);
      const sep = rest.indexOf(':');
      return sep > 0 && sep < rest.length - 1 ? rest.slice(sep + 1) : s;
    }

    function formatDisplayModelName(modelId) {
      const raw = String(modelId || '').trim();
      if (isCompatModelId(raw)) {
        const compatMeta = findCompatModelMeta(raw);
        if (compatMeta) return compatMeta.rawModelId || compatMeta.label || extractCompatRawName(raw);
        return extractCompatRawName(raw);
      }
      const clean = raw.replace(/^models\//, '');
      const pool = modelCatalog.apiModels || [];
      const matched = pool.find((m) => m.id === clean);
      if (matched && matched.label) return matched.label;
      return clean;
    }

    function isThinkingConfigurable(engine, modelId) {
      if (engine === 'openai-compat' || isCompatModelId(modelId)) {
        const compatMeta = findCompatModelMeta(modelId);
        return Boolean(compatMeta && compatMeta.supportsThinking);
      }
      if (engine !== 'api') return false;
      const clean = String(modelId || '').replace(/^models\//, '');
      const matched = (modelCatalog.apiModels || []).find((m) => m.id === clean);
      if (matched && typeof matched.supportsThinking === 'boolean') {
        return matched.supportsThinking;
      }
      return /gemini-(2\.5|3|4)/i.test(clean);
    }

    function formatCompactCtxLimit(val) {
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

    function isDeepSeekModelMeta(engineName, meta, modelId) {
      if (engineName !== 'openai-compat') return false;
      const raw = String((meta && meta.rawModelId) || modelId || '').toLowerCase();
      if (meta && String(meta.preset || '').toLowerCase() === 'deepseek') return true;
      if (meta && /api\.deepseek\.com/i.test(String(meta.baseUrl || ''))) return true;
      return /deepseek-(flash|v4)/i.test(raw);
    }

    function getSupportedThinkLevelsForModel(engineName, meta, modelId) {
      if (!isThinkingConfigurable(engineName, modelId)) return [];
      if (isDeepSeekModelMeta(engineName, meta, modelId)) {
        return [
          { id: 'off', label: '关闭', desc: '非思考模式（默认输出上限 8K）' },
          { id: 'low', label: '低', desc: '轻度思考（高响应速度与低开销）' },
          { id: 'high', label: '高', desc: '标准深度思考（默认 64K 输出）' },
          { id: 'max', label: '极致', desc: '最高深度长链推理 · 默认 128K 输出' },
        ];
      }
      if (engineName === 'api') {
        if (/gemini-4/i.test(String(modelId || ''))) {
          return [
            { id: 'off', label: '关闭', desc: '最快响应（最低思考开销）' },
            { id: 'low', label: '低', desc: '轻量推理' },
            { id: 'medium', label: '中', desc: '速度与质量均衡' },
            { id: 'high', label: '高', desc: '深度思考推理' },
            { id: 'max', label: '极致', desc: '超高深度长链推理 · Extra High (XHIGH)' },
          ];
        }
        return [
          { id: 'off', label: '关闭', desc: '最快直出（轻量或关闭思考）' },
          { id: 'low', label: '低', desc: '轻量推理' },
          { id: 'medium', label: '中', desc: '速度与质量均衡' },
          { id: 'high', label: '高', desc: '深度思考推理' },
        ];
      }
      return [
        { id: 'off', label: '关闭', desc: '发送 reasoning_effort: none' },
        { id: 'low', label: '低', desc: '低思考深度' },
        { id: 'medium', label: '中', desc: '均衡思考深度' },
        { id: 'high', label: '高', desc: '高深度思考' },
        { id: 'max', label: '极致', desc: '最大深度（遇不兼容服务商自动降级 high）' },
      ];
    }

    function resolveRememberedThinkLevel(engineName, modelId, meta, curActiveModel, curActiveThink) {
      const levels = getSupportedThinkLevelsForModel(engineName, meta, modelId);
      if (levels.length === 0) return '';
      const validIds = new Set(levels.map((l) => l.id));
      const prefs =
        (modelCatalog && modelCatalog.modelThinkingPrefs) ||
        (engineConfig && engineConfig.modelThinkingPrefs) ||
        {};
      let candidate = '';
      if (curActiveModel && modelId === curActiveModel && curActiveThink) {
        candidate = String(curActiveThink).toLowerCase();
      } else if (prefs && prefs[modelId]) {
        candidate = String(prefs[modelId]).toLowerCase();
      } else if (isDeepSeekModelMeta(engineName, meta, modelId)) {
        candidate = 'high';
      } else {
        candidate = String((engineConfig && engineConfig.thinkingLevel) || 'medium').toLowerCase();
      }
      if (validIds.has(candidate)) return candidate;
      if (candidate === 'max' && validIds.has('high')) return 'high';
      if (candidate === 'medium' && validIds.has('high')) return 'high';
      if (validIds.has('medium')) return 'medium';
      return levels[levels.length - 1].id;
    }

    function renderSessionSidebar() {
      if (!els.sessionList) return;
      const q = (els.sessionSearch && els.sessionSearch.value ? els.sessionSearch.value : '').trim().toLowerCase();
      const filtered = sessions.filter((s) => {
        if (!q) return true;
        const meta = findWorkspaceMeta(s.workspace);
        const dirName = meta ? folderDisplayName(meta) : '';
        return `${s.title || ''} ${s.workspace || ''} ${dirName}`.toLowerCase().includes(q);
      });

      if (!filtered.length) {
        els.sessionList.innerHTML = `<div class="empty-hint">${q ? '没有匹配的会话' : '暂无会话，点击上方「新建会话」开始'}</div>`;
        return;
      }

      const pinnedList = filtered.filter((s) => s.pinned);
      const recentAll = filtered.filter((s) => !s.pinned);
      const isSearching = Boolean(q);
      const limit = isSearching || showAllSessions ? recentAll.length : 8;
      const recentVisible = recentAll.slice(0, limit);
      const hiddenCount = Math.max(0, recentAll.length - recentVisible.length);

      const activeId = activeSession ? activeSession.id : '';
      const renderItems = (items) =>
        items
          .map((s) => {
            const isActive = s.id === activeId;
            const meta = findWorkspaceMeta(s.workspace);
            const wsName = meta ? folderDisplayName(meta) : s.workspace;
            const wsTooltip = meta && meta.path ? `${meta.path} (@${s.workspace})` : (s.workspace ? `@${s.workspace}` : '');
            const permText = PERM_LABEL_MAP[s.permissionMode] || '每次确认';
            const timeText = formatRelativeTime(s.updatedAt);
            return `
              <div class="ss-item${isActive ? ' active' : ''}" data-ss-id="${esc(s.id)}" title="${esc(s.title || '新会话')}${wsTooltip ? ` · ${esc(wsTooltip)}` : ''} (${esc(permText)})">
                <div class="ss-item-main">
                  <span class="ss-item-title">${s.isRunning ? '<span class="ss-run-dot"></span>' : ''}<span class="ss-item-title-text">${esc(s.title || '新会话')}</span></span>
                  ${wsName ? `<span class="ss-item-ws" title="${esc(wsTooltip)}">${esc(wsName)}</span>` : ''}
                </div>
                <div class="ss-item-right">
                  <span class="ss-item-time">${esc(timeText)}</span>
                  <div class="ss-item-actions">
                    <button type="button" class="ss-act-btn" data-ss-act="export" data-ss-id="${esc(s.id)}" title="AI 提纯全量对话（含任务清单与 AGENTS.md 约束）导出 HANDOFF.md（仅更新交接单；需同步 TASKS/MEMORY 请直接发口令）">${SVG_ICONS.export}</button>
                    <button type="button" class="ss-act-btn${s.pinned ? ' is-pinned' : ''}" data-ss-act="pin" data-ss-id="${esc(s.id)}" title="${s.pinned ? '取消置顶' : '置顶'}">${s.pinned ? SVG_ICONS.pinFilled : SVG_ICONS.pin}</button>
                    <button type="button" class="ss-act-btn" data-ss-act="rename" data-ss-id="${esc(s.id)}" title="重命名">${SVG_ICONS.rename}</button>
                    <button type="button" class="ss-act-btn" data-ss-act="delete" data-ss-id="${esc(s.id)}" title="删除">${SVG_ICONS.del}</button>
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

      let html = '';
      if (pinnedList.length) {
        html += `<div class="ss-group-title">置顶</div>${renderItems(pinnedList)}`;
      }
      if (recentVisible.length) {
        html += `<div class="ss-group-title">最近</div>${renderItems(recentVisible)}`;
      }
      if (!isSearching && recentAll.length > 8) {
        html += `<button type="button" class="ss-more-btn" id="btnSessionsToggleMore">${
          hiddenCount > 0 ? `查看更多 (${hiddenCount})` : '收起部分会话'
        }</button>`;
      }

      els.sessionList.innerHTML = html;

      els.sessionList.querySelectorAll('.ss-item').forEach((row) => {
        row.addEventListener('click', (e) => {
          if (e.target.closest('.ss-act-btn')) return;
          selectSession(row.dataset.ssId);
        });
      });

      els.sessionList.querySelectorAll('.ss-act-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = btn.dataset.ssId;
          const act = btn.dataset.ssAct;
          const item = sessions.find((x) => x.id === id);
          if (act === 'export') {
            await exportSpecificSession(id, btn);
          } else if (act === 'pin' && item) {
            await window.vibeShell.pinCodeSession(id, !item.pinned);
            await refreshSessionsList();
          } else if (act === 'rename' && item) {
            openRenameSessionModal(item);
          } else if (act === 'delete') {
            if (await confirmDialog('删除此会话', '删除后该会话历史与截图附件将不可恢复，确认删除？', true, '确认删除')) {
              const delRes = await window.vibeShell.deleteCodeSession(id);
              sessionDrafts.delete(id);
              if (delRes && delRes.replacementSession) {
                activeSession = delRes.replacementSession;
                restoreSessionDraft(activeSession.id);
              } else if (activeSession && activeSession.id === id) {
                activeSession = null;
                restoreSessionDraft('');
              }
              await refreshSessionsList(true);
            }
          }
        });
      });

      const moreBtn = document.getElementById('btnSessionsToggleMore');
      if (moreBtn) {
        moreBtn.addEventListener('click', () => {
          showAllSessions = !showAllSessions;
          renderSessionSidebar();
        });
      }
    }

    function openRenameSessionModal(item) {
      openModal({
        title: '重命名会话',
        closeOnBackdrop: false,
        bodyHtml: `<input id="cwRenameInput" class="sc-input" type="text" value="${esc(item.title || '')}" placeholder="输入新的会话标题..." />`,
        footerHtml: `
          <button type="button" class="btn-ghost" id="mCwRenameCancel">取消</button>
          <button type="button" class="btn-primary-sm" id="mCwRenameOk">保存</button>
        `,
        onMount: () => {
          const inp = document.getElementById('cwRenameInput');
          const cancelBtn = document.getElementById('mCwRenameCancel');
          const okBtn = document.getElementById('mCwRenameOk');
          const submit = async () => {
            const val = (inp && inp.value ? inp.value : '').trim();
            if (val) {
              await window.vibeShell.renameCodeSession(item.id, val);
              if (activeSession && activeSession.id === item.id) {
                activeSession.title = val;
                renderHeader();
              }
              await refreshSessionsList();
            }
            closeModal();
          };
          if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
          if (okBtn) okBtn.addEventListener('click', submit);
          if (inp) {
            inp.focus();
            inp.select();
            inp.addEventListener('keydown', (e) => {
              if (e.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            });
          }
        },
      });
    }

    function startInlineHeaderRename() {
      if (!activeSession || !els.sessionTitle || !els.sessionTitle.parentNode) return;
      if (document.getElementById('cwInlineTitleInput')) return;
      const curTitle = activeSession.title || '新会话';
      const input = document.createElement('input');
      input.id = 'cwInlineTitleInput';
      input.type = 'text';
      input.className = 'cw-title-edit-input';
      input.value = curTitle;

      els.sessionTitle.hidden = true;
      els.sessionTitle.parentNode.insertBefore(input, els.sessionTitle.nextSibling);
      input.focus();
      input.select();

      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const nextVal = input.value.trim();
        input.remove();
        els.sessionTitle.hidden = false;
        if (save && nextVal && nextVal !== curTitle) {
          await window.vibeShell.renameCodeSession(activeSession.id, nextVal);
          activeSession.title = nextVal;
          renderHeader();
          await refreshSessionsList();
        }
      };

      input.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
    }

    function renderHeader() {
      if (els.sessionTitle) {
        els.sessionTitle.textContent = (activeSession && activeSession.title) || '新会话';
      }
    }

    function renderComposerControls() {
      const wsAlias = (activeSession && activeSession.workspace) || '';
      const extras = (activeSession && Array.isArray(activeSession.extraWorkspaces)) ? activeSession.extraWorkspaces : [];
      const wsMeta = wsAlias ? findWorkspaceMeta(wsAlias) : null;
      const folderName = wsMeta ? folderDisplayName(wsMeta) : wsAlias;
      if (els.workspaceLabel) {
        els.workspaceLabel.textContent = folderName
          ? (extras.length ? `${folderName} +${extras.length}` : folderName)
          : '选择文件夹';
      }
      if (els.btnWorkspacePicker) {
        els.btnWorkspacePicker.title = wsMeta && wsMeta.path
          ? `当前项目：${wsMeta.path}${extras.length ? `（参考目录：${extras.join(', ')}）` : ''}`
          : '点击选择当前会话绑定的本地项目文件夹';
        els.btnWorkspacePicker.classList.toggle('has-value', Boolean(folderName));
      }

      const perm = (activeSession && PERM_LABEL_MAP[activeSession.permissionMode]) ? activeSession.permissionMode : 'safe';
      if (els.permLabel) {
        els.permLabel.textContent = PERM_LABEL_MAP[perm];
      }
      if (els.btnPermPicker) {
        els.btnPermPicker.dataset.perm = perm;
      }

      const rawModel = (activeSession && activeSession.model) || '';
      const model =
        (rawModel && rawModel !== 'auto-gemini-3' ? rawModel : engineConfig.defaultApiModel) ||
        'gemini-4-neon';
      const engine = isCompatModelId(model) ? 'openai-compat' : 'api';
      const compatMeta = engine === 'openai-compat' ? findCompatModelMeta(model) : null;
      const thinking = (activeSession && activeSession.thinkingLevel) || engineConfig.thinkingLevel || 'medium';

      if (els.engineDot) {
        els.engineDot.className = engine === 'openai-compat' ? 'cw-engine-dot compat' : 'cw-engine-dot api';
      }
      if (els.modelLabel) {
        els.modelLabel.textContent = formatDisplayModelName(model);
      }
      const showThink = isThinkingConfigurable(engine, model);
      const thinkName = THINK_LABELS[thinking] || '中';
      if (els.modelThinkTag) {
        els.modelThinkTag.hidden = !showThink;
        els.modelThinkTag.textContent = showThink ? thinkName : '';
      }
      if (els.btnModelPicker) {
        const displayFull = compatMeta
          ? `${compatMeta.rawModelId || compatMeta.label}（${compatMeta.providerName} · 兼容 OpenAI）`
          : model;
        els.btnModelPicker.title = showThink
          ? `当前模型：${displayFull}（思考档位：${thinkName}，点击切换）`
          : `当前模型：${displayFull}（点击切换）`;
      }

      const isStreaming = Boolean(
        activeSession &&
          Array.isArray(activeSession.messages) &&
          activeSession.messages.some((m) => m.status === 'streaming')
      );
      if (els.btnSend && els.btnStop) {
        els.btnSend.hidden = false;
        els.btnSend.classList.toggle('is-queue', isStreaming);
        els.btnSend.title = isStreaming
          ? '加入待发队列 (Enter) · 本轮完成后自动发送'
          : '发送 (Enter)';
        els.btnStop.hidden = !isStreaming;
      }
      if (els.promptInput) {
        els.promptInput.placeholder = isStreaming
          ? '执行中可继续输入并按 Enter 加入待发队列（支持随时插队或取消）'
          : '输入指令（/ 技能与指令 · @ 引用文件 · Ctrl+V 贴图 · Enter 发送）';
      }
    }

    function renderQueueBar() {
      if (!els.queueBar) return;
      const sid = activeSession ? activeSession.id : '';
      const queue = sid && Array.isArray(sessionQueues.get(sid)) ? sessionQueues.get(sid) : [];
      if (!queue.length) {
        els.queueBar.hidden = true;
        els.queueBar.innerHTML = '';
        return;
      }
      els.queueBar.hidden = false;
      els.queueBar.innerHTML = queue
        .map((q, idx) => {
          const attsCount = Array.isArray(q.attachments) ? q.attachments.length : 0;
          const cleanText = String(q.text || '').trim();
          const labelCore = cleanText ? firstReadableLine(cleanText, 120) : `仅附件（${attsCount} 项）`;
          const fullLabel = cleanText && attsCount > 0 ? `${labelCore} · 📎${attsCount}` : labelCore;
          return `
            <div class="cw-queue-item" data-q-id="${esc(q.id)}">
              <span class="cw-queue-badge">排队 ${idx + 1}</span>
              <span class="cw-queue-text" title="${esc(cleanText || fullLabel)}">${esc(fullLabel)}</span>
              <div class="cw-queue-actions">
                <button type="button" class="btn-mini-ghost cw-q-interrupt" data-q-id="${esc(q.id)}" title="立即中止当前轮次并优先执行此条">立即插队</button>
                <button type="button" class="cw-q-cancel" data-q-id="${esc(q.id)}" title="取消排队" aria-label="取消排队">×</button>
              </div>
            </div>
          `;
        })
        .join('');

      els.queueBar.querySelectorAll('.cw-q-interrupt').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!activeSession || !window.vibeShell || typeof window.vibeShell.interruptQueuedTurn !== 'function') return;
          btn.disabled = true;
          btn.textContent = '插队中...';
          const res = await window.vibeShell.interruptQueuedTurn(activeSession.id, btn.dataset.qId || '');
          if (res && Array.isArray(res.queue)) {
            sessionQueues.set(activeSession.id, res.queue);
            renderQueueBar();
          }
          if (res && res.ok === false && res.error) {
            showToast(res.error, 'warn');
          }
        });
      });

      els.queueBar.querySelectorAll('.cw-q-cancel').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!activeSession || !window.vibeShell || typeof window.vibeShell.cancelQueuedTurn !== 'function') return;
          btn.disabled = true;
          const res = await window.vibeShell.cancelQueuedTurn(activeSession.id, btn.dataset.qId || '');
          if (res && Array.isArray(res.queue)) {
            sessionQueues.set(activeSession.id, res.queue);
            renderQueueBar();
          }
        });
      });
    }

    function renderMeters() {
      const cu = (activeSession && activeSession.contextUsage) || { usedTokens: 0, maxTokens: 1048576, percent: 0 };
      const pct = Math.max(0, Math.min(100, Number(cu.percent) || 0));
      if (els.ctxRingArc) {
        els.ctxRingArc.style.strokeDashoffset = String(CIRC_CTX * (1 - pct / 100));
        els.ctxRingArc.dataset.tone = pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok';
      }
      if (els.ctxPctText) {
        els.ctxPctText.textContent = `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%`;
      }

      const apiUnlimited = Boolean(quotaSummary.apiUnlimited);
      const apiPct = apiUnlimited
        ? 100
        : Number.isFinite(quotaSummary.apiRemainPercent)
        ? quotaSummary.apiRemainPercent
        : 100;

      if (els.apiQuotaArc) {
        els.apiQuotaArc.style.strokeDashoffset = String(CIRC_CTX * (1 - Math.max(0, Math.min(100, apiPct)) / 100));
        els.apiQuotaArc.dataset.tone = !apiUnlimited && apiPct <= 10 ? 'danger' : !apiUnlimited && apiPct <= 25 ? 'warn' : 'ok';
      }
      if (els.quotaPctText) {
        els.quotaPctText.textContent = apiUnlimited ? '∞' : `${apiPct}%`;
      }
    }

    function renderAttachments() {
      if (!els.attachments) return;
      if (!pendingAttachments.length) {
        els.attachments.hidden = true;
        els.attachments.innerHTML = '';
        return;
      }
      els.attachments.hidden = false;
      els.attachments.innerHTML = pendingAttachments
        .map((att, idx) => {
          const imgSrc = att.isImage ? getAttachmentImageSrc(att) : '';
          if (att.isImage && imgSrc) {
            return `
              <div class="cw-att-thumb" title="${esc(att.name)}（点击查看大图）">
                <img src="${esc(imgSrc)}" alt="${esc(att.name)}" class="cw-att-thumb-img" data-att-idx="${idx}" />
                <button type="button" class="cw-att-thumb-del cw-att-del" data-att-idx="${idx}" title="移除图片">×</button>
              </div>
            `;
          }
          return `
            <span class="cw-att-chip" title="${esc(att.path || att.name)}">
              ${SVG_ICONS.file}
              <span>${esc(att.name)}</span>
              <button type="button" class="cw-att-del" data-att-idx="${idx}">×</button>
            </span>
          `;
        })
        .join('');
      els.attachments.querySelectorAll('.cw-att-thumb-img').forEach((img) => {
        img.addEventListener('click', () => {
          const item = pendingAttachments[Number(img.dataset.attIdx)];
          if (item) openImagePreviewModal(item.name, getAttachmentImageSrc(item));
        });
      });
      els.attachments.querySelectorAll('.cw-att-del').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          pendingAttachments.splice(Number(btn.dataset.attIdx), 1);
          renderAttachments();
        });
      });
    }

    const DEFAULT_HANDOFF_RESUME_PROMPT =
      '读 AGENTS.md 和交接单，先汇报等我指令（先只读核对 git status、允许修改的文件白名单/红线及验证命令；若存在 conductor/tracks.md 则以 conductor/ 为真源，简明汇报当前进度与下一条待办后停下，等待我的指令再修改代码）。';

    const DEFAULT_REVIEW_PROMPT =
      '按交接单和 git diff 做验收：请结合项目根 AGENTS.md、.agent-handoff/HANDOFF.md（若有）的白名单/红线约束与当前 git status / git diff 逐项复核，重点检查越界改动、SQL/事务边界、接口契约与潜在缺陷，并给出验收结论。';

    const DEFAULT_STRUCTURE_PROMPT =
      '请先只读浏览当前项目根目录、核心配置与入口文件，梳理项目技术栈、模块划分与主要运行/构建入口并汇报。';

    function renderEmptyOnboarding() {
      const hasCompatReady = Array.isArray(modelCatalog.compatModels) && modelCatalog.compatModels.length > 0;
      const apiReady = Boolean((secretStatus && secretStatus.hasGeminiApiKey) || hasCompatReady);
      const wsAlias = (activeSession && activeSession.workspace) || '';
      const wsMeta = wsAlias ? findWorkspaceMeta(wsAlias) : null;
      const wsName = wsMeta ? folderDisplayName(wsMeta) : wsAlias;

      if (apiReady) {
        const subHint = wsName
          ? `当前已绑定项目「${wsName}」 · 直接输入指令或点下方快捷起步`
          : '在左下角选择项目文件夹即可开始编码，或用上方/右侧工具协同';
        return `
          <div class="cw-onboarding is-ready">
            <div class="cw-onb-head">
              <div class="cw-onb-mark" aria-hidden="true">
                <img src="../assets/app-icon-64.png" width="36" height="36" alt="" />
              </div>
              <div class="cw-onb-head-text">
                <h2>准备好开始编码了</h2>
                <p>${esc(subHint)}</p>
              </div>
              <div class="cw-onb-head-actions">
                <button type="button" class="btn-ghost-sm" id="btnOnbOpenModels">账号与预算</button>
                <button type="button" class="btn-ghost-sm" id="btnOnbGoWeb">Gemini Web</button>
              </div>
            </div>
            <div class="cw-quick-grid">
              <button type="button" class="cw-quick-chip" data-quick-kind="handoff">
                <span class="cw-quick-title">读交接单汇报待办</span>
                <span class="cw-quick-sub">先只读核对 git status 与白名单</span>
              </button>
              <button type="button" class="cw-quick-chip" data-quick-kind="structure">
                <span class="cw-quick-title">梳理当前项目结构</span>
                <span class="cw-quick-sub">只读浏览目录与核心入口</span>
              </button>
              <button type="button" class="cw-quick-chip" data-quick-kind="review">
                <span class="cw-quick-title">按 git diff 做验收审查</span>
                <span class="cw-quick-sub">核查变更边界与潜在缺陷</span>
              </button>
              <button type="button" class="cw-quick-chip" data-quick-kind="web">
                <span class="cw-quick-title">去 Gemini Web 聊方案</span>
                <span class="cw-quick-sub">官方网页端免费构思 · 复制即回传</span>
              </button>
            </div>
          </div>
        `;
      }

      return `
        <div class="cw-onboarding">
          <div class="cw-onb-head">
            <div class="cw-onb-mark" aria-hidden="true">
              <img src="../assets/app-icon-64.png" width="40" height="40" alt="" />
            </div>
            <div>
              <h2>Gemini-VibeStudio 3.0</h2>
              <p>选择项目文件夹后直接开始编码；也可按 Ctrl+1 使用 Gemini Web 免费聊方案，或导出交接单与 Antigravity 协同</p>
            </div>
          </div>
          <div class="cw-onb-grid">
            <div class="cw-onb-card">
              <div class="cw-onb-badge">编码工作台引擎</div>
              <div class="cw-onb-title">配置 Gemini API 开始编码</div>
              <div class="cw-onb-desc">填写个人免费档或 Google AI Pro/Ultra 开发者 API Key，支持原生工具调用与思考调节；也可添加 DeepSeek、阿里云百炼或本地 Ollama 等兼容 OpenAI 模型作补充。</div>
              <button type="button" class="btn-primary-sm" id="btnOnbOpenModels">配置 API / 兼容模型</button>
            </div>
            <div class="cw-onb-card">
              <div class="cw-onb-badge">零风控 · 先方案</div>
              <div class="cw-onb-title">Gemini Web (官方网页端)</div>
              <div class="cw-onb-desc">保持官方零自动化安全隔离；在网页讨论出方案后点击复制，切回工作台即可粘贴接着写。</div>
              <button type="button" class="btn-ghost-sm" id="btnOnbGoWeb">前往 Gemini Web (Ctrl+1)</button>
            </div>
          </div>
        </div>
      `;
    }

    const TOOL_ACTION_LABELS = {
      get_project_context: '项目概况',
      manage_workspaces: '工作区管理',
      list_dir: '浏览目录',
      find_files: '查找文件',
      grep_search: '检索代码',
      file_outline: '文件大纲',
      read_files: '读取文件',
      read_file: '读取文件',
      write_file: '写入文件',
      edit_file: '修改文件',
      move_path: '移动文件',
      delete_file: '删除文件',
      memory_and_skills: '记忆与技能',
      clipboard_and_archive: '剪贴板归档',
      load_tool_group: '按需加载工具组',
      update_todo: '更新任务清单',
      ask_question: '向用户提问',
      run_command: '执行命令',
      run_shell: '执行脚本',
      bg_task: '后台任务',
      git_checkpoint: 'Git 检查点',
      http_request: 'HTTP 请求',
      inspect_ports: '端口检查',
      platform_status: '平台状态',
      platform_logs: '平台日志',
      start_platform: '启动平台',
      stop_platform: '停止平台',
      office_read: '读取文档',
      office_write_docx: '生成 Word',
      office_write_xlsx: '生成 Excel',
      office_html_to_pdf: '导出 PDF',
      office_docx_to_pdf: '转换 PDF',
      office_pdf_ops: 'PDF 处理',
      office_ocr: '文档 OCR',
      office_scan: '扫描目录',
      image_process: '图像处理',
    };

    function shortPathTail(p) {
      const s = String(p || '').trim();
      if (!s) return '';
      const segs = s.split(/[\\/]+/).filter(Boolean);
      if (segs.length <= 3) return s;
      return `.../${segs.slice(-3).join('/')}`;
    }

    function firstReadableLine(raw, maxLen = 72) {
      const lines = String(raw || '')
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => x && !x.startsWith('#') && !x.startsWith('--'));
      const first = (lines[0] || String(raw || '').trim()).replace(/\s+/g, ' ');
      if (!first) return '';
      return first.length > maxLen ? `${first.slice(0, maxLen - 1)}…` : first;
    }

    function describeToolStep(t) {
      const rawTitle = String((t && t.title) || '工具调用').trim();
      const shortName = rawTitle.includes('.') ? rawTitle.split('.').slice(1).join('.') : rawTitle;
      const args = t && t.args && typeof t.args === 'object' ? t.args : {};

      let actionLabel = TOOL_ACTION_LABELS[shortName] || '';
      if (!actionLabel) {
        if (rawTitle.startsWith('ext-browser.')) actionLabel = `浏览器·${shortName}`;
        else if (rawTitle.startsWith('ext-agy-memory.')) actionLabel = `记忆库·${shortName}`;
        else actionLabel = shortName || rawTitle;
      }

      let target = '';
      if (typeof args.path === 'string' && args.path.trim()) {
        const lineSpan = args.start_line ? `:${args.start_line}${args.end_line ? `-${args.end_line}` : ''}` : '';
        target = `${shortPathTail(args.path)}${lineSpan}`;
      } else if (Array.isArray(args.paths) && args.paths.length > 0) {
        const first = shortPathTail(args.paths[0]);
        target = args.paths.length > 1 ? `${first} 等 ${args.paths.length} 项` : first;
      } else if (typeof args.pattern === 'string' && args.pattern.trim()) {
        target = `"${args.pattern.slice(0, 48)}${args.pattern.length > 48 ? '…' : ''}"`;
      } else if (typeof args.command === 'string' && args.command.trim()) {
        target = firstReadableLine(args.command, 72);
      } else if (typeof args.script === 'string' && args.script.trim()) {
        target = firstReadableLine(args.script, 72);
      } else if (typeof args.sql === 'string' && args.sql.trim()) {
        target = firstReadableLine(args.sql, 72);
      } else if (typeof args.url === 'string' && args.url.trim()) {
        target = args.url.slice(0, 72);
      } else if (typeof args.action === 'string' && args.action.trim()) {
        target = args.action;
      } else if (typeof args.workspace === 'string' && args.workspace.trim()) {
        target = `@${args.workspace}`;
      }

      let argsText = '';
      const argKeys = Object.keys(args);
      if (argKeys.length > 0) {
        const compactArgs = {};
        for (const k of argKeys) {
          const val = args[k];
          if (typeof val === 'string' && val.length > 360) {
            compactArgs[k] = `${val.slice(0, 360)}\n...（共 ${val.length} 字）`;
          } else {
            compactArgs[k] = val;
          }
        }
        try {
          const serialized = JSON.stringify(compactArgs, null, 2);
          argsText = serialized.length > 1000 ? `${serialized.slice(0, 1000)}\n...` : serialized;
        } catch {
          argsText = '';
        }
      }

      return {
        rawTitle,
        shortName,
        actionLabel,
        target,
        argsText,
        fullTooltip: target ? `${rawTitle} · ${target}` : rawTitle,
      };
    }

    function getDetailOpenAttr(key, defaultOpen = false) {
      const isOpen = detailsOpenState.has(key) ? Boolean(detailsOpenState.get(key)) : Boolean(defaultOpen);
      return isOpen ? 'open' : '';
    }

    function isReadOnlyDoneTool(t) {
      if (!t || t.status !== 'done' || t.preview) return false;
      if (t.kind === 'read') return true;
      return /read_file|list_dir|grep_search|find_files|find_by_name|file_outline|git_status|git_log|git_diff|inspect|query|list_|get_/i.test(String(t.title || ''));
    }

    function renderToolImagesGrid(images, prefixTitle = '工具截图') {
      if (!Array.isArray(images) || images.length === 0) return '';
      const items = images
        .map((img, idx) => {
          const src = getAttachmentImageSrc(img);
          if (!src) return '';
          const title = img.name || `${prefixTitle} #${idx + 1}`;
          return `<button type="button" class="cw-msg-img-thumb" data-img-src="${esc(src)}" data-img-name="${esc(title)}" title="点击放大查看：${esc(title)}"><img src="${esc(src)}" alt="${esc(title)}" /></button>`;
        })
        .filter(Boolean);
      return items.length > 0 ? `<div class="cw-tool-img-grid">${items.join('')}</div>` : '';
    }

    function renderSingleToolStep(t, msgId, diffTargets) {
      if (t.status === 'pending-approval') {
        const prev = t.preview;
        if (prev && prev.kind === 'command') {
          const sug = t.allowSuggestion;
          const canRemember = Boolean(sug && !sug.risky && sug.pattern);
          return `
            <div class="cw-approval-card" data-approval-id="${esc(t.approvalId)}">
              <div class="cw-apr-head">
                <span class="cw-apr-badge">待确认命令</span>
                <span class="cw-apr-title mono">${esc(prev.workspace || '主工作区')} · ${esc(prev.toolName || 'run_command')}</span>
              </div>
              <pre class="cw-apr-cmd mono">${esc(prev.command || '')}</pre>
              ${prev.warning ? `<div class="cw-apr-warn">${esc(prev.warning)}</div>` : ''}
              <div class="cw-apr-actions">
                <button type="button" class="btn-mini-ok cw-btn-approve" data-apr-id="${esc(t.approvalId)}">同意执行</button>
                ${
                  canRemember
                    ? `<button type="button" class="btn-mini-ghost cw-btn-allow-session" data-apr-id="${esc(t.approvalId)}" data-allow-pattern="${esc(sug.pattern)}" title="本次会话自动放行：${esc(sug.pattern)}">本会话放行</button>
                       <button type="button" class="btn-mini-ghost cw-btn-allow-project" data-apr-id="${esc(t.approvalId)}" data-allow-pattern="${esc(sug.pattern)}" title="本项目永久记住：${esc(sug.pattern)}">本项目记住</button>`
                    : ''
                }
                <button type="button" class="btn-mini-danger cw-btn-deny" data-apr-id="${esc(t.approvalId)}">拒绝</button>
              </div>
            </div>
          `;
        }

        if (prev) {
          const cardId = `cwDiff_${t.id}`;
          diffTargets.push({ elId: cardId, preview: prev });
          return `
            <div class="cw-approval-card" data-approval-id="${esc(t.approvalId)}">
              <div class="cw-apr-head">
                <span class="cw-apr-badge">待确认</span>
                <span class="cw-apr-title mono">${esc(prev.displayPath || t.title)}</span>
                <button type="button" class="link-btn cw-apr-zoom" data-tool-msg="${esc(msgId)}" data-tool-id="${esc(t.id)}">右侧放大 ↗</button>
              </div>
              <div id="${esc(cardId)}" class="cw-apr-diff"></div>
              <div class="cw-apr-actions">
                <button type="button" class="btn-mini-ok cw-btn-approve" data-apr-id="${esc(t.approvalId)}">同意修改</button>
                <button type="button" class="btn-mini-ghost cw-btn-snap-approve" data-apr-id="${esc(t.approvalId)}" title="先创建历史备份再修改">先备份再改</button>
                <button type="button" class="btn-mini-danger cw-btn-deny" data-apr-id="${esc(t.approvalId)}">拒绝</button>
              </div>
            </div>
          `;
        }

        const descPending = describeToolStep(t);
        return `
          <div class="cw-approval-card" data-approval-id="${esc(t.approvalId)}">
            <div class="cw-apr-head">
              <span class="cw-apr-badge">待确认</span>
              <span class="cw-apr-title mono">${esc(descPending.actionLabel)} · ${esc(descPending.rawTitle)}</span>
            </div>
            ${descPending.argsText ? `<pre class="cw-apr-cmd mono">${esc(descPending.argsText)}</pre>` : ''}
            <div class="cw-apr-actions">
              <button type="button" class="btn-mini-ok cw-btn-approve" data-apr-id="${esc(t.approvalId)}">同意执行</button>
              <button type="button" class="btn-mini-danger cw-btn-deny" data-apr-id="${esc(t.approvalId)}">拒绝</button>
            </div>
          </div>
        `;
      }
      const icon = t.status === 'done' ? '✓' : t.status === 'error' || t.status === 'denied' ? '✕' : '⋯';
      const cls = t.status === 'done' ? 'ok' : t.status === 'error' || t.status === 'denied' ? 'err' : 'run';
      const stText = t.detached ? '已转后台' : t.status === 'done' ? '已完成' : t.status === 'denied' ? '已阻止/拒绝' : t.status === 'error' ? '失败' : '进行中';
      const desc = describeToolStep(t);
      const detailKey = `step_${msgId}_${t.id || desc.rawTitle}`;
      const bodyBlocks = [];
      if (desc.argsText) {
        bodyBlocks.push(`<div class="cw-step-subhead">调用参数（${esc(desc.rawTitle)}）</div><pre class="cw-step-args">${esc(desc.argsText)}</pre>`);
      }
      if (t.outputPreview) {
        bodyBlocks.push(`<div class="cw-step-subhead">执行输出</div><pre class="cw-step-output">${esc(t.outputPreview)}</pre>`);
      } else if (t.streamLog) {
        bodyBlocks.push(`<div class="cw-step-subhead">执行输出</div><pre class="cw-step-output">${esc(t.streamLog)}</pre>`);
      } else if (!desc.argsText) {
        bodyBlocks.push('<div class="cw-step-empty">无详细输出</div>');
      }
      // 工具截图统一在折叠块外渲染（时间轴 flushReadBatch / 旧版 outerImgStrip），此处不再重复渲染
      const autoBadge = t.autoApprovedRule
        ? `<span class="cw-step-auto-badge" title="命中命令白名单：${esc(t.autoApprovedRule)}">白名单放行</span>`
        : '';
      return `
        <details class="cw-tool-step ${cls}" data-detail-key="${esc(detailKey)}" ${getDetailOpenAttr(detailKey, false)}>
          <summary title="${esc(desc.fullTooltip)}">
            <span class="cw-step-icon">${icon}</span>
            <span class="cw-step-action">${esc(desc.actionLabel)}</span>
            <span class="cw-step-target mono">${esc(desc.target || desc.rawTitle)}</span>
            ${autoBadge}
            <span class="cw-step-status">${esc(stText)}</span>
            <span class="cw-step-chevron" aria-hidden="true">›</span>
          </summary>
          <div class="cw-step-detail">${bodyBlocks.join('')}</div>
        </details>
      `;
    }

    function renderToolTimeline(tools, msgId, msgStatus = 'done', hasBodyText = true) {
      if (!Array.isArray(tools) || tools.length === 0) return { html: '', diffTargets: [] };
      const diffTargets = [];
      const pendingCards = [];
      const timelineTools = [];
      const capturedImages = [];
      for (const t of tools) {
        if (t && Array.isArray(t.images) && t.images.length > 0) {
          capturedImages.push(...t.images);
        }
        if (t && t.status === 'pending-approval') {
          pendingCards.push(renderSingleToolStep(t, msgId, diffTargets));
        } else if (t) {
          timelineTools.push(t);
        }
      }

      const chunks = [];
      let readBatch = [];
      let groupIdx = 0;

      const flushReadBatch = () => {
        if (!readBatch.length) return;
        if (readBatch.length === 1) {
          chunks.push(renderSingleToolStep(readBatch[0], msgId, diffTargets));
        } else {
          groupIdx += 1;
          const groupKey = `group_${msgId}_${groupIdx}_${readBatch[0].id || groupIdx}`;
          const inner = readBatch.map((item) => renderSingleToolStep(item, msgId, diffTargets)).join('');
          chunks.push(`
            <details class="cw-tool-group" data-detail-key="${esc(groupKey)}" ${getDetailOpenAttr(groupKey, false)}>
              <summary>
                <span class="cw-step-icon ok">✓</span>
                <span class="cw-step-action">已查阅 ${readBatch.length} 项内容</span>
                <span class="cw-step-target">文件浏览 / 检索 / 查询</span>
                <span class="cw-step-status">点击展开</span>
                <span class="cw-step-chevron" aria-hidden="true">›</span>
              </summary>
              <div class="cw-tool-group-body">${inner}</div>
            </details>
          `);
        }
        readBatch = [];
      };

      for (const t of timelineTools) {
        if (isReadOnlyDoneTool(t)) {
          readBatch.push(t);
        } else {
          flushReadBatch();
          chunks.push(renderSingleToolStep(t, msgId, diffTargets));
        }
      }
      flushReadBatch();

      let timelineHtml = chunks.join('');
      if (timelineTools.length >= 4) {
        const doneCount = timelineTools.filter((t) => t.status === 'done').length;
        const errCount = timelineTools.filter((t) => t.status === 'error' || t.status === 'denied').length;
        const runCount = timelineTools.filter((t) => t.status === 'running').length;
        const lastDesc = describeToolStep(timelineTools[timelineTools.length - 1]);
        const wrapKey = `tools_wrap_${msgId}`;
        const defaultWrapOpen = msgStatus === 'streaming' || !hasBodyText;
        const statusSummary = runCount > 0
          ? `进行中：${lastDesc.actionLabel}${lastDesc.target ? ` ${lastDesc.target}` : ''}`
          : errCount > 0
          ? `成功 ${doneCount} · 失败 ${errCount}`
          : `全部 ${doneCount} 步成功`;
        timelineHtml = `
          <details class="cw-tools-summary" data-detail-key="${esc(wrapKey)}" ${getDetailOpenAttr(wrapKey, defaultWrapOpen)}>
            <summary>
              <span class="cw-tools-dot ${runCount > 0 ? 'run' : errCount > 0 ? 'warn' : 'ok'}"></span>
              <span class="cw-tools-summary-title">执行过程 · 共 ${timelineTools.length} 步</span>
              <span class="cw-tools-summary-meta">${esc(statusSummary)}</span>
              <span class="cw-tools-summary-toggle">点击展开/收起 ›</span>
            </summary>
            <div class="cw-tools-summary-body">${timelineHtml}</div>
          </details>
        `;
      }

      const outerImgStrip = renderToolImagesGrid(capturedImages, '运行截图');
      const html = `<div class="cw-tools-wrap">${pendingCards.join('')}${timelineHtml}${outerImgStrip}</div>`;
      return { html, diffTargets };
    }

    function renderTodoDock() {
      if (!els.todoDock) return;
      const todo = activeSession && activeSession.todoState;
      const items = todo && Array.isArray(todo.items) ? todo.items : [];
      if (items.length === 0) {
        els.todoDock.hidden = true;
        els.todoDock.innerHTML = '';
        return;
      }

      const todoKey = `${(activeSession && activeSession.id) || ''}:${todo.updatedAt || todo.title || ''}:${items.length}:${items.map((i) => i.status).join('')}`;
      if (todoDismissedKey && todoDismissedKey === todoKey) {
        els.todoDock.hidden = true;
        els.todoDock.innerHTML = '';
        return;
      }

      const doneCount = items.filter((i) => i.status === 'done' || i.status === 'skipped').length;
      const pct = Math.round((doneCount / items.length) * 100);
      const activeItem = items.find((i) => i.status === 'in_progress') || items.find((i) => i.status === 'pending');
      const statusIcon = { done: '✓', in_progress: '◐', pending: '○', skipped: '–' };

      els.todoDock.hidden = false;
      els.todoDock.innerHTML = `
        <div class="cw-todo-dock-inner">
          <div class="cw-todo-bar" id="cwTodoBar">
            <span class="cw-todo-badge">任务进度</span>
            <span class="cw-todo-title">${esc(todo.title || '当前任务清单')}</span>
            <span class="cw-todo-current">${esc(activeItem ? activeItem.content : '所有任务已处理完毕')}</span>
            <div class="cw-todo-progress-wrap">
              <div class="cw-todo-track"><div class="cw-todo-fill" style="width:${pct}%"></div></div>
              <span class="cw-todo-count mono">${doneCount}/${items.length}</span>
            </div>
            <button type="button" class="cw-todo-toggle-btn" id="cwTodoToggleBtn" title="${todoDockExpanded ? '收起清单' : '展开清单'}" aria-label="${todoDockExpanded ? '收起清单' : '展开清单'}">
              <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden="true" class="${todoDockExpanded ? 'is-open' : ''}"><path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
            <button type="button" class="cw-todo-close-btn" id="cwTodoCloseBtn" title="关闭此份清单（清单更新后会再次显示）" aria-label="关闭任务清单">
              <svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
            </button>
          </div>
          ${
            todoDockExpanded
              ? `<div class="cw-todo-list">
                  ${items
                    .map(
                      (it) => `
                    <div class="cw-todo-item ${esc(it.status)}">
                      <span class="cw-todo-ic ${esc(it.status)}">${statusIcon[it.status] || '○'}</span>
                      <span>${esc(it.content)}</span>
                    </div>`
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>
      `;

      const bar = document.getElementById('cwTodoBar');
      const closeBtn = document.getElementById('cwTodoCloseBtn');
      if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          todoDismissedKey = todoKey;
          renderTodoDock();
        });
      }
      if (bar) {
        bar.addEventListener('click', () => {
          todoDockExpanded = !todoDockExpanded;
          renderTodoDock();
        });
      }
    }

    function renderStreamingCommandCard(t) {
      const args = (t && t.args) || {};
      const cmdLabel = String(args.command || args.script || t.title || '执行命令').trim();
      const logText = String(t.streamLog || '正在启动命令并等待输出...');
      return `
        <div class="cw-term-card" data-tool-id="${esc(t.id)}">
          <div class="cw-term-head">
            <div class="cw-term-title">
              <span class="cw-term-dot" aria-hidden="true"></span>
              <span class="cw-term-cmd mono" title="${esc(cmdLabel)}">${esc(firstReadableLine(cmdLabel, 84))}</span>
            </div>
            ${
              t.canAbort
                ? `<div class="cw-term-actions">${
                    t.canDetach !== false
                      ? `<button type="button" class="btn-mini-ghost cw-btn-detach-tool" data-tool-id="${esc(t.id)}" title="不终止进程，释放输出管道并让 AI 进入下一步">转后台</button>`
                      : ''
                  }<button type="button" class="btn-mini-danger cw-btn-abort-tool" data-tool-id="${esc(t.id)}">中止命令</button></div>`
                : ''
            }
          </div>
          <pre class="cw-term-stream mono">${esc(logText)}</pre>
        </div>
      `;
    }

    function getOrInitQuestionDraft(qCard) {
      let draft = questionDrafts.get(qCard.id);
      if (!draft || draft.items.length !== (qCard.questions || []).length) {
        draft = {
          items: (qCard.questions || []).map((q) => ({
            selected: new Set(q.options && q.options[0] ? [] : []),
            customText: '',
          })),
        };
        questionDrafts.set(qCard.id, draft);
      }
      return draft;
    }

    function renderQuestionCard(qCard) {
      if (!qCard) return '';
      if (qCard.status !== 'pending') {
        const stText = qCard.status === 'answered' ? '已作答' : '已跳过/取消';
        const rows = Array.isArray(qCard.answers) && qCard.answers.length
          ? qCard.answers
              .map((a, idx) => {
                const picks = a.selected && a.selected.length ? a.selected.join('、') : '未勾选选项';
                const extra = a.customText ? `（补充：${a.customText}）` : '';
                return `<div class="cw-q-summary-row">${idx + 1}. <strong>${esc(a.question)}</strong> → ${esc(picks)}${esc(extra)}</div>`;
              })
              .join('')
          : `<div class="cw-q-summary-row">${esc(stText)}</div>`;
        return `
          <div class="cw-question-card done" data-question-id="${esc(qCard.id)}">
            <div class="cw-q-head">
              <span class="cw-q-badge">${esc(stText)}</span>
              <span>${esc(qCard.title || '确认提问')}</span>
            </div>
            ${rows}
          </div>
        `;
      }

      const draft = getOrInitQuestionDraft(qCard);
      const qHtml = (qCard.questions || [])
        .map((q, qIdx) => {
          const dItem = draft.items[qIdx] || { selected: new Set(), customText: '' };
          const optsHtml = (q.options || [])
            .map((opt, optIdx) => {
              const isSel = dItem.selected.has(opt);
              return `<button type="button" class="cw-q-opt${isSel ? ' selected' : ''}" data-q-id="${esc(qCard.id)}" data-q-idx="${qIdx}" data-opt-idx="${optIdx}" data-multi="${q.multiSelect ? '1' : '0'}">${esc(opt)}</button>`;
            })
            .join('');
          return `
            <div class="cw-q-item">
              <div class="cw-q-prompt">${qIdx + 1}. ${esc(q.question)}${q.multiSelect ? '（可多选）' : ''}</div>
              <div class="cw-q-opts">${optsHtml}</div>
              ${
                q.allowCustom !== false
                  ? `<input type="text" class="cw-q-custom" data-q-id="${esc(qCard.id)}" data-q-idx="${qIdx}" value="${esc(dItem.customText || '')}" placeholder="或输入自定义说明（可选）..." />`
                  : ''
              }
            </div>
          `;
        })
        .join('');

      return `
        <div class="cw-question-card" data-question-id="${esc(qCard.id)}">
          <div class="cw-q-head">
            <span class="cw-q-badge">待你确认</span>
            <span>${esc(qCard.title || '请确认以下选择')}</span>
          </div>
          ${qHtml}
          <div class="cw-q-actions">
            <button type="button" class="btn-mini-ok cw-q-submit" data-q-id="${esc(qCard.id)}">提交选择并继续</button>
            <button type="button" class="btn-mini-ghost cw-q-cancel" data-q-id="${esc(qCard.id)}">跳过提问</button>
          </div>
        </div>
      `;
    }

    function renderAssistantBlocks(m, diffTargets) {
      const blocks = Array.isArray(m.blocks) ? m.blocks : [];
      const toolsById = new Map((Array.isArray(m.tools) ? m.tools : []).map((t) => [t.id, t]));
      const questionsById = new Map((Array.isArray(m.questions) ? m.questions : []).map((q) => [q.id, q]));

      const out = [];
      let readBatch = [];
      let readGroupIdx = 0;

      const flushReadBatch = () => {
        if (!readBatch.length) return;
        if (readBatch.length === 1) {
          const single = readBatch[0];
          out.push(renderSingleToolStep(single, m.id, diffTargets));
          const imgHtml = renderToolImagesGrid(single.images, describeToolStep(single).actionLabel);
          if (imgHtml) out.push(imgHtml);
        } else {
          readGroupIdx += 1;
          const groupKey = `blk_group_${m.id}_${readGroupIdx}_${readBatch[0].id || readGroupIdx}`;
          const inner = readBatch.map((item) => renderSingleToolStep(item, m.id, diffTargets)).join('');
          const imgs = [];
          readBatch.forEach((it) => {
            if (Array.isArray(it.images)) imgs.push(...it.images);
          });
          out.push(`
            <details class="cw-tool-group" data-detail-key="${esc(groupKey)}" ${getDetailOpenAttr(groupKey, false)}>
              <summary>
                <span class="cw-step-icon ok">✓</span>
                <span class="cw-step-action">已查阅 ${readBatch.length} 项内容</span>
                <span class="cw-step-target">文件浏览 / 检索 / 查询</span>
                <span class="cw-step-status">点击展开</span>
                <span class="cw-step-chevron" aria-hidden="true">›</span>
              </summary>
              <div class="cw-tool-group-body">${inner}</div>
            </details>
          `);
          const imgHtml = renderToolImagesGrid(imgs, '截图');
          if (imgHtml) out.push(imgHtml);
        }
        readBatch = [];
      };

      for (let i = 0; i < blocks.length; i += 1) {
        const blk = blocks[i];
        if (!blk) continue;
        if (blk.type === 'tool') {
          const t = toolsById.get(blk.toolId);
          if (!t) continue;
          if (t.status === 'pending-approval') {
            flushReadBatch();
            out.push(renderSingleToolStep(t, m.id, diffTargets));
            continue;
          }
          if (t.streaming) {
            flushReadBatch();
            out.push(renderStreamingCommandCard(t));
            continue;
          }
          if (isReadOnlyDoneTool(t)) {
            readBatch.push(t);
            continue;
          }
          flushReadBatch();
          out.push(renderSingleToolStep(t, m.id, diffTargets));
          const imgHtml = renderToolImagesGrid(t.images, describeToolStep(t).actionLabel);
          if (imgHtml) out.push(imgHtml);
          continue;
        }

        flushReadBatch();
        if (blk.type === 'thought') {
          const tKey = `blk_thought_${m.id}_${blk.id || i}`;
          const secStr = blk.durationMs ? `${(blk.durationMs / 1000).toFixed(1)}s` : '';
          const isTailStreaming = m.status === 'streaming' && i === blocks.length - 1;
          out.push(
            `<details class="cw-thought" data-detail-key="${esc(tKey)}" ${getDetailOpenAttr(tKey, isTailStreaming)}><summary>思考过程 ${secStr ? `(${secStr})` : ''}</summary><pre class="cw-thought-body">${esc(blk.text || '')}</pre></details>`
          );
        } else if (blk.type === 'text') {
          const md = renderMarkdown(blk.text || '');
          if (md.html) out.push(`<div class="cw-md-body">${md.html}</div>`);
        } else if (blk.type === 'todo') {
          const items = Array.isArray(blk.items) ? blk.items : [];
          const doneN = items.filter((it) => it.status === 'done' || it.status === 'skipped').length;
          out.push(
            `<div class="cw-inline-todo"><span class="cw-todo-badge">任务清单</span><span>${esc(blk.title || '任务进度')} · 已完成 ${doneN}/${items.length} 项</span></div>`
          );
        } else if (blk.type === 'question') {
          const qCard = questionsById.get(blk.questionId);
          if (qCard) out.push(renderQuestionCard(qCard));
        }
      }
      flushReadBatch();
      return `<div class="cw-blocks-timeline">${out.join('')}</div>`;
    }

    /** 流式渲染节流：用户正在消息区划词选中文本时延后重绘，避免选区被摧毁，便于流式期间复制 */
    let streamRenderTimer = null;
    function hasSelectionInsideMessages() {
      try {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !els.messages) return false;
        const node = sel.anchorNode;
        return Boolean(node && els.messages.contains(node.nodeType === 1 ? node : node.parentNode));
      } catch {
        return false;
      }
    }
    function scheduleStreamRender() {
      if (streamRenderTimer) return;
      const tick = () => {
        streamRenderTimer = null;
        if (hasSelectionInsideMessages()) {
          streamRenderTimer = setTimeout(tick, 400);
          return;
        }
        renderMessages();
      };
      streamRenderTimer = setTimeout(tick, 160);
    }

    /** 流式期间右侧抽屉联动降噪：仅在会话结构签名变化且距上次触发 ≥ 800ms（终态立即）时触发 */
    let lastStreamSig = '';
    let lastStreamEmitAt = 0;
    function computeStreamSignature(msg) {
      const msgs = (activeSession && Array.isArray(activeSession.messages)) ? activeSession.messages : [];
      const tools = msg && Array.isArray(msg.tools) ? msg.tools : [];
      const editCount = tools.filter((t) => t && /edit|write|patch|create|delete/i.test(String(t.title || ''))).length;
      const toolStatus = tools.map((t) => `${t && t.id}:${t && t.status}`).join(',');
      return `${msgs.length}|${tools.length}|${editCount}|${msg && msg.status}|${toolStatus}`;
    }
    function maybeEmitStreamSessionChanged(msg) {
      const sig = computeStreamSignature(msg);
      if (sig === lastStreamSig) return;
      const now = Date.now();
      const terminal = msg && msg.status && msg.status !== 'streaming';
      if (!terminal && now - lastStreamEmitAt < 800) return;
      lastStreamSig = sig;
      lastStreamEmitAt = now;
      emitActiveSessionChanged();
    }

    /** 审批/提问/中止等卡片动作：返回 ok:false（重启后失效等）时提示并刷新会话，不让按钮永久置灰 */
    async function runCardAction(btn, promise) {
      let res = null;
      try {
        res = await promise;
      } catch (err) {
        res = { ok: false, error: (err && err.message) || '操作失败' };
      }
      if (res && res.ok === false) {
        showToast('该请求已失效（应用重启或本轮已结束），已为你刷新会话状态', 'warn');
        const card = btn && btn.closest ? btn.closest('.cw-approval-card, .cw-question-card, .cw-term-card, .cw-tool-step') : null;
        if (card) card.classList.add('is-expired');
        try {
          if (activeSession && window.vibeShell.getCodeSession) {
            const fresh = await window.vibeShell.getCodeSession(activeSession.id);
            const sessObj = fresh && (fresh.session || fresh);
            if (sessObj && sessObj.id === activeSession.id) {
              activeSession = sessObj;
              renderTodoDock();
              renderMessages();
              renderComposerControls();
            }
          }
        } catch {
          // 刷新失败不阻断
        }
      }
      return res;
    }

    /** 记录上一次渲染的会话 ID：切换到另一个会话时对话区应定位到最新消息，而不是沿用上一个会话的滚动位置 */
    let lastRenderedMsgSessionId = '';

    function renderMessages() {
      if (!els.messages) return;
      const msgs = (activeSession && Array.isArray(activeSession.messages)) ? activeSession.messages : [];
      let pendingToolCount = 0;
      let pendingQuestionCount = 0;

      if (msgs.length === 0) {
        els.messages.innerHTML = renderEmptyOnboarding();
        const btnModels = document.getElementById('btnOnbOpenModels');
        if (btnModels && typeof onOpenStudio === 'function') {
          btnModels.addEventListener('click', () => onOpenStudio('models'));
        }
        const btnWeb = document.getElementById('btnOnbGoWeb');
        if (btnWeb && typeof onOpenWebView === 'function') {
          btnWeb.addEventListener('click', () => onOpenWebView());
        }
        els.messages.querySelectorAll('.cw-quick-chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            const kind = chip.dataset.quickKind;
            if (kind === 'web' && typeof onOpenWebView === 'function') {
              onOpenWebView();
              return;
            }
            if (!els.promptInput) return;
            const textMap = {
              handoff: DEFAULT_HANDOFF_RESUME_PROMPT,
              structure: DEFAULT_STRUCTURE_PROMPT,
              review: DEFAULT_REVIEW_PROMPT,
            };
            const targetText = textMap[kind] || '';
            if (!targetText) return;
            els.promptInput.value = targetText;
            els.promptInput.style.height = 'auto';
            els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
            els.promptInput.focus();
          });
        });
        if (typeof onSyncPendingCount === 'function') onSyncPendingCount({ total: 0, toolApprovals: 0 });
        lastRenderedMsgSessionId = (activeSession && activeSession.id) || '';
        els.messages.scrollTop = 0;
        return;
      }

      const sessionChanged = lastRenderedMsgSessionId !== ((activeSession && activeSession.id) || '');
      lastRenderedMsgSessionId = (activeSession && activeSession.id) || '';
      const prevScrollTop = els.messages.scrollTop;
      const wasAtBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 90;
      els.messages.querySelectorAll('details[data-detail-key]').forEach((det) => {
        if (det.dataset.detailKey) {
          detailsOpenState.set(det.dataset.detailKey, det.open);
        }
      });
      const diffMountQueue = [];
      const isStreamingNow = msgs.some((x) => x && x.status === 'streaming');

      const parts = msgs.map((m, idx) => {
        const isLastMsg = idx === msgs.length - 1;
        if (m.role === 'system-switch') {
          return `<div class="cw-switch-divider"><span>${esc(m.text)}</span></div>`;
        }
        if (m.role === 'system-compact') {
          const sumMd = renderMarkdown(m.summaryText || '');
          const cmpKey = `compact_${m.id}`;
          return `
            <details class="cw-compact-card" data-detail-key="${esc(cmpKey)}" ${getDetailOpenAttr(cmpKey, false)}>
              <summary class="cw-compact-summary">
                <span class="cw-compact-badge">上下文摘要</span>
                <span class="cw-compact-title">${esc(m.title || '已压缩历史对话')}</span>
                <span class="cw-handoff-meta">点击展开</span>
              </summary>
              <div class="cw-compact-body">
                <div class="cw-md-body">${sumMd.html}</div>
              </div>
            </details>
          `;
        }
        if (m.role === 'user') {
          const handoffMeta = extractHandoffImport(m);
          if (handoffMeta) {
            const mdCard = renderMarkdown(handoffMeta.rawContent);
            const hoKey = `handoff_${m.id}`;
            return `
              <div class="cw-msg user" data-msg-id="${esc(m.id)}">
                <details class="cw-handoff-card" data-detail-key="${esc(hoKey)}" ${getDetailOpenAttr(hoKey, false)}>
                  <summary class="cw-handoff-summary">
                    <span class="cw-handoff-badge">跨端交接单</span>
                    <span class="cw-handoff-title">${esc(handoffMeta.title)}</span>
                    <span class="cw-handoff-meta">${esc(handoffMeta.sourceLabel)} · ${handoffMeta.charCount} 字</span>
                  </summary>
                  <div class="cw-handoff-body">
                    <div class="cw-md-body">${mdCard.html}</div>
                  </div>
                </details>
                ${
                  isLastMsg
                    ? '<div class="cw-handoff-ready-hint">交接单已载入上下文 · 核对左下角项目、模型与右下角权限后，直接按 Enter 发送即可接棒</div>'
                    : ''
                }
              </div>
            `;
          }

          if (editingUserMsgId === m.id) {
            return `
              <div class="cw-msg user" data-msg-id="${esc(m.id)}">
                <div class="cw-inline-edit-box">
                  <textarea class="cw-inline-edit-ta" id="cwInlineEditTa" rows="3">${esc(m.text || '')}</textarea>
                  <div class="cw-inline-edit-actions">
                    <button type="button" class="btn-mini-ghost cw-inline-edit-cancel">取消</button>
                    <button type="button" class="btn-mini-ok cw-inline-edit-send" data-user-msg-id="${esc(m.id)}">保存并重发</button>
                  </div>
                </div>
              </div>
            `;
          }

          const attHtml = Array.isArray(m.attachments) && m.attachments.length
            ? `<div class="cw-msg-atts">${m.attachments
                .map((a) => {
                  const src = a && a.isImage ? getAttachmentImageSrc(a) : '';
                  if (a && a.isImage && src) {
                    return `<button type="button" class="cw-msg-img-thumb" data-img-src="${esc(src)}" data-img-name="${esc(a.name || '图片')}" title="${esc(a.name || '点击查看大图')}"><img src="${esc(src)}" alt="${esc(a.name || '图片')}" /></button>`;
                  }
                  return `<span class="cw-att-chip readonly">${SVG_ICONS.file}<span>${esc((a && a.name) || '附件')}</span></span>`;
                })
                .join('')}</div>`
            : '';
          const md = renderMarkdown(m.text);
          const userFoot = !isStreamingNow
            ? `<div class="cw-user-foot">
                <button type="button" class="cw-msg-act-btn cw-copy-user-btn" data-msg-id="${esc(m.id)}" title="复制内容">${SVG_ICONS.copy}<span>复制</span></button>
                <button type="button" class="cw-msg-act-btn cw-edit-user-btn" data-msg-id="${esc(m.id)}" title="修改此问题并从这里重新生成">${SVG_ICONS.rename}<span>编辑</span></button>
              </div>`
            : '';
          return `
            <div class="cw-msg user" data-msg-id="${esc(m.id)}">
              <div class="cw-user-wrap">
                <div class="cw-user-bubble">
                  ${attHtml}
                  <div class="cw-md-body">${md.html}</div>
                </div>
                ${userFoot}
              </div>
            </div>
          `;
        }

        // assistant
        for (const t of Array.isArray(m.tools) ? m.tools : []) {
          if (t && t.status === 'pending-approval') pendingToolCount += 1;
        }
        for (const q of Array.isArray(m.questions) ? m.questions : []) {
          if (q && q.status === 'pending') pendingQuestionCount += 1;
        }
        const badgeLabel = formatDisplayModelName(m.model);
        const hasTools = Array.isArray(m.tools) && m.tools.length > 0;
        const hasQuestions = Array.isArray(m.questions) && m.questions.length > 0;
        const useTimelineBlocks = Array.isArray(m.blocks) && m.blocks.length > 0;

        let mainContentHtml = '';
        if (useTimelineBlocks) {
          mainContentHtml = renderAssistantBlocks(m, diffMountQueue);
        } else {
          const thoughtSec = m.thoughtDurationMs ? `${(m.thoughtDurationMs / 1000).toFixed(1)}s` : '';
          const thoughtKey = `thought_${m.id}`;
          const hasBodyText = Boolean(String(m.text || '').trim());
          const thoughtDefaultOpen = m.status === 'streaming' && !hasBodyText;
          const thoughtHtml = m.thoughtText
            ? `<details class="cw-thought" data-detail-key="${esc(thoughtKey)}" ${getDetailOpenAttr(thoughtKey, thoughtDefaultOpen)}><summary>思考过程 ${thoughtSec ? `(${thoughtSec})` : ''}</summary><pre class="cw-thought-body">${esc(m.thoughtText)}</pre></details>`
            : '';
          const toolsRendered = renderToolTimeline(m.tools, m.id, m.status, hasBodyText);
          toolsRendered.diffTargets.forEach((dt) => diffMountQueue.push(dt));
          const md = renderMarkdown(m.text);
          mainContentHtml = `${thoughtHtml}${toolsRendered.html}${md.html ? `<div class="cw-md-body">${md.html}</div>` : ''}`;
        }

        const effectiveErrMsg =
          m.errorMessage ||
          (m.status !== 'streaming' && !m.text && !hasTools && !hasQuestions
            ? '模型本次仅输出了思考过程，未返回正文或工具调用，请点击下方「重试」或切换其他模型后重试。'
            : '');
        const errHtml = effectiveErrMsg
          ? `<div class="cw-msg-error ${m.errorCode === 'QUOTA_EXCEEDED' ? 'quota' : ''}">${esc(effectiveErrMsg)}</div>`
          : '';
        const typingHtml =
          m.status === 'streaming' && !m.text && !hasTools && !hasQuestions
            ? '<div class="cw-typing">正在分析并执行...</div>'
            : '';
        const footHtml =
          m.status !== 'streaming'
            ? `<div class="cw-asst-foot">
                ${m.text ? `<button type="button" class="cw-copy-msg-btn" data-msg-id="${esc(m.id)}" title="复制完整回复">${SVG_ICONS.copy}<span>复制</span></button>` : ''}
                ${!isStreamingNow ? `<button type="button" class="cw-retry-msg-btn" data-msg-id="${esc(m.id)}" title="基于当前模型重新生成此回答">${SVG_ICONS.retry}<span>重试</span></button>` : ''}
              </div>`
            : '';

        return `
          <div class="cw-msg assistant" data-msg-id="${esc(m.id)}">
            <div class="cw-asst-meta">
              <span class="cw-asst-star" aria-hidden="true">✦</span>
              <span class="cw-asst-badge">${esc(badgeLabel)}</span>
            </div>
            ${mainContentHtml}
            ${typingHtml}
            ${errHtml}
            ${footHtml}
          </div>
        `;
      });

      els.messages.innerHTML = parts.join('');
      if (typeof onSyncPendingCount === 'function') {
        onSyncPendingCount({ total: pendingToolCount + pendingQuestionCount, toolApprovals: pendingToolCount });
      }

      for (const item of diffMountQueue) {
        const container = document.getElementById(item.elId);
        if (container) container.appendChild(renderDiffBox(item.preview));
      }

      els.messages.querySelectorAll('.cw-copy-code-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pre = btn.closest('.cw-code-block').querySelector('pre code');
          if (pre) {
            window.vibeShell.copyDiagnostics(pre.textContent || '');
            btn.textContent = '✓ 已复制';
            setTimeout(() => {
              btn.textContent = '复制';
            }, 1600);
          }
        });
      });

      els.messages.querySelectorAll('.cw-copy-msg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const msg = (activeSession.messages || []).find((m) => m.id === btn.dataset.msgId);
          if (msg && msg.text) {
            window.vibeShell.copyDiagnostics(msg.text);
            const span = btn.querySelector('span');
            if (span) {
              span.textContent = '已复制';
              setTimeout(() => {
                span.textContent = '复制';
              }, 1600);
            }
          }
        });
      });

      els.messages.querySelectorAll('.cw-retry-msg-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!activeSession) return;
          const res = await window.vibeShell.retryAssistantTurn(activeSession.id, btn.dataset.msgId);
          if (res && !res.ok && res.error && res.code !== 'QUOTA_EXCEEDED') {
            showToast(res.error, 'warn');
          }
        });
      });

      els.messages.querySelectorAll('.cw-copy-user-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const msg = (activeSession.messages || []).find((m) => m.id === btn.dataset.msgId);
          if (msg && msg.text) {
            window.vibeShell.copyDiagnostics(msg.text);
            const span = btn.querySelector('span');
            if (span) {
              span.textContent = '已复制';
              setTimeout(() => {
                span.textContent = '复制';
              }, 1600);
            }
          }
        });
      });

      els.messages.querySelectorAll('.cw-edit-user-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          editingUserMsgId = btn.dataset.msgId;
          renderMessages();
          const ta = document.getElementById('cwInlineEditTa');
          if (ta) {
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }
        });
      });

      const cancelEditBtn = els.messages.querySelector('.cw-inline-edit-cancel');
      if (cancelEditBtn) {
        cancelEditBtn.addEventListener('click', () => {
          editingUserMsgId = '';
          renderMessages();
        });
      }

      const saveEditBtn = els.messages.querySelector('.cw-inline-edit-send');
      if (saveEditBtn) {
        saveEditBtn.addEventListener('click', async () => {
          const ta = document.getElementById('cwInlineEditTa');
          const txt = ta ? ta.value.trim() : '';
          const msgId = saveEditBtn.dataset.userMsgId;
          if (!txt || !activeSession) return showToast('内容不能为空', 'warn');
          editingUserMsgId = '';
          const res = await window.vibeShell.editAndResendCodeTurn(activeSession.id, msgId, txt);
          if (res && !res.ok && res.error && res.code !== 'QUOTA_EXCEEDED') {
            showToast(res.error, 'warn');
          }
        });
      }

      els.messages.querySelectorAll('.cw-md-link[data-ext-href]').forEach((a) => {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          const url = a.dataset.extHref;
          if (url && /^https?:\/\//i.test(url)) {
            window.vibeShell.openExternalUrl(url);
          }
        });
      });

      els.messages.querySelectorAll('.cw-btn-approve').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await runCardAction(btn, window.vibeShell.approveCodeTool(btn.dataset.aprId, false));
        });
      });
      els.messages.querySelectorAll('.cw-btn-allow-session').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await runCardAction(btn, window.vibeShell.approveCodeTool(btn.dataset.aprId, {
            allowScope: 'session',
            allowPattern: btn.dataset.allowPattern || '',
          }));
        });
      });
      els.messages.querySelectorAll('.cw-btn-allow-project').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await runCardAction(btn, window.vibeShell.approveCodeTool(btn.dataset.aprId, {
            allowScope: 'project',
            allowPattern: btn.dataset.allowPattern || '',
          }));
        });
      });
      els.messages.querySelectorAll('.cw-btn-snap-approve').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await runCardAction(btn, window.vibeShell.approveCodeTool(btn.dataset.aprId, true));
        });
      });
      els.messages.querySelectorAll('.cw-btn-deny').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await runCardAction(btn, window.vibeShell.denyCodeTool(btn.dataset.aprId, '用户在对比卡片中拒绝执行'));
        });
      });
      els.messages.querySelectorAll('.cw-apr-zoom').forEach((btn) => {
        btn.addEventListener('click', () => {
          const msg = (activeSession.messages || []).find((m) => m.id === btn.dataset.toolMsg);
          const tool = msg && (msg.tools || []).find((t) => t.id === btn.dataset.toolId);
          if (tool && typeof onOpenRightReview === 'function') onOpenRightReview(tool);
        });
      });

      els.messages.querySelectorAll('.cw-msg-img-thumb').forEach((btn) => {
        btn.addEventListener('click', () => {
          const siblings = Array.from((btn.parentElement || document).querySelectorAll('.cw-msg-img-thumb'));
          const list = siblings.map((b) => ({ title: b.dataset.imgName || '图片', src: b.dataset.imgSrc || '' }));
          const at = Math.max(0, siblings.indexOf(btn));
          openImagePreviewModal(btn.dataset.imgName, btn.dataset.imgSrc, list, at);
        });
      });

      els.messages.querySelectorAll('.cw-btn-detach-tool').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!activeSession || !window.vibeShell || typeof window.vibeShell.detachCodeTool !== 'function') return;
          btn.disabled = true;
          btn.textContent = '转后台中...';
          await runCardAction(btn, window.vibeShell.detachCodeTool(activeSession.id, btn.dataset.toolId || ''));
        });
      });

      els.messages.querySelectorAll('.cw-btn-abort-tool').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!activeSession) return;
          btn.disabled = true;
          btn.textContent = '中止中...';
          await runCardAction(btn, window.vibeShell.abortCodeTool(activeSession.id, btn.dataset.toolId || ''));
        });
      });

      els.messages.querySelectorAll('.cw-q-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          const qId = btn.dataset.qId;
          const qIdx = Number(btn.dataset.qIdx);
          const optIdx = Number(btn.dataset.optIdx);
          const multi = btn.dataset.multi === '1';
          const qCard = (activeSession.messages || [])
            .flatMap((m) => (Array.isArray(m.questions) ? m.questions : []))
            .find((q) => q && q.id === qId);
          if (!qCard || !qCard.questions[qIdx]) return;
          const optText = qCard.questions[qIdx].options[optIdx];
          if (!optText) return;
          const draft = getOrInitQuestionDraft(qCard);
          const dItem = draft.items[qIdx];
          if (!multi) {
            dItem.selected.clear();
            dItem.selected.add(optText);
            els.messages
              .querySelectorAll(`.cw-q-opt[data-q-id="${CSS.escape(qId)}"][data-q-idx="${qIdx}"]`)
              .forEach((b) => b.classList.toggle('selected', b === btn));
          } else {
            if (dItem.selected.has(optText)) dItem.selected.delete(optText);
            else dItem.selected.add(optText);
            btn.classList.toggle('selected', dItem.selected.has(optText));
          }
        });
      });

      els.messages.querySelectorAll('.cw-q-custom').forEach((inp) => {
        inp.addEventListener('input', () => {
          const qId = inp.dataset.qId;
          const qIdx = Number(inp.dataset.qIdx);
          const qCard = (activeSession.messages || [])
            .flatMap((m) => (Array.isArray(m.questions) ? m.questions : []))
            .find((q) => q && q.id === qId);
          if (!qCard) return;
          const draft = getOrInitQuestionDraft(qCard);
          if (draft.items[qIdx]) draft.items[qIdx].customText = inp.value;
        });
      });

      els.messages.querySelectorAll('.cw-q-submit').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const qId = btn.dataset.qId;
          const qCard = (activeSession.messages || [])
            .flatMap((m) => (Array.isArray(m.questions) ? m.questions : []))
            .find((q) => q && q.id === qId);
          if (!qCard) return;
          const draft = getOrInitQuestionDraft(qCard);
          const answers = (qCard.questions || []).map((q, idx) => ({
            question: q.question,
            selected: Array.from((draft.items[idx] && draft.items[idx].selected) || []),
            customText: String((draft.items[idx] && draft.items[idx].customText) || '').trim(),
          }));
          const hasAny = answers.some((a) => a.selected.length > 0 || a.customText);
          if (!hasAny) {
            showToast('请至少选择一个选项或填写补充说明', 'warn');
            return;
          }
          btn.disabled = true;
          questionDrafts.delete(qId);
          await runCardAction(btn, window.vibeShell.answerCodeQuestion(qId, { answers, cancelled: false }));
        });
      });

      els.messages.querySelectorAll('.cw-q-cancel').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const qId = btn.dataset.qId;
          btn.disabled = true;
          questionDrafts.delete(qId);
          await runCardAction(btn, window.vibeShell.answerCodeQuestion(qId, { answers: [], cancelled: true }));
        });
      });

      els.messages.querySelectorAll('.cw-term-stream').forEach((pre) => {
        pre.scrollTop = pre.scrollHeight;
      });

      els.messages.querySelectorAll('details[data-detail-key]').forEach((det) => {
        det.addEventListener('toggle', () => {
          if (det.dataset.detailKey) {
            detailsOpenState.set(det.dataset.detailKey, det.open);
          }
        });
      });

      if (!editingUserMsgId) {
        if (wasAtBottom || sessionChanged) {
          els.messages.scrollTop = els.messages.scrollHeight;
        } else {
          els.messages.scrollTop = prevScrollTop;
        }
      }
    }

    function cancelHideSubCard() {
      if (modelLeaveTimer) {
        clearTimeout(modelLeaveTimer);
        modelLeaveTimer = null;
      }
    }

    function hideSubCardNow() {
      if (modelHoverTimer) {
        clearTimeout(modelHoverTimer);
        modelHoverTimer = null;
      }
      cancelHideSubCard();
      modelPreviewId = '';
      modelSubCardVisible = false;
      const subCardEl = document.getElementById('cwModelSubCard');
      if (subCardEl) {
        subCardEl.hidden = true;
        subCardEl.style.top = '';
      }
      if (els.modelPopover) {
        els.modelPopover.querySelectorAll('.cw-pop-item.is-previewing').forEach((el) => el.classList.remove('is-previewing'));
      }
    }

    function scheduleHideSubCard(delay = 180) {
      if (modelHoverTimer) {
        clearTimeout(modelHoverTimer);
        modelHoverTimer = null;
      }
      cancelHideSubCard();
      modelLeaveTimer = setTimeout(() => {
        modelLeaveTimer = null;
        hideSubCardNow();
      }, delay);
    }

    function closeAllPopovers() {
      wsPopoverSeq += 1;
      modelFetchSeq += 1;
      openPopover = '';
      hideSubCardNow();
      if (els.workspacePopover) els.workspacePopover.hidden = true;
      if (els.permPopover) els.permPopover.hidden = true;
      if (els.modelPopover) {
        els.modelPopover.hidden = true;
        els.modelPopover.classList.remove('is-stacked');
        els.modelPopover.style.left = '';
      }
      if (els.contextPopover) els.contextPopover.hidden = true;
      if (els.quotaPopover) els.quotaPopover.hidden = true;
    }

    function closeAtPopover() {
      atOpen = false;
      atFiles = [];
      atIndex = 0;
      atMatchRange = null;
      if (els.atPopover) els.atPopover.hidden = true;
    }

    function closeSlashPopover() {
      slashOpen = false;
      slashFiltered = [];
      slashIndex = 0;
      slashMatchRange = null;
      if (els.slashPopover) els.slashPopover.hidden = true;
    }

    async function ensureSlashItemsLoaded(force = false) {
      const wsKey = (activeSession && activeSession.workspace) || '__none__';
      if (!force && slashLoadedKey === wsKey && slashItems.length > 0) {
        return slashItems;
      }
      const res = await window.vibeShell.listSlashItems((activeSession && activeSession.id) || '').catch(() => null);
      if (res && res.ok) {
        slashItems = [...(res.commands || []), ...(res.skills || [])];
        slashLoadedKey = wsKey;
      }
      return slashItems;
    }

    function renderSlashPopover() {
      if (!els.slashPopover) return;
      if (!slashFiltered.length) {
        els.slashPopover.innerHTML = '<div class="cw-at-empty">未找到匹配的指令或技能</div>';
        els.slashPopover.hidden = false;
        slashOpen = true;
        return;
      }
      els.slashPopover.innerHTML = `
        <div class="cw-at-head">斜杠指令与可用技能（↑↓ 选择，Enter 执行/插入）</div>
        <div class="cw-slash-list">
          ${slashFiltered
            .map((item, idx) => {
              const badge = item.kind === 'skill' ? (item.scope === 'project' ? '项目技能' : '技能') : '内置指令';
              return `
                <button type="button" class="cw-slash-item${idx === slashIndex ? ' active' : ''}" data-slash-idx="${idx}">
                  <span class="cw-slash-main">
                    <span class="cw-slash-name mono">/${esc(item.name)}</span>
                    <span class="cw-slash-desc">${esc(item.description || '')}</span>
                  </span>
                  <span class="cw-slash-tag ${item.kind === 'skill' ? 'skill' : ''}">${esc(badge)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      `;
      els.slashPopover.hidden = false;
      slashOpen = true;
      els.slashPopover.querySelectorAll('.cw-slash-item').forEach((btn) => {
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applySlashSelection(Number(btn.dataset.slashIdx));
        });
      });
    }

    async function executeBuiltinSlashCommand(cmdName, restText = '') {
      const cleanCmd = String(cmdName || '').toLowerCase();
      const rest = String(restText || '').trim();
      if (cleanCmd === 'compact') {
        await handleCompactInPlace();
        return true;
      }
      if (cleanCmd === 'handoff') {
        await handleExportHandoff();
        return true;
      }
      if (cleanCmd === 'clear') {
        await createNewSession();
        return true;
      }
      if (cleanCmd === 'review') {
        if (els.promptInput) {
          els.promptInput.value = rest ? `${DEFAULT_REVIEW_PROMPT}\n补充要求：${rest}` : DEFAULT_REVIEW_PROMPT;
          await sendCurrentPrompt();
        }
        return true;
      }
      if (cleanCmd === 'plan' || cleanCmd === 'code') {
        if (!activeSession) return false;
        const targetPerm = cleanCmd === 'plan' ? 'read_only' : 'safe';
        const res = await window.vibeShell.updateSessionContext({
          sessionId: activeSession.id,
          permissionMode: targetPerm,
        });
        if (res && res.ok && res.session) {
          activeSession = res.session;
          renderSessionSidebar();
          renderComposerControls();
          emitActiveSessionChanged();
          showToast(cleanCmd === 'plan' ? '已切换为「仅只读」规划模式' : '已切换为「每次确认」编码模式');
        }
        if (rest && els.promptInput) {
          els.promptInput.value = rest;
          await sendCurrentPrompt();
        }
        return true;
      }
      return false;
    }

    async function applySlashSelection(idx) {
      const item = slashFiltered[idx];
      if (!els.promptInput || !item) {
        closeSlashPopover();
        return;
      }
      const val = els.promptInput.value;
      const range = slashMatchRange || { start: 0, end: val.length };
      const before = val.slice(0, range.start);
      const after = val.slice(range.end);

      if (item.kind === 'command') {
        if (item.name === 'compact' || item.name === 'handoff' || item.name === 'clear') {
          els.promptInput.value = `${before}${after}`.trim();
          els.promptInput.style.height = 'auto';
          closeSlashPopover();
          await executeBuiltinSlashCommand(item.name);
          return;
        }
        if (item.name === 'review') {
          els.promptInput.value = `${before}${DEFAULT_REVIEW_PROMPT}${after}`;
          els.promptInput.style.height = 'auto';
          els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
          els.promptInput.focus();
          closeSlashPopover();
          return;
        }
        if (item.name === 'plan' || item.name === 'code') {
          els.promptInput.value = `${before}${after}`.trim();
          els.promptInput.style.height = 'auto';
          closeSlashPopover();
          await executeBuiltinSlashCommand(item.name);
          els.promptInput.focus();
          return;
        }
      }

      const insertText = `/${item.name} `;
      els.promptInput.value = `${before}${insertText}${after}`;
      const nextPos = before.length + insertText.length;
      els.promptInput.focus();
      els.promptInput.setSelectionRange(nextPos, nextPos);
      closeSlashPopover();
    }

    function renderAtPopover(emptyHint = '') {
      if (!els.atPopover) return;
      if (!atFiles.length) {
        els.atPopover.innerHTML = `<div class="cw-at-empty">${esc(emptyHint || '未找到匹配文件')}</div>`;
        els.atPopover.hidden = false;
        atOpen = true;
        return;
      }
      els.atPopover.innerHTML = `
        <div class="cw-at-head">引用项目文件（↑↓ 选择，Enter 插入）</div>
        <div class="cw-at-list">
          ${atFiles
            .map(
              (fp, idx) => `
              <button type="button" class="cw-at-item${idx === atIndex ? ' active' : ''}" data-at-idx="${idx}">
                <span class="mono cw-at-path">${esc(fp)}</span>
              </button>
            `
            )
            .join('')}
        </div>
      `;
      els.atPopover.hidden = false;
      atOpen = true;
      els.atPopover.querySelectorAll('.cw-at-item').forEach((btn) => {
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applyAtSelection(Number(btn.dataset.atIdx));
        });
      });
    }

    function applyAtSelection(idx) {
      if (!els.promptInput || !atMatchRange || !atFiles[idx]) {
        closeAtPopover();
        return;
      }
      const fp = atFiles[idx];
      const val = els.promptInput.value;
      const before = val.slice(0, atMatchRange.start);
      const after = val.slice(atMatchRange.end);
      const insertText = `@${fp} `;
      els.promptInput.value = `${before}${insertText}${after}`;
      const nextPos = before.length + insertText.length;
      els.promptInput.focus();
      els.promptInput.setSelectionRange(nextPos, nextPos);
      closeAtPopover();
    }

    async function renderWorkspacePopover({ scrollToActive = false } = {}) {
      if (!els.workspacePopover) return;
      if (!workspaceState.workspaces || !workspaceState.workspaces.length) {
        workspaceState = await window.vibeShell.listWorkspaces().catch(() => workspaceState);
      }

      const buildWorkspaceRowsHtml = () => {
        const list = workspaceState.workspaces || [];
        const curWs = (activeSession && activeSession.workspace) || '';
        const curExtras = new Set((activeSession && activeSession.extraWorkspaces) || []);
        const q = wsSearchQuery.trim().toLowerCase();
        const filtered = list.filter((w) => {
          if (!q) return true;
          return `${folderDisplayName(w)} ${w.alias || ''} ${w.path || ''}`.toLowerCase().includes(q);
        });
        if (!filtered.length) return '<div class="cw-at-empty">暂无匹配的项目目录</div>';
        return filtered
          .map((w) => {
            const isMain = curWs === w.alias;
            const isExtra = !isMain && curExtras.has(w.alias);
            const titleName = folderDisplayName(w);
            return `
              <div class="cw-ws-row${isMain ? ' active' : ''}">
                <button type="button" class="cw-ws-pick" data-ws-pick="${esc(w.alias)}" title="${esc(w.path || '')}">
                  <span class="cw-ws-row-main">
                    <span class="cw-ws-name">${esc(titleName)}</span>
                    <span class="cw-ws-sub mono">${esc(w.path || w.alias)}</span>
                  </span>
                  ${isMain ? '<span class="cw-pop-check">✓</span>' : ''}
                </button>
                ${
                  curWs && !isMain
                    ? `<button type="button" class="cw-ws-ref-btn${isExtra ? ' active' : ''}" data-ws-extra="${esc(w.alias)}" title="附加为本会话只读/联调参考目录">${isExtra ? '参考✓' : '+ 参考'}</button>`
                    : ''
                }
              </div>
            `;
          })
          .join('');
      };

      const curWsOuter = (activeSession && activeSession.workspace) || '';
      els.workspacePopover.innerHTML = `
        <div class="cw-ws-head">
          <input type="search" id="inpPopWsSearch" class="search-input compact full" placeholder="搜索常用项目文件夹..." value="${esc(wsSearchQuery)}" />
        </div>
        <div class="cw-pop-list cw-ws-list"></div>
        <div class="cw-pop-footer">
          <button type="button" class="cw-pop-footer-btn" id="btnPopPickLocalFolder">
            <span class="cw-pop-footer-title">${FOLDER_PICK_ICON_SVG}<span>选择本地文件夹…</span></span>
          </button>
          ${
            curWsOuter
              ? `<button type="button" class="cw-pop-footer-btn" id="btnPopClearWs">
                  <span class="cw-pop-footer-title">${UNBIND_WS_ICON_SVG}<span>不绑定文件夹（纯对话）</span></span>
                </button>`
              : ''
          }
        </div>
      `;

      const bindWsRows = ({ centerActive = false } = {}) => {
        const listEl = els.workspacePopover.querySelector('.cw-ws-list');
        if (!listEl) return;
        const prevScroll = listEl.scrollTop;
        listEl.innerHTML = buildWorkspaceRowsHtml();
        if (centerActive) {
          const activeRow = listEl.querySelector('.cw-ws-row.active');
          if (activeRow) {
            const lRect = listEl.getBoundingClientRect();
            const rRect = activeRow.getBoundingClientRect();
            if (lRect.height > 0 && rRect.height > 0) {
              const target = listEl.scrollTop + (rRect.top - lRect.top) - (lRect.height - rRect.height) / 2;
              listEl.scrollTop = Math.max(0, Math.round(target));
            }
          }
        } else {
          listEl.scrollTop = prevScroll;
        }

        listEl.querySelectorAll('[data-ws-pick]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            if (!activeSession) return;
            const alias = btn.dataset.wsPick;
            const res = await window.vibeShell.updateSessionContext({ sessionId: activeSession.id, workspace: alias });
            if (res && res.ok) {
              activeSession = res.session;
              closeAllPopovers();
              renderAll();
              emitActiveSessionChanged();
            }
          });
        });

        listEl.querySelectorAll('[data-ws-extra]').forEach((btn) => {
          btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (!activeSession) return;
            const al = btn.dataset.wsExtra;
            const nextExtras = new Set(activeSession.extraWorkspaces || []);
            if (nextExtras.has(al)) nextExtras.delete(al);
            else nextExtras.add(al);
            const res = await window.vibeShell.updateSessionContext({
              sessionId: activeSession.id,
              extraWorkspaces: Array.from(nextExtras),
            });
            if (res && res.ok) {
              activeSession = res.session;
              renderComposerControls();
              bindWsRows({ centerActive: false });
              emitActiveSessionChanged();
            }
          });
        });
      };

      bindWsRows({ centerActive: scrollToActive });

      const searchInp = document.getElementById('inpPopWsSearch');
      if (searchInp) {
        let wsComposing = false;
        searchInp.addEventListener('compositionstart', () => { wsComposing = true; });
        searchInp.addEventListener('compositionend', (e) => {
          wsComposing = false;
          wsSearchQuery = e.target.value;
          bindWsRows({ centerActive: false });
        });
        searchInp.addEventListener('input', (e) => {
          if (wsComposing) return;
          wsSearchQuery = e.target.value;
          bindWsRows({ centerActive: false });
        });
      }

      const pickLocalBtn = document.getElementById('btnPopPickLocalFolder');
      if (pickLocalBtn) {
        pickLocalBtn.addEventListener('click', async () => {
          const pick = await window.vibeShell.pickWorkspaceFolder();
          if (!pick || pick.canceled || !pick.path) return;
          try {
            const added = await window.vibeShell.addWorkspace(pick.path, '');
            workspaceState = added || workspaceState;
            const alias = (added && added.registered) || '';
            if (activeSession && alias) {
              const res = await window.vibeShell.updateSessionContext({
                sessionId: activeSession.id,
                workspace: alias,
              });
              if (res && res.ok) {
                activeSession = res.session;
              }
            }
            closeAllPopovers();
            renderAll();
            emitActiveSessionChanged();
            showToast(`已绑定项目：${folderDisplayName({ alias, path: pick.path })}`);
          } catch (err) {
            showToast(err.message || '添加文件夹失败', 'err');
          }
        });
      }

      const clearBtn = document.getElementById('btnPopClearWs');
      if (clearBtn) {
        clearBtn.addEventListener('click', async () => {
          if (!activeSession) return;
          const res = await window.vibeShell.updateSessionContext({
            sessionId: activeSession.id,
            workspace: '',
            extraWorkspaces: [],
          });
          if (res && res.ok) {
            activeSession = res.session;
            closeAllPopovers();
            renderAll();
            emitActiveSessionChanged();
          }
        });
      }
    }

    /** 命令免确认白名单管理弹窗：本会话 / 本项目分段展示，支持单条撤销与一键清空 */
    async function openAllowlistManager() {
      if (!activeSession) {
        showToast('请先选择或新建一个会话', 'warn');
        return;
      }
      const sid = activeSession.id;
      const renderBody = (data) => {
        const sessionRules = Array.isArray(data.sessionRules) ? data.sessionRules : [];
        const projectRules = Array.isArray(data.projectRules) ? data.projectRules : [];
        const section = (title, scope, rules, clearLabel) => `
          <div class="cw-allow-sec">
            <div class="cw-allow-sec-head">
              <span>${esc(title)}（${rules.length}）</span>
              ${rules.length ? `<button type="button" class="btn-mini-danger" data-allow-clear="${scope}">${esc(clearLabel)}</button>` : ''}
            </div>
            ${rules.length
              ? `<div class="cw-allow-list">${rules
                  .map(
                    (r) => `<div class="cw-allow-row"><span class="mono cw-allow-pat">${esc(r)}</span><button type="button" class="btn-mini-ghost" data-allow-del="${scope}" data-pat="${esc(r)}">撤销</button></div>`
                  )
                  .join('')}</div>`
              : '<div class="empty-hint">暂无规则（在命令审批卡片点「本会话记住 / 本项目记住」即可添加）</div>'}
          </div>`;
        return `
          ${section('本会话白名单', 'session', sessionRules, '清空本会话')}
          ${section('本项目白名单', 'project', projectRules, '清空本项目')}
        `;
      };
      const load = async () => {
        const data = await window.vibeShell.getSessionAllowlist(sid).catch(() => null);
        return data && data.ok ? data : { sessionRules: [], projectRules: [], projectKey: '' };
      };
      const mount = async () => {
        const data = await load();
        const body = document.getElementById('vibeModalBody');
        if (!body) return;
        body.innerHTML = renderBody(data);
        body.querySelectorAll('[data-allow-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const scope = btn.dataset.allowDel;
            const pat = btn.dataset.pat || '';
            if (scope === 'session') await window.vibeShell.removeSessionAllowlistRule(sid, pat);
            else await window.vibeShell.removeProjectAllowlistRule(data.projectKey, pat);
            showToast(`已撤销规则：${pat}`);
            await refreshSessionAfterAllowlistChange();
            await mount();
          });
        });
        body.querySelectorAll('[data-allow-clear]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const scope = btn.dataset.allowClear;
            const ok = await confirmDialog(
              scope === 'session' ? '清空本会话白名单' : '清空本项目白名单',
              '清空后相应命令将再次弹出审批卡片，确定继续？'
            );
            if (!ok) {
              await openAllowlistManager();
              return;
            }
            if (scope === 'session') await window.vibeShell.clearSessionAllowlist(sid);
            else await window.vibeShell.clearProjectAllowlist(data.projectKey);
            showToast('已清空');
            await refreshSessionAfterAllowlistChange();
            await openAllowlistManager();
          });
        });
      };
      openModal({
        title: '命令免确认白名单',
        bodyHtml: '<div class="empty-hint">加载中…</div>',
        footerHtml: '<button type="button" class="btn-ghost" id="cwAllowClose">关闭</button>',
        onMount: () => {
          const closeBtn = document.getElementById('cwAllowClose');
          if (closeBtn) closeBtn.addEventListener('click', closeModal);
          mount();
        },
      });
    }

    async function refreshSessionAfterAllowlistChange() {
      try {
        const fresh = await window.vibeShell.getCodeSession(activeSession.id);
        const sessObj = fresh && (fresh.session || fresh);
        if (sessObj && activeSession && sessObj.id === activeSession.id) activeSession = sessObj;
      } catch {
        // 刷新失败不阻断
      }
    }

    /** 粘贴/拖入的图片文件：>25MB 拒绝；>8MB 等比压缩到长边 ≤ 2048px 的 JPEG（质量 0.85）后再保存 */
    function computeCompressedSize(w, h, maxEdge = 2048) {
      const longEdge = Math.max(w, h);
      if (!longEdge || longEdge <= maxEdge) return { w, h };
      const k = maxEdge / longEdge;
      return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
    }
    function readBlobAsDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.readAsDataURL(blob);
      });
    }
    async function attachImageFile(file) {
      if (!file || !activeSession) return false;
      const SOFT = 8 * 1024 * 1024;
      const HARD = 25 * 1024 * 1024;
      if (file.size > HARD) {
        showToast(`图片超过 25MB（${(file.size / 1048576).toFixed(1)}MB），已拒绝，请先压缩`, 'warn');
        return false;
      }
      let dataUrl = '';
      let mimeType = file.type || 'image/png';
      try {
        if (file.size > SOFT) {
          const bmp = await createImageBitmap(file);
          const size = computeCompressedSize(bmp.width, bmp.height);
          const canvas = document.createElement('canvas');
          canvas.width = size.w;
          canvas.height = size.h;
          canvas.getContext('2d').drawImage(bmp, 0, 0, size.w, size.h);
          if (bmp.close) bmp.close();
          dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          mimeType = 'image/jpeg';
          showToast('图片较大，已自动压缩', 'warn');
        } else {
          dataUrl = await readBlobAsDataUrl(file);
        }
      } catch (err) {
        showToast(`图片处理失败：${(err && err.message) || err}`, 'warn');
        return false;
      }
      const saved = await window.vibeShell.saveCodeAttachment({
        sessionId: activeSession.id,
        name: `截图_${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}_${Math.random().toString(36).slice(2, 5)}.${mimeType.includes('jpeg') ? 'jpg' : 'png'}`,
        mimeType,
        dataUrl,
      });
      if (saved && saved.ok && saved.attachment) {
        pendingAttachments.push({ ...saved.attachment, previewUrl: dataUrl });
        return true;
      }
      if (saved && saved.error) showToast(saved.error, 'warn');
      return false;
    }

    function renderPermPopover() {
      if (!els.permPopover) return;
      const curPerm = (activeSession && PERM_LABEL_MAP[activeSession.permissionMode]) ? activeSession.permissionMode : 'safe';
      els.permPopover.innerHTML = `
        <div class="cw-perm-body">
          <div class="cw-pop-list">
            ${PERM_OPTIONS.map(
              (opt) => `
                <button type="button" class="cw-perm-item${curPerm === opt.id ? ' active' : ''}" data-pick-perm="${opt.id}">
                  <span class="cw-perm-row-head">
                    <span class="cw-perm-title">${esc(opt.label)}</span>
                    <span class="cw-pop-sub">${curPerm === opt.id ? '✓ 当前' : esc(opt.badge)}</span>
                  </span>
                  <span class="cw-perm-desc">${esc(opt.desc)}</span>
                </button>
              `
            ).join('')}
          </div>
        </div>
        <div class="cw-pop-footer">
          <button type="button" class="cw-pop-footer-btn" id="btnCwAllowlistManage" title="查看、撤销或清空本会话 / 本项目已记住的免确认命令规则">
            <span class="cw-pop-footer-title">${ALLOWLIST_ICON_SVG}<span>命令免确认白名单</span></span>
            <span class="cw-pop-action-hint">管理 ›</span>
          </button>
        </div>
      `;
      const manageBtn = els.permPopover.querySelector('#btnCwAllowlistManage');
      if (manageBtn) {
        manageBtn.addEventListener('click', () => {
          closeAllPopovers();
          openAllowlistManager();
        });
      }
      els.permPopover.querySelectorAll('[data-pick-perm]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!activeSession) return;
          const res = await window.vibeShell.updateSessionContext({
            sessionId: activeSession.id,
            permissionMode: btn.dataset.pickPerm,
          });
          if (res && res.ok) {
            activeSession = res.session;
            closeAllPopovers();
            renderComposerControls();
            emitActiveSessionChanged();
          }
        });
      });
    }

    function syncModelPopoverLayoutMode() {
      if (!els.modelPopover || els.modelPopover.hidden) return;
      const anchor = els.modelPopover.closest('.cw-popover-anchor');
      const rect = anchor ? anchor.getBoundingClientRect() : null;
      const drawerEl = document.getElementById('inspectorDrawer');
      const drawerOpen = Boolean(drawerEl && !drawerEl.classList.contains('collapsed'));
      const drawerW = drawerOpen ? drawerEl.getBoundingClientRect().width : 0;
      const effectiveRight = window.innerWidth - (drawerOpen ? Math.min(drawerW, 240) : 0) - 16;
      const availRight = rect ? effectiveRight - rect.left : window.innerWidth - 32;
      const shouldStack = window.innerWidth < 680 || availRight < 606;
      els.modelPopover.classList.toggle('is-stacked', shouldStack);
      if (rect && rect.left + 324 > window.innerWidth - 12) {
        const clampedOffset = Math.max(-rect.left + 12, window.innerWidth - 12 - 324 - rect.left);
        els.modelPopover.style.left = `${Math.round(clampedOffset)}px`;
      } else {
        els.modelPopover.style.left = '';
      }
      const subCardEl = document.getElementById('cwModelSubCard');
      if (subCardEl && shouldStack) {
        subCardEl.style.top = '';
      }
    }

    function renderModelPopover({ preserveSubCard = false, scrollToActive = false } = {}) {
      if (!els.modelPopover) return;
      const prevOuterScroll = els.modelPopover.querySelector('.cw-model-scroll');
      const savedOuterScrollTop = prevOuterScroll ? prevOuterScroll.scrollTop : 0;
      const curModel = (activeSession && activeSession.model) || engineConfig.defaultApiModel || 'gemini-4-neon';
      const curThink = (activeSession && activeSession.thinkingLevel) || engineConfig.thinkingLevel || 'medium';
      const allApiModels = Array.isArray(modelCatalog.apiModels) ? modelCatalog.apiModels : [];
      const primaryModels = allApiModels.filter((m) => !m.isSecondary);
      const secondaryModels = allApiModels.filter((m) => m.isSecondary);
      const compatModels = Array.isArray(modelCatalog.compatModels) ? modelCatalog.compatModels : [];

      if (secondaryModels.some((m) => m.id === curModel)) {
        modelSecondaryOpen = true;
      }

      const resolveModelDescriptor = (modelId) => {
        const clean = String(modelId || '').trim();
        const foundCompat = compatModels.find((m) => m && m.id === clean);
        if (foundCompat) return { engine: 'openai-compat', meta: foundCompat };
        const foundApi = allApiModels.find((m) => m && m.id === clean);
        if (foundApi) return { engine: 'api', meta: foundApi };
        if (isCompatModelId(clean)) {
          return {
            engine: 'openai-compat',
            meta: {
              id: clean,
              rawModelId: extractCompatRawName(clean),
              label: extractCompatRawName(clean),
              providerName: '兼容 OpenAI',
              contextLimit: 131072,
              supportsThinking: false,
            },
          };
        }
        return {
          engine: 'api',
          meta: {
            id: clean || 'gemini-4-neon',
            label: formatDisplayModelName(clean || 'gemini-4-neon'),
            contextLimit: 1048576,
            supportsThinking: /gemini-(2\.5|3|4)/i.test(clean || 'gemini-4-neon'),
          },
        };
      };

      if (!preserveSubCard) {
        modelPreviewId = '';
        modelSubCardVisible = false;
      }

      const buildItemHtml = (engineName, m) => {
        const isSel = curModel === m.id;
        const isPrev = modelSubCardVisible && modelPreviewId === m.id;
        const hasThink = isThinkingConfigurable(engineName, m.id);
        const rememberedLv = hasThink ? resolveRememberedThinkLevel(engineName, m.id, m, curModel, curThink) : '';
        const thinkWord = rememberedLv ? (THINK_LABELS[rememberedLv] || '中') : '';
        const shownName = engineName === 'openai-compat' ? (m.rawModelId || m.label || m.id) : (m.label || m.id);
        const shownTitle = engineName === 'openai-compat' ? `${shownName} (${m.providerName || '兼容 OpenAI'})` : m.id;

        const rightParts = [];
        if (m.isCustom) {
          rightParts.push('<span class="cw-pop-sub">自定义</span>');
        } else if (engineName === 'openai-compat' && m.providerName) {
          rightParts.push(`<span class="cw-pop-provider-tag" title="${esc(m.providerName)}">${esc(m.providerName)}</span>`);
        } else if (m.tag) {
          rightParts.push(`<span class="cw-pop-sub">${esc(m.tag)}</span>`);
        }
        rightParts.push(`<span class="cw-pop-think-val">${hasThink && thinkWord ? esc(thinkWord) : ''}</span>`);
        if (m.isCustom) {
          rightParts.push(`<button type="button" class="cw-custom-del" data-remove-custom="${esc(m.id)}" title="移除自定义模型">×</button>`);
        }
        rightParts.push('<span class="cw-pop-arrow" aria-hidden="true">›</span>');

        return `
          <div class="cw-pop-item${isSel ? ' active' : ''}${isPrev ? ' is-previewing' : ''}" role="button" tabindex="0" data-pick-engine="${engineName}" data-pick-model="${esc(m.id)}" data-has-think="${hasThink ? '1' : '0'}" title="${esc(shownTitle)}">
            <span class="cw-pop-check-slot${isSel ? ' cw-pop-check' : ''}" aria-hidden="true">${isSel ? '✓' : ''}</span>
            <span class="cw-pop-name">${esc(shownName)}</span>
            <span class="cw-pop-right">${rightParts.join('')}</span>
          </div>
        `;
      };

      const positionSubCardForRow = (rowEl) => {
        const subCardEl = document.getElementById('cwModelSubCard');
        if (!subCardEl || subCardEl.hidden || !els.modelPopover || els.modelPopover.hidden) return;
        syncModelPopoverLayoutMode();
        if (els.modelPopover.classList.contains('is-stacked')) {
          subCardEl.style.top = '';
          return;
        }
        if (!rowEl) return;
        const popRect = els.modelPopover.getBoundingClientRect();
        const rowRect = rowEl.getBoundingClientRect();
        const subHeight = subCardEl.offsetHeight || 220;
        const idealTop = rowRect.top - popRect.top - 10;
        const minTop = 12 - popRect.top;
        const maxBottomTop = Math.min(popRect.height - subHeight, window.innerHeight - 12 - popRect.top - subHeight);
        const clampedTop = maxBottomTop < minTop ? minTop : Math.max(minTop, Math.min(maxBottomTop, idealTop));
        subCardEl.style.top = `${Math.round(clampedTop)}px`;
      };

      const renderSubCard = (targetModelId, rowEl = null) => {
        const subCardEl = document.getElementById('cwModelSubCard');
        if (!subCardEl || !targetModelId) return;
        const { engine: engineName, meta } = resolveModelDescriptor(targetModelId);
        const shownName = engineName === 'openai-compat' ? (meta.rawModelId || meta.label || meta.id) : (meta.label || meta.id);
        const providerBadge = engineName === 'openai-compat' ? (meta.providerName || '兼容 OpenAI') : 'Gemini API';
        const isDs = isDeepSeekModelMeta(engineName, meta, meta.id);
        const ctxNum = Number(meta.contextLimit) || (engineName === 'api' ? 1048576 : 131072);
        const ctxLabel = formatCompactCtxLimit(ctxNum);
        const levels = getSupportedThinkLevelsForModel(engineName, meta, meta.id);
        const supportsThink = levels.length > 0;
        const rememberedLv = supportsThink ? resolveRememberedThinkLevel(engineName, meta.id, meta, curModel, curThink) : '';
        const thinkWord = rememberedLv ? (THINK_LABELS[rememberedLv] || '中') : '未启用';
        const activeLevelObj = levels.find((l) => l.id === rememberedLv) || levels[0] || null;

        let descText = '';
        if (!isRedundantModelDesc(meta.description, shownName, meta.id)) {
          descText = String(meta.description).trim();
        } else if (isDs) {
          descText = `支持 ${ctxLabel} 上下文窗口、原生思维链与工具调用；极致档可达 128K 输出。`;
        } else if (engineName === 'openai-compat') {
          descText = `${providerBadge} OpenAI 兼容通道 · 支持工具调用与 ${ctxLabel} 上下文窗口。`;
        } else if (meta.isSecondary) {
          descText = 'Google Gemini 专项模型（生图 / 音频 / 开源 / 具身操控等）。';
        } else {
          descText = `Google Gemini 主力编码与推理模型 · 支持 ${ctxLabel} 超长上下文。`;
        }

        const isActiveNow = meta.id === curModel;
        const statusText = isActiveNow ? '当前已启用' : '点击左列切换，或直接点选上方档位启用';
        const levelHint = supportsThink
          ? `${(activeLevelObj && activeLevelObj.desc) || ''} · ${statusText}`
          : engineName === 'openai-compat'
          ? '该兼容渠道当前未开启 reasoning_effort 思考档位参数。'
          : '该专项模型暂不支持调节思考深度。';

        const isCtxMatch = (optVal) => (optVal >= 1000000 ? ctxNum >= 1000000 : ctxNum === optVal);
        const ctxControlHtml =
          engineName === 'openai-compat'
            ? `<div class="cw-think-segs cw-ctx-segs" role="group" aria-label="上下文窗口">
                ${SUB_CTX_OPTIONS.map(
                  (opt) =>
                    `<button type="button" class="cw-ctx-seg${isCtxMatch(opt.val) ? ' active' : ''}" data-sub-ctx-limit="${opt.val}" data-provider-id="${esc(meta.providerId || '')}">${esc(opt.label)}</button>`
                ).join('')}
              </div>`
            : '';

        subCardEl.innerHTML = `
          <div class="cw-sub-head">
            <div class="cw-sub-title-row">
              <span class="cw-sub-title" title="${esc(shownName)}">${esc(shownName)}</span>
              <span class="cw-sub-provider">${esc(providerBadge)}</span>
            </div>
            <div class="cw-sub-desc">${esc(descText)}</div>
          </div>
          <div class="cw-sub-divider"></div>
          <div class="cw-sub-section">
            <div class="cw-sub-row-head">
              <span class="cw-sub-label">思考强度</span>
              <span class="cw-sub-val">${esc(thinkWord)}</span>
            </div>
            ${
              supportsThink
                ? `<div class="cw-think-segs cw-think-segs-sub" role="group" aria-label="思考强度">
                    ${levels
                      .map(
                        (lv) =>
                          `<button type="button" class="cw-think-seg${rememberedLv === lv.id ? ' active' : ''}" data-think-lv="${esc(lv.id)}" data-target-engine="${esc(engineName)}" data-target-model="${esc(meta.id)}" title="${esc(lv.desc)}">${esc(lv.label)}</button>`
                      )
                      .join('')}
                  </div>
                  <div class="cw-sub-hint">${esc(levelHint)}</div>`
                : `<div class="cw-sub-hint">${esc(levelHint)}</div>
                  ${engineName === 'openai-compat' ? '<button type="button" class="link-btn cw-sub-edit-btn" id="btnSubEditProvider">前往设置开启 →</button>' : ''}`
            }
          </div>
          <div class="cw-sub-divider"></div>
          <div class="cw-sub-section cw-sub-ctx-section">
            <div class="cw-sub-ctx-row">
              <span class="cw-sub-label">上下文窗口</span>
              <span class="cw-sub-ctx-val">
                <strong>${esc(ctxLabel)}</strong>
                ${engineName === 'api' ? '<span class="cw-sub-fixed-tag">官方固定</span>' : ''}
              </span>
            </div>
            ${ctxControlHtml}
          </div>
          <div class="cw-sub-foot">已为每个模型独立记忆思考档位，切换自动恢复</div>
        `;
        subCardEl.hidden = false;
        modelSubCardVisible = true;
        const targetRowEl =
          rowEl ||
          Array.from(els.modelPopover.querySelectorAll('[data-pick-model]')).find((el) => el.dataset.pickModel === targetModelId) ||
          null;
        positionSubCardForRow(targetRowEl);

        subCardEl.querySelectorAll('.cw-think-seg').forEach((tBtn) => {
          tBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            if (!activeSession) return;
            cancelHideSubCard();
            if (modelHoverTimer) {
              clearTimeout(modelHoverTimer);
              modelHoverTimer = null;
            }
            const pickedLv = tBtn.dataset.thinkLv || 'medium';
            const targetEngine = tBtn.dataset.targetEngine || engineName;
            const targetModel = tBtn.dataset.targetModel || meta.id;
            const seq = ++modelThinkSeq;

            const prevScrollEl = els.modelPopover.querySelector('.cw-model-scroll');
            const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;
            const prevModelNow = activeSession.model;

            const res = await window.vibeShell.switchSessionEngine({
              sessionId: activeSession.id,
              engine: targetEngine,
              model: targetModel,
              thinkingLevel: pickedLv,
            });
            if (seq !== modelThinkSeq || openPopover !== 'model') return;
            if (res && res.ok && res.session) {
              activeSession = res.session;
              if (!modelCatalog.modelThinkingPrefs) modelCatalog.modelThinkingPrefs = {};
              modelCatalog.modelThinkingPrefs[targetModel] = res.session.thinkingLevel || pickedLv;
              if (!engineConfig.modelThinkingPrefs) engineConfig.modelThinkingPrefs = {};
              engineConfig.modelThinkingPrefs[targetModel] = res.session.thinkingLevel || pickedLv;

              renderComposerControls();
              renderMeters();
              if (prevModelNow !== res.session.model) {
                renderMessages();
                emitActiveSessionChanged();
              }
              modelPreviewId = targetModel;
              modelSubCardVisible = true;
              renderModelPopover({ preserveSubCard: true });
              const nextScrollEl = els.modelPopover.querySelector('.cw-model-scroll');
              if (nextScrollEl) nextScrollEl.scrollTop = prevScrollTop;
            }
          });
        });

        subCardEl.querySelectorAll('.cw-ctx-seg').forEach((cBtn) => {
          cBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            cancelHideSubCard();
            const pickedLimit = Number(cBtn.dataset.subCtxLimit || 131072);
            const providerId = cBtn.dataset.providerId || meta.providerId || '';
            const providers = Array.isArray(modelCatalog.compatProviders) ? modelCatalog.compatProviders : [];
            const providerObj = providers.find((p) => p && p.id === providerId);
            if (!providerObj) {
              showToast('未找到对应兼容渠道配置', 'warn');
              return;
            }
            const seq = ++modelCtxSeq;
            const prevScrollEl = els.modelPopover.querySelector('.cw-model-scroll');
            const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : 0;

            const res = await window.vibeShell.upsertCompatProvider({
              id: providerObj.id,
              preset: providerObj.preset,
              name: providerObj.name,
              baseUrl: providerObj.baseUrl,
              enabled: providerObj.enabled !== false,
              useProxy: Boolean(providerObj.useProxy),
              supportsReasoningEffort: Boolean(providerObj.supportsReasoningEffort),
              models: Array.isArray(providerObj.models) ? providerObj.models : [],
              fetchedModels: Array.isArray(providerObj.fetchedModels) ? providerObj.fetchedModels : [],
              contextLimit: pickedLimit,
            });
            if (seq !== modelCtxSeq) return;
            if (!res || !res.ok) {
              showToast((res && res.error) || '更新上下文窗口失败', 'warn');
              return;
            }
            if (res.catalog) modelCatalog = res.catalog;
            if (res.config) engineConfig = res.config;
            if (activeSession && isCompatModelId(activeSession.model)) {
              const curCompatPrefix = `compat:${providerObj.id}:`;
              if (String(activeSession.model).startsWith(curCompatPrefix) && activeSession.contextUsage) {
                const used = Number(activeSession.contextUsage.usedTokens) || 0;
                activeSession.contextUsage = {
                  ...activeSession.contextUsage,
                  maxTokens: pickedLimit,
                  percent: Math.min(100, Number(((used / pickedLimit) * 100).toFixed(1))),
                };
                renderMeters();
              }
            }
            showToast(`已将「${providerObj.name}」上下文上限设为 ${formatCompactCtxLimit(pickedLimit)}`);
            if (openPopover === 'model' && els.modelPopover && !els.modelPopover.hidden) {
              modelPreviewId = meta.id;
              modelSubCardVisible = true;
              renderModelPopover({ preserveSubCard: true });
              const nextScrollEl = els.modelPopover.querySelector('.cw-model-scroll');
              if (nextScrollEl) nextScrollEl.scrollTop = prevScrollTop;
            }
          });
        });

        const jumpEditModels = (ev) => {
          ev.stopPropagation();
          if (typeof onOpenStudio === 'function') {
            closeAllPopovers();
            onOpenStudio('models');
          }
        };
        const subEditProv = subCardEl.querySelector('#btnSubEditProvider');
        if (subEditProv) subEditProv.addEventListener('click', jumpEditModels);
      };

      const renderListIntoBody = ({ centerActive = false, restoreScrollTop = null } = {}) => {
        const scrollEl = els.modelPopover.querySelector('.cw-model-scroll');
        if (!scrollEl) return;
        const prevTop = scrollEl.scrollTop;
        const primaryRows = primaryModels.map((m) => buildItemHtml('api', m)).join('');
        const compatRows = compatModels.length
          ? `<div class="cw-pop-divider">兼容 OpenAI 渠道</div>${compatModels.map((m) => buildItemHtml('openai-compat', m)).join('')}`
          : '';
        const secondaryRows = secondaryModels.length
          ? `<button type="button" class="cw-secondary-toggle" id="btnToggleSecondaryModels" aria-expanded="${modelSecondaryOpen ? 'true' : 'false'}">
              <span>${modelSecondaryOpen ? '▾' : '▸'} 非主力 / 专项模型（生图·音频·开源）</span>
              <span class="cw-pop-sub">${secondaryModels.length} 个</span>
            </button>
            ${modelSecondaryOpen ? `<div class="cw-secondary-list">${secondaryRowsHtml(secondaryModels)}</div>` : ''}`
          : '';

        scrollEl.innerHTML = `<div class="cw-pop-list">${primaryRows}${compatRows}${secondaryRows}</div>`;
        if (centerActive) {
          const activeRow = scrollEl.querySelector('.cw-pop-item.active');
          if (activeRow) {
            const sRect = scrollEl.getBoundingClientRect();
            const aRect = activeRow.getBoundingClientRect();
            if (sRect.height > 0 && aRect.height > 0) {
              const targetTop = scrollEl.scrollTop + (aRect.top - sRect.top) - (sRect.height - aRect.height) / 2;
              scrollEl.scrollTop = Math.max(0, Math.round(targetTop));
            }
          }
        } else if (typeof restoreScrollTop === 'number' && restoreScrollTop > 0) {
          scrollEl.scrollTop = restoreScrollTop;
        } else {
          scrollEl.scrollTop = prevTop;
        }

        const toggleSecBtn = scrollEl.querySelector('#btnToggleSecondaryModels');
        if (toggleSecBtn) {
          toggleSecBtn.addEventListener('mouseenter', () => scheduleHideSubCard(160));
          toggleSecBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            modelSecondaryOpen = !modelSecondaryOpen;
            renderListIntoBody();
          });
        }
        scrollEl.querySelectorAll('.cw-pop-divider').forEach((divEl) => {
          divEl.addEventListener('mouseenter', () => scheduleHideSubCard(160));
        });

        scrollEl.querySelectorAll('.cw-custom-del').forEach((delBtn) => {
          delBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const targetId = delBtn.dataset.removeCustom || '';
            if (!targetId) return;
            const res = await window.vibeShell.removeCustomModel(targetId);
            if (res && res.ok) {
              modelCatalog = res.catalog;
              showToast(`已移除自定义模型 ${targetId}`);
              renderModelPopover({ preserveSubCard: false });
            } else {
              showToast((res && res.error) || '移除自定义模型失败', 'warn');
            }
          });
        });

        const pickModelRow = async (rowEl) => {
          if (!activeSession || !rowEl) return;
          if (modelHoverTimer) {
            clearTimeout(modelHoverTimer);
            modelHoverTimer = null;
          }
          cancelHideSubCard();
          const seq = ++modelThinkSeq;
          const res = await window.vibeShell.switchSessionEngine({
            sessionId: activeSession.id,
            engine: rowEl.dataset.pickEngine,
            model: rowEl.dataset.pickModel,
          });
          if (seq !== modelThinkSeq) return;
          if (res && res.ok) {
            activeSession = res.session;
            closeAllPopovers();
            renderAll();
          }
        };

        const schedulePreview = (rowEl) => {
          cancelHideSubCard();
          const targetId = (rowEl && rowEl.dataset && rowEl.dataset.pickModel) || '';
          if (!targetId) return;
          if (modelSubCardVisible && targetId === modelPreviewId) {
            if (modelHoverTimer) {
              clearTimeout(modelHoverTimer);
              modelHoverTimer = null;
            }
            positionSubCardForRow(rowEl);
            return;
          }
          if (modelHoverTimer) {
            clearTimeout(modelHoverTimer);
            modelHoverTimer = null;
          }
          const delay = modelSubCardVisible ? 45 : 75;
          modelHoverTimer = setTimeout(() => {
            modelHoverTimer = null;
            if (openPopover !== 'model' || !els.modelPopover || els.modelPopover.hidden) return;
            modelPreviewId = targetId;
            els.modelPopover.querySelectorAll('.cw-pop-item').forEach((el) => {
              el.classList.toggle('is-previewing', el.dataset.pickModel === targetId);
            });
            renderSubCard(targetId, rowEl);
          }, delay);
        };

        scrollEl.querySelectorAll('[data-pick-engine]').forEach((rowEl) => {
          rowEl.addEventListener('mouseenter', () => schedulePreview(rowEl));
          rowEl.addEventListener('focus', () => schedulePreview(rowEl));
          rowEl.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.target && ev.target.closest && ev.target.closest('.cw-custom-del')) return;
            pickModelRow(rowEl);
          });
          rowEl.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              ev.stopPropagation();
              pickModelRow(rowEl);
            }
          });
        });

        if (!scrollEl.dataset.scrollBound) {
          scrollEl.dataset.scrollBound = '1';
          scrollEl.addEventListener('scroll', () => {
            if (!modelSubCardVisible || !modelPreviewId) return;
            const rowEl = Array.from(scrollEl.querySelectorAll('[data-pick-model]')).find(
              (el) => el.dataset.pickModel === modelPreviewId
            );
            if (!rowEl) {
              hideSubCardNow();
              return;
            }
            const sRect = scrollEl.getBoundingClientRect();
            const rRect = rowEl.getBoundingClientRect();
            if (rRect.bottom < sRect.top + 4 || rRect.top > sRect.bottom - 4) {
              hideSubCardNow();
            } else {
              positionSubCardForRow(rowEl);
            }
          });
        }
      };

      function secondaryRowsHtml(list) {
        return list.map((m) => buildItemHtml('api', m)).join('');
      }

      const noAnyEngineReady = !secretStatus.hasGeminiApiKey && compatModels.length === 0;
      const compatBadgeText = compatModels.length > 0 ? `已启用 ${compatModels.length} 个` : '去配置';

      els.modelPopover.innerHTML = `
        <div class="cw-model-main-card">
          <div class="cw-model-head">
            <div class="cw-pop-title" style="margin-bottom:0;">
              <span>切换模型 ${noAnyEngineReady ? '<span class="cw-warn-tag">未配置 Key</span>' : ''}</span>
              <button type="button" class="link-btn" id="btnPopFetchModels" title="从 Google Gemini API 同步最新可用模型">↻ 同步模型</button>
            </div>
          </div>
          <div class="cw-model-scroll"></div>
          <div class="cw-model-footer">
            <button type="button" class="cw-pop-footer-btn" id="btnPopManageCompat">
              <span class="cw-pop-footer-title">${GEAR_ICON_SVG}<span>管理模型与渠道</span></span>
              <span class="cw-pop-footer-badge">${esc(compatBadgeText)}</span>
            </button>
          </div>
        </div>
        <div class="cw-model-sub-card" id="cwModelSubCard" hidden></div>
      `;

      renderListIntoBody({
        centerActive: scrollToActive,
        restoreScrollTop: scrollToActive ? null : savedOuterScrollTop,
      });
      syncModelPopoverLayoutMode();

      const headEl = els.modelPopover.querySelector('.cw-model-head');
      const footerEl = els.modelPopover.querySelector('.cw-model-footer');
      const subCardEl = document.getElementById('cwModelSubCard');
      if (headEl) headEl.addEventListener('mouseenter', () => scheduleHideSubCard(160));
      if (footerEl) footerEl.addEventListener('mouseenter', () => scheduleHideSubCard(160));
      if (subCardEl) {
        subCardEl.addEventListener('mouseenter', () => {
          cancelHideSubCard();
          if (modelHoverTimer) {
            clearTimeout(modelHoverTimer);
            modelHoverTimer = null;
          }
        });
        subCardEl.addEventListener('mouseleave', () => scheduleHideSubCard(180));
      }
      if (!els.modelPopover.dataset.hoverBound) {
        els.modelPopover.dataset.hoverBound = '1';
        els.modelPopover.addEventListener('mouseleave', () => scheduleHideSubCard(180));
        els.modelPopover.addEventListener('mouseenter', () => cancelHideSubCard());
      }

      if (preserveSubCard && modelPreviewId) {
        const targetRowEl = Array.from(els.modelPopover.querySelectorAll('[data-pick-model]')).find(
          (el) => el.dataset.pickModel === modelPreviewId
        );
        if (targetRowEl) {
          renderSubCard(modelPreviewId, targetRowEl);
        } else {
          hideSubCardNow();
        }
      }

      const fetchBtn = document.getElementById('btnPopFetchModels');
      if (fetchBtn) {
        fetchBtn.addEventListener('click', async () => {
          const seq = ++modelFetchSeq;
          fetchBtn.disabled = true;
          fetchBtn.textContent = '同步中...';
          const res = await window.vibeShell.fetchApiModels();
          if (seq !== modelFetchSeq) return;
          if (res && res.ok) {
            modelCatalog = res.catalog;
            showToast(`已同步 ${res.models.length} 个可用 Gemini API 模型`);
            if (openPopover === 'model' && els.modelPopover && !els.modelPopover.hidden) {
              renderModelPopover({ preserveSubCard: false });
            }
          } else {
            showToast((res && res.error) || '请先配置 GEMINI_API_KEY', 'warn');
            if (openPopover === 'model' && els.modelPopover && !els.modelPopover.hidden && document.getElementById('btnPopFetchModels') === fetchBtn) {
              fetchBtn.disabled = false;
              fetchBtn.textContent = '↻ 同步模型';
            }
          }
        });
      }

      const manageCompatBtn = document.getElementById('btnPopManageCompat');
      if (manageCompatBtn && typeof onOpenStudio === 'function') {
        manageCompatBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeAllPopovers();
          onOpenStudio('models');
        });
      }
    }

    function renderContextPopover() {
      if (!els.contextPopover) return;
      const cu = (activeSession && activeSession.contextUsage) || { usedTokens: 0, maxTokens: 1048576, percent: 0 };
      const pct = Math.max(0, Math.min(100, Number(cu.percent) || 0));
      const barTone = pct >= 90 ? ' danger' : pct >= 75 ? ' warn' : '';
      const fillWidth = pct > 0 ? Math.max(2, pct) : (Number(cu.usedTokens) > 0 ? 2 : 0);
      els.contextPopover.innerHTML = `
        <div class="cw-meter-body">
          <div class="cw-pop-title">
            <span>上下文窗口占用</span>
            <span class="mono cw-pop-badge${barTone}">${pct}%</span>
          </div>
          <div class="cw-meter-bar" aria-hidden="true"><div class="cw-meter-fill${barTone}" style="width:${fillWidth}%"></div></div>
          <div class="cw-meter-kv"><span class="cw-meter-label">当前用量</span><strong class="mono cw-meter-val">${formatTokens(cu.usedTokens)} / ${formatTokens(cu.maxTokens)}</strong></div>
          <div class="cw-meter-kv"><span class="cw-meter-label">输入 / 输出 / 思考</span><span class="mono cw-meter-val">${formatTokens(cu.promptTokens)} / ${formatTokens(cu.outputTokens)} / ${formatTokens(cu.thoughtTokens)}</span></div>
        </div>
        <div class="cw-pop-footer">
          <button type="button" class="cw-pop-footer-btn" id="btnPopCompactInPlace" title="AI 提纯全量历史并折叠为摘要卡片，保留前序目标与决策同时释放上下文空间">
            <span class="cw-pop-action-left">
              <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5l3 2.5 3-2.5M5 12.5l3-2.5 3 2.5M2.5 8h11"/></svg>
              <span>压缩当前上下文</span>
            </span>
            <span class="mono cw-pop-action-hint">/compact</span>
          </button>
          <button type="button" class="cw-pop-footer-btn" id="btnPopCompressNew" title="保留完整原对话不变，通过 AI 全量提纯摘要另开一条干净新会话无缝续跑">
            <span class="cw-pop-action-left">
              <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>
              <span>带摘要新开会话</span>
            </span>
            <span class="cw-pop-action-hint">保留原对话 ›</span>
          </button>
        </div>
      `;
      const compactBtn = document.getElementById('btnPopCompactInPlace');
      if (compactBtn) {
        compactBtn.addEventListener('click', async () => {
          closeAllPopovers();
          await handleCompactInPlace();
        });
      }
      const newBtn = document.getElementById('btnPopCompressNew');
      if (newBtn) {
        newBtn.addEventListener('click', async () => {
          closeAllPopovers();
          await handleCompressContinue();
        });
      }
    }

    function renderQuotaPopover() {
      if (!els.quotaPopover) return;
      const q = quotaSummary || {};
      const monthUsd = Number(q.apiMonthUsd || 0);
      const budgetMax = Number(q.apiMonthBudgetUsd || 10);
      const formatShortUsd = (v) => {
        if (v > 0 && v < 0.1) return `$${v.toFixed(4)}`;
        if (v === 0) return '$0.00';
        return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
      };
      const apiText = q.apiUnlimited
        ? `${formatShortUsd(monthUsd)}（无上限）`
        : `${formatShortUsd(monthUsd)} / $${budgetMax}`;
      const usedPct = q.apiUnlimited ? 0 : Math.max(0, Math.min(100, Math.round((monthUsd / Math.max(0.5, budgetMax)) * 100)));
      const barTone = !q.apiUnlimited && (q.apiHardBlocked || usedPct >= 100)
        ? ' danger'
        : (!q.apiUnlimited && (q.apiOverWarn || usedPct >= 80))
        ? ' warn'
        : '';
      const statusBadge = q.apiUnlimited ? '不限预算' : `余 ${q.apiRemainPercent ?? 100}%`;
      const tokSummary = `${formatTokens(q.apiPromptTokens)} / ${formatTokens(q.apiOutputTokens)}`;
      const showCompatSection = Boolean((q.compatCallsMonth || 0) > 0 || (q.enabledCompatProviders || 0) > 0);
      const compatTokSummary = `${formatTokens(q.compatPromptTokens)} / ${formatTokens(q.compatOutputTokens)}`;
      els.quotaPopover.innerHTML = `
        <div class="cw-meter-body">
          <div class="cw-pop-title">
            <span>Gemini API 本月预算概览</span>
            <span class="mono cw-pop-badge${barTone}">${esc(statusBadge)}</span>
          </div>
          ${
            q.apiUnlimited
              ? ''
              : `<div class="cw-meter-bar" aria-hidden="true"><div class="cw-meter-fill${barTone}" style="width:${usedPct > 0 ? Math.max(2, usedPct) : 0}%"></div></div>`
          }
          <div class="cw-meter-kv"><span class="cw-meter-label">本月已用 / 预算</span><strong class="mono cw-meter-val">${esc(apiText)}</strong></div>
          <div class="cw-meter-kv"><span class="cw-meter-label">本月调用次数</span><span class="mono cw-meter-val">${q.apiCallsMonth || 0} 次</span></div>
          <div class="cw-meter-kv"><span class="cw-meter-label">累计输入 / 输出</span><span class="mono cw-meter-val">${esc(tokSummary)}</span></div>
          ${
            showCompatSection
              ? `<div class="cw-meter-subhead">兼容 OpenAI 渠道 · 不计入 Gemini 预算</div>
                 <div class="cw-meter-kv"><span class="cw-meter-label">本月调用次数</span><span class="mono cw-meter-val">${q.compatCallsMonth || 0} 次</span></div>
                 <div class="cw-meter-kv"><span class="cw-meter-label">累计输入 / 输出</span><span class="mono cw-meter-val">${esc(compatTokSummary)}</span></div>`
              : ''
          }
        </div>
        <div class="cw-pop-footer">
          <button type="button" class="cw-pop-footer-btn" id="btnPopOpenModelSettings">
            <span class="cw-pop-action-left">
              ${GEAR_ICON_SVG}
              <span>管理账号与预算</span>
            </span>
            <span class="cw-pop-action-hint">去设置 ›</span>
          </button>
        </div>
      `;
      const btn = document.getElementById('btnPopOpenModelSettings');
      if (btn && typeof onOpenStudio === 'function') {
        btn.addEventListener('click', () => {
          closeAllPopovers();
          onOpenStudio('models');
        });
      }
    }

    function renderAll() {
      renderSessionSidebar();
      renderHeader();
      renderComposerControls();
      renderMeters();
      renderQueueBar();
      renderAttachments();
      renderTodoDock();
      renderMessages();
      emitActiveSessionChanged();
    }

    let refreshSessionsPromise = null;
    let refreshPendingReplay = false;
    let refreshPendingSwitch = false;

    async function refreshSessionsList(switchToFirstIfMissing = false) {
      if (refreshSessionsPromise) {
        refreshPendingReplay = true;
        if (switchToFirstIfMissing) refreshPendingSwitch = true;
        return refreshSessionsPromise;
      }

      refreshSessionsPromise = (async () => {
        let needSwitch = Boolean(switchToFirstIfMissing);
        do {
          refreshPendingReplay = false;
          const replaySwitch = refreshPendingSwitch;
          refreshPendingSwitch = false;
          needSwitch = needSwitch || replaySwitch;

          sessions = await window.vibeShell.listCodeSessions({});
          if (needSwitch && (!activeSession || !sessions.some((s) => s.id === activeSession.id))) {
            if (sessions.length === 0) {
              activeSession = await window.vibeShell.createCodeSession({});
              sessions = await window.vibeShell.listCodeSessions({});
            } else {
              activeSession = await window.vibeShell.getCodeSession(sessions[0].id);
            }
          }
          renderSessionSidebar();
          renderHeader();
          renderComposerControls();
          renderTodoDock();
          renderMessages();
          emitActiveSessionChanged();
          needSwitch = false;
        } while (refreshPendingReplay);
      })().finally(() => {
        refreshSessionsPromise = null;
      });

      return refreshSessionsPromise;
    }

    function saveCurrentDraft() {
      if (!activeSession || !activeSession.id) return;
      const text = els.promptInput ? els.promptInput.value : '';
      const atts = pendingAttachments.slice();
      if (!text && atts.length === 0) {
        sessionDrafts.delete(activeSession.id);
      } else {
        sessionDrafts.set(activeSession.id, { text, attachments: atts });
      }
    }

    function restoreSessionDraft(sessionId) {
      const draft = sessionId ? sessionDrafts.get(sessionId) : null;
      if (els.promptInput) {
        els.promptInput.value = (draft && draft.text) || '';
        els.promptInput.style.height = 'auto';
        if (els.promptInput.value) {
          els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
        }
      }
      pendingAttachments = draft && Array.isArray(draft.attachments) ? draft.attachments.slice() : [];
      renderAttachments();
    }

    let selectSessionSeq = 0;

    async function selectSession(sessionId) {
      if (!sessionId) return;
      if (activeSession && activeSession.id === sessionId) return;
      saveCurrentDraft();
      const seq = ++selectSessionSeq;
      editingUserMsgId = '';
      detailsOpenState.clear();
      closeAllPopovers();
      closeAtPopover();
      closeSlashPopover();
      const loaded = await window.vibeShell.getCodeSession(sessionId);
      if (seq !== selectSessionSeq) return;
      if (loaded) {
        activeSession = loaded;
        if (Array.isArray(loaded.queuedTurns)) {
          sessionQueues.set(loaded.id, loaded.queuedTurns);
        }
        restoreSessionDraft(activeSession.id);
        renderAll();
      }
    }

    async function createNewSession() {
      saveCurrentDraft();
      editingUserMsgId = '';
      detailsOpenState.clear();
      closeAllPopovers();
      closeAtPopover();
      closeSlashPopover();
      const created = await window.vibeShell.createCodeSession({});
      activeSession = created;
      restoreSessionDraft(activeSession.id);
      await refreshSessionsList();
      renderAll();
      if (els.promptInput) els.promptInput.focus();
    }

    async function handleCompactInPlace() {
      if (!activeSession) return;
      if (compactingSession) {
        showToast('正在 AI 提纯全量对话，请稍候...');
        return;
      }
      compactingSession = true;
      showToast('正在 AI 提纯全量对话并压缩上下文，请稍候...');
      try {
        const res = await window.vibeShell.compactSessionInPlace(activeSession.id);
        if (res && res.ok && res.session) {
          activeSession = res.session;
          await refreshSessionsList();
          renderAll();
          if (res.distilled) {
            showToast(`已通过 AI 全量提纯压缩 ${res.compactedCount || ''} 条历史对话，前序工作已完整保留`);
          } else {
            showToast(`已按全量结构化摘要压缩 ${res.compactedCount || ''} 条历史对话，上下文空间已释放`);
          }
        } else {
          showToast((res && res.error) || '当前暂无需压缩', 'warn');
        }
      } catch (err) {
        showToast((err && err.message) || '压缩失败', 'warn');
      } finally {
        compactingSession = false;
      }
    }

    async function handleCompressContinue() {
      if (!activeSession) return;
      if (compactingSession) {
        showToast('正在 AI 提纯全量对话，请稍候...');
        return;
      }
      compactingSession = true;
      showToast('正在 AI 提纯全量对话并创建续跑新会话，请稍候...');
      try {
        const res = await window.vibeShell.compressAndContinueSession(activeSession.id);
        if (res && res.ok && res.session) {
          saveCurrentDraft();
          activeSession = res.session;
          restoreSessionDraft(activeSession.id);
          await refreshSessionsList();
          renderAll();
          if (res.distilled) {
            showToast('已保留原对话，并通过 AI 全量提纯摘要开启续跑新会话');
          } else {
            showToast('已保留原对话，并按全量结构化摘要开启续跑新会话');
          }
        } else {
          showToast((res && res.error) || '创建续跑会话失败', 'warn');
        }
      } catch (err) {
        showToast((err && err.message) || '创建续跑会话失败', 'warn');
      } finally {
        compactingSession = false;
      }
    }

    async function exportSpecificSession(targetId, triggerBtn = null) {
      if (!targetId) return;
      if (exportingHandoff) {
        showToast('正在提纯生成交接单，请稍候...');
        return;
      }
      exportingHandoff = true;
      const loadingBtns = [];
      if (triggerBtn) loadingBtns.push(triggerBtn);
      if (els.btnExportHandoff && activeSession && activeSession.id === targetId && !loadingBtns.includes(els.btnExportHandoff)) {
        loadingBtns.push(els.btnExportHandoff);
      }
      for (const b of loadingBtns) {
        b.classList.add('is-loading');
        b.disabled = true;
      }
      showToast('正在 AI 提纯全量对话生成交接单，请稍候...');
      try {
        const res = await window.vibeShell.exportSessionHandoff(targetId, true);
        if (res && res.ok) {
          if (res.distilled) {
            showToast('已通过 AI 提纯全量对话并导出至 .agent-handoff/HANDOFF.md，交接提示词已复制');
          } else {
            showToast('已按全量结构化摘要导出至 .agent-handoff/HANDOFF.md，交接提示词已复制');
          }
        } else {
          showToast((res && res.error) || '导出交接单失败', 'warn');
        }
      } catch (err) {
        showToast((err && err.message) || '导出交接单失败', 'warn');
      } finally {
        exportingHandoff = false;
        for (const b of loadingBtns) {
          b.classList.remove('is-loading');
          b.disabled = false;
        }
      }
    }

    async function handleExportHandoff() {
      if (activeSession) await exportSpecificSession(activeSession.id, els.btnExportHandoff);
    }

    function prefillHandoffResumePromptIfEmpty() {
      if (els.promptInput && !els.promptInput.value.trim()) {
        insertPromptText(DEFAULT_HANDOFF_RESUME_PROMPT);
      } else if (els.promptInput) {
        els.promptInput.focus();
      }
    }

    async function handleImportHandoff(targetNewOrCurrent = false) {
      const canReuseBlankActive = Boolean(
        activeSession && (!Array.isArray(activeSession.messages) || activeSession.messages.length === 0)
      );
      const targetId = (targetNewOrCurrent || canReuseBlankActive) && activeSession ? activeSession.id : '';
      const preferredWs = (activeSession && activeSession.workspace) || '';
      let res = await window.vibeShell.importSessionHandoff(targetId, '', preferredWs);
      if (!res || !res.ok) {
        res = await window.vibeShell.pickAndImportHandoff(targetId);
      }
      if (res && res.ok && res.session) {
        saveCurrentDraft();
        activeSession = res.session;
        restoreSessionDraft(activeSession.id);
        await refreshSessionsList();
        renderAll();
        prefillHandoffResumePromptIfEmpty();
        showToast('已导入交接单并预填接棒指令，核对项目、模型与右下角权限后按 Enter 发送先只读对账汇报，等你确认后再动手');
      } else if (res && !res.canceled) {
        showToast(res.error || '导入失败', 'warn');
      }
    }

    async function sendCurrentPrompt() {
      if (!activeSession || !els.promptInput) return;
      const isStreamingNow = Boolean(
        Array.isArray(activeSession.messages) && activeSession.messages.some((m) => m.status === 'streaming')
      );

      const rawInput = els.promptInput.value;
      const text = rawInput.trim();
      if (!text && pendingAttachments.length === 0) return;

      closeAtPopover();
      closeSlashPopover();
      const cmdMatch = text.match(/^\/(compact|handoff|clear|plan|code|review)(?:\s+([\s\S]*))?$/i);
      if (cmdMatch && pendingAttachments.length === 0) {
        const matchedName = cmdMatch[1].toLowerCase();
        if (isStreamingNow && ['compact', 'handoff', 'clear'].includes(matchedName)) {
          showToast(`当前会话正在执行中，请待完成或停止后再使用 /${matchedName}`, 'warn');
          return;
        }
        els.promptInput.value = '';
        els.promptInput.style.height = 'auto';
        await executeBuiltinSlashCommand(cmdMatch[1], cmdMatch[2] || '');
        return;
      }

      const targetSessionId = activeSession.id;
      const backupAtts = pendingAttachments.slice();
      const sendingAtts = backupAtts.map(({ previewUrl, ...rest }) => rest);
      els.promptInput.value = '';
      els.promptInput.style.height = 'auto';
      pendingAttachments = [];
      renderAttachments();
      sessionDrafts.delete(targetSessionId);

      let res = null;
      try {
        res = await window.vibeShell.sendCodeTurn({
          sessionId: targetSessionId,
          text,
          attachments: sendingAtts,
        });
      } catch (err) {
        res = { ok: false, error: (err && err.message) || '发送失败' };
      }

      if (res && res.ok && res.queued) {
        if (Array.isArray(res.queue)) {
          sessionQueues.set(targetSessionId, res.queue);
          if (activeSession && activeSession.id === targetSessionId) renderQueueBar();
        }
        showToast('已加入待发队列，本轮完成后自动发送');
        return;
      }

      if (!res || !res.ok) {
        // 发送被拦截/失败时无损还原用户输入与附件，严禁丢草稿
        if (activeSession && activeSession.id === targetSessionId) {
          if (!els.promptInput.value) {
            els.promptInput.value = rawInput;
            els.promptInput.style.height = 'auto';
            els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
          }
          if (pendingAttachments.length === 0 && backupAtts.length > 0) {
            pendingAttachments = backupAtts;
            renderAttachments();
          }
          els.promptInput.focus();
        } else if (targetSessionId) {
          sessionDrafts.set(targetSessionId, { text: rawInput, attachments: backupAtts });
        }
        if (res && res.error && res.code !== 'QUOTA_EXCEEDED') {
          showToast(res.error, 'warn');
        }
      }
    }

    async function importHandoffByFile(filePath = '', targetNewOrCurrent = false) {
      const canReuseBlankActive = Boolean(
        activeSession && (!Array.isArray(activeSession.messages) || activeSession.messages.length === 0)
      );
      const targetId = (targetNewOrCurrent || canReuseBlankActive) && activeSession ? activeSession.id : '';
      const res = await window.vibeShell.importSessionHandoff(targetId, filePath || '');
      if (res && res.ok && res.session) {
        saveCurrentDraft();
        activeSession = res.session;
        restoreSessionDraft(activeSession.id);
        await refreshSessionsList();
        renderAll();
        prefillHandoffResumePromptIfEmpty();
        showToast('已导入交接单并预填接棒指令，核对项目、模型与右下角权限后按 Enter 发送先只读对账汇报，等你确认后再动手');
        return true;
      }
      if (res && !res.canceled) {
        showToast((res && res.error) || '导入失败', 'warn');
      }
      return false;
    }

    function insertAtReference(relPath) {
      const clean = String(relPath || '').trim().replace(/^@+/, '');
      if (!clean || !els.promptInput) return false;
      const cur = els.promptInput.value;
      const token = `@${clean} `;
      const sep = cur && !/\s$/.test(cur) ? ' ' : '';
      els.promptInput.value = `${cur}${sep}${token}`;
      els.promptInput.style.height = 'auto';
      els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
      els.promptInput.focus();
      const pos = els.promptInput.value.length;
      els.promptInput.setSelectionRange(pos, pos);
      return true;
    }

    function insertPromptText(rawText) {
      const clean = String(rawText || '').trim();
      if (!clean || !els.promptInput) return false;
      const existing = els.promptInput.value.trim();
      els.promptInput.value = existing ? `${existing}\n\n${clean}` : clean;
      els.promptInput.style.height = 'auto';
      els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
      els.promptInput.focus();
      return true;
    }

    function showClipboardPlanBanner(_payload) {
      // 已统一收敛至顶部 42px 智能分段胶囊
    }

    function syncFromMainSnapshot(snap) {
      currentShellSnap = snap;
      let wsChanged = false;
      if (snap && Array.isArray(snap.workspaceRows)) {
        const prevStr = JSON.stringify((workspaceState && workspaceState.workspaces) || []);
        const nextStr = JSON.stringify(snap.workspaceRows);
        wsChanged = prevStr !== nextStr;
        workspaceState = {
          ...(workspaceState || {}),
          workspaces: snap.workspaceRows,
        };
      }
      if (snap && snap.engineStatus) {
        if (snap.engineStatus.secretStatus) secretStatus = snap.engineStatus.secretStatus;
        if (snap.engineStatus.engineConfig) engineConfig = snap.engineStatus.engineConfig;
        if (snap.engineStatus.quotaSummary) quotaSummary = snap.engineStatus.quotaSummary;
        if (snap.engineStatus.modelCatalog) modelCatalog = snap.engineStatus.modelCatalog;
        if (initialized) {
          renderHeader();
          if (wsChanged) renderSessionSidebar();
          renderComposerControls();
          renderMeters();
          if (activeSession && (!activeSession.messages || activeSession.messages.length === 0)) {
            renderMessages();
          }
          emitActiveSessionChanged();
        }
      } else if (wsChanged && initialized) {
        renderSessionSidebar();
        renderComposerControls();
      }
    }

    function attachFilesByPaths(pathsList) {
      if (!activeSession || !Array.isArray(pathsList) || !pathsList.length) return;
      Promise.all(
        pathsList.slice(0, 6).map((fp) =>
          window.vibeShell.saveCodeAttachment({
            sessionId: activeSession.id,
            name: String(fp).split(/[\\/]/).pop() || 'file',
            filePath: fp,
          })
        )
      ).then((results) => {
        for (const r of results) {
          if (r && r.ok && r.attachment) pendingAttachments.push(r.attachment);
        }
        renderAttachments();
      });
    }

    async function refreshWorkspaceCatalog() {
      workspaceState = await window.vibeShell.listWorkspaces().catch(() => workspaceState);
      renderSessionSidebar();
      renderComposerControls();
      emitActiveSessionChanged();
    }

    async function init() {
      if (initialized) return;
      initialized = true;

      const [boot, wsRes] = await Promise.all([
        window.vibeShell.codeBootstrap(),
        window.vibeShell.listWorkspaces().catch(() => workspaceState),
      ]);
      if (wsRes) workspaceState = wsRes;
      sessions = boot.sessions || [];
      activeSession = boot.activeSession || null;
      if (activeSession && Array.isArray(boot.queuedTurns)) {
        sessionQueues.set(activeSession.id, boot.queuedTurns);
      }
      engineConfig = boot.config || {};
      quotaSummary = boot.quota || {};
      modelCatalog = boot.catalog || modelCatalog;
      secretStatus = boot.secretStatus || secretStatus;

      renderAll();

      window.vibeShell.onCodeEvent(async (ev) => {
        if (!ev || !ev.type) return;
        if (ev.type === 'session-stream' && activeSession && ev.sessionId === activeSession.id) {
          const idx = activeSession.messages.findIndex((m) => m.id === ev.message.id);
          if (idx >= 0) activeSession.messages[idx] = ev.message;
          else activeSession.messages.push(ev.message);
          if (ev.contextUsage) activeSession.contextUsage = ev.contextUsage;
          renderTodoDock();
          scheduleStreamRender();
          renderMeters();
          renderComposerControls();
          maybeEmitStreamSessionChanged(ev.message);
        } else if (ev.type === 'queue-updated' && ev.sessionId) {
          sessionQueues.set(ev.sessionId, Array.isArray(ev.queue) ? ev.queue : []);
          if (activeSession && activeSession.id === ev.sessionId) {
            renderQueueBar();
          }
        } else if (ev.type === 'session-updated' && ev.session) {
          if (ev.quota) quotaSummary = ev.quota;
          if (Array.isArray(ev.queuedTurns)) {
            sessionQueues.set(ev.session.id, ev.queuedTurns);
          }
          const isCurrent = Boolean(activeSession && activeSession.id === ev.session.id);
          const prevCount = isCurrent && Array.isArray(activeSession.messages) ? activeSession.messages.length : 0;
          if (isCurrent) {
            activeSession = ev.session;
          }
          await refreshSessionsList();
          if (isCurrent) {
            renderHeader();
            renderTodoDock();
            renderMessages();
            renderQueueBar();
            const nextCount = Array.isArray(activeSession.messages) ? activeSession.messages.length : 0;
            if (nextCount > prevCount && els.messages && !editingUserMsgId) {
              els.messages.scrollTop = els.messages.scrollHeight;
            }
            if (openPopover === 'context' && els.contextPopover && !els.contextPopover.hidden) {
              renderContextPopover();
            }
          }
          renderComposerControls();
          renderMeters();
          if (ev.quota && openPopover === 'quota' && els.quotaPopover && !els.quotaPopover.hidden) {
            renderQuotaPopover();
          }
          emitActiveSessionChanged();
        } else if (ev.type === 'quota-updated' && ev.quota) {
          quotaSummary = ev.quota;
          renderMeters();
          if (openPopover === 'quota' && els.quotaPopover && !els.quotaPopover.hidden) {
            renderQuotaPopover();
          }
        } else if (ev.type === 'config-updated' && ev.config) {
          engineConfig = ev.config;
          if (ev.catalog) {
            modelCatalog = ev.catalog;
          } else if (ev.config.modelThinkingPrefs && modelCatalog) {
            modelCatalog.modelThinkingPrefs = { ...ev.config.modelThinkingPrefs };
          }
          slashLoadedKey = '';
          slashItems = [];
          if (ev.quota) quotaSummary = ev.quota;
          renderComposerControls();
          renderMeters();
          if (openPopover === 'quota' && els.quotaPopover && !els.quotaPopover.hidden) {
            renderQuotaPopover();
          }
          if (openPopover === 'model' && els.modelPopover && !els.modelPopover.hidden) {
            const sc = els.modelPopover.querySelector('.cw-model-scroll');
            const prevTop = sc ? sc.scrollTop : 0;
            const keepSub = Boolean(modelSubCardVisible && modelPreviewId);
            renderModelPopover({ preserveSubCard: keepSub });
            const nextSc = els.modelPopover.querySelector('.cw-model-scroll');
            if (nextSc) nextSc.scrollTop = prevTop;
          }
        } else if (ev.type === 'sessions-changed') {
          await refreshSessionsList(true);
        }
      });

      els.btnNewSession.addEventListener('click', createNewSession);
      els.btnSidebarImport.addEventListener('click', () => handleImportHandoff(false));
      if (els.sessionTitle) {
        els.sessionTitle.addEventListener('dblclick', startInlineHeaderRename);
      }

      if (els.btnSessionSearchToggle && els.ssSearchWrap) {
        els.btnSessionSearchToggle.addEventListener('click', () => {
          const nextHidden = !els.ssSearchWrap.hidden;
          els.ssSearchWrap.hidden = nextHidden;
          if (!nextHidden && els.sessionSearch) {
            els.sessionSearch.focus();
          } else if (nextHidden && els.sessionSearch) {
            els.sessionSearch.value = '';
            renderSessionSidebar();
          }
        });
      }

      if (els.sessionSearch) {
        let ssComposing = false;
        els.sessionSearch.addEventListener('compositionstart', () => {
          ssComposing = true;
        });
        els.sessionSearch.addEventListener('compositionend', () => {
          ssComposing = false;
          renderSessionSidebar();
        });
        els.sessionSearch.addEventListener('input', () => {
          if (ssComposing) return;
          renderSessionSidebar();
        });
        els.sessionSearch.addEventListener('keydown', (e) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'Escape' && els.ssSearchWrap) {
            els.sessionSearch.value = '';
            els.ssSearchWrap.hidden = true;
            renderSessionSidebar();
          }
        });
      }

      els.btnExportHandoff.addEventListener('click', handleExportHandoff);

      if (els.btnWorkspacePicker) {
        els.btnWorkspacePicker.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (openPopover === 'workspace') closeAllPopovers();
          else {
            closeAllPopovers();
            const seq = ++wsPopoverSeq;
            openPopover = 'workspace';
            wsSearchQuery = '';
            await renderWorkspacePopover({ scrollToActive: false });
            if (seq !== wsPopoverSeq || openPopover !== 'workspace') return;
            els.workspacePopover.hidden = false;
            const wsListEl = els.workspacePopover.querySelector('.cw-ws-list');
            const wsActiveEl = wsListEl ? wsListEl.querySelector('.cw-ws-row.active') : null;
            if (wsListEl && wsActiveEl) {
              const lRect = wsListEl.getBoundingClientRect();
              const rRect = wsActiveEl.getBoundingClientRect();
              if (lRect.height > 0 && rRect.height > 0) {
                wsListEl.scrollTop = Math.max(0, Math.round(wsListEl.scrollTop + (rRect.top - lRect.top) - (lRect.height - rRect.height) / 2));
              }
            }
            const inp = document.getElementById('inpPopWsSearch');
            if (inp) inp.focus();
          }
        });
      }

      if (els.btnPermPicker) {
        els.btnPermPicker.addEventListener('click', (e) => {
          e.stopPropagation();
          if (openPopover === 'perm') closeAllPopovers();
          else {
            closeAllPopovers();
            openPopover = 'perm';
            renderPermPopover();
            els.permPopover.hidden = false;
          }
        });
      }

      els.btnModelPicker.addEventListener('click', (e) => {
        e.stopPropagation();
        if (openPopover === 'model') closeAllPopovers();
        else {
          closeAllPopovers();
          openPopover = 'model';
          modelPreviewId = '';
          modelSubCardVisible = false;
          modelSecondaryOpen = false;
          els.modelPopover.hidden = false;
          renderModelPopover({ preserveSubCard: false, scrollToActive: true });
        }
      });

      window.addEventListener('resize', () => {
        if (openPopover === 'model') {
          syncModelPopoverLayoutMode();
          if (modelSubCardVisible && modelPreviewId) {
            const subCardEl = document.getElementById('cwModelSubCard');
            const rowEl = Array.from(els.modelPopover.querySelectorAll('[data-pick-model]')).find(
              (el) => el.dataset.pickModel === modelPreviewId
            );
            if (subCardEl && !subCardEl.hidden && rowEl && !els.modelPopover.classList.contains('is-stacked')) {
              const popRect = els.modelPopover.getBoundingClientRect();
              const rowRect = rowEl.getBoundingClientRect();
              const subHeight = subCardEl.offsetHeight || 220;
              const idealTop = rowRect.top - popRect.top - 10;
              const minTop = 12 - popRect.top;
              const maxBottomTop = Math.min(popRect.height - subHeight, window.innerHeight - 12 - popRect.top - subHeight);
              const clampedTop = maxBottomTop < minTop ? minTop : Math.max(minTop, Math.min(maxBottomTop, idealTop));
              subCardEl.style.top = `${Math.round(clampedTop)}px`;
            }
          }
        }
      });

      els.btnContextMeter.addEventListener('click', (e) => {
        e.stopPropagation();
        if (openPopover === 'context') closeAllPopovers();
        else {
          closeAllPopovers();
          openPopover = 'context';
          renderContextPopover();
          els.contextPopover.hidden = false;
        }
      });

      els.btnQuotaMeter.addEventListener('click', (e) => {
        e.stopPropagation();
        if (openPopover === 'quota') closeAllPopovers();
        else {
          closeAllPopovers();
          openPopover = 'quota';
          renderQuotaPopover();
          els.quotaPopover.hidden = false;
        }
      });

      window.addEventListener('vibe:brain-config-saved', () => {
        slashLoadedKey = '';
        slashItems = [];
      });

      document.addEventListener('click', (e) => {
        if (!e.target.closest('.cw-popover-anchor') && !e.target.closest('#toastStack')) {
          closeAllPopovers();
        }
        if (!e.target.closest('.cw-composer')) {
          closeAtPopover();
          closeSlashPopover();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (e.isComposing || e.keyCode === 229) return;
        const modalEl = document.getElementById('modalBackdrop');
        if (modalEl && !modalEl.hidden) return;
        if (openPopover) {
          e.preventDefault();
          closeAllPopovers();
        }
      });

      els.promptInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (slashOpen) {
          if (e.key === 'ArrowDown' && slashFiltered.length) {
            e.preventDefault();
            slashIndex = (slashIndex + 1) % slashFiltered.length;
            renderSlashPopover();
            return;
          }
          if (e.key === 'ArrowUp' && slashFiltered.length) {
            e.preventDefault();
            slashIndex = (slashIndex - 1 + slashFiltered.length) % slashFiltered.length;
            renderSlashPopover();
            return;
          }
          if ((e.key === 'Enter' || e.key === 'Tab') && slashFiltered.length) {
            e.preventDefault();
            applySlashSelection(slashIndex);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            closeSlashPopover();
            return;
          }
        }
        if (atOpen) {
          if (e.key === 'ArrowDown' && atFiles.length) {
            e.preventDefault();
            atIndex = (atIndex + 1) % atFiles.length;
            renderAtPopover();
            return;
          }
          if (e.key === 'ArrowUp' && atFiles.length) {
            e.preventDefault();
            atIndex = (atIndex - 1 + atFiles.length) % atFiles.length;
            renderAtPopover();
            return;
          }
          if ((e.key === 'Enter' || e.key === 'Tab') && atFiles.length) {
            e.preventDefault();
            applyAtSelection(atIndex);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            closeAtPopover();
            return;
          }
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          sendCurrentPrompt();
        }
      });

      els.promptInput.addEventListener('input', () => {
        els.promptInput.style.height = 'auto';
        els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;

        const pos = els.promptInput.selectionStart || 0;
        const before = els.promptInput.value.slice(0, pos);

        const slashMatch = before.match(/^\s*(\/([^\s\/]*))$/);
        if (slashMatch) {
          closeAtPopover();
          const tokenStart = before.length - slashMatch[1].length;
          const q = (slashMatch[2] || '').toLowerCase();
          slashMatchRange = { start: tokenStart, end: pos };
          ensureSlashItemsLoaded().then((items) => {
            if (!els.promptInput) return;
            const curBefore = els.promptInput.value.slice(0, els.promptInput.selectionStart || 0);
            if (!/^\s*(\/([^\s\/]*))$/.test(curBefore)) return;
            slashFiltered = (items || []).filter(
              (it) =>
                !q ||
                String(it.name || '').toLowerCase().includes(q) ||
                String(it.description || '').toLowerCase().includes(q)
            );
            slashIndex = 0;
            renderSlashPopover();
          });
          return;
        }
        closeSlashPopover();

        const match = before.match(/(?:^|\s)(@([^\s@]*))$/);
        if (!match) {
          closeAtPopover();
          return;
        }
        const tokenStart = before.length - match[1].length;
        const q = match[2] || '';
        atMatchRange = { start: tokenStart, end: pos };

        if (!activeSession || !activeSession.workspace) {
          atFiles = [];
          renderAtPopover('请先在左下角选择项目文件夹后再使用 @ 引用文件');
          return;
        }

        if (atDebounceTimer) clearTimeout(atDebounceTimer);
        const searchSessionId = activeSession.id;
        const reqSeq = ++atSearchReqSeq;
        atDebounceTimer = setTimeout(async () => {
          const res = await window.vibeShell.listWorkspaceFiles({ sessionId: searchSessionId, q }).catch(() => null);
          if (reqSeq !== atSearchReqSeq || !els.promptInput) return;
          if (!activeSession || activeSession.id !== searchSessionId) return;
          const curBefore = els.promptInput.value.slice(0, els.promptInput.selectionStart || 0);
          if (!/(?:^|\s)(@([^\s@]*))$/.test(curBefore)) return;
          if (!res || !res.ok) return;
          atFiles = Array.isArray(res.files) ? res.files : [];
          atIndex = 0;
          renderAtPopover(atFiles.length ? '' : '当前文件夹内未找到匹配文件');
        }, 120);
      });

      els.promptInput.addEventListener('paste', async (e) => {
        const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
        const imageFiles = items
          .filter((it) => it.type && it.type.startsWith('image/'))
          .map((it) => it.getAsFile())
          .filter(Boolean);
        if (imageFiles.length === 0 || !activeSession) return;
        e.preventDefault();
        for (const file of imageFiles.slice(0, 8)) {
          await attachImageFile(file);
        }
        renderAttachments();
      });

      els.composerBox.addEventListener('dragover', (e) => {
        e.preventDefault();
        els.composerBox.classList.add('drag-over');
      });
      els.composerBox.addEventListener('dragleave', () => {
        els.composerBox.classList.remove('drag-over');
      });
      els.composerBox.addEventListener('drop', async (e) => {
        e.preventDefault();
        els.composerBox.classList.remove('drag-over');
        if (!activeSession) return;
        const rawFiles = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
        for (const f of rawFiles.slice(0, 6)) {
          const fp = (window.vibeShell.getPathForFile ? window.vibeShell.getPathForFile(f) : '') || f.path;
          if (!fp) continue;
          const saved = await window.vibeShell.saveCodeAttachment({
            sessionId: activeSession.id,
            name: f.name,
            filePath: fp,
          });
          if (saved && saved.ok && saved.attachment) {
            pendingAttachments.push(saved.attachment);
          } else if (saved && saved.error) {
            showToast(saved.error, 'warn');
          }
        }
        renderAttachments();
      });

      els.btnAttach.addEventListener('click', async () => {
        if (!activeSession) return;
        const res = await window.vibeShell.pickCodeAttachments(activeSession.id);
        if (res && res.ok && Array.isArray(res.attachments)) {
          pendingAttachments.push(...res.attachments);
          renderAttachments();
        }
      });

      els.btnSend.addEventListener('click', sendCurrentPrompt);
      els.btnStop.addEventListener('click', async () => {
        if (!activeSession) return;
        const stopSessionId = activeSession.id;
        const res = await window.vibeShell.stopCodeTurn(stopSessionId);
        if (res && Array.isArray(res.restoredQueue) && res.restoredQueue.length > 0 && activeSession && activeSession.id === stopSessionId) {
          sessionQueues.delete(stopSessionId);
          renderQueueBar();
          const restoredTexts = res.restoredQueue.map((it) => it && it.text).filter(Boolean);
          const restoredAtts = res.restoredQueue.flatMap((it) => (Array.isArray(it && it.attachments) ? it.attachments : []));
          if (els.promptInput && restoredTexts.length > 0) {
            const cur = els.promptInput.value.trim();
            els.promptInput.value = [cur, ...restoredTexts].filter(Boolean).join('\n');
            els.promptInput.style.height = 'auto';
            els.promptInput.style.height = `${Math.min(180, Math.max(46, els.promptInput.scrollHeight))}px`;
            els.promptInput.focus();
          }
          if (restoredAtts.length > 0) {
            pendingAttachments.push(...restoredAtts.slice(0, Math.max(0, 6 - pendingAttachments.length)));
            renderAttachments();
          }
          showToast(`已停止当前生成，${res.restoredQueue.length} 条待发指令已退回输入框`);
        }
        if (res && res.ok === false) {
          // 无活跃运行（重启后的僵尸 streaming）：强制刷新会话状态恢复发送按钮
          try {
            const fresh = await window.vibeShell.getCodeSession(activeSession.id);
            const sessObj = fresh && (fresh.session || fresh);
            if (sessObj && sessObj.id === activeSession.id) {
              activeSession = sessObj;
              renderHeader();
              renderTodoDock();
              renderMessages();
              renderComposerControls();
              emitActiveSessionChanged();
            }
          } catch {
            // 刷新失败不阻断
          }
        }
      });
    }

    async function bindActiveSessionWorkspace(alias = '') {
      if (!activeSession) return { ok: false, error: '当前没有活跃对话' };
      const res = await window.vibeShell.updateSessionContext({
        sessionId: activeSession.id,
        workspace: String(alias || '').trim(),
      });
      if (res && res.ok && res.session) {
        activeSession = res.session;
        await refreshSessionsList();
        renderAll();
        showToast(alias ? `当前对话项目已切换至 @${alias}` : '已切换为纯对话（无项目）');
        return res;
      }
      showToast((res && res.error) || '切换项目失败', 'warn');
      return res || { ok: false };
    }

    return {
      init,
      createNewSession,
      syncFromMainSnapshot,
      refreshWorkspaceCatalog,
      bindActiveSessionWorkspace,
      showClipboardPlanBanner,
      insertPromptText,
      insertAtReference,
      importHandoffByFile,
      handleExportHandoff,
      handleImportHandoff,
      attachFilesByPaths,
      getActiveSession: () => activeSession,
    };
  }

  window.VibeCodeWorkbench = { createCodeWorkbench, renderMarkdown };
})();
