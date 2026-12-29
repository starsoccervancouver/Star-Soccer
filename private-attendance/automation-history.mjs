import {notesFromRow,parentNoteField} from './parent-email-notes.mjs';
import {claimStates,claimPaymentIds} from './payment-claim.mjs';
import {instant} from './correspondence-timing.mjs';
import {noticeMatches} from './deposit-match.mjs';

const kinds={intake:'Email Intake',registrations:'Website Registrations',bookings:'Bookings',
 payments:'Payments',allocations:'Payment Allocations',draftLog:'Email Draft Log'};
const columns = {
 intake:['Message ID','Sender','Subject','Received date','Kind','Review','Family','Candidate amount CAD','Gmail draft ID','Reply workflow','Gmail thread ID',parentNoteField],
 registrations:['Booking','Source Gmail ID','Received at','Parent email','Reference','Status','Confirmation Gmail ID'],
 bookings:['Booking reference','Booking status','Family','Player','Start date'],
 payments:['Evidence reference','Payment reference','Amount CAD','Verification','Payment date','Booking','Direction','Method','Source payment ID','Family'],
 allocations:['Booking','Payment','Review status','Amount CAD','Applied CAD'],
 draftLog:['Email key','Email kind','Gmail draft ID','Gmail thread ID','Sent Gmail ID','Status','Review detail','Recipient']
};
const add=(map,key,row)=>{
 if(!map.has(key))map.set(key,[]);
 map.get(key).push(row);
};
const elapsed=(from,to)=>from&&to&&Date.parse(to)>=Date.parse(from)?Date.parse(to)-Date.parse(from):null;
const one=items=>items.length===1?items[0]:null;
const mailId=id=>typeof id==='string'&&/^[a-f0-9]{10,32}$/i.test(id);
const lower=value=>String(value||'').toLowerCase();
export const campRetryTarget=(messageId,reference)=>mailId(messageId)&&typeof reference==='string'&&/^SS-(?:CAMP|DAY)-[A-Z0-9-]{4,80}$/.test(reference);
// A preflight review has no Gmail claim. Keep the original intake retry
// available even if a scheduled draft check noticed the hold first.
const unclaimed=({fields:f})=>f.Status==='Review'&&!f.Recipient&&!f['Gmail draft ID']&&!f['Gmail thread ID']&&!f['Sent Gmail ID'];

// History offers a single-message retry, never authority to draft. The mailbox
// worker must still authenticate the original and recheck Gmail and the ledger.
function campRetry(data,origin){
 const m=origin?.fields;
 if(m?.Kind!=='Registration candidate'||m.Review!=='Needs clarification'||m.Source!=='Star Soccer Gmail'||
    m.Sender!=='noreply@formspree.io'||m['Gmail draft ID']||m['Reply workflow']||origin.timing?.sentId)return;
 const messageId=m['Message ID'],reference=m['Web client reference'];
 if(!campRetryTarget(messageId,reference))return;
 const sameRef=value=>lower(value)===lower(reference);
 if(data.intake.some(x=>x!==origin&&sameRef(x.fields['Web client reference'])))return;
 const regs=data.registrations.filter(({fields:f})=>sameRef(f.Reference)||lower(f['Source Gmail ID'])===lower(messageId));
 const reg=one(regs)?.fields;
 if(regs.length&&(!reg||reg.Reference!==reference||reg['Source Gmail ID']!==messageId||
    !['Needs review','Processing','Expected'].includes(reg.Status)||reg['Confirmation Gmail ID']||regs[0].timing?.sentId))return;
 const bookings=data.bookings.filter(({id,fields:f})=>reg?.Booking?.includes(id)||sameRef(f['Booking reference'])||
  lower(f['Source booking ID'])==='gmail-camp:'+lower(reference));
 if(bookings.length>1||reg?.Booking?.length>1||reg?.Booking?.length&&!bookings.length)return;
 const booking=one(bookings);
 if(booking&&(booking.fields['Booking status']!=='Accepted'||booking.fields['Booking reference']!==reference||
    data.draftLog.some(log=>!unclaimed(log)&&(log.fields['Email key']==='Confirmation:'+booking.id||
     log.fields['Email kind']==='Confirmation'&&log.fields['Source record']===booking.id))))return;
 return {messageId,reference};
}

// Native detail uses the existing ledger projection and reverse links. Only
// a deliberate text search visits all rows. A foreign key returns no rows.
function nativeData({records,nativeIds,activity},record,paymentLinks){
 const data={},seen={};
 for(const key of Object.keys(kinds)){data[key]=[];seen[key]=new Set();}
 function include(key,id){
  const table=kinds[key],fields=records.get(table)?.get(id);
  if(!fields||seen[key].has(id))return;
  seen[key].add(id);
  const native=nativeIds.get(table).get(id);
  const row={id,native,fields,timing:activity.times.get(native)||{}};
  data[key].push(row);
  return row;
 }
 if(!record){
  for(const [key,table] of Object.entries(kinds))for(const id of records.get(table)?.keys()||[])include(key,id);
  return data;
 }
 const {kind}=record,id=activity.sources.get(record.id)||record.id;
 const target=include(kind,id);
 if(!target)return data;
 data.target=target;
 const rows=(key,index,id)=>(index.get(id)||[]).map(k=>include(key,k)).filter(Boolean);
 if(kind==='bookings'){
  rows('draftLog',activity.logs,'Confirmation:'+id);
  for(const reg of rows('registrations',activity.registrations,id))rows('intake',activity.messages,lower(reg.fields['Source Gmail ID']));
 }else{
  rows('draftLog',activity.logs,'Receipt:'+id);
  const ids=new Set(claimPaymentIds(target.fields));
  for(const [gmail,payment] of paymentLinks)if(payment===id)ids.add(gmail);
  for(const message of ids){
   rows('intake',activity.messages,message);
   // Include any conflicting evidence when determining current status.
   rows('payments',activity.claims,message);
   if(paymentLinks.has(message))include('payments',paymentLinks.get(message));
  }
  for(const a of rows('allocations',activity.allocations,id))for(const bid of a.fields.Booking||[])include('bookings',bid);
  for(const bid of target.fields.Booking||[])include('bookings',bid);
 }
 return data;
}

function timeline(row,kind,origins,log,registration){
 const original=one(origins),times=row?.timing||{},draft=log?.timing||(!row&&original?.timing)||{};
 const arrivalAt=instant(original?.timing?.arrivalAt)||instant(registration?.fields['Received at']);
 const payment=kind==='payments';
 const start=payment?times.verifiedAt:times.acceptedAt;
 const draftAt=draft.firstDraftAt;
 const sentId=log?.fields['Sent Gmail ID']||registration?.fields['Confirmation Gmail ID']||(!row&&draft.sentId);
 const sent=[draft,registration?.timing].find(t=>sentId&&t?.sentId===sentId&&t.sentAt)||
  [draft,registration?.timing].find(t=>sentId&&t?.sentId===sentId)||{};
 const deposit=payment&&row.fields.Method==='E-transfer'&&row.fields.Direction==='Incoming';
 const startLabel=payment?(deposit?'Deposit verified':'Payment verified'):'Booking accepted';
 const draftEnd=draftAt||draft.draftObservedAt;
 return {
  deposit,
  stamps:[
   ['Gmail arrival',arrivalAt],
   ['Intake recorded',original?.timing?.recognizedAt||registration?.timing?.recognizedAt],
   ...(payment?[['Payment recorded',times.recognizedAt]]:[]),
   ...(row?[[startLabel+' in ledger',start]]:[]),
   ['First draft created in Gmail',draftAt],
   ['Draft creation observed',draft.draftObservedAt],
   ['Gmail Sent message',sent.sentAt],
   ['Send verified in Coach Desk',sent.sentObservedAt]
  ].map(([label,value])=>({label,at:instant(value)||null})),
  durations:(row?['Arrival',startLabel]:['Arrival']).map((label,i)=>({
   label:label+' to '+(!draftAt&&draftEnd?'observed draft creation':'first draft'),ms:elapsed(i?start:arrivalAt,draftEnd)
  }))
 };
}

// A manual Coach Desk receipt can predate a link by Gmail ID. For an
// exact owner lookup only, re-authenticate the notice and project the link
// without writing a receipt, a decision or even an intake annotation.
async function resolveNotice(id,data,readDeposit,links){
 const intake=one(data.intake.filter(r=>lower(r.fields['Message ID'])===id));
 if(intake?.fields.Kind!=='Payment claim'||['Ignore','Duplicate'].includes(intake.fields.Review)||
    data.payments.some(r=>claimPaymentIds(r.fields).includes(id)))return;
 let event;
 try{event=await readDeposit({messageId:id});}
 catch{return 'Gmail verification unavailable. Retry the exact message ID before recording a payment.';}
 if(!event?.verified||event.type!=='payment'||event.id!==id||!/^[a-z0-9]{6,24}$/i.test(event.ref||''))return;
 const matches=data.payments.filter(r=>noticeMatches(r.fields,event));
 if(!matches.length)return;
 const row=one(matches),p=row?.fields;
 const key='INTERAC-'+event.ref.toUpperCase();
 if(!row||p.Verification!=='Verified'||p.Direction!=='Incoming'||p.Method!=='E-transfer'||
    ![p['Payment reference'],p['Source payment ID']].some(v=>String(v||'').trim().toUpperCase()===key)||
    [p['Payment reference'],p['Source payment ID']].some(v=>/^INTERAC-/i.test(v||'')&&String(v).trim().toUpperCase()!==key)||
    !(event.amount>0)||p['Amount CAD']!==event.amount||intake.fields['Candidate amount CAD']!==event.amount||
    claimPaymentIds(p).length||[...links.values()].includes(row.id)||
    intake.fields.Family?.length&&one(intake.fields.Family)!==one(p.Family||[])){
   return 'Interac reference has conflicting receipt evidence. Check the existing payment before recording another.';
 }
 links.set(id,row.id);
 return 'Matched by verified Interac reference. Read-only lookup.';
}

export async function searchAutomationHistory(ledger,query,source='Airtable',{projection,record,decisions=new Map(),readDeposit}={}){
 const term=lower(query).trim();
 if(!record&&(term.length<3||term.length>200))throw Error('Invalid history search');
 if(record&&(!projection||!['bookings','payments'].includes(record.kind)))throw Error('Invalid history record');
 const paymentLinks=new Map(),accounted=new Set(),reopened=new Set();
 for(const [key,choice] of decisions){
  const gmail=key.slice('owner-review:v1:payment:'.length);
  if(!mailId(gmail))continue;
  if(choice.value==='link'&&choice.receiptId)paymentLinks.set(lower(gmail),choice.receiptId);
  if(choice.value==='accounted')accounted.add(lower(gmail));
  if(choice.value==='review')reopened.add(lower(gmail));
 }
 const data=projection?nativeData(projection,record,paymentLinks):{};
 if(!projection)for(const [table,fields] of Object.entries(columns))data[table]=await ledger.list(table,fields);
 if(record&&!data.target)return {total:0,results:[]};
 const lookup=projection&&!record&&mailId(term)&&readDeposit&&!accounted.has(term)&&!reopened.has(term)&&!paymentLinks.has(term)
  ?await resolveNotice(term,data,readDeposit,paymentLinks):null;
 const claims=claimStates({...data,paymentLinks});
 const messages=new Map(),registrations=new Map(),drafts=new Map(),allocated=new Map(),linkedClaims=new Map();
 for(const r of data.intake)add(messages,lower(r.fields['Message ID']),r);
 for(const r of data.registrations)for(const id of r.fields.Booking||[])add(registrations,id,r);
 for(const r of data.draftLog)add(drafts,r.fields['Email key'],r);
 for(const r of data.allocations)for(const id of r.fields.Payment||[])add(allocated,id,r);
 for(const [id,payment] of paymentLinks)add(linkedClaims,payment,id);
 const bookings=new Map(data.bookings.map(r=>[r.id,r]));
 const usedMail=new Set(),usedLogs=new Set(),results=[];
 let total=0;
 function entry({title,records,lines,ids,logs=[],kind,row,registration,related=[]}){
  const links=[],origins=[];
  for(const id of new Set(ids.filter(Boolean).map(lower))){
   usedMail.add(id);
   const matches=messages.get(id)||[];
   origins.push(...matches);
   for(const {fields:m} of matches){
    records.push(m.Sender,m.Subject);
    lines.push(['Gmail received',m.Subject].filter(Boolean).join(' · '));
    if(!one(matches)?.timing?.arrivalAt&&m['Received date'])lines.push('Recorded date · '+m['Received date']);
    const claim=claims.get(id);
    lines.push([source+' intake'+(claim?' (original)':''),m.Kind,m.Review].filter(Boolean).join(' · '));
    if(projection&&m.Kind==='Registration candidate'){
     records.push(m['Web client reference']);
     if(m.Review==='Needs clarification'&&m['Next action'])lines.push('Next action · '+m['Next action']);
    }
    if(claim){
     if(lookup&&term===id)lines.push(lookup);
     if(accounted.has(id))lines.push('Owner decision · Accounted for');
     else if(reopened.has(id))lines.push('Owner reopened review · '+claim.status);
     else if(!lookup||term!==id||paymentLinks.has(id))lines.push((claim.resolved?'Resolved · ':'Current status · ')+claim.status);
     if(!claim.paymentId&&m['Next action'])lines.push('Next action · '+m['Next action']);
    }
    if(!['Ignore','Duplicate'].includes(m.Review))for(const note of notesFromRow(m[parentNoteField])){
     lines.push('Parent note · '+note.text);
     if(note.message!==id)links.push({id:note.message,label:'Parent reply'});
    }
   }
   links.push({id,label:'Original email'});
  }
  for(const log of logs){
   usedLogs.add(log.id);
   const f=log.fields;
   records.push(f.Recipient,f['Email key'],f['Gmail draft ID'],f['Gmail thread ID']);
   lines.push([f['Email kind'],f.Status,f.Recipient,f['Review detail']==='—'?'':f['Review detail']].filter(Boolean).join(' · '));
   const failure=log.timing?.senderFailure;
   if(failure?.at&&failure.detail!==f['Review detail']){
    const at=new Intl.DateTimeFormat('en-CA',{dateStyle:'medium',timeStyle:'medium',timeZone:'America/Vancouver'}).format(new Date(failure.at));
    lines.push('Earlier hold · '+at+' Vancouver · '+failure.detail);
   }
   if(f['Gmail draft ID'])lines.push('Recorded Gmail draft ID · '+f['Gmail draft ID']);
   if(f['Gmail thread ID']&&f.Status==='Draft')links.push({id:f['Gmail thread ID'],label:'Draft thread'});
   if(f['Sent Gmail ID'])links.push({id:f['Sent Gmail ID'],label:'Sent email'});
  }
  const confirmation=registration?.fields['Confirmation Gmail ID'];
  if(confirmation&&!links.some(l=>l.id===confirmation))links.push({label:'Recorded confirmation',id:confirmation});
  const reply=!row&&one(origins);
  const replyDraft=reply?.fields?.['Gmail draft ID'];
  if(replyDraft){
   lines.push([reply.fields['Reply workflow'],'Recorded Gmail draft ID · '+replyDraft].filter(Boolean).join(' · '));
   if(reply.timing?.sentId)links.push({label:'Sent email',id:reply.timing.sentId});
   else if(reply.fields['Reply workflow']==='Awaiting approval')links.push({label:'Draft thread',id:reply.timing?.draftThread||reply.fields['Gmail thread ID']});
  }
  if(!replyDraft&&reply?.fields?.Kind==='Question'&&reply.fields['Reply workflow']==='Needs review'){
   const reason=String(reply.fields['Next action']||'').split('\n').find(s=>s.startsWith('Inquiry reply draft:'));
   if(reason)lines.push(reason);
  }
  if(!logs.length&&!confirmation&&!replyDraft)lines.push('No linked draft or send record found.');
  if(!record&&![title,...records,...lines,...links.map(l=>l.id)].some(v=>lower(v).includes(term)))return;
  total++;
  if(results.length>=50)return;
  const targets=[...(row?[{row,label:kind==='payments'?'Payment':'Booking'}]:[]),...related]
   .filter(x=>x.row?.native).map(x=>({id:x.row.native,label:x.label}));
  const timing=timeline(row,kind,origins,one(logs),registration);
  const retry=projection&&!record&&kind!=='payments'&&logs.every(unclaimed)&&campRetry(data,one(origins));
  results.push({title,lines,links:links.filter(l=>mailId(l.id)),targets,timing,...(retry?{retryCampPlacement:retry}:{})});
 }
 for(const r of data.payments){
  if(record&&r!==data.target)continue;
  const f=r.fields,ids=[...claimPaymentIds(f),...(linkedClaims.get(r.id)||[])];
  const linked=new Set([...(f.Booking||[]),...(allocated.get(r.id)||[]).flatMap(a=>a.fields.Booking||[])]);
  const related=[...linked].map(id=>({row:bookings.get(id),label:'Booking · '+(bookings.get(id)?.fields['Booking reference']||id)}));
  const recipients=[...linked].flatMap(id=>registrations.get(id)||[]).map(x=>x.fields['Parent email']);
  entry({row:r,kind:'payments',title:'Payment · '+(f['Payment reference']||r.id),records:[r.id,...linked,...recipients,f['Source payment ID']],
   lines:[[source+' payment',f['Payment date'],f.Verification,f['Amount CAD']!=null?'CAD '+f['Amount CAD']:'Amount unavailable'].filter(Boolean).join(' · '),...related.map(x=>x.label)],
   ids,logs:drafts.get('Receipt:'+r.id),related});
 }
 for(const r of data.bookings){
  if(record&&r!==data.target)continue;
  const regs=registrations.get(r.id)||[];
  entry({row:r,kind:'bookings',title:'Booking · '+(r.fields['Booking reference']||r.id),records:[r.id,...regs.map(x=>x.fields['Parent email'])],
   lines:[source+' booking · '+(r.fields['Booking status']||'Status unavailable'),...regs.map(x=>['Registration',x.fields.Reference,x.fields.Status].filter(Boolean).join(' · '))],
   ids:regs.map(x=>x.fields['Source Gmail ID']),logs:drafts.get('Confirmation:'+r.id),registration:one(regs)});
 }
 if(!record){
  for(const r of data.registrations.filter(x=>!x.fields.Booking?.length))entry({title:'Registration · '+(r.fields.Reference||r.id),records:[r.fields['Parent email']],lines:[source+' registration · '+(r.fields.Status||'Status unavailable'),'No linked booking.'],ids:[r.fields['Source Gmail ID']],registration:r});
  for(const r of data.intake)if(!usedMail.has(lower(r.fields['Message ID'])))entry({title:'Email · '+(r.fields.Subject||r.id),records:[r.id],lines:[],ids:[r.fields['Message ID']]});
  for(const r of data.draftLog)if(!usedLogs.has(r.id))entry({title:r.fields['Email kind']||'Email automation',records:[r.id],lines:[],ids:[],logs:[r]});
 }
 return {total,results};
}
