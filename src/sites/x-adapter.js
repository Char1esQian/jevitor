/**
 * X/Twitter adapter: detect timeline, observe tweet articles, extract text,
 * apply the Jevitor overlay. Knows nothing about models.
 */

import { hashText, normalizeText, ItemState } from '../core/types.js';

const TWEET_SELECTOR = 'article[data-testid="tweet"]';
const TEXT_SELECTOR = 'div[data-testid="tweetText"]';
const HANDLE_RE = /\/([^/]+)\/status\/(\d+)/;

const MEDIA_HOST = 'pbs.twimg.com';
/** pbs paths that are UI chrome, not post content. */
const NON_POST_MEDIA_RE = /^\/(?:profile_images|profile_banners|emoji|hashflags)\//i;
// X's sensitive-media gate. English and Simplified/Traditional Chinese UI.
// Matching is limited to the media wrapper, never the caption.
const SENSITIVE_GATE_RE = /sensitive content|content warning|potentially sensitive|敏感内容|敏感媒體|敏感媒体/i;

/** Replies are unfiltered in a conversation, but remain eligible in feeds. */
export function shouldFilterXPost(pathname, postUrl) {
  const openedId = String(pathname || '').match(/\/status\/(\d+)(?:\/|$)/)?.[1];
  if (!openedId) return true;
  const postId = String(postUrl || '').match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1];
  return postId === openedId;
}

/**
 * Normalise a URL taken from src / srcset / CSS.
 * - decodes the HTML entities X writes into style attributes;
 * - unwraps `url("…")`;
 * - makes protocol-relative URLs absolute.
 * @param {unknown} raw
 * @returns {string}
 */
export function cleanMediaUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x27;/gi, "'");
  const wrapped = s.match(/^url\(\s*(['"]?)(.*?)\1\s*\)$/i);
  if (wrapped) s = wrapped[2].trim();
  if (s.startsWith('//')) s = `https:${s}`;
  return s;
}

/**
 * URLs in a `srcset` value. X uses this for responsive renditions and
 * sometimes leaves `src` as a tiny placeholder.
 * @param {unknown} srcset
 * @returns {string[]}
 */
export function parseSrcset(srcset) {
  const out = [];
  for (const part of String(srcset || '').split(',')) {
    const url = part.trim().split(/\s+/)[0];
    if (url) out.push(url);
  }
  return out;
}

/**
 * All `url(…)` values in a CSS declaration.
 * @param {unknown} style
 * @returns {string[]}
 */
export function cssUrls(style) {
  const out = [];
  const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  const s = String(style || '');
  let m;
  while ((m = re.exec(s))) {
    const url = cleanMediaUrl(m[2]);
    if (url) out.push(url);
  }
  return out;
}

/**
 * Identity of a CDN asset, ignoring rendition parameters (`name`, `format`).
 * The same photo is offered at 1x/2x and as AVIF/JPEG; those must count as
 * one image, or a two-image cap sends the same photo twice.
 * @param {unknown} raw
 * @returns {string}
 */
export function mediaIdentity(raw) {
  const s = cleanMediaUrl(raw);
  try {
    const u = new URL(s);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return s;
  }
}

/**
 * True for a public X post image/video thumbnail. Rejects avatars, emoji and
 * other UI art, so a profile picture can never be mistaken for post content.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isPostMediaUrl(raw) {
  const s = cleanMediaUrl(raw);
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (u.hostname !== MEDIA_HOST) return false;
    if (!u.pathname || u.pathname === '/') return false;
    return !NON_POST_MEDIA_RE.test(u.pathname);
  } catch {
    return false;
  }
}

export class XAdapter {
  constructor() {
    this.site = 'x';
    /** @type {MutationObserver|null} */
    this._observer = null;
    /** @type {Set<Element>} */
    this._seen = new Set();
  }

  detectFeed() {
    return /(^|\.)(x|twitter)\.com$/.test(location.hostname) && !!document.querySelector(TWEET_SELECTOR);
  }

  shouldFilter(article, pathname = location.pathname) {
    // Prefer the post's timestamp permalink over links to a quoted status.
    const link = article.querySelector('time')?.closest('a[href*="/status/"]')
      || article.querySelector('a[href*="/status/"]');
    return shouldFilterXPost(pathname, link?.getAttribute('href'));
  }

  /**
   * Observe timeline containers; invoke cb once per new tweet article.
   * Only scans addedNodes (never whole-DOM traversals on scroll).
   * @param {(item: { key: string, el: Element, input: import('../core/types.js').ContentInput }) => void} cb
   * @returns {() => void} disconnect fn
   */
  observeItems(cb) {
    const emit = (article) => {
      if (!(article instanceof Element)) return;
      if (article.dataset.jevitorState) return;
      if (this._seen.has(article)) return;
      this._seen.add(article);
      article.dataset.jevitorState = ItemState.UNSEEN;
      if (this.shouldFilter(article)) article.classList.add('jevitor-pending');
      const input = this.extractContent(article);
      if (!input.text && !input.hasMedia) {
        article.classList.remove('jevitor-pending');
        return;
      }
      cb({ key: input.id, el: article, input });
      // Bound the WeakSet-like growth: forget nodes removed from DOM.
      if (this._seen.size > 3000) this._seen.clear();
    };

    const scan = (root) => {
      if (root instanceof Element && root.matches && root.matches(TWEET_SELECTOR)) emit(root);
      if (root instanceof Element && root.querySelectorAll) {
        // :scope guard keeps this to the added subtree, not the document.
        for (const a of root.querySelectorAll(TWEET_SELECTOR)) emit(a);
      }
    };

    // Existing timeline items on load / SPA navigation.
    for (const a of document.querySelectorAll(TWEET_SELECTOR)) emit(a);

    this._observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof Element) scan(node);
        }
      }
    });
    this._observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      this._observer?.disconnect();
      this._observer = null;
    };
  }

  /**
   * @param {Element} article
   * @returns {import('../core/types.js').ContentInput}
   */
  extractContent(article) {
    const textEl = article.querySelector(TEXT_SELECTOR);
    const text = textEl ? textEl.innerText.trim() : '';
    const statusLink = article.querySelector('time')?.closest('a[href*="/status/"]')
      || article.querySelector('a[href*="/status/"]');
    const href = statusLink ? statusLink.getAttribute('href') : '';
    const m = href ? href.match(HANDLE_RE) : null;
    const url = href ? new URL(href, location.origin).href : undefined;
    const author = m ? `@${m[1]}` : this._fallbackAuthor(article);
    const timeEl = article.querySelector('time');
    const timestamp = timeEl?.getAttribute('datetime')
      ? Date.parse(timeEl.getAttribute('datetime'))
      : undefined;

    // Read every plausible media rendition. A photo container that has not
    // painted yet still counts as media, so the caller can wait for its URL
    // instead of waving a caption-less post through.
    const mediaUrls = this._mediaUrls(article);
    const hasVideo = !!article.querySelector('div[data-testid="videoPlayer"], div[data-testid="videoComponent"], video');
    const hasPhotoContainer = !!article.querySelector(
      'div[data-testid="tweetPhoto"], div[data-testid="videoPlayer"], a[href*="/photo/"]'
    );
    const hasMedia = hasVideo || hasPhotoContainer || mediaUrls.length > 0;
    const mediaKind = hasVideo ? 'video' : hasMedia ? 'image' : 'none';
    // X can blur media behind its own "may contain sensitive content" gate.
    // The URL we get then points at the blurred preview, which is not evidence
    // about the actual content.
    const mediaGated = hasMedia && this._isMediaGated(article);
    const id = m ? `x:${m[1]}:${m[2]}` : `x:hash:${hashText(`${author}::${normalizeText(text)}`)}`;

    return { id, site: 'x', text, author, hasMedia, mediaKind, mediaUrls, mediaGated, url, timestamp };
  }

  /**
   * Did X hide this post's media behind a sensitive-content warning? Two
   * signals: the gate's own copy (English or Chinese) inside the media wrapper,
   * or a CSS blur that X applied to the photo/video preview.
   * @param {Element} article
   * @returns {boolean}
   */
  _isMediaGated(article) {
    const holders = article.querySelectorAll(
      '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], video'
    );
    let seen = 0;
    for (const holder of holders) {
      if (++seen > 4) break;
      const scope = holder.parentElement || holder;
      const label = `${holder.getAttribute('aria-label') || ''} ${scope.getAttribute('aria-label') || ''}`;
      if (SENSITIVE_GATE_RE.test(label)) return true;
      // Bounded: the gate copy lives beside the preview, not in the caption.
      const copy = String(scope.innerText || '').slice(0, 300);
      if (SENSITIVE_GATE_RE.test(copy)) return true;
      try {
        if (typeof getComputedStyle !== 'function') continue;
        const targets = [holder, holder.parentElement, holder.querySelector('img')];
        for (const el of targets) {
          if (!el) continue;
          const filter = getComputedStyle(el).filter || '';
          if (/blur\(/i.test(filter)) return true;
        }
      } catch { /* detached node or no layout */ }
    }
    return false;
  }

  /**
   * Public CDN URLs for attached photos, card images, and video thumbnails.
   * Multimodal backends pass these to the provider, which fetches them.
   *
   * Sources, in preference order:
   *  1. `img` src / currentSrc / srcset (normal and picture elements);
   *  2. CSS background images (X renders some sensitive-media wraps this way);
   *  3. `video` poster frames (never the mp4).
   *
   * Avatars and emoji are rejected by `isPostMediaUrl`; the cap is eight so
   * the backend can see a full four-photo carousel and still know that X
   * exposed more media than it sent.
   * @param {Element} article
   * @returns {string[]}
   */
  _mediaUrls(article) {
    const urls = [];
    const identities = new Set();
    const push = (raw) => {
      const s = cleanMediaUrl(raw);
      if (!isPostMediaUrl(s)) return;
      const id = mediaIdentity(s);
      if (!id || identities.has(id)) return;
      identities.add(id);
      urls.push(s);
    };

    for (const img of article.querySelectorAll('img')) {
      push(img.currentSrc);
      push(img.getAttribute('src'));
      push(img.getAttribute('data-src'));
      for (const u of parseSrcset(img.getAttribute('srcset'))) push(u);
    }
    for (const source of article.querySelectorAll('source[srcset]')) {
      for (const u of parseSrcset(source.getAttribute('srcset'))) push(u);
    }
    for (const video of article.querySelectorAll('video')) {
      push(video.getAttribute('poster'));
      push(video.poster);
    }

    // Sensitive-media wraps and some lazy images use a background image rather
    // than an <img>. Inline style is cheap; computed style catches class-based
    // backgrounds on the photo container and its immediate children.
    const bgEls = article.querySelectorAll(
      '[style*="pbs.twimg.com"], [style*="background-image"], [data-testid="tweetPhoto"], [data-testid="tweetPhoto"] *'
    );
    for (const el of bgEls) {
      for (const u of cssUrls(el.getAttribute('style'))) push(u);
      try {
        if (typeof getComputedStyle === 'function') {
          for (const u of cssUrls(getComputedStyle(el).backgroundImage)) push(u);
        }
      } catch { /* detached node or no layout */ }
    }

    return urls.slice(0, 8);
  }

  /**
   * Obscure the post in place; CSS compacts it until the user reveals it.
   * @param {Element} article
   * @param {import('../core/types.js').DecisionResult} result
   * @param {import('../core/types.js').FilterVerdict} verdict
   */
  applyFilter(article, result, verdict) {
    article.dataset.jevitorState = ItemState.FILTERED;
    article.classList.remove('jevitor-pending', 'jevitor-media-pending');
    article.classList.add('jevitor-filtered');
    article.dataset.jevitorCover = article.querySelector(':scope > .jevitor-overlay')?.dataset?.jevitorCover
      || article.dataset.jevitorCover || 'blocked';
    const top = verdict.triggered[0] || verdict.top;
    const pct = top ? Math.round(top.probability * 100) : 0;
    const reason = top ? `${titleCase(top.name)} · ${pct}%` : 'Filtered';
    const extra =
      verdict.triggered.length > 1 ? ` +${verdict.triggered.length - 1} more` : '';
    article.dataset.jevitorReason = `${reason}${extra}`;
  }

  /** Remove any Jevitor state (post allowed or exception). */
  clearFilter(article) {
    delete article.dataset.jevitorState;
    delete article.dataset.jevitorReason;
    delete article.dataset.jevitorCover;
    article.classList.remove('jevitor-pending', 'jevitor-media-pending', 'jevitor-filtered');
  }

  _fallbackAuthor(article) {
    const userLink = article.querySelector('a[href^="/"][role="link"] span');
    const t = userLink ? userLink.textContent.trim() : '';
    return t ? `@${t.replace(/^@/, '')}` : '@unknown';
  }
}

function titleCase(s) {
  return String(s || '')
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}
