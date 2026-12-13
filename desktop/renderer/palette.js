const searchInput = document.getElementById('searchInput');
const commandList = document.getElementById('commandList');
const btnClearSearch = document.getElementById('btnClearSearch');
const btnEscClose = document.getElementById('btnEscClose');
const matchCount = document.getElementById('matchCount');

let allCommands = [];
let filteredCommands = [];
let selectedIndex = 0;

function appendHighlightedText(container, rawText, terms) {
  const str = String(rawText || '');
  if (!terms || terms.length === 0 || !str) {
    container.textContent = str;
    return;
  }
  const lower = str.toLowerCase();
  const ranges = [];
  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(term, from);
      if (idx < 0) break;
      ranges.push([idx, idx + term.length]);
      from = idx + term.length;
    }
  }
  if (!ranges.length) {
    container.textContent = str;
    return;
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const r of ranges) {
    if (!merged.length || r[0] > merged[merged.length - 1][1]) {
      merged.push(r);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], r[1]);
    }
  }
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) container.appendChild(document.createTextNode(str.slice(cursor, s)));
    const mark = document.createElement('mark');
    mark.className = 'pal-hl';
    mark.textContent = str.slice(s, e);
    container.appendChild(mark);
    cursor = e;
  }
  if (cursor < str.length) {
    container.appendChild(document.createTextNode(str.slice(cursor)));
  }
}

function updateSelectedRow(scroll = true) {
  const rows = commandList.querySelectorAll('.palette-item');
  rows.forEach((el, i) => {
    el.classList.toggle('selected', i === selectedIndex);
  });
  if (scroll) {
    const selectedEl = rows[selectedIndex];
    if (selectedEl && selectedEl.scrollIntoView) {
      selectedEl.scrollIntoView({ block: 'nearest' });
    }
  }
}

function renderList() {
  const q = searchInput.value.trim().toLowerCase();
  const terms = q ? q.split(/\s+/).filter(Boolean) : [];
  if (btnClearSearch) btnClearSearch.hidden = !searchInput.value;

  filteredCommands = allCommands.filter((cmd) => {
    if (!terms.length) return true;
    const hay = `${cmd.group || ''} ${cmd.title || ''} ${cmd.subtitle || ''} ${cmd.keywords || ''}`.toLowerCase();
    return terms.every((part) => hay.includes(part));
  });

  if (selectedIndex >= filteredCommands.length) {
    selectedIndex = Math.max(0, filteredCommands.length - 1);
  }

  if (matchCount) {
    matchCount.textContent = `共 ${filteredCommands.length} 项`;
  }

  commandList.textContent = '';
  if (!filteredCommands.length) {
    const empty = document.createElement('div');
    empty.className = 'palette-empty';
    empty.textContent = '未找到匹配的命令';
    commandList.appendChild(empty);
    return;
  }

  let lastGroup = '';
  filteredCommands.forEach((cmd, idx) => {
    if (cmd.group && cmd.group !== lastGroup) {
      lastGroup = cmd.group;
      const g = document.createElement('div');
      g.className = 'palette-group';
      g.textContent = lastGroup;
      commandList.appendChild(g);
    }

    const row = document.createElement('div');
    row.className = `palette-item${idx === selectedIndex ? ' selected' : ''}`;

    const left = document.createElement('div');
    left.className = 'item-left';
    const title = document.createElement('div');
    title.className = 'item-title';
    appendHighlightedText(title, cmd.title || '', terms);
    left.appendChild(title);

    if (cmd.subtitle) {
      const sub = document.createElement('div');
      sub.className = 'item-sub';
      appendHighlightedText(sub, cmd.subtitle, terms);
      left.appendChild(sub);
    }

    row.appendChild(left);

    if (cmd.shortcut) {
      const sc = document.createElement('span');
      sc.className = 'item-shortcut';
      sc.textContent = cmd.shortcut;
      row.appendChild(sc);
    }

    row.addEventListener('mouseenter', () => {
      selectedIndex = idx;
      updateSelectedRow(false);
    });

    row.addEventListener('click', () => {
      window.vibePalette.execute(cmd.id, cmd.arg);
    });

    commandList.appendChild(row);
  });

  updateSelectedRow(true);
}

if (btnClearSearch) {
  btnClearSearch.addEventListener('click', () => {
    searchInput.value = '';
    selectedIndex = 0;
    renderList();
    searchInput.focus();
  });
}

if (btnEscClose) {
  btnEscClose.addEventListener('click', () => window.vibePalette.close());
}

searchInput.addEventListener('input', () => {
  selectedIndex = 0;
  renderList();
});

window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    window.vibePalette.close();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (filteredCommands.length > 0) {
      selectedIndex = (selectedIndex + 1) % filteredCommands.length;
      updateSelectedRow(true);
    }
    return;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (filteredCommands.length > 0) {
      selectedIndex = (selectedIndex - 1 + filteredCommands.length) % filteredCommands.length;
      updateSelectedRow(true);
    }
    return;
  }
  if (e.key === 'Enter') {
    if (e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const target = filteredCommands[selectedIndex];
    if (target) {
      window.vibePalette.execute(target.id, target.arg);
    }
  }
});

window.vibePalette.onOpen((payload) => {
  document.documentElement.dataset.theme = payload && payload.appTheme === 'light' ? 'light' : 'dark';
  allCommands = Array.isArray(payload && payload.commands) ? payload.commands : [];
  searchInput.value = '';
  selectedIndex = 0;
  renderList();
  setTimeout(() => searchInput.focus(), 20);
});
