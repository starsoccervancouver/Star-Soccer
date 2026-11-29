const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const rid=n=>'rec'+String(n).padStart(14,'0');
async function fixture(t,original=[32.5,28],future=new Map()){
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
  return structuredClone(rows.map(({id,fields:values})=>({id,fields:Object.fromEntries(fields.filter(key=>key in values).map(key=>[key,values[key]]))})));
 },async save(table,fields,options){
  calls.push({operation:'write',table,count:1});
  return write(table,fields,options);
 },async saveMany(table,records,options){
  calls.push({operation:'write',table,count:records.length});
  assert.ok(records.length<=10);
  return records.map(fields=>write(table,fields,options));
 }};
 function write(table,fields,options){
  let r=tables[table].find(r=>options.id?r.id===options.id:r.fields[options.key]===fields[options.key]);
  if(!r){r={id:rid(seq++),fields:{}};tables[table].push(r);}
  Object.assign(r.fields,fields);
  if(table==='allocations'){
   const booking=tables.bookings.find(b=>b.id===fields.Booking[0]),payment=tables.payments.find(p=>p.id===fields.Payment[0]);
   r.fields['Applied CAD']=booking.fields['Family reference']&&booking.fields['Family reference']===payment.fields['Family reference']?fields['Amount CAD']:0;
   const receipt=tables.payments.find(p=>p.id===fields.Payment[0]);receipt.fields['Payment Allocations']=tables.allocations.filter(a=>a.fields.Payment[0]===receipt.id).map(a=>a.id);
   for(const [i,b] of tables.bookings.entries()){
    const paid=tables.allocations.filter(a=>a.fields.Booking[0]===b.id).reduce((v,a)=>v+a.fields['Applied CAD'],0);
    b.fields['Due now CAD']=Math.max(0,original[i]-paid);
    if(future.has(i))Object.assign(b.fields,{'Verified applied CAD':paid,'Balance CAD':future.get(i).earned-paid});
   }
   if(fault){fault=false;throw Error('response lost');}
  }
  return structuredClone(r);
 }
 const books=async payment=>{
  const report=await readPaymentBooks(db.list,new Date('2026-11-22'),'UTC',payment);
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
 return {service,tables,input,calls,db,fail:()=>{fault=true;},save:v=>service.save('owner@example.test',v)};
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
 assert.equal((await save({id:command.id})).allocationSaved,true);
 assert.equal((await save(command)).alreadySaved,true);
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
 assert.deepEqual(await save(input),{saved:true,alreadySaved:true,confirmedAt:recovered.balanceSnapshot.checkedAt});
 assert.deepEqual(service.pending(),[]);assert.equal(tables.payments.length,1);assert.equal(tables.allocations.length,2);
 assert.deepEqual(tables.bookings.map(b=>b.fields['Due now CAD']),[0,20.5]);
 const receipt=tables.payments[0].fields;assert.equal(receipt['Payment date'],input.date);assert.equal(receipt['Amount CAD'],40);assert.equal(receipt.Method,'Cash');assert.deepEqual(receipt.Family,[input.familyId]);
});
test('the save returns the verified remainder and preserves other families for Overview',async t=>{
 const {tables,input,save}=await fixture(t);
 tables.bookings[1].fields.Family=[rid(2)];
 const payment={...input,items:[{bookingId:rid(10),dueCents:3250,applyCents:250}]};
 const partial=await save(payment);
 assert.deepEqual(partial.balanceSnapshot.rows.map(r=>[r.familyId,r.amountDue,r.amountPaid]),[[rid(1),30,2.5],[rid(2),28,0]]);
 const settled=await save({...payment,id:randomUUID(),items:[{bookingId:rid(10),dueCents:3000,applyCents:3000}]});
 assert.deepEqual(settled.balanceSnapshot.rows.map(r=>[r.familyId,r.amountDue]),[[rid(2),28]]);
 assert.deepEqual(await save(payment),{saved:true,alreadySaved:true,confirmedAt:partial.balanceSnapshot.checkedAt});
 assert.equal(tables.payments.length,2);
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
 await Promise.all([save({id:input.id}),save(input)]);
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

test('bulk payments stay within Airtable limits and verify every booking across chunks',async t=>{
 const {input,tables,save,calls}=await fixture(t,Array(101).fill(1));
 const items=tables.bookings.map(b=>({bookingId:b.id,dueCents:100,applyCents:100}));
 const result=await save({...input,items});
 assert.equal(result.saved,true);
 assert.deepEqual(result.balanceSnapshot.rows,[]);
 assert.deepEqual(calls.filter(c=>c.table==='allocations'&&c.operation==='write').map(c=>c.count),[...Array(10).fill(10),1]);
 assert.equal(calls.filter(c=>c.table==='bookings'&&c.formula).length,4);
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

test('a missing applied amount keeps the receipt pending until the same payment can be confirmed',async t=>{
 const {input,db,tables,service,save}=await fixture(t);
 const list=db.list;
 db.list=async(table,fields,formula)=>{
  const rows=await list(table,fields,formula);
  if(table==='allocations'&&formula&&rows.length)delete rows[0].fields['Applied CAD'];
  return rows;
 };
 await assert.rejects(save(input),/PAYMENT_PENDING/);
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
