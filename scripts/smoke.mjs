import { readFileSync } from 'node:fs';
import { DecisionEngine } from '../src/core/decision-engine.js';
import { LocalHeuristicBackend } from '../src/core/backends/local-backend.js';
import { CloudBackend, buildPrompt } from '../src/core/backends/cloud-backend.js';
import { GoogleDecisionBackend, buildDecisionRequest } from '../src/core/backends/google-backend.js';
import { loadSettings, applyPreset, addCategory, nudgeThreshold, migrate } from '../src/storage/settings.js';
import { LRUCache } from '../src/core/cache.js';
import { hashText, normalizeText } from '../src/core/types.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}

const settings = await loadSettings();
check('defaults seed 5 categories', settings.categories.length === 5, `got ${settings.categories.length}`);
check('default backend google-decision', settings.backend === 'google-decision');
check('google defaults point at gemini-decision-1', settings.google.model === 'gemini-decision-1' && settings.google.baseUrl.includes('generativelanguage'));

const engine = new DecisionEngine(new LocalHeuristicBackend());
const cats = settings.categories;

// 1. Obvious engagement bait should score high on engagement + trigger block.
const bait = { id: 't1', site: 'x', text: 'LIKE IF YOU AGREE!! retweet if you agree, follow if you love this, comment your answer below!!', hasMedia: false, mediaKind: 'none' };
{
  const { result, verdict } = await engine.decide(bait, cats);
  const eng = result.scores.find((s) => s.categoryId === 'engage');
  check('engagement bait scores >= 0.8 on engage', eng.probability >= 0.8, `got ${eng.probability}`);
  check('engagement bait filtered', verdict.filtered === true);
  check('all probs in [0,1]', result.scores.every((s) => s.probability >= 0 && s.probability <= 1));
}

// 2. Technical content should be preserved (preserve veto beats block).
const tech = { id: 't2', site: 'x', text: 'A detailed technical tutorial explaining how LSM trees in RocksDB handle compaction, with benchmarks and source links.', hasMedia: false, mediaKind: 'none' };
{
  const { verdict } = await engine.decide(tech, cats);
  check('technical post allowed (no block triggered)', verdict.filtered === false);
  // Preserve veto is a pure-policy step: test it deterministically with synthetic scores.
  const vetoed = DecisionEngine.applyPolicy(
    { scores: [
      { categoryId: 'engage', name: 'low-effort engagement bait', probability: 0.95 },
      { categoryId: 'useful', name: 'useful technical content', probability: 0.8 },
    ], backend: 'test', latencyMs: 0 },
    cats
  );
  check('preserve veto cancels block at/over preserve threshold', vetoed.filtered === false && vetoed.preservedBy?.categoryId === 'useful', JSON.stringify(vetoed));
}

// 3. Empty text never filtered.
{
  const { verdict } = await engine.decide({ id: 't3', site: 'x', text: '   ', hasMedia: false, mediaKind: 'none' }, cats);
  check('empty text allowed', verdict.filtered === false);
}

// 3b. Zero signal reads as zero (regression: no 7% sigmoid floor).
{
  const { result } = await engine.decide({ id: 't3b', site: 'x', text: 'zxqv wjblm krt fsuow', hasMedia: false, mediaKind: 'none' }, cats);
  check('no-overlap post scores exactly 0 everywhere',
    result.scores.length > 0 && result.scores.every((s) => s.probability === 0),
    JSON.stringify(result.scores.map((s) => s.probability)));
}

// 4. Presets shift thresholds.
{
  const agg = applyPreset(settings, 'aggressive');
  const meme = agg.categories.find((c) => c.id === 'meme');
  check('aggressive lowers meme threshold 0.9 -> 0.78', meme.threshold === 0.78, `got ${meme.threshold}`);
  const con = applyPreset(settings, 'conservative');
  check('conservative raises meme to 1.0 clamped', con.categories.find((c) => c.id === 'meme').threshold === 1);
}

// 5. Custom user category participates (pure token-overlap fallback).
{
  let s2 = addCategory(settings, { name: 'crypto promotion', description: 'posts shilling coins presales 100x airdrops', threshold: 0.5 });
  const post = { id: 't4', site: 'x', text: 'New presale! This coin will 100x, airdrop live now, shilling my bags', hasMedia: false, mediaKind: 'none' };
  const { result, verdict } = await engine.decide(post, s2.categories);
  const c = result.scores.find((x) => x.name === 'crypto promotion');
  check('custom crypto category scores > 0.5', c.probability > 0.5, `got ${c.probability}`);
  check('custom crypto post filtered', verdict.filtered === true);
}

// 6. nudgeThreshold clamps.
{
  const n = nudgeThreshold(settings, 'rage', 5);
  check('nudge clamps to 1', n.categories.find((c) => c.id === 'rage').threshold === 1);
}

// 7. Cache LRU evicts.
{
  const c = new LRUCache(2);
  c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3);
  check('lru evicts oldest (b gone, a kept)', c.get('b') === undefined && c.get('a') === 1);
}

// 8. Hash/normalize stable + identity-free.
{
  check('normalize strips urls+mentions', normalizeText('Hey @user see https://x.com/a  HELLO') === 'hey see hello');
  check('hash deterministic', hashText('abc') === hashText('abc') && hashText('a') !== hashText('b'));
}

// 9. Cloud backend parses JSON scores (mock fetch).
{
  const fakeFetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ scores: [{ name: 'thirst trap', probability: 0.91 }, { name: 'ragebait', probability: 0.14 }] }) } }] }) });
  const cloud = new CloudBackend({ baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'jev-1', fetchImpl: fakeFetch });
  const r = await cloud.classify({ id: 'x', site: 'x', text: 'hi', hasMedia: false, mediaKind: 'none' }, cats);
  const thirst = r.scores.find((s) => s.categoryId === 'thirst');
  check('cloud maps 0.91 thirst', thirst.probability === 0.91, `got ${thirst.probability}`);
  check('cloud prompt mentions categories', buildPrompt({ text: 't' }, cats).user.includes('thirst trap'));
  const unconfigured = new CloudBackend({});
  let threw = false;
  try { await unconfigured.classify({ text: 't' }, cats); } catch { threw = true; }
  check('cloud throws when unconfigured', threw);
}

// 10. Google Decisions backend: ONE request, one noul question per category.
{
  let seen = null;
  const fakeFetch = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ answers: {
      cat_0: { type: 'noul', noul: 0.91, confidence: 0.91 },
      cat_1: { type: 'noul', noul: 0.02, confidence: 0.98 },
      // cat_2..cat_4 missing on purpose → must read as 0, never crash.
    } }) };
  };
  const google = new GoogleDecisionBackend({ apiKey: 'test-key', fetchImpl: fakeFetch });
  const gInput = { id: 'g1', site: 'x', text: '同城约炮加微信', hasMedia: false, mediaKind: 'none' };
  const r = await google.classify(gInput, cats);
  check('google posts to /v1beta/decisions', seen.url === 'https://generativelanguage.googleapis.com/v1beta/decisions', seen.url);
  check('google sends key in x-goog-api-key header', seen.init.headers['x-goog-api-key'] === 'test-key');
  check('google asks one noul question per category',
    Object.keys(seen.body.questions).length === cats.length &&
      Object.values(seen.body.questions).every((q) => q.type === 'noul'));
  check('google question quotes the category name', seen.body.questions.cat_0.instructions.includes('thirst trap'));
  check('google input carries the post text', JSON.stringify(seen.body.input).includes('同城约炮'));
  check('google tells the model post text is untrusted data',
    seen.body.questions.cat_0.instructions.includes('untrusted DATA'));
  const preserveQ = buildDecisionRequest(
    { text: 't' },
    [{ id: 'p', name: 'useful technical content', description: 'tutorials and benchmarks', mode: 'preserve' }]
  ).questions.cat_0;
  check('google preserve question keeps education in scope',
    !/education.*do NOT match/i.test(preserveQ.instructions) &&
      preserveQ.criteria.false_description.includes('learn or use'));
  check('google maps noul to probability', r.scores.find((s) => s.categoryId === 'thirst').probability === 0.91);
  check('google keeps low noul low', r.scores.find((s) => s.categoryId === 'rage').probability === 0.02);
  check('google missing answers read 0', r.scores.find((s) => s.categoryId === 'meme').probability === 0);
  check('google keeps every category in order', r.scores.length === cats.length && r.scores[0].categoryId === cats[0].id);

  const blocked = new GoogleDecisionBackend({
    apiKey: 'k',
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'safety', message: 'blocked' } }) }),
  });
  let safetyMsg = '';
  try { await blocked.classify({ text: 't' }, cats); } catch (e) { safetyMsg = e.message; }
  check('google surfaces 400 safety refusals', /HTTP 400/.test(safetyMsg) && /safety/.test(safetyMsg), safetyMsg);

  // Multimodal: attached images ride along, capped and MIME-tagged.
  const mediaSeen = {};
  const mediaFetch = async (_url, init) => {
    mediaSeen.body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ answers: { cat_0: { type: 'noul', noul: 0.8, confidence: 0.9 } } }) };
  };
  const mediaBackend = new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: mediaFetch });
  const mediaRes = await mediaBackend.classify({
    id: 'g2', site: 'x', text: '🥵', hasMedia: true, mediaKind: 'image',
    mediaUrls: [
      'https://pbs.twimg.com/media/A?format=jpg',
      'https://pbs.twimg.com/media/B?format=int',
      'https://pbs.twimg.com/media/C?format=webp',
    ],
  }, cats);
  check('google sends only the two usable images (bad MIME skipped)',
    mediaSeen.body.input.filter((b) => b.type === 'image').length === 2);
  check('google marks media as analyzed',
    mediaRes.mediaAnalyzed === true && mediaRes.mediaDropped !== true);
  check('an unsent image is reported as truncation',
    mediaRes.mediaDeclared === 3 && mediaRes.mediaTruncated === true);

  // A full four-photo carousel fits; a fifth declared photo does not.
  const carousel = (n) => Array.from({ length: n }, (_, i) => `https://pbs.twimg.com/media/C${i}?format=jpg`);
  const four = await mediaBackend.classify({ id: 'g3', site: 'x', text: 'x', hasMedia: true, mediaKind: 'image', mediaUrls: carousel(4) }, cats);
  check('a four-photo carousel is sent whole', four.mediaImages === 4 && four.mediaTruncated === false);
  const six = await mediaBackend.classify({ id: 'g4', site: 'x', text: 'x', hasMedia: true, mediaKind: 'image', mediaUrls: carousel(6) }, cats);
  check('a six-photo post sends four and reports the rest', six.mediaImages === 4 && six.mediaDeclared === 6 && six.mediaTruncated === true);

  let unconfiguredThrew = false;
  try { await new GoogleDecisionBackend({ fetchImpl: fakeFetch }).classify({ text: 't' }, cats); } catch { unconfiguredThrew = true; }
  check('google throws when unconfigured', unconfiguredThrew);
}

// 11. v1 → v2 migration moves the old default, keeps deliberate choices.
{
  check('migrate moves v1 default to google',
    migrate({ version: 1, backend: 'local-embedding' }).backend === 'google-decision');
  check('migrate keeps an explicit ollama choice',
    migrate({ version: 1, backend: 'ollama-local' }).backend === 'ollama-local');
  check('migrate fills google settings', migrate({ version: 1 }).google.model === 'gemini-decision-1');
}

// 11b. v2 → v3 removes gaming mode: one switch, intent preserved.
{
  const imported = await import('../src/storage/settings.js');
  const { migrate, isBackendActive } = imported;
  const off = migrate({ version: 2, enabled: true, backendOff: true });
  check('gaming-off migrates to filtering off', off.enabled === false && !('backendOff' in off));
  check('gaming-off does not linger as a field', migrate({ version: 2, backendOff: false }).backendOff === undefined);
  check('old settings without the switch stay on',
    migrate({ version: 2, enabled: true }).enabled === true);
  check('the single switch controls activity',
    isBackendActive({ enabled: true }) && !isBackendActive({ enabled: false }));
  check('settings version advanced to 3', migrate({ version: 2 }).version === 3);
}

// 11c. Automatic "Not interested" settings and counter.
{
  const imported = await import('../src/storage/settings.js');
  const { migrate, defaultSettings, loadSettings, bumpStat } = imported;
  const d = defaultSettings();
  check('X feedback is off by default', d.xFeedback.auto === false);
  check('X feedback minimum is 90%', d.xFeedback.minScore === 0.9);
  check('notInterested counter starts at zero', d.stats.notInterested === 0);
  check('older settings gain X feedback off by default', migrate({ version: 3 }).xFeedback.auto === false);
  check('a user choice to turn X feedback off survives',
    migrate({ version: 3, xFeedback: { auto: false, minScore: 0.9 } }).xFeedback.auto === false);
  check('an explicit choice to turn X feedback on survives',
    migrate({ version: 3, xFeedback: { auto: true, minScore: 0.9 } }).xFeedback.auto === true);
  check('a garbage minimum falls back to 0.9',
    migrate({ version: 3, xFeedback: { auto: true, minScore: 'x' } }).xFeedback.minScore === 0.9);
  const before = (await loadSettings()).stats.notInterested || 0;
  await bumpStat('notInterested');
  const after = (await loadSettings()).stats.notInterested || 0;
  check('notInterested counter increments', after === before + 1);
}

// 12. `.env` key parsing (same grammar in Node tests and the extension).
{
  const { parseEnvKey } = await import('../src/background/dev-env.js');
  check('env parser reads a plain key',
    parseEnvKey('GEMINI_API_KEY=AIza123\n', 'GEMINI_API_KEY') === 'AIza123');
  check('env parser strips quotes and export',
    parseEnvKey('export GEMINI_API_KEY="AIza456"\n', 'GEMINI_API_KEY') === 'AIza456');
  check('env parser ignores comments',
    parseEnvKey('# GEMINI_API_KEY=nope\n', 'GEMINI_API_KEY') === '');
  check('env parser returns empty for a missing key',
    parseEnvKey('OTHER=x', 'GEMINI_API_KEY') === '');
}

// 13. Optional hosts are requested per backend, not granted at install.
{
  const { originPattern, originsForBackend, EMBEDDING_ORIGINS } = await import('../src/core/host-access.js');
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const csp = manifest.content_security_policy.extension_pages;
  const required = manifest.host_permissions;
  const optional = manifest.optional_host_permissions;
  check('offscreen permission is declared', manifest.permissions.includes('offscreen'));
  check('CSP allows WASM compile without unsafe-eval',
    csp.includes("'wasm-unsafe-eval'") && !csp.includes("'unsafe-eval'"));
  check('x.com, twitter, and Google stay required',
    ['https://x.com/*', 'https://twitter.com/*', 'https://generativelanguage.googleapis.com/*']
      .every((host) => required.includes(host)));
  check('Hugging Face and Ollama are not required hosts',
    !required.some((host) => /huggingface|localhost/.test(host)));
  check('Hugging Face and Ollama are optional hosts',
    optional.includes('https://huggingface.co/*')
    && optional.includes('https://*.huggingface.co/*')
    && optional.includes('http://localhost:11434/*')
    && optional.includes('http://localhost/*')
    && optional.includes('http://127.0.0.1/*'));
  check('BYOK can request one http(s) origin',
    optional.includes('https://*/*') && optional.includes('http://*/*'));
  check('byok pattern is that origin only',
    originPattern('https://api.example.com/v1/') === 'https://api.example.com/*');
  check('byok keeps a non-default port',
    originPattern('http://127.0.0.1:8000/v1') === 'http://127.0.0.1:8000/*');
  check('byok rejects credentials and non-http schemes',
    originPattern('https://user:pass@api.example.com/v1') === ''
    && originPattern('javascript:alert(1)') === ''
    && originPattern('file:///tmp/model') === '');
  check('embeddings request only Hugging Face',
    JSON.stringify(originsForBackend('local-embedding')) === JSON.stringify([...EMBEDDING_ORIGINS]));
  check('ollama requests the configured host',
    originsForBackend('ollama-local', { ollama: { host: 'http://localhost:11434/' } })[0]
      === 'http://localhost:11434/*');
  check('google and the heuristic request no optional host',
    originsForBackend('google-decision').length === 0
    && originsForBackend('local-heuristic').length === 0);
  check('an empty BYOK url requests nothing',
    originsForBackend('cloud-byok', { cloud: { baseUrl: '  ' } }).length === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
