const fs = require('fs');
const path = require('path');
const { Tray, Menu, nativeImage, globalShortcut } = require('electron');
const { PROJECT_ROOT, APP_ICON_PATH } = require('./paths');

function loadTrayIcon() {
  for (const candidate of [APP_ICON_PATH, path.join(PROJECT_ROOT, 'launcher', 'icon.ico')]) {
    if (candidate && fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) return img;
    }
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">' +
    '<rect width="24" height="24" rx="6" fill="#202228"/>' +
    '<path d="M11 4.5l1.6 4.9L17.5 11l-4.9 1.6L11 17.5l-1.6-4.9L4.5 11l4.9-1.6L11 4.5z" fill="#F1F3F6"/>' +
    '</svg>';
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

/**
 * 可选系统托盘与全局唤起热键控制器
 * 严守铁律：绝不注册任何随系统开机自启动项
 */
function createTrayController({ getMainWindow, getStateSnapshot, onAction }) {
  let tray = null;
  let currentAccelerator = '';

  function showAndFocusWindow() {
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
  }

  function rebuildMenu() {
    if (!tray || tray.isDestroyed()) return;

    const menu = Menu.buildFromTemplate([
      {
        label: '打开主窗口',
        click: () => showAndFocusWindow(),
      },
      { type: 'separator' },
      {
        label: '新建会话',
        click: () => {
          showAndFocusWindow();
          if (onAction) onAction('new-code-session');
        },
      },
      {
        label: '切换到 Gemini Web',
        click: () => {
          showAndFocusWindow();
          if (onAction) onAction('view-web');
        },
      },
      {
        label: '切换到编码工作台',
        click: () => {
          showAndFocusWindow();
          if (onAction) onAction('view-code');
        },
      },
      { type: 'separator' },
      {
        label: '打开设置中心',
        click: () => {
          showAndFocusWindow();
          if (onAction) onAction('open-settings');
        },
      },
      {
        label: '重启本地工具服务',
        click: () => onAction && onAction('restart-proxy'),
      },
      { type: 'separator' },
      {
        label: '退出 Gemini VibeStudio',
        click: () => onAction && onAction('quit'),
      },
    ]);
    tray.setContextMenu(menu);
  }

  function ensureTray() {
    if (tray && !tray.isDestroyed()) return tray;
    tray = new Tray(loadTrayIcon());
    tray.setToolTip('Gemini VibeStudio 3.0');
    tray.on('click', () => showAndFocusWindow());
    tray.on('double-click', () => showAndFocusWindow());
    rebuildMenu();
    return tray;
  }

  function updateShortcut(enabled, accelerator = 'Alt+Shift+G') {
    if (currentAccelerator) {
      try {
        globalShortcut.unregister(currentAccelerator);
      } catch {
        // ignore
      }
      currentAccelerator = '';
    }
    if (!enabled) return false;
    try {
      const ok = globalShortcut.register(accelerator, () => {
        const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
        if (!win || win.isDestroyed()) return;
        if (win.isVisible() && win.isFocused()) {
          win.hide();
        } else {
          showAndFocusWindow();
        }
      });
      if (ok) currentAccelerator = accelerator;
      return ok;
    } catch {
      return false;
    }
  }

  function destroy() {
    if (currentAccelerator) {
      try {
        globalShortcut.unregister(currentAccelerator);
      } catch {
        // ignore
      }
      currentAccelerator = '';
    }
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
  }

  return {
    ensureTray,
    rebuildMenu,
    showAndFocusWindow,
    updateShortcut,
    destroy,
  };
}

module.exports = {
  createTrayController,
};
