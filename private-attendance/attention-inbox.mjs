import {addressedToCoach,inquiryMailboxes} from './coach-mailboxes.mjs';
import {matchAnalysisType} from './match-analysis-type.mjs';
// Reads the connected mailbox and ledger only when an authorized staff member opens the queue.
import {transferNotice,messageText} from './gmail-message.mjs';
import {notesFromRow,parentNoteField} from './parent-email-notes.mjs';
import {claimPage} from './payment-claim.mjs';

const pageSize = 12;
const mailId = id => typeof id === 'string' && /^[a-f0-9]{10,32}$/i.test(id);
const header = (message, name) => message?.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';
const live = m => !m.labelIds?.some(s => ['DRAFT','TRASH','SPAM','CHAT'].includes(s));
const sent = m => m.labelIds?.includes('SENT');
const metadata = [['format','metadata'],['metadataHeaders','Subject'],['metadataHeaders','From']];
// Keep Gmail reads bounded within one Worker request and preserve report order.
async function readInBatches(rows,read) {
  const results=[];
  for(let i=0;i<rows.length;i+=3)results.push(...await Promise.all(rows.slice(i,i+3).map(read)));
  return results;
}
// A mailbox flag is a reason to inspect a message. Only coaching-related mail belongs in Reports.
export function inboxPolicy(labels) {
  const labelIds = pattern => new Set(Object.entries(labels).filter(([name])=>pattern.test(name)).map(([,id])=>id));
  const admin = labelIds(/^(?:admin|business|payments - outgoing|newsletters|social media)(?:\/|$)/i);
  const family = labelIds(/^(?:leads|registrations|payments - incoming)(?:\/|$)/i);
  // Saved rows can outlive the source email. Use distinctive service subjects when only the title survives.
  const isAdminSubject = subject => /\b(?:payroll|vendor invoice|merchant payout|stripe payout|domain renewal|workspace licen[cs](?:e|ing)|search console|google analytics|software subscription)\b/i.test(subject)
    || /\bpayout (?:for|to) star\s*soccer\b/i.test(subject)
    || /\b(?:google workspace|business plus trial)\b.*\blicen[cs](?:es?|ing)\b/i.test(subject)
    || /\[[\w.-]+\/[\w.-]+\]\s*run (?:failed|cancelled|canceled):/i.test(subject)
    || /\bairtable authentication (?:failed|error|expired)\b/i.test(subject);
  function administrative(message, fallback='') {
    const subject = header(message,'Subject') || fallback;
    const sender = header(message,'From').match(/[\w.+-]+@[\w.-]+/i)?.[0].toLowerCase() || '';
    return !!message?.labelIds?.some(id=>admin.has(id)) || isAdminSubject(subject)
      || /^(?:no-?reply@accounts\.google\.com|sc-noreply@google\.com|workspace-?support@google\.com|notifications@github\.com|hi@mailing\.windsor\.ai)$/.test(sender)
      || sender==='notifications@stripe.com' && /\bpayout\b/i.test(subject)
      || /@(?:[\w-]+\.)?(?:openai\.com|googleworkspace\.com)$/.test(sender) && /\b(?:invoice|billing|receipt|support|licen[cs]e)\b/i.test(subject);
  }
  function coaching(message, title) {
    return !!message?.labelIds?.some(id=>family.has(id)) || /\b(?:camp|camps|soccer|training|coaching|lesson[s]?|class(?:es)?|player[s]?|registration|practice|pickup|drop-in|tournament)\b/i.test(title.replace(/star[\s-]*soccer/gi,''));
  }
  return {administrative, coaching};
}
// Reapply the current filing to ledger-backed entries and previously saved report snapshots.
export async function filterReportItems(page,kind,{read,labels},known=new Map()) {
  const policy=inboxPolicy(labels), items=[];
  const candidates=page.items.filter(item=>!policy.administrative(null,item.title));
  const missing=new Set(candidates.map(item=>item.messageId).filter(id=>mailId(id)&&!known.has(id)));
  await readInBatches([...missing],async id=>{
    try{known.set(id,await read('messages/'+id,metadata));}
    catch(error){if(error.message!=='GMAIL_404')throw error;known.set(id,null);}
  });
  for(const item of candidates) {
    const message=known.get(item.messageId);
    if(policy.administrative(message,item.title))continue;
    if(kind==='other' && item.status==='Review in Gmail' && !policy.coaching(message,item.title))continue;
    items.push(item);
  }
  return {...page,items};
}
const address = value => value.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+/i)?.[0]?.toLowerCase();
const linkIds = values => (values||[]).map(value=>typeof value==='string'?value:value.id);
function replyText(message){
 return messageText(message.payload).split(/\n(?:On [^\n]*wrote:|>)/)[0].trim();
}
export function inquiryDisposition(message,previousSent){
 const text=replyText(message);
 const advertising=/\b(?:your ad|advertising (?:space|opportunit(?:y|ies))|ad rates|sponsorship opportunity)\b/i.test(text)
  && /\b(?:brochure|publication|circulation|circulate|media kit)\b/i.test(text);
 if(advertising)return {category:'advertising'};
 if(!previousSent||address(header(message,'From'))!==address(header(previousSent,'To')))return {};
 const reaction=text.replace(/<https:\/\/www\.google\.com\/gmail\/about\/[^>]+>/g,'').trim();
 if(/^👍\s+[\p{L} .'-]{1,100} reacted via Gmail$/u.test(reaction))return {automaticCompletion:'Acknowledgment after a sent reply'};
 const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const sender=header(message,'From').replace(/<[^>]+>/g,'').replace(/["']/g,'').trim().toLowerCase();
 if(/^(?:hi|hello)[,.!]?$/i.test(lines[0]||''))lines.shift();
 if(/^(?:password|e-transfer password|security answer):\s*\S{1,100}$/i.test(lines[0]||'')&&lines.slice(1).every(line=>/^(?:thank you|thanks|best regards|regards)[,.!]?$/i.test(line)||line.toLowerCase()===sender))return {paymentPassword:true};
 return {};
}
async function paymentReplyHandled(ledger,message,threadMessages){
 const sender=address(header(message,'From'));
 const sentIds=new Set(threadMessages.filter(sent).map(message=>message.id));
 const regs=await ledger.list('registrations',['Parent email','Confirmation Gmail ID','Booking']);
 const matching=regs.filter(({fields})=>
  fields['Parent email']?.toLowerCase()===sender
  && sentIds.has(fields['Confirmation Gmail ID'])
  && linkIds(fields.Booking).length===1);
 if(matching.length!==1)return false;

 const bookingId=linkIds(matching[0].fields.Booking)[0];
 const bookings=await ledger.list('bookings',['Booking status','Charge CAD','Family']);
 const booking=bookings.find(row=>row.id===bookingId)?.fields;
 if(!booking||booking['Booking status']!=='Accepted'
  || !(booking['Charge CAD']>0)||linkIds(booking.Family).length!==1)return false;

 const familyId=linkIds(booking.Family)[0];
 const receipts=await ledger.list('payments',['Verification','Direction','Method','Family']);
 const verified=new Set(receipts.filter(({fields})=>
  fields.Verification==='Verified'&&fields.Direction==='Incoming'&&fields.Method==='E-transfer'
  && linkIds(fields.Family).length===1&&linkIds(fields.Family)[0]===familyId).map(row=>row.id));
 const allocations=await ledger.list('allocations',['Booking','Payment','Applied CAD','Review status']);
 const matchedAllocations=allocations.filter(({fields})=>
  linkIds(fields.Booking).length===1&&linkIds(fields.Booking)[0]===bookingId
  && linkIds(fields.Payment).length===1&&verified.has(linkIds(fields.Payment)[0])
  && fields['Review status']==='Verified allocation'&&fields['Applied CAD']>0);
 const applied=matchedAllocations.reduce((sum,row)=>sum+Math.round(row.fields['Applied CAD']*100),0);
 return applied>=Math.round(booking['Charge CAD']*100);
}
const day = time => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(time));
const intakeFields = ['Message ID','Gmail thread ID','Kind','Review','Reply workflow','Lead stage','Subject','Received date','Source','Next action','Family','Candidate amount CAD','Player name','Requested training'];
const regFields = ['Source Gmail ID','Confirmation Gmail ID','Reference','Received at','Status','Next session date','Parent email','Booking','Family','Player','Child','Requested option'];
const ignored = f => ['Duplicate','Ignore'].includes(f.Review);
const settled = f => ['Confirmed','Declined','Cancelled'].includes(f.Status) || !!f['Confirmation Gmail ID'];
const noReply = f => ['No reply needed','Sent - confirmed'].includes(f['Reply workflow']) || ['Registered','Closed','Contacted','Trial booked','Trial completed'].includes(f['Lead stage']);
const sourceId = f => f['Source Gmail ID'] || f['Message ID'];
const studioInquiryNote = value => typeof value==='string'?
  value.match(/(?:^|\r?\n\r?\n)Studio inquiry note \(review\): ([^\r\n]+)/)?.[1].trim().slice(0,400):undefined;
export async function attachCompletedInquiryNotes(page,ledger) {
  const candidates=new Set(page.items.filter(item=>item.completed===true&&mailId(item.messageId)&&!item.category&&!item.automaticCompletion));
  if(!candidates.size)return page;
  const ids=new Set([...candidates].map(item=>item.messageId)), notes=new Map();
  const rows=await ledger.list('intake',[...intakeFields,parentNoteField]);
  for(const {fields} of rows){
    const id=sourceId(fields);
    if(!ids.has(id))continue;
    // A repeated source is ambiguous even if only one of its rows has a note.
    const note=!notes.has(id)&&fields.Kind==='Question'&&!ignored(fields)&&
      (notesFromRow(fields[parentNoteField]).find(n=>n.message===id)?.text||studioInquiryNote(fields['Next action']));
    notes.set(id,note);
  }
  return {...page,items:page.items.map(item=>{
    const note=candidates.has(item)&&notes.get(item.messageId);
    return note?{...item,inquiryNote:note}:item;
  })};
}
function slicePage(items, cursor) {
  const offset = Number(cursor || 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('INVALID_CURSOR');
  return {items:items.slice(offset,offset+pageSize),next:items.length>offset+pageSize?String(offset+pageSize):null};
}
export async function isOpenCoachInquiry(ledger,labels,message){
  if(!live(message)||sent(message)||inboxPolicy(labels).administrative(message))return false;
  return (await ledger.list('intake',intakeFields)).some(({fields:f})=>sourceId(f)===message.id&&f.Kind==='Question'&&!ignored(f)&&!noReply(f));
}
// A thread may contain unrelated messages with the same subject. Follow reply headers
// to a verified inbound original instead of linking whichever message came first.
export async function matchAnalysisSource({ledger,read,labels},id,mailbox){
  if(!mailId(id))return null;
  const params=[...metadata,...['To','Message-ID','References','In-Reply-To'].map(name=>['metadataHeaders',name])];
  const policy=inboxPolicy(labels);
  const eligible=m=>m && live(m) && !sent(m) && !policy.administrative(m)
    && (!mailbox||addressedToCoach(header(m,'To'),mailbox));
  let selected;
  try{selected=await read('messages/'+id,params);}
  catch(error){if(error.message==='GMAIL_404')return null;throw error;}
  if(selected?.id!==id||!eligible(selected))return null;
  const kind=matchAnalysisType(header(selected,'Subject'));
  if(!kind)return null;
  let original=selected;
  if(/^\s*re\s*:/i.test(header(selected,'Subject'))){
    const refs=new Set((header(selected,'References')+' '+header(selected,'In-Reply-To')).match(/<[^<>\s]+>/g)||[]);
    if(!refs.size||!mailId(selected.threadId))return null;
    let thread;
    try{thread=await read('threads/'+selected.threadId,params);}
    catch(error){if(error.message==='GMAIL_404')return null;throw error;}
    const originals=(thread.messages||[]).filter(m=>eligible(m)&&mailId(m.id)
      &&matchAnalysisType(header(m,'Subject'))===kind&&!/^\s*re\s*:/i.test(header(m,'Subject'))
      &&refs.has(header(m,'Message-ID').trim()));
    if(originals.length!==1)return null;
    original=originals[0];
  }
  const rows=await ledger.list('intake',intakeFields,`{Message ID}='${original.id}'`);
  const inquiries=rows.filter(({fields:f})=>sourceId(f)===original.id&&f.Kind==='Question'&&!ignored(f));
  if(!inquiries.length)return null;
  return {messageId:original.id,kind,subject:header(original,'Subject').trim(),
    mailboxes:inquiryMailboxes(header(original,'To')),open:inquiries.some(({fields})=>!noReply(fields))};
}
// Search only this recipient and independently verify the To header before returning any text.
export async function coachInquiryPage({ledger,read,labels},mailbox,cursor='') {
  const params=[['q','to:'+mailbox+' -in:sent -in:drafts -in:spam -in:trash'],['maxResults',String(pageSize)]];
  if(cursor)params.push(['pageToken',cursor]);
  const page=await read('messages',params);
  const questions=new Set((await ledger.list('intake',intakeFields))
    .map(row=>row.fields).filter(f=>f.Kind==='Question'&&!ignored(f)&&!noReply(f)).map(sourceId));
  const policy=inboxPolicy(labels);
  const items=await readInBatches((page.messages||[]).filter(m=>questions.has(m.id)),async({id})=>{
    let m;
    try{m=await read('messages/'+id,[['format','full']]);}
    catch(error){if(error.message==='GMAIL_404')return null;throw error;}
    if(!live(m)||sent(m)||!addressedToCoach(header(m,'To'),mailbox)||policy.administrative(m))return null;
    return {key:id,title:header(m,'Subject')||'Parent inquiry',status:messageText(m.payload).trim()||m.snippet||'Parent inquiry',date:day(Number(m.internalDate))};
  });
  return {items:items.filter(Boolean),resolved:[],next:page.nextPageToken||null};
}
export async function attentionPage({handledNotices=new Set(),reopenedNotices=new Set(),paymentLinks=new Map(),ledger,read,labels,mailbox,now,allowOwnerApprovals=false,allowStudioInquiryNotes=false}, kind, cursor='') {
  const root='https://mail.google.com/mail/u/?authuser='+encodeURIComponent(mailbox);
  const result={items:[],resolved:[],next:null,inbox:root+'#inbox'};
  const known=new Map(), policy=inboxPolicy(labels);
  // A page can contain several handled password replies. Share each ledger read within this request.
  const paymentReads=new Map();
  const paymentLedger={list(name,fields){
    if(!paymentReads.has(name))paymentReads.set(name,ledger.list(name,fields));
    return paymentReads.get(name);
  }};
  function add(key,title,status,id,date,ownerApproval=false) {
    result.items.push({key,title,status,date,messageId:id||'',href:mailId(id)?root+'#all/'+id:result.inbox,...(ownerApproval?{ownerApproval:true}:{})});
  }
  async function thread(id) {
    if(!mailId(id))return null;
    try{
      const value=await read('threads/'+id,[...metadata,['metadataHeaders','To']]);
      for(const m of value.messages||[])known.set(m.id,m);
      return value;
    }
    catch(e){if(e.message==='GMAIL_404')return null;throw e;}
  }
  async function search(type,q) {
    const params=[['q',q],['maxResults',String(pageSize)]];
    if(cursor)params.push(['pageToken',cursor]);
    const page=await read(type,params);
    result.next=page.nextPageToken||null;
    return page[type]||[];
  }
  const intake=async()=> (await ledger.list('intake',allowStudioInquiryNotes?[...intakeFields,parentNoteField]:intakeFields)).map(r=>({...r.fields,intakeId:r.id}));
  const registrations=async()=> (await ledger.list('registrations',regFields)).map(r=>({...r.fields,id:r.id}));
  if(kind==='registrations'){
    const [regs,mail]=await Promise.all([registrations(),intake()]);
    const origins=new Set(regs.map(sourceId).filter(Boolean));
    const suppressed=new Set(mail.filter(ignored).map(sourceId));
    const open=regs.filter(r=>!settled(r)&&!suppressed.has(sourceId(r))&&(!r['Next session date']||r['Next session date']>=day(now)));
    const manual=mail.filter(f=>f.Kind==='Registration candidate'&&(allowOwnerApprovals||f.Source!=='Accepted inquiry via Gmail')&&!origins.has(sourceId(f))&&!ignored(f)&&!noReply(f)&&f.Review!=='Matched');
    const page=slicePage([...open.sort((a,b)=>a.id.localeCompare(b.id)),...manual],cursor);
    result.next=page.next;
    const only=links=>linkIds(links).length===1?linkIds(links)[0]:undefined;
    const bookingIds=[...new Set(page.items.map(r=>only(r.Booking)).filter(id=>/^rec[a-zA-Z0-9]{14}$/.test(id)))];
    const terms=bookingIds.map(id=>"{Email key}='Confirmation:"+id+"'");
    let logs=[];
    if(terms.length&&ledger.reportProjection){
      const {records,activity}=ledger.reportProjection();
      logs=bookingIds.flatMap(id=>activity.logs.get('Confirmation:'+id)||[])
        .map(id=>({fields:records.get('Email Draft Log').get(id)}));
    }else if(terms.length){
      logs=await ledger.list('draftLog',['Email key','Status','Sent Gmail ID','Recipient'],
        terms.length===1?terms[0]:'OR('+terms.join(',')+')');
    }
    const statuses=new Map();
    const confirmed=await readInBatches(page.items,async r=>{
      if(r.Kind==='Registration candidate')return false;
      const contact=r['Parent email']?.trim().toLowerCase();
      const booking=only(r.Booking);
      const history=booking?logs.filter(({fields:f})=>f['Email key']==='Confirmation:'+booking):[];
      if(history.length>1){
        statuses.set(r,'Check the conflicting confirmation records for this booking');
        return false;
      }
      const log=history[0]?.fields;
      if(log?.Status==='Sent'){
        if(contact&&mailId(log['Sent Gmail ID'])&&log.Recipient?.trim().toLowerCase()===contact)return true;
        statuses.set(r,'Check the recipient and sent message in booking history');
        return false;
      }
      if(log)statuses.set(r,log.Status==='Draft'?'Confirmation drafted · no verified send':
        'Check the confirmation history for this booking');
      if(/^SS-[A-Z0-9-]{4,100}$/i.test(r.Reference||'')&&/^[a-z0-9._%+-]+@[a-z0-9.-]+$/i.test(contact||'')){
        const q='in:sent -in:drafts to:'+contact+' subject:confirmed subject:"'+r.Reference+'"';
        const found=await read('messages',[['q',q],['maxResults','5']]);
        for(const {id} of found.messages||[]){
          const m=await read('messages/'+id,[['format','metadata'],['metadataHeaders','Subject'],['metadataHeaders','To']]);
          const subject=header(m,'subject').trim(),to=header(m,'to').toLowerCase().trim();
          if(live(m)&&sent(m)&&/registration confirmed\s*\|/i.test(subject)&&subject.toUpperCase().endsWith('| '+r.Reference.toUpperCase())&&(to===contact||to.endsWith('<'+contact+'>')))return true;
        }
      }
      return false;
    });
    for(const [index,r] of page.items.entries()){
      if(confirmed[index])continue;
      if(r.Kind==='Registration candidate')add(sourceId(r)||r.intakeId,r.Subject||'Registration request',r.Source==='Accepted inquiry via Gmail'?r['Next action']:'Registration needs review',sourceId(r),r['Received date'],r.Source==='Accepted inquiry via Gmail');
      else add(r.id,r.Reference||'Website registration',statuses.get(r)||'No confirmation recorded',sourceId(r),r['Received at']?.slice(0,10));
      const item=result.items.at(-1);
      const context=[r.Child||r['Player name'],r['Requested option']||r['Requested training'],r['Next session date']].filter(Boolean).join(' · ');
      if(context)item.context=context;
      if(only(r.Family))item.familyId=only(r.Family);
      if(only(r.Player))item.playerId=only(r.Player);
      if(only(r.Booking))item.bookingId=only(r.Booking);
    }
  }else if(kind==='inquiries'){
    const candidates=new Map();
    const rows=await intake();
    const acceptanceIds=new Set(rows.filter(f=>f.Source==='Accepted inquiry via Gmail').map(sourceId));
    for(const f of rows){
      if(f.Kind!=='Question'||ignored(f))continue;
      const key=f['Gmail thread ID']||sourceId(f);
      if(!key)continue;
      const old=candidates.get(key);
      if(!old || (f['Received date']||'')+(sourceId(f)||'')>(old['Received date']||'')+(sourceId(old)||''))candidates.set(key,f);
    }
    const page=slicePage([...candidates].sort(([a],[b])=>a.localeCompare(b)),cursor);
    result.next=page.next;
    const conversations=await readInBatches(page.items,([key])=>thread(key));
    for(const [index,[key,f]] of page.items.entries()){
      const value=conversations[index];
      const msgs=(value?.messages||[]).filter(m=>live(m)&&!policy.administrative(m)).sort((a,b)=>Number(b.internalDate)-Number(a.internalDate));
      if(value&&!msgs.length||msgs[0]&&sent(msgs[0]))continue;
      const latest=msgs[0], id=latest?.id||sourceId(f);
      if(acceptanceIds.has(id))continue;
      if(noReply(f)&&(!latest||id===sourceId(f)))continue;
      let disposition={};
      if(latest){
        const full=await read('messages/'+id,[['format','full']]);
        const previousSent=msgs.find(m=>sent(m)&&Number(m.internalDate)<Number(latest.internalDate));
        disposition=inquiryDisposition(full,previousSent);
        if(disposition.paymentPassword&&await paymentReplyHandled(paymentLedger,full,msgs))disposition={automaticCompletion:'Payment reply matched to a verified, fully allocated transfer'};
      }
      const draftStatus=id===sourceId(f)&&(f['Reply workflow']==='Awaiting approval'&&f['Gmail draft ID']?'Review the Gmail draft':
        f['Reply workflow']==='Needs review'&&/Inquiry reply draft:/.test(f['Next action']||'')?'No draft confirmed. Check Gmail and Studio Activity.':null);
      add(key,header(latest,'subject')||f.Subject||'Parent inquiry',disposition.category==='advertising'?'Advertising pitch':disposition.automaticCompletion||draftStatus||(latest?'Awaiting reply':'Check reply in Gmail'),id,latest?day(Number(latest.internalDate)):f['Received date']);
      Object.assign(result.items[result.items.length-1],disposition.category?{category:disposition.category}:disposition.automaticCompletion?{automaticCompletion:disposition.automaticCompletion}:{});
      if(allowStudioInquiryNotes&&!disposition.category&&!disposition.automaticCompletion){
        const note=notesFromRow(f[parentNoteField]).find(n=>n.message===id)?.text||(id===sourceId(f)&&studioInquiryNote(f['Next action']));
        if(note)result.items[result.items.length-1].inquiryNote=note;
      }
    }
  }else if(kind==='payments'){
    const depositLabels=[labels.Deposited,labels['Payments - Incoming/Deposited']].filter(Boolean);
    if(!depositLabels.length)throw Error('PAYMENT_LABELS_MISSING');
    const receipts=await ledger.list('payments',['Source payment ID','Direction','Verification','Evidence reference']);
    const verified=new Set(receipts.filter(r=>r.fields.Verification==='Verified'&&r.fields.Direction==='Incoming').flatMap(({fields:f})=>[f['Source payment ID'],...String(f['Evidence reference']||'').split(/[^a-zA-Z0-9_-]+/)]).filter(Boolean));
    const matches=await search('messages','newer_than:30d from:notify@payments.interac.ca');
    const messages=await readInBatches(matches,({id})=>read('messages/'+id,[['format','full']]));
    for(const [index,{id}] of matches.entries()){
      const msg=messages[index];
      known.set(id,msg);
      const note=transferNotice(msg);
      if(!note)continue;
      const key=note.ref?'INTERAC-'+note.ref:msg.threadId||id;
      if(depositLabels.some(label=>msg.labelIds?.includes(label))||note.closed||[key,id,'gmail:'+id,note.ref].some(value=>verified.has(value))){result.resolved.push(key);continue;}
      if(note.incoming)add(key,note.subject,'Awaiting deposit verification',id,day(Number(msg.internalDate)));
    }
  }else if(kind==='other'){
    const [mail,regs]=await Promise.all([intake(),registrations()]);
    const manualItems=[];
    for(const f of mail){
      if(ignored(f)||f.Review==='Matched'||noReply(f))continue;
      const depositReview=f.Kind==='Payment claim'&&f.Review==='Needs clarification';
      const manual=f.Kind==='Other'&&(f.Review==='Needs clarification'||f['Lead stage']==='Follow-up needed'||['Needs review','Awaiting approval','Changes requested','Blocked'].includes(f['Reply workflow']));
      if(depositReview&&handledNotices.has(sourceId(f)))continue;
      if(depositReview||manual)manualItems.push({f,depositReview});
    }
    if(!cursor||/^intake_\d+$/.test(cursor)){
      const page=slicePage(manualItems.sort((a,b)=>a.f.intakeId.localeCompare(b.f.intakeId)),cursor.slice(7));
      const states=await claimPage(ledger,page.items.filter(item=>item.depositReview).map(item=>item.f),paymentLinks,mail);
      for(const {f,depositReview} of page.items){
        const id=sourceId(f),claim=depositReview&&states.get(id?.toLowerCase());
        if((claim?.resolved||claim?.fullyAllocated&&paymentLinks.get(id)===claim.paymentId)&&!reopenedNotices.has(id))continue;
        const status=!depositReview?'Follow-up requested':claim?.resolved?'Owner requested another review of this receipt':
          claim?.status||'Check the original transfer notice';
        add(f['Gmail thread ID']||id||f.intakeId,f.Subject||'Email follow-up',status,id,f['Received date']);
        if(depositReview)result.items.at(-1).paymentClaim=true;
        if(claim?.paymentId){
          const {paymentId,familyId,playerId,bookingId,fullyAllocated,context}=claim;
          Object.assign(result.items.at(-1),{paymentId,familyId,playerId,bookingId,fullyAllocated,context});
        }
      }
      if(page.next){
        result.next='intake_'+page.next;
        return filterReportItems(result,kind,{read,labels},known);
      }
      cursor='';
    }
    const tracked=new Set([...mail.filter(f=>f.Kind!=='Other'||ignored(f)||noReply(f)||f.Review==='Matched').flatMap(f=>[f['Gmail thread ID'],sourceId(f)]),...regs.map(sourceId)].filter(Boolean));
    for(const {f} of manualItems)for(const id of [f['Gmail thread ID'],sourceId(f)])if(id)tracked.add(id);
    const inboxThreads=await search('threads','in:inbox newer_than:30d {is:starred is:important} -category:promotions -category:social -category:forums -from:notify@payments.interac.ca');
    const matches=inboxThreads.filter(({id})=>!tracked.has(id));
    const conversations=await readInBatches(matches,({id})=>thread(id));
    for(const [index,{id}] of matches.entries()){
      const t=conversations[index];
      const msgs=(t?.messages||[]).filter(live).sort((a,b)=>Number(b.internalDate)-Number(a.internalDate));
      const m=msgs[0];
      if(!m||sent(m)||msgs.some(m=>tracked.has(m.id))||!m.labelIds?.includes('INBOX')||!m.labelIds.some(l=>['STARRED','IMPORTANT'].includes(l)))continue;
      const title=header(m,'subject')||'Important email';
      if(policy.administrative(m,title)||!policy.coaching(m,title))continue;
      const full=await read('messages/'+m.id,[['format','full']]);
      const disposition=inquiryDisposition(full);
      add(id,title,disposition.category==='advertising'?'Advertising pitch':'Review in Gmail',m.id,day(Number(m.internalDate)));
      if(disposition.category)result.items[result.items.length-1].category=disposition.category;
    }
  }else throw Error('INVALID_ACTION');
  return filterReportItems(result,kind,{read,labels},known);
}
