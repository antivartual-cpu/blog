// Write content through the CMS API, then build it with the real Jekyll setup
// and check what would be public. Needs `bundle` with the repository Gemfile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWorker } from '../../cloudflare/worker.js';
import { createFakeGitHub, FIXTURE, loadRepo, signIn } from '../cms/fake-github.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-jekyll-'));
const source = path.join(work, 'source');
const SKIP = new Set(['.git', 'node_modules', '_site', '_build_src', 'vendor', '.bundle']);
fs.cpSync(root, source, { recursive: true, filter: from => from === root || !SKIP.has(path.basename(from)) });

// Replace the live articles with the fixture so assertions stay stable.
for (const dir of ['_posts', '_drafts', '_scheduled', 'pages', 'assets/i18n', '_translations']) {
  fs.rmSync(path.join(source, dir), { recursive: true, force: true });
}
fs.cpSync(FIXTURE, source, { recursive: true });
fs.mkdirSync(path.join(source, '_scheduled'), { recursive: true });
// Interface catalogs are part of the site, not of the content fixture.
fs.cpSync(path.join(root, 'assets/i18n'), path.join(source, 'assets/i18n'), {
  recursive: true, filter: from => path.basename(from) !== 'posts',
});
const github = createFakeGitHub(loadRepo(FIXTURE));
const client = await signIn(createWorker({ fetch: github.fetch }));
const call = async (method, url, body) => {
  const response = await client.call(method, url, body);
  assert.equal(response.status, 200, `${method} ${url}: ${JSON.stringify(response.data)}`);
  return response.data;
};
const fields = (id, state, marker, over = {}) => ({
  id, state, permalink: `/posts/${id}/`, title: `日本語タイトル ${marker}: "引用" & <tag>`, date: '2026-01-02T09:00', lang: 'ja',
  categories: ['games'], tags: ['日本語', 'yes'], description: '概要: テスト', body: `## 見出し\n\n${marker}\n`, ...over,
});

await call('POST', '/api/categories', { id: 'games', en: 'GAMES', ja: 'ゲーム' });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const image = (await call('POST', '/api/images', { data: png })).path;
const published = await call('POST', '/api/articles', { fields: fields('cms-published', 'published', 'MARK-PUBLISHED', { image, body: `MARK-PUBLISHED\n\n![図](/blog${image})\n` }) });
await call('POST', '/api/articles', { fields: fields('cms-draft', 'draft', 'MARK-DRAFT') });
await call('POST', '/api/articles', { fields: fields('cms-future', 'scheduled', 'MARK-FUTURE', { date: '2099-01-01T00:00' }) });
await call('PUT', '/api/translations/cms-published/ko', { title: '제목', body: '본문 MARK-KO', articleSha: published.sha });
await call('PUT', '/api/pages/links', { title: 'リンク: 集', body: 'MARK-PAGE' });
const about = await call('GET', '/api/pages/about');
await call('PUT', '/api/pages/about', { title: 'About me', body: about.body, baseSha: about.sha });

for (const [file, bytes] of Object.entries(github.files())) {
  fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
  fs.writeFileSync(path.join(source, file), bytes);
}
// A scheduled article whose time has passed, and a stray translation of a draft.
fs.writeFileSync(path.join(source, '_scheduled/cms-due.md'),
  '---\nlayout: post\narticle_id: cms-due\npermalink: /posts/cms-due/\ntitle: "Due"\ndate: 2026-01-03 09:00:00 +0900\nlang: en\ncategories: [games]\n---\nMARK-DUE\n');
fs.writeFileSync(path.join(source, 'assets/i18n/ko/posts/cms-draft.json'), '{"title":"MARK-DRAFT"}\n');

const build = path.join(work, 'build');
const site = path.join(work, 'site');
execFileSync(process.execPath, [path.join(root, 'scripts/prepare-scheduled.mjs'), '--source', source, '--dest', build], { stdio: 'inherit' });
execFileSync('bundle', ['exec', 'jekyll', 'build', '--source', build, '--destination', site], {
  stdio: 'inherit', env: { ...process.env, BUNDLE_GEMFILE: path.join(root, 'Gemfile'), JEKYLL_ENV: 'production' },
});

const read = file => fs.readFileSync(path.join(site, file), 'utf8');
const all = fs.readdirSync(site, { recursive: true })
  .filter(f => /\.(html|xml|json)$/.test(f)).map(f => read(f)).join('\n');

assert.match(read('posts/cms-published/index.html'), /MARK-PUBLISHED/);
assert.match(read('posts/cms-published/index.html'), /lang="ja"/);
assert.match(read('posts/cms-published/index.html'), /日本語タイトル/);
assert.match(read('posts/cms-published/index.html'), /canonical" href="https:\/\/antivirtual-dev\.github\.io\/blog\/posts\/cms-published\/"/);
assert.ok(read('posts/cms-published/index.html').includes(`/blog${image}`));
assert.ok(fs.existsSync(path.join(site, image.slice(1))));
assert.match(read('posts/cms-due/index.html'), /MARK-DUE/);
assert.match(read('posts/cassetteman-story/index.html'), /canonical" href="https:\/\/antivirtual-dev\.github\.io\/blog\/posts\/cassetteman-story\/"/);
assert.match(read('posts/newgrounds-rediscovering-the-internet/index.html'), /Newgrounds/);
assert.match(read('links/index.html'), /MARK-PAGE/);
assert.match(read('about/index.html'), /About me/);
assert.ok(read('feed.xml').includes('cms-published'));
assert.ok(read('sitemap.xml').includes('/blog/posts/cms-published/'));
assert.ok(!read('sitemap.xml').includes('/blog/admin'));
assert.ok(fs.existsSync(path.join(site, 'assets/i18n/ko/posts/cms-published.json')));
assert.ok(!all.includes('MARK-DRAFT'), 'draft content must not be public');
assert.ok(!all.includes('MARK-FUTURE'), 'future content must not be public');
assert.ok(!fs.existsSync(path.join(site, 'posts/cms-draft')));
assert.ok(!fs.existsSync(path.join(site, 'posts/cms-future')));
console.log('Jekyll output verified: published and due articles are public; draft and future ones are not.');
