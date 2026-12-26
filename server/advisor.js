// KiraKira Nihongo - AI Advisor Service (Gemini 3.5 Flash-Lite + 5-Layer Non-Chatbot Guardrails)
// Zero-dependency Node.js v24 ESM (node:crypto + node:sqlite + native fetch)

import crypto from 'node:crypto';
import {
  getUserPrivateProgress,
  getUserSrsCards,
  getRecentActivityLogs,
  getAdvisorCache,
  upsertAdvisorCache,
  getAdvisorDailyUsage,
  incrementAdvisorDailyUsage
} from './db.js';
import { MASTER_DRILL_ITEMS } from '../data/kanji-vocabulary.js';
import { CLOZE_SENTENCE_ITEMS } from '../data/cloze-sentences.js';
import { SENTENCE_ROMAJI_ITEMS } from '../data/sentence-romaji.js';
import { VOCAB_BOOSTER_ITEMS } from '../data/vocab-booster.js';
import {
  validateGeneratePayload,
  stripHtmlAndControlChars,
  countWords,
  countAdviceWords,
  validateAndSanitizeAdvice
} from './advisor/guardrails.js';
import { buildRuleBasedAdvice } from './advisor/fallback.js';
import {
  CACHE_TTL_MS,
  MAX_DAILY_GENERATIONS,
  REFRESH_COOLDOWN_MS,
  getAdvisorConfig,
  callGeminiAdvisor
} from './advisor/gemini.js';

export {
  getAdvisorConfig,
  validateGeneratePayload,
  stripHtmlAndControlChars,
  countWords,
  countAdviceWords,
  validateAndSanitizeAdvice,
  buildRuleBasedAdvice,
  callGeminiAdvisor
};

// Per-user cooldown state (in-memory) + persistent daily quota in SQLite
const userLastRefresh = new Map(); // userId -> number (timestamp of last fresh generation)

// Clear in-memory AI Advisor refresh cooldown map (used in tests)
export function resetAdvisorRateLimits() {
  userLastRefresh.clear();
}

// Format timestamp as YYYY-MM-DD local date key for daily quota tracking
function getUsageDateKey(now = Date.now()) {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// --- Static Curriculum Catalog Index (built once at startup) ---

const CARD_CATALOG = new Map();
const CLOZE_BY_LESSON = new Map();

// Build static curriculum card and cloze lookup indexes once on startup
function initCurriculumCatalog() {
  for (const item of MASTER_DRILL_ITEMS) {
    if (!item?.id) continue;
    CARD_CATALOG.set(item.id, {
      id: item.id,
      lesson: Number(item.lesson) || 1,
      category: item.type === 'katakana' ? 'katakana' : 'kanji',
      term: item.kanji || item.kana || item.id,
      kana: item.kana || '',
      meaningId: item.meaningId || '',
      meaningEn: item.meaningEn || item.meaningId || ''
    });
  }

  for (const item of CLOZE_SENTENCE_ITEMS) {
    if (!item?.id) continue;
    const lesson = Number(item.lesson) || 1;
    CARD_CATALOG.set(item.id, {
      id: item.id,
      lesson,
      category: 'sentence_cloze',
      term: item.targetWord || item.correctKana || item.id,
      kana: item.correctKana || '',
      meaningId: item.pos === 'verb' ? 'Kalimat Rumpang (Kata Kerja)' : 'Kalimat Rumpang (Kata Benda)',
      meaningEn: item.pos === 'verb' ? 'Cloze (Verb)' : 'Cloze (Noun)'
    });
    CLOZE_BY_LESSON.set(lesson, (CLOZE_BY_LESSON.get(lesson) || 0) + 1);
  }

  for (const item of SENTENCE_ROMAJI_ITEMS) {
    if (!item?.id) continue;
    const lesson = Number(item.lesson) || 1;
    CARD_CATALOG.set(item.id, {
      id: item.id,
      lesson,
      category: 'sentence_romaji',
      term: String(item.text || item.id).slice(0, 28),
      kana: String(item.kana || '').slice(0, 28),
      meaningId: `Ketik Kalimat Bab ${lesson}`,
      meaningEn: `Sentence Typing Lesson ${lesson}`
    });
  }

  for (const item of VOCAB_BOOSTER_ITEMS) {
    if (!item?.id) continue;
    const lesson = Number(item.lesson) || 1;
    CARD_CATALOG.set(item.id, {
      id: item.id,
      lesson,
      category: 'vocab_booster',
      term: item.kanji || item.kana || item.id,
      kana: item.kana || '',
      meaningId: item.meaning || '',
      meaningEn: item.meaning || ''
    });
  }
}
initCurriculumCatalog();

const CATEGORY_LABELS = {
  id: {
    kanji: 'Kanji & Kosakata',
    katakana: 'Katakana',
    sentence_cloze: 'Kalimat Rumpang',
    sentence_romaji: 'Ketik Kalimat',
    vocab_booster: 'Vocab Booster',
    other: 'Latihan Umum'
  },
  en: {
    kanji: 'Kanji & Vocabulary',
    katakana: 'Katakana',
    sentence_cloze: 'Cloze Sentences',
    sentence_romaji: 'Sentence Typing',
    vocab_booster: 'Vocab Booster',
    other: 'General Practice'
  }
};

const TIME_BUCKETS = [
  { key: 'pagi', hours: [5, 6, 7, 8, 9, 10, 11], labelId: 'Pagi (05:00–11:59)', labelEn: 'Morning (05:00–11:59)' },
  { key: 'siang', hours: [12, 13, 14, 15, 16], labelId: 'Siang (12:00–16:59)', labelEn: 'Afternoon (12:00–16:59)' },
  { key: 'sore_malam', hours: [17, 18, 19, 20, 21], labelId: 'Sore/Malam (17:00–21:59)', labelEn: 'Evening (17:00–21:59)' },
  { key: 'larut_malam', hours: [22, 23, 0, 1, 2, 3, 4], labelId: 'Larut Malam (22:00–04:59)', labelEn: 'Late Night (22:00–04:59)' }
];

// Map a 0-23 local hour into one of four study time-of-day buckets
function getBucketKeyForHour(hour) {
  const h = Number(hour);
  if (h >= 5 && h <= 11) return 'pagi';
  if (h >= 12 && h <= 16) return 'siang';
  if (h >= 17 && h <= 21) return 'sore_malam';
  return 'larut_malam';
}

// Return localized display label for a time-of-day bucket key
function getBucketLabel(key, locale = 'id') {
  const b = TIME_BUCKETS.find(item => item.key === key);
  if (!b) return locale === 'en' ? 'Morning (05:00–11:59)' : 'Pagi (05:00–11:59)';
  return locale === 'en' ? b.labelEn : b.labelId;
}

// Return localized display label for a curriculum card category
function getCategoryLabel(category, locale = 'id') {
  const map = CATEGORY_LABELS[locale === 'en' ? 'en' : 'id'];
  return map[category] || map.other;
}

// --- Layer 2: Zero-PII Server-Side Analytics Aggregator ---

// Aggregate zero-PII learner progress, SRS performance, and timing analytics for AI coaching
export async function buildAdvisorContext(db, userId, locale = 'id') {
  const normLocale = locale === 'en' ? 'en' : 'id';
  const [progress, srsCards, logs] = await Promise.all([
    getUserPrivateProgress(db, userId),
    getUserSrsCards(db, userId),
    getRecentActivityLogs(db, userId, 30, 500)
  ]);
  const nowMs = Date.now();

  // 1. Overview & Mastery Breakdown
  const masteryBreakdown = { unlearned: 0, learning: 0, reviewing: 0, mastered: 0 };
  let dueCardsCount = 0;
  let totalCorrect = 0;
  let totalWrong = 0;

  const categoryStats = new Map();
  const lessonStats = new Map();
  const strugglingCandidates = [];

  for (const row of srsCards) {
    const stage = Number(row.stage) || 0;
    const correct = Number(row.correct) || 0;
    const wrong = Number(row.wrong) || 0;
    totalCorrect += correct;
    totalWrong += wrong;

    if (stage <= 0) masteryBreakdown.unlearned++;
    else if (stage <= 2) masteryBreakdown.learning++;
    else if (stage === 3) masteryBreakdown.reviewing++;
    else masteryBreakdown.mastered++;

    if (!row.next_due || Date.parse(row.next_due) <= nowMs) {
      dueCardsCount++;
    }

    const catalogMeta = CARD_CATALOG.get(row.card_id);
    const meta = catalogMeta || {
      id: null,
      lesson: null,
      category: row.card_id.startsWith('cloze_')
        ? 'sentence_cloze'
        : row.card_id.startsWith('sromaji_')
          ? 'sentence_romaji'
          : row.card_id.startsWith('vb_')
            ? 'vocab_booster'
            : row.card_id.startsWith('kt_')
              ? 'katakana'
              : 'kanji',
      term: '',
      kana: '',
      meaningId: '',
      meaningEn: ''
    };

    const cat = meta.category;
    if (!categoryStats.has(cat)) {
      categoryStats.set(cat, { category: cat, cards: 0, mastered: 0, correct: 0, wrong: 0 });
    }
    const cs = categoryStats.get(cat);
    cs.cards++;
    if (stage >= 3) cs.mastered++;
    cs.correct += correct;
    cs.wrong += wrong;

    if (meta.lesson) {
      if (!lessonStats.has(meta.lesson)) {
        lessonStats.set(meta.lesson, {
          lesson: meta.lesson,
          cards: 0,
          mastered: 0,
          correct: 0,
          wrong: 0,
          clozePracticed: 0,
          clozeTotal: CLOZE_BY_LESSON.get(meta.lesson) || 0
        });
      }
      const ls = lessonStats.get(meta.lesson);
      ls.cards++;
      if (stage >= 3) ls.mastered++;
      ls.correct += correct;
      ls.wrong += wrong;
      if (cat === 'sentence_cloze') ls.clozePracticed++;
    }

    if (wrong > 0 && catalogMeta) {
      const attempts = correct + wrong;
      const accuracyPct = attempts > 0 ? Math.round((correct / attempts) * 100) : 0;
      const weaknessScore = wrong * 3 - correct * 0.4 + Math.max(0, 4 - stage) * 1.5;
      strugglingCandidates.push({
        cardId: catalogMeta.id,
        lesson: catalogMeta.lesson,
        category: catalogMeta.category,
        term: catalogMeta.term,
        kana: catalogMeta.kana,
        meaning: normLocale === 'en' ? catalogMeta.meaningEn : catalogMeta.meaningId,
        wrong,
        correct,
        accuracyPct,
        stage,
        weaknessScore
      });
    }
  }

  // Last 7 days 20-min goal count from history_json
  let daysMet15mGoalLast7d = 0;
  const today = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    if ((progress.history?.[key]?.seconds || 0) >= 1200) {
      daysMet15mGoalLast7d++;
    }
  }

  const totalAttempts = totalCorrect + totalWrong;
  const overallAccuracyPct = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null;

  const categoriesArray = Array.from(categoryStats.values()).map(c => {
    const attempts = c.correct + c.wrong;
    return {
      category: c.category,
      label: getCategoryLabel(c.category, normLocale),
      cards: c.cards,
      mastered: c.mastered,
      correct: c.correct,
      wrong: c.wrong,
      accuracyPct: attempts > 0 ? Math.round((c.correct / attempts) * 100) : null,
      masteryRatePct: c.cards > 0 ? Math.round((c.mastered / c.cards) * 100) : 0
    };
  });

  const lessonsArray = Array.from(lessonStats.values()).map(l => {
    const attempts = l.correct + l.wrong;
    return {
      ...l,
      accuracyPct: attempts > 0 ? Math.round((l.correct / attempts) * 100) : null
    };
  });

  // Strengths
  const strongCategories = categoriesArray
    .filter(c => c.accuracyPct !== null && (c.correct + c.wrong) >= 2)
    .sort((a, b) => (b.accuracyPct - a.accuracyPct) || (b.masteryRatePct - a.masteryRatePct) || (b.cards - a.cards))
    .slice(0, 2);

  const strongLessons = lessonsArray
    .filter(l => l.accuracyPct !== null && (l.correct + l.wrong) >= 2)
    .sort((a, b) => (b.accuracyPct - a.accuracyPct) || (b.cards - a.cards))
    .slice(0, 3);

  // Weaknesses
  const weakCategory = categoriesArray
    .filter(c => c.accuracyPct !== null && (c.correct + c.wrong) >= 2)
    .sort((a, b) => (a.accuracyPct - b.accuracyPct) || (b.wrong - a.wrong))[0] || null;

  const topStrugglingItems = strugglingCandidates
    .sort((a, b) => (b.weaknessScore - a.weaknessScore) || (b.wrong - a.wrong))
    .slice(0, 5)
    .map(({ weaknessScore, ...rest }) => rest);

  // Active 5-lesson block bottleneck
  let activeBlockBottleneck = null;
  if (lessonsArray.length > 0) {
    const maxLesson = Math.max(...lessonsArray.map(l => l.lesson));
    const blockStart = Math.floor((maxLesson - 1) / 5) * 5 + 1;
    const blockEnd = Math.min(25, blockStart + 4);
    let clozeTotal = 0;
    let clozePracticed = 0;
    for (let lNum = blockStart; lNum <= blockEnd; lNum++) {
      clozeTotal += CLOZE_BY_LESSON.get(lNum) || 0;
      clozePracticed += lessonStats.get(lNum)?.clozePracticed || 0;
    }
    if (clozeTotal > clozePracticed) {
      activeBlockBottleneck = {
        blockRange: `Bab ${blockStart}-${blockEnd}`,
        clozePracticed,
        clozeTotal,
        remainingCloze: clozeTotal - clozePracticed
      };
    }
  }

  // 2. Access & Performance Timing Aggregation
  const buckets = {};
  for (const b of TIME_BUCKETS) {
    buckets[b.key] = {
      key: b.key,
      label: normLocale === 'en' ? b.labelEn : b.labelId,
      visits: 0,
      drillSessions: 0,
      totalDurationSec: 0,
      cardsReviewed: 0,
      correct: 0,
      wrong: 0,
      accuracyPct: null,
      avgDurationSec: 0
    };
  }

  const dayTypeStats = {
    weekday: { visits: 0, drillSessions: 0, correct: 0, wrong: 0, accuracyPct: null },
    weekend: { visits: 0, drillSessions: 0, correct: 0, wrong: 0, accuracyPct: null }
  };

  let loggedSessionsCount = 0;
  for (const log of logs) {
    const bKey = getBucketKeyForHour(log.local_hour);
    const bucket = buckets[bKey];
    bucket.visits++;

    const isWeekend = log.local_dow === 0 || log.local_dow === 6;
    const dayGroup = isWeekend ? dayTypeStats.weekend : dayTypeStats.weekday;
    dayGroup.visits++;

    if (log.event_type === 'drill_complete') {
      loggedSessionsCount++;
      bucket.drillSessions++;
      bucket.totalDurationSec += Number(log.duration_sec) || 0;
      bucket.cardsReviewed += Number(log.cards_reviewed) || 0;
      bucket.correct += Number(log.correct_count) || 0;
      bucket.wrong += Number(log.wrong_count) || 0;

      dayGroup.drillSessions++;
      dayGroup.correct += Number(log.correct_count) || 0;
      dayGroup.wrong += Number(log.wrong_count) || 0;
    }
  }

  const bucketList = Object.values(buckets).map(b => {
    const attempts = b.correct + b.wrong;
    return {
      key: b.key,
      label: b.label,
      visits: b.visits,
      drillSessions: b.drillSessions,
      avgDurationSec: b.drillSessions > 0 ? Math.round(b.totalDurationSec / b.drillSessions) : 0,
      cardsReviewed: b.cardsReviewed,
      accuracyPct: attempts > 0 ? Math.round((b.correct / attempts) * 100) : null
    };
  });

  for (const grp of [dayTypeStats.weekday, dayTypeStats.weekend]) {
    const attempts = grp.correct + grp.wrong;
    grp.accuracyPct = attempts > 0 ? Math.round((grp.correct / attempts) * 100) : null;
  }

  const peakAccessBucket = bucketList
    .filter(b => b.visits > 0)
    .sort((a, b) => (b.visits - a.visits) || (b.drillSessions - a.drillSessions))[0] || null;

  const bestAccuracyBucket = bucketList
    .filter(b => b.drillSessions > 0 && b.accuracyPct !== null)
    .sort((a, b) => (b.accuracyPct - a.accuracyPct) || (b.cardsReviewed - a.cardsReviewed))[0] || null;

  const hasEnoughTimingData = loggedSessionsCount >= 3;
  const hasEnoughData = !(srsCards.length < 5 && loggedSessionsCount === 0);

  const overview = {
    level: progress.level,
    xp: progress.xp,
    streakDays: progress.streakDays,
    weeklyMinutes: progress.weeklyMinutes,
    daysMet15mGoalLast7d,
    totalCardsPracticed: srsCards.length,
    overallAccuracyPct,
    dueCardsCount,
    masteryBreakdown
  };

  const strengths = {
    topCategories: strongCategories,
    topLessons: strongLessons
  };

  const weaknesses = {
    lowestCategory: weakCategory,
    topStrugglingItems,
    activeBlockBottleneck
  };

  const timing = {
    loggedEventsCount: logs.length,
    loggedSessionsCount,
    hasEnoughTimingData,
    peakAccessWindow: peakAccessBucket ? peakAccessBucket.label : null,
    peakAccessKey: peakAccessBucket ? peakAccessBucket.key : null,
    bestAccuracyWindow: bestAccuracyBucket ? bestAccuracyBucket.label : null,
    bestAccuracyKey: bestAccuracyBucket ? bestAccuracyBucket.key : null,
    bestAccuracyPct: bestAccuracyBucket ? bestAccuracyBucket.accuracyPct : null,
    buckets: bucketList,
    weekdayVsWeekend: dayTypeStats
  };

  // Deterministic SHA-256 fingerprint (includes locale so ID/EN never collide)
  const fingerprintPayload = JSON.stringify({
    locale: normLocale,
    overview,
    strengths,
    weaknesses,
    timing
  });
  const dataFingerprint = crypto.createHash('sha256').update(fingerprintPayload).digest('hex');

  return {
    locale: normLocale,
    hasEnoughData,
    dataFingerprint,
    overview,
    strengths,
    weaknesses,
    timing
  };
}

// --- Layer 3 & 4: Text Sanitization, Word Count, Post-Validator & Rule-Based Fallback ---

// --- Layer 5: Rate Limiting (3x / day per user), Status & Orchestration ---

// Return remaining cooldown seconds before a user may force-refresh advice
function getCooldownRemainingSec(userId, now = Date.now()) {
  const last = userLastRefresh.get(userId);
  if (!last) return 0;
  const elapsed = now - last;
  if (elapsed >= REFRESH_COOLDOWN_MS) return 0;
  return Math.ceil((REFRESH_COOLDOWN_MS - elapsed) / 1000);
}

// Compute seconds remaining until local midnight quota reset
function getSecondsUntilMidnight(now = Date.now()) {
  const d = new Date(now);
  const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  return Math.max(60, Math.ceil((nextMidnight.getTime() - now) / 1000));
}

// Compute user's daily AI Advisor quota usage and remaining generations
async function getUserDailyQuota(db, userId, now = Date.now()) {
  const dateKey = getUsageDateKey(now);
  const usedToday = await getAdvisorDailyUsage(db, userId, dateKey);
  const remainingToday = Math.max(0, MAX_DAILY_GENERATIONS - usedToday);
  return { dateKey, dailyLimit: MAX_DAILY_GENERATIONS, usedToday, remainingToday };
}

// Enforce 60s refresh cooldown and 3x/day persistent MariaDB quota
async function checkAdvisorRateLimit(db, userId, forceRefresh, now = Date.now()) {
  const quota = await getUserDailyQuota(db, userId, now);
  if (quota.usedToday >= MAX_DAILY_GENERATIONS) {
    return {
      allowed: false,
      retryAfterSec: getSecondsUntilMidnight(now),
      reason: 'daily_limit',
      quota
    };
  }

  if (forceRefresh) {
    const cooldownSec = getCooldownRemainingSec(userId, now);
    if (cooldownSec > 0) {
      return {
        allowed: false,
        retryAfterSec: cooldownSec,
        reason: 'cooldown',
        quota
      };
    }
  }

  return { allowed: true, retryAfterSec: 0, reason: null, quota };
}

// Record a fresh AI Advisor generation in memory cooldown and MariaDB daily quota
async function recordAdvisorCall(db, userId, now = Date.now()) {
  const dateKey = getUsageDateKey(now);
  const usedToday = await incrementAdvisorDailyUsage(db, userId, dateKey, new Date(now).toISOString());
  userLastRefresh.set(userId, now);
  return {
    dailyLimit: MAX_DAILY_GENERATIONS,
    usedToday,
    remainingToday: Math.max(0, MAX_DAILY_GENERATIONS - usedToday)
  };
}

// Return AI Advisor availability, cached report (if any), and current quota status
export async function getAdvisorStatus(db, userId, locale = 'id') {
  const normLocale = locale === 'en' ? 'en' : 'id';
  const config = getAdvisorConfig();
  const [ctx, cached, quota] = await Promise.all([
    buildAdvisorContext(db, userId, normLocale),
    getAdvisorCache(db, userId, normLocale),
    getUserDailyQuota(db, userId)
  ]);

  let cachedAdvice = null;
  let cachedAt = null;
  let cachedSource = null;
  let cachedModel = null;

  if (cached) {
    try {
      const parsed = JSON.parse(cached.advice_json);
      cachedAdvice = parsed;
      cachedAt = cached.created_at;
      cachedSource = cached.source;
      cachedModel = cached.model;
    } catch {
      cachedAdvice = null;
    }
  }

  return {
    enabled: config.enabled,
    model: config.model,
    locale: normLocale,
    hasEnoughData: ctx.hasEnoughData,
    cachedAdvice,
    cachedAt,
    cachedSource,
    cachedModel,
    cooldownRemainingSec: getCooldownRemainingSec(userId),
    dailyLimit: quota.dailyLimit,
    usedToday: quota.usedToday,
    remainingToday: quota.remainingToday
  };
}

// Orchestrate cached or fresh AI Study Advisor report generation with Gemini + deterministic fallback
export async function generateAdvisorReport(db, userId, options = {}, deps = {}) {
  const locale = options.locale === 'en' ? 'en' : 'id';
  const forceRefresh = Boolean(options.forceRefresh);
  const fetchImpl = deps.fetchImpl || fetch;
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  const config = getAdvisorConfig();

  const ctx = await buildAdvisorContext(db, userId, locale);

  // Insufficient-data guard: never call Gemini on empty accounts
  if (!ctx.hasEnoughData) {
    const quota = await getUserDailyQuota(db, userId, now);
    return {
      httpStatus: 200,
      payload: {
        status: 'insufficient_data',
        locale,
        message: locale === 'en'
          ? 'Complete at least 1 drill session or review 5 cards so AI Advisor can analyze real performance data.'
          : 'Selesaikan minimal 1 sesi drill atau latih 5 kartu agar AI Advisor dapat menganalisis data performa nyata Anda.',
        metricsSummary: {
          totalCardsPracticed: ctx.overview.totalCardsPracticed,
          loggedSessionsCount: ctx.timing.loggedSessionsCount
        },
        dailyLimit: quota.dailyLimit,
        usedToday: quota.usedToday,
        remainingToday: quota.remainingToday
      }
    };
  }

  // Check MariaDB cache first (unless forceRefresh)
  if (!forceRefresh) {
    const cached = await getAdvisorCache(db, userId, locale);
    if (cached && cached.data_fingerprint === ctx.dataFingerprint) {
      const ageMs = now - Date.parse(cached.created_at);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < config.cacheTtlMs) {
        try {
          const cachedAdvice = JSON.parse(cached.advice_json);
          const quota = await getUserDailyQuota(db, userId, now);
          return {
            httpStatus: 200,
            payload: {
              status: 'ready',
              cached: true,
              source: cached.source,
              model: cached.model,
              generatedAt: cached.created_at,
              locale,
              advice: cachedAdvice,
              cooldownRemainingSec: getCooldownRemainingSec(userId, now),
              dailyLimit: quota.dailyLimit,
              usedToday: quota.usedToday,
              remainingToday: quota.remainingToday
            }
          };
        } catch {
          // Corrupted cache entry; fall through to regenerate
        }
      }
    }
  }

  // Enforce per-user daily limit (3x/day) & refresh cooldown
  const rate = await checkAdvisorRateLimit(db, userId, forceRefresh, now);
  if (!rate.allowed) {
    const msg = rate.reason === 'cooldown'
      ? (locale === 'en'
        ? `Please wait ${rate.retryAfterSec}s before refreshing advice again.`
        : `Tunggu ${rate.retryAfterSec} detik sebelum memperbarui saran lagi.`)
      : (locale === 'en'
        ? `Daily AI Advisor limit reached (max ${MAX_DAILY_GENERATIONS}×/day). You can generate fresh advice again tomorrow.`
        : `Batas pembuatan saran AI hari ini tercapai (maks ${MAX_DAILY_GENERATIONS}×/hari). Anda dapat membuat saran baru lagi besok.`);

    return {
      httpStatus: 429,
      payload: {
        status: 'rate_limited',
        error: msg,
        retryAfterSec: rate.retryAfterSec,
        dailyLimit: rate.quota.dailyLimit,
        usedToday: rate.quota.usedToday,
        remainingToday: rate.quota.remainingToday
      }
    };
  }

  // Count this fresh generation against user's 3x/day quota
  const updatedQuota = await recordAdvisorCall(db, userId, now);

  let finalAdvice = null;
  let source = 'rule-based-fallback';
  let usedModel = config.model;

  if (config.enabled) {
    // Try Gemini (with 1 automatic retry if post-validator rejects output)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await callGeminiAdvisor(ctx, config, fetchImpl);
        const checked = validateAndSanitizeAdvice(raw, locale);
        if (checked.valid) {
          finalAdvice = checked.advice;
          source = 'gemini';
          break;
        }
      } catch (err) {
        console.warn('[AI Advisor] Gemini call failed, using fallback:', err?.message || err);
        // On network/API error, do not hang retrying — fall back immediately
        break;
      }
    }
  }

  if (!finalAdvice) {
    finalAdvice = buildRuleBasedAdvice(ctx, locale);
    source = 'rule-based-fallback';
    usedModel = 'rule-based-v1';
  }

  const generatedAt = new Date(now).toISOString();
  await upsertAdvisorCache(db, {
    userId,
    locale,
    dataFingerprint: ctx.dataFingerprint,
    adviceJson: finalAdvice,
    model: usedModel,
    source,
    createdAt: generatedAt
  });

  return {
    httpStatus: 200,
    payload: {
      status: 'ready',
      cached: false,
      source,
      model: usedModel,
      generatedAt,
      locale,
      advice: finalAdvice,
      cooldownRemainingSec: getCooldownRemainingSec(userId, now),
      dailyLimit: updatedQuota.dailyLimit,
      usedToday: updatedQuota.usedToday,
      remainingToday: updatedQuota.remainingToday
    }
  };
}
