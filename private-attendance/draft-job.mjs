import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {accepted,verified,localDay,coverageDay,confirmation,receipt,renewal,draftFields,marker} from './draft-rules.mjs';
import {trashedDraft,managedReference} from './draft-mailbox.mjs';
import {gmailInstant} from './correspondence-timing.mjs';
import {confirmationPlacementReview,confirmationSourceReview,matchesFormspreeBooking,sentCampNote} from './confirmation-drafts.mjs';
const snapshot=c=>createHash('sha256').update(JSON.stringify([c.to,c.subject,c.html])).digest('hex');
// The old signature included both references in the subject. Preserve an
// owner's open draft across the format change only if the rest still matches.
const sameSnapshot=(signature,c)=>signature===snapshot(c)||
 c.kind==='Confirmation'&&!!c.lookup&&signature===snapshot({...c,subject:['Star Soccer registration confirmed',c.lookup,marker(c.key)].join(' | ')});
const previouslyVerified=p=>p.Verification==='Verified'&&p.Direction==='Incoming';
const sourceKey='mail-drafts:baseline:v1';
const formspreeSinceKey='mail-drafts:auto-formspree-since:v1';
const mailKey=k=>'mail-drafts:lock:'+k;
const actionable=new Set(['Draft','Creating','Review']);
const trashReview='The Gmail draft was moved to Trash. No sent copy was verified. Review the original before taking action.';
export function senderIssue(code){
 switch(code){
  case 'GMAIL_SENDER':return 'Gmail did not verify the configured sender. Check the primary address or alias.';
  case 'GMAIL_SIGNATURE':return 'The configured Gmail sender has no usable saved signature.';
  case 'GMAIL_SIGNATURE_LAYOUT':return 'The Review 05 template is missing its signature slot.';
  case 'GMAIL_403':case 'GMAIL_401':return 'Gmail denied access to sender settings. Check authorization.';
  case 'GMAIL_404':return 'Gmail could not find the configured sender address.';
  default:return 'Gmail sender settings could not be read. Retry pending.';
 }
}
// Owner policy for future deposits only. The bank date is never
// inferred from receipt creation, notice delivery, or a Gmail label.
async function receiptIssueDay(row,storage,today,since){
 const p=row.fields;
 if(p.Method!=='E-transfer'||p['Verified by']!=='Star Soccer owner via Gmail Deposited label')return;
 const source=/^Gmail ([a-f0-9]{10,32}); Interac ([a-z0-9]{6,24})$/i.exec(p['Evidence reference']||'');
 if(!source||p['Source payment ID']!=='INTERAC-'+source[2].toUpperCase()||p['Payment reference']!==p['Source payment ID'])return;
 const state=await storage.get(mailKey('Receipt:'+row.id));
 if(state?.issueDay&&state.phase!=='prepared')return state.issueDay;
 if(p['Payment date']!=null&&p['Payment date']!==''||!since||!Number.isFinite(Date.parse(since))||
    !(Date.parse(row.createdTime)>=Date.parse(since))||localDay(row.createdTime)>today)return;
 return today;
}
export async function runDraftJob({db,storage,mail,now,bookingMailOnly=false,receiptIssueFrom,nativeLink}){
 const data={};
 // Airtable transport rate limits calls; read just trigger tables until there is work.
 for(const name of bookingMailOnly?['bookings','payments','draftLog']:['bookings','payments','enrollments','draftLog']){
  const fields=db.nativeCampPlacement&&name==='payments'?[...draftFields.payments,'Verified by','Source payment ID','Evidence reference','Payment context']:draftFields[name];
  data[name]=await db.list(name,fields);
 }
 const today=localDay(now),first=await storage.get(sourceKey);
 const baseline=first||{at:new Date(now).toISOString(),bookings:data.bookings.filter(x=>accepted(x.fields)).map(x=>x.id),payments:data.payments.filter(x=>previouslyVerified(x.fields)).map(x=>x.id)};
 if(!first)await storage.put(sourceKey,baseline);
 const logs=new Map(data.draftLog.map(r=>[r.fields['Email key'],r]));
 const conflicted=new Set();
 if(logs.size!==data.draftLog.length){
  const seen=new Set();
  for(const {fields:f} of data.draftLog){
   const k=f['Email key'];if(seen.has(k))conflicted.add(k);seen.add(k);
  }
 }
 const candidates=[];
 // Start with the last successful scan so registrations arriving between
 // deployment and the first scan can qualify without replaying old bookings.
 let formspreeSince=await storage.get(formspreeSinceKey);
 if(formspreeSince==null){
  const last=await storage.get('confirmation:last');
  formspreeSince=Math.max(Date.parse(baseline.at),Number.isFinite(last)?last:now);
  await storage.put(formspreeSinceKey,formspreeSince);
 }
 const sourceBookings=data.bookings.filter(({fields:b})=>b['Booking status']==='Accepted'&&
  /^gmail-(camp|weekly):/.test(b['Source booking ID']||'')&&b['Start date']>=today);
 const automatic=new Set();
 if(sourceBookings.length){
  data.registrations=await db.list('registrations',draftFields.registrations);
  const sourceIds=new Set(sourceBookings.map(r=>r.id));
  for(const {fields:r} of data.registrations){
   if(r.Booking?.length===1&&sourceIds.has(r.Booking[0])&&Date.parse(r['Received at'])>=formspreeSince)
    automatic.add(r.Booking[0]);
  }
 }
 const open=(kind,id)=>{const r=logs.get(kind+':'+id);return r&&actionable.has(r.fields.Status);};
 for(const r of data.bookings){
  if(db.nativeCampPlacement&&/^owner-camp:/.test(r.fields['Source booking ID']||'')&&!open('Confirmation',r.id))continue;
  if(open('Confirmation',r.id)||(accepted(r.fields)||automatic.has(r.id))&&!baseline.bookings.includes(r.id)&&!logs.has('Confirmation:'+r.id))candidates.push(['Confirmation',r]);
 }
 for(const r of data.payments){
  // Cash receipts are prepared manually on request.
  if(r.fields.Method==='Cash')continue;
  if(open('Receipt',r.id)||verified(r.fields)&&!baseline.payments.includes(r.id)&&!logs.has('Receipt:'+r.id))candidates.push(['Receipt',r]);
 }
 // Once a grandfathered record becomes ineligible, a later acceptance/verification is new activity.
 const stillAccepted=new Set(data.bookings.filter(x=>accepted(x.fields)).map(x=>x.id));
 const stillVerified=new Set(data.payments.filter(x=>previouslyVerified(x.fields)).map(x=>x.id));
 const remaining={...baseline,bookings:baseline.bookings.filter(id=>stillAccepted.has(id)),payments:baseline.payments.filter(id=>stillVerified.has(id))};
 if(remaining.bookings.length!==baseline.bookings.length||remaining.payments.length!==baseline.payments.length)await storage.put(sourceKey,remaining);
 for(const [key,log] of logs){
  const [kind,id]=String(key).split(':');
  if(!['Confirmation','Receipt'].includes(kind)||!actionable.has(log.fields.Status))continue;
  const rows=kind==='Confirmation'?data.bookings:data.payments;
  if(!rows.some(r=>r.id===id))candidates.push([kind,{id,fields:{}}]);
 }
 const daily=!bookingMailOnly&&await storage.get('mail-drafts:renewal-day')!==today;
 const end=new Date(Date.parse(today)+7*86400000).toISOString().slice(0,10);
 for(const r of data.enrollments||[]){
  const e=r.fields,expiry=coverageDay(e['Approved coverage expiry']);
  if(daily&&e['Enrollment status']==='Active'&&e['Billing schedule']!=='Per session'&&e['Renewal guidance']!=='Pay per session'&&(!expiry||expiry>=today&&expiry<=end))
   candidates.push(['Renewal',r,expiry||'unknown']);
 }
 for(const [key,row] of logs){
  if(bookingMailOnly||!key?.startsWith('Renewal:')||!actionable.has(row.fields.Status)||row.fields.Status==='Obsolete')continue;
  const [,id,expiry]=key.split(':'),r=data.enrollments.find(e=>e.id===id)||{id,fields:{}};
  if(!candidates.some(([k,x,v])=>k==='Renewal'&&x.id===id&&expiry===v))candidates.push(['Renewal',r,expiry]);
 }
 const preflight=await storage.get('mail-drafts:source-check');
 if(candidates.length||!preflight){
  for(const name of Object.keys(draftFields)){
   if(!data[name]&&!(bookingMailOnly&&['enrollments','programs','suppression'].includes(name)))data[name]=await db.list(name,draftFields[name]);
  }
  if(!preflight)await storage.put('mail-drafts:source-check',new Date(now).toISOString());
  let firstError=conflicted.size?Error('GMAIL_DUPLICATE_LOG'):null;
  for(const [kind,r,expiry] of candidates){
   let c;
   if(kind==='Confirmation')c=confirmation(data,r,today,{automaticForm:automatic.has(r.id)});
   if(kind==='Receipt')c=receipt(data,r,today,{allocatedOnly:!!db.nativeCampPlacement,
    issueDay:db.nativeCampPlacement?await receiptIssueDay(r,storage,today,receiptIssueFrom):undefined});
   if(kind==='Renewal')c=renewal(data,r,expiry,today);
   if(kind==='Renewal'&&expiry==='unknown'&&!coverageDay(r.fields['Approved coverage expiry'])){c.review='Confirm the approved coverage expiry.';delete c.obsolete;}
   const old=logs.get(c.key)?.fields||{};
   if(conflicted.has(c.key)||old.Status==='Sent'||old.Status==='Obsolete'||old['Sent Gmail ID'])continue;
   if(db.nativeCampPlacement&&nativeLink)c.source=old['Source record']||nativeLink(c.source);
   try{await processDraft({c,old,db,storage,mail,activatedAt:baseline.at});}catch(error){firstError??=error;}
  }
  if(firstError)throw firstError;
 }
 if(bookingMailOnly)return {checked:new Date(now).toISOString()};
 if(daily)await storage.put('mail-drafts:renewal-day',today);
 const waitingRenewal=candidates.some(([kind,r,expiry])=>kind==='Renewal'&&coverageDay(r.fields['Approved coverage expiry'])===expiry&&expiry>=today&&!['Sent','Obsolete'].includes(logs.get('Renewal:'+r.id+':'+expiry)?.fields.Status));
 return {activated:baseline.at,checked:new Date(now).toISOString(),renewals:today,sourcesChecked:preflight||new Date(now).toISOString(),waitingRenewal};
}
// Gmail may assign a different Message-ID at send time. Require a managed
// reference, a unique persisted intent, the original recipient and a consumed
// draft before accepting the immutable SENT message as evidence.
export async function observeDraftSend({message,db,storage,mail,owner}){
 const labels=message?.labelIds||[];
 if(!labels.includes('SENT')||labels.includes('DRAFT')||!message.id)return false;
 const rawSubject=message.payload?.headers?.find(h=>h.name.toLowerCase()==='subject')?.value||'';
 const subject=rawSubject.replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi,(_,v)=>Buffer.from(v,'base64').toString('utf8'));
 const reference=managedReference(message,owner);
 if(!reference)return false;
 const logs=await db.list('draftLog',draftFields.draftLog);
 const matches=logs.filter(({fields:f})=>{
  const key=f['Email key']||'';
  // The isolated owner tests retained their production-style subject marker.
  const fixture=key.match(/^Test:\d{8}:(.+)$/);
  if(fixture&&(!subject.startsWith('[OWNER TEST ')||f.Recipient?.toLowerCase()!==owner.toLowerCase()))return false;
  return marker(fixture?fixture[1]:key).toLowerCase()===reference;
 });
 if(matches.length!==1)return false;
 const old=matches[0].fields,key=old['Email key'];
 if(!actionable.has(old.Status)||!old['Gmail draft ID']||!old.Recipient||
   managedReference(message,owner,old.Recipient)!==reference||
   logs.some(({fields:f})=>f['Sent Gmail ID']===message.id || f['Email key']!==key&&f['Gmail draft ID']===old['Gmail draft ID']))return false;
 const intent=await storage.get(mailKey(key));
 if(intent?.draftId!==old['Gmail draft ID']||intent.to!==old.Recipient)return false;
 if(await mail.sent(message.id,old.Recipient)!==message.id)return false;
 const draft=await mail.getDraft(intent.draftId,{threadId:old['Gmail thread ID']||intent.thread,key});
 if(draft&&(!trashedDraft(draft)||/^\s*(?:re|fw|fwd):/i.test(subject)||!subject.toLowerCase().trim().endsWith(reference)))return false;
 const c={key,kind:old['Email kind'],source:old['Source record']};
 if(key.startsWith('Confirmation:')){
  const booking=key.slice('Confirmation:'.length);
  const regs=(await db.list('registrations',['Booking','Status'])).filter(r=>r.fields.Status!=='Declined'&&r.fields.Booking?.includes(booking));
  if(regs.length>1||regs.some(r=>r.fields.Booking.length!==1))return false;
  c.registration=regs[0]?.id;
 }
 return !!await processDraft({c,old,db,storage,mail,observedSentId:message.id,observedSentAt:gmailInstant(message.internalDate)});
}
export async function processDraft({c,old,db,storage,mail,observedSentId,observedSentAt,activatedAt,clock=Date.now}){
 if(old.Status==='Sent'||old['Sent Gmail ID'])return;
 const lock=mailKey(c.key),state=await storage.get(lock);
 async function save(status,detail='',extra={},activity){
  const values={'Email key':c.key,'Email kind':c.kind,'Source record':c.source,Status:status,'Review detail':detail||'—',...extra};
  if(Object.entries(values).every(([k,v])=>old[k]===v))return;
  await db.save('draftLog',values,{key:'Email key',activity});
  return status==='Sent';
 }
 async function sent(id){
  const activity={sentAt:mail.sentTime?.(id)||(id===observedSentId?observedSentAt:undefined)};
  if(c.registration){
   const rows=await db.list('registrations',['Confirmation Gmail ID','Registration kind','Processing notes'],"RECORD_ID()='"+c.registration+"'");
   const f=rows.find(r=>r.id===c.registration)?.fields;
   if(!f||f['Confirmation Gmail ID']&&f['Confirmation Gmail ID']!==id)return save('Review','The registration links a different sent message.');
   const fields=sentCampNote(f);
   if(!f['Confirmation Gmail ID'])fields['Confirmation Gmail ID']=id;
   if(Object.keys(fields).length)await db.save('registrations',fields,{id:c.registration,activity});
  }
  return save('Sent','Verified in Gmail Sent.',{'Sent Gmail ID':id},activity);
 }
 const draftId=old['Gmail draft ID']||state?.draftId;
 if(c.existingSent&&!draftId){
  try{if(await mail.sent(c.existingSent,c.to))return sent(c.existingSent);}catch(e){if(e.message!=='GMAIL_404')throw e;}
  return save('Review','Check the existing Confirmation Gmail ID in Gmail Sent.');
 }
 if(draftId){
  const extra={'Gmail draft ID':draftId,Recipient:old.Recipient||state?.to};
  const threadId=old['Gmail thread ID']||state?.thread;
  const draft=await mail.getDraft(draftId,{threadId,key:c.key});
  if(draft?.message?.threadId)extra['Gmail thread ID']=draft.message.threadId;
  if(!draft||trashedDraft(draft)){
   const removed=trashedDraft(draft)||old['Review detail']===trashReview;
   if(c.existingSent&&c.to===extra.Recipient){
    try{if(await mail.sent(c.existingSent,c.to))return sent(c.existingSent);}catch(e){if(e.message!=='GMAIL_404')throw e;}
   }
   const found=observedSentId||await mail.findSent(c.key,{...old,'Gmail thread ID':threadId,...extra},{exact:removed});
   if(found)return sent(found);
   return save('Review',removed?trashReview:'Draft is missing and a sent copy could not be verified. Check Gmail before taking action.',extra);
  }
  if(c.kind==='Receipt' && c.receiptAnchor && state?.draftId===draftId && state.to===c.to &&
     (!state.receiptFamily || state.receiptFamily===c.receiptFamily) &&
     (state.pendingAllocationHtml!==undefined || state.signature!==snapshot(c))){
   const result=await mail.reviseReceipt(draftId,c,state,snapshot,async oldList=>{
    await storage.put(lock,{...state,allocationHtml:state.allocationHtml??oldList,pendingAllocationHtml:c.allocationHtml});
   });
   if(result==='trashed')return save('Review',trashReview,extra);
   if(result==='review')return save('Review','The receipt draft was edited. Check its booking breakdown against the verified allocations before sending.',extra);
   if(result==='updated'){
    const revised={...state,signature:snapshot(c),allocationHtml:c.allocationHtml,receiptFamily:c.receiptFamily};
    delete revised.pendingAllocationHtml;
    await storage.put(lock,revised);
    return save('Draft',c.detail,extra);
   }
  }
  if(c.sourceReview)return save('Review',c.sourceReview,extra);
  const withdrawn=c.obsolete||c.review||(c.existingSent?'A sent confirmation already exists.':'')||(state?.signature&&c.html&&!sameSnapshot(state.signature,c)?'Booking, payment or recipient details changed. Review before sending.':'');
  if(withdrawn){
   const result=await mail.obsolete(draftId,c.key,withdrawn);
   if(c.existingSent&&await mail.sent(c.existingSent,c.to))return sent(c.existingSent);
   if(result==='trashed')return save('Review',trashReview,extra);
   return save('Obsolete',withdrawn,extra);
  }
  return save('Draft',c.detail,extra,state?.activity);
 }
 if(c.obsolete){if(old.Status||c.kind==='Renewal')return save('Obsolete',c.obsolete);return;}
 if(c.sourceReview||c.review)return save('Review',c.sourceReview||c.review);
 // A rejected create can cross midnight. The issue day is the only
 // permitted difference before retrying that same prepared receipt.
 const priorDay=state?.issueDay;
 const sameReceipt=priorDay&&c.issueDay&&priorDay!==c.issueDay&&/^\d{4}-\d{2}-\d{2}$/.test(priorDay)&&
  snapshot({...c,subject:c.subject.replace(c.issueDay,priorDay),html:c.html.replace('Receipt issued '+c.issueDay,'Receipt issued '+priorDay)})===state.signature;
 const resume=state?.phase==='prepared'&&state.to===c.to&&(sameSnapshot(state.signature,c)||sameReceipt);
 if(!resume && (state||old.Status==='Creating')){
  const found=await mail.findSent(c.key,{...old,Recipient:old.Recipient||c.to});
  if(found)return sent(found);
  if(state?.to===c.to && sameSnapshot(state.signature,c) && mail.findManagedDraft){
   const existing=await mail.findManagedDraft(c.key,c.to);
   if(existing){
    await storage.put(lock,{...state,draftId:existing.id,thread:existing.message.threadId,
     ...(c.kind==='Receipt'?{allocationHtml:c.allocationHtml,receiptFamily:c.receiptFamily}:{})});
    return save('Draft',c.detail,{Recipient:c.to,'Gmail draft ID':existing.id,'Gmail thread ID':existing.message.threadId});
   }
  }
  return save('Review','Draft creation outcome is uncertain. Check Gmail. Automatic retry is held.');
 }
 let source,intake;
 if(c.kind==='Confirmation'){
  const legacy=await storage.get('confirmation:booking:'+c.id);
  if(legacy&&legacy.status!=='review')return save('Review','Check the existing Coach Desk confirmation draft before creating another.');
  source=c.legacySource && await mail.registrationSource?.(c.legacySource);
  if(!source||!c.sourceRegistration||!matchesFormspreeBooking(source,c.sourceRegistration,c.sourceSessions,activatedAt))return save('Review',confirmationSourceReview);
 }
 if(c.legacySource){
  intake=await db.list('intake',['Message ID','Gmail draft ID','Reply workflow','Review','Kind','Web client reference','Family'],"{Message ID}='"+String(c.legacySource).replace(/[^a-zA-Z0-9]/g,'')+"'");
  if(intake.some(x=>x.fields['Gmail draft ID']||['Ignore','Duplicate'].includes(x.fields.Review)||['Sent - confirmed','No reply needed'].includes(x.fields['Reply workflow'])))return save('Review','Check the existing intake draft or owner decision.');
 }
 if(await mail.prior(c)){
  const message=c.manual&&mail.manualReceipt?await mail.manualReceipt(c):null;
  if(message){
   const linked=await db.list('draftLog',['Email key','Sent Gmail ID'],"{Sent Gmail ID}='"+message.id+"'");
   if(linked.every(r=>r.fields['Email key']===c.key))return save('Sent','Verified the existing receipt in Gmail Sent.',{'Sent Gmail ID':message.id,'Gmail thread ID':message.threadId,Recipient:c.to},{sentAt:gmailInstant(message.internalDate)});
  }
  return save('Review','Related drafts or sent messages already exist. Check Gmail for the original.');
 }
 if(source){
  const placement=await confirmationPlacementReview(db,{event:source,registrationId:c.registration,bookingId:c.id,
   registration:c.sourceRegistration,bookingSource:c.bookingSource,intake});
  if(placement)return save('Review',placement);
 }
 // Resolve the actual Gmail sender before reserving a create request. A failed
 // settings read must never be mistaken for an uncertain draft POST.
 let outgoing=c;
 if(db.nativeCampPlacement&&['Confirmation','Receipt'].includes(c.kind)&&mail.withSignature){
  try{outgoing=await mail.withSignature(c);}
  catch(error){
   await save('Review',senderIssue(error.message)+' No draft was created.');
   if(/^GMAIL_(?:429|5\d\d|401)$/.test(error.message))throw error;
   return;
  }
 }
 const intent={to:c.to,signature:snapshot(c),phase:'prepared',...(c.issueDay?{issueDay:c.issueDay}:{})};
 const acquired=resume || await storage.transaction(async tx=>{if(await tx.get(lock))return false;await tx.put(lock,intent);return true;});
 if(!acquired)return;
 await save('Creating','Checking Gmail for the new draft.',{Recipient:c.to});
 const claimed=await storage.transaction(async tx=>{
  const saved=await tx.get(lock);
  if(saved?.phase!=='prepared'||saved.to!==c.to||!(sameSnapshot(saved.signature,c)||sameReceipt&&saved.signature===state.signature))return false;
  await tx.put(lock,{...intent,phase:'requested'});return true;
 });
 if(!claimed)return;
 let d;
 try{d=await mail.create(outgoing);}
 catch(error){
  if(/^GMAIL_(401|403|429)$/.test(error.message)){
   await storage.put(lock,intent);
   await save('Review','Gmail declined the draft request. Check authorization or quota. Safe retry pending.',{Recipient:c.to});
  }
  throw error;
 }
 if(!d?.id)throw Error('GMAIL_DRAFT_UNCERTAIN');
 // The original creation response is authoritative. Never date a first draft
 // from a subsequent edit, discovery of a historical draft, or a sent message.
 const activity={firstDraftAt:gmailInstant(d.message?.internalDate),draftObservedAt:new Date(clock()).toISOString()};
 await storage.put(lock,{to:c.to,draftId:d.id,thread:d.message?.threadId,signature:snapshot(c),activity,...(c.issueDay?{issueDay:c.issueDay}:{}),
  ...(c.kind==='Receipt'?{allocationHtml:c.allocationHtml,receiptFamily:c.receiptFamily}:{})});
 await save('Draft',c.detail,{Recipient:c.to,'Gmail draft ID':d.id,...(d.message?.threadId?{'Gmail thread ID':d.message.threadId}:{})},activity);
}
