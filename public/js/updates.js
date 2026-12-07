const desktop = window.stageboxDesktop;
const modal = document.getElementById('modal-whats-new');
const badge = document.getElementById('update-badge');
const statusText = document.getElementById('update-status-text');
const downloadButton = document.getElementById('btn-open-download-page');
const checkButton = document.getElementById('btn-check-update');
const latestLabel = document.getElementById('latest-version-label');
const moreButton = document.getElementById('btn-more-tools');

function showStatus(update) {
  statusText.textContent = update?.message || 'Ready to check for updates.';
  downloadButton.hidden = update?.status !== 'available';
  checkButton.disabled = update?.status === 'checking';
  badge.style.display = update?.status === 'available' ? '' : 'none';
  latestLabel.textContent = update?.latestVersion ? `Latest release: v${update.latestVersion}` : '';
  if (moreButton) {
    moreButton.dataset.updateAvailable = String(update?.status === 'available');
    if (moreButton.getAttribute('aria-expanded') !== 'true') {
      moreButton.textContent = update?.status === 'available' ? 'More • Update' : 'More';
    }
  }
}

async function loadVersion() {
  try {
    const info = desktop?.getVersion
      ? await desktop.getVersion()
      : { current: 'Web preview', update: { status: 'development', message: 'Updates are available in the installed desktop app.' }, notes: await fetch('/release-notes.json').then((r) => r.json()) };
    document.getElementById('app-version-label').textContent = info.current === 'Web preview' ? '— Web preview' : `v${info.current}`;
    document.getElementById('release-notes-title').textContent = "What's new in v" + info.notes.version;
    const list = document.getElementById('release-notes-list');
    list.replaceChildren(...info.notes.changes.map((change) => {
      const item = document.createElement('li');
      item.textContent = change;
      return item;
    }));
    showStatus(info.update);
  } catch {
    statusText.textContent = 'Version information is unavailable right now.';
  }
}

document.getElementById('btn-whats-new').addEventListener('click', () => {
  modal.classList.add('open');
  loadVersion();
});
checkButton.addEventListener('click', async () => {
  if (!desktop?.checkUpdate) return;
  checkButton.disabled = true;
  statusText.textContent = 'Checking for a new version…';
  showStatus(await desktop.checkUpdate());
});
downloadButton.addEventListener('click', () => desktop?.openDownloadPage?.());
desktop?.onUpdateStatus?.(showStatus);
loadVersion();

if (desktop?.isDesktop && !localStorage.getItem('stagebox-getting-started-v1.2')) {
  localStorage.setItem('stagebox-getting-started-v1.2', 'shown');
  window.setTimeout(() => modal.classList.add('open'), 1200);
}
