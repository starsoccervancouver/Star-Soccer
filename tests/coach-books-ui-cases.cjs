const assert = require('node:assert/strict');
const {openDestination,openSession,openView} = require('./coach-fixture-navigation.cjs');
const recordId = n => 'rec'+String(n).padStart(14,'0');

// These rows are the browser contract for an already reconciled ledger.
const due = {
  playerId:recordId(101),familyId:recordId(51),familyName:'Avery Fictional',
  bookingId:recordId(201),sessionId:recordId(301),attendanceId:recordId(401),
  sessionGroupKey:'friday-pm',sessionGroupLabel:'Friday after-school training',
  bookingUrl:'https://airtable.com/app00000000000001/tbl00000000000002/'+recordId(201),
  scope:'session', playerName:'Taylor Fictional', sessionLabel:'Friday after-school training',
  date:'2026-10-23', time:'3:45 PM', location:'Fictional west training field',
  bookingType:'Drop-in', attendanceStatus:'Present', status:'due', amountCharged:42, amountPaid:10.50, amountDue:31.50,amountOutstanding:31.50,amountUpcoming:0,
  contact:{guardian:'Avery Fictional',email:'sample.household.with.a.long.address@example.test',phone:'604-555-0132'}
};
const paid = {...due, playerId:recordId(102),bookingId:recordId(202),attendanceId:recordId(402),playerName:'Robin Fictional', status:'paid', amountPaid:42, amountDue:0,amountOutstanding:0,contact:null};
const review = {...due,scope:'booking', playerId:recordId(103),playerName:'Casey Fictional', bookingType:'Winter camp',
  familyId:null,familyName:null,bookingId:recordId(203),attendanceId:null,sessionId:null,
  sessionGroupKey:'winter-1',sessionGroupLabel:'Winter camp Week 1',sessionLabel:'Unplaced booking',
  status:'review', amountCharged:null, amountPaid:null, amountDue:null,amountOutstanding:null,amountUpcoming:null,reviewBalance:null,contact:null};
const books = [due,paid,review];
const siblingPackage = {...due,scope:'booking',bookingId:recordId(204),attendanceId:null,sessionId:null,
  playerId:recordId(104),playerName:'Jordan Fictional',sessionGroupKey:'winter-1',sessionGroupLabel:'Winter camp Week 1',
  sessionLabel:'Winter camp Week 1',bookingType:'Winter week',date:'2026-12-21',coveredDates:['2026-12-21','2026-12-22'],
  amountCharged:125.25,amountPaid:30,amountDue:0,amountUpcoming:95.25,amountOutstanding:95.25,status:'package'};
const otherParent = {...due,bookingId:recordId(205),attendanceId:recordId(405),sessionId:recordId(305),
  playerId:recordId(105),playerName:'Morgan Fictional',familyId:recordId(52),date:'2026-10-16',
  amountCharged:25,amountPaid:.5,amountDue:24.50,amountOutstanding:24.50,
  contact:{guardian:due.contact.guardian,email:'different.household@example.test',phone:null}};
const noParent = {...due,bookingId:recordId(206),attendanceId:recordId(406),sessionId:recordId(306),
  playerId:recordId(106),playerName:'Sam Example',familyId:null,familyName:null,contact:null,
  sessionGroupKey:'sun-am',sessionGroupLabel:'Sunday 9 AM',sessionLabel:'Sunday 9 AM',
  status:'upcoming',date:'2026-11-01',time:'9 AM',amountCharged:15,amountPaid:0,amountDue:0,amountOutstanding:15,amountUpcoming:15};
const unresolved = {...review,bookingId:recordId(207),playerId:recordId(107),playerName:noParent.playerName,
  bookingType:'Pro-D camp',sessionGroupKey:'pro-d',sessionGroupLabel:'Pro-D camp',sessionLabel:'Pro-D camp',reviewBalance:11.25};
const receiptReview = {scope:'family',status:'review',bookingId:null,playerId:null,sessionId:null,date:null,
  familyId:otherParent.familyId,familyName:otherParent.familyName,contact:otherParent.contact,
  sessionGroupKey:'payment-review',sessionGroupLabel:'Family payment reviews',reviewReason:'Verified receipt awaits booking allocation.',
  amountUnapplied:19.75,amountCharged:null,amountPaid:null,amountOutstanding:null,amountDue:null,amountUpcoming:null};
const allBooks = [due,paid,siblingPackage,otherParent,noParent,review,unresolved,receiptReview];
const reads = fixture => fixture.requests.filter(request=>request.path.endsWith('/session-books'));
const overviewReceipt=(page,name,amount)=>page.locator('#overview-payment-confirmation [data-receipt]')
  .filter({hasText:name+' paid $'+amount.toFixed(2)});
const receiptHash=receipt=>'#view=books&balance='+(receipt.familyId?'family-'+receipt.familyId:'player-'+receipt.playerId)+'&receipt='+receipt.id;
const expandedReceipt=(page,id)=>page.locator('#unpaid-booking-list .statement-receipt[open][data-record="receipt:'+id+'"]');
const recentLink=(page,receipt)=>page.locator('#home-recent-payments-list a[href="'+receiptHash(receipt)+'"]');
const recentPayment=(receipt,payerName,recordedAt)=>({receiptId:receipt.id,...(receipt.familyId?{familyId:receipt.familyId}:{playerId:receipt.playerId}),
  payerName,amountCents:Math.round(receipt.amount*100),date:receipt.date,method:receipt.method,recordedAt});
async function tapConfirmation(page,receipt){
  const hash=receiptHash(receipt);
  await page.locator('#overview-payment-confirmation a[href="'+hash+'"]').click();
  await page.waitForURL(url=>url.hash===hash);
  return expandedReceipt(page,receipt.id);
}

async function checkWholeLedger(page) {
  for(const [id,amount] of [['outstanding','$166.25'],['due','$56.00'],['upcoming','$110.25']]){
    assert((await page.locator('#books-'+id).innerText()).includes(amount),'Whole-ledger '+id+' equals '+amount);
  }
  assert.match(await page.locator('#books-review-count').innerText(),/\b3\b/,'Unresolved charges and a receipt allocation are counted as review work');
}

const bookMode=(page,mode)=>page.locator('#books-modes [data-books-mode="'+mode+'"]');
async function selectMode(page,mode) {
  const button=bookMode(page,mode);
  const picker=page.getByRole('combobox',{name:'Books view',exact:true});
  if(await picker.isVisible()) await picker.selectOption(mode);
  else await button.click();
  assert.equal(await page.locator('#books-view-select').inputValue(),mode);
  assert.equal(await button.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#books-list').getAttribute('data-mode'),mode);
}

async function expandAllGroups(list) {
  for(const group of await list.locator('.books-group').all()){
    const summary=group.locator('summary').first();
    if(!await summary.evaluate(el=>el.parentElement.open)) await summary.click();
    await group.locator('.books-record').first().waitFor();
  }
}

async function checkBookContrast(container,width,selector='a,strong,small,.book-amount,.books-amount,.books-date,.books-venue') {
  const failures = await container.evaluate((list,selector)=>{
    const rgba=css=>{
      if(!/^rgba?\(/.test(css))throw Error('Unexpected computed colour: '+css);
      const [r,g,b,a=1]=css.match(/[\d.]+/g).map(Number);
      return [r,g,b,a];
    };
    const blend=(surface,paint)=>surface.map((channel,i)=>channel+(paint[i]-channel)*paint[3]);
    const luminance=color=>{
      const [r,g,b]=color.map(channel=>channel/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
      return .2126*r+.7152*g+.0722*b;
    };
    const contrast=el=>{
      const paints=[];
      for(let ancestor=el;ancestor;ancestor=ancestor.parentElement){
        const color=rgba(getComputedStyle(ancestor).backgroundColor);
        if(color[3]>0)paints.push(color);
        if(color[3]===1)break;
      }
      const surface=paints.reverse().reduce(blend,[255,255,255]);
      const foreground=getComputedStyle(el).color;
      const bg=luminance(surface),fg=luminance(blend(surface,rgba(foreground)));
      const ratio=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
      return {element:el.tagName,foreground,background:surface.map(Math.round),paints,ratio};
    };
    return Array.from(list.querySelectorAll(selector)).filter(el=>el.getClientRects().length).map(contrast).filter(result=>result.ratio<4.5);
  },selector);
  assert.deepEqual(failures,[],'Books text has readable contrast at '+width+'px for '+selector);
}

async function checkLayout(page, width) {
  const selector = '#unpaid-booking-list > .books-entry';
  const row = page.locator(selector).first();
  await page.setViewportSize({width,height:900});
  // The ledger can replace the row between waiting for it and measuring its fields.
  const snapshot = await page.waitForFunction(({selector,width})=>{
    const el = document.querySelector(selector);
    if (window.innerWidth !== width || !el?.clientWidth) return false;
    const blocks = Array.from(el.children, child=>{
      const rect = child.getBoundingClientRect();
      return {top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right};
    });
    return {blocks,listWidth:el.clientWidth,screenWidth:document.documentElement.clientWidth,contentWidth:document.documentElement.scrollWidth};
  },{selector,width});
  const layout = await snapshot.jsonValue();
  await snapshot.dispose();
  assert(layout.contentWidth <= width + 1,'No horizontal page overflow at ' + width);
  assert.equal(layout.blocks.length,3,'Session, balance and contact are all displayed');
  assert(layout.blocks.every(b=>b.left>=0 && b.right<=layout.screenWidth+1 && b.bottom>b.top),'Every field fits at ' + width + ': ' + JSON.stringify(layout));
  const [session,balance,contact] = layout.blocks;
  await checkBookContrast(row,width);
  if(layout.listWidth < 576) {
    assert(session.bottom<=balance.top+1 && balance.bottom<=contact.top+1,'Session, balance and contact stack without overlap on phones');
  } else {
    assert(session.right<=balance.left+1 && balance.right<=contact.left+1,'Desktop columns do not overlap');
  }
  const clipped = await row.locator('*').evaluateAll(elements=>elements.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.tagName));
  assert.deepEqual(clipped,[],'Long contact details and payment amounts fit at '+width);
}

async function checkCompactLayout(page,mode,width) {
  await page.setViewportSize({width,height:900});
  if(mode==='family'){
    const summary=page.locator('#books-list > .books-group > details > summary').first();
    await summary.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await summary.hover();
    assert(await summary.evaluate(el=>el.matches(':hover:focus-visible')),'Measure the family summary with keyboard focus and hover');
  }
  const layout=await page.locator('#books-list').evaluate(list=>{
    const bounds=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
    return {
      viewport:document.documentElement.clientWidth,
      content:document.documentElement.scrollWidth,
      rows:Array.from(list.children,bounds),
      clipped:Array.from(list.querySelectorAll('*')).filter(el=>el.getClientRects().length && el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName),
    };
  });
  assert(layout.content<=width+1,mode+' fits a '+width+'px screen');
  assert.deepEqual(layout.clipped,[],mode+' text and amounts fit at '+width+'px');
  await checkBookContrast(page.locator('#books-list'),width);
  assert(layout.rows.length>=2);
  for(const rect of layout.rows) assert(rect.x>=0 && rect.x+rect.width<=layout.viewport+1 && rect.height>0);
  const [first,second]=layout.rows;
  if(mode==='grid' && width===1365) {
    assert(Math.abs(first.y-second.y)<=1 && first.x+first.width<=second.x+1,'Desktop Grid shows adjacent records');
  } else if(mode==='list'||mode==='family'||mode==='session') {
    assert(first.y+first.height<=second.y+1,mode+' keeps entries in separate compact rows');
  }
}

async function finishReadAfterExit({page,context}, exit) {
  const endpoint = '**/workspace/api/session-books';
  let finishRead;
  const delayed = route=>route.request().postDataJSON().view==='unpaid'?route.fallback():new Promise(resolve=>{
    finishRead=async()=>{await route.fulfill({json:{rows:books}});resolve();};
  });
  await context.route(endpoint,delayed);
  const started = page.waitForRequest(endpoint);
  await page.locator('#books-refresh').click();
  await started;
  await exit();
  const finished = page.waitForResponse(endpoint);
  await finishRead();
  await (await finished).finished();
  await page.waitForLoadState('networkidle');
  await context.unroute(endpoint,delayed);
  for(const selector of await page.locator('#panel-home').isVisible()?['#books-list']:['#home-unpaid-list','#books-list']) assert.equal((await page.locator(selector).textContent()).trim(),'');
  for(const id of ['books-outstanding','books-due','books-upcoming','books-review-count'])
    assert.equal(await page.locator('#'+id).textContent(),'','No private balance or count survives leaving Books');
  assert(!(await page.locator('body').textContent()).includes(due.contact.email));
}

module.exports = async function checkBooks(fixture) {
  {
    const firstRead=Promise.withResolvers(),refreshRead=Promise.withResolvers();
    const f=await fixture({hash:'#view=books',books:[due],detailGate:firstRead.promise,viewport:{width:320,height:800}});
    try{
      const {page,context}=f,sync=page.locator('#books-sync-status'),rows=page.locator('#books-list .books-group');
      await sync.filter({hasText:'Loading family accounts'}).waitFor();
      assert(await page.locator('#books-summary').isHidden());
      assert.equal(await page.locator('#books-status').textContent(),'');
      firstRead.resolve();await rows.first().waitFor();
      await context.route('**/workspace/api/session-books',async route=>{
        await refreshRead.promise;
        return route.fulfill({status:503,json:{message:'Temporarily unavailable.'}});
      },{times:1});
      const refresh=page.getByRole('button',{name:'Refresh books'}),search=page.locator('#books-search');
      await refresh.click();await search.fill(due.familyName);
      assert.equal(await sync.getAttribute('data-loading'),'true');
      assert(await rows.first().isVisible());
      refreshRead.resolve();await sync.filter({hasText:'last checked balances'}).waitFor();
      await search.fill('Missing family');
      assert(await sync.isVisible(),'Search keeps the stale balance warning visible');
      assert.match(await page.locator('#books-status').innerText(),/No records match/);
      await refresh.click();await sync.waitFor({state:'hidden'});
      assert.equal(await search.inputValue(),'Missing family');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await search.fill('');await rows.first().waitFor();
      await context.route('**/workspace/api/session-books',route=>route.fulfill({status:403,json:{message:'Access revoked.'}}),{times:1});
      await refresh.click();await page.locator('#panel-home').waitFor();
      assert.equal(await page.locator('#books-list').textContent(),'');
      assert(await sync.isHidden());
      assert.deepEqual(f.errors,[]);
    }finally{firstRead.resolve();refreshRead.resolve();await f.context.close();}
  }
  {
    const groupedRead=Promise.withResolvers(),retryRead=Promise.withResolvers();
    let groupedAttempts=0;
    const f=await fixture({hash:'#view=families',viewport:{width:320,height:800},familyReads:async namesOnly=>{
      if(!namesOnly&&++groupedAttempts===1){
        await groupedRead.promise;
        return {status:503,json:{message:'Session groups unavailable.'}};
      }
      if(!namesOnly)await retryRead.promise;
    }});
    try{
      const {page}=f,family=page.locator('#family-directory .family-choice').first(),status=page.locator('#family-status');
      await family.waitFor();await page.getByRole('button',{name:'By session'}).click();
      await status.filter({hasText:'Grouping families by session'}).waitFor();
      assert(await family.isVisible(),'Known family cards remain available while groups load');
      groupedRead.resolve();await status.filter({hasText:'Showing family names'}).waitFor();
      assert(await family.isVisible());
      await status.getByRole('button',{name:'Retry'}).click();
      await family.focus();const focusedHref=await family.getAttribute('href');retryRead.resolve();
      await page.locator('#family-directory .family-session').first().waitFor();
      assert(await status.isHidden());assert.equal(groupedAttempts,2);
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')),focusedHref,'The same family keeps focus after regrouping');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await f.context.route('**/workspace/api/family',route=>route.fulfill({status:403,json:{message:'Access revoked.'}}),{times:1});
      await page.locator('#family-directory a:focus').click();
      await status.filter({hasText:'Access revoked.'}).waitFor();
      assert.equal(await page.locator('#family-directory').textContent(),'');
      assert.equal(await page.locator('#family-results').textContent(),'');
      const grid=page.getByRole('button',{name:'Grid',exact:true}),denial=Promise.withResolvers();
      await grid.click();await family.waitFor();
      await f.context.route('**/workspace/api/families',async route=>{
        await denial.promise;return route.fulfill({status:403,json:{message:'Family access revoked.'}});
      },{times:1});
      await page.getByRole('button',{name:'By session'}).click();await status.filter({hasText:'Grouping families by session'}).waitFor();
      await grid.click();assert(await family.isVisible());denial.resolve();
      await status.filter({hasText:'Family access revoked.'}).waitFor();
      assert.equal(await page.locator('#family-directory').textContent(),'','A view change cannot hide a permission loss');
      assert.deepEqual(f.errors,[]);
    }finally{groupedRead.resolve();retryRead.resolve();await f.context.close();}
  }
  const weekly = {...due, amountPaid:0, amountCharged:25, amountDue:25, amountOutstanding:25};
  for (const [role,enabled] of [['owner',true],['admin',true],['owner',false]]) {
    const f=await fixture({role,familyAccess:true,homeQueues:true,hash:'#view=books',roster:[],books:[{...weekly,canPreviewPassVisit:enabled}],openInquiry:false});
    try {
      const {page,context}=f;
      await selectMode(page,'list');
      const record=page.locator('#books-list .books-record');
      await record.locator('summary').first().click();
      const preview=record.getByRole('button',{name:'Use pass visit',exact:true});
      if(role!=='owner'||!enabled){assert.equal(await preview.count(),0);continue;}
      const calls=[],applications=[];
      await context.route('**/workspace/api/pass-visits/preview',route=>{
        calls.push('preview');assert.deepEqual(route.request().postDataJSON(),{attendanceId:weekly.attendanceId});
        return route.fulfill({json:{attendanceId:weekly.attendanceId,options:[{label:'Four visits',passId:recordId(177),coveredFrom:'2026-10-01',
          coveredUntil:'2026-11-30',used:4,total:4,sourceAttendanceId:recordId(671),sourceLabel:'Wednesday, Oct 21',resultingDue:0,revision:'a'.repeat(64)}]}});
      });
      let saved=false;
      await context.route('**/workspace/api/pass-visits/apply',route=>{
        calls.push('apply');applications.push(route.request().postDataJSON());
        if(applications.length===1)return route.fulfill({status:503,json:{message:'Try again.'}});
        saved=true;return route.fulfill({json:{applied:true}});
      });
      await context.route('**/workspace/api/session-books',route=>saved?route.fulfill({json:{rows:[],asOf:'2026-10-29'}}):route.fallback());
      await preview.click();
      await record.getByRole('button',{name:'Apply pass visit'}).waitFor();
      assert.deepEqual(calls,['preview']);
      const copy=await record.innerText();
      assert.match(copy,/4 of 4 visits used/);assert.match(copy,/Wednesday, Oct 21/);assert.match(copy,/\$0\.00 due for this session/);
      await record.getByRole('button',{name:'Apply pass visit'}).click();
      await record.getByRole('button',{name:'Retry pass application'}).click();
      await record.waitFor({state:'detached'});
      assert.deepEqual(calls,['preview','apply','apply']);
      assert.deepEqual(applications[0],applications[1]);
      assert.equal(applications[0].sourceAttendanceId,recordId(671));assert.equal(applications[0].revision,'a'.repeat(64));
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  {
    const second={...otherParent,amountDue:due.amountDue},detail=Promise.withResolvers();
    const f=await fixture({homeQueues:true,openInquiry:false,roster:[],books:[due,second,siblingPackage],detailGate:detail.promise,paymentRecording:true,viewport:{width:320,height:820}});
    try{
      const {page}=f,list=page.locator('#home-unpaid-list');
      const links=list.getByRole('link');await links.nth(1).waitFor();
      const labels=await links.allTextContents();
      assert.equal(new Set(labels).size,2,'Accounts with the same parent name and balance can be distinguished before opening a statement');
      for(const row of [due,second]){
        const link=links.filter({hasText:row.playerName});await link.waitFor();
        assert.match(await link.getAttribute('href'),new RegExp(row.familyId+'$'));
      }
      assert(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await links.filter({hasText:due.playerName}).click();
      assert(await page.locator('#payment-amount').isVisible());await page.locator('#payment-amount').fill('12');
      detail.resolve();await page.getByRole('button',{name:/Pay ahead/}).first().waitFor();
      assert.doesNotMatch(await page.locator('#selected-balance-status').innerText(),/balance changed/i,'Learning about an upcoming session did not change this balance');
      assert.equal(await page.locator('#payment-amount').inputValue(),'12');
    }finally{detail.resolve();await f.context.close();}
  }
  {
    const receipt={id:recordId(911),familyId:due.familyId,method:'Cash',date:'2026-10-15',amount:40,unapplied:40,allocations:[]};
    const f=await fixture({hash:'#view=books',books:[due],receipts:[receipt],paymentRecording:true});
    try{
      const {page}=f,list=page.locator('#books-list');await list.locator('.books-group').waitFor();
      const search=page.locator('#books-search'),clear=page.getByRole('button',{name:'Clear search',exact:true});
      await search.fill(due.playerName);await clear.click();
      assert.equal(await search.inputValue(),'');assert(await search.evaluate(el=>document.activeElement===el));
      await selectMode(page,'unapplied');
      await search.fill(due.familyName);await clear.click();assert.equal(await search.inputValue(),'');
      let attempts=0;
      await f.context.route('**/workspace/api/receipt-allocation-options',async route=>{
        attempts++;
        if(attempts===1)return route.fulfill({status:503,json:{error:'SERVICE_UNAVAILABLE',message:'Temporary error.'}});
        if(attempts===2)return route.fulfill({status:409,json:{error:'PAYMENT_LEDGER_CHANGED'}});
        throw Error('Unexpected receipt lookup');
      });
      await list.getByRole('button',{name:/Choose sessions/}).click();
      const form=list.locator('form:visible');await form.getByText('Temporary error.').waitFor();
      await form.getByRole('button',{name:'Retry',exact:true}).click();
      receipt.unapplied=0;
      await form.getByRole('button',{name:'Refresh Books',exact:true}).click();
      await page.getByText('No receipts awaiting allocation.',{exact:true}).waitFor();
      assert.equal(attempts,2);assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  const historical={...paid,scope:'booking',playerId:null,playerName:null,attendanceId:null,sessionId:null,date:null,
    time:null,location:null,attendanceStatus:null,coveredDates:[],pastSessionReceipt:true,
    sessionLabel:'Past Session',sessionGroupKey:'past-sessions',sessionGroupLabel:'Past Session'};
  const history=await fixture({homeQueues:true,roster:[],openInquiry:false,hash:'#view=books',books:[historical]});
  try{
    await history.page.locator('#books-filter').selectOption('paid');
    await selectMode(history.page,'list');
    const record=history.page.locator('#books-list .books-record');
    await record.getByText(/Past Session/).waitFor();
    assert.match(await record.innerText(),/Family receipt/);
    assert.doesNotMatch(await record.innerText(),/Player to confirm|Player not confirmed/);
    assert.deepEqual(history.errors,[]);
  }finally{await history.context.close();}
  const emptyHome = {homeQueues:true,roster:[],openInquiry:false};
  {
    const reference={familyId:due.familyId,accountName:'Jordan Sample',method:'Cash',date:'2026-10-14',amount:25,unapplied:0,
      searchNames:['Jordan Sample','Alessándro Sample'],allocations:[{bookingId:due.bookingId,amount:25,booking:due}]};
    const older={...reference,id:recordId(1030)};
    const receipts=Array.from({length:42},(_,i)=>({...reference,id:recordId(1031+i),accountName:'Other Parent',
      searchNames:['Other Parent'],familyId:otherParent.familyId})).concat(older);
    const roster=Promise.withResolvers(),ledger=Promise.withResolvers();
    const f=await fixture({...emptyHome,role:'admin',familyAccess:true,priorityStart:true,openingUnpaid:[],receipts,
      recentPayments:receipts.slice(0,3).map((r,i)=>recentPayment(r,r.accountName,100-i)),deskGate:roster.promise,booksGate:ledger.promise,
      viewport:{width:320,height:700}});
    try{
      const {page}=f,search=page.locator('#payment-history-search'),links=page.locator('#payment-history-list a'),more=page.locator('#payment-history-more');
      await page.getByRole('link',{name:'View all payments'}).click();
      await more.waitFor();assert.equal(await links.count(),40);
      assert(await page.locator('#app').isHidden(),'History works while roster is still loading');
      await more.click();assert.equal(await links.count(),43);
      await search.fill('alessandro');assert.equal(await links.count(),1);
      assert.match(await links.first().innerText(),/Jordan Sample/);
      assert.match(await links.first().innerText(),/Alessándro Sample/);
      assert.equal(await links.first().getAttribute('href'),receiptHash(older));
      await links.first().click();
      await expandedReceipt(page,older.id).getByText(due.sessionLabel,{exact:true}).waitFor();
      await page.getByRole('link',{name:'← All payments',exact:true}).click();
      await search.waitFor();assert.equal(await search.inputValue(),'alessandro');
      roster.resolve();ledger.resolve();await page.locator('#app').waitFor();
      assert.equal(await search.inputValue(),'alessandro');await links.first().click();
      await expandedReceipt(page,older.id).waitFor();await page.goBack();await search.waitFor();
      assert.equal(await search.inputValue(),'alessandro');
      await search.fill('no matching name');await page.getByText('No payments match that name.').waitFor();
      assert.equal(await links.count(),0);
      await search.fill('jordan');await links.first().waitFor();assert.equal(await links.count(),1);
      assert.deepEqual(f.errors,[]);
    }finally{roster.resolve();ledger.resolve();await f.context.close();}
  }
  {
    const f=await fixture({...emptyHome,hash:'#view=books'});
    try{
      const {page}=f;
      await bookMode(page,'payments').click();
      await page.getByText('No payments recorded yet.').waitFor();
      assert.equal(new URL(page.url()).hash,'#view=books&section=payments');
      await page.reload();
      await page.getByRole('heading',{name:'All payments'}).waitFor();
      await page.getByText('No payments recorded yet.').waitFor();
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  {
    const timestamp=Date.parse('2026-10-29T17:57:00Z');
    const familyReceipt={id:recordId(970),familyId:due.familyId,date:'2026-10-29',method:'Cash',amount:25,unapplied:0,
      allocations:[{bookingId:due.bookingId,amount:10,booking:due},{bookingId:siblingPackage.bookingId,amount:15,booking:siblingPackage}]};
    const similar={...familyReceipt,id:recordId(971),allocations:[{bookingId:paid.bookingId,amount:25,booking:paid}]};
    const solo={...familyReceipt,id:recordId(972),familyId:null,playerId:noParent.playerId,amount:15,
      allocations:[{bookingId:noParent.bookingId,amount:15,booking:noParent}]};
    const receipts=[similar,familyReceipt,solo],recentPayments=[recentPayment(familyReceipt,due.familyName,timestamp),
      recentPayment(solo,noParent.playerName,timestamp-1000),recentPayment(similar,due.familyName,timestamp-2000)];
    const roster=Promise.withResolvers(),ledger=Promise.withResolvers();
    const f=await fixture({...emptyHome,role:'admin',familyAccess:true,priorityStart:true,openingUnpaid:[],
      receipts,recentPayments,deskGate:roster.promise,booksGate:ledger.promise,viewport:{width:320,height:700}});
    try{
      const {page}=f,links=page.locator('#home-recent-payments-list a'),section=page.locator('#home-recent-payments');
      await recentLink(page,familyReceipt).waitFor();
      assert(await page.locator('#app').isHidden(),'Recent payments are available before the roster or live ledger returns');
      assert.equal(await page.locator('#home-unpaid-list a, #overview-payment-confirmation a').count(),0);
      assert.deepEqual(await links.evaluateAll(items=>items.map(item=>item.hash)),[familyReceipt,solo,similar].map(receiptHash));
      for(const receipt of [familyReceipt,solo,similar]){
        const link=recentLink(page,receipt);
        assert((await link.innerText()).includes(receipt.familyId?due.familyName:noParent.playerName));
        assert((await link.innerText()).includes('$'+receipt.amount.toFixed(2)));
        const bounds=await link.boundingBox();
        assert(bounds.height>=44&&bounds.x>=0&&bounds.x+bounds.width<=321,'Each receipt is a full-width phone tap target that fits');
      }
      await recentLink(page,familyReceipt).click();
      const covered=expandedReceipt(page,familyReceipt.id).locator('.receipt-allocations li');
      await covered.filter({hasText:due.sessionLabel}).getByText('$10.00',{exact:true}).waitFor();
      await covered.filter({hasText:siblingPackage.sessionLabel}).getByText('$15.00',{exact:true}).waitFor();
      assert.equal(await expandedReceipt(page,similar.id).count(),0,'Two same-day cash payments for the same family and amount stay distinct');
      ledger.resolve();roster.resolve();await page.locator('#app').waitFor();
      await covered.first().waitFor();
      await page.goBack();await section.waitFor();
      await page.reload();await recentLink(page,solo).waitFor();
      await recentLink(page,solo).click();
      await expandedReceipt(page,solo.id).locator('.receipt-allocations li').filter({hasText:noParent.playerName}).getByText('$15.00',{exact:true}).waitFor();
      await page.goBack();await section.waitFor();
      await page.locator('#logout').click();await page.locator('#login').waitFor();
      assert.equal(await links.count(),0,'Signing out removes all recent payment links');
      assert.equal(f.requests.filter(r=>r.path.endsWith('/booking-payment')).length,0);
      assert.deepEqual(f.errors,[]);
    }finally{ledger.resolve();roster.resolve();await f.context.close();}
  }
  const item={...review,reviewKey:'a'.repeat(64)};
  const absent={...item,bookingId:recordId(998),playerName:'Past absence',historyOnly:true,attendanceStatus:'Absent'};
  const actions=await fixture({...emptyHome,hash:'#view=books',books:[item,absent,paid]});
  try{
    const {page,context}=actions,decisions=[];
    await context.route('**/workspace/api/books-review',route=>{
      decisions.push(route.request().postDataJSON().decision);
      return route.fulfill({json:{saved:true}});
    });
    await page.locator('#books-filter').selectOption('review');
    assert.equal(await page.locator('#books-review-count').innerText(),'1');
    assert.equal(await page.locator('#books-list .books-record').count(),0);
    await page.locator('#books-list .books-group > details > summary').click();
    assert.doesNotMatch(await page.locator('#books-list').innerText(),/Past absence|Already paid|Upcoming bookings/);
    await page.locator('#books-list').getByText('More options',{exact:true}).click();
    const count=reads(actions).length;
    await page.getByRole('button',{name:'Already handled',exact:true}).click();
    await page.locator('#books-status').filter({hasText:/Resolved.*Already handled/}).waitFor();
    await page.locator('#books-filter').selectOption('resolved');
    await page.locator('#books-list .books-group > details > summary').click();
    await page.locator('#books-list').getByText('More options',{exact:true}).click();
    await page.getByRole('button',{name:'Delete',exact:true}).click();
    await page.getByRole('button',{name:'Undo',exact:true}).waitFor();
    assert.deepEqual(decisions,['Already handled','Deleted']);
    assert.equal(reads(actions).length,count);
  }finally{await actions.context.close();}
  for(const decision of ['Attended','Absent']){
    const pending={...due,status:'review',attendanceStatus:'Not marked',amountPaid:null,amountDue:null,amountOutstanding:null,
      reviewReason:'Confirm the player’s attendance before collecting this charge.',reviewBalance:31.5,
      attendanceOptions:[{id:due.attendanceId,sessionId:due.sessionId,date:due.date,time:due.time,status:'Not marked'}]};
    const f=await fixture({...emptyHome,hash:'#view=books',books:[pending],paymentRecording:true});
    try{
      const {page,context}=f,submitted=[];let updated=false;
      await context.route('**/workspace/api/review-visit-balance',route=>route.fulfill({json:{state:'due',dueCents:3150,bookingId:due.bookingId,familyId:due.familyId,payerName:due.familyName}}));
      await context.route('**/workspace/api/session-books',route=>updated?route.fulfill({json:{rows:decision==='Attended'?[due]:[{...pending,status:'no-charge',amountDue:0}],asOf:'2026-10-29'}}):route.fallback());
      await context.route('**/workspace/api/attendance',route=>{
        const command=route.request().postDataJSON();submitted.push(command);updated=true;
        return route.fulfill({json:{saved:true,status:command.status}});
      });
      await page.locator('#books-filter').selectOption('review');
      await page.locator('#books-list .books-review-group > details > summary').click();
      const issue=page.locator('#books-list .books-record');
      await issue.getByRole('button',{name:decision,exact:true}).click();
      if(decision==='Attended'){
        const card=page.locator('#books-visit-payments');
        await card.getByRole('button',{name:'Paid',exact:true}).click();
        assert.equal(await card.getByLabel('Amount received (CAD)').inputValue(),'31.50');
        await card.getByRole('button',{name:'Back'}).click();await card.getByRole('button',{name:'Still owing'}).click();
        assert.equal(new URL(page.url()).hash,'#view=books');
        assert(await page.locator('#books-directory').isVisible());
      }else await page.getByText('No payment issues need review.',{exact:true}).waitFor();
      assert.deepEqual(submitted.map(c=>[c.sessionId,c.playerId,c.attendanceId,c.status,c.expectedStatus]),
        [[due.sessionId,due.playerId,due.attendanceId,decision==='Attended'?'Present':'Absent','Not marked']]);
      assert(!f.requests.some(r=>r.path.endsWith('/booking-payment')),'Attendance alone never records a payment');
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  for(const roster of [false,true])for(const result of ['Still owing','Cash','E-transfer','shared','package','read only']){
    const player={playerId:due.playerId,attendanceId:due.attendanceId,name:due.playerName,kind:'dropin',actualAttendance:'Not marked',response:'yes',status:'Attending'};
    const session={id:due.sessionId,date:due.date,time:due.time,location:due.location,status:'Completed',label:due.sessionLabel,capacity:15,capacityUsed:1,expected:1,counts:{yes:1},issues:[],players:[player]};
    const sibling={...player,playerId:recordId(602),attendanceId:recordId(603),name:'Sibling example'};
    if(roster)session.players.push(sibling);
    const f=await fixture({...emptyHome,roster:[session],role:result==='read only'?'admin':'owner',familyAccess:true,paymentRecording:true,
      hash:roster?'#view=sessions':'#view=reports&section=roster&filter=attendance',viewport:{width:360,height:820}});
    try{
      const {page,context}=f,receipts=[],lookups=[],marks=[];let cents=3150;
      if(roster&&result==='Cash')await context.route('**/workspace/api/attendance/status',route=>{
        assert.deepEqual(route.request().postDataJSON(),{commandId:marks[0].commandId});
        return route.fulfill({status:404,json:{error:'NOT_FOUND'}});
      });
      await context.route('**/workspace/api/attendance',route=>{
        const mark=route.request().postDataJSON();marks.push(mark);
        if(roster&&result==='Cash'&&marks.length===1)return route.fulfill({status:503,json:{error:'ATTENDANCE_SYNC_PENDING',message:'Attendance not confirmed'}});
        return route.fulfill({json:{saved:true,status:mark.status}});
      });
      await context.route('**/workspace/api/review-visit-balance',route=>{
        lookups.push(route.request().postDataJSON());return route.fulfill({json:result==='package'?{state:'package'}:
         cents?{state:result==='shared'?'shared':'due',dueCents:cents,bookingId:due.bookingId,playerId:due.playerId,payerName:due.playerName}:{state:'paid'}});
      });
      await context.route('**/workspace/api/booking-payment',route=>{
        const receipt=route.request().postDataJSON();receipts.push(receipt);
        if(result==='E-transfer'&&receipts.length===1)return route.fulfill({status:503,json:{error:'PAYMENT_PENDING',message:'Pending'}});
        cents-=receipt.items[0].applyCents;
        return route.fulfill({json:{saved:true,balanceSnapshot:{rows:cents?[{...due,familyId:null,amountDue:cents/100}]:[],checkedAt:Date.now()}}});
      });
      const slot=page.locator('#roster .roster-slot[data-seat="'+player.attendanceId+'"]');
      if(roster){
        await openSession(page,[session],session.id);
        if(result==='Cash')await page.locator('#roster-status-filter').selectOption('Not marked');
        await slot.getByRole('button',{name:'Present',exact:true}).click();
        if(result==='Cash'){
          await slot.locator('.attendance-save-error').waitFor();
          assert.equal(lookups.length,0);assert.equal(await slot.locator('.visit-payment').count(),0);
          await slot.getByRole('button',{name:'Present',exact:true}).click();assert.deepEqual(marks[0],marks[1]);
        }
      }else await page.locator('#roster-review-list').getByRole('button',{name:'Attended',exact:true}).click();
      const card=roster?slot.locator('.visit-payment'):page.locator('#roster-visit-payments .visit-payment');
      if(result==='package'||result==='read only'){
        await card.getByRole('button',{name:'Done'}).waitFor();assert.equal(await card.getByRole('button',{name:'Paid',exact:true}).count(),0);
        if(result==='package')assert.match(await card.innerText(),/Covered by a pass/);
      }else if(result==='shared'){
        await card.getByRole('button',{name:'Record booking payment'}).click();
        assert.equal(await card.getByLabel('Amount received (CAD)').inputValue(),'');
        await card.getByRole('button',{name:'Cash',exact:true}).click();assert.equal(receipts.length,0);
        await card.getByLabel('Amount received (CAD)').fill('5.50');await card.getByRole('button',{name:'Cash',exact:true}).click();
        await card.getByText(/26\.00 owing across this booking/).waitFor();assert.equal(receipts[0].items[0].applyCents,550);
      }else if(result==='Still owing'){
        await card.getByRole('button',{name:'Still owing'}).click();assert.equal(await card.count(),0);
        if(roster){
          await slot.getByRole('button',{name:'Present',exact:true}).click();await card.getByRole('button',{name:'Paid',exact:true}).waitFor();
          assert.equal(marks.length,1,'Reopening a confirmed visit does not write attendance again');
          await slot.getByRole('button',{name:'Absent',exact:true}).click();await card.waitFor({state:'detached'});
        }
      }else{
        await card.getByRole('button',{name:'Paid',exact:true}).click();
        const amount=card.getByLabel('Amount received (CAD)'),date=card.getByLabel('Date received');
        assert.equal(await amount.inputValue(),'31.50');await date.fill('2026-10-23');
        if(result==='E-transfer')await amount.fill('10.50');
        if(roster&&result==='E-transfer'){
          await page.locator('#roster [data-seat="'+sibling.attendanceId+'"]').getByRole('button',{name:'Absent',exact:true}).click();
          await page.getByText(sibling.name+' marked absent.',{exact:true}).waitFor();assert.equal(await amount.inputValue(),'10.50');
          assert.equal(lookups.length,1,'Marking a sibling absent does not open a payment');
        }
        await card.getByRole('button',{name:result,exact:true}).click();
        if(result==='E-transfer'){
          await card.getByRole('button',{name:'Record e-transfer'}).click();assert.equal(receipts.length,0);
          await card.getByLabel('Interac reference').fill('abc12345');await card.getByRole('button',{name:'Record e-transfer'}).click();
          await card.getByRole('button',{name:'Retry same payment'}).click();
          assert.deepEqual(receipts[0],receipts[1]);await card.getByText(/21\.00 still owing/).waitFor();
        }else await card.getByText(/Already paid for this session/).waitFor();
        const {id,...receipt}=receipts[0];assert(id);
        assert.deepEqual(receipt,{playerId:due.playerId,payerName:due.playerName,method:result,date:'2026-10-23',reference:result==='Cash'?'':'ABC12345',
          items:[{bookingId:due.bookingId,dueCents:3150,applyCents:result==='Cash'?3150:1050}]});
      }
      if(!['Cash','E-transfer','shared'].includes(result))assert.equal(receipts.length,0);
      assert.deepEqual(lookups[0],{attendanceId:due.attendanceId,sessionId:due.sessionId,playerId:due.playerId});
      assert(await page.locator(roster?'#panel-attendance':'#report-roster-panel').isVisible());assert(!new URL(page.url()).hash.includes('books'));
      if(roster){await openView(page,'notes');assert.equal(await card.count(),0,'Roster payment details are cleared after leaving attendance');}
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  const multi = {...due,scope:'booking',attendanceBilled:true,attendanceId:null,sessionId:null,
    sessionLabel:'Attended sessions',coveredDates:['2026-10-23','2026-10-30']};
  const shared = await fixture({...emptyHome,books:[multi],paymentRecording:true});
  try {
    const link=shared.page.locator('#home-unpaid-list').getByRole('link',{name:/Avery Fictional.*31.50/});
    await link.waitFor();await link.click();
    await shared.page.locator('#unpaid-booking-list').getByText(multi.playerName).first().waitFor();
    assert(await shared.page.locator('#payment-amount').isVisible());
    assert.equal(await shared.page.locator('#payment-amount').inputValue(),'31.50');
    assert.deepEqual(shared.errors,[]);
  } finally { await shared.context.close(); }
  const account=await fixture({...emptyHome,hash:'#view=books',books:[due,siblingPackage,review],paymentRecording:true});
  const checked=Promise.withResolvers();
  try{
    const {page}=account,group=page.locator('#books-list > .books-group').filter({hasText:due.familyName});
    const pay=group.getByRole('button',{name:'Record a payment for '+due.familyName});
    await pay.waitFor();
    assert.equal(await group.locator('details[open]').count(),0);
    assert.equal(await group.getByRole('group',{name:'Due now $31.50',exact:true}).count(),1);
    assert.equal(await group.getByRole('group',{name:'Upcoming $95.25',exact:true}).count(),1);
    await page.setViewportSize({width:390,height:844});
    const accountSummary=group.locator(':scope > details > summary');
    for(let i=0;i<2;i++){
      await accountSummary.click();
      await group.locator('.book-statement').waitFor();
      const openPay=group.locator(':scope > details[open] > .book-pay');
      await openPay.waitFor();
      const bounds=await openPay.evaluate(button=>{
        const header=button.previousElementSibling.getBoundingClientRect(),action=button.getBoundingClientRect();
        return {gap:action.top-header.bottom,height:action.height};
      });
      assert(bounds.gap>=-1 && bounds.gap<16,'Opening a family keeps payment immediately after its phone header');
      assert(bounds.height>=44);
      if(i===0){await accountSummary.click();await pay.waitFor();}
    }
    await account.context.route('**/workspace/api/session-books',async route=>{
      if(!route.request().headers()['x-coach-balance'])return route.fallback();
      await checked.promise;await route.fulfill({json:{rows:[due]}});
    });
    await pay.click();
    assert.equal(await page.locator('#payment-amount').inputValue(),'31.50','A family payment includes only collectible charges');
    assert(await page.locator('#payment-amount').isVisible(),'The form opens directly from the ledger while Books verifies it');
    checked.resolve();await page.waitForLoadState('networkidle');
    await page.locator('#unpaid-bookings .books-return').click();
    await selectMode(page,'list');
    const record=page.locator('#books-list > .books-record').filter({hasText:due.playerName});
    await record.locator('summary').first().click();
    await record.getByRole('button',{name:'Record a payment for '+due.playerName}).click();
    assert.match(new URL(page.url()).hash,new RegExp('balance=booking-'+due.bookingId+'$'));
    await page.waitForLoadState('networkidle');
    for(const width of [320,390,1365])await checkLayout(page,width);
    assert.deepEqual(account.errors,[]);
  }finally{checked.resolve();await account.context.close();}
  {
    const third={...due,bookingId:recordId(210),playerName:'Another sibling'};
    const received={id:recordId(961),familyId:due.familyId,date:'2026-10-29',method:'E-transfer',amount:50,unapplied:0,
      allocations:[{bookingId:due.bookingId,amount:20},{bookingId:siblingPackage.bookingId,amount:30}]};
    const sameDay={...received,id:recordId(962),allocations:[{bookingId:third.bookingId,amount:50}]};
    const ledgerReceipts=[sameDay];
    const earlier={...sameDay,id:recordId(967)},oldest={...sameDay,id:recordId(968)};
    const recent=[sameDay,earlier,oldest].map((payment,i)=>recentPayment(payment,due.familyName,Date.parse('2026-10-29T17:50:00Z')-i*1000));
    const f=await fixture({...emptyHome,books:[due,siblingPackage,third,otherParent,paid],receipts:ledgerReceipts,recentPayments:recent,paymentRecording:true,viewport:{width:390,height:844}});
    const receipt=Promise.withResolvers(),rosterRefresh=Promise.withResolvers();
    try{
      const {page}=f;let submitted;
      await f.context.route('**/workspace/api/booking-payment',async route=>{
        assert.equal(submitted,undefined);
        submitted=route.request().postDataJSON();
        assert.equal(route.request().headers()['x-coach-expected-owing-cents'],'4300');
        await receipt.promise;
        ledgerReceipts.push(received);
        return route.fulfill({json:{saved:true,paymentConfirmation:recentPayment(received,due.familyName,Date.parse('2026-10-29T18:00:00Z')),
          balanceSnapshot:{rows:[{...due,amountDue:11.5},third,{...third},otherParent],checkedAt:Date.now()}}});
      });
      await page.locator('#home-unpaid-list a[href$="'+due.familyId+'"]').click();
      await page.locator('#unpaid-booking-list').getByRole('heading',{name:'Upcoming bookings'}).waitFor();
      assert(await page.locator('#payment-amount').isVisible());
      await page.getByRole('combobox',{name:'Apply payment to',exact:true}).selectOption({label:'Choose sessions'});
      const choices=page.locator('#payment-allocations'),total=page.locator('#payment-amount'),save=page.locator('#payment-submit');
      const line=id=>choices.locator('.payment-allocation').filter({has:page.locator('input[value="'+id+'"]')});
      assert.equal(await choices.getByRole('checkbox').count(),3);
      assert(await save.isDisabled());
      const checkSaveContrast=()=>checkBookContrast(page.locator('#booking-payment-form'),390,'#payment-submit');
      assert.equal(await save.evaluate(el=>getComputedStyle(el).opacity),'1');
      await checkSaveContrast();
      await line(due.bookingId).getByRole('checkbox').check();
      assert(await save.isEnabled());
      await checkSaveContrast();
      await save.hover();await checkSaveContrast();
      await page.mouse.move(0,0);
      await save.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');
      assert(await save.evaluate(el=>el.matches(':focus-visible')));
      await checkSaveContrast();
      assert.equal(await total.inputValue(),'31.50');
      await line(due.bookingId).getByRole('spinbutton').fill('20');
      assert.equal(await total.inputValue(),'20.00');
      await total.fill('50');
      assert.match(await page.locator('#payment-split').innerText(),/30\.00 remains as credit/);
      await line(siblingPackage.bookingId).getByRole('checkbox').check();
      const future=line(siblingPackage.bookingId).getByRole('spinbutton');
      assert.equal(await future.inputValue(),'30.00');
      await future.fill('100');assert(await save.isDisabled());
      await future.fill('30.01');assert.match(await page.locator('#payment-split').innerText(),/0\.01 more/);
      await future.fill('30');assert(await save.isEnabled());
      await line(third.bookingId).getByRole('checkbox').check();assert(await save.isDisabled());
      await line(third.bookingId).getByRole('checkbox').uncheck();assert(await save.isEnabled());
      assert.match(await page.locator('#payment-split').innerText(),/50\.00 across 2 sessions/);
      assert(await choices.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.getByRole('radio',{name:'E-transfer'}).check();await page.locator('#payment-reference').fill('family123');
      await save.click();
      const saving=page.locator('#home-unpaid-list .payment-saving-row');
      await saving.getByText('Saving…',{exact:true}).waitFor();
      await saving.getByText('$43.00 expected owing',{exact:true}).waitFor();
      assert.equal(await recentLink(page,received).count(),0,'Pending payments have no recent receipt');
      assert(await saving.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=document.documentElement.clientWidth+1),'The family name, saving state and estimate fit the phone');
      receipt.resolve();await page.waitForLoadState('networkidle');
      // Older servers send the reconciled whole list. Count the sibling's booking once, and exclude the other payer.
      await overviewReceipt(page,due.familyName,50).filter({hasText:'$43.00 still owing.'}).waitFor();
      await recentLink(page,received).waitFor();
      assert.deepEqual(await page.locator('#home-recent-payments-list a').evaluateAll(links=>links.map(link=>link.hash)),
        [received,sameDay,earlier].map(receiptHash),'A confirmed receipt moves to the top and displaces the oldest of the three');
      assert.equal(submitted.familyId,due.familyId);assert.equal(submitted.reference,'FAMILY123');
      assert.deepEqual(submitted.items,[{bookingId:due.bookingId,dueCents:3150,applyCents:2000},{bookingId:siblingPackage.bookingId,dueCents:9525,applyCents:3000,timing:'advance'}]);
      assert.equal(new URL(page.url()).hash,'#view=home');
      await f.context.route('**/workspace/api/refresh',async route=>{await rosterRefresh.promise;await route.fallback();});
      await page.locator('#refresh').click();
      await page.locator('#desk-loading').waitFor();
      const statement=await tapConfirmation(page,received);
      const lines=statement.locator('.receipt-allocations li');
      await lines.filter({hasText:due.playerName}).getByText('$20.00',{exact:true}).waitFor();
      await lines.filter({hasText:siblingPackage.sessionLabel}).getByText('$30.00',{exact:true}).waitFor();
      assert.equal(await lines.count(),2);
      assert.equal(await expandedReceipt(page,sameDay.id).count(),0,'Same payer, date, amount and method still lead to the exact receipt');
      rosterRefresh.resolve();await page.locator('#desk-loading').waitFor({state:'hidden'});
      await lines.first().waitFor();
      assert.equal(new URL(page.url()).hash,receiptHash(received),'A roster refresh finishing in Books preserves the opened receipt');
      await page.reload();await lines.first().waitFor();
      assert.equal(new URL(page.url()).hash,receiptHash(received),'Reload retains the receipt link');
      await page.goBack();await page.locator('#panel-home').waitFor();
      await page.goForward();await lines.first().waitFor();
      assert.equal(f.requests.filter(r=>r.path.endsWith('/receipt-allocation-options')).length,0,'Viewing a receipt never starts reallocation');
      assert.deepEqual(f.errors,[]);
    }finally{rosterRefresh.resolve();receipt.resolve();await f.context.close();}
  }
  {
    const sibling={...due,bookingId:recordId(211),playerName:'Sibling with an older balance'};
    const verified=Promise.withResolvers();
    const f=await fixture({...emptyHome,books:[due,sibling],paymentRecording:true});
    try{
      const {page}=f;
      await f.context.route('**/workspace/api/session-books',async route=>{
        if(route.request().postDataJSON().view!=='statement')return route.fallback();
        await verified.promise;await route.fulfill({json:{rows:[{...due,amountDue:7},siblingPackage]}});
      });
      await page.locator('#home-unpaid-list a').click();
      assert(await page.locator('#payment-amount').isVisible());
      await page.locator('#payment-target').selectOption({label:'Choose sessions'});
      const choices=page.locator('#payment-allocations'),total=page.locator('#payment-amount');
      await choices.getByRole('checkbox').nth(0).check();
      await choices.getByRole('spinbutton').first().fill('10');
      await choices.getByRole('checkbox').nth(1).check();
      await choices.getByRole('spinbutton').nth(1).fill('5');
      await page.getByRole('radio',{name:'Cash'}).check();
      assert.equal(await total.inputValue(),'15.00');
      verified.resolve();
      await choices.getByText(siblingPackage.playerName,{exact:true}).waitFor();
      assert.equal(await total.inputValue(),'15.00','A removed booking cannot silently change the receipt total');
      assert.equal(await choices.getByRole('spinbutton').inputValue(),'10');
      assert.equal(await choices.getByRole('spinbutton').getAttribute('max'),'7.00');
      assert(await page.locator('#payment-submit').isDisabled());
      assert(await page.getByRole('radio',{name:'Cash'}).isChecked());
      await choices.getByRole('spinbutton').fill('7');
      assert.match(await page.locator('#payment-split').innerText(),/8\.00 remains as credit/);
      await choices.getByRole('checkbox',{name:new RegExp(siblingPackage.playerName)}).check();
      assert.equal(await choices.getByRole('spinbutton').nth(1).inputValue(),'8.00');
      assert(await page.locator('#payment-submit').isEnabled());
      assert.deepEqual(f.errors,[]);
    }finally{verified.resolve();await f.context.close();}
  }
  for(const scenario of ['home','books','partly-due']){
    const start=scenario==='books'?'books':'home';
    const camp={...siblingPackage,...(scenario==='partly-due'?{status:'due',attendanceBilled:true,amountDue:12,amountUpcoming:83.25}:{})};
    const ledger=start==='home'?[due,camp,paid]:[camp];
    const f=await fixture({...emptyHome,hash:'#view='+start,books:ledger,paymentRecording:true});
    const receipt=Promise.withResolvers();
    try{
      const {page}=f;let writes=0;
      await f.context.route('**/workspace/api/booking-payment',async route=>{
        const command=route.request().postDataJSON();writes++;
        assert.equal(command.familyId,camp.familyId);
        assert.deepEqual(command.items,[{bookingId:camp.bookingId,applyCents:2000,dueCents:9525,timing:'advance'}]);
        await receipt.promise;
        Object.assign(camp,{amountPaid:50,amountDue:0,amountUpcoming:75.25,amountOutstanding:75.25,status:'package'});
        return route.fulfill({json:{saved:true,balanceSnapshot:{rows:start==='home'?[due]:[],checkedAt:Date.now()}}});
      });
      if(start==='home'){
        await page.locator('#home-unpaid-list a').click();
        const statement=page.locator('#unpaid-booking-list .book-statement');
        await statement.getByText(paid.playerName,{exact:false}).first().waitFor();
        assert(await page.locator('#payment-amount').isVisible());
        assert.equal(await page.locator('#payment-amount').inputValue(),scenario==='partly-due'?'43.50':'31.50');
        await statement.getByRole('button',{name:/^Pay ahead/}).click();
      }else{
        await page.locator('#books-list').getByRole('button',{name:/Record a payment/}).click();
      }
      assert.equal(await page.locator('#payment-target').inputValue(),camp.bookingId);
      assert.equal(await page.locator('#payment-amount').inputValue(),'95.25');
      await page.locator('#payment-amount').fill('20');
      await page.getByRole('radio',{name:'Cash'}).check();
      await page.locator('#payment-submit').click();
      await page.locator('#home-unpaid-list .payment-saving-row').getByText(start==='home'?'$31.50 expected owing':'$0.00 expected owing',{exact:true}).waitFor();
      receipt.resolve();await page.waitForLoadState('networkidle');
      assert.equal(writes,1);assert.equal(new URL(page.url()).hash,'#view=home');
      if(start==='home')await page.locator('#home-unpaid-list').getByText('$31.50',{exact:true}).waitFor();
      await openDestination(page,'books');
      await page.locator('#books-upcoming').getByText('$75.25',{exact:true}).waitFor();
      assert.deepEqual(f.errors,[]);
    }finally{receipt.resolve();await f.context.close();}
  }
  for (const warm of [true,false]) {
    let openRoster,openBooks;
    const deskGate=new Promise(resolve=>{openRoster=resolve;}),booksGate=new Promise(resolve=>{openBooks=resolve;});
    const f=await fixture({...emptyHome,books,priorityStart:true,openingUnpaid:warm,deskGate,booksGate});
    try {
      await f.page.setViewportSize({width:390,height:844});
      const family=f.page.locator('#home-unpaid-list').getByRole('link',{name:/Avery Fictional.*31.50/});
      if(!warm){
        await f.page.emulateMedia({reducedMotion:'reduce'});
        assert(await f.page.locator('#home-unpaid-status').getByText('Checking balances…',{exact:true}).isVisible());
        assert(await f.page.locator('.balance-placeholder').isVisible());
        assert.equal(await f.page.locator('#home-unpaid-list li').count(),0);
        assert.equal(await f.page.locator('#opening-overview').evaluate(el=>el.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length),0);
        openBooks();
      }
      await family.waitFor();
      assert(await f.page.locator('.balance-placeholder').isHidden());
      assert(await f.page.locator('#app').isHidden(),'Balances are visible while the roster is still pending');
      if(warm){
        await family.click();openRoster();
        await f.page.locator('#selected-balance').getByText(/31.50/).first().waitFor();
        openBooks();
      }else{
        openRoster();await f.page.locator('#app').waitFor();
        await f.page.locator('#panel-home #home-unpaid-list').getByRole('link',{name:/Avery Fictional.*31.50/}).waitFor();
      }
      await f.page.waitForLoadState('networkidle');
      assert.equal(reads(f).filter(r=>r.payload.view==='unpaid').length,1,'Each balances-first sign-in starts one background check');
      assert.deepEqual(f.errors,[]);
    }finally{openBooks();openRoster();await f.context.close();}
  }
  const lastChecked=[due,{...otherParent,familyName:'Settled Fictional',contact:null}];
  const changed={...due,amountPaid:30,amountDue:12,amountOutstanding:12};
  for(const order of ['balances-first','roster-first','refresh-fails','access-revoked']){
    let releaseRoster,releaseBalances;
    const deskGate=new Promise(resolve=>{releaseRoster=resolve;});
    const booksGate=new Promise(resolve=>{releaseBalances=resolve;});
    const phone=order==='balances-first'?{width:390,height:844}:undefined;
    const previousReceipt={id:recordId(979),familyId:due.familyId,amount:12,method:'Cash',date:'2026-10-28'};
    const recent=order==='access-revoked'?[recentPayment(previousReceipt,due.familyName,Date.parse('2026-10-28T18:00:00Z'))]:[];
    const f=await fixture({...emptyHome,role:order==='roster-first'?'admin':'owner',familyAccess:true,booksAvailable:order!=='access-revoked',books:[changed],openingUnpaid:lastChecked,recentPayments:recent,priorityStart:true,deskGate,booksGate,viewport:phone});
    try{
      const {page}=f,list=page.locator('#home-unpaid-list'),status=page.locator('#home-unpaid-status');
      const stale=list.getByRole('link',{name:/Avery Fictional.*31.50/});
      const current=list.getByRole('link',{name:/Avery Fictional.*12.00/});
      const settled=list.getByRole('link',{name:/Settled Fictional.*24.50/});
      await stale.waitFor();await settled.waitFor();
      assert(await page.locator('#app').isHidden(),'Last checked amounts render before either live request finishes');
      assert.match(await status.innerText(),/last checked/i);
      if(order==='balances-first'||order==='roster-first')await stale.focus();
      await page.evaluate(() => document.fonts.ready);
      // A wrapped mobile header requires room to preserve the row even on a short roster.
      if(order==='balances-first')await page.addStyleTag({content:'#app .page-heading {padding-top:55px !important;}'});
      const openingLink=await stale.elementHandle();
      const openingPosition=await stale.boundingBox();
      if(order==='roster-first'){
        releaseRoster();await page.locator('#panel-home').waitFor();
        assert(await stale.isVisible()&&await settled.isVisible(),'The roster handoff preserves the pending balances');
      }
      if(order==='access-revoked'){
        await recentLink(page,previousReceipt).waitFor();
        releaseBalances({status:403,json:{error:'ACCESS_DENIED'}});
        await stale.waitFor({state:'detached'});
        releaseRoster();await page.locator('#panel-home').waitFor();
        assert.equal(await list.textContent(),'','Revoked access clears the saved families and amounts');
        assert.equal(await page.locator('#home-recent-payments-list a').count(),0,'Revoking Books access clears the previously authorized receipts');
        assert(await page.locator('#nav-books').isHidden());
      }else if(order==='refresh-fails'){
        releaseBalances({status:503,json:{error:'BOOKS_UNAVAILABLE'}});
        await status.filter({hasText:/could not update|unavailable/i}).waitFor();
        releaseRoster();await page.locator('#panel-home').waitFor();
        await status.filter({hasText:/could not update|unavailable/i}).waitFor();
        assert.match(await status.innerText(),/last checked/i);
        assert(await stale.isVisible()&&await settled.isVisible(),'A temporary ledger failure keeps the last checked balances visible');
        await page.locator('#home-unpaid').getByRole('button',{name:/retry/i}).click();
        await current.waitFor();assert.equal(await settled.count(),0,'Retry applies the checked balances');
      }else{
        releaseBalances();await current.waitFor();
        assert.equal(await settled.count(),0,'Families with a settled balance disappear automatically');
        if(order==='balances-first'){
          assert(await page.locator('#app').isHidden(),'Live balances update even while the roster is pending');
          releaseRoster();await page.locator('#panel-home').waitFor();
        }
        assert(await current.isVisible()&&await settled.count()===0,'A late roster cannot replace the new amounts with an older snapshot');
        const readyPosition=await current.boundingBox();
        assert(Math.abs(readyPosition.y-openingPosition.y)<8&&Math.abs(readyPosition.x-openingPosition.x)<8,
          `The first family stays in place as the roster loads (${order}): ${JSON.stringify(openingPosition)} → ${JSON.stringify(readyPosition)}`);
        assert(await current.evaluate(el=>el===document.activeElement),'The focused family stays selected through the balance update and roster handoff');
        assert(await current.evaluate((el,original)=>el===original,openingLink),'A refresh keeps the original touch target for an unpaid family');
      }
      await page.waitForLoadState('networkidle');
      assert.equal(reads(f).length,order==='refresh-fails'?2:1);
      assert(reads(f).every(r=>r.payload.view==='unpaid'&&r.refresh==='unpaid'),'Background and retry reads request a current ledger check');
      assert.deepEqual(f.errors,[]);
    }finally{releaseBalances();releaseRoster();await f.context.close();}
  }
  for(const handoff of ['after-payment','after-receipt','during-entry','during-payment']){
    const checkAfterSave=Promise.withResolvers();
    let openRoster,openDetails,finishOldRead;
    const deskGate=new Promise(resolve=>{openRoster=resolve;}),detailGate=new Promise(resolve=>{openDetails=resolve;});
    const booksGate=handoff==='after-payment'?new Promise(resolve=>{finishOldRead=resolve;}):undefined;
    const received={id:recordId(963),familyId:due.familyId,method:'Cash',date:'2026-10-29',amount:31.50,unapplied:0,
      allocations:[{bookingId:due.bookingId,amount:31.50,booking:due}]};
    const rows=[{...due}],f=await fixture({...emptyHome,books:rows,receipts:[received],priorityStart:true,openingUnpaid:true,paymentRecording:true,deskGate,detailGate,booksGate});
    try{
      const {page}=f;await page.setViewportSize({width:390,height:844});
      let writes=0,finishPayment;
      const paymentGate=new Promise(resolve=>{finishPayment=resolve;});
      await f.context.route('**/workspace/api/booking-payment',async route=>{
        const payment=route.request().postDataJSON();writes++;
        assert.equal(route.request().headers()['x-coach-payment-balance'],'payer');
        assert.equal(payment.familyId,due.familyId);assert.equal(payment.items[0].bookingId,due.bookingId);
        assert.equal(payment.items[0].applyCents,3150);if(handoff==='during-payment')await paymentGate;rows.splice(0);
        await route.fulfill({json:{saved:true,paymentConfirmation:{payerName:due.familyName,amountCents:3150,
          ...(handoff==='after-receipt'?{receiptId:received.id,familyId:due.familyId,remainingDueCents:0,paidInFull:true}:
            handoff==='during-payment'?{remainingDueCents:0,paidInFull:false,dueLaterCents:2500}:
            handoff==='during-entry'?{remainingDueCents:0,paidInFull:false,balanceNeedsReview:true}:{})},
          payerBalance:{familyId:due.familyId,rows:[],checkedAt:Date.now()}}});
      });
      await page.locator('#home-unpaid-list a').first().click();
      await page.locator('#unpaid-booking-list').getByText(due.playerName).first().waitFor();
      assert((await page.locator('#unpaid-booking-list').innerText()).includes(due.sessionLabel));
      assert(await page.locator('#payment-amount').isVisible());
      assert.equal(await page.locator('#payment-amount').inputValue(),'31.50','The current balance is ready to record while the roster loads');
      await page.getByRole('radio',{name:'Cash'}).check();
      assert(await page.locator('#app').isHidden());
      if(handoff==='after-payment'){
        await f.context.route('**/workspace/api/session-books',async route=>{
          if(route.request().postDataJSON().view!=='unpaid')return route.fallback();
          await checkAfterSave.promise;await route.fulfill({json:{rows:[],checkedAt:Date.now()}});
        });
      }
      if(handoff==='during-entry'){
        openRoster();await page.locator('#app').waitFor();openDetails();await page.waitForLoadState('networkidle');
        assert.equal(await page.locator('#payment-amount').inputValue(),'31.50');
        assert(await page.getByRole('radio',{name:'Cash'}).isChecked());
      }
      await page.locator('#payment-submit').click();
      if(handoff==='during-payment'){
        const saving=page.locator('#home-unpaid-list .payment-saving-row');
        await saving.getByText('Saving…').waitFor();
        await saving.getByText('$0.00 expected owing',{exact:true}).waitFor();
        assert.equal(new URL(page.url()).hash,'#view=home');
        assert.match(await saving.innerText(),/Avery Fictional/);
        openRoster();await page.locator('#app').waitFor();
        assert(await page.locator('#panel-home').isVisible());
        assert(await saving.isVisible());
        assert(await saving.getByText('$0.00 expected owing',{exact:true}).isVisible(),'The initial roster load retains the pending estimate');
        assert.equal(await page.locator('#home-unpaid-list a').count(),0);
        finishPayment();
      }
      await page.waitForFunction(()=>document.querySelector('#home-unpaid').hidden&&!document.querySelector('#opening-overview #unpaid-bookings'));
      if(handoff==='after-receipt'){
        await overviewReceipt(page,due.familyName,31.5).filter({hasText:'Paid in full.'}).waitFor();
        const statement=await tapConfirmation(page,received);
        openDetails();
        const allocation=statement.locator('.receipt-allocations li').filter({hasText:due.sessionLabel});
        await allocation.getByText('$31.50',{exact:true}).waitFor();
        assert(await page.locator('#app').isHidden(),'Opening a receipt is independent of roster loading');
        openRoster();await page.locator('#app').waitFor();
        await page.locator('#panel-books').waitFor();await allocation.waitFor();
        assert.equal(new URL(page.url()).hash,receiptHash(received));
        assert.equal(writes,1);assert.deepEqual(f.errors,[]);
        continue;
      }
      const reported=handoff==='during-payment'?'Nothing due now. $25.00 due later.':
        handoff==='during-entry'?'See balance in Books.':'Nothing due now.';
      const confirmation=overviewReceipt(page,due.familyName,31.5).filter({hasText:reported});
      await confirmation.waitFor();
      assert.equal(await page.locator('#overview-payment-confirmation a').count(),0,'A legacy confirmation without an exact receipt ID stays informational');
      assert.doesNotMatch(await confirmation.innerText(),/paid in full/i,'Zero due now alone does not settle upcoming or unresolved balances');
      // A check started before payment must never restore the settled debt.
      finishOldRead?.({json:{rows:[due],checkedAt:Date.parse('2026-10-29T17:59:00Z')}});
      openDetails();openRoster();await page.locator('#app').waitFor();
      assert(await page.locator('#home-unpaid').isHidden(),'The roster cannot restore the paid family while balances are checking');
      assert(await confirmation.isVisible(),'The confirmation remains visible after the last unpaid row disappears and the roster opens');
      checkAfterSave.resolve();await page.waitForLoadState('networkidle');
      assert.equal(writes,1);assert(await page.locator('#home-unpaid').isHidden());assert.equal(new URL(page.url()).hash,'#view=home');
      if(handoff==='during-payment'){
        await page.locator('#logout').click();await page.locator('#login').waitFor();
        assert.equal((await page.locator('#overview-payment-confirmation').allTextContents()).join('').trim(),'','Signing out clears the private receipt');
      }
      assert.deepEqual(f.errors,[]);
    }finally{checkAfterSave.resolve();finishOldRead?.();openRoster();openDetails();await f.context.close();}
  }
  let releaseRoster,releaseDetails;
  const pendingRoster=new Promise(resolve=>{releaseRoster=resolve;});
  const pendingDetails=new Promise(resolve=>{releaseDetails=resolve;});
  const pendingRows=[{...due}];
  const pendingPayment=await fixture({...emptyHome,books:pendingRows,priorityStart:true,openingUnpaid:true,paymentRecording:true,deskGate:pendingRoster,detailGate:pendingDetails});
  try{
    const {page}=pendingPayment;
    let submissions=0;
    await pendingPayment.context.route('**/workspace/api/booking-payment',async route=>{
      const command=route.request().postDataJSON();submissions++;
      assert.deepEqual(command.items,[{bookingId:due.bookingId,applyCents:1200,dueCents:3150}]);
      Object.assign(pendingRows[0],{amountDue:19.5,amountOutstanding:19.5});
      await route.fulfill({json:{saved:true}});
    });
    await page.locator('#home-unpaid-list a').first().click();
    assert(await page.locator('#payment-amount').isVisible());
    assert.equal(await page.locator('#payment-amount').inputValue(),'31.50');
    await page.locator('#payment-amount').fill('12');
    await page.getByRole('radio',{name:'Cash'}).check();
    releaseRoster();await page.locator('#app').waitFor();releaseDetails();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('#payment-amount').inputValue(),'12','A partial amount survives the roster loading');
    await page.locator('#payment-submit').click();
    await page.locator('#home-unpaid-list a').getByText('$19.50',{exact:true}).waitFor();
    assert.equal(submissions,1);
    assert.deepEqual(pendingPayment.errors,[]);
  }finally{releaseRoster();releaseDetails();await pendingPayment.context.close();}

  const opening = await fixture({...emptyHome,books,openingUnpaid:true});
  try {
    await opening.page.locator('#home-unpaid-list').getByRole('link',{name:/Avery Fictional.*31.50/}).waitFor();
    await opening.page.waitForLoadState('networkidle');
    assert.equal(reads(opening).length,0,'Opening balances render without a second lookup');
  } finally { await opening.context.close(); }
  const tapped=await fixture({...emptyHome,books:[due],paymentRecording:true,viewport:{width:390,height:844}});
  try{
    const {page}=tapped,detail=page.locator('#panel-books #unpaid-bookings');
    const releases=[Promise.withResolvers(),Promise.withResolvers(),Promise.withResolvers()];
    let checks=0;
    await page.locator('#home-unpaid-list a').first().waitFor();
    await tapped.context.route('**/workspace/api/session-books',async route=>{
      if(route.request().postDataJSON().view!=='unpaid'){
        const headers=route.request().headers();
        assert.equal(headers['x-coach-balance'],'family-'+due.familyId);
        assert.equal(headers['x-coach-balance-checked'],checks===0?String(Date.parse('2026-10-29T18:00:00Z')):undefined,'Retry requests a fresh statement');
      }
      await route.fulfill(await releases[checks++].promise);
    });
    const onTap=await page.locator('#home-unpaid-list a').first().evaluate(link=>{
      link.click();
      const amount=document.querySelector('#payment-amount'),rect=amount.getBoundingClientRect();
      return {amount:amount.value,canRecord:rect.height>0&&rect.top>=0&&rect.bottom<=innerHeight,
        typing:document.activeElement===amount,statementRows:document.querySelectorAll('#unpaid-booking-list .books-record').length};
    });
    assert.deepEqual(onTap,{amount:'31.50',canRecord:true,typing:false,statementRows:0});
    const status=detail.locator('#selected-balance-status'),amount=detail.locator('#payment-amount');
    assert.match(await status.innerText(),/Last checked.*Updating booking details/);
    assert(await detail.locator('#payment-amount').isVisible());
    await amount.fill('7');await detail.getByRole('radio',{name:'Cash'}).check();
    releases[0].resolve({status:503,json:{error:'SESSION_BOOKS_UNAVAILABLE'}});
    await status.getByText(/Could not update/).waitFor();
    await detail.getByRole('button',{name:'Retry'}).click();
    assert.equal(await amount.inputValue(),'7');assert(await amount.isVisible());
    releases[1].resolve({json:{rows:[{...due,amountDue:15}],checkedAt:Date.now()}});
    await detail.locator('#selected-balance').getByText('$15.00 owing').waitFor();
    assert.equal(await amount.inputValue(),'7');assert.equal(await amount.getAttribute('max'),null,'Family receipts can exceed the balance and retain the difference as credit');
    assert(await detail.getByRole('radio',{name:'Cash'}).isChecked());
    await tapped.context.route('**/workspace/api/booking-payment',route=>{
      assert.equal(route.request().headers()['x-coach-expected-owing-cents'],'800','The newer C$15 statement supersedes the old C$31.50 Overview balance');
      return route.fulfill({status:409,json:{error:'PAYMENT_LEDGER_CHANGED'}});
    });
    await detail.locator('#payment-submit').click();
    releases[2].resolve({json:{rows:[],checkedAt:Date.now()}});
    await page.locator('#panel-home').waitFor();
    await page.locator('#home-unpaid').waitFor({state:'hidden'});
    assert(await page.locator('#global-error').isVisible());
    assert.deepEqual(tapped.errors,[]);
  }finally{await tapped.context.close();}
  {
    const sibling={...due,bookingId:recordId(254),playerId:recordId(154),amountDue:24,amountOutstanding:24};
    const detail={json:{rows:[due],payerDueCents:5550,checkedAt:Date.now()}};
    const f=await fixture({...emptyHome,books:[sibling],hash:'#view=books&balance=booking-'+due.bookingId,
      detailGate:Promise.resolve(detail),paymentRecording:true,viewport:{width:390,height:844}});
    const receipt=Promise.withResolvers();
    try{
      const {page}=f;
      await f.context.route('**/workspace/api/booking-payment',async route=>{
        assert.equal(route.request().headers()['x-coach-expected-owing-cents'],'2400');
        assert.deepEqual(route.request().postDataJSON().items,[{bookingId:due.bookingId,dueCents:3150,applyCents:3150}]);
        await receipt.promise;
        await route.fulfill({json:{saved:true,balanceSnapshot:{rows:[sibling],checkedAt:Date.now()}}});
      });
      await page.locator('#selected-balance').getByText('$31.50 owing').waitFor();
      if(!await page.locator('#payment-amount').isVisible())await page.locator('#payment-entry > summary').click();
      await page.getByRole('radio',{name:'Cash'}).check();
      assert.deepEqual(reads(f).map(r=>r.payload.view),['statement'],'The direct booking has never loaded the Overview or Books directory');
      await page.locator('#payment-submit').click();
      const saving=page.locator('#home-unpaid-list .payment-saving-row');
      await saving.getByText('$24.00 expected owing',{exact:true}).waitFor();
      receipt.resolve();await page.locator('#home-unpaid-list a').getByText('$24.00',{exact:true}).waitFor();
      assert.deepEqual(f.errors,[]);
    }finally{receipt.resolve();await f.context.close();}
  }
  const empty = await fixture({...emptyHome,books:[]});
  try {
    await empty.page.waitForLoadState('networkidle');
    assert.deepEqual(reads(empty).map(r=>r.payload),[{view:'unpaid'}]);
    for(const selector of ['#home-unpaid','#home-attention','.home-command-row']) assert(await empty.page.locator(selector).isHidden(),selector+' stays hidden on an empty Overview');
    assert.deepEqual(empty.errors,[]);
  } finally { await empty.context.close(); }

  const f = await fixture({...emptyHome,books});
  try {
    const {page} = f;
    const unpaid = page.locator('#home-unpaid');
    await unpaid.locator(':scope > summary').getByText('Unpaid sessions (1 family)',{exact:true}).waitFor();
    await page.waitForLoadState('networkidle');
    assert(await page.locator('#home-attention').isVisible(),'One unpaid session keeps the otherwise-empty attention card visible');
    assert(await page.locator('#home-mail-summary').isHidden());
    assert(await page.locator('#home-registration-review').isHidden());
    assert.equal(await page.locator('#home-priorities').evaluate(el=>el.childElementCount),0);
    assert.equal(await unpaid.evaluate(el=>el.open),true);
    assert.equal(await unpaid.locator('#home-unpaid-list > li').count(),1,'The outstanding amount is visible on opening');
    assert.deepEqual(reads(f).map(r=>r.payload),[{view:'unpaid'}]);
    const homeRow=unpaid.locator('#home-unpaid-list li');
    const booking=homeRow.getByRole('link');
    await booking.waitFor();
    assert.equal(await homeRow.count(),1);
    assert.deepEqual(await booking.locator(':scope > *').allTextContents(),[due.familyName,'$31.50']);
    const details=page.locator('#panel-books #unpaid-bookings');
    await booking.click();
    const entry=details.locator('.book-statement');
    await page.waitForLoadState('networkidle');
    await entry.locator('.books-record summary').first().click();
    await entry.getByText(due.location,{exact:true}).first().waitFor();
    for(const value of [due.playerName,due.sessionLabel,due.time,due.location,due.bookingType,due.attendanceStatus,due.contact.guardian,'42.00','10.50','31.50']){
      assert((await entry.innerText()).includes(value),'In-app details show '+value);
    }
    assert.equal(await details.locator('a[href^="http"]').count(),0);
    for(const width of [320,390,1365]){
      await page.setViewportSize({width,height:900});
      await checkBookContrast(entry,width);
      assert(await entry.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Family statement fits at '+width);
    }
    assert.equal(new URL(page.url()).hash,'#view=books&balance=family-'+due.familyId);
    assert.equal(await page.getByRole('dialog').count(),0);
    await page.reload();await entry.waitFor();
    assert((await entry.innerText()).includes(due.playerName));
    await details.getByRole('link',{name:/All Books/}).click();
    const list = page.locator('#books-list');
    await list.locator('.books-group').first().waitFor();
    assert.equal(await page.locator('#books-filter').inputValue(),'attention','Open Books starts with outstanding balances and review work');
    assert.equal(await list.getAttribute('data-mode'),'family','Open Books starts with parents');
    await selectMode(page,'list');
    const row = list.locator('.books-record').filter({hasText:due.playerName});
    await row.locator('summary').click();
    await row.getByRole('link',{name:due.contact.email}).waitFor();
    assert.equal(await row.locator('a[href^="http"]').count(),0,'Expanded Books details stay inside Coach Desk');
    for(const value of [due.sessionLabel,due.location,due.time,due.contact.guardian,due.contact.email,due.contact.phone,'42.00','10.50','31.50'])
      assert((await row.innerText()).includes(value),'Ledger shows '+value);
    assert.equal(await row.getByRole('link',{name:due.contact.email}).getAttribute('href'),'mailto:'+due.contact.email);
    assert.equal(await row.getByRole('link',{name:due.contact.phone}).getAttribute('href'),'tel:6045550132');
    await page.locator('#books-filter').selectOption('due');
    assert.equal(await list.locator('.books-record').count(),1);
    assert.match(await list.innerText(),/Taylor Fictional/);
    await page.locator('#books-filter').selectOption('paid');
    assert.equal(await list.locator('.books-record').count(),1);
    assert.match(await list.innerText(),/Robin Fictional/);
    await page.locator('#books-filter').selectOption('review');
    assert.match(await list.innerText(),/Casey Fictional/);
    assert(!/\$0\.00/.test(await list.innerText()),'Unknown values stay distinct from an actual zero');
    await page.locator('#books-filter').selectOption('booking');
    assert.match(await list.innerText(),/Casey Fictional/);
    assert.equal(await list.locator('.books-record').count(),1);
    assert.deepEqual(reads(f).map(r=>r.payload),[{view:'unpaid'},{view:'statement'},{view:'statement'},{}],'Filters reuse the directory read');
    await page.locator('#books-filter').selectOption('all');

    await finishReadAfterExit(f,async()=>{await openDestination(page,'home');await page.locator('#panel-home').waitFor();});
    await openDestination(page,'books');
    await list.locator('.books-group').first().waitFor();
    await finishReadAfterExit(f,async()=>{await page.locator('#logout').click();await page.locator('#login').waitFor();});
    assert.deepEqual(f.errors,[]);
  } finally { await f.context.close(); }

  {
    const requested={id:recordId(965),familyId:due.familyId,method:'Cash',date:'2026-10-29',amount:18,unapplied:0,
      allocations:[{bookingId:due.bookingId,amount:18,booking:due}]};
    const ledger=[{...requested,familyId:otherParent.familyId,allocations:[{bookingId:otherParent.bookingId,amount:18,booking:otherParent}]},
      {...requested,id:recordId(966)}];
    const f=await fixture({...emptyHome,hash:receiptHash(requested),receipts:ledger,books:[],paymentRecording:true});
    try{
      const {page}=f;
      await page.locator('#selected-balance-retry').waitFor();
      assert.match(await page.locator('#selected-balance-status').innerText(),/receipt.*unavailable/i);
      assert.equal(await page.locator('#unpaid-booking-list .statement-receipt[open]').count(),0,
        'A missing receipt must not open the similar payment or a receipt belonging to a different family');
      ledger[0]=requested;
      await page.locator('#selected-balance-retry').click();
      await expandedReceipt(page,requested.id).locator('.receipt-allocations li').getByText('$18.00',{exact:true}).waitFor();
      assert.equal(new URL(page.url()).hash,receiptHash(requested));
      assert.equal(f.requests.filter(r=>r.path.endsWith('/booking-payment')).length,0,'Retry only rereads the statement');
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  for(const start of ['home','books']){
    const rows=[due,siblingPackage,paid,otherParent],receipt={familyId:due.familyId,method:'Cash',date:'2026-10-15',amount:40};
    const f=await fixture({...emptyHome,hash:'#view='+start,books:rows,receipts:[
      {...receipt,id:recordId(901),unapplied:0,allocations:[{bookingId:due.bookingId,amount:10.5},{bookingId:siblingPackage.bookingId,amount:29.5}]},
      {...receipt,id:recordId(902),unapplied:4,allocations:[{bookingId:paid.bookingId,amount:36}]},
      {...receipt,id:recordId(903),unapplied:40,allocations:[]},
      {...receipt,id:recordId(904),familyId:otherParent.familyId,unapplied:0,allocations:[{bookingId:otherParent.bookingId,amount:40}]}
    ]});
    try{
      const {page}=f;await page.setViewportSize({width:start==='home'?320:1365,height:900});
      if(start==='home')await page.locator('#home-unpaid-list a[href$="'+due.familyId+'"]').click();
      else await page.locator('[data-account="family:'+due.familyId+'"] > details > summary').click();
      const receipts=page.locator('.statement-receipts:visible'),items=receipts.locator(':scope > li > details');
      await items.first().waitFor();
      assert.equal(await items.count(),3);
      const before=reads(f).length;
      await items.nth(0).locator('summary').press('Enter');
      const first=items.nth(0).locator('.receipt-allocations li');
      await first.first().waitFor();
      assert.equal(await first.getByRole('button').count(),0,'Read-only statements show the breakdown without move controls');
      assert.equal(await first.count(),2);
      assert.match(await first.nth(0).innerText(),/Friday after-school training[\s\S]*Taylor Fictional[\s\S]*10\.50/);
      assert.match(await first.nth(1).innerText(),/Winter camp[\s\S]*Jordan Fictional[\s\S]*29\.50/i);
      assert(!(await items.nth(0).innerText()).includes('$30.00'),'Shows this receipt’s allocation, not the booking lifetime total');
      if(start==='books'){
        await page.locator('#books-refresh').click();
        await page.waitForFunction(()=>!document.querySelector('#books-refresh').disabled);
        await first.first().waitFor();
        assert(await items.nth(0).evaluate(el=>el.open),'Refresh preserves the exact receipt');
        assert(!await items.nth(1).evaluate(el=>el.open));
      }
      await items.nth(1).locator('summary').click();
      assert.match(await items.nth(1).locator('.receipt-breakdown').innerText(),/Robin Fictional[\s\S]*36\.00[\s\S]*Awaiting allocation[\s\S]*4\.00/);
      await items.nth(2).locator('summary').click();
      await items.nth(2).locator('.receipt-unapplied').waitFor();
      assert.equal(await items.nth(2).locator('.receipt-allocations li').count(),0);
      assert.equal(reads(f).length,before+(start==='books'?1:0),'Tapping a receipt never rereads the ledger');
      assert(await receipts.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  for(const start of ['books','home']){
    const rows=[{...due},{...siblingPackage}],receipt={id:recordId(910),familyId:due.familyId,method:'Cash',date:'2026-10-15',amount:40,unapplied:40,allocations:[]};
    const f=await fixture({...emptyHome,hash:'#view='+start,books:rows,receipts:[receipt],paymentRecording:true});
    try{
      const {page}=f,writes=[];
      await page.setViewportSize({width:start==='home'?320:1365,height:900});
      await f.context.route('**/workspace/api/receipt-allocation-options',route=>{
        assert.deepEqual(route.request().postDataJSON(),{familyId:due.familyId,receiptId:receipt.id});
        return route.fulfill({json:{rows,unappliedCents:4000}});
      });
      await f.context.route('**/workspace/api/booking-payment',async route=>{
        const command=route.request().postDataJSON();writes.push(command);
        if(writes.length===1)return route.fulfill({status:503,json:{error:'PAYMENT_PENDING'}});
        assert.deepEqual(writes[0],command);
        assert.deepEqual(command.items,[{bookingId:due.bookingId,applyCents:1050,dueCents:3150},
          {bookingId:siblingPackage.bookingId,applyCents:2000,dueCents:9525,timing:'advance'}]);
        assert.equal(command.receiptId,receipt.id);assert.equal(command.unappliedCents,4000);
        for(const field of ['method','date','reference'])assert(!(field in command));
        receipt.unapplied=9.5;receipt.allocations=command.items.map(i=>({bookingId:i.bookingId,amount:i.applyCents/100}));
        rows[0].amountDue=21;rows[0].amountOutstanding=21;rows[0].amountPaid+=10.5;
        rows[1].amountUpcoming-=20;rows[1].amountOutstanding-=20;rows[1].amountPaid+=20;
        return route.fulfill({json:{saved:true,allocationSaved:true}});
      });
      if(start==='home')await page.locator('#home-unpaid-list a[href$="'+due.familyId+'"]').click();
      else await page.locator('[data-account="family:'+due.familyId+'"] > details > summary').click();
      const history=page.locator('.statement-receipts:visible');
      await history.getByRole('button',{name:'$40.00 awaiting allocation'}).click();
      const form=history.locator('form'),checks=form.getByRole('checkbox'),amounts=form.locator('input[type="number"]'),apply=form.getByRole('button',{name:'Apply to sessions'});
      assert.equal(await form.locator('input[type="date"],input[type="radio"]').count(),0);
      await checks.nth(0).check();await amounts.nth(0).fill('10.50');
      await checks.nth(1).check();assert.equal(await amounts.nth(1).inputValue(),'29.50');
      await amounts.nth(1).fill('35');assert(await apply.isDisabled());
      await amounts.nth(1).fill('20');assert.match(await form.innerText(),/9\.50 left on this receipt/);
      assert(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await apply.click();
      await form.getByRole('button',{name:'Retry allocation'}).click();
      await history.getByRole('button',{name:'$9.50 awaiting allocation'}).waitFor();
      await history.locator('summary').click();await history.locator('.receipt-allocations li').first().waitFor();
      assert.equal(await history.locator('.receipt-allocations li').count(),2);assert.equal(writes.length,2);
      assert.equal((await page.locator('#overview-payment-confirmation').allTextContents()).join('').trim(),'','Allocating an existing receipt does not announce a new payment');
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  for(const start of ['books','home']){
    const receipt={id:recordId(913),familyId:due.familyId,method:'Cash',date:'2026-10-15',amount:10.50,unapplied:0,
      allocations:[{bookingId:due.bookingId,amount:10.50}]};
    const rows=[{...due},{...siblingPackage}],f=await fixture({...emptyHome,hash:'#view='+start,books:rows,receipts:[receipt],paymentRecording:true});
    try{
      const {page}=f,writes=[],moving=start==='books'?6.25:10.50;
      await page.setViewportSize({width:start==='home'?320:1280,height:900});
      await f.context.route('**/workspace/api/receipt-allocation-options',route=>{
        assert.deepEqual(route.request().postDataJSON(),{familyId:due.familyId,receiptId:receipt.id,fromBookingId:due.bookingId});
        return route.fulfill({json:{rows:[siblingPackage],fromCents:1050}});
      });
      await f.context.route('**/workspace/api/booking-payment',route=>{
        const cmd=route.request().postDataJSON();writes.push(cmd);
        assert.deepEqual(cmd.items,[{bookingId:siblingPackage.bookingId,dueCents:9525,applyCents:Math.round(moving*100),timing:'advance'}]);
        assert.equal(cmd.fromBookingId,due.bookingId);assert.equal(cmd.receiptId,receipt.id);assert.equal(cmd.fromCents,1050);
        for(const field of ['method','date','reference','unappliedCents'])assert(!(field in cmd));
        if(start==='books'&&writes.length===1)return route.fulfill({status:503,json:{error:'PAYMENT_PENDING'}});
        if(writes.length===2)assert.deepEqual(writes[1],writes[0]);
        receipt.allocations=moving<10.5?[{bookingId:due.bookingId,amount:10.5-moving}]:[];
        receipt.allocations.push({bookingId:siblingPackage.bookingId,amount:moving});
        rows[0].amountDue+=moving;rows[0].amountOutstanding+=moving;rows[0].amountPaid-=moving;
        rows[1].amountUpcoming-=moving;rows[1].amountOutstanding-=moving;rows[1].amountPaid+=moving;
        return route.fulfill({json:{saved:true,allocationSaved:true}});
      });
      if(start==='home')await page.locator('#home-unpaid-list a[href$="'+due.familyId+'"]').click();
      else await page.locator('[data-account="family:'+due.familyId+'"] > details > summary').click();
      const history=page.locator('.statement-receipts:visible');
      await history.locator('summary').click();
      await history.getByRole('button',{name:/Taylor Fictional.*Move amount/i}).click();
      const form=history.locator('form:visible');
      await form.getByRole('radio',{name:/Jordan Fictional/}).check();
      const amount=form.getByRole('spinbutton'),save=form.getByRole('button',{name:'Move amount',exact:true});
      assert.equal(await amount.inputValue(),'10.50');
      await amount.fill('12');assert(await save.isDisabled());await amount.fill(moving.toFixed(2));
      assert.match(await form.innerText(),start==='books'?/4\.25 stays/:/0\.00 stays/);
      assert(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await save.click();
      if(start==='books')await form.getByRole('button',{name:'Retry allocation'}).click();
      await page.waitForFunction(()=>document.querySelector('.receipt-session-action:disabled')===null&&!document.querySelector('.receipt-allocation-form:not([hidden])'));
      const details=history.locator('.statement-receipt');
      assert(await details.evaluate(el=>el.open),'The corrected receipt stays open');
      await history.getByRole('button',{name:/Jordan Fictional.*Move amount/i}).waitFor();
      assert.equal(await history.locator('.receipt-session-action').count(),start==='books'?2:1);
      assert.equal(await details.locator('summary .book-amount').innerText(),'$10.50');
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  for(const start of ['books','home']){
    const full=start==='home',returned=full?10.50:6.25;
    const receipt={id:recordId(916),familyId:due.familyId,method:'Cash',date:'2026-10-15',amount:12.50,unapplied:2,
      allocations:[{bookingId:due.bookingId,amount:10.50}]};
    const rows=[{...due}],f=await fixture({...emptyHome,hash:'#view='+start,books:rows,receipts:[receipt],paymentRecording:true});
    try{
      const {page}=f,writes=[];
      await page.setViewportSize({width:full?320:1280,height:900});
      await f.context.route('**/workspace/api/receipt-allocation-options',route=>{
        const cmd=route.request().postDataJSON();
        assert.equal(cmd.receiptId,receipt.id);
        return route.fulfill({json:cmd.fromBookingId?{rows:full?[]:[siblingPackage],fromCents:1050}:{rows:[siblingPackage],unappliedCents:Math.round(receipt.unapplied*100)}});
      });
      await f.context.route('**/workspace/api/booking-payment',route=>{
        const cmd=route.request().postDataJSON();writes.push(cmd);
        assert.deepEqual({...cmd,id:'test'},{id:'test',familyId:due.familyId,receiptId:receipt.id,fromBookingId:due.bookingId,
          fromCents:1050,returnCents:Math.round(returned*100),payerName:due.familyName});
        if(!full&&writes.length===1)return route.fulfill({status:503,json:{error:'PAYMENT_PENDING'}});
        if(writes.length===2)assert.deepEqual(writes[0],cmd);
        receipt.unapplied+=returned;receipt.allocations=full?[]:[{bookingId:due.bookingId,amount:10.5-returned}];
        rows[0].amountDue+=returned;rows[0].amountOutstanding+=returned;rows[0].amountPaid-=returned;
        return route.fulfill({json:{saved:true,allocationSaved:true}});
      });
      if(full)await page.locator('#home-unpaid-list a[href$="'+due.familyId+'"]').click();
      else await page.locator('[data-account="family:'+due.familyId+'"] > details > summary').click();
      const history=page.locator('.statement-receipts:visible');
      await history.locator('summary').click();await history.getByRole('button',{name:/Taylor Fictional.*Move amount/i}).click();
      const form=history.locator('form:visible'),option=form.getByRole('radio',{name:/Awaiting allocation/});
      if(full){await option.waitFor();assert(await option.isChecked());}else await option.check();
      const amount=form.getByRole('spinbutton',{name:'Amount to return'}),save=form.getByRole('button',{name:'Return to awaiting allocation',exact:true});
      assert.equal(await amount.inputValue(),'10.50');await amount.fill('11');assert(await save.isDisabled());
      await amount.fill(returned.toFixed(2));assert.match(await form.innerText(),full?/0\.00 stays/:/4\.25 stays/);
      assert(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await save.click();if(!full)await form.getByRole('button',{name:'Retry allocation'}).click();
      const credit=history.getByRole('button',{name:full?'$12.50 awaiting allocation':'$8.25 awaiting allocation'});
      await credit.waitFor();assert(await history.locator('details').evaluate(el=>el.open));
      assert.equal(await history.locator('summary .book-amount').innerText(),'$12.50');
      assert.equal(await history.locator('.receipt-session-action').count(),full?0:1);
      await credit.click();await history.getByRole('checkbox',{name:/Jordan Fictional/}).waitFor();
      assert.deepEqual(f.errors,[]);
    }finally{await f.context.close();}
  }
  for(const role of ['owner','admin']){
    const first={id:recordId(950),familyId:due.familyId,date:'2026-10-15',method:'Cash',amount:60,unapplied:30};
    const second={...first,id:recordId(951),unapplied:5};
    const namesake={...first,id:recordId(952),familyId:otherParent.familyId,amount:11.25,unapplied:11.25};
    const individual={...first,id:recordId(953),familyId:null,playerId:noParent.playerId,accountName:noParent.playerName,amount:7.5,unapplied:7.5};
    const settled={...first,id:recordId(954),unapplied:0};
    const receipts=[first,first,second,namesake,individual,settled],rows=[due,siblingPackage,otherParent,receiptReview];
    const f=await fixture({...emptyHome,role,familyAccess:true,hash:'#view=books',books:rows,receipts,paymentRecording:true});
    try{
      const {page}=f,list=page.locator('#books-list'),status=page.locator('#books-status'),search=page.locator('#books-search');
      await page.locator('#books-list .books-group').first().waitFor();
      const before=reads(f).length;
      await selectMode(page,'unapplied');
      assert.equal(await list.locator('.credit-account').count(),3,'Namesakes remain separate and an account can have only receipts');
      assert.equal(await list.locator('.credit-receipt').count(),4,'Only distinct receipts with a balance appear');
      assert.equal(await status.innerText(),'$53.75 to assign across 3 accounts');
      assert.deepEqual(await list.locator('.credit-total').allTextContents(),['$35.00','$11.25','$7.50']);
      assert(await page.locator('#books-columns').isHidden());assert(await page.locator('#books-filter').isHidden());
      for(const width of [320,1280]){
        await page.setViewportSize({width,height:900});
        assert(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        const picker=page.getByRole('combobox',{name:'Books view',exact:true});
        if(width===320){
          await page.locator('#navigation > .desk-nav-more[aria-expanded="false"]').waitFor();
          assert(await page.locator('#navigation > #nav-books').isVisible(),'Books is directly accessible with More closed');
          assert(await picker.isVisible() && await page.locator('#books-modes').isHidden());
          await selectMode(page,'family');await selectMode(page,'unapplied');
        }else{
          assert(await picker.isHidden() && await bookMode(page,'unapplied').isVisible());
        }
        await checkBookContrast(list,width);
      }
      await search.fill('Jordan');assert.equal(await list.locator('.credit-account').count(),1);assert.match(await status.innerText(),/\$35\.00/);
      await search.fill('sam example');assert.equal(await list.locator('.credit-heading h3').innerText(),noParent.playerName);
      await search.fill('missing name');assert.equal(await status.innerText(),'No matching families or players.');
      await page.getByRole('button',{name:'Clear search',exact:true}).click();
      assert.equal(await search.inputValue(),'');assert(await search.evaluate(el=>el===document.activeElement));
      assert.equal(reads(f).length,before,'Opening and searching reuse the Books read');
      if(role==='admin'){
        assert.equal(await list.getByRole('button').count(),0,'Read-only accounts can see the credit amounts');
      }else{
        await page.setViewportSize({width:320,height:900});
        const options=[],writes=[];
        await f.context.route('**/workspace/api/receipt-allocation-options',route=>{
          const cmd=route.request().postDataJSON();options.push(cmd);
          const receipt=receipts.find(r=>r.id===cmd.receiptId);
          if(receipt===individual)assert.deepEqual(cmd,{receiptId:individual.id,playerId:individual.playerId});
          else assert.deepEqual(cmd,{receiptId:first.id,familyId:due.familyId});
          return route.fulfill({json:{rows:receipt===individual?[noParent]:[due,siblingPackage],unappliedCents:Math.round(receipt.unapplied*100)}});
        });
        await f.context.route('**/workspace/api/booking-payment',route=>{
          const cmd=route.request().postDataJSON();writes.push(cmd);
          const receipt=receipts.find(r=>r.id===cmd.receiptId);
          assert.equal(cmd.unappliedCents,Math.round(receipt.unapplied*100));
          assert.equal(cmd.items.length,1);assert.equal(cmd.items[0].timing,'advance');
          assert.equal(cmd.items[0].bookingId,receipt===individual?noParent.bookingId:siblingPackage.bookingId);
          receipt.unapplied-=cmd.items[0].applyCents/100;
          return route.fulfill({json:{saved:true,allocationSaved:true}});
        });
        const firstRow=list.getByRole('button',{name:/Ref …000950/});
        await firstRow.click();let form=list.locator('form:visible');
        await form.getByRole('checkbox',{name:/Jordan Fictional/}).check();
        await form.getByRole('spinbutton').fill('12.50');await form.getByRole('button',{name:'Apply to sessions'}).click();
        await firstRow.getByText('$17.50',{exact:true}).waitFor();
        await page.waitForFunction(()=>!document.querySelector('#books-refresh').disabled);
        assert.equal(await list.locator('.credit-total').first().innerText(),'$22.50');assert.equal(await status.innerText(),'$41.25 to assign across 3 accounts');
        await list.locator('.credit-account').filter({has:page.getByRole('heading',{name:noParent.playerName})}).getByRole('button',{name:/Choose sessions/}).click();
        form=list.locator('form:visible');await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Apply to sessions'}).click();
        await list.getByRole('heading',{name:noParent.playerName}).waitFor({state:'detached'});
        await page.waitForFunction(()=>!document.querySelector('#books-refresh').disabled);
        assert.equal(await status.innerText(),'$33.75 to assign across 2 accounts');
        assert.equal(options.length,2);assert.equal(writes.length,2);
      }
      await page.locator('#books-summary [data-book-filter="due"]').click();
      assert.equal(await bookMode(page,'family').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#books-filter').inputValue(),'due');
      await selectMode(page,'unapplied');await selectMode(page,'session');
      assert(await page.locator('#books-filter').isVisible());assert.deepEqual(f.errors,[]);
      receipts.forEach(r=>{r.unapplied=0;});
      await selectMode(page,'unapplied');await page.locator('#books-refresh').click();
      await status.getByText('No receipts awaiting allocation.',{exact:true}).waitFor();
      assert.equal(await list.locator('.credit-account').count(),0);
    }finally{await f.context.close();}
  }
  const grouped=await fixture({hash:'#view=books',books:allBooks,receipts:[
    {familyId:due.familyId,method:'E-transfer',date:'2026-10-15',amount:82.50,unapplied:0},
    {familyId:otherParent.familyId,method:'Cash',date:null,amount:20.25,unapplied:19.75}
  ]});
  try {
    const {page}=grouped,list=page.locator('#books-list'),filter=page.locator('#books-filter'),search=page.locator('#books-search');
    await list.locator('.books-group').first().waitFor();
    await page.getByRole('heading',{name:'Balances',exact:true}).waitFor();
    assert.equal(await list.getAttribute('data-mode'),'family');
    assert.equal(await filter.inputValue(),'attention');
    await checkWholeLedger(page);
    await search.fill('No matching family');
    await page.locator('#books-clear-search').waitFor();
    for(const [shortcut,value] of [['Upcoming','upcoming'],['Due now','due'],['Needs review','review'],['Total outstanding','outstanding']]){
      const tile=page.locator('#books-summary').getByRole('button',{name:new RegExp(shortcut)});
      await tile.click();
      assert.equal(await search.inputValue(),'','The tile opens the full register behind its total');
      assert(await list.locator('.books-group').count()>0);
      assert.equal(await filter.inputValue(),value);
      assert.equal(await tile.getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('#books-summary [aria-pressed="true"]').count(),1);
      assert.equal(await list.getAttribute('data-mode'),'family');
      await checkWholeLedger(page);
    }
    await filter.selectOption('attention');
    assert.equal(await list.locator('.books-group').count(),5,'Two verified families and three independently unlinked players stay distinct');
    await filter.selectOption('paid');
    assert.match(await list.innerText(),/\$42\.00 applied/);
    await filter.selectOption('attention');
    assert.equal(await list.locator('details[open]').count(),0,'The parent list starts compact');
    for(const width of [320,390,1365]) await checkCompactLayout(page,'family',width);
    const firstSummary=list.locator('summary').first();
    await firstSummary.focus();
    await page.keyboard.press('Enter');
    await list.locator('.books-group .books-record').first().waitFor();
    await page.keyboard.press('Enter');
    assert.equal(await list.locator('details[open]').count(),0,'Parents can be expanded and collapsed from the keyboard');
    await expandAllGroups(list);
    const firstFamily=list.locator('.books-group').filter({hasText:siblingPackage.playerName});
    assert.equal(await firstFamily.count(),1);
    const household=await firstFamily.innerText();
    assert(household.includes(due.playerName),'Siblings share one verified household');
    assert(!household.includes(otherParent.playerName),'Another household with the same guardian name stays separate');
    assert.equal(await firstFamily.getByRole('link',{name:due.contact.email}).count(),1,'Parent contact is shown once for siblings');
    for(const width of [320,390]) await checkCompactLayout(page,'family',width);
    assert.equal(await list.locator('.books-group').filter({hasText:noParent.playerName}).count(),2,'Unlinked same-name children stay separate');
    assert(household.includes(paid.playerName),'Opening an attention item includes the settled sibling');
    await filter.selectOption('due');
    await search.fill(due.playerName);
    assert.equal(await list.locator('.books-group').count(),1);
    const before=reads(grouped).length;
    await list.locator('.books-group > details > summary').click();
    const statement=list.locator('.book-statement');
    const section=title=>statement.locator('section').filter({has:page.getByRole('heading',{name:title,exact:true})});
    assert.match(await section('Sessions owing').innerText(),/Taylor Fictional[\s\S]*31\.50 due now/);
    assert.match(await section('Upcoming bookings').innerText(),/Jordan Fictional[\s\S]*95\.25 upcoming/);
    const history=await section('Already paid').innerText();
    for(const value of [paid.playerName,'$42.00 applied','$10.50 applied','$30.00 applied','E-transfer','2026'])assert(history.includes(value));
    assert.equal(await section('Already paid').locator('.statement-receipts li').count(),1,'A shared receipt appears once for this account');
    assert(!history.includes('Cash')&&!history.includes('19.75'),'A namesake family’s receipt stays private to their account');
    assert.equal(reads(grouped).length,before,'Opening a complete family statement reuses the Books read');
    await page.locator('#books-refresh').click();
    await page.waitForFunction(()=>!document.querySelector('#books-refresh').disabled);
    assert(await section('Sessions owing').isVisible(),'Refreshing preserves the open account');
    await search.fill('');
    await filter.selectOption('all');
    await expandAllGroups(list);
    assert((await list.innerText()).includes(paid.playerName),'All records includes the settled sibling');
    await search.fill(due.contact.guardian.toUpperCase());
    assert.equal(await list.locator('.books-group').count(),2,'Parent search honours both independent matching households');
    await checkWholeLedger(page);
    await search.fill(siblingPackage.playerName);
    assert.equal(await list.locator('.books-group').count(),1);
    await search.fill('');
    await selectMode(page,'session');
    for(const width of [320,390,1365]) await checkCompactLayout(page,'session',width);
    await expandAllGroups(list);
    const weeklyGroup=list.locator('.books-group').filter({hasText:due.playerName});
    assert.equal(await weeklyGroup.count(),1);
    assert((await weeklyGroup.innerText()).includes(otherParent.playerName),'Friday on different dates shares its regular training slot');
    assert(!(await weeklyGroup.innerText()).includes(noParent.playerName),'Sunday bookings have a separate slot');
    const winterGroup=list.locator('.books-group').filter({hasText:siblingPackage.playerName});
    assert((await winterGroup.innerText()).includes(siblingPackage.sessionGroupLabel));
    assert(!(await winterGroup.innerText()).includes(unresolved.sessionGroupLabel),'Pro-D is distinct from a week of camp');
    await search.fill('sunday 9');
    assert.equal(await list.locator('.books-group').count(),1,'Session search finds a slot');
    await search.fill('');
    for(const mode of ['grid','list']){
      await selectMode(page,mode);
      assert.equal(await list.locator('.books-record').count(),allBooks.length);
      assert.equal(await list.locator('details[open]').count(),0);
      for(const width of [320,390,1365]) await checkCompactLayout(page,mode,width);
      for(const [value,count] of [['attention',7],['outstanding',4],['due',2],['upcoming',2],['review',3],['paid',1],['booking',3]]){
        await filter.selectOption(value);
        assert.equal(await list.locator('.books-record').count(),count,mode+' includes every '+value+' record exactly once');
        await checkWholeLedger(page);
      }
      await filter.selectOption('review');
      let item=list.locator('.books-record').filter({hasText:unresolved.playerName});
      await item.locator('summary').click();
      assert((await item.innerText()).includes('$11.25'),'Known disputed amount is visible for review');
      assert.match(await item.innerText(),/review|unconfirmed|to confirm/i);
      const receipt=list.locator('.books-record').filter({hasText:otherParent.contact.guardian});
      await receipt.locator('summary').click();
      await receipt.getByText(receiptReview.reviewReason,{exact:true}).waitFor();
      assert((await receipt.innerText()).includes('$19.75'),'The unapplied receipt is available for matching');
      assert(!/\$19\.75 (outstanding|due|owing)|Player to confirm|Session to confirm/i.test(await receipt.innerText()),'An unapplied receipt is never presented as a debt, player or session');
      await filter.selectOption('all');
    }
    assert.deepEqual(reads(grouped).map(r=>r.payload),[{},{}],'Only the initial load and the explicit refresh read the ledger');
    assert.deepEqual(grouped.errors,[]);
  } finally { await grouped.context.close(); }

  for(const [role,familyAccess,booksAvailable] of [['admin',true,true],['admin',false,false],['coach',false,false],['coach',true,true],['owner',true,false]]) {
    const f = await fixture({role,familyAccess,booksAvailable,hash:role==='admin'&&familyAccess?'#view=books':'#view=books&balance=booking-'+due.bookingId,books:[]});
    try {
      if(role==='admin' && familyAccess) {
        await f.page.locator('#panel-books').waitFor();
        await f.page.waitForLoadState('networkidle');
        assert.equal(reads(f).length,1);
        assert.equal(await f.page.locator('#books-list').evaluate(list=>list.childElementCount),0);
        assert((await f.page.locator('#panel-books').innerText()).match(/no .*(sessions|entries|records|bookings|results)/i),'Empty books gives a readable status');
        await f.page.setViewportSize({width:390,height:900});
        await openDestination(f.page,'home');
        await f.page.waitForLoadState('networkidle');
        assert.deepEqual(reads(f).map(r=>r.payload),[{}, {view:'unpaid'}],'A super admin gets the same due-only Overview check');
        await openDestination(f.page,'books');
        assert(await f.page.locator('#panel-books').isVisible(),'Books opens from the mobile More menu');
      } else {
        await f.page.locator('#panel-home').waitFor();
        assert(await f.page.locator('#nav-books').isHidden());
        assert(await f.page.locator('#home-recent-payments').isHidden());
        assert(await f.page.locator('#home-unpaid').isHidden());
        assert(await f.page.locator('#panel-books').isHidden());
        assert.equal(await f.page.locator('#home-unpaid-list, #books-list').evaluateAll(els=>els.map(el=>el.textContent).join('').trim()),'');
        assert.equal(reads(f).length,0,'Restricted accounts cannot trigger books reads by direct link');
      }
      assert.deepEqual(f.errors,[]);
    } finally { await f.context.close(); }
  }

  const secondId='rec00000000000003',second={...due,playerName:'Sibling Example',amountDue:12.25,
    bookingId:secondId,bookingUrl:due.bookingUrl.replace(due.bookingId,secondId)};
  const otherId='rec00000000000004',other={...due,familyId:'rec00000000000005',bookingId:otherId,bookingUrl:due.bookingUrl.replace(due.bookingId,otherId)};
  const homeFamilies=await fixture({...emptyHome,books:[due,second,other,second]});
  try{
    const {page}=homeFamilies;
    const unpaid=page.locator('#home-unpaid');
    await unpaid.getByText('Unpaid sessions (2 families)',{exact:true}).waitFor();
    const rows=unpaid.locator('#home-unpaid-list > li');
    await rows.nth(1).waitFor();
    assert.equal(await rows.count(),2,'Same-name households remain separate');
    const household=rows.getByRole('link',{name:/43\.75/});
    assert.deepEqual(await household.locator(':scope > *').allTextContents(),[due.familyName,'$43.75']);
    await household.click();
    const chooser=page.locator('#panel-books #unpaid-bookings'),owing=chooser.locator('.statement-section').first();
    await owing.locator('.books-record').first().waitFor();
    for(const name of [due.playerName,second.playerName])assert((await owing.innerText()).includes(name));
    assert.deepEqual(await owing.locator('.book-amount').allTextContents(),['$31.50 due now','$12.25 due now']);
    assert.equal(await chooser.locator('a[href^="http"]').count(),0);
    await page.goBack();
    await rows.getByRole('link',{name:/31\.50/}).click();await owing.locator('.books-record').first().waitFor();
    assert.equal(await owing.locator('.books-record').count(),1);
    assert.equal(await page.context().pages().length,1);
    assert.deepEqual(homeFamilies.errors,[]);
  }finally{await homeFamilies.context.close();}

  const unnamed=await fixture({...emptyHome,books:[{...due,familyName:null,familyId:null}]});
  try{

    const link=unnamed.page.locator('#home-unpaid-list').getByRole('link',{name:/Taylor Fictional/});
    await link.click();
    await unnamed.page.locator('#unpaid-bookings-title').getByText(due.playerName,{exact:true}).waitFor();
    assert.equal(new URL(unnamed.page.url()).hash,'#view=books&balance=player-'+due.playerId);
    assert(await unnamed.page.locator('#payment-entry').isHidden());
  }finally{await unnamed.context.close();}

  const firstBalance={...due};
  const secondBalance={...second,playerId:recordId(104)};
  const familyPayment=await fixture({...emptyHome,books:[firstBalance,secondBalance,secondBalance],paymentRecording:true});
  try{
    const {page}=familyPayment;
    let submissions=0;
    await familyPayment.context.route('**/workspace/api/booking-payment',async route=>{
      const command=route.request().postDataJSON();submissions++;
      assert.equal(command.familyId,due.familyId);
      assert.deepEqual(command.items,[
        {bookingId:secondBalance.bookingId,applyCents:1225,dueCents:1225},
        {bookingId:firstBalance.bookingId,applyCents:3150,dueCents:3150}
      ]);
      Object.assign(firstBalance,{status:'paid',amountDue:0});
      Object.assign(secondBalance,{status:'paid',amountDue:0});
      await route.fulfill({json:{saved:true}});
    });
    await page.locator('#home-unpaid-list a').getByText('$43.75',{exact:true}).click();
    assert(await page.locator('#payment-amount').isVisible());
    assert.equal(await page.locator('#payment-amount').inputValue(),'43.75','The default includes each unpaid booking once');
    await page.getByRole('radio',{name:'Cash'}).check();
    await page.locator('#payment-submit').click();
    await page.waitForFunction(()=>document.querySelector('#home-unpaid').hidden);
    assert.equal(submissions,1);
    assert.deepEqual(familyPayment.errors,[]);
  }finally{await familyPayment.context.close();}

  const walkIn={...due,familyId:null,familyName:null,amountDue:60,amountOutstanding:60};
  const past={...walkIn,scope:'booking',bookingId:recordId(999),date:null,sessionLabel:'Earlier camp · date unrecorded',pastBookingBalance:true,amountDue:50,amountOutstanding:50};
  const carryover=await fixture({...emptyHome,books:[walkIn,past],paymentRecording:true});
  try{
    const {page}=carryover;
    await carryover.context.route('**/workspace/api/booking-payment',async route=>{
      const cmd=route.request().postDataJSON();
      assert.equal(cmd.familyId,undefined);assert.equal(cmd.playerId,walkIn.playerId);
      assert.deepEqual(cmd.items,[{bookingId:past.bookingId,applyCents:5000,dueCents:5000},{bookingId:walkIn.bookingId,applyCents:1000,dueCents:6000}]);
      Object.assign(past,{status:'paid',amountDue:0,amountOutstanding:0});
      Object.assign(walkIn,{amountDue:50,amountOutstanding:50});
      await route.fulfill({json:{saved:true}});
    });
    await page.getByText('Unpaid sessions (1 family)',{exact:true}).waitFor();
    await page.locator('#home-unpaid-list a').getByText('$110.00').click();
    await page.locator('#selected-balance').getByText('$110.00 owing').waitFor();
    const owingRows=page.locator('#unpaid-booking-list .statement-section').first().locator('.books-record');
    await owingRows.first().waitFor();assert.equal(await owingRows.count(),2);
    assert(await page.locator('#payment-amount').isVisible());
    const amount=page.locator('#payment-amount'),target=page.locator('#payment-target');
    assert.equal(await amount.inputValue(),'110.00','All outstanding sessions are included in the default');
    await target.selectOption(walkIn.bookingId);
    assert.equal(await amount.inputValue(),'60.00','Choosing one session defaults to its balance');
    await target.selectOption('');
    assert.equal(await amount.inputValue(),'110.00');
    await amount.fill('20');
    await target.selectOption(past.bookingId);
    assert.equal(await amount.inputValue(),'20','Changing the session preserves a manually entered amount');
    await amount.fill('60');
    assert(await amount.evaluate(input=>input.validity.rangeOverflow),'An amount over the selected balance cannot be submitted');
    await target.selectOption('');
    assert.equal(await amount.inputValue(),'60');
    await page.getByRole('radio',{name:'Cash'}).check();
    await page.locator('#payment-submit').click();
    await page.locator('#home-unpaid-list a').getByText('$50.00',{exact:true}).waitFor();
    assert.equal(new URL(page.url()).hash,'#view=home');
  }finally{await carryover.context.close();}

  const accountingRows=[{...due},otherParent];
  const payment=await fixture({...emptyHome,books:accountingRows,paymentRecording:true});
  const checks=[Promise.withResolvers(),Promise.withResolvers()];
  const receipts=[Promise.withResolvers(),Promise.withResolvers()];
  try{
    const {page}=payment;let submissions=0;
    await page.clock.install();
    const confirmation=page.locator('#overview-payment-confirmation[role="status"]');
    await payment.context.route('**/workspace/api/booking-payment',async route=>{
      const data=route.request().postDataJSON();submissions++;
      assert.equal(route.request().headers()['x-coach-payment-balance'],'payer');
      assert.equal(data.familyId,due.familyId);
      await receipts[submissions-1].promise;
      if(submissions===1){
        assert.equal(data.method,'Cash');
        assert.deepEqual(data.items,[{bookingId:due.bookingId,applyCents:1000,dueCents:3150}]);
        // The authoritative ledger also applied a C$2 credit that was absent from the last check.
        Object.assign(accountingRows[0],{amountDue:19.5,amountOutstanding:19.5,amountPaid:22.5});
      }else{
        assert.equal(data.method,'E-transfer');assert.equal(data.reference,'EXAMPLE123');
        assert.deepEqual(data.items,[{bookingId:due.bookingId,applyCents:1950,dueCents:1950}]);
        Object.assign(accountingRows[0],{amountDue:0,amountOutstanding:0,amountPaid:42,status:'paid'});
      }
      await route.fulfill({json:{saved:true,paymentConfirmation:{payerName:due.familyName,amountCents:data.items[0].applyCents,remainingDueCents:submissions===1?1950:0,paidInFull:submissions===2},payerBalance:{familyId:data.familyId,
        rows:accountingRows.filter(row=>row.familyId===data.familyId&&row.amountDue>0),checkedAt:Date.now()}}});
    });
    await page.getByText('Unpaid sessions (2 families)',{exact:true}).waitFor();
    let readIndex=0;
    await payment.context.route('**/workspace/api/session-books',async route=>{
      if(route.request().postDataJSON().view!=='unpaid')return route.fallback();
      assert.equal(route.request().headers()['x-coach-refresh'],'unpaid');
      const rows=await checks[readIndex++].promise;
      await route.fulfill({json:{rows,checkedAt:Date.now()}});
    });
    const family=page.locator('#home-unpaid-list a[href$="'+due.familyId+'"]');
    await family.click();
    assert(await page.locator('#payment-amount').isVisible());
    await page.locator('#payment-amount').fill('10');
    await page.getByRole('radio',{name:'Cash'}).check();
    await page.evaluate(()=>{
      const fetch=window.fetch;
      window.fetch=function(url,options){
        if(url.endsWith('/booking-payment'))window.receiptRequestedFrom={hash:location.hash,priority:options.priority};
        return fetch.call(this,url,options);
      };
    });
    await page.locator('#payment-submit').click();
    const saving=page.locator('#home-unpaid-list .payment-saving-row');
    await saving.getByText('Saving…').waitFor();
    await saving.getByText('$21.50 expected owing',{exact:true}).waitFor();
    assert.equal((await confirmation.allTextContents()).join('').trim(),'','Saving an estimate has not confirmed a payment');
    assert.deepEqual(await page.evaluate(()=>window.receiptRequestedFrom),{hash:'#view=books&balance=family-'+due.familyId,priority:'high'},
      'The payment request starts before Overview renders or starts its background requests');
    assert.equal(new URL(page.url()).hash,'#view=home');
    assert.equal(await family.count(),0);
    assert(await page.locator('#home-unpaid-list a').getByText('$24.50',{exact:true}).isVisible());
    receipts[0].resolve();
    await family.getByText('$19.50',{exact:true}).waitFor();
    const firstReceipt=overviewReceipt(page,due.familyName,10);
    await firstReceipt.filter({hasText:'$19.50 still owing.'}).waitFor();
    assert.doesNotMatch(await firstReceipt.innerText(),/21\.50|Paid in full/i,'The estimate never substitutes for the confirmed balance');
    assert.equal(await page.locator('#home-unpaid-label').innerText(),'Unpaid sessions (2 families)');
    assert.equal(new URL(page.url()).hash,'#view=home');
    await family.click();
    assert(await page.locator('#payment-amount').isVisible());
    assert.equal(await page.locator('#payment-amount').inputValue(),'19.50','The confirmed balance replaces the estimate, including on the next receipt');
    await page.getByRole('radio',{name:'E-transfer'}).check();
    await page.locator('#payment-reference').fill('example123');await page.locator('#payment-submit').click();
    await saving.getByText('Saving…').waitFor();
    await saving.getByText('$0.00 expected owing',{exact:true}).waitFor();
    assert.equal(await page.locator('#home-unpaid-label').innerText(),'Unpaid sessions (2 families)');
    receipts[1].resolve();await saving.waitFor({state:'hidden'});
    await page.locator('#home-unpaid-list a').getByText('$24.50',{exact:true}).waitFor();
    await overviewReceipt(page,due.familyName,19.5).filter({hasText:'Paid in full.'}).waitFor();
    assert.match(await firstReceipt.innerText(),/\$19\.50 still owing/,'A later receipt does not rewrite the balance following the earlier payment');
    assert.equal(new URL(page.url()).hash,'#view=home');
    assert.equal(await family.count(),0);
    assert.equal(await page.locator('#home-unpaid-label').innerText(),'Unpaid sessions (1 family)');
    assert.equal(await page.locator('#home-unpaid-list a').count(),1);
    // Deliver the pre-settlement read last. It must not bring the paid family back.
    checks[1].resolve([{...otherParent,amountDue:18}]);
    await page.locator('#home-unpaid-list a').getByText('$18.00',{exact:true}).waitFor();
    checks[0].resolve([{...due,amountDue:19.5},otherParent]);
    await page.waitForLoadState('networkidle');
    assert.equal(await family.count(),0);
    assert.match(await page.locator('#home-unpaid-list').innerText(),/18\.00/);
    assert.equal(submissions,2);assert.deepEqual(payment.errors,[]);
    await page.clock.fastForward(30_000);
    assert(await confirmation.filter({hasText:/paid/i}).isHidden(),'The confirmation clears automatically');
  }finally{for(const check of [...checks,...receipts])check.resolve([]);await payment.context.close();}

  for(const compact of [false,true]){
    const pair=[{...due},{...otherParent}],overlap=await fixture({...emptyHome,books:pair,paymentRecording:true});
    const earlier=Promise.withResolvers(),later=Promise.withResolvers();
    const receiptAt=Date.now();
    try{
      const {page}=overlap,writes=[];
      await overlap.context.route('**/workspace/api/booking-payment',async route=>{
        const {familyId}=route.request().postDataJSON();writes.push(familyId);
        const first=familyId===due.familyId;
        await (first?earlier:later).promise;
        const checkedAt=receiptAt+(first?0:1);
        const paymentConfirmation=first?{payerName:due.familyName,amountCents:3150}:{payerName:'Morgan Household',amountCents:2450,remainingDueCents:0,paidInFull:true};
        await route.fulfill({json:{saved:true,paymentConfirmation,...(compact?{payerBalance:{familyId,rows:[],checkedAt}}:
          {balanceSnapshot:{rows:first?[otherParent]:[],checkedAt}})}});
      });
      for(const row of [due,otherParent]){
        await page.locator('#home-unpaid-list a[href$="'+row.familyId+'"]').click();
        assert(await page.locator('#payment-amount').isVisible());
        await page.getByRole('radio',{name:'Cash'}).check();
        await page.locator('#payment-submit').click();
      }
      const saving=page.locator('#home-unpaid-list .payment-saving-row');
      assert.equal(await saving.count(),2);
      // A pre-confirmation whole-list response can still contain both original balances.
      if(!compact)pair.splice(0);
      later.resolve();
      await page.waitForFunction(()=>document.querySelectorAll('#home-unpaid-list .payment-saving-row').length===1);
      assert.equal(await saving.count(),1,'The other family stays visible while its receipt is unconfirmed');
      const laterReceipt=overviewReceipt(page,'Morgan Household',24.5).filter({hasText:'Paid in full.'});
      await laterReceipt.waitFor();
      assert.equal(await overviewReceipt(page,due.familyName,31.5).count(),0,'The still-pending payer has no confirmed receipt');
      if(!compact){await openDestination(page,'settings');await page.locator('#panel-settings').waitFor();}
      earlier.resolve();await page.waitForLoadState('networkidle');
      if(compact){
        await overviewReceipt(page,due.familyName,31.5).filter({hasText:'Nothing due now.'}).waitFor();
        assert(await laterReceipt.isVisible(),'Both payments can be read when two saves finish together');
      }else{
        assert(await page.locator('#panel-settings').isVisible(),'Late confirmation preserves the current screen');
        await openDestination(page,'home');await page.waitForLoadState('networkidle');
      }
      assert(await page.locator('#home-unpaid').isHidden(),'The older receipt cannot restore a settled family');
      assert.deepEqual(writes,[due.familyId,otherParent.familyId]);
      assert.deepEqual(overlap.errors,[]);
    }finally{earlier.resolve();later.resolve();await overlap.context.close();}
  }

  for(const mode of ['reload','reopen','legacy']){
    const reopen=mode==='reopen';
    const row=reopen?{...walkIn}:{...due},remaining=reopen?0:10;
    const received={id:recordId(964),playerId:row.playerId,date:'2026-10-29',method:'Cash',amount:row.amountDue-remaining,
      unapplied:0,allocations:[{bookingId:row.bookingId,amount:row.amountDue-remaining,booking:row}]};
    const f=await fixture({...emptyHome,books:[row],paymentRecording:true});
    const accepted=Promise.withResolvers(),confirm=Promise.withResolvers(),resumed=Promise.withResolvers();
    let command,expectedDueCents,saved=false,resumes=0;
    try{
      let page=f.page;
      const name=row.familyName||row.playerName;
      const balances=()=>({rows:saved?(remaining?[{...row,amountDue:remaining}]:[]):[row],checkedAt:Date.now()});
      await f.context.route('**/workspace/api/booking-payment',async route=>{
        const input=route.request().postDataJSON();
        if(input.items){
          assert.equal(command,undefined,'Only the original tap submits payment details');
          command=input;
          assert.equal(route.request().headers()['x-coach-expected-owing-cents'],String(remaining*100));
          expectedDueCents=Number(route.request().headers()['x-coach-expected-owing-cents']);
          accepted.resolve();
        }else{
          assert.deepEqual(input,{id:command.id});resumes++;resumed.resolve();
        }
        await confirm.promise;saved=true;
        await route.fulfill({json:{saved:true,paymentConfirmation:{payerName:name,amountCents:command.items[0].applyCents,
          ...(reopen?{remainingDueCents:0,paidInFull:true,receiptId:received.id,playerId:row.playerId}:{})},...(mode==='legacy'?{}:{
          payerBalance:{...(row.familyId?{familyId:row.familyId}:{playerId:row.playerId}),...balances()}})}}).catch(()=>{}); // The originating document may have closed.
      });
      await page.locator('#home-unpaid-list a').first().click();
      assert(await page.locator('#payment-amount').isVisible());
      await page.locator('#payment-amount').fill(String(row.amountDue-remaining));
      await page.getByRole('radio',{name:'Cash'}).check();
      await page.locator('#payment-submit').click();await accepted.promise;
      assert.equal(command.payerName,name);
      const pending={id:command.id,name,resumeOnOpen:true,...(mode==='legacy'?{}:{expectedDueCents}),...(row.familyId?{familyId:row.familyId}:{playerId:row.playerId})};
      await f.context.route('**/workspace/api/bootstrap',route=>route.fulfill({json:{profile:f.state.profile,csrfToken:'fixture-csrf',
        paymentRecordingAvailable:true,balanceSnapshot:{...balances(),pendingPayments:[pending]}}}));
      await f.context.route('**/workspace/api/session-books',route=>{
        if(reopen&&route.request().postDataJSON().view==='statement'){
          assert.equal(route.request().headers()['x-coach-balance'],'player-'+row.playerId);
          return route.fulfill({json:{rows:[],receipts:[received]}});
        }
        return route.fulfill({json:{...balances(),...(saved&&mode==='legacy'?{
          paymentBalances:[{id:'unrelated-receipt',remainingDueCents:0,paidInFull:true},{id:command.id,remainingDueCents:1000}]}:{})}});
      });
      if(reopen){
        const url=page.url();await page.close();page=await f.context.newPage();page.setDefaultTimeout(6000);await page.goto(url);
      }else await page.reload();
      const line=page.locator('#home-unpaid-list .payment-saving-row');
      await line.getByText('Saving…').waitFor();await resumed.promise;
      await page.locator('#app').waitFor();
      assert(await line.getByText(name,{exact:true}).isVisible());
      if(mode==='legacy')assert.doesNotMatch(await line.innerText(),/expected owing/i,'A legacy pending receipt has no verified basis for an estimate');
      else await line.getByText('$'+remaining.toFixed(2)+' expected owing',{exact:true}).waitFor();
      assert.equal(await page.locator('#home-unpaid-list a').count(),0);
      confirm.resolve();
      if(remaining)await page.locator('#home-unpaid-list a').getByText('$10.00',{exact:true}).waitFor();
      else await page.locator('#home-unpaid').waitFor({state:'hidden'});
      await overviewReceipt(page,name,row.amountDue-remaining)
        .filter({hasText:remaining?'$10.00 still owing.':'Paid in full.'}).waitFor();
      if(reopen){
        const statement=await tapConfirmation(page,received);
        await statement.locator('.receipt-allocations li').getByText(row.playerName,{exact:false}).first().waitFor();
        assert.equal(new URL(page.url()).hash,receiptHash(received),'The ID-only recovery links the unlinked player to their settled receipt');
      }
      assert.equal(resumes,1,'Reopening automatically follows the same receipt once');
      assert.deepEqual(f.errors,[]);
    }finally{confirm.resolve();await f.context.close();}
  }

  const uncertain=await fixture({...emptyHome,books:[{...walkIn}],paymentRecording:true});
  const verify=Promise.withResolvers(),retryResponse=Promise.withResolvers();
  try{
    const {page}=uncertain,writes=[];
    await uncertain.context.route('**/workspace/api/booking-payment',async route=>{
      writes.push(route.request().postDataJSON());
      if(writes.length===1)return route.fulfill({status:503,json:{error:'PAYMENT_PENDING'}});
      assert.deepEqual(writes[1],writes[0],'Retry sends the original receipt ID and amounts');
      await retryResponse.promise;
      await route.fulfill({json:{saved:true,paymentConfirmation:{payerName:walkIn.playerName,amountCents:writes[1].items[0].applyCents}}});
    });
    await page.locator('#home-unpaid-list a').click();
    assert(await page.locator('#payment-amount').isVisible());
    await page.getByRole('radio',{name:'Cash'}).check();
    await uncertain.context.route('**/workspace/api/session-books',async route=>{
      if(route.request().postDataJSON().view!=='unpaid')return route.fallback();
      const rows=[];
      if(writes.length===2){
        await verify.promise;
        rows.push({...walkIn,bookingId:recordId(905),amountDue:9.75,amountOutstanding:9.75},due);
      }
      await route.fulfill({json:{rows,checkedAt:Date.now()}});
    });
    await page.locator('#payment-submit').click();
    const line=page.locator('#home-unpaid-list .payment-saving-row');
    await line.getByRole('button',{name:/Retry save/}).waitFor();
    assert.equal((await page.locator('#overview-payment-confirmation').allTextContents()).join('').trim(),'','An uncertain payment does not produce a success message');
    await line.getByText('$0.00 expected owing',{exact:true}).waitFor();
    await page.waitForLoadState('networkidle');
    assert.match(await line.innerText(),new RegExp(walkIn.playerName));
    assert.equal(await page.locator('#home-unpaid-list a').count(),0);
    await line.getByRole('button').click();
    await line.getByText('Saving…').waitFor();
    await line.getByText('$0.00 expected owing',{exact:true}).waitFor();
    retryResponse.resolve();
    await line.getByText('Checking balance…').waitFor();
    await line.getByText('$0.00 expected owing',{exact:true}).waitFor();
    const receipt=overviewReceipt(page,walkIn.playerName,writes[1].items[0].applyCents/100);
    await receipt.filter({hasText:'Checking balance…'}).waitFor();
    assert.doesNotMatch(await receipt.innerText(),/paid in full|nothing due now|still owing/i,'The recorded payment alone cannot confirm the remaining balance');
    verify.resolve();
    await receipt.filter({hasText:'$9.75 still owing.'}).waitFor();
    assert.equal(await receipt.count(),1,'The fresh check updates the original receipt');
    assert.doesNotMatch(await receipt.innerText(),/Checking balance/i);
    await page.locator('#home-unpaid-list a[href$="'+walkIn.playerId+'"]').getByText('$9.75',{exact:true}).waitFor();
    assert.equal(writes.length,2);
    assert.deepEqual(uncertain.errors,[]);
  }finally{retryResponse.resolve();verify.resolve();await uncertain.context.close();}

  const retry = await fixture({...emptyHome,hash:'#view=settings',books:[due]});
  try {
    const {page} = retry;
    await page.waitForLoadState('networkidle');
    assert.equal(reads(retry).length,0,'Opening Settings does not look up unpaid sessions');
    const endpoint='**/workspace/api/session-books';
    await retry.context.route(endpoint,route=>route.fulfill({status:503,json:{error:'SESSION_BOOKS_UNAVAILABLE'}}),{times:1});
    await openDestination(page,'home');
    const unpaid=page.locator('#home-unpaid');
    await unpaid.getByText('Check unpaid sessions',{exact:true}).waitFor();
    assert(await page.locator('#home-attention').isVisible(),'A failed lookup cannot mark an otherwise empty Overview as clear');
    if(await unpaid.evaluate(el=>el.open))await unpaid.locator(':scope > summary').click();
    await unpaid.locator(':scope > summary').click();
    await unpaid.getByText(due.familyName,{exact:true}).waitFor();
    assert.deepEqual(reads(retry).map(r=>r.payload),[{view:'unpaid'}],'After a failed lookup, expanding retries the due-only read');
    assert.deepEqual(retry.errors,[]);
  } finally { await retry.context.close(); }

  const more = await fixture({hash:'#view=books',books:Array.from({length:43},(_,i)=>({...due,playerName:'Example Player '+(i+1),
    playerId:recordId(1000+i),bookingId:recordId(2000+i),attendanceId:recordId(3000+i)}))});
  try {
    const {page} = more, list=page.locator('#books-list'), search=page.locator('#books-search');
    await page.setViewportSize({width:320,height:900});
    await list.locator('.books-group').waitFor();
    assert.match(await list.innerText(),/1,354\.50/,'The first family page includes all 43 charges in its total');
    await expandAllGroups(list);
    assert.match(await list.innerText(),/Example Player 43/,'A household is never split across ledger pages');
    assert(await page.locator('#books-more').isHidden());
    await selectMode(page,'list');
    assert.equal(await list.locator('.books-record').count(),40);
    await page.locator('#books-more').focus();
    await page.keyboard.press('Enter');
    assert.match(await list.innerText(),/Example Player 43/);
    assert(await page.locator('#books-more').isHidden());
    await search.fill('E Player 43');
    assert.equal(await list.locator('.books-record').count(),1);
    assert((await list.innerText()).includes('Example Player 43'));
    await page.keyboard.press('Tab');
    assert(await page.locator('#books-filter').evaluate(el=>el===document.activeElement),'Search and filter follow keyboard reading order');
    assert.equal(reads(more).length,1,'Search and paging reuse the loaded records');
    await more.context.route('**/workspace/api/session-books',route=>route.fulfill({status:403,json:{error:'ACCESS_DENIED'}}));
    await page.locator('#books-refresh').click();
    await page.locator('#panel-home').waitFor();
    assert(await page.locator('#nav-books').isHidden());
    assert(await page.locator('#home-unpaid').isHidden());
    assert.equal(await list.textContent(),'');
    assert.deepEqual(more.errors,[]);
  } finally { await more.context.close(); }

  const manyFamilies = await fixture({hash:'#view=books',books:Array.from({length:41},(_,i)=>({...due,
    playerId:recordId(1000+i),bookingId:recordId(2000+i),attendanceId:recordId(3000+i),familyId:recordId(4000+i),
    familyName:'Household '+String(i+1).padStart(2,'0'),playerName:'Player '+(i+1),contact:null}))});
  try {
    const {page}=manyFamilies,list=page.locator('#books-list');
    await list.locator('.books-group').first().waitFor();
    assert.equal(await list.locator('.books-group').count(),40);
    assert.equal(await page.locator('#books-outstanding').innerText(),'$1,291.50','Header includes balances beyond the visible families');
    await page.locator('#books-more').click();
    assert.equal(await list.locator('.books-group').count(),41);
    assert.match(await list.innerText(),/Household 41/);
    assert(await page.locator('#books-more').isHidden());
    assert.equal(reads(manyFamilies).length,1);
    assert.deepEqual(manyFamilies.errors,[]);
  } finally { await manyFamilies.context.close(); }
};
