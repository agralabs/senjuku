// @ts-check
// Senjuku Nihongo — Modular API Router Facade (Zero-Dependency Node.js)
// Delegates to domain route modules while preserving exact public exports:
//   hashPassword, verifyPassword, handleApiRequest

import { getDb } from './db.js';
import { hashPassword, verifyPassword, sendJson } from './http-utils.js';
import { handleAuthRoutes } from './routes/auth-routes.js';
import { handleProfileProgressRoutes } from './routes/profile-progress-routes.js';
import { handleAdminRoutes } from './routes/admin-routes.js';
import { handleActivityAdvisorRoutes } from './routes/activity-advisor-routes.js';

export { hashPassword, verifyPassword };

/**
 * Main /api/* request dispatcher.
 * @param {any} req
 * @param {any} res
 * @param {URL} parsedUrl
 * @param {any} [customDb]
 * @param {any} [deps]
 * @returns {Promise<boolean>}
 */
export async function handleApiRequest(req, res, parsedUrl, customDb = null, deps = {}) {
  const pathname = parsedUrl.pathname;
  if (!pathname.startsWith('/api/')) return false;

  const db = customDb || await getDb();
  const method = req.method.toUpperCase();
  const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local';
  const ctx = { req, res, parsedUrl, method, pathname, db, clientIp, deps };

  try {
    if (await handleAuthRoutes(ctx)) return true;
    if (await handleProfileProgressRoutes(ctx)) return true;
    if (await handleAdminRoutes(ctx)) return true;
    if (await handleActivityAdvisorRoutes(ctx)) return true;

    sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
    return true;
  } catch (err) {
    const statusCode = Number.isInteger(/** @type {any} */ (err)?.statusCode)
      ? /** @type {any} */ (err).statusCode
      : 500;
    if (statusCode >= 500) {
      console.error('[API Error]', method, pathname, err);
    }
    sendJson(res, statusCode, {
      error: (err instanceof Error ? err.message : String(err)) || 'Terjadi kesalahan pada server.'
    });
    return true;
  }
}
