<?php
/**
 * StageBox Karaoke — Password-Protected Download Portal for Hostinger
 *
 * Keeps your GitHub repository & installers 100% private.
 * Verifies the download password server-side, then exchanges your server-only
 * GitHub token for a short-lived signed CDN download link when a visitor clicks Download.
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
    echo '<h2>StageBox Download Portal Not Configured Yet</h2>';
    echo '<p>Rename <code>config.example.php</code> to <code>config.php</code> on Hostinger and add your <code>DOWNLOAD_PASSWORD</code> and read-only <code>GITHUB_TOKEN</code>.</p>';
    echo '</body></html>';
    exit;
}

$cfg = require $configPath;
$password    = (string)($cfg['DOWNLOAD_PASSWORD'] ?? '');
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
        return ['error' => 'Could not fetch release from GitHub. Double-check GITHUB_TOKEN and GITHUB_REPO in config.php.', 'assets' => []];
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
        $assets[] = [
            'id' => (int)($a['id'] ?? 0),
            'name' => $name,
            'size' => (int)($a['size'] ?? 0),
            'label' => $label,
            'badge' => $badge,
            'desc' => $desc,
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

// Handle logout / lock
if (isset($_GET['lock'])) {
    unset($_SESSION['sb_unlocked']);
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
    exit;
}

// Handle password submission with rate limiting (5 tries -> 60s lockout)
$errorMsg = '';
$lockedUntil = (int)($_SESSION['sb_locked_until'] ?? 0);

if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_POST['password'])) {
    if ($lockedUntil > time()) {
        $wait = $lockedUntil - time();
        $errorMsg = "Too many wrong attempts. Please wait {$wait} seconds and try again.";
    } else {
        $submitted = (string)($_POST['password'] ?? '');
        if ($password !== '' && hash_equals($password, $submitted)) {
            $_SESSION['sb_unlocked'] = true;
            $_SESSION['sb_fail_count'] = 0;
            $_SESSION['sb_locked_until'] = 0;
            header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
            exit;
        }
        $fails = (int)($_SESSION['sb_fail_count'] ?? 0) + 1;
        $_SESSION['sb_fail_count'] = $fails;
        if ($fails >= 5) {
            $_SESSION['sb_locked_until'] = time() + 60;
            $_SESSION['sb_fail_count'] = 0;
            $errorMsg = 'Too many wrong attempts. Locked for 60 seconds.';
        } else {
            $left = 5 - $fails;
            $errorMsg = "Incorrect password ({$left} attempt" . ($left === 1 ? '' : 's') . ' remaining).';
        }
    }
}

$isUnlocked = !empty($_SESSION['sb_unlocked']);

// Handle authenticated download request (?dl=<asset_id>)
if ($isUnlocked && isset($_GET['dl'])) {
    $assetId = (int)$_GET['dl'];
    $release = fetchReleaseAssets($repo, $releaseTag, $githubToken);
    $allowed = false;
    foreach ($release['assets'] as $a) {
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
        exit('Could not generate secure download link from GitHub. Please refresh and try again.');
    }
    header('Cache-Control: no-store');
    header('Location: ' . $signedUrl, true, 302);
    exit;
}

$releaseData = $isUnlocked ? fetchReleaseAssets($repo, $releaseTag, $githubToken) : null;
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
    .field { display: flex; flex-direction: column; gap: 8px; margin-bottom: 14px; }
    label { font-size: 12.5px; font-weight: 600; color: var(--muted); }
    input[type="password"] {
      height: 44px;
      padding: 0 14px;
      border-radius: 12px;
      background: rgba(0, 0, 0, 0.38);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #fff;
      font-size: 15px;
      outline: none;
    }
    input[type="password"]:focus { border-color: var(--cyan); }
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
      width: 100%;
      background: linear-gradient(135deg, #ff2e63, #ff4b7b);
      color: #fff;
      box-shadow: 0 6px 20px rgba(255, 46, 99, 0.35);
    }
    .btn-primary:hover { transform: translateY(-1px); }
    .btn-dl {
      height: 36px;
      padding: 0 14px;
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
    .assets { display: flex; flex-direction: column; gap: 10px; margin-top: 16px; }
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

    <?php if (!$isUnlocked): ?>
      <?php if ($errorMsg !== ''): ?>
        <div class="error"><?= h($errorMsg) ?></div>
      <?php endif; ?>

      <form method="post" autocomplete="off">
        <div class="field">
          <label for="pw">Enter Download Password</label>
          <input id="pw" name="password" type="password" required autofocus placeholder="Password required to unlock installers" />
        </div>
        <button type="submit" class="btn btn-primary">Unlock Downloads</button>
      </form>
      <div class="footer-row">
        <span>Protected Release &bull; Private Access</span>
        <span>macOS &amp; Windows</span>
      </div>
    <?php else: ?>
      <?php if (!empty($releaseData['error'])): ?>
        <div class="error"><?= h($releaseData['error']) ?></div>
      <?php else: ?>
        <div style="font-size:13px;color:var(--muted)">
          Unlocked <strong style="color:#fff"><?= h($releaseData['releaseName']) ?></strong>
          (<code><?= h($releaseData['tag']) ?></code>) — choose your platform below:
        </div>
        <div class="assets">
          <?php foreach ($releaseData['assets'] as $a): ?>
            <div class="asset">
              <div>
                <span class="badge"><?= h($a['badge']) ?></span>
                <div class="asset-title"><?= h($a['label']) ?></div>
                <div class="asset-desc"><?= h($a['desc']) ?> &bull; <?= h(formatBytes($a['size'])) ?></div>
              </div>
              <a class="btn btn-dl" href="?dl=<?= (int)$a['id'] ?>">Download</a>
            </div>
          <?php endforeach; ?>
        </div>
      <?php endif; ?>
      <div class="footer-row">
        <span>100% Local &bull; No Subscription Required</span>
        <a href="?lock=1">Lock Page</a>
      </div>
    <?php endif; ?>
  </div>
</body>
</html>
