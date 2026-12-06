<?php
/**
 * StageBox Karaoke — Free Download Page for Hostinger
 *
 * Lets anyone download the desktop installers while keeping the source repository private.
 * The GitHub token stays on the server and is exchanged for a short-lived asset link.
 */
declare(strict_types=1);

session_start([
    'cookie_httponly' => true,
    'cookie_samesite' => 'Lax',
    'cookie_secure' => (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off'),
]);

$configPath = __DIR__ . '/config.php';
if (!is_file($configPath)) {
    http_response_code(503);
    echo '<!doctype html><html><body style="font-family:system-ui;background:#07080d;color:#f6f7fb;padding:40px">';
    echo '<h2>StageBox Downloads Are Being Set Up</h2>';
    echo '<p>The site owner needs to add <code>config.php</code> with a read-only GitHub token.</p>';
    echo '</body></html>';
    exit;
}

$cfg = require $configPath;
$repo        = (string)($cfg['GITHUB_REPO'] ?? '');
$releaseTag  = (string)($cfg['RELEASE_TAG'] ?? 'latest');
$githubToken = (string)($cfg['GITHUB_TOKEN'] ?? '');
$appTitle    = (string)($cfg['APP_TITLE'] ?? 'StageBox Karaoke');
$appSubtitle = (string)($cfg['APP_SUBTITLE'] ?? '100% Local Desktop Karaoke App for macOS & Windows');

function h(string $s): string {
    return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function formatBytes(int $bytes): string {
    if ($bytes >= 1073741824) return round($bytes / 1073741824, 2) . ' GB';
    if ($bytes >= 1048576) return round($bytes / 1048576, 1) . ' MB';
    if ($bytes >= 1024) return round($bytes / 1024, 1) . ' KB';
    return $bytes . ' B';
}

function githubApiJson(string $url, string $token): ?array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . $token,
            'Accept: application/vnd.github+json',
            'X-GitHub-Api-Version: 2022-11-28',
            'User-Agent: StageBox-Download-Portal',
        ],
    ]);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($code !== 200 || !is_string($body)) return null;
    $json = json_decode($body, true);
    return is_array($json) ? $json : null;
}

function getSignedAssetUrl(string $repo, int $assetId, string $token): ?string {
    $url = "https://api.github.com/repos/{$repo}/releases/assets/{$assetId}";
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HEADER => true,
        CURLOPT_NOBODY => false,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . $token,
            'Accept: application/octet-stream',
            'X-GitHub-Api-Version: 2022-11-28',
            'User-Agent: StageBox-Download-Portal',
        ],
    ]);
    $resp = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $headerSize = (int)curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    curl_close($ch);

    if ($code !== 302 && $code !== 301) return null;
    $headers = substr((string)$resp, 0, $headerSize);
    if (preg_match('/^Location:\s*(.+)$/im', $headers, $m)) {
        return trim($m[1]);
    }
    return null;
}

function fetchReleaseAssets(string $repo, string $tag, string $token): array {
    $cacheKey = 'sb_release_' . $repo . '_' . $tag;
    if (
        isset($_SESSION[$cacheKey]) &&
        is_array($_SESSION[$cacheKey]) &&
        (time() - (int)($_SESSION[$cacheKey]['at'] ?? 0)) < 300
    ) {
        return $_SESSION[$cacheKey];
    }

    $endpoint = ($tag === 'latest' || $tag === '')
        ? "https://api.github.com/repos/{$repo}/releases/latest"
        : "https://api.github.com/repos/{$repo}/releases/tags/" . rawurlencode($tag);

    $rel = githubApiJson($endpoint, $token);
    if (!$rel) {
        return ['error' => 'Downloads are temporarily unavailable. Please try again later.', 'assets' => []];
    }

    $assets = [];
    foreach (($rel['assets'] ?? []) as $a) {
        $name = (string)($a['name'] ?? '');
        if (str_ends_with($name, '.blockmap') || str_ends_with($name, '.yml')) continue;
        $label = $name;
        $badge = 'FILE';
        $desc  = 'Desktop Installer';
        if (stripos($name, 'universal.dmg') !== false) {
            $label = 'macOS Universal Installer (.dmg)';
            $badge = 'MAC • M1–M4 + INTEL';
            $desc  = 'Works on all Macs (Apple Silicon & Intel). Open and drag to Applications.';
        } elseif (stripos($name, 'arm64.dmg') !== false) {
            $label = 'macOS Apple Silicon (.dmg)';
            $badge = 'MAC • M1–M4';
            $desc  = 'Smaller download specifically for Apple Silicon Macs.';
        } elseif (stripos($name, 'win.zip') !== false || stripos($name, '.exe') !== false) {
            $label = 'Windows 10 / 11 (64-bit)';
            $badge = 'WINDOWS x64';
            $desc  = 'Unzip and double-click "Install StageBox Karaoke.bat" or "StageBox Karaoke.exe".';
        }
        $platform = null;
        if (stripos($name, 'universal.dmg') !== false) $platform = 'mac';
        elseif (stripos($name, 'arm64.dmg') !== false) $platform = 'mac-arm';
        elseif (stripos($name, 'win.zip') !== false || stripos($name, '.exe') !== false) $platform = 'windows';
        if ($platform === null) continue;
        $assets[] = [
            'id' => (int)($a['id'] ?? 0),
            'name' => $name,
            'size' => (int)($a['size'] ?? 0),
            'label' => $label,
            'badge' => $badge,
            'desc' => $desc,
            'platform' => $platform,
        ];
    }

    $result = [
        'at' => time(),
        'tag' => (string)($rel['tag_name'] ?? $tag),
        'releaseName' => (string)($rel['name'] ?? 'Latest Release'),
        'assets' => $assets,
        'error' => null,
    ];
    $_SESSION[$cacheKey] = $result;
    return $result;
}

$releaseData = fetchReleaseAssets($repo, $releaseTag, $githubToken);

// Only allow downloads that are in the currently selected release.
if (isset($_GET['dl'])) {
    $assetId = (int)$_GET['dl'];
    $allowed = false;
    foreach ($releaseData['assets'] as $a) {
        if ($a['id'] === $assetId) {
            $allowed = true;
            break;
        }
    }
    if (!$allowed || $assetId <= 0) {
        http_response_code(404);
        exit('Download asset not found.');
    }
    $signedUrl = getSignedAssetUrl($repo, $assetId, $githubToken);
    if (!$signedUrl) {
        http_response_code(502);
        exit('Download is temporarily unavailable. Please refresh and try again.');
    }
    header('Cache-Control: no-store');
    header('Location: ' . $signedUrl, true, 302);
    exit;
}

$downloads = [];
foreach ($releaseData['assets'] as $asset) {
    $downloads[$asset['platform']] = $asset;
}
$macDownload = $downloads['mac'] ?? $downloads['mac-arm'] ?? null;
$windowsDownload = $downloads['windows'] ?? null;
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title><?= h($appTitle) ?> — Download</title>
  <style>
    :root {
      --bg: #07080d;
      --card: rgba(19, 22, 36, 0.92);
      --border: rgba(255, 255, 255, 0.11);
      --pink: #ff2e63;
      --cyan: #08d9d6;
      --text: #f6f7fb;
      --muted: #9ba3bc;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
      background:
        radial-gradient(circle at 15% 10%, rgba(255, 46, 99, 0.16), transparent 40%),
        radial-gradient(circle at 85% 15%, rgba(8, 217, 214, 0.14), transparent 38%),
        var(--bg);
      color: var(--text);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      width: min(560px, 100%);
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 22px;
      padding: 32px 28px;
      box-shadow: 0 28px 80px rgba(0, 0, 0, 0.65);
      backdrop-filter: blur(16px);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
      margin-bottom: 22px;
    }
    .logo {
      width: 48px;
      height: 48px;
      border-radius: 14px;
      background: linear-gradient(135deg, var(--pink), #8b5cf6);
      display: grid;
      place-items: center;
      box-shadow: 0 8px 24px rgba(255, 46, 99, 0.38);
      flex-shrink: 0;
    }
    h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
    .sub { margin: 3px 0 0; font-size: 13.5px; color: var(--muted); }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      height: 44px;
      padding: 0 20px;
      border-radius: 12px;
      border: none;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
      transition: transform 0.14s ease, box-shadow 0.14s ease;
    }
    .btn-primary {
      background: linear-gradient(135deg, #ff2e63, #ff4b7b);
      color: #fff;
      box-shadow: 0 6px 20px rgba(255, 46, 99, 0.35);
    }
    .btn-primary:hover { transform: translateY(-1px); }
    .btn-dl {
      min-height: 44px;
      padding: 0 16px;
      font-size: 13px;
      background: rgba(8, 217, 214, 0.16);
      border: 1px solid rgba(8, 217, 214, 0.38);
      color: #46eeeb;
      flex-shrink: 0;
    }
    .btn-dl:hover { background: rgba(8, 217, 214, 0.28); }
    .error {
      padding: 10px 14px;
      border-radius: 10px;
      background: rgba(255, 46, 99, 0.15);
      border: 1px solid rgba(255, 46, 99, 0.42);
      color: #ff9cb5;
      font-size: 13px;
      margin-bottom: 14px;
    }
    .lead { color: var(--muted); font-size: 14px; line-height: 1.55; margin: 0 0 18px; }
    .recommended { display: block; width: 100%; text-align: center; margin-bottom: 10px; }
    .recommend-note { min-height: 22px; color: var(--muted); font-size: 12px; margin: 0 0 18px; text-align: center; }
    .assets { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
    .asset {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px;
      border-radius: 14px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid var(--border);
    }
    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(255, 46, 99, 0.18);
      border: 1px solid rgba(255, 46, 99, 0.35);
      color: #ff7a9c;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.04em;
      margin-bottom: 4px;
    }
    .asset-title { font-size: 14.5px; font-weight: 700; }
    .asset-desc { font-size: 12px; color: var(--muted); margin-top: 3px; line-height: 1.4; }
    .asset-info { min-width: 0; }
    .install-note { margin-top: 18px; color: var(--muted); font-size: 12px; line-height: 1.55; }
    .install-note strong { color: var(--text); }
    .footer-row {
      margin-top: 20px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      color: var(--muted);
    }
    .footer-row a { color: var(--cyan); text-decoration: none; }
    @media (max-width: 520px) {
      .card { padding: 24px 18px; }
      .asset { align-items: stretch; flex-direction: column; }
      .btn-dl { width: 100%; }
      .footer-row { gap: 12px; flex-wrap: wrap; }
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">
      <div class="logo" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" y1="19" x2="12" y2="22" />
        </svg>
      </div>
      <div>
        <h1><?= h($appTitle) ?></h1>
        <p class="sub"><?= h($appSubtitle) ?></p>
      </div>
    </div>

    <p class="lead">Download StageBox Karaoke for your computer. It is free to use, with no account or payment needed.</p>
    <?php if (!empty($releaseData['error'])): ?>
      <div class="error"><?= h($releaseData['error']) ?></div>
    <?php elseif (!$macDownload && !$windowsDownload): ?>
      <div class="error">Installers are being prepared. Please check back soon.</div>
    <?php else: ?>
      <a class="btn btn-primary recommended" id="recommendedDownload" hidden>Download StageBox Karaoke</a>
      <p class="recommend-note" id="recommendNote">Choose your computer below.</p>
      <div class="assets" aria-label="Choose your computer">
        <?php if ($windowsDownload): ?>
          <div class="asset">
            <div class="asset-info">
              <span class="badge">WINDOWS</span>
              <div class="asset-title">Windows 10 or 11</div>
              <div class="asset-desc">64-bit PC &bull; <?= h(formatBytes($windowsDownload['size'])) ?> &bull; Unzip, then run the included installer.</div>
            </div>
            <a class="btn btn-dl" data-platform="windows" href="?dl=<?= (int)$windowsDownload['id'] ?>" aria-label="Download StageBox Karaoke for Windows">Download for Windows</a>
          </div>
        <?php endif; ?>
        <?php if ($macDownload): ?>
          <div class="asset">
            <div class="asset-info">
              <span class="badge">MAC</span>
              <div class="asset-title">MacBook or Mac desktop</div>
              <div class="asset-desc"><?= ($macDownload['platform'] === 'mac') ? 'Apple Silicon and Intel' : 'Apple Silicon (M-series)' ?> &bull; <?= h(formatBytes($macDownload['size'])) ?> &bull; Open the DMG and drag the app to Applications.</div>
            </div>
            <a class="btn btn-dl" data-platform="mac" href="?dl=<?= (int)$macDownload['id'] ?>" aria-label="Download StageBox Karaoke for Mac">Download for Mac</a>
          </div>
        <?php endif; ?>
      </div>
      <p class="install-note"><strong>First launch:</strong> These installers are not code signed yet, so your computer may ask you to confirm that you want to open the app.</p>
      <div class="footer-row">
        <span>Free download &bull; <?= h($releaseData['tag']) ?></span>
        <span>Windows &amp; Mac</span>
      </div>
    <?php endif; ?>
  </div>
  <script>
    const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
    const choice = /mac/i.test(platform) ? 'mac' : /win/i.test(platform) ? 'windows' : '';
    const matchingLink = choice ? document.querySelector(`[data-platform="${choice}"]`) : null;
    const recommended = document.getElementById('recommendedDownload');
    const note = document.getElementById('recommendNote');
    if (matchingLink && recommended) {
      recommended.href = matchingLink.href;
      recommended.textContent = `Download for ${choice === 'mac' ? 'Mac' : 'Windows'}`;
      recommended.hidden = false;
      note.textContent = 'Recommended for this computer. You can choose another version below.';
    }
  </script>
</body>
</html>
