/* Real Coach Desk frontend, authenticated handler and isolated SQLite. All mail and players are fictional. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { openDestination } = require('./coach-fixture-navigation.cjs');
const { runObservationLog } = require('./coach-observation-log-walkthrough.cjs');
const { runParentReport } = require('./coach-parent-report-walkthrough.cjs');
const { reportEmailFixture } = require('./parent-report-email-fixture.cjs');

const origin = 'https://starsoccer.ca';
const basePath = '/coachdesk';
const output = process.argv[2] || path.resolve('outputs/match-analysis-intake');
const recordId = n => 'rec' + String(n).padStart(14, '0');
const familyId = recordId(100);
const testPlayer = { id: recordId(101), name: 'Test Player', familyId };
const sibling = { id: recordId(102), name: 'Test Sibling', familyId };
const cases = [
  {
    kind: 'video', messageId: 'a100000000000001', subject: 'Video analysis pilot inquiry',
    emailBody: 'Could you review the player’s corner kicks in the practice recording?',
    focus: 'Corner-kick delivery into the six-yard area.',
    details: 'The two corner kicks start at 03:15 and 12:05 in the practice recording.',
    nextAction: 'Review both deliveries and choose a target for corner practice.',
    detailLabel: 'Video link or reference'
  },
  {
    kind: 'observation', messageId: 'a100000000000002', subject: 'Match observation pilot inquiry',
    emailBody: 'Could a coach watch the player take corners in our next practice match?',
    focus: 'How often does a corner land inside the six-yard area?',
    details: 'Jan 10, practice field A. The player takes the corners.',
    nextAction: 'Record where the first three corner kicks land.',
    detailLabel: 'Match date, time and field'
  }
];

async function fictionalMailbox() {
  const [{ classifyMessage }, { syncLedgerEvent }] = await Promise.all([
    import('../private-attendance/gmail-message.mjs'), import('../private-attendance/gmail-ledger.mjs')
  ]);
  const now = Date.parse('2026-11-29T18:00:00Z');
  const mailbox = 'desk@example.test';
  const messages = cases.map((item, i) => ({
    id: item.messageId, threadId: item.messageId, labelIds: ['INBOX'],
    internalDate: String(now + i), payload: {
      mimeType: 'text/plain', headers: [
        { name: 'Subject', value: item.subject }, { name: 'From', value: 'Test Guardian <guardian@example.test>' },
        { name: 'To', value: mailbox }
      ], body: { data: Buffer.from(item.emailBody).toString('base64url') }
    }
  }));
  const intake = [];
  const ledger = {
    async list(table, fields, filter) {
      if (table === 'families') return [{ id: familyId, fields: { Email: 'guardian@example.test' } }];
      assert.equal(table, 'intake');
      return filter ? intake.filter(({fields}) => filter === "{Message ID}='" + fields['Message ID'] + "'") : intake;
    },
    async save(table, fields, options) {
      assert.equal(table, 'intake', 'A match analysis inquiry must only create a question');
      assert.equal(options.key, 'Message ID');
      const row = { id: recordId(200 + intake.length), fields };
      intake.push(row);
      return row;
    }
  };
  for (const message of messages)
    await syncLedgerEvent(ledger, classifyMessage(message, {}, mailbox));
  assert.deepEqual(intake.map(row => row.fields.Kind), ['Question', 'Question']);
  assert.ok(intake.every(row => row.fields.Family[0] === familyId && !row.fields.Player));
  return {
    mailbox, now, ledger, labels: {},
    async read(resource) {
      const [collection, id] = resource.split('/');
      const message = messages.find(entry => entry.id === id);
      if (collection === 'threads' && message) return { messages: [message] };
      if (collection === 'messages' && message) return message;
      throw Error('GMAIL_404');
    }
  };
}

async function walkthrough() {
  const [{ openStore }, { createCoachStore }, { createCoachAuth }, { createCoachHandler },
    { serveCoachAssets }, inbox] = await Promise.all([
    import('../private-attendance/sqlite-store.mjs'), import('../private-attendance/coach-store.mjs'),
    import('../private-attendance/coach-auth.mjs'), import('../private-attendance/coach-http.mjs'),
    import('../private-attendance/cloudflare/coach-assets.mjs'), import('../private-attendance/attention-inbox.mjs')
  ]);
  const mailbox = await fictionalMailbox();
  const email = await reportEmailFixture({testPlayer,sibling,familyId,recordId,now:mailbox.now});
  assert.deepEqual((await inbox.attentionPage(mailbox, 'inquiries')).items.map(item => item.messageId),
    cases.map(item => item.messageId), 'Both parent emails enter the inquiry queue');
  const store = openStore();
  const ownerEmail = 'coach@example.test';
  const coaches = createCoachStore({ store, ownerEmail, ownerName: 'Demo Coach', clock: () => new Date(mailbox.now) });
  const auth = createCoachAuth({ store, coaches, origin, basePath });
  const signed = auth.createVerifiedSession(ownerEmail);
  const handler = createCoachHandler({
    coaches, auth, origin, basePath, assets: {}, cookieKey: 'x'.repeat(43),
    overview: async () => ({ sessions: [], observedAt: new Date(mailbox.now).toISOString() }),
    familyLedger: email.familyLedger, parentReportEmail:email.parentReportEmail, findParentReportEmail:email.findParentReportEmail,
    attention: async input => {
      if (input.action === 'match-analysis-source') {
        const original = await inbox.matchAnalysisSource(mailbox, input.id, input.mailbox);
        return original && { ...original, href: 'https://mail.google.com/mail/u/?authuser=desk%40example.test#all/' + original.messageId };
      }
      assert.ok(!input.action && !input.completionToken, 'Walkthrough only reads the inbox');
      if (input.kind === 'inquiries' && !input.history) {
        const page = await inbox.attentionPage(mailbox, 'inquiries');
        return { ...page, items: page.items.map(item => ({ ...item, completed: false })) };
      }
      return { items: [], resolved: [], next: null };
    }
  });
  const browser = await chromium.launch();
  try {
    await fs.mkdir(output, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1120, height: 850 }, serviceWorkers: 'block' });
    await context.addCookies([{ name: '__Host-ss_staff', value: signed.token, url: origin, secure: true, httpOnly: true, sameSite: 'Strict' }]);
    const errors = [], saved = [], moves = [];
    const fixtureNetwork = { pdfModuleDelay: null, emailDraftDelay: null, emailStatusDelay: null };
    await context.route('**/*', async route => {
      try {
        const req = route.request(), url = new URL(req.url());
        if (url.origin === 'https://mail.google.com') {
          // Capture the actual clicked destination in an isolated tab. Nothing
          // is forwarded to Gmail. The walkthrough resolves the tab's URL
          // against stored test messages after Chromium applies its fragment.
          assert.equal(req.method(),'GET');
          assert.ok(req.isNavigationRequest());
          return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Isolated draft navigation</title>'});
        }
        assert.equal(url.origin, origin, 'Every browser request must stay inside the fixture');
        if (url.pathname.endsWith('/match-analysis/report-email-draft') && fixtureNetwork.emailDraftDelay)
          await fixtureNetwork.emailDraftDelay;
        if (url.pathname.endsWith('/match-analysis/report-email-draft-status') && fixtureNetwork.emailStatusDelay)
          await fixtureNetwork.emailStatusDelay;
        if (url.pathname === basePath + '/assets/parent-report-pdf.js' && fixtureNetwork.pdfModuleDelay)
          await fixtureNetwork.pdfModuleDelay;
        let response = serveCoachAssets(new Request(req.url(), { method: req.method() }));
        if (!response) {
          const headers = await req.allHeaders();
          const body = req.postData();
          response = await handler(new Request(req.url(), { method: req.method(), headers, ...(body ? { body } : {}) }));
          if (url.pathname.endsWith('/match-analysis/link') && response.ok)
            saved.push({ input: JSON.parse(body), output: await response.clone().json() });
          if (url.pathname.endsWith('/match-analysis/move') && response.ok)
            moves.push(JSON.parse(body));
          assert.ok(response.ok, url.pathname + ' ' + response.status + ' ' + (response.ok ? '' : await response.clone().text()));
        }
        await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
      } catch (error) { errors.push(error.message); await route.abort(); }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(origin + basePath);
      await page.locator('#app').waitFor({ state: 'visible' });
      const editor = page.locator('#match-analysis-editor');
      const card = page.locator('#player-profile-detail');
      const analysis = card.locator('#profile-match-analysis');
      async function openHistory(player = testPlayer) {
        await card.getByRole('heading', { level: 2, name: player.name, exact: true }).waitFor();
        if (!await analysis.evaluate(element => element.open)) await analysis.locator('summary').click();
      }
      async function openOtherCard(player) {
        await card.locator('#profile-back').click();
        await page.locator('[data-profile-id="' + player.id + '"]').click();
        await openHistory(player);
      }
      for (const item of cases) {
        await openDestination(page, 'attention');
        await page.getByRole('button', { name: 'Inbox', exact: true }).click();
        const row = page.locator('.report-row').filter({ hasText: item.subject });
        await row.getByRole('button', { name: 'Match Analysis intake' }).click();
        const player = editor.getByRole('combobox', { name: /Player card/ });
        await player.waitFor();
        assert.equal(await player.inputValue(), '', 'The parent email must not pick either sibling');
        const original = editor.getByRole('link', { name: 'Read original inquiry' });
        assert.equal(new URL(await original.getAttribute('href')).hash, '#all/' + item.messageId);
        await player.selectOption(testPlayer.id);
        await editor.getByLabel('Development focus').fill(item.focus);
        await editor.getByLabel(item.detailLabel).fill(item.details);
        await editor.getByLabel('Next action').fill(item.nextAction);
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 844 });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), item.kind + ' intake fits ' + width + 'px');
        }
        await page.setViewportSize({ width: 1120, height: 850 });
        await editor.getByRole('heading').focus();
        await editor.screenshot({ path: path.join(output, item.kind + '-intake.png') });
        await editor.getByRole('button', { name: 'Link inquiry to player card' }).click();
        await editor.getByText('Open player card', { exact: true }).click();
        await openHistory();
        await analysis.getByText(item.focus, { exact: false }).first().waitFor();
      }
      assert.equal(saved.length, 2);
      for (const [i, { input, output: reply }] of saved.entries()) {
        assert.equal(input.messageId, cases[i].messageId);
        assert.equal(reply.intake.playerId, testPlayer.id);
        assert.equal(reply.intake.kind, cases[i].kind);
      }
      // Replaying a successful write models a lost response and retry with the original version.
      const replay = await handler(new Request(origin + basePath + '/api/match-analysis/link', {
        method: 'POST', headers: { origin, 'content-type': 'application/json',
          cookie: '__Host-ss_staff=' + signed.token, 'x-csrf-token': signed.csrf },
        body: JSON.stringify(saved[0].input)
      }));
      assert.equal(replay.status, 200);
      await page.reload();
      await openDestination(page, 'profiles');
      if (!await card.getByRole('heading', { level: 2, name: testPlayer.name, exact: true }).isVisible())
        await page.locator('[data-profile-id="' + testPlayer.id + '"]').click();
      await openHistory();
      for (const item of cases) {
        await analysis.getByText(item.focus, { exact: false }).first().waitFor();
        assert.equal(await analysis.getByText(item.focus, { exact: false }).count(), 1);
        assert.ok((await analysis.innerText()).includes(item.details));
        assert.ok((await analysis.innerText()).includes(item.nextAction));
      }
      await card.screenshot({ path: path.join(output, 'test-player-card.png') });
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Player card fits ' + width + 'px');
      }
      const observation = analysis.locator('article').filter({ hasText: cases[1].focus });
      await observation.getByRole('button', {name:'Review intake'}).click();
      await editor.getByRole('button', {name:'Save intake changes'}).waitFor();
      assert.equal(await editor.getByLabel('Development focus').inputValue(), cases[1].focus);
      assert.equal(await editor.getByRole('combobox', {name:/Player card/}).isDisabled(), true);
      async function move(to, from, checkCancel = false) {
        const choose = editor.getByRole('button', {name:'Change linked player', exact:true});
        const destination = editor.getByRole('combobox', {name:/New player card/i});
        const confirm = editor.getByRole('button', {name:'Move inquiry', exact:true});
        await choose.click();
        assert.equal(await destination.inputValue(), '', 'Changing a card requires a fresh selection');
        await destination.selectOption(to.id);
        if (checkCancel) {
          page.once('dialog', dialog => dialog.dismiss());
          await confirm.click();
          assert.equal(moves.length, 0, 'Dismissing the confirmation must not issue a move');
          await editor.getByRole('button', {name:'Cancel', exact:true}).click();
          assert.equal(await destination.isVisible(), false);
          await choose.click();
          await destination.selectOption(to.id);
        }
        page.once('dialog', async dialog => {
          assert.ok(dialog.message().includes(from.name) && dialog.message().includes(to.name));
          await dialog.accept();
        });
        await Promise.all([
          page.waitForResponse(response => response.url().endsWith('/match-analysis/move')),
          confirm.click()
        ]);
        await editor.getByRole('button', {name:'Open player card'}).click();
        await openHistory(to);
        await analysis.getByText(cases[1].focus, {exact:true}).waitFor();
        assert.ok((await analysis.innerText()).includes(cases[1].nextAction));
      }
      await move(sibling, testPlayer, true);
      assert.equal(await analysis.locator('article').count(), 1);
      await openOtherCard(testPlayer);
      await analysis.getByText(cases[0].focus, {exact:true}).waitFor();
      assert.equal(await analysis.locator('article').count(), 1);
      await openOtherCard(sibling);
      await observation.getByRole('button', {name:'Review intake'}).click();
      await move(testPlayer, sibling);
      assert.equal(await analysis.locator('article').count(), 2);
      assert.deepEqual(moves.map(({messageId,fromPlayerId,playerId}) => [messageId,fromPlayerId,playerId]),
        [[cases[1].messageId,testPlayer.id,sibling.id],[cases[1].messageId,sibling.id,testPlayer.id]]);
      await openOtherCard(sibling);
      await analysis.getByText(/no .*inquir|no match analysis/i).waitFor();
      const siblingCard = await analysis.innerText();
      assert.ok(cases.every(item => !siblingCard.includes(item.focus)));
      await runObservationLog({
        page, card, testPlayer, sibling, cases, openOtherCard,
        output: process.argv[3] || path.resolve('outputs/match-observation-log')
      });
      await runParentReport({
        page, card, testPlayer, sibling, openOtherCard, fixtureNetwork, email,
        async seedNewerReport(input) {
          const response = await handler(new Request(origin + basePath + '/api/match-analysis/report',{
            method:'POST',headers:{origin,'content-type':'application/json',cookie:'__Host-ss_staff='+signed.token,'x-csrf-token':signed.csrf},
            body:JSON.stringify(input)
          }));
          assert.equal(response.status,200,'A second saved report is available on the same fictional player card');
        },
        output: process.argv[4] || path.resolve('outputs/test-parent-report'),
        pdfOutput: process.argv[5] || path.resolve('outputs/test-parent-pdf'),
        emailOutput: process.argv[6] || path.resolve('outputs/test-parent-email')
      });
      assert.deepEqual(errors, []);
      console.log('Test Player: one Video Analysis and one Match Observation after reload and replay. Cancelled correction made no request. Confirmed correction produced one inquiry on each card, then restoring the original link left the sibling with zero. Fictional walkthrough images in ' + output);
    } catch (error) {
      if (errors.length) console.error(errors.join('\n'));
      console.error((await page.locator('.tab-panel:visible').innerText()).slice(-2000));
      throw error;
    }
  } finally { await browser.close(); store.close(); }
}
walkthrough().catch(error => { console.error(error); process.exitCode = 1; });
