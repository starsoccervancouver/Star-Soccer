// Actual Reports, navigation, owner history API and native SQLite records.
// Only the session shell and failure injection use intercepted responses.
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const {historyClub,populate,campTarget,campIntake}=require('./daily-history-fixture.cjs');
const assets={};
for(const [url,file,type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],
 ['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])
 assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:'',type:'text/javascript'};
require('./coach-fixture-fonts.cjs')(assets);

async function run(browser,slug,width){
 const retries=[];
 const club=await historyClub(slug,{retryCampPlacement:async payload=>{
  retries.push(payload);
  await club.routing.ledger.save('intake',{...campIntake,Review:'Matched'},{key:'Message ID'});
  return {status:'placed'};
 }}),{origin,actor,reference,handler}=club;
 await club.routing.ledger.save('intake',campIntake,{key:'Message ID'});
 const fixture=await populate(club);
 const page=await browser.newPage({viewport:{width,height:840}});
 try{
  page.setDefaultTimeout(6000);
  const timeZone=slug==='pine'?'America/Edmonton':'Europe/London';
  const reports=origin+'/workspace#view=reports&section=roster';
  const errors=[];
  let profile=actor,historyCalls=0,fail=true;
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;
   if(url.origin!==origin)throw Error('Unexpected remote request');
   if(path.endsWith('/club-config.js'))return route.fulfill({contentType:'text/javascript',body:'window.CoachClub='+JSON.stringify({
    name:slug+' Academy',siteUrl:'https://'+slug+'.test/',timeZone,trainingDays:[0,1,2,3,4,5,6]})+';'});
   if(assets[path])return route.fulfill({contentType:assets[path].type,body:assets[path].body});
   const json=data=>route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
   if(path.endsWith('/bootstrap'))return json({profile,csrfToken:'fixture'});
   if(path.endsWith('/desk')||path.endsWith('/refresh'))return json({profile,sessions:[],reviewSnoozes:[],notes:[],tasks:[],
    attentionAvailable:true,nativeLedgerAvailable:profile===actor,nativeLedgerLive:profile===actor,automationHistoryAvailable:profile===actor,
    campPlacementRetryAvailable:profile===actor,observedAt:new Date().toISOString()});
   if(path.endsWith('/automation-history')||path.endsWith('/ledger/query')||path.endsWith('/gmail-sync/retry-camp-placement')){
    if(path.endsWith('/automation-history')){
     historyCalls++;
     if(fail){fail=false;await gate;return route.fulfill({status:503,contentType:'application/json',body:'{"error":"TEMPORARY"}'});}
    }
    const response=await handler(new Request(url,{method:'POST',body:req.postData(),headers:{Origin:origin,'Content-Type':'application/json',
     Cookie:'__Host-ss_staff='+profile.role,'X-CSRF-Token':'fixture'}}));
    return route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
   }
   if(path.includes('/needs-attention/'))return json({items:[],resolved:[],next:null});
   if(['/session','/diagrams/list','/drills/list'].some(s=>path.endsWith(s)))return json({});
   throw Error('Unexpected path '+path);
  });
  await page.goto(reports);
  const box=page.locator('#automation-history'),query=page.locator('#automation-history-query'),out=page.locator('#automation-history-results');
  await box.locator('> summary').press('Enter');
  await query.fill('PAY-'+reference);await query.press('Enter');
  await out.getByText('Searching recorded activity…').waitFor();release();
  await out.getByRole('button',{name:'Try again'}).press('Enter');
  await out.getByText('Resolved',{exact:false}).waitFor();
  await out.locator('summary').press('Enter');
  assert.match(await out.innerText(),/6 min/);
  assert.match(await out.innerText(),/Not recorded/);
  assert.equal(await out.getByRole('link',{name:'Sent email'}).count(),1);
  const stamp=out.locator('time').first();
  assert(await stamp.evaluate((node,timeZone)=>node.textContent===new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',
   month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'}).format(new Date(node.dateTime)),timeZone));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await out.getByRole('link',{name:'Open Payment'}).press('Enter');
  const inline=page.locator('#ledger-output .record-history');
  await inline.waitFor();
  assert.equal(historyCalls,2);
  await inline.locator('> summary').press('Enter');
  await inline.getByText('Resolved',{exact:false}).waitFor();
  assert.equal(historyCalls,3);
  await page.goBack();
  await out.getByText('Resolved',{exact:false}).waitFor();
  assert.equal(await query.inputValue(),'PAY-'+reference);
  await query.fill(campTarget.reference);await query.press('Enter');
  const retry=out.getByRole('button',{name:'Retry camp placement'});
  await retry.waitFor();
  assert.match(await out.innerText(),/Next action · Check the dates <img src=x>/);
  assert.equal(await out.locator('img').count(),0);
  assert.equal(await retry.evaluate(button=>button.outerHTML.includes('SS-CAMP')||button.outerHTML.includes('ad000000')),false);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await retry.press('Enter');
  await out.getByText('Camp placement verified.').waitFor();
  assert.deepEqual(retries,[campTarget]);
  assert.match(await out.innerText(),/Matched/);
  assert.equal(await retry.count(),0);
  await query.fill('unlisted-example');await query.press('Enter');
  await out.getByText('No matching activity recorded.',{exact:false}).waitFor();
  profile=club.coach;
  await page.reload();await page.locator('#logout').waitFor({state:'visible'});
  assert(await box.isHidden());
  assert.equal(fixture.created(),1);
  assert.deepEqual(errors,[]);
  console.log('PASS '+slug+' · '+width+'px · keyboard, retry, timeline, club time, direct ledger, back, targeted camp retry, no match and restricted access');
 }finally{await page.close();club.store.close();}
}
(async()=>{
 const browser=await chromium.launch();
 try{for(const [slug,width] of [['pine',360],['lake',1200]])await run(browser,slug,width);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
