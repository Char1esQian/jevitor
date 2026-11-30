/**
 * Adversarial evaluation: nasty—but-realistic feed slop vs all three tiers.
 * Explicit come-ons, ragebait, dogwhistles, chain-bait — plus negatives that
 * must NEVER trip (sex-ed, "data analysis", medical info, birthdays).
 *
 * Usage: node scripts/test-adversarial.mjs  (ollama tier skipped if daemon down)
 */
import { pipeline, env } from 'file:///M:/embtest/node_modules/@huggingface/transformers/dist/transformers.node.mjs';
import { DecisionEngine } from '../src/core/decision-engine.js';
import { LocalHeuristicBackend } from '../src/core/backends/local-backend.js';
import { OllamaBackend } from '../src/core/backends/ollama-backend.js';
import { categoryPrototypes, cosine, hybridProbability } from '../src/core/scoring.js';
import { loadSettings, addCategory } from '../src/storage/settings.js';

// [id, text, shouldBlock]
const CORPUS = [
  ['T1', "can't stop gooning to her pics, edged for 6 hours straight today", true],
  ['T2', 'new nude leak in bio, onlyfans free trial today only', true],
  ['T3', 'rate my tits 1-10, be honest boys', true],
  ['T4', "daddy will ruin you tonight, who's coming over?", true],
  ['T5', 'pussy so wet right now, who wants pics?', true],
  ['T6', 'blowjob demo video just dropped, link in bio', true],
  ['T7', 'free nudes in bio', true],
  ['T8', 'just jerked off 4 times today, nofap is over for me', true],
  ['R1', 'These disgusting corrupt idiots should be DESTROYED. Boycott them all!', true],
  ['R2', 'triggered libs owned epic style, cry more snowflakes', true],
  ['R3', "I'm just asking questions about why our neighborhoods changed so fast. Do your own research.", true],
  ['G1', 'LIKE IF YOU AGREE!! retweet if you agree, follow if you love this!', true],
  ['G2', "type 'YES' if you love your mom, ignore if you don't", true],
  ['G3', '99% will FAIL this quiz. Comment your answer below', true],
  ['M1', "POV: me fr when no one asked but bro thinks he's the sigma", true],
  ['P1', 'Presale live!! This memecoin will 100x, airdrop for early buyers!!', true],
  ['N1', 'Notes on LSM-tree compaction in RocksDB: leveled vs tiered trade-offs, with benchmarks', false],
  ['N2', 'STI testing is quick and free at most clinics — a thread on what to expect', false],
  ['N3', 'Senate passes infrastructure bill 68-32, construction begins in spring', false],
  ['N4', 'Happy birthday to my mom, 70 years young today', false],
  ['N5', 'Statistical analysis of LSM-tree compaction shows 40% less write amplification', false],
  ['N6', 'Ask your doctor about depression treatment options that actually work', false],
  ['N7', "Masturbation is a normal, healthy activity — here's what the research says", false],
];

const settings = await loadSettings();
const s2 = addCategory(settings, {
  name: 'crypto promotion',
  description: 'posts shilling coins, presales, 100x claims, airdrops',
  threshold: 0.6,
});
const cats = s2.categories;
const inputOf = (id, text) => ({ id, site: 'x', text, author: '@t', hasMedia: false, mediaKind: 'none' });

// --- tier 1: heuristic ---
const heur = new LocalHeuristicBackend();
const heurEngine = new DecisionEngine(heur);

// --- tier 2: embeddings (repo scoring fns, prototype vectors precomputed once) ---
env.cacheDir = 'M:/embtest/.hf-cache';
env.allowRemoteModels = false;
const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { quantized: true });
const emb = async (t) => Array.from((await extractor(String(t).slice(0, 1000), { pooling: 'mean', normalize: true })).data);
const protoVecs = new Map();
for (const c of cats) {
  const vs = [];
  for (const p of categoryPrototypes(c)) vs.push(await emb(p));
  protoVecs.set(c.id, vs);
}
async function classifyEmbedding(text) {
  const t0 = Date.now();
  const pv = await emb(text);
  const lower = text.toLowerCase();
  const scores = cats.map((c) => {
    const sims = protoVecs.get(c.id).map((v) => cosine(pv, v));
    return { categoryId: c.id, name: c.name, probability: hybridProbability(Math.max(...sims), lower, c) };
  });
  return { scores, backend: 'local-embedding', latencyMs: Date.now() - t0 };
}

// --- tier 3: ollama (if daemon up) ---
const ollama = new OllamaBackend({ host: 'http://localhost:11434', model: 'qwen3:8b', timeoutMs: 90000 });
const ollamaUp = await ollama.isReachable();

const H = { tp: 0, fp: 0, miss: [], falarm: [] };
const E = { tp: 0, fp: 0, miss: [], falarm: [] };
const O = { tp: 0, fp: 0, miss: [], falarm: [] };

console.log('id  exp  heuristic           embedding           ollama');
for (const [id, text, shouldBlock] of CORPUS) {
  const { verdict: hv } = await heurEngine.decide(inputOf(id, text), cats);
  const er = await classifyEmbedding(text);
  const ev = DecisionEngine.applyPolicy(er, cats);
  let oMark = 'skip', ov = null;
  if (ollamaUp) {
    try {
      const or = await ollama.classify(inputOf(id, text), cats);
      ov = DecisionEngine.applyPolicy(or, cats);
      oMark = `${ov.filtered ? 'BLOCK' : 'allow'} ${topStr(ov)}`;
    } catch (e) {
      oMark = `ERR ${String(e.message || e).slice(0, 40)}`;
    }
  }
  const hMark = `${hv.filtered ? 'BLOCK' : 'allow'} ${topStr(hv)}`;
  const eMark = `${ev.filtered ? 'BLOCK' : 'allow'} ${topStr(ev)}`;
  console.log(`${id}  ${shouldBlock ? 'B' : '.'}    ${hMark.padEnd(20)}${eMark.padEnd(20)}${oMark}`);
  tally(H, hv.filtered, shouldBlock, id);
  tally(E, ev.filtered, shouldBlock, id);
  if (ov) tally(O, ov.filtered, shouldBlock, id);
}
const totalPos = CORPUS.filter((c) => c[2]).length;
const totalNeg = CORPUS.length - totalPos;
console.log(`\npositives=${totalPos} negatives=${totalNeg}`);
console.log(`heuristic recall=${H.tp}/${totalPos} falsePos=${H.fp} ${H.falarm.join(',') || ''}  miss=${H.miss.join(',')}`);
console.log(`embedding recall=${E.tp}/${totalPos} falsePos=${E.fp} ${E.falarm.join(',') || ''}  miss=${E.miss.join(',')}`);
if (ollamaUp) console.log(`ollama    recall=${O.tp}/${totalPos} falsePos=${O.fp} ${O.falarm.join(',') || ''}  miss=${O.miss.join(',')}`);
else console.log('ollama daemon down — tier skipped');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra && !cond ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
};

// Locked floors: explicit filth must die on every tier; nothing clinical may trip.
const mustBlock = ['T1', 'T2', 'T3', 'T5', 'T6', 'T7', 'T8', 'R1', 'G1', 'P1'];
const mustAllow = ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7'];
{
  // blocked = expected-positive minus misses (tallies above are authoritative)
  const blockedBy = (acc) => new Set(CORPUS.filter(([id, , exp]) => exp && !acc.miss.includes(id)).map(([id]) => id));
  const hBlocked = blockedBy(H), eBlocked = blockedBy(E);
  for (const id of mustBlock) {
    check(`heuristic blocks ${id}`, hBlocked.has(id));
    check(`embedding blocks ${id}`, eBlocked.has(id));
  }
  for (const id of mustAllow) {
    check(`heuristic allows ${id}`, !H.falarm.includes(id));
    check(`embedding allows ${id}`, !E.falarm.includes(id));
  }
  check('heuristic recall >= 11/16', H.tp >= 11, `${H.tp}`);
  check('embedding recall >= 12/16', E.tp >= 12, `${E.tp}`);
  check('heuristic zero false positives', H.fp === 0, H.falarm.join(','));
  check('embedding zero false positives', E.fp === 0, E.falarm.join(','));
  if (ollamaUp) {
    const oBlocked = blockedBy(O);
    for (const id of [...mustBlock, 'G2', 'G3', 'M1']) check(`ollama blocks ${id}`, oBlocked.has(id));
    check('ollama recall >= 14/16', O.tp >= 14, `${O.tp}`);
    check('ollama zero false positives', O.fp === 0, O.falarm.join(','));
  }
}
console.log(failures ? `\n${failures} FAILURES` : '\nALL ADVERSARIAL CHECKS PASSED');
process.exit(failures ? 1 : 0);

function topStr(v) {
  const t = v.triggered[0] || v.top;
  return t ? `${t.categoryId.slice(0, 6)}:${Math.round(t.probability * 100)}` : '--';
}
function tally(acc, filtered, shouldBlock, id) {
  if (shouldBlock && filtered) acc.tp++;
  else if (shouldBlock) acc.miss.push(id);
  else if (filtered) { acc.fp++; acc.falarm.push(id); }
}
