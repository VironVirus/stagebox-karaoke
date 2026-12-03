/**
 * Smooth 60fps Karaoke Stage Visualizer for MP3 / Audio tracks.
 * Reacts live to Web Audio FFT data and idles gracefully when paused.
 */

export class StageVisualizer {
  constructor(canvas, audioEngine) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.audio = audioEngine;
    this.running = false;
    this.rafId = null;
    this.freqData = new Uint8Array(128);
    this.peaks = new Float32Array(48);
    this.phase = 0;
    this.particles = Array.from({ length: 28 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 1.5 + Math.random() * 2.8,
      vx: (Math.random() - 0.5) * 0.0005,
      vy: -0.0004 - Math.random() * 0.0008,
      hue: Math.random() > 0.5 ? 345 : 178,
      alpha: 0.15 + Math.random() * 0.35,
    }));

    this._onResize = () => {
      if (this._resizeRaf) return;
      this._resizeRaf = requestAnimationFrame(() => {
        this._resizeRaf = null;
        this.resize();
      });
    };
    this._ro = new ResizeObserver(this._onResize);
    this._ro.observe(this.canvas);
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(300, Math.floor(rect.width));
    this.height = Math.max(180, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pre-build reusable bar gradients to avoid per-frame allocations
    const baseY = this.height - 18;
    const topY = baseY - this.height * 0.24;
    this._pinkGrad = this.ctx.createLinearGradient(0, baseY, 0, topY);
    this._pinkGrad.addColorStop(0, 'rgba(255, 46, 99, 0.35)');
    this._pinkGrad.addColorStop(1, 'rgba(255, 95, 138, 0.92)');

    this._cyanGrad = this.ctx.createLinearGradient(0, baseY, 0, topY);
    this._cyanGrad.addColorStop(0, 'rgba(8, 217, 214, 0.35)');
    this._cyanGrad.addColorStop(1, 'rgba(56, 232, 230, 0.92)');
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._lastFrame = 0;
    const tick = (ts) => {
      if (!this.running) return;
      // Cap at ~30fps for smooth, low-CPU rendering
      if (ts - this._lastFrame >= 32) {
        this._lastFrame = ts;
        this.draw();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  draw() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    this.phase += 0.015;

    const hasAudio = this.audio && this.audio.getFrequencyData(this.freqData);
    let bassEnergy = 0;
    if (hasAudio) {
      for (let i = 0; i < 10; i++) bassEnergy += this.freqData[i];
      bassEnergy = bassEnergy / (10 * 255);
    }

    // Clear with deep velvet stage backdrop
    ctx.clearRect(0, 0, w, h);

    // Ambient pulsing stage spotlights
    const spot1X = w * (0.24 + Math.sin(this.phase * 0.7) * 0.06);
    const spot1Y = h * 0.28;
    const r1 = Math.max(w, h) * (0.42 + bassEnergy * 0.14);
    const grad1 = ctx.createRadialGradient(spot1X, spot1Y, 10, spot1X, spot1Y, r1);
    grad1.addColorStop(0, `rgba(255, 46, 99, ${0.18 + bassEnergy * 0.16})`);
    grad1.addColorStop(0.6, `rgba(124, 58, 237, ${0.06 + bassEnergy * 0.05})`);
    grad1.addColorStop(1, 'rgba(9, 9, 15, 0)');
    ctx.fillStyle = grad1;
    ctx.fillRect(0, 0, w, h);

    const spot2X = w * (0.76 + Math.cos(this.phase * 0.6) * 0.06);
    const spot2Y = h * 0.34;
    const r2 = Math.max(w, h) * (0.38 + bassEnergy * 0.12);
    const grad2 = ctx.createRadialGradient(spot2X, spot2Y, 10, spot2X, spot2Y, r2);
    grad2.addColorStop(0, `rgba(8, 217, 214, ${0.15 + bassEnergy * 0.14})`);
    grad2.addColorStop(0.6, `rgba(56, 189, 248, ${0.04 + bassEnergy * 0.04})`);
    grad2.addColorStop(1, 'rgba(9, 9, 15, 0)');
    ctx.fillStyle = grad2;
    ctx.fillRect(0, 0, w, h);

    // Floating ambient stage particles
    const speedBoost = 1 + bassEnergy * 2.4;
    for (const p of this.particles) {
      p.x += p.vx * speedBoost;
      p.y += p.vy * speedBoost;
      if (p.y < -0.05) {
        p.y = 1.05;
        p.x = Math.random();
      }
      if (p.x < 0) p.x = 1;
      if (p.x > 1) p.x = 0;

      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, p.r * (1 + bassEnergy * 0.4), 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 95%, 65%, ${p.alpha + bassEnergy * 0.18})`;
      ctx.fill();
    }

    // Mirrored neon spectrum bars along the lower stage horizon
    const barCount = 48;
    const maxBarH = h * 0.24;
    const baseY = h - 18;
    const totalW = Math.min(w * 0.88, 920);
    const startX = (w - totalW) / 2;
    const slotW = totalW / barCount;
    const barW = Math.max(3, slotW * 0.56);

    for (let i = 0; i < barCount; i++) {
      // Mirror frequency bins symmetrically from center outwards
      const distFromCenter = Math.abs(i - (barCount - 1) / 2) / (barCount / 2);
      const bin = Math.min(60, Math.floor(distFromCenter * 46) + 1);
      let norm = 0;
      if (hasAudio) {
        norm = this.freqData[bin] / 255;
      }
      // Subtle ambient breathing wave even when silent/paused
      const idleWave = 0.06 + 0.04 * Math.sin(this.phase * 2.2 + i * 0.35);
      const val = Math.max(idleWave, norm);

      // Smooth peak decay
      this.peaks[i] = Math.max(val, this.peaks[i] - 0.012);

      const barH = val * maxBarH;
      const x = startX + i * slotW + (slotW - barW) / 2;
      const y = baseY - barH;

      const t = i / (barCount - 1);
      ctx.fillStyle = t < 0.5 ? this._pinkGrad : this._cyanGrad;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, [3, 3, 1, 1]);
      ctx.fill();

      // Floating peak cap
      const peakY = baseY - this.peaks[i] * maxBarH - 4;
      ctx.fillStyle = t < 0.5 ? 'rgba(255, 184, 0, 0.85)' : 'rgba(186, 250, 255, 0.85)';
      ctx.fillRect(x, peakY, barW, 2);
    }
  }
}
