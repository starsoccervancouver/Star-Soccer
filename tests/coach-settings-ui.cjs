/* Full Coach Desk settings tests. Fictional accounts and intercepted network only. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { openSession, openDestination } = require('./coach-fixture-navigation.cjs');
const origin = 'https://attendance.starsoccer.ca', now = '2026-10-29T18:00:00Z';
const reportToken = letter => letter.repeat(43) + '.' + 's'.repeat(43);
const key = 'coach-desk-display-v1', rid = n => 'rec' + String(n).padStart(14, '0');
const sessions = [1, 2].map(n => ({ id: rid(n), date: n === 1 ? '2026-10-29' : '2026-10-30', time: '4:00–5:00 PM', location: 'Fictional practice field', status: 'Scheduled', capacity: 20, capacityUsed: 1, expected: 1, counts: { yes: 0, no: 0, awaiting: 1, confirmed: 0 }, issues: [], players: [{ playerId: rid(100 + n), attendanceId: rid(200 + n), name: 'Fictional player ' + n, kind: 'dropin', status: 'Not yet asked', actualAttendance: 'Not marked', issues: [] }] }));
const sampleFamilies = [
  {id:rid(50), name:'Morgan Sample', playerIds:[rid(101),rid(102)]},
  {id:rid(51), name:'Casey Example', playerIds:[rid(103)]},
  {id:rid(52), name:'Jordan West', playerIds:[rid(104)]},
];
const sampleRecord = {
  name:'Morgan Sample / Jamie', guardian:'Morgan Sample', email:'morgan@example.test', phone:'604-555-0100',
  players:['Jamie','Alex'], playerProfiles:[
    {id:rid(101),name:'Jamie',applied:45,dueNow:0,paymentStatus:'Paid to date',notes:[{body:'Practised looking up before passing.',category:'Development',updatedAt:now}],
      attendance:[{date:'2026-10-28',time:'3:45 PM',label:'Wednesday practice',location:'Connaught Park',status:'Present'}]},
    {id:rid(102),name:'Alex',applied:15,dueNow:15,paymentStatus:'Payment pending',notes:[],attendance:[]}
  ],
  balance:15, dueNow:15, verifiedReceipts:60, bookings:[],
  registrations:[{child:'Alex',program:'Camp'}], payments:[{date:'2026-10-28',amount:60,verification:'Verified',reference:'EXAMPLE-001'}]
};
const assets = {};
for (const [url, file, type] of [['/workspace', 'workspace.html', 'text/html'], ['/workspace/assets/workspace.js', 'workspace.js', 'text/javascript'], ['/workspace/assets/workspace.css', 'workspace.css', 'text/css'], ['/assets/app.css', 'app.css', 'text/css'], ['/assets/logo.svg', 'logo.svg', 'image/svg+xml']]) assets[url] = { body: fs.readFileSync('private-attendance/web/' + file, 'utf8'), type };
assets['/workspace/assets/passkeys.js'] = { body: '', type: 'text/javascript' };
require('./coach-fixture-fonts.cjs')(assets);

(async () => {
  const browser = await chromium.launch(); let checks = 0;
  try {
    async function fixture({ role = 'owner', familyAccess = role === 'owner', stored, hash = '', deniedStorage = false, displayEmail, homeQueues = false, bundleDesk = homeQueues, openingUnpaid=false, priorityStart=false, deskGate, booksGate, detailGate,
      paymentRecording = false, followups = false, roster = sessions, refreshRoster, books = [], receipts = [], recentPayments, openInquiry = true, booksAvailable = role==='owner'||(role==='admin'&&familyAccess), viewport = {width:1365,height:950},
      families = [{...sampleFamilies[0],playerIds:[rid(101)]}], familyReads, registeredPlayers = [], reportItems = {}, reportArchive = {}, personalInquiryInbox = false } = {}) {
      const context = await browser.newContext({ viewport });
      let reportCompleted=null;
      const state = { profile: { email: 'fictional-' + role + '@example.test', name: 'Fictional ' + role, role, familyAccess, sessionVersion: 1, ...(displayEmail ? { displayEmail } : {}) } }, requests = [], errors = [];
      await context.addInitScript(({ now, key, stored, deniedStorage }) => {
        const Base = Date; window.Date = class extends Base { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return Base.parse(now); } };
        if (stored !== undefined && !sessionStorage.getItem('fixture-seeded')) { localStorage.setItem(key, stored); sessionStorage.setItem('fixture-seeded', 'true'); }
        if (deniedStorage) { Storage.prototype.getItem = () => { throw new DOMException('Fictional blocked storage', 'SecurityError'); }; Storage.prototype.setItem = () => { throw new DOMException('Fictional blocked storage', 'SecurityError'); }; Storage.prototype.removeItem = () => { throw new DOMException('Fictional blocked storage', 'SecurityError'); }; }
        window.fixtureAnswers = []; window.fixturePrompts = [];
        window.confirm = text => { fixturePrompts.push(text); return fixtureAnswers.shift() === true; };
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.fixtureCopied = value; } }, configurable: true });
      }, { now, key, stored, deniedStorage });
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url()), path = url.pathname;
        if (url.origin !== origin) { errors.push('Unexpected external network ' + url.origin); return route.abort(); }
        if (assets[path]) return route.fulfill({ status: 200, contentType: assets[path].type, body: assets[path].body });
        const payload = request.postData() ? request.postDataJSON() : undefined; requests.push({ path, method: request.method(), payload, refresh: request.headers()['x-coach-refresh'] });
        let value;
        if (path.endsWith('/refresh') && refreshRoster !== undefined) roster = refreshRoster;
        const desk = { profile: state.profile, sessions:roster, notes: [], tasks: [], observedAt: now, ...(booksAvailable?{booksAvailable:true}:{}), ...(paymentRecording?{paymentRecordingAvailable:true}:{}),
          attentionAvailable: homeQueues && (familyAccess||personalInquiryInbox), personalInquiryInbox, familyFollowupsAvailable: (followups || homeQueues) && role==='owner' };
        const recent=recentPayments?{recentPayments}:{};
        const snapshot=openingUnpaid?{rows:Array.isArray(openingUnpaid)?openingUnpaid:books,checkedAt:Date.parse(now)-10000,...recent}:null;
        if(snapshot&&booksAvailable&&request.headers()['x-coach-overview']==='unpaid')desk.unpaid={...snapshot,refresh:false};
        const includeDesk = bundleDesk && state.profile && request.headers()['x-coach-desk'] === 'full';
        if(priorityStart && includeDesk && path.endsWith('/bootstrap') && request.headers()['x-coach-start']==='balances-first'){
          value={profile:state.profile,csrfToken:'fictional-settings-csrf',paymentRecordingAvailable:paymentRecording&&role==='owner',balanceSnapshot:snapshot};
        }
        else if (path.endsWith('/bootstrap')) value = { profile: state.profile, csrfToken: 'fictional-settings-csrf', googleEnabled: true, ...(includeDesk ? {desk} : {}) };
        else if (path.endsWith('/desk')) { await deskGate; value = desk; }
        else if (path.endsWith('/registered-players') && familyAccess) value={players:registeredPlayers};
        else if (path.endsWith('/session-books') && state.profile?.familyAccess && ['owner','admin'].includes(state.profile.role)) {
          const gate=payload.view==='unpaid'?booksGate:detailGate;
          if(payload.view==='unpaid')booksGate=undefined;
          const override=await gate;
          if(override)return route.fulfill(override);
          assert.equal(request.method(),'POST');
          assert.deepEqual(payload,request.headers()['x-coach-balance']?{view:'statement'}:['unpaid','payments'].includes(payload.view)?{view:payload.view}:{});
          value = payload.view === 'payments'?{receipts,checkedAt:Date.parse(now)}:payload.view === 'unpaid'?{rows:books.filter(row=>(row.scope === 'session'||row.pastBookingBalance===true||row.attendanceBilled===true) && row.status === 'due' && row.amountDue > 0),checkedAt:Date.parse(now),...recent}:{rows:books,asOf:now.slice(0,10),receipts};
        }
        else if (path.endsWith('/family-followups') && role==='owner' && followups) value = {state:'ready',enabled:true,eligibleBookings:1,checkedAt:now,items:[{label:'Sample booking',confirmationAt:'2026-10-28',bookingUrl:'https://airtable.com/app00000000000001/tbl00000000000002/'+rid(40)}]};
        else if (path.endsWith('/family-followups') && homeQueues && role==='owner') value={state:'ready',checkedAt:now,enabled:true,items:[],eligibleBookings:0};
        else if (path.endsWith('/families') && familyAccess) {
          const namesOnly=request.headers()['x-coach-family-view']==='names';
          if(familyReads){const override=await familyReads(namesOnly);if(override)return route.fulfill(override);}
          value={families:namesOnly?families.map(({playerIds,...card})=>card):families,canAddParentName:true};
        }
        else if (path.endsWith('/needs-attention/inquiries') && familyAccess && payload.completionToken===reportToken('i')) {reportCompleted=payload.completed;value={completed:reportCompleted};}
        else if (path.includes('/needs-attention/') && (familyAccess||personalInquiryInbox&&path.endsWith('/inquiries'))) {
          const item={key:'sample',completed:reportCompleted===true,reopened:reportCompleted===false,completionToken:reportToken('i'),receipt:'fixture-receipt',title:'Session question',date:'2026-10-29',status:'Awaiting reply',href:'https://mail.google.com/mail/u/0/#all/123456789ab'};
          const show=openInquiry&&path.endsWith('/inquiries')&&(payload.history?reportCompleted!==null:reportCompleted===null);
          const kind=path.split('/').at(-1), archived=reportArchive[kind]||[];
          value={items:show?[item]:payload.history?archived:(reportItems[kind]||[]),resolved:[],next:null,inbox:'https://mail.google.com/'};
          if(!payload.history&&request.headers()['x-coach-report-history']==='first-page'){
            value.firstHistory={items:openInquiry&&path.endsWith('/inquiries')&&reportCompleted!==null?[item]:archived,next:null};
          }
        }
        else if (path.endsWith('/family') && familyAccess && payload.familyId === rid(50)) value = {family:sampleRecord};
        else if (path.endsWith('/family') && familyAccess && payload.familyId === rid(51)) value = {family:{
          name:sampleFamilies[1].name, guardian:'Casey Example', email:'casey@example.test', players:['Rowan'],
          playerProfiles:[{id:rid(103),name:'Rowan',notes:[],attendance:[]}], registrations:[],bookings:[],payments:[]
        }};
        else if (path.endsWith('/session')) value = { plan: { session_id: payload.sessionId, version: 0, content: {} } };
        else if (path.endsWith('/users') && role === 'owner') value = { users: [{ ...state.profile, active: 1, session_version: 1, assignments: [] }], credentials: [] };
        else if (path.endsWith('/audit') && role !== 'coach') value = { events: [{ id: 'fictional-event', action: 'plan-updated', actor_email: state.profile.email, occurred_at: now, detail: '{}' }] };
        else if (path.endsWith('/legacy-notes') && role !== 'coach') value = { notes: [] };
        else if (path.endsWith('/diagrams/list')) value = { diagrams: [] };
        else if (path.endsWith('/drills/list')) value = { drills: [] };
        else if (path.endsWith('/refresh')) value = includeDesk ? desk : { profile: state.profile, sessions:roster, observedAt: now };
        else if (path.endsWith('/logout')) { state.profile = null; value = { signedOut: true }; }
        else { errors.push('Unexpected fixture action: ' + request.method() + ' ' + path); return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"FICTIONAL_FORBIDDEN"}' }); }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
      });
      const page = await context.newPage(); page.setDefaultTimeout(6000); page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/workspace' + hash); await page.locator(priorityStart?'#opening-overview':'#app').waitFor({ state: 'visible' });
      return { page, context, state, requests, errors, answer: value => page.evaluate(value => fixtureAnswers.push(value), value) };
    }
    {
      const inquiryNote='Requests Saturday training. <strong>Check space.</strong>';
      const reportItems={inquiries:[{key:'1ab2345c6789',title:'Studio test inquiry',date:'2026-10-29',status:'Awaiting reply',inquiryNote}]};
      for(const [role,familyAccess] of [['owner',true],['admin',true],['coach',false]]){
        const f=await fixture({role,familyAccess,personalInquiryInbox:!familyAccess,openInquiry:false,homeQueues:true,roster:[],hash:'#view=reports',reportItems});
        const list=f.page.locator('#attention-groups');
        await list.getByText('Studio test inquiry',{exact:true}).waitFor();
        const note=list.getByText('Studio inquiry note (review) · '+inquiryNote,{exact:true});
        if(familyAccess){
          await note.waitFor();
          assert.equal(await note.locator('strong').count(),0,'Show the note as text');
        }else assert.equal(await note.count(),0,'Coaches must not see owner notes');
        assert.deepEqual(f.errors,[]);
        await f.context.close();checks++;
      }
    }
    {
      const row={key:'shared-thread',messageId:'1ab2345c6789',completionToken:reportToken('m'),title:'Completed Studio test inquiry',date:'2026-10-29',status:'Awaiting reply'};
      const note='Requests a private lesson next month.';
      const f=await fixture({openInquiry:false,homeQueues:true,roster:[],hash:'#view=reports',reportItems:{inquiries:[row]},
        reportArchive:{inquiries:[{...row,completed:true,inquiryNote:note}]}});
      await f.page.getByRole('button',{name:'Completed',exact:true}).click();
      const list=f.page.locator('#attention-groups');
      await list.getByText(row.title,{exact:true}).waitFor();
      await list.getByText('Studio inquiry note (review) · '+note,{exact:true}).waitFor();
      assert.deepEqual(f.errors,[]);
      await f.context.close();checks++;
    }
    {
      const f=await fixture({homeQueues:true,roster:[]});
      const inbox=f.page.locator('#home-report-shortcuts .home-report-subject');
      await inbox.waitFor();
      await inbox.click();
      await f.page.locator('#report-item-back').waitFor();
      await f.page.getByRole('button',{name:'Mark complete: Session question'}).click();
      await f.page.locator('#panel-home').waitFor();
      assert(await f.page.locator('#home-attention').isHidden());
      assert(await f.page.locator('.home-command-row').isHidden());
      await openDestination(f.page,'attention');
      await f.page.getByRole('button',{name:'Completed',exact:true}).click();
      await f.page.getByRole('button',{name:'Reopen: Session question'}).click();
      await f.page.getByText('Moved to inbox.').waitFor();
      await openDestination(f.page,'home');
      await inbox.waitFor();
      assert(await f.page.locator('#home-registration-review').isHidden());
      const direct=await f.context.newPage();
      await direct.goto(new URL(await inbox.getAttribute('href'),f.page.url()).href);
      await direct.getByRole('button',{name:'Mark complete: Session question'}).click();
      await direct.getByRole('button',{name:'Reopen: Session question'}).waitFor();
      assert(await direct.locator('#panel-attention').isVisible(),'A directly opened report stays in Reports');
      assert.deepEqual(f.errors,[]); await f.context.close(); checks++;
    }
    {
      const registration=(letter,title,date)=>({key:letter,title,date,completed:false,status:'To review',completionToken:reportToken(letter),receipt:'receipt-'+letter});
      const next=registration('n','Morning camp registration','2026-10-27'),latest=registration('l','Evening camp registration','2026-10-29');
      const f=await fixture({homeQueues:true,openInquiry:false,roster:[],reportItems:{registrations:[next,latest]}});
      const {page}=f,requests=[],hold=Promise.withResolvers(),leave=Promise.withResolvers();
      const card=page.locator('#home-report-shortcuts .home-report-card'),count=card.locator('.report-count'),subject=card.locator('.home-report-subject');
      try{
        await page.route('**/needs-attention/registrations',async route=>{
          const input=route.request().postDataJSON();
          if(!input.completionToken)return route.fallback();
          requests.push(input);
          if(requests.length===1)return route.fulfill({status:503,json:{error:'UNAVAILABLE'}});
          const row=input.completionToken===latest.completionToken?latest:next;
          await (row===latest?hold:leave).promise;
          row.completed=true;
          return route.fulfill({json:{completed:true,completedAt:now}});
        });
        await subject.getByText(latest.title,{exact:true}).click();
        await page.reload();
        const complete=page.getByRole('button',{name:'Mark complete: '+latest.title});
        await complete.click();await page.getByText(/Could not save that report change/).waitFor();
        assert(await page.locator('#panel-attention').isVisible());
        assert.equal(await count.textContent(),'2','A failed save leaves the same two items open');
        await complete.click();await page.waitForFunction(()=>document.querySelector('#attention-groups .report-action')?.disabled);
        assert(await page.locator('#panel-attention').isVisible(),'Stay on the item while confirmation is pending');
        assert.equal(await count.textContent(),'2');
        hold.resolve();await page.locator('#panel-home').waitFor();
        assert.equal(new URL(page.url()).hash,'#view=home');
        assert(await page.locator('#global-error').isHidden(),'A confirmed retry clears the earlier save error');
        await subject.getByText(next.title,{exact:true}).waitFor();assert.equal(await count.textContent(),'1');
        await subject.click();
        await page.getByRole('button',{name:'Mark complete: '+next.title}).click();
        await page.waitForFunction(()=>document.querySelector('#attention-groups .report-action')?.disabled);
        await openDestination(page,'settings');leave.resolve();
        await page.waitForLoadState('networkidle');assert.equal(await card.count(),0);
        assert(await page.locator('#panel-settings').isVisible(),'A late confirmation leaves the newer destination open');
        assert.deepEqual(requests.map(r=>[r.completionToken,r.receipt,r.completed]),[latest,latest,next].map(r=>[r.completionToken,r.receipt,true]));
        assert.deepEqual(f.errors,[]);checks++;
      }finally{hold.resolve();leave.resolve();await f.context.close();}
    }
    {
      const item=(title,letter,date)=>({title,key:'fixture-'+letter,completed:false,status:'To review',date,
        completionToken:reportToken(letter),receipt:'fixture-receipt-'+letter,href:'https://mail.google.com/mail/u/0/#all/'+letter.repeat(12)});
      const subject='Sample clinic registration';
      const older=item(subject,'a','2026-10-28'),latest=item(subject,'b','2026-10-29');
      const reportItems={registrations:[older,latest],payments:[item('Sample transfer','c','2026-10-29')]};
      const f=await fixture({homeQueues:true,roster:[],reportItems});
      const {page}=f,cards=page.locator('#home-report-shortcuts .home-report-card');
      const category='#view=reports&filter=registrations',itemRoute=category+'&item='+latest.completionToken.split('.')[0];
      const countLink=cards.locator('a[href="'+category+'"]'),subjectLink=cards.locator('a[href="'+itemRoute+'"]');
      const list=page.locator('#attention-groups'),rows=list.locator('.report-row');
      await page.waitForLoadState('networkidle');
      assert.equal(await cards.count(),2);
      assert.equal(await subjectLink.textContent(),subject);
      assert.equal(await countLink.locator('.report-count').textContent(),'2');
      const extra=page.getByRole('button',{name:'Open report · Payments (1)'});
      await extra.click();await page.locator('#attention-groups').getByText('Sample transfer').waitFor();
      assert.equal(new URL(page.url()).hash,'#view=reports&filter=payments');
      await openDestination(page,'home');
      assert(await page.locator('#home-unpaid').evaluate(el=>!!(el.compareDocumentPosition(document.getElementById('home-report-shortcuts'))&Node.DOCUMENT_POSITION_FOLLOWING)));
      for(const width of [1365,320]){
        await page.setViewportSize({width,height:844});
        const [count,headline]=await Promise.all([countLink.boundingBox(),subjectLink.boundingBox()]);
        for(const rect of [count,headline])assert(rect.height>=44&&rect.x>=0&&rect.x+rect.width<=width+1);
        assert(count.y+count.height<=headline.y+1||headline.x+headline.width<=count.x+1,'The count and subject have separate tap targets');
        if(width===1365)assert.equal((await cards.first().boundingBox()).y,(await cards.last().boundingBox()).y,'The two report cards share a desktop row');
      }
      const inquiryLink=cards.locator('a[href*="filter=inquiries&item="]');
      await inquiryLink.focus();await page.keyboard.press('Enter');
      await list.getByRole('button',{name:'Mark complete: Session question'}).waitFor();
      assert.equal(await rows.count(),1);
      await page.goBack();await page.locator('#panel-home').waitFor();
      await countLink.click();await page.locator('#report-search').fill('does not match');
      await openDestination(page,'home');await subjectLink.click();
      assert.equal(await page.locator('#report-search').inputValue(),'');
      assert.equal(new URL(page.url()).hash,itemRoute);
      async function checkExact(){
        await list.getByRole('button',{name:'Mark complete: '+subject}).waitFor();
        assert.equal(await rows.count(),1);
        assert.equal(await rows.locator('.report-subject').getAttribute('href'),latest.href,'An identical subject never opens the older source');
      }
      await checkExact();await page.reload();await checkExact();
      await page.goBack();await subjectLink.waitFor();
      // Activate the visible number itself, rather than another part of its link.
      await countLink.locator('.report-count').click();
      assert.equal(new URL(page.url()).hash,category);
      await page.waitForFunction(()=>document.querySelectorAll('#attention-groups .report-row').length===2);
      assert.equal(await page.locator('#report-filters [aria-pressed=true]').textContent(),'Registrations2');
      assert.deepEqual((await rows.locator('.report-subject').evaluateAll(nodes=>nodes.map(n=>n.href))).sort(),[older.href,latest.href].sort());
      await page.goBack();await subjectLink.click();await checkExact();
      reportItems.registrations=[older];
      await page.reload();await page.locator('#report-item-back').waitFor();
      await page.getByText('This report item is unavailable.',{exact:true}).waitFor();
      assert.equal(await rows.count(),0,'An unavailable target must not silently show the item with the same subject');
      await page.locator('#report-item-back').click();
      await list.getByRole('button',{name:'Mark complete: '+subject}).waitFor();
      assert.equal(await rows.locator('.report-subject').getAttribute('href'),older.href);
      assert.equal(f.context.pages().length,1);
      assert.equal(f.requests.filter(r=>r.payload?.completionToken||r.payload?.completed!==undefined).length,0,'Opening an item or its category only reads the reports');
      assert.deepEqual(f.errors,[]);
      await f.context.close();checks++;
    }
    {
      const subject='Upcoming coaching session',key='1ab2345c6789';
      const reportItems={inquiries:[{key,title:subject,status:'Awaiting reply',date:'2026-10-29'},
        {key:'2ab2345c6789',title:subject,status:'Awaiting reply',date:'2026-10-28'}]};
      const f=await fixture({role:'coach',homeQueues:true,personalInquiryInbox:true,openInquiry:false,roster:[],reportItems});
      try{
        const {page}=f,items=page.locator('#attention-groups'),category='#view=reports&filter=inquiries';
        await page.locator('#home-report-shortcuts a[href="'+category+'&item='+key+'"]').click();
        const original=items.getByRole('link',{name:subject,exact:true});
        await original.waitFor();assert.equal(await original.getAttribute('href'),'/workspace/api/coach-inquiry/'+key);
        assert.equal(await items.getByRole('button').count(),0,'Personal inquiries are read-only');
        await page.reload();await original.waitFor();
        await page.locator('#report-item-back').click();await page.waitForFunction(()=>document.querySelectorAll('#attention-groups .report-row').length===2);
        assert(f.requests.filter(r=>r.path.includes('/needs-attention/')).every(r=>r.path.endsWith('/inquiries')&&!r.payload?.completionToken));
        assert.deepEqual(f.errors,[]);checks++;
      }finally{await f.context.close();}
    }
    const clickSettings = async f => { if (await f.page.locator('body').evaluate(body => body.classList.contains('planner-focus-mode'))) { await f.page.locator('#planner-home').click(); if (await f.page.locator('body').evaluate(body => body.classList.contains('planner-focus-mode'))) return; } await openDestination(f.page, 'settings'); };
    const section = (f, name) => f.page.locator('#settings-navigation [data-settings-tab="' + name + '"]');
    const count = (f, suffix) => f.requests.filter(r => r.path.endsWith(suffix)).length;

    {
      const f=await fixture({hash:'#view=families',viewport:{width:390,height:844}});
      const {page}=f,reads=[],gate=Promise.withResolvers();
      const summary={...sampleRecord,playerProfiles:sampleRecord.playerProfiles.map(({attendance,...player})=>player)};
      for(const key of ['registrations','payments','bookings'])delete summary[key];
      await page.route('**/api/family',async route=>{
        const {view}=route.request().postDataJSON();
        reads.push(view||'history');
        if(view==='profile')return route.fulfill({json:{family:summary,historyDeferred:true}});
        if(reads.length===2)return route.fulfill({status:503,json:{error:'UNAVAILABLE'}});
        await gate.promise;
        return route.fulfill({json:{family:sampleRecord}});
      });
      try{
        await page.locator('#family-directory .family-choice').first().click();
        const profile=page.locator('#family-results'),toggle=profile.getByText('Family history',{exact:true});
        await profile.getByText('morgan@example.test').waitFor();
        assert.deepEqual(reads,['profile']);
        await toggle.click();await profile.getByRole('button',{name:'Retry history'}).click();
        await profile.getByText('Loading family history…').waitFor();
        await toggle.click();await toggle.click();gate.resolve();
        await profile.getByText(/EXAMPLE-001/).waitFor();await toggle.click();await toggle.click();
        assert.deepEqual(reads,['profile','history','history']);assert.deepEqual(f.errors,[]);
      }finally{gate.resolve();await f.context.close();}
      checks++;
    }

    {
      const familyUrl='https://airtable.com/app00000000000001/tbl00000000000003/'+rid(50);
      const roster=[{...sessions[0],issues:[{player:'Jamie',reason:'Parent email missing',action:{label:'Review family contact',href:familyUrl}}]}];
      const f=await fixture({followups:true,roster});
      await f.page.getByRole('button',{name:/Review roster details.*Parent email missing/}).click();
      assert.equal(await f.page.getByRole('link',{name:'Review family contact'}).getAttribute('href'),familyUrl);
      await f.page.locator('#report-open').click();
      await f.page.goBack();
      await f.page.getByRole('link',{name:'Review family contact'}).waitFor();
      await openDestination(f.page,'home');
      await f.page.locator('#home-registration-review').click();
      assert.equal(await f.page.locator('#roster-review-type').inputValue(),'registrations');
      assert.equal(await f.page.getByRole('link',{name:'Review booking · Sample booking'}).getAttribute('href'),'https://airtable.com/app00000000000001/tbl00000000000002/'+rid(40));
      assert.equal(await f.page.locator('#report-mail').isVisible(),false);
      assert.deepEqual(f.errors,[]); await f.context.close(); checks++;
    }
    await require('./coach-navigation-load-cases.cjs')(fixture); checks++;
    await require('./coach-books-ui-cases.cjs')(fixture); checks++;

    {
      const f=await fixture({homeQueues:true,hash:'#view=reports',viewport:{width:390,height:844}});
      const {page}=f,subject=page.getByRole('link',{name:'Session question'});
      const refresh=page.locator('#attention-refresh'),action=page.getByRole('button',{name:'Mark complete: Session question'});
      await action.click({trial:true});
      let release;
      const held=new Promise(resolve=>release=resolve);
      await page.route('**/needs-attention/inquiries',async route=>{
        await held;
        await route.fulfill({status:503,contentType:'application/json',body:'{}'});
      });
      await refresh.click();
      await subject.waitFor();assert(await action.isDisabled());
      assert.equal(await page.locator('#attention-status').innerText(),'Updating reports…');
      await subject.focus();release();
      await page.getByText(/Couldn’t update Inquiries/).waitFor();
      assert(await subject.evaluate(el=>el===document.activeElement),'The focused report survives the background check');
      assert(await action.isDisabled());
      await page.unroute('**/needs-attention/inquiries');await refresh.click();
      await action.click({trial:true});assert(await page.locator('#attention-status').isHidden());
      await page.route('**/needs-attention/inquiries',route=>route.fulfill({status:403,contentType:'application/json',body:'{}'}));
      await refresh.click();await subject.waitFor({state:'hidden'});
      await page.unroute('**/needs-attention/inquiries');
      const pages=[];
      await page.route('**/needs-attention/inquiries',route=>{
        const input=route.request().postDataJSON();pages.push(input);
        const saved={title:'Returned inquiry',completionToken:'restored',completed:false,reopened:true};
        return route.fulfill({json:input.history?{items:[saved],next:null}:{items:[],resolved:[],next:null,firstHistory:{items:[],next:'more-history'}}});
      });
      await refresh.click();await page.locator('#attention-groups').getByText('Returned inquiry',{exact:true}).waitFor();
      assert.deepEqual(pages,[{cursor:''},{cursor:'more-history',history:true}]);
      assert.deepEqual(f.errors,[]);await f.context.close();checks++;
    }
    {
      const f=await fixture({hash:'#view=settings',viewport:{width:390,height:844}});
      const {page}=f;
      let release,requests=0;
      const held=new Promise(resolve=>release=resolve);
      await page.route('**/api/audit',async route=>{requests++;await held;await route.fallback();});
      await section(f,'activity').click();await page.getByText('Loading recent activity…').waitFor();
      await clickSettings(f);await section(f,'activity').click();release();
      await page.getByText('plan updated',{exact:true}).waitFor();assert.equal(requests,1);
      await page.unroute('**/api/audit');
      await page.route('**/api/audit',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));
      await clickSettings(f);await section(f,'activity').click();
      await page.getByText('Couldn’t refresh. Showing the last checked recent activity.').waitFor();
      assert(await page.getByText('plan updated',{exact:true}).isVisible());
      await page.unroute('**/api/audit');await page.getByRole('button',{name:'Retry activity'}).click();
      await page.locator('#activity-read-status').waitFor({state:'hidden'});
      await page.route('**/api/audit',route=>route.fulfill({status:403,contentType:'application/json',body:'{}'}));
      await clickSettings(f);await section(f,'activity').click();
      await page.getByText('Access to recent activity is unavailable.').waitFor();
      assert(await page.getByText('plan updated',{exact:true}).isHidden());
      assert.deepEqual(f.errors,[]);await f.context.close();checks++;
    }

    for (const role of ['owner', 'admin', 'coach']) {
      const f = await fixture({ role }); await clickSettings(f);
      assert.equal(await f.page.locator('#panel-settings').isVisible(), true);
      assert.equal(await f.page.locator('#nav-ledger').isHidden(), true, 'Unconfigured workspaces hide the native ledger');
      assert.deepEqual(await f.page.locator('#navigation button[data-tab]').evaluateAll(buttons=>buttons.map(button=>button.dataset.tab)), ['home','plan','books','profiles','assessments','library','families','ledger','attention','settings','coaches'], 'Player Assessments follows Player profiles and Coaching team stays last');
      assert.equal(await f.page.locator('#navigation [data-tab="coaches"]').isVisible(), role !== 'coach', 'Coaching team is restricted to full-access roles');
      assert.equal(await f.page.locator('#navigation [data-tab="team"],#navigation [data-tab="activity"],#navigation [data-tab="legacy"]').count(), 0);
      assert.equal(await f.page.locator('#profile-name').innerText(), 'Fictional ' + role);
      assert.equal(await f.page.locator('#profile-email').innerText(), 'fictional-' + role + '@example.test');
      assert.match(await f.page.locator('#profile-role').innerText(), role === 'admin' ? /admin/i : new RegExp(role, 'i'));
      assert(!(await f.page.locator('#profile-role').innerText()).includes('\uFFFD'), 'Role labels have no broken character encoding');
      assert.equal(await f.page.locator('#profile-name input,#profile-email input').count(), 0, 'Identity is not a misleading editable form');
      assert.equal(await f.page.locator('#session-toolbar').isVisible(), false);
      assert.equal(count(f, '/users') + count(f, '/audit') + count(f, '/legacy-notes'), 0, 'Profile does not read administrative data');
      assert.equal(await section(f, 'team').isVisible(), role === 'owner');
      assert.equal(await section(f, 'activity').isVisible(), role !== 'coach');
      assert.equal(await section(f, 'legacy').isVisible(), role !== 'coach');
      if (role === 'owner') {
        await section(f, 'team').click(); await f.page.waitForFunction(() => document.getElementById('user-list').textContent.includes('Fictional owner'));
        assert.equal(await f.page.locator('#panel-team').isVisible(), true); assert.equal(await f.page.locator('#session-toolbar').isVisible(), false); assert.equal(count(f, '/users'), 1);
      } else {
        await section(f, 'team').evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        assert.equal(await f.page.locator('#panel-team').isVisible(), false); assert.equal(count(f, '/users'), 0, 'Hidden owner navigation cannot grant access');
      }
      if (role !== 'coach') {
        await section(f, 'activity').click(); await f.page.waitForFunction(() => document.getElementById('activity-list').textContent.includes('plan updated'));
        assert.equal(await f.page.locator('#session-toolbar').isVisible(), false); assert.equal(count(f, '/audit'), 1);
        await section(f, 'legacy').click(); assert.equal(count(f, '/legacy-notes'), 0, 'Legacy import stays explicitly loaded');
        await f.page.locator('#load-legacy').click(); await f.page.waitForFunction(() => document.getElementById('legacy-list').textContent.includes('No written'));
      } else {
        for (const tab of ['activity', 'legacy']) await section(f, tab).evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        assert.equal(count(f, '/audit') + count(f, '/legacy-notes'), 0); assert.equal(await f.page.locator('#panel-settings').isVisible(), true);
      assert.equal(await f.page.locator('#nav-ledger').isHidden(), true, 'Unconfigured workspaces hide the native ledger');
      }
      assert.deepEqual(f.errors, []); checks++; await f.context.close();
    }

    {
      const base = sessions[0], sibling = sessions[1].players[0];
      const slot = (n,date,extra={}) => ({...base, id:rid(n), date, time:'3:45–5:15 PM', location:'Connaught Park', programId:rid(600), ...extra});
      const roster = [
        slot(1,'2026-11-04',{players:[...base.players,sibling]}), slot(2,'2026-11-11'),
        slot(3,'2026-11-06'), slot(4,'2026-11-08',{time:'9:00–10:30 AM',location:'Kitsilano Turf'}),
        slot(5,'2026-12-21',{label:'Winter Camp',programId:null}), slot(6,'2026-12-22',{label:'Winter Camp',programId:null,players:[sibling]}),
        slot(7,'2026-12-28',{label:'Winter Camp',programId:null,players:[]}),
        slot(8,'2026-11-20',{proD:true,programId:null,location:'Kitsilano Turf',time:'12:00–3:00 PM'})
      ];
      const families = [sampleFamilies[0],{id:rid(51),name:'Unplaced family',playerIds:[]}];
      let releaseLinks,reportRequest,attempts=0;
      const requested=new Promise(resolve=>{reportRequest=resolve;});
      const f = await fixture({roster,families,familyReads:async namesOnly=>{
        if(namesOnly)return;
        if(++attempts===1){reportRequest();await new Promise(resolve=>{releaseLinks=resolve;});return {status:503,json:{message:'Could not load player links.'}};}
      }});
      await openDestination(f.page,'families');
      await f.page.locator('.families-grid .family-choice').first().waitFor();
      assert.equal(count(f,'/families'),1);
      await f.page.getByRole('button',{name:'By session'}).click();
      await requested;
      await f.page.getByRole('button',{name:'List',exact:true}).click();
      await f.page.locator('.families-list .family-choice').first().waitFor();
      const failed=f.page.waitForResponse(response=>response.url().endsWith('/families')&&response.status()===503);
      releaseLinks();await failed;
      assert(await f.page.locator('.families-list .family-choice').first().isVisible());
      assert.equal(await f.page.locator('#family-status').textContent(),'');
      await f.page.getByRole('button',{name:'By session'}).click();
      const sections = f.page.locator('.family-session');
      await sections.first().waitFor();
      const headings = await sections.locator('summary').allTextContents();
      assert.equal(count(f,'/families'),3,'Grid/List share names; only the first By session request and its retry need links');
      assert.deepEqual(headings,[
        'Wednesday · 3:45–5:15 PM · Connaught Park1 family','Friday · 3:45–5:15 PM · Connaught Park1 family',
        'Sunday · 9:00–10:30 AM · Kitsilano Turf1 family','Winter Camp — Week 11 family','Winter Camp — Week 20 families',
        'Pro-D Camp · Nov 20, 2026 · Kitsilano Turf1 family','No linked session1 family'
      ]);
      for (const width of [390,320]) {
        await f.page.setViewportSize({width,height:900});
        assert(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (width === 390) {
          await sections.first().locator('summary').click();
          fs.mkdirSync('outputs',{recursive:true});
          await f.page.locator('#family-directory').screenshot({path:'outputs/families-by-session-mobile.png'});
          await sections.first().locator('summary').click();
        }
      }
      for (const idx of [0,1,2,3,5]) {
        await sections.nth(idx).locator('summary').click();
        assert.deepEqual(await sections.nth(idx).locator('.family-choice').allTextContents(),[sampleFamilies[0].name]);
      }
      await sections.nth(4).locator('summary').click();
      assert(await sections.nth(4).getByText('No linked families yet.').isVisible());
      await sections.first().locator('.family-choice').click();
      await f.page.getByText('Family history',{exact:true}).click();
      await f.page.getByText('Alex · Camp').waitFor();
      assert.deepEqual(f.errors,[]); await f.context.close(); checks++;
    }
    {
      const linked={id:rid(50),name:'Jamie Example',needsParentName:true,playerIds:[rid(101)]};
      const unlinked={id:rid(102),name:'Alex Example',needsParentName:true,unlinkedPlayer:true,playerIds:[rid(102)]};
      const registryOnly={...unlinked,id:rid(111),playerIds:[rid(111)]};
      const roster=sessions.map(session=>({...session,players:session.players.map(player=>
        player.playerId===unlinked.id?{...player,name:unlinked.name}:player)}));
      const f=await fixture({role:'admin',familyAccess:true,families:[linked,unlinked,registryOnly],roster,
        registeredPlayers:[{id:registryOnly.id,name:registryOnly.name}],viewport:{width:320,height:750}});
      const {page}=f, directory=page.locator('#family-directory');
      const profileHash=player=>'#view=profiles&player='+player.id;
      async function checkProfile(tab,player){
        const detail=tab.locator('#player-profile-detail');
        await detail.getByRole('heading',{name:player.name,exact:true}).waitFor();
        if(player===registryOnly)await detail.getByText('No sessions on the current roster.',{exact:true}).waitFor();
        else assert.equal(await detail.locator('#profile-registered-sessions').getAttribute('data-player-id'),player.id);
        assert.equal(new URL(tab.url()).hash,profileHash(player));
      }
      await openDestination(page,'families');
      for(const mode of ['Grid','List','By session']){
        await page.getByRole('button',{name:mode,exact:true}).click();
        if(mode==='By session'){
          await directory.locator('.family-session summary').first().waitFor();
          const closed=directory.locator('.family-session:not([open]) summary');
          while(await closed.count())await closed.first().click();
        }
        await directory.getByRole('link',{name:linked.name,exact:true}).first().waitFor();
        for(const player of [unlinked,registryOnly]){
          const link=directory.locator('a[href="'+profileHash(player)+'"]').first();
          await link.waitFor();
          assert.equal((await link.innerText()).trim(),player.name);
        }
        assert.equal(await directory.getByRole('button',{name:/add parent name/i}).count(),0);
        assert.equal(await directory.getByLabel('Parent or guardian name').count(),0);
        const target=mode==='List'?unlinked:registryOnly;
        const link=directory.locator('a[href="'+profileHash(target)+'"]').first();
        if(mode==='Grid'){
          const nextTab=f.context.waitForEvent('page');
          await link.click({button:'middle'});
          const tab=await nextTab;
          await checkProfile(tab,target);
          await tab.close();
        }
        if(mode==='List')await link.press('Enter');
        else await link.click();
        await checkProfile(page,target);
        if(mode==='Grid'){
          await f.context.route('**/registered-players',route=>route.fulfill({status:503,json:{error:'Temporarily unavailable'}}),{times:1});
          await page.reload();
          await page.getByRole('button',{name:'Retry loading profile'}).click();
          await checkProfile(page,target);
        }
        if(mode==='List')await page.locator('#profile-back').click();
        else await page.goBack();
        await page.locator('#panel-families').waitFor();
        await directory.locator('a[href="#view=families&family='+linked.id+'"]').first().waitFor({state:'attached'});
        assert.equal(new URL(page.url()).hash,'#view=families');
        assert.equal(count(f,'/family'),0);
      }
      await page.getByRole('button',{name:'Grid',exact:true}).click();
      await directory.getByRole('link',{name:linked.name,exact:true}).first().click();
      await page.getByText('Family history',{exact:true}).waitFor();
      assert.equal(f.requests.findLast(request=>request.path.endsWith('/family')).payload.familyId,linked.id);
      assert.equal(count(f,'/family-parent-name'),0);
      assert.deepEqual(f.errors,[]);await f.context.close();checks++;

      const limited=await fixture({role:'coach',roster,hash:profileHash(registryOnly)});
      await limited.page.getByRole('heading',{name:'This player profile is unavailable.'}).waitFor();
      assert.equal(await limited.page.locator('#player-profile-detail').getByRole('heading',{name:registryOnly.name,exact:true}).count(),0);
      await limited.page.goto(origin+'/workspace'+profileHash(unlinked));
      await checkProfile(limited.page,unlinked);
      assert.equal(await limited.page.getByRole('button',{name:'Link to family',exact:true}).count(),0);
      assert.equal(count(limited,'/registered-players'),0);
      assert.equal(count(limited,'/families'),0);
      assert.deepEqual(limited.errors,[]);await limited.context.close();checks++;
    }
    {
      const player={id:rid(790),name:'New fixture player',familyId:null};
      const existing={id:rid(791),name:'New fixture parent',playerIds:[]};
      const newFamily={id:rid(792),name:'Another fixture parent',playerIds:[]};
      const unlinkedPlayer={id:rid(794),name:'Existing unlinked player',familyId:null};
      const firstPlayer={id:rid(795),name:'Unlinked player chosen when creating a family',familyId:null};
      const registeredPlayers=[unlinkedPlayer,firstPlayer], families=[existing];
      const {context,page,errors}=await fixture({hash:'#view=profiles',registeredPlayers,families});
      let firstId, writes=0;
      const linkedPlayer={id:rid(793),name:'Player created from family',familyId:newFamily.id};
      let familyPhone='';
      const familyEmail='family@example.test', initialPhone='604-555-0129';
      await context.route('**/api/directory/create',route=>{
        const {id,kind,name,familyId}=route.request().postDataJSON();
        if(familyId){
          assert.equal(kind,'player');assert.equal(familyId,newFamily.id);assert.equal(name,linkedPlayer.name);
          registeredPlayers.push(linkedPlayer);
          return route.fulfill({json:{record:linkedPlayer}});
        }
        if(kind==='family'){
          assert.equal(name,newFamily.name);
          const {email,phone}=route.request().postDataJSON();
          assert.equal(email,familyEmail);assert.equal(phone,initialPhone);
          assert.equal(route.request().postDataJSON().playerId,firstPlayer.id);
          firstPlayer.familyId=newFamily.id;
          familyPhone=phone;families.push(newFamily);
          return route.fulfill({json:{record:newFamily}});
        }
        assert.equal(name,player.name);
        if(++writes===1){
          firstId=id;registeredPlayers.push(player);
          return route.abort('failed');
        }
        assert.equal(id,firstId);
        return route.fulfill({json:{record:player}});
      });
      await context.route('**/api/family-parent-name',route=>{
        const payload=route.request().postDataJSON();
        assert.equal(payload.playerId,player.id);assert.equal(payload.guardianName,existing.name);
        assert.equal(payload.email,'new-parent@example.test');assert.equal(payload.phone,'604-555-0125');
        if(!payload.existingFamilyId)return route.fulfill({status:409,json:{error:'PARENT_FAMILY_CHOICE_REQUIRED',candidates:[{...existing,players:[]}]}});
        assert.equal(payload.existingFamilyId,existing.id);
        player.familyId=existing.id;
        return route.fulfill({json:{family:existing}});
      });
      await context.route('**/api/families/link-player',route=>{
        assert.deepEqual(route.request().postDataJSON(),{playerId:unlinkedPlayer.id,familyId:newFamily.id});
        unlinkedPlayer.familyId=newFamily.id;
        return route.fulfill({json:{playerId:unlinkedPlayer.id,familyId:newFamily.id}});
      });
      await context.route('**/api/family',route=>{
        assert.equal(route.request().postDataJSON().familyId,newFamily.id);
        return route.fulfill({json:{family:{name:newFamily.name,guardian:newFamily.name,email:familyEmail,phone:familyPhone,playerProfiles:registeredPlayers.filter(row=>row.familyId===newFamily.id)}}});
      });
      await context.route('**/api/family-contact',route=>{
        const input=route.request().postDataJSON();
        assert.deepEqual(input,{
          familyId:newFamily.id,playerId:linkedPlayer.id,
          expected:{name:newFamily.name,email:familyEmail,phone:initialPhone},
          contact:{name:newFamily.name,email:familyEmail,phone:'604-555-0130'}
        });
        familyPhone=input.contact.phone;
        return route.fulfill({json:{saved:true}});
      });
      const add=page.locator('#player-create');
      await add.getByText('Add player',{exact:true}).click();
      await add.getByLabel('Player name').fill(player.name);
      const create=add.getByRole('button',{name:'Create player'});
      await create.click();
      await add.locator('[role=status]').filter({hasText:/fetch|load|network/i}).waitFor();
      await create.click();
      const card=page.locator('#player-profile-detail');
      await card.getByRole('heading',{name:player.name,exact:true}).waitFor();
      await card.getByText('Add parent',{exact:true}).click();
      await card.getByLabel('Parent or guardian name').fill(existing.name);
      await card.getByLabel('Email (optional)').fill('new-parent@example.test');
      await card.getByLabel('Phone (optional)').fill('604-555-0125');
      const save=card.getByRole('button',{name:'Save parent'});
      await save.click();
      await card.getByLabel('Family for this player').selectOption(existing.id);
      await save.click();
      await card.getByRole('link',{name:'Open family profile'}).waitFor();
      await openDestination(page,'families');
      const familyForm=page.locator('#family-create');
      await familyForm.getByText('Add family',{exact:true}).click();
      await familyForm.getByLabel('Parent or guardian name').fill(newFamily.name);
      await familyForm.getByLabel('Email (optional)').fill(familyEmail);
      await familyForm.getByLabel('Phone (optional)').fill(initialPhone);
      await familyForm.getByText('Add a player (optional)',{exact:true}).click();
      await familyForm.getByLabel('Search players').fill(firstPlayer.name);
      await familyForm.getByRole('button',{name:'Select '+firstPlayer.name}).click();
      await familyForm.getByRole('button',{name:'Create family'}).click();
      await page.getByRole('heading',{name:newFamily.name,exact:true}).waitFor();
      const familyProfile=page.locator('#family-results');
      await familyProfile.getByText(familyEmail,{exact:true}).waitFor();
      await familyProfile.getByText(initialPhone,{exact:true}).waitFor();
      await familyProfile.getByRole('link',{name:firstPlayer.name,exact:true}).waitFor();
      await familyProfile.getByText('Add player',{exact:true}).click();
      const familyPlayerName=familyProfile.getByLabel('Player name'), createPlayer=familyProfile.getByRole('button',{name:'Create player'});
      await familyPlayerName.fill(player.name);
      await familyProfile.getByText('Linked to another family · open profile to move').waitFor();
      assert(await createPlayer.isDisabled());
      await familyPlayerName.fill(unlinkedPlayer.name);
      const linkPlayer=familyProfile.getByRole('button',{name:'Link '+unlinkedPlayer.name});
      await linkPlayer.waitFor();
      assert(await createPlayer.isDisabled());
      await linkPlayer.click();
      await familyProfile.getByRole('heading',{name:unlinkedPlayer.name,exact:true}).waitFor();
      await familyProfile.getByText('Add player',{exact:true}).click();
      await familyPlayerName.fill(linkedPlayer.name);
      await familyProfile.getByRole('button',{name:'Create player'}).click();
      await familyProfile.getByRole('heading',{name:linkedPlayer.name,exact:true}).waitFor();
      assert.equal(new URL(page.url()).hash,'#view=families&family='+newFamily.id);
      await familyProfile.getByRole('link',{name:linkedPlayer.name,exact:true}).click();
      await card.getByText('Edit family contact',{exact:true}).click();
      const phone=card.getByLabel('Phone',{exact:true});
      await phone.fill('604-555-0130');
      await card.getByRole('button',{name:'Save contact'}).click();
      await card.getByText('Family contact saved.').waitFor();
      await page.goto(origin+'/workspace#view=families&family='+newFamily.id);
      await familyProfile.getByText('604-555-0130',{exact:true}).waitFor();
      const additionalFamily={id:rid(796),name:'Guardian of new player'};
      const additionalPlayer={id:rid(797),name:'Brand new fixture player',familyId:additionalFamily.id};
      await context.route('**/api/directory/create',route=>{
        const payload=route.request().postDataJSON();
        assert.equal(payload.kind,'family');assert.equal(payload.name,additionalFamily.name);
        assert.equal(payload.newPlayerName,additionalPlayer.name);assert.equal(payload.playerId,undefined);
        return route.fulfill({json:{record:additionalFamily}});
      });
      await context.route('**/api/family',route=>{
        assert.equal(route.request().postDataJSON().familyId,additionalFamily.id);
        return route.fulfill({json:{family:{name:additionalFamily.name,playerProfiles:[additionalPlayer]}}});
      });
      await page.locator('#family-back').click();
      await familyForm.getByText('Add family',{exact:true}).click();
      await familyForm.getByLabel('Parent or guardian name').fill(additionalFamily.name);
      await familyForm.getByText('Add a player (optional)',{exact:true}).click();
      await familyForm.getByLabel('Search players').fill(additionalPlayer.name);
      await familyForm.getByRole('button',{name:'Use as a new player'}).click();
      await familyForm.getByRole('button',{name:'Create family'}).click();
      await familyProfile.getByRole('link',{name:additionalPlayer.name,exact:true}).waitFor();
      assert.deepEqual(errors,[]);await context.close();checks++;
    }

    {
      const player={id:rid(111),name:'Alex Example',familyId:null};
      const orphan={id:player.id,name:player.name,unlinkedPlayer:true,playerIds:[player.id]};
      const families=[{id:rid(50),name:'Casey Example',playerIds:[]},{id:rid(51),name:'Casey Example',playerIds:[rid(103)]},orphan];
      const options=families.slice(0,2).map(({id,name},i)=>({id,name,hint:i?'casey.second@example.test':'casey.first@example.test'}));
      const disputed={id:rid(112),name:'Taylor Example',familyId:null,familyLinkUnavailable:true};
      const books=[{playerId:player.id,playerName:player.name,familyId:rid(51),familyName:'Previous household',
        bookingId:rid(77),sessionId:rid(1),sessionLabel:'Friday training',date:'2026-10-23',scope:'session',
        status:'due',amountCharged:50,amountPaid:20,amountOutstanding:30,amountDue:30,amountUpcoming:0}];
      const f=await fixture({families,books,registeredPlayers:[player,disputed],viewport:{width:390,height:800}});
      const {page,context}=f, writes=[];
      let listReads=0, finishSave, sharedReceipt=true;
      const holdSave=new Promise(resolve=>{finishSave=resolve;});
      await context.route('**/families/link-options',route=>{
        listReads++;
        return route.fulfill({json:{families:options}});
      });
      await context.route('**/families/link-player',async route=>{
        assert.equal(route.request().method(),'POST');
        assert.ok(route.request().headers()['x-csrf-token']);
        const target=route.request().postDataJSON();
        assert.equal(target.playerId,player.id);
        if(writes.length<2)assert.deepEqual(target,{playerId:player.id,familyId:rid(51)});
        else assert.equal(target.expectedFamilyId,player.familyId);
        if(target.transferFinances && sharedReceipt){
          sharedReceipt=false;
          return route.fulfill({status:409,json:{error:'FAMILY_TRANSFER_REVIEW',message:'Review this receipt before moving the player.',
            issues:[{kind:'payment',reference:'Friday receipt',amount:45,reason:'This receipt also covers a sibling.'}]}});
        }
        writes.push(target);
        if(writes.length===1)return route.fulfill({status:503,json:{message:'The family link could not be confirmed. Try again.'}});
        await holdSave;
        player.familyId=target.familyId;
        for(const family of families.slice(0,2))family.playerIds=family.playerIds.filter(id=>id!==player.id);
        if(target.familyId){
          families.find(family=>family.id===target.familyId).playerIds.push(player.id);
          if(families.includes(orphan))families.splice(families.indexOf(orphan),1);
        }else families.push(orphan);
        if(target.transferFinances)Object.assign(books[0],{familyId:target.familyId,familyName:'Correct household'});
        return route.fulfill({json:{playerId:player.id,familyId:target.familyId,...(target.transferFinances&&{transferred:{bookings:1,payments:1}})}});
      });
      await context.route('**/api/family',async route=>{
        assert.equal(route.request().postDataJSON().familyId,rid(51));
        const members=[{name:'Rowan'}];if(player.familyId===rid(51))members.push({name:player.name});
        return route.fulfill({json:{family:{name:'Casey Example',playerProfiles:members}}});
      });
      const directory=page.locator('#family-directory'), orphanHref='#view=profiles&player='+player.id;
      await openDestination(page,'families');
      const familyTab=await context.newPage();
      await familyTab.goto(origin+'/workspace#view=families&family='+rid(51));
      await familyTab.locator('#family-results').getByRole('heading',{name:'Rowan'}).waitFor();
      await directory.getByRole('link',{name:player.name,exact:true}).click();
      const detail=page.locator('#player-profile-detail'), choose=detail.getByRole('button',{name:'Link to family',exact:true});
      await choose.waitFor();assert.equal(listReads,0);
      await choose.click();
      const search=detail.getByRole('searchbox'), select=detail.getByRole('combobox',{name:'Existing family'}), save=detail.getByRole('button',{name:'Save family link'});
      await select.locator('option').filter({hasText:'casey.second@example.test'}).waitFor({state:'attached'});
      assert.equal(await select.inputValue(),''); assert(await save.isDisabled());
      await select.selectOption(rid(50)); await detail.getByRole('button',{name:'Cancel',exact:true}).click();
      assert.equal(writes.length,0);
      await choose.click();await search.fill('second');
      await select.selectOption(rid(51));
      await save.click();await detail.getByText('The family link could not be confirmed. Try again.').waitFor();
      assert.equal(await select.inputValue(),rid(51));assert.equal(player.familyId,null);
      await save.click();await detail.getByText('Saving family link…').waitFor();assert(await save.isDisabled());
      finishSave();
      const openFamily=detail.getByRole('link',{name:'Open family profile'});
      await openFamily.waitFor();assert.equal(await openFamily.getAttribute('href'),'#view=families&family='+rid(51));
      await familyTab.locator('#family-results').getByRole('heading',{name:player.name,exact:true}).waitFor();
      await page.locator('#profile-back').click();
      await directory.locator('a[href="#view=families&family='+rid(51)+'"]').waitFor();
      assert.equal(await directory.locator('a[href="'+orphanHref+'"]').count(),0);
      await page.goto(origin+'/workspace'+orphanHref);await openFamily.waitFor();assert.equal(await choose.count(),0);
      await openFamily.click();await page.locator('#family-results').getByRole('heading',{name:player.name,exact:true}).waitFor();
      await page.goBack();await openFamily.waitFor();
      const move=detail.getByRole('button',{name:'Move to another family',exact:true}),unlink=detail.getByRole('button',{name:'Unlink from family',exact:true});
      const editorTab=await context.newPage();await editorTab.goto(origin+'/workspace'+orphanHref);
      await editorTab.getByRole('button',{name:'Unlink from family',exact:true}).click();
      const staleConfirm=editorTab.getByRole('button',{name:'Confirm unlink',exact:true});
      await staleConfirm.waitFor();
      const booksTab=await context.newPage(),overviewTab=await context.newPage();
      await booksTab.goto(origin+'/workspace#view=books');await booksTab.locator('#books-list').getByText('Previous household',{exact:true}).first().waitFor();
      await overviewTab.goto(origin+'/workspace#view=home');await overviewTab.locator('#home-unpaid-list a[href="#view=books&balance=family-'+rid(51)+'"]').waitFor();
      await move.click();
      const movePlayer=detail.getByRole('button',{name:'Move player',exact:true});
      await select.locator('option[value="'+rid(50)+'"]').waitFor({state:'attached'});
      assert.equal(await select.locator('option[value="'+rid(51)+'"]').count(),0);
      assert.equal(await select.inputValue(),'');assert(await movePlayer.isDisabled());
      await select.selectOption(rid(50));await detail.getByRole('button',{name:'Cancel',exact:true}).click();
      assert.equal(writes.length,2);await move.click();await select.selectOption(rid(50));await movePlayer.click();
      await detail.getByText('This receipt also covers a sibling.',{exact:true}).waitFor();
      assert.match(await detail.locator('.family-transfer-review li').innerText(),/Friday receipt.*45\.00/);
      assert.equal(await detail.getByRole('link',{name:'Review this family in Books'}).getAttribute('href'),'#view=books&balance=family-'+rid(51));
      assert.equal(player.familyId,rid(51));assert.equal(writes.length,2);
      await movePlayer.click();
      await detail.locator('a[href="#view=families&family='+rid(50)+'"]').waitFor();
      await detail.getByText(/1 booking and 1 payment moved/).waitFor();
      assert.deepEqual(writes[2],{playerId:player.id,expectedFamilyId:rid(51),familyId:rid(50),transferFinances:true});
      await booksTab.locator('#books-list').getByText('Correct household',{exact:true}).first().waitFor();
      await overviewTab.locator('#home-unpaid-list a[href="#view=books&balance=family-'+rid(50)+'"]').waitFor();
      await familyTab.locator('#family-results').getByRole('heading',{name:'Rowan'}).waitFor();
      await familyTab.locator('#family-results').getByRole('heading',{name:player.name}).waitFor({state:'hidden'});
      await familyTab.locator('#family-results').getByRole('heading',{name:'Rowan'}).waitFor();
      assert.equal(await familyTab.locator('#family-results').getByRole('heading',{name:player.name}).count(),0);
      await editorTab.locator('#player-profile-detail a[href="#view=families&family='+rid(50)+'"]').waitFor();
      assert.equal(await staleConfirm.count(),0,'A second tab cannot confirm an unlink from the former family');
      const confirmUnlink=detail.getByRole('button',{name:'Confirm unlink',exact:true});
      await unlink.click();await confirmUnlink.waitFor();await detail.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(writes.length,3);
      await unlink.click();await confirmUnlink.click();await choose.waitFor();
      assert.deepEqual(writes[3],{playerId:player.id,expectedFamilyId:rid(50),familyId:null});
      assert.equal(await openFamily.count(),0);
      await detail.getByRole('link',{name:'Open Families',exact:true}).click();await directory.locator('a[href="'+orphanHref+'"]').waitFor();
      await directory.locator('a[href="'+orphanHref+'"]').click();await choose.waitFor();
      await page.goto(origin+'/workspace#view=profiles&player='+disputed.id);
      await detail.getByRole('heading',{name:disputed.name,exact:true}).waitFor();
      assert.equal(await choose.count(),0);
      assert.equal(writes.length,4);assert.deepEqual(f.errors,[]);await context.close();checks++;
    }
    for (const [role, familyAccess] of [['coach',false],['admin',false],['admin',true],['owner',true]]) {
      const f = await fixture({ role, familyAccess });
      await openDestination(f.page,'home');
      assert.equal(await f.page.locator('#nav-families').isVisible(),familyAccess);
      assert.equal(await f.page.locator('#panel-families').isVisible(),false);
      assert.equal(count(f,'/families'),0);
      if (familyAccess) {
        await openDestination(f.page,'families');
        assert.equal(await f.page.locator('#page-title').innerText(),'Families');
        assert.equal(await f.page.locator('#nav-families').getAttribute('aria-current'),'page');
        await f.page.locator('.families-grid .family-choice').waitFor();
        await f.page.getByRole('button',{name:'List',exact:true}).click();
        await f.page.locator('.families-list .family-choice').waitFor();
        await f.page.getByRole('button',{name:'By session'}).click();
        await f.page.locator('.family-session summary').click();
        await f.page.locator('.family-session .family-choice').click();
        await f.page.getByText('Family history',{exact:true}).click();
        await f.page.getByText('Alex · Camp').waitFor();
        assert.match(await f.page.locator('#family-results').innerText(), /Verified receipts/);
        await openDestination(f.page,'attention');
        const done=f.page.getByRole('button',{name:'Mark complete: Session question'});
        await done.waitFor();
        await f.page.waitForFunction(()=>!document.querySelector('#attention-refresh').disabled);
        assert.deepEqual(await f.page.locator('.report-filter').allTextContents(),['Club items','Inquiries1']);
        await done.click();await f.page.getByText('Moved to completed.').waitFor();
        assert(await f.page.locator('#home-mail-summary').evaluate(button=>button.hidden));
        await f.page.locator('#attention-refresh').click();
        await f.page.getByRole('button',{name:'Completed',exact:true}).click();
        const reopen=f.page.getByRole('button',{name:'Reopen: Session question'});
        await reopen.waitFor();
        await f.page.getByRole('searchbox').fill('does not match');
        await f.page.getByText('No reports match your search.').waitFor();
        await f.page.getByRole('searchbox').fill('question');
        await reopen.click();await f.page.getByText('Moved to inbox.').waitFor();
        await f.page.locator('#report-open').click();await done.waitFor();
        await f.page.locator('#attention-refresh').click();await done.waitFor();
        assert.equal(await f.page.locator('#home-report-shortcuts .home-report-subject').textContent(),'Session question');
        await f.page.locator('#logout').click();
        await f.page.locator('#login').waitFor();
        assert.equal(await f.page.locator('#family-results').textContent(),'');
      }
      assert.deepEqual(f.errors,[]); await f.context.close();
      const direct=await fixture({role,familyAccess,hash:'#view=families'});
      if(familyAccess)await direct.page.locator('#family-directory .family-choice').waitFor();
      else await direct.page.waitForFunction(()=>location.hash!=='#view=families' && !document.getElementById('app').hidden);
      assert.equal(await direct.page.locator('#panel-families').isVisible(),familyAccess);
      assert.equal(count(direct,'/families'),familyAccess?1:0);
      assert.deepEqual(direct.errors,[]); await direct.context.close(); checks++;
    }
    {
      const f = await fixture({families:sampleFamilies});
      const page = f.page, directory = page.locator('#family-directory'), profile = page.locator('#family-results');
      await openDestination(page,'families');
      const gridCards = directory.locator('.families-grid .family-choice');
      await gridCards.first().waitFor();
      assert.deepEqual(await gridCards.allTextContents(),sampleFamilies.map(family=>family.name),'Cards show only the parent’s name');
      assert((await gridCards.evaluateAll(links=>links.map(link=>link.getBoundingClientRect().height))).every(height=>height>=44 && height<=48),'Single-line family cards stay compact and tappable');
      const listMode = page.getByRole('button',{name:'List',exact:true});
      await listMode.click();
      const choices = directory.locator('.families-list .family-choice');
      await choices.first().waitFor();
      assert.deepEqual(await choices.allTextContents(),sampleFamilies.map(family=>family.name));
      for (const width of [1365,390,320]) {
        await page.setViewportSize({width,height:950});
        await choices.first().hover();
        const [first,second,third] = await choices.evaluateAll(nodes=>nodes.map(node=>{
          const {left,top,right,height}=node.getBoundingClientRect();return {left,top,right,height};
        }));
        assert.equal(first.top,second.top,'Two families share the row at '+width);
        assert(second.left>=first.right && third.top>=first.top+first.height,'Rows have no overlap at '+width);
        assert.equal(first.left,third.left);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Family list fits at '+width);
        if(width!==320) {
          fs.mkdirSync('outputs',{recursive:true});
          await page.locator('#panel-families').screenshot({path:'outputs/families-list-'+(width===390?'mobile':'desktop')+'.png'});
        }
      }
      async function contrast(locator) {
        return locator.evaluate(el=>{
          const rgb=value=>value.match(/[\d.]+/g)?.map(Number);
          const luminance=values=>values.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((total,v,i)=>total+v*[.2126,.7152,.0722][i],0);
          const fg=rgb(getComputedStyle(el).color); let bg= [255,255,255];
          for(let ancestor=el;ancestor;ancestor=ancestor.parentElement){
            const parsed=rgb(getComputedStyle(ancestor).backgroundColor);
            if(parsed && (parsed.length===3 || parsed[3]===1)){bg=parsed;break;}
          }
          const values=[luminance(fg),luminance(bg)].sort((a,b)=>b-a);
          return (values[0]+.05)/(values[1]+.05);
        });
      }
      assert(await contrast(choices.first())>=4.5,'Hovered family name remains readable');
      assert(await contrast(listMode)>=4.5,'Selected list control remains readable');
      await page.setViewportSize({width:390,height:950});
      await choices.first().focus();await page.keyboard.press('Enter');
      await profile.getByText('Practised looking up before passing.').waitFor();
      const detailHash=new URL(page.url()).hash;
      assert.equal(detailHash,'#view=families&family='+rid(50));
      assert(await directory.isHidden());
      assert.equal(await page.locator('#page-title').innerText(),sampleRecord.name);
      const cards=profile.locator('.family-player');
      assert.match(await cards.nth(0).innerText(), /45\.00[\s\S]*0\.00[\s\S]*Paid to date/);
      assert.match(await cards.nth(1).innerText(), /15\.00[\s\S]*15\.00[\s\S]*Payment pending/);
      const past=profile.locator('details').filter({has:page.getByText('Family history',{exact:true})});
      assert(!(await profile.innerText()).includes('Wednesday practice'));
      await past.locator('summary').click();await past.getByText('Attendance records',{exact:true}).waitFor();
      const content=await profile.innerText();
      for(const text of ['Jamie','Alex','Coaching notes','Attendance records','Present','morgan@example.test','Verified receipts','EXAMPLE-001'])assert(content.includes(text),text+' appears on the family page');
      const ordered=['Players','Coaching notes','Contact information','Payments','Family history','Attendance records'];
      assert(ordered.every(title=>content.includes(title)),'Every section is labelled');
      assert.deepEqual(ordered.slice().sort((a,b)=>content.indexOf(a)-content.indexOf(b)),ordered);
      await page.locator('#desk-main').screenshot({path:'outputs/family-profile-mobile.png'});
      await page.setViewportSize({width:1365,height:950});
      await page.locator('#desk-main').screenshot({path:'outputs/family-profile-desktop.png'});
      await page.goBack(); await choices.first().waitFor();
      assert.equal(await listMode.getAttribute('aria-pressed'),'true');
      await choices.nth(1).click(); await profile.getByText('casey@example.test').waitFor();
      assert(!(await profile.innerText()).includes('Practised looking up before passing.'));
      await page.locator('#family-back').click(); await choices.nth(1).waitFor();
      await page.getByRole('button',{name:'Grid',exact:true}).click();
      await directory.getByRole('link',{name:/Morgan Sample/}).click();
      await profile.getByText('morgan@example.test').waitFor();
      await page.reload(); await profile.getByText('morgan@example.test').waitFor();
      assert.deepEqual(f.errors,[]); await f.context.close();
      const denied=await fixture({role:'coach',familyAccess:false,hash:detailHash});
      await denied.page.locator('#panel-home').waitFor();
      assert.equal(count(denied,'/family')+count(denied,'/families'),0);
      assert(await denied.page.locator('#panel-families').isHidden());
      assert.deepEqual(denied.errors,[]); await denied.context.close(); checks++;
    }
    const renamed = await fixture({ displayEmail: 'Renamed@example.test' });
    await clickSettings(renamed);
    assert.equal(await renamed.page.locator('#profile-email').innerText(), 'Renamed@example.test');
    assert.match(await renamed.page.locator('#identity').innerText(), /Renamed@example\.test/);
    await section(renamed, 'team').click();
    await renamed.page.getByText('Renamed@example.test · Owner · Active', { exact: true }).waitFor();
    assert.equal(renamed.state.profile.email, 'fictional-owner@example.test');
    assert.deepEqual(renamed.errors, []); checks++; await renamed.context.close();

    const p = await fixture();
    assert.equal(await p.page.locator('#home-notes,#go-notes').count(), 0, 'Overview no longer includes the recent-notes widget');
    await p.page.locator('#open-profile').click();
    await p.page.waitForLoadState('networkidle');
    const requestsBeforePreferences = p.requests.length;
    assert.equal(await p.page.locator('#preference-density,#preference-motion').count(), 0);
    const normalSize = await p.page.locator('.preference-preview p').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    await p.page.locator('#preference-text-size').selectOption('large');
    assert(await p.page.locator('.preference-preview p').evaluate(el => parseFloat(getComputedStyle(el).fontSize)) > normalSize, 'Reading size changes rendered text immediately');
    assert.equal(await p.page.locator('#note-body').evaluate(el => getComputedStyle(el).fontSize), '18px', 'The preference changes the actual note editor');
    await p.page.locator('#preference-session-view').selectOption('calendar');
    await p.page.locator('#preference-start').selectOption('plan');
    const stored = await p.page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    assert.deepEqual(stored, { start: 'plan', textSize: 'large', sessionView: 'calendar' });
    assert.equal(p.requests.length,requestsBeforePreferences,'Changing display preferences makes no network requests');
    await p.page.locator('#navigation [data-tab="home"]').click();
    assert.equal(await p.page.locator('#coaching-hub').getAttribute('data-coach-view'), 'calendar');
    assert.equal(await p.page.locator('#coaching-hub .coach-calendar').isVisible(), true);
    await p.page.locator('#navigation [data-tab="plan"]').click();
    assert.equal(await p.page.locator('#planner-session-browser').getAttribute('data-coach-view'), 'calendar');
    await p.page.reload(); await p.page.locator('#panel-plan').waitFor({ state: 'visible' });
    assert.equal(await p.page.locator('#planner-session-browser').getAttribute('data-coach-view'), 'calendar');
    assert.equal(await p.page.locator('#note-body').evaluate(el => getComputedStyle(el).fontSize), '18px'); checks++;
    await clickSettings(p); await p.page.locator('#preference-session-view').selectOption('list');
    await p.page.locator('#navigation [data-tab="home"]').click(); assert.equal(await p.page.locator('#coaching-hub').getAttribute('data-coach-view'), 'list');
    await p.page.locator('#navigation [data-tab="plan"]').click(); assert.equal(await p.page.locator('#planner-session-browser').getAttribute('data-coach-view'), 'list');
    await clickSettings(p); await p.page.locator('#reset-preferences').click();
    assert.equal(await p.page.locator('#preference-start').inputValue(), 'home');
    assert.equal(await p.page.locator('#preference-text-size').inputValue(), 'standard');
    assert.equal(await p.page.locator('#preference-session-view').inputValue(), 'grid');
    assert.equal(await p.page.locator('#planner-session-browser').getAttribute('data-coach-view'), 'grid');
    assert.equal(await p.page.locator('.preference-preview p').evaluate(el => parseFloat(getComputedStyle(el).fontSize)), normalSize);
    assert.equal(await p.page.evaluate(key => localStorage.getItem(key), key), null);
    await p.page.locator('#copy-workspace-link').click(); assert.equal(await p.page.evaluate(() => fixtureCopied), origin + '/workspace');
    await p.page.goto(origin + '/workspace'); await p.page.locator('#panel-home').waitFor({ state: 'visible' }); assert.deepEqual(p.errors, []); checks++;
    for (const start of ['profiles', 'library']) {
      await clickSettings(p); await p.page.locator('#preference-start').selectOption(start);
      await p.page.goto(origin + '/workspace'); await p.page.locator('#panel-' + start).waitFor({ state: 'visible' });
    }
    assert.deepEqual(p.errors, []); checks++; await p.context.close();

    for (const stored of ['{broken', JSON.stringify({ start: 'team', textSize: 'anything', sessionView: 'all', owner: true })]) {
      const bad = await fixture({ role: 'coach', stored }); assert.equal(await bad.page.locator('#panel-home').isVisible(), true);
      await clickSettings(bad); assert.equal(await bad.page.locator('#preference-text-size').inputValue(), 'standard'); assert.equal(await bad.page.locator('#preference-session-view').inputValue(), 'grid'); assert.deepEqual(bad.errors, []); await bad.context.close();
    }
    const legacy = await fixture({ stored: JSON.stringify({start:'attendance',density:'compact',reduceMotion:true}) });
    assert.equal(await legacy.page.locator('#panel-plan').isVisible(), true, 'Old attendance startup setting migrates to Training groups');
    await clickSettings(legacy); assert.equal(await legacy.page.locator('#preference-start').inputValue(), 'plan'); assert.equal(await legacy.page.locator('#preference-text-size').inputValue(), 'standard'); assert.deepEqual(legacy.errors, []); await legacy.context.close();
    const blocked = await fixture({ deniedStorage: true }); await clickSettings(blocked); await blocked.page.locator('#preference-text-size').selectOption('large');
    assert.equal(await blocked.page.locator('#note-body').evaluate(el => getComputedStyle(el).fontSize), '18px'); assert.match(await blocked.page.locator('#preferences-status').innerText(), /Applied for this visit/); assert.deepEqual(blocked.errors, []); await blocked.context.close(); checks++;

    const d = await fixture(); await openSession(d.page, sessions, rid(1), 'plan'); await d.page.waitForFunction(() => !document.getElementById('plan-focus').disabled);
    await d.page.locator('#plan-focus').fill('Fictional unsaved plan'); await d.answer(false); await clickSettings(d);
    assert.equal(await d.page.locator('#panel-plan').isVisible(), true); assert.equal(await d.page.locator('#plan-focus').inputValue(), 'Fictional unsaved plan');
    await d.answer(true); await clickSettings(d); assert.equal(await d.page.locator('#panel-settings').isVisible(), true);
    await openSession(d.page, sessions, rid(1), 'plan'); await d.page.locator('#planner-open-tools').click(); await d.page.waitForFunction(() => !document.getElementById('tactics-title').disabled);
    await d.page.locator('#tactics-title').fill('Fictional unsaved drill'); await d.page.locator('#planner-close-drawer').click(); await d.answer(false); await clickSettings(d);
    assert.equal(await d.page.locator('#panel-plan').isVisible(), true); assert.equal(await d.page.locator('#tactics-title').inputValue(), 'Fictional unsaved drill');
    await d.answer(true); await clickSettings(d); assert.equal(await d.page.locator('#panel-settings').isVisible(), true); assert.deepEqual(d.errors, []); checks++;

    await d.page.locator('#preference-text-size').selectOption('large');
    for (const width of [1365, 390, 320]) {
      await d.page.setViewportSize({ width, height: 950 });
      if (width < 900) {
        const settings = d.page.locator('#navigation [data-tab="settings"]'), more = d.page.locator('.desk-nav-more');
        // Resizing can finish before the browser dispatches the matchMedia change event.
        await settings.waitFor({ state: 'hidden' }); await more.waitFor({ state: 'visible' });
        assert(await settings.isHidden());
        await more.click(); assert(await settings.isVisible());
        await settings.click(); assert.equal(await more.getAttribute('aria-expanded'), 'false');
      }
      assert(await d.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal overflow at ' + width);
      for (const id of ['open-profile', 'preference-start', 'preference-text-size', 'preference-session-view', 'reset-preferences', 'copy-workspace-link']) {
        const box = await d.page.locator('#' + id).boundingBox(); assert(box && box.height >= 43, id + ' retains a touch target at ' + width);
      }
    }
    const contrast = await d.page.evaluate(() => {
      const luminance = value => { const rgb = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]; };
      const background = luminance(getComputedStyle(document.querySelector('.profile-card')).backgroundColor);
      return ['#profile-role', '.profile-help'].map(selector => { const foreground = luminance(getComputedStyle(document.querySelector(selector)).color); return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05); });
    });
    assert(contrast.every(ratio => ratio >= 4.5), 'Small text on the dark profile card stays readable');
    await d.page.setViewportSize({ width: 1365, height: 950 }); await d.page.evaluate(() => window.scrollTo(0, 0)); fs.mkdirSync('outputs', { recursive: true }); await d.page.screenshot({ path: 'outputs/coach-settings-desktop.png', fullPage: true });
    await d.page.setViewportSize({ width: 390, height: 950 }); await d.page.evaluate(() => window.scrollTo(0, 0)); await d.page.screenshot({ path: 'outputs/coach-settings-mobile.png', fullPage: true }); checks++;
    await d.page.locator('#logout').click(); await d.page.locator('#login').waitFor({ state: 'visible' });
    for (const id of ['profile-name', 'profile-email', 'profile-role', 'profile-scope', 'profile-signin']) assert.equal((await d.page.locator('#' + id).textContent()).trim(), '', id + ' clears on sign-out');
    assert.equal(await d.page.locator('#app').isVisible(), false); assert.deepEqual(d.errors, []); checks++;
    await d.context.close();

    const hash = await fixture({ role: 'coach', stored: JSON.stringify({ start: 'plan', density: 'comfortable', reduceMotion: false }), hash: '#view=settings' });
    assert.equal(await hash.page.locator('#panel-settings').isVisible(), true, 'Explicit profile link overrides saved starting view'); assert.equal(count(hash, '/users') + count(hash, '/audit'), 0); assert.deepEqual(hash.errors, []); checks++;
    await hash.context.close();
    console.log('Coach settings UI: ' + checks + ' grouped role, preference, privacy, draft and responsive checks passed. Fictional data only.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
