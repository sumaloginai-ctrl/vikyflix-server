# Push notifications - setup and verification

Two phases, deliberately different in what they need from the owner:

| Phase | What it is | Needs from the owner | Status |
|---|---|---|---|
| 1 - Web Push | Real browser/PWA notifications from `vikyflix.uk` for new releases and new episodes of watched series. Server-generated VAPID keys, no account anywhere. | Nothing beyond a server restart. | **Works today.** |
| 2 - Android FCM | The Android app (`uk.vikyflix.app`, TV `uk.vikyflix.tv`) can receive push through Firebase Cloud Messaging. The device-side code, Gradle hook, manifest and server token store are in place; the Firebase send side is not built. | Create a Firebase project and drop `google-services.json` into `web/android/app/` (10 minutes, steps below). | **Scaffolded, inert** until the file exists. |

There is no push without a device-side subscription: the website subscribes
per browser through the Push API; the APK would register an FCM token. Both
are stored anonymously per `installId` - there are still no accounts.

---

## 1. Phase 1 - Web Push (works now)

### How it works

- `server/push.js` generates a VAPID keypair **once** on first boot and appends
  `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` to `server/.env` (gitignored). The
  public half is served by `GET /api/push/public-key`; the private key never
  leaves the server and is never logged.
- The website's **My List** page has a **New release alerts** panel. Switching
  it on is the only action that asks the browser for notification permission;
  it then subscribes with the server's public key and POSTs the subscription
  (with the anonymous `installId`) to the server.
- Subscriptions live in `server/cache/push-subs.json` (runtime, gitignored,
  atomic writes, capped at 200).
- Triggers, wired into the existing ingestion loops:
  - **new title**: every catalog refresh (`refreshLatestReleases`,
    `refreshLatestFeed`, deep country harvest) is diffed against the previous
    snapshot; genuinely new ids queue one notification per subscribed install;
  - **new episode**: every 30 minutes the server pulls the season map of series
    those installs *played in the last 60 days* (`server/logs/activity-*.jsonl`)
    and queues a notification when a season's max episode grows. Opening a
    series' episode list (`/api/moviebox/episodes/:id`) checks it immediately.
- Guard rails: dedupe per install per title/episode, quiet hours
  `22:00-08:00` IST (queued, delivered after 08:00), hard cap 3 per install per
  day, notifications older than 24 h are dropped, dead subscriptions (HTTP
  404/410) are pruned automatically. Everything sends asynchronously - a push
  failure can never slow or break a catalog refresh.

### Owner steps (once)

1. Restart the server the normal way (watchdog/launcher). On boot the log shows
   `[Push] Web Push ready - ...`; the first boot also logs
   `[Push] Generated a new VAPID keypair ...`. Never paste `server/.env`.
2. Open `https://vikyflix.uk` (or `http://localhost:5000`), go to **My List**,
   switch **New release alerts** on, allow notifications in the browser.
   The line under the switch should read "Notifications on".
3. Confirm the store: `server/cache/push-subs.json` exists and
   `curl.exe -s https://vikyflix.uk/api/push/status` answers
   `{"enabled":true,...,"subscriptions":1,...}` - counts only, no endpoints.

No VAPID keys need to be created by hand. If the `.env` is ever lost, the next
boot generates a new pair and every existing subscription must be re-enabled
in the browser (the old subscriptions become invalid).

### Verifying the phone/desktop notification handler (no waiting for a release)

1. Chrome/Edge > DevTools > **Application > Service Workers**, click **Push**
   with a test payload such as
   `{"title":"MovieFlix test","body":"Handler works","url":"/","tag":"test"}`.
   The notification must appear with the MovieFlix icon.
2. Click it: an already-open tab is focused and navigated to the target path.
   A notification from a real trigger carries `/?open=<titleId>` and opens
   that title.

### End-to-end (a real trigger)

The first real notification arrives on the next genuinely new title detected by
the 20-minute sync (or a new episode of a watched series). For a deterministic
check, temporarily set `PUSH_QUIET_START=00:00` and `PUSH_QUIET_END=00:00` in
`server/.env` (quiet hours off), restart, and watch the log for
`[Push] ... notification(s) queued` and `delivery`. Remove the two lines
afterwards.

### Endpoints (all public, rate-limited, no admin key)

| Method | Path | Answer |
|---|---|---|
| GET | `/api/push/public-key` | `{ publicKey, subject }` |
| POST | `/api/push/subscribe` | `{ installId, subscription }` -> `{ ok, count }` |
| POST | `/api/push/unsubscribe` | `{ installId }` -> `{ ok, count }` (idempotent) |
| GET | `/api/push/status` | counts, quiet hours, cap - never endpoints or keys |
| POST | `/api/push/fcm-token` | `{ installId, token, platform }` -> `{ ok, count }` |

Env knobs (documented in `server/.env.example`): `PUSH_QUIET_START`,
`PUSH_QUIET_END`, `PUSH_QUIET_TZ_OFFSET` (default `+05:30`), `PUSH_MAX_PER_DAY`
(default 3).

---

## 2. Phase 2 - Android FCM (the 10-minute owner setup)

Current state: **the app builds and ships exactly as before** while
`web/android/app/google-services.json` is absent - Gradle skips the Firebase
dependency, the FCM source directory and the `google-services` plugin (a real
file-existence check, not a comment), and the manifest service stays disabled.
No lines in the Gradle files need to be uncommented: the check activates FCM
automatically when the JSON is present. (Grep for `FCM` in
`web/android/app/build.gradle` to see the guarded blocks.)

### Steps

1. **Create the Firebase project** - <https://console.firebase.google.com> >
   *Add project* (any name; Google Analytics can be skipped).
2. **Add BOTH Android apps** to the project (Project settings > *Add app* >
   Android). FCM matches the JSON to the applicationId, and this codebase
   builds two packages plus the share build:
   - `uk.vikyflix.app` (phone app; the share build reuses this package)
   - `uk.vikyflix.tv` (Android TV app)
   Register both even if you only care about the phone: without the TV entry a
   TV build with the JSON present fails with "No matching client found for
   package name uk.vikyflix.tv".
3. **Download `google-services.json`** (Project settings > your apps >
   *google-services.json*) and save it as
   `web/android/app/google-services.json`.
   It contains the Firebase API key - **never commit it**; the file is already
   listed in `web/android/app/.gitignore` and the whole `web/android/` folder
   is currently untracked in the web repo.
4. **Rebuild** (exactly the usual commands, FCM is picked up automatically):
   ```powershell
   cd web
   npm run build
   npx cap sync android
   cd android
   .\gradlew.bat :app:assembleDebug
   ```
   The build log now contains `FCM: google-services.json found - Firebase
   messaging is ENABLED.`; before the file existed it said `DISABLED`.
5. **Install the APK and open it once.** On first launch the app asks for the
   notification permission on Android 13+ (only when Firebase is configured).
   Allow it. In the background the app registers its FCM token with
   `https://vikyflix.uk/api/push/fcm-token`.
6. **Confirm the token arrived** (count only):
   ```powershell
   curl.exe -s https://vikyflix.uk/api/push/status
   ```
   `fcmTokens` must be at least 1. The token is also visible in
   `server/cache/push-subs.json` under `fcm` (anonymous installId + token).
7. **Verify delivery from the Firebase console**: Messaging > *Create your
   first campaign* > *Firebase Notification messages* > send a test message to
   the app, or use *Cloud Messaging > Send test message* with the token from
   step 6. Add data keys `title`, `body`, `url` (e.g. `/?open=mb_<id>`) for the
   MovieFlix notification layout. Tapping it opens the app; when `url` is a
   title path the web app opens that title.

### What is intentionally NOT built yet

- **Server-side FCM sending.** Sending FCM messages needs a Firebase service
  account (second credential) and is not implemented - the token store is
  ready for it. Until that lands, title/episode notifications reach Web Push
  subscribers only; the APK receives whatever is sent manually from the
  Firebase console. This keeps Phase 2 inert exactly as specified.
- A native install id is generated for the FCM token, so a token is stored
  under an "android" anonymous id; correlating FCM tokens with the web
  activity `installId` (for per-install episode targeting) is part of the
  future send-side work.

### Rollback

Delete `web/android/app/google-services.json` and rebuild: the next build is
back to the dependency-free, FCM-disabled state. For Web Push, switch the
panel off, or delete `server/cache/push-subs.json` while the server is stopped.

---

## 3. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Panel shows "Blocked by the browser" | Notifications denied for the site | Browser site settings > Notifications > Allow, reload, switch on again |
| "The offline app is still starting" | Service worker not active yet (first visit / dev build) | Reload the page once, then switch on |
| Toggle works but no real notifications | Quiet hours, dedupe (title already announced), or no genuinely new title yet | Check `/api/push/status` (`quietHours.active`), server log `[Push]` lines, and wait for a catalog change |
| `subscriptions` stays 0 | Server without the push routes (not restarted after deploy) | Restart the server; `GET /api/push/public-key` must answer 200 |
| FCM token never arrives | `google-services.json` missing/not matching package, notifications permission denied, or app never launched | Rebuild with the JSON, allow notifications, use `adb logcat -s MovieFlixFcm` |
| `No matching client found` at Gradle time | JSON lacks one of the two packages | Add both `uk.vikyflix.app` and `uk.vikyflix.tv` in Firebase and re-download |

Security notes: `server/.env` (VAPID private key) and
`web/android/app/google-services.json` are never committed, never printed in
reports and never exposed through an endpoint. `/api/push/status` returns counts
only.
