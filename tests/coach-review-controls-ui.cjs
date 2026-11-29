/* Fictional, intercepted transport. No live mailbox or ledger access. */
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const origin='https://attendance.starsoccer.ca',rid=n=>'rec'+String(n).padStart(14,'0');
const profile={email:'owner@example.test',role:'owner',name:'Fixture Owner',familyAccess:true};
const key='a'.repeat(64),issue={reviewKey:key,reason:'Parent email missing',player:'Fixture child'};
const sessions=[{id:rid(1),programId:rid(2),label:'Sunday training',date:'2026-12-06',time:'9:00 AM–10:30 AM',location:'Fixture Field',status:'Scheduled',capacity:20,capacityUsed:0,expected:0,players:[],counts:{},issues:[issue]}];
const assets={};
for(const [url,file,type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:'',type:'text/javascript'};require('./coach-fixture-fonts.cjs')(assets);
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],writes=[];
  let snoozes=[];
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
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),1);
  await page.getByRole('button',{name:'Snooze displayed items',exact:true}).click();
  await page.getByText('Snoozed until you restore these items.',{exact:true}).waitFor();
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),0);
  await page.reload();await page.locator('#report-roster-panel').waitFor({state:'visible'});
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),0);
  await page.getByLabel('Show snoozed',{exact:true}).check();
  await page.getByRole('button',{name:'Restore to review',exact:true}).click();
  await page.getByText('Restored to review.',{exact:true}).waitFor();
  await page.getByLabel('Show snoozed',{exact:true}).uncheck();
  assert.equal(await page.getByText('Parent email missing',{exact:true}).count(),1);
  await page.getByRole('button',{name:'Inbox',exact:true}).click();
  await page.getByRole('button',{name:/^Advertising/}).waitFor();
  assert.equal(await page.getByText('Holiday advertising',{exact:true}).count(),0);
  await page.getByRole('button',{name:/^Advertising/}).click();
  assert.equal(await page.getByText('Holiday advertising',{exact:true}).count(),1);
  for(const width of [390,1365]){
   await page.setViewportSize({width,height:900});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  assert.deepEqual(writes,[{keys:[key],snoozed:true},{keys:[key],snoozed:false}]);
  assert.deepEqual(errors,[]);
  console.log('Passed mobile snooze, reload persistence, restore and advertising separation.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
