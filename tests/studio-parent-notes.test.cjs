const {test}=require('node:test');
const assert=require('node:assert/strict');
const moduleUnderTest=import('../private-attendance/studio-parent-notes.mjs');
const gmail=import('../private-attendance/gmail-message.mjs');
const common=import('../private-attendance/parent-email-notes.mjs');
const id='aabbccddeeff1122',thread='abcdef0011223344',sender='parent@example.test',owner='romeo@starsoccer.ca';
const received='2026-11-30T17:00:00.000Z',sourceRow='rec00000000000001';
function message(body,subject='Soccer training inquiry',from=sender,extra={},labelIds=['INBOX']){
  const headers={from,to:owner,subject,...extra};
  return {id,threadId:thread,internalDate:String(Date.parse(received)),labelIds,
    payload:{headers:Object.entries(headers).map(([name,value])=>({name,value})),mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')}}};
}
function form(body,subject='Star Soccer registration'){
  return message(body,subject,'noreply@formspree.io',{'Authentication-Results':'mx.google.com; dmarc=pass header.from=formspree.io'});
}
function intake(messageId=id,extras={}){
  return {id:sourceRow,fields:{'Message ID':messageId,'Gmail thread ID':thread,'Parent email':sender,
    Kind:'Question',Source:'Star Soccer Gmail',Review:'New',...extras}};
}
function ledger(rows,registrations=[]){
  const writes=[];
  return {writes,list:async(table,fields,filter)=>{assert.ok(filter);return table==='intake'?rows:registrations;},
    async save(table,fields,{id}){assert.equal(table,'intake');assert.equal(id,sourceRow);writes.push({...fields});Object.assign(rows.find(r=>r.id===id).fields,fields);}};
}
const emptyQueue=()=>assert.fail('unexpected deferral');
test('website inquiries use rules, registrations expose only the optional coach note, blank forms skip Gemini',async()=>{
  const {parentEmailSource}=await moduleUnderTest,{classifyMessage}=await gmail,{formInquiryNote,notesFromRow}=await common;
  const enquiry=form('Name: Pat Example\nEmail: parent@example.test\nClient reference: SS-INQUIRY-ABCDEF1234567\nTopic: Training\nMessage: What shoes should we bring?', 'Star Soccer inquiry');
  const e=classifyMessage(enquiry,{},owner);
  assert.equal(parentEmailSource(enquiry),null);
  assert.equal(notesFromRow(formInquiryNote(e)['Parent email notes'])[0].text,'What shoes should we bring?');
  const body='Registration version: SS-WEEKLY-V2\nPlayer reference: SS-WEEKLY-EXAMPLE\nParent email: parent@example.test\nPlayer name: Example\nNotes:\nCould we work on passing?\nWe can train on Friday.\nParent phone: 555-555-0111';
  const source=parentEmailSource(form(body));
  assert.equal(source.kind,'registration');assert.equal(source.text,'Could we work on passing? We can train on Friday.');
  assert.equal(parentEmailSource(form(body.replace('Could we work on passing?\nWe can train on Friday.','N/A'))),null);
  assert.equal(parentEmailSource(message(body,'Star Soccer registration','noreply@formspree.io')),null);
});
test('parent reply excludes quoted history, contact details, sensitive lines and routine acknowledgments',async()=>{
  const {parentEmailSource}=await moduleUnderTest;
  const body='Can we train on 2026-12-04?\nCall 555-555-0111.\nThe security answer is red.\nOn Tuesday, Coach wrote:\nParent private history';
  assert.equal(parentEmailSource(message(body,'Re: Friday',sender,{'In-reply-to':'<prior>'})).text,'Can we train on 2026-12-04?');
  for(const m of [message('Thanks!'),message(body,'Soccer',owner),message(body,'Soccer',sender,{},['TRASH']),
    message(body,'Soccer',sender,{},['SENT']),message(body,'Newsletter',sender,{'list-unsubscribe':'link'}),
    message(body,'Interac e-Transfer: money','notify@payments.interac.ca')])assert.equal(parentEmailSource(m),null);
});
test('prepare is read-only and replay writes one source-evidenced note to the exact registration even after acceptance',async()=>{
  const {parentNoteAction}=await moduleUnderTest;
  const text='We need the Friday training session. Can we bring our own keeper gloves?';
  const row=intake(id,{Kind:'Registration candidate',Review:'Matched','Parent name':'Already recorded'});
  const db=ledger([row]);const read={source:async()=>({id,thread,received,contact:sender,text,kind:'registration'})};
  const request={messageId:id,operation:'prepare-note'};
  assert.deepEqual(await parentNoteAction(db,request,read,emptyQueue),{status:'extract',passage:text});
  assert.equal(db.writes.length,0);
  const save={...request,operation:'save-note',details:{notes:'Can we bring our own keeper gloves?',parentName:'Invented',amount:200}};
  assert.deepEqual(await parentNoteAction(db,{...save,operation:'preview-note'},read,emptyQueue),{status:'preview',fields:['Parent email notes']});
  assert.equal(db.writes.length,0);
  assert.equal((await parentNoteAction(db,save,read,emptyQueue)).status,'saved');
  assert.equal((await parentNoteAction(db,save,read,emptyQueue)).status,'unchanged');
  assert.equal((await parentNoteAction(db,request,read,emptyQueue)).status,'unchanged');
  assert.equal(db.writes.length,1);assert.deepEqual(Object.keys(db.writes[0]),['Parent email notes']);
});
test('related reply matches the same sender and thread, keeps original message id and rejects ambiguous family matches',async()=>{
  const {parentNoteAction}=await moduleUnderTest;
  const source={id,thread,received,kind:'parent',contact:sender,reply:true,firstContact:false,text:'Can we change to Friday training?'};
  const read={source:async()=>source,sentIds:async()=>[]},row=intake(thread),db=ledger([row]);
  const input={messageId:id,operation:'save-note',details:{notes:source.text}};
  assert.equal((await parentNoteAction(db,input,read,emptyQueue)).status,'saved');
  assert.match(db.writes[0]['Parent email notes'],new RegExp(id));
  assert.equal((await parentNoteAction(ledger([intake(thread),intake('abcdef0011223399')]),input,read,emptyQueue)).status,'ambiguous');
  assert.equal((await parentNoteAction(ledger([intake(thread,{'Parent email':'other@example.test'})]),input,read,emptyQueue)).status,'skip');
  const sourceId='aaaa001122339955',anchor=intake(sourceId,{'Gmail thread ID':sourceId});
  const sent='aaaa001122339956',reg={fields:{'Source Gmail ID':sourceId,'Confirmation Gmail ID':sent,'Parent email':sender,Status:'Confirmed'}};
  const linked=ledger([anchor],[reg]);
  assert.equal((await parentNoteAction(linked,input,{...read,sentIds:async()=>[sent]},emptyQueue)).status,'saved');
  assert.equal((await parentNoteAction(linked,input,read,emptyQueue)).status,'unchanged');
});

test('a reconciled Formspree note needs the original source, parent and reference, even on retries',async()=>{
  const {parentEmailSource,parentNoteAction}=await moduleUnderTest;
  const reference='SS-WEEKLY-EXAMPLE',note='Can we join the Friday drop-in';
  const prose=note+', and how to pay the $30 CAD.';
  const payload=form('Registration version: SS-WEEKLY-V2\nPlayer reference: '+reference+'\nParent email: '+sender+'\nNotes: '+prose);
  const source=parentEmailSource(payload);
  assert.equal(source.text,note);
  const makeRow=(extra={})=>intake(id,{Kind:'Registration candidate',Source:'Gmail / Formspree registration reconciliation',
    'Web client reference':reference,Review:'Matched',...extra});
  const db=ledger([makeRow()]),read={source:async()=>source},request={messageId:id,operation:'prepare-note'};
  assert.deepEqual(await parentNoteAction(db,request,read,emptyQueue),{status:'extract',passage:note});
  const operation={messageId:id,operation:'save-note',details:{notes:note}};
  assert.equal((await parentNoteAction(db,{...operation,operation:'preview-note'},read,emptyQueue)).status,'preview');
  assert.equal(db.writes.length,0);
  assert.equal((await parentNoteAction(db,operation,read,emptyQueue)).status,'saved');
  assert.equal((await parentNoteAction(db,operation,read,emptyQueue)).status,'unchanged');
  assert.equal(db.writes.length,1);
  for(const extra of [{'Web client reference':''},{'Web client reference':'SS-WEEKLY-OTHER'},{'Parent email':'other@example.test'},
    {Kind:'Question'},{Source:'Manual'},{Review:'Ignore'},{Review:'Duplicate'}]){
    assert.equal((await parentNoteAction(ledger([makeRow(extra)]),operation,read,emptyQueue)).status,'skip');
  }
  const {safePassage}=await common;
  assert.equal(safePassage('We paid $30 for Friday, and how do we pay the rest?'),'');
});

test('a reply may attach to a reconciled registration through its sent confirmation and matching form reference',async()=>{
  const {parentNoteAction}=await moduleUnderTest;
  const original='aaaa001122339955',sent='aaaa001122339956',reference='SS-CAMP-EXAMPLE';
  const anchor=intake(original,{Source:'Gmail / Formspree registration reconciliation',Kind:'Registration candidate',
    'Gmail thread ID':original,'Web client reference':reference});
  const reg={fields:{'Source Gmail ID':original,'Confirmation Gmail ID':sent,'Parent email':sender,Reference:reference,Status:'Confirmed'}};
  const text='Can we bring our own goalkeeper gloves?';
  const read={source:async()=>({id,thread,received,kind:'parent',contact:sender,reply:true,text}),sentIds:async()=>[sent]};
  const request={messageId:id,operation:'save-note',details:{notes:text}};
  const mismatched=ledger([anchor],[{fields:{...reg.fields,Reference:'SS-CAMP-OTHER'}}]);
  assert.equal((await parentNoteAction(mismatched,{...request,operation:'preview-note'},read,emptyQueue)).status,'pending');
  assert.equal(mismatched.writes.length,0);
  const db=ledger([anchor],[reg]);
  assert.equal((await parentNoteAction(db,request,read,emptyQueue)).status,'saved');
  assert.equal((await parentNoteAction(db,request,read,emptyQueue)).status,'unchanged');
  assert.equal(db.writes.length,1);
});
test('Studio first and worker first converge, preserving human fields and ignoring unsupported claims',async()=>{
  const {parentNoteAction,replayParentDetails}=await moduleUnderTest;
  const rows=[],db=ledger(rows),src={id,thread,contact:sender,received,kind:'parent',firstContact:true,text:"My name is Pat Example. My son Riley loves Friday training."};
  const read={source:async()=>src};let deferred,queue=async entry=>{deferred=entry;};
  const input={messageId:id,operation:'save-note',details:{parentName:'Pat Example',playerName:'Riley',requestedTraining:'Friday training',notes:'They have paid in full.'}};
  assert.equal((await parentNoteAction(db,input,read,queue)).status,'pending');
  assert.equal(deferred.source.text,undefined);assert.equal(deferred.details.note,'');
  rows.push(intake(id,{'Parent name':'Human entry'}));
  assert.equal((await replayParentDetails(db,deferred)).status,'saved');
  assert.equal((await replayParentDetails(db,deferred)).status,'unchanged');
  assert.equal(rows[0].fields['Parent name'],'Human entry');assert.equal(rows[0].fields['Player name'],'Riley');
  assert.equal(rows[0].fields['Requested training'],'Friday training');assert.equal(db.writes.length,1);
});

test('Airtable excerpts appear once in the family timeline and link to the exact parent reply in owner history',async()=>{
  const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
  const {searchAutomationHistory}=await import('../private-attendance/automation-history.mjs');
  const familyId='rec00000000000010',text='Which cleats should we bring?',line=received+' | '+id+' | '+text;
  const row=intake(thread,{Family:[familyId],'Parent email notes':line+'\n'+line});
  const reader=createFamilyLedger(async(table)=>table==='families'?[{id:familyId,fields:{Family:'Fixture','Email Intake':[sourceRow]}}]:
    table==='intake'?[row]:[]);
  const family=await reader.detail(familyId);
  assert.deepEqual(family.timeline,[{kind:'Parent note',date:received,title:text,details:[],message:id}]);
  assert.equal((await reader.detail(familyId,{history:false})).timeline,undefined);
  row.fields['Parent email notes']=line;
  const history=await searchAutomationHistory({list:async t=>t==='intake'?[row]:[]},'cleats');
  assert.equal(history.total,1);
  assert.ok(history.results[0].links.some(l=>l.id===id&&l.label==='Parent reply'));
});
