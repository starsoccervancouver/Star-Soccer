// Mobile recovery in a clean .test export with separate virtual authenticators.
// Keep secrets in memory. Only photograph empty forms and pre-authorization steps.
const assert=require('node:assert/strict');
const path=require('node:path');
const {secret}=require('./starter-fixture.cjs');
const {testBucket}=require('./offsite-bucket.cjs');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const dialog=page=>page.locator('.recovery-dialog[open]');
async function fit(page) {
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('.recovery-card,.recovery-dialog[open],.recovery-dialog .camp-content')]
      .every(el=>el.scrollWidth<=el.clientWidth+1)),'Recovery should fit a 360px phone');
}
async function photo(page,label) {
  await fit(page);
  if (!process.env.STARTER_SCREENSHOT) return;
  await page.evaluate(()=>document.fonts.ready);
  assert(await page.evaluate(()=>!location.href.includes('enroll=') &&
    !document.querySelector('.recovery-secret,.recovery-download') &&
    [...document.querySelectorAll('.recovery-dialog input')].every(field=>!field.value)));
  const slug=new URL(page.url()).hostname.split('.')[1];
  await page.screenshot({path:path.join(path.dirname(process.env.STARTER_SCREENSHOT),slug+'-'+label+'.png')});
}
async function openProfile(page) {
  await page.locator('#open-profile').tap();
  await page.locator('#panel-settings').waitFor();
}
async function offsite(page,state,capture) {
  await page.reload();
  await openProfile(page);
  const panel=page.locator('.recovery-offsite[data-state="'+state+'"]');
  await panel.waitFor();
  assert.equal(await panel.locator('button,a,input,textarea').count(),0);
  assert.doesNotMatch(await panel.textContent(),/\.cdesk|https?:|[0-9a-f]{64}|@|invalid date|undefined/i);
  if(capture) {
    await page.locator('.recovery-card').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await photo(page,capture);
  } else await fit(page);
  return panel;
}
async function checkOffsite(owner,staff,{app,club}) {
  const {default:worker}=await import('../private-attendance/cloudflare/starter-worker.mjs');
  const {base}=app.storage.sql.exec('SELECT base FROM ol_import').toArray()[0];
  app.env.OFFSITE_BACKUPS='hourly';
  app.env.ACADEMY_BACKUPS=testBucket(base);
  app.restart();
  await offsite(owner,'waiting');
  const tasks=[];
  await worker.scheduled({scheduledTime:Date.now(),cron:'17 * * * *'},app.env,{waitUntil:p=>tasks.push(p)});
  await Promise.all(tasks);
  app.restart();
  const active=await offsite(owner,'verified','offsite');
  const stamp=active.locator('time');
  assert(await stamp.evaluate((node,timeZone)=>node.textContent===new Intl.DateTimeFormat('en-CA',{timeZone,
    month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}).format(new Date(node.dateTime)),club.timeZone));
  assert(await button(owner,'Download backup').isVisible());
  await staff.reload();
  await openProfile(staff);
  assert.equal(await staff.locator('.recovery-offsite').count(),0);
  assert(await staff.evaluate(async()=>!Object.hasOwn(await (await fetch('/workspace/api/desk')).json(),'offsiteBackup')));
  // Move only this synthetic installation's timestamps, keeping real owner
  // sessions valid while the server computes the overdue state.
  const prior=Date.now()-3*3600000;
  app.storage.sql.exec('UPDATE academy_backup_status SET attempted=?,verified=? WHERE id=1',prior,prior);
  app.restart();
  const late=await offsite(owner,'late');
  assert.equal(await late.locator('time').getAttribute('datetime'),new Date(prior).toISOString());
  await late.getByText('Overdue').waitFor();
  app.storage.sql.exec('UPDATE academy_backup_status SET attempted=?,failed=1 WHERE id=1',Date.now());
  app.restart();
  const failed=await offsite(owner,'failed','offsite-failed');
  assert.equal(await failed.locator('time').count(),2);
  await failed.getByText(/Download a copy now/).waitFor();
  assert(await button(owner,'Download backup').isVisible());
}
async function readSecret(page) {
  const box=dialog(page);
  const value=await box.locator('.recovery-secret').inputValue();
  await fit(page);
  await button(box,'Done').tap();
  assert.equal(await page.locator('.recovery-secret').count(),0);
  return value;
}
async function issue(owner) {
  await button(owner,'Create recovery code').tap();
  await dialog(owner).getByText(/invalidates your previous code/).waitFor();
  await button(dialog(owner),'Create new code').tap();
  const value=await readSecret(owner);
  assert(/^[0-9A-F]{64}$/.test(value.replace(/\s/g,'')),'Expected a formatted recovery code');
  return value;
}
async function enter(page,value,capture=false) {
  await button(page,'Lost your phone?').tap();
  const box=dialog(page);
  if (capture) await photo(page,'lost-phone');
  // Don't put codes into a locator, log, URL, assertion output or clipboard.
  await box.locator('input').evaluate((field,code)=>{field.value=code;},value);
  await button(box,'Set up new passkey').tap();
}
async function reauthenticate(page,email) {
  await page.locator('#logout').tap();
  await page.locator('#signin-email').fill(email);
  assert.equal(await page.locator('.recovery-card,.recovery-dialog').count(),0);
  await page.locator('#signin-button').tap();
  await page.locator('#app').waitFor();
  assert.equal(await page.evaluate(async()=>(await (await fetch('/workspace/api/desk')).json()).profile.email),email);
}
async function download(owner,{app,club}) {
  await button(owner,'Download backup').tap();
  const box=dialog(owner);
  await photo(owner,'backup');
  await button(box,'Verify passkey').tap();
  const pending=owner.waitForEvent('download');
  await box.getByRole('link',{name:'Save encrypted file'}).tap();
  const file=await pending;
  assert(file.suggestedFilename().endsWith('.cdesk'));
  const chunks=[];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const bytes=Buffer.concat(chunks);
  assert(bytes.length>7 && bytes.subarray(0,7).toString()==='CDESK01','Backup must be encrypted');
  assert(!bytes.includes('Staff Coach') && !bytes.includes('staff_passkeys'),'Unexpected plaintext in backup');
  const {verifyArchive}=await import('../scripts/check-academy-backup.mjs');
  const result=await verifyArchive({club,env:app.env,bytes});
  assert.equal(result.counts.staff,2,'Expected both staff accounts after verifying the downloaded archive');
  await file.delete();
  await button(box,'Done').tap();
}
async function run() {
  const {preview}=await import('../scripts/start-coach-starter.mjs');
  const demo=await preview({headless:true,viewport:{width:360,height:780}});
  const {app,club,slug}=demo;
  app.env.ACADEMY_BACKUP_KEY=secret();
  app.restart();
  const ownerEmail=app.env.COACH_OWNER_EMAIL,staffEmail='coach@'+slug+'.test';
  const expected=[];
  async function enroll(invite) {
    const page=await demo.staffPage(invite);
    page.setDefaultTimeout(10000);
    await page.locator('#enroll-button').tap();
    await page.locator('#app').waitFor();
    assert(!page.url().includes('enroll='));
    return page;
  }
  async function newPhone() {
    const page=await demo.staffPage(app.origin+'/workspace');
    page.setDefaultTimeout(10000);
    await page.locator('#signin-email').waitFor();
    await fit(page);
    return page;
  }
  async function rejectedCode(page,value) {
    await enter(page,value);
    await dialog(page).getByText(/invalid or was already used/).waitFor();
    expected.push('/workspace/api/auth/recover-options 401');
    assert.equal(await dialog(page).locator('input').inputValue(),'');
    assert(await page.locator('#app').isHidden());
    await button(dialog(page),'Cancel').tap();
  }
  async function revoked(page) {
    assert.equal(await page.evaluate(async()=>(await fetch('/workspace/api/desk')).status),401);
    expected.push('/workspace/api/desk 401');
  }
  let stage='enroll';
  try {
    const old=await enroll(app.invite);
    const firstInvite=await old.evaluate(async email=>{
      const {csrfToken}=await (await fetch('/workspace/api/bootstrap')).json();
      const post=async (action,data)=>{
        const result=await fetch('/workspace/api/'+action,{method:'POST',headers:{
          'Content-Type':'application/json','X-CSRF-Token':csrfToken
        },body:JSON.stringify(data)});
        if(!result.ok) throw Error('Account setup failed');
        return result.json();
      };
      await post('users/save',{name:'Staff Coach',role:'coach',email});
      return (await post('users/invite',{email})).url;
    },staffEmail);
    const staff=await enroll(firstInvite);
    await openProfile(staff);
    assert.equal(await staff.locator('.recovery-card').count(),0);
    stage='issue';
    await openProfile(old);
    await old.locator('.recovery-offsite[data-state=disabled]').waitFor();
    await old.getByText(/No active code/).waitFor();
    await old.locator('.recovery-card').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await photo(old,'security');
    const first=await issue(old);
    await old.getByText(/You have an active code/).waitFor();
    const latest=await issue(old);
    assert(first!==latest);
    stage='reject superseded code';
    app.restart();
    const replacement=await newPhone();
    await rejectedCode(replacement,first);
    stage='owner passkey recovery';
    await enter(replacement,latest,true);
    await replacement.locator('#app').waitFor();
    assert(!replacement.url().includes(latest.replace(/\s/g,'')));
    await revoked(old);
    stage='reject used code';
    const retry=await newPhone();
    await rejectedCode(retry,latest);
    stage='sign in after restart';
    app.restart();
    await reauthenticate(replacement,ownerEmail);
    await openProfile(replacement);
    await replacement.getByText(/No active code/).waitFor();
    stage='encrypted backup';
    await download(replacement,demo);
    stage='staff replacement';
    await replacement.locator('[data-settings-tab=team]').tap();
    const row=replacement.locator('#user-list .account-row').filter({hasText:staffEmail});
    await button(row,'Replace phone').tap();
    const box=dialog(replacement);
    await box.getByText(/removes their old passkeys/).waitFor();
    await photo(replacement,'replace-phone');
    await button(box,'Reset sign-in').tap();
    const link=await readSecret(replacement);
    assert(link.startsWith(app.origin+'/workspace#enroll=') && link!==firstInvite);
    await revoked(staff);
    stage='enroll replacement staff phone';
    const renewed=await enroll(link);
    app.restart();
    await reauthenticate(renewed,staffEmail);
    await openProfile(renewed);
    assert.equal(await renewed.locator('.recovery-card').count(),0);
    stage='automatic offsite status';
    await checkOffsite(replacement,renewed,demo);
    stage='operator backup setup guidance';
    delete app.env.ACADEMY_BACKUP_KEY;
    app.restart();
    await offsite(replacement,'configuration');
    await replacement.locator('.recovery-inactive').filter({hasText:'backup key'}).waitFor();
    assert.equal(await button(replacement,'Download backup').count(),0);
    assert.deepEqual(demo.failures,expected);
    console.log('PASS '+club.name+' · code rotation, lost phone, replay denied, old sessions revoked, replacement passkeys, encrypted download and owner-only offsite status');
  } catch(error) {
    // Playwright diagnostics can contain enrollment URLs. Only log the phase
    // and route/status entries, with no DOM content or request bodies.
    console.error('Recovery browser check failed',stage,error.name,demo.failures);
    process.exitCode=1;
  } finally { await demo.close(); }
}
run().catch(()=>{console.error('Recovery preview failed');process.exitCode=1;});
