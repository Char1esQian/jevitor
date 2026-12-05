import {
  loadSettings, saveSettings, applyPreset, addCategory, defaultCategories, PRESETS,
  addAllowedAuthor, removeAllowedAuthor,
  STORAGE_KEY,
} from '../storage/settings.js';
import { IS_IOS, SUPPORTED_BACKENDS } from '../platform.js';
import {
  originsForBackend, hostAccessHint, requestHostAccess, hasHostAccess,
} from '../core/host-access.js';

let settings = await loadSettings();

const $ = (id) => document.getElementById(id);
const saved = $('saved');
if (IS_IOS) {
  for (const option of [...$('backend').options]) if (!SUPPORTED_BACKENDS.includes(option.value)) option.remove();
  const note = document.createElement('p');
  note.className = 'muted';
  note.textContent = 'iPhone personal test: use x.com in Safari. Enter your API key here; desktop keys are not included. Automatic X feedback stays off until you turn it on.';
  document.querySelector('main').prepend(note);
}

function flash(msg) {
  saved.textContent = msg;
  saved.classList.add('show');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => saved.classList.remove('show'), 1500);
}

async function persist() {
  await saveSettings(settings);
  flash('Saved ✓ (local only)');
}

function render() {
  $('enabled').checked = !!settings.enabled;
  document.querySelectorAll('[data-preset]').forEach((b) =>
    b.setAttribute('aria-pressed', String(settings.preset === b.dataset.preset)));

  $('backend').value = settings.backend;
  $('googleFields').style.display = settings.backend === 'google-decision' ? '' : 'none';
  $('cloudFields').style.display = settings.backend === 'cloud-byok' ? '' : 'none';
  $('ollamaFields').style.display = settings.backend === 'ollama-local' ? '' : 'none';
  $('embedNote').style.display = settings.backend === 'local-embedding' ? '' : 'none';
  $('googleKey').value = settings.google.apiKey || '';
  $('googleModel').value = settings.google.model || '';
  $('googleMedia').checked = settings.google.sendMedia !== false;
  $('cloudBase').value = settings.cloud.baseUrl || '';
  $('cloudKey').value = settings.cloud.apiKey || '';
  $('cloudModel').value = settings.cloud.model || '';
  $('ollamaHost').value = settings.ollama.host || '';
  $('ollamaModel').value = settings.ollama.model || '';
  $('ollamaKeep').value = settings.ollama.keepAlive || '5m';
  void refreshOllamaStatus();

  $('frictionMode').value = settings.friction.mode;
  $('holdSeconds').value = settings.friction.holdSeconds;
  $('delaySeconds').value = settings.friction.delaySeconds;
  $('revealSeconds').value = settings.friction.revealSeconds;

  $('xfbAuto').checked = settings.xFeedback?.auto === true;
  $('xfbMin').value = Number(settings.xFeedback?.minScore ?? 0.9).toFixed(2);
  renderAuthors();

  const ul = $('catList');
  ul.innerHTML = '';
  for (const c of settings.categories) {
    const li = document.createElement('li');
    li.innerHTML = `
      <div class="cat-head"><strong></strong><span class="mode"></span></div>
      <p class="cat-desc"></p>
      <div class="cat-controls">
        <label><input type="checkbox" data-act="enabled" ${c.enabled !== false ? 'checked' : ''} /> on</label>
        <label>mode
          <select data-act="mode">
            <option value="block">block</option>
            <option value="preserve">preserve</option>
          </select>
        </label>
        <input type="range" data-act="threshold" min="0.05" max="0.99" step="0.01" />
        <output data-out="threshold"></output>
        <button type="button" data-act="remove">remove</button>
      </div>`;
    li.querySelector('strong').textContent = c.name;
    li.querySelector('.mode').textContent = `${c.mode || 'block'} · base ${(c.baseThreshold ?? c.threshold).toFixed(2)}`;
    li.querySelector('.cat-desc').textContent = c.description || '(no description)';
    const modeSel = li.querySelector('[data-act="mode"]');
    modeSel.value = c.mode || 'block';
    const slider = li.querySelector('[data-act="threshold"]');
    slider.value = c.threshold;
    const out = li.querySelector('[data-out="threshold"]');
    out.textContent = `block ≥ ${Number(c.threshold).toFixed(2)}`;
    slider.addEventListener('input', async () => {
      c.threshold = Number(slider.value);
      out.textContent = `block ≥ ${c.threshold.toFixed(2)}`;
      await persist();
    });
    li.querySelector('[data-act="enabled"]').addEventListener('change', async (e) => {
      c.enabled = e.target.checked;
      await persist();
    });
    modeSel.addEventListener('change', async (e) => {
      c.mode = e.target.value;
      await persist();
      render();
    });
    li.querySelector('[data-act="remove"]').addEventListener('click', async () => {
      settings.categories = settings.categories.filter((x) => x.id !== c.id);
      await persist();
      render();
    });
    ul.appendChild(li);
  }

  const st = settings.stats || {};
  $('statsLine').textContent =
    `Seen ${st.postsSeen || 0} · filtered ${st.postsFiltered || 0} · ` +
    `bypassed ${st.bypasses || 0} · “not interested” sent ${st.notInterested || 0} · ` +
    `chars hidden ${st.charsHidden || 0}`;
  void refreshHostAccess();
}

function renderAuthors() {
  const list = $('authorList');
  list.replaceChildren();
  for (const author of settings.allowedAuthors || []) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = author;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${author} from always-allowed authors`);
    remove.addEventListener('click', async () => {
      settings = removeAllowedAuthor(await loadSettings(), author);
      await persist();
      renderAuthors();
    });
    row.append(label, remove);
    list.appendChild(row);
  }
  if (!list.children.length) list.textContent = 'No authors added yet.';
}

$('authorForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    settings = addAllowedAuthor(await loadSettings(), $('authorHandle').value);
    await persist();
    $('authorHandle').value = '';
    $('authorStatus').textContent = 'Author added. Their posts are now allowed.';
    renderAuthors();
  } catch (error) { $('authorStatus').textContent = error.message; }
});

try {
  chrome.storage.onChanged.addListener((changes, area) => {
    const latest = changes[STORAGE_KEY]?.newValue;
    if (area === 'local' && latest && JSON.stringify(settings.allowedAuthors) !== JSON.stringify(latest.allowedAuthors)) {
      settings.allowedAuthors = latest.allowedAuthors || [];
      renderAuthors();
    }
  });
} catch { /* standalone preview */ }

$('enabled').addEventListener('change', async (e) => {
  settings.enabled = e.target.checked;
  await persist();
});

document.querySelectorAll('[data-preset]').forEach((b) =>
  b.addEventListener('click', async () => {
    if (!PRESETS[b.dataset.preset]) return;
    settings = applyPreset(settings, b.dataset.preset);
    await persist();
    render();
  }));

$('backend').addEventListener('change', (e) => {
  settings.backend = e.target.value;
  const pending = requestHostAccess(originsForBackend(settings.backend, settings));
  pending.then(async () => {
    await persist();
    render();
  });
});
$('hostAllow').addEventListener('click', () => {
  const origins = originsForBackend(settings.backend, settings);
  requestHostAccess(origins).then(() => refreshHostAccess());
});
for (const [id, key] of [['cloudBase', 'baseUrl'], ['cloudKey', 'apiKey'], ['cloudModel', 'model']]) {
  $(id).addEventListener('change', (e) => {
    settings.cloud[key] = e.target.value.trim();
    const origins = key === 'baseUrl' ? originsForBackend('cloud-byok', settings) : [];
    requestHostAccess(origins).then(async () => {
      await persist();
      void refreshHostAccess();
    });
  });
}
for (const [id, key] of [['googleKey', 'apiKey'], ['googleModel', 'model']]) {
  $(id).addEventListener('change', async (e) => {
    settings.google[key] = e.target.value.trim();
    await persist();
  });
}
$('googleMedia').addEventListener('change', async (e) => {
  settings.google.sendMedia = e.target.checked;
  await persist();
});

$('googleTest').addEventListener('click', async () => {
  // Save first: the worker reads settings from storage, not this page.
  await saveSettings(settings);
  $('googleTest').disabled = true;
  $('googleTest').textContent = 'Testing…';
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: 'jevitor:probe-google' });
  } catch { /* worker asleep */ }
  $('googleTest').disabled = false;
  $('googleTest').textContent = 'Test key';
  if (!res) $('googleTest').textContent = 'Worker asleep — try again';
  else if (res.ok) $('googleTest').textContent = `✓ ${res.model} answered in ${res.latencyMs} ms`;
  else $('googleTest').textContent = `✗ ${res.error}`;
});
for (const [id, key] of [['ollamaHost', 'host'], ['ollamaModel', 'model']]) {
  $(id).addEventListener('change', (e) => {
    settings.ollama[key] = e.target.value.trim();
    const origins = key === 'host' && settings.backend === 'ollama-local'
      ? originsForBackend('ollama-local', settings)
      : [];
    requestHostAccess(origins).then(async () => {
      await persist();
      void refreshOllamaStatus();
      void refreshHostAccess();
    });
  });
}
$('ollamaKeep').addEventListener('change', async (e) => {
  settings.ollama.keepAlive = e.target.value;
  await persist();
});

async function refreshHostAccess() {
  const note = $('hostPerm');
  const btn = $('hostAllow');
  if (!note || !btn) return;
  const backend = settings.backend;
  const origins = originsForBackend(backend, settings);
  if (backend === 'cloud-byok' && settings.cloud?.baseUrl && origins.length === 0) {
    note.hidden = false;
    note.textContent = 'Base URL must be an http or https address before Chrome can allow that site.';
    btn.hidden = true;
    return;
  }
  if (backend === 'ollama-local' && settings.ollama?.host && origins.length === 0) {
    note.hidden = false;
    note.textContent = 'Ollama host must be an http or https address.';
    btn.hidden = true;
    return;
  }
  if (origins.length === 0 || await hasHostAccess(origins)) {
    note.hidden = true;
    btn.hidden = true;
    return;
  }
  note.hidden = false;
  note.textContent = hostAccessHint(backend, origins);
  btn.hidden = false;
  btn.textContent = backend === 'local-embedding'
    ? 'Allow Hugging Face access'
    : backend === 'ollama-local'
      ? 'Allow Ollama access'
      : 'Allow this endpoint';
}

async function refreshOllamaStatus() {
  if (settings.backend !== 'ollama-local') {
    $('ollamaStatus').textContent =
      settings.backend === 'local-embedding'
        ? 'Embeddings run on CPU. The offscreen model is released after the tab is idle.'
        : 'Hosted backend — nothing is held in RAM or VRAM.';
    return;
  }
  let status = null;
  try {
    status = await chrome.runtime.sendMessage({ type: 'jevitor:model-status' });
  } catch { /* ignore */ }
  if (!status?.ok) {
    $('ollamaStatus').textContent = 'status unavailable';
    return;
  }
  if (!status.reachable) {
    $('ollamaStatus').textContent = 'Ollama not reachable — is `ollama serve` running? Feed uses local heuristic meanwhile.';
    return;
  }
  $('ollamaStatus').textContent = status.oursLoaded
    ? `${status.model} loaded in ${status.resident[0]?.processor || 'memory'} — it is evicted automatically after its keep-alive.`
    : `${status.model} currently unloaded — RAM/VRAM free ✓ (loads on first post)`;
}

for (const [id, key, parse] of [
  ['frictionMode', 'mode', String],
  ['holdSeconds', 'holdSeconds', Number],
  ['delaySeconds', 'delaySeconds', Number],
  ['revealSeconds', 'revealSeconds', Number],
]) {
  $(id).addEventListener('change', async (e) => {
    settings.friction[key] = parse(e.target.value);
    await persist();
  });
}

$('xfbAuto').addEventListener('change', async (e) => {
  settings.xFeedback = { ...settings.xFeedback, auto: e.target.checked };
  await persist();
});

$('xfbMin').addEventListener('change', async (e) => {
  const raw = Number(e.target.value);
  const value = Number.isFinite(raw) ? Math.min(0.99, Math.max(0.5, raw)) : 0.9;
  settings.xFeedback = { ...settings.xFeedback, minScore: value };
  e.target.value = value.toFixed(2);
  await persist();
});

$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('newName').value.trim();
  if (!name) return;
  settings = addCategory(settings, {
    name,
    description: $('newDesc').value.trim(),
    threshold: Number($('newThreshold').value || 0.75),
    mode: $('newMode').value,
  });
  await persist();
  $('newName').value = '';
  $('newDesc').value = '';
  render();
});

$('resetCats').addEventListener('click', async () => {
  if (!confirm('Replace the five built-in categories with the latest defaults? Your custom categories are kept.')) return;
  const fresh = defaultCategories();
  const freshIds = new Set(fresh.map((c) => c.id));
  const custom = settings.categories.filter((c) => !freshIds.has(c.id));
  settings.categories = [...fresh, ...custom];
  await persist();
  render();
});

$('resetStats').addEventListener('click', async () => {
  settings.stats = { postsSeen: 0, postsFiltered: 0, bypasses: 0, charsHidden: 0, notInterested: 0, byCategory: {} };
  await persist();
  render();
});

render();
