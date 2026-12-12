import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { KaraokeStore } from './lib/store.js';
import {
  getMimeType,
  inspectMediaFile,
  scanDirectory,
  SUPPORTED_MEDIA_EXTS,
} from './lib/media.js';
import { readMp3Metadata } from './lib/id3.js';
import { generateQrSvg } from './lib/qr.js';
import { YoutubeDownloader, validateYoutubeUrl } from './lib/downloader.js';
import { FolderWatcher } from './lib/watcher.js';
import { analyzeTrackLoudness } from './lib/loudness.js';
import { ensureVideoThumbnail } from './lib/thumbnails.js';
import { lookupLyricsFromLrclib } from './lib/lyrics-lookup.js';
import {
  findDuplicateGroups,
  previewTitleCleanup,
  buildSongbookData,
  songMatchKey,
} from './lib/library-tools.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 5 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Request payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function isLocalhostRequest(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function getLocalLanIps() {
  const nets = os.networkInterfaces();
  const preferred = [];
  const others = [];
  for (const [iface, infos] of Object.entries(nets)) {
    for (const info of infos || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (/^(en0|en1|wlan|wifi)/i.test(iface)) preferred.push(info.address);
      else others.push(info.address);
    }
  }
  return [...preferred, ...others];
}

async function streamMediaFile(req, res, filePath) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('File not found');
      return;
    }
  } catch {
    res.writeHead(404);
    res.end('File not found on disk');
    return;
  }

  const total = stat.size;
  const contentType = getMimeType(filePath);
  const range = req.headers.range;

  if (req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
    });
    res.end();
    return;
  }

  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    let start = match[1] ? parseInt(match[1], 10) : 0;
    let end = match[2] ? parseInt(match[2], 10) : total - 1;
    if (!match[1] && match[2]) {
      start = Math.max(0, total - parseInt(match[2], 10));
      end = total - 1;
    }
    if (start >= total || start > end || start < 0) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    end = Math.min(end, total - 1);
    const chunkSize = end - start + 1;

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });

    const stream = fs.createReadStream(filePath, { start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    });
    const stream = fs.createReadStream(filePath);
    res.on('close', () => stream.destroy());
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  }
}

function proxyRemoteMediaStream(req, res, remoteUrl, redirectsLeft = 4) {
  let parsed;
  try {
    parsed = new URL(remoteUrl);
  } catch {
    res.writeHead(400);
    res.end('Invalid upstream stream URL');
    return;
  }
  const client = parsed.protocol === 'http:' ? http : https;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': '*/*',
  };
  if (req.headers.range) headers.Range = req.headers.range;

  const upstream = client.request(
    parsed,
    { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers },
    (upRes) => {
      if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location && redirectsLeft > 0) {
        upRes.resume();
        const nextUrl = new URL(upRes.headers.location, parsed).toString();
        return proxyRemoteMediaStream(req, res, nextUrl, redirectsLeft - 1);
      }
      const outHeaders = {
        'Content-Type': upRes.headers['content-type'] || 'video/mp4',
        'Accept-Ranges': upRes.headers['accept-ranges'] || 'bytes',
        'Cache-Control': 'no-cache',
      };
      if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
      if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];
      res.writeHead(upRes.statusCode || 200, outHeaders);
      if (req.method === 'HEAD') {
        upRes.resume();
        res.end();
        return;
      }
      upRes.pipe(res);
      res.on('close', () => upRes.destroy());
    }
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end('Upstream stream unavailable');
  });
  upstream.setTimeout(25000, () => upstream.destroy(new Error('Upstream timeout')));
  upstream.end();
}

async function listDirectoryEntries(targetDir) {
  const resolved = path.resolve(targetDir || os.homedir());
  const entries = await fsp.readdir(resolved, { withFileTypes: true });
  const folders = [];
  let mediaCount = 0;

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) {
      folders.push({
        name: entry.name,
        path: path.join(resolved, entry.name),
      });
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (SUPPORTED_MEDIA_EXTS.has(ext)) mediaCount++;
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  const parent = path.dirname(resolved);
  return {
    current: resolved,
    parent: parent !== resolved ? parent : null,
    mediaCount,
    folders,
  };
}

async function getQuickLocations() {
  const home = os.homedir();
  const candidates = [
    { name: 'Downloads', path: path.join(home, 'Downloads') },
    { name: 'Music', path: path.join(home, 'Music') },
    { name: 'Movies', path: path.join(home, 'Movies') },
    { name: 'Desktop', path: path.join(home, 'Desktop') },
    { name: 'Documents', path: path.join(home, 'Documents') },
    { name: 'Home', path: home },
  ];
  const existing = [];
  for (const c of candidates) {
    try {
      const st = await fsp.stat(c.path);
      if (st.isDirectory()) existing.push(c);
    } catch {
      // ignore
    }
  }
  return existing;
}

async function openMacNativePicker(mode = 'files') {
  if (process.platform !== 'darwin') {
    return { supported: false, paths: [] };
  }
  try {
    if (mode === 'folder') {
      const script = 'POSIX path of (choose folder with prompt "Select a folder with MP4 or MP3 karaoke files")';
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 120000 });
      const p = stdout.trim();
      return { supported: true, paths: p ? [p] : [] };
    } else {
      const script = [
        'set picked to choose file with prompt "Select MP4 or MP3 karaoke files" of type {"mp4", "mp3", "m4v", "m4a", "wav", "webm"} with multiple selections allowed',
        'set out to ""',
        'repeat with f in picked',
        '  set out to out & (POSIX path of f) & linefeed',
        'end repeat',
        'return out',
      ].join('\n');
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 120000 });
      const paths = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return { supported: true, paths };
    }
  } catch (err) {
    if (String(err.stderr || err.message).includes('-128')) {
      return { supported: true, cancelled: true, paths: [] };
    }
    return { supported: false, error: err.message, paths: [] };
  }
}

async function resolveDefaultKaraokeFolder(customDir = null) {
  if (customDir) {
    const resolved = path.resolve(customDir);
    await fsp.mkdir(resolved, { recursive: true });
    return resolved;
  }
  const desktopBase = path.join(os.homedir(), 'Desktop');
  const preferred = path.join(desktopBase, 'StageBox Karaoke');
  try {
    await fsp.mkdir(preferred, { recursive: true });
    return preferred;
  } catch {
    const fallback = path.join(os.homedir(), 'Music', 'StageBox Karaoke');
    await fsp.mkdir(fallback, { recursive: true });
    return fallback;
  }
}

export async function createKaraokeServer({
  dataDir = path.join(__dirname, 'data'),
  defaultFolderDir = null,
  batchDelayMinMs = 3000,
  batchDelayMaxMs = 6000,
  maxConsecutiveFailures = 3,
  lyricsLookupFn = lookupLyricsFromLrclib,
} = {}) {
  const store = new KaraokeStore(dataDir);
  await store.init();
  const autoLyricsMisses = new Set();
  const guestYoutubeSearchHits = new Map(); // ip -> number[] timestamps

  // Auto-create & link the Desktop Karaoke Folder for every user!
  const defaultFolderPath = await resolveDefaultKaraokeFolder(defaultFolderDir);
  const initialDesktopTracks = await scanDirectory(defaultFolderPath);
  store.addFolder(defaultFolderPath, initialDesktopTracks, { isDefault: true });
  await store.save();

  // Real-time SSE clients: Set<{ res, role, isLocal }>
  const sseClients = new Set();

  function broadcastDownloads(jobs) {
    for (const client of sseClients) {
      sendSseEvent(client, 'downloads', jobs);
    }
  }

  function broadcastDownloadBatches(batches) {
    for (const client of sseClients) {
      if (client.isLocal) sendSseEvent(client, 'download-batches', batches);
    }
  }

  function broadcastYoutubeAuth(auth) {
    for (const client of sseClients) {
      if (client.isLocal) sendSseEvent(client, 'youtube-auth', auth);
    }
  }

  const downloader = new YoutubeDownloader({
    binDir: path.join(store.dataDir, 'bin'),
    onUpdate: (jobs) => broadcastDownloads(jobs),
    onBatchUpdate: (batches) => broadcastDownloadBatches(batches),
    onAuthUpdate: (auth) => broadcastYoutubeAuth(auth),
    batchDelayMinMs,
    batchDelayMaxMs,
    maxConsecutiveFailures,
  });

  async function completeYoutubeDownload(filePath, finishedJob) {
    const track = await inspectMediaFile(filePath, defaultFolderPath).catch(() => null);
    if (!track) return null;
    const tracks = await scanDirectory(defaultFolderPath);
    store.addFolder(defaultFolderPath, tracks, { isDefault: true });
    if (finishedJob.autoQueue) {
      store.addToQueue({ trackId: track.id, singer: finishedJob.singer || '', playNext: false });
      if (store.state.settings.fairPlayRotation) store.rotateQueueFairPlay(livePlayback.singer || '');
    }
    await store.save();
    broadcastState();
    downloader.findFfmpeg().then(async (ff) => {
      if (!ff) return;
      const loud = await analyzeTrackLoudness(filePath, ff);
      if (loud) {
        store.updateTrackLoudness(track.id, loud);
        await store.save();
        broadcastState();
      }
    }).catch(() => {});
    if (finishedJob.autoQueue) broadcastCommand({ action: 'startIfIdle', payload: null, at: Date.now() });
    return track;
  }

  await downloader.initBatches({ targetDir: defaultFolderPath, onComplete: completeYoutubeDownload });

  // Live filesystem watcher for Desktop/StageBox Karaoke & all linked folders
  const folderWatcher = new FolderWatcher({
    onFolderChanged: async (changedPath) => {
      try {
        const st = await fsp.stat(changedPath).catch(() => null);
        if (!st || !st.isDirectory()) return;
        const isDef = path.resolve(changedPath) === path.resolve(defaultFolderPath);
        const tracks = await scanDirectory(changedPath);
        store.addFolder(changedPath, tracks, { isDefault: isDef });
        await store.save();
        broadcastState();
      } catch {
        // ignore transient read errors while files finish writing
      }
    },
  });
  folderWatcher.syncFolders(store.state.folders.map((f) => f.path));
  // Latest live playback status reported by Host Mac
  let livePlayback = {
    playing: false,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    volume: store.state.settings.volume ?? 0.9,
    muted: false,
    vocalCut: 0,
    semitones: 0,
    singer: '',
    track: null,
    lyricLines: [],
    activeLyricIndex: -1,
    countdown: null,
    updatedAt: Date.now(),
  };

  function getPresenceSummary() {
    let hosts = 0;
    let tvs = 0;
    let remotes = 0;
    for (const c of sseClients) {
      if (c.role === 'host') hosts++;
      else if (c.role === 'tv') tvs++;
      else if (c.role === 'remote') remotes++;
    }
    return { hosts, tvs, remotes };
  }

  function sendSseEvent(client, event, payload) {
    try {
      client.res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }

  function broadcastState() {
    const publicState = {
      ...store.getPublicState({ includePin: false }),
      defaultFolder: {
        path: defaultFolderPath,
        name: path.basename(defaultFolderPath),
      },
    };
    const hostState = {
      ...store.getPublicState({ includePin: true }),
      defaultFolder: {
        path: defaultFolderPath,
        name: path.basename(defaultFolderPath),
      },
    };
    for (const client of sseClients) {
      sendSseEvent(client, 'state', client.isLocal ? hostState : publicState);
    }
  }

  function broadcastPlayback() {
    for (const client of sseClients) {
      if (client.role !== 'host') {
        sendSseEvent(client, 'playback', livePlayback);
      }
    }
  }

  function broadcastPresence() {
    const summary = getPresenceSummary();
    for (const client of sseClients) {
      sendSseEvent(client, 'presence', summary);
    }
  }

  function broadcastCommand(cmd) {
    for (const client of sseClients) {
      if (client.role === 'host') {
        sendSseEvent(client, 'command', cmd);
      }
    }
  }

  const ALLOWED_REACTIONS = new Set(['👏', '🔥', '❤️', '🎤', '🎉', '⭐', '🙌', '💃']);
  const reactionCooldowns = new Map(); // ip -> lastTimestamp

  // Live TV Announcement Banner & Live Playlist/Songbook QR Overlay
  let tvAnnouncement = null;
  let tvQrOverlay = null;

  function getActiveAnnouncement() {
    if (!tvAnnouncement) return null;
    if (tvAnnouncement.expiresAt && Date.now() >= tvAnnouncement.expiresAt) {
      tvAnnouncement = null;
      return null;
    }
    return tvAnnouncement;
  }

  function broadcastAnnouncement() {
    const active = getActiveAnnouncement();
    for (const client of sseClients) {
      sendSseEvent(client, 'announcement', active);
    }
  }

  function broadcastTvQrOverlay() {
    for (const client of sseClients) {
      sendSseEvent(client, 'tv-qr', tvQrOverlay);
    }
  }

  function buildGuestQrPayload({ playlistId = null } = {}) {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT) || 3456;
    const ips = getLocalLanIps();
    const primaryIp = ips[0] || '127.0.0.1';
    if (playlistId) {
      const pl = store.state.playlists.find((p) => p.id === playlistId);
      if (!pl) return null;
      const url = `http://${primaryIp}:${port}/remote?view=1&playlist=${encodeURIComponent(pl.id)}`;
      let qrSvg = '';
      try {
        qrSvg = generateQrSvg(url);
      } catch {
        // ignore
      }
      return {
        active: true,
        mode: 'playlist',
        playlistId: pl.id,
        title: pl.name,
        subtitle: `Scan to pick songs from "${pl.name}"`,
        songCount: pl.items.length,
        url,
        qrSvg,
        updatedAt: Date.now(),
      };
    }
    const url = `http://${primaryIp}:${port}/remote?view=1`;
    let qrSvg = '';
    try {
      qrSvg = generateQrSvg(url);
    } catch {
      // ignore
    }
    return {
      active: true,
      mode: 'songbook',
      playlistId: null,
      title: store.state.settings.partyTitle || 'Full Karaoke Songbook',
      subtitle: 'Scan to browse all songs & send requests',
      songCount: Object.keys(store.state.tracks).length,
      url,
      qrSvg,
      updatedAt: Date.now(),
    };
  }

  function broadcastReaction(reaction) {
    for (const client of sseClients) {
      sendSseEvent(client, 'reaction', reaction);
    }
  }

  // Rate-limiting for wrong remote PIN attempts (5 failures -> 30s lockout per IP)
  const pinFailures = new Map(); // ip -> { count, lockedUntil }
  const MAX_PIN_ATTEMPTS = 5;
  const PIN_LOCKOUT_MS = 30_000;

  function getClientIp(req) {
    return req.socket?.remoteAddress || 'unknown';
  }

  function checkPinRateLimit(req, res) {
    const ip = getClientIp(req);
    const rec = pinFailures.get(ip);
    if (rec && rec.lockedUntil > Date.now()) {
      const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
      sendJson(res, 429, {
        error: `Too many wrong PIN attempts. Try again in ${waitSec}s.`,
        lockedUntil: rec.lockedUntil,
        retryAfterSeconds: waitSec,
        pinRequired: true,
      });
      return false;
    }
    return true;
  }

  function recordPinFailure(req) {
    const ip = getClientIp(req);
    const now = Date.now();
    const rec = pinFailures.get(ip) || { count: 0, lockedUntil: 0 };
    if (rec.lockedUntil <= now && rec.count >= MAX_PIN_ATTEMPTS) {
      rec.count = 0;
    }
    rec.count += 1;
    if (rec.count >= MAX_PIN_ATTEMPTS) {
      rec.lockedUntil = now + PIN_LOCKOUT_MS;
    }
    pinFailures.set(ip, rec);
    return rec;
  }

  function clearPinFailures(req) {
    pinFailures.delete(getClientIp(req));
  }

  function checkRemoteAuthorized(req, res) {
    if (isLocalhostRequest(req)) return true;
    const pin = store.state.settings.remotePin;
    if (!pin) return true;
    if (!checkPinRateLimit(req, res)) return false;
    const supplied = String(req.headers['x-remote-pin'] || '').trim();
    if (supplied === pin) {
      clearPinFailures(req);
      return true;
    }
    if (supplied) {
      const rec = recordPinFailure(req);
      if (rec.lockedUntil > Date.now()) {
        const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
        sendJson(res, 429, {
          error: `Too many wrong PIN attempts. Locked for ${waitSec}s.`,
          retryAfterSeconds: waitSec,
          pinRequired: true,
        });
        return false;
      }
    }
    sendJson(res, 401, { error: 'Host PIN required to control playback or edit lists', pinRequired: true });
    return false;
  }

  // Keep SSE connections alive through Wi-Fi NATs/proxies
  const heartbeatInterval = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25000);
  heartbeatInterval.unref?.();

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host || '127.0.0.1:3456';
      const url = new URL(req.url, `http://${hostHeader}`);
      const pathname = decodeURIComponent(url.pathname);
      const localClient = isLocalhostRequest(req);

      // --- HEALTH & NETWORK DISCOVERY ---
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          platform: process.platform,
          nativePicker: process.platform === 'darwin',
          presence: getPresenceSummary(),
        });
      }

      if (pathname === '/api/show-check' && req.method === 'GET') {
        if (!localClient) return sendJson(res, 403, { error: 'Show check is host-only' });
        const missing = [];
        for (const item of store.state.queue) {
          const track = store.state.tracks[item.trackId];
          const exists =
            Boolean(track?.isYoutubeStream) ||
            (track?.path && await fsp.stat(track.path).then((st) => st.isFile()).catch(() => false));
          if (!exists) {
            missing.push({ queueId: item.queueId, trackId: item.trackId, title: track?.title || 'Unknown song', singer: item.singer || '' });
          }
        }
        return sendJson(res, 200, {
          queueCount: store.state.queue.length,
          missing,
          linkedFolders: store.state.folders.length,
          remotePinSet: Boolean(store.state.settings.remotePin),
          remoteDownloadsAllowed: store.state.settings.allowRemoteDownloads !== false,
          lanAddresses: getLocalLanIps(),
        });
      }

      if (pathname === '/api/network' && req.method === 'GET') {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT) || 3456;
        const ips = getLocalLanIps();
        const primaryIp = ips[0] || '127.0.0.1';
        const remoteUrl = `http://${primaryIp}:${port}/remote`;
        const viewUrl = `http://${primaryIp}:${port}/remote?view=1`;
        const stageUrl = `http://${primaryIp}:${port}/stage.html`;
        let qrSvg = '';
        let viewQrSvg = '';
        try {
          qrSvg = generateQrSvg(remoteUrl);
          viewQrSvg = generateQrSvg(viewUrl);
        } catch {
          // ignore QR errors on unusually long hostnames
        }
        return sendJson(res, 200, {
          port,
          ips,
          primaryIp,
          remoteUrl,
          viewUrl,
          stageUrl,
          qrSvg,
          viewQrSvg,
          hasPin: Boolean(store.state.settings.remotePin),
          presence: getPresenceSummary(),
        });
      }

      // --- REAL-TIME SSE STREAM ---
      if (pathname === '/api/events' && req.method === 'GET') {
        const role = url.searchParams.get('role') || 'remote';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 2000\n\n');

        const client = { res, role, isLocal: localClient };
        sseClients.add(client);

        sendSseEvent(client, 'state', {
          ...store.getPublicState({ includePin: localClient }),
          defaultFolder: {
            path: defaultFolderPath,
            name: path.basename(defaultFolderPath),
          },
        });
        sendSseEvent(client, 'playback', livePlayback);
        sendSseEvent(client, 'announcement', getActiveAnnouncement());
        sendSseEvent(client, 'tv-qr', tvQrOverlay);
        sendSseEvent(client, 'downloads', downloader.getJobs());
        if (localClient) sendSseEvent(client, 'download-batches', downloader.getBatches());
        if (localClient) sendSseEvent(client, 'youtube-auth', downloader.getAuthStatus());
        broadcastPresence();

        req.on('close', () => {
          sseClients.delete(client);
          broadcastPresence();
        });
        return;
      }

      // --- CORE STATE ---
      if (pathname === '/api/state' && req.method === 'GET') {
        return sendJson(res, 200, {
          ...store.getPublicState({ includePin: localClient }),
          defaultFolder: {
            path: defaultFolderPath,
            name: path.basename(defaultFolderPath),
          },
          downloads: downloader.getJobs(),
          playback: livePlayback,
          tvAnnouncement: getActiveAnnouncement(),
          tvQrOverlay,
          presence: getPresenceSummary(),
          platform: process.platform,
          nativePicker: process.platform === 'darwin',
          isLocalHost: localClient,
        });
      }

      // --- OPEN DEFAULT DESKTOP FOLDER IN FINDER / EXPLORER ---
      if (pathname === '/api/folder/open-default' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Local host only' });
        try {
          if (process.platform === 'darwin') {
            await execFileAsync('open', [defaultFolderPath]);
          } else if (process.platform === 'win32') {
            await execFileAsync('explorer', [defaultFolderPath]);
          } else {
            await execFileAsync('xdg-open', [defaultFolderPath]);
          }
          return sendJson(res, 200, { ok: true, path: defaultFolderPath });
        } catch (err) {
          return sendJson(res, 500, { error: err.message });
        }
      }

      // --- YOUTUBE DOWNLOADER, DIRECT STREAMING & IN-APP SEARCH ---
      if (pathname === '/api/youtube/search' && req.method === 'GET') {
        const guestYoutubeAllowed =
          store.state.settings.allowGuestRequests !== false &&
          store.state.settings.allowGuestYoutubeRequests !== false;
        const allowViaGuest = !localClient && url.searchParams.get('guest') === '1' && guestYoutubeAllowed;
        if (!allowViaGuest && !checkRemoteAuthorized(req, res)) return;
        if (allowViaGuest) {
          const ip = getClientIp(req);
          const now = Date.now();
          const recent = (guestYoutubeSearchHits.get(ip) || []).filter((ts) => now - ts < 60_000);
          if (recent.length >= 15) {
            return sendJson(res, 429, { error: 'Too many searches — please wait a few seconds.' });
          }
          recent.push(now);
          guestYoutubeSearchHits.set(ip, recent);
        }
        const q = url.searchParams.get('q') || '';
        const limit = Math.max(1, Math.min(allowViaGuest ? 8 : 15, Number(url.searchParams.get('limit')) || 8));
        try {
          const results = await downloader.searchYoutube(q, limit);
          return sendJson(res, 200, { ok: true, query: q, results });
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'YouTube search failed' });
        }
      }

      if (pathname === '/api/youtube/stream-track' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        let videoId = String(body.videoId || '').trim();
        if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
          const valid = validateYoutubeUrl(body.url || '');
          if (!valid.ok) return sendJson(res, 400, { error: valid.error });
          videoId = valid.videoId;
        }
        let title = String(body.title || '').trim().slice(0, 200);
        let artist = String(body.artist || body.channel || '').trim().slice(0, 120);
        let thumbnail = String(body.thumbnail || '').trim();
        if (!title || !artist) {
          const meta = await downloader.fetchVideoMeta(videoId).catch(() => null);
          if (meta) {
            if (!title) title = meta.title;
            if (!artist) artist = meta.channel;
            if (!thumbnail) thumbnail = meta.thumbnail;
          }
        }
        const streamTrack = store.upsertYoutubeStreamTrack({
          videoId,
          title,
          artist,
          duration: body.duration,
          thumbnail,
        });
        const trackId = streamTrack.id;
        let queueItem = null;
        if (body.autoQueue || body.playNext) {
          queueItem = store.addToQueue({
            trackId,
            singer: body.singer || '',
            playNext: Boolean(body.playNext),
          });
          if (store.state.settings.fairPlayRotation && !body.playNext) {
            store.rotateQueueFairPlay(livePlayback.singer || '');
          }
        }
        await store.save();
        broadcastState();
        if (body.playNow) {
          broadcastCommand({
            action: 'playNow',
            payload: { trackId, singer: body.singer || '' },
            at: Date.now(),
          });
        } else if (body.autoQueue && body.autoStartIfIdle) {
          broadcastCommand({ action: 'startIfIdle', payload: null, at: Date.now() });
        }
        return sendJson(res, 200, {
          ok: true,
          track: store.state.tracks[trackId],
          queueItem,
          state: store.getPublicState({ includePin: localClient }),
        });
      }

      const ytResolveMatch = pathname.match(/^\/api\/youtube\/resolve\/([A-Za-z0-9_-]{6,20})$/);
      if (ytResolveMatch && req.method === 'GET') {
        const videoId = ytResolveMatch[1];
        const embedUrl = `https://www.youtube.com/embed/${videoId}?enablejsapi=1&autoplay=1&rel=0&playsinline=1&modestbranding=1&iv_load_policy=3`;
        const proxyUrl = `/api/youtube/stream/${videoId}`;
        if (url.searchParams.get('direct') === '1') {
          try {
            await downloader.resolveStreamUrl(videoId);
            return sendJson(res, 200, { ok: true, videoId, embedUrl, proxyUrl, directReady: true });
          } catch (err) {
            return sendJson(res, 200, {
              ok: true,
              videoId,
              embedUrl,
              proxyUrl,
              directReady: false,
              directError: err.message || 'Direct stream unavailable; use YouTube Embed Player.',
            });
          }
        }
        return sendJson(res, 200, { ok: true, videoId, embedUrl, proxyUrl });
      }

      const ytStreamMatch = pathname.match(/^\/api\/youtube\/stream\/([A-Za-z0-9_-]{6,20})$/);
      if (ytStreamMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const videoId = ytStreamMatch[1];
        try {
          const resolved = await downloader.resolveStreamUrl(videoId);
          return proxyRemoteMediaStream(req, res, resolved.url);
        } catch (err) {
          return sendJson(res, 502, {
            error: err.message || 'Could not proxy YouTube stream directly',
            useEmbed: true,
          });
        }
      }

      if (pathname === '/api/youtube/status' && req.method === 'GET') {
        const tools = await downloader.getToolStatus();
        const auth = localClient ? downloader.getAuthStatus() : { browserAuth: '', notice: '', signedIn: false };
        return sendJson(res, 200, {
          ...tools,
          defaultFolder: {
            path: defaultFolderPath,
            name: path.basename(defaultFolderPath),
          },
          jobs: downloader.getJobs(),
          batches: localClient ? downloader.getBatches() : [],
          browserAuth: auth.browserAuth,
          browserAuthNotice: auth.notice,
          signedIn: auth.signedIn,
        });
      }

      if (pathname === '/api/youtube/cookies' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'YouTube sign-in is available on the host computer only.' });
        const body = await readJsonBody(req);
        try {
          const result = await downloader.saveCookiesText(body.cookies || '');
          return sendJson(res, 200, { ok: true, ...result, ...downloader.getAuthStatus() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (pathname === '/api/youtube/cookies' && req.method === 'DELETE') {
        if (!localClient) return sendJson(res, 403, { error: 'YouTube sign-in is available on the host computer only.' });
        const result = await downloader.clearSavedCookies();
        return sendJson(res, 200, { ok: true, ...result, ...downloader.getAuthStatus() });
      }

      if (pathname === '/api/youtube/update-engine' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Engine updates are host-only.' });
        try {
          const updated = await downloader.updateYtDlp();
          return sendJson(res, 200, { ok: true, ...updated });
        } catch (err) {
          return sendJson(res, 500, { error: err.message || 'Could not update download engine.' });
        }
      }

      if (pathname === '/api/youtube/auth' && req.method === 'PUT') {
        if (!localClient) return sendJson(res, 403, { error: 'Browser sign-in is available on the host computer only.' });
        const body = await readJsonBody(req);
        try {
          const browserAuth = downloader.setBrowserAuth(body.browser);
          return sendJson(res, 200, { ok: true, browserAuth });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (pathname === '/api/youtube/clear-results' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Host computer only.' });
        try {
          const cleared = await downloader.clearResults();
          return sendJson(res, 200, { ok: true, ...cleared, jobs: downloader.getJobs(), batches: downloader.getBatches() });
        } catch (err) {
          return sendJson(res, 500, { error: err.message || 'Could not clear download results.' });
        }
      }

      if (pathname === '/api/youtube/collection' && req.method === 'GET') {
        if (!localClient) return sendJson(res, 403, { error: 'Playlist and channel downloads are available on the host computer only.' });
        try {
          const collection = await downloader.inspectCollection(url.searchParams.get('url'), url.searchParams.get('chunk') || 1);
          const savedIds = new Set();
          const savedKeys = new Set();
          const savedFileNames = await fsp.readdir(downloader.batchTargetDir).catch(() => []);
          for (const name of savedFileNames) {
            const match = name.match(/\[([A-Za-z0-9_-]{6,20})\]\.mp4$/i);
            if (match) {
              savedIds.add(match[1]);
              const key = songMatchKey({ title: path.parse(name).name });
              if (key) savedKeys.add(key);
            }
          }
          const libraryKeys = new Map();
          for (const track of Object.values(store.state.tracks)) {
            if (track.available === false || track.isYoutubeStream) continue;
            const id = track.youtubeId || String(track.fileName || '').match(/\[([A-Za-z0-9_-]{6,20})\]/)?.[1];
            if (id) savedIds.add(id);
            const key = songMatchKey(track);
            if (key && !libraryKeys.has(key)) libraryKeys.set(key, track.title);
          }
          const queuedIds = new Set(downloader.batches.flatMap((batch) => batch.items
            .filter((item) => item.status === 'pending' || item.status === 'downloading')
            .map((item) => item.id)));
          const queuedKeys = new Set(downloader.batches.flatMap((batch) => batch.items
            .filter((item) => item.status === 'pending' || item.status === 'downloading')
            .map((item) => songMatchKey({ title: item.title })).filter(Boolean)));
          collection.videos = collection.videos.map((video) => {
            const songKey = songMatchKey({ title: video.title });
            const existingMatch = savedIds.has(video.id) || (songKey && savedKeys.has(songKey)) ? { type: 'saved' }
              : queuedIds.has(video.id) || (songKey && queuedKeys.has(songKey)) ? { type: 'queued' }
                : songKey && libraryKeys.has(songKey) ? { type: 'library', title: libraryKeys.get(songKey) } : null;
            return { ...video, songKey, existingMatch };
          });
          return sendJson(res, 200, { ok: true, collection });
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'Could not load this playlist or channel.' });
        }
      }

      if (pathname === '/api/youtube/batch' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Playlist and channel downloads are available on the host computer only.' });
        const activeDownloads = downloader.getJobs().filter((job) =>
          job.status === 'preparing' || job.status === 'downloading' || job.status === 'processing');
        const batchRunning = downloader.getBatches().some((batch) => batch.status === 'running' || batch.status === 'stopping');
        if (activeDownloads.length && !batchRunning) return sendJson(res, 429, { error: 'Wait for active single-video downloads to finish before starting an import.' });
        const body = await readJsonBody(req);
        try {
          const batch = await downloader.startBatch({
            videos: body.videos,
            title: body.title,
            quality: body.quality,
            parallel: body.parallel,
          });
          return sendJson(res, 202, { ok: true, batch });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      const batchCancelMatch = pathname.match(/^\/api\/youtube\/batch\/(batch_[a-f0-9]+)\/cancel$/);
      if (batchCancelMatch && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Host computer only.' });
        const cancelled = await downloader.cancelBatch(batchCancelMatch[1]);
        return sendJson(res, cancelled ? 200 : 404, cancelled ? { ok: true } : { error: 'Active import not found.' });
      }

      const batchResumeMatch = pathname.match(/^\/api\/youtube\/batch\/(batch_[a-f0-9]+)\/(resume|retry)$/);
      if (batchResumeMatch && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Host computer only.' });
        const body = await readJsonBody(req);
        try {
          const batch = await downloader.resumeBatch(batchResumeMatch[1], batchResumeMatch[2] === 'retry' ? body.videoIds ?? [] : null);
          return sendJson(res, 202, { ok: true, batch });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      const batchRemoveMatch = pathname.match(/^\/api\/youtube\/batch\/(batch_[a-f0-9]+)$/);
      if (batchRemoveMatch && req.method === 'DELETE') {
        if (!localClient) return sendJson(res, 403, { error: 'Host computer only.' });
        const removed = await downloader.removeBatch(batchRemoveMatch[1]);
        return sendJson(res, removed ? 200 : 409, removed ? { ok: true, batches: downloader.getBatches() } : { error: 'Pause this import before removing it.' });
      }

      if (pathname === '/api/youtube/download' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        if (downloader.getBatches().some((batch) => batch.status === 'running' || batch.status === 'stopping')) {
          return sendJson(res, 429, { error: 'Pause the playlist or channel import before starting a separate download.' });
        }
        if (!localClient && store.state.settings.allowRemoteDownloads === false) {
          return sendJson(res, 403, { error: 'Host has disabled YouTube downloads from remote devices.' });
        }
        const activeDownloads = downloader
          .getJobs()
          .filter((j) => j.status === 'preparing' || j.status === 'downloading' || j.status === 'processing');
        if (activeDownloads.length >= 2) {
          return sendJson(res, 429, {
            error: '2 downloads are already running — wait a moment for one to finish.',
          });
        }
        const body = await readJsonBody(req);
        try {
          const job = downloader.startDownload({
            url: body.url,
            format: body.format === 'mp3' ? 'mp3' : 'mp4',
            quality: body.quality || '1080',
            targetDir: defaultFolderPath,
            autoQueue: Boolean(body.autoQueue),
            singer: body.singer || '',
            onComplete: completeYoutubeDownload,
          });
          return sendJson(res, 202, { ok: true, job, jobs: downloader.getJobs() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // --- PIN VERIFICATION FOR REMOTE DEVICES ---
      if (pathname === '/api/remote/verify-pin' && req.method === 'POST') {
        if (!localClient && !checkPinRateLimit(req, res)) return;
        const body = await readJsonBody(req);
        const pin = store.state.settings.remotePin;
        const ok = !pin || String(body.pin || '').trim() === pin;
        if (ok) {
          clearPinFailures(req);
          return sendJson(res, 200, { ok: true, hasPin: Boolean(pin) });
        }
        const rec = recordPinFailure(req);
        if (rec.lockedUntil > Date.now()) {
          const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
          return sendJson(res, 429, {
            ok: false,
            error: `Too many wrong PIN attempts. Try again in ${waitSec}s.`,
            retryAfterSeconds: waitSec,
            hasPin: Boolean(pin),
          });
        }
        return sendJson(res, 401, {
          ok: false,
          remainingAttempts: Math.max(0, MAX_PIN_ATTEMPTS - rec.count),
          hasPin: Boolean(pin),
        });
      }

      // --- HOST LIVE PLAYBACK HEARTBEAT & REMOTE COMMANDS ---
      if (pathname === '/api/playback/status' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Playback status is host-only' });
        const body = await readJsonBody(req);
        livePlayback = {
          ...livePlayback,
          ...body,
          updatedAt: Date.now(),
        };
        broadcastPlayback();
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/remote/command' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        if (!body || !body.action) {
          return sendJson(res, 400, { error: 'Command action is required' });
        }
        const cmd = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          action: String(body.action),
          payload: body.payload ?? null,
          at: Date.now(),
        };
        broadcastCommand(cmd);
        return sendJson(res, 200, {
          ok: true,
          deliveredToHosts: getPresenceSummary().hosts,
        });
      }

      // --- LIVE CROWD REACTIONS (Guests tap emoji on phone -> floats across TV!) ---
      if (pathname === '/api/reactions' && req.method === 'POST') {
        if (store.state.settings.tvShowReactions === false) {
          return sendJson(res, 403, { error: 'Live TV reactions are currently turned off by the host.' });
        }
        const ip = getClientIp(req);
        const now = Date.now();
        const lastAt = reactionCooldowns.get(ip) || 0;
        if (!localClient && now - lastAt < 350) {
          return sendJson(res, 429, { error: 'Slow down a bit!' });
        }
        reactionCooldowns.set(ip, now);

        const body = await readJsonBody(req);
        const emoji = String(body.emoji || '').trim();
        if (!ALLOWED_REACTIONS.has(emoji)) {
          return sendJson(res, 400, { error: 'Unsupported reaction emoji' });
        }
        const reaction = {
          id: `rx_${now}_${Math.random().toString(36).slice(2, 6)}`,
          emoji,
          sender: String(body.sender || '').trim().slice(0, 32),
          at: now,
        };
        broadcastReaction(reaction);
        return sendJson(res, 200, { ok: true, reaction });
      }

      // --- LOCAL FILESYSTEM & FOLDER LINKING (Host only) ---
      if (pathname === '/api/fs/browse' && req.method === 'GET') {
        if (!localClient) return sendJson(res, 403, { error: 'Filesystem browsing is local-host only' });
        const dirParam = url.searchParams.get('path') || os.homedir();
        try {
          const listing = await listDirectoryEntries(dirParam);
          const quickLocations = await getQuickLocations();
          return sendJson(res, 200, { ...listing, quickLocations });
        } catch (err) {
          return sendJson(res, 400, { error: `Cannot read folder: ${err.message}` });
        }
      }

      if (pathname === '/api/import/native' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Native picker is local-host only' });
        const body = await readJsonBody(req);
        const mode = body.mode === 'folder' ? 'folder' : 'files';
        const picked = await openMacNativePicker(mode);
        if (!picked.supported) {
          return sendJson(res, 400, { error: 'Native picker unavailable', ...picked });
        }
        if (picked.cancelled || picked.paths.length === 0) {
          return sendJson(res, 200, {
            cancelled: true,
            addedTracks: [],
            state: store.getPublicState({ includePin: true }),
          });
        }

        const addedTracks = [];
        if (mode === 'folder') {
          for (const folderPath of picked.paths) {
            const tracks = await scanDirectory(folderPath);
            store.addFolder(folderPath, tracks);
            addedTracks.push(...tracks);
          }
        } else {
          for (const filePath of picked.paths) {
            const info = await inspectMediaFile(filePath, null);
            if (info) {
              store.upsertTracks([info]);
              addedTracks.push(info);
            }
          }
        }
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          cancelled: false,
          addedCount: addedTracks.length,
          addedTracks,
          state: store.getPublicState({ includePin: true }),
        });
      }

      if (pathname === '/api/folders' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Linking folders is local-host only' });
        const body = await readJsonBody(req);
        if (!body.path) return sendJson(res, 400, { error: 'Folder path is required' });
        const resolved = path.resolve(body.path);
        const stat = await fsp.stat(resolved).catch(() => null);
        if (!stat || !stat.isDirectory()) {
          return sendJson(res, 400, { error: 'Path is not an accessible folder' });
        }
        const tracks = await scanDirectory(resolved);
        const isDef = resolved === path.resolve(defaultFolderPath);
        const result = store.addFolder(resolved, tracks, { isDefault: isDef });
        folderWatcher.syncFolders(store.state.folders.map((f) => f.path));
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ...result,
          tracks,
          state: store.getPublicState({ includePin: true }),
        });
      }

      if (pathname === '/api/folders/rescan' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        let totalTracks = 0;
        let newlyAdded = 0;
        for (const folder of [...store.state.folders]) {
          const stat = await fsp.stat(folder.path).catch(() => null);
          if (!stat || !stat.isDirectory()) continue;
          const tracks = await scanDirectory(folder.path);
          const { addedCount } = store.addFolder(folder.path, tracks);
          totalTracks += tracks.length;
          newlyAdded += addedCount;
        }
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          totalTracks,
          newlyAdded,
          state: store.getPublicState({ includePin: localClient }),
        });
      }

      if (pathname === '/api/folders' && req.method === 'DELETE') {
        if (!localClient) return sendJson(res, 403, { error: 'Unlinking folders is local-host only' });
        const body = await readJsonBody(req);
        if (!body.path) return sendJson(res, 400, { error: 'Folder path is required' });
        const removed = store.removeFolder(body.path);
        folderWatcher.syncFolders(store.state.folders.map((f) => f.path));
        await store.save();
        broadcastState();
        return sendJson(res, 200, { removed, state: store.getPublicState({ includePin: true }) });
      }

      if (pathname === '/api/import/paths' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Direct path import is local-host only' });
        const body = await readJsonBody(req);
        const paths = Array.isArray(body.paths) ? body.paths : [];
        const addedTracks = [];
        const seenIds = new Set();

        for (const fp of paths) {
          const resolved = path.resolve(String(fp || ''));
          const st = await fsp.stat(resolved).catch(() => null);
          if (!st) continue;

          if (st.isDirectory()) {
            const folderTracks = await scanDirectory(resolved);
            store.upsertTracks(folderTracks);
            for (const t of folderTracks) {
              if (!seenIds.has(t.id)) {
                seenIds.add(t.id);
                addedTracks.push(t);
              }
            }
          } else if (st.isFile()) {
            const info = await inspectMediaFile(resolved, null).catch(() => null);
            if (info) {
              store.upsertTracks([info]);
              if (!seenIds.has(info.id)) {
                seenIds.add(info.id);
                addedTracks.push(info);
              }
            }
          }
        }
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          addedCount: addedTracks.length,
          addedTracks,
          state: store.getPublicState({ includePin: true }),
        });
      }

      if (pathname === '/api/upload' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const rawName = decodeURIComponent(req.headers['x-file-name'] || 'track.mp4');
        const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\s()[\]&']/g, '_');
        const ext = path.extname(safeName).toLowerCase();
        if (!SUPPORTED_MEDIA_EXTS.has(ext)) {
          return sendJson(res, 400, { error: 'Unsupported media file format. Use MP4 or MP3.' });
        }
        const destPath = path.join(store.uploadsDir, safeName);
        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(destPath);
          req.pipe(out);
          out.on('finish', resolve);
          out.on('error', reject);
          req.on('error', reject);
        });
        const info = await inspectMediaFile(destPath, null);
        if (!info) return sendJson(res, 400, { error: 'Could not read uploaded media file' });
        store.upsertTracks([info]);
        await store.save();
        broadcastState();
        return sendJson(res, 200, { track: info, state: store.getPublicState({ includePin: localClient }) });
      }

      // --- TRACK LOUDNESS / VOLUME NORMALIZATION ---
      if (pathname === '/api/tracks/normalize-all' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const ffmpegBin = await downloader.findFfmpeg();
        if (!ffmpegBin) {
          return sendJson(res, 400, { error: 'ffmpeg is not installed yet — download one YouTube track or install ffmpeg first.' });
        }
        const pending = Object.values(store.state.tracks).filter(
          (t) => t.path && typeof t.normGain !== 'number'
        );
        let analyzed = 0;
        for (const tr of pending) {
          const loud = await analyzeTrackLoudness(tr.path, ffmpegBin);
          if (loud) {
            store.updateTrackLoudness(tr.id, loud);
            analyzed++;
          }
        }
        if (analyzed > 0) {
          await store.save();
          broadcastState();
        }
        return sendJson(res, 200, {
          ok: true,
          analyzed,
          totalTracks: Object.keys(store.state.tracks).length,
          state: store.getPublicState({ includePin: localClient }),
        });
      }

      const trackLoudMatch = pathname.match(/^\/api\/tracks\/([a-zA-Z0-9_-]+)\/analyze-loudness$/);
      if (trackLoudMatch && req.method === 'POST') {
        const trackId = trackLoudMatch[1];
        const track = store.state.tracks[trackId];
        if (!track) return sendJson(res, 404, { error: 'Track not found' });
        if (track.isYoutubeStream || !track.path) {
          return sendJson(res, 200, { ok: false, skipped: true, track });
        }
        if (typeof track.normGain === 'number') {
          return sendJson(res, 200, { ok: true, cached: true, track });
        }
        const ffmpegBin = await downloader.findFfmpeg();
        if (!ffmpegBin) {
          return sendJson(res, 200, { ok: false, ffmpegReady: false, track });
        }
        const loud = await analyzeTrackLoudness(track.path, ffmpegBin);
        if (loud) {
          store.updateTrackLoudness(trackId, loud);
          await store.save();
          broadcastState();
        }
        return sendJson(res, 200, { ok: Boolean(loud), track: store.state.tracks[trackId] });
      }

      // --- GUEST SONG REQUESTS (HOST APPROVAL — LOCAL & YOUTUBE STREAM) ---
      if (pathname === '/api/requests' && req.method === 'POST') {
        if (!localClient && store.state.settings.allowGuestRequests === false) {
          return sendJson(res, 403, { error: 'Guest song requests are currently turned off by the host.' });
        }
        const body = await readJsonBody(req);
        const isYoutubeReq = body.type === 'youtube' || (!body.trackId && (body.videoId || body.youtubeId));
        if (isYoutubeReq && !localClient && store.state.settings.allowGuestYoutubeRequests === false) {
          return sendJson(res, 403, { error: 'Guest YouTube requests are currently turned off by the host.' });
        }
        const added = store.addRequest({
          trackId: body.trackId,
          type: isYoutubeReq ? 'youtube' : 'local',
          videoId: body.videoId || body.youtubeId || '',
          title: body.title || '',
          artist: body.artist || body.channel || '',
          duration: body.duration ?? null,
          thumbnail: body.thumbnail || '',
          singer: body.singer || '',
        });
        if (added.error) return sendJson(res, 400, { error: added.error });
        await store.save();
        broadcastState();
        return sendJson(res, added.duplicate ? 200 : 201, {
          ok: true,
          ...added,
          requests: store.state.requests,
        });
      }

      const reqApproveMatch = pathname.match(/^\/api\/requests\/([a-zA-Z0-9_-]+)\/approve$/);
      if (reqApproveMatch && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const approved = store.approveRequest(reqApproveMatch[1], {
          playNext: Boolean(body.playNext),
          currentSinger: livePlayback.singer || '',
        });
        if (!approved) return sendJson(res, 404, { error: 'Song request not found' });
        await store.save();
        broadcastState();
        if (body.autoStartIfIdle !== false) {
          broadcastCommand({ action: 'startIfIdle', payload: null, at: Date.now() });
        }
        return sendJson(res, 200, {
          ok: true,
          ...approved,
          requests: store.state.requests,
          queue: store.state.queue,
        });
      }

      const reqItemMatch = pathname.match(/^\/api\/requests\/([a-zA-Z0-9_-]+)$/);
      if (reqItemMatch && req.method === 'DELETE') {
        if (!checkRemoteAuthorized(req, res)) return;
        const removed = store.removeRequest(reqItemMatch[1]);
        if (!removed) return sendJson(res, 404, { error: 'Song request not found' });
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, requests: store.state.requests });
      }

      // --- TV ANNOUNCEMENTS & LIVE PLAYLIST/SONGBOOK QR OVERLAY ---
      if (pathname === '/api/tv/announcement') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { ok: true, announcement: getActiveAnnouncement() });
        }
        if (req.method === 'POST') {
          if (!checkRemoteAuthorized(req, res)) return;
          const body = await readJsonBody(req);
          const text = String(body.text || '').trim().slice(0, 160);
          if (!text) return sendJson(res, 400, { error: 'Enter a message to display on the TV.' });
          const style = ['celebration', 'info', 'urgent'].includes(body.style) ? body.style : 'celebration';
          const rawSec = Number(body.durationSeconds);
          const durationSeconds = Number.isFinite(rawSec) ? Math.max(0, Math.min(300, Math.round(rawSec))) : 15;
          const now = Date.now();
          tvAnnouncement = {
            id: `ann_${now.toString(36)}`,
            text,
            style,
            durationSeconds,
            createdAt: now,
            expiresAt: durationSeconds > 0 ? now + durationSeconds * 1000 : null,
          };
          broadcastAnnouncement();
          return sendJson(res, 200, { ok: true, announcement: tvAnnouncement });
        }
        if (req.method === 'DELETE') {
          if (!checkRemoteAuthorized(req, res)) return;
          tvAnnouncement = null;
          broadcastAnnouncement();
          return sendJson(res, 200, { ok: true, announcement: null });
        }
      }

      if (pathname === '/api/tv/qr-overlay') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { ok: true, overlay: tvQrOverlay });
        }
        if (req.method === 'DELETE') {
          if (!checkRemoteAuthorized(req, res)) return;
          tvQrOverlay = null;
          broadcastTvQrOverlay();
          return sendJson(res, 200, { ok: true, overlay: null });
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          if (!checkRemoteAuthorized(req, res)) return;
          const body = await readJsonBody(req);
          if (body.active === false) {
            tvQrOverlay = null;
            broadcastTvQrOverlay();
            return sendJson(res, 200, { ok: true, overlay: null });
          }
          const playlistId = body.playlistId ? String(body.playlistId).trim() : null;
          const payload = buildGuestQrPayload({ playlistId });
          if (!payload) {
            return sendJson(res, 404, { error: 'Playlist not found' });
          }
          tvQrOverlay = payload;
          broadcastTvQrOverlay();
          return sendJson(res, 200, { ok: true, overlay: tvQrOverlay });
        }
      }

      const playlistQrMatch = pathname.match(/^\/api\/playlists\/([a-zA-Z0-9_-]+)\/qr$/);
      if (playlistQrMatch && req.method === 'GET') {
        if (!checkRemoteAuthorized(req, res)) return;
        const payload = buildGuestQrPayload({ playlistId: playlistQrMatch[1] });
        if (!payload) return sendJson(res, 404, { error: 'Playlist not found' });
        return sendJson(res, 200, {
          ok: true,
          ...payload,
          pinnedOnTv: Boolean(tvQrOverlay?.active && tvQrOverlay.playlistId === payload.playlistId),
        });
      }

      // --- LIBRARY TOOLS: DUPLICATE FINDER, TITLE CLEANUP & PRINTABLE SONGBOOK ---
      if (pathname === '/api/library/duplicates' && req.method === 'GET') {
        if (!localClient) return sendJson(res, 403, { error: 'Duplicate finder is host-only' });
        const groups = findDuplicateGroups(Object.values(store.state.tracks));
        const extraTrackCount = groups.reduce((acc, g) => acc + Math.max(0, g.tracks.length - 1), 0);
        return sendJson(res, 200, {
          ok: true,
          groupCount: groups.length,
          extraTrackCount,
          groups,
        });
      }

      if (pathname === '/api/library/duplicates/resolve' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Duplicate cleanup is host-only' });
        const body = await readJsonBody(req);
        const batch = Array.isArray(body.groups)
          ? body.groups
          : body.keepId
            ? [{ keepId: body.keepId, removeIds: body.removeIds || [] }]
            : [];
        if (batch.length === 0) {
          return sendJson(res, 400, { error: 'Provide at least one duplicate group to resolve.' });
        }

        const removedTracks = [];
        for (const entry of batch) {
          const resDup = store.resolveDuplicateGroup({
            keepId: String(entry.keepId || ''),
            removeIds: Array.isArray(entry.removeIds) ? entry.removeIds : [],
          });
          if (resDup.removedTracks?.length) {
            removedTracks.push(...resDup.removedTracks);
          }
        }

        let deletedFilesCount = 0;
        const removedPaths = [];
        const remainingPaths = new Set(
          Object.values(store.state.tracks)
            .map((t) => (t.path ? path.resolve(t.path) : ''))
            .filter(Boolean)
        );
        const linkedFolderRoots = store.state.folders.map((f) => path.resolve(f.path));

        for (const rem of removedTracks) {
          if (!rem.path) continue;
          const resolvedPath = path.resolve(rem.path);
          if (remainingPaths.has(resolvedPath)) continue;
          const insideLinked = linkedFolderRoots.some(
            (root) => resolvedPath === root || resolvedPath.startsWith(`${root}${path.sep}`)
          );
          if (!insideLinked) continue;
          removedPaths.push(resolvedPath);
          if (body.deleteFiles === true) {
            try {
              await fsp.unlink(resolvedPath);
              deletedFilesCount += 1;
            } catch {
              // File may already be in Trash or moved
            }
          }
        }

        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          removedCount: removedTracks.length,
          deletedFilesCount,
          removedPaths,
        });
      }

      if (pathname === '/api/library/title-cleanup/preview' && req.method === 'GET') {
        if (!localClient) return sendJson(res, 403, { error: 'Title cleanup is host-only' });
        const items = previewTitleCleanup(Object.values(store.state.tracks));
        return sendJson(res, 200, { ok: true, total: items.length, items });
      }

      if (pathname === '/api/library/title-cleanup/apply' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Title cleanup is host-only' });
        const body = await readJsonBody(req);
        const preview = previewTitleCleanup(Object.values(store.state.tracks));
        const selectedIds = Array.isArray(body.trackIds) ? new Set(body.trackIds.map(String)) : null;
        const updates = preview
          .filter((item) => !selectedIds || selectedIds.has(item.id))
          .map((item) => ({ id: item.id, title: item.newTitle, artist: item.newArtist }));
        const { updatedCount } = store.applyTitleCleanups(updates);
        if (updatedCount > 0) {
          await store.save();
          broadcastState();
        }
        return sendJson(res, 200, { ok: true, updatedCount });
      }

      if (pathname === '/api/songbook' && req.method === 'GET') {
        const sort = url.searchParams.get('sort') || 'artist';
        const format = url.searchParams.get('format') || 'all';
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT) || 3456;
        const ips = getLocalLanIps();
        const primaryIp = ips[0] || '127.0.0.1';
        const viewUrl = `http://${primaryIp}:${port}/remote?view=1`;
        let qrSvg = '';
        try {
          qrSvg = generateQrSvg(viewUrl);
        } catch {
          // ignore QR errors
        }
        const songbook = buildSongbookData(Object.values(store.state.tracks), {
          sort,
          format,
          partyTitle: store.state.settings.partyTitle || '',
          viewUrl,
          qrSvg,
        });
        return sendJson(res, 200, { ok: true, ...songbook });
      }

      // --- PER-SONG AUDIO SETTINGS (KEY, TEMPO, VOCAL CUT) ---
      const audioPrefsMatch = pathname.match(/^\/api\/tracks\/([a-zA-Z0-9_-]+)\/audio-prefs$/);
      if (audioPrefsMatch && req.method === 'PUT') {
        if (!checkRemoteAuthorized(req, res)) return;
        const trackId = audioPrefsMatch[1];
        const body = await readJsonBody(req);
        const prefs = store.setTrackAudioPrefs(trackId, {
          semitones: body.semitones,
          tempo: body.tempo,
          vocalCut: body.vocalCut,
        });
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, trackId, prefs });
      }

      // --- TRACKS ---
      const trackMatch = pathname.match(/^\/api\/tracks\/([a-zA-Z0-9_-]+)$/);
      if (trackMatch) {
        const trackId = trackMatch[1];
        if (req.method === 'PATCH') {
          if (!checkRemoteAuthorized(req, res)) return;
          const body = await readJsonBody(req);
          if (typeof body.duration === 'number') {
            store.updateTrackDuration(trackId, body.duration);
          }
          if (typeof body.title === 'string' && store.state.tracks[trackId]) {
            store.state.tracks[trackId].title = body.title.trim().slice(0, 200);
            store.state.tracks[trackId].titleEdited = true;
          }
          if (typeof body.artist === 'string' && store.state.tracks[trackId]) {
            store.state.tracks[trackId].artist = body.artist.trim().slice(0, 120);
            store.state.tracks[trackId].titleEdited = true;
          }
          if (typeof body.favorite === 'boolean' && store.state.tracks[trackId]) {
            store.state.tracks[trackId].favorite = body.favorite;
          }
          if (('tags' in body) && store.state.tracks[trackId]) {
            store.state.tracks[trackId].tags = store.sanitizeTags(body.tags);
          }
          if (body.audioPrefs && typeof body.audioPrefs === 'object') {
            store.setTrackAudioPrefs(trackId, body.audioPrefs);
          }
          await store.save();
          broadcastState();
          return sendJson(res, 200, { track: store.state.tracks[trackId] || null });
        }
        if (req.method === 'DELETE') {
          if (!checkRemoteAuthorized(req, res)) return;
          const removed = store.removeTrack(trackId);
          await store.save();
          broadcastState();
          return sendJson(res, 200, { removed, state: store.getPublicState({ includePin: localClient }) });
        }
      }

      // --- MEDIA & COVER STREAMING ---
      const relinkMatch = pathname.match(/^\/api\/tracks\/([a-zA-Z0-9_-]+)\/relink$/);
      if (relinkMatch && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Relinking songs is host-only' });
        if (!store.state.tracks[relinkMatch[1]]) return sendJson(res, 404, { error: 'Song not found' });
        const body = await readJsonBody(req);
        const replacement = await inspectMediaFile(String(body.path || ''), null).catch(() => null);
        if (!replacement) return sendJson(res, 400, { error: 'Choose an existing MP4 or MP3 file' });
        const track = store.relinkTrack(relinkMatch[1], replacement);
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, track, state: store.getPublicState({ includePin: true }) });
      }

      const mediaMatch = pathname.match(/^\/api\/media\/([a-zA-Z0-9_-]+)$/);
      if (mediaMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const track = store.state.tracks[mediaMatch[1]];
        if (!track) {
          res.writeHead(404);
          res.end('Track not found');
          return;
        }
        return await streamMediaFile(req, res, track.path);
      }

      const coverMatch = pathname.match(/^\/api\/cover\/([a-zA-Z0-9_-]+)$/);
      if (coverMatch && req.method === 'GET') {
        const track = store.state.tracks[coverMatch[1]];
        if (!track || !track.hasCover) {
          res.writeHead(404);
          res.end();
          return;
        }
        const meta = await readMp3Metadata(track.path, true);
        if (!meta?.coverBuffer) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': meta.coverMime || 'image/jpeg',
          'Content-Length': meta.coverBuffer.length,
          'Cache-Control': 'public, max-age=86400',
        });
        res.end(meta.coverBuffer);
        return;
      }

      // --- MP4 VIDEO THUMBNAILS (cached JPEG generated via bundled ffmpeg) ---
      const thumbMatch = pathname.match(/^\/api\/thumb\/([a-zA-Z0-9_-]+)$/);
      if (thumbMatch && req.method === 'GET') {
        const track = store.state.tracks[thumbMatch[1]];
        if (!track || track.mediaType !== 'video' || !track.path) {
          res.writeHead(404);
          res.end();
          return;
        }
        const thumbsDir = path.join(store.dataDir, 'thumbs');
        const ffmpegBin = await downloader.findFfmpeg();
        const thumbPath = await ensureVideoThumbnail(track.id, track.path, thumbsDir, ffmpegBin);
        if (!thumbPath) {
          res.writeHead(404);
          res.end();
          return;
        }
        const st = await fsp.stat(thumbPath).catch(() => null);
        if (!st) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': st.size,
          'Cache-Control': 'public, max-age=86400',
        });
        fs.createReadStream(thumbPath).pipe(res);
        return;
      }

      // --- BACKUP & RESTORE (Playlists, Favorites/Tags, Lyrics & Settings) ---
      if (pathname === '/api/backup' && req.method === 'GET') {
        if (!localClient) return sendJson(res, 403, { error: 'Backup export is host-only' });
        return sendJson(res, 200, store.exportBackup());
      }

      if (pathname === '/api/restore' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'Backup restore is host-only' });
        const body = await readJsonBody(req);
        try {
          store.importBackup(body);
          await store.save();
          broadcastState();
          return sendJson(res, 200, {
            ok: true,
            state: store.getPublicState({ includePin: true }),
          });
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'Invalid backup file' });
        }
      }

      // --- AUTOMATIC LYRICS LOOKUP (LRCLIB) ---
      const lyricsLookupMatch = pathname.match(/^\/api\/lyrics\/([a-zA-Z0-9_-]+)\/lookup$/);
      if (lyricsLookupMatch && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const trackId = lyricsLookupMatch[1];
        const track = store.state.tracks[trackId];
        const body = await readJsonBody(req);
        const title = String(body.title || track?.title || '').trim();
        const artist = String(body.artist || track?.artist || '').trim();
        const duration = Number.isFinite(Number(body.duration)) ? Number(body.duration) : track?.duration ?? null;
        if (!title) {
          return sendJson(res, 400, { error: 'Track title is required to search lyrics.' });
        }
        try {
          const result = await lyricsLookupFn({ title, artist, duration });
          if (result?.found && result.text) {
            autoLyricsMisses.delete(trackId);
            if (body.save !== false && track) {
              store.setCustomLyrics(trackId, result.text, result.format || 'lrc');
              await store.save();
              broadcastState();
            }
            return sendJson(res, 200, { ok: true, ...result });
          }
          return sendJson(res, 200, { ok: true, found: false, reason: result?.reason || 'not-found' });
        } catch (err) {
          return sendJson(res, 502, { error: err.message || 'Lyrics lookup failed' });
        }
      }

      // --- LYRICS ---
      const lyricsMatch = pathname.match(/^\/api\/lyrics\/([a-zA-Z0-9_-]+)$/);
      if (lyricsMatch) {
        const trackId = lyricsMatch[1];
        const track = store.state.tracks[trackId];
        if (req.method === 'GET') {
          const custom = store.state.customLyrics[trackId];
          if (custom?.text) {
            return sendJson(res, 200, {
              source: 'custom',
              format: custom.format || 'auto',
              text: custom.text,
            });
          }
          if (track?.lyricPath) {
            try {
              const text = await fsp.readFile(track.lyricPath, 'utf8');
              return sendJson(res, 200, {
                source: 'sidecar',
                format: track.lyricFormat || 'lrc',
                text,
              });
            } catch {
              // fall through
            }
          }
          if (track && track.path && path.extname(track.path).toLowerCase() === '.mp3') {
            const id3 = await readMp3Metadata(track.path, false);
            if (id3?.lyrics) {
              return sendJson(res, 200, {
                source: 'embedded',
                format: 'auto',
                text: id3.lyrics,
              });
            }
          }
          const wantAuto = url.searchParams.get('auto') === '1';
          if (
            wantAuto &&
            track &&
            track.mediaType === 'audio' &&
            store.state.settings.autoLyricsLookup !== false &&
            !autoLyricsMisses.has(trackId)
          ) {
            try {
              const found = await lyricsLookupFn({
                title: track.title,
                artist: track.artist,
                duration: track.duration,
              });
              if (found?.found && found.text) {
                store.setCustomLyrics(trackId, found.text, found.format || 'lrc');
                await store.save();
                broadcastState();
                return sendJson(res, 200, {
                  source: 'lrclib',
                  synced: Boolean(found.synced),
                  format: found.format || 'lrc',
                  text: found.text,
                  matchedTitle: found.matchedTitle || '',
                  matchedArtist: found.matchedArtist || '',
                });
              }
              autoLyricsMisses.add(trackId);
            } catch {
              // ignore transient network lookup error
            }
          }
          return sendJson(res, 200, { source: null, format: null, text: '' });
        }
        if (req.method === 'PUT') {
          if (!checkRemoteAuthorized(req, res)) return;
          const body = await readJsonBody(req);
          store.setCustomLyrics(trackId, body.text || '', body.format || 'auto');
          autoLyricsMisses.delete(trackId);
          await store.save();
          broadcastState();
          return sendJson(res, 200, { ok: true });
        }
      }

      // --- QUEUE ENDPOINTS (Atomic + Real-time SSE Broadcast) ---
      if (pathname === '/api/queue' && req.method === 'PUT') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        store.setQueue(body.queue || []);
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, queue: store.state.queue });
      }

      if (pathname === '/api/queue' && req.method === 'DELETE') {
        if (!checkRemoteAuthorized(req, res)) return;
        store.clearQueue();
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, queue: store.state.queue });
      }

      if (pathname === '/api/queue/add' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const item = store.addToQueue({
          trackId: body.trackId,
          singer: body.singer || '',
          playNext: Boolean(body.playNext),
        });
        if (!item) return sendJson(res, 404, { error: 'Track not found in library' });
        if (store.state.settings.fairPlayRotation && !body.playNext) {
          store.rotateQueueFairPlay(livePlayback.singer || '');
        }
        await store.save();
        broadcastState();
        if (body.autoStartIfIdle) {
          broadcastCommand({ action: 'startIfIdle', payload: null, at: Date.now() });
        }
        return sendJson(res, 200, { ok: true, item, queue: store.state.queue });
      }

      if (pathname === '/api/queue/reorder' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        store.reorderQueue(Number(body.fromIndex), Number(body.toIndex));
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, queue: store.state.queue });
      }

      if (pathname === '/api/queue/shuffle' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        store.shuffleQueue();
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, queue: store.state.queue });
      }

      if (pathname === '/api/queue/rotate' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const curSinger =
          typeof body.currentSinger === 'string'
            ? body.currentSinger
            : livePlayback.singer || '';
        const resRot = store.rotateQueueFairPlay(curSinger);
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          queue: store.state.queue,
          singerOrder: resRot.singerOrder,
          changed: resRot.changed,
        });
      }

      const queueItemMatch = pathname.match(/^\/api\/queue\/([a-zA-Z0-9_-]+)$/);
      if (queueItemMatch) {
        const qid = queueItemMatch[1];
        if (req.method === 'PATCH') {
          if (!checkRemoteAuthorized(req, res)) return;
          const body = await readJsonBody(req);
          const updated = store.updateQueueItem(qid, { singer: body.singer });
          if (!updated) return sendJson(res, 404, { error: 'Queue item not found' });
          await store.save();
          broadcastState();
          return sendJson(res, 200, { ok: true, item: updated, queue: store.state.queue });
        }
        if (req.method === 'DELETE') {
          if (!checkRemoteAuthorized(req, res)) return;
          store.removeQueueItem(qid);
          await store.save();
          broadcastState();
          return sendJson(res, 200, { ok: true, queue: store.state.queue });
        }
      }

      // --- PLAYLISTS ENDPOINTS ---
      if (pathname === '/api/playlists' && req.method === 'GET') {
        return sendJson(res, 200, { playlists: store.state.playlists });
      }

      if (pathname === '/api/playlists' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const playlist = store.createPlaylist({
          name: body.name,
          items: body.items || [],
        });
        await store.save();
        broadcastState();
        return sendJson(res, 201, { ok: true, playlist, playlists: store.state.playlists });
      }

      const playlistMatch = pathname.match(/^\/api\/playlists\/([a-zA-Z0-9_-]+)$/);
      if (playlistMatch) {
        const pid = playlistMatch[1];
        if (req.method === 'PATCH') {
          if (!checkRemoteAuthorized(req, res)) return;
          const body = await readJsonBody(req);
          const updated = store.updatePlaylist(pid, { name: body.name, items: body.items });
          if (!updated) return sendJson(res, 404, { error: 'Playlist not found' });
          await store.save();
          broadcastState();
          return sendJson(res, 200, { ok: true, playlist: updated, playlists: store.state.playlists });
        }
        if (req.method === 'DELETE') {
          if (!checkRemoteAuthorized(req, res)) return;
          const removed = store.deletePlaylist(pid);
          if (!removed) return sendJson(res, 404, { error: 'Playlist not found' });
          await store.save();
          broadcastState();
          return sendJson(res, 200, { ok: true, playlists: store.state.playlists });
        }
      }

      const playlistItemsMatch = pathname.match(/^\/api\/playlists\/([a-zA-Z0-9_-]+)\/items$/);
      if (playlistItemsMatch && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const added = store.addPlaylistItem(playlistItemsMatch[1], {
          trackId: body.trackId,
          singer: body.singer || '',
        });
        if (!added) return sendJson(res, 404, { error: 'Playlist or track not found' });
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, ...added, playlists: store.state.playlists });
      }

      const playlistLoadMatch = pathname.match(/^\/api\/playlists\/([a-zA-Z0-9_-]+)\/load$/);
      if (playlistLoadMatch && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const mode = body.mode === 'replace' ? 'replace' : 'append';
        const result = store.loadPlaylistIntoQueue(playlistLoadMatch[1], { mode });
        if (!result) return sendJson(res, 404, { error: 'Playlist not found' });
        await store.save();
        broadcastState();
        if (body.playNow) {
          broadcastCommand({ action: 'next', payload: null, at: Date.now() });
        } else if (body.autoStartIfIdle) {
          broadcastCommand({ action: 'startIfIdle', payload: null, at: Date.now() });
        }
        return sendJson(res, 200, {
          ok: true,
          ...result,
          queue: store.state.queue,
        });
      }

      // --- HISTORY & SETTINGS ---
      if (pathname === '/api/history' && req.method === 'POST') {
        if (!localClient) return sendJson(res, 403, { error: 'History is host-only' });
        const body = await readJsonBody(req);
        store.addHistory(body);
        await store.save();
        broadcastState();
        return sendJson(res, 200, { ok: true, history: store.state.history.slice(0, 50) });
      }

      if (pathname === '/api/settings' && req.method === 'PUT') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        // Only host localhost can change or clear the remote PIN
        if ('remotePin' in body && !localClient) {
          delete body.remotePin;
        }
        store.updateSettings(body);
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          settings: store.getPublicState({ includePin: localClient }).settings,
        });
      }

      // --- CUSTOM BACKGROUND MUSIC TRACKS (MP3 / MP4) ---
      if (pathname === '/api/bg-music/tracks' && req.method === 'POST') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.trackIds)
          ? body.trackIds
          : body.trackId
            ? [body.trackId]
            : [];
        const autoActivate = body.autoActivate !== false;
        const resBg = store.addBgMusicTracks(ids, { autoActivate });
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          ...resBg,
          settings: store.getPublicState({ includePin: localClient }).settings,
        });
      }

      if (pathname === '/api/bg-music/tracks' && req.method === 'PUT') {
        if (!checkRemoteAuthorized(req, res)) return;
        const body = await readJsonBody(req);
        const bgMusicTracks = store.setBgMusicTracks(body.trackIds || []);
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          bgMusicTracks,
          settings: store.getPublicState({ includePin: localClient }).settings,
        });
      }

      if (pathname === '/api/bg-music/tracks' && req.method === 'DELETE') {
        if (!checkRemoteAuthorized(req, res)) return;
        store.setBgMusicTracks([]);
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          bgMusicTracks: [],
          settings: store.getPublicState({ includePin: localClient }).settings,
        });
      }

      const bgTrackMatch = pathname.match(/^\/api\/bg-music\/tracks\/([a-zA-Z0-9_-]+)$/);
      if (bgTrackMatch && req.method === 'DELETE') {
        if (!checkRemoteAuthorized(req, res)) return;
        const bgMusicTracks = store.removeBgMusicTrack(bgTrackMatch[1]);
        await store.save();
        broadcastState();
        return sendJson(res, 200, {
          ok: true,
          bgMusicTracks,
          settings: store.getPublicState({ includePin: localClient }).settings,
        });
      }

      // --- STATIC FILES & FRIENDLY ROUTES ---
      if (req.method === 'GET' || req.method === 'HEAD') {
        let cleanRel;
        if (pathname === '/') cleanRel = 'index.html';
        else if (pathname === '/remote' || pathname === '/remote/') cleanRel = 'remote.html';
        else if (pathname === '/tv' || pathname === '/stage') cleanRel = 'stage.html';
        else if (pathname === '/songbook' || pathname === '/songbook/') cleanRel = 'songbook.html';
        else cleanRel = pathname.replace(/^\/+/, '');

        const fullPath = path.resolve(PUBLIC_DIR, cleanRel);
        if (!fullPath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        try {
          const st = await fsp.stat(fullPath);
          if (st.isFile()) {
            const ext = path.extname(fullPath).toLowerCase();
            res.writeHead(200, {
              'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
              'Content-Length': st.size,
              'Cache-Control': 'no-cache',
            });
            if (req.method === 'HEAD') {
              res.end();
              return;
            }
            fs.createReadStream(fullPath).pipe(res);
            return;
          }
        } catch {
          // 404 below
        }
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      console.error('Server error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: err.message || 'Internal server error' });
      }
    }
  });

  server.on('close', () => {
    clearInterval(heartbeatInterval);
    folderWatcher.closeAll();
    for (const c of sseClients) {
      try {
        c.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  });

  return { server, store, defaultFolderPath, downloader, folderWatcher };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const PORT = Number(process.env.PORT) || 3456;
  const HOST = process.env.HOST || '0.0.0.0';
  const { server } = await createKaraokeServer();
  server.listen(PORT, HOST, () => {
    const ips = getLocalLanIps();
    console.log(`\n🎤 StageBox Karaoke is running!`);
    console.log(`   Host Console : http://127.0.0.1:${PORT}`);
    console.log(`   HDMI TV Stage: http://127.0.0.1:${PORT}/tv`);
    if (ips.length > 0) {
      console.log(`   Remote (WiFi): http://${ips[0]}:${PORT}/remote`);
    }
    console.log(`   100% local • No subscriptions • MP4 & MP3 ready\n`);
  });
}
