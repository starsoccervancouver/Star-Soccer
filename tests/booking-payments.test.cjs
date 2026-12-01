const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const rid=n=>'rec'+String(n).padStart(14,'0');
const receiptDates=row=>({date:row.fields['Payment date'],method:row.fields.Method,recordedAt:Date.parse(row.createdTime)});
async function fixture(t,original=[32.5,28],future=new Map(),useLedgerRows=false){
 const {openStore}=await import('../private-attendance/sqlite-store.mjs'),{createBookingPayments}=await import('../private-attendance/booking-payments.mjs');
 const {readPaymentBooks}=await import('../private-attendance/session-books.mjs');
 const store=openStore();t.after(()=>store.close());
 const familyId=rid(1),tables={bookings:[],allocations:[],payments:[]};
 for(const [i,value] of original.entries())tables.bookings.push({id:rid(10+i),fields:{Family:[familyId],Player:[rid(20+i)],'Family reference':'household','Booking status':'Accepted','Charge review':'Agreed','Due now CAD':value}});
 for(const [i,{fee,earned}] of future)Object.assign(tables.bookings[i].fields,{'Charge CAD':fee,'Balance CAD':earned,'Verified applied CAD':0});
 let fault=false,seq=50;
 const calls=[];
 const db={async list(table,fields,formula){
  calls.push({operation:'read',table,formula});
  let rows=tables[table]||[];
  if(formula){
   const value=formula.split("'")[1];
   if(formula.includes('RECORD_ID()')){
    const ids=new Set(Array.from(formula.matchAll(/RECORD_ID\(\)='([^']+)'/g),match=>match[1]));
    rows=rows.filter(r=>ids.has(r.id));
   }
   else if(formula.startsWith('FIND'))rows=rows.filter(row=>fields.some(field=>String(row.fields[field]||'').toUpperCase().includes(value)));
   else if(formula.startsWith('LEFT'))rows=rows.filter(r=>r.fields['Allocation ID'].startsWith(value));
   else{const key=formula.match(/\{(.*?)\}/)[1];rows=rows.filter(r=>r.fields[key]===value);}
  }
  return structuredClone(rows.map(({id,createdTime,fields:values})=>({id,createdTime,fields:Object.fromEntries(fields.filter(key=>key in values).map(key=>[key,values[key]]))})));
 },async save(table,fields,options){
  calls.push({operation:'write',table,count:1});
  return write(table,fields,options);
 },async saveMany(table,records,options){
  calls.push({operation:'write',table,count:records.length});
  assert.ok(records.length<=10);
  return records.map(fields=>write(table,fields,options));
 },async updateExisting(table,ids,fields){
  calls.push({operation:'write',table,count:ids.length});
  assert.ok(ids.length>0&&ids.length<=10);
  return ids.map(id=>write(table,fields,{id}));
 }};
 function write(table,fields,options){
  let r=tables[table].find(r=>options.id?r.id===options.id:r.fields[options.key]===fields[options.key]);
  if(!r){r={id:rid(seq++),createdTime:new Date(Date.UTC(2026,10,22,9,0,seq)).toISOString(),fields:{}};tables[table].push(r);}
  const previousPayment=r.fields.Payment?.[0];Object.assign(r.fields,fields);
  if(table==='allocations'){
   const booking=tables.bookings.find(b=>b.id===r.fields.Booking[0]),payment=tables.payments.find(p=>p.id===(r.fields.Payment[0]||previousPayment));
   r.fields['Applied CAD']=r.fields['Review status']==='Verified allocation'&&booking?.fields['Family reference']&&booking.fields['Family reference']===payment.fields['Family reference']?r.fields['Amount CAD']:0;
   payment.fields['Payment Allocations']=tables.allocations.filter(a=>a.fields.Payment[0]===payment.id).map(a=>a.id);
   for(const [i,b] of tables.bookings.entries()){
    const linked=tables.allocations.filter(a=>a.fields.Booking[0]===b.id);
    const paid=linked.reduce((v,a)=>v+a.fields['Applied CAD'],0);
    Object.assign(b.fields,{'Payment Allocations':linked.map(a=>a.id),'Verified applied CAD':paid,'Balance CAD':original[i]-paid});
    b.fields['Due now CAD']=Math.max(0,original[i]-paid);
    if(future.has(i))Object.assign(b.fields,{'Verified applied CAD':paid,'Balance CAD':future.get(i).earned-paid});
   }
   if(fault){fault=false;throw Error('response lost');}
  }
  return structuredClone(r);
 }
 const books=async payment=>{
  const report=await readPaymentBooks(db.list,new Date('2026-11-22'),'UTC',payment);
  if(useLedgerRows)return report;
  return {...report,rows:tables.bookings.map((b,i)=>{
   const row={status:'due',scope:'session',bookingId:b.id,playerId:b.fields.Player[0],familyId:b.fields.Family?.[0]||null,playerName:'Fixture player',familyName:b.fields.Family?'Fixture household':null,amountPaid:original[i]-b.fields['Due now CAD'],amountDue:b.fields['Due now CAD']};
   if(!future.has(i))return row;
   const paid=b.fields['Verified applied CAD'],remaining=b.fields['Charge CAD']-paid;
   const optional=future.get(i).earned===0&&!paid;
   return {...row,status:row.amountDue?'due':'upcoming',amountPaid:paid,amountOutstanding:optional?0:remaining,
    amountUpcoming:optional?0:remaining-row.amountDue,...(optional?{advanceAvailable:remaining}:paid?{prepayment:{status:'Partially prepaid'}}:{})};
  })};
 };
 const service=createBookingPayments({store,db,books,today:()=>'2026-11-22'});
 const input={id:randomUUID(),familyId,date:'2026-11-21',method:'Cash',reference:'',items:[{bookingId:rid(10),dueCents:3250,applyCents:3250},{bookingId:rid(11),dueCents:2800,applyCents:750}]};
 return {service,store,tables,input,calls,db,fail:()=>{fault=true;},save:v=>service.save('owner@example.test',v)};
}
function existingReceipt(tables,familyId){
 const receiptId=rid(80),allocationId=rid(81);
 tables.families=[{id:familyId,fields:{Family:'Fixture household',Payments:[receiptId]}}];
 tables.payments.push({id:receiptId,fields:{Family:[familyId],'Family reference':'household',Method:'E-transfer',Verification:'Verified',Direction:'Incoming',
  'Payment date':'2026-10-10','Amount CAD':70,'Thank-you gift CAD':10,'Payment Allocations':[allocationId]}});
 tables.allocations.push({id:allocationId,fields:{'Allocation ID':'old-allocation',Payment:[receiptId],Booking:[rid(12)],'Review status':'Verified allocation','Amount CAD':10,'Applied CAD':10}});
 tables.bookings[2].fields['Due now CAD']-=10;
 return {receiptId,familyId};
}
test('moving a receipt split restores one balance and credits the other once, even after a lost response',async t=>{
 for(const [mode,applyCents] of [['family',650],['family',1000],['player',475]]){
  const {input,service,tables,save,fail,calls}=await fixture(t,[32.5,0,28],new Map([[1,{fee:45,earned:45}]]));
  const target=existingReceipt(tables,input.familyId),payer=mode==='family'?{familyId:input.familyId}:{playerId:rid(22)};
  const receipt=tables.payments[0].fields;
  receipt['Amount CAD']=20; // $10 training, $10 gift. All the training money is assigned.
  if(mode==='player'){
   tables.players=[{id:rid(22),fields:{Player:'Fixture player',Bookings:[rid(11),rid(12)]}}];
   delete receipt.Family;receipt['Players associated (not allocation)']=[rid(22)];receipt['Family reference']='player:'+rid(22);
   for(const b of tables.bookings.slice(1)){delete b.fields.Family;b.fields.Player=[rid(22)];b.fields['Family reference']=receipt['Family reference'];}
  }
  Object.assign(tables.bookings[2].fields,{'Balance CAD':18,'Verified applied CAD':10,'Payment Allocations':[rid(81)]});
  const source={...payer,receiptId:target.receiptId,fromBookingId:rid(12)};
  const options=await service.allocationOptions(source);
  assert.equal(options.fromCents,1000);assert.ok(options.rows.some(r=>r.bookingId===rid(11)));assert.ok(!options.rows.some(r=>r.bookingId===rid(12)));
  const command={...source,id:randomUUID(),fromCents:1000,items:[{bookingId:rid(11),dueCents:4500,applyCents,timing:'advance'}]};
  for(const change of [{fromCents:800},{items:[{...command.items[0],applyCents:1001}]},{fromBookingId:rid(11)},
    {receiptId:rid(999)},{fromBookingId:rid(10)},{items:[{...command.items[0],dueCents:4400}]},{unappliedCents:1000},{method:'Cash'}]){
   await assert.rejects(save({...command,...change}));
  }
  assert.equal(calls.filter(c=>c.operation==='write').length,0);
  fail();await assert.rejects(save(command),/response lost/);
  assert.equal((await save({id:command.id})).allocationSaved,true);
  assert.equal((await save(command)).alreadySaved,true);
  assert.equal(tables.allocations.length,applyCents===1000?1:2);
  assert.equal(tables.bookings[2].fields['Balance CAD'],(1800+applyCents)/100);
  assert.equal(tables.bookings[1].fields['Balance CAD'],(4500-applyCents)/100);
  assert.equal(tables.allocations.reduce((n,a)=>n+Math.round(a.fields['Applied CAD']*100),0),1000);
  assert.equal(tables.payments.length,1);assert.equal(calls.filter(c=>c.table==='payments'&&c.operation==='write').length,0);
  assert.deepEqual(service.pending(),[]);
 }
});
test('full and partial returns leave the original receipt available for later allocation after reload or retry',async t=>{
 for(const owner of ['family','player'])for(const returnCents of [625,1000]){
  const {tables,service,input,db,fail,save,calls}=await fixture(t,[32.5,0,28],new Map([[1,{fee:45,earned:45}]]));
  const {receiptId,familyId}=existingReceipt(tables,input.familyId),p=tables.payments[0].fields;
  const payer=owner==='family'?{familyId}:{playerId:rid(22)};
  p['Amount CAD']=owner==='family'?22:20; // Includes the original $10 gift.
  if(owner==='player'){
   delete p.Family;p['Players associated (not allocation)']=[rid(22)];p['Family reference']='player:'+rid(22);
   tables.players=[{id:rid(22),fields:{Player:'Fixture child',Bookings:[rid(11),rid(12)]}}];
   for(const b of tables.bookings.slice(1)){delete b.fields.Family;b.fields.Player=[rid(22)];b.fields['Family reference']=p['Family reference'];}
  }
  const before=structuredClone(p),source=tables.bookings[2].fields;
  Object.assign(source,{'Balance CAD':18,'Verified applied CAD':10,'Payment Allocations':[rid(81)]});
  const credit={...payer,receiptId},command={...credit,id:randomUUID(),fromBookingId:rid(12),fromCents:1000,returnCents};
  for(const change of [{fromCents:1400},{returnCents:1001},{returnCents:-5},{returnCents:2.5},{returnCents:0},{items:[]},{method:'Cash'},
    {unappliedCents:500},{fromBookingId:rid(10)},{receiptId:rid(91)},owner==='player'?{playerId:rid(20)}:{familyId:rid(2)}]){
   await assert.rejects(save({...command,...change}));
  }
  assert.equal(calls.filter(c=>c.operation==='write').length,0);
  fail();await assert.rejects(save(command),/response lost/);
  assert.equal((await save({id:command.id})).allocationSaved,true);assert.equal((await save(command)).alreadySaved,true);
  assert.deepEqual(service.pending(),[]);
  assert.equal(source['Balance CAD'],(1800+returnCents)/100);assert.equal(source['Due now CAD'],source['Balance CAD']);
  const {readSessionBooks}=await import('../private-attendance/session-books.mjs');
  const report=await readSessionBooks(db.list,new Date('2026-11-22'),'UTC');
  const receipt=report.receipts.find(r=>r.id===receiptId),available=returnCents+(owner==='family'?200:0);
  assert.equal(Math.round(receipt.unapplied*100),available);
  assert.deepEqual(receipt.allocations,returnCents===1000?[]:[{bookingId:rid(12),amount:3.75}]);
  if(returnCents===1000){
   const line=tables.allocations[0].fields;
   assert.deepEqual([line['Review status'],line['Payment reference'],line['Booking reference'],line['Amount CAD']],['Rejected',receiptId,rid(12),10]);
   assert.deepEqual(source['Payment Allocations'],[]);
  }
  const choices=await service.allocationOptions(credit);assert.equal(choices.unappliedCents,available);
  assert.ok(choices.rows.some(row=>row.bookingId===rid(11)));
  await save({...credit,id:randomUUID(),unappliedCents:available,items:[{bookingId:rid(11),dueCents:4500,applyCents:available,timing:'advance'}]});
  assert.equal(tables.bookings[1].fields['Verified applied CAD'],available/100);
  assert.deepEqual({...p,'Payment Allocations':before['Payment Allocations']},before);
  assert.equal(tables.payments.length,1);assert.equal(calls.filter(c=>c.operation==='write'&&c.table==='payments').length,0);
  await assert.rejects(save({...command,id:randomUUID()}));
 }
});
test('moves only money from the selected receipt, including multiple allocations to the same session',async t=>{
 const {input,service,tables,save}=await fixture(t,[32.5,0,28]);
 const {receiptId,familyId}=existingReceipt(tables,input.familyId),r=tables.payments[0].fields;
 const another=structuredClone(tables.allocations[0]);another.id=rid(82);another.fields['Allocation ID']='second';tables.allocations.push(another);
 r['Payment Allocations'].push(another.id);
 const otherReceipt={id:rid(83),fields:{...r,'Amount CAD':3,'Thank-you gift CAD':0,'Payment Allocations':[rid(84)]}};
 const otherLine={id:rid(84),fields:{...another.fields,Payment:[rid(83)],'Allocation ID':'separate-receipt','Amount CAD':3,'Applied CAD':3}};
 tables.families[0].fields.Payments.push(otherReceipt.id);tables.payments.push(otherReceipt);tables.allocations.push(otherLine);
 const unrelated=structuredClone([otherReceipt,otherLine]);
 Object.assign(tables.bookings[2].fields,{'Balance CAD':5,'Due now CAD':5,'Verified applied CAD':23,'Payment Allocations':[rid(81),rid(82),rid(84)]});
 const source={receiptId,familyId,fromBookingId:rid(12)},options=await service.allocationOptions(source);
 assert.equal(options.fromCents,2000);
 const cmd={id:randomUUID(),...source,fromCents:2000,items:[{bookingId:rid(10),dueCents:3250,applyCents:1500}]};
 await save(cmd);
 assert.deepEqual(tables.allocations.filter(a=>a.fields.Payment[0]===receiptId).map(a=>[a.fields.Booking[0],a.fields['Amount CAD']]),[[rid(10),10],[rid(12),5],[rid(10),5]]);
 assert.deepEqual([otherReceipt,otherLine],unrelated);
 assert.equal((await service.allocationOptions({receiptId,familyId})).unappliedCents,4000);
 await assert.rejects(save({...cmd,id:randomUUID()}));
});
test('correcting an advance restores the prepaid session’s credit and keeps its due-now amount zero',async t=>{
 const {input,service,tables,save}=await fixture(t,[32.5,0,0],new Map([[2,{fee:45,earned:0}]]));
 const {receiptId,familyId}=existingReceipt(tables,input.familyId);
 Object.assign(tables.bookings[2].fields,{'Verified applied CAD':10,'Balance CAD':-10,'Due now CAD':0,'Payment Allocations':[rid(81)]});
 const cmd={id:randomUUID(),receiptId,familyId,fromBookingId:rid(12),fromCents:1000,items:[{bookingId:rid(10),dueCents:3250,applyCents:650}]};
 const results=await Promise.allSettled([save(cmd),save({...cmd,id:randomUUID()})]);
 assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
 assert.equal(tables.bookings[2].fields['Balance CAD'],-3.5);assert.equal(tables.bookings[2].fields['Due now CAD'],0);
 assert.equal(tables.bookings[0].fields['Due now CAD'],26);
 assert.equal((await service.allocationOptions({familyId,receiptId,fromBookingId:rid(12)})).fromCents,350);
});
test('returning several source lines resumes after the first debit and preserves another receipt on the booking',async t=>{
 const {tables,service,input,fail,save}=await fixture(t,[32.5,0,28]);
 const {receiptId,familyId}=existingReceipt(tables,input.familyId),p=tables.payments[0].fields,source=tables.bookings[2].fields;
 const line=tables.allocations[0].fields;
 line['Payment reference']='Transfer evidence';line['Booking reference']='Original Friday';
 tables.allocations.push({id:rid(82),fields:{...line,'Allocation ID':'second allocation'}});
 p['Payment Allocations'].push(rid(82));
 const otherPay={id:rid(83),fields:{...p,'Amount CAD':3,'Thank-you gift CAD':0,'Payment Allocations':[rid(84)]}};
 const otherLine={id:rid(84),fields:{...line,Payment:[rid(83)],'Allocation ID':'other','Amount CAD':3,'Applied CAD':3}};
 tables.payments.push(otherPay);tables.allocations.push(otherLine);tables.families[0].fields.Payments.push(rid(83));
 const originals=structuredClone([otherPay,otherLine]);
 Object.assign(source,{'Balance CAD':5,'Due now CAD':5,'Verified applied CAD':23,'Payment Allocations':[rid(81),rid(82),rid(84)]});
 const cmd={id:randomUUID(),familyId,receiptId,fromBookingId:rid(12),fromCents:2000,returnCents:1550};
 fail();await assert.rejects(save(cmd),/response lost/);
 await assert.rejects(save({...cmd,id:randomUUID()}),/PAYMENT_PENDING/);
 await save({id:cmd.id});assert.deepEqual([otherPay,otherLine],originals);
 assert.equal(source['Verified applied CAD'],7.5);assert.equal(source['Balance CAD'],20.5);
 const options=await service.allocationOptions({familyId,receiptId});assert.equal(options.unappliedCents,5550);
 assert.deepEqual([line['Payment reference'],line['Booking reference']],['Transfer evidence','Original Friday']);
});
test('the refreshed family statement matches the corrected receipt, reopened charge and optional future fee',async t=>{
 const {service,input,tables,db,save}=await fixture(t,[0,0,10],new Map([[1,{fee:25,earned:0}]]),true);
 const {familyId,receiptId}=existingReceipt(tables,input.familyId);
 tables.payments[0].fields['Amount CAD']=20;
 Object.assign(tables.families[0].fields,{Players:[rid(21),rid(22)],Bookings:[rid(11),rid(12)],'Verified family receipts CAD':20,'Unverified payment claims CAD':0});
 tables.sessions=[];tables.attendance=[];tables.players=[];
 for(const i of [1,2]){
  const future=i===1,date=future?'2026-11-27':'2026-11-20',session=rid(100+i),seat=rid(200+i),b=tables.bookings[i];
  tables.sessions.push({id:session,fields:{Session:'Friday',Date:date,Attendance:[seat],'Session status':future?'Planned':'Completed'}});
  tables.players.push({id:rid(20+i),fields:{Player:'Fixture child '+i,Family:[familyId],Bookings:[b.id],Attendance:[seat]}});
  tables.attendance.push({id:seat,fields:{Session:[session],Player:[rid(20+i)],Booking:[b.id],'Session date':date,'Coverage state':'Active',
   'Attendance status':future?'Unmarked':'Present',...(!future?{'Attended billing session':session}:{})}});
  Object.assign(b.fields,{Attendance:[seat],'First session':[session],'Start date':date,'Covered dates':date,'Charge CAD':future?25:10,
   'First session source ID':[future?'SS-20261127-FR':'SS-20261120-FR'],'Attendance-adjusted charge CAD':future?0:10,'Billing basis':'Attendance','Booking type':'Drop-in','Unresolved price count':0,
   'Verified applied CAD':future?0:10,'Balance CAD':0,'Payment Allocations':future?[]:[rid(81)]});
 }
 const source={familyId,receiptId,fromBookingId:rid(12)},options=await service.allocationOptions(source);
 assert.deepEqual(options.rows.map(r=>[r.bookingId,r.advanceAvailable]),[[rid(11),25]]);
 await save({id:randomUUID(),...source,fromCents:1000,items:[{bookingId:rid(11),dueCents:2500,applyCents:600,timing:'advance'}]});
 const {readSessionBooks}=await import('../private-attendance/session-books.mjs');
 const report=await readSessionBooks(db.list,new Date('2026-11-22'),'UTC');
 const original=report.rows.find(r=>r.bookingId===rid(12)),next=report.rows.find(r=>r.bookingId===rid(11));
 assert.deepEqual([original.amountDue,original.amountPaid,next.amountDue,next.amountPaid,next.amountUpcoming,next.advanceAvailable],[6,4,0,6,0,19]);
 assert.equal(report.receipts.length,1);assert.equal(report.receipts[0].unapplied,0);
 assert.deepEqual(report.receipts[0].allocations,[{bookingId:rid(12),amount:4},{bookingId:rid(11),amount:6}]);
 await save({id:randomUUID(),familyId,receiptId,fromBookingId:rid(11),fromCents:600,returnCents:600});
 const refreshed=await readSessionBooks(db.list,new Date('2026-11-22'),'UTC');
 assert.deepEqual(refreshed.receipts[0].allocations,[{bookingId:rid(12),amount:4}]);assert.equal(refreshed.receipts[0].unapplied,6);
 assert.equal(tables.bookings[1].fields['Due now CAD'],0);
 const credit=await service.allocationOptions({receiptId,familyId});
 assert.equal(credit.rows.find(row=>row.bookingId===rid(11)).advanceAvailable,25);
});
test('existing receipt can fund current and future sessions, resume a partial write and keep a remainder',async t=>{
 const {input,service,tables,save,fail,calls}=await fixture(t,[32.5,0,28],new Map([[1,{fee:95.25,earned:95.25}]]));
 const target=existingReceipt(tables,input.familyId);
 const options=await service.allocationOptions(target);
 assert.equal(options.unappliedCents,5000);
 assert.deepEqual(options.rows.map(r=>r.bookingId),[rid(10),rid(12),rid(11)]);
 const command={id:randomUUID(),...target,unappliedCents:5000,items:[
  {bookingId:rid(10),dueCents:3250,applyCents:2000},{bookingId:rid(11),dueCents:9525,applyCents:2500,timing:'advance'}]};
 const original=structuredClone(tables.payments[0].fields);
 fail();await assert.rejects(save(command),/response lost/);
 assert.equal(tables.allocations.length,2);
 assert.deepEqual(await save({id:command.id}),{saved:true,allocationSaved:true});
 const replay=await save(command);
 assert.equal(replay.alreadySaved,true);assert.equal(replay.paymentConfirmation,undefined);
 assert.equal(tables.payments.length,1);
 const [receipt]=tables.payments;
 assert.deepEqual({...receipt.fields,'Payment Allocations':original['Payment Allocations']},original);
 assert.deepEqual(receipt.fields['Payment Allocations'],tables.allocations.map(a=>a.id));
 assert.deepEqual(tables.allocations.map(a=>[a.fields.Booking[0],a.fields['Applied CAD']]),[[rid(12),10],[rid(10),20],[rid(11),25]]);
 assert.deepEqual(tables.bookings.map(b=>b.fields['Due now CAD']),[12.5,0,18]);
 assert.equal(tables.bookings[1].fields['Balance CAD'],70.25);
 assert.equal((await service.allocationOptions(target)).unappliedCents,500);
 await assert.rejects(save({...command,id:randomUUID()}),/PAYMENT_LEDGER_CHANGED/);
 await save({...command,id:randomUUID(),unappliedCents:500,items:[{bookingId:rid(10),dueCents:1250,applyCents:500}]});
 await assert.rejects(service.allocationOptions(target),/PAYMENT_LEDGER_CHANGED/);
 assert.equal(calls.filter(c=>c.operation==='write'&&c.table==='payments').length,0);
});
test('reallocating requires verified family credit, valid previous allocations and fresh booking balances',async t=>{
 const {input,service,tables,save,calls}=await fixture(t,[32.5,28,15]);
 const target=existingReceipt(tables,input.familyId);
 const command={id:randomUUID(),...target,unappliedCents:5000,items:[input.items[0]]};
 for(const change of [{familyId:rid(9)},{receiptId:rid(9)},{unappliedCents:4000},{unappliedCents:1000},{date:'2026-11-21'},
  {items:[{...input.items[0],dueCents:4000}]}])await assert.rejects(save({...command,...change}));
 await assert.rejects(service.allocationOptions({...target,familyId:rid(9)}));
 tables.payments[0].fields.Verification='Pending';await assert.rejects(save(command));
 tables.payments[0].fields.Verification='Verified';
 tables.payments[0].fields['Payment Allocations'].push(rid(900));await assert.rejects(save(command));await assert.rejects(service.allocationOptions(target));
 assert.equal(calls.filter(c=>c.operation==='write').length,0);
 assert.deepEqual(service.pending(),[]);
});
test('a verified import with an empty family reference keeps the original receipt and transaction details',async t=>{
 const {input,service,tables,save}=await fixture(t,[32.5,28,15]);
 const target=existingReceipt(tables,input.familyId),p=tables.payments[0];
 delete p.fields['Family reference'];delete p.fields['Payment Allocations'];tables.allocations=[];
 const {unappliedCents}=await service.allocationOptions(target);
 await save({id:randomUUID(),...target,unappliedCents,items:[input.items[0]]});
 assert.deepEqual(tables.payments.map(r=>[r.id,r.fields['Amount CAD'],r.fields['Family reference'],r.fields['Payment date']]),[[target.receiptId,70,'household','2026-10-10']]);
 assert.equal((await service.allocationOptions(target)).unappliedCents,2750);
});
test('one actual receipt reduces two exact bookings, supports partials and verifies a retry',async t=>{
 const {service,tables,input,fail,save}=await fixture(t);fail();
 await assert.rejects(save(input),/response lost/);
 assert.equal(service.pending()[0].amount,40);
 await assert.rejects(save({...input,id:randomUUID()}),/PAYMENT_PENDING/);
 await assert.rejects(save({...input,date:'2026-11-20'}),/PAYMENT_CONFLICT/);
 await assert.rejects(service.save('different@example.test',{id:input.id}),/PAYMENT_CONFLICT/);
 const recovered=await save({id:input.id});
 assert.equal(recovered.saved,true);
 assert.deepEqual(recovered.balanceSnapshot.rows.map(r=>[r.bookingId,r.amountDue,r.amountPaid]),[[rid(11),20.5,7.5]]);
 assert.deepEqual(recovered.paymentConfirmation,{familyId:input.familyId,receiptId:tables.payments[0].id,...receiptDates(tables.payments[0]),payerName:'Fixture household',amountCents:4000,remainingDueCents:2050});
 assert.deepEqual(await save(input),{saved:true,alreadySaved:true,payer:{familyId:input.familyId},confirmedAt:recovered.balanceSnapshot.checkedAt,paymentConfirmation:recovered.paymentConfirmation});
 assert.deepEqual(service.pending(),[]);assert.equal(tables.payments.length,1);assert.equal(tables.allocations.length,2);
 assert.deepEqual(tables.bookings.map(b=>b.fields['Due now CAD']),[0,20.5]);
 const receipt=tables.payments[0].fields;assert.equal(receipt['Payment date'],input.date);assert.equal(receipt['Amount CAD'],40);assert.equal(receipt.Method,'Cash');assert.deepEqual(receipt.Family,[input.familyId]);
});
test('the save returns the verified remainder and preserves other families for Overview',async t=>{
 const {tables,input,save}=await fixture(t);
 tables.bookings[1].fields.Family=[rid(2)];
 const payment={...input,items:[{bookingId:rid(10),dueCents:3250,applyCents:250}]};
 const partial=await save(payment);
 assert.deepEqual(partial.paymentConfirmation,{familyId:input.familyId,receiptId:tables.payments[0].id,...receiptDates(tables.payments[0]),payerName:'Fixture household',amountCents:250,remainingDueCents:3000});
 assert.deepEqual(partial.balanceSnapshot.rows.map(r=>[r.familyId,r.amountDue,r.amountPaid]),[[rid(1),30,2.5],[rid(2),28,0]]);
 tables.families=[{id:input.familyId,fields:{Family:'Fixture household',Payments:[tables.payments[0].id]}}];
 const settled=await save({...payment,id:randomUUID(),items:[{bookingId:rid(10),dueCents:3000,applyCents:3000}]});
 assert.deepEqual(settled.balanceSnapshot.rows.map(r=>[r.familyId,r.amountDue]),[[rid(2),28]]);
 assert.deepEqual(settled.balanceSnapshot.recentPayments.map(r=>[r.receiptId,r.amountCents,r.payerName]),[
  [tables.payments[1].id,3000,'Fixture household'],[tables.payments[0].id,250,'Fixture household']]);
 assert.deepEqual(settled.paymentConfirmation,{familyId:input.familyId,receiptId:tables.payments[1].id,...receiptDates(tables.payments[1]),payerName:'Fixture household',amountCents:3000,remainingDueCents:0,paidInFull:true});
 assert.deepEqual(await save(payment),{saved:true,alreadySaved:true,payer:{familyId:input.familyId},confirmedAt:partial.balanceSnapshot.checkedAt,paymentConfirmation:partial.paymentConfirmation});
 assert.equal(tables.payments.length,2);
});
test('older completed commands recover a link only to a uniquely matching verified receipt without reposting',async t=>{
 const {store,tables,input,save,calls,db}=await fixture(t);
 const {paymentConfirmation}=await save(input);
 const plan=JSON.parse(store.get('SELECT plan FROM booking_payment_commands WHERE id=?',input.id).plan);
 delete plan.confirmedReceiptId;
 store.run('UPDATE booking_payment_commands SET plan=? WHERE id=?',JSON.stringify(plan),input.id);
 const replay=()=>save({id:input.id});
 const original=tables.payments[0];
 calls.length=0;
 const list=db.list;db.list=async()=>{throw Error('Temporary read failure');};
 assert.equal((await replay()).saved,true);db.list=list;
 tables.payments[0]={...original,fields:{...original.fields,Family:[rid(2)]}};
 assert.equal((await replay()).paymentConfirmation.receiptId,undefined);
 tables.payments[0]=original;
 tables.payments.push({...original,id:rid(99)});
 assert.equal((await replay()).paymentConfirmation.receiptId,undefined);
 tables.payments.pop();
 assert.deepEqual((await replay()).paymentConfirmation,paymentConfirmation);
 assert(calls.every(call=>call.operation==='read'&&call.table==='payments'&&call.formula==="{Source payment ID}='COACH-"+input.id+"'"));
 calls.length=0;
 assert.deepEqual((await replay()).paymentConfirmation,paymentConfirmation);
 assert.deepEqual(calls,[]);
 assert.equal(tables.payments.length,1);assert.equal(tables.allocations.length,2);
});
test('stale balances, wrong families, invalid amounts/dates and reused transfer evidence cannot post',async t=>{
 const {service,tables,input,save}=await fixture(t);
 for(const change of [{familyId:rid(9)},{items:[{...input.items[0],dueCents:4000}]},{items:[{...input.items[0],applyCents:3251}]},{date:'2026-11-23'},{method:'E-transfer',reference:''}]){
  await assert.rejects(save({...input,...change}));
 }
 const wire={...input,method:'E-transfer',reference:'ABC123456'};
 tables.payments.push({id:rid(88),fields:{'Evidence reference':'Interac ABC123456',Method:'E-transfer'}});
 await assert.rejects(save(wire),/PAYMENT_ALREADY_EXISTS/);assert.equal(tables.allocations.length,0);assert.equal(service.pending().length,0);
 tables.payments.pop();await save(wire);assert.equal(tables.payments[0].fields['Source payment ID'],'INTERAC-ABC123456');
});

test('a player-only receipt applies across the exact player’s bookings and resumes after interruption',async t=>{
 const {input,tables,save,fail}=await fixture(t),playerId=rid(20);
 delete input.familyId;input.playerId=playerId;
 for(const b of tables.bookings){delete b.fields.Family;delete b.fields['Family reference'];}
 await assert.rejects(save(input),/PAYMENT_LEDGER_CHANGED/);
 await assert.rejects(save({...input,familyId:rid(1)}),/INVALID_PAYMENT/);
 assert.equal(tables.payments.length,0);
 tables.bookings[1].fields.Player=[playerId];
 fail();await assert.rejects(save(input),/response lost/);
 const resumed=await Promise.all([save({id:input.id}),save(input)]);
 for(const saved of resumed)assert.deepEqual(saved.paymentConfirmation,{playerId,receiptId:tables.payments[0].id,...receiptDates(tables.payments[0]),payerName:'Fixture player',amountCents:4000,remainingDueCents:2050});
 const [receipt]=tables.payments;
 assert.equal(tables.payments.length,1);assert.equal(tables.allocations.length,2);
 assert.deepEqual(receipt.fields['Players associated (not allocation)'],[playerId]);
 assert.equal(receipt.fields.Family,undefined);assert.equal(receipt.fields['Family reference'],'player:'+playerId);
 assert.deepEqual(tables.bookings.map(b=>b.fields['Due now CAD']),[0,20.5]);
});

test('one or two bookings share the same number of Airtable trips including final balance verification',async t=>{
 for(const count of [1,2]){
  const {input,save,calls}=await fixture(t);
  await save({...input,items:input.items.slice(0,count)});
  assert.equal(calls.length,13);
  assert.deepEqual(calls.filter(c=>c.operation==='write').map(c=>[c.table,c.count]),[['payments',1],['allocations',count]]);
  assert.deepEqual(calls.slice(-3).map(c=>[c.operation,c.table]),[['read','payments'],['read','allocations'],['read','bookings']]);
 }
});

test('receipt, allocation, and final booking verification start together and confirmation waits for all three',async t=>{
 const {input,db,save,service}=await fixture(t);
 const original=db.list,started=Promise.withResolvers(),check=Promise.withResolvers(),reads=[];
 let verifying=false;
 db.list=async (table,fields,formula)=>{
  if(table==='payments'&&formula?.includes('{Source payment ID}')){verifying=true;started.resolve();}
  if(verifying){reads.push(table);if(table==='payments')await check.promise;}
  return original(table,fields,formula);
 };
 const result=save(input);
 await started.promise;
 try{
  assert.deepEqual(reads,['payments','allocations','bookings']);
  assert.equal(service.pending().length,1);
 }finally{check.resolve();}
 assert.equal((await result).saved,true);assert.equal(service.pending().length,0);
});

test('bulk payments stay within Airtable limits and verify every booking across chunks',async t=>{
 const {input,tables,save,calls}=await fixture(t,Array(101).fill(1));
 const items=tables.bookings.map(b=>({bookingId:b.id,dueCents:100,applyCents:100}));
 const result=await save({...input,items});
 assert.equal(result.saved,true);
 assert.deepEqual(result.balanceSnapshot.rows,[]);
 assert.deepEqual(calls.filter(c=>c.table==='allocations'&&c.operation==='write').map(c=>c.count),[...Array(10).fill(10),1]);
 assert.equal(calls.filter(c=>c.table==='bookings'&&c.formula).length,4);
});

test('missing booking references are filled in batches and a lost allocation reply recovers the same receipt',async t=>{
 const {input,tables,save,calls,fail}=await fixture(t,Array(12).fill(1));
 for(const row of tables.bookings)delete row.fields['Family reference'];
 const items=tables.bookings.map(b=>({bookingId:b.id,dueCents:100,applyCents:100}));
 fail();
 await assert.rejects(save({...input,items}),/response lost/);
 assert.equal((await save({id:input.id})).saved,true);
 assert.deepEqual(calls.filter(c=>c.table==='bookings'&&c.operation==='write').map(c=>c.count),[10,2]);
 assert.equal(tables.payments.length,1);
 assert.equal(tables.allocations.length,12);
 assert(tables.bookings.every(row=>row.fields['Due now CAD']===0));
});

test('a booking that changes after the fresh Books read stops the entire payment before writing',async t=>{
 const {input,db,tables,service,save}=await fixture(t);
 const list=db.list;
 db.list=(table,fields,formula)=>{
  if(table==='bookings'&&formula)tables.bookings[1].fields['Due now CAD']=2;
  return list(table,fields,formula);
 };
 await assert.rejects(save(input),/PAYMENT_LEDGER_CHANGED/);
 assert.equal(tables.payments.length,0);
 assert.equal(service.pending().length,0);
});

test('a family-selected split posts one receipt across current and future bookings and resumes the same allocations',async t=>{
 const {input,tables,save,fail}=await fixture(t,[32.5,0,28],new Map([[1,{fee:95.25,earned:95.25}]]));
 const payment={...input,method:'E-transfer',reference:'FAMILY123',items:[
  {bookingId:rid(10),dueCents:3250,applyCents:2000},
  {bookingId:rid(11),dueCents:9525,applyCents:3000,timing:'advance'}
 ]};
 await assert.rejects(save({...payment,items:[payment.items[0],{...payment.items[1],dueCents:9000}]}),/PAYMENT_LEDGER_CHANGED/);
 assert.equal(tables.payments.length,0);
 fail();await assert.rejects(save(payment),/response lost/);
 const result=await save({id:payment.id});assert.equal(result.saved,true);
 assert.deepEqual(result.paymentConfirmation,{familyId:input.familyId,receiptId:tables.payments[0].id,...receiptDates(tables.payments[0]),payerName:'Fixture household',amountCents:5000,remainingDueCents:4050});
 assert.equal((await save(payment)).alreadySaved,true);
 assert.deepEqual(tables.payments.map(p=>p.fields['Amount CAD']),[50]);
 assert.deepEqual(tables.allocations.map(a=>[a.fields.Booking[0],a.fields['Applied CAD']]),[[rid(10),20],[rid(11),30]]);
 assert.deepEqual(tables.bookings.map(b=>b.fields['Due now CAD']),[12.5,0,28]);
 assert.equal(tables.bookings[1].fields['Balance CAD'],65.25);
});

test('advance payments verify the remaining agreed fee or booking balance without collecting other sessions',async t=>{
 for(const earned of [0,40]){
  const {tables,input,save,fail}=await fixture(t,[32.5,0],new Map([[1,{fee:40,earned}]]));
  const advance={...input,items:[{bookingId:rid(11),dueCents:4000,applyCents:1500,timing:'advance'}]};
  await assert.rejects(save({...advance,items:[{...advance.items[0],dueCents:4500}]}),/PAYMENT_LEDGER_CHANGED/);
  await assert.rejects(save({...advance,items:[{...advance.items[0],timing:undefined}]}),/PAYMENT_LEDGER_CHANGED/);
  fail();await assert.rejects(save(advance),/response lost/);
  const saved=await save({id:advance.id});
  assert.deepEqual(saved.balanceSnapshot.rows.map(r=>[r.bookingId,r.amountDue]),[[rid(10),32.5]]);
  await assert.rejects(save({...advance,id:randomUUID()}),/PAYMENT_LEDGER_CHANGED/);
  await save({...advance,id:randomUUID(),items:[{...advance.items[0],dueCents:2500,applyCents:2500}]});
  assert.equal(tables.bookings[1].fields['Due now CAD'],0);
  assert.equal(tables.bookings[1].fields['Verified applied CAD'],40);
  assert.equal(tables.payments.length,2);assert.equal(tables.allocations.length,2);
 }
});

test('paying a mixed booking clears its current part first and verifies the balance due later',async t=>{
 const {input,tables,save}=await fixture(t,[10,28],new Map([[0,{fee:40,earned:40}]]));
 const result=await save({...input,items:[{bookingId:rid(10),dueCents:4000,applyCents:1500,timing:'advance'}]});
 assert.equal(tables.bookings[0].fields['Due now CAD'],0);assert.equal(tables.bookings[0].fields['Balance CAD'],25);
 assert.deepEqual(result.balanceSnapshot.rows.map(r=>r.bookingId),[rid(11)]);
});

test('clearing current charges distinguishes future fees from optional attendance and full settlement',async t=>{
 for(const [earned,later] of [[40,3000],[0,0]]){
  const {input,tables,save}=await fixture(t,[32.5,0],new Map([[1,{fee:40,earned}]]));
  const result=await save({...input,items:[{bookingId:rid(10),dueCents:3250,applyCents:3250},{bookingId:rid(11),dueCents:4000,applyCents:1000,timing:'advance'}]});
  assert.deepEqual(result.paymentConfirmation,{familyId:input.familyId,receiptId:tables.payments[0].id,...receiptDates(tables.payments[0]),payerName:'Fixture household',amountCents:4250,remainingDueCents:0,
   paidInFull:!later,...(later?{dueLaterCents:later}:{})});
 }
 const {input,tables,save}=await fixture(t,[10],new Map([[0,{fee:40,earned:40}]]));
 const received=await save({...input,items:[{bookingId:rid(10),dueCents:4000,applyCents:4000,timing:'advance'}]});
 assert.deepEqual(received.paymentConfirmation,{familyId:input.familyId,receiptId:tables.payments[0].id,...receiptDates(tables.payments[0]),payerName:'Fixture household',amountCents:4000,remainingDueCents:0,paidInFull:true});
});

test('receipts and allocations already bearing the new command’s keys are checked before any write',async t=>{
 const {input,tables,save,calls}=await fixture(t);
 const source='COACH-'+input.id;
 tables.payments.push({id:rid(810),fields:{'Source payment ID':source,'Payment context':'Another receipt'}});
 await assert.rejects(save(input),/PAYMENT_LEDGER_CHANGED/);
 tables.payments.pop();
 tables.allocations.push({id:rid(811),fields:{'Allocation ID':source+'-'+rid(999)}});
 await assert.rejects(save(input),/PAYMENT_LEDGER_CHANGED/);
 assert.equal(calls.filter(c=>c.operation==='write').length,0);
});

test('a freshly written allocation whose booking rollup settles on the next read confirms within the same save',async t=>{
 const {input,db,tables,calls,service,save}=await fixture(t);
 const list=db.list;
 let checks=0;
 db.list=async(table,fields,formula)=>{
  const rows=await list(table,fields,formula);
  if(table==='bookings'&&formula&&tables.allocations.length&&++checks===1)rows[0].fields['Due now CAD']=32.5;
  return rows;
 };
 const result=await save(input);
 assert.equal(checks,2);assert.equal(result.saved,true);
 assert.deepEqual(result.balanceSnapshot.rows.map(row=>row.amountDue),[20.5]);
 assert.deepEqual(calls.filter(c=>c.operation==='write').map(c=>c.table),['payments','allocations']);
 assert.equal(service.pending().length,0);
});

test('a missing applied amount keeps the receipt pending until the same payment can be confirmed',async t=>{
 const {input,db,tables,calls,service,save}=await fixture(t);
 const list=db.list;
 db.list=async(table,fields,formula)=>{
  const rows=await list(table,fields,formula);
  if(table==='allocations'&&formula&&rows.length)delete rows[0].fields['Applied CAD'];
  return rows;
 };
 await assert.rejects(save(input),/PAYMENT_PENDING/);
 assert.equal(calls.filter(c=>c.table==='allocations'&&c.formula).length,2);
 assert.deepEqual(calls.filter(c=>c.operation==='write').map(c=>c.table),['payments','allocations']);
 assert.equal(service.pending().length,1);
 db.list=list;
 assert.equal((await save({id:input.id})).saved,true);
 assert.equal(tables.payments.length,1);
 assert.equal(tables.allocations.length,2);
});

test('transfer lookup rejects legacy references while allowing a different transfer with a similar reference',async t=>{
 const {input,tables,save,calls}=await fixture(t);
 const wire={...input,method:'E-transfer',reference:'ABC123456'};
 for(const fields of [{'Payment reference':'  abc123456 '},{'Source payment ID':'interac-abc123456'},{'Evidence reference':'Interac: abc123456.'}]){
  tables.payments.push({id:rid(804),fields});
  await assert.rejects(save(wire),/PAYMENT_ALREADY_EXISTS/);
  tables.payments.pop();
 }
 tables.payments.push({id:rid(805),fields:{'Evidence reference':'Interac ABC1234567'}});
 assert.equal((await save(wire)).saved,true);
 assert.equal(calls.filter(c=>c.table==='payments'&&c.formula?.startsWith('FIND(')).length,4);
});
test('cash overpayment preserves full receipt and owner through an interrupted retry; sibling splits stay unassigned',async t=>{
 for(const split of [false,true]){
  const {input,tables,save,fail}=await fixture(t);
  input.items=split?input.items:[input.items[0]];
  input.receivedCents=5000;
  fail();
  await assert.rejects(save(input));
  const result=await save(input);
  await save(input);
  assert.equal(tables.payments.length,1);
  assert.equal(tables.payments[0].fields['Amount CAD'],50);
  assert.deepEqual(tables.payments[0].fields['Credit owner'],split?undefined:[rid(20)]);
  assert.equal(tables.allocations.length,split?2:1);
  assert.equal(result.paymentConfirmation.amountCents,5000);
 }
});
