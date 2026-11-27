const { contextBridge, ipcRenderer } = require('electron');

/**
 * The renderer saves through the main process so the desktop build gets a real
 * save dialog instead of Chromium's download shelf.
 */
contextBridge.exposeInMainWorld('drawfew', {
  platform: 'desktop',
  /** Save one file; `data` is a Uint8Array in the renderer. */
  saveFile: (name, data) => ipcRenderer.invoke('save-file', { name, data }),
  /** Save several files into one user-chosen folder. */
  saveMany: (files) => ipcRenderer.invoke('save-many', files),
});
