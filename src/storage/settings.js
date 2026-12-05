/**
 * Settings store: defaults, presets, CRUD, stats.
 * Backed by chrome.storage.local when available, in-memory fallback (tests).
 */

import { IS_IOS, SUPPORTED_BACKENDS } from '../platform.js';

export const STORAGE_KEY = 'jevitor.settings.v1';
export const SETTINGS_VERSION = 3;

export const PRESETS = Object.freeze({
  conservative: { label: 'Conservative', offset: 0.12 },
  balanced: { label: 'Balanced', offset: 0 },
  aggressive: { label: 'Aggressive', offset: -0.12 },
});

const DEFAULT_CATEGORIES = [
  {
    id: 'thirst',
    name: 'thirst trap',
    description:
      'Sexually explicit or pornographic posts, nude or erotic come-ons soliciting sexual attention: images or text whose primary purpose is sexual attractiveness rather than conveying useful information.',
    threshold: 0.72,
    mode: 'block',
    enabled: true,
    baseThreshold: 0.72,
  },
  {
    id: 'rage',
    name: 'ragebait',
    description:
      'Political or cultural outrage farming designed to provoke anger, dunking, pile-ons, or doomscrolling rather than inform — including insults, threats, and calls to boycott, destroy, or attack people.',
    threshold: 0.8,
    mode: 'block',
    enabled: true,
    baseThreshold: 0.8,
  },
  {
    id: 'engage',
    name: 'low-effort engagement bait',
    description:
      'Low-information posts begging for likes/replies/follows: "like if you agree", polls with no substance, chain posts demanding a comment, share, or typed word, copy-paste chains.',
    threshold: 0.8,
    mode: 'block',
    enabled: true,
    baseThreshold: 0.8,
  },
  {
    id: 'meme',
    name: 'repetitive memes',
    description: 'Recycled viral memes, POV and relatable-bait formats, sigma and brainrot copypasta with no new information.',
    threshold: 0.9,
    mode: 'block',
    enabled: true,
    baseThreshold: 0.9,
  },
  {
    id: 'useful',
    name: 'useful technical content',
    description: 'Educational, technical, or genuinely informative posts the user wants to keep.',
    threshold: 0.6,
    mode: 'preserve',
    enabled: true,
    baseThreshold: 0.6,
  },
];

/** Fresh copies of the built-in categories (for the Options reset button). */
export function defaultCategories() {
  return structuredCloneSafe(DEFAULT_CATEGORIES);
}

export function defaultSettings() {
  return {
    version: SETTINGS_VERSION,
    enabled: true,
    preset: 'balanced',
    // Hosted decision model by default: no weights, no VRAM, multilingual.
    // | 'google-decision' | 'local-embedding' | 'ollama-local'
    // | 'local-heuristic' | 'cloud-byok'
    backend: 'google-decision',
    google: {
      apiKey: '',
      model: 'gemini-decision-1',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      /** Send attached images / video thumbnails with the post (multimodal). */
      sendMedia: true,
    },
    ollama: {
      host: 'http://localhost:11434',
      model: 'qwen3:8b',
      keepAlive: '5m',
      numCtx: 2048,
    },
    cloud: { baseUrl: '', apiKey: '', model: 'jev-1' },
    friction: {
      mode: 'hold', // hold | delay | confirm | timed
      holdSeconds: 3,
      delaySeconds: 5,
      revealSeconds: 30,
    },
    // X's own "Not interested" action for strongly blocked posts. It clicks
    // X's menu in the logged-in session. Off on every platform until the
    // user opts in; the Options checkbox is the only switch.
    xFeedback: {
      auto: false,
      minScore: 0.9,
    },
    categories: structuredCloneSafe(DEFAULT_CATEGORIES),
    stats: { postsSeen: 0, postsFiltered: 0, bypasses: 0, charsHidden: 0, notInterested: 0, byCategory: {} },
    // Local-only feedback: textHash -> { action: 'block'|'allow', at }
    exceptions: {},
    allowedAuthors: [],
  };
}

function structuredCloneSafe(v) {
  if (typeof structuredClone === 'function') return structuredClone(v);
  return JSON.parse(JSON.stringify(v));
}

function storageArea() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      return chrome.storage.local;
    }
  } catch { /* ignore */ }
  return null;
}

// In-memory fallback (also used by Node smoke tests).
const mem = new Map();

async function memGet() {
  return mem.has(STORAGE_KEY) ? structuredCloneSafe(mem.get(STORAGE_KEY)) : null;
}
async function memSet(v) {
  mem.set(STORAGE_KEY, structuredCloneSafe(v));
}

export async function loadSettings() {
  const area = storageArea();
  if (!area) {
    const existing = await memGet();
    if (existing) return migrate(existing);
    const d = defaultSettings();
    await memSet(d);
    return d;
  }
  const got = await area.get(STORAGE_KEY);
  const raw = got?.[STORAGE_KEY];
  if (!raw) {
    const d = defaultSettings();
    await area.set({ [STORAGE_KEY]: d });
    return d;
  }
  const migrated = migrate(raw);
  // Persist upgrades once, so a removed field (e.g. gaming mode's backendOff)
  // does not have to be migrated on every read.
  if (Number(raw.version) !== SETTINGS_VERSION) await area.set({ [STORAGE_KEY]: migrated });
  return migrated;
}

export async function saveSettings(s) {
  const area = storageArea();
  if (!area) {
    await memSet(s);
    return s;
  }
  await area.set({ [STORAGE_KEY]: s });
  return s;
}

/** Fill in fields added by newer versions; never drops user categories. */
export function migrate(s) {
  const d = defaultSettings();
  const out = { ...d, ...s };
  if (IS_IOS && !SUPPORTED_BACKENDS.includes(out.backend)) out.backend = d.backend;
  out.friction = { ...d.friction, ...(s.friction || {}) };
  out.cloud = { ...d.cloud, ...(s.cloud || {}) };
  out.ollama = { ...d.ollama, ...(s.ollama || {}) };
  out.google = { ...d.google, ...(s.google || {}) };
  out.xFeedback = { ...d.xFeedback, ...(s.xFeedback || {}) };
  out.allowedAuthors = [...new Set((Array.isArray(s.allowedAuthors) ? s.allowedAuthors : [])
    .map(normalizeAuthor).filter(Boolean))];
  const xfbMin = Number(out.xFeedback.minScore);
  out.xFeedback.minScore = Number.isFinite(xfbMin)
    ? Math.min(1, Math.max(0, xfbMin))
    : d.xFeedback.minScore;

  // v1 → v2: the hosted Google Decisions tier replaced local embeddings as the
  // default (no VRAM, multilingual). Only users still sitting on the exact old
  // default are moved; any deliberate choice is preserved.
  const from = Number(s.version) || 1;
  if (from < 2) {
    if (s.backend === 'local-embedding' || s.backend === undefined) {
      out.backend = d.backend;
    }
  }

  if (typeof out.backendOff === 'boolean') {
    // v2 → v3: gaming mode is gone. A user who had it on meant "stop filtering",
    // so carry that intent to the single master switch instead of dropping it.
    if (out.backendOff) out.enabled = false;
    delete out.backendOff;
  }
  out.version = SETTINGS_VERSION;
  out.enabled = out.enabled !== false;
  out.stats = { ...d.stats, ...(s.stats || {}) };
  if (!Array.isArray(out.categories) || out.categories.length === 0) {
    out.categories = d.categories;
  } else {
    out.categories = out.categories.map((c) => ({
      enabled: true,
      mode: 'block',
      ...c,
      threshold: Number(c.threshold ?? 0.75),
    }));
  }
  return out;
}

/** True when classification should run at all (the single master switch). */
export function isBackendActive(settings) {
  return !!settings.enabled;
}

/** Canonical X handle; never treat an unknown author as an allowlist entry. */
export function normalizeAuthor(author) {
  const handle = String(author || '').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]{1,15}$/.test(handle) && handle !== 'unknown' ? `@${handle}` : '';
}

export function isAuthorAllowed(settings, author) {
  const handle = normalizeAuthor(author);
  return Boolean(handle && (settings.allowedAuthors || []).some(value => normalizeAuthor(value) === handle));
}

export function addAllowedAuthor(settings, author) {
  const handle = normalizeAuthor(author);
  if (!handle) throw new Error('Enter a valid X handle, such as @example.');
  return { ...settings, allowedAuthors: [...new Set([...(settings.allowedAuthors || []).map(normalizeAuthor).filter(Boolean), handle])] };
}

export function removeAllowedAuthor(settings, author) {
  const handle = normalizeAuthor(author);
  return { ...settings, allowedAuthors: (settings.allowedAuthors || []).filter(value => normalizeAuthor(value) !== handle) };
}

/** Apply a named preset by shifting each category around its base threshold. */
export function applyPreset(settings, preset) {
  const p = PRESETS[preset];
  if (!p) throw new Error(`unknown preset: ${preset}`);
  const next = structuredCloneSafe(settings);
  next.preset = preset;
  next.categories = next.categories.map((c) => ({
    ...c,
    threshold: round2(clamp01((c.baseThreshold ?? c.threshold) + p.offset)),
  }));
  return next;
}

export function addCategory(settings, { name, description, threshold = 0.75, mode = 'block' }) {
  const next = structuredCloneSafe(settings);
  const id = `u-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
  next.categories.push({ id, name: name.trim(), description: description || '', threshold, mode, enabled: true, baseThreshold: threshold });
  return next;
}

export function nudgeThreshold(settings, categoryId, delta) {
  const next = structuredCloneSafe(settings);
  const c = next.categories.find((x) => x.id === categoryId);
  if (c) c.threshold = round2(clamp01(c.threshold + delta));
  return next;
}

export async function bumpStat(key, categoryName, chars = 0) {
  const s = await loadSettings();
  s.stats.postsSeen = (s.stats.postsSeen || 0) + (key === 'seen' ? 1 : 0);
  if (key === 'filtered') {
    s.stats.postsFiltered += 1;
    s.stats.charsHidden += chars;
    if (categoryName) s.stats.byCategory[categoryName] = (s.stats.byCategory[categoryName] || 0) + 1;
  }
  if (key === 'bypass') s.stats.bypasses += 1;
  if (key === 'notInterested') s.stats.notInterested = (s.stats.notInterested || 0) + 1;
  await saveSettings(s);
  return s.stats;
}

function clamp01(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0.75;
  return Math.min(1, Math.max(0, x));
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
