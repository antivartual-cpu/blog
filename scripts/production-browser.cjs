// Real browser visits only. Never POST to the analytics endpoint directly.
const { chromium, firefox, webkit } = require('playwright');
const fs = require('node:fs');
const production = 'https://antivartual-cpu.github.io/blog/';
const report = [];
const kind = url => {
  const { hostname, pathname } = new URL(url);
  if (hostname === 'static.cloudflareinsights.com' && pathname.endsWith('/beacon.min.js')) return 'beacon';
  if ((hostname === 'cloudflareinsights.com' || hostname === 'antivartual-cpu.github.io') &&
      pathname.replace(/\/$/, '').endsWith('/cdn-cgi/rum')) return 'rum';
  return '';
};
(async () => {
  for (const [name, launcher] of Object.entries({ chromium, firefox, webkit })) {
    const row = { engine: name, requests: [], messages: [] };
    report.push(row);
    let browser;
    try {
      browser = await launcher.launch(name === 'chromium' ? { chromiumSandbox: true } : {});
      const context = await browser.newContext();
      const observe = (request, extra = {}) => {
        const type = kind(request.url());
        if (type) row.requests.push({ type, method: request.method(), ...extra });
      };
      context.on('request', r => observe(r, { phase: 'start' }));
      context.on('requestfailed', r => observe(r, { failure: r.failure()?.errorText }));
      context.on('response', r => observe(r.request(), { status: r.status() }));
      const page = await context.newPage();
      page.on('console', m => {
        const message = m.text();
        if (/cloudflareinsights|blocked|tracking|cors|content security policy/i.test(message)) {
          row.messages.push({ level: m.type(), message });
        }
      });
      row.navigationStatus = (await page.goto(production, { waitUntil: 'load', timeout: 15000 }))?.status();
      await page.waitForTimeout(1200);
      // Leaving the document allows beacons sent at page hide to complete.
      await page.goto('about:blank');
      await page.waitForTimeout(1200);
      await context.close();
    } catch (error) {
      row.error = error.message;
    } finally {
      if (browser) await browser.close();
    }
    row.analytics = Object.fromEntries(['beacon', 'rum'].map(type => [
      type, row.requests.some(r => r.type === type && r.status >= 200 && r.status < 300)
        ? 'successful HTTP response'
        : row.requests.some(r => r.type === type) ? 'observed without successful HTTP response' : 'not observed'
    ]));
  }
  fs.writeFileSync(process.argv[2], JSON.stringify(report, null, 2));
})().catch(e => { console.error(e); process.exitCode = 1; });
