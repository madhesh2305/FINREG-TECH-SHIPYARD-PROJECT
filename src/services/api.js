const RAW_ENV_API_URL = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_API_URL : '';
const IS_PROD_BUILD = Boolean(typeof import.meta !== 'undefined' && import.meta.env?.PROD);
export const BASE_URL =
  (RAW_ENV_API_URL && String(RAW_ENV_API_URL).trim()) ||
  (IS_PROD_BUILD ? '/api/v1' : 'http://localhost:8000/api/v1');

// In-flight request deduplication map for concurrent GET requests
const inFlightGetRequests = new Map();

// Short-lived cache (1.5s TTL) for frequent polling endpoints
const fastGetCache = new Map();
const CACHEABLE_GET_PREFIXES = ['/projects', '/advisors', '/admin/users', '/admin/roles'];

export const clearApiCache = () => {
  fastGetCache.clear();
  inFlightGetRequests.clear();
};

let authTerminationDispatched = false;

export const resetAuthTerminationState = () => {
  authTerminationDispatched = false;
};

// Token Management Helpers (supports standard authToken and fallback JWT keys)
export const getToken = () => {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem('authToken') || localStorage.getItem('token') || localStorage.getItem('access_token');
};
export const setToken = (token) => {
  authTerminationDispatched = false;
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem('auth_session_notice');
    } catch {}
  }
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem('authToken', token);
  localStorage.setItem('token', token);
};
export const clearToken = () => {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('authToken');
    localStorage.removeItem('token');
    localStorage.removeItem('access_token');
  }
  clearApiCache();
};

async function parseErrorResponse(response) {
  let errorMessage = `HTTP Error ${response.status}`;
  let errorCode = null;
  let errorDetail = null;
  try {
    const errorData = await response.json();
    errorDetail = errorData?.detail ?? errorData;
    if (typeof errorData?.code === 'string') {
      errorCode = errorData.code;
    } else if (typeof errorData?.error_code === 'string') {
      errorCode = errorData.error_code;
    }
    if (Array.isArray(errorData?.detail)) {
      errorMessage = errorData.detail.map((d) => d.msg || JSON.stringify(d)).join(', ');
    } else if (errorData?.detail && typeof errorData.detail === 'object') {
      errorCode = errorCode || errorData.detail.code || errorData.detail.error_code || null;
      errorMessage = errorData.detail.message || errorData.detail.msg || JSON.stringify(errorData.detail);
    } else {
      errorMessage = errorData?.detail || errorData?.message || errorMessage;
    }
  } catch {
    // Fallback to HTTP status message when response body is not JSON
  }
  return { errorMessage, errorCode, errorDetail };
}

/**
 * Strictly separates global session expiration / account deactivation from
 * project-level or resource-level HTTP 403 denials (S-1 & S-2).
 */
export function determineAuthTermination({
  status,
  errorMessage = '',
  errorCode = null,
  endpoint = '',
} = {}) {
  const cleanEndpoint = String(endpoint || '').split('?')[0].trim().toLowerCase();
  // Failed credential submissions must display form errors rather than firing session-expired logout events
  if (cleanEndpoint === '/auth/login' || cleanEndpoint === '/auth/register' || cleanEndpoint === '/auth/logout') {
    return { shouldTerminate: false, reason: null, notice: null };
  }

  const errLower = String(errorMessage || '').toLowerCase();
  const codeUpper = String(errorCode || '').toUpperCase();

  if (status === 401) {
    const wasRevoked = /\b(revoked|credentials change)\b/.test(errLower);
    return {
      shouldTerminate: true,
      reason: 'SESSION_EXPIRED',
      notice: wasRevoked
        ? 'Your authentication session was revoked or expired. Please sign in again.'
        : 'Your session has expired. Please sign in again.',
    };
  }

  if (status === 403) {
    const isExplicitAccountCode = [
      'ACCOUNT_DEACTIVATED',
      'USER_INACTIVE',
      'USER_DEACTIVATED',
      'SESSION_EXPIRED',
      'TOKEN_REVOKED',
    ].includes(codeUpper);
    const mentionsAccount = /\b(user|account)\b/.test(errLower);
    const mentionsDeactivation = /\b(deactivated|inactive|suspended)\b/.test(errLower);
    const mentionsTokenOrSession =
      /\b(token|jwt|session)\b/.test(errLower) && /\b(expired|revoked|invalid)\b/.test(errLower);
    const isProjectOrResourceScope =
      /\b(project|membership|member|attachment|document|advice|advisor|requirement|corpus)\b/.test(errLower);

    if (
      isExplicitAccountCode ||
      (mentionsAccount && mentionsDeactivation) ||
      (mentionsTokenOrSession && !isProjectOrResourceScope)
    ) {
      return {
        shouldTerminate: true,
        reason: mentionsTokenOrSession ? 'SESSION_EXPIRED' : 'ACCOUNT_DEACTIVATED',
        notice: mentionsTokenOrSession
          ? 'Your session has expired or been revoked. Please sign in again.'
          : 'Your account has been deactivated by an administrator.',
      };
    }
  }

  return { shouldTerminate: false, reason: null, notice: null };
}

function handleAuthFailureIfNeeded(status, errorMessage, errorCode = null, endpoint = '') {
  const termination = determineAuthTermination({
    status,
    errorMessage,
    errorCode,
    endpoint,
  });

  if (!termination.shouldTerminate) {
    return;
  }

  clearToken();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('currentUser');
      localStorage.removeItem('finreg_current_user');
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('auth_session_notice', termination.notice);
    }
  } catch {}

  if (!authTerminationDispatched) {
    authTerminationDispatched = true;
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('auth:unauthorized', {
          detail: {
            message: termination.notice,
            reason: termination.reason,
            status,
          },
        })
      );
    }
  }
}

export function createApiError({ message, status = null, code = null, detail = null, isNetworkError = false, isTimeoutError = false }) {
  const err = new Error(message || (isNetworkError ? 'Unable to connect to the server.' : `HTTP Error ${status || 500}`));
  if (status !== null && status !== undefined) err.status = status;
  if (code) err.code = code;
  if (detail !== null && detail !== undefined) err.detail = detail;
  if (isNetworkError) err.isNetworkError = true;
  if (isTimeoutError) err.isTimeoutError = true;
  return err;
}

/**
 * Classifies backend HTTP / gateway / transport errors cleanly by domain and HTTP status (S-3 & S-4).
 * Never surfaces AI/RAG copy on non-RAG failures, distinguishes HTTP server failures from transport failures,
 * and never leaks internal tracebacks or secrets.
 */
export function classifyApiError(err, optionsOrContext = 'request') {
  const opts =
    typeof optionsOrContext === 'string'
      ? { context: optionsOrContext, domain: 'general' }
      : (optionsOrContext || {});
  const fallbackContext = opts.context || 'request';
  const isRagDomain = opts.domain === 'rag';

  const status = typeof err?.status === 'number' ? err.status : null;
  const code = String(err?.code || '').toUpperCase();
  const rawMsg = String(err?.message || '');
  const msgUpper = rawMsg.toUpperCase();
  const msgLower = rawMsg.toLowerCase();

  const isTimeout = Boolean(err?.isTimeoutError || (status === null && err?.name === 'AbortError'));
  const isBackendUnreachable = code === 'BACKEND_UNREACHABLE';
  const isTransportNetwork = Boolean(
    isBackendUnreachable ||
    (status === null &&
      !isTimeout &&
      (err?.isNetworkError ||
        /failed to fetch|networkerror|network request failed|econnrefused|load failed|err_connection/i.test(rawMsg)))
  );

  if (status === 401 || code === 'AUTH_REQUIRED') {
    return {
      category: 'AUTH_REQUIRED',
      status: 401,
      title: 'Authentication Required',
      message: 'Your session has expired or you are not signed in. Please sign in and retry.',
      retryable: false,
      requiresAuth: true,
      requiresRefresh: false,
    };
  }

  if (status === 403) {
    const isProjectRevoked =
      (/\b(project|membership|member)\b/.test(msgLower) &&
        /\b(revoked|not an active member|inactive|disabled|archived|denied)\b/.test(msgLower)) ||
      code === 'INVALID_PROJECT_ADVISOR';
    if (isProjectRevoked) {
      return {
        category: 'PROJECT_ACCESS_REVOKED',
        status: 403,
        title: 'Project Access Denied',
        message: 'Your access to this project was revoked or is not active. Select another authorized project or contact the project owner.',
        retryable: false,
        requiresAuth: false,
        requiresRefresh: true,
      };
    }
    return {
      category: 'ACCESS_DENIED',
      status: 403,
      title: 'Access Denied',
      message: 'You do not have permission to perform this action or view this resource.',
      retryable: false,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (status === 404) {
    return {
      category: 'NOT_FOUND',
      status: 404,
      title: 'Resource Not Found',
      message: 'The requested document, project, or record could not be found.',
      retryable: false,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (status === 409) {
    return {
      category: 'AUTHZ_CONFLICT',
      status: 409,
      title: 'Authorization State Changed',
      message: 'Project authorization or resource state changed while processing your request. Refresh project data and try again.',
      retryable: true,
      requiresAuth: false,
      requiresRefresh: true,
    };
  }

  if (status === 422) {
    const isDocLimit =
      code === 'AUTHORIZED_DOC_LIMIT_EXCEEDED' ||
      msgUpper.includes('AUTHORIZED_DOC_LIMIT_EXCEEDED');
    if (isDocLimit) {
      return {
        category: 'DOC_LIMIT_EXCEEDED',
        status: 422,
        title: 'Authorized Document Scope Exceeded',
        message: 'The number of authorized documents exceeds the supported RAG scope limit. Narrow your project selection and retry.',
        retryable: false,
        requiresAuth: false,
        requiresRefresh: false,
      };
    }
    if (code === 'PROJECT_REQUIRED' || code === 'ADVISOR_SELECTION_REQUIRED' || code === 'DISTINCT_ADVISORS_REQUIRED') {
      return {
        category: 'VALIDATION_ERROR',
        status: 422,
        title: 'Selection Required',
        message: rawMsg,
        retryable: false,
        requiresAuth: false,
        requiresRefresh: false,
      };
    }
    return {
      category: 'VALIDATION_ERROR',
      status: 422,
      title: 'Invalid Request Parameters',
      message: 'The submitted parameters could not be validated. Review your input and try again.',
      retryable: false,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (status === 429) {
    return {
      category: 'RATE_LIMITED',
      status: 429,
      title: 'Too Many Requests',
      message: 'Rate limit exceeded. Please wait briefly before sending another request.',
      retryable: true,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (status === 503) {
    return {
      category: 'SERVICE_UNAVAILABLE',
      status: 503,
      title: 'Service Temporarily Unavailable',
      message: isRagDomain
        ? 'The AI/RAG service is currently unavailable (HTTP 503). No compliance results were generated; please try again shortly.'
        : 'The requested service is temporarily unavailable (HTTP 503). Please try again shortly.',
      retryable: true,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (status === 502 || status === 504) {
    return {
      category: 'GATEWAY_ERROR',
      status,
      title: status === 504 ? 'Gateway Timeout' : 'Upstream Service Error',
      message:
        status === 504
          ? `The server timed out while completing the ${fallbackContext} (HTTP 504). Please try again.`
          : isRagDomain
          ? 'The AI/RAG service returned an incomplete or invalid response (HTTP 502). No compliance findings are shown.'
          : `The server received an invalid response while completing the ${fallbackContext} (HTTP 502). Please try again.`,
      retryable: true,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (status !== null && status >= 500) {
    return {
      category: 'SERVER_ERROR',
      status,
      title: 'Server Error',
      message: `The server encountered an internal error while handling the ${fallbackContext} (HTTP ${status}). Please try again later.`,
      retryable: true,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (isTimeout) {
    return {
      category: 'TIMEOUT_ERROR',
      status: null,
      title: 'Request Timed Out',
      message: 'The request timed out before receiving a server response. Please try again.',
      retryable: true,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  if (isTransportNetwork) {
    const offlineHint =
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'You appear to be offline. Check your network connection and try again.'
        : 'Unable to reach the backend API server (port 8000). Verify the backend service is running and try again.';
    return {
      category: 'NETWORK_ERROR',
      status: isBackendUnreachable ? (status || 503) : null,
      title: isBackendUnreachable ? 'Backend Server Unreachable' : 'Network Connection Failed',
      message: offlineHint,
      retryable: true,
      requiresAuth: false,
      requiresRefresh: false,
    };
  }

  return {
    category: 'SERVER_ERROR',
    status,
    title: 'Request Failed',
    message: `The ${fallbackContext} could not be completed${status ? ` (HTTP ${status})` : ''}. Please try again.`,
    retryable: status !== 400,
    requiresAuth: false,
    requiresRefresh: false,
  };
}

/**
 * Formats an error cleanly for UI banners/toasts: maps transport/server/auth errors
 * to actionable messages (never exposing raw "Failed to fetch" or stack traces)
 * while preserving explicit domain validation errors (e.g. 400/409/422).
 */
export function formatApiErrorMessage(err, optionsOrContext = 'request') {
  const info = classifyApiError(err, optionsOrContext);
  if (
    info.category === 'NETWORK_ERROR' ||
    info.category === 'TIMEOUT_ERROR' ||
    info.category === 'SERVICE_UNAVAILABLE' ||
    info.category === 'GATEWAY_ERROR' ||
    info.category === 'SERVER_ERROR'
  ) {
    return info.message;
  }
  const rawMsg = typeof err?.message === 'string' ? err.message.trim() : '';
  return rawMsg || info.message;
}

/**
 * Universal API Request Handler
 * @param {string} endpoint - API path (e.g. '/auth/login', '/projects')
 * @param {string} method - HTTP Method (GET, POST, PATCH, DELETE)
 * @param {object|null} body - Request payload object
 * @returns {Promise<any>} Response JSON data
 */
export async function apiCall(endpoint, method = 'GET', body = null, options = {}) {
  const normMethod = method.toUpperCase();

  // Invalidate read cache on any mutating request
  if (normMethod !== 'GET') {
    fastGetCache.clear();
  }

  // Deduplicate and short-cache concurrent GET requests unless cacheBust requested
  if (normMethod === 'GET' && !options?.cacheBust) {
    const isCacheable = CACHEABLE_GET_PREFIXES.some((p) => endpoint.startsWith(p));
    const now = Date.now();
    if (isCacheable && fastGetCache.has(endpoint)) {
      const entry = fastGetCache.get(endpoint);
      if (now - entry.timestamp < 1500) {
        return entry.data;
      }
    }

    if (inFlightGetRequests.has(endpoint)) {
      return await inFlightGetRequests.get(endpoint);
    }
  }

  const token = options?.token !== undefined ? options.token : getToken();
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(token && { Authorization: `Bearer ${token}` }),
    ...(options?.headers || {}),
  };

  const config = {
    method: normMethod,
    headers,
  };

  if (body) {
    config.body = isFormData ? body : JSON.stringify(body);
  }

  const executeFetch = async () => {
    try {
      let response;
      try {
        response = await fetch(`${BASE_URL}${endpoint}`, config);
      } catch (networkErr) {
        const err = networkErr instanceof Error ? networkErr : new Error('Network connection failed');
        if (err.name === 'AbortError') {
          err.isTimeoutError = true;
        } else {
          err.isNetworkError = true;
        }
        throw err;
      }

      if (!response.ok) {
        const { errorMessage, errorCode, errorDetail } = await parseErrorResponse(response);
        handleAuthFailureIfNeeded(response.status, errorMessage, errorCode, endpoint);
        throw createApiError({
          message: errorMessage,
          status: response.status,
          code: errorCode,
          detail: errorDetail,
        });
      }

      // Handle 204 No Content or empty bodies
      if (response.status === 204) {
        return null;
      }

      let data;
      try {
        data = await response.json();
      } catch {
        throw createApiError({
          message: 'Server returned an invalid or non-JSON response.',
          status: 502,
          code: 'INVALID_JSON_RESPONSE',
        });
      }

      // Store in fast cache if cacheable
      if (normMethod === 'GET' && CACHEABLE_GET_PREFIXES.some((p) => endpoint.startsWith(p))) {
        fastGetCache.set(endpoint, { data, timestamp: Date.now() });
      }

      return data;
    } catch (err) {
      console.warn(`[API Client Warning] Call to ${endpoint} failed:`, err.message);
      throw err;
    } finally {
      if (normMethod === 'GET') {
        inFlightGetRequests.delete(endpoint);
      }
    }
  };

  if (normMethod === 'GET') {
    const fetchPromise = executeFetch();
    inFlightGetRequests.set(endpoint, fetchPromise);
    return await fetchPromise;
  }

  return await executeFetch();
}

export function resolveProjectIdentifier(projectId) {
  if (projectId == null) return null;
  if (typeof projectId === 'number') {
    return Number.isInteger(projectId) && projectId > 0 ? projectId : null;
  }
  if (typeof projectId === 'object') {
    const numPid = projectId.numeric_project_id ?? projectId.project_id;
    if (numPid !== null && numPid !== undefined && /^\d+$/.test(String(numPid).trim())) {
      return parseInt(String(numPid).trim(), 10);
    }
    return resolveProjectIdentifier(projectId.project_code ?? projectId.code ?? projectId.id);
  }
  const str = String(projectId).trim();
  if (!str || str === 'null' || str === 'undefined') return null;
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  return str;
}

export function resolveProtectedDownloadUrl(endpoint) {
  if (!endpoint || typeof endpoint !== 'string') {
    throw createApiError({
      message: 'A protected relative endpoint path is required for authenticated download.',
      status: 400,
      code: 'INVALID_DOWNLOAD_URL',
    });
  }
  const trimmed = endpoint.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) {
    throw createApiError({
      message: 'Refusing to send authentication credentials to an external or non-relative URL.',
      status: 400,
      code: 'UNSAFE_DOWNLOAD_URL',
    });
  }
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (BASE_URL.endsWith('/api/v1') && normalizedPath.startsWith('/api/v1/')) {
    return `${BASE_URL}${normalizedPath.slice('/api/v1'.length)}`;
  }
  return `${BASE_URL}${normalizedPath}`;
}

export function parseContentDispositionFilename(headerValue, fallbackFilename = 'download.pdf') {
  if (typeof headerValue === 'string' && headerValue.trim()) {
    const utf8Match = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(headerValue);
    if (utf8Match && utf8Match[1]) {
      try {
        const decoded = decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
        const clean = decoded.split(/[\\/]/).pop();
        if (clean) return clean;
      } catch {}
    }
    const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i.exec(headerValue);
    const rawName = (plainMatch?.[1] || plainMatch?.[2] || '').trim().replace(/^["']|["']$/g, '');
    const clean = rawName.split(/[\\/]/).pop();
    if (clean) return clean;
  }
  return fallbackFilename || 'download.pdf';
}

/**
 * Fetches a protected backend binary resource using Authorization: Bearer <token>,
 * triggers browser download or new-tab preview via Blob URL, and handles 401/403 cleanup.
 */
export async function downloadAuthenticatedFile(endpoint, fallbackFilename = 'download.pdf', options = {}) {
  const targetUrl = resolveProtectedDownloadUrl(endpoint);
  const token = getToken();
  if (!token) {
    throw createApiError({
      message: 'Authentication required to download protected documents.',
      status: 401,
      code: 'AUTH_REQUIRED',
    });
  }

  let response;
  try {
    response = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (networkErr) {
    const err = networkErr instanceof Error ? networkErr : new Error('Unable to connect for download.');
    if (err.name === 'AbortError') {
      err.isTimeoutError = true;
    } else {
      err.isNetworkError = true;
    }
    throw err;
  }

  if (!response.ok) {
    const { errorMessage, errorCode, errorDetail } = await parseErrorResponse(response);
    handleAuthFailureIfNeeded(response.status, errorMessage, errorCode, endpoint);
    throw createApiError({
      message: errorMessage,
      status: response.status,
      code: errorCode,
      detail: errorDetail,
    });
  }

  const blob = await response.blob();
  const contentDisposition = response.headers?.get?.('content-disposition') || '';
  const filename = parseContentDispositionFilename(contentDisposition, fallbackFilename);
  const contentType = blob?.type || response.headers?.get?.('content-type') || 'application/octet-stream';

  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blobUrl = URL.createObjectURL(blob);
    if (options?.openInNewTab && typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(blobUrl, '_blank', 'noopener,noreferrer');
      const timer = setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      if (typeof timer?.unref === 'function') timer.unref();
    } else if (typeof document !== 'undefined') {
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      const timer = setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      if (typeof timer?.unref === 'function') timer.unref();
    } else {
      URL.revokeObjectURL(blobUrl);
    }
  }

  return {
    filename,
    contentType,
    size: blob?.size ?? 0,
    blob,
  };
}
