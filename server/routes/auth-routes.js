// @ts-check
/**
 * Authentication API routes:
 * register, verify, set-password, forgot-password, login, logout, me, change-password.
 */
import crypto from 'node:crypto';
import { getUserPrivateProgress, insertActivityLog, toMariaDateTime } from '../db.js';
import { sendVerificationEmail, sendPasswordResetEmail } from '../mailer.js';
import {
  VERIFY_TTL_HOURS,
  VERIFY_EMAIL_MAX_PER_24H,
  LOGIN_MAX_FAILURES,
  DUMMY_PASSWORD_HASH,
  formatWaitDuration,
  checkVerificationEmailLimit,
  recordVerificationEmailSent,
  getLoginLockout,
  recordLoginFailure,
  clearLoginFailures,
  checkRateLimit,
  hashPassword,
  verifyPassword,
  generateToken,
  buildSessionCookie,
  sendJson,
  readJsonBody,
  getAuthenticatedUser,
  createSession,
  getBaseUrl,
  isValidEmail,
  isValidNickname
} from '../http-utils.js';

/**
 * Handle /api/auth/* routes. Returns true if matched, false otherwise.
 * @param {{ req: any, res: any, parsedUrl: URL, method: string, pathname: string, db: any, clientIp: string }} ctx
 * @returns {Promise<boolean>}
 */
export async function handleAuthRoutes({ req, res, parsedUrl, method, pathname, db, clientIp }) {
  // 1. POST /api/auth/register
  if (method === 'POST' && pathname === '/api/auth/register') {
    if (!checkRateLimit(clientIp, 'register', 10, 15 * 60 * 1000)) {
      sendJson(res, 429, { error: 'Terlalu banyak percobaan pendaftaran. Coba lagi beberapa menit lagi.' });
      return true;
    }

    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const nickname = String(body.nickname || '').trim();

    if (!isValidEmail(email)) {
      sendJson(res, 400, { error: 'Alamat email tidak valid.' });
      return true;
    }
    if (!isValidNickname(nickname)) {
      sendJson(res, 400, { error: 'Nickname harus 2–24 karakter (huruf, angka, spasi, _, atau -).' });
      return true;
    }

    const existingEmail = await db.queryOne('SELECT id, is_verified FROM users WHERE email = ?', [email]);
    const existingNick = await db.queryOne('SELECT id, email, is_verified FROM users WHERE nickname = ?', [nickname]);

    if (existingEmail && existingEmail.is_verified) {
      sendJson(res, 409, { error: 'Email sudah terdaftar dan aktif. Silakan masuk (Login).' });
      return true;
    }
    if (existingNick && (!existingEmail || existingNick.id !== existingEmail.id)) {
      sendJson(res, 409, { error: 'Nickname sudah digunakan. Silakan pilih nickname lain.' });
      return true;
    }

    const emailLimit = await checkVerificationEmailLimit(db, email);
    if (!emailLimit.allowed) {
      sendJson(res, 429, {
        error: `Batas pengiriman email verifikasi tercapai (maksimal ${VERIFY_EMAIL_MAX_PER_24H}× per 24 jam). Cek inbox/spam Anda atau coba lagi dalam ${formatWaitDuration(emailLimit.retryAfterMs)}.`,
        retryAfterSeconds: Math.ceil(emailLimit.retryAfterMs / 1000)
      });
      return true;
    }

    let userId;
    if (existingEmail && !existingEmail.is_verified) {
      userId = existingEmail.id;
      await db.execute('UPDATE users SET nickname = ?, updated_at = NOW() WHERE id = ?', [nickname, userId]);
      await db.execute('DELETE FROM verification_tokens WHERE user_id = ?', [userId]);
    } else {
      userId = crypto.randomUUID();
      const countRow = await db.queryOne('SELECT COUNT(*) AS cnt FROM users');
      const userCount = Number(countRow?.cnt || 0);
      const role = userCount === 0 ? 'admin' : 'student';
      await db.execute(`
        INSERT INTO users (id, email, nickname, role, membership_tier, is_verified)
        VALUES (?, ?, ?, ?, 'free', 0)
      `, [userId, email, nickname, role]);
    }

    const token = generateToken(32);
    const expiresAt = toMariaDateTime(Date.now() + VERIFY_TTL_HOURS * 60 * 60 * 1000);
    await db.execute(`
      INSERT INTO verification_tokens (token, user_id, expires_at)
      VALUES (?, ?, ?)
    `, [token, userId, expiresAt]);

    const verifyUrl = `${getBaseUrl(req)}/verify.html?token=${token}`;

    let emailSent = false;
    let emailError = null;
    if (process.env.SKIP_SMTP !== '1') {
      try {
        await sendVerificationEmail({ to: email, nickname, verifyUrl });
        emailSent = true;
      } catch (err) {
        emailError = err instanceof Error ? err.message : String(err);
        console.error('[Mailer] Gagal mengirim email verifikasi:', emailError);
      }
    }

    await recordVerificationEmailSent(db, email);

    const isLocal = (req.headers.host || '').startsWith('localhost') || (req.headers.host || '').startsWith('127.0.0.1');
    sendJson(res, 201, {
      ok: true,
      emailSent,
      message: emailSent
        ? 'Link verifikasi telah dikirim ke email Anda. Buka tautan tersebut untuk membuat kata sandi.'
        : 'Akun pending dibuat, namun pengiriman SMTP sedang tidak terjangkau.',
      ...((!emailSent && isLocal) ? { devVerifyUrl: verifyUrl, smtpWarning: emailError } : {})
    });
    return true;
  }

  // 2. GET /api/auth/verify?token=...
  if (method === 'GET' && pathname === '/api/auth/verify') {
    const token = parsedUrl.searchParams.get('token') || '';
    if (!token) {
      sendJson(res, 400, { valid: false, error: 'Token verifikasi tidak ditemukan.' });
      return true;
    }

    const row = await db.queryOne(`
      SELECT vt.token, vt.expires_at, u.nickname, u.is_verified
      FROM verification_tokens vt
      JOIN users u ON u.id = vt.user_id
      WHERE vt.token = ?
    `, [token]);

    if (!row) {
      sendJson(res, 404, { valid: false, error: 'Tautan verifikasi tidak valid atau sudah digunakan.' });
      return true;
    }

    const expiresMs = new Date(String(row.expires_at).replace(' ', 'T') + (String(row.expires_at).endsWith('Z') ? '' : 'Z')).getTime();
    if (expiresMs <= Date.now()) {
      await db.execute('DELETE FROM verification_tokens WHERE token = ?', [token]);
      sendJson(res, 410, { valid: false, error: 'Tautan verifikasi sudah kedaluwarsa (lebih dari 24 jam). Silakan daftar ulang.' });
      return true;
    }

    sendJson(res, 200, { valid: true, nickname: row.nickname });
    return true;
  }

  // 3. POST /api/auth/set-password
  if (method === 'POST' && pathname === '/api/auth/set-password') {
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const password = String(body.password || '');

    if (!token) {
      sendJson(res, 400, { error: 'Token verifikasi wajib disertakan.' });
      return true;
    }
    if (password.length < 6 || password.length > 128) {
      sendJson(res, 400, { error: 'Kata sandi minimal 6 karakter.' });
      return true;
    }

    const row = await db.queryOne(`
      SELECT vt.token, vt.user_id, vt.expires_at, u.id, u.email, u.nickname, u.role, u.membership_tier, u.avatar_emoji, u.bio
      FROM verification_tokens vt
      JOIN users u ON u.id = vt.user_id
      WHERE vt.token = ?
    `, [token]);

    if (!row) {
      sendJson(res, 404, { error: 'Token verifikasi tidak valid atau sudah dipakai.' });
      return true;
    }
    const expiresMs = new Date(String(row.expires_at).replace(' ', 'T') + (String(row.expires_at).endsWith('Z') ? '' : 'Z')).getTime();
    if (expiresMs <= Date.now()) {
      await db.execute('DELETE FROM verification_tokens WHERE token = ?', [token]);
      sendJson(res, 410, { error: 'Token verifikasi sudah kedaluwarsa.' });
      return true;
    }

    const passwordHash = hashPassword(password);
    await db.transaction(async (tx) => {
      await tx.execute(`
        UPDATE users
        SET password_hash = ?, is_verified = 1, must_change_password = 0, updated_at = NOW()
        WHERE id = ?
      `, [passwordHash, row.user_id]);

      await tx.execute(`
        INSERT IGNORE INTO user_progress (user_id, xp, level, streak_days, badges_json, history_json, weekly_minutes)
        VALUES (?, 0, 1, 0, '[]', '{}', 0)
      `, [row.user_id]);

      await tx.execute('DELETE FROM verification_tokens WHERE user_id = ?', [row.user_id]);
    });

    await clearLoginFailures(db, `user:${row.user_id}`);
    const session = await createSession(db, row.user_id);
    sendJson(
      res,
      200,
      {
        ok: true,
        message: 'Akun berhasil diaktifkan!',
        user: {
          id: row.id,
          email: row.email,
          nickname: row.nickname,
          role: row.role,
          membershipTier: row.membership_tier,
          avatarEmoji: row.avatar_emoji || '🌸',
          bio: row.bio || ''
        }
      },
      { 'Set-Cookie': buildSessionCookie(session.token, session.maxAgeSeconds) }
    );
    return true;
  }

  // 4. POST /api/auth/forgot-password
  if (method === 'POST' && pathname === '/api/auth/forgot-password') {
    const body = await readJsonBody(req);
    const identifier = String(body.identifier || body.email || '').trim();

    if (!identifier) {
      sendJson(res, 400, { error: 'Masukkan alamat email atau nickname akun Anda.' });
      return true;
    }

    const user = await db.queryOne(`
      SELECT id, email, nickname, is_verified, is_active
      FROM users
      WHERE email = ? OR nickname = ?
    `, [identifier.toLowerCase(), identifier]);

    if (!user || !user.is_verified) {
      sendJson(res, 200, {
        ok: true,
        message: 'Jika akun tersebut terdaftar dan aktif, tautan reset kata sandi telah dikirim ke email Anda.'
      });
      return true;
    }

    const emailLimit = await checkVerificationEmailLimit(db, user.email);
    if (!emailLimit.allowed) {
      sendJson(res, 429, {
        error: `Batas pengiriman email verifikasi/reset tercapai (maksimal ${VERIFY_EMAIL_MAX_PER_24H}× per 24 jam). Coba lagi dalam ${formatWaitDuration(emailLimit.retryAfterMs)}.`,
        retryAfterSeconds: Math.ceil(emailLimit.retryAfterMs / 1000)
      });
      return true;
    }

    const token = generateToken(32);
    const expiresAt = toMariaDateTime(Date.now() + VERIFY_TTL_HOURS * 60 * 60 * 1000);
    await db.execute('DELETE FROM verification_tokens WHERE user_id = ?', [user.id]);
    await db.execute('INSERT INTO verification_tokens (token, user_id, expires_at) VALUES (?, ?, ?)', [token, user.id, expiresAt]);

    const resetUrl = `${getBaseUrl(req)}/verify.html?token=${token}&mode=reset`;
    let emailSent = false;
    if (process.env.SKIP_SMTP !== '1') {
      try {
        await sendPasswordResetEmail({ to: user.email, nickname: user.nickname, resetUrl });
        emailSent = true;
      } catch (err) {
        console.error('[Mailer] Gagal mengirim email reset password:', err instanceof Error ? err.message : err);
      }
    }
    await recordVerificationEmailSent(db, user.email);

    const isLocal = (req.headers.host || '').startsWith('localhost') || (req.headers.host || '').startsWith('127.0.0.1');
    sendJson(res, 200, {
      ok: true,
      emailSent,
      message: 'Tautan reset kata sandi telah dikirim ke email Anda. Buka tautan tersebut untuk membuat kata sandi baru.',
      ...((!emailSent && isLocal) ? { devResetUrl: resetUrl } : {})
    });
    return true;
  }

  // 5. POST /api/auth/login
  if (method === 'POST' && pathname === '/api/auth/login') {
    // Per-IP sliding-window brute-force / credential-stuffing protection (20 req / 15 min per IP)
    if (!checkRateLimit(clientIp, 'login', 20, 15 * 60 * 1000)) {
      const retryAfterSeconds = 15 * 60;
      sendJson(
        res,
        429,
        {
          error: 'Terlalu banyak percobaan login dari jaringan Anda. Coba lagi dalam 15 menit.',
          retryAfterSeconds
        },
        { 'Retry-After': String(retryAfterSeconds) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const identifier = String(body.identifier || body.email || body.nickname || '').trim();
    const password = String(body.password || '');

    if (!identifier || !password) {
      sendJson(res, 400, { error: 'Masukkan email/nickname dan kata sandi.' });
      return true;
    }

    const user = await db.queryOne(`
      SELECT id, email, nickname, password_hash, role, membership_tier, avatar_emoji, bio, is_verified, is_active, must_change_password, created_at
      FROM users
      WHERE email = ? OR nickname = ?
    `, [identifier.toLowerCase(), identifier]);

    const accountKey = user ? `user:${user.id}` : `ident:${identifier.toLowerCase()}`;
    const activeLock = await getLoginLockout(db, accountKey);
    if (activeLock) {
      const retryAfterSeconds = Math.ceil(activeLock.retryAfterMs / 1000);
      sendJson(
        res,
        429,
        {
          error: `Akun dikunci sementara karena terlalu banyak kata sandi salah. Silakan coba lagi dalam ${formatWaitDuration(activeLock.retryAfterMs)}.`,
          retryAfterSeconds
        },
        { 'Retry-After': String(retryAfterSeconds) }
      );
      return true;
    }

    const passwordMatches = user && user.password_hash
      ? verifyPassword(password, user.password_hash)
      : (verifyPassword(password, DUMMY_PASSWORD_HASH), false);

    if (!user || !user.is_verified || Number(user.is_active) === 0 || !passwordMatches) {
      const failInfo = await recordLoginFailure(db, accountKey);
      if (failInfo.locked) {
        const retryAfterSeconds = Math.ceil(failInfo.retryAfterMs / 1000);
        sendJson(
          res,
          429,
          {
            error: `Kata sandi salah ${LOGIN_MAX_FAILURES}× dalam 5 menit. Silakan coba lagi setelah 15 menit.`,
            retryAfterSeconds
          },
          { 'Retry-After': String(retryAfterSeconds) }
        );
        return true;
      }
      sendJson(res, 401, {
        error: `Email/nickname atau kata sandi salah, atau akun belum diverifikasi. (Sisa percobaan: ${failInfo.remainingAttempts}× sebelum dikunci 15 menit)`
      });
      return true;
    }

    await clearLoginFailures(db, accountKey);
    const session = await createSession(db, user.id);
    try {
      await insertActivityLog(db, {
        userId: user.id,
        eventType: 'login',
        localHour: body.localHour,
        localDow: body.localDow,
        timezone: body.timezone
      });
    } catch (logErr) {
      console.warn('[Activity Log login warning]', logErr instanceof Error ? logErr.message : logErr);
    }
    const progress = await getUserPrivateProgress(db, user.id);

    sendJson(
      res,
      200,
      {
        ok: true,
        user: {
          id: user.id,
          email: user.email,
          nickname: user.nickname,
          role: user.role,
          membershipTier: user.membership_tier,
          avatarEmoji: user.avatar_emoji || '🌸',
          bio: user.bio || '',
          mustChangePassword: Boolean(user.must_change_password),
          createdAt: user.created_at
        },
        progress
      },
      { 'Set-Cookie': buildSessionCookie(session.token, session.maxAgeSeconds) }
    );
    return true;
  }

  // 6. POST /api/auth/logout
  if (method === 'POST' && pathname === '/api/auth/logout') {
    const auth = await getAuthenticatedUser(req, db);
    if (auth) {
      await db.execute('DELETE FROM sessions WHERE session_token = ?', [auth.sessionToken]);
    }
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildSessionCookie('', 0) });
    return true;
  }

  // 7. GET /api/auth/me
  if (method === 'GET' && pathname === '/api/auth/me') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 200, { authenticated: false, user: null });
      return true;
    }
    sendJson(res, 200, { authenticated: true, user: auth.user });
    return true;
  }

  // 8. POST /api/auth/change-password
  if (method === 'POST' && pathname === '/api/auth/change-password') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Silakan login terlebih dahulu.' });
      return true;
    }

    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    if (!currentPassword || !newPassword) {
      sendJson(res, 400, { error: 'Masukkan kata sandi saat ini dan kata sandi baru.' });
      return true;
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      sendJson(res, 400, { error: 'Kata sandi baru minimal 6 karakter.' });
      return true;
    }
    if (currentPassword === newPassword) {
      sendJson(res, 400, { error: 'Kata sandi baru harus berbeda dari kata sandi saat ini.' });
      return true;
    }

    const row = await db.queryOne('SELECT password_hash FROM users WHERE id = ?', [auth.user.id]);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      sendJson(res, 401, { error: 'Kata sandi saat ini tidak cocok.' });
      return true;
    }

    const newHash = hashPassword(newPassword);
    await db.execute(`
      UPDATE users
      SET password_hash = ?, must_change_password = 0, updated_at = NOW()
      WHERE id = ?
    `, [newHash, auth.user.id]);

    await clearLoginFailures(db, `user:${auth.user.id}`);
    sendJson(res, 200, { ok: true, message: 'Kata sandi berhasil diperbarui.' });
    return true;
  }

  return false;
}
