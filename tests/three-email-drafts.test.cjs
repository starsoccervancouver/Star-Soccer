const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,today,date}=require('./email-draft-fixtures.cjs');
const template='<img src="logo"><p>VANCOUVER · PRO-D CAMPS</p><p>Registration confirmed</p><h1>{{CAMP_TITLE}}</h1><img src="field"><p>Thanks for registering! {{PLAYER_NAMES}}</p><p>The fee is {{PRICE_PER_PLAYER}}</p><p>Thanks,<br>Romeo</p><img src="signature">';
async function setup(){
 const {runDraftJob}=await import('../private-attendance/draft-job.mjs');
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const d=fixture(template),map=new Map(),drafts=new Map(),delivered=new Map();
 const messages=new Map();
 for(const [index,booking] of d.bookings.entries()){
  const ref=booking.fields['Booking reference'], child=d.players[index].fields.Player, sourceId='10000000000'+index;
  const received=today+'T18:00:00Z', sessionKey='SS-20270112-TU', kind='SS-WEEKLY-V2';
  d.sessions[index].fields['Source session ID']=sessionKey;
  d.registrations.push({id:'reg-'+booking.id,fields:{Reference:ref,Status:'Expected','Registration kind':kind,Child:child,
   Booking:[booking.id],Player:[booking.id],Family:['family'],'Parent email':'owner@example.test','Source Gmail ID':sourceId,'Received at':received}});
  const text=['Registration version: '+kind,'Client reference: '+ref,'Player name: '+child,'Player age: 10',
   'Parent email: owner@example.test','Session ID: tuesday','Covered dates: '+date,'Previously attended Star Soccer: Yes'].join('\n');
  messages.set(sourceId,{id:sourceId,internalDate:String(Date.parse(received)),labelIds:['INBOX'],payload:{mimeType:'text/plain',
   headers:[{name:'From',value:'noreply@formspree.io'},{name:'Subject',value:'Star Soccer registration'},
    {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=formspree.io'}],
   body:{data:Buffer.from(text).toString('base64url')}}});
 }
 const cash=d.payments.find(r=>r.id==='cash');
 d.payments.push({id:'transfer',fields:{...cash.fields,Method:'E-transfer','Payment reference':'TEST-TRANSFER'}});
 const storage={get:async k=>map.get(k),put:async(k,v)=>map.set(k,v),transaction:f=>f(storage)};
 const db={list:async table=>d[table],save:async(table,fields,{key,id})=>{
  let r=d[table].find(r=>id?r.id===id:r.fields[key]===fields[key]);
  if(!r)d[table].push(r={id:'row'+d[table].length,fields:{}});Object.assign(r.fields,fields);return r;
 }};
 let count=0;
 const mail={prior:async()=>false,sent:async id=>id==='sent-id'?id:null,
  registrationSource:draftMailbox({owner:'owner@example.test',read:async(path,params)=>{
   assert.equal(new Map(params).get('format'),'full');
   const message=messages.get(path.slice('messages/'.length));if(!message)throw Error('GMAIL_404');return message;
  }}).registrationSource,
  create:async c=>{const draft={id:'draft'+(++count),message:{threadId:'thread'+count},c};drafts.set(draft.id,draft);return draft;},
  getDraft:async id=>drafts.get(id),findSent:async key=>delivered.get(key),obsolete:async id=>{drafts.get(id).withdrawn=true;}};
 const context={db,storage,mail,now:Date.parse(today+'T20:00:00Z')};
 const initial={...d,bookings:[],payments:[],enrollments:[]};
 await runDraftJob({...context,now:context.now-86400000,db:{...db,list:async n=>initial[n]}});
 return {d,map,drafts,delivered,messages,mail,db,run:(options={})=>runDraftJob({...context,...options}),get count(){return count;}};
}
test('optional issue-date policy is prospective, allocation-gated and preserves unknown bank dates across midnight',async()=>{
 for(const mode of ['off','older','missing allocation','unverified','manual','new','real date','existing','rejected']){
  const s=await setup(),p=s.d.payments[0];s.db.nativeCampPlacement=true;
  s.d.payments=[p];s.d.enrollments=[];s.d.bookings.forEach(b=>{b.fields['Source booking ID']='owner-camp:synthetic';});
  p.createdTime=today+'T09:00:00Z';
  Object.assign(p.fields,{'Verified by':'Star Soccer owner via Gmail Deposited label','Source payment ID':'INTERAC-CA123456',
   'Payment reference':'INTERAC-CA123456','Evidence reference':'Gmail 1a23000000000001; Interac ca123456',
   'Payment context':'Cloud Gmail intake. Sender: Example. Notice dated 2027-01-04.'});
  if(mode!=='real date')delete p.fields['Payment date'];
  if(mode==='manual')delete p.fields['Verified by'];
  if(mode==='unverified')p.fields.Verification='Pending';
  if(mode==='missing allocation')s.d.allocations.pop();
  s.mail.prior=async()=>mode==='existing';
  const options={receiptIssueFrom:mode==='off'?undefined:today+(mode==='older'?'T11:00:00Z':'T08:00:00Z'),
   nativeLink:()=> 'https://starsoccer.ca/coachdesk#view=ledger&record=fixture',bookingMailOnly:true};
  if(mode==='rejected'){
   const create=s.mail.create;
   s.mail.create=async()=>{throw Error('GMAIL_429');};
   await assert.rejects(s.run(options),/GMAIL_429/);s.mail.create=create;
  }else await s.run(options);
  const next={...options,now:Date.parse(today+'T20:00:00Z')+86400000};
  await s.run(next);await s.run(next);
  if(!['new','real date','rejected'].includes(mode)){assert.equal(s.count,0,mode);continue;}
  assert.equal(s.count,1);const c=[...s.drafts.values()][0].c;
  assert.match(c.source,/coachdesk/);assert.match(c.html,/60\.00/);assert.match(c.html,/20\.00/);
  if(mode==='new'){
   assert.equal(p.fields['Payment date'],undefined);assert.match(c.html,/Receipt issued 2027-01-06/);
   assert.doesNotMatch(c.html,/e-transfer on/);assert.equal(c.searchSince,'2027-01-04');
  }else if(mode==='rejected')assert.match(c.html,/Receipt issued 2027-01-07/);
  else assert.match(c.html,/e-transfer on 2027-01-06/);
 }
});
test('Studio and the regular worker share one Gmail draft per receipt or registration',async()=>{
 const s=await setup(),day=s.map.get('mail-drafts:renewal-day');
 const check=()=>s.run({bookingMailOnly:true});
 await check();await check();
 const drafts=()=>s.d.draftLog.filter(r=>['Receipt','Confirmation'].includes(r.fields['Email kind'])).map(r=>r.fields['Gmail draft ID']);
 const before=drafts();assert.equal(before.length,5);assert.equal(new Set(before).size,5);
 assert.equal(s.map.get('mail-drafts:renewal-day'),day);
 assert.equal(s.d.draftLog.some(r=>r.fields['Email kind']==='Renewal'),false);
 assert.equal(s.d.draftLog.some(r=>r.fields['Email key']==='Receipt:cash'),false);
 await s.run();await check();assert.deepEqual(drafts(),before);assert.equal(s.count,6);
});
test('Gmail accepted a draft but lost its response; recovery adopts the same draft',async()=>{
 const s=await setup(),create=s.mail.create;
 let interrupted=false;
 s.mail.create=async c=>{
  const draft=await create(c);
  if(!interrupted){interrupted=true;throw Error('lost Gmail response');}
  return draft;
 };
 s.mail.findManagedDraft=async(key,to)=>[...s.drafts.values()].find(d=>d.c.key===key&&d.c.to===to);
 await assert.rejects(s.run(),/lost Gmail response/);
 const original=[...s.drafts.values()][0];
 await s.run();await s.run();
 const log=s.d.draftLog.find(r=>r.fields['Email key']===original.c.key).fields;
 assert.equal(log.Status,'Draft');assert.equal(log['Gmail draft ID'],original.id);assert.equal(s.count,6);
});
test('explicit Gmail throttling retries the unfinished create once',async()=>{
 const s=await setup(),create=s.mail.create;let throttled=false;
 s.mail.create=async c=>{if(!throttled){throttled=true;throw Error('GMAIL_429');}return create(c);};
 await assert.rejects(s.run(),/GMAIL_429/);await s.run();await s.run();assert.equal(s.count,6);
});
test('all three rules run twice without duplicates, and never send',async()=>{
 const s=await setup();await s.run();await s.run();assert.equal(s.count,6);
 const byKey=new Map([...s.drafts.values()].map(x=>[x.c.key,x.c]));
 assert.match(byKey.get('Confirmation:Paid').html,/covers this booking in full/);
 assert.match(byKey.get('Confirmation:Unpaid').html,/CAD \$60.00.*e-transfer/);
 assert.match(byKey.get('Confirmation:Partial').html,/applied CAD \$20.00.*remaining balance is CAD \$40.00/);
 for(const c of byKey.values())assert.deepEqual(c.html.match(/<img[^>]*>/g),['<img src="logo">','<img src="field">','<img src="signature">']);
 assert.match(byKey.get('Receipt:siblings').html,/Example Paid.*60.00.*Example Partial.*20.00/);
 assert.ok(!byKey.has('Receipt:cash'));
 assert.match(byKey.get('Receipt:transfer').html,/CAD \$25.00/);
 assert.ok(!byKey.get('Receipt:transfer').html.includes('<li>'));
 assert.match(byKey.get('Renewal:active:'+date).html,/Example training/);assert.ok(!byKey.has('Renewal:renewed:'+date));
 const renewal=s.d.draftLog.find(r=>r.fields['Email key']==='Renewal:active:'+date).fields;
 s.d.enrollments[0].fields['Prepaid covered until']='2027-02-12';await s.run();await s.run();
 assert.equal(renewal.Status,'Obsolete');assert.ok(s.drafts.get(renewal['Gmail draft ID']).withdrawn);assert.equal(s.count,6);
});
test('manual sending, edited drafts and deletion do not regenerate mail',async()=>{
 const s=await setup();
 await s.run();const log=s.d.draftLog.find(r=>r.fields['Email key']==='Confirmation:Paid').fields;
 s.drafts.get(log['Gmail draft ID']).edited=true;await s.run();assert.equal(s.count,6);
 s.drafts.delete(log['Gmail draft ID']);s.delivered.set('Confirmation:Paid','sent-id');await s.run();await s.run();
 assert.equal(log['Sent Gmail ID'],'sent-id');assert.equal(s.d.registrations[0].fields['Confirmation Gmail ID'],'sent-id');
 const lost=s.d.draftLog.find(r=>r.fields['Email key']==='Receipt:transfer').fields;s.drafts.delete(lost['Gmail draft ID']);await s.run();await s.run();
 assert.equal(lost.Status,'Review');assert.equal(s.count,6);
});
test('a later unexplained ledger change leaves an existing owner-edited confirmation alone',async()=>{
 const s=await setup();await s.run();
 const log=s.d.draftLog.find(row=>row.fields['Email key']==='Confirmation:Unpaid').fields;
 const draft=s.drafts.get(log['Gmail draft ID']);
 draft.edited=true;
 s.d.registrations=s.d.registrations.filter(row=>row.fields.Booking[0]!=='Unpaid');
 await s.run();await s.run();
 assert.equal(s.drafts.get(log['Gmail draft ID']),draft);
 assert.ok(draft.edited);assert.ok(!draft.withdrawn);assert.equal(s.count,6);
});
test('normal sweeps keep removed confirmations and edited receipts in review, then prefer a verified sent copy',async()=>{
 const s=await setup();await s.run();
 const keys=['Confirmation:Unpaid','Receipt:siblings'];
 const logs=keys.map(key=>s.d.draftLog.find(r=>r.fields['Email key']===key).fields);
 const originals=logs.map(l=>s.drafts.get(l['Gmail draft ID']));
 for(const d of originals){d.message.labelIds=['DRAFT','TRASH'];d.edited=true;}
 s.d.bookings.find(r=>r.id==='Unpaid').fields['Charge CAD']=55;
 s.d.allocations.pop();
 s.mail.reviseReceipt=async()=>assert.fail('A trashed receipt must not be updated');
 await s.run();await s.run();
 for(const [i,log] of logs.entries()){
  assert.equal(log.Status,'Review');assert.match(log['Review detail'],/moved to Trash/);
  assert.equal(log['Gmail draft ID'],originals[i].id);assert.equal(log['Gmail thread ID'],originals[i].message.threadId);
  assert.equal(s.map.get('mail-drafts:lock:'+keys[i]).draftId,originals[i].id);assert.equal(originals[i].withdrawn,undefined);
 }
 s.delivered.set(keys[0],'confirmed-sent');await s.run();await s.run();
 assert.equal(logs[0].Status,'Sent');assert.equal(logs[0]['Sent Gmail ID'],'confirmed-sent');
 assert.equal(logs[1].Status,'Review');assert.equal(s.count,6);
});
test('Gmail trash survives a missing draft wrapper and an unrelated sent same-thread email cannot settle it',async()=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const key='Confirmation:unpaid',to='owner@example.test',ref=marker(key);
 const message=(id,labels,subject)=>({id,threadId:'thread',labelIds:labels,payload:{headers:[{name:'To',value:to},{name:'Subject',value:subject}]}});
 const removed=message('old',['DRAFT','TRASH'],'Original '+ref), other=message('different',['SENT'],'Re: '+ref);
 const sent=message('sent',['SENT'],'Star Soccer confirmed | '+ref);let verified=false;
 const mail=draftMailbox({read:async(path,params)=>{
  if(path==='drafts/wrapper')throw Error('GMAIL_404');
  if(path==='threads/thread')return {messages:[removed,other]};
  if(path==='messages')return {messages:verified?[{id:other.id},{id:sent.id}]:[{id:other.id}]};
  if(path==='messages/sent')return sent;
  if(path==='messages/different')return other;
  throw Error('Unexpected read '+path);
 },fetchFn:()=>assert.fail('Reconciliation attempted to write to Gmail')});
 assert.equal((await mail.getDraft('wrapper',{threadId:'thread',key})).message.id,'old');
 const log={Recipient:to,'Gmail thread ID':'thread'};
 assert.equal(await mail.findSent(key,log,{exact:true}),null);
 verified=true;assert.equal(await mail.findSent(key,log,{exact:true}),'sent');
 // Editing the draft subject can remove the reference; a missing wrapper then
 // remains held as missing, rather than adopting an unrelated item in Trash.
 removed.payload.headers[1].value='Edited original';assert.equal(await mail.getDraft('wrapper',{threadId:'thread',key}),null);
 verified=false;assert.equal(await mail.findSent(key,log),null);
});
test('the immutable Gmail message labels override a stale draft wrapper',async()=>{
 const {draftMailbox,trashedDraft}=await import('../private-attendance/draft-mailbox.mjs');
 const message={id:'message',threadId:'thread',labelIds:['DRAFT']};
 const mailbox=draftMailbox({read:async path=>{
  if(path==='drafts/wrapper')return {id:'wrapper',message};
  assert.equal(path,'messages/message');return {...message,labelIds:['DRAFT','TRASH']};
 }});
 assert.equal(trashedDraft(await mailbox.getDraft('wrapper')),true);
});
test('a draft moved to Trash between metadata and raw reads is never rewritten or withdrawn',async()=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const mail=draftMailbox({read:async()=>({message:{labelIds:['TRASH','DRAFT']}}),fetchFn:()=>assert.fail('Unexpected Gmail write')});
 assert.equal(await mail.reviseReceipt('draft',{receiptAnchor:'anchor',allocationHtml:'list'}, {},()=>'',()=>assert.fail()),'trashed');
 assert.equal(await mail.obsolete('draft','key','renewed'),'trashed');
});
test('a verified split revises the same Gmail draft, survives a lost response and preserves owner text',async()=>{
 const {draftMailbox,mime}=await import('../private-attendance/draft-mailbox.mjs');
 const s=await setup(),allocations=s.d.allocations.splice(0);
 await s.run();
 const log=s.d.draftLog.find(r=>r.fields['Email key']==='Receipt:siblings').fields;
 const id=log['Gmail draft ID'],original=s.drafts.get(id).c,thread=log['Gmail thread ID'];
 const state=s.map.get('mail-drafts:lock:Receipt:siblings');
 // Existing receipts only stored the original signature.
 delete state.allocationHtml;delete state.receiptFamily;
 let raw=mime({...original,html:original.html.replace('Thanks,<br>Romeo','See you soon,<br>Romeo')});
 const body=()=>Buffer.from(Buffer.from(raw,'base64url').toString().split('\r\n\r\n')[1],'base64').toString();
 let writes=0;
 const mailbox=draftMailbox({read:async path=>{
  assert.equal(path,'drafts/'+id);return {message:{threadId:thread,raw}};
 },fetchFn:async(url,options)=>{
  assert.equal(url.pathname.split('/').pop(),id);assert.equal(options.method,'PUT');
  const payload=JSON.parse(options.body).message;assert.equal(payload.threadId,thread);
  raw=payload.raw;writes++;if(writes===1)throw Error('response lost');return Response.json({id});
 }});
 s.mail.reviseReceipt=mailbox.reviseReceipt;
 s.d.allocations.push(allocations[0]);await s.run();assert.equal(writes,0);
 s.d.allocations.push(allocations[1]);
 await assert.rejects(s.run(),/response lost/);
 await s.run();await s.run();
 assert.equal(log.Status,'Draft');assert.equal(log['Gmail draft ID'],id);assert.equal(writes,1);
 assert.match(body(),/Example Paid.*60\.00.*Example Partial.*20\.00/);
 assert.match(body(),/See you soon/);assert.equal(s.count,6);
 s.d.allocations[0].fields['Applied CAD']=s.d.allocations[0].fields['Amount CAD']=55;
 s.d.allocations[1].fields['Applied CAD']=s.d.allocations[1].fields['Amount CAD']=25;
 await s.run();await s.run();assert.equal(writes,2);assert.match(body(),/55\.00.*25\.00/);
 const validRaw=raw;
 raw=Buffer.from('Cc: other@example.test\r\n'+Buffer.from(raw,'base64url').toString('latin1'),'latin1').toString('base64url');
 s.d.allocations.pop();await s.run();await s.run();
 assert.equal(writes,2);assert.equal(log.Status,'Review');
 raw=validRaw;await s.run();await s.run();
 assert.equal(writes,3);assert.equal(log.Status,'Draft');assert.ok(!body().includes('<li>'));
 s.drafts.delete(id);s.delivered.set(original.key,'sent-receipt');await s.run();
 s.d.allocations.length=0;await s.run();assert.equal(writes,3);assert.equal(log.Status,'Sent');assert.equal(s.count,6);
});
test('a manually accepted roster placement needs its booking-specific source, independent of receipts and renewals',async()=>{
 const s=await setup(),booking=s.d.bookings[1],reg=s.d.registrations.splice(1,1)[0];
 booking.fields['Owner approved confirmation']=true;
 s.d.attendance[1].fields['Actual attendance']='Present';
 s.d.payments.find(r=>r.id==='transfer').fields.Verification='Needs review';
 s.d.enrollments[0].fields['Weekly attendance email preference']='Opted out';await s.run();await s.run();
 const keys=()=>[...s.drafts.values()].map(x=>x.c.key);assert.ok(!keys().includes('Confirmation:Unpaid'));assert.ok(!keys().includes('Receipt:transfer'));assert.ok(!keys().includes('Renewal:active:'+date));
 const review=s.d.draftLog.find(r=>r.fields['Email key']==='Confirmation:Unpaid').fields;
 assert.equal(review.Status,'Review');assert.match(review['Review detail'],/source|Formspree|registration|Romeo/i);
 s.d.registrations.push(reg);booking.fields['Source booking ID']='gmail-weekly:'+reg.fields.Reference;
 s.d.payments.find(r=>r.id==='transfer').fields.Verification='Verified';await s.run();await s.run();
 assert.equal(keys().filter(x=>x==='Confirmation:Unpaid').length,1);assert.equal(keys().filter(x=>x==='Receipt:transfer').length,1);
});
test('a fresh exact Formspree booking drafts without a separate owner checkbox',async t=>{
 for(const mode of ['matched','unverified','older'])await t.test(mode,async()=>{
  const s=await setup(),booking=s.d.bookings[1],registration=s.d.registrations[1];
  booking.fields['Source booking ID']='gmail-weekly:'+registration.fields.Reference;
  if(mode==='unverified')s.messages.get('100000000001').payload.headers[2].value='mx.google.com; dmarc=fail header.from=formspree.io';
  if(mode==='older')s.map.set('mail-drafts:auto-formspree-since:v1',Date.parse(today+'T19:00:00Z'));
  await s.run({bookingMailOnly:true});await s.run({bookingMailOnly:true});
  const drafts=[...s.drafts.values()].filter(d=>d.c.key==='Confirmation:Unpaid');
  const entry=s.d.draftLog.find(r=>r.fields['Email key']==='Confirmation:Unpaid');
  assert.equal(drafts.length,mode==='matched'?1:0);
  assert.equal(entry?.fields.Status,{matched:'Draft',unverified:'Review',older:undefined}[mode]);
 });
});

test('the original Formspree submission must match the exact booking before Gmail can create its draft',async t=>{
 const mismatches=[
  ['no source message',s=>s.messages.delete('100000000001')],
  ['manual inquiry with registration label',s=>{const m=s.messages.get('100000000001');m.labelIds.push('Registrations');m.payload.headers[0].value='parent@example.test';}],
  ['unauthenticated provider',s=>{s.messages.get('100000000001').payload.headers[2].value='mx.google.com; dmarc=fail header.from=formspree.io';}],
  ['different registration service',s=>{const h=s.messages.get('100000000001').payload.headers;h[0].value='noreply@formsubmit.co';h[2].value='mx.google.com; dmarc=pass header.from=formsubmit.co';}],
  ['source was an unsent Gmail draft',s=>{s.messages.get('100000000001').labelIds=['DRAFT'];}],
  ['source existed before this booking activity',s=>{
   const timestamp='2026-12-01T12:00:00Z';s.d.registrations[1].fields['Received at']=timestamp;
   s.messages.get('100000000001').internalDate=String(Date.parse(timestamp));
  }],
  ['different booking reference',s=>{s.d.registrations[1].fields.Reference='SS-TEST-EARLIER';}],
  ['different child',s=>{s.d.registrations[1].fields.Child='Example Paid';}],
  ['different family link',s=>{s.d.registrations[1].fields.Family=['other-family'];}],
  ['different dated session',s=>{s.d.sessions[1].fields['Source session ID']='SS-20270112-WE';}],
  ['original request for another week',s=>{const part=s.messages.get('100000000001').payload.body;
   part.data=Buffer.from(Buffer.from(part.data,'base64url').toString().replace(date,'2027-01-19')).toString('base64url');}]
 ];
 for(const [label,change] of mismatches)await t.test(label,async()=>{
  const s=await setup();change(s);await s.run();await s.run();
  assert.ok(![...s.drafts.values()].some(d=>d.c.key==='Confirmation:Unpaid'));
  const log=s.d.draftLog.find(r=>r.fields['Email key']==='Confirmation:Unpaid');
  assert.equal(log?.fields.Status,'Review');assert.ok(log.fields['Review detail']);
  assert.ok([...s.drafts.values()].some(d=>d.c.key==='Receipt:transfer'));
  assert.ok([...s.drafts.values()].some(d=>d.c.key==='Renewal:active:'+date));
 });
});
test('an uncertain Gmail POST stays held on a retry and historical receipts stay quiet',async()=>{
 const s=await setup();let count=0;const create=s.mail.create;s.mail.create=async c=>{if(c.key==='Confirmation:Paid'){count++;throw Error('uncertain');}return create(c);};
 await assert.rejects(s.run());await s.run();await s.run();assert.equal(count,1);
 assert.equal(s.d.draftLog.find(r=>r.fields['Email key']==='Confirmation:Paid').fields.Status,'Review');
 const other=await setup();other.map.delete('mail-drafts:baseline:v1');await other.run();await other.run();assert.ok(![...other.drafts.values()].some(x=>['Confirmation','Receipt'].includes(x.c.kind)));
});
test('camp submissions for another time slot on the same date do not authorize that booking',async()=>{
 const s=await setup(),r=s.d.registrations[1].fields,m=s.messages.get(r['Source Gmail ID']);
 const kind='SS-CAMP-DROPIN-V1',morning='winter-am:'+date,afternoon='winter-pm:'+date;
 r['Registration kind']=kind;r['Camp session keys']=afternoon;
 s.d.sessions[1].fields['Source session ID']=afternoon;
 const body=Buffer.from(m.payload.body.data,'base64url').toString().replace('SS-WEEKLY-V2',kind).replace('Session ID: tuesday','Camp session keys: '+morning);
 m.payload.body.data=Buffer.from(body).toString('base64url');
 await s.run();
 assert.equal(s.d.draftLog.find(row=>row.fields['Email key']==='Confirmation:Unpaid').fields.Status,'Review');
 assert.ok(![...s.drafts.values()].some(row=>row.c.key==='Confirmation:Unpaid'));
 r['Camp session keys']=morning;s.d.sessions[1].fields['Source session ID']=morning;
 await s.run();await s.run();
 assert.equal([...s.drafts.values()].filter(row=>row.c.key==='Confirmation:Unpaid').length,1);
});

test('an exact prior confirmation draft or sent message blocks a duplicate, while an earlier booking can belong to the same player',async t=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const recipient='owner@example.test',fresh='SS-TEST-UNPAID',earlier='SS-TEST-EARLIER';
 for(const {label,reference,bodyReference,subject,expected,to=recipient} of [
  {label:'DRAFT',reference:fresh,expected:0},{label:'SENT',reference:fresh,expected:0},
  {label:'SENT',reference:fresh,to:'previous-guardian@example.test',expected:0},
  {label:'SENT',reference:'SS-TEST-SIBLING',bodyReference:fresh,to:'co-guardian@example.test',expected:0},
  {label:'DRAFT',reference:'',to:'co-guardian@example.test',expected:0},
  {label:'SENT',reference:'',subject:'Star Soccer: example Sunday drop-in',expected:0},
  {label:'SENT',reference:earlier,expected:1},{label:'DRAFT',reference:earlier,expected:1}
 ])await t.test(label+' for '+reference+' to '+to,async()=>{
  const s=await setup(),referenceMarker=marker('Confirmation:Unpaid');
  s.d.families[0].fields['Secondary guardian email']='co-guardian@example.test';
  s.mail.prior=draftMailbox({read:async(path,params)=>{
   if(path==='messages/existing')return {id:'existing',labelIds:[label],payload:{headers:[
    {name:'To',value:to},{name:'Subject',value:subject??'Star Soccer registration confirmed | '+reference}]}};
   assert.equal(path,'messages');
   const query=new Map(params).get('q');
   const hit=query.includes('"'+reference+'"')||bodyReference&&query.includes('"'+bodyReference+'"')||query.includes('Example Unpaid')&&query.includes(subject?'subject:"Star Soccer"':'subject:confirm');
   // The prior message was written by hand and has no automatic marker.
   const sameRecipient=!query.includes(' to:')||query.includes('to:'+to);
   return {messages:hit&&sameRecipient&&!query.includes(referenceMarker)?[{id:'existing'}]:[]};
  }}).prior;
  await s.run();await s.run();
  assert.equal([...s.drafts.values()].filter(d=>d.c.key==='Confirmation:Unpaid').length,expected);
  if(!expected)assert.equal(s.d.draftLog.find(r=>r.fields['Email key']==='Confirmation:Unpaid').fields.Status,'Review');
 });
});

test('withdrawing an edited reminder preserves its contents and removes all family recipients',async()=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const old='To: parent@example.test\r\nCc: second@example.test,\r\n third@example.test\r\nBcc: fourth@example.test\r\nSubject: family edit\r\nContent-Type: text/plain\r\n\r\nOwner-edited renewal body.';
 let updated;const mb=draftMailbox({owner:'owner@example.test',access:'fixture',read:async()=>({message:{raw:Buffer.from(old).toString('base64url')}}),fetchFn:async(url,options)=>{assert.equal(options.method,'PUT');updated=Buffer.from(JSON.parse(options.body).message.raw,'base64url').toString();return Response.json({id:'draft'});}});
 await mb.obsolete('draft','Renewal:example:2027-01-12','Renewed');
 assert.match(updated,/^To: owner@example.test/);assert.ok(updated.endsWith('Owner-edited renewal body.'));
 assert.doesNotMatch(updated,/parent@|second@|third@|fourth@/);
});

test('Gmail history reconciles a consumed owner test draft once, including a renamed thread',async()=>{
 const {observeDraftSend}=await import('../private-attendance/draft-job.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const owner='owner@example.test',key='Test:20261122:Confirmation:Unpaid';
 const fields={'Email key':key,'Email kind':'Confirmation','Source record':'test-log',Status:'Draft',Recipient:owner,'Gmail draft ID':'draft-a','Gmail thread ID':'old-thread'};
 const log={fields};let writes=0;const db={list:async()=>[log],save:async(t,f)=>{writes++;Object.assign(fields,f);}};
 const storage={get:async()=>({draftId:'draft-a',to:owner})};
 const subject='[OWNER TEST unpaid] Example | '+marker('Confirmation:Unpaid');
 const message={id:'sent-42',threadId:'new-thread',labelIds:['SENT','INBOX'],payload:{headers:[{name:'Subject',value:'=?UTF-8?B?'+Buffer.from(subject).toString('base64')+'?='}]}};
 const mail={sent:async(id,to)=>id==='sent-42'&&to===owner?id:null,getDraft:async()=>null};
 const opt={db,storage,mail,message,owner};
 assert.equal(await observeDraftSend({...opt,message:{...message,labelIds:['DRAFT']}}),false);
 assert.equal(await observeDraftSend({...opt,mail:{...mail,getDraft:async()=>({id:'draft-a'})}}),false);
 assert.equal(await observeDraftSend({...opt,owner:'other@example.test'}),false);assert.equal(writes,0);
 assert.equal(await observeDraftSend(opt),true);assert.equal(fields['Sent Gmail ID'],'sent-42');
 assert.equal(await observeDraftSend(opt),false);assert.equal(writes,1);
});

test('native receipts require a real date, verified lines and the saved sender signature, then survive a rejected create',async()=>{
 const {receipt}=require('../private-attendance/draft-rules.mjs');
 const {draftMailbox,mime}=require('../private-attendance/draft-mailbox.mjs');
 const s=await setup(),d=s.d,owner='coach@example.test';
 d.templates[0].fields.HTML=template.replace('<img src="signature">','<td><div class="gmail_signature"><img src="old"></div></td>');
 const row=d.payments[0],strict=()=>receipt(d,row,today,{allocatedOnly:true});
 const paid=row.fields['Payment date'];row.fields['Payment date']='2026-02-30';
 assert.match(strict().review,/actual payment date/);row.fields['Payment date']=paid;
 const line=d.allocations.pop();assert.match(strict().review,/complete allocation/);d.allocations.push(line);
 const signature='<div><img src="alias-logo">Saved signoff</div>';
 let alias=owner,reads=0;
 const client=()=>draftMailbox({owner,read:async path=>{
  reads++;assert.equal(path,'settings/sendAs/coach%40example.test');
  return {sendAsEmail:alias,signature,verificationStatus:'accepted'};
 }});
 alias='other@example.test';await assert.rejects(client().withSignature(strict()),/SENDER/);alias=owner;
 const signed=await client().withSignature(strict());
 assert.match(signed.html,/Saved signoff/);assert.doesNotMatch(signed.html,/src="old"/);
 assert.match(signed.html,/60\.00/);assert.match(signed.html,/20\.00/);
 assert.match(Buffer.from(mime(signed),'base64url').toString(),/^From: coach@example.test\r\nTo: owner@example.test/);
 const {processDraft}=require('../private-attendance/draft-job.mjs');
 const storage={get:async k=>s.map.get(k),put:async(k,v)=>s.map.set(k,v),transaction:f=>f(storage)};
 const old={},db={nativeCampPlacement:true,save:async(table,patch)=>{assert.equal(table,'draftLog');Object.assign(old,patch);}};
 const create=s.mail.create;let attempts=0;
 const mail={...s.mail,withSignature:client().withSignature,create:async candidate=>{
  assert.equal(candidate.from,owner);
  if(!attempts++)throw Error('GMAIL_401');
  return create(candidate);
 }};
 const run=()=>processDraft({c:strict(),old,storage,db,mail});
 await assert.rejects(run(),/GMAIL_401/);assert.equal(old.Status,'Review');assert.equal(s.count,0);
 await run();await run();assert.equal(old.Status,'Draft');assert.equal(s.count,1);assert.ok(old['Gmail draft ID']);
});
