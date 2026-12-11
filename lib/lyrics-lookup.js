/**
 * Automatic synced lyrics lookup powered by LRCLIB (https://lrclib.net).
 * Cleans karaoke-specific tags from track titles/artists before querying so
 * karaoke MP3s and videos match official synced LRC lyrics reliably.
 */

const LRCLIB_BASE = 'https://lrclib.net/api';
const USER_AGENT = 'StageBoxKaraoke/1.8.0 (https://github.com/VironVirus/stagebox-karaoke)';

const GENERIC_ARTISTS = new Set([
  '',
  'unknown',
  'unknown artist',
  'local audio',
  'local video',
  'youtube',
  'youtube stream',
  'karaoke',
  'sing king',
  'sing king karaoke',
  'karafun',
  'karafun karaoke',
  'karaoke version',
]);

/**
 * Strips karaoke noise like "(Karaoke Version)", "[Official Video]", "[dQw4w9WgXcQ]",
 * "Sing King", "in the style of ..." from titles & artists for cleaner lyrics searches.
 */
export function cleanLyricsQueryText(raw) {
  return String(raw || '')
    // Strip trailing YouTube ID brackets like [dQw4w9WgXcQ]
    .replace(/\s*\[[A-Za-z0-9_-]{6,20}\]\s*$/g, '')
    // Strip common parenthetical / bracketed karaoke & video tags
    .replace(
      /\s*[\(\[][^\)\]]*(?:karaoke|instrumental|lyrics?|official\s*(?:music\s*)?video|audio|hd|hq|4k|sing\s*king|karafun|with\s*lyrics?|no\s*vocals?|backing\s*track|acoustic\s*karaoke|piano\s*karaoke|lower\s*key|higher\s*key|male\s*key|female\s*key)[^\)\]]*[\)\]]/gi,
      ' '
    )
    // Strip trailing " - Karaoke Version" / "| Karaoke" / "Karaoke" suffix
    .replace(/\s*[-–—|]\s*(?:karaoke(?:\s*version)?|instrumental|sing\s*king|karafun|with\s*lyrics?).*$/i, '')
    .replace(/\b(?:karaoke\s*version|karaoke|instrumental)\b/gi, ' ')
    .replace(/\bin\s+the\s+style\s+of\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function extractSearchFields({ title = '', artist = '' } = {}) {
  let cleanTitle = cleanLyricsQueryText(title);
  let cleanArtist = cleanLyricsQueryText(artist);

  if (GENERIC_ARTISTS.has(cleanArtist.toLowerCase())) {
    cleanArtist = '';
  }

  // If artist is missing and title contains "Artist - Song Title", split it
  if (!cleanArtist && /\s+[-–—]\s+/.test(cleanTitle)) {
    const parts = cleanTitle.split(/\s+[-–—]\s+/);
    if (parts.length >= 2 && parts[0].length <= 60) {
      cleanArtist = parts[0].trim();
      cleanTitle = parts.slice(1).join(' - ').trim();
    }
  }

  return {
    trackName: cleanTitle || String(title || '').trim(),
    artistName: cleanArtist,
  };
}

function pickBestLrclibCandidate(items, { trackName, artistName, duration }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const wantTitle = trackName.toLowerCase();
  const wantArtist = artistName.toLowerCase();
  const wantDuration = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : null;

  let best = null;
  let bestScore = -Infinity;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const synced = typeof item.syncedLyrics === 'string' ? item.syncedLyrics.trim() : '';
    const plain = typeof item.plainLyrics === 'string' ? item.plainLyrics.trim() : '';
    if (!synced && !plain) continue;
    if (item.instrumental && !synced && !plain) continue;

    let score = 0;
    if (synced) score += 100;
    else score += 30;

    const itemTitle = String(item.trackName || item.name || '').toLowerCase();
    const itemArtist = String(item.artistName || '').toLowerCase();

    if (wantTitle && itemTitle === wantTitle) score += 45;
    else if (wantTitle && (itemTitle.includes(wantTitle) || wantTitle.includes(itemTitle))) score += 20;

    if (wantArtist) {
      if (itemArtist === wantArtist) score += 35;
      else if (itemArtist.includes(wantArtist) || wantArtist.includes(itemArtist)) score += 15;
    }

    if (wantDuration && Number.isFinite(Number(item.duration))) {
      const diff = Math.abs(Number(item.duration) - wantDuration);
      if (diff <= 4) score += 25;
      else if (diff <= 12) score += 12;
      else if (diff > 45) score -= 15;
    }

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best;
}

function formatResult(match) {
  if (!match) return null;
  const synced = typeof match.syncedLyrics === 'string' ? match.syncedLyrics.trim() : '';
  const plain = typeof match.plainLyrics === 'string' ? match.plainLyrics.trim() : '';
  if (!synced && !plain) return null;
  return {
    found: true,
    source: 'lrclib',
    synced: Boolean(synced),
    format: synced ? 'lrc' : 'plain',
    text: synced || plain,
    matchedTitle: String(match.trackName || match.name || '').trim(),
    matchedArtist: String(match.artistName || '').trim(),
    duration: Number.isFinite(Number(match.duration)) ? Number(match.duration) : null,
  };
}

/**
 * Look up synced (or plain) lyrics for a song via LRCLIB.
 * Accepts optional `fetchImpl` for deterministic offline unit testing.
 */
export async function lookupLyricsFromLrclib(
  { title = '', artist = '', duration = null } = {},
  { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}
) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch API is unavailable in this Node runtime.');
  }

  const { trackName, artistName } = extractSearchFields({ title, artist });
  if (!trackName) {
    return { found: false, reason: 'missing-title' };
  }

  const doJsonFetch = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  // 1. Try exact match via /api/get when we have both track name and artist
  if (artistName) {
    const getParams = new URLSearchParams({
      track_name: trackName,
      artist_name: artistName,
    });
    if (Number.isFinite(Number(duration)) && Number(duration) > 0) {
      getParams.set('duration', String(Math.round(Number(duration))));
    }
    const exact = await doJsonFetch(`${LRCLIB_BASE}/get?${getParams.toString()}`);
    const formattedExact = formatResult(exact);
    if (formattedExact && formattedExact.synced) {
      return formattedExact;
    }
  }

  // 2. Fallback to /api/search for broader matching (handles slightly different titles/durations)
  const searchParams = new URLSearchParams();
  if (artistName) {
    searchParams.set('track_name', trackName);
    searchParams.set('artist_name', artistName);
  } else {
    searchParams.set('q', trackName);
  }
  let candidates = await doJsonFetch(`${LRCLIB_BASE}/search?${searchParams.toString()}`);

  // 3. If track_name + artist_name search returned empty, try a broader combined q= search
  if ((!Array.isArray(candidates) || candidates.length === 0) && artistName) {
    const broadParams = new URLSearchParams({ q: `${artistName} ${trackName}` });
    candidates = await doJsonFetch(`${LRCLIB_BASE}/search?${broadParams.toString()}`);
  }
  if ((!Array.isArray(candidates) || candidates.length === 0) && artistName) {
    const titleOnlyParams = new URLSearchParams({ q: trackName });
    candidates = await doJsonFetch(`${LRCLIB_BASE}/search?${titleOnlyParams.toString()}`);
  }

  const best = pickBestLrclibCandidate(candidates, { trackName, artistName, duration });
  const formatted = formatResult(best);
  if (formatted) return formatted;

  return { found: false, reason: 'not-found' };
}
