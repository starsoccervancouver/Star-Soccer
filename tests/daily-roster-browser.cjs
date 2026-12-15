// Build the normal assets first. Only the network boundary is replaced.
// The two clients run the production Worker and its native ledger on local SQLite.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {install,id}=require('./daily-roster-fixture.cjs');
const {openDestination}=require('./coach-fixture-navigation.cjs');

async function client(browser,app,user,width,errors){
 const context=await browser.newContext({viewport:{width,height:790},hasTouch:true,isMobile:true,serviceWorkers:'block'});
 await context.addCookies([{name:'__Host-ss_staff',url:app.origin,value:user.token,secure:true,httpOnly:true,sameSite:'Strict'}]);
 await context.route('**/*',async route=>{
  const req=route.request();
  if(new URL(req.url()).origin!==app.origin){errors.push('unexpected outbound request');return route.abort();}
  const headers=await req.allHeaders();
  headers['accept-encoding']='identity';
  const reply=await app.fetch(new Request(req.url(),{headers,method:req.method(),body:req.postDataBuffer()}));
  if(reply.status>=500)errors.push(new URL(req.url()).pathname+' '+reply.status);
  await route.fulfill({status:reply.status,headers:Object.fromEntries(reply.headers),body:Buffer.from(await reply.arrayBuffer())});
 });
 const page=await context.newPage();
 page.setDefaultTimeout(7000);
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto(app.origin+'/workspace');
 await page.locator('#app').waitFor();
 return page;
}
async function fits(page){
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No sideways scroll at phone width');
}
async function walk(browser,slug,width){
 const cleanup=[],errors=[];
 const app=await install({after:fn=>cleanup.push(fn)},slug);
 try{
  const page=await client(browser,app,app.owner,width,errors);
  await openDestination(page,'attention');
  await page.locator('#report-roster').tap();
  const filter=page.locator('#roster-review-type'),list=page.locator('#roster-review-list');
  await filter.selectOption('details');
  const contact=list.locator('.queue-link[href*="field=email"]');
  await contact.waitFor();
  assert.equal(await contact.count(),1,'One actionable address per family');
  assert.match(await list.innerText(),/Booking type missing/);
  assert.equal(await list.locator('a[href*="airtable.com"]').count(),0);
  await fits(page);
  const booking=list.locator('.queue-link[href*="view=ledger"]');
  await booking.tap();
  await page.locator('#ledger-output h3').filter({hasText:/^Test 6$/}).waitFor();
  await fits(page);
  await page.goBack();
  await booking.waitFor();
  assert.equal(await filter.inputValue(),'details');
  await contact.focus();
  await page.keyboard.press('Enter');
  const email=page.locator('#family-results .family-contact-editor input[type=email]');
  await email.waitFor();
  await page.waitForFunction(()=>document.activeElement?.type==='email');
  await fits(page);
  await page.goBack();
  await contact.waitFor();
  assert.equal(await filter.inputValue(),'details');
  await contact.tap();
  await email.fill(app.edit.contact.email);
  const form=page.locator('#family-results .family-contact-editor');
  assert.match(await form.innerText(),/Calendar RSVP/);
  await form.getByRole('button',{name:'Save contact'}).tap();
  await page.locator('#review-update').filter({hasText:/saved.*reviews updated/i}).waitFor();
  await page.locator('#queue-return').tap();
  await list.getByText('Parent email verification not recorded',{exact:true}).waitFor();
  assert.doesNotMatch(await list.innerText(),/Parent email missing/);
  assert.match(await list.innerText(),/Booking type missing/);
  assert.equal(await filter.inputValue(),'details');
  await fits(page);
  assert.deepEqual(app.ledger.store.all('SELECT action FROM ol_event').map(r=>r.action),['family-contact-updated']);
  const coach=await client(browser,app,app.coach,width,errors);
  await openDestination(coach,'attention');
  await coach.locator('#report-roster-panel').waitFor();
  assert.equal(await coach.locator('#roster-review-type option[value=details]').count(),0);
  assert.equal(await coach.locator('#roster-review-list .queue-link[href*="field=email"]').count(),0);
  await fits(coach);
  await coach.goto(app.origin+'/workspace#view=plan&session='+id(3)+'&section=attendance&seat='+id(7));
  const seat=coach.locator('#roster .roster-row').filter({hasText:slug+' trainee'});
  await seat.waitFor();
  assert.match(await seat.innerText(),/Private lesson/);
  assert.doesNotMatch(await seat.innerText(),/undefined|Guardian|@|[\$]/i);
  await fits(coach);
  assert.deepEqual(errors,[]);
  await page.context().close();
  await coach.context().close();
  console.log('PASS',slug,width,'owner contact, role-scoped roster, keyboard, back, saved review count and one native edit');
 }finally{for(const close of cleanup)close();}
}

(async()=>{
 const browser=await chromium.launch();
 try{
  for(const [slug,width] of [['pine',360],['lake',320]])await walk(browser,slug,width);
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
