# Play Console steps that have no API

Do these once, by hand, in Play Console (desktop view). Order matters only for 1 and 2.

1. **Create the app** with package `io.github.lordvlad.deskconversations` (permanent), default language English (United States), app, free. Opt in to Play App Signing; the upload key is `/data/dc-keys/deskconversations-upload.keystore` (alias `upload`, password in `upload-key.txt` next to it; back both up).
2. **Users and permissions → invite** `googleplaypublisher@gen-lang-client-0195080817.iam.gserviceaccount.com` with release and store-listing rights for this app; enable the *Google Play Android Developer API* in Cloud project `gen-lang-client-0195080817`. Until then every API call returns 404 "Package not found".
3. **Store listing**: `bun apps/android/play/play-listing.ts --lang en-US --email <contact email>` and `--lang de-DE` (add the German translation in the console first, or the API creates it). Needs a contact email; category e.g. *Tools* or *Communication*.
4. **App content → Privacy policy**: `https://lordvlad.github.io/desk-conversations/privacy.html` (deploy Pages from `main` first).
5. **Data safety**: collected/shared data = audio (microphone) is *sent to third-party speech providers only when the user selects one*, processed ephemerally, optional; voice prints and API keys are stored on-device only; data encrypted in transit; users can request deletion (on-device delete functions). No ads, no analytics, no data sold.
6. **Foreground service declarations** (Policy → App content → Foreground service permissions), manifest declares `FOREGROUND_SERVICE_MICROPHONE` and `FOREGROUND_SERVICE_MEDIA_PROJECTION`:
   - *Microphone*: user starts live captioning; the service keeps capturing with the screen off; visible notification with a stop action. Needs a short video showing: start captioning, lock the screen, captions continue, notification.
   - *Media projection*: user starts "capture device audio" and accepts the system consent dialog; used only to caption playback audio of other apps. Video: consent dialog, capture running, stop.
7. **Sensitive permission** `RECORD_AUDIO`: core functionality; the in-app rationale precedes the system dialog. `POST_NOTIFICATIONS` is only for the foreground-service notification.
8. **Content rating** questionnaire (no violence etc.; user-to-user communication only via guest QR sessions that are host-approved), **target audience** 18+ (or 13+), **ads**: none, **app access**: all functionality available without login (cloud engines need the user's own keys, optional), **government app / financial / health**: no.
9. **Countries**, **testers**: create the internal testing list (emails) before the first internal release; production needs a closed test with ≥ 12 testers for 14 days for new personal developer accounts.
10. First release: run the workflow manually (*dry run*), then tag `v1.0.0-rc.1` for internal; Play only accepts drafts until the app has been published once (the script falls back to a draft).
