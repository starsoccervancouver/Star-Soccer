const urls={
 families:'tbldgg7nkOSbisXTA',players:'tblvGmg4TgTzKzxx9',bookings:'tblVsKHnBZMlxYavr',
 attendance:'tbliDdm4ZHEtbZM31',draftLog:'tblptlE64qfzG2i01',payments:'tblF3FEKz8Bza5CEJ'
};
const link=(table,id)=>'https://airtable.com/appnaG94HQpEaRios/'+urls[table]+'/'+id;
const only=ids=>Array.isArray(ids)&&ids.length===1?ids[0]:null;
const namedTest=name=>/\b(fictional|qa|ss-test)\b/i.test(name||'');
const gmailLink=id=>'https://mail.google.com/mail/u/?authuser=starsoccervancouver%40gmail.com#all/'+id;
export const reviewPrefix='owner-review:v1:';
const get=(state,kind,id)=>state.get(reviewPrefix+kind+':'+id);
export const receiptEligible=p=>p.Verification==='Verified'&&p.Direction==='Incoming'&&p.Method==='E-transfer';

export function reviewWorkspace(data,notices,state){
 const sessionById=new Map(data.sessions.map(r=>[r.id,r.fields]));

 const hidden=Object.fromEntries(Object.keys(data).map(k=>[k,new Set()]));
 const tests=[];
 const families=[...data.families];
 for(const [key,entry] of state){
  if(!key.startsWith(reviewPrefix+'test:')||entry.value!=='marked')continue;
  const id=key.slice((reviewPrefix+'test:').length);
  if(!families.some(r=>r.id===id))families.push({id,fields:{Family:entry.name||id},removed:true});
 }
 for(const {id,fields:f,removed} of families){
  const saved=get(state,'test',id),explicit=/\bSS-TEST-[A-Z0-9-]+\b/i.test(f.Family||'');
  if(!saved&&!namedTest(f.Family))continue;
  const marked=saved?saved.value==='marked':explicit;
  const runId='SS-TEST-'+id;
  const records=[],ids={};
  function include(table,rows,label){
   ids[table]=new Set(rows.map(r=>r.id));
   for(const r of rows){
    if(marked)hidden[table].add(r.id);
    if(urls[table])records.push({table,id:r.id,label:label(r.fields)||r.id,link:link(table,r.id),testId:runId});
   }
  }
  include('families',removed?[]:[{id,fields:f}],r=>r.Family);
  include('players',data.players.filter(r=>only(r.fields.Family)===id||!r.fields.Family?.length&&saved?.ids?.players?.includes(r.id)),r=>r.Player);
  include('bookings',data.bookings.filter(({id:bid,fields:b})=>only(b.Family)===id||!b.Family?.length&&(ids.players.has(only(b.Player))||!b.Player?.length&&saved?.ids?.bookings?.includes(bid))),r=>r['Booking reference']);
  include('attendance',data.attendance.filter(({id:aid,fields:a})=>(ids.players.has(only(a.Player))||!a.Player?.length&&(ids.bookings.has(only(a.Booking))||saved?.ids?.attendance?.includes(aid)))&&(!a.Booking?.length||ids.bookings.has(only(a.Booking)))),r=>r['Session date']);
  include('draftLog',data.draftLog.filter(({fields:r})=>ids.bookings.has(String(r['Email key']).replace(/^Confirmation:/,''))||ids.bookings.has(String(r['Source record']).split('/').pop())||saved?.ids?.bookings?.includes(String(r['Source record']).split('/').pop())),r=>r['Email kind']+' · '+r.Status);
  if(marked){
   const ownPayments=data.payments.filter(r=>only(r.fields.Family)===id&&data.allocations.filter(a=>a.fields.Payment?.includes(r.id)).every(a=>ids.bookings.has(only(a.fields.Booking))));
   for(const r of ownPayments)hidden.payments.add(r.id);
   for(const r of data.allocations)if(hidden.payments.has(only(r.fields.Payment))&&ids.bookings.has(only(r.fields.Booking)))hidden.allocations.add(r.id);
   for(const r of data.registrations)if(only(r.fields.Family)===id)hidden.registrations.add(r.id);
   for(const s of data.sessions){
    const seats=data.attendance.filter(r=>r.fields.Session?.includes(s.id));
    if(namedTest(s.fields.Session)&&seats.length&&seats.every(r=>ids.attendance.has(r.id)))hidden.sessions.add(s.id);
   }
  }
  tests.push({id,runId,name:f.Family,marked,records,revision:saved?.revision||0});
 }
 const clean=Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v.filter(r=>!hidden[k].has(r.id))]));
 const camps=[];
 for(const {id,fields:b} of clean.bookings){
  if(b['Booking status']!=='Cancelled'||b['Booking type']!=='Camp package')continue;
  const seats=clean.attendance.filter(r=>only(r.fields.Booking)===id)
   .map(r=>({row:r,session:sessionById.get(only(r.fields.Session))})).filter(x=>x.session);
  const active=seats.filter(x=>x.row.fields['Coverage state']==='Active');
  const confirmed=clean.registrations.some(r=>only(r.fields.Booking)===id&&r.fields.Status==='Confirmed');
  if(!active.length&&!confirmed)continue;
  const saved=get(state,'camp',id);
  const weeks=new Set(seats.map(x=>/^winter-(christmas|boxing)-(?:am|pm):/.exec(x.session['Source session ID']||'')?.[1]).filter(Boolean));
  const linkedAfternoons=new Set(seats.filter(({session:s})=>/\bafternoon\b/i.test(s.Session||'')||/^\s*(?:12|[1-5])(?::[0-5]\d)?\s*p\.?m/i.test(s.Time||'')).map(x=>x.session));
  const dates=[...new Set(clean.sessions.filter(({fields:s})=>s['Session status']!=='Cancelled'&&(linkedAfternoons.has(s)||weeks.has(/^winter-(christmas|boxing)-pm:/.exec(s['Source session ID']||'')?.[1]))).map(r=>r.fields.Date).filter(Boolean))].sort();
  camps.push({id,link:link('bookings',id),name:b['Booking reference']||id,active:active.length,confirmed,dates,selected:saved?.value||[],revision:saved?.revision||0});
 }
 const receipts=clean.payments.filter(r=>receiptEligible(r.fields)).map(({id,fields:p})=>({id,amount:p['Amount CAD']??null,label:[p['Payment date'],p['Payment reference']||id,data.families.find(r=>r.id===only(p.Family))?.fields.Family,p['Amount CAD']!=null?'CAD '+p['Amount CAD']:'Amount unknown'].filter(Boolean).join(' · '),link:link('payments',id)}));
 const mailIds=new Set(notices||[]),payments=[];
 for(const {fields:f} of clean.intake){
  const id=f['Message ID'],saved=get(state,'payment',id);
  if(!/^[a-f0-9]{10,32}$/.test(id)||!mailIds.has(id)||(!saved&&(!/^Historical notice\b/i.test(f['Next action']||'')||['Ignore','Duplicate','Matched'].includes(f.Review))))continue;
  const hits=clean.payments.filter(({fields:p})=>['Source payment ID','Evidence reference','Payment reference'].some(k=>String(p[k]||'').toLowerCase().split(/[^a-z0-9]+/).includes(id)));
  if(hits.length===1&&!saved)continue;
  const receipt=receipts.find(r=>r.id===saved?.receiptId);
  payments.push({id,date:f['Received date'],amount:f['Candidate amount CAD']??null,link:gmailLink(id),value:saved?.value==='link'&&!receipt?'review':saved?.value||'review',receiptId:receipt?.id||null,revision:saved?.revision||0});
 }
 return {clean,hidden,controls:{payments,receipts,camps,tests}};
}

function manifest(row,previous={}){
 const ids={...previous};
 for(const {table,id} of row.records)ids[table]=[...new Set([...(ids[table]||[]),id])].sort();
 return ids;
}

// Remember discovered links so a partially cleaned run is still identifiable.
export async function rememberTestLinks(storage,rows,state){
 for(const row of rows.filter(r=>r.marked)){
  const key=reviewPrefix+'test:'+row.id,seen=state.get(key);
  if(seen&&JSON.stringify(manifest(row,seen.ids))===JSON.stringify(seen.ids))continue;
  await storage.transaction(async tx=>{
   const current=await tx.get(key);
   if(current&&current.value!=='marked')return;
   await tx.put(key,{value:'marked',revision:0,...current,name:row.name,ids:manifest(row,current?.ids)});
  });
 }
}
export async function recordDecision(storage,input,controls,actor){
 const {kind,id,value,receiptId,revision}=input;
 const rows={payment:controls.payments,test:controls.tests,camp:controls.camps}[kind];
 const row=Array.isArray(rows)&&rows.find(r=>r.id===id);
 if(!row||!Number.isInteger(revision))throw Error('Review item changed. Refresh the report.');
 let choice=value,receipt=null;
 if(kind==='payment'){
  if(!['link','accounted','review'].includes(value))throw Error('Invalid payment decision');
  if(value==='link'){
   if(!controls.receipts.some(r=>r.id===receiptId&&(row.amount==null||r.amount===row.amount)))throw Error('Choose a verified incoming Interac receipt');
   receipt=receiptId;
  }
 }else if(kind==='test'){
  if(!['marked','unmarked'].includes(value))throw Error('Invalid test marker');
 }else{
  if(!Array.isArray(value)||value.some(d=>!row.dates.includes(d))||!value.length)throw Error('Select one or more available afternoons');
  choice=[...new Set(value)].sort();
 }
 const key=reviewPrefix+kind+':'+id;
 return storage.transaction(async tx=>{
  const old=await tx.get(key);
  if(old&&JSON.stringify(choice)===JSON.stringify(old.value)&&receipt===(old.receiptId||null))return {saved:true};
  if((old?.revision||0)!==revision)throw Error('Review item changed. Refresh the report.');
  await tx.put(key,{...(kind==='test'?{name:row.name,ids:manifest(row,old?.ids)}:{}),value:choice,receiptId:receipt,actor,updated:new Date().toISOString(),revision:revision+1});
  return {saved:true};
 });
}

export async function attachReceiptNotice(ledger, receiptId, event){
 if(!/^rec[A-Za-z0-9]{14}$/.test(receiptId)||event?.type!=='payment'||event.verified!==true||
  !/^[a-f0-9]{16}$/i.test(event.id)||!/^[a-z0-9]{6,24}$/i.test(event.ref)||!Number.isFinite(event.amount)||event.amount<=0)
  throw Error('Verify the deposited Interac message first');
 const key='INTERAC-'+event.ref.toUpperCase(),message=event.id.toUpperCase();
 const fields=['Payment reference','Source payment ID','Evidence reference','Amount CAD','Method','Direction','Verification','Verified by'];
 const rows=await ledger.list('payments',fields);
 const matches=rows.filter(({fields:p})=>[p['Payment reference'],p['Source payment ID']].some(value=>String(value||'').toUpperCase()===key));
 const receipt=matches[0],p=receipt?.fields;
 if(matches.length!==1||receipt.id!==receiptId||!receiptEligible(p)||!p['Verified by']||!Number.isFinite(p['Amount CAD'])||
  Math.round(p['Amount CAD']*100)!==Math.round(event.amount*100))throw Error('The verified receipt does not uniquely match this transfer');
 const tokens=value=>String(value||'').toUpperCase().split(/[^A-Z0-9]+/);
 if(rows.some(r=>r.id!==receiptId&&['Evidence reference','Source payment ID','Payment reference'].some(f=>tokens(r.fields[f]).includes(message))))
  throw Error('The Gmail message is already linked to another receipt');
 const evidence=String(p['Evidence reference']||'');
 const linked=[...evidence.matchAll(/\bGmail ([a-f0-9]{12,32})\b/gi)].map(m=>m[1].toUpperCase());
 if(linked.some(id=>id!==message))throw Error('This receipt already has a different Gmail notice');
 if(linked.includes(message))return {saved:true,changed:false};
 await ledger.save('payments',{'Evidence reference':[evidence,'Gmail '+event.id.toLowerCase()+'; Interac '+event.ref].filter(Boolean).join('\n')},{id:receiptId});
 return {saved:true,changed:true};
}
