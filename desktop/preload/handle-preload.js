const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vibeHandle', {
  toggle: () => ipcRenderer.invoke('handle:toggle'),
  onState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('handle:state', handler);
    return () => ipcRenderer.removeListener('handle:state', handler);
  },
});
