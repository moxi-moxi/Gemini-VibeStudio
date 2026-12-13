const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vibePalette', {
  onOpen: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('palette:open', handler);
    return () => ipcRenderer.removeListener('palette:open', handler);
  },
  execute: (commandId, arg) => ipcRenderer.invoke('palette:execute', { commandId, arg }),
  close: () => ipcRenderer.invoke('palette:close'),
});
