// KiraKira Nihongo - Database Layer using Node.js v24 native node:sqlite
// Zero-dependency SQLite integration with WAL mode and ACID compliance
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MASTER_DRILL_ITEMS } from '../data/kanji-vocabulary.js';
import { CLOZE_SENTENCE_ITEMS } from '../data/cloze-sentences.js';
import { SENTENCE_ROMAJI_ITEMS } from '../data/sentence-romaji.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOTAL_LESSONS = 25;
const MAX_TOTAL_SCORE = TOTAL_LESSONS * 100;
const CLOZE_WEIGHT = 2.0;

// Pre-index question banks by lesson (1..25) once for fast, authoritative total score computation
const LESSON_BANKS = Array.from({ length: TOTAL_LESSONS }, (_, idx) => {
  const num = idx + 1;
  const vocabIds = (MASTER_DRILL_ITEMS || []).filter(it => it.lesson === num).map(it => it.id);
  const sentenceIds = (SENTENCE_ROMAJI_ITEMS || []).filter(it => it.lesson === num).map(it => it.id);
  const clozeIds = (CLOZE_SENTENCE_ITEMS || []).filter(it => it.lesson === num).map(it => it.id);
  const maxWeight = (vocabIds.length * 1.0) + (sentenceIds.length * 1.0) + (clozeIds.length * CLOZE_WEIGHT);
  return { lesson: num, vocabIds, sentenceIds, clozeIds, maxWeight };
});

// Resolve a card's 0..1 coverage credit with fallback for legacy rows
function resolveCardCoverageCredit(card) {
  if (!card) return 0;
  if (typeof card.coverage_credit === 'number' && !Number.isNaN(card.coverage_credit)) {
    return Math.max(0, Math.min(1, card.coverage_credit));
  }
  if (typeof card.cov === 'number' && !Number.isNaN(card.cov)) {
    return Math.max(0, Math.min(1, card.cov));
  }
  if (typeof card.coverageCredit === 'number' && !Number.isNaN(card.coverageCredit)) {
    return Math.max(0, Math.min(1, card.coverageCredit));
  }
  if ((Number(card.correct) || 0) > 0) return 1.0;
  // Historical Learning Mode rows created before coverage_credit existed have correct=0 & wrong=0
  if ((Number(card.wrong) || 0) === 0) return 0.1;
  return 0;
}

// Resolve a card's score weight multiplier (default 1.0)
function resolveCardScoreMultiplier(card) {
  if (!card) return 1.0;
  const raw = card.score_multiplier ?? card.mult ?? card.scoreMultiplier;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 1.0 ? num : 1.0;
}

// Compute authoritative total score (0..2500) and cleared lesson count from a user's SRS cards
export function computeTotalScoreFromCards(cardsById) {
  let totalScore = 0;
  let clearedLessonsCount = 0;

  for (const bank of LESSON_BANKS) {
    if (bank.maxWeight <= 0) continue;

    let earnedWeight = 0;
    let clozeQuizCovered = 0;

    for (const id of bank.vocabIds) {
      earnedWeight += resolveCardCoverageCredit(cardsById[id]) * resolveCardScoreMultiplier(cardsById[id]);
    }
    for (const id of bank.sentenceIds) {
      earnedWeight += resolveCardCoverageCredit(cardsById[id]) * resolveCardScoreMultiplier(cardsById[id]);
    }
    for (const id of bank.clozeIds) {
      const credit = resolveCardCoverageCredit(cardsById[id]);
      earnedWeight += credit * CLOZE_WEIGHT;
      if (credit >= 1.0) clozeQuizCovered++;
    }

    const effectiveCredit = Math.round(earnedWeight * 100) / 100;
    const coverageRatio = Math.min(1, effectiveCredit / bank.maxWeight);
    const isClozeComplete = (bank.clozeIds.length === 0) || (clozeQuizCovered >= bank.clozeIds.length);
    const rawScore = Math.min(100, Math.round((coverageRatio / 0.8) * 100));
    const isFullScore = (coverageRatio >= 0.8) && isClozeComplete;
    const score = isFullScore ? 100 : (isClozeComplete ? rawScore : Math.min(89, rawScore));

    totalScore += score;
    if (isFullScore) clearedLessonsCount++;
  }

  return { totalScore, clearedLessonsCount, maxTotalScore: MAX_TOTAL_SCORE };
}

// Load a user's SRS cards from SQLite and compute their authoritative total score
function computeUserTotalScoreFromDb(db, userId) {
  const rows = db.prepare(`
    SELECT card_id, correct, wrong, coverage_credit, score_multiplier
    FROM user_srs_cards
    WHERE user_id = ?
  `).all(userId) || [];

  const cardsById = {};
  for (const r of rows) {
    cardsById[r.card_id] = r;
  }
  return computeTotalScoreFromCards(cardsById);
}

let _dbInstance = null;

// Per-connection prepared statement cache (avoids re-parsing & recompiling SQL on every request)
const _stmtCache = new WeakMap();
// Return a cached prepared statement for the given SQLite connection and SQL string
function getStmt(db, sql) {
  let map = _stmtCache.get(db);
  if (!map) {
    map = new Map();
    _stmtCache.set(db, map);
  }
  let stmt = map.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    map.set(sql, stmt);
  }
  return stmt;
}

// Open (or return cached) SQLite WAL database, initialize schema/indexes, and run safe migrations
export function getDb(customPath = null) {
  if (_dbInstance && !customPath) return _dbInstance;

  const defaultDbFile = fs.existsSync(path.resolve(APP_ROOT, 'data', 'senjuku.db'))
    ? 'senjuku.db'
    : (fs.existsSync(path.resolve(APP_ROOT, 'data', 'kirakira.db')) ? 'kirakira.db' : 'senjuku.db');
  const rawDbPath = customPath || (process.env.DB_PATH || '').trim() || path.resolve(APP_ROOT, 'data', defaultDbFile);
  const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(APP_ROOT, rawDbPath);
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    console.log(`[Senjuku Nihongo] SQLite DB: ${dbPath}`);
  }

  const db = new DatabaseSync(dbPath);

  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA cache_size = -16000;');
    db.exec('PRAGMA mmap_size = 134217728;');
    db.exec('PRAGMA busy_timeout = 5000;');
  } catch (e) {
    console.warn('PRAGMA tuning notice:', e.message);
  }

  // Initialize all tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      nickname TEXT UNIQUE NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student', 'teacher', 'admin', 'member')),
      membership_tier TEXT NOT NULL DEFAULT 'free',
      avatar_emoji TEXT DEFAULT '🌸',
      bio TEXT DEFAULT '',
      is_verified INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS verification_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_progress (
      user_id TEXT PRIMARY KEY,
      xp INTEGER NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 1,
      streak_days INTEGER NOT NULL DEFAULT 0,
      last_active_date TEXT,
      weekly_minutes REAL NOT NULL DEFAULT 0,
      total_score INTEGER NOT NULL DEFAULT 0,
      cleared_lessons_count INTEGER NOT NULL DEFAULT 0,
      badges_json TEXT DEFAULT '[]',
      history_json TEXT DEFAULT '{}',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_srs_cards (
      user_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      stage INTEGER NOT NULL DEFAULT 0,
      streak INTEGER NOT NULL DEFAULT 0,
      correct INTEGER NOT NULL DEFAULT 0,
      wrong INTEGER NOT NULL DEFAULT 0,
      coverage_credit REAL,
      learning_views INTEGER NOT NULL DEFAULT 0,
      score_multiplier REAL NOT NULL DEFAULT 1.0,
      next_due DATETIME,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, card_id),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS verification_email_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      sent_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS login_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_key TEXT NOT NULL,
      failed_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS login_lockouts (
      account_key TEXT PRIMARY KEY,
      locked_until INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS achievement_emails (
      user_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, event_key),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('app_open', 'login', 'drill_complete')),
      occurred_at TEXT NOT NULL,
      local_hour INTEGER NOT NULL,
      local_dow INTEGER NOT NULL,
      timezone TEXT DEFAULT 'UTC',
      session_type TEXT,
      drill_mode TEXT,
      input_format TEXT,
      lessons_json TEXT,
      duration_sec INTEGER DEFAULT 0,
      cards_reviewed INTEGER DEFAULT 0,
      correct_count INTEGER DEFAULT 0,
      wrong_count INTEGER DEFAULT 0,
      xp_earned INTEGER DEFAULT 0,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_advisor_cache (
      user_id TEXT NOT NULL,
      locale TEXT NOT NULL DEFAULT 'id',
      data_fingerprint TEXT NOT NULL,
      advice_json TEXT NOT NULL,
      model TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, locale),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_advisor_daily_usage (
      user_id TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, usage_date),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_nickname ON users(nickname);
    CREATE INDEX IF NOT EXISTS idx_users_verified_active ON users(is_verified, is_active, role);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_verif_tokens_user ON verification_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_progress_xp ON user_progress(xp DESC);
    CREATE INDEX IF NOT EXISTS idx_progress_leaderboard ON user_progress(total_score DESC, xp DESC, weekly_minutes DESC, streak_days DESC);
    CREATE INDEX IF NOT EXISTS idx_progress_last_active ON user_progress(last_active_date);
    CREATE INDEX IF NOT EXISTS idx_srs_user ON user_srs_cards(user_id);
    CREATE INDEX IF NOT EXISTS idx_srs_user_stage ON user_srs_cards(user_id, stage);
    CREATE INDEX IF NOT EXISTS idx_srs_wrong_card ON user_srs_cards(card_id, wrong) WHERE wrong > 0;
    CREATE INDEX IF NOT EXISTS idx_verif_email_logs ON verification_email_logs(email, sent_at);
    CREATE INDEX IF NOT EXISTS idx_login_failures_key ON login_failures(account_key, failed_at);
    CREATE INDEX IF NOT EXISTS idx_activity_user_time ON user_activity_logs(user_id, occurred_at DESC);
  `);

  // Auto-migrate any missing columns if table was created in an earlier version
  function ensureColumn(table, column, typeDef) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all();
      if (!cols.some(c => c.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${typeDef};`);
      }
    } catch (e) {
      console.warn(`[DB Migration] Failed to add column ${table}.${column}:`, e.message);
    }
  }
  ensureColumn('users', 'membership_tier', "TEXT NOT NULL DEFAULT 'free'");
  ensureColumn('users', 'avatar_emoji', "TEXT DEFAULT '🌸'");
  ensureColumn('users', 'bio', "TEXT DEFAULT ''");
  ensureColumn('users', 'is_active', "INTEGER NOT NULL DEFAULT 1");
  ensureColumn('users', 'must_change_password', "INTEGER NOT NULL DEFAULT 0");
  ensureColumn('user_progress', 'weekly_minutes', "REAL NOT NULL DEFAULT 0");
  ensureColumn('user_progress', 'total_score', "INTEGER NOT NULL DEFAULT 0");
  ensureColumn('user_progress', 'cleared_lessons_count', "INTEGER NOT NULL DEFAULT 0");
  ensureColumn('user_srs_cards', 'coverage_credit', "REAL");
  ensureColumn('user_srs_cards', 'learning_views', "INTEGER NOT NULL DEFAULT 0");
  ensureColumn('user_srs_cards', 'score_multiplier', "REAL NOT NULL DEFAULT 1.0");

  // Safe migration: upgrade users.role CHECK constraint to allow 'teacher' on existing DBs
  try {
    const schemaRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (schemaRow?.sql && !schemaRow.sql.includes("'teacher'")) {
      db.exec('PRAGMA foreign_keys = OFF;');
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.exec(`
          CREATE TABLE users_new (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            nickname TEXT UNIQUE NOT NULL,
            password_hash TEXT,
            role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student', 'teacher', 'admin', 'member')),
            membership_tier TEXT NOT NULL DEFAULT 'free',
            avatar_emoji TEXT DEFAULT '🌸',
            bio TEXT DEFAULT '',
            is_verified INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            must_change_password INTEGER NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
          );
          INSERT INTO users_new (id, email, nickname, password_hash, role, membership_tier, avatar_emoji, bio, is_verified, is_active, must_change_password, created_at, updated_at)
          SELECT id, email, nickname, password_hash, role,
            COALESCE(membership_tier, 'free'), COALESCE(avatar_emoji, '🌸'), COALESCE(bio, ''),
            is_verified, COALESCE(is_active, 1), COALESCE(must_change_password, 0), created_at, updated_at
          FROM users;
          DROP TABLE users;
          ALTER TABLE users_new RENAME TO users;
          CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
          CREATE INDEX IF NOT EXISTS idx_users_nickname ON users(nickname);
          CREATE INDEX IF NOT EXISTS idx_users_verified_active ON users(is_verified, is_active, role);
        `);
        db.exec('COMMIT;');
      } catch (migErr) {
        try { db.exec('ROLLBACK;'); } catch {}
        throw migErr;
      } finally {
        db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  } catch (e) {
    console.warn('[DB Migration] Role constraint upgrade notice:', e.message);
  }

  // Backfill total_score for existing users who already have SRS cards in the DB
  try {
    const usersWithCards = db.prepare(`
      SELECT DISTINCT c.user_id
      FROM user_srs_cards c
      JOIN user_progress p ON p.user_id = c.user_id
      WHERE COALESCE(p.total_score, 0) = 0
    `).all() || [];
    if (usersWithCards.length > 0) {
      const updateStmt = db.prepare(`
        UPDATE user_progress
        SET total_score = ?, cleared_lessons_count = ?
        WHERE user_id = ?
      `);
      for (const row of usersWithCards) {
        const { totalScore, clearedLessonsCount } = computeUserTotalScoreFromDb(db, row.user_id);
        if (totalScore > 0 || clearedLessonsCount > 0) {
          updateStmt.run(totalScore, clearedLessonsCount, row.user_id);
        }
      }
    }
  } catch (e) {
    console.warn('[DB Migration] Backfill total_score notice:', e.message);
  }

  try {
    const sessionCols = db.prepare('PRAGMA table_info(sessions)').all();
    if (sessionCols.some(c => c.name === 'token') && !sessionCols.some(c => c.name === 'session_token')) {
      db.exec('ALTER TABLE sessions RENAME COLUMN token TO session_token;');
    }
  } catch (e) {}

  if (!customPath) {
    _dbInstance = db;
  }
  return db;
}

/**
 * Public Leaderboard (High-Level Only, Privacy-Guaranteed)
 * Strictly hides emails, card mistake lists, and detailed timestamps.
 */
export function getPublicLeaderboard(db, period = 'all', currentUserId = null, limit = 50) {
  // Single-pass JOIN aggregation using covering index idx_srs_user_stage (eliminates N+1 correlated subquery)
  const rows = getStmt(db, `
    SELECT 
      u.id,
      u.nickname,
      u.avatar_emoji,
      u.role,
      u.membership_tier,
      p.xp,
      p.level,
      p.streak_days,
      p.last_active_date,
      p.weekly_minutes,
      COALESCE(p.total_score, 0) AS total_score,
      COALESCE(p.cleared_lessons_count, 0) AS cleared_lessons_count,
      COALESCE(p.badges_json, '[]') AS badges_json,
      COALESCE(sc.mastered_cards, 0) AS mastered_cards
    FROM users u
    JOIN user_progress p ON u.id = p.user_id
    LEFT JOIN (
      SELECT user_id, COUNT(*) AS mastered_cards
      FROM user_srs_cards
      WHERE stage >= 3
      GROUP BY user_id
    ) sc ON sc.user_id = u.id
    WHERE u.is_verified = 1 AND (u.is_active IS NULL OR u.is_active = 1)
    ORDER BY 
      COALESCE(p.total_score, 0) DESC,
      p.xp DESC,
      p.weekly_minutes DESC,
      p.streak_days DESC,
      mastered_cards DESC
    LIMIT ?
  `).all(limit);

  return rows.map((r, index) => {
    let badges = [];
    try { badges = JSON.parse(r.badges_json || '[]'); } catch {}
    return {
      rank: index + 1,
      id: r.id,
      nickname: r.nickname,
      avatarEmoji: r.avatar_emoji || '🌸',
      role: r.role === 'admin' ? 'admin' : (r.role === 'teacher' ? 'teacher' : 'student'),
      membershipTier: r.membership_tier || 'free',
      level: Number(r.level) || 1,
      xp: Number(r.xp) || 0,
      totalScore: Number(r.total_score) || 0,
      maxTotalScore: MAX_TOTAL_SCORE,
      clearedLessonsCount: Number(r.cleared_lessons_count) || 0,
      streakDays: Number(r.streak_days) || 0,
      weeklyMinutes: Number((Number(r.weekly_minutes) || 0).toFixed(1)),
      masteredCardsCount: Number(r.mastered_cards) || 0,
      badges: Array.isArray(badges) ? badges : [],
      isCurrentUser: Boolean(currentUserId && currentUserId === r.id)
    };
  });
}

/**
 * Get User's Private Full Progress
 */
export function getUserPrivateProgress(db, userId) {
  const prog = getStmt(db, `
    SELECT xp, level, streak_days, last_active_date, weekly_minutes, total_score, cleared_lessons_count, badges_json, history_json, updated_at
    FROM user_progress
    WHERE user_id = ?
  `).get(userId);

  const cardsRows = getStmt(db, `
    SELECT card_id, stage, streak, correct, wrong, coverage_credit, learning_views, score_multiplier, next_due
    FROM user_srs_cards
    WHERE user_id = ?
  `).all(userId) || [];

  const cardsMap = {};
  for (const c of cardsRows) {
    const coverageCredit = resolveCardCoverageCredit(c);
    cardsMap[c.card_id] = {
      stage: c.stage,
      streak: c.streak,
      correct: c.correct,
      wrong: c.wrong,
      coverageCredit,
      learningViews: Number(c.learning_views) || 0,
      scoreMultiplier: resolveCardScoreMultiplier(c),
      nextDue: c.next_due
    };
  }

  let badges = [];
  let history = {};
  try { badges = JSON.parse(prog?.badges_json || '[]'); } catch {}
  try { history = JSON.parse(prog?.history_json || '{}'); } catch {}

  return {
    xp: prog ? Number(prog.xp) : 0,
    level: prog ? Number(prog.level) : 1,
    streakDays: prog ? Number(prog.streak_days) : 0,
    lastActiveDate: prog?.last_active_date || null,
    weeklyMinutes: prog ? Number((Number(prog.weekly_minutes) || 0).toFixed(1)) : 0,
    totalScore: prog ? Number(prog.total_score || 0) : 0,
    clearedLessonsCount: prog ? Number(prog.cleared_lessons_count || 0) : 0,
    badges,
    history,
    cards: cardsMap,
    updatedAt: prog?.updated_at || null
  };
}

/**
 * Synchronize User Progress from Client to Cloud Database
 */
export function syncUserProgress(db, userId, payload = {}, mode = 'merge') {
  const current = getUserPrivateProgress(db, userId);

  let nextXp = Number(payload.xp ?? current.xp);
  let nextLevel = Number(payload.level ?? current.level);
  let nextStreak = Number(payload.streakDays ?? current.streakDays);
  let nextLastActive = payload.lastActiveDate || current.lastActiveDate;
  let nextWeeklyMinutes = Number(payload.weeklyMinutes ?? current.weeklyMinutes);

  if (mode === 'merge') {
    nextXp = Math.max(current.xp, nextXp);
    nextLevel = Math.max(current.level, nextLevel);
    nextStreak = Math.max(current.streakDays, nextStreak);
  }

  // Merge Badges
  const badgesSet = new Set([...current.badges, ...(payload.badges || [])]);
  const nextBadges = Array.from(badgesSet);

  // Merge History
  const nextHistory = { ...current.history };
  if (payload.history && typeof payload.history === 'object') {
    for (const [dateKey, entry] of Object.entries(payload.history)) {
      if (!nextHistory[dateKey]) {
        nextHistory[dateKey] = entry;
      } else {
        nextHistory[dateKey] = {
          seconds: Math.max(nextHistory[dateKey].seconds || 0, entry.seconds || 0),
          cards: Math.max(nextHistory[dateKey].cards || 0, entry.cards || 0),
          correct: Math.max(nextHistory[dateKey].correct || 0, entry.correct || 0),
          wrong: Math.max(nextHistory[dateKey].wrong || 0, entry.wrong || 0),
          xp: Math.max(nextHistory[dateKey].xp || 0, entry.xp || 0),
          learningCards: Math.max(nextHistory[dateKey].learningCards || 0, entry.learningCards || 0)
        };
      }
    }
  }

  // Calculate weekly minutes from last 7 days of history
  const today = new Date();
  let calculatedWeeklyMinutes = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    if (nextHistory[key]?.seconds) {
      calculatedWeeklyMinutes += nextHistory[key].seconds / 60;
    }
  }
  nextWeeklyMinutes = Math.max(nextWeeklyMinutes, Math.round(calculatedWeeklyMinutes * 10) / 10);

  // Merge SRS Cards + Upsert user_progress inside a single atomic transaction (20x-100x faster than autocommit per card)
  const mergedCards = { ...current.cards };

  const cardStmt = getStmt(db, `
    INSERT INTO user_srs_cards (user_id, card_id, stage, streak, correct, wrong, coverage_credit, learning_views, score_multiplier, next_due, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, card_id) DO UPDATE SET
      stage = CASE
        WHEN ? = 'merge' THEN MAX(user_srs_cards.stage, excluded.stage)
        ELSE excluded.stage
      END,
      streak = CASE
        WHEN ? = 'merge' THEN MAX(user_srs_cards.streak, excluded.streak)
        ELSE excluded.streak
      END,
      correct = CASE
        WHEN ? = 'merge' THEN MAX(user_srs_cards.correct, excluded.correct)
        ELSE excluded.correct
      END,
      wrong = CASE
        WHEN ? = 'merge' THEN MAX(user_srs_cards.wrong, excluded.wrong)
        ELSE excluded.wrong
      END,
      coverage_credit = CASE
        WHEN ? = 'merge' THEN MAX(COALESCE(user_srs_cards.coverage_credit, 0), COALESCE(excluded.coverage_credit, 0))
        ELSE excluded.coverage_credit
      END,
      learning_views = CASE
        WHEN ? = 'merge' THEN MAX(COALESCE(user_srs_cards.learning_views, 0), COALESCE(excluded.learning_views, 0))
        ELSE excluded.learning_views
      END,
      score_multiplier = CASE
        WHEN ? = 'merge' THEN MAX(COALESCE(user_srs_cards.score_multiplier, 1.0), COALESCE(excluded.score_multiplier, 1.0))
        ELSE excluded.score_multiplier
      END,
      next_due = excluded.next_due,
      updated_at = datetime('now')
  `);

  const progressStmt = getStmt(db, `
    INSERT INTO user_progress (user_id, xp, level, streak_days, last_active_date, weekly_minutes, total_score, cleared_lessons_count, badges_json, history_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET
      xp = excluded.xp,
      level = excluded.level,
      streak_days = excluded.streak_days,
      last_active_date = excluded.last_active_date,
      weekly_minutes = excluded.weekly_minutes,
      total_score = excluded.total_score,
      cleared_lessons_count = excluded.cleared_lessons_count,
      badges_json = excluded.badges_json,
      history_json = excluded.history_json,
      updated_at = datetime('now')
  `);

  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (payload.cards && typeof payload.cards === 'object') {
      for (const [cardId, card] of Object.entries(payload.cards)) {
        if (!cardId || typeof card !== 'object') continue;
        const stageVal = Number(card.stage) || 0;
        const streakVal = Number(card.streak) || 0;
        const correctVal = Number(card.correct) || 0;
        const wrongVal = Number(card.wrong) || 0;
        const rawCredit = typeof card.cov === 'number' ? card.cov : card.coverageCredit;
        const creditVal = typeof rawCredit === 'number' && !Number.isNaN(rawCredit)
          ? Math.max(0, Math.min(1, rawCredit))
          : (correctVal > 0 ? 1.0 : (wrongVal === 0 ? 0.1 : 0));
        const viewsVal = Number(card.learningViews) || 0;
        const rawMult = typeof card.mult === 'number' ? card.mult : Number(card.scoreMultiplier);
        const multVal = Number.isFinite(rawMult) && rawMult >= 1.0 ? rawMult : 1.0;

        cardStmt.run(
          userId,
          cardId,
          stageVal,
          streakVal,
          correctVal,
          wrongVal,
          creditVal,
          viewsVal,
          multVal,
          card.nextDue || null,
          mode,
          mode,
          mode,
          mode,
          mode,
          mode,
          mode
        );

        const prev = mergedCards[cardId];
        if (mode === 'merge' && prev) {
          mergedCards[cardId] = {
            stage: Math.max(prev.stage || 0, stageVal),
            streak: Math.max(prev.streak || 0, streakVal),
            correct: Math.max(prev.correct || 0, correctVal),
            wrong: Math.max(prev.wrong || 0, wrongVal),
            coverageCredit: Math.max(prev.coverageCredit || 0, creditVal),
            learningViews: Math.max(prev.learningViews || 0, viewsVal),
            scoreMultiplier: Math.max(prev.scoreMultiplier || 1.0, multVal),
            nextDue: card.nextDue || null
          };
        } else {
          mergedCards[cardId] = {
            stage: stageVal,
            streak: streakVal,
            correct: correctVal,
            wrong: wrongVal,
            coverageCredit: creditVal,
            learningViews: viewsVal,
            scoreMultiplier: multVal,
            nextDue: card.nextDue || null
          };
        }
      }
    }

    // Compute authoritative total_score & cleared_lessons_count in memory (eliminates 2 full extra DB scans)
    const computed = computeTotalScoreFromCards(mergedCards);
    let nextTotalScore = computed.totalScore;
    const nextClearedLessons = computed.clearedLessonsCount;
    if (nextTotalScore === 0 && typeof payload.totalScore === 'number' && payload.totalScore > 0) {
      nextTotalScore = Math.min(MAX_TOTAL_SCORE, Math.round(payload.totalScore));
    }

    progressStmt.run(
      userId,
      nextXp,
      nextLevel,
      nextStreak,
      nextLastActive,
      nextWeeklyMinutes,
      nextTotalScore,
      nextClearedLessons,
      JSON.stringify(nextBadges),
      JSON.stringify(nextHistory)
    );
    db.exec('COMMIT');

    return {
      xp: nextXp,
      level: nextLevel,
      streakDays: nextStreak,
      lastActiveDate: nextLastActive,
      weeklyMinutes: Number((Number(nextWeeklyMinutes) || 0).toFixed(1)),
      totalScore: nextTotalScore,
      clearedLessonsCount: nextClearedLessons,
      badges: nextBadges,
      history: nextHistory,
      cards: mergedCards,
      updatedAt: nowIso
    };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

// --- Admin Features ---
export function getAdminOverview(db) {
  // Single scan over users + single scan over user_progress (was 5 separate queries)
  const userStats = getStmt(db, `
    SELECT
      SUM(CASE WHEN role IN ('student', 'member') THEN 1 ELSE 0 END) AS totalStudents,
      SUM(CASE WHEN role IN ('student', 'member') AND is_verified = 1 THEN 1 ELSE 0 END) AS verifiedStudents,
      SUM(CASE WHEN is_verified = 0 THEN 1 ELSE 0 END) AS pendingStudents
    FROM users
  `).get() || {};

  const today = new Date().toISOString().slice(0, 10);
  const progStats = getStmt(db, `
    SELECT
      COALESCE(SUM(xp), 0) AS totalXp,
      SUM(CASE WHEN last_active_date = ? THEN 1 ELSE 0 END) AS activeToday
    FROM user_progress
  `).get(today) || {};

  const topStrugglingCards = getStmt(db, `
    SELECT card_id, SUM(wrong) as total_wrong, SUM(correct) as total_correct, COUNT(DISTINCT user_id) as student_count
    FROM user_srs_cards
    WHERE wrong > 0
    GROUP BY card_id
    ORDER BY total_wrong DESC
    LIMIT 8
  `).all() || [];

  return {
    totalStudents: Number(userStats.totalStudents) || 0,
    verifiedStudents: Number(userStats.verifiedStudents) || 0,
    pendingStudents: Number(userStats.pendingStudents) || 0,
    totalXp: Number(progStats.totalXp) || 0,
    activeToday: Number(progStats.activeToday) || 0,
    topStrugglingCards
  };
}

// List users for Admin (all roles) or Teacher (students only, private emails masked)
export function getAdminStudentsList(db, { search = '', limit = 50, offset = 0, studentsOnly = false } = {}) {
  const baseSelect = `
    SELECT 
      u.id, u.email, u.nickname, u.role, u.membership_tier, u.avatar_emoji, u.is_verified, u.is_active, u.created_at,
      p.xp, p.level, p.streak_days, p.last_active_date, p.weekly_minutes,
      COALESCE(sc.mastered_cards, 0) AS mastered_cards,
      COALESCE(sc.total_cards_practiced, 0) AS total_cards_practiced
    FROM users u
    LEFT JOIN user_progress p ON u.id = p.user_id
    LEFT JOIN (
      SELECT
        user_id,
        COUNT(*) AS total_cards_practiced,
        SUM(CASE WHEN stage >= 3 THEN 1 ELSE 0 END) AS mastered_cards
      FROM user_srs_cards
      GROUP BY user_id
    ) sc ON sc.user_id = u.id
  `;

  const roleClause = studentsOnly ? "u.role IN ('student', 'member')" : '';
  let rows;
  if (search) {
    const term = `%${search.toLowerCase()}%`;
    // Teachers search by public nickname only so private student emails cannot be probed via search
    const whereClause = studentsOnly
      ? `WHERE ${roleClause} AND LOWER(u.nickname) LIKE ?`
      : `WHERE LOWER(u.email) LIKE ? OR LOWER(u.nickname) LIKE ?`;
    rows = studentsOnly
      ? getStmt(db, `${baseSelect} ${whereClause} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`).all(term, limit, offset)
      : getStmt(db, `${baseSelect} ${whereClause} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`).all(term, term, limit, offset);
  } else {
    const whereClause = roleClause ? `WHERE ${roleClause}` : '';
    rows = getStmt(db, `${baseSelect} ${whereClause} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`).all(limit, offset);
  }

  if (studentsOnly) {
    return rows.map((r) => ({ ...r, email: null }));
  }
  return rows;
}

// Fetch detailed progress and SRS breakdown for one student (enforces teacher student-only scope & privacy)
export function getStudentDetailForAdmin(db, studentId, { studentsOnly = false } = {}) {
  const user = getStmt(db, 'SELECT id, email, nickname, role, membership_tier, avatar_emoji, bio, is_verified, is_active, created_at FROM users WHERE id = ?').get(studentId);
  if (!user) return null;
  if (studentsOnly && user.role !== 'student' && user.role !== 'member') {
    return { forbidden: true };
  }
  const safeStudent = studentsOnly ? { ...user, email: null } : user;

  const progress = getUserPrivateProgress(db, studentId);
  const cardsList = getStmt(db, `
    SELECT card_id, stage, streak, correct, wrong, next_due, updated_at
    FROM user_srs_cards
    WHERE user_id = ?
    ORDER BY wrong DESC, stage ASC
  `).all(studentId) || [];

  return {
    student: safeStudent,
    progress,
    cardsList
  };
}

// --- Activity Logging & AI Advisor Cache Helpers ---

const ALLOWED_ACTIVITY_EVENTS = new Set(['app_open', 'login', 'drill_complete']);
const ALLOWED_SESSION_TYPES = new Set(['quiz', 'learning']);
const ALLOWED_INPUT_FORMATS = new Set(['mcq', 'typing', 'booster']);

// Strictly parse a 1-2 digit non-negative integer (rejects null/boolean/empty coercion)
function parseStrictSmallInt(raw) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? raw : NaN;
  }
  if (typeof raw === 'string' && /^\d{1,2}$/.test(raw.trim())) {
    return Number(raw.trim());
  }
  return NaN;
}

// Normalize client localHour, localDow, and IANA timezone with safe UTC fallbacks
export function normalizeClientTiming(input = {}, fallbackNow = new Date()) {
  const now = fallbackNow instanceof Date ? fallbackNow : new Date();
  let localHour = parseStrictSmallInt(input?.localHour);
  if (!Number.isInteger(localHour) || localHour < 0 || localHour > 23) {
    localHour = now.getUTCHours();
  }
  let localDow = parseStrictSmallInt(input?.localDow);
  if (!Number.isInteger(localDow) || localDow < 0 || localDow > 6) {
    localDow = now.getUTCDay();
  }
  let timezone = typeof input?.timezone === 'string' ? input.timezone.trim() : '';
  if (!timezone || timezone.length > 64 || !/^[A-Za-z0-9_\/+\-]+$/.test(timezone)) {
    timezone = 'UTC';
  }
  return { localHour, localDow, timezone };
}

// Clamp a numeric value into [0, max] integer bounds
function clampNonNegInt(val, max = 1000000) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, max);
}

// Validate and persist a user activity event (app_open, login, or drill_complete)
export function insertActivityLog(db, entry = {}) {
  const userId = String(entry.userId || '').trim();
  const eventType = String(entry.eventType || '').trim();
  if (!userId || !ALLOWED_ACTIVITY_EVENTS.has(eventType)) {
    throw new Error('Invalid activity log userId or eventType');
  }

  const now = entry.occurredAt ? new Date(entry.occurredAt) : new Date();
  const occurredAt = Number.isNaN(now.getTime()) ? new Date().toISOString() : now.toISOString();
  const { localHour, localDow, timezone } = normalizeClientTiming(entry, now);

  const sessionType = ALLOWED_SESSION_TYPES.has(entry.sessionType) ? entry.sessionType : null;
  const rawMode = typeof entry.drillMode === 'string' ? entry.drillMode.trim().slice(0, 48) : '';
  const drillMode = rawMode && /^[a-z0-9_\-]+$/i.test(rawMode) ? rawMode : null;
  const inputFormat = ALLOWED_INPUT_FORMATS.has(entry.inputFormat) ? entry.inputFormat : null;

  let lessonsJson = null;
  if (Array.isArray(entry.lessons)) {
    const cleaned = entry.lessons
      .slice(0, 30)
      .map(v => (v === 'all' ? 'all' : Number(v)))
      .filter(v => v === 'all' || (Number.isInteger(v) && v >= 1 && v <= 25));
    lessonsJson = JSON.stringify(cleaned);
  } else if (typeof entry.lessonsJson === 'string' && entry.lessonsJson.length <= 256) {
    lessonsJson = entry.lessonsJson;
  }

  const durationSec = clampNonNegInt(entry.durationSec, 86400);
  const cardsReviewed = clampNonNegInt(entry.cardsReviewed, 5000);
  const correctCount = clampNonNegInt(entry.correctCount, 5000);
  const wrongCount = clampNonNegInt(entry.wrongCount, 5000);
  const xpEarned = clampNonNegInt(entry.xpEarned, 100000);

  const result = getStmt(db, `
    INSERT INTO user_activity_logs (
      user_id, event_type, occurred_at, local_hour, local_dow, timezone,
      session_type, drill_mode, input_format, lessons_json,
      duration_sec, cards_reviewed, correct_count, wrong_count, xp_earned
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    eventType,
    occurredAt,
    localHour,
    localDow,
    timezone,
    sessionType,
    drillMode,
    inputFormat,
    lessonsJson,
    durationSec,
    cardsReviewed,
    correctCount,
    wrongCount,
    xpEarned
  );

  return {
    id: Number(result.lastInsertRowid),
    userId,
    eventType,
    occurredAt,
    localHour,
    localDow,
    timezone
  };
}

// Fetch recent activity logs for a user within the past N days
export function getRecentActivityLogs(db, userId, days = 30, limit = 500) {
  const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 30) * 24 * 60 * 60 * 1000).toISOString();
  return getStmt(db, `
    SELECT
      id, event_type, occurred_at, local_hour, local_dow, timezone,
      session_type, drill_mode, input_format, lessons_json,
      duration_sec, cards_reviewed, correct_count, wrong_count, xp_earned
    FROM user_activity_logs
    WHERE user_id = ? AND occurred_at >= ?
    ORDER BY occurred_at DESC
    LIMIT ?
  `).all(userId, cutoff, limit) || [];
}

// Fetch raw SRS card rows for a single user
export function getUserSrsCards(db, userId) {
  return getStmt(db, `
    SELECT card_id, stage, streak, correct, wrong, next_due, updated_at
    FROM user_srs_cards
    WHERE user_id = ?
  `).all(userId) || [];
}

// Retrieve cached AI Advisor report for a user and locale
export function getAdvisorCache(db, userId, locale = 'id') {
  const normLocale = locale === 'en' ? 'en' : 'id';
  return getStmt(db, `
    SELECT user_id, locale, data_fingerprint, advice_json, model, source, created_at
    FROM ai_advisor_cache
    WHERE user_id = ? AND locale = ?
  `).get(userId, normLocale) || null;
}

// Insert or update cached AI Advisor report for a user and locale
export function upsertAdvisorCache(db, { userId, locale = 'id', dataFingerprint, adviceJson, model, source, createdAt }) {
  const normLocale = locale === 'en' ? 'en' : 'id';
  const ts = createdAt || new Date().toISOString();
  const payloadStr = typeof adviceJson === 'string' ? adviceJson : JSON.stringify(adviceJson);
  getStmt(db, `
    INSERT INTO ai_advisor_cache (user_id, locale, data_fingerprint, advice_json, model, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, locale) DO UPDATE SET
      data_fingerprint = excluded.data_fingerprint,
      advice_json = excluded.advice_json,
      model = excluded.model,
      source = excluded.source,
      created_at = excluded.created_at
  `).run(userId, normLocale, dataFingerprint, payloadStr, model, source, ts);
}

// Return today's AI Advisor generation count for a user
export function getAdvisorDailyUsage(db, userId, usageDate) {
  const row = getStmt(db, `
    SELECT count FROM ai_advisor_daily_usage
    WHERE user_id = ? AND usage_date = ?
  `).get(userId, usageDate);
  return row ? Number(row.count) || 0 : 0;
}

// Atomically increment and return today's AI Advisor generation count
export function incrementAdvisorDailyUsage(db, userId, usageDate, nowIso) {
  const ts = nowIso || new Date().toISOString();
  getStmt(db, `
    INSERT INTO ai_advisor_daily_usage (user_id, usage_date, count, updated_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(user_id, usage_date) DO UPDATE SET
      count = count + 1,
      updated_at = excluded.updated_at
  `).run(userId, usageDate, ts);
  return getAdvisorDailyUsage(db, userId, usageDate);
}
