const RELEASES_URL = 'https://api.github.com/repos/VironVirus/stagebox-karaoke/releases/latest';

function versionParts(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value || ''));
  if (!match) throw new Error('Invalid release version');
  return match.slice(1).map(Number);
}

export function compareReleaseVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
  }
  return 0;
}

export async function getLatestRelease(currentVersion, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(RELEASES_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'StageBox-Karaoke' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Release lookup failed (${response.status})`);
  const release = await response.json();
  const latestVersion = versionParts(release?.tag_name).join('.');
  return {
    latestVersion,
    available: compareReleaseVersions(latestVersion, currentVersion) > 0,
  };
}
