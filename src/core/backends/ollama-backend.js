/**
 * Ollama local backend: higher-quality GPU decision model via Ollama's
 * native API (default: qwen3:8b Q4_K_M, ~5.2 GB VRAM on a 16 GB card).
 *
 * - Fully local: post text goes to http://localhost:11434, never the cloud.
 * - `think: false` (qwen3 is a thinking model; reasoning tokens would just
 *   add latency for a JSON scoring task).
 * - `format: 'json'` enforces valid JSON; parser still defensively strips
 *   <think> blocks and code fences.
 * - `num_ctx: 2048` keeps the KV cache ≈0.3 GB — posts are short.
 * - `unload()` evicts the model (keep_alive: 0) → VRAM/RAM freed early.
 *   Ollama also auto-evicts after `keepAlive` of inactivity (default '5m').
 *
 * Implements the same DecisionBackend interface as the other backends, so
 * categories + thresholds work unchanged. On any failure the caller should
 * fall back to LocalHeuristicBackend — the feed must never break.
 */

import { clamp01 } from '../types.js';
import { buildPrompt } from './cloud-backend.js';

export const OLLAMA_DEFAULT_HOST = 'http://localhost:11434';
export const OLLAMA_DEFAULT_MODEL = 'qwen3:8b';
export const OLLAMA_CLASSIFY_TIMEOUT_MS = 120000;

export class OllamaBackend {
  /**
   * @param {{ host?: string, model?: string, keepAlive?: string, numCtx?: number,
   *   fetchImpl?: typeof fetch, timeoutMs?: number }} opts
   */
  constructor(opts = {}) {
    this.name = 'ollama-local';
    this.host = (opts.host || OLLAMA_DEFAULT_HOST).replace(/\/+$/, '');
    this.model = opts.model || OLLAMA_DEFAULT_MODEL;
    this.keepAlive = opts.keepAlive || '5m';
    // 2048 keeps the KV cache ≈0.3 GB for an 8B model: weights (~5.2 GB) +
    // cache fit comfortably next to a busy compositor/Electron desktop.
    // The 40k model default OOMs a 16 GB card under normal desktop load.
    this.numCtx = opts.numCtx || 2048;
    this.timeoutMs = opts.timeoutMs || OLLAMA_CLASSIFY_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
  }

  configure({ host, model, keepAlive, numCtx }) {
    if (host !== undefined) this.host = String(host).replace(/\/+$/, '') || OLLAMA_DEFAULT_HOST;
    if (model !== undefined) this.model = model;
    if (keepAlive !== undefined) this.keepAlive = keepAlive;
    if (numCtx !== undefined) this.numCtx = numCtx;
  }

  async ensureLoaded() {
    // No-op by design: Ollama loads the model into VRAM on first request.
    // Explicit preloading would load a multi-GB model for nothing.
  }

  async release() {
    // Best-effort local eviction (e.g. extension suspended).
    try {
      await this.unload();
    } catch { /* already unloaded / daemon down */ }
  }

  /** True when the daemon answers at all (model may still be on disk). */
  async isReachable() {
    if (!this.fetchImpl) return false;
    try {
      const res = await this.fetchImpl(`${this.host}/api/ps`, { method: 'GET' });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Loaded models resident in RAM/VRAM right now.
   * @returns {Promise<Array<{ name: string, size: number, processor: string }>>}
   */
  async residentModels() {
    if (!this.fetchImpl) return [];
    const res = await this.fetchImpl(`${this.host}/api/ps`, { method: 'GET' });
    if (!res.ok) throw new Error(`ollama /api/ps: HTTP ${res.status}`);
    const data = await res.json();
    return (data?.models || []).map((m) => ({
      name: m.name || m.model || 'unknown',
      size: m.size || 0,
      processor: m.size_vram ? 'GPU' : 'CPU',
      sizeVram: m.size_vram || 0,
    }));
  }

  /** Is OUR model currently resident (holding RAM/VRAM)? */
  async isLoaded() {
    const models = await this.residentModels();
    return models.some((m) => m.name.startsWith(this.model) || this.model.startsWith(m.name));
  }

  /**
   * @param {import('../types.js').ContentInput} input
   * @param {import('../types.js').UserCategory[]} categories
   */
  async classify(input, categories) {
    if (!this.fetchImpl) throw new Error('ollama backend: no fetch available');
    // One retry on transient failures: the first request after a runner
    // crash/OOM can 500 while the daemon respawns it. A retryable miss
    // here would otherwise silently downgrade to the weak heuristic.
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await this._chatOnce(input, categories);
      } catch (err) {
        lastErr = err;
        if (attempt === 2 || !err?.retryable) throw err;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    throw lastErr;
  }

  async _chatOnce(input, categories) {
    const t0 = Date.now();
    const { system, user } = buildPrompt(input, categories);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), this.timeoutMs) : null;
    let res;
    try {
      res = await this.fetchImpl(`${this.host}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          think: false,
          stream: false,
          format: 'json',
          keep_alive: this.keepAlive,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          options: { temperature: 0, num_ctx: this.numCtx, num_predict: 256 },
        }),
        signal: ctrl ? ctrl.signal : undefined,
      });
    } catch (err) {
      throw retryable(`ollama /api/chat: ${err?.message || err}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res.ok) {
      const err = new Error(`ollama /api/chat: HTTP ${res.status}`);
      if (res.status >= 500) throw retryable(err.message);
      throw err;
    }
    const data = await res.json();
    const raw = data?.message?.content || '{}';
    const parsed = parseJsonDefensive(raw);
    const byName = new Map(
      (parsed.scores || []).map((s) => [String(s.name || '').toLowerCase(), clamp01(Number(s.probability))])
    );
    const scores = (categories || []).map((c) => ({
      categoryId: c.id,
      name: c.name,
      probability: byName.has(c.name.toLowerCase()) ? byName.get(c.name.toLowerCase()) : 0,
    }));
    return { scores, backend: this.name, latencyMs: Date.now() - t0 };
  }

  /**
   * Evict the model from RAM/VRAM immediately (idle release / switching away).
   * @returns {Promise<boolean>} true if the daemon acknowledged.
   */
  async unload() {
    if (!this.fetchImpl) return false;
    const res = await this.fetchImpl(`${this.host}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.model, keep_alive: 0 }),
    });
    return res.ok;
  }
}

/** Mark an error as worth one retry (transient 5xx / network, not bad input). */
function retryable(message) {
  const err = new Error(message);
  err.retryable = true;
  return err;
}

/** Parse model JSON even with <think> blocks or code fences attached. */
export function parseJsonDefensive(raw) {  let s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/g, ' ').trim();
  try {
    return JSON.parse(s);
  } catch { /* fall through */ }
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) {
    try {
      return JSON.parse(fence[1]);
    } catch { /* fall through */ }
  }
  const obj = s.match(/\{[\s\S]*\}/);
  if (obj) return JSON.parse(obj[0]);
  throw new Error('ollama backend: could not parse JSON scores');
}
