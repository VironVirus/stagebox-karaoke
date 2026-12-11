import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { applyFairPlayRotation } from './rotation.js';

const DEFAULT_STATE = {
  folders: [], // [{ path, name, addedAt, lastScannedAt, trackCount }]
  tracks: {}, // { [id]: trackMeta }
  queue: [], // [{ queueId, trackId, singer, addedAt }]
  requests: [], // [{ requestId, trackId, singer, requestedAt }]
  playlists: [], // [{ id, name, items: [{ itemId, trackId, singer }], createdAt, updatedAt }]
  history: [], // [{ trackId, title, artist, format, singer, playedAt }]
  customLyrics: {}, // { [trackId]: { text, format, updatedAt } }
  trackAudioPrefs: {}, // { [trackId]: { semitones, tempo, vocalCut, updatedAt } }
  settings: {
    countdownSeconds: 7,
    autoAdvance: true,
    loopQueue: false,
    volume: 0.9,
    tvSpoilerFree: true, // Hide upcoming songs & next title on HDMI TV
    tvShowNowPlaying: true,
    tvShowRotationBoard: true, // Show upcoming singer rotation on TV (song titles stay hidden)
    tvShowJoinQr: true, // Show "Scan to Join Songbook" QR code on TV idle screen
    tvShowReactions: true, // Float live guest emoji reactions across the TV stage
    autoLyricsLookup: true, // Automatically look up synced lyrics via LRCLIB for MP3s
    funScoringEnabled: true, // Show fun karaoke score card when singing with Live Mic
    autoOpenTvOnExternal: true, // Auto-open/snap HDMI TV window when an external TV is connected
    globalMediaKeys: true, // Enable hardware Play/Pause/Next media keys in desktop app
    partyTitle: '', // Optional party branding shown on HDMI TV idle screen
    remotePin: '', // Optional 4-digit PIN for remote control access
    allowRemoteDownloads: true, // Allow connected phones to trigger YouTube downloads
    allowGuestRequests: true, // Allow view-only guests to request songs for host approval
    allowGuestYoutubeRequests: true, // Allow guests to search & request YouTube stream tracks from phones
    audioOutputDeviceId: '', // Selected audio output device ID (e.g., HDMI TV speakers)
    volumeNormalization: true, // Auto-level track volumes using bundled ffmpeg loudness analysis
    fairPlayRotation: false, // Auto-interleave singers in the queue
    bgMusicEnabled: false, // Fade in chill/party background music between songs
    bgMusicOnlyBetweenSongs: true, // When true, BG music ONLY plays during breaks between queued songs (never loops forever when idle/paused)
    bgMusicSource: 'lounge', // 'custom' | 'lounge' | 'library' | 'playlist:<id>'
    bgMusicVolume: 0.25, // 0.05..0.8
    bgMusicTracks: [], // Ordered list of custom MP3/MP4 trackIds for intermission playback
    bgMusicOrder: 'sequential', // 'sequential' (In Line) | 'shuffle' (Shuffle)
    bgMusicBreakSeconds: 7, // Unified intermission break duration (seconds) between queued songs
  },
};

function makeUid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export class KaraokeStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.stateFile = path.join(this.dataDir, 'state.json');
    this.recoveryFile = path.join(this.dataDir, 'state.json.bak');
    this.uploadsDir = path.join(this.dataDir, 'uploads');
    this.state = structuredClone(DEFAULT_STATE);
    this._savePromise = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.uploadsDir, { recursive: true });
    let parsed = null;
    let recoveredFromBackup = false;
    for (const file of [this.stateFile, this.recoveryFile]) {
      try {
        parsed = JSON.parse(await fs.readFile(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          recoveredFromBackup = file === this.recoveryFile;
          break;
        }
        parsed = null;
      } catch {
        // Try the last known good copy if the main state file is damaged.
      }
    }
    if (parsed) {
      if (recoveredFromBackup) {
        const recoveryTmp = `${this.stateFile}.recover`;
        await fs.copyFile(this.recoveryFile, recoveryTmp);
        await fs.rename(recoveryTmp, this.stateFile);
      }
      this.state = {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
        playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
        trackAudioPrefs:
          parsed.trackAudioPrefs && typeof parsed.trackAudioPrefs === 'object' && !Array.isArray(parsed.trackAudioPrefs)
            ? parsed.trackAudioPrefs
            : {},
        settings: {
          ...DEFAULT_STATE.settings,
          ...(parsed.settings || {}),
        },
      };
    } else {
      await this.save();
    }
    return this.state;
  }

  save() {
    const snapshot = JSON.stringify(this.state, null, 2);
    this._savePromise = this._savePromise.then(async () => {
      const tmp = `${this.stateFile}.tmp`;
      await fs.writeFile(tmp, snapshot, 'utf8');
      await fs.copyFile(this.stateFile, this.recoveryFile).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      await fs.rename(tmp, this.stateFile);
    });
    return this._savePromise;
  }

  getPublicState({ includePin = false } = {}) {
    const tracksList = Object.values(this.state.tracks).sort((a, b) =>
      a.title.localeCompare(b.title)
    );
    const settingsCopy = { ...this.state.settings };
    const hasPin = Boolean(settingsCopy.remotePin);
    if (!includePin) {
      delete settingsCopy.remotePin;
    }
    return {
      folders: this.state.folders,
      tracks: tracksList,
      queue: this.state.queue,
      requests: this.state.requests,
      playlists: this.state.playlists,
      history: this.state.history.slice(0, 50),
      trackAudioPrefs: this.state.trackAudioPrefs || {},
      settings: {
        ...settingsCopy,
        hasPin,
      },
    };
  }

  upsertTracks(tracks) {
    let added = 0;
    for (const track of tracks) {
      const existing = this.state.tracks[track.id];
      if (!existing) added++;
      this.state.tracks[track.id] = {
        ...existing,
        ...track,
        title: existing?.titleEdited ? existing.title : track.title,
        artist: existing?.titleEdited ? existing.artist : track.artist,
        titleEdited: Boolean(existing?.titleEdited || track.titleEdited),
        duration: existing?.duration ?? track.duration ?? null,
        loudnessDb: existing?.loudnessDb ?? track.loudnessDb ?? null,
        maxDb: existing?.maxDb ?? track.maxDb ?? null,
        normGain: existing?.normGain ?? track.normGain ?? null,
        favorite: Boolean(existing?.favorite ?? track.favorite ?? false),
        tags: Array.isArray(existing?.tags)
          ? existing.tags
          : Array.isArray(track.tags)
            ? track.tags
            : [],
        hasLyrics: Boolean(
          track.hasLyrics || this.state.customLyrics[track.id]?.text
        ),
        available: true,
        addedAt: existing?.addedAt ?? track.addedAt ?? Date.now(),
      };
    }
    return added;
  }

  addFolder(folderPath, tracks, { isDefault = false } = {}) {
    const resolved = path.resolve(folderPath);
    const currentIds = new Set(tracks.map((t) => t.id));
    const added = this.upsertTracks(tracks);

    // Keep queued and playlist songs visible when a drive is unplugged or a file moves.
    // Unreferenced files are still pruned from the library.
    let pruned = 0;
    const prunedIds = new Set();
    const neededIds = new Set([
      ...this.state.queue.map((item) => item.trackId),
      ...this.state.requests.map((item) => item.trackId),
      ...this.state.playlists.flatMap((list) => list.items.map((item) => item.trackId)),
    ]);
    for (const [id, tr] of Object.entries(this.state.tracks)) {
      if (tr.sourceFolder === resolved && !currentIds.has(id)) {
        if (neededIds.has(id)) {
          tr.available = false;
          continue;
        }
        prunedIds.add(id);
        delete this.state.tracks[id];
        pruned++;
      }
    }
    if (prunedIds.size > 0) {
      this.state.queue = this.state.queue.filter((q) => !prunedIds.has(q.trackId));
      this.state.requests = this.state.requests.filter((r) => !prunedIds.has(r.trackId));
      for (const pl of this.state.playlists) {
        pl.items = pl.items.filter((it) => !prunedIds.has(it.trackId));
      }
      if (Array.isArray(this.state.settings.bgMusicTracks)) {
        this.state.settings.bgMusicTracks = this.state.settings.bgMusicTracks.filter(
          (id) => !prunedIds.has(id)
        );
      }
    }

    const idx = this.state.folders.findIndex((f) => f.path === resolved);
    const folderEntry = {
      path: resolved,
      name: path.basename(resolved) || resolved,
      isDefault: Boolean(isDefault || (idx >= 0 && this.state.folders[idx].isDefault)),
      addedAt: idx >= 0 ? this.state.folders[idx].addedAt : Date.now(),
      lastScannedAt: Date.now(),
      trackCount: tracks.length,
    };
    if (idx >= 0) this.state.folders[idx] = folderEntry;
    else if (folderEntry.isDefault) this.state.folders.unshift(folderEntry);
    else this.state.folders.push(folderEntry);
    return { folder: folderEntry, addedCount: added, prunedCount: pruned, totalInFolder: tracks.length };
  }

  relinkTrack(trackId, replacement) {
    const original = this.state.tracks[trackId];
    if (!original || !replacement?.id || !replacement.path) return null;
    const nextId = replacement.id;
    const existing = this.state.tracks[nextId];
    this.state.tracks[nextId] = (existing && nextId !== trackId) ? {
      ...existing,
      favorite: Boolean(existing.favorite || original.favorite),
      tags: this.sanitizeTags([...(existing.tags || []), ...(original.tags || [])]),
      hasLyrics: Boolean(existing.hasLyrics || original.hasLyrics || this.state.customLyrics[trackId]?.text),
    } : {
      ...original,
      ...replacement,
      title: original.title,
      artist: original.artist,
      favorite: original.favorite,
      tags: original.tags,
      hasLyrics: Boolean(original.hasLyrics || replacement.hasLyrics || this.state.customLyrics[trackId]?.text),
      available: true,
    };
    this.state.tracks[nextId].available = true;
    if (nextId !== trackId) {
      for (const item of this.state.queue) if (item.trackId === trackId) item.trackId = nextId;
      for (const item of this.state.requests) if (item.trackId === trackId) item.trackId = nextId;
      for (const list of this.state.playlists) {
        for (const item of list.items) if (item.trackId === trackId) item.trackId = nextId;
      }
      if (Array.isArray(this.state.settings.bgMusicTracks)) {
        this.state.settings.bgMusicTracks = this.state.settings.bgMusicTracks.map((id) => id === trackId ? nextId : id);
      }
      if (this.state.customLyrics[trackId] && !this.state.customLyrics[nextId]) {
        this.state.customLyrics[nextId] = this.state.customLyrics[trackId];
      }
      delete this.state.customLyrics[trackId];
      if (this.state.trackAudioPrefs?.[trackId] && !this.state.trackAudioPrefs[nextId]) {
        this.state.trackAudioPrefs[nextId] = this.state.trackAudioPrefs[trackId];
      }
      if (this.state.trackAudioPrefs) delete this.state.trackAudioPrefs[trackId];
      delete this.state.tracks[trackId];
    }
    return this.state.tracks[nextId];
  }

  removeFolder(folderPath) {
    const resolved = path.resolve(folderPath);
    this.state.folders = this.state.folders.filter((f) => f.path !== resolved);
    const removedIds = new Set();
    for (const [id, track] of Object.entries(this.state.tracks)) {
      if (track.sourceFolder === resolved) {
        removedIds.add(id);
        delete this.state.tracks[id];
      }
    }
    this.state.queue = this.state.queue.filter((q) => !removedIds.has(q.trackId));
    this.state.requests = this.state.requests.filter((r) => !removedIds.has(r.trackId));
    for (const pl of this.state.playlists) {
      pl.items = pl.items.filter((it) => !removedIds.has(it.trackId));
    }
    if (Array.isArray(this.state.settings.bgMusicTracks)) {
      this.state.settings.bgMusicTracks = this.state.settings.bgMusicTracks.filter(
        (id) => !removedIds.has(id)
      );
    }
    return removedIds.size;
  }

  removeTrack(trackId) {
    if (!this.state.tracks[trackId]) return false;
    delete this.state.tracks[trackId];
    this.state.queue = this.state.queue.filter((q) => q.trackId !== trackId);
    this.state.requests = this.state.requests.filter((r) => r.trackId !== trackId);
    for (const pl of this.state.playlists) {
      pl.items = pl.items.filter((it) => it.trackId !== trackId);
    }
    if (Array.isArray(this.state.settings.bgMusicTracks)) {
      this.state.settings.bgMusicTracks = this.state.settings.bgMusicTracks.filter(
        (id) => id !== trackId
      );
    }
    return true;
  }

  updateTrackDuration(trackId, duration) {
    if (this.state.tracks[trackId] && Number.isFinite(duration) && duration > 0) {
      this.state.tracks[trackId].duration = duration;
    }
  }

  updateTrackLoudness(trackId, { loudnessDb, maxDb, normGain }) {
    if (!this.state.tracks[trackId]) return null;
    if (Number.isFinite(loudnessDb)) this.state.tracks[trackId].loudnessDb = loudnessDb;
    if (Number.isFinite(maxDb)) this.state.tracks[trackId].maxDb = maxDb;
    if (Number.isFinite(normGain)) this.state.tracks[trackId].normGain = normGain;
    return this.state.tracks[trackId];
  }

  sanitizeTags(rawTags) {
    const arr = Array.isArray(rawTags)
      ? rawTags
      : typeof rawTags === 'string'
        ? rawTags.split(',')
        : [];
    const seen = new Set();
    const out = [];
    for (const raw of arr) {
      const clean = String(raw || '').trim().slice(0, 28);
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= 8) break;
    }
    return out;
  }

  exportBackup() {
    const trackMeta = {};
    for (const [id, t] of Object.entries(this.state.tracks)) {
      if (t.favorite || t.titleEdited || (Array.isArray(t.tags) && t.tags.length > 0)) {
        trackMeta[id] = {
          title: t.title,
          artist: t.artist,
          titleEdited: Boolean(t.titleEdited),
          favorite: Boolean(t.favorite),
          tags: Array.isArray(t.tags) ? t.tags : [],
        };
      }
    }
    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      playlists: this.state.playlists,
      customLyrics: this.state.customLyrics,
      trackAudioPrefs: this.state.trackAudioPrefs || {},
      trackMeta,
      settings: {
        ...this.state.settings,
        remotePin: '', // never export PIN in plaintext backups
      },
    };
  }

  importBackup(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid backup file format');
    }
    if (Array.isArray(payload.playlists)) {
      const existingIds = new Set(this.state.playlists.map((p) => p.id));
      for (const pl of payload.playlists) {
        if (!pl || !pl.name) continue;
        if (pl.id && existingIds.has(pl.id)) {
          this.updatePlaylist(pl.id, { name: pl.name, items: pl.items || [] });
        } else {
          this.createPlaylist({ name: pl.name, items: pl.items || [] });
        }
      }
    }
    if (payload.customLyrics && typeof payload.customLyrics === 'object') {
      for (const [tid, lyr] of Object.entries(payload.customLyrics)) {
        if (lyr && typeof lyr.text === 'string') {
          this.setCustomLyrics(tid, lyr.text, lyr.format || 'auto');
        }
      }
    }
    if (payload.trackAudioPrefs && typeof payload.trackAudioPrefs === 'object') {
      for (const [tid, prefs] of Object.entries(payload.trackAudioPrefs)) {
        if (prefs && typeof prefs === 'object') {
          this.setTrackAudioPrefs(tid, prefs);
        }
      }
    }
    if (payload.trackMeta && typeof payload.trackMeta === 'object') {
      for (const [tid, meta] of Object.entries(payload.trackMeta)) {
        const tr = this.state.tracks[tid];
        if (!tr || !meta) continue;
        if (typeof meta.favorite === 'boolean') tr.favorite = meta.favorite;
        if (Array.isArray(meta.tags)) tr.tags = this.sanitizeTags(meta.tags);
        if (meta.titleEdited && typeof meta.title === 'string' && meta.title.trim()) {
          tr.title = meta.title.trim().slice(0, 200);
          if (typeof meta.artist === 'string' && meta.artist.trim()) {
            tr.artist = meta.artist.trim().slice(0, 120);
          }
          tr.titleEdited = true;
        }
      }
    }
    if (payload.settings && typeof payload.settings === 'object') {
      const safeSettings = { ...payload.settings };
      delete safeSettings.remotePin;
      this.updateSettings(safeSettings);
    }
    return true;
  }

  // === LIBRARY TOOLS: TITLE CLEANUP & DUPLICATE MERGE ===
  applyTitleCleanups(updates = []) {
    let updatedCount = 0;
    for (const item of Array.isArray(updates) ? updates : []) {
      const id = String(item?.id || '');
      const tr = this.state.tracks[id];
      if (!tr) continue;
      const nextTitle = typeof item.title === 'string' ? item.title.trim().slice(0, 200) : '';
      const nextArtist = typeof item.artist === 'string' ? item.artist.trim().slice(0, 120) : '';
      if (!nextTitle) continue;
      if (nextTitle !== tr.title || (nextArtist && nextArtist !== tr.artist)) {
        tr.title = nextTitle;
        if (nextArtist) tr.artist = nextArtist;
        tr.titleEdited = true;
        updatedCount += 1;
      }
    }
    return { updatedCount };
  }

  resolveDuplicateGroup({ keepId, removeIds = [] }) {
    const keepTrack = this.state.tracks[keepId];
    if (!keepTrack) return { error: 'Keep track not found in library' };

    const uniqueRemoveIds = [
      ...new Set(
        (Array.isArray(removeIds) ? removeIds : [])
          .map((id) => String(id || '').trim())
          .filter((id) => id && id !== keepId && this.state.tracks[id])
      ),
    ];
    if (uniqueRemoveIds.length === 0) {
      return { keptTrack: keepTrack, removedTracks: [] };
    }

    const removedTracks = [];
    for (const remId of uniqueRemoveIds) {
      const rem = this.state.tracks[remId];
      if (!rem) continue;

      // Merge metadata cleanly onto the kept track so nothing is lost
      if (rem.favorite) keepTrack.favorite = true;
      if (Array.isArray(rem.tags) && rem.tags.length > 0) {
        keepTrack.tags = this.sanitizeTags([...(keepTrack.tags || []), ...rem.tags]);
      }
      if (!this.state.customLyrics[keepId]?.text && this.state.customLyrics[remId]?.text) {
        this.state.customLyrics[keepId] = this.state.customLyrics[remId];
        keepTrack.hasLyrics = true;
      }
      delete this.state.customLyrics[remId];

      if (!this.state.trackAudioPrefs?.[keepId] && this.state.trackAudioPrefs?.[remId]) {
        this.state.trackAudioPrefs[keepId] = this.state.trackAudioPrefs[remId];
      }
      if (this.state.trackAudioPrefs) delete this.state.trackAudioPrefs[remId];

      // Repoint queue, guest requests, playlists & background music to the kept track
      for (const item of this.state.queue) {
        if (item.trackId === remId) item.trackId = keepId;
      }
      for (const req of this.state.requests) {
        if (req.type !== 'youtube' && req.trackId === remId) req.trackId = keepId;
      }
      for (const pl of this.state.playlists) {
        for (const item of pl.items) {
          if (item.trackId === remId) item.trackId = keepId;
        }
      }
      if (Array.isArray(this.state.settings.bgMusicTracks)) {
        const mapped = this.state.settings.bgMusicTracks.map((id) => (id === remId ? keepId : id));
        this.state.settings.bgMusicTracks = [...new Set(mapped)];
      }

      removedTracks.push({
        id: rem.id,
        title: rem.title,
        fileName: rem.fileName || '',
        path: rem.path || null,
        sourceFolder: rem.sourceFolder || null,
      });
      delete this.state.tracks[remId];
    }

    return { keptTrack: keepTrack, removedTracks };
  }

  // === PER-SONG AUDIO SETTINGS (KEY, TEMPO, VOCAL CUT) ===
  getTrackAudioPrefs(trackId) {
    const saved = this.state.trackAudioPrefs?.[trackId];
    if (!saved) return { semitones: 0, tempo: 1, vocalCut: 0 };
    return {
      semitones: Number.isFinite(Number(saved.semitones)) ? Math.max(-6, Math.min(6, Math.round(Number(saved.semitones)))) : 0,
      tempo: Number.isFinite(Number(saved.tempo)) ? Math.max(0.75, Math.min(1.25, Math.round(Number(saved.tempo) * 20) / 20)) : 1,
      vocalCut: Number.isFinite(Number(saved.vocalCut)) ? Math.max(0, Math.min(100, Math.round(Number(saved.vocalCut)))) : 0,
    };
  }

  setTrackAudioPrefs(trackId, patch = {}) {
    const id = String(trackId || '').trim();
    if (!id) return null;
    if (!this.state.trackAudioPrefs || typeof this.state.trackAudioPrefs !== 'object') {
      this.state.trackAudioPrefs = {};
    }
    const prev = this.getTrackAudioPrefs(id);
    const semitones =
      patch.semitones !== undefined && Number.isFinite(Number(patch.semitones))
        ? Math.max(-6, Math.min(6, Math.round(Number(patch.semitones))))
        : prev.semitones;
    const tempo =
      patch.tempo !== undefined && Number.isFinite(Number(patch.tempo))
        ? Math.max(0.75, Math.min(1.25, Math.round(Number(patch.tempo) * 20) / 20))
        : prev.tempo;
    const vocalCut =
      patch.vocalCut !== undefined && Number.isFinite(Number(patch.vocalCut))
        ? Math.max(0, Math.min(100, Math.round(Number(patch.vocalCut))))
        : prev.vocalCut;

    if (semitones === 0 && Math.abs(tempo - 1) < 0.001 && vocalCut === 0) {
      delete this.state.trackAudioPrefs[id];
      return { semitones: 0, tempo: 1, vocalCut: 0, isDefault: true };
    }
    const entry = { semitones, tempo, vocalCut, updatedAt: Date.now() };
    this.state.trackAudioPrefs[id] = entry;
    return entry;
  }

  // === YOUTUBE STREAM TRACK BUILDER ===
  upsertYoutubeStreamTrack({ videoId, title = '', artist = '', channel = '', duration = null, thumbnail = '' }) {
    const cleanId = String(videoId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(cleanId)) return null;
    const trackId = `yt_${cleanId}`;
    const cleanTitle = String(title || '').trim().slice(0, 200) || `YouTube Video (${cleanId})`;
    const cleanArtist = String(artist || channel || '').trim().slice(0, 120) || 'YouTube Stream';
    const streamTrack = {
      id: trackId,
      fileName: `${cleanTitle}.youtube`,
      path: null,
      sourceFolder: null,
      title: cleanTitle,
      artist: cleanArtist,
      album: 'YouTube Live Stream',
      mediaType: 'video',
      format: 'YT',
      size: 0,
      duration: Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : null,
      hasCover: false,
      hasLyrics: false,
      isYoutubeStream: true,
      youtubeId: cleanId,
      youtubeUrl: `https://www.youtube.com/watch?v=${cleanId}`,
      thumbnail: String(thumbnail || '').trim() || `https://i.ytimg.com/vi/${cleanId}/mqdefault.jpg`,
      available: true,
      addedAt: Date.now(),
    };
    this.upsertTracks([streamTrack]);
    return this.state.tracks[trackId];
  }

  // === GUEST SONG REQUESTS (HOST APPROVAL — LOCAL & YOUTUBE STREAM) ===
  addRequest({ trackId, type = 'local', videoId = '', youtubeId = '', title = '', artist = '', channel = '', duration = null, thumbnail = '', singer = '' }) {
    const cleanSinger = String(singer || '').trim().slice(0, 60);
    if (this.state.requests.length >= 20) {
      return { error: 'Request queue is full — wait for the host to approve a few songs.' };
    }

    const ytId = String(youtubeId || videoId || '').trim();
    if (type === 'youtube' || (!trackId && ytId)) {
      if (!/^[A-Za-z0-9_-]{6,20}$/.test(ytId)) {
        return { error: 'Invalid YouTube video ID' };
      }
      const duplicate = this.state.requests.find(
        (r) => r.type === 'youtube' && r.youtubeId === ytId && r.singer.toLowerCase() === cleanSinger.toLowerCase()
      );
      if (duplicate) {
        return { request: duplicate, duplicate: true };
      }
      const reqItem = {
        requestId: makeUid('req'),
        type: 'youtube',
        trackId: `yt_${ytId}`,
        youtubeId: ytId,
        title: String(title || '').trim().slice(0, 200) || `YouTube Video (${ytId})`,
        artist: String(artist || channel || '').trim().slice(0, 120) || 'YouTube Stream',
        duration: Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : null,
        thumbnail: String(thumbnail || '').trim() || `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`,
        singer: cleanSinger,
        requestedAt: Date.now(),
      };
      this.state.requests.push(reqItem);
      return { request: reqItem, duplicate: false };
    }

    if (!trackId || !this.state.tracks[trackId]) return { error: 'Track not found' };
    const duplicate = this.state.requests.find(
      (r) => r.type !== 'youtube' && r.trackId === trackId && r.singer.toLowerCase() === cleanSinger.toLowerCase()
    );
    if (duplicate) {
      return { request: duplicate, duplicate: true };
    }
    const reqItem = {
      requestId: makeUid('req'),
      type: 'local',
      trackId: String(trackId),
      singer: cleanSinger,
      requestedAt: Date.now(),
    };
    this.state.requests.push(reqItem);
    return { request: reqItem, duplicate: false };
  }

  approveRequest(requestId, { playNext = false, currentSinger = '' } = {}) {
    const idx = this.state.requests.findIndex((r) => r.requestId === requestId);
    if (idx === -1) return null;
    const [reqItem] = this.state.requests.splice(idx, 1);

    let targetTrackId = reqItem.trackId;
    let streamTrack = null;
    if (reqItem.type === 'youtube' && reqItem.youtubeId) {
      streamTrack = this.upsertYoutubeStreamTrack({
        videoId: reqItem.youtubeId,
        title: reqItem.title,
        artist: reqItem.artist,
        duration: reqItem.duration,
        thumbnail: reqItem.thumbnail,
      });
      if (!streamTrack) return null;
      targetTrackId = streamTrack.id;
    }

    const queued = this.addToQueue({
      trackId: targetTrackId,
      singer: reqItem.singer,
      playNext,
    });
    if (!queued) return null;
    if (this.state.settings.fairPlayRotation && !playNext) {
      this.rotateQueueFairPlay(currentSinger);
    }
    return { request: reqItem, queueItem: queued, track: streamTrack || this.state.tracks[targetTrackId] || null };
  }

  removeRequest(requestId) {
    const before = this.state.requests.length;
    this.state.requests = this.state.requests.filter((r) => r.requestId !== requestId);
    return this.state.requests.length !== before;
  }

  // === QUEUE OPERATIONS ===
  setQueue(queueItems) {
    if (!Array.isArray(queueItems)) return;
    this.state.queue = queueItems
      .filter((item) => item && item.queueId && item.trackId)
      .map((item) => ({
        queueId: String(item.queueId),
        trackId: String(item.trackId),
        singer: typeof item.singer === 'string' ? item.singer.slice(0, 60) : '',
        addedAt: Number(item.addedAt) || Date.now(),
      }));
  }

  addToQueue({ trackId, singer = '', playNext = false }) {
    if (!trackId || !this.state.tracks[trackId]) return null;
    const item = {
      queueId: makeUid('q'),
      trackId: String(trackId),
      singer: String(singer || '').trim().slice(0, 60),
      addedAt: Date.now(),
    };
    if (playNext) this.state.queue.unshift(item);
    else this.state.queue.push(item);
    return item;
  }

  reorderQueue(fromIndex, toIndex) {
    const len = this.state.queue.length;
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= len ||
      toIndex >= len ||
      fromIndex === toIndex
    ) {
      return false;
    }
    const [moved] = this.state.queue.splice(fromIndex, 1);
    this.state.queue.splice(toIndex, 0, moved);
    return true;
  }

  updateQueueItem(queueId, { singer }) {
    const item = this.state.queue.find((q) => q.queueId === queueId);
    if (!item) return null;
    if (typeof singer === 'string') {
      item.singer = singer.trim().slice(0, 60);
    }
    return item;
  }

  removeQueueItem(queueId) {
    const before = this.state.queue.length;
    this.state.queue = this.state.queue.filter((q) => q.queueId !== queueId);
    return this.state.queue.length !== before;
  }

  shuffleQueue() {
    for (let i = this.state.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.state.queue[i], this.state.queue[j]] = [
        this.state.queue[j],
        this.state.queue[i],
      ];
    }
  }

  rotateQueueFairPlay(currentSinger = '') {
    const res = applyFairPlayRotation(this.state.queue, currentSinger);
    this.state.queue = res.queue;
    return res;
  }

  clearQueue() {
    this.state.queue = [];
  }

  // === PLAYLIST OPERATIONS ===
  createPlaylist({ name, items = [] }) {
    const cleanName = String(name || '').trim().slice(0, 80) || 'Untitled Playlist';
    const cleanItems = Array.isArray(items)
      ? items
          .filter((it) => it && it.trackId && this.state.tracks[it.trackId])
          .map((it) => ({
            itemId: it.itemId ? String(it.itemId) : makeUid('pi'),
            trackId: String(it.trackId),
            singer: String(it.singer || '').trim().slice(0, 60),
          }))
      : [];

    const now = Date.now();
    const playlist = {
      id: makeUid('pl'),
      name: cleanName,
      items: cleanItems,
      createdAt: now,
      updatedAt: now,
    };
    this.state.playlists.unshift(playlist);
    return playlist;
  }

  updatePlaylist(playlistId, { name, items }) {
    const pl = this.state.playlists.find((p) => p.id === playlistId);
    if (!pl) return null;
    if (typeof name === 'string' && name.trim()) {
      pl.name = name.trim().slice(0, 80);
    }
    if (Array.isArray(items)) {
      pl.items = items
        .filter((it) => it && it.trackId && this.state.tracks[it.trackId])
        .map((it) => ({
          itemId: it.itemId ? String(it.itemId) : makeUid('pi'),
          trackId: String(it.trackId),
          singer: String(it.singer || '').trim().slice(0, 60),
        }));
    }
    pl.updatedAt = Date.now();
    return pl;
  }

  addPlaylistItem(playlistId, { trackId, singer = '' }) {
    const pl = this.state.playlists.find((p) => p.id === playlistId);
    if (!pl || !trackId || !this.state.tracks[trackId]) return null;
    const item = {
      itemId: makeUid('pi'),
      trackId: String(trackId),
      singer: String(singer || '').trim().slice(0, 60),
    };
    pl.items.push(item);
    pl.updatedAt = Date.now();
    return { playlist: pl, item };
  }

  deletePlaylist(playlistId) {
    const before = this.state.playlists.length;
    this.state.playlists = this.state.playlists.filter((p) => p.id !== playlistId);
    return this.state.playlists.length !== before;
  }

  loadPlaylistIntoQueue(playlistId, { mode = 'append' } = {}) {
    const pl = this.state.playlists.find((p) => p.id === playlistId);
    if (!pl) return null;
    const added = pl.items
      .filter((it) => this.state.tracks[it.trackId])
      .map((it) => ({
        queueId: makeUid('q'),
        trackId: it.trackId,
        singer: it.singer || '',
        addedAt: Date.now(),
      }));
    if (mode === 'replace') {
      this.state.queue = added;
    } else {
      this.state.queue.push(...added);
    }
    return { playlist: pl, addedCount: added.length };
  }

  // === HISTORY, LYRICS & SETTINGS ===
  addHistory(entry) {
    if (!entry || !entry.title) return;
    this.state.history.unshift({
      trackId: entry.trackId || null,
      title: String(entry.title).slice(0, 200),
      artist: String(entry.artist || '').slice(0, 120),
      format: String(entry.format || 'MEDIA').slice(0, 12),
      singer: String(entry.singer || '').slice(0, 60),
      playedAt: Date.now(),
    });
    if (this.state.history.length > 100) {
      this.state.history = this.state.history.slice(0, 100);
    }
  }

  setCustomLyrics(trackId, text, format = 'auto') {
    const trimmed = String(text || '').trim();
    if (!trimmed) {
      delete this.state.customLyrics[trackId];
    } else {
      this.state.customLyrics[trackId] = {
        text: trimmed,
        format,
        updatedAt: Date.now(),
      };
    }
    if (this.state.tracks[trackId]) {
      this.state.tracks[trackId].hasLyrics = Boolean(
        trimmed || this.state.tracks[trackId].lyricPath
      );
    }
  }

  // === CUSTOM BACKGROUND MUSIC TRACKS ===
  addBgMusicTracks(trackIds, { autoActivate = true } = {}) {
    const list = Array.isArray(trackIds) ? trackIds : [trackIds];
    const current = Array.isArray(this.state.settings.bgMusicTracks)
      ? [...this.state.settings.bgMusicTracks]
      : [];
    let addedCount = 0;
    for (const rawId of list) {
      const id = String(rawId || '');
      if (!id || !this.state.tracks[id]) continue;
      if (!current.includes(id)) {
        current.push(id);
        addedCount++;
      }
    }
    this.state.settings.bgMusicTracks = current;
    if (autoActivate && current.length > 0) {
      this.state.settings.bgMusicSource = 'custom';
      this.state.settings.bgMusicEnabled = true;
    }
    return { bgMusicTracks: current, addedCount };
  }

  setBgMusicTracks(trackIds) {
    const seen = new Set();
    const cleaned = [];
    for (const rawId of Array.isArray(trackIds) ? trackIds : []) {
      const id = String(rawId || '');
      if (!id || seen.has(id) || !this.state.tracks[id]) continue;
      seen.add(id);
      cleaned.push(id);
    }
    this.state.settings.bgMusicTracks = cleaned;
    return cleaned;
  }

  removeBgMusicTrack(trackId) {
    const current = Array.isArray(this.state.settings.bgMusicTracks)
      ? this.state.settings.bgMusicTracks
      : [];
    const next = current.filter((id) => id !== trackId);
    this.state.settings.bgMusicTracks = next;
    return next;
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return;
    const allowed = [
      'countdownSeconds',
      'autoAdvance',
      'loopQueue',
      'volume',
      'tvSpoilerFree',
      'tvShowNowPlaying',
      'tvShowRotationBoard',
      'tvShowJoinQr',
      'tvShowReactions',
      'autoLyricsLookup',
      'funScoringEnabled',
      'autoOpenTvOnExternal',
      'globalMediaKeys',
      'partyTitle',
      'remotePin',
      'allowRemoteDownloads',
      'allowGuestRequests',
      'allowGuestYoutubeRequests',
      'audioOutputDeviceId',
      'volumeNormalization',
      'fairPlayRotation',
      'bgMusicEnabled',
      'bgMusicOnlyBetweenSongs',
      'bgMusicSource',
      'bgMusicVolume',
      'bgMusicTracks',
      'bgMusicOrder',
      'bgMusicBreakSeconds',
    ];
    for (const key of allowed) {
      if (key in patch) {
        if (key === 'remotePin') {
          this.state.settings.remotePin = String(patch.remotePin || '')
            .replace(/\s+/g, '')
            .slice(0, 12);
        } else if (key === 'partyTitle') {
          this.state.settings.partyTitle = String(patch.partyTitle || '').trim().slice(0, 80);
        } else if (key === 'audioOutputDeviceId') {
          this.state.settings.audioOutputDeviceId = String(patch.audioOutputDeviceId || '').slice(0, 200);
        } else if (key === 'bgMusicVolume') {
          const v = Number(patch.bgMusicVolume);
          if (Number.isFinite(v)) {
            this.state.settings.bgMusicVolume = Math.max(0.05, Math.min(0.8, v));
          }
        } else if (key === 'bgMusicTracks') {
          this.setBgMusicTracks(patch.bgMusicTracks);
        } else if (key === 'bgMusicOrder') {
          this.state.settings.bgMusicOrder =
            patch.bgMusicOrder === 'shuffle' ? 'shuffle' : 'sequential';
        } else if (key === 'bgMusicBreakSeconds') {
          const sec = Math.round(Number(patch.bgMusicBreakSeconds));
          if (Number.isFinite(sec)) {
            const clamped = Math.max(0, Math.min(60, sec));
            this.state.settings.bgMusicBreakSeconds = clamped;
            this.state.settings.countdownSeconds = clamped;
          }
        } else if (key === 'countdownSeconds') {
          const sec = Math.round(Number(patch.countdownSeconds));
          if (Number.isFinite(sec)) {
            const clamped = Math.max(0, Math.min(60, sec));
            this.state.settings.countdownSeconds = clamped;
            this.state.settings.bgMusicBreakSeconds = clamped;
          }
        } else {
          this.state.settings[key] = patch[key];
        }
      }
    }
  }
}
