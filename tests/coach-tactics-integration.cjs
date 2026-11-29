/* Real Coach Desk + tactics bridge against isolated fictional network responses. */
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const origin='https://attendance.starsoccer.ca',now='2026-10-29T18:00:00Z',rid=n=>'rec'+String(n).padStart(14,'0');
const profile={email:'fixture-tactics@example.test',name:'Fictional Tactics Coach',role:'owner'};
const {openSession}=require('./coach-fixture-navigation.cjs');
const sessions=[1,2].map(n=>({id:rid(n),programId:rid(900),date:n===1?'2026-10-29':'2026-11-05',time:'4:00–5:00 PM',location:'Fictional tactics field',status:'Planned',capacity:20,capacityUsed:1,expected:1,counts:{yes:0,no:0,confirmed:0,awaiting:1},issues:[],players:[{playerId:rid(100+n),attendanceId:rid(200+n),name:'Fictional Tactics Player '+n,kind:'dropin',status:'Not yet asked',actualAttendance:'Not marked',issues:[]}]}));
const board=()=>({schemaVersion:1,pitch:'full',items:[{id:'home_1',kind:'home',label:'1'}],frames:[{id:'phase_1',title:'Start',duration:3,positions:[{id:'home_1',x:30,y:50}]}]});
const saved=(sessionId=rid(1))=>({id:'diagram_'+'a'.repeat(27),session_id:sessionId,title:'Fictional saved setup',content:board(),created_by:profile.email,updated_by:profile.email,created_at:now,updated_at:now,version:1});
const assets={};
for(const [url,file,type]of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml']])assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
assets['/workspace/assets/passkeys.js']={body:fs.readFileSync('node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js','utf8'),type:'text/javascript'};
require('./coach-fixture-fonts.cjs')(assets);

(async()=>{
 const {validateDiagram}=await import('../private-attendance/tactics-validation.mjs');
 const browser=await chromium.launch();let checks=0;
 try{
  async function fixture(){
   const context=await browser.newContext({hasTouch:true}),requests=[],errors=[],pending=[];
   const state={listMode:'success',saveMode:'success',diagrams:[saved()],profile};
   await context.addInitScript(({now})=>{const BaseDate=Date,at=BaseDate.parse(now);window.Date=class extends BaseDate{constructor(...args){super(...(args.length?args:[at]));}static now(){return at;}};window.fixtureConfirmAnswers=[];window.fixtureConfirmPrompts=[];window.confirm=text=>{fixtureConfirmPrompts.push(text);return fixtureConfirmAnswers.shift()===true;};},{now});
   await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    if(url.origin!==origin){errors.push('Unexpected outside network '+url.origin);return route.abort();}
    if(assets[path])return route.fulfill({status:200,contentType:assets[path].type,body:assets[path].body});
    const payload=request.postData()?request.postDataJSON():undefined;requests.push({path,payload,headers:request.headers(),method:request.method()});
    let value,status=200;
    if(path.endsWith('/bootstrap'))value={profile:state.profile,csrfToken:'fictional-tactics-csrf',googleEnabled:true};
    else if(path.endsWith('/desk'))value={profile:state.profile,sessions,notes:[],tasks:[],observedAt:now};
    else if(path.endsWith('/session'))value={plan:{session_id:payload.sessionId,version:0,content:{}}};
    else if(path.endsWith('/refresh'))value={profile:state.profile,sessions,observedAt:now};
    else if(path.endsWith('/logout')){state.profile=null;value={signedOut:true};}
    else if(path.endsWith('/diagrams/list')){
     let mode=state.listMode;if(mode==='delay')mode=await new Promise(resolve=>pending.push({path,payload,resolve}));
     if(mode==='unauthorized'){status=401;value={error:'SIGN_IN_REQUIRED',message:'Sign in again.'};}else value={diagrams:state.diagrams.filter(d=>d.session_id===payload.sessionId)};
    }else if(path.endsWith('/diagrams/save')){
     let mode=state.saveMode;if(mode==='delay')mode=await new Promise(resolve=>pending.push({path,payload,resolve}));
     if(mode==='fail'){status=503;value={error:'FICTIONAL_UNAVAILABLE',message:'Fictional save is unavailable. Your draft is retained.'};}
     else if(mode==='unauthorized'){status=401;value={error:'SIGN_IN_REQUIRED',message:'Sign in again.'};}
     else{const diagram={...saved(payload.sessionId),id:payload.id||'diagram_'+'b'.repeat(27),title:payload.title,content:validateDiagram(payload.content),version:payload.expectedVersion+1};state.diagrams=[diagram,...state.diagrams.filter(d=>d.id!==diagram.id)];value={diagram};}
    }else if(path.endsWith('/diagrams/archive')){state.diagrams=state.diagrams.filter(d=>d.id!==payload.id);value={saved:true};}
    else if(path.endsWith('/drills/list'))value={drills:state.drills||[]};
    else if(path.endsWith('/drills/save')){const drill={...payload,id:payload.id||'drill_fixture',version:payload.expectedVersion+1,author_email:profile.email,updated_by:profile.email,created_at:now,updated_at:now,request_id:payload.requestId};state.drills=[drill];value={drill};}
    else{errors.push('Unexpected fixture action '+request.method()+' '+path);status=500;value={error:'UNEXPECTED_FIXTURE'};}
    return route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
   });
   const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.stack||error.message));
   await page.goto(origin+'/workspace');await page.locator('#app').waitFor({state:'visible'});
   return {context,page,state,requests,errors,pending,answer:value=>page.evaluate(value=>fixtureConfirmAnswers.push(value),value),release:(path,mode='success')=>{const index=pending.findIndex(item=>item.path.endsWith(path));assert(index>=0,'Expected pending '+path);pending.splice(index,1)[0].resolve(mode);}};
  }

  const enterPlan=async f=>{await openSession(f.page,sessions,rid(1),'plan');await f.page.waitForFunction(()=>!document.getElementById('plan-focus').disabled);};
  const reveal=async(f,selector)=>{const ancestors=f.page.locator(selector).locator('xpath=ancestor::details[not(@open)]');while(await ancestors.count())await ancestors.first().locator('xpath=./summary').click();};
  const openBoard=async f=>{await f.page.locator('#planner-open-tools').click();await f.page.waitForFunction(()=>!document.getElementById('tactics-title').disabled);};
  const chooseDate=async(f,id)=>{if(!await f.page.locator('#planner-dates-pane').isVisible())await f.page.locator('#planner-focus-date').click();await f.page.locator('[data-session-date-id="'+id+'"]').click();};
  const count=(f,suffix)=>f.requests.filter(r=>r.path.endsWith(suffix)).length;
  const beginBridgeList=async f=>{
   const waiting=f.page.waitForRequest(request=>new URL(request.url()).pathname.endsWith('/diagrams/list'));
   await f.page.evaluate(()=>{window.fixtureBridgeResult=null;new Promise((resolve,reject)=>window.dispatchEvent(new CustomEvent('coach:tactics-request',{detail:{operation:'list',payload:{sessionId:document.getElementById('session').value},resolve,reject}}))).then(value=>window.fixtureBridgeResult={ok:true,value},error=>window.fixtureBridgeResult={ok:false,message:error.message});});
   await waiting;
  };

  const f=await fixture();
  assert.equal(count(f,'/diagrams/list'),0,'Overview does not fetch diagrams');
  await enterPlan(f);assert.equal(count(f,'/diagrams/list'),0,'Collapsed board remains lazy');
  await openBoard(f);assert.equal(count(f,'/diagrams/list'),1);
  assert.deepEqual(f.requests.find(r=>r.path.endsWith('/diagrams/list')).payload,{sessionId:rid(1)});
  await f.page.locator('#tactics-library').selectOption(saved().id);
  assert.equal(await f.page.locator('#tactics-title').inputValue(),'Fictional saved setup');
  assert.equal(await f.page.evaluate(()=>CoachTactics.isDirty()),false);
  await f.page.setViewportSize({width:1440,height:1000});
  await f.page.locator('#tactics-mode-record').click();
  assert.match(await f.page.locator('#tactics-phases-toggle').textContent(),/Phase 2 \/ 2/,'Session Movement prepares a phase to record');
  await f.page.locator('#tactics-item').selectOption('home_1');
  await reveal(f,'#tactics-body-direction');await f.page.locator('#tactics-body-direction').check();await f.page.locator('#tactics-cover-shadow').check();
  await f.page.locator('#tactics-pitch-board').press('ArrowRight');
  assert.equal(await f.page.locator('[data-tactics-path="home_1"]').count(),1,'Session player movement is visible');
  await f.page.locator('#tactics-label').fill('WideName12345');
  await f.page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();
  const spot=await f.page.locator('#tactics-pitch-board').evaluate(n=>{const p=n.createSVGPoint();p.x=40;p.y=624;const s=p.matrixTransform(n.getScreenCTM());return {x:s.x,y:s.y};});
  await f.page.mouse.click(spot.x,spot.y);
  await f.page.locator('#tactics-add-ball').click();
  await f.page.locator('#tactics-label').fill('AttachedBall');
  await reveal(f,'#tactics-ball-carrier'); await f.page.locator('#tactics-ball-carrier').selectOption('home_1');
  await reveal(f,'#tactics-frame-title');
  await f.page.locator('#tactics-frame-title').fill('A longer phase title that should wrap within its thumbnail without widening it');
  await f.page.locator('#tactics-phase-notes').fill('Receive, scan and turn.\nKeep the ball close before accelerating into space.');
  await f.page.locator('#tactics-title').click();
  assert.equal(await f.page.locator('#tactics-notes-menu').evaluate(n=>n.open),false,'Clicking away closes Phase notes');
  await reveal(f,'#tactics-phase-notes');
  assert.equal(await f.page.locator('#tactics-phase-notes').inputValue(),'Receive, scan and turn.\nKeep the ball close before accelerating into space.','Closing the dropdown retains phase notes');
  await f.page.locator('#tactics-phase-notes').press('Escape');
  assert.equal(await f.page.locator('#tactics-notes-menu').evaluate(n=>n.open),false,'Escape closes Phase notes');
  fs.mkdirSync('outputs',{recursive:true});
  await f.page.locator('.planner-drawer-content').evaluate(n=>n.scrollTop=0);
  await f.page.screenshot({path:'outputs/coach-builder-desktop.png'});
  await f.page.setViewportSize({width:390,height:844});
  await f.page.locator('#tactics-title').click();
  await f.page.locator('.planner-drawer-content').evaluate(n=>n.scrollTop=0);
  await f.page.screenshot({path:'outputs/coach-builder-mobile.png'});
  assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  for(const selector of ['#tactics-add-player','#tactics-add-ball','#tactics-mode-place','#tactics-mode-record','#tactics-save'])assert(await f.page.locator(selector).evaluate(n=>{const r=n.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;}),'Primary session tools are available in the first phone screen: '+selector);
  await f.page.locator('#tactics-pitch-board').scrollIntoViewIfNeeded();
  assert(await f.page.locator('#tactics-pitch-board').evaluate(n=>{const r=n.getBoundingClientRect();const v=n.viewBox.baseVal;return r.top>=0&&r.top<innerHeight&&r.left>=0&&r.right<=innerWidth&&Math.abs(r.width/r.height-v.width/v.height)<.02;}),'The full-width phone field remains reachable without distorting the pitch');
  assert(await f.page.locator('#tactics-pitch-board .tactics-hit').first().evaluate(n=>n.getBoundingClientRect().width>=43),'Piece touch target is at least 44px within rounding');
  for(const viewport of [{width:390,height:844},{width:320,height:700},{width:768,height:900},{width:1024,height:768},{width:1440,height:700},{width:844,height:390}]){
   await f.page.setViewportSize(viewport);
   await f.page.locator('#tactics-title').click();
   await f.page.locator('.planner-drawer-content').evaluate(n=>n.scrollTop=0);
   assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'No horizontal cutoff at '+viewport.width+'px');
   if(viewport.width<1000){
    assert(await f.page.evaluate(()=>document.querySelector('.tactics-main-toolbar').getBoundingClientRect().bottom<=document.getElementById('tactics-pitch-board').getBoundingClientRect().top),'Session mobile piece tools precede the pitch');
    await f.page.locator('#tactics-notes-menu > summary').click();
    await f.page.waitForFunction(()=>{const r=document.getElementById('tactics-phase-notes').getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth;});
    await f.page.locator('#tactics-phase-notes').scrollIntoViewIfNeeded();
    await f.page.locator('#tactics-phase-notes').focus();
    assert(await f.page.locator('#tactics-phase-notes').evaluate(n=>n===document.activeElement&&n.getBoundingClientRect().top>=0&&n.getBoundingClientRect().bottom<=innerHeight),'Session notes menu opens visible notes');
    await f.page.keyboard.press('Escape');
    await f.page.locator('#tactics-back-field').click();
    assert(await f.page.locator('#tactics-pitch-board').evaluate(n=>n===document.activeElement&&n.getBoundingClientRect().top>=0&&n.getBoundingClientRect().top<innerHeight),'Session Back restores field focus and scroll');
   }else{
    assert(await f.page.locator('.tactics-inspector').evaluate(n=>n.getBoundingClientRect().width<=340),'Session desktop rail stays compact');
    for(const pitch of ['full','half','blank']){
     await f.page.locator('#tactics-pitch').selectOption(pitch);
     await f.page.waitForTimeout(80);
     const fit=await f.page.locator('#tactics-pitch-board').evaluate(n=>({rect:n.closest('.tactics-canvas-wrap').getBoundingClientRect().toJSON(),phases:document.querySelector('.tactics-sequence-actions').getBoundingClientRect().toJSON(),max:n.parentElement.parentElement.style.getPropertyValue('--pitch-max-width'),scroll:n.closest('.planner-drawer-content').scrollTop}));
     // Desktop playback now sits beside the field, so no bottom toolbar gap is needed.
     assert(fit.rect.top>=0&&fit.rect.bottom<=viewport.height&&fit.rect.left>=0&&fit.rect.right<=viewport.width,'Entire '+pitch+' field and frame fit the desktop screen at '+viewport.width+'×'+viewport.height+': '+JSON.stringify(fit));
     assert(fit.phases.left>=fit.rect.right,'Desktop playback remains beside the '+pitch+' field');
     if(pitch==='blank')for(const [control,overlay]of [['#tactics-grid','[data-tactics-grid]'],['#tactics-lanes','[data-tactics-lanes]']]){
      await reveal(f,control);
      for(let toggle=0;toggle<2;toggle++){
       const enabled=await f.page.locator(control).getAttribute('aria-pressed')!=='true';await f.page.locator(control).click();
       assert.equal(await f.page.locator(control).getAttribute('aria-pressed'),String(enabled));
       assert.equal(await f.page.locator('#tactics-pitch-board '+overlay).count(),Number(enabled),'Session Training field toggles '+control);
      }
     }
    }
    await f.page.locator('#tactics-pitch').selectOption('full');
   }
   if(viewport.width<=390){
    for(const selector of ['#tactics-add-player','#tactics-add-ball','#tactics-add-cone','#tactics-add-goal','.tactics-shapes > summary','#tactics-view-menu > summary']){
     const control=f.page.locator(selector);await control.scrollIntoViewIfNeeded();
     assert(await control.isVisible()&&await control.isEnabled(),'Session builder control is available: '+selector);
     assert(await control.evaluate(n=>{const r=n.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;}),'Session builder control is reachable: '+selector);
    }
    await reveal(f,'#tactics-add-zone');await reveal(f,'#tactics-paths');
    for(const selector of ['#tactics-add-zone','#tactics-camera','#tactics-grid','#tactics-lanes','#tactics-paths'])assert(await f.page.locator(selector).isVisible(),'Expanded menu exposes '+selector);
    assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Expanded menus fit '+viewport.width+'px');
   }
   const geometry=await f.page.evaluate(()=>{const board=document.getElementById('tactics-pitch-board').getBoundingClientRect();return {width:board.width,labels:[...document.querySelectorAll('#tactics-pitch-board text')].map(n=>{const r=n.getBoundingClientRect();return r.left>=board.left-1&&r.right<=board.right+1&&r.top>=board.top-1&&r.bottom<=board.bottom+1;}),phases:[...document.querySelectorAll('.tactics-frame-list button')].map(n=>n.getBoundingClientRect().width),sticky:getComputedStyle(document.querySelector('.tactics-workbar')).position};});
   assert(geometry.width>200,'Field remains usable at '+viewport.width+'px');
   if(viewport.width<1000){
    const controls=await f.page.locator('#tactics-board-tools button:visible,#tactics-board-tools summary:visible,#tactics-board-tools select:visible,#tactics-board-tools textarea:visible,#tactics-board-tools input:visible:not([type=checkbox])').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {id:n.id||n.textContent.trim(),width:r.width,height:r.height,left:r.left,right:r.right,font:parseFloat(getComputedStyle(n).fontSize),entry:/^(INPUT|SELECT|TEXTAREA)$/.test(n.tagName)};}));
    for(const c of controls){assert(c.width>=43.5&&c.height>=43.5,'Touch-sized session control '+c.id+' at '+viewport.width+': '+JSON.stringify(c));assert(c.left>=-1&&c.right<=viewport.width+1,'Session control not clipped: '+c.id);if(c.entry)assert(c.font>=16,'Readable mobile entry: '+c.id);}
   }
   if(viewport.width<=390){
    await f.page.locator('#tactics-camera').press('Escape');
    assert.equal(await f.page.locator('#tactics-view-menu').evaluate(n=>n.open),false,'Escape closes View settings');
    assert.equal(await f.page.locator('#tactics-view-menu > summary').evaluate(n=>n===document.activeElement),true,'Escape restores focus to View settings');
    await f.page.locator('.tactics-shapes > summary').click();
   }

   assert(geometry.labels.every(Boolean),'Long edge labels stay within the field at '+viewport.width+'px');
   assert(geometry.phases.every(w=>w<=140),'Long phase names stay within their thumbnail');
   assert.equal(geometry.sticky,'static','Toolbar scrolls normally at every size');
   await reveal(f,'#tactics-phase-notes');await f.page.locator('#tactics-phase-notes').click();
   const visible=await f.page.locator('#tactics-phase-notes').evaluate(n=>{const r=n.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===n;});
   assert(visible,'Notes can be focused without hiding behind the toolbar');
   await f.page.locator('#tactics-phase-notes').press('Escape');
   if(viewport.width===390){await f.page.locator('.planner-drawer-content').evaluate(n=>n.scrollTop=0);await f.page.screenshot({path:'outputs/session-builder-mobile.png'});}
  }
  await f.page.setViewportSize({width:1280,height:900});
  const beforeView=await f.page.evaluate(()=>CoachTactics.getDraft());
  await reveal(f,'#tactics-camera');
  for(const camera of ['left-half','facing-goal','full']){
   await f.page.locator('#tactics-camera').selectOption(camera);
   for(const orientation of ['tall','wide','auto']){
    await f.page.locator('#tactics-device-view').selectOption(orientation);
    assert.deepEqual(await f.page.evaluate(()=>CoachTactics.getDraft()),beforeView,'Session views and orientation preserve every phase and piece');
   }
  }
  await f.page.locator('#tactics-pitch-board').press('Escape');
  await reveal(f,'#tactics-select-players');
  assert(await f.page.locator('#tactics-select-players').isEnabled(),'Session All players works without a selection');
  await f.page.locator('#tactics-select-players').click();
  assert.equal(await f.page.locator('#tactics-item').inputValue(),'home_1');
  assert.deepEqual(await f.page.evaluate(()=>CoachTactics.getDraft()),beforeView,'Selecting all players preserves session data');
  await f.page.evaluate(()=>CoachTactics.discard());
  checks++;

  await f.page.locator('#tactics-title').fill('Unsaved fictional tactics');
  assert.equal(await f.page.evaluate(()=>CoachTactics.isDirty()),true);
  await f.page.locator('#planner-close-drawer').click();
  const promptBefore=await f.page.evaluate(()=>fixtureConfirmPrompts.length);
  for(const action of [()=>f.page.locator('#planner-home').click(),()=>chooseDate(f,rid(2)),()=>f.page.locator('#planner-back').click()]){
   await f.answer(false);await action();
   assert.equal(await f.page.locator('#tactics-title').inputValue(),'Unsaved fictional tactics');
   assert.equal(await f.page.locator('#session').inputValue(),rid(1));
   assert.equal(await f.page.locator('#panel-plan').isVisible(),true);
   if(await f.page.locator('#planner-drawer').isVisible())await f.page.locator('#planner-close-drawer').click();
  }
  assert.equal(await f.page.evaluate(()=>fixtureConfirmPrompts.length),promptBefore+3);
  assert.equal(count(f,'/refresh'),0);assert.equal(count(f,'/logout'),0);assert.equal(count(f,'/diagrams/save'),0);
  checks++;

  await openBoard(f);
  f.state.saveMode='delay';const saveRequested=f.page.waitForRequest(request=>new URL(request.url()).pathname.endsWith('/diagrams/save'));
  await f.page.locator('#tactics-save').click();await saveRequested;
  await f.page.waitForFunction(()=>document.getElementById('session').disabled);
  for(const id of ['session','refresh','logout','plan-focus','tactics-title','tactics-save'])assert.equal(await f.page.locator('#'+id).isDisabled(),true,id+' locks during save');
  for(const tab of ['home','profiles','plan','library','settings'])assert.equal(await f.page.locator('#navigation button[data-tab="'+tab+'"]').isDisabled(),true);
  const payload=f.requests.find(r=>r.path.endsWith('/diagrams/save'));
  assert.equal(payload.headers['x-csrf-token'],'fictional-tactics-csrf');assert.equal(payload.method,'POST');
  assert.equal(payload.payload.sessionId,rid(1));assert.equal(payload.payload.id,saved().id);assert.equal(payload.payload.expectedVersion,1);assert.equal(payload.payload.title,'Unsaved fictional tactics');assert.deepEqual(payload.payload.content,board());
  await f.page.locator('#tactics-save').evaluate(b=>b.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  await f.page.locator('#navigation button[data-tab="home"]').evaluate(b=>b.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  assert.equal(count(f,'/diagrams/save'),1);assert.equal(await f.page.locator('#panel-plan').isVisible(),true);
  f.release('/diagrams/save','fail');await f.page.waitForFunction(()=>!CoachTactics.isBusy());
  assert.equal(await f.page.locator('#tactics-title').inputValue(),'Unsaved fictional tactics');assert.equal(await f.page.evaluate(()=>CoachTactics.isDirty()),true);
  assert.match(await f.page.locator('#tactics-status').innerText(),/Fictional save is unavailable/);
  assert.equal(await f.page.locator('#plan-focus').isEnabled(),true);
  checks++;

  f.state.saveMode='success';await f.page.locator('#tactics-save').click();await f.page.waitForFunction(()=>!CoachTactics.isBusy()&&!CoachTactics.isDirty());
  assert.equal(count(f,'/diagrams/save'),2);assert.equal(await f.page.locator('#session').isEnabled(),true);assert.equal(await f.page.locator('#logout').isEnabled(),true);
  assert.equal(f.state.diagrams[0].title,'Unsaved fictional tactics');assert.equal(f.state.diagrams[0].version,2);
  const submitted=f.requests.filter(r=>r.path.endsWith('/diagrams/save')).at(-1).payload.content;
  assert.deepEqual(f.state.diagrams[0].content,submitted);assert.notEqual(JSON.stringify(f.state.diagrams[0].content),JSON.stringify(submitted),'Successful session save accepts server-normalized optional property order');
  assert.deepEqual(f.errors,[]);checks++;
  await f.context.close();

  const g=await fixture();await enterPlan(g);g.state.listMode='delay';await beginBridgeList(g);
  await chooseDate(g,rid(2));assert.equal(await g.page.locator('#session').inputValue(),rid(2));
  g.release('/diagrams/list');await g.page.waitForFunction(()=>fixtureBridgeResult!==null);
  const late=await g.page.evaluate(()=>fixtureBridgeResult);assert.equal(late.ok,false);assert.match(late.message,/session changed/i);
  assert.equal(await g.page.locator('#tactics-title').inputValue(),'New drill');assert.equal(await g.page.locator('#tactics-library option').count(),1);
  assert.equal(count(g,'/diagrams/list'),1);assert.deepEqual(g.errors,[]);checks++;
  await g.context.close();

  const h=await fixture();await enterPlan(h);await openBoard(h);await h.page.locator('#tactics-library').selectOption(saved().id);
  h.state.listMode='delay';await beginBridgeList(h);h.state.saveMode='unauthorized';await h.page.locator('#tactics-title').fill('Private draft before expiry');await h.page.locator('#tactics-save').click();
  await h.page.locator('#login').waitFor({state:'visible'});assert.equal(await h.page.locator('#app').isVisible(),false);
  assert.equal(await h.page.locator('#tactics-board-tools').innerText(),'');assert.equal(await h.page.locator('#tactics-title').count(),0);
  assert.equal(await h.page.evaluate(()=>CoachTactics.isDirty()),false);assert.equal(await h.page.evaluate(()=>CoachTactics.isBusy()),false);
  h.release('/diagrams/list');await h.page.waitForFunction(()=>fixtureBridgeResult!==null);
  const expired=await h.page.evaluate(()=>fixtureBridgeResult);assert.equal(expired.ok,false);assert.match(expired.message,/session changed/i);
  assert(!await h.page.locator('#tactics-board-tools').innerText().then(text=>text.includes('Fictional saved setup')||text.includes('Private draft before expiry')));
  assert.equal(await h.page.locator('#tactics-title').count(),0);assert.deepEqual(h.errors,[]);checks++;
  await h.context.close();

  const copy=await fixture();
  const start=copy.state.diagrams[0].content.frames[0];
  copy.state.diagrams[0].content.frames.push(
   {...structuredClone(start),id:'phase_2',title:'Receive'},
   {...structuredClone(start),id:'phase_3',title:'Finish'}
  );
  await enterPlan(copy);await openBoard(copy);
  await copy.page.locator('#tactics-library').selectOption(saved().id);
  const beforeCopy=await copy.page.evaluate(()=>CoachTactics.getDraft());
  await copy.page.locator('#tactics-save-library').click();
  await copy.page.waitForFunction(()=>!document.getElementById('library-save').disabled);
  assert.equal(await copy.page.locator('#planner-drawer').isVisible(),true,'Library form stays in the open session drawer');
  assert.equal(await copy.page.locator('#library-title').inputValue(),beforeCopy.title);
  await copy.page.locator('#library-save').click();
  await copy.page.waitForFunction(()=>!CoachLibrary.isBusy()&&!CoachLibrary.isDirty());
  assert.deepEqual(copy.state.drills[0].diagram,beforeCopy.diagram,'Session diagram saves to reusable library unchanged');
  assert.deepEqual(await copy.page.evaluate(()=>CoachTactics.getDraft()),beforeCopy,'Library copy leaves session draft untouched');
  assert.equal(count(copy,'/diagrams/save'),0,'Library copy does not write session diagrams');
  assert.deepEqual(copy.errors,[]);checks++;

  if(await copy.page.locator('#planner-drawer').isVisible())await copy.page.locator('#planner-close-drawer').click();
  await openBoard(copy);
  await copy.page.locator('#tactics-item').selectOption('home_1');
  const chooseSteps=copy.page.locator('#tactics-addons-choose-steps');
  const stepDialog=copy.page.locator('#tactics-addons-step-dialog');
  await chooseSteps.click();
  await stepDialog.locator('[data-addon-step="phase_3"]').check();
  await copy.page.keyboard.press('Escape');
  assert(await stepDialog.isHidden());
  assert(await copy.page.locator('#planner-drawer').isVisible(),'Escape returns to the open session editor');
  assert(await chooseSteps.evaluate(el=>el===document.activeElement));
  assert.equal(await copy.page.evaluate(()=>CoachTactics.isDirty()),false);
  await chooseSteps.click();
  for(const id of ['phase_1','phase_3'])await stepDialog.locator('[data-addon-step="'+id+'"]').check();
  await stepDialog.locator('#tactics-addons-step-action').selectOption('shadow');
  await stepDialog.locator('#tactics-addons-apply').click();
  await copy.page.locator('#tactics-save').click();
  await copy.page.waitForFunction(()=>!CoachTactics.isBusy()&&!CoachTactics.isDirty());
  assert.deepEqual(copy.state.diagrams[0].content.frames.map(frame=>!!frame.positions[0].shadow),[true,false,true]);
  assert.equal(count(copy,'/diagrams/save'),1);
  assert.deepEqual(copy.errors,[]);checks++;await copy.context.close();

  console.log('Coach tactics integration: '+checks+' grouped checks passed. Fictional requests only.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
