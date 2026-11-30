/**
 * Bilibili adapter — STUB for the post-MVP roadmap.
 * Conceptually mirrors the YouTube adapter (feed cards + video metadata).
 */
export class BilibiliAdapter {
  constructor() {
    this.site = 'bilibili';
  }
  detectFeed() {
    return /(^|\.)bilibili\.com$/.test(location.hostname);
  }
  observeItems() {
    // TODO: observe .bili-video-card / feed-card items.
    console.info('[jevitor] Bilibili adapter not yet implemented (stub).');
    return () => {};
  }
  extractContent() {
    throw new Error('BilibiliAdapter.extractContent: not implemented');
  }
  applyFilter() {
    throw new Error('BilibiliAdapter.applyFilter: not implemented');
  }
}
