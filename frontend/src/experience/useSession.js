import { useCallback, useEffect, useRef, useState } from 'react';
import { readRestoringStatus, readVmConnection, readVmConsent, saveRestoringStatus, saveVmConnection, saveVmConsent } from '../shared/tabSession.js';
import { fetchResult, fetchSession, request, resultAnswerStatus } from './sessionApi.js';
import { canStart, experiencePhase, remainingSeconds, vmState } from './sessionState.js';
import useAnswerPairing from './useAnswerPairing.js';

const POLL_INTERVAL = 4000;

// Result feedback must never delay a lease change or keep a desktop mounted.
function useSessionResult(scope) {
  const [response, setResponse] = useState(null);

  useEffect(() => {
    if (!scope) {
      setResponse(null);
      return;
    }
    let cancelled = false;
    let timer;

    async function poll() {
      try {
        const { supported, result } = await fetchResult();
        if (cancelled) return;
        const receipt = resultAnswerStatus(result);
        // Keep the server's summary, not the participant's individual answers.
        const sessionResult = result && {
          session_id: result.session_id, lease_id: result.lease_id, status: result.status, reason: result.reason,
        };
        if (result && ('answer_status' in result || 'game_result' in result) && !receipt &&
            result.status !== 'reset_failed') {
          throw new Error('Inconsistent session result');
        }
        setResponse({ scope, result: sessionResult, receipt });
        if (!supported) return;
      } catch {
        if (cancelled) return;
        setResponse({ scope, resultFailed: true });
      }
      timer = window.setTimeout(poll, POLL_INTERVAL);
    }

    poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scope]);

  return response?.scope === scope ? response : {};
}

export default function useSession({ requiresRecordingConsent = true } = {}) {
  const [csrfToken, setCsrfToken] = useState('');
  const [now, setNow] = useState(Date.now);
  const [snapshot, setSnapshot] = useState({});
  const { availability, session, serverOffset = 0 } = snapshot;
  const [serviceStatus, setServiceStatus] = useState('serviceChecking');
  const [operation, setOperation] = useState(null);
  const [failure, setFailure] = useState(null);
  const [endedLeaseId, setEndedLeaseId] = useState(null);
  const [retryIndex, setRetryIndex] = useState(0);
  const [consentedLeaseId, setConsentedLeaseId] = useState(() => requiresRecordingConsent ? readVmConsent() : null);
  const [desktop, setDesktop] = useState(() => ({ leaseId: readVmConnection() }));
  const [lastSessionStatus, setLastSessionStatus] = useState(readRestoringStatus);
  const [lastSession, setLastSession] = useState(() => lastSessionStatus === 'RESETTING' ? { status: 'RESETTING' } : null);
  const lastResultLeaseId = useRef();
  const startRequest = useRef(null);
  const endRequest = useRef(null);
  const refreshEpoch = useRef(0);
  const refreshing = useRef(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (requiresRecordingConsent) saveVmConsent(consentedLeaseId);
  }, [consentedLeaseId, requiresRecordingConsent]);

  useEffect(() => saveVmConnection(desktop?.replaced ? null : desktop?.leaseId), [desktop]);

  // Surrender this tab's connection only. The lease, consent and timer still belong to the session.
  const onDesktopReplaced = useCallback(leaseId => {
    setDesktop(current => current?.leaseId === leaseId ? { leaseId, replaced: true } : current);
  }, []);

  // Ignore pre-mutation responses and don't overlap slow polls.
  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    const epoch = refreshEpoch.current;
    try {
      const { availability, session, serverTime, receivedAt } = await fetchSession();
      if (epoch !== refreshEpoch.current) return;

      const state = vmState(availability);
      if (session) setLastSession(session);
      // The server can clear the lease before the first reset poll.
      if (session || state !== 'RESETTING') setLastSessionStatus(session?.status ?? null);

      setNow(Date.now());
      setSnapshot(previous => {
        if (session?.status !== 'ACTIVE') return { availability, session };
        const offset = serverTime - receivedAt;
        // Never move the estimated server clock backwards for the same deadline.
        const sameDeadline = Number.isFinite(previous.serverOffset) &&
          previous.session?.lease_id === session.lease_id && previous.session.expires_at === session.expires_at;
        return {
          availability, session,
          serverOffset: sameDeadline ? Math.max(previous.serverOffset, offset) : offset,
        };
      });
      setServiceStatus(null);
      const canResume = ['PREPARING', 'ACTIVE'].includes(session?.status) &&
        state !== 'ERROR' && state !== 'RESETTING';
      // A poll can confirm allocation even when the start response was lost.
      if (canResume) startRequest.current = null;
      setConsentedLeaseId(id => canResume && id === session.lease_id ? id : null);
      setDesktop(current => canResume && current?.leaseId === session.lease_id ? current : null);
    } catch {
      if (epoch === refreshEpoch.current) setServiceStatus('serviceUnavailable');
    } finally {
      if (epoch === refreshEpoch.current) refreshing.current = false;
    }
  }, []);

  useEffect(() => {
    const epoch = refreshEpoch.current;
    setServiceStatus('serviceChecking');
    setFailure(null);
    setCsrfToken('');

    async function initialize() {
      if (epoch !== refreshEpoch.current) return;
      try {
        const { csrf_token } = await request('/api/browser-session', { method: 'POST' });
        if (epoch !== refreshEpoch.current) return;
        if (typeof csrf_token !== 'string' || !csrf_token) throw new Error('Invalid session');
        setCsrfToken(csrf_token);
        await refresh();
      } catch {
        if (epoch === refreshEpoch.current) setServiceStatus('serviceUnavailable');
      }
    }

    queueMicrotask(initialize);
    return () => {
      refreshEpoch.current++;
      refreshing.current = false;
    };
  }, [refresh, retryIndex]);

  useEffect(() => {
    if (!csrfToken || operation) return;
    const timer = window.setInterval(refresh, POLL_INTERVAL);
    return () => window.clearInterval(timer);
  }, [csrfToken, operation, refresh]);

  const remaining = remainingSeconds(session?.expires_at, now + serverOffset);
  const ticking = session?.status === 'ACTIVE' && remaining > 0;

  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const state = vmState(availability);
  // The next participant can start before we ever observe READY.
  const busy = !session && (state === 'ACTIVE' || state === 'PREPARING');
  const showResult = !serviceStatus && !operation &&
    (state === 'ERROR' || (state === 'READY' && !session) || (busy && lastSession));
  const { result, resultFailed, receipt } = useSessionResult(showResult ? state : null);
  const differentSession = receipt && lastSession?.lease_id &&
    (lastSession.session_id !== result.session_id || lastSession.lease_id !== result.lease_id);
  // null means no previous result. undefined means the result is still unknown.
  const resultLeaseId = result === null ? null : result?.lease_id;
  useEffect(() => {
    // Keep only the last known result ID across a failed poll.
    if (resultLeaseId !== undefined) lastResultLeaseId.current = resultLeaseId;
    const pending = startRequest.current;
    // A lost start can finish before we ever observe PREPARING or ACTIVE.
    if (!pending || !resultLeaseId) return;
    if (pending.previousLeaseId === undefined && pending.previousResultLeaseId === undefined) return;
    if (resultLeaseId === pending.previousLeaseId || resultLeaseId === pending.previousResultLeaseId) return;
    // Only the owner's result for a new lease can replace the pre-start reference.
    if (receipt && (!lastSession?.lease_id || lastSession.lease_id === pending.previousLeaseId)) {
      setLastSession(result);
    }
    startRequest.current = null;
    setFailure(current => current === 'startFailed' ? null : current);
  }, [resultLeaseId, receipt, result, lastSession]);

  const phase = serviceStatus ?? operation ?? experiencePhase({
    availability, session, remaining, endedLeaseId, lastSessionStatus,
    result: differentSession ? null : result, resultFailed: resultFailed || differentSession,
  });
  const needsConsent = requiresRecordingConsent && (phase === 'active' || phase === 'preparing') &&
    session.lease_id !== consentedLeaseId;
  const desktopReplaced = Boolean(desktop?.replaced && desktop.leaseId === session?.lease_id);
  const needsConnection = phase === 'active' && !needsConsent &&
    (desktopReplaced || session.lease_id !== desktop?.leaseId);
  const desktopAllowed = phase === 'active' && !needsConsent && !needsConnection;
  const canBegin = canStart(phase, availability);
  // Pause on a failed current poll without forgetting this tab's unexpired code.
  const paused = Boolean(serviceStatus && ticking && !operation && !desktopReplaced && desktop?.leaseId === session.lease_id);
  const pairing = useAnswerPairing(desktopAllowed || paused ? session : null, paused ? null : csrfToken, now + serverOffset, remaining);

  useEffect(() => saveRestoringStatus(phase), [phase]);

  useEffect(() => {
    if (phase !== 'expired') return;
    setConsentedLeaseId(null);
    setDesktop(null);
    refresh();
  }, [phase, refresh]);

  useEffect(() => setFailure(null), [session?.lease_id, session?.status, availability?.available]);

  async function requestStart(epoch) {
    const retrying = Boolean(startRequest.current);
    function send() {
      startRequest.current ??= {
        key: crypto.randomUUID(),
        // Another tab may have finished a lease we never saw in /current.
        previousLeaseId: lastSession?.lease_id,
        previousResultLeaseId: lastResultLeaseId.current,
      };
      return request('/api/session/start', {
        method: 'POST', csrfToken, key: startRequest.current.key, body: { scenario: 'incident-response' },
      });
    }

    try {
      return await send();
    } catch (error) {
      // If results were unavailable, only the server can confirm the old key is stale.
      if (!retrying || epoch !== refreshEpoch.current) throw error;
      if (error.status !== 409 || error.code !== 'STALE_REQUEST') throw error;
      startRequest.current = null;
      return send();
    }
  }

  async function submit(action) {
    const starting = action === 'start';
    if (submitting.current || operation || !csrfToken || (starting ? !canBegin : phase !== 'active')) return;
    submitting.current = true;
    setFailure(null);
    setOperation(starting ? 'starting' : 'ending');
    const epoch = ++refreshEpoch.current;
    refreshing.current = false;

    // A retry of the same operation must use the same idempotency key.
    if (!starting) {
      setConsentedLeaseId(null);
      // Ending takes the desktop down immediately. A failed end must require
      // a fresh, explicit connect action before opening another VNC socket.
      setDesktop(null);
      if (endRequest.current?.lease !== session.lease_id) {
        endRequest.current = { lease: session.lease_id, key: crypto.randomUUID() };
      }
    }
    try {
      const data = starting ? await requestStart(epoch) : await request('/api/session/end', {
        method: 'POST',
        csrfToken,
        key: endRequest.current.key,
        body: { lease_id: session.lease_id },
      });
      if (epoch !== refreshEpoch.current) return;
      if (starting) {
        if (!data?.session?.lease_id) throw new Error('Missing lease');
        setLastSession(data.session);
        setLastSessionStatus(data.session.status);
        startRequest.current = null;
        setEndedLeaseId(null);
        setSnapshot(previous => ({ availability: previous.availability, session: data.session }));
        setConsentedLeaseId(data.session.lease_id);
        setDesktop({ leaseId: data.session.lease_id });
      } else {
        setEndedLeaseId(session.lease_id);
        setLastSessionStatus('ENDED');
      }
    } catch (cause) {
      if (epoch !== refreshEpoch.current) return;
      if (starting && cause.status === 409) startRequest.current = null;
      if (!['VM_BUSY', 'VM_NOT_READY', 'SESSION_EXPIRED'].includes(cause.code)) {
        setFailure(starting ? 'startFailed' : 'endFailed');
      }
    } finally {
      if (epoch === refreshEpoch.current) {
        await refresh();
        if (epoch === refreshEpoch.current) setOperation(null);
      }
      submitting.current = false;
    }
  }

  function confirmConsent() {
    if (needsConsent) {
      // This is a new, explicit connection choice after a failed end request.
      setFailure(current => current === 'endFailed' ? null : current);
      setConsentedLeaseId(session.lease_id);
      setDesktop({ leaseId: session.lease_id });
    } else {
      submit('start');
    }
  }

  function connectDesktop() {
    if (phase === 'active' && !needsConsent && csrfToken) {
      setFailure(current => current === 'endFailed' ? null : current);
      setDesktop({ leaseId: session.lease_id });
    }
  }

  return {
    phase, remaining, csrfToken, canBegin, needsConsent, needsConnection, desktopAllowed,
    leaseId: session?.lease_id, desktopReplaced, onDesktopReplaced,
    pairing, resultSubmission: differentSession ? null : receipt?.status ?? null,
    resultSummary: differentSession ? null : receipt?.summary ?? null, resultReason: differentSession ? null : result?.reason,
    failure: serviceStatus ? null : failure,
    restarting: canBegin && Boolean(lastSession || result),
    confirmConsent,
    connectDesktop,
    endSession: () => submit('end'),
    retry: () => setRetryIndex(value => value + 1),
  };
}
