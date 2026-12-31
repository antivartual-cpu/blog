// AntiVirtual CMS API (Cloudflare Worker).
//
// The admin UI is static and lives on GitHub Pages. This Worker holds the
// client secret, performs the GitHub sign-in, and is the only thing that
// writes to the repository. Sessions travel in the Authorization header (no
// ambient cookies), so cross-site requests cannot act on the owner's behalf.
import { HttpError } from './src/errors.js';
import { randomToken, seal, sha256, toBase64Url, unseal } from './src/crypto.js';
import { createGitHub } from './src/github.js';
import { createService } from './src/service.js';

const SESSION_SECONDS = 8 * 3600;
const MAX_BODY = 3_000_000;
const STATE_COOKIE = 'av_oauth';

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

export function createWorker({ fetch: fetchImpl = (...args) => fetch(...args), now } = {}) {
  function config(env) {
    const missing = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET', 'OWNER_LOGIN', 'OWNER_ID', 'REPO', 'ADMIN_URL']
      .filter(name => !env[name]);
    if (missing.length) throw new HttpError(500, `Workerの設定が不足しています: ${missing.join(', ')}`, 'config');
    if (env.SESSION_SECRET.length < 32) throw new HttpError(500, 'SESSION_SECRETが短すぎます。', 'config');
    return { ...env, BRANCH: env.BRANCH || 'main', origin: new URL(env.ADMIN_URL).origin };
  }

  const github = (cfg, token) => createGitHub({ fetch: fetchImpl, token, owner: cfg.OWNER_LOGIN, repo: cfg.REPO, branch: cfg.BRANCH });
  const isOwner = (cfg, user) => user?.id === Number(cfg.OWNER_ID);

  const redirect = (location, cookie) => new Response(null, {
    status: 302,
    headers: { ...SECURITY_HEADERS, Location: location, ...(cookie ? { 'Set-Cookie': cookie } : {}) },
  });
  const stateCookie = (value, maxAge) => `${STATE_COOKIE}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=${maxAge}`;

  async function login(url, cfg) {
    const challenge = url.searchParams.get('challenge') || '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new HttpError(400, 'ログインは管理画面から開始してください。');
    const state = randomToken();
    const target = new URL('https://github.com/login/oauth/authorize');
    target.searchParams.set('client_id', cfg.GITHUB_CLIENT_ID);
    target.searchParams.set('redirect_uri', `${url.origin}/auth/callback`);
    target.searchParams.set('state', state);
    target.searchParams.set('allow_signup', 'false');
    // A GitHub App ignores scopes; its permissions are set on the App itself.
    if (cfg.GITHUB_SCOPE) target.searchParams.set('scope', cfg.GITHUB_SCOPE);
    const sealed = await seal('state', { state, challenge }, cfg.SESSION_SECRET, 600);
    return redirect(target.toString(), stateCookie(sealed, 600));
  }

  async function callback(request, url, cfg) {
    const fail = reason => redirect(`${cfg.ADMIN_URL}#error=${reason}`, stateCookie('', 0));
    const cookie = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)av_oauth=([A-Za-z0-9_-]+)/)?.[1];
    const saved = cookie && await unseal('state', cookie, cfg.SESSION_SECRET);
    if (!saved || saved.state !== url.searchParams.get('state')) return fail('state');
    const code = url.searchParams.get('code');
    if (!code) return fail('denied');
    const response = await fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'AntiVirtual-CMS' },
      body: JSON.stringify({
        client_id: cfg.GITHUB_CLIENT_ID, client_secret: cfg.GITHUB_CLIENT_SECRET, code,
        redirect_uri: `${url.origin}/auth/callback`,
      }),
    });
    const exchanged = await response.json().catch(() => ({}));
    const token = exchanged.access_token;
    if (!token) {
      // GitHub's error code only (e.g. incorrect_client_credentials); no secrets.
      console.warn(`OAuth token exchange failed: ${response.status} ${String(exchanged.error || 'no error code').slice(0, 60)}`);
      return fail('oauth');
    }
    if (!isOwner(cfg, await github(cfg, token).user())) {
      await revoke(cfg, token);
      return fail('forbidden');
    }
    // One-time hand-over: useless without the verifier kept by this browser tab.
    const handover = await seal('code', { token, challenge: saved.challenge }, cfg.SESSION_SECRET, 60);
    return redirect(`${cfg.ADMIN_URL}#code=${handover}`, stateCookie('', 0));
  }

  async function revoke(cfg, token) {
    await fetchImpl(`https://api.github.com/applications/${cfg.GITHUB_CLIENT_ID}/token`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'AntiVirtual-CMS',
        Authorization: `Basic ${btoa(`${cfg.GITHUB_CLIENT_ID}:${cfg.GITHUB_CLIENT_SECRET}`)}`,
      },
      body: JSON.stringify({ access_token: token }),
    }).catch(() => {});
  }

  async function readJson(request) {
    if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) {
      throw new HttpError(415, 'JSONで送信してください。');
    }
    if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY) throw new HttpError(413, '送信データが大きすぎます。');
    const text = await request.text();
    if (text.length > MAX_BODY) throw new HttpError(413, '送信データが大きすぎます。');
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object') return value;
    } catch { /* reported below */ }
    throw new HttpError(400, 'JSONが不正です。');
  }

  async function exchange(request, cfg) {
    const { code, verifier } = await readJson(request);
    const handover = await unseal('code', String(code || ''), cfg.SESSION_SECRET);
    if (!handover || handover.challenge !== toBase64Url(await sha256(String(verifier || '')))) {
      throw new HttpError(401, 'ログインを確認できません。もう一度ログインしてください。', 'session_expired');
    }
    const token = await seal('session', { token: handover.token }, cfg.SESSION_SECRET, SESSION_SECONDS);
    return { token, expiresAt: Date.now() + SESSION_SECONDS * 1000 };
  }

  async function authenticate(request, cfg) {
    const bearer = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.get('Authorization') || '')?.[1];
    const session = bearer && await unseal('session', bearer, cfg.SESSION_SECRET);
    if (!session) throw new HttpError(401, 'ログインしてください。', 'session_expired');
    const gh = github(cfg, session.token);
    const user = await gh.user();
    if (!isOwner(cfg, user)) throw new HttpError(403, 'このCMSを利用する権限がありません。', 'forbidden');
    return { gh, user, token: session.token };
  }

  async function api(request, url, cfg) {
    const { gh, user, token } = await authenticate(request, cfg);
    const service = createService(gh, { now });
    const parts = url.pathname.slice('/api/'.length).split('/').map(decodeURIComponent);
    const [resource, first, second] = parts;
    const route = `${request.method} ${resource}${parts.length > 1 ? '/:' : ''}${parts.length > 2 ? '/:' : ''}`;
    switch (route) {
      case 'GET me': return { login: user.login };
      case 'POST logout': await revoke(cfg, token); return { ok: true };
      case 'GET deployment': return { run: await gh.latestRun() };
      case 'GET articles': return service.listArticles();
      case 'GET articles/:': return service.getArticle(first);
      case 'POST articles': return service.saveArticle((await readJson(request)).fields);
      case 'PUT articles/:': {
        const body = await readJson(request);
        return service.saveArticle(body.fields, { originalId: first, baseSha: body.baseSha, confirmUrlChange: body.confirmUrlChange === true });
      }
      case 'DELETE articles/:': return service.deleteArticle(first, (await readJson(request)).baseSha);
      case 'POST images': return service.uploadImage((await readJson(request)).data);
      case 'GET categories': return service.listCategories();
      case 'POST categories': return service.addCategory(await readJson(request));
      case 'GET pages': return service.listPages();
      case 'GET pages/:': return service.getPage(first);
      case 'PUT pages/:': return service.savePage(first, await readJson(request));
      case 'GET translations/:/:': return service.getTranslation(first, second);
      case 'PUT translations/:/:': return service.saveTranslation(first, second, await readJson(request));
      default: throw new HttpError(404, 'Not found');
    }
  }

  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      let cors = {};
      const json = (data, status = 200) => new Response(JSON.stringify(data), {
        status,
        headers: { ...SECURITY_HEADERS, ...cors, 'Content-Type': 'application/json; charset=utf-8' },
      });
      try {
        const cfg = config(env);
        // Sign-in endpoints are reachable without a session: cap them per client.
        if (url.pathname.startsWith('/auth/') && env.AUTH_LIMITER && request.method !== 'OPTIONS') {
          const { success } = await env.AUTH_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
          if (!success) return json({ error: '試行回数が多すぎます。1分ほど待ってください。', code: 'rate_limited' }, 429);
        }
        if (request.method === 'GET' && url.pathname === '/auth/login') return await login(url, cfg);
        if (request.method === 'GET' && url.pathname === '/auth/callback') return await callback(request, url, cfg);
        const isApi = url.pathname.startsWith('/api/') || url.pathname === '/auth/exchange';
        if (!isApi) return json({ service: 'AntiVirtual CMS' }, url.pathname === '/' ? 200 : 404);

        // Browsers send Origin on every cross-origin fetch; require ours.
        if (request.headers.get('Origin') !== cfg.origin) throw new HttpError(403, '許可されていない送信元です。', 'origin');
        cors = {
          'Access-Control-Allow-Origin': cfg.origin,
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        };
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...cors } });
        if (request.method === 'POST' && url.pathname === '/auth/exchange') return json(await exchange(request, cfg));
        if (url.pathname.startsWith('/api/')) return json(await api(request, url, cfg));
        throw new HttpError(404, 'Not found');
      } catch (error) {
        if (error instanceof HttpError) return json({ error: error.message, code: error.code }, error.status);
        console.error('Unhandled CMS error:', error?.message);
        return json({ error: 'サーバーでエラーが発生しました。', code: 'internal' }, 500);
      }
    },
  };
}

export default createWorker();
