# Put the StageBox Karaoke download page on Hostinger

The repository and its release files are public. Visitors can download the Windows or Mac installer for free, directly from GitHub. No token, password, database, or Node server is needed.

1. In Hostinger File Manager, open your website's `public_html` folder.
2. Create a folder named `karaoke`.
3. Upload `website-download/index.php` and `website-download/.htaccess` into `public_html/karaoke/`. Replace the old `index.php` if one is already there.
4. If you previously made a `config.php` for the private download page, remove it from Hostinger after confirming the new page works. The new page does not use it.
5. Open `https://yourdomain.com/karaoke/` and check both download buttons.
6. Add a button on your main website linking to that address.

The current buttons download the files from release `v1.11.0`. When you publish another release, update the two release URLs and version label in `index.php` to match its file names.
