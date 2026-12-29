import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {classifyMessage} from './gmail-message.mjs';
import {parentEmailSource} from './studio-parent-notes.mjs';
import {gmailDraftEditUrl} from './draft-mailbox.mjs';
import {gmailInstant} from './correspondence-timing.mjs';
import {isMailId} from './parent-email-notes.mjs';
import {inboxPolicy} from './attention-inbox.mjs';

const intakeFields=['Message ID','Gmail thread ID','Parent email','Source','Kind','Review','Lead stage','Reply workflow','Gmail draft ID','Reply draft link','Next action'];
const statePrefix='studio:reply:source:',queuePrefix='studio:reply:pending:';
const watchPrefix='studio:reply:watch:';
const header=(m,key)=>m?.payload?.headers?.find(h=>h.name.toLowerCase()===key)?.value||'';
const gmailLabels=m=>m?.labelIds||[];
const address=value=>{
 if(typeof value!=='string'||/[\r\n]/.test(value))return '';
 const match=value.trim().match(/^(?:[^<>@]*<([^<>]+)>|([^<>\s]+))$/);
 const email=(match?.[1]||match?.[2]||'').toLowerCase();
 return /^[a-z0-9.!#$%&'*+/=?^_~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)?email:'';
};
const messageHeader=value=>/^<[^<>\s]+@[^<>\s]+>$/.test(value);
const reference=id=>'<ss-inquiry-'+id.toLowerCase()+'@starsoccer.ca>';
const replyIndex=original=>'studio:reply:rfc:'+createHash('sha256').update(original).digest('hex');
const formThread=thread=>'studio:reply:form:'+thread;
const closed=f=>['Ignore','Duplicate','Matched'].includes(f.Review)||['Contacted','Registered','Closed','Trial booked','Trial completed'].includes(f['Lead stage']);
const stopped=f=>['Sent - confirmed','No reply needed','Changes requested','Blocked','Awaiting approval'].includes(f['Reply workflow']);
const ownerAddress=v=>v==='starsoccervancouver@gmail.com'||v.endsWith('@starsoccer.ca');

export function inquiryReplySource(message,labels,owner){
 const id=message?.id,thread=message?.threadId;
 if(!isMailId(id)||!isMailId(thread)||!Number.isFinite(Number(message.internalDate))||
    gmailLabels(message).some(v=>['SENT','DRAFT','TRASH','SPAM','CHAT','CATEGORY_PROMOTIONS','CATEGORY_SOCIAL'].includes(v)))return null;
 const subject=header(message,'subject').trim(),original=header(message,'message-id').trim();
 if(!subject||subject.length>350||/[\r\n]/.test(subject)||!messageHeader(original)||header(message,'references')||header(message,'in-reply-to')||
    /^(?:(?:re|fw|fwd):|\[?(?:owner )?test\b)/i.test(subject)||inboxPolicy(labels).administrative(message))return null;
 const sender=address(header(message,'from')),replyTo=header(message,'reply-to');
 const parsed=classifyMessage(message,labels,owner);
 if(!sender||!parsed||!['inquiry','private-inquiry'].includes(parsed.type))return null;
 const contact=address(parsed.contact),provider=/@(?:formsubmit\.co|formspree\.io)$/.test(sender);
 if(!contact||ownerAddress(contact)||contact===address(owner)||/@(?:formsubmit\.co|formspree\.io)$/.test(contact)||replyTo&&address(replyTo)!==contact)return null;
 if(provider){
  if(!parsed.websiteInquiry&&parsed.type!=='private-inquiry')return null;
 }else{
  const parent=parentEmailSource(message,labels,owner);
  if(!parent?.firstContact||parent.reply||parent.contact!==contact||sender!==contact)return null;
 }
 return {id,thread,contact,subject,original,standalone:provider,received:Number(message.internalDate)};
}

const normalizedSubject=value=>value.replace(/^(?:(?:re|fw|fwd):\s*)+/i,'').trim().toLowerCase();
function relatedElsewhere(source,msg){
 const labels=gmailLabels(msg);
 if(!labels.some(l=>l==='SENT'||l==='DRAFT')||Number(msg.internalDate)<source.received||
    address(header(msg,'to'))!==source.contact||header(msg,'list-unsubscribe'))return false;
 const refs=header(msg,'references')+' '+header(msg,'in-reply-to');
 if(refs.split(/\s+/).includes(source.original))return 'handled';
 const title=normalizedSubject(header(msg,'subject'));
 if(title===normalizedSubject(source.subject))return 'handled';
 // A directly addressed conversation can be answered from a coach alias under a different subject.
 // Ignore bulk mail and standard transactions; hold other one-to-one correspondence for the owner.
 if(header(msg,'cc')||header(msg,'bcc')||/\b(?:receipt|invoice|newsletter|payment received|weekly digest|camps are open)\b/i.test(title))return false;
 if(labels.includes('SENT')&&!ownerAddress(address(header(msg,'from'))))return false;
 if(normalizedSubject(source.subject)==='star soccer private coaching inquiry'&&
    /^star soccer\s*(?:[|–-]\s*)?private coaching availability$/i.test(title))return 'handled';
 return 'review';
}
async function priorCorrespondence(read,s){
 const thread=await read('threads/'+s.thread,[['format','metadata']]);
 if(thread.id!==s.thread||!thread.messages?.some(m=>m.id===s.id))return 'review';
 for(const msg of thread.messages){
  if(msg.id===s.id)continue;
  // Gmail can group unrelated Formspree notifications under one title.
  // Never reply to that provider thread. Check the guardian's mailbox
  // history separately below, including earlier standalone drafts.
  if(s.standalone&&address(header(msg,'to'))!==s.contact&&address(header(msg,'from'))!==s.contact)continue;
  const tags=gmailLabels(msg);
  if(tags.includes('DRAFT')||tags.includes('SENT'))return 'handled';
  const other=address(header(msg,'reply-to')||header(msg,'from'));
  if(other&&other!==s.contact||Number(msg.internalDate)>s.received)return 'review';
 }
 const page=await read('messages',[['q','in:anywhere {in:drafts in:sent} to:'+s.contact+' after:'+Math.floor(s.received/1000-1)],['maxResults','20']]);
 let ambiguous=false;
 for(const hit of page.messages||[]){
  const msg=await read('messages/'+hit.id,[['format','metadata']]);
  const result=relatedElsewhere(s,msg);
  if(result==='handled')return result;
  if(result==='review')ambiguous=true;
 }
 return ambiguous||page.nextPageToken?'review':null;
}

export function inquiryReplyMime(s,body,sender){
 const encoded=v=>Buffer.from(v,'utf8').toString('base64');
 const text=sender?body.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/\r?\n/g,'<br>')+
   '<br><br>'+sender.signature:body;
 const raw=[...(sender?['From: '+sender.alias]:[]),'To: '+s.contact,
  'Subject: =?UTF-8?B?'+encoded(s.standalone?s.subject:'Re: '+s.subject)+'?=',
  'Message-ID: '+reference(s.id),...(s.standalone?[]:['In-Reply-To: '+s.original,'References: '+s.original]),
  'MIME-Version: 1.0','Content-Type: text/'+(sender?'html':'plain')+'; charset=UTF-8','Content-Transfer-Encoding: base64','',
  encoded(text).match(/.{1,76}/g).join('\r\n')].join('\r\n');
 return {...(s.standalone?{}:{threadId:s.thread}),raw:Buffer.from(raw).toString('base64url')};
}

const correctThread=(s,m)=>isMailId(m?.threadId)&&(s.standalone?m.threadId!==s.thread:m.threadId===s.thread);
async function recover(read,s){
 const page=await read('drafts',[['q','in:drafts rfc822msgid:'+reference(s.id).slice(1,-1)],['maxResults','2']]);
 if(page.nextPageToken||page.drafts?.length!==1)return null;
 const d=await read('drafts/'+encodeURIComponent(page.drafts[0].id),[['format','metadata']]),m=d.message;
 if(!m||!correctThread(s,m)||!gmailLabels(m).includes('DRAFT')||gmailLabels(m).some(v=>['TRASH','SENT'].includes(v))||address(header(m,'to'))!==s.contact||
    header(m,'cc')||header(m,'bcc')||header(m,'in-reply-to')!==(s.standalone?'':s.original)||header(m,'message-id').toLowerCase()!==reference(s.id))return null;
 return d;
}

export function studioInquiryReplies({db,storage,read,create,labels,owner,clock=Date.now,verifiedSender,ensureIntake}){
 async function process(input){
  const {messageId:id,operation}=input,write=operation==='reply-draft',key=statePrefix+id;
  const existing=await storage.get(key);
  if(existing?.phase==='done')return {status:'existing'};
  let message;
  try{message=await read('messages/'+id,[['format','full']]);}
  catch(error){if(error.message==='GMAIL_404')return {status:'skip'};throw error;}
  const source=message.id===id&&inquiryReplySource(message,labels,owner);
  if(!source)return {status:'skip'};
  const find=()=>db.list('intake',intakeFields,"{Message ID}='"+id+"'");
  let rows=await find();
  // The Workspace starter can beat Gmail history. Use the same native
  // intake upsert for this exact first message, never a registration.
  if(!rows.length&&operation==='reply-check'&&ensureIntake){
   const event=classifyMessage(message,labels,owner);
   if(!['inquiry','private-inquiry'].includes(event?.type)||event.id!==id||clock()-source.received>86400000)return {status:'skip'};
   await ensureIntake(event);
   rows=await find();
  }
  if(!rows.length&&!write)return {status:'queued'};
  if(rows.length>1)return {status:'review'};
  const row=rows[0],f=row?.fields;
  if(f&&(f['Message ID']!==id||f['Gmail thread ID']!==source.thread||address(f['Parent email'])!==source.contact||
     f.Source!=='Star Soccer Gmail'||f.Kind!=='Question'||closed(f)))return {status:'skip'};
  if(f?.['Gmail draft ID']||f?.['Reply draft link']||f&&stopped(f))return {status:'existing'};
  async function review(reason){
   if((write||operation==='watch')&&f){
    const action='Inquiry reply draft: '+reason;
    const prior=f['Next action']||'';
    if(!prior.includes(action))await db.save('intake',{'Reply workflow':'Needs review','Next action':[prior,action].filter(Boolean).join('\n')},{id:row.id});
   }
   return {status:'review'};
  }
  let draft=existing?.draft;
  if(existing?.phase==='creating'&&!draft){
   draft=await recover(read,source);
   if(!draft){
    if(clock()-existing.at<300000)return {status:write?'queued':'review'};
    return review('Check Gmail for the original draft before preparing a replacement.');
   }
  }
  if(!draft){
   const prior=await priorCorrespondence(read,source);
   if(prior==='review')return review('Check related messages in Gmail before replying.');
   if(prior)return {status:prior};
  }
  if(operation==='watch'&&!draft)return review('Studio checked this inquiry but no draft was saved. Check Gmail and Studio Activity.');
  if(!write)return {status:draft?'existing':'eligible'};
  if(!row){await storage.put('q:'+id,true);return {status:'queued'};}
  if(!draft){
   // A sender lookup is read-only. Failure must not reserve a Gmail POST.
   const sender=await verifiedSender?.();
   const acquired=await storage.transaction(async tx=>{
    if(await tx.get(key))return false;
    await tx.put(key,{phase:'creating',at:clock()});return true;
   });
   if(!acquired)return {status:'review'};
   try{draft=await create(inquiryReplyMime(source,input.replyBody,sender));}
   catch(error){
    if(/^GMAIL_(401|403|429)$/.test(error.message))await storage.delete(key);
    throw error;
   }
   if(!draft?.id||!correctThread(source,draft.message)||!isMailId(draft.message?.id))throw Error('INQUIRY_DRAFT_UNCERTAIN');
   draft={id:draft.id,message:{id:draft.message.id,threadId:draft.message.threadId},
    activity:{firstDraftAt:gmailInstant(draft.message.internalDate),draftObservedAt:new Date(clock()).toISOString()}};
  }
  await storage.put(key,{phase:'link',draft});
  const link=gmailDraftEditUrl(owner,draft);
  if(!link)return {status:'review'};
  if(source.standalone)await storage.put(formThread(draft.message.threadId),id);
  else await storage.put(replyIndex(source.original),id);
  await db.save('intake',{'Reply workflow':'Awaiting approval','Gmail draft ID':draft.id,'Reply draft link':link},{id:row.id,
   activity:{...draft.activity,draftThread:draft.message.threadId}});
  await storage.put(key,{phase:'done',draftId:draft.id,...(source.standalone?{formThread:draft.message.threadId,originalThread:source.thread}:{})});
  return {status:'drafted'};
 }

 async function run(input){
  const key=queuePrefix+input.messageId;
  const watch=watchPrefix+input.messageId;
  if(input.operation==='reply-check'){
   const result=await process(input);
   if(result.status==='eligible'&&db.nativeCampPlacement&&(await storage.get(watch))==null)await storage.put(watch,clock());
   return result;
  }
  const pending=await storage.get(key);
  if(!pending)await storage.put(key,{input,at:clock(),next:clock()+60000,attempts:0});
  const result=await process(pending?.input||input);
  if(result.status!=='queued')await storage.delete(key);
  if(result.status!=='queued'&&await storage.get(watch)!=null)await storage.delete(watch);
  return result;
 }
 async function replay(){
  const now=clock(),items=await storage.list({prefix:queuePrefix,limit:64});
  if(db.nativeCampPlacement){
   // The second Studio decision can exit cleanly without calling the
   // save step. A watch can only flag the exact inquiry, never draft.
   const watches=await storage.list({prefix:watchPrefix,limit:64});
   for(const [key,at] of [...watches].filter(([,at])=>now-at>=10*60000).slice(0,2)){
    const messageId=key.slice(watchPrefix.length);
    try{
     const result=await process({messageId,operation:'watch'});
     if(result.status!=='queued'||now-at>86400000)await storage.delete(key);
    }catch{if(now-at>86400000)await storage.delete(key);}
   }
  }
  for(const [key,entry] of [...items].filter(([,e])=>e.next<=now).sort((a,b)=>a[1].next-b[1].next).slice(0,2)){
   if(now-entry.at>86400000){await storage.delete(key);continue;}
   let out;
   try{out=await process(entry.input);}catch{/* Retry the saved draft intent. */}
   if(out&&out.status!=='queued'){await storage.delete(key);continue;}
   const attempts=entry.attempts+1;
   await storage.put(key,{...entry,attempts,next:now+Math.min(3600000,60000*2**Math.min(attempts,6))});
  }
 }
 return {run,replay};
}

// A real send is observed on the existing Gmail history feed. Saving or editing a draft cannot close an inquiry.
export async function observeInquiryReplySent({message,storage,db}){
 const tags=gmailLabels(message),original=header(message,'in-reply-to').trim();
 if(!tags.includes('SENT')||tags.some(x=>['DRAFT','TRASH','SPAM'].includes(x))||!isMailId(message.threadId)||
    !isMailId(message.id)||!ownerAddress(address(header(message,'from')))||header(message,'cc')||header(message,'bcc'))return;
 const standalone=!original&&!header(message,'references');
 if(!standalone&&!messageHeader(original))return;
 const id=await storage.get(standalone?formThread(message.threadId):replyIndex(original));
 if(!isMailId(id))return;
 const state=await storage.get(statePrefix+id);
 const draftId=state?.draftId||state?.draft?.id;
 if(!draftId||standalone&&state.formThread!==message.threadId)return;
 const rows=await db.list('intake',intakeFields,"{Message ID}='"+id+"'");
 const row=rows.length===1&&rows[0],f=row?.fields;
 if(!f||f['Gmail thread ID']!==(standalone?state.originalThread:message.threadId)||address(f['Parent email'])!==address(header(message,'to'))||
    f['Gmail draft ID']!==draftId||f['Reply workflow']!=='Awaiting approval')return;
 const link='https://mail.google.com/mail/u/?authuser=romeo%40starsoccer.ca#all/'+message.id;
 await db.save('intake',{'Reply workflow':'Sent - confirmed','Next action':[f['Next action'],'Inquiry reply verified in Gmail Sent: '+link].filter(Boolean).join('\n')},
  {id:row.id,activity:{sentId:message.id,sentAt:gmailInstant(message.internalDate)}});
}
