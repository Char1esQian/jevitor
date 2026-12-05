/**
 * BYOK cloud backend: any OpenAI-compatible /chat/completions endpoint.
 * (Jev-compatible, OpenAI, Ollama, vLLM, …)
 *
 * Privacy: enabling this backend sends post text to YOUR configured endpoint.
 * The prompt includes the author handle. The key lives in
 * chrome.storage.local; requests go through the service worker so page JS
 * never sees the key. The extension must hold an optional host permission
 * for that origin (requested when the base URL is saved).
 *
 * In content-script contexts without SW access (or in Node tests), pass a
 * custom `fetchImpl` + credentials directly.
 */

import { BackendName, clamp01 } from '../types.js';

export const CLOUD_TIMEOUT_MS = 15000;

export function buildPrompt(input, categories) {
  const lines = (categories || []).map(
    (c, i) => `${i + 1}. "${c.name}": ${c.description || '(no description)'}`
  );
  return {
    system:
      'You are Jevitor, a personal content classifier. Score the post against EACH user category ' +
      'independently as a probability 0..1 (1 = squarely matches). ' +
      'Respond with STRICT JSON only: {"scores":[{"name": <exact category name>, "probability": <0..1>}]}. ' +
      'No markdown, no commentary.',
    user: `Categories:\n${lines.join('\n')}\n\nPost by ${input.author || 'unknown'}:\n"""${input.text}"""`,
  };
}

export class CloudBackend {
  /**
   * @param {{ baseUrl?: string, apiKey?: string, model?: string,
   *   fetchImpl?: typeof fetch }} opts
   */
  constructor(opts = {}) {
    this.name = BackendName.CLOUD_BYOK;
    this.baseUrl = (opts.baseUrl || '').replace(/\/+$/, '');
    this.apiKey = opts.apiKey || '';
    this.model = opts.model || 'jev-1';
    this.fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
  }

  /** Update credentials at runtime (options page saves them). */
  configure({ baseUrl, apiKey, model }) {
    if (baseUrl !== undefined) this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    if (apiKey !== undefined) this.apiKey = apiKey;
    if (model !== undefined) this.model = model;
  }

  get isConfigured() {
    return Boolean(this.baseUrl && this.apiKey && this.model);
  }

  async ensureLoaded() {}
  async release() {}

  /**
   * @param {import('../types.js').ContentInput} input
   * @param {import('../types.js').UserCategory[]} categories
   */
  async classify(input, categories) {
    const t0 = Date.now();
    if (!this.fetchImpl) throw new Error('cloud backend: no fetch available');
    if (!this.isConfigured) throw new Error('cloud backend: missing baseUrl/apiKey/model');

    const { system, user } = buildPrompt(input, categories);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), CLOUD_TIMEOUT_MS) : null;
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!res.ok) throw new Error(`cloud backend: HTTP ${res.status}`);
      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content || '{}';
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        const m = String(raw).match(/\{[\s\S]*\}/);
        parsed = JSON.parse(m ? m[0] : '{}');
      }
      const byName = new Map(
        (parsed.scores || []).map((s) => [String(s.name || '').toLowerCase(), clamp01(Number(s.probability))])
      );
      const scores = (categories || []).map((c) => ({
        categoryId: c.id,
        name: c.name,
        probability: byName.has(c.name.toLowerCase()) ? byName.get(c.name.toLowerCase()) : 0,
      }));
      return { scores, backend: this.name, latencyMs: Date.now() - t0 };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
