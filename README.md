# StageBox Karaoke (macOS & Windows Desktop App)

A **100% local, zero-subscription desktop karaoke app** for **macOS** and **Windows** — no web browser required to run. Play your downloaded **MP4** and **MP3** files in a continuous queue, send a **spoiler-free stage** straight to your **HDMI TV**, organize **Playlists**, and control everything from your phone or tablet over Wi-Fi.

**Download the app (free):** [Windows 10/11](https://github.com/VironVirus/stagebox-karaoke/releases/download/v1.0.0/StageBox.Karaoke-1.0.0-win.zip) · [MacBook or Mac desktop](https://github.com/VironVirus/stagebox-karaoke/releases/download/v1.0.0/StageBox.Karaoke-1.0.0-universal.dmg)

## Desktop Installers (`dist/`)

### Free download page

The `website-download/` folder contains a Hostinger page with a recommended download button for the visitor's computer and separate Windows and Mac choices. Downloads are open and free; no password, payment, or GitHub token is required. The buttons link to public release files. See [`website-download/HOSTINGER_SETUP.md`](website-download/HOSTINGER_SETUP.md) before publishing it.

The next release adds a What's New panel, version display, first-run guide, and in-app update controls. Signed release setup is in [`SIGNING_AND_RELEASES.md`](SIGNING_AND_RELEASES.md). The current v1.0.0 download does not contain these features until a new installer is published.

The public v1.0.0 release contains these installers:

- **macOS (Apple Silicon):**
  - `StageBox Karaoke-1.0.0-arm64.dmg` — Double-click and drag **StageBox Karaoke** into **Applications**.
  - `mac-arm64/StageBox Karaoke.app` — Ready-to-run standalone Mac app.
- **Windows (64-bit):**
  - `StageBox Karaoke-1.0.0-win.zip` — Extract on any Windows 10/11 PC and either double-click **`Install StageBox Karaoke.bat`** (installs into `%LOCALAPPDATA%\StageBox Karaoke` with Start Menu & Desktop shortcuts) or run **`StageBox Karaoke.exe`** directly without installing.
  - To build a single-file NSIS Setup `.exe` directly on a Windows PC (or via GitHub Actions in `.github/workflows/build-desktop.yml`), run `npm run build:win`.

> **Note for macOS Gatekeeper / Windows SmartScreen:** The v1.0.0 installers are unsigned, so first-time opening may require an OS confirmation. Future release builds are configured to require code-signing credentials and will stop if those credentials are missing. See [`SIGNING_AND_RELEASES.md`](SIGNING_AND_RELEASES.md).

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

# Build Windows installers (Setup .exe + Portable .exe)
npm run build:win

# Build both macOS and Windows installers
npm run build:all
```
