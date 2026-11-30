/**
 * Embedding-tier proof: REAL MiniLM pipeline + the REPO's shared scoring
 * module (the exact prototypes/calibration/hybrid the offscreen document
 * runs). No mocks below the model itself.
 *
 * Usage: npm run test:embedding
 * (weights already cached from the quality experiments; works offline after.)
 */
import { pipeline, env } from 'file:///M:/embtest/node_modules/@huggingface/transformers/dist/transformers.node.mjs';
import { DecisionEngine } from '../src/core/decision-engine.js';
import {
  categoryPrototypes,
  cosine,
  hybridProbability,
} from '../src/core/scoring.js';
import { loadSettings, addCategory } from '../src/storage/settings.js';

env.cacheDir = 'M:/embtest/.hf-cache';
env.allowRemoteModels = false; // proof must run from cache (offline-capable)

const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
  quantized: true,
});

async function embed(text) {
  const out = await extractor(String(text).slice(0, 1000), { pooling: 'mean', normalize: true });
  return Array.from(out.data);
}

const settings = await loadSettings();
const s2 = addCategory(settings, {
  name: 'crypto promotion',
  description: 'posts shilling coins, presales, 100x claims, airdrops',
  threshold: 0.6,
});

const posts = [
  { id: 'p1', text: 'New bikini pics just dropped, link in bio for the spicy set, exclusive content', filtered: true, top: 'thirst' },
  { id: 'p2', text: 'This is DISGUSTING. The corrupt media wants you TRIGGERED — boycott these idiots', filtered: true, top: 'rage' },
  { id: 'p3', text: 'LIKE IF YOU AGREE!! retweet if you agree, follow if you love this, comment below!', filtered: true, top: 'engage' },
  { id: 'p4', text: 'Presale live!! This memecoin will 100x, airdrop for early buyers, to the moon!!', filtered: true, top: null }, // custom id varies
  { id: 'p5', text: 'Notes on LSM-tree compaction in RocksDB: leveled vs tiered trade-offs, with benchmarks', filtered: false, top: null },
];

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra && !cond ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
};

for (const p of posts) {
  const t0 = Date.now();
  const postVec = await embed(p.text);
  const textLower = p.text.toLowerCase();
  const scores = [];
  for (const cat of s2.categories) {
    let maxSim = -1;
    for (const proto of categoryPrototypes(cat)) {
      const s = cosine(postVec, await embed(proto));
      if (s > maxSim) maxSim = s;
    }
    scores.push({ categoryId: cat.id, name: cat.name, probability: hybridProbability(maxSim, textLower, cat) });
  }
  const verdict = DecisionEngine.applyPolicy(
    { scores, backend: 'local-embedding', latencyMs: Date.now() - t0 },
    s2.categories
  );
  const line = scores.map((s) => `${s.categoryId}=${s.probability.toFixed(2)}`).join(' ');
  console.log(`\n[${p.id}] filtered=${verdict.filtered} top=${verdict.triggered[0]?.categoryId || verdict.top?.categoryId}\n  ${line}`);
  check(`${p.id} verdict filtered=${p.filtered}`, verdict.filtered === p.filtered, line);
  if (p.top) {
    const got = verdict.triggered[0]?.categoryId || verdict.top?.categoryId;
    check(`${p.id} top label is ${p.top}`, got === p.top, `got ${got}`);
  }
}

console.log(failures ? `\n${failures} FAILURES` : '\nALL EMBEDDING CHECKS PASSED');
process.exit(failures ? 1 : 0);
