// @ts-check
/**
 * Shared HTTP, Cookie, Session, Password, Validation & Rate-Limit helpers for Senjuku API routes.
 * Zero-dependency Node.js (node:crypto + node:sqlite).
 */
import crypto from 'node:crypto';
import { toMariaDateTime } from './db.js';

export const SESSION_COOKIE = 'kk_session';
export const SESSION_TTL_DAYS = 30;
export const VERIFY_TTL_HOURS = 24;
export const VERIFY_EMAIL_MAX_PER_24H = 2;
export const VERIFY_EMAIL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_FAILURE_WINDOW_MS = 5 * 60 * 1000;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
export const ALLOWED_AVATARS = ['🌸', '🦊', '🐱', '🐼', '🗻', '⛩️', '🎎', '🍙', '🍡', '🥷', '🏯', '🎌'];
export const ALLOWED_TIERS = ['free', 'pro'];
// Precomputed dummy scrypt hash used for constant-time login timing mitigation when user does not exist
export const DUMMY_PASSWORD_HASH = hashPassword('senjuku-dummy-timing-guard');

/**
 * @param {number} ms
 * @returns {string}
 */
export function formatWaitDuration(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
  if (totalMinutes < 60) return `${totalMinutes} menit`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} jam ${mins} menit` : `${hours} jam`;
}

/**
 * @param {any} db
 * @param {string} email
 * @param {number} [now]
 */
export async function checkVerificationEmailLimit(db, email, now = Date.now()) {
  const normEmail = String(email || '').trim().toLowerCase();
  const cutoff = now - VERIFY_EMAIL_WINDOW_MS;
  await db.execute('DELETE FROM verification_email_logs WHERE sent_at <= ?', [cutoff]);
  const rows = await db.queryAll(`
    SELECT sent_at FROM verification_email_logs
    WHERE email = ? AND sent_at > ?
    ORDER BY sent_at ASC
  `, [normEmail, cutoff]);

  if (rows.length >= VERIFY_EMAIL_MAX_PER_24H) {
    const retryAfterMs = Math.max(1000, (Number(rows[0].sent_at) + VERIFY_EMAIL_WINDOW_MS) - now);
    return { allowed: false, count: rows.length, retryAfterMs };
  }
  return { allowed: true, count: rows.length, retryAfterMs: 0 };
}

/**
 * @param {any} db
 * @param {string} email
 * @param {number} [now]
 */
export async function recordVerificationEmailSent(db, email, now = Date.now()) {
  const normEmail = String(email || '').trim().toLowerCase();
  await db.execute('INSERT INTO verification_email_logs (email, sent_at) VALUES (?, ?)', [normEmail, now]);
}

/**
 * @param {any} db
 * @param {string} accountKey
 * @param {number} [now]
 */
export async function getLoginLockout(db, accountKey, now = Date.now()) {
  const row = await db.queryOne('SELECT locked_until FROM login_lockouts WHERE account_key = ?', [accountKey]);
  if (!row) return null;
  const lockedUntil = Number(row.locked_until);
  if (lockedUntil <= now) {
    await db.execute('DELETE FROM login_lockouts WHERE account_key = ?', [accountKey]);
    return null;
  }
  return { lockedUntil, retryAfterMs: lockedUntil - now };
}

/**
 * @param {any} db
 * @param {string} accountKey
 * @param {number} [now]
 */
export async function recordLoginFailure(db, accountKey, now = Date.now()) {
  const cutoff = now - LOGIN_FAILURE_WINDOW_MS;
  await db.execute('DELETE FROM login_failures WHERE account_key = ? AND failed_at <= ?', [accountKey, cutoff]);
  await db.execute('INSERT INTO login_failures (account_key, failed_at) VALUES (?, ?)', [accountKey, now]);

  const countRow = await db.queryOne(
    'SELECT COUNT(*) AS cnt FROM login_failures WHERE account_key = ? AND failed_at > ?',
    [accountKey, cutoff]
  );
  const count = Number(countRow?.cnt || 0);

  if (count >= LOGIN_MAX_FAILURES) {
    const lockedUntil = now + LOGIN_LOCKOUT_MS;
    const lockSql = db.dialect === 'sqlite'
      ? `INSERT INTO login_lockouts (account_key, locked_until) VALUES (?, ?) ON CONFLICT(account_key) DO UPDATE SET locked_until = excluded.locked_until`
      : `INSERT INTO login_lockouts (account_key, locked_until) VALUES (?, ?) ON DUPLICATE KEY UPDATE locked_until = VALUES(locked_until)`;
    await db.execute(lockSql, [accountKey, lockedUntil]);
    await db.execute('DELETE FROM login_failures WHERE account_key = ?', [accountKey]);
    return { locked: true, attempts: count, remainingAttempts: 0, retryAfterMs: LOGIN_LOCKOUT_MS };
  }

  return { locked: false, attempts: count, remainingAttempts: LOGIN_MAX_FAILURES - count, retryAfterMs: 0 };
}

/**
 * @param {any} db
 * @param {string} accountKey
 */
export async function clearLoginFailures(db, accountKey) {
  await db.execute('DELETE FROM login_failures WHERE account_key = ?', [accountKey]);
  await db.execute('DELETE FROM login_lockouts WHERE account_key = ?', [accountKey]);
}

/** @type {Map<string, number[]>} */
const rateBuckets = new Map();

/**
 * Simple sliding-window rate limiter per IP + bucket.
 * @param {string} ip
 * @param {string} bucket
 * @param {number} [maxRequests]
 * @param {number} [windowMs]
 * @returns {boolean}
 */
export function checkRateLimit(ip, bucket, maxRequests = 15, windowMs = 15 * 60 * 1000) {
  const key = `${bucket}:${ip || 'local'}`;
  const now = Date.now();
  const timestamps = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (timestamps.length >= maxRequests) {
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(key, timestamps);
  return true;
}

/**
 * @param {string} password
 * @returns {string}
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * @param {string} password
 * @param {string} storedHash
 * @returns {boolean}
 */
export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

/**
 * @param {number} [bytes]
 * @returns {string}
 */
export function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * @param {any} req
 * @returns {Record<string, string>}
 */
export function parseCookies(req) {
  const header = req.headers.cookie || '';
  /** @type {Record<string, string>} */
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    cookies[k] = v;
  }
  return cookies;
}

/**
 * @param {string} token
 * @param {number} maxAgeSeconds
 * @returns {string}
 */
export function buildSessionCookie(token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * @param {any} res
 * @param {number} status
 * @param {any} data
 * @param {Record<string, string>} [extraHeaders]
 */
export function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

/**
 * @param {any} req
 * @param {number} [maxBytes]
 * @returns {Promise<any>}
 */
export function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (/** @type {Buffer} */ chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        const err = /** @type {Error & { statusCode?: number }} */ (new Error('Payload terlalu besar'));
        err.statusCode = 413;
        reject(err);
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = /** @type {Error & { statusCode?: number }} */ (new Error('Format JSON tidak valid'));
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {any} req
 * @param {any} db
 */
export async function getAuthenticatedUser(req, db) {
  const cookies = parseCookies(req);
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const sessionToken = cookies[SESSION_COOKIE] || bearerToken;
  if (!sessionToken) return null;

  const row = await db.queryOne(`
    SELECT u.id, u.email, u.nickname, u.role, u.membership_tier, u.avatar_emoji, u.bio, u.is_verified, u.is_active, u.must_change_password, u.created_at, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.session_token = ?
  `, [sessionToken]);

  if (!row) return null;
  if (Number(row.is_active) === 0) {
    await db.execute('DELETE FROM sessions WHERE session_token = ?', [sessionToken]);
    return null;
  }
  const expiresMs = new Date(String(row.expires_at).replace(' ', 'T') + (String(row.expires_at).endsWith('Z') ? '' : 'Z')).getTime();
  if (expiresMs <= Date.now()) {
    await db.execute('DELETE FROM sessions WHERE session_token = ?', [sessionToken]);
    return null;
  }

  return {
    sessionToken,
    user: {
      id: row.id,
      email: row.email,
      nickname: row.nickname,
      role: row.role,
      membershipTier: row.membership_tier,
      avatarEmoji: row.avatar_emoji || '🌸',
      bio: row.bio || '',
      isVerified: Boolean(row.is_verified),
      mustChangePassword: Boolean(row.must_change_password),
      createdAt: row.created_at
    }
  };
}

/**
 * @param {any} db
 * @param {string} userId
 */
export async function createSession(db, userId) {
  const token = generateToken(32);
  const expiresAt = toMariaDateTime(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.execute(`
    INSERT INTO sessions (session_token, user_id, expires_at)
    VALUES (?, ?, ?)
  `, [token, userId, expiresAt]);
  return { token, expiresAt, maxAgeSeconds: SESSION_TTL_DAYS * 24 * 60 * 60 };
}

/**
 * @param {any} req
 * @returns {string}
 */
export function getBaseUrl(req) {
  if (process.env.BASE_URL) {
    return process.env.BASE_URL.replace(/\/+$/, '');
  }
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

/**
 * @param {any} email
 * @returns {boolean}
 */
export function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

/**
 * @param {any} nickname
 * @returns {boolean}
 */
export function isValidNickname(nickname) {
  return typeof nickname === 'string' && /^[a-zA-Z0-9_\-\u3040-\u30ff\u4e00-\u9faf ]{2,24}$/.test(nickname.trim());
}
