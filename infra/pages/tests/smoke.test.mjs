import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatReport, main, parseArgs, runSmoke, validateOrigin } from '../smoke.mjs';

const ORIGIN = 'https://one-click-lcf.pages.dev';
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
// Production index.html emitted by the current Vite frontend build. Asset hashes
// may change without changing the entrypoint contract.
const FRONTEND_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#020203" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <title>ONECLICK</title>
    <script type="module" crossorigin src="/assets/index-kYnrT0qE.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-OdKnc567.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

function healthyFetch({ state = 'READY', available = true, calls = [], rootHtml = FRONTEND_HTML } = {}) {
  return async (url, init) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    if (path === '/') return new Response(rootHtml, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    let status = 200;
    let body = { state, available };
    const headers = { ...JSON_HEADERS };
    if (init.headers.Origin) {
      status = 403;
      body = { error: { code: 'ORIGIN_FORBIDDEN' } };
    } else if (init.method === 'OPTIONS') {
      status = 405;
      body = { error: { code: 'METHOD_NOT_ALLOWED' } };
      headers.Allow = 'GET';
    } else if (path === '/api/__pages_smoke_not_found__') {
      status = 404;
      body = { error: { code: 'NOT_FOUND' } };
    } else if (path === '/ws/desktop') {
      status = 400;
      body = { error: { code: 'WEBSOCKET_REQUIRED' } };
    }
    return Response.json(body, { status, headers });
  };
}

function smoke(fetchImpl, options = {}) {
  return runSmoke({ origin: ORIGIN, fetchImpl, attempts: 1, ...options });
}

function replaceAvailability(response) {
  const fallback = healthyFetch();
  return (url, init) => new URL(url).pathname === '/api/availability' &&
    init.method === 'GET' && !init.headers.Origin ? response() : fallback(url, init);
}

test('CLI requires one canonical public HTTPS origin and rejects credentials or ambiguous URLs', () => {
  assert.equal(validateOrigin(ORIGIN), ORIGIN);
  assert.deepEqual(parseArgs([`--origin=${ORIGIN}`, '--require-ready']), { origin: ORIGIN, requireReady: true, json: false });
  assert.deepEqual(parseArgs(['--json', `--origin=${ORIGIN}`]), { origin: ORIGIN, requireReady: false, json: true });
  for (const value of [
    undefined, 'http://one-click-lcf.pages.dev', `${ORIGIN}/`, `${ORIGIN}/path`, `${ORIGIN}?token=secret`,
    `${ORIGIN}#token`, 'https://secret:password@one-click-lcf.pages.dev', `${ORIGIN}:443`,
    `${ORIGIN}:8443`, 'https://localhost', 'https://example.localhost', 'https://127.0.0.1',
    'https://[::1]', 'https://192.168.1.2', 'https://pages-smoke.invalid', 'https://test.local',
    'https://UPPER.pages.dev',
  ]) assert.throws(() => validateOrigin(value), /Expected a canonical HTTPS origin/);
  for (const args of [
    [], [`--origin=${ORIGIN}`, `--origin=${ORIGIN}`], [`--origin=${ORIGIN}`, '--token=secret'],
    [`--origin=${ORIGIN}`, '--json', '--json'], [`--origin=${ORIGIN}`, '--require-ready', '--require-ready'],
  ]) {
    assert.throws(() => parseArgs(args));
  }
});

test('JSON evidence preserves success, route-only readiness, and failed readiness exit codes', async () => {
  for (const [state, available, requireReady, expectedExit] of [
    ['READY', true, false, 0], ['READY', true, true, 0],
    ['ACTIVE', false, false, 0], ['RESETTING', false, true, 1], ['READY', false, true, 1],
  ]) {
    const stdout = [];
    const stderr = [];
    const calls = [];
    const args = [`--origin=${ORIGIN}`, '--json', ...(requireReady ? ['--require-ready'] : [])];
    const exitCode = await main(args, {
      attempts: 1, fetchImpl: healthyFetch({ state, available, calls }),
      stdout: line => stdout.push(line), stderr: line => stderr.push(line),
    });
    assert.equal(exitCode, expectedExit);
    assert.equal(stdout.length, 1);
    assert.deepEqual(stderr, []);
    const report = JSON.parse(stdout[0]);
    assert.equal(report.schema_version, 1);
    assert.equal(new Date(report.checked_at).toISOString(), report.checked_at);
    assert.equal(report.origin, ORIGIN);
    assert.equal(report.require_ready, requireReady);
    assert.equal(report.ok, expectedExit === 0);
    assert.equal(report.ready, available);
    assert.deepEqual(report.availability, { state, available });
    assert.equal(report.attempts, 1);
    assert.equal(report.checks.length, 6);
    assert.equal(calls.length, 6);
    assert.ok(calls.every(({ init }) => ['GET', 'OPTIONS'].includes(init.method)));
  }
});

test('JSON evidence excludes sensitive data on success, HTTP failure, timeout, and malformed responses', async () => {
  const secret = 'PRIVATE-participant-input-token';
  const cases = [
    [1, () => new Response(secret, { status: 502, headers: { 'Set-Cookie': secret } })],
    [1, () => Response.json({ state: secret, available: false }, { headers: JSON_HEADERS })],
    [0, () => Response.json({ state: 'READY', available: true, private_input: secret }, {
      headers: { ...JSON_HEADERS, 'Set-Cookie': secret, 'X-Private': secret },
    })],
    [1, () => new Response(null, { status: 302, headers: { Location: `https://private.example/?token=${secret}` } })],
    [1, () => { throw new Error(secret); }],
    [1, () => new Promise(() => {})],
  ];
  for (const [expectedExit, response] of cases) {
    const stdout = [];
    const exitCode = await main([`--origin=${ORIGIN}`, '--json'], {
      attempts: 1, timeoutMs: 15, fetchImpl: replaceAvailability(response),
      stdout: line => stdout.push(line), stderr: () => assert.fail('Valid configuration must produce JSON'),
    });
    assert.equal(exitCode, expectedExit);
    assert.equal(stdout.length, 1);
    const report = JSON.parse(stdout[0]);
    assert.equal(report.ok, expectedExit === 0);
    assert.equal(report.checks.length, 6);
    assert.ok(report.checks.filter(check => check.name !== 'availability').every(check => check.ok));
    assert.doesNotMatch(stdout[0], new RegExp(secret));
    assert.doesNotMatch(stdout[0], /private_input|Set-Cookie|X-Private|Location|private\.example/);
  }
  const errors = [];
  assert.equal(await main(['--json', `--origin=https://user:${secret}@one-click-lcf.pages.dev`], {
    stdout: () => assert.fail('Invalid credentials must not appear in an evidence document'),
    stderr: line => errors.push(line),
  }), 1);
  assert.doesNotMatch(errors.join('\n'), new RegExp(secret));
});

test('all probes are read-only, same-origin, unauthenticated, and refuse redirect following', async () => {
  const calls = [];
  const report = await smoke(healthyFetch({ calls }));
  assert.equal(report.ok, true);
  assert.equal(report.ready, true);
  assert.equal(calls.length, 6);
  assert.deepEqual(new Set(calls.map(call => call.init.method)), new Set(['GET', 'OPTIONS']));
  for (const { url, init } of calls) {
    assert.equal(new URL(url).origin, ORIGIN);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.body, undefined);
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(Object.keys(init.headers).filter(name => name !== 'Accept' && name !== 'Origin'), []);
    assert.doesNotMatch(url, /browser-session|session\/start|desktop-access|heartbeat|session\/end/);
  }
});

test('the static root accepts the production frontend and equivalent HTML attribute syntax', async () => {
  for (const rootHtml of [
    FRONTEND_HTML,
    `<!doctype html><HTML><head>
      <SCRIPT crossorigin src='/assets/index-nextHash.js' TYPE='module'></SCRIPT>
      </head><body><div class='app' data-note='mount > div' id='root'></div></body></HTML>`,
    '<!doctype html><html><body><div id=root></div><script src=/assets/index-nextHash.js type=module></script></body></html>',
  ]) {
    for (const requireReady of [false, true]) {
      const report = await smoke(healthyFetch({ rootHtml }), { requireReady });
      assert.equal(report.ok, true);
    }
  }
});

test('the static root rejects HTML without both frontend entrypoint markers in either readiness mode', async t => {
  const cases = [
    ['empty document', '<html></html>'],
    ['maintenance document', '<html><body><h1>Maintenance</h1><p>Try again later.</p></body></html>'],
    ['root mount only', '<html><body><div id="root"></div></body></html>'],
    ['module entry only', '<html><body><script type="module" src="/assets/index-hash.js"></script></body></html>'],
    ['commented markers', '<html><!-- <div id="root"></div><script type="module" src="/assets/index-hash.js"></script> --></html>'],
    ['mount inside script text', '<html><script type="module" src="/assets/index-hash.js"></script><script>const example = \'<div id="root"></div>\';</script></html>'],
    ['mount inside textarea text', '<html><textarea><div id="root"></div></textarea><script type="module" src="/assets/index-hash.js"></script></html>'],
    ['inert template markers', '<html><template><div id="root"></div><script type="module" src="/assets/index-hash.js"></script></template></html>'],
    ['mount text inside an attribute', '<html><p title=\'<div id="root"></div>\'>Maintenance</p><script type="module" src="/assets/index-hash.js"></script></html>'],
    ['inline module only', '<html><div id="root"></div><script type="module">console.log("maintenance")</script></html>'],
    ['empty module source', '<html><div id="root"></div><script type="module" src=" "></script></html>'],
    ['non-module script', '<html><div id="root"></div><script src="/assets/index-hash.js"></script></html>'],
  ];
  for (const [name, rootHtml] of cases) {
    for (const requireReady of [false, true]) {
      await t.test(`${name}; requireReady=${requireReady}`, async () => {
        const report = await smoke(healthyFetch({ rootHtml }), { requireReady });
        assert.equal(report.ok, false);
        assert.equal(report.checks[0].ok, false);
        assert.equal(report.checks[0].problem, 'expected the ONECLICK frontend entrypoint');
        assert.ok(report.checks.slice(1).every(check => check.ok));
      });
    }
  }
});

test('busy and resetting routes are healthy while --require-ready fails without acquiring a lease', async () => {
  for (const state of ['PREPARING', 'ACTIVE', 'RESETTING', 'ERROR', 'READY']) {
    const report = await smoke(healthyFetch({ state, available: false }));
    assert.equal(report.ok, true, state);
    assert.equal(report.ready, false, state);
    const readyReport = await smoke(healthyFetch({ state, available: false }), { requireReady: true });
    assert.equal(readyReport.ok, false, state);
    assert.match(formatReport(readyReport), /VM is not ready for a participant/);
  }
});

test('availability requires a known state, boolean availability, and READY for allocation', async () => {
  for (const payload of [
    null, [], { available: true }, { state: 'UNKNOWN', available: false },
    { state: 'READY', available: 'true' }, { state: 'ACTIVE', available: true },
    { state: 'ERROR', available: true }, { error: { code: 'VM_UNAVAILABLE' } },
  ]) {
    const report = await smoke(replaceAvailability(() => Response.json(payload, { headers: JSON_HEADERS })));
    assert.equal(report.ok, false, JSON.stringify(payload));
    assert.equal(report.availability, undefined);
  }
});

test('status, HTML/JSON types, documents, cache policy, methods and error codes are enforced', async () => {
  const cases = [
    { path: '/', response: () => new Response('<html></html>', { status: 503, headers: { 'Content-Type': 'text/html' } }) },
    { path: '/', response: () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }) },
    { path: '/', response: () => new Response('plain text', { headers: { 'Content-Type': 'text/html' } }) },
    { path: '/api/availability', response: () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) },
    { path: '/api/availability', response: () => new Response('not json', { headers: JSON_HEADERS }) },
    { path: '/api/availability', response: () => Response.json({ state: 'READY', available: true }) },
    { path: '/api/availability', method: 'OPTIONS', response: () => Response.json({ error: { code: 'METHOD_NOT_ALLOWED' } }, { status: 405, headers: JSON_HEADERS }) },
    { path: '/ws/desktop', response: () => Response.json({ error: { code: 'OTHER' } }, { status: 400, headers: JSON_HEADERS }) },
  ];
  for (const item of cases) {
    const fallback = healthyFetch();
    const report = await smoke((url, init) =>
      new URL(url).pathname === item.path && init.method === (item.method ?? 'GET') && !init.headers.Origin
        ? item.response() : fallback(url, init));
    assert.equal(report.ok, false, `${item.path} ${item.method ?? 'GET'}`);
  }
});

test('redirects fail without visiting or displaying their destinations', async () => {
  const secret = 'secret-in-redirect';
  const report = await smoke(replaceAvailability(() => new Response(null, {
    status: 302, headers: { Location: `https://private.example/?token=${secret}` },
  })));
  assert.equal(report.ok, false);
  assert.match(formatReport(report), /redirect refused/);
  assert.doesNotMatch(formatReport(report), new RegExp(secret));
});

test('the deadline bounds a fetch even when an injected transport ignores cancellation', async () => {
  const signals = [];
  const report = await smoke((_url, init) => {
    signals.push(init.signal);
    return new Promise(() => {});
  }, { timeoutMs: 15 });
  assert.equal(report.ok, false);
  assert.ok(report.checks.every(check => check.problem === 'request timed out'));
  assert.ok(signals.every(signal => signal.aborted));
});

test('the deadline also covers a stalled response body', async () => {
  const report = await smoke(replaceAvailability(() => new Response(new ReadableStream({
    pull() { return new Promise(() => {}); },
  }), { headers: JSON_HEADERS })), { timeoutMs: 15 });
  assert.equal(report.ok, false);
  assert.equal(report.checks[1].problem, 'request timed out');
});

test('oversized response bodies fail without rendering their content', async () => {
  const report = await smoke(replaceAvailability(() => new Response('x'.repeat(16 * 1024 + 1), {
    headers: JSON_HEADERS,
  })));
  assert.equal(report.ok, false);
  assert.equal(report.checks[1].problem, 'response exceeded size limit');

  const htmlReport = await smoke(healthyFetch({ rootHtml: FRONTEND_HTML + 'x'.repeat(256 * 1024) }));
  assert.equal(htmlReport.ok, false);
  assert.equal(htmlReport.checks[0].problem, 'response exceeded size limit');
});

test('bounded retries tolerate propagation and stop after success or the configured limit', async () => {
  let requests = 0;
  const delays = [];
  const fallback = healthyFetch();
  const report = await smoke((url, init) => {
    requests += 1;
    return requests <= 6 ? new Response(null, { status: 503 }) : fallback(url, init);
  }, { attempts: 3, retryDelayMs: 2, sleep: async ms => { delays.push(ms); } });
  assert.equal(report.ok, true);
  assert.equal(report.attempts, 2);
  assert.equal(requests, 12);
  assert.deepEqual(delays, [2]);

  requests = 0;
  const failure = await smoke(async () => {
    requests += 1;
    throw new Error('private upstream details');
  }, { attempts: 3, retryDelayMs: 0, sleep: async () => {} });
  assert.equal(failure.ok, false);
  assert.equal(failure.attempts, 3);
  assert.equal(requests, 18);
  await assert.rejects(() => smoke(healthyFetch(), { attempts: 4 }), /Invalid smoke-check limits/);
});

test('reports and CLI errors exclude response bodies, credentials, headers and transport details', async () => {
  const secret = 'SENSITIVE-cookie-token-password';
  const output = [];
  const exitCode = await main([`--origin=${ORIGIN}`], {
    attempts: 1, stdout: line => output.push(line), stderr: line => output.push(line),
    fetchImpl: replaceAvailability(() => Response.json({
      state: secret, available: false, error: { message: secret },
    }, { headers: { ...JSON_HEADERS, 'Set-Cookie': secret, 'X-Private': secret } })),
  });
  assert.equal(exitCode, 1);
  assert.doesNotMatch(output.join('\n'), new RegExp(secret));

  const htmlFailure = await smoke(healthyFetch({ rootHtml: `<html><body>${secret}</body></html>` }));
  assert.equal(htmlFailure.ok, false);
  assert.doesNotMatch(formatReport(htmlFailure), new RegExp(secret));

  const failed = await smoke(async () => { throw new Error(secret); });
  assert.doesNotMatch(formatReport(failed), new RegExp(secret));
  assert.ok(failed.checks.every(check => check.problem === 'request failed'));
  output.length = 0;
  assert.equal(await main([`--origin=https://user:${secret}@one-click-lcf.pages.dev`], {
    stdout: line => output.push(line), stderr: line => output.push(line),
  }), 1);
  assert.doesNotMatch(output.join('\n'), new RegExp(secret));
});
