/** Conversation exemptions, including SPA navigation and late decisions. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as types from '../src/core/types.js';
import * as cache from '../src/core/cache.js';
import * as engine from '../src/core/decision-engine.js';
import * as media from '../src/core/media-policy.js';
import * as feedback from '../src/content/x-feedback.js';
import * as settingsMod from '../src/storage/settings.js';
import { XAdapter, shouldFilterXPost } from '../src/sites/x-adapter.js';

let passed = 0;
function check(name, condition) {
  assert.ok(condition, name);
  console.log(`ok   ${name}`);
  passed++;
}

for (const pathname of ['/', '/home', '/home/', '/someone', '/search']) {
  check(`${pathname} evaluates replies normally`, shouldFilterXPost(pathname, '/reply/status/200'));
}
for (const pathname of ['/author/status/100', '/author/status/100/', '/author/status/100/photo/1', '/i/web/status/100']) {
  check(`${pathname} exempts replies`, !shouldFilterXPost(pathname, '/reply/status/200'));
  check(`${pathname} still evaluates the opened post`, shouldFilterXPost(pathname, 'https://x.com/author/status/100?s=20'));
}
check('missing reply permalink stays unfiltered in a conversation', !shouldFilterXPost('/author/status/100', null));
check('post IDs use exact matches', !shouldFilterXPost('/author/status/100', '/reply/status/1000'));
const quotedArticle = {
  querySelector(selector) {
    return selector === 'time'
      ? { closest: () => ({ getAttribute: () => '/author/status/100' }) }
      : { getAttribute: () => '/quoted/status/999' };
  },
};
check('own timestamp permalink wins over a quoted post', new XAdapter().shouldFilter(quotedArticle, '/author/status/100'));

const source = (await readFile(new URL('../src/content/content.js', import.meta.url), 'utf8'))
  // Replace only the extension's dynamic module loader; exercise the actual
  // content script with fake DOM/chrome surfaces and deterministic timers.
  .replaceAll('import(u(', '__import(u(');
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

class Article {
  constructor(id, extra = {}) {
    this.input = { id: `x:user:${id}`, url: `/user/status/${id}`, text: `post ${id}`, hasMedia: false, mediaUrls: [], ...extra };
    this.dataset = {};
    this.isConnected = true;
    const classes = new Set();
    this.classList = {
      add: (...values) => values.forEach(value => classes.add(value)),
      remove: (...values) => values.forEach(value => classes.delete(value)),
      contains: value => classes.has(value),
    };
  }
  querySelector(selector) { return selector.includes('jevitor-overlay') ? this.overlay : null; }
  getBoundingClientRect() { return { top: 10, bottom: 200 }; }
}

async function harness(pathname = '/home', { delayed = false } = {}) {
  const articles = [];
  const classified = [];
  const timers = new Map();
  const intervals = [];
  const navigationListeners = new Map();
  let nextTimer = 0;
  let emit;
  let releaseDecision;
  const decisionGate = delayed ? new Promise(resolve => { releaseDecision = resolve; }) : Promise.resolve();
  const location = { href: `https://x.com${pathname}`, pathname };
  let settings = {
    enabled: true, backend: 'local-heuristic', xFeedback: { auto: false },
    categories: [{ id: 'bait', name: 'bait', threshold: 0.5, enabled: true }],
    friction: { mode: 'confirm' },
  };
  let storageListener;
  let now = Date.now();
  class Adapter extends XAdapter {
    shouldFilter(el) { return shouldFilterXPost(location.pathname, el.input.url); }
    extractContent(el) { return el.input; }
    observeItems(callback) { emit = callback; }
    queryPosts() { return articles.filter(el => el.isConnected); }
  }
  class Backend {
    async ensureLoaded() {}
    async release() {}
    async classify(input) {
      classified.push(input.id);
      await decisionGate;
      return { backend: 'local-heuristic', scores: [{ categoryId: 'bait', name: 'bait', probability: 0.95 }] };
    }
  }
  const ui = {
    mountOverlay(el, _friction, hooks, _details, state) {
      const cover = state && (state.expiresAt === null || state.expiresAt > now) ? 'revealed' : 'blocked';
      el.dataset.jevitorCover = cover;
      el.overlay = { hooks, initialReveal: state, dataset: { jevitorCover: cover } };
    },
    unmountOverlay(el) { el.overlay = null; delete el.dataset.jevitorCover; el.classList.remove('jevitor-revealed'); },
  };
  const modules = {
    'src/core/types.js': types,
    'src/core/cache.js': cache,
    'src/core/decision-engine.js': engine,
    'src/core/backends/local-backend.js': { LocalHeuristicBackend: Backend },
    'src/sites/x-adapter.js': { XAdapter: Adapter },
    'src/content/filter-ui.js': ui,
    'src/storage/settings.js': { ...settingsMod, loadSettings: async () => settings,
      saveSettings: async next => { settings = next; } },
    'src/core/model-manager.js': { ModelManager: class { async ensureText() {} } },
    'src/content/post-badge.js': {
      closePanel() {}, refreshBadge() {},
      mountBadge(el) {
        if (el._jevitorBadge) return null;
        el.dataset.jevitorBadge = '1';
        el._jevitorBadge = { remove() {} };
        return el._jevitorBadge;
      },
    },
    'src/core/scoring.js': { isCjkDominant: () => false },
    'src/content/x-feedback.js': feedback,
    'src/core/media-policy.js': media,
  };
  const sandbox = {
    Date: class extends Date { static now() { return now; } },
    location, console: { info() {}, warn() {}, error: (...args) => { throw new Error(args.join(' ')); } },
    __import: async path => { assert.ok(modules[path], path); return modules[path]; },
    chrome: {
      runtime: { getURL: p => p, sendMessage: async () => ({}) },
      storage: { onChanged: { addListener(fn) { storageListener = fn; } } },
    },
    document: {
      querySelectorAll: selector => articles.filter(el => el.isConnected && (!selector.includes(':not(') || !el.dataset.jevitorBadge)),
    },
    window: {
      innerHeight: 900,
      navigation: { addEventListener: (name, fn) => navigationListeners.set(name, fn) },
      addEventListener: (name, fn) => navigationListeners.set(name, fn),
    },
    setTimeout: fn => { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: fn => { intervals.push(fn); return intervals.length; },
  };
  vm.runInNewContext(source, sandbox, { filename: 'content.js' });
  await settle();
  return {
    articles, classified,
    add(el) { articles.push(el); emit({ key: el.input.id, input: el.input, el }); },
    async flush() {
      for (let round = 0; timers.size && round < 12; round++) {
        const pending = [...timers.values()];
        timers.clear();
        pending.forEach(fn => fn());
        await settle();
      }
    },
    async navigate(path) {
      location.pathname = path;
      location.href = `https://x.com${path}`;
      navigationListeners.get('navigatesuccess')();
      await settle();
    },
    async sweep() { intervals.forEach(fn => fn()); await settle(); },
    async finishDecision() { releaseDecision(); await settle(); },
    async allowAuthors(authors) {
      settings = { ...settings, allowedAuthors: authors };
      storageListener({ [settingsMod.STORAGE_KEY]: { newValue: settings } }, 'local');
      await settle();
    },
    reveal(el, seconds = null) {
      const state = { expiresAt: seconds === null ? null : now + seconds * 1000 };
      el.dataset.jevitorCover = el.overlay.dataset.jevitorCover = 'revealed';
      el.overlay.hooks.onBypass(el, state);
      return state;
    },
    hide(el) {
      el.dataset.jevitorCover = el.overlay.dataset.jevitorCover = 'blocked';
      el.overlay.hooks.onCover(el);
    },
    advance(ms) { now += ms; },
  };
}
const blocked = el => el.classList.contains('jevitor-filtered') && Boolean(el.overlay);

{
  const h = await harness('/user/status/100');
  const root = new Article('100'), reply = new Article('200'), mediaReply = new Article('300', { hasMedia: true, mediaKind: 'image' });
  h.add(root); h.add(reply); h.add(mediaReply);
  await h.flush();
  check('opened post is still evaluated and blocked', blocked(root));
  check('fresh replies in a conversation are never classified', h.classified.length === 1);
  check('replies have no overlay or score badge', !blocked(reply) && !reply._jevitorBadge);
  check('unread reply media is not held or blurred', !mediaReply.classList.contains('jevitor-media-pending') && !blocked(mediaReply));
  await h.sweep();
  check('badge and repair sweeps do not re-block conversation replies', !blocked(reply) && h.classified.length === 1);
  await h.navigate('/home');
  await h.flush();
  check('replies first seen in a conversation are evaluated back home', blocked(reply) && h.classified.includes(reply.input.id));
}
{
  const h = await harness();
  const root = new Article('100'), reply = new Article('200');
  h.add(root); h.add(reply); await h.flush();
  check('For You and Following home routes evaluate replies', blocked(reply));
  const before = h.classified.length;
  await h.navigate('/user/status/100');
  check('navigation immediately clears an existing reply overlay', !blocked(reply) && !reply._jevitorBadge);
  check('opening a conversation preserves filtering of its root', blocked(root));
  const copy = new Article('200'); h.add(copy);
  await h.sweep();
  check('cached blocked duplicate stays visible inside the conversation', !blocked(copy));
  await h.navigate('/home');
  check('returning home restores the saved reply verdict on every copy', blocked(reply) && blocked(copy));
  check('conversation exemption does not overwrite the cached verdict', h.classified.length === before);
  await h.navigate('/user/status/200');
  check('opening a reply as a post makes it the evaluated root', blocked(reply) && !blocked(root));
}
{
  const h = await harness();
  const reply = new Article('200'); h.add(reply);
  await h.navigate('/user/status/100'); await h.flush();
  check('queued feed work is skipped after entering a conversation', h.classified.length === 0 && !blocked(reply));
  await h.navigate('/home'); await h.flush();
  check('skipped queue entries resume filtering after going back', h.classified.length === 1 && blocked(reply));
}
{
  const h = await harness('/home', { delayed: true });
  const reply = new Article('200'); h.add(reply); await h.flush();
  check('classification started before navigation', h.classified.length === 1);
  await h.navigate('/user/status/100'); await h.finishDecision();
  check('late classification never re-blocks a conversation reply', !blocked(reply));
  await h.navigate('/home');
  check('late verdict is available when returning to the feed', blocked(reply));
}

{
  const h = await harness();
  await h.allowAuthors(['@trusted']);
  const first = new Article('500', { author: '@Trusted' });
  h.add(first); await h.flush();
  check('allowlisted authors bypass classification case-insensitively', h.classified.length === 0 && !blocked(first));
  await h.allowAuthors([]); await h.flush();
  check('removing an author resumes filtering of existing posts', h.classified.length === 1 && blocked(first));
  await h.allowAuthors(['@trusted']);
  check('adding an author immediately clears an existing block', !blocked(first));
  const another = new Article('501', { author: '@trusted' });
  h.add(another); await h.flush();
  check('future posts from an allowed author skip inference', h.classified.length === 1 && !blocked(another));
  await h.sweep();
  check('repair sweeps respect allowed authors', !blocked(first) && !blocked(another));
}
{
  const h = await harness('/home', { delayed: true });
  const post = new Article('600', { author: '@trusted' });
  h.add(post); await h.flush();
  await h.allowAuthors(['@trusted']); await h.finishDecision();
  check('late classification cannot re-block a newly allowed author', !blocked(post));
}
{
  const h = await harness();
  const first = new Article('700', { author: '@trusted' });
  const other = new Article('701', { author: '@trusted' });
  h.add(first); h.add(other); await h.flush();
  first.overlay.hooks.onAllowAuthor(first, '@trusted');
  await settle();
  check('overlay action allows all existing posts from the same author', !blocked(first) && !blocked(other));
}
check('new settings start with an empty author allowlist', settingsMod.defaultSettings().allowedAuthors.length === 0);
check('migration normalizes and deduplicates author handles',
  JSON.stringify(settingsMod.migrate({ allowedAuthors: ['Trusted', '@TRUSTED', '@unknown', 'not a handle'] }).allowedAuthors) === '["@trusted"]');
check('unknown authors cannot be allowlisted', !settingsMod.isAuthorAllowed({ allowedAuthors: ['@unknown'] }, '@unknown'));

{
  const h = await harness();
  const feed = new Article('800'); h.add(feed); await h.flush();
  h.reveal(feed);
  feed.overlay = null;
  await h.sweep();
  check('repair restores a revealed post without covering it again', feed.dataset.jevitorCover === 'revealed' && Boolean(feed.overlay));
  await h.navigate('/user/status/800');
  const detail = new Article('800'); h.add(detail);
  check('opening a deliberately revealed post preserves reveal in a fresh detail copy', detail.dataset.jevitorCover === 'revealed');
  const alias = new Article('800', { id: 'x:web:800', url: '/i/web/status/800' });
  h.add(alias); await h.flush();
  check('reveal follows the status ID when the permalink identity changes', alias.dataset.jevitorCover === 'revealed');
  h.hide(detail);
  check('Hide again re-covers every copy and clears the saved reveal', feed.dataset.jevitorCover === 'blocked' && alias.dataset.jevitorCover === 'blocked');
  const afterHide = new Article('800'); h.add(afterHide);
  check('a post opened after Hide again starts covered', afterHide.dataset.jevitorCover === 'blocked');
}
{
  const h = await harness();
  const feed = new Article('900'); h.add(feed); await h.flush();
  const state = h.reveal(feed, 3);
  h.advance(1000);
  await h.navigate('/user/status/900');
  const detail = new Article('900'); h.add(detail);
  check('timed reveal keeps its original expiry when opening the detail page', detail.overlay.initialReveal.expiresAt === state.expiresAt);
  h.advance(2100); await h.sweep();
  check('expired timed reveals re-cover all copies after navigation', feed.dataset.jevitorCover === 'blocked' && detail.dataset.jevitorCover === 'blocked');
}

console.log(`\n${passed} passed`);
