/**
 * Library Tools for large karaoke collections (3,000+ songs):
 *  9. Duplicate Finder (finds duplicate songs saved under different filenames/formats)
 * 10. One-Click Title & Artist Cleanup (removes karaoke/YouTube clutter cleanly)
 * 11. Printable A-Z Songbook Builder (grouped by artist or title for PDF/print)
 */

const CLUTTER_ARTISTS = new Set([
  '',
  'unknown',
  'unknown artist',
  'local audio',
  'local video',
  'youtube',
  'youtube stream',
  'karaoke',
  'karaoke version',
  'sing king',
  'sing king karaoke',
  'karafun',
  'karafun karaoke',
  'cc karaoke',
  'party tyme karaoke',
  'stingray karaoke',
  'zoom karaoke',
  'sunfly karaoke',
]);

// Parenthetical/bracketed clutter phrases to remove while preserving musical descriptors like (Acoustic), (Duet), (Male Key)
const CLUTTER_BRACKET_RE =
  /\s*[\(\[][^\)\]]*(?:karaoke(?:\s*version)?|sing\s*king|karafun|stingray\s*karaoke|party\s*tyme|sunfly|zoom\s*karaoke|official\s*(?:music\s*|lyric\s*)?video|official\s*audio|lyric\s*video|with\s*lyrics?|lyrics?\s*on\s*screen|no\s*vocals?|instrumental(?:\s*version)?|backing\s*track|in\s+the\s+style\s+of|originally\s+performed\s+by|hd\s*karaoke|4k\s*karaoke|hq\s*karaoke|\bhd\b|\bhq\b|\b4k\b|\b1080p\b|\b720p\b|cc\s*karaoke)[^\)\]]*[\)\]]/gi;

// Trailing delimiter + clutter like " - Karaoke Version", " | Sing King Karaoke", " - Official Video"
const TRAILING_CLUTTER_RE =
  /\s*(?:[-–—|•·/]+)\s*(?:karaoke(?:\s*version)?|sing\s*king(?:\s*karaoke)?|karafun(?:\s*karaoke)?|stingray\s*karaoke|party\s*tyme(?:\s*karaoke)?|official\s*(?:music\s*|lyric\s*)?video|official\s*audio|lyric\s*video|with\s*lyrics?|lyrics?|instrumental(?:\s*version)?|hd|hq|4k).*$/i;

// Trailing bare clutter phrases without brackets/dashes, e.g. "Adele Hello Karaoke Version"
const TRAILING_BARE_CLUTTER_RE =
  /\s+(?:karaoke\s+version(?:\s+with\s+lyrics)?|karaoke\s+with\s+lyrics|with\s+lyrics\s+karaoke|sing\s+king\s+karaoke|sing\s+king|karafun\s+karaoke|karafun|official\s+music\s+video|official\s+video|lyric\s+video|karaoke)\s*$/i;

function stripYoutubeIdSuffix(text) {
  return String(text || '').replace(/\s*\[[A-Za-z0-9_-]{6,20}\]\s*$/g, '');
}

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–—|:•·]+|[\s\-–—|:•·]+$/g, '')
    .trim();
}

function cleanSingleField(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // Replace underscores with spaces if the string looks underscore-delimited (no spaces, multiple underscores)
  if (!s.includes(' ') && (s.match(/_/g) || []).length >= 2) {
    s = s.replace(/_/g, ' ');
  }
  s = stripYoutubeIdSuffix(s);
  // Iteratively strip clutter tags from the end/brackets (handles stacked tags like "(Karaoke Version) (HD) [id]")
  for (let pass = 0; pass < 4; pass++) {
    const before = s;
    s = s.replace(CLUTTER_BRACKET_RE, ' ');
    s = s.replace(TRAILING_CLUTTER_RE, '');
    s = s.replace(TRAILING_BARE_CLUTTER_RE, '');
    s = s.replace(/\s*\(\s*\)\s*|\s*\[\s*\]\s*/g, ' ');
    s = normalizeWhitespace(s);
    if (s === before) break;
  }
  return s;
}

/**
 * Cleans karaoke clutter from a track's title and artist.
 * Returns `{ title, artist, changed }`.
 */
export function cleanTrackTitleAndArtist(track = {}) {
  const origTitle = String(track.title || '').trim();
  const origArtist = String(track.artist || '').trim();

  let nextTitle = cleanSingleField(origTitle);
  let nextArtist = cleanSingleField(origArtist);

  const artistIsClutter = CLUTTER_ARTISTS.has(nextArtist.toLowerCase());
  if (artistIsClutter) {
    nextArtist = '';
  }

  // If title still contains "Artist - Song" and artist was clutter/empty, split cleanly!
  if (!nextArtist && /\s+[-–—]\s+/.test(nextTitle)) {
    const parts = nextTitle.split(/\s+[-–—]\s+/);
    if (parts.length >= 2 && parts[0].trim().length >= 2 && parts[0].trim().length <= 60) {
      const candidateArtist = cleanSingleField(parts[0]);
      const candidateTitle = cleanSingleField(parts.slice(1).join(' - '));
      if (candidateArtist && candidateTitle && !CLUTTER_ARTISTS.has(candidateArtist.toLowerCase())) {
        nextArtist = candidateArtist;
        nextTitle = candidateTitle;
      }
    }
  }

  // Fallback if cleaning somehow stripped everything (e.g. a file literally named "Karaoke.mp4")
  if (!nextTitle) nextTitle = origTitle;
  if (!nextArtist) {
    // Keep original artist only if it wasn't pure karaoke channel clutter, otherwise use a clean fallback
    nextArtist = artistIsClutter ? (track.isYoutubeStream ? 'YouTube' : 'Unknown Artist') : origArtist;
  }

  const changed = nextTitle !== origTitle || nextArtist !== origArtist;
  return {
    title: nextTitle,
    artist: nextArtist,
    changed,
  };
}

/**
 * Generates a preview list of tracks whose title or artist would be improved by Title Cleanup.
 */
export function previewTitleCleanup(tracks = []) {
  const items = [];
  for (const track of tracks) {
    if (!track || !track.id) continue;
    const cleaned = cleanTrackTitleAndArtist(track);
    if (!cleaned.changed) continue;
    items.push({
      id: track.id,
      fileName: track.fileName || '',
      format: track.format || '',
      oldTitle: String(track.title || ''),
      oldArtist: String(track.artist || ''),
      newTitle: cleaned.title,
      newArtist: cleaned.artist,
    });
  }
  items.sort((a, b) => a.newTitle.localeCompare(b.newTitle));
  return items;
}

function canonicalTokens(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(?:feat|ft|featuring)\.?\b/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok && tok !== 'the' && tok !== 'a' && tok !== 'an');
}

function canonicalString(text) {
  return canonicalTokens(text).join(' ');
}

const NON_SONG_TITLES = new Set(['youtube video', 'private video', 'deleted video', 'unavailable video', 'untitled', 'unknown']);

/** A conservative key for spotting the same song before a YouTube import. */
export function songMatchKey(track = {}) {
  const cleaned = cleanTrackTitleAndArtist(track);
  const title = canonicalString(cleaned.title);
  if (NON_SONG_TITLES.has(title)) return '';
  const artist = CLUTTER_ARTISTS.has(cleaned.artist.toLowerCase()) ? '' : canonicalString(cleaned.artist);
  if (artist && title) return `song:${canonicalTokens(`${artist} ${title}`).sort().join(' ')}`;
  // A single generic word is too weak to call a song a duplicate.
  if (title.split(' ').length >= 2 && title.length >= 8) return `song:${canonicalTokens(title).sort().join(' ')}`;
  return '';
}

function trackQualityScore(track) {
  let score = 0;
  if (track.available !== false) score += 1000;
  if (!track.isYoutubeStream) score += 400;
  if (track.mediaType === 'video') score += 200;
  else if (track.mediaType === 'audio') score += 120;
  if (track.favorite) score += 60;
  if (track.hasLyrics) score += 40;
  if (Number(track.duration) > 0) score += 20;
  // Slightly prefer larger files (higher video/audio bitrate) up to +50 pts
  const sizeMb = Number(track.size) > 0 ? Number(track.size) / (1024 * 1024) : 0;
  score += Math.min(50, Math.round(sizeMb));
  return score;
}

/**
 * Finds groups of duplicate songs across the library (even under different filenames,
 * karaoke channel tags, or MP4 vs MP3 formats) in O(N) time using union-find.
 */
export function findDuplicateGroups(tracks = []) {
  const list = Array.isArray(tracks) ? tracks.filter((t) => t && t.id) : [];
  if (list.length < 2) return [];

  const n = list.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const keyBuckets = new Map(); // key -> first index
  const registerKey = (key, idx) => {
    if (!key) return;
    const existing = keyBuckets.get(key);
    if (existing !== undefined) {
      union(existing, idx);
    } else {
      keyBuckets.set(key, idx);
    }
  };

  const cleanedMeta = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = list[i];
    const cleaned = cleanTrackTitleAndArtist(t);
    cleanedMeta[i] = cleaned;

    const normTitle = canonicalString(cleaned.title);
    const artistIsGeneric = CLUTTER_ARTISTS.has(cleaned.artist.toLowerCase());
    const normArtist = artistIsGeneric ? '' : canonicalString(cleaned.artist);

    if (normArtist && normTitle) {
      // Exact artist + title match (order-independent to catch "Artist - Song" vs "Song - Artist")
      const orderedPair = [normArtist, normTitle].sort().join('::');
      registerKey(`pair:${orderedPair}`, i);

      // Combined bag of tokens (catches "Artist - Song" vs track with Unknown Artist and title "Artist Song")
      const combined = canonicalTokens(`${normArtist} ${normTitle}`).sort().join(' ');
      if (combined.length >= 7 && combined.includes(' ')) {
        registerKey(`bag:${combined}`, i);
      }
    } else if (normTitle) {
      // Title-only match (either exact cleaned title or combined bag when title contains artist name)
      if (normTitle.length >= 4) {
        registerKey(`title:${normTitle}`, i);
      }
      const bag = canonicalTokens(normTitle).sort().join(' ');
      if (bag.length >= 7 && bag.includes(' ')) {
        registerKey(`bag:${bag}`, i);
      }
    }

    // Same YouTube ID downloaded twice under different filenames
    const ytMatch = String(t.fileName || '').match(/\[([A-Za-z0-9_-]{11})\]/);
    const ytId = t.youtubeId || (ytMatch ? ytMatch[1] : '');
    if (ytId) {
      registerKey(`yt:${ytId}`, i);
    }
  }

  // Collect union-find groups with >= 2 tracks
  const clusters = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    let arr = clusters.get(root);
    if (!arr) {
      arr = [];
      clusters.set(root, arr);
    }
    arr.push(i);
  }

  const groups = [];
  for (const indices of clusters.values()) {
    if (indices.length < 2) continue;

    // Sort tracks inside each group by quality descending so index 0 is the recommended keep
    indices.sort((a, b) => {
      const diff = trackQualityScore(list[b]) - trackQualityScore(list[a]);
      if (diff !== 0) return diff;
      return String(list[a].fileName || '').localeCompare(String(list[b].fileName || ''));
    });

    const recommendedKeepId = list[indices[0]].id;
    const displayMeta = cleanedMeta[indices[0]];
    const displayTitle =
      displayMeta.artist && !CLUTTER_ARTISTS.has(displayMeta.artist.toLowerCase())
        ? `${displayMeta.artist} — ${displayMeta.title}`
        : displayMeta.title;

    groups.push({
      groupKey: `dup_${recommendedKeepId}`,
      displayTitle,
      recommendedKeepId,
      tracks: indices.map((idx) => {
        const t = list[idx];
        return {
          id: t.id,
          title: t.title,
          artist: t.artist,
          fileName: t.fileName || '',
          format: t.format || '',
          mediaType: t.mediaType || '',
          size: Number(t.size) || 0,
          duration: Number(t.duration) || null,
          path: t.path || null,
          sourceFolder: t.sourceFolder || null,
          isYoutubeStream: Boolean(t.isYoutubeStream),
          favorite: Boolean(t.favorite),
          hasLyrics: Boolean(t.hasLyrics),
          available: t.available !== false,
          recommended: t.id === recommendedKeepId,
        };
      }),
    });
  }

  groups.sort((a, b) => b.tracks.length - a.tracks.length || a.displayTitle.localeCompare(b.displayTitle));
  return groups;
}

/**
 * Builds A-Z grouped songbook data ready for printing or PDF export.
 */
export function buildSongbookData(
  tracks = [],
  { sort = 'artist', format = 'all', partyTitle = '', viewUrl = '', qrSvg = '' } = {}
) {
  const sortMode = sort === 'title' ? 'title' : 'artist';
  const formatMode = ['video', 'audio', 'all'].includes(format) ? format : 'all';

  const filtered = (Array.isArray(tracks) ? tracks : [])
    .filter((t) => {
      if (!t || !t.id || t.available === false) return false;
      if (formatMode === 'video' && t.mediaType !== 'video') return false;
      if (formatMode === 'audio' && t.mediaType !== 'audio') return false;
      return true;
    })
    .map((t) => {
      const cleaned = cleanTrackTitleAndArtist(t);
      const rawArtist = String(t.artist || '').trim();
      const artist = CLUTTER_ARTISTS.has(rawArtist.toLowerCase()) ? cleaned.artist : rawArtist;
      return {
        id: t.id,
        title: String(t.title || cleaned.title || 'Untitled').trim(),
        artist: artist || 'Unknown Artist',
        format: String(t.format || 'MEDIA').toUpperCase(),
        duration: Number(t.duration) > 0 ? Number(t.duration) : null,
      };
    });

  filtered.sort((a, b) => {
    if (sortMode === 'title') {
      return a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist);
    }
    const aUnknown = CLUTTER_ARTISTS.has(a.artist.toLowerCase());
    const bUnknown = CLUTTER_ARTISTS.has(b.artist.toLowerCase());
    if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
    return a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
  });

  const sectionsMap = new Map();
  const artistSet = new Set();

  for (const item of filtered) {
    if (!CLUTTER_ARTISTS.has(item.artist.toLowerCase())) {
      artistSet.add(item.artist.toLowerCase());
    }
    const primary = sortMode === 'title' ? item.title : item.artist;
    const stripped = primary.replace(/^(?:the|a|an)\s+/i, '').trim() || primary;
    const firstChar = stripped.charAt(0).toUpperCase();
    const letter = /^[A-Z]$/.test(firstChar) ? firstChar : '#';
    let bucket = sectionsMap.get(letter);
    if (!bucket) {
      bucket = [];
      sectionsMap.set(letter, bucket);
    }
    bucket.push(item);
  }

  const letters = [...sectionsMap.keys()].sort((a, b) => {
    if (a === '#') return 1;
    if (b === '#') return -1;
    return a.localeCompare(b);
  });

  return {
    partyTitle: String(partyTitle || '').trim() || 'StageBox Karaoke Songbook',
    sort: sortMode,
    format: formatMode,
    totalTracks: filtered.length,
    totalArtists: artistSet.size,
    generatedAt: new Date().toISOString(),
    viewUrl: String(viewUrl || ''),
    qrSvg: String(qrSvg || ''),
    sections: letters.map((letter) => ({
      letter,
      items: sectionsMap.get(letter),
    })),
  };
}
