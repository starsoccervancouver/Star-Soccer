const test=require('node:test');
const assert=require('node:assert/strict');

for(const alias of ['evan','valentinos']){
 test(alias+' can read the exact inquiry and send a threaded reply only from that alias',async()=>{
  const {coachReply}=await import('../private-attendance/coach-reply.mjs');
  const id='1a223cdb9ca17393',mailbox=alias+'@starsoccer.ca', parent='parent@example.test';
  const message={id,threadId:'1a223cdb9ca17000',labelIds:['INBOX'],payload:{headers:Object.entries({
   From:parent,To:mailbox,'Message-ID':'<original@example.test>',Subject:'A question'
  }).map(([name,value])=>({name,value})),mimeType:'text/plain',body:{data:Buffer.from('Exact message').toString('base64url')}}};
  let accepted=true;
  const sent=[],records=new Map(),storage={transaction:fn=>fn(storage),get:k=>records.get(k),put:(k,v)=>records.set(k,v),delete:k=>records.delete(k)};
  const deps={storage,labels:{},ledger:{list:async()=>[{fields:{Kind:'Question','Message ID':id}}]},
   read:async path=>path.startsWith('settings/')?{sendAsEmail:mailbox,verificationStatus:accepted?'accepted':'pending'}:message,
   send:async body=>{sent.push(body);return {ok:true}}};
  const data=await coachReply(deps,{id,mailbox});
  assert.equal(data.body,'Exact message');assert.equal(data.ready,true);
  const send={id,mailbox,text:'Test reply'};
  await assert.rejects(coachReply(deps,{...send,mailbox:alias==='evan'?'valentinos@starsoccer.ca':'evan@starsoccer.ca'}),/UNAVAILABLE/);
  accepted=false;await assert.rejects(coachReply(deps,send),/SENDER_UNAVAILABLE/);accepted=true;
  await coachReply(deps,send);await coachReply(deps,send);
  assert.equal(sent.length,1);assert.equal(sent[0].threadId,message.threadId);
  const raw=Buffer.from(sent[0].raw,'base64url').toString();
  assert.ok(raw.startsWith('From: '+mailbox+'\r\nTo: '+parent+'\r\n'));
  assert.match(raw,/In-Reply-To: <original@example.test>/);
 });
}
