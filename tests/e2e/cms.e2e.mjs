// Browser workflows against the real admin page and the real Worker code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { startServers } from './server.mjs';
import { frontData } from '../../cloudflare/src/content.js';
import { OWNER_ID } from '../cms/fake-github.mjs';

const shots = process.env.SHOTS_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'cms-shots-'));
const app = await startServers();
const browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });
const problems = [];
let passed = 0;

async function open(options = {}) {
  const context = await browser.newContext({ locale: 'ja-JP', timezoneId: 'America/New_York', ...options });
  const page = await context.newPage();
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (/Content Security Policy/i.test(message.text())) problems.push(`csp: ${message.text()}`);
  });
  page.answers = [];
  page.dialogs = [];
  page.on('dialog', dialog => {
    page.dialogs.push(dialog.message());
    const accept = page.answers.length ? page.answers.shift() : true;
    accept ? dialog.accept() : dialog.dismiss();
  });
  return page;
}

async function step(name, task) {
  try {
    await task();
    passed++;
    console.log(`PASS ${name}`);
  } catch (error) {
    console.log(`FAIL ${name}\n${error.stack}`);
    throw error;
  }
}

const notice = (page, text) => page.locator('#notice', { hasText: text }).waitFor({ timeout: 10000 });
const login = async page => {
  await page.goto(app.adminUrl);
  await page.click('#login');
  await page.locator('#view-list').waitFor();
  await page.locator('#articles li strong').first().waitFor();
};
const openArticle = async (page, title) => {
  await page.click('[data-nav="list"]');
  await page.locator('#articles li', { hasText: title }).getByRole('button', { name: '編集', exact: true }).click();
  await page.locator('#view-editor').waitFor();
};
const count = (page, state) => page.locator(`#count-${state}`).textContent().then(Number);
const post = () => app.github.list('_posts/').find(f => f.endsWith('-e2e-article.md'));
const BODY = '## 日本語の見出し\n\n**太字** と絵文字 🎧 と [リンク](https://example.com)。\n\n<img src=x onerror="window.pwned=1">\n';

const page = await open({ viewport: { width: 1280, height: 900 } });
try {
  await step('signed-out visitors see only the login screen', async () => {
    await page.goto(app.adminUrl);
    await page.locator('#login').waitFor();
    assert.equal(await page.locator('#view-list').isVisible(), false);
    assert.equal(app.github.state.requests.length, 0);
  });

  await step('a non-owner account is rejected', async () => {
    app.github.state.user.id = 1;
    await page.click('#login');
    await notice(page, '管理権限がありません');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('av-session')), null);
    app.github.state.user.id = OWNER_ID;
    app.github.state.revoked.length = 0;
  });

  await step('a forged session does not open the dashboard', async () => {
    await page.evaluate(() => sessionStorage.setItem('av-session', 'forged'));
    await page.reload();
    await page.locator('#login').waitFor();
    await notice(page, 'ログイン');
  });

  await step('owner signs in; code is removed from the address bar', async () => {
    await login(page);
    assert.equal(page.url(), app.adminUrl);
    assert.equal(await count(page, 'published'), 2);
    await page.locator('#deploy', { hasText: '成功' }).waitFor();
  });

  await step('an article title opens its editor', async () => {
    const title = await page.locator('#articles li strong').first().textContent();
    await page.locator('#articles li strong button').first().click();
    await page.locator('#view-editor').waitFor();
    assert.equal(await page.inputValue('#f-title'), title);
    await page.click('[data-nav="list"]');
    await page.locator('#view-list').waitFor();
  });

  await step('new article: Japanese text, live preview, no script execution', async () => {
    await page.click('#new-article');
    await page.fill('#f-title', 'E2E Article');
    assert.equal(await page.inputValue('#f-id'), 'e2e-article');
    assert.equal(await page.inputValue('#f-permalink'), '/posts/e2e-article/');
    await page.fill('#f-title', 'ブラウザから書いた記事');
    await page.fill('#f-id', 'e2e-article');
    await page.fill('#f-permalink', '/posts/e2e-article/');
    await page.getByLabel('AI (AI)').check();
    await page.fill('#f-tags', 'テスト、CMS');
    await page.fill('#f-description', '概要です');
    await page.selectOption('#f-lang', 'ja');
    await page.fill('#f-body', BODY);
    await page.locator('#live h2', { hasText: '日本語の見出し' }).waitFor();
    assert.equal(await page.locator('#live strong').textContent(), '太字');
    assert.equal(await page.evaluate(() => window.pwned), undefined);
  });

  await step('toolbar wraps the selection', async () => {
    await page.locator('#f-body').press('ControlOrMeta+End');
    await page.click('[data-md="bold"]');
    assert.match(await page.inputValue('#f-body'), /\*\*太字\*\*$/);
  });

  await step('image upload resizes, inserts and previews; bad files are refused', async () => {
    const base64 = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 2400, height: 1200 });
      const context = canvas.getContext('2d');
      context.fillStyle = '#4baf32';
      context.fillRect(0, 0, 2400, 1200);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.locator('#f-body').press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.setInputFiles('#body-file', { name: '写真.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
    await notice(page, '画像をアップロードしました');
    assert.match(await page.inputValue('#f-body'), /!\[写真\]\(\/blog\/assets\/images\/uploads\/[0-9a-f]{20}\.webp\)/);
    await page.waitForFunction(() => document.querySelector('#live img[src^="blob:"]')?.naturalWidth === 1600);
    await page.setInputFiles('#cover-file', { name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
    await page.waitForFunction(() => document.querySelector('#cover-preview')?.naturalWidth === 1600);
    await page.setInputFiles('#body-file', { name: 'x.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    await notice(page, '画像を選んでください');
    assert.equal(app.github.list('assets/images/uploads/').length, 1);
  });

  await step('final preview shows the styled article', async () => {
    await page.click('#final');
    const frame = page.frameLocator('#final-frame');
    await frame.locator('h1', { hasText: 'ブラウザから書いた記事' }).waitFor();
    await frame.locator('.prose h2').waitFor();
    assert.equal(await frame.locator('body').evaluate(b => getComputedStyle(b).backgroundColor), 'rgb(11, 14, 17)');
    await page.screenshot({ path: path.join(shots, 'final-preview.png') });
    await page.click('#final-close');
  });

  await step('save as draft goes to _drafts only', async () => {
    await page.click('#save-draft');
    await notice(page, '下書きを保存しました');
    assert.deepEqual(app.github.list('_drafts/'), ['_drafts/e2e-article.md']);
    assert.equal(post(), undefined);
    assert.equal(frontData(app.github.read('_drafts/e2e-article.md')).title, 'ブラウザから書いた記事');
    await page.screenshot({ path: path.join(shots, 'editor-desktop.png') });
  });

  await step('publish asks for confirmation, then moves to _posts', async () => {
    page.answers.push(false);
    await page.click('#save-published');
    assert.equal(post(), undefined);
    await page.click('#save-published');
    await notice(page, '公開しました');
    assert.match(post(), /^_posts\/\d{4}-\d{2}-\d{2}-e2e-article\.md$/);
    assert.deepEqual(app.github.list('_drafts/'), []);
    const data = frontData(app.github.read(post()));
    assert.deepEqual(data.tags, ['テスト', 'CMS']);
    assert.equal(data.image_width, 1600);
  });

  await step('edit the published article and keep its URL and date', async () => {
    await openArticle(page, 'ブラウザから書いた記事');
    const before = frontData(app.github.read(post()));
    await page.fill('#f-title', '更新したタイトル');
    await page.click('#save-published');
    await notice(page, '公開しました');
    const after = frontData(app.github.read(post()));
    assert.equal(after.title, '更新したタイトル');
    assert.equal(after.date, before.date);
    assert.equal(after.permalink, before.permalink);
  });

  await step('a translation can be saved from the editor', async () => {
    await page.locator('#translations summary').click();
    await page.selectOption('#t-lang', 'ko');
    await page.locator('#translation-note', { hasText: 'まだありません' }).waitFor();
    await page.fill('#t-title', '제목');
    await page.fill('#t-body', '본문');
    await page.click('#t-save');
    await notice(page, '翻訳を保存しました');
    assert.ok(app.github.read('assets/i18n/ko/posts/e2e-article.json'));
  });

  await step('a concurrent change elsewhere is not overwritten', async () => {
    const file = post();
    app.github.commit({ [file]: app.github.read(file).replace('更新したタイトル', '別の端末の変更') }, 'elsewhere');
    await page.fill('#f-title', 'この画面の変更');
    await page.click('#save-published');
    await notice(page, '他の場所で更新されています');
    assert.match(app.github.read(file), /別の端末の変更/);
  });

  await step('network failure keeps the text, and retrying succeeds', async () => {
    await page.click('[data-nav="list"]');
    await openArticle(page, '別の端末の変更');
    if (await page.locator('#restore').isVisible()) await page.click('#restore-no');
    await page.locator('#meta summary').click();
    await page.fill('#f-description', 'オフラインで編集');
    app.control.offline = true;
    await page.click('#save-published');
    await notice(page, '通信に失敗しました');
    assert.equal(await page.inputValue('#f-description'), 'オフラインで編集');
    app.control.offline = false;
    await page.click('#save-published');
    await notice(page, '公開しました');
    assert.equal(frontData(app.github.read(post())).description, 'オフラインで編集');
  });

  await step('expired session: sign in again and restore unsaved work', async () => {
    await page.fill('#f-title', '未保存のタイトル');
    app.github.state.revoked.push('gho_fake_token'); // GitHub ends the session
    await page.click('#save-published');
    await page.locator('#view-login').waitFor();
    app.github.state.revoked.length = 0;
    await login(page);
    await openArticle(page, '別の端末の変更');
    await page.click('#restore-yes');
    assert.equal(await page.inputValue('#f-title'), '未保存のタイトル');
    await page.click('#save-published');
    await notice(page, '公開しました');
  });

  await step('schedule an article; it is listed as scheduled, not published', async () => {
    await page.click('[data-nav="list"]');
    await page.click('#new-article');
    await page.fill('#f-title', '予約の記事');
    assert.match(await page.inputValue('#f-id'), /^post-\d{12}$/);
    await page.fill('#f-id', 'e2e-scheduled');
    await page.fill('#f-permalink', '/posts/e2e-scheduled/');
    await page.fill('#f-date', '2099-04-01T09:00');
    await page.fill('#f-body', '予約本文');
    await page.click('#save-published');
    await notice(page, '予約公開');
    await page.click('#save-scheduled');
    await notice(page, '予約しました');
    assert.deepEqual(app.github.list('_scheduled/'), ['_scheduled/e2e-scheduled.md']);
    assert.equal(frontData(app.github.read('_scheduled/e2e-scheduled.md')).date, '2099-04-01 09:00:00 +0900');
    await page.click('[data-nav="list"]');
    await page.locator('[data-filter="scheduled"]').click();
    await page.locator('#articles li', { hasText: '予約の記事' }).waitFor();
    assert.equal(await page.locator('#articles li').count(), 1);
    await page.locator('[data-filter="all"]').click();
    await page.fill('#search', 'newgrounds');
    assert.equal(await page.locator('#articles li').count(), 1);
    await page.fill('#search', '');
    await page.screenshot({ path: path.join(shots, 'dashboard-desktop.png') });
  });

  await step('delete needs confirmation', async () => {
    await openArticle(page, '予約の記事');
    page.answers.push(false);
    await page.click('#delete');
    assert.equal(app.github.list('_scheduled/').length, 1);
    await page.click('#delete');
    await notice(page, '削除しました');
    assert.equal(app.github.list('_scheduled/').length, 0);
  });

  await step('categories and fixed pages', async () => {
    await page.click('[data-nav="categories"]');
    await page.fill('#c-id', 'games');
    await page.fill('#c-en', 'GAMES');
    await page.fill('#c-ja', 'ゲーム');
    await page.click('#c-add');
    await notice(page, 'カテゴリーを追加しました');
    await page.locator('#categories li', { hasText: 'ゲーム' }).waitFor();
    await page.click('[data-nav="pages"]');
    await page.locator('#pages li', { hasText: 'About' }).getByRole('button').click();
    await page.locator('#page-form').waitFor();
    await page.fill('#p-title', 'About me');
    await page.click('#p-save');
    await notice(page, 'ページを保存しました');
    assert.equal(frontData(app.github.read('about.md')).title, 'About me');
  });

  await step('logout revokes the session and clears the browser', async () => {
    await page.click('#logout');
    await page.locator('#view-login').waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('av-session')), null);
    assert.ok(app.github.state.revoked.includes('gho_fake_token'));
    await page.reload();
    await page.locator('#view-login').waitFor();
    app.github.state.revoked.length = 0;
  });

  await step('mobile: every screen fits and write/preview tabs work', async () => {
    const mobile = await open({ ...devices['iPhone 13'], defaultBrowserType: undefined });
    const fits = async label => {
      const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${label} overflows by ${overflow}px`);
    };
    await login(mobile);
    await fits('dashboard');
    await mobile.screenshot({ path: path.join(shots, 'dashboard-mobile.png') });
    await openArticle(mobile, '未保存のタイトル');
    await mobile.locator('#meta summary').click();
    await fits('editor settings');
    assert.equal(await mobile.locator('#live').isVisible(), false);
    await mobile.locator('#f-body').fill(`長いURL https://example.com/${'a'.repeat(200)}\n\n\`\`\`\n${'x'.repeat(300)}\n\`\`\``);
    await fits('editor');
    await mobile.screenshot({ path: path.join(shots, 'editor-mobile.png') });
    await mobile.click('#tab-preview');
    await mobile.locator('#live pre').waitFor();
    assert.equal(await mobile.locator('#f-body').isVisible(), false);
    await fits('preview');
    await mobile.click('#tab-write');
    await mobile.click('#final');
    await fits('final preview');
    await mobile.click('#final-close');
    await mobile.click('[data-nav="pages"]');
    await fits('pages');
    await mobile.click('[data-nav="categories"]');
    await fits('categories');
    await mobile.context().close();
  });

  assert.deepEqual(problems, []);
  console.log(`\n${passed} browser steps passed. Screenshots: ${shots}`);
} catch (error) {
  await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {});
  console.log(problems.join('\n'));
  console.log(`Screenshots: ${shots}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.close();
}
