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
      players:[{playerId,attendanceId:'rec00000000000003', name:'Assessment test player',age:12,kind:'dropin',status:'Confirmed',actualAttendance:'Not marked'}]}
  ]};
  const handler = createCoachHandler({coaches,auth,origin,basePath,assets:{},cookieKey:'v'.repeat(43),overview:async()=>roster,
    familyLedger:{registeredPlayers:async()=>[{id:playerId,name:'Assessment test player'}]}});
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
      const sections=['Intake','Match evidence','Coach report','Training','Reassessment','Pilot log'];
      const action = async name => {
        const picker=scope.getByRole('combobox',{name:'Assessment section',exact:true});
        if (sections.includes(name) && await picker.isVisible()) return picker.selectOption({label:name});
        return scope.getByRole('button',{name,exact:true}).click();
      };
      const refreshRoster = () => page.evaluate(() => {
        let current;
        window.addEventListener('coach:context',e=>{current=e.detail;},{once:true});
        window.dispatchEvent(new CustomEvent('coach:request-context'));
        window.dispatchEvent(new CustomEvent('coach:context',{detail:{...current,sessions:[...current.sessions]}}));
      });
      const field = name => scope.getByRole('combobox',{name,exact:true}).or(scope.getByRole('textbox',{name,exact:true})).or(scope.getByRole('spinbutton',{name,exact:true})).or(scope.getByRole('searchbox',{name,exact:true}));
      if (width > 600) {
        await page.goto(origin+basePath+'#view=profiles');
        await page.locator('[data-profile-id="'+playerId+'"]').first().click();
        await page.locator('#player-profile-detail').getByRole('button',{name:'Player Assessments',exact:true}).click();
        await scope.getByRole('heading',{name:'Assessment test player'}).waitFor();
        await action('New assessment'); assert.equal(await field('Player record').inputValue(),playerId);
        assert.ok(await field('Player record').isDisabled(),'Starting from a player card keeps its assessment on that player');
        await field('What does the player want to improve?').fill('Keep a pass available');
        const freshList=page.waitForResponse(r=>r.url().endsWith('/assessments/list'));
        await refreshRoster(); await freshList;
        assert.equal(await field('What does the player want to improve?').inputValue(),'Keep a pass available');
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
        await action('Reassessment'); await field('Review Fictional match A').selectOption('Reviewed');
        await action('Save assessment'); await scope.getByText('Baseline · 1 / 1').waitFor();
        await scope.getByText('Follow-up · Awaiting fixture').waitFor();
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
        await scope.getByRole('button',{name:/Assessment test player/}).click();
        assert.equal(await field('What does the player want to improve?').inputValue(),'Keep a pass available');
        await action('Match evidence'); await scope.locator('[data-row="E1"] summary').click();
        assert.equal(await field('Original timestamp or match minute').inputValue(),'08:14');
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true);
        await field('What did the player do?').fill('Unsaved edit');
        page.once('dialog',d=>d.dismiss()); await action('All assessments');
        assert.equal(await field('What did the player do?').inputValue(),'Unsaved edit');
        page.once('dialog',d=>d.accept()); await action('All assessments');
        await scope.getByText('Coach guide',{exact:true}).click();
        await scope.getByText('Parent communication templates',{exact:true}).waitFor();
        assert.equal(await scope.locator('.assessment-guide ol li').count(),7);

        await page.goto(origin+basePath+'#view=profiles');
        await page.locator('[data-profile-id="'+playerId+'"]').first().click();
        const detail=page.locator('#player-profile-detail');
        await detail.getByText('Match observation log',{exact:true}).click();
        await detail.getByRole('button',{name:'Use in assessment'}).click();
        await scope.getByRole('button',{name:/Assessment test player/}).click();
        await field('Fixture for this observation').selectOption('Follow-up');
        await action('Link this moment');
        await scope.getByText('Assessment saved.',{exact:true}).last().waitFor();
        assert.equal(await scope.locator('[data-row="E2"]').getByText(/14:22.*Outlet stays playable/).count()>0,true);
        await scope.locator('[data-row="E2"]').getByLabel('Priority measured').selectOption('P1');
        await scope.locator('[data-row="E2"]').getByLabel('Opportunity outcome').selectOption('Success');
        await action('Save assessment'); await scope.getByText('Assessment saved.',{exact:true}).last().waitFor();

        await field('Capture fixture').selectOption('S2');
        await scope.getByText('Enter a match minute',{exact:true}).click();
        await field('Match minute or clock offset').fill('17:30'); await action('Start match clock'); await action('Pause clock');
        const paused=await scope.getByRole('timer').innerText(); assert.match(paused,/^17:3[0-9]$/);
        await field('Short note (optional)').fill('Fictional touchline mark');
        const refreshed=page.waitForResponse(r=>r.url().endsWith('/assessments/list'));
        await refreshRoster(); await refreshed;
        assert.equal(await field('Short note (optional)').inputValue(),'Fictional touchline mark');
        assert.equal(await scope.getByRole('timer').innerText(),paused);
        page.once('dialog',d=>d.dismiss()); await field('Capture fixture').selectOption('S1');
        assert.equal(await field('Capture fixture').inputValue(),'S2');
        page.once('dialog',d=>d.dismiss()); await action('All assessments');
        assert.equal(await field('Short note (optional)').inputValue(),'Fictional touchline mark');
        function saveOtherPractice(result) {
          const row=store.get('SELECT id,version FROM coach_assessments');
          coaches.saveAssessmentPractice(coaches.actor(ownerEmail),{caseId:row.id,trainingId:'T1',sessionId,expectedVersion:row.version,
            practiceSuccess:result,practiceTotal:8,delivered:'Independent booked-session edit'},roster);
        }
        saveOtherPractice(7);
        loseCaptureResponse=true;
        await action('Pass stayed open');
        await scope.getByRole('button',{name:'Retry saving moment'}).waitFor();
        await page.waitForFunction(()=>!document.querySelector('.assessment-body').disabled);
        saveOtherPractice(8);
        await action('Retry saving moment');
        await scope.getByText('Saved at '+paused+' · Pass stayed open',{exact:true}).last().waitFor();
        assert.equal(await scope.getByRole('timer').innerText(),paused);
        assert.equal(await scope.getByRole('button',{name:'Pass stayed open'}).evaluate(el=>el===document.activeElement),true);
        await action('Resume clock'); assert.match(await scope.getByRole('timer').innerText(),/^17:3[0-9]$/);
        const packet=JSON.parse(store.get('SELECT packet FROM coach_assessments').packet);
        assert.equal(packet.evidence.filter(e=>e.logId===logId).length,1);
        assert.equal(packet.training[0].practiceSuccess,8,'both independent session changes survived');
        assert.equal(packet.evidence.length,3,'a lost response did not duplicate the touchline moment');
        assert.equal(packet.evidence[2].sourceId,'S2');assert.ok(/^17:3[0-9]$/.test(packet.evidence[2].time));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
        await action('Reassessment');
        const fixture=scope.locator('.assessment-fixture').filter({hasText:'Second match'});
        await fixture.getByText('Receiving across the body · 2 / 2 · pending review',{exact:true}).waitFor();
        await field('Review Second match').selectOption('Reviewed'); await action('Save assessment');
        await fixture.getByText('Receiving across the body · 2 / 2',{exact:true}).waitFor();
        await page.goto(origin+basePath+'#view=profiles');
        await page.locator('[data-profile-id="'+playerId+'"]').first().click();
        await detail.getByText('Match observation log',{exact:true}).click();
        const captured=detail.locator('.match-log-record').filter({hasText:'Fictional touchline mark'});
        await captured.getByRole('button',{name:'Open in assessment'}).click();
        await scope.locator('[data-row="E3"][open]').waitFor();
        assert.equal(await scope.locator('[data-row="E3"]').getByLabel('What did the player do?').inputValue(),'Fictional touchline mark');

        const row=store.get('SELECT id FROM coach_assessments'), actor=coaches.actor(ownerEmail);
        const record=coaches.assessment(actor,row.id,roster);
        for (let n=4;n<=103;n++) record.packet.evidence.push({id:'E'+n,sourceId:'S2',time:String(n),code:'Uncoded',action:'Fictional reception '+n});
        coaches.saveAssessment(actor,{id:row.id,playerId,lead:ownerEmail,expectedVersion:record.version,packet:record.packet},{roster});
        await action('All assessments');await action('Quick capture');
        await scope.locator('[data-row="E103"] summary').waitFor();
        assert.equal(await scope.locator('.assessment-row').count(),105);
        assert.equal(await scope.locator('.assessment-row :is(input,select,textarea)').count(),0,'collapsed entries have no mounted controls');
        assert.equal(await field('Capture fixture').inputValue(),'','two matches require an explicit fixture');
        await field('Capture fixture').selectOption('S2');
        for (const size of [320,390,768,1280]) {
          await page.setViewportSize({width:size,height:844});
          assert.ok(await scope.evaluate(el=>el.scrollWidth <= el.clientWidth+1),'assessment width at '+size);
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),'page width at '+size);
          const targets=await scope.locator('.assessment-quick-actions button').evaluateAll(els=>els.map(el=>{
            const {width,height,left,right}=el.getBoundingClientRect(); return {width,height,left,right};
          }));
          assert.ok(targets.every(b=>b.height>=44 && b.width>=44 && b.left>=0 && b.right<=size+1),'scoring target size at '+size);
        }
        const first=scope.locator('[data-row="E1"]');
        await first.locator('summary').focus(); await page.keyboard.press('Enter');
        await first.getByLabel('Original timestamp or match minute').waitFor({state:'visible'});
        assert.ok(await scope.locator('.assessment-row :is(input,select,textarea)').count()<=12);
        await first.locator('summary').focus(); await page.keyboard.press('Enter');
        await first.getByLabel('Original timestamp or match minute').waitFor({state:'detached'});

        await action('All assessments');
        await field('Find an assessment').fill('No such fixture');
        await action('Clear filters');
        assert.equal(await field('Find an assessment').inputValue(),'');
        await action('Show all players');
        await action('New assessment'); await field('Player record').selectOption(playerId);
        await field('Assessment mode').selectOption('Video'); await action('Match evidence'); await action('Set up a match');
        await field('Source type').selectOption('Video'); await field('Match and date').fill('Fictional replay');
        await action('Confirm match permission in Intake');
        await field('Footage analysis permission').selectOption('Confirmed');
        await field('Who confirmed, when and for what use?').fill('Fictional guardian, private coaching use');
        await action('Save assessment'); await scope.getByText('Assessment saved.',{exact:true}).waitFor();
        await action('Match evidence');
        await field('Original video timestamp').fill('12:65'); await action('Mark moment');
        await scope.getByText('Enter the original video time, for example 08:14.',{exact:true}).first().waitFor();
        await field('Original video timestamp').fill('01:02:03');await field('Short note (optional)').fill('Fictional replay note');
        await action('Mark moment');await scope.getByText('Saved at 01:02:03 · Mark moment',{exact:true}).first().waitFor();
        const video=JSON.parse(store.get("SELECT packet FROM coach_assessments WHERE json_extract(packet,'$.intake.mode')='Video'").packet);
        assert.equal(video.evidence.length,1);assert.equal(video.evidence[0].time,'01:02:03');
      }
      await page.locator('#logout').click(); await page.locator('#signin-form').waitFor({state:'visible'});
      assert.equal(await scope.textContent(),''); assert.deepEqual(errors,[]);
      await context.close();
    }
    console.log('Player Assessments passed intake through reassessment, roster refresh, clock resume, concurrent practice and capture, lost-response recovery, 103 moments, keyboard disclosure, four viewport sizes and sign-out.');
  } finally { await browser.close(); store.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
