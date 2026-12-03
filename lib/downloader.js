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
  constructor({ binDir, onUpdate = null }) {
    this.binDir = path.resolve(binDir);
    this.onUpdate = onUpdate;
    this.jobs = []; // latest 20 download jobs
    this._ytdlpInstallPromise = null;
    this._ffmpegInstallPromise = null;
  }

  getJobs() {
    return this.jobs.slice(0, 20);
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
    return {
      ytdlpReady: Boolean(ytdlp),
      ffmpegReady: Boolean(ffmpeg),
      ytdlpPath: ytdlp,
      ffmpegPath: ffmpeg,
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

  /**
   * Searches YouTube via bundled yt-dlp (`ytsearchN:<query>`) and returns
   * clean results with thumbnail URLs, durations, channels, and watch URLs.
   */
  async searchYoutube(query, limit = 8) {
    const clean = String(query || '').trim().slice(0, 120);
    if (!clean) throw new Error('Enter a song title or artist to search');
    const maxResults = Math.max(1, Math.min(12, Number(limit) || 8));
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

    const { stdout } = await execFileAsync(ytdlpBin, args, {
      timeout: 25000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout || '{}');
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    return entries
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
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.jobs.unshift(job);
    if (this.jobs.length > 20) this.jobs.pop();
    this._emit();

    // Run asynchronously without blocking the HTTP response
    this._runJob(job, onComplete);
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

      const outputTemplate = path.join(job.targetDir, '%(title).120B.%(ext)s');
      const args = [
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

      await new Promise((resolve, reject) => {
        const proc = spawn(ytdlpBin, args, {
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
      job.updatedAt = Date.now();
      this._emit();
    }
  }
}
