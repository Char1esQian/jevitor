/**
 * Unit tests for X's automatic "Not interested" automation (no browser).
 *
 * The DOM part is exercised with small fakes: they prove the failure reasons
 * and the label match, not X's real markup. Live behavior is checked manually
 * on x.com, because X A/B-tests its menu.
 *
 * Usage: npm run test:xfb
 */
import {
  pickAutoTarget,
  isNotInterestedLabel,
  RateLimiter,
  sendNotInterested,
} from '../src/content/x-feedback.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

/* ------------------------------------------------------------------ */
/* pickAutoTarget                                                      */
/* ------------------------------------------------------------------ */

const settings = { enabled: true, xFeedback: { auto: true, minScore: 0.9 } };
const verdict = (p, extra = {}) => ({
  filtered: true,
  triggered: [{ categoryId: 'thirst', name: 'thirst trap', probability: p }],
  preservedBy: null,
  top: { categoryId: 'thirst', name: 'thirst trap', probability: p },
  ...extra,
});

check('below the minimum is ignored', pickAutoTarget(verdict(0.89), settings) === null);
check('exactly at the minimum fires', pickAutoTarget(verdict(0.9), settings)?.probability === 0.9);
check('above the minimum fires', pickAutoTarget(verdict(0.97), settings)?.categoryId === 'thirst');
check('auto off stops it',
  pickAutoTarget(verdict(0.99), { ...settings, xFeedback: { auto: false, minScore: 0.9 } }) === null);
check('omitted auto does not fire',
  pickAutoTarget(verdict(0.99), { enabled: true, xFeedback: { minScore: 0.9 } }) === null);
check('missing xFeedback does not fire',
  pickAutoTarget(verdict(0.99), { enabled: true }) === null);
check('filtering off stops it',
  pickAutoTarget(verdict(0.99), { ...settings, enabled: false }) === null);
check('an allowed post never fires',
  pickAutoTarget({ filtered: false, triggered: [], preservedBy: null, top: null }, settings) === null);
check('a preserve veto never fires',
  pickAutoTarget(verdict(0.99, { preservedBy: { name: 'useful' } }), settings) === null);
check('no triggered category never fires',
  pickAutoTarget({ filtered: true, triggered: [], preservedBy: null, top: null }, settings) === null);
check('local feedback blocks do not notify X',
  pickAutoTarget({
    filtered: true,
    triggered: [{ categoryId: 'feedback', name: 'blocked by your feedback', probability: 1 }],
    preservedBy: null,
    top: null,
  }, settings) === null);
check('media safety holds do not notify X',
  pickAutoTarget({
    filtered: true,
    triggered: [{ categoryId: 'media-guard', name: 'image not loaded', probability: 1 }],
    preservedBy: null,
    top: null,
  }, settings) === null);
check('a custom higher minimum is respected',
  pickAutoTarget(verdict(0.94), { ...settings, xFeedback: { auto: true, minScore: 0.95 } }) === null);
check('a custom higher minimum still fires above it',
  pickAutoTarget(verdict(0.96), { ...settings, xFeedback: { auto: true, minScore: 0.95 } })?.probability === 0.96);
check('garbage minimum falls back to 0.9',
  pickAutoTarget(verdict(0.9), { ...settings, xFeedback: { auto: true, minScore: 'nope' } })?.probability === 0.9);
check('minimum clamps to 1',
  pickAutoTarget(verdict(0.99), { ...settings, xFeedback: { auto: true, minScore: 4 } }) === null);
check('missing settings never throws', pickAutoTarget(verdict(0.99), null) === null);

/* ------------------------------------------------------------------ */
/* Label recognition                                                   */
/* ------------------------------------------------------------------ */

check('English label', isNotInterestedLabel('Not interested in this post'));
check('English label, case-insensitive', isNotInterestedLabel('not interested'));
check('English label with menu whitespace', isNotInterestedLabel('  Not\n interested  '));
check('Simplified Chinese label', isNotInterestedLabel('不感兴趣'));
check('Traditional Chinese label', isNotInterestedLabel('不感興趣'));
check('Chinese label with surrounding text', isNotInterestedLabel('不感兴趣\n对此帖子不感兴趣'));

check('rejects Unfollow', !isNotInterestedLabel('Unfollow @someone'));
check('rejects Mute', !isNotInterestedLabel('Mute this conversation'));
check('rejects Block', !isNotInterestedLabel('Block @someone'));
check('rejects Report', !isNotInterestedLabel('Report post'));
check('rejects a bare mention', !isNotInterestedLabel('Not interested @someone'));
check('rejects topic feedback', !isNotInterestedLabel('Show fewer posts like this'));
check('rejects unrelated copy', !isNotInterestedLabel('Copy link to post'));
check('rejects empty text', !isNotInterestedLabel('   '));
check('rejects null', !isNotInterestedLabel(null));

/* ------------------------------------------------------------------ */
/* RateLimiter                                                         */
/* ------------------------------------------------------------------ */

let t = 0;
const clock = () => t;
const limiter = new RateLimiter({ maxPerMinute: 8, authorCooldownMs: 5 * 60 * 1000, now: clock });
const allowedAuthors = [];
for (let i = 0; i < 8; i++) {
  if (limiter.allow(`@author${i}`)) allowedAuthors.push(i);
}
check('eight actions in one minute are allowed', allowedAuthors.length === 8);
check('the ninth action in one minute is refused', limiter.allow('@author9') === false);
check('recentCount reports the window', limiter.recentCount === 8);

t = 60_000;
check('a new minute refills the bucket', limiter.allow('@author9') === true);

t = 0;
const perAuthor = new RateLimiter({ authorCooldownMs: 5 * 60 * 1000, now: clock });
check('first action for an author', perAuthor.allow('@bob') === true);
check('same author inside the cooldown is refused', perAuthor.allow('@bob') === false);
check('a different author is unaffected', perAuthor.allow('@alice') === true);
t = 5 * 60 * 1000;
check('same author after the cooldown is allowed', perAuthor.allow('@bob') === true);

t = 0;
const unknown = new RateLimiter({ authorCooldownMs: 5 * 60 * 1000, now: clock });
check('unknown author is not permanently blocked (1/2)', unknown.allow('@unknown') === true);
check('unknown author is not permanently blocked (2/2)', unknown.allow('') === true);

/* ------------------------------------------------------------------ */
/* DOM failure reasons (fakes)                                         */
/* ------------------------------------------------------------------ */

const emptyDoc = {
  querySelector: () => null,
  querySelectorAll: () => [],
  activeElement: null,
  body: null,
};
const fakeArticle = (doc, caret) => ({
  isConnected: true,
  ownerDocument: doc,
  querySelector: (sel) => (sel.includes('caret') || sel.includes('aria-haspopup') ? caret : null),
});

const detached = await sendNotInterested(null);
check('detached article is refused', detached.reason === 'detached');

const noCaret = await sendNotInterested(fakeArticle(emptyDoc, null), { menuTimeoutMs: 20 });
check('missing menu button is reported', noCaret.reason === 'no-menu-button');

const caret = { click() {} };
const alreadyOpen = await sendNotInterested(fakeArticle({
  ...emptyDoc,
  querySelectorAll: () => [{ hidden: false, getClientRects: () => [{}] }],
}, caret));
check('an already-open menu is not fought', alreadyOpen.reason === 'menu-already-open');

const noMenu = await sendNotInterested(fakeArticle(emptyDoc, caret), { menuTimeoutMs: 20 });
check('a menu that never opens is reported', noMenu.reason === 'no-menu');

// A menu appears only after the caret is clicked, like the real page.
function menuFixture(menuFactory) {
  let menu = null;
  const doc = {
    querySelector: () => null,
    querySelectorAll: () => (menu ? [menu] : []),
    activeElement: null,
    body: null,
  };
  const caret = { click() { menu = menuFactory(); } };
  return { doc, caret };
}

const noItemFx = menuFixture(() => ({
  hidden: false,
  isConnected: true,
  getClientRects: () => [{}],
  querySelectorAll: () => [],
  textContent: '',
}));
const noItem = await sendNotInterested(fakeArticle(noItemFx.doc, noItemFx.caret), { menuTimeoutMs: 20 });
check('a menu without the item is reported', noItem.reason === 'no-item');

let clicked = false;
let itemMenu = null;
let item = null;
const successFx = menuFixture(() => {
  item = {
    textContent: 'Not interested in this post',
    click() {
      clicked = true;
      itemMenu.isConnected = false; // X closes the menu after the click.
    },
  };
  itemMenu = {
    hidden: false,
    isConnected: true,
    getClientRects: () => [{}],
    querySelectorAll: (sel) => (sel === '[role="menuitem"]' ? [item] : []),
    textContent: 'Not interested in this post',
  };
  return itemMenu;
});
const success = await sendNotInterested(fakeArticle(successFx.doc, successFx.caret), { menuTimeoutMs: 20 });
check('recognised item is clicked', success.ok === true && clicked);
check('success returns the label', success.label === 'Not interested in this post');

const denied = await sendNotInterested(fakeArticle(emptyDoc, caret), {
  isAllowed: () => false,
});
check('the kill switch is honored', denied.reason === 'not-allowed');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
