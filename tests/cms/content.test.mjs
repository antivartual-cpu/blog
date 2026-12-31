import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWorker } from '../../cloudflare/worker.js';
import { frontData, sourceDigest, splitDocument } from '../../cloudflare/src/content.js';
import { createFakeGitHub, loadRepo, signIn } from './fake-github.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CASSETTE = '_posts/2026-12-07-cassetteman-story.md';
const NEWGROUNDS = '_posts/2026-12-24-newgrounds-rediscovering-the-internet.md';

async function setup() {
  const github = createFakeGitHub(loadRepo(root));
  const client = await signIn(createWorker({ fetch: github.fetch }));
  return { github, client };
}
const article = over => ({
  id: 'hello', title: 'こんにちは、世界 🎧', permalink: '', date: '2026-01-02T09:30', lang: 'ja',
  categories: ['ai'], tags: ['日本語', 'yes', 'a: b'], description: '説明「テスト」: #1', image: '', imageAlt: '',
  body: '# 見出し\n\n本文です。絵文字🎵\n', state: 'published', ...over,
});

test('digest matches the Python tooling for the existing posts', async () => {
  for (const file of [CASSETTE, NEWGROUNDS]) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(await sourceDigest(text), frontData(text).translation_source_sha256, file);
  }
});

test('saving an existing article unchanged makes no commit and alters no byte', async () => {
  const { github, client } = await setup();
  for (const id of ['cassetteman-story', 'newgrounds-rediscovering-the-internet']) {
    const loaded = (await client.call('GET', `/api/articles/${id}`)).data;
    const saved = await client.call('PUT', `/api/articles/${id}`, { fields: loaded.fields, baseSha: loaded.sha });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.unchanged, true);
  }
  assert.equal(github.state.commits.length, 0);
});

test('editing keeps unmanaged front matter, URL, date and filename', async () => {
  const { github, client } = await setup();
  const before = github.read(CASSETTE);
  const loaded = (await client.call('GET', '/api/articles/cassetteman-story')).data;
  const saved = await client.call('PUT', '/api/articles/cassetteman-story', {
    fields: { ...loaded.fields, title: '改題: CASSETTEMAN' }, baseSha: loaded.sha,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const after = github.read(CASSETTE);
  const [a, b] = [frontData(before), frontData(after)];
  assert.equal(b.title, '改題: CASSETTEMAN');
  for (const key of ['date', 'permalink', 'translation_files', 'discussion_term', 'archived_discussion_url', 'categories', 'description']) {
    assert.deepEqual(b[key], a[key], key);
  }
  assert.equal(splitDocument(after).body, splitDocument(before).body);
  // Old translations no longer match and therefore fall back to the source.
  assert.notEqual(b.translation_source_sha256, a.translation_source_sha256);
  assert.equal(b.translation_source_sha256, await sourceDigest(after));
  assert.equal(saved.data.sha, (await client.call('GET', '/api/articles/cassetteman-story')).data.sha);
});

test('creation preserves Japanese text and round-trips through YAML', async () => {
  const { github, client } = await setup();
  const response = await client.call('POST', '/api/articles', { fields: article() });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.path, '_posts/2026-01-02-hello.md');
  const text = github.read(response.data.path);
  const data = frontData(text);
  assert.equal(data.title, 'こんにちは、世界 🎧');
  assert.deepEqual(data.tags, ['日本語', 'yes', 'a: b']);
  assert.equal(data.permalink, '/posts/hello/');
  assert.equal(data.date, '2026-01-02 09:30:00 +0900');
  assert.equal(splitDocument(text).body, '# 見出し\n\n本文です。絵文字🎵\n');
  const loaded = (await client.call('GET', '/api/articles/hello')).data;
  assert.equal(loaded.fields.body, '# 見出し\n\n本文です。絵文字🎵');
  assert.equal(loaded.sha, response.data.sha);

  // Ruby (which Jekyll uses) must read the same values; "yes" must stay a string.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-yaml-'));
  fs.writeFileSync(path.join(dir, 'front.yml'), splitDocument(text).front);
  const ruby = JSON.parse(execFileSync('ruby', ['-ryaml', '-rjson', '-e',
    's = File.read(ARGV[0], encoding: "utf-8"); puts JSON.generate(YAML.respond_to?(:unsafe_load) ? YAML.unsafe_load(s) : YAML.load(s))', path.join(dir, 'front.yml')], { encoding: 'utf8' }));
  assert.deepEqual(ruby.tags, ['日本語', 'yes', 'a: b']);
  assert.equal(ruby.title, data.title);
});

test('draft -> scheduled -> published moves one file in one commit each', async () => {
  const { github, client } = await setup();
  const files = () => [...github.list('_posts/'), ...github.list('_drafts/'), ...github.list('_scheduled/')].filter(f => f.includes('hello'));
  let result = (await client.call('POST', '/api/articles', { fields: article({ state: 'draft' }) })).data;
  assert.deepEqual(files(), ['_drafts/hello.md']);
  const move = async fields => {
    const response = await client.call('PUT', '/api/articles/hello', { fields, baseSha: result.sha });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    result = response.data;
  };
  await move(article({ state: 'scheduled', date: '2099-05-01T12:00' }));
  assert.deepEqual(files(), ['_scheduled/hello.md']);
  await move(article({ state: 'published' }));
  assert.deepEqual(files(), ['_posts/2026-01-02-hello.md']);
  await move(article({ state: 'draft' }));
  assert.deepEqual(files(), ['_drafts/hello.md']);
  assert.equal(github.state.commits.length, 4);
});

test('future dates cannot be "published" and past dates cannot be scheduled', async () => {
  const { github, client } = await setup();
  for (const over of [{ state: 'published', date: '2099-01-01T00:00' }, { state: 'scheduled', date: '2020-01-01T00:00' }, { date: '2026-02-30T10:00' }]) {
    assert.equal((await client.call('POST', '/api/articles', { fields: article(over) })).status, 400);
  }
  assert.equal(github.state.commits.length, 0);
});

test('duplicates and conflicting updates are refused', async () => {
  const { github, client } = await setup();
  const first = (await client.call('POST', '/api/articles', { fields: article() })).data;
  assert.equal((await client.call('POST', '/api/articles', { fields: article({ title: '別の記事' }) })).status, 409);
  assert.equal((await client.call('POST', '/api/articles', { fields: article({ id: 'other', permalink: '/posts/hello/' }) })).status, 409);
  assert.equal((await client.call('POST', '/api/articles', { fields: article({ id: 'other', permalink: '/posts/cassetteman-story/' }) })).status, 409);

  const second = await client.call('PUT', '/api/articles/hello', { fields: article({ title: '二回目' }), baseSha: first.sha });
  assert.equal(second.status, 200);
  const stale = await client.call('PUT', '/api/articles/hello', { fields: article({ title: '古いタブ' }), baseSha: first.sha });
  assert.equal(stale.status, 409);
  assert.equal(frontData(github.read(first.path)).title, '二回目');
  assert.equal((await client.call('DELETE', '/api/articles/hello', { baseSha: first.sha })).status, 409);
});

test('retrying after a lost response succeeds without a second commit', async () => {
  const { github, client } = await setup();
  const fields = article();
  const first = (await client.call('POST', '/api/articles', { fields })).data;
  const retry = await client.call('POST', '/api/articles', { fields });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.unchanged, true);
  assert.equal(retry.data.sha, first.sha);
  const edited = article({ title: '編集' });
  await client.call('PUT', '/api/articles/hello', { fields: edited, baseSha: first.sha });
  const again = await client.call('PUT', '/api/articles/hello', { fields: edited, baseSha: first.sha });
  assert.equal(again.data.unchanged, true);
  assert.equal(github.state.commits.length, 2);
});

test('a concurrent commit is detected and the plan is rebuilt on top of it', async () => {
  const { github, client } = await setup();
  let raced = false;
  github.state.beforeCommit = () => {
    if (raced) return;
    raced = true;
    github.commit({ 'about.md': '---\nlayout: default\ntitle: About\npermalink: /about/\n---\nchanged elsewhere\n' }, 'other writer');
  };
  const response = await client.call('POST', '/api/articles', { fields: article() });
  assert.equal(response.status, 200);
  assert.match(github.read('about.md'), /changed elsewhere/);
  assert.ok(github.read('_posts/2026-01-02-hello.md'));
});

test('a GitHub outage leaves the repository untouched and is reported', async () => {
  const { github, client } = await setup();
  github.state.failNetwork = true;
  assert.equal((await client.call('POST', '/api/articles', { fields: article() })).status, 502);
  assert.equal(github.state.commits.length, 0);
});

test('changing a live URL needs explicit confirmation', async () => {
  const { client } = await setup();
  const loaded = (await client.call('GET', '/api/articles/cassetteman-story')).data;
  const body = { fields: { ...loaded.fields, permalink: '/posts/new-url/' }, baseSha: loaded.sha };
  const refused = await client.call('PUT', '/api/articles/cassetteman-story', body);
  assert.equal(refused.data.code, 'url_change');
  assert.equal((await client.call('PUT', '/api/articles/cassetteman-story', { ...body, confirmUrlChange: true })).status, 200);
});

test('path tricks, Liquid and unknown categories are rejected', async () => {
  const { github, client } = await setup();
  for (const over of [
    { id: '../../.github/workflows/x' }, { id: 'A B' }, { permalink: '/../x/' }, { permalink: '/admin/x/' },
    { image: '/assets/images/../../_config.yml' }, { image: 'javascript:alert(1)' }, { title: 'a\nlayout: x' },
    { body: '{% include_relative ../x %}' }, { body: '{{ site.data }}' }, { categories: ['nope'] }, { title: '' },
  ]) {
    assert.equal((await client.call('POST', '/api/articles', { fields: article(over) })).status, 400, JSON.stringify(over));
  }
  assert.equal(github.state.commits.length, 0);
  const raw = await client.call('POST', '/api/articles', { fields: article({ body: '{% raw %}{{ ok }}{% endraw %}' }) });
  assert.equal(raw.status, 200);
  for (const slug of ['../x', 'admin', 'a/b']) {
    assert.notEqual((await client.call('PUT', `/api/pages/${encodeURIComponent(slug)}`, { title: 'x', body: 'y' })).status, 200);
  }
});

test('deletion removes the article and its public translation files only', async () => {
  const { github, client } = await setup();
  const loaded = (await client.call('GET', '/api/articles/cassetteman-story')).data;
  const response = await client.call('DELETE', '/api/articles/cassetteman-story', { baseSha: loaded.sha });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(github.read(CASSETTE), undefined);
  assert.deepEqual(github.list('assets/i18n/').filter(f => f.includes('cassetteman')), []);
  assert.ok(github.read(NEWGROUNDS));
  assert.equal(github.state.commits.length, 1);
});

test('images are type and size checked and stored once', async () => {
  const { github, client } = await setup();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const first = await client.call('POST', '/api/images', { data: png.toString('base64') });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.match(first.data.path, /^\/assets\/images\/uploads\/[0-9a-f]{20}\.png$/);
  assert.deepEqual(github.bytes(first.data.path.slice(1)), png);
  await client.call('POST', '/api/images', { data: png.toString('base64') });
  assert.equal(github.state.commits.length, 1);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString('base64');
  assert.equal((await client.call('POST', '/api/images', { data: svg })).status, 415);
  const big = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]).toString('base64');
  assert.equal((await client.call('POST', '/api/images', { data: big })).status, 413);
});

test('categories and pages can be managed', async () => {
  const { github, client } = await setup();
  const before = github.read('_data/categories.yml');
  assert.equal((await client.call('POST', '/api/categories', { id: 'games', en: 'GAMES', ja: 'ゲーム' })).status, 200);
  assert.ok(github.read('_data/categories.yml').startsWith(before.trimEnd()), 'existing categories are untouched');
  assert.equal((await client.call('POST', '/api/categories', { id: 'mobile-apps', en: 'x', ja: 'x' })).status, 409);

  const about = (await client.call('GET', '/api/pages/about')).data;
  const unchanged = await client.call('PUT', '/api/pages/about', { title: about.title, body: about.body, baseSha: about.sha });
  assert.equal(unchanged.data.unchanged, true);
  const created = await client.call('PUT', '/api/pages/links', { title: 'リンク集', body: '本文' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(frontData(github.read('pages/links.md')).permalink, '/links/');
  assert.equal((await client.call('PUT', '/api/pages/links', { title: 'x', body: 'y' })).status, 409);
});

test('translations: existing ones load, saving links them, drafts get none', async () => {
  const { github, client } = await setup();
  const existing = (await client.call('GET', '/api/translations/cassetteman-story/fr')).data;
  assert.ok(existing.exists && existing.body.length > 100 && !existing.stale);

  const created = (await client.call('POST', '/api/articles', { fields: article({ lang: 'en' }) })).data;
  const save = await client.call('PUT', '/api/translations/hello/ko', {
    title: '안녕', body: '본문 <script>alert(1)</script> [x](javascript:alert(1))', articleSha: created.sha,
  });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  const payload = JSON.parse(github.read('assets/i18n/ko/posts/hello.json'));
  assert.ok(!payload.bodyHtml.includes('<script>') && !payload.bodyHtml.includes('javascript:'));
  const data = frontData(github.read(created.path));
  assert.equal(data.translation_files.ko, '/assets/i18n/ko/posts/hello.json');
  assert.equal(payload.sourceSha256, data.translation_source_sha256);
  assert.equal(payload.sourceSha256, await sourceDigest(github.read(created.path)));

  await client.call('POST', '/api/articles', { fields: article({ id: 'secret', state: 'draft' }) });
  const draft = (await client.call('GET', '/api/articles/secret')).data;
  assert.equal((await client.call('PUT', '/api/translations/secret/ko', { title: 'x', body: 'y', articleSha: draft.sha })).status, 400);
});

test('the dashboard reports published, draft and scheduled states', async () => {
  const { client } = await setup();
  await client.call('POST', '/api/articles', { fields: article({ id: 'd', state: 'draft' }) });
  await client.call('POST', '/api/articles', { fields: article({ id: 's', state: 'scheduled', date: '2099-01-01T00:00' }) });
  const { articles } = (await client.call('GET', '/api/articles')).data;
  const states = Object.fromEntries(articles.map(a => [a.id, a.state]));
  assert.equal(states.d, 'draft');
  assert.equal(states.s, 'scheduled');
  assert.equal(states['cassetteman-story'], 'published');
});
