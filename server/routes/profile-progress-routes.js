// @ts-check
/**
 * Profile, Progress Sync, Leaderboard & Achievement Notification API routes.
 */
import {
  getPublicLeaderboard,
  getUserPrivateProgress,
  syncUserProgress
} from '../db.js';
import { sendLessonClearEmail, sendGradeUnlockEmail } from '../mailer.js';
import {
  ALLOWED_AVATARS,
  ALLOWED_TIERS,
  sendJson,
  readJsonBody,
  getAuthenticatedUser,
  getBaseUrl,
  isValidNickname
} from '../http-utils.js';

/**
 * Handle /api/profile, /api/progress/*, /api/leaderboard, /api/achievements/notify.
 * @param {{ req: any, res: any, parsedUrl: URL, method: string, pathname: string, db: any }} ctx
 * @returns {Promise<boolean>}
 */
export async function handleProfileProgressRoutes({ req, res, parsedUrl, method, pathname, db }) {
  // PATCH /api/profile
  if (method === 'PATCH' && pathname === '/api/profile') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Silakan login terlebih dahulu.' });
      return true;
    }

    const body = await readJsonBody(req);
    let nickname = auth.user.nickname;
    let avatarEmoji = auth.user.avatarEmoji;
    let bio = auth.user.bio;
    let membershipTier = auth.user.membershipTier;

    if (body.nickname !== undefined) {
      const nextNick = String(body.nickname).trim();
      if (!isValidNickname(nextNick)) {
        sendJson(res, 400, { error: 'Nickname harus 2–24 karakter.' });
        return true;
      }
      const conflict = await db.queryOne('SELECT id FROM users WHERE nickname = ? AND id != ?', [nextNick, auth.user.id]);
      if (conflict) {
        sendJson(res, 409, { error: 'Nickname sudah dipakai pengguna lain.' });
        return true;
      }
      nickname = nextNick;
    }

    if (body.avatarEmoji !== undefined && ALLOWED_AVATARS.includes(body.avatarEmoji)) {
      avatarEmoji = body.avatarEmoji;
    }

    if (body.bio !== undefined) {
      bio = String(body.bio).trim().slice(0, 160);
    }

    if (body.membershipTier !== undefined && ALLOWED_TIERS.includes(body.membershipTier)) {
      membershipTier = body.membershipTier;
    }

    await db.execute(`
      UPDATE users
      SET nickname = ?, avatar_emoji = ?, bio = ?, membership_tier = ?, updated_at = NOW()
      WHERE id = ?
    `, [nickname, avatarEmoji, bio, membershipTier, auth.user.id]);

    sendJson(res, 200, {
      ok: true,
      user: { ...auth.user, nickname, avatarEmoji, bio, membershipTier }
    });
    return true;
  }

  // GET /api/progress/me
  if (method === 'GET' && pathname === '/api/progress/me') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Autentikasi diperlukan untuk melihat progres pribadi.' });
      return true;
    }
    const progress = await getUserPrivateProgress(db, auth.user.id);
    sendJson(res, 200, { ok: true, progress });
    return true;
  }

  // POST /api/progress/sync
  if (method === 'POST' && pathname === '/api/progress/sync') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Autentikasi diperlukan untuk sinkronisasi progres.' });
      return true;
    }

    const body = await readJsonBody(req);
    const mode = body.mode === 'merge' ? 'merge' : 'replace';
    const payload = body.progress || body;
    const synced = await syncUserProgress(db, auth.user.id, payload, mode);
    sendJson(res, 200, { ok: true, progress: synced });
    return true;
  }

  // GET /api/leaderboard
  if (method === 'GET' && pathname === '/api/leaderboard') {
    const auth = await getAuthenticatedUser(req, db);
    const period = parsedUrl.searchParams.get('period') === 'week' ? 'week' : 'all';
    const entries = await getPublicLeaderboard(db, period, auth ? auth.user.id : null, 50);
    sendJson(res, 200, { ok: true, period, entries });
    return true;
  }

  // POST /api/achievements/notify
  if (method === 'POST' && pathname === '/api/achievements/notify') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Autentikasi diperlukan.' });
      return true;
    }

    const body = await readJsonBody(req);
    const type = String(body.type || '');
    const appUrl = getBaseUrl(req);

    if (type === 'lesson_clear') {
      const lessonNum = parseInt(body.lessonNum, 10);
      if (!Number.isInteger(lessonNum) || lessonNum < 1 || lessonNum > 14) {
        sendJson(res, 400, { error: 'Nomor bab tidak valid.' });
        return true;
      }
      const eventKey = `lesson_clear_${lessonNum}`;
      const existing = await db.queryOne('SELECT 1 FROM achievement_emails WHERE user_id = ? AND event_key = ?', [auth.user.id, eventKey]);
      if (existing) {
        sendJson(res, 200, { ok: true, alreadySent: true, eventKey });
        return true;
      }
      await db.execute('INSERT INTO achievement_emails (user_id, event_key, sent_at) VALUES (?, ?, ?)', [auth.user.id, eventKey, Date.now()]);
      let emailSent = false;
      if (process.env.SKIP_SMTP !== '1') {
        try {
          await sendLessonClearEmail({ to: auth.user.email, nickname: auth.user.nickname, lessonNum, appUrl });
          emailSent = true;
        } catch (err) {
          console.warn('[Achievement Mailer] Lesson clear email error:', err instanceof Error ? err.message : err);
        }
      }
      sendJson(res, 200, { ok: true, emailSent, eventKey });
      return true;
    }

    if (type === 'block_unlock') {
      const blockNum = parseInt(body.blockNum, 10);
      const blockMeta = ({
        1: { clearedRange: 'Bab 1–5', unlockedRange: 'Bab 6–10', gradeTitle: 'Grade 1: Dasar (Bab 1–5)' },
        2: { clearedRange: 'Bab 6–10', unlockedRange: 'Bab 11–14', gradeTitle: 'Grade 2: Menengah (Bab 6–10)' },
        3: { clearedRange: 'Bab 11–14', unlockedRange: null, gradeTitle: 'Grade 3: Master (Bab 1–14)' }
      })[blockNum];

      if (!blockMeta) {
        sendJson(res, 400, { error: 'Nomor blok tidak valid.' });
        return true;
      }
      const eventKey = `block_unlock_${blockNum}`;
      const existing = await db.queryOne('SELECT 1 FROM achievement_emails WHERE user_id = ? AND event_key = ?', [auth.user.id, eventKey]);
      if (existing) {
        sendJson(res, 200, { ok: true, alreadySent: true, eventKey });
        return true;
      }
      await db.execute('INSERT INTO achievement_emails (user_id, event_key, sent_at) VALUES (?, ?, ?)', [auth.user.id, eventKey, Date.now()]);
      let emailSent = false;
      if (process.env.SKIP_SMTP !== '1') {
        try {
          await sendGradeUnlockEmail({
            to: auth.user.email,
            nickname: auth.user.nickname,
            blockNum,
            ...blockMeta,
            appUrl
          });
          emailSent = true;
        } catch (err) {
          console.warn('[Achievement Mailer] Grade unlock email error:', err instanceof Error ? err.message : err);
        }
      }
      sendJson(res, 200, { ok: true, emailSent, eventKey });
      return true;
    }

    sendJson(res, 400, { error: 'Tipe achievement tidak valid.' });
    return true;
  }

  return false;
}
