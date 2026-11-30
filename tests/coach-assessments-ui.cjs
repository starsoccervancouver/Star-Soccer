/* Exercise the shipped workspace bundle and real handler using a fictional private store. */
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {openDestination,leaveGroup} = require('./coach-fixture-navigation.cjs');

(async () => {
  const [{openStore},{createCoachStore},{createCoachAuth},{createCoachHandler},{serveCoachAssets}] = await Promise.all([
    import('../private-attendance/sqlite-store.mjs'), import('../private-attendance/coach-store.mjs'),
    import('../private-attendance/coach-auth.mjs'), import('../private-attendance/coach-http.mjs'), import('../private-attendance/cloudflare/coach-assets.mjs')
  ]);
  const origin = 'https://assessment.example.test', basePath = '/coachdesk', ownerEmail = 'pilot@example.test';
  const playerId = 'rec00000000000001', sessionId = 'rec00000000000002';
  const store = openStore(), coaches = createCoachStore({store, ownerEmail, ownerName:'Pilot coach'});
  const auth = createCoachAuth({store,coaches,origin,basePath});
  const roster = {observedAt:new Date().toISOString(),sessions:[
    {id:sessionId, label:'Fictional session', date:'2026-12-01', time:'4:00–5:00 PM', location:'Fictional field', status:'Scheduled',
      capacity:20, expected:1, capacityUsed:1, counts:{yes:1,no:0,confirmed:0,awaiting:0}, issues:[],
      players:[{playerId,attendanceId:'rec00000000000003', name:'Fictional Robin',age:12,kind:'dropin',status:'Confirmed',actualAttendance:'Not marked'}]}
  ]};
  const handler = createCoachHandler({coaches,auth,origin,basePath,assets:{},cookieKey:'v'.repeat(43),overview:async()=>roster,
    familyLedger:{registeredPlayers:async()=>[{id:playerId,name:'Fictional Robin'}]}});
  const logId=require('node:crypto').randomUUID();
  coaches.addMatchLogEntry(coaches.actor(ownerEmail),'observation',{playerId,requestId:logId,kind:'observation',
    matchDate:'2026-12-06',matchLabel:'Second match',moment:'14:22',observed:'Outlet stays playable from a pressured first touch.'},roster);
  const browser = await chromium.launch();
  try {
    for (const width of [1280,390]) {
      const context = await browser.newContext({viewport:{width,height:900}});
      const session = auth.createVerifiedSession(ownerEmail);
      await context.addCookies([{name:'__Host-ss_staff',value:session.token,url:origin,secure:true,httpOnly:true,sameSite:'Strict'}]);
      const errors = [];
      let loseCaptureResponse=false;
      await context.route('**/*',async route => {
        const req = route.request();
        if (new URL(req.url()).origin !== origin) {errors.push('Unexpected external request');return route.abort();}
        const headers = await req.allHeaders();
        // The route fulfiller receives uncompressed response bodies.
        headers['accept-encoding'] = 'identity';
        const request = new Request(req.url(),{method:req.method(),headers,body:req.postData()||undefined});
        const response = serveCoachAssets(request) || await handler(request);
        if (loseCaptureResponse && new URL(req.url()).pathname.endsWith('/assessments/save') && response.ok) {
          loseCaptureResponse=false;
          return route.abort('failed');
        }
        await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
      });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror',e => errors.push(e.message));
      const scope = page.locator('#player-assessments');
      const action = name => scope.getByRole('button',{name,exact:true}).click();
      const field = name => scope.getByRole('combobox',{name,exact:true}).or(scope.getByRole('textbox',{name,exact:true})).or(scope.getByRole('spinbutton',{name,exact:true}));
      if (width > 600) {
        await page.goto(origin+basePath+'#view=profiles');
        await page.locator('[data-profile-id="'+playerId+'"]').first().click();
        await page.locator('#player-profile-detail').getByRole('button',{name:'Player Assessments',exact:true}).click();
        await scope.getByRole('heading',{name:'Fictional Robin'}).waitFor();
        await action('New assessment'); assert.equal(await field('Player record').inputValue(),playerId);
        await field('What does the player want to improve?').fill('Keep a pass available');
        await field('Assessment mode').selectOption('Live'); await field('Live observation permission').selectOption('Confirmed');
        await field('Report sharing permission').selectOption('Confirmed'); await field('Approved report recipients').fill('Fictional guardian');
        await field('Who confirmed, when and for what use?').fill('Fictional approval for this case');
        await action('Save assessment'); await scope.getByText('Assessment saved.',{exact:true}).waitFor();

        await action('Match evidence'); await action('Add source');
        await field('Source type').selectOption('Live'); await field('Match and date').fill('Fictional match A');
        await action('Add moment'); await field('Match source').selectOption('S1');
        await field('Original timestamp or match minute').fill('08:14'); await field('What did the player do?').fill('Receives across the body');
        await field('What happened next?').fill('Pass available on touch two');
        await action('Coach report'); await action('Add priority');
        await field('Behaviour to work on').fill('Receiving across the body');
        await field('Training objective').fill('Make an outlet playable'); await field('Player’s coaching cue').fill('Leave the pass');
        await field('Touchline success button (optional)').fill('Pass stayed open');
        await field('What counts as an opportunity?').fill('Pressured reception with an outlet'); await field('What counts as success?').fill('Pass available after the first touch');
        await scope.getByRole('group',{name:'Supporting baseline moments',exact:true}).getByRole('checkbox').check();
        await field('Strength to build on').fill('Recognises pressure');
        await field('What we will practise and why, in the player’s words').fill('Keep the pass ready for touch two.');
        await scope.getByRole('group',{name:'Moments showing the strength',exact:true}).getByRole('checkbox').check();
        await action('Match evidence');
        await field('Priority measured').selectOption('P1'); await field('Opportunity outcome').selectOption('Success');
        await action('Coach report'); await action('Save and approve report'); await scope.getByText('Coach approval recorded.').waitFor();
        await scope.getByText('Approved player report',{exact:true}).click();
        assert.match(await scope.locator('.assessment-prose').innerText(),/Recognises pressure/);
        assert.doesNotMatch(await scope.locator('.assessment-prose').innerText(),/rec000|E1|example.test/);
        await action('Training'); await action('Add training session');
        await field('Training priority').selectOption('P1'); await field('Booked Coach Desk session').selectOption(sessionId);
        await field('Practice successes').fill('5'); await field('Practice opportunities').fill('8');
        await field('Activities completed and coach observations').fill('Directional 2v2');
        await action('Reassessment'); await field('Baseline sample').selectOption('Reviewed'); await field('Follow-up sample').selectOption('Reviewed');
        await action('Save assessment'); await scope.getByText('Baseline · 1 / 1').waitFor();
        await scope.getByText('Follow-up · Unmeasured · 0 opportunities').waitFor();
        await action('Pilot log'); await field('Match observation minutes').fill('30'); await action('Save assessment');
        await scope.getByText('Recorded staff time · 30 minutes').waitFor();
        await action('Training');
        const sessionCard = scope.locator('[data-row="T1"]');
        if (!await sessionCard.evaluate(el=>el.open)) await sessionCard.locator('summary').click();
        await action('Open booked session plan');
        const sessionCues=page.getByRole('region',{name:'Player assessment cues'});
        await sessionCues.getByText('Leave the pass',{exact:true}).waitFor();
        await sessionCues.getByLabel('Successful actions').fill('6');
        await sessionCues.getByLabel('Practice note').fill('Fictional directional practice on the booked session');
        await sessionCues.getByRole('button',{name:'Save practice result'}).click();
        await sessionCues.getByText('Practice result saved.').waitFor();
        const data=JSON.parse(store.get('SELECT packet FROM coach_assessments').packet);
        assert.equal(data.training[0].practiceSuccess,6);assert.equal(data.training[0].practiceTotal,8);
        await leaveGroup(page);
      } else {
        await page.goto(origin+basePath);
        await openDestination(page,'assessments');
        await scope.getByRole('button',{name:/Fictional Robin/}).click();
        assert.equal(await field('What does the player want to improve?').inputValue(),'Keep a pass available');
        await action('Match evidence'); await scope.locator('[data-row="E1"] summary').click();
        assert.equal(await field('Original timestamp or match minute').inputValue(),'08:14');
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true);
        await field('What did the player do?').fill('Unsaved edit');
        page.once('dialog',d=>d.dismiss()); await action('All assessments');
        assert.equal(await field('What did the player do?').inputValue(),'Unsaved edit');
        page.once('dialog',d=>d.accept()); await action('All assessments');
        await scope.getByText('Coach guide and fictional example').click();
        await scope.getByRole('heading',{name:/Fictional walkthrough/}).waitFor();

        await page.goto(origin+basePath+'#view=profiles');
        await page.locator('[data-profile-id="'+playerId+'"]').first().click();
        const detail=page.locator('#player-profile-detail');
        await detail.getByText('Match observation log',{exact:true}).click();
        await detail.getByRole('button',{name:'Use in assessment'}).click();
        await scope.getByRole('button',{name:/Fictional Robin/}).click();
        await field('Fixture for this observation').selectOption('Follow-up');
        await action('Link this moment');
        await scope.getByText('Assessment saved.',{exact:true}).last().waitFor();
        assert.equal(await scope.locator('[data-row="E2"]').getByText(/14:22.*Outlet stays playable/).count()>0,true);
        await scope.locator('[data-row="E2"]').getByLabel('Priority measured').selectOption('P1');
        await scope.locator('[data-row="E2"]').getByLabel('Opportunity outcome').selectOption('Success');
        await action('Save assessment'); await scope.getByText('Assessment saved.',{exact:true}).last().waitFor();

        await field('Capture fixture').selectOption('S2');
        await field('Match minute or clock offset').fill('17:30'); await action('Start match clock');
        await field('Short note (optional)').fill('Fictional touchline mark');
        loseCaptureResponse=true;
        await action('Pass stayed open');
        await action('Retry saving moment');
        await scope.getByText('Match moment saved.',{exact:true}).last().waitFor();
        const packet=JSON.parse(store.get('SELECT packet FROM coach_assessments').packet);
        assert.equal(packet.evidence.filter(e=>e.logId===logId).length,1);
        assert.equal(packet.evidence.length,3,'a lost response did not duplicate the touchline moment');
        assert.equal(packet.evidence[2].sourceId,'S2');assert.ok(/^17:3[0-9]$/.test(packet.evidence[2].time));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
        await action('Reassessment');
        const fixture=scope.locator('.assessment-fixture').filter({hasText:'Second match'});
        await fixture.getByText('Receiving across the body · 2 / 2',{exact:true}).waitFor();
        await page.goto(origin+basePath+'#view=profiles');
        await page.locator('[data-profile-id="'+playerId+'"]').first().click();
        await detail.getByText('Match observation log',{exact:true}).click();
        const captured=detail.locator('.match-log-record').filter({hasText:'Fictional touchline mark'});
        await captured.getByRole('button',{name:'Open in assessment'}).click();
        await scope.locator('[data-row="E3"][open]').waitFor();
        assert.equal(await scope.locator('[data-row="E3"]').getByLabel('What did the player do?').inputValue(),'Fictional touchline mark');
      }
      await page.locator('#logout').click(); await page.locator('#signin-form').waitFor({state:'visible'});
      assert.equal(await scope.textContent(),''); assert.deepEqual(errors,[]);
      await context.close();
    }
    console.log('Player Assessments passed desktop and phone capture, shared profile evidence, session practice, match-by-match review and sign-out.');
  } finally { await browser.close(); store.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
