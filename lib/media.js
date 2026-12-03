import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { readMp3Metadata } from './id3.js';

export const SUPPORTED_MEDIA_EXTS = new Set(['.mp4', '.mp3', '.m4v', '.m4a', '.webm', '.wav']);
export const PRIMARY_MEDIA_EXTS = new Set(['.mp4', '.mp3']);
export const LYRIC_EXTS = ['.lrc', '.vtt', '.srt', '.txt'];

export function getMediaType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp4' || ext === '.m4v' || ext === '.webm') return 'video';
  return 'audio';
}

export function getFormatBadge(filePath) {
  return path.extname(filePath).replace('.', '').toUpperCase() || 'MEDIA';
}

export function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
  };
  return map[ext] || 'application/octet-stream';
}

/**
 * Extracts clean title & artist from common karaoke/music filenames.
 * Examples:
 *  "Queen - Bohemian Rhapsody (Karaoke Version).mp4" -> artist: "Queen", title: "Bohemian Rhapsody (Karaoke Version)"
 *  "01_Whitney_Houston_-_I_Will_Always_Love_You.mp3" -> artist: "Whitney Houston", title: "I Will Always Love You"
 */
export function parseFilenameMetadata(fileName) {
  const base = path.basename(fileName, path.extname(fileName));
  // Normalize underscores when no spaces exist
  let cleaned = base.includes(' ') ? base : base.replace(/_/g, ' ');
  // Strip leading track numbers like "01 - " or "01. "
  cleaned = cleaned.replace(/^\d{1,3}[\s._-]+(?=[A-Za-z0-9])/, '').trim();

  // Split on " - " or " – " or " — "
  const sepMatch = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (sepMatch) {
    return {
      artist: sepMatch[1].trim(),
      title: sepMatch[2].trim(),
    };
  }
  return {
    artist: 'Local Track',
    title: cleaned || base,
  };
}

export function makeTrackId(filePath) {
  return crypto.createHash('sha1').update(path.resolve(filePath)).digest('hex').slice(0, 16);
}

/**
 * Finds sidecar lyric file matching the track basename in the same directory.
 */
export async function findSidecarLyrics(filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  for (const ext of LYRIC_EXTS) {
    const candidate = path.join(dir, `${base}${ext}`);
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile() && stat.size < 2 * 1024 * 1024) {
        const text = await fs.readFile(candidate, 'utf8');
        return {
          path: candidate,
          format: ext.slice(1),
          text,
        };
      }
    } catch {
      // ignore missing sidecar
    }
  }
  return null;
}

export async function inspectMediaFile(filePath, sourceFolder = null) {
  const resolved = path.resolve(filePath);
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) return null;

  const ext = path.extname(resolved).toLowerCase();
  if (!SUPPORTED_MEDIA_EXTS.has(ext)) return null;

  const fileName = path.basename(resolved);
  const guessed = parseFilenameMetadata(fileName);
  const mediaType = getMediaType(resolved);
  const format = getFormatBadge(resolved);

  let title = guessed.title;
  let artist = guessed.artist;
  let album = '';
  let hasCover = false;
  let embeddedLyrics = null;

  if (ext === '.mp3') {
    const id3 = await readMp3Metadata(resolved, false);
    if (id3) {
      if (id3.title) title = id3.title;
      if (id3.artist) artist = id3.artist;
      if (id3.album) album = id3.album;
      hasCover = Boolean(id3.hasCover);
      embeddedLyrics = id3.lyrics || null;
    }
  }

  const sidecar = await findSidecarLyrics(resolved);

  return {
    id: makeTrackId(resolved),
    path: resolved,
    fileName,
    title,
    artist,
    album,
    mediaType, // 'video' | 'audio'
    format, // 'MP4' | 'MP3' | ...
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    duration: null, // populated client-side once probed or cached
    hasCover,
    hasLyrics: Boolean(sidecar || embeddedLyrics),
    lyricPath: sidecar ? sidecar.path : null,
    lyricFormat: sidecar ? sidecar.format : embeddedLyrics ? 'plain' : null,
    sourceFolder: sourceFolder ? path.resolve(sourceFolder) : null,
    addedAt: Date.now(),
  };
}

/**
 * Recursively scans a directory for supported media files (MP4/MP3/etc.)
 * Skips hidden directories and node_modules.
 */
export async function scanDirectory(dirPath, maxDepth = 4) {
  const root = path.resolve(dirPath);
  const foundPaths = [];

  async function walk(current, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SUPPORTED_MEDIA_EXTS.has(ext)) {
          foundPaths.push(fullPath);
        }
      }
    }
  }

  await walk(root, 0);
  foundPaths.sort((a, b) => a.localeCompare(b));

  const tracks = [];
  for (const fp of foundPaths) {
    try {
      const info = await inspectMediaFile(fp, root);
      if (info) tracks.push(info);
    } catch {
      // skip unreadable file
    }
  }
  return tracks;
}
