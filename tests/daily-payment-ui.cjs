// Actual Inbox, Books, HTTP permissions and native SQLite write path. All
// mail, club data and staff sessions are synthetic and isolated in memory.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
const {fixture,rec,clock}=require('./daily-payment-fixture.cjs');

async function install(club,after){
 const {createCoachStore}=await import('../private-attendance/coach-store.mjs');
 const {createCoachHandler}=await import('../private-attendance/coach-http.mjs');
 const {readSessionBooks}=await import('../private-attendance/session-books.mjs');
 const {db,mail,worker}=await fixture({after},club);
 const slug=club.toLowerCase(),origin='https://desk.'+slug+'.test',ownerEmail='owner@'+slug+'.test';
 const coaches=createCoachStore({store:db,ownerEmail,ownerName:'Club owner'});
 const owner=coaches.actor(ownerEmail),coachEmail='coach@'+slug+'.test';
 coaches.saveUser(owner,{email:coachEmail,name:'Test coach',role:'coach'});
 const coach=coaches.actor(coachEmail);
 const handler=createCoachHandler({coaches,origin,cookieKey:'fixture'.repeat(12),clock,assets:{},
  auth:{session:key=>['owner','coach'].includes(key)?{actor:key==='owner'?owner:coach,csrf:'fixture'}:null},
  overview:async()=>({sessions:[],observedAt:new Date().toISOString()}),ledgerReady:()=>'native',
  nativeLedger:(actor,input)=>worker.call('ledger-query',{actor,input,baseId:club}),
  automationHistory:(query,actor,record)=>worker.call('ledger-automation-history',{actor,query,record}),
  attention:payload=>mail.handle('attention',payload),
  sessionBooks:()=>readSessionBooks(worker.ledger.list,new Date(clock()),'America/Vancouver'),
  bookingPayments:(op,data)=>worker.call(op,data&&{...data,actor:coaches.actor(data.actor)})});
 return {origin,handler,db};
}
const assets={};
for(const [url,file,type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],
 ['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])
 assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:'',type:'text/javascript'};
require('./coach-fixture-fonts.cjs')(assets);
async function fits(page){
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'fits the phone viewport');
}
async function visit(browser,club,width){
 const cleanup=[],errors=[],writes=[];
 const {origin,handler,db}=await install(club,fn=>cleanup.push(fn));
 const context=await browser.newContext({viewport:{width,height:850},hasTouch:true,isMobile:true,serviceWorkers:'block'});
 const page=await context.newPage();
 async function capture(view){
  if(!process.env.DAILY_PAYMENT_SCREENSHOTS)return;
  const path=require('node:path').join(process.env.DAILY_PAYMENT_SCREENSHOTS,club.toLowerCase()+'-'+view+'.png');
  await page.screenshot({path});
 }
 page.setDefaultTimeout(5500);
 page.on('pageerror',e=>errors.push(e.message));
 const fresh=origin+'/workspace#view=reports&filter=other';
 let role='owner',failOptions=true;
 let release;
 const paused=new Promise(resolve=>{release=resolve;});
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin!==origin){errors.push('Blocked outbound request');return route.abort();}
  if(path.endsWith('/club-config.js'))return route.fulfill({contentType:'text/javascript',body:'window.CoachClub='+JSON.stringify({
   name:club+' Academy',siteUrl:origin,timeZone:'America/Vancouver',trainingDays:[0,1,2,3,4,5,6]})+';'});
  if(assets[path])return route.fulfill({body:assets[path].body,contentType:assets[path].type});
  const headers={...await req.allHeaders(),cookie:'__Host-ss_staff='+role};
  const response=await handler(new Request(url,{method:req.method(),headers,body:req.postDataBuffer()}));
  const body=await response.text();
  if(path.endsWith('/receipt-allocation-options')&&failOptions){
   failOptions=false;await paused;
   return route.fulfill({status:503,json:{error:'TEMPORARY'}});
  }
  if(path.endsWith('/booking-payment')){
   writes.push(req.postDataJSON());
   assert.equal(response.status,200,body);
   // The first result was lost after commit. Retrying must reuse this request.
   if(writes.length===1)return route.fulfill({status:503,json:{error:'TEMPORARY'}});
  }
  if(response.status>=400)errors.push([path,response.status]);
  return route.fulfill({status:response.status,body,contentType:'application/json'});
 });
 try{
  await page.goto(fresh);
  const subject=page.getByRole('link',{name:club+' transfer 1',exact:true});
  const other=page.getByRole('link',{name:club+' transfer 2',exact:true});
  await subject.waitFor();await other.waitFor();
  await page.getByText(club+' Guardian',{exact:true}).waitFor();
  assert.equal(await page.getByText('Payment claim',{exact:true}).count(),2);
  const search=page.locator('#report-search');
  await search.fill(club+' Guardian');
  await other.waitFor({state:'hidden'});await subject.waitFor();
  await search.fill('');await other.waitFor();
  const details=page.locator('.report-info').filter({has:subject}).locator(':scope > small');
  const [reason,guardian]=await details.evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
  assert.ok(guardian.top>reason.bottom,'the family name should be on its own line after the review reason');
  await fits(page);
  await capture('inbox');
  const link=page.getByRole('link',{name:'Review allocation'});
  const href=await link.getAttribute('href');
  assert.equal(href,'#view=books&balance=family-'+rec(1)+'&receipt='+rec(9));
  await link.press('Enter');
  await page.waitForURL(origin+'/workspace'+href);
  const back=page.locator('#queue-return');
  await back.waitFor();
  assert.equal(await back.getAttribute('href'),'#view=reports&filter=other');
  const receipt=page.getByRole('button',{name:/30\.00 awaiting allocation/});
  await receipt.tap();
  const form=page.locator('.receipt-allocation-form:visible');
  await form.getByText(/Checking this receipt/).waitFor();release();
  await form.locator('.receipt-lookup-retry').press('Enter');
  const checks=form.getByRole('checkbox');
  await checks.first().waitFor();
  assert.equal(await checks.count(),2);
  await form.locator('[value="'+rec(3)+'"]').check();
  assert.equal(await form.getByRole('spinbutton').inputValue(),'30.00');
  assert.match(await form.innerText(),/30\.00 to apply.*0\.00 left on this receipt/);
  assert.equal(writes.length,0);
  await fits(page);
  await form.scrollIntoViewIfNeeded();await capture('preview');
  await form.getByRole('button',{name:'Apply to sessions'}).tap();
  await form.getByRole('button',{name:'Retry allocation'}).press('Enter');
  await page.getByText('Allocation saved.',{exact:true}).waitFor();
  assert.equal(writes.length,2);assert.deepEqual(writes[1],writes[0]);
  assert.equal(writes[0].receiptId,rec(9));
  assert.deepEqual(writes[0].items,[{bookingId:rec(3),applyCents:3000,dueCents:3000}]);
  const count=kind=>db.get('SELECT COUNT(*) n FROM ol_record WHERE kind=?',kind).n;
  assert.equal(count('Payments'),1);assert.equal(count('Payment Allocations'),1);
  assert.equal(count('Email Draft Log'),2);
  if(club==='Lake')await back.tap();else await page.goBack();
  await other.waitFor();await subject.waitFor({state:'hidden'});
  assert.equal(new URL(page.url()).hash,'#view=reports&filter=other');
  await capture('allocated');
  await page.reload();await other.waitFor();
  assert.equal(await subject.count(),0);
  await page.goto(origin+'/workspace'+href);
  await page.locator('.receipt-allocations li').first().waitFor();
  assert.equal(await page.locator('.receipt-allocations li').count(),1);
  await fits(page);
  await capture('receipt');
  role='coach';
  await page.reload();
  await page.locator('#app').waitFor();
  assert.equal(await page.locator('.receipt-allocations li').count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/transfer 1|transfer 2|30\.00/);
  assert.deepEqual(errors,[]);
  console.log('PASS',club,width,'Inbox to receipt, options retry, C$30 preview, retry after commit, filtered Back, refresh, direct link and restricted coach');
 }catch(error){
  console.error('Synthetic walkthrough',club,'failed',new URL(page.url()).hash,errors,(await page.locator('body').innerText()).slice(-1150));throw error;
 }finally{release();await context.close();for(const done of cleanup)done();}
}
(async()=>{
 const browser=await chromium.launch();
 try{await visit(browser,'Pine',360);await visit(browser,'Lake',390);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
