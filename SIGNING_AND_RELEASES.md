# Sign and release StageBox Karaoke

The source is prepared for signed macOS and Windows releases. The v1.1.0 installer cannot be published as signed until the owner adds the credentials below. Keep certificates and passwords in **GitHub → Settings → Secrets and variables → Actions**; never put them in the repo or chat.

## Mac

1. Enroll in the Apple Developer Program.
2. Create a **Developer ID Application** certificate (not an Apple Development certificate), export it as a password-protected `.p12`, and add its base64 content as `MAC_CSC_LINK`.
3. Add the export password as `MAC_CSC_KEY_PASSWORD`.
4. Add `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (an app-specific password, not your Apple ID password), and `APPLE_TEAM_ID`.
5. The macOS job signs and notarizes a universal DMG and ZIP. The ZIP is the payload used by in-app updates.

## Windows

1. Obtain a trusted code-signing certificate and export it as a password-protected `.pfx`.
2. Add its base64 content as `WIN_CSC_LINK` and its password as `WIN_CSC_KEY_PASSWORD`.
3. The Windows job produces a signed Setup EXE and update metadata. A new publisher may still get a SmartScreen warning until it builds reputation.

## Publish a version

1. Update `package.json` version, `public/release-notes.json`, and `RELEASE_NOTES.md` together.
2. Push the source and wait for the Mac and Windows test jobs to pass.
3. Create and push the matching tag, for example `v1.1.0`. The release workflow refuses a tag that does not match the app version or a build without signing credentials.
4. After both signed builds complete, the workflow publishes the installers and update files to a GitHub Release. Verify the DMG, Setup EXE, `latest-mac.yml`, and `latest.yml` are present.
5. Update the Windows and Mac buttons at `apps.consolish.com/stagebox.html` to the new release files.

The existing v1.0.0 app has no update checker. Its users must install a newer signed release once; subsequent signed releases can appear in the app's What's New panel.
