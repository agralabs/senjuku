// Senjuku Nihongo — Optimized SQLite (Default) + Optional MariaDB (mysql2/promise) Database Layer
// Defaults to native node:sqlite WAL mode (zero DB server required); switches to MariaDB when DB_HOST or DATABASE_URL is set.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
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
  const vocabIds = (MASTER_DRILL_ITEMS || []).filter((it) => it.lesson === num).map((it) => it.id);
  const sentenceIds = (SENTENCE_ROMAJI_ITEMS || []).filter((it) => it.lesson === num).map((it) => it.id);
  const clozeIds = (CLOZE_SENTENCE_ITEMS || []).filter((it) => it.lesson === num).map((it) => it.id);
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

// Build mysql2 pool options from DATABASE_URL or DB_* environment variables
export function getMariaDbConfig(overrides = {}) {
  const urlStr = overrides.url || (process.env.DATABASE_URL || '').trim();
  const connectionLimit = Math.max(2, parseInt(process.env.DB_POOL_SIZE || '10', 10) || 10);

  if (urlStr) {
    return {
      uri: urlStr,
      waitForConnections: true,
      connectionLimit,
      queueLimit: 0,
      charset: 'utf8mb4',
      timezone: 'Z',
      dateStrings: true
    };
  }

  return {
    host: overrides.host || process.env.DB_HOST || '127.0.0.1',
    port: Number(overrides.port || process.env.DB_PORT || 3306),
    user: overrides.user || process.env.DB_USER || 'senjuku',
    password: overrides.password !== undefined ? overrides.password : (process.env.DB_PASSWORD || ''),
    database: overrides.database || process.env.DB_NAME || 'senjuku',
    waitForConnections: true,
    connectionLimit,
    queueLimit: 0,
    connectTimeout: 3000,
    charset: 'utf8mb4',
    timezone: 'Z',
    dateStrings: true
  };
}

// Wrap a mysql2 pool/connection with ergonomic queryOne, queryAll, execute, and transaction helpers
function createMariaAdapter(pool) {
  const wrapRunner = (runner) => ({
    dialect: 'mariadb',
    async queryOne(sql, params = []) {
      const [rows] = await runner.execute(sql, params);
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    },
    async queryAll(sql, params = []) {
      const [rows] = await runner.execute(sql, params);
      return Array.isArray(rows) ? rows : [];
    },
    async execute(sql, params = []) {
      const [result] = await runner.execute(sql, params);
      return result;
    }
  });

  const base = wrapRunner(pool);
  return {
    dialect: 'mariadb',
    pool,
    ...base,
    async transaction(fn) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const tx = wrapRunner(conn);
        const result = await fn(tx);
        await conn.commit();
        return result;
      } catch (err) {
        try { await conn.rollback(); } catch {}
        throw err;
      } finally {
        conn.release();
      }
    },
    async close() {
      await pool.end();
    }
  };
}

// Normalize minor MariaDB SQL idioms (NOW(), INSERT IGNORE) when running on SQLite fallback
function normalizeSqlForSqlite(sql) {
  return sql
    .replace(/\bNOW\(\)/gi, "datetime('now')")
    .replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');
}

// Wrap native node:sqlite DatabaseSync in the exact same async adapter interface as MariaDB
function createSqliteAdapter(sqliteDb) {
  const stmtCache = new Map();
  const getPrepared = (sql) => {
    const normalized = normalizeSqlForSqlite(sql);
    let s = stmtCache.get(normalized);
    if (!s) {
      s = sqliteDb.prepare(normalized);
      stmtCache.set(normalized, s);
    }
    return s;
  };

  const runner = {
    dialect: 'sqlite',
    async queryOne(sql, params = []) {
      return getPrepared(sql).get(...params) || null;
    },
    async queryAll(sql, params = []) {
      return getPrepared(sql).all(...params) || [];
    },
    async execute(sql, params = []) {
      const res = getPrepared(sql).run(...params);
      return { affectedRows: res.changes || 0, insertId: Number(res.lastInsertRowid || 0) };
    }
  };

  return {
    dialect: 'sqlite',
    sqlite: sqliteDb,
    ...runner,
    async transaction(fn) {
      sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(runner);
        sqliteDb.exec('COMMIT');
        return result;
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },
    async close() {
      sqliteDb.close();
    }
  };
}

// Initialize SQLite fallback database with WAL tuning, schema, and covering indexes
function openSqliteFallback(customPath = null) {
  const defaultDbFile = fs.existsSync(path.resolve(APP_ROOT, 'data', 'senjuku.db'))
    ? 'senjuku.db'
    : (fs.existsSync(path.resolve(APP_ROOT, 'data', 'kirakira.db')) ? 'kirakira.db' : 'senjuku.db');
  const rawDbPath = customPath || (process.env.DB_PATH || '').trim() || path.resolve(APP_ROOT, 'data', defaultDbFile);
  const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(APP_ROOT, rawDbPath);
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    // Optional first-boot seed: copy bundled snapshot (DB_SEED_PATH) into empty persistent volume (e.g. GCS FUSE mount)
    const seedPathRaw = (process.env.DB_SEED_PATH || '').trim();
    if (seedPathRaw && !fs.existsSync(dbPath)) {
      const resolvedSeed = path.resolve(APP_ROOT, seedPathRaw);
      if (fs.existsSync(resolvedSeed)) {
        fs.copyFileSync(resolvedSeed, dbPath);
        console.log(`[Senjuku Nihongo] Seeded persistent SQLite DB from ${resolvedSeed} -> ${dbPath}`);
      }
    }
    console.log(`[Senjuku Nihongo] SQLite DB: ${dbPath}`);
  }

  const sqliteDb = new DatabaseSync(dbPath);
  // Allow SQLITE_JOURNAL_MODE=DELETE for GCS FUSE mounts (WAL requires POSIX shared-memory mmap which GCS FUSE does not support)
  const rawJournal = String(process.env.SQLITE_JOURNAL_MODE || 'WAL').trim().toUpperCase();
  const journalMode = ['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY'].includes(rawJournal) ? rawJournal : 'WAL';
  const isNetworkFsMode = journalMode !== 'WAL';

  try {
    sqliteDb.exec(`PRAGMA journal_mode = ${journalMode};`);
    sqliteDb.exec(`PRAGMA synchronous = ${isNetworkFsMode ? 'FULL' : 'NORMAL'};`);
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA temp_store = MEMORY;');
    sqliteDb.exec('PRAGMA cache_size = -16000;');
    sqliteDb.exec(`PRAGMA mmap_size = ${isNetworkFsMode ? 0 : 134217728};`);
    sqliteDb.exec(`PRAGMA busy_timeout = ${isNetworkFsMode ? 10000 : 5000};`);
  } catch (e) {
    console.warn('[Senjuku Nihongo] SQLite PRAGMA notice:', e.message);
  }

  sqliteDb.exec(`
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

  return createSqliteAdapter(sqliteDb);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    nickname VARCHAR(64) NOT NULL UNIQUE,
    password_hash VARCHAR(255),
    role ENUM('student', 'teacher', 'admin', 'member') NOT NULL DEFAULT 'student',
    membership_tier VARCHAR(32) NOT NULL DEFAULT 'free',
    avatar_emoji VARCHAR(16) DEFAULT '🌸',
    bio VARCHAR(255) DEFAULT '',
    is_verified TINYINT(1) NOT NULL DEFAULT 0,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    must_change_password TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_users_verified_active (is_verified, is_active, role)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS verification_tokens (
    token VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_verif_tokens_user (user_id),
    CONSTRAINT fk_verif_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS sessions (
    session_token VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sessions_user (user_id),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS user_progress (
    user_id VARCHAR(64) PRIMARY KEY,
    xp INT NOT NULL DEFAULT 0,
    level INT NOT NULL DEFAULT 1,
    streak_days INT NOT NULL DEFAULT 0,
    last_active_date VARCHAR(16),
    weekly_minutes DOUBLE NOT NULL DEFAULT 0,
    total_score INT NOT NULL DEFAULT 0,
    cleared_lessons_count INT NOT NULL DEFAULT 0,
    badges_json LONGTEXT,
    history_json LONGTEXT,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_progress_xp (xp DESC),
    INDEX idx_progress_leaderboard (total_score DESC, xp DESC, weekly_minutes DESC, streak_days DESC),
    INDEX idx_progress_last_active (last_active_date),
    CONSTRAINT fk_progress_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS user_srs_cards (
    user_id VARCHAR(64) NOT NULL,
    card_id VARCHAR(128) NOT NULL,
    stage INT NOT NULL DEFAULT 0,
    streak INT NOT NULL DEFAULT 0,
    correct INT NOT NULL DEFAULT 0,
    wrong INT NOT NULL DEFAULT 0,
    coverage_credit DOUBLE DEFAULT NULL,
    learning_views INT NOT NULL DEFAULT 0,
    score_multiplier DOUBLE NOT NULL DEFAULT 1.0,
    next_due VARCHAR(64),
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, card_id),
    INDEX idx_srs_user_stage (user_id, stage),
    INDEX idx_srs_card_wrong (card_id, wrong),
    CONSTRAINT fk_srs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS verification_email_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    sent_at BIGINT NOT NULL,
    INDEX idx_verif_email_logs (email, sent_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS login_failures (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    account_key VARCHAR(128) NOT NULL,
    failed_at BIGINT NOT NULL,
    INDEX idx_login_failures_key (account_key, failed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS login_lockouts (
    account_key VARCHAR(128) PRIMARY KEY,
    locked_until BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS achievement_emails (
    user_id VARCHAR(64) NOT NULL,
    event_key VARCHAR(64) NOT NULL,
    sent_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, event_key),
    CONSTRAINT fk_achievement_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS user_activity_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    event_type ENUM('app_open', 'login', 'drill_complete') NOT NULL,
    occurred_at VARCHAR(40) NOT NULL,
    local_hour TINYINT NOT NULL,
    local_dow TINYINT NOT NULL,
    timezone VARCHAR(64) DEFAULT 'UTC',
    session_type VARCHAR(16),
    drill_mode VARCHAR(64),
    input_format VARCHAR(16),
    lessons_json TEXT,
    duration_sec INT DEFAULT 0,
    cards_reviewed INT DEFAULT 0,
    correct_count INT DEFAULT 0,
    wrong_count INT DEFAULT 0,
    xp_earned INT DEFAULT 0,
    INDEX idx_activity_user_time (user_id, occurred_at),
    CONSTRAINT fk_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS ai_advisor_cache (
    user_id VARCHAR(64) NOT NULL,
    locale VARCHAR(8) NOT NULL DEFAULT 'id',
    data_fingerprint VARCHAR(128) NOT NULL,
    advice_json LONGTEXT NOT NULL,
    model VARCHAR(64) NOT NULL,
    source VARCHAR(32) NOT NULL,
    created_at VARCHAR(40) NOT NULL,
    PRIMARY KEY (user_id, locale),
    CONSTRAINT fk_advisor_cache_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS ai_advisor_daily_usage (
    user_id VARCHAR(64) NOT NULL,
    usage_date VARCHAR(16) NOT NULL,
    count INT NOT NULL DEFAULT 0,
    updated_at VARCHAR(40) NOT NULL,
    PRIMARY KEY (user_id, usage_date),
    CONSTRAINT fk_advisor_usage_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
];

let _dbInstance = null;

// Initialize (or return cached) MariaDB pool, falling back automatically to SQLite if MariaDB is absent/unreachable
export async function getDb(customConfig = null) {
  if (_dbInstance && !customConfig) return _dbInstance;

  // Explicit SQLite path (e.g. ':memory:' or 'data/test.db') or DB_CLIENT=sqlite
  if (typeof customConfig === 'string') {
    return openSqliteFallback(customConfig);
  }
  const clientPref = String(process.env.DB_CLIENT || '').trim().toLowerCase();
  const hasMariaEnv = Boolean((process.env.DATABASE_URL || '').trim() || (process.env.DB_HOST || '').trim() || customConfig);
  if (clientPref === 'sqlite' || (!hasMariaEnv && clientPref !== 'mariadb')) {
    const fallback = openSqliteFallback();
    if (!customConfig) _dbInstance = fallback;
    return fallback;
  }

  const cfg = getMariaDbConfig(customConfig || {});
  let pool;
  try {
    const { default: mysql } = await import('mysql2/promise');
    pool = cfg.uri ? mysql.createPool(cfg.uri) : mysql.createPool(cfg);
    const db = createMariaAdapter(pool);
    for (const ddl of SCHEMA_STATEMENTS) {
      await db.execute(ddl);
    }
    const label = cfg.uri ? cfg.uri.replace(/\/\/[^@]+@/, '//***@') : `${cfg.host}:${cfg.port}/${cfg.database}`;
    console.log(`[Senjuku Nihongo] MariaDB connected: ${label}`);
    if (!customConfig) _dbInstance = db;
    return db;
  } catch (err) {
    if (pool) { try { await pool.end(); } catch {} }
    if (String(process.env.DB_STRICT_MARIADB || '').trim() === '1') {
      throw err;
    }
    console.warn(`[Senjuku Nihongo] MariaDB unavailable (${err.code || err.message}); falling back to SQLite.`);
    const fallback = openSqliteFallback();
    if (!customConfig) _dbInstance = fallback;
    return fallback;
  }
}

// Convert ISO-8601 timestamp or Date into MariaDB DATETIME string (YYYY-MM-DD HH:MM:SS)
export function toMariaDateTime(input) {
  const d = input instanceof Date ? input : new Date(input);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Public Leaderboard (High-Level Only, Privacy-Guaranteed)
 * Strictly hides emails, card mistake lists, and detailed timestamps.
 */
export async function getPublicLeaderboard(db, period = 'all', currentUserId = null, limit = 50) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const rows = await db.queryAll(`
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
  `, [safeLimit]);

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

// Get User's Private Full Progress
export async function getUserPrivateProgress(db, userId) {
  const [prog, cardsRows] = await Promise.all([
    db.queryOne(`
      SELECT xp, level, streak_days, last_active_date, weekly_minutes, total_score, cleared_lessons_count, badges_json, history_json, updated_at
      FROM user_progress
      WHERE user_id = ?
    `, [userId]),
    db.queryAll(`
      SELECT card_id, stage, streak, correct, wrong, coverage_credit, learning_views, score_multiplier, next_due
      FROM user_srs_cards
      WHERE user_id = ?
    `, [userId])
  ]);

  const cardsMap = {};
  for (const c of cardsRows) {
    cardsMap[c.card_id] = {
      stage: Number(c.stage) || 0,
      streak: Number(c.streak) || 0,
      correct: Number(c.correct) || 0,
      wrong: Number(c.wrong) || 0,
      coverageCredit: resolveCardCoverageCredit(c),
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

// Synchronize User Progress from Client to MariaDB inside a single atomic transaction
export async function syncUserProgress(db, userId, payload = {}, mode = 'merge') {
  const current = await getUserPrivateProgress(db, userId);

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

  const nextBadges = Array.from(new Set([...current.badges, ...(payload.badges || [])]));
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

  const mergedCards = { ...current.cards };
  const batchRows = [];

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

      batchRows.push([
        userId, cardId, stageVal, streakVal, correctVal, wrongVal,
        creditVal, viewsVal, multVal, card.nextDue || null
      ]);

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

  const computed = computeTotalScoreFromCards(mergedCards);
  let nextTotalScore = computed.totalScore;
  const nextClearedLessons = computed.clearedLessonsCount;
  if (nextTotalScore === 0 && typeof payload.totalScore === 'number' && payload.totalScore > 0) {
    nextTotalScore = Math.min(MAX_TOTAL_SCORE, Math.round(payload.totalScore));
  }

  const nowIso = toMariaDateTime(new Date());
  const isMerge = mode === 'merge';
  const isSqlite = db.dialect === 'sqlite';

  await db.transaction(async (tx) => {
    if (batchRows.length > 0) {
      if (isSqlite) {
        const updateClause = isMerge
          ? `stage = MAX(user_srs_cards.stage, excluded.stage),
             streak = MAX(user_srs_cards.streak, excluded.streak),
             correct = MAX(user_srs_cards.correct, excluded.correct),
             wrong = MAX(user_srs_cards.wrong, excluded.wrong),
             coverage_credit = MAX(COALESCE(user_srs_cards.coverage_credit, 0), COALESCE(excluded.coverage_credit, 0)),
             learning_views = MAX(COALESCE(user_srs_cards.learning_views, 0), COALESCE(excluded.learning_views, 0)),
             score_multiplier = MAX(COALESCE(user_srs_cards.score_multiplier, 1.0), COALESCE(excluded.score_multiplier, 1.0)),
             next_due = excluded.next_due,
             updated_at = datetime('now')`
          : `stage = excluded.stage, streak = excluded.streak, correct = excluded.correct, wrong = excluded.wrong,
             coverage_credit = excluded.coverage_credit, learning_views = excluded.learning_views,
             score_multiplier = excluded.score_multiplier, next_due = excluded.next_due, updated_at = datetime('now')`;

        for (const row of batchRows) {
          await tx.execute(
            `INSERT INTO user_srs_cards (user_id, card_id, stage, streak, correct, wrong, coverage_credit, learning_views, score_multiplier, next_due, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(user_id, card_id) DO UPDATE SET ${updateClause}`,
            row
          );
        }
      } else {
        const CHUNK_SIZE = 500;
        const updateClause = isMerge
          ? `stage = GREATEST(stage, VALUES(stage)),
             streak = GREATEST(streak, VALUES(streak)),
             correct = GREATEST(correct, VALUES(correct)),
             wrong = GREATEST(wrong, VALUES(wrong)),
             coverage_credit = GREATEST(COALESCE(coverage_credit, 0), COALESCE(VALUES(coverage_credit), 0)),
             learning_views = GREATEST(COALESCE(learning_views, 0), COALESCE(VALUES(learning_views), 0)),
             score_multiplier = GREATEST(COALESCE(score_multiplier, 1.0), COALESCE(VALUES(score_multiplier), 1.0)),
             next_due = VALUES(next_due),
             updated_at = NOW()`
          : `stage = VALUES(stage),
             streak = VALUES(streak),
             correct = VALUES(correct),
             wrong = VALUES(wrong),
             coverage_credit = VALUES(coverage_credit),
             learning_views = VALUES(learning_views),
             score_multiplier = VALUES(score_multiplier),
             next_due = VALUES(next_due),
             updated_at = NOW()`;

        for (let i = 0; i < batchRows.length; i += CHUNK_SIZE) {
          const chunk = batchRows.slice(i, i + CHUNK_SIZE);
          const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())').join(',');
          await tx.execute(
            `INSERT INTO user_srs_cards (user_id, card_id, stage, streak, correct, wrong, coverage_credit, learning_views, score_multiplier, next_due, updated_at)
             VALUES ${placeholders}
             ON DUPLICATE KEY UPDATE ${updateClause}`,
            chunk.flat()
          );
        }
      }
    }

    const progressSql = isSqlite
      ? `INSERT INTO user_progress (user_id, xp, level, streak_days, last_active_date, weekly_minutes, total_score, cleared_lessons_count, badges_json, history_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id) DO UPDATE SET
           xp = excluded.xp, level = excluded.level, streak_days = excluded.streak_days,
           last_active_date = excluded.last_active_date, weekly_minutes = excluded.weekly_minutes,
           total_score = excluded.total_score, cleared_lessons_count = excluded.cleared_lessons_count,
           badges_json = excluded.badges_json, history_json = excluded.history_json, updated_at = datetime('now')`
      : `INSERT INTO user_progress (user_id, xp, level, streak_days, last_active_date, weekly_minutes, total_score, cleared_lessons_count, badges_json, history_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           xp = VALUES(xp), level = VALUES(level), streak_days = VALUES(streak_days),
           last_active_date = VALUES(last_active_date), weekly_minutes = VALUES(weekly_minutes),
           total_score = VALUES(total_score), cleared_lessons_count = VALUES(cleared_lessons_count),
           badges_json = VALUES(badges_json), history_json = VALUES(history_json), updated_at = NOW()`;

    await tx.execute(progressSql, [
      userId, nextXp, nextLevel, nextStreak, nextLastActive, nextWeeklyMinutes,
      nextTotalScore, nextClearedLessons, JSON.stringify(nextBadges), JSON.stringify(nextHistory)
    ]);
  });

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
}

// --- Admin & Teacher Analytics ---

export async function getAdminOverview(db) {
  const today = new Date().toISOString().slice(0, 10);
  const [userStats, progStats, topStrugglingCards] = await Promise.all([
    db.queryOne(`
      SELECT
        SUM(CASE WHEN role IN ('student', 'member') THEN 1 ELSE 0 END) AS totalStudents,
        SUM(CASE WHEN role IN ('student', 'member') AND is_verified = 1 THEN 1 ELSE 0 END) AS verifiedStudents,
        SUM(CASE WHEN is_verified = 0 THEN 1 ELSE 0 END) AS pendingStudents
      FROM users
    `),
    db.queryOne(`
      SELECT
        COALESCE(SUM(xp), 0) AS totalXp,
        SUM(CASE WHEN last_active_date = ? THEN 1 ELSE 0 END) AS activeToday
      FROM user_progress
    `, [today]),
    db.queryAll(`
      SELECT card_id, SUM(wrong) AS total_wrong, SUM(correct) AS total_correct, COUNT(DISTINCT user_id) AS student_count
      FROM user_srs_cards
      WHERE wrong > 0
      GROUP BY card_id
      ORDER BY total_wrong DESC
      LIMIT 8
    `)
  ]);

  return {
    totalStudents: Number(userStats?.totalStudents) || 0,
    verifiedStudents: Number(userStats?.verifiedStudents) || 0,
    pendingStudents: Number(userStats?.pendingStudents) || 0,
    totalXp: Number(progStats?.totalXp) || 0,
    activeToday: Number(progStats?.activeToday) || 0,
    topStrugglingCards
  };
}

// List users for Admin (all roles) or Teacher (students only, private emails masked)
export async function getAdminStudentsList(db, { search = '', limit = 50, offset = 0, studentsOnly = false } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);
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
    if (studentsOnly) {
      rows = await db.queryAll(
        `${baseSelect} WHERE ${roleClause} AND LOWER(u.nickname) LIKE ? ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
        [term, safeLimit, safeOffset]
      );
    } else {
      rows = await db.queryAll(
        `${baseSelect} WHERE LOWER(u.email) LIKE ? OR LOWER(u.nickname) LIKE ? ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
        [term, term, safeLimit, safeOffset]
      );
    }
  } else {
    const whereClause = roleClause ? `WHERE ${roleClause}` : '';
    rows = await db.queryAll(
      `${baseSelect} ${whereClause} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
      [safeLimit, safeOffset]
    );
  }

  if (studentsOnly) {
    return rows.map((r) => ({ ...r, email: null }));
  }
  return rows;
}

// Fetch detailed progress and SRS breakdown for one student (enforces teacher student-only scope & privacy)
export async function getStudentDetailForAdmin(db, studentId, { studentsOnly = false } = {}) {
  const user = await db.queryOne(
    'SELECT id, email, nickname, role, membership_tier, avatar_emoji, bio, is_verified, is_active, created_at FROM users WHERE id = ?',
    [studentId]
  );
  if (!user) return null;
  if (studentsOnly && user.role !== 'student' && user.role !== 'member') {
    return { forbidden: true };
  }
  const safeStudent = studentsOnly ? { ...user, email: null } : user;

  const [progress, cardsList] = await Promise.all([
    getUserPrivateProgress(db, studentId),
    db.queryAll(`
      SELECT card_id, stage, streak, correct, wrong, next_due, updated_at
      FROM user_srs_cards
      WHERE user_id = ?
      ORDER BY wrong DESC, stage ASC
    `, [studentId])
  ]);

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
export async function insertActivityLog(db, entry = {}) {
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
      .map((v) => (v === 'all' ? 'all' : Number(v)))
      .filter((v) => v === 'all' || (Number.isInteger(v) && v >= 1 && v <= 25));
    lessonsJson = JSON.stringify(cleaned);
  } else if (typeof entry.lessonsJson === 'string' && entry.lessonsJson.length <= 256) {
    lessonsJson = entry.lessonsJson;
  }

  const durationSec = clampNonNegInt(entry.durationSec, 86400);
  const cardsReviewed = clampNonNegInt(entry.cardsReviewed, 5000);
  const correctCount = clampNonNegInt(entry.correctCount, 5000);
  const wrongCount = clampNonNegInt(entry.wrongCount, 5000);
  const xpEarned = clampNonNegInt(entry.xpEarned, 100000);

  const result = await db.execute(`
    INSERT INTO user_activity_logs (
      user_id, event_type, occurred_at, local_hour, local_dow, timezone,
      session_type, drill_mode, input_format, lessons_json,
      duration_sec, cards_reviewed, correct_count, wrong_count, xp_earned
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    userId, eventType, occurredAt, localHour, localDow, timezone,
    sessionType, drillMode, inputFormat, lessonsJson,
    durationSec, cardsReviewed, correctCount, wrongCount, xpEarned
  ]);

  return {
    id: Number(result.insertId),
    userId,
    eventType,
    occurredAt,
    localHour,
    localDow,
    timezone
  };
}

// Fetch recent activity logs for a user within the past N days
export async function getRecentActivityLogs(db, userId, days = 30, limit = 500) {
  const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 30) * 24 * 60 * 60 * 1000).toISOString();
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 500));
  return await db.queryAll(`
    SELECT
      id, event_type, occurred_at, local_hour, local_dow, timezone,
      session_type, drill_mode, input_format, lessons_json,
      duration_sec, cards_reviewed, correct_count, wrong_count, xp_earned
    FROM user_activity_logs
    WHERE user_id = ? AND occurred_at >= ?
    ORDER BY occurred_at DESC
    LIMIT ?
  `, [userId, cutoff, safeLimit]);
}

// Fetch raw SRS card rows for a single user
export async function getUserSrsCards(db, userId) {
  return await db.queryAll(`
    SELECT card_id, stage, streak, correct, wrong, next_due, updated_at
    FROM user_srs_cards
    WHERE user_id = ?
  `, [userId]);
}

// Retrieve cached AI Advisor report for a user and locale
export async function getAdvisorCache(db, userId, locale = 'id') {
  const normLocale = locale === 'en' ? 'en' : 'id';
  return await db.queryOne(`
    SELECT user_id, locale, data_fingerprint, advice_json, model, source, created_at
    FROM ai_advisor_cache
    WHERE user_id = ? AND locale = ?
  `, [userId, normLocale]);
}

// Insert or update cached AI Advisor report for a user and locale
export async function upsertAdvisorCache(db, { userId, locale = 'id', dataFingerprint, adviceJson, model, source, createdAt }) {
  const normLocale = locale === 'en' ? 'en' : 'id';
  const ts = createdAt || new Date().toISOString();
  const payloadStr = typeof adviceJson === 'string' ? adviceJson : JSON.stringify(adviceJson);
  const sql = db.dialect === 'sqlite'
    ? `INSERT INTO ai_advisor_cache (user_id, locale, data_fingerprint, advice_json, model, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, locale) DO UPDATE SET
         data_fingerprint = excluded.data_fingerprint, advice_json = excluded.advice_json,
         model = excluded.model, source = excluded.source, created_at = excluded.created_at`
    : `INSERT INTO ai_advisor_cache (user_id, locale, data_fingerprint, advice_json, model, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         data_fingerprint = VALUES(data_fingerprint), advice_json = VALUES(advice_json),
         model = VALUES(model), source = VALUES(source), created_at = VALUES(created_at)`;
  await db.execute(sql, [userId, normLocale, dataFingerprint, payloadStr, model, source, ts]);
}

// Return today's AI Advisor generation count for a user
export async function getAdvisorDailyUsage(db, userId, usageDate) {
  const row = await db.queryOne(`
    SELECT count FROM ai_advisor_daily_usage
    WHERE user_id = ? AND usage_date = ?
  `, [userId, usageDate]);
  return row ? Number(row.count) || 0 : 0;
}

// Atomically increment and return today's AI Advisor generation count
export async function incrementAdvisorDailyUsage(db, userId, usageDate, nowIso) {
  const ts = nowIso || new Date().toISOString();
  const sql = db.dialect === 'sqlite'
    ? `INSERT INTO ai_advisor_daily_usage (user_id, usage_date, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(user_id, usage_date) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`
    : `INSERT INTO ai_advisor_daily_usage (user_id, usage_date, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON DUPLICATE KEY UPDATE count = count + 1, updated_at = VALUES(updated_at)`;
  await db.execute(sql, [userId, usageDate, ts]);
  return await getAdvisorDailyUsage(db, userId, usageDate);
}
