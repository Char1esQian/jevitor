/**
 * Filter overlay + reveal friction.
 *
 * No frictionless one-click "show anyway": every reveal mode requires a
 * deliberate sustained action. Bypass events report aggregate counters only.
 *
 * Modes:
 *  - hold:    press-and-hold for holdSeconds (default, recommended)
 *  - delay:   click once → countdown delaySeconds → revealed
 *  - confirm: two deliberate clicks (armed → revealed)
 *  - timed:   like hold, but re-covers after revealSeconds
 */

export const FRICTION_COPY = {
  hold: (s) => `Hold for ${s} seconds to reveal`,
  delay: (s) => `Tap, then wait ${s} seconds`,
  confirm: () => `Tap twice, deliberately, to reveal`,
  timed: (s, r) => `Hold ${s}s to reveal for ${r}s`,
};

import { scoreRows, renderScoresPanel, mediaNoteFor, mediaSummary, backendLabel } from './scores-panel.js';
import { normalizeAuthor } from '../storage/settings.js';
import { guardRevealGesture } from './reveal-gesture.js';

const cleanups = new WeakMap();

/**
 * @param {Element} article - Already marked filtered (has data-jevitor-reason).
 * @param {{ mode: string, holdSeconds: number, delaySeconds: number, revealSeconds: number }} friction
 * @param {{ onBypass?: (article: Element, state: { expiresAt: number|null }) => void, onCover?: (article: Element) => void, onFeedback?: (article: Element, kind: 'should-block'|'should-allow') => void, onAllowAuthor?: (article: Element, author: string) => void }} hooks
 * @param {{ result: any, verdict: any, categories: any[], input?: any } | null} details - Score breakdown for the "why?" expander.
 * @param {{ expiresAt: number|null } | null} initialReveal - Restore the same post's reveal without counting another bypass.
 * @returns {() => void} cleanup fn
 */
export function mountOverlay(article, friction, hooks = {}, details = null, initialReveal = null) {
  unmountOverlay(article);
  const reason = article.dataset.jevitorReason || 'Filtered';

  const overlay = document.createElement('div');
  overlay.className = 'jevitor-overlay';
  overlay.dataset.jevitorCover = 'blocked';
  article.dataset.jevitorCover = 'blocked';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute('aria-label', `Jevitor filtered post: ${reason}`);

  const hint =
    friction.mode === 'hold' ? FRICTION_COPY.hold(friction.holdSeconds)
    : friction.mode === 'delay' ? FRICTION_COPY.delay(friction.delaySeconds)
    : friction.mode === 'confirm' ? FRICTION_COPY.confirm()
    : FRICTION_COPY.timed(friction.holdSeconds, friction.revealSeconds);

  const author = normalizeAuthor(details?.input?.author);
  overlay.innerHTML = `
    <div class="jevitor-card">
      <div class="jevitor-title"><span aria-hidden="true">🧹</span> Jevitor filtered this post</div>
      <div class="jevitor-reason">${escapeHtml(reason)}</div>
      <button class="jevitor-reveal" type="button">${escapeHtml(hint)}</button>
      <div class="jevitor-progress" aria-hidden="true"><div class="jevitor-bar"></div></div>
      ${details ? '<button class="jevitor-details" type="button">📊 why was this filtered?</button><div class="jevitor-detailspanel" hidden></div>' : ''}
      <div class="jevitor-feedback">
        <button type="button" data-fb="should-allow">Shouldn't block</button>
        <span aria-hidden="true">·</span>
        <button type="button" data-fb="should-block">Should've blocked harder</button>
        ${author ? `<button type="button" class="jevitor-allow-author" title="${escapeHtml(author)}">Always allow this author</button>` : ''}
      </div>
    </div>
    <button class="jevitor-rehide" type="button" hidden>Hide again</button>`;

  const btn = overlay.querySelector('.jevitor-reveal');
  const bar = overlay.querySelector('.jevitor-bar');
  const disposers = [];
  const rehide = overlay.querySelector('.jevitor-rehide');
  let revealTimer = 0;
  let resetFriction = () => {};
  let gesture = null;

  const cover = () => {
    clearTimeout(revealTimer);
    resetFriction();
    overlay.dataset.jevitorCover = 'blocked';
    article.dataset.jevitorCover = 'blocked';
    overlay.classList.remove('jevitor-revealed');
    article.classList.remove('jevitor-revealed');
    const restoreFocus = document.activeElement === rehide;
    rehide.hidden = true;
    if (restoreFocus) btn.focus({ preventScroll: true });
    hooks.onCover?.(article);
  };
  rehide.addEventListener('click', cover);
  rehide.addEventListener('keydown', (event) => {
    // Focus moves here after a keyboard hold. Continued auto-repeat must not
    // immediately activate "Hide again" before that key has been released.
    if (event.repeat && (event.key === ' ' || event.key === 'Enter')) event.preventDefault();
  });

  const reveal = (timed, restored = null) => {
    const restoreFocus = document.activeElement === btn;
    resetFriction();
    overlay.dataset.jevitorCover = 'revealed';
    article.dataset.jevitorCover = 'revealed';
    overlay.classList.add('jevitor-revealed');
    article.classList.add('jevitor-revealed');
    rehide.hidden = false;
    gesture?.showShield();
    if (restoreFocus) rehide.focus({ preventScroll: true });
    const expiresAt = restored ? restored.expiresAt : timed ? Date.now() + friction.revealSeconds * 1000 : null;
    if (!restored) hooks.onBypass?.(article, { expiresAt });
    if (expiresAt !== null) {
      revealTimer = setTimeout(cover, Math.max(0, expiresAt - Date.now()));
    }
  };

  if (friction.mode === 'hold' || friction.mode === 'timed') {
    const need = friction.holdSeconds * 1000;
    let raf = 0;
    let start = 0;
    let holding = false;
    const tick = () => {
      if (!article.isConnected) { reset(); return; }
      const p = Math.min(1, (performance.now() - start) / need);
      if (bar) bar.style.width = `${Math.round(p * 100)}%`;
      if (p >= 1) {
        cancelAnimationFrame(raf);
        reveal(friction.mode === 'timed');
        reset();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    const reset = () => {
      holding = false;
      cancelAnimationFrame(raf);
      if (bar) bar.style.width = '0%';
    };
    const down = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      if (holding) return;
      gesture = guardRevealGesture(article, e.pointerId, reset);
      holding = true;
      start = performance.now();
      raf = requestAnimationFrame(tick);
    };
    btn.addEventListener('pointerdown', down);
    const suppressMenu = (event) => event.preventDefault();
    btn.addEventListener('contextmenu', suppressMenu);
    const keydown = (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (e.repeat || holding) return;
      holding = true;
      start = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const keyup = (e) => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); reset(); }
    };
    btn.addEventListener('keydown', keydown);
    btn.addEventListener('keyup', keyup);
    btn.addEventListener('blur', reset);
    window.addEventListener('blur', reset);
    const onVisibility = () => { if (document.hidden) reset(); };
    document.addEventListener('visibilitychange', onVisibility);
    btn.title = 'Press and hold with the mouse, Space, or Enter';
    resetFriction = reset;
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      btn.addEventListener(ev, reset);
    }
    disposers.push(() => {
      btn.removeEventListener('pointerdown', down);
      btn.removeEventListener('contextmenu', suppressMenu);
      btn.removeEventListener('keydown', keydown);
      btn.removeEventListener('keyup', keyup);
      btn.removeEventListener('blur', reset);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', onVisibility);
      cancelAnimationFrame(raf);
    });
  } else if (friction.mode === 'delay') {
    let timer = 0;
    resetFriction = () => {
      clearInterval(timer);
      btn.disabled = false;
      btn.textContent = hint;
    };
    const onClick = () => {
      btn.disabled = true;
      let left = friction.delaySeconds;
      btn.textContent = `Revealing in ${left}… (look away, breathe)`;
      timer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(timer);
          reveal(false);
        } else {
          btn.textContent = `Revealing in ${left}… (look away, breathe)`;
        }
      }, 1000);
    };
    btn.addEventListener('click', onClick);
    disposers.push(() => btn.removeEventListener('click', onClick));
  } else {
    // confirm: two deliberate taps with an arming step.
    let armed = false;
    let armTimer = 0;
    resetFriction = () => {
      clearTimeout(armTimer);
      armed = false;
      btn.classList.remove('jevitor-armed');
      btn.textContent = hint;
    };
    const onClick = () => {
      if (!armed) {
        armed = true;
        btn.textContent = 'Are you sure? Tap again to reveal.';
        btn.classList.add('jevitor-armed');
        armTimer = setTimeout(resetFriction, 6000);
      } else {
        reveal(false);
      }
    };
    btn.addEventListener('click', onClick);
    disposers.push(() => btn.removeEventListener('click', onClick));
  }

  overlay.querySelectorAll('[data-fb]').forEach((b) => {
    const onFb = () => hooks.onFeedback?.(article, b.getAttribute('data-fb'));
    b.addEventListener('click', onFb);
    disposers.push(() => b.removeEventListener('click', onFb));
  });
  overlay.querySelector('.jevitor-allow-author')?.addEventListener('click', () => {
    hooks.onAllowAuthor?.(article, author);
  });

  // "Why?" expander: full per-category breakdown inside the overlay card.
  const detailsBtn = overlay.querySelector('.jevitor-details');
  if (detailsBtn && details) {
    const panel = overlay.querySelector('.jevitor-detailspanel');
    const onDetails = (e) => {
      e.stopPropagation();
      const opening = panel.hasAttribute('hidden');
      if (opening) {
        panel.innerHTML = '';
        panel.appendChild(renderScoresPanel({
          title: `Why this was filtered · ${backendLabel(details.result?.backend)}${mediaSummary(details.result)}`,
          rows: scoreRows(details.result, details.categories),
          verdict: details.verdict,
          note: details.result?.backend === 'media-guard'
            ? 'Held because the attached image could not be inspected.'
            : undefined,
          mediaNote: mediaNoteFor(details.input || null, details.result || null) || undefined,
        }));
        panel.removeAttribute('hidden');
        detailsBtn.textContent = '📊 hide breakdown';
      } else {
        panel.setAttribute('hidden', '');
        panel.innerHTML = '';
        detailsBtn.textContent = '📊 why was this filtered?';
      }
    };
    detailsBtn.addEventListener('click', onDetails);
    disposers.push(() => detailsBtn.removeEventListener('click', onDetails));
  }

  // Prevent clicks from falling through to the obscured post.
  const swallow = (e) => {
    if (['click', 'dblclick', 'auxclick'].includes(e.type)) e.preventDefault();
    e.stopPropagation();
  };
  for (const event of ['pointerdown', 'mousedown', 'click', 'dblclick', 'keydown', 'keyup']) {
    overlay.addEventListener(event, swallow);
  }

  article.appendChild(overlay);
  if (initialReveal && (initialReveal.expiresAt === null || initialReveal.expiresAt > Date.now())) {
    reveal(initialReveal.expiresAt !== null, initialReveal);
  }
  const cleanup = () => {
    resetFriction();
    clearTimeout(revealTimer);
    disposers.forEach((d) => {
      try { d(); } catch { /* ignore */ }
    });
    overlay.remove();
    if (cleanups.get(article) === cleanup) {
      cleanups.delete(article);
      delete article.dataset.jevitorCover;
      article.classList.remove('jevitor-revealed');
    }
  };
  cleanups.set(article, cleanup);
  return cleanup;
}

export function unmountOverlay(article) {
  cleanups.get(article)?.();
  article.querySelectorAll(':scope > .jevitor-overlay').forEach((n) => n.remove());
  article.classList.remove('jevitor-revealed');
  delete article.dataset.jevitorCover;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
