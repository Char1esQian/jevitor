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

/**
 * @param {Element} article - Already marked filtered (has data-jevitor-reason).
 * @param {{ mode: string, holdSeconds: number, delaySeconds: number, revealSeconds: number }} friction
 * @param {{ onBypass?: (article: Element) => void, onFeedback?: (article: Element, kind: 'should-block'|'should-allow') => void }} hooks
 * @param {{ result: any, verdict: any, categories: any[], input?: any } | null} details - Score breakdown for the "why?" expander.
 * @returns {() => void} cleanup fn
 */
export function mountOverlay(article, friction, hooks = {}, details = null) {
  unmountOverlay(article);
  const reason = article.dataset.jevitorReason || 'Filtered';

  const overlay = document.createElement('div');
  overlay.className = 'jevitor-overlay';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute('aria-label', `Jevitor filtered post: ${reason}`);

  const hint =
    friction.mode === 'hold' ? FRICTION_COPY.hold(friction.holdSeconds)
    : friction.mode === 'delay' ? FRICTION_COPY.delay(friction.delaySeconds)
    : friction.mode === 'confirm' ? FRICTION_COPY.confirm()
    : FRICTION_COPY.timed(friction.holdSeconds, friction.revealSeconds);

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
      </div>
    </div>`;

  const btn = overlay.querySelector('.jevitor-reveal');
  const bar = overlay.querySelector('.jevitor-bar');
  const disposers = [];

  const reveal = (timed) => {
    overlay.classList.add('jevitor-revealed');
    article.classList.add('jevitor-revealed');
    hooks.onBypass?.(article);
    if (timed) {
      const t = setTimeout(() => {
        overlay.classList.remove('jevitor-revealed');
        article.classList.remove('jevitor-revealed');
      }, friction.revealSeconds * 1000);
      disposers.push(() => clearTimeout(t));
    }
  };

  if (friction.mode === 'hold' || friction.mode === 'timed') {
    const need = friction.holdSeconds * 1000;
    let raf = 0;
    let start = 0;
    const tick = () => {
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
      cancelAnimationFrame(raf);
      if (bar) bar.style.width = '0%';
    };
    const down = (e) => {
      e.preventDefault();
      start = performance.now();
      raf = requestAnimationFrame(tick);
    };
    btn.addEventListener('pointerdown', down);
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      btn.addEventListener(ev, reset);
    }
    disposers.push(() => {
      btn.removeEventListener('pointerdown', down);
      cancelAnimationFrame(raf);
    });
  } else if (friction.mode === 'delay') {
    const onClick = () => {
      btn.disabled = true;
      let left = friction.delaySeconds;
      btn.textContent = `Revealing in ${left}… (look away, breathe)`;
      const t = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(t);
          reveal(false);
        } else {
          btn.textContent = `Revealing in ${left}… (look away, breathe)`;
        }
      }, 1000);
      disposers.push(() => clearInterval(t));
    };
    btn.addEventListener('click', onClick, { once: true });
    disposers.push(() => btn.removeEventListener('click', onClick));
  } else {
    // confirm: two deliberate taps with an arming step.
    let armed = false;
    const onClick = () => {
      if (!armed) {
        armed = true;
        btn.textContent = 'Are you sure? Tap again to reveal.';
        btn.classList.add('jevitor-armed');
        const t = setTimeout(() => {
          armed = false;
          btn.classList.remove('jevitor-armed');
          btn.textContent = hint;
        }, 6000);
        disposers.push(() => clearTimeout(t));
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
  const swallow = (e) => e.stopPropagation();
  overlay.addEventListener('click', swallow);
  disposers.push(() => overlay.removeEventListener('click', swallow));

  article.appendChild(overlay);
  return () => {
    disposers.forEach((d) => {
      try { d(); } catch { /* ignore */ }
    });
    overlay.remove();
  };
}

export function unmountOverlay(article) {
  article.querySelectorAll(':scope > .jevitor-overlay').forEach((n) => n.remove());
  article.classList.remove('jevitor-revealed');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
