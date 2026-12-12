import { KaraokeAudioEngine } from './audio-engine.js';
import { BackgroundMusicEngine } from './bg-music.js';
import { applyFairPlayRotation } from './rotation.js';
import { showConfirmDialog, showPromptDialog } from './dialogs.js';
import { MicScoreTracker, estimatePitchHz } from './scoring.js';
import {
  formatLrcTimestamp,
  getActiveLyricIndex,
  parseLyricsAuto,
} from './lyrics.js';
import { StageVisualizer } from './visualizer.js';
import { YoutubeStagePlayer } from './youtube-player.js';
import { reviewCollectionVideos } from './collection-review.js';
import {
  escapeHtml,
  extractClientMp3Meta,
  formatTime,
  formatTotalDuration,
  getBaseName,
  getExtension,
  getMediaTypeFromExt,
  isLyricFileName,
  isMediaFileName,
  makeId,
  parseFilenameClient,
} from './utils.js';

// === APPLICATION STATE ===
const state = {
  platform: 'darwin',
  nativePicker: false,
  folders: [],
  defaultFolder: { path: '', name: 'StageBox Karaoke' },
  downloads: [],
  downloadBatches: [],
  youtubeBrowserAuth: '',
  youtubeSignedIn: false,
  youtubeCollection: null,
  youtubeCollectionPage: 1,
  youtubeSelectedIds: new Set(),
  youtubeCollectionRights: false,
  tracks: new Map(), // id -> track (both disk-linked and session blob files)
  queue: [], // [{ queueId, trackId, singer, addedAt }]
  requests: [], // [{ requestId, trackId, singer, requestedAt }]
  playlists: [], // [{ id, name, items: [{ itemId, trackId, singer }] }]
  trackAudioPrefs: {}, // { [trackId]: { semitones, tempo, vocalCut } }
  activePlaylistId: null,
  pendingAddTrackId: null, // for "Add to Playlist" modal
  history: [],
  presence: { hosts: 1, tvs: 0, remotes: 0 },
  settings: {
    countdownSeconds: 7,
    autoAdvance: true,
    loopQueue: false,
    volume: 0.9,
    tvSpoilerFree: true,
    tvShowNowPlaying: true,
    tvShowRotationBoard: true,
    tvShowJoinQr: true,
    tvShowReactions: true,
    autoLyricsLookup: true,
    funScoringEnabled: true,
    partyTitle: '',
    remotePin: '',
    hasPin: false,
    allowRemoteDownloads: true,
    allowGuestRequests: true,
    allowGuestYoutubeRequests: true,
    audioOutputDeviceId: '',
    volumeNormalization: true,
    fairPlayRotation: false,
    bgMusicEnabled: false,
    bgMusicOnlyBetweenSongs: true,
    bgMusicSource: 'lounge',
    bgMusicVolume: 0.25,
    bgMusicTracks: [],
    bgMusicOrder: 'sequential',
    bgMusicBreakSeconds: 7,
  },
  // Current playback
  current: null, // { queueId, trackId, singer }
  currentLyrics: { isTimed: false, format: null, lines: [], raw: '' },
  activeLyricIndex: -1,
  sessionLyrics: new Map(),
  // Filters & Browser Deck
  activeTab: 'library',
  searchQuery: '',
  formatFilter: 'all',
  librarySort: 'az',
  folderFilter: '',
  activeTagFilter: '',
  selectedTrackId: null,
  libraryRenderLimit: 120,
  homeSearchQuery: '',
  homeSort: 'recent',
  homeShowAll: false,
  // YouTube Live Streaming & Private Preview
  youtubeMode: 'embed', // 'embed' | 'proxy'
  dockYtResults: [],
  modalYtResults: [],
  previewTarget: null,
  previewMuted: true,
  // Countdown & Score Card state
  countdown: null,
  scoreCard: null,
  scoreCardTimer: null,
  tvAnnouncement: null,
  tvQrOverlay: null,
  // Folder browser state
  browsePath: '',
  browseParent: null,
};

// === DOM REFERENCES ===
const el = {
  deckRow: document.getElementById('deck-row'),
  workspaceSplitter: document.getElementById('workspace-splitter'),
  mediaPlayer: document.getElementById('media-player'),
  mediaPreloader: document.getElementById('media-preloader'),
  ytStageWrap: document.getElementById('yt-stage-wrap'),
  ytStageMount: document.getElementById('yt-stage-mount'),
  ytStageModeLabel: document.getElementById('yt-stage-mode-label'),
  btnYtSwitchProxy: document.getElementById('btn-yt-switch-proxy'),
  stageFrame: document.getElementById('stage-frame'),
  audioStage: document.getElementById('audio-stage'),
  stageEmpty: document.getElementById('stage-empty'),
  stageVisualizer: document.getElementById('stage-visualizer'),
  audioTrackHero: document.getElementById('audio-track-hero'),
  coverDisc: document.getElementById('cover-disc'),
  stageTitle: document.getElementById('stage-title'),
  stageArtist: document.getElementById('stage-artist'),
  lyricsStage: document.getElementById('lyrics-stage'),
  btnStageAddLyrics: document.getElementById('btn-stage-add-lyrics'),
  videoLyricsOverlay: document.getElementById('video-lyrics-overlay'),

  hudNow: document.getElementById('hud-now'),
  hudFormat: document.getElementById('hud-format'),
  hudTrackLabel: document.getElementById('hud-track-label'),
  hudSinger: document.getElementById('hud-singer'),
  hudUpnext: document.getElementById('hud-upnext'),
  hudNextLabel: document.getElementById('hud-next-label'),

  countdownOverlay: document.getElementById('countdown-overlay'),
  countdownArc: document.getElementById('countdown-arc'),
  countdownNumber: document.getElementById('countdown-number'),
  countdownTitle: document.getElementById('countdown-title'),
  countdownArtist: document.getElementById('countdown-artist'),
  countdownSinger: document.getElementById('countdown-singer'),
  btnCountdownNow: document.getElementById('btn-countdown-now'),
  btnCountdownPause: document.getElementById('btn-countdown-pause'),
  btnCountdownSkip: document.getElementById('btn-countdown-skip'),
  stageReactionsLayer: document.getElementById('stage-reactions-layer'),
  stageScoreCard: document.getElementById('stage-score-card'),
  stageScoreStars: document.getElementById('stage-score-stars'),
  stageScoreNum: document.getElementById('stage-score-num'),
  stageScoreTitle: document.getElementById('stage-score-title'),
  stageScoreSub: document.getElementById('stage-score-sub'),

  seekSlider: document.getElementById('seek-slider'),
  timeCurrent: document.getElementById('time-current'),
  timeDuration: document.getElementById('time-duration'),
  miniFormat: document.getElementById('mini-format'),
  miniTitle: document.getElementById('mini-title'),
  miniArtist: document.getElementById('mini-artist'),

  btnPlay: document.getElementById('btn-play'),
  iconPlay: document.getElementById('icon-play'),
  iconPause: document.getElementById('icon-pause'),
  btnRestart: document.getElementById('btn-restart'),
  btnNext: document.getElementById('btn-next'),
  btnMute: document.getElementById('btn-mute'),
  iconVolOn: document.getElementById('icon-vol-on'),
  iconVolOff: document.getElementById('icon-vol-off'),
  volumeSlider: document.getElementById('volume-slider'),
  btnFullscreen: document.getElementById('btn-fullscreen'),

  vocalCutSlider: document.getElementById('vocal-cut-slider'),
  vocalCutVal: document.getElementById('vocal-cut-val'),
  btnKeyDown: document.getElementById('btn-key-down'),
  btnKeyUp: document.getElementById('btn-key-up'),
  keyVal: document.getElementById('key-val'),
  btnTempoDown: document.getElementById('btn-tempo-down'),
  btnTempoUp: document.getElementById('btn-tempo-up'),
  tempoVal: document.getElementById('tempo-val'),
  btnBgMusic: document.getElementById('btn-bg-music'),
  btnBgStop: document.getElementById('btn-bg-stop'),
  btnMic: document.getElementById('btn-mic'),
  btnLyrics: document.getElementById('btn-lyrics'),

  btnImportFiles: document.getElementById('btn-import-files'),
  btnYoutube: document.getElementById('btn-youtube'),
  badgeDownloads: document.getElementById('badge-downloads'),
  btnLinkFolder: document.getElementById('btn-link-folder'),
  btnEmptyImport: document.getElementById('btn-empty-import'),
  btnEmptyFolder: document.getElementById('btn-empty-folder'),
  btnEmptyTv: document.getElementById('btn-empty-tv'),
  homeFolderName: document.getElementById('home-folder-name'),
  btnHomeOpenFolder: document.getElementById('btn-home-open-folder'),
  homeYtUrl: document.getElementById('home-yt-url'),
  homeYtFormat: document.getElementById('home-yt-format'),
  homeYtAutoqueue: document.getElementById('home-yt-autoqueue'),
  btnHomeYtStream: document.getElementById('btn-home-yt-stream'),
  btnHomeYtDownload: document.getElementById('btn-home-yt-download'),
  homeDownloadsStrip: document.getElementById('home-downloads-strip'),
  homeShelfTitle: document.getElementById('home-shelf-title'),
  homeSearch: document.getElementById('home-search'),
  homeSort: document.getElementById('home-sort'),
  btnHomeShowAll: document.getElementById('btn-home-show-all'),
  homeSongShelf: document.getElementById('home-song-shelf'),
  btnTvMode: document.getElementById('btn-tv-mode'),
  tvLiveDot: document.getElementById('tv-live-dot'),
  btnDevices: document.getElementById('btn-devices'),
  badgeRemotes: document.getElementById('badge-remotes'),
  btnSettings: document.getElementById('btn-settings'),
  btnShortcuts: document.getElementById('btn-shortcuts'),
  hiddenFileInput: document.getElementById('hidden-file-input'),
  hiddenLyricInput: document.getElementById('hidden-lyric-input'),
  hiddenBgFileInput: document.getElementById('hidden-bg-file-input'),
  hiddenBackupInput: document.getElementById('hidden-backup-input'),
  hiddenCookiesInput: document.getElementById('hidden-cookies-input'),

  drawerPanel: document.getElementById('drawer-panel'),
  badgeQueue: document.getElementById('badge-queue'),
  badgePlaylists: document.getElementById('badge-playlists'),
  badgeLibrary: document.getElementById('badge-library'),
  badgeFavorites: document.getElementById('badge-favorites'),
  badgeVideo: document.getElementById('badge-video'),
  badgeAudio: document.getElementById('badge-audio'),
  badgeHistory: document.getElementById('badge-history'),
  sidebarPlaylistsList: document.getElementById('sidebar-playlists-list'),
  btnSidebarLinkFolder: document.getElementById('btn-sidebar-link-folder'),
  defaultSingerInput: document.getElementById('default-singer-input'),
  btnSpoilerFree: document.getElementById('btn-spoiler-free'),
  countdownSelect: document.getElementById('countdown-select'),
  btnFairPlay: document.getElementById('btn-fair-play'),
  btnLoopQueue: document.getElementById('btn-loop-queue'),
  btnRotateQueue: document.getElementById('btn-rotate-queue'),
  btnPasteQueue: document.getElementById('btn-paste-queue'),
  btnSaveQueuePlaylist: document.getElementById('btn-save-queue-playlist'),
  btnShuffleQueue: document.getElementById('btn-shuffle-queue'),
  btnClearQueue: document.getElementById('btn-clear-queue'),

  queueNowCard: document.getElementById('queue-now-card'),
  queueEqBars: document.getElementById('queue-eq-bars'),
  queueNowTitle: document.getElementById('queue-now-title'),
  queueNowFormat: document.getElementById('queue-now-format'),
  queueNowArtist: document.getElementById('queue-now-artist'),
  queueNowSinger: document.getElementById('queue-now-singer'),
  queueTotalTime: document.getElementById('queue-total-time'),
  requestsBox: document.getElementById('requests-box'),
  requestsTitle: document.getElementById('requests-title'),
  requestsList: document.getElementById('requests-list'),
  queueList: document.getElementById('queue-list'),

  // Playlists Pane
  playlistsOverview: document.getElementById('playlists-overview'),
  playlistDetail: document.getElementById('playlist-detail'),
  newPlaylistName: document.getElementById('new-playlist-name'),
  btnCreatePlaylist: document.getElementById('btn-create-playlist'),
  playlistsList: document.getElementById('playlists-list'),
  btnPlBack: document.getElementById('btn-pl-back'),
  btnPlRename: document.getElementById('btn-pl-rename'),
  btnPlDelete: document.getElementById('btn-pl-delete'),
  plDetailTitle: document.getElementById('pl-detail-title'),
  btnPlQueueAppend: document.getElementById('btn-pl-queue-append'),
  btnPlQueueReplace: document.getElementById('btn-pl-queue-replace'),
  plAddTrackSelect: document.getElementById('pl-add-track-select'),
  btnPlAddSelected: document.getElementById('btn-pl-add-selected'),
  btnPastePlaylist: document.getElementById('btn-paste-playlist'),
  plDetailMeta: document.getElementById('pl-detail-meta'),
  plItemsList: document.getElementById('pl-items-list'),

  librarySearch: document.getElementById('library-search'),
  btnClearLibSearch: document.getElementById('btn-clear-lib-search'),
  librarySort: document.getElementById('library-sort'),
  libraryCountStatus: document.getElementById('library-count-status'),
  selectedTrackBar: document.getElementById('selected-track-bar'),
  selectedTrackTitle: document.getElementById('selected-track-title'),
  selectedTrackArtist: document.getElementById('selected-track-artist'),
  btnSelPreview: document.getElementById('btn-sel-preview'),
  btnSelPlay: document.getElementById('btn-sel-play'),
  btnSelNext: document.getElementById('btn-sel-next'),
  btnSelQueue: document.getElementById('btn-sel-queue'),
  btnSelPlaylist: document.getElementById('btn-sel-playlist'),
  btnSelEdit: document.getElementById('btn-sel-edit'),
  dockYtSearchInput: document.getElementById('dock-yt-search-input'),
  btnDockYtSearch: document.getElementById('btn-dock-yt-search'),
  btnDockYtStreamUrl: document.getElementById('btn-dock-yt-stream-url'),
  btnDockYtOpenModal: document.getElementById('btn-dock-yt-open-modal'),
  dockYtResults: document.getElementById('dock-yt-results'),
  btnRescanFolders: document.getElementById('btn-rescan-folders'),
  btnQueueAll: document.getElementById('btn-queue-all'),
  foldersBar: document.getElementById('folders-bar'),
  tagFilterBar: document.getElementById('tag-filter-bar'),
  libraryList: document.getElementById('library-list'),
  historyList: document.getElementById('history-list'),

  // Private Video Preview Modal
  modalPreview: document.getElementById('modal-preview'),
  previewFormat: document.getElementById('preview-format'),
  previewTitle: document.getElementById('preview-title'),
  previewArtist: document.getElementById('preview-artist'),
  previewVideo: document.getElementById('preview-video'),
  previewIframe: document.getElementById('preview-iframe'),
  previewAudioPlaceholder: document.getElementById('preview-audio-placeholder'),
  previewAudioTitle: document.getElementById('preview-audio-title'),
  previewControlsBar: document.getElementById('preview-controls-bar'),
  btnPreviewMute: document.getElementById('btn-preview-mute'),
  previewActionsLocal: document.getElementById('preview-actions-local'),
  previewActionsYoutube: document.getElementById('preview-actions-youtube'),
  btnPreviewPlayStage: document.getElementById('btn-preview-play-stage'),
  btnPreviewQueue: document.getElementById('btn-preview-queue'),
  btnPreviewNext: document.getElementById('btn-preview-next'),
  btnPreviewPlaylist: document.getElementById('btn-preview-playlist'),
  btnPreviewYtStream: document.getElementById('btn-preview-yt-stream'),
  btnPreviewYtQueue: document.getElementById('btn-preview-yt-queue'),
  btnPreviewYtDlMp4: document.getElementById('btn-preview-yt-dl-mp4'),
  btnPreviewYtDlMp3: document.getElementById('btn-preview-yt-dl-mp3'),

  dropOverlay: document.getElementById('drop-overlay'),
  dropOverlayTitle: document.getElementById('drop-overlay-title'),
  dropOverlayDesc: document.getElementById('drop-overlay-desc'),
  toastStack: document.getElementById('toast-stack'),

  // Folder Modal
  modalFolder: document.getElementById('modal-folder'),
  quickLocations: document.getElementById('quick-locations'),
  btnFolderUp: document.getElementById('btn-folder-up'),
  folderCurrentPath: document.getElementById('folder-current-path'),
  folderMediaCount: document.getElementById('folder-media-count'),
  folderBrowserList: document.getElementById('folder-browser-list'),
  btnNativeMacFiles: document.getElementById('btn-native-mac-files'),
  btnConfirmLinkFolder: document.getElementById('btn-confirm-link-folder'),

  // Devices & HDMI TV Modal
  modalDevices: document.getElementById('modal-devices'),
  btnModalOpenTv: document.getElementById('btn-modal-open-tv'),
  btnOpenDisplaySettings: document.getElementById('btn-open-display-settings'),
  tvDisplayBanner: document.getElementById('tv-display-banner'),
  chkTvSpoilerFree: document.getElementById('chk-tv-spoiler-free'),
  chkTvNowPlaying: document.getElementById('chk-tv-now-playing'),
  chkTvRotationBoard: document.getElementById('chk-tv-rotation-board'),
  chkTvJoinQr: document.getElementById('chk-tv-join-qr'),
  partyTitleInput: document.getElementById('party-title-input'),
  btnSavePartyTitle: document.getElementById('btn-save-party-title'),
  audioOutputSelect: document.getElementById('audio-output-select'),
  btnRefreshAudioOutputs: document.getElementById('btn-refresh-audio-outputs'),
  chkVolNorm: document.getElementById('chk-vol-norm'),
  btnNormalizeAll: document.getElementById('btn-normalize-all'),
  chkRemoteDownloads: document.getElementById('chk-remote-downloads'),
  chkGuestRequests: document.getElementById('chk-guest-requests'),
  chkGuestYoutubeRequests: document.getElementById('chk-guest-youtube-requests'),
  devicesPresencePill: document.getElementById('devices-presence-pill'),
  remoteQrBox: document.getElementById('remote-qr-box'),
  remoteUrlInput: document.getElementById('remote-url-input'),
  viewUrlInput: document.getElementById('view-url-input'),
  btnCopyRemote: document.getElementById('btn-copy-remote'),
  btnOpenRemote: document.getElementById('btn-open-remote'),
  btnCopyView: document.getElementById('btn-copy-view'),
  remotePinInput: document.getElementById('remote-pin-input'),
  btnSavePin: document.getElementById('btn-save-pin'),
  btnClearPin: document.getElementById('btn-clear-pin'),

  // Add to Playlist Modal
  modalAddToPlaylist: document.getElementById('modal-add-to-playlist'),
  addPlModalTitle: document.getElementById('add-pl-modal-title'),
  addPlChoices: document.getElementById('add-pl-choices'),
  addPlNewName: document.getElementById('add-pl-new-name'),
  btnAddPlCreate: document.getElementById('btn-add-pl-create'),

  // Lyrics Modal
  modalLyrics: document.getElementById('modal-lyrics'),
  lyricsModalTitle: document.getElementById('lyrics-modal-title'),
  lyricsEditorTextarea: document.getElementById('lyrics-editor-textarea'),
  btnAutoFindLyrics: document.getElementById('btn-auto-find-lyrics'),
  btnLoadLyricFile: document.getElementById('btn-load-lyric-file'),
  btnStampLine: document.getElementById('btn-stamp-line'),
  btnClearLyrics: document.getElementById('btn-clear-lyrics'),
  btnSaveLyrics: document.getElementById('btn-save-lyrics'),

  modalShortcuts: document.getElementById('modal-shortcuts'),

  // Background / Intermission Music Modal
  modalBgMusic: document.getElementById('modal-bg-music'),
  chkBgEnabled: document.getElementById('chk-bg-enabled'),
  chkBgOnlyBetween: document.getElementById('chk-bg-only-between'),
  bgBreakSelect: document.getElementById('bg-break-select'),
  btnBgOrderSeq: document.getElementById('btn-bg-order-seq'),
  btnBgOrderShuffle: document.getElementById('btn-bg-order-shuffle'),
  bgBreakHint: document.getElementById('bg-break-hint'),
  bgOrderHint: document.getElementById('bg-order-hint'),
  bgSourceSelect: document.getElementById('bg-source-select'),
  bgVolSlider: document.getElementById('bg-vol-slider'),
  bgVolVal: document.getElementById('bg-vol-val'),
  bgStatusPill: document.getElementById('bg-status-pill'),
  btnBgModalStop: document.getElementById('btn-bg-modal-stop'),
  btnBgSkip: document.getElementById('btn-bg-skip'),
  btnBgClear: document.getElementById('btn-bg-clear'),
  bgAddTrackSelect: document.getElementById('bg-add-track-select'),
  btnBgAddSelected: document.getElementById('btn-bg-add-selected'),
  btnBgBrowseFiles: document.getElementById('btn-bg-browse-files'),
  bgTracksList: document.getElementById('bg-tracks-list'),

  // YouTube Search & Downloader Modal
  modalYoutube: document.getElementById('modal-youtube'),
  ytSearchInput: document.getElementById('yt-search-input'),
  btnYtSearch: document.getElementById('btn-yt-search'),
  ytSearchResults: document.getElementById('yt-search-results'),
  ytModalUrl: document.getElementById('yt-modal-url'),
  ytModalFormat: document.getElementById('yt-modal-format'),
  ytModalQuality: document.getElementById('yt-modal-quality'),
  ytModalAutoqueue: document.getElementById('yt-modal-autoqueue'),
  btnYtModalStream: document.getElementById('btn-yt-modal-stream'),
  btnYtModalGo: document.getElementById('btn-yt-modal-go'),
  ytSavePath: document.getElementById('yt-save-path'),
  btnYtOpenFolder: document.getElementById('btn-yt-open-folder'),
  ytJobsList: document.getElementById('yt-jobs-list'),
  ytBrowserAuth: document.getElementById('yt-browser-auth'),
  ytAuthStatusPill: document.getElementById('yt-auth-status-pill'),
  btnYtSignIn: document.getElementById('btn-yt-signin'),
  btnYtSignOut: document.getElementById('btn-yt-signout'),
  btnYtImportCookies: document.getElementById('btn-yt-import-cookies'),
  btnYtUpdateEngine: document.getElementById('btn-yt-update-engine'),
  btnYtClearResults: document.getElementById('btn-yt-clear-results'),
  ytCollectionUrl: document.getElementById('yt-collection-url'),
  btnYtCollectionPreview: document.getElementById('btn-yt-collection-preview'),
  ytCollectionPreview: document.getElementById('yt-collection-preview'),
  ytCollectionQuality: document.getElementById('yt-collection-quality'),
  ytCollectionParallel: document.getElementById('yt-collection-parallel'),
  ytBatchesList: document.getElementById('yt-batches-list'),

  // Unified Settings Modal
  modalSettings: document.getElementById('modal-settings'),
  setBreakSelect: document.getElementById('set-break-select'),
  setFairPlay: document.getElementById('set-fair-play'),
  setLoopQueue: document.getElementById('set-loop-queue'),
  setVolNorm: document.getElementById('set-vol-norm'),
  setMediaKeys: document.getElementById('set-media-keys'),
  setAutoLyrics: document.getElementById('set-auto-lyrics'),
  setFunScoring: document.getElementById('set-fun-scoring'),
  btnSetOpenAudio: document.getElementById('btn-set-open-audio'),
  setTvSpoiler: document.getElementById('set-tv-spoiler'),
  setTvNow: document.getElementById('set-tv-now'),
  setTvRotationBoard: document.getElementById('set-tv-rotation-board'),
  setTvQr: document.getElementById('set-tv-qr'),
  setTvReactions: document.getElementById('set-tv-reactions'),
  setAutoTv: document.getElementById('set-auto-tv'),
  btnSetOpenTv: document.getElementById('btn-set-open-tv'),
  btnSetDisplaySettings: document.getElementById('btn-set-display-settings'),
  setBgEnabled: document.getElementById('set-bg-enabled'),
  setBgOnlyBetween: document.getElementById('set-bg-only-between'),
  btnSetOpenBg: document.getElementById('btn-set-open-bg'),
  setRemoteDl: document.getElementById('set-remote-dl'),
  setGuestReq: document.getElementById('set-guest-req'),
  btnExportBackup: document.getElementById('btn-export-backup'),
  btnImportBackup: document.getElementById('btn-import-backup'),
  btnCopyDiagnostics: document.getElementById('btn-copy-diagnostics'),
};

const audioEngine = new KaraokeAudioEngine(el.mediaPlayer);
const visualizer = new StageVisualizer(el.stageVisualizer, audioEngine);
const micScoreTracker = new MicScoreTracker();

const ytStagePlayer = new YoutubeStagePlayer(el.ytStageMount, {
  muted: false,
  hideControls: false,
  onStateChange: (code, playing) => {
    if (!isYoutubeEmbedActive()) return;
    if (playing) {
      bgMusic.syncWithKaraokeState({ karaokePlaying: true, currentTrackId: state.current?.trackId });
    } else if (code === 2) {
      bgMusic.syncWithKaraokeState({ karaokePlaying: false, currentTrackId: state.current?.trackId });
    }
    updatePlayButtons();
    broadcastTvState(true);
  },
  onTimeUpdate: (cur, dur) => {
    if (!isYoutubeEmbedActive()) return;
    el.timeCurrent.textContent = formatTime(cur);
    if (Number.isFinite(dur) && dur > 0) {
      el.timeDuration.textContent = formatTime(dur);
      const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
      if (curTrack && !curTrack.duration) {
        curTrack.duration = dur;
      }
      if (!isSeeking) {
        const pct = (cur / dur) * 100;
        el.seekSlider.value = String(Math.round((cur / dur) * 1000));
        el.seekSlider.style.setProperty('--seek-pct', `${pct}%`);
      }
    }
    updateLyricsDisplay();
    broadcastTvState(false);
  },
  onEnded: () => {
    if (!isYoutubeEmbedActive()) return;
    handleTrackEnded();
  },
  onError: (code) => {
    if (!isYoutubeEmbedActive()) return;
    const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
    if (curTrack?.isYoutubeStream && (code === 101 || code === 150 || code === 153)) {
      toast('YouTube embed restricted for this video — switching to direct proxy stream…', 'accent');
      switchYoutubeToProxy();
    } else {
      toast(`YouTube player error (${code}). Try clicking "Use Proxy Stream" or pick another result.`, 'error');
    }
  },
});

function isYoutubeEmbedActive() {
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  return Boolean(curTrack?.isYoutubeStream && curTrack?.youtubeId && state.youtubeMode !== 'proxy');
}

function isStagePlaying() {
  if (!state.current) return false;
  if (isYoutubeEmbedActive()) return Boolean(ytStagePlayer.playing && !ytStagePlayer.ended);
  return !el.mediaPlayer.paused && !el.mediaPlayer.ended;
}

function getStageCurrentTime() {
  if (isYoutubeEmbedActive()) return ytStagePlayer.currentTime || 0;
  return el.mediaPlayer.currentTime || 0;
}

function getStageDuration() {
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  if (isYoutubeEmbedActive()) return ytStagePlayer.duration || curTrack?.duration || 0;
  return el.mediaPlayer.duration || curTrack?.duration || 0;
}

async function switchYoutubeToProxy() {
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  if (!curTrack?.isYoutubeStream || !curTrack.youtubeId) return;
  const resumeAt = ytStagePlayer.currentTime || 0;
  state.youtubeMode = 'proxy';
  ytStagePlayer.unload();
  el.ytStageWrap.classList.add('is-hidden');
  el.mediaPlayer.classList.remove('is-hidden');
  el.mediaPlayer.src = `/api/youtube/stream/${encodeURIComponent(curTrack.youtubeId)}`;
  el.mediaPlayer.load();
  if (resumeAt > 1) {
    el.mediaPlayer.addEventListener(
      'loadedmetadata',
      () => {
        try {
          el.mediaPlayer.currentTime = resumeAt;
        } catch {
          // ignore
        }
      },
      { once: true }
    );
  }
  await audioEngine.ensureRunning();
  el.mediaPlayer.play().catch(() => {
    toast('Direct proxy stream unavailable (YouTube may be rate-limiting). Try another video.', 'error');
  });
  broadcastTvState(true);
}

// Sample Live Mic every 250ms while a karaoke song is playing for Fun Mic Scoring
setInterval(() => {
  if (
    state.settings.funScoringEnabled === false ||
    !audioEngine.micActive ||
    !state.current ||
    !isStagePlaying()
  ) {
    return;
  }
  const sample = audioEngine.sampleMicAudio();
  if (!sample) return;
  const pitchHz = sample.rms >= 0.018 ? estimatePitchHz(sample.buffer, sample.sampleRate) : null;
  micScoreTracker.addSample({ rms: sample.rms, pitchHz });
}, 250);

function spawnStageReaction(rx) {
  if (!el.stageReactionsLayer || state.settings.tvShowReactions === false || !rx?.emoji) return;
  const node = document.createElement('div');
  node.className = 'floating-reaction';
  node.style.left = `${12 + Math.random() * 76}%`;
  node.style.setProperty('--sway-a', `${Math.round((Math.random() - 0.5) * 36)}px`);
  node.style.setProperty('--sway-b', `${Math.round((Math.random() - 0.5) * 36)}px`);
  node.innerHTML =
    `<span class="floating-reaction-emoji">${escapeHtml(rx.emoji)}</span>` +
    (rx.sender ? `<span class="floating-reaction-sender">${escapeHtml(rx.sender)}</span>` : '');
  el.stageReactionsLayer.appendChild(node);
  setTimeout(() => node.remove(), 3200);
}

function showScoreCard(card, durationMs = 4500) {
  clearTimeout(state.scoreCardTimer);
  state.scoreCard = card || null;
  if (card && el.stageScoreCard) {
    el.stageScoreStars.textContent = '⭐'.repeat(card.stars || 4);
    el.stageScoreNum.textContent = String(card.score);
    el.stageScoreTitle.textContent = `${card.emoji || '🎤'} ${card.title || 'Great Performance!'}`;
    el.stageScoreSub.textContent = card.singer
      ? `${card.singer} — ${card.trackTitle || ''}`
      : card.trackTitle || '';
    el.stageScoreCard.classList.remove('is-hidden');
    state.scoreCardTimer = setTimeout(() => {
      state.scoreCard = null;
      el.stageScoreCard?.classList.add('is-hidden');
      broadcastTvState(true);
    }, durationMs);
  } else {
    el.stageScoreCard?.classList.add('is-hidden');
  }
  broadcastTvState(true);
}
let lastBgActiveRenderId = null;
const bgMusic = new BackgroundMusicEngine({
  onStatusChange: (status) => {
    renderBgMusicStatus(status);
    const activeId = status.active ? status.trackId : null;
    if (activeId !== lastBgActiveRenderId) {
      lastBgActiveRenderId = activeId;
      updateBgTrackPlayingHighlight(activeId);
    }
    broadcastTvState(false);
  },
});

function updateBgTrackPlayingHighlight(activeId) {
  if (!el.bgTracksList) return;
  el.bgTracksList.querySelectorAll('.bg-track-row[data-bg-tid]').forEach((row) => {
    const isPlaying = Boolean(activeId && row.dataset.bgTid === activeId);
    row.classList.toggle('playing', isPlaying);
    const badge = row.querySelector('.bg-playing-tag');
    if (badge) badge.style.display = isPlaying ? 'inline' : 'none';
  });
}

bgMusic.setTrackProvider((source) => {
  if (source === 'custom') {
    const ids = Array.isArray(state.settings.bgMusicTracks) ? state.settings.bgMusicTracks : [];
    return ids
      .map((id) => state.tracks.get(id))
      .filter(Boolean)
      .map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        format: t.format,
        streamUrl: getTrackStreamUrl(t),
      }));
  }
  if (source === 'library') {
    return [...state.tracks.values()]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        format: t.format,
        streamUrl: getTrackStreamUrl(t),
      }));
  }
  if (source.startsWith('playlist:')) {
    const pid = source.slice('playlist:'.length);
    const pl = state.playlists.find((p) => p.id === pid);
    if (!pl) return [];
    return pl.items
      .map((it) => state.tracks.get(it.trackId))
      .filter(Boolean)
      .map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        format: t.format,
        streamUrl: getTrackStreamUrl(t),
      }));
  }
  return [];
});

function renderBgMusicStatus(status = bgMusic.getStatus()) {
  if (!el.btnBgMusic) return;
  const breakSec = Number(state.settings.bgMusicBreakSeconds ?? 7);
  const orderLabel = status.order === 'shuffle' ? 'Shuffle' : 'In Line';
  el.btnBgMusic.classList.toggle('btn-active', Boolean(status.enabled));
  if (el.btnBgStop) el.btnBgStop.style.display = status.active ? 'inline-flex' : 'none';
  if (el.btnBgModalStop) el.btnBgModalStop.style.display = status.active ? 'inline-flex' : 'none';

  if (status.active) {
    el.btnBgMusic.textContent = '♫ BG Live';
    el.bgStatusPill.textContent = `Playing: ${status.trackTitle || 'Lounge Chill'} • ${orderLabel}`;
  } else if (status.enabled) {
    el.btnBgMusic.textContent = `♫ BG (${breakSec}s)`;
    el.bgStatusPill.textContent = status.onlyBetweenSongs
      ? `Ready • Plays ${breakSec}s between queued songs only (${orderLabel})`
      : `Ready • Plays during ${breakSec}s breaks & idle (${orderLabel})`;
  } else {
    el.btnBgMusic.textContent = '♫ BG Music';
    el.bgStatusPill.textContent = 'Off';
  }
}

function renderBgTracksList() {
  if (!el.bgTracksList) return;
  const ids = (Array.isArray(state.settings.bgMusicTracks) ? state.settings.bgMusicTracks : []).filter((id) =>
    state.tracks.has(id)
  );
  const activeId = bgMusic.getStatus().active ? bgMusic.getStatus().trackId : null;

  // Populate MP3 & MP4 dropdown picker
  if (el.bgAddTrackSelect) {
    const allTracks = [...state.tracks.values()].sort((a, b) => a.title.localeCompare(b.title));
    el.bgAddTrackSelect.innerHTML =
      `<option value="">+ Pick an MP3 or MP4 from Library…</option>` +
      allTracks
        .map((t) => {
          const inList = ids.includes(t.id) ? ' ✓' : '';
          return `<option value="${escapeHtml(t.id)}">[${escapeHtml(t.format)}] ${escapeHtml(t.title)} — ${escapeHtml(t.artist)}${inList}</option>`;
        })
        .join('');
  }

  if (el.btnBgClear) {
    el.btnBgClear.disabled = ids.length === 0;
  }

  if (ids.length === 0) {
    el.bgTracksList.innerHTML = `
      <div style="padding: 14px; text-align: center; font-size: 12.5px; color: var(--text-muted)">
        No custom background songs yet. Pick any <strong>MP3 or MP4</strong> above, click <strong>+ Browse MP3/MP4</strong>, or tap <strong>♫</strong> on any Library song.
      </div>
    `;
    return;
  }

  el.bgTracksList.innerHTML = ids
    .map((id, idx) => {
      const t = state.tracks.get(id);
      if (!t) return '';
      const fmtClass = t.mediaType === 'video' ? 'mp4' : 'mp3';
      const isPlaying = activeId === id;
      return `
        <div class="bg-track-row ${isPlaying ? 'playing' : ''}" data-bg-tid="${escapeHtml(id)}">
          <span class="queue-pos">${String(idx + 1).padStart(2, '0')}</span>
          <div class="item-meta">
            <div class="item-title" title="${escapeHtml(t.title)}">
              ${escapeHtml(t.title)} <span class="bg-playing-tag" style="display:${isPlaying ? 'inline' : 'none'};color:#ff8aa8;font-size:10.5px;font-weight:800">&bull; PLAYING</span>
            </div>
            <div class="item-sub">
              <span class="format-pill ${fmtClass}">${escapeHtml(t.format)}</span>
              <span class="item-artist">${escapeHtml(t.artist)}</span>
            </div>
          </div>
          <div class="item-actions">
            <button class="btn btn-ghost btn-icon" data-bg-play="${escapeHtml(id)}" title="Preview / play this background song now">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
            </button>
            ${
              idx > 0
                ? `<button class="btn btn-ghost btn-icon" data-bg-up="${idx}" title="Move up">&uarr;</button>`
                : ''
            }
            ${
              idx < ids.length - 1
                ? `<button class="btn btn-ghost btn-icon" data-bg-down="${idx}" title="Move down">&darr;</button>`
                : ''
            }
            <button class="btn btn-ghost btn-icon" data-bg-remove="${escapeHtml(id)}" title="Remove from background music list">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');
}
const tvChannel = new BroadcastChannel('stagebox-karaoke');
let isSeeking = false;
let lastTvBroadcast = 0;
let lastServerStatusPush = 0;

// === TOAST HELPER (supports 5-second Undo action) ===
function toast(message, variantOrOpts = '') {
  const opts =
    typeof variantOrOpts === 'string'
      ? { variant: variantOrOpts }
      : variantOrOpts || {};
  const { variant = '', undo = null, undoLabel = 'Undo', duration = undo ? 5200 : 2800 } = opts;

  const node = document.createElement('div');
  node.className = `toast ${variant}`.trim();

  const textSpan = document.createElement('span');
  textSpan.textContent = message;
  node.appendChild(textSpan);

  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    node.style.opacity = '0';
    node.style.transition = 'opacity 0.22s ease';
    setTimeout(() => node.remove(), 230);
  };

  if (typeof undo === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-undo-btn';
    btn.textContent = undoLabel;
    btn.addEventListener('click', async () => {
      dismiss();
      try {
        await undo();
      } catch {
        // ignore
      }
    });
    node.appendChild(btn);
  }

  el.toastStack.appendChild(node);
  setTimeout(dismiss, duration);
}

// === API HELPERS ===
async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function getTrackStreamUrl(track) {
  if (!track) return '';
  if (track.isYoutubeStream && track.youtubeId) {
    return `/api/youtube/stream/${encodeURIComponent(track.youtubeId)}`;
  }
  if (track.isSession && track.blobUrl) return track.blobUrl;
  return `/api/media/${encodeURIComponent(track.id)}`;
}

function getTrackCoverUrl(track) {
  if (!track) return null;
  if (track.isYoutubeStream && track.thumbnail) return track.thumbnail;
  if (track.isSession) return track.coverUrl || null;
  if (track.hasCover) return `/api/cover/${encodeURIComponent(track.id)}`;
  return null;
}

function getTrackThumbHtml(track) {
  if (!track || track.isSession) return '';
  if (track.isYoutubeStream && track.thumbnail) {
    return `<img class="track-thumb" loading="lazy" src="${escapeHtml(track.thumbnail)}" onerror="this.style.display='none'" alt="" />`;
  }
  if (track.mediaType === 'video') {
    return `<img class="track-thumb" loading="lazy" src="/api/thumb/${encodeURIComponent(track.id)}" onerror="this.style.display='none'" alt="" />`;
  }
  if (track.hasCover) {
    return `<img class="track-thumb" loading="lazy" src="/api/cover/${encodeURIComponent(track.id)}" onerror="this.style.display='none'" alt="" />`;
  }
  return '';
}

// === PERSISTENCE ===
let queueSaveTimer = null;
function scheduleQueueSave() {
  clearTimeout(queueSaveTimer);
  queueSaveTimer = setTimeout(() => {
    const persistable = state.queue.filter((item) => {
      const t = state.tracks.get(item.trackId);
      return t && !t.isSession;
    });
    api('/api/queue', {
      method: 'PUT',
      body: JSON.stringify({ queue: persistable }),
    }).catch(() => {});
  }, 160);
}

function saveSettings(patch = null) {
  const payload = patch || state.settings;
  api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  }).catch(() => {});
}

// === TV SCREEN & REMOTE PLAYBACK SYNC ===
function buildPlaybackSnapshot() {
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  const nextItem = state.queue[0];
  const nextTrack = nextItem ? state.tracks.get(nextItem.trackId) : null;
  const upcomingSingers = state.queue
    .map((q) => String(q.singer || '').trim())
    .filter(Boolean)
    .slice(0, 4);
  const nextVideoStreamUrl =
    nextTrack && nextTrack.mediaType === 'video' && !nextTrack.isYoutubeStream && nextTrack.available !== false
      ? getTrackStreamUrl(nextTrack)
      : '';

  return {
    playing: isStagePlaying(),
    currentTime: getStageCurrentTime(),
    duration: getStageDuration(),
    playbackRate: isYoutubeEmbedActive() ? ytStagePlayer.playbackRate || 1 : el.mediaPlayer.playbackRate || 1,
    youtubeMode: state.youtubeMode,
    volume: audioEngine.volume,
    muted: audioEngine.muted,
    vocalCut: Math.round(audioEngine.vocalCut * 100),
    semitones: audioEngine.semitones,
    singer: state.current?.singer || '',
    tvSpoilerFree: state.settings.tvSpoilerFree !== false,
    tvShowNowPlaying: state.settings.tvShowNowPlaying !== false,
    tvShowRotationBoard: state.settings.tvShowRotationBoard !== false,
    tvShowJoinQr: state.settings.tvShowJoinQr !== false,
    tvShowReactions: state.settings.tvShowReactions !== false,
    partyTitle: state.settings.partyTitle || '',
    upcomingSingers,
    nextVideoStreamUrl,
    scoreCard: state.scoreCard || null,
    bgMusic: bgMusic.getStatus(),
    track: curTrack
      ? {
          id: curTrack.id,
          title: curTrack.title,
          artist: curTrack.artist,
          format: curTrack.format,
          mediaType: curTrack.mediaType,
          isSession: Boolean(curTrack.isSession),
          isYoutubeStream: Boolean(curTrack.isYoutubeStream),
          youtubeId: curTrack.youtubeId || null,
          streamUrl: getTrackStreamUrl(curTrack),
          coverUrl: getTrackCoverUrl(curTrack),
        }
      : null,
    lyricLines: state.currentLyrics.lines,
    activeLyricIndex: state.activeLyricIndex,
    upNext: nextTrack
      ? { title: nextTrack.title, singer: nextItem.singer || '' }
      : null,
    countdown: state.countdown
      ? {
          remaining: state.countdown.remaining,
          total: state.countdown.total,
          title: state.tracks.get(state.countdown.nextItem.trackId)?.title || '',
          artist: state.tracks.get(state.countdown.nextItem.trackId)?.artist || '',
          singer: state.countdown.nextItem.singer || '',
        }
      : null,
  };
}

function broadcastTvState(force = false) {
  const now = performance.now();
  if (!force && now - lastTvBroadcast < 220) return;
  lastTvBroadcast = now;

  const snap = buildPlaybackSnapshot();
  tvChannel.postMessage({ type: 'state', ...snap });

  // Update Desktop Menu-Bar / System Tray mini-controller live
  if (window.stageboxDesktop?.updateTrayPlayback) {
    window.stageboxDesktop.updateTrayPlayback({
      playing: snap.playing,
      title: snap.track?.title || '',
      singer: snap.singer || '',
      bgActive: Boolean(snap.bgMusic?.active),
    });
  }

  // Also report to server so remote phones & Wi-Fi TVs stay synced
  if (force || now - lastServerStatusPush > 650) {
    lastServerStatusPush = now;
    fetch('/api/playback/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snap),
    }).catch(() => {});
  }
}

tvChannel.onmessage = (ev) => {
  if (ev.data?.type === 'tv-ready') {
    broadcastTvState(true);
    if (state.tvAnnouncement) tvChannel.postMessage({ type: 'announcement', announcement: state.tvAnnouncement });
    if (state.tvQrOverlay) tvChannel.postMessage({ type: 'tv-qr', overlay: state.tvQrOverlay });
  }
};

// === REAL-TIME SSE CONNECTION (SYNC FROM REMOTE DEVICES) ===
function connectHostEvents() {
  try {
    const es = new EventSource('/api/events?role=host');
    es.addEventListener('state', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        applyServerState(data, { fromSse: true });
      } catch {
        // ignore
      }
    });
    es.addEventListener('presence', (ev) => {
      try {
        state.presence = JSON.parse(ev.data);
        renderPresence();
      } catch {
        // ignore
      }
    });
    es.addEventListener('command', (ev) => {
      try {
        handleRemoteCommand(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('downloads', (ev) => {
      try {
        state.downloads = JSON.parse(ev.data) || [];
        renderDownloads();
      } catch {
        // ignore
      }
    });
    es.addEventListener('download-batches', (ev) => {
      try {
        state.downloadBatches = JSON.parse(ev.data) || [];
        renderYoutubeBatches();
      } catch {
        // ignore
      }
    });
    es.addEventListener('youtube-auth', (ev) => {
      try {
        const auth = JSON.parse(ev.data);
        state.youtubeBrowserAuth = auth.browserAuth || '';
        state.youtubeSignedIn = Boolean(auth.signedIn);
        renderYoutubeAuthUi();
        if (auth.notice) toast(auth.notice, 'error');
      } catch {
        // ignore
      }
    });
    es.addEventListener('reaction', (ev) => {
      try {
        spawnStageReaction(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    });
    es.addEventListener('announcement', (ev) => {
      try {
        state.tvAnnouncement = JSON.parse(ev.data);
        tvChannel.postMessage({ type: 'announcement', announcement: state.tvAnnouncement });
        updateTvOverlayUiStatus();
      } catch {
        // ignore
      }
    });
    es.addEventListener('tv-qr', (ev) => {
      try {
        state.tvQrOverlay = JSON.parse(ev.data);
        tvChannel.postMessage({ type: 'tv-qr', overlay: state.tvQrOverlay });
        updateTvOverlayUiStatus();
        renderSidebarPlaylists();
        if (state.activeTab === 'playlists') renderPlaylists();
      } catch {
        // ignore
      }
    });
  } catch {
    // offline fallback
  }
}

function handleRemoteCommand(cmd) {
  if (!cmd || !cmd.action) return;
  const { action, payload } = cmd;

  if (action === 'toggle') {
    togglePlayPause();
  } else if (action === 'play') {
    if (!state.current && state.queue.length > 0) playNextFromQueue({ autoPlay: true });
    else if (state.current) {
      if (isYoutubeEmbedActive()) ytStagePlayer.play();
      else audioEngine.ensureRunning().then(() => el.mediaPlayer.play().catch(() => {}));
    }
  } else if (action === 'pause') {
    if (isYoutubeEmbedActive()) ytStagePlayer.pause();
    else el.mediaPlayer.pause();
  } else if (action === 'next') {
    playNextFromQueue({ autoPlay: true });
  } else if (action === 'restart') {
    if (state.current) {
      if (isYoutubeEmbedActive()) {
        ytStagePlayer.seekTo(0);
        ytStagePlayer.play();
      } else {
        el.mediaPlayer.currentTime = 0;
        audioEngine.ensureRunning().then(() => el.mediaPlayer.play().catch(() => {}));
      }
      broadcastTvState(true);
    }
  } else if (action === 'startIfIdle') {
    if (!state.current && !state.countdown && state.queue.length > 0) {
      playNextFromQueue({ autoPlay: true });
    }
  } else if (action === 'playNow' && payload?.trackId) {
    playTrackNow(payload.trackId, payload.singer ?? '');
  } else if (action === 'playQueued' && payload?.queueId) {
    playQueuedItemNow(payload.queueId);
  } else if (action === 'seek' && typeof payload?.time === 'number') {
    const dur = getStageDuration();
    if (state.current && Number.isFinite(dur) && dur > 0) {
      const targetTime = Math.max(0, Math.min(dur, payload.time));
      if (isYoutubeEmbedActive()) ytStagePlayer.seekTo(targetTime);
      else el.mediaPlayer.currentTime = targetTime;
      updateLyricsDisplay();
      broadcastTvState(true);
    }
  } else if (action === 'volume' && typeof payload?.volume === 'number') {
    const val = Math.max(0, Math.min(1, payload.volume));
    state.settings.volume = val;
    el.volumeSlider.value = String(Math.round(val * 100));
    audioEngine.setMuted(false);
    audioEngine.setVolume(val);
    ytStagePlayer.setMuted(false);
    ytStagePlayer.setVolume(val);
    el.iconVolOn.style.display = val === 0 ? 'none' : 'block';
    el.iconVolOff.style.display = val === 0 ? 'block' : 'none';
    broadcastTvState(true);
  } else if (action === 'mute') {
    el.btnMute.click();
  } else if (action === 'vocalCut' && typeof payload?.percent === 'number') {
    const pct = Math.max(0, Math.min(100, Math.round(payload.percent)));
    el.vocalCutSlider.value = String(pct);
    el.vocalCutVal.textContent = `${pct}%`;
    audioEngine.ensureRunning().then(() => {
      audioEngine.setVocalCut(pct / 100);
      scheduleSaveTrackAudioPrefs();
      broadcastTvState(true);
    });
  } else if (action === 'keyShift' && typeof payload?.semitones === 'number') {
    const next = Math.max(-6, Math.min(6, Math.round(payload.semitones)));
    audioEngine.ensureRunning();
    audioEngine.setKeyShift(next);
    el.keyVal.textContent = next > 0 ? `+${next}` : String(next);
    scheduleSaveTrackAudioPrefs();
    broadcastTvState(true);
  } else if (action === 'tempo' && typeof payload?.tempo === 'number') {
    const next = Math.max(0.75, Math.min(1.25, Math.round(payload.tempo * 20) / 20));
    audioEngine.setTempo(next);
    if (isYoutubeEmbedActive()) ytStagePlayer.setPlaybackRate(next);
    el.tempoVal.textContent = `${next.toFixed(2)}x`;
    scheduleSaveTrackAudioPrefs();
    broadcastTvState(true);
  } else if (action === 'bgSkip') {
    bgMusic.skipTrack();
  } else if (action === 'bgStop') {
    bgMusic.stopNow();
  } else if (action === 'bgPlayTrack' && payload?.trackId) {
    bgMusic.playSpecificTrack(payload.trackId);
  }
}

// === LOAD & APPLY STATE ===
function applyServerState(data, { fromSse = false } = {}) {
  state.platform = data.platform || state.platform;
  if (typeof data.nativePicker === 'boolean') state.nativePicker = data.nativePicker;
  if (data.presence) state.presence = data.presence;
  state.folders = data.folders || [];
  if (data.defaultFolder) state.defaultFolder = data.defaultFolder;
  if (Array.isArray(data.downloads)) state.downloads = data.downloads;
  if (Array.isArray(data.requests)) state.requests = data.requests;
  if (data.trackAudioPrefs && typeof data.trackAudioPrefs === 'object') {
    state.trackAudioPrefs = { ...data.trackAudioPrefs };
  }
  if ('tvAnnouncement' in data) {
    state.tvAnnouncement = data.tvAnnouncement || null;
    tvChannel.postMessage({ type: 'announcement', announcement: state.tvAnnouncement });
  }
  if ('tvQrOverlay' in data) {
    state.tvQrOverlay = data.tvQrOverlay || null;
    tvChannel.postMessage({ type: 'tv-qr', overlay: state.tvQrOverlay });
  }
  state.playlists = data.playlists || [];
  state.history = data.history || [];
  if (data.settings) {
    state.settings = { ...state.settings, ...data.settings };
  }

  // Keep any active browser-session tracks alongside disk tracks
  const sessionTracks = [...state.tracks.values()].filter((t) => t.isSession);
  state.tracks.clear();
  for (const t of data.tracks || []) {
    state.tracks.set(t.id, t);
  }
  for (const st of sessionTracks) {
    state.tracks.set(st.id, st);
  }

  // Reconcile queue: keep any local session-only items while adopting live server queue changes
  if (Array.isArray(data.queue)) {
    const serverIds = new Set(data.queue.map((q) => q.queueId));
    const localSessionQueue = state.queue.filter((q) => {
      const t = state.tracks.get(q.trackId);
      return t?.isSession && !serverIds.has(q.queueId);
    });
    state.queue = [
      ...data.queue.filter((q) => state.tracks.has(q.trackId)),
      ...localSessionQueue,
    ];
  }

  // Ensure active playlist still exists
  if (
    state.activePlaylistId &&
    !state.playlists.some((p) => p.id === state.activePlaylistId)
  ) {
    state.activePlaylistId = null;
  }

  syncSettingsUi();
  renderAll();
  if (fromSse) {
    broadcastTvState(true);
  }
}

function syncSettingsUi() {
  const bgEnabled = Boolean(state.settings.bgMusicEnabled);
  const bgBreakSec = Number(state.settings.bgMusicBreakSeconds ?? 7);
  const gapVal = String(bgEnabled ? bgBreakSec : (state.settings.countdownSeconds ?? 7));
  el.countdownSelect.value = gapVal;
  if (el.countdownSelect.value !== gapVal) el.countdownSelect.value = '7';

  el.btnLoopQueue.classList.toggle('btn-active', Boolean(state.settings.loopQueue));
  const fp = Boolean(state.settings.fairPlayRotation);
  el.btnFairPlay.classList.toggle('btn-active', fp);
  el.btnFairPlay.textContent = fp ? 'Fair Play: ON' : 'Fair Play';

  const spoilerFree = state.settings.tvSpoilerFree !== false;
  el.btnSpoilerFree.textContent = spoilerFree ? 'TV Private: ON' : 'TV Private: OFF';
  el.btnSpoilerFree.className = `btn btn-sm ${spoilerFree ? 'btn-cyan' : 'btn-secondary'}`;
  el.chkTvSpoilerFree.checked = spoilerFree;
  el.chkTvNowPlaying.checked = state.settings.tvShowNowPlaying !== false;
  if (el.chkTvRotationBoard) el.chkTvRotationBoard.checked = state.settings.tvShowRotationBoard !== false;
  if (el.chkTvJoinQr) el.chkTvJoinQr.checked = state.settings.tvShowJoinQr !== false;
  if (el.chkRemoteDownloads) el.chkRemoteDownloads.checked = state.settings.allowRemoteDownloads !== false;
  if (el.chkGuestRequests) el.chkGuestRequests.checked = state.settings.allowGuestRequests !== false;
  if (el.chkGuestYoutubeRequests) el.chkGuestYoutubeRequests.checked = state.settings.allowGuestYoutubeRequests !== false;
  if (el.chkVolNorm) el.chkVolNorm.checked = state.settings.volumeNormalization !== false;
  if (el.partyTitleInput && document.activeElement !== el.partyTitleInput) {
    el.partyTitleInput.value = state.settings.partyTitle || '';
  }
  if (el.audioOutputSelect && state.settings.audioOutputDeviceId) {
    el.audioOutputSelect.value = state.settings.audioOutputDeviceId;
  }
  if (state.settings.audioOutputDeviceId) {
    audioEngine.setOutputDevice(state.settings.audioOutputDeviceId).catch(() => {});
    bgMusic.setOutputDevice(state.settings.audioOutputDeviceId).catch(() => {});
  }
  if (typeof state.settings.remotePin === 'string' && document.activeElement !== el.remotePinInput) {
    el.remotePinInput.value = state.settings.remotePin;
  }
  const securityNote = document.getElementById('remote-security-status');
  if (securityNote) {
    const protectedControls = Boolean(state.settings.remotePin);
    securityNote.textContent = protectedControls
      ? 'DJ controls are protected by the PIN above. The QR code opens the guest songbook; guests can only request songs for your approval.'
      : 'DJ controls are open to anyone on this Wi-Fi. Set a PIN before sharing the DJ control link.';
    securityNote.classList.toggle('warning', !protectedControls);
  }
  const volPct = Math.round((state.settings.volume ?? 0.9) * 100);
  el.volumeSlider.value = String(volPct);
  audioEngine.setVolume(state.settings.volume ?? 0.9);
  el.btnNativeMacFiles.style.display = state.nativePicker ? 'inline-flex' : 'none';

  // Sync Background / Intermission Music controls & engine
  const bgTracks = (Array.isArray(state.settings.bgMusicTracks) ? state.settings.bgMusicTracks : []).filter((id) =>
    state.tracks.has(id)
  );
  const bgSource = state.settings.bgMusicSource || (bgTracks.length > 0 ? 'custom' : 'lounge');
  const bgVolume = Number(state.settings.bgMusicVolume ?? 0.25);
  const bgOrder = state.settings.bgMusicOrder === 'shuffle' ? 'shuffle' : 'sequential';
  const bgOnlyBetween = state.settings.bgMusicOnlyBetweenSongs !== false;

  el.chkBgEnabled.checked = bgEnabled;
  if (el.chkBgOnlyBetween) el.chkBgOnlyBetween.checked = bgOnlyBetween;
  if (el.bgBreakSelect) {
    el.bgBreakSelect.value = String(bgBreakSec);
    if (el.bgBreakSelect.value !== String(bgBreakSec)) el.bgBreakSelect.value = '7';
  }
  if (el.bgBreakHint) el.bgBreakHint.textContent = String(bgBreakSec);
  if (el.bgOrderHint) el.bgOrderHint.textContent = bgOrder === 'shuffle' ? 'Shuffle' : 'In Line';
  el.btnBgOrderSeq?.classList.toggle('active', bgOrder !== 'shuffle');
  el.btnBgOrderShuffle?.classList.toggle('active', bgOrder === 'shuffle');

  const bgPct = Math.round(bgVolume * 100);
  if (document.activeElement !== el.bgVolSlider) el.bgVolSlider.value = String(bgPct);
  el.bgVolVal.textContent = `${bgPct}%`;

  const plOptions = state.playlists
    .map((p) => `<option value="playlist:${escapeHtml(p.id)}">Playlist: ${escapeHtml(p.name)} (${p.items.length} tracks)</option>`)
    .join('');
  el.bgSourceSelect.innerHTML =
    `<option value="custom">My Background Songs List (${bgTracks.length} MP3 / MP4)</option>` +
    `<option value="lounge">Built-in KTV Lounge Chill (Offline Synth — Always Ready)</option>` +
    `<option value="library">All Library Songs (MP3 &amp; MP4)</option>` +
    plOptions;
  el.bgSourceSelect.value = bgSource;
  if (el.bgSourceSelect.value !== bgSource) el.bgSourceSelect.value = 'lounge';

  const karaokePlaying = isStagePlaying();
  const inBreak = Boolean(state.countdown);
  bgMusic.shouldBeAudible = bgOnlyBetween ? inBreak : !karaokePlaying;
  bgMusic.configure({
    enabled: bgEnabled,
    onlyBetweenSongs: bgOnlyBetween,
    source: el.bgSourceSelect.value,
    volume: bgVolume,
    order: bgOrder,
  });

  // Keep Unified Settings modal controls synced
  if (el.setBreakSelect) {
    el.setBreakSelect.value = gapVal;
    if (el.setBreakSelect.value !== gapVal) el.setBreakSelect.value = '7';
  }
  if (el.setFairPlay) el.setFairPlay.checked = fp;
  if (el.setLoopQueue) el.setLoopQueue.checked = Boolean(state.settings.loopQueue);
  if (el.setVolNorm) el.setVolNorm.checked = state.settings.volumeNormalization !== false;
  if (el.setMediaKeys) el.setMediaKeys.checked = state.settings.globalMediaKeys !== false;
  if (el.setAutoLyrics) el.setAutoLyrics.checked = state.settings.autoLyricsLookup !== false;
  if (el.setFunScoring) el.setFunScoring.checked = state.settings.funScoringEnabled !== false;
  if (el.setTvSpoiler) el.setTvSpoiler.checked = spoilerFree;
  if (el.setTvNow) el.setTvNow.checked = state.settings.tvShowNowPlaying !== false;
  if (el.setTvRotationBoard) el.setTvRotationBoard.checked = state.settings.tvShowRotationBoard !== false;
  if (el.setTvQr) el.setTvQr.checked = state.settings.tvShowJoinQr !== false;
  if (el.setTvReactions) el.setTvReactions.checked = state.settings.tvShowReactions !== false;
  if (el.setAutoTv) el.setAutoTv.checked = state.settings.autoOpenTvOnExternal !== false;
  if (window.stageboxDesktop?.setDesktopPreferences) {
    window.stageboxDesktop.setDesktopPreferences({
      globalMediaKeys: state.settings.globalMediaKeys !== false,
      autoOpenTvOnExternal: state.settings.autoOpenTvOnExternal !== false,
    }).catch(() => {});
  }
  if (el.setBgEnabled) el.setBgEnabled.checked = bgEnabled;
  if (el.setBgOnlyBetween) el.setBgOnlyBetween.checked = bgOnlyBetween;
  if (el.setRemoteDl) el.setRemoteDl.checked = state.settings.allowRemoteDownloads !== false;
  if (el.setGuestReq) el.setGuestReq.checked = state.settings.allowGuestRequests !== false;

  renderBgMusicStatus();
  renderBgTracksList();
}

function renderPresence() {
  const { tvs = 0, remotes = 0 } = state.presence || {};
  el.tvLiveDot.style.display = tvs > 0 ? 'inline-block' : 'none';
  if (remotes > 0) {
    el.badgeRemotes.textContent = String(remotes);
    el.badgeRemotes.style.display = 'inline-block';
  } else {
    el.badgeRemotes.style.display = 'none';
  }
  el.devicesPresencePill.textContent = `${remotes} Remote${remotes === 1 ? '' : 's'} • ${tvs} TV${tvs === 1 ? '' : 's'}`;
}

async function init() {
  try {
    const data = await api('/api/state');
    applyServerState(data);
    connectHostEvents();
  } catch {
    toast('Running in local browser mode (server offline)', 'error');
    renderAll();
  }
}

const moreToolsButton = document.getElementById('btn-more-tools');
moreToolsButton?.addEventListener('click', () => {
  const expanded = document.body.classList.toggle('show-advanced');
  moreToolsButton.setAttribute('aria-expanded', String(expanded));
  moreToolsButton.textContent = expanded ? 'Less' : (moreToolsButton.dataset.updateAvailable === 'true' ? 'More • Update' : 'More');
});

async function runShowCheck() {
  const box = document.getElementById('show-check-results');
  box.textContent = 'Checking songs, TV, and phone access…';
  try {
    const [check, displays] = await Promise.all([
      api('/api/show-check'),
      window.stageboxDesktop?.getDisplays ? window.stageboxDesktop.getDisplays().catch(() => null) : Promise.resolve(null),
    ]);
    const items = [
      { ok: check.queueCount > 0 && check.missing.length === 0,
        title: 'Songs',
        detail: check.queueCount === 0 ? 'No songs in the queue yet.' : `${check.queueCount} queued; ${check.missing.length} missing.` },
      { ok: displays ? displays.hasExternal : null,
        title: 'TV',
        detail: displays ? (displays.hasExternal ? 'External screen found. Open HDMI TV to confirm the picture.' : 'No separate TV found. Connect it and choose Extend Display.') : 'Open HDMI TV and confirm the stage appears on the right screen.' },
      { ok: check.lanAddresses.length > 0 && check.remotePinSet,
        title: 'Phones',
        detail: !check.lanAddresses.length ? 'Connect this computer and phones to the same Wi-Fi.' : check.remotePinSet ? 'Wi-Fi address found and DJ controls are PIN-protected.' : 'Wi-Fi found, but DJ controls need a PIN.' },
      { ok: null, title: 'Sound & microphone', detail: 'Use the test buttons below, then confirm you hear sound through the venue speakers.' },
    ];
    box.innerHTML = items.map((item) => `<div class="show-check-item"><span class="show-check-icon ${item.ok === true ? 'good' : item.ok === false ? 'bad' : 'note'}">${item.ok === true ? '✓' : item.ok === false ? '!' : '•'}</span><div><strong>${item.title}</strong><p>${escapeHtml(item.detail)}</p></div></div>`).join('');
    if (check.missing.length) {
      const missing = document.createElement('div');
      missing.className = 'show-check-missing';
      const heading = document.createElement('strong');
      heading.textContent = 'Missing songs — find the file again, restore it to its old folder, or remove it from the queue:';
      missing.appendChild(heading);
      for (const song of check.missing) {
        const row = document.createElement('div');
        row.className = 'show-check-missing-row';
        const label = document.createElement('span');
        label.textContent = song.singer ? `${song.title} — ${song.singer}` : song.title;
        const actions = document.createElement('div');
        actions.className = 'show-check-missing-actions';
        if (window.stageboxDesktop?.pickMediaFiles) {
          const findButton = document.createElement('button');
          findButton.type = 'button';
          findButton.className = 'btn btn-cyan btn-sm';
          findButton.textContent = 'Find file';
          findButton.addEventListener('click', async () => {
            const paths = await window.stageboxDesktop.pickMediaFiles();
            if (!paths?.length) return;
            try {
              const response = await api(`/api/tracks/${encodeURIComponent(song.trackId)}/relink`, {
                method: 'POST', body: JSON.stringify({ path: paths[0] }),
              });
              applyServerState(response.state);
              runShowCheck();
              toast('Song file found and queue restored.', 'accent');
            } catch (error) {
              toast(error.message || 'Could not use that file.', 'error');
            }
          });
          actions.appendChild(findButton);
        }
        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'btn btn-secondary btn-sm';
        removeButton.textContent = 'Remove';
        removeButton.addEventListener('click', async () => {
          try {
            clearTimeout(queueSaveTimer);
            const response = await api(`/api/queue/${encodeURIComponent(song.queueId)}`, { method: 'DELETE' });
            state.queue = response.queue;
            renderQueue();
            runShowCheck();
          } catch (error) {
            toast(error.message || 'Could not remove the song.', 'error');
          }
        });
        actions.appendChild(removeButton);
        row.append(label, actions);
        missing.appendChild(row);
      }
      box.appendChild(missing);
    }
  } catch (error) {
    box.textContent = `Could not complete the check: ${error.message}`;
  }
}

document.getElementById('btn-show-check')?.addEventListener('click', () => {
  openModal('modal-show-check');
  runShowCheck();
});
document.getElementById('btn-refresh-show-check')?.addEventListener('click', runShowCheck);
document.getElementById('btn-test-sound')?.addEventListener('click', async () => {
  const result = document.getElementById('show-check-device-result');
  try {
    const context = new AudioContext();
    await context.resume();
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    oscillator.frequency.value = 440;
    volume.gain.value = 0.08;
    oscillator.connect(volume).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.35);
    oscillator.onended = () => context.close();
    result.textContent = 'Test tone played. Did you hear it through the speakers you will use?';
  } catch {
    result.textContent = 'Could not play a test tone. Check your computer sound settings.';
  }
});
document.getElementById('btn-test-mic')?.addEventListener('click', async () => {
  const result = document.getElementById('show-check-device-result');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    result.textContent = 'Microphone connected and permission granted. Test its level in your venue sound system.';
  } catch {
    result.textContent = 'Microphone not available. Connect it and allow StageBox microphone access in your computer settings.';
  }
});

// === IMPORT LOCAL BROWSER OR DESKTOP FILES ===
function getCurrentListTarget({ forceQueue = false, forcePlaylistId = null } = {}) {
  if (forcePlaylistId) {
    return { autoQueue: false, targetPlaylistId: forcePlaylistId };
  }
  if (forceQueue) {
    return { autoQueue: true, targetPlaylistId: null };
  }
  if (state.activeTab === 'playlists' && state.activePlaylistId) {
    return { autoQueue: false, targetPlaylistId: state.activePlaylistId };
  }
  if (state.activeTab === 'queue') {
    return { autoQueue: true, targetPlaylistId: null };
  }
  return { autoQueue: false, targetPlaylistId: null };
}

async function importDiskPaths(paths, { autoQueue = false, targetPlaylistId = null } = {}) {
  if (!paths || !paths.length) return;
  try {
    const data = await api('/api/import/paths', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    });
    if (data.state) applyServerState(data.state);
    const added = data.addedTracks || [];
    if (!added.length) {
      toast('No supported MP4 or MP3 files found in selection.', 'error');
      return;
    }

    if (targetPlaylistId) {
      const pl = state.playlists.find((p) => p.id === targetPlaylistId);
      const singer = getDefaultSinger();
      for (const t of added) {
        const res = await api(`/api/playlists/${encodeURIComponent(targetPlaylistId)}/items`, {
          method: 'POST',
          body: JSON.stringify({ trackId: t.id, singer }),
        });
        if (res.playlists) state.playlists = res.playlists;
      }
      renderPlaylists();
      toast(
        `Added ${added.length} track${added.length > 1 ? 's' : ''} to "${pl?.name || 'Playlist'}"!`,
        'accent'
      );
      return;
    }

    const shouldQueue = autoQueue || (!state.current && state.queue.length === 0);
    if (shouldQueue) {
      for (const t of added) enqueueTrack(t.id, { silent: true });
      if (!state.current && state.queue.length > 0) {
        playNextFromQueue({ autoPlay: true });
      }
      toast(
        `Added ${added.length} track${added.length > 1 ? 's' : ''} directly to Queue!`,
        'accent'
      );
    } else {
      toast(
        `Added ${added.length} local track${added.length > 1 ? 's' : ''} to your Library (ready on all devices)`,
        'accent'
      );
      switchTab('library');
    }
    renderAll();
  } catch (err) {
    toast(err.message || 'Could not import selected files', 'error');
  }
}

async function triggerImportFiles() {
  if (window.stageboxDesktop?.pickMediaFiles) {
    const paths = await window.stageboxDesktop.pickMediaFiles();
    if (paths && paths.length > 0) {
      await importDiskPaths(paths, getCurrentListTarget());
    }
    return;
  }
  el.hiddenFileInput.click();
}

function parsePlainTextPathsClient(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const out = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (
      (line.startsWith('"') && line.endsWith('"')) ||
      (line.startsWith("'") && line.endsWith("'"))
    ) {
      line = line.slice(1, -1).trim();
    }
    if (line.startsWith('file://')) {
      try {
        line = decodeURIComponent(new URL(line).pathname);
      } catch {
        // keep as is
      }
    }
    if (line.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(line) || line.startsWith('\\\\')) {
      out.push(line);
    }
  }
  return out;
}

async function pasteCopiedFiles(options = {}) {
  const target = getCurrentListTarget(options);

  // Desktop App (Electron): read native Finder (macOS) / Explorer (Windows) multi-file clipboard!
  if (window.stageboxDesktop?.readClipboardFiles) {
    const paths = await window.stageboxDesktop.readClipboardFiles();
    if (paths && paths.length > 0) {
      await importDiskPaths(paths, target);
      return true;
    }
    toast('Copy MP4/MP3 files in Finder or File Explorer first, then press Paste (Cmd/Ctrl+V).', 'error');
    return false;
  }

  // Browser fallback via Clipboard API when clicking Paste button
  if (navigator.clipboard?.readText) {
    try {
      const txt = await navigator.clipboard.readText();
      const paths = parsePlainTextPathsClient(txt);
      if (paths.length > 0) {
        await importDiskPaths(paths, target);
        return true;
      }
    } catch {
      // clipboard read blocked; prompt user to press Cmd/Ctrl+V
    }
  }
  toast('Press Cmd+V (Mac) or Ctrl+V (Windows) to paste copied MP4/MP3 files.');
  return false;
}

async function handleLocalFiles(fileList, { autoQueue = false, targetPlaylistId = null } = {}) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  // In the installed Desktop app (macOS / Windows), extract real disk paths (files OR folders!) for zero-copy import
  if (window.stageboxDesktop?.getPathForFile) {
    const diskPaths = [];
    const droppedLyrics = [];
    for (const f of files) {
      const p = window.stageboxDesktop.getPathForFile(f);
      if (isLyricFileName(f.name)) {
        droppedLyrics.push(f);
      } else if (p && (isMediaFileName(f.name) || f.type === '')) {
        // f.type === '' covers dropped folders from Finder / Explorer; server safely checks stat & scans folders!
        diskPaths.push(p);
      }
    }
    if (diskPaths.length > 0) {
      await importDiskPaths(diskPaths, { autoQueue, targetPlaylistId });
      for (const lf of droppedLyrics) {
        try {
          const text = await lf.text();
          const baseKey = getBaseName(lf.name).toLowerCase();
          for (const tr of state.tracks.values()) {
            if (getBaseName(tr.fileName).toLowerCase() === baseKey && !tr.isSession) {
              await api(`/api/lyrics/${encodeURIComponent(tr.id)}`, {
                method: 'PUT',
                body: JSON.stringify({ text, format: getExtension(lf.name) }),
              });
              tr.hasLyrics = true;
              if (state.current?.trackId === tr.id) applyLyricsText(text, getExtension(lf.name));
            }
          }
        } catch {
          // ignore
        }
      }
      return;
    }
  }

  const mediaFiles = [];
  const lyricFiles = [];

  for (const f of files) {
    if (isMediaFileName(f.name)) mediaFiles.push(f);
    else if (isLyricFileName(f.name)) lyricFiles.push(f);
  }

  for (const lf of lyricFiles) {
    try {
      const text = await lf.text();
      const baseKey = getBaseName(lf.name).toLowerCase();
      state.sessionLyrics.set(baseKey, { text, format: getExtension(lf.name) });
      for (const track of state.tracks.values()) {
        if (getBaseName(track.fileName).toLowerCase() === baseKey) {
          state.sessionLyrics.set(track.id, { text, format: getExtension(lf.name) });
          track.hasLyrics = true;
          if (state.current?.trackId === track.id) {
            loadCurrentTrackLyrics(track);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  if (lyricFiles.length > 0 && mediaFiles.length === 0) {
    if (state.current) {
      const lf = lyricFiles[0];
      const text = await lf.text();
      const track = state.tracks.get(state.current.trackId);
      if (track) {
        state.sessionLyrics.set(track.id, { text, format: getExtension(lf.name) });
        track.hasLyrics = true;
        applyLyricsText(text, getExtension(lf.name));
        toast(`Loaded lyrics from ${lf.name}`, 'accent');
      }
    } else {
      toast(`Imported ${lyricFiles.length} lyric file(s) — drop matching MP3/MP4 to pair!`, 'accent');
    }
    return;
  }

  if (!mediaFiles.length) {
    toast('Please choose MP4 or MP3 files (or .lrc/.srt lyrics).', 'error');
    return;
  }

  const importedTracks = [];
  for (const file of mediaFiles) {
    const ext = getExtension(file.name);
    const guessed = parseFilenameClient(file.name);
    const id = makeId('local');
    const blobUrl = URL.createObjectURL(file);
    let title = guessed.title;
    let artist = guessed.artist;
    let album = '';
    let coverUrl = null;
    let embeddedLyrics = null;

    if (ext === 'mp3') {
      const meta = await extractClientMp3Meta(file);
      if (meta.title) title = meta.title;
      if (meta.artist) artist = meta.artist;
      if (meta.album) album = meta.album;
      coverUrl = meta.coverUrl;
      embeddedLyrics = meta.lyrics;
    }

    const baseKey = getBaseName(file.name).toLowerCase();
    const matchedSidecar = state.sessionLyrics.get(baseKey);
    if (matchedSidecar) {
      state.sessionLyrics.set(id, matchedSidecar);
    } else if (embeddedLyrics) {
      state.sessionLyrics.set(id, { text: embeddedLyrics, format: 'auto' });
    }

    const track = {
      id,
      fileName: file.name,
      title,
      artist,
      album,
      mediaType: getMediaTypeFromExt(ext),
      format: ext.toUpperCase(),
      size: file.size,
      duration: null,
      hasCover: Boolean(coverUrl),
      coverUrl,
      hasLyrics: Boolean(matchedSidecar || embeddedLyrics),
      isSession: true,
      fileObj: file,
      blobUrl,
      addedAt: Date.now(),
    };

    state.tracks.set(id, track);
    importedTracks.push(track);
    probeBlobDuration(track);
  }

  if (targetPlaylistId) {
    const pl = state.playlists.find((p) => p.id === targetPlaylistId);
    for (const t of importedTracks) {
      await addTrackToPlaylist(targetPlaylistId, t.id);
    }
    toast(
      `Added ${importedTracks.length} track${importedTracks.length > 1 ? 's' : ''} to "${pl?.name || 'Playlist'}"!`,
      'accent'
    );
    renderAll();
    return;
  }

  const shouldQueue = autoQueue || (!state.current && state.queue.length === 0);
  if (shouldQueue) {
    for (const t of importedTracks) {
      enqueueTrack(t.id, { silent: true });
    }
    if (!state.current && state.queue.length > 0) {
      playNextFromQueue({ autoPlay: true });
    }
    toast(
      `Imported & queued ${importedTracks.length} track${importedTracks.length > 1 ? 's' : ''}!`,
      'accent'
    );
  } else {
    toast(
      `Added ${importedTracks.length} track${importedTracks.length > 1 ? 's' : ''} to your Library`,
      'accent'
    );
    switchTab('library');
  }

  renderAll();
}

function probeBlobDuration(track) {
  const probe = document.createElement(track.mediaType === 'video' ? 'video' : 'audio');
  probe.preload = 'metadata';
  probe.src = track.blobUrl;
  probe.onloadedmetadata = () => {
    if (Number.isFinite(probe.duration) && probe.duration > 0) {
      track.duration = probe.duration;
      renderQueue();
      renderLibrary();
    }
    probe.src = '';
  };
}

async function saveSessionTrackToDisk(trackId) {
  const track = state.tracks.get(trackId);
  if (!track || !track.isSession || !track.fileObj) return trackId;
  toast(`Saving "${track.title}" so it works on all devices…`);
  try {
    const res = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'X-File-Name': encodeURIComponent(track.fileObj.name) },
      body: track.fileObj,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    const saved = data.track;
    for (const q of state.queue) {
      if (q.trackId === trackId) q.trackId = saved.id;
    }
    if (state.current?.trackId === trackId) {
      state.current.trackId = saved.id;
    }
    URL.revokeObjectURL(track.blobUrl);
    state.tracks.delete(trackId);
    state.tracks.set(saved.id, saved);
    scheduleQueueSave();
    renderAll();
    toast(`Saved "${saved.title}" — now available on all devices & playlists!`, 'accent');
    return saved.id;
  } catch (err) {
    toast(err.message || 'Could not save file', 'error');
    return null;
  }
}

// === QUEUE OPERATIONS ===
function getDefaultSinger() {
  return el.defaultSingerInput.value.trim();
}

function enqueueTrack(trackId, { playNext = false, silent = false, singer = null } = {}) {
  const track = state.tracks.get(trackId);
  if (!track) return;
  const item = {
    queueId: makeId('q'),
    trackId,
    singer: singer !== null ? singer : getDefaultSinger(),
    addedAt: Date.now(),
  };

  if (playNext) state.queue.unshift(item);
  else state.queue.push(item);

  // Auto-interleave singers when Fair Play Rotation is enabled
  if (state.settings.fairPlayRotation && !playNext && state.queue.length > 1) {
    const rot = applyFairPlayRotation(state.queue, state.current?.singer || '');
    state.queue = rot.queue;
  }

  scheduleQueueSave();
  renderQueue();
  renderHud();
  broadcastTvState(true);

  if (!silent) {
    const pos = state.queue.findIndex((q) => q.queueId === item.queueId) + 1;
    const label = playNext ? 'Up Next' : `Queue #${pos || state.queue.length}`;
    toast(`Added "${track.title}" to ${label}`, 'accent');
  }

  if (!state.current && !state.countdown && !silent) {
    playNextFromQueue({ autoPlay: true });
  }
}

function playTrackNow(trackId, singer = null) {
  const track = state.tracks.get(trackId);
  if (!track) return;
  if (track.available === false) {
    toast('This song file is missing. Restore it and run Show Check.', 'error');
    return;
  }
  cancelCountdown();
  const item = {
    queueId: makeId('q'),
    trackId,
    singer: singer !== null ? singer : getDefaultSinger(),
    addedAt: Date.now(),
  };
  startPlayback(item, { autoPlay: true });
}

function playQueuedItemNow(queueId) {
  const idx = state.queue.findIndex((q) => q.queueId === queueId);
  if (idx === -1) return;
  if (state.tracks.get(state.queue[idx].trackId)?.available === false) {
    toast('This song file is missing. Restore it and run Show Check.', 'error');
    return;
  }
  cancelCountdown();
  const [item] = state.queue.splice(idx, 1);
  scheduleQueueSave();
  startPlayback(item, { autoPlay: true });
}

function removeQueueItem(queueId) {
  const idx = state.queue.findIndex((q) => q.queueId === queueId);
  if (idx === -1) return;
  const [removed] = state.queue.splice(idx, 1);
  const track = state.tracks.get(removed.trackId);
  scheduleQueueSave();
  renderQueue();
  renderHud();
  broadcastTvState(true);
  toast(`Removed "${track?.title || 'song'}" from queue`, {
    undo: () => {
      const insertAt = Math.min(idx, state.queue.length);
      state.queue.splice(insertAt, 0, removed);
      scheduleQueueSave();
      renderQueue();
      renderHud();
      broadcastTvState(true);
      toast(`Restored "${track?.title || 'song'}" to queue`, 'accent');
    },
  });
}

function moveQueueItem(fromIndex, toIndex) {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.queue.length ||
    toIndex >= state.queue.length ||
    fromIndex === toIndex
  ) {
    return;
  }
  const [moved] = state.queue.splice(fromIndex, 1);
  state.queue.splice(toIndex, 0, moved);
  scheduleQueueSave();
  renderQueue();
  renderHud();
  broadcastTvState(true);
}

async function editQueueSinger(queueId) {
  const item = state.queue.find((q) => q.queueId === queueId);
  if (!item) return;
  const track = state.tracks.get(item.trackId);
  const next = await showPromptDialog({
    title: 'Tag Singer Name',
    message: track ? `Who is singing "${track.title}"? (Leave blank to clear.)` : 'Singer name for this song:',
    value: item.singer || '',
    placeholder: 'e.g. Alex',
    maxLength: 60,
    confirmText: 'Save Singer',
  });
  if (next === null) return;
  item.singer = next.trim().slice(0, 60);
  scheduleQueueSave();
  renderQueue();
  renderHud();
  broadcastTvState(true);
}

function rotateQueueFairPlayNow({ silent = false } = {}) {
  if (state.queue.length < 2) {
    if (!silent) toast('Add at least 2 queued songs to run Fair Play rotation');
    return;
  }
  const res = applyFairPlayRotation(state.queue, state.current?.singer || '');
  state.queue = res.queue;
  scheduleQueueSave();
  renderQueue();
  renderHud();
  broadcastTvState(true);
  if (!silent) {
    const summary = res.singerOrder.length
      ? `Fair Play rotation: ${res.singerOrder.join(' → ')}`
      : 'Queue checked — tag Singer names so Fair Play can interleave singers!';
    toast(summary, 'accent');
  }
}

function shuffleQueue() {
  if (state.queue.length < 2) return;
  for (let i = state.queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
  }
  scheduleQueueSave();
  renderQueue();
  renderHud();
  toast('Queue shuffled');
}

function clearQueue() {
  if (!state.queue.length) return;
  const snapshot = [...state.queue];
  cancelCountdown();
  state.queue = [];
  scheduleQueueSave();
  renderQueue();
  renderHud();
  broadcastTvState(true);
  toast(`Cleared ${snapshot.length} song${snapshot.length === 1 ? '' : 's'} from queue`, {
    undo: () => {
      state.queue = snapshot;
      scheduleQueueSave();
      renderQueue();
      renderHud();
      broadcastTvState(true);
      toast('Restored queue', 'accent');
    },
  });
}

// === PLAYLIST OPERATIONS ===
async function createPlaylist(name, items = []) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    toast('Enter a playlist name first', 'error');
    return null;
  }
  try {
    const res = await api('/api/playlists', {
      method: 'POST',
      body: JSON.stringify({ name: cleanName, items }),
    });
    state.playlists = res.playlists || state.playlists;
    renderPlaylists();
    toast(`Created playlist "${res.playlist.name}"`, 'accent');
    return res.playlist;
  } catch (err) {
    toast(err.message || 'Could not create playlist', 'error');
    return null;
  }
}

async function saveCurrentQueueAsPlaylist() {
  if (state.queue.length === 0 && !state.current) {
    toast('Queue is empty — add songs first to save a playlist');
    return;
  }
  const name = await showPromptDialog({
    title: 'Save Queue as Playlist',
    message: 'Give this playlist a name so you can reload it anytime:',
    value: 'My Karaoke Night',
    placeholder: 'Playlist name',
    maxLength: 80,
    confirmText: 'Save Playlist',
  });
  if (!name || !name.trim()) return;

  // Ensure any session-only tracks are saved to disk so playlists persist & sync to remotes
  const items = [];
  const listToSave = [
    ...(state.current ? [state.current] : []),
    ...state.queue,
  ];

  for (const entry of listToSave) {
    let tid = entry.trackId;
    const tr = state.tracks.get(tid);
    if (!tr) continue;
    if (tr.isSession) {
      tid = await saveSessionTrackToDisk(tid);
      if (!tid) continue;
    }
    items.push({ trackId: tid, singer: entry.singer || '' });
  }

  const pl = await createPlaylist(name.trim(), items);
  if (pl) {
    state.activePlaylistId = pl.id;
    switchTab('playlists');
    renderPlaylists();
  }
}

async function addTrackToPlaylist(playlistId, trackId) {
  let tid = trackId;
  const track = state.tracks.get(tid);
  if (!track) return;
  if (track.isSession) {
    tid = await saveSessionTrackToDisk(tid);
    if (!tid) return;
  }
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(playlistId)}/items`, {
      method: 'POST',
      body: JSON.stringify({ trackId: tid, singer: getDefaultSinger() }),
    });
    state.playlists = res.playlists || state.playlists;
    renderPlaylists();
    toast(`Added "${track.title}" to "${res.playlist.name}"`, 'accent');
  } catch (err) {
    toast(err.message || 'Could not add to playlist', 'error');
  }
}

async function updatePlaylistItems(playlistId, items) {
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ items }),
    });
    state.playlists = res.playlists || state.playlists;
    renderPlaylists();
  } catch (err) {
    toast(err.message || 'Failed to update playlist', 'error');
  }
}

async function renameActivePlaylist() {
  const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
  if (!pl) return;
  const next = await showPromptDialog({
    title: 'Rename Playlist',
    value: pl.name,
    placeholder: 'Playlist name',
    maxLength: 80,
    confirmText: 'Rename',
  });
  if (!next || !next.trim()) return;
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(pl.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: next.trim() }),
    });
    state.playlists = res.playlists || state.playlists;
    renderPlaylists();
    toast(`Renamed to "${next.trim()}"`, 'accent');
  } catch (err) {
    toast(err.message || 'Rename failed', 'error');
  }
}

async function deletePlaylist(playlistId) {
  const pl = state.playlists.find((p) => p.id === playlistId);
  if (!pl) return;
  const confirmed = await showConfirmDialog({
    title: 'Delete Playlist',
    message: `Delete "${pl.name}"? Your audio/video files on disk won't be deleted.`,
    confirmText: 'Delete Playlist',
    danger: true,
  });
  if (!confirmed) return;
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      method: 'DELETE',
    });
    state.playlists = res.playlists || [];
    if (state.activePlaylistId === playlistId) state.activePlaylistId = null;
    renderPlaylists();
    toast('Playlist deleted');
  } catch (err) {
    toast(err.message || 'Delete failed', 'error');
  }
}

async function loadPlaylistToQueue(playlistId, { mode = 'append', playNow = false } = {}) {
  try {
    const res = await api(`/api/playlists/${encodeURIComponent(playlistId)}/load`, {
      method: 'POST',
      body: JSON.stringify({ mode, playNow: false }),
    });
    if (Array.isArray(res.queue)) {
      state.queue = res.queue.filter((q) => state.tracks.has(q.trackId));
    }
    renderQueue();
    renderHud();
    broadcastTvState(true);

    if (playNow && state.queue.length > 0) {
      playNextFromQueue({ autoPlay: true });
    } else if (!state.current && state.queue.length > 0) {
      playNextFromQueue({ autoPlay: true });
    }
    toast(
      mode === 'replace'
        ? `Loaded "${res.playlist.name}" (${res.addedCount} songs)`
        : `Added "${res.playlist.name}" (${res.addedCount} songs) to queue`,
      'accent'
    );
    switchTab('queue');
  } catch (err) {
    toast(err.message || 'Could not load playlist', 'error');
  }
}

function openAddToPlaylistModal(trackId) {
  const track = state.tracks.get(trackId);
  if (!track) return;
  state.pendingAddTrackId = trackId;
  el.addPlModalTitle.textContent = `Add "${track.title}" to Playlist`;
  el.addPlNewName.value = '';

  if (state.playlists.length === 0) {
    el.addPlChoices.innerHTML = `<div style="padding: 16px; text-align: center; font-size: 13px; color: var(--text-muted)">No playlists yet — create your first one below!</div>`;
  } else {
    el.addPlChoices.innerHTML = state.playlists
      .map(
        (pl) => `
          <button class="folder-row" data-pick-playlist="${escapeHtml(pl.id)}">
            <span>🎵</span>
            <span style="flex:1">${escapeHtml(pl.name)}</span>
            <span style="font-size:11.5px;color:var(--text-muted)">${pl.items.length} songs</span>
          </button>
        `
      )
      .join('');
  }
  openModal('modal-add-to-playlist');
}

// === PER-SONG AUDIO PREFS (KEY, TEMPO, VOCAL CUT) & NEXT-TRACK PRELOADER ===
let trackAudioPrefsSaveTimer = null;
let preloadedTrackId = null;

function applyStageAudioPrefs(prefs = {}, { showToast = false } = {}) {
  const semitones = Number.isFinite(Number(prefs.semitones))
    ? Math.max(-6, Math.min(6, Math.round(Number(prefs.semitones))))
    : 0;
  const tempo = Number.isFinite(Number(prefs.tempo))
    ? Math.max(0.75, Math.min(1.25, Math.round(Number(prefs.tempo) * 20) / 20))
    : 1;
  const vocalCut = Number.isFinite(Number(prefs.vocalCut))
    ? Math.max(0, Math.min(100, Math.round(Number(prefs.vocalCut))))
    : 0;

  audioEngine.setKeyShift(semitones);
  audioEngine.setTempo(tempo);
  audioEngine.setVocalCut(vocalCut / 100);
  if (isYoutubeEmbedActive()) ytStagePlayer.setPlaybackRate(tempo);

  if (el.keyVal) el.keyVal.textContent = semitones > 0 ? `+${semitones}` : String(semitones);
  if (el.tempoVal) el.tempoVal.textContent = `${tempo.toFixed(2)}x`;
  if (el.vocalCutSlider) el.vocalCutSlider.value = String(vocalCut);
  if (el.vocalCutVal) el.vocalCutVal.textContent = `${vocalCut}%`;

  if (showToast && (semitones !== 0 || Math.abs(tempo - 1) >= 0.01 || vocalCut > 0)) {
    const parts = [];
    if (semitones !== 0) parts.push(`Key ${semitones > 0 ? `+${semitones}` : semitones}`);
    if (Math.abs(tempo - 1) >= 0.01) parts.push(`${tempo.toFixed(2)}x`);
    if (vocalCut > 0) parts.push(`Vocal Cut ${vocalCut}%`);
    toast(`Restored saved settings: ${parts.join(' · ')}`, 'accent');
  }
}

function scheduleSaveTrackAudioPrefs() {
  const trackId = state.current?.trackId;
  if (!trackId) return;
  const track = state.tracks.get(trackId);
  if (!track || track.isSession) return;

  const payload = {
    semitones: Math.round(audioEngine.semitones || 0),
    tempo: Math.round((audioEngine.tempo || 1) * 20) / 20,
    vocalCut: Math.round((audioEngine.vocalCut || 0) * 100),
  };

  if (payload.semitones === 0 && Math.abs(payload.tempo - 1) < 0.001 && payload.vocalCut === 0) {
    delete state.trackAudioPrefs[trackId];
  } else {
    state.trackAudioPrefs[trackId] = payload;
  }

  clearTimeout(trackAudioPrefsSaveTimer);
  trackAudioPrefsSaveTimer = setTimeout(() => {
    api(`/api/tracks/${encodeURIComponent(trackId)}/audio-prefs`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }).catch(() => {});
  }, 350);
}

function preloadNextQueuedTrack() {
  const nextItem = state.queue.find((q) => {
    const t = state.tracks.get(q.trackId);
    return t && t.available !== false;
  });
  if (!nextItem) {
    preloadedTrackId = null;
    if (el.mediaPreloader && el.mediaPreloader.getAttribute('src')) {
      el.mediaPreloader.pause();
      el.mediaPreloader.removeAttribute('src');
      el.mediaPreloader.load();
    }
    return;
  }
  if (preloadedTrackId === nextItem.trackId) return;
  const nextTrack = state.tracks.get(nextItem.trackId);
  if (!nextTrack) return;
  preloadedTrackId = nextTrack.id;

  if (nextTrack.isYoutubeStream && nextTrack.youtubeId) {
    // Pre-warm thumbnail only (avoid extra yt-dlp calls)
    if (nextTrack.thumbnail) {
      const img = new Image();
      img.src = nextTrack.thumbnail;
    }
    return;
  }

  const streamUrl = getTrackStreamUrl(nextTrack);
  if (el.mediaPreloader && streamUrl) {
    try {
      el.mediaPreloader.pause();
      el.mediaPreloader.src = streamUrl;
      el.mediaPreloader.load();
    } catch {
      // ignore
    }
  }

  // Warm cover art & auto-lyrics for upcoming MP3 tracks so changeovers are seamless
  const coverUrl = getTrackCoverUrl(nextTrack);
  if (coverUrl) {
    const img = new Image();
    img.src = coverUrl;
  }
  if (nextTrack.mediaType === 'audio' && !nextTrack.isSession && !nextTrack.hasLyrics && state.settings.autoLyricsLookup !== false) {
    fetch(`/api/lyrics/${encodeURIComponent(nextTrack.id)}?auto=1`).catch(() => {});
  }
}

// === PLAYBACK ENGINE ===
async function startPlayback(queueItem, { autoPlay = true } = {}) {
  const track = state.tracks.get(queueItem.trackId);
  if (!track) return;

  cancelCountdown();
  micScoreTracker.reset();
  showScoreCard(null);
  if (autoPlay) {
    bgMusic.syncWithKaraokeState({
      karaokePlaying: true,
      currentTrackId: queueItem.trackId,
      fadeOutSec: 0.45,
    });
  }
  state.current = queueItem;
  state.currentLyrics = { isTimed: false, format: null, lines: [], raw: '' };
  state.activeLyricIndex = -1;
  el.stageEmpty.classList.add('is-hidden');

  // Restore saved Key, Tempo & Vocal Cut for this specific song (or reset to defaults)
  const savedPrefs = state.trackAudioPrefs?.[track.id];
  applyStageAudioPrefs(savedPrefs || { semitones: 0, tempo: 1, vocalCut: 0 }, {
    showToast: Boolean(savedPrefs),
  });

  const histEntry = {
    trackId: track.id,
    title: track.title,
    artist: track.artist,
    format: track.format,
    singer: queueItem.singer || '',
    playedAt: Date.now(),
  };
  state.history.unshift(histEntry);
  if (state.history.length > 50) state.history.pop();
  api('/api/history', { method: 'POST', body: JSON.stringify(histEntry) }).catch(() => {});

  // Direct YouTube Live Stream Mode (Instant Embed — bypasses download limits!)
  if (track.isYoutubeStream && track.youtubeId) {
    state.youtubeMode = 'embed';
    el.mediaPlayer.pause();
    el.mediaPlayer.removeAttribute('src');
    el.mediaPlayer.load();
    el.mediaPlayer.classList.add('is-hidden');
    el.audioStage.classList.add('is-hidden');
    visualizer.stop();
    el.ytStageWrap.classList.remove('is-hidden');
    if (el.ytStageModeLabel) el.ytStageModeLabel.textContent = 'Direct YouTube Stream (No Download)';
    el.timeCurrent.textContent = '0:00';
    el.timeDuration.textContent = track.duration ? formatTime(track.duration) : '0:00';
    el.seekSlider.value = '0';
    el.seekSlider.style.setProperty('--seek-pct', '0%');

    ytStagePlayer.setVolume(audioEngine.volume);
    ytStagePlayer.setMuted(audioEngine.muted);
    ytStagePlayer.setPlaybackRate(audioEngine.tempo || 1);
    ytStagePlayer.load(track.youtubeId, { autoPlay, startSeconds: 0 });

    loadCurrentTrackLyrics(track);
    renderAll();
    preloadNextQueuedTrack();
    broadcastTvState(true);
    return;
  }

  // Standard Local MP4 / MP3 Playback — unload any YouTube stream first
  state.youtubeMode = 'embed';
  ytStagePlayer.unload();
  el.ytStageWrap.classList.add('is-hidden');

  const streamUrl = getTrackStreamUrl(track);
  el.mediaPlayer.src = streamUrl;
  el.mediaPlayer.load();
  audioEngine.setTempo(audioEngine.tempo);

  // Apply Volume Normalization gain if enabled (and lazily analyze once if not cached yet)
  const normEnabled = state.settings.volumeNormalization !== false;
  if (normEnabled && typeof track.normGain === 'number') {
    audioEngine.setNormalizationGain(track.normGain);
  } else {
    audioEngine.setNormalizationGain(1.0);
    if (normEnabled && !track.isSession) {
      api(`/api/tracks/${encodeURIComponent(track.id)}/analyze-loudness`, { method: 'POST' })
        .then((res) => {
          if (res?.track && typeof res.track.normGain === 'number') {
            track.normGain = res.track.normGain;
            track.loudnessDb = res.track.loudnessDb;
            if (state.current?.trackId === track.id && state.settings.volumeNormalization !== false) {
              audioEngine.setNormalizationGain(track.normGain);
            }
          }
        })
        .catch(() => {});
    }
  }

  if (track.mediaType === 'video') {
    el.mediaPlayer.classList.remove('is-hidden');
    el.audioStage.classList.add('is-hidden');
    visualizer.stop();
  } else {
    el.mediaPlayer.classList.add('is-hidden');
    el.audioStage.classList.remove('is-hidden');
    visualizer.start();
    updateAudioStageVisuals(track);
  }

  loadCurrentTrackLyrics(track);

  renderAll();
  preloadNextQueuedTrack();
  broadcastTvState(true);

  if (autoPlay) {
    await audioEngine.ensureRunning();
    try {
      await el.mediaPlayer.play();
    } catch {
      updatePlayButtons();
    }
  }
}

function updateAudioStageVisuals(track) {
  el.stageTitle.textContent = track.title;
  el.stageArtist.textContent = track.artist || 'Local Audio';
  const coverUrl = getTrackCoverUrl(track);
  if (coverUrl) {
    el.coverDisc.innerHTML = `<img src="${escapeHtml(coverUrl)}" alt="" />`;
  } else {
    el.coverDisc.innerHTML = `<svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
  }
}

function playNextFromQueue({ autoPlay = true } = {}) {
  cancelCountdown();
  if (state.queue.length === 0) {
    toast('Queue finished — add more songs to keep singing!');
    updatePlayButtons();
    broadcastTvState(true);
    return;
  }
  const nextIndex = state.queue.findIndex((item) => {
    const track = state.tracks.get(item.trackId);
    return track && track.available !== false;
  });
  if (nextIndex === -1) {
    toast('All queued song files are missing. Open Show Check to review them.', 'error');
    return;
  }
  if (nextIndex > 0) toast('Skipped missing songs. They remain in your queue for recovery.', 'error');
  const [nextItem] = state.queue.splice(nextIndex, 1);
  scheduleQueueSave();
  startPlayback(nextItem, { autoPlay });
}

function handleTrackEnded() {
  updatePlayButtons();

  // Finalize Fun Mic Score Card if Live Mic was used during the performance
  if (state.settings.funScoringEnabled !== false && state.current) {
    const result = micScoreTracker.finalize();
    if (result) {
      const finishedTrack = state.tracks.get(state.current.trackId);
      showScoreCard({
        ...result,
        singer: state.current.singer || '',
        trackTitle: finishedTrack?.title || '',
      });
    }
    micScoreTracker.reset();
  }

  if (state.settings.loopQueue && state.current) {
    state.queue.push({
      queueId: makeId('q'),
      trackId: state.current.trackId,
      singer: state.current.singer || '',
      addedAt: Date.now(),
    });
    scheduleQueueSave();
    renderQueue();
  }

  if (!state.settings.autoAdvance || state.queue.length === 0) {
    bgMusic.syncWithKaraokeState({
      karaokePlaying: false,
      currentTrackId: state.current?.trackId,
      isIntermissionBreak: false,
      advanceTrack: true,
      fadeInSec: 1.0,
    });
    renderHud();
    broadcastTvState(true);
    return;
  }

  const gap = state.settings.bgMusicEnabled
    ? Math.max(1, Number(state.settings.bgMusicBreakSeconds ?? 7))
    : Number(state.settings.countdownSeconds ?? 7);

  if (gap <= 0) {
    playNextFromQueue({ autoPlay: true });
  } else {
    // Fade in the next background song (In Line or Shuffle) for the exact intermission break (default 7s)
    bgMusic.syncWithKaraokeState({
      karaokePlaying: false,
      currentTrackId: state.current?.trackId,
      isIntermissionBreak: true,
      advanceTrack: true,
      fadeInSec: 0.65,
    });
    startCountdown(state.queue[0], gap);
  }
}

// === INTERMISSION COUNTDOWN ===
function startCountdown(nextItem, seconds) {
  cancelCountdown();
  const track = state.tracks.get(nextItem.trackId);
  if (!track) return;

  state.countdown = {
    nextItem,
    total: seconds,
    remaining: seconds,
    paused: false,
    timerId: null,
  };

  renderCountdownOverlay();
  preloadNextQueuedTrack();
  broadcastTvState(true);

  state.countdown.timerId = setInterval(() => {
    if (!state.countdown || state.countdown.paused) return;
    state.countdown.remaining -= 1;
    if (state.countdown.remaining === 1 && state.settings.bgMusicEnabled) {
      // Smoothly fade background song out during the final second before the next queued track starts
      bgMusic.fadeOut(0.9);
    }
    if (state.countdown.remaining <= 0) {
      playNextFromQueue({ autoPlay: true });
    } else {
      renderCountdownOverlay();
      broadcastTvState(true);
    }
  }, 1000);
}

function cancelCountdown() {
  if (state.countdown?.timerId) {
    clearInterval(state.countdown.timerId);
  }
  state.countdown = null;
  el.countdownOverlay.classList.add('is-hidden');
}

function renderCountdownOverlay() {
  if (!state.countdown) {
    el.countdownOverlay.classList.add('is-hidden');
    return;
  }
  const { nextItem, total, remaining, paused } = state.countdown;
  const track = state.tracks.get(nextItem.trackId);
  if (!track) return;

  el.countdownOverlay.classList.remove('is-hidden');
  el.countdownNumber.textContent = String(remaining);
  const progress = total > 0 ? 1 - remaining / total : 0;
  el.countdownArc.style.strokeDashoffset = String(263.9 * progress);
  el.countdownTitle.textContent = track.title;
  el.countdownArtist.textContent = track.artist || '';
  if (nextItem.singer) {
    el.countdownSinger.textContent = `Get ready, ${nextItem.singer}!`;
    el.countdownSinger.style.display = 'inline-flex';
  } else {
    el.countdownSinger.style.display = 'none';
  }
  el.btnCountdownPause.textContent = paused ? 'Resume' : 'Pause';
}

// === LYRICS ===
async function loadCurrentTrackLyrics(track) {
  if (!track) return;
  const sessionLyr = state.sessionLyrics.get(track.id);
  if (sessionLyr?.text) {
    applyLyricsText(sessionLyr.text, sessionLyr.format);
    return;
  }
  if (!track.isSession) {
    try {
      const wantAuto = track.mediaType === 'audio' && state.settings.autoLyricsLookup !== false;
      const suffix = wantAuto ? '?auto=1' : '';
      const data = await api(`/api/lyrics/${encodeURIComponent(track.id)}${suffix}`);
      if (state.current?.trackId !== track.id) return;
      if (data.text) {
        applyLyricsText(data.text, data.format || 'auto');
        if (data.source === 'lrclib') {
          track.hasLyrics = true;
          toast(
            data.synced ? 'Auto-loaded synced lyrics via LRCLIB!' : 'Auto-loaded lyrics via LRCLIB',
            'accent'
          );
        }
        return;
      }
    } catch {
      // ignore
    }
  }
  applyLyricsText('', null);
}

function applyLyricsText(raw, format = 'auto') {
  const parsed = parseLyricsAuto(raw, format);
  state.currentLyrics = { ...parsed, raw: raw || '' };
  state.activeLyricIndex = -1;
  updateLyricsDisplay();
  broadcastTvState(true);
}

function updateLyricsDisplay() {
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  const parsed = state.currentLyrics;
  const hasLines = parsed.lines.length > 0;

  if (!curTrack) {
    el.lyricsStage.innerHTML = '';
    el.videoLyricsOverlay.classList.add('is-hidden');
    el.btnStageAddLyrics.style.display = 'none';
    return;
  }

  const idx = hasLines
    ? getActiveLyricIndex(parsed, getStageCurrentTime(), getStageDuration())
    : -1;

  const isVideoVisible = !el.mediaPlayer.classList.contains('is-hidden') || isYoutubeEmbedActive();
  if (isVideoVisible) {
    el.btnStageAddLyrics.style.display = 'none';
    if (hasLines && idx >= 0) {
      el.videoLyricsOverlay.textContent = parsed.lines[idx].text;
      el.videoLyricsOverlay.classList.remove('is-hidden');
    } else {
      el.videoLyricsOverlay.classList.add('is-hidden');
    }
    state.activeLyricIndex = idx;
    return;
  }

  el.videoLyricsOverlay.classList.add('is-hidden');
  if (!hasLines) {
    el.audioTrackHero.classList.remove('compact');
    el.lyricsStage.innerHTML = '';
    el.btnStageAddLyrics.style.display = 'inline-flex';
    state.activeLyricIndex = -1;
    return;
  }

  el.audioTrackHero.classList.add('compact');
  el.btnStageAddLyrics.style.display = 'none';

  if (idx === state.activeLyricIndex && el.lyricsStage.children.length > 0) return;
  state.activeLyricIndex = idx;

  const focusIdx = Math.max(0, idx);
  const start = Math.max(0, focusIdx - 1);
  const end = Math.min(parsed.lines.length, start + 5);

  let html = '';
  for (let i = start; i < end; i++) {
    let cls = 'lyric-line';
    if (i < idx) cls += ' past';
    else if (i === idx) cls += ' active';
    else if (i === idx + 1) cls += ' next';
    html += `<div class="${cls}">${escapeHtml(parsed.lines[i].text)}</div>`;
  }
  el.lyricsStage.innerHTML = html;
}

// === RENDERING ===
function renderAll() {
  renderPresence();
  renderHud();
  renderHomeShelf();
  renderDownloads();
  renderYoutubeBatches();
  renderQueue();
  renderPlaylists();
  renderLibrary();
  renderHistory();
  renderBgTracksList();
  updatePlayButtons();
}

function renderHomeShelf() {
  if (!el.homeSongShelf) return;
  const defPath = state.defaultFolder?.path || '';
  const folderLabel = defPath ? `Desktop / ${state.defaultFolder.name || 'StageBox Karaoke'}` : 'Desktop / StageBox Karaoke';
  el.homeFolderName.textContent = folderLabel;
  if (el.ytSavePath) el.ytSavePath.textContent = defPath || 'Desktop/StageBox Karaoke';

  const allRaw = [...state.tracks.values()];
  const desktopCount = allRaw.filter((t) => defPath && t.sourceFolder === defPath).length;
  el.homeShelfTitle.textContent = `${folderLabel} • ${allRaw.length} Song${allRaw.length === 1 ? '' : 's'} Ready${desktopCount ? ` (${desktopCount} in Desktop folder)` : ''}`;

  if (allRaw.length === 0) {
    if (el.btnHomeShowAll) el.btnHomeShowAll.style.display = 'none';
    el.homeSongShelf.innerHTML = `
      <div class="home-empty-card">
        <p>
          Drop <strong>MP4</strong> or <strong>MP3</strong> files into <strong>${escapeHtml(folderLabel)}</strong> on your Desktop,
          paste a <strong>YouTube link</strong> above, or press <strong>Cmd/Ctrl + V</strong> to paste copied files.
          Every song added to that folder automatically appears here and on all connected phones!
        </p>
      </div>
    `;
    return;
  }

  // Filter by Home Screen search query
  const q = state.homeSearchQuery.trim().toLowerCase();
  let filtered = q
    ? allRaw.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          (t.fileName || '').toLowerCase().includes(q)
      )
    : [...allRaw];

  // Sort by Recently Added / A-Z / Most Sung
  if (state.homeSort === 'az') {
    filtered.sort((a, b) => a.title.localeCompare(b.title));
  } else if (state.homeSort === 'most-sung') {
    const counts = new Map();
    for (const h of state.history) {
      if (h.trackId) counts.set(h.trackId, (counts.get(h.trackId) || 0) + 1);
    }
    filtered.sort(
      (a, b) =>
        (counts.get(b.id) || 0) - (counts.get(a.id) || 0) ||
        a.title.localeCompare(b.title)
    );
  } else {
    filtered.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  const limit = state.homeShowAll || q ? filtered.length : 24;
  if (el.btnHomeShowAll) {
    if (filtered.length > 24 && !q) {
      el.btnHomeShowAll.style.display = 'inline-flex';
      el.btnHomeShowAll.textContent = state.homeShowAll
        ? 'Show Top 24'
        : `Show All (${filtered.length})`;
    } else {
      el.btnHomeShowAll.style.display = 'none';
    }
  }

  if (filtered.length === 0) {
    el.homeSongShelf.innerHTML = `
      <div class="home-empty-card">
        <p>No songs match "<strong>${escapeHtml(state.homeSearchQuery)}</strong>". Try another search or paste a YouTube link above.</p>
      </div>
    `;
    return;
  }

  el.homeSongShelf.innerHTML = `
    <div class="home-song-grid">
      ${filtered
        .slice(0, limit)
        .map((t) => {
          const fmtClass = t.mediaType === 'video' ? 'mp4' : 'mp3';
          const thumbHtml = getTrackThumbHtml(t);
          return `
            <div class="home-song-card">
              ${thumbHtml}
              <div class="item-meta">
                <div class="item-title" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</div>
                <div class="item-sub">
                  <span class="format-pill ${fmtClass}">${escapeHtml(t.format)}</span>
                  <span class="item-artist">${escapeHtml(t.artist)}</span>
                </div>
              </div>
              <div class="item-actions">
                <button class="btn btn-violet btn-icon" data-home-preview="${escapeHtml(t.id)}" title="Preview video privately">&#128065;</button>
                <button class="btn btn-ghost btn-icon fav-btn ${t.favorite ? 'is-fav' : ''}" data-home-fav="${escapeHtml(t.id)}" title="${t.favorite ? 'Remove from Favorites' : 'Add to Favorites'}">${t.favorite ? '&#9733;' : '&#9734;'}</button>
                <button class="btn btn-cyan btn-sm" data-home-queue="${escapeHtml(t.id)}" title="Add to queue">+ Q</button>
                <button class="btn btn-ghost btn-icon" data-home-play="${escapeHtml(t.id)}" title="Play now">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                </button>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderYoutubeAuthUi() {
  if (el.ytBrowserAuth) el.ytBrowserAuth.value = state.youtubeBrowserAuth || '';
  if (el.ytAuthStatusPill) {
    if (state.youtubeSignedIn) {
      el.ytAuthStatusPill.textContent = '✓ Signed in (StageBox)';
      el.ytAuthStatusPill.style.background = 'rgba(34, 197, 94, 0.16)';
      el.ytAuthStatusPill.style.borderColor = 'rgba(34, 197, 94, 0.45)';
      el.ytAuthStatusPill.style.color = '#86efac';
    } else if (state.youtubeBrowserAuth) {
      el.ytAuthStatusPill.textContent = `Browser: ${state.youtubeBrowserAuth}`;
      el.ytAuthStatusPill.style.background = '';
      el.ytAuthStatusPill.style.borderColor = '';
      el.ytAuthStatusPill.style.color = '';
    } else {
      el.ytAuthStatusPill.textContent = 'Not signed in';
      el.ytAuthStatusPill.style.background = 'rgba(255, 255, 255, 0.06)';
      el.ytAuthStatusPill.style.borderColor = 'var(--border)';
      el.ytAuthStatusPill.style.color = 'var(--text-secondary)';
    }
  }
  if (el.btnYtSignIn) {
    el.btnYtSignIn.textContent = 'Open YouTube in Browser';
  }
  if (el.btnYtSignOut) {
    el.btnYtSignOut.style.display = state.youtubeSignedIn ? 'inline-flex' : 'none';
  }
}

async function triggerYoutubeSignIn() {
  if (window.stageboxDesktop?.youtubeSignIn) {
    await window.stageboxDesktop.youtubeSignIn();
    toast('Opened YouTube in your browser — export cookies.txt, then click "Import cookies.txt…".', 'accent');
    return;
  }
  window.open('https://www.youtube.com/', '_blank', 'noopener,noreferrer');
}

function renderDownloads() {
  const jobs = state.downloads || [];
  const activeCount = jobs.filter((j) => j.status === 'preparing' || j.status === 'downloading' || j.status === 'processing').length;
  if (el.badgeDownloads) {
    el.badgeDownloads.textContent = String(activeCount);
    el.badgeDownloads.style.display = activeCount > 0 ? 'inline-block' : 'none';
  }

  const buildJobHtml = (j) => {
    const statusText =
      j.status === 'done'
        ? '✓ Saved to Desktop Folder'
        : j.status === 'error'
          ? j.needsSignIn ? 'YouTube asked for sign-in' : `Error: ${j.error || 'Failed'}`
          : j.status === 'processing'
            ? 'Finishing…'
            : `${j.progress || 0}%`;
    const statusColor =
      j.status === 'done'
        ? '#46eeeb'
        : j.status === 'error'
          ? '#ff7a9c'
          : 'var(--accent-gold)';
    let actions = '';
    if (j.status === 'done' && j.trackId && state.tracks.has(j.trackId)) {
      actions = `<button class="btn btn-cyan btn-sm" data-dl-queue="${escapeHtml(j.trackId)}" style="height:24px;font-size:11px">+ Queue</button>`;
    } else if (j.status === 'error') {
      actions = [
        j.needsSignIn
          ? `<button class="btn btn-primary btn-sm" data-dl-import-cookies="1" style="height:24px;font-size:11px">Import cookies.txt</button>`
          : '',
        j.url
          ? `<button class="btn btn-cyan btn-sm" data-dl-stream="${escapeHtml(j.url)}" style="height:24px;font-size:11px">&#9654; Stream</button>`
          : '',
        j.url
          ? `<button class="btn btn-secondary btn-sm" data-dl-retry-url="${escapeHtml(j.url)}" data-dl-retry-fmt="${escapeHtml(j.format || 'mp4')}" style="height:24px;font-size:11px">Retry</button>`
          : '',
      ].join('');
    }

    return `
      <div class="dl-job-card ${escapeHtml(j.status)}">
        <div class="dl-job-top">
          <span class="dl-job-title">[${escapeHtml((j.format || 'mp4').toUpperCase())}] ${escapeHtml(j.title)}</span>
          <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;flex-wrap:wrap">
            <span style="font-size:11.5px;font-weight:700;color:${statusColor}">${escapeHtml(statusText)}</span>
            ${actions}
          </div>
        </div>
        ${
          j.status !== 'done' && j.status !== 'error'
            ? `<div class="dl-bar-track"><div class="dl-bar-fill" style="width:${Math.max(4, j.progress || 0)}%"></div></div>`
            : ''
        }
      </div>
    `;
  };

  if (el.homeDownloadsStrip) {
    const stripJobs = jobs.filter((j) => j.status !== 'done' || Date.now() - j.updatedAt < 45000).slice(0, 2);
    el.homeDownloadsStrip.innerHTML = stripJobs.map(buildJobHtml).join('');
  }

  if (el.ytJobsList) {
    const singleJobs = jobs.filter((job) => !job.batchId);
    el.ytJobsList.innerHTML = singleJobs.length
      ? singleJobs.map(buildJobHtml).join('')
      : `<div style="padding:16px;text-align:center;font-size:12.5px;color:var(--text-muted)">No recent single-video downloads.</div>`;
  }
}

async function openDefaultKaraokeFolder() {
  if (window.stageboxDesktop?.openKaraokeFolder) {
    await window.stageboxDesktop.openKaraokeFolder();
    return;
  }
  try {
    await api('/api/folder/open-default', { method: 'POST' });
  } catch (err) {
    toast(err.message || 'Could not open Desktop folder', 'error');
  }
}

async function submitYoutubeDownload({ url, format = 'mp4', quality = '1080', autoQueue = true }) {
  const clean = String(url || '').trim();
  if (!clean) {
    toast('Paste a YouTube video link first', 'error');
    return false;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.searchParams.has('list') || /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/videos)?\/?$/.test(parsed.pathname) || parsed.pathname === '/playlist') {
      el.ytCollectionUrl.value = clean;
      openModal('modal-youtube');
      await loadYoutubeCollection();
      return false;
    }
  } catch {
    // Let the server explain invalid single-video links.
  }
  try {
    const res = await api('/api/youtube/download', {
      method: 'POST',
      body: JSON.stringify({
        url: clean,
        format,
        quality,
        autoQueue,
        singer: getDefaultSinger(),
      }),
    });
    if (res.jobs) {
      state.downloads = res.jobs;
      renderDownloads();
    }
    toast('Downloading to Desktop/StageBox Karaoke…', 'accent');
    return true;
  } catch (err) {
    toast(err.message || 'Could not start download', 'error');
    return false;
  }
}

async function loadYoutubeCollection(append = false) {
  const link = el.ytCollectionUrl.value.trim();
  if (!link) return toast('Paste a playlist or channel link first', 'error');
  const previous = append ? state.youtubeCollection : null;
  if (append && !previous?.hasMore) return;
  const chunk = append ? previous.chunk + 1 : 1;
  if (!append) {
    el.btnYtCollectionPreview.disabled = true;
    el.btnYtCollectionPreview.textContent = 'Loading…';
    el.ytCollectionPreview.innerHTML = '<p class="tip-line">Counting and loading videos. Large channels may take a minute…</p>';
  } else {
    const button = el.ytCollectionPreview.querySelector('[data-collection-load-more]');
    if (button) { button.disabled = true; button.textContent = 'Loading next part…'; }
  }
  try {
    const data = await api(`/api/youtube/collection?url=${encodeURIComponent(link)}&chunk=${chunk}`);
    if (append) {
      const known = new Set(previous.videos.map((video) => video.id));
      const added = data.collection.videos.filter((video) => !known.has(video.id));
      previous.videos.push(...added);
      previous.chunk = chunk;
      previous.hasMore = data.collection.hasMore && added.length > 0;
      previous.loadedCount = previous.videos.length;
      previous.totalCount = data.collection.totalCount ?? previous.totalCount;
      state.youtubeCollectionPage = Math.floor((previous.videos.length - added.length) / previous.pageSize) + 1;
      if (!added.length) toast('No more new videos were found in this collection', 'accent');
    } else {
      state.youtubeCollection = data.collection;
      state.youtubeCollectionPage = 1;
      state.youtubeSelectedIds = new Set();
      state.youtubeCollectionRights = false;
    }
    el.ytCollectionUrl.value = data.collection.url;
    renderYoutubeCollection();
  } catch (err) {
    if (append) {
      toast(err.message || 'Could not load more videos', 'error');
      renderYoutubeCollection();
    } else {
      state.youtubeCollection = null;
      el.ytCollectionPreview.innerHTML = `<p class="tip-line" style="color:#ff8aa8">${escapeHtml(err.message || 'Could not load videos')}</p>`;
    }
  } finally {
    if (!append) {
      el.btnYtCollectionPreview.disabled = false;
      el.btnYtCollectionPreview.textContent = 'Show videos';
    }
  }
}

function renderYoutubeCollection() {
  const collection = state.youtubeCollection;
  if (!collection) return;
  const reviewedVideos = reviewCollectionVideos(collection.videos);
  const duplicateCount = reviewedVideos.filter((video) => video.duplicateType).length;
  const pageCount = Math.max(1, Math.ceil(collection.videos.length / collection.pageSize));
  state.youtubeCollectionPage = Math.max(1, Math.min(pageCount, state.youtubeCollectionPage));
  const start = (state.youtubeCollectionPage - 1) * collection.pageSize;
  const pageVideos = reviewedVideos.slice(start, start + collection.pageSize);
  const countLabel = collection.totalCount === null
    ? `At least ${collection.loadedCount} videos`
    : `${collection.totalCount} video${collection.totalCount === 1 ? '' : 's'} total`;
  el.ytCollectionPreview.innerHTML = `
    <div class="yt-collection-head">
      <div><strong>${escapeHtml(collection.title)}</strong><span>${collection.kind === 'channel' ? 'Channel' : 'Playlist'} · ${countLabel} · ${collection.loadedCount} loaded</span></div>
      <div class="yt-collection-actions"><button type="button" class="btn btn-secondary btn-sm" data-collection-select="page">Select this page</button><button type="button" class="btn btn-secondary btn-sm" data-collection-select="all">Select all loaded</button><button type="button" class="btn btn-secondary btn-sm" data-collection-select="remove-duplicates" ${duplicateCount ? '' : 'disabled'}>Remove duplicates</button><button type="button" class="btn btn-ghost btn-sm" data-collection-select="none">Clear</button></div>
    </div>
    <p class="yt-duplicate-summary">${duplicateCount ? `${duplicateCount.toLocaleString()} possible duplicate${duplicateCount === 1 ? '' : 's'} found in the loaded videos. Remove duplicates from your selection before downloading, or keep a different version if you prefer.` : 'No duplicate songs found in the loaded videos.'}</p>
    <div class="yt-collection-videos">${pageVideos.length ? pageVideos.map((video) => `
      <label class="yt-collection-video${video.duplicateType ? ' is-possible-duplicate' : ''}"><input type="checkbox" data-collection-id="${escapeHtml(video.id)}" ${state.youtubeSelectedIds.has(video.id) ? 'checked' : ''} />
        <span class="yt-video-title">${escapeHtml(video.title)}${video.duplicateType ? `<em class="yt-duplicate-badge">${escapeHtml({ saved: 'Already saved', queued: 'Already queued', library: 'In your library', collection: 'Repeat in this list' }[video.duplicateType] || 'Possible duplicate')}</em>` : ''}</span><small>${video.duration ? formatTime(video.duration) : ''}</small></label>`).join('') : '<p class="tip-line">No videos on this page.</p>'}</div>
    <div class="yt-collection-footer">
      <div class="yt-collection-actions"><button type="button" class="btn btn-secondary btn-sm" data-collection-page="${state.youtubeCollectionPage - 1}" ${state.youtubeCollectionPage <= 1 ? 'disabled' : ''}>Previous 50</button><span class="tip-line">Page ${state.youtubeCollectionPage} of ${pageCount}</span><button type="button" class="btn btn-secondary btn-sm" data-collection-page="${state.youtubeCollectionPage + 1}" ${state.youtubeCollectionPage >= pageCount ? 'disabled' : ''}>Next 50</button></div>
      ${collection.hasMore ? `<button type="button" class="btn btn-cyan btn-sm" data-collection-load-more="true">Load next 2,000 videos</button>` : ''}
      <span id="yt-collection-selected-count" class="tip-line">${state.youtubeSelectedIds.size} selected</span>
      <label class="yt-rights"><input id="yt-collection-rights" type="checkbox" ${state.youtubeCollectionRights ? 'checked' : ''} /> I have permission to download these videos.</label>
      <button type="button" class="btn btn-primary btn-sm" id="btn-yt-collection-start">Queue selected MP4s</button>
    </div>`;
}

function renderYoutubeBatches() {
  if (!el.ytBatchesList) return;
  el.ytBatchesList.innerHTML = (state.downloadBatches || []).map((batch) => {
    const finished = batch.done + batch.skipped + batch.failed;
    const current = (batch.currentTitles || []).filter(Boolean).join(' · ');
    const actions = `${batch.status === 'running' ? `<button type="button" class="btn btn-secondary btn-sm" data-batch-cancel="${escapeHtml(batch.id)}">Pause after current videos</button>` : ''}
      ${['paused', 'error'].includes(batch.status) && batch.pending ? `<button type="button" class="btn btn-cyan btn-sm" data-batch-resume="${escapeHtml(batch.id)}">Resume ${batch.pending} remaining</button>` : ''}
      ${batch.status === 'queued' && !state.downloadBatches.some((item) => item.status === 'running' || item.status === 'stopping') ? `<button type="button" class="btn btn-cyan btn-sm" data-batch-resume="${escapeHtml(batch.id)}">Start this group</button>` : ''}
      ${batch.failed && !['running', 'stopping'].includes(batch.status) ? `<button type="button" class="btn btn-secondary btn-sm" data-batch-retry-all="${escapeHtml(batch.id)}">Retry ${batch.failed} failed</button>` : ''}
      ${!['running', 'stopping'].includes(batch.status) ? `<button type="button" class="btn btn-ghost btn-sm" data-batch-remove="${escapeHtml(batch.id)}">Remove result</button>` : ''}`;
    return `<div class="yt-batch-card"><div class="yt-collection-head"><div><strong>${escapeHtml(batch.title)}</strong><span>${finished}/${batch.total} handled · ${batch.done} saved · ${batch.skipped} already saved · ${batch.failed} failed · ${batch.quality}p · ${batch.parallel} at once</span></div>
      <div class="yt-collection-actions">${actions}</div></div>
      <p class="tip-line" style="margin:5px 0 0">${escapeHtml(batch.status === 'done' ? 'Finished' : batch.status === 'queued' ? 'Waiting for earlier downloads' : batch.status === 'paused' ? 'Paused — ready to resume' : batch.status === 'stopping' ? 'Pausing after current videos…' : batch.status === 'error' ? 'Stopped with an error' : batch.cooldownSec ? `Pausing ${batch.cooldownSec}s before next video to stay gentle with YouTube…` : current || 'Starting…')}${batch.error ? ` · ${escapeHtml(batch.error)}` : ''}</p>
      <div class="dl-bar-track"><div class="dl-bar-fill" style="width:${Math.max(3, Math.round(finished / batch.total * 100))}%"></div></div>
      ${batch.failedItems?.length ? `<details class="yt-failed-list"><summary>${batch.failedItems.length} could not download — view and retry</summary>${batch.failedItems.map((item) => `<div class="yt-failed-item"><div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.error || 'Download failed')}</small></div><button type="button" class="btn btn-secondary btn-sm" data-batch-retry-one="${escapeHtml(batch.id)}" data-video-id="${escapeHtml(item.id)}" ${['running', 'stopping'].includes(batch.status) ? 'disabled' : ''}>Retry</button></div>`).join('')}</details>` : ''}</div>`;
  }).join('');
}

async function streamYoutubeItem(item, { playNow = true, playNext = false, autoQueue = false } = {}) {
  const payload = typeof item === 'string'
    ? { url: item, singer: getDefaultSinger(), autoQueue, playNext }
    : {
        videoId: item.id || item.videoId || '',
        url: item.url || '',
        title: item.title || '',
        artist: item.channel || item.artist || '',
        duration: item.duration || null,
        thumbnail: item.thumbnail || '',
        singer: getDefaultSinger(),
        autoQueue,
        playNext,
      };
  try {
    toast(playNow ? 'Starting direct YouTube stream…' : 'Adding YouTube stream to Queue…', 'accent');
    const res = await api('/api/youtube/stream-track', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.state) applyServerState(res.state);
    const track = res.track;
    if (!track) throw new Error('Could not prepare YouTube stream');
    state.tracks.set(track.id, track);
    if (playNow) {
      closeModal('modal-youtube');
      closePreviewModal();
      playTrackNow(track.id);
    } else {
      toast(`Added "${track.title}" (Direct Stream) to ${playNext ? 'Up Next' : 'Queue'}`, 'accent');
      if (!state.current && !state.countdown && state.queue.length > 0) {
        playNextFromQueue({ autoPlay: true });
      }
    }
    return track;
  } catch (err) {
    toast(err.message || 'Could not start YouTube stream', 'error');
    return null;
  }
}

function renderYoutubeResultsInto(container, results, sourceTag) {
  if (!container) return;
  if (!results.length) {
    container.innerHTML = `<div style="padding:18px;text-align:center;font-size:13px;color:var(--text-muted)">No YouTube results found.</div>`;
    return;
  }
  const isDock = sourceTag === 'dock';
  container.innerHTML = results
    .map((r, idx) => {
      const dur = r.duration ? formatTime(r.duration) : '';
      if (isDock) {
        return `
          <div class="yt-live-row" data-yt-source="${sourceTag}" data-yt-idx="${idx}">
            <img class="yt-live-thumb" src="${escapeHtml(r.thumbnail)}" loading="lazy" alt="" data-yt-preview="${idx}" title="Click to preview video privately" onerror="this.style.display='none'" />
            <div class="song-row-title-text">
              <div class="song-row-title">${escapeHtml(r.title)}</div>
              <div class="item-sub">
                <span class="format-pill yt">YT</span>
                <span class="item-artist">${escapeHtml(r.channel)}</span>
              </div>
            </div>
            <span class="song-row-dur">${dur}</span>
            <div class="song-row-actions">
              <button class="btn btn-violet btn-sm" type="button" data-yt-preview="${idx}" title="Watch muted preview without playing on Stage or TV">&#128065; Preview</button>
              <button class="btn btn-primary btn-sm" type="button" data-yt-stream-now="${idx}" title="Stream directly now (no download required)">&#9654; Stream</button>
              <button class="btn btn-cyan btn-sm" type="button" data-yt-stream-queue="${idx}" title="Add live stream to Queue (no download required)">+ Q Stream</button>
              <button class="btn btn-secondary btn-sm" type="button" data-yt-dl-url="${escapeHtml(r.url)}" data-yt-dl-fmt="mp4" title="Download MP4 file to Desktop folder">&#8595; MP4</button>
              <button class="btn btn-ghost btn-sm" type="button" data-yt-dl-url="${escapeHtml(r.url)}" data-yt-dl-fmt="mp3" title="Download MP3 audio">&#8595; MP3</button>
            </div>
          </div>
        `;
      }
      return `
        <div class="yt-result-row" data-yt-source="${sourceTag}" data-yt-idx="${idx}">
          <img class="yt-result-thumb" src="${escapeHtml(r.thumbnail)}" loading="lazy" alt="" data-yt-preview="${idx}" style="cursor:pointer" title="Preview video privately" onerror="this.style.display='none'" />
          <div class="item-meta">
            <div class="item-title wrap-title" title="${escapeHtml(r.title)}">${escapeHtml(r.title)}</div>
            <div class="item-sub">
              <span class="item-artist">${escapeHtml(r.channel)}</span>
              ${dur ? `<span>&bull; ${dur}</span>` : ''}
            </div>
          </div>
          <div class="item-actions" style="flex-wrap:wrap;justify-content:flex-end">
            <button class="btn btn-violet btn-sm" type="button" data-yt-preview="${idx}" title="Watch muted video preview">&#128065;</button>
            <button class="btn btn-primary btn-sm" type="button" data-yt-stream-now="${idx}" title="Stream directly without downloading">Stream</button>
            <button class="btn btn-cyan btn-sm" type="button" data-yt-stream-queue="${idx}" title="Add stream to Queue">+ Q</button>
            <button class="btn btn-secondary btn-sm" type="button" data-yt-dl-url="${escapeHtml(r.url)}" data-yt-dl-fmt="mp4" title="Download MP4 video">MP4</button>
            <button class="btn btn-ghost btn-sm" type="button" data-yt-dl-url="${escapeHtml(r.url)}" data-yt-dl-fmt="mp3" title="Download MP3 audio">MP3</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function runYoutubeSearch(query, { target = 'modal' } = {}) {
  const clean = String(query || '').trim();
  if (!clean) {
    toast('Type a song name or artist to search YouTube', 'error');
    return;
  }
  const isDock = target === 'dock';
  const container = isDock ? el.dockYtResults : el.ytSearchResults;
  const button = isDock ? el.btnDockYtSearch : el.btnYtSearch;
  if (!container) return;
  if (button) {
    button.disabled = true;
    button.textContent = 'Searching…';
  }
  container.innerHTML = `<div style="padding:18px;text-align:center;font-size:13px;color:var(--text-secondary)">Searching YouTube for "${escapeHtml(clean)}"…</div>`;
  try {
    const data = await api(`/api/youtube/search?q=${encodeURIComponent(clean)}&limit=10`);
    const results = data.results || [];
    if (isDock) state.dockYtResults = results;
    else state.modalYtResults = results;
    renderYoutubeResultsInto(container, results, target);
  } catch (err) {
    container.innerHTML = `<div style="padding:14px;text-align:center;font-size:13px;color:#ff8aa8">${escapeHtml(err.message || 'Search failed')}</div>`;
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = isDock ? 'Search YouTube' : 'Search';
    }
  }
}

// === PRIVATE VIDEO PREVIEW / CUE MODAL (NEVER SENT TO TV) ===
function syncPreviewMuteButton() {
  if (!el.btnPreviewMute) return;
  el.btnPreviewMute.textContent = state.previewMuted ? '🔇 Muted (Safe)' : '🔊 Sound On';
  el.btnPreviewMute.className = `btn btn-sm ${state.previewMuted ? 'btn-cyan' : 'btn-primary'}`;
}

function sendPreviewIframeCommand(func, args = []) {
  if (!el.previewIframe?.contentWindow) return;
  try {
    el.previewIframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
  } catch {
    // ignore
  }
}

function openTrackPreview(trackId) {
  const track = state.tracks.get(trackId);
  if (!track) return;
  if (track.isYoutubeStream && track.youtubeId) {
    return openYoutubePreview({
      id: track.youtubeId,
      title: track.title,
      channel: track.artist,
      duration: track.duration,
      thumbnail: track.thumbnail,
      url: track.youtubeUrl || `https://www.youtube.com/watch?v=${track.youtubeId}`,
      existingTrackId: track.id,
    });
  }
  if (track.available === false) {
    toast('This song file is missing on disk.', 'error');
    return;
  }

  state.previewTarget = { type: 'local', trackId: track.id };
  state.previewMuted = true;
  syncPreviewMuteButton();

  el.previewFormat.textContent = track.format || 'MEDIA';
  el.previewFormat.className = `format-pill ${track.mediaType === 'video' ? 'mp4' : 'mp3'}`;
  el.previewTitle.textContent = track.title;
  el.previewArtist.textContent = `${track.artist || 'Local Track'}${track.duration ? ` • ${formatTime(track.duration)}` : ''}`;

  el.previewIframe.src = 'about:blank';
  el.previewIframe.classList.add('is-hidden');
  el.previewActionsLocal.style.display = 'flex';
  el.previewActionsYoutube.style.display = 'none';
  el.previewControlsBar.style.display = 'flex';

  el.previewVideo.muted = true;
  el.previewVideo.src = getTrackStreamUrl(track);
  el.previewVideo.load();

  if (track.mediaType === 'video') {
    el.previewAudioPlaceholder.classList.add('is-hidden');
    el.previewVideo.classList.remove('is-hidden');
  } else {
    el.previewAudioTitle.textContent = track.title;
    el.previewAudioPlaceholder.classList.remove('is-hidden');
    el.previewVideo.classList.remove('is-hidden');
    el.previewVideo.style.maxHeight = '54px';
  }
  if (track.mediaType === 'video') {
    el.previewVideo.style.maxHeight = '';
  }

  openModal('modal-preview');
  el.previewVideo.play().catch(() => {});
}

function openYoutubePreview(ytItem) {
  if (!ytItem) return;
  const videoId = ytItem.id || ytItem.videoId;
  if (!videoId) return;
  state.previewTarget = { type: 'youtube', ...ytItem, id: videoId };
  state.previewMuted = true;
  syncPreviewMuteButton();

  el.previewVideo.pause();
  el.previewVideo.removeAttribute('src');
  el.previewVideo.load();
  el.previewVideo.classList.add('is-hidden');
  el.previewAudioPlaceholder.classList.add('is-hidden');

  el.previewFormat.textContent = 'YT';
  el.previewFormat.className = 'format-pill yt';
  el.previewTitle.textContent = ytItem.title || `YouTube (${videoId})`;
  el.previewArtist.textContent = `${ytItem.channel || 'YouTube'}${ytItem.duration ? ` • ${formatTime(ytItem.duration)}` : ''}`;

  const params = new URLSearchParams({
    enablejsapi: '1',
    autoplay: '1',
    mute: '1',
    rel: '0',
    playsinline: '1',
    modestbranding: '1',
  });
  if (window.location?.origin && window.location.origin.startsWith('http')) {
    params.set('origin', window.location.origin);
  }
  el.previewIframe.src = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
  el.previewIframe.classList.remove('is-hidden');

  el.previewControlsBar.style.display = 'flex';
  el.previewActionsLocal.style.display = 'none';
  el.previewActionsYoutube.style.display = 'flex';
  openModal('modal-preview');
}

function closePreviewModal() {
  state.previewTarget = null;
  if (el.previewVideo) {
    el.previewVideo.pause();
    el.previewVideo.removeAttribute('src');
    el.previewVideo.load();
    el.previewVideo.style.maxHeight = '';
  }
  if (el.previewIframe) {
    el.previewIframe.src = 'about:blank';
  }
  el.modalPreview?.classList.remove('open');
}

function updatePlayButtons() {
  const playing = isStagePlaying();
  el.iconPlay.style.display = playing ? 'none' : 'block';
  el.iconPause.style.display = playing ? 'block' : 'none';
  el.coverDisc.classList.toggle('spinning', playing);
  el.queueEqBars.classList.toggle('playing', playing);
}

function renderHud() {
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  if (curTrack) {
    const fmtClass = curTrack.isYoutubeStream ? 'yt' : curTrack.mediaType === 'video' ? 'mp4' : 'mp3';
    el.hudNow.classList.remove('is-hidden');
    el.hudFormat.textContent = curTrack.format;
    el.hudFormat.className = `format-pill ${fmtClass}`;
    el.hudTrackLabel.textContent = `${curTrack.title} — ${curTrack.artist}`;

    if (state.current.singer) {
      el.hudSinger.textContent = `🎤 ${state.current.singer}`;
      el.hudSinger.style.display = 'inline-flex';
    } else {
      el.hudSinger.style.display = 'none';
    }

    el.miniFormat.style.display = 'inline-flex';
    el.miniFormat.textContent = curTrack.format;
    el.miniFormat.className = `format-pill ${fmtClass}`;
    el.miniTitle.textContent = curTrack.title;
    el.miniArtist.textContent = state.current.singer
      ? `${curTrack.artist} • Singer: ${state.current.singer}`
      : curTrack.artist;
  } else {
    el.hudNow.classList.add('is-hidden');
    el.miniFormat.style.display = 'none';
    el.miniTitle.textContent = 'No track playing';
    el.miniArtist.textContent = 'Select a song from the playlist below or stream from YouTube';
  }

  const nextItem = state.queue[0];
  const nextTrack = nextItem ? state.tracks.get(nextItem.trackId) : null;
  if (nextTrack) {
    el.hudUpnext.classList.remove('is-hidden');
    el.hudNextLabel.textContent = nextItem.singer
      ? `${nextItem.singer}: ${nextTrack.title}`
      : nextTrack.title;
  } else {
    el.hudUpnext.classList.add('is-hidden');
  }
}

const SINGER_COLORS = ['#ff2e63', '#08d9d6', '#8b5cf6', '#f59e0b', '#10b981', '#ec4899', '#3b82f6'];
function getSingerAvatarHtml(singer) {
  if (!singer) return '';
  let hash = 0;
  for (let i = 0; i < singer.length; i++) hash = (hash * 31 + singer.charCodeAt(i)) | 0;
  const color = SINGER_COLORS[Math.abs(hash) % SINGER_COLORS.length];
  const initial = singer.trim().charAt(0).toUpperCase() || '?';
  return `<span class="singer-avatar" style="background:${color}">${escapeHtml(initial)}</span>`;
}

function isPendingRequestVisible(r) {
  return r && (r.type === 'youtube' || state.tracks.has(r.trackId));
}

function renderRequests() {
  if (!el.requestsBox || !el.requestsList) return;
  const pending = (state.requests || []).filter(isPendingRequestVisible);
  if (pending.length === 0) {
    el.requestsBox.classList.add('is-hidden');
    el.requestsList.innerHTML = '';
    return;
  }
  el.requestsBox.classList.remove('is-hidden');
  if (el.requestsTitle) {
    el.requestsTitle.textContent = `Guest Song Requests (${pending.length})`;
  }
  el.requestsList.innerHTML = pending
    .map((req) => {
      const isYt = req.type === 'youtube';
      const tr = !isYt ? state.tracks.get(req.trackId) : null;
      if (!isYt && !tr) return '';
      const title = isYt ? req.title || `YouTube (${req.youtubeId})` : tr.title;
      const artist = isYt ? req.artist || 'YouTube Stream' : tr.artist;
      const fmtClass = isYt ? 'yt' : tr.mediaType === 'video' ? 'mp4' : 'mp3';
      const fmtLabel = isYt ? 'YT STREAM' : tr.format;
      const approveLabel = isYt ? '&#10003; Stream' : '&#10003; Approve';
      return `
        <div class="request-row">
          <div class="item-meta">
            <div class="item-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
            <div class="item-sub">
              <span class="format-pill ${fmtClass}">${escapeHtml(fmtLabel)}</span>
              <span class="item-artist">${escapeHtml(artist)}</span>
              ${req.singer ? `<span class="singer-chip">${getSingerAvatarHtml(req.singer)} ${escapeHtml(req.singer)}</span>` : ''}
            </div>
          </div>
          <div class="item-actions">
            <button class="btn btn-cyan btn-sm" data-req-approve="${escapeHtml(req.requestId)}" title="${isYt ? 'Approve and queue as YouTube stream' : 'Approve and add to Queue'}">${approveLabel}</button>
            <button class="btn btn-secondary btn-sm" data-req-next="${escapeHtml(req.requestId)}" title="Approve as Play Next">&uarr;</button>
            <button class="btn btn-ghost btn-icon" data-req-reject="${escapeHtml(req.requestId)}" title="Reject request">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderQueue() {
  const reqCount = (state.requests || []).filter(isPendingRequestVisible).length;
  el.badgeQueue.textContent = reqCount > 0 ? `${state.queue.length}+${reqCount}` : String(state.queue.length);
  renderRequests();
  preloadNextQueuedTrack();

  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  if (curTrack) {
    el.queueNowCard.classList.remove('is-hidden');
    el.queueNowTitle.textContent = curTrack.title;
    el.queueNowArtist.textContent = curTrack.artist;
    el.queueNowFormat.textContent = curTrack.format;
    el.queueNowFormat.className = `format-pill ${curTrack.isYoutubeStream ? 'yt' : curTrack.mediaType === 'video' ? 'mp4' : 'mp3'}`;
    if (state.current.singer) {
      el.queueNowSinger.textContent = `🎤 ${state.current.singer}`;
      el.queueNowSinger.style.display = 'inline-flex';
    } else {
      el.queueNowSinger.style.display = 'none';
    }
  } else {
    el.queueNowCard.classList.add('is-hidden');
  }

  const totalSec = state.queue.reduce((acc, q) => {
    const t = state.tracks.get(q.trackId);
    return acc + (t?.duration || 0);
  }, 0);
  el.queueTotalTime.textContent = totalSec > 0 ? formatTotalDuration(totalSec) : '';

  if (state.queue.length === 0) {
    el.queueList.innerHTML = `
      <div class="list-empty">
        <h4>Your queue is empty</h4>
        <p>Add songs privately from <strong>Library</strong> or <strong>Playlists</strong> — guests on your HDMI TV won't see what's coming next.</p>
        <div style="display:flex;gap:8px">
          <button class="btn btn-secondary btn-sm" id="btn-empty-goto-lib">Browse Library</button>
          <button class="btn btn-secondary btn-sm" id="btn-empty-goto-pl">Playlists</button>
        </div>
      </div>
    `;
    document.getElementById('btn-empty-goto-lib')?.addEventListener('click', () => switchTab('library'));
    document.getElementById('btn-empty-goto-pl')?.addEventListener('click', () => switchTab('playlists'));
    return;
  }

  el.queueList.innerHTML = state.queue
    .map((item, idx) => {
      const track = state.tracks.get(item.trackId);
      if (!track) return '';
      const fmtClass = track.isYoutubeStream ? 'yt' : track.mediaType === 'video' ? 'mp4' : 'mp3';
      const durText = track.duration ? formatTime(track.duration) : '';
      const singerHtml = item.singer
        ? `<button class="singer-chip" data-action="edit-singer" data-qid="${item.queueId}" title="Click to change singer">${getSingerAvatarHtml(item.singer)} ${escapeHtml(item.singer)}</button>`
        : `<button class="singer-chip add-singer" data-action="edit-singer" data-qid="${item.queueId}" title="Assign singer name">+ Singer</button>`;

      return `
        <div class="queue-item ${track.available === false ? 'queue-item-missing' : ''}" draggable="true" data-qid="${item.queueId}" data-index="${idx}">
          <span class="drag-handle" title="Drag to reorder">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/>
              <circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/>
              <circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/>
            </svg>
          </span>
          <span class="queue-pos">${String(idx + 1).padStart(2, '0')}</span>
          <div class="item-meta">
            <div class="item-title" title="${escapeHtml(track.title)}">${escapeHtml(track.title)}</div>
            <div class="item-sub">
              <span class="format-pill ${fmtClass}">${escapeHtml(track.format)}</span>
              <span class="item-artist">${escapeHtml(track.artist)}</span>
              ${durText ? `<span>&bull; ${durText}</span>` : ''}
              ${track.available === false ? '<span class="missing-badge">File missing</span>' : ''}
              ${singerHtml}
            </div>
          </div>
          <div class="item-actions">
            <button class="btn btn-ghost btn-icon" data-action="preview-track" data-tid="${escapeHtml(track.id)}" title="Preview video privately (not shown on TV)">&#128065;</button>
            <button class="btn btn-ghost btn-icon" data-action="play-now" data-qid="${item.queueId}" title="Play right now">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
            </button>
            ${
              idx > 0
                ? `<button class="btn btn-ghost btn-icon" data-action="move-top" data-index="${idx}" title="Move to top (Play Next)">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="17 11 12 6 7 11"/><polyline points="17 18 12 13 7 18"/></svg>
                  </button>`
                : ''
            }
            <button class="btn btn-ghost btn-icon" data-action="remove" data-qid="${item.queueId}" title="Remove from queue">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  wireQueueDragAndDrop();
}

function renderSidebarPlaylists() {
  if (!el.sidebarPlaylistsList) return;
  if (state.playlists.length === 0) {
    el.sidebarPlaylistsList.innerHTML = `<div style="padding: 6px 8px; font-size: 11.5px; color: var(--text-muted)">Create a playlist above</div>`;
    return;
  }
  el.sidebarPlaylistsList.innerHTML = state.playlists
    .map((pl) => {
      const isActive = state.activeTab === 'playlists' && state.activePlaylistId === pl.id;
      const isPinned = Boolean(state.tvQrOverlay?.active && state.tvQrOverlay.playlistId === pl.id);
      return `
        <div class="sidebar-pl-row">
          <button class="sidebar-item ${isActive ? 'active' : ''}" type="button" data-sidebar-pl="${escapeHtml(pl.id)}" title="${escapeHtml(pl.name)} (${pl.items.length} songs)">
            <span class="sidebar-item-text">📋 ${escapeHtml(pl.name)}</span>
            <span class="sidebar-count">${pl.items.length}</span>
          </button>
          <button class="sidebar-pl-qr-btn ${isPinned ? 'pinned' : ''}" type="button" data-pl-qr="${escapeHtml(pl.id)}" title="${isPinned ? 'QR code currently shown on HDMI TV (click to manage)' : 'Show QR code for this playlist so guests can scan & pick songs'}">QR</button>
        </div>
      `;
    })
    .join('');
}

function renderPlaylists() {
  el.badgePlaylists.textContent = String(state.playlists.length);
  renderSidebarPlaylists();

  if (!state.activePlaylistId) {
    el.playlistsOverview.classList.remove('is-hidden');
    el.playlistDetail.classList.add('is-hidden');

    if (state.playlists.length === 0) {
      el.playlistsList.innerHTML = `
        <div class="list-empty">
          <h4>No Playlists Yet</h4>
          <p>Create named playlists (e.g., <em>90s Classics</em>, <em>Party Hits</em>) in the sidebar to organize songs in full width.</p>
        </div>
      `;
      return;
    }

    el.playlistsList.innerHTML = state.playlists
      .map((pl) => {
        const count = pl.items.length;
        const totalSec = pl.items.reduce(
          (acc, it) => acc + (state.tracks.get(it.trackId)?.duration || 0),
          0
        );
        const dur = totalSec > 0 ? ` • ${formatTotalDuration(totalSec)}` : '';
        return `
          <div class="playlist-card">
            <div class="playlist-card-main" data-pl-open="${escapeHtml(pl.id)}">
              <div class="item-title">${escapeHtml(pl.name)}</div>
              <div class="item-sub">${count} song${count === 1 ? '' : 's'}${dur}</div>
            </div>
            <div class="item-actions">
              <button class="btn ${state.tvQrOverlay?.active && state.tvQrOverlay.playlistId === pl.id ? 'btn-primary' : 'btn-violet'} btn-sm" data-pl-qr="${escapeHtml(pl.id)}" title="Show QR code for guests to scan & pick songs">📱 QR</button>
              <button class="btn btn-cyan btn-sm" data-pl-append="${escapeHtml(pl.id)}" title="Add playlist songs to queue">+ Queue</button>
              <button class="btn btn-ghost btn-icon" data-pl-play="${escapeHtml(pl.id)}" title="Replace queue and play playlist">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              </button>
              <button class="btn btn-ghost btn-icon" data-pl-open="${escapeHtml(pl.id)}" title="Organize playlist">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            </div>
          </div>
        `;
      })
      .join('');
    return;
  }

  // Full-Width Detail View for Selected Playlist
  const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
  if (!pl) {
    state.activePlaylistId = null;
    renderPlaylists();
    return;
  }

  el.playlistsOverview.classList.add('is-hidden');
  el.playlistDetail.classList.remove('is-hidden');
  el.plDetailTitle.textContent = pl.name;
  const totalSec = pl.items.reduce((acc, it) => acc + (state.tracks.get(it.trackId)?.duration || 0), 0);
  el.plDetailMeta.textContent = `${pl.items.length} song${pl.items.length === 1 ? '' : 's'}${totalSec > 0 ? ` • ${formatTotalDuration(totalSec)}` : ''}`;

  // Populate quick-add track selector (cap at 500 options for responsiveness if library is huge; users can also add directly from the full-width Library table!)
  const allTracks = [...state.tracks.values()].sort((a, b) => a.title.localeCompare(b.title));
  el.plAddTrackSelect.innerHTML =
    `<option value="">+ Add song from Library…</option>` +
    allTracks
      .slice(0, 600)
      .map(
        (t) =>
          `<option value="${escapeHtml(t.id)}">[${escapeHtml(t.format)}] ${escapeHtml(t.title)} — ${escapeHtml(t.artist)}</option>`
      )
      .join('');

  if (pl.items.length === 0) {
    el.plItemsList.innerHTML = `
      <div class="list-empty">
        <h4>Playlist "${escapeHtml(pl.name)}" is empty</h4>
        <p>Pick songs above, drag songs from <strong>All Songs</strong> onto this playlist in the sidebar, or click <strong>+ List</strong> on any song.</p>
      </div>
    `;
    return;
  }

  el.plItemsList.innerHTML = pl.items
    .map((it, idx) => {
      const track = state.tracks.get(it.trackId);
      if (!track) return '';
      const fmtClass = track.isYoutubeStream ? 'yt' : track.mediaType === 'video' ? 'mp4' : 'mp3';
      const durText = track.duration ? formatTime(track.duration) : '';
      return `
        <div class="song-row" draggable="true" data-pl-index="${idx}" data-tid="${escapeHtml(track.id)}">
          <span class="song-row-idx">
            <span class="drag-handle" title="Drag to reorder">⋮⋮</span>
            ${String(idx + 1).padStart(2, '0')}
          </span>
          <span class="song-row-fmt"><span class="format-pill ${fmtClass}">${escapeHtml(track.format)}</span></span>
          <div class="song-row-title-cell">
            ${getTrackThumbHtml(track)}
            <div class="song-row-title-text">
              <div class="song-row-title">${escapeHtml(track.title)}</div>
            </div>
          </div>
          <span class="song-row-artist">${escapeHtml(track.artist)}</span>
          <span class="song-row-dur">${durText}</span>
          <div class="song-row-actions">
            <button class="btn btn-violet btn-sm" type="button" data-pl-item-preview="${escapeHtml(track.id)}" title="Watch video privately">&#128065; Preview</button>
            <button class="btn btn-cyan btn-sm" type="button" data-pl-item-queue="${escapeHtml(track.id)}" title="Add to Queue">+ Q</button>
            <button class="btn btn-primary btn-icon" type="button" data-pl-item-play="${escapeHtml(track.id)}" title="Play now">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
            </button>
            <button class="btn btn-ghost btn-icon" type="button" data-pl-item-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="Move up">&uarr;</button>
            <button class="btn btn-ghost btn-icon" type="button" data-pl-item-down="${idx}" ${idx === pl.items.length - 1 ? 'disabled' : ''} title="Move down">&darr;</button>
            <button class="btn btn-ghost btn-icon" type="button" data-pl-item-remove="${idx}" title="Remove from playlist">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');

  wirePlaylistDragAndDrop(pl);
}

function buildPlayCountMap() {
  const counts = new Map();
  for (const h of state.history) {
    if (h.trackId) counts.set(h.trackId, (counts.get(h.trackId) || 0) + 1);
  }
  return counts;
}

function getFilteredLibraryTracks() {
  const q = state.searchQuery.trim().toLowerCase();
  const activeTag = state.activeTagFilter.trim().toLowerCase();
  const folderFilter = state.folderFilter || '';
  const playCounts =
    state.formatFilter === 'smart:popular' ||
    state.formatFilter === 'smart:unplayed' ||
    state.librarySort === 'most-sung'
      ? buildPlayCountMap()
      : null;

  const list = [...state.tracks.values()].filter((t) => {
    if (folderFilter && t.sourceFolder !== folderFilter) return false;
    if (state.formatFilter === 'favorites' && !t.favorite) return false;
    else if (state.formatFilter === 'youtube' && !t.isYoutubeStream) return false;
    else if (state.formatFilter === 'video' && (t.mediaType !== 'video' || t.isYoutubeStream)) return false;
    else if (state.formatFilter === 'audio' && t.mediaType !== 'audio') return false;
    else if (state.formatFilter === 'smart:popular' && !(playCounts.get(t.id) > 0)) return false;
    else if (state.formatFilter === 'smart:unplayed' && (playCounts.get(t.id) > 0)) return false;
    else if (state.formatFilter === 'smart:short' && !(Number(t.duration) > 0 && Number(t.duration) <= 180)) return false;
    else if (state.formatFilter === 'smart:has-lyrics' && !t.hasLyrics) return false;
    else if (state.formatFilter === 'smart:missing-lyrics' && !(t.mediaType === 'audio' && !t.hasLyrics)) return false;
    if (activeTag) {
      const tags = Array.isArray(t.tags) ? t.tags.map((x) => x.toLowerCase()) : [];
      if (!tags.includes(activeTag)) return false;
    }
    if (!q) return true;
    const tagMatch = Array.isArray(t.tags) && t.tags.some((tg) => tg.toLowerCase().includes(q));
    return (
      t.title.toLowerCase().includes(q) ||
      (t.artist || '').toLowerCase().includes(q) ||
      (t.fileName || '').toLowerCase().includes(q) ||
      tagMatch
    );
  });

  if (state.formatFilter === 'smart:popular') {
    list.sort((a, b) => (playCounts.get(b.id) || 0) - (playCounts.get(a.id) || 0) || a.title.localeCompare(b.title));
  } else if (state.formatFilter === 'smart:short') {
    list.sort((a, b) => (a.duration || 9999) - (b.duration || 9999) || a.title.localeCompare(b.title));
  } else if (state.librarySort === 'recent') {
    list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  } else if (state.librarySort === 'artist') {
    list.sort((a, b) => (a.artist || '').localeCompare(b.artist || '') || a.title.localeCompare(b.title));
  } else if (state.librarySort === 'most-sung') {
    list.sort((a, b) => (playCounts.get(b.id) || 0) - (playCounts.get(a.id) || 0) || a.title.localeCompare(b.title));
  } else {
    list.sort((a, b) => a.title.localeCompare(b.title));
  }
  return list;
}

function updateSelectedTrackBar() {
  if (!el.selectedTrackBar) return;
  const track = state.selectedTrackId ? state.tracks.get(state.selectedTrackId) : null;
  if (!track) {
    el.selectedTrackBar.classList.add('is-hidden');
    return;
  }
  el.selectedTrackBar.classList.remove('is-hidden');
  el.selectedTrackTitle.textContent = track.title;
  el.selectedTrackArtist.textContent = track.artist ? `— ${track.artist}` : '';
}

function buildLibraryRowHtml(track, idx, bgTrackSet) {
  const fmtClass = track.isYoutubeStream ? 'yt' : track.mediaType === 'video' ? 'mp4' : 'mp3';
  const durText = track.duration ? formatTime(track.duration) : '';
  const sessionBadge = track.isSession
    ? `<button class="format-pill session" data-action="save-disk" data-tid="${track.id}" title="Save locally so this track is also visible on remote devices & playlists">SAVE</button>`
    : '';
  const lyrDot = track.hasLyrics
    ? `<span title="Lyrics available" style="color: var(--accent-cyan); font-weight: 700; font-size: 10.5px">LRC</span>`
    : '';
  const inBg = bgTrackSet.has(track.id);
  const isSelected = state.selectedTrackId === track.id;
  const isPlaying = state.current?.trackId === track.id;
  const thumbHtml = getTrackThumbHtml(track);
  const tagsHtml = (Array.isArray(track.tags) ? track.tags : [])
    .map((tg) => `<span class="tag-pill">#${escapeHtml(tg)}</span>`)
    .join('');

  return `
    <div class="song-row ${isSelected ? 'selected' : ''} ${isPlaying ? 'is-playing' : ''}" draggable="true" data-tid="${track.id}" data-drag-tid="${track.id}">
      <span class="song-row-idx">${idx + 1}</span>
      <span class="song-row-fmt"><span class="format-pill ${fmtClass}">${escapeHtml(track.format)}</span></span>
      <div class="song-row-title-cell">
        ${thumbHtml}
        <div class="song-row-title-text">
          <div class="song-row-title" title="${escapeHtml(track.fileName || track.title)}">${escapeHtml(track.title)}</div>
          ${sessionBadge || lyrDot || tagsHtml ? `<div class="song-row-badges">${sessionBadge}${lyrDot}${tagsHtml}</div>` : ''}
        </div>
      </div>
      <span class="song-row-artist" title="${escapeHtml(track.artist)}">${escapeHtml(track.artist)}</span>
      <span class="song-row-dur">${durText}</span>
      <div class="song-row-actions">
        <button class="btn btn-violet btn-sm" type="button" data-action="preview" data-tid="${track.id}" title="Watch video privately without playing on Stage or TV">&#128065; Preview</button>
        <button class="btn btn-cyan btn-sm" type="button" data-action="enqueue" data-tid="${track.id}" title="Add to end of Queue">+ Queue</button>
        <button class="btn btn-secondary btn-sm" type="button" data-action="play-next" data-tid="${track.id}" title="Insert at top of Queue">Next</button>
        <button class="btn btn-primary btn-icon" type="button" data-action="play-now" data-tid="${track.id}" title="Play immediately on Stage">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
        </button>
        <button class="btn btn-ghost btn-icon" type="button" data-action="add-playlist" data-tid="${track.id}" title="Add to a Playlist">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1">
            <line x1="4" y1="6" x2="14" y2="6" />
            <line x1="4" y1="12" x2="14" y2="12" />
            <line x1="4" y1="18" x2="10" y2="18" />
            <line x1="18" y1="12" x2="18" y2="20" />
            <line x1="14" y1="16" x2="22" y2="16" />
          </svg>
        </button>
        <button class="btn btn-ghost btn-icon fav-btn ${track.favorite ? 'is-fav' : ''}" type="button" data-action="toggle-fav" data-tid="${track.id}" title="${track.favorite ? 'Remove from Favorites' : 'Add to Favorites'}">${track.favorite ? '&#9733;' : '&#9734;'}</button>
        <button class="btn btn-ghost btn-icon ${inBg ? 'btn-active' : ''}" type="button" data-action="toggle-bg" data-tid="${track.id}" title="${inBg ? 'Remove from Background Music' : 'Add to Background Music'}">&#9835;</button>
        <button class="btn btn-ghost btn-icon" type="button" data-action="edit-meta" data-tid="${track.id}" title="Edit title, artist &amp; tags">&#9998;</button>
      </div>
    </div>
  `;
}

function renderLibrary() {
  const allVals = [...state.tracks.values()];
  el.badgeLibrary.textContent = String(allVals.length);
  if (el.badgeFavorites) el.badgeFavorites.textContent = String(allVals.filter((t) => t.favorite).length);
  if (el.badgeVideo) el.badgeVideo.textContent = String(allVals.filter((t) => t.mediaType === 'video' && !t.isYoutubeStream).length);
  if (el.badgeAudio) el.badgeAudio.textContent = String(allVals.filter((t) => t.mediaType === 'audio').length);

  // Update Smart Auto-Playlist badge counts
  const playCounts = buildPlayCountMap();
  const popularCount = allVals.filter((t) => playCounts.get(t.id) > 0).length;
  const shortCount = allVals.filter((t) => Number(t.duration) > 0 && Number(t.duration) <= 180).length;
  const hasLyricsCount = allVals.filter((t) => t.hasLyrics).length;
  const missingMp3LyricsCount = allVals.filter((t) => t.mediaType === 'audio' && !t.hasLyrics).length;
  const bPop = document.getElementById('badge-smart-popular');
  const bUnp = document.getElementById('badge-smart-unplayed');
  const bShort = document.getElementById('badge-smart-short');
  const bHas = document.getElementById('badge-smart-has-lyrics');
  const bMiss = document.getElementById('badge-smart-missing-lyrics');
  if (bPop) bPop.textContent = String(popularCount);
  if (bUnp) bUnp.textContent = String(allVals.length - popularCount);
  if (bShort) bShort.textContent = String(shortCount);
  if (bHas) bHas.textContent = String(hasLyricsCount);
  if (bMiss) bMiss.textContent = String(missingMp3LyricsCount);
  const smartLyricsBar = document.getElementById('smart-lyrics-bar');
  if (smartLyricsBar) {
    smartLyricsBar.classList.toggle('is-hidden', state.formatFilter !== 'smart:missing-lyrics');
  }

  if (state.folders.length > 0) {
    el.foldersBar.classList.remove('is-hidden');
    el.foldersBar.innerHTML = state.folders
      .map(
        (f) => `
          <span class="folder-tag ${state.folderFilter === f.path ? 'active' : ''}" data-filter-folder="${escapeHtml(f.path)}" title="${escapeHtml(f.path)} (click to filter)">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${f.isDefault ? '🏠' : '📁'} ${escapeHtml(f.name)} (${f.trackCount})</span>
            ${
              f.isDefault
                ? `<button data-open-default-folder="1" title="Open Desktop Karaoke folder" style="color:var(--accent-cyan);font-size:10.5px;font-weight:700">Open</button>`
                : `<button data-remove-folder="${escapeHtml(f.path)}" title="Unlink folder">&times;</button>`
            }
          </span>
        `
      )
      .join('');
  } else {
    el.foldersBar.classList.add('is-hidden');
  }

  // Render clickable Tag filter chips if any tracks have tags
  if (el.tagFilterBar) {
    const tagCounts = new Map();
    for (const t of allVals) {
      for (const tg of Array.isArray(t.tags) ? t.tags : []) {
        tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
      }
    }
    const allTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (allTags.length > 0) {
      el.tagFilterBar.classList.remove('is-hidden');
      el.tagFilterBar.innerHTML =
        `<button class="tag-filter-chip ${!state.activeTagFilter ? 'active' : ''}" data-tag-filter="">All Tags</button>` +
        allTags
          .map(
            ([tg, cnt]) =>
              `<button class="tag-filter-chip ${state.activeTagFilter.toLowerCase() === tg.toLowerCase() ? 'active' : ''}" data-tag-filter="${escapeHtml(tg)}">#${escapeHtml(tg)} (${cnt})</button>`
          )
          .join('');
    } else {
      state.activeTagFilter = '';
      el.tagFilterBar.classList.add('is-hidden');
    }
  }

  updateSelectedTrackBar();

  const tracks = getFilteredLibraryTracks();
  if (el.libraryCountStatus) {
    el.libraryCountStatus.textContent = `${tracks.length} song${tracks.length === 1 ? '' : 's'}`;
  }
  if (el.btnClearLibSearch) {
    el.btnClearLibSearch.style.display = state.searchQuery ? 'inline-block' : 'none';
  }

  if (tracks.length === 0) {
    const emptyMsg =
      state.tracks.size === 0
        ? 'Import local MP4 or MP3 files, link a folder, or switch to YouTube Live to stream karaoke directly.'
        : 'No tracks match your current search or filter.';
    el.libraryList.innerHTML = `
      <div class="list-empty">
        <h4>${state.tracks.size === 0 ? 'No Local Songs Yet' : 'No Matching Songs'}</h4>
        <p>${emptyMsg}</p>
        ${
          state.tracks.size === 0
            ? `<div style="display:flex;gap:8px;margin-top:6px">
                <button class="btn btn-primary btn-sm" id="lib-empty-import">Import Files</button>
                <button class="btn btn-secondary btn-sm" id="lib-empty-folder">Link Folder</button>
              </div>`
            : `<button class="btn btn-cyan btn-sm" id="lib-empty-yt-search">Search "${escapeHtml(state.searchQuery)}" on YouTube Live</button>`
        }
      </div>
    `;
    document.getElementById('lib-empty-import')?.addEventListener('click', triggerImportFiles);
    document.getElementById('lib-empty-folder')?.addEventListener('click', openFolderModal);
    document.getElementById('lib-empty-yt-search')?.addEventListener('click', () => {
      const q = state.searchQuery.trim();
      switchTab('youtube-live');
      if (el.dockYtSearchInput) el.dockYtSearchInput.value = q;
      if (q) runYoutubeSearch(q, { target: 'dock' });
    });
    return;
  }

  const bgTrackSet = new Set(Array.isArray(state.settings.bgMusicTracks) ? state.settings.bgMusicTracks : []);
  const visibleSlice = tracks.slice(0, state.libraryRenderLimit);
  const remaining = tracks.length - visibleSlice.length;

  el.libraryList.innerHTML =
    visibleSlice.map((track, idx) => buildLibraryRowHtml(track, idx, bgTrackSet)).join('') +
    (remaining > 0
      ? `<div class="song-list-load-more"><button class="btn btn-secondary btn-sm" type="button" id="btn-load-more-songs">Showing ${visibleSlice.length} of ${tracks.length} songs — Load ${Math.min(200, remaining)} more</button></div>`
      : '');
}

function renderHistory() {
  el.badgeHistory.textContent = String(state.history.length);
  if (!state.history.length) {
    el.historyList.innerHTML = `
      <div class="list-empty">
        <h4>No Songs Performed Yet</h4>
        <p>Songs you sing will appear here so you can easily encore your favorites.</p>
      </div>
    `;
    return;
  }

  el.historyList.innerHTML = state.history
    .map((h, idx) => {
      const canRequeue = h.trackId && state.tracks.has(h.trackId);
      const fmtClass = h.format === 'YT' ? 'yt' : h.format === 'MP4' || h.format === 'M4V' || h.format === 'WEBM' ? 'mp4' : 'mp3';
      return `
        <div class="song-row">
          <span class="song-row-idx">${idx + 1}</span>
          <span class="song-row-fmt"><span class="format-pill ${fmtClass}">${escapeHtml(h.format)}</span></span>
          <div class="song-row-title-cell">
            <div class="song-row-title-text">
              <div class="song-row-title">${escapeHtml(h.title)}</div>
            </div>
          </div>
          <span class="song-row-artist">
            ${escapeHtml(h.artist)}
            ${h.singer ? `<span class="singer-chip" style="margin-left:6px">🎤 ${escapeHtml(h.singer)}</span>` : ''}
          </span>
          <span class="song-row-dur"></span>
          <div class="song-row-actions">
            ${
              canRequeue
                ? `<button class="btn btn-violet btn-sm" type="button" data-action="preview" data-tid="${h.trackId}">&#128065; Preview</button>
                   <button class="btn btn-cyan btn-sm" type="button" data-action="requeue" data-tid="${h.trackId}" data-singer="${escapeHtml(h.singer || '')}">+ Encore</button>
                   <button class="btn btn-primary btn-icon" type="button" data-action="play-now" data-tid="${h.trackId}" title="Play now"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg></button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');
}

// === DRAG-AND-DROP REORDERING (QUEUE & PLAYLISTS) ===
let dragSrcIndex = null;
function wireQueueDragAndDrop() {
  const rows = el.queueList.querySelectorAll('.queue-item');
  rows.forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      dragSrcIndex = Number(row.dataset.index);
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragSrcIndex));
    });
    row.addEventListener('dragend', () => {
      dragSrcIndex = null;
      rows.forEach((r) => r.classList.remove('dragging', 'drag-over'));
    });
    row.addEventListener('dragover', (e) => {
      if (dragSrcIndex === null) return;
      e.preventDefault();
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', (e) => {
      if (dragSrcIndex === null) return;
      e.preventDefault();
      e.stopPropagation();
      const targetIndex = Number(row.dataset.index);
      row.classList.remove('drag-over');
      moveQueueItem(dragSrcIndex, targetIndex);
    });
  });
}

let plDragSrcIndex = null;
function wirePlaylistDragAndDrop(pl) {
  const rows = el.plItemsList.querySelectorAll('.song-row[data-pl-index]');
  rows.forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      plDragSrcIndex = Number(row.dataset.plIndex);
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', () => {
      plDragSrcIndex = null;
      rows.forEach((r) => r.classList.remove('dragging', 'drag-over'));
    });
    row.addEventListener('dragover', (e) => {
      if (plDragSrcIndex === null) return;
      e.preventDefault();
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', (e) => {
      if (plDragSrcIndex === null) return;
      e.preventDefault();
      e.stopPropagation();
      const targetIndex = Number(row.dataset.plIndex);
      row.classList.remove('drag-over');
      if (plDragSrcIndex === targetIndex) return;
      const reordered = [...pl.items];
      const [moved] = reordered.splice(plDragSrcIndex, 1);
      reordered.splice(targetIndex, 0, moved);
      pl.items = reordered;
      renderPlaylists();
      updatePlaylistItems(pl.id, reordered);
    });
  });
}

// === BROWSER DOCK VIEW SWITCHER ===
function switchTab(tabName) {
  // Queue is always visible in the top-right panel; keep bottom dock on library/playlists/youtube-live/history
  if (tabName === 'queue') {
    el.queueList?.scrollTo?.({ top: 0, behavior: 'smooth' });
    return;
  }
  state.activeTab = tabName;
  document.querySelectorAll('.browser-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `pane-${tabName}`);
  });
  document.querySelectorAll('.sidebar-item[data-browser-view]').forEach((btn) => {
    const view = btn.dataset.browserView;
    const preset = btn.dataset.filterPreset;
    let active = false;
    if (view === 'library' && tabName === 'library') {
      active = preset === state.formatFilter && !state.folderFilter;
    } else if (view === tabName) {
      active = true;
    }
    btn.classList.toggle('active', active);
  });
  renderSidebarPlaylists();
}

// === DEVICES & HDMI TV MODAL ===
function renderDisplayBanner(info) {
  if (!el.tvDisplayBanner) return;
  if (!window.stageboxDesktop?.getDisplays) {
    el.tvDisplayBanner.style.display = 'none';
    if (el.btnOpenDisplaySettings) el.btnOpenDisplaySettings.style.display = 'none';
    return;
  }
  if (el.btnOpenDisplaySettings) el.btnOpenDisplaySettings.style.display = 'inline-flex';
  el.tvDisplayBanner.style.display = 'block';
  if (info?.hasExternal) {
    el.tvDisplayBanner.className = 'display-banner ok';
    el.tvDisplayBanner.innerHTML = `<strong>&#10003; Separate HDMI TV Detected:</strong> ${escapeHtml(info.externalLabel || 'External Display')}. Clicking <strong>Open HDMI TV</strong> sends only the karaoke stage fullscreen to the TV with no mouse cursor, menu bar, or queue.`;
  } else {
    el.tvDisplayBanner.className = 'display-banner warn';
    el.tvDisplayBanner.innerHTML = `<strong>Mirror Mode / Single Screen Detected:</strong> Only 1 display is active right now. If your TV is plugged in and showing your mouse or Mirror icon, click <strong>Display Settings</strong> and change your TV from <em>Mirror</em> to <strong>Extended display</strong> — then click <strong>Open HDMI TV</strong>.`;
  }
}

async function refreshDisplayBanner() {
  if (!window.stageboxDesktop?.getDisplays) return;
  try {
    const info = await window.stageboxDesktop.getDisplays();
    renderDisplayBanner(info);
  } catch {
    // ignore
  }
}

async function refreshAudioOutputs() {
  if (!el.audioOutputSelect) return;
  const saved = state.settings.audioOutputDeviceId || '';
  if (!navigator.mediaDevices?.enumerateDevices) {
    el.audioOutputSelect.innerHTML = `<option value="">System Default Audio Output</option>`;
    return;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === 'audiooutput');
    const seen = new Set();
    const opts = [`<option value="">System Default Audio Output</option>`];
    for (const d of outputs) {
      if (!d.deviceId || d.deviceId === 'default' || seen.has(d.deviceId)) continue;
      seen.add(d.deviceId);
      const label = d.label || `Audio Output ${seen.size}`;
      opts.push(`<option value="${escapeHtml(d.deviceId)}">${escapeHtml(label)}</option>`);
    }
    el.audioOutputSelect.innerHTML = opts.join('');
    el.audioOutputSelect.value = saved;
    if (el.audioOutputSelect.value !== saved) el.audioOutputSelect.value = '';
  } catch {
    el.audioOutputSelect.innerHTML = `<option value="">System Default Audio Output</option>`;
  }
}

async function openDevicesModal() {
  openModal('modal-devices');
  syncSettingsUi();
  renderPresence();
  refreshDisplayBanner();
  refreshAudioOutputs();
  try {
    const net = await api('/api/network');
    el.remoteUrlInput.value = net.remoteUrl || `${window.location.origin}/remote`;
    el.viewUrlInput.value = net.viewUrl || `${window.location.origin}/remote?view=1`;
    if (net.viewQrSvg) {
      el.remoteQrBox.innerHTML = net.viewQrSvg;
    } else {
      el.remoteQrBox.textContent = 'Open URL';
    }
    if (net.presence) {
      state.presence = net.presence;
      renderPresence();
    }
  } catch {
    el.remoteUrlInput.value = `${window.location.origin}/remote`;
    el.viewUrlInput.value = `${window.location.origin}/remote?view=1`;
  }
}

async function openTvWindow() {
  if (window.stageboxDesktop?.openTvWindow) {
    try {
      const res = await window.stageboxDesktop.openTvWindow();
      setTimeout(() => broadcastTvState(true), 450);
      if (res?.onExternalDisplay) {
        toast(`HDMI TV Stage opened fullscreen on ${res.displayLabel || 'External Display'}!`, 'accent');
      } else {
        toast('Mirror/single screen detected — switch TV to Extended Display in Display Settings for true TV-only fullscreen.', 'error');
      }
      return;
    } catch {
      // fall back to window.open
    }
  }
  window.open('/tv', 'stagebox-tv', 'width=1280,height=720');
  setTimeout(() => broadcastTvState(true), 450);
}

async function copyInputText(inputEl, label) {
  try {
    await navigator.clipboard.writeText(inputEl.value);
    toast(`Copied ${label} URL!`, 'accent');
  } catch {
    inputEl.select();
    document.execCommand?.('copy');
    toast(`Copied ${label} URL!`, 'accent');
  }
}

// === FOLDER BROWSER MODAL ===
async function openFolderModal() {
  if (window.stageboxDesktop?.pickFolder) {
    el.btnNativeMacFiles.style.display = 'inline-flex';
    el.btnNativeMacFiles.textContent =
      window.stageboxDesktop.platform === 'win32'
        ? 'Choose Folder in Explorer…'
        : 'Choose Folder in Finder…';
  }
  openModal('modal-folder');
  await browseFolder(state.browsePath || '');
}

async function browseFolder(targetPath) {
  try {
    const q = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
    const data = await api(`/api/fs/browse${q}`);
    state.browsePath = data.current;
    state.browseParent = data.parent;

    el.folderCurrentPath.textContent = data.current;
    el.folderMediaCount.textContent = `${data.mediaCount} track${data.mediaCount === 1 ? '' : 's'} here`;
    el.btnFolderUp.disabled = !data.parent;

    if (data.quickLocations) {
      el.quickLocations.innerHTML = data.quickLocations
        .map(
          (loc) =>
            `<button class="btn btn-secondary btn-sm" data-quick-path="${escapeHtml(loc.path)}">${escapeHtml(loc.name)}</button>`
        )
        .join('');
    }

    if (!data.folders.length) {
      el.folderBrowserList.innerHTML = `<div style="padding: 18px; text-align: center; font-size: 13px; color: var(--text-muted)">No subfolders inside this directory</div>`;
    } else {
      el.folderBrowserList.innerHTML = data.folders
        .map(
          (f) => `
            <button class="folder-row" data-browse-path="${escapeHtml(f.path)}">
              <span>📁</span>
              <span>${escapeHtml(f.name)}</span>
            </button>
          `
        )
        .join('');
    }
  } catch (err) {
    toast(err.message || 'Could not browse folder', 'error');
  }
}

async function confirmLinkCurrentFolder() {
  if (!state.browsePath) return;
  el.btnConfirmLinkFolder.disabled = true;
  el.btnConfirmLinkFolder.textContent = 'Scanning…';
  try {
    const data = await api('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ path: state.browsePath }),
    });
    applyServerState(data.state);
    closeModal('modal-folder');
    switchTab('library');
    toast(
      `Linked "${data.folder.name}" — found ${data.totalInFolder} media track${data.totalInFolder === 1 ? '' : 's'}!`,
      'accent'
    );
  } catch (err) {
    toast(err.message || 'Could not link folder', 'error');
  } finally {
    el.btnConfirmLinkFolder.disabled = false;
    el.btnConfirmLinkFolder.textContent = 'Link This Folder';
  }
}

async function pickNativeMacFiles() {
  if (window.stageboxDesktop?.pickFolder) {
    const folderPath = await window.stageboxDesktop.pickFolder();
    if (!folderPath) return;
    try {
      const data = await api('/api/folders', {
        method: 'POST',
        body: JSON.stringify({ path: folderPath }),
      });
      applyServerState(data.state);
      closeModal('modal-folder');
      switchTab('library');
      toast(
        `Linked "${data.folder.name}" — found ${data.totalInFolder} media track${data.totalInFolder === 1 ? '' : 's'}!`,
        'accent'
      );
    } catch (err) {
      toast(err.message || 'Could not link folder', 'error');
    }
    return;
  }
  toast('Opening Finder file picker…');
  try {
    const data = await api('/api/import/native', {
      method: 'POST',
      body: JSON.stringify({ mode: 'files' }),
    });
    if (data.cancelled) return;
    applyServerState(data.state);
    closeModal('modal-folder');
    if (data.addedCount > 0) {
      toast(`Linked ${data.addedCount} local track${data.addedCount > 1 ? 's' : ''} directly from disk!`, 'accent');
      switchTab('library');
    }
  } catch (err) {
    toast(err.message || 'Native Finder picker failed — use Import MP4/MP3 instead', 'error');
  }
}

// === LYRICS EDITOR MODAL ===
function openLyricsModal() {
  if (!state.current) {
    toast('Play a song first to edit or sync its lyrics');
    return;
  }
  const track = state.tracks.get(state.current.trackId);
  if (!track) return;
  el.lyricsModalTitle.textContent = `Lyrics — ${track.title}`;
  el.lyricsEditorTextarea.value = state.currentLyrics.raw || '';
  openModal('modal-lyrics');
}

function stampCurrentTimeInEditor() {
  const ta = el.lyricsEditorTextarea;
  const stamp = formatLrcTimestamp(getStageCurrentTime());
  const val = ta.value;
  const pos = ta.selectionStart ?? 0;
  const lineStart = val.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
  const lineEndIdx = val.indexOf('\n', lineStart);
  const lineEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
  const currentLine = val.slice(lineStart, lineEnd);
  const stripped = currentLine.replace(/^(\[\d{1,3}:\d{2}(?:[.,]\d{1,3})?\])+/, '').trimStart();
  const updated = val.slice(0, lineStart) + `${stamp}${stripped}` + val.slice(lineEnd);
  ta.value = updated;
  const nextLineStart = lineStart + stamp.length + stripped.length + 1;
  ta.focus();
  ta.setSelectionRange(
    Math.min(nextLineStart, ta.value.length),
    Math.min(nextLineStart, ta.value.length)
  );
}

async function saveLyricsFromModal() {
  if (!state.current) return;
  const track = state.tracks.get(state.current.trackId);
  if (!track) return;
  const text = el.lyricsEditorTextarea.value.trim();

  if (track.isSession) {
    if (text) state.sessionLyrics.set(track.id, { text, format: 'auto' });
    else state.sessionLyrics.delete(track.id);
    track.hasLyrics = Boolean(text);
  } else {
    try {
      await api(`/api/lyrics/${encodeURIComponent(track.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ text, format: 'auto' }),
      });
      track.hasLyrics = Boolean(text);
    } catch (err) {
      toast(err.message || 'Could not save lyrics', 'error');
      return;
    }
  }

  applyLyricsText(text, 'auto');
  renderLibrary();
  closeModal('modal-lyrics');
  toast(text ? 'Lyrics saved!' : 'Lyrics cleared', 'accent');
}

// === MODAL HELPERS ===
function openModal(id) {
  document.getElementById(id)?.classList.add('open');
}

function closeModal(id) {
  if (id === 'modal-preview') {
    closePreviewModal();
    return;
  }
  document.getElementById(id)?.classList.remove('open');
}

// === MEDIA ELEMENT EVENTS ===
el.mediaPlayer.addEventListener('play', () => {
  audioEngine.ensureRunning();
  bgMusic.syncWithKaraokeState({ karaokePlaying: true, currentTrackId: state.current?.trackId });
  updatePlayButtons();
  broadcastTvState(true);
});

el.mediaPlayer.addEventListener('pause', () => {
  // Ignore the implicit pause fired right before 'ended' so handleTrackEnded owns intermission transitions
  if (!el.mediaPlayer.ended) {
    bgMusic.syncWithKaraokeState({ karaokePlaying: false, currentTrackId: state.current?.trackId });
  }
  updatePlayButtons();
  broadcastTvState(true);
});

el.mediaPlayer.addEventListener('loadedmetadata', () => {
  const dur = el.mediaPlayer.duration;
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;

  if (curTrack && curTrack.mediaType === 'video' && el.mediaPlayer.videoWidth === 0) {
    el.mediaPlayer.classList.add('is-hidden');
    el.audioStage.classList.remove('is-hidden');
    updateAudioStageVisuals(curTrack);
    visualizer.start();
    updateLyricsDisplay();
  }

  if (Number.isFinite(dur) && dur > 0) {
    el.timeDuration.textContent = formatTime(dur);
    if (curTrack && !curTrack.duration) {
      curTrack.duration = dur;
      renderQueue();
      renderLibrary();
      if (!curTrack.isSession) {
        api(`/api/tracks/${encodeURIComponent(curTrack.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ duration: dur }),
        }).catch(() => {});
      }
    }
  }
});

el.mediaPlayer.addEventListener('timeupdate', () => {
  const cur = el.mediaPlayer.currentTime || 0;
  const dur = el.mediaPlayer.duration || 0;
  el.timeCurrent.textContent = formatTime(cur);
  if (!isSeeking && dur > 0) {
    const pct = (cur / dur) * 100;
    el.seekSlider.value = String(Math.round((cur / dur) * 1000));
    el.seekSlider.style.setProperty('--seek-pct', `${pct}%`);
  }
  updateLyricsDisplay();
  broadcastTvState(false);
});

el.mediaPlayer.addEventListener('ended', handleTrackEnded);

el.mediaPlayer.addEventListener('error', () => {
  if (isYoutubeEmbedActive() || !el.mediaPlayer.getAttribute('src')) return;
  const track = state.current ? state.tracks.get(state.current.trackId) : null;
  toast(
    track
      ? `Could not play "${track.fileName}". Make sure the file is a valid MP4 or MP3.`
      : 'Media playback error.',
    'error'
  );
});

// === TRANSPORT & FX CONTROLS ===
async function togglePlayPause() {
  if (!state.current) {
    if (state.queue.length > 0) {
      playNextFromQueue({ autoPlay: true });
    } else if (state.tracks.size > 0) {
      const first = [...state.tracks.values()][0];
      playTrackNow(first.id);
    } else {
      el.hiddenFileInput.click();
    }
    return;
  }
  if (isYoutubeEmbedActive()) {
    if (ytStagePlayer.playing) ytStagePlayer.pause();
    else ytStagePlayer.play();
    return;
  }
  await audioEngine.ensureRunning();
  if (el.mediaPlayer.paused) {
    el.mediaPlayer.play().catch(() => {});
  } else {
    el.mediaPlayer.pause();
  }
}

el.btnPlay.addEventListener('click', togglePlayPause);

el.btnRestart.addEventListener('click', () => {
  if (!state.current) return;
  if (isYoutubeEmbedActive()) {
    ytStagePlayer.seekTo(0);
    ytStagePlayer.play();
    broadcastTvState(true);
    return;
  }
  el.mediaPlayer.currentTime = 0;
  audioEngine.ensureRunning().then(() => el.mediaPlayer.play().catch(() => {}));
  broadcastTvState(true);
});

el.btnNext.addEventListener('click', () => playNextFromQueue({ autoPlay: true }));

el.btnYtSwitchProxy?.addEventListener('click', () => {
  switchYoutubeToProxy();
});

el.seekSlider.addEventListener('input', () => {
  isSeeking = true;
  const dur = getStageDuration();
  const ratio = Number(el.seekSlider.value) / 1000;
  el.seekSlider.style.setProperty('--seek-pct', `${ratio * 100}%`);
  if (dur > 0) el.timeCurrent.textContent = formatTime(ratio * dur);
});

el.seekSlider.addEventListener('change', () => {
  const dur = getStageDuration();
  const ratio = Number(el.seekSlider.value) / 1000;
  if (dur > 0) {
    if (isYoutubeEmbedActive()) {
      ytStagePlayer.seekTo(ratio * dur);
    } else {
      el.mediaPlayer.currentTime = ratio * dur;
    }
    updateLyricsDisplay();
    broadcastTvState(true);
  }
  isSeeking = false;
});

el.volumeSlider.addEventListener('input', () => {
  const val = Number(el.volumeSlider.value) / 100;
  state.settings.volume = val;
  audioEngine.setMuted(false);
  audioEngine.setVolume(val);
  ytStagePlayer.setMuted(false);
  ytStagePlayer.setVolume(val);
  el.iconVolOn.style.display = val === 0 ? 'none' : 'block';
  el.iconVolOff.style.display = val === 0 ? 'block' : 'none';
});
el.volumeSlider.addEventListener('change', () => {
  saveSettings({ volume: state.settings.volume });
  broadcastTvState(true);
});

el.btnMute.addEventListener('click', () => {
  const nextMuted = !audioEngine.muted;
  audioEngine.setMuted(nextMuted);
  ytStagePlayer.setMuted(nextMuted);
  bgMusic.setMasterMuted(nextMuted);
  el.iconVolOn.style.display = nextMuted ? 'none' : 'block';
  el.iconVolOff.style.display = nextMuted ? 'block' : 'none';
  broadcastTvState(true);
});

el.btnFullscreen.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    el.stageFrame.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});

el.vocalCutSlider.addEventListener('input', async () => {
  await audioEngine.ensureRunning();
  const pct = Number(el.vocalCutSlider.value);
  audioEngine.setVocalCut(pct / 100);
  el.vocalCutVal.textContent = `${pct}%`;
  scheduleSaveTrackAudioPrefs();
  broadcastTvState(true);
});

function updateKeyShift(delta) {
  audioEngine.ensureRunning();
  const next = Math.max(-6, Math.min(6, audioEngine.semitones + delta));
  audioEngine.setKeyShift(next);
  el.keyVal.textContent = next > 0 ? `+${next}` : String(next);
  scheduleSaveTrackAudioPrefs();
  broadcastTvState(true);
}
el.btnKeyDown.addEventListener('click', () => updateKeyShift(-1));
el.btnKeyUp.addEventListener('click', () => updateKeyShift(1));

function updateTempo(delta) {
  const next = Math.max(0.75, Math.min(1.25, Math.round((audioEngine.tempo + delta) * 20) / 20));
  audioEngine.setTempo(next);
  if (isYoutubeEmbedActive()) ytStagePlayer.setPlaybackRate(next);
  el.tempoVal.textContent = `${next.toFixed(2)}x`;
  scheduleSaveTrackAudioPrefs();
  broadcastTvState(true);
}
el.btnTempoDown.addEventListener('click', () => updateTempo(-0.05));
el.btnTempoUp.addEventListener('click', () => updateTempo(0.05));

el.btnMic.addEventListener('click', async () => {
  const res = await audioEngine.toggleMic();
  if (res.error) toast(res.error, 'error');
  el.btnMic.classList.toggle('btn-active', res.active);
  el.btnMic.innerHTML = res.active
    ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg> Mic Live`
    : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg> Mic Off`;
  if (res.active) toast('Live Mic + Karaoke Echo active!', 'accent');
});

// Lyrics Modal triggers
el.btnLyrics.addEventListener('click', openLyricsModal);
el.btnStageAddLyrics.addEventListener('click', openLyricsModal);
el.btnStampLine.addEventListener('click', stampCurrentTimeInEditor);
el.btnSaveLyrics.addEventListener('click', saveLyricsFromModal);
el.btnClearLyrics.addEventListener('click', () => {
  el.lyricsEditorTextarea.value = '';
});
el.btnAutoFindLyrics?.addEventListener('click', async () => {
  if (!state.current) return;
  const track = state.tracks.get(state.current.trackId);
  if (!track) return;
  const prevLabel = el.btnAutoFindLyrics.textContent;
  el.btnAutoFindLyrics.disabled = true;
  el.btnAutoFindLyrics.textContent = 'Searching LRCLIB…';
  try {
    const res = await api(`/api/lyrics/${encodeURIComponent(track.id)}/lookup`, {
      method: 'POST',
      body: JSON.stringify({
        title: track.title,
        artist: track.artist,
        duration: track.duration || null,
        save: false,
      }),
    });
    if (res?.found && res.text) {
      el.lyricsEditorTextarea.value = res.text;
      toast(
        res.synced
          ? `Found synced lyrics (${res.matchedArtist || track.artist} — ${res.matchedTitle || track.title})! Click Save Lyrics to apply.`
          : `Found plain lyrics (${res.matchedTitle || track.title}). Click Save Lyrics to apply.`,
        'accent'
      );
    } else {
      toast('No matching lyrics found on LRCLIB for this song.', 'error');
    }
  } catch (err) {
    toast(err.message || 'Lyrics lookup failed', 'error');
  } finally {
    el.btnAutoFindLyrics.disabled = false;
    el.btnAutoFindLyrics.textContent = prevLabel;
  }
});
el.btnLoadLyricFile.addEventListener('click', () => el.hiddenLyricInput.click());
el.hiddenLyricInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  el.lyricsEditorTextarea.value = await file.text();
  e.target.value = '';
});

// Countdown buttons
el.btnCountdownNow.addEventListener('click', () => playNextFromQueue({ autoPlay: true }));
el.btnCountdownPause.addEventListener('click', () => {
  if (!state.countdown) return;
  state.countdown.paused = !state.countdown.paused;
  if (state.countdown.paused && state.settings.bgMusicEnabled) {
    bgMusic.syncWithKaraokeState({ karaokePlaying: false, currentTrackId: state.current?.trackId, fadeInSec: 0.6 });
  }
  renderCountdownOverlay();
});
el.btnCountdownSkip.addEventListener('click', () => {
  cancelCountdown();
  if (state.queue.length > 0) {
    state.queue.shift();
    scheduleQueueSave();
    renderQueue();
    if (state.queue.length > 0) playNextFromQueue({ autoPlay: true });
    else {
      renderHud();
      broadcastTvState(true);
    }
  }
});

// === HEADER, TV PRIVACY & DEVICE MODAL LISTENERS ===
el.btnImportFiles.addEventListener('click', triggerImportFiles);
el.btnYoutube.addEventListener('click', async () => {
  renderDownloads();
  renderYoutubeAuthUi();
  openModal('modal-youtube');
  setTimeout(() => el.ytModalUrl.focus(), 50);
  try {
    const status = await api('/api/youtube/status');
    state.youtubeBrowserAuth = status.browserAuth || '';
    state.youtubeSignedIn = Boolean(status.signedIn);
    if (el.btnYtUpdateEngine) {
      el.btnYtUpdateEngine.textContent = status.ytdlpVersion
        ? `Update Engine (${status.ytdlpVersion})`
        : 'Update Download Engine';
    }
    renderYoutubeAuthUi();
    if (status.browserAuthNotice) toast(status.browserAuthNotice, 'error');
    if (Array.isArray(status.jobs)) state.downloads = status.jobs;
    if (Array.isArray(status.batches)) state.downloadBatches = status.batches;
    renderDownloads();
    renderYoutubeBatches();
  } catch {
    // Live updates still provide download status if this check is unavailable.
  }
});
el.btnHomeOpenFolder.addEventListener('click', openDefaultKaraokeFolder);
el.btnYtOpenFolder.addEventListener('click', openDefaultKaraokeFolder);

el.btnYtSignIn?.addEventListener('click', triggerYoutubeSignIn);
el.btnYtSignOut?.addEventListener('click', async () => {
  el.btnYtSignOut.disabled = true;
  try {
    if (window.stageboxDesktop?.youtubeSignOut) {
      await window.stageboxDesktop.youtubeSignOut();
    } else {
      await api('/api/youtube/cookies', { method: 'DELETE' });
    }
    state.youtubeSignedIn = false;
    renderYoutubeAuthUi();
    toast('Signed out of YouTube in StageBox');
  } catch (err) {
    toast(err.message || 'Could not sign out', 'error');
  } finally {
    el.btnYtSignOut.disabled = false;
  }
});

el.btnYtImportCookies?.addEventListener('click', () => el.hiddenCookiesInput?.click());
el.hiddenCookiesInput?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const res = await api('/api/youtube/cookies', {
      method: 'POST',
      body: JSON.stringify({ cookies: text }),
    });
    state.youtubeSignedIn = Boolean(res.signedIn);
    state.youtubeBrowserAuth = '';
    renderYoutubeAuthUi();
    toast(`Imported ${res.cookieCount} YouTube cookies — ready to download!`, 'accent');
  } catch (err) {
    toast(err.message || 'Could not import cookies.txt', 'error');
  }
});

el.btnYtUpdateEngine?.addEventListener('click', async () => {
  el.btnYtUpdateEngine.disabled = true;
  const orig = el.btnYtUpdateEngine.textContent;
  el.btnYtUpdateEngine.textContent = 'Updating…';
  try {
    const res = await api('/api/youtube/update-engine', { method: 'POST' });
    if (el.btnYtUpdateEngine && res.version) {
      el.btnYtUpdateEngine.textContent = `Update Engine (${res.version})`;
    }
    toast(`Updated download engine (yt-dlp ${res.version})!`, 'accent');
  } catch (err) {
    toast(err.message || 'Could not update download engine', 'error');
  } finally {
    el.btnYtUpdateEngine.disabled = false;
    if (el.btnYtUpdateEngine.textContent === 'Updating…') {
      el.btnYtUpdateEngine.textContent = orig;
    }
  }
});
el.ytBrowserAuth?.addEventListener('change', async () => {
  const previous = state.youtubeBrowserAuth;
  el.ytBrowserAuth.disabled = true;
  try {
    const result = await api('/api/youtube/auth', { method: 'PUT', body: JSON.stringify({ browser: el.ytBrowserAuth.value }) });
    state.youtubeBrowserAuth = result.browserAuth || '';
    toast(state.youtubeBrowserAuth ? 'Browser sign-in selected. Retry one failed video first.' : 'Downloads will no longer use browser sign-in.', 'accent');
  } catch (err) {
    el.ytBrowserAuth.value = previous;
    toast(err.message || 'Could not change sign-in setting', 'error');
  } finally {
    el.ytBrowserAuth.disabled = false;
  }
});
el.btnYtClearResults?.addEventListener('click', async () => {
  el.btnYtClearResults.disabled = true;
  try {
    const result = await api('/api/youtube/clear-results', { method: 'POST' });
    state.downloads = result.jobs || [];
    state.downloadBatches = result.batches || [];
    renderDownloads();
    renderYoutubeBatches();
    toast(result.jobsCleared || result.batchesCleared ? 'Finished download results cleared' : 'No finished results to clear', 'accent');
  } catch (err) {
    toast(err.message || 'Could not clear results', 'error');
  } finally {
    el.btnYtClearResults.disabled = false;
  }
});

el.btnHomeYtStream?.addEventListener('click', async () => {
  const val = (el.homeYtUrl.value || '').trim();
  if (!val) {
    switchTab('youtube-live');
    el.dockYtSearchInput?.focus();
    return;
  }
  if (!/^https?:\/\//i.test(val) && !/(youtube\.com|youtu\.be)/i.test(val)) {
    switchTab('youtube-live');
    if (el.dockYtSearchInput) el.dockYtSearchInput.value = val;
    el.homeYtUrl.value = '';
    runYoutubeSearch(val, { target: 'dock' });
    return;
  }
  const ok = await streamYoutubeItem(val, { playNow: !el.homeYtAutoqueue.checked, autoQueue: el.homeYtAutoqueue.checked });
  if (ok) el.homeYtUrl.value = '';
});

el.btnHomeYtDownload.addEventListener('click', async () => {
  const val = (el.homeYtUrl.value || '').trim();
  if (!val) return toast('Enter a YouTube search or paste a YouTube link', 'error');
  // Smart behavior: if the user typed a song search (not a URL), open full-width YouTube Live search!
  if (!/^https?:\/\//i.test(val) && !/(youtube\.com|youtu\.be)/i.test(val)) {
    switchTab('youtube-live');
    if (el.dockYtSearchInput) el.dockYtSearchInput.value = val;
    el.homeYtUrl.value = '';
    runYoutubeSearch(val, { target: 'dock' });
    return;
  }
  const ok = await submitYoutubeDownload({
    url: val,
    format: el.homeYtFormat.value,
    quality: el.ytModalQuality?.value || '1080',
    autoQueue: el.homeYtAutoqueue.checked,
  });
  if (ok) el.homeYtUrl.value = '';
});
el.homeYtUrl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnHomeYtDownload.click();
});

function wireYoutubeResultsDelegation(container, getResultsArr) {
  container?.addEventListener('click', async (e) => {
    const prevBtn = e.target.closest('[data-yt-preview]');
    if (prevBtn) {
      const item = getResultsArr()[Number(prevBtn.dataset.ytPreview)];
      if (item) openYoutubePreview(item);
      return;
    }
    const streamNowBtn = e.target.closest('[data-yt-stream-now]');
    if (streamNowBtn) {
      const item = getResultsArr()[Number(streamNowBtn.dataset.ytStreamNow)];
      if (item) await streamYoutubeItem(item, { playNow: true, autoQueue: false });
      return;
    }
    const streamQBtn = e.target.closest('[data-yt-stream-queue]');
    if (streamQBtn) {
      const item = getResultsArr()[Number(streamQBtn.dataset.ytStreamQueue)];
      if (item) await streamYoutubeItem(item, { playNow: false, autoQueue: true });
      return;
    }
    const dlBtn = e.target.closest('[data-yt-dl-url]');
    if (!dlBtn) return;
    await submitYoutubeDownload({
      url: dlBtn.dataset.ytDlUrl,
      format: dlBtn.dataset.ytDlFmt || el.ytModalFormat.value,
      quality: el.ytModalQuality?.value || '1080',
      autoQueue: el.ytModalAutoqueue.checked,
    });
  });
}

el.btnYtSearch?.addEventListener('click', () => runYoutubeSearch(el.ytSearchInput?.value, { target: 'modal' }));
el.ytSearchInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runYoutubeSearch(el.ytSearchInput.value, { target: 'modal' });
});
wireYoutubeResultsDelegation(el.ytSearchResults, () => state.modalYtResults);

el.btnDockYtSearch?.addEventListener('click', () => {
  const val = (el.dockYtSearchInput?.value || '').trim();
  if (/^https?:\/\//i.test(val) || /(youtube\.com|youtu\.be)/i.test(val)) {
    streamYoutubeItem(val, { playNow: true, autoQueue: false });
    return;
  }
  runYoutubeSearch(val, { target: 'dock' });
});
el.dockYtSearchInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnDockYtSearch?.click();
});
el.btnDockYtStreamUrl?.addEventListener('click', async () => {
  const val = (el.dockYtSearchInput?.value || '').trim();
  if (!val) return toast('Paste a YouTube link above first', 'error');
  const ok = await streamYoutubeItem(val, { playNow: true, autoQueue: false });
  if (ok) el.dockYtSearchInput.value = '';
});
el.btnDockYtOpenModal?.addEventListener('click', () => el.btnYoutube?.click());
wireYoutubeResultsDelegation(el.dockYtResults, () => state.dockYtResults);

el.btnYtModalStream?.addEventListener('click', async () => {
  const val = (el.ytModalUrl.value || '').trim();
  if (!val) return toast('Paste a YouTube video link first', 'error');
  const ok = await streamYoutubeItem(val, { playNow: true, autoQueue: false });
  if (ok) el.ytModalUrl.value = '';
});

el.btnYtModalGo.addEventListener('click', async () => {
  const ok = await submitYoutubeDownload({
    url: el.ytModalUrl.value,
    format: el.ytModalFormat.value,
    quality: el.ytModalQuality?.value || '1080',
    autoQueue: el.ytModalAutoqueue.checked,
  });
  if (ok) el.ytModalUrl.value = '';
});
el.ytModalUrl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnYtModalGo.click();
});
el.btnYtCollectionPreview?.addEventListener('click', () => loadYoutubeCollection());
el.ytCollectionUrl?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnYtCollectionPreview.click();
});
el.ytCollectionUrl?.addEventListener('input', () => {
  state.youtubeCollection = null;
  state.youtubeSelectedIds = new Set();
  state.youtubeCollectionRights = false;
  el.ytCollectionPreview.innerHTML = '';
});
el.ytCollectionPreview?.addEventListener('change', (e) => {
  if (e.target.id === 'yt-collection-rights') {
    state.youtubeCollectionRights = e.target.checked;
    return;
  }
  if (!e.target.matches('[data-collection-id]')) return;
  if (e.target.checked) state.youtubeSelectedIds.add(e.target.dataset.collectionId);
  else state.youtubeSelectedIds.delete(e.target.dataset.collectionId);
  const count = document.getElementById('yt-collection-selected-count');
  if (count) count.textContent = `${state.youtubeSelectedIds.size} selected`;
});
el.ytCollectionPreview?.addEventListener('click', async (e) => {
  if (e.target.closest('[data-collection-load-more]')) return loadYoutubeCollection(true);
  const select = e.target.closest('[data-collection-select]');
  if (select) {
    const collection = state.youtubeCollection;
    if (!collection) return;
    if (select.dataset.collectionSelect === 'none') state.youtubeSelectedIds.clear();
    else if (select.dataset.collectionSelect === 'remove-duplicates') reviewCollectionVideos(collection.videos)
      .filter((video) => video.duplicateType).forEach((video) => state.youtubeSelectedIds.delete(video.id));
    else if (select.dataset.collectionSelect === 'all') collection.videos.forEach((video) => state.youtubeSelectedIds.add(video.id));
    else collection.videos.slice((state.youtubeCollectionPage - 1) * collection.pageSize, state.youtubeCollectionPage * collection.pageSize)
      .forEach((video) => state.youtubeSelectedIds.add(video.id));
    renderYoutubeCollection();
    return;
  }
  const page = e.target.closest('[data-collection-page]');
  if (page) {
    state.youtubeCollectionPage = Number(page.dataset.collectionPage);
    renderYoutubeCollection();
    return;
  }
  if (e.target.id !== 'btn-yt-collection-start') return;
  const collection = state.youtubeCollection;
  const videos = collection?.videos.filter((video) => state.youtubeSelectedIds.has(video.id)) || [];
  if (!videos.length) return toast('Select at least one video', 'error');
  if (!state.youtubeCollectionRights) return toast('Confirm you have permission to download these videos', 'error');
  e.target.disabled = true;
  let queued = 0;
  try {
    for (let offset = 0; offset < videos.length; offset += 2000) {
      const group = videos.slice(offset, offset + 2000);
      const data = await api('/api/youtube/batch', { method: 'POST', body: JSON.stringify({
        videos: group, title: videos.length > 2000 ? `${collection.title} · group ${Math.floor(offset / 2000) + 1}` : collection.title,
        quality: el.ytCollectionQuality?.value || '720', parallel: Number(el.ytCollectionParallel?.value || 2),
      }) });
      state.downloadBatches = [data.batch, ...state.downloadBatches.filter((item) => item.id !== data.batch.id)];
      group.forEach((video) => state.youtubeSelectedIds.delete(video.id));
      group.forEach((video) => { video.existingMatch = { type: 'queued' }; });
      queued += group.length;
    }
    renderYoutubeBatches();
    toast(`Queued ${queued} MP4${queued === 1 ? '' : 's'} for your StageBox folder…`, 'accent');
  } catch (err) {
    toast(`${queued ? `${queued} queued; ` : ''}${err.message || 'Could not start the remaining downloads'}`, 'error');
  } finally {
    renderYoutubeCollection();
  }
});
el.ytBatchesList?.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-batch-cancel], [data-batch-resume], [data-batch-retry-all], [data-batch-retry-one], [data-batch-remove]');
  if (!button) return;
  if (button.dataset.batchRemove) {
    const batch = state.downloadBatches.find((item) => item.id === button.dataset.batchRemove);
    const confirmed = await showConfirmDialog({
      title: 'Remove this download result?',
      message: batch?.pending || batch?.failed
        ? 'Saved videos will remain, but unfinished and failed videos in this import will no longer be available to resume or retry.'
        : 'Saved videos will remain in your StageBox folder.',
      confirmText: 'Remove result', danger: Boolean(batch?.pending || batch?.failed),
    });
    if (!confirmed) return;
    button.disabled = true;
    try {
      const result = await api(`/api/youtube/batch/${encodeURIComponent(button.dataset.batchRemove)}`, { method: 'DELETE' });
      state.downloadBatches = result.batches || [];
      renderYoutubeBatches();
      toast('Download result removed; saved videos are unchanged', 'accent');
    } catch (err) {
      button.disabled = false;
      toast(err.message || 'Could not remove result', 'error');
    }
    return;
  }
  button.disabled = true;
  try {
    const id = button.dataset.batchCancel || button.dataset.batchResume || button.dataset.batchRetryAll || button.dataset.batchRetryOne;
    const action = button.dataset.batchCancel ? 'cancel' : button.dataset.batchResume ? 'resume' : 'retry';
    const body = button.dataset.videoId ? { videoIds: [button.dataset.videoId] } : {};
    const result = await api(`/api/youtube/batch/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(body) });
    if (result.batch) state.downloadBatches = [result.batch, ...state.downloadBatches.filter((item) => item.id !== id)];
    renderYoutubeBatches();
    toast(action === 'cancel' ? 'Import will pause after current downloads' : 'Import resumed', 'accent');
  } catch (err) {
    toast(err.message || 'Could not update import', 'error');
    button.disabled = false;
  }
});

el.homeSongShelf.addEventListener('click', (e) => {
  const prevBtn = e.target.closest('[data-home-preview]');
  if (prevBtn) return openTrackPreview(prevBtn.dataset.homePreview);
  const favBtn = e.target.closest('[data-home-fav]');
  if (favBtn) return toggleTrackFavorite(favBtn.dataset.homeFav);
  const qBtn = e.target.closest('[data-home-queue]');
  if (qBtn) return enqueueTrack(qBtn.dataset.homeQueue);
  const pBtn = e.target.closest('[data-home-play]');
  if (pBtn) return playTrackNow(pBtn.dataset.homePlay);
});

el.homeSearch?.addEventListener('input', () => {
  state.homeSearchQuery = el.homeSearch.value;
  renderHomeShelf();
});
el.homeSort?.addEventListener('change', () => {
  state.homeSort = el.homeSort.value;
  renderHomeShelf();
});
el.btnHomeShowAll?.addEventListener('click', () => {
  state.homeShowAll = !state.homeShowAll;
  renderHomeShelf();
});

const handleDlQueueClick = async (e) => {
  const impBtn = e.target.closest('[data-dl-import-cookies]');
  if (impBtn) return el.hiddenCookiesInput?.click();
  const signInBtn = e.target.closest('[data-dl-signin]');
  if (signInBtn) return triggerYoutubeSignIn();
  const streamBtn = e.target.closest('[data-dl-stream]');
  if (streamBtn) return streamYoutubeItem(streamBtn.dataset.dlStream, { playNow: true, autoQueue: false });
  const retryBtn = e.target.closest('[data-dl-retry-url]');
  if (retryBtn) {
    return submitYoutubeDownload({
      url: retryBtn.dataset.dlRetryUrl,
      format: retryBtn.dataset.dlRetryFmt || 'mp4',
      quality: el.ytModalQuality?.value || '1080',
      autoQueue: false,
    });
  }
  const btn = e.target.closest('[data-dl-queue]');
  if (btn) enqueueTrack(btn.dataset.dlQueue);
};
el.homeDownloadsStrip.addEventListener('click', handleDlQueueClick);
el.ytJobsList.addEventListener('click', handleDlQueueClick);

el.btnEmptyImport.addEventListener('click', triggerImportFiles);
el.btnLinkFolder.addEventListener('click', openFolderModal);
el.btnEmptyFolder.addEventListener('click', openFolderModal);
el.btnTvMode.addEventListener('click', openTvWindow);
el.btnEmptyTv.addEventListener('click', openTvWindow);
el.btnModalOpenTv.addEventListener('click', openTvWindow);
el.btnOpenDisplaySettings?.addEventListener('click', () => {
  window.stageboxDesktop?.openDisplaySettings?.();
});
window.stageboxDesktop?.onDisplaysChanged?.((info) => {
  renderDisplayBanner(info);
});
el.btnDevices.addEventListener('click', openDevicesModal);
el.btnSettings?.addEventListener('click', () => {
  syncSettingsUi();
  openModal('modal-settings');
});
el.btnShortcuts.addEventListener('click', () => openModal('modal-shortcuts'));

// Unified Settings Panel Tabs & Controls
document.querySelectorAll('.settings-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.dataset.stab;
    document.querySelectorAll('.settings-tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.settings-pane').forEach((p) => p.classList.toggle('active', p.id === `spane-${target}`));
  });
});

el.setBreakSelect?.addEventListener('change', () => {
  el.countdownSelect.value = el.setBreakSelect.value;
  el.countdownSelect.dispatchEvent(new Event('change'));
});
el.setFairPlay?.addEventListener('change', () => el.btnFairPlay.click());
el.setLoopQueue?.addEventListener('change', () => el.btnLoopQueue.click());
el.setVolNorm?.addEventListener('change', () => {
  el.chkVolNorm.checked = el.setVolNorm.checked;
  el.chkVolNorm.dispatchEvent(new Event('change'));
});
el.setMediaKeys?.addEventListener('change', () => {
  const on = el.setMediaKeys.checked;
  state.settings.globalMediaKeys = on;
  saveSettings({ globalMediaKeys: on });
  window.stageboxDesktop?.setDesktopPreferences?.({ globalMediaKeys: on });
  toast(on ? 'Global hardware media keys enabled' : 'Global hardware media keys disabled', 'accent');
});
el.setFunScoring?.addEventListener('change', () => {
  const on = el.setFunScoring.checked;
  state.settings.funScoringEnabled = on;
  saveSettings({ funScoringEnabled: on });
  toast(on ? 'Fun Mic Scoring Card enabled' : 'Fun Mic Scoring Card disabled', 'accent');
});
el.setTvReactions?.addEventListener('change', () => {
  const on = el.setTvReactions.checked;
  state.settings.tvShowReactions = on;
  saveSettings({ tvShowReactions: on });
  broadcastTvState(true);
  toast(on ? 'Live Crowd Reactions on TV enabled' : 'Live Crowd Reactions on TV hidden', 'accent');
});
el.setAutoTv?.addEventListener('change', () => {
  const on = el.setAutoTv.checked;
  state.settings.autoOpenTvOnExternal = on;
  saveSettings({ autoOpenTvOnExternal: on });
  window.stageboxDesktop?.setDesktopPreferences?.({ autoOpenTvOnExternal: on });
  toast(on ? 'HDMI TV stage will auto-open when an extended TV connects' : 'Auto-open HDMI TV disabled', 'accent');
});
el.btnCopyDiagnostics?.addEventListener('click', async () => {
  try {
    let diag;
    if (window.stageboxDesktop?.getDiagnostics) {
      diag = await window.stageboxDesktop.getDiagnostics();
    } else {
      const h = await api('/api/health');
      diag = { mode: 'web', health: h, userAgent: navigator.userAgent, trackCount: state.tracks.size };
    }
    const text = JSON.stringify(diag, null, 2);
    await navigator.clipboard.writeText(text);
    toast('Copied StageBox diagnostics to clipboard!', 'accent');
  } catch (err) {
    toast(err.message || 'Could not copy diagnostics', 'error');
  }
});
el.btnSetOpenAudio?.addEventListener('click', () => {
  closeModal('modal-settings');
  openDevicesModal();
});
el.setTvSpoiler?.addEventListener('change', () => setTvSpoilerFree(el.setTvSpoiler.checked));
el.setTvNow?.addEventListener('change', () => {
  el.chkTvNowPlaying.checked = el.setTvNow.checked;
  el.chkTvNowPlaying.dispatchEvent(new Event('change'));
});
el.setTvRotationBoard?.addEventListener('change', () => {
  if (el.chkTvRotationBoard) {
    el.chkTvRotationBoard.checked = el.setTvRotationBoard.checked;
    el.chkTvRotationBoard.dispatchEvent(new Event('change'));
  } else {
    state.settings.tvShowRotationBoard = el.setTvRotationBoard.checked;
    saveSettings({ tvShowRotationBoard: state.settings.tvShowRotationBoard });
    broadcastTvState(true);
  }
});
el.setAutoLyrics?.addEventListener('change', () => {
  state.settings.autoLyricsLookup = el.setAutoLyrics.checked;
  saveSettings({ autoLyricsLookup: state.settings.autoLyricsLookup });
  toast(
    state.settings.autoLyricsLookup
      ? 'Automatic LRCLIB lyrics lookup ON for MP3s'
      : 'Automatic LRCLIB lyrics lookup turned OFF',
    'accent'
  );
});
el.setTvQr?.addEventListener('change', () => {
  el.chkTvJoinQr.checked = el.setTvQr.checked;
  el.chkTvJoinQr.dispatchEvent(new Event('change'));
});
el.btnSetOpenTv?.addEventListener('click', openTvWindow);
el.btnSetDisplaySettings?.addEventListener('click', () => {
  closeModal('modal-settings');
  openDevicesModal();
});
el.setBgEnabled?.addEventListener('change', () => {
  el.chkBgEnabled.checked = el.setBgEnabled.checked;
  el.chkBgEnabled.dispatchEvent(new Event('change'));
});
el.setBgOnlyBetween?.addEventListener('change', () => {
  el.chkBgOnlyBetween.checked = el.setBgOnlyBetween.checked;
  el.chkBgOnlyBetween.dispatchEvent(new Event('change'));
});
el.btnSetOpenBg?.addEventListener('click', () => {
  closeModal('modal-settings');
  syncSettingsUi();
  openModal('modal-bg-music');
});
el.setRemoteDl?.addEventListener('change', () => {
  el.chkRemoteDownloads.checked = el.setRemoteDl.checked;
  el.chkRemoteDownloads.dispatchEvent(new Event('change'));
});
el.setGuestReq?.addEventListener('change', () => {
  el.chkGuestRequests.checked = el.setGuestReq.checked;
  el.chkGuestRequests.dispatchEvent(new Event('change'));
});

// Backup & Restore JSON
el.btnExportBackup?.addEventListener('click', async () => {
  try {
    const data = await api('/api/backup');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stagebox-karaoke-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Exported StageBox backup file!', 'accent');
  } catch (err) {
    toast(err.message || 'Backup export failed', 'error');
  }
});

el.btnImportBackup?.addEventListener('click', () => el.hiddenBackupInput?.click());
el.hiddenBackupInput?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const res = await api('/api/restore', {
      method: 'POST',
      body: JSON.stringify(parsed),
    });
    if (res.state) applyServerState(res.state);
    toast('Restored playlists, favorites, tags & settings from backup!', 'accent');
  } catch (err) {
    toast(err.message || 'Could not restore backup file', 'error');
  }
});

if (window.stageboxDesktop?.onMenuAction) {
  window.stageboxDesktop.onMenuAction((action) => {
    if (action === 'import-files') triggerImportFiles();
    else if (action === 'link-folder') openFolderModal();
    else if (action === 'paste-files') pasteCopiedFiles();
    else if (action === 'open-devices') openDevicesModal();
    else if (action === 'toggle-play') togglePlayPause();
    else if (action === 'next') playNextFromQueue({ autoPlay: true });
    else if (action === 'restart') el.btnRestart.click();
    else if (action === 'stop-bg') bgMusic.stopNow();
  });
}

function setTvSpoilerFree(enabled) {
  state.settings.tvSpoilerFree = Boolean(enabled);
  syncSettingsUi();
  saveSettings({ tvSpoilerFree: state.settings.tvSpoilerFree });
  broadcastTvState(true);
  toast(
    state.settings.tvSpoilerFree
      ? 'HDMI TV is Spoiler-Free (upcoming songs hidden from guests)'
      : 'HDMI TV will now show Up Next preview',
    'accent'
  );
}

el.btnSpoilerFree.addEventListener('click', () => {
  setTvSpoilerFree(!(state.settings.tvSpoilerFree !== false));
});
el.chkTvSpoilerFree.addEventListener('change', () => {
  setTvSpoilerFree(el.chkTvSpoilerFree.checked);
});
el.chkTvNowPlaying.addEventListener('change', () => {
  state.settings.tvShowNowPlaying = el.chkTvNowPlaying.checked;
  saveSettings({ tvShowNowPlaying: state.settings.tvShowNowPlaying });
  broadcastTvState(true);
});
el.chkTvRotationBoard?.addEventListener('change', () => {
  state.settings.tvShowRotationBoard = el.chkTvRotationBoard.checked;
  if (el.setTvRotationBoard) el.setTvRotationBoard.checked = state.settings.tvShowRotationBoard;
  saveSettings({ tvShowRotationBoard: state.settings.tvShowRotationBoard });
  broadcastTvState(true);
  toast(
    state.settings.tvShowRotationBoard
      ? 'Singer Rotation Board ON (shows upcoming singers on TV, titles hidden)'
      : 'Singer Rotation Board hidden on TV',
    'accent'
  );
});
el.chkTvJoinQr?.addEventListener('change', () => {
  state.settings.tvShowJoinQr = el.chkTvJoinQr.checked;
  saveSettings({ tvShowJoinQr: state.settings.tvShowJoinQr });
  broadcastTvState(true);
});
el.chkRemoteDownloads?.addEventListener('change', () => {
  state.settings.allowRemoteDownloads = el.chkRemoteDownloads.checked;
  saveSettings({ allowRemoteDownloads: state.settings.allowRemoteDownloads });
  toast(
    state.settings.allowRemoteDownloads
      ? 'Remote phones can download YouTube links'
      : 'Disabled YouTube downloads from remote phones',
    'accent'
  );
});

el.chkGuestRequests?.addEventListener('change', () => {
  state.settings.allowGuestRequests = el.chkGuestRequests.checked;
  saveSettings({ allowGuestRequests: state.settings.allowGuestRequests });
  toast(
    state.settings.allowGuestRequests
      ? 'Guest song requests ON — requests appear in Queue for your approval'
      : 'Guest song requests turned OFF',
    'accent'
  );
});
el.chkGuestYoutubeRequests?.addEventListener('change', () => {
  state.settings.allowGuestYoutubeRequests = el.chkGuestYoutubeRequests.checked;
  saveSettings({ allowGuestYoutubeRequests: state.settings.allowGuestYoutubeRequests });
  toast(
    state.settings.allowGuestYoutubeRequests
      ? 'Guests can search & request YouTube streams from their phones'
      : 'Disabled guest YouTube stream requests',
    'accent'
  );
});

el.btnSavePartyTitle?.addEventListener('click', () => {
  const title = (el.partyTitleInput?.value || '').trim().slice(0, 80);
  state.settings.partyTitle = title;
  saveSettings({ partyTitle: title });
  broadcastTvState(true);
  toast(title ? `TV idle banner set to "${title}"` : 'Reset TV idle banner to default', 'accent');
});

el.btnRefreshAudioOutputs?.addEventListener('click', async () => {
  await refreshAudioOutputs();
  toast('Refreshed audio output devices');
});

el.audioOutputSelect?.addEventListener('change', async () => {
  const deviceId = el.audioOutputSelect.value || '';
  state.settings.audioOutputDeviceId = deviceId;
  saveSettings({ audioOutputDeviceId: deviceId });
  await audioEngine.ensureRunning();
  const r1 = await audioEngine.setOutputDevice(deviceId);
  await bgMusic.setOutputDevice(deviceId);
  const label = el.audioOutputSelect.options[el.audioOutputSelect.selectedIndex]?.text || 'Audio Output';
  if (r1.ok) {
    toast(`Audio routed to: ${label}`, 'accent');
  } else {
    toast(r1.error || 'Audio output switching is not supported in this browser (use Desktop app).', 'error');
  }
});

el.chkVolNorm?.addEventListener('change', () => {
  state.settings.volumeNormalization = el.chkVolNorm.checked;
  saveSettings({ volumeNormalization: state.settings.volumeNormalization });
  const curTrack = state.current ? state.tracks.get(state.current.trackId) : null;
  if (state.settings.volumeNormalization && curTrack && typeof curTrack.normGain === 'number') {
    audioEngine.setNormalizationGain(curTrack.normGain);
  } else {
    audioEngine.setNormalizationGain(1.0);
  }
  toast(
    state.settings.volumeNormalization
      ? 'Auto Volume Normalization ON — consistent loudness across songs'
      : 'Auto Volume Normalization OFF',
    'accent'
  );
});

el.btnNormalizeAll?.addEventListener('click', async () => {
  el.btnNormalizeAll.disabled = true;
  el.btnNormalizeAll.textContent = 'Analyzing…';
  try {
    const res = await api('/api/tracks/normalize-all', { method: 'POST' });
    if (res.state) applyServerState(res.state);
    toast(
      res.analyzed > 0
        ? `Analyzed loudness for ${res.analyzed} song${res.analyzed === 1 ? '' : 's'}!`
        : 'All songs are already volume-normalized!',
      'accent'
    );
  } catch (err) {
    toast(err.message || 'Could not analyze loudness', 'error');
  } finally {
    el.btnNormalizeAll.disabled = false;
    el.btnNormalizeAll.textContent = 'Analyze All';
  }
});

// Guest Song Requests Approve / Play Next / Reject
el.requestsList?.addEventListener('click', async (e) => {
  const appBtn = e.target.closest('[data-req-approve]');
  if (appBtn) {
    try {
      const res = await api(`/api/requests/${encodeURIComponent(appBtn.dataset.reqApprove)}/approve`, {
        method: 'POST',
        body: JSON.stringify({ playNext: false }),
      });
      if (res?.track?.id) state.tracks.set(res.track.id, res.track);
      if (Array.isArray(res?.requests)) state.requests = res.requests;
      if (Array.isArray(res?.queue)) state.queue = res.queue;
      renderQueue();
      toast(
        res?.track?.isYoutubeStream
          ? 'Approved YouTube stream → added to Queue!'
          : 'Approved song request → added to Queue!',
        'accent'
      );
    } catch (err) {
      toast(err.message || 'Could not approve request', 'error');
    }
    return;
  }
  const nextBtn = e.target.closest('[data-req-next]');
  if (nextBtn) {
    try {
      const res = await api(`/api/requests/${encodeURIComponent(nextBtn.dataset.reqNext)}/approve`, {
        method: 'POST',
        body: JSON.stringify({ playNext: true }),
      });
      if (res?.track?.id) state.tracks.set(res.track.id, res.track);
      if (Array.isArray(res?.requests)) state.requests = res.requests;
      if (Array.isArray(res?.queue)) state.queue = res.queue;
      renderQueue();
      toast(
        res?.track?.isYoutubeStream
          ? 'Approved YouTube stream → Up Next!'
          : 'Approved song request → Up Next!',
        'accent'
      );
    } catch (err) {
      toast(err.message || 'Could not approve request', 'error');
    }
    return;
  }
  const rejBtn = e.target.closest('[data-req-reject]');
  if (rejBtn) {
    try {
      await api(`/api/requests/${encodeURIComponent(rejBtn.dataset.reqReject)}`, {
        method: 'DELETE',
      });
      toast('Dismissed song request');
    } catch (err) {
      toast(err.message || 'Could not dismiss request', 'error');
    }
  }
});

el.btnCopyRemote.addEventListener('click', () => copyInputText(el.remoteUrlInput, 'Remote Control'));
el.btnCopyView.addEventListener('click', () => copyInputText(el.viewUrlInput, 'View-Only Songbook'));
el.btnOpenRemote.addEventListener('click', () => {
  if (window.stageboxDesktop?.openRemotePreview) {
    window.stageboxDesktop.openRemotePreview();
  } else {
    window.open('/remote', 'stagebox-remote', 'width=440,height=780');
  }
});

el.btnSavePin.addEventListener('click', async () => {
  const pin = el.remotePinInput.value.replace(/\s+/g, '').slice(0, 12);
  if (pin.length < 4) return toast('Choose a PIN with at least 4 digits.', 'error');
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ remotePin: pin }) });
    state.settings.remotePin = pin;
    syncSettingsUi();
    toast('Host PIN saved. Share it only with trusted DJ helpers.', 'accent');
  } catch (error) {
    toast(error.message || 'Could not save PIN.', 'error');
  }
});

el.btnClearPin.addEventListener('click', async () => {
  const confirmed = await showConfirmDialog({
    title: 'Remove DJ protection?',
    message: 'Anyone on the same Wi-Fi with the DJ link could control playback and change the queue.',
    confirmText: 'Remove PIN',
    danger: true,
  });
  if (!confirmed) return;
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ remotePin: '' }) });
    el.remotePinInput.value = '';
    state.settings.remotePin = '';
    syncSettingsUi();
    toast('Host PIN removed. DJ controls are open on this Wi-Fi.', 'error');
  } catch (error) {
    toast(error.message || 'Could not remove PIN.', 'error');
  }
});

el.hiddenFileInput.addEventListener('change', (e) => {
  handleLocalFiles(e.target.files, { autoQueue: state.activeTab === 'queue' });
  e.target.value = '';
});

// Drawer Tabs
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Queue Settings (Unified Intermission Break)
el.countdownSelect.addEventListener('change', () => {
  const sec = Number(el.countdownSelect.value);
  state.settings.countdownSeconds = sec;
  state.settings.bgMusicBreakSeconds = sec;
  syncSettingsUi();
  saveSettings({ countdownSeconds: sec, bgMusicBreakSeconds: sec });
});

// === CUSTOM BACKGROUND MUSIC LIST HELPERS (MP3 & MP4) ===
async function addTracksToBgMusic(trackIds, { autoActivate = true } = {}) {
  const resolvedIds = [];
  for (const rawId of trackIds) {
    let tid = rawId;
    const track = state.tracks.get(tid);
    if (!track) continue;
    if (track.isSession) {
      tid = await saveSessionTrackToDisk(tid);
      if (!tid) continue;
    }
    resolvedIds.push(tid);
  }
  if (!resolvedIds.length) return;
  try {
    const res = await api('/api/bg-music/tracks', {
      method: 'POST',
      body: JSON.stringify({ trackIds: resolvedIds, autoActivate }),
    });
    if (res.settings) {
      state.settings = { ...state.settings, ...res.settings };
    }
    syncSettingsUi();
    renderLibrary();
    const breakSec = Number(state.settings.bgMusicBreakSeconds ?? 7);
    const label =
      resolvedIds.length === 1
        ? `"${state.tracks.get(resolvedIds[0])?.title || 'Track'}"`
        : `${resolvedIds.length} songs`;
    toast(`Added ${label} to Background Music (${breakSec}s between queued songs)!`, 'accent');
  } catch (err) {
    toast(err.message || 'Could not add background song', 'error');
  }
}

async function removeBgMusicTrack(trackId) {
  const prevTracks = [...(state.settings.bgMusicTracks || [])];
  const track = state.tracks.get(trackId);
  try {
    const res = await api(`/api/bg-music/tracks/${encodeURIComponent(trackId)}`, {
      method: 'DELETE',
    });
    if (res.settings) state.settings = { ...state.settings, ...res.settings };
    syncSettingsUi();
    renderLibrary();
    toast(`Removed "${track?.title || 'song'}" from BG Music`, {
      undo: async () => {
        const restored = await api('/api/bg-music/tracks', {
          method: 'PUT',
          body: JSON.stringify({ trackIds: prevTracks }),
        });
        if (restored.settings) state.settings = { ...state.settings, ...restored.settings };
        syncSettingsUi();
        renderLibrary();
        toast(`Restored "${track?.title || 'song'}" to BG Music`, 'accent');
      },
    });
  } catch (err) {
    toast(err.message || 'Could not remove background song', 'error');
  }
}

async function moveBgMusicTrack(fromIndex, toIndex) {
  const list = [...(state.settings.bgMusicTracks || [])].filter((id) => state.tracks.has(id));
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) return;
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  state.settings.bgMusicTracks = list;
  renderBgTracksList();
  try {
    const res = await api('/api/bg-music/tracks', {
      method: 'PUT',
      body: JSON.stringify({ trackIds: list }),
    });
    if (res.settings) state.settings = { ...state.settings, ...res.settings };
    syncSettingsUi();
  } catch (err) {
    toast(err.message || 'Could not reorder background songs', 'error');
  }
}

async function clearBgMusicTracks() {
  if (!state.settings.bgMusicTracks?.length) return;
  try {
    const res = await api('/api/bg-music/tracks', { method: 'DELETE' });
    if (res.settings) state.settings = { ...state.settings, ...res.settings };
    syncSettingsUi();
    renderLibrary();
    toast('Cleared custom Background Music list');
  } catch (err) {
    toast(err.message || 'Could not clear background songs', 'error');
  }
}

async function browseFilesForBgMusic() {
  // Desktop Electron app: pick MP3/MP4 directly from Finder / Explorer and add straight to BG Music list!
  if (window.stageboxDesktop?.pickMediaFiles) {
    const paths = await window.stageboxDesktop.pickMediaFiles();
    if (!paths || !paths.length) return;
    try {
      const data = await api('/api/import/paths', {
        method: 'POST',
        body: JSON.stringify({ paths }),
      });
      if (data.state) applyServerState(data.state);
      const ids = (data.addedTracks || []).map((t) => t.id);
      if (ids.length) {
        await addTracksToBgMusic(ids, { autoActivate: true });
      } else {
        toast('No supported MP3 or MP4 files found in selection.', 'error');
      }
    } catch (err) {
      toast(err.message || 'Could not import background files', 'error');
    }
    return;
  }
  el.hiddenBgFileInput?.click();
}

el.hiddenBgFileInput?.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []).filter((f) => isMediaFileName(f.name));
  e.target.value = '';
  if (!files.length) return;
  const uploadedIds = [];
  for (const file of files) {
    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        headers: { 'X-File-Name': encodeURIComponent(file.name) },
        body: file,
      });
      const data = await res.json();
      if (res.ok && data.track) {
        state.tracks.set(data.track.id, data.track);
        uploadedIds.push(data.track.id);
      }
    } catch {
      // ignore individual upload failure
    }
  }
  if (uploadedIds.length) {
    await addTracksToBgMusic(uploadedIds, { autoActivate: true });
    renderAll();
  }
});

// Background / Intermission Music Modal controls
el.btnBgMusic.addEventListener('click', () => {
  syncSettingsUi();
  openModal('modal-bg-music');
});

el.chkBgEnabled.addEventListener('change', () => {
  const enabled = el.chkBgEnabled.checked;
  const onlyBetween = state.settings.bgMusicOnlyBetweenSongs !== false;
  state.settings.bgMusicEnabled = enabled;
  const karaokePlaying = isStagePlaying();
  bgMusic.shouldBeAudible = onlyBetween ? Boolean(state.countdown) : !karaokePlaying;
  bgMusic.configure({
    enabled,
    onlyBetweenSongs: onlyBetween,
    source: el.bgSourceSelect.value,
    volume: Number(el.bgVolSlider.value) / 100,
    order: state.settings.bgMusicOrder || 'sequential',
  });
  saveSettings({ bgMusicEnabled: enabled });
  syncSettingsUi();
  const sec = Number(state.settings.bgMusicBreakSeconds ?? 7);
  toast(
    enabled
      ? onlyBetween
        ? `Intermission Music ON — plays ${sec}s between queued songs only`
        : `Intermission Music ON — plays ${sec}s breaks & when idle`
      : 'Intermission Music OFF',
    'accent'
  );
});

el.chkBgOnlyBetween?.addEventListener('change', () => {
  const onlyBetween = el.chkBgOnlyBetween.checked;
  state.settings.bgMusicOnlyBetweenSongs = onlyBetween;
  const karaokePlaying = isStagePlaying();
  bgMusic.shouldBeAudible = onlyBetween ? Boolean(state.countdown) : !karaokePlaying;
  bgMusic.configure({ onlyBetweenSongs: onlyBetween });
  saveSettings({ bgMusicOnlyBetweenSongs: onlyBetween });
  syncSettingsUi();
  toast(
    onlyBetween
      ? 'BG Music will only play during breaks between queued songs (stopped when idle)'
      : 'BG Music will also play continuously while idle or paused',
    'accent'
  );
});

const stopBgMusicNow = () => {
  bgMusic.stopNow();
  toast('Stopped background music');
};
el.btnBgStop?.addEventListener('click', stopBgMusicNow);
el.btnBgModalStop?.addEventListener('click', stopBgMusicNow);

el.bgBreakSelect?.addEventListener('change', () => {
  const sec = Number(el.bgBreakSelect.value) || 7;
  state.settings.bgMusicBreakSeconds = sec;
  state.settings.countdownSeconds = sec;
  saveSettings({ bgMusicBreakSeconds: sec, countdownSeconds: sec });
  syncSettingsUi();
  toast(`Intermission break set to ${sec} seconds between songs`, 'accent');
});

function setBgMusicOrder(order) {
  const next = order === 'shuffle' ? 'shuffle' : 'sequential';
  state.settings.bgMusicOrder = next;
  bgMusic.configure({ order: next });
  saveSettings({ bgMusicOrder: next });
  syncSettingsUi();
  toast(
    next === 'shuffle'
      ? 'Background songs set to Shuffle mode'
      : 'Background songs set to In-Line (sequential order)',
    'accent'
  );
}

el.btnBgOrderSeq?.addEventListener('click', () => setBgMusicOrder('sequential'));
el.btnBgOrderShuffle?.addEventListener('click', () => setBgMusicOrder('shuffle'));

el.bgSourceSelect.addEventListener('change', () => {
  state.settings.bgMusicSource = el.bgSourceSelect.value;
  bgMusic.configure({ source: state.settings.bgMusicSource });
  saveSettings({ bgMusicSource: state.settings.bgMusicSource });
  toast('Background music source updated', 'accent');
});

el.bgVolSlider.addEventListener('input', () => {
  const pct = Number(el.bgVolSlider.value);
  el.bgVolVal.textContent = `${pct}%`;
  state.settings.bgMusicVolume = pct / 100;
  bgMusic.configure({ volume: state.settings.bgMusicVolume });
});
el.bgVolSlider.addEventListener('change', () => {
  saveSettings({ bgMusicVolume: state.settings.bgMusicVolume });
});

el.btnBgSkip.addEventListener('click', () => bgMusic.skipTrack());
el.btnBgClear?.addEventListener('click', clearBgMusicTracks);
el.btnBgBrowseFiles?.addEventListener('click', browseFilesForBgMusic);
el.btnBgAddSelected?.addEventListener('click', () => {
  const tid = el.bgAddTrackSelect?.value;
  if (!tid) return toast('Pick an MP3 or MP4 song from the dropdown first');
  el.bgAddTrackSelect.value = '';
  addTracksToBgMusic([tid], { autoActivate: true });
});

el.bgTracksList?.addEventListener('click', async (e) => {
  const playBtn = e.target.closest('[data-bg-play]');
  if (playBtn) {
    const tid = playBtn.dataset.bgPlay;
    if (!state.settings.bgMusicEnabled || state.settings.bgMusicSource !== 'custom') {
      state.settings.bgMusicEnabled = true;
      state.settings.bgMusicSource = 'custom';
      saveSettings({ bgMusicEnabled: true, bgMusicSource: 'custom' });
      syncSettingsUi();
    }
    if (isStagePlaying()) {
      if (isYoutubeEmbedActive()) ytStagePlayer.pause();
      else el.mediaPlayer.pause();
    }
    await bgMusic.playSpecificTrack(tid);
    return;
  }
  const upBtn = e.target.closest('[data-bg-up]');
  if (upBtn) {
    const idx = Number(upBtn.dataset.bgUp);
    return moveBgMusicTrack(idx, idx - 1);
  }
  const downBtn = e.target.closest('[data-bg-down]');
  if (downBtn) {
    const idx = Number(downBtn.dataset.bgDown);
    return moveBgMusicTrack(idx, idx + 1);
  }
  const remBtn = e.target.closest('[data-bg-remove]');
  if (remBtn) {
    return removeBgMusicTrack(remBtn.dataset.bgRemove);
  }
});

// Fair Play Rotation & Queue Settings
el.btnFairPlay.addEventListener('click', () => {
  state.settings.fairPlayRotation = !state.settings.fairPlayRotation;
  syncSettingsUi();
  saveSettings({ fairPlayRotation: state.settings.fairPlayRotation });
  if (state.settings.fairPlayRotation) {
    rotateQueueFairPlayNow({ silent: true });
    toast('Fair Play Singer Rotation ON — singers auto-interleave!', 'accent');
  } else {
    toast('Fair Play Singer Rotation OFF');
  }
});

el.btnRotateQueue.addEventListener('click', () => rotateQueueFairPlayNow());

el.btnLoopQueue.addEventListener('click', () => {
  state.settings.loopQueue = !state.settings.loopQueue;
  el.btnLoopQueue.classList.toggle('btn-active', state.settings.loopQueue);
  saveSettings({ loopQueue: state.settings.loopQueue });
  toast(state.settings.loopQueue ? 'Queue Loop ON' : 'Queue Loop OFF');
});

el.btnPasteQueue.addEventListener('click', () => pasteCopiedFiles({ forceQueue: true }));
el.btnSaveQueuePlaylist.addEventListener('click', saveCurrentQueueAsPlaylist);
el.btnShuffleQueue.addEventListener('click', shuffleQueue);
el.btnClearQueue.addEventListener('click', clearQueue);

el.queueList.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'preview-track') openTrackPreview(btn.dataset.tid);
  else if (action === 'play-now') playQueuedItemNow(btn.dataset.qid);
  else if (action === 'remove') removeQueueItem(btn.dataset.qid);
  else if (action === 'move-top') moveQueueItem(Number(btn.dataset.index), 0);
  else if (action === 'edit-singer') editQueueSinger(btn.dataset.qid);
});

// Playlists Events
el.btnCreatePlaylist.addEventListener('click', async () => {
  const pl = await createPlaylist(el.newPlaylistName.value);
  if (pl) {
    el.newPlaylistName.value = '';
    state.activePlaylistId = pl.id;
    switchTab('playlists');
    renderPlaylists();
  }
});

el.newPlaylistName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnCreatePlaylist.click();
});

// Sidebar Navigation (Sources + Saved Playlists)
document.querySelectorAll('.sidebar-item[data-browser-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.browserView;
    const preset = btn.dataset.filterPreset;
    if (view === 'library' && preset) {
      state.formatFilter = preset;
      state.folderFilter = '';
      state.libraryRenderLimit = 120;
      document.querySelectorAll('.filter-chip').forEach((c) =>
        c.classList.toggle('active', c.dataset.filter === preset)
      );
      renderLibrary();
    }
    switchTab(view);
    if (view === 'youtube-live') {
      setTimeout(() => el.dockYtSearchInput?.focus(), 40);
    }
  });
});

el.sidebarPlaylistsList?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sidebar-pl]');
  if (!btn) return;
  state.activePlaylistId = btn.dataset.sidebarPl;
  switchTab('playlists');
  renderPlaylists();
});

el.btnSidebarLinkFolder?.addEventListener('click', openFolderModal);

el.playlistsList.addEventListener('click', (e) => {
  const appendBtn = e.target.closest('[data-pl-append]');
  if (appendBtn) return loadPlaylistToQueue(appendBtn.dataset.plAppend, { mode: 'append' });
  const playBtn = e.target.closest('[data-pl-play]');
  if (playBtn) return loadPlaylistToQueue(playBtn.dataset.plPlay, { mode: 'replace', playNow: true });
  const openEl = e.target.closest('[data-pl-open]');
  if (openEl) {
    state.activePlaylistId = openEl.dataset.plOpen;
    switchTab('playlists');
    renderPlaylists();
  }
});

el.btnPlBack.addEventListener('click', () => {
  state.activePlaylistId = null;
  renderPlaylists();
});
el.btnPlRename.addEventListener('click', renameActivePlaylist);
el.btnPlDelete.addEventListener('click', () => {
  if (state.activePlaylistId) deletePlaylist(state.activePlaylistId);
});
el.btnPlQueueAppend.addEventListener('click', () => {
  if (state.activePlaylistId) loadPlaylistToQueue(state.activePlaylistId, { mode: 'append' });
});
el.btnPlQueueReplace.addEventListener('click', () => {
  if (state.activePlaylistId) {
    loadPlaylistToQueue(state.activePlaylistId, { mode: 'replace', playNow: true });
  }
});
el.btnPlAddSelected.addEventListener('click', () => {
  const tid = el.plAddTrackSelect.value;
  if (!tid || !state.activePlaylistId) return;
  addTrackToPlaylist(state.activePlaylistId, tid);
  el.plAddTrackSelect.value = '';
});
el.btnPastePlaylist.addEventListener('click', () => {
  if (state.activePlaylistId) {
    pasteCopiedFiles({ forcePlaylistId: state.activePlaylistId });
  }
});

el.plItemsList.addEventListener('click', (e) => {
  const prevBtn = e.target.closest('[data-pl-item-preview]');
  if (prevBtn) return openTrackPreview(prevBtn.dataset.plItemPreview);
  const playBtn = e.target.closest('[data-pl-item-play]');
  if (playBtn) return playTrackNow(playBtn.dataset.plItemPlay);
  const qBtn = e.target.closest('[data-pl-item-queue]');
  if (qBtn) return enqueueTrack(qBtn.dataset.plItemQueue);

  const upBtn = e.target.closest('[data-pl-item-up]');
  if (upBtn && state.activePlaylistId) {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    const idx = Number(upBtn.dataset.plItemUp);
    if (pl && idx > 0) {
      const reordered = [...pl.items];
      [reordered[idx - 1], reordered[idx]] = [reordered[idx], reordered[idx - 1]];
      pl.items = reordered;
      renderPlaylists();
      updatePlaylistItems(pl.id, reordered);
    }
    return;
  }
  const downBtn = e.target.closest('[data-pl-item-down]');
  if (downBtn && state.activePlaylistId) {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    const idx = Number(downBtn.dataset.plItemDown);
    if (pl && idx < pl.items.length - 1) {
      const reordered = [...pl.items];
      [reordered[idx], reordered[idx + 1]] = [reordered[idx + 1], reordered[idx]];
      pl.items = reordered;
      renderPlaylists();
      updatePlaylistItems(pl.id, reordered);
    }
    return;
  }

  const remBtn = e.target.closest('[data-pl-item-remove]');
  if (remBtn && state.activePlaylistId) {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (!pl) return;
    const idx = Number(remBtn.dataset.plItemRemove);
    const prevItems = [...pl.items];
    const removedItem = pl.items[idx];
    const removedTrack = removedItem ? state.tracks.get(removedItem.trackId) : null;
    const updated = pl.items.filter((_, i) => i !== idx);
    pl.items = updated;
    renderPlaylists();
    updatePlaylistItems(pl.id, updated);
    toast(`Removed "${removedTrack?.title || 'song'}" from "${pl.name}"`, {
      undo: () => {
        pl.items = prevItems;
        renderPlaylists();
        updatePlaylistItems(pl.id, prevItems);
        toast(`Restored "${removedTrack?.title || 'song'}"`, 'accent');
      },
    });
  }
});

// Add-to-Playlist Modal Events
el.addPlChoices.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-pick-playlist]');
  if (!btn || !state.pendingAddTrackId) return;
  await addTrackToPlaylist(btn.dataset.pickPlaylist, state.pendingAddTrackId);
  closeModal('modal-add-to-playlist');
});

el.btnAddPlCreate.addEventListener('click', async () => {
  const name = el.addPlNewName.value.trim();
  if (!name || !state.pendingAddTrackId) return;
  const pl = await createPlaylist(name);
  if (pl) {
    await addTrackToPlaylist(pl.id, state.pendingAddTrackId);
    closeModal('modal-add-to-playlist');
  }
});

// Library Search, Sort, Filter & Selected Track Bar Actions
el.librarySearch.addEventListener('input', () => {
  state.searchQuery = el.librarySearch.value;
  state.libraryRenderLimit = 120;
  renderLibrary();
});

el.btnClearLibSearch?.addEventListener('click', () => {
  state.searchQuery = '';
  el.librarySearch.value = '';
  state.libraryRenderLimit = 120;
  renderLibrary();
  el.librarySearch.focus();
});

el.librarySort?.addEventListener('change', () => {
  state.librarySort = el.librarySort.value;
  state.libraryRenderLimit = 120;
  renderLibrary();
});

document.querySelectorAll('.filter-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.formatFilter = chip.dataset.filter;
    state.libraryRenderLimit = 120;
    document.querySelectorAll('.filter-chip').forEach((c) =>
      c.classList.toggle('active', c === chip)
    );
    switchTab('library');
    renderLibrary();
  });
});

// Seamless infinite scroll for large libraries (3,700+ songs)
el.libraryList.addEventListener('scroll', () => {
  const remainingPx = el.libraryList.scrollHeight - el.libraryList.scrollTop - el.libraryList.clientHeight;
  if (remainingPx < 240) {
    const total = getFilteredLibraryTracks().length;
    if (state.libraryRenderLimit < total) {
      state.libraryRenderLimit += 180;
      renderLibrary();
    }
  }
});

// Selected Song Manipulation Bar
el.btnSelPreview?.addEventListener('click', () => state.selectedTrackId && openTrackPreview(state.selectedTrackId));
el.btnSelPlay?.addEventListener('click', () => state.selectedTrackId && playTrackNow(state.selectedTrackId));
el.btnSelNext?.addEventListener('click', () => state.selectedTrackId && enqueueTrack(state.selectedTrackId, { playNext: true }));
el.btnSelQueue?.addEventListener('click', () => state.selectedTrackId && enqueueTrack(state.selectedTrackId));
el.btnSelPlaylist?.addEventListener('click', () => state.selectedTrackId && openAddToPlaylistModal(state.selectedTrackId));
el.btnSelEdit?.addEventListener('click', () => state.selectedTrackId && editTrackMetadata(state.selectedTrackId));

// Private Video Preview Modal Controls
el.btnPreviewMute?.addEventListener('click', () => {
  state.previewMuted = !state.previewMuted;
  syncPreviewMuteButton();
  if (state.previewTarget?.type === 'local') {
    el.previewVideo.muted = state.previewMuted;
  } else if (state.previewTarget?.type === 'youtube') {
    sendPreviewIframeCommand(state.previewMuted ? 'mute' : 'unMute');
  }
});

el.previewControlsBar?.addEventListener('click', (e) => {
  const jumpBtn = e.target.closest('[data-preview-jump]');
  if (!jumpBtn) return;
  const sec = Number(jumpBtn.dataset.previewJump) || 0;
  if (state.previewTarget?.type === 'local') {
    const dur = el.previewVideo.duration;
    el.previewVideo.currentTime = Number.isFinite(dur) && dur > 2 ? Math.min(sec, Math.max(0, dur - 2)) : sec;
    el.previewVideo.play().catch(() => {});
  } else if (state.previewTarget?.type === 'youtube') {
    sendPreviewIframeCommand('seekTo', [sec, true]);
    sendPreviewIframeCommand('playVideo');
  }
});

el.btnPreviewPlayStage?.addEventListener('click', () => {
  const tid = state.previewTarget?.trackId;
  if (!tid) return;
  closePreviewModal();
  playTrackNow(tid);
});
el.btnPreviewQueue?.addEventListener('click', () => {
  const tid = state.previewTarget?.trackId;
  if (!tid) return;
  enqueueTrack(tid);
  closePreviewModal();
});
el.btnPreviewNext?.addEventListener('click', () => {
  const tid = state.previewTarget?.trackId;
  if (!tid) return;
  enqueueTrack(tid, { playNext: true });
  closePreviewModal();
});
el.btnPreviewPlaylist?.addEventListener('click', () => {
  const tid = state.previewTarget?.trackId;
  if (!tid) return;
  closePreviewModal();
  openAddToPlaylistModal(tid);
});
el.btnPreviewYtStream?.addEventListener('click', async () => {
  const yt = state.previewTarget;
  if (!yt || yt.type !== 'youtube') return;
  await streamYoutubeItem(yt, { playNow: true, autoQueue: false });
});
el.btnPreviewYtQueue?.addEventListener('click', async () => {
  const yt = state.previewTarget;
  if (!yt || yt.type !== 'youtube') return;
  await streamYoutubeItem(yt, { playNow: false, autoQueue: true });
  closePreviewModal();
});
el.btnPreviewYtDlMp4?.addEventListener('click', async () => {
  const yt = state.previewTarget;
  if (!yt || yt.type !== 'youtube') return;
  await submitYoutubeDownload({ url: yt.url, format: 'mp4', quality: el.ytModalQuality?.value || '1080', autoQueue: false });
  closePreviewModal();
});
el.btnPreviewYtDlMp3?.addEventListener('click', async () => {
  const yt = state.previewTarget;
  if (!yt || yt.type !== 'youtube') return;
  await submitYoutubeDownload({ url: yt.url, format: 'mp3', quality: '1080', autoQueue: false });
  closePreviewModal();
});

// Draggable Horizontal Splitter between Stage/Queue (Top) and Full-Width Song Deck (Bottom)
(() => {
  const savedPct = Number(localStorage.getItem('stagebox-deck-height-pct'));
  if (Number.isFinite(savedPct) && savedPct >= 26 && savedPct <= 68 && el.deckRow) {
    el.deckRow.style.setProperty('--deck-height', `${savedPct}%`);
  }
  if (!el.workspaceSplitter || !el.deckRow) return;
  let draggingSplit = false;
  const workspaceEl = document.getElementById('dj-workspace');
  const onPointerMove = (ev) => {
    if (!draggingSplit || !workspaceEl) return;
    const rect = workspaceEl.getBoundingClientRect();
    if (rect.height <= 0) return;
    const pct = Math.max(26, Math.min(68, ((ev.clientY - rect.top) / rect.height) * 100));
    el.deckRow.style.setProperty('--deck-height', `${pct.toFixed(1)}%`);
    localStorage.setItem('stagebox-deck-height-pct', pct.toFixed(1));
  };
  const onPointerUp = () => {
    if (!draggingSplit) return;
    draggingSplit = false;
    el.workspaceSplitter.classList.remove('dragging');
    document.body.style.userSelect = '';
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
  };
  el.workspaceSplitter.addEventListener('pointerdown', (ev) => {
    draggingSplit = true;
    el.workspaceSplitter.classList.add('dragging');
    document.body.style.userSelect = 'none';
    ev.preventDefault();
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  });
})();

el.btnRescanFolders.addEventListener('click', async () => {
  if (!state.folders.length) {
    openFolderModal();
    return;
  }
  try {
    const data = await api('/api/folders/rescan', { method: 'POST' });
    applyServerState(data.state);
    toast(`Rescanned folders — ${data.totalTracks} tracks (${data.newlyAdded} new)`, 'accent');
  } catch (err) {
    toast(err.message || 'Rescan failed', 'error');
  }
});

el.btnQueueAll.addEventListener('click', () => {
  const visible = getFilteredLibraryTracks();
  if (!visible.length) return;
  for (const t of visible) enqueueTrack(t.id, { silent: true });
  toast(`Added ${visible.length} song${visible.length > 1 ? 's' : ''} to queue!`, 'accent');
  if (!state.current && state.queue.length > 0) playNextFromQueue({ autoPlay: true });
  switchTab('queue');
});

el.foldersBar.addEventListener('click', async (e) => {
  if (e.target.closest('[data-open-default-folder]')) {
    return openDefaultKaraokeFolder();
  }
  const btn = e.target.closest('button[data-remove-folder]');
  if (btn) {
    try {
      const data = await api('/api/folders', {
        method: 'DELETE',
        body: JSON.stringify({ path: btn.dataset.removeFolder }),
      });
      if (state.folderFilter === btn.dataset.removeFolder) state.folderFilter = '';
      applyServerState(data.state);
      toast('Unlinked folder from library');
    } catch (err) {
      toast(err.message || 'Failed to unlink folder', 'error');
    }
    return;
  }
  const tag = e.target.closest('[data-filter-folder]');
  if (tag) {
    const fp = tag.dataset.filterFolder;
    state.folderFilter = state.folderFilter === fp ? '' : fp;
    state.libraryRenderLimit = 120;
    switchTab('library');
    renderLibrary();
  }
});

async function toggleTrackFavorite(trackId) {
  const track = state.tracks.get(trackId);
  if (!track) return;
  const nextFav = !track.favorite;
  track.favorite = nextFav;
  renderAll();
  if (!track.isSession) {
    try {
      await api(`/api/tracks/${encodeURIComponent(trackId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ favorite: nextFav }),
      });
    } catch (err) {
      toast(err.message || 'Could not update favorite', 'error');
      return;
    }
  }
  toast(nextFav ? `Added "${track.title}" to ★ Favorites` : `Removed "${track.title}" from Favorites`, 'accent');
}

async function editTrackMetadata(trackId) {
  const track = state.tracks.get(trackId);
  if (!track) return;
  const currentTags = Array.isArray(track.tags) ? track.tags.join(', ') : '';
  const res = await showPromptDialog({
    title: 'Edit Song Info & Tags',
    message: 'Update how this song appears and add tags (e.g. Afrobeats, Duet, 90s):',
    confirmText: 'Save Info',
    fields: [
      { name: 'title', label: 'Song Title', value: track.title, placeholder: 'Song title', maxLength: 200 },
      { name: 'artist', label: 'Artist', value: track.artist, placeholder: 'Artist name', maxLength: 120 },
      { name: 'tags', label: 'Tags (comma-separated)', value: currentTags, placeholder: 'e.g. Party, Duet, 90s', maxLength: 160 },
    ],
  });
  if (!res) return;
  const nextTitle = (res.title || '').trim();
  const nextArtist = (res.artist || '').trim();
  const nextTags = String(res.tags || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!nextTitle) return toast('Song title cannot be empty', 'error');

  track.title = nextTitle;
  track.artist = nextArtist || 'Local Track';
  track.tags = nextTags;
  if (!track.isSession) {
    try {
      await api(`/api/tracks/${encodeURIComponent(trackId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: track.title, artist: track.artist, tags: track.tags }),
      });
    } catch (err) {
      toast(err.message || 'Could not update song info', 'error');
      return;
    }
  }
  renderAll();
  broadcastTvState(true);
  toast(`Updated "${track.title}"`, 'accent');
}

el.tagFilterBar?.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-tag-filter]');
  if (!chip) return;
  state.activeTagFilter = chip.dataset.tagFilter || '';
  renderLibrary();
});

el.libraryList.addEventListener('click', (e) => {
  if (e.target.closest('#btn-load-more-songs')) {
    state.libraryRenderLimit += 200;
    renderLibrary();
    return;
  }
  const btn = e.target.closest('button[data-action]');
  if (btn) {
    const { action, tid } = btn.dataset;
    if (action === 'preview') openTrackPreview(tid);
    else if (action === 'enqueue') enqueueTrack(tid);
    else if (action === 'play-next') enqueueTrack(tid, { playNext: true });
    else if (action === 'toggle-fav') toggleTrackFavorite(tid);
    else if (action === 'toggle-bg') {
      const inBg = (state.settings.bgMusicTracks || []).includes(tid);
      if (inBg) removeBgMusicTrack(tid);
      else addTracksToBgMusic([tid], { autoActivate: true });
    } else if (action === 'edit-meta') editTrackMetadata(tid);
    else if (action === 'add-playlist') openAddToPlaylistModal(tid);
    else if (action === 'play-now') playTrackNow(tid);
    else if (action === 'save-disk') saveSessionTrackToDisk(tid);
    return;
  }
  const row = e.target.closest('.song-row[data-tid]');
  if (row) {
    const tid = row.dataset.tid;
    state.selectedTrackId = state.selectedTrackId === tid ? null : tid;
    el.libraryList.querySelectorAll('.song-row.selected').forEach((r) => r.classList.remove('selected'));
    if (state.selectedTrackId === tid) row.classList.add('selected');
    updateSelectedTrackBar();
  }
});

el.historyList.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const { action, tid } = btn.dataset;
  if (action === 'preview') openTrackPreview(tid);
  else if (action === 'play-now') playTrackNow(tid);
  else if (action === 'requeue') enqueueTrack(tid, { singer: btn.dataset.singer || '' });
});

// Folder Browser Modal Delegation
el.quickLocations.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-quick-path]');
  if (btn) browseFolder(btn.dataset.quickPath);
});

el.folderBrowserList.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-browse-path]');
  if (btn) browseFolder(btn.dataset.browsePath);
});

el.btnFolderUp.addEventListener('click', () => {
  if (state.browseParent) browseFolder(state.browseParent);
});

el.btnConfirmLinkFolder.addEventListener('click', confirmLinkCurrentFolder);
el.btnNativeMacFiles.addEventListener('click', pickNativeMacFiles);

// Close Modal Buttons & Backdrop Click
document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});
document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal(backdrop.id);
  });
});

// === INTERNAL LIBRARY -> QUEUE / SIDEBAR PLAYLIST DRAG & DROP ===
let draggingLibraryTrackId = null;

el.libraryList.addEventListener('dragstart', (e) => {
  const item = e.target.closest('[data-drag-tid]');
  if (!item) return;
  draggingLibraryTrackId = item.dataset.dragTid;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/stagebox-track', draggingLibraryTrackId);
  item.classList.add('dragging');
});

el.libraryList.addEventListener('dragend', (e) => {
  draggingLibraryTrackId = null;
  e.target.closest('[data-drag-tid]')?.classList.remove('dragging');
  document.querySelectorAll('.drop-hover').forEach((b) => b.classList.remove('drop-hover'));
});

// Drop a library track onto the top-right Queue panel to enqueue
el.drawerPanel?.addEventListener('dragover', (e) => {
  if (!draggingLibraryTrackId) return;
  e.preventDefault();
  el.drawerPanel.classList.add('drop-hover');
});
el.drawerPanel?.addEventListener('dragleave', () => el.drawerPanel.classList.remove('drop-hover'));
el.drawerPanel?.addEventListener('drop', (e) => {
  if (!draggingLibraryTrackId) return;
  e.preventDefault();
  e.stopPropagation();
  el.drawerPanel.classList.remove('drop-hover');
  const tid = draggingLibraryTrackId;
  draggingLibraryTrackId = null;
  enqueueTrack(tid);
});

// Drop a library track onto any Playlist in the sidebar
el.sidebarPlaylistsList?.addEventListener('dragover', (e) => {
  if (!draggingLibraryTrackId) return;
  const plBtn = e.target.closest('[data-sidebar-pl]');
  if (!plBtn) return;
  e.preventDefault();
  plBtn.classList.add('drop-hover');
});
el.sidebarPlaylistsList?.addEventListener('dragleave', (e) => {
  e.target.closest('[data-sidebar-pl]')?.classList.remove('drop-hover');
});
el.sidebarPlaylistsList?.addEventListener('drop', (e) => {
  if (!draggingLibraryTrackId) return;
  const plBtn = e.target.closest('[data-sidebar-pl]');
  if (!plBtn) return;
  e.preventDefault();
  e.stopPropagation();
  plBtn.classList.remove('drop-hover');
  const tid = draggingLibraryTrackId;
  draggingLibraryTrackId = null;
  addTrackToPlaylist(plBtn.dataset.sidebarPl, tid);
});

// === GLOBAL DRAG & DROP FILES & FOLDERS (CONTEXT-AWARE) ===
function updateDropOverlayCopy() {
  if (state.activeTab === 'playlists' && state.activePlaylistId) {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    el.dropOverlayTitle.textContent = `Drop to Add to Playlist "${pl?.name || 'Playlist'}"`;
    el.dropOverlayDesc.textContent = 'MP4, MP3, or entire folders will be imported and added straight to this playlist.';
  } else if (state.activeTab === 'queue') {
    el.dropOverlayTitle.textContent = 'Drop to Add Directly to Queue';
    el.dropOverlayDesc.textContent = 'MP4, MP3, or folders will line up in your private Up Next queue immediately.';
  } else {
    el.dropOverlayTitle.textContent = 'Drop MP4, MP3, Folders, or Lyric Files';
    el.dropOverlayDesc.textContent = 'Files load instantaneously from your computer with zero subscriptions.';
  }
}

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (dragSrcIndex !== null || plDragSrcIndex !== null || draggingLibraryTrackId !== null) return;
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  updateDropOverlayCopy();
  el.dropOverlay.classList.add('visible');
});

window.addEventListener('dragover', (e) => {
  if (dragSrcIndex !== null || plDragSrcIndex !== null || draggingLibraryTrackId !== null) return;
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
});

window.addEventListener('dragleave', () => {
  if (dragSrcIndex !== null || plDragSrcIndex !== null || draggingLibraryTrackId !== null) return;
  if (dragDepth > 0) dragDepth--;
  if (dragDepth === 0) el.dropOverlay.classList.remove('visible');
});

window.addEventListener('drop', (e) => {
  if (dragSrcIndex !== null || plDragSrcIndex !== null || draggingLibraryTrackId !== null) return;
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  dragDepth = 0;
  el.dropOverlay.classList.remove('visible');
  const target = getCurrentListTarget();
  // If user drops directly on the drawer while on Queue tab, or anywhere while Queue is active, route to Queue
  if (el.drawerPanel.contains(e.target) && state.activeTab === 'queue') {
    target.autoQueue = true;
  }
  handleLocalFiles(e.dataTransfer.files, target);
});

// === COPY & PASTE FILES (CMD+V / CTRL+V) ===
let lastPasteAt = 0;
window.addEventListener('paste', async (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const now = Date.now();
  if (now - lastPasteAt < 300) return;
  lastPasteAt = now;

  // 1. Desktop Electron app: read native OS multi-file Finder / Explorer clipboard first
  if (window.stageboxDesktop?.readClipboardFiles) {
    const paths = await window.stageboxDesktop.readClipboardFiles();
    if (paths && paths.length > 0) {
      e.preventDefault();
      await importDiskPaths(paths, getCurrentListTarget());
      return;
    }
  }

  // 2. Browser / clipboardData files (e.g. copied single file)
  const files = e.clipboardData?.files;
  if (files && files.length > 0) {
    e.preventDefault();
    await handleLocalFiles(files, getCurrentListTarget());
    return;
  }

  // 3. Pasted plain-text file paths (Finder "Copy as Pathname" or Windows "Copy as path")
  const text = e.clipboardData?.getData('text/plain') || '';
  const textPaths = parsePlainTextPathsClient(text);
  if (textPaths.length > 0) {
    e.preventDefault();
    await importDiskPaths(textPaths, getCurrentListTarget());
  }
});

// === KEYBOARD SHORTCUTS ===
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (e.key === 'Escape') document.activeElement.blur();
    return;
  }

  if (e.key === 'Escape') {
    closePreviewModal();
    document.querySelectorAll('.modal-backdrop.open').forEach((m) => closeModal(m.id));
    return;
  }

  const key = e.key.toLowerCase();
  if (e.code === 'Space') {
    e.preventDefault();
    togglePlayPause();
  } else if (key === 'n') {
    playNextFromQueue({ autoPlay: true });
  } else if (key === 'r' && !e.metaKey && !e.ctrlKey) {
    el.btnRestart.click();
  } else if (key === 'f' && !e.metaKey && !e.ctrlKey) {
    el.btnFullscreen.click();
  } else if (key === 'm') {
    el.btnMute.click();
  } else if (e.key === 'ArrowRight') {
    if (state.current) {
      const nextT = Math.min(getStageDuration() || 0, getStageCurrentTime() + 5);
      if (isYoutubeEmbedActive()) ytStagePlayer.seekTo(nextT);
      else el.mediaPlayer.currentTime = nextT;
    }
  } else if (e.key === 'ArrowLeft') {
    if (state.current) {
      const nextT = Math.max(0, getStageCurrentTime() - 5);
      if (isYoutubeEmbedActive()) ytStagePlayer.seekTo(nextT);
      else el.mediaPlayer.currentTime = nextT;
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    const next = Math.min(100, Number(el.volumeSlider.value) + 5);
    el.volumeSlider.value = String(next);
    el.volumeSlider.dispatchEvent(new Event('input'));
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    const next = Math.max(0, Number(el.volumeSlider.value) - 5);
    el.volumeSlider.value = String(next);
    el.volumeSlider.dispatchEvent(new Event('input'));
  }
});

// === LIBRARY TOOLS (v1.9.0: DUPLICATE FINDER, TITLE CLEANUP & PRINTABLE SONGBOOK PDF) ===
const ltState = {
  activeTab: 'duplicates',
  dupGroups: [],
  dupKeepChoices: new Map(), // groupKey -> keepId
  dupRenderLimit: 60,
  cleanItems: [],
  cleanSelectedIds: new Set(),
  cleanRenderLimit: 100,
};

const ltEl = {
  modal: document.getElementById('modal-library-tools'),
  btnOpen: document.getElementById('btn-open-library-tools'),
  btnSideDup: document.getElementById('btn-sidebar-duplicates'),
  btnSideClean: document.getElementById('btn-sidebar-cleanup'),
  btnSideSongbook: document.getElementById('btn-sidebar-songbook'),
  dupSummary: document.getElementById('lt-dup-summary'),
  dupList: document.getElementById('lt-dup-list'),
  btnDupScan: document.getElementById('btn-lt-dup-scan'),
  btnDupCleanAll: document.getElementById('btn-lt-dup-clean-all'),
  chkDupTrash: document.getElementById('chk-lt-dup-trash'),
  cleanSummary: document.getElementById('lt-clean-summary'),
  cleanList: document.getElementById('lt-clean-list'),
  btnCleanToggleAll: document.getElementById('btn-lt-clean-toggle-all'),
  btnCleanApply: document.getElementById('btn-lt-clean-apply'),
  sbSort: document.getElementById('lt-sb-sort'),
  sbFormat: document.getElementById('lt-sb-format'),
  sbQrBox: document.getElementById('lt-sb-qr-box'),
  sbTitle: document.getElementById('lt-sb-title'),
  sbStats: document.getElementById('lt-sb-stats'),
  sbUrl: document.getElementById('lt-sb-url'),
  btnExportPdf: document.getElementById('btn-export-songbook-pdf'),
  btnPreviewSb: document.getElementById('btn-preview-songbook'),
};

function formatFileSizeMb(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return '';
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}

function switchLibraryToolsTab(tab) {
  ltState.activeTab = tab;
  document.querySelectorAll('[data-lt-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ltTab === tab);
  });
  ['duplicates', 'cleanup', 'songbook'].forEach((name) => {
    document.getElementById(`lt-pane-${name}`)?.classList.toggle('active', name === tab);
  });
  if (tab === 'duplicates') loadDuplicateGroups();
  else if (tab === 'cleanup') loadTitleCleanupPreview();
  else if (tab === 'songbook') loadSongbookPreviewSummary();
}

function openLibraryToolsModal(tab = 'duplicates') {
  openModal('modal-library-tools');
  switchLibraryToolsTab(tab);
}

async function loadDuplicateGroups() {
  if (!ltEl.dupSummary || !ltEl.dupList) return;
  ltEl.dupSummary.textContent = 'Scanning library for duplicates…';
  ltEl.dupList.innerHTML = '';
  if (ltEl.btnDupCleanAll) ltEl.btnDupCleanAll.disabled = true;
  try {
    const data = await api('/api/library/duplicates');
    ltState.dupGroups = Array.isArray(data.groups) ? data.groups : [];
    ltState.dupKeepChoices.clear();
    ltState.dupRenderLimit = 60;
    for (const g of ltState.dupGroups) {
      ltState.dupKeepChoices.set(g.groupKey, g.recommendedKeepId);
    }
    renderDuplicateGroups();
  } catch (err) {
    ltEl.dupSummary.textContent = err.message || 'Could not scan for duplicates.';
  }
}

function renderDuplicateGroups() {
  const groups = ltState.dupGroups || [];
  const extraCount = groups.reduce((acc, g) => acc + Math.max(0, g.tracks.length - 1), 0);
  if (ltEl.btnDupCleanAll) ltEl.btnDupCleanAll.disabled = groups.length === 0;

  if (groups.length === 0) {
    ltEl.dupSummary.textContent = 'No duplicate songs found — your library looks clean!';
    ltEl.dupList.innerHTML = '<div class="lt-empty">No matching duplicate songs were detected across your library.</div>';
    return;
  }

  ltEl.dupSummary.textContent = `Found ${groups.length.toLocaleString()} duplicate group${groups.length === 1 ? '' : 's'} (${extraCount.toLocaleString()} extra cop${extraCount === 1 ? 'y' : 'ies'})`;
  const visible = groups.slice(0, ltState.dupRenderLimit);
  let html = visible
    .map((g) => {
      const keepId = ltState.dupKeepChoices.get(g.groupKey) || g.recommendedKeepId;
      const rows = g.tracks
        .map((t) => {
          const fmtClass = t.isYoutubeStream ? 'yt' : t.mediaType === 'video' ? 'mp4' : 'mp3';
          const sizeStr = formatFileSizeMb(t.size);
          const durStr = t.duration ? formatTime(t.duration) : '';
          return `
            <label class="lt-dup-row">
              <input type="radio" name="dup-${escapeHtml(g.groupKey)}" value="${escapeHtml(t.id)}" data-dup-keep="${escapeHtml(g.groupKey)}" ${t.id === keepId ? 'checked' : ''} />
              <div class="lt-dup-meta">
                <div class="lt-dup-name">${escapeHtml(t.title)}</div>
                <div class="lt-dup-sub">
                  <span class="format-pill ${fmtClass}">${escapeHtml(t.format || 'MEDIA')}</span>
                  ${t.recommended ? '<span class="lt-rec-badge">Recommended</span>' : ''}
                  ${sizeStr ? `<span>${escapeHtml(sizeStr)}</span>` : ''}
                  ${durStr ? `<span>&bull; ${escapeHtml(durStr)}</span>` : ''}
                  ${t.favorite ? '<span>&bull; &#9733; Favorite</span>' : ''}
                  ${t.hasLyrics ? '<span>&bull; Lyrics</span>' : ''}
                  <span style="opacity:0.75">${escapeHtml(t.fileName || '')}</span>
                </div>
              </div>
            </label>
          `;
        })
        .join('');
      return `
        <div class="lt-dup-card">
          <div class="lt-dup-head">
            <strong>${escapeHtml(g.displayTitle)} (${g.tracks.length} copies)</strong>
            <button class="btn btn-cyan btn-sm" type="button" data-dup-resolve="${escapeHtml(g.groupKey)}">Keep Selected &amp; Merge</button>
          </div>
          ${rows}
        </div>
      `;
    })
    .join('');

  if (groups.length > visible.length) {
    html += `<button class="btn btn-secondary btn-sm" type="button" id="btn-lt-dup-more" style="align-self:center">Show more (${groups.length - visible.length} remaining)</button>`;
  }
  ltEl.dupList.innerHTML = html;
}

async function resolveDuplicateEntries(entries) {
  if (!entries.length) return;
  const wantTrash = Boolean(ltEl.chkDupTrash?.checked);
  const canDesktopTrash = Boolean(window.stageboxDesktop?.trashFiles);
  if (wantTrash && !canDesktopTrash) {
    const ok = await showConfirmDialog({
      title: 'Delete duplicate files from disk?',
      message: 'This will permanently delete the extra duplicate files from your karaoke folder. Continue?',
      confirmText: 'Delete Files',
      danger: true,
    });
    if (!ok) return;
  }

  try {
    const res = await api('/api/library/duplicates/resolve', {
      method: 'POST',
      body: JSON.stringify({
        groups: entries,
        deleteFiles: wantTrash && !canDesktopTrash,
      }),
    });

    let trashedCount = res.deletedFilesCount || 0;
    if (wantTrash && canDesktopTrash && Array.isArray(res.removedPaths) && res.removedPaths.length > 0) {
      const trashRes = await window.stageboxDesktop.trashFiles(res.removedPaths);
      trashedCount = trashRes?.trashed || 0;
    }

    const extraMsg = wantTrash ? ` and moved ${trashedCount} file${trashedCount === 1 ? '' : 's'} to Trash` : '';
    toast(`Removed ${res.removedCount} duplicate${res.removedCount === 1 ? '' : 's'} (playlists & queue preserved)${extraMsg}!`, 'accent');
    await loadDuplicateGroups();
  } catch (err) {
    toast(err.message || 'Could not resolve duplicates', 'error');
  }
}

async function loadTitleCleanupPreview() {
  if (!ltEl.cleanSummary || !ltEl.cleanList) return;
  ltEl.cleanSummary.textContent = 'Scanning titles for karaoke clutter…';
  ltEl.cleanList.innerHTML = '';
  if (ltEl.btnCleanApply) ltEl.btnCleanApply.disabled = true;
  try {
    const data = await api('/api/library/title-cleanup/preview');
    ltState.cleanItems = Array.isArray(data.items) ? data.items : [];
    ltState.cleanSelectedIds = new Set(ltState.cleanItems.map((it) => it.id));
    ltState.cleanRenderLimit = 100;
    renderTitleCleanupPreview();
  } catch (err) {
    ltEl.cleanSummary.textContent = err.message || 'Could not scan titles.';
  }
}

function renderTitleCleanupPreview() {
  const items = ltState.cleanItems || [];
  const selectedCount = ltState.cleanSelectedIds.size;
  if (ltEl.btnCleanApply) {
    ltEl.btnCleanApply.disabled = selectedCount === 0;
    ltEl.btnCleanApply.textContent =
      selectedCount > 0 ? `Clean ${selectedCount.toLocaleString()} Title${selectedCount === 1 ? '' : 's'}` : 'Clean Selected Titles';
  }
  if (items.length === 0) {
    ltEl.cleanSummary.textContent = 'All song titles are already clean!';
    ltEl.cleanList.innerHTML = '<div class="lt-empty">No karaoke clutter like "(Karaoke Version)" or "Sing King" was found.</div>';
    return;
  }

  ltEl.cleanSummary.textContent = `${items.length.toLocaleString()} song${items.length === 1 ? '' : 's'} can be cleaned (${selectedCount.toLocaleString()} selected)`;
  const visible = items.slice(0, ltState.cleanRenderLimit);
  let html = visible
    .map((it) => {
      const checked = ltState.cleanSelectedIds.has(it.id);
      const oldLabel = it.oldArtist ? `${it.oldArtist} — ${it.oldTitle}` : it.oldTitle;
      const newLabel = it.newArtist ? `${it.newArtist} — ${it.newTitle}` : it.newTitle;
      return `
        <label class="lt-clean-row">
          <input type="checkbox" data-clean-id="${escapeHtml(it.id)}" ${checked ? 'checked' : ''} />
          <div class="lt-clean-diff">
            <div class="lt-clean-old">${escapeHtml(oldLabel)}</div>
            <div class="lt-clean-new">${escapeHtml(newLabel)}</div>
          </div>
        </label>
      `;
    })
    .join('');

  if (items.length > visible.length) {
    html += `<button class="btn btn-secondary btn-sm" type="button" id="btn-lt-clean-more" style="align-self:center">Show more (${items.length - visible.length} remaining)</button>`;
  }
  ltEl.cleanList.innerHTML = html;
}

async function loadSongbookPreviewSummary() {
  if (!ltEl.sbStats) return;
  const sort = ltEl.sbSort?.value || 'artist';
  const format = ltEl.sbFormat?.value || 'all';
  ltEl.sbStats.textContent = 'Loading library summary…';
  try {
    const data = await api(`/api/songbook?sort=${encodeURIComponent(sort)}&format=${encodeURIComponent(format)}`);
    if (ltEl.sbTitle) ltEl.sbTitle.textContent = data.partyTitle || 'StageBox Karaoke Songbook';
    ltEl.sbStats.textContent = `${data.totalTracks.toLocaleString()} songs across ${data.totalArtists.toLocaleString()} artists • ${data.sections.length} A–Z sections with Guest QR code`;
    if (ltEl.sbQrBox) ltEl.sbQrBox.innerHTML = data.qrSvg || '';
    if (ltEl.sbUrl) ltEl.sbUrl.textContent = data.viewUrl || '';
  } catch (err) {
    ltEl.sbStats.textContent = err.message || 'Could not load songbook summary.';
  }
}

ltEl.btnOpen?.addEventListener('click', () => openLibraryToolsModal('duplicates'));
ltEl.btnSideDup?.addEventListener('click', () => openLibraryToolsModal('duplicates'));
ltEl.btnSideClean?.addEventListener('click', () => openLibraryToolsModal('cleanup'));
ltEl.btnSideSongbook?.addEventListener('click', () => openLibraryToolsModal('songbook'));

document.querySelectorAll('[data-lt-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchLibraryToolsTab(btn.dataset.ltTab));
});

ltEl.btnDupScan?.addEventListener('click', loadDuplicateGroups);
ltEl.dupList?.addEventListener('change', (e) => {
  const radio = e.target.closest('[data-dup-keep]');
  if (radio) {
    ltState.dupKeepChoices.set(radio.dataset.dupKeep, radio.value);
  }
});
ltEl.dupList?.addEventListener('click', (e) => {
  if (e.target.closest('#btn-lt-dup-more')) {
    ltState.dupRenderLimit += 60;
    renderDuplicateGroups();
    return;
  }
  const btn = e.target.closest('[data-dup-resolve]');
  if (!btn) return;
  const group = ltState.dupGroups.find((g) => g.groupKey === btn.dataset.dupResolve);
  if (!group) return;
  const keepId = ltState.dupKeepChoices.get(group.groupKey) || group.recommendedKeepId;
  const removeIds = group.tracks.map((t) => t.id).filter((id) => id !== keepId);
  resolveDuplicateEntries([{ keepId, removeIds }]);
});
ltEl.btnDupCleanAll?.addEventListener('click', async () => {
  if (!ltState.dupGroups.length) return;
  const extraCount = ltState.dupGroups.reduce((acc, g) => acc + Math.max(0, g.tracks.length - 1), 0);
  const wantTrash = Boolean(ltEl.chkDupTrash?.checked);
  const ok = await showConfirmDialog({
    title: `Merge ${ltState.dupGroups.length} duplicate groups?`,
    message: wantTrash
      ? `Keeps the selected best version in each group, merges playlists & queue onto it, removes ${extraCount} extra entries, and moves duplicate files to Trash.`
      : `Keeps the selected best version in each group, merges playlists & queue onto it, and removes ${extraCount} duplicate entries from StageBox (disk files stay untouched).`,
    confirmText: 'Keep Best & Merge All',
    danger: wantTrash,
  });
  if (!ok) return;
  const entries = ltState.dupGroups.map((g) => {
    const keepId = ltState.dupKeepChoices.get(g.groupKey) || g.recommendedKeepId;
    return { keepId, removeIds: g.tracks.map((t) => t.id).filter((id) => id !== keepId) };
  });
  await resolveDuplicateEntries(entries);
});

ltEl.cleanList?.addEventListener('change', (e) => {
  const chk = e.target.closest('[data-clean-id]');
  if (!chk) return;
  if (chk.checked) ltState.cleanSelectedIds.add(chk.dataset.cleanId);
  else ltState.cleanSelectedIds.delete(chk.dataset.cleanId);
  const selectedCount = ltState.cleanSelectedIds.size;
  if (ltEl.btnCleanApply) {
    ltEl.btnCleanApply.disabled = selectedCount === 0;
    ltEl.btnCleanApply.textContent =
      selectedCount > 0 ? `Clean ${selectedCount.toLocaleString()} Title${selectedCount === 1 ? '' : 's'}` : 'Clean Selected Titles';
  }
  if (ltEl.cleanSummary) {
    ltEl.cleanSummary.textContent = `${ltState.cleanItems.length.toLocaleString()} song${ltState.cleanItems.length === 1 ? '' : 's'} can be cleaned (${selectedCount.toLocaleString()} selected)`;
  }
});
ltEl.cleanList?.addEventListener('click', (e) => {
  if (e.target.closest('#btn-lt-clean-more')) {
    ltState.cleanRenderLimit += 100;
    renderTitleCleanupPreview();
  }
});
ltEl.btnCleanToggleAll?.addEventListener('click', () => {
  if (ltState.cleanSelectedIds.size === ltState.cleanItems.length) {
    ltState.cleanSelectedIds.clear();
  } else {
    ltState.cleanSelectedIds = new Set(ltState.cleanItems.map((it) => it.id));
  }
  renderTitleCleanupPreview();
});
ltEl.btnCleanApply?.addEventListener('click', async () => {
  const ids = [...ltState.cleanSelectedIds];
  if (!ids.length) return;
  ltEl.btnCleanApply.disabled = true;
  ltEl.btnCleanApply.textContent = 'Cleaning…';
  try {
    const res = await api('/api/library/title-cleanup/apply', {
      method: 'POST',
      body: JSON.stringify({ trackIds: ids }),
    });
    toast(`Cleaned ${res.updatedCount.toLocaleString()} song title${res.updatedCount === 1 ? '' : 's'}!`, 'accent');
    await loadTitleCleanupPreview();
  } catch (err) {
    toast(err.message || 'Title cleanup failed', 'error');
    renderTitleCleanupPreview();
  }
});

ltEl.sbSort?.addEventListener('change', loadSongbookPreviewSummary);
ltEl.sbFormat?.addEventListener('change', loadSongbookPreviewSummary);
ltEl.btnPreviewSb?.addEventListener('click', () => {
  const sort = ltEl.sbSort?.value || 'artist';
  const format = ltEl.sbFormat?.value || 'all';
  window.open(`/songbook?sort=${encodeURIComponent(sort)}&format=${encodeURIComponent(format)}`, '_blank');
});
ltEl.btnExportPdf?.addEventListener('click', async () => {
  const sort = ltEl.sbSort?.value || 'artist';
  const format = ltEl.sbFormat?.value || 'all';
  if (window.stageboxDesktop?.exportSongbookPdf) {
    const prev = ltEl.btnExportPdf.textContent;
    ltEl.btnExportPdf.disabled = true;
    ltEl.btnExportPdf.textContent = 'Generating PDF…';
    try {
      const res = await window.stageboxDesktop.exportSongbookPdf({ sort, format });
      if (res?.ok) {
        toast('Saved Printable Songbook PDF!', 'accent');
      } else if (!res?.canceled) {
        toast(res?.error || 'Could not generate PDF', 'error');
      }
    } catch (err) {
      toast(err.message || 'PDF export failed', 'error');
    } finally {
      ltEl.btnExportPdf.disabled = false;
      ltEl.btnExportPdf.textContent = prev;
    }
  } else {
    window.open(`/songbook?sort=${encodeURIComponent(sort)}&format=${encodeURIComponent(format)}`, '_blank');
  }
});

// === TV SHOUTOUTS, PLAYLIST QR OVERLAY & BATCH LRCLIB LYRICS (v1.10.0) ===
let currentQrModalPlaylistId = null;
let batchLyricsAbort = false;

const showNightEl = {
  btnAnnOpen: document.getElementById('btn-tv-announce'),
  annDot: document.getElementById('tv-announce-dot'),
  annInput: document.getElementById('ann-text-input'),
  annStyle: document.getElementById('ann-style-select'),
  annDuration: document.getElementById('ann-duration-select'),
  btnAnnSend: document.getElementById('btn-ann-send'),
  btnAnnClear: document.getElementById('btn-ann-clear'),
  annLiveStatus: document.getElementById('ann-live-status'),
  tvQrStatusText: document.getElementById('tv-qr-status-text'),
  btnTvQrSongbook: document.getElementById('btn-tv-qr-songbook'),
  btnTvQrHide: document.getElementById('btn-tv-qr-hide'),
  btnPlQrDetail: document.getElementById('btn-pl-qr'),
  plQrTitle: document.getElementById('pl-qr-modal-title'),
  plQrSub: document.getElementById('pl-qr-modal-sub'),
  plQrSvgBox: document.getElementById('pl-qr-svg-box'),
  plQrUrlInput: document.getElementById('pl-qr-url-input'),
  btnPlQrCopy: document.getElementById('btn-pl-qr-copy'),
  plQrTvBadge: document.getElementById('pl-qr-tv-badge'),
  btnPlQrToggleTv: document.getElementById('btn-pl-qr-toggle-tv'),
  btnBatchLyrics: document.getElementById('btn-batch-fetch-lyrics'),
  btnBatchLyricsStop: document.getElementById('btn-batch-fetch-stop'),
  smartLyricsStatus: document.getElementById('smart-lyrics-status'),
};

function updateTvOverlayUiStatus() {
  const hasAnn = Boolean(state.tvAnnouncement?.text && (!state.tvAnnouncement.expiresAt || state.tvAnnouncement.expiresAt > Date.now()));
  const hasQr = Boolean(state.tvQrOverlay?.active);

  if (showNightEl.annDot) {
    showNightEl.annDot.style.display = hasAnn || hasQr ? 'inline-block' : 'none';
  }
  if (showNightEl.btnAnnOpen) {
    showNightEl.btnAnnOpen.classList.toggle('btn-active', hasAnn || hasQr);
  }
  if (showNightEl.annLiveStatus) {
    if (hasAnn) {
      showNightEl.annLiveStatus.textContent = `Live on TV: "${state.tvAnnouncement.text}"`;
      showNightEl.annLiveStatus.style.display = 'block';
    } else {
      showNightEl.annLiveStatus.style.display = 'none';
    }
  }
  if (showNightEl.tvQrStatusText) {
    showNightEl.tvQrStatusText.textContent = hasQr
      ? `Live on TV: ${state.tvQrOverlay.title} (${state.tvQrOverlay.mode === 'playlist' ? 'Playlist QR' : 'Full Songbook QR'})`
      : 'No floating QR code pinned on TV right now.';
  }
  if (showNightEl.btnTvQrHide) {
    showNightEl.btnTvQrHide.style.display = hasQr ? 'inline-flex' : 'none';
  }
  if (currentQrModalPlaylistId && showNightEl.btnPlQrToggleTv) {
    const pinnedThis = Boolean(hasQr && state.tvQrOverlay.playlistId === currentQrModalPlaylistId);
    if (showNightEl.plQrTvBadge) showNightEl.plQrTvBadge.style.display = pinnedThis ? 'inline-flex' : 'none';
    showNightEl.btnPlQrToggleTv.textContent = pinnedThis ? 'Hide QR from HDMI TV' : '📺 Display QR on HDMI TV';
    showNightEl.btnPlQrToggleTv.className = pinnedThis ? 'btn btn-secondary' : 'btn btn-cyan';
  }
  if (showNightEl.btnPlQrDetail && state.activePlaylistId) {
    const pinnedThis = Boolean(hasQr && state.tvQrOverlay.playlistId === state.activePlaylistId);
    showNightEl.btnPlQrDetail.textContent = pinnedThis ? '📺 QR Live on TV' : '📱 Playlist QR / TV';
    showNightEl.btnPlQrDetail.className = pinnedThis ? 'btn btn-cyan btn-sm' : 'btn btn-violet btn-sm';
  }
}

async function openPlaylistQrModal(playlistId) {
  if (!playlistId) return;
  currentQrModalPlaylistId = playlistId;
  try {
    const data = await api(`/api/playlists/${encodeURIComponent(playlistId)}/qr`);
    if (showNightEl.plQrTitle) showNightEl.plQrTitle.textContent = `📱 ${data.title} — Guest QR`;
    if (showNightEl.plQrSub) {
      showNightEl.plQrSub.textContent = `Guests scan this QR code on Wi-Fi to browse "${data.title}" (${data.songCount} song${data.songCount === 1 ? '' : 's'}) and request tracks straight to your queue.`;
    }
    if (showNightEl.plQrSvgBox) showNightEl.plQrSvgBox.innerHTML = data.qrSvg || '';
    if (showNightEl.plQrUrlInput) showNightEl.plQrUrlInput.value = data.url || '';
    openModal('modal-playlist-qr');
    updateTvOverlayUiStatus();
  } catch (err) {
    toast(err.message || 'Could not generate playlist QR code', 'error');
  }
}

showNightEl.btnAnnOpen?.addEventListener('click', () => {
  updateTvOverlayUiStatus();
  openModal('modal-tv-announce');
  setTimeout(() => showNightEl.annInput?.focus(), 40);
});

document.getElementById('ann-preset-chips')?.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-ann-preset]');
  if (!chip || !showNightEl.annInput) return;
  showNightEl.annInput.value = chip.dataset.annPreset;
  showNightEl.annInput.focus();
});

showNightEl.btnAnnSend?.addEventListener('click', async () => {
  const text = (showNightEl.annInput?.value || '').trim();
  if (!text) return toast('Type a message for the TV banner first', 'error');
  try {
    const res = await api('/api/tv/announcement', {
      method: 'POST',
      body: JSON.stringify({
        text,
        style: showNightEl.annStyle?.value || 'celebration',
        durationSeconds: Number(showNightEl.annDuration?.value ?? 20),
      }),
    });
    state.tvAnnouncement = res.announcement;
    tvChannel.postMessage({ type: 'announcement', announcement: state.tvAnnouncement });
    updateTvOverlayUiStatus();
    toast('Sent shoutout banner to HDMI TV!', 'accent');
  } catch (err) {
    toast(err.message || 'Could not send TV shoutout', 'error');
  }
});

showNightEl.annInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    showNightEl.btnAnnSend?.click();
  }
});

showNightEl.btnAnnClear?.addEventListener('click', async () => {
  try {
    await api('/api/tv/announcement', { method: 'DELETE' });
    state.tvAnnouncement = null;
    tvChannel.postMessage({ type: 'announcement', announcement: null });
    updateTvOverlayUiStatus();
    toast('Cleared TV banner');
  } catch (err) {
    toast(err.message || 'Could not clear TV banner', 'error');
  }
});

showNightEl.btnTvQrSongbook?.addEventListener('click', async () => {
  try {
    const res = await api('/api/tv/qr-overlay', {
      method: 'PUT',
      body: JSON.stringify({ active: true, playlistId: null }),
    });
    state.tvQrOverlay = res.overlay;
    tvChannel.postMessage({ type: 'tv-qr', overlay: state.tvQrOverlay });
    updateTvOverlayUiStatus();
    toast('Full Songbook QR code is now displayed on HDMI TV!', 'accent');
  } catch (err) {
    toast(err.message || 'Could not show QR on TV', 'error');
  }
});

showNightEl.btnTvQrHide?.addEventListener('click', async () => {
  try {
    await api('/api/tv/qr-overlay', { method: 'DELETE' });
    state.tvQrOverlay = null;
    tvChannel.postMessage({ type: 'tv-qr', overlay: null });
    updateTvOverlayUiStatus();
    renderSidebarPlaylists();
    toast('Hidden floating QR code from HDMI TV');
  } catch (err) {
    toast(err.message || 'Could not hide TV QR', 'error');
  }
});

showNightEl.btnPlQrDetail?.addEventListener('click', () => {
  if (state.activePlaylistId) openPlaylistQrModal(state.activePlaylistId);
});

el.sidebarPlaylistsList?.addEventListener('click', (e) => {
  const qrBtn = e.target.closest('[data-pl-qr]');
  if (qrBtn) {
    e.stopPropagation();
    openPlaylistQrModal(qrBtn.dataset.plQr);
  }
});

el.playlistsList?.addEventListener('click', (e) => {
  const qrBtn = e.target.closest('[data-pl-qr]');
  if (qrBtn) {
    e.stopPropagation();
    openPlaylistQrModal(qrBtn.dataset.plQr);
  }
});

showNightEl.btnPlQrCopy?.addEventListener('click', async () => {
  const url = showNightEl.plQrUrlInput?.value || '';
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    toast('Copied guest playlist link!', 'accent');
  } catch {
    showNightEl.plQrUrlInput?.select();
    toast('Link selected — press Cmd/Ctrl+C to copy');
  }
});

showNightEl.btnPlQrToggleTv?.addEventListener('click', async () => {
  if (!currentQrModalPlaylistId) return;
  const isPinnedThis = Boolean(
    state.tvQrOverlay?.active && state.tvQrOverlay.playlistId === currentQrModalPlaylistId
  );
  try {
    if (isPinnedThis) {
      await api('/api/tv/qr-overlay', { method: 'DELETE' });
      state.tvQrOverlay = null;
      tvChannel.postMessage({ type: 'tv-qr', overlay: null });
      toast('Hidden playlist QR from HDMI TV');
    } else {
      const res = await api('/api/tv/qr-overlay', {
        method: 'PUT',
        body: JSON.stringify({ active: true, playlistId: currentQrModalPlaylistId }),
      });
      state.tvQrOverlay = res.overlay;
      tvChannel.postMessage({ type: 'tv-qr', overlay: state.tvQrOverlay });
      toast(`Displayed "${res.overlay.title}" QR code on HDMI TV!`, 'accent');
    }
    updateTvOverlayUiStatus();
    renderSidebarPlaylists();
    if (state.activeTab === 'playlists') renderPlaylists();
  } catch (err) {
    toast(err.message || 'Could not update HDMI TV QR overlay', 'error');
  }
});

// Batch LRCLIB Lyrics Fetcher for Missing MP3 Lyrics Smart List
showNightEl.btnBatchLyrics?.addEventListener('click', async () => {
  const missing = getFilteredLibraryTracks()
    .filter((t) => t.mediaType === 'audio' && !t.hasLyrics && !t.isSession)
    .slice(0, 25);
  if (!missing.length) {
    toast('No missing MP3 lyrics to fetch!');
    return;
  }
  batchLyricsAbort = false;
  showNightEl.btnBatchLyrics.disabled = true;
  if (showNightEl.btnBatchLyricsStop) showNightEl.btnBatchLyricsStop.style.display = 'inline-flex';
  let foundCount = 0;
  for (let i = 0; i < missing.length; i++) {
    if (batchLyricsAbort) break;
    const t = missing[i];
    if (showNightEl.smartLyricsStatus) {
      showNightEl.smartLyricsStatus.textContent = `Searching LRCLIB ${i + 1} / ${missing.length} (${foundCount} found)… ${t.title}`;
    }
    try {
      const res = await api(`/api/lyrics/${encodeURIComponent(t.id)}/lookup`, {
        method: 'POST',
        body: JSON.stringify({ save: true }),
      });
      if (res?.found) {
        t.hasLyrics = true;
        foundCount += 1;
      }
    } catch {
      // keep going
    }
    if (i < missing.length - 1 && !batchLyricsAbort) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  showNightEl.btnBatchLyrics.disabled = false;
  if (showNightEl.btnBatchLyricsStop) showNightEl.btnBatchLyricsStop.style.display = 'none';
  if (showNightEl.smartLyricsStatus) {
    showNightEl.smartLyricsStatus.textContent = batchLyricsAbort
      ? `Stopped — found lyrics for ${foundCount} MP3${foundCount === 1 ? '' : 's'}.`
      : `Finished! Auto-loaded lyrics for ${foundCount} of ${missing.length} MP3s via LRCLIB.`;
  }
  renderLibrary();
  toast(`Auto-fetched lyrics for ${foundCount} MP3${foundCount === 1 ? '' : 's'}!`, 'accent');
});

showNightEl.btnBatchLyricsStop?.addEventListener('click', () => {
  batchLyricsAbort = true;
});

init();
