// Two local origins, like production: the static site under /blog/ and the CMS
// Worker on another port. GitHub is replaced by the in-memory fake.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWorker } from '../../cloudflare/worker.js';
import { createFakeGitHub, FIXTURE, loadRepo, TEST_ENV } from '../cms/fake-github.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.webp': 'image/webp', '.ico': 'image/x-icon', '.png': 'image/png' };

const listen = handler => new Promise(resolve => {
  const server = http.createServer(handler);
  server.listen(0, () => resolve(server));
});

export async function startServers() {
  const siteDir = path.resolve(root, process.env.SITE_DIR || '.');
  const github = createFakeGitHub(loadRepo(FIXTURE));
  const worker = createWorker({ fetch: github.fetch });
  const control = { offline: false };
  let env;

  const api = await listen(async (request, response) => {
    if (control.offline) return request.socket.destroy();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = `http://localhost:${api.address().port}${request.url}`;
    const result = await worker.fetch(new Request(url, {
      method: request.method,
      headers: request.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }), env);
    const headers = Object.fromEntries(result.headers);
    // Stand in for github.com's consent page: approve and return to the Worker.
    if (headers.location?.startsWith('https://github.com/login/oauth/authorize')) {
      const target = new URL(headers.location);
      headers.location = `${target.searchParams.get('redirect_uri')}?code=good-code&state=${target.searchParams.get('state')}`;
    }
    response.writeHead(result.status, headers);
    response.end(Buffer.from(await result.arrayBuffer()));
  });
  const apiUrl = `http://localhost:${api.address().port}`;

  // Configure a copy of the admin page exactly as the deploy workflow does.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-e2e-'));
  fs.cpSync(path.join(siteDir, 'admin'), path.join(work, 'admin'), { recursive: true });
  execFileSync(process.execPath, [path.join(root, 'scripts/configure-admin.mjs'), work], { env: { ...process.env, CMS_WORKER_URL: apiUrl } });
  const config = path.join(work, 'admin/config.js');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(/rawBase: '[^']*'/, "rawBase: ''"));

  const site = await listen((request, response) => {
    let pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname);
    if (!pathname.startsWith('/blog/')) { response.writeHead(404); return response.end(); }
    pathname = pathname.slice('/blog/'.length);
    if (pathname === '' || pathname.endsWith('/')) pathname += 'index.html';
    const base = pathname.startsWith('admin/') ? work : siteDir;
    const file = path.join(base, pathname);
    const uploaded = github.bytes(pathname);
    if (!file.startsWith(base) || (!uploaded && !(fs.existsSync(file) && fs.statSync(file).isFile()))) {
      response.writeHead(404);
      return response.end();
    }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    response.end(uploaded || fs.readFileSync(file));
  });
  const adminUrl = `http://localhost:${site.address().port}/blog/admin/`;
  env = { ...TEST_ENV, ADMIN_URL: adminUrl };

  return {
    github, control, adminUrl, apiUrl, env,
    close: () => { api.close(); site.close(); api.closeAllConnections(); site.closeAllConnections(); },
  };
}
