const btnHandle = document.getElementById('btnHandle');
const pendingDot = document.getElementById('pendingDot');

btnHandle.addEventListener('click', () => {
  window.vibeHandle.toggle();
});

window.vibeHandle.onState((state) => {
  if (!state) return;
  document.documentElement.dataset.theme = state.appTheme === 'light' ? 'light' : 'dark';
  const isOpen = Boolean(state.drawerOpen);
  const pendingCount = Number(state.pendingCount) || 0;

  btnHandle.classList.toggle('is-open', isOpen);
  btnHandle.classList.toggle('has-pending', pendingCount > 0);
  btnHandle.title = isOpen ? '收起右侧工作台 (Alt+M)' : '展开右侧工作台 (Alt+M)';
  pendingDot.hidden = pendingCount === 0;
});
