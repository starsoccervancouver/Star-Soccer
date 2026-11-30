/* Two ordinary coaches with separate passkeys and rosters share one fictional player's training cue. */
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {openSession} = require('./coach-fixture-navigation.cjs');

(async () => {
  const [{openStore},{createCoachStore},{createCoachAuth},{createCoachHandler},{serveCoachAssets}] = await Promise.all([
    import('../private-attendance/sqlite-store.mjs'), import('../private-attendance/coach-store.mjs'),
    import('../private-attendance/coach-auth.mjs'), import('../private-attendance/coach-http.mjs'), import('../private-attendance/cloudflare/coach-assets.mjs')
  ]);
  const origin = 'https://assessment.example.test', basePath = '/coachdesk', ownerEmail = 'pilot@example.test';
  const playerId = 'rec00000000000001', leadSession = 'rec00000000000002', bookedSession = 'rec00000000000004';
  const leadEmail = 'assessment-coach@example.test', practiceEmail = 'session-coach@example.test';
  const store = openStore(), coaches = createCoachStore({store, ownerEmail, ownerName:'Pilot coach'});
  const auth = createCoachAuth({store,coaches,origin,basePath});
  const owner = coaches.actor(ownerEmail);
  for (const [email,name,sessionId] of [[leadEmail,'Assessment Coach',leadSession],[practiceEmail,'Session Coach',bookedSession]]) {
    coaches.saveUser(owner,{email,name,role:'coach'});
    coaches.assign(owner,{email,sessionId,assigned:true});
    assert.ok(!coaches.actor(email).familyAccess);
  }
  const roster = {observedAt:new Date().toISOString(),sessions:[leadSession,bookedSession].map((id,i)=>(
    {id, label:i?'Fictional practice':'Fictional lead session', date:i?'2026-12-08':'2026-12-01', time:'4:00–5:00 PM', location:'Fictional field', status:'Scheduled',
      capacity:20, expected:1, capacityUsed:1, counts:{yes:1,no:0,confirmed:0,awaiting:0}, issues:[],
      players:[{playerId,attendanceId:i?'rec00000000000005':'rec00000000000003', name:'Assessment test player',age:12,kind:'dropin',status:'Confirmed',actualAttendance:'Not marked'}]}))};
  const handler = createCoachHandler({coaches,auth,origin,basePath,assets:{},cookieKey:'v'.repeat(43),overview:async()=>roster,
    familyLedger:{registeredPlayers:async()=>[{id:playerId,name:'Assessment test player'}]}});
  const browser = await chromium.launch();
  try {
    const errors = [];
    const practiceResponses = [];
    async function signInCoach(email,width) {
      const context = await browser.newContext({viewport:{width,height:900}});
      await context.route('**/*',async route => {
        const req = route.request();
        if (new URL(req.url()).origin !== origin) {errors.push('Unexpected external request');return route.abort();}
        const headers = await req.allHeaders();
        // The route fulfiller receives uncompressed response bodies.
        headers['accept-encoding'] = 'identity';
        const request = new Request(req.url(),{method:req.method(),headers,body:req.postData()||undefined});
        const response = serveCoachAssets(request) || await handler(request);
        if (email===practiceEmail && response.headers.get('content-type')?.includes('application/json')
            && !req.url().includes('/auth/')) practiceResponses.push(await response.clone().text());
        const replyHeaders=Object.fromEntries(response.headers);
        if(response.headers.has('set-cookie')) replyHeaders['set-cookie']=response.headers.getSetCookie().join('\n');
        await route.fulfill({status:response.status,headers:replyHeaders,body:Buffer.from(await response.arrayBuffer())});
      });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror',e => errors.push(e.message));
      const key = await context.newCDPSession(page);
      await key.send('WebAuthn.enable');
      await key.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,
        hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
      await page.goto(auth.issueInvite(owner,email).url);
      await page.getByRole('button',{name:'Set up secure sign-in',exact:true}).click();
      await page.locator('#app').waitFor({state:'visible'});
      await page.locator('#logout').click();
      await page.locator('#signin-email').fill(email);
      await page.getByRole('button',{name:'Sign in with a passkey',exact:true}).click();
      await page.locator('#app').waitFor({state:'visible'});
      const cookie=(await context.cookies(origin)).find(c=>c.name==='__Host-ss_staff');
      const session=auth.session(cookie.value);
      assert.equal(session.actor.email,email);
      assert.equal(session.actor.role,'coach');
      return page;
    }
    const page = await signInCoach(leadEmail,1280);
    const practicePage = await signInCoach(practiceEmail,390);
    const notes = 'The original private profile observation: a pass stayed available after the first touch.';
    const permission = 'Fictional approval for this case';
    const scope = page.locator('#player-assessments');
    const sections=['Intake','Match evidence','Coach report','Training','Reassessment','Pilot log'];
    const action = name => sections.includes(name) ? scope.getByRole('combobox',{name:'Assessment section'}).selectOption({label:name}) :
      scope.getByRole('button',{name,exact:true}).click();
    const field = name => scope.getByRole('combobox',{name,exact:true}).or(scope.getByRole('textbox',{name,exact:true})).or(scope.getByRole('spinbutton',{name,exact:true}));
    await page.goto(origin+basePath+'#view=profiles');
    await page.locator('[data-profile-id="'+playerId+'"]').first().click();
    const log=page.locator('#profile-observation-log');
    await page.locator('#player-profile-detail').getByText('Match observation log',{exact:true}).click();
    await log.getByRole('button',{name:'Add observation',exact:true}).click();
    await log.getByLabel('Observation type').selectOption('observation');
    await log.getByLabel('Match date').fill('2026-11-28');
    await log.getByLabel('Opponent or fixture').fill('Fictional match A');
    await log.getByLabel('Live-game moment').fill('08:14');
    await log.getByLabel('What happened?').fill(notes);
    const observed=page.waitForResponse(r=>r.url().endsWith('/match-analysis/observation'));
    await log.getByRole('button',{name:'Save observation'}).click();
    const baselineId=(await (await observed).json()).observation.id;
    await log.locator('.match-log-record').filter({hasText:notes}).getByRole('button',{name:'Use in assessment'}).click();
    await scope.getByRole('heading',{name:'Assessment test player'}).waitFor();
    await action('New assessment'); assert.equal(await field('Player record').count(),0,'the player card already supplies the player');
    await field('What does the player want to improve?').fill('Keep a pass available');
    await field('How will you watch?').selectOption('Live'); await field('Live observation permission').selectOption('Confirmed');
    await scope.locator('summary').filter({hasText:'Case details and sharing'}).click();
    await field('Report sharing permission').selectOption('Confirmed'); await field('Approved report recipients').fill('Fictional guardian');
    await field('Who confirmed, when and for what use?').fill(permission);
    await action('Save assessment'); await scope.getByText('Assessment saved.',{exact:true}).waitFor();

    await action('Match evidence'); await action('Link this moment');
    await scope.locator('[data-row="E1"]').waitFor();
    assert.match(await scope.locator('[data-row="E1"] > summary').textContent(),/08:14.*original private profile observation/);
    await field('What happened next?').fill('Pass available on touch two');
    await action('Coach report'); await action('Add priority');
    await field('Behaviour to work on').fill('Receiving across the body');
    await field('Training objective').fill('Make an outlet playable'); await field('Player’s coaching cue').fill('Leave the pass');
    await field('What counts as an opportunity?').fill('Pressured reception with an outlet'); await field('What counts as success?').fill('Pass available after the first touch');
    await scope.getByRole('group',{name:'Supporting baseline moments',exact:true}).getByRole('checkbox').check();
    await field('Strength to build on').fill('Recognises pressure');
    await field('What we will practise and why, in the player’s words').fill('Keep the pass ready for touch two.');
    await scope.getByRole('group',{name:'Moments showing the strength',exact:true}).getByRole('checkbox').check();
    await action('Match evidence');
    await field('Priority measured').selectOption('P1'); await field('Opportunity outcome').selectOption('Success');
    await action('Training'); await action('Add training session');
    await field('Training priority').selectOption('P1');
    await field('Booked Coach Desk session').selectOption(bookedSession);
    await action('Save assessment'); await scope.getByText('Assessment saved.',{exact:true}).last().waitFor();
    const readPlan=practicePage.waitForResponse(r=>r.url().endsWith('/api/session') && r.request().postDataJSON().sessionId===bookedSession);
    await openSession(practicePage,roster.sessions,bookedSession,'plan');
    const unapproved=await (await readPlan).json();
    assert.deepEqual(unapproved.assessmentCues||[],[]);
    assert.equal(await practicePage.getByText('Leave the pass',{exact:true}).count(),0);
    await action('Coach report'); await action('Save and approve report'); await scope.getByText('Coach approval recorded.').waitFor();
    await action('Training');
    const sessionCard = scope.locator('[data-row="T1"]');
    if (!await sessionCard.evaluate(el=>el.open)) await sessionCard.locator(':scope > summary').click();
    assert.equal(await scope.getByRole('button',{name:'Open booked session plan'}).count(),0,'The lead is not assigned to the practice session');
    const reloadPlan=practicePage.waitForResponse(r=>r.url().endsWith('/api/session') && r.request().postDataJSON().sessionId===bookedSession);
    await practicePage.reload();
    await practicePage.locator('#app').waitFor({state:'visible'});
    await openSession(practicePage,roster.sessions,bookedSession,'plan');
    const approvedPlan=await (await reloadPlan).json();
    assert.equal(approvedPlan.assessmentCues.length,1);
    assert.equal(approvedPlan.assessmentCues[0].cue,'Leave the pass');
    const sessionCues=practicePage.getByRole('region',{name:'Player assessment cues'});
    await sessionCues.getByText('Leave the pass',{exact:true}).waitFor();
    await sessionCues.getByLabel('Successful actions').fill('6');
    await sessionCues.getByLabel('Opportunities').fill('8');
    await sessionCues.getByLabel('Practice note').fill('Fictional directional practice on the booked session');
    await sessionCues.getByRole('button',{name:'Save practice result'}).click();
    await sessionCues.getByText('Practice result saved.').waitFor();
    const data=JSON.parse(store.get('SELECT packet FROM coach_assessments').packet);
    assert.equal(data.training[0].practiceSuccess,6);assert.equal(data.training[0].practiceTotal,8);
    assert.equal(data.evidence[0].logId,baselineId);
    await practicePage.goto(origin+basePath+'#view=assessments');
    await practicePage.locator('#player-assessments').getByRole('button',{name:'New assessment',exact:true}).waitFor();
    assert.equal(await practicePage.locator('#player-assessments').getByRole('button',{name:/Assessment test player/}).count(),0);
    await page.reload();
    await page.locator('#app').waitFor({state:'visible'});
    await scope.getByRole('button',{name:/Assessment test player/}).click();
    await action('Intake');
    assert.equal(await field('What does the player want to improve?').inputValue(),'Keep a pass available');
    await action('Training'); await scope.locator('[data-row="T1"] > summary').click();
    assert.equal(await field('Practice successes').inputValue(),'6');
    assert.equal(await field('Practice opportunities').inputValue(),'8');
    assert.equal(await field('Activities completed and coach observations').inputValue(),'Fictional directional practice on the booked session');
    await action('Open player card');
    await page.locator('#player-profile-detail').getByRole('heading',{name:'Assessment test player',level:2}).waitFor();
    if(!await log.evaluate(el=>el.open)) await log.locator('summary').click();
    await log.getByText(notes,{exact:true}).waitFor();
    assert.equal(await log.locator('.match-log-record').filter({hasText:notes}).count(),1);

    for(const coach of [page,practicePage]){
      await coach.locator('#logout').click(); await coach.locator('#signin-form').waitFor({state:'visible'});
      assert.equal(await coach.locator('#player-assessments').textContent(),'');
    }
    for(const privateField of [notes,permission,'Fictional guardian','Keep a pass available']){
      assert.ok(practiceResponses.every(response=>!response.includes(privateField)),
        'The session-only coach received private assessment information');
    }
    assert.deepEqual(errors,[]);
    console.log('Two independent coach passkey logins, separate session assignments. One profile observation linked to the assessment. The booked coach saw the approved cue only after approval and recorded 6/8. The assessment coach reopened the case and verified the result. All player and login records were fictional.');
  } finally { await browser.close(); store.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
