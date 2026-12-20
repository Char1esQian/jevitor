/**
 * X's own "Not interested" action, driven from Jevitor's filtered card.
 *
 * X treats an explicit "Not interested in this post" as a strong negative
 * ranking signal. Scroll-past is weak: the post is still an impression. So for
 * posts that a block category scores very highly, Jevitor opens the post's own
 * "…" menu and clicks X's real item. It is the same click you would make.
 *
 * Deliberate limits (automation is a gray area in X's terms):
 *  - only recommended by the caller on the For You timeline;
 *  - one action at a time, randomized delay, 8 per minute;
 *  - one per author per 5 minutes;
 *  - localised labels only; if the label is not recognised, nothing is clicked
 *    and the caller gets a reason code.
 *
 * Pure helpers (`pickAutoTarget`, `isNotInterestedLabel`, `RateLimiter`) have no
 * DOM access, so `scripts/test-x-feedback.mjs` runs them in Node.
 */

import { findPostMoreButton } from '../sites/x-dom.js';

const MENU_TIMEOUT_MS = 1400;
const MENU_POLL_MS = 60;
const CLICK_SETTLE_MS = 120;

const DEFAULT_MIN_SCORE = 0.9;
const DEFAULT_MAX_PER_MINUTE = 8;
const DEFAULT_AUTHOR_COOLDOWN_MS = 5 * 60 * 1000;
const WINDOW_MS = 60 * 1000;

/**
 * Should this filtered post trigger an automatic "Not interested"?
 *
 * The verdict must be a real block (not a preserve veto), the strongest
 * triggered category must be at/above the user's minimum score, and the
 * synthetic local-feedback block is ignored because it has no model score.
 *
 * @param {{ filtered?: boolean, triggered?: any[], preservedBy?: any }} verdict
 * @param {{ enabled?: boolean, xFeedback?: { auto?: boolean, minScore?: number } }} settings
 * @returns {{ categoryId?: string, name?: string, probability: number } | null}
 */
export function pickAutoTarget(verdict, settings) {
  if (!settings || settings.enabled === false) return null;
  const cfg = settings.xFeedback || {};
  // Opt-in only. A missing flag must not click X's menu.
  if (cfg.auto !== true) return null;
  if (!verdict || verdict.filtered !== true) return null;
  if (verdict.preservedBy) return null;

  const top = Array.isArray(verdict.triggered) ? verdict.triggered[0] : null;
  if (!top) return null;
  // Local feedback blocks are synthetic (probability 1) and carry no model
  // judgment; they are not a reason to notify X.
  if (top.categoryId === 'feedback') return null;
  // Media-guard blocks mean the image was not inspectable, not that the model
  // judged it. Never automate X feedback on a guess.
  if (top.categoryId === 'media-guard') return null;

  const p = Number(top.probability);
  if (!Number.isFinite(p)) return null;
  const min = minScoreOf(cfg.minScore, DEFAULT_MIN_SCORE);
  if (p < min) return null;
  return top;
}

/**
 * Accept only the per-post negative-feedback item.
 * Rejects stronger, irreversible actions (mute/block/report) and anything
 * that targets an account ("@name").
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isNotInterestedLabel(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  // English menu: "Not interested in this post"
  // Chinese menu: "不感兴趣" / "不感興趣"
  const wanted = /not interested/i.test(s) || /不感[兴興]趣/.test(s);
  if (!wanted) return false;
  if (/unfollow|mute|block|report|@/i.test(s)) return false;
  return true;
}

/**
 * Token bucket for automation: N actions per rolling minute, plus a cooldown
 * per author so one account cannot be hit repeatedly in a row.
 *
 * `allow()` both checks and records, so callers cannot forget to reserve.
 */
export class RateLimiter {
  /**
   * @param {{ maxPerMinute?: number, authorCooldownMs?: number, now?: () => number }} [opts]
   */
  constructor(opts = {}) {
    this.maxPerMinute = Math.max(1, Number(opts.maxPerMinute) || DEFAULT_MAX_PER_MINUTE);
    this.authorCooldownMs = Math.max(
      0,
      Number.isFinite(Number(opts.authorCooldownMs))
        ? Number(opts.authorCooldownMs)
        : DEFAULT_AUTHOR_COOLDOWN_MS,
    );
    this.now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    /** @type {number[]} action timestamps inside the rolling window */
    this.hits = [];
    /** @type {Map<string, number>} author -> last action time */
    this.authors = new Map();
  }

  /**
   * @param {string} [author]
   * @returns {boolean} true when the action may run; records it when true.
   */
  allow(author) {
    const t = this.now();
    this.hits = this.hits.filter((at) => t - at < WINDOW_MS);
    if (this.hits.length >= this.maxPerMinute) return false;

    const key = authorKey(author);
    if (key) {
      const last = this.authors.get(key);
      if (last !== undefined && t - last < this.authorCooldownMs) return false;
    }

    this.hits.push(t);
    if (key) {
      this.authors.set(key, t);
      if (this.authors.size > 500) this._pruneAuthors(t);
    }
    return true;
  }

  /** Actions recorded inside the current rolling minute. */
  get recentCount() {
    const t = this.now();
    this.hits = this.hits.filter((at) => t - at < WINDOW_MS);
    return this.hits.length;
  }

  _pruneAuthors(t) {
    for (const [key, at] of this.authors) {
      if (t - at >= this.authorCooldownMs) this.authors.delete(key);
    }
  }
}

/**
 * Open the post's own menu and click "Not interested".
 *
 * @param {Element} article
 * @param {{
 *   delayMs?: number,
 *   menuTimeoutMs?: number,
 *   isAllowed?: () => boolean,
 * }} [opts]
 * @returns {Promise<{ ok: boolean, reason: string, label?: string, error?: string }>}
 */
export async function sendNotInterested(article, opts = {}) {
  const delayMs = Math.max(0, Number(opts.delayMs) || 0);
  const timeoutMs = Math.max(0, Number(opts.menuTimeoutMs) || MENU_TIMEOUT_MS);

  try {
    if (!article || !isConnected(article)) return { ok: false, reason: 'detached' };

    const doc = article.ownerDocument;
    if (!doc) return { ok: false, reason: 'no-document' };
    if (!allowed(opts)) return { ok: false, reason: 'not-allowed' };

    if (delayMs) await sleep(delayMs);
    if (!isConnected(article)) return { ok: false, reason: 'detached' };
    if (!allowed(opts)) return { ok: false, reason: 'not-allowed' };

    // A human may already have a menu open; do not fight it.
    if (hasOpenMenu(doc)) return { ok: false, reason: 'menu-already-open' };

    // X often inserts the article before its action bar renders. Wait for the
    // caret instead of declaring a broken menu on the first frame.
    const caret = await waitFor(() => findCaret(article), timeoutMs, MENU_POLL_MS);
    if (!caret) return { ok: false, reason: 'no-menu-button' };

    caret.click();

    const found = await waitFor(
      () => {
        if (!allowed(opts)) return { denied: true };
        return findMenuWithItem(doc);
      },
      timeoutMs,
      MENU_POLL_MS,
    );
    if (found?.denied) return { ok: false, reason: 'not-allowed' };
    if (!found?.menu) return { ok: false, reason: 'no-menu' };
    if (!found.item) {
      closeMenu(doc);
      return { ok: false, reason: 'no-item' };
    }

    const label = String(found.item.textContent || '').replace(/\s+/g, ' ').trim();
    found.item.click();
    await sleep(CLICK_SETTLE_MS);
    // X usually closes the menu itself; if it did not, dismiss it so the next
    // post is not blocked by a stale overlay.
    if (isConnected(found.menu)) closeMenu(doc);

    return { ok: true, reason: 'ok', label };
  } catch (err) {
    return { ok: false, reason: 'error', error: String(err?.message || err) };
  }
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                        */
/* ------------------------------------------------------------------ */

function findCaret(article) {
  const more = findPostMoreButton(article);
  if (more) return more;
  const all = typeof article.querySelectorAll === 'function'
    ? [...article.querySelectorAll('button[data-testid="caret"], [data-testid="caret"]')]
    : [];
  // A post can embed a quoted post; its caret belongs to the inner article.
  // Prefer carets whose nearest tweet article is THIS article, and take the
  // last one (the outer action bar comes after quoted content).
  const own = all.filter((el) => {
    try {
      const owner = el.closest?.('article[data-testid="tweet"]');
      return !owner || owner === article;
    } catch {
      return true;
    }
  });
  if (own.length) return own[own.length - 1];
  if (all.length) return all[all.length - 1];
  return article.querySelector('[aria-haspopup="menu"][role="button"]') || null;
}

/**
 * Find an open menu that contains a recognised "Not interested" item.
 * Returns `{ menu, item }`; `item` may be null when the open menu is a
 * different menu (for example the Grok menu).
 */
function findMenuWithItem(doc) {
  let fallback = null;
  for (const menu of doc.querySelectorAll('[role="menu"]')) {
    if (!isVisible(menu)) continue;
    const item = findMenuItem(menu);
    if (item) return { menu, item };
    if (!fallback) fallback = { menu, item: null };
  }
  return fallback;
}

function findMenuItem(menu) {
  let items = [...menu.querySelectorAll('[role="menuitem"]')];
  if (items.length === 0) {
    // Rebuilt-client menus keep the item role on XDS nodes; Dropdown is classic.
    items = [...menu.querySelectorAll('[data-slot="xds-menu-item"], [role="menu"] [role="menuitem"]')];
  }
  if (items.length === 0) {
    // Defensive fallback for menu variants that drop the ARIA role.
    items = [...menu.querySelectorAll('[data-testid="Dropdown"] > div')];
  }
  for (const item of items) {
    const label = item.textContent || item.getAttribute?.('aria-label') || '';
    if (isNotInterestedLabel(label)) return item;
  }
  return null;
}

function closeMenu(doc) {
  try {
    const view = doc.defaultView;
    const target = doc.activeElement || doc.body;
    if (!view || !target || typeof view.KeyboardEvent !== 'function') return;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(new view.KeyboardEvent(type, {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }));
    }
    // Do not remove the node: X's React owns the portal, and removing it under
    // React can break the next menu. Escape is the documented way out.
  } catch { /* menu is best-effort */ }
}

function isConnected(el) {
  return Boolean(el && el.isConnected !== false);
}

function isVisible(el) {
  try {
    if (el.hidden) return false;
    if (typeof el.getClientRects === 'function') return el.getClientRects().length > 0;
    return true;
  } catch {
    return true;
  }
}

function hasOpenMenu(doc) {
  try {
    for (const menu of doc.querySelectorAll('[role="menu"]')) {
      if (isVisible(menu)) return true;
    }
  } catch { /* no document access */ }
  return false;
}

function allowed(opts) {
  return typeof opts.isAllowed === 'function' ? opts.isAllowed() !== false : true;
}

async function waitFor(fn, timeoutMs, intervalMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() >= end) return null;
    await sleep(intervalMs);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/* ------------------------------------------------------------------ */
/* Small pure helpers                                                 */
/* ------------------------------------------------------------------ */

function minScoreOf(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

function authorKey(author) {
  const s = String(author || '').trim().toLowerCase();
  if (!s || s === '@unknown' || s === 'unknown') return '';
  return s;
}
