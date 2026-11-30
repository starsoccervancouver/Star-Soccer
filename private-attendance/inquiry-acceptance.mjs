import {classifyMessage,messageText} from './gmail-message.mjs';
import {matchAnalysisType} from './match-analysis-type.mjs';

const header=(m,name)=>m.payload?.headers?.find(h=>h.name.toLowerCase()===name)?.value?.trim()||'';
const address=value=>/^(?:[^<>,;@]*<([^<>,;\s@]+@[^<>,;\s@]+)>|([^<>,;\s@]+@[^<>,;\s@]+))$/.exec(value)?.slice(1).find(Boolean)?.toLowerCase();
const skip=m=>m.labelIds?.some(id=>['DRAFT','SPAM','TRASH','CHAT'].includes(id));
const freshText=m=>messageText(m.payload).split(/(?:^|\n)(?:\s*>|On [\s\S]{1,500}?wrote:\s*(?:\n|$)|[- ]*Original Message[- ]*|[- ]*Forwarded message[- ]*|From:.*\nSent:)/im)[0].trim();
const affirmative=/^(?:(?:yes|ok(?:ay)?|sure|perfect|great)[\s,.!–-]*)?(?:(?:i|we)(?:['’]d| would) (?:like|love) to (?:come|attend|join|register|book)(?: the session)?|(?:please )?(?:book (?:us|it)|count us in)|(?:i|we) confirm|confirmed|yes(?:[\s,]+please)?|ok(?:ay)?)(?:[\s,.!–-]*(?:thanks|thank you))?[\s.!]*$/i;
const value=(text,label)=>{
  const matches=[...text.matchAll(new RegExp('^'+label+':\\s*([^\\r\\n]+)$','gim'))];
  return matches.length===1?matches[0][1].trim():null;
};

// Bind the parent's decision to the exact offer they received. Do not promote
// a forwarded or quoted "yes", an answered question, or an unrelated thread.
export async function acceptedInquiry(message,{owners,readThread,activatedAt}){
  if(matchAnalysisType(header(message,'subject')))return;
  if(skip(message)||message.labelIds?.includes('SENT')||!(Number(message.internalDate)>=activatedAt)||
     !/^[a-f0-9]{8,32}$/i.test(message.threadId||'')||!header(message,'in-reply-to')||
     header(message,'cc')||header(message,'bcc')||header(message,'list-unsubscribe')||
     header(message,'auto-submitted')&&!/^no$/i.test(header(message,'auto-submitted')))return;
  const contact=address(header(message,'from')),mailboxes=owners.filter(Boolean).map(v=>v.toLowerCase());
  if(!contact||mailboxes.includes(contact)||!mailboxes.includes(address(header(message,'to')))||
    (header(message,'reply-to')&&address(header(message,'reply-to'))!==contact))return;
  const auth=message.payload.headers.find(h=>h.name.toLowerCase()==='authentication-results'&&/^mx\.google\.com\s*;/i.test(h.value))?.value;
  const domain=auth?.match(/\bdmarc=pass\b[^;]*?\bheader\.from=([\w.-]+)/i)?.[1]?.toLowerCase();
  if(domain!==contact.split('@')[1])return;
  const answer=freshText(message);
  const yes=answer.length<=140&&affirmative.test(answer);
  const possible=!yes&&answer.length<=500&&/^(?:(?:yes|ok(?:ay)?|sure|maybe|perhaps|possibly)\b|(?:i|we)(?:['’]d| would) (?:like|love) to\b)/i.test(answer);
  if(!yes&&!possible)return;
  const thread=await readThread(message.threadId);
  if(thread?.id!==message.threadId||!thread.messages?.some(m=>m.id===message.id)||
     thread.messages.some(m=>!skip(m)&&m.id!==message.id&&Number(m.internalDate)>=Number(message.internalDate)))return;
  const prior=(thread.messages||[]).filter(m=>!skip(m)&&m.threadId===message.threadId&&Number(m.internalDate)<Number(message.internalDate))
    .sort((a,b)=>Number(b.internalDate)-Number(a.internalDate));
  if(prior.some(m=>classifyMessage(m,{},mailboxes[0],mailboxes.at(-1),true)?.type?.includes('registration')||
     /\b(?:camp|registration|pass) (?:registration )?confirmed\s*\|/i.test(header(m,'subject'))))return;
  const offer=prior.find(m=>m.labelIds?.includes('SENT'));
  if(!offer?.labelIds?.includes('SENT')||!mailboxes.includes(address(header(offer,'from')))||address(header(offer,'to'))!==contact||
     header(offer,'cc')||header(offer,'bcc')||header(offer,'message-id')!==header(message,'in-reply-to')||
     !/^[a-f0-9]{8,32}$/i.test(offer.id))return;
  // A repeat affirmation may point to the same offer. Intervening questions,
  // corrections or replies from a different person require owner review.
  if(prior.slice(0,prior.indexOf(offer)).some(m=>address(header(m,'from'))!==contact||
       header(m,'in-reply-to')!==header(offer,'message-id')||!affirmative.test(freshText(m))))return;
  const text=freshText(offer);
  if(!/^(?:please )?reply (?:yes |["“]yes["”] )?to confirm[.!]?\s*$/im.test(text))return;
  const child=value(text,'Player(?: name)?'),option=value(text,'Session');
  const base={id:message.id,thread:message.threadId,received:new Date(Number(message.internalDate)).toISOString(),
    sender:contact,contact,subject:header(message,'subject'),excerpt:answer,reference:'SS-LEAD-'+offer.id.toUpperCase()};
  if(!yes)return {...base,type:'inquiry',offerReplyReview:true};
  if(!option||option.length>180||/\b(?:or|and|either|choose|tbd)\b|[;|]/i.test(option)||!child||child.length>100||!/^\p{L}[\p{L}\p{M}’'-]*(?: +\p{L}[\p{L}\p{M}’'-]*)+$/u.test(child)||
     /\b(?:and|or)\b/i.test(child))return {...base,type:'inquiry',acceptanceReview:true};
  return {...base,type:'accepted-inquiry',child,option};
}
