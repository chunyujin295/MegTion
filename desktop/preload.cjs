'use strict';

const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('magtion', {
  ready: () => ipcRenderer.invoke('magtion:init'),
  send: (action, values) => ipcRenderer.invoke('magtion:action', action, values),
  watch: listener => {
    const handler = (_, update) => listener(update);
    ipcRenderer.on('magtion:update', handler);
    return () => ipcRenderer.removeListener('magtion:update', handler);
  },
  drag: (phase, detail) => ipcRenderer.send('magtion:drag', phase, detail)
});
