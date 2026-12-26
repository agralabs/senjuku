// @ts-check
/**
 * Shared JSDoc type definitions for Senjuku Nihongo (zero-build TypeScript checkJs).
 */

/**
 * @typedef {Object} ReadingPrefs
 * @property {boolean} showRomaji
 * @property {boolean} showTranslation
 */

/**
 * @typedef {Object} DrillCard
 * @property {string} id
 * @property {number} [lesson]
 * @property {string} [kanji]
 * @property {string} [kana]
 * @property {string} [romaji]
 * @property {string} [meaningId]
 * @property {string} [sentenceJp]
 * @property {string} [sentenceId]
 * @property {string} [translation]
 * @property {string} [type]
 * @property {string} [category]
 * @property {number} [scoreMultiplier]
 * @property {boolean} [_isSpeakAloud]
 * @property {string} [_speakKind]
 */

/**
 * @typedef {Object} UserProfile
 * @property {string} id
 * @property {string} nickname
 * @property {string} [email]
 * @property {'student' | 'admin' | 'member'} role
 * @property {string} [membership_tier]
 * @property {string} [avatar_emoji]
 * @property {string} [bio]
 * @property {number | boolean} [is_verified]
 * @property {number | boolean} [must_change_password]
 */

/**
 * @typedef {Object} SessionSummary
 * @property {number} cardsReviewed
 * @property {number} totalByte
 * @property {number} unanswered
 * @property {number} correctCount
 * @property {number} wrongCount
 * @property {number} sessionScore
 * @property {number} earnedXP
 * @property {number} durationSeconds
 * @property {'quiz' | 'learning'} sessionType
 * @property {string} mode
 * @property {number[]} lessons
 */

/**
 * @typedef {Object} ApiResult
 * @property {boolean} ok
 * @property {number} status
 * @property {any} data
 * @property {string} [error]
 */

export {};
