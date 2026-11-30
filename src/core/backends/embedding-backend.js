/**
 * Self-contained embedding backend (SW-side client).
 *
 * The actual ONNX inference runs in the offscreen document (the MV3-correct
 * home for WASM + IndexedDB weight cache — service workers get killed
 * mid-load). This class implements DecisionBackend by messaging it:
 *
 *   content → SW (jevitor:classify) → offscreen (jevitor:embed-classify)
 *
 * - No Ollama, no cloud, no separate process. First use downloads ~25 MB
 *   (quantized MiniLM + tokenizer) from Hugging Face, cached in IndexedDB.
 * - CPU only (WASM SIMD, pinned `wasm` device): ~100–250 MB RAM while loaded,
 *   no VRAM. `release()` disposes it + closes the document when idle.
 * - Any failure → caller falls back to the heuristic. Feed never breaks.
 */

import { BackendName } from '../types.js';

export const EMBEDDING_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const EMBEDDING_TIMEOUT_MS = 180000;

export class OffscreenEmbeddingBackend {
  /** @param {{ timeoutMs?: number }} opts */
  constructor(opts = {}) {
    this.name = BackendName.LOCAL_EMBEDDING;
    this.model = EMBEDDING_MODEL_ID;
    this.timeoutMs = opts.timeoutMs || EMBEDDING_TIMEOUT_MS;
  }

  /** Create the offscreen document if missing (idempotent). */
  async ensureLoaded() {
    if (typeof chrome === 'undefined' || !chrome.offscreen) {
      throw new Error('embedding backend: offscreen API unavailable (are we in-page?)');
    }
    const has = await chrome.offscreen.hasDocument();
    if (has) return;
    await chrome.offscreen.createDocument({
      url: 'src/offscreen/offscreen.html',
      reasons: ['LOCAL_STORAGE'],
      justification:
        'Run the on-device embedding model and cache its weights in IndexedDB so feed classification works without any server.',
    });
  }

  /**
   * @param {import('../types.js').ContentInput} input
   * @param {import('../types.js').UserCategory[]} categories
   */
  async classify(input, categories) {
    await this.ensureLoaded();
    const res = await this._send(
      {
        type: 'jevitor:embed-classify',
        input: { text: String(input?.text || '') },
        categories: (categories || []).map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description || '',
        })),
      },
      this.timeoutMs
    );
    if (!res || !res.ok) throw new Error(`embedding backend: ${res?.error || 'no response'}`);
    return res.result;
  }

  /** Model/download state for popup/options status lines. */
  async status() {
    try {
      if (typeof chrome === 'undefined' || !chrome.offscreen) return { state: 'unsupported' };
      if (!(await chrome.offscreen.hasDocument())) return { state: 'unloaded', model: this.model };
      const res = await this._send({ type: 'jevitor:embed-status' }, 10000);
      return res && res.ok ? res.status : { state: 'unknown', model: this.model };
    } catch {
      return { state: 'unknown', model: this.model };
    }
  }

  /** Dispose WASM memory and close the document (idle / filtering off). */
  async release() {
    try {
      if (typeof chrome === 'undefined' || !chrome.offscreen) return;
      if (await chrome.offscreen.hasDocument()) {
        try {
          await this._send({ type: 'jevitor:embed-unload' }, 10000);
        } catch { /* doc may already be gone; close anyway */ }
        await chrome.offscreen.closeDocument();
      }
    } catch { /* best effort */ }
  }

  _send(msg, timeoutMs) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error('embedding backend: timed out waiting for offscreen document'));
        }
      }, timeoutMs);
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(res);
        });
      } catch (err) {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(err);
        }
      }
    });
  }
}
