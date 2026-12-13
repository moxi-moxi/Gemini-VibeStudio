const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');

/**
 * 零遮挡 Ctrl+K 悬浮命令面板（独立透明无边框子窗口，永不被 WebContentsView 遮挡）
 */
function createCommandPalette({ parentWindow, getCommandsPayload, onExecuteCommand }) {
  const PALETTE_WIDTH = 620;
  const PALETTE_HEIGHT = 476;

  let paletteWin = new BrowserWindow({
    parent: parentWindow,
    width: PALETTE_WIDTH,
    height: PALETTE_HEIGHT,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'palette-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  let readyPromise = paletteWin.loadFile(path.join(__dirname, '..', 'renderer', 'palette.html'));

  paletteWin.on('blur', () => {
    if (!paletteWin.isDestroyed() && paletteWin.isVisible()) {
      paletteWin.hide();
    }
  });

  function positionCenterTop() {
    if (!parentWindow || parentWindow.isDestroyed() || paletteWin.isDestroyed()) return;
    const bounds = parentWindow.getBounds();
    const x = Math.round(bounds.x + (bounds.width - PALETTE_WIDTH) / 2);
    const y = Math.round(bounds.y + Math.max(56, Math.min(130, bounds.height * 0.14)));
    paletteWin.setBounds({ x, y, width: PALETTE_WIDTH, height: PALETTE_HEIGHT });
  }

  async function open() {
    if (paletteWin.isDestroyed()) return;
    await readyPromise.catch(() => {});
    positionCenterTop();
    const payload = typeof getCommandsPayload === 'function' ? await getCommandsPayload() : { commands: [] };
    if (paletteWin.isDestroyed()) return;
    paletteWin.webContents.send('palette:open', payload);
    paletteWin.show();
    paletteWin.focus();
  }

  function hide() {
    if (!paletteWin.isDestroyed() && paletteWin.isVisible()) {
      paletteWin.hide();
    }
    if (parentWindow && !parentWindow.isDestroyed()) {
      parentWindow.focus();
    }
  }

  function toggle() {
    if (paletteWin.isDestroyed()) return;
    if (paletteWin.isVisible()) hide();
    else open();
  }

  function destroy() {
    if (!paletteWin.isDestroyed()) {
      paletteWin.destroy();
    }
  }

  ipcMain.removeHandler('palette:close');
  ipcMain.removeHandler('palette:execute');

  ipcMain.handle('palette:close', () => {
    hide();
  });

  ipcMain.handle('palette:execute', async (_event, { commandId, arg }) => {
    hide();
    if (typeof onExecuteCommand === 'function') {
      return onExecuteCommand(commandId, arg);
    }
    return { ok: false };
  });

  return {
    open,
    hide,
    toggle,
    destroy,
    getCommandsPayload: () => (typeof getCommandsPayload === 'function' ? getCommandsPayload() : null),
  };
}

module.exports = {
  createCommandPalette,
};
