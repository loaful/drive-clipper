# Changelog

All notable changes to OKF Clipper for Google Drive are recorded here. Versions follow the `version` field shared by `package.json` and `src/manifest.template.json`.

## 0.2.1 - 2026-12-01

### Fixed

- **Dia and other `launchWebAuthFlow` browsers stay connected to Google Drive.** In 0.2.0, browsers that sign in through `chrome.identity.launchWebAuthFlow()` (Dia, Chrome-branded forks without Chrome Sync such as Ego Lite, and any browser using a custom Web OAuth Client ID) dropped back to **Connect Google Drive** once the 1-hour access token expired or after a browser restart. OKF Clipper now renews an expired token silently with `prompt=none` while the browser still has an active Google session. The silent flow runs with `abortOnLoadForNonInteractive: false` and `timeoutMsForNonInteractive: 4000` so Google's JavaScript redirect can finish.
- To make this possible, connecting Google Drive now stores a non-secret `webAuthSession` marker in `chrome.storage.local`: the OAuth client ID, whether it is a custom client, and, when Drive's `about` endpoint returns it under the existing `drive.file` scope, the Google account email, which is sent as `login_hint` so multi-account browsers pick the same account. **Sign out** or changing the custom client deletes the marker. Users upgrading from 0.2.0 have no marker yet, so they may need to click **Connect Google Drive** once more before silent renewal takes over.
- Concurrent requests for the same OAuth client share one silent refresh, and a failed refresh suppresses repeated background attempts for 30 seconds. A Drive `401` during a clip first tries a silent refresh and falls back to the sign-in prompt only when that fails.
- On Chromium 106-112, which reject the two non-interactive options by schema (`Unexpected property: '…'`), the silent refresh retries once without them. Other errors, such as the "User interaction required" hint from current Chromium, no longer trigger that second silent attempt.

### Unchanged

- No backend servers, and the only OAuth scope is still `https://www.googleapis.com/auth/drive.file`.
- `launchWebAuthFlow` access tokens stay in memory and `chrome.storage.session` only; they are never written to `chrome.storage.local` or `sync`.
- A fresh install or a signed-out session never attempts a silent refresh.
- Google Chrome keeps zero-config `getAuthToken()` sign-in.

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
