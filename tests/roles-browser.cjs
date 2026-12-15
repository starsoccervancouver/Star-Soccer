// Independent .test exports only. Both staff members enroll their own phone
// with an owner invitation. The fictional family uses the published camp form.
const assert=require('node:assert/strict');
const path=require('node:path');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
async function photo(page,demo,role) {
  await page.evaluate(()=>document.fonts.ready);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('dialog[open],.camp-content,.camp-entry,.camp-receipt')]
      .every(el=>el.scrollWidth<=el.clientWidth+1)),role+' view should fit at 360px');
  if(process.env.STARTER_SCREENSHOT) await page.screenshot({
    path:path.join(path.dirname(process.env.STARTER_SCREENSHOT),demo.slug+'-'+role+'.png')
  });
}
async function prepare(owner,slug) {
  return owner.evaluate(async slug=>{
    const {csrfToken}=await (await fetch('/workspace/api/bootstrap')).json();
    const post=async (action,body)=>{
      const r=await fetch('/workspace/api/'+action,{method:'POST',
        headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(body)});
      if(!r.ok) throw Error(action+' '+r.status);
      return r.json();
    };
    async function invite(role,name,local) {
      const email=local+'@'+slug+'.test';
      await post('users/save',{role,name,email});
      return (await post('users/invite',{email})).url;
    }
    // Keep intake open while making the first venue date available for attendance.
    const now=new Date(),today=now.toISOString().slice(0,10);
    const terms={title:'Meadow skills',description:'Small group passing games.',venue:'Meadow Field',
      timeZone:now.getUTCHours()<12?'UTC':'Pacific/Honolulu',startTime:'16:30',endTime:'18:00',
      dates:[today,new Date(now.valueOf()+86400000).toISOString().slice(0,10)],
      priceCents:9250,minAge:8,maxAge:12,capacity:4};
    const {programme:d}=await post('programmes/save',{requestId:crypto.randomUUID(),expectedVersion:0,terms});
    const {programme:p}=await post('programmes/publish',{requestId:crypto.randomUUID(),expectedVersion:d.version,id:d.id});
    const admin=await invite('admin','Taylor Hill','admin');
    const manager=await invite('super_admin','Morgan Lane','manager');
    return {admin,manager,link:p.url,birthDate:(now.getUTCFullYear()-10)+'-01-01'};
  },slug);
}
async function run() {
  const {preview}=await import('../scripts/start-coach-starter.mjs');
  const demo=await preview({headless:true,viewport:{width:360,height:780}});
  const {app,club,slug}=demo;
  const records=table=>app.storage.sql.exec('SELECT * FROM '+table+' ORDER BY rowid').toArray();
  const confirmations=()=>[records('camp_confirmation_jobs'),records('camp_confirmation_drafts')];
  async function enroll(invite) {
    const page=await demo.staffPage(invite);
    page.setDefaultTimeout(9500);
    await page.locator('#enroll-button').tap();
    await page.locator('.camp-panel').waitFor();
    assert(!page.url().includes('enroll='));
    return page;
  }
  try {
    const owner=await enroll(app.invite);
    const {admin,manager,link,birthDate}=await prepare(owner,slug);
    const family={guardian:'Jamie Vale',player:'Alex Vale',birthDate,email:'jamie@'+slug+'.test'};
    const parent=await demo.staffPage(link);
    await parent.locator('aside a').tap();
    for(const [key,value] of Object.entries(family)) await parent.locator('[name="'+key+'"]').fill(value);
    await parent.getByRole('checkbox').check();
    await button(parent,'Submit registration').tap();
    await parent.locator('[data-outcome="confirmed"]').waitFor();
    const before=confirmations();
    assert.deepEqual(before.map(entries=>entries.length),[1,1]);

    // Check the administrator after money was received. An empty payment
    // history would not prove that the price and outstanding balance stay private.
    for(const privileged of [true,false]) {
      const page=await enroll(privileged?manager:admin);
      const panel=page.locator('.camp-panel');
      await panel.getByText('Meadow skills',{exact:true}).waitFor();
      await panel.getByText('Camp details',{exact:true}).tap();
      await panel.getByText(/Meadow Field/).waitFor();
      const rosters=page.locator('.academy-assigned .academy-roster');
      await rosters.first().locator('summary').tap();
      assert.equal(await rosters.count(),2);
      const seat=rosters.first().locator('.academy-player').filter({hasText:family.player});
      await seat.waitFor();
      assert.equal(await button(page,'Assign coach').count(),0);
      for(const action of ['New camp','Publish','Edit','Preview','Withdraw','Registration link']) {
        assert.equal(await button(panel,action).count(),0,action+' is owner-only');
      }
      if(privileged) {
        await button(rosters.first(),'Manage roster').waitFor();
        await button(seat,'Present').tap();
        await seat.locator('.academy-mark-status').filter({hasText:'Present'}).waitFor();
      } else {
        assert.equal(await rosters.locator('.academy-mark-buttons,.roster-manage').count(),0);
        assert.doesNotMatch(await panel.textContent(),/C\$|92\.50|75\.00|17\.50|NaN|undefined/);
      }
      const response=page.waitForResponse(r=>r.url().endsWith('/programmes/registrations'));
      await panel.locator('.camp-open-list').tap();
      const dialog=page.getByRole('dialog');
      const entry=dialog.locator('.camp-entry').filter({hasText:family.player});
      await entry.getByText('Confirmed',{exact:true}).waitFor();
      const result=await (await response).json();
      assert.equal(result.registrations.length,1);
      assert.equal(result.registrations[0].player,family.player);
      assert.equal(await button(dialog,'Retry draft').count(),0);
      if(!privileged) {
        assert.doesNotMatch(JSON.stringify(result),/"(balance|priceCents|dueCents|paidCents|paymentStatus|confirmation|draftIssues)"\s*:/);
        assert.doesNotMatch(await dialog.textContent(),/C\$|92\.50|17\.50|75\.00|payment|amount due|NaN|undefined/i);
        assert.equal(await dialog.locator('.camp-payment-line,.camp-draft-line,.camp-payments').count(),0);
        await photo(page,demo,'admin');
        continue;
      }
      await entry.getByText('C$92.50 due',{exact:true}).waitFor();
      await button(entry,'View draft').tap();
      await dialog.getByText('Unsent',{exact:true}).waitFor();
      assert.equal(await dialog.locator('.camp-letter-brand strong').innerText(),club.name);
      await button(dialog,'Back to registrations').tap();
      await button(entry,'Record payment').tap();
      await dialog.locator('[name=amount]').fill('17.50');
      await button(dialog,'Cash').tap();
      const write=page.waitForResponse(r=>r.url().endsWith('/programmes/record-payment'));
      await button(dialog,'Save payment').tap();
      const payment=await (await write).json();
      assert.equal(payment.bookingId,result.registrations[0].bookingId);
      assert.equal(payment.dueCents,7500);
      await dialog.getByText('C$75.00 due',{exact:true}).waitFor();
      await dialog.locator('.camp-receipt').getByText('Cash · C$17.50',{exact:true}).waitFor();
      assert.equal(await button(dialog,'Void payment').count(),0);
      await photo(page,demo,'super');
    }
    assert.equal(records('booking_payments').length,1);
    assert.equal(records('booking_payment_voids').length,0);
    assert.deepEqual(confirmations(),before);
    assert.deepEqual(demo.failures,[]);
    console.log('PASS '+club.name+' · 360px admin read-only, super admin attendance and payment, no void and one unchanged draft');
  } catch(error) {
    console.error('Mobile staff roles check',demo.failures);
    throw error;
  } finally { await demo.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
