/**
 * Dual-layout X DOM tests: classic data-testid markup and the rebuilt
 * no-data-testid client. Uses jsdom so CI can run without a browser.
 *
 * Usage: npm run test:xdom
 */
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { XAdapter } from '../src/sites/x-adapter.js';
import {
  extractPostText,
  findGrokButton,
  findPostMoreButton,
  isXPost,
  queryXPosts,
} from '../src/sites/x-dom.js';
import { findAnchor } from '../src/content/post-badge.js';
import { sendNotInterested } from '../src/content/x-feedback.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`); }
};

function load(fixture) {
  const html = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'https://x.com/home' });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.location = window.location;
  globalThis.Element = window.Element;
  globalThis.MutationObserver = window.MutationObserver;
  globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  globalThis.Node = window.Node;
  return window;
}

{
  const window = load('x-classic-dom.html');
  const { document } = window;
  const adapter = new XAdapter();
  const posts = queryXPosts(document);
  const outer = document.getElementById('classic-post');
  const quote = document.getElementById('classic-quote');

  check('classic query still finds data-testid tweets', posts.includes(outer) && posts.includes(quote));
  check('classic adapter detectFeed sees tweets', adapter.detectFeed() === true);
  check('classic outer article is a post', isXPost(outer) === true);

  const input = adapter.extractContent(outer);
  check('classic text comes from tweetText', input.text === 'Classic timeline post about compilers.');
  check('classic author comes from the timestamp permalink', input.author === '@classic_author');
  check('classic id uses the status URL', input.id === 'x:classic_author:111');
  check('classic photo counts as media', input.hasMedia === true && input.mediaKind === 'image');
  check('classic media URL is extracted', input.mediaUrls.some((u) => u.includes('/media/CLASSIC1')));
  check('classic quote text stays on the nested article', extractPostText(quote) === 'Quoted classic text that must stay nested.');

  const more = findPostMoreButton(outer);
  check('classic caret is the outer More control', more?.getAttribute('data-testid') === 'caret' && outer.contains(more) && !quote.contains(more));
  const anchor = findAnchor(outer);
  check('classic badge anchors beside the caret', !!anchor && anchor.before === more.closest('button'));
}

{
  const window = load('x-modern-dom.html');
  const { document } = window;
  const adapter = new XAdapter();
  const posts = queryXPosts(document);
  const outer = document.getElementById('modern-post');
  const quote = document.getElementById('modern-quote');
  const video = document.getElementById('modern-video');
  const gated = document.getElementById('modern-gated');
  const junk = document.getElementById('not-a-post');

  check('modern fixture has no data-testid hooks', document.querySelectorAll('[data-testid]').length === 0);
  check('modern query finds top-level timeline articles', posts.includes(outer) && posts.includes(video) && posts.includes(gated));
  check('modern query skips nested quote articles', !posts.includes(quote) && isXPost(quote) === false);
  check('modern query skips non-post articles', !posts.includes(junk) && isXPost(junk) === false);
  check('modern adapter detectFeed sees rebuilt posts', adapter.detectFeed() === true);
  check('adapter.queryPosts matches the shared helper', adapter.queryPosts().length === posts.length);

  const input = adapter.extractContent(outer);
  check('modern text comes from the post lang node', input.text === 'Modern timeline post with its own caption.');
  check('modern text ignores nested quote copy', !input.text.includes('Quoted modern text'));
  check('modern author comes from the row permalink', input.author === '@modern_author');
  check('modern id uses the wrapper status URL', input.id === 'x:modern_author:222');
  check('modern photo link counts as media', input.hasMedia === true && input.mediaKind === 'image');
  check('modern media URL is extracted', input.mediaUrls.some((u) => u.includes('/media/MODERN1')));
  check('modern avatar is not treated as post media', !input.mediaUrls.some((u) => u.includes('profile_images')));

  const more = findPostMoreButton(outer);
  check('modern More button is the header caret', more?.getAttribute('aria-label') === 'More');
  check('modern More lookup ignores Settings/Repost/Share',
    !['Settings', '15 reposts. Repost', 'Share'].includes(more?.getAttribute('aria-label') || ''));
  check('nested quote More is not chosen for the outer post', more && !quote.contains(more));

  const grok = findGrokButton(outer);
  check('Explain this post is recognised as Grok', grok?.getAttribute('aria-label') === 'Explain this post');

  const anchor = findAnchor(outer);
  check('modern badge anchors beside the header More button', !!anchor && anchor.before === more);

  const videoMore = findPostMoreButton(video);
  check('Chinese 更多 is accepted as the More button', videoMore?.getAttribute('aria-label') === '更多');
  check('video Settings is not treated as More', videoMore?.getAttribute('aria-label') !== 'Settings');
  const videoInput = adapter.extractContent(video);
  check('modern video counts as video media', videoInput.hasMedia === true && videoInput.mediaKind === 'video');
  check('modern video poster is extracted', videoInput.mediaUrls.some((u) => u.includes('amplify_video_thumb/444')));
  check('modern Chinese caption is extracted', videoInput.text === '一条带视频的帖子。');

  const gatedInput = adapter.extractContent(gated);
  check('modern sensitive-media gate is detected', gatedInput.mediaGated === true);
}

{
  const window = load('x-modern-dom.html');
  const { document } = window;
  const article = document.getElementById('modern-post');
  const more = findPostMoreButton(article);
  const menu = document.getElementById('modern-menu');
  menu.hidden = true;
  more.addEventListener('click', () => { menu.hidden = false; });
  // jsdom reports empty client rects unless we stub visibility.
  menu.getClientRects = () => [{ width: 10, height: 10 }];
  menu.hidden = false;
  const already = await sendNotInterested(article, { menuTimeoutMs: 40 });
  check('modern open menu is not fought', already.reason === 'menu-already-open');

  menu.hidden = true;
  menu.getClientRects = () => (menu.hidden ? [] : [{ width: 10, height: 10 }]);
  let clickedItem = false;
  menu.querySelector('[role="menuitem"]').addEventListener('click', () => { clickedItem = true; });
  const result = await sendNotInterested(article, { menuTimeoutMs: 200 });
  check('modern Not interested uses the header More button', result.ok === true, JSON.stringify(result));
  check('modern Not interested clicks the menu item', clickedItem === true);
}

{
  const window = load('x-modern-dom.html');
  const article = window.document.getElementById('modern-video');
  const settings = [...article.querySelectorAll('button[aria-haspopup="menu"]')]
    .find((el) => el.getAttribute('aria-label') === 'Settings');
  const share = [...article.querySelectorAll('button[aria-haspopup="menu"]')]
    .find((el) => el.getAttribute('aria-label') === 'Share');
  const repost = [...article.querySelectorAll('button[aria-haspopup="menu"]')]
    .find((el) => /Repost/.test(el.getAttribute('aria-label') || ''));
  check('video fixture still exposes Settings/Repost/Share traps', !!(settings && share && repost));
  check('video More lookup still returns 更多', findPostMoreButton(article)?.getAttribute('aria-label') === '更多');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
