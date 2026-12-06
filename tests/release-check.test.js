import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compareReleaseVersions, getLatestRelease } from '../lib/release-check.js';

describe('Manual release checks', () => {
  it('compares stable release versions numerically', () => {
    assert.equal(compareReleaseVersions('v1.10.0', '1.9.9'), 1);
    assert.equal(compareReleaseVersions('1.1.0', 'v1.1.0'), 0);
    assert.equal(compareReleaseVersions('1.0.0', '1.1.0'), -1);
  });

  it('reports a newer published release without downloading an installer', async () => {
    let requestUrl = '';
    const fetchImpl = async (url) => {
      requestUrl = url;
      return { ok: true, json: async () => ({ tag_name: 'v1.2.0' }) };
    };
    assert.deepEqual(await getLatestRelease('1.1.0', fetchImpl), {
      latestVersion: '1.2.0', available: true,
    });
    assert.match(requestUrl, /github\.com\/repos\/VironVirus\/stagebox-karaoke\/releases\/latest$/);
  });

  it('does not offer an older release as an update', async () => {
    const fetchImpl = async () => ({ ok: true, json: async () => ({ tag_name: 'v1.0.0' }) });
    assert.deepEqual(await getLatestRelease('1.1.0', fetchImpl), {
      latestVersion: '1.0.0', available: false,
    });
  });

  it('fails safely for missing or invalid release data', async () => {
    await assert.rejects(getLatestRelease('1.1.0', async () => ({ ok: false, status: 503 })), /503/);
    await assert.rejects(getLatestRelease('1.1.0', async () => ({ ok: true, json: async () => ({ tag_name: 'latest' }) })), /Invalid release version/);
  });
});
