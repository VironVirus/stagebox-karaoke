export const MEDIA_EXTENSIONS = new Set(['mp4', 'mp3', 'm4v', 'm4a', 'wav', 'webm']);
export const LYRIC_EXTENSIONS = new Set(['lrc', 'srt', 'vtt', 'txt']);

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const sStr = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${sStr}`;
  return `${m}:${sStr}`;
}

export function formatTotalDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${m}m`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function makeId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getExtension(fileName) {
  const idx = String(fileName || '').lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx + 1).toLowerCase() : '';
}

export function getBaseName(fileName) {
  const name = String(fileName || '').split(/[\\/]/).pop() || '';
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(0, idx) : name;
}

export function isMediaFileName(fileName) {
  return MEDIA_EXTENSIONS.has(getExtension(fileName));
}

export function isLyricFileName(fileName) {
  return LYRIC_EXTENSIONS.has(getExtension(fileName));
}

export function getMediaTypeFromExt(ext) {
  return ext === 'mp4' || ext === 'm4v' || ext === 'webm' ? 'video' : 'audio';
}

export function parseFilenameClient(fileName) {
  const base = getBaseName(fileName);
  let cleaned = base.includes(' ') ? base : base.replace(/_/g, ' ');
  cleaned = cleaned.replace(/^\d{1,3}[\s._-]+(?=[A-Za-z0-9])/, '').trim();
  const sep = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (sep) {
    return { artist: sep[1].trim(), title: sep[2].trim() };
  }
  return { artist: 'Local Track', title: cleaned || base };
}

/**
 * Lightweight browser-side ID3v2 parser for instant drag-and-drop MP3 metadata & cover art.
 */
export async function extractClientMp3Meta(file) {
  const result = { title: null, artist: null, album: null, lyrics: null, coverUrl: null };
  try {
    const slice = await file.slice(0, Math.min(file.size, 512 * 1024)).arrayBuffer();
    const bytes = new Uint8Array(slice);
    if (bytes.length < 10) return result;
    if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return result;

    const version = bytes[3];
    const flags = bytes[5];
    const tagSize =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);

    let offset = 10;
    if (flags & 0x40 && version >= 3 && offset + 4 <= bytes.length) {
      const extSize =
        version === 4
          ? ((bytes[offset] & 0x7f) << 21) |
            ((bytes[offset + 1] & 0x7f) << 14) |
            ((bytes[offset + 2] & 0x7f) << 7) |
            (bytes[offset + 3] & 0x7f)
          : (((bytes[offset] << 24) >>> 0) |
              (bytes[offset + 1] << 16) |
              (bytes[offset + 2] << 8) |
              bytes[offset + 3]) +
            4;
      offset += extSize;
    }

    const end = Math.min(10 + tagSize, bytes.length);

    const decodeStr = (arr, enc) => {
      if (!arr.length) return '';
      try {
        if (enc === 0) return new TextDecoder('iso-8859-1').decode(arr).replace(/\0+$/g, '').trim();
        if (enc === 1) {
          if (arr.length >= 2 && arr[0] === 0xfe && arr[1] === 0xff) {
            return new TextDecoder('utf-16be').decode(arr.subarray(2)).replace(/\0+$/g, '').trim();
          }
          const start = arr.length >= 2 && arr[0] === 0xff && arr[1] === 0xfe ? 2 : 0;
          return new TextDecoder('utf-16le').decode(arr.subarray(start)).replace(/\0+$/g, '').trim();
        }
        if (enc === 2) return new TextDecoder('utf-16be').decode(arr).replace(/\0+$/g, '').trim();
        return new TextDecoder('utf-8').decode(arr).replace(/\0+$/g, '').trim();
      } catch {
        return '';
      }
    };

    const findNull = (arr, start, wide) => {
      if (wide) {
        for (let i = start; i + 1 < arr.length; i += 2) {
          if (arr[i] === 0 && arr[i + 1] === 0) return i;
        }
        return arr.length;
      }
      const idx = arr.indexOf(0, start);
      return idx === -1 ? arr.length : idx;
    };

    while (offset < end) {
      if (version === 2) {
        if (offset + 6 > end) break;
        const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2]);
        if (!/^[A-Z0-9]{3}$/.test(id)) break;
        const size = (bytes[offset + 3] << 16) | (bytes[offset + 4] << 8) | bytes[offset + 5];
        offset += 6;
        if (size <= 0 || offset + size > end) break;
        const data = bytes.subarray(offset, offset + size);
        offset += size;
        if (id === 'TT2') result.title = decodeStr(data.subarray(1), data[0]);
        else if (id === 'TP1') result.artist = decodeStr(data.subarray(1), data[0]);
        else if (id === 'TAL') result.album = decodeStr(data.subarray(1), data[0]);
      } else {
        if (offset + 10 > end) break;
        const id = String.fromCharCode(
          bytes[offset],
          bytes[offset + 1],
          bytes[offset + 2],
          bytes[offset + 3]
        );
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const size =
          version === 4
            ? ((bytes[offset + 4] & 0x7f) << 21) |
              ((bytes[offset + 5] & 0x7f) << 14) |
              ((bytes[offset + 6] & 0x7f) << 7) |
              (bytes[offset + 7] & 0x7f)
            : ((bytes[offset + 4] << 24) >>> 0) |
              (bytes[offset + 5] << 16) |
              (bytes[offset + 6] << 8) |
              bytes[offset + 7];
        offset += 10;
        if (size <= 0 || offset + size > end) break;
        const data = bytes.subarray(offset, offset + size);
        offset += size;

        if (id === 'TIT2') result.title = decodeStr(data.subarray(1), data[0]) || result.title;
        else if (id === 'TPE1') result.artist = decodeStr(data.subarray(1), data[0]) || result.artist;
        else if (id === 'TALB') result.album = decodeStr(data.subarray(1), data[0]) || result.album;
        else if (id === 'USLT' && data.length > 5 && !result.lyrics) {
          const enc = data[0];
          const wide = enc === 1 || enc === 2;
          const descEnd = findNull(data, 4, wide);
          const textStart = descEnd + (wide ? 2 : 1);
          if (textStart < data.length) {
            result.lyrics = decodeStr(data.subarray(textStart), enc);
          }
        } else if (id === 'APIC' && data.length > 10 && !result.coverUrl) {
          const enc = data[0];
          const wide = enc === 1 || enc === 2;
          const mimeEnd = findNull(data, 1, false);
          const mime = decodeStr(data.subarray(1, mimeEnd), 0) || 'image/jpeg';
          const descEnd = findNull(data, mimeEnd + 2, wide);
          const imgStart = descEnd + (wide ? 2 : 1);
          if (imgStart < data.length) {
            const blob = new Blob([data.subarray(imgStart)], {
              type: mime.includes('/') ? mime : 'image/jpeg',
            });
            result.coverUrl = URL.createObjectURL(blob);
          }
        }
      }
    }
  } catch {
    // ignore malformed ID3
  }
  return result;
}
