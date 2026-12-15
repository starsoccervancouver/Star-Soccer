const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {actor,clock,fixture,msg,rec,snapshot}=require('./daily-payment-fixture.cjs');

test('a C$30 existing receipt allocated once clears only its exact claim within the cached Inbox window',async t=>{
 const pine=await fixture(t,'Pine'),lake=await fixture(t,'Lake');
 const {worker,list,db}=pine;
 const before=await list(),untouched=await lake.list();
 assert.equal(before.length,2);
 assert.equal(before[0].paymentId,rec(9));assert.equal(before[0].familyId,rec(1));
 assert.match(before[0].status,/Allocate.*30\.00/);
 assert.equal(before[1].paymentId,undefined);
 assert.deepEqual(await list('registrations'),[],'already sent for this booking and recipient');
 const [previous]=await pine.followups();
 assert.equal(previous.bookingId,rec(3));
 assert.equal(previous.bookingUrl,undefined);
 const receipt={familyId:rec(1),receiptId:rec(9)};
 const options=await worker.call('receipt-allocation-options',{actor,input:receipt});
 assert.equal(options.unappliedCents,3000);
 assert.deepEqual(options.rows.map(row=>row.bookingId),[rec(3),rec(4)]);
 const input={...receipt,id:randomUUID(),unappliedCents:3000,items:[{bookingId:rec(3),dueCents:3000,applyCents:3000}]};
 const record=who=>worker.call('record-booking-payment',{actor:who,input});
 const count=kind=>db.get('SELECT COUNT(*) n FROM ol_record WHERE kind=?',kind).n;
 const changes=()=>db.get('SELECT total_changes() n').n;
 const coach={role:'coach',email:'coach@example.test'};
 await assert.rejects(record(coach),/OWNER_ONLY/);
 await assert.rejects(worker.call('ledger-automation-history',{actor:coach,query:'Pine-PAY'}),/OWNER_ONLY/);
 const prior=changes();
 assert.equal((await record(actor)).saved,true);assert(changes()>prior);
 assert.equal((await record(actor)).alreadySaved,true);
 const after=changes();
 assert.deepEqual((await list()).map(r=>r.messageId),[msg(2)]);
 assert.deepEqual((await list()).map(r=>r.messageId),[msg(2)]);
 assert.equal(pine.grants(),2,'same cached OAuth grant after the ledger write');
 assert.deepEqual(await pine.followups(),[],'an older hourly report cannot ask for a newly allocated payment');
 assert.equal((await lake.followups()).length,1);
 const report=await worker.call('ledger-automation-history',{actor,query:'Pine-PAY'});
 assert.equal(report.total,1);
 const [payment]=report.results;
 assert.match(payment.lines.join('\n'),/original.*Payment claim.*Needs clarification/);
 assert.match(payment.lines.join('\n'),/Resolved.*fully allocated.*receipt sent/);
 assert.deepEqual(payment.links.map(r=>r.id),[msg(1),msg(4)]);
 assert.equal((await lake.worker.call('ledger-automation-history',{actor,query:'Pine-PAY'})).total,0);
 assert.deepEqual(await lake.list(),untouched);
 assert.equal(count('Payments'),1);assert.equal(count('Payment Allocations'),1);
 assert.equal(count('Email Draft Log'),2);assert.equal(count('Email Intake'),2);
 assert.equal(changes(),after,'reads and retries do not write to the ledger');
 const rows=await worker.ledger.list('bookings',['Balance CAD','Verified applied CAD']);
 const balances=new Map(rows.map(({id,fields})=>[id,fields['Balance CAD']]));
 assert.equal(balances.get(rec(3)),0);
 assert.equal(balances.get(rec(4)),30);
});

test('only unambiguous evidence for the entire transfer resolves a captured review',async()=>{
 const {claimStates,claimPaymentIds}=await import('../private-attendance/payment-claim.mjs');
 const rows=snapshot('Pine').tables;
 const read=name=>rows.find(r=>r.name===name).records.map(r=>({id:r.id,fields:r.cellValuesByFieldId}));
 const source={intake:read('Email Intake'),bookings:read('Bookings'),payments:read('Payments'),draftLog:read('Email Draft Log'),
  allocations:[{id:rec(70),fields:{Booking:[rec(3)],Payment:[rec(9)],'Review status':'Verified allocation','Applied CAD':30}}]};
 const inspect=change=>{
  const data=structuredClone(source);change?.(data);
  const state=claimStates(data);
  assert.equal(state.get(msg(2)).resolved,false);
  return state.get(msg(1));
 };
 const saved=inspect();
 assert.equal(saved.resolved,true);assert.equal(saved.bookingId,rec(3));assert.equal(saved.sentId,msg(4));
 for(const [field,value] of [['Source payment ID','gmail:'+msg(1)],['Payment reference',msg(1)],['Evidence reference','Gmail: '+msg(1)]]){
  assert.deepEqual(claimPaymentIds({[field]:value}),[msg(1)]);
 }
 const fixtures=[
  [d=>d.intake[0].fields['Candidate amount CAD']=31,/amount/],
  [d=>d.intake[0].fields.Family=[rec(60)],/family/],
  [d=>d.intake.push(d.intake[0]),/duplicate claims/],
  [d=>d.payments[0].fields.Direction='Refund',/incoming/],
  [d=>d.payments[0].fields.Method='Cash',/method/],
  [d=>delete d.payments[0].fields.Method,/method/],
  [d=>d.payments[0].fields.Verification='Pending',/Verify/],
  [d=>d.payments[0].fields['Evidence reference']='Gmail '+msg(1)+'1',/Match the transfer/],
  [d=>d.payments[0].fields['Evidence reference']='Gmail '+msg(3),/Match the transfer/],
  [d=>d.payments.push({...d.payments[0],id:rec(60)}),/Multiple receipts/],
  [d=>d.payments[0].fields['Evidence reference']+='; Gmail '+msg(2),/Multiple transfers/],
  [d=>d.paymentLinks=new Map([[msg(2),rec(9)]]),/Multiple transfers/],
  [d=>d.payments[0].fields.Booking=[rec(4)],/booking link/],
  [d=>d.bookings[0].fields['Booking status']='Cancelled',/booking/],
  [d=>d.bookings[0].fields.Family=[rec(99)],/booking/],
  [d=>d.allocations[0].fields['Applied CAD']=10,/20\.00/],
  [d=>d.allocations[0].fields['Applied CAD']=31,/exceeding/],
  [d=>d.allocations[0].fields['Review status']='Pending',/allocation/],
  [d=>d.allocations[0].fields.Booking=[rec(3),rec(4)],/booking/],
  [d=>d.draftLog[0].fields.Status='Draft',/verified send/],
  [d=>d.draftLog[0].fields['Email key']='Receipt:'+rec(33),/verified send/],
  [d=>d.draftLog[0].fields['Sent Gmail ID']='',/sent receipt/],
  [d=>d.paymentLinks=new Map([[msg(1),rec(90)]]),/missing receipt/]
 ];
 for(const [change,expected] of fixtures){
  const state=inspect(change);
  assert.equal(state.resolved,false,String(change));assert.match(state.status,expected);
 }
 assert.equal(inspect(d=>{
  delete d.payments[0].fields['Evidence reference'];d.paymentLinks=new Map([[msg(1),rec(9)]]);
 }).resolved,true,'owner linked this claim to this receipt');
});
test('legacy lookup follows only exact reverse IDs and keeps owner-reopened claims actionable',async()=>{
 const {attentionPage}=await import('../private-attendance/attention-inbox.mjs');
 const tables=snapshot('Pine').tables;
 const names={intake:'Email Intake',payments:'Payments',bookings:'Bookings',allocations:'Payment Allocations',
  draftLog:'Email Draft Log',registrations:'Website Registrations'};
 tables.find(t=>t.name===names.payments).records[0].cellValuesByFieldId['Payment Allocations']=[rec(70)];
 const filtered=[];
 const ledger={list:async(table,fields,formula)=>{
  if(!['intake','registrations'].includes(table)){assert(formula);filtered.push(table);}
  if(table==='allocations'){
   assert.equal(formula,"RECORD_ID()='"+rec(70)+"'");
   return [{id:rec(70),fields:{Payment:[rec(9)],Booking:[rec(3)],'Review status':'Verified allocation','Applied CAD':30}}];
  }
  return tables.find(t=>t.name===names[table]).records.map(r=>({id:r.id,fields:r.cellValuesByFieldId}));
 }};
 const input={ledger,labels:{},read:async path=>path==='threads'?{}:{id:path.slice(9),labelIds:[]},mailbox:'owner@pine.test',now:clock()};
 const first=await attentionPage(input,'other');
 assert.deepEqual(first.items.map(item=>item.messageId),[msg(2)]);
 assert.deepEqual(filtered,['payments','allocations','bookings','draftLog']);
 const again=await attentionPage({...input,reopenedNotices:new Set([msg(1)])},'other');
 assert.deepEqual(again.items.map(item=>item.messageId),[msg(1),msg(2)]);
 assert.match(again.items[0].status,/Owner requested/);
 assert.equal(again.items[0].fullyAllocated,true);
 const log=tables.find(t=>t.name===names.draftLog).records[1].cellValuesByFieldId;
 const registrations=async()=>(await attentionPage(input,'registrations')).items;
 assert.deepEqual(await registrations(),[]);
 log.Recipient='another@example.test';
 const [different]=await registrations();
 assert.match(different.status,/recipient and sent message/);
 assert.equal(different.bookingId,rec(3));
 log.Status='Draft';
 delete log['Sent Gmail ID'];
 const [draft]=await registrations();
 assert.match(draft.status,/drafted.*no verified send/);
 assert.match(draft.context,/Pine Player.*Camp/);
});
