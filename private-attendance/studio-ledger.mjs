import {createRemoteJWKSet,jwtVerify} from 'jose';
import {airtableClient} from './gmail-ledger.mjs';
import {accepted,verified} from './draft-rules.mjs';
import {parentNoteAction,replayParentDetails} from './studio-parent-notes.mjs';
import {notesFromRow,parentNoteField} from './parent-email-notes.mjs';

export const studioLedgerPath='/workspace/api/studio-ledger';
const owner='romeo@starsoccer.ca';
const baseId='appnaG94HQpEaRios';
const googleKeys=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const googleIssuers=['https://accounts.google.com','accounts.google.com'];
const gmailId=/^[a-f0-9]{10,32}$/i;
const recordId=/^rec[a-zA-Z0-9]{14}$/;
const saneAmount=value=>Number.isFinite(value)&&value>=0?value:null;
const only=links=>Array.isArray(links)&&links.length===1&&recordId.test(links[0])?links[0]:null;
const sameFamily=(a,b)=>!!only(a?.Family)&&only(a.Family)===only(b?.Family);
const safeFields={parentName:'Parent name',playerName:'Player name',requestedTraining:'Requested training'};
const notePrefix='Studio inquiry note (review): ';
const pendingPrefix='studio:inquiry:';
const pendingLimit=64, pendingLifetime=86400000, retryInterval=120000;
const intakeFields=['Message ID','Kind','Review','Lead stage','Reply workflow','Source','Family','Bookings',
 'Body excerpt','Next action',parentNoteField,...Object.values(safeFields)];
const bookingFields=['Booking reference','Booking status','Booking type','Source booking ID','Owner approved confirmation',
 'Start date','Charge CAD','Charge review','Verified applied CAD','Balance CAD','First session','Family','Player','Payment Allocations'];
const paymentFields=['Direction','Verification','Method','Payment date','Amount CAD','Family','Evidence reference','Payment Allocations'];
const allocationFields=['Booking','Payment','Review status','Applied CAD','Amount CAD'];
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
const verifiedIncoming=f=>verified(f)&&!!only(f.Family)&&saneAmount(f['Amount CAD'])>0&&/^\d{4}-\d{2}-\d{2}$/.test(f['Payment date']||'');
const isAllocation=f=>only(f.Payment)&&only(f.Booking)&&f['Review status']==='Verified allocation'&&
 saneAmount(f['Applied CAD'])>0&&f['Applied CAD']===f['Amount CAD'];

async function recordsById(db,table,fields,ids){
 const unique=[...new Set(ids.filter(id=>recordId.test(id)))];
 if(!unique.length)return [];
 if(unique.length>25)throw Error('STUDIO_TOO_MANY_LINKS');
 const terms=unique.map(id=>`RECORD_ID()='${id}'`);
 return db.list(table,fields,terms.length===1?terms[0]:`OR(${terms.join(',')})`);
}

async function lookup(db,messageId,intake){
 const [registrations,funded]=await Promise.all([
  db.list('registrations',['Booking','Family','Player','Status','Source Gmail ID'],`{Source Gmail ID}='${messageId}'`),
  db.list('payments',paymentFields,`FIND('gmail ${messageId.toLowerCase()};',LOWER({Evidence reference}))>0`)
 ]);
 const entries=registrations.filter(({fields:f})=>f['Source Gmail ID']===messageId&&f.Status!=='Declined');
 const receipts=funded.filter(({fields:f})=>verifiedIncoming(f)&&new RegExp(`(?:^|\\n)Gmail ${messageId};`,'i').test(f['Evidence reference']||''));
 const families=new Set([only(intake?.fields.Family),...entries.map(r=>only(r.fields.Family)),...receipts.map(r=>only(r.fields.Family))].filter(Boolean));
 if(families.size>1||receipts.length>1)return {status:'ambiguous'};
 const receiptAllocations=await recordsById(db,'allocations',allocationFields,receipts.flatMap(r=>r.fields['Payment Allocations']||[]));
 const directAllocations=receiptAllocations.filter(({fields:f})=>only(f.Payment)===receipts[0]?.id&&isAllocation(f));
 const rows=await recordsById(db,'bookings',bookingFields,[...(intake?.fields.Bookings||[]),...entries.map(r=>only(r.fields.Booking)),
  ...directAllocations.map(r=>only(r.fields.Booking))]);
 const [family]=families;
 const matching=rows.filter(({id,fields:f})=>family&&only(f.Family)===family&&accepted(f)&&only(f.Player)&&
  ((intake?.fields.Bookings||[]).includes(id)||directAllocations.some(r=>only(r.fields.Booking)===id)||
   entries.some(r=>only(r.fields.Booking)===id&&only(r.fields.Player)===only(f.Player))));
 const bookingAllocations=await recordsById(db,'allocations',allocationFields,matching.flatMap(r=>r.fields['Payment Allocations']||[]));
 const relatedAllocations=bookingAllocations.filter(({fields:f})=>isAllocation(f)&&matching.some(r=>r.id===only(f.Booking)));
 const relatedPayments=await recordsById(db,'payments',paymentFields,relatedAllocations.map(r=>only(r.fields.Payment)).filter(id=>!receipts.some(r=>r.id===id)));
 const sessions=await recordsById(db,'sessions',['Session','Date','Time','Venue','Session status'],
  matching.map(r=>only(r.fields['First session'])));
 const bookings=matching.map(({fields:f})=>{
  const session=sessions.find(r=>r.id===only(f['First session']))?.fields;
  const chargeCAD=f['Charge review']==='Agreed'?saneAmount(f['Charge CAD']):null;
  const paidCAD=saneAmount(f['Verified applied CAD']);
  const rawBalance=saneAmount(f['Balance CAD']);
  const balanceCAD=chargeCAD!==null&&paidCAD!==null&&rawBalance!==null?rawBalance:null;
  return {reference:f['Booking reference']??null,status:f['Booking status'],type:f['Booking type']??null,
   date:f['Start date']??null,chargeCAD,paidCAD,balanceCAD,
   session:session&&['Confirmed','Planned'].includes(session['Session status'])&&session.Session&&session.Date&&session.Time&&session.Venue?
    {name:session.Session,date:session.Date,time:session.Time,venue:session.Venue}:null};
 });
 const allocations=[...new Map([...directAllocations,...relatedAllocations].map(r=>[r.id,r])).values()];
 const payments=[...receipts,...relatedPayments.filter(({fields:f})=>verifiedIncoming(f)&&only(f.Family)===family)].map(({id,fields:f})=>{
  const lines=allocations.filter(a=>only(a.fields.Payment)===id&&(f['Payment Allocations']||[]).includes(a.id)).flatMap(({fields:a})=>{
   const linked=rows.find(row=>row.id===only(a.Booking));
   return sameFamily(linked?.fields,f)&&linked.fields['Booking reference']?
    [{bookingReference:linked.fields['Booking reference'],amountCAD:a['Applied CAD']}]:[];
  });
  const reconciles=lines.reduce((sum,a)=>sum+Math.round(a.amountCAD*100),0)<=Math.round(f['Amount CAD']*100);
  return {date:f['Payment date'],amountCAD:f['Amount CAD'],method:f.Method,allocations:reconciles?lines:[]};
 });
 return {status:bookings.length||payments.length?'matched':'pending',intakeRecorded:!!intake,bookings,payments};
}

const clean=(s,limit)=>typeof s==='string'&&s.length<=limit?s.replace(/\s+/g,' ').trim():'';
const normalized=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
const evidenced=(source,value)=>(' '+normalized(source).replace(/[^\p{L}\p{N}]+/gu,' ')+' ')
 .includes(' '+normalized(value).replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ');
const privateContent=/(?:https?:|www\.|@|\b(?:passwor[dt]|passcode|security answer|bank account|credit card|routing number|sin number|medical|diagnos|prescription)\w*\b|(?:\d[(). +\-]*){7})/i;

function scrubInquiryDetails(details={}){
 const safe={};
 for(const key of Object.keys(safeFields)){
  const value=clean(details[key],120);
  if(value&&/\p{L}/u.test(value)&&!privateContent.test(value))safe[key]=value;
 }
 const notes=clean(details.notes,400);
 if(notes&&!privateContent.test(notes))safe.notes=notes;
 return safe;
}

function inquiryChanges(intake,details){
 const f=intake?.fields;
 if(f?.Kind!=='Question'||f.Source!=='Star Soccer Gmail'||!['New','Needs clarification'].includes(f.Review)||
    ['Registered','Closed','Contacted','Trial booked','Trial completed'].includes(f['Lead stage'])||
    ['No reply needed','Sent - confirmed'].includes(f['Reply workflow']))return {};
 const updates={},excerpt=f['Body excerpt']||'',safe=scrubInquiryDetails(details);
 for(const [key,name] of Object.entries(safeFields)){
  const value=safe[key];
  if(!f[name]&&value&&evidenced(excerpt,value))updates[name]=value;
 }
 const sourceAction=f['Next action']||'';
 const note=safe.notes;
 if(note&&excerpt&&!sourceAction.includes(notePrefix)&&!notesFromRow(f[parentNoteField]).some(n=>n.message===f['Message ID'])){
  updates['Next action']=[sourceAction,notePrefix+note].filter(Boolean).join('\n\n');
 }
 return updates;
}

export async function runStudioLedger(db,{messageId,operation,details={}}){
 const exact=(await db.list('intake',intakeFields,`{Message ID}='${messageId}'`))
  .filter(({fields:f})=>f['Message ID']===messageId);
 if(exact.length>1)return {status:'ambiguous'};
 const [intake]=exact;
 if(operation==='lookup')return lookup(db,messageId,intake);
 if(!intake)return {status:'pending'};
 const updates=inquiryChanges(intake,details),fields=Object.keys(updates);
 if(operation==='preview')return {status:'preview',fields};
 if(!fields.length)return {status:'unchanged',fields};
 await db.save('intake',updates,{id:intake.id});
 return {status:'saved',fields};
}

async function pendingInquiries(storage,now){
 const pending=await storage.list({prefix:pendingPrefix,limit:pendingLimit});
 const expired=[...pending].filter(([,entry])=>entry.expiresAt<=now).map(([key])=>key);
 if(expired.length){
  await storage.delete(expired);
  for(const key of expired)pending.delete(key);
 }
 return pending;
}

export async function deferStudioInquiry(storage,{messageId,details},now=Date.now()){
 const safe=scrubInquiryDetails(details);
 if(!Object.keys(safe).length)return {status:'unchanged',fields:[]};
 const key=pendingPrefix+messageId, pending=await pendingInquiries(storage,now), existing=pending.get(key);
 if(!existing&&pending.size>=pendingLimit)throw Error('STUDIO_INQUIRY_QUEUE_FULL');
 // Retried runs can supply a previously blank field. Preserve the first eligible value.
 const merged=existing?{...safe,...existing.details}:safe;
 await storage.put(key,existing?{...existing,details:merged}:{details:merged,attempts:0,nextAt:now,expiresAt:now+pendingLifetime});
 return {status:'pending'};
}

export async function deferParentDetails(storage,entry,now=Date.now()){
 const key=pendingPrefix+entry.source.id, pending=await pendingInquiries(storage,now);
 if(pending.get(key)?.parent)return;
 if(!pending.has(key)&&pending.size>=pendingLimit)throw Error('STUDIO_INQUIRY_QUEUE_FULL');
 await storage.put(key,{parent:entry,attempts:0,nextAt:now,expiresAt:now+pendingLifetime});
}

export async function replayStudioInquiries(storage,db,now=Date.now(),readSentIds){
 const pending=await pendingInquiries(storage,now);
 const due=[...pending].filter(([,entry])=>entry.nextAt<=now)
  .sort(([,a],[,b])=>a.nextAt-b.nextAt).slice(0,3);
 for(const [key,entry] of due){
  let result;
  try{
   result=entry.parent?await replayParentDetails(db,entry.parent,readSentIds):
    await runStudioLedger(db,{messageId:key.slice(pendingPrefix.length),operation:'enrich',details:entry.details});
  }catch{/* Keep this entry for a later cycle if the ledger is temporarily unavailable. */}
  if(result&&result.status!=='pending')await storage.delete(key);
  else await storage.put(key,{...entry,attempts:entry.attempts+1,nextAt:now+retryInterval*2**Math.min(entry.attempts,4)});
 }
}

export async function handleStudioLedger(request,env,verify=jwtVerify,openLedger=airtableClient,deferInquiry,parent,drafts,replies,native){
 const audience=env.STUDIO_LEDGER_AUDIENCE;
 if(!audience||!env.STUDIO_LEDGER_SUBJECT)return json({error:'STUDIO_BRIDGE_DISABLED'},404);
 if(request.method!=='POST'||new URL(request.url).search||!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||''))return json({error:'INVALID_REQUEST'},400);
 const auth=request.headers.get('Authorization')||'';
 if(!/^Bearer [\w.-]{20,8000}$/.test(auth))return json({error:'STUDIO_IDENTITY_REQUIRED'},401);
 try{
  const {payload}=await verify(auth.slice(7),googleKeys,{issuer:googleIssuers,audience,algorithms:['RS256'],requiredClaims:['exp','iat','sub']});
  if(payload.aud!==audience||payload.sub!==env.STUDIO_LEDGER_SUBJECT||payload.email_verified!==true||payload.email?.toLowerCase()!==owner)
   return json({error:'STUDIO_IDENTITY_REQUIRED'},403);
 }catch{return json({error:'STUDIO_IDENTITY_REQUIRED'},403);}
 let body;
 try{
  const text=await request.text();if(text.length>4096)return json({error:'INVALID_REQUEST'},413);
  body=JSON.parse(text);
 }catch{return json({error:'INVALID_REQUEST'},400);}
 if(body?.operation==='reply-check'||body?.operation==='reply-draft'){
  const write=body.operation==='reply-draft';
  if(typeof body.messageId!=='string'||!gmailId.test(body.messageId)||
     Object.keys(body).some(k=>!['messageId','operation',...(write?['replyBody']:[])].includes(k))||
     write&&(typeof body.replyBody!=='string'||!body.replyBody.trim()||body.replyBody.length>3000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body.replyBody)))return json({error:'INVALID_REQUEST'},400);
  if(!replies||env.LIVE_EMAIL_SENDS!=='false'||(native?native.correspondence!==true:env.LIVE_AIRTABLE_WRITES!=='true'))return json({error:'STUDIO_DRAFTS_DISABLED'},403);
  try{
   if(!native&&(JSON.parse(env.AIRTABLE_CONFIG).baseId!==baseId||!env.AIRTABLE_TOKEN))throw Error('WRONG_LEDGER');
   return json(await replies({operation:body.operation,messageId:body.messageId,...(write?{replyBody:body.replyBody.trim()}:{})}));
  }catch{return json({error:'STUDIO_INQUIRY_REPLY_UNAVAILABLE'},503);}
 }
 if(body?.operation==='draft-queue'||body?.operation==='draft-status'){
  if(Object.keys(body).length!==1)return json({error:'INVALID_REQUEST'},400);
  if(!drafts||env.LIVE_EMAIL_SENDS!=='false'||(native?native.correspondence!==true:env.LIVE_AIRTABLE_WRITES!=='true'))return json({error:'STUDIO_DRAFTS_DISABLED'},403);
  try{
   if(!native&&(JSON.parse(env.AIRTABLE_CONFIG).baseId!==baseId||!env.AIRTABLE_TOKEN))throw Error('WRONG_LEDGER');
   const result=await drafts(body.operation);
   return json(result,body.operation==='draft-queue'&&result.status==='unavailable'?503:200);
  }catch{return json({error:'STUDIO_DRAFTS_UNAVAILABLE'},503);}
 }
 if(typeof body?.messageId!=='string'||!gmailId.test(body.messageId)||!['lookup','preview','enrich','prepare-note','save-note','preview-note'].includes(body.operation)||
    body.details!==undefined&&(!body.details||typeof body.details!=='object'||Array.isArray(body.details)))return json({error:'INVALID_REQUEST'},400);
 if(native&&['lookup','preview','enrich'].includes(body.operation)){
   if(body.operation==='enrich'&&(env.STUDIO_LEDGER_NOTES!=='true'||native.writes!==true))return json({error:'STUDIO_WRITES_DISABLED'},403);
   try{
    const result=await native.run(body);
    return json(body.operation==='enrich'&&result.status==='pending'&&deferInquiry?await deferInquiry(body):result);
   }catch{return json({error:'STUDIO_LEDGER_UNAVAILABLE'},503);}
 }
 if(native){
  if(env.STUDIO_LEDGER_NOTES!=='true'||native.writes!==true)return json({error:'STUDIO_WRITES_DISABLED'},403);
  if(!parent||!native.records)return json({error:'STUDIO_LEDGER_UNAVAILABLE'},503);
  try{return json(await parentNoteAction(native.records,body,parent,parent.queue));}
  catch{return json({error:'STUDIO_LEDGER_UNAVAILABLE'},503);}
 }
 if(['enrich','prepare-note','save-note','preview-note'].includes(body.operation)&&(env.STUDIO_LEDGER_NOTES!=='true'||env.LIVE_AIRTABLE_WRITES!=='true'))return json({error:'STUDIO_WRITES_DISABLED'},403);
 try{
  const config=JSON.parse(env.AIRTABLE_CONFIG);if(config.baseId!==baseId||!env.AIRTABLE_TOKEN)throw Error('WRONG_LEDGER');
  if(['prepare-note','save-note','preview-note'].includes(body.operation)){
   if(!parent)throw Error('PARENT_NOTES_UNAVAILABLE');
   return json(await parentNoteAction(openLedger(config,env.AIRTABLE_TOKEN),body,parent,parent.queue));
  }
  const defer=body.operation==='enrich'&&deferInquiry;
  const result=await runStudioLedger(openLedger(config,env.AIRTABLE_TOKEN),body).catch(error=>{
   if(!defer)throw error;
   return {status:'pending'};
  });
  if(result.status==='pending'&&defer)return json(await defer(body));
  return json(result);
 }catch{return json({error:'STUDIO_LEDGER_UNAVAILABLE'},503);}
}
