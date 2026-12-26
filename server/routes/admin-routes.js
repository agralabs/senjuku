// @ts-check
/**
 * Sensei (Teacher) & Admin RBAC API routes (/api/admin/*).
 * Strict multi-tenant isolation:
 *   - student / member: 403 Forbidden on all /api/admin/* endpoints
 *   - teacher: can view overview + ALL students (role IN ('student', 'member')), never admins/teachers,
 *              and cannot change roles or disable accounts
 *   - admin: can view and manage ALL users (admin, teacher, student, member)
 */
import {
  getAdminOverview,
  getAdminStudentsList,
  getStudentDetailForAdmin
} from '../db.js';
import { sendVerificationEmail } from '../mailer.js';
import {
  VERIFY_TTL_HOURS,
  VERIFY_EMAIL_MAX_PER_24H,
  formatWaitDuration,
  checkVerificationEmailLimit,
  recordVerificationEmailSent,
  generateToken,
  sendJson,
  readJsonBody,
  getAuthenticatedUser,
  getBaseUrl
} from '../http-utils.js';

const ALLOWED_MANAGEABLE_ROLES = new Set(['student', 'teacher', 'admin']);

/**
 * Guard helper that verifies authentication and role membership.
 * @param {any} req
 * @param {any} res
 * @param {any} db
 * @param {string[]} allowedRoles
 */
function requireRole(req, res, db, allowedRoles) {
  const auth = getAuthenticatedUser(req, db);
  if (!auth || !allowedRoles.includes(auth.user.role)) {
    sendJson(res, 403, { error: 'Akses ditolak. Fitur ini khusus untuk Admin / Guru.' });
    return null;
  }
  return auth;
}

/**
 * Handle /api/admin/* routes.
 * @param {{ req: any, res: any, parsedUrl: URL, method: string, pathname: string, db: any }} ctx
 * @returns {Promise<boolean>}
 */
export async function handleAdminRoutes({ req, res, parsedUrl, method, pathname, db }) {
  if (!pathname.startsWith('/api/admin/')) return false;

  // GET /api/admin/overview (Admin & Teacher)
  if (method === 'GET' && pathname === '/api/admin/overview') {
    const auth = requireRole(req, res, db, ['admin', 'teacher']);
    if (!auth) return true;
    const overview = getAdminOverview(db);
    sendJson(res, 200, { ok: true, overview });
    return true;
  }

  // GET /api/admin/students (Admin sees all users; Teacher sees students only)
  if (method === 'GET' && pathname === '/api/admin/students') {
    const auth = requireRole(req, res, db, ['admin', 'teacher']);
    if (!auth) return true;
    const search = parsedUrl.searchParams.get('search') || '';
    const limit = Math.min(100, Math.max(1, parseInt(parsedUrl.searchParams.get('limit') || '50', 10)));
    const offset = Math.max(0, parseInt(parsedUrl.searchParams.get('offset') || '0', 10));
    const studentsOnly = auth.user.role === 'teacher';
    const students = getAdminStudentsList(db, { search, limit, offset, studentsOnly });
    sendJson(res, 200, { ok: true, students, total: students.length });
    return true;
  }

  // GET /api/admin/students/:id/detail (Admin sees all; Teacher sees students only)
  if (method === 'GET' && pathname.startsWith('/api/admin/students/') && pathname.endsWith('/detail')) {
    const auth = requireRole(req, res, db, ['admin', 'teacher']);
    if (!auth) return true;
    const parts = pathname.split('/');
    const studentId = parts[parts.length - 2];
    const detail = getStudentDetailForAdmin(db, studentId, { studentsOnly: auth.user.role === 'teacher' });
    if (!detail) {
      sendJson(res, 404, { error: 'Siswa tidak ditemukan.' });
      return true;
    }
    if (detail.forbidden) {
      sendJson(res, 403, { error: 'Akses ditolak. Guru hanya dapat melihat detail akun murid.' });
      return true;
    }
    sendJson(res, 200, { ok: true, ...detail });
    return true;
  }

  // POST /api/admin/students/:id/action
  // - Teacher: may resend_verification / verify_manual on student accounts only
  // - Admin: may perform all actions including change_role & toggle_active (cannot self-demote/self-disable)
  if (method === 'POST' && pathname.startsWith('/api/admin/students/') && pathname.endsWith('/action')) {
    const auth = requireRole(req, res, db, ['admin', 'teacher']);
    if (!auth) return true;
    const parts = pathname.split('/');
    const studentId = parts[parts.length - 2];
    const body = await readJsonBody(req);
    const action = body.action;

    const student = db.prepare('SELECT id, email, nickname, role, is_verified, is_active FROM users WHERE id = ?').get(studentId);
    if (!student) {
      sendJson(res, 404, { error: 'Siswa tidak ditemukan.' });
      return true;
    }

    const isAdmin = auth.user.role === 'admin';
    const targetIsStudent = student.role === 'student' || student.role === 'member';

    if (!isAdmin && !targetIsStudent) {
      sendJson(res, 403, { error: 'Akses ditolak. Guru hanya dapat mengelola akun murid.' });
      return true;
    }

    if (action === 'resend_verification') {
      const emailLimit = checkVerificationEmailLimit(db, student.email);
      if (!emailLimit.allowed) {
        sendJson(res, 429, {
          error: `Batas pengiriman email verifikasi tercapai (maksimal ${VERIFY_EMAIL_MAX_PER_24H}× per 24 jam). Coba lagi dalam ${formatWaitDuration(emailLimit.retryAfterMs)}.`,
          retryAfterSeconds: Math.ceil(emailLimit.retryAfterMs / 1000)
        });
        return true;
      }
      const token = generateToken(32);
      const expiresAt = new Date(Date.now() + VERIFY_TTL_HOURS * 60 * 60 * 1000).toISOString();
      db.prepare('DELETE FROM verification_tokens WHERE user_id = ?').run(studentId);
      db.prepare('INSERT INTO verification_tokens (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, studentId, expiresAt);
      const verifyUrl = `${getBaseUrl(req)}/verify.html?token=${token}`;

      let sent = false;
      try {
        await sendVerificationEmail({ to: student.email, nickname: student.nickname, verifyUrl });
        sent = true;
      } catch (e) {
        console.warn('[Admin resend error]', e instanceof Error ? e.message : e);
      }
      recordVerificationEmailSent(db, student.email);
      sendJson(res, 200, { ok: true, sent, verifyUrl });
      return true;
    }

    if (action === 'verify_manual' || action === 'verify_now') {
      db.prepare("UPDATE users SET is_verified = 1, updated_at = datetime('now') WHERE id = ?").run(studentId);
      db.prepare('DELETE FROM verification_tokens WHERE user_id = ?').run(studentId);
      sendJson(res, 200, { ok: true, message: 'Akun siswa berhasil diaktivasi secara manual.' });
      return true;
    }

    if (action === 'toggle_active') {
      if (!isAdmin) {
        sendJson(res, 403, { error: 'Hanya Admin yang dapat menonaktifkan/mengaktifkan akun.' });
        return true;
      }
      if (studentId === auth.user.id) {
        sendJson(res, 400, { error: 'Anda tidak dapat menonaktifkan akun Anda sendiri.' });
        return true;
      }
      const newActive = student.is_active ? 0 : 1;
      db.prepare("UPDATE users SET is_active = ?, updated_at = datetime('now') WHERE id = ?").run(newActive, studentId);
      if (newActive === 0) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(studentId);
      }
      sendJson(res, 200, { ok: true, isActive: newActive });
      return true;
    }

    if (action === 'change_role') {
      if (!isAdmin) {
        sendJson(res, 403, { error: 'Hanya Admin yang dapat mengubah peran pengguna.' });
        return true;
      }
      if (studentId === auth.user.id) {
        sendJson(res, 400, { error: 'Anda tidak dapat mengubah peran akun Anda sendiri.' });
        return true;
      }
      const requestedRole = String(body.role || 'student').trim().toLowerCase();
      const newRole = ALLOWED_MANAGEABLE_ROLES.has(requestedRole) ? requestedRole : 'student';
      db.prepare("UPDATE users SET role = ?, updated_at = datetime('now') WHERE id = ?").run(newRole, studentId);
      sendJson(res, 200, { ok: true, role: newRole });
      return true;
    }

    sendJson(res, 400, { error: 'Aksi tidak dikenali.' });
    return true;
  }

  return false;
}
