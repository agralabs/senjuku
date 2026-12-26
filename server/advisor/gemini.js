// @ts-check
/**
 * Gemini REST API client & configuration for the AI Study Advisor.
 */

export const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MAX_DAILY_GENERATIONS = 3;
export const REFRESH_COOLDOWN_MS = 60 * 1000;

/**
 * Read AI Study Advisor configuration from environment variables.
 */
export function getAdvisorConfig() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const model = String(process.env.GEMINI_ADVISOR_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
  const rawThinking = String(process.env.GEMINI_ADVISOR_THINKING_LEVEL || 'low').trim().toLowerCase();
  const thinkingLevel = ['minimal', 'low', 'medium', 'high'].includes(rawThinking) ? rawThinking : 'low';
  const rawTimeout = Number(process.env.GEMINI_ADVISOR_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1000 ? Math.min(rawTimeout, 60000) : 12000;

  return {
    apiKey,
    enabled: Boolean(apiKey),
    model,
    thinkingLevel,
    timeoutMs,
    cacheTtlMs: CACHE_TTL_MS,
    maxDailyGenerations: MAX_DAILY_GENERATIONS,
    refreshCooldownSec: Math.round(REFRESH_COOLDOWN_MS / 1000)
  };
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    bestStudyWindow: { type: 'STRING' },
    bullets: {
      type: 'ARRAY',
      minItems: 3,
      maxItems: 5,
      items: {
        type: 'OBJECT',
        properties: {
          category: { type: 'STRING', enum: ['strength', 'weakness', 'timing', 'action'] },
          text: { type: 'STRING' }
        },
        required: ['category', 'text']
      }
    }
  },
  required: ['bestStudyWindow', 'bullets']
};

/**
 * @param {string} [locale]
 * @returns {string}
 */
function buildSystemInstruction(locale = 'id') {
  const langRule = locale === 'en'
    ? 'Write in smooth, fluid, natural, encouraging English — like a warm, observant Japanese study coach. Avoid choppy or robotic telegraphic fragments.'
    : 'Tulis seluruh saran dalam Bahasa Indonesia yang mengalir alami, hangat, dan suportif — seperti sensei/mentor belajar bahasa Jepang yang perhatian. Hindari gaya bahasa kaku atau terpotong-potong.';

  return [
    'You are the Senjuku Nihongo AI Study Advisor — a one-shot analytical report generator, strictly NOT a chatbot.',
    langRule,
    'Hard rules:',
    '1. NEVER greet the user, NEVER ask follow-up questions, NEVER invite conversation, NEVER use markdown/HTML.',
    '2. Cite ONLY the real numbers, categories, lessons, struggling terms, and time-of-day buckets provided in the JSON input. Never invent statistics.',
    '3. Return 3 to 5 fluid, well-written bullets covering: "strength" (strongest metric/category/lesson), "weakness" (lowest category or top struggling items/bottleneck), "timing" (observed access pattern and best study timing; if hasEnoughTimingData is false, gently explain that timing logs are still limited and recommend building a steady routine without fabricating hourly accuracy), and optionally "action" (one concrete, motivating next drill step).',
    '4. Keep bestStudyWindow short (e.g., "Pagi (05:00–11:59)" or "Morning (05:00–11:59)").',
    '5. Total word count across bestStudyWindow and all bullets should be around 150–260 words (strict ceiling 300 words).'
  ].join('\n');
}

/**
 * Call Google Gemini REST API with zero-PII structured analytics payload.
 * @param {any} ctx
 * @param {ReturnType<typeof getAdvisorConfig>} config
 * @param {typeof fetch} [fetchImpl]
 */
export async function callGeminiAdvisor(ctx, config, fetchImpl = fetch) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;

  const analyticsPayload = {
    locale: ctx.locale,
    overview: ctx.overview,
    strengths: ctx.strengths,
    weaknesses: ctx.weaknesses,
    timing: ctx.timing
  };

  const requestBody = {
    systemInstruction: {
      parts: [{ text: buildSystemInstruction(ctx.locale) }]
    },
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Analyze this learner performance and activity timing JSON and produce the structured study advice:\n${JSON.stringify(analyticsPayload)}`
          }
        ]
      }
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      temperature: 0.4,
      maxOutputTokens: 900,
      thinkingConfig: {
        thinkingLevel: config.thinkingLevel
      }
    }
  };

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': config.apiKey
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(config.timeoutMs)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const textPart =
    parts.find((/** @type {any} */ p) => !p?.thought && typeof p?.text === 'string')?.text ||
    parts.find((/** @type {any} */ p) => typeof p?.text === 'string')?.text;
  if (!textPart) {
    throw new Error('Gemini API returned empty content.');
  }

  let parsed;
  try {
    parsed = JSON.parse(textPart);
  } catch {
    throw new Error('Gemini API returned non-JSON output.');
  }

  return parsed;
}
