const { contextBridge, ipcRenderer } = require('electron');

const api = {
  isElectron: true,
  openProject: () => ipcRenderer.invoke('dialog:open'),
  saveProject: (payload) => ipcRenderer.invoke('dialog:save', payload),
  saveProjectAs: (payload) => ipcRenderer.invoke('dialog:saveAs', payload),
  exportPdf: (opts) => ipcRenderer.invoke('pdf:export', opts),
  showInFolder: (path) => ipcRenderer.invoke('file:show', path),
  getRecent: () => ipcRenderer.invoke('app:recent'),
  openRecent: (id, options) => ipcRenderer.invoke('recent:open', {
    id, ...(options?.allowPrompt !== undefined ? { allowPrompt: options.allowPrompt } : {}),
  }),
  relocateRecent: (id) => ipcRenderer.invoke('recent:relocate', { id }),
  commitOpen: (token, name) => ipcRenderer.invoke('recent:commitOpen', { token, name }),
  // 访达双击的工程：路径只在主进程，这里只问「有没有」和「打开下一个」。
  hasFinderOpen: () => ipcRenderer.invoke('finder:pending'),
  openFromFinder: () => ipcRenderer.invoke('finder:open'),
  pinRecent: (id, pinned) => ipcRenderer.invoke('recent:pin', { id, pinned }),
  removeRecent: (id) => ipcRenderer.invoke('recent:remove', { id }),
  getInfo: () => ipcRenderer.invoke('app:info'),
  readRecovery: () => ipcRenderer.invoke('recovery:read'),
  writeRecovery: (payload) => ipcRenderer.invoke('recovery:write', payload),
  onMenu: (cb) => {
    if (typeof cb !== 'function') throw new TypeError('菜单监听器必须是函数');
    const listener = (_e, action) => cb(action);
    ipcRenderer.on('menu:action', listener);
    return () => ipcRenderer.removeListener('menu:action', listener);
  },
};

// Child frames never receive native capabilities. Main-process sender validation
// remains mandatory even if a compromised renderer bypasses this surface.
if (process.isMainFrame) contextBridge.exposeInMainWorld('api', Object.freeze(api));
