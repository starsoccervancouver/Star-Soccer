// Fictional browser walkthrough. Only the in-memory ledger query reaches SQLite.
// Production controller, native writes and isolation have separate integration tests.
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const {fixture,rec,day}=require('./daily-ledger-fixture.cjs');
const assets={},now=day+'T16:00:00Z';
for(const [url,file,type] of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])
 assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:'',type:'text/javascript'};
require('./coach-fixture-fonts.cjs')(assets);
(async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot,ledgerQuery}=await import('../private-attendance/native-ledger.mjs');
 const browser=await chromium.launch();
 const output=process.env.DAILY_REVIEW_OUTPUT;
 if(output)fs.mkdirSync(output,{recursive:true});
 try{
  for(const [role,width,club] of [['owner',360,'Pine'],['coach',320,'Lake'],['owner',1280,'Lake']]){
   const db=openStore();importSnapshot(db,fixture(club));
   const owner=role==='owner',origin='https://desk.'+club.toLowerCase()+'.test';
   const profile={role,email:role+'@fictional.test',name:club+' '+role,familyAccess:owner};
   const player={playerId:rec(3),attendanceId:rec(80),name:club+' Robin',status:'Attending',kind:'dropin',actualAttendance:'Not marked'};
   const session=(n,label,date,time,status='Planned')=>({id:rec(n),label,programId:rec(n+100),date,time,status,location:'Practice field',capacity:15,expected:1,capacityUsed:1,counts:{yes:1,no:0,awaiting:0,confirmed:0},players:[{...player,attendanceId:rec(80+n)}],issues:[]});
   const dates=[session(10,'Tuesday camp',day,'10:00 AM–11:00 AM'),session(11,'Tuesday camp',day,'9:00 AM–10:00 AM'),
    session(12,'Private lesson','2026-12-26','4:00 PM'),session(13,'Cancelled date','2026-12-27','4:30 PM','Cancelled'),
    session(14,'Out of range','2026-12-29','3:30 PM'),session(15,'Older group','2026-12-18','4:30 PM','Completed')];
   dates.at(-1).players[0].actualAttendance='Present';
   const errors=[],writes=[],requests=[];
   const page=await browser.newPage({viewport:{width,height:812},hasTouch:width<500});
   page.setDefaultTimeout(5500);page.on('pageerror',e=>errors.push(e.message));
   await page.clock.setFixedTime(new Date(now));
   let email='',failCheck=false,searchError=false,holdSearch;
   const gate=new Promise(r=>{holdSearch=r;});
   const family={id:rec(1),name:club+' Family',guardian:club+' Guardian',players:[player.name],phone:''};
   const receipt={id:rec(5),familyId:rec(1),accountName:family.name,date:day,amount:30,method:'Cash',unapplied:30,allocations:[]};
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==origin){errors.push('unexpected origin');return route.abort();}
    if(path.endsWith('/club-config.js'))return route.fulfill({contentType:'text/javascript',body:'window.CoachClub='+JSON.stringify({name:club+' Academy',siteUrl:origin,timeZone:'America/Vancouver',trainingDays:[0,3,4,5]})});
    if(assets[path])return route.fulfill({contentType:assets[path].type,body:assets[path].body});
    const input=req.postData()?req.postDataJSON():{},op=path.split('/api/')[1];
    requests.push(op);
    const fail=(status=503)=>route.fulfill({status,json:{error:'UNAVAILABLE',message:'Temporary test error'}});
    let json={};
    if(op==='bootstrap')json={profile,csrfToken:'daily-test'};
    else if(op==='desk'){
     if(failCheck&&req.headers()['x-coach-roster']==='refresh'){
      failCheck=false;
      if(club==='Lake')return route.fulfill({json:{profile,sessions:dates,rosterLastChecked:true}});
      return fail();
     }
     dates[0].issues=owner?[{reviewKey:'a'.repeat(64),reason:email?'Parent email verification not recorded':'Parent email missing',
      explanation:'Calendar RSVP is separate.',player:player.name,playerId:player.playerId,
      action:{table:'families',id:rec(1),field:'email',label:'Review family contact'}}]:[];
     json={profile,sessions:dates,notes:[],tasks:[],observedAt:now,attendanceWritesEnabled:true,booksAvailable:owner,paymentRecordingAvailable:owner,
      nativeLedgerAvailable:owner,nativeLedgerLive:owner,attentionAvailable:owner,automationHistoryAvailable:owner,familyFollowupsAvailable:owner};
    }else if(op==='session')json={plan:{version:0,content:{}}};
    else if(op==='attendance'){
     writes.push(op);assert.equal(input.sessionId,rec(11));assert.equal(input.attendanceId,rec(91));
     dates[1].players[0].actualAttendance=input.status;json={saved:true,status:input.status};
    }else if(['diagrams/list','drills/list','registered-players'].includes(op))json={players:[],drills:[],diagrams:[]};
    else if(!owner){errors.push('Restricted user requested '+op);return fail(403);}
    else if(op==='family-followups')json={state:'ready',checkedAt:now,eligibleBookings:1,items:[{bookingId:rec(4),label:'Check for a reply',context:player.name+' · Winter camp',sentAt:now,reason:'First visit · no reply or payment found 24 hours after confirmation.'}]};
    else if(op==='family')json={family:{...family,email},historyDeferred:true};
    else if(op==='family-contact'){
     assert.equal(input.familyId,rec(1));assert.equal(input.expected.email,'');assert.equal(input.contact.name,family.guardian);
     email=input.contact.email;failCheck=true;writes.push(op);
     if(club==='Lake')return route.abort(); // The save committed but the reply was lost.
     json={changed:true};
    }else if(op==='session-books')json={rows:[],receipts:[receipt],checkedAt:Date.parse(now)};
    else if(op==='automation-history'){assert.equal(input.id,receipt.id);json={total:0,results:[]};}
    else if(op?.startsWith('needs-attention/')){
     json={items:!input.history&&op.endsWith('/other')?[{key:'one',title:'Training deposit',messageId:'a'.repeat(16),date:day,context:family.name,status:'Payment needs allocation',paymentId:receipt.id,familyId:family.id}]:[],resolved:[],next:null};
    }else if(op==='v1/ledger/query'){
     if(searchError&&input.search){await gate;searchError=false;return fail();}
     json={...ledgerQuery(db,profile,input,day),live:true};
    }else{errors.push('Unexpected '+op);return fail();}
    await route.fulfill({json});
   });
   async function fit(name){
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow '+width);
    if(output)await page.screenshot({path:output+'/'+club+'-'+role+'-'+name+'.png'});
   }
   const loc=s=>page.locator(s);
   try{
    await page.goto(origin+'/workspace');
    const tile=loc('[data-home-scope="week"]');
    await tile.focus();await page.keyboard.press('Enter');
    const weekly=loc('#home-drilldown [data-session]');
    assert.equal(await tile.locator('strong').textContent(),'3');
    assert.deepEqual(await weekly.evaluateAll(els=>els.map(e=>e.dataset.session)),[rec(11),rec(10),rec(12)]);
    await fit('week');
    if(!owner){
     await weekly.first().tap();
     await loc('#roster').getByRole('button',{name:'Present',exact:true}).click();
     await loc('.attendance-status').filter({hasText:/^Present$/}).waitFor();
     await fit('saved');
     await page.reload();await loc('.attendance-status').filter({hasText:/^Present$/}).waitFor();
     assert(await loc('#nav-ledger').isHidden());assert(await loc('#nav-books').isHidden());
     assert.deepEqual(writes,['attendance']);
     assert.deepEqual(errors,[]);continue;
    }
    await tile.click();
    await page.getByRole('button',{name:/Review roster details/}).click();
    const edit=loc('#roster-review-list .queue-link');
    await edit.focus();await page.keyboard.press('Enter');
    const address=loc('.family-contact-editor input[type=email]');
    await page.waitForFunction(()=>document.activeElement?.type==='email');
    assert.equal(locationHash(page),'#view=families&family='+family.id+'&field=email');
    await address.fill('guardian@'+club.toLowerCase()+'.test');
    await fit('contact');
    await page.getByRole('button',{name:'Save contact'}).click();
    if(club==='Lake')await page.getByRole('button',{name:'Reload contact'}).click();
    const retry=page.getByRole('button',{name:'Retry roster check'});
    await retry.waitFor();await fit('retry');await retry.click();
    await loc('#review-update').filter({hasText:/Roster reviews updated/}).waitFor();
    await page.goBack();
    await loc('#roster-review-list').getByText('Parent email verification not recorded',{exact:true}).waitFor();
    assert.equal(await loc('#roster-review-type').inputValue(),'details');
    assert.equal(await loc('#roster-review-list').getByText('Parent email missing').count(),0);
    await fit('review');
    await loc('#roster-review-type').selectOption('registrations');
    await loc('#family-followup-items .queue-link').click();
    await loc('#ledger-output h3').filter({hasText:'Bookings 4'}).waitFor();
    await loc('#queue-return').click();await loc('#family-followup-items .queue-link').waitFor();
    assert.equal(await loc('#roster-review-type').inputValue(),'registrations');
    await loc('#report-open').click();
    await loc('#report-search').fill(club+' Family');
    await loc('#attention-groups .queue-link').click();
    await loc('.statement-receipt .record-history summary').click();
    await page.getByText('No activity linked to this record.').waitFor();
    await fit('receipt');
    await loc('#queue-return').click();await loc('#attention-groups .queue-link').waitFor();
    assert.equal(await loc('#report-search').inputValue(),club+' Family');
    await page.evaluate(()=>{location.hash='view=ledger';});
    await loc('#ledger-kind').selectOption('Payments');
    await loc('#ledger-search').fill(club+' Cote');searchError=true;
    await loc('#ledger-search').press('Enter');await loc('#ledger-output[aria-busy=true]').waitFor();
    holdSearch();await loc('#ledger-output').getByText('Try again').click();
    await loc('#ledger-output').getByText(/Payments 5/).waitFor();
    assert.equal(await loc('#ledger-output button').filter({hasText:/Payments [57]/}).count(),2);
    await loc('#ledger-search').fill('No such player');await loc('#ledger-search').press('Enter');
    await loc('#ledger-output').getByText('No matching records.').waitFor();await fit('search');
    assert.deepEqual(writes,['family-contact']);assert.deepEqual(errors,[]);
   }catch(err){
    console.error(club,role,locationHash(page),requests.slice(-6),errors);throw err;
   }finally{await page.close();db.close();}
  }
  console.log('Passed 320/360/1280px weekly scope, coach attendance, contact save and refresh retry, report links, receipt, search and browser Back.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
function locationHash(page){return new URL(page.url()).hash;}
