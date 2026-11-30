/**
 * Media URL extraction helpers (X adapter).
 *
 * The browser DOM path is exercised manually; these pure helpers decide which
 * URLs can become image blocks. A profile picture or emoji must never be
 * mistaken for post content, and a sensitive-media CSS background must not be
 * lost. No DOM is touched here.
 *
 * Usage: npm run test:media
 */

const {
  cleanMediaUrl,
  parseSrcset,
  cssUrls,
  isPostMediaUrl,
  mediaIdentity,
} = await import('../src/sites/x-adapter.js');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && extra ? ` — ${extra}` : ''}`);
  if (cond) pass++;
  else fail++;
}

// ------------------------------------------------------------ cleanMediaUrl ---
{
  check('html entities are decoded',
    cleanMediaUrl('https://pbs.twimg.com/media/A?format=jpg&amp;name=small')
      === 'https://pbs.twimg.com/media/A?format=jpg&name=small');
  check('quoted url() is unwrapped',
    cleanMediaUrl('url("https://pbs.twimg.com/media/A?format=jpg")')
      === 'https://pbs.twimg.com/media/A?format=jpg');
  check('single-quoted url() is unwrapped',
    cleanMediaUrl("url('https://pbs.twimg.com/media/A?format=webp')")
      === 'https://pbs.twimg.com/media/A?format=webp');
  check('protocol-relative URLs become https',
    cleanMediaUrl('//pbs.twimg.com/media/A?format=jpg')
      === 'https://pbs.twimg.com/media/A?format=jpg');
  check('empty input stays empty', cleanMediaUrl(null) === '');
}

// --------------------------------------------------------------- parseSrcset ---
{
  const set = parseSrcset(
    'https://pbs.twimg.com/media/A?format=jpg&name=small 1x, ' +
    'https://pbs.twimg.com/media/A?format=jpg&name=medium 2x'
  );
  check('srcset yields every candidate', set.length === 2, JSON.stringify(set));
  check('srcset strips width descriptors',
    set[0] === 'https://pbs.twimg.com/media/A?format=jpg&name=small');
  check('srcset tolerates blank input', parseSrcset('').length === 0);
}

// ------------------------------------------------------------------ cssUrls ---
{
  const urls = cssUrls(
    'background-image: url("https://pbs.twimg.com/media/A?format=jpg"), ' +
    'linear-gradient(#000, #fff), url(https://pbs.twimg.com/media/B?format=webp)'
  );
  check('CSS background images are found', urls.length === 2, JSON.stringify(urls));
  check('CSS gradients are ignored', urls.every((u) => u.startsWith('https://pbs.twimg.com/media/')));
}

// ------------------------------------------------------------ isPostMediaUrl ---
{
  check('photo is post media',
    isPostMediaUrl('https://pbs.twimg.com/media/ABC123?format=jpg'));
  check('video thumbnail is post media',
    isPostMediaUrl('https://pbs.twimg.com/amplify_video_thumb/123/img/x.jpg'));
  check('tweet video thumbnail is post media',
    isPostMediaUrl('https://pbs.twimg.com/tweet_video_thumb/ABC.jpg'));
  check('avatar is not post media',
    !isPostMediaUrl('https://pbs.twimg.com/profile_images/1/avatar_bigger.jpg'));
  check('profile banner is not post media',
    !isPostMediaUrl('https://pbs.twimg.com/profile_banners/1/123'));
  check('emoji is not post media',
    !isPostMediaUrl('https://pbs.twimg.com/emoji/v2/svg/1f30d.svg'));
  check('hashflag is not post media',
    !isPostMediaUrl('https://pbs.twimg.com/hashflags/Thing.png'));
  check('http is rejected',
    !isPostMediaUrl('http://pbs.twimg.com/media/A?format=jpg'));
  check('another host is rejected',
    !isPostMediaUrl('https://example.com/media/A?format=jpg'));
  check('bare CDN root is rejected', !isPostMediaUrl('https://pbs.twimg.com/'));
  check('garbage is rejected', !isPostMediaUrl('not a url'));
}

// ------------------------------------------------------------ mediaIdentity ---
{
  const small = 'https://pbs.twimg.com/media/SAME?format=jpg&name=small';
  const medium = 'https://pbs.twimg.com/media/SAME?format=avif&name=medium';
  const other = 'https://pbs.twimg.com/media/OTHER?format=jpg&name=small';
  check('renditions of one photo share an identity',
    mediaIdentity(small) === mediaIdentity(medium));
  check('different photos do not share an identity',
    mediaIdentity(small) !== mediaIdentity(other));
  check('identity ignores protocol case and host case',
    mediaIdentity('HTTPS://PBS.TWIMG.COM/media/X?format=jpg') === 'pbs.twimg.com/media/X');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
