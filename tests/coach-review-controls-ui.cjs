/* Fictional, intercepted transport. No live mailbox or ledger access. */
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const origin='https://attendance.starsoccer.ca',rid=n=>'rec'+String(n).padStart(14,'0');
const profile={email:'owner@example.test',role:'owner',name:'Fixture Owner',familyAccess:true};
const key='a'.repeat(64),issue={reviewKey:key,reason:'Parent email missing',player:'Fixture child'};
const otherIssue={...issue,reviewKey:'e'.repeat(64),reason:'Booking type missing'};
const sessions=[{id:rid(1),programId:rid(2),label:'Sunday training',date:'2026-12-06',time:'9:00 AM–10:30 AM',location:'Fixture Field',status:'Scheduled',capacity:20,capacityUsed:0,expected:0,players:[],counts:{},issues:[issue]}];
const player={playerId:rid(10),attendanceId:rid(20),name:issue.player,actualAttendance:'Not marked',kind:'dropin'};
sessions[0].players=[player];
sessions.push({...sessions[0],id:rid(3),date:'2026-12-13',players:[{...player,attendanceId:rid(21)}]},
 {...sessions[0],id:rid(4),date:'2026-11-22',players:[{...player,name:'Missed training',actualAttendance:'Absent'}],issues:[{...issue,player:'Missed training',reviewKey:'b'.repeat(64)}]},
 {...sessions[0],id:rid(5),date:'2026-11-15',players:[{...player,name:'Unconfirmed visit'}],issues:[{...issue,player:'Unconfirmed visit',reviewKey:'c'.repeat(64)}]},
 {...sessions[0],id:rid(6),status:'Cancelled',issues:[{...issue,player:'Cancelled training',reviewKey:'d'.repeat(64)}]});
sessions[1].issues=[{...issue,reviewKey:'f'.repeat(64)},otherIssue];
const assets={};
for(const [url,file,type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:'',type:'text/javascript'};require('./coach-fixture-fonts.cjs')(assets);
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],writes=[];
  let snoozes=['b'.repeat(64),'0'.repeat(64)];
  await page.clock.setFixedTime(new Date('2026-11-29T19:00:00Z'));
  page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(10000);
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),path=url.pathname;
   if(url.origin!==origin)throw Error('External request');
   if(assets[path])return route.fulfill({contentType:assets[path].type,body:assets[path].body});
   const payload=request.postData()?request.postDataJSON():{};
   let value={};
   if(path.endsWith('/bootstrap'))value={profile,csrfToken:'fixture'};
   else if(path.endsWith('/desk')||path.endsWith('/refresh'))value={profile,sessions,reviewSnoozes:snoozes,notes:[],tasks:[],attentionAvailable:true,observedAt:'2026-11-28T18:00:00Z'};
   else if(path.endsWith('/roster-review/snooze')){
    writes.push(payload);snoozes=payload.snoozed?[...new Set([...snoozes,...payload.keys])]:snoozes.filter(k=>!payload.keys.includes(k));value={reviewSnoozes:snoozes};
   }else if(path.includes('/needs-attention/')){
    value={items:!payload.history&&path.endsWith('/inquiries')?[{key:'ad',messageId:'abc',title:'Holiday advertising',status:'Advertising pitch',category:'advertising',completed:false}]:[],resolved:[],next:null};
   }else if(!['/session','/diagrams/list','/drills/list'].some(end=>path.endsWith(end)))throw Error('Unexpected request '+path);
   await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
  });
  await page.goto(origin+'/workspace#view=reports&section=roster');
  await page.locator('#report-roster-panel').waitFor({state:'visible'});
  const toggle=page.locator('#roster-show-snoozed'),track=page.locator('.snooze-switch');
  const countedToggle=n=>page.getByRole('checkbox',{name:'Show snoozed ('+n+')',exact:true});
  assert(await toggle.isHidden());
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),1);
  assert.doesNotMatch(await page.locator('#roster-review-list').innerText(),/Missed training|Unconfirmed visit|Cancelled training/);
  await page.locator('.roster-issue').filter({hasText:otherIssue.reason}).getByRole('button',{name:'Snooze',exact:true}).click();
  await countedToggle(1).waitFor();
  assert.equal(await toggle.isChecked(),false);
  const off=await track.evaluate(el=>getComputedStyle(el).backgroundColor);
  assert((await toggle.boundingBox()).height>=44 && (await track.boundingBox()).height<=24);
  await page.getByRole('button',{name:'Snooze all shown',exact:true}).click();
  await countedToggle(2).waitFor();
  await page.getByText('Snoozed until you restore these items.',{exact:true}).waitFor();
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),0);
  await page.reload();await page.locator('#report-roster-panel').waitFor({state:'visible'});
  await countedToggle(2).waitFor();
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),0);
  await toggle.focus();await page.keyboard.press('Space');assert(await toggle.isChecked());
  assert.notEqual(await track.evaluate(el=>getComputedStyle(el).backgroundColor),off);
  await page.locator('.roster-issue').filter({hasText:otherIssue.reason}).getByRole('button',{name:'Restore to review',exact:true}).click();
  await countedToggle(1).waitFor();
  assert(await toggle.isChecked());
  await page.getByRole('button',{name:'Restore to review',exact:true}).click();
  await toggle.waitFor({state:'hidden'});
  await page.getByText('Restored to review.',{exact:true}).waitFor();
  assert.equal(await toggle.isChecked(),false);
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),1);
  await page.getByRole('button',{name:'Inbox',exact:true}).click();
  await page.getByRole('button',{name:/^Advertising/}).waitFor();
  assert.equal(await page.getByText('Holiday advertising',{exact:true}).count(),0);
  await page.getByRole('button',{name:/^Advertising/}).click();
  assert.equal(await page.getByText('Holiday advertising',{exact:true}).count(),1);
  assert.equal(await page.getByRole('button',{name:/^Registrations/}).count(),0);
  assert.equal(await page.getByRole('button',{name:/^Advertising/}).evaluate(el=>el===document.activeElement),true);
  const reportSearch=page.locator('#report-search');
  await reportSearch.fill('No matching subject');
  await page.getByRole('button',{name:'Clear search',exact:true}).click();
  assert(await reportSearch.evaluate(el=>el===document.activeElement));
  assert.equal(await page.getByText('Holiday advertising',{exact:true}).count(),1,'Clearing the query keeps the chosen report category');
  for(const width of [320,390,1365]){
   await page.setViewportSize({width,height:900});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const tabs=await page.locator('.report-views button:visible').evaluateAll(items=>items.map(item=>item.offsetTop));
   assert.equal(new Set(tabs).size,1,'Report destinations fit on one row');
   if(width<680)assert((await page.getByRole('button',{name:/^Advertising/}).boundingBox()).height>=44);
  }
  const groupedKeys=[key,'f'.repeat(64)].sort();
  assert.deepEqual(writes.map(write=>({...write,keys:[...write.keys].sort()})),[
   {keys:[otherIssue.reviewKey],snoozed:true},{keys:groupedKeys,snoozed:true},
   {keys:[otherIssue.reviewKey],snoozed:false},{keys:groupedKeys,snoozed:false}]);
  assert.deepEqual(errors,[]);
  console.log('Passed hidden empty switch, grouped snooze counts, reload persistence, restore and advertising separation.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
