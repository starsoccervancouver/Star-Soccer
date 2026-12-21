/* Phone navigation and upcoming groups, with fictional records and every request intercepted. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
const origin='https://coach-mobile.example.test',now='2026-10-30T18:00:00Z',rid=n=>'rec'+String(n).padStart(14,'0');
const profile={email:'mobile@example.test',name:'Fixture Coach',role:'owner'};
const row=(n,date,extra={})=>({id:rid(n),programId:rid(100),label:'Weekly training',date,time:'4:00–5:00 PM',location:'Fictional West Field',status:'Scheduled',capacity:20,capacityUsed:0,expected:0,players:[],counts:{},issues:[],...extra});
const sessions=[row(1,'2026-11-03'),row(2,'2026-10-30'),row(3,'2026-10-29',{status:'Completed'}),row(4,'2026-12-21',{label:'Christmas camp',time:'9:00 AM–12:00 PM'}),row(5,'2026-12-22',{label:'Christmas camp',time:'12:30–3:30 PM'}),row(6,'2026-12-28',{label:'Boxing camp'}),row(7,'2027-01-01',{label:'Boxing camp'})];
const balances=['Alex Chen','Blair Patel','Cameron Lee','Devin Santos','Evan Wilson','Francis Li','Gia Park','Harper Kim'].map((familyName,n)=>({
 familyName,familyId:rid(200+n),playerId:rid(300+n),playerName:'Player '+n,bookingId:rid(400+n),sessionId:rid(3),
 scope:'session',sessionLabel:'Weekly training',date:'2026-10-29',attendanceStatus:'Present',status:'due',
 amountCharged:25+n,amountPaid:0,amountDue:25+n,amountOutstanding:25+n}));
const assets={};for(const [url,file,type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:'',type:'text/javascript'};require('./coach-fixture-fonts.cjs')(assets);
(async()=>{const browser=await chromium.launch();try{
 const page=await browser.newPage(),errors=[],requests=[];page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(now=>{const Base=Date;window.Date=class extends Base{constructor(...a){super(...(a.length?a:[now]));}static now(){return Base.parse(now);}};},now);
 await page.route('**/*',async route=>{const url=new URL(route.request().url()),p=url.pathname;if(url.origin!==origin){errors.push('External request: '+url);return route.abort();}if(assets[p])return route.fulfill({contentType:assets[p].type,body:assets[p].body});requests.push(p);let value;
  if(p.endsWith('/bootstrap'))value={profile,csrfToken:'fixture',googleEnabled:true};else if(p.endsWith('/desk'))value={profile,sessions,booksAvailable:true,notes:[],tasks:[],observedAt:now};else if(p.endsWith('/session-books'))value={rows:balances,checkedAt:Date.parse(now)};else if(p.endsWith('/session'))value={plan:{version:0,content:{}}};else if(p.endsWith('/diagrams/list'))value={diagrams:[]};else if(p.endsWith('/drills/list'))value={drills:[]};else{errors.push('Unexpected request: '+p);return route.abort();}return route.fulfill({contentType:'application/json',body:JSON.stringify(value)});});
 for(const width of [390,320]){
  const height=width===320?640:844;
  await page.setViewportSize({width,height});await page.goto(origin+'/workspace');const home=page.locator('#coaching-hub'),cue=page.locator('[data-view-action="continue-group"]');await cue.waitFor();await page.evaluate(()=>document.fonts.ready);
  const links=page.locator('#home-unpaid-list a');
  await links.last().waitFor();
  assert.equal(await links.count(),balances.length);
  assert.equal(await cue.count(),1);
  assert.match(await cue.innerText(),/4:00.*Fictional West Field/);
  const nextBox=await cue.boundingBox(),first=await links.first().boundingBox(),last=await links.last().boundingBox();
  assert(nextBox.y+nextBox.height<=first.y && last.y+last.height<=height,'Next session and eight balances fit without scrolling at '+width);
  assert.equal(await page.evaluate(()=>scrollY),0);
  assert(await links.evaluateAll(items=>items.every(a=>a.getBoundingClientRect().height>=44&&a.querySelector('strong').innerText.includes('$'))));
  await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.animationName==='fd-arrive').map(a=>a.finished)));
  if(process.env.COACH_MOBILE_SCREENSHOT_DIR){fs.mkdirSync(process.env.COACH_MOBILE_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.COACH_MOBILE_SCREENSHOT_DIR,'first-'+width+'.png')});}
  assert.equal(await cue.getAttribute('data-next-session-id'),rid(2),'Friday is next before Tuesday');
  assert.match(await home.locator(':scope > .coaching-agenda .coaching-agenda-row').first().innerText(),/Friday/);
  assert.equal(await home.locator(':scope > .coaching-agenda .coaching-agenda-row').count(),3,'Archived Thursday remains reachable');
  assert.equal(await home.locator('.coach-camps-section .coaching-agenda-row').count(),2,'Camps remain two grouped weeks');
  assert(await cue.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),'Continue next group is entirely above the fold at '+width);
  assert(await page.locator('#home-stats').evaluate(el=>el.getBoundingClientRect().height<100),'Summary stays compact at '+width);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal page overflow at '+width);
  assert(await page.locator('#navigation').evaluate(el=>el.scrollWidth<=el.clientWidth),'No hidden horizontal navigation at '+width);
  assert(await page.locator('#navigation [data-tab="plan"]').isVisible());assert(await page.locator('#navigation [data-tab="library"]').isHidden());
  await page.locator('.desk-nav-more').click();for(const tab of ['profiles','library','settings'])assert(await page.locator('#navigation [data-tab="'+tab+'"]').isVisible());
  await page.keyboard.press('Escape');assert(await page.locator('#navigation [data-tab="library"]').isHidden());
  const more=page.getByRole('button',{name:'More',exact:true});
  assert(await more.evaluate(el=>el===document.activeElement));
  await more.click();await page.locator('#navigation [data-tab="home"]').click();
  assert.equal(await more.getAttribute('aria-expanded'),'false','Choosing a main destination dismisses More');
  await page.locator('.desk-nav-more').click();await page.locator('#navigation [data-tab="settings"]').click();assert(await page.locator('#panel-settings').isVisible());assert.equal(await page.locator('.desk-nav-more').getAttribute('aria-expanded'),'false');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'page-title','Opening a More destination places keyboard focus in its content');
  await page.locator('#navigation [data-tab="home"]').click();await page.evaluate(()=>scrollTo(0,0));
  if(process.env.COACH_MOBILE_SCREENSHOT_DIR){fs.mkdirSync(process.env.COACH_MOBILE_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.COACH_MOBILE_SCREENSHOT_DIR,'overview-'+width+'.png'),fullPage:true});}
  await page.setViewportSize({width:1200,height:900});
  await page.evaluate(()=>scrollTo(0,0));
  const sessionBox=await cue.boundingBox(),balanceBox=await page.locator('#home-unpaid').boundingBox();
  assert(Math.abs(sessionBox.y-balanceBox.y)<2 && balanceBox.x+balanceBox.width<sessionBox.x,'Desktop places the next roster alongside balances');
  assert(sessionBox.y+sessionBox.height<=(await page.locator('#home-stats').boundingBox()).y);
  assert(await links.evaluateAll(items=>items.every(a=>a.getBoundingClientRect().bottom<=innerHeight)));
  if(process.env.COACH_MOBILE_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.COACH_MOBILE_SCREENSHOT_DIR,'desktop.png')});
  assert.equal(await cue.count(),1);
  await page.setViewportSize({width,height});
  await page.locator('#home-focus > .coach-next-group').waitFor();
  await cue.click();assert(await page.locator('body').evaluate(el=>el.classList.contains('planner-focus-mode')));assert.equal(await page.locator('#session').inputValue(),rid(2));
  assert.equal((await page.locator('.planner-focus-heading').innerText()).match(/Fictional West Field/g)?.length,1,'Venue appears once in session heading');
  assert(await page.locator('#planner-back').isVisible());assert(await page.locator('#planner-home').isVisible());await page.locator('#planner-back').click();assert(await page.locator('#planner-session-browser').isVisible());
 }
 await page.setViewportSize({width:1280,height:800});
 const top=page.locator('#home-focus'),next=top.locator('.coach-next-group');
 const firstLink=page.locator('#home-unpaid-list a').first();
 balances.splice(1);
 balances[0].familyName='Morgan and Taylor Long Family Name';
 await page.goto(origin+'/workspace?one=1'); await firstLink.waitFor();
 assert.equal(await page.locator('#home-unpaid-list a').count(),1);
 assert(await firstLink.evaluate(el=>el.scrollWidth<=el.clientWidth));
 await firstLink.click();await page.locator('#panel-books').waitFor();
 const savedSessions=sessions.splice(0);
 await page.goto(origin+'/workspace?noSession=1');await firstLink.waitFor();
 assert.equal(await next.count(),0);
 assert.equal((await top.boundingBox()).width,(await page.locator('#home-unpaid').boundingBox()).width);
 sessions.push(...savedSessions);
 balances.length=0;
 await page.goto(origin+'/workspace?empty=1');
 await page.locator('#home-focus > .coach-next-group').waitFor();
 assert(await page.locator('#home-unpaid').isHidden());
 assert.equal((await top.boundingBox()).width,(await next.boundingBox()).width);
 await next.click();
 assert.equal(await page.locator('#session').inputValue(),rid(2));
 assert.deepEqual(errors,[]);assert(requests.every(p=>/\/(bootstrap|desk|session-books|session|diagrams\/list|drills\/list)$/.test(p)),'Only fixture reads were requested');
 console.log('Mobile entry passed: 390/320 next roster and eight unpaid families above the fold, compact stats, More navigation, Friday ordering, archived groups, two camp weeks, full-screen Back/Home; no live traffic or business writes.');
}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
