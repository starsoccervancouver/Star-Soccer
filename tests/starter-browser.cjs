// Run from the freshly built export. This exercises the bundled workspace,
// WebAuthn, the actual Worker/router, CSRF, SQLite and a second browser context.
const assert = require('node:assert/strict');
const {sessionInput} = require('./starter-fixture.cjs');
async function desk(page) {
  return page.evaluate(async()=>{
    const r = await fetch('/workspace/api/desk');
    if (!r.ok) throw Error('desk ' + r.status);
    return r.json();
  });
}
async function enroll(page) {
  page.setDefaultTimeout(9000);
  await page.locator('#enroll-button').click();
  await page.locator('#app').waitFor({state:'visible'});
  assert(!page.url().includes('enroll='));
}
async function fit(page) {
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');
}

// Exercise the shared workspace against the exported Worker. Its standalone
// programme store has no separate family directory, external inbox or Ledger.
async function dailyWorkspace({page,coach,app,club,lesson}) {
  const url=app.origin+'/workspace', requests=[];
  for(const staff of [page,coach]){
    staff.on('request',req=>{
      const path=new URL(req.url()).pathname;
      if(/\/api\/(?:family|families|needs-attention|automation-history|owner-workflows|ledger|registered-players|assessments|legacy|books)(?:\/|$)/.test(path))
        requests.push(path);
    });
    // Noon UTC is July 7 in both academy time zones. This fixes the browser's
    // seven-day window without advancing the Worker's authentication clock.
    await staff.clock.setFixedTime(new Date('2030-07-07T12:00:00Z'));
  }
  await page.evaluate(async ({timeZone,sessionId})=>{
    const {csrfToken}=await (await fetch('/workspace/api/bootstrap')).json();
    async function post(endpoint,body){
      const response=await fetch('/workspace/api/'+endpoint,{method:'POST',
        headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(body)});
      if(!response.ok)throw Error(endpoint+' '+response.status);
      return response.json();
    }
    const {programme}=await post('programmes/save',{requestId:crypto.randomUUID(),expectedVersion:0,terms:{
      title:'Development camp',description:'Three mornings of passing and movement.',
      venue:'Academy Field',timeZone,dates:['2030-07-08','2030-07-13','2030-07-14'],
      startTime:'09:30',endTime:'11:00',minAge:8,maxAge:11,capacity:8,priceCents:9000
    }});
    await post('programmes/publish',{requestId:crypto.randomUUID(),id:programme.id,expectedVersion:programme.version});
    await post('notes/save',{sessionId,category:'Technical',body:'Revisit first touch',reviewDate:'2030-07-07'});
  },{timeZone:club.timeZone,sessionId:lesson.id});
  const schedule=(await desk(page)).sessions;
  assert.equal(schedule.length,4);
  const campId=day=>schedule.find(s=>s.date===day&&s.label==='Development camp').id;
  const first=campId('2030-07-08'),last=campId('2030-07-13');
  async function open(staff,hash=''){
    await staff.goto('about:blank');
    await staff.goto(url+hash);
    await staff.locator('#panel-home').waitFor();
  }
  async function week(staff,ids){
    const tile=staff.locator('[data-home-scope="week"]');
    assert.equal(await tile.locator('strong').textContent(),String(ids.length));
    await tile.press('Enter');
    const rows=staff.locator('#home-drilldown [data-session]');
    assert.deepEqual(await rows.evaluateAll(list=>list.map(row=>row.dataset.session)),ids);
    await fit(staff);
    await rows.first().click();
    await staff.locator('#panel-plan').waitFor();
    await staff.waitForURL(url+'#view=plan&session='+ids[0]+'&section=attendance');
  }
  await open(page);
  await week(page,[first,lesson.id,last]);
  // A blocked session may fall back to Training groups or Overview. Only
  // the assigned lesson may appear in either view or the underlying roster.
  await coach.goto('about:blank');
  await coach.goto(url+'#view=plan&session='+first+'&section=attendance');
  await coach.locator('#panel-plan:visible, #panel-home:visible').first().waitFor();
  assert.equal(await coach.getByText('Development camp',{exact:true}).count(),0);
  assert.notEqual(new URLSearchParams(new URL(coach.url()).hash.slice(1)).get('session'),first);
  assert.deepEqual((await desk(coach)).sessions.map(s=>s.id),[lesson.id]);
  await open(coach);
  await week(coach,[lesson.id]);
  const unavailable=['#view=families&family=rec00000000000001&field=email','#view=ledger&booking=rec00000000000001',
    '#view=profiles&player=rec00000000000001','#view=assessments','#view=legacy',
    '#view=books&balance=family-rec00000000000001&receipt=rec00000000000002'];
  for(const hash of unavailable){
    await open(page,hash);
    assert.notEqual(new URL(page.url()).hash,hash);
  }
  const notes=page.locator('[data-home-scope="notes"]');
  assert.equal(await notes.locator('strong').textContent(),'1');
  await notes.press('Enter');
  await page.locator('#report-roster-panel').waitFor();
  assert.equal(await page.locator('#roster-review-type').inputValue(),'observations');
  const review=page.locator('#roster-review-list button');
  assert.equal(await review.count(),1);
  assert.match(await review.innerText(),/Revisit first touch/);
  for(const id of ['report-open','report-completed','automation-history','owner-workflow-panel'])
    assert(await page.locator('#'+id).isHidden(),id+' should be unavailable in the standalone academy');
  await review.click();
  await page.locator('#note-list .note-card').filter({hasText:'Revisit first touch'}).waitFor();
  assert.deepEqual(requests,[]);
}

(async()=>{
  const {preview} = await import('../scripts/start-coach-starter.mjs');
  const demo = await preview({headless:true,viewport:{width:375,height:810}});
  const {app,club,slug} = demo;
  try {
    const page = await demo.staffPage(app.invite);
    await enroll(page);
    assert.equal(await page.title(),'Coach Desk | '+club.name);
    assert.equal((await desk(page)).profile.email,app.env.COACH_OWNER_EMAIL);
    assert.equal((await desk(page)).sessions.length,0);
    await page.locator('#logout').click();
    await page.locator('#signin-email').fill(app.env.COACH_OWNER_EMAIL);
    await page.locator('#signin-button').click();
    await page.getByRole('button',{name:'New session',exact:true}).click();
    const fields = {...sessionInput(),title:'Private lesson'};
    for (const key of ['title','date','venue','startTime','endTime','capacity'])
      await page.locator('#academy-editor [name='+key+']').fill(String(fields[key]));
    await fit(page);
    demo.dropNextSave();
    const save = page.getByRole('button',{name:'Save session',exact:true});
    await save.click();
    await page.getByText(/Save not confirmed/).waitFor();
    app.restart();
    await save.click();
    await page.getByText(/already on the schedule/).waitFor();
    const team = page.getByRole('button',{name:'Assign coach',exact:true});
    await team.waitFor();
    assert.equal((await desk(page)).sessions.length,1);
    await fit(page);
    if (process.env.STARTER_SCREENSHOT) await page.screenshot({path:process.env.STARTER_SCREENSHOT});
    await team.click();
    await page.locator('#user-name').fill('Sample Coach');
    const email = 'coach@'+slug+'.test';
    await page.locator('#user-email').fill(email);
    await page.locator('#user-form [type=submit]').click();
    await page.locator('#assignments input').waitFor();
    // Capture the private response in memory without writing a real clipboard or mailbox.
    const link = await page.evaluate(async email=>{
      const bootstrap = await (await fetch('/workspace/api/bootstrap')).json();
      const response = await fetch('/workspace/api/users/invite',{method:'POST',headers:{
        'Content-Type':'application/json','X-CSRF-Token':bootstrap.csrfToken
      },body:JSON.stringify({email})});
      return (await response.json()).url;
    },email);
    const coach = await demo.staffPage(link,{width:360,height:780});
    await enroll(coach);
    assert.equal((await desk(coach)).sessions.length,0);
    assert.equal(await coach.locator('.academy-schedule').count(),0);
    const assignment = page.waitForResponse(r=>r.url().endsWith('/assign'));
    await page.locator('#assignments input').check();
    assert.equal((await assignment).status(),200);
    // First-use credentials are no longer needed, even on a new coordinator.
    delete app.env.OWNER_SETUP_HASH;
    delete app.env.OWNER_SETUP_UNTIL;
    app.restart();
    await coach.reload();
    await coach.locator('#app').waitFor({state:'visible'});
    const assigned = await desk(coach);
    assert.equal(assigned.profile.role,'coach');
    assert.deepEqual(assigned.sessions.map(s=>s.label),[fields.title]);
    await fit(coach);
    await page.setViewportSize({width:1366,height:900});
    await page.goto(app.origin+'/workspace');
    await page.locator('.academy-list strong').waitFor();
    await fit(page);
    assert.equal(await page.locator('.academy-list strong').count(),1);
    await dailyWorkspace({page,coach,app,club,lesson:assigned.sessions[0]});
    assert.deepEqual(demo.failures,[]);
    console.log('PASS '+club.name+' · mobile owner setup and login, interrupted save, durable replay, coach assignment, desktop restart, weekly dates, scoped links and observations');
  } catch (error) {
    console.error('Unexpected browser responses:',demo.failures);
    throw error;
  } finally { await demo.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
