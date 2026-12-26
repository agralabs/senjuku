// @ts-check
/**
 * AI Study Advisor Guardrails (Layer 1 payload allowlist + Layer 3/4 output sanitization & word budget).
 */

export const MAX_ADVICE_WORDS = 300;
export const MIN_BULLETS = 3;
export const MAX_BULLETS = 5;

const VALID_CATEGORIES = new Set(['strength', 'weakness', 'timing', 'action']);
const ALLOWED_GENERATE_KEYS = new Set(['forceRefresh', 'locale']);

const CONVERSATIONAL_PATTERNS = [
  /\b(halo|hai|hello|hi there|selamat pagi|selamat siang|selamat malam)\b/i,
  /\b(apakah (anda|kamu) ingin|mau saya bantu|ada yang bisa saya bantu|jika ada pertanyaan)\b/i,
  /\b(would you like|how can i help|let me know if|feel free to ask|anything else i can)\b/i
];

/**
 * Layer 1: Strict API payload allowlist (rejects free-text prompts & unknown fields).
 * @param {any} body
 */
export function validateGeneratePayload(body) {
  if (body === null || body === undefined) {
    return { ok: true, forceRefresh: false, locale: 'id' };
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Payload harus berupa objek JSON.' };
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_GENERATE_KEYS.has(key)) {
      return {
        ok: false,
        error: `Field "${key}" tidak diizinkan. AI Advisor bukan chatbot dan tidak menerima prompt bebas.`
      };
    }
  }
  if (body.forceRefresh !== undefined && typeof body.forceRefresh !== 'boolean') {
    return { ok: false, error: 'Field "forceRefresh" harus boolean.' };
  }
  if (body.locale !== undefined && body.locale !== 'id' && body.locale !== 'en') {
    return { ok: false, error: 'Field "locale" hanya mendukung "id" atau "en".' };
  }
  return {
    ok: true,
    forceRefresh: Boolean(body.forceRefresh),
    locale: body.locale === 'en' ? 'en' : 'id'
  };
}

/**
 * @param {any} text
 * @returns {string}
 */
export function stripHtmlAndControlChars(text) {
  return String(text ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {any} text
 * @returns {number}
 */
export function countWords(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * @param {any} advice
 * @returns {number}
 */
export function countAdviceWords(advice) {
  let total = countWords(advice?.bestStudyWindow || '');
  if (Array.isArray(advice?.bullets)) {
    for (const b of advice.bullets) {
      total += countWords(b?.text || '');
    }
  }
  return total;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function isConversationalArtifact(text) {
  const s = String(text || '');
  if (s.includes('?')) return true;
  return CONVERSATIONAL_PATTERNS.some((re) => re.test(s));
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function hasDisallowedFormatting(text) {
  const s = String(text || '');
  if (/```/.test(s)) return true;
  if (/(?:^|\s)#{1,6}\s/.test(s)) return true;
  return false;
}

/**
 * @param {string} text
 * @param {number} maxWords
 * @returns {string}
 */
function trimTextToWordBudget(text, maxWords) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  if (maxWords <= 0) return '';
  let sliced = words.slice(0, maxWords).join(' ');
  sliced = sliced.replace(/[,;:\-]+$/, '').trim();
  if (!/[.!?]$/.test(sliced)) sliced += '.';
  return sliced;
}

/**
 * Validate and sanitize structured AI Advisor JSON output against non-chatbot & word-budget guardrails.
 * @param {any} raw
 * @param {string} [locale]
 */
export function validateAndSanitizeAdvice(raw, locale = 'id') {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: 'Output bukan objek JSON valid.' };
  }

  let bestStudyWindow = stripHtmlAndControlChars(raw.bestStudyWindow || '');
  if (!bestStudyWindow) {
    return { valid: false, reason: 'bestStudyWindow kosong.' };
  }
  if (isConversationalArtifact(bestStudyWindow)) {
    return { valid: false, reason: 'Terdeteksi pola percakapan/chatbot pada bestStudyWindow.' };
  }
  if (hasDisallowedFormatting(bestStudyWindow)) {
    return { valid: false, reason: 'Terdeteksi format markdown/kode yang tidak diizinkan pada bestStudyWindow.' };
  }
  bestStudyWindow = trimTextToWordBudget(bestStudyWindow, 14).replace(/\.$/, '');

  if (!Array.isArray(raw.bullets)) {
    return { valid: false, reason: 'bullets bukan array.' };
  }

  /** @type {Array<{ category: string, text: string }>} */
  const sanitizedBullets = [];
  for (const item of raw.bullets) {
    if (!item || typeof item !== 'object') continue;
    const category = VALID_CATEGORIES.has(item.category) ? item.category : 'action';
    const text = stripHtmlAndControlChars(item.text || '');
    if (!text || countWords(text) < 4) continue;
    if (isConversationalArtifact(text)) {
      return { valid: false, reason: 'Terdeteksi pola percakapan/chatbot.' };
    }
    if (hasDisallowedFormatting(text)) {
      return { valid: false, reason: 'Terdeteksi format markdown/kode yang tidak diizinkan.' };
    }
    sanitizedBullets.push({ category, text });
    if (sanitizedBullets.length >= MAX_BULLETS) break;
  }

  if (sanitizedBullets.length < MIN_BULLETS) {
    return { valid: false, reason: `Jumlah poin kurang dari ${MIN_BULLETS}.` };
  }

  let advice = { bestStudyWindow, bullets: sanitizedBullets };
  let totalWords = countAdviceWords(advice);

  if (totalWords > MAX_ADVICE_WORDS) {
    while (advice.bullets.length > MIN_BULLETS && countAdviceWords(advice) > MAX_ADVICE_WORDS) {
      advice.bullets.pop();
    }
    if (countAdviceWords(advice) > MAX_ADVICE_WORDS) {
      const windowWords = countWords(advice.bestStudyWindow);
      const remainingBudget = Math.max(30, MAX_ADVICE_WORDS - windowWords);
      const perBulletMax = Math.floor(remainingBudget / advice.bullets.length);
      advice.bullets = advice.bullets.map((b) => ({
        category: b.category,
        text: trimTextToWordBudget(b.text, perBulletMax)
      }));
    }
    totalWords = countAdviceWords(advice);
  }

  if (totalWords > MAX_ADVICE_WORDS || advice.bullets.length < MIN_BULLETS) {
    return { valid: false, reason: `Gagal memenuhi batas maksimal ${MAX_ADVICE_WORDS} kata atau minimal 3 poin.` };
  }

  return {
    valid: true,
    advice: {
      bestStudyWindow: advice.bestStudyWindow,
      bullets: advice.bullets,
      wordCount: totalWords,
      locale: locale === 'en' ? 'en' : 'id'
    }
  };
}
