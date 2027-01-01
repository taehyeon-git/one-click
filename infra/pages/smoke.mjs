import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const STATES = new Set(['READY', 'PREPARING', 'ACTIVE', 'RESETTING', 'ERROR']);
const CROSS_ORIGIN = 'https://pages-smoke.invalid';
const CHECKS = [
  { name: 'static root', path: '/', status: 200, html: true },
  { name: 'availability', path: '/api/availability', status: 200, availability: true },
  {
    name: 'cross-origin rejection', path: '/api/availability', status: 403,
    origin: CROSS_ORIGIN, code: 'ORIGIN_FORBIDDEN',
  },
  {
    name: 'unsupported method', path: '/api/availability', method: 'OPTIONS',
    status: 405, code: 'METHOD_NOT_ALLOWED', allow: 'GET',
  },
  { name: 'unknown API route', path: '/api/__pages_smoke_not_found__', status: 404, code: 'NOT_FOUND' },
  { name: 'plain desktop request', path: '/ws/desktop', status: 400, code: 'WEBSOCKET_REQUIRED' },
];

export function validateOrigin(value) {
  try {
    const url = new URL(value);
    const labels = url.hostname.split('.');
    if (url.protocol !== 'https:' || value !== url.origin || url.port ||
        url.username || url.password || isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
        labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ||
        /(?:^|\.)(?:localhost|local|internal|invalid|test|example)$/.test(url.hostname)) {
      throw new Error();
    }
    return url.origin;
  } catch {
    // Never include supplied URLs: a rejected argument may contain credentials.
    throw new Error('Expected a canonical HTTPS origin with a public DNS hostname, without a path or port.');
  }
}

export function parseArgs(args) {
  let origin;
  let requireReady = false;
  let json = false;
  for (const arg of args) {
    if (arg.startsWith('--origin=') && origin === undefined) origin = arg.slice('--origin='.length);
    else if (arg === '--require-ready' && !requireReady) requireReady = true;
    else if (arg === '--json' && !json) json = true;
    else throw new Error('Unsupported or repeated smoke-check argument.');
  }
  return { origin: validateOrigin(origin), requireReady, json };
}

class CheckFailure extends Error {}

function hasFrontendEntry(body) {
  let document = false;
  let root = false;
  let module = false;
  let rawText;
  let templates = 0;
  // Inspect start tags without executing HTML or requesting its assets. Quoted
  // attribute values may contain ">", and markup in comments/text is not a mount.
  const tags = /<!--[\s\S]*?(?:-->|$)|<\/?([a-z][a-z0-9:-]*)\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  for (const match of body.matchAll(tags)) {
    if (!match[1]) continue;
    const name = match[1].toLowerCase();
    const closing = match[0].startsWith('</');
    if (rawText) {
      if (closing && name === rawText) rawText = undefined;
      continue;
    }
    if (!closing && /^(?:script|style|textarea|title|noscript|iframe|xmp|noembed)$/.test(name)) rawText = name;
    if (name === 'template') {
      templates = closing ? Math.max(0, templates - 1) : templates + 1;
      continue;
    }
    if (closing || templates) continue;
    const attributes = new Map();
    for (const attribute of match[2].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const key = attribute[1].toLowerCase();
      if (!attributes.has(key)) attributes.set(key, attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
    }
    if (name === 'html') document = true;
    if (name === 'div' && attributes.get('id') === 'root') root = true;
    if (name === 'script' && attributes.get('type')?.toLowerCase() === 'module' &&
        attributes.get('src')?.trim()) module = true;
  }
  return document && root && module;
}

async function readLimitedBody(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new CheckFailure('response exceeded size limit');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    // Cancellation is deliberately not awaited: a broken stream must not bypass
    // the request deadline. Native fetch also receives the AbortController below.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function checkRoute(spec, { origin, fetchImpl, timeoutMs, requireReady }) {
  const controller = new AbortController();
  let timer;
  let status;
  let availability;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new CheckFailure('request timed out'));
        controller.abort();
      }, timeoutMs);
    });
    const request = (async () => {
      const headers = { Accept: spec.html ? 'text/html' : 'application/json' };
      if (spec.origin) headers.Origin = spec.origin;
      const response = await fetchImpl(`${origin}${spec.path}`, {
        method: spec.method ?? 'GET', headers, credentials: 'omit',
        cache: 'no-store', redirect: 'manual', signal: controller.signal,
      });
      status = response.status;
      if (response.redirected || (status >= 300 && status < 400)) {
        throw new CheckFailure('redirect refused');
      }
      if (status !== spec.status) throw new CheckFailure('unexpected HTTP status');
      const mediaType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (mediaType !== (spec.html ? 'text/html' : 'application/json')) {
        throw new CheckFailure('unexpected content type');
      }
      if (!spec.html && !(response.headers.get('cache-control') ?? '').split(',')
        .some(directive => directive.trim().toLowerCase() === 'no-store')) {
        throw new CheckFailure('missing no-store cache policy');
      }
      if (spec.allow && response.headers.get('allow') !== spec.allow) {
        throw new CheckFailure('unexpected Allow header');
      }
      const body = await readLimitedBody(response, spec.html ? 256 * 1024 : 16 * 1024);
      if (spec.html) {
        if (!hasFrontendEntry(body)) throw new CheckFailure('expected the ONECLICK frontend entrypoint');
        return;
      }
      let data;
      try { data = JSON.parse(body); } catch { throw new CheckFailure('invalid JSON response'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new CheckFailure('unexpected JSON shape');
      }
      if (spec.availability) {
        if (!STATES.has(data.state) || typeof data.available !== 'boolean' ||
            (data.available && data.state !== 'READY')) {
          throw new CheckFailure('invalid availability contract');
        }
        // READY with available=false is permitted by the backend contract when
        // a current experience remains assigned; it is not participant-ready.
        availability = { state: data.state, available: data.available };
        if (requireReady && !(data.state === 'READY' && data.available)) {
          throw new CheckFailure('VM is not ready for a participant');
        }
      } else if (data.error?.code !== spec.code) {
        throw new CheckFailure('unexpected error contract');
      }
    })();
    await Promise.race([request, deadline]);
    return { name: spec.name, ok: true, status, ...(availability ? { availability } : {}) };
  } catch (error) {
    return {
      name: spec.name, ok: false, ...(status === undefined ? {} : { status }),
      problem: error instanceof CheckFailure ? error.message : 'request failed',
      ...(availability ? { availability } : {}),
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function runSmoke({
  origin, requireReady = false, fetchImpl = fetch,
  timeoutMs = 10000, attempts = 3, retryDelayMs = 2000, sleep = delay,
}) {
  origin = validateOrigin(origin);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
      !Number.isInteger(attempts) || attempts < 1 || attempts > 3 ||
      !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000 ||
      typeof requireReady !== 'boolean') {
    throw new Error('Invalid smoke-check limits.');
  }
  let checks;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    checks = await Promise.all(CHECKS.map(spec => checkRoute(spec, { origin, fetchImpl, timeoutMs, requireReady })));
    const ok = checks.every(check => check.ok);
    if (ok || attempt === attempts) {
      const availability = checks.find(check => check.availability)?.availability;
      return {
        ok, attempts: attempt, checks,
        ...(availability ? { availability, ready: availability.state === 'READY' && availability.available } : {}),
      };
    }
    await sleep(retryDelayMs);
  }
}

export function formatReport(report) {
  const lines = report.checks.map(check =>
    `${check.ok ? 'PASS' : 'FAIL'} ${check.name}${check.status === undefined ? '' : ` (HTTP ${check.status})`}` +
    `${check.ok ? '' : `: ${check.problem}`}`);
  if (report.availability) {
    lines.push(`VM state: ${report.availability.state}; available: ${report.availability.available}.`);
  }
  lines.push(`Public route checks ${report.ok ? 'passed' : 'failed'} after ${report.attempts} attempt(s).`);
  lines.push('VM screen, participant sessions, and reset behavior require the operator acceptance check.');
  return lines.join('\n');
}

export async function main(args, { stdout = console.log, stderr = console.error, ...dependencies } = {}) {
  try {
    const { origin, requireReady, json } = parseArgs(args);
    const report = await runSmoke({ origin, requireReady, ...dependencies });
    // Only normalized probe results are retained. Never save response bodies,
    // headers, redirect targets, cookies, or transport exception text.
    stdout(json ? JSON.stringify({
      schema_version: 1, checked_at: new Date().toISOString(),
      origin, require_ready: requireReady, ...report,
    }, null, 2) : formatReport(report));
    return report.ok ? 0 : 1;
  } catch {
    stderr('FAIL smoke-check configuration. Use --origin=https://public-host [--require-ready] [--json].');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
