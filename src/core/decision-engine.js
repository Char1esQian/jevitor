/**
 * DecisionEngine: backend-agnostic policy.
 * Compares per-category probabilities against user thresholds.
 * Preserve-mode categories veto blocks (user explicitly wants them).
 */

import { clamp01 } from './types.js';

export class DecisionEngine {
  /** @param {import('./types.js').DecisionBackend} backend */
  constructor(backend) {
    this.backend = backend;
  }

  setBackend(backend) {
    this.backend = backend;
  }

  /**
   * @param {import('./types.js').ContentInput} input
   * @param {import('./types.js').UserCategory[]} categories
   * @returns {Promise<{ result: import('./types.js').DecisionResult,
   *   verdict: import('./types.js').FilterVerdict }>}
   */
  async decide(input, categories) {
    const enabled = (categories || []).filter((c) => c && c.enabled !== false);
    const hasMedia = Array.isArray(input?.mediaUrls) && input.mediaUrls.length > 0;
    const hasText = Boolean(input?.text && input.text.trim());
    // Media-only posts are legitimate input for multimodal backends, so an
    // empty caption alone is not a reason to skip classification.
    if (!input || (!hasText && !hasMedia) || enabled.length === 0) {
      return {
        result: { scores: [], backend: this.backend?.name || 'none', latencyMs: 0 },
        verdict: { filtered: false, triggered: [], preservedBy: null, top: null },
      };
    }
    if (this.backend && typeof this.backend.ensureLoaded === 'function') {
      await this.backend.ensureLoaded();
    }
    const result = await this.backend.classify(input, enabled);
    return { result, verdict: DecisionEngine.applyPolicy(result, enabled) };
  }

  /**
   * Pure policy step — easily unit-testable, no I/O.
   * @param {import('./types.js').DecisionResult} result
   * @param {import('./types.js').UserCategory[]} categories
   * @returns {import('./types.js').FilterVerdict}
   */
  static applyPolicy(result, categories) {
    const byId = new Map((result?.scores || []).map((s) => [s.categoryId, s]));
    /** @type {import('./types.js').CategoryScore[]} */
    const triggered = [];
    /** @type {import('./types.js').CategoryScore|null} */
    let top = null;

    for (const cat of categories || []) {
      if (!cat || cat.enabled === false || (cat.mode || 'block') !== 'block') continue;
      const s = byId.get(cat.id);
      if (!s) continue;
      const p = clamp01(s.probability);
      if (!top || p > top.probability) top = { ...s, probability: p };
      if (p >= (cat.threshold ?? 0.75)) triggered.push({ ...s, probability: p });
    }
    triggered.sort((a, b) => b.probability - a.probability);

    // Preserve veto: any preserve category at/over its threshold cancels the block.
    /** @type {import('./types.js').CategoryScore|null} */
    let preservedBy = null;
    for (const cat of categories || []) {
      if (!cat || cat.enabled === false || cat.mode !== 'preserve') continue;
      const s = byId.get(cat.id);
      if (!s) continue;
      if (clamp01(s.probability) >= (cat.threshold ?? 0.6)) {
        preservedBy = { ...s, probability: clamp01(s.probability) };
        break;
      }
    }

    return {
      filtered: triggered.length > 0 && !preservedBy,
      triggered: preservedBy ? [] : triggered,
      preservedBy,
      top,
    };
  }
}
