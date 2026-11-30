/**
 * Optional dev convenience: read GEMINI_API_KEY from a `.env` file that ships
 * next to manifest.json (unpacked installs only).
 *
 * Why this is a fallback, not the main path:
 * - Chrome extensions cannot read arbitrary files on disk, only their own
 *   package. So this works because the repo folder IS the extension.
 * - The Options page key lives in chrome.storage.local and WINS when set.
 * - A missing/blocked file is normal: callers get '' and fall back to Options.
 *
 * Cached briefly so a feed burst does not re-fetch the file per post; editing
 * `.env` takes effect after a reload (or ~30 s of worker time).
 */

const CANDIDATES = ['.env', 'env.local', 'jevitor.env'];
const CACHE_MS = 30000;

/** @type {{ at: number, key: string }} */
let cache = { at: 0, key: '' };

/**
 * @param {{ force?: boolean, fetchImpl?: typeof fetch, maxAgeMs?: number }} [opts]
 * @returns {Promise<string>} API key or '' when unavailable.
 */
export async function readEnvApiKey(opts = {}) {
  const maxAge = opts.maxAgeMs ?? CACHE_MS;
  if (!opts.force && Date.now() - cache.at < maxAge) return cache.key;

  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
  const base = typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : '';
  if (!fetchImpl || !base) {
    cache = { at: Date.now(), key: '' };
    return '';
  }

  for (const name of CANDIDATES) {
    try {
      const res = await fetchImpl(`${base}${name}`, { cache: 'no-store' });
      if (!res.ok) continue;
      const key = parseEnvKey(await res.text(), 'GEMINI_API_KEY');
      if (key) {
        cache = { at: Date.now(), key };
        return key;
      }
    } catch {
      // File absent (fetch throws) or blocked: try the next candidate.
    }
  }
  cache = { at: Date.now(), key: '' };
  return '';
}

/** KEY=VALUE parser shared by the extension (mirrors scripts/env.mjs). */
export function parseEnvKey(text, name) {
  const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*)$`, 'm');
  const m = String(text || '').match(re);
  if (!m) return '';
  let value = m[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return value;
}
