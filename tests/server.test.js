import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createKaraokeServer } from '../server.js';
import { KaraokeStore } from '../lib/store.js';
import { parseId3Buffer } from '../lib/id3.js';
import { parseFilenameMetadata } from '../lib/media.js';
import { generateQrMatrix, generateQrSvg } from '../lib/qr.js';
import {
  parseMacFilenamesPlist,
  parseWinCfHdrop,
  parseWinFileNameW,
  parseTextFilePaths,
  readElectronClipboardPaths,
} from '../lib/clipboard-paths.js';
import { applyFairPlayRotation } from '../lib/rotation.js';
import { YoutubeDownloader, validateYoutubeUrl, validateYoutubeCollectionUrl } from '../lib/downloader.js';
import { selectNextBgTrack } from '../public/js/bg-music.js';
import { parseVolumeDetectOutput, computeNormalizationGain } from '../lib/loudness.js';
import { MicScoreTracker, computeFinalKaraokeScore } from '../public/js/scoring.js';
import { parseLyricsAuto, getActiveLyricIndex } from '../public/js/lyrics.js';
import { cleanLyricsQueryText, extractSearchFields, lookupLyricsFromLrclib } from '../lib/lyrics-lookup.js';
import {
  cleanTrackTitleAndArtist,
  previewTitleCleanup,
  findDuplicateGroups,
  buildSongbookData,
  songMatchKey,
} from '../lib/library-tools.js';

/** Builds a minimal valid ID3v2.3 header with TIT2, TPE1, USLT, and APIC frames */
function buildSyntheticMp3WithId3({ title, artist, lyrics }) {
  const frames = [];

  const makeTextFrame = (id, text) => {
    const payload = Buffer.concat([Buffer.from([0x03]), Buffer.from(text, 'utf8')]);
    const header = Buffer.alloc(10);
    header.write(id, 0, 'latin1');
    header.writeUInt32BE(payload.length, 4);
    return Buffer.concat([header, payload]);
  };

  if (title) frames.push(makeTextFrame('TIT2', title));
  if (artist) frames.push(makeTextFrame('TPE1', artist));

  if (lyrics) {
    // encoding (utf8=3), lang ('eng'), desc ('\0'), lyrics
    const payload = Buffer.concat([
      Buffer.from([0x03]),
      Buffer.from('eng', 'latin1'),
      Buffer.from([0x00]),
      Buffer.from(lyrics, 'utf8'),
    ]);
    const header = Buffer.alloc(10);
    header.write('USLT', 0, 'latin1');
    header.writeUInt32BE(payload.length, 4);
    frames.push(Buffer.concat([header, payload]));
  }

  // Minimal 1x1 fake JPEG cover in APIC
  const imgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const apicPayload = Buffer.concat([
    Buffer.from([0x00]),
    Buffer.from('image/jpeg', 'latin1'),
    Buffer.from([0x00, 0x03, 0x00]), // null + cover type 3 + empty desc null
    imgBytes,
  ]);
  const apicHeader = Buffer.alloc(10);
  apicHeader.write('APIC', 0, 'latin1');
  apicHeader.writeUInt32BE(apicPayload.length, 4);
  frames.push(Buffer.concat([apicHeader, apicPayload]));

  const body = Buffer.concat(frames);
  const tagSize = body.length;
  const id3Header = Buffer.alloc(10);
  id3Header.write('ID3', 0, 'latin1');
  id3Header[3] = 3; // v2.3
  id3Header[4] = 0;
  id3Header[5] = 0;
  // synchsafe size
  id3Header[6] = (tagSize >> 21) & 0x7f;
  id3Header[7] = (tagSize >> 14) & 0x7f;
  id3Header[8] = (tagSize >> 7) & 0x7f;
  id3Header[9] = tagSize & 0x7f;

  // Append dummy MP3 frame bytes after tag
  const audioDummy = Buffer.alloc(256, 0xaa);
  return Buffer.concat([id3Header, body, audioDummy]);
}

describe('Filename & ID3 & Lyrics Parsers', () => {
  it('parses Artist - Title and underscore track filenames cleanly', () => {
    assert.deepEqual(parseFilenameMetadata('Queen - Bohemian Rhapsody (Karaoke).mp4'), {
      artist: 'Queen',
      title: 'Bohemian Rhapsody (Karaoke)',
    });
    assert.deepEqual(parseFilenameMetadata('01_Whitney_Houston_-_I_Will_Always_Love_You.mp3'), {
      artist: 'Whitney Houston',
      title: 'I Will Always Love You',
    });
    assert.deepEqual(parseFilenameMetadata('PartyAnthem.mp4'), {
      artist: 'Local Track',
      title: 'PartyAnthem',
    });
  });

  it('extracts ID3v2 title, artist, lyrics, and embedded cover art from MP3 buffer', () => {
    const buf = buildSyntheticMp3WithId3({
      title: 'Neon Nights',
      artist: 'The Synth Crew',
      lyrics: '[00:05.00]Under the neon glow',
    });
    const meta = parseId3Buffer(buf);
    assert.equal(meta.title, 'Neon Nights');
    assert.equal(meta.artist, 'The Synth Crew');
    assert.equal(meta.lyrics, '[00:05.00]Under the neon glow');
    assert.equal(meta.hasCover, true);
    assert.equal(meta.coverMime, 'image/jpeg');
    assert.equal(meta.coverBuffer.length, 4);
  });

  it('parses LRC, SRT, VTT, and plain lyrics and resolves active lyric line', () => {
    const lrc = parseLyricsAuto('[offset:500]\n[00:02.00][00:10.00]Sing along!\n[00:06.00]Second line');
    assert.equal(lrc.isTimed, true);
    assert.equal(lrc.lines.length, 3);
    assert.equal(lrc.lines[0].time, 2.5);
    assert.equal(getActiveLyricIndex(lrc, 3.0), 0);
    assert.equal(getActiveLyricIndex(lrc, 7.0), 1);
    assert.equal(getActiveLyricIndex(lrc, 11.0), 2);

    const srt = parseLyricsAuto('1\n00:00:01,500 --> 00:00:04,000\nHello stage!\n\n2\n00:00:05,000 --> 00:00:08,000\nKeep singing!');
    assert.equal(srt.isTimed, true);
    assert.equal(srt.lines.length, 2);
    assert.equal(srt.lines[1].text, 'Keep singing!');

    const plain = parseLyricsAuto('Line one\nLine two\nLine three');
    assert.equal(plain.isTimed, false);
    assert.equal(plain.lines.length, 3);
    assert.equal(getActiveLyricIndex(plain, 50, 100), 1);
  });
});

describe('Show recovery', () => {
  it('keeps missing queued songs and recovers the last good saved state', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stagebox-recovery-'));
    try {
      const store = new KaraokeStore(root);
      await store.init();
      const folder = path.join(root, 'songs');
      const first = { id: 'first', path: path.join(folder, 'first.mp3'), sourceFolder: folder, title: 'First' };
      const unused = { id: 'unused', path: path.join(folder, 'unused.mp3'), sourceFolder: folder, title: 'Unused' };
      store.addFolder(folder, [first, unused]);
      store.state.queue.push({ queueId: 'q1', trackId: 'first', singer: 'DJ' });
      await store.save();
      store.updateSettings({ partyTitle: 'Recovery test' });
      await store.save();
      store.addFolder(folder, []);
      assert.equal(store.state.tracks.first.available, false);
      assert.equal(store.state.tracks.unused, undefined);
      assert.equal(store.state.queue[0].trackId, 'first');
      store.relinkTrack('first', { id: 'replacement', path: path.join(root, 'replacement.mp3'), title: 'Replacement' });
      assert.equal(store.state.queue[0].trackId, 'replacement');
      assert.equal(store.state.tracks.replacement.available, true);
      await fs.writeFile(store.stateFile, '{broken json');
      const restored = new KaraokeStore(root);
      await restored.init();
      assert.equal(restored.state.queue[0].trackId, 'first');
      assert.equal(restored.state.tracks.first.title, 'First');
      const savedRaw = await fs.readFile(restored.stateFile, 'utf8');
      assert.doesNotThrow(() => JSON.parse(savedRaw));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('Pre-show API', () => {
  it('reports missing queue files and restores them through relinking', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'stagebox-show-check-'));
    const songs = path.join(root, 'songs');
    const original = path.join(songs, 'Original.mp3');
    const replacement = path.join(root, 'Replacement.mp3');
    await fs.mkdir(songs);
    await fs.writeFile(original, Buffer.from('test media'));
    await fs.writeFile(replacement, Buffer.from('replacement media'));
    const created = await createKaraokeServer({ dataDir: path.join(root, 'data'), defaultFolderDir: path.join(root, 'desktop') });
    const testServer = created.server;
    await new Promise((resolve) => testServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${testServer.address().port}`;
    try {
      const linked = await fetch(`${url}/api/folders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: songs }),
      }).then((response) => response.json());
      const trackId = linked.tracks[0].id;
      await fetch(`${url}/api/queue`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ queue: [{ queueId: 'show-q1', trackId, singer: 'Tester' }] }),
      });
      await fs.unlink(original);
      let check = await fetch(`${url}/api/show-check`).then((response) => response.json());
      assert.equal(check.queueCount, 1);
      assert.equal(check.missing[0].trackId, trackId);
      const relinked = await fetch(`${url}/api/tracks/${trackId}/relink`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: replacement }),
      }).then((response) => response.json());
      assert.equal(relinked.ok, true);
      assert.equal(relinked.state.queue[0].trackId, relinked.track.id);
      check = await fetch(`${url}/api/show-check`).then((response) => response.json());
      assert.equal(check.missing.length, 0);
    } finally {
      await new Promise((resolve) => testServer.close(resolve));
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('Karaoke Local Server API & Streaming', () => {
  let tmpRoot;
  let dataDir;
  let mediaDir;
  let desktopDir;
  let server;
  let baseUrl;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagebox-test-'));
    dataDir = path.join(tmpRoot, 'data');
    mediaDir = path.join(tmpRoot, 'songs');
    desktopDir = path.join(tmpRoot, 'Desktop', 'StageBox Karaoke');
    await fs.mkdir(mediaDir, { recursive: true });

    // Create sample MP4, MP3 (with ID3), and matching sidecar LRC
    await fs.writeFile(
      path.join(mediaDir, 'Adele - Rolling In The Deep (Karaoke).mp4'),
      Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz')
    );
    await fs.writeFile(
      path.join(mediaDir, 'midnight_ballad.mp3'),
      buildSyntheticMp3WithId3({
        title: 'Midnight Ballad',
        artist: 'Luna Echo',
        lyrics: 'Embedded fallback lyrics',
      })
    );
    await fs.writeFile(
      path.join(mediaDir, 'midnight_ballad.lrc'),
      '[00:01.00]Sidecar synced line one\n[00:04.50]Sidecar synced line two\n'
    );

    const created = await createKaraokeServer({
      dataDir,
      defaultFolderDir: desktopDir,
      batchDelayMinMs: 0,
      batchDelayMaxMs: 0,
    });
    server = created.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('links a local folder, discovers MP4 & MP3 tracks, and supports Range streaming + cover + lyrics', async () => {
    // Health check
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    // Browse temp folder
    const browse = await fetch(`${baseUrl}/api/fs/browse?path=${encodeURIComponent(mediaDir)}`).then((r) =>
      r.json()
    );
    assert.equal(browse.mediaCount, 2);

    // Link folder
    const linkRes = await fetch(`${baseUrl}/api/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: mediaDir }),
    }).then((r) => r.json());

    assert.equal(linkRes.totalInFolder, 2);
    assert.equal(linkRes.state.tracks.length, 2);

    const mp4 = linkRes.state.tracks.find((t) => t.format === 'MP4');
    const mp3 = linkRes.state.tracks.find((t) => t.format === 'MP3');
    assert.ok(mp4);
    assert.ok(mp3);
    assert.equal(mp4.artist, 'Adele');
    assert.equal(mp3.title, 'Midnight Ballad');
    assert.equal(mp3.artist, 'Luna Echo');
    assert.equal(mp3.hasCover, true);
    assert.equal(mp3.hasLyrics, true);

    // HTTP Range request (206 Partial Content) on MP4
    const rangeRes = await fetch(`${baseUrl}/api/media/${mp4.id}`, {
      headers: { Range: 'bytes=10-19' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 10-19/62');
    assert.equal(await rangeRes.text(), 'ABCDEFGHIJ');

    // Invalid Range returns 416
    const badRange = await fetch(`${baseUrl}/api/media/${mp4.id}`, {
      headers: { Range: 'bytes=999-1000' },
    });
    assert.equal(badRange.status, 416);

    // Embedded cover art endpoint
    const coverRes = await fetch(`${baseUrl}/api/cover/${mp3.id}`);
    assert.equal(coverRes.status, 200);
    assert.equal(coverRes.headers.get('content-type'), 'image/jpeg');

    // Sidecar LRC lyrics auto-paired
    const lyrRes = await fetch(`${baseUrl}/api/lyrics/${mp3.id}`).then((r) => r.json());
    assert.equal(lyrRes.source, 'sidecar');
    assert.match(lyrRes.text, /Sidecar synced line one/);

    // Custom lyrics override
    await fetch(`${baseUrl}/api/lyrics/${mp3.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[00:02.00]Custom updated line' }),
    });
    const lyrCustom = await fetch(`${baseUrl}/api/lyrics/${mp3.id}`).then((r) => r.json());
    assert.equal(lyrCustom.source, 'custom');
    assert.equal(lyrCustom.text, '[00:02.00]Custom updated line');

    // Save queue & settings and verify persistence
    await fetch(`${baseUrl}/api/queue`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        queue: [
          { queueId: 'q1', trackId: mp4.id, singer: 'Alex', addedAt: Date.now() },
          { queueId: 'q2', trackId: mp3.id, singer: 'Maya', addedAt: Date.now() },
        ],
      }),
    });

    // Spin up a second server pointing to same dataDir to verify state persisted to disk
    const reloaded = await createKaraokeServer({ dataDir, defaultFolderDir: desktopDir });
    assert.equal(reloaded.store.state.queue.length, 2);
    assert.equal(reloaded.store.state.queue[0].singer, 'Alex');
    assert.equal(Object.keys(reloaded.store.state.tracks).length, 2);
    reloaded.folderWatcher.closeAll();

    // Upload a track permanently
    const uploadRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { 'X-File-Name': encodeURIComponent('Encore - Crowd Favorite.mp3') },
      body: Buffer.from('FAKE_MP3_PAYLOAD'),
    }).then((r) => r.json());
    assert.equal(uploadRes.track.title, 'Crowd Favorite');
    assert.equal(uploadRes.track.artist, 'Encore');

    // Unlink folder cleans folder tracks & their queue entries
    const delRes = await fetch(`${baseUrl}/api/folders`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: mediaDir }),
    }).then((r) => r.json());
    assert.equal(delRes.removed, 2);
    assert.equal(delRes.state.queue.length, 0);
    // Uploaded track remains intact
    assert.equal(delRes.state.tracks.length, 1);
  });

  it('generates valid QR code matrices & SVGs and supports playlists, atomic queue ops, and SSE remote sync', async () => {
    // 1. Verify QR generator (31-byte LAN URL fits Version 2 = 25x25)
    const qrMat = generateQrMatrix('http://192.168.1.42:3456/remote');
    assert.equal(qrMat.length, 25);
    // Check top-left, top-right, bottom-left finder centers & fixed dark module
    assert.equal(qrMat[3][3], 1);
    assert.equal(qrMat[3][21], 1);
    assert.equal(qrMat[21][3], 1);
    assert.equal(qrMat[25 - 8][8], 1);
    const svg = generateQrSvg('http://192.168.1.42:3456/remote');
    assert.match(svg, /^<svg .*viewBox="0 0 33 33"/);

    // 2. Verify /api/network endpoint & spoiler-free TV default
    const net = await fetch(`${baseUrl}/api/network`).then((r) => r.json());
    assert.ok(net.remoteUrl.endsWith('/remote'));
    assert.ok(net.viewUrl.includes('/remote?view=1'));
    assert.match(net.qrSvg, /^<svg /);

    const state0 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.equal(state0.settings.tvSpoilerFree, true);
    assert.equal(state0.tracks.length, 1);
    const t1 = state0.tracks[0];

    // Upload a second track for playlist & reorder testing
    const up2 = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { 'X-File-Name': encodeURIComponent('Party DJ - Dance Floor.mp4') },
      body: Buffer.from('FAKE_MP4_DATA'),
    }).then((r) => r.json());
    const t2 = up2.track;

    // 3. Create playlist, add item, reorder, rename, load into queue
    const plCreate = await fetch(`${baseUrl}/api/playlists`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Friday Karaoke',
        items: [{ trackId: t1.id, singer: 'Alex' }],
      }),
    }).then((r) => r.json());
    assert.equal(plCreate.playlist.name, 'Friday Karaoke');
    assert.equal(plCreate.playlist.items.length, 1);

    const plAdd = await fetch(`${baseUrl}/api/playlists/${plCreate.playlist.id}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: t2.id, singer: 'Maya' }),
    }).then((r) => r.json());
    assert.equal(plAdd.playlist.items.length, 2);

    // Reorder playlist items (swap t2 before t1) & rename
    const reversed = [...plAdd.playlist.items].reverse();
    const plPatch = await fetch(`${baseUrl}/api/playlists/${plCreate.playlist.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Weekend Hits', items: reversed }),
    }).then((r) => r.json());
    assert.equal(plPatch.playlist.name, 'Weekend Hits');
    assert.equal(plPatch.playlist.items[0].trackId, t2.id);

    // Load playlist into live queue
    const loaded = await fetch(`${baseUrl}/api/playlists/${plCreate.playlist.id}/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'replace' }),
    }).then((r) => r.json());
    assert.equal(loaded.addedCount, 2);
    assert.equal(loaded.queue[0].trackId, t2.id);
    assert.equal(loaded.queue[1].trackId, t1.id);

    // Atomic queue reorder & add
    const reordered = await fetch(`${baseUrl}/api/queue/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromIndex: 1, toIndex: 0 }),
    }).then((r) => r.json());
    assert.equal(reordered.queue[0].trackId, t1.id);

    // 4. Verify SSE stream receives remote command sent to host
    const ctrl = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events?role=host`, { signal: ctrl.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // Send a remote playback command after SSE connects
    setTimeout(() => {
      fetch(`${baseUrl}/api/remote/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'next' }),
      }).catch(() => {});
    }, 60);

    let gotCommand = false;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !gotCommand) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes('event: command') && buffer.includes('"action":"next"')) {
        gotCommand = true;
      }
    }
    ctrl.abort();
    assert.equal(gotCommand, true);

    // 5. Verify /remote and /tv friendly HTML routes serve 200 OK
    const remoteHtml = await fetch(`${baseUrl}/remote`);
    assert.equal(remoteHtml.status, 200);
    assert.match(await remoteHtml.text(), /StageBox Remote/);

    const tvHtml = await fetch(`${baseUrl}/tv`);
    assert.equal(tvHtml.status, 200);
    assert.match(await tvHtml.text(), /Spoiler-Free Mode/);

    // Clean up playlist
    const delPl = await fetch(`${baseUrl}/api/playlists/${plCreate.playlist.id}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.equal(delPl.playlists.length, 0);
  });

  it('parses macOS & Windows clipboard file payloads and imports dropped/pasted folders via /api/import/paths', async () => {
    // 1. macOS Finder NSFilenamesPboardType XML plist with XML entities
    const macPlist = Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>
       <plist version="1.0"><array>
         <string>/Users/mac/Downloads/Simon &amp; Garfunkel - Bridge.mp4</string>
         <string>/Users/mac/Music/Don&apos;t Stop Believin.mp3</string>
       </array></plist>`,
      'utf8'
    );
    assert.deepEqual(parseMacFilenamesPlist(macPlist), [
      '/Users/mac/Downloads/Simon & Garfunkel - Bridge.mp4',
      "/Users/mac/Music/Don't Stop Believin.mp3",
    ]);

    // 2. Windows Explorer CF_HDROP (UTF-16LE multi-file DROPFILES struct)
    const winHeader = Buffer.alloc(20);
    winHeader.writeUInt32LE(20, 0); // pFiles offset
    winHeader.writeUInt32LE(1, 16); // fWide = true (UTF-16LE)
    const winBody = Buffer.from(
      'C:\\Users\\DJ\\Downloads\\Track One.mp4\0C:\\Users\\DJ\\Downloads\\Track Two.mp3\0\0',
      'utf16le'
    );
    assert.deepEqual(parseWinCfHdrop(Buffer.concat([winHeader, winBody])), [
      'C:\\Users\\DJ\\Downloads\\Track One.mp4',
      'C:\\Users\\DJ\\Downloads\\Track Two.mp3',
    ]);

    // 3. Windows FileNameW + plain-text quoted paths + file:// URLs
    assert.deepEqual(
      parseWinFileNameW(Buffer.from('D:\\Karaoke\\Solo.mp3\0', 'utf16le')),
      ['D:\\Karaoke\\Solo.mp3']
    );
    assert.deepEqual(
      parseTextFilePaths(
        '"C:\\Music\\Rock Anthem.mp4"\nfile:///Users/mac/Downloads/Song%201.mp3\n/Users/mac/Music/Ballad.mp3'
      ),
      [
        'C:\\Music\\Rock Anthem.mp4',
        '/Users/mac/Downloads/Song 1.mp3',
        '/Users/mac/Music/Ballad.mp3',
      ]
    );

    // 4. Electron clipboard wrapper dispatches correctly by platform
    const fakeMacClipboard = {
      readBuffer: (fmt) => (fmt === 'NSFilenamesPboardType' ? macPlist : Buffer.alloc(0)),
      read: () => '',
      readText: () => '',
    };
    assert.equal(readElectronClipboardPaths(fakeMacClipboard, 'darwin').length, 2);

    // 5. /api/import/paths supports dropping/pasting an entire folder as well as individual files
    const importRes = await fetch(`${baseUrl}/api/import/paths`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [mediaDir] }),
    }).then((r) => r.json());
    assert.equal(importRes.addedCount, 2);
  });

  it('interleaves singers fairly with Fair-Play Rotation and persists Background Music settings', async () => {
    // 1. Pure round-robin Fair Play unit check (no active singer)
    const sampleQueue = [
      { queueId: '1', trackId: 'a', singer: 'Alex' },
      { queueId: '2', trackId: 'b', singer: 'alex' }, // case-insensitive same singer
      { queueId: '3', trackId: 'c', singer: 'Alex' },
      { queueId: '4', trackId: 'd', singer: 'Maya' },
      { queueId: '5', trackId: 'e', singer: 'Maya' },
      { queueId: '6', trackId: 'f', singer: 'Sam' },
    ];
    const r1 = applyFairPlayRotation(sampleQueue, '');
    assert.deepEqual(
      r1.queue.map((q) => q.queueId),
      ['1', '4', '6', '2', '5', '3']
    );
    assert.deepEqual(r1.singerOrder, ['Alex', 'Maya', 'Sam']);

    // 2. When Alex is currently singing on stage, Maya & Sam go ahead of Alex in Round 1
    const r2 = applyFairPlayRotation(sampleQueue, 'Alex');
    assert.deepEqual(
      r2.queue.map((q) => q.queueId),
      ['4', '6', '1', '5', '2', '3']
    );
    assert.deepEqual(r2.singerOrder, ['Maya', 'Sam', 'Alex']);

    // 3. Server API: enable Fair Play + Background Music settings and test /api/queue/add auto-rotation & /api/queue/rotate
    const state = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const [t1, t2] = state.tracks;
    assert.ok(t1 && t2);

    await fetch(`${baseUrl}/api/queue`, { method: 'DELETE' });
    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fairPlayRotation: true,
        bgMusicEnabled: true,
        bgMusicSource: 'lounge',
        bgMusicVolume: 0.3,
      }),
    }).then((r) => r.json());
    assert.equal(setRes.settings.fairPlayRotation, true);
    assert.equal(setRes.settings.bgMusicEnabled, true);
    assert.equal(setRes.settings.bgMusicVolume, 0.3);

    // Queue 3 songs by Alex then 1 by Maya -> Maya must automatically rotate right after Alex's first song!
    await fetch(`${baseUrl}/api/queue/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: t1.id, singer: 'Alex' }),
    });
    await fetch(`${baseUrl}/api/queue/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: t2.id, singer: 'Alex' }),
    });
    const afterMaya = await fetch(`${baseUrl}/api/queue/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: t1.id, singer: 'Maya' }),
    }).then((r) => r.json());

    assert.deepEqual(
      afterMaya.queue.map((q) => q.singer),
      ['Alex', 'Maya', 'Alex']
    );

    // Explicitly rotate when Alex is on stage -> Maya moves to #1
    const rotRes = await fetch(`${baseUrl}/api/queue/rotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentSinger: 'Alex' }),
    }).then((r) => r.json());
    assert.deepEqual(
      rotRes.queue.map((q) => q.singer),
      ['Maya', 'Alex', 'Alex']
    );
  });

  it('auto-creates and watches Desktop Karaoke folder and validates YouTube URLs', async () => {
    // 1. Validate YouTube URL parser
    assert.equal(validateYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RD123').url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(validateYoutubeUrl('https://youtu.be/dQw4w9WgXcQ?t=42').url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(validateYoutubeUrl('https://www.youtube.com/shorts/abcdefghijk').url, 'https://www.youtube.com/watch?v=abcdefghijk');
    assert.equal(validateYoutubeUrl('https://evil.example.com/watch?v=12345678901').ok, false);
    assert.equal(validateYoutubeUrl('--exec rm -rf /').ok, false);

    // 2. Verify default Desktop folder was auto-created & linked
    const st = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.equal(st.defaultFolder.path, desktopDir);
    assert.ok(st.folders.some((f) => f.path === desktopDir && f.isDefault === true));

    // 3. Verify /api/youtube/status and invalid URL rejection
    const ytStatus = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(ytStatus.defaultFolder.path, desktopDir);
    const badYt = await fetch(`${baseUrl}/api/youtube/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://not-youtube.com/foo' }),
    });
    assert.equal(badYt.status, 400);

    // 4. Drop a new MP4 file directly into the Desktop Karaoke folder -> FolderWatcher auto-detects it!
    const droppedPath = path.join(desktopDir, 'Coldplay - Yellow (Karaoke).mp4');
    await fs.writeFile(droppedPath, Buffer.from('DESKTOP_DROPPED_MP4_BYTES'));

    let detected = false;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const cur = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
      if (cur.tracks.some((t) => t.title === 'Yellow (Karaoke)' && t.artist === 'Coldplay')) {
        detected = true;
        break;
      }
    }
    assert.equal(detected, true, 'FolderWatcher should auto-add tracks dropped into Desktop/StageBox Karaoke');

    // 5. Deleting the file from Desktop folder automatically prunes it from Library
    await fs.unlink(droppedPath);
    let pruned = false;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const cur = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
      if (!cur.tracks.some((t) => t.title === 'Yellow (Karaoke)')) {
        pruned = true;
        break;
      }
    }
    assert.equal(pruned, true, 'FolderWatcher should auto-prune deleted tracks from Desktop/StageBox Karaoke');
  });

  it('pushes Desktop subfolder additions automatically to connected remote users over SSE', async () => {
    const ctrl = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events?role=remote`, { signal: ctrl.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Drop a track inside a subfolder of Desktop/StageBox Karaoke
    const subDir = path.join(desktopDir, '90s Classics');
    await fs.mkdir(subDir, { recursive: true });
    const subTrack = path.join(subDir, 'Oasis - Wonderwall (Karaoke).mp4');
    setTimeout(() => {
      fs.writeFile(subTrack, Buffer.from('SUBFOLDER_MP4_DATA')).catch(() => {});
    }, 100);

    let remoteSawTrack = false;
    let buffer = '';
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !remoteSawTrack) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes('Wonderwall (Karaoke)') && buffer.includes('Oasis')) {
        remoteSawTrack = true;
      }
    }
    ctrl.abort();
    assert.equal(
      remoteSawTrack,
      true,
      'Remote SSE client should automatically receive new songs added to Desktop/StageBox Karaoke subfolders'
    );

    await fs.rm(subDir, { recursive: true, force: true });
  });

  it('runs end-to-end YouTube download into Desktop folder with SSE progress, Library sync, and Fair-Play auto-queue', { skip: process.platform === 'win32' ? 'Unix test binary mock; covered by macOS build' : false }, async () => {
    // Install a fast local mock yt-dlp + ffmpeg inside this isolated test server's dataDir/bin/
    const binDir = path.join(dataDir, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const mockYtDlp = path.join(binDir, 'yt-dlp');
    const mockFfmpeg = path.join(binDir, 'ffmpeg');
    const outFile = path.join(desktopDir, 'Bruno Mars - Uptown Funk (Karaoke).mp4');
    await fs.writeFile(mockFfmpeg, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const mockScript = `#!/bin/sh
echo "STAGEBOX_TITLE:Bruno Mars - Uptown Funk (Karaoke)"
echo "[download]  50.0% of 4.20MiB at 10.0MiB/s"
printf "MOCK_YOUTUBE_MP4_BYTES" > "${outFile}"
echo "[download] 100% of 4.20MiB in 00:00"
echo "STAGEBOX_FILE:${outFile}"
exit 0
`;
    await fs.writeFile(mockYtDlp, mockScript, { mode: 0o755 });

    // Confirm /api/youtube/status sees our ready binary
    const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(status.ytdlpReady, true);

    // Subscribe to SSE downloads & state as a remote device
    const ctrl = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events?role=remote`, { signal: ctrl.signal });
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Trigger YouTube download with autoQueue enabled
    const dlRes = await fetch(`${baseUrl}/api/youtube/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://youtu.be/OPf0YbXqDm0',
        format: 'mp4',
        autoQueue: true,
        singer: 'Sam',
      }),
    });
    assert.equal(dlRes.status, 202);
    const dlBody = await dlRes.json();
    assert.equal(dlBody.ok, true);
    assert.equal(dlBody.job.videoId, 'OPf0YbXqDm0');

    // Wait for SSE to deliver completed download job + updated track in state
    let sawDoneEvent = false;
    let sawTrackInState = false;
    let buffer = '';
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !(sawDoneEvent && sawTrackInState)) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes('event: downloads') && buffer.includes('"status":"done"')) {
        sawDoneEvent = true;
      }
      if (buffer.includes('Uptown Funk (Karaoke)')) {
        sawTrackInState = true;
      }
    }
    ctrl.abort();

    assert.equal(sawDoneEvent, true, 'SSE should stream download completion event');
    assert.equal(sawTrackInState, true, 'Downloaded track should broadcast to connected clients');

    // Verify track is saved in Desktop folder, present in Library, and auto-queued with singer Sam
    const finalState = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const ytTrack = finalState.tracks.find((t) => t.title === 'Uptown Funk (Karaoke)');
    assert.ok(ytTrack, 'Downloaded track should be in Library');
    assert.equal(ytTrack.artist, 'Bruno Mars');
    assert.equal(ytTrack.sourceFolder, desktopDir);
    assert.ok(
      finalState.queue.some((q) => q.trackId === ytTrack.id && q.singer === 'Sam'),
      'Downloaded track should be auto-queued with singer name'
    );

    // Verify all HTML UIs expose the new Home Screen, YouTube, Fair Play, and Background Music controls
    const [homeHtml, remoteHtml, tvHtml] = await Promise.all([
      fetch(`${baseUrl}/`).then((r) => r.text()),
      fetch(`${baseUrl}/remote`).then((r) => r.text()),
      fetch(`${baseUrl}/tv`).then((r) => r.text()),
    ]);
    assert.match(homeHtml, /id="home-song-shelf"/);
    assert.match(homeHtml, /id="home-yt-url"/);
    assert.match(homeHtml, /id="yt-collection-quality"/);
    assert.match(homeHtml, /id="yt-collection-parallel"/);
    assert.match(homeHtml, /id="yt-browser-auth"/);
    assert.match(homeHtml, /id="btn-yt-clear-results"/);
    assert.match(homeHtml, /id="btn-fair-play"/);
    assert.match(homeHtml, /id="btn-bg-music"/);
    assert.match(homeHtml, /id="bg-break-select"/);
    assert.match(homeHtml, /id="btn-bg-order-seq"/);
    assert.match(homeHtml, /id="btn-bg-order-shuffle"/);
    assert.match(homeHtml, /id="bg-tracks-list"/);
    assert.match(homeHtml, /id="btn-bg-browse-files"/);
    assert.match(remoteHtml, /id="r-yt-url"/);
    assert.match(remoteHtml, /id="r-fair-play"/);
    assert.match(remoteHtml, /id="r-bg-enabled"/);
    assert.match(remoteHtml, /id="r-bg-break"/);
    assert.match(remoteHtml, /id="r-bg-order"/);
    assert.match(tvHtml, /id="tv-bg-pill"/);
    assert.match(tvHtml, /id="tv-cd-bg-pill"/);

    // Clean up mock yt-dlp & downloaded file
    await fs.rm(outFile, { force: true });
    await fs.rm(mockYtDlp, { force: true });
  });

  it('previews playlist and channel links, downloads selected MP4s, and skips repeat imports', { skip: process.platform === 'win32' ? 'Unix test binary mock; covered by macOS build' : false }, async () => {
    assert.equal(validateYoutubeCollectionUrl('https://www.youtube.com/playlist?list=PLabcdefghijk').kind, 'playlist');
    assert.equal(validateYoutubeCollectionUrl('https://www.youtube.com/@stagebox/videos').kind, 'channel');
    assert.equal(validateYoutubeCollectionUrl('https://evil.example.com/playlist?list=PLabcdefghijk').ok, false);
    assert.equal(validateYoutubeCollectionUrl('https://www.youtube.com/watch?v=abcdefghijk').ok, false);

    const mockYtDlp = path.join(dataDir, 'bin', 'yt-dlp');
    const ids = ['ABcdefghI01', 'ABcdefghI02'];
    const script = `#!/bin/sh
case "$*" in
  *--dump-single-json*) printf '%s\\n' '{"title":"Test Karaoke Collection","playlist_count":2,"entries":[{"id":"${ids[0]}","title":"First Song"},{"id":"${ids[1]}","title":"Second Song"}]}' ; exit 0 ;;
esac
for arg do url="$arg"; done
id=\${url##*=}
out="${desktopDir}/Batch Song [$id].mp4"
if [ "$id" = "${ids[1]}" ] && [ ! -f "${dataDir}/failed-once" ]; then
  printf 'failed' > "${dataDir}/failed-once"
  echo 'ERROR: This video is temporarily unavailable' >&2
  exit 1
fi
sleep 0.2
printf 'MOCK_MP4' > "$out"
echo "STAGEBOX_TITLE:Batch Song"
echo "STAGEBOX_FILE:$out"
exit 0
`;
    await fs.writeFile(mockYtDlp, script, { mode: 0o755 });

    for (const link of ['https://www.youtube.com/playlist?list=PLabcdefghijk', 'https://www.youtube.com/@stagebox/videos']) {
      const preview = await fetch(`${baseUrl}/api/youtube/collection?url=${encodeURIComponent(link)}`).then((r) => r.json());
      assert.equal(preview.collection.videos.length, 2);
      assert.equal(preview.collection.title, 'Test Karaoke Collection');
      assert.equal(preview.collection.totalCount, 2);
    }
    const later = await fetch(`${baseUrl}/api/youtube/collection?url=${encodeURIComponent('https://www.youtube.com/playlist?list=PLabcdefghijk')}&chunk=2`).then((r) => r.json());
    assert.equal(later.collection.startIndex, 2001);
    const invalidBatch = await fetch(`${baseUrl}/api/youtube/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videos: [{ id: 'not valid' }] }),
    });
    assert.equal(invalidBatch.status, 400);

    const start = async () => fetch(`${baseUrl}/api/youtube/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videos: ids.map((id, index) => ({ id, title: `Song ${index + 1}` })), title: 'Test Karaoke Collection', quality: '480', parallel: 2 }),
    }).then((r) => r.json());
    const waitForBatch = async (id) => {
      for (let i = 0; i < 100; i++) {
        const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
        const batch = status.batches.find((item) => item.id === id);
        if (batch?.status === 'done') return batch;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail('Batch did not finish');
    };
    const first = await start();
    assert.equal(first.ok, true);
    const finished = await waitForBatch(first.batch.id);
    assert.equal(finished.done, 1);
    assert.equal(finished.failed, 1);
    assert.equal(finished.failedItems[0].id, ids[1]);
    assert.equal(finished.quality, '480');
    assert.equal(finished.parallel, 2);
    const retry = await fetch(`${baseUrl}/api/youtube/batch/${first.batch.id}/retry`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoIds: [ids[1]] }),
    }).then((r) => r.json());
    assert.equal(retry.ok, true);
    const recovered = await waitForBatch(first.batch.id);
    assert.equal(recovered.done, 2);
    assert.equal(recovered.failed, 0);
    const files = await fs.readdir(desktopDir);
    for (const id of ids) assert.ok(files.includes(`Batch Song [${id}].mp4`));
    const reviewedAfterDownload = await fetch(`${baseUrl}/api/youtube/collection?url=${encodeURIComponent('https://www.youtube.com/playlist?list=PLabcdefghijk')}`).then((r) => r.json());
    assert.equal(reviewedAfterDownload.collection.videos[0].existingMatch.type, 'saved');
    assert.equal(reviewedAfterDownload.collection.videos[1].existingMatch.type, 'saved');
    assert.equal(reviewedAfterDownload.collection.videos[0].songKey, songMatchKey({ title: 'First Song' }));
    const appState = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.ok(appState.tracks.some((track) => track.title.includes('Batch Song')));
    assert.ok(!appState.queue.some((item) => ids.some((id) => item.trackId.includes(id))));

    const second = await start();
    const repeated = await waitForBatch(second.batch.id);
    assert.equal(repeated.done, 0);
    assert.equal(repeated.skipped, 2);
    const cancelledStart = await fetch(`${baseUrl}/api/youtube/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videos: ['ABcdefghI03', 'ABcdefghI04', 'ABcdefghI05'].map((id) => ({ id, title: id })), title: 'Paused Collection', parallel: 2 }),
    }).then((r) => r.json());
    let twoActive = false;
    for (let i = 0; i < 40; i++) {
      const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
      if (status.batches.find((batch) => batch.id === cancelledStart.batch.id)?.active === 2) { twoActive = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(twoActive, true, 'Two selected videos should download in parallel');
    const followingIds = ['ABcdefghI06', 'ABcdefghI07'];
    const following = await fetch(`${baseUrl}/api/youtube/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videos: followingIds.map((id) => ({ id, title: id })), title: 'Next group' }),
    }).then((r) => r.json());
    assert.equal(following.ok, true);
    assert.equal(following.batch.status, 'queued');
    const stop = await fetch(`${baseUrl}/api/youtube/batch/${cancelledStart.batch.id}/cancel`, { method: 'POST' });
    assert.equal(stop.status, 200);
    for (let i = 0; i < 100; i++) {
      const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
      if (status.batches.find((batch) => batch.id === cancelledStart.batch.id)?.status === 'paused') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const stopped = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(stopped.batches.find((batch) => batch.id === cancelledStart.batch.id).status, 'paused');
    assert.ok(stopped.batches.find((batch) => batch.id === cancelledStart.batch.id).pending > 0);
    const savedQueue = JSON.parse(await fs.readFile(path.join(dataDir, 'youtube-download-batches.json'), 'utf8'));
    assert.equal(savedQueue.batches.find((batch) => batch.id === cancelledStart.batch.id).status, 'paused');
    const restored = new YoutubeDownloader({ binDir: path.join(dataDir, 'bin') });
    await restored.initBatches({ targetDir: desktopDir, onComplete: null });
    assert.equal(restored.getBatches().find((batch) => batch.id === cancelledStart.batch.id).status, 'paused');
    const resumed = await fetch(`${baseUrl}/api/youtube/batch/${cancelledStart.batch.id}/resume`, { method: 'POST' }).then((r) => r.json());
    assert.equal(resumed.ok, true);
    const resumedDone = await waitForBatch(cancelledStart.batch.id);
    assert.equal(resumedDone.done, 3);
    const followingDone = await waitForBatch(following.batch.id);
    assert.equal(followingDone.done, 2);
    const manyIds = Array.from({ length: 60 }, (_, index) => `LC${String(index).padStart(9, '0')}`);
    const many = await fetch(`${baseUrl}/api/youtube/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videos: manyIds.map((id) => ({ id, title: id })), title: 'More than 50 songs', parallel: 2 }),
    }).then((r) => r.json());
    assert.equal(many.ok, true);
    assert.equal(many.batch.total, 60);
    await fetch(`${baseUrl}/api/youtube/batch/${many.batch.id}/cancel`, { method: 'POST' });
    for (let i = 0; i < 100; i++) {
      const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
      if (status.batches.find((batch) => batch.id === many.batch.id)?.status === 'paused') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const largePaused = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(largePaused.batches.find((batch) => batch.id === many.batch.id).total, 60);
    assert.ok(largePaused.batches.find((batch) => batch.id === many.batch.id).pending > 0);
    for (const id of ids) await fs.rm(path.join(desktopDir, `Batch Song [${id}].mp4`), { force: true });
    for (const id of ['ABcdefghI03', 'ABcdefghI04', 'ABcdefghI05']) await fs.rm(path.join(desktopDir, `Batch Song [${id}].mp4`), { force: true });
    for (const id of followingIds) await fs.rm(path.join(desktopDir, `Batch Song [${id}].mp4`), { force: true });
    for (const id of manyIds) await fs.rm(path.join(desktopDir, `Batch Song [${id}].mp4`), { force: true });
    await fs.rm(mockYtDlp, { force: true });
  });

  it('loads playlist entries beyond the first 2,000 without repeating earlier videos', { skip: process.platform === 'win32' ? 'Unix test binary mock; covered by macOS build' : false }, async () => {
    const binDir = path.join(dataDir, 'paging-bin');
    await fs.mkdir(binDir, { recursive: true });
    const toolPath = path.join(binDir, 'yt-dlp');
    await fs.writeFile(toolPath, `#!/usr/bin/env node
const args = process.argv.slice(2);
const start = Number(args[args.indexOf('--playlist-start') + 1]);
const count = start === 1 ? 2000 : 3;
const entries = Array.from({ length: count }, (_, index) => ({
  id: 'PG' + String(start + index).padStart(9, '0'), title: 'Song ' + (start + index),
}));
process.stdout.write(JSON.stringify({ title: 'Large Playlist', playlist_count: 2003, entries }));
`, { mode: 0o755 });
    const downloader = new YoutubeDownloader({ binDir });
    const link = 'https://www.youtube.com/playlist?list=PLabcdefghijk';
    const first = await downloader.inspectCollection(link, 1);
    assert.equal(first.videos.length, 2000);
    assert.equal(first.totalCount, 2003);
    assert.equal(first.hasMore, true);
    const next = await downloader.inspectCollection(link, 2);
    assert.equal(next.startIndex, 2001);
    assert.equal(next.videos.length, 3);
    assert.equal(next.videos[0].id, 'PG000002001');
    assert.equal(next.totalCount, 2003);
    assert.equal(next.hasMore, false);
    assert.notEqual(first.videos.at(-1).id, next.videos[0].id);
    await assert.rejects(() => downloader.inspectCollection(link, 0), /valid part/);
  });

  it('pauses on YouTube bot checks, uses an opt-in local browser, and clears only finished results', { skip: process.platform === 'win32' ? 'Unix test binary mock; covered by macOS build' : false }, async () => {
    const mockYtDlp = path.join(dataDir, 'bin', 'yt-dlp');
    const script = `#!/bin/sh
case "$*" in *--ignore-config*) ;; *) echo 'ERROR: App did not isolate downloader config' >&2; exit 1 ;; esac
case "$*" in
  *--cookies-from-browser*chrome*) ;;
  *) echo "ERROR: [youtube] Sign in to confirm you're not a bot. Use --cookies-from-browser" >&2; exit 1 ;;
esac
for arg do url="$arg"; done
id=\${url##*=}
out="${desktopDir}/Authenticated Song [$id].mp4"
printf 'MOCK_AUTH_MP4' > "$out"
echo "STAGEBOX_TITLE:Authenticated Song"
echo "STAGEBOX_FILE:$out"
exit 0
`;
    await fs.writeFile(mockYtDlp, script, { mode: 0o755 });
    const initial = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(initial.browserAuth, '');
    const unsupported = await fetch(`${baseUrl}/api/youtube/auth`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ browser: 'unknown-browser' }),
    });
    assert.equal(unsupported.status, 400);
    const ids = ['AU000000001', 'AU000000002'];
    const start = await fetch(`${baseUrl}/api/youtube/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videos: ids.map((id) => ({ id, title: id })), title: 'Sign-in test', parallel: 1 }),
    }).then((r) => r.json());
    assert.equal(start.ok, true);
    let paused;
    for (let i = 0; i < 100; i++) {
      const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
      paused = status.batches.find((batch) => batch.id === start.batch.id);
      if (paused?.status === 'paused') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(paused.status, 'paused');
    assert.equal(paused.failed, 1);
    assert.equal(paused.pending, 1);
    assert.equal(paused.parallel, 1);
    assert.match(paused.error, /YouTube asked for sign-in/);
    assert.equal(paused.failedItems[0].id, ids[0]);

    const selected = await fetch(`${baseUrl}/api/youtube/auth`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ browser: 'chrome' }),
    }).then((r) => r.json());
    assert.equal(selected.browserAuth, 'chrome');
    const retry = await fetch(`${baseUrl}/api/youtube/batch/${start.batch.id}/retry`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoIds: [ids[0]] }),
    }).then((r) => r.json());
    assert.equal(retry.ok, true);
    let done;
    for (let i = 0; i < 100; i++) {
      const status = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
      done = status.batches.find((batch) => batch.id === start.batch.id);
      if (done?.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(done.done, 2);
    assert.equal(done.failed, 0);
    const cleared = await fetch(`${baseUrl}/api/youtube/clear-results`, { method: 'POST' }).then((r) => r.json());
    assert.equal(cleared.ok, true);
    assert.ok(cleared.batchesCleared >= 1);
    assert.ok(!cleared.batches.some((batch) => batch.id === start.batch.id));
    const kept = cleared.batches.find((batch) => batch.status === 'paused' && batch.pending > 0);
    assert.ok(kept);
    const removed = await fetch(`${baseUrl}/api/youtube/batch/${kept.id}`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(removed.ok, true);
    assert.ok(!removed.batches.some((batch) => batch.id === kept.id));
    await fetch(`${baseUrl}/api/youtube/auth`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ browser: '' }),
    });
    for (const id of ids) await fs.rm(path.join(desktopDir, `Authenticated Song [${id}].mp4`), { force: true });
    await fs.rm(mockYtDlp, { force: true });
  });

  it('retries once without browser cookies when the browser database is blocked', { skip: process.platform === 'win32' ? 'Unix test binary mock; covered by macOS build' : false }, async () => {
    const binDir = path.join(dataDir, 'cookie-fallback-bin');
    const targetDir = path.join(dataDir, 'cookie-fallback-songs');
    const logPath = path.join(dataDir, 'cookie-fallback-calls.txt');
    await fs.mkdir(binDir, { recursive: true });
    await fs.writeFile(path.join(binDir, 'ffmpeg'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const mock = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const browser = args.includes('--cookies-from-browser');
fs.appendFileSync(${JSON.stringify(logPath)}, browser ? 'browser\\n' : 'anonymous\\n');
if (browser) {
  process.stderr.write('ERROR: could not find chrome cookies database in "/Users/test/Library/Application Support/Google/Chrome"\\n');
  process.exit(1);
}
if (args.includes('--dump-single-json')) {
  process.stdout.write(JSON.stringify({ title: 'Test collection', entries: [{ id: 'FB000000001', title: 'Mock song' }] }));
  process.exit(0);
}
const url = args.at(-1);
const id = new URL(url).searchParams.get('v');
const file = path.join(${JSON.stringify(targetDir)}, 'Mock song [' + id + '].mp4');
fs.writeFileSync(file, 'MOCK_MP4');
process.stdout.write('STAGEBOX_TITLE:Mock song\\nSTAGEBOX_FILE:' + file + '\\n');
`;
    await fs.writeFile(path.join(binDir, 'yt-dlp'), mock, { mode: 0o755 });
    const authUpdates = [];
    const downloader = new YoutubeDownloader({ binDir, onAuthUpdate: (auth) => authUpdates.push(auth), batchDelayMinMs: 0, batchDelayMaxMs: 0 });
    downloader.setBrowserAuth('chrome');
    const collection = await downloader.inspectCollection('https://www.youtube.com/playlist?list=PLabcdefghijk');
    assert.equal(collection.videos.length, 1);
    assert.equal(downloader.browserAuth, '');
    assert.match(downloader.browserAuthNotice, /Continuing without an account/);
    assert.equal(authUpdates.at(-1).browserAuth, '');

    await downloader.initBatches({ targetDir, onComplete: async () => null });
    downloader.setBrowserAuth('chrome');
    const batch = await downloader.startBatch({ videos: [
      { id: 'FB000000002', title: 'Second song' },
      { id: 'FB000000003', title: 'Third song' },
    ], title: 'Cookie fallback', parallel: 1 });
    let finished;
    for (let i = 0; i < 100; i++) {
      finished = downloader.getBatches().find((item) => item.id === batch.id);
      if (finished?.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(finished.status, 'done');
    assert.equal(finished.done, 2);
    assert.equal(finished.failed, 0);
    assert.equal(downloader.browserAuth, '');
    assert.deepEqual((await fs.readFile(logPath, 'utf8')).trim().split('\n'), [
      'browser', 'anonymous', 'browser', 'anonymous', 'anonymous',
    ]);
  });

  it('supports custom MP3/MP4 Background Music list, 7-second break default, In-Line & Shuffle modes', async () => {
    // 1. Unit tests for In-Line (sequential) and Shuffle BG track selection
    const songs = [
      { id: 'bg1', title: 'Chill Groove (MP3)' },
      { id: 'bg2', title: 'Lounge Video (MP4)' },
      { id: 'bg3', title: 'Party Beat (MP3)' },
    ];

    // Sequential ("In Line") must follow exact 0 -> 1 -> 2 -> 0 cycle
    let seq = selectNextBgTrack({ candidates: songs, order: 'sequential', currentTrackId: null, seqIndex: 0 });
    assert.equal(seq.track.id, 'bg1');
    seq = selectNextBgTrack({ candidates: songs, order: 'sequential', currentTrackId: seq.track.id, seqIndex: seq.nextSeqIndex });
    assert.equal(seq.track.id, 'bg2');
    seq = selectNextBgTrack({ candidates: songs, order: 'sequential', currentTrackId: seq.track.id, seqIndex: seq.nextSeqIndex });
    assert.equal(seq.track.id, 'bg3');
    seq = selectNextBgTrack({ candidates: songs, order: 'sequential', currentTrackId: seq.track.id, seqIndex: seq.nextSeqIndex });
    assert.equal(seq.track.id, 'bg1');

    // Shuffle must visit every track once before repeating and avoid immediate boundary repeat
    let recent = [];
    let curId = null;
    const firstCycle = [];
    for (let i = 0; i < 3; i++) {
      const sh = selectNextBgTrack({
        candidates: songs,
        order: 'shuffle',
        currentTrackId: curId,
        recentTrackIds: recent,
        randomFn: () => 0.4,
      });
      firstCycle.push(sh.track.id);
      curId = sh.track.id;
      recent = sh.recentTrackIds;
    }
    assert.equal(new Set(firstCycle).size, 3, 'Shuffle should play all 3 unique tracks in one cycle');
    const boundaryPick = selectNextBgTrack({
      candidates: songs,
      order: 'shuffle',
      currentTrackId: curId,
      recentTrackIds: recent,
      randomFn: () => 0.0,
    });
    assert.notEqual(boundaryPick.track.id, curId, 'Shuffle should not immediately repeat the last track across cycle boundaries');

    // 2. Verify server default 7-second break + custom MP3/MP4 BG list APIs
    const st0 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.equal(st0.settings.bgMusicBreakSeconds, 7);
    assert.equal(st0.settings.bgMusicOrder, 'sequential');

    const mp3Track = st0.tracks.find((t) => t.mediaType === 'audio');
    const mp4Track = st0.tracks.find((t) => t.mediaType === 'video');
    assert.ok(mp3Track && mp4Track, 'Expected both MP3 and MP4 tracks in library');

    // Add both MP3 and MP4 to custom BG music list -> auto-activates source='custom' & enabled=true
    const addRes = await fetch(`${baseUrl}/api/bg-music/tracks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackIds: [mp3Track.id, mp4Track.id], autoActivate: true }),
    }).then((r) => r.json());
    assert.equal(addRes.ok, true);
    assert.deepEqual(addRes.bgMusicTracks, [mp3Track.id, mp4Track.id]);
    assert.equal(addRes.settings.bgMusicSource, 'custom');
    assert.equal(addRes.settings.bgMusicEnabled, true);

    // Reorder custom BG list (MP4 first, MP3 second) and switch to Shuffle
    const putRes = await fetch(`${baseUrl}/api/bg-music/tracks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackIds: [mp4Track.id, mp3Track.id] }),
    }).then((r) => r.json());
    assert.deepEqual(putRes.bgMusicTracks, [mp4Track.id, mp3Track.id]);

    const ordRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bgMusicOrder: 'shuffle', bgMusicBreakSeconds: 7 }),
    }).then((r) => r.json());
    assert.equal(ordRes.settings.bgMusicOrder, 'shuffle');
    assert.equal(ordRes.settings.bgMusicBreakSeconds, 7);

    // Remove one track and verify list updates
    const delOne = await fetch(`${baseUrl}/api/bg-music/tracks/${mp4Track.id}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.deepEqual(delOne.bgMusicTracks, [mp3Track.id]);

    // Clear all custom BG tracks
    const delAll = await fetch(`${baseUrl}/api/bg-music/tracks`, { method: 'DELETE' }).then((r) => r.json());
    assert.deepEqual(delAll.bgMusicTracks, []);
  });

  it('enforces unified intermission break, TV Join QR & Remote Download toggles, and PIN rate limiting', async () => {
    // 1. Updating countdownSeconds automatically syncs bgMusicBreakSeconds (and vice versa)
    const s1 = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ countdownSeconds: 10, tvShowJoinQr: false, allowRemoteDownloads: false }),
    }).then((r) => r.json());
    assert.equal(s1.settings.countdownSeconds, 10);
    assert.equal(s1.settings.bgMusicBreakSeconds, 10);
    assert.equal(s1.settings.tvShowJoinQr, false);
    assert.equal(s1.settings.allowRemoteDownloads, false);

    // Restore defaults
    const s2 = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bgMusicBreakSeconds: 7, tvShowJoinQr: true, allowRemoteDownloads: true, remotePin: '4321' }),
    }).then((r) => r.json());
    assert.equal(s2.settings.countdownSeconds, 7);
    assert.equal(s2.settings.bgMusicBreakSeconds, 7);
    assert.equal(s2.settings.hasPin, true);

    // 2. PIN rate limiting: 5 wrong attempts trigger 429 lockout
    for (let i = 0; i < 4; i++) {
      const bad = await fetch(`${baseUrl}/api/remote/verify-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: '0000' }),
      });
      assert.equal(bad.status, 401);
    }
    const fifth = await fetch(`${baseUrl}/api/remote/verify-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    assert.equal(fifth.status, 429);
    const fifthBody = await fifth.json();
    assert.ok(fifthBody.retryAfterSeconds > 0);

    // Clear PIN back to open
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ remotePin: '' }),
    });

    // 3. Verify Phase 1 UI elements exist in served HTML
    const [homeHtml, tvHtml] = await Promise.all([
      fetch(`${baseUrl}/`).then((r) => r.text()),
      fetch(`${baseUrl}/tv`).then((r) => r.text()),
    ]);
    assert.match(homeHtml, /id="home-search"/);
    assert.match(homeHtml, /id="home-sort"/);
    assert.match(homeHtml, /id="chk-tv-join-qr"/);
    assert.match(homeHtml, /id="chk-remote-downloads"/);
    assert.match(tvHtml, /id="tv-join-qr-card"/);
  });

  it('supports Phase 2 loudness normalization, guest song requests, party branding, and BG non-perpetuity mode', async () => {
    // 1. Loudness parser & clip-safe normalization gain unit checks
    const parsed = parseVolumeDetectOutput(
      '[Parsed_volumedetect_0 @ 0x1] mean_volume: -22.5 dB\n[Parsed_volumedetect_0 @ 0x1] max_volume: -4.5 dB\n'
    );
    assert.deepEqual(parsed, { meanDb: -22.5, maxDb: -4.5 });
    // Quiet track (-22.5 dB mean, -4.5 dB peak): target -14 dB needs +8.5 dB, but peak cap (-0.5 - (-4.5) = +4.0 dB) prevents clipping!
    const quietGain = computeNormalizationGain(-22.5, -4.5, -14);
    assert.ok(quietGain > 1.5 && quietGain < 1.65, `Expected peak-safe boost ~1.585, got ${quietGain}`);
    // Loud track (-8.0 dB mean, 0.0 dB peak): attenuated by -6 dB -> ~0.501
    const loudGain = computeNormalizationGain(-8.0, 0.0, -14);
    assert.ok(loudGain > 0.48 && loudGain < 0.53, `Expected attenuation ~0.501, got ${loudGain}`);

    // 2. Verify defaults: bgMusicOnlyBetweenSongs=true, volumeNormalization=true, allowGuestRequests=true
    const st0 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.equal(st0.settings.bgMusicOnlyBetweenSongs, true);
    assert.equal(st0.settings.volumeNormalization, true);
    assert.equal(st0.settings.allowGuestRequests, true);

    // 3. Guest Song Requests workflow: submit -> dedup -> approve -> queue, and reject
    const track = st0.tracks[0];
    assert.ok(track);
    await fetch(`${baseUrl}/api/queue`, { method: 'DELETE' });

    const req1 = await fetch(`${baseUrl}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: track.id, singer: 'Guest Maya' }),
    });
    assert.equal(req1.status, 201);
    const req1Body = await req1.json();
    assert.equal(req1Body.requests.length, 1);

    // Duplicate same track + singer returns 200 without duplicating
    const reqDup = await fetch(`${baseUrl}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: track.id, singer: 'guest maya' }),
    });
    assert.equal(reqDup.status, 200);
    assert.equal((await reqDup.json()).requests.length, 1);

    // Approve request -> moves from requests into queue!
    const appRes = await fetch(`${baseUrl}/api/requests/${req1Body.request.requestId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playNext: false }),
    }).then((r) => r.json());
    assert.equal(appRes.ok, true);
    assert.equal(appRes.requests.length, 0);
    assert.equal(appRes.queue.length, 1);
    assert.equal(appRes.queue[0].singer, 'Guest Maya');

    // Submit & reject a second request
    const req2 = await fetch(`${baseUrl}/api/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: track.id, singer: 'Guest Sam' }),
    }).then((r) => r.json());
    const rej = await fetch(`${baseUrl}/api/requests/${req2.request.requestId}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.equal(rej.ok, true);
    assert.equal(rej.requests.length, 0);

    // 4. Party title, audioOutputDeviceId, and bgMusicOnlyBetweenSongs persistence
    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partyTitle: 'Friday Night StageBox',
        bgMusicOnlyBetweenSongs: true,
        audioOutputDeviceId: 'hdmi-tv-sink-1',
      }),
    }).then((r) => r.json());
    assert.equal(setRes.settings.partyTitle, 'Friday Night StageBox');
    assert.equal(setRes.settings.bgMusicOnlyBetweenSongs, true);
    assert.equal(setRes.settings.audioOutputDeviceId, 'hdmi-tv-sink-1');

    // 5. Phase 2 UI elements present in served HTML
    const [homeHtml, remoteHtml, tvHtml] = await Promise.all([
      fetch(`${baseUrl}/`).then((r) => r.text()),
      fetch(`${baseUrl}/remote`).then((r) => r.text()),
      fetch(`${baseUrl}/tv`).then((r) => r.text()),
    ]);
    assert.match(homeHtml, /id="btn-bg-stop"/);
    assert.match(homeHtml, /id="chk-bg-only-between"/);
    assert.match(homeHtml, /id="audio-output-select"/);
    assert.match(homeHtml, /id="chk-vol-norm"/);
    assert.match(homeHtml, /id="party-title-input"/);
    assert.match(homeHtml, /id="requests-box"/);
    assert.match(remoteHtml, /id="r-bg-only-between"/);
    assert.match(remoteHtml, /id="r-bg-stop"/);
    assert.match(remoteHtml, /id="r-guest-req-bar"/);
    assert.match(tvHtml, /id="tv-empty-title"/);
  });

  it('supports Phase 3 Favorites, Tags, Backup/Restore, and YouTube in-app search', { skip: process.platform === 'win32' ? 'Unix test binary mock; covered by macOS build' : false }, async () => {
    const st0 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const track = st0.tracks[0];
    assert.ok(track);

    // 1. Favorite & Tag a track via PATCH /api/tracks/:id (deduplicates tags case-insensitively)
    const patchRes = await fetch(`${baseUrl}/api/tracks/${track.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        favorite: true,
        tags: ['Afrobeats', 'Duet', 'afrobeats', '  90s  '],
      }),
    }).then((r) => r.json());
    assert.equal(patchRes.track.favorite, true);
    assert.deepEqual(patchRes.track.tags, ['Afrobeats', 'Duet', '90s']);

    // 2. Export Backup -> modify track -> Restore Backup and confirm metadata & settings restored
    const backup = await fetch(`${baseUrl}/api/backup`).then((r) => r.json());
    assert.equal(backup.schemaVersion, 1);
    assert.equal(backup.settings.remotePin, '');
    assert.equal(backup.trackMeta[track.id].favorite, true);
    assert.deepEqual(backup.trackMeta[track.id].tags, ['Afrobeats', 'Duet', '90s']);

    await fetch(`${baseUrl}/api/tracks/${track.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorite: false, tags: [] }),
    });
    const restored = await fetch(`${baseUrl}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    }).then((r) => r.json());
    assert.equal(restored.ok, true);
    const restoredTrack = restored.state.tracks.find((t) => t.id === track.id);
    assert.equal(restoredTrack.favorite, true);
    assert.deepEqual(restoredTrack.tags, ['Afrobeats', 'Duet', '90s']);

    // 3. Mock yt-dlp for /api/youtube/search and verify clean search results JSON
    const binDir = path.join(dataDir, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const mockYtDlp = path.join(binDir, 'yt-dlp');
    await fs.writeFile(
      mockYtDlp,
      `#!/bin/sh\necho '{"entries":[{"id":"abc123XYZ00","title":"Adele - Hello (Karaoke)","channel":"SingKing","duration":295,"thumbnails":[{"url":"https://i.ytimg.com/vi/abc123XYZ00/mqdefault.jpg"}]}]}'\n`,
      { mode: 0o755 }
    );
    const searchRes = await fetch(`${baseUrl}/api/youtube/search?q=adele+hello+karaoke`).then((r) => r.json());
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.results.length, 1);
    assert.equal(searchRes.results[0].id, 'abc123XYZ00');
    assert.equal(searchRes.results[0].url, 'https://www.youtube.com/watch?v=abc123XYZ00');
    await fs.rm(mockYtDlp, { force: true });

    // 4. Verify Phase 3 HTML controls exist
    const homeHtml = await fetch(`${baseUrl}/`).then((r) => r.text());
    assert.match(homeHtml, /id="yt-search-input"/);
    assert.match(homeHtml, /id="yt-modal-quality"/);
    assert.match(homeHtml, /id="btn-settings"/);
    assert.match(homeHtml, /id="modal-settings"/);
    assert.match(homeHtml, /id="btn-export-backup"/);
    assert.match(homeHtml, /id="btn-copy-diagnostics"/);
    assert.match(homeHtml, /id="set-media-keys"/);
    assert.match(homeHtml, /id="set-auto-tv"/);
    assert.match(homeHtml, /id="tag-filter-bar"/);
    assert.match(homeHtml, /data-filter="favorites"/);

    // 5. Phase 4 desktop preferences persistence
    const p4 = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ globalMediaKeys: true, autoOpenTvOnExternal: true }),
    }).then((r) => r.json());
    assert.equal(p4.settings.globalMediaKeys, true);
    assert.equal(p4.settings.autoOpenTvOnExternal, true);
  });

  it('supports Phase 5 live phone-to-TV reactions over SSE and Fun Mic Scoring tracker', async () => {
    // 1. Unit tests for MicScoreTracker
    const tracker = new MicScoreTracker();
    assert.equal(tracker.finalize(), null, 'No singing should return null score');
    for (let i = 0; i < 30; i++) {
      tracker.addSample({ rms: 0.14, pitchHz: 261.6 + (i % 2) * 2 }); // steady C4 singing
    }
    const finalScore = tracker.finalize();
    assert.ok(finalScore && finalScore.score >= 88 && finalScore.score <= 100);
    assert.equal(finalScore.stars, 5);
    assert.equal(computeFinalKaraokeScore({ totalSamples: 5, activeVocalSamples: 2 }), null);

    // 2. Live SSE reaction broadcast to TV
    const ctrl = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events?role=tv`, { signal: ctrl.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    setTimeout(() => {
      fetch(`${baseUrl}/api/reactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji: '🔥', sender: 'Maya' }),
      }).catch(() => {});
    }, 60);

    let sawReaction = false;
    let buf = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !sawReaction) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      if (buf.includes('event: reaction') && buf.includes('"emoji":"🔥"') && buf.includes('"sender":"Maya"')) {
        sawReaction = true;
      }
    }
    ctrl.abort();
    assert.equal(sawReaction, true, 'TV SSE stream should receive live crowd reaction');

    // Invalid emoji rejected with 400
    const badRx = await fetch(`${baseUrl}/api/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji: '<script>' }),
    });
    assert.equal(badRx.status, 400);

    // Turning tvShowReactions OFF blocks reactions with 403
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tvShowReactions: false }),
    });
    const blockedRx = await fetch(`${baseUrl}/api/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji: '👏' }),
    });
    assert.equal(blockedRx.status, 403);
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tvShowReactions: true }),
    });

    // 3. Verify Phase 5 UI elements exist
    const [homeHtml, remoteHtml, tvHtml] = await Promise.all([
      fetch(`${baseUrl}/`).then((r) => r.text()),
      fetch(`${baseUrl}/remote`).then((r) => r.text()),
      fetch(`${baseUrl}/tv`).then((r) => r.text()),
    ]);
    assert.match(homeHtml, /id="stage-reactions-layer"/);
    assert.match(homeHtml, /id="stage-score-card"/);
    assert.match(homeHtml, /id="set-fun-scoring"/);
    assert.match(homeHtml, /id="set-tv-reactions"/);
    assert.match(remoteHtml, /id="r-reactions-bar"/);
    assert.match(tvHtml, /id="tv-reactions-layer"/);
    assert.match(tvHtml, /id="tv-score-card"/);
  });

  it('verifies thumbnail fallback, loudness endpoint, and full Backup/Restore with playlists & lyrics', async () => {
    const st0 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const mp3 = st0.tracks.find((t) => t.mediaType === 'audio');
    assert.ok(mp3);

    // 1. /api/thumb/:id returns 404 gracefully for audio-only tracks & unknown IDs
    const thumbAudio = await fetch(`${baseUrl}/api/thumb/${mp3.id}`);
    assert.equal(thumbAudio.status, 404);
    const thumbMissing = await fetch(`${baseUrl}/api/thumb/nonexistent_id`);
    assert.equal(thumbMissing.status, 404);

    // 2. /api/tracks/:id/analyze-loudness responds cleanly (200 for valid track, 404 for unknown)
    const loudRes = await fetch(`${baseUrl}/api/tracks/${mp3.id}/analyze-loudness`, { method: 'POST' });
    assert.equal(loudRes.status, 200);
    const loudMissing = await fetch(`${baseUrl}/api/tracks/nonexistent_id/analyze-loudness`, { method: 'POST' });
    assert.equal(loudMissing.status, 404);

    // 3. Full Backup & Restore round-trip including playlists, custom lyrics, favorites & tags
    const pl = await fetch(`${baseUrl}/api/playlists`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Backup Setlist', items: [{ trackId: mp3.id, singer: 'Alex' }] }),
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/lyrics/${mp3.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[00:01.00]Backed up lyric line' }),
    });

    const backup = await fetch(`${baseUrl}/api/backup`).then((r) => r.json());
    assert.ok(backup.playlists.some((p) => p.name === 'Backup Setlist'));
    assert.equal(backup.customLyrics[mp3.id].text, '[00:01.00]Backed up lyric line');

    // Delete playlist & clear lyrics, then restore from backup
    await fetch(`${baseUrl}/api/playlists/${pl.playlist.id}`, { method: 'DELETE' });
    await fetch(`${baseUrl}/api/lyrics/${mp3.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '' }),
    });

    const restoreRes = await fetch(`${baseUrl}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    }).then((r) => r.json());
    assert.equal(restoreRes.ok, true);
    assert.ok(restoreRes.state.playlists.some((p) => p.name === 'Backup Setlist'));
    const restoredLyrics = await fetch(`${baseUrl}/api/lyrics/${mp3.id}`).then((r) => r.json());
    assert.equal(restoredLyrics.text, '[00:01.00]Backed up lyric line');
  });

  it('supports direct YouTube streaming tracks, resolve endpoint, Virtual DJ full-width UI, and Private Video Preview', async () => {
    // 1. Register & queue a direct YouTube stream track without downloading
    const streamRes = await fetch(`${baseUrl}/api/youtube/stream-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: 'dQw4w9WgXcQ',
        title: 'Never Gonna Give You Up (Karaoke Version)',
        channel: 'SingKing',
        duration: 213,
        autoQueue: true,
        singer: 'Vitalis',
      }),
    }).then((r) => r.json());

    assert.equal(streamRes.ok, true);
    assert.equal(streamRes.track.id, 'yt_dQw4w9WgXcQ');
    assert.equal(streamRes.track.isYoutubeStream, true);
    assert.equal(streamRes.track.format, 'YT');
    assert.equal(streamRes.track.youtubeId, 'dQw4w9WgXcQ');
    assert.ok(streamRes.queueItem);
    assert.equal(streamRes.queueItem.singer, 'Vitalis');

    // 2. Show Check must NOT treat a queued YouTube stream track as a missing local file
    const check = await fetch(`${baseUrl}/api/show-check`).then((r) => r.json());
    assert.equal(
      check.missing.some((m) => m.trackId === 'yt_dQw4w9WgXcQ'),
      false,
      'YouTube stream tracks should not be flagged as missing files'
    );

    // 3. Loudness analysis skips YouTube stream tracks cleanly
    const loudSkip = await fetch(`${baseUrl}/api/tracks/yt_dQw4w9WgXcQ/analyze-loudness`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.equal(loudSkip.skipped, true);

    // 4. Resolve endpoint returns both embedUrl and proxyUrl
    const resolved = await fetch(`${baseUrl}/api/youtube/resolve/dQw4w9WgXcQ`).then((r) => r.json());
    assert.equal(resolved.ok, true);
    assert.match(resolved.embedUrl, /youtube\.com\/embed\/dQw4w9WgXcQ/);
    assert.equal(resolved.proxyUrl, '/api/youtube/stream/dQw4w9WgXcQ');

    // 5. Rejects invalid YouTube URLs cleanly
    const badRes = await fetch(`${baseUrl}/api/youtube/stream-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/not-youtube' }),
    });
    assert.equal(badRes.status, 400);

    // 6. Verify v1.6.0 Virtual DJ UI, Private Preview Modal, and TV YouTube Player markup
    const homeHtml = await fetch(`${baseUrl}/`).then((r) => r.text());
    const tvHtml = await fetch(`${baseUrl}/tv`).then((r) => r.text());
    assert.match(homeHtml, /id="dj-workspace"/);
    assert.match(homeHtml, /id="workspace-splitter"/);
    assert.match(homeHtml, /id="browser-dock"/);
    assert.match(homeHtml, /id="selected-track-bar"/);
    assert.match(homeHtml, /id="modal-preview"/);
    assert.match(homeHtml, /id="preview-video"/);
    assert.match(homeHtml, /id="preview-iframe"/);
    assert.match(homeHtml, /id="btn-preview-mute"/);
    assert.match(homeHtml, /id="yt-stage-wrap"/);
    assert.match(homeHtml, /id="dock-yt-search-input"/);
    assert.match(homeHtml, /id="btn-home-yt-stream"/);
    assert.match(homeHtml, /id="btn-yt-modal-stream"/);
    assert.match(tvHtml, /id="tv-yt-player"/);
  });

  it('supports built-in YouTube sign-in cookies save, --cookies usage, sign-out, and UI controls', async () => {
    // 1. Initially not signed in
    const st0 = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(st0.signedIn, false);

    // 2. Rejects invalid empty cookie payload
    const bad = await fetch(`${baseUrl}/api/youtube/cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookies: 'not a netscape cookie line' }),
    });
    assert.equal(bad.status, 400);

    // 3. Saves valid Netscape YouTube cookies (including #HttpOnly_ lines!) and reports signedIn: true
    const netscape = [
      '# Netscape HTTP Cookie File',
      '.youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\ttest_sapisid_value',
      '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1999999999\t__Secure-3PSID\ttest_httponly_psid',
    ].join('\n');
    const saved = await fetch(`${baseUrl}/api/youtube/cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookies: netscape }),
    }).then((r) => r.json());
    assert.equal(saved.ok, true);
    assert.equal(saved.signedIn, true);
    assert.equal(saved.cookieCount, 2);
    const savedCookiesRaw = await fs.readFile(path.join(dataDir, 'youtube-cookies.txt'), 'utf8');
    assert.match(savedCookiesRaw, /#HttpOnly_\.youtube\.com\tTRUE\t\/\tTRUE\t1999999999\t__Secure-3PSID\ttest_httponly_psid/);

    const st1 = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(st1.signedIn, true);

    // 4. Verify yt-dlp receives --cookies <path> when running a search/download (Unix mock)
    if (process.platform !== 'win32') {
      const binDir = path.join(dataDir, 'bin');
      const argsLog = path.join(dataDir, 'ytdlp-cookie-args.log');
      await fs.mkdir(binDir, { recursive: true });
      const mockYtDlp = path.join(binDir, 'yt-dlp');
      await fs.writeFile(
        mockYtDlp,
        `#!/bin/sh\necho "$*" > "${argsLog}"\necho '{"entries":[{"id":"cookieVid01","title":"Signed In Karaoke","channel":"SingKing","duration":200}]}'\n`,
        { mode: 0o755 }
      );
      const searchRes = await fetch(`${baseUrl}/api/youtube/search?q=signed+in+karaoke`).then((r) => r.json());
      assert.equal(searchRes.ok, true);
      const recordedArgs = await fs.readFile(argsLog, 'utf8');
      assert.match(recordedArgs, /--cookies\s+.*youtube-cookies\.txt/);
      await fs.rm(mockYtDlp, { force: true });
    }

    // 5. Sign out deletes cookies cleanly
    const cleared = await fetch(`${baseUrl}/api/youtube/cookies`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(cleared.ok, true);
    assert.equal(cleared.signedIn, false);
    const st2 = await fetch(`${baseUrl}/api/youtube/status`).then((r) => r.json());
    assert.equal(st2.signedIn, false);

    // 6. Verify Sign-In & Engine Update UI controls exist in index.html
    const homeHtml = await fetch(`${baseUrl}/`).then((r) => r.text());
    assert.match(homeHtml, /id="btn-yt-signin"/);
    assert.match(homeHtml, /id="btn-yt-signout"/);
    assert.match(homeHtml, /id="btn-yt-import-cookies"/);
    assert.match(homeHtml, /id="btn-yt-update-engine"/);
    assert.match(homeHtml, /id="yt-auth-status-pill"/);
  });

  it('paces batch downloads gently (default 1 at a time + cooldown), pauses after 3 consecutive errors, and auto-updates stale yt-dlp once per day', async () => {
    const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagebox-gentle-'));
    const binDir = path.join(isolatedRoot, 'bin');
    const outDir = path.join(isolatedRoot, 'out');
    await fs.mkdir(binDir, { recursive: true });
    await fs.mkdir(outDir, { recursive: true });

    try {
      const dl = new YoutubeDownloader({
        binDir,
        batchDelayMinMs: 70,
        batchDelayMaxMs: 90,
        maxConsecutiveFailures: 3,
      });
      await dl.initBatches({ targetDir: outDir, onComplete: async () => null });

      // 1. Auto-update skips when local yt-dlp is not installed yet
      const skipMissing = await dl.autoUpdateYtDlpIfStale();
      assert.equal(skipMissing.skipped, true);
      assert.equal(skipMissing.reason, 'not-installed');

      // 2. When local binary exists, auto-update runs once when stale and then skips while fresh
      const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
      await fs.writeFile(path.join(binDir, binName), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      let updateCalls = 0;
      const firstRun = await dl.autoUpdateYtDlpIfStale({
        maxAgeMs: 60_000,
        updater: async () => {
          updateCalls += 1;
          return { version: '2026.12.11' };
        },
      });
      assert.equal(firstRun.updated, true);
      assert.equal(firstRun.version, '2026.12.11');
      assert.equal(updateCalls, 1);

      const secondRun = await dl.autoUpdateYtDlpIfStale({
        maxAgeMs: 60_000,
        updater: async () => {
          updateCalls += 1;
          return { version: '2026.12.12' };
        },
      });
      assert.equal(secondRun.skipped, true);
      assert.equal(secondRun.reason, 'recent');
      assert.equal(updateCalls, 1);

      const tools = await dl.getToolStatus();
      assert.equal(tools.ytdlpVersion, '2026.12.11');

      // 3. Default parallel === 1, paced delay between videos, and automatic pause after 3 consecutive errors
      const timestamps = [];
      dl.startDownload = ({ url, onSettled }) => {
        timestamps.push(Date.now());
        const job = { status: 'error', error: 'HTTP Error 429: Too Many Requests', needsSignIn: false };
        setTimeout(() => onSettled?.(job), 5);
        return job;
      };

      const started = await dl.startBatch({
        title: 'Gentle Test Batch',
        videos: [
          { id: 'GENTLE00001', title: 'Song 1' },
          { id: 'GENTLE00002', title: 'Song 2' },
          { id: 'GENTLE00003', title: 'Song 3' },
          { id: 'GENTLE00004', title: 'Song 4' },
        ],
      });
      assert.equal(started.parallel, 1, 'Batch downloads should default to 1 video at a time');

      let finalBatch = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 30));
        finalBatch = dl.getBatches().find((b) => b.id === started.id);
        if (finalBatch && finalBatch.status === 'paused') break;
      }
      assert.equal(finalBatch.status, 'paused', 'Batch should auto-pause after 3 consecutive failures');
      assert.equal(finalBatch.failed, 3);
      assert.equal(finalBatch.pending, 1, '4th video should remain pending instead of failing');
      assert.match(finalBatch.error, /3 consecutive download errors/);
      assert.equal(timestamps.length, 3);
      assert.ok(timestamps[1] - timestamps[0] >= 55, 'Expected gentle cooldown pause between videos');
    } finally {
      await fs.rm(isolatedRoot, { recursive: true, force: true });
    }
  });

  it('supports Show Night upgrades 4-8: automatic LRCLIB lyrics, per-song audio prefs, TV rotation board, preloading, and guest YouTube stream requests', async () => {
    // 4a. Unit test karaoke title cleanup & LRCLIB candidate ranking
    assert.equal(
      cleanLyricsQueryText('Adele - Hello (Karaoke Version) [dQw4w9WgXcQ]'),
      'Adele - Hello'
    );
    const fields = extractSearchFields({
      title: 'Queen - Bohemian Rhapsody (Sing King Karaoke)',
      artist: 'Sing King',
    });
    assert.equal(fields.artistName, 'Queen');
    assert.equal(fields.trackName, 'Bohemian Rhapsody');

    const mockFetch = async (url) => {
      if (url.includes('/api/get')) {
        return { ok: false, status: 404, json: async () => null };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            trackName: 'Bohemian Rhapsody',
            artistName: 'Queen',
            duration: 354,
            plainLyrics: 'Is this the real life?',
            syncedLyrics: '',
          },
          {
            trackName: 'Bohemian Rhapsody',
            artistName: 'Queen',
            duration: 355,
            plainLyrics: 'Is this the real life?',
            syncedLyrics: '[00:01.00]Is this the real life?\n[00:04.50]Is this just fantasy?',
          },
        ],
      };
    };
    const lrcMatch = await lookupLyricsFromLrclib(
      { title: 'Queen - Bohemian Rhapsody (Karaoke Version)', artist: 'Sing King', duration: 355 },
      { fetchImpl: mockFetch }
    );
    assert.equal(lrcMatch.found, true);
    assert.equal(lrcMatch.synced, true);
    assert.equal(lrcMatch.format, 'lrc');
    assert.match(lrcMatch.text, /\[00:01\.00\]Is this the real life/);

    // 4b. End-to-end server test with injected lyricsLookupFn for automatic MP3 lyrics + manual lookup
    const isolatedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagebox-shownight-'));
    const isolatedData = path.join(isolatedDir, 'data');
    const isolatedMedia = path.join(isolatedDir, 'media');
    await fs.mkdir(isolatedMedia, { recursive: true });
    await fs.writeFile(path.join(isolatedMedia, 'Adele - Hello (Karaoke).mp3'), Buffer.from('FAKE_MP3_DATA'));

    let lookupCalls = 0;
    const isolatedSrv = await createKaraokeServer({
      dataDir: isolatedData,
      defaultFolderDir: isolatedMedia,
      batchDelayMinMs: 0,
      batchDelayMaxMs: 0,
      lyricsLookupFn: async ({ title, artist }) => {
        lookupCalls += 1;
        return {
          found: true,
          source: 'lrclib',
          synced: true,
          format: 'lrc',
          text: `[00:05.00]Hello from the other side (${artist || title})`,
          matchedTitle: 'Hello',
          matchedArtist: 'Adele',
        };
      },
    });
    const isoPort = await new Promise((resolve) => {
      isolatedSrv.server.listen(0, '127.0.0.1', () => resolve(isolatedSrv.server.address().port));
    });
    const isoUrl = `http://127.0.0.1:${isoPort}`;

    try {
      const initState = await fetch(`${isoUrl}/api/state`).then((r) => r.json());
      const mp3Track = initState.tracks.find((t) => t.mediaType === 'audio');
      assert.ok(mp3Track, 'Expected test MP3 track in isolated library');

      // Automatic lyrics lookup on GET /api/lyrics/:id?auto=1 saves lyrics to store
      const autoLyr = await fetch(`${isoUrl}/api/lyrics/${encodeURIComponent(mp3Track.id)}?auto=1`).then((r) => r.json());
      assert.equal(autoLyr.source, 'lrclib');
      assert.equal(autoLyr.synced, true);
      assert.match(autoLyr.text, /Hello from the other side/);
      assert.equal(lookupCalls, 1);

      // Second GET serves cached custom lyrics without hitting LRCLIB again
      const cachedLyr = await fetch(`${isoUrl}/api/lyrics/${encodeURIComponent(mp3Track.id)}?auto=1`).then((r) => r.json());
      assert.equal(cachedLyr.source, 'custom');
      assert.equal(lookupCalls, 1);

      // Manual POST /api/lyrics/:id/lookup endpoint
      const manualLyr = await fetch(`${isoUrl}/api/lyrics/${encodeURIComponent(mp3Track.id)}/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ save: false }),
      }).then((r) => r.json());
      assert.equal(manualLyr.ok, true);
      assert.equal(manualLyr.found, true);
      assert.equal(lookupCalls, 2);

      // 5. Remember Key, Tempo & Vocal Cut per song + include in Backup/Restore
      const savedPrefs = await fetch(`${isoUrl}/api/tracks/${encodeURIComponent(mp3Track.id)}/audio-prefs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ semitones: -2, tempo: 0.95, vocalCut: 70 }),
      }).then((r) => r.json());
      assert.equal(savedPrefs.ok, true);
      assert.equal(savedPrefs.prefs.semitones, -2);
      assert.equal(savedPrefs.prefs.tempo, 0.95);
      assert.equal(savedPrefs.prefs.vocalCut, 70);

      const stWithPrefs = await fetch(`${isoUrl}/api/state`).then((r) => r.json());
      assert.equal(stWithPrefs.trackAudioPrefs[mp3Track.id].semitones, -2);
      assert.equal(stWithPrefs.trackAudioPrefs[mp3Track.id].tempo, 0.95);
      assert.equal(stWithPrefs.trackAudioPrefs[mp3Track.id].vocalCut, 70);

      const backup = await fetch(`${isoUrl}/api/backup`).then((r) => r.json());
      assert.equal(backup.trackAudioPrefs[mp3Track.id].semitones, -2);

      // Reset to defaults clears stored override cleanly
      const resetPrefs = await fetch(`${isoUrl}/api/tracks/${encodeURIComponent(mp3Track.id)}/audio-prefs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ semitones: 0, tempo: 1, vocalCut: 0 }),
      }).then((r) => r.json());
      assert.equal(resetPrefs.prefs.isDefault, true);

      // Restore backup brings back saved per-song audio prefs
      await fetch(`${isoUrl}/api/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(backup),
      });
      const stRestored = await fetch(`${isoUrl}/api/state`).then((r) => r.json());
      assert.equal(stRestored.trackAudioPrefs[mp3Track.id].vocalCut, 70);

      // 6 & 7. Settings toggles + HTML structure for TV Rotation Board & Video Preloading
      const setRes = await fetch(`${isoUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tvShowRotationBoard: true,
          autoLyricsLookup: true,
          allowGuestYoutubeRequests: true,
        }),
      }).then((r) => r.json());
      assert.equal(setRes.settings.tvShowRotationBoard, true);
      assert.equal(setRes.settings.autoLyricsLookup, true);
      assert.equal(setRes.settings.allowGuestYoutubeRequests, true);

      const [stageHtml, hostHtml, remoteHtml] = await Promise.all([
        fetch(`${isoUrl}/tv`).then((r) => r.text()),
        fetch(`${isoUrl}/`).then((r) => r.text()),
        fetch(`${isoUrl}/remote`).then((r) => r.text()),
      ]);
      assert.match(stageHtml, /id="tv-rotation-pill"/);
      assert.match(stageHtml, /id="tv-rotation-board"/);
      assert.match(stageHtml, /id="tv-video-preload"/);
      assert.match(hostHtml, /id="media-preloader"/);
      assert.match(hostHtml, /id="btn-auto-find-lyrics"/);
      assert.match(hostHtml, /id="chk-tv-rotation-board"/);
      assert.match(hostHtml, /id="chk-guest-youtube-requests"/);
      assert.match(remoteHtml, /id="r-guest-yt-box"/);
      assert.match(remoteHtml, /id="r-guest-yt-query"/);

      // 8. Guest YouTube Stream Requests -> Host Approves -> Queued as Direct YouTube Stream
      const reqRes = await fetch(`${isoUrl}/api/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'youtube',
          videoId: 'dQw4w9WgXcQ',
          title: 'Never Gonna Give You Up (Karaoke)',
          channel: 'Sing King',
          duration: 213,
          singer: 'Maya',
        }),
      });
      assert.equal(reqRes.status, 201);
      const reqBody = await reqRes.json();
      assert.equal(reqBody.ok, true);
      assert.equal(reqBody.request.type, 'youtube');
      assert.equal(reqBody.request.youtubeId, 'dQw4w9WgXcQ');
      assert.equal(reqBody.request.singer, 'Maya');

      // Duplicate submission returns 200 duplicate: true
      const dupRes = await fetch(`${isoUrl}/api/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'youtube',
          videoId: 'dQw4w9WgXcQ',
          title: 'Never Gonna Give You Up (Karaoke)',
          singer: 'maya',
        }),
      });
      assert.equal(dupRes.status, 200);
      assert.equal((await dupRes.json()).duplicate, true);

      // Approving creates the yt_dQw4w9WgXcQ direct stream track and queues it
      const appRes = await fetch(`${isoUrl}/api/requests/${encodeURIComponent(reqBody.request.requestId)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playNext: false }),
      }).then((r) => r.json());
      assert.equal(appRes.ok, true);
      assert.equal(appRes.track.id, 'yt_dQw4w9WgXcQ');
      assert.equal(appRes.track.isYoutubeStream, true);
      assert.equal(appRes.track.format, 'YT');
      assert.equal(appRes.queueItem.trackId, 'yt_dQw4w9WgXcQ');
      assert.equal(appRes.queueItem.singer, 'Maya');
      assert.equal(appRes.requests.length, 0);
    } finally {
      isolatedSrv.folderWatcher.closeAll();
      await new Promise((resolve) => isolatedSrv.server.close(resolve));
      await fs.rm(isolatedDir, { recursive: true, force: true });
    }
  });

  it('supports Library Tools upgrades 9-11: Duplicate Finder with safe merge, One-Click Title Cleanup, and Printable A-Z Songbook', async () => {
    // 9a. Unit tests for Title Cleanup (removes karaoke clutter while keeping musical tags)
    const cleaned1 = cleanTrackTitleAndArtist({
      title: 'Adele - Hello (Karaoke Version) [dQw4w9WgXcQ]',
      artist: 'Sing King Karaoke',
    });
    assert.equal(cleaned1.changed, true);
    assert.equal(cleaned1.artist, 'Adele');
    assert.equal(cleaned1.title, 'Hello');

    const cleaned2 = cleanTrackTitleAndArtist({
      title: 'Shallow (Acoustic) (Official Video) - Sing King',
      artist: 'Lady Gaga & Bradley Cooper',
    });
    assert.equal(cleaned2.changed, true);
    assert.equal(cleaned2.title, 'Shallow (Acoustic)');
    assert.equal(cleaned2.artist, 'Lady Gaga & Bradley Cooper');

    // 9b. End-to-end server test for Duplicate Finder, Title Cleanup (surviving rescan), and Printable Songbook
    const libDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagebox-libtools-'));
    const libData = path.join(libDir, 'data');
    const libMedia = path.join(libDir, 'media');
    await fs.mkdir(libMedia, { recursive: true });
    await fs.writeFile(
      path.join(libMedia, 'Adele - Hello (Karaoke Version) [Sing King].mp4'),
      Buffer.alloc(2048, 1)
    );
    await fs.writeFile(
      path.join(libMedia, 'Hello - Adele (Karaoke).mp3'),
      Buffer.alloc(512, 2)
    );
    await fs.writeFile(
      path.join(libMedia, 'Queen - Bohemian Rhapsody (Karaoke Version).mp4'),
      Buffer.alloc(1024, 3)
    );

    const srv = await createKaraokeServer({
      dataDir: libData,
      defaultFolderDir: libMedia,
      batchDelayMinMs: 0,
      batchDelayMaxMs: 0,
    });
    const libPort = await new Promise((resolve) => {
      srv.server.listen(0, '127.0.0.1', () => resolve(srv.server.address().port));
    });
    const libUrl = `http://127.0.0.1:${libPort}`;

    try {
      // 9. Duplicate Finder finds both Adele Hello copies (even reversed Artist-Title / MP4 vs MP3)
      const dupRes = await fetch(`${libUrl}/api/library/duplicates`).then((r) => r.json());
      assert.equal(dupRes.ok, true);
      assert.equal(dupRes.groupCount, 1);
      assert.equal(dupRes.extraTrackCount, 1);
      const group = dupRes.groups[0];
      assert.equal(group.tracks.length, 2);
      const mp4Copy = group.tracks.find((t) => t.mediaType === 'video');
      const mp3Copy = group.tracks.find((t) => t.mediaType === 'audio');
      assert.ok(mp4Copy && mp3Copy);
      assert.equal(group.recommendedKeepId, mp4Copy.id, 'MP4 copy should be recommended over MP3');

      // Put the duplicate MP3 copy in a playlist & queue, then resolve keeping MP4 -> playlist & queue repoint!
      const plRes = await fetch(`${libUrl}/api/playlists`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Show Set', items: [{ trackId: mp3Copy.id, singer: 'Maya' }] }),
      }).then((r) => r.json());
      await fetch(`${libUrl}/api/queue/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: mp3Copy.id, singer: 'Sam' }),
      });

      const resolveRes = await fetch(`${libUrl}/api/library/duplicates/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepId: mp4Copy.id, removeIds: [mp3Copy.id], deleteFiles: true }),
      }).then((r) => r.json());
      assert.equal(resolveRes.ok, true);
      assert.equal(resolveRes.removedCount, 1);
      assert.equal(resolveRes.deletedFilesCount, 1);

      const stateAfterDup = await fetch(`${libUrl}/api/state`).then((r) => r.json());
      assert.equal(stateAfterDup.tracks.length, 2);
      assert.equal(stateAfterDup.queue[0].trackId, mp4Copy.id, 'Queue should repoint to kept song');
      const updatedPl = stateAfterDup.playlists.find((p) => p.id === plRes.playlist.id);
      assert.equal(updatedPl.items[0].trackId, mp4Copy.id, 'Playlist should repoint to kept song');

      // 10. Title Cleanup preview & one-click apply (and survives folder rescan!)
      const previewRes = await fetch(`${libUrl}/api/library/title-cleanup/preview`).then((r) => r.json());
      assert.equal(previewRes.ok, true);
      assert.equal(previewRes.total, 2);

      const applyRes = await fetch(`${libUrl}/api/library/title-cleanup/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }).then((r) => r.json());
      assert.equal(applyRes.ok, true);
      assert.equal(applyRes.updatedCount, 2);

      // Rescan folder and verify cleaned titles are preserved!
      await fetch(`${libUrl}/api/folders/rescan`, { method: 'POST' });
      const stateAfterClean = await fetch(`${libUrl}/api/state`).then((r) => r.json());
      const adeleTrack = stateAfterClean.tracks.find((t) => t.id === mp4Copy.id);
      assert.equal(adeleTrack.title, 'Hello');
      assert.equal(adeleTrack.artist, 'Adele');

      // 11. Printable A-Z Songbook API & HTML page with Guest QR code
      const sbData = await fetch(`${libUrl}/api/songbook?sort=artist&format=all`).then((r) => r.json());
      assert.equal(sbData.ok, true);
      assert.equal(sbData.totalTracks, 2);
      assert.equal(sbData.totalArtists, 2);
      assert.deepEqual(sbData.sections.map((s) => s.letter), ['A', 'Q']);
      assert.equal(sbData.sections[0].items[0].artist, 'Adele');
      assert.equal(sbData.sections[0].items[0].title, 'Hello');
      assert.match(sbData.qrSvg, /<svg/);

      const sbHtml = await fetch(`${libUrl}/songbook`).then((r) => r.text());
      assert.match(sbHtml, /StageBox Printable Songbook/);
      assert.match(sbHtml, /@media print/);

      const hostHtml = await fetch(`${libUrl}/`).then((r) => r.text());
      assert.match(hostHtml, /id="modal-library-tools"/);
      assert.match(hostHtml, /id="btn-export-songbook-pdf"/);
    } finally {
      srv.folderWatcher.closeAll();
      await new Promise((resolve) => srv.server.close(resolve));
      await fs.rm(libDir, { recursive: true, force: true });
    }
  });

  it('supports v1.10.0 TV Announcements, Playlist QR on TV, Smart Auto-Playlists & Guest Playlist Deep-Link Requests', async () => {
    // 1. TV Announcement POST / GET / DELETE
    const annPost = await fetch(`${baseUrl}/api/tv/announcement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Happy Birthday Maya!', style: 'celebration', durationSeconds: 20 }),
    }).then((r) => r.json());
    assert.equal(annPost.ok, true);
    assert.equal(annPost.announcement.text, 'Happy Birthday Maya!');
    assert.equal(annPost.announcement.style, 'celebration');
    assert.ok(annPost.announcement.expiresAt > Date.now());

    const annGet = await fetch(`${baseUrl}/api/tv/announcement`).then((r) => r.json());
    assert.equal(annGet.announcement.text, 'Happy Birthday Maya!');

    const annDel = await fetch(`${baseUrl}/api/tv/announcement`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(annDel.ok, true);
    assert.equal(annDel.announcement, null);

    // 2. Playlist QR endpoint + Live TV QR Overlay (Playlist & Full Songbook)
    const plCreate = await fetch(`${baseUrl}/api/playlists`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '90s Throwbacks', items: [] }),
    }).then((r) => r.json());
    const plId = plCreate.playlist.id;

    const qrRes = await fetch(`${baseUrl}/api/playlists/${encodeURIComponent(plId)}/qr`).then((r) => r.json());
    assert.equal(qrRes.ok, true);
    assert.equal(qrRes.playlistId, plId);
    assert.equal(qrRes.title, '90s Throwbacks');
    assert.match(qrRes.url, new RegExp(`/remote\\?view=1&playlist=${plId}`));
    assert.match(qrRes.qrSvg, /<svg/);

    const pinRes = await fetch(`${baseUrl}/api/tv/qr-overlay`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: true, playlistId: plId }),
    }).then((r) => r.json());
    assert.equal(pinRes.ok, true);
    assert.equal(pinRes.overlay.mode, 'playlist');
    assert.equal(pinRes.overlay.playlistId, plId);
    assert.match(pinRes.overlay.qrSvg, /<svg/);

    const getOverlay = await fetch(`${baseUrl}/api/tv/qr-overlay`).then((r) => r.json());
    assert.equal(getOverlay.overlay.playlistId, plId);

    const unpinRes = await fetch(`${baseUrl}/api/tv/qr-overlay`, { method: 'DELETE' }).then((r) => r.json());
    assert.equal(unpinRes.ok, true);
    assert.equal(unpinRes.overlay, null);

    // Clean up test playlist
    await fetch(`${baseUrl}/api/playlists/${encodeURIComponent(plId)}`, { method: 'DELETE' });

    // 3. Verify Host, TV & Remote UI hooks exist
    const [hostHtml, tvHtml, remoteHtml] = await Promise.all([
      fetch(`${baseUrl}/`).then((r) => r.text()),
      fetch(`${baseUrl}/tv`).then((r) => r.text()),
      fetch(`${baseUrl}/remote`).then((r) => r.text()),
    ]);
    assert.match(hostHtml, /id="btn-tv-announce"/);
    assert.match(hostHtml, /id="modal-tv-announce"/);
    assert.match(hostHtml, /id="modal-playlist-qr"/);
    assert.match(hostHtml, /id="btn-pl-qr"/);
    assert.match(hostHtml, /data-filter-preset="smart:popular"/);
    assert.match(hostHtml, /data-filter-preset="smart:missing-lyrics"/);
    assert.match(hostHtml, /id="btn-batch-fetch-lyrics"/);
    assert.match(tvHtml, /id="tv-announcement-banner"/);
    assert.match(tvHtml, /id="tv-qr-overlay"/);
    assert.match(remoteHtml, /id="r-pl-guest-bar"/);
    assert.match(remoteHtml, /id="r-pl-guest-name"/);
  });
});
