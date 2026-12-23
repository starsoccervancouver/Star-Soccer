import {collectibleBooking,confirmedPayerBalance,playerPaymentReference,recentPaymentRows,unpaidSessionRows} from './session-books.mjs';
import {deny} from './coach-store.mjs';
import {retireAllocation,wasReturnedToReceipt} from './receipt-returns.mjs';

const recordId=/^rec[A-Za-z0-9]{14}$/;
const commandId=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const cents=v=>Number.isFinite(v)?Math.round(v*100):null;
const one=(links,id)=>Array.isArray(links)&&links.length===1&&links[0]===id;
const familyMatches=(links,id)=>id?one(links,id):!links?.length;
const payerMatches=(row,payer)=>payer.playerId?!row.familyId&&row.playerId===payer.playerId:row.familyId===payer.familyId;
const conflict=()=>deny('PAYMENT_LEDGER_CHANGED',409);
const validCents=v=>Number.isSafeInteger(v)&&v>0;
const bookingFields=['Family','Player','Family reference','Booking status','Charge review','Charge CAD','Balance CAD','Verified applied CAD','Due now CAD','Payment Allocations'];
const receiptFields=['Source payment ID','Payment reference','Evidence reference','Payment date','Direction','Method','Verification','Family','Family reference','Amount CAD','Payment context','Payment Allocations','Players associated (not allocation)','Credit owner'];
const originalReceiptFields=[...receiptFields,'Training portion CAD','Thank-you gift CAD'];
const allocationFields=['Allocation ID','Payment','Booking','Amount CAD','Applied CAD','Review status'];

export function validateBookingPayment(input,today){
 if(typeof input.id!=='string'||!commandId.test(input.id))deny('INVALID_PAYMENT',400);
 const {familyId,playerId,date,method,reference,items,receivedCents}=input;
 if(receivedCents!==undefined&&(!validCents(receivedCents)||input.receiptId!==undefined||!familyId))deny('INVALID_PAYMENT',400);
 const target=familyId!==undefined?{familyId}:{playerId};
 if((familyId!==undefined&&playerId!==undefined)||typeof (familyId??playerId)!=='string'||!recordId.test(familyId??playerId))deny('INVALID_PAYMENT',400);
 if(input.returnCents!==undefined){
  const {fromBookingId,fromCents,receiptId,returnCents}=input;
  if(typeof fromBookingId!=='string'||!recordId.test(fromBookingId)||typeof receiptId!=='string'||!recordId.test(receiptId)||
   !validCents(fromCents)||!validCents(returnCents)||returnCents>fromCents||[items,date,method,reference,input.unappliedCents].some(v=>v!==undefined))deny('INVALID_PAYMENT',400);
  return {...target,receiptId,fromBookingId,fromCents,returnCents};
 }
 if(!Array.isArray(items)||!items.length||items.some(i=>!i||i.timing!==undefined&&i.timing!=='advance'||typeof i.bookingId!=='string'||!recordId.test(i.bookingId)||!validCents(i.applyCents)||!validCents(i.dueCents)||i.applyCents>i.dueCents)||
  new Set(items.map(i=>i.bookingId)).size!==items.length||!validCents(items.reduce((n,i)=>n+i.applyCents,0)))deny('INVALID_PAYMENT',400);
 const split=items.map(({bookingId,dueCents,applyCents,timing})=>({bookingId,dueCents,applyCents,...(timing?{timing}:{})}));
 if(input.fromBookingId!==undefined||input.fromCents!==undefined){
  if(typeof input.fromBookingId!=='string'||!recordId.test(input.fromBookingId)||typeof input.receiptId!=='string'||!recordId.test(input.receiptId)||
   !validCents(input.fromCents)||items.length!==1||items[0].bookingId===input.fromBookingId||items[0].applyCents>input.fromCents||
   [method,date,reference,input.unappliedCents].some(v=>v!==undefined))deny('INVALID_PAYMENT',400);
  return {...target,receiptId:input.receiptId,fromBookingId:input.fromBookingId,fromCents:input.fromCents,items:split};
 }
 if(input.receiptId!==undefined){
  if(typeof input.receiptId!=='string'||!recordId.test(input.receiptId)||!validCents(input.unappliedCents)||
   items.reduce((sum,i)=>sum+i.applyCents,0)>input.unappliedCents||[method,date,reference].some(v=>v!==undefined))deny('INVALID_PAYMENT',400);
  return {...target,receiptId:input.receiptId,unappliedCents:input.unappliedCents,items:split};
 }
 if(input.unappliedCents!==undefined||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>today||
  !['Cash','E-transfer'].includes(method)||typeof reference!=='string'||(method==='Cash'?reference!=='':!(/^[A-Z0-9]{6,24}$/).test(reference)))deny('INVALID_PAYMENT',400);
 if(receivedCents!==undefined&&receivedCents<split.reduce((sum,item)=>sum+item.applyCents,0))deny('INVALID_PAYMENT',400);
 return {...target,date,method,reference,items:split,...(receivedCents!==undefined?{receivedCents}:{})};
}

function availableCents(row,item,credit=false){
 if(item.timing==='advance'){
  if(!['session','booking'].includes(row.scope)||!['upcoming','package','due'].includes(row.status))return null;
  return row.amountUpcoming>0?cents(row.amountOutstanding):cents(row.advanceAvailable);
 }
 if(collectibleBooking(row)&&row.status==='due'||(credit||row.bookingType==='Camp package')&&row.scope==='booking'&&row.status==='package')return cents(row.amountDue);
 return null;
}
function matchesBalance(fields,item,posted){
 const applied=posted?item.applyCents:0,due=cents(fields['Due now CAD']);
 if(item.timing!=='advance')return due===item.dueCents-applied;
 const paid=cents(fields['Verified applied CAD']??(!fields['Payment Allocations']?.length?0:null));
 const fee=cents(fields['Charge CAD']);
 if(paid!==item.paidBefore+applied||due!==Math.max(0,item.dueBefore-applied))return false;
 // Attendance can still have zero earned charges. Its advance is capped by the agreed fee.
 const available=item.feeBased?(fee===null?null:fee-paid):cents(fields['Balance CAD']);
 return available===item.dueCents-applied;
}

// Each original allocation has a known starting and ending state. A partial move can
// also be between its debit and credit if an Airtable response was interrupted.
function prepareMove(report,p,receipt){
 const from=report.preflight.bookings.get(p.fromBookingId);
 const fromPaid=cents(from?.['Verified applied CAD']),fromBalance=cents(from?.['Balance CAD']);
 if(from?.Player?.length!==1||!familyMatches(from.Family,p.familyId)||p.playerId&&!one(from.Player,p.playerId)||
   from['Family reference']!==report.preflight.original['Family reference']||fromPaid<p.fromCents||fromBalance===null||
   cents(receipt.allocations.find(a=>a.bookingId===p.fromBookingId)?.amount)!==p.fromCents||report.preflight.moveKeys.length)conflict();
 let remaining=p.returnCents??p.items[0].applyCents;
 const lines=report.preflight.receiptAllocations.map(({id,fields:a})=>({id,bookingId:a.Booking[0],amount:cents(a['Applied CAD'])}))
  .sort((a,b)=>a.id.localeCompare(b.id));
 for(const line of lines){
  if(line.bookingId!==p.fromBookingId||!remaining)continue;
  line.take=Math.min(line.amount,remaining);remaining-=line.take;
  if(p.returnCents&&line.take===line.amount){
   const a=report.preflight.returnRows.get(line.id);
   line.paymentRef=a['Payment reference']||p.receiptId;line.bookingRef=a['Booking reference']||p.fromBookingId;
  }
 }
 if(remaining)conflict();
 return {lines,fromPaid,fromBalance,fromPlayer:from.Player[0],unassigned:cents(receipt.unapplied)};
}

function receiptMoveState(report,plan){
 const {preflight}=report,item=plan.items[0],move=plan.move;
 const receipt=report.receipts.find(r=>r.id===plan.receiptId&&payerMatches(r,plan)),f=preflight.original;
 if(!report.allocationEligible||!receipt||receipt.method!==plan.method||cents(receipt.amount)!==plan.training||
   cents(f['Amount CAD'])!==plan.gross||(f['Payment date']||null)!==plan.originalDate||f['Family reference']!==plan.familyRef)conflict();
 const origin=preflight.bookings.get(plan.fromBookingId),target=item&&preflight.bookings.get(item.bookingId);
 if(!origin||!one(origin.Player,move.fromPlayer)||!familyMatches(origin.Family,plan.familyId)||origin['Family reference']!==plan.familyRef)conflict();
 if(!plan.returnCents&&(!target||!one(target.Player,item.playerId)||!familyMatches(target.Family,plan.familyId)||
   (target['Family reference']?target['Family reference']!==plan.familyRef:target['Payment Allocations']?.length)||
   !['Accepted','Completed'].includes(target['Booking status'])||target['Charge review']!=='Agreed'))conflict();
 const splitKey=plan.source+'-split',current=new Map(preflight.receiptAllocations.map(a=>[a.id,a.fields]));
 const split=preflight.moveKeys[0];
 if(preflight.moveKeys.length>1||split&&!current.has(split.id))conflict();
 const pending=[];
 let debited=0,credited=0,splitAmount=0,retired=0;
 for(const line of move.lines){
  const a=current.get(line.id),booking=a?.Booking?.[0],amount=cents(a?.['Applied CAD']);
  if(!a&&plan.returnCents&&line.take===line.amount){
   const prior=preflight.returnRows.get(line.id);
   if(!wasReturnedToReceipt(prior,plan.receiptId)||cents(prior['Amount CAD'])!==line.amount||
    cents(prior['Applied CAD'])!==0||prior['Payment reference']!==line.paymentRef||prior['Booking reference']!==line.bookingRef||
    origin['Payment Allocations']?.includes(line.id))conflict();
   retired++;debited+=line.take;continue;
  }
  if(!a||!preflight.bookings.get(booking)?.['Payment Allocations']?.includes(line.id))conflict();
  if(!line.take){
   if(booking!==line.bookingId||amount!==line.amount)conflict();
  }else if(booking===plan.fromBookingId&&amount===line.amount){
   pending.push(line);
  }else if(item&&line.take===line.amount&&booking===item.bookingId&&amount===line.amount){
   debited+=line.take;credited+=line.take;
  }else if(line.take<line.amount&&booking===plan.fromBookingId&&amount===line.amount-line.take){
   debited+=line.take;
  }else conflict();
  if(!plan.returnCents&&line.take&&line.take<line.amount)splitAmount=line.take;
 }
 if(current.size+retired!==move.lines.length+Number(!!split))conflict();
 if(split){
  if(!splitAmount||!one(split.fields.Booking,item.bookingId)||cents(split.fields['Applied CAD'])!==splitAmount||
   !target['Payment Allocations']?.includes(split.id))conflict();
  credited+=splitAmount;
 }
 if(credited>debited||cents(receipt.unapplied)!==move.unassigned+debited-credited||
  cents(origin['Verified applied CAD']??(origin['Payment Allocations']?.length?null:0))!==move.fromPaid-debited||cents(origin['Balance CAD'])!==move.fromBalance+debited)conflict();
 if(plan.returnCents)return {pending,splitAmount:0};
 if(cents(target['Verified applied CAD']??0)!==item.paidBefore+credited||!matchesBalance(target,{...item,applyCents:credited},true))conflict();
 if(credited<plan.total){
  const row=report.rows.find(r=>r.bookingId===item.bookingId&&payerMatches(r,plan));
  if(!row||availableCents(row,item,true)!==item.dueCents-credited)conflict();
 }
 return {pending,splitKey,splitAmount:split?0:splitAmount,needsReference:!target['Family reference']};
}

function matchesReceipt(record,plan){
 const f=record.fields;
 return recordId.test(record.id)&&f['Source payment ID']===plan.source&&f['Payment context']==='Coach Desk receipt '+plan.id&&
  f['Family reference']===plan.familyRef&&familyMatches(f.Family,plan.familyId)&&(!plan.playerId||one(f['Players associated (not allocation)'],plan.playerId))&&
  f.Method===plan.method&&f.Direction==='Incoming'&&f.Verification==='Verified'&&f['Payment date']===plan.date&&cents(f['Amount CAD'])===(plan.receivedCents??plan.total)&&(!plan.creditOwner||one(f['Credit owner'],plan.creditOwner));
}
function receiptSummary(plan){
 if(!recordId.test(plan.confirmedReceiptId))return undefined;
 return {receiptId:plan.confirmedReceiptId,...(plan.familyId?{familyId:plan.familyId}:{playerId:plan.playerId}),
  payerName:plan.name,amountCents:plan.receivedCents??plan.total,date:plan.date,method:plan.method,recordedAt:plan.receiptRecordedAt??plan.confirmedAt};
}
function paymentConfirmation(plan){
 return {...(receiptSummary(plan)||{payerName:plan.name,amountCents:plan.receivedCents??plan.total}),...plan.confirmedBalance};
}

// commit() has checked both the allocations and the resulting Airtable balances.
// Apply those absolute balances to the display rows from the same payment's ledger read.
function overviewAfterPayment(report,plan){
 if(!report)return null;
 if(plan.items.some(item=>item.timing==='advance')&&report.rows.some(row=>row.status==='review'&&payerMatches(row,plan)))return null;
 const rows=unpaidSessionRows(report),items=new Map(plan.items.map(item=>[item.bookingId,item])),seen=new Set();
 for(const row of rows){
  const item=items.get(row.bookingId);
  if(!item)continue;
  const originalDue=item.timing==='advance'?item.dueBefore:item.dueCents;
  const remaining=Math.max(0,originalDue-item.applyCents);
  if(!payerMatches(row,plan)||row.playerId!==item.playerId)return null;
  const before=cents(row.amountDue);
  if(before!==originalDue&&before!==remaining)return null;
  if(Number.isFinite(row.amountPaid))row.amountPaid=item.timing==='advance'?(item.paidBefore+item.applyCents)/100:(cents(row.amountPaid)+before-remaining)/100;
  row.amountDue=remaining/100;
  seen.add(row.bookingId);
 }
 if(plan.items.some(item=>(item.timing==='advance'?item.dueBefore:item.dueCents)>item.applyCents&&!seen.has(item.bookingId)))return null;
 return {rows:rows.filter(row=>row.amountDue>0),checkedAt:plan.confirmedAt,recentPayments:recentPaymentRows(report.receipts,receiptSummary(plan))};
}

export function createBookingPayments({store,db,books,today}){
 store.run('CREATE TABLE IF NOT EXISTS booking_payment_commands(id TEXT PRIMARY KEY,actor TEXT NOT NULL,family TEXT NOT NULL,source TEXT NOT NULL UNIQUE,payload TEXT NOT NULL,plan TEXT NOT NULL,started INTEGER NOT NULL DEFAULT 0,done INTEGER NOT NULL DEFAULT 0)');
 const find=(table,fields,key,value)=>db.list(table,fields,"{"+key+"}='"+value+"'");
 async function readIds(table,fields,ids){
  const records=new Map();
  for(let start=0;start<ids.length;start+=100){
   const part=ids.slice(start,start+100);
   if(part.some(id=>!recordId.test(id)))conflict();
   const matches=part.map(id=>"RECORD_ID()='"+id+"'");
   const rows=await db.list(table,fields,matches.length===1?matches[0]:'OR('+matches.join(',')+')');
   for(const row of rows)records.set(row.id,row.fields);
   if(rows.length!==part.length||part.some(id=>!records.has(id)))conflict();
  }
  return records;
 }
 const readBookings=items=>readIds('bookings',bookingFields,items.map(i=>i.bookingId));
 const originalReceipt=async id=>({id,fields:(await readIds('payments',originalReceiptFields,[id])).get(id)});
 async function checkCredit(plan,receipt,commandRows,after=false){
  const f=receipt.fields,gross=cents(f['Amount CAD']),gift=cents(f['Thank-you gift CAD']??0);
  const training=f['Training portion CAD']==null?gross-gift:cents(f['Training portion CAD']);
  if(receipt.id!==plan.receiptId||!familyMatches(f.Family,plan.familyId)||plan.playerId&&!one(f['Players associated (not allocation)'],plan.playerId)||f.Direction!=='Incoming'||f.Verification!=='Verified'||
   f.Method!==plan.method||(f['Payment date']||null)!==plan.originalDate||gross!==plan.gross||training!==plan.training||
   !validCents(gross)||!validCents(training)||gift===null||gift<0||training+gift>gross||
   (f['Family reference']?f['Family reference']!==plan.familyRef:!!f['Payment Allocations']?.length))conflict();
  const links=f['Payment Allocations']||[];
  if(new Set(links).size!==links.length)conflict();
  const linked=await readIds('allocations',allocationFields,links);
  const own=new Set(commandRows.map(a=>a.id));
  if(commandRows.some(a=>!linked.has(a.id)))deny('PAYMENT_PENDING',503);
  let existing=0,posted=0;
  for(const [id,a] of linked){
   const amount=cents(a['Applied CAD']);
   if(!one(a.Payment,receipt.id)||a.Booking?.length!==1||a['Review status']!=='Verified allocation'||!validCents(amount)||cents(a['Amount CAD'])!==amount){
    if(own.has(id))deny('PAYMENT_PENDING',503);
    conflict();
   }
   if(own.has(id))posted+=amount;else existing+=amount;
  }
  if(training-existing!==plan.unappliedCents||posted>plan.total)conflict();
  if(after&&posted!==plan.total)deny('PAYMENT_PENDING',503);
 }
 async function allocationOptions({familyId,playerId,receiptId,fromBookingId}){
  const payer={familyId,playerId};
  if((familyId!==undefined&&playerId!==undefined)||typeof (familyId??playerId)!=='string'||!recordId.test(familyId??playerId)||
   typeof receiptId!=='string'||!recordId.test(receiptId)||fromBookingId!==undefined&&(typeof fromBookingId!=='string'||!recordId.test(fromBookingId)))deny('INVALID_PAYMENT',400);
  const report=await books({source:'OPTIONS',items:[],...payer,receiptId,fromBookingId});
  const receipt=report.receipts.find(r=>r.id===receiptId&&payerMatches(r,payer));
  const fromCents=cents(receipt?.allocations.find(a=>a.bookingId===fromBookingId)?.amount);
  if(!report.allocationEligible||!receipt||(fromBookingId?!fromCents:!receipt.unapplied))conflict();
  const ref=report.preflight.original?.['Family reference'];
  const rows=report.rows.filter(row=>{
   const b=report.preflight.bookings.get(row.bookingId);
   return (!receipt.creditPlayerId||fromBookingId||row.playerId===receipt.creditPlayerId)&&row.bookingId!==fromBookingId&&payerMatches(row,payer)&&b&&familyMatches(b.Family,familyId)&&one(b.Player,row.playerId)&&
    (!ref||!b['Family reference']||b['Family reference']===ref)&&(b['Family reference']||!b['Payment Allocations']?.length)&&
    (availableCents(row,{},true)>0||availableCents(row,{timing:'advance'})>0);
  });
  rows.sort((a,b)=>Number(b.amountDue>0)-Number(a.amountDue>0)||String(a.date||'9999').localeCompare(String(b.date||'9999')));
  return fromBookingId?{rows,fromCents}:{rows,unappliedCents:cents(receipt.unapplied)};
 }
 const readAllocations=source=>db.list('allocations',allocationFields,"LEFT({Allocation ID},"+(source.length+1)+")='"+source+"-'");
 async function checkTransfer(reference,source){
  const fields=['Source payment ID','Payment reference','Evidence reference'];
  // Narrow the Airtable search first, then require an exact reference or evidence token.
  const contains="FIND('"+reference+"',UPPER("+fields.map(f=>'{'+f+'}').join("&' '&")+"))>0";
  const records=await db.list('payments',fields,contains);
  if(records.some(({fields:f})=>[f['Source payment ID'],f['Payment reference']].some(v=>[source,reference].includes(String(v||'').trim().toUpperCase()))||
    (String(f['Evidence reference']||'').toUpperCase().match(/[A-Z0-9]+/g)||[]).includes(reference)))deny('PAYMENT_ALREADY_EXISTS',409);
 }
 const pending=()=>store.all('SELECT id,plan FROM booking_payment_commands WHERE done=0').map(({id,plan})=>{
  const p=JSON.parse(plan);return {id,...(p.playerId?{playerId:p.playerId}:{familyId:p.familyId}),name:p.name,amount:p.total/100};
 });
 async function commitMove(plan){
  const read=()=>books(plan);
  const before=await read(),{pending,splitKey,splitAmount,needsReference}=receiptMoveState(before,plan);
  if(!pending.length&&!splitAmount)return;
  const item=plan.items[0];
  store.run('UPDATE booking_payment_commands SET started=1 WHERE id=?',plan.id);
  if(needsReference)await db.save('bookings',{'Family reference':plan.familyRef},{id:item.bookingId});
  for(const line of pending){
   let fields={'Amount CAD':(line.amount-line.take)/100};
   if(line.take===line.amount)fields=plan.returnCents?retireAllocation(line,plan.receiptId,before.preflight.returnRows.get(line.id).Notes):{Booking:[item.bookingId]};
   await db.save('allocations',fields,{id:line.id});
  }
  if(splitAmount)await db.save('allocations',{'Allocation ID':splitKey,Payment:[plan.receiptId],Booking:[item.bookingId],
   'Amount CAD':splitAmount/100,'Review status':'Verified allocation'},{key:'Allocation ID'});
  const final=receiptMoveState(await read(),plan);
  if(final.pending.length||final.splitAmount)deny('PAYMENT_PENDING',503);
 }
 async function commit(plan,retry,report){
  const {source,familyId,familyRef,items,total}=plan;
  const preflight=report?.preflight;
  const received=plan.receiptId?[await originalReceipt(plan.receiptId)]:preflight?.receiptExists===false?[]:await find('payments',receiptFields,'Source payment ID',source);
  if(received.length>1)conflict();
  let receipt=received[0];
  const memo='Coach Desk receipt '+plan.id;
  if(receipt&&!plan.receiptId&&!matchesReceipt(receipt,plan))conflict();
  if(retry&&!receipt){
   report=await books();
   if(!items.every(i=>report.rows.some(r=>payerMatches(r,plan)&&r.bookingId===i.bookingId&&availableCents(r,i)===i.dueCents)))conflict();
   if(plan.method==='E-transfer')await checkTransfer(plan.reference,source);
  }else if(retry&&!plan.receiptId){
   // Receipt recovery can still finish if the optional Overview read is unavailable.
   try{report=await books();}catch{}
  }
  const allocations=preflight?.allocationsExist===false?[]:await readAllocations(source);
  const expected=new Set(items.map(i=>source+'-'+i.bookingId));
  if(allocations.some(a=>!expected.has(a.fields['Allocation ID']))||
    !plan.receiptId&&receipt?.fields['Payment Allocations']?.some(id=>!allocations.some(a=>a.id===id)))conflict();
  if(plan.receiptId){
   await checkCredit(plan,receipt,allocations);
   if(retry&&allocations.length<items.length){
    const fresh=await books({familyId,playerId:plan.playerId,receiptId:plan.receiptId,source,items});
    const posted=new Set(allocations.map(a=>a.fields['Allocation ID']));
    if(!fresh.allocationEligible||!items.every(i=>posted.has(source+'-'+i.bookingId)||fresh.rows.some(r=>payerMatches(r,plan)&&r.bookingId===i.bookingId&&availableCents(r,i,true)===i.dueCents)))conflict();
   }
  }
  const targets=[],current=await readBookings(items);
  for(const item of items){
   const f=current.get(item.bookingId),id=source+'-'+item.bookingId;
   const existing=allocations.filter(a=>a.fields['Allocation ID']===id);
   if(!familyMatches(f.Family,familyId)||!one(f.Player,item.playerId)||!['Accepted','Completed'].includes(f['Booking status'])||f['Charge review']!=='Agreed'||
    (f['Family reference']?f['Family reference']!==familyRef:f['Payment Allocations']?.length)||existing.length>1)conflict();
   if(existing.length){
    const a=existing[0].fields;
    if(!receipt||!one(a.Payment,receipt.id)||!one(a.Booking,item.bookingId)||a['Review status']!=='Verified allocation'||cents(a['Amount CAD'])!==item.applyCents)conflict();
   }else if(!matchesBalance(f,item,false))conflict();
   targets.push({item,id,existing:existing.length>0,reference:f['Family reference']});
  }
  store.run('UPDATE booking_payment_commands SET started=1 WHERE id=?',plan.id);
  if(plan.receiptId){
   if(!receipt.fields['Family reference'])await db.save('payments',{'Family reference':familyRef},{id:plan.receiptId});
  }else if(!receipt)receipt=await db.save('payments',{'Source payment ID':source,'Payment reference':source,'Amount CAD':(plan.receivedCents??total)/100,...(plan.creditOwner?{'Credit owner':[plan.creditOwner]}:{}),Direction:'Incoming',Method:plan.method,Verification:'Verified',
   ...(familyId?{Family:[familyId]}:{'Players associated (not allocation)':[plan.playerId]}),'Family reference':familyRef,'Payment date':plan.date,'Verified by':plan.actor,'Evidence reference':plan.reference||memo,'Payment context':memo},{key:'Source payment ID'});
  if(!plan.receiptId&&!matchesReceipt(receipt,plan))conflict();
  const newTargets=targets.filter(target=>!target.existing);
  const missingReferences=newTargets.filter(target=>!target.reference).map(target=>target.item.bookingId);
  for(let start=0;start<missingReferences.length;start+=10){
   await db.updateExisting('bookings',missingReferences.slice(start,start+10),{'Family reference':familyRef});
  }
  const toAllocate=newTargets.map(({id,item})=>({'Allocation ID':id,Payment:[receipt.id],Booking:[item.bookingId],
   'Amount CAD':item.applyCents/100,'Review status':'Verified allocation'}));
  for(let start=0;start<toAllocate.length;start+=10){
   await db.saveMany('allocations',toAllocate.slice(start,start+10),{key:'Allocation ID'});
  }
  async function verifiedBalances(){
   const [saved,posted,remaining]=await Promise.all([
    plan.receiptId?originalReceipt(plan.receiptId).then(row=>[row]):find('payments',receiptFields,'Source payment ID',source),
    readAllocations(source),readBookings(items)
   ]);
   if(saved.length!==1||saved[0].id!==receipt.id)conflict();
   if(!plan.receiptId&&!matchesReceipt(saved[0],plan))conflict();
   const byId=new Map(posted.map(row=>[row.fields['Allocation ID'],row]));
   const linked=new Set(saved[0].fields['Payment Allocations']||[]);
   if(posted.length!==items.length||!plan.receiptId&&linked.size!==items.length||posted.some(row=>!linked.has(row.id)))return false;
   if(plan.receiptId)await checkCredit(plan,saved[0],posted,true);
   for(const {item,id} of targets){
    const a=byId.get(id)?.fields;
    if(!a||!one(a.Payment,receipt.id)||!one(a.Booking,item.bookingId)||a['Review status']!=='Verified allocation'||
     cents(a['Amount CAD'])!==item.applyCents)deny('PAYMENT_PENDING',503);
    if(cents(a['Applied CAD'])!==item.applyCents||!matchesBalance(remaining.get(item.bookingId),item,true))return false;
   }
   return true;
  }
  if(!await verifiedBalances()){
   // Airtable can acknowledge the allocations before their linked balances and formulas settle.
   // A new receipt gets one additional readback here without replaying any of its writes.
   if(plan.receiptId||!toAllocate.length||!await verifiedBalances())deny('PAYMENT_PENDING',503);
  }
  if(!plan.receiptId){
   plan.confirmedReceiptId=receipt.id;
   const recordedAt=Date.parse(receipt.createdTime);
   if(Number.isFinite(recordedAt))plan.receiptRecordedAt=recordedAt;
  }
  return report;
 }
 async function save(actor,input){
  if(typeof input.id!=='string'||!commandId.test(input.id))deny('INVALID_PAYMENT',400);
  const old=store.get('SELECT * FROM booking_payment_commands WHERE id=?',input.id);
  const resume=Object.keys(input).length===1;
  const payload=resume?null:JSON.stringify(validateBookingPayment(input,today()));
  if(old&&(actor!==old.actor||(!resume&&payload!==old.payload)))deny('PAYMENT_CONFLICT',409);
  if(resume&&!old)deny('PAYMENT_CONFLICT',409);
  if(old?.done){
   const saved=JSON.parse(old.plan);
   if(!saved.receiptId&&!recordId.test(saved.confirmedReceiptId)){
    // Older completed commands did not journal the Airtable receipt ID. Recover the link independently of the saved payment.
    const receipts=await find('payments',receiptFields,'Source payment ID',saved.source).catch(()=>[]);
    if(receipts.length===1&&matchesReceipt(receipts[0],saved)){
     saved.confirmedReceiptId=receipts[0].id;
     const recordedAt=Date.parse(receipts[0].createdTime);
     if(Number.isFinite(recordedAt))saved.receiptRecordedAt=recordedAt;
     store.run('UPDATE booking_payment_commands SET plan=? WHERE id=? AND done=1',JSON.stringify(saved),input.id);
    }
   }
   return {saved:true,alreadySaved:true,confirmedAt:saved.confirmedAt,...(saved.receiptId?{allocationSaved:true}:{
    payer:saved.familyId?{familyId:saved.familyId}:{playerId:saved.playerId},paymentConfirmation:paymentConfirmation(saved)})};
  }
  let plan,report;
  if(old)plan=JSON.parse(old.plan);
  else{
   const p=JSON.parse(payload),payerKey=p.familyId||playerPaymentReference(p.playerId);
   if(store.get('SELECT id FROM booking_payment_commands WHERE family=? AND done=0',payerKey))deny('PAYMENT_PENDING',409);
   const source=p.returnCents?'RETURN-'+input.id:p.fromBookingId?'MOVE-'+input.id:p.receiptId?'ALLOC-'+input.id:p.method==='Cash'?'COACH-'+input.id:'INTERAC-'+p.reference;
   if(p.method==='E-transfer'&&store.get('SELECT id FROM booking_payment_commands WHERE source=?',source))deny('PAYMENT_ALREADY_EXISTS',409);
   report=await books({...p,source});
   const {rows}=report,items=[],references=new Set();
   let original;
   if(p.receiptId){
    const receipt=report.receipts.find(r=>r.id===p.receiptId&&payerMatches(r,p)),f=report.preflight.original;
    if(!report.allocationEligible||!receipt||!f||!p.fromBookingId&&cents(receipt.unapplied)!==p.unappliedCents)conflict();
    if(!p.fromBookingId&&receipt.creditPlayerId&&p.items.some(item=>!one(report.preflight.bookings.get(item.bookingId)?.Player,receipt.creditPlayerId)))conflict();
    original={gross:cents(f['Amount CAD']),training:cents(receipt.amount),method:receipt.method,originalDate:f['Payment date']||null};
    if(p.fromBookingId)original.move=prepareMove(report,p,receipt);
    if(f['Family reference'])references.add(f['Family reference']);
   }
   const sourceRow=p.returnCents&&rows.find(row=>row.bookingId===p.fromBookingId&&payerMatches(row,p));
   let name=sourceRow?.familyName||sourceRow?.playerName||(p.playerId?'Player':'Family');
   for(const item of p.items||[]){
    const row=rows.find(r=>r.bookingId===item.bookingId&&payerMatches(r,p));
    if(!row||availableCents(row,item,!!p.receiptId)!==item.dueCents)conflict();
    const f=report.preflight.bookings.get(item.bookingId);
    if(!f||!familyMatches(f.Family,p.familyId)||!one(f.Player,row.playerId)||(!f['Family reference']&&f['Payment Allocations']?.length))conflict();
    if(f['Family reference'])references.add(f['Family reference']);
    name=p.playerId?row.playerName||'Player':row.familyName||row.contact?.guardian||'Family';
    const advance=item.timing==='advance'?{paidBefore:cents(row.amountPaid),dueBefore:cents(row.amountDue),
     feeBased:!!row.advanceAvailable||!!row.prepayment&&f['Balance CAD']<=0}:{};
    if(item.timing==='advance'&&(advance.paidBefore===null||advance.dueBefore===null))conflict();
    items.push({...item,playerId:row.playerId,...(p.fromBookingId?{paidBefore:cents(row.amountPaid)}:{}),...advance});
   }
   if(references.size>1||(p.playerId&&references.size&&!references.has(payerKey)))conflict();
   if(p.method==='E-transfer')await checkTransfer(p.reference,source);
   const allocated=items.reduce((sum,item)=>sum+item.applyCents,0);
   const creditOwners=new Set(items.map(item=>item.playerId));
   const creditOwner=p.receivedCents>allocated&&creditOwners.size===1?[...creditOwners][0]:null;
   plan={...p,...original,creditOwner,id:input.id,actor,source,name,items,familyRef:p.playerId?payerKey:[...references][0]||name,total:p.returnCents??items.reduce((n,i)=>n+i.applyCents,0)};
   store.run('INSERT INTO booking_payment_commands(id,actor,family,source,payload,plan) VALUES(?,?,?,?,?,?)',input.id,actor,payerKey,source,payload,JSON.stringify(plan));
  }
  try{if(plan.move)await commitMove(plan);else report=await commit(plan,!!old,report);}
  catch(error){
   // A rejected preflight has no remote writes. Once a write was attempted, keep the original command for recovery.
   if(error.code==='PAYMENT_LEDGER_CHANGED'){
    if(plan.move&&store.get('SELECT id FROM booking_payment_commands WHERE id=? AND started=1',input.id))deny('PAYMENT_PENDING',503);
    store.run('DELETE FROM booking_payment_commands WHERE id=? AND started=0',input.id);
   }
   throw error;
  }
  plan.confirmedAt=Date.now();
  const balanceSnapshot=plan.receiptId?null:overviewAfterPayment(report,plan);
  if(balanceSnapshot)plan.confirmedBalance=confirmedPayerBalance(report.rows,plan,balanceSnapshot.rows,plan.items);
  store.run('UPDATE booking_payment_commands SET done=1,plan=? WHERE id=?',JSON.stringify(plan),input.id);
  // Matching existing money may release collection holds on other bookings. Refresh from the normal Books projection.
  if(plan.receiptId)return {saved:true,allocationSaved:true};
  return {saved:true,paymentConfirmation:paymentConfirmation(plan),...(balanceSnapshot?{balanceSnapshot:{...balanceSnapshot,pendingPayments:pending()}}:{})};
 }
 // Keep the balance check and its writes in order across concurrent owner submissions.
 let writes=Promise.resolve();
 return {pending,allocationOptions,save(actor,input){
  const attempt=writes.then(()=>save(actor,input));
  writes=attempt.catch(()=>{});
  return attempt;
 }};
}
