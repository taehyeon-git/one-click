import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchAnswerStatus, issueAnswerCode, resultAnswerStatus } from '../src/experience/sessionApi.js';

const session = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  leaseId: '22222222-2222-4222-8222-222222222222',
  contractVersion: 'incident-response.v1',
  csrfToken: 'test',
};
const identity = {
  session_id: session.sessionId, lease_id: session.leaseId, contract_version: session.contractVersion,
};
const pairing = {
  ...identity, pairing_code: '7K2MX9Q4RC6D', pairing_expires_at: '2027-01-01T09:01:00Z',
};
const submitted = { ...identity, status: 'submitted' };
const scored = {
  ...submitted, source: 'guide_choices', ending_id: 'END_02', ending_stage_id: '30',
  score: { total: 90, max: 100, account_protection: 50, ransomware_response: 40 },
};

test('pairing sends only the current session, lease and contract with browser authentication', async t => {
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/session/answer-pairings');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['X-CSRF-Token'], session.csrfToken);
    assert.deepEqual(JSON.parse(options.body), identity);
    return Response.json(pairing, { status: 201 });
  });
  assert.deepEqual(await issueAnswerCode(session), {
    code: pairing.pairing_code, expiresAt: pairing.pairing_expires_at,
  });
});

test('incomplete credentials and unpinned sessions cannot rotate a code', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(pairing));
  for (const change of [{ sessionId: null }, { leaseId: '' }, { contractVersion: null }, { csrfToken: '' }]) {
    await assert.rejects(issueAnswerCode({ ...session, ...change }));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('pairing rejects other leases, wrong versions, invalid codes and invalid UTC dates', async t => {
  let changed;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...pairing, ...changed }));
  for (changed of [
    { session_id: 'other' }, { lease_id: 'other' }, { contract_version: 'incident-response.v2' },
    { pairing_code: '12345678901I' }, { pairing_code: '12345678901' }, { pairing_code: 123456789012 },
    { pairing_expires_at: null }, { pairing_expires_at: '2027-01-01T09:01:00' },
    { pairing_expires_at: '2027-14-01T09:01:00Z' }, { pairing_expires_at: '2027-02-30T09:01:00Z' },
  ]) {
    await assert.rejects(issueAnswerCode(session), /Invalid pairing response/);
  }
});

test('pairing preserves the server error code without retrying the mutation', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 'RATE_LIMITED' } }, { status: 429 }));
  await assert.rejects(issueAnswerCode(session), { code: 'RATE_LIMITED', status: 429 });
  assert.equal(fetch.mock.callCount(), 1);
});

test('owner lookup preserves status-only receipts and distinguishes null from unknown', async t => {
  let data = { submission: null };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, `/api/session/answers?session_id=${session.sessionId}`);
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'same-origin');
    assert.deepEqual(options.headers, {});
    return Response.json(data);
  });
  assert.deepEqual(await fetchAnswerStatus(session), { status: 'not_submitted', summary: null });
  data = { submission: submitted };
  assert.deepEqual(await fetchAnswerStatus(session), { status: 'submitted', summary: null });
  for (const submission of [undefined, identity, { ...submitted, lease_id: 'other' },
    { ...submitted, session_id: 'other' }, { ...submitted, contract_version: 'other' }]) {
    data = { submission };
    await assert.rejects(fetchAnswerStatus(session), /Invalid submission response/);
  }
});

test('active and ended sessions expose only the server score and ending for the same receipt', async t => {
  let submission = { ...scored, answers: { '11': [2] }, question_results: {} };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ submission }));
  const expected = { status: 'submitted', summary: { total: 90, max: 100, endingId: 'END_02' } };
  assert.deepEqual(await fetchAnswerStatus(session), expected);
  for (const status of ['completed', 'reset_failed']) {
    const result = { ...identity, status, answer_status: 'submitted', game_result: submission };
    assert.deepEqual(resultAnswerStatus(result), expected);
    assert.equal(resultAnswerStatus({ ...result, session_id: 'another' }), null);
  }
  for (const total of [0, 100]) {
    submission = { ...submitted, score: { total, max: 100 }, ending_id: 'END_05' };
    assert.deepEqual(await fetchAnswerStatus(session), {
      status: 'submitted', summary: { total, max: 100, endingId: 'END_05' },
    });
  }
});

test('invalid summary fields never hide a valid submission or become a score', async t => {
  let submission;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ submission }));
  const expected = { status: 'submitted', summary: null };
  for (const change of [
    { score: null }, { score: { max: 100 } }, { score: { max: 100, total: '90' } },
    { score: { max: 90, total: 90 } }, { score: { max: 100, total: 95 } },
    { score: { max: 100, total: -10 } }, { score: { max: 100, total: 110 } },
    { score: { ...scored.score, total: 80 } }, { score: { ...scored.score, account_protection: 60, ransomware_response: 30 } },
    { ending_id: 'END_06' }, { ending_id: 'constructor' }, { ending_id: ['END_02'] },
    { ending_id: undefined }, { ending_stage_id: '29' }, { source: 'unknown' },
  ]) {
    submission = { ...scored, ...change };
    assert.deepEqual(await fetchAnswerStatus(session), expected);
    assert.deepEqual(resultAnswerStatus({
      ...identity, status: 'completed', answer_status: 'submitted', game_result: submission,
    }), expected);
  }
});

test('restoration success and failure are independent of submission status', () => {
  const saved = { ...identity, status: 'completed', answer_status: 'submitted', game_result: submitted };
  const missing = { ...identity, status: 'interrupted', answer_status: 'not_submitted', game_result: null };
  for (const result of [saved, missing]) {
    const expected = { status: result.answer_status, summary: null };
    assert.deepEqual(resultAnswerStatus(result), expected);
    assert.deepEqual(resultAnswerStatus({ ...result, status: 'reset_failed' }), expected);
  }
  for (const result of [null, { status: 'completed' }, { ...saved, game_result: null },
    { ...saved, lease_id: 'other' }, { ...saved, scoring_pending: true },
    { ...missing, game_result: submitted }, { ...missing, game_result: undefined },
    { ...missing, status: 'completed' }]) {
    assert.equal(resultAnswerStatus(result), null);
  }
});
