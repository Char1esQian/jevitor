/**
 * Model lifecycle manager: lazy-load expensive components only when a feed
 * tab is active, pause on background, release after inactivity.
 *
 * ```text
 * feed active → ensureLoaded('text') → classify
 * hidden      → pause() (drain queue, keep warm IDLE_RELEASE_MS)
 * idle 5 min  → release() large buffers
 * ```
 */
export const IDLE_RELEASE_MS = 5 * 60 * 1000;

export class ModelManager {
  /**
   * @param {{ loadText?: () => Promise<void>, loadVision?: () => Promise<void>,
   *   releaseAll?: () => Promise<void> }} hooks
   */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.textReady = false;
    this.visionReady = false;
    this.paused = false;
    /** @type {ReturnType<typeof setTimeout>|null} */
    this._idleTimer = null;
    this._onVisibility = this._onVisibility.bind(this);
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', this._onVisibility);
    }
  }

  /** Call when a feed becomes active / item needs classification. */
  async ensureText() {
    this._cancelIdle();
    this.paused = false;
    if (this.textReady) return;
    if (this.hooks.loadText) await this.hooks.loadText();
    this.textReady = true;
  }

  /** Lazy vision path: only for media posts. */
  async ensureVision() {
    this._cancelIdle();
    if (this.visionReady) return false; // MVP: no vision model ships.
    if (this.hooks.loadVision) await this.hooks.loadVision();
    this.visionReady = true;
    return true;
  }

  /** Page backgrounded: pause inference, keep buffers warm briefly. */
  pause() {
    this.paused = true;
    this._cancelIdle();
    if (typeof setTimeout !== 'undefined') {
      this._idleTimer = setTimeout(() => void this.release(), IDLE_RELEASE_MS);
    }
  }

  /** Release large model resources after inactivity. */
  async release() {
    this._cancelIdle();
    if (this.hooks.releaseAll) await this.hooks.releaseAll();
    this.textReady = false;
    this.visionReady = false;
  }

  /** True if inference should be deferred (backgrounded). */
  get shouldDefer() {
    return this.paused && typeof document !== 'undefined' && document.hidden;
  }

  _onVisibility() {
    if (typeof document === 'undefined') return;
    if (document.hidden) this.pause();
    else {
      this.paused = false;
      this._cancelIdle();
    }
  }

  _cancelIdle() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  destroy() {
    this._cancelIdle();
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
  }
}
