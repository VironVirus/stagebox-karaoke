import { escapeHtml, formatTime, formatTotalDuration } from './utils.js';
import { showConfirmDialog, showPromptDialog } from './dialogs.js';

const params = new URLSearchParams(window.location.search);
const isViewOnly = params.get('view') === '1' || params.get('mode') === 'view';
const initialPlaylistId = (params.get('playlist') || '').trim();

const rState = {
  tracks: new Map(),
  queue: [],
  requests: [],
  requestedTrackIds: new Set(),
  requestedYoutubeIds: new Set(),
  guestYtResults: [],
  playlists: [],
  settings: { tvSpoilerFree: true, hasPin: false, allowGuestRequests: true, bgMusicOnlyBetweenSongs: true },
  playback: {
    playing: false,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    volume: 0.9,
    muted: false,
    vocalCut: 0,
    semitones: 0,
    singer: '',
    track: null,
  },
  activeTab: initialPlaylistId ? 'playlists' : isViewOnly ? 'playlists' : 'queue',
  activePlaylistId: initialPlaylistId || null,
  pendingTrackId: null,
  searchQuery: '',
  formatFilter: 'all',
  pin: sessionStorage.getItem('stagebox_remote_pin') || '',
};

const el = {
  modeLabel: document.getElementById('remote-mode-label'),
  btnUnlockPin: document.getElementById('btn-unlock-pin'),
  connPill: document.getElementById('conn-pill'),
  nowFmt: document.getElementById('r-now-fmt'),
  nowTitle: document.getElementById('r-now-title'),
  nowSub: document.getElementById('r-now-sub'),
  miniTransport: document.getElementById('r-mini-transport'),
  btnPlay: document.getElementById('r-btn-play'),
  icoPlay: document.getElementById('r-ico-play'),
  icoPause: document.getElementById('r-ico-pause'),
  btnNext: document.getElementById('r-btn-next'),
  progressFill: document.getElementById('r-progress-fill'),
  reactionsBar: document.getElementById('r-reactions-bar'),

  queueToolbar: document.getElementById('r-queue-toolbar'),
  singerInput: document.getElementById('r-singer-input'),
  queueMeta: document.getElementById('r-queue-meta'),
  btnFairPlay: document.getElementById('r-fair-play'),
  btnRotate: document.getElementById('r-rotate'),
  btnSaveQueuePl: document.getElementById('r-save-queue-pl'),
  btnShuffle: document.getElementById('r-shuffle'),
  btnClearQueue: document.getElementById('r-clear-queue'),
  requestsBox: document.getElementById('r-requests-box'),
  requestsTitle: document.getElementById('r-requests-title'),
  requestsList: document.getElementById('r-requests-list'),
  queueList: document.getElementById('r-queue-list'),

  plOverview: document.getElementById('r-pl-overview'),
  plDetail: document.getElementById('r-pl-detail'),
  plCreateBar: document.getElementById('r-pl-create-bar'),
  newPlName: document.getElementById('r-new-pl-name'),
  btnCreatePl: document.getElementById('r-btn-create-pl'),
  plList: document.getElementById('r-pl-list'),
  plBack: document.getElementById('r-pl-back'),
  plEditActions: document.getElementById('r-pl-edit-actions'),
  plLoadActions: document.getElementById('r-pl-load-actions'),
  plAddRow: document.getElementById('r-pl-add-row'),
  plRename: document.getElementById('r-pl-rename'),
  plDelete: document.getElementById('r-pl-delete'),
  plTitle: document.getElementById('r-pl-title'),
  plAppend: document.getElementById('r-pl-append'),
  plReplace: document.getElementById('r-pl-replace'),
  plAddSelect: document.getElementById('r-pl-add-select'),
  plAddBtn: document.getElementById('r-pl-add-btn'),
  plItems: document.getElementById('r-pl-items'),

  libSearch: document.getElementById('r-lib-search'),
  libList: document.getElementById('r-lib-list'),
  guestReqBar: document.getElementById('r-guest-req-bar'),
  guestName: document.getElementById('r-guest-name'),
  plGuestBar: document.getElementById('r-pl-guest-bar'),
  plGuestName: document.getElementById('r-pl-guest-name'),
  guestYtBox: document.getElementById('r-guest-yt-box'),
  guestYtQuery: document.getElementById('r-guest-yt-query'),
  guestYtSearch: document.getElementById('r-guest-yt-search'),
  guestYtClear: document.getElementById('r-guest-yt-clear'),
  guestYtResults: document.getElementById('r-guest-yt-results'),
  ytBox: document.getElementById('r-yt-box'),
  ytUrl: document.getElementById('r-yt-url'),
  ytFmt: document.getElementById('r-yt-fmt'),
  ytGo: document.getElementById('r-yt-go'),
  ytJobs: document.getElementById('r-yt-jobs'),

  timeCur: document.getElementById('r-time-cur'),
  timeDur: document.getElementById('r-time-dur'),
  seek: document.getElementById('r-seek'),
  ctrlRestart: document.getElementById('r-ctrl-restart'),
  ctrlPlay: document.getElementById('r-ctrl-play'),
  cPlay: document.getElementById('r-c-play'),
  cPause: document.getElementById('r-c-pause'),
  ctrlNext: document.getElementById('r-ctrl-next'),
  vol: document.getElementById('r-vol'),
  mute: document.getElementById('r-mute'),
  vocal: document.getElementById('r-vocal'),
  vocalVal: document.getElementById('r-vocal-val'),
  keyDown: document.getElementById('r-key-down'),
  keyUp: document.getElementById('r-key-up'),
  keyVal: document.getElementById('r-key-val'),
  tempoDown: document.getElementById('r-tempo-down'),
  tempoUp: document.getElementById('r-tempo-up'),
  tempoVal: document.getElementById('r-tempo-val'),
  bgEnabled: document.getElementById('r-bg-enabled'),
  bgOnlyBetween: document.getElementById('r-bg-only-between'),
  bgStatus: document.getElementById('r-bg-status'),
  bgBreak: document.getElementById('r-bg-break'),
  bgOrder: document.getElementById('r-bg-order'),
  bgSource: document.getElementById('r-bg-source'),
  bgAddSelect: document.getElementById('r-bg-add-select'),
  bgAddBtn: document.getElementById('r-bg-add-btn'),
  bgTracksList: document.getElementById('r-bg-tracks-list'),
  bgVol: document.getElementById('r-bg-vol'),
  bgVolVal: document.getElementById('r-bg-vol-val'),
  bgStop: document.getElementById('r-bg-stop'),
  bgSkip: document.getElementById('r-bg-skip'),
  tvSpoiler: document.getElementById('r-tv-spoiler'),

  remoteNav: document.getElementById('remote-nav'),
  rnavControls: document.getElementById('rnav-controls'),
  badgeQueue: document.getElementById('r-badge-queue'),
  badgePl: document.getElementById('r-badge-pl'),
  badgeLib: document.getElementById('r-badge-lib'),

  modalPin: document.getElementById('modal-pin'),
  pinInput: document.getElementById('pin-prompt-input'),
  btnPinClose: document.getElementById('btn-pin-close'),
  btnPinCancel: document.getElementById('btn-pin-cancel'),
  btnPinSubmit: document.getElementById('btn-pin-submit'),

  modalAddPl: document.getElementById('r-modal-add-pl'),
  addPlTitle: document.getElementById('r-add-pl-title'),
  addPlChoices: document.getElementById('r-add-pl-choices'),
  addPlNew: document.getElementById('r-add-pl-new'),
  addPlCreate: document.getElementById('r-add-pl-create'),
  addPlClose: document.getElementById('r-add-pl-close'),

  toastStack: document.getElementById('toast-stack'),
};

function toast(msg, variant = '') {
  const d = document.createElement('div');
  d.className = `toast ${variant}`.trim();
  d.textContent = msg;
  el.toastStack.appendChild(d);
  setTimeout(() => {
    d.style.opacity = '0';
    d.style.transition = 'opacity 0.25s ease';
    setTimeout(() => d.remove(), 260);
  }, 2400);
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (rState.pin) headers['X-Remote-Pin'] = rState.pin;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.pinRequired) {
    openPinModal();
    throw new Error('Host PIN required');
  }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

async function sendCommand(action, payload = null) {
  if (isViewOnly) return;
  try {
    await api('/api/remote/command', {
      method: 'POST',
      body: JSON.stringify({ action, payload }),
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openPinModal() {
  el.pinInput.value = '';
  el.modalPin.classList.add('open');
  setTimeout(() => el.pinInput.focus(), 50);
}

function applyViewOnlyChrome() {
  if (!isViewOnly) return;
  el.modeLabel.textContent = 'View-Only Songbook & Playlists';
  el.miniTransport.style.display = 'none';
  el.queueToolbar.style.display = 'none';
  el.plCreateBar.style.display = 'none';
  el.plEditActions.style.display = 'none';
  el.plLoadActions.style.display = 'none';
  el.plAddRow.style.display = 'none';
  el.ytBox.style.display = 'none';
  el.rnavControls.style.display = 'none';
  el.remoteNav.classList.add('view-mode');
}

function switchTab(tab) {
  rState.activeTab = tab;
  document.querySelectorAll('.rnav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.rtab === tab);
  });
  document.querySelectorAll('.remote-pane').forEach((p) => {
    p.classList.toggle('active', p.id === `rp-${tab}`);
  });
}

function applyState(data) {
  rState.tracks.clear();
  for (const t of data.tracks || []) rState.tracks.set(t.id, t);
  rState.queue = (data.queue || []).filter((q) => rState.tracks.has(q.trackId));
  rState.requests = (data.requests || []).filter((r) => r.type === 'youtube' || rState.tracks.has(r.trackId));
  rState.playlists = data.playlists || [];
  if (data.settings) rState.settings = { ...rState.settings, ...data.settings };
  if (data.playback) rState.playback = { ...rState.playback, ...data.playback };

  if (
    rState.activePlaylistId &&
    !rState.playlists.some((p) => p.id === rState.activePlaylistId)
  ) {
    rState.activePlaylistId = null;
  }

  el.btnUnlockPin.style.display =
    !isViewOnly && rState.settings.hasPin && !rState.pin ? 'inline-flex' : 'none';
  if (!isViewOnly && el.ytBox) {
    el.ytBox.style.display = rState.settings.allowRemoteDownloads === false ? 'none' : 'flex';
  }
  if (isViewOnly && el.guestReqBar) {
    el.guestReqBar.style.display = rState.settings.allowGuestRequests !== false ? 'flex' : 'none';
  }
  if (isViewOnly && el.plGuestBar) {
    el.plGuestBar.style.display = rState.settings.allowGuestRequests !== false ? 'flex' : 'none';
  }
  if (isViewOnly && el.guestYtBox) {
    const ytReqAllowed =
      rState.settings.allowGuestRequests !== false &&
      rState.settings.allowGuestYoutubeRequests !== false;
    el.guestYtBox.style.display = ytReqAllowed ? 'flex' : 'none';
  }
  if (el.reactionsBar) {
    el.reactionsBar.style.display = rState.settings.tvShowReactions === false ? 'none' : 'flex';
  }
  el.tvSpoiler.checked = rState.settings.tvSpoilerFree !== false;
  el.btnFairPlay.classList.toggle('btn-active', Boolean(rState.settings.fairPlayRotation));
  el.btnFairPlay.textContent = rState.settings.fairPlayRotation ? 'Fair Play: ON' : 'Fair Play';
  el.bgEnabled.checked = Boolean(rState.settings.bgMusicEnabled);
  if (el.bgOnlyBetween) {
    el.bgOnlyBetween.checked = rState.settings.bgMusicOnlyBetweenSongs !== false;
  }
  const bgBreak = String(rState.settings.bgMusicBreakSeconds ?? 7);
  if (el.bgBreak) {
    el.bgBreak.value = bgBreak;
    if (el.bgBreak.value !== bgBreak) el.bgBreak.value = '7';
  }
  if (el.bgOrder) {
    el.bgOrder.value = rState.settings.bgMusicOrder === 'shuffle' ? 'shuffle' : 'sequential';
  }
  const bgVolPct = Math.round((rState.settings.bgMusicVolume ?? 0.25) * 100);
  if (document.activeElement !== el.bgVol) el.bgVol.value = String(bgVolPct);
  el.bgVolVal.textContent = `${bgVolPct}%`;

  // Populate BG Music source options including custom MP3/MP4 list & playlists
  const bgTracks = (Array.isArray(rState.settings.bgMusicTracks) ? rState.settings.bgMusicTracks : []).filter((id) =>
    rState.tracks.has(id)
  );
  const curBgSrc = rState.settings.bgMusicSource || 'lounge';
  const plOpts = rState.playlists
    .map((p) => `<option value="playlist:${escapeHtml(p.id)}">Playlist: ${escapeHtml(p.name)}</option>`)
    .join('');
  el.bgSource.innerHTML =
    `<option value="custom">My BG Songs (${bgTracks.length} MP3 / MP4)</option>` +
    `<option value="lounge">Built-in KTV Lounge Chill</option>` +
    `<option value="library">All Library Songs (MP3 &amp; MP4)</option>` +
    plOpts;
  el.bgSource.value = curBgSrc;
  if (el.bgSource.value !== curBgSrc) el.bgSource.value = 'lounge';

  if (el.bgAddSelect) {
    const allTracks = [...rState.tracks.values()].sort((a, b) => a.title.localeCompare(b.title));
    el.bgAddSelect.innerHTML =
      `<option value="">+ Add MP3 / MP4 to BG List…</option>` +
      allTracks
        .map(
          (t) =>
            `<option value="${escapeHtml(t.id)}">[${escapeHtml(t.format)}] ${escapeHtml(t.title)} — ${escapeHtml(t.artist)}</option>`
        )
        .join('');
  }
  if (el.bgTracksList) {
    el.bgTracksList.innerHTML = bgTracks.length
      ? bgTracks
          .map((id, idx) => {
            const t = rState.tracks.get(id);
            if (!t) return '';
            const fmtClass = t.mediaType === 'video' ? 'mp4' : 'mp3';
            return `
              <div class="bg-track-row" style="padding:5px 8px">
                <span class="queue-pos">${String(idx + 1).padStart(2, '0')}</span>
                <span class="format-pill ${fmtClass}">${escapeHtml(t.format)}</span>
                <span class="item-title" style="flex:1;font-size:12px">${escapeHtml(t.title)}</span>
                <button class="btn btn-ghost btn-icon" style="width:26px;height:26px" data-rbg-del="${escapeHtml(id)}" title="Remove">&times;</button>
              </div>
            `;
          })
          .join('')
      : `<div style="font-size:11.5px;color:var(--text-muted);padding:4px 2px">No custom BG songs yet — add any MP3 or MP4 above.</div>`;
  }

  renderAll();
}

function renderAll() {
  renderPlayback();
  renderQueue();
  renderPlaylists();
  renderLibrary();
}

let isRemoteSeeking = false;
function renderPlayback() {
  const pb = rState.playback;
  const playing = Boolean(pb.playing && pb.track);
  el.icoPlay.style.display = playing ? 'none' : 'block';
  el.icoPause.style.display = playing ? 'block' : 'none';
  el.cPlay.style.display = playing ? 'none' : 'block';
  el.cPause.style.display = playing ? 'block' : 'none';

  if (pb.track) {
    el.nowFmt.style.display = 'inline-flex';
    el.nowFmt.textContent = pb.track.format || 'MEDIA';
    el.nowFmt.className = `format-pill ${pb.track.mediaType === 'video' ? 'mp4' : 'mp3'}`;
    el.nowTitle.textContent = pb.track.title;
    el.nowSub.textContent = pb.singer
      ? `${pb.track.artist} • 🎤 ${pb.singer}`
      : pb.track.artist || 'Now Playing on Stage';
  } else {
    el.nowFmt.style.display = 'none';
    el.nowTitle.textContent = 'Nothing playing on TV';
    el.nowSub.textContent = isViewOnly
      ? 'Browse playlists & available songs below'
      : 'Queue songs below to start the performance';
  }

  const dur = pb.duration || 0;
  const cur = pb.currentTime || 0;
  const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
  el.progressFill.style.width = `${pct}%`;

  el.timeCur.textContent = formatTime(cur);
  el.timeDur.textContent = formatTime(dur);
  if (!isRemoteSeeking) {
    el.seek.value = String(Math.round(pct * 10));
    el.seek.style.setProperty('--seek-pct', `${pct}%`);
  }

  if (document.activeElement !== el.vol) {
    el.vol.value = String(Math.round((pb.volume ?? 0.9) * 100));
  }
  el.mute.textContent = pb.muted ? 'Unmute' : 'Mute';
  if (document.activeElement !== el.vocal) {
    el.vocal.value = String(pb.vocalCut ?? 0);
  }
  el.vocalVal.textContent = `${pb.vocalCut ?? 0}%`;
  const st = pb.semitones ?? 0;
  el.keyVal.textContent = st > 0 ? `+${st}` : String(st);
  el.tempoVal.textContent = `${Number(pb.playbackRate || 1).toFixed(2)}x`;
  if (pb.bgMusic) {
    if (el.bgStop) el.bgStop.style.display = pb.bgMusic.active ? 'inline-flex' : 'none';
    el.bgStatus.textContent = pb.bgMusic.active
      ? `Playing now: ${pb.bgMusic.trackTitle || 'Lounge Chill'}`
      : pb.bgMusic.enabled
        ? pb.bgMusic.onlyBetweenSongs
          ? 'Ready (plays between queued songs only)'
          : 'Standing by (fades in when paused or idle)'
        : 'Off';
  }
}

function renderRemoteRequests() {
  if (!el.requestsBox || !el.requestsList || isViewOnly) return;
  if (!rState.requests.length) {
    el.requestsBox.classList.add('is-hidden');
    el.requestsList.innerHTML = '';
    return;
  }
  el.requestsBox.classList.remove('is-hidden');
  if (el.requestsTitle) el.requestsTitle.textContent = `Guest Requests (${rState.requests.length})`;
  el.requestsList.innerHTML = rState.requests
    .map((req) => {
      const isYt = req.type === 'youtube';
      const t = !isYt ? rState.tracks.get(req.trackId) : null;
      if (!isYt && !t) return '';
      const title = isYt ? req.title || `YouTube (${req.youtubeId})` : t.title;
      const artist = isYt ? req.artist || 'YouTube Stream' : t.artist;
      return `
        <div class="request-row">
          <div class="item-meta">
            <div class="item-title" style="font-size:12.5px">${isYt ? '<span class="format-pill yt" style="margin-right:5px">YT</span>' : ''}${escapeHtml(title)}</div>
            <div class="item-sub">${escapeHtml(artist)}${req.singer ? ` &bull; 🎤 ${escapeHtml(req.singer)}` : ''}</div>
          </div>
          <div class="item-actions">
            <button class="btn btn-cyan btn-sm" data-rreq-approve="${escapeHtml(req.requestId)}">&#10003;</button>
            <button class="btn btn-ghost btn-icon" data-rreq-reject="${escapeHtml(req.requestId)}">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderQueue() {
  renderRemoteRequests();
  el.badgeQueue.textContent = isViewOnly && rState.settings.tvSpoilerFree
    ? '•'
    : !isViewOnly && rState.requests.length > 0
      ? `${rState.queue.length}+${rState.requests.length}`
      : String(rState.queue.length);

  if (isViewOnly && rState.settings.tvSpoilerFree !== false) {
    el.queueList.innerHTML = `
      <div class="list-empty">
        <h4>Upcoming Queue Is Private</h4>
        <p>The host enabled Spoiler-Free mode so upcoming songs remain a surprise! Switch to <strong>Playlists</strong> or <strong>Library</strong> to explore songs.</p>
      </div>
    `;
    return;
  }

  const totalSec = rState.queue.reduce(
    (acc, q) => acc + (rState.tracks.get(q.trackId)?.duration || 0),
    0
  );
  el.queueMeta.textContent = `${rState.queue.length} queued${totalSec > 0 ? ` • ${formatTotalDuration(totalSec)}` : ''}`;

  if (!rState.queue.length) {
    el.queueList.innerHTML = `
      <div class="list-empty">
        <h4>Queue is empty</h4>
        <p>Browse <strong>Library</strong> or <strong>Playlists</strong> to add MP4 &amp; MP3 songs silently while the TV plays.</p>
      </div>
    `;
    return;
  }

  el.queueList.innerHTML = rState.queue
    .map((item, idx) => {
      const t = rState.tracks.get(item.trackId);
      if (!t) return '';
      const fmtClass = t.mediaType === 'video' ? 'mp4' : 'mp3';
      return `
        <div class="queue-item">
          <span class="queue-pos">${String(idx + 1).padStart(2, '0')}</span>
          <div class="item-meta">
            <div class="item-title">${escapeHtml(t.title)}</div>
            <div class="item-sub">
              <span class="format-pill ${fmtClass}">${escapeHtml(t.format)}</span>
              <span class="item-artist">${escapeHtml(t.artist)}</span>
              ${item.singer ? `<span class="singer-chip">🎤 ${escapeHtml(item.singer)}</span>` : ''}
            </div>
          </div>
          ${
            !isViewOnly
              ? `<div class="item-actions">
                  ${idx > 0 ? `<button class="btn btn-ghost btn-icon" data-q-up="${idx}" title="Move up">&uarr;</button>` : ''}
                  ${idx < rState.queue.length - 1 ? `<button class="btn btn-ghost btn-icon" data-q-down="${idx}" title="Move down">&darr;</button>` : ''}
                  <button class="btn btn-ghost btn-icon" data-q-play="${escapeHtml(item.queueId)}" title="Play now">&#9654;</button>
                  <button class="btn btn-ghost btn-icon" data-q-del="${escapeHtml(item.queueId)}" title="Remove">&times;</button>
                </div>`
              : ''
          }
        </div>
      `;
    })
    .join('');
}

function renderPlaylists() {
  el.badgePl.textContent = String(rState.playlists.length);

  if (!rState.activePlaylistId) {
    el.plOverview.classList.remove('is-hidden');
    el.plDetail.classList.add('is-hidden');

    if (!rState.playlists.length) {
      el.plList.innerHTML = `
        <div class="list-empty">
          <h4>No Playlists Yet</h4>
          <p>${isViewOnly ? 'The host has not created any playlists yet.' : 'Create a playlist above to organize songs for the party.'}</p>
        </div>
      `;
      return;
    }

    el.plList.innerHTML = rState.playlists
      .map((pl) => {
        const count = pl.items.length;
        return `
          <div class="playlist-card">
            <div class="playlist-card-main" data-rpl-open="${escapeHtml(pl.id)}">
              <div class="item-title">${escapeHtml(pl.name)}</div>
              <div class="item-sub">${count} song${count === 1 ? '' : 's'}</div>
            </div>
            <div class="item-actions">
              ${
                !isViewOnly
                  ? `<button class="btn btn-cyan btn-sm" data-rpl-append="${escapeHtml(pl.id)}">+ Queue</button>`
                  : ''
              }
              <button class="btn btn-secondary btn-sm" data-rpl-open="${escapeHtml(pl.id)}">Open</button>
            </div>
          </div>
        `;
      })
      .join('');
    return;
  }

  const pl = rState.playlists.find((p) => p.id === rState.activePlaylistId);
  if (!pl) {
    rState.activePlaylistId = null;
    renderPlaylists();
    return;
  }

  el.plOverview.classList.add('is-hidden');
  el.plDetail.classList.remove('is-hidden');
  el.plTitle.textContent = pl.name;

  if (!isViewOnly) {
    const all = [...rState.tracks.values()].sort((a, b) => a.title.localeCompare(b.title));
    el.plAddSelect.innerHTML =
      `<option value="">+ Add song from Library…</option>` +
      all
        .map(
          (t) =>
            `<option value="${escapeHtml(t.id)}">[${escapeHtml(t.format)}] ${escapeHtml(t.title)} — ${escapeHtml(t.artist)}</option>`
        )
        .join('');
  }

  if (!pl.items.length) {
    el.plItems.innerHTML = `<div class="list-empty"><h4>Playlist is empty</h4><p>Add songs from the dropdown above or from Library.</p></div>`;
    return;
  }

  el.plItems.innerHTML = pl.items
    .map((it, idx) => {
      const t = rState.tracks.get(it.trackId);
      if (!t) return '';
      const fmtClass = t.isYoutubeStream ? 'yt' : t.mediaType === 'video' ? 'mp4' : 'mp3';
      return `
        <div class="queue-item">
          <span class="queue-pos">${String(idx + 1).padStart(2, '0')}</span>
          <div class="item-meta">
            <div class="item-title">${escapeHtml(t.title)}</div>
            <div class="item-sub">
              <span class="format-pill ${fmtClass}">${escapeHtml(t.format)}</span>
              <span class="item-artist">${escapeHtml(t.artist)}</span>
            </div>
          </div>
          ${
            !isViewOnly
              ? `<div class="item-actions">
                  ${idx > 0 ? `<button class="btn btn-ghost btn-icon" data-rpli-up="${idx}" title="Move up">&uarr;</button>` : ''}
                  ${idx < pl.items.length - 1 ? `<button class="btn btn-ghost btn-icon" data-rpli-down="${idx}" title="Move down">&darr;</button>` : ''}
                  <button class="btn btn-cyan btn-sm" data-rpli-queue="${escapeHtml(t.id)}">+ Q</button>
                  <button class="btn btn-ghost btn-icon" data-rpli-del="${idx}" title="Remove">&times;</button>
                </div>`
              : rState.settings.allowGuestRequests !== false
                ? `<div class="item-actions">
                    <button class="btn ${rState.requestedTrackIds.has(t.id) ? 'btn-secondary' : 'btn-cyan'} btn-sm" data-rpli-req="${escapeHtml(t.id)}">${rState.requestedTrackIds.has(t.id) ? 'Requested ✓' : '+ Request'}</button>
                  </div>`
                : ''
          }
        </div>
      `;
    })
    .join('');
}

function renderLibrary() {
  el.badgeLib.textContent = String(rState.tracks.size);
  const q = rState.searchQuery.trim().toLowerCase();
  const list = [...rState.tracks.values()]
    .filter((t) => {
      if (rState.formatFilter !== 'all' && t.mediaType !== rState.formatFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.fileName.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => a.title.localeCompare(b.title));

  if (!list.length) {
    el.libList.innerHTML = `
      <div class="list-empty">
        <h4>${rState.tracks.size === 0 ? 'No Shared Songs Yet' : 'No Matching Songs'}</h4>
        <p>${rState.tracks.size === 0 ? 'On the Host Mac, link a karaoke folder (Downloads / Music) or save imported tracks so they appear here.' : 'Try a different search query.'}</p>
      </div>
    `;
    return;
  }

  el.libList.innerHTML = list
    .map((t) => {
      const fmtClass = t.isYoutubeStream ? 'yt' : t.mediaType === 'video' ? 'mp4' : 'mp3';
      return `
        <div class="track-item">
          <div class="item-meta">
            <div class="item-title">${escapeHtml(t.title)}</div>
            <div class="item-sub">
              <span class="format-pill ${fmtClass}">${escapeHtml(t.format)}</span>
              <span class="item-artist">${escapeHtml(t.artist)}</span>
              ${t.duration ? `<span>&bull; ${formatTime(t.duration)}</span>` : ''}
            </div>
          </div>
          ${
            !isViewOnly
              ? `<div class="item-actions">
                  <button class="btn btn-cyan btn-sm" data-rlib-q="${escapeHtml(t.id)}">+ Queue</button>
                  <button class="btn btn-secondary btn-sm" data-rlib-pl="${escapeHtml(t.id)}">+ List</button>
                </div>`
              : rState.settings.allowGuestRequests !== false
                ? `<div class="item-actions">
                    <button class="btn ${rState.requestedTrackIds.has(t.id) ? 'btn-secondary' : 'btn-cyan'} btn-sm" data-rlib-req="${escapeHtml(t.id)}">${rState.requestedTrackIds.has(t.id) ? 'Requested ✓' : '+ Request'}</button>
                  </div>`
                : ''
          }
        </div>
      `;
    })
    .join('');
}

// === ACTIONS ===
async function remoteEnqueue(trackId, playNext = false) {
  try {
    await api('/api/queue/add', {
      method: 'POST',
      body: JSON.stringify({
        trackId,
        singer: el.singerInput.value.trim(),
        playNext,
        autoStartIfIdle: true,
      }),
    });
    const t = rState.tracks.get(trackId);
    toast(`Queued "${t?.title || 'song'}"`, 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function movePlaylistItem(pl, fromIdx, toIdx) {
  if (toIdx < 0 || toIdx >= pl.items.length) return;
  const items = [...pl.items];
  const [moved] = items.splice(fromIdx, 1);
  items.splice(toIdx, 0, moved);
  try {
    await api(`/api/playlists/${encodeURIComponent(pl.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ items }),
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openAddToPlModal(trackId) {
  const t = rState.tracks.get(trackId);
  if (!t) return;
  rState.pendingTrackId = trackId;
  el.addPlTitle.textContent = `Add "${t.title}"`;
  el.addPlNew.value = '';
  el.addPlChoices.innerHTML = rState.playlists.length
    ? rState.playlists
        .map(
          (pl) =>
            `<button class="folder-row" data-rpick-pl="${escapeHtml(pl.id)}"><span>🎵</span><span style="flex:1">${escapeHtml(pl.name)}</span><span style="font-size:11px;color:var(--text-muted)">${pl.items.length}</span></button>`
        )
        .join('')
    : `<div style="padding:14px;text-align:center;font-size:13px;color:var(--text-muted)">Create your first playlist below!</div>`;
  el.modalAddPl.classList.add('open');
}

// === EVENT LISTENERS ===
el.reactionsBar?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-rx]');
  if (!btn) return;
  const emoji = btn.dataset.rx;
  const sender = (el.guestName?.value || el.singerInput?.value || '').trim();
  try {
    const res = await fetch('/api/reactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji, sender }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (res.status !== 429 && data.error) toast(data.error, 'error');
    }
  } catch {
    // ignore transient network blip
  }
});

document.querySelectorAll('.rnav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.rtab));
});

el.btnPlay.addEventListener('click', () => sendCommand('toggle'));
el.ctrlPlay.addEventListener('click', () => sendCommand('toggle'));
el.btnNext.addEventListener('click', () => sendCommand('next'));
el.ctrlNext.addEventListener('click', () => sendCommand('next'));
el.ctrlRestart.addEventListener('click', () => sendCommand('restart'));

el.seek.addEventListener('input', () => {
  isRemoteSeeking = true;
  const pct = Number(el.seek.value) / 10;
  el.seek.style.setProperty('--seek-pct', `${pct}%`);
});
el.seek.addEventListener('change', () => {
  const dur = rState.playback.duration || 0;
  if (dur > 0) sendCommand('seek', { time: (Number(el.seek.value) / 1000) * dur });
  isRemoteSeeking = false;
});

el.vol.addEventListener('change', () => {
  sendCommand('volume', { volume: Number(el.vol.value) / 100 });
});
el.mute.addEventListener('click', () => sendCommand('mute'));

el.vocal.addEventListener('input', () => {
  el.vocalVal.textContent = `${el.vocal.value}%`;
});
el.vocal.addEventListener('change', () => {
  sendCommand('vocalCut', { percent: Number(el.vocal.value) });
});

el.keyDown.addEventListener('click', () => {
  sendCommand('keyShift', { semitones: Math.max(-6, (rState.playback.semitones ?? 0) - 1) });
});
el.keyUp.addEventListener('click', () => {
  sendCommand('keyShift', { semitones: Math.min(6, (rState.playback.semitones ?? 0) + 1) });
});

el.tempoDown.addEventListener('click', () => {
  const cur = Number(rState.playback.playbackRate || 1);
  sendCommand('tempo', { tempo: Math.max(0.75, Math.round((cur - 0.05) * 20) / 20) });
});
el.tempoUp.addEventListener('click', () => {
  const cur = Number(rState.playback.playbackRate || 1);
  sendCommand('tempo', { tempo: Math.min(1.25, Math.round((cur + 0.05) * 20) / 20) });
});

el.tvSpoiler.addEventListener('change', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ tvSpoilerFree: el.tvSpoiler.checked }),
    });
    toast(el.tvSpoiler.checked ? 'TV Spoiler-Free ON' : 'TV Spoiler-Free OFF', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Background Music Remote Controls
el.bgEnabled.addEventListener('change', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bgMusicEnabled: el.bgEnabled.checked }),
    });
    toast(el.bgEnabled.checked ? 'Intermission Music ON' : 'Intermission Music OFF', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.bgSource.addEventListener('change', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bgMusicSource: el.bgSource.value }),
    });
    toast('Updated background music source', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.bgBreak?.addEventListener('change', async () => {
  const sec = Number(el.bgBreak.value) || 7;
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bgMusicBreakSeconds: sec, countdownSeconds: sec }),
    });
    toast(`Intermission break set to ${sec}s`, 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.bgOrder?.addEventListener('change', async () => {
  const order = el.bgOrder.value === 'shuffle' ? 'shuffle' : 'sequential';
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bgMusicOrder: order }),
    });
    toast(order === 'shuffle' ? 'BG Music: Shuffle' : 'BG Music: In Line', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.bgAddBtn?.addEventListener('click', async () => {
  const tid = el.bgAddSelect?.value;
  if (!tid) return;
  try {
    await api('/api/bg-music/tracks', {
      method: 'POST',
      body: JSON.stringify({ trackId: tid, autoActivate: true }),
    });
    el.bgAddSelect.value = '';
    toast('Added to Background Music list!', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.bgTracksList?.addEventListener('click', async (e) => {
  const del = e.target.closest('[data-rbg-del]');
  if (!del) return;
  try {
    await api(`/api/bg-music/tracks/${encodeURIComponent(del.dataset.rbgDel)}`, {
      method: 'DELETE',
    });
    toast('Removed from BG Music list');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.bgVol.addEventListener('input', () => {
  el.bgVolVal.textContent = `${el.bgVol.value}%`;
});
el.bgVol.addEventListener('change', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bgMusicVolume: Number(el.bgVol.value) / 100 }),
    });
  } catch (err) {
    toast(err.message, 'error');
  }
});
el.bgSkip.addEventListener('click', () => sendCommand('bgSkip'));
el.bgStop?.addEventListener('click', () => {
  sendCommand('bgStop');
  toast('Stopped background music');
});
el.bgOnlyBetween?.addEventListener('change', async () => {
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bgMusicOnlyBetweenSongs: el.bgOnlyBetween.checked }),
    });
    toast(
      el.bgOnlyBetween.checked
        ? 'BG Music: Breaks between songs only'
        : 'BG Music: Continuous when idle',
      'accent'
    );
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.requestsList?.addEventListener('click', async (e) => {
  const app = e.target.closest('[data-rreq-approve]');
  if (app) {
    try {
      await api(`/api/requests/${encodeURIComponent(app.dataset.rreqApprove)}/approve`, {
        method: 'POST',
        body: JSON.stringify({ playNext: false }),
      });
      toast('Approved song request!', 'accent');
    } catch (err) {
      toast(err.message, 'error');
    }
    return;
  }
  const rej = e.target.closest('[data-rreq-reject]');
  if (rej) {
    try {
      await api(`/api/requests/${encodeURIComponent(rej.dataset.rreqReject)}`, { method: 'DELETE' });
      toast('Dismissed request');
    } catch (err) {
      toast(err.message, 'error');
    }
  }
});

// Fair Play Rotation Remote Controls
el.btnFairPlay.addEventListener('click', async () => {
  const next = !rState.settings.fairPlayRotation;
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ fairPlayRotation: next }) });
    if (next) await api('/api/queue/rotate', { method: 'POST', body: JSON.stringify({}) });
    toast(next ? 'Fair Play Rotation ON' : 'Fair Play Rotation OFF', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.btnRotate.addEventListener('click', async () => {
  try {
    const res = await api('/api/queue/rotate', { method: 'POST', body: JSON.stringify({}) });
    const order = res.singerOrder?.length ? ` (${res.singerOrder.join(' → ')})` : '';
    toast(`Fair Play rotated${order}`, 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Queue actions
el.btnShuffle.addEventListener('click', () => api('/api/queue/shuffle', { method: 'POST' }).then(() => toast('Queue shuffled')).catch((e) => toast(e.message, 'error')));
el.btnClearQueue.addEventListener('click', () => api('/api/queue', { method: 'DELETE' }).then(() => toast('Queue cleared')).catch((e) => toast(e.message, 'error')));

el.btnSaveQueuePl.addEventListener('click', async () => {
  if (!rState.queue.length) return toast('Queue is empty');
  const name = await showPromptDialog({
    title: 'Save Queue as Playlist',
    value: 'Party Queue',
    placeholder: 'Playlist name',
    maxLength: 80,
    confirmText: 'Save Playlist',
  });
  if (!name?.trim()) return;
  try {
    const items = rState.queue.map((q) => ({ trackId: q.trackId, singer: q.singer || '' }));
    await api('/api/playlists', { method: 'POST', body: JSON.stringify({ name: name.trim(), items }) });
    toast(`Saved playlist "${name.trim()}"`, 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.queueList.addEventListener('click', async (e) => {
  const up = e.target.closest('[data-q-up]');
  if (up) {
    const idx = Number(up.dataset.qUp);
    return api('/api/queue/reorder', { method: 'POST', body: JSON.stringify({ fromIndex: idx, toIndex: idx - 1 }) }).catch((err) => toast(err.message, 'error'));
  }
  const down = e.target.closest('[data-q-down]');
  if (down) {
    const idx = Number(down.dataset.qDown);
    return api('/api/queue/reorder', { method: 'POST', body: JSON.stringify({ fromIndex: idx, toIndex: idx + 1 }) }).catch((err) => toast(err.message, 'error'));
  }
  const play = e.target.closest('[data-q-play]');
  if (play) return sendCommand('playQueued', { queueId: play.dataset.qPlay });
  const del = e.target.closest('[data-q-del]');
  if (del) return api(`/api/queue/${encodeURIComponent(del.dataset.qDel)}`, { method: 'DELETE' }).catch((err) => toast(err.message, 'error'));
});

// Playlists actions
el.btnCreatePl.addEventListener('click', async () => {
  const name = el.newPlName.value.trim();
  if (!name) return;
  try {
    const res = await api('/api/playlists', { method: 'POST', body: JSON.stringify({ name, items: [] }) });
    el.newPlName.value = '';
    rState.activePlaylistId = res.playlist.id;
    renderPlaylists();
    toast(`Created "${name}"`, 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.plList.addEventListener('click', async (e) => {
  const app = e.target.closest('[data-rpl-append]');
  if (app) {
    try {
      const res = await api(`/api/playlists/${encodeURIComponent(app.dataset.rplAppend)}/load`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'append', autoStartIfIdle: true }),
      });
      toast(`Queued ${res.addedCount} songs from "${res.playlist.name}"`, 'accent');
    } catch (err) {
      toast(err.message, 'error');
    }
    return;
  }
  const open = e.target.closest('[data-rpl-open]');
  if (open) {
    rState.activePlaylistId = open.dataset.rplOpen;
    renderPlaylists();
  }
});

el.plBack.addEventListener('click', () => {
  rState.activePlaylistId = null;
  renderPlaylists();
});

el.plRename.addEventListener('click', async () => {
  const pl = rState.playlists.find((p) => p.id === rState.activePlaylistId);
  if (!pl) return;
  const next = await showPromptDialog({
    title: 'Rename Playlist',
    value: pl.name,
    placeholder: 'Playlist name',
    maxLength: 80,
    confirmText: 'Rename',
  });
  if (!next?.trim()) return;
  try {
    await api(`/api/playlists/${encodeURIComponent(pl.id)}`, { method: 'PATCH', body: JSON.stringify({ name: next.trim() }) });
    toast('Playlist renamed', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.plDelete.addEventListener('click', async () => {
  const pl = rState.playlists.find((p) => p.id === rState.activePlaylistId);
  if (!pl) return;
  const ok = await showConfirmDialog({
    title: 'Delete Playlist',
    message: `Delete "${pl.name}"?`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/playlists/${encodeURIComponent(pl.id)}`, { method: 'DELETE' });
    rState.activePlaylistId = null;
    toast('Playlist deleted');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.plAppend.addEventListener('click', async () => {
  if (!rState.activePlaylistId) return;
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(rState.activePlaylistId)}/load`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'append', autoStartIfIdle: true }),
    });
    toast(`Added ${res.addedCount} songs to queue`, 'accent');
    switchTab('queue');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.plReplace.addEventListener('click', async () => {
  if (!rState.activePlaylistId) return;
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(rState.activePlaylistId)}/load`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'replace', playNow: true }),
    });
    toast(`Playing "${res.playlist.name}"`, 'accent');
    switchTab('queue');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.plAddBtn.addEventListener('click', async () => {
  const tid = el.plAddSelect.value;
  if (!tid || !rState.activePlaylistId) return;
  try {
    await api(`/api/playlists/${encodeURIComponent(rState.activePlaylistId)}/items`, {
      method: 'POST',
      body: JSON.stringify({ trackId: tid, singer: el.singerInput.value.trim() }),
    });
    el.plAddSelect.value = '';
    toast('Added to playlist', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.plItems.addEventListener('click', async (e) => {
  const pl = rState.playlists.find((p) => p.id === rState.activePlaylistId);
  if (!pl) return;
  const up = e.target.closest('[data-rpli-up]');
  if (up) return movePlaylistItem(pl, Number(up.dataset.rpliUp), Number(up.dataset.rpliUp) - 1);
  const down = e.target.closest('[data-rpli-down]');
  if (down) return movePlaylistItem(pl, Number(down.dataset.rpliDown), Number(down.dataset.rpliDown) + 1);
  const q = e.target.closest('[data-rpli-queue]');
  if (q) return remoteEnqueue(q.dataset.rpliQueue);
  const reqBtn = e.target.closest('[data-rpli-req]');
  if (reqBtn) {
    const tid = reqBtn.dataset.rpliReq;
    const guestName = (el.plGuestName?.value || el.guestName?.value || '').trim();
    try {
      const res = await fetch('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: tid, singer: guestName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not submit request');
      rState.requestedTrackIds.add(tid);
      renderPlaylists();
      renderLibrary();
      toast('Song requested! Waiting for host approval.', 'accent');
    } catch (err) {
      toast(err.message || 'Could not submit request', 'error');
    }
    return;
  }
  const del = e.target.closest('[data-rpli-del]');
  if (del) {
    const idx = Number(del.dataset.rpliDel);
    const items = pl.items.filter((_, i) => i !== idx);
    return api(`/api/playlists/${encodeURIComponent(pl.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ items }),
    }).catch((err) => toast(err.message, 'error'));
  }
});

function renderRemoteDownloads(jobs = []) {
  const recent = (jobs || []).slice(0, 2);
  if (!recent.length) {
    el.ytJobs.innerHTML = '';
    return;
  }
  el.ytJobs.innerHTML = recent
    .map((j) => {
      const label =
        j.status === 'done'
          ? 'Saved to Desktop Folder!'
          : j.status === 'error'
            ? `Error: ${j.error || 'Failed'}`
            : `${j.progress || 0}%`;
      return `
        <div class="dl-job-card ${escapeHtml(j.status)}" style="padding:6px 9px">
          <div class="dl-job-top" style="font-size:11.5px">
            <span class="dl-job-title">${escapeHtml(j.title)}</span>
            <span style="color:var(--accent-cyan);font-weight:700;flex-shrink:0">${escapeHtml(label)}</span>
          </div>
          ${j.status !== 'done' && j.status !== 'error' ? `<div class="dl-bar-track"><div class="dl-bar-fill" style="width:${j.progress || 5}%"></div></div>` : ''}
        </div>
      `;
    })
    .join('');
}

// Guest YouTube search & stream request
function renderGuestYoutubeResults() {
  if (!el.guestYtResults) return;
  const results = rState.guestYtResults || [];
  if (el.guestYtClear) el.guestYtClear.style.display = results.length > 0 ? 'inline-flex' : 'none';
  if (!results.length) {
    el.guestYtResults.innerHTML = '';
    return;
  }
  el.guestYtResults.innerHTML = results
    .map((item) => {
      const requested = rState.requestedYoutubeIds.has(item.id);
      const dur = Number(item.duration) > 0 ? ` &bull; ${formatTime(item.duration)}` : '';
      return `
        <div class="track-item" style="padding:6px 8px;background:rgba(0,0,0,0.28);border-radius:9px">
          ${item.thumbnail ? `<img src="${escapeHtml(item.thumbnail)}" alt="" style="width:48px;height:34px;object-fit:cover;border-radius:6px;flex-shrink:0" loading="lazy" />` : ''}
          <div class="item-meta">
            <div class="item-title" style="font-size:12px">${escapeHtml(item.title)}</div>
            <div class="item-sub" style="font-size:11px"><span class="format-pill yt">YT</span> ${escapeHtml(item.channel || 'YouTube')}${dur}</div>
          </div>
          <div class="item-actions">
            <button class="btn ${requested ? 'btn-secondary' : 'btn-cyan'} btn-sm" data-ryt-req="${escapeHtml(item.id)}" type="button">${requested ? 'Requested ✓' : '+ Request'}</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function runGuestYoutubeSearch() {
  const q = (el.guestYtQuery?.value || '').trim();
  if (!q) return toast('Type a song name to search YouTube', 'error');
  if (el.guestYtSearch) {
    el.guestYtSearch.disabled = true;
    el.guestYtSearch.textContent = '…';
  }
  try {
    const res = await fetch(`/api/youtube/search?guest=1&limit=6&q=${encodeURIComponent(q)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'YouTube search failed');
    rState.guestYtResults = Array.isArray(data.results) ? data.results : [];
    renderGuestYoutubeResults();
    if (!rState.guestYtResults.length) toast('No YouTube results found — try adding "karaoke"');
  } catch (err) {
    toast(err.message || 'YouTube search failed', 'error');
  } finally {
    if (el.guestYtSearch) {
      el.guestYtSearch.disabled = false;
      el.guestYtSearch.textContent = 'Search';
    }
  }
}

el.guestYtSearch?.addEventListener('click', runGuestYoutubeSearch);
el.guestYtQuery?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    runGuestYoutubeSearch();
  }
});
el.guestYtClear?.addEventListener('click', () => {
  rState.guestYtResults = [];
  if (el.guestYtQuery) el.guestYtQuery.value = '';
  renderGuestYoutubeResults();
});
el.guestYtResults?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-ryt-req]');
  if (!btn) return;
  const videoId = btn.dataset.rytReq;
  const item = (rState.guestYtResults || []).find((r) => r.id === videoId);
  if (!item) return;
  const guestName = (el.guestName?.value || '').trim();
  try {
    const res = await fetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'youtube',
        videoId: item.id,
        title: item.title,
        channel: item.channel || 'YouTube',
        duration: item.duration || null,
        thumbnail: item.thumbnail || '',
        singer: guestName,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not submit YouTube request');
    rState.requestedYoutubeIds.add(item.id);
    renderGuestYoutubeResults();
    toast('YouTube song requested! Waiting for host approval.', 'accent');
  } catch (err) {
    toast(err.message || 'Could not submit YouTube request', 'error');
  }
});

el.guestName?.addEventListener('input', () => {
  if (el.plGuestName && el.plGuestName.value !== el.guestName.value) {
    el.plGuestName.value = el.guestName.value;
  }
});
el.plGuestName?.addEventListener('input', () => {
  if (el.guestName && el.guestName.value !== el.plGuestName.value) {
    el.guestName.value = el.plGuestName.value;
  }
});

// Library actions
el.ytGo.addEventListener('click', async () => {
  const url = el.ytUrl.value.trim();
  if (!url) return toast('Paste a YouTube link first', 'error');
  try {
    await api('/api/youtube/download', {
      method: 'POST',
      body: JSON.stringify({
        url,
        format: el.ytFmt.value,
        autoQueue: true,
        singer: el.singerInput.value.trim(),
      }),
    });
    el.ytUrl.value = '';
    toast('Downloading to Host Desktop folder & auto-queuing!', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.libSearch.addEventListener('input', () => {
  rState.searchQuery = el.libSearch.value;
  renderLibrary();
});

document.querySelectorAll('[data-rfilter]').forEach((chip) => {
  chip.addEventListener('click', () => {
    rState.formatFilter = chip.dataset.rfilter;
    document.querySelectorAll('[data-rfilter]').forEach((c) => c.classList.toggle('active', c === chip));
    renderLibrary();
  });
});

el.libList.addEventListener('click', async (e) => {
  const qBtn = e.target.closest('[data-rlib-q]');
  if (qBtn) return remoteEnqueue(qBtn.dataset.rlibQ);
  const plBtn = e.target.closest('[data-rlib-pl]');
  if (plBtn) return openAddToPlModal(plBtn.dataset.rlibPl);
  const reqBtn = e.target.closest('[data-rlib-req]');
  if (reqBtn) {
    const tid = reqBtn.dataset.rlibReq;
    const guestName = (el.guestName?.value || '').trim();
    try {
      const res = await fetch('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: tid, singer: guestName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not submit request');
      rState.requestedTrackIds.add(tid);
      renderLibrary();
      toast('Song requested! Waiting for host approval.', 'accent');
    } catch (err) {
      toast(err.message, 'error');
    }
  }
});

// Add-to-Playlist modal
el.addPlClose.addEventListener('click', () => el.modalAddPl.classList.remove('open'));
el.addPlChoices.addEventListener('click', async (e) => {
  const pick = e.target.closest('[data-rpick-pl]');
  if (!pick || !rState.pendingTrackId) return;
  try {
    await api(`/api/playlists/${encodeURIComponent(pick.dataset.rpickPl)}/items`, {
      method: 'POST',
      body: JSON.stringify({ trackId: rState.pendingTrackId }),
    });
    el.modalAddPl.classList.remove('open');
    toast('Added to playlist', 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

el.addPlCreate.addEventListener('click', async () => {
  const name = el.addPlNew.value.trim();
  if (!name || !rState.pendingTrackId) return;
  try {
    await api('/api/playlists', {
      method: 'POST',
      body: JSON.stringify({ name, items: [{ trackId: rState.pendingTrackId }] }),
    });
    el.modalAddPl.classList.remove('open');
    toast(`Created "${name}" & added song`, 'accent');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// PIN modal
el.btnUnlockPin.addEventListener('click', openPinModal);
el.btnPinClose.addEventListener('click', () => el.modalPin.classList.remove('open'));
el.btnPinCancel.addEventListener('click', () => el.modalPin.classList.remove('open'));
el.btnPinSubmit.addEventListener('click', async () => {
  const pin = el.pinInput.value.trim();
  try {
    const res = await fetch('/api/remote/verify-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
      return toast(data.error || 'Too many wrong attempts — wait 30s', 'error');
    }
    if (!res.ok) {
      const rem = typeof data.remainingAttempts === 'number' ? ` (${data.remainingAttempts} left)` : '';
      return toast(`Incorrect PIN${rem}`, 'error');
    }
    rState.pin = pin;
    sessionStorage.setItem('stagebox_remote_pin', pin);
    el.modalPin.classList.remove('open');
    el.btnUnlockPin.style.display = 'none';
    toast('Remote controls unlocked!', 'accent');
  } catch {
    toast('Could not verify PIN', 'error');
  }
});

// === BOOT & REAL-TIME SSE ===
applyViewOnlyChrome();
switchTab(rState.activeTab);

async function boot() {
  try {
    const data = await fetch('/api/state').then((r) => r.json());
    applyState(data);
    if (data.downloads) renderRemoteDownloads(data.downloads);
  } catch {
    toast('Connecting to StageBox host…');
  }

  const es = new EventSource('/api/events?role=remote');
  es.onopen = () => {
    el.connPill.classList.remove('offline');
    el.connPill.innerHTML = `<i class="status-dot"></i>Live`;
  };
  es.onerror = () => {
    el.connPill.classList.add('offline');
    el.connPill.textContent = 'Reconnecting…';
  };
  es.addEventListener('state', (ev) => {
    try {
      applyState(JSON.parse(ev.data));
    } catch {
      // ignore
    }
  });
  es.addEventListener('downloads', (ev) => {
    try {
      renderRemoteDownloads(JSON.parse(ev.data));
    } catch {
      // ignore
    }
  });
  es.addEventListener('playback', (ev) => {
    try {
      rState.playback = { ...rState.playback, ...JSON.parse(ev.data) };
      renderPlayback();
    } catch {
      // ignore
    }
  });
}

boot();
