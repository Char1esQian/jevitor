# Jevitor — the janitor for your feed 🧹

> Thirst traps. Ragebait. Brain rot. **You define it. Jevitor cleans it up.**

Jevitor is an open-source browser extension that acts as a **personal semantic
firewall between a recommendation algorithm and your attention.**
The platform chooses what to recommend. Jevitor lets you choose what gets through.
It defaults to Google's hosted Decisions API (no VRAM, multilingual) and keeps
fully local tiers — embeddings, Ollama, keyword heuristic — one switch away.

This is **not** centralized moderation or moral filtering. Categories, descriptions,
and thresholds belong to the user.

## Status (v0.5.2)

- [x] X/Twitter feed support, text + attached media
- [x] User-defined natural-language categories + per-category thresholds
- [x] Conservative / Balanced / Aggressive presets
- [x] Google Decisions API backend (default · free tier · one request scores every category · multilingual · multimodal)
- [x] Local heuristic zero-shot backend (no weights, private, instant)
- [x] Local embeddings + Ollama GPU tiers for offline/no-cloud use
- [x] Optional BYOK cloud backend (any OpenAI-compatible chat endpoint)
- [x] Pluggable `DecisionBackend` interface (swap in embedding / VLM / Jev-style models later)
- [x] Blur/replace filtered posts with reason + score
- [x] Compact blocked-post strips that return to full size when revealed
- [x] “Hide again” control and keyboard hold-to-reveal with Space or Enter
- [x] Always-allowed author list with per-post action and Options management
- [x] Configurable reveal friction (hold-to-reveal, delay, double-confirm, timed reveal)
- [x] Optional X "Not interested" for posts ≥90% on a block category (rate-limited, off until you turn it on)
- [x] Holds posts whose media X hid behind a sensitive-content warning, and posts with more images than the model read
- [x] Local-only settings + aggregate stats, no centralized collection
- [ ] Full-resolution video frames (currently: poster frame only — X plays video
  through a `blob:` stream, so frames need a decoder, not a timer)
- [ ] YouTube / Bilibili adapters (stubs present)

## Install (unpacked, Chromium)

For the personal iPhone Safari test profile, see [iPhone testing](docs/IPHONE_TESTING.md).
Generate its credential-free Apple-packager input with `npm run build:ios`.
Signing and installation require your Apple account and either Xcode or Apple's
Developer Program cloud packager; the generated ZIP is not an installable IPA.

1. Clone the repo:
   ```sh
   git clone https://github.com/Char1esQian/jevitor.git
   ```
2. Open `chrome://extensions`, enable **Developer mode**.
3. **Load unpacked** → select the repo root (the folder containing `manifest.json`).
   Install grants host access to `x.com`, `twitter.com`, and Google's Decisions API.
   It also requests the `offscreen` permission, which local embeddings use to run ONNX.
   Hugging Face, Ollama at `http://localhost:11434`, and a BYOK endpoint are
   not included. Chrome asks for each one when you select that backend or
   save its URL.
4. Open `x.com`, scroll. The default backend is **Google Decisions**
   (`gemini-decision-1`, free AI Studio tier): one request scores every enabled
   category in ~150–250 ms and it handles English + Chinese. Get a key at
   [aistudio.google.com/api-keys](https://aistudio.google.com/api-keys), then
   paste it in Options → Backend → **Test key**. Without a key the extension
   stays fully local and uses the heuristic.
   Prefer a file over the Options field? Copy the template:
   ```sh
   copy .env.example .env      # Windows
   cp .env.example .env        # macOS / Linux
   ```
   Put `GEMINI_API_KEY=AIza…` in `.env`. The unpacked extension reads it at
   runtime, so the key never sits in `chrome.storage`. A key typed in Options
   wins over the file. Reload the extension after editing `.env`.
   If Chrome skips hidden files on your machine, rename the copy to
   `env.local` — the worker checks `.env`, `env.local`, then `jevitor.env`.
5. No-cloud alternative: Options → Backend → **Local embeddings**
   (self-contained, ~25 MB one-time download, CPU/RAM only) or **Local
   heuristic** (no weights at all). Choosing embeddings asks Chrome for
   `huggingface.co` so the weights can download once. Verify the embeddings tier with:
   ```sh
   npm run test:embedding
   ```
6. Power tier (optional): install [Ollama](https://ollama.com), then:
   ```sh
   ollama serve
   ollama pull qwen3:8b
   ```
   Switch backend in Options → Ollama local GPU. That asks Chrome for
   access to the host in the field (default `http://localhost:11434`). Verify end-to-end with:
   ```sh
   npm run test:ollama
   ```
   No Ollama? The extension silently falls back down the tier chain.
7. (Optional) Any other cloud: Options → Backend → BYOK, paste an
   OpenAI-compatible API key + base URL + model name. Saving the base URL
   asks Chrome for access to that site only. The prompt sent there includes
   the author handle.

Verify the Google tier against the real API (needs a key in `.env`, or in the
environment):
```sh
npm run test:google
# or one-off:
GEMINI_API_KEY=… npm run test:google
```
`scripts/env.mjs` loads `.env` and `env.local` for tests; real environment
variables always win.

## Replies in opened posts

Replies below an opened post are left unfiltered. The opened post itself is
still evaluated. Posts and replies shown on the For You or Following timeline
are evaluated normally, including when you return from a conversation.

## Turning filtering off

The popup header has one switch. Off means every post is let through
unclassified: in-flight work is dropped, no request is made, and in-page
resources are released. On resumes filtering.

There is no separate "unload" button, because the default backend holds
nothing locally. If you use a local tier, memory frees itself: Ollama evicts
the model after its keep-alive (5 min by default), and the embedding model is
released when the tab goes idle.

The desktop extension has no build step and uses readable ES modules. The
iPhone packaging command bundles its content script for Safari.

## Reveal and author controls

Reveal a blocked post using the configured friction mode. For hold or timed
reveal, focus the reveal button and hold **Space** or **Enter**, or hold the
mouse button. Releasing early or moving keyboard focus cancels the hold.
Revealed posts keep their natural size and show a small **Hide again** button.
Timed reveals also hide themselves when the configured time expires.
Holding to reveal shields the post until release, so the release click cannot
open it accidentally. Your reveal follows the same post through in-page
navigation in the current tab. **Hide again** clears it for every copy; timed
reveals retain their original expiry rather than restarting on navigation.

Choose **Always allow this author** on a blocked post to allow that author's
existing and future posts without classification. Handles are matched without
regard to case, stored locally, and can be added or removed in Options →
**Always-allowed authors**. Removing an author resumes normal filtering.

## Development checks and secret protection

Run `npm install` to install development tools and enable the repository's
pre-push secret scan. For an existing installation, run `npm run setup:hooks`.
The hook scans committed history and the index for common credential formats
and matches against keys in local environment files. It blocks detected keys
without printing their values. `.env` and `.env.*` are ignored, except the
empty `.env.example` and `.env.sample` templates. Run `npm run scan:secrets`
to audit manually. Existing custom hook configurations are preserved.

Offline checks: `npm run test:smoke`, `npm run test:context`,
`npm run test:media`, `npm run test:media-policy`, `npm run test:panel`,
`npm run test:xfb`, `npm run test:xdom`, and `npm run test:secrets`.
`npm run test:ui` runs browser checks using an installed Google Chrome.
Browser fixtures reproduce hover rerenders that replace X's article classes,
verify that blocked content remains hidden, and exercise reveal and author controls.

> Icons in `assets/icons/` are generated placeholders. Replace with real art anytime.

## How it works

```text
X feed (DOM) → SiteAdapter.extractContent → DecisionEngine → backend.classify()
      → compare vs per-category thresholds → adapter.applyFilter() (blur + reason)
```

- `src/sites/` — DOM code. Knows nothing about models.
- `src/core/` — decision code. Knows nothing about the DOM.
- Contract types: [`src/core/types.js`](src/core/types.js) (`DecisionBackend`, `SiteAdapter`).

Every post also gets a small 🧹 badge next to its **…** menu (Grok / action
bar as fallback) — hover it for the live per-category score breakdown with
threshold markers. Filtered posts additionally offer a "why was this
filtered?" expander in the overlay card.

Feed items move through `unseen → queued → classifying → allowed | filtered`,
deduplicated by post ID + text hash, with batched inference and a results cache
so scrolling stays smooth and the same post is never classified twice.

## Telling X "not interested"

Filtering removes the post from your view, but X still records that it was
shown. A fast scroll-past is only a weak negative signal. This action is
**off by default** on every platform, including desktop. Turn it on under
Options → **Tell X "not interested"**. When it is on, for posts that a
**block** category scores at or above **90%**, Jevitor opens the post's
own **…** menu and clicks X's real **"Not interested"** item. X treats that as
a strong negative ranking signal, so similar posts are recommended less often.

The same action you would make by hand, with deliberate limits:

- only on the **For You** timeline (`/home`), not the **Following** tab and
  never on profiles, search, or lists, where your intent is different;
- only while the post is still on screen, so no menu opens behind your back;
- cancelled if you reveal the post or click **Shouldn't block** before the
  action runs: your own signal wins;
- only for block categories, never for preserves; the local "blocked by your
  feedback" rule does not notify X;
- one action at a time with a randomized 0.7–1.5 s delay;
- at most **8 per minute**, and one per author every **5 minutes**;
- English (`Not interested`) and Chinese (`不感兴趣` / `不感興趣`) menu labels
  are recognized. If the menu changes or the label is missing, Jevitor stops
  and clicks nothing. A missing menu puts a warning on the card; a post that
  simply has no such item is skipped silently.

Options → **Tell X "not interested"** has the on/off checkbox (unchecked
until you opt in) and the minimum score (0.50–0.99). The popup shows how
many actions were sent. This is automation on top of your logged-in session:
X can rate-limit it, and the menu is not a stable public API. Turn it off if
you see errors. `npm run test:xfb` covers the threshold, label matching, and
rate limiter.

## Backends

| Tier | File | Notes |
|---|---|---|
| Google Decisions (**default**) | `src/core/backends/google-backend.js` | `gemini-decision-1` on the free AI Studio tier. One `POST /v1beta/decisions` carries ALL enabled categories as yes/no questions; the model returns calibrated probabilities in 150–250 ms with zero output tokens. No weights, no VRAM, multilingual (English + Chinese). **Multimodal**: up to 2 attached photos or video thumbnails ride along as `image` blocks (Google fetches the URL; nothing is downloaded locally, video is never fetched as mp4). Disable in Options. Falls back to the heuristic on quota/network errors. A rejected image is retried text-only; if the image still cannot be inspected and the post has little text, the post is held behind the reveal card rather than allowed. |
| Local embeddings (self-contained) | `src/core/backends/embedding-backend.js` + `src/offscreen/` | Real semantic judgment, no Ollama, no server, no separate process. Quantized MiniLM (~25 MB) runs as ONNX/WASM inside the extension's offscreen document; weights download once from Hugging Face, then cached in IndexedDB (works offline). Hybrid score: embedding similarity + cue lexicons. CPU/RAM only, no VRAM. English-vector model: weak on Chinese. |
| Ollama local GPU (power tier) | `src/core/backends/ollama-backend.js` | Real decision model (default `qwen3:8b` Q4, ~5.3 GB VRAM). Private, strong on Chinese, `think: false` + strict JSON + `num_ctx: 2048` so it fits next to a busy desktop. Falls back to the heuristic if the daemon is down. |
| Local heuristic (fallback) | `src/core/backends/local-backend.js` | Zero-weight baseline: token-overlap zero-shot vs your category descriptions + cue lexicons (English + Chinese). Private, instant, crude. |
| BYOK cloud | `src/core/backends/cloud-backend.js` | Any OpenAI-compatible `/chat/completions` endpoint (Jev-compatible, OpenAI, local Ollama/vLLM, etc.). Costs network + money + data leaves device. |

The extension uses the same categories + thresholds regardless of backend.
Hosted tiers (`google-decision`, `cloud-byok`) are relayed through the service
worker, so the API key never enters page JS.

### Measured on the free tier (real key, `npm run test:google`)

Tested 2026-11-17 with 5 enabled categories:

| Input | Input tokens | Latency (median) | Verdict quality |
|---|---|---|---|
| Text only | ~320 | ~300 ms | 7/7 explicit positives blocked, 0/5 false positives |
| + 1 image (`resolution: medium`) | ~870 (image ≈ 540) | 0.4–1.2 s | image-only caption "🥵": **97%** with the matching photo vs **11%** for the same text alone, **13%** for an unrelated photo |

The free tier allows **50,000 input tokens per minute**. That is roughly 150
text posts or 55 image posts per minute — faster than any human scrolls. A 429
means the minute is used up: Jevitor scores that post with the local heuristic
instead (and does not retry in-request, because the window is a minute long).

## Model lifecycle

- Local text scorer loads lazily when an X feed tab becomes active.
- Hosted tiers (Google Decisions / BYOK) hold nothing locally: no load, no unload.
- Switching filtering off drops in-flight work and releases in-page resources.
- Backgrounding pauses inference; after ~5 min inactive the SW releases large resources.
- Media is never downloaded or cached by the extension. The Google tier passes
  the CDN URL; the provider fetches it. Local tiers ignore media URLs.
- X often inserts the article before the photo URL. Jevitor waits up to ~1.6 s
  and blurs that post's media while it waits. If the image still cannot be read
  (no URL, provider fetch failure, or a safety refusal), a post with little text
  is held behind the normal reveal card instead of being allowed on an empty
  text score. AVIF/JXL CDN renditions are rewritten to JPEG first, and repeated
  `srcset` sizes of the same photo count as one image.
- X can render the same post in more than one DOM node (timeline, modal, or
  after virtualization). Jevitor applies the verdict to every live copy. A
  2-second repair sweep restores an overlay that X re-rendered away, and a CSS
  mosaic backstop covers the post until the card returns.

Cold start is acceptable; the UI shows a "preparing" state instead of flashing content.

## Privacy

- **Default is now hosted** (Google Decisions) because it needs no VRAM and
  handles Chinese. It sends the sanitized post text, plus up to four attached
  image URLs when *Analyze attached images* is on (default on): no handle, no
  post URL, no post id, no browsing history. Google fetches the images itself;
  the extension stores nothing. Get a key, or switch to any local tier if that
  trade is unacceptable — the categories and thresholds do not change.
- **BYOK** sends post text to the endpoint you configure, and the prompt may
  include the author handle. Ollama uses the same prompt shape, but only to
  the local daemon.
- The API key lives where you put it: `chrome.storage.local` (Options field) or
  `.env` in the extension folder. `.env` is git-ignored and never leaves your
  machine; only the key's bearer use in requests to Google.
- Without a key, nothing leaves the device: classification falls back to the
  local heuristic.
- Stats are local aggregates only (`postsSeen`, `postsFiltered`, `bypasses`,
  `charsHidden`, `notInterested`, per-category counts). No text, no usernames,
  no identifiers.
- **"Not interested" automation sends nothing to Jevitor or any third party.**
  It clicks X's own menu in your logged-in session. Only the aggregate counter
  (`notInterested`) is stored locally.
- Telemetry: none.

## Project layout

```text
manifest.json
.env.example                    # copy to .env, put GEMINI_API_KEY here
src/
  core/types.js                 # DecisionBackend / SiteAdapter contracts
  core/decision-engine.js       # threshold comparison, preserve-list logic
  core/backends/local-backend.js
  core/backends/google-backend.js  # Gemini Decisions API (hosted, default, multimodal)
  core/backends/cloud-backend.js
  core/host-access.js           # optional host permissions per backend
  core/cache.js                 # LRU classification cache
  core/model-manager.js         # lazy load / idle release lifecycle
  storage/settings.js           # defaults, presets, CRUD, stats
  sites/x-dom.js                # classic + rebuilt X DOM lookups
  sites/x-adapter.js            # full X implementation (+ media URLs)
  sites/youtube-adapter.js      # stub (title/channel/thumbnail/transcript)
  sites/bilibili-adapter.js     # stub
  content/content.js            # wiring: observer → queue → engine → UI
  content/filter-ui.js          # overlay + friction reveal
  content/x-feedback.js         # X "Not interested" automation + rate limiter
  content/filter.css
  background/service-worker.js  # hosted relay, media sanitizing, lifecycle, stats
  background/dev-env.js         # reads .env at runtime (unpacked installs)
  popup/popup.html|js           # quick toggles + preset + stats
  options/options.html|js       # full category/threshold/backend editor
scripts/env.mjs                 # .env loader for Node tests
docs/ARCHITECTURE.md
```

## Contributing

MVP priorities (in order): correct dynamic-feed detection → no re-classification →
smooth scroll → batching → caching → no flash-of-unfiltered-content →
interchangeable backends → portable rules → minimal permissions → readability.

Good first issues: richer cue lexicons, the YouTube and Bilibili adapter stubs,
per-site enable toggles, and translation of the overlay strings. Local
Transformers.js embeddings are already implemented.

## Positioning

Working name **Jevitor** = *Jev + janitor*. Copy: *"Your feed could use a janitor."*
*"When your thumb won't stop, let the model handle it."* Audience: technical users
who want hackable, pluggable, local-first attention tools.
