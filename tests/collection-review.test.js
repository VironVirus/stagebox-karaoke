import { it } from 'node:test';
import assert from 'node:assert/strict';
import { songMatchKey } from '../lib/library-tools.js';
import { reviewCollectionVideos } from '../public/js/collection-review.js';

it('recognizes likely repeats across karaoke titles while preserving different keys', () => {
  const library = songMatchKey({ title: 'Hello', artist: 'Adele' });
  assert.equal(songMatchKey({ title: 'Adele - Hello (Karaoke Version)' }), library);
  assert.equal(songMatchKey({ title: 'Adele - Hello - Karaoke Version' }), library);
  assert.equal(songMatchKey({ title: 'Adele Hello Karaoke' }), library);
  assert.notEqual(songMatchKey({ title: 'Adele - Hello (Male Key)' }), songMatchKey({ title: 'Adele - Hello (Female Key)' }));
  assert.equal(songMatchKey({ title: 'Hello' }), '');
  assert.equal(songMatchKey({ title: 'Private video' }), '');
});

it('flags a repeat in a loaded playlist but leaves all videos available to select', () => {
  const key = songMatchKey({ title: 'Adele - Hello (Karaoke Version)' });
  const videos = reviewCollectionVideos([
    { id: 'ABcdefghI01', title: 'Adele - Hello (Karaoke Version)', songKey: key },
    { id: 'ABcdefghI02', title: 'Adele - Hello - Karaoke Version', songKey: key },
    { id: 'ABcdefghI03', title: 'Other song', songKey: 'title:other song' },
  ]);
  assert.equal(videos.length, 3);
  assert.equal(videos[0].duplicateType, '');
  assert.equal(videos[1].duplicateType, 'collection');
  assert.equal(videos[1].duplicateOf, videos[0].title);
  assert.equal(videos[2].duplicateType, '');
});

it('prioritizes already-saved and queued matches over playlist repeats', () => {
  const key = songMatchKey({ title: 'Adele - Hello' });
  const videos = reviewCollectionVideos([
    { id: 'ABcdefghI01', title: 'Adele - Hello', songKey: key, existingMatch: { type: 'saved' } },
    { id: 'ABcdefghI02', title: 'Adele - Hello Karaoke', songKey: key, existingMatch: { type: 'queued' } },
  ]);
  assert.equal(videos[0].duplicateType, 'saved');
  assert.equal(videos[1].duplicateType, 'queued');
});
