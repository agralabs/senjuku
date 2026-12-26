// @ts-check
/**
 * Centralized API client for all /api/* requests in Senjuku Nihongo.
 * Handles credentials, JSON parsing, error normalization, and 401 notifications.
 */

/** @typedef {import('./types.js').ApiResult} ApiResult */

/** @type {Set<(status: number, path: string) => void>} */
const unauthorizedListeners = new Set();

/**
 * Register a callback invoked whenever an API request returns 401 Unauthorized.
 * @param {(status: number, path: string) => void} listener
 * @returns {() => void} unsubscribe function
 */
export function onApiUnauthorized(listener) {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

/**
 * Perform a JSON API request with `credentials: 'same-origin'`.
 * @param {string} path
 * @param {RequestInit & { body?: any, skipUnauthorizedHook?: boolean }} [options]
 * @returns {Promise<ApiResult>}
 */
export async function apiRequest(path, options = {}) {
  const { body, headers = {}, skipUnauthorizedHook = false, ...rest } = options;
  /** @type {Record<string, string>} */
  const reqHeaders = { ...(/** @type {Record<string, string>} */ (headers)) };
  /** @type {BodyInit | undefined} */
  let payload;

  if (body !== undefined && body !== null) {
    if (typeof body === 'string' || body instanceof FormData || body instanceof Blob) {
      payload = body;
    } else {
      reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
      payload = JSON.stringify(body);
    }
  }

  try {
    const res = await globalThis.fetch(path, {
      credentials: 'same-origin',
      ...rest,
      headers: reqHeaders,
      body: payload
    });

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json().catch(() => null)
      : await res.text().catch(() => null);

    if (res.status === 401 && !skipUnauthorizedHook) {
      for (const fn of unauthorizedListeners) {
        try {
          fn(res.status, path);
        } catch (err) {
          console.warn('[api] unauthorized listener error:', err);
        }
      }
    }

    if (!res.ok) {
      const errorMsg = (data && typeof data === 'object' && (data.error || data.message))
        ? String(data.error || data.message)
        : `HTTP ${res.status}`;
      return { ok: false, status: res.status, data, error: errorMsg };
    }

    return { ok: true, status: res.status, data };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 0, data: null, error: message };
  }
}

/**
 * @param {string} path
 * @param {RequestInit & { skipUnauthorizedHook?: boolean }} [options]
 * @returns {Promise<ApiResult>}
 */
export function apiGet(path, options = {}) {
  return apiRequest(path, { ...options, method: 'GET' });
}

/**
 * @param {string} path
 * @param {any} [body]
 * @param {RequestInit & { skipUnauthorizedHook?: boolean }} [options]
 * @returns {Promise<ApiResult>}
 */
export function apiPost(path, body, options = {}) {
  return apiRequest(path, { ...options, method: 'POST', body });
}

/**
 * @param {string} path
 * @param {any} [body]
 * @param {RequestInit & { skipUnauthorizedHook?: boolean }} [options]
 * @returns {Promise<ApiResult>}
 */
export function apiPut(path, body, options = {}) {
  return apiRequest(path, { ...options, method: 'PUT', body });
}

/**
 * Fire-and-forget POST helper (e.g., activity logging) that never throws.
 * @param {string} path
 * @param {any} body
 */
export function apiPostBeacon(path, body) {
  apiPost(path, body, { keepalive: true, skipUnauthorizedHook: true }).catch(() => {});
}
