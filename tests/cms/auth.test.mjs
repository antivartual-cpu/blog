import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from '../../cloudflare/worker.js';
import { createFakeGitHub, signIn, TEST_ENV } from './fake-github.mjs';

const make = options => {
  const github = createFakeGitHub({ '_data/categories.yml': '[]\n' }, options);
  return { github, worker: createWorker({ fetch: github.fetch }) };
};
const API = 'https://cms.example.workers.dev';
const ORIGIN = 'https://antivirtual-dev.github.io';

test('owner can sign in and the GitHub token never reaches the browser in clear', async () => {
  const { worker } = make();
  const client = await signIn(worker);
  const me = await client.call('GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.login, 'antivirtual-dev');
  for (const value of [client.token, client.code]) {
    assert.ok(!value.includes('gho_'));
    assert.ok(!Buffer.from(value, 'base64url').toString('latin1').includes('gho_fake_token'));
  }
  assert.equal(me.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(me.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(me.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(me.headers.get('Cache-Control'), 'no-store');
});

test('login uses a protected state cookie and asks a GitHub App for no scope', async () => {
  const { worker } = make();
  const response = await worker.fetch(new Request(`${API}/auth/login?challenge=${'a'.repeat(43)}`), TEST_ENV);
  const target = new URL(response.headers.get('Location'));
  assert.equal(target.origin, 'https://github.com');
  assert.equal(target.searchParams.get('scope'), null);
  assert.equal(target.searchParams.get('redirect_uri'), `${API}/auth/callback`);
  assert.match(response.headers.get('Set-Cookie'), /Secure; HttpOnly; SameSite=Lax/);
});

test('another GitHub account is refused and its token revoked', async () => {
  // Same login name, different account: only the numeric ID counts.
  const { worker, github } = make({ userId: 1 });
  const login = await worker.fetch(new Request(`${API}/auth/login?challenge=${'a'.repeat(43)}`), TEST_ENV);
  const state = new URL(login.headers.get('Location')).searchParams.get('state');
  const response = await worker.fetch(new Request(`${API}/auth/callback?code=good-code&state=${state}`, {
    headers: { Cookie: login.headers.get('Set-Cookie').split(';')[0] },
  }), TEST_ENV);
  assert.equal(response.headers.get('Location'), `${TEST_ENV.ADMIN_URL}#error=forbidden`);
  assert.deepEqual(github.state.revoked, ['gho_fake_token']);
});

test('callback fails without a matching state or with a bad code', async () => {
  const { worker } = make();
  const login = await worker.fetch(new Request(`${API}/auth/login?challenge=${'a'.repeat(43)}`), TEST_ENV);
  const cookie = login.headers.get('Set-Cookie').split(';')[0];
  const state = new URL(login.headers.get('Location')).searchParams.get('state');
  const go = (query, headers) => worker.fetch(new Request(`${API}/auth/callback?${query}`, { headers }), TEST_ENV)
    .then(r => new URL(r.headers.get('Location')).hash);
  assert.equal(await go(`code=good-code&state=${state}`, {}), '#error=state');
  assert.equal(await go('code=good-code&state=wrong', { Cookie: cookie }), '#error=state');
  assert.equal(await go(`code=bad&state=${state}`, { Cookie: cookie }), '#error=oauth');
});

test('the one-time code needs the verifier and cannot be used as a session', async () => {
  const { worker } = make();
  const client = await signIn(worker);
  const exchange = verifier => worker.fetch(new Request(`${API}/auth/exchange`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: client.code, verifier }),
  }), TEST_ENV);
  assert.equal((await exchange('x'.repeat(43))).status, 401);
  assert.equal((await client.call('GET', '/api/me', null, { Authorization: `Bearer ${client.code}` })).status, 401);
});

test('unauthorized, tampered and expired requests are rejected on every route', async () => {
  const { worker, github } = make();
  const client = await signIn(worker);
  const routes = [
    ['GET', '/api/me'], ['GET', '/api/articles'], ['GET', '/api/articles/x'], ['POST', '/api/articles'],
    ['PUT', '/api/articles/x'], ['DELETE', '/api/articles/x'], ['POST', '/api/images'], ['GET', '/api/categories'],
    ['POST', '/api/categories'], ['GET', '/api/pages'], ['PUT', '/api/pages/about'],
    ['GET', '/api/translations/x/ja'], ['PUT', '/api/translations/x/ja'], ['POST', '/api/logout'],
  ];
  for (const [method, path] of routes) {
    for (const authorization of ['', 'Bearer nonsense', `Bearer ${client.token.slice(0, -4)}AAAA`, 'Bearer gho_fake_token']) {
      const response = await client.call(method, path, method === 'GET' ? null : {}, { Authorization: authorization });
      assert.equal(response.status, 401, `${method} ${path} with "${authorization.slice(0, 20)}"`);
    }
  }
  assert.equal(github.state.commits.length, 0);

  const realNow = Date.now;
  Date.now = () => realNow() + 9 * 3600_000;
  try {
    assert.equal((await client.call('GET', '/api/me')).status, 401);
  } finally { Date.now = realNow; }
});

test('requests from other origins are refused, so other sites cannot write', async () => {
  const { worker, github } = make();
  const client = await signIn(worker);
  for (const Origin of ['https://evil.example', 'null', 'https://antivirtual-dev.github.io.evil.example']) {
    const response = await client.call('POST', '/api/categories', { id: 'zz', en: 'Z', ja: 'Z' }, { Origin });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  }
  const form = await client.call('POST', '/api/categories', { id: 'zz' }, { 'Content-Type': 'text/plain' });
  assert.equal(form.status, 415);
  assert.equal(github.state.commits.length, 0);
});

test('logout revokes the GitHub token, ending the session server side', async () => {
  const { worker, github } = make();
  const client = await signIn(worker);
  assert.equal((await client.call('POST', '/api/logout')).status, 200);
  assert.deepEqual(github.state.revoked, ['gho_fake_token']);
  assert.equal((await client.call('GET', '/api/me')).status, 401);
});

test('missing configuration fails closed without leaking values', async () => {
  const { worker } = make();
  const response = await worker.fetch(new Request(`${API}/api/me`), { ...TEST_ENV, SESSION_SECRET: '' });
  assert.equal(response.status, 500);
  assert.ok(!(await response.text()).includes('client-secret'));
});

test('sign-in endpoints are rate limited per client', async () => {
  const { worker } = make();
  let calls = 0;
  const env = { ...TEST_ENV, AUTH_LIMITER: { limit: async ({ key }) => ({ success: key === '203.0.113.9' && ++calls <= 1 }) } };
  const get = () => worker.fetch(new Request(`${API}/auth/login?challenge=${'a'.repeat(43)}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env);
  assert.equal((await get()).status, 302);
  assert.equal((await get()).status, 429);
});
