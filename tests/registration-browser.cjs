// A real form POST from the website link to each exported academy. The browser
// uses the built Worker and a temporary SQLite ledger, with external traffic blocked.
const assert = require('node:assert/strict');
const path = require('node:path');
const button=(page,name)=>page.getByRole('button',{name,exact:true});
async function fit(page) {
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('dialog[open],form,.camp-content')].every(el=>el.scrollWidth<=el.clientWidth+1)));
}
async function photo(page,demo,name) {
  await fit(page);
  if (process.env.STARTER_SCREENSHOT) await page.screenshot({
    path:path.join(path.dirname(process.env.STARTER_SCREENSHOT),demo.slug+'-'+name+'.png')
  });
}
async function run() {
  const {preview}=await import('../scripts/start-coach-starter.mjs');
  const demo=await preview({headless:true,viewport:{width:375,height:812}});
  const {app,club,slug}=demo;
  try {
    const owner=await demo.staffPage(app.invite);
    owner.setDefaultTimeout(7500);
    await owner.locator('#enroll-button').click();
    await owner.locator('.camp-panel').waitFor();
    const link=await owner.evaluate(async timeZone=>{
      const {csrfToken}=await (await fetch('/workspace/api/bootstrap')).json();
      const post=async (action,data)=>{
        const response=await fetch('/workspace/api/programmes/'+action,{method:'POST',
          headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
          body:JSON.stringify({requestId:crypto.randomUUID(),...data})});
        if(!response.ok) throw Error(action+' '+response.status);
        return (await response.json()).programme;
      };
      const draft=await post('save',{expectedVersion:0,terms:{
        title:'Meadow skills',description:'Two mornings of passing, footwork and small-sided games.',
        venue:'Meadow Field',timeZone,dates:['2030-07-09','2030-07-11'],startTime:'09:30',endTime:'11:00',
        minAge:8,maxAge:11,capacity:2,priceCents:9050
      }});
      return (await post('publish',{id:draft.id,expectedVersion:draft.version})).url;
    },club.timeZone);
    await owner.reload();
    await owner.locator('.camp-open-list').getByText(/0 confirmed/).waitFor();
    const parent=await demo.staffPage(null,{width:360,height:780});
    parent.setDefaultTimeout(7500);
    await parent.route(club.siteUrl,route=>route.fulfill({contentType:'text/html',body:'<a href="'+link+'">Register</a>'}));
    const family={player:'Alex Vale',guardian:'Jamie Vale',birthDate:'2020-07-01',email:'jamie@'+slug+'.test'};
    async function open() {
      await parent.goto(club.siteUrl);
      await parent.getByRole('link',{name:'Register',exact:true}).click();
      await parent.getByRole('heading',{name:'Meadow skills'}).waitFor();
      await fit(parent);
    }
    async function submit(data,state) {
      await parent.locator('aside a').click();
      for (const [key,value] of Object.entries(data)) await parent.locator('[name="'+key+'"]').fill(value);
      await parent.getByRole('checkbox').check();
      await button(parent,'Submit registration').click();
      await parent.locator('[data-outcome="'+state+'"]').waitFor();
      assert.equal(new URL(parent.url()).search,'');
      const html=await parent.content();
      for(const value of Object.values(data)) assert(!html.includes(value));
      assert.equal((await parent.context().cookies()).length,0);
      await fit(parent);
    }
    await open();
    await parent.locator('aside a').click();
    await parent.evaluate(()=>document.fonts.ready);
    await photo(parent,demo,'signup');
    await submit(family,'confirmed');
    assert.equal(await parent.locator('.package li').count(),2);
    await parent.getByRole('heading',{name:'Meadow skills'}).waitFor();
    assert((await parent.locator('.package').innerText()).includes('Meadow Field'));
    await parent.getByText('Full camp · C$90.50',{exact:true}).waitFor();
    await photo(parent,demo,'confirmed');
    await parent.getByRole('link',{name:'Register another player'}).click();
    await submit(family,'received');
    await open();
    await submit({...family,guardian:'Riley Vale'},'review');
    await owner.locator('.camp-open-list').click();
    const dialog=owner.getByRole('dialog');
    async function inspectDraft(age,savePhoto=false) {
      const card=dialog.locator('.camp-entry').filter({hasText:'Age '+age+' ·'});
      const preview=owner.waitForResponse(response=>response.url().endsWith('/programmes/draft'));
      await button(card,'View draft').click();
      const response=await preview;
      assert.equal(response.status(),200);
      const {draft}=await response.json();
      const letter=dialog.locator('.camp-letter');
      await letter.getByText('Unsent',{exact:true}).waitFor();
      assert.equal(await letter.locator('.camp-letter-brand strong').innerText(),club.name);
      assert.equal(await letter.evaluate(el=>getComputedStyle(el).getPropertyValue('--letter-accent').trim()),club.accent);
      assert.equal(await letter.locator('bdi').textContent(),family.email);
      assert.equal(await letter.locator('h3').textContent(),draft.subject);
      assert(draft.subject.includes(club.name) && draft.subject.includes('Meadow skills'));
      const text=await letter.locator('.camp-letter-text').textContent();
      assert.equal(text,draft.text);
      for (const value of [club.name,club.siteUrl,family.player,family.guardian,'Meadow Field',club.timeZone,
        'July 9, 2030','July 11, 2030','C$90.50','No payment recorded']) assert(text.includes(value));
      assert(!text.includes(family.birthDate));
      assert.equal(await dialog.locator('a,form,iframe,input,textarea,script').count(),0);
      assert.deepEqual(await dialog.getByRole('button').allTextContents(),['Close','Back to registrations']);
      if (savePhoto) await photo(owner,demo,'draft');
      await button(dialog,'Back to registrations').click();
      assert.equal(await dialog.locator('.camp-letter').count(),0);
      return response.request().postDataJSON().bookingId;
    }
    await dialog.getByText(/1 of 2 places filled · 1 to review/).waitFor();
    assert.equal(await button(dialog,'Verify player').count(),0);
    assert.equal(await button(dialog,'View draft').count(),1);
    const firstBooking=await inspectDraft(10,true);
    assert(firstBooking);
    await button(dialog,'Decline').click();
    await button(dialog,'Decline request').click();
    await dialog.getByText('Request declined.').waitFor();
    await button(dialog,'Close').click();
    const initialRosters=owner.locator('.academy-roster');
    await initialRosters.nth(1).getByText('Roster · 1 of 2').waitFor();
    for (const roster of await initialRosters.all()) {
      await roster.locator('summary').click();
      assert.equal(await roster.locator('.academy-player span:first-child').innerText(),family.player);
    }
    await owner.locator('.academy-schedule').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    await photo(owner,demo,'both-days');
    for (const roster of await initialRosters.all()) await roster.locator('summary').click();
    await open();
    // Same name in this family but a different birth date. No second
    // place is used until the owner verifies they are distinct children.
    await submit({...family,birthDate:'2021-06-10'},'review');
    app.restart();
    await owner.locator('.camp-open-list').click();
    await dialog.getByText(/1 of 2 places filled · 1 to review/).waitFor();
    assert.equal(await dialog.locator('.camp-entry').count(),2);
    await dialog.locator('.camp-entry .confirmed').waitFor();
    await photo(owner,demo,'review');
    await button(dialog,'Verify player').click();
    // Lose the acknowledgement after the local mailbox stores its draft.
    app.storage.failOnce(/UPDATE camp_confirmation_jobs SET/i);
    await button(dialog,'Confirm place').click();
    await dialog.getByText(/added to every camp roster/).waitFor();
    await dialog.getByText('2 of 2 places filled').waitFor();
    await button(dialog,'Retry draft').waitFor();
    assert.equal(await button(dialog,'View draft').count(),1);
    await button(dialog,'Close').click();
    await owner.locator('.camp-open-list').getByText('1 draft pending').waitFor();
    app.restart();
    await owner.locator('.camp-open-list').click();
    await dialog.locator('.camp-entry').first().getByText('Confirmation pending').waitFor();
    await photo(owner,demo,'pending');
    // Lose the successful retry response too, then retry the same booking.
    demo.dropNextSave('programmes/retry-draft');
    await button(dialog,'Retry draft').click();
    await dialog.getByText(/Couldn’t confirm/).waitFor();
    app.restart();
    await button(dialog,'Retry draft').click();
    await dialog.getByText('Draft ready. Nothing was sent.').waitFor();
    assert.equal(await button(dialog,'Retry draft').count(),0);
    assert.equal(await button(dialog,'View draft').count(),2);
    const secondBooking=await inspectDraft(9);
    assert(secondBooking && secondBooking!==firstBooking);
    assert.equal(await inspectDraft(10),firstBooking);
    await button(dialog,'Close').click();
    await owner.locator('.camp-draft-count').waitFor({state:'detached'});
    await owner.locator('.camp-open-list').getByText(/2 confirmed/).waitFor();
    const rosters=owner.locator('.academy-roster');
    assert.equal(await rosters.count(),2);
    for (const roster of await rosters.all()) {
      await roster.locator('summary').click();
      await roster.getByText('Roster · 2 of 2',{exact:true}).waitFor();
      assert.deepEqual(await roster.locator('.academy-player span:first-child').allTextContents(),[family.player,family.player]);
      assert.deepEqual((await roster.locator('.academy-player .small').allTextContents()).sort(),['Age 10','Age 9']);
    }
    await fit(owner);
    await open();
    await parent.getByText('This camp is full.').waitFor();
    assert.equal(await parent.locator('form').count(),0);
    await parent.setViewportSize({width:1280,height:840});
    await fit(parent);
    // Limit this coach to one date, even after both rosters have filled.
    const invitation=await owner.evaluate(async email=>{
      const {csrfToken}=await (await fetch('/workspace/api/bootstrap')).json();
      const post=async (action,data)=>{
        const response=await fetch('/workspace/api/'+action,{method:'POST',
          headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(data)});
        if (!response.ok) throw Error(action+' '+response.status);
        return response.json();
      };
      const desk=await (await fetch('/workspace/api/desk')).json();
      await post('users/save',{email,name:'Pitch Coach',role:'coach'});
      await post('assign',{email,sessionId:desk.sessions[0].id,assigned:true});
      return (await post('users/invite',{email})).url;
    },'coach@'+slug+'.test');
    const coach=await demo.staffPage(invitation,{width:360,height:780});
    coach.setDefaultTimeout(7500);
    await coach.locator('#enroll-button').click();
    await coach.locator('.academy-roster summary').click();
    assert.equal(await coach.locator('.academy-roster').count(),1);
    assert.equal(await coach.locator('.academy-player').count(),2);
    assert.equal(await coach.locator('.camp-panel,.camp-dialog,.academy-schedule').count(),0);
    assert(!(await coach.locator('body').textContent()).includes(family.email));
    await photo(coach,demo,'roster');
    await owner.locator('#logout').click();
    await owner.locator('#signin-email').waitFor();
    assert.equal(await owner.locator('.camp-dialog,.camp-panel').count(),0);
    assert(!(await owner.locator('body').textContent()).includes(family.email));
    assert.deepEqual(demo.failures,[]);
    console.log('PASS '+club.name+' · mobile registration, review, unsent drafts, interrupted retry, two dated rosters, coach scope and full camp');
  } catch(error) {
    console.error('Registration browser check',demo.failures);
    throw error;
  } finally { await demo.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
