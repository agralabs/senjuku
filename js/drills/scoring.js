// @ts-check
/**
 * Pure scoring, timer constants, early-exit penalty, and celebration banner helpers.
 * Zero DOM dependencies — safe to unit-test directly in Node.js.
 */

export const WORD_TYPING_LIMIT_SEC = 30;
export const FULL_SENTENCE_TYPING_LIMIT_SEC = 50;
export const QUIZ_NON_TYPING_LIMIT_SEC = 30;
export const SPEAK_WORD_LIMIT_SEC = 25;

export const CHEER_MASCOT_SVG = `
  <svg class="correct-cheer-svg" viewBox="0 0 40 40" width="28" height="28" aria-hidden="true">
    <polygon points="20,3 25,13 36,14.5 28,22 30,33 20,27.5 10,33 12,22 4,14.5 15,13" fill="#fde047" stroke="#10131a" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M12.5 14.5h15v4h-15z" fill="#b3202f"/>
    <circle cx="16.5" cy="20.5" r="1.8" fill="#10131a"/>
    <circle cx="23.5" cy="20.5" r="1.8" fill="#10131a"/>
    <ellipse cx="13.5" cy="23.5" rx="2.2" ry="1.2" fill="#fb7185"/>
    <ellipse cx="26.5" cy="23.5" rx="2.2" ry="1.2" fill="#fb7185"/>
    <path d="M17.5 23.5 Q20 26.8 22.5 23.5" fill="none" stroke="#10131a" stroke-width="1.8" stroke-linecap="round"/>
  </svg>
`;

/**
 * Render the inline correct-answer banner HTML.
 * @param {number} earnedXP
 * @param {string} [leadText]
 * @param {string} [suffixHtml]
 * @returns {string}
 */
export function renderCorrectBannerHtml(earnedXP, leadText = 'Hebat', suffixHtml = '') {
  return `<span class="correct-cheer-wrap"><span class="icon-success">✔</span> <strong>${leadText}, nambah</strong> <span class="xp-tag">+${earnedXP} XP</span>${CHEER_MASCOT_SVG}${suffixHtml}</span>`;
}

/**
 * Compute final session outcome including early-exit penalization and completion bonus XP.
 * @param {{
 *   totalByte: number,
 *   cardsReviewed: number,
 *   correctCount: number,
 *   wrongCount: number,
 *   elapsedSeconds: number,
 *   xpEarned: number,
 *   isGraded: boolean
 * }} input
 */
export function computeSessionOutcome(input) {
  const totalByte = input.totalByte > 0 ? input.totalByte : 8;
  const answeredCount = Math.min(input.cardsReviewed, totalByte);
  const unansweredCount = Math.max(0, totalByte - answeredCount);
  const finalWrongCount = input.wrongCount + unansweredCount;
  const finalCardsReviewed = unansweredCount > 0 ? totalByte : input.cardsReviewed;
  const sessionScore = totalByte > 0 ? Math.round((input.correctCount / totalByte) * 100) : 0;

  const quizBonus = input.elapsedSeconds >= 810 ? 50 : 15;
  const baseCompletionBonus = input.isGraded ? quizBonus : Math.max(1, Math.round(quizBonus * 0.1));
  const completionBonus = unansweredCount === 0 ? baseCompletionBonus : 0;
  const finalXpEarned = input.xpEarned + completionBonus;

  return {
    totalByte,
    answeredCount,
    unansweredCount,
    finalWrongCount,
    finalCardsReviewed,
    sessionScore,
    completionBonus,
    finalXpEarned
  };
}

/**
 * Build the /api/activity/log JSON payload for a completed drill session.
 * @param {{
 *   sessionType: string | null,
 *   drillMode: string | null,
 *   inputFormat: string | null,
 *   lessons: any[],
 *   elapsedSeconds: number,
 *   cardsReviewed: number,
 *   correctCount: number,
 *   wrongCount: number,
 *   xpEarned: number
 * }} state
 */
export function buildDrillActivityPayload(state) {
  const now = new Date();
  let timezone = 'UTC';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    // fallback to UTC
  }
  return {
    eventType: 'drill_complete',
    sessionType: state.sessionType || null,
    drillMode: state.drillMode || null,
    inputFormat: state.inputFormat || null,
    lessons: Array.isArray(state.lessons) ? state.lessons : [],
    durationSec: Math.max(0, Math.round(state.elapsedSeconds || 0)),
    cardsReviewed: state.cardsReviewed || 0,
    correctCount: state.correctCount || 0,
    wrongCount: state.wrongCount || 0,
    xpEarned: state.xpEarned || 0,
    localHour: now.getHours(),
    localDow: now.getDay(),
    timezone
  };
}
