#!/usr/bin/env node
/**
 * One-time data migration script: SQLite (data/kirakira.db or data/senjuku.db) -> MariaDB.
 * Uses native node:sqlite to read the legacy SQLite file and server/db.js (mysql2) to write to MariaDB.
 *
 * Usage:
 *   DB_HOST=127.0.0.1 DB_USER=senjuku DB_PASSWORD=... DB_NAME=senjuku \
 *     node tools/migrate-sqlite-to-mariadb.mjs [path/to/sqlite.db]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { getDb, toMariaDateTime } from '../server/db.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load .env if present
const envPath = path.join(APP_ROOT, '.env');
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
}

const sqlitePath = path.resolve(
  process.argv[2] ||
    (fs.existsSync(path.join(APP_ROOT, 'data', 'senjuku.db'))
      ? path.join(APP_ROOT, 'data', 'senjuku.db')
      : path.join(APP_ROOT, 'data', 'kirakira.db'))
);

if (!fs.existsSync(sqlitePath)) {
  console.error(`❌ SQLite source file not found: ${sqlitePath}`);
  process.exit(1);
}

function safeDateTime(val) {
  if (!val) return toMariaDateTime(new Date());
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? toMariaDateTime(new Date()) : toMariaDateTime(d);
}

function readAllIfTableExists(sqlite, tableName) {
  const exists = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
  if (!exists) return [];
  return sqlite.prepare(`SELECT * FROM ${tableName}`).all() || [];
}

async function run() {
  if (!process.env.DATABASE_URL && !process.env.DB_HOST) {
    console.error('❌ MariaDB connection settings missing. Set DATABASE_URL or DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME in .env first.');
    process.exit(1);
  }
  process.env.DB_CLIENT = 'mariadb';
  process.env.DB_STRICT_MARIADB = '1';

  console.log(`📦 Reading SQLite database: ${sqlitePath}`);
  const sqlite = new DatabaseSync(sqlitePath, { open: true, readOnly: true });
  const maria = await getDb();
  if (maria.dialect !== 'mariadb') {
    throw new Error('Expected MariaDB target connection, but got ' + maria.dialect);
  }

  try {
    const users = readAllIfTableExists(sqlite, 'users');
    const progressRows = readAllIfTableExists(sqlite, 'user_progress');
    const srsRows = readAllIfTableExists(sqlite, 'user_srs_cards');
    const sessions = readAllIfTableExists(sqlite, 'sessions');
    const verifTokens = readAllIfTableExists(sqlite, 'verification_tokens');
    const achievements = readAllIfTableExists(sqlite, 'achievement_emails');
    const activityLogs = readAllIfTableExists(sqlite, 'user_activity_logs');
    const advisorCache = readAllIfTableExists(sqlite, 'ai_advisor_cache');
    const advisorUsage = readAllIfTableExists(sqlite, 'ai_advisor_daily_usage');

    await maria.transaction(async (tx) => {
      for (const u of users) {
        await tx.execute(`
          INSERT INTO users (id, email, nickname, password_hash, role, membership_tier, avatar_emoji, bio, is_verified, is_active, must_change_password, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            nickname = VALUES(nickname),
            password_hash = VALUES(password_hash),
            role = VALUES(role),
            membership_tier = VALUES(membership_tier),
            avatar_emoji = VALUES(avatar_emoji),
            bio = VALUES(bio),
            is_verified = VALUES(is_verified),
            is_active = VALUES(is_active),
            must_change_password = VALUES(must_change_password)
        `, [
          u.id, u.email, u.nickname, u.password_hash || null,
          u.role || 'student', u.membership_tier || 'free', u.avatar_emoji || '🌸',
          u.bio || '', Number(u.is_verified) ? 1 : 0, u.is_active === 0 ? 0 : 1,
          Number(u.must_change_password) ? 1 : 0, safeDateTime(u.created_at), safeDateTime(u.updated_at)
        ]);
      }

      for (const p of progressRows) {
        await tx.execute(`
          INSERT INTO user_progress (user_id, xp, level, streak_days, last_active_date, weekly_minutes, total_score, cleared_lessons_count, badges_json, history_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            xp = VALUES(xp), level = VALUES(level), streak_days = VALUES(streak_days),
            last_active_date = VALUES(last_active_date), weekly_minutes = VALUES(weekly_minutes),
            total_score = VALUES(total_score), cleared_lessons_count = VALUES(cleared_lessons_count),
            badges_json = VALUES(badges_json), history_json = VALUES(history_json)
        `, [
          p.user_id, Number(p.xp) || 0, Number(p.level) || 1, Number(p.streak_days) || 0,
          p.last_active_date || null, Number(p.weekly_minutes) || 0, Number(p.total_score) || 0,
          Number(p.cleared_lessons_count) || 0, p.badges_json || '[]', p.history_json || '{}',
          safeDateTime(p.updated_at)
        ]);
      }

      for (const c of srsRows) {
        await tx.execute(`
          INSERT INTO user_srs_cards (user_id, card_id, stage, streak, correct, wrong, coverage_credit, learning_views, score_multiplier, next_due, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            stage = VALUES(stage), streak = VALUES(streak), correct = VALUES(correct),
            wrong = VALUES(wrong), coverage_credit = VALUES(coverage_credit),
            learning_views = VALUES(learning_views), score_multiplier = VALUES(score_multiplier),
            next_due = VALUES(next_due)
        `, [
          c.user_id, c.card_id, Number(c.stage) || 0, Number(c.streak) || 0,
          Number(c.correct) || 0, Number(c.wrong) || 0,
          c.coverage_credit ?? null, Number(c.learning_views) || 0,
          Number(c.score_multiplier) || 1.0, c.next_due || null, safeDateTime(c.updated_at)
        ]);
      }

      for (const s of sessions) {
        const tok = s.session_token || s.token;
        if (!tok) continue;
        await tx.execute(`
          INSERT IGNORE INTO sessions (session_token, user_id, expires_at, created_at)
          VALUES (?, ?, ?, ?)
        `, [tok, s.user_id, safeDateTime(s.expires_at), safeDateTime(s.created_at)]);
      }

      for (const vt of verifTokens) {
        await tx.execute(`
          INSERT IGNORE INTO verification_tokens (token, user_id, expires_at, created_at)
          VALUES (?, ?, ?, ?)
        `, [vt.token, vt.user_id, safeDateTime(vt.expires_at), safeDateTime(vt.created_at)]);
      }

      for (const a of achievements) {
        await tx.execute(`
          INSERT IGNORE INTO achievement_emails (user_id, event_key, sent_at)
          VALUES (?, ?, ?)
        `, [a.user_id, a.event_key, Number(a.sent_at) || Date.now()]);
      }

      for (const l of activityLogs) {
        await tx.execute(`
          INSERT INTO user_activity_logs (
            user_id, event_type, occurred_at, local_hour, local_dow, timezone,
            session_type, drill_mode, input_format, lessons_json,
            duration_sec, cards_reviewed, correct_count, wrong_count, xp_earned
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          l.user_id, l.event_type, l.occurred_at, Number(l.local_hour) || 0,
          Number(l.local_dow) || 0, l.timezone || 'UTC', l.session_type || null,
          l.drill_mode || null, l.input_format || null, l.lessons_json || null,
          Number(l.duration_sec) || 0, Number(l.cards_reviewed) || 0,
          Number(l.correct_count) || 0, Number(l.wrong_count) || 0, Number(l.xp_earned) || 0
        ]);
      }

      for (const ac of advisorCache) {
        await tx.execute(`
          INSERT INTO ai_advisor_cache (user_id, locale, data_fingerprint, advice_json, model, source, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            data_fingerprint = VALUES(data_fingerprint), advice_json = VALUES(advice_json),
            model = VALUES(model), source = VALUES(source), created_at = VALUES(created_at)
        `, [ac.user_id, ac.locale || 'id', ac.data_fingerprint, ac.advice_json, ac.model, ac.source, ac.created_at]);
      }

      for (const au of advisorUsage) {
        await tx.execute(`
          INSERT INTO ai_advisor_daily_usage (user_id, usage_date, count, updated_at)
          VALUES (?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE count = VALUES(count), updated_at = VALUES(updated_at)
        `, [au.user_id, au.usage_date, Number(au.count) || 0, au.updated_at]);
      }
    });

    console.log('✅ SQLite -> MariaDB migration completed successfully:');
    console.log(`   users=${users.length}, progress=${progressRows.length}, srs_cards=${srsRows.length}, sessions=${sessions.length}, activity_logs=${activityLogs.length}`);
  } finally {
    sqlite.close();
    await maria.close();
  }
}

run().catch((err) => {
  console.error('❌ Migration failed:', err);
  process.exit(1);
});
