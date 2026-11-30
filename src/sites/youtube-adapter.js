/**
 * YouTube adapter — STUB for the post-MVP roadmap.
 *
 * Intended signals: title, channel, description, thumbnail, transcript,
 * recommended-video metadata. Intended targets: clickbait, repetitive
 * commentary, outrage content, low-information Shorts.
 *
 * Kept as a stub so the SiteAdapter seam is visible and contributors can
 * implement `observeItems`/`extractContent`/`applyFilter` without touching
 * the decision engine.
 */
export class YouTubeAdapter {
  constructor() {
    this.site = 'youtube';
  }
  detectFeed() {
    return /(^|\.)youtube\.com$/.test(location.hostname);
  }
  observeItems() {
    // TODO: observe ytd-rich-item-renderer / ytd-video-renderer + Shorts shelf.
    console.info('[jevitor] YouTube adapter not yet implemented (stub).');
    return () => {};
  }
  extractContent() {
    throw new Error('YouTubeAdapter.extractContent: not implemented');
  }
  applyFilter() {
    throw new Error('YouTubeAdapter.applyFilter: not implemented');
  }
}
