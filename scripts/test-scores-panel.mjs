/**
 * Unit tests for the badge panel view-model (pure, no DOM).
 * Usage: npm run test:panel
 */
import { scoreRows, verdictText, escapeHtml, mediaNoteFor, mediaSummary, backendLabel } from '../src/content/scores-panel.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

const cats = [
  { id: 'thirst', name: 'thirst trap', threshold: 0.72, mode: 'block', enabled: true },
  { id: 'rage', name: 'ragebait', threshold: 0.8, mode: 'block', enabled: true },
  { id: 'meme', name: 'repetitive memes', threshold: 0.9, mode: 'block', enabled: false },
  { id: 'useful', name: 'useful technical content', threshold: 0.6, mode: 'preserve', enabled: true },
];
const result = {
  scores: [
    { categoryId: 'thirst', name: 'thirst trap', probability: 0.907 },
    { categoryId: 'rage', name: 'ragebait', probability: 0.14 },
    { categoryId: 'meme', name: 'repetitive memes', probability: 0.99 },
    { categoryId: 'useful', name: 'useful technical content', probability: 0.6 },
  ],
};

const rows = scoreRows(result, cats);
check('sorts desc by pct', rows.map((r) => r.categoryId).join(',') === 'thirst,useful,rage');
check('skips disabled categories', !rows.some((r) => r.categoryId === 'meme'));
check('pct rounds (0.907 -> 91)', rows[0].pct === 91);
check('over flag respects threshold', rows[0].over === true && rows[2].over === false);
check('boundary: p >= thr counts as over (useful 0.6 >= 0.6)',
  rows.find((r) => r.categoryId === 'useful').over === true);
check('preserve mode survives', rows.find((r) => r.categoryId === 'useful').mode === 'preserve');
check('empty result -> empty rows', scoreRows(null, cats).length === 0);
check('missing score skipped', scoreRows({ scores: [] }, cats).length === 0);

check('verdict null', verdictText(null) === 'Not scored yet.');
check('filtered single',
  verdictText({ filtered: true, triggered: [{ name: 'thirst trap', probability: 0.907 }], preservedBy: null, top: null })
  === 'Filtered — thirst trap 91%');
check('filtered multi has +N more',
  verdictText({ filtered: true, triggered: [{ name: 'a', probability: 0.9 }, { name: 'b', probability: 0.85 }], preservedBy: null, top: null })
  === 'Filtered — a 90% +1 more');
check('preserved mentions keeper',
  verdictText({ filtered: false, triggered: [], preservedBy: { name: 'useful technical content', probability: 0.8 }, top: null })
  === 'Allowed ✓ — kept by “useful technical content” 80%');
check('allowed with top',
  verdictText({ filtered: false, triggered: [], preservedBy: null, top: { name: 'meme', probability: 0.41 } })
  === 'Allowed ✓ — top: meme 41% (below threshold)');
check('allowed no top',
  verdictText({ filtered: false, triggered: [], preservedBy: null, top: null })
  === 'Allowed ✓ — nothing fired.');

check('escapeHtml', escapeHtml('<a href="x">&\'') === '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');

check('media note for media-only post',
  mediaNoteFor({ hasMedia: true, text: '🥵 link in bio' }) !== null);
check('no media note for text posts',
  mediaNoteFor({ hasMedia: false, text: '🥵 link in bio' }) === null);
check('no media note when text carries the signal',
  mediaNoteFor({
    hasMedia: true,
    text: 'A long and detailed textual argument with more than forty characters in it',
    mediaUrls: ['https://pbs.twimg.com/media/X?format=jpg'],
  }) === null);
check('no media note for empty input', mediaNoteFor(null) === null);
check('no media note when the model analyzed the images',
  mediaNoteFor({ hasMedia: true, text: '🥵 link in bio' }, { mediaAnalyzed: true }) === null);
check('note says text-only when media was dropped',
  /text only/.test(mediaNoteFor({ hasMedia: true, text: '🥵' }, { mediaDropped: true }) || ''));
check('note names the user media opt-out',
  /Media analysis is off/.test(
    mediaNoteFor({ hasMedia: true, text: '🥵' }, { mediaOff: true }) || ''
  ));
check('note names an unexposed page image',
  /no image/.test(
    mediaNoteFor({ hasMedia: true, text: '🥵', mediaMissing: true }, {}) || ''
  ));
check('note says the provider refused a sensitive image',
  /refused/.test(
    mediaNoteFor(
      { hasMedia: true, text: '🥵', mediaUrls: ['https://pbs.twimg.com/media/X?format=jpg'] },
      { mediaRefused: true }
    ) || ''
  ));
check('long text hides the text-only caveat even with media',
  mediaNoteFor(
    {
      hasMedia: true,
      text: 'A long and detailed textual argument with more than forty characters in it',
      mediaUrls: ['https://pbs.twimg.com/media/X?format=jpg'],
    },
    { mediaAnalyzed: false, backend: 'local-heuristic' }
  ) === null);
check('local backend caveat names the text-only limitation',
  /text only/.test(
    mediaNoteFor(
      { hasMedia: true, text: '🥵', mediaUrls: ['https://pbs.twimg.com/media/X?format=jpg'] },
      { mediaAnalyzed: false, backend: 'local-heuristic' }
    ) || ''
  ));
check('backend label for the media safety hold',
  backendLabel('media-guard') === 'media safety hold');
check('media summary names one analyzed image',
  mediaSummary({ mediaAnalyzed: true, mediaImages: 1 }) === ' · 1 image read');
check('media summary names two analyzed images',
  mediaSummary({ mediaAnalyzed: true, mediaImages: 2 }) === ' · 2 images read');
check('media summary is silent when no image was read',
  mediaSummary({ mediaAnalyzed: false, mediaImages: 0 }) === '');
check('media summary defaults to one when the count is missing',
  mediaSummary({ mediaAnalyzed: true }) === ' · 1 image read');
check('media summary names a partial carousel',
  mediaSummary({ mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 6 }) === ' · 4 of 6 images read');
check('media summary ignores a smaller declared count',
  mediaSummary({ mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 2 }) === ' · 4 images read');
check('media note names a partial carousel',
  String(
    mediaNoteFor(
      { hasMedia: true, mediaUrls: ['https://pbs.twimg.com/media/A'], text: 'long caption '.repeat(10) },
      { mediaAnalyzed: true, mediaImages: 4, mediaDeclared: 6, mediaTruncated: true }
    ) || ''
  ).includes('4 of 6'));
check('media note names X\'s sensitive-content gate',
  String(
    mediaNoteFor(
      { hasMedia: true, mediaUrls: ['https://pbs.twimg.com/media/A'], mediaGated: true, text: 'anything' },
      { mediaAnalyzed: true, mediaImages: 1 }
    ) || ''
  ).includes('sensitive-content warning'));

check('backend label for google tier', backendLabel('google-decision') === 'Google Decisions');
check('backend label falls back to raw id', backendLabel('something-new') === 'something-new');
check('backend label handles no backend', backendLabel(undefined) === 'jevitor');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
