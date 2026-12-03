const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('stageboxDesktop', {
  isDesktop: true,
  platform: process.platform,
  pickMediaFiles: () => ipcRenderer.invoke('desktop:pick-media-files'),
  pickFolder: () => ipcRenderer.invoke('desktop:pick-folder'),
  readClipboardFiles: () => ipcRenderer.invoke('desktop:read-clipboard-files'),
  openTvWindow: () => ipcRenderer.invoke('desktop:open-tv'),
  closeTvWindow: () => ipcRenderer.invoke('desktop:close-tv'),
  openRemotePreview: () => ipcRenderer.invoke('desktop:open-remote'),
  getDisplays: () => ipcRenderer.invoke('desktop:get-displays'),
  openDisplaySettings: () => ipcRenderer.invoke('desktop:open-display-settings'),
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data-folder'),
  openKaraokeFolder: () => ipcRenderer.invoke('desktop:open-karaoke-folder'),
  updateTrayPlayback: (snapshot) => ipcRenderer.send('desktop:tray-playback', snapshot),
  setDesktopPreferences: (prefs) => ipcRenderer.invoke('desktop:set-preferences', prefs),
  getDiagnostics: () => ipcRenderer.invoke('desktop:get-diagnostics'),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  onMenuAction: (callback) => {
    const handler = (_event, action) => callback(action);
    ipcRenderer.on('desktop:menu-action', handler);
    return () => ipcRenderer.removeListener('desktop:menu-action', handler);
  },
  onDisplaysChanged: (callback) => {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on('desktop:displays-changed', handler);
    return () => ipcRenderer.removeListener('desktop:displays-changed', handler);
  },
});
