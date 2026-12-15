// Run with Playwright installed in a separate tools directory via NODE_PATH.
const { chromium, firefox, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const origin = process.argv[2] || 'http://127.0.0.1:4000/blog/';
const output = process.argv[3];
if (!output) throw new Error('Provide an output directory outside the blog.');
fs.mkdirSync(output, { recursive: true });

const baseline = process.argv.includes('--baseline');
const target = new URL('posts/cassetteman-story/', origin).href;
const locales = ['en', 'ja', 'ko', 'zh-CN', 'zh-TW', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'uk', 'pl', 'nl', 'tr', 'ar', 'hi', 'th', 'vi', 'id'];
const languages = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };
const results = [];
async function regression(browser, engine) {
  const cases = [
    ['navigation and search', {}, async (page) => {
      await page.goto(origin);
      await page.locator('#search').fill('no-matching-article-007');
      await page.locator('#no-results').waitFor({ state: 'visible' });
      await page.locator('#search').fill('CASSETTEMAN');
      await page.locator('.entry').first().waitFor({ state: 'visible' });
      await page.locator('[data-category="mobile-apps"]').click();
      assert.equal(new URL(page.url()).searchParams.get('category'), 'mobile-apps');
      await page.locator('.entry').first().waitFor({ state: 'visible' });
    }],
    ['legacy URL', {}, async (page) => {
      const legacy = new URL('articles/2026/12/07/cassetteman-story-ja/?audit=1#comments', origin);
      await page.goto(legacy.href);
      await page.waitForURL(target + '?audit=1#comments');
    }],
    ['JavaScript disabled', { javaScriptEnabled: false, locale: 'ja' }, async (page) => {
      await page.goto(target);
      assert.equal(await page.locator('article').getAttribute('lang'), 'en');
      await page.locator('[data-article-body]').waitFor({ state: 'visible' });
    }],
    ['translation failure', { locale: 'ar' }, async (page) => {
      await page.route('**/assets/i18n/ar/posts/*.json', route => route.abort());
      await page.goto(target);
      await page.waitForFunction(() => document.documentElement.lang === 'ar');
      assert.equal(await page.locator('article').getAttribute('lang'), 'en');
      assert.equal(await page.locator('article').getAttribute('dir'), 'ltr');
    }],
    ['font failure', { locale: 'hi' }, async (page) => {
      await page.route('**/*.woff2', route => route.abort());
      await page.goto(target);
      await page.waitForFunction(() => document.querySelector('article').lang === 'hi');
      await page.locator('[data-article-body]').waitFor({ state: 'visible' });
    }],
  ];
  for (const [name, options, action] of cases) {
    const row = { engine, case: name };
    results.push(row);
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await action(page);
      row.status = 'passed';
    } catch (error) {
      row.status = 'failed';
      row.error = error.message;
    } finally {
      await context.close();
    }
  }
}

async function run() {
  for (const [engine, launcher] of Object.entries({ chromium, firefox, webkit })) {
    let browser;
    try {
      browser = await launcher.launch(engine === 'chromium' ? { chromiumSandbox: true } : {});
    } catch (error) {
      results.push({ engine, status: 'unavailable', error: error.message });
      continue;
    }
    try {
      if (!baseline) await regression(browser, engine);
      for (const locale of baseline ? ['en', 'ja'] : locales) {
        for (const width of [390, 1440]) {
          const row = { engine, locale, width };
          results.push(row);
          const context = await browser.newContext({ locale, viewport: { width, height: 900 } });
          try {
            await context.addInitScript(() => {
              window.auditMetrics = { lcp: null, cls: null, shifts: [] };
              let firstShift = -Infinity, lastShift = -Infinity, score = 0;
              for (const type of ['largest-contentful-paint', 'layout-shift']) {
                if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
                if (type === 'layout-shift') window.auditMetrics.cls = 0;
                new PerformanceObserver(list => {
                  for (const entry of list.getEntries()) {
                    if (type === 'largest-contentful-paint') window.auditMetrics.lcp = entry.startTime;
                    else if (!entry.hadRecentInput) {
                      if (entry.startTime - lastShift >= 1000 || entry.startTime - firstShift >= 5000) {
                        firstShift = entry.startTime;
                        score = 0;
                      }
                      lastShift = entry.startTime;
                      score += entry.value;
                      if (window.auditMetrics.shifts.length < 30) {
                        window.auditMetrics.shifts.push({
                          ms: entry.startTime,
                          score: entry.value,
                          elements: entry.sources.map(({ node }) => node?.id || node?.nodeName || null)
                        });
                      }
                      window.auditMetrics.cls = Math.max(window.auditMetrics.cls || 0, score);
                    }
                  }
                }).observe({ type, buffered: true });
              }
            });
            const page = await context.newPage();
            row.failedRequests = [];
            row.errors = [];
            page.on('requestfailed', r => row.failedRequests.push({ url: r.url(), error: r.failure()?.errorText }));
            page.on('pageerror', e => row.errors.push(e.message));
            const articleUrl = baseline
              ? new URL(`articles/2026/12/07/cassetteman-story-${locale}/`, origin).href
              : target;
            for (const state of ['cold', 'warm']) {
              const response = await page.goto(articleUrl, { waitUntil: 'load' });
              assert.ok(response?.ok(), articleUrl);
              if (!baseline) await page.waitForFunction(lang => document.querySelector('article')?.lang === lang, languages[locale] || locale);
              await page.evaluate(() => document.fonts.ready);
              await page.waitForTimeout(500);
              if (!baseline) {
                const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
                assert.ok(overflow <= 1, `Horizontal page overflow: ${overflow}px`);
              }
              row[state] = await page.evaluate(() => {
                const entries = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')];
                const sameOrigin = entries.filter(item => new URL(item.name).origin === location.origin);
                return { ...window.auditMetrics, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
                  requests: entries.length, transferBytes: entries.reduce((total, item) => total + item.transferSize, 0),
                  firstPartyRequests: sameOrigin.length,
                  firstPartyTransferBytes: sameOrigin.reduce((total, item) => total + item.transferSize, 0),
                  fontRequests: entries.filter(item => item.name.endsWith('.woff2')).map(item => ({
                    file: new URL(item.name).pathname.split('/').pop(), transferBytes: item.transferSize
                  })) };
              });
            }
            if (!baseline) {
              assert.equal(await page.locator('article').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
              const cjk = { ja: 'ja', ko: 'ko', 'zh-CN': 'zh_hans', 'zh-TW': 'zh_hant' }[locale];
              if (cjk) {
                const fonts = row.cold.fontRequests.map(font => font.file);
                assert.ok(fonts.some(file => file.endsWith(`-${cjk}.content.woff2`)), 'Expected CJK content font request');
                assert.ok(!fonts.some(file => file.endsWith(`-${cjk}.subset.woff2`)), 'Unexpected full CJK fallback request');
              }
              assert.deepEqual(row.errors, [], 'Uncaught page errors');
            }
            await page.screenshot({ path: `${output}/${engine}-${locale}-${width}.png` });
            row.status = 'passed';
          } catch (error) {
            row.status = 'failed';
            row.error = error.message;
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
  fs.writeFileSync(`${output}/report.json`, JSON.stringify(results, null, 2));
  if (!results.some(r => r.status === 'passed') || results.some(r => r.status === 'failed')) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
