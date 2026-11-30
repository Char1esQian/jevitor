/**
 * Service worker (type: module).
 * - Seeds defaults on install.
 * - Relays classification for server-side backends (Google Decisions, Ollama
 *   local GPU, cloud BYOK) so page JS never sees keys and hosts stay
 *   allowlisted here.
 * - `jevitor:model-status` reports which local model is resident (if any).
 * - Aggregates local-only stats counters.
 * - Heartbeat alarm so idle model resources can be released.
 *
 * Fallback chain for classify: selected backend → local heuristic.
 * The feed never breaks because a daemon is down.
 */

import { loadSettings, saveSettings, isBackendActive } from '../storage/settings.js';
import { isCjkDominant } from '../core/scoring.js';
import { readEnvApiKey } from './dev-env.js';
import { CloudBackend } from '../core/backends/cloud-backend.js';
import { GoogleDecisionBackend } from '../core/backends/google-backend.js';
import { OllamaBackend } from '../core/backends/ollama-backend.js';
import { OffscreenEmbeddingBackend } from '../core/backends/embedding-backend.js';
import { LocalHeuristicBackend } from '../core/backends/local-backend.js';
import { DecisionEngine } from '../core/decision-engine.js';

const HEARTBEAT_ALARM = 'jevitor-heartbeat';
let lastActiveAt = Date.now();

/** Backends that run off-device: text leaves the browser, nothing is resident. */
const HOSTED_BACKENDS = new Set(['google-decision', 'cloud-byok']);

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    await loadSettings(); // seeds + persists defaults
    console.info('[jevitor sw] installed, defaults seeded.');
  }
});

// Keep the worker's view of activity fresh; content pings via jevitor:stat.
try {
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 1 });
} catch { /* alarms may be unavailable in some contexts */ }

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === HEARTBEAT_ALARM) {
    const idleMin = (Date.now() - lastActiveAt) / 60000;
    if (idleMin > 5) {
      // Content-side ModelManager owns actual buffer release; the SW just
      // notes idleness so a future restart starts cold-clean.
      console.info('[jevitor sw] idle >5m, large model resources eligible for release.');
    }
  }
});

/** Minimal post shape across the SW boundary (never forwards ids/urls). */
function sanitizeInput(raw) {
  const mediaUrls = sanitizeMediaUrls(raw?.mediaUrls);
  const kinds = new Set(['none', 'image', 'video', 'unknown']);
  const mediaKind = kinds.has(raw?.mediaKind) ? raw.mediaKind : 'unknown';
  return {
    id: String(raw?.id || ''),
    site: 'x',
    text: String(raw?.text || '').slice(0, 4000),
    author: raw?.author ? String(raw.author).slice(0, 64) : undefined,
    hasMedia: Boolean(raw?.hasMedia) || mediaUrls.length > 0,
    mediaKind: mediaUrls.length > 0 || mediaKind !== 'none' ? mediaKind : 'none',
    mediaUrls,
  };
}

/**
 * Media URLs cross a trust boundary: a hostile post must not be able to make
 * Google fetch an arbitrary address (SSRF-ish request forgery) or leak a
 * tracking URL. Allow only https + X's public image CDN, max 8. The backend
 * sends at most 4 of them; the rest are counted so a post with more media
 * than the model saw is not waved through.
 * @param {unknown} list
 * @returns {string[]}
 */
function sanitizeMediaUrls(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    try {
      const u = new URL(String(raw));
      if (u.protocol !== 'https:') continue;
      if (u.hostname !== 'pbs.twimg.com') continue;
      // Avatars, banners, emoji and hashflags are UI, never post content.
      if (/^\/(?:profile_images|profile_banners|emoji|hashflags)\//i.test(u.pathname)) continue;
      if (u.href.length > 1024) continue;
      if (!out.includes(u.href)) out.push(u.href);
    } catch { /* not a URL: skip */ }
  }
  return out.slice(0, 8);
}

/** Google config with the `.env` key as a fallback for unpacked installs. */
async function googleConfig(settings) {
  const cfg = { ...(settings.google || {}) };
  if (!cfg.apiKey) {
    try {
      cfg.apiKey = await readEnvApiKey();
    } catch { /* file absent → stays unconfigured */ }
  }
  return cfg;
}

/** Apply the user's media opt-out before the post leaves the device. */
function applyMediaPolicy(input, settings) {
  if (settings.google?.sendMedia !== false) return input;
  return { ...input, mediaUrls: [] };
}

async function classifyLocalFallback(input, settings) {
  const local = new LocalHeuristicBackend();
  const engine = new DecisionEngine(local);
  const { result } = await engine.decide(input, settings.categories);
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (!msg || typeof msg.type !== 'string') {
      sendResponse({ ok: false, error: 'bad message' });
      return;
    }

    if (msg.type === 'jevitor:classify') {
      lastActiveAt = Date.now();
      const settings = await loadSettings();
      if (!isBackendActive(settings)) {
        sendResponse({ ok: false, error: 'filtering is off (master switch)' });
        return;
      }
      const enabledCats = settings.categories.filter((c) => c.enabled !== false);
      const input = sanitizeInput(msg.input);

      // Local-heuristic path runs in the content script; the SW only relays
      // server-side or offscreen backends. If the content script asks anyway,
      // answer local.
      if (settings.backend === 'local-heuristic' && !isCjkDominant(input.text)) {
        sendResponse({ ok: false, error: 'local backend runs in-page' });
        return;
      }

      // CJK text defeats the English-only local tiers, so it gets a
      // multilingual brain: hosted tiers score it directly, otherwise Ollama
      // goes first with the CJK-capable heuristic as fallback. The panel shows
      // which backend actually scored.
      if (settings.backend === 'ollama-local' ||
          (isCjkDominant(input.text) && !HOSTED_BACKENDS.has(settings.backend))) {
        const ollama = new OllamaBackend(settings.ollama);
        try {
          const result = await ollama.classify(input, enabledCats);
          sendResponse({ ok: true, result });
          return;
        } catch (err) {
          console.warn('[jevitor sw] ollama classify failed, continuing to tier handling:', err);
          if (settings.backend === 'ollama-local' || settings.backend === 'local-heuristic') {
            try {
              const result = await classifyLocalFallback(input, settings);
              sendResponse({ ok: true, result, fallback: 'local-heuristic' });
            } catch (err2) {
              sendResponse({ ok: false, error: String(err2?.message || err2) });
            }
            return;
          }
          // embedding tier: fall through to the offscreen branch below.
        }
      }

      if (settings.backend === 'local-embedding') {
        // Self-contained tier: ONNX in the offscreen doc, no daemon, no cloud.
        const emb = new OffscreenEmbeddingBackend();
        try {
          const result = await emb.classify(input, enabledCats);
          sendResponse({ ok: true, result });
        } catch (err) {
          console.warn('[jevitor sw] embedding classify failed, falling back to local:', err);
          try {
            const result = await classifyLocalFallback(input, settings);
            sendResponse({ ok: true, result, fallback: 'local-heuristic' });
          } catch (err2) {
            sendResponse({ ok: false, error: String(err2?.message || err2) });
          }
        }
        return;
      }

      if (settings.backend === 'google-decision') {
        // Hosted decision model: one request scores every category, no text
        // generation, no local weights. Sent: sanitized post text, plus the
        // attached image URLs when the user allows media.
        const google = new GoogleDecisionBackend(await googleConfig(settings));
        if (!google.isConfigured) {
          try {
            const result = await classifyLocalFallback(input, settings);
            sendResponse({
              ok: true,
              result: settings.google?.sendMedia === false ? { ...result, mediaOff: true } : result,
              fallback: 'local-heuristic',
              note: 'google decisions not configured (add an API key in Options or .env)',
            });
          } catch (err2) {
            sendResponse({ ok: false, error: String(err2?.message || err2) });
          }
          return;
        }
        try {
          const mediaOff = settings.google?.sendMedia === false;
          const result = await google.classify(applyMediaPolicy(input, settings), enabledCats);
          // Tell the panel why images were ignored: user opt-out, not failure.
          sendResponse({ ok: true, result: mediaOff ? { ...result, mediaOff: true } : result });
        } catch (err) {
          console.warn('[jevitor sw] google decisions failed, falling back to local:', err);
          try {
            const result = await classifyLocalFallback(input, settings);
            sendResponse({
              ok: true,
              result: err?.mediaRefused ? { ...result, mediaRefused: true } : result,
              fallback: 'local-heuristic',
              fallbackError: String(err?.message || err),
            });
          } catch (err2) {
            sendResponse({ ok: false, error: String(err2?.message || err2) });
          }
        }
        return;
      }

      if (settings.backend === 'cloud-byok') {
        const cloud = new CloudBackend(settings.cloud);
        if (!cloud.isConfigured) {
          sendResponse({ ok: false, error: 'cloud backend not configured (baseUrl/apiKey/model)' });
          return;
        }
        try {
          const result = await cloud.classify(input, enabledCats);
          sendResponse({ ok: true, result });
        } catch (err) {
          console.warn('[jevitor sw] cloud classify failed, falling back to local:', err);
          try {
            const result = await classifyLocalFallback(input, settings);
            sendResponse({ ok: true, result, fallback: 'local-heuristic' });
          } catch (err2) {
            sendResponse({ ok: false, error: String(err2?.message || err2) });
          }
        }
        return;
      }

      sendResponse({ ok: false, error: `unknown backend: ${settings.backend}` });
      return;
    }

    if (msg.type === 'jevitor:model-status') {
      // What is resident in RAM/VRAM right now?
      try {
        const settings = await loadSettings();
        const embedding = await new OffscreenEmbeddingBackend().status();
        const ollama = new OllamaBackend(settings.ollama);
        const reachable = await ollama.isReachable();
        const resident = reachable ? await ollama.residentModels() : [];
        const hosted = HOSTED_BACKENDS.has(settings.backend);
        const configured = !hosted
          ? true
          : settings.backend === 'google-decision'
            ? Boolean((await googleConfig(settings)).apiKey)
            : Boolean(settings.cloud.baseUrl && settings.cloud.apiKey);
        const selectedModel =
          settings.backend === 'google-decision' ? settings.google.model
          : settings.backend === 'cloud-byok' ? settings.cloud.model
          : settings.ollama.model;
        sendResponse({
          ok: true,
          reachable,
          resident,
          embedding,
          hosted,
          configured,
          oursLoaded: resident.some(
            (m) => m.name.startsWith(settings.ollama.model) || settings.ollama.model.startsWith(m.name)
          ),
          model: selectedModel,
          backend: settings.backend,
          enabled: !!settings.enabled,
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (msg.type === 'jevitor:probe-google') {
      // Options "Test key": one real request against a throwaway category, so
      // a bad key / missing model / blocked API surface shows up immediately.
      try {
        const settings = await loadSettings();
        const google = new GoogleDecisionBackend(await googleConfig(settings));
        if (!google.isConfigured) {
          sendResponse({ ok: false, error: 'add an API key first (Options, or GEMINI_API_KEY in .env)' });
          return;
        }
        const probeCat = [{
          id: 'probe',
          name: 'connectivity test',
          description: 'Any text at all matches this placeholder category.',
          threshold: 0.5,
          mode: 'block',
          enabled: true,
        }];
        const result = await google.classify(
          { id: 'probe', site: 'x', text: 'Connectivity test.', hasMedia: false, mediaKind: 'none' },
          probeCat
        );
        sendResponse({
          ok: true,
          latencyMs: result.latencyMs,
          model: google.model,
          probability: result.scores[0]?.probability ?? null,
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (msg.type === 'jevitor:stat') {
      lastActiveAt = Date.now();
      try {
        const settings = await loadSettings();
        if (msg.key === 'seen') settings.stats.postsSeen += 1;
        else if (msg.key === 'filtered') {
          settings.stats.postsFiltered += 1;
          settings.stats.charsHidden += Number(msg.chars || 0);
          if (msg.category) {
            settings.stats.byCategory[msg.category] =
              (settings.stats.byCategory[msg.category] || 0) + 1;
          }
        } else if (msg.key === 'bypass') settings.stats.bypasses += 1;
        else if (msg.key === 'notInterested') {
          settings.stats.notInterested = (settings.stats.notInterested || 0) + 1;
        }
        await saveSettings(settings);
        sendResponse({ ok: true, stats: settings.stats });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
      return;
    }
    if (msg.type === 'jevitor:status') {
      sendResponse({ ok: true, idleMin: (Date.now() - lastActiveAt) / 60000 });
      return;
    }
    sendResponse({ ok: false, error: `unknown type: ${msg.type}` });
  })();
  return true; // async response
});
