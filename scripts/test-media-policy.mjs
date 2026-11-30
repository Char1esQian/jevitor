/**
 * Media policy tests: the fail-open regression that revealed caption-less
 * explicit photos. Pure, no browser, no network.
 *
 * Usage: npm run test:media-policy
 */

import {
  needsMediaWait,
  shouldHoldForUnreadMedia,
  unreadMediaReason,
} from '../src/core/media-policy.js';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && extra ? ` — ${extra}` : ''}`);
  if (cond) pass++;
  else fail++;
}

const pic = 'https://pbs.twimg.com/media/ABC?format=jpg';

/* needsMediaWait ------------------------------------------------------- */
check('a URL is ready immediately',
  !needsMediaWait({ hasMedia: true, mediaUrls: [pic] }));
check('a media post with no URL waits',
  needsMediaWait({ hasMedia: true, mediaUrls: [] }));
check('a text post never waits', !needsMediaWait({ hasMedia: false }));
check('missing input never waits', !needsMediaWait(null));

/* shouldHoldForUnreadMedia -------------------------------------------- */
const mediaOnly = { hasMedia: true, text: '🥵', mediaUrls: [] };
const shortMedia = { hasMedia: true, text: 'look 🥵', mediaUrls: [pic] };
const longMedia = {
  hasMedia: true,
  text: 'A long and detailed textual argument with more than forty characters in it',
  mediaUrls: [pic],
};

check('missing URL + media-only post is held',
  shouldHoldForUnreadMedia({ ...mediaOnly, mediaMissing: true }, null, 'google-decision'));
check('provider safety refusal is held even with no text',
  shouldHoldForUnreadMedia(mediaOnly, { mediaRefused: true }, 'google-decision'));
check('provider safety refusal is held even with long text',
  shouldHoldForUnreadMedia(longMedia, { mediaRefused: true }, 'google-decision'));
check('dropped image + short text is held',
  shouldHoldForUnreadMedia(shortMedia, { mediaDropped: true }, 'google-decision'));
check('dropped image + long text keeps the text verdict',
  !shouldHoldForUnreadMedia(longMedia, { mediaDropped: true }, 'google-decision'));
check('a missing URL with long text is not held',
  !shouldHoldForUnreadMedia({ ...longMedia, mediaUrls: [], mediaMissing: true }, null, 'google-decision'));
check('a local fallback while Google is selected holds short media',
  shouldHoldForUnreadMedia(shortMedia, { backend: 'local-heuristic', scores: [] }, 'google-decision'));
check('a local fallback does not hold long text',
  !shouldHoldForUnreadMedia(longMedia, { backend: 'local-heuristic', scores: [] }, 'google-decision'));
check('an analyzed image is never held',
  !shouldHoldForUnreadMedia(mediaOnly, { mediaAnalyzed: true, mediaImages: 1 }, 'google-decision'));
check('the user media opt-out is not a failure',
  !shouldHoldForUnreadMedia(mediaOnly, { mediaOff: true, mediaDropped: true }, 'google-decision'));
check('local tiers never media-hold',
  !shouldHoldForUnreadMedia({ ...mediaOnly, mediaMissing: true }, null, 'local-heuristic'));
check('text-only posts are never media-held',
  !shouldHoldForUnreadMedia({ hasMedia: false, text: 'x' }, { mediaDropped: true }, 'google-decision'));
check('an unread extra image holds even with long text',
  shouldHoldForUnreadMedia(longMedia, { mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 6, mediaTruncated: true }, 'google-decision'));
check('an unread extra image holds even with short text',
  shouldHoldForUnreadMedia(shortMedia, { mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 5, mediaTruncated: true }, 'google-decision'));
check('a fully read carousel is not held',
  !shouldHoldForUnreadMedia(mediaOnly, { mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 4, mediaTruncated: false }, 'google-decision'));
check('truncation does not hold on local tiers',
  !shouldHoldForUnreadMedia(longMedia, { mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 6, mediaTruncated: true }, 'local-heuristic'));
check('X\'s sensitive-media gate holds even with no result',
  shouldHoldForUnreadMedia({ ...mediaOnly, mediaGated: true }, null, 'google-decision'));
check('X\'s sensitive-media gate holds even with long text',
  shouldHoldForUnreadMedia({ ...longMedia, mediaGated: true }, { mediaAnalyzed: true, mediaImages: 1 }, 'google-decision'));
check('the media opt-out wins over the gate',
  !shouldHoldForUnreadMedia({ ...mediaOnly, mediaGated: true }, { mediaOff: true }, 'google-decision'));
check('the gate does not hold on local tiers',
  !shouldHoldForUnreadMedia({ ...mediaOnly, mediaGated: true }, null, 'local-heuristic'));

/* unreadMediaReason ---------------------------------------------------- */
check('refusal reason is explicit',
  unreadMediaReason(mediaOnly, { mediaRefused: true }) === 'sensitive image refused');
check('dropped reason is explicit',
  unreadMediaReason(shortMedia, { mediaDropped: true }) === 'image could not be read');
check('missing URL falls back to not loaded',
  unreadMediaReason({ ...mediaOnly, mediaMissing: true }, null) === 'image not loaded');
check('local fallback reason names the missing analysis',
  unreadMediaReason(shortMedia, { backend: 'local-heuristic' }) === 'image not analyzed');
check('truncated reason names the partial read',
  unreadMediaReason(longMedia, { mediaTruncated: true, mediaImages: 4, mediaDeclared: 6 }) === 'only some images read');
check('gate reason names X\'s warning',
  unreadMediaReason(mediaOnly, null) === 'image not loaded' &&
    unreadMediaReason({ ...mediaOnly, mediaGated: true }, null) === 'X hid this media behind a warning');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
