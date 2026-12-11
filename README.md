# StageBox Karaoke (macOS & Windows Desktop App)

A **100% local, zero-subscription desktop karaoke app** for **macOS** and **Windows** — no web browser required to run. Play your downloaded **MP4** and **MP3** files in a continuous queue, send a **spoiler-free stage** straight to your **HDMI TV**, organize **Playlists**, and control everything from your phone or tablet over Wi-Fi.

**Download v1.2.0 (free):** [Windows 10/11](https://github.com/VironVirus/stagebox-karaoke/releases/download/v1.2.0/StageBox.Karaoke.Setup.1.2.0.exe) · [MacBook or Mac desktop](https://github.com/VironVirus/stagebox-karaoke/releases/download/v1.2.0/StageBox.Karaoke-1.2.0-universal.dmg)

Version 1.5.1 is built locally but has not yet been published on the download page. Its YouTube window can optionally use a browser already signed in to YouTube for downloads on the host computer; StageBox does not save browser cookies and the option is off by default. If macOS blocks the selected browser's sign-in, StageBox retries once without it and turns that option off for the session. A YouTube bot check pauses an import instead of failing every remaining video. Clear finished results or remove individual old import histories without deleting saved files. Playlist/channel paging, queued groups, quality options, and failed-video retries remain available. Download only videos you are permitted to use.

## Desktop Installers (`dist/`)

### Free download page

The `website-download/` folder contains a Hostinger page with a recommended download button for the visitor's computer and separate Windows and Mac choices. Downloads are open and free; no password, payment, or GitHub token is required. The buttons link to public release files. See [`website-download/HOSTINGER_SETUP.md`](website-download/HOSTINGER_SETUP.md) before publishing it.

Version 1.2.0 adds a pre-show check, missing-file recovery, a simpler DJ screen, protected phone controls, and clearer installation help. The app opens the download page when a newer version is available; it does not silently download or install updates. Future signing requirements are in [`SIGNING_AND_RELEASES.md`](SIGNING_AND_RELEASES.md).

The public v1.2.0 release contains these installers:

- **macOS (Apple Silicon and Intel):**
  - `StageBox.Karaoke-1.2.0-universal.dmg` — Double-click and drag **StageBox Karaoke** into **Applications**.
- **Windows (64-bit):**
  - `StageBox.Karaoke.Setup.1.2.0.exe` — Open the Setup file and follow the steps.

> **Note for macOS Gatekeeper / Windows SmartScreen:** The v1.2.0 installers are unsigned, so first-time opening may require an OS confirmation. Only open files downloaded from the official release page. The app keeps its songs and playlists in the user data folder, outside the installer.

## Native Desktop Features

- **Runs Standalone (No Browser Required):** Native desktop window, menu bar shortcuts (`Cmd/Ctrl+O` Import Files, `Cmd/Ctrl+Shift+O` Link Folder, `Cmd/Ctrl+T` HDMI TV Screen, `Cmd/Ctrl+K` Connect Remote Device), and automatic local data storage in your OS App Data folder.
- **Auto-Fullscreen External HDMI TV:** Plug in an HDMI TV and click **HDMI TV** — StageBox automatically detects the external display and opens the **Spoiler-Free TV Stage** fullscreen on the TV while your private Host Console stays on your laptop screen.
- **Zero-Copy Local File & Folder Import:** Drag & drop MP4/MP3 files from Finder or File Explorer (or click **Import MP4 / MP3** / **Link Folder**) to stream directly from disk with zero copying and 100% persistence.
- **Playlists & Wi-Fi Multi-Device Remote:** Click **Remote** to scan the QR code from any phone, tablet, or second laptop on the same Wi-Fi to organize playlists, add to the private queue, or control playback remotely (plus a View-Only Songbook link and optional Host PIN).

## Development & Build Commands

```bash
# Run the desktop app directly
npm start

# Run automated tests
npm test

# Build macOS installer (.dmg + .app)
npm run build:mac

# Build Windows installer (Setup .exe)
npm run build:win

# Build both macOS and Windows installers
npm run build:all
```
