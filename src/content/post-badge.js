/**
 * Per-post Jevitor badge: a small 🧹 injected next to the post's "…"
 * (More) menu — or the Grok affordance / action bar as fallback.
 *
 * Hover (or tap) shows a popover with the live per-category scores for
 * exactly this post, joined against the user's CURRENT categories, so
 * threshold edits are reflected immediately. If the post hasn't been
 * classified yet, hovering classifies it on demand (pulled out of the
 * batch queue so the tooltip isn't left waiting).
 *
 * The badge never interferes with the post: all pointer/click events are
 * stopped before X's delegated handlers see them.
 */

import { scoreRows, renderScoresPanel, mediaNoteFor, mediaSummary, backendLabel } from './scores-panel.js';
import { findGrokButton, findPostMoreButton, ownsNode } from '../sites/x-dom.js';

const BADGE_FLAG = 'jevitorBadge';
const HIDE_DELAY_MS = 300;

let openPanel = null; // { key, panel, hideTimer }
let globalListenersInstalled = false;

function installGlobalListeners() {
  if (globalListenersInstalled) return;
  globalListenersInstalled = true;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePanel();
  });
  // A scrolling feed would detach a fixed panel from its post — just close it.
  document.addEventListener('scroll', () => closePanel(), { capture: true, passive: true });
}

export function closePanel() {
  if (!openPanel) return;
  if (openPanel.hideTimer) clearTimeout(openPanel.hideTimer);
  openPanel.panel.remove();
  openPanel = null;
}

/**
 * Where to put the badge. X's most stable hook is the "…" More menu
 * (data-testid="caret"); Grok's affordance is found by aria-label; the
 * action-bar group is the last-resort fallback.
 * @param {Element} article
 * @returns {{ parent: Element, before: Element | null } | null}
 */
export function findAnchor(article) {
  const caret = findPostMoreButton(article) || article.querySelector('[data-testid="caret"]');
  if (caret) {
    const clickable = caret.closest('div[role="button"], button, a') || caret;
    if (clickable.parentElement) return { parent: clickable.parentElement, before: clickable };
  }
  const grok = findGrokButton(article);
  if (grok && grok.parentElement) {
    return { parent: grok.parentElement, before: grok.nextSibling instanceof Element ? grok.nextSibling : null };
  }
  const group = [...article.querySelectorAll('div[role="group"]')]
    .find((el) => ownsNode(article, el));
  if (group) return { parent: group, before: null };
  return null;
}

/**
 * @param {Element} article - tweet root.
 * @param {{ key: string,
 *   getRecord: (key: string) => { result: any, verdict: any } | null,
 *   ensureScores: (key: string) => Promise<any>,
 *   getCategories: () => any[], isActive: () => boolean }} ctx
 */
export function mountBadge(article, ctx) {
  installGlobalListeners();
  if (article.dataset[BADGE_FLAG]) return null;
  const anchor = findAnchor(article);
  if (!anchor) return null;
  article.dataset[BADGE_FLAG] = '1';

  const btn = document.createElement('button');
  btn.className = 'jevitor-badge jevitor-st-pending';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Jevitor: show per-category scores for this post');
  btn.title = 'Jevitor scores';
  btn.innerHTML = '<span aria-hidden="true">🧹</span><span class="jevitor-dot" aria-hidden="true"></span>';

  // Keep X's delegated click-to-open-status away from our button.
  for (const ev of ['pointerdown', 'mousedown', 'click']) {
    btn.addEventListener(ev, (e) => e.stopPropagation());
  }
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openPanel && openPanel.key === ctx.key) closePanel();
    else void showPanel(btn, ctx);
  });
  btn.addEventListener('mouseenter', () => {
    if (openPanel && openPanel.key === ctx.key) {
      if (openPanel.hideTimer) clearTimeout(openPanel.hideTimer);
      return;
    }
    void showPanel(btn, ctx);
  });
  btn.addEventListener('mouseleave', () => scheduleHide());

  anchor.parent.insertBefore(btn, anchor.before);
  article._jevitorBadge = btn;
  refreshBadge(article, ctx);
  return btn;
}

/** Update dot state + live-refresh an open panel for this post. */
export function refreshBadge(article, ctx) {
  const btn = article._jevitorBadge;
  if (!btn) return;
  const rec = ctx.getRecord(ctx.key);
  const state = !rec ? 'pending' : rec.verdict?.filtered ? 'filtered' : 'allowed';
  btn.classList.remove('jevitor-st-pending', 'jevitor-st-allowed', 'jevitor-st-filtered');
  btn.classList.add(`jevitor-st-${state}`);
  if (openPanel && openPanel.key === ctx.key) renderIntoPanel(ctx);
}

function scheduleHide() {
  if (!openPanel) return;
  if (openPanel.hideTimer) clearTimeout(openPanel.hideTimer);
  openPanel.hideTimer = setTimeout(() => closePanel(), HIDE_DELAY_MS);
}

async function showPanel(btn, ctx) {
  closePanel();
  const panel = document.createElement('div');
  panel.className = 'jevitor-tipwrap';
  panel.addEventListener('mouseenter', () => {
    if (openPanel && openPanel.hideTimer) clearTimeout(openPanel.hideTimer);
  });
  panel.addEventListener('mouseleave', () => scheduleHide());
  // Panel lives on <body> (outside the article) so overlay/filter CSS
  // and X's row handlers can't touch it.
  document.body.appendChild(panel);
  openPanel = { key: ctx.key, panel, hideTimer: 0 };
  positionPanel(btn, panel);
  renderIntoPanel(ctx);
  // On-demand: hovered faster than the batch — classify now, panel updates.
  try {
    await ctx.ensureScores(ctx.key);
  } catch { /* panel keeps whatever it has */ }
  if (openPanel && openPanel.key === ctx.key) renderIntoPanel(ctx);
}

function renderIntoPanel(ctx) {
  if (!openPanel || openPanel.key !== ctx.key) return;
  openPanel.panel.innerHTML = '';
  const rec = ctx.getRecord(ctx.key);
  let view;
  if (rec?.result && (rec.result.scores || []).length > 0) {
    view = {
      title: `Per-category scores · ${backendLabel(rec.result.backend)}${mediaSummary(rec.result)}`,
      rows: scoreRows(rec.result, ctx.getCategories()),
      verdict: rec.verdict,
    };
  } else if (rec?.verdict) {
    // Decided without model scores (feedback exception / media safety hold).
    view = {
      title: 'Per-category scores',
      rows: [],
      verdict: rec.verdict,
      note: rec.result?.backend === 'media-guard'
        ? 'Held because the attached image could not be inspected.'
        : rec.result?.backend === 'author-allow'
        ? 'Always allowed because this author is on your allowlist. Manage authors in Jevitor settings.'
        : 'Decided from your feedback, no model scores.',
    };
  } else if (!ctx.isActive()) {
    view = { title: 'Per-category scores', rows: [], verdict: null, note: 'Filtering is off — scores resume when you turn it back on.' };
  } else {
    view = { title: 'Per-category scores', rows: [], verdict: null, note: 'Analyzing… (first model load can take a bit)' };
  }
  try {
    view.mediaNote = rec?.result?.backend === 'author-allow' ? null : mediaNoteFor(
      ctx.getInput ? ctx.getInput(ctx.key) : null,
      rec?.result || null
    );
  } catch { /* ignore */ }
  const inner = renderScoresPanel(view);
  // The dialog is the wrap itself; unwrap one level for positioning.
  inner.classList.add('jevitor-tip-float');
  openPanel.panel.appendChild(inner);
}

function positionPanel(btn, panel) {
  const r = btn.getBoundingClientRect();
  const W = 264;
  const H = 320; // estimate; panel is fixed so overflow just clamps
  let left = Math.min(Math.max(8, r.left - W / 2), window.innerWidth - W - 8);
  let top = r.bottom + 8;
  if (top + H > window.innerHeight && r.top - H - 8 > 8) top = r.top - H - 8;
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(Math.min(top, window.innerHeight - 120))}px`;
}
