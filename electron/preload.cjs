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
  exportSongbookPdf: (opts) => ipcRenderer.invoke('desktop:export-songbook-pdf', opts),
  trashFiles: (filePaths) => ipcRenderer.invoke('desktop:trash-files', filePaths),
  youtubeSignIn: () => ipcRenderer.invoke('desktop:youtube-signin'),
  youtubeSignOut: () => ipcRenderer.invoke('desktop:youtube-signout'),
  updateTrayPlayback: (snapshot) => ipcRenderer.send('desktop:tray-playback', snapshot),
  setDesktopPreferences: (prefs) => ipcRenderer.invoke('desktop:set-preferences', prefs),
  getDiagnostics: () => ipcRenderer.invoke('desktop:get-diagnostics'),
  getVersion: () => ipcRenderer.invoke('desktop:get-version'),
  checkUpdate: () => ipcRenderer.invoke('desktop:check-update'),
  openDownloadPage: () => ipcRenderer.invoke('desktop:open-download-page'),
  onUpdateStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('desktop:update-status', handler);
    return () => ipcRenderer.removeListener('desktop:update-status', handler);
  },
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
