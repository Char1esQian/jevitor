/**
 * Optional host permissions for backends that are not granted at install.
 *
 * x.com, twitter.com, and generativelanguage.googleapis.com stay required.
 * Hugging Face, Ollama, and a user-supplied BYOK origin are requested from
 * the options page when that backend is selected or its URL is saved.
 */

export const EMBEDDING_ORIGINS = Object.freeze([
  'https://huggingface.co/*',
  'https://*.huggingface.co/*',
]);

export const DEFAULT_OLLAMA_ORIGIN = 'http://localhost:11434/*';

/** Match pattern for one http(s) origin, or '' when Chrome cannot be asked. */
export function originPattern(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (!url.hostname || url.username || url.password) return '';
  return `${url.protocol}//${url.host}/*`;
}

/**
 * Origins to request for this backend. Empty means no prompt.
 * @param {string} backend
 * @param {{ ollama?: { host?: string }, cloud?: { baseUrl?: string } }} [settings]
 * @returns {string[]}
 */
export function originsForBackend(backend, settings = {}) {
  if (backend === 'local-embedding') return [...EMBEDDING_ORIGINS];
  if (backend === 'ollama-local') {
    const pattern = originPattern(settings?.ollama?.host || 'http://localhost:11434');
    return pattern ? [pattern] : [];
  }
  if (backend === 'cloud-byok') {
    const pattern = originPattern(settings?.cloud?.baseUrl);
    return pattern ? [pattern] : [];
  }
  return [];
}

/** Short options-page explanation when access is still missing. */
export function hostAccessHint(backend, origins = []) {
  if (backend === 'local-embedding') {
    return 'Local embeddings need access to huggingface.co to download model weights once. Allow only that host.';
  }
  if (backend === 'ollama-local') {
    const host = origins[0] || DEFAULT_OLLAMA_ORIGIN;
    return `Ollama needs access to ${host}. Until you allow it, the feed stays on the local heuristic.`;
  }
  if (backend === 'cloud-byok') {
    if (!origins[0]) return 'Enter an http(s) base URL. Saving it asks Chrome for access to that site only.';
    return `BYOK needs access to ${origins[0]}. Until you allow it, requests to that endpoint cannot run.`;
  }
  return '';
}

/**
 * Ask Chrome for these origins during a user gesture.
 * Resolves false when the API is missing or the user denies the prompt.
 * Already-granted origins resolve true without a prompt.
 * @param {string[]} origins
 * @returns {Promise<boolean>}
 */
export function requestHostAccess(origins) {
  if (!origins || origins.length === 0) return Promise.resolve(true);
  try {
    if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.request !== 'function') {
      return Promise.resolve(false);
    }
    // Call request in this turn so the click or change event still counts
    // as the user gesture Chrome requires.
    return Promise.resolve(chrome.permissions.request({ origins })).then(
      (granted) => granted !== false,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

/**
 * True when every origin is already granted.
 * Also true when there is nothing to ask, or when this page has no
 * permissions API (tests, Safari personal build) so the UI does not
 * invent a missing prompt.
 * @param {string[]} origins
 * @returns {Promise<boolean>}
 */
export async function hasHostAccess(origins) {
  if (!origins || origins.length === 0) return true;
  try {
    if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.contains !== 'function') {
      return true;
    }
    return Boolean(await chrome.permissions.contains({ origins }));
  } catch {
    return true;
  }
}
