/**
 * StageBox Fun Karaoke Mic Scoring Engine
 * Computes a fun, encouraging karaoke score (65-100), star rating (3-5 stars),
 * and party badge based on real-time microphone vocal energy & pitch steadiness.
 */

export function estimatePitchHz(timeDomainBuffer, sampleRate = 48000) {
  if (!timeDomainBuffer || timeDomainBuffer.length < 256) return null;
  const n = timeDomainBuffer.length;
  let rms = 0;
  for (let i = 0; i < n; i++) {
    const v = timeDomainBuffer[i];
    rms += v * v;
  }
  rms = Math.sqrt(rms / n);
  if (rms < 0.018) return null; // Silence / room noise

  // Simple autocorrelation in human vocal range (85 Hz - 900 Hz)
  const minLag = Math.max(16, Math.floor(sampleRate / 900));
  const maxLag = Math.min(Math.floor(n / 2), Math.floor(sampleRate / 85));
  let bestLag = -1;
  let bestCorr = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i < n - lag; i++) {
      corr += timeDomainBuffer[i] * timeDomainBuffer[i + lag];
    }
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestCorr < 0.02) return null;
  return sampleRate / bestLag;
}

export function computeFinalKaraokeScore({
  totalSamples = 0,
  activeVocalSamples = 0,
  steadyPitchSamples = 0,
  energySum = 0,
} = {}) {
  if (activeVocalSamples < 6 || totalSamples < 10) return null;

  const activityRatio = Math.min(1, activeVocalSamples / Math.max(1, totalSamples * 0.55));
  const stabilityRatio = Math.min(1, steadyPitchSamples / Math.max(1, activeVocalSamples));
  const avgEnergy = Math.min(1, (energySum / Math.max(1, activeVocalSamples)) * 6.5);

  // Fun, crowd-pleasing karaoke scale: 68..100
  const raw = 66 + activityRatio * 14 + stabilityRatio * 14 + avgEnergy * 6;
  const score = Math.max(65, Math.min(100, Math.round(raw)));

  let stars = 3;
  let title = 'Crowd Pleaser!';
  let emoji = '👏';
  if (score >= 95) {
    stars = 5;
    title = 'Stage Legend!';
    emoji = '🏆';
  } else if (score >= 88) {
    stars = 5;
    title = 'Crowd Favorite!';
    emoji = '🌟';
  } else if (score >= 80) {
    stars = 4;
    title = 'Showstopper!';
    emoji = '🎤';
  } else if (score >= 72) {
    stars = 4;
    title = 'Great Energy!';
    emoji = '🔥';
  }

  return { score, stars, title, emoji };
}

export class MicScoreTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.totalSamples = 0;
    this.activeVocalSamples = 0;
    this.steadyPitchSamples = 0;
    this.energySum = 0;
    this._lastPitchHz = null;
  }

  addSample({ rms = 0, pitchHz = null } = {}) {
    this.totalSamples += 1;
    if (rms >= 0.018) {
      this.activeVocalSamples += 1;
      this.energySum += Math.min(0.4, rms);
      if (pitchHz && this._lastPitchHz) {
        const semitoneDiff = Math.abs(12 * Math.log2(pitchHz / this._lastPitchHz));
        if (semitoneDiff <= 2.5) {
          this.steadyPitchSamples += 1;
        }
      }
      if (pitchHz) this._lastPitchHz = pitchHz;
    }
  }

  getLiveScore() {
    const res = computeFinalKaraokeScore(this);
    return res ? res.score : null;
  }

  finalize() {
    return computeFinalKaraokeScore(this);
  }
}
