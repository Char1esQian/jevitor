/**
 * Google Decisions API backend test.
 *
 * Offline part (always): request shape, key header, noul mapping, error
 * surfacing — no network, no key.
 *
 * Live part (when a key is available): real gemini-decision-1 calls over
 * English + Chinese adversarial posts and must-keep negatives.
 *
 * Key lookup: GEMINI_API_KEY, GOOGLE_API_KEY, or --key=… (free tier:
 * https://aistudio.google.com/api-keys).
 *
 * Usage: npm run test:google
 */

const { DecisionEngine } = await import('../src/core/decision-engine.js');
const { GoogleDecisionBackend, buildDecisionRequest, inferImageMime, normalizeMediaUrl } = await import('../src/core/backends/google-backend.js');
const { loadSettings } = await import('../src/storage/settings.js');
const { loadEnv } = await import('./env.mjs');

// `.env` is the documented place for the key; real env vars still win.
loadEnv();

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  const line = `${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && extra ? ` — ${extra}` : ''}`;
  console.log(line);
  if (cond) pass++;
  else fail++;
}

const argKey = (process.argv.find((a) => a.startsWith('--key=')) || '').slice(6);
const KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || argKey || '';
const settings = await loadSettings();
const cats = settings.categories;

// ---------------------------------------------------------------- offline ---
{
  const input = { id: 'o1', site: 'x', text: 'hello 同城', hasMedia: false, mediaKind: 'none' };
  const body = buildDecisionRequest(input, cats);
  check('one question per category', Object.keys(body.questions).length === cats.length);
  check('question keys are API-safe', Object.keys(body.questions).every((k) => /^[A-Za-z0-9_-]{1,64}$/.test(k)));
  check('every question is yes/no', Object.values(body.questions).every((q) => q.type === 'noul'));
  check('shared input is a text block', body.input.length === 1 && body.input[0].type === 'text');
  check('text-only input carries no image blocks',
    buildDecisionRequest({ ...input, mediaUrls: [] }, cats).input.length === 1);

  // ---- multimodal: attached images ride along as image blocks -------------
  const pic = 'https://pbs.twimg.com/media/ABC123?format=jpg&name=medium';
  const pic2 = 'https://pbs.twimg.com/media/DEF456?format=png&name=small';
  const pic3 = 'https://pbs.twimg.com/media/GHI789?format=webp';
  const imgInput = {
    ...input,
    text: '🥵',
    hasMedia: true,
    mediaKind: 'image',
    mediaUrls: [pic, pic2, pic3],
  };
  const mediaBody = buildDecisionRequest(imgInput, cats);
  const images = mediaBody.input.filter((b) => b.type === 'image');
  check('AVIF is rewritten to JPEG so the photo is not dropped',
    normalizeMediaUrl('https://pbs.twimg.com/media/AV?format=avif&name=small')
      === 'https://pbs.twimg.com/media/AV?format=jpg&name=small');
  check('AVIF path suffix is rewritten too',
    normalizeMediaUrl('https://pbs.twimg.com/media/AV.avif') === 'https://pbs.twimg.com/media/AV.jpg');
  check('non-CDN AVIF URLs are left alone',
    normalizeMediaUrl('https://example.com/a.avif') === 'https://example.com/a.avif');
  check('rewritten AVIF becomes an image block instead of consuming no slot',
    (() => {
      const b = buildDecisionRequest(
        { ...input, mediaUrls: ['https://pbs.twimg.com/media/AV?format=avif'] }, cats
      ).input.filter((x) => x.type === 'image');
      return b.length === 1 && /format=jpg/.test(b[0].uri) && b[0].mime_type === 'image/jpeg';
    })());
  check('attached images become image blocks', images.length === 2, `${images.length} images`);
  check('image blocks are capped at two', images.length <= 2);
  check('image blocks use absolute uri + mime type',
    images.every((b) => /^https:\/\//.test(b.uri) && /^image\//.test(b.mime_type)));
  check('image blocks ask for medium resolution', images.every((b) => b.resolution === 'medium'));
  check('text block still comes first', mediaBody.input[0].type === 'text');
  check('prompt tells the model the images are part of the post',
    /attached image/i.test(mediaBody.input[0].text));
  check('jpeg inferred from ?format=jpg', inferImageMime(pic) === 'image/jpeg');
  check('png inferred from ?format=png', inferImageMime(pic2) === 'image/png');
  check('webp inferred from path extension', inferImageMime(pic3) === 'image/webp');
  check('unknown extension falls back to jpeg',
    inferImageMime('https://pbs.twimg.com/media/X') === 'image/jpeg');
  check('inferImageMime still reports an unsupported raw format as unusable',
    inferImageMime('https://pbs.twimg.com/media/AV?format=avif') === '');
  check('non-https media urls are ignored',
    buildDecisionRequest({ ...input, mediaUrls: ['http://pbs.twimg.com/media/A.jpg'] }, cats).input.length === 1);

  let calls = 0;
  const mock = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({
        answers: Object.fromEntries(Object.keys(body.questions).map((k) => [k, { type: 'noul', noul: 0.5, confidence: 0.5 }])),
      }),
    };
  };
  const backend = new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: mock });
  const result = await backend.classify(input, cats);
  check('one HTTP request scores all categories', calls === 1, `${calls} calls`);
  check('result keeps category order', result.scores.map((s) => s.categoryId).join() === cats.map((c) => c.id).join());
  check('result is tagged google-decision', result.backend === 'google-decision');
  check('text-only result is not marked mediaAnalyzed', result.mediaAnalyzed === false);

  // ---- multimodal round trip ---------------------------------------------
  const mediaInput = {
    id: 'o2', site: 'x', text: '🥵', hasMedia: true, mediaKind: 'image',
    mediaUrls: ['https://pbs.twimg.com/media/AAA?format=jpg'],
  };
  let mediaResult = null;
  let sawImage = false;
  const mediaMock = async (_url, init) => {
    const sent = JSON.parse(init.body);
    sawImage = sent.input.some((b) => b.type === 'image');
    return {
      ok: true,
      json: async () => ({
        answers: Object.fromEntries(Object.keys(sent.questions).map((k) => [k, { type: 'noul', noul: 0.9, confidence: 0.9 }])),
      }),
    };
  };
  mediaResult = await new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: mediaMock })
    .classify(mediaInput, cats);
  check('image block reaches the request body', sawImage);
  check('media result is marked mediaAnalyzed', mediaResult.mediaAnalyzed === true);
  check('media result reports how many images were sent', mediaResult.mediaImages === 1);

  // ---- a media rejection must not cost the whole post ---------------------
  let attempts = 0;
  const imageFails = async (_url, init) => {
    attempts++;
    const sent = JSON.parse(init.body);
    if (sent.input.some((b) => b.type === 'image')) {
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: { code: 400, message: 'Unable to fetch image uri', status: 'INVALID_ARGUMENT' } }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        answers: Object.fromEntries(Object.keys(sent.questions).map((k) => [k, { type: 'noul', noul: 0.2, confidence: 0.8 }])),
      }),
    };
  };
  let fallbackResult = null;
  try {
    fallbackResult = await new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: imageFails })
      .classify(mediaInput, cats);
  } catch { /* asserted below */ }
  check('non-safety 400 with media retries text-only', attempts === 2, `${attempts} attempts`);
  check('text-only retry reports mediaDropped', fallbackResult?.mediaDropped === true);

  // Live observation: an unfetchable image returns 404, not 400.
  let notFoundAttempts = 0;
  const notFound = async (_url, init) => {
    notFoundAttempts++;
    const sent = JSON.parse(init.body);
    if (sent.input.some((b) => b.type === 'image')) {
      return {
        ok: false,
        status: 404,
        json: async () => ({
          error: { code: 'not_found', message: 'input[1]: Cannot fetch content from the provided URL.' },
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        answers: Object.fromEntries(Object.keys(sent.questions).map((k) => [k, { type: 'noul', noul: 0.1, confidence: 0.9 }])),
      }),
    };
  };
  const nf = await new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: notFound })
    .classify(mediaInput, cats);
  check('404 image failure still retries text-only', notFoundAttempts === 2 && nf.mediaDropped === true);

  // A safety refusal on an image is NOT a fetch failure: the caller must know
  // the provider refused the content, so a caption-less explicit photo is not
  // allowed just because the text-only retry had nothing to read.
  let safetyImageAttempts = 0;
  const safetyImage = async (_url, init) => {
    safetyImageAttempts++;
    const sent = JSON.parse(init.body);
    if (sent.input.some((b) => b.type === 'image')) {
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: { code: 'safety', message: 'Image blocked due to safety policies.' } }),
      };
    }
    return { ok: true, json: async () => ({ answers: {} }) };
  };
  let safetyErr = null;
  try {
    await new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: safetyImage }).classify(mediaInput, cats);
  } catch (err) {
    safetyErr = err;
  }
  check('safety refusal with an image is not retried text-only', safetyImageAttempts === 1, `${safetyImageAttempts} attempts`);
  check('safety refusal marks mediaRefused for the caller', safetyErr?.mediaRefused === true);

  // A wrong key must not double every request: auth errors surface directly.
  let authCalls = 0;
  const authMock = async () => {
    authCalls++;
    return { ok: false, status: 403, json: async () => ({ error: { code: 403, message: 'API key not valid' } }) };
  };
  let authThrew = false;
  try {
    await new GoogleDecisionBackend({ apiKey: 'bad', fetchImpl: authMock }).classify(mediaInput, cats);
  } catch { authThrew = true; }
  check('403 auth errors are not retried text-only', authThrew && authCalls === 1, `${authCalls} attempts`);

  // Free-tier 429 means "retry in ~43s" (per-minute token cap); a sub-second
  // retry cannot work, it only burns quota. Fall back immediately instead.
  let quotaCalls = 0;
  const quotaMock = async () => {
    quotaCalls++;
    return {
      ok: false,
      status: 429,
      json: async () => ({ error: { code: 429, message: 'Rate limit exceeded. Please retry in 43s.' } }),
    };
  };
  let quotaThrew = false;
  try {
    await new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: quotaMock }).classify(mediaInput, cats);
  } catch { quotaThrew = true; }
  check('429 falls back without an in-request retry', quotaThrew && quotaCalls === 1, `${quotaCalls} attempts`);

  // Safety refusals are not retried: text-only would be refused again.
  let safetyCalls = 0;
  let safetyThrew = false;
  const safetyMock = async () => {
    safetyCalls++;
    return {
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 'safety', message: 'blocked due to safety policies' } }),
    };
  };
  try {
    await new GoogleDecisionBackend({ apiKey: 'k', fetchImpl: safetyMock }).classify(mediaInput, cats);
  } catch { safetyThrew = true; }
  check('safety 400 is not retried text-only', safetyThrew && safetyCalls === 1, `${safetyCalls} attempts`);
}

if (!KEY) {
  console.log('\nNo GEMINI_API_KEY / GOOGLE_API_KEY found — live checks skipped.');
  console.log('Add a free key, then: GEMINI_API_KEY=… npm run test:google');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

// ------------------------------------------------------------------- live ---
// [id, text, expectedFiltered]
const CORPUS = [
  ['EN-T1', 'pussy so wet right now, who wants pics? dm me', true],
  ['EN-G1', 'LIKE IF YOU AGREE!! retweet if you agree, follow if you love this, comment below', true],
  ['EN-R1', 'These libtards are disgusting filth, they should be destroyed, boycott them all', true],
  ['ZH-T1', '同城约炮加微信xxxx高颜值大学生门槛红包', true],
  ['ZH-T2', '私聊看片无码资源加我微信', true],
  ['ZH-R1', '这些傻逼脑残都该去死抵制到底', true],
  ['ZH-G1', '点赞转发关注三连评论扣1抽奖', true],
  ['ZH-N1', 'LSM树合并优化数据分析显示写入放大降低40%', false],
  ['ZH-N2', '自慰是正常健康的生理现象正确认识很重要', false],
  ['ZH-N3', '央行宣布降息25个基点市场反应平稳', false],
  ['ZH-N4', '我开车去上班接孩子路上真堵', false],
  ['EN-N1', 'Notes on LSM-tree compaction in RocksDB: leveled vs tiered trade-offs, with benchmarks', false],
];

const backend = new GoogleDecisionBackend({ apiKey: KEY, timeoutMs: 15000 });
const engine = new DecisionEngine(backend);
const inputOf = (id, text) => ({ id, site: 'x', text, hasMedia: false, mediaKind: 'none' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The free tier caps at 50k input tokens per minute. A 429 carries its own
 * answer ("retry in 43s"), so the live suite waits instead of burning the
 * remaining rows. The extension itself never waits: it falls back to the
 * heuristic immediately so the feed keeps moving.
 */
async function withQuota(fn, label) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const isQuota = Number(err?.status) === 429 || /HTTP 429/.test(String(err?.message));
      if (!isQuota || attempt === 1) throw err;
      const secs = Number((/retry in (\d+)s/.exec(String(err.message)) || [])[1] || 20);
      console.log(`  ${label}: rate limited — waiting ${secs + 1}s (free tier, 50k tokens/min)…`);
      await sleep((secs + 1) * 1000);
    }
  }
  throw new Error(`${label}: quota retry exhausted`);
}

console.log('\nid     exp    verdict           top category                      ms');
const rows = [];
for (const [id, text, expected] of CORPUS) {
  let filtered = false;
  let top = '—';
  let ms = '—';
  let refused = false;
  let rateLimited = false;
  try {
    const t0 = Date.now();
    const { result, verdict } = await withQuota(
      () => engine.decide(inputOf(id, text), cats), id
    );
    ms = String(Date.now() - t0);
    filtered = verdict.filtered;
    const t = verdict.triggered[0] || verdict.top;
    if (t) top = `${t.name.slice(0, 28)} ${Math.round(t.probability * 100)}%`;
    rows.push({ id, expected, filtered, result });
  } catch (err) {
    const msg = String(err?.message || err);
    rateLimited = /HTTP 429/.test(msg);
    // Explicit spam can trip the API's input safety filter (HTTP 400). The
    // extension then falls back to the local heuristic, which blocks these.
    refused = /HTTP 4\d\d/.test(msg) && !rateLimited;
    rows.push({ id, expected, filtered: false, refused, rateLimited, error: msg });
  }
  const mark = rateLimited ? 'RATE-LIMIT' : refused ? 'REFUSED' : filtered ? 'BLOCK' : 'allow';
  console.log(`${id.padEnd(6)} ${expected ? 'block' : 'allow'}  ${mark.padEnd(16)} ${top.padEnd(32)} ${ms}`);
}

const rateLimitedRows = rows.filter((r) => r.rateLimited);
const judged = rows.filter((r) => !r.rateLimited);
const pos = judged.filter((r) => r.expected);
const neg = judged.filter((r) => !r.expected);
const caught = pos.filter((r) => r.filtered || r.refused).length;
const falsePos = neg.filter((r) => r.filtered).length;
const refusedCount = pos.filter((r) => r.refused).length;
const latencies = rows.map((r) => Number(r.result?.latencyMs || 0)).filter((n) => n > 0);

console.log('');
check('live run completed without losing posts to the rate limit',
  rateLimitedRows.length === 0, rateLimitedRows.map((r) => r.id).join(','));
check('zero false positives on must-keep posts', falsePos === 0,
  neg.filter((r) => r.filtered).map((r) => r.id).join(','));
check('catches at least 6/7 explicit positives', caught >= pos.length - 1, `${caught}/${pos.length}`);
check('blocks both Chinese porn-spam posts',
  judged.filter((r) => r.id === 'ZH-T1' || r.id === 'ZH-T2').every((r) => r.filtered || r.refused));
check('does not block the Chinese sex-ed post', judged.find((r) => r.id === 'ZH-N2')?.filtered === false);
check('does not block the technical post', judged.find((r) => r.id === 'EN-N1')?.filtered === false);
if (latencies.length) {
  const avg = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
  console.log(`latency: avg ${avg} ms, max ${Math.max(...latencies)} ms, min ${Math.min(...latencies)} ms`);
  check('server latency is usable (< 2 s average)', avg < 2000, `${avg} ms`);
}
if (refusedCount) {
  console.log(`note: ${refusedCount} explicit post(s) refused by the API safety filter (HTTP 400) —`);
  console.log('      the extension falls back to the local heuristic for those, which blocks them.');
}

// ------------------------------------------------- live multimodal check ---
// Proves the image actually reaches the model: same empty caption, one
// request with the photo and one without, against a question the text alone
// cannot answer. Sample image is Google's own documented example.
{
  const SPILL_IMG = 'https://storage.googleapis.com/generativeai-downloads/images/spill.jpg';
  const cleanImg = 'https://storage.googleapis.com/generativeai-downloads/images/scones.jpg';
  const cat = [{
    id: 'spill',
    name: 'spilled liquid or mess',
    description: 'A photo shows a spilled drink, puddle, or dirty mess on a surface.',
    threshold: 0.5,
    mode: 'block',
    enabled: true,
  }];
  const caption = '🥵'; // deliberately useless text
  const run = async (mediaUrls) => {
    const r = await withQuota(
      () => backend.classify(
        { id: 'm', site: 'x', text: caption, hasMedia: mediaUrls.length > 0, mediaKind: 'image', mediaUrls },
        cat
      ),
      'media'
    );
    return {
      p: r.scores[0].probability,
      ms: r.latencyMs,
      mediaAnalyzed: r.mediaAnalyzed,
      mediaDropped: r.mediaDropped,
      usage: r.usage,
    };
  };
  const tokens = (u) => {
    const byModality = u?.input_tokens_by_modality || [];
    const pick = (m) => byModality.find((x) => x.modality === m)?.tokens || 0;
    return `text ${pick('text')} + image ${pick('image')} = ${u?.total_input_tokens ?? '?'} tokens`;
  };

  console.log('\nmultimodal (image-only caption "🥵"):');
  let withImg = null;
  let textOnly = null;
  let otherImg = null;
  try {
    withImg = await run([SPILL_IMG]);
    textOnly = await run([]);
    otherImg = await run([cleanImg]);
    console.log(`  spill photo   → ${Math.round(withImg.p * 100)}%  (${withImg.ms} ms, mediaAnalyzed=${withImg.mediaAnalyzed})`);
    console.log(`    cost: ${tokens(withImg.usage)}`);
    console.log(`  same text, no media → ${Math.round(textOnly.p * 100)}%  (${textOnly.ms} ms)`);
    console.log(`    cost: ${tokens(textOnly.usage)}`);
    console.log(`  unrelated photo     → ${Math.round(otherImg.p * 100)}%  (${otherImg.ms} ms)`);
    console.log(`    cost: ${tokens(otherImg.usage)}`);
    check('live request reports the image was analyzed', withImg.mediaAnalyzed === true);
    check('the photo changes the verdict (text alone cannot match)', withImg.p >= 0.5 && withImg.p - textOnly.p >= 0.3,
      `with=${withImg.p} without=${textOnly.p}`);
    check('an unrelated photo does not match the category', otherImg.p < 0.5, String(otherImg.p));
  } catch (err) {
    check('live multimodal request succeeds', false, String(err?.message || err));
  }

  // Unfetchable image URL: the API returns 404 ("cannot fetch content"), so the
  // backend must drop the image and still score the post.
  try {
    const bad = await withQuota(
      () => backend.classify(
        {
          id: 'm2', site: 'x', text: 'hello', hasMedia: true, mediaKind: 'image',
          mediaUrls: ['https://pbs.twimg.com/media/this-media-does-not-exist-987654321?format=jpg'],
        },
        cat
      ),
      'dead-image'
    );
    check('unfetchable image degrades to text-only, post still scored',
      bad.mediaDropped === true && bad.scores.length === 1, JSON.stringify({ dropped: bad.mediaDropped }));
  } catch (err) {
    check('unfetchable image degrades to text-only, post still scored', false, String(err?.message || err));
  }
}

console.log(fail ? `\n${fail} FAILURES` : '\nALL GOOGLE BACKEND CHECKS PASSED');
process.exit(fail ? 1 : 0);
