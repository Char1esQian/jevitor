# Architecture

## Non-goals

Jevitor is **not** a recommender. It is a filter in front of someone else's
recommender. It never reorders the feed; it only allows or obscures items.

## Module boundaries

```text
SiteAdapter (DOM)  ──ContentInput──▶  DecisionEngine ──▶ DecisionBackend
     ▲                                   │                     │
     └────── DecisionResult + policy ─────┘        ┌────────────┴───────────┐
                                                   │ google decisions (default)│
                                                   │ local-embedding         │
                                                   │ ollama-local            │
                                                   │ local-heuristic         │
                                                   │ cloud BYOK              │
```

- `SiteAdapter` knows selectors, observers, overlays. Nothing about models.
- `DecisionBackend` knows scoring. Nothing about the DOM.
- `DecisionEngine` owns policy: thresholds, preserve-lists, tie-breaks.

## Types (see `src/core/types.js`)

```js
ContentInput  = { id, site, text, author?, lang?, hasMedia, mediaKind, mediaUrls?, mediaMissing?, url?, timestamp }
UserCategory  = { id, name, description, threshold, mode: 'block'|'preserve', enabled }
DecisionResult= { scores: [{ categoryId, name, probability }], backend, latencyMs, cached?,
                  mediaAnalyzed?, mediaImages?, mediaDropped?, mediaRefused?, mediaOff? }
FilterVerdict = { filtered: bool, triggered: [...], preservedBy: [...] | null }
```

## Content pipeline (`src/content/content.js`)

Per feed item, a state machine:

```text
unseen → queued → classifying → allowed | filtered
```

1. `XAdapter.observeItems(cb)` uses one `MutationObserver` on the timeline
   container; only `addedNodes` are scanned for posts. Classic tweets match
   `article[data-testid="tweet"]`; the rebuilt X client falls back to
   top-level timeline `<article>` nodes. Shared lookups live in
   `src/sites/x-dom.js`. Never full-DOM traverses on scroll.
2. Each item gets `data-jevitor-state`; dedupe key = post ID (from status URL)
   falling back to `hash(author + text)`.
3. Batcher: collect up to N=8 queued items or a 250 ms window. Before
   deciding, each item is hydrated: if the article declares media but no URL has
   rendered yet, the content script re-reads the DOM for up to ~1.6 s in
   parallel and blurs that post's media (`jevitor-media-pending`). A local
   backend scores synchronously-ish; cloud backends are relayed through the
   service worker.
4. `Map` cache (`src/core/cache.js`, LRU 500) keyed by
   `hash(normalizedText) + hash(mediaUrls) + backend + category thresholds`.
   Same text and same images = same scores, even across page navigations
   in-session; persisted stats only, not raw text. Media is part of the key
   because two caption-less photos share an empty normalized text. Media-only
   posts (no caption) are classified, not waved through.
5. To avoid flash-of-unfiltered-content, the adapter applies a neutral
   `jevitor-pending` shimmer class at `observe` time (cheap CSS, no layout
   shift), removed on verdict. If media is still hydrating, only the media is
   blurred, never the text. If the model cold-starts, items wait in
   `classifying` with the shimmer rather than flashing.
6. **Fail closed on unread media.** With the Google tier selected, a post whose
   image was not actually inspected (no URL, provider fetch failure, safety
   refusal, or local fallback during an outage) and whose text is under 40
   normalized characters is filtered with a `media-guard` verdict. The normal
   reveal card still works; the panel says whether the image was missing,
   refused, dropped, or analyzed (`N images read`). This prevents a
   caption-less explicit photo from being "allowed" on an empty text score.
   Two cases always hold, whatever the text length: X hid the media behind its
   own sensitive-content warning (the model only saw a blur), and the post
   declared more images than the request carried (an unread image may be the
   offending one). The request carries up to four images, enough for a full X
   photo carousel.
7. **Every DOM copy is covered.** X can mount the same status in more than one
   `article` (timeline + detail modal, virtualization). The verdict is applied
   to every live copy, not just the first one observed. A 2-second repair sweep
   re-adds a missing overlay if React re-renders the article, and a CSS
   `::before` mosaic backstop covers the post in the gap. The cover uses a
   `data-jevitor-cover` marker and CSS `:has()` on the surviving card, so X
   resetting the article's classes cannot expose or lay out the original
   content. A deliberate reveal persists through class resets; timed reveals
   and the user's “Hide again” action return to the compact covered state.

## Automatic negative feedback (`content/x-feedback.js`)

A block that only hides a post leaves the impression in X's ranking data. For
posts scoring ≥ `xFeedback.minScore` (default 0.90) on a block category,
`filterItem()` queues a second action: click the post's own **…** menu, then X's
**"Not interested in this post"** item. It is the same click a user would make.
`xFeedback.auto` defaults to false on every platform. `pickAutoTarget` runs
only when that flag is explicitly true.

- `pickAutoTarget(verdict, settings)` is pure. It requires `filtered`, no
  preserve veto, a triggered block category, and `probability >= minScore`.
  Synthetic local-feedback blocks (`categoryId: 'feedback'`) and media safety
  holds (`categoryId: 'media-guard'`) are excluded.
- `RateLimiter` reserves 8 actions per rolling minute and one per author per
  5 minutes. Unknown authors skip the author cooldown.
- `sendNotInterested(article, { delayMs, isAllowed })` opens the menu and
  reports `detached`, `no-menu-button`, `no-menu`, `no-item`, `menu-already-open`,
  `not-allowed`, or `error`. It never guesses: a menu without a recognized
  label is dismissed with Escape.
- `isNotInterestedLabel` accepts `not interested` and `不感兴趣` / `不感興趣`,
  and rejects `unfollow`, `mute`, `block`, `report`, and `@`.
- The content script serializes actions through one promise chain (never two
  open menus), retries nothing, and remembers one attempt per post key.
- Scope: only `location.pathname === '/' | '/home'`, the active tab is not
  "Following", and the post is at least partly in the viewport. The callback
  re-checks the timeline, viewport, master switch, and `xFeedback.auto` after
  the delay, so navigation, scrolling, or a settings change aborts before any
  click.
- Success bumps the local `notInterested` counter and appends a receipt to the
  overlay card. No post content or handle leaves the browser for this feature;
  the click happens in the existing logged-in X session.

## Per-post badge (`content/post-badge.js` + `content/scores-panel.js`)

Each observed post gets a 🧹 button anchored next to the "…" More menu
(`data-testid="caret"`, then the rebuilt client's `More` / `更多` button;
Grok / `Explain this post`, then the action-bar group, as
fallbacks). Hover/tap shows a popover with every enabled category's score
bar + threshold tick, joined against CURRENT settings.

- `content.js` keeps a `results` map (key → `{result, verdict}`); verdicts
  are recomputed at render time so threshold edits reflect instantly.
- Hovering an unscored post triggers `classifyNow` (pulled out of the batch
  queue, in-flight guarded) — the panel live-refreshes when scores land.
- Filtered posts reuse the same renderer via a "why was this filtered?"
  expander in the overlay card (the overlay covers the badge).
- Pure view-model (`scoreRows`, `verdictText`) is unit-tested
  (`npm run test:panel`); DOM anchoring is code-reviewed, not browser-tested.

## Backends

### Google Decisions (`google-backend.js`, default)

The free AI Studio tier of `gemini-decision-1` — a model that returns
calibrated probabilities instead of text:

- One `POST {baseUrl}/decisions` with `x-goog-api-key` carries the post once
  and one yes/no (`noul`) question per enabled category. The shared input is
  billed once; adding categories only adds their instructions.
- **Multimodal input.** The X adapter collects up to eight attached images or
  video poster frames (`mediaUrls`, `pbs.twimg.com` only); the request carries
  at most four, enough for a full X photo carousel. It reads `img`
  `src`/`currentSrc`/`srcset`, `<source srcset>`, video posters, and inline or
  computed CSS `background-image` (X wraps some sensitive media this way).
  Avatars, banners, emoji, and hashflags are rejected by path. The same photo
  offered at several renditions is de-duplicated by CDN path, so 1x/2x AVIF
  variants do not consume an image slot. When the article arrives before
  its photo URL, the content script waits up to ~1.6 s and blurs the media
  (`jevitor-media-pending`) rather than displaying a caption-less photo while
  classification waits. They become
  `{ type:'image', uri, mime_type, resolution:'medium' }` blocks after the text
  block, so a post captioned "🥵" is judged on what it shows. Google fetches
  the URL server-side: the extension never downloads, decodes, or caches media,
  and a video is represented by its poster frame only (no mp4 transfer, no
  frame sampling — see "Video" below). Google's
  limits apply: external HTTPS URLs only, ≤15 MB each, and only image MIME
  types it accepts (jpg/png/webp/gif/heic/heif/bmp/tiff). Chrome can offer
  AVIF/JXL renditions; `normalizeMediaUrl` rewrites those CDN URLs to JPEG
  instead of dropping the photo. The service worker re-validates every URL
  (https + `pbs.twimg.com`, post paths only, max 8) so a hostile post cannot
  make the provider fetch an arbitrary address or a profile image. Users can
  switch media off (Options → *Analyze attached images*) → `google.sendMedia:
  false`; the score panel then says the post was judged on text only.
- A 400 that names a media failure retries once **text-only** and tags the
  result `mediaDropped: true`; the badge then says the post was judged on text.
  Safety 400s are not retried (text-only would be refused too) and are tagged
  `mediaRefused`. If the model never saw an attached image — provider refusal,
  unfetchable URL, or no URL in the DOM — a post with little text is **held**
  behind the normal reveal card (`media-guard`) instead of being allowed just
  because its empty text scored 0. Text-heavy posts still use the text verdict,
  and the panel states what happened. If the post declares more images than the
  request carried (`mediaTruncated`), the post is always held: an unread image
  may be the offending one.
- **Video: poster frame only, no frame sampling.** X plays video through
  Media Source Extensions, so the `<video>` element's source is a `blob:` URL
  that cannot be fetched or decoded without a demuxer. Drawing that video to a
  canvas taints it (cross-origin), so `toDataURL` fails. There is no polling
  frequency and no frame timer: the adapter reads the poster frame once. A
  video whose explicit content appears after the poster can therefore be
  missed; the mitigation is the unread-media hold, not more frames.
- Custom categories work unchanged: the user's `name + description` become the
  question and its `true_description`; a `false_description` separates "is about
  it" from "mentions it" (news, education, documentation, quoted criticism).
  Preserve categories get the inverse wording ("would help the reader learn or
  do something") so the veto is not suppressed by block-category logic.
- `noul` is clamped by the API to **0.01–0.99**, so a threshold of 1.0 can
  never fire. Thresholds above 0.99 are pointless; defaults stay ≤ 0.90.
- Question keys are positional (`cat_0…`) because the API caps keys at 64 chars
  of `[A-Za-z0-9_-]` and category names are free-form (Chinese included).
- Post text is labelled untrusted data inside the input; instructions never
  interpolate it, so a post cannot rewrite its own question.
- Errors: 5xx/network retry once (700 ms), then the caller falls back to the
  heuristic. A 400 safety refusal is not retried: with an attached image it is
  tagged `mediaRefused`, and a short-text post is held behind a reveal card
  instead of trusted to an empty text score. A failed image fetch arrives as a
  **404**
  (`not_found: input[1]: Cannot fetch content…`), not a 400: any non-auth 4xx
  on a request that carried images is retried text-only once. A 429 is the
  free tier's per-minute token cap ("retry in 43s"); it is *not* retried —
  a 700 ms retry cannot succeed and only burns quota, so that post falls back
  to the heuristic and the next post probes again. Degraded heuristic answers
  are **not cached**, so a transient failure cannot freeze a false 0% for that
  post.
- Nothing local to unload: there is no model to load, so a request is the only cost.
- Key lookup order: Options (`chrome.storage.local`) → `GEMINI_API_KEY` from
  `.env`/`env.local` next to `manifest.json` (`src/background/dev-env.js`,
  cached 30 s). This only works for unpacked installs, where the repo folder is
  the extension; a packed `.crx` has no `.env`. The key never enters page JS.

`npm run test:google` verifies the request shape offline, and (with a key)
measures real English + Chinese adversarial recall, false positives, and
latency.

### Local embeddings (`embedding-backend.js` + `src/offscreen/`)

Self-contained semantic tier — no daemon, no cloud, no separate process:

- Vendored runtime (`vendor/transformers/`, ~14 MB): Transformers.js web
  bundle + ONNX WASM backend. The bundle otherwise pulls WASM from a CDN at
  runtime, so `wasmPaths` is pinned to the vendor dir explicitly.
- Model: `Xenova/all-MiniLM-L6-v2` quantized (~23 MB + tokenizer), downloaded
  from Hugging Face on FIRST use only, cached in IndexedDB (extension origin,
  works offline after). Never bundled per the distribution principle.
- Runs in the **offscreen document** (MV3-correct home: service workers get
  killed mid-load; content scripts would duplicate the model per tab). Device
  pinned to `wasm` (CPU SIMD, no VRAM, no 28 MB WebGPU sidecar).
- Scoring (shared with the heuristic via `src/core/scoring.js`): max cosine
  over generic prototypes (`name`, `name: description`, `This post is …`),
  calibrated with `sigmoid((sim − 0.24) × 22)` from on-board measurements,
  blended 0.55/0.45 with the cue lexicon for known archetypes (fixes
  rage-vs-engagement ties the raw vectors can't separate), pure zero-shot
  otherwise. `npm run test:embedding` proves it against the real model.
- Lifecycle: loads lazily on first post, `release()` disposes WASM + closes
  the document when idle or when filtering is off. Classify failures fall back
  to the heuristic.

### Local heuristic (`local-backend.js`)

MVP baseline with zero weights so the extension ships small:

- Normalize: lowercase, strip URLs/mentions, unicode fold.
- For each enabled `block` category: `score = max(tokenOverlap(category text),
  cueHits(category cue lexicon))` blended 0.6/0.4, length-normalized.
- Cue lexicons are small per-archetype word lists (thirst, rage, engagement-bait,
  meme, gossip, crypto, spoiler…). Custom user categories fall back to pure
  token-overlap zero-shot against `name + description`.
- Calibrated-ish to [0,1] with a sigmoid so thresholds behave monotonically.
  It is crude by design — documented as the thing to beat.

**Historical stub:** `EmbeddingScorer` in the same file is not the live path.
Local embeddings are implemented in `embedding-backend.js` and the offscreen
document (Transformers.js / ONNX, `Xenova/all-MiniLM-L6-v2`).

### Ollama local GPU (`ollama-backend.js`, power tier)

Native `/api/chat` with `think: false` (qwen3 reasons otherwise — pure latency
for a JSON scoring task), `format: 'json'`, `temperature: 0`, `num_ctx: 2048`,
`num_predict: 256`. Measured on RTX 5060 Ti 16 GB: ~5 s cold load, ~0.3–0.4 s
warm per post.

**VRAM lesson:** the model's 40k default context OOMs a 16 GB card under normal
desktop load (weights ~5.2 GB + 40k KV cache ≈ 6 GB + compositor/Electron
pressure → `cudaMemGetInfo` failure). `num_ctx: 2048` (≈0.3 GB cache) fixes it;
posts are short, nothing is lost.

Lifecycle: loads lazily on first post, auto-evicts after `keepAlive` (5 min),
`unload()` evicts immediately (`keep_alive: 0`, verified resident-free via
`/api/ps`). Classify failures fall back to the local heuristic — same
categories, same thresholds. `npm run test:ollama` proves the whole cycle
against a real daemon.

### Evaluation (`npm run test:adversarial`)

23-post corpus: explicit come-ons, ragebait (blatant + dogwhistle), chain
bait, memes, crypto — plus must-never-trip negatives (sex-ed incl. a
"masturbation is healthy" post, "statistical analysis", medical info).
Measured: heuristic **12/16**, embeddings **13/16**, Ollama **15/16**,
**zero false positives on every tier**. Known misses: implication without
vocabulary ("daddy will ruin you tonight" — Ollama-only catch), meme-0.90
unreachable for keyword tiers (Ollama catches), and pure dogwhistles with no
slur or cue ("just asking questions…" — all tiers miss; advise a custom
category naming the specific narrative).

### Multilingual: Chinese (`npm run test:adversarial-zh`)

The pipeline was English-blind by construction (ascii tokenizer, English
cues, English-only vectors → Chinese posts scored exactly 0%). Now:
character+bigram CJK tokens, Chinese cue/strong lexicons per archetype
(single-Han-char cues banned — substring has no word boundaries;
anal≠analysis holds via \b for latin), Chinese archetype patterns so
user-written Chinese categories map correctly, and CJK routing in the
SW: hosted tiers score Chinese directly (Gemini is multilingual), otherwise
`ollama-local` runs first (qwen3 is natively multilingual) with heuristic
fallback when VRAM is tight. Measured on 13 bot-spam/ragebait/chain-bait
positives + 7 negatives (sex-ed, 开车上班, 员工福利, 吃西瓜, 剧情梗概, 数据分析):
heuristic **10/13**, Ollama **13/13**, zero false positives. Ambiguous
anecdotes and dogwhistles remain model-tier catches.

### Hosted decision tier (`npm run test:google`)

The same English + Chinese corpus runs against the real `gemini-decision-1`
endpoint when a free-tier key is present (`.env` or `GEMINI_API_KEY`). Offline
(no key), the suite asserts the request contract instead: one `noul` question
per category, API-safe positional keys, shared text block, `x-goog-api-key`
header, missing answers read as 0, 400 safety refusals surface with their error
code, attached images become ≤2 `image` blocks with inferred MIME types, and
failed images (400 **or** 404) retry text-only.

Live results (2026-11-17, 5 categories, free tier): 12/12 corpus posts correct
(7/7 explicit positives blocked, 5/5 must-keep allowed, zero refusals), median
~300 ms, ~320 input tokens per text post. Multimodal probe (caption "🥵"):
spill photo **97%**, same text with no media **11%**, unrelated photo **13%** —
the image is doing the work, not the caption. One image at `resolution: medium`
costs ~540 tokens (~870 total), and the first request with a new image takes
~1 s because the provider fetches it.

The suite waits out 429s itself (they carry "retry in 43s"), so a full run can
pause once on the 50k-tokens/minute free cap. The extension does not wait: it
falls back to the heuristic for that post so the feed keeps moving.

### Cloud BYOK (`cloud-backend.js`)

POSTs `{ model, messages: [system w/ categories+thresholds, user w/ post text] }`
to `{baseUrl}/chat/completions`, requests strict JSON
`{ scores: [{ name, probability }] }`, clamps to [0,1], maps names back to
category IDs with case-insensitive match. Key lives in `chrome.storage.local`;
fetch happens in the service worker (keeps key out of page JS context, single
place to add redaction later). Timeout 15 s, one retry, concurrency 3.

### Future: local Jev-style / VLM

Same `classify(input, categories)` signature; the Google tier already consumes
`mediaUrls`, so a local VLM only needs to fill the same field:

```text
text-only post → text backend only
media post     → text backend + lazy vision.encode(thumbnail | sampled frames)
```

Never every video frame: thumbnail + ≤3 sampled frames + title/caption/transcript.

## Model lifecycle (`core/model-manager.js` + SW)

```text
feed tab active → ensureLoaded('text') → classify
tab hidden      → pause (drain queue, keep warm 5 min)
idle 5 min      → release() large buffers, keep settings/cache
tab active again→ reload on demand
```

Implemented with `visibilitychange` + `chrome.alarms` heartbeat in SW.

## Filter UX (`content/filter-ui.js`)

- Overlay replaces post body with a compact strip; revealing restores its natural height:
  `🧹 Jevitor filtered this post — {TopCategory} · {pct}% — {friction hint}`.
- Friction modes (user-selectable): `hold` (default 3 s press-and-hold),
  `delay` (one click → 5 s countdown), `confirm` (two deliberate clicks),
  `timed` (reveal 30 s then re-cover).
- No one-click instant show. Every bypass logs an aggregate counter only.
- Hold and timed modes accept mouse, Space, and Enter. Early release, focus
  loss, or backgrounding cancels a hold; key repeats cannot restart it.
- A floating “Hide again” button preserves the revealed post's natural size.
  Unmounting an overlay disposes its timers, animation frames, and listeners.
- Pointer holds use a temporary transparent shield plus a capture-phase guard
  for release/click events. This prevents X's post-navigation handlers from
  receiving the click after the reveal changes layout. A new deliberate press
  remains usable. Per-tab reveal state is keyed by status ID, restored across
  DOM copies/SPA navigation, and cleared by Hide again or the original expiry.
- “Always allow this author” stores a normalized X handle in local settings.
  Existing and future posts bypass classification, including late in-flight
  decisions. Options can add/remove handles; removal resumes normal filtering.
- Feedback links ("shouldn't block / should block") adjust local thresholds
  ±0.02 and store a text-hash exception — no network, no central training.

## Privacy

- Google Decisions is opt-in by key and labelled "sends post text". It sends
  sanitized post text and, with media analysis on (default), up to four
  `pbs.twimg.com` image URLs. It does not send the handle, post URL, or post
  id. The provider fetches the images and the extension keeps no copy.
- BYOK sends post text to the endpoint you configure. The prompt may include
  the author handle.
- The API key is either in `chrome.storage.local` or in a git-ignored `.env`;
  it is never injected into page JS and never logged.
- Without a key, the pipeline stays fully local (heuristic fallback).
- `chrome.storage.local` holds: settings, category list, aggregate counters.
  Never raw post text (cache is in-memory LRU, evicted; hash keys only).
- No analytics endpoint exists in MVP.

## Permissions

Required: `storage` (settings), `alarms` (idle release), and `offscreen`
(the embedding model runs in an offscreen document). Extension pages allow
`'wasm-unsafe-eval'` so that document can compile its vendored ONNX WASM.
There is no `'unsafe-eval'`.

Required hosts: `x.com`, `twitter.com`, and
`generativelanguage.googleapis.com` (Google Decisions).

Optional hosts, requested from Options only when that backend is selected
or its URL is saved:

- `huggingface.co` and `*.huggingface.co` for local embeddings (one-time weight download)
- `http://localhost:11434/*` for the default Ollama host. `http://localhost/*` and `http://127.0.0.1/*` cover another local port, because `http://*/*` does not match localhost
- the http(s) origin of a BYOK base URL

`https://*/*` and `http://*/*` are only the ceiling that lets Chrome ask for
one specific origin. They are not granted at install. YouTube and Bilibili
stay optional for future adapters and are not requested by the current
backends. No `<all_urls>` grant, no `webRequest`, no cookies.
