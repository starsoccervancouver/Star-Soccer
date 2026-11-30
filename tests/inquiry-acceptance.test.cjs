const {test}=require('node:test');
const assert=require('node:assert/strict');
const address='parent@example.org',owner='owner@example.com',threadId='123412341234',today=1800000000000;
function mail(id,from,to,text,headers={},sent=false){
  return {id,threadId,internalDate:String(today+(sent?0:1)),labelIds:[sent?'SENT':'INBOX'],
    payload:{mimeType:'text/plain',body:{data:Buffer.from(text).toString('base64url')},headers:Object.entries({
      From:from,To:to,Subject:'Soccer lessons','Message-ID':'<'+id+'@example.org>','Authentication-Results':'mx.google.com; dmarc=pass header.from=example.org',...headers
    }).map(([name,value])=>({name,value}))}};
}
const offerText='Player: Jamie Example\nSession: Sunday at Kits\nPlease reply to confirm.';
async function scenario({offer=offerText,reply="OK, I'd like to come.",extra={},from=address,after=0,history=[],later=false}={}){
  const sent=mail('abcdef123456',owner,address,offer,{},true);
  const inbound=mail('123456abcdef',from,owner,reply,{'In-Reply-To':'<abcdef123456@example.org>',...extra});
  const {acceptedInquiry}=await import('../private-attendance/inquiry-acceptance.mjs');
  return acceptedInquiry(inbound,{owners:[owner],activatedAt:today+after,readThread:async()=>({id:threadId,messages:[...history,sent,inbound,...(later?[{...inbound,id:'undo',internalDate:String(today+100)}]:[])]})});
}
test('direct affirmative to a named offer creates linked profiles and a single booking approval on replay',async()=>{
 const event=await scenario();assert.equal(event.type,'accepted-inquiry');
 const {syncLedgerEvent}=await import('../private-attendance/gmail-ledger.mjs');
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const tables={families:[],players:[],intake:[],registrations:[],bookings:[],payments:[]};
 let writes=0,serial=0;
 const db={list:async n=>tables[n],save:async(n,fields,{key})=>{
   writes++;let row=tables[n].find(r=>r.fields[key]===fields[key]);
   if(!row){row={id:'rec'+String(++serial).padStart(14,'0'),fields:{}};tables[n].push(row);}
   Object.assign(row.fields,fields);return row;
 }};
 await syncLedgerEvent(db,event,{confirmedDraftFlow:true});
 assert.equal(writes,3);await syncLedgerEvent(db,event,{confirmedDraftFlow:true});assert.equal(writes,3);
 assert.deepEqual(Object.values(tables).map(x=>x.length),[1,1,1,0,0,0]);
 assert.equal(tables.intake[0].fields.Kind,'Registration candidate');
 assert.equal(tables.intake[0].fields.Review,'Needs clarification');
 assert.ok(tables.intake[0].fields['Original message link'].endsWith(event.id));
 const directory=await createFamilyLedger(n=>db.list(n==='Email Intake'?'intake':n)).registeredPlayers();
 assert.deepEqual(directory,[{id:tables.players[0].id,name:event.child,familyId:tables.families[0].id}]);
});
test('replies, identity and offer must uniquely and currently support acceptance',async()=>{
 for(const reply of ['Yes, please.','Yes please!', "We'd like to come."]){
   assert.equal((await scenario({reply})).type,'accepted-inquiry');
 }
 for(const reply of ['Maybe',"Yes, if the fee is $20",'Okay?']){
   assert.equal((await scenario({reply})).offerReplyReview,true);
 }
 for(const bad of [{reply:'No\n> Yes, please book us'},{extra:{Cc:'other@example.org'}},
  {extra:{Subject:'Re: Match observation pilot inquiry'}},{extra:{Subject:'Re: Video analysis pilot inquiry'}},
  {extra:{'In-Reply-To':'<different@example.org>'}},{extra:{'Authentication-Results':'mx.google.com; dmarc=fail header.from=example.org'}},{from:'other@example.org'},
  {after:2},{later:true},{offer:'Is Sunday at Kits convenient?'},{history:[mail('ab12ab12',owner,address,'Confirmed',{Subject:'Star Soccer registration confirmed | SS-WEEK-01'},true)]}]){
    assert.equal(await scenario(bad),undefined,JSON.stringify(bad));
 }
 for(const offer of [offerText.replace('Jamie Example','Jamie and Alex'),offerText.replace('Sunday at Kits','Sunday or Monday'),offerText.replace('Session: Sunday at Kits','')]){
   assert.equal((await scenario({offer})).acceptanceReview,true);
 }
});

test('the authenticated Gmail poll records an ordinary inquiry, promotes a direct reply once and surfaces the owner action',async()=>{
  const {createCloudMail}=await import('../private-attendance/gmail-cloud.mjs');
  const {STAR_SOCCER_OWNER:mailbox}=await import('../private-attendance/deployment-config.mjs');
  const {depositLabel}=await import('../private-attendance/gmail-message.mjs');
  const records=new Map(),tables=new Map(),messages=new Map(),entries=[],writes=[];
  let now=today-1000,lastHistory=1,serial=0;
  const storage={
    get:async key=>Array.isArray(key)?new Map(key.filter(k=>records.has(k)).map(k=>[k,records.get(k)])):records.get(key),
    put:async(k,v)=>records.set(k,v),delete:async k=>records.delete(k),transaction:fn=>fn(storage),setAlarm:async()=>{},
    list:async({prefix,limit})=>new Map([...records].filter(([key])=>key.startsWith(prefix)).slice(0,limit))
  };
  const fetchFn=async(input,options)=>{
    const url=new URL(input),path=decodeURIComponent(url.pathname).split('/');
    const final=path.at(-1);
    if(url.hostname==='oauth2.googleapis.com')return Response.json({access_token:'fixture',refresh_token:'fixture',scope:'https://www.googleapis.com/auth/gmail.readonly'});
    if(url.hostname==='gmail.googleapis.com'){
      assert.equal(options.method,undefined,'Gmail stays read-only');
      if(final==='profile')return Response.json({emailAddress:mailbox,historyId:'1'});
      if(final==='labels')return Response.json({labels:[{name:depositLabel,id:'label-d'}]});
      if(final==='history')return Response.json({historyId:String(++lastHistory),history:entries.splice(0)});
      if(final==='messages')return Response.json({messages:[]});
      if(path.at(-2)==='threads')return Response.json({id:final,messages:[...messages.values()].filter(m=>m.threadId===final)});
      if(path.at(-2)==='messages')return Response.json(messages.get(final));
    }
    if(url.hostname==='api.airtable.com'){
      if(!tables.has(final))tables.set(final,[]);
      const rows=tables.get(final);
      if(options.method==='PATCH'){
        const {records:batch,performUpsert}=JSON.parse(options.body);
        for(const item of batch){
          const field=performUpsert.fieldsToMergeOn[0];
          assert.ok(!rows.some(r=>r.fields[field]===item.fields[field]),'fixture expects no repeated writes');
          rows.push({id:'rec'+String(++serial).padStart(14,'0'),fields:item.fields});writes.push(final);
        }
        return Response.json({records:rows.slice(-batch.length)});
      }
      const filter=url.searchParams.get('filterByFormula')||'';
      const id=/^\{Message ID\}='([^']+)'$/.exec(filter)?.[1];
      return Response.json({records:rows.filter(r=>(!id||r.fields['Message ID']===id)&&(!filter.includes('Accepted inquiry via Gmail')||r.fields.Source==='Accepted inquiry via Gmail'))});
    }
    throw Error('Unexpected fixture request');
  };
  const env={COOKIE_KEY:'fixture',GOOGLE_CLIENT_ID:'fixture',GOOGLE_CLIENT_SECRET:'fixture',AIRTABLE_CONFIG:'{"baseId":"fixture","tables":{}}'};
  const worker=createCloudMail(storage,env,{fetchFn,clock:()=>now});
  assert.equal((await worker.handle('status')).inquiryAcceptanceEnabled,false);
  env.INQUIRY_ACCEPTANCE_ENABLED='true';
  const start=await worker.handle('start',{});
  await worker.handle('finish',{state:new URL(start.url).searchParams.get('state'),browser:start.browser,code:'fixture'});
  await worker.cycle();await worker.cycle();
  const status=await worker.handle('status');
  assert.equal(status.inquiryAcceptanceEnabled,true);
  assert.equal(status.inquiryAcceptanceActivatedAt,new Date(now).toISOString());
  delete env.INQUIRY_ACCEPTANCE_ENABLED;
  await worker.cycle();
  assert.equal((await worker.handle('status')).inquiryAcceptanceEnabled,true,'a later release may omit the original opt-in');
  now=today+10;
  async function receive(m){
    messages.set(m.id,m);entries.push({messagesAdded:[{message:{id:m.id}}]});
    await worker.cycle();
    assert.equal((await worker.handle('status')).pendingRetries,0);
  }
  const inquiry=mail('ffffff000001',address,mailbox,'Do you have space for soccer lessons?',{Subject:'Quick question'});
  inquiry.internalDate=String(today-3);
  await receive(inquiry);
  const unrelated=mail('ffffff000002',address,mailbox,'Your invoice is attached',{Subject:'Invoice'});
  unrelated.threadId=unrelated.id;
  await receive(unrelated);
  assert.equal(tables.get('Email Intake').length,1);
  assert.equal(tables.get('Email Intake')[0].fields.Kind,'Question');
  const offer=mail('abcdef123456',mailbox,address,offerText,{Subject:'Re: Quick question'},true);
  await receive(offer);
  const reply=mail('aaa111bbb222',address,mailbox,"OK, I'd like to come.",{Subject:'Re: Quick question','In-Reply-To':'<'+offer.id+'@example.org>'});
  await receive(reply);await receive(reply);
  const repeat={...reply,id:'aaa111bbb223',internalDate:String(today+3)};
  await receive(repeat);
  assert.deepEqual(writes,['Email Intake','Families','Players','Email Intake']);
  assert.equal(tables.has('Bookings'),false);
  assert.equal(tables.has('Payments'),false);
  const report=await worker.handle('attention',{kind:'registrations',allowOwnerApprovals:true});
  assert.equal(report.items.length,1);
  assert.match(report.items[0].status,/Jamie Example.*Sunday at Kits.*add the existing player.*agreed fee/);
  assert.ok(report.items[0].href.endsWith('#all/'+reply.id));
  const regular=await worker.handle('attention',{kind:'registrations'});
  assert.equal(regular.items.length,0,'unprivileged Reports must not share the owner cache');
  const {completionToken,receipt}=report.items[0];
  const completion={kind:'registrations',completionToken,receipt,completed:true};
  await assert.rejects(worker.handle('attention',completion),/INVALID_REQUEST/);
  await worker.handle('attention',{...completion,allowOwnerApprovals:true});
  assert.equal((await worker.handle('attention',{kind:'registrations',history:true})).items.length,0);
  assert.equal((await worker.handle('attention',{kind:'registrations',history:true,allowOwnerApprovals:true})).items.length,1);
  env.INQUIRY_ACCEPTANCE_ENABLED='false';await worker.cycle();
  assert.equal((await worker.handle('status')).inquiryAcceptanceActivatedAt,null);
  delete env.INQUIRY_ACCEPTANCE_ENABLED;
  assert.equal((await worker.handle('status')).inquiryAcceptanceEnabled,false);
});
