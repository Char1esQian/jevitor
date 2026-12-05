import { loadSettings, saveSettings, applyPreset } from '../storage/settings.js';
import { IS_IOS } from '../platform.js';
import { originsForBackend, hasHostAccess } from '../core/host-access.js';

const enabledEl = document.getElementById('enabled');
const backendLine = document.getElementById('backendLine');
const statsLine = document.getElementById('statsLine');
const modelLine = document.getElementById('modelLine');
const presetBtns = [...document.querySelectorAll('[data-preset]')];

let settings = await loadSettings();
render(settings);
void refreshModelStatus();

enabledEl.addEventListener('change', async () => {
  settings.enabled = enabledEl.checked;
  await saveSettings(settings);
  render(settings);
  void refreshModelStatus();
});

for (const b of presetBtns) {
  b.addEventListener('click', async () => {
    settings = applyPreset(settings, b.dataset.preset);
    await saveSettings(settings);
    render(settings);
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['jevitor.settings.v1']) {
    settings = changes['jevitor.settings.v1'].newValue;
    render(settings);
    void refreshModelStatus();
  }
});

async function refreshModelStatus() {
  const accessMissing = !(await hasHostAccess(originsForBackend(settings.backend, settings)));
  const show = (text) => {
    modelLine.textContent = accessMissing
      ? `${text} Site access is not granted yet — open Options and allow it.`
      : text;
  };
  let status = null;
  try {
    status = await chrome.runtime.sendMessage({ type: 'jevitor:model-status' });
  } catch { /* SW asleep */ }
  if (!status || !status.ok) {
    show('model status unavailable (worker asleep)');
    return;
  }
  if (settings.backend !== 'ollama-local' && settings.backend !== 'local-embedding') {
    show(settings.backend === 'google-decision'
      ? status.configured
        ? `Google Decisions · ${status.model} — hosted, nothing held locally`
        : IS_IOS
          ? 'Google Decisions: enter your API key in Jevitor settings on this iPhone. Using the local heuristic meanwhile.'
          : 'Google Decisions: no API key yet — using local heuristic (Options → Backend, or GEMINI_API_KEY in .env)'
      : settings.backend === 'cloud-byok'
        ? status.configured
          ? 'cloud backend: nothing held locally'
          : 'cloud backend not configured — using local heuristic'
        : 'local heuristic: no weights in memory');
    return;
  }
  if (settings.backend === 'local-embedding') {
    const st8 = status.embedding || { state: 'unknown' };
    show(st8.state === 'ready' ? 'embeddings loaded (CPU/RAM, no VRAM) — released when the tab is idle'
      : st8.state === 'loading' ? 'embeddings downloading/loading… (~25 MB first time)'
      : 'embeddings unloaded — RAM free ✓ (loads on first post)');
    return;
  }
  if (!status.reachable) {
    show('Ollama not reachable — feed falls back to local heuristic');
    return;
  }
  if (status.oursLoaded) {
    const gb = (status.resident.find((m) => m.processor === 'GPU')?.sizeVram || 0) / 1e9;
    show(`${status.model} resident${gb ? ` in VRAM (~${gb.toFixed(1)} GB)` : ''} — evicted after its keep-alive`);
  } else {
    show(`${status.model} unloaded — RAM/VRAM free ✓`);
  }
}

function render(s) {
  enabledEl.checked = !!s.enabled;
  for (const b of presetBtns) {
    b.setAttribute('aria-pressed', String(s.preset === b.dataset.preset));
  }
  const cloudNote = s.backend === 'cloud-byok' ? ` · ${s.cloud.model || 'custom model'}` : '';
  const googleNote = s.backend === 'google-decision' && s.google.model ? ` · ${s.google.model}` : '';
  const googleMediaNote =
    s.backend === 'google-decision' && s.google.sendMedia !== false ? ' + media' : '';
  const ollamaNote = s.backend === 'ollama-local' && s.ollama.model ? ` · ${s.ollama.model} (local GPU)` : '';
  backendLine.textContent =
    (!s.enabled
      ? 'Filtering is OFF — every post is let through'
      : s.backend === 'google-decision'
        ? `Google Decisions (hosted · sends post text${googleMediaNote} to Google)${googleNote}`
        : s.backend === 'cloud-byok'
          ? 'Cloud BYOK (sends post text and the author handle to your endpoint)'
          : s.backend === 'ollama-local'
            ? `Ollama local GPU (private, on-device)${ollamaNote}`
            : s.backend === 'local-embedding'
              ? 'Local embeddings (self-contained, on-device)'
              : 'Local heuristic (private, on-device)') + cloudNote;
  const st = s.stats || {};
  const top = Object.entries(st.byCategory || {}).sort((a, b) => b[1] - a[1])[0];
  const xfb = st.notInterested ? ` · 👎 ${st.notInterested} sent to X` : '';
  statsLine.textContent =
    `Seen ${st.postsSeen || 0} · filtered ${st.postsFiltered || 0} · bypassed ${st.bypasses || 0}` +
    xfb +
    (top ? ` · top trigger: ${top[0]} (${top[1]})` : '');
}
