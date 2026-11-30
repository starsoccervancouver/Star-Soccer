/* A coach marks fictional attendance while the server's latest roster is held in flight. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const fixtureFonts = require('./coach-fixture-fonts.cjs');
const { openSession, leaveGroup } = require('./coach-fixture-navigation.cjs');

const origin = 'https://roster.example.test';
const today = '2026-11-27';
const now = today + 'T20:00:00Z';
const rid = n => 'rec' + String(n).padStart(14, '0');
const direct = origin + '/workspace#view=plan&session=' + rid(1) + '&section=attendance';
const profile = { name: 'Fixture Owner', email: 'owner@example.test', role: 'owner', familyAccess: true };
const player = (n, name, actualAttendance = 'Not marked') => ({
  name, actualAttendance, playerId: rid(100+n), attendanceId: rid(200+n), kind: 'dropin', status: 'Yes', issues: [],
});
const original = [player(1, 'Avery Example'), player(2, 'Blake Example'), player(3, 'Casey Example')];
const session = players => ({
  id: rid(1), programId: rid(10), label: 'Fictional Friday', date: today, time: '4:00 PM', location: 'Test field',
  status: 'Scheduled', capacity: 20, expected: players.length, capacityUsed: players.length, counts: {}, issues: [], players,
});
const desk = (sessions, actor = profile) => ({
  profile: actor, sessions, notes: [], tasks: [], observedAt: now,
  booksAvailable: actor.role === 'owner', paymentRecordingAvailable: actor.role === 'owner',
});
const assets = { '/workspace/assets/passkeys.js': { type: 'text/javascript', body: '' } };
for (const [url, file, type] of [
  ['/workspace','workspace.html','text/html'], ['/workspace/assets/workspace.css','workspace.css','text/css'],
  ['/workspace/assets/workspace.js','workspace.js','text/javascript'], ['/assets/app.css','app.css','text/css'],
  ['/assets/logo.svg','logo.svg','image/svg+xml'],
]) assets[url] = { type, body: fs.readFileSync('private-attendance/web/' + file) };
fixtureFonts(assets);

function gate() {
  const started = Promise.withResolvers(), result = Promise.withResolvers();
  return {
    async started() {
      let timer;
      try {
        await Promise.race([started.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Expected fixture request did not start')), 5000);
        })]);
      } finally { clearTimeout(timer); }
    },
    respond: result.resolve, wait: () => { started.resolve(); return result.promise; },
  };
}

async function fixture(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(now));
  const state = {
    actor: profile, snapshot: null, live: desk([session(original)]), writes: [], bootHeaders: [], readHeaders: [], errors: [],
    cold: null, refresh: null, marks: new Map(),
  };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin === origin && assets[path]) return route.fulfill({ contentType: assets[path].type, body: assets[path].body });
    const op = path.replace('/workspace/api/', ''), headers = req.headers();
    const reply = (json, status = 200) => route.fulfill({ json, status });
    if (url.origin === origin && op === 'bootstrap') {
      state.bootHeaders.push(headers);
      const boot = { profile: state.actor, csrfToken: 'fictional-token', googleEnabled: true };
      if (!state.actor || headers['x-coach-desk'] !== 'full') return reply(boot);
      if (headers['x-coach-start'] === 'balances-first' && state.actor.role === 'owner') {
        return reply({ ...boot, balanceSnapshot: { rows: [], checkedAt: Date.parse(now) }, paymentRecordingAvailable: true });
      }
      if (state.snapshot && headers['x-coach-roster'] === 'last-checked') {
        return reply({ ...boot, desk: { ...state.snapshot, rosterLastChecked: true } });
      }
      if (state.cold) await state.cold.wait();
      return reply({ ...boot, desk: state.live });
    }
    if (url.origin === origin && op === 'desk') {
      state.readHeaders.push(headers);
      if (headers['x-coach-roster'] === 'refresh' && state.refresh) {
        const { body, status = 200 } = await state.refresh.wait();
        return reply(body, status);
      }
      if (state.snapshot && headers['x-coach-roster'] === 'last-checked') return reply({ ...state.snapshot, rosterLastChecked: true });
      return reply(state.live);
    }
    if (url.origin === origin && op === 'attendance') {
      const payload = req.postDataJSON();
      state.writes.push(payload);
      assert.equal(req.method(), 'POST');
      assert.equal(headers['x-csrf-token'], 'fictional-token');
      const step = state.marks.get(payload.playerId);
      assert(step, 'Unexpected attendance write');
      const { body, status = 200 } = await step.wait();
      return reply(body, status);
    }
    if (url.origin === origin && op === 'session') return reply({ plan: { version: 0, content: {} } });
    if (url.origin === origin && op === 'session-books') return reply({ rows: [], checkedAt: Date.parse(now) });
    if (url.origin === origin && op === 'review-visit-balance') {
      return reply({ state: 'due', dueCents: 2500, playerId: req.postDataJSON().playerId, bookingId: rid(300) });
    }
    state.errors.push('Unexpected request to ' + path);
    return route.abort();
  });
  return { page, state };
}

const seat = (page, n) => page.locator('#roster [data-seat="' + rid(200+n) + '"]');
const statusIs = (page, n, text) => seat(page, n).locator('.attendance-status').filter({ hasText: new RegExp('^' + text + '$') }).waitFor();

async function verifyDurableMark(browser) {
  const { page, state } = await fixture(browser);
  const first = gate(), nextMark = gate(), statusRead = gate(), finalRead = gate(), rosterRead = gate();
  const checks = [];
  state.marks.set(rid(101), first);
  await page.route('**/workspace/api/attendance/status', async route => {
    const request = route.request();
    assert.equal(request.method(), 'POST');
    if (state.actor.role === 'coach') {
      // An opaque tab receipt may still be looked up after the shared device changes hands.
      assert.equal(request.postDataJSON().commandId, state.writes[1].commandId);
      return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
    }
    assert.deepEqual(request.postDataJSON(), { commandId: state.writes[0].commandId });
    checks.push(request.postDataJSON());
    const answer = await (checks.length === 1 ? statusRead : finalRead).wait();
    return route.fulfill({ json: answer });
  });
  try {
    await page.goto(direct);
    await seat(page, 1).getByRole('button', { name: 'Present', exact: true }).click();
    await first.started();
    const saving = seat(page, 1).locator('.attendance-status').filter({ hasText: /Present.*Saving/ });
    await saving.waitFor();
    assert(await page.locator('#planner-home').isEnabled(), 'A saving mark only locks its own row');
    await leaveGroup(page);
    await openSession(page, state.live.sessions, rid(1));
    await saving.waitFor();
    assert(await seat(page, 1).getByRole('button', { name: 'Absent', exact: true }).isDisabled());
    assert(await seat(page, 2).getByRole('button', { name: 'Absent', exact: true }).isEnabled());

    state.snapshot = { ...state.live, pendingAttendance: [state.writes[0]] };
    state.refresh = rosterRead;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await saving.waitFor();
    await statusRead.started();
    statusRead.respond({ state: 'pending' });
    await finalRead.started();
    assert(await saving.isVisible(), 'A pending status never clears the saving indicator');
    finalRead.respond({ state: 'confirmed', status: 'Present' });
    await statusIs(page, 1, 'Present');
    await rosterRead.started();
    rosterRead.respond({ body: state.live });
    await page.locator('#attendance-freshness').filter({ hasNotText: 'Updating' }).waitFor();
    await statusIs(page, 1, 'Present');
    assert.equal(state.writes.length, 1, 'Neither navigation nor refresh resubmits the mark');
    assert.deepEqual(state.errors, []);

    state.marks.set(rid(102), nextMark);
    await seat(page, 2).getByRole('button', { name: 'Absent', exact: true }).click();
    await nextMark.started();
    await seat(page, 2).locator('.attendance-status').filter({ hasText: /Absent.*Saving/ }).waitFor();
    const secondCoach = { name: 'Other Coach', email: 'other@example.test', role: 'coach' };
    state.actor = secondCoach;
    state.snapshot = null;
    state.live = desk([session(original)], secondCoach);
    state.refresh = null;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await statusIs(page, 2, 'Not marked');
    assert.equal(await page.locator('.attendance-status').filter({ hasText: 'Saving' }).count(), 0, 'A new account never inherits another coach’s pending save');
    assert.equal(state.writes.length, 2);
  } finally {
    first.respond({ body: { saved: true, status: 'Present' } });
    nextMark.respond({ body: { saved: true, status: 'Absent' } });
    statusRead.respond({ state: 'pending' });
    finalRead.respond({ state: 'confirmed', status: 'Present' });
    rosterRead.respond({ body: state.live });
    await page.close();
  }
}

async function verifyRosterRendering(browser) {
  const {page,state} = await fixture(browser);
  const players = Array.from({length:24}, (_,i) => player(i+1, 'Fixture Player '+(i+1)));
  state.live = desk(Array.from({length:104}, (_,i) => ({
    ...session(players.map((p,index)=>({...p,attendanceId:rid(201+i*players.length+index)}))), id:rid(i+1), capacity:players.length,
    date:new Date(Date.parse(today+'T12:00:00Z')-i*7*86400000).toISOString().slice(0,10),
  })));
  const save = gate(); state.marks.set(players[0].playerId, save);
  await page.addInitScript(()=>{
    window.rosterPaints=0;
    new MutationObserver(records=>{
      for(const record of records)for(const item of record.addedNodes)if(item.matches?.('.roster-row'))window.rosterPaints++;
    }).observe(document,{childList:true,subtree:true});
  });
  const paints=()=>page.evaluate(()=>window.rosterPaints);
  try {
    await page.goto(direct.replace('section=attendance','section=plan'));
    await page.waitForFunction(()=>!document.getElementById('plan-focus').disabled);
    const plan=await paints();
    await page.locator('#session-workspace-tabs [data-session-view="attendance"]').click();
    await seat(page,1).waitFor(); const opened=await paints();
    await page.locator('#roster-search').fill('Fixture');
    const searched=await paints();
    await seat(page,1).getByRole('button',{name:'Absent',exact:true}).click();
    await save.started();await seat(page,1).getByText('Absent · Saving…').waitFor();const saving=await paints();
    save.respond({body:{saved:true,status:'Absent'}});
    await statusIs(page,1,'Absent');const confirmed=await paints();
    const phases={plan,opened:opened-plan,searched:searched-opened,saving:saving-searched,confirmed:confirmed-saving};
    assert.equal(phases.plan,0,'Opening the session plan does not build hidden player rows');
    assert.equal(phases.opened,players.length,'Each player renders once when opening Attendance');
    assert.equal(phases.searched,0,'Matching player rows remain in place while filtering');
    assert(phases.saving<=1&&phases.confirmed<=1,'Only the marked player may need a new row');
    assert.equal(await page.locator('#roster .roster-row').count(),players.length);
    assert.deepEqual(state.errors,[]);
  } finally {save.respond({body:{saved:true,status:'Absent'}});await page.close();}
}

async function verifyAcceptanceRace(browser) {
  const { page, state } = await fixture(browser);
  const originalReply = gate(), confirmation = gate();
  state.marks.set(rid(102), originalReply);
  let lookups = 0;
  await page.route('**/workspace/api/attendance/status', async route => {
    const command = state.writes[0];
    assert.deepEqual(route.request().postDataJSON(), { commandId: command.commandId });
    if (++lookups === 1) return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
    if (lookups === 2) return route.fulfill({ json: { state: 'pending', command } });
    await confirmation.wait();
    // A second coach subsequently recorded Absent for this exact seat.
    return route.fulfill({ json: { state: 'confirmed', status: 'Absent', command } });
  });
  try {
    await page.goto(direct);
    await seat(page, 2).getByRole('button', { name: 'Present', exact: true }).click();
    await originalReply.started();
    const tabState = await page.evaluate(() => JSON.stringify(sessionStorage));
    assert(tabState.includes(state.writes[0].commandId));
    for (const privateValue of ['Blake Example', rid(1), rid(102), rid(202), 'Present']) {
      assert(!tabState.includes(privateValue), 'Only the opaque command receipt belongs in tab storage');
    }
    // The reloaded page beats the original request to the worker. Neither the desk nor its first
    // status lookup can see the command yet. A second lookup finds the same authorized player.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await seat(page, 2).locator('.attendance-status').filter({ hasText: /Present.*Saving/ }).waitFor();
    await confirmation.started();
    confirmation.respond();
    await statusIs(page, 2, 'Absent');
    assert.equal(state.writes.length, 1, 'A missing early lookup cannot cause a second attendance submission');
    assert.deepEqual(state.errors, []);
  } finally {
    confirmation.respond();
    originalReply.respond({ body: { saved: true, status: 'Present' } });
    await page.close();
  }
}

async function verifyRestoredConflict(browser) {
  const { page, state } = await fixture(browser);
  const command = { commandId: 'fixture-pending-other-coach', sessionId: rid(1), attendanceId: rid(201),
    playerId: rid(101), status: 'Absent', expectedStatus: 'Not marked' };
  state.live = { ...state.live, pendingAttendance: [command] };
  const final = gate();
  let checks = 0;
  await page.route('**/workspace/api/attendance/status', async route => {
    assert.deepEqual(route.request().postDataJSON(), { commandId: command.commandId });
    if (++checks === 1) return route.fulfill({ status: 503, json: { error: 'TEMPORARILY_UNAVAILABLE' } });
    await final.wait();
    return route.fulfill({ json: { state: 'failed', error: 'ATTENDANCE_CHANGED', currentStatus: 'Present' } });
  });
  try {
    await page.goto(direct);
    const saving = seat(page, 1).locator('.attendance-status').filter({ hasText: /Absent.*Saving/ });
    await saving.waitFor();
    await final.started();
    assert(await saving.isVisible(), 'A temporary status lookup failure leaves the save in progress');
    final.respond();
    await statusIs(page, 1, 'Present');
    await seat(page, 1).locator('.attendance-save-error').waitFor();
    assert(await seat(page, 1).getByRole('button', { name: 'Absent', exact: true }).isEnabled());
    assert.equal(state.writes.length, 0, 'Recovering the original conflict never issues another mark');
    assert.deepEqual(state.errors, []);
  } finally {
    final.respond();
    await page.close();
  }
}

async function verifyInterruptedCommand(browser) {
  const { page, state } = await fixture(browser);
  const command = { commandId: 'fixture-interrupted-command', sessionId: rid(1), attendanceId: rid(202),
    playerId: rid(102), status: 'Absent', expectedStatus: 'Not marked' };
  state.live = { ...state.live, pendingAttendance: [command] };
  const write = gate();
  state.marks.set(command.playerId, write);
  await page.route('**/workspace/api/attendance/status', route => {
    assert.deepEqual(route.request().postDataJSON(), { commandId: command.commandId });
    return route.fulfill({ json: { state: 'pending', retry: true } });
  });
  try {
    await page.goto(direct);
    await write.started();
    assert.deepEqual(state.writes, [command], 'Recovery reuses the exact accepted command and expected mark');
    assert.match(await seat(page, 2).locator('.attendance-status').innerText(), /Absent.*Saving/);
    await leaveGroup(page);
    const away = page.url();
    const acknowledgement = page.waitForResponse(response => response.url().endsWith('/attendance') && response.ok());
    write.respond({ body: { saved: true, recovered: true, status: 'Absent' } });
    await acknowledgement;
    assert.equal(page.url(), away, 'A save finishing in the background never takes the coach out of Overview');
    await openSession(page, state.live.sessions, rid(1));
    await statusIs(page, 2, 'Absent');
    assert.deepEqual(state.errors, []);
  } finally {
    write.respond({ body: { saved: true, recovered: true, status: 'Absent' } });
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await fixture(browser);
    const cold = state.cold = gate();
    await page.goto(direct);
    await cold.started();
    assert.equal(await seat(page, 1).isVisible(), false, 'Cold entry waits for an authorized roster');
    cold.respond();
    await seat(page, 1).waitFor();
    await page.waitForLoadState('networkidle');
    state.cold = null;

    // A reload gets yesterday's snapshot while the separately requested current roster is deliberately held.
    state.snapshot = { ...state.live, observedAt: '2026-11-26T20:00:00Z' };
    const fresh = state.refresh = gate();
    const first = gate(), second = gate();
    state.marks.set(rid(101), first);
    state.marks.set(rid(102), second);
    await page.reload();
    await seat(page, 1).waitFor();
    assert.equal(state.bootHeaders.at(-1)['x-coach-roster'], 'last-checked', 'Roster deep link opts into last-checked data');
    await fresh.started();
    assert.match(await page.locator('#attendance-freshness').innerText(), /last checked.+updating/is);
    await seat(page, 1).getByRole('button', { name: 'Present', exact: true }).click();
    await first.started();
    await seat(page, 2).getByRole('button', { name: 'Present', exact: true }).click();
    await second.started();
    assert.deepEqual(state.writes.map(p => [p.sessionId, p.playerId, p.attendanceId, p.expectedStatus, p.status]), [
      [rid(1), rid(101), rid(201), 'Not marked', 'Present'],
      [rid(1), rid(102), rid(202), 'Not marked', 'Present'],
    ]);
    first.respond({ body: { saved: true, status: 'Present' } });
    await seat(page, 1).getByRole('button', { name: 'Paid', exact: true }).click();
    const amount = seat(page, 1).locator('[name="amount"]');
    await amount.fill('10.00');
    const otherChanges = [player(4, 'New Player'), ...original.slice(0, 2), player(3, 'Casey Example', 'Absent')];
    fresh.respond({ body: desk([session(otherChanges)]) });
    await seat(page, 4).waitFor();
    await statusIs(page, 3, 'Absent');
    await statusIs(page, 1, 'Present');
    assert.equal(await amount.inputValue(), '10.00', 'Roster updates keep the partial payment form and its amount');
    assert.match(await seat(page, 2).locator('.attendance-status').innerText(), /Present.*Saving/);
    second.respond({ body: { saved: true, status: 'Present' } });
    await statusIs(page, 2, 'Present');
    await seat(page, 2).getByRole('button', { name: 'Still owing', exact: true }).waitFor();
    assert.equal(state.writes.length, 2, 'Refreshing never repeats attendance writes');
    assert.equal(await page.locator('#session').inputValue(), rid(1));
    assert.match(page.url(), /section=attendance/);
    assert.deepEqual(state.errors, []);
    await page.close();

    const home = await fixture(browser);
    const opening = home.state.refresh = gate();
    home.state.snapshot = home.state.live;
    await home.page.goto(origin + '/workspace');
    await home.page.locator('#app').waitFor();
    await openSession(home.page, home.state.live.sessions, rid(1));
    await seat(home.page, 1).waitFor();
    await opening.started();
    assert(home.state.readHeaders.some(headers => headers['x-coach-roster'] === 'last-checked'), 'Overview loads last-checked rosters alongside its balance snapshot');
    const passiveMark = gate();
    home.state.marks.set(rid(101), passiveMark);
    await seat(home.page, 1).getByRole('button', { name: 'Present', exact: true }).click();
    await passiveMark.started();
    passiveMark.respond({ status: 409, body: {
      error: 'ATTENDANCE_CHANGED', currentStatus: 'Absent', message: 'Another coach marked the player absent. Review the current attendance.',
    } });
    await statusIs(home.page, 1, 'Absent');
    assert.equal(home.state.writes.length, 1, 'A conflict is never silently resubmitted');
    await leaveGroup(home.page);
    const viewAfterLeaving = home.page.url();
    const updated = [player(1, 'Avery Example', 'Absent'), ...original.slice(1)];
    opening.respond({ body: desk([session(updated)]) });
    await home.page.waitForLoadState('networkidle');
    assert.equal(home.page.url(), viewAfterLeaving, 'Finishing the original refresh must not reopen a session the coach left');
    assert.deepEqual(home.state.errors, []);
    await home.page.close();

    const recover = await fixture(browser);
    recover.state.snapshot = recover.state.live;
    const offline = recover.state.refresh = gate();
    await recover.page.goto(direct);
    await seat(recover.page, 1).waitFor();
    await offline.started();
    offline.respond({ status: 503, body: { error: 'ROSTER_UNAVAILABLE', message: 'Fixture roster unavailable.' } });
    const retry = recover.page.locator('#retry-roster-check');
    await retry.waitFor();
    assert.match(await recover.page.locator('#attendance-freshness').innerText(), /couldn.t update/i);
    assert(await seat(recover.page, 1).getByRole('button', { name: 'Absent', exact: true }).isEnabled());
    const retryRead = recover.state.refresh = gate();
    await retry.click();
    await retryRead.started();
    retryRead.respond({ body: desk([session([player(1, 'Avery Example', 'Absent')])]) });
    await statusIs(recover.page, 1, 'Absent');
    assert(await retry.isHidden());
    assert.equal(recover.state.writes.length, 0);
    assert.deepEqual(recover.state.errors, []);
    await recover.page.close();

    const recent = await fixture(browser);
    recent.state.snapshot = desk([{ ...session([player(5, 'Other Group Player')]), id: rid(9) }]);
    const missing = recent.state.refresh = gate();
    await recent.page.goto(direct);
    await missing.started();
    assert.equal(await seat(recent.page, 5).isVisible(), false, 'A new dated link must not open some other cached roster');
    missing.respond({ body: recent.state.live });
    await seat(recent.page, 1).waitFor();
    assert.equal(await recent.page.locator('#session').inputValue(), rid(1));
    assert.match(recent.page.url(), /section=attendance/);
    assert.deepEqual(recent.state.errors, []);
    await recent.page.close();

    const restricted = await fixture(browser);
    const { page: coachPage, state: coach } = restricted;
    coach.actor = { name: 'Fixture Coach', email: 'coach@example.test', role: 'coach' };
    coach.snapshot = desk([session(original)], coach.actor);
    const revoked = coach.refresh = gate();
    await coachPage.goto(direct);
    await seat(coachPage, 1).waitFor();
    await revoked.started();
    revoked.respond({ body: desk([], coach.actor) });
    await seat(coachPage, 1).waitFor({ state: 'hidden' });
    assert.equal(await coachPage.getByText('Avery Example', { exact: true }).filter({ visible: true }).count(), 0, 'An assignment removed during the read cannot leave its roster visible');
    assert.equal(coach.writes.length, 0);
    assert.deepEqual(coach.errors, []);
    await coachPage.close();
    await verifyDurableMark(browser);
    await verifyRestoredConflict(browser);
    await verifyInterruptedCommand(browser);
    await verifyAcceptanceRace(browser);
    await verifyRosterRendering(browser);
    console.log('Last-checked roster passed on mobile, including a pending mark across navigation and reload, confirmation, and account isolation.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
