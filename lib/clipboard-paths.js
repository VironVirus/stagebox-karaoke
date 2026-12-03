import { fileURLToPath } from 'node:url';

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/**
 * Parses macOS Finder NSFilenamesPboardType XML plist buffer into file paths.
 */
export function parseMacFilenamesPlist(buf) {
  if (!buf || buf.length === 0) return [];
  const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
  const paths = [];
  const regex = /<string>([\s\S]*?)<\/string>/gi;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const p = decodeXmlEntities(m[1]).trim();
    if (p) paths.push(p);
  }
  return paths;
}

/**
 * Parses Windows Explorer CF_HDROP binary DROPFILES buffer into file paths.
 * DROPFILES header (20 bytes):
 *   0..3  : pFiles (uint32 LE offset to file list)
 *   16..19: fWide  (uint32 LE: 1 = UTF-16LE, 0 = ANSI)
 */
export function parseWinCfHdrop(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return [];
  const offset = buf.readUInt32LE(0);
  const fWide = buf.readUInt32LE(16) !== 0;
  if (offset < 20 || offset >= buf.length) return [];

  const payload = buf.subarray(offset);
  const decoded = fWide ? payload.toString('utf16le') : payload.toString('latin1');
  const paths = [];
  for (const part of decoded.split('\0')) {
    const trimmed = part.trim();
    if (!trimmed) break; // double-null terminator ends CF_HDROP list
    paths.push(trimmed);
  }
  return paths;
}

/**
 * Parses Windows FileNameW (single UTF-16LE null-terminated path).
 */
export function parseWinFileNameW(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 2) return [];
  const str = buf.toString('utf16le').replace(/\0[\s\S]*$/, '').trim();
  return str ? [str] : [];
}

/**
 * Parses plain text or file:// URI lines (e.g. Finder "Copy as Pathname" or Windows "Copy as path").
 */
export function parseTextFilePaths(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const results = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    // Strip matching surrounding quotes (Windows "Copy as path" wraps paths in quotes)
    if (
      (line.startsWith('"') && line.endsWith('"')) ||
      (line.startsWith("'") && line.endsWith("'"))
    ) {
      line = line.slice(1, -1).trim();
    }
    if (!line) continue;

    if (line.startsWith('file://')) {
      try {
        results.push(fileURLToPath(line));
        continue;
      } catch {
        // Handle non-standard file:// URLs gracefully
        const stripped = decodeURIComponent(line.replace(/^file:\/\/(?:localhost)?/i, ''));
        if (stripped) results.push(stripped);
        continue;
      }
    }

    // Accept POSIX absolute paths (/Users/...) or Windows paths (C:\... or \\server\...)
    if (
      line.startsWith('/') ||
      /^[a-zA-Z]:[\\/]/.test(line) ||
      line.startsWith('\\\\')
    ) {
      results.push(line);
    }
  }
  return results;
}

export function dedupePaths(paths) {
  const seen = new Set();
  const out = [];
  for (const p of paths) {
    const clean = String(p || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Reads copied file paths from an Electron `clipboard` object across macOS, Windows, and Linux.
 */
export function readElectronClipboardPaths(clipboard, platform = process.platform) {
  const found = [];

  if (platform === 'darwin') {
    try {
      const plistBuf = clipboard.readBuffer('NSFilenamesPboardType');
      found.push(...parseMacFilenamesPlist(plistBuf));
    } catch {
      // ignore
    }
    if (found.length === 0) {
      try {
        const fileUrl = clipboard.read('public.file-url');
        found.push(...parseTextFilePaths(fileUrl));
      } catch {
        // ignore
      }
    }
  } else if (platform === 'win32') {
    try {
      const hdrop = clipboard.readBuffer('CF_HDROP');
      found.push(...parseWinCfHdrop(hdrop));
    } catch {
      // ignore
    }
    if (found.length === 0) {
      try {
        const fnw = clipboard.readBuffer('FileNameW');
        found.push(...parseWinFileNameW(fnw));
      } catch {
        // ignore
      }
    }
  } else {
    try {
      const uriList = clipboard.read('text/uri-list');
      found.push(...parseTextFilePaths(uriList));
    } catch {
      // ignore
    }
  }

  // Fallback: plain-text copied paths (Finder "Copy as Pathname" or Windows "Copy as path")
  if (found.length === 0) {
    try {
      found.push(...parseTextFilePaths(clipboard.readText()));
    } catch {
      // ignore
    }
  }

  return dedupePaths(found);
}
