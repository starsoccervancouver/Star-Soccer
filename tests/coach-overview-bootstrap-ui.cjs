/* Shipped HTML and CSP, both entry paths, with synthetic accounts and delayed workspace assets. */
const assert=require('node:assert/strict');
const {chromium,webkit,devices}=require('playwright');

const owner={email:'coach@example.test',name:'Coach',role:'owner',familyAccess:true,sessionVersion:1};
const id=n=>'rec'+String(n).padStart(14,'0');
const due={familyId:id(1),familyName:'Test Parent',playerId:id(2),playerName:'Test Player',
 bookingId:id(3),sessionId:id(4),scope:'session',sessionLabel:'Friday training',date:'2026-10-23',
 attendanceStatus:'Present',status:'due',amountCharged:25,amountPaid:0,amountDue:25,amountOutstanding:25};

async function check(browser,entry,{hash='',saved,early,profile=null,failed=false,full=true,roster='',balances=false}){
 const {serveCoachAssets}=await import('../private-attendance/cloudflare/coach-assets.mjs');
 const context=await browser.newContext({...devices['iPhone 13']});
 const assetRequested=Promise.withResolvers(),assetReady=Promise.withResolvers(),background=Promise.withResolvers();
 const requests=[],errors=[];
 try{
  if(saved)await context.addInitScript(value=>localStorage.setItem('coach-desk-display-v1',JSON.stringify({start:value})),saved);
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   assert.equal(url.origin,new URL(entry).origin);
   if(url.pathname.endsWith('/api/bootstrap')){
    requests.push(route.request().headers());
    if(failed)return route.fulfill({status:503,json:{message:'Account check unavailable'}});
    return route.fulfill({json:{profile,csrfToken:'fixture',googleEnabled:true,...(profile?{paymentRecordingAvailable:true,balanceSnapshot:{rows:[due],checkedAt:Date.now()}}:{})}});
   }
   if(url.pathname.endsWith('/api/desk')||url.pathname.endsWith('/api/session-books')){
    await background.promise;
    return route.abort().catch(()=>{});
   }
   const asset=serveCoachAssets(new Request(url));
   assert.ok(asset,'Unexpected route: '+url.pathname);
   if(/\/assets\/desk\.[\da-f]+\.js$/.test(url.pathname)){
    assetRequested.resolve();await assetReady.promise;
   }
   return route.fulfill({status:asset.status,headers:Object.fromEntries(asset.headers),body:Buffer.from(await asset.arrayBuffer())});
  });
  const page=await context.newPage();page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  const firstResponse=early?page.waitForResponse(r=>r.url().endsWith('/api/bootstrap')):null;
  await page.goto(entry+hash,{waitUntil:'commit'});
  await assetRequested.promise;
  if(firstResponse)await firstResponse;
  await page.waitForFunction(()=>document.readyState!=='loading');
  assert.equal(requests.length,early?1:0,'Only Overview starts an account read before the workspace bundle');
  assetReady.resolve();
  if(profile){
   await page.locator('#home-unpaid-list').getByRole('link',{name:/Test Parent/}).click();
   const amount=page.locator('#payment-amount');
   await amount.waitFor({state:'visible'});
   assert(await amount.isEditable());
   assert.equal(await amount.inputValue(),'25.00');
   await amount.fill('10.00');assert.equal(await amount.inputValue(),'10.00');
  }else if(failed){
   // The recovery page owns the copy. It must never echo the service message.
   await page.getByText('Coach Desk is temporarily unavailable',{exact:true}).waitFor();
   assert(await page.locator('#retry-workspace').isEnabled());
   assert(await page.locator('#app').isHidden());
   assert.equal(await page.getByText('Account check unavailable',{exact:true}).count(),0);
  }
  else await page.locator('#login').waitFor();
  assert.equal(requests.length,1,'The initial response is consumed exactly once');
  const headers=requests[0];
  assert.equal(headers['x-coach-desk'],full?'full':undefined);
  assert.equal(headers['x-coach-roster'],roster||undefined);
  assert.equal(headers['x-coach-start'],balances?'balances-first':undefined);
  assert.equal(headers['x-coach-overview'],balances?'unpaid':undefined);
  assert.equal(await page.evaluate(()=>window.CoachOverviewBootstrap),undefined);
  assert.deepEqual(errors,[]);
 }finally{assetReady.resolve();background.resolve();await context.close();}
}

(async()=>{
 for(const engine of [chromium,webkit]){
  const browser=await engine.launch();
  try{
   const entry='https://starsoccer.ca/coachdesk';
   await check(browser,entry,{early:true,profile:owner,balances:true,roster:'last-checked'});
   await check(browser,'https://attendance.starsoccer.ca/workspace',{saved:'plan',hash:'#view=home',early:true,balances:true,roster:'last-checked'});
   await check(browser,entry,{saved:'plan',early:false,roster:'last-checked'});
   await check(browser,entry,{hash:'#view=books',early:false});
   await check(browser,entry,{hash:'#enroll=fixture',early:false,full:false});
   await check(browser,entry,{failed:true,early:true,balances:true,roster:'last-checked'});
  }finally{await browser.close();}
 }
 console.log('Overview starts one authenticated read before the workspace download; a family payment is editable with all follow-up reads held. Saved routes, enrollment and failed reads verified on Chromium and WebKit.');
})().catch(e=>{console.error(e);process.exitCode=1;});
