// @ts-check
/**
 * Reading preferences (Romaji, Translation/Arti) and Theme persistence + DOM class syncing.
 */
import { appStore } from './store.js';

/** @typedef {import('./types.js').ReadingPrefs} ReadingPrefs */

export const READING_PREFS_KEY = 'kirakira_reading_prefs';
export const THEME_PREFS_KEY = 'kirakira_theme';

/**
 * Load saved reading preferences safely from localStorage.
 * @returns {ReadingPrefs}
 */
export function loadReadingPreferences() {
  /** @type {ReadingPrefs} */
  let prefs = { showRomaji: false, showTranslation: true };
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(READING_PREFS_KEY);
    if (saved) {
      try {
        prefs = { ...prefs, ...JSON.parse(saved) };
      } catch (e) {
        console.warn('Failed to parse reading preferences:', e);
      }
    }
  }
  appStore.setState({ readingPrefs: prefs });
  return prefs;
}

/**
 * Persist reading preferences to localStorage and update appStore.
 * @param {ReadingPrefs} prefs
 */
export function saveReadingPreferences(prefs) {
  const normalized = {
    showRomaji: !!prefs.showRomaji,
    showTranslation: !!prefs.showTranslation
  };
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(READING_PREFS_KEY, JSON.stringify(normalized));
  }
  appStore.setState({ readingPrefs: normalized });
}

/**
 * Update a toggle button's active/off CSS classes and inner ON/OFF badge.
 * @param {HTMLElement | null | undefined} btn
 * @param {boolean} isActive
 */
export function updateToggleBtnUI(btn, isActive) {
  if (!btn) return;
  btn.classList.toggle('active', isActive);
  btn.classList.toggle('off', !isActive);
  btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  const badge = btn.querySelector('.toggle-badge, .state-txt, strong');
  if (badge) {
    badge.textContent = isActive ? 'ON' : 'OFF';
  }
}

/**
 * Apply Romaji & Translation visibility classes to document.body and sync UI controls.
 * @param {ReadingPrefs} prefs
 * @param {Object} [dom]
 * @param {HTMLElement | null} [dom.headerToggleRomajiBtn]
 * @param {HTMLElement | null} [dom.headerToggleTransBtn]
 * @param {HTMLElement | null} [dom.drillHudToggleRomajiBtn]
 * @param {HTMLElement | null} [dom.drillHudToggleTransBtn]
 * @param {HTMLInputElement | null} [dom.setupToggleRomajiCheckbox]
 * @param {HTMLInputElement | null} [dom.setupToggleTransCheckbox]
 */
export function applyReadingPreferencesToDom(prefs, dom = {}) {
  if (!prefs || typeof document === 'undefined') return;
  const showRomaji = !!prefs.showRomaji;
  const showTrans = !!prefs.showTranslation;

  document.body.classList.toggle('hide-romaji', !showRomaji);
  document.body.classList.toggle('hide-translation', !showTrans);

  updateToggleBtnUI(dom.headerToggleRomajiBtn, showRomaji);
  updateToggleBtnUI(dom.headerToggleTransBtn, showTrans);
  updateToggleBtnUI(dom.drillHudToggleRomajiBtn, showRomaji);
  updateToggleBtnUI(dom.drillHudToggleTransBtn, showTrans);

  if (dom.setupToggleRomajiCheckbox) {
    dom.setupToggleRomajiCheckbox.checked = showRomaji;
  }
  if (dom.setupToggleTransCheckbox) {
    dom.setupToggleTransCheckbox.checked = showTrans;
  }

  const explorer = /** @type {any} */ (globalThis).transcriptExplorer;
  if (explorer && typeof explorer.updateDisplayToggles === 'function') {
    explorer.updateDisplayToggles(showRomaji, showTrans);
  }
}

/**
 * Load saved theme ('light' | 'dark').
 * @returns {'light' | 'dark'}
 */
export function loadTheme() {
  const saved = (typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_PREFS_KEY) : null) || 'light';
  /** @type {'light' | 'dark'} */
  const theme = saved === 'dark' ? 'dark' : 'light';
  appStore.setState({ theme });
  return theme;
}

/**
 * Toggle between light and dark themes and persist to localStorage.
 * @returns {'light' | 'dark'}
 */
export function toggleSavedTheme() {
  const isCurrentlyLight = typeof document !== 'undefined'
    ? document.body.classList.contains('light-theme')
    : appStore.get('theme') === 'light';
  /** @type {'light' | 'dark'} */
  const nextTheme = isCurrentlyLight ? 'dark' : 'light';
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(THEME_PREFS_KEY, nextTheme);
  }
  appStore.setState({ theme: nextTheme });
  return nextTheme;
}

/**
 * Apply theme classes to document.body / document.documentElement and update theme button.
 * @param {HTMLElement | null} [themeToggleBtn]
 * @returns {'light' | 'dark'}
 */
export function applyThemeToDom(themeToggleBtn = null) {
  const theme = loadTheme();
  const isLight = theme === 'light';
  if (typeof document !== 'undefined') {
    document.body.classList.toggle('light-theme', isLight);
    document.body.classList.toggle('dark-theme', !isLight);
    if (document.documentElement) {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }
  if (themeToggleBtn) {
    const iconEl = themeToggleBtn.querySelector('.theme-icon');
    if (iconEl) iconEl.textContent = isLight ? '☀️' : '🌙';
    themeToggleBtn.title = isLight
      ? 'Mode Terang aktif — klik untuk Mode Gelap'
      : 'Mode Gelap aktif — klik untuk Mode Terang';
  }
  return theme;
}
