<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#080a12">
  <meta name="description" content="Download StageBox Karaoke for Windows or Mac. Free desktop karaoke app.">
  <title>Download StageBox Karaoke</title>
  <style>
    :root { color-scheme: dark; --bg: #080a12; --card: #121626; --line: #30354b; --text: #f7f8fd; --muted: #acb5cd; --pink: #ff416f; --cyan: #50e5df; }
    * { box-sizing: border-box; }
    body {
      min-height: 100vh; margin: 0; padding: 28px 16px;
      display: grid; place-items: center;
      color: var(--text); font: 15px/1.55 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: radial-gradient(circle at 15% 5%, #502142 0, transparent 32rem), radial-gradient(circle at 90% 5%, #123b4a 0, transparent 30rem), var(--bg);
    }
    main { width: min(680px, 100%); padding: clamp(24px, 5vw, 40px); border: 1px solid var(--line); border-radius: 24px; background: var(--card); box-shadow: 0 25px 80px #0007; }
    .brand { display: flex; align-items: center; gap: 14px; margin-bottom: 26px; }
    .logo { width: 50px; height: 50px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 15px; color: #fff; background: linear-gradient(135deg, var(--pink), #7956de); }
    .eyebrow { margin: 0; color: var(--cyan); font-size: 12px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
    h1 { margin: 4px 0 0; font-size: clamp(25px, 5vw, 36px); line-height: 1.12; letter-spacing: -.04em; }
    .lead { margin: 0 0 25px; color: var(--muted); }
    .button { min-height: 48px; padding: 11px 17px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid transparent; border-radius: 12px; color: var(--text); font-weight: 750; text-align: center; text-decoration: none; }
    .button:focus-visible { outline: 3px solid var(--cyan); outline-offset: 3px; }
    .button:hover { filter: brightness(1.12); }
    .primary { width: 100%; background: linear-gradient(110deg, #ff416f, #d53567); box-shadow: 0 10px 24px #ff416f35; }
    .secondary { background: #19353e; border-color: #32626b; color: #a5fffa; }
    #recommended[hidden] { display: none; }
    .hint { min-height: 20px; margin: 8px 0 22px; color: var(--muted); font-size: 13px; text-align: center; }
    h2 { margin: 0 0 12px; font-size: 17px; }
    .choices { display: grid; gap: 12px; }
    .choice { display: flex; align-items: center; justify-content: space-between; gap: 15px; padding: 17px; border: 1px solid var(--line); border-radius: 15px; background: #ffffff08; }
    .choice > div { min-width: 0; }
    .choice strong { display: block; font-size: 16px; }
    .choice p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
    .choice .button { flex: 0 0 auto; }
    .note { margin: 22px 0 0; color: var(--muted); font-size: 13px; }
    .note strong { color: var(--text); }
    footer { display: flex; justify-content: space-between; gap: 12px; margin-top: 24px; padding-top: 17px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
    footer a { color: var(--cyan); }
    @media (max-width: 540px) { .choice { align-items: stretch; flex-direction: column; } .choice .button { width: 100%; } }
  </style>
</head>
<body>
  <main>
    <header class="brand">
      <span class="logo" aria-hidden="true">
        <svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg>
      </span>
      <div><p class="eyebrow">Free desktop app</p><h1>StageBox Karaoke</h1></div>
    </header>
    <p class="lead">Bring your music, playlists, and karaoke screen together. Download the version made for your computer. No account or payment needed.</p>

    <a class="button primary" id="recommended" hidden>Download StageBox Karaoke</a>
    <p class="hint" id="recommendHint">Choose your computer below.</p>

    <section aria-labelledby="choose-title">
      <h2 id="choose-title">Choose your download</h2>
      <div class="choices">
        <div class="choice">
          <div><strong>Windows PC</strong><p>Windows 10 or 11 · 64-bit. Open the Setup file and follow the steps.</p></div>
          <a class="button secondary" data-platform="windows" href="https://github.com/VironVirus/stagebox-karaoke/releases/download/v1.11.0/StageBox.Karaoke.Setup.1.11.0.exe">Download for Windows</a>
        </div>
        <div class="choice">
          <div><strong>MacBook or Mac desktop</strong><p>Works with Apple Silicon and Intel Macs. Open the DMG and drag StageBox Karaoke to Applications.</p></div>
          <a class="button secondary" data-platform="mac" href="https://github.com/VironVirus/stagebox-karaoke/releases/download/v1.11.0/StageBox.Karaoke-1.11.0-universal.dmg">Download for Mac</a>
        </div>
      </div>
    </section>
    <p class="note"><strong>First launch:</strong> The app is not code signed yet, so your computer may ask you to confirm that you want to open it. Only continue if you downloaded it from this page.</p>
    <details class="note"><summary>Mac installation help</summary><p>Open the DMG, drag StageBox Karaoke into Applications, then open it there. If macOS blocks it, go to System Settings → Privacy &amp; Security and choose Open Anyway for StageBox Karaoke.</p></details>
    <details class="note"><summary>Windows installation help</summary><p>Open the Setup file and follow the steps. If Windows warns that the app is unrecognized, confirm the download came from this page before choosing More info → Run anyway, if available.</p></details>
    <p class="note"><strong>Updating:</strong> Quit StageBox, install the newer version, and reopen it. Your songs and playlists remain stored separately from the app.</p>
    <footer><span>Version 1.11.0 · Free download · Manual updates</span><a href="https://github.com/VironVirus/stagebox-karaoke/releases/tag/v1.11.0">View release details</a></footer>
  </main>
  <script>
    const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
    const system = /mac/i.test(platform) ? 'mac' : /win/i.test(platform) ? 'windows' : '';
    const systemLink = system ? document.querySelector('[data-platform="' + system + '"]') : null;
    if (systemLink) {
      const recommended = document.getElementById('recommended');
      recommended.href = systemLink.href;
      recommended.textContent = systemLink.textContent;
      recommended.hidden = false;
      document.getElementById('recommendHint').textContent = 'Recommended for this computer. Other versions are below.';
    }
  </script>
</body>
</html>
