# Security

## Reporting a vulnerability

Report security issues privately through [GitHub private vulnerability reporting](https://github.com/Char1esQian/jevitor/security/advisories/new).

Do not open a public GitHub issue for a vulnerability. The repository owner needs private vulnerability reporting enabled (Settings → Advanced Security) for that form to accept reports.

## Privacy

Jevitor sends no telemetry.

The default Google Decisions backend sends post text to Google. When image analysis is on (the default), it also sends `pbs.twimg.com` image URLs. It does not send the author handle, post id, or post URL. Google fetches those images.

The BYOK backend sends post text to the endpoint you configure. Its prompt may include the author handle.

API keys stay in `chrome.storage.local`, or in a gitignored `.env` (also `env.local` or `jevitor.env`) for unpacked installs. A packed build has no `.env`.

“Not interested” automation clicks X’s own menu in your logged-in session. It does not send post content to Jevitor.
