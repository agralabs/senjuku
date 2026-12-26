// @ts-check
/**
 * Lightweight EventTarget-based pub/sub store for shared frontend state.
 * Replaces ad-hoc window.* cross-module coupling.
 */

/** @typedef {import('./types.js').ReadingPrefs} ReadingPrefs */
/** @typedef {import('./types.js').UserProfile} UserProfile */

/**
 * @typedef {Object} AppState
 * @property {UserProfile | null} user
 * @property {string} activeTab
 * @property {ReadingPrefs} readingPrefs
 * @property {'light' | 'dark'} theme
 * @property {boolean} soundEnabled
 * @property {number[]} selectedLessons
 * @property {boolean} drillActive
 */

class AppStore extends EventTarget {
  constructor() {
    super();
    /** @type {AppState} */
    this._state = {
      user: null,
      activeTab: 'drill',
      readingPrefs: { showRomaji: false, showTranslation: true },
      theme: 'light',
      soundEnabled: true,
      selectedLessons: [1],
      drillActive: false
    };
  }

  /**
   * Read the current state snapshot.
   * @returns {Readonly<AppState>}
   */
  getState() {
    return this._state;
  }

  /**
   * Read a single key from state.
   * @template {keyof AppState} K
   * @param {K} key
   * @returns {AppState[K]}
   */
  get(key) {
    return this._state[key];
  }

  /**
   * Update one or more state keys and notify subscribers.
   * @param {Partial<AppState>} patch
   */
  setState(patch) {
    const prev = { ...this._state };
    this._state = { ...this._state, ...patch };
    const changedKeys = Object.keys(patch);
    this.dispatchEvent(new CustomEvent('change', {
      detail: { state: this._state, prev, changedKeys }
    }));
    for (const key of changedKeys) {
      this.dispatchEvent(new CustomEvent(`change:${key}`, {
        detail: { value: this._state[/** @type {keyof AppState} */ (key)], prev: prev[/** @type {keyof AppState} */ (key)], state: this._state }
      }));
    }
  }

  /**
   * Subscribe to all state changes or a specific key (e.g., 'user', 'activeTab', 'readingPrefs').
   * @param {string} keyOrAll - Key name or '*' for all changes
   * @param {(detail: any) => void} listener
   * @returns {() => void} unsubscribe function
   */
  subscribe(keyOrAll, listener) {
    const eventName = keyOrAll === '*' ? 'change' : `change:${keyOrAll}`;
    /** @param {Event} ev */
    const handler = (ev) => listener(/** @type {CustomEvent} */ (ev).detail);
    this.addEventListener(eventName, handler);
    return () => this.removeEventListener(eventName, handler);
  }
}

export const appStore = new AppStore();
