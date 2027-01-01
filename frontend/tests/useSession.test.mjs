import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import useSession from '../src/experience/useSession.js';
import { entryView, recordingConsentRequired, startView } from '../src/shared/recordingFeature.js';
import { saveEntryConsent, saveVmConnection, saveVmConsent } from '../src/shared/tabSession.js';

const start = Date.parse('2027-01-01T09:00:00Z');
const ready = { state: 'READY', available: true };
const active = { state: 'ACTIVE', available: false };

function currentSession(seconds, id = 'first') {
  return {
    session: { lease_id: id, status: 'ACTIVE', expires_at: new Date(start + seconds * 1000).toISOString() },
    server_time: new Date(Date.now()).toISOString(),
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// Run the real hook and its effects without rendering a desktop or opening a network connection.
async function mountSession(t, routes, options = { requiresRecordingConsent: true }, environment = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: start });
  const defaults = {
    '/api/browser-session': { csrf_token: 'test' },
    '/api/session/result': { result: null },
  };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const route = routes[path] ?? defaults[path];
    const data = typeof route === 'function' ? await route(options) : route;
    return data instanceof Response ? data : Response.json(data);
  });

  // A null-rendering React root only needs an event target and its owner document.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const entries = new Map();
  globalThis.sessionStorage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  globalThis.window = {
    setInterval, clearInterval, setTimeout, clearTimeout, HTMLIFrameElement: class {},
    performance: { getEntriesByType: type => type === 'navigation' ? [{ type: environment.navigationType ?? 'navigate' }] : [] },
  };
  if (environment.existingConsentLeaseId) {
    saveEntryConsent(true);
    saveVmConsent(environment.existingConsentLeaseId);
  }
  if (environment.existingConnectionLeaseId) saveVmConnection(environment.existingConnectionLeaseId);
  const root = createRoot(Object.assign(new EventTarget(), {
    nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(),
  }));
  let current;
  function Probe() {
    current = useSession(options);
    return null;
  }
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.window;
    delete globalThis.sessionStorage;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  await act(async () => root.render(createElement(Probe)));
  return {
    get state() { return current; },
    tick: ms => act(async () => t.mock.timers.tick(ms)),
    confirm: () => act(async () => current.confirmConsent()),
    connect: () => act(async () => current.connectDesktop()),
    end: () => act(async () => current.endSession()),
    get storedConnection() { return entries.get('oneclick-vm-connection-lease') ?? null; },
  };
}

test('only an explicit false build flag skips input recording consent', () => {
  for (const value of [undefined, '', 'TRUE', 'true ', 'FALSE', 'false ', '1', 'true']) {
    assert.equal(recordingConsentRequired(value), true, String(value));
  }
  assert.equal(recordingConsentRequired('false'), false);
  assert.equal(startView(false), 'experience');
  assert.equal(entryView('#experience', false, false), 'experience');
  for (const value of [undefined, '', 'TRUE', 'true ']) {
    const requiresConsent = recordingConsentRequired(value);
    assert.equal(startView(requiresConsent), 'consent');
    assert.equal(entryView('#experience', false, requiresConsent), 'consent');
  }
  assert.equal(entryView('#experience', true, true), 'experience');
  assert.equal(entryView('', true, true), 'home');
});

test('report demo starts and reconnects without keylogger consent', async t => {
  let starts = 0;
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/start': () => {
      starts++;
      routes['/api/availability'] = active;
      routes['/api/session/current'] = currentSession(120);
      return currentSession(120);
    },
  };
  const app = await mountSession(t, routes, { requiresRecordingConsent: false });
  assert.equal(app.state.canBegin, true);
  await app.confirm();
  assert.equal(starts, 1);
  assert.equal(app.state.phase, 'active');
  assert.equal(app.state.needsConsent, false);
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.storedConnection, 'first');
  await app.tick(4000);
  assert.equal(app.state.needsConsent, false);
  assert.equal(app.state.desktopAllowed, true);
});

test('a new tab does not connect to an active report demo until clicked', async t => {
  const app = await mountSession(t, {
    '/api/availability': active,
    '/api/session/current': () => currentSession(120),
  }, { requiresRecordingConsent: false });
  assert.equal(app.state.phase, 'active');
  assert.equal(app.state.needsConnection, true);
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.storedConnection, null);
  await app.connect();
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.storedConnection, 'first');
});

test('a duplicated tab with copied sessionStorage still waits for a click', async t => {
  const app = await mountSession(t, {
    '/api/availability': active,
    '/api/session/current': () => currentSession(120),
  }, { requiresRecordingConsent: true }, {
    navigationType: 'navigate',
    existingConsentLeaseId: 'first',
    existingConnectionLeaseId: 'first',
  });
  assert.equal(app.state.needsConsent, false);
  assert.equal(app.state.needsConnection, true);
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.storedConnection, null);
  await app.connect();
  assert.equal(app.state.desktopAllowed, true);
});

test('reloading the original tab resumes its lease with the remaining server time', async t => {
  const app = await mountSession(t, {
    '/api/availability': active,
    '/api/session/current': () => ({
      ...currentSession(120),
      server_time: new Date(Date.now() + 37000).toISOString(),
    }),
  }, { requiresRecordingConsent: false }, {
    navigationType: 'reload',
    existingConnectionLeaseId: 'first',
  });
  assert.equal(app.state.needsConnection, false);
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.state.remaining, 83);
  await app.tick(4000);
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.state.remaining, 79);
});

test('replacement keeps consent but waits for an explicit reconnect across polls', async t => {
  const app = await mountSession(t, {
    '/api/availability': active,
    '/api/session/current': () => currentSession(120),
  });
  await app.confirm();
  assert.equal(app.state.desktopAllowed, true);
  await act(async () => app.state.onDesktopReplaced('first'));
  assert.equal(app.state.desktopReplaced, true);
  assert.equal(app.state.needsConsent, false);
  assert.equal(app.state.needsConnection, true);
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.storedConnection, null);
  await app.tick(4000);
  assert.equal(app.state.desktopReplaced, true);
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.state.remaining, 116);
  await app.connect();
  assert.equal(app.state.desktopReplaced, false);
  assert.equal(app.state.needsConnection, false);
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.storedConnection, 'first');
});

test('a late replacement from the previous lease cannot disconnect the new desktop', async t => {
  const routes = {
    '/api/availability': active,
    '/api/session/current': () => currentSession(120),
  };
  const app = await mountSession(t, routes, { requiresRecordingConsent: false });
  await app.connect();
  const previous = app.state.onDesktopReplaced;
  routes['/api/session/current'] = () => currentSession(180, 'second');
  await app.tick(4000);
  await app.connect();
  await act(async () => previous('first'));
  assert.equal(app.state.desktopReplaced, false);
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.storedConnection, 'second');
});

test('repeated start and end clicks in one tick each send a single request', async t => {
  let starts = 0;
  let ends = 0;
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/start': () => {
      starts++;
      routes['/api/availability'] = active;
      routes['/api/session/current'] = currentSession(120);
      return currentSession(120);
    },
    '/api/session/end': () => {
      ends++;
      routes['/api/availability'] = { state: 'RESETTING', available: false };
      routes['/api/session/current'] = { session: null };
      return new Response(null, { status: 204 });
    },
  };
  const app = await mountSession(t, routes, { requiresRecordingConsent: false });
  await act(async () => {
    app.state.confirmConsent();
    app.state.confirmConsent();
  });
  assert.equal(starts, 1);
  assert.equal(app.state.phase, 'active');
  await act(async () => {
    app.state.endSession();
    app.state.endSession();
  });
  assert.equal(ends, 1);
  assert.equal(app.state.phase, 'resetting');
});

test('preparation timeout permits retry only after the VM is ready', async t => {
  const routes = {
    '/api/availability': { state: 'RESETTING', available: false },
    '/api/session/current': { session: null },
    '/api/session/result': { result: { status: 'interrupted', reason: 'PREPARATION_TIMEOUT' } },
  };
  const app = await mountSession(t, routes);
  assert.equal(app.state.canBegin, false);
  routes['/api/availability'] = ready;
  await app.tick(4000);
  assert.equal(app.state.phase, 'preparationFailed');
  assert.equal(app.state.canBegin, true);
  routes['/api/availability'] = active;
  await app.tick(4000);
  assert.equal(app.state.phase, 'busy');
  assert.equal(app.state.canBegin, false);
});

test('failed end request leaves an active lease disconnected until an explicit reconnect', async t => {
  const routes = {
    '/api/availability': active,
    '/api/session/current': () => currentSession(120),
    '/api/session/end': () => Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE' } }, { status: 503 }),
  };
  const app = await mountSession(t, routes, { requiresRecordingConsent: false });
  await app.connect();
  assert.equal(app.state.desktopAllowed, true);
  await app.end();
  assert.equal(app.state.phase, 'active');
  assert.equal(app.state.failure, 'endFailed');
  assert.equal(app.state.needsConnection, true);
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.storedConnection, null);
  await app.tick(4000);
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.state.failure, 'endFailed');
  await app.connect();
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.state.failure, null);
});

test('recording consent reconnection clears a stale end failure after a failed end', async t => {
  const app = await mountSession(t, {
    '/api/availability': active,
    '/api/session/current': () => currentSession(120),
    '/api/session/end': () => Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE' } }, { status: 503 }),
  }, { requiresRecordingConsent: true });
  assert.equal(app.state.needsConsent, true);
  await app.confirm();
  assert.equal(app.state.desktopAllowed, true);
  await app.end();
  assert.equal(app.state.failure, 'endFailed');
  assert.equal(app.state.desktopAllowed, false);
  assert.equal(app.state.needsConsent, true);
  await app.confirm();
  assert.equal(app.state.desktopAllowed, true);
  assert.equal(app.state.failure, null);
});

test('an invalid reconnect action does not clear an unrelated start failure', async t => {
  const app = await mountSession(t, {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/start': () => Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE' } }, { status: 503 }),
  }, { requiresRecordingConsent: false });
  await app.confirm();
  assert.equal(app.state.phase, 'available');
  assert.equal(app.state.failure, 'startFailed');
  await app.connect();
  assert.equal(app.state.failure, 'startFailed');
  assert.equal(app.state.desktopAllowed, false);
});

for (const seconds of [20, 5]) {
  test(`slow availability cannot rewind a timer with ${seconds} seconds left`, async t => {
    const wait = deferred();
    const routes = {
      '/api/availability': active,
      '/api/session/current': () => currentSession(4 + seconds),
    };
    const app = await mountSession(t, routes);
    routes['/api/availability'] = () => wait.promise;
    await app.tick(4000);
    assert.equal(app.state.remaining, seconds);
    await app.tick(7000);
    const expected = Math.max(0, seconds - 7);
    assert.equal(app.state.remaining, expected);
    await act(async () => wait.resolve(active));
    assert.equal(app.state.remaining, expected);
    assert.equal(app.state.phase, expected ? 'active' : 'expired');
  });
}

test('an initial availability delay counts toward expiry even without a previous clock', async t => {
  const wait = deferred();
  const app = await mountSession(t, {
    '/api/availability': () => wait.promise,
    '/api/session/current': () => currentSession(2),
  });
  await app.tick(5000);
  await act(async () => wait.resolve(active));
  assert.equal(app.state.remaining, 0);
  assert.equal(app.state.phase, 'expired');
});

test('a stale current response cannot revive a lease, but a new lease gets its own clock', async t => {
  const wait = deferred();
  const routes = {
    '/api/availability': active,
    '/api/session/current': () => currentSession(6),
  };
  const app = await mountSession(t, routes);
  routes['/api/session/current'] = () => wait.promise;
  await app.tick(4000);
  const stale = currentSession(6);
  await app.tick(3000);
  assert.equal(app.state.phase, 'expired');
  await act(async () => wait.resolve(stale));
  assert.equal(app.state.phase, 'expired');
  routes['/api/session/current'] = () => currentSession(68, 'second');
  await app.tick(1000);
  assert.equal(app.state.phase, 'active');
  assert.equal(app.state.remaining, 60);
});

test('a lost start response reuses its key only until a poll confirms the allocation', async t => {
  const keys = [];
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/start': ({ headers }) => {
      keys.push(headers['Idempotency-Key']);
      if (keys.length === 1) throw new TypeError('Request lost');
      const data = currentSession(120, keys.length === 2 ? 'first' : 'second');
      routes['/api/availability'] = active;
      routes['/api/session/current'] = data;
      if (keys.length === 2) throw new TypeError('Response lost');
      return data;
    },
    '/api/session/end': () => {
      routes['/api/availability'] = { state: 'RESETTING', available: false };
      routes['/api/session/current'] = { session: null };
      return new Response(null, { status: 204 });
    },
  };
  const app = await mountSession(t, routes);
  await app.confirm();
  assert.equal(app.state.canBegin, true);
  await app.confirm();
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);
  assert.equal(app.state.leaseId, 'first');
  assert.equal(app.state.needsConsent, true);
  await app.confirm();
  await app.end();
  assert.equal(app.state.phase, 'resetting');
  routes['/api/availability'] = ready;
  await app.tick(4000);
  assert.equal(app.state.restarting, true);
  await app.confirm();
  assert.equal(keys.length, 3);
  assert.notEqual(keys[1], keys[2]);
  assert.equal(app.state.leaseId, 'second');
});

test('a new timeout result retires a lost start even when all preparation polls failed', async t => {
  const keys = [];
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/start': ({ headers }) => {
      keys.push(headers['Idempotency-Key']);
      if (keys.length === 1) {
        routes['/api/availability'] = { state: 'PREPARING', available: false };
        routes['/api/session/current'] = () => { throw new TypeError('Network offline'); };
        throw new TypeError('202 response lost');
      }
      if (keys.at(-1) === keys[0]) {
        return Response.json({ error: { code: 'STALE_REQUEST' } }, { status: 409 });
      }
      const data = { session: { lease_id: 'second', status: 'PREPARING' } };
      routes['/api/availability'] = { state: 'PREPARING', available: false };
      routes['/api/session/current'] = data;
      return Response.json(data, { status: 202 });
    },
  };
  const app = await mountSession(t, routes, { requiresRecordingConsent: false });
  await app.confirm();
  await app.tick(4000);
  assert.equal(app.state.phase, 'serviceUnavailable');
  routes['/api/availability'] = ready;
  routes['/api/session/current'] = { session: null };
  routes['/api/session/result'] = {
    result: { lease_id: 'first', status: 'interrupted', reason: 'PREPARATION_TIMEOUT' },
  };
  await app.tick(4000);
  assert.equal(app.state.phase, 'preparationFailed');
  assert.equal(app.state.restarting, true);
  assert.equal(app.state.failure, null);
  await app.confirm();
  assert.equal(app.state.phase, 'preparing');
  assert.equal(app.state.leaseId, 'second');
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test('a previous timeout result does not invalidate a newer unconfirmed request', async t => {
  const keys = [];
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/result': {
      result: { lease_id: 'old', status: 'interrupted', reason: 'PREPARATION_TIMEOUT' },
    },
    '/api/session/start': ({ headers }) => {
      keys.push(headers['Idempotency-Key']);
      throw new TypeError('Request lost');
    },
  };
  const app = await mountSession(t, routes);
  await app.confirm();
  await app.tick(4000);
  await app.confirm();
  assert.equal(keys.length, 2);
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);
});

for (const code of ['STALE_REQUEST', 'VM_BUSY']) {
  test(`without results, only a confirmed stale retry gets one new key (${code})`, async t => {
    const keys = [];
    const app = await mountSession(t, {
      '/api/availability': ready,
      '/api/session/current': { session: null },
      '/api/session/result': () => new Response(null, { status: 503 }),
      '/api/session/start': ({ headers }) => {
        keys.push(headers['Idempotency-Key']);
        if (keys.length === 1) throw new TypeError('Start response lost');
        return Response.json({ error: { code } }, { status: 409 });
      },
    });
    await app.confirm();
    await app.confirm();
    assert.equal(keys[0], keys[1]);
    assert.equal(keys.length, code === 'STALE_REQUEST' ? 3 : 2);
    if (code === 'STALE_REQUEST') assert.notEqual(keys[1], keys[2]);
  });
}

test('only a result outage leaves a free VM startable and retries on the next poll', async t => {
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/result': () => new Response(null, { status: 503 }),
  };
  const app = await mountSession(t, routes);
  assert.equal(app.state.phase, 'resultUnavailable');
  assert.equal(app.state.canBegin, true);
  assert.equal(app.state.restarting, false);
  routes['/api/session/result'] = { result: { status: 'completed' } };
  await app.tick(4000);
  assert.equal(app.state.phase, 'resultSaved');
  routes['/api/session/current'] = new Response(null, { status: 503 });
  await app.tick(4000);
  assert.equal(app.state.phase, 'serviceUnavailable');
  assert.equal(app.state.canBegin, false);
});

test('a missing result endpoint clears old feedback and stops result polling', async t => {
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/result': { result: { status: 'completed' } },
  };
  const app = await mountSession(t, routes);
  assert.equal(app.state.phase, 'resultSaved');
  let calls = 0;
  routes['/api/session/result'] = () => {
    calls++;
    return new Response(null, { status: 404 });
  };
  await app.tick(4000);
  assert.equal(app.state.phase, 'available');
  await app.tick(4000);
  assert.equal(calls, 1);
});

test('VM errors stop an active desktop before the result is available', async t => {
  const wait = deferred();
  const routes = {
    '/api/availability': active,
    '/api/session/current': () => currentSession(60),
    '/api/session/result': () => wait.promise,
  };
  const app = await mountSession(t, routes);
  await app.confirm();
  assert.equal(app.state.phase, 'active');
  assert.equal(app.state.needsConsent, false);
  routes['/api/availability'] = { state: 'ERROR', available: false };
  routes['/api/session/current'] = { session: null };
  await app.tick(4000);
  assert.equal(app.state.phase, 'vmError');
  assert.equal(app.state.leaseId, undefined);
  assert.equal(app.state.canBegin, false);
  await act(async () => wait.resolve({ result: { status: 'reset_failed' } }));
  assert.equal(app.state.phase, 'resultResetFailed');
});

test('a slow result neither blocks session polls nor replaces the next session', async t => {
  const wait = deferred();
  const routes = {
    '/api/availability': ready,
    '/api/session/current': { session: null },
    '/api/session/result': () => wait.promise,
  };
  const app = await mountSession(t, routes);
  assert.equal(app.state.canBegin, true);
  routes['/api/availability'] = active;
  routes['/api/session/current'] = () => currentSession(60);
  await app.tick(4000);
  assert.equal(app.state.phase, 'active');
  await act(async () => wait.resolve({ result: { status: 'reset_failed' } }));
  assert.equal(app.state.phase, 'active');
  assert.equal(app.state.leaseId, 'first');
});

const game = {
  session_id: '11111111-1111-4111-8111-111111111111',
  lease_id: '22222222-2222-4222-8222-222222222222',
  contract_version: 'incident-response.v1',
};
const nextGame = {
  ...game,
  session_id: '44444444-4444-4444-8444-444444444444',
  lease_id: '33333333-3333-4333-8333-333333333333',
};
const submission = {
  ...game, status: 'submitted', ending_id: 'END_02', ending_stage_id: '30',
  score: { account_protection: 50, ransomware_response: 40, total: 90, max: 100 },
};
const summary = { total: 90, max: 100, endingId: 'END_02' };
const answersPath = `/api/session/answers?session_id=${game.session_id}`;
const pairingPath = '/api/session/answer-pairings';
const pairing = {
  ...game, pairing_code: '7K2MX9Q4RC6D', pairing_expires_at: new Date(start + 42000).toISOString(),
};

function gameRoutes(identity = game) {
  return {
    '/api/availability': active,
    '/api/session/current': () => ({
      session: { ...currentSession(300).session, ...identity },
      server_time: new Date(Date.now() + 37000).toISOString(),
    }),
    [`/api/session/answers?session_id=${identity.session_id}`]: { submission: null },
  };
}

test('pairing requires a manual request, ignores duplicate clicks and expires on server time', async t => {
  const routes = gameRoutes();
  const issue = t.mock.fn(() => Response.json(pairing, { status: 201 }));
  routes[pairingPath] = issue;
  const app = await mountSession(t, routes);
  await app.confirm();
  assert.equal(app.state.pairing.status, 'not_submitted');
  assert.equal(issue.mock.callCount(), 0);
  await act(async () => {
    app.state.pairing.issue();
    app.state.pairing.issue();
  });
  assert.equal(issue.mock.callCount(), 1);
  assert.equal(app.state.pairing.code, pairing.pairing_code);
  assert.equal(app.state.pairing.seconds, 5);
  await app.tick(4000);
  assert.equal(app.state.pairing.seconds, 1);
  await app.tick(1000);
  assert.equal(app.state.pairing.code, null);
  assert.equal(issue.mock.callCount(), 1);
  routes[pairingPath] = () => Response.json({
    ...pairing, pairing_code: '123456789ABC', pairing_expires_at: new Date(start + 92000).toISOString(),
  }, { status: 201 });
  await act(async () => app.state.pairing.issue());
  assert.equal(app.state.pairing.code, '123456789ABC');
  assert.equal(app.state.pairing.seconds, 50);
});

for (const recovery of ['same session', 'different session', 'expired code']) {
  test(`a temporary current outage preserves only an unexpired code for its owner (${recovery})`, async t => {
    const routes = gameRoutes();
    const expiresAt = recovery === 'expired code' ? pairing.pairing_expires_at : new Date(start + 57000).toISOString();
    const issue = t.mock.fn(() => Response.json({ ...pairing, pairing_expires_at: expiresAt }, { status: 201 }));
    routes[pairingPath] = issue;
    const app = await mountSession(t, routes);
    await app.confirm();
    await act(async () => app.state.pairing.issue());
    assert.equal(app.state.pairing.code, pairing.pairing_code);
    routes['/api/session/current'] = () => new Response(null, { status: 503 });
    await app.tick(4000);
    assert.equal(app.state.phase, 'serviceUnavailable');
    assert.equal(app.state.pairing.code, null);
    Object.assign(routes, gameRoutes(recovery === 'different session' ? nextGame : game));
    await app.tick(4000);
    if (recovery === 'different session') await app.confirm();
    assert.equal(app.state.desktopAllowed, true);
    assert.equal(app.state.pairing.code, recovery === 'same session' ? pairing.pairing_code : null);
    if (recovery === 'same session') assert.equal(app.state.pairing.seconds, 12);
    assert.equal(issue.mock.callCount(), 1);
  });
}

test('answer outages are not empty submissions and confirmed submissions stop polling without ending the VM', async t => {
  const routes = gameRoutes();
  const lookup = t.mock.fn(() => new Response(null, { status: 503 }));
  routes[answersPath] = lookup;
  const app = await mountSession(t, routes);
  assert.equal(lookup.mock.callCount(), 0);
  await app.confirm();
  assert.equal(app.state.pairing.status, 'unavailable');
  assert.equal(app.state.desktopAllowed, true);
  lookup.mock.mockImplementation(() => ({ submission: null }));
  await app.tick(4000);
  assert.equal(app.state.pairing.status, 'not_submitted');
  assert.equal(app.state.pairing.summary, null);
  // The EXE may lose the POST response. Only the owner's GET receipt reaches this tab.
  lookup.mock.mockImplementation(() => ({ submission }));
  await app.tick(4000);
  assert.equal(app.state.pairing.status, 'submitted');
  assert.deepEqual(app.state.pairing.summary, summary);
  await app.tick(8000);
  assert.equal(lookup.mock.callCount(), 3);
  assert.equal(app.state.desktopAllowed, true);
});

for (const change of ['tab replacement', 'lease change', 'session end', 'confirmed submission']) {
  test(`a delayed pairing response cannot restore a code after ${change}`, async t => {
    const routes = gameRoutes();
    const pending = deferred();
    routes[pairingPath] = () => pending.promise;
    const app = await mountSession(t, routes);
    await app.confirm();
    await act(async () => { app.state.pairing.issue(); });
    assert.equal(app.state.pairing.issuing, true);
    if (change === 'tab replacement') {
      await act(async () => app.state.onDesktopReplaced(game.lease_id));
      await app.connect();
    } else if (change === 'confirmed submission') {
      routes[answersPath] = { submission };
      await app.tick(4000);
      assert.equal(app.state.pairing.status, 'submitted');
    } else if (change === 'lease change') {
      Object.assign(routes, gameRoutes(nextGame));
      await app.tick(4000);
      await app.confirm();
    } else {
      routes['/api/session/end'] = () => {
        routes['/api/availability'] = ready;
        routes['/api/session/current'] = { session: null };
        return new Response(null, { status: 204 });
      };
      routes['/api/session/result'] = {
        result: { ...game, status: 'interrupted', answer_status: 'not_submitted', game_result: null },
      };
      await app.end();
      assert.equal(app.state.resultSubmission, 'not_submitted');
      assert.equal(app.state.resultSummary, null);
    }
    await act(async () => pending.resolve(Response.json(pairing, { status: 201 })));
    assert.equal(app.state.pairing.code, null);
    assert.equal(app.state.pairing.issuing, false);
  });
}

test('manual end preserves a confirmed submission even when VM restoration fails', async t => {
  const routes = gameRoutes();
  routes[answersPath] = { submission };
  routes['/api/session/end'] = () => {
    routes['/api/availability'] = { state: 'RESETTING', available: false };
    routes['/api/session/current'] = { session: null };
    return new Response(null, { status: 204 });
  };
  const app = await mountSession(t, routes);
  await app.confirm();
  assert.equal(app.state.pairing.status, 'submitted');
  await app.end();
  assert.equal(app.state.phase, 'resetting');
  routes['/api/availability'] = { state: 'ERROR', available: false };
  routes['/api/session/result'] = {
    result: { ...game, status: 'reset_failed', answer_status: 'submitted', game_result: submission },
  };
  await app.tick(4000);
  assert.equal(app.state.phase, 'resultResetFailed');
  assert.equal(app.state.resultSubmission, 'submitted');
  assert.deepEqual(app.state.resultSummary, summary);
  assert.equal(app.state.canBegin, false);
});

async function checkLostSecondStart(t, firstResultStatus) {
  const routes = gameRoutes();
  routes[answersPath] = { submission };
  routes['/api/session/end'] = () => {
    routes['/api/availability'] = ready;
    routes['/api/session/current'] = { session: null };
    return new Response(null, { status: 204 });
  };
  const firstResult = {
    result: { ...game, status: 'completed', reason: 'USER_ENDED', answer_status: 'submitted', game_result: submission },
  };
  routes['/api/session/result'] = firstResultStatus === 503 ? () => new Response(null, { status: 503 }) : firstResult;
  const app = await mountSession(t, routes);
  await app.confirm();
  await app.end();
  assert.equal(app.state.phase, firstResultStatus === 503 ? 'resultUnavailable' : 'resultSaved');
  assert.deepEqual(app.state.resultSummary, firstResultStatus === 503 ? null : summary);
  assert.equal(app.state.canBegin, true);

  // Let a poll for the first game stay in flight until the second one has finished.
  const delayed = deferred();
  const poll = t.mock.fn(() => delayed.promise);
  routes['/api/session/result'] = poll;
  await app.tick(4000);
  assert.equal(poll.mock.callCount(), 1);

  const keys = [];
  routes['/api/session/start'] = ({ headers }) => {
    keys.push(headers['Idempotency-Key']);
    routes['/api/availability'] = { state: 'PREPARING', available: false };
    routes['/api/session/current'] = () => { throw new TypeError('Network offline'); };
    throw new TypeError('202 response lost');
  };
  await app.confirm();
  await app.tick(4000);
  assert.equal(app.state.phase, 'serviceUnavailable');
  assert.equal(app.state.resultSummary, null);
  routes['/api/availability'] = ready;
  routes['/api/session/current'] = { session: null };
  routes['/api/session/result'] = {
    result: {
      ...nextGame, status: 'interrupted', reason: 'PREPARATION_TIMEOUT',
      answer_status: 'not_submitted', game_result: null,
    },
  };
  await app.tick(4000);
  function assertSecondResult() {
    assert.equal(app.state.phase, 'preparationFailed');
    assert.equal(app.state.failure, null);
    assert.equal(app.state.canBegin, true);
    assert.equal(app.state.resultReason, 'PREPARATION_TIMEOUT');
    assert.equal(app.state.resultSubmission, 'not_submitted');
    assert.equal(app.state.resultSummary, null);
  }
  assertSecondResult();
  await act(async () => delayed.resolve(firstResult));
  assertSecondResult();

  // A new poll returning a mismatched receipt cannot expose the first score either.
  const secondResult = routes['/api/session/result'];
  routes['/api/session/result'] = firstResult;
  await app.tick(4000);
  assert.equal(app.state.resultSummary, null);
  assert.equal(app.state.resultSubmission, null);
  routes['/api/session/result'] = secondResult;
  await app.tick(4000);
  assertSecondResult();
  await app.confirm();
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
}

for (const status of [200, 503]) {
  test(`a lost second start recovers its timeout after the first result returned ${status}`, t =>
    checkLostSecondStart(t, status));
}

for (const { error, saved, failedPoll } of [
  { error: 'network', saved: false },
  { error: '503', saved: true },
  { error: '503', saved: true, failedPoll: true },
]) {
  const scenario = failedPoll ? 'failed result poll then start 503' : error;
  test(`a result from another tab cannot confirm a failed start (${scenario})`, async t => {
    const routes = gameRoutes();
    const app = await mountSession(t, routes);
    await app.confirm();

    // This tab saw A active, then missed all of B except its result.
    routes['/api/availability'] = ready;
    routes['/api/session/current'] = { session: null };
    const previous = {
      result: {
        ...nextGame, status: saved ? 'completed' : 'interrupted', reason: 'USER_ENDED',
        answer_status: saved ? 'submitted' : 'not_submitted',
        game_result: saved ? {
          ...submission, ...nextGame, score: { account_protection: 40, ransomware_response: 40, total: 80, max: 100 },
        } : null,
      },
    };
    routes['/api/session/result'] = previous;
    await app.tick(4000);
    assert.equal(app.state.phase, 'resultUnavailable');
    if (failedPoll) {
      routes['/api/session/result'] = () => new Response(null, { status: 503 });
      await app.tick(4000);
      routes['/api/session/result'] = previous;
    }

    const keys = [];
    routes['/api/session/start'] = ({ headers }) => {
      keys.push(headers['Idempotency-Key']);
      if (keys.length === 2) {
        // The retry reaches the server, but we miss C's start and preparation.
        routes['/api/session/current'] = () => { throw new TypeError('Network offline'); };
        throw new TypeError('202 response lost');
      }
      if (error === 'network') throw new TypeError('Request lost');
      return Response.json({ error: { code: 'DATABASE_UNAVAILABLE' } }, { status: 503 });
    };
    await app.confirm();
    assert.equal(app.state.failure, 'startFailed');
    await app.tick(4000);
    assert.equal(app.state.failure, 'startFailed');
    assert.equal(app.state.phase, 'resultUnavailable');
    assert.equal(app.state.resultSubmission, null);
    assert.equal(app.state.resultSummary, null);
    await app.confirm();
    assert.equal(keys.length, 2);
    assert.ok(keys[0]);
    assert.equal(keys[1], keys[0]);
    assert.equal(app.state.phase, 'serviceUnavailable');

    routes['/api/session/current'] = { session: null };
    routes['/api/session/result'] = {
      result: {
        ...game, session_id: crypto.randomUUID(), lease_id: crypto.randomUUID(),
        status: 'interrupted', reason: 'PREPARATION_TIMEOUT', answer_status: 'not_submitted', game_result: null,
      },
    };
    await app.tick(4000);
    assert.equal(app.state.phase, 'preparationFailed');
    assert.equal(app.state.failure, null);
    assert.equal(app.state.resultSubmission, 'not_submitted');
    assert.equal(app.state.resultSummary, null);
    await app.confirm();
    assert.equal(keys.length, 3);
    assert.notEqual(keys[2], keys[1]);
  });
}

test('a submission conflict rechecks the receipt and supersedes an older empty lookup', async t => {
  const routes = gameRoutes();
  const stale = deferred();
  const latest = deferred();
  const issue = t.mock.fn(() => Response.json({ error: { code: 'RESULT_ALREADY_SUBMITTED' } }, { status: 409 }));
  routes[pairingPath] = issue;
  const app = await mountSession(t, routes);
  await app.confirm();
  routes[answersPath] = () => stale.promise;
  await app.tick(4000);
  routes[answersPath] = () => latest.promise;
  await act(async () => app.state.pairing.issue());
  await act(async () => stale.resolve({ submission: null }));
  assert.equal(app.state.pairing.status, 'checking');
  await act(async () => app.state.pairing.issue());
  assert.equal(issue.mock.callCount(), 1);
  await act(async () => latest.resolve({ submission }));
  assert.equal(app.state.pairing.status, 'submitted');
});

test('an expired session can confirm its own answers when another participant already has the VM', async t => {
  const routes = gameRoutes();
  const app = await mountSession(t, routes);
  await app.confirm();
  routes['/api/session/current'] = { session: null };
  routes['/api/availability'] = { state: 'RESETTING', available: false };
  await app.tick(4000);
  const result = {
    ...game, status: 'completed', reason: 'SESSION_EXPIRED', answer_status: 'submitted',
    game_result: submission,
  };
  routes['/api/session/result'] = { result };
  routes['/api/availability'] = active;
  await app.tick(4000);
  assert.equal(app.state.phase, 'busy');
  assert.equal(app.state.canBegin, false);
  assert.equal(app.state.resultSubmission, 'submitted');
  assert.deepEqual(app.state.resultSummary, summary);
  assert.equal(app.state.resultReason, 'SESSION_EXPIRED');
  const other = { ...game, lease_id: 'other' };
  routes['/api/session/result'] = {
    result: { ...result, ...other, game_result: { ...submission, ...other } },
  };
  await app.tick(4000);
  assert.equal(app.state.resultSubmission, null);
  assert.equal(app.state.resultSummary, null);
});

test('lost issuance clears the old code, rate limiting does not retry or cancel a valid one', async t => {
  const routes = gameRoutes();
  routes[pairingPath] = pairing;
  const app = await mountSession(t, routes);
  await app.confirm();
  await act(async () => app.state.pairing.issue());
  routes[pairingPath] = () => Response.json({ error: { code: 'RATE_LIMITED' } }, { status: 429 });
  await act(async () => app.state.pairing.issue());
  assert.equal(app.state.pairing.error, 'rateLimited');
  assert.equal(app.state.pairing.code, pairing.pairing_code);
  const failed = t.mock.fn(() => { throw new TypeError('Lost response'); });
  routes[pairingPath] = failed;
  await act(async () => app.state.pairing.issue());
  assert.equal(app.state.pairing.error, 'issueFailed');
  assert.equal(app.state.pairing.code, null);
  await app.tick(8000);
  assert.equal(failed.mock.callCount(), 1);
});
