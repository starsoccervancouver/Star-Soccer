/* Exercise the shipped entry documents with fictional sign-in data and controlled asset timing. */
const assert = require('node:assert/strict');
const { chromium, webkit, devices } = require('playwright');

async function check(browser, { url, width, mobile, missingStyles }) {
  const { serveCoachAssets } = await import('../private-attendance/cloudflare/coach-assets.mjs');
  const context = await browser.newContext({
    ...(mobile ? devices['iPhone 13'] : {}),
    viewport: { width, height: 620 }
  });
  const bootstrap = Promise.withResolvers(), logo = Promise.withResolvers();
  try {
    await context.route('**/*', async route => {
      const requestUrl = new URL(route.request().url());
      assert.equal(requestUrl.origin, new URL(url).origin);
      if (requestUrl.pathname.endsWith('/api/bootstrap')) {
        await bootstrap.promise;
        return route.fulfill({ json: { profile: null, csrfToken: 'fixture', googleEnabled: true } });
      }
      if (missingStyles && requestUrl.pathname.endsWith('.css')) return route.abort();
      if (requestUrl.pathname.endsWith('/coach-desk-mark.svg')) await logo.promise;
      const response = serveCoachAssets(new Request(requestUrl));
      assert.ok(response, 'Only sign-in and public assets may be requested');
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const boot = page.locator('#boot img'), google = page.locator('#google-signin-button');
    const center = el => el.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left + rect.width / 2;
    });
    async function fits() {
      const measurement = await page.evaluate(() => {
        window.scrollTo(1000, window.scrollY);
        return { width: document.documentElement.scrollWidth, offset: window.scrollX };
      });
      assert.ok(measurement.width <= width, 'Document is ' + measurement.width + 'px on a ' + width + 'px screen');
      assert.equal(measurement.offset, 0, 'The document must not scroll sideways');
    }
    await boot.waitFor(); await fits();
    const bootCenter = await center(boot);
    bootstrap.resolve();
    await google.waitFor();
    const fieldeskLogo = page.locator('#login .desk-wordmark img');
    assert.equal(await page.locator('#login [data-club-site]').count(), 0);
    if (!missingStyles) {
      assert.equal(await page.locator('#login p:visible').count(),0, 'No extra copy on the initial sign-in screen');
      assert.equal(await page.locator('#passkey-summary').innerText(), 'Use a passkey');
      assert.equal(await page.locator('#google-signin-button').innerText(), 'Continue with Google');
      const brand = page.locator('#login .desk-wordmark'), card = page.locator('#login .signin-card');
      assert.ok(Math.abs(await center(brand) - await center(card)) <= 1, 'Fieldesk is centred over the form');
      const rect = await brand.boundingBox();
      assert.ok(rect.y + rect.height < (await card.boundingBox()).y, 'Wordmark sits above the card');
    }
    const first = await fieldeskLogo.boundingBox();
    await fits();
    logo.resolve();
    await fieldeskLogo.evaluate(img => img.decode());
    await page.evaluate(() => document.fonts.ready);
    await fits();
    const loaded = await fieldeskLogo.boundingBox();
    assert.ok(Math.abs(first.height - loaded.height) <= 1 && Math.abs(first.width - loaded.width) <= 1,
      'The logo keeps its footprint while it decodes');
    if (!missingStyles) assert.ok(Math.abs(await center(google) - bootCenter) <= 1, 'Sign-in stays centered through loading');
    await page.locator('#passkey-summary').click();
    const email = page.locator('#signin-email');
    await email.focus(); await fits();
    if (!missingStyles) assert.ok(Math.abs(await center(email) - bootCenter) <= 1, 'Opening the passkey form keeps the same center');
  } finally {
    bootstrap.resolve(); logo.resolve(); await context.close();
  }
}

(async () => {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      await check(browser, { url: 'https://starsoccer.ca/coachdesk', width: 1280, mobile: false, missingStyles: false });
      for (const [url, width] of [['https://starsoccer.ca/coachdesk', 390], ['https://attendance.starsoccer.ca/workspace', 320]]) {
        for (const missingStyles of [true, false]) await check(browser, { url, width, mobile: true, missingStyles });
      }
    } finally { await browser.close(); }
  }
  const classic = await chromium.launch({
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar']
  });
  try { await check(classic, { url: 'https://starsoccer.ca/coachdesk', width: 390, mobile: false, missingStyles: false }); }
  finally { await classic.close(); }
  console.log('Phone sign-in stayed within the screen across boot, logo loading and passkey focus on both Coach Desk entries. Classic scrollbar alignment also passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
