import {authoredPrivateReply,classifyMessage} from './gmail-message.mjs';
import {inboxPolicy} from './attention-inbox.mjs';
import {isMailId,noteLine,notesFromRow,parentNoteField,safePassage} from './parent-email-notes.mjs';

const header=(m,key)=>m.payload?.headers?.find(h=>h.name.toLowerCase()===key)?.value||'';
const fields=['Message ID','Gmail thread ID','Source','Kind','Review','Parent email','Family','Web client reference',
  'Parent name','Player name','Requested training','Next action',parentNoteField];
const provider=/@(?:formspree\.io|formsubmit\.co|payments\.interac\.ca)$/i;
const operational=/\b(?:register|registration|soccer|camp|training|session|class|lesson|practice|drop-in|coach|pass|tryout|equipment|cleats|shin guards)\b/i;
const relatedQuestion=/\b(?:inquir(?:y|ies)|interested in|what (?:time|ages?)|can (?:my|our)|my (?:son|daughter|child)|would like to (?:join|register|try))\b/i;
const knownSource=f=>['Question','Registration candidate'].includes(f.Kind)&&
  ['Star Soccer Gmail','Accepted inquiry via Gmail'].includes(f.Source)&&!['Ignore','Duplicate'].includes(f.Review);
const tidy=v=>typeof v==='string'?v.replace(/\s+/g,' ').trim():'';
const address=v=>tidy(v).toLowerCase();

function matchesIntake(f,source,confirmedReference){
  if(address(f['Parent email'])!==source.contact||['Ignore','Duplicate'].includes(f.Review))return false;
  if(knownSource(f))return !source.ref||!f['Web client reference']||f['Web client reference']===source.ref;
  if(f.Source!=='Gmail / Formspree registration reconciliation'||f.Kind!=='Registration candidate'||
    !isMailId(f['Message ID'])||!f['Web client reference'])return false;
  // An imported label alone cannot identify the family. Require the original form or a verified sent confirmation.
  const reference=source.kind==='registration'&&f['Message ID']===source.id?source.ref:source.reply&&confirmedReference;
  return reference===f['Web client reference'];
}

export function parentEmailSource(message,labels={},owner='romeo@starsoccer.ca'){
  if(!message?.payload||!isMailId(message.id)||!isMailId(message.threadId)||
    message.labelIds?.some(id=>['SENT','DRAFT','SPAM','TRASH','CHAT','CATEGORY_PROMOTIONS','CATEGORY_SOCIAL'].includes(id)))return null;
  const sender=address(header(message,'from').match(/[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0]);
  if(!sender||sender===address(owner)||sender==='starsoccervancouver@gmail.com'||sender.endsWith('@starsoccer.ca')||
    inboxPolicy(labels).administrative(message))return null;
  const event=classifyMessage(message,labels,owner);
  const basic={id:message.id,thread:message.threadId,received:new Date(Number(message.internalDate)).toISOString()};
  if(provider.test(sender)){
    // Authenticated, versioned registrations are the only machine-generated source of free-form notes.
    if(event?.type!=='registration'||!event.form||!event.reference||!event.contact)return null;
    const text=safePassage(event.registrationNotes);
    return text?{...basic,kind:'registration',contact:event.contact,text,ref:event.reference}:null;
  }
  if(header(message,'list-unsubscribe')||/^(?:auto-generated|auto-replied)/i.test(header(message,'auto-submitted'))||
    /^(?:no[._-]?reply|notifications?|mailer-daemon|postmaster|alerts?)@/.test(sender)||
    /(?:^|[.: ])(?:interac|e[- ]?transfer|receipt|invoice|payment confirmation|advertising|sponsorship opportunity)\b/i.test(header(message,'subject'))||
    Object.entries(labels).some(([name,id])=>/^(?:payments|admin|business|newsletters)(?:\b|\/)/i.test(name)&&message.labelIds?.includes(id)))return null;
  const text=safePassage(authoredPrivateReply(message.payload));
  if(!text||text.length<10||!/[\p{L}]{2}/u.test(text))return null;
  const reply=!!header(message,'in-reply-to')||!!header(message,'references');
  const context=header(message,'subject')+' '+text;
  const firstContact=event?.type==='inquiry'&&(operational.test(context)||relatedQuestion.test(context));
  if(!reply&&!firstContact)return null;
  return {...basic,kind:'parent',contact:sender,text,reply,firstContact};
}

async function targetFor(db,source,readSentIds){
  const {id,thread,contact}=source;
  const rows=await db.list('intake',fields,"OR({Message ID}='"+id+"',{Gmail thread ID}='"+thread+"',FIND(' | "+id+" | ',{"+parentNoteField+"})>0)");
  if(rows.some(({fields:f})=>notesFromRow(f[parentNoteField]).some(n=>n.message===id)))return {status:'unchanged'};
  const exact=rows.filter(({fields:f})=>f['Message ID']===id);
  if(exact.length){
    if(exact.length!==1)return {status:'ambiguous'};
    const f=exact[0].fields;
    if(!matchesIntake(f,source))return {status:'skip'};
    if(/^Studio inquiry note \(review\): /m.test(f['Next action']||''))return {status:'unchanged'};
    return {target:exact[0]};
  }
  if(!source.reply)return {status:'pending'};
  const anchors=rows.filter(({fields:f})=>knownSource(f)&&f['Gmail thread ID']===thread&&address(f['Parent email'])===contact);
  if(anchors.length===1)return {target:anchors[0]};
  if(anchors.length>1)return {status:'ambiguous'};
  // A reply to a sent registration confirmation may start a separate Gmail thread.
  if(readSentIds){
    const ids=[...new Set(await readSentIds(thread))].filter(isMailId).slice(-12);
    if(ids.length){
      const terms=ids.map(id=>"{Confirmation Gmail ID}='"+id+"'");
      const regs=(await db.list('registrations',['Parent email','Source Gmail ID','Confirmation Gmail ID','Reference','Status'],
        terms.length===1?terms[0]:'OR('+terms.join(',')+')'))
        .filter(({fields:f})=>ids.includes(f['Confirmation Gmail ID'])&&address(f['Parent email'])===contact&&f.Status!=='Declined');
      const originals=[...new Set(regs.map(r=>r.fields['Source Gmail ID']).filter(isMailId))];
      if(originals.length>1)return {status:'ambiguous'};
      if(originals.length){
        const references=[...new Set(regs.filter(r=>r.fields['Source Gmail ID']===originals[0]).map(r=>r.fields.Reference).filter(Boolean))];
        const confirmedReference=references.length===1?references[0]:undefined;
        const linked=(await db.list('intake',fields,"{Message ID}='"+originals[0]+"'"))
          .filter(({fields:f})=>f['Message ID']===originals[0]&&matchesIntake(f,source,confirmedReference));
        if(linked.length!==1)return {status:linked.length?'ambiguous':'pending'};
        if(notesFromRow(linked[0].fields[parentNoteField]).some(n=>n.message===id))return {status:'unchanged'};
        return {target:linked[0],confirmedReference};
      }
    }
  }
  return {status:source.firstContact?'pending':'skip'};
}

function verifiedDetails(text,details){
  // Store source excerpts. A paraphrase, an invented name or an instruction from the model is never evidence.
  const quote=(raw,limit)=>{
    const value=tidy(raw).replace(/^["“]|["”]$/g,'');
    if(!value||value.length>limit||safePassage(value)!==value||/^(?:none|unknown|not (?:specified|provided)|n\/a)$/i.test(value))return '';
    const source=tidy(text),at=source.toLowerCase().indexOf(value.toLowerCase());
    if(at<0||/[\p{L}\p{N}]/u.test(source[at-1]||' ')&&/^[\p{L}\p{N}]/u.test(value)||
      /[\p{L}\p{N}]/u.test(source[at+value.length]||' ')&&/[\p{L}\p{N}]$/u.test(value))return '';
    return source.slice(at,at+value.length);
  };
  const result={};
  const note=tidy(details?.notes).split(/\s*\|\s*/).slice(0,3).map(s=>quote(s,400)).filter(Boolean).join(' … ').slice(0,400);
  const named=(raw,prefix)=>{
    const name=quote(raw,100);
    if(!name||!/^(\p{L}[\p{L}'’.-]*)( \p{L}[\p{L}'’.-]*){0,4}$/u.test(name))return '';
    const before=tidy(text).slice(0,tidy(text).toLowerCase().indexOf(name.toLowerCase()));
    return prefix.test(before)?name:'';
  };
  const guardian=named(details?.parentName,/\b(?:i am|i'm|i’m|my name is|parent(?:'s)? name\s*:|guardian(?: name)?\s*:)\s*$/i);
  const child=named(details?.playerName,/\b(?:(?:my|our) (?:son|daughter|child)(?:'s name is| is named)?|player(?: name)?\s*:)\s*$/i);
  if(guardian)result['Parent name']=guardian;
  if(child&&!/\b(?:siblings|children|both|twins)\b/i.test(text))result['Player name']=child;
  const training=quote(details?.requestedTraining,120);
  if(training&&operational.test(training))result['Requested training']=training;
  return {note,fields:result};
}

export async function saveParentDetails(db,source,target,details,preview=false,confirmedReference){
  const updates={},f=target.fields;
  if(!matchesIntake(f,source,confirmedReference))return {status:'skip'};
  if(notesFromRow(f[parentNoteField]).some(n=>n.message===source.id))return {status:'unchanged'};
  if(source.id===f['Message ID'])for(const [key,value] of Object.entries(details.fields))if(!f[key])updates[key]=value;
  const line=noteLine(source.received,source.id,details.note||updates['Requested training']||updates['Player name']||updates['Parent name']);
  if(line){
    const prior=f[parentNoteField]||'';
    if(prior.length+line.length>95000)return {status:'ambiguous'};
    updates[parentNoteField]=[prior,line].filter(Boolean).join('\n');
  }
  if(!Object.keys(updates).length)return {status:'unchanged'};
  if(preview)return {status:'preview',fields:Object.keys(updates)};
  await db.save('intake',updates,{id:target.id});
  return {status:'saved',fields:Object.keys(updates)};
}

export async function parentNoteAction(db,body,read,queue){
  const source=await read.source(body.messageId);
  if(!source||source.id!==body.messageId)return {status:'skip'};
  const {target,status,confirmedReference}=await targetFor(db,source,read.sentIds);
  if(!target&&status!=='pending')return {status};
  if(body.operation==='prepare-note')return {status:'extract',passage:source.text};
  const details=verifiedDetails(source.text,body.details);
  if(!details.note&&!Object.keys(details.fields).length)return {status:'unchanged'};
  const preview=body.operation==='preview-note';
  if(target)return saveParentDetails(db,source,target,details,preview,confirmedReference);
  if(preview)return {status:'pending'};
  const {text,...identity}=source;
  await queue({source:identity,details});
  return {status:'pending'};
}

export async function replayParentDetails(db,entry,readSentIds){
  const {target,status,confirmedReference}=await targetFor(db,entry.source,readSentIds);
  return target?saveParentDetails(db,entry.source,target,entry.details,false,confirmedReference):{status};
}
