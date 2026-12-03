/**
 * StageBox Background / Intermission Music Player
 *
 * Smoothly fades in custom MP3/MP4 background songs, playlists, library tracks,
 * or built-in KTV Lounge synth during intermission breaks (default 7 seconds
 * between queued karaoke songs) and pauses — supporting both In-Line (sequential)
 * and Shuffle playback orders.
 */

// Warm Tokyo KTV lounge electric-piano chord progression (Hz)
const LOUNGE_CHORDS = [
  { bass: 87.31, notes: [174.61, 220.0, 261.63, 329.63, 392.0] }, // Fmaj9
  { bass: 82.41, notes: [164.81, 196.0, 246.94, 293.66, 392.0] }, // Em7
  { bass: 73.42, notes: [146.83, 174.61, 220.0, 261.63, 329.63] }, // Dm9
  { bass: 65.41, notes: [130.81, 164.81, 196.0, 246.94, 293.66] }, // Cmaj9
  { bass: 110.0, notes: [220.0, 261.63, 329.63, 392.0, 493.88] }, // Am9
  { bass: 98.0, notes: [196.0, 246.94, 293.66, 329.63, 440.0] }, // G6/9
];

/**
 * Pure, testable selector for next background track in either:
 * - 'sequential' (In Line): plays 0 -> 1 -> 2 -> ... -> 0 in exact list order
 * - 'shuffle': plays randomly without repeating until every track has played
 */
export function selectNextBgTrack({
  candidates = [],
  order = 'sequential',
  currentTrackId = null,
  seqIndex = 0,
  recentTrackIds = [],
  randomFn = Math.random,
} = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { track: null, nextSeqIndex: 0, recentTrackIds: [] };
  }

  if (candidates.length === 1) {
    return {
      track: candidates[0],
      nextSeqIndex: 0,
      recentTrackIds: [candidates[0].id],
    };
  }

  if (order !== 'shuffle') {
    // Sequential ("In Line") order
    let pickIdx;
    if (currentTrackId) {
      const curIdx = candidates.findIndex((t) => t.id === currentTrackId);
      pickIdx = curIdx >= 0 ? (curIdx + 1) % candidates.length : seqIndex % candidates.length;
    } else {
      pickIdx = ((seqIndex % candidates.length) + candidates.length) % candidates.length;
    }
    const picked = candidates[pickIdx];
    return {
      track: picked,
      nextSeqIndex: (pickIdx + 1) % candidates.length,
      recentTrackIds: [picked.id],
    };
  }

  // Shuffle order without repeats until full cycle completes
  const validIds = new Set(candidates.map((t) => t.id));
  let history = recentTrackIds.filter((id) => validIds.has(id));
  let pool = candidates.filter((t) => !history.includes(t.id));

  if (pool.length === 0) {
    history = [];
    // Avoid playing the exact same track twice in a row across shuffle cycle boundaries
    pool = currentTrackId
      ? candidates.filter((t) => t.id !== currentTrackId)
      : [...candidates];
    if (pool.length === 0) pool = [...candidates];
  }

  const picked = pool[Math.floor(randomFn() * pool.length)];
  const nextHistory = [...history, picked.id];
  return {
    track: picked,
    nextSeqIndex: seqIndex,
    recentTrackIds: nextHistory,
  };
}

export class BackgroundMusicEngine {
  constructor({ onStatusChange = null } = {}) {
    this.onStatusChange = onStatusChange;
    this.enabled = false;
    this.onlyBetweenSongs = true; // Default: only play during breaks between queued songs (never loop in perpetuity!)
    this.source = 'lounge'; // 'custom' | 'lounge' | 'library' | 'playlist:<id>'
    this.order = 'sequential'; // 'sequential' (In Line) | 'shuffle' (Shuffle)
    this.volume = 0.25;
    this.outputDeviceId = '';
    this.masterMuted = false;

    this.shouldBeAudible = false; // true when stage is idle/paused/intermission countdown
    this.isActive = false;

    this.ctx = null;
    this.masterGain = null;
    this.mediaEl = null; // HTMLVideoElement decodes BOTH MP3 and MP4 audio reliably!
    this.mediaSource = null;

    this.trackProvider = () => []; // injected by app.js -> returns [{ id, title, artist, format, streamUrl }]
    this.excludedTrackId = null;
    this.currentBgTrack = null;
    this.recentTrackIds = [];
    this._seqIndex = 0;

    this._synthTimer = null;
    this._chordIdx = 0;
    this._fadeStopTimer = null;
    this._errorRetryTimer = null;
    this._consecutiveErrors = 0;
  }

  setTrackProvider(fn) {
    this.trackProvider = fn;
  }

  _ensureAudio() {
    if (this.ctx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0;

    // Gentle warm low-pass for non-fatiguing background listening
    this.toneFilter = this.ctx.createBiquadFilter();
    this.toneFilter.type = 'lowpass';
    this.toneFilter.frequency.value = 14000;

    this.masterGain.connect(this.toneFilter);
    this.toneFilter.connect(this.ctx.destination);

    // Use a detached <video> element so BOTH MP3 and MP4/M4V/WEBM audio tracks decode natively
    this.mediaEl = document.createElement('video');
    this.mediaEl.playsInline = true;
    this.mediaEl.crossOrigin = 'anonymous';
    this.mediaEl.preload = 'auto';
    this.mediaEl.addEventListener('playing', () => {
      this._consecutiveErrors = 0;
    });
    this.mediaEl.addEventListener('ended', () => {
      this._consecutiveErrors = 0;
      if (this.shouldBeAudible && this.enabled && this.source !== 'lounge') {
        this._playNextLocalTrack(true);
      }
    });
    this.mediaEl.addEventListener('error', () => {
      // Guard against infinite retry loops when multiple files are unreadable/corrupted
      if (!this.shouldBeAudible || !this.enabled || this.source === 'lounge') return;
      clearTimeout(this._errorRetryTimer);
      this._consecutiveErrors += 1;
      const candidates = this._getCandidates();
      if (candidates.length > 1 && this._consecutiveErrors < candidates.length) {
        this._errorRetryTimer = setTimeout(() => {
          if (this.shouldBeAudible && this.enabled && this.source !== 'lounge') {
            this._playNextLocalTrack(true);
          }
        }, 350);
      } else {
        this._startLoungeSynth();
        this._emitStatus();
      }
    });

    this.mediaSource = this.ctx.createMediaElementSource(this.mediaEl);
    this.mediaSource.connect(this.masterGain);
    if (this.outputDeviceId) {
      this.setOutputDevice(this.outputDeviceId).catch(() => {});
    }
    return true;
  }

  async setOutputDevice(deviceId = '') {
    this.outputDeviceId = String(deviceId || '');
    const sinkId = this.outputDeviceId || '';
    try {
      if (this.ctx && typeof this.ctx.setSinkId === 'function') {
        await this.ctx.setSinkId(sinkId);
        return { ok: true };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  }

  async _resumeCtx() {
    if (!this._ensureAudio()) return false;
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return false;
      }
    }
    return this.ctx.state === 'running';
  }

  _effectiveTargetVolume() {
    if (!this.enabled || !this.shouldBeAudible || this.masterMuted) return 0;
    return Math.max(0.02, Math.min(0.8, this.volume));
  }

  _rampGain(target, durationSec) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const g = this.masterGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(target, now + Math.max(0.05, durationSec));
  }

  _playLoungeChord() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const chord = LOUNGE_CHORDS[this._chordIdx % LOUNGE_CHORDS.length];
    this._chordIdx++;

    const now = this.ctx.currentTime;
    const chordGain = this.ctx.createGain();
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1450, now);
    lp.frequency.exponentialRampToValueAtTime(620, now + 3.9);

    chordGain.gain.setValueAtTime(0.0001, now);
    chordGain.gain.linearRampToValueAtTime(0.32, now + 0.28);
    chordGain.gain.exponentialRampToValueAtTime(0.0008, now + 4.5);

    chordGain.connect(lp);
    lp.connect(this.masterGain);

    // Warm Rhodes-like voices with slight stereo shimmer
    chord.notes.forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc.detune.setValueAtTime((i - 2) * 3.5, now);

      const vGain = this.ctx.createGain();
      vGain.gain.value = 0.22 / Math.sqrt(chord.notes.length);

      osc.connect(vGain);
      vGain.connect(chordGain);
      osc.start(now + i * 0.035);
      osc.stop(now + 4.7);
    });

    // Soft deep bass root
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(chord.bass, now);
    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.24, now + 0.22);
    subGain.gain.exponentialRampToValueAtTime(0.0008, now + 4.3);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 4.5);
  }

  _startLoungeSynth() {
    this._stopLocalAudio();
    this.currentBgTrack = { id: 'lounge', title: 'KTV Lounge Chill', artist: 'Built-in Ambient' };
    if (this._synthTimer) return;
    this._playLoungeChord();
    this._synthTimer = setInterval(() => {
      if (this.shouldBeAudible && this.enabled) {
        this._playLoungeChord();
      }
    }, 4200);
  }

  _stopLoungeSynth() {
    if (this._synthTimer) {
      clearInterval(this._synthTimer);
      this._synthTimer = null;
    }
  }

  _stopLocalAudio() {
    if (this.mediaEl && !this.mediaEl.paused) {
      this.mediaEl.pause();
    }
  }

  _getCandidates() {
    const raw = (this.trackProvider(this.source) || []).filter((t) => t && t.streamUrl);
    if (!raw.length) return [];
    // Never exclude user's explicitly picked custom BG songs or a single-track playlist
    if (this.source === 'custom' || raw.length === 1) return raw;
    const filtered = raw.filter((t) => t.id !== this.excludedTrackId);
    return filtered.length > 0 ? filtered : raw;
  }

  _pickNextCandidate() {
    const candidates = this._getCandidates();
    if (!candidates.length) return null;

    const currentId =
      this.currentBgTrack && this.currentBgTrack.id !== 'lounge'
        ? this.currentBgTrack.id
        : null;

    const res = selectNextBgTrack({
      candidates,
      order: this.order,
      currentTrackId: currentId,
      seqIndex: this._seqIndex,
      recentTrackIds: this.recentTrackIds,
    });
    this._seqIndex = res.nextSeqIndex;
    this.recentTrackIds = res.recentTrackIds;
    return res.track;
  }

  async _playNextLocalTrack(forceNew = false) {
    this._stopLoungeSynth();
    if (!this.mediaEl) return;

    const candidates = this._getCandidates();
    if (!candidates.length) {
      // Fallback gracefully to Lounge Synth if custom list / playlist is empty
      this._startLoungeSynth();
      this._emitStatus();
      return;
    }

    const currentStillEligible =
      this.currentBgTrack &&
      this.currentBgTrack.id !== 'lounge' &&
      candidates.some((c) => c.id === this.currentBgTrack.id);

    // If only 1 song in list (or resuming during a brief pause), continue smoothly without restarting from 0:00
    const shouldResumeCurrent =
      currentStillEligible &&
      this.mediaEl.src &&
      (!forceNew || candidates.length === 1);

    if (shouldResumeCurrent) {
      try {
        if (
          this.mediaEl.ended ||
          (Number.isFinite(this.mediaEl.duration) &&
            this.mediaEl.duration > 2 &&
            this.mediaEl.currentTime >= this.mediaEl.duration - 1.2)
        ) {
          this.mediaEl.currentTime = 0;
        }
        await this.mediaEl.play();
        this._emitStatus();
        return;
      } catch {
        // fall through to load fresh
      }
    }

    const next = this._pickNextCandidate();
    if (!next) {
      this._startLoungeSynth();
      this._emitStatus();
      return;
    }

    this.currentBgTrack = next;
    this.mediaEl.src = next.streamUrl;
    this.mediaEl.currentTime = 0;
    try {
      await this.mediaEl.play();
    } catch {
      // Autoplay blocked before first gesture
    }
    this._emitStatus();
  }

  configure({ enabled, source, volume, order, onlyBetweenSongs } = {}) {
    const sourceChanged = typeof source === 'string' && source !== this.source;
    const orderChanged =
      (order === 'shuffle' || order === 'sequential') && order !== this.order;

    if (typeof enabled === 'boolean') this.enabled = enabled;
    if (typeof onlyBetweenSongs === 'boolean') this.onlyBetweenSongs = onlyBetweenSongs;
    if (typeof source === 'string') this.source = source;
    if (order === 'shuffle' || order === 'sequential') this.order = order;
    if (typeof volume === 'number' && Number.isFinite(volume)) {
      this.volume = Math.max(0.05, Math.min(0.8, volume));
    }

    if (orderChanged) {
      this.recentTrackIds = this.currentBgTrack?.id ? [this.currentBgTrack.id] : [];
    }
    if (sourceChanged) {
      this._consecutiveErrors = 0;
    }

    if (!this.enabled) {
      this.shouldBeAudible = false;
      this.fadeOut(0.4);
      return;
    }

    // If user enabled "Only Between Songs", don't auto-start BG music while idle/paused
    if (this.onlyBetweenSongs && !this.shouldBeAudible) {
      if (this.isActive) this.fadeOut(0.4);
      else this._emitStatus();
      return;
    }

    if (this.shouldBeAudible) {
      if (sourceChanged) {
        this.currentBgTrack = null;
        this.recentTrackIds = [];
        this._seqIndex = 0;
        this.fadeIn(0.8, { forceRestartSource: true });
      } else if (this.isActive) {
        // If custom tracks were added while falling back to lounge synth, immediately switch to custom track!
        if (
          this.source !== 'lounge' &&
          this.currentBgTrack?.id === 'lounge' &&
          this._consecutiveErrors === 0 &&
          this._getCandidates().length > 0
        ) {
          this.currentBgTrack = null;
          this._seqIndex = 0;
          this.fadeIn(0.7, { forceRestartSource: true });
        } else {
          this._rampGain(this._effectiveTargetVolume(), 0.25);
          this._emitStatus();
        }
      } else {
        this.fadeIn(0.9);
      }
    } else {
      this._emitStatus();
    }
  }

  /** Instantly silence background music right now (keeps break settings enabled for next song). */
  stopNow() {
    this.shouldBeAudible = false;
    this.fadeOut(0.35);
  }

  setMasterMuted(muted) {
    this.masterMuted = Boolean(muted);
    if (this.ctx && this.masterGain && this.isActive) {
      this._rampGain(this._effectiveTargetVolume(), 0.15);
    }
    this._emitStatus();
  }

  setExcludedTrackId(trackId) {
    this.excludedTrackId = trackId || null;
  }

  /**
   * Call whenever karaoke state changes:
   * - karaokePlaying = true  -> smoothly fade OUT background music
   * - karaokePlaying = false -> smoothly fade IN background music (if enabled)
   *   Pass advanceTrack = true when a karaoke song finishes so multi-song lists
   *   advance to the next song in line (or next shuffled song) for the break!
   */
  syncWithKaraokeState({
    karaokePlaying,
    currentTrackId = null,
    isIntermissionBreak = false,
    advanceTrack = false,
    fadeInSec = 1.0,
    fadeOutSec = 0.85,
  } = {}) {
    this.excludedTrackId = currentTrackId || null;
    if (karaokePlaying) {
      this.shouldBeAudible = false;
      this.fadeOut(fadeOutSec);
      return;
    }

    // When "Only play during breaks between queued songs" is ON, stay silent during idle/pause/queue-finished!
    if (this.onlyBetweenSongs && !isIntermissionBreak) {
      this.shouldBeAudible = false;
      if (this.isActive) this.fadeOut(0.45);
      else this._emitStatus();
      return;
    }

    this._consecutiveErrors = 0;
    this.shouldBeAudible = true;
    if (this.enabled) {
      this.fadeIn(fadeInSec, { forceRestartSource: Boolean(advanceTrack) });
    } else {
      this._emitStatus();
    }
  }

  async fadeIn(durationSec = 1.0, { forceRestartSource = false } = {}) {
    clearTimeout(this._fadeStopTimer);
    if (!this.enabled) return;

    const ok = await this._resumeCtx();
    if (!ok) {
      this._emitStatus();
      return;
    }

    this.isActive = true;
    if (this.source === 'lounge') {
      this._startLoungeSynth();
    } else {
      await this._playNextLocalTrack(forceRestartSource);
    }

    this._rampGain(this._effectiveTargetVolume(), durationSec);
    this._emitStatus();
  }

  fadeOut(durationSec = 0.85) {
    clearTimeout(this._fadeStopTimer);
    clearTimeout(this._errorRetryTimer);
    if (!this.ctx || !this.isActive) {
      this.isActive = false;
      this._stopLoungeSynth();
      this._stopLocalAudio();
      this._emitStatus();
      return;
    }

    this._rampGain(0, durationSec);
    this._fadeStopTimer = setTimeout(() => {
      if (!this.shouldBeAudible || !this.enabled) {
        this.isActive = false;
        this._stopLoungeSynth();
        this._stopLocalAudio();
        this._emitStatus();
      }
    }, Math.ceil(durationSec * 1000) + 60);
  }

  async playSpecificTrack(trackId) {
    if (!this.enabled) return false;
    this._consecutiveErrors = 0;
    const candidates = this._getCandidates();
    const idx = candidates.findIndex((t) => t.id === trackId);
    if (idx < 0) return false;

    const ok = await this._resumeCtx();
    if (!ok) return false;

    clearTimeout(this._fadeStopTimer);
    this._stopLoungeSynth();
    this.shouldBeAudible = true;
    this.isActive = true;
    this.currentBgTrack = candidates[idx];
    this._seqIndex = (idx + 1) % candidates.length;
    if (!this.recentTrackIds.includes(trackId)) {
      this.recentTrackIds.push(trackId);
    }

    this.mediaEl.src = candidates[idx].streamUrl;
    this.mediaEl.currentTime = 0;
    try {
      await this.mediaEl.play();
    } catch {
      // ignore
    }
    this._rampGain(this._effectiveTargetVolume(), 0.45);
    this._emitStatus();
    return true;
  }

  async skipTrack() {
    if (!this.enabled) return;
    this._consecutiveErrors = 0;
    if (this.source === 'lounge') {
      if (this.isActive) this._playLoungeChord();
      return;
    }
    if (this.shouldBeAudible) {
      const ok = await this._resumeCtx();
      if (ok) {
        this.isActive = true;
        await this._playNextLocalTrack(true);
        this._rampGain(this._effectiveTargetVolume(), 0.45);
      }
    }
  }

  getStatus() {
    return {
      enabled: this.enabled,
      onlyBetweenSongs: this.onlyBetweenSongs,
      active: Boolean(this.enabled && this.isActive && this.shouldBeAudible && !this.masterMuted),
      source: this.source,
      order: this.order,
      volume: this.volume,
      trackId: this.currentBgTrack?.id || null,
      trackTitle: this.currentBgTrack?.title || (this.source === 'lounge' ? 'KTV Lounge Chill' : ''),
    };
  }

  _emitStatus() {
    this.onStatusChange?.(this.getStatus());
  }
}
