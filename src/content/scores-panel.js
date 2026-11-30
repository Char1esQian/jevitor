/**
 * Shared per-post score breakdown.
 *
 * Pure view-model builders (scoreRows, verdictText — unit-tested in Node)
 * plus a DOM renderer (renderScoresPanel — browser only) reused by:
 *  - post-badge.js hover popover (every post), and
 *  - filter-ui.js "why?" expander inside the filtered-post overlay.
 */

import { normalizeText } from '../core/types.js';

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const BACKEND_LABELS = {
  'google-decision': 'Google Decisions',
  'ollama-local': 'Ollama (local GPU)',
  'local-embedding': 'local embeddings',
  'local-heuristic': 'local heuristic',
  'cloud-byok': 'cloud BYOK',
  feedback: 'your feedback',
  'media-guard': 'media safety hold',
};

/** Human label for a backend id ('google-decision' → 'Google Decisions'). */
export function backendLabel(name) {
  return BACKEND_LABELS[name] || name || 'jevitor';
}

/**
 * Short positive diagnostic for a multimodal result. Distinguishes "the model
 * saw the photo and scored it low" from "the photo was never read" — the
 * confusion behind the original media bug.
 * @param {{ mediaAnalyzed?: boolean, mediaImages?: number,
 *   mediaDeclared?: number, mediaTruncated?: boolean } | null} result
 * @returns {string} '' when no image was analyzed.
 */
export function mediaSummary(result) {
  if (!result?.mediaAnalyzed) return '';
  const n = Number(result.mediaImages) > 0 ? Number(result.mediaImages) : 1;
  const declared = Number(result.mediaDeclared);
  const of = Number.isFinite(declared) && declared > n ? ` of ${declared}` : '';
  return ` · ${n}${of} image${n === 1 && !of ? '' : 's'} read`;
}

/**
 * Join stored scores with the user's CURRENT categories (thresholds live).
 * @param {{ scores?: Array<{ categoryId: string, name: string, probability: number }> } | null} result
 * @param {Array<{ id: string, name: string, threshold: number, mode?: string, enabled?: boolean }>} categories
 * @returns {Array<{ categoryId: string, name: string, pct: number, thr: number, over: boolean, mode: string }>}
 */
export function scoreRows(result, categories) {
  const byId = new Map((result?.scores || []).map((s) => [s.categoryId, s]));
  const rows = [];
  for (const cat of categories || []) {
    if (!cat || cat.enabled === false) continue;
    const s = byId.get(cat.id);
    if (!s) continue; // backend predates this category, or feedback-only record
    const p = Number(s.probability);
    if (!Number.isFinite(p)) continue;
    const thr = Number(cat.threshold ?? 0.75);
    rows.push({
      categoryId: cat.id,
      name: cat.name,
      pct: Math.round(p * 100),
      thr: Math.round(thr * 100),
      over: p >= thr,
      mode: cat.mode || 'block',
    });
  }
  rows.sort((a, b) => b.pct - a.pct);
  return rows;
}

/**
 * One-line verdict summary for the panel header.
 * @param {{ filtered: boolean, triggered: Array, preservedBy: any, top: any } | null} verdict
 */
export function verdictText(verdict) {
  if (!verdict) return 'Not scored yet.';
  if (verdict.filtered) {
    const t = verdict.triggered[0];
    const extra = verdict.triggered.length > 1 ? ` +${verdict.triggered.length - 1} more` : '';
    if (!t) return 'Filtered.';
    return `Filtered — ${t.name} ${Math.round(t.probability * 100)}%${extra}`;
  }
  if (verdict.preservedBy) {
    return `Allowed ✓ — kept by “${verdict.preservedBy.name}” ${Math.round(verdict.preservedBy.probability * 100)}%`;
  }
  if (verdict.top) {
    return `Allowed ✓ — top: ${verdict.top.name} ${Math.round(verdict.top.probability * 100)}% (below threshold)`;
  }
  return 'Allowed ✓ — nothing fired.';
}

/**
 * Honesty note for media-carrying posts. The Google tier reads attached
 * images, so when media was actually analyzed there is nothing to disclose.
 * Local tiers, a user opt-out, an unloaded image, and a dropped or refused
 * image only saw text — a porn clip captioned "🥵" would be under-scored, and
 * the panel says why instead of pretending. Pure (tested).
 * @param {{ hasMedia?: boolean, text?: string, mediaUrls?: string[], mediaMissing?: boolean } | null} input
 * @param {{ mediaAnalyzed?: boolean, mediaDropped?: boolean, mediaOff?: boolean,
 *   mediaRefused?: boolean, mediaMissing?: boolean, mediaImages?: number,
 *   backend?: string } | null} [result]
 * @returns {string|null}
 */
export function mediaNoteFor(input, result) {
  if (!input?.hasMedia) return null;
  if (input.mediaGated) {
    return 'X hid this media behind a sensitive-content warning, so the model saw only a blurred preview - the post is held until you reveal it.';
  }
  if (result?.mediaTruncated) {
    const n = Number(result.mediaImages) || 0;
    const d = Number(result.mediaDeclared) || 0;
    return `This post has more images than the model read (${n} of ${d}) - it is held because an unread image may be the offending one.`;
  }
  if (result?.mediaAnalyzed) return null;
  if (result?.mediaOff) {
    return 'Media analysis is off (Options → Analyze attached images) — this post was judged on its text only.';
  }
  if (result?.mediaRefused) {
    return 'The model refused to inspect this image (safety) — the post is held until you reveal it.';
  }
  if (result?.mediaDropped) {
    return 'Images could not be read by the model — this post was judged on its text only.';
  }
  const hasUrl = Array.isArray(input.mediaUrls) && input.mediaUrls.length > 0;
  if (!hasUrl || input.mediaMissing) {
    return 'X has not exposed this post’s image URL — the model saw no image, so this post was judged on its text only.';
  }
  if (normalizeText(input.text).length >= 40) return null;
  if (result?.backend && result.backend !== 'google-decision') {
    return 'Contains image/video — this backend reads text only, so media-only posts are judged weakly.';
  }
  return 'The image was attached but not sent to the model — this post was judged on its text only.';
}

/**
 * Browser-only DOM renderer. Returns an element (caller positions it).
 * @param {{ title: string, rows: ReturnType<scoreRows>, verdict: any, note?: string, mediaNote?: string }} view
 */
export function renderScoresPanel(view) {
  const el = document.createElement('div');
  el.className = 'jevitor-tip';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Jevitor per-category scores');

  const rowsHtml = view.rows.length
    ? view.rows.map((r) => `
      <div class="jevitor-row${r.over ? ' is-over' : ''}">
        <div class="jevitor-rowhead"><span class="jevitor-rname">${escapeHtml(r.name)}${r.mode === 'preserve' ? ' <span class="jevitor-keep">(keep)</span>' : ''}</span><span class="jevitor-rpct">${r.pct}%</span></div>
        <div class="jevitor-track"><div class="jevitor-fill" style="width:${Math.min(100, Math.max(0, r.pct))}%"></div><div class="jevitor-thr" style="left:${Math.min(100, Math.max(0, r.thr))}%"></div></div>
        <div class="jevitor-rsub">blocks at ${r.thr}%${r.over ? ' — over ✓' : ''}</div>
      </div>`).join('')
    : `<div class="jevitor-empty">${escapeHtml(view.note || 'No scores for current categories yet.')}</div>`;

  el.innerHTML = `
    <div class="jevitor-tiphead"><span aria-hidden="true">🧹</span> ${escapeHtml(view.title)}</div>
    <div class="jevitor-verdict${view.verdict?.filtered ? ' is-filtered' : ''}">${escapeHtml(verdictText(view.verdict))}</div>
    ${view.mediaNote ? `<div class="jevitor-medianote">⚠️ ${escapeHtml(view.mediaNote)}</div>` : ''}
    ${rowsHtml}
    <button class="jevitor-goptions" type="button">Jevitor settings →</button>`;

  const btn = el.querySelector('.jevitor-goptions');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    try {
      chrome.runtime.openOptionsPage();
    } catch { /* ignore */ }
  });
  return el;
}
