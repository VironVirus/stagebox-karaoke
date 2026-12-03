/**
 * Client-side Fair-Play Singer Rotation helper (mirrors lib/rotation.js).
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

  const buckets = new Map();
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

  const currentKey = normalizeSingerKey(currentSinger);
  if (currentKey && buckets.has(currentKey) && orderKeys.length > 1) {
    const idx = orderKeys.indexOf(currentKey);
    if (idx >= 0) {
      orderKeys.splice(idx, 1);
      orderKeys.push(currentKey);
    }
  }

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
