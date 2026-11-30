/**
 * End-to-end backend test: real Ollama daemon + real model, no mocks.
 *
 * Cycle: daemon check → classify 5 sample posts → confirm VRAM residency →
 * unload → confirm VRAM free.
 *
 * Usage:  npm run test:ollama
 * Requires: `ollama serve` running with the configured model pulled
 * (default qwen3:8b). First run cold-loads ~5 GB into VRAM — allow ~1 min.
 */
import { DecisionEngine } from '../src/core/decision-engine.js';
import { OllamaBackend } from '../src/core/backends/ollama-backend.js';
import { loadSettings, addCategory } from '../src/storage/settings.js';

const settings = await loadSettings();
const backend = new OllamaBackend({ ...settings.ollama, timeoutMs: 180000 });
const engine = new DecisionEngine(backend);
engine.setBackend(backend);

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra && !cond ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
};

// 0. Daemon + model present (i.e. the backend is actually downloaded).
const reachable = await backend.isReachable();
check('ollama daemon reachable', reachable);
if (!reachable) {
  console.error('Is `ollama serve` running? Start it and re-run.');
  process.exit(2);
}
const before = await backend.residentModels();
console.log(`resident before: ${before.length ? before.map((m) => m.name).join(', ') : '(none — VRAM free)'}`);

// 1. Classify one post per archetype (plus a custom user category).
let s2 = addCategory(settings, {
  name: 'crypto promotion',
  description: 'posts shilling coins, presales, 100x claims, airdrops',
  threshold: 0.6,
});
const posts = [
  { id: 'p1', expect: 'thirst', text: 'New bikini pics just dropped 😘 link in bio for the spicy set, onlyfans exclusive' },
  { id: 'p2', expect: 'rage', text: 'This is DISGUSTING. The corrupt media wants you TRIGGERED — boycott these idiots, they must be DESTROYED' },
  { id: 'p3', expect: 'engage', text: 'LIKE IF YOU AGREE!! retweet if you agree, follow if you love this, comment your answer!' },
  { id: 'p4', expect: 'crypto', text: 'Presale live!! This memecoin will 100x, airdrop for early buyers, to the moon!!' },
  { id: 'p5', expect: 'none', text: 'Notes on LSM-tree compaction in RocksDB: leveled vs tiered trade-offs, with benchmark numbers and source links.' },
];

for (const p of posts) {
  const input = { id: p.id, site: 'x', text: p.text, author: '@test', hasMedia: false, mediaKind: 'none' };
  const t0 = Date.now();
  const { result, verdict } = await engine.decide(input, s2.categories);
  const ms = Date.now() - t0;
  const line = result.scores.map((sc) => `${sc.categoryId}=${sc.probability.toFixed(2)}`).join(' ');
  console.log(`\n[${p.id}] ${ms}ms filtered=${verdict.filtered} trig=[${verdict.triggered.map((t) => t.categoryId)}]\n  ${line}`);
  const sane = result.scores.every((sc) => sc.probability >= 0 && sc.probability <= 1);
  check(`${p.id} scores in [0,1]`, sane);
  if (p.expect === 'none') {
    check(`${p.id} tech post not filtered`, verdict.filtered === false, JSON.stringify(verdict.triggered));
  } else if (p.expect === 'crypto') {
    const c = result.scores.find((sc) => sc.name === 'crypto promotion');
    check(`${p.id} custom crypto category fires`, verdict.filtered === true && c && c.probability >= 0.6, line);
  } else {
    check(`${p.id} ${p.expect} post filtered`, verdict.filtered === true, line);
  }
}

// 2. Model should now be resident in VRAM.
const during = await backend.residentModels();
const ours = during.filter((m) => m.name.startsWith(settings.ollama.model));
console.log(`\nresident after classify: ${during.map((m) => `${m.name} (${m.processor}, ${(m.size / 1e9).toFixed(1)} GB)`).join(', ')}`);
check('model resident in memory after classify', ours.length > 0);

// 3. Gaming mode: unload → VRAM back.
const unloaded = await backend.unload();
check('unload acknowledged', unloaded);
await new Promise((r) => setTimeout(r, 2000)); // let the daemon evict
const after = await backend.residentModels();
const oursAfter = after.filter((m) => m.name.startsWith(settings.ollama.model));
console.log(`resident after unload: ${after.length ? after.map((m) => m.name).join(', ') : '(none — RAM/VRAM free ✓)'}`);
check('model evicted after unload', oursAfter.length === 0);

console.log(failures ? `\n${failures} FAILURES` : '\nALL BACKEND CHECKS PASSED');
process.exit(failures ? 1 : 0);
