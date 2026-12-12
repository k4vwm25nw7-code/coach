import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchUrl, dispatchSync, shouldDispatch } from '../supabase/functions/garmin-sync/dispatch.js';
import { authUser, reply } from '../supabase/functions/garmin-sync/throttle.js';

const TOKEN = 'github_pat_SECRET_do_not_leak_0123456789';
const REPO = 'owner/coach';

// A fake fetch that records its calls and answers with `status` (or throws `err`).
function fakeFetch({ status = 204, err = null, body = 'secret body ' + TOKEN } = {}) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, opts });
    if (err) throw err;
    return { status, ok: status >= 200 && status < 300, text: async () => body };
  };
  f.calls = calls;
  return f;
}

// Runs fn with console.* replaced by spies; returns everything that was logged, as one string.
async function captureLogs(fn) {
  const out = [], saved = {};
  for (const k of ['log', 'error', 'warn', 'info', 'debug']) {
    saved[k] = console[k];
    console[k] = (...a) => out.push(a.map(x => (x instanceof Error ? x.stack + x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  }
  try { await fn(); } finally { Object.assign(console, saved); }
  return out.join('\n');
}

test('dispatch: the URL, headers and body GitHub expects', async () => {
  const f = fakeFetch();
  assert.equal(await dispatchSync({ fetch: f, token: TOKEN, repo: REPO }), true);
  assert.equal(f.calls.length, 1);
  const { url, opts } = f.calls[0];
  assert.equal(url, 'https://api.github.com/repos/owner/coach/actions/workflows/garmin-sync.yml/dispatches');
  assert.equal(url, dispatchUrl(REPO));
  assert.equal(opts.method, 'POST');
  assert.deepEqual(JSON.parse(opts.body), { ref: 'main' });
  assert.equal(opts.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(opts.headers.Accept, 'application/vnd.github+json');
  assert.equal(opts.headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.ok(opts.headers['User-Agent']);
  assert.equal(opts.headers['Content-Type'], 'application/json');
  assert.ok(opts.signal, 'a timeout signal is passed');
});

test('dispatch: only 204 counts as success', async () => {
  for (const status of [200, 201, 400, 401, 403, 404, 422, 500, 502, 503]) {
    assert.equal(await dispatchSync({ fetch: fakeFetch({ status }), token: TOKEN, repo: REPO }), false, String(status));
  }
});

test('dispatch: a network error or a timeout is false, never a throw', async () => {
  assert.equal(await dispatchSync({ fetch: fakeFetch({ err: new TypeError('network ' + TOKEN) }), token: TOKEN, repo: REPO }), false);
  const abort = new DOMException('The operation timed out.', 'TimeoutError');
  assert.equal(await dispatchSync({ fetch: fakeFetch({ err: abort }), token: TOKEN, repo: REPO }), false);
});

test('dispatch: a real timeout aborts a hanging fetch', async () => {
  const hang = (url, opts) => new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(opts.signal.reason)));
  const t = Date.now();
  assert.equal(await dispatchSync({ fetch: hang, token: TOKEN, repo: REPO, timeoutMs: 50 }), false);
  assert.ok(Date.now() - t < 2000);
});

test('dispatch: a missing token or repo is false, without calling fetch', async () => {
  for (const [token, repo] of [[undefined, REPO], ['', REPO], [TOKEN, undefined], [TOKEN, ''], [TOKEN, 'no-slash'], [TOKEN, 'a/b/c'], [TOKEN, 'a/b?x=1']]) {
    const f = fakeFetch();
    assert.equal(await dispatchSync({ fetch: f, token, repo }), false, `${token ? 'token' : 'no token'} ${repo}`);
    assert.equal(f.calls.length, 0);
  }
});

test('dispatch: only an accepted (claimed) request dispatches', () => {
  assert.equal(shouldDispatch({ claimed: true, requested_at: 'x' }), true);
  assert.equal(shouldDispatch({ claimed: false, requested_at: 'x' }), false);
  assert.equal(shouldDispatch(null), false);
  assert.equal(shouldDispatch({ claimed: 'yes' }), false);
});

test('dispatch: the token and the response body never reach the logs', async () => {
  const logs = await captureLogs(async () => {
    await dispatchSync({ fetch: fakeFetch(), token: TOKEN, repo: REPO });
    await dispatchSync({ fetch: fakeFetch({ status: 401 }), token: TOKEN, repo: REPO });
    await dispatchSync({ fetch: fakeFetch({ status: 500 }), token: TOKEN, repo: REPO });
    await dispatchSync({ fetch: fakeFetch({ err: new Error('fail ' + TOKEN) }), token: TOKEN, repo: REPO });
    await dispatchSync({ fetch: fakeFetch(), token: '', repo: REPO });
  });
  assert.ok(!logs.includes(TOKEN), 'token logged');
  assert.ok(!logs.includes('SECRET'), 'token fragment logged');
  assert.ok(!logs.includes('secret body'), 'response body logged');
  assert.match(logs, /401/); // the status code is fine
});

test('reply carries dispatched; a throttled reply never claims a dispatch', () => {
  const ok = { claimed: true, requested_at: '2026-12-12T10:20:00+00:00', last_sync_at: null };
  assert.equal(reply(ok, true).dispatched, true);
  assert.equal(reply(ok, false).dispatched, false);
  assert.equal(reply(ok).dispatched, false);
  assert.equal(reply({ claimed: false, requested_at: ok.requested_at }, true).dispatched, false);
  assert.ok(!JSON.stringify(reply(ok, true)).includes('token'));
});

// Review 2, item 4: who is calling, with the Auth server's answer told apart from its failure.
test('authUser: 200 with an id is that user', async () => {
  const f = async (url, opts) => ({ status: 200, ok: true, json: async () => ({ id: 'u-1' }) });
  assert.deepEqual(await authUser({ fetch: f, url: 'https://x.supabase.co', anon: 'anon', jwt: 'jwt' }), { id: 'u-1' });
});

test('authUser: 401/403 is unauthorized; 5xx, network errors and bad JSON are server errors', async () => {
  const st = (status, json = async () => ({})) => async () => ({ status, ok: status < 300, json });
  const call = fetch => authUser({ fetch, url: 'https://x.supabase.co', anon: 'anon', jwt: 'jwt' });
  assert.deepEqual(await call(st(401)), { error: 'unauthorized' });
  assert.deepEqual(await call(st(403)), { error: 'unauthorized' });
  assert.deepEqual(await call(st(503)), { error: 'server_error' });
  assert.deepEqual(await call(st(500)), { error: 'server_error' });
  assert.deepEqual(await call(st(429)), { error: 'server_error' });
  assert.deepEqual(await call(async () => { throw new TypeError('network'); }), { error: 'server_error' });
  assert.deepEqual(await call(st(200, async () => { throw new SyntaxError('<html'); })), { error: 'server_error' });
  assert.deepEqual(await call(st(200, async () => ({ id: 42 }))), { error: 'unauthorized' });
});

test('authUser: no JWT is unauthorized without a call', async () => {
  let n = 0;
  const f = async () => { n++; return { status: 200, ok: true, json: async () => ({ id: 'u' }) }; };
  assert.deepEqual(await authUser({ fetch: f, url: 'u', anon: 'a', jwt: '' }), { error: 'unauthorized' });
  assert.equal(n, 0);
});
