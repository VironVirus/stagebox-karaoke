import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);
const MAX_COLLECTION_VIDEOS = 2000;
const BROWSER_AUTH_CHOICES = new Set(['', 'chrome', 'safari', 'firefox', 'edge', 'brave']);
const YOUTUBE_BOT_CHECK = /sign in to confirm you(?:['’]re| are) not a bot|confirm you(?:['’]re| are) not a bot/i;
const COOKIE_DATABASE_UNAVAILABLE = /could not find (?:chrome|safari|firefox|edge|brave) cookies database|operation not permitted[^\n]*(?:cookies|chrome)/i;

/**
 * Validates and normalizes a YouTube video URL (rejects non-YouTube URLs or shell tricks).
 */
export function validateYoutubeUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) return { ok: false, error: 'Please paste a YouTube link.' };
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, error: 'That does not look like a valid URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'URL must start with https:// or http://' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) {
    return { ok: false, error: 'Please enter a valid YouTube link (youtube.com or youtu.be).' };
  }
  // Extract single video URL cleanly so radio/mix query params don't download huge playlists
  if (host === 'youtu.be') {
    const vid = parsed.pathname.replace(/^\/+/, '').split('/')[0];
    if (!vid || !/^[A-Za-z0-9_-]{6,20}$/.test(vid)) {
      return { ok: false, error: 'Could not find a valid YouTube video ID in that link.' };
    }
    return { ok: true, url: `https://www.youtube.com/watch?v=${vid}`, videoId: vid };
  }
  if (parsed.pathname.startsWith('/shorts/')) {
    const vid = parsed.pathname.split('/')[2];
    if (vid && /^[A-Za-z0-9_-]{6,20}$/.test(vid)) {
      return { ok: true, url: `https://www.youtube.com/watch?v=${vid}`, videoId: vid };
    }
  }
  const vParam = parsed.searchParams.get('v');
  if (vParam && /^[A-Za-z0-9_-]{6,20}$/.test(vParam)) {
    return { ok: true, url: `https://www.youtube.com/watch?v=${vParam}`, videoId: vParam };
  }
  return { ok: false, error: 'Please paste a direct YouTube video link (e.g. youtube.com/watch?v=... or youtu.be/...).' };
}

/** Only explicit playlists and channel video tabs are accepted for batch imports. */
export function validateYoutubeCollectionUrl(raw) {
  const input = String(raw || '').trim();
  let parsed;
  try { parsed = new URL(input); } catch { return { ok: false, error: 'Paste a YouTube playlist or channel link.' }; }
  if (!['https:', 'http:'].includes(parsed.protocol) || !ALLOWED_YT_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: 'Paste a YouTube playlist or channel link.' };
  }
  const list = parsed.searchParams.get('list');
  if ((parsed.pathname === '/playlist' || parsed.pathname === '/watch') && list && /^[A-Za-z0-9_-]{10,100}$/.test(list)) {
    return { ok: true, kind: 'playlist', url: `https://www.youtube.com/playlist?list=${list}` };
  }
  const match = parsed.pathname.match(/^\/(?:(@[A-Za-z0-9._-]+)|(?:channel\/UC[A-Za-z0-9_-]{20,})|(?:c\/[A-Za-z0-9._-]+)|(?:user\/[A-Za-z0-9._-]+))(?:\/videos)?\/?$/);
  if (match) {
    const base = parsed.pathname.replace(/\/+$/, '').replace(/\/videos$/, '');
    return { ok: true, kind: 'channel', url: `https://www.youtube.com${base}/videos` };
  }
  return { ok: false, error: 'Use a playlist link or a channel link ending in /videos.' };
}

function downloadFileWithRedirects(url, destPath, onProgress = null, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    const go = (currentUrl, depth) => {
      if (depth > maxRedirects) return reject(new Error('Too many redirects downloading tool'));
      const req = https.get(
        currentUrl,
        { headers: { 'User-Agent': 'StageBox-Karaoke/1.0' } },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const nextUrl = new URL(res.headers.location, currentUrl).toString();
            return go(nextUrl, depth + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
          }
          const total = parseInt(res.headers['content-length'] || '0', 10);
          let received = 0;
          const tmpPath = `${destPath}.part`;
          const out = fs.createWriteStream(tmpPath);
          res.on('data', (chunk) => {
            received += chunk.length;
            if (total > 0 && onProgress) {
              onProgress(Math.min(100, Math.round((received / total) * 100)));
            }
          });
          res.pipe(out);
          out.on('finish', async () => {
            try {
              await fsp.rename(tmpPath, destPath);
              resolve(destPath);
            } catch (err) {
              reject(err);
            }
          });
          out.on('error', (err) => {
            fsp.unlink(tmpPath).catch(() => {});
            reject(err);
          });
        }
      );
      req.on('error', reject);
      req.setTimeout(60000, () => {
        req.destroy(new Error('Timed out downloading yt-dlp binary'));
      });
    };
    go(url, 0);
  });
}

async function isExecutable(filePath) {
  try {
    await fsp.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findInPath(cmd) {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(finder, [cmd], { timeout: 3000 });
    const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

export class YoutubeDownloader {
  constructor({
    binDir,
    onUpdate = null,
    onBatchUpdate = null,
    onAuthUpdate = null,
    batchDelayMinMs = 3000,
    batchDelayMaxMs = 6000,
    maxConsecutiveFailures = 3,
  }) {
    this.binDir = path.resolve(binDir);
    this.onUpdate = onUpdate;
    this.onBatchUpdate = onBatchUpdate;
    this.onAuthUpdate = onAuthUpdate;
    this.batchDelayMinMs = Math.max(0, Number(batchDelayMinMs) || 0);
    this.batchDelayMaxMs = Math.max(this.batchDelayMinMs, Number(batchDelayMaxMs) || 0);
    this.maxConsecutiveFailures = Math.max(1, Number(maxConsecutiveFailures) || 3);
    this.jobs = []; // latest 20 download jobs
    this.batches = [];
    this.batchStatePath = path.join(path.dirname(this.binDir), 'youtube-download-batches.json');
    this.cookiesFilePath = path.join(path.dirname(this.binDir), 'youtube-cookies.txt');
    this.ytdlpMetaPath = path.join(this.binDir, 'ytdlp-last-update.json');
    this.hasSavedCookies = fs.existsSync(this.cookiesFilePath);
    this._batchSaveChain = Promise.resolve();
    this.batchTargetDir = null;
    this.batchOnComplete = null;
    this.browserAuth = '';
    this.browserAuthNotice = '';
    this._ytdlpInstallPromise = null;
    this._ffmpegInstallPromise = null;
    this._ytdlpVersionCache = null;
    this.streamCache = new Map(); // videoId -> { url, expiresAt, mimeType }
  }

  getJobs() {
    return this.jobs.slice(0, 20);
  }

  getAuthStatus() {
    this.hasSavedCookies = fs.existsSync(this.cookiesFilePath);
    return {
      browserAuth: this.browserAuth,
      notice: this.browserAuthNotice,
      signedIn: this.hasSavedCookies,
    };
  }

  async saveCookiesText(rawText) {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('Cookie data is empty.');
    const lines = text.split(/\r?\n/).filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (t.startsWith('#') && !t.startsWith('#HttpOnly_')) return false;
      return line.split('\t').length >= 7;
    });
    if (lines.length === 0) {
      throw new Error('No valid Netscape cookies found. Export a cookies.txt file from YouTube in Chrome or Firefox first.');
    }
    const header = '# Netscape HTTP Cookie File\n# Generated by StageBox Karaoke (host-local YouTube session)\n';
    const content = `${header}${lines.join('\n')}\n`;
    await fsp.mkdir(path.dirname(this.cookiesFilePath), { recursive: true });
    const tmp = `${this.cookiesFilePath}.tmp`;
    await fsp.writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(tmp, this.cookiesFilePath);
    this.hasSavedCookies = true;
    this.browserAuth = '';
    this.browserAuthNotice = '';
    this.onAuthUpdate?.(this.getAuthStatus());
    return { cookieCount: lines.length, signedIn: true };
  }

  async clearSavedCookies() {
    await fsp.unlink(this.cookiesFilePath).catch(() => {});
    this.hasSavedCookies = false;
    this.browserAuthNotice = '';
    this.onAuthUpdate?.(this.getAuthStatus());
    return { signedIn: false };
  }

  setBrowserAuth(browser) {
    const choice = String(browser || '').trim().toLowerCase();
    if (!BROWSER_AUTH_CHOICES.has(choice)) throw new Error('Choose a supported browser or turn browser sign-in off.');
    this.browserAuth = choice;
    this.browserAuthNotice = '';
    this.onAuthUpdate?.(this.getAuthStatus());
    return choice;
  }

  _ytDlpBaseArgs(browser = this.browserAuth) {
    const args = ['--ignore-config'];
    if (browser) {
      args.push('--cookies-from-browser', browser);
    } else if (this.hasSavedCookies && fs.existsSync(this.cookiesFilePath)) {
      args.push('--cookies', this.cookiesFilePath);
    }
    return args;
  }

  _browserCookiesUnavailable(error, browser) {
    return Boolean(browser) && COOKIE_DATABASE_UNAVAILABLE.test(String(error?.stderr || error?.message || error));
  }

  _disableUnavailableBrowser(browser) {
    if (this.browserAuth !== browser) return;
    this.browserAuth = '';
    this.browserAuthNotice = `${browser[0].toUpperCase()}${browser.slice(1)} sign-in could not be opened. Continuing without an account — click "Sign in to YouTube" in StageBox instead.`;
    this.onAuthUpdate?.(this.getAuthStatus());
  }

  async updateYtDlp() {
    await fsp.mkdir(this.binDir, { recursive: true });
    const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const dest = path.join(this.binDir, exeName);
    let downloadUrl;
    if (process.platform === 'darwin') {
      downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';
    } else if (process.platform === 'win32') {
      downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
    } else {
      downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
    }
    await downloadFileWithRedirects(downloadUrl, dest, null);
    if (process.platform !== 'win32') {
      await fsp.chmod(dest, 0o755);
    }
    const { stdout } = await execFileAsync(dest, ['--version'], { timeout: 30000 }).catch(() => ({ stdout: '' }));
    const version = stdout.trim() || 'latest';
    this._ytdlpVersionCache = version;
    await fsp.writeFile(
      this.ytdlpMetaPath,
      JSON.stringify({ lastCheckedAt: Date.now(), version }),
      'utf8'
    ).catch(() => {});
    return { path: dest, version };
  }

  /**
   * Automatically refreshes the local bundled yt-dlp binary in the background at most
   * once per day (default 24h) so YouTube format changes don't break downloads.
   */
  async autoUpdateYtDlpIfStale({ maxAgeMs = 24 * 60 * 60 * 1000, updater = null } = {}) {
    const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const localBin = path.join(this.binDir, exeName);
    if (!(await isExecutable(localBin))) {
      return { skipped: true, reason: 'not-installed' };
    }
    try {
      const meta = JSON.parse(await fsp.readFile(this.ytdlpMetaPath, 'utf8'));
      if (meta?.version) this._ytdlpVersionCache = String(meta.version);
      if (Number.isFinite(meta?.lastCheckedAt) && Date.now() - meta.lastCheckedAt < maxAgeMs) {
        return { skipped: true, reason: 'recent', version: this._ytdlpVersionCache };
      }
    } catch {
      // No timestamp yet — check/refresh now.
    }
    const runUpdate = updater || (() => this.updateYtDlp());
    const result = await runUpdate();
    const version = result?.version || this._ytdlpVersionCache || 'latest';
    this._ytdlpVersionCache = version;
    await fsp.writeFile(
      this.ytdlpMetaPath,
      JSON.stringify({ lastCheckedAt: Date.now(), version }),
      'utf8'
    ).catch(() => {});
    return { updated: true, version };
  }

  async _execYtDlpWithCookieFallback(ytdlpBin, tailArgs, options) {
    const browser = this.browserAuth;
    try {
      return await execFileAsync(ytdlpBin, [...this._ytDlpBaseArgs(browser), ...tailArgs], options);
    } catch (error) {
      if (!this._browserCookiesUnavailable(error, browser)) throw error;
      this._disableUnavailableBrowser(browser);
      return execFileAsync(ytdlpBin, [...this._ytDlpBaseArgs(''), ...tailArgs], options);
    }
  }

  async clearResults() {
    const previousJobs = this.jobs.length;
    const previousBatches = this.batches.length;
    this.jobs = this.jobs.filter((job) => job.status !== 'done' && job.status !== 'error');
    this.batches = this.batches.filter((batch) => !(batch.status === 'done' && batch.items.every((item) => item.status === 'done' || item.status === 'skipped')));
    await this._saveBatches();
    this._emit();
    this._emitBatches();
    return { jobsCleared: previousJobs - this.jobs.length, batchesCleared: previousBatches - this.batches.length };
  }

  async removeBatch(id) {
    const batch = this.batches.find((item) => item.id === id);
    if (!batch || batch.status === 'running' || batch.status === 'stopping') return false;
    this.batches = this.batches.filter((item) => item.id !== id);
    await this._saveBatches();
    this._emitBatches();
    return true;
  }

  getBatches() {
    return this.batches.map((batch) => {
      const count = (status) => batch.items.filter((item) => item.status === status).length;
      return { id: batch.id, title: batch.title, status: batch.status, total: batch.items.length,
        done: count('done'), skipped: count('skipped'), failed: count('failed'),
        pending: count('pending'), active: count('downloading'), quality: batch.quality,
        parallel: batch.parallel, cooldownSec: batch.cooldownSec || 0,
        currentTitles: batch.items.filter((item) => item.status === 'downloading').map((item) => item.title),
        failedItems: batch.items.filter((item) => item.status === 'failed').map(({ id, title, error }) => ({ id, title, error })),
        error: batch.error || '', createdAt: batch.createdAt };
    });
  }

  _emitBatches() {
    this.onBatchUpdate?.(this.getBatches());
  }

  _trimBatches() {
    let finishedKept = 0;
    this.batches = this.batches.filter((batch) => {
      if (batch.items.some((item) => item.status === 'failed' || item.status === 'pending' || item.status === 'downloading')) return true;
      finishedKept++;
      return finishedKept <= 10;
    });
  }

  _saveBatches() {
    const snapshot = JSON.stringify({ version: 1, batches: this.batches });
    this._batchSaveChain = this._batchSaveChain.catch(() => {}).then(async () => {
      await fsp.mkdir(path.dirname(this.batchStatePath), { recursive: true });
      const temp = `${this.batchStatePath}.tmp`;
      await fsp.writeFile(temp, snapshot, { mode: 0o600 });
      await fsp.rename(temp, this.batchStatePath);
    });
    return this._batchSaveChain;
  }

  async initBatches({ targetDir, onComplete }) {
    this.batchTargetDir = path.resolve(targetDir);
    this.batchOnComplete = onComplete;
    let saved;
    try { saved = JSON.parse(await fsp.readFile(this.batchStatePath, 'utf8')); } catch { return; }
    if (!Array.isArray(saved?.batches)) return;
    this.batches = saved.batches.filter((batch) => batch && Array.isArray(batch.items)).map((batch) => ({
      id: String(batch.id || `batch_${crypto.randomBytes(5).toString('hex')}`),
      title: String(batch.title || 'YouTube import').slice(0, 160),
      status: ['done', 'paused', 'error'].includes(batch.status) ? batch.status : 'paused',
      quality: ['480', '720', '1080'].includes(String(batch.quality)) ? String(batch.quality) : '720',
      parallel: batch.parallel === 1 ? 1 : 2,
      createdAt: Number(batch.createdAt) || Date.now(), error: String(batch.error || '').slice(0, 400),
      items: batch.items.slice(0, MAX_COLLECTION_VIDEOS).filter((item) => /^[A-Za-z0-9_-]{6,20}$/.test(String(item?.id || '')))
        .map((item) => ({ id: String(item.id), title: String(item.title || 'YouTube video').slice(0, 200),
          status: ['done', 'skipped', 'failed'].includes(item.status) ? item.status : 'pending',
          error: String(item.error || '').slice(0, 400) })),
    }));
    this._trimBatches();
    await this._saveBatches();
    this._emitBatches();
  }

  _emit() {
    this.onUpdate?.(this.getJobs());
  }

  async findFfmpeg() {
    const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const localBin = path.join(this.binDir, exeName);
    if (await isExecutable(localBin)) return localBin;

    const systemBin = await findInPath(exeName);
    if (systemBin) return systemBin;

    const commonPaths =
      process.platform === 'darwin'
        ? ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']
        : process.platform === 'win32'
          ? ['C:\\ffmpeg\\bin\\ffmpeg.exe']
          : ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'];

    for (const p of commonPaths) {
      if (await isExecutable(p)) return p;
    }
    return null;
  }

  async findYtDlp() {
    const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const localBin = path.join(this.binDir, exeName);
    if (await isExecutable(localBin)) return localBin;

    const systemBin = await findInPath(exeName);
    if (systemBin) return systemBin;

    const commonPaths =
      process.platform === 'darwin'
        ? ['/opt/homebrew/bin/yt-dlp', '/usr/local/bin/yt-dlp']
        : ['/usr/bin/yt-dlp', '/usr/local/bin/yt-dlp'];
    for (const p of commonPaths) {
      if (await isExecutable(p)) return p;
    }
    return null;
  }

  async getToolStatus() {
    const [ytdlp, ffmpeg] = await Promise.all([this.findYtDlp(), this.findFfmpeg()]);
    if (ytdlp && !this._ytdlpVersionCache) {
      try {
        const meta = JSON.parse(await fsp.readFile(this.ytdlpMetaPath, 'utf8'));
        if (meta?.version) this._ytdlpVersionCache = String(meta.version);
      } catch {
        // ignore
      }
    }
    return {
      ytdlpReady: Boolean(ytdlp),
      ffmpegReady: Boolean(ffmpeg),
      ytdlpPath: ytdlp,
      ffmpegPath: ffmpeg,
      ytdlpVersion: this._ytdlpVersionCache || null,
    };
  }

  /**
   * Automatically fetches the official standalone yt-dlp binary for macOS / Windows / Linux
   * into the app's private bin directory so end users never need Terminal or Homebrew.
   */
  async ensureYtDlp(onProgress = null) {
    const existing = await this.findYtDlp();
    if (existing) return existing;

    if (this._ytdlpInstallPromise) return this._ytdlpInstallPromise;

    this._ytdlpInstallPromise = (async () => {
      await fsp.mkdir(this.binDir, { recursive: true });
      let downloadUrl;
      let fileName;
      if (process.platform === 'darwin') {
        downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';
        fileName = 'yt-dlp';
      } else if (process.platform === 'win32') {
        downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
        fileName = 'yt-dlp.exe';
      } else {
        downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
        fileName = 'yt-dlp';
      }

      const dest = path.join(this.binDir, fileName);
      await downloadFileWithRedirects(downloadUrl, dest, onProgress);
      if (process.platform !== 'win32') {
        await fsp.chmod(dest, 0o755);
      }
      return dest;
    })();

    try {
      return await this._ytdlpInstallPromise;
    } finally {
      this._ytdlpInstallPromise = null;
    }
  }

  /**
   * Automatically fetches the official standalone static ffmpeg binary for macOS / Windows / Linux
   * into the app's private bin directory so HD MP4 merging and MP3 conversion work out of the box.
   */
  async ensureFfmpeg(onProgress = null) {
    const existing = await this.findFfmpeg();
    if (existing) return existing;

    if (this._ffmpegInstallPromise) return this._ffmpegInstallPromise;

    this._ffmpegInstallPromise = (async () => {
      await fsp.mkdir(this.binDir, { recursive: true });
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      let assetName;
      let fileName;
      if (process.platform === 'darwin') {
        assetName = `ffmpeg-darwin-${arch}`;
        fileName = 'ffmpeg';
      } else if (process.platform === 'win32') {
        assetName = 'ffmpeg-win32-x64';
        fileName = 'ffmpeg.exe';
      } else {
        assetName = `ffmpeg-linux-${arch}`;
        fileName = 'ffmpeg';
      }

      const downloadUrl = `https://github.com/eugeneware/ffmpeg-static/releases/latest/download/${assetName}`;
      const dest = path.join(this.binDir, fileName);
      await downloadFileWithRedirects(downloadUrl, dest, onProgress);
      if (process.platform !== 'win32') {
        await fsp.chmod(dest, 0o755);
      }
      return dest;
    })();

    try {
      return await this._ffmpegInstallPromise;
    } finally {
      this._ffmpegInstallPromise = null;
    }
  }

  async findNodeJs() {
    const cmd = process.platform === 'win32' ? 'node.exe' : 'node';
    const found = await findInPath(cmd);
    if (found) return found;
    if (process.platform === 'darwin') {
      for (const p of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
        if (await isExecutable(p)) return p;
      }
    }
    return null;
  }

  _fetchHttpsText(targetUrl, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const req = https.get(
        targetUrl,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const nextUrl = new URL(res.headers.location, targetUrl).toString();
            return this._fetchHttpsText(nextUrl, timeoutMs).then(resolve, reject);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`HTTP ${res.statusCode}`));
          }
          const chunks = [];
          let total = 0;
          res.on('data', (chunk) => {
            total += chunk.length;
            if (total > 8 * 1024 * 1024) {
              req.destroy(new Error('Response too large'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          res.on('error', reject);
        }
      );
      req.on('error', reject);
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Request timed out')));
    });
  }

  _parseDurationText(text) {
    const clean = String(text || '').trim();
    if (!clean) return null;
    const parts = clean.split(':').map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n))) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  /**
   * Fast oEmbed metadata lookup (never hits yt-dlp download limits).
   */
  async fetchVideoMeta(videoId) {
    const cleanId = String(videoId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(cleanId)) {
      throw new Error('Invalid YouTube video ID');
    }
    const watchUrl = `https://www.youtube.com/watch?v=${cleanId}`;
    const fallback = {
      id: cleanId,
      title: `YouTube Video (${cleanId})`,
      channel: 'YouTube',
      duration: null,
      thumbnail: `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`,
      url: watchUrl,
    };
    try {
      const body = await this._fetchHttpsText(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
        6000
      );
      const data = JSON.parse(body || '{}');
      return {
        id: cleanId,
        title: String(data.title || fallback.title).trim().slice(0, 200),
        channel: String(data.author_name || 'YouTube').trim().slice(0, 120),
        duration: null,
        thumbnail: data.thumbnail_url || fallback.thumbnail,
        url: watchUrl,
      };
    } catch {
      return fallback;
    }
  }

  /**
   * Lightweight YouTube web search fallback (works even if yt-dlp is throttled or slow).
   */
  async searchYoutubeWeb(query, maxResults = 8) {
    const html = await this._fetchHttpsText(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
      12000
    );
    const marker = 'var ytInitialData = ';
    const startIdx = html.indexOf(marker);
    if (startIdx === -1) return [];
    const jsonStart = startIdx + marker.length;
    const endIdx = html.indexOf(';</script>', jsonStart);
    if (endIdx === -1) return [];
    const data = JSON.parse(html.slice(jsonStart, endIdx));
    const sections =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const results = [];
    const seen = new Set();
    for (const sec of sections) {
      const items = sec?.itemSectionRenderer?.contents || [];
      for (const item of items) {
        const vr = item?.videoRenderer;
        if (!vr || !vr.videoId || seen.has(vr.videoId)) continue;
        if (!/^[A-Za-z0-9_-]{6,20}$/.test(vr.videoId)) continue;
        seen.add(vr.videoId);
        const title =
          vr.title?.runs?.map((r) => r.text).join('') ||
          vr.title?.simpleText ||
          'YouTube Video';
        const channel =
          vr.ownerText?.runs?.[0]?.text ||
          vr.longBylineText?.runs?.[0]?.text ||
          'YouTube';
        const durText = vr.lengthText?.simpleText || '';
        const thumbs = vr.thumbnail?.thumbnails || [];
        const thumb = thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${vr.videoId}/mqdefault.jpg`;
        results.push({
          id: String(vr.videoId),
          title: String(title).trim(),
          channel: String(channel).trim(),
          duration: this._parseDurationText(durText),
          thumbnail: thumb,
          url: `https://www.youtube.com/watch?v=${vr.videoId}`,
        });
        if (results.length >= maxResults) return results;
      }
    }
    return results;
  }

  /**
   * Searches YouTube via bundled yt-dlp (`ytsearchN:<query>`), with fast web fallback
   * if yt-dlp is rate-limited or unavailable.
   */
  async searchYoutube(query, limit = 8) {
    const clean = String(query || '').trim().slice(0, 120);
    if (!clean) throw new Error('Enter a song title or artist to search');
    const maxResults = Math.max(1, Math.min(12, Number(limit) || 8));
    try {
      const ytdlpBin = await this.ensureYtDlp();
      const nodeBin = await this.findNodeJs();
      const args = [
        '--flat-playlist',
        '--dump-single-json',
        '--no-warnings',
        '--skip-download',
      ];
      if (nodeBin) args.push('--js-runtimes', `node:${nodeBin}`);
      args.push('--', `ytsearch${maxResults}:${clean}`);

      const { stdout } = await this._execYtDlpWithCookieFallback(ytdlpBin, args, {
        timeout: 35000,
        maxBuffer: 8 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout || '{}');
      const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
      const mapped = entries
        .filter((e) => e && e.id)
        .map((e) => {
          const thumbs = Array.isArray(e.thumbnails) ? e.thumbnails : [];
          const thumb =
            thumbs[thumbs.length - 1]?.url ||
            e.thumbnail ||
            `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`;
          return {
            id: String(e.id),
            title: String(e.title || 'YouTube Video'),
            channel: String(e.channel || e.uploader || 'YouTube'),
            duration: Number.isFinite(Number(e.duration)) ? Number(e.duration) : null,
            thumbnail: thumb,
            url: `https://www.youtube.com/watch?v=${e.id}`,
          };
        });
      if (mapped.length > 0) return mapped;
    } catch (ytdlpErr) {
      try {
        const webResults = await this.searchYoutubeWeb(clean, maxResults);
        if (webResults.length > 0) return webResults;
      } catch {
        // throw original yt-dlp error if fallback also failed
      }
      throw ytdlpErr;
    }
    return this.searchYoutubeWeb(clean, maxResults).catch(() => []);
  }

  /**
   * Resolves a direct progressive playable video URL for a YouTube video ID (cached 25 min)
   * so StageBox can stream videos via native <video> if embedding is disabled or proxy mode is chosen.
   */
  async resolveStreamUrl(videoIdOrUrl) {
    const raw = String(videoIdOrUrl || '').trim();
    let videoId = raw;
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      const valid = validateYoutubeUrl(raw);
      if (!valid.ok) throw new Error(valid.error);
      videoId = valid.videoId;
    }
    const cached = this.streamCache.get(videoId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }
    const ytdlpBin = await this.ensureYtDlp();
    const nodeBin = await this.findNodeJs();
    const args = [
      '--no-playlist',
      '--no-warnings',
      '-f',
      'best[ext=mp4][vcodec!=none][acodec!=none][height<=720]/best[vcodec!=none][acodec!=none]/18/best',
      '-g',
    ];
    if (nodeBin) args.push('--js-runtimes', `node:${nodeBin}`);
    args.push('--', `https://www.youtube.com/watch?v=${videoId}`);

    const { stdout } = await this._execYtDlpWithCookieFallback(ytdlpBin, args, {
      timeout: 35000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const streamUrl = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => /^https?:\/\//i.test(s));
    if (!streamUrl) {
      throw new Error('Could not resolve a playable stream URL for this video.');
    }
    const entry = {
      videoId,
      url: streamUrl,
      mimeType: 'video/mp4',
      expiresAt: Date.now() + 25 * 60 * 1000,
    };
    this.streamCache.set(videoId, entry);
    if (this.streamCache.size > 40) {
      const oldestKey = this.streamCache.keys().next().value;
      if (oldestKey) this.streamCache.delete(oldestKey);
    }
    return entry;
  }

  async inspectCollection(rawUrl, chunk = 1) {
    const valid = validateYoutubeCollectionUrl(rawUrl);
    if (!valid.ok) throw new Error(valid.error);
    const currentChunk = Number(chunk);
    if (!Number.isSafeInteger(currentChunk) || currentChunk < 1 || currentChunk > 1000) {
      throw new Error('Choose a valid part of this playlist or channel.');
    }
    const startIndex = (currentChunk - 1) * MAX_COLLECTION_VIDEOS + 1;
    const endIndex = currentChunk * MAX_COLLECTION_VIDEOS;
    const ytdlpBin = await this.ensureYtDlp();
    const nodeBin = await this.findNodeJs();
    const args = ['--flat-playlist', '--dump-single-json', '--no-warnings', '--skip-download',
      '--playlist-start', String(startIndex), '--playlist-end', String(endIndex)];
    if (nodeBin) args.push('--js-runtimes', `node:${nodeBin}`);
    args.push('--', valid.url);
    const { stdout } = await this._execYtDlpWithCookieFallback(ytdlpBin, args, { timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
    const parsed = JSON.parse(stdout || '{}');
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    const seen = new Set();
    const videos = entries.filter((entry) => {
      const id = String(entry?.id || '');
      if (!/^[A-Za-z0-9_-]{6,20}$/.test(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    }).map((entry) => ({ id: String(entry.id), title: String(entry.title || 'YouTube video').slice(0, 200),
      duration: Number(entry.duration) || null }));
    const declaredCount = Number(parsed.playlist_count ?? parsed.total_count);
    const hasMore = entries.length >= MAX_COLLECTION_VIDEOS ||
      (Number.isSafeInteger(declaredCount) && declaredCount > endIndex);
    const exactCount = Number.isSafeInteger(declaredCount) && declaredCount >= startIndex + entries.length - 1 &&
      (!hasMore || declaredCount > endIndex) ? declaredCount : null;
    return { kind: valid.kind, url: valid.url, title: String(parsed.title || (valid.kind === 'channel' ? 'Channel videos' : 'Playlist')).slice(0, 160),
      totalCount: exactCount ?? (!hasMore ? startIndex - 1 + entries.length : null),
      loadedCount: videos.length, hasMore, chunk: currentChunk, startIndex, pageSize: 50, videos };
  }

  _hasActiveBatch() {
    return this.batches.some((batch) => batch.status === 'running' || batch.status === 'stopping');
  }

  async _startNextQueuedBatch() {
    if (this._hasActiveBatch()) return;
    const next = [...this.batches].reverse().find((batch) => batch.status === 'queued');
    if (!next) return;
    next.status = 'running';
    await this._saveBatches();
    this._emitBatches();
    this._runBatch(next);
  }

  async startBatch({ videos, title, quality = '720', parallel = 1 }) {
    if (!Array.isArray(videos) || videos.length < 1 || videos.length > MAX_COLLECTION_VIDEOS ||
      videos.some((item) => !/^[A-Za-z0-9_-]{6,20}$/.test(String(item?.id || ''))) ||
      new Set(videos.map((item) => String(item.id))).size !== videos.length) {
      throw new Error(`Select between 1 and ${MAX_COLLECTION_VIDEOS} different videos to download.`);
    }
    const batch = { id: `batch_${crypto.randomBytes(5).toString('hex')}`, title: String(title || 'YouTube import').trim().slice(0, 160),
      status: 'queued', quality: ['480', '720', '1080'].includes(String(quality)) ? String(quality) : '720',
      parallel: parallel === 2 ? 2 : 1, cooldownSec: 0, createdAt: Date.now(), error: '',
      items: videos.map((item) => ({ id: String(item.id), title: String(item.title || 'YouTube video').slice(0, 200), status: 'pending', error: '' })) };
    this.batches.unshift(batch);
    this._trimBatches();
    await this._saveBatches();
    this._emitBatches();
    await this._startNextQueuedBatch();
    return this.getBatches().find((item) => item.id === batch.id);
  }

  async cancelBatch(id) {
    const batch = this.batches.find((item) => item.id === id && item.status === 'running');
    if (!batch) return false;
    batch.status = 'stopping';
    await this._saveBatches();
    this._emitBatches();
    return true;
  }

  async resumeBatch(id, retryIds = null) {
    if (this._hasActiveBatch()) throw new Error('Wait for the current import to finish or pause it first.');
    const batch = this.batches.find((item) => item.id === id);
    if (!batch) throw new Error('Import not found.');
    if (retryIds !== null) {
      if (!Array.isArray(retryIds) || retryIds.some((videoId) => !/^[A-Za-z0-9_-]{6,20}$/.test(String(videoId)))) {
        throw new Error('Choose one or more failed videos to retry.');
      }
      const requested = new Set(retryIds.length ? retryIds : batch.items.filter((item) => item.status === 'failed').map((item) => item.id));
      let reset = 0;
      for (const item of batch.items) {
        if (item.status === 'failed' && requested.has(item.id)) { item.status = 'pending'; item.error = ''; reset++; }
      }
      if (!reset) throw new Error('None of those videos are marked as failed.');
    }
    if (!batch.items.some((item) => item.status === 'pending')) throw new Error('There are no unfinished videos to resume.');
    batch.status = 'running';
    batch.error = '';
    await this._saveBatches();
    this._emitBatches();
    this._runBatch(batch);
    return this.getBatches().find((item) => item.id === id);
  }

  async _waitBatchCooldown(batch) {
    if (this.batchDelayMaxMs <= 0) return;
    const span = Math.max(0, this.batchDelayMaxMs - this.batchDelayMinMs);
    const delayMs = this.batchDelayMinMs + (span > 0 ? Math.floor(Math.random() * (span + 1)) : 0);
    if (delayMs <= 0) return;
    batch.cooldownSec = Math.max(1, Math.round(delayMs / 1000));
    this._emitBatches();
    const deadline = Date.now() + delayMs;
    while (batch.status === 'running' && Date.now() < deadline) {
      const step = Math.min(250, deadline - Date.now());
      if (step > 0) await new Promise((r) => setTimeout(r, step));
    }
    batch.cooldownSec = 0;
  }

  async _runBatch(batch) {
    let consecutiveFailures = 0;
    try {
      await fsp.mkdir(this.batchTargetDir, { recursive: true });
      const existing = new Set((await fsp.readdir(this.batchTargetDir)).map((name) => name.match(/\[([A-Za-z0-9_-]{6,20})\]\.mp4$/i)?.[1]).filter(Boolean));
      const worker = async () => {
        while (batch.status === 'running') {
          const item = batch.items.find((entry) => entry.status === 'pending');
          if (!item) break;
          item.status = 'downloading';
          batch.cooldownSec = 0;
          await this._saveBatches();
          this._emitBatches();
          let downloadedFromNetwork = false;
          if (existing.has(item.id)) {
            item.status = 'skipped';
          } else {
            downloadedFromNetwork = true;
            const job = await new Promise((resolve) => {
              this.startDownload({ url: `https://www.youtube.com/watch?v=${item.id}`, format: 'mp4', quality: batch.quality,
                targetDir: this.batchTargetDir, autoQueue: false, batchId: batch.id,
                onComplete: this.batchOnComplete, onSettled: resolve });
            });
            item.status = job.status === 'done' ? 'done' : 'failed';
            item.error = job.status === 'done' ? '' : String(job.error || 'Download failed.').slice(0, 400);
            if (job.status === 'done') {
              existing.add(item.id);
              consecutiveFailures = 0;
            } else {
              consecutiveFailures += 1;
            }
            if (job.needsSignIn) {
              batch.status = 'stopping';
              batch.parallel = 1;
              batch.error = 'YouTube asked for sign-in. This import has paused and will resume one video at a time. Import cookies.txt or use Stream instead.';
            } else if (
              consecutiveFailures >= this.maxConsecutiveFailures &&
              batch.items.some((entry) => entry.status === 'pending')
            ) {
              batch.status = 'stopping';
              batch.parallel = 1;
              batch.error = `Paused automatically after ${consecutiveFailures} consecutive download errors to avoid YouTube throttling. Wait a moment or import cookies.txt, then resume.`;
            }
          }
          await this._saveBatches();
          this._emitBatches();
          if (
            downloadedFromNetwork &&
            batch.status === 'running' &&
            batch.items.some((entry) => entry.status === 'pending')
          ) {
            await this._waitBatchCooldown(batch);
          }
        }
      };
      await Promise.all(Array.from({ length: batch.parallel }, () => worker()));
      batch.cooldownSec = 0;
      batch.status = batch.status === 'stopping' ? 'paused' : 'done';
    } catch (err) {
      batch.cooldownSec = 0;
      batch.status = 'error';
      batch.error = err?.message || 'Import failed.';
      for (const item of batch.items) if (item.status === 'downloading') item.status = 'pending';
    }
    await this._saveBatches().catch(() => {});
    this._emitBatches();
    if (batch.status === 'done') await this._startNextQueuedBatch().catch(() => {});
  }

  /**
   * Downloads a YouTube link into `targetDir` as MP4 video or MP3/M4A audio.
   * Calls `onComplete(filePath, job)` when finished so the server can import & queue it immediately.
   */
  startDownload({
    url,
    format = 'mp4',
    quality = '1080',
    targetDir,
    autoQueue = false,
    singer = '',
    onComplete = null,
    onSettled = null,
    batchId = null,
  }) {
    const valid = validateYoutubeUrl(url);
    if (!valid.ok) {
      throw new Error(valid.error);
    }

    const fmt = format === 'mp3' ? 'mp3' : 'mp4';
    const maxHeight = ['480', '720', '1080'].includes(String(quality)) ? Number(quality) : 1080;
    const job = {
      id: `dl_${crypto.randomBytes(5).toString('hex')}`,
      url: valid.url,
      videoId: valid.videoId,
      batchId,
      format: fmt,
      quality: maxHeight,
      targetDir: path.resolve(targetDir),
      autoQueue: Boolean(autoQueue),
      singer: String(singer || '').trim().slice(0, 60),
      status: 'preparing', // 'preparing' | 'downloading' | 'processing' | 'done' | 'error'
      progress: 0,
      title: `YouTube (${valid.videoId})`,
      filePath: null,
      trackId: null,
      error: null,
      needsSignIn: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.jobs.unshift(job);
    if (this.jobs.length > 20) this.jobs.pop();
    this._emit();

    // Run asynchronously without blocking the HTTP response
    this._runJob(job, onComplete).finally(() => onSettled?.(job));
    return job;
  }

  async _runJob(job, onComplete) {
    try {
      await fsp.mkdir(job.targetDir, { recursive: true });

      const ytdlpBin = await this.ensureYtDlp((pct) => {
        job.status = 'preparing';
        job.title = `Setting up yt-dlp (${pct}%)…`;
        job.progress = Math.round(pct * 0.12);
        job.updatedAt = Date.now();
        this._emit();
      });

      let ffmpegBin = await this.findFfmpeg();
      if (!ffmpegBin) {
        try {
          ffmpegBin = await this.ensureFfmpeg((pct) => {
            job.status = 'preparing';
            job.title = `Setting up media engine (${pct}%)…`;
            job.progress = 12 + Math.round(pct * 0.15);
            job.updatedAt = Date.now();
            this._emit();
          });
        } catch {
          ffmpegBin = null;
        }
      }

      const nodeBin = await this.findNodeJs();

      job.status = 'downloading';
      job.title = `Fetching video info (${job.videoId})…`;
      job.progress = 5;
      job.updatedAt = Date.now();
      this._emit();

      const outputTemplate = path.join(job.targetDir, job.batchId ? '%(title).120B [%(id)s].%(ext)s' : '%(title).120B.%(ext)s');
      const browserForJob = this.browserAuth;
      const initialBaseArgs = this._ytDlpBaseArgs(browserForJob);
      const args = [
        ...initialBaseArgs,
        '--no-playlist',
        '--newline',
        '--no-overwrites',
        '--windows-filenames',
        '--print',
        'before_dl:STAGEBOX_TITLE:%(title)s',
        '--print',
        'after_move:STAGEBOX_FILE:%(filepath)s',
        '-o',
        outputTemplate,
      ];

      if (nodeBin) {
        args.push('--js-runtimes', `node:${nodeBin}`);
      }

      if (ffmpegBin) {
        args.push('--ffmpeg-location', path.dirname(ffmpegBin));
      }

      if (job.format === 'mp3') {
        if (ffmpegBin) {
          args.push(
            '-f',
            'bestaudio[ext=m4a]/bestaudio/best',
            '-x',
            '--audio-format',
            'mp3',
            '--audio-quality',
            '0',
            '--add-metadata'
          );
        } else {
          args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best');
        }
      } else {
        // MP4 Video: prefer H.264 (avc1) + AAC (m4a) up to chosen maxHeight (480p/720p/1080p)
        const h = job.quality || 1080;
        if (ffmpegBin) {
          args.push(
            '-f',
            `bestvideo[vcodec^=avc1][height<=${h}]+bestaudio[ext=m4a]/bestvideo[ext=mp4][height<=${h}]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best`,
            '--merge-output-format',
            'mp4'
          );
        } else {
          args.push('-f', `best[ext=mp4][height<=${h}]/best[ext=mp4]/best`);
        }
      }

      args.push('--', job.url);

      let detectedFilePath = null;
      let stderrTail = '';

      const runDownload = (commandArgs) => new Promise((resolve, reject) => {
        const proc = spawn(ytdlpBin, commandArgs, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });

        const handleLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;

          if (trimmed.startsWith('STAGEBOX_TITLE:')) {
            job.title = trimmed.slice('STAGEBOX_TITLE:'.length).trim() || job.title;
            job.updatedAt = Date.now();
            this._emit();
            return;
          }
          if (trimmed.startsWith('STAGEBOX_FILE:')) {
            detectedFilePath = trimmed.slice('STAGEBOX_FILE:'.length).trim();
            return;
          }
          const destMatch = trimmed.match(/^\[(?:download|Merger|ExtractAudio)\]\s+(?:Destination:|Merging formats into)\s+"?(.+?)"?$/);
          if (destMatch && destMatch[1]) {
            detectedFilePath = destMatch[1].trim();
          }
          const pctMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
          if (pctMatch) {
            job.status = 'downloading';
            job.progress = Math.min(98, Math.round(parseFloat(pctMatch[1])));
            job.updatedAt = Date.now();
            this._emit();
          } else if (trimmed.startsWith('[Merger]') || trimmed.startsWith('[ExtractAudio]')) {
            job.status = 'processing';
            job.progress = 99;
            job.updatedAt = Date.now();
            this._emit();
          }
        };

        let outBuf = '';
        proc.stdout.on('data', (chunk) => {
          outBuf += chunk.toString('utf8');
          const lines = outBuf.split(/\r?\n/);
          outBuf = lines.pop() || '';
          for (const l of lines) handleLine(l);
        });

        proc.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          stderrTail = (stderrTail + text).slice(-1200);
          for (const l of text.split(/\r?\n/)) handleLine(l);
        });

        proc.on('error', reject);
        proc.on('close', (code) => {
          if (outBuf) handleLine(outBuf);
          if (code === 0) resolve();
          else {
            const errLine =
              stderrTail
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter((s) => s.startsWith('ERROR:'))
                .pop() || `yt-dlp exited with code ${code}`;
            reject(new Error(errLine.replace(/^ERROR:\s*/, '')));
          }
        });
      });

      try {
        await runDownload(args);
      } catch (error) {
        if (!this._browserCookiesUnavailable(error, browserForJob)) throw error;
        this._disableUnavailableBrowser(browserForJob);
        detectedFilePath = null;
        stderrTail = '';
        job.title = 'Browser sign-in unavailable; retrying without it…';
        job.progress = 5;
        job.updatedAt = Date.now();
        this._emit();
        await runDownload([...this._ytDlpBaseArgs(''), ...args.slice(initialBaseArgs.length)]);
      }

      if (!detectedFilePath) {
        throw new Error('Download finished, but the saved media file could not be located.');
      }

      job.filePath = detectedFilePath;
      job.status = 'done';
      job.progress = 100;
      job.updatedAt = Date.now();

      if (onComplete) {
        const track = await onComplete(detectedFilePath, job);
        if (track) {
          job.trackId = track.id;
          job.title = track.title || job.title;
        }
      }
      this._emit();
    } catch (err) {
      job.status = 'error';
      job.error = err?.message || 'YouTube download failed.';
      job.needsSignIn = YOUTUBE_BOT_CHECK.test(job.error);
      job.updatedAt = Date.now();
      this._emit();
    }
  }
}
