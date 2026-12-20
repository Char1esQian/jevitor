/**
 * Shared X DOM lookups for the classic data-testid client and the rebuilt
 * XDS/Base UI client. Classic selectors always win; modern fallbacks run
 * only when those hooks are absent.
 */

export const CLASSIC_POST_SELECTOR = 'article[data-testid="tweet"]';
export const CLASSIC_TEXT_SELECTOR = 'div[data-testid="tweetText"]';
export const CLASSIC_CARET_SELECTOR = 'button[data-testid="caret"], [data-testid="caret"]';

const QUOTE_FRAME_SELECTOR = '[data-slot="embedded-tweet-frame"]';
const STATUS_HREF_RE = /\/status\/\d+/;
const HANDLE_HREF_RE = /^\/([A-Za-z0-9_]{1,15})\/?$/;
const MORE_LABEL_RE = /^(more|更多|更多选项|更多選項|更多选项菜单|更多選項選單)$/i;
const OTHER_MENU_LABEL_RE = /settings|setting|repost|share|设置|設定|转发|轉發|转帖|轉帖|分享/i;
const GROK_LABEL_RE = /grok|explain this post|解释这条|解釋這則|解釋這條|说明这条|說明這則/i;

/**
 * @param {ParentNode | Element | Document | null | undefined} root
 * @param {string} selector
 * @returns {Element[]}
 */
export function queryAll(root, selector) {
  try {
    return root?.querySelectorAll ? [...root.querySelectorAll(selector)] : [];
  } catch {
    return [];
  }
}

function tagName(el) {
  return String(el?.tagName || '').toUpperCase();
}

function attr(el, name) {
  try {
    return el?.getAttribute?.(name) || '';
  } catch {
    return '';
  }
}

function closest(el, selector) {
  try {
    return el?.closest?.(selector) || null;
  } catch {
    return null;
  }
}

function matches(el, selector) {
  try {
    return !!el?.matches?.(selector);
  } catch {
    return false;
  }
}

/** Visible text, preferring innerText when the environment provides it. */
export function nodeText(el) {
  if (!el) return '';
  const raw = typeof el.innerText === 'string' && el.innerText.trim()
    ? el.innerText
    : (el.textContent || '');
  return String(raw).replace(/\s+/g, ' ').trim();
}

export function isClassicPost(el) {
  return tagName(el) === 'ARTICLE' && (matches(el, CLASSIC_POST_SELECTOR) || attr(el, 'data-testid') === 'tweet');
}

/**
 * Nested quote cards are articles inside another article. Timeline posts are
 * the outermost article in their row.
 * @param {Element} el
 */
export function isNestedArticle(el) {
  const parent = el?.parentElement;
  return !!(parent && closest(parent, 'article'));
}

/**
 * True when `node` belongs to `article` rather than a nested quote article.
 * @param {Element} article
 * @param {Element} node
 */
export function ownsNode(article, node) {
  if (!article || !node) return false;
  if (node === article) return true;
  const classicOwner = closest(node, CLASSIC_POST_SELECTOR);
  if (classicOwner) return classicOwner === article;
  const articleOwner = closest(node, 'article');
  if (articleOwner) return articleOwner === article;
  const frame = closest(node, QUOTE_FRAME_SELECTOR);
  if (frame && article.contains?.(frame) && frame !== article) return false;
  return article.contains?.(node) !== false;
}

function ownAll(article, selector) {
  return queryAll(article, selector).filter((el) => ownsNode(article, el));
}

function labelOf(el) {
  return `${attr(el, 'aria-label')} ${attr(el, 'title')}`.replace(/\s+/g, ' ').trim();
}

function looksLikeModernPost(article) {
  if (postStatusHref(article)) return true;
  if (ownAll(article, '[lang]').length) return true;
  if (ownAll(article, 'div[dir="auto"]').length) return true;
  if (findPostMoreButton(article)) return true;
  if (ownAll(article, 'a[href*="/photo/"], video, [data-engagement-action="media"]').length) return true;
  return false;
}

/**
 * Classic tweets keep matching even when nested (quote cards). Modern posts
 * are top-level timeline articles that look like posts.
 * @param {Element} el
 */
export function isXPost(el) {
  if (tagName(el) !== 'ARTICLE') return false;
  if (isClassicPost(el)) return true;
  if (isNestedArticle(el)) return false;
  if (closest(el, QUOTE_FRAME_SELECTOR)) return false;
  return looksLikeModernPost(el);
}

/**
 * Timeline posts under `root`. Classic `article[data-testid="tweet"]` nodes
 * are always included; modern top-level articles are added when present.
 * @param {ParentNode | Element | Document} [root]
 * @returns {Element[]}
 */
export function queryXPosts(root = globalThis.document) {
  const out = [];
  const seen = new Set();
  const add = (el) => {
    if (!el || seen.has(el) || !isXPost(el)) return;
    seen.add(el);
    out.push(el);
  };

  if (tagName(root) === 'ARTICLE') add(root);
  for (const el of queryAll(root, CLASSIC_POST_SELECTOR)) add(el);
  for (const el of queryAll(root, 'article')) add(el);
  return out;
}

/**
 * Permalink for this post. Classic tweets still prefer the timestamp link.
 * Modern rows keep the permalink on the wrapping `[data-href]`.
 * @param {Element} article
 * @returns {string}
 */
export function postStatusHref(article) {
  if (!article) return '';

  // Classic lookup first, including fakes that only implement querySelector.
  const timeLink = article.querySelector?.('time')?.closest?.('a[href*="/status/"]');
  if (timeLink) {
    const href = attr(timeLink, 'href');
    if (href) return href;
  }
  if (isClassicPost(article) || typeof article.querySelectorAll !== 'function') {
    const link = article.querySelector?.('a[href*="/status/"]');
    const href = attr(link, 'href');
    if (href) return href;
  }

  for (const time of ownAll(article, 'time')) {
    const link = closest(time, 'a[href*="/status/"]');
    if (link && ownsNode(article, link)) {
      const href = attr(link, 'href');
      if (STATUS_HREF_RE.test(href)) return href;
    }
  }

  const wrapper = closest(article, '[data-href*="/status/"]');
  if (wrapper) {
    const href = attr(wrapper, 'data-href');
    if (STATUS_HREF_RE.test(href)) return href;
  }

  for (const link of ownAll(article, 'a[href*="/status/"]')) {
    const href = attr(link, 'href');
    if (!STATUS_HREF_RE.test(href)) continue;
    if (/\/(?:photo|video|analytics|quotes|retweets|likes)\b/.test(href)) continue;
    return href;
  }

  const parent = article.parentElement;
  if (parent) {
    for (const child of parent.children || []) {
      if (tagName(child) !== 'A') continue;
      const href = attr(child, 'href');
      if (STATUS_HREF_RE.test(href)) return href;
    }
  }
  return '';
}

function isUiChromeText(el) {
  if (closest(el, 'button, [role="button"], [role="menu"], [role="group"], .x-middot-group, a')) {
    // Body copy can contain links; keep a lang/dir node even when it wraps them.
    if (el.hasAttribute?.('lang') || attr(el, 'dir') === 'auto') {
      if (closest(el, 'button, [role="menu"], [role="group"], .x-middot-group')) return true;
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Post body text. Classic `tweetText` first, then this article's own `[lang]`
 * nodes, then `div[dir="auto"]` body blocks used by some rebuilt-client builds.
 * Nested quote articles and header chrome are ignored.
 * @param {Element} article
 * @returns {string}
 */
export function extractPostText(article) {
  if (!article) return '';

  const classic = ownAll(article, CLASSIC_TEXT_SELECTOR);
  if (classic.length) return nodeText(classic[0]);
  const anyClassic = queryAll(article, CLASSIC_TEXT_SELECTOR);
  if (anyClassic.length && isClassicPost(article)) return nodeText(anyClassic[0]);

  const langNodes = ownAll(article, '[lang]').filter((el) => !isUiChromeText(el));
  if (langNodes.length) {
    return langNodes.map(nodeText).filter(Boolean).join('\n');
  }

  const dirNodes = ownAll(article, 'div[dir="auto"]').filter((el) => {
    if (isUiChromeText(el)) return false;
    if (el.classList?.contains('whitespace-pre-wrap')) return true;
    return nodeText(el).length > 0;
  });
  const bodies = dirNodes.filter((el) => el.classList?.contains('whitespace-pre-wrap'));
  const chosen = bodies.length ? bodies : dirNodes;
  return chosen.map(nodeText).filter(Boolean).join('\n');
}

/**
 * Author handle from modern avatar / profile links when no status URL exists.
 * @param {Element} article
 * @returns {string}
 */
export function fallbackAuthorHandle(article) {
  const avatar = ownAll(article, '[data-post-avatar] a[href^="/"], [data-post-avatar] img[alt]')[0];
  if (avatar) {
    const href = attr(avatar, 'href');
    const fromHref = href.match(HANDLE_HREF_RE)?.[1];
    if (fromHref) return fromHref;
    const alt = attr(avatar, 'alt').replace(/^@/, '');
    if (alt) return alt;
    const img = avatar.querySelector?.('img[alt]');
    const imgAlt = attr(img, 'alt').replace(/^@/, '');
    if (imgAlt) return imgAlt;
  }

  const userLink = article.querySelector?.('a[href^="/"][role="link"] span');
  const classic = userLink ? String(userLink.textContent || '').trim() : '';
  if (classic) return classic.replace(/^@/, '');

  for (const link of ownAll(article, 'a[href^="/"]')) {
    const handle = attr(link, 'href').match(HANDLE_HREF_RE)?.[1];
    if (handle) return handle;
  }
  return '';
}

function isMoreControl(el) {
  const label = labelOf(el);
  if (OTHER_MENU_LABEL_RE.test(label) && !MORE_LABEL_RE.test(label)) return false;
  if (MORE_LABEL_RE.test(label)) return true;
  if (attr(el, 'data-testid') === 'caret') return true;
  if (
    attr(el, 'data-slot') === 'xds-menu-trigger'
    && !el.hasAttribute?.('data-engagement-action')
    && !closest(el, '[role="group"]')
    && (!label || MORE_LABEL_RE.test(label))
  ) {
    return true;
  }
  return false;
}

/**
 * The post header "…" / More control. Classic caret first; then the rebuilt
 * client's More button. Settings, Repost, and Share menus are ignored.
 * Nested quote carets are ignored.
 * @param {Element} article
 * @returns {Element | null}
 */
export function findPostMoreButton(article) {
  if (!article) return null;

  const classic = queryAll(article, CLASSIC_CARET_SELECTOR).filter((el) => ownsNode(article, el));
  if (classic.length) return classic[classic.length - 1];

  const candidates = [
    ...ownAll(article, 'button[aria-label], button[aria-haspopup="menu"], [data-slot="xds-menu-trigger"], [aria-haspopup="menu"]'),
  ];
  const own = candidates.filter((el) => isMoreControl(el));
  if (own.length) {
    // Header More sits above the action bar; take the first own match.
    return own[0];
  }

  // Last-resort classic fallback used by older fake fixtures.
  try {
    const legacy = article.querySelector?.('[aria-haspopup="menu"][role="button"]');
    if (legacy && ownsNode(article, legacy) && isMoreControl(legacy)) return legacy;
  } catch { /* ignore */ }
  return null;
}

/**
 * Grok affordance: classic "Grok" labels and the rebuilt "Explain this post".
 * @param {Element} article
 * @returns {Element | null}
 */
export function findGrokButton(article) {
  if (!article) return null;
  return ownAll(article, 'button, a, div[role="button"]').find((el) => GROK_LABEL_RE.test(labelOf(el))) || null;
}

/**
 * Media nodes whose pixels should be blurred while URLs hydrate, including
 * rebuilt-client photo links and CDN images.
 */
export const MEDIA_HOLDER_SELECTOR = [
  '[data-testid="tweetPhoto"]',
  '[data-testid="videoPlayer"]',
  '[data-testid="videoComponent"]',
  'video',
  'a[href*="/photo/"]',
  '[data-engagement-action="media"]',
  'img[src*="pbs.twimg.com/media"]',
  'img[src*="pbs.twimg.com/amplify_video"]',
  'img[src*="pbs.twimg.com/tweet_video"]',
  'img[src*="pbs.twimg.com/ext_tw_video"]',
  'img[srcset*="pbs.twimg.com/media"]',
].join(', ');

export function mediaHolders(article) {
  // Keep nested quote media visible to the classifier, matching classic
  // extraction which walked every image inside the outer article.
  return queryAll(article, MEDIA_HOLDER_SELECTOR);
}

export function hasVideoMedia(article) {
  return !!article?.querySelector?.('div[data-testid="videoPlayer"], div[data-testid="videoComponent"], video');
}

export function hasPhotoMedia(article) {
  if (!article?.querySelector) return false;
  if (article.querySelector('div[data-testid="tweetPhoto"], div[data-testid="videoPlayer"], a[href*="/photo/"], [data-engagement-action="media"]')) {
    return true;
  }
  return mediaHolders(article).some((el) => tagName(el) === 'IMG' || tagName(el) === 'A');
}
