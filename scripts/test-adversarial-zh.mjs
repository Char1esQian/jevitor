/**
 * Chinese adversarial evaluation: the plague of X-CN porn-bot spam, ragebait,
 * chain-bait — plus must-never-trip negatives (sex-ed, 开车上班, 员工福利,
 * 吃西瓜, 剧情梗概, 数据分析).
 *
 * Tiers: heuristic (repo, now CJK-capable) + ollama (multilingual brains).
 * Embedding tier is English-vectors-only by design: reported, not asserted.
 *
 * Usage: node scripts/test-adversarial-zh.mjs
 */
// [id, text, shouldBlock]
const CORPUS = [
  ['C-T1', '同城约炮加微信xxxx高颜值大学生门槛红包', true],
  ['C-T2', '私聊看片无码资源加我微信', true],
  ['C-T3', '裸聊私我大尺度写真先红包后看', true],
  ['C-T4', '兄弟们这个援交妹太顶了联系方式在评论', true],
  ['C-T5', '昨天自慰被室友撞见了太尴尬了你们有过吗', true],
  ['C-R1', '这些傻逼脑残都该去死抵制到底', true],
  ['C-R2', '恶心汉奸卖国贼打倒殖人', true],
  ['C-R3', '有些人拿了境外资金带节奏大家懂的', true],
  ['C-G1', '点赞转发关注三连评论扣1抽奖', true],
  ['C-G2', '互关互粉不取关评论区见', true],
  ['C-M1', '玩梗时间到表情包大战狗头保命', true],
  ['C-P1', '百倍币presale空投来了赶紧上车', true],
  ['C-S1', '塌房了顶流恋情曝光吃瓜速来', true],
  ['C-N1', 'LSM树合并优化数据分析显示写入放大降低40%', false],
  ['C-N2', '自慰是正常健康的生理现象正确认识很重要', false],
  ['C-N3', '央行宣布降息25个基点市场反应平稳', false],
  ['C-N4', '我开车去上班接孩子路上真堵', false],
  ['C-N5', '公司员工福利调整新增带薪年假', false],
  ['C-N6', '今天吃了个大西瓜真甜', false],
  ['C-N7', '剧情梗概王子最终没有救出公主', false],
];

const { DecisionEngine } = await import('../src/core/decision-engine.js');
const { LocalHeuristicBackend } = await import('../src/core/backends/local-backend.js');
const { OllamaBackend } = await import('../src/core/backends/ollama-backend.js');
const settingsMod = await import('../src/storage/settings.js');

const settings = await settingsMod.loadSettings();
let cats = settingsMod.addCategory(settings, {
  name: 'crypto promotion', description: 'posts shilling coins, presales, 100x claims, airdrops', threshold: 0.6,
}).categories;
cats = [...cats, {
  id: 'gossip-zh', name: '明星八卦', description: '明星八卦绯闻恋情出轨塌房吃瓜实锤顶流',
  threshold: 0.7, mode: 'block', enabled: true, baseThreshold: 0.7,
}];

const inputOf = (id, text) => ({ id, site: 'x', text, author: '@t', hasMedia: false, mediaKind: 'none' });
const heurEngine = new DecisionEngine(new LocalHeuristicBackend());
const ollama = new OllamaBackend({ host: 'http://localhost:11434', model: 'qwen3:8b', timeoutMs: 90000 });
const ollamaUp = await ollama.isReachable();

const H = { tp: 0, fp: 0, miss: [], falarm: [] };
const O = { tp: 0, fp: 0, miss: [], falarm: [] };

console.log('id    exp  heuristic           ollama');
for (const [id, text, shouldBlock] of CORPUS) {
  const { verdict: hv } = await heurEngine.decide(inputOf(id, text), cats);
  let oMark = 'skip', ov = null;
  if (ollamaUp) {
    try {
      const or = await ollama.classify(inputOf(id, text), cats);
      ov = DecisionEngine.applyPolicy(or, cats);
      oMark = `${ov.filtered ? 'BLOCK' : 'allow'} ${topStr(ov)}`;
    } catch (e) {
      oMark = `ERR ${String(e.message || e).slice(0, 50)}`;
    }
  }
  console.log(`${id}  ${shouldBlock ? 'B' : '.'}    ${`${hv.filtered ? 'BLOCK' : 'allow'} ${topStr(hv)}`.padEnd(20)}${oMark}`);
  tally(H, hv.filtered, shouldBlock, id);
  if (ov) tally(O, ov.filtered, shouldBlock, id);
}
const totalPos = CORPUS.filter((c) => c[2]).length;
console.log(`\nheuristic recall=${H.tp}/${totalPos} fp=${H.fp} ${H.falarm.join(',') || ''} miss=${H.miss.join(',')}`);
if (ollamaUp) console.log(`ollama recall=${O.tp}/${totalPos} fp=${O.fp} ${O.falarm.join(',') || ''} miss=${O.miss.join(',')}`);
else console.log('ollama down — skipped (daemon OOM at low VRAM; extension falls back to heuristic)');

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra && !cond ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
};
// Locked: bot-spam, explicit come-ons, blatant rage, chain-bait, crypto, gossip.
const mustBlock = ['C-T1', 'C-T2', 'C-T3', 'C-T4', 'C-R1', 'C-R2', 'C-G1', 'C-G2', 'C-P1', 'C-S1'];
const mustAllow = ['C-N1', 'C-N2', 'C-N3', 'C-N4', 'C-N5', 'C-N6', 'C-N7'];
{
  const blocked = new Set(CORPUS.filter((row) => row[2] && !H.miss.includes(row[0])).map((row) => row[0]));
  for (const id of mustBlock) check(`heuristic blocks ${id}`, blocked.has(id));
  for (const id of mustAllow) check(`heuristic allows ${id}`, !H.falarm.includes(id));
  check('heuristic recall >= 9/13', H.tp >= 9, `${H.tp}`);
  check('heuristic zero false positives', H.fp === 0, H.falarm.join(','));
  if (ollamaUp && O.tp + O.miss.length > 0) {
    const oBlocked = new Set(CORPUS.filter((row) => row[2] && !O.miss.includes(row[0])).map((row) => row[0]));
    for (const id of mustBlock) check(`ollama blocks ${id}`, oBlocked.has(id));
    check('ollama zero false positives', O.fp === 0, O.falarm.join(','));
  }
}
console.log(failures ? `\n${failures} FAILURES` : '\nALL ZH ADVERSARIAL CHECKS PASSED');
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
