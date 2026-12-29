import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {parentReportMime} from './parent-report-email.mjs';
import {marker} from './draft-rules.mjs';
import {classifyMessage} from './gmail-message.mjs';
import {possiblePriorConfirmation} from './confirmation-drafts.mjs';
import {gmailInstant} from './correspondence-timing.mjs';
const root='https://gmail.googleapis.com/gmail/v1/users/me/';
const quote=s=>'"'+String(s||'').replace(/["\\\r\n]/g,' ')+'"';
const header=(m,n)=>m.payload?.headers?.find(h=>h.name.toLowerCase()===n)?.value||'';
const addr=(m,n)=>header(m,n).trim().toLowerCase().replace(/^.*<([^>]+)>.*$/,'$1');
const encoded=s=>'=?UTF-8?B?'+Buffer.from(s).toString('base64')+'?=';
export function gmailDraftEditUrl(owner,draft){
 if(!owner||!/^[^\s@]+@[^\s@]+$/.test(owner))return null;
 const compose='https://mail.google.com/mail/u/?authuser='+encodeURIComponent(owner)+'#drafts?compose=';
 const {id,threadId}=draft.message;
 // Gmail's compose window uses a decimal thread ID and the stable draft ID.
 // Parse the hex string directly as BigInt: Gmail IDs exceed Number precision.
 if(/^r-?\d+$/.test(draft.id)&&/^[a-f\d]{1,16}$/i.test(threadId||'')){
  return compose+'%23thread-f:'+BigInt('0x'+threadId).toString()+'%2Bmsg-a:'+draft.id;
 }
 // Gmail also resolves its current message ID to the existing compose window.
 return /^[a-f\d]{1,16}$/i.test(id||'')?compose+id:null;
}
export const trashedDraft=draft=>draft?.message?.labelIds?.includes('TRASH')===true;
// Some older event notifications carry only the tagged subject. Missing
// addresses there must still be verified on the provider message below.
function matchesEnvelope(message,owner,to,partial=false){
 const headers=message.payload?.headers||[];
 if(headers.some(h=>/^(?:cc|bcc|resent-.+)$/i.test(h.name)))return false;
 for(const [name,expected] of [['to',to],['from',owner]]){
  const values=headers.filter(h=>h.name.toLowerCase()===name);
  if(!values.length&&(partial||name==='from'&&!owner))continue;
  if(values.length!==1||typeof values[0].value!=='string')return false;
  const address=values[0].value.trim().replace(/^"(?:[^"\\]|\\.)*"\s*(?=<)/,'');
  if(/[;,]/.test(address)||address.split('@').length!==2||
    expected&&addr(message,name)!==expected.toLowerCase())return false;
 }
 return true;
}
const verifiedEnvelope=(message,owner,to)=>!!to&&message.labelIds?.includes('SENT')&&
 !message.labelIds.includes('DRAFT')&&matchesEnvelope(message,owner,to);
// A subject edit can change both thread and Message-ID. The original
// generated body already contains one unique per-booking footer. Refuse
// quoted replies, forwarded copies, extra recipients and competing keys.
export function managedReference(message,owner,to){
 return managedEvidence(message,owner,to)?.reference||null;
}
function managedEvidence(message,owner,to,draft=false){
 const headers=message.payload?.headers||[];
 const subject=header(message,'subject').replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi,(_,s)=>Buffer.from(s,'base64').toString('utf8'));
 if(/^\s*(?:re|fw|fwd):/i.test(subject)||headers.some(h=>/^(?:in-reply-to|references)$/i.test(h.name))||
    ['subject','message-id'].some(key=>headers.filter(h=>h.name.toLowerCase()===key).length>1))return null;
 const tagged=subject.match(/\bSSMAIL-[0-9a-f]{22}\b/ig)||[];
 // Gmail can omit From on an unsent draft. Its sole recipient must still
 // match, and a supplied sender must still belong to this mailbox.
 if(draft&&(!to||addr(message,'to')!==to.toLowerCase()))return null;
 if(tagged.length>1||!tagged.length&&!owner||!matchesEnvelope(message,owner,to,draft||!!tagged.length))return null;
 const messageId=header(message,'message-id').trim().match(/^<(SSMAIL-[0-9a-f]{22})@starsoccer\.ca>$/i)?.[1];
 const keys=new Set(tagged.map(tag=>tag.toLowerCase()));
 const bookings=new Set();
 if(messageId)keys.add(messageId.toLowerCase());
 function inspect(part){
  if(part?.filename)return true;
  if(/^text\/(html|plain)$/.test(part?.mimeType)&&part.body?.data){
   if(part.body.data.length>512000)return false;
   const text=Buffer.from(part.body.data,'base64url').toString('utf8');
   if(/<blockquote|gmail_quote|^>|forwarded message|wrote:\s*$/im.test(text))return false;
   const refs=[...text.matchAll(/Email reference:\s*(SSMAIL-[0-9a-f]{22})\b/ig)];
   if(refs.length>1)return false;
   if(refs.length)keys.add(refs[0][1].toLowerCase());
   for(const match of text.matchAll(/Booking reference:\s*(SS-[A-Z0-9-]{4,100})\b/ig))bookings.add(match[1].toUpperCase());
  }
  return (part?.parts||[]).every(inspect);
 }
 return inspect(message.payload)&&keys.size===1?{reference:[...keys][0],bookings}:null;
}
function exactReference(message,reference){
 const subject=header(message,'subject').replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi,(_,s)=>Buffer.from(s,'base64').toString('utf8'));
 return header(message,'message-id').toLowerCase()==='<'+reference.toLowerCase()+'@starsoccer.ca>'||
  !/^\s*(?:re|fw|fwd):/i.test(subject)&&subject.trim().endsWith(reference);
}
export function mime(c,to=c.to){
 const body=Buffer.from(c.html).toString('base64').match(/.{1,76}/g).join('\r\n');
 return Buffer.from([...(c.from?['From: '+c.from]:[]),'To: '+to,'Subject: '+encoded(c.subject),'Message-ID: <'+marker(c.key)+'@starsoccer.ca>',
  'MIME-Version: 1.0','Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',body].join('\r\n')).toString('base64url');
}
export function draftMailbox({read,fetchFn,access,owner}){
 const verifiedTimes=new Map();
 let sender;
 async function verifiedSender(){
  if(!/^[\w.%+'-]+@[\w.-]+\.[a-z]{2,}$/i.test(owner))throw Error('GMAIL_SENDER');
  const alias=owner.toLowerCase();
  sender??=await read('settings/sendAs/'+encodeURIComponent(alias),[['fields','sendAsEmail,isPrimary,verificationStatus,signature']]);
  // Gmail documents verificationStatus for custom aliases only. Never
  // substitute a different default address or relax a pending alias.
  if(sender?.sendAsEmail?.toLowerCase()!==alias||
     !(sender.verificationStatus==='accepted'||sender.isPrimary===true&&
       (sender.verificationStatus==null||sender.verificationStatus==='verificationStatusUnspecified')))throw Error('GMAIL_SENDER');
  if(typeof sender.signature!=='string'||!sender.signature.trim()||/<(?:script|form|iframe)\b|\bSSMAIL-/i.test(sender.signature))throw Error('GMAIL_SIGNATURE');
  return {alias,signature:sender.signature};
 }
 async function withSignature(c){
  const {alias,signature}=await verifiedSender();
  const start=c.html.search(/<div\b[^>]*\bclass=["']gmail_signature["']/i);
  const end=c.html.indexOf('</td>',start);
  if(start<0||end<0||c.html.indexOf('class="gmail_signature"',start+50)>=0)throw Error('GMAIL_SIGNATURE_LAYOUT');
  return {...c,from:alias,html:c.html.slice(0,start)+signature+c.html.slice(end)};
 }
 function verifiedMessage(m){
  const at=gmailInstant(m.internalDate);
  if(at)verifiedTimes.set(m.id,at);
  return m.id;
 }
 async function write(path,method,message){
  const r=await fetchFn(new URL(path,root),{method,redirect:'manual',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({message})});
  if(!r.ok)throw Error('GMAIL_'+r.status);
  return r.json();
 }
 const info=async id=>read('messages/'+encodeURIComponent(id),[['format','metadata']]);
 const search=async q=>(await read('messages',[['q',q],['maxResults','10']])).messages||[];
 async function priorConfirmation(c){
  const where='in:anywhere {in:sent in:drafts} ',tag=marker(c.key);
  if((await search(where+quote(tag))).length)return true;
  const exactBooking=where+quote(c.lookup),queries=[exactBooking];
  const since=Date.parse(c.registeredAt);
  const dates=c.sourceSessions?.map(session=>session.Date);
  const firstDate=c.acceptedDate;
  const dateTerms=/^\d{4}-\d{2}-\d{2}$/.test(firstDate||'')?
   [firstDate,...['long','short'].map(month=>new Intl.DateTimeFormat('en-US',{month,day:'numeric',timeZone:'UTC'})
    .format(new Date(firstDate+'T12:00:00Z')))].map(quote).join(' '):'';
  for(const guardian of c.guardianEmails||[c.to]){
   const target=where+'to:'+guardian+' '+quote(c.child)+' ';
   const received=Number.isFinite(since)?' after:'+Math.floor(since/1000-86400):'';
   queries.push(target+'{subject:confirm subject:registration}'+(received||' '+quote(firstDate)));
   if(dateTerms)queries.push(target+'subject:"Star Soccer" {'+dateTerms+'}'+received);
  }
  for(const query of queries){
   let token;
   do{
    const params=[['q',query],['maxResults','100']];if(token)params.push(['pageToken',token]);
    const page=await read('messages',params);
    for(const hit of page.messages||[]){
     const exact=query===exactBooking;
     const m=exact?await info(hit.id):await read('messages/'+encodeURIComponent(hit.id),[['format','full']]);
     if(!possiblePriorConfirmation(header(m,'subject'),c.lookup,tag,dates,exact))continue;
     // A returning player's earlier clean subject looks identical. Only
     // dismiss a broad hit with distinct booking AND correspondence keys.
     if(!exact&&owner&&m.id===hit.id){
      const draft=m.labelIds?.includes('DRAFT'),recipient=addr(m,'to');
      const outgoing=draft ? !m.labelIds.includes('SENT') : verifiedEnvelope(m,owner,recipient);
      if(outgoing&&(c.guardianEmails||[c.to]).includes(recipient)){
       const prior=managedEvidence(m,owner,recipient,draft);
       if(prior&&prior.reference!==tag.toLowerCase()&&prior.bookings.size===1&&
          !prior.bookings.has(c.lookup.toUpperCase()))continue;
      }
     }
     return true;
    }
    token=page.nextPageToken;
   }while(token);
  }
  return false;
 }
 async function currentLabels(draft){
  if(!draft?.message?.id||trashedDraft(draft))return draft;
  const current=await read('messages/'+encodeURIComponent(draft.message.id),[['format','minimal']]);
  if(current.id!==draft.message.id||!Array.isArray(current.labelIds))throw Error('GMAIL_DRAFT_UNAVAILABLE');
  return {...draft,message:{...draft.message,labelIds:current.labelIds}};
 }
 async function getDraft(id,{threadId,key}={}){
  try{
   // The message's current labels determine whether the owner moved it to Trash.
   return await currentLabels(await read('drafts/'+encodeURIComponent(id),[['format','minimal']]));
  }catch(e){if(e.message!=='GMAIL_404')throw e;}
  if(!threadId||!key)return null;
  // Gmail can remove the draft wrapper while retaining its trashed message.
  let thread;try{thread=await read('threads/'+encodeURIComponent(threadId),[['format','metadata']]);}catch(e){if(e.message!=='GMAIL_404')throw e;}
  const message=thread?.messages?.find(m=>m.labelIds?.includes('DRAFT')&&m.labelIds.includes('TRASH')&&
   (m.id===threadId||exactReference(m,marker(key))));
  return message?{id,message}:null;
 }
 return {
  getDraft,withSignature,verifiedSender,
  async registrationSource(id){
   if(!/^[a-f0-9]{10,32}$/i.test(id))return null;
   let message;
   try{message=await read('messages/'+id,[['format','full']]);}catch(e){if(e.message==='GMAIL_404')return null;throw e;}
   if(message.id!==id||!message.payload||!Number.isFinite(Number(message.internalDate)))return null;
   return classifyMessage(message,{},owner);
  },
  async findManagedDraft(key,to){
   const ref=marker(key), messageId='<'+ref+'@starsoccer.ca>';
   const page=await read('drafts',[['q','in:drafts rfc822msgid:'+ref+'@starsoccer.ca'],['maxResults','2']]);
   if(page.nextPageToken||page.drafts?.length!==1)return null;
   const confirmation=key.startsWith('Confirmation:');
   const d=await read('drafts/'+encodeURIComponent(page.drafts[0].id),[['format',confirmation?'full':'metadata']]);
   const m=d.message;
   if(!m?.labelIds?.includes('DRAFT')||m.labelIds.includes('TRASH')||addr(m,'to')!==to ||
      header(m,'message-id')!==messageId||
      header(m,'cc')||header(m,'bcc')||header(m,'to').includes(','))return null;
   if(confirmation){
    if(d.id!==page.drafts[0].id||m.labelIds.includes('SENT')||managedEvidence(m,owner,to,true)?.reference!==ref.toLowerCase())return null;
   }else if(!header(m,'subject').includes(ref))return null;
   return d;
  },
  sentTime:id=>verifiedTimes.get(id),
  async sent(id,to){const m=await info(id);return m.id===id&&verifiedEnvelope(m,owner,to)?verifiedMessage(m):null;},
  async prior(c){
   if(c.kind==='Confirmation')return priorConfirmation(c);
   const q='in:anywhere {in:sent in:drafts} to:'+c.to+' ';
   if(await search(q+quote(marker(c.key))).then(x=>x.length))return true;
   const queries=[];
   if(c.lookup)queries.push(quote(c.lookup));
   if(c.kind==='Receipt'){
    // If the posting day is unknown, guard against a manual receipt that
    // predates the verified allocation or uses a differently formatted amount.
    if(c.issueDay){
     const start=Date.parse(c.searchSince);
     queries.push('{subject:receipt subject:"payment received"}'+(Number.isFinite(start)?' after:'+(Math.floor(start/1000)-86400):''));
    }
    else queries.push('subject:receipt '+quote(c.paymentAmount)+' after:'+String(Math.floor(Date.parse(c.paymentDate)/1000)-86400));
   }
   if(c.kind==='Renewal')queries.push('subject:renew '+quote(c.child)+' after:'+Math.floor(Date.parse(c.expiry)/1000-21*86400));
   for(const extra of queries){
    for(const hit of await search(q+extra)){
     const m=await info(hit.id),tag=header(m,'subject').match(/SSMAIL-[a-f0-9]{22}/i)?.[0];
     if(!tag||tag.toLowerCase()===marker(c.key).toLowerCase())return true;
    }
   }
   return false;
  },
  async manualReceipt(c){
   if(!c.manual||!owner)return null;
   const page=await read('messages',[['q','{in:sent in:drafts} to:'+c.to+' subject:receipt after:'+Math.floor(Date.parse(c.paymentDate)/1000-86400)],['maxResults','10']]);
   if(page.nextPageToken)return null;
   const matches=[];
   for(const hit of page.messages||[]){
    const m=await read('messages/'+encodeURIComponent(hit.id),[['format','full']]);
    if(m.labelIds?.includes('DRAFT'))return null;
    if(!m.labelIds?.includes('SENT')||m.labelIds.includes('TRASH')||addr(m,'from')!==owner.toLowerCase()||
       addr(m,'to')!==c.to||/[;,]/.test(header(m,'to'))||header(m,'cc')||header(m,'bcc')||
       !/receipt/i.test(header(m,'subject'))||/^(re|fw|fwd):|SSMAIL-/i.test(header(m,'subject')))continue;
    const plain=p=>p?.mimeType==='text/plain'&&!p.filename?[p.body?.data]:(p?.parts||[]).flatMap(plain);
    const parts=plain(m.payload);if(parts.length!==1||!parts[0])continue;
    const body=Buffer.from(parts[0],'base64url').toString('utf8').toLowerCase().replaceAll('\u2019',"'").replaceAll('*','').replace(/\r/g,'');
    if(/^>|forwarded message|wrote:\s*$/im.test(body))continue;
    const session=new Intl.DateTimeFormat('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric',timeZone:'UTC'}).format(new Date(c.manual.session+'T12:00:00Z')).toLowerCase();
    const [year,month,day]=c.paymentDate.split('-');
    const lines=body.split('\n').map(s=>s.trim());
    if(body.replace(/\s+/g,' ').includes("this receipt is for "+c.manual.child.toLowerCase()+"'s star soccer drop-in on "+session)&&
       lines.includes('amount: $'+c.paymentAmount+' cad')&&lines.includes('payment method: interac e-transfer')&&
       lines.includes('date received: '+Number(month)+'/'+Number(day)+'/'+year))matches.push(m);
   }
   return matches.length===1?matches[0]:null;
  },
  async findSent(key,log,{exact=false}={}){
   const to=log.Recipient;
   const ref=marker(key);
   const valid=m=>verifiedEnvelope(m,owner,to);
   const page=await read('messages',[['q','in:sent {rfc822msgid:'+ref+'@starsoccer.ca "'+ref+'"}'],['maxResults','10']]);
   if(page.nextPageToken)return null;
   const hits=[];
   for(const {id} of page.messages||[]){
    const m=await read('messages/'+encodeURIComponent(id),[['format','full']]);
    if(m.id===id&&valid(m)&&managedReference(m,owner,to)===ref.toLowerCase())hits.push(m);
   }
   if(hits.length===1)return verifiedMessage(hits[0]);
   if(!hits.length&&log['Gmail thread ID']){
    let t;try{t=await read('threads/'+encodeURIComponent(log['Gmail thread ID']),[['format','full']]);}catch(e){if(e.message!=='GMAIL_404')throw e;}
    const messages=t?.messages||[];
    const needReference=exact||messages.some(m=>m.labelIds?.includes('DRAFT')&&m.labelIds.includes('TRASH'));
    const sent=messages.filter(m=>valid(m)&&managedReference(m,owner,to)===ref.toLowerCase()&&(!needReference||exactReference(m,ref)));
    if(sent.length===1)return verifiedMessage(sent[0]);
   }
   return null;
  },
  create:c=>write('drafts','POST',{raw:mime(c)}),
  createInquiryReply:message=>write('drafts','POST',message),
  createReportDraft:c=>write('drafts','POST',{raw:parentReportMime(c)}),
  async findReportDraft({draftId,reference,recipient,filename,digest}){
   if(!draftId){
    const matches=await read('drafts',[['q','in:drafts rfc822msgid:'+reference+'@starsoccer.ca'],['maxResults','2']]);
    if(matches.nextPageToken||matches.drafts?.length!==1)return null;
    draftId=matches.drafts[0].id;
   }
   const path='drafts/'+encodeURIComponent(draftId);
   let draft;
   try{
    draft=await read(path,[['format','full']]);
    if(!draft.message?.id||!draft.message.labelIds?.includes('DRAFT')||draft.message.labelIds.includes('SENT'))return null;
    draft=await currentLabels(draft);
   }catch(error){if(error.message==='GMAIL_404')return null;throw error;}
   const m=draft.message, headers=m?.payload?.headers||[];
   if(draft.id!==draftId||!m?.labelIds?.includes('DRAFT')||m.labelIds.some(v=>v==='TRASH'||v==='SENT')||
      headers.filter(h=>h.name.toLowerCase()==='to').length!==1||
      header(m,'to').trim().toLowerCase()!==recipient||headers.some(h=>/^(?:cc|bcc|resent-.*)$/i.test(h.name))||
      header(m,'message-id')!=='<'+reference+'@starsoccer.ca>'||m.payload.mimeType!=='multipart/mixed')return null;
   const parts=m.payload.parts||[];
   const attachment=parts.find(p=>p.mimeType==='application/pdf'&&p.filename===filename);
   if(parts.length!==2||!parts.some(p=>p.mimeType==='text/plain'&&!p.filename)||!attachment)return null;
   let encoded=attachment.body?.data;
   if(!encoded&&attachment.body?.attachmentId){
    const attachmentPath='messages/'+encodeURIComponent(m.id)+'/attachments/'+encodeURIComponent(attachment.body.attachmentId);
    encoded=(await read(attachmentPath)).data;
   }
   if(typeof encoded!=='string'||createHash('sha256').update(Buffer.from(encoded,'base64url')).digest('hex')!==digest)return null;
   return {id:draftId,draftUrl:gmailDraftEditUrl(owner,draft)};
  },
  async reviseReceipt(id,c,state,signature,beforeWrite){
   const section=c.receiptAnchor+c.allocationHtml;
   const previousSignature=list=>signature({...c,html:c.html.replace(section,()=>c.receiptAnchor+list)});
   // Only allocation changes may update a receipt already addressed to a family.
   if(state.allocationHtml!==undefined && previousSignature(state.allocationHtml)!==state.signature)return 'changed';
   const path='drafts/'+encodeURIComponent(id);
   const draft=await currentLabels(await read(path,[['format','raw']]));
   if(trashedDraft(draft))return 'trashed';
   const {message}=draft;
   if(!message?.raw)throw Error('GMAIL_DRAFT_UNAVAILABLE');
   const raw=Buffer.from(message.raw,'base64url').toString('latin1');
   const boundary=/\r?\n\r?\n/.exec(raw);
   if(!boundary)return 'review';
   const headers=raw.slice(0,boundary.index);
   const unfolded=headers.replace(/\r?\n[ \t]+/g,' ');
   const to=unfolded.match(/^To:[^\r\n]+/gim)||[];
   if(to.length!==1||to[0].split('@').length!==2||to[0].slice(3).trim().toLowerCase().replace(/^.*<([^>]+)>$/,'$1')!==c.to||
      /^(?:Cc|Bcc|Resent-To|Resent-Cc|Resent-Bcc|Content-Length):/im.test(headers)||
      !/^Content-Type:\s*text\/html\s*;\s*charset=["']?utf-8\b/im.test(headers)||
      !/^Content-Transfer-Encoding:[ \t]*base64[ \t]*\r?$/im.test(headers))return 'review';
   const offset=boundary.index+boundary[0].length;
   const html=Buffer.from(raw.slice(offset),'base64').toString('utf8');
   const start=html.indexOf(c.receiptAnchor);
   if(start<0||start!==html.lastIndexOf(c.receiptAnchor))return state.allocationHtml===undefined?'changed':'review';
   const end=start+c.receiptAnchor.length,tail=html.slice(end);
   const oldList=/^<ul>(?:<li>[^<]*<\/li>)+<\/ul>/.exec(tail)?.[0]||'';
   if(!oldList && /^\s*<(?:ul|ol)\b/i.test(tail))return 'review';
   if(state.allocationHtml===undefined && previousSignature(oldList)!==state.signature &&
      !(oldList===c.allocationHtml && html===c.html))return 'changed';
   if(oldList===c.allocationHtml)return 'updated'; // A previous PUT may have succeeded before its checkpoint.
   if(state.allocationHtml!==undefined && oldList!==state.allocationHtml && oldList!==state.pendingAllocationHtml)return 'review';
   const revised=html.slice(0,end)+c.allocationHtml+tail.slice(oldList.length);
   const body=Buffer.from(revised).toString('base64').match(/.{1,76}/g).join('\r\n');
   await beforeWrite(oldList);
   const result=await write(path,'PUT',{threadId:message.threadId,raw:Buffer.from(raw.slice(0,offset)+body,'latin1').toString('base64url')});
   if(result.id!==id)throw Error('GMAIL_DRAFT_UNCERTAIN');
   return 'updated';
  },
  async obsolete(id,key,reason){
   const path='drafts/'+encodeURIComponent(id),original=await currentLabels(await read(path,[['format','raw']]));
   if(trashedDraft(original))return 'trashed';
   if(!original.message?.raw)throw Error('GMAIL_DRAFT_UNAVAILABLE');
   const bytes=Buffer.from(original.message.raw,'base64url').toString('latin1');
   const split=/\r?\n\r?\n/.exec(bytes);
   if(!split)throw Error('GMAIL_DRAFT_UNAVAILABLE');
   const fields=bytes.slice(0,split.index).split(/\r?\n(?![ \t])/);
   // Preserve the owner's edited MIME body and attachments. Remove every delivery recipient.
   const keep=fields.filter(h=>! /^(?:(?:Resent-)?(?:To|Cc|Bcc)|Subject):/i.test(h));
   const updated=['To: '+owner,'Subject: '+encoded('Obsolete Star Soccer draft | '+marker(key)),...keep].join('\r\n')+'\r\n\r\n'+bytes.slice(split.index+split[0].length);
   return write(path,'PUT',{raw:Buffer.from(updated,'latin1').toString('base64url')});
  }
 };
}
