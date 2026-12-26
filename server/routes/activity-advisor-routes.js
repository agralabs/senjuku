// @ts-check
/**
 * TTS, User Activity Log, and AI Study Advisor API routes.
 */
import { insertActivityLog } from '../db.js';
import { handleTtsRequest } from '../tts.js';
import {
  validateGeneratePayload,
  getAdvisorStatus,
  generateAdvisorReport
} from '../advisor.js';
import {
  checkRateLimit,
  sendJson,
  readJsonBody,
  getAuthenticatedUser
} from '../http-utils.js';

/**
 * Handle /api/tts*, /api/activity/log, and /api/advisor/* routes.
 * @param {{ req: any, res: any, parsedUrl: URL, method: string, pathname: string, db: any, deps: any }} ctx
 * @returns {Promise<boolean>}
 */
export async function handleActivityAdvisorRoutes({ req, res, parsedUrl, method, pathname, db, deps }) {
  // GET /api/tts/status & GET /api/tts
  if (method === 'GET' && (pathname === '/api/tts/status' || pathname === '/api/tts')) {
    const user = await getAuthenticatedUser(req, db);
    if (!user) {
      sendJson(res, 401, { error: 'Harap login untuk mengakses layanan audio.' });
      return true;
    }
    return await handleTtsRequest(req, res, parsedUrl);
  }

  // POST /api/activity/log
  if (method === 'POST' && pathname === '/api/activity/log') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Silakan login terlebih dahulu.' });
      return true;
    }
    if (!checkRateLimit(auth.user.id, 'activity_log', 60, 15 * 60 * 1000)) {
      sendJson(res, 429, { error: 'Terlalu banyak permintaan log aktivitas.' });
      return true;
    }

    const body = await readJsonBody(req, 32 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { error: 'Payload JSON harus berupa objek.' });
      return true;
    }
    const eventType = String(body.eventType || '').trim();
    if (eventType !== 'app_open' && eventType !== 'drill_complete') {
      sendJson(res, 400, { error: 'eventType harus "app_open" atau "drill_complete".' });
      return true;
    }

    const log = await insertActivityLog(db, {
      userId: auth.user.id,
      eventType,
      localHour: body.localHour,
      localDow: body.localDow,
      timezone: body.timezone,
      sessionType: body.sessionType,
      drillMode: body.drillMode,
      inputFormat: body.inputFormat,
      lessons: body.lessons,
      durationSec: body.durationSec,
      cardsReviewed: body.cardsReviewed,
      correctCount: body.correctCount,
      wrongCount: body.wrongCount,
      xpEarned: body.xpEarned
    });
    sendJson(res, 201, { ok: true, log });
    return true;
  }

  // GET /api/advisor/status
  if (method === 'GET' && pathname === '/api/advisor/status') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Silakan login untuk mengakses AI Advisor.' });
      return true;
    }
    const locale = parsedUrl.searchParams.get('locale') === 'en' ? 'en' : 'id';
    const status = await getAdvisorStatus(db, auth.user.id, locale);
    sendJson(res, 200, status);
    return true;
  }

  // POST /api/advisor/generate
  if (method === 'POST' && pathname === '/api/advisor/generate') {
    const auth = await getAuthenticatedUser(req, db);
    if (!auth) {
      sendJson(res, 401, { error: 'Silakan login untuk mengakses AI Advisor.' });
      return true;
    }
    const body = await readJsonBody(req, 16 * 1024);
    const validated = validateGeneratePayload(body);
    if (!validated.ok) {
      sendJson(res, 400, { error: validated.error });
      return true;
    }

    const result = await generateAdvisorReport(
      db,
      auth.user.id,
      { forceRefresh: validated.forceRefresh, locale: validated.locale },
      deps
    );
    sendJson(res, result.httpStatus, result.payload);
    return true;
  }

  return false;
}
