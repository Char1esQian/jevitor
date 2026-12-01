/** Personal iPhone profile: hosted Google decisions and local fallback only. */
import { loadSettings, saveSettings, isBackendActive } from '../storage/settings.js';
import { GoogleDecisionBackend } from '../core/backends/google-backend.js';
import { LocalHeuristicBackend } from '../core/backends/local-backend.js';
import { sanitizePostInput } from './input-sanitizer.js';

const local = new LocalHeuristicBackend();
// Serialize concurrent stat messages so their counter updates stay ordered.
let statQueue = Promise.resolve();

chrome.runtime.onInstalled.addListener(() => { void loadSettings(); });
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (!message?.type?.startsWith('jevitor:')) return false;
  handle(message).then(reply, error => reply({ ok: false, error: String(error?.message || error) }));
  return true;
});

async function handle(message) {
  if (message.type === 'jevitor:stat') {
    const operation = statQueue.then(async () => {
      const settings = await loadSettings();
      const stats = settings.stats;
      if (message.key === 'seen') stats.postsSeen++;
      if (message.key === 'filtered') {
        stats.postsFiltered++;
        stats.charsHidden += Number(message.chars) || 0;
        if (message.category) stats.byCategory[message.category] = (stats.byCategory[message.category] || 0) + 1;
      }
      if (message.key === 'bypass') stats.bypasses++;
      if (message.key === 'notInterested') stats.notInterested++;
      await saveSettings(settings);
      return { ok: true, stats };
    });
    statQueue = operation.catch(() => {});
    return operation;
  }
  const settings = await loadSettings();
  const google = new GoogleDecisionBackend(settings.google);
  if (message.type === 'jevitor:model-status') {
    return { ok: true, enabled: settings.enabled, backend: settings.backend, hosted: settings.backend === 'google-decision',
      configured: settings.backend !== 'google-decision' || google.isConfigured, model: settings.google.model,
      reachable: false, resident: [], oursLoaded: false, embedding: { state: 'unsupported' } };
  }
  if (message.type === 'jevitor:probe-google') {
    if (!google.isConfigured) return { ok: false, error: 'Enter your API key in Jevitor settings on this iPhone first.' };
    const result = await google.classify({ text: 'Connectivity test.', hasMedia: false, mediaKind: 'none' },
      [{ id: 'probe', name: 'connectivity test', description: 'Any text matches.', mode: 'block', threshold: 0.5 }]);
    return { ok: true, latencyMs: result.latencyMs, model: google.model, probability: result.scores[0]?.probability ?? null };
  }
  if (message.type === 'jevitor:status') return { ok: true, platform: 'ios-personal' };
  if (message.type !== 'jevitor:classify') return { ok: false, error: 'Unsupported iPhone message.' };
  if (!isBackendActive(settings)) return { ok: false, error: 'Filtering is off.' };
  const input = sanitizePostInput(message.input);
  const categories = settings.categories.filter(category => category.enabled !== false);
  const mediaOff = settings.google.sendMedia === false;
  if (settings.backend === 'google-decision' && google.isConfigured) {
    try {
      const result = await google.classify(mediaOff ? { ...input, mediaUrls: [] } : input, categories);
      return { ok: true, result: mediaOff ? { ...result, mediaOff: true } : result };
    } catch (error) {
      const result = await local.classify(input, categories);
      return { ok: true, fallback: 'local-heuristic',
        result: { ...result, ...(error?.mediaRefused ? { mediaRefused: true } : {}), ...(mediaOff ? { mediaOff: true } : {}) } };
    }
  }
  const result = await local.classify(input, categories);
  return { ok: true, fallback: settings.backend === 'google-decision' ? 'local-heuristic' : undefined,
    result: mediaOff ? { ...result, mediaOff: true } : result };
}
