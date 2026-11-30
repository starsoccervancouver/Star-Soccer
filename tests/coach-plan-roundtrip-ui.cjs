/* Real workspace + in-memory production plan store; every request is intercepted. */
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright'),{openSession}=require('./coach-fixture-navigation.cjs');

async function checkSessionPresentation(page, sessions, sessionId) {
 const screen = page.locator('#tactics-presentation'), title = screen.locator('h2');
 const nextDrill = screen.getByRole('button', {name:'Next drill', exact:true});
 const previousDrill = screen.getByRole('button', {name:'Previous drill', exact:true});
 const picker = screen.getByRole('combobox', {name:'Choose a drill', exact:true});
 const stepPicker = screen.getByRole('combobox', {name:'Choose a step', exact:true});
 const loopStep = screen.locator('#presentation-loop-step');
 const pause = screen.getByRole('button', {name:'Pause', exact:true});
 const progress = screen.getByRole('slider', {name:'Playback position', exact:true});
 const showInPlan = index => page.locator('.plan-block[data-block-index="' + index + '"] .plan-block-show');
 const focused = locator => locator.evaluate(el => el === document.activeElement);
 await openSession(page, sessions, sessionId, 'plan');

 // Preview an unsaved reordering on desktop. Closing returns to the drill just presented.
 await page.setViewportSize({width:1365, height:768});
 await page.locator('#plan-block-2-summary').click();
 await page.getByRole('button', {name:'Move up activity 3', exact:true}).click();
 await showInPlan(1).click();
 assert.equal(await title.innerText(), 'Finish at the far post');
 assert.deepEqual(await picker.locator('option').allTextContents(), ['1. Receive and turn','2. Finish at the far post','3. Water and regroup']);
 assert.equal(await picker.inputValue(), '1');
 await previousDrill.click();
 assert.equal(await title.innerText(), 'Receive and turn');
 assert(await previousDrill.isHidden() || await previousDrill.isDisabled(), 'The first drill cannot go back past the beginning');
 assert.equal(await picker.inputValue(), '0');
 await picker.selectOption('2');
 assert.equal(await title.innerText(), 'Water and regroup');
 await picker.selectOption('0');
 await screen.getByRole('button', {name:'Done', exact:true}).click();
 assert(await focused(showInPlan(0)));
 assert(await page.evaluate(() => CoachPlanBlocks.isDirty()));

 // The field runner uses the saved sequence, even while the draft order is different.
 await page.setViewportSize({width:320, height:568});
 await page.locator('#planner-open-run').click();
 await page.locator('#open-field-view').click();
 await page.locator('#field-timer-toggle').click();
 await page.locator('#field-show-players').click();
 const sameScreen = await screen.elementHandle();
 const stillPresenting = () => sameScreen.evaluate(el => el.open && el === document.querySelector('#tactics-presentation'));
 const phase = screen.locator('.presentation-phase'), nextStep = screen.getByRole('button', {name:'Next step', exact:true});
 const setup = screen.locator('.presentation-setup');
 assert(await setup.isVisible());
 assert.equal(await setup.evaluate(detail=>detail.open),false);
 await setup.locator('summary').tap();
 assert(await setup.getByText('Receive on the back foot.',{exact:true}).isVisible());
 await setup.locator('summary').tap();
 assert.deepEqual(await picker.locator('option').allTextContents(), ['1. Receive and turn','2. Water and regroup','3. Finish at the far post']);
 await loopStep.tap();
 assert.equal(await loopStep.getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('#field-timer-toggle').getAttribute('aria-pressed'),'true');
 await screen.locator('.presentation-stage').tap();
 assert(await pause.isDisabled(), 'Tapping the pitch pauses the animation on a phone');
 assert.equal(await loopStep.getAttribute('aria-pressed'),'false');
 assert.equal(await page.locator('#field-timer-toggle').getAttribute('aria-pressed'),'true');
 await screen.locator('.presentation-stage').tap();
 assert(await pause.isEnabled(), 'A second tap on the pitch resumes the animation on a phone');
 assert.equal(await loopStep.getAttribute('aria-pressed'),'true');
 await nextStep.tap();
 assert.equal(await loopStep.getAttribute('aria-pressed'),'false');
 assert.equal(await title.innerText(), 'Receive and turn');
 assert.match(await phase.innerText(), /Step 2 of 2/);
 assert.equal(await stepPicker.inputValue(), '1', 'Manual stepping updates the step picker');
 assert.equal(await progress.inputValue(), '3');
 const track = await progress.boundingBox(), y = track.y + track.height / 2;
 const touch = await page.context().newCDPSession(page);
 await touch.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:track.x + track.width - 8, y}]});
 for (const fraction of [.8, .6, .4]) {
  await touch.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:track.x + track.width * fraction, y}]});
 }
 await touch.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
 await touch.detach();
 const sought = Number(await progress.inputValue());
 assert(sought > 1 && sought < 1.4 && await pause.isDisabled(), 'Dragging the phone slider back selects a paused moment');
 assert.equal(await stepPicker.inputValue(), '0');
 await screen.locator('.presentation-stage').tap();
 const resumed = Number(await progress.inputValue());
 assert(resumed >= sought && resumed < 2 && await pause.isEnabled(), 'A tap resumes at the selected moment');
 await page.waitForFunction(selected => Number(document.querySelector('#presentation-progress').value) > selected, resumed);
 assert.equal(await page.locator('#field-timer-toggle').getAttribute('aria-pressed'),'true');
 await nextStep.tap();
 await stepPicker.tap();
 assert(await stepPicker.evaluate(select => select.matches(':open')), 'Tapping the step count opens its picker');
 await page.keyboard.press('Escape');
 assert(await stillPresenting());
 assert.equal(await stepPicker.inputValue(), '1');
 await stepPicker.selectOption('0');
 await stepPicker.selectOption('1');
 assert.equal(await page.locator('#field-timer-toggle').getAttribute('aria-pressed'), 'true', 'Showing a different step leaves the session timer running');
 await picker.selectOption('0');
 await picker.press('ArrowLeft');
 await picker.tap();
 assert(await picker.evaluate(select => select.matches(':open')), 'Tapping the drill count opens the picker');
 await page.keyboard.press('Escape');
 await picker.press('Alt+ArrowDown');
 await page.keyboard.press('Escape');
 assert(await stillPresenting(), 'Dismissing the drill picker keeps player view open');
 assert.equal(await picker.inputValue(), '0');
 assert.match(await phase.innerText(), /Step 2 of 2/, 'Choosing the current drill or cancelling preserves the phase');
 await screen.getByRole('button', {name:'Replay', exact:true}).click();
 assert(await screen.getByRole('button', {name:'Pause', exact:true}).isVisible());
 await picker.tap();
 await page.waitForFunction(() => document.querySelector('#presentation-drill-picker').matches(':open'));
 await page.keyboard.press('End');
 await page.keyboard.press('Enter');
 assert(await stillPresenting());
 assert.equal(await title.innerText(), 'Finish at the far post');
 assert(await screen.getByText('Drill 3 of 3', {exact:true}).isVisible());
 assert.match(await phase.innerText(), /Step 1 of 3/, 'A nonadjacent jump opens on the first phase');
 assert.equal(await progress.getAttribute('max'), '16');
 assert.equal(await progress.inputValue(), '0', 'Switching drills resets the slider');
 assert.deepEqual(await stepPicker.locator('option').allTextContents(), ['1. Set up','2. Shoot','3. Follow the rebound']);
 assert(await screen.getByRole('button', {name:'Play', exact:true}).isVisible());
 assert.equal(await page.locator('#field-stage-select').inputValue(), '2');
 assert.equal(await page.locator('#field-timer-output').textContent(), '07:00');
 const ball = screen.locator('[data-preview-piece="ball"]');
 const startingBall = await ball.getAttribute('transform');
 await screen.getByRole('button', {name:'Play', exact:true}).tap();
 await phase.getByText('Step 2 of 3', {exact:true}).waitFor();
 assert.equal(await stepPicker.inputValue(), '1', 'Playback keeps the step picker in sync');
 await stepPicker.selectOption('0');
 assert(await screen.getByRole('button', {name:'Play', exact:true}).isVisible(), 'Choosing a step pauses playback');
 for (const [width,height] of [[320,568],[568,320],[844,390]]) {
  await page.setViewportSize({width,height});
  const target = await stepPicker.evaluate(el => {
   const {x,y,width,height} = el.getBoundingClientRect();
   return {width,height,reachable:document.elementFromPoint(x + width / 2, y + height / 2) === el};
  });
  assert(target.width >= 44 && target.height >= 44 && target.reachable, 'The step picker can be tapped at ' + width + '×' + height);
  const range = await progress.boundingBox();
  assert(range.height >= 44 && range.width >= 120 && range.x >= 0 && range.x + range.width <= width + 1 &&
   range.y >= 0 && range.y + range.height <= height + 1, 'The full slider fits at ' + width + '×' + height);
 }
 await stepPicker.tap();
 await page.keyboard.press('End');
 await page.keyboard.press('Enter');
 assert.match(await phase.innerText(), /Step 3 of 3/);
 assert(await phase.getByText('Follow up the shot.', {exact:true}).isVisible());
 assert.equal(await ball.evaluate(el => el.transform.baseVal.consolidate().matrix.e), 840, 'The pitch shows the ball at the rebound position');
 assert.equal(await picker.inputValue(), '2', 'Jumping between steps stays on the current drill');
 assert.equal(await page.locator('#field-stage-select').inputValue(), '2');
 assert.equal(await page.locator('#field-timer-output').textContent(), '07:00');
 await stepPicker.selectOption('0');
 assert.equal(await ball.getAttribute('transform'), startingBall);
 await loopStep.tap();
 await picker.selectOption('1');
 assert(await stillPresenting());
 assert.equal(await title.innerText(), 'Water and regroup');
 assert.match(await screen.innerText(), /Meet at the centre circle for water/);
 assert(await nextStep.isHidden());
 assert(await stepPicker.isHidden(), 'Written activities have no step picker');
 assert(await progress.isHidden(), 'Written activities have no playback slider');
 assert(await loopStep.isHidden(), 'Changing to a written drill removes the loop control');
 assert(await screen.locator('#presentation-play').isHidden());
 assert(await pause.isHidden());
 assert.equal(await page.locator('#field-stage-select').inputValue(), '1');
 assert.equal(await page.locator('#field-timer-output').textContent(), '03:00');
 assert.equal(await page.locator('#field-timer-toggle').getAttribute('aria-pressed'), 'false');
 for (const [width, height] of [[320,568],[568,320],[844,390]]) {
  await page.setViewportSize({width,height});
  for (const control of [picker, previousDrill, nextDrill]) {
   const bounds = await control.boundingBox();
   assert(bounds && bounds.height >= 44 && bounds.width >= 44 && bounds.x >= 0 && bounds.y >= 0 &&
    bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, 'The drill picker and both navigation buttons stay within reach in portrait and landscape');
  }
 }

 await nextDrill.tap();
 assert(await stillPresenting());
 assert.equal(await title.innerText(), 'Finish at the far post');
 assert.match(await phase.innerText(), /Step 1 of 3/);
 assert.equal(await loopStep.getAttribute('aria-pressed'),'false','Returning to a drill starts with its loop off');
 assert(await screen.getByRole('button', {name:'Play', exact:true}).isVisible());
 assert(await nextDrill.isHidden() || await nextDrill.isDisabled(), 'The last drill cannot advance past the end of the session');
 await screen.getByRole('button', {name:'Play', exact:true}).tap();
 assert(await screen.getByRole('button', {name:'Pause', exact:true}).isVisible());
 await previousDrill.tap();
 assert(await stillPresenting());
 assert.equal(await title.innerText(), 'Water and regroup');
 assert(await screen.locator('#presentation-play').isHidden());
 assert.equal(await page.locator('#field-stage-select').inputValue(), '1');
 await previousDrill.tap();
 assert.equal(await title.innerText(), 'Receive and turn');
 assert.match(await phase.innerText(), /Step 1 of 2/);
 assert(await screen.getByRole('button', {name:'Play', exact:true}).isVisible(), 'Revisiting an illustrated drill starts it paused at the first step');
 assert.equal(await page.locator('#field-timer-output').innerText(), '08:00');
 assert.equal(await page.locator('#field-timer-toggle').getAttribute('aria-pressed'), 'false');
 await picker.selectOption('1');
 await screen.getByRole('button', {name:'Done', exact:true}).click();
 assert.equal(await screen.count(), 0);
 assert(await page.locator('#session-field-view').isVisible());
 assert.equal(await page.locator('#field-stage-select').inputValue(), '1');
 assert.equal(await page.locator('#field-timer-output').innerText(), '03:00');
 assert(await focused(page.locator('#field-show-players')));
 await page.locator('#close-field-view').click();
 await page.locator('#planner-close-drawer').click();

 // A written activity is also a valid entry point, including when it is last in the draft.
 assert.equal(await page.locator('#plan-block-2-summary').evaluate(summary => summary.parentElement.open),false);
 assert(await showInPlan(2).isVisible(),'Written activities can be shown directly from the running order');
 await showInPlan(2).click();
 assert.equal(await title.innerText(), 'Water and regroup');
 assert(await nextDrill.isHidden() || await nextDrill.isDisabled());
 await screen.getByRole('button', {name:'Done', exact:true}).click();
 assert(await focused(showInPlan(2)));
 await page.evaluate(()=>{CoachPlanBlocks.discard();document.querySelector('#plan-focus').dispatchEvent(new Event('input',{bubbles:true}));});
}

(async()=>{
 const [{createCoachStore,OWNER_EMAIL},{openStore}]=await Promise.all([import('../private-attendance/coach-store.mjs'),import('../private-attendance/sqlite-store.mjs')]);
 const store=openStore(),coaches=createCoachStore({store}),profile=coaches.actor(OWNER_EMAIL),rid=n=>'rec'+String(n).padStart(14,'0'),origin='https://fixture.test';
 const sessions=[1,2,3,4,5].map(n=>({id:rid(n),programId:rid(900),date:'2026-11-0'+n,time:'4–5 PM',location:'Fixture field',status:n===3?'Cancelled':'Planned',capacity:20,capacityUsed:0,expected:0,registered:0,issues:[],counts:{yes:0,no:0,confirmed:0,awaiting:0},players:[]}));
 coaches.savePlan(profile,{sessionId:rid(1),expectedVersion:0,content:{focus:'Legacy focus',warmup:'Original warmup',technical:'Original technical',game:'',equipment:'Original kit',reflection:'Original reflection'}});
 const assets={}; for(const [url,file,type]of [['/workspace','workspace.html','text/html'],['/workspace/assets/workspace.css','workspace.css','text/css'],['/workspace/assets/workspace.js','workspace.js','text/javascript'],['/assets/app.css','app.css','text/css'],['/assets/logo.svg','logo.svg','image/svg+xml'],['/workspace/assets/blocks.js','workspace-blocks.js','text/javascript'],['/workspace/assets/blocks.css','workspace-blocks.css','text/css']])assets[url]={body:fs.readFileSync('private-attendance/web/'+file,'utf8'),type};
 assets['/workspace/assets/passkeys.js']={body:fs.readFileSync('node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js','utf8'),type:'text/javascript'}; require('./coach-fixture-fonts.cjs')(assets);
 const browser=await chromium.launch();let signedIn=true,posts=0,loseResponse=true;
 try{
 const page=await browser.newPage({hasTouch:true});page.setDefaultTimeout(6000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{window.confirm=()=>false;});
 await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());assert.equal(url.origin,origin);if(assets[url.pathname])return route.fulfill({contentType:assets[url.pathname].type,body:assets[url.pathname].body});const payload=req.postData()?req.postDataJSON():{};let value;
 if(url.pathname.endsWith('/bootstrap'))value={profile:signedIn?profile:null,csrfToken:'fixture-token'};
 else if(url.pathname.endsWith('/desk'))value={profile,sessions,notes:[],tasks:[],observedAt:new Date().toISOString()};
 else if(url.pathname.endsWith('/session'))value={plan:coaches.plan(profile,payload.sessionId)};
 else if(url.pathname.endsWith('/plans/save')){posts++;value={plan:coaches.savePlan(profile,payload)};if(loseResponse){loseResponse=false;return route.abort('failed');}}
 else if(url.pathname.endsWith('/logout')){signedIn=false;value={ok:true};}
 else if(['/diagrams','/drills','/diagrams/list','/drills/list'].some(path=>url.pathname.endsWith(path)))value={diagrams:[],drills:[]};
 else throw Error('Unexpected fixture route '+url.pathname);
 return route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
 });
 await page.goto(origin+'/workspace');await page.locator('#app').waitFor({state:'visible'});await openSession(page,sessions,rid(1),'plan');
 assert.equal(await page.evaluate(()=>CoachPlanBlocks.content()),undefined);
 await page.locator('#planner-open-run').click();await page.locator('#open-field-view').click();
 await page.locator('#field-show-players').click();
 const legacyScreen=page.locator('#tactics-presentation'), legacyNext=legacyScreen.getByRole('button',{name:'Next drill',exact:true});
 assert.equal(await legacyScreen.getByRole('combobox',{name:'Choose a drill',exact:true}).locator('option').count(),2,'The picker lists only the two populated legacy stages');
 assert.match(await legacyScreen.innerText(),/Original warmup/);
 await legacyNext.tap();
 assert.match(await legacyScreen.innerText(),/Original technical/);
 assert.doesNotMatch(await legacyScreen.innerText(),/Original reflection/);
 assert(await legacyNext.isHidden() || await legacyNext.isDisabled(),'An empty legacy stage does not become a drill');
 await legacyScreen.getByRole('button',{name:'Previous drill',exact:true}).tap();
 assert.match(await legacyScreen.innerText(),/Original warmup/);
 await legacyScreen.getByRole('button',{name:'Done',exact:true}).click();
 await page.locator('#close-field-view').click();await page.locator('#planner-close-drawer').click();
 await page.getByRole('button',{name:'First-touch starter',exact:true}).click();assert.equal(posts,0);assert.equal(await page.locator('#plan-state').isVisible(),true);
 const positions=[{id:'ball',x:35,y:40,rotation:85},{id:'player',x:40,y:50,facing:70,vision:{angle:125,length:25},shadow:{length:18,width:16}},{id:'goal',x:95,y:50,rotation:90},{id:'triangle',x:20,y:20,rotation:35},{id:'diamond',x:75,y:25,rotation:15},{id:'cone',x:30,y:70,rotation:120}];
 const diagram={schemaVersion:1,purpose:'drill',pitch:'full',items:[
  {id:'ball',kind:'ball',label:''},{id:'player',kind:'home',label:'8'},{id:'goal',kind:'goal',label:'',scale:2},
  ...['triangle','diamond'].map(shape=>({id:shape,kind:'zone',label:'',zone:{shape,width:20,height:15,color:'blue',outline:true}})),
  {id:'cone',kind:'cone',label:''}
 ],frames:[{id:'start',title:'Receive and turn',duration:3,positions},{id:'end',title:'Pass into space',duration:3,positions:positions.map(p=>p.id==='ball'?{...p,x:60}:p)}]};
 assert.equal(await page.evaluate(diagram=>CoachPlanBlocks.addDrill({target:'technical',title:'Diagram activity',text:'Receive, scan and turn.',minutes:8,diagram}),diagram),true);
 assert.equal(await page.locator('#plan-activities .plan-block-diagram-preview > svg').count(),1);
 await page.locator('#planner-back').click();assert.equal(await page.locator('#plan-block-4-summary').isVisible(),true,'Declining navigation preserves the added drill in the running order');
 await page.locator('#planner-save').click();await page.waitForFunction(()=>!CoachPlanBlocks.isDirty());assert.equal(posts,1,'Uncertain response reads back instead of a second POST');
 assert.equal(coaches.plan(profile,rid(1)).version,2);assert.equal(coaches.plan(profile,rid(1)).content.warmup,'Original warmup');assert.equal(coaches.plan(profile,rid(1)).content.reflection,'Original reflection');
 assert.deepEqual(coaches.plan(profile,rid(1)).content.activities[4].diagram,diagram,'One plan save retains every piece, rotation, overlay, scale and frame');
 await page.reload();await page.locator('#app').waitFor({state:'visible'});await openSession(page,sessions,rid(1),'plan');assert.equal(await page.locator('.plan-block').count(),5);assert.equal(await page.locator('#plan-block-0-duration').inputValue(),'10');assert.equal(await page.locator('#plan-technical').inputValue(),'Original technical');
 assert.equal(await page.locator('#plan-activities .plan-block-diagram-preview > svg').count(),1,'Reload restores the activity thumbnail');
 await openSession(page,sessions,rid(2),'plan');await page.evaluate(id=>window.dispatchEvent(new CustomEvent('coach:copy-plan',{detail:{sourceSessionId:id}})),rid(1));await page.waitForFunction(()=>CoachPlanBlocks.content()?.length===5);assert.equal(posts,1);assert.equal(await page.locator('#plan-reflection').inputValue(),'','Copy retains destination reflection');
 await page.locator('#planner-save').click();await page.waitForFunction(()=>!CoachPlanBlocks.isDirty());assert.equal(posts,2);assert.equal(coaches.plan(profile,rid(2)).content.activities.length,5);
 assert.deepEqual(coaches.plan(profile,rid(2)).content.activities[4].diagram,coaches.plan(profile,rid(1)).content.activities[4].diagram,'Plan copy retains the snapshot');
 await page.evaluate(()=>{window.print=()=>{window.printedDiagramCount=document.querySelectorAll('#session-print-sheet .plan-block-diagram-preview > svg').length;};});
 await page.setViewportSize({width:390,height:844});
 const showDiagramActivity=page.locator('.plan-block[data-block-index="4"] .plan-block-show');
 await showDiagramActivity.click();assert.equal(await page.locator('#tactics-presentation-title').innerText(),'Diagram activity');await page.locator('#presentation-done').click();
 assert(await showDiagramActivity.evaluate(el=>el===document.activeElement));
 if(process.env.COACH_PLAN_SNAPSHOT_SCREENSHOT_DIR){const dir=process.env.COACH_PLAN_SNAPSHOT_SCREENSHOT_DIR;fs.mkdirSync(dir,{recursive:true});await page.evaluate(()=>{document.getElementById('notice').hidden=true;});await page.locator('#plan-block-4-summary').click();await page.locator('[data-block-index="4"] .plan-block-diagram').scrollIntoViewIfNeeded();await page.locator('[data-block-index="4"] .plan-block-diagram').screenshot({path:require('node:path').join(dir,'activity-diagram-phone.png')});}
 await page.locator('#planner-open-run').click();await page.locator('#open-field-view').click();await page.locator('#field-stage-select').selectOption('4');assert.equal(await page.locator('#field-stage-diagram .plan-block-diagram-preview > svg').count(),1);
 await page.locator('#field-show-players').click();assert.equal(await page.locator('#tactics-presentation-title').innerText(),'Diagram activity');
 const pitch=page.locator('#tactics-presentation .presentation-stage');
 assert.equal(await pitch.locator('[data-zone="triangle"] polygon').getAttribute('transform'),'rotate(35)');
 assert.equal(await pitch.locator('[data-zone="diamond"] polygon').getAttribute('transform'),'rotate(15)');
 assert.equal(await pitch.locator('[data-player-vision="player"]').count(),1);
 assert.equal(await pitch.locator('[data-preview-piece="goal"] [transform="rotate(90) scale(2)"]').count(),1);
 await page.locator('#presentation-next').click();assert.match(await page.locator('#tactics-presentation').innerText(),/Pass into space/);
 await page.locator('#presentation-done').click();assert(await page.locator('#session-field-view').isVisible());
 assert(await page.locator('#field-show-players').evaluate(el=>el===document.activeElement));
 if(process.env.COACH_PLAN_SNAPSHOT_SCREENSHOT_DIR){await page.locator('#field-stage-diagram').scrollIntoViewIfNeeded();await page.screenshot({path:require('node:path').join(process.env.COACH_PLAN_SNAPSHOT_SCREENSHOT_DIR,'field-diagram-phone.png')});}
 await page.locator('#field-print-session').click();assert.equal(await page.evaluate(()=>printedDiagramCount),1);await page.locator('#close-field-view').click();await page.locator('#planner-close-drawer').click();
 await page.locator('#plan-browse-drills').click();await page.locator('#library-disclosure[open]').waitFor();
 await page.locator('#library-disclosure button[data-insert="true"]').first().click();
 assert(await page.locator('#planner-drawer').isHidden());assert.equal(await page.locator('.plan-block').count(),6);
 assert(await page.locator('#plan-block-5-summary').evaluate(el=>el===document.activeElement));
 assert.equal(posts,2,'Adding a library drill returns to the sequence without saving the plan');
 await page.evaluate(()=>{CoachPlanBlocks.discard();document.querySelector('#plan-focus').dispatchEvent(new Event('input',{bubbles:true}));});
 const finishingDiagram = {...diagram, frames:[
  {...diagram.frames[0], title:'Set up', duration:1},
  {...diagram.frames[1], title:'Shoot', duration:15},
  {...diagram.frames[1], id:'rebound', title:'Follow the rebound', notes:'Follow up the shot.',
   positions:diagram.frames[1].positions.map(p=>p.id==='ball'?{...p,x:84}:p)}
 ]};
 const savedSession = {activities:[
  {title:'Receive and turn',duration:8,stage:'technical',instructions:'Receive on the back foot.',equipment:'Balls',diagram},
  {title:'Water and regroup',duration:3,stage:'other',instructions:'Meet at the centre circle for water.',equipment:''},
  {title:'Finish at the far post',duration:7,stage:'game',instructions:'Finish beyond the goalkeeper.',equipment:'Goals',diagram:finishingDiagram}
 ]};
 coaches.savePlan(profile,{sessionId:rid(4),expectedVersion:0,content:savedSession});
 await checkSessionPresentation(page,sessions,rid(4));
 assert.equal(posts,2,'Presenting the draft and saved session never writes a plan');
 assert.deepEqual(coaches.plan(profile,rid(4)).content.activities,savedSession.activities);
 coaches.savePlan(profile,{sessionId:rid(5),expectedVersion:0,content:{activities:[savedSession.activities[0]]}});
 await openSession(page,sessions,rid(5),'plan');
 await page.locator('.plan-block-show').click();
 const singlePresentation=page.locator('#tactics-presentation');
 assert(await singlePresentation.getByRole('combobox',{name:'Choose a drill',exact:true}).isHidden(),'Single-drill sessions have no picker');
 await singlePresentation.getByRole('button',{name:'Done',exact:true}).click();
 await openSession(page,sessions,rid(3),'plan',{ready:false});await page.waitForFunction(()=>document.getElementById('plan-load-status').textContent.includes('read-only'));assert.equal(await page.locator('#plan-add-activity').isDisabled(),true);
 await page.locator('#planner-home').click();await page.locator('#logout').click();await page.locator('#login').waitFor({state:'visible'});assert.equal(await page.evaluate(()=>CoachPlanBlocks.content()),undefined);assert.equal(await page.locator('.plan-block').count(),0);assert.deepEqual(errors,[]);
 console.log('PASS: real workspace legacy/block save+reload, copy, dirty navigation, uncertain-save single POST, session presentation across written and drawn drills, cancelled read-only, logout cleanup');
 }finally{await browser.close();store.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
