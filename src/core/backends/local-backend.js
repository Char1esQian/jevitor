/**
 * Local heuristic zero-shot backend (ultra-light fallback tier).
 *
 * Zero weights, fully private, instant. Crude by design — it exists so the
 * extension works with no downloads and no daemons. The self-contained
 * embedding tier (offscreen) and Ollama GPU tier beat it; see
 * docs/ARCHITECTURE.md.
 *
 * Method: for each category, score = 0.6 * tokenOverlap(post, name+desc)
 * + 0.4 * cueHits(post, archetype lexicon), passed through a sigmoid so
 * outputs spread across [0,1] and thresholds behave monotonically.
 */

import { BackendName, clamp01 } from '../types.js';
import { tokenSet, overlapScore, archetypeOf, cueScore, hasStrongCue, calibrateHeuristic } from '../scoring.js';

export class LocalHeuristicBackend {
  constructor() {
    this.name = BackendName.LOCAL_HEURISTIC;
    this._loaded = true;
  }
  async ensureLoaded() {}
  async release() {}

  /**
   * @param {import('../types.js').ContentInput} input
   * @param {import('../types.js').UserCategory[]} categories
   */
  async classify(input, categories) {
    const t0 = performance.now ? performance.now() : Date.now();
    const text = String(input?.text || '');
    const textLower = text.toLowerCase();
    const postTokens = tokenSet(text);

    const scores = (categories || []).map((cat) => {
      const catTokens = tokenSet(`${cat.name} ${cat.description}`);
      const ov = overlapScore(postTokens, catTokens);
      const arch = archetypeOf(cat);
      const cue = cueScore(textLower, arch);
      // A near-certain vocabulary hit floors the blend at blocking level —
      // explicit porn vocabulary IS the category, no overlap needed.
      const blend = arch ? Math.max(0.6 * ov + 0.4 * cue, hasStrongCue(textLower, arch) ? 0.45 : 0) : ov;
      return { categoryId: cat.id, name: cat.name, probability: calibrateHeuristic(blend) };
    });

    const t1 = performance.now ? performance.now() : Date.now();
    return { scores, backend: this.name, latencyMs: Math.max(0, t1 - t0) };
  }
}

/**
 * Upgrade hook for a real embedding backend (Transformers.js / ONNX).
 *
 * IMPLEMENTED — see `src/core/backends/embedding-backend.js` + the offscreen
 * document. This stub stays for API history; use OffscreenEmbeddingBackend.
 */
export class EmbeddingScorer {
  constructor() {
    this.name = BackendName.LOCAL_EMBEDDING;
    this.ready = false;
    this.fallback = new LocalHeuristicBackend();
  }
  async ensureLoaded() {
    this.ready = false;
  }
  async release() {
    this.ready = false;
  }
  async classify(input, categories) {
    const res = await this.fallback.classify(input, categories);
    return { ...res, backend: this.ready ? this.name : this.fallback.name };
  }
}
