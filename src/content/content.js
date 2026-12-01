/**
 * Content-script entry (classic script → dynamically imports ESM modules).
 *
 * Wiring: XAdapter.observeItems → dedupe/state machine → batched
 * DecisionEngine.decide → adapter.applyFilter + filter-ui overlay.
 *
 * Runs as a plain `content_scripts` script (no bundler), so all ESM imports
 * go through `chrome.runtime.getURL` dynamic import.
 */
(function () {
  'use strict';

  const BATCH_MAX = 8;
  const BATCH_WINDOW_MS = 250;
  /** X renders the article before the photo URL. Wait briefly, not forever. */
  const MEDIA_WAIT_TRIES = 5;
  const MEDIA_WAIT_MS = 320;

  /** @type {string[]} queue of dedupe keys, in arrival order */
  const pendingKeys = [];
  /** @type {Map<string, { el: Element, input: any, state: string }>} */
  const items = new Map();
  /** @type {Map<string, { result: any | null, verdict: any | null }>} scores per post for the badge */
  const results = new Map();
  /** Deliberate reveals survive DOM copies/SPA navigation within this tab. */
  const revealedPosts = new Map();
  /** keys with an in-flight on-demand classify (hover beat the batch) */
  const busyClassify = new Set();
  /** key -> every article element showing it (quotes/retweets/duplicate nodes) */
  const badgeEls = new Map();
  /** key -> every live article element that must reflect the filter verdict */
  const itemEls = new Map();
  let flushTimer = 0;
  let flushing = false;

  /** keys already offered to X's "Not interested" (one attempt per post) */
  const feedbackSent = new Set();
  /** serialises menu automation so two posts never open two menus at once */
  let feedbackChain = Promise.resolve();
  /** @type {import('./x-feedback.js').RateLimiter|null} */
  let feedbackLimiter = null;

  let C = null; // loaded modules context

  boot().catch((err) => console.error('[jevitor] boot failed:', err));

  async function boot() {
    const u = (p) => chrome.runtime.getURL(p);
    const [types, cacheMod, engineMod, localMod, xMod, uiMod, settingsMod, managerMod, badgeMod, scoringMod, xfbMod, mediaMod] =
      await Promise.all([
        import(u('src/core/types.js')),
        import(u('src/core/cache.js')),
        import(u('src/core/decision-engine.js')),
        import(u('src/core/backends/local-backend.js')),
        import(u('src/sites/x-adapter.js')),
        import(u('src/content/filter-ui.js')),
        import(u('src/storage/settings.js')),
        import(u('src/core/model-manager.js')),
        import(u('src/content/post-badge.js')),
        import(u('src/core/scoring.js')),
        import(u('src/content/x-feedback.js')),
        import(u('src/core/media-policy.js')),
      ]);

    let settings = await settingsMod.loadSettings();
    const cache = new cacheMod.LRUCache(500);
    const localBackend = new localMod.LocalHeuristicBackend();
    const engine = new engineMod.DecisionEngine(localBackend);
    const adapter = new xMod.XAdapter();
    const manager = new managerMod.ModelManager({
      loadText: () => localBackend.ensureLoaded(),
      releaseAll: () => localBackend.release(),
    });

    C = {
      types, cache, engine, localBackend, adapter, ui: uiMod, settingsMod, manager,
      badge: badgeMod, scoring: scoringMod, xfb: xfbMod, media: mediaMod, settings,
    };
    feedbackLimiter = new xfbMod.RateLimiter();

    // Live-update settings (threshold edits apply to subsequently seen posts).
    // Turning filtering off is honored immediately: in-flight work is dropped,
    // pending posts are allowed, and in-page resources are released.
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[settingsMod.STORAGE_KEY]) {
          const wasActive = C.settingsMod.isBackendActive(C.settings);
          const previous = C.settings;
          C.settings = changes[settingsMod.STORAGE_KEY].newValue;
          const isActive = C.settingsMod.isBackendActive(C.settings);
          if (wasActive && !isActive) void enterPausedMode();
          syncAllowedAuthors(previous);
        }
      });
    } catch { /* ignore */ }

    // Don't allocate anything while filtering is off: observing is cheap,
    // inference buffers stay unallocated.
    if (C.settingsMod.isBackendActive(settings)) await manager.ensureText();
    adapter.observeItems(onItem);

    // Re-scan on SPA navigation (X rarely does full loads).
    let lastUrl = location.href;
    const syncNavigation = () => {
      if (location.href === lastUrl) return;
      lastUrl = location.href;
      C.badge.closePanel();
      // Reconcile existing DOM nodes too: X can reuse a feed article inside
      // a conversation, or retain it when the user navigates back home.
      for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
        if (!adapter.shouldFilter(a)) {
          exemptForContext(a);
          continue;
        }
        const input = adapter.extractContent(a);
        if (input.text || input.hasMedia) onItem({ key: input.id, el: a, input });
      }
    };
    // Navigation API catches X's pushState transitions without waiting for
    // the repair sweep. popstate and polling cover older browser behavior.
    window.navigation?.addEventListener('navigatesuccess', syncNavigation);
    window.addEventListener('popstate', syncNavigation);
    setInterval(() => {
      syncNavigation();
      // Badge sweep: articles often land in the DOM before their inner rows
      // (caret/action bar) render, so the first mount attempt finds no anchor.
      // Retry unbadged articles here; anchored ones get flagged and skipped.
      sweepBadges();
      repairFiltered();
      pruneEls();
    }, 2000);

    console.info('[jevitor] watching X feed (text + attached media).');
  }

  /** @param {{ key: string, el: Element, input: import('../core/types.js').ContentInput }} item */
  function onItem(item) {
    if (!C) return;
    if (!C.adapter.shouldFilter(item.el)) {
      exemptForContext(item.el);
      return;
    }
    if (C.settingsMod.isAuthorAllowed(C.settings, item.input.author)) {
      if (!items.has(item.key)) items.set(item.key, { ...item, state: C.types.ItemState.ALLOWED });
      attachEl(item.key, item.el);
      allowAuthorItem(items.get(item.key));
      return;
    }
    // X can mount the same status twice (timeline + detail modal, or after
    // virtualization). The first copy owns classification; every later copy
    // must show the same verdict instead of staying uncovered.
    if (items.has(item.key)) {
      attachEl(item.key, item.el);
      // Work skipped while this post was a reply in a conversation must be
      // queued again when its feed copy becomes eligible.
      const it = items.get(item.key);
      if (!results.has(item.key) && it.state !== C.types.ItemState.CLASSIFYING
        && !busyClassify.has(item.key) && !pendingKeys.includes(item.key)) {
        pendingKeys.push(item.key);
        scheduleFlush();
      }
      return;
    }
    item.el.dataset.jevitorState = C.types.ItemState.QUEUED;
    // Hide media that is still hydrating: a caption-less explicit photo must
    // not be visible while its URL is on the way.
    if (C.media.needsMediaWait(item.input)) item.el.classList.add('jevitor-media-pending');
    items.set(item.key, { ...item, state: C.types.ItemState.QUEUED });
    attachEl(item.key, item.el);
    pendingKeys.push(item.key);
    void bumpSeen();
    scheduleFlush();
  }

  /** Register a DOM copy of a post and apply any verdict it already has. */
  function attachEl(key, el) {
    let set = itemEls.get(key);
    if (!set) {
      set = new Set();
      itemEls.set(key, set);
    }
    set.add(el);
    if (!C.adapter.shouldFilter(el)) {
      exemptForContext(el);
      return;
    }
    const it = items.get(key);
    const rec = results.get(key);
    if (!C.settingsMod.isBackendActive(C.settings) || C.settingsMod.isAuthorAllowed(C.settings, it?.input.author)) {
      markAllowed(el);
      mountBadgeFor(key, el);
      return;
    }
    // A second copy can appear while the first is still waiting for its media
    // URL. Blur it too, or the duplicate shows the unread photo in the clear.
    if (it && !rec && C.media.needsMediaWait(it.input)) {
      el.classList.add('jevitor-media-pending');
    }
    if (it && rec?.verdict?.filtered) {
      // Do not remount over an existing overlay: that would reset a reveal.
      if (el.querySelector(':scope > .jevitor-overlay')) {
        C.adapter.applyFilter(el, rec.result, rec.verdict);
      } else {
        renderFilteredOn(it, el, rec.result, rec.verdict);
      }
    } else if (it && rec?.verdict) {
      markAllowed(el);
    }
    mountBadgeFor(key, el);
  }

  /** Re-read the DOM until a late image/video poster URL appears (or give up). */
  async function hydrateMedia(it) {
    if (!C) return false;
    // Prefer a live copy: the first observed node may belong to a closed modal.
    const el = elsFor(it).find((e) => e.isConnected && C.adapter.shouldFilter(e));
    if (!el?.isConnected) return false;
    if (!C.media.needsMediaWait(it.input)) {
      el.classList.remove('jevitor-media-pending');
      return true;
    }
    el.classList.add('jevitor-media-pending');
    for (let attempt = 0; attempt < MEDIA_WAIT_TRIES; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, MEDIA_WAIT_MS));
      let fresh;
      try {
        fresh = C.adapter.extractContent(el);
      } catch {
        continue;
      }
      if (Array.isArray(fresh.mediaUrls) && fresh.mediaUrls.length > 0) {
        it.input = {
          ...it.input,
          text: fresh.text || it.input.text,
          mediaUrls: fresh.mediaUrls,
          hasMedia: true,
          mediaKind: fresh.mediaKind || it.input.mediaKind,
        };
        for (const copy of elsFor(it)) copy.classList.remove('jevitor-media-pending');
        return true;
      }
      // X removed the media container: nothing left to wait for.
      if (!fresh.hasMedia) break;
    }
    for (const copy of elsFor(it)) copy.classList.remove('jevitor-media-pending');
    // Remember the failure. The decision step uses it to avoid waving a post
    // through when the model never saw the image it was asked to judge.
    it.input = { ...it.input, mediaMissing: true };
    return false;
  }

  function mountBadgeFor(key, el) {
    if (!C.adapter.shouldFilter(el)) return;
    try {
      const btn = C.badge.mountBadge(el, badgeCtx(key));
      if (btn) {
        if (!badgeEls.has(key)) badgeEls.set(key, new Set());
        badgeEls.get(key).add(el);
      }
    } catch (err) {
      console.warn('[jevitor] badge mount failed:', err);
    }
  }

  /** Refresh every badge instance showing this post (not just the first). */
  function refreshBadges(key) {
    const els = badgeEls.get(key);
    if (!els || els.size === 0) return;
    for (const el of els) {
      if (!el.isConnected) {
        els.delete(el);
        continue;
      }
      try {
        C.badge.refreshBadge(el, badgeCtx(key));
      } catch { /* badge is best-effort */ }
    }
  }

  /**
   * Second chances for badges: mount on any article the observer saw too
   * early (no anchor yet) or missed entirely. Bounded per sweep; articles
   * with no anchor keep no flag and are retried next round, empty/ad shells
   * are flagged 'skip' so we never queue junk.
   */
  function sweepBadges() {
    if (!C) return;
    let scanned = 0;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]:not([data-jevitor-badge])')) {
      if (scanned > 40) break;
      try {
        if (!C.adapter.shouldFilter(a)) {
          exemptForContext(a);
          continue;
        }
        const input = C.adapter.extractContent(a);
        if (!input.text && !input.hasMedia) {
          // X also inserts empty ad shells before filling them. Age one out only
          // while it is near the viewport: off-screen media may simply be
          // waiting for lazy-load, and must stay eligible after a scroll.
          if (isOnScreen(a)) {
            const misses = (Number(a.dataset.jevitorEmpty) || 0) + 1;
            a.dataset.jevitorEmpty = String(misses);
            if (misses >= 15) a.dataset.jevitorBadge = 'skip';
          }
          continue;
        }
        delete a.dataset.jevitorEmpty;
        scanned++;
        if (!items.has(input.id)) {
          // onItem adds the queue entry, pending classes and badge anchor.
          onItem({ key: input.id, el: a, input });
        } else {
          // Same status in a second node, or an overlay React re-rendered
          // away: re-apply the stored verdict to this copy.
          attachEl(input.id, a);
        }
      } catch { /* next article */ }
    }
  }

  /**
   * X (or a muted/expanded re-render) can remove the overlay node while
   * keeping the article. Re-cover any filtered copy that lost its mosaic.
   * A copy the user deliberately revealed is left alone.
   */
  function repairFiltered() {
    if (!C) return;
    if (!C.settingsMod.isBackendActive(C.settings)) return;
    let repaired = 0;
    for (const [key, rec] of results) {
      if (!rec?.verdict?.filtered) continue;
      const it = items.get(key);
      if (!it) continue;
      if (C.settingsMod.isAuthorAllowed(C.settings, it.input.author)) {
        allowAuthorItem(it);
        continue;
      }
      const revealed = revealFor(key);
      for (const el of elsFor(it)) {
        if (!C.adapter.shouldFilter(el)) {
          exemptForContext(el);
          continue;
        }
        if (!el.isConnected) continue;
        const overlay = el.querySelector(':scope > .jevitor-overlay');
        const isRevealed = el.dataset.jevitorCover === 'revealed' || overlay?.dataset?.jevitorCover === 'revealed';
        if (revealed && isRevealed && overlay) continue;
        if (!isRevealed && !revealed && overlay && el.classList.contains('jevitor-filtered')) continue;
        try {
          if (isRevealed || revealed) {
            renderFilteredOn(it, el, rec.result, rec.verdict);
          } else if (overlay) {
            // React reset the article's className but left our node: re-apply
            // the filtered class instead of rebuilding (and losing) the card.
            C.adapter.applyFilter(el, rec.result, rec.verdict);
          } else {
            renderFilteredOn(it, el, rec.result, rec.verdict);
          }
          if (++repaired >= 20) return;
        } catch (err) {
          console.warn('[jevitor] overlay repair failed:', err);
        }
      }
    }
  }

  /** Forget DOM copies X has removed, so the maps do not grow all session. */
  function pruneEls() {
    for (const [key, set] of itemEls) {
      for (const el of set) if (!el.isConnected) set.delete(el);
      if (set.size === 0) itemEls.delete(key);
    }
    for (const [key, set] of badgeEls) {
      for (const el of set) if (!el.isConnected) set.delete(el);
      if (set.size === 0) badgeEls.delete(key);
    }
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = 0;
      void flush();
    }, BATCH_WINDOW_MS);
    if (pendingKeys.length >= BATCH_MAX) {
      clearTimeout(flushTimer);
      flushTimer = 0;
      void flush();
    }
  }

  async function flush() {
    if (!C || flushing || pendingKeys.length === 0) return;
    flushing = true;
    try {
      // Filtering off (master switch): let everything through, hold nothing
      // in memory, never wake a local model.
      if (!C.settingsMod.isBackendActive(C.settings)) {
        const rest = pendingKeys.splice(0, pendingKeys.length).map((k) => items.get(k)).filter(Boolean);
        for (const it of rest) allowItem(it);
        return;
      }
      if (C.manager.shouldDefer) {
        scheduleFlush();
        return;
      }
      const batch = pendingKeys.splice(0, BATCH_MAX).map((k) => items.get(k))
        .filter((it) => it && hasFilterableCopy(it));
      if (batch.length === 0) return;
      // X often inserts the article before the photo URL. Resolve all of them
      // in parallel, so the batch waits once, not once per post.
      await Promise.all(batch.map((it) => hydrateMedia(it)));
      await C.manager.ensureText();
      for (const it of batch) {
        if (!hasFilterableCopy(it)) continue;
        it.state = C.types.ItemState.CLASSIFYING;
        it.el.dataset.jevitorState = C.types.ItemState.CLASSIFYING;
        try {
          // eslint-disable-next-line no-await-in-loop
          await decideOne(it);
        } catch (err) {
          console.warn('[jevitor] classify failed, allowing post:', err);
          allowItem(it);
        }
      }
    } finally {
      flushing = false;
      if (pendingKeys.length > 0) scheduleFlush();
    }
  }

  async function decideOne(it) {
    const { settings, cache, engine, adapter, ui, types } = C;
    if (!hasFilterableCopy(it)) {
      it.state = types.ItemState.QUEUED;
      return;
    }
    if (!C.settingsMod.isBackendActive(settings)) {
      allowItem(it);
      return;
    }
    if (C.settingsMod.isAuthorAllowed(settings, it.input.author)) {
      allowAuthorItem(it);
      return;
    }
    const norm = types.normalizeText(it.input.text);
    const mediaUrls = Array.isArray(it.input.mediaUrls) ? it.input.mediaUrls : [];
    // A media-only post ("🥵") is a real item now that the Google tier reads
    // images; only skip when there is neither text nor media to judge. If the
    // post DOES carry media but no URL could be found, an empty caption is not
    // a reason to wave it through: hold it for a deliberate reveal instead.
    if (!norm && mediaUrls.length === 0) {
      const mediaOff = settings.google?.sendMedia === false;
      if (it.input.hasMedia && settings.backend === 'google-decision' && !mediaOff) {
        filterForUnreadMedia(it, 'image not loaded', null);
      } else {
        allowItem(it);
      }
      return;
    }
    // Text alone no longer identifies a post: two caption-less photos share an
    // empty normalized text. Fingerprint the media too.
    const mediaTag = mediaUrls.map((u) => types.hashText(u)).join('-');
    const modelTag =
      settings.backend === 'ollama-local' ? settings.ollama?.model || ''
      : settings.backend === 'cloud-byok' ? settings.cloud?.model || ''
      : settings.backend === 'google-decision' ? settings.google?.model || ''
      : 'heuristic';
    const backendTag = `${settings.backend}:${modelTag}`;
    const cacheKey = `${backendTag}::${types.hashText(norm)}${mediaTag ? `::m:${mediaTag}` : ''}::${settings.categories.filter((c) => c.enabled !== false).map((c) => `${c.id}@${c.threshold}`).join(',')}`;

    // Local text-hash exceptions from past feedback win over the model.
    const ex = norm ? settings.exceptions?.[types.hashText(norm)] : null;
    if (ex?.action === 'allow') {
      allowItem(it);
      return;
    }
    if (ex?.action === 'block') {
      const verdict = {
        filtered: true,
        triggered: [{ categoryId: 'feedback', name: 'blocked by your feedback', probability: 1 }],
        preservedBy: null,
        top: { categoryId: 'feedback', name: 'blocked by your feedback', probability: 1 },
      };
      filterItem(it, { scores: [], backend: 'feedback', latencyMs: 0 }, verdict);
      return;
    }

    const hit = cache.get(cacheKey);
    if (hit) {
      const verdict = engineModApplyPolicy(hit);
      if (verdict.filtered) filterItem(it, { ...hit, cached: true }, verdict);
      else allowItem(it, hit, verdict);
      return;
    }

    let result;
    // CJK text defeats the English-only local tiers, so it is always relayed:
    // hosted tiers (Google Decisions) handle it directly; otherwise the SW
    // tries the multilingual brain (Ollama) first, then falls back.
    const cjk = C.scoring.isCjkDominant(it.input.text);
    if (settings.backend !== 'local-heuristic' || cjk) {
      // Server-side and offscreen backends are relayed through the SW
      // (keys stay out of page JS; WASM lives in the offscreen document).
      result = await classifyViaWorker(it.input);
      if (!result) {
        // Worker/daemon/doc missing or misconfigured → fall back to local,
        // never crash the feed.
        result = (await engine.decide(it.input, settings.categories)).result;
      }
    } else {
      ({ result } = await engine.decide(it.input, settings.categories));
    }
    const verdict = engineModApplyPolicy(result);
    // A degraded answer (selected backend failed → keyword heuristic) is not
    // cached: otherwise a transient 429 would freeze a bad 0% for that post
    // until the LRU evicts it, long after the API recovered.
    const degraded = result.backend === 'local-heuristic' && settings.backend !== 'local-heuristic';
    // The multimodal tier was asked to look at an image but never got one, or
    // the provider refused it. Do not let a caption-less explicit photo pass
    // just because the text-only retry had nothing to read.
    if (C.media.shouldHoldForUnreadMedia(it.input, result, settings.backend)) {
      filterForUnreadMedia(it, C.media.unreadMediaReason(it.input, result), result);
      return;
    }
    if (!degraded) cache.set(cacheKey, result);
    if (verdict.filtered) filterItem(it, result, verdict);
    else allowItem(it, result, verdict);
  }

  function filterForUnreadMedia(it, reason, result) {
    const top = { categoryId: 'media-guard', name: reason, probability: 1 };
    filterItem(it, {
      scores: [],
      backend: 'media-guard',
      latencyMs: 0,
      mediaMissing: it.input?.mediaMissing === true || result?.mediaMissing === true,
      mediaDropped: result?.mediaDropped === true,
      mediaRefused: result?.mediaRefused === true,
    }, { filtered: true, triggered: [top], preservedBy: null, top });
  }

  function engineModApplyPolicy(result) {
    // DecisionEngine.applyPolicy is static; reach via engine constructor.
    return C.engine.constructor.applyPolicy(result, C.settings.categories);
  }

  /** Badge context for one post: live record, on-demand classify, settings. */
  function badgeCtx(key) {
    return {
      key,
      getRecord: (k) => liveRecord(k),
      ensureScores: (k) => classifyNow(k),
      getCategories: () => C.settings.categories,
      getInput: (k) => items.get(k)?.input || null,
      isActive: () => C.settingsMod.isBackendActive(C.settings),
    };
  }

  /**
   * Record for the badge. Verdicts are recomputed against CURRENT thresholds
   * so the hover panel stays truthful after settings edits (scores don't
   * change, policy does). Feedback-only records keep their stored verdict.
   */
  function liveRecord(key) {
    const r = results.get(key);
    if (!r || !r.result || !(r.result.scores || []).length) return r || null;
    if (r.result.backend === 'feedback') return r;
    return { result: r.result, verdict: engineModApplyPolicy(r.result) };
  }

  function recordResult(it, result, verdict) {
    results.set(it.key, { result: result || null, verdict: verdict || null });
    refreshBadges(it.key);
  }

  /**
   * Hover beat the batch: pull the item out of the queue and classify now.
   * Idempotent — a second run hits the results cache / in-flight guard.
   */
  async function classifyNow(key) {
    const existing = results.get(key);
    if (existing && existing.result) return existing;
    const it = items.get(key);
    if (!it || !C || busyClassify.has(key)) return existing || null;
    if (!hasFilterableCopy(it)) return existing || null;
    if (!C.settingsMod.isBackendActive(C.settings)) return existing || null;
    const qi = pendingKeys.indexOf(key);
    if (qi >= 0) pendingKeys.splice(qi, 1);
    busyClassify.add(key);
    try {
      await hydrateMedia(it);
      await decideOne(it);
    } catch (err) {
      console.warn('[jevitor] on-demand classify failed:', err);
    } finally {
      busyClassify.delete(key);
    }
    return results.get(key) || null;
  }

  /** Every live DOM copy of this post. Prunes nodes X has removed. */
  function elsFor(it) {
    const set = itemEls.get(it.key);
    if (!set) return it.el ? [it.el] : [];
    const els = [];
    for (const el of set) {
      if (el.isConnected) els.push(el);
      else set.delete(el);
    }
    if (els.length === 0 && it.el) els.push(it.el);
    return els;
  }

  function markAllowed(el) {
    el.dataset.jevitorState = C.types.ItemState.ALLOWED;
    delete el.dataset.jevitorReason;
    el.classList.remove(
      'jevitor-pending', 'jevitor-media-pending', 'jevitor-filtered', 'jevitor-revealed'
    );
    try {
      C.ui.unmountOverlay(el);
    } catch { /* overlay is best-effort */ }
  }

  /** Context exemptions affect this DOM copy, never the post's saved verdict. */
  function exemptForContext(el) {
    markAllowed(el);
    el._jevitorBadge?.remove();
    delete el._jevitorBadge;
    delete el.dataset.jevitorBadge;
  }

  function hasFilterableCopy(it) {
    return elsFor(it).some((el) => el.isConnected && C.adapter.shouldFilter(el));
  }

  function overlayHooks(it) {
    return {
      onBypass: (article, state) => {
        revealedPosts.set(revealKey(it.key), { expiresAt: state?.expiresAt ?? null });
        if (revealedPosts.size > 1000) revealedPosts.delete(revealedPosts.keys().next().value);
        syncRevealCopies(it, article);
        void chrome.runtime.sendMessage({ type: 'jevitor:stat', key: 'bypass' }).catch(() => {});
      },
      onCover: (article) => {
        revealedPosts.delete(revealKey(it.key));
        syncRevealCopies(it, article);
      },
      onFeedback: (article, kind) => {
        void handleFeedback(it, kind).catch((e) => console.warn('[jevitor] feedback failed:', e));
      },
      onAllowAuthor: (_article, author) => {
        void allowAuthor(author).catch((e) => console.warn('[jevitor] author allow failed:', e));
      },
    };
  }

  function revealKey(key) {
    // A status ID is stable even if X changes the author's permalink spelling
    // or uses /i/web/status in a detail view.
    const id = items.get(key)?.input.url?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1];
    return id ? `x:status:${id}` : key;
  }

  function revealFor(key) {
    const state = revealedPosts.get(revealKey(key));
    if (state && state.expiresAt !== null && state.expiresAt <= Date.now()) {
      revealedPosts.delete(revealKey(key));
      return null;
    }
    return state || null;
  }

  function syncRevealCopies(it, source) {
    const sharedKey = revealKey(it.key);
    for (const [key, rec] of results) {
      if (!rec?.verdict?.filtered || revealKey(key) !== sharedKey) continue;
      const copy = items.get(key);
      if (!copy) continue;
      for (const el of elsFor(copy)) {
        if (el !== source && el.isConnected) renderFilteredOn(copy, el, rec.result, rec.verdict);
      }
    }
  }

  /** Cover one DOM copy. Idempotent: mountOverlay replaces its own overlay. */
  function renderFilteredOn(it, el, result, verdict) {
    if (!C.adapter.shouldFilter(el)) {
      exemptForContext(el);
      return;
    }
    C.adapter.applyFilter(el, result, verdict);
    C.ui.mountOverlay(el, C.settings.friction, overlayHooks(it), {
      result,
      verdict,
      categories: C.settings.categories,
      input: it.input,
    }, revealFor(it.key));
  }

  function allowItem(it, result = null, verdict = null) {
    revealedPosts.delete(revealKey(it.key));
    it.state = C.types.ItemState.ALLOWED;
    for (const el of elsFor(it)) markAllowed(el);
    recordResult(it, result, verdict || { filtered: false, triggered: [], preservedBy: null, top: null });
  }

  function filterItem(it, result, verdict) {
    // A decision may finish after the author was allowed in another tab.
    if (C.settingsMod.isAuthorAllowed(C.settings, it.input.author)) {
      allowAuthorItem(it);
      return;
    }
    if (!C.settingsMod.isBackendActive(C.settings)) { allowItem(it); return; }
    it.state = C.types.ItemState.FILTERED;
    // X can show the same status in a timeline copy and a modal copy. Cover
    // every live copy, not just the one that happened to be observed first.
    for (const el of elsFor(it)) renderFilteredOn(it, el, result, verdict);
    recordResult(it, result, verdict);
    const top = verdict.triggered[0];
    void chrome.runtime
      .sendMessage({
        type: 'jevitor:stat',
        key: 'filtered',
        category: top ? top.name : undefined,
        chars: it.input.text ? it.input.text.length : 0,
      })
      .catch(() => {});
    queueXFeedback(it, verdict);
  }

  /**
   * Queue X's own negative-feedback action. Everything runs one post at a
   * time: opening a second menu while the first is still open would click the
   * wrong target. The queue never blocks classification.
   */
  function queueXFeedback(it, verdict) {
    if (!C || !feedbackLimiter) return;
    if (!isForYouTimeline()) return;
    if (!pickFeedbackEl(it)) return;
    const target = C.xfb.pickAutoTarget(verdict, C.settings);
    if (!target) return;
    if (feedbackSent.has(it.key)) return;
    if (!feedbackLimiter.allow(it.input?.author)) return;
    feedbackSent.add(it.key);
    // Bound long sessions: forget the oldest receipt once the set is large.
    if (feedbackSent.size > 2000) feedbackSent.delete(feedbackSent.values().next().value);

    feedbackChain = feedbackChain
      .then(() => maybeSendXFeedback(it))
      .catch((err) => console.warn('[jevitor] not-interested failed:', err));
  }

  async function maybeSendXFeedback(it) {
    if (!C) return;
    const el = pickFeedbackEl(it);
    if (!el) return;
    if (!isForYouTimeline()) return;

    // Human-paced but still bounded; a fixed cadence looks like a bot.
    const delayMs = 700 + Math.floor(Math.random() * 801);
    const outcome = await C.xfb.sendNotInterested(el, {
      delayMs,
      isAllowed: () => Boolean(pickFeedbackEl(it))
        && isForYouTimeline()
        && C.settingsMod.isBackendActive(C.settings)
        && C.settings.xFeedback?.auto !== false,
    });
    if (!outcome?.ok) {
      console.info('[jevitor] not-interested skipped:', outcome?.reason || 'unknown');
      // Only surface a broken menu. A post that simply offers no
      // "Not interested" item is normal and should not add noise.
      if (outcome?.reason === 'no-menu' || outcome?.reason === 'no-menu-button') {
        markXFeedbackUnavailable(el);
      }
      return;
    }

    try {
      await chrome.runtime.sendMessage({ type: 'jevitor:stat', key: 'notInterested' });
    } catch { /* SW may be asleep; stats are best-effort */ }
    markXFeedbackSent(el);
  }

  /** Only the recommended timeline: profiles, search, and lists carry intent. */
  function isForYouTimeline() {
    const p = location.pathname;
    if (!(p === '/' || p === '/home' || p === '/home/')) return false;
    try {
      // The home page keeps one URL for two tabs. "Following" is chronological
      // and does not need algorithmic correction.
      const tab = document.querySelector('[role="tablist"] [role="tab"][aria-selected="true"]');
      const label = tab ? String(tab.textContent || '').replace(/\s+/g, ' ').trim() : '';
      if (/following|正在关注|正在關注|关注中|關注中/i.test(label)) return false;
    } catch { /* selectors are best-effort */ }
    return true;
  }

  /** At least partly in the viewport: menu automation should follow the eye. */
  function isOnScreen(el) {
    try {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < (window.innerHeight || 0);
    } catch {
      return true;
    }
  }

  /**
   * The on-screen copy to automate, or null. Automating against a revealed
   * copy would fight the user's own signal, so any reveal cancels it.
   */
  function pickFeedbackEl(it) {
    if (!it) return null;
    if (revealFor(it.key)) return null;
    const els = elsFor(it);
    if (C.settingsMod.isAuthorAllowed(C.settings, it.input.author)) return null;
    if (els.some((el) => el.dataset.jevitorCover === 'revealed'
      || el.querySelector(':scope > .jevitor-overlay')?.dataset?.jevitorCover === 'revealed')) return null;
    return els.find((el) => el.classList.contains('jevitor-filtered') && isOnScreen(el)) || null;
  }

  /** Small receipt on the card, so automation is never invisible. */
  function markXFeedbackSent(el) {
    try {
      const card = el.querySelector('.jevitor-overlay .jevitor-card');
      if (!card || card.querySelector('.jevitor-xfb')) return;
      const note = document.createElement('div');
      note.className = 'jevitor-xfb';
      note.textContent = '👎 “Not interested” sent to X';
      card.appendChild(note);
    } catch { /* overlay may be gone */ }
  }

  /** Visible warning when X's menu is missing or changed. */
  function markXFeedbackUnavailable(el) {
    try {
      const card = el.querySelector('.jevitor-overlay .jevitor-card');
      if (!card || card.querySelector('.jevitor-xfb')) return;
      const note = document.createElement('div');
      note.className = 'jevitor-xfb jevitor-xfb-skip';
      note.textContent = '👎 X’s menu changed — not sent (turn this off in Options)';
      card.appendChild(note);
    } catch { /* overlay may be gone */ }
  }

  async function handleFeedback(it, kind) {
    // Local-only learning: nudge the top triggered threshold, or store an
    // exception hash. No network, no central training in MVP.
    const norm = C.types.normalizeText(it.input.text);
    const h = C.types.hashText(norm);
    // hash('') is shared by every caption-less photo, so media-only posts get
    // threshold nudges only — never a global empty-text exception.
    const hasText = Boolean(norm);
    let settings = await C.settingsMod.loadSettings();
    if (kind === 'should-allow') {
      if (hasText) settings.exceptions[h] = { action: 'allow', at: Date.now() };
      // Also relax the trigger slightly so near-misses stop matching.
      const top = await topCategoryFor(it);
      if (top) settings = C.settingsMod.nudgeThreshold(settings, top.categoryId, 0.02);
      for (const el of elsFor(it)) markAllowed(el);
      it.state = C.types.ItemState.ALLOWED;
      recordResult(it,
        { scores: [], backend: 'feedback', latencyMs: 0 },
        { filtered: false, triggered: [], preservedBy: null, top: null });
    } else {
      if (hasText) settings.exceptions[h] = { action: 'block', at: Date.now() };
    }
    await C.settingsMod.saveSettings(settings);
    C.settings = settings;
  }

  function allowAuthorItem(it) {
    allowItem(it, { scores: [], backend: 'author-allow', latencyMs: 0 });
  }

  async function allowAuthor(author) {
    const current = await C.settingsMod.loadSettings();
    const next = C.settingsMod.addAllowedAuthor(current, author);
    const previous = C.settings;
    C.settings = next;
    syncAllowedAuthors(previous);
    await C.settingsMod.saveSettings(next);
  }

  function syncAllowedAuthors(previous) {
    const before = JSON.stringify(previous.allowedAuthors || []);
    if (before === JSON.stringify(C.settings.allowedAuthors || [])) return;
    C.badge.closePanel();
    for (const it of items.values()) {
      if (C.settingsMod.isAuthorAllowed(C.settings, it.input.author)) {
        allowAuthorItem(it);
      } else if (results.get(it.key)?.result?.backend === 'author-allow') {
        results.delete(it.key);
        it.state = C.types.ItemState.QUEUED;
        if (C.settingsMod.isBackendActive(C.settings) && hasFilterableCopy(it) && !pendingKeys.includes(it.key)) {
          pendingKeys.push(it.key);
          scheduleFlush();
        }
      }
    }
  }

  async function topCategoryFor(it) {
    const { result } = await C.engine.decide(it.input, C.settings.categories);
    const v = C.engine.constructor.applyPolicy(result, C.settings.categories);
    return v.top;
  }

  async function classifyViaWorker(input) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'jevitor:classify', input });
      if (res && res.ok) return res.result;
      if (res && res.error) console.warn('[jevitor] cloud classify:', res.error);
      return null;
    } catch (e) {
      console.warn('[jevitor] worker classify unavailable:', e);
      return null;
    }
  }

  async function bumpSeen() {
    try {
      await chrome.runtime.sendMessage({ type: 'jevitor:stat', key: 'seen' });
    } catch { /* SW may be asleep; stats are best-effort */ }
  }

  /**
   * Filtering was switched off at runtime: drop everything in-flight, allow
   * pending posts, and release in-page resources. Hosted backends hold nothing,
   * so this is cheap; local tiers free their buffers here.
   */
  async function enterPausedMode() {
    try {
      try {
        C.badge.closePanel();
      } catch { /* ignore */ }
      pendingKeys.splice(0, pendingKeys.length);
      for (const it of items.values()) {
        if (it.state === 'queued' || it.state === 'classifying') allowItem(it);
      }
      await C.manager.release();
      console.info('[jevitor] filtering off: in-flight work dropped, feed unfiltered.');
    } catch (err) {
      console.warn('[jevitor] pause teardown:', err);
    }
  }
})();
