# Put the free StageBox Karaoke download page on Hostinger

The source repository is private. This page lets anyone download the Mac or Windows installer without a password or payment. Hostinger uses a server-only read-only token to obtain the installer from the GitHub release.

---

## Step 1: Create a read-only GitHub token
1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens** (`https://github.com/settings/personal-access-tokens/new`).
2. Name it `StageBox Hostinger Download`.
3. Under **Repository access**, pick **Only select repositories** → choose **`stagebox-karaoke`**.
4. Under **Permissions → Repository permissions**, set **Contents** to **Read-only** (leave everything else as No access).
5. Click **Generate token** and copy the token (`github_pat_...`).

---

## Step 2: Upload to Hostinger
1. Log into **Hostinger hPanel → Files → File Manager** → open **`public_html/`**.
2. Create a folder named **`karaoke`** (so your download page lives at `https://yourdomain.com/karaoke/`).
3. Upload these 3 files from `website-download/` into `public_html/karaoke/`:
   - `index.php`
   - `.htaccess`
   - `config.example.php` → rename it to **`config.php`**
4. Edit **`config.php`** in Hostinger File Manager:
   - Paste your read-only token into `'GITHUB_TOKEN'`.
   - Save!

Keep `config.php` on Hostinger only. Do not commit your token to GitHub. The included `.htaccess` blocks web access to the configuration file.

---

## Step 3: Link it from your website
Link any button on your main website to:
```
https://yourdomain.com/karaoke/
```
- Visitors see one recommended download for their computer and separate Windows and Mac buttons. No login, password, or payment is required.
- The page checks that the requested file belongs to your selected GitHub release, then redirects to GitHub's temporary installer URL. Your GitHub token stays on Hostinger.
- When you publish a newer GitHub Release (`v1.1.0`, etc.), `'RELEASE_TAG' => 'latest'` updates the page automatically.
- Check that the release includes `win.zip` and `universal.dmg` (or `arm64.dmg`) files before sharing the link.
