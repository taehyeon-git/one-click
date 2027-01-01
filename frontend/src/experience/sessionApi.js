export async function request(path, { method = 'GET', csrfToken, key, body } = {}) {
  const headers = {};
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (key) headers['Idempotency-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(path, {
    method,
    headers,
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : null;

  if (response.status === 204 && path === '/api/session/end') return null;
  if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
    const error = new Error(`Request failed (${response.status})`);
    error.status = response.status;
    error.code = data?.error?.code || (!data ? 'INVALID_RESPONSE' : undefined);
    throw error;
  }
  return data;
}

export function desktopUrl(address, leaseId, location) {
  if (!address) return null;
  const url = new URL(address, location.href);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol === 'https:') url.protocol = 'wss:';

  const expectedOrigin = location.origin.replace(/^http/, 'ws');
  if (url.origin !== expectedOrigin || url.username || url.password || url.hash) return null;
  // Safari 16 supports iteration but lacks URLSearchParams.size.
  if (url.pathname !== '/ws/desktop' || Array.from(url.searchParams).length !== 1) return null;
  return url.searchParams.get('lease_id') === leaseId ? url.href : null;
}

export async function fetchSession() {
  // The server clock belongs to /current. Availability may arrive seconds later.
  const [availability, { current, receivedAt }] = await Promise.all([
    request('/api/availability'),
    request('/api/session/current').then(current => ({ current, receivedAt: Date.now() })),
  ]);
  const { session } = current;
  if (typeof availability.available !== 'boolean' ||
      (session !== null && (!session?.lease_id || !session.status))) {
    throw new Error('Invalid session state');
  }

  const serverTime = Date.parse(current.server_time);
  if (session?.status === 'ACTIVE' && !Number.isFinite(serverTime)) {
    throw new Error('Missing server time');
  }
  return { availability, session, serverTime, receivedAt };
}

export async function fetchResult() {
  try {
    const { result } = await request('/api/session/result');
    return { supported: true, result: result ?? null };
  } catch (error) {
    // Older servers have no result endpoint. A pending result can be polled again.
    if (error.status === 404 || error.status === 405) return { supported: false, result: null };
    if (error.code === 'RESULT_PENDING') return { supported: true, result: null };
    throw error;
  }
}

export const ANSWER_CONTRACT = 'incident-response.v1';
const ENDING_STAGES = { END_01: '29', END_02: '30', END_03: '31', END_04: '32', END_05: '33' };

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function requireAnswerSession({ sessionId, leaseId, contractVersion }) {
  if (!validId(sessionId) || !validId(leaseId) || contractVersion !== ANSWER_CONTRACT) {
    throw new Error('Invalid answer session');
  }
}

function sameAnswerSession(data, sessionId, leaseId) {
  return data?.session_id === sessionId && data.lease_id === leaseId &&
    data.contract_version === ANSWER_CONTRACT;
}

function validExpiry(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return false;
  const time = Date.parse(value);
  // Date.parse normalizes some invalid calendar dates, such as February 30.
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value.slice(0, 19));
}

export async function issueAnswerCode(session) {
  requireAnswerSession(session);
  const { sessionId, leaseId, contractVersion, csrfToken } = session;
  if (!csrfToken) throw new Error('Missing CSRF token');
  const data = await request('/api/session/answer-pairings', {
    method: 'POST', csrfToken,
    body: { session_id: sessionId, lease_id: leaseId, contract_version: contractVersion },
  });
  const { pairing_code: code, pairing_expires_at: expiresAt } = data;
  if (!sameAnswerSession(data, sessionId, leaseId) || !validExpiry(expiresAt) ||
      typeof code !== 'string' || !/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/.test(code)) {
    throw new Error('Invalid pairing response');
  }
  return { code, expiresAt };
}

// The server determines the ending separately from the total. Never infer one from the other.
function answerSummary({ score, ending_id: endingId, ending_stage_id: stage, source }) {
  const { total, max, account_protection: account, ransomware_response: response } = score ?? {};
  if (max !== 100 || !Number.isInteger(total) || total < 0 || total > max || total % 10 !== 0) return null;
  if (typeof endingId !== 'string' || !Object.hasOwn(ENDING_STAGES, endingId)) return null;
  if (stage !== undefined && stage !== ENDING_STAGES[endingId]) return null;
  if (source !== undefined && source !== 'guide_choices') return null;
  if (account !== undefined || response !== undefined) {
    const valid = [account, response].every(n => Number.isInteger(n) && n >= 0 && n <= 50 && n % 10 === 0);
    if (!valid || account + response !== total) return null;
  }
  return { total, max, endingId };
}

// Missing or mismatched receipts must never be treated as an explicit non-submission.
function answerStatus(submission, sessionId, leaseId) {
  if (submission === null) return { status: 'not_submitted', summary: null };
  if (submission?.status === 'submitted' && sameAnswerSession(submission, sessionId, leaseId)) {
    return { status: 'submitted', summary: answerSummary(submission) };
  }
  return null;
}

export async function fetchAnswerStatus(session) {
  requireAnswerSession(session);
  const { sessionId, leaseId } = session;
  const { submission } = await request(`/api/session/answers?session_id=${encodeURIComponent(sessionId)}`);
  const receipt = answerStatus(submission, sessionId, leaseId);
  if (!receipt) throw new Error('Invalid submission response');
  return receipt;
}

export function resultAnswerStatus(result) {
  if (!validId(result?.session_id) || !validId(result.lease_id) || result.scoring_pending) return null;
  const receipt = answerStatus(result.game_result, result.session_id, result.lease_id);
  if (!receipt || result.answer_status !== receipt.status) return null;
  const restored = receipt.status === 'submitted' ? 'completed' : 'interrupted';
  return result.status === restored || result.status === 'reset_failed' ? receipt : null;
}
