/**
 * Lightweight, zero-dependency YouTube IFrame postMessage controller.
 * Works identically on the Host Console and HDMI TV Display without needing
 * external script injection, and reports currentTime, duration, state, and embed errors.
 */
export class YoutubeStagePlayer {
  constructor(mountEl, { muted = false, hideControls = false, onStateChange = null, onTimeUpdate = null, onEnded = null, onError = null } = {}) {
    this.mountEl = mountEl;
    this.muted = Boolean(muted);
    this.hideControls = Boolean(hideControls);
    this.onStateChange = onStateChange;
    this.onTimeUpdate = onTimeUpdate;
    this.onEnded = onEnded;
    this.onError = onError;

    this.iframe = null;
    this.videoId = null;
    this.ready = false;
    this.playing = false;
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = 0;
    this.volume = 0.9;
    this.playbackRate = 1;
    this._listenTimer = null;
    this._pendingSeek = null;

    this._onMessage = this._handleMessage.bind(this);
    window.addEventListener('message', this._onMessage);
  }

  _send(payload) {
    if (!this.iframe?.contentWindow) return;
    try {
      this.iframe.contentWindow.postMessage(JSON.stringify(payload), '*');
    } catch {
      // ignore cross-origin postMessage race during unload
    }
  }

  _cmd(func, args = []) {
    this._send({ event: 'command', func, args });
  }

  _registerListening() {
    this._send({ event: 'listening', id: 1, channel: 'widget' });
    this._cmd('addEventListener', ['onStateChange']);
    this._cmd('addEventListener', ['onError']);
  }

  load(videoId, { autoPlay = true, startSeconds = 0 } = {}) {
    const cleanId = String(videoId || '').trim();
    if (!cleanId) return;

    this.unload();
    this.videoId = cleanId;
    this.ready = false;
    this.playing = false;
    this.paused = !autoPlay;
    this.ended = false;
    this.currentTime = Math.max(0, Number(startSeconds) || 0);
    this.duration = 0;
    this._pendingSeek = startSeconds > 1 ? Math.floor(startSeconds) : null;

    const params = new URLSearchParams({
      enablejsapi: '1',
      autoplay: autoPlay ? '1' : '0',
      rel: '0',
      playsinline: '1',
      modestbranding: '1',
      iv_load_policy: '3',
      fs: '0',
      controls: this.hideControls ? '0' : '1',
      mute: this.muted ? '1' : '0',
    });
    if (startSeconds > 1) params.set('start', String(Math.floor(startSeconds)));
    if (window.location?.origin && window.location.origin.startsWith('http')) {
      params.set('origin', window.location.origin);
    }

    const iframe = document.createElement('iframe');
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(cleanId)}?${params.toString()}`;
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.title = 'YouTube Karaoke Stream';
    iframe.addEventListener('load', () => {
      this._registerListening();
      clearInterval(this._listenTimer);
      let tries = 0;
      this._listenTimer = setInterval(() => {
        tries++;
        if (this.ready || tries > 12) {
          clearInterval(this._listenTimer);
          return;
        }
        this._registerListening();
      }, 450);
    });

    this.mountEl.replaceChildren(iframe);
    this.iframe = iframe;
  }

  unload() {
    clearInterval(this._listenTimer);
    this._listenTimer = null;
    this.videoId = null;
    this.ready = false;
    this.playing = false;
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = 0;
    this._pendingSeek = null;
    if (this.iframe) {
      this.iframe.src = 'about:blank';
      this.iframe.remove();
      this.iframe = null;
    }
    this.mountEl?.replaceChildren();
  }

  play() {
    this._cmd('playVideo');
  }

  pause() {
    this._cmd('pauseVideo');
  }

  seekTo(seconds) {
    const target = Math.max(0, Number(seconds) || 0);
    this.currentTime = target;
    if (this.ready) {
      this._cmd('seekTo', [target, true]);
    } else {
      this._pendingSeek = target;
    }
  }

  setVolume(vol0to1) {
    this.volume = Math.max(0, Math.min(1, Number(vol0to1) || 0));
    if (!this.muted) {
      this._cmd('setVolume', [Math.round(this.volume * 100)]);
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._cmd(this.muted ? 'mute' : 'unMute');
    if (!this.muted) {
      this._cmd('setVolume', [Math.round(this.volume * 100)]);
    }
  }

  setPlaybackRate(rate) {
    const r = Math.max(0.5, Math.min(2, Number(rate) || 1));
    this.playbackRate = r;
    this._cmd('setPlaybackRate', [r]);
  }

  _handleMessage(ev) {
    if (!this.iframe || ev.source !== this.iframe.contentWindow) return;
    let msg = ev.data;
    if (typeof msg === 'string') {
      try {
        msg = JSON.parse(msg);
      } catch {
        return;
      }
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.event === 'onReady' || msg.event === 'initialDelivery') {
      if (!this.ready) {
        this.ready = true;
        clearInterval(this._listenTimer);
        if (this.muted) this._cmd('mute');
        else this._cmd('setVolume', [Math.round(this.volume * 100)]);
        if (this._pendingSeek !== null) {
          this._cmd('seekTo', [this._pendingSeek, true]);
          this._pendingSeek = null;
        }
      }
    }

    if (msg.event === 'onError') {
      const code = Number(msg.info);
      this.onError?.(code);
      return;
    }

    if (msg.event === 'onStateChange' && typeof msg.info === 'number') {
      this._applyPlayerState(msg.info);
      return;
    }

    if (msg.event === 'infoDelivery' && msg.info && typeof msg.info === 'object') {
      if (!this.ready) {
        this.ready = true;
        clearInterval(this._listenTimer);
        if (this.muted) this._cmd('mute');
        else this._cmd('setVolume', [Math.round(this.volume * 100)]);
      }
      const info = msg.info;
      if (typeof info.duration === 'number' && info.duration > 0) {
        this.duration = info.duration;
      }
      if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {
        this.currentTime = info.currentTime;
        this.onTimeUpdate?.(this.currentTime, this.duration);
      }
      if (typeof info.playerState === 'number') {
        this._applyPlayerState(info.playerState);
      }
    }
  }

  _applyPlayerState(code) {
    // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    const prevPlaying = this.playing;
    const prevEnded = this.ended;
    if (code === 1) {
      this.playing = true;
      this.paused = false;
      this.ended = false;
    } else if (code === 2) {
      this.playing = false;
      this.paused = true;
    } else if (code === 0) {
      this.playing = false;
      this.paused = true;
      this.ended = true;
      if (!prevEnded) {
        this.onEnded?.();
      }
    }
    if (prevPlaying !== this.playing || code === 0 || code === 1 || code === 2) {
      this.onStateChange?.(code, this.playing);
    }
  }

  destroy() {
    this.unload();
    window.removeEventListener('message', this._onMessage);
  }
}
