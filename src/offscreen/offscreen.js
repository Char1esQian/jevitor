/**
 * Offscreen document: the only place ONNX inference runs.
 *
 * - Imports the vendored Transformers.js web bundle (no CDN, no remote code).
 * - WASM backend files resolve from the same vendor dir (explicit wasmPaths —
 *   the bundle otherwise falls back to a jsdelivr CDN at runtime).
 * - Device pinned to 'wasm' (CPU SIMD): deterministic, no 28 MB WebGPU
 *   sidecar, no VRAM. Post texts are embedded on demand; category prototype
 *   vectors are cached (hash of model+name+description, cap 300).
 * - Model weights (~23 MB quantized MiniLM + tokenizer) download from
 *   Hugging Face on FIRST use only, then live in IndexedDB (browser cache).
 */

import { pipeline, env } from '../../vendor/transformers/transformers.web.min.js';
import {
  categoryPrototypes,
  cosine,
  hybridProbability,
  clamp01,
} from '../core/scoring.js';
import { hashText } from '../core/types.js';

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const PROTO_CACHE_MAX = 300;
const POST_MAX_CHARS = 1000;

const vendorBase = chrome.runtime.getURL('/vendor/transformers/');
env.backends.onnx.wasm.wasmPaths = {
  mjs: `${vendorBase}ort-wasm-simd-threaded.mjs`,
  wasm: `${vendorBase}ort-wasm-simd-threaded.wasm`,
};
env.allowRemoteModels = true;

let extractorPromise = null;
let extractorReady = false;
/** key: hash(model+name+description) → number[] prototype vectors */
const protoCache = new Map();

function loadState() {
  if (extractorReady) return 'ready';
  if (extractorPromise) return 'loading';
  return 'unloaded';
}

function getExtractor(onProgress) {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', MODEL_ID, {
      device: 'wasm',
      quantized: true,
      progress_callback: onProgress,
    })
      .then((ext) => {
        extractorReady = true;
        return ext;
      })
      .catch((err) => {
        extractorPromise = null; // allow retry on next classify
        throw err;
      });
  }
  return extractorPromise;
}

async function embed(extractor, text) {
  const out = await extractor(String(text).slice(0, POST_MAX_CHARS), {
    pooling: 'mean',
    normalize: true,
  });
  return Array.from(out.data);
}

async function prototypeVectors(extractor, cat) {
  const key = hashText(`${MODEL_ID}::${cat.name}::${cat.description || ''}`);
  const hit = protoCache.get(key);
  if (hit) return hit;
  const vecs = [];
  for (const proto of categoryPrototypes(cat)) {
    // eslint-disable-next-line no-await-in-loop
    vecs.push(await embed(extractor, proto));
  }
  protoCache.set(key, vecs);
  while (protoCache.size > PROTO_CACHE_MAX) {
    protoCache.delete(protoCache.keys().next().value);
  }
  return vecs;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;
  if (!msg.type.startsWith('jevitor:embed-')) return false; // SW's business.
  (async () => {

    if (msg.type === 'jevitor:embed-status') {
      sendResponse({ ok: true, status: { state: loadState(), model: MODEL_ID } });
      return;
    }

    if (msg.type === 'jevitor:embed-unload') {
      // Drop references; WASM heap is reclaimed when the SW closes this doc.
      extractorPromise = null;
      extractorReady = false;
      protoCache.clear();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'jevitor:embed-classify') {
      const t0 = Date.now();
      try {
        const text = String(msg.input?.text || '');
        if (!text.trim()) {
          sendResponse({ ok: true, result: { scores: [], backend: 'local-embedding', latencyMs: 0 } });
          return;
        }
        const extractor = await getExtractor();
        const postVec = await embed(extractor, text);
        const textLower = text.toLowerCase();
        const scores = [];
        for (const cat of msg.categories || []) {
          // eslint-disable-next-line no-await-in-loop
          const protos = await prototypeVectors(extractor, cat);
          let maxSim = -1;
          for (const pv of protos) {
            const s = cosine(postVec, pv);
            if (s > maxSim) maxSim = s;
          }
          scores.push({
            categoryId: cat.id,
            name: cat.name,
            probability: clamp01(hybridProbability(maxSim, textLower, cat)),
          });
        }
        sendResponse({
          ok: true,
          result: { scores, backend: 'local-embedding', latencyMs: Date.now() - t0 },
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    }
    // All other message types belong to the SW — ignore (no response).
  })();
  return true;
});
