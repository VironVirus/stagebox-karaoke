/**
 * Fair-Play Singer Rotation ("Round-Robin" Queue Interleaver)
 *
 * Interleaves queued songs by singer so one person queuing multiple tracks in a row
 * cannot monopolize the microphone (e.g., Alex, Alex, Alex, Maya, Maya, Sam -> Maya, Sam, Alex, Maya, Alex, Alex
 * when Alex is currently on stage, or Alex, Maya, Sam, Alex, Maya, Alex when stage is empty).
 *
 * Guarantees:
 * - Case-insensitive singer grouping ("Alex" and "alex" share one rotation bucket)
 * - Preserves each individual singer's own song order
 * - Preserves first-come-first-served order among singers
 * - Places `currentSinger` at the end of Round 1 so they don't go back-to-back
 * - Preserves unassigned ("") tracks cleanly as individual single-slot entries in order
 */

export function normalizeSingerKey(singer) {
  return String(singer || '').trim().toLowerCase();
}

export function applyFairPlayRotation(queue, currentSinger = '') {
  if (!Array.isArray(queue) || queue.length <= 1) {
    return {
      queue: Array.isArray(queue) ? [...queue] : [],
      singerOrder: [],
      changed: false,
    };
  }

  const buckets = new Map(); // key -> { display, items: [] }
  const orderKeys = [];
  let anonCounter = 0;

  for (const item of queue) {
    const norm = normalizeSingerKey(item?.singer);
    const key = norm || `__open_${anonCounter++}`;
    if (!buckets.has(key)) {
      buckets.set(key, {
        display: String(item?.singer || '').trim() || 'Open Mic',
        isNamed: Boolean(norm),
        items: [],
      });
      orderKeys.push(key);
    }
    buckets.get(key).items.push(item);
  }

  // If the currently performing singer also has songs queued, move them to the end of Round 1
  const currentKey = normalizeSingerKey(currentSinger);
  if (currentKey && buckets.has(currentKey) && orderKeys.length > 1) {
    const idx = orderKeys.indexOf(currentKey);
    if (idx >= 0) {
      orderKeys.splice(idx, 1);
      orderKeys.push(currentKey);
    }
  }

  // Round-robin interleave across buckets
  const rotated = [];
  let remaining = queue.length;
  while (remaining > 0) {
    let progressed = false;
    for (const key of orderKeys) {
      const bucket = buckets.get(key);
      if (bucket.items.length > 0) {
        rotated.push(bucket.items.shift());
        remaining--;
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  const changed = rotated.some((item, idx) => item !== queue[idx]);
  const singerOrder = orderKeys
    .map((k) => buckets.get(k))
    .filter((b) => b.isNamed)
    .map((b) => b.display);

  return { queue: rotated, singerOrder, changed };
}
