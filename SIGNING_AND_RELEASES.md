# Future signed releases

The v1.10.0 local build is unsigned, like the current public manual download. When v1.10.0 is published, the app will check for new versions but send users to the download page to install them. Do not add signing secrets to the current workflow and assume that this release will become signed: the build and update configuration must also be changed. Keep future certificates and passwords in **GitHub → Settings → Secrets and variables → Actions**; never put them in the repo or chat.

## Mac

1. Enroll in the Apple Developer Program.
2. Create a **Developer ID Application** certificate (not an Apple Development certificate), export it as a password-protected `.p12`, and add its base64 content as `MAC_CSC_LINK`.
3. Add the export password as `MAC_CSC_KEY_PASSWORD`.
4. Add `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (an app-specific password, not your Apple ID password), and `APPLE_TEAM_ID`.
5. Restore Mac code signing and notarization in the build configuration and verify a signed, notarized universal DMG. A signed ZIP is also needed if in-app installation is enabled later.

## Windows

1. Choose a trusted code-signing method compatible with GitHub Actions. Before buying, confirm whether the provider supplies an exportable `.pfx`, a hardware token, or a cloud-signing service; the build workflow differs for each.
2. For an exportable `.pfx`, add its base64 content as `WIN_CSC_LINK` and its password as `WIN_CSC_KEY_PASSWORD`. For other methods, configure the matching signer instead.
3. Restore Windows signing in the workflow and verify the Setup EXE. A new publisher may still get a SmartScreen warning until it builds reputation.

## Publish an unsigned manual-download version

1. Update `package.json` version, `public/release-notes.json`, and `RELEASE_NOTES.md` together.
2. Push the source and wait for the Mac and Windows test jobs to pass.
3. Create and push the matching tag, for example `v1.10.0`. The release workflow refuses a tag that does not match the app version.
4. After both builds complete, the workflow publishes the DMG and Setup EXE to a GitHub Release. Verify that both files download and that their displayed version is correct.
5. Update the Windows and Mac buttons at `apps.consolish.com/stagebox.html` to the new release files.

The existing v1.0.0 app has no update checker. Its users must download and install v1.5.0 manually. Versions 1.1.0 and later can check for newer releases, but unsigned Mac builds cannot install updates automatically.
