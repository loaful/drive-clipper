# Changelog

All notable changes to OKF Clipper for Google Drive are recorded here. Versions follow the `version` field shared by `package.json` and `src/manifest.template.json`.

## 0.2.0 - 2026-11-30

### Fixed

- **Connect Google Drive in Dia no longer opens Google's `Custom URI scheme is not supported on Chrome apps` error page.** In 0.1.0, Dia's `chrome.identity.getAuthToken()` opened that `invalid_request` error page, and closing it was treated as a user cancellation, so sign-in never fell back to the web flow. When a browser's User-Agent Client Hints brands omit `Google Chrome` (as Dia's do) and it provides both `chrome.identity.launchWebAuthFlow()` and `chrome.identity.getRedirectURL()`, built-in sign-in now goes directly to `launchWebAuthFlow()` with the bundled Web OAuth client and never calls `getAuthToken()`. Browsers without those two APIs keep using `getAuthToken()`.

### Unchanged

- Google Chrome keeps zero-config `getAuthToken()` sign-in.
- Chrome-branded browsers without Chrome Sync (such as Ego Lite) keep the existing error-based fallback to `launchWebAuthFlow()`.
- A custom Web OAuth Client ID set under Settings > Advanced still bypasses `getAuthToken()` in every browser.
- The only OAuth scope is still `https://www.googleapis.com/auth/drive.file`.

## 0.1.0 - 2026-11-24

First Chrome Web Store release.

- Clip a full page or a text selection into an Open Knowledge Format (OKF v0.2) Markdown bundle, extracted locally with Defuddle, including X.com post media.
- Download page images in their original formats into each clip's `images/` folder before the Markdown file is uploaded; images over 4.5 MiB use Drive resumable upload, and a failed image keeps its remote URL with a frontmatter warning.
- Upload to an extension-owned `WebClips/` root folder tracked by ID, with an automatically maintained `index.md` catalog and append-only `log.md`.
- Multi-tab background clip queue (up to 2 concurrent jobs) with live progress and toolbar badge status.
- Sticky tags, title cleanup, and a live `<folder>/<folder>.md` path preview in the popup.
- Sign-in through `chrome.identity.getAuthToken()` with a `launchWebAuthFlow()` fallback for Chromium browsers without Chrome Sync, plus an optional runtime custom Web OAuth Client ID.
- Store packaging (`npm run pack:store`) that strips the manifest `"key"` and validates the archive.
