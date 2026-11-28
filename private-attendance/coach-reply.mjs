import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {messageText} from './gmail-message.mjs';
import {addressedToCoach} from './coach-mailboxes.mjs';
import {isOpenCoachInquiry} from './attention-inbox.mjs';

const field=(m,name)=>m.payload.headers.find(h=>h.name.toLowerCase()===name)?.value||'';
function singleAddress(value){
  if(/[\r\n]/.test(value))return '';
  const match=value.trim().match(/^(?:[^<>]*<([^<>]+)>|([^<>\s]+))$/);
  const email=match?.[1]||match?.[2]||'';
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)?email:'';
}
export async function coachReply({ledger,read,labels,storage,send}, {mailbox,id,text}){
  if(!/^[a-f0-9]{10,32}$/i.test(id))throw Error('INQUIRY_UNAVAILABLE');
  const message=await read('messages/'+id,[['format','full']]);
  if(message.id!==id||!addressedToCoach(field(message,'to'),mailbox)||
    !await isOpenCoachInquiry(ledger,labels,message))throw Error('INQUIRY_UNAVAILABLE');
  const subject=field(message,'subject').replace(/[\r\n]+/g,' ').trim();
  const recipient=singleAddress(field(message,'reply-to')||field(message,'from'));
  const parentId=field(message,'message-id').trim();
  const canThread=/^<[^<>\s]+@[^<>\s]+>$/.test(parentId);
  const sender=await read('settings/sendAs/'+encodeURIComponent(mailbox)).catch(()=>null);
  const ready=sender?.sendAsEmail?.toLowerCase()===mailbox&&sender.verificationStatus==='accepted'&&canThread&&!!recipient;
  if(text===undefined)return {subject,recipient,from:field(message,'from'),mailbox,body:messageText(message.payload)||message.snippet||'',ready};
  if(!ready)throw Error('COACH_SENDER_UNAVAILABLE');
  if(typeof text!=='string'||!text.trim()||text.length>12000)throw Error('INVALID_REQUEST');
  const hash=createHash('sha256').update(text).digest('hex');
  const key='coach-reply:'+mailbox+':'+id+':'+hash;
  const previous=await storage.transaction(async tx=>{
    const record=await tx.get(key);
    if(!record)await tx.put(key,{hash,state:'pending'});
    return record;
  });
  const replyId='<'+createHash('sha256').update(key).digest('hex')+'@starsoccer.ca>';
  if(previous){
    if(previous.hash!==hash)throw Error('REPLY_CHANGED');
    if(previous.state==='sent')return {sent:true};
    const found=await read('messages',[['q','in:sent rfc822msgid:'+replyId.slice(1,-1)]]);
    if(!found.messages?.length)throw Error('REPLY_PENDING');
    await storage.put(key,{hash,state:'sent'});return {sent:true};
  }
  const title=/^re:/i.test(subject)?subject:'Re: '+subject;
  const mime=['From: '+mailbox,'To: '+recipient,'Subject: =?UTF-8?B?'+Buffer.from(title).toString('base64')+'?=',
    'Message-ID: '+replyId,'In-Reply-To: '+parentId,'References: '+parentId,'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',Buffer.from(text).toString('base64').match(/.{1,76}/g).join('\r\n')].join('\r\n');
  const result=await send({threadId:message.threadId,raw:Buffer.from(mime).toString('base64url')});
  if(!result.ok){
    if([400,401,403,404,429].includes(result.status)){await storage.delete(key);throw Error('COACH_SEND_REJECTED');}
    throw Error('REPLY_PENDING');
  }
  await storage.put(key,{hash,state:'sent'});return {sent:true};
}
