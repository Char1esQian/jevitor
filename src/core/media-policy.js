/**
 * Media policy: when a post's image was declared but not actually inspectable.
 *
 * Pure functions only, so `scripts/test-media-policy.mjs` can exercise the
 * safety decisions in Node without a browser or a model. The content script
 * uses these to avoid the old fail-open bug: a caption-less explicit photo was
 * "allowed" because its empty text scored 0, even though the model never saw
 * the image.
 */

import { normalizeText } from './types.js';

/** The post says it has media, but no URL has rendered yet. */
export function needsMediaWait(input) {
  return Boolean(input?.hasMedia) && !(Array.isArray(input?.mediaUrls) && input.mediaUrls.length > 0);
}

/**
 * Should this post be held behind a reveal card instead of trusted to a
 * text-only verdict?
 *
 * Rules:
 * - only the multimodal tier can inspect media, so other tiers are not held;
 * - a deliberate media opt-out is the user's choice, not a failure;
 * - a provider safety refusal always holds (the image itself was rejected);
 * - X's own sensitive-media gate always holds: the model only saw a blur;
 * - a post with more media than the request carried always holds, because an
 *   uninspected image may be the offending one;
 * - a missing/unfetchable image holds when the text is too short to judge
 *   (under 40 normalized characters), matching the panel's text-only caveat;
 * - text-heavy posts keep their text verdict, with an honest panel note.
 *
 * @param {import('./types.js').ContentInput | null} input
 * @param {import('./types.js').DecisionResult | null} result
 * @param {string} backend - the user's selected backend id
 * @returns {boolean}
 */
export function shouldHoldForUnreadMedia(input, result, backend) {
  if (backend !== 'google-decision') return false;
  if (!input?.hasMedia) return false;
  if (result?.mediaOff) return false;
  // X itself marked the media sensitive and exposed only a blurred preview.
  // The model judged a blur, so the verdict is not evidence: hold the post.
  if (input?.mediaGated) return true;
  if (result?.mediaRefused) return true;
  // The post exposes more media than the request carried (for example a quoted
  // tweet with its own photos). At least one image was never judged, so an
  // allow verdict is not evidence about the whole post.
  if (result?.mediaTruncated) return true;
  // A local-fallback result means the selected multimodal tier never got to
  // look at the image (quota, network, missing key). That is also unread.
  const fallback = Boolean(result?.backend) && result.backend !== 'google-decision';
  const unread = input.mediaMissing === true || result?.mediaDropped === true || fallback;
  if (!unread) return false;
  return normalizeText(input.text).length < 40;
}

/**
 * Short reason shown on the filtered card and in the score panel.
 * @param {import('./types.js').ContentInput | null} input
 * @param {import('./types.js').DecisionResult | null} result
 * @returns {string}
 */
export function unreadMediaReason(input, result) {
  if (input?.mediaGated) return 'X hid this media behind a warning';
  if (result?.mediaRefused) return 'sensitive image refused';
  if (result?.mediaDropped) return 'image could not be read';
  if (result?.mediaTruncated) return 'only some images read';
  if (result?.backend && result.backend !== 'google-decision') return 'image not analyzed';
  return 'image not loaded';
}
