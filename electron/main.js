import path from 'node:path';
import fs from 'node:fs';
import { randomInt } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} from 'electron';
import { createKaraokeServer } from '../server.js';
import { getLatestRelease } from '../lib/release-check.js';
import { readElectronClipboardPaths } from '../lib/clipboard-paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const ICON_PATH = path.join(APP_ROOT, 'build', 'icon.png');
const DOWNLOAD_PAGE = 'https://apps.consolish.com/stagebox.html';

// Allow automatic karaoke playback & remote-triggered play without user-gesture blocks
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let serverInstance = null;
let downloaderInstance = null;
let serverPort = 3456;
let karaokeFolderPath = '';
let logFilePath = '';
let mainWindow = null;
let tvWindow = null;
let remoteWindow = null;
let tray = null;
let trayState = { playing: false, title: '', singer: '', bgActive: false };
let desktopPrefs = { globalMediaKeys: true, autoOpenTvOnExternal: true };
let updateState = { status: 'idle', version: app.getVersion(), latestVersion: null, message: 'Ready to check for a new version.' };

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:update-status', updateState);
  }
}

async function checkForUpdates() {
  setUpdateState({ status: 'checking', message: 'Checking for a new version…' });
  try {
    const result = await getLatestRelease(app.getVersion());
    setUpdateState(result.available
      ? { status: 'available', latestVersion: result.latestVersion, message: `Version ${result.latestVersion} is available. Download it from our website.` }
      : { status: 'current', latestVersion: result.latestVersion, message: 'You have the latest version.' });
  } catch (error) {
    appendLog('ERROR', `Update check failed: ${error?.message || error}`);
    setUpdateState({ status: 'error', message: 'Could not check for updates. Try again later, or open the download page.' });
  }
  return updateState;
}

function setupUpdates() {
  if (!app.isPackaged) {
    setUpdateState({ status: 'development', message: 'Updates are checked in the installed desktop app.' });
    return;
  }
  setTimeout(() => { void checkForUpdates(); }, 10000);
}

function appendLog(level, msg) {
  if (!logFilePath) return;
  try {
    const line = `[${new Date().toISOString()}] [${level}] ${String(msg)}\n`;
    fs.appendFileSync(logFilePath, line, 'utf8');
  } catch {
    // ignore log write failures
  }
}

process.on('uncaughtException', (err) => {
  appendLog('ERROR', `uncaughtException: ${err?.stack || err}`);
});
process.on('unhandledRejection', (reason) => {
  appendLog('ERROR', `unhandledRejection: ${reason?.stack || reason}`);
});

// Enforce single desktop app instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

async function listenWithFallback(server, preferredPort = 3456, host = '0.0.0.0') {
  const candidates = [preferredPort, 3457, 3458, 3459, 3460, 0];
  for (const port of candidates) {
    try {
      const actualPort = await new Promise((resolve, reject) => {
        const onErr = (err) => {
          server.off('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          server.off('error', onErr);
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        };
        server.once('error', onErr);
        server.once('listening', onListen);
        server.listen(port, host);
      });
      return actualPort;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
    }
  }
  throw new Error('Could not find an available local port for StageBox Karaoke');
}

function getExternalDisplay() {
  const primary = screen.getPrimaryDisplay();
  const all = screen.getAllDisplays();
  return all.find((d) => d.id !== primary.id) || null;
}

function getDisplayInfo() {
  const all = screen.getAllDisplays();
  const ext = getExternalDisplay();
  return {
    count: all.length,
    hasExternal: Boolean(ext),
    externalLabel: ext?.label || (ext ? 'External HDMI Display' : null),
    externalBounds: ext ? ext.bounds : null,
  };
}

function placeTvWindowOnExternalDisplay(ext) {
  if (!tvWindow || tvWindow.isDestroyed() || !ext) return;
  try {
    // Exit fullscreen briefly if moving from primary display to newly-extended TV
    if (tvWindow.isFullScreen()) {
      tvWindow.setFullScreen(false);
    }
    tvWindow.setBounds(ext.bounds);
    tvWindow.showInactive();
    setTimeout(() => {
      if (!tvWindow || tvWindow.isDestroyed()) return;
      tvWindow.setBounds(ext.bounds);
      tvWindow.setFullScreen(true);
      // Keep mouse & keyboard focus on the MacBook/Host console so cursor stays off the TV
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.focus();
        }
      }, 280);
    }, 120);
  } catch {
    // ignore transient display change errors
  }
}

function createTvWindow() {
  const ext = getExternalDisplay();

  if (tvWindow && !tvWindow.isDestroyed()) {
    if (ext) {
      placeTvWindowOnExternalDisplay(ext);
    } else {
      tvWindow.show();
      tvWindow.focus();
    }
    return {
      opened: true,
      reused: true,
      onExternalDisplay: Boolean(ext),
      displayLabel: ext?.label || (ext ? 'External HDMI Display' : 'Main Display'),
    };
  }

  const winOpts = {
    title: 'StageBox Karaoke — HDMI TV Stage',
    backgroundColor: '#040509',
    icon: ICON_PATH,
    autoHideMenuBar: true,
    show: false,
    fullscreenable: true,
    hasShadow: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  };

  if (ext) {
    // IMPORTANT on macOS: create non-fullscreen at ext.bounds first, then enter fullscreen
    // after ready-to-show so macOS fullscreens onto the HDMI TV rather than the MacBook.
    winOpts.x = ext.bounds.x;
    winOpts.y = ext.bounds.y;
    winOpts.width = ext.bounds.width;
    winOpts.height = ext.bounds.height;
    winOpts.fullscreen = false;
  } else {
    winOpts.width = 1280;
    winOpts.height = 720;
  }

  tvWindow = new BrowserWindow(winOpts);
  tvWindow.setMenuBarVisibility(false);
  tvWindow.loadURL(`http://127.0.0.1:${serverPort}/tv`);

  tvWindow.once('ready-to-show', () => {
    if (!tvWindow || tvWindow.isDestroyed()) return;
    const liveExt = getExternalDisplay();
    if (liveExt) {
      placeTvWindowOnExternalDisplay(liveExt);
    } else {
      tvWindow.show();
    }
  });

  tvWindow.on('closed', () => {
    tvWindow = null;
    updateTrayMenu();
  });

  updateTrayMenu();
  return {
    opened: true,
    reused: false,
    onExternalDisplay: Boolean(ext),
    displayLabel: ext?.label || (ext ? 'External HDMI Display' : 'Main Display'),
  };
}

function createRemotePreviewWindow() {
  if (remoteWindow && !remoteWindow.isDestroyed()) {
    remoteWindow.show();
    remoteWindow.focus();
    return;
  }
  remoteWindow = new BrowserWindow({
    title: 'StageBox Remote Preview',
    width: 440,
    height: 780,
    backgroundColor: '#08090f',
    icon: ICON_PATH,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  remoteWindow.loadURL(`http://127.0.0.1:${serverPort}/remote`);
  remoteWindow.on('closed', () => {
    remoteWindow = null;
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    title: 'StageBox Karaoke',
    width: 1360,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#07080d',
    icon: ICON_PATH,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${serverPort}/`);

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Intercept window.open calls to /tv or /remote and launch native Electron windows
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.pathname === '/tv' || parsed.pathname === '/stage.html') {
        createTvWindow();
        return { action: 'deny' };
      }
      if (parsed.pathname === '/remote') {
        createRemotePreviewWindow();
        return { action: 'deny' };
      }
    } catch {
      // fall through
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (tvWindow && !tvWindow.isDestroyed()) tvWindow.close();
    if (remoteWindow && !remoteWindow.isDestroyed()) remoteWindow.close();
  });
}

function sendMenuAction(action) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:menu-action', action);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const nowLine = trayState.title
    ? `${trayState.playing ? '▶' : '⏸'} ${trayState.title}${trayState.singer ? ` (${trayState.singer})` : ''}`
    : '🎤 StageBox Karaoke — Ready';
  const tvOpen = Boolean(tvWindow && !tvWindow.isDestroyed());

  const menu = Menu.buildFromTemplate([
    { label: nowLine.slice(0, 64), enabled: false },
    { type: 'separator' },
    {
      label: trayState.playing ? 'Pause Karaoke' : 'Play / Resume Karaoke',
      click: () => sendMenuAction('toggle-play'),
    },
    {
      label: 'Next Song in Queue',
      click: () => sendMenuAction('next'),
    },
    {
      label: 'Restart Current Song',
      click: () => sendMenuAction('restart'),
    },
    ...(trayState.bgActive
      ? [
          {
            label: '■ Stop Background Music',
            click: () => sendMenuAction('stop-bg'),
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: tvOpen ? 'Focus / Snap HDMI TV Screen' : 'Open HDMI TV Screen',
      click: () => createTvWindow(),
    },
    ...(tvOpen
      ? [
          {
            label: 'Close HDMI TV Screen',
            click: () => {
              if (tvWindow && !tvWindow.isDestroyed()) tvWindow.close();
            },
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Show Host Console',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        } else {
          createMainWindow();
        }
      },
    },
    { type: 'separator' },
    { label: 'Quit StageBox Karaoke', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
  tray.setToolTip(trayState.title ? `StageBox Karaoke — ${trayState.title}` : 'StageBox Karaoke');
}

function setupTray() {
  try {
    let icon = nativeImage.createFromPath(ICON_PATH);
    if (!icon.isEmpty()) {
      icon = icon.resize({ width: process.platform === 'darwin' ? 18 : 16, height: process.platform === 'darwin' ? 18 : 16 });
    }
    tray = new Tray(icon);
    updateTrayMenu();
  } catch (err) {
    appendLog('WARN', `Tray setup skipped: ${err?.message || err}`);
  }
}

function syncGlobalMediaKeys() {
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
  if (!desktopPrefs.globalMediaKeys) return;
  const bindings = [
    ['MediaPlayPause', 'toggle-play'],
    ['MediaNextTrack', 'next'],
    ['MediaPreviousTrack', 'restart'],
  ];
  for (const [accel, action] of bindings) {
    try {
      globalShortcut.register(accel, () => sendMenuAction(action));
    } catch {
      // Another app may hold the shortcut; ignore gracefully
    }
  }
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Import MP4 / MP3 Files…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('import-files'),
        },
        {
          label: 'Link Karaoke Folder…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => sendMenuAction('link-folder'),
        },
        { type: 'separator' },
        {
          label: 'Open Desktop Karaoke Folder',
          click: () => karaokeFolderPath && shell.openPath(karaokeFolderPath),
        },
        {
          label: 'Open App Data Folder',
          click: () => shell.openPath(path.join(app.getPath('userData'), 'data')),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        {
          label: 'Paste Copied MP4 / MP3 Files to List',
          accelerator: 'CmdOrCtrl+Shift+V',
          click: () => sendMenuAction('paste-files'),
        },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Stage',
      submenu: [
        {
          label: 'Open / Focus HDMI TV Screen',
          accelerator: 'CmdOrCtrl+T',
          click: () => createTvWindow(),
        },
        {
          label: 'Close HDMI TV Screen',
          click: () => {
            if (tvWindow && !tvWindow.isDestroyed()) tvWindow.close();
          },
        },
        { type: 'separator' },
        {
          label: 'Connect Phone / Tablet Remote…',
          accelerator: 'CmdOrCtrl+K',
          click: () => sendMenuAction('open-devices'),
        },
        { type: 'separator' },
        {
          label: 'Play / Pause',
          click: () => sendMenuAction('toggle-play'),
        },
        {
          label: 'Next Song in Queue',
          accelerator: 'CmdOrCtrl+Right',
          click: () => sendMenuAction('next'),
        },
        {
          label: 'Restart Current Song',
          accelerator: 'CmdOrCtrl+Left',
          click: () => sendMenuAction('restart'),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-version', () => ({
    current: app.getVersion(),
    update: updateState,
    notes: JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'public', 'release-notes.json'), 'utf8')),
  }));
  ipcMain.handle('desktop:check-update', async () => {
    if (!app.isPackaged) return updateState;
    return checkForUpdates();
  });
  ipcMain.handle('desktop:open-download-page', async () => {
    await shell.openExternal(DOWNLOAD_PAGE);
    return true;
  });
  ipcMain.handle('desktop:pick-media-files', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select MP4 or MP3 Karaoke Files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Karaoke Media (MP4, MP3)',
          extensions: ['mp4', 'mp3', 'm4v', 'm4a', 'wav', 'webm'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('desktop:pick-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Karaoke Folder',
      properties: ['openDirectory'],
    });
    return res.canceled || !res.filePaths.length ? null : res.filePaths[0];
  });

  ipcMain.handle('desktop:read-clipboard-files', () => {
    return readElectronClipboardPaths(clipboard, process.platform);
  });

  ipcMain.handle('desktop:open-tv', () => createTvWindow());

  ipcMain.handle('desktop:close-tv', () => {
    if (tvWindow && !tvWindow.isDestroyed()) tvWindow.close();
    return { closed: true };
  });

  ipcMain.handle('desktop:open-remote', () => {
    createRemotePreviewWindow();
    return { opened: true };
  });

  ipcMain.handle('desktop:get-displays', () => getDisplayInfo());

  ipcMain.handle('desktop:open-display-settings', async () => {
    if (process.platform === 'darwin') {
      await shell.openExternal('x-apple.systempreferences:com.apple.Displays-Settings.extension');
      return { ok: true };
    }
    if (process.platform === 'win32') {
      await shell.openExternal('ms-settings:display');
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('desktop:open-data-folder', () => {
    return shell.openPath(path.join(app.getPath('userData'), 'data'));
  });

  ipcMain.handle('desktop:open-karaoke-folder', () => {
    return karaokeFolderPath ? shell.openPath(karaokeFolderPath) : '';
  });

  ipcMain.handle('desktop:trash-files', async (_event, filePaths) => {
    const list = Array.isArray(filePaths) ? filePaths.filter((p) => typeof p === 'string' && p.trim()) : [];
    let trashed = 0;
    const failed = [];
    for (const filePath of list) {
      try {
        await shell.trashItem(filePath);
        trashed += 1;
      } catch (err) {
        failed.push({ path: filePath, error: err?.message || 'Could not move to Trash' });
      }
    }
    return { ok: true, trashed, failed };
  });

  ipcMain.handle('desktop:export-songbook-pdf', async (_event, opts = {}) => {
    const sort = opts?.sort === 'title' ? 'title' : 'artist';
    const format = ['video', 'audio', 'all'].includes(opts?.format) ? opts.format : 'all';
    const defaultName = `StageBox-Karaoke-Songbook-${sort === 'title' ? 'By-Title' : 'By-Artist'}.pdf`;
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Printable Karaoke Songbook PDF',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, canceled: true };
    }

    const pdfWin = new BrowserWindow({
      show: false,
      width: 1024,
      height: 1400,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    try {
      const targetUrl = `http://127.0.0.1:${serverPort}/songbook?sort=${encodeURIComponent(sort)}&format=${encodeURIComponent(format)}&print=1`;
      await pdfWin.loadURL(targetUrl);
      // Wait for songbook JSON + DOM rendering to finish (up to 15s for 10,000+ songs)
      for (let i = 0; i < 150; i++) {
        const ready = await pdfWin.webContents.executeJavaScript('Boolean(window.__songbookReady)').catch(() => false);
        if (ready) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 150));
      const pdfBuffer = await pdfWin.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0.35, bottom: 0.35, left: 0.35, right: 0.35 },
      });
      fs.writeFileSync(saveRes.filePath, pdfBuffer);
      shell.showItemInFolder(saveRes.filePath);
      return { ok: true, filePath: saveRes.filePath, bytes: pdfBuffer.length };
    } catch (err) {
      return { ok: false, error: err?.message || 'PDF export failed' };
    } finally {
      if (!pdfWin.isDestroyed()) pdfWin.close();
    }
  });

  ipcMain.handle('desktop:youtube-signin', async () => {
    await shell.openExternal('https://www.youtube.com/');
    return { ok: true, openedExternal: true };
  });

  ipcMain.handle('desktop:youtube-signout', async () => {
    if (downloaderInstance) {
      await downloaderInstance.clearSavedCookies();
    }
    return { ok: true, signedIn: false };
  });

  ipcMain.on('desktop:tray-playback', (_event, snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return;
    const nextTitle = String(snapshot.title || '');
    const nextSinger = String(snapshot.singer || '');
    const nextPlaying = Boolean(snapshot.playing);
    const nextBg = Boolean(snapshot.bgActive);
    if (
      nextTitle !== trayState.title ||
      nextSinger !== trayState.singer ||
      nextPlaying !== trayState.playing ||
      nextBg !== trayState.bgActive
    ) {
      trayState = { title: nextTitle, singer: nextSinger, playing: nextPlaying, bgActive: nextBg };
      updateTrayMenu();
    }
  });

  ipcMain.handle('desktop:set-preferences', (_event, prefs) => {
    if (!prefs || typeof prefs !== 'object') return desktopPrefs;
    if (typeof prefs.globalMediaKeys === 'boolean') {
      desktopPrefs.globalMediaKeys = prefs.globalMediaKeys;
      syncGlobalMediaKeys();
    }
    if (typeof prefs.autoOpenTvOnExternal === 'boolean') {
      desktopPrefs.autoOpenTvOnExternal = prefs.autoOpenTvOnExternal;
    }
    return desktopPrefs;
  });

  ipcMain.handle('desktop:get-diagnostics', () => {
    let recentLog = '';
    try {
      if (logFilePath && fs.existsSync(logFilePath)) {
        const lines = fs.readFileSync(logFilePath, 'utf8').trim().split('\n');
        recentLog = lines.slice(-25).join('\n');
      }
    } catch {
      // ignore
    }
    return {
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      platform: `${process.platform} (${process.arch})`,
      osRelease: os.release(),
      serverPort,
      karaokeFolderPath,
      displays: getDisplayInfo(),
      desktopPrefs,
      recentLog: recentLog || '(No errors logged)',
    };
  });
}

app.whenReady().then(async () => {
  app.setName('StageBox Karaoke');

  // Allow microphone + fullscreen permissions smoothly inside the desktop app
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = new Set(['media', 'audioCapture', 'fullscreen', 'clipboard-sanitized-write']);
    callback(allowed.has(permission));
  });

  // Ensure YouTube embedded iframe streams send a clean Referer (prevents Error 153 on localhost)
  session.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        'https://www.youtube.com/embed/*',
        'https://www.youtube-nocookie.com/embed/*',
        'https://www.youtube.com/youtubei/*',
        'https://www.youtube-nocookie.com/youtubei/*',
      ],
    },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      if (!headers.Referer || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(headers.Referer)) {
        headers.Referer = 'https://apps.consolish.com/';
      }
      callback({ requestHeaders: headers });
    }
  );

  const dataDir = path.join(app.getPath('userData'), 'data');
  logFilePath = path.join(dataDir, 'stagebox.log');
  const { server, store, defaultFolderPath, downloader } = await createKaraokeServer({ dataDir });
  downloaderInstance = downloader;
  // Quietly refresh bundled yt-dlp once per day in the background so YouTube format changes don't break downloads
  setTimeout(() => {
    downloader
      .autoUpdateYtDlpIfStale()
      .then((res) => {
        if (res?.updated) appendLog('INFO', `Updated yt-dlp download engine to ${res.version}`);
      })
      .catch((err) => {
        appendLog('WARN', `Background yt-dlp refresh skipped: ${err?.message || err}`);
      });
  }, 8000);
  if (!store.state.settings.remotePin) {
    store.updateSettings({ remotePin: String(randomInt(100000, 1000000)) });
    await store.save();
  }
  serverInstance = server;
  karaokeFolderPath = defaultFolderPath;
  desktopPrefs.globalMediaKeys = store.state.settings.globalMediaKeys !== false;
  desktopPrefs.autoOpenTvOnExternal = store.state.settings.autoOpenTvOnExternal !== false;
  serverPort = await listenWithFallback(server, Number(process.env.PORT) || 3456, '0.0.0.0');

  registerIpcHandlers();
  buildAppMenu();
  setupTray();
  syncGlobalMediaKeys();
  createMainWindow();
  setupUpdates();

  const notifyDisplays = (autoSnapOrOpenTv = false) => {
    const info = getDisplayInfo();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:displays-changed', info);
    }
    if (autoSnapOrOpenTv && info.hasExternal) {
      if (tvWindow && !tvWindow.isDestroyed()) {
        const ext = getExternalDisplay();
        if (ext) placeTvWindowOnExternalDisplay(ext);
      } else if (desktopPrefs.autoOpenTvOnExternal) {
        createTvWindow();
      }
    }
    updateTrayMenu();
  };
  screen.on('display-added', () => notifyDisplays(true));
  screen.on('display-removed', () => notifyDisplays(false));
  screen.on('display-metrics-changed', () => notifyDisplays(false));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
});

app.on('before-quit', () => {
  if (serverInstance) {
    try {
      serverInstance.close();
    } catch {
      // ignore
    }
    serverInstance = null;
  }
});
