// @ts-check
/**
 * Pure queue-building, shuffling, and option-generation logic for Daily Drills.
 * Zero DOM dependencies — safe to import and unit-test directly in Node.js.
 */

export const SESSION_BYTE_SIZE = 8;

/**
 * Unbiased Fisher-Yates (Knuth) array shuffle.
 * Guarantees uniform 1/N! distribution across all permutations.
 * @template T
 * @param {T[]} array
 * @returns {T[]}
 */
export function fisherYatesShuffle(array) {
  if (!Array.isArray(array)) return [];
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Prioritize SRS-due cards before non-due cards, shuffling each bucket uniformly.
 * @template {{ id: string }} T
 * @param {T[]} items
 * @param {(items: T[]) => T[]} getDueCards
 * @returns {T[]}
 */
export function prioritizeQueue(items, getDueCards) {
  const due = getDueCards(items);
  const dueIds = new Set(due.map((d) => d.id));
  const shuffledDue = fisherYatesShuffle(due);
  const nonDue = fisherYatesShuffle(items.filter((it) => !dueIds.has(it.id)));
  return [...shuffledDue, ...nonDue];
}

/**
 * Build a bite-sized byte queue prioritizing uncovered -> learning-only -> covered (due first),
 * then uniformly interleaving the final byte with Fisher-Yates.
 * @template {{ id: string }} T
 * @param {T[]} items
 * @param {{
 *   byteSize?: number,
 *   getCardCoverageCredit: (id: string) => number,
 *   getDueCards: (items: T[]) => T[]
 * }} deps
 * @returns {T[]}
 */
export function buildByteQueue(items, deps) {
  const byteSize = deps.byteSize ?? SESSION_BYTE_SIZE;
  if (!items || items.length === 0) return [];

  const neverSeen = fisherYatesShuffle(items.filter((it) => deps.getCardCoverageCredit(it.id) === 0));
  const learningOnly = fisherYatesShuffle(items.filter((it) => {
    const c = deps.getCardCoverageCredit(it.id);
    return c > 0 && c < 1.0;
  }));
  const covered = prioritizeQueue(
    items.filter((it) => deps.getCardCoverageCredit(it.id) >= 1.0),
    deps.getDueCards
  );

  const ordered = [...neverSeen, ...learningOnly, ...covered];

  /** @type {T[]} */
  let selected;
  if (ordered.length >= byteSize) {
    selected = ordered.slice(0, byteSize);
  } else {
    const padded = [...ordered];
    while (padded.length < byteSize) {
      const refill = fisherYatesShuffle(items);
      for (const item of refill) {
        if (padded.length >= byteSize) break;
        padded.push(item);
      }
    }
    selected = padded;
  }

  return fisherYatesShuffle(selected);
}

/**
 * Generate 4 uniformly shuffled MCQ options (1 correct + 3 unique distractors).
 * Falls back to sampling distinct kana from fallbackPool if card has < 3 distractors.
 * @param {{ kana: string, distractors?: string[] }} card
 * @param {Array<{ kana?: string }>} [fallbackPool]
 * @returns {string[]}
 */
export function generateMcqOptions(card, fallbackPool = []) {
  const correct = card.kana;
  const rawDists = card.distractors || [];
  let uniqueDists = [...new Set(rawDists.filter((d) => d && d !== correct))];

  if (uniqueDists.length > 3) {
    uniqueDists = fisherYatesShuffle(uniqueDists).slice(0, 3);
  }

  if (uniqueDists.length < 3 && Array.isArray(fallbackPool)) {
    const candidates = fallbackPool
      .filter((it) => it && it.kana && it.kana !== correct && !uniqueDists.includes(it.kana))
      .map((it) => /** @type {string} */ (it.kana));
    const shuffledPool = fisherYatesShuffle(candidates);
    for (const d of shuffledPool) {
      if (uniqueDists.length >= 3) break;
      if (!uniqueDists.includes(d)) {
        uniqueDists.push(d);
      }
    }
  }

  const chosenDists = uniqueDists.slice(0, 3);
  return fisherYatesShuffle([correct, ...chosenDists]);
}
