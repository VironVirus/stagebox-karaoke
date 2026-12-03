/**
 * StageBox Audio Loudness Analyzer & Normalizer
 * Uses the bundled ffmpeg binary's `volumedetect` filter to measure mean/peak
 * volume once per track and compute a safe, clip-free linear playback gain.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function parseVolumeDetectOutput(stderr = '') {
  const meanMatch = String(stderr).match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  const maxMatch = String(stderr).match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
  if (!meanMatch) return null;
  const meanDb = Number(meanMatch[1]);
  const maxDb = maxMatch ? Number(maxMatch[1]) : 0;
  if (!Number.isFinite(meanDb)) return null;
  return { meanDb, maxDb: Number.isFinite(maxDb) ? maxDb : 0 };
}

/**
 * Computes a safe linear gain multiplier targeting `targetDb` (-14 dB default),
 * capped so peaks never exceed -0.5 dB (preventing distortion/clipping).
 */
export function computeNormalizationGain(meanDb, maxDb = 0, targetDb = -14) {
  if (!Number.isFinite(meanDb) || meanDb <= -70) return 1.0;
  let deltaDb = targetDb - meanDb;
  if (Number.isFinite(maxDb)) {
    const maxAllowedBoost = -0.5 - maxDb;
    if (deltaDb > maxAllowedBoost) deltaDb = maxAllowedBoost;
  }
  // Clamp adjustment to [-10 dB, +8 dB] so extreme files stay musical
  deltaDb = Math.max(-10, Math.min(8, deltaDb));
  const linear = Math.pow(10, deltaDb / 20);
  return Math.round(linear * 1000) / 1000;
}

export async function analyzeTrackLoudness(filePath, ffmpegBin) {
  if (!filePath || !ffmpegBin) return null;
  try {
    const { stderr } = await execFileAsync(
      ffmpegBin,
      ['-hide_banner', '-nostats', '-i', filePath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
      { timeout: 25000, maxBuffer: 4 * 1024 * 1024 }
    );
    const parsed = parseVolumeDetectOutput(stderr);
    if (!parsed) return null;
    const normGain = computeNormalizationGain(parsed.meanDb, parsed.maxDb);
    return {
      loudnessDb: parsed.meanDb,
      maxDb: parsed.maxDb,
      normGain,
    };
  } catch {
    return null;
  }
}
