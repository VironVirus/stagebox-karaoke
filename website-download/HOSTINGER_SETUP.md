# Linking StageBox Karaoke to Your Hostinger Website (Password-Locked)

Your GitHub repository **`VironVirus/stagebox-karaoke`** is **Private**, so nobody can download the installers directly from GitHub. Follow these 3 quick steps to publish your password-locked download page on Hostinger:

---

## Step 1: Create a Read-Only GitHub Token (1 minute)
1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens** (`https://github.com/settings/personal-access-tokens/new`).
2. Name it `StageBox Hostinger Download`.
3. Under **Repository access**, pick **Only select repositories** → choose **`stagebox-karaoke`**.
4. Under **Permissions → Repository permissions**, set **Contents** to **Read-only** (leave everything else as No access).
5. Click **Generate token** and copy the token (`github_pat_...`).

---

## Step 2: Upload to Hostinger (1 minute)
1. Log into **Hostinger hPanel → Files → File Manager** → open **`public_html/`**.
2. Create a folder named **`karaoke`** (so your download page lives at `https://yourdomain.com/karaoke/`).
3. Upload these 3 files from `website-download/` into `public_html/karaoke/`:
   - `index.php`
   - `.htaccess`
   - `config.example.php` → rename it to **`config.php`**
4. Edit **`config.php`** in Hostinger File Manager:
   - Set `'DOWNLOAD_PASSWORD'` to whatever password you want visitors to enter.
   - Paste your read-only token into `'GITHUB_TOKEN'`.
   - Save!

---

## Step 3: Link It from Your Website!
Link any button on your main website to:
```
https://yourdomain.com/karaoke/
```
- Visitors must enter your password first (5 wrong tries triggers a 60-second lockout).
- Once unlocked, clicking **Download** generates a single-use 60-second signed link from your Private GitHub Release — your GitHub token and repo stay 100% hidden!
- Whenever you publish a newer GitHub Release (`v1.1.0`, etc.), `'RELEASE_TAG' => 'latest'` updates your Hostinger download page automatically!
