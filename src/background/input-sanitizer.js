/** Only public X post media may cross the hosted-classifier boundary. */
export function sanitizePostInput(raw) {
  const mediaUrls = [];
  for (const value of Array.isArray(raw?.mediaUrls) ? raw.mediaUrls : []) {
    try {
      const url = new URL(String(value));
      if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com' || url.href.length > 1024) continue;
      if (/^\/(?:profile_images|profile_banners|emoji|hashflags)\//i.test(url.pathname)) continue;
      if (!mediaUrls.includes(url.href)) mediaUrls.push(url.href);
    } catch { /* invalid media URL */ }
  }
  return { id: String(raw?.id || ''), site: 'x', text: String(raw?.text || '').slice(0, 4000),
    hasMedia: Boolean(raw?.hasMedia) || mediaUrls.length > 0,
    mediaKind: ['none', 'image', 'video', 'unknown'].includes(raw?.mediaKind) ? raw.mediaKind : 'unknown',
    mediaUrls: mediaUrls.slice(0, 8) };
}
