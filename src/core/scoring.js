/**
 * Shared scoring primitives — dependency-free (no chrome, no transformers).
 * Used by LocalHeuristicBackend (token overlap) AND the embedding tier
 * (semantic similarity), so both improve from one place.
 *
 * Hybrid rule (embedding tier):
 *   known archetype → 0.55 * calibratedEmbedding + 0.45 * cueLexicon
 *   custom category → calibratedEmbedding only (pure zero-shot)
 */

const TOKEN_RE = /[a-z0-9]+(?:'[a-z]+)?/g;
// Han + Kana + Hangul: character + bigram tokens (Chinese has no spaces;
// bigrams give partial credit: 约炮加微信 shares 约炮/炮加/加微 with 约炮).
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

export function tokens(s) {
  const str = String(s || '').toLowerCase();
  const out = (str.match(TOKEN_RE) || []).filter((t) => t.length > 1);
  const cjk = str.match(CJK_RE) || [];
  for (const ch of cjk) out.push(ch);
  for (let i = 0; i + 1 < cjk.length; i++) out.push(cjk[i] + cjk[i + 1]);
  return out;
}

/** True when the text carries CJK content (routes to multilingual brains). */
export function isCjkDominant(text) {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}/.test(String(text || ''));
}

export function tokenSet(s) {
  return new Set(tokens(s));
}

/** Dice-ish overlap of post tokens vs category tokens. */
export function overlapScore(postTokens, catTokens) {
  if (postTokens.size === 0 || catTokens.size === 0) return 0;
  let hit = 0;
  for (const t of postTokens) if (catTokens.has(t)) hit++;
  const prec = hit / postTokens.size;
  const rec = hit / Math.min(catTokens.size, 24);
  if (prec + rec === 0) return 0;
  return (2 * prec * rec) / (prec + rec);
}

// Small cue lexicons per known archetype. Kept deliberately short and
// visible so contributors can improve them without touching model code.
export const CUES = {
  thirst: ['thirst', 'onlyfans', 'link in bio', 'hot single', 'daddy', 'mommy', 'baddie', 'bodycount', 'nsfw', '18+', 'sexy', 'horny', 'thong', 'bikini', 'shirtless', 'goon', 'naked', 'nude', 'masturbat', 'orgasm', 'deepthroat', 'sex tape', 'jerked off', 'jerking off', 'comment below',
    '约炮', '裸聊', '私拍', '外围', '援交', '包养', '一夜情', '激情', '高潮', '上床', '无码', '有码', '偷拍', '同城', '门槛', '红包', '看片', '加微信', '加微', '私聊', '脱衣', '大尺度', 'AV', '资源', '开车', '福利', '自慰', '性交'],
  rage: ['disgusting', 'corrupt', 'destroy', 'destroyed', 'stupid', 'idiot', 'libtard', 'magat', 'snowflake', 'owned', 'triggered', 'outrage', 'boycott', 'cancel',
    '傻逼', '脑残', '垃圾', '去死', '滚粗', '操你妈', '草泥马', '恶心', '愤怒', '抵制', '打倒', '汉奸', '卖国', '殖人', '公知', '恨国', '圣母', '白左', '粉红', '小粉红', 'nmsl', '孝子'],
  engagement: ['like if', 'retweet if', 'follow if', 'comment your', 'type amen', 'do you agree', '1000 likes', 'share if', 'tag someone', 'reply with', 'type yes', "type 'yes'", 'ignore if', 'comment your answer',
    '点赞', '转发', '关注', '评论', '扣1', '扣666', '互关', '互粉', '抽奖', '集赞', '三连', '一键三连', '帮砍一刀', '助力', '投票'],
  meme: ['meme', 'pov:', 'relatable', 'no one:', 'me fr', 'bro thinks', 'sigma', 'skibidi', 'ohio', 'gyatt',
    '玩梗', '表情包', '段子', '狗头', '抽象', '整活', '名场面'],
  gossip: ['dating', 'breakup', 'affair', 'divorce', 'spotted with', 'kardashian', 'swift', 'bieber', 'rumor', 'tea ☕', 'exposed',
    '吃瓜', '八卦', '绯闻', '恋情', '出轨', '塌房', '塌了', '实锤', '顶流'],
  crypto: ['crypto', 'bitcoin', 'btc ', 'eth ', 'solana', 'memecoin', '100x', 'airdrop', 'presale', 'to the moon', 'nft',
    '比特币', '以太坊', '空投', '百倍', '币圈', '炒币', '合约', '韭菜', '上所', '冲土狗', '土狗', '交易所', '链上', '撸毛'],
  spoiler: ['spoiler', 'ending explained', 'dies in', 'plot twist', 'season finale', 'episode',
    '剧透', '结局', '大结局', '慎入'],
  slop: ['as an ai', 'prompt in', 'midjourney', 'generated with ai', 'comment "prompt"', 'ai girlfriend',
    'AI生成', '提示词', 'ai绘画'],
};

/**
 * Near-certain signals: any single hit saturates the cue score AND lifts
 * the blend to a blocking floor. Chosen conservatively — words that occur
 * in clinical or neutral text (masturbat*, orgasm, destroy, cancel, escort
 * as in quest, woke as a verb) stay OUT. 'woke' is deliberately absent:
 * "I woke up early" is not ragebait. 'anal' matches by word, never inside
 * 'analysis'.
 */
export const STRONG_CUES = {
  thirst: ['pussy', 'dick', 'cock', 'tits', 'tit', 'cum', 'cumming', 'cuming', 'cumshot', 'creampie', 'anal', 'blowjob', 'handjob', 'porn', 'pornographic', 'xxx', 'nudes', 'onlyfans', 'goon', 'nsfw', '18+', 'horny', 'jerk off', 'jerked off', 'jerking off', 'sex tape',
    '约炮', '裸聊', '色情', '援交', '外围', '包养', '一夜情', '口交', '做爱', '无码', '偷拍', '私拍', '福利姬', '同城约', '大尺度', '脱衣', 'AV', '有码'],
  rage: ['libtard', 'magat', 'boycott', 'destroyed',
    '傻逼', '脑残', '操你妈', '草泥马', 'nmsl', '汉奸', '去死'],
  engagement: ['like if', 'retweet if', 'follow if', 'type amen', 'type yes', "type 'yes'", 'comment your answer', '1000 likes', 'share if', 'tag someone', 'reply with',
    '扣1', '扣666', '互关', '互粉', '一键三连', '帮砍一刀', '集赞'],
  meme: ['skibidi', 'ohio', 'gyatt'],
  gossip: ['塌房', '出轨', '绯闻'],
  crypto: ['100x', 'to the moon', 'presale', 'airdrop', 'memecoin',
    '空投', '百倍', '币圈', '炒币', '撸毛', '冲土狗', '土狗'],
  spoiler: [],
  slop: [],
};

export function archetypeOf(category) {
  const hay = `${category.name} ${category.description}`.toLowerCase();
  // Order matters: meme before engagement ('relatable-bait' contains 'bait');
  // \bmemes?\b so 'memecoin' stays crypto.
  if (/thirst|sexual|onlyfans|nsfw|sexy|attract|pornographic|erotic|约炮|色情|情色|性|裸|援交|无码/.test(hay)) return 'thirst';
  if (/rage|outrage|politic|farming|trigger|owning|傻逼|脑残|抵制|打倒|汉奸|去死|恶心|愤怒/.test(hay)) return 'rage';
  if (/\bmemes?\b|梗|表情包|段子|狗头|抽象|整活/.test(hay)) return 'meme';
  if (/engagement|bait|like.*(if|and)|low.?effort|low.?information|点赞|转发|关注|互关|抽奖|三连|投票|评论/.test(hay)) return 'engagement';
  if (/gossip|celebrity|drama|dating|瓜|八卦|塌房|出轨|绯闻|恋情|实锤/.test(hay)) return 'gossip';
  if (/crypto|bitcoin|memecoin|nft|promotion|币|空投|炒币|合约|韭菜|土狗|撸毛/.test(hay)) return 'crypto';
  if (/spoiler|ending|finale|剧透|结局/.test(hay)) return 'spoiler';
  if (/ai slop|generated|low.?quality ai|AI生成|提示词/.test(hay)) return 'slop';
  return null;
};

/** Whole words with common suffixes (goon→gooning, dick→dicks) while never
 *  matching inside longer words (anal≠analysis). Phrases and cues with
 *  non-word characters match by substring. */
export function cuePattern(cue) {
  if (/^\w+$/.test(cue)) return new RegExp(`\\b${cue}(?:s|es|ed|ing|d|ion|ions|er|ers)?\\b`, 'i');
  return null; // substring match
}

export function cueHits(textLower, list) {
  let hits = 0;
  for (const cue of list || []) {
    const pat = cuePattern(cue);
    if (pat ? pat.test(textLower) : textLower.includes(cue.toLowerCase())) hits++;
  }
  return hits;
}

export function cueScore(textLower, archetype) {
  if (!archetype || !CUES[archetype]) return 0;
  return clamp01(cueHits(textLower, CUES[archetype]) / 2); // 2+ cues saturates.
}

/** True when the text contains a near-certain category signal. */
export function hasStrongCue(textLower, archetype) {
  if (!archetype || !STRONG_CUES[archetype]) return false;
  return cueHits(textLower, STRONG_CUES[archetype]) > 0;
}

export function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

/**
 * Spread heuristic blends so thresholds like 0.65/0.8/0.9 discriminate.
 * Exact-zero blends (no overlap, no cues) map to exactly 0 — a total lack
 * of signal must read as 0%, never as a sigmoid floor (~7%).
 */
export function calibrateHeuristic(blend) {
  if (!(blend > 0)) return 0;
  return clamp01(sigmoid((blend - 0.28) * 9));
}

/**
 * Map MiniLM cosine similarity to a threshold-usable probability.
 * Measured on-board (all-MiniLM-L6-v2, max-of-prototypes): clear positives
 * 0.30–0.47, cousin categories 0.15–0.24, unrelated ≈ 0.0–0.14.
 */
export function calibrateEmbedding(sim) {
  return clamp01(sigmoid((sim - 0.24) * 22));
}

/**
 * Zero-shot prototypes for a category. Score = max cosine over these.
 * Generic (works for user-defined categories); the max keeps the closest
 * phrasing without any per-category tuning.
 * @param {{ name: string, description?: string }} cat
 * @returns {string[]}
 */
export function categoryPrototypes(cat) {
  const name = String(cat.name || '').trim();
  const desc = String(cat.description || '').trim();
  const protos = [name];
  if (desc) protos.push(`${name}: ${desc}`);
  protos.push(`This post is ${name}.`);
  return protos;
}

/** Cosine similarity of two same-length arrays (embeddings are normalized). */
export function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Hybrid probability for one category: semantic similarity + cue lexicon.
 * A near-certain vocabulary hit floors the result at 0.80 (clears every
 * default threshold except meme-0.90, which still needs semantic
 * confirmation) — explicit porn vocabulary IS the category.
 * @param {number} maxSim - max cosine over categoryPrototypes(cat).
 * @param {string} textLower - lowercased post text for cue matching.
 * @param {{ name: string, description?: string }} cat
 */
export function hybridProbability(maxSim, textLower, cat) {
  const arch = archetypeOf(cat);
  const emb = calibrateEmbedding(maxSim);
  if (!arch) return emb;
  const strong = hasStrongCue(textLower, arch);
  const blended = clamp01(0.55 * emb + 0.45 * cueScore(textLower, arch));
  return strong ? Math.max(blended, 0.8) : blended;
}

/** @param {number} p @returns {number} clamp to [0,1] */
export function clamp01(p) {
  if (!Number.isFinite(p)) return 0;
  return Math.min(1, Math.max(0, p));
}
