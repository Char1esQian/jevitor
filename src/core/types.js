/**
 * Jevitor shared contracts.
 *
 * SiteAdapter (DOM) and DecisionBackend (models) never import each other.
 * They only exchange the plain-data shapes below via the decision engine
 * and the content-script wiring.
 *
 * This file is dependency-free on purpose: content scripts, service worker,
 * popup, and options pages all inline or import these JSDoc typedefs.
 *
 * @typedef {Object} ContentInput
 * @property {string} id          - Stable dedupe key (status URL or hash).
 * @property {string} site        - 'x' | 'youtube' | 'bilibili'.
 * @property {string} text        - Post text (may be empty for media-only posts).
 * @property {string} [author]    - Display handle, e.g. "@user".
 * @property {string} [lang]      - BCP-47 if known.
 * @property {boolean} hasMedia   - True if post carries image/video.
 * @property {string} mediaKind   - 'none' | 'image' | 'video' | 'unknown'.
 * @property {string[]} [mediaUrls] - Public image/video-thumbnail URLs (models that
 *                                   read media consume these; text-only tiers ignore them).
 * @property {boolean} [mediaMissing] - The DOM declared media but exposed no URL
 *                                   after a bounded wait (diagnostic; not sent to providers).
 * @property {string} [url]       - Permalink if extractable.
 * @property {number} [timestamp] - Epoch ms if extractable.
 *
 * @typedef {Object} UserCategory
 * @property {string} id
 * @property {string} name               - e.g. "thirst trap".
 * @property {string} description        - Natural-language definition; the zero-shot signal.
 * @property {number} threshold          - Block/preserve at probability >= threshold (0..1).
 * @property {'block'|'preserve'} [mode] - Default 'block'.
 * @property {boolean} [enabled]         - Default true.
 *
 * @typedef {Object} CategoryScore
 * @property {string} categoryId
 * @property {string} name
 * @property {number} probability        - 0..1.
 *
 * @typedef {Object} DecisionResult
 * @property {CategoryScore[]} scores
 * @property {string} backend            - 'local-heuristic' | 'local-embedding' | 'ollama-local'
 *                                         | 'google-decision' | 'cloud-byok' | 'media-guard'.
 * @property {number} latencyMs
 * @property {boolean} [cached]
 * @property {boolean} [mediaAnalyzed]   - At least one image block was scored.
 * @property {number} [mediaImages]      - Images actually sent in the request.
 * @property {boolean} [mediaDropped]    - Provider errored on media; retried text-only.
 * @property {boolean} [mediaRefused]    - Provider safety-refused an attached image.
 * @property {boolean} [mediaOff]        - User opted out of sending media.
 *
 * @typedef {Object} FilterVerdict
 * @property {boolean} filtered
 * @property {CategoryScore[]} triggered  - Block categories at/over threshold.
 * @property {CategoryScore|null} preservedBy - Preserve category that vetoed the block.
 * @property {CategoryScore|null} top      - Highest block score (for UI).
 *
 * @typedef {Object} FeedItemRef
 * @property {string} key                - Dedupe key.
 * @property {Element} el                - Root DOM node (article).
 * @property {ContentInput} input
 * @property {'unseen'|'queued'|'classifying'|'allowed'|'filtered'} state
 *
 * @typedef {Object} DecisionBackend
 * @property {(input: ContentInput, categories: UserCategory[]) => Promise<DecisionResult>} classify
 * @property {() => Promise<void>} [ensureLoaded]
 * @property {() => Promise<void>} [release]
 * @property {string} name
 */

// States a feed item moves through (mirrors FilterVerdict pipeline).
export const ItemState = Object.freeze({
  UNSEEN: 'unseen',
  QUEUED: 'queued',
  CLASSIFYING: 'classifying',
  ALLOWED: 'allowed',
  FILTERED: 'filtered',
});

export const BackendName = Object.freeze({
  LOCAL_HEURISTIC: 'local-heuristic',
  LOCAL_EMBEDDING: 'local-embedding',
  OLLAMA_LOCAL: 'ollama-local',
  GOOGLE_DECISION: 'google-decision',
  CLOUD_BYOK: 'cloud-byok',
});

/**
 * Deterministic non-crypto hash for dedupe/cache keys.
 * Never used for security — only to avoid storing raw text as a key.
 * @param {string} s
 * @returns {string} 8-char hex.
 */
export function hashText(s) {
  let h = 2166136261;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalize post text for hashing/comparison: lowercase, collapse
 * whitespace, strip URLs and @mentions (identity-free cache keys).
 * @param {string} s
 * @returns {string}
 */
export function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@\w+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** @param {number} p @returns {number} clamp to [0,1] */
export function clamp01(p) {
  if (!Number.isFinite(p)) return 0;
  return Math.min(1, Math.max(0, p));
}
