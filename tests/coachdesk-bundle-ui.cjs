/* Exercise shipped bundles at the main-site path using fictional roster transport. */
const assert=require('node:assert/strict'),{chromium}=require('playwright');
(async()=>{const [{serveCoachAssets}]=await Promise.all([import('../private-attendance/cloudflare/coach-assets.mjs')]);const browser=await chromium.launch();try{
 for(const base of ['https://starsoccer.ca/coachdesk','https://attendance.starsoccer.ca/workspace']){
  const context=await browser.newContext({viewport:{width:360,height:800},timezoneId:'America/Cambridge_Bay'});
  const page=await context.newPage();page.setDefaultTimeout(5000);
  const errors=[],starts=[];let outage=true,remembered=true;
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.hostname==='accounts.google.com')return route.fulfill({status:200,contentType:'text/html',body:'<p>Local Google fixture</p>'});
   if(url.origin!==new URL(base).origin){errors.push('Unapproved host');return route.abort();}
   const asset=serveCoachAssets(new Request(req.url()));
   if(asset)return route.fulfill({status:asset.status,headers:Object.fromEntries(asset.headers),body:Buffer.from(await asset.arrayBuffer())});
   if(req.url()===base+'/api/bootstrap')return outage?
    route.fulfill({status:503,json:{error:'WORKSPACE_DAILY_LIMIT',resetAt:Date.now()+3600000}}):
    route.fulfill({json:{profile:null,csrfToken:'fixture',googleEnabled:true,resumeGoogle:remembered}});
   if(req.url()===base+'/api/auth/google/start'){
    starts.push(req.postDataJSON());
    return route.fulfill({json:{url:'https://accounts.google.com/o/oauth2/v2/auth?prompt=none'}});
   }
   errors.push('Unrecognized route '+url.pathname);return route.abort();
  });
  await page.goto(base+'#view=books');
  await page.locator('#retry-workspace').waitFor({state:'visible'});
  assert.match(await page.locator('#signin-copy').innerText(),/daily database limit/);
  assert.equal(await page.locator('#passkey-options').isVisible(),false);
  assert.equal(await page.locator('#google-signin-button').isVisible(),false);
  assert.equal(await page.locator('#app').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  assert.equal(starts.length,0);
  outage=false;await page.locator('#retry-workspace').click();
  await page.waitForURL('https://accounts.google.com/**');
  assert.deepEqual(starts,[{returnFragment:'#view=books',automatic:true}]);
  await page.goto(base+'#google-interactive');
  await page.locator('#google-signin-button').waitFor({state:'visible'});
  assert.equal(starts.length,1,'No automatic redirect loop after Google requires interaction');
  remembered=false;await page.goto(base);
  await page.locator('#google-signin-button').waitFor({state:'visible'});
  assert.equal(starts.length,1);
  assert.deepEqual(errors,[]);await context.close();
 }
 for(const width of [1440,390,320]){
  const context=await browser.newContext({viewport:{width,height:950}}),errors=[],requests=[];let signedIn=true;
  await context.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());requests.push(url.pathname);if(url.origin!=='https://starsoccer.ca'){errors.push('External request');return route.abort();}
   const asset=serveCoachAssets(new Request(req.url()));if(asset)return route.fulfill({status:asset.status,headers:Object.fromEntries(asset.headers),body:Buffer.from(await asset.arrayBuffer())});
   let value;if(url.pathname==='/coachdesk/api/bootstrap')value={profile:signedIn?{email:'preview@example.test',name:'Preview Coach',role:'coach',sessionVersion:1}:null,csrfToken:'preview',googleEnabled:true};
   else if(url.pathname==='/coachdesk/api/desk')value={profile:{email:'preview@example.test',name:'Preview Coach',role:'coach',sessionVersion:1},sessions:[],notes:[],tasks:[],observedAt:'2026-10-30T18:00:00Z'};
   else if(url.pathname==='/coachdesk/api/drills/list')value={drills:[]};else if(url.pathname==='/coachdesk/api/resources/list')value={resources:[]};else if(url.pathname==='/coachdesk/api/logout'){signedIn=false;value={signedOut:true};}
   else{errors.push('Unexpected request '+url.pathname);return route.abort();}return route.fulfill({status:200,json:value});
  });
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));await page.goto('https://starsoccer.ca/coachdesk');await page.locator('#app').waitFor({state:'visible'});
  const account=await page.locator('#open-profile').boundingBox(),logout=await page.locator('#logout').boundingBox();
  assert(account.x+account.width<=logout.x && account.height>=44,'Separate profile and sign-out tap targets at '+width);
  if(width<700)await page.locator('.desk-nav-more').click();
  await page.locator('#navigation [data-tab="profiles"]').click();
  await page.locator('#profiles-list').getByText('No named players on your accessible rosters yet.',{exact:true}).waitFor();
  assert.equal(await page.locator('#profiles-count').getAttribute('data-loading'),'false');
  if(width<700)await page.locator('.desk-nav-more').click(); await page.locator('#navigation [data-tab="library"]').click();await page.getByRole('tab',{name:'Inspiration',exact:true}).click();await page.getByText('Start with a useful video, article or coaching document. Save a link above.',{exact:true}).waitFor();
  await page.getByRole('tab',{name:'Guides & kit'}).click();assert.equal(await page.getByRole('button',{name:'Copy outline',exact:true}).count(),3);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await page.locator('#logout').click();await page.locator('#login').waitFor({state:'visible'});assert.equal(await page.locator('#google-signin-button').isVisible(),true);assert.equal(new URL(page.url()).pathname,'/coachdesk');
  assert.equal(requests.filter(path=>/desk\.[a-f0-9]+\.js$/.test(path)).length,1);assert.equal(requests.filter(path=>/desk\.[a-f0-9]+\.css$/.test(path)).length,1);assert(!requests.some(path=>path.startsWith('/workspace')));assert.deepEqual(errors,[]);
  await page.screenshot({path:'outputs/coachdesk-main-signin-'+width+'.png',fullPage:true});await context.close();
 }
 console.log('Shipped Coach Desk bundles passed desktop/mobile, new-path assets/API, resources, profiles and sign-out checks with mock data.');
}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1});
