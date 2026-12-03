/**
 * StageBox MP4 Video Thumbnail Generator
 * Extracts a single 320px JPEG preview frame using the bundled ffmpeg binary
 * and caches it in `<dataDir>/thumbs/<trackId>.jpg` so it only runs once per video.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const inFlight = new Map();

export async function ensureVideoThumbnail(trackId, filePath, thumbsDir, ffmpegBin) {
  if (!trackId || !filePath || !thumbsDir) return null;
  const safeId = String(trackId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const outPath = path.join(thumbsDir, `${safeId}.jpg`);

  try {
    const st = await fs.stat(outPath);
    if (st.isFile() && st.size > 0) return outPath;
  } catch {
    // not cached yet
  }

  if (!ffmpegBin) return null;
  if (inFlight.has(safeId)) return inFlight.get(safeId);

  const job = (async () => {
    await fs.mkdir(thumbsDir, { recursive: true });
    const tmpPath = `${outPath}.tmp.jpg`;
    // Try grabbing a frame at 4s (skips black intros), fallback to 0.5s for very short clips
    for (const ss of ['00:00:04', '00:00:00.5']) {
      try {
        await execFileAsync(
          ffmpegBin,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-ss',
            ss,
            '-i',
            filePath,
            '-vframes',
            '1',
            '-vf',
            'scale=320:-2',
            '-q:v',
            '5',
            tmpPath,
          ],
          { timeout: 12000 }
        );
        const st = await fs.stat(tmpPath).catch(() => null);
        if (st && st.size > 0) {
          await fs.rename(tmpPath, outPath);
          return outPath;
        }
      } catch {
        await fs.unlink(tmpPath).catch(() => {});
      }
    }
    return null;
  })();

  inFlight.set(safeId, job);
  try {
    return await job;
  } finally {
    inFlight.delete(safeId);
  }
}
