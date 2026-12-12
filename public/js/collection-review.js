/** Mark likely repeat songs without removing any video from the loaded list. */
export function reviewCollectionVideos(videos = []) {
  const firstBySong = new Map();
  return videos.map((video) => {
    const key = String(video.songKey || '');
    const first = key ? firstBySong.get(key) : null;
    if (key && !first) firstBySong.set(key, video);
    const existing = video.existingMatch;
    return {
      ...video,
      duplicateType: existing?.type || (first ? 'collection' : ''),
      duplicateOf: existing?.title || first?.title || '',
    };
  });
}
