/**
 * StageBox Web Audio API Engine
 * Provides:
 * - Vocal Reducer (Center-Channel Cancellation + Low-End Bass Preservation)
 * - Real-time Key / Pitch Shift (-6 to +6 semitones without changing song tempo)
 * - Live Microphone input with Karaoke Echo
 * - Real-time FFT Analyser for the MP3 Stage Visualizer
 */

function createSawtoothBuffer(ctx, length = 4096, descending = false) {
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const t = i / length;
    data[i] = descending ? 1 - t : t;
  }
  return buf;
}

function createFadeBuffer(ctx, length = 4096) {
  // Smooth raised-cosine (Hann) crossfade window to eliminate clicks at loop wrap
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const phase = (i / length) * Math.PI;
    data[i] = Math.sin(phase);
  }
  return buf;
}

export class KaraokeAudioEngine {
  constructor(mediaElement) {
    this.mediaEl = mediaElement;
    this.ctx = null;
    this.initialized = false;

    this.vocalCut = 0; // 0..1
    this.semitones = 0; // -6..+6
    this.tempo = 1.0; // 0.75..1.25
    this.volume = 0.9; // 0..1
    this.normGain = 1.0; // Automatic loudness normalization multiplier (0.35..2.2)
    this.outputDeviceId = ''; // '' = system default, or specific audiooutput deviceId (e.g. HDMI TV)
    this.muted = false;

    this.micActive = false;
    this.micStream = null;
    this.micVolume = 0.8;
    this.micEcho = 0.3;

    this._pitchWindow = 0.095; // 95ms dual-delay window
  }

  init() {
    if (this.initialized) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    const ctx = this.ctx;

    this.source = ctx.createMediaElementSource(this.mediaEl);

    // === STAGE 1: Vocal Reducer (Dry vs Center-Cancelled + Bass Retained) ===
    this.vocalDryGain = ctx.createGain();
    this.vocalWetGain = ctx.createGain();
    this.vocalOut = ctx.createGain();

    this.vocalDryGain.gain.value = 1;
    this.vocalWetGain.gain.value = 0;

    // Dry path
    this.source.connect(this.vocalDryGain);
    this.vocalDryGain.connect(this.vocalOut);

    // Wet path: Side signal (L - R) cancels centered lead vocals
    const splitter = ctx.createChannelSplitter(2);
    const leftSideGain = ctx.createGain();
    const rightInvertGain = ctx.createGain();
    const sideSum = ctx.createGain();

    leftSideGain.gain.value = 0.85;
    rightInvertGain.gain.value = -0.85;

    // Retain mono low-end bass/kick (< 180Hz) so music stays punchy
    const bassMix = ctx.createGain();
    bassMix.gain.value = 0.45;
    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.frequency.value = 180;
    bassFilter.Q.value = 0.7;

    // High-pass the cancelled side signal slightly above bass cutoff
    const sideHighpass = ctx.createBiquadFilter();
    sideHighpass.type = 'highpass';
    sideHighpass.frequency.value = 160;
    sideHighpass.Q.value = 0.7;

    this.source.connect(splitter);
    splitter.connect(leftSideGain, 0);
    splitter.connect(rightInvertGain, 1);
    leftSideGain.connect(sideSum);
    rightInvertGain.connect(sideSum);
    sideSum.connect(sideHighpass);
    sideHighpass.connect(this.vocalWetGain);

    splitter.connect(bassMix, 0);
    splitter.connect(bassMix, 1);
    bassMix.connect(bassFilter);
    bassFilter.connect(this.vocalWetGain);

    this.vocalWetGain.connect(this.vocalOut);

    // === STAGE 2: Dual-Delay Pitch Shifter (bypassed when semitones === 0) ===
    this.pitchDryGain = ctx.createGain();
    this.pitchWetGain = ctx.createGain();
    this.pitchOut = ctx.createGain();

    this.pitchDryGain.gain.value = 1;
    this.pitchWetGain.gain.value = 0;

    this.vocalOut.connect(this.pitchDryGain);
    this.pitchDryGain.connect(this.pitchOut);

    // Dual modulated delay lines for real-time key shift
    this.delay1 = ctx.createDelay(0.5);
    this.delay2 = ctx.createDelay(0.5);
    this.delay1.delayTime.value = 0;
    this.delay2.delayTime.value = 0;

    this.fadeGain1 = ctx.createGain();
    this.fadeGain2 = ctx.createGain();
    this.fadeGain1.gain.value = 0;
    this.fadeGain2.gain.value = 0;

    this.modGain1 = ctx.createGain();
    this.modGain2 = ctx.createGain();
    this.modGain1.gain.value = this._pitchWindow;
    this.modGain2.gain.value = this._pitchWindow;

    this.vocalOut.connect(this.delay1);
    this.vocalOut.connect(this.delay2);
    this.delay1.connect(this.fadeGain1);
    this.delay2.connect(this.fadeGain2);
    this.fadeGain1.connect(this.pitchWetGain);
    this.fadeGain2.connect(this.pitchWetGain);
    this.pitchWetGain.connect(this.pitchOut);

    this._pitchSources = [];

    // === STAGE 3: Normalization Gain + Master Gain + Analyser ===
    this.normGainNode = ctx.createGain();
    this.normGainNode.gain.value = this.normGain;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.82;

    this.pitchOut.connect(this.normGainNode);
    this.normGainNode.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    // Keep native element at 1.0 since masterGain controls volume
    this.mediaEl.volume = 1;
    this.mediaEl.muted = false;

    this.initialized = true;

    // Apply any settings changed prior to init
    this.setVocalCut(this.vocalCut);
    this.setKeyShift(this.semitones);
    this.setTempo(this.tempo);
    if (this.outputDeviceId) {
      this.setOutputDevice(this.outputDeviceId).catch(() => {});
    }
  }

  async ensureRunning() {
    if (!this.initialized) this.init();
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // ignore autoplay resume failures before gesture
      }
    }
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, Number(val) || 0));
    if (this.initialized && this.ctx && this.masterGain) {
      const target = this.muted ? 0 : this.volume;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    } else if (this.mediaEl) {
      this.mediaEl.volume = this.muted ? 0 : this.volume;
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this.setVolume(this.volume);
  }

  setNormalizationGain(gain = 1.0) {
    const g = Number.isFinite(Number(gain)) ? Math.max(0.35, Math.min(2.2, Number(gain))) : 1.0;
    this.normGain = g;
    if (this.initialized && this.ctx && this.normGainNode) {
      this.normGainNode.gain.setTargetAtTime(g, this.ctx.currentTime, 0.04);
    }
  }

  async setOutputDevice(deviceId = '') {
    this.outputDeviceId = String(deviceId || '');
    const sinkId = this.outputDeviceId || '';
    try {
      if (this.ctx && typeof this.ctx.setSinkId === 'function') {
        await this.ctx.setSinkId(sinkId);
        return { ok: true };
      }
      if (this.mediaEl && typeof this.mediaEl.setSinkId === 'function') {
        await this.mediaEl.setSinkId(sinkId);
        return { ok: true };
      }
      return { ok: false, unsupported: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not switch audio output device' };
    }
  }

  setVocalCut(amount) {
    this.vocalCut = Math.max(0, Math.min(1, Number(amount) || 0));
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Equal-power-like crossfade
    const wet = this.vocalCut;
    const dry = 1 - wet;
    this.vocalDryGain.gain.setTargetAtTime(dry, now, 0.03);
    this.vocalWetGain.gain.setTargetAtTime(wet, now, 0.03);
  }

  setTempo(rate) {
    this.tempo = Math.max(0.75, Math.min(1.25, Number(rate) || 1));
    if (this.mediaEl) {
      this.mediaEl.preservesPitch = true;
      if ('mozPreservesPitch' in this.mediaEl) this.mediaEl.mozPreservesPitch = true;
      if ('webkitPreservesPitch' in this.mediaEl) this.mediaEl.webkitPreservesPitch = true;
      this.mediaEl.playbackRate = this.tempo;
    }
  }

  _stopPitchModulators() {
    for (const src of this._pitchSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this._pitchSources = [];
  }

  setKeyShift(semitones) {
    const clamped = Math.max(-6, Math.min(6, Math.round(Number(semitones) || 0)));
    this.semitones = clamped;
    if (!this.initialized || !this.ctx) return;

    const now = this.ctx.currentTime;
    if (clamped === 0) {
      this.pitchDryGain.gain.setTargetAtTime(1, now, 0.03);
      this.pitchWetGain.gain.setTargetAtTime(0, now, 0.03);
      this._stopPitchModulators();
      return;
    }

    // Start dual sawtooth modulators for pitch shifting
    this._stopPitchModulators();
    const ctx = this.ctx;
    const ratio = Math.pow(2, clamped / 12);
    const freq = Math.abs(1 - ratio) / this._pitchWindow;
    const pitchUp = ratio > 1;
    const period = 1 / Math.max(freq, 0.01);

    const sawBuf = createSawtoothBuffer(ctx, 4096, pitchUp);
    const fadeBuf = createFadeBuffer(ctx, 4096);

    const playbackRate = (4096 / ctx.sampleRate) * freq;

    const makeMod = (buffer, targetParam, gainNode, phaseOffset) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.playbackRate.value = playbackRate;
      if (gainNode) {
        src.connect(gainNode);
        gainNode.connect(targetParam);
      } else {
        src.connect(targetParam);
      }
      const offsetSeconds = (phaseOffset * 4096) / ctx.sampleRate;
      src.start(now, offsetSeconds % (4096 / ctx.sampleRate));
      this._pitchSources.push(src);
    };

    // Disconnect previous modulator connections safely
    try {
      this.modGain1.disconnect();
      this.modGain2.disconnect();
    } catch {
      // ignore
    }

    this.modGain1.gain.value = this._pitchWindow;
    this.modGain2.gain.value = this._pitchWindow;
    this.delay1.delayTime.setValueAtTime(0.005, now);
    this.delay2.delayTime.setValueAtTime(0.005, now);
    this.fadeGain1.gain.setValueAtTime(0, now);
    this.fadeGain2.gain.setValueAtTime(0, now);

    // Voice 1 (phase 0.0) & Voice 2 (phase 0.5)
    makeMod(sawBuf, this.delay1.delayTime, this.modGain1, 0);
    makeMod(sawBuf, this.delay2.delayTime, this.modGain2, 0.5);
    makeMod(fadeBuf, this.fadeGain1.gain, null, 0);
    makeMod(fadeBuf, this.fadeGain2.gain, null, 0.5);

    this.pitchDryGain.gain.setTargetAtTime(0, now, 0.04);
    this.pitchWetGain.gain.setTargetAtTime(1.05, now, 0.04);
    void period;
  }

  async toggleMic() {
    if (this.micActive) {
      this.stopMic();
      return { active: false };
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return { active: false, error: 'Microphone is not supported in this browser.' };
    }
    await this.ensureRunning();
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      const ctx = this.ctx;
      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);
      this.micAnalyser = ctx.createAnalyser();
      this.micAnalyser.fftSize = 1024;
      this.micSource.connect(this.micAnalyser);

      this.micDryGain = ctx.createGain();
      this.micDryGain.gain.value = this.micVolume;

      // Karaoke warm slapback echo
      this.micEchoDelay = ctx.createDelay(0.6);
      this.micEchoDelay.delayTime.value = 0.21;
      this.micEchoFeedback = ctx.createGain();
      this.micEchoFeedback.gain.value = 0.28;
      this.micEchoFilter = ctx.createBiquadFilter();
      this.micEchoFilter.type = 'lowpass';
      this.micEchoFilter.frequency.value = 3200;
      this.micEchoWet = ctx.createGain();
      this.micEchoWet.gain.value = this.micEcho * this.micVolume;

      this.micSource.connect(this.micDryGain);
      this.micDryGain.connect(ctx.destination);

      this.micSource.connect(this.micEchoDelay);
      this.micEchoDelay.connect(this.micEchoFilter);
      this.micEchoFilter.connect(this.micEchoFeedback);
      this.micEchoFeedback.connect(this.micEchoDelay);
      this.micEchoFilter.connect(this.micEchoWet);
      this.micEchoWet.connect(ctx.destination);

      this.micActive = true;
      return { active: true };
    } catch (err) {
      return {
        active: false,
        error: err?.message || 'Microphone permission was denied.',
      };
    }
  }

  stopMic() {
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) track.stop();
      this.micStream = null;
    }
    for (const node of [
      this.micSource,
      this.micAnalyser,
      this.micDryGain,
      this.micEchoDelay,
      this.micEchoFeedback,
      this.micEchoFilter,
      this.micEchoWet,
    ]) {
      try {
        node?.disconnect();
      } catch {
        // ignore
      }
    }
    this.micAnalyser = null;
    this.micActive = false;
  }

  /** Returns live mic time-domain buffer + RMS energy for fun karaoke scoring. */
  sampleMicAudio() {
    if (!this.micActive || !this.micAnalyser || !this.ctx) return null;
    if (!this._micTimeBuf || this._micTimeBuf.length !== this.micAnalyser.fftSize) {
      this._micTimeBuf = new Float32Array(this.micAnalyser.fftSize);
    }
    this.micAnalyser.getFloatTimeDomainData(this._micTimeBuf);
    let sum = 0;
    for (let i = 0; i < this._micTimeBuf.length; i++) {
      sum += this._micTimeBuf[i] * this._micTimeBuf[i];
    }
    const rms = Math.sqrt(sum / this._micTimeBuf.length);
    return {
      rms,
      buffer: this._micTimeBuf,
      sampleRate: this.ctx.sampleRate || 48000,
    };
  }

  setMicLevels(volume, echo) {
    this.micVolume = Math.max(0, Math.min(1.5, Number(volume) ?? this.micVolume));
    this.micEcho = Math.max(0, Math.min(0.85, Number(echo) ?? this.micEcho));
    if (this.micActive && this.ctx) {
      const now = this.ctx.currentTime;
      this.micDryGain?.gain.setTargetAtTime(this.micVolume, now, 0.02);
      this.micEchoWet?.gain.setTargetAtTime(this.micEcho * this.micVolume, now, 0.02);
    }
  }

  getFrequencyData(targetArray) {
    if (!this.analyser) return false;
    this.analyser.getByteFrequencyData(targetArray);
    return true;
  }
}
