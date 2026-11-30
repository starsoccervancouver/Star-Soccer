const {test}=require('node:test');
const assert=require('node:assert/strict');
const ref='SS-INQUIRY-FFFFFFFA-FFFF-4FFF-8FFF-FFFFFFFFFFFF';
const contact='parent@example.invalid';
async function setup(){
 const {mail,coach}=await import('../scripts/private-booking-preview/fixtures.mjs');
 const {classifyMessage}=await import('../private-attendance/gmail-message.mjs');
 const {syncLedgerEvent}=await import('../private-attendance/gmail-ledger.mjs');
 const sentTime=Date.parse('2026-11-20T22:00:00Z');
 const form=mail({'Landing page path':'/program-private-small-group.html','Client reference':ref.toLowerCase(),'Training format':'private',Players:'1',email:contact},'Star Soccer private coaching inquiry','noreply@formspree.io',coach,false,sentTime-3600000);
 const body='Saturday, November 28 at 1 p.m. works! Your private session with Coach Alex is confirmed for 1:00–2:30 p.m. at Training Turf. As promised, it is $65 CAD for the 90-minute session.';
 const sent=mail(body+'\nOn November 19 someone wrote:\n> A $100 CAD offer', 'Re: Star Soccer | Private Coaching Availability',coach,contact,true,sentTime);
 sent.payload.headers.push({name:'In-Reply-To',value:'<fixture@example.invalid>'});
 const tables={intake:[{id:'form',fields:{'Message ID':form.id,'Received date':'2026-11-20','Parent email':contact,Subject:'Star Soccer private coaching inquiry','Web client reference':ref.toLowerCase(),Review:'New'}}],families:[{id:'family',fields:{Email:contact,Players:['player']}}],staff:[{id:'coach',fields:{Name:'Alex Coach'}}],bookings:[],sessions:[],draftLog:[],players:[{id:'player',fields:{Family:['family'],Player:'Test Player'}}]};
 const db={async list(table,fields,filter){
  const entries=tables[table];
  if(!filter||table==='families')return entries;
  const [,field,value]=filter.match(/^\{([^}]+)\}='([^']+)'$/);return entries.filter(r=>r.fields[field]===value);
 },async save(table,fields,options){
  const entries=tables[table];let record=entries.find(r=>options.id?r.id===options.id:r.fields[options.key]===fields[options.key]);
  if(!record){record={id:'rec'+table+entries.length,fields:{}};entries.push(record);}
  Object.assign(record.fields,fields);return record;
 }};
 const classify=m=>classifyMessage(m,{},'starsoccervancouver@gmail.com',coach,true);
 const run=(source=form)=>syncLedgerEvent(db,classify(sent),{readPrivateForm:async id=>id===form.id?classify(source):null});
 return {run,db,tables,sent,form,classify,body};
}
test('verified historical-format Formspree + owner reply links a single priced session and original sent email across retries',async()=>{
 const {run,tables,sent,form,classify}=await setup();
 assert.equal(classify(form).type,'private-inquiry');assert.equal(classify(sent).type,'private-session-reply');
 await run();await run();
 assert.deepEqual([tables.bookings.length,tables.sessions.length,tables.draftLog.length],[1,1,1]);
 const b=tables.bookings[0].fields,s=tables.sessions[0],l=tables.draftLog[0].fields;
 assert.deepEqual(b['First session'],[s.id]);assert.equal(b['Charge CAD'],65);assert.equal(s.fields.Date,'2026-11-28');
 assert.equal(s.fields.Time,'1:00 pm – 2:30 pm');assert.equal(s.fields.Coach,'Alex Coach');assert.equal(l['Sent Gmail ID'],sent.id);
 assert.equal(l.Status,'Sent');assert.equal(b['Owner approved confirmation'],undefined);
 assert.equal(b['Original landing page'],'/program-private-small-group.html');
 assert.equal(b['Original traffic source'],'Unknown');assert.equal(b['Original visit ID'],undefined);
});
test('ordinary replies copy the verified original visit on confirmation and retries',async()=>{
 const {run,tables,form}=await setup();
 const visit='9e70b3af-ec24-4be4-b05a-52b2a7a07076';
 const fields=Buffer.from(form.payload.body.data,'base64url').toString()
  .replace('/program-private-small-group.html','/programs.html');
 form.payload.body.data=Buffer.from(fields+'\nIntake version:\nSS-PRIVATE-V1\nOriginal traffic source:\nGoogle organic\nVisit ID:\n'+visit).toString('base64url');
 await run();await run();
 assert.equal(tables.bookings.length,1);
 const b=tables.bookings[0].fields;
 assert.equal(b['Original landing page'],'/programs.html');
 assert.equal(b['Original traffic source'],'Google organic');
 assert.equal(b['Original visit ID'],visit);
});
test('conflicting identity, uncertain price, occupied time or missing form evidence goes to review without placing or charging',async()=>{
 for(const reason of ['siblings','wrong child','ambiguous amount','overlap','untrusted']){
  const {run,tables,sent,form,body}=await setup();
  if(reason==='siblings')tables.families[0].fields.Players.push('other');
  if(reason==='wrong child'){const text=Buffer.from(form.payload.body.data,'base64url').toString();form.payload.body.data=Buffer.from(text+'\nPlayer name: Different Child').toString('base64url');}
  if(reason==='ambiguous amount')sent.payload.body.data=Buffer.from(body+' Or $80 CAD.').toString('base64url');
  if(reason==='overlap')tables.sessions.push({id:'other',fields:{Date:'2026-11-28',Time:'1 pm – 2 pm',Coach:'Alex Coach',Venue:'Training Turf'}});
  if(reason==='untrusted')form.payload.headers.find(h=>h.name==='Authentication-Results').value='mx.google.com; dmarc=fail';
  await run();assert.equal(tables.bookings.length,0,reason);assert.equal(tables.draftLog.length,0,reason);
  assert.equal(tables.intake.find(r=>r.fields['Message ID']===sent.id)?.fields.Review,'Needs clarification',reason);
 }
});
test('only original authored text from a single-recipient sent reply qualifies',async()=>{
 const {sent,classify,body}=await setup();sent.labelIds=['SENT','DRAFT'];assert.equal(classify(sent),null);
 sent.labelIds=['SENT'];sent.payload.body.data=Buffer.from('Thanks!\nOn Thursday someone wrote:\n> '+body).toString('base64url');assert.equal(classify(sent),null);
 sent.payload.mimeType='text/html';sent.payload.body.data=Buffer.from('<p>Thank you</p><blockquote>'+body+'</blockquote>').toString('base64url');assert.equal(classify(sent),null);
 sent.payload.body.data=Buffer.from(body).toString('base64url');sent.payload.headers.push({name:'Cc',value:'extra@example.invalid'});assert.equal(classify(sent),null);
});
