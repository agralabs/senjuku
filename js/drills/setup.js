// @ts-check
/**
 * Pure helpers for Daily Drill setup persistence, summary formatting, and daily goal stats.
 */

export const LAST_SETUP_KEY = 'senjuku_last_setup_v1';

/**
 * @typedef {Object} SavedDrillSetup
 * @property {'quiz' | 'learning'} sessionType
 * @property {string | null} inputFormat
 * @property {string} mode
 * @property {string | null} learningTypingSubtype
 * @property {string | null} learningBoosterSubtype
 * @property {number[]} lessons
 */

/**
 * Save last drill setup configuration to localStorage.
 * @param {SavedDrillSetup} payload
 */
export function persistLastSetup(payload) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LAST_SETUP_KEY, JSON.stringify(payload));
  } catch (_) {
    // Ignore storage quota / private mode errors
  }
}

/**
 * Load saved drill setup configuration from localStorage.
 * @returns {Partial<SavedDrillSetup> | null}
 */
export function readLastSetup() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LAST_SETUP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

/**
 * Format selected lesson numbers for compact summary display.
 * @param {number[]} selected
 * @param {number} totalLessons
 * @returns {string}
 */
export function formatSelectedLessonsSummary(selected, totalLessons) {
  if (!Array.isArray(selected) || selected.length === 0) return 'Belum dipilih';
  if (selected.length === totalLessons) return `Semua (1–${totalLessons})`;
  if (selected.length <= 5) return selected.join(', ');
  return `${selected.length} bab (${selected[0]}–${selected[selected.length - 1]})`;
}

/**
 * Compute today's 20-minute study goal metrics from progress data.
 * @param {any} progressData
 * @param {string} [dateIso]
 * @returns {{ minsToday: number, pct: number, streak: number }}
 */
export function computeTodayGoalStats(progressData, dateIso = new Date().toISOString().slice(0, 10)) {
  const todayHist = progressData?.history?.[dateIso];
  const minsToday = Math.min(20, Math.round((todayHist?.minutes || 0) * 10) / 10);
  const pct = Math.min(100, Math.round((minsToday / 20) * 100));
  const streak = progressData?.streakDays || 0;
  return { minsToday, pct, streak };
}
