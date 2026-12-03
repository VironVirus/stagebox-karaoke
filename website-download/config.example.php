<?php
/**
 * StageBox Karaoke — Hostinger Download Portal Configuration
 *
 * 1. Rename this file to `config.php` inside your Hostinger folder (e.g. public_html/karaoke/config.php).
 * 2. Set your chosen DOWNLOAD_PASSWORD below.
 * 3. Create a GitHub Fine-Grained Personal Access Token with:
 *    - Repository access: Only select repositories -> stagebox-karaoke
 *    - Repository permissions: Contents -> Read-only
 *    and paste it into GITHUB_TOKEN below.
 *
 * `.htaccess` blocks direct web access to `config.php` on Hostinger.
 */

return [
    // Password visitors must enter before they can see or download the app
    'DOWNLOAD_PASSWORD' => 'CHANGE_ME_TO_YOUR_PASSWORD',

    // Your private GitHub repository ("owner/repo")
    'GITHUB_REPO' => 'VironVirus/stagebox-karaoke',

    // Release tag to serve ("latest" always serves your newest published release, or pin e.g. "v1.0.0")
    'RELEASE_TAG' => 'latest',

    // Fine-grained GitHub token (Read-only Contents permission on stagebox-karaoke)
    'GITHUB_TOKEN' => 'github_pat_PASTE_YOUR_READ_ONLY_TOKEN_HERE',

    // Optional branding shown on the download page
    'APP_TITLE' => 'StageBox Karaoke',
    'APP_SUBTITLE' => '100% Local Desktop Karaoke App for macOS & Windows',
];
