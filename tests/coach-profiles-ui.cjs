/* Fictional rosters only. Every request is intercepted; no production connections. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { leaveGroup, openDestination, openSession } = require('./coach-fixture-navigation.cjs');
const origin = 'https://attendance.starsoccer.ca', now = '2026-10-30T18:00:00Z';
const rid = n => 'rec' + String(n).padStart(14, '0');
const profile = { email: 'coach@example.test', name: 'Preview Coach', role: 'coach', sessionVersion: 1 };
const player = (id, name, actualAttendance = 'Not marked') => ({ playerId: rid(id), attendanceId: rid(id + 100), name, age: 9, kind: 'dropin', status: 'Confirmed', actualAttendance });
const session = (id, date, programId, players, status = 'Scheduled') => ({ id: rid(id), programId: rid(programId), date, time: '4:00–5:00 PM', location: 'Preview field', players, status, capacity: 20, expected: players.length, capacityUsed: players.length, counts: { yes: 1, no: 0, confirmed: 0, awaiting: 0 }, issues: [] });
const sessions = [
  session(1, '2026-10-28', 800, [player(101, 'Preview Maya', 'Present'), player(102, 'Preview Noah')]),
  session(2, '2026-11-04', 800, [player(101, 'Preview Maya', 'Present')]),
  session(3, '2026-10-21', 800, [player(101, 'Preview Maya', 'Absent')]),
  session(4, '2026-10-14', 800, [player(101, 'Preview Maya', 'Present')], 'Cancelled'),
  session(5, '2026-10-29', 801, [player(101, 'Preview Maya')]),
  session(6, '2026-10-30', 802, [player(103, 'Preview Maya')]),
  session(7, '2026-11-05', 801, [player(101, 'Preview Maya')]),
  session(8, '2026-11-11', 800, [player(101, 'Preview Maya')], 'Cancelled'),
  session(9, '2026-11-06', 802, [player(103, 'Preview Maya')]),
  session(10, '2026-11-18', 800, [player(101, 'Preview Maya'), player(102, 'Preview Noah')]),
];
const note = (id, sessionId, playerId, body, category = 'General', author = profile.email) => ({ id, session_id: rid(sessionId), player_id: playerId ? rid(playerId) : null, body, category, author_email: author, updated_at: now, version: 1 });
const notes = [note('goal', 1, 101, 'Look up before receiving.', 'Goal'), note('own', 3, 101, 'Improved passing angles.'), note('other-group', 5, 101, 'Thursday finishing focus.'), note('other-player', 1, 102, 'Other player private note.'), note('foreign', 1, 101, 'Another coach private note.', 'General', 'other@example.test'), note('group', 1, null, 'Group-only observation.'), note('inaccessible', 999, 101, 'Outside assigned roster.')];
const assets = {}; require('./coach-fixture-fonts.cjs')(assets);
for (const [route, file, type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']]) assets[route] = { body: fs.readFileSync('private-attendance/web/' + file), type };
assets['/workspace/assets/passkeys.js'] = { body: '', type: 'text/javascript' };
(async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(now => { const Base = Date; window.Date = class extends Base { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return Base.parse(now); } }; }, now);
    const requests = [], errors = [], deletedProfiles = new Map();
    const registryPlayer = {id:rid(104), name:'Preview Ellis', familyId:rid(901)};
    const restoreCalls = () => requests.filter(request=>request.path.endsWith('/restore-player-profile'));
    const listCalls = () => requests.filter(request=>request.path.endsWith('/deleted-player-profiles'));
    let signedIn = true, failDeletion = false, failRestore = false, failRegistry = false, paidReads = 0, revision = 0;
    let savedMoment, registryGate;
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), payload = request.postData() ? request.postDataJSON() : null;
      if (url.origin !== origin) { errors.push('Unexpected external request'); return route.abort(); }
      if (assets[url.pathname]) return route.fulfill({ status: 200, contentType: assets[url.pathname].type, body: assets[url.pathname].body });
      requests.push({ path: url.pathname, payload }); let value;
      if (url.pathname.endsWith('/bootstrap')) value = { profile: signedIn ? profile : null, csrfToken: 'preview', googleEnabled: true };
      else if (url.pathname.endsWith('/desk')) {
        const roster = sessions.map(session=>({...session,players:session.players.map(player=>
          deletedProfiles.has(player.playerId) ? {...player,profileRemoved:true} : player
        )}));
        value = {profile,sessions:roster,notes,tasks:[],observedAt:now};
      }
      else if (url.pathname.endsWith('/registered-players') && profile.familyAccess) {
        await registryGate?.promise;
        if (failRegistry) return route.fulfill({status:503,json:{message:'Directory unavailable.'}});
        value = {players:deletedProfiles.has(registryPlayer.id)?[]:[registryPlayer]};
      } else if (url.pathname.endsWith('/player-paid-bookings') && profile.familyAccess) {
        if (++paidReads === 1) return route.fulfill({status:503,json:{message:'Bookings unavailable.'}});
        value = {bookings:[{type:'Camp',applied:25,reference:'PAID-FIXTURE'}]};
      }
      else if (url.pathname.endsWith('/delete-player-profile') && profile.familyAccess) {
        if (failDeletion) return route.fulfill({status:503,json:{error:'TEMPORARILY_UNAVAILABLE',message:'Please try again.'}});
        const id = payload.playerId;
        deletedProfiles.set(id,{id,name:id===registryPlayer.id?registryPlayer.name:'Preview Maya',
          context:id===rid(101)?'Wednesday training':id===rid(103)?'Friday training':'Ellis family',
          removedAt:now,removedBy:'Preview Coach',removalKey:'removal-'+(++revision)});
        value = {playerId:id};
      }
      else if (url.pathname.endsWith('/deleted-player-profiles') && profile.familyAccess) {
        assert.equal(request.method(),'GET'); value = {players:[...deletedProfiles.values()].reverse()};
      }
      else if (url.pathname.endsWith('/restore-player-profile') && profile.familyAccess) {
        assert.equal(request.method(),'POST');
        const {playerId,removalKey} = payload;
        if (failRestore) return route.fulfill({status:503,json:{error:'TEMPORARILY_UNAVAILABLE',message:'Restore unavailable. Try again.'}});
        if (deletedProfiles.get(playerId)?.removalKey!==removalKey)
          return route.fulfill({status:409,json:{error:'PROFILE_DELETION_CHANGED',message:'The deleted profile changed.'}});
        deletedProfiles.delete(playerId); value = {playerId};
      }
      else if (url.pathname.endsWith('/match-analysis/player')) {
        value={intakes:[],observations:savedMoment?.playerId===payload.playerId?[savedMoment]:[],priorities:[],checks:[]};
      } else if (url.pathname.endsWith('/match-analysis/observation')) {
        assert.equal(payload.playerId,rid(101));
        assert.equal(payload.messageId,undefined);
        if (!savedMoment) {
          savedMoment={...payload,id:payload.requestId,createdAt:now};
          return route.fulfill({status:503,json:{message:'Connection lost after saving. Try again.'}});
        }
        assert.equal(payload.requestId,savedMoment.id,'Retry the same operation after losing the first response');
        value={observation:savedMoment};
      }
      else if (url.pathname.endsWith('/parent-contact')) value={contact:{phone:'604-555-0123',...(profile.role==='owner'?{email:'parent@example.test'}:{})}};
      else if (url.pathname.endsWith('/session')) value = { plan: { version: 0, content: {} } };
      else if (url.pathname.endsWith('/logout')) { signedIn = false; value = { signedOut: true }; }
      else { errors.push('Unexpected request: ' + url.pathname); return route.fulfill({ status: 403, json: { error: 'UNEXPECTED' } }); }
      return route.fulfill({ status: 200, json: value });
    });
    const page = await context.newPage(); page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/workspace'); await page.locator('#app').waitFor({ state: 'visible' });
    await openDestination(page, 'profiles');
    const deletedView = page.getByRole('button',{name:'Deleted profiles',exact:true});
    const activeView = page.getByRole('button',{name:'Active profiles',exact:true});
    assert.equal(await deletedView.isVisible(),false,'An assigned coach cannot view deleted players');
    assert.equal(await page.locator('#profiles-list .player-directory-card').count(), 3, 'IDs distinguish players with the same name: '+JSON.stringify({errors,count:await page.locator('#profiles-count').textContent()}));
    assert.equal(requests.filter(r => !/\/(bootstrap|desk)$/.test(r.path)).length, 0, 'Profiles reuse loaded records without extra reads');
    const cardContents = page.locator('#profiles-list .player-directory-card-text');
    assert.deepEqual((await cardContents.allInnerTexts()).map(text=>text.replace(/\s+/g,' ').trim()), ['Preview Maya Age 9','Preview Maya Age 9','Preview Noah Age 9']);
    for (const width of [320,390,1440]) {
      await page.setViewportSize({width,height:900});
      const bounds = await page.locator('.player-directory-card').evaluateAll(cards => cards.map(card => {
        const {left,right,height} = card.getBoundingClientRect(); return {left,right,height};
      }));
      assert(bounds.every(card=>card.left>=0 && card.right<=width && card.height>=44 && card.height<=56),'Ordinary player cards stay compact and tappable at '+width);
    }
    await page.locator('#profiles-search').fill('Noah'); assert.equal(await page.locator('.player-directory-card').count(), 1);
    await page.locator('#profiles-search').fill('Maya'); assert.equal(await page.locator('.player-directory-card').count(), 2);
    await page.locator('#profiles-search').fill(''); await page.screenshot({ path: 'outputs/coach-player-directory.png', fullPage: true });
    const mayaCard = page.locator('#profiles-list [data-profile-id="' + rid(101) + '"]');
    await mayaCard.focus(); await page.keyboard.press('Enter');
    assert(await page.locator('#player-profile-detail h2').evaluate(el=>el===document.activeElement));
    const deleteButton = page.getByRole('button',{name:'Delete player profile',exact:true});
    assert.equal(await deleteButton.count(),0,'An assigned coach cannot delete a player profile');
    const log=page.locator('#profile-observation-log');
    await log.locator('summary').click();
    await log.getByRole('button',{name:'Add observation',exact:true}).click();
    assert.equal(await log.getByLabel('Related inquiry (optional)').count(),0,'A roster coach can record a game without a personal inbox');
    await log.getByLabel('Observation type').selectOption('observation');
    await log.getByLabel('Match date').fill('2026-10-28');
    await log.getByLabel('Opponent or fixture').fill('Preview friendly');
    await log.getByLabel('Live-game moment').fill('12th minute');
    const seen='Checked over the left shoulder before receiving.';
    await log.getByLabel('What happened?').fill(seen);
    page.once('dialog',dialog=>dialog.dismiss());
    await page.locator('#profile-back').click();
    assert.equal(await log.getByLabel('What happened?').inputValue(),seen);
    await log.getByRole('button',{name:'Save observation'}).click();
    await log.getByText('Connection lost after saving. Try again.').waitFor();
    await log.getByRole('button',{name:'Save observation'}).click();
    await log.getByText(seen,{exact:true}).waitFor();
    assert.equal(await log.getByText(seen,{exact:true}).count(),1);
    await log.locator('summary').click();
    const registrations = page.locator('#profile-registered-sessions');
    assert.equal(await registrations.evaluate(el=>el.open),false);
    await registrations.locator('summary').click();
    assert.equal(await registrations.locator('li').count(),3);
    const schedule = await registrations.innerText();
    assert.match(schedule, /Nov 4, 2026/); assert.match(schedule, /Nov 5, 2026/);
    assert.match(schedule, /4:00–5:00 PM/); assert.match(schedule, /Preview field/);
    assert.doesNotMatch(schedule, /Nov 6, 2026|Nov 11, 2026/, 'Other players and cancelled sessions are excluded');
    for (const target of [
      {width:1440, date:'Nov 18, 2026', id:10, hasNoah:true},
      {width:390, date:'Nov 5, 2026', id:7, hasNoah:false},
    ]) {
      await page.setViewportSize({width:target.width, height:900});
      if (!await registrations.evaluate(el=>el.open)) await registrations.locator('summary').click();
      const row = registrations.getByRole('link').filter({hasText:target.date});
      assert.equal(await row.count(),1,'Each session date has one roster shortcut');
      assert.equal(await row.getAttribute('href'),'#view=plan&session='+rid(target.id)+'&section=attendance');
      if (target.width === 1440) {
        await page.locator('#profile-add-note').click();
        await page.locator('#profile-note-body').fill('Unsaved observation');
        page.once('dialog', dialog=>dialog.dismiss());
        await row.click();
        assert.equal(await page.locator('#profile-note-body').inputValue(),'Unsaved observation','Declining to leave preserves the player note');
        page.once('dialog', dialog=>dialog.accept());
        await row.focus(); await page.keyboard.press('Enter');
      } else await row.click();
      await page.locator('#panel-attendance #roster').waitFor({state:'visible'});
      assert.equal(await page.locator('#session').inputValue(),rid(target.id),'Opens the selected date directly, including later dates in a recurring group');
      assert.equal(await page.locator('#session-workspace-tabs [data-session-view="attendance"]').getAttribute('aria-pressed'),'true');
      const roster = await page.locator('#roster').innerText();
      assert.match(roster,/Preview Maya/);
      assert.equal(roster.includes('Preview Noah'),target.hasNoah,'Displays players on the selected date');
      await page.goBack();
      await page.locator('#panel-profiles').waitFor({state:'visible'});
      assert.equal(await page.locator('#player-profile-detail h2').innerText(),'Preview Maya','Back returns to the same player profile');
      await registrations.waitFor();
    }
    await page.setViewportSize({width:1440, height:1000});
    await page.getByRole('button',{name:'Show parent contact'}).click();
    await page.getByRole('link',{name:'604-555-0123'}).waitFor();
    assert.equal(await page.locator('#player-profile-detail a[href^="mailto:"]').count(),0);
    let text = await page.locator('#player-profile-detail').innerText();
    assert.match(text, /Look up before receiving/); assert.match(text, /Improved passing angles/);
    assert.doesNotMatch(text, /Thursday finishing|Other player private|Another coach private|Group-only|Outside assigned/);
    assert.deepEqual(await page.locator('.profile-stats strong').allTextContents(), ['1','1','0'], 'Cancelled and future dates do not count as physical attendance');
    await page.locator('#player-profile-detail summary').filter({hasText:/^Attendance history/}).click();
    assert.equal(await page.locator('.profile-history-row').count(), 2);
    assert.equal(await page.locator('#profile-group').count(), 0, 'Profile does not show a second group dropdown');
    await page.locator('#profile-back').click();
    const otherGroup = await page.evaluate(session => CoachGroups.key(session), sessions[4]);
    assert.equal(await page.locator(':focus').getAttribute('data-profile-id'), rid(101), 'Back returns to the same player');
    const firstGroup = await page.evaluate(session => CoachGroups.key(session), sessions[0]);
    await page.locator('#profiles-filter').selectOption(otherGroup); await page.locator('[data-profile-id="' + rid(101) + '"]').click(); text = await page.locator('#player-profile-detail').innerText();
    assert.match(text, /Thursday finishing/); assert.doesNotMatch(text, /Look up before receiving|Improved passing/);
    await page.locator('#profile-back').click(); await page.locator('#profiles-filter').selectOption(firstGroup); await page.locator('[data-profile-id="' + rid(101) + '"]').click();
    await page.evaluate(()=>scrollTo(0,0));
    await page.screenshot({ path: 'outputs/coach-player-profile.png', fullPage: true });
    for (const width of [320, 390, 768]) { await page.setViewportSize({ width, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Profile fits at ' + width); }
    await page.screenshot({ path: 'outputs/coach-player-profile-mobile.png', fullPage: true });
    await page.locator('#profile-open-notes').click(); await page.locator('#panel-notes').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#session').inputValue(), rid(2), 'Opens next roster date in the chosen group');
    assert.equal(await page.locator('#note-player').inputValue(), rid(101), 'Opens the exact player folder');
    assert.match(await page.locator('#note-list').innerText(), /Look up before receiving/);
    await leaveGroup(page); await openDestination(page, 'profiles');
    assert.equal(await page.locator('#player-profile-detail h2').innerText(), 'Preview Maya', 'Profile remains selected when returning');
    await page.locator('#profile-back').click(); await page.locator('#profiles-search').fill('Nobody'); assert.equal(await page.locator('.player-directory-card').count(), 0);
    await page.getByRole('button',{name:'Clear filters'}).click();
    assert.equal(await page.locator('.player-directory-card').count(),3);
    assert(await page.locator('#profiles-search').evaluate(el=>el===document.activeElement));
    await page.locator('#profiles-filter').selectOption(firstGroup); assert.equal(await page.locator('.player-directory-card').count(), 2);
    profile.role = 'admin'; profile.familyAccess = false;
    await page.reload(); await openDestination(page,'profiles');
    assert.equal(await deletedView.isVisible(),false,'A regular admin cannot view deleted players');
    assert.equal(listCalls().length,0,'Restricted accounts never request deleted profiles');
    await mayaCard.click();
    assert.equal(await deleteButton.count(),0,'A regular admin cannot delete player profiles');
    profile.role = 'owner'; profile.familyAccess = true;
    registryGate = Promise.withResolvers();
    await page.reload(); await openDestination(page,'profiles');
    const noRosterCard = page.locator('#profiles-list [data-profile-id="' + rid(104) + '"]');
    await page.locator('#profiles-count[data-loading="true"]').waitFor();
    await page.locator('#profiles-search').fill(registryPlayer.name);
    assert.equal(await page.locator('.profile-directory-empty').count(),0,'A registration-only player may still be loading');
    assert.equal(await page.locator('#profiles-count').innerText(),'Loading registered players…');
    await page.locator('#profiles-search').fill('');
    await mayaCard.focus(); registryGate.resolve();
    await noRosterCard.waitFor();
    assert(await mayaCard.evaluate(el=>document.activeElement===el),'A directory refresh keeps focus on the same player');
    assert.equal(listCalls().length,0,'Opening the active directory does not fetch the deleted list');
    await deletedView.click();
    await page.getByText(/no deleted (player )?profiles/i).waitFor();
    assert.equal(restoreCalls().length,0,'Opening the list never restores a player');
    await activeView.click(); await noRosterCard.waitFor();
    assert.equal(await noRosterCard.locator('.player-directory-card-text').innerText(),'Preview Ellis','A player without an age or session only shows their name');
    await noRosterCard.click();
    assert(await page.getByText('No sessions on the current roster.',{exact:true}).isVisible());
    assert.equal(await page.getByRole('link',{name:'Open family profile'}).getAttribute('href'),'#view=families&family='+registryPlayer.familyId);
    await page.getByText('Paid bookings',{exact:true}).click();
    await page.getByRole('button',{name:'Retry paid bookings'}).click();
    await page.getByText(/PAID-FIXTURE/).waitFor();
    assert.equal(paidReads,2);
    await page.locator('#profile-back').click();
    await page.locator('[data-profile-id="' + rid(101) + '"]').click();
    await page.getByRole('button',{name:'Show parent contact'}).click();
    await page.getByRole('link',{name:'parent@example.test'}).waitFor();
    text = await page.locator('#player-profile-detail').innerText(); assert.match(text, /Another coach private/); assert.doesNotMatch(text, /Outside assigned|Other player private/);
    const deletes = () => requests.filter(request=>request.path.endsWith('/delete-player-profile'));
    const confirmDelete = page.getByRole('button',{name:'Delete profile',exact:true});
    const cancelDelete = page.getByRole('button',{name:'Cancel',exact:true});
    await deleteButton.click();
    assert(await page.getByRole('heading',{name:'Delete the profile for Preview Maya?'}).isVisible());
    assert(await confirmDelete.isVisible()); assert(await cancelDelete.isVisible());
    await cancelDelete.click();
    assert.equal(deletes().length,0,'Cancelling sends no deletion request');
    assert.equal(await page.locator('#player-profile-detail h2').innerText(),'Preview Maya');
    failDeletion = true;
    await deleteButton.click(); await confirmDelete.click();
    await page.getByText('Please try again.',{exact:false}).first().waitFor();
    assert.deepEqual(deletes().map(r=>r.payload.playerId),[rid(101)]);
    await page.reload(); await openDestination(page,'profiles'); await mayaCard.click();
    assert.equal(await page.locator('#player-profile-detail h2').innerText(),'Preview Maya','The profile is still available after a failed deletion');
    failDeletion = false;
    await deleteButton.click(); await confirmDelete.click();
    await page.locator('#profiles-list').waitFor({state:'visible'});
    const otherMaya = page.locator('#profiles-list [data-profile-id="'+rid(103)+'"]');
    await otherMaya.waitFor();
    assert.equal(await mayaCard.count(),0,'The chosen profile disappears immediately after success');
    assert.deepEqual(deletes().map(r=>r.payload.playerId),[rid(101),rid(101)]);
    profile.role = 'admin'; profile.familyAccess = true; // Stored representation of a super admin.
    await page.reload(); await openDestination(page,'profiles'); await noRosterCard.waitFor();
    assert.deepEqual((await page.locator('#profiles-list [data-profile-id]').evaluateAll(cards=>cards.map(card=>card.dataset.profileId))).sort(),[rid(102),rid(103),rid(104)],'Reload keeps only the chosen profile out of the directory');
    await noRosterCard.click(); await deleteButton.click();
    assert(await confirmDelete.isVisible(),'A super admin can manage even a profile without roster dates');
    await cancelDelete.click(); assert.equal(deletes().length,2);
    await deleteButton.click(); await confirmDelete.click(); await otherMaya.waitFor();
    await otherMaya.click(); await deleteButton.click(); await confirmDelete.click();
    await page.locator('#profiles-list').waitFor({state:'visible'});
    await openSession(page,sessions,rid(1));
    assert.match(await page.locator('#roster').innerText(),/Preview Maya/,'Deleting a profile preserves its recorded attendance');
    await leaveGroup(page); await openDestination(page,'profiles');
    await page.setViewportSize({width:320,height:844}); await deletedView.click();
    const deletedList = page.locator('#profiles-deleted-list');
    const deletedRow = id => deletedList.locator('li[data-profile-id="'+rid(id)+'"]');
    const original = deletedRow(101), sameName = deletedRow(103), registryOnly = deletedRow(104);
    await original.waitFor();
    assert.equal(await deletedList.getByText('Preview Maya',{exact:true}).count(),2);
    assert.match(await original.innerText(),/Wednesday training/);
    assert.match(await sameName.innerText(),/Friday training/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Deleted profiles fit on a small phone');
    const restoreOriginal = original.getByRole('button',{name:'Restore',exact:true});
    const size = await restoreOriginal.boundingBox();
    assert(size.width>=44 && size.height>=44,'Restore has a full-size touch target');
    const originalKey = deletedProfiles.get(rid(101)).removalKey;
    failRestore = true; await restoreOriginal.click();
    await page.getByText('Restore unavailable. Try again.',{exact:false}).first().waitFor();
    assert(await original.isVisible(),'A failed restore leaves the profile available to retry');
    failRestore = false; await restoreOriginal.click();
    await original.waitFor({state:'hidden'});
    assert.deepEqual(restoreCalls().map(r=>r.payload),[1,2].map(()=>({playerId:rid(101),removalKey:originalKey})));
    assert(await sameName.isVisible(),'Restoring one of two players with the same name leaves the other deleted');
    assert(await registryOnly.isVisible());
    await activeView.click(); await mayaCard.waitFor();
    assert.equal(await otherMaya.count(),0);
    await mayaCard.click();
    assert.match(await page.locator('#player-profile-detail').innerText(),/Look up before receiving/,'The original coaching record opens immediately after restoring');
    profile.role = 'owner'; profile.familyAccess = true;
    await page.setViewportSize({width:1440,height:1000}); await page.reload(); await openDestination(page,'profiles');
    await mayaCard.waitFor(); assert.equal(await otherMaya.count(),0);
    await deletedView.click(); await registryOnly.waitFor();
    assert.equal(await original.count(),0,'Reload leaves the restored player out of Deleted profiles');
    const priorRegistry = deletedProfiles.get(rid(104));
    const registryKey = 'removal-'+(++revision);
    deletedProfiles.set(rid(104),{...priorRegistry,context:'Ellis family (latest deletion)',removalKey:registryKey});
    await registryOnly.getByRole('button',{name:'Restore',exact:true}).click();
    await registryOnly.getByText('Ellis family (latest deletion)',{exact:true}).waitFor();
    assert.deepEqual(restoreCalls().at(-1).payload,{playerId:rid(104),removalKey:priorRegistry.removalKey},'An older view cannot undo a newer deletion');
    await registryOnly.getByRole('button',{name:'Restore',exact:true}).click();
    await registryOnly.waitFor({state:'hidden'});
    assert.deepEqual(restoreCalls().at(-1).payload,{playerId:rid(104),removalKey:registryKey});
    await activeView.click(); await noRosterCard.click();
    assert(await page.getByText('No sessions on the current roster.',{exact:true}).isVisible());
    await page.reload(); await openDestination(page,'profiles'); await noRosterCard.waitFor();
    assert.equal(await noRosterCard.locator('strong').innerText(),'Preview Ellis','Registration-only profiles retain their original player ID after refresh');
    registryPlayer.familyId=null;failRegistry=true;
    await page.reload();await openDestination(page,'profiles');
    const retryDirectory=page.getByRole('button',{name:'Retry loading players'});
    await retryDirectory.waitFor();
    await page.locator('#profiles-search').fill(registryPlayer.name);
    assert.equal(await page.locator('.profile-directory-empty').count(),0,'An unavailable registry cannot confirm there are no matches');
    assert.equal(await page.locator('#profiles-count').innerText(),'Registered players could not load.');
    failRegistry=false;await retryDirectory.click();
    await noRosterCard.click();
    assert.equal(await page.getByRole('link',{name:'Open family profile'}).count(),0);
    assert.equal(await page.getByRole('link',{name:'Open Families',exact:true}).getAttribute('href'),'#view=families');
    await context.route('**/workspace/api/registered-players',route=>route.fulfill({status:403,json:{message:'Access revoked.'}}),{times:1});
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('coach:family-membership-changed')));
    await page.getByRole('button',{name:'Retry loading profile'}).waitFor();
    assert(!(await page.locator('#player-profile-detail').innerText()).includes(registryPlayer.name),'Revoked registry access removes an open registration-only profile');
    await openSession(page,sessions,rid(1));
    assert.match(await page.locator('#roster').innerText(),/Preview Maya/,'The original roster retains the restored player’s attendance');
    await leaveGroup(page);
    await openDestination(page,'profiles'); await deletedView.click(); await sameName.waitFor();
    await page.locator('#logout').click(); await page.locator('#login').waitFor({ state: 'visible' });
    const signedOutRoute=page.url();
    await page.getByRole('link',{name:'Skip to sign-in'}).focus(); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'signin-title');
    assert.equal(page.url(),signedOutRoute);
    assert.equal(await page.locator('#profiles-list').textContent(), ''); assert.equal(await page.locator('#player-profile-detail').textContent(), '');
    assert.equal(await sameName.count(),0,'Logging out removes the deleted players from the page');
    assert.equal(requests.some(r => /\/(save|archive|mark|refresh)$/.test(r.path)), false, 'Profile browsing never writes business data');
    assert.deepEqual(errors, []); await context.close();
    console.log('Player profiles: directory, notes and goals, attendance, roster links, deletion and restoration, permissions, mobile and logout checks passed. Fictional data only.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
