/* Export a reviewed fictional assessment through the actual player card, with no match-log records or mail service. */
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');

const origin = 'https://assessment.example.test';
const basePath = '/coachdesk';
const player = {id:'rec00000000000001', name:'Assessment test player'};
const bookedSession = 'rec00000000000002';
const ownerEmail = 'lead@example.test';
const cue = 'Open your hips before the ball arrives.';
const privateMarker = 'INTERNAL-ASSESSMENT';
const headings = ['Match observations', 'Strengths', 'Training priority', 'Next-game progress'];
const output = path.resolve(process.argv[2] || 'outputs/test-assessment-parent-report');

function reviewedPacket() {
  const moments = [
    ['S1','08:14','Other outcome'], ['S2','06:20','Success'],
    ['S2','17:45','Other outcome'], ['S2','29:10','Success']
  ];
  return {
    intake:{mode:'Live', goal:privateMarker+' intake goal'},
    permissions:{live:'Confirmed', reference:privateMarker+' internal-only pilot', sharing:'Pending'},
    sources:[
      {id:'S1', mode:'Live', sample:'Baseline', fixture:'Fictional training match', date:'2026-11-27', reviewState:'Reviewed'},
      {id:'S2', mode:'Live', sample:'Follow-up', fixture:'Fictional follow-up match', date:'2026-11-29', reviewState:'Reviewed'}
    ],
    evidence:moments.map(([sourceId,time,code],i)=>({
      id:'E'+(i+1), sourceId, time, code, priorityId:'P1', action:privateMarker+' observation '+time,
      outcome:privateMarker+' coach interpretation', situation:privateMarker+' field notes'
    })),
    priorities:[{id:'P1',title:'Receive side-on under pressure',objective:'Keep an outlet available after the first touch.',
      cue, opportunity:'A pressured reception with an available outlet.',
      success:'The outlet is still playable after the first touch.', evidenceIds:['E1'], hypothesis:privateMarker+' working theory'}],
    report:{strength:'Notices where the support player is.', summary:'I can use my first touch to keep the pass open.',
      evidenceIds:['E1'], limits:privateMarker+' assessment limitation'},
    training:[{id:'T1',priorityId:'P1',sessionId:bookedSession,practiceSuccess:6,practiceTotal:8,
      delivered:privateMarker+' session coach note'}],
    review:{decision:'Continue', context:privateMarker+' case context', reason:privateMarker+' coaching decision'}
  };
}

async function main() {
  const [{openStore},{createCoachStore},{createCoachAuth},{createCoachHandler},{serveCoachAssets}] = await Promise.all([
    import('../private-attendance/sqlite-store.mjs'), import('../private-attendance/coach-store.mjs'),
    import('../private-attendance/coach-auth.mjs'), import('../private-attendance/coach-http.mjs'),
    import('../private-attendance/cloudflare/coach-assets.mjs')
  ]);
  const store = openStore();
  const coaches = createCoachStore({store,ownerEmail,ownerName:'Assessment coach'});
  const auth = createCoachAuth({store,coaches,origin,basePath});
  const signed = auth.createVerifiedSession(ownerEmail);
  const roster = {observedAt:new Date().toISOString(),sessions:[
    {id:bookedSession,label:'Fictional assessment practice',date:'2026-11-28',time:'4:00 PM – 5:00 PM',location:'Fictional field',
      capacity:20,expected:1,capacityUsed:1,counts:{yes:1,no:0,confirmed:0,awaiting:0},issues:[],
      players:[{playerId:player.id,attendanceId:'rec00000000000003',name:player.name,age:12,kind:'dropin',status:'Confirmed',actualAttendance:'Not marked'}]}
  ]};
  const handler = createCoachHandler({coaches,auth,origin,basePath,assets:{},cookieKey:'t'.repeat(43),overview:async()=>roster,
    familyLedger:{registeredPlayers:async()=>[player],paidPlayerBookings:async()=>[]}});
  const browser = await chromium.launch();
  try {
    const payload = {playerId:player.id,lead:ownerEmail,requestId:randomUUID(),expectedVersion:0,approve:true,packet:reviewedPacket()};
    const saved = await handler(new Request(origin+basePath+'/api/assessments/save',{method:'POST',
      headers:{origin,'Content-Type':'application/json','X-CSRF-Token':signed.csrf,cookie:'__Host-ss_staff='+signed.token},body:JSON.stringify(payload)}));
    const assessment = await saved.json();
    assert.equal(saved.status,200,JSON.stringify(assessment));
    assert.deepEqual(assessment.counts[0].baseline,{success:0,total:1});
    assert.deepEqual(assessment.counts[0].followup,{success:2,total:3});

    const errors = [];
    const reportRequests = [];
    const context = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
    await context.addCookies([{name:'__Host-ss_staff', value:signed.token, url:origin, secure:true, httpOnly:true, sameSite:'Strict'}]);
    await context.route('**/*',async route=>{
      try {
        const request=route.request(), url=new URL(request.url());
        assert.equal(url.origin,origin,'External request during private export');
        assert.doesNotMatch(url.pathname,/report-email|gmail|\/send(?:\/|$)/,'The test must never request email');
        const headers=await request.allHeaders();
        headers['accept-encoding']='identity';
        const input=new Request(url,{method:request.method(),headers,body:request.postData()||undefined});
        const result=serveCoachAssets(input)||await handler(input);
        if (url.pathname.endsWith('/match-analysis/report')) reportRequests.push(request.postDataJSON());
        assert.ok(result.ok,url.pathname+' '+result.status+' '+(result.ok?'':await result.clone().text()));
        await route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:Buffer.from(await result.arrayBuffer())});
      } catch(error) { errors.push(error.message); await route.abort(); }
    });
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    try {
      await page.goto(origin+basePath+'#view=profiles&player='+player.id);
      const card=page.locator('#player-profile-detail');
      await card.getByRole('heading',{name:player.name,level:2,exact:true}).waitFor();
      const panel=card.locator('#profile-parent-report');
      const action=name=>panel.getByRole('button',{name,exact:true});
      const openPanel=async()=>{
        await panel.locator('summary').waitFor();
        if(!await panel.evaluate(el=>el.open)) await panel.locator('summary').click();
      };
      await openPanel();
      await action('Prepare report').click();
      const source=panel.getByRole('combobox',{name:'Reviewed assessment priority',exact:true});
      assert.match(await source.locator('option:checked').innerText(),/Receive side-on under pressure/);
      const preview=panel.locator('#parent-report-preview');
      const readPreview=()=>preview.evaluate(el=>({
        title:el.querySelector('h3').innerText, brand:el.querySelector('header p').innerText,
        sections:[...el.querySelectorAll('section')].map(s=>({heading:s.querySelector('h4').innerText,text:s.querySelector('p').innerText}))
      }));
      const expected=await readPreview();
      assert.equal(expected.title,player.name);
      assert.deepEqual(expected.sections.map(s=>s.heading),headings);
      const [observation,strength,training,progress]=expected.sections.map(s=>s.text);
      assert.match(strength,/notices where the support player is/i);
      assert.ok(training.includes(cue));
      const baseline=/\b0\s*\/\s*1\b/, followup=/\b2\s*\/\s*3\b/, practice=/\b6\s*\/\s*8\b/;
      assert.match(training,practice);
      assert.match(training,/practice/i);
      assert.match(progress,/Baseline[^\n]*Nov\.? 27[^\n]*\b0\s*\/\s*1\b/i);
      assert.match(progress,/Follow-up[^\n]*Nov\.? 29[^\n]*\b2\s*\/\s*3\b/i);
      assert.doesNotMatch(observation+'\n'+progress,practice);
      assert.doesNotMatch(training,baseline);
      assert.doesNotMatch(training,followup);
      assert.ok(!JSON.stringify(expected).includes(privateMarker),'Staff text entered the family preview');
      await action('Save draft').click();
      await panel.getByText('Draft saved in Coach Desk.',{exact:true}).waitFor();
      assert.equal(reportRequests.length,1);
      assert.equal(reportRequests[0].assessmentId,assessment.id);
      await page.reload();
      await card.getByRole('heading',{name:player.name,level:2,exact:true}).waitFor();
      await openPanel();
      await action('Download PDF').waitFor();
      assert.deepEqual(await readPreview(),expected,'Family preview changed after reopening the saved report');
      assert.equal(await action('Draft parent email').count(),0);
      assert.equal(await panel.getByRole('link',{name:'Open draft in Gmail'}).count(),0);
      const [download]=await Promise.all([page.waitForEvent('download'),action('Download PDF').click()]);
      assert.equal(download.suggestedFilename(),player.name+' - Parent match report.pdf');
      assert.equal(new URL(download.url()).protocol,'blob:');
      await fs.mkdir(output,{recursive:true});
      const pdf=path.join(output,'Assessment parent report.pdf');
      await download.saveAs(pdf);
      assert.equal(await download.failure(),null);
      assert.ok((await fs.readFile(pdf)).subarray(0,5).equals(Buffer.from('%PDF-')));
      await fs.writeFile(path.join(output,'assessment-parent-report.expected.json'),JSON.stringify(expected,null,2)+'\n');
      assert.equal(store.get('SELECT count(*) n FROM coach_match_log').n,0,'No duplicate priority or next-game check should exist');
      assert.equal(store.get('SELECT count(*) n FROM coach_parent_reports').n,1);
      assert.deepEqual(errors,[]);
      console.log('The saved player-card PDF uses reviewed game scores 0/1 and 2/3, with practice 6/8 kept separate. No legacy records or mail requests.');
    } catch(error) {
      if(errors.length) throw new Error(errors.join('\n'),{cause:error});
      throw error;
    }
  } finally { await browser.close(); store.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
