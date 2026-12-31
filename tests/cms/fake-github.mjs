// In-memory stand-in for the parts of GitHub the CMS Worker calls.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OWNER_ID = 269621459;
// A frozen copy of real content. Tests must not read the live articles: they
// change with every CMS save, and the tests run before every deployment.
export const FIXTURE = fileURLToPath(new URL('../fixtures/site', import.meta.url));
export const blobSha = bytes => crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

export function loadRepo(root) {
  const files = {};
  const add = relative => {
    const full = path.join(root, relative);
    if (!fs.existsSync(full)) return;
    if (fs.statSync(full).isDirectory()) fs.readdirSync(full).forEach(name => add(`${relative}/${name}`));
    else files[relative] = fs.readFileSync(full);
  };
  ['_posts', '_drafts', '_scheduled', 'pages', 'about.md', '_data/categories.yml', 'assets/i18n', '_translations'].forEach(add);
  return files;
}

export function createFakeGitHub(initial = {}, { login = 'antivirtual-dev', userId = OWNER_ID } = {}) {
  let head = 'c0';
  const history = { c0: Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)])) };
  const state = {
    user: { login, id: userId },
    commits: [], revoked: [], requests: [],
    beforeCommit: null, // test hook to simulate a concurrent writer
    failNetwork: false,
  };
  const files = () => history[head];

  function commit(changes, message) {
    const next = { ...files() };
    for (const [file, value] of Object.entries(changes)) {
      if (value === null) delete next[file];
      else next[file] = Buffer.from(value);
    }
    head = `c${state.commits.length + 1}`;
    history[head] = next;
    state.commits.push({ oid: head, message, paths: Object.keys(changes) });
    return head;
  }

  const blob = bytes => {
    const binary = bytes.includes(0);
    return { oid: blobSha(bytes), text: binary ? null : bytes.toString('utf8'), isTruncated: false };
  };

  function object(expression) {
    const [oid, ...rest] = expression.split(':');
    const target = rest.join(':');
    const tree = history[oid];
    if (tree[target]) return blob(tree[target]);
    const prefix = `${target}/`;
    const names = Object.keys(tree).filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'));
    if (!names.length) return null;
    return { entries: names.sort().map(k => ({ name: k.slice(prefix.length), type: 'blob', object: blob(tree[k]) })) };
  }

  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

  async function fetch(input, init = {}) {
    const url = new URL(input);
    const body = init.body ? JSON.parse(init.body) : null;
    state.requests.push(`${init.method || 'GET'} ${url.pathname}`);
    if (state.failNetwork) throw new TypeError('network down');
    if (url.href === 'https://github.com/login/oauth/access_token') {
      return json(body.code === 'good-code' && body.client_secret === 'client-secret'
        ? { access_token: 'gho_fake_token' } : { error: 'bad_verification_code' });
    }
    if (url.pathname.startsWith('/applications/')) { state.revoked.push(body.access_token); return new Response(null, { status: 204 }); }
    if (init.headers.Authorization !== 'Bearer gho_fake_token' || state.revoked.includes('gho_fake_token')) return json({}, 401);
    if (url.pathname === '/user') return json(state.user);
    if (url.pathname.endsWith('/runs')) {
      return json({ workflow_runs: [{ status: 'completed', conclusion: 'success', html_url: 'https://github.com/x/actions/runs/1', head_sha: head, created_at: '2026-12-31T00:00:00Z' }] });
    }
    if (url.pathname !== '/graphql') return json({ message: 'Not Found' }, 404);

    const { query, variables } = body;
    if (query.startsWith('mutation')) {
      state.beforeCommit?.();
      const { input } = variables;
      if (input.expectedHeadOid !== head) {
        return json({ data: { createCommitOnBranch: null }, errors: [{ type: 'STALE_DATA', message: 'Expected branch to point to another commit' }] });
      }
      const changes = {};
      for (const a of input.fileChanges.additions) changes[a.path] = Buffer.from(a.contents, 'base64');
      for (const d of input.fileChanges.deletions) {
        if (!files()[d.path]) return json({ errors: [{ message: `A path was requested for deletion which does not exist: ${d.path}` }] });
        changes[d.path] = null;
      }
      const oid = commit(changes, input.message.headline);
      return json({ data: { createCommitOnBranch: { commit: { oid, url: `https://github.com/x/commit/${oid}` } } } });
    }
    if (query.includes('target{oid}')) return json({ data: { repository: { ref: { target: { oid: head } } } } });
    const repository = {};
    for (const [name, expression] of Object.entries(variables)) {
      if (/^e\d+$/.test(name)) repository[`f${name.slice(1)}`] = object(expression);
    }
    return json({ data: { repository } });
  }

  return {
    fetch, state, commit,
    read: file => files()[file]?.toString('utf8'),
    bytes: file => files()[file],
    list: prefix => Object.keys(files()).filter(k => k.startsWith(prefix)).sort(),
    files,
  };
}

export const TEST_ENV = {
  GITHUB_CLIENT_ID: 'client-id',
  GITHUB_CLIENT_SECRET: 'client-secret',
  SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  OWNER_LOGIN: 'antivirtual-dev',
  OWNER_ID: String(OWNER_ID),
  REPO: 'blog',
  BRANCH: 'main',
  ADMIN_URL: 'https://antivirtual-dev.github.io/blog/admin/',
};

/** A signed-in client that talks to the Worker the way the browser does. */
export async function signIn(worker, env = TEST_ENV) {
  const crypto_ = globalThis.crypto;
  const verifier = 'v'.repeat(43);
  const challenge = Buffer.from(await crypto_.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const origin = new URL(env.ADMIN_URL).origin;
  const api = 'https://cms.example.workers.dev';
  const login = await worker.fetch(new Request(`${api}/auth/login?challenge=${challenge}`), env);
  const state = new URL(login.headers.get('Location')).searchParams.get('state');
  const cookie = login.headers.get('Set-Cookie').split(';')[0];
  const callback = await worker.fetch(new Request(`${api}/auth/callback?code=good-code&state=${state}`, { headers: { Cookie: cookie } }), env);
  const code = new URLSearchParams(new URL(callback.headers.get('Location')).hash.slice(1)).get('code');
  const exchange = await worker.fetch(new Request(`${api}/auth/exchange`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier }),
  }), env);
  const { token } = await exchange.json();

  return {
    token, code, verifier, challenge, api, origin,
    async call(method, path, body, headers = {}) {
      const response = await worker.fetch(new Request(api + path, {
        method,
        headers: { Origin: origin, Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }), env);
      return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
    },
  };
}
