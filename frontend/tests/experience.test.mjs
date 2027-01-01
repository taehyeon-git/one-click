import assert from 'node:assert/strict';
import test from 'node:test';
import { attachDesktop, fitDesktop } from '../src/experience/desktopClient.js';
import { desktopUrl, fetchResult, fetchSession, request } from '../src/experience/sessionApi.js';
import { canStart, experiencePhase, remainingSeconds } from '../src/experience/sessionState.js';
import {
  readEntryConsent, readRestoringStatus, readVmConsent,
  saveEntryConsent, saveRestoringStatus, saveVmConsent,
} from '../src/shared/tabSession.js';
import { translations } from '../src/shared/translations.js';

const ready = { state: 'READY', available: true };
const active = {
  availability: { state: 'ACTIVE', available: false },
  session: { status: 'ACTIVE', lease_id: 'current' },
  remaining: 60,
};

test('only a free VM can start, and only its participant sees preparation or the desktop', () => {
  assert.equal(experiencePhase({ availability: ready }), 'available');
  assert.equal(canStart('available', ready), true);
  assert.equal(canStart('available', { ...ready, available: false }), false);
  for (const state of ['PREPARING', 'ACTIVE']) {
    const availability = { state, available: false };
    assert.equal(experiencePhase({ availability, session: null }), 'busy');
    assert.equal(canStart('busy', availability), false);
  }
  assert.equal(experiencePhase({ session: { status: 'PREPARING', lease_id: 'current' }, remaining: null }), 'preparing');
  assert.equal(experiencePhase(active), 'active');
});

test('server expiry and a confirmed end stop desktop access without releasing the VM', () => {
  const expiry = '2027-01-01T09:05:00Z';
  const end = Date.parse(expiry);
  assert.equal(remainingSeconds(expiry, end - 300000), 300);
  assert.equal(remainingSeconds(expiry, end - 1), 1);
  assert.equal(remainingSeconds(expiry, end), 0);
  assert.equal(remainingSeconds(expiry, end + 1000), 0);
  assert.equal(remainingSeconds(null, end), null);
  assert.equal(experiencePhase({ ...active, remaining: null }), 'serviceUnavailable');
  assert.equal(experiencePhase({ ...active, remaining: 0 }), 'expired');
  assert.equal(experiencePhase({ ...active, endedLeaseId: 'current' }), 'ending');
  assert.equal(experiencePhase({ ...active, endedLeaseId: 'previous' }), 'active');
});

test('initial RESETTING waits for the VM, only a participant sees restoration after use', () => {
  const initial = { availability: { state: 'RESETTING', available: false }, session: null };
  assert.equal(experiencePhase(initial), 'waiting');
  assert.equal(experiencePhase({ ...initial, lastSessionStatus: 'PREPARING' }), 'waiting');
  assert.equal(canStart('waiting', ready), false);
  for (const lastSessionStatus of ['ACTIVE', 'ENDED', 'EXPIRED', 'RESETTING']) {
    assert.equal(experiencePhase({ ...initial, lastSessionStatus }), 'resetting');
    assert.equal(experiencePhase({ availability: ready, lastSessionStatus }), 'available');
  }
  assert.equal(experiencePhase({ ...initial, session: { status: 'RESETTING' } }), 'resetting');
});

test('restoration and VM errors take precedence over stale session data and block restarts', () => {
  for (const [state, phase] of [['RESETTING', 'resetting'], ['ERROR', 'vmError']]) {
    const availability = { state, available: false };
    assert.equal(experiencePhase({ ...active, availability }), phase);
    assert.equal(canStart(phase, ready), false);
    assert.equal(canStart('resultSaved', availability), false);
  }
});

test('recorded and interrupted sessions can restart once ready, failed restoration cannot', () => {
  for (const [status, phase, restart] of [
    ['completed', 'resultSaved', true],
    ['interrupted', 'resultInterrupted', true],
    ['reset_failed', 'resultResetFailed', false],
  ]) {
    assert.equal(experiencePhase({ availability: ready, result: { status } }), phase);
    assert.equal(canStart(phase, ready), restart);
    assert.equal(canStart(phase, active.availability), false);
  }
  assert.equal(experiencePhase({ availability: ready, result: { status: 'interrupted', reason: 'RECONNECT_TIMEOUT' } }),
    'resultConnectionTimeout');
  assert.equal(canStart('resultConnectionTimeout', ready), true);
});

test('Korean and English provide state labels, next steps and touch instructions', () => {
  for (const [lang, touch] of [['ko', /탭.*길게/], ['en', /tap.*hold/i]]) {
    const copy = translations[lang].experience;
    for (const phase of ['serviceChecking', 'serviceUnavailable', 'waiting', 'available', 'busy', 'starting',
      'preparing', 'connecting', 'reconnecting', 'active', 'ending', 'expired', 'resetting',
      'vmError', 'resultSaved', 'resultInterrupted', 'resultConnectionTimeout',
      'resultResetFailed', 'replaced', 'preparationFailed']) {
      assert.match(copy[phase], /\S/, `${lang}.${phase}`);
      assert.match(copy.help[phase], /\S/, `${lang}.help.${phase}`);
    }
    assert.match(copy.touch, touch);
    assert.match(copy.practiceOnly, /\S/);
    assert.match(copy.hiddenSessionNotice, /\S/);
    assert.notEqual(copy.help.resultConnectionTimeout, copy.help.resultInterrupted);
    assert.match(copy.reconnectHere, /\S/);
  }
});

test('save instructions match the game buttons and distinguish unknown from unsaved results', () => {
  for (const [lang, connect, reconnect, submit] of [
    ['ko', '회차 연결', '다시 연결', '최종 제출'],
    ['en', 'Connect', 'Reconnect', 'Submit answers'],
  ]) {
    const { pairing } = translations[lang].experience;
    const [link, enter, save] = pairing.codeSteps;
    for (const action of [connect, reconnect]) {
      assert.ok(link.includes(action));
      assert.ok(pairing.replaceNote.includes(action));
    }
    assert.match(enter, /12/);
    assert.ok(save.includes(submit));
    assert.notEqual(pairing.showCode, pairing.close);
    assert.notEqual(pairing.endUnsavedTitle, pairing.endTitle);
    assert.notEqual(pairing.endUnsaved, pairing.endAnyway);
    assert.notEqual(pairing.endUnsubmitted, pairing.endUnknown);
  }
});

test('both result pages include navigation and safety guidance in each language', () => {
  for (const { experience: { result } } of Object.values(translations)) {
    const { guide, showGuide, backToResult } = result;
    for (const label of [showGuide, backToResult, guide.title, guide.prevent, guide.respond, guide.report]) {
      assert.match(label, /\S/);
    }
    assert.notEqual(showGuide, backToResult);
    assert.match(guide.helpline, /\b118\b/);
    for (const topic of [guide.keylogger, guide.ransomware]) {
      assert.match(topic.title, /\S/);
      assert.match(topic.prevent, /\S/);
      assert.match(topic.respond, /\S/);
    }
  }
});

test('the 1024×768 desktop fits a 1280×720 window and adapts to toolbar and resolution changes', t => {
  const canvas = { width: 1024, height: 768 };
  const toolbar = { offsetHeight: 52 };
  const stage = {
    style: {}, clientTop: 1, clientLeft: 1,
    querySelector: () => toolbar,
    getBoundingClientRect: () => ({ top: -100, bottom: 604 }),
    scrollIntoView: t.mock.fn(),
  };
  let currentCanvas = canvas;
  const screen = { parentElement: stage, querySelector: () => currentCanvas, style: {} };
  let resize, toolbarResize, frame;
  const disconnect = t.mock.fn();
  globalThis.window = Object.assign(new EventTarget(), {
    innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame(callback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = null; },
  });
  globalThis.ResizeObserver = class {
    constructor(callback) { toolbarResize = callback; }
    observe(target) { assert.equal(target, toolbar); }
    disconnect = disconnect;
  };
  globalThis.MutationObserver = class {
    constructor(callback) { resize = callback; }
    observe(target, options) {
      assert.equal(target, currentCanvas);
      assert.deepEqual(options.attributeFilter, ['width', 'height']);
    }
    disconnect = disconnect;
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.MutationObserver;
    delete globalThis.ResizeObserver;
  });

  const stop = fitDesktop(screen);
  assert.equal(stage.style.maxWidth, '868px');
  assert.deepEqual(screen.style, { aspectRatio: '1024 / 768', minHeight: '0' });
  assert.equal(stage.scrollIntoView.mock.callCount(), 1);
  stage.getBoundingClientRect = () => ({ top: 8, bottom: 712 });
  toolbar.offsetHeight = 70;
  toolbarResize();
  frame();
  assert.equal(stage.style.maxWidth, '844px');
  window.innerHeight = 600;
  window.dispatchEvent(new Event('resize'));
  stage.getBoundingClientRect = () => ({ top: 8, bottom: 592 });
  frame();
  assert.equal(stage.style.maxWidth, '684px');
  assert.equal(stage.scrollIntoView.mock.callCount(), 1);
  canvas.height = 0;
  resize();
  frame();
  assert.equal(screen.style.aspectRatio, '1024 / 768');
  Object.assign(canvas, { width: 1280, height: 720 });
  resize();
  frame();
  assert.equal(screen.style.aspectRatio, '1280 / 720');
  assert.equal(stage.style.maxWidth, '912px');
  resize();
  stop();
  window.dispatchEvent(new Event('resize'));
  assert.equal(frame, null);
  assert.equal(disconnect.mock.callCount(), 2);
  assert.equal(stage.style.maxWidth, '');
  assert.deepEqual(screen.style, { aspectRatio: '', minHeight: '' });

  // A disconnected noVNC session replaces the canvas. The reconnecting →
  // active state transition must start a fresh fit against that new element.
  currentCanvas = { width: 1280, height: 720 };
  const stopAfterReconnect = fitDesktop(screen);
  assert.equal(screen.style.aspectRatio, '1280 / 720');
  assert.equal(stage.style.maxWidth, '912px');
  stopAfterReconnect();
  assert.equal(disconnect.mock.callCount(), 4);
});

function mockDesktop(t) {
  const original = globalThis.WebSocket;
  let socket;
  let client;
  globalThis.WebSocket = class extends EventTarget {
    static CLOSING = 2;
    readyState = 0;
    constructor(url, protocols) {
      super();
      assert.deepEqual(protocols, ['binary']);
      socket = this;
    }
    close(code = 1000) {
      this.readyState = 3;
      this.dispatchEvent(Object.assign(new Event('close'), { code }));
    }
  };
  t.after(() => { globalThis.WebSocket = original; });

  class RFB extends EventTarget {
    constructor(target, channel) {
      super();
      client = this;
      assert.equal(channel, socket);
      // Like noVNC, only expose the clean flag on disconnect.
      channel.addEventListener('close', () => this.disconnect());
    }
    disconnect() {
      this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean: false } }));
    }
  }
  const statuses = [];
  return {
    start: (Client = RFB) => attachDesktop(Client, {}, 'wss://example.test/', {}, status => statuses.push(status)),
    get socket() { return socket; },
    get client() { return client; },
    statuses,
  };
}

test('only native 4001 stops retries, including before the RFB handshake completes', t => {
  const desktop = mockDesktop(t);
  desktop.start();
  desktop.socket.close(4001);
  desktop.start();
  desktop.client.dispatchEvent(new Event('connect'));
  desktop.socket.close(4001);
  for (const code of [1000, 1006]) {
    desktop.start();
    desktop.socket.close(code);
  }
  assert.deepEqual(desktop.statuses, ['replaced', 'connected', 'replaced', 'disconnected', 'disconnected']);
});

test('desktop cleanup ignores late events and closes sockets after failed initialization', t => {
  const desktop = mockDesktop(t);
  const stop = desktop.start();
  const previous = desktop.socket;
  stop();
  assert.equal(previous.readyState, 3);
  desktop.start();
  previous.close(4001);
  desktop.client.dispatchEvent(new Event('securityfailure'));
  assert.deepEqual(desktop.statuses, ['authFailed']);
  assert.equal(desktop.socket.readyState, 3);
  assert.throws(() => desktop.start(class { constructor() { throw new Error('RFB failed'); } }), /RFB failed/);
  assert.equal(desktop.socket.readyState, 3);
});

test('desktop URLs accept exactly one current lease without URLSearchParams.size', t => {
  t.mock.getter(URLSearchParams.prototype, 'size', () => undefined);
  const page = new URL('https://example.test/#experience');
  const path = '/ws/desktop?lease_id=current';
  const expected = 'wss://example.test' + path;
  assert.equal(desktopUrl(path, 'current', page), expected);
  assert.equal(desktopUrl(expected, 'current', page), expected);
  for (const address of [
    '/ws/desktop',
    '/ws/desktop?lease_id=previous',
    path + '&lease_id=current',
    path + '&extra=1',
    'wss://other.test' + path,
    '/other?lease_id=current',
    path + '#fragment',
  ]) {
    assert.equal(desktopUrl(address, 'current', page), null, address);
  }
});

test('an active session requires a valid server clock and lease', async t => {
  const current = { session: active.session };
  t.mock.method(globalThis, 'fetch', async path =>
    Response.json(path === '/api/availability' ? active.availability : current));
  await assert.rejects(fetchSession(), /Missing server time/);
  current.server_time = '2027-01-01T09:00:00Z';
  assert.equal((await fetchSession()).serverTime, Date.parse(current.server_time));
  current.session = { status: 'ACTIVE' };
  await assert.rejects(fetchSession(), /Invalid session state/);
});

test('missing and pending results stay distinct from a saved result or an outage', async t => {
  let response;
  t.mock.method(globalThis, 'fetch', async () => response);
  for (const status of [404, 405]) {
    response = new Response(null, { status });
    assert.deepEqual(await fetchResult(), { supported: false, result: null });
  }
  response = Response.json({ error: { code: 'RESULT_PENDING' } }, { status: 409 });
  assert.deepEqual(await fetchResult(), { supported: true, result: null });
  const result = { status: 'completed' };
  response = Response.json({ result });
  assert.deepEqual(await fetchResult(), { supported: true, result });
  response = new Response(null, { status: 503 });
  await assert.rejects(fetchResult(), { status: 503 });
});

test('only session end accepts a response without content', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
  assert.equal(await request('/api/session/end', { method: 'POST' }), null);
  await assert.rejects(request('/api/session/current'), { code: 'INVALID_RESPONSE' });
});

test('leaving clears both consents without losing a pending restoration', t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const data = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: key => data.delete(key),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  });

  saveEntryConsent(true);
  saveVmConsent('current');
  assert.equal(readVmConsent(), 'current');
  saveRestoringStatus('resetting');
  saveEntryConsent(false);
  assert.equal(readEntryConsent(), false);
  saveEntryConsent(true);
  assert.equal(readVmConsent(), null);
  saveRestoringStatus('serviceChecking');
  saveRestoringStatus('serviceUnavailable');
  assert.equal(readRestoringStatus(), 'RESETTING');
  saveRestoringStatus('available');
  assert.equal(readRestoringStatus(), null);
});
