/**
 * Karaoke Lyrics Parser for LRC, SRT, WebVTT, and Plain Text.
 */

function parseClockTime(str) {
  // Supports hh:mm:ss.mmm, hh:mm:ss,mmm, mm:ss.xx
  const clean = str.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

export function parseLrc(raw) {
  const lines = [];
  let offsetSec = 0;

  for (const rawLine of String(raw || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Check [offset:+/-ms]
    const offMatch = trimmed.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (offMatch) {
      offsetSec = parseInt(offMatch[1], 10) / 1000;
      continue;
    }

    // Match all [mm:ss.xx] tags on a line
    const tagRegex = /\[(\d{1,3}:\d{2}(?:[.,]\d{1,3})?)\]/g;
    const timestamps = [];
    let match;
    while ((match = tagRegex.exec(trimmed)) !== null) {
      const t = parseClockTime(match[1]);
      if (t !== null) timestamps.push(t);
    }

    if (timestamps.length > 0) {
      const text = trimmed.replace(tagRegex, '').trim();
      for (const t of timestamps) {
        lines.push({
          time: Math.max(0, t + offsetSec),
          text: text || '♪',
        });
      }
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return { isTimed: lines.length > 0, format: 'lrc', lines };
}

export function parseSrtOrVtt(raw) {
  const normalized = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/^WEBVTT[^\n]*\n*/i, '')
    .trim();

  const blocks = normalized.split(/\r?\n\s*\r?\n/);
  const lines = [];

  for (const block of blocks) {
    const rows = block
      .split(/\r?\n/)
      .map((r) => r.trim())
      .filter(Boolean);
    if (!rows.length) continue;

    let timeRowIdx = rows.findIndex((r) => r.includes('-->'));
    if (timeRowIdx === -1) continue;

    const [startRaw, endRaw] = rows[timeRowIdx].split('-->');
    const start = parseClockTime(startRaw.trim().split(/\s+/)[0]);
    const end = parseClockTime(endRaw.trim().split(/\s+/)[0]);
    const text = rows
      .slice(timeRowIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();

    if (start !== null && text) {
      lines.push({ time: start, end: end ?? undefined, text });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return { isTimed: lines.length > 0, format: 'vtt', lines };
}

export function parsePlainLyrics(raw) {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text, idx) => ({ time: null, index: idx, text }));
  return { isTimed: false, format: 'plain', lines };
}

export function parseLyricsAuto(raw, hintFormat = 'auto') {
  const text = String(raw || '').trim();
  if (!text) return { isTimed: false, format: null, lines: [] };

  if (hintFormat === 'lrc' || /\[\d{1,3}:\d{2}(?:[.,]\d{1,3})?\]/.test(text)) {
    const lrc = parseLrc(text);
    if (lrc.lines.length > 0) return lrc;
  }

  if (
    hintFormat === 'srt' ||
    hintFormat === 'vtt' ||
    /\d{2}:\d{2}[.,]\d{3}\s*-->/.test(text)
  ) {
    const sub = parseSrtOrVtt(text);
    if (sub.lines.length > 0) return sub;
  }

  return parsePlainLyrics(text);
}

export function getActiveLyricIndex(parsed, currentTime, duration = 0) {
  if (!parsed || !parsed.lines.length) return -1;

  if (parsed.isTimed) {
    let active = -1;
    for (let i = 0; i < parsed.lines.length; i++) {
      if (currentTime >= parsed.lines[i].time - 0.08) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }

  // For untimed plain lyrics, gently estimate scroll position from song progress
  if (duration > 0 && currentTime > 0) {
    const ratio = Math.max(0, Math.min(0.999, currentTime / duration));
    return Math.floor(ratio * parsed.lines.length);
  }
  return 0;
}

export function formatLrcTimestamp(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  return `[${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}]`;
}
