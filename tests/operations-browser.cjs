// Real mobile pages against the exported Worker and a temporary SQLite ledger.
// All traffic stays inside the preview, including the club's website link.
const assert=require('node:assert/strict');
const path=require('node:path');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const viewport={width:360,height:780};
async function photo(page,demo,name) {
  await page.evaluate(()=>document.fonts.ready);
  const overflow=await page.evaluate(()=>[document.documentElement,
    ...document.querySelectorAll('dialog[open],.camp-content,.academy-player,.academy-mark-buttons,.roster-entry,.camp-receipt,.camp-methods')]
    .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
  assert.deepEqual(overflow,[],name+' should fit the phone');
  if(process.env.STARTER_SCREENSHOT) await page.screenshot({
    path:path.join(path.dirname(process.env.STARTER_SCREENSHOT),demo.slug+'-'+name+'.png')
  });
}
async function setup(owner,email) {
  return owner.evaluate(async email=>{
    const {csrfToken}=await (await fetch('/workspace/api/bootstrap')).json();
    const post=async (action,data)=>{
      const response=await fetch('/workspace/api/'+action,{method:'POST',
        headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(data)});
      if(!response.ok) throw Error(action+' '+response.status);
      return response.json();
    };
    // Both venues are on today's UTC date, with at least two hours before intake closes.
    const now=new Date(),today=now.toISOString().slice(0,10);
    const tomorrow=new Date(now.valueOf()+86400000).toISOString().slice(0,10);
    const {programme:draft}=await post('programmes/save',{expectedVersion:0,requestId:crypto.randomUUID(),terms:{
      title:'Meadow skills',description:'Small groups, passing and footwork.',venue:'Meadow Field',
      timeZone:now.getUTCHours()<12?'UTC':'Pacific/Honolulu',dates:[today,tomorrow],
      startTime:'16:30',endTime:'18:00',minAge:8,maxAge:12,priceCents:9050,capacity:3
    }});
    const {programme:camp}=await post('programmes/publish',{
      expectedVersion:draft.version,id:draft.id,requestId:crypto.randomUUID()
    });
    const {sessions}=await (await fetch('/workspace/api/desk')).json();
    const session=sessions.find(row=>row.programId===camp.id && row.date===today);
    await post('users/save',{email,name:'Pitch Coach',role:'coach'});
    await post('assign',{email,sessionId:session.id,assigned:true});
    const {url:invite}=await post('users/invite',{email});
    return {invite,link:camp.url,sessionId:session.id,birthDate:(now.getUTCFullYear()-10)+'-01-01'};
  },email);
}
async function run() {
  const {preview}=await import('../scripts/start-coach-starter.mjs');
  const backupKey=require('./starter-fixture.cjs').secret();
  const demo=await preview({headless:true,viewport,backupKey});
  const {app,club,slug}=demo;
  const rows=table=>app.storage.sql.exec('SELECT * FROM '+table+' ORDER BY rowid').toArray();
  const confirmations=()=>[rows('camp_confirmation_jobs'),rows('camp_confirmation_drafts')];
  async function enroll(invite) {
    const page=await demo.staffPage(invite);
    page.setDefaultTimeout(9000);
    await page.locator('#enroll-button').tap();
    return page;
  }
  try {
    const owner=await enroll(app.invite);
    await owner.locator('.camp-panel').waitFor();
    const {invite,link,sessionId,birthDate}=await setup(owner,'coach@'+slug+'.test');
    const parent=await demo.staffPage(null);
    parent.setDefaultTimeout(9000);
    const family={player:'Alex Vale',guardian:'Jamie Vale',birthDate,email:'jamie@'+slug+'.test'};
    await parent.route(club.siteUrl,route=>route.fulfill({contentType:'text/html',body:'<a href="'+link+'">Register</a>'}));
    await parent.goto(club.siteUrl);
    await parent.getByRole('link',{name:'Register',exact:true}).tap();
    await parent.locator('aside a').tap();
    for(const [name,value] of Object.entries(family)) await parent.locator('[name="'+name+'"]').fill(value);
    await parent.getByRole('checkbox').check();
    await button(parent,'Submit registration').tap();
    await parent.locator('[data-outcome="confirmed"]').waitFor();
    const original=confirmations();
    assert.deepEqual(original.map(list=>list.length),[1,1]);

    const coach=await enroll(invite);
    const assigned=coach.locator('.academy-assigned .academy-roster');
    await assigned.locator('summary').tap();
    assert.equal(await assigned.count(),1);
    assert.equal(await assigned.getAttribute('data-session'),sessionId);
    assert.equal(await coach.locator('.camp-panel,.camp-dialog,.roster-manage,.academy-schedule').count(),0);
    assert(!(await coach.locator('body').textContent()).includes(family.email));
    const seat=assigned.locator('.academy-player').filter({hasText:family.player});
    const marked=status=>seat.locator('.academy-mark-status').filter({hasText:status}).waitFor();
    demo.dropNextSave('camp-attendance');
    await button(seat,'Present').tap();
    await button(seat,'Retry').waitFor();
    app.restart();
    const retry=coach.waitForResponse(r=>r.url().endsWith('/camp-attendance'));
    await button(seat,'Retry').tap();
    assert.equal((await (await retry).json()).replay,true);
    await marked('Present');
    await coach.locator('.academy-assigned').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    await photo(coach,demo,'attendance');
    await button(seat,'Absent').tap();
    await marked('Absent');
    await button(seat,'Clear').tap();
    await marked('Not marked');
    await button(seat,'Present').tap();
    await marked('Present');

    await owner.reload();
    const today=owner.locator('.academy-roster[data-session="'+sessionId+'"]');
    await today.locator('summary').tap();
    await today.locator('.academy-mark-status').filter({hasText:'Present'}).waitFor();
    const dialog=owner.getByRole('dialog');
    await button(today,'Manage roster').tap();
    await button(dialog,'Add player').tap();
    await dialog.locator('[name=name]').fill('Robin Lane');
    await dialog.locator('[name=age]').fill('11');
    await button(dialog,'Add guest').tap();
    const guest=dialog.locator('.roster-entry').filter({hasText:'Robin Lane'});
    await button(guest,'Remove').waitFor();
    await photo(owner,demo,'roster-edit');
    await button(guest,'Remove').tap();
    await button(dialog,'Remove from date').tap();
    await dialog.locator('.roster-removed summary').tap();
    await button(guest,'Restore').tap();
    await button(guest,'Remove').waitFor();
    await button(dialog,'Close').tap();
    await today.getByText('Roster · 2 of 3',{exact:true}).waitFor();
    assert.equal(await owner.locator('.academy-roster').filter({hasText:'Robin Lane'}).count(),1);
    assert.deepEqual(confirmations(),original);
    assert.equal(rows('booking_payments').length,0);

    await owner.locator('.camp-open-list').tap();
    const card=dialog.locator('.camp-entry').filter({hasText:family.player});
    await card.getByText('C$90.50 due',{exact:true}).waitFor();
    const inspectDraft=async()=>{
      const response=owner.waitForResponse(r=>r.url().endsWith('/programmes/draft'));
      await button(card,'View draft').tap();
      await dialog.getByText('Unsent',{exact:true}).waitFor();
      assert.equal(await dialog.locator('.camp-letter-brand strong').innerText(),club.name);
      assert.equal(await dialog.locator('.camp-letter bdi').textContent(),family.email);
      return (await response).request().postDataJSON().bookingId;
    };
    const bookingId=await inspectDraft();
    assert(bookingId);
    await button(dialog,'Back to registrations').tap();
    await button(card,'Record payment').tap();
    const person=dialog.locator('.camp-payment-person');
    await person.getByText(family.player,{exact:true}).waitFor();
    assert((await person.innerText()).includes(family.guardian));
    const amount=dialog.locator('[name=amount]');
    const due=text=>dialog.locator('.camp-balance strong').filter({hasText:text}).waitFor();
    const receipts=dialog.locator('.camp-receipt');
    await due('C$90.50 due');
    assert.equal(await amount.inputValue(),'90.50');
    assert(await button(dialog,'Save payment').isDisabled());
    await amount.fill('30.00');
    await button(dialog,'Cash').tap();
    await photo(owner,demo,'payment');
    demo.dropNextSave('programmes/record-payment');
    await button(dialog,'Save payment').tap();
    await button(dialog,'Retry save').waitFor();
    app.restart();
    const receipt=owner.waitForResponse(r=>r.url().endsWith('/programmes/record-payment'));
    await button(dialog,'Retry save').tap();
    const saved=await (await receipt).json();
    assert.equal(saved.replay,true);
    assert.equal(saved.bookingId,bookingId);
    await due('C$60.50 due');
    assert.equal(await amount.inputValue(),'60.50');
    assert.equal(await receipts.count(),1);
    await receipts.getByText('Cash · C$30.00',{exact:true}).waitFor();
    await button(dialog,'E-transfer').tap();
    await button(dialog,'Save payment').tap();
    await due('Paid in full');
    assert.equal(await amount.count(),0);
    await button(dialog,'Back to registrations').tap();
    await card.getByText('Paid in full',{exact:true}).waitFor();
    await button(card,'Payment history').tap();
    await due('Paid in full');
    assert.equal(await receipts.count(),2);
    await photo(owner,demo,'payment-history');
    await button(receipts.filter({hasText:'E-transfer · C$60.50'}),'Void payment').tap();
    await dialog.locator('[name=reason]').fill('Entered in error');
    await button(dialog,'Confirm void').tap();
    await due('C$60.50 due');
    await receipts.locator('.camp-voided').filter({hasText:'Entered in error'}).waitFor();
    assert.equal(await receipts.count(),2);
    assert.equal(await button(receipts,'Void payment').count(),1);
    await button(dialog,'Back to registrations').tap();
    await card.getByText('C$60.50 due',{exact:true}).waitFor();
    assert.equal(await inspectDraft(),bookingId);
    await dialog.locator('.camp-letter-note').waitFor();
    assert.deepEqual(confirmations(),original);
    assert.equal(rows('camp_bookings').length,1);
    assert.equal(rows('booking_payments').length,2);
    assert.equal(rows('booking_payment_voids').length,1);
    // Use the actual file delivered to the owner. Enroll on a fresh Worker
    // and independently inspect that same booking, mark, correction and draft.
    await button(dialog,'Close').tap();
    await owner.locator('#open-profile').tap();
    await button(owner,'Download backup').tap();
    await button(dialog,'Verify passkey').tap();
    const ready=owner.waitForEvent('download');
    await dialog.getByRole('link',{name:'Save encrypted file'}).tap();
    const file=await ready, chunks=[];
    for await(const chunk of await file.createReadStream())chunks.push(chunk);
    await file.delete();
    const recovered=await preview({headless:true,viewport,backupKey,restoreBytes:Buffer.concat(chunks)});
    try{
      const phone=await recovered.staffPage(recovered.app.invite);
      phone.setDefaultTimeout(9000);
      await phone.locator('#enroll-button').tap();
      const savedDay=phone.locator('.academy-roster[data-session="'+sessionId+'"]');
      await savedDay.locator('summary').tap();
      const restoredPlayer=savedDay.locator('.academy-player').filter({hasText:family.player});
      await restoredPlayer.locator('.academy-mark-status').filter({hasText:'Present'}).waitFor();
      await phone.locator('.camp-open-list').tap();
      const box=phone.getByRole('dialog');
      await box.getByText('C$60.50 due',{exact:true}).waitFor();
      assert.equal(await box.locator('.camp-entry').count(),1);
      await button(box,'Record payment').tap();
      await box.locator('.camp-voided').filter({hasText:'Entered in error'}).waitFor();
      assert.equal(await box.locator('.camp-receipt').count(),2);
      await photo(phone,recovered,'restored-booking');
      await button(box,'Back to registrations').tap();
      await button(box,'View draft').tap();
      await box.locator('.camp-letter-note').waitFor();
      for(const name of ['camp_bookings','camp_roster','desk_attendance','booking_payments','booking_payment_voids',
          'camp_confirmation_jobs','camp_confirmation_drafts','coach_assignments','ol_event']){
        assert.deepEqual(recovered.app.storage.sql.exec('SELECT * FROM '+name+' ORDER BY rowid').toArray(),rows(name));
      }
      assert.deepEqual(recovered.failures,[]);
    }finally{await recovered.close();}
    assert.deepEqual(demo.failures,[]);
    console.log('PASS '+club.name+' · 360px attendance, cash, transfer, void and guest seats, encrypted download and fresh owner restore with one original draft');
  } catch(error) {
    console.error('Mobile operations browser check',demo.failures);
    throw error;
  } finally { await demo.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
