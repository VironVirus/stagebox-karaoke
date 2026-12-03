import fs from 'node:fs/promises';

/**
 * Lightweight, zero-dependency ID3v2 / ID3v1 metadata parser for MP3 files.
 * Extracts: title, artist, album, embedded lyrics (USLT), and embedded cover art (APIC).
 */

function synchsafeToInt(bytes, offset) {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function readUInt32BE(buf, offset) {
  return (
    ((buf[offset] << 24) >>> 0) +
    (buf[offset + 1] << 16) +
    (buf[offset + 2] << 8) +
    buf[offset + 3]
  );
}

function decodeText(buf, encoding) {
  if (!buf || buf.length === 0) return '';
  let result = '';
  if (encoding === 0) {
    // ISO-8859-1
    result = buf.toString('latin1');
  } else if (encoding === 1) {
    // UTF-16 with BOM
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      result = buf.subarray(2).toString('utf16le');
    } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      // UTF-16BE -> swap bytes
      const swapped = Buffer.allocUnsafe(buf.length - 2);
      for (let i = 2; i + 1 < buf.length; i += 2) {
        swapped[i - 2] = buf[i + 1];
        swapped[i - 1] = buf[i];
      }
      result = swapped.toString('utf16le');
    } else {
      result = buf.toString('utf16le');
    }
  } else if (encoding === 2) {
    // UTF-16BE without BOM
    const swapped = Buffer.allocUnsafe(buf.length - (buf.length % 2));
    for (let i = 0; i + 1 < buf.length; i += 2) {
      swapped[i] = buf[i + 1];
      swapped[i + 1] = buf[i];
    }
    result = swapped.toString('utf16le');
  } else {
    // UTF-8
    result = buf.toString('utf8');
  }
  return result.replace(/\0+$/g, '').trim();
}

function findNullTerminator(buf, start, isWide) {
  if (isWide) {
    for (let i = start; i + 1 < buf.length; i += 2) {
      if (buf[i] === 0 && buf[i + 1] === 0) return i;
    }
    return buf.length;
  }
  const idx = buf.indexOf(0, start);
  return idx === -1 ? buf.length : idx;
}

export function parseId3Buffer(buf) {
  const meta = {
    title: null,
    artist: null,
    album: null,
    lyrics: null,
    hasCover: false,
    coverMime: null,
    coverBuffer: null,
  };

  if (!buf || buf.length < 10) return meta;

  // Check ID3v2 header
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    const version = buf[3]; // 2, 3, or 4
    const flags = buf[5];
    const tagSize = synchsafeToInt(buf, 6);
    let offset = 10;

    // Skip extended header if present (v2.3 / v2.4)
    if (flags & 0x40 && version >= 3 && offset + 4 <= buf.length) {
      const extSize =
        version === 4 ? synchsafeToInt(buf, offset) : readUInt32BE(buf, offset) + 4;
      offset += extSize;
    }

    const end = Math.min(10 + tagSize, buf.length);

    while (offset < end) {
      if (version === 2) {
        if (offset + 6 > end) break;
        const frameId = buf.subarray(offset, offset + 3).toString('latin1');
        if (!/^[A-Z0-9]{3}$/.test(frameId)) break;
        const frameSize =
          (buf[offset + 3] << 16) | (buf[offset + 4] << 8) | buf[offset + 5];
        offset += 6;
        if (frameSize <= 0 || offset + frameSize > end) break;
        const data = buf.subarray(offset, offset + frameSize);
        offset += frameSize;

        if (frameId === 'TT2') meta.title = decodeText(data.subarray(1), data[0]);
        else if (frameId === 'TP1') meta.artist = decodeText(data.subarray(1), data[0]);
        else if (frameId === 'TAL') meta.album = decodeText(data.subarray(1), data[0]);
      } else {
        if (offset + 10 > end) break;
        const frameId = buf.subarray(offset, offset + 4).toString('latin1');
        if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
        const frameSize =
          version === 4
            ? synchsafeToInt(buf, offset + 4)
            : readUInt32BE(buf, offset + 4);
        offset += 10;
        if (frameSize <= 0 || offset + frameSize > end) break;
        const data = buf.subarray(offset, offset + frameSize);
        offset += frameSize;

        if (frameId === 'TIT2') {
          meta.title = decodeText(data.subarray(1), data[0]) || meta.title;
        } else if (frameId === 'TPE1') {
          meta.artist = decodeText(data.subarray(1), data[0]) || meta.artist;
        } else if (frameId === 'TALB') {
          meta.album = decodeText(data.subarray(1), data[0]) || meta.album;
        } else if (frameId === 'USLT' && data.length > 5 && !meta.lyrics) {
          const encoding = data[0];
          const isWide = encoding === 1 || encoding === 2;
          // 1 byte encoding + 3 bytes language + null-terminated content descriptor + lyrics
          const descEnd = findNullTerminator(data, 4, isWide);
          const textStart = descEnd + (isWide ? 2 : 1);
          if (textStart < data.length) {
            meta.lyrics = decodeText(data.subarray(textStart), encoding);
          }
        } else if (frameId === 'APIC' && data.length > 10 && !meta.coverBuffer) {
          const encoding = data[0];
          const isWide = encoding === 1 || encoding === 2;
          const mimeEnd = findNullTerminator(data, 1, false);
          const mime = data.subarray(1, mimeEnd).toString('latin1') || 'image/jpeg';
          // 1 byte picture type after mime null
          const descStart = mimeEnd + 2;
          const descEnd = findNullTerminator(data, descStart, isWide);
          const imgStart = descEnd + (isWide ? 2 : 1);
          if (imgStart < data.length) {
            meta.hasCover = true;
            meta.coverMime = mime.includes('/') ? mime : 'image/jpeg';
            meta.coverBuffer = Buffer.from(data.subarray(imgStart));
          }
        }
      }
    }
  }

  return meta;
}

export async function readMp3Metadata(filePath, includeCover = false) {
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
    const header = Buffer.alloc(10);
    const { bytesRead } = await handle.read(header, 0, 10, 0);
    if (bytesRead < 10) return null;

    if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
      const tagSize = synchsafeToInt(header, 6);
      // Cap read at 4 MB to avoid reading huge corrupted tags
      const toRead = Math.min(tagSize + 10, 4 * 1024 * 1024);
      const fullTag = Buffer.alloc(toRead);
      await handle.read(fullTag, 0, toRead, 0);
      const parsed = parseId3Buffer(fullTag);
      if (!includeCover) {
        parsed.coverBuffer = null;
      }
      return parsed;
    }

    // Fallback: check ID3v1 at end of file (last 128 bytes)
    const stat = await handle.stat();
    if (stat.size >= 128) {
      const tail = Buffer.alloc(128);
      await handle.read(tail, 0, 128, stat.size - 128);
      if (tail.subarray(0, 3).toString('latin1') === 'TAG') {
        return {
          title: tail.subarray(3, 33).toString('latin1').replace(/\0+$/g, '').trim() || null,
          artist: tail.subarray(33, 63).toString('latin1').replace(/\0+$/g, '').trim() || null,
          album: tail.subarray(63, 93).toString('latin1').replace(/\0+$/g, '').trim() || null,
          lyrics: null,
          hasCover: false,
          coverMime: null,
          coverBuffer: null,
        };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle) await handle.close();
  }
}
