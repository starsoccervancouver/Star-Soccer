const assert=require('node:assert/strict');
const test=require('node:test');
const modulePromise=import('../private-attendance/studio-inquiry-reply.mjs');
const owner='romeo@starsoccer.ca',parent='guardian@example.test',messageId='1a23000000000001',threadId=messageId;
const original='<first-inquiry@example.test>',at=Date.parse('2026-12-06T19:00:00Z');
const body='My child is interested in Friday soccer training. Can we bring shin guards?';
const reply={operation:'reply-draft',messageId,replyBody:'Thanks for asking!\nRomeo'};
function message({id=messageId,thread=threadId,tags=['INBOX'],headers={},text=body,received=at}={}){
 const all={From:parent,To:owner,Subject:'Friday soccer inquiry','Message-ID':original,...headers};
 return {id,threadId:thread,labelIds:tags,internalDate:String(received),payload:{mimeType:'text/plain',
  headers:Object.entries(all).map(([name,value])=>({name,value})),body:{data:Buffer.from(text).toString('base64url')}}};
}
async function fixture(src=message()){
 const {studioInquiryReplies,observeInquiryReplySent}=await modulePromise;
 const rows=[{id:'rec00000000000001',fields:{'Message ID':messageId,'Gmail thread ID':threadId,
  'Parent email':parent,Kind:'Question',Review:'New',Source:'Star Soccer Gmail'}}];
 const elsewhere=[],thread=[src],drafts=[],writes=[],entries=new Map();
 const control={now:at,failLink:false,loseResponse:false};
 const storage={get:async k=>entries.get(k),put:async(k,v)=>entries.set(k,v),delete:async k=>entries.delete(k),
  list:async({prefix,limit})=>new Map([...entries].filter(([k])=>k.startsWith(prefix)).slice(0,limit)),
  transaction:async fn=>fn(storage)};
 const db={list:async(t,f,formula)=>{assert.equal(t,'intake');assert.equal(formula,"{Message ID}='"+messageId+"'");return rows;},
  save:async(t,f,{id})=>{assert.equal(t,'intake');assert.equal(id,rows[0].id);
   if(control.failLink){control.failLink=false;throw Error('AIRTABLE_503');}Object.assign(rows[0].fields,f);writes.push(f);}};
 const read=async(path,params)=>{
  const q=Object.fromEntries(params).q;
  if(path==='threads/'+threadId)return {id:threadId,messages:thread};
  if(path==='messages'){assert.ok(q.includes('to:'+parent));return {messages:elsewhere.map(({id})=>({id}))};}
  if(path==='drafts'){assert.ok(q.includes('rfc822msgid:ss-inquiry-'+messageId));return {drafts};}
  if(path.startsWith('drafts/'))return drafts.find(d=>path==='drafts/'+d.id);
  const msg=[...thread,...elsewhere].find(m=>path==='messages/'+m.id);
  assert.ok(msg,'Unexpected Gmail operation '+path);return msg;
 };
 const create=async m=>{
  assert.equal(m.threadId,threadId);
  const raw=Buffer.from(m.raw,'base64url').toString(), headers=Object.fromEntries(raw.split('\r\n\r\n')[0].split('\r\n').map(line=>{
   const n=line.indexOf(':');return [line.slice(0,n),line.slice(n+2)];}));
  assert.equal(headers.To,parent);assert.equal(headers['In-Reply-To'],original);assert.equal(headers.References,original);
  assert.equal(headers['Message-ID'],'<ss-inquiry-'+messageId+'@starsoccer.ca>');assert.equal(headers.Cc,undefined);assert.equal(headers.Bcc,undefined);
  const draft={id:'r-987654321',message:message({id:'1a23000000000002',tags:['DRAFT'],headers:{...headers,From:owner}})};
  drafts.push(draft);thread.push(draft.message);
  if(control.loseResponse)throw Error('GMAIL_503');return draft;
 };
 const worker=studioInquiryReplies({db,storage,read,create,labels:{},owner,clock:()=>control.now});
 return {...worker,rows,drafts,elsewhere,thread,writes,control,entries,
  sent:m=>observeInquiryReplySent({message:m,storage,db})};
}
test('first parent inquiry creates one reply in its original thread; retries respect edits and removal',async()=>{
 const f=await fixture();
 assert.equal((await f.run({operation:'reply-check',messageId})).status,'eligible');
 assert.equal(f.drafts.length,0);assert.equal(f.writes.length,0);
 assert.equal((await f.run(reply)).status,'drafted');
 assert.equal(f.rows[0].fields['Reply workflow'],'Awaiting approval');
 assert.equal(f.rows[0].fields['Gmail draft ID'],f.drafts[0].id);
 assert.match(f.rows[0].fields['Reply draft link'],/mail\.google\.com.*r-987654321/);
 for(const operation of ['reply-draft','reply-check'])assert.equal((await f.run({...reply,operation,replyBody:'A different edit'})).status,'existing');
 f.thread.pop();assert.equal((await f.run(reply)).status,'existing');
 assert.equal(f.drafts.length,1);assert.equal(f.writes.length,1);
});
test('reply in the same thread, a human draft or open manual conflict never create an additional draft',async()=>{
 for(const tags of [['SENT'],['DRAFT']]){
  const f=await fixture();f.thread.push(message({id:'1a23000000000003',tags,headers:{From:owner,To:parent}}));
  assert.equal((await f.run(reply)).status,'handled');assert.equal(f.drafts.length,0);
 }
 const f=await fixture();f.elsewhere.push(message({id:'1a23000000000003',tags:['SENT'],headers:{From:owner,To:parent,Subject:'Checking in on another question'}}));
 assert.equal((await f.run(reply)).status,'review');assert.equal(f.rows[0].fields['Reply workflow'],'Needs review');
 await f.run(reply);assert.equal(f.writes.length,1);assert.equal(f.drafts.length,0);
});
test('authenticated form selects the guardian and detects a private coach answer in a separate thread',async()=>{
 const form=message({headers:{From:'noreply@formspree.io','Reply-To':parent,Subject:'Star Soccer private coaching inquiry',
  'Authentication-Results':'mx.google.com; dmarc=pass header.from=formspree.io'},text:
  'Intake version: SS-PRIVATE-V1\nClient reference: SS-INQUIRY-20261206-ABC123\nParent email: '+parent+'\nGoals: My child would like to try soccer.'});
 const {inquiryReplySource}=await modulePromise;
 assert.equal(inquiryReplySource(form,{},owner)?.contact,parent);
 const f=await fixture(form);
 f.elsewhere.push(message({id:'1a23000000000003',thread:'1a23000000000003',tags:['SENT'],received:at+60_000,
  headers:{From:'Valentinos <valentinos@starsoccer.ca>',To:parent,Subject:'Star Soccer private coaching availability'}}));
 assert.equal((await f.run(reply)).status,'handled');assert.equal(f.drafts.length,0);
 form.payload.headers.find(h=>h.name==='Reply-To').value='different@example.test';
 assert.equal(inquiryReplySource(form,{},owner),null);
});
test('wrong sources, reply chains, registration notices and untrusted contacts are excluded',async()=>{
 const {inquiryReplySource}=await modulePromise;
 for(const options of [{tags:['TRASH']},{tags:['SENT']},{tags:['SPAM']},{headers:{'In-Reply-To':original}},
  {headers:{From:'evan@starsoccer.ca'}},{headers:{From:'notify@payments.interac.ca'}},{headers:{From:'noreply@formspree.io'}},
  {headers:{'List-Unsubscribe':'<mailto:remove@example.test>'}},{headers:{'Reply-To':'different@example.test'}},
  {headers:{Subject:'Sponsorship opportunity'}},{headers:{'Message-ID':'no original id'}}]){
  assert.equal(inquiryReplySource(message(options),{},owner),null,JSON.stringify(options));
 }
 const f=await fixture();f.rows[0].fields.Review='Matched';assert.equal((await f.run(reply)).status,'skip');assert.equal(f.drafts.length,0);
});
test('an early Studio request waits for the exact intake; two deliveries create one draft and one link',async()=>{
 const f=await fixture(),row=f.rows.pop();
 assert.equal((await f.run(reply)).status,'queued');assert.equal((await f.run(reply)).status,'queued');
 assert.equal(f.drafts.length,0);f.rows.push(row);f.control.now+=60_000;
 await f.replay();await f.replay();assert.equal((await f.run(reply)).status,'existing');
 assert.equal(f.drafts.length,1);assert.equal(f.writes.length,1);
});
test('Gmail success followed by a lost response or a failed ledger update is recovered without a second create',async()=>{
 for(const flag of ['loseResponse','failLink']){
  const f=await fixture();f.control[flag]=true;await assert.rejects(f.run(reply),/503/);
  assert.equal(f.drafts.length,1);f.control.now+=60_000;await f.replay();
  assert.equal(f.rows[0].fields['Gmail draft ID'],f.drafts[0].id);
  assert.equal((await f.run(reply)).status,'existing');assert.equal(f.drafts.length,1);
 }
});
test('only an actual send to the matching parent can close the exact draft',async()=>{
 const f=await fixture();await f.run(reply);
 const headers={From:owner,To:parent,'In-Reply-To':original};
 await f.sent(message({headers,tags:['DRAFT']}));
 await f.sent(message({headers:{...headers,To:'someone@example.test'},tags:['SENT']}));
 assert.equal(f.rows[0].fields['Reply workflow'],'Awaiting approval');
 await f.sent(message({id:'1a23000000000004',headers,tags:['SENT']}));
 assert.equal(f.rows[0].fields['Reply workflow'],'Sent - confirmed');
 assert.match(f.rows[0].fields['Next action'],/1a23000000000004/);assert.equal(f.drafts.length,1);
});
