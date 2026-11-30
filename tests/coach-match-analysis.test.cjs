/* These fixtures exercise the same verified Gmail source, HTTP handler and SQLite
   storage paths as Coach Desk. There is no external mailbox or ledger writer. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const rid=n=>'rec'+String(n).padStart(14,'0');
const vid='aa11111111111111',obs='aa22222222222222',reply='aa33333333333333',other='aa44444444444444';
const videoTitle='Video analysis pilot inquiry',matchTitle='Match observation pilot inquiry';
const alias='evan@starsoccer.ca',main='owner@example.test';
const deps=Promise.all(['attention-inbox','coach-store','sqlite-store','coach-auth','coach-http']
  .map(file=>import('../private-attendance/'+file+'.mjs')));
function message(id,subject,to=main,extras={}){
  const {threadId=id,labels=['INBOX'],...headers}=extras;
  return {id,threadId,labelIds:labels,payload:{headers:Object.entries({Subject:subject,To:to,From:'parent@example.test',
    'Message-ID':'<'+id+'@example.test>',...headers}).map(([name,value])=>({name,value}))}};
}
async function setup(t){
  const [{matchAnalysisSource},{createCoachStore},{openStore},{createCoachAuth},{createCoachHandler}]=await deps;
  const messages=new Map([
    [vid,message(vid,videoTitle)], [obs,message(obs,matchTitle,alias)],
    [reply,message(reply,'Re: '+videoTitle,main,{threadId:vid,References:'<'+vid+'@example.test>'})],
    [other,message(other,videoTitle,main,{threadId:vid})]
  ]);
  const rows=[vid,obs,other].map(id=>({fields:{Kind:'Question','Message ID':id}}));
  const labels={'Admin':'admin-label'};
  const read=async path=>{
    const [type,id]=path.split('/');
    if(type==='messages'&&messages.has(id))return messages.get(id);
    if(type==='threads')return {messages:[...messages.values()].filter(m=>m.threadId===id)};
    throw Error('GMAIL_404');
  };
  const source=(id,mailbox)=>matchAnalysisSource({ledger:{list:async()=>rows},read,labels},id,mailbox);
  const store=openStore();
  t.after(()=>store.close());
  const coaches=createCoachStore({store,ownerEmail:main,ownerName:'Fictional Owner'}),owner=coaches.actor(main);
  const staff=(name,address,role)=>{
    coaches.saveUser(owner,{name,email:address,role});
    return coaches.actor(address);
  };
  const restricted=staff('Fictional coach','staff@example.test','coach');
  const personal=staff('Fictional alias admin','evan.lycos@gmail.com','super_admin');
  const players=[{id:rid(1),name:'Avery Example'},{id:rid(2),name:'Avery Example'}];
  const auth=createCoachAuth({store,coaches});
  const roster={sessions:[1,2].map(n=>({id:rid(n+10),label:'Session '+n,issues:[],players:[{
    playerId:rid(n),name:'Avery Example',guardianName:'Private guardian'
  }]}))};
  const handler=createCoachHandler({coaches,auth,assets:{},cookieKey:'x'.repeat(43),overview:async()=>roster,familyLedger:{registeredPlayers:async()=>players},
    attention:async payload=>{assert.equal(payload.action,'match-analysis-source');return source(payload.id,payload.mailbox);}});
  async function req(actor,path,body){
    const session=auth.createVerifiedSession(actor.email),origin='https://attendance.starsoccer.ca';
    const res=await handler(new Request(origin+'/workspace/api/match-analysis/'+path,{method:'POST',
      headers:{origin,'Content-Type':'application/json',cookie:'__Host-ss_staff='+session.token,'X-CSRF-Token':session.csrf},
      body:JSON.stringify(body)}));
    return {status:res.status,...await res.json()};
  }
  return {messages,rows,source,coaches,store,owner,restricted,personal,req,players};
}
test('both fictional inquiries link to the chosen same-name player; retries, replies and edits are safe',async t=>{
  const {owner,req,store,coaches,players}=await setup(t),playerId=rid(2);
  const input={messageId:vid,playerId,version:0,focus:'Receiving with pressure behind',details:'First half, blue number 8',nextAction:'Review the first three receptions'};
  const initial=await req(owner,'source',{messageId:vid});
  assert.deepEqual(initial,{status:200,source:{messageId:vid,subject:videoTitle,kind:'video'},intake:null});
  const first=await req(owner,'link',input);
  assert.equal(first.status,200);assert.equal(first.intake.version,1);assert.equal(first.intake.playerId,playerId);
  assert.deepEqual(await req(owner,'link',{...input,messageId:reply}),first);
  assert.deepEqual((await req(owner,'source',{messageId:reply})).intake,first.intake);
  assert.equal((await req(owner,'link',{...input,playerId:rid(1)})).error,'MATCH_ALREADY_LINKED');
  assert.equal((await req(owner,'link',{...input,focus:'Conflicting edit'})).error,'MATCH_INTAKE_CHANGED');
  const updated=await req(owner,'link',{...input,version:1,nextAction:'Review at minute 08:12'});
  assert.equal(updated.intake.version,2);
  const second=await req(owner,'link',{messageId:obs,playerId,version:0,details:'Saturday, 10 am at the practice field'});
  assert.equal(second.intake.kind,'observation');
  const read=()=>req(owner,'player',{playerId});
  assert.deepEqual(new Set((await read()).intakes.map(row=>row.messageId)),new Set([vid,obs]));
  assert.deepEqual((await req(owner,'player',{playerId:rid(1)})).intakes,[]);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM coach_audit WHERE action='match-analysis-intake-linked'").n,2);
  assert.equal((await req(owner,'link',{messageId:other,playerId:rid(99),version:0})).error,'PLAYER_NOT_FOUND');
  assert.equal((await req(owner,'link',{...input,version:2,focus:'x'.repeat(601)})).error,'INVALID_MATCH_INTAKE');
  coaches.removePlayerProfile(owner,playerId,players[1]);
  assert.equal((await read()).status,404);assert.equal((await req(owner,'source',{messageId:vid})).status,404);
  assert.equal((await req(owner,'link',input)).status,404);
});
test('the owner can deliberately correct one link and retry safely without moving another inquiry or losing details',async t=>{
  const {owner,req,store,personal,restricted}=await setup(t);
  const fromPlayerId=rid(1),playerId=rid(2);
  const original=(await req(owner,'link',{messageId:vid,playerId:fromPlayerId,version:0,focus:'Receiving',details:'Minute 06:10',nextAction:'Review jersey 11'})).intake;
  await req(owner,'link',{messageId:obs,playerId:fromPlayerId,version:0});
  const move={messageId:vid,fromPlayerId,playerId,version:original.version};
  for(const actor of [restricted,personal])assert.equal((await req(actor,'move',move)).status,403);
  assert.equal((await req(owner,'move',{...move,version:2})).error,'MATCH_INTAKE_CHANGED');
  assert.equal((await req(owner,'move',{...move,playerId:rid(3)})).error,'PLAYER_NOT_FOUND');
  const corrected=await req(owner,'move',move);
  assert.equal(corrected.status,200);
  assert.deepEqual(corrected.intake,{...original,playerId,version:2,updatedAt:corrected.intake.updatedAt});
  assert.deepEqual(await req(owner,'move',{...move,messageId:reply}),corrected);
  assert.deepEqual((await req(owner,'player',{playerId:fromPlayerId})).intakes.map(r=>r.messageId),[obs]);
  assert.deepEqual((await req(owner,'player',{playerId})).intakes.map(r=>r.messageId),[vid]);
  const audit=store.all("SELECT target,detail FROM coach_audit WHERE action='match-analysis-intake-moved'");
  assert.deepEqual(audit.map(r=>[r.target,JSON.parse(r.detail)]),[[playerId,{source:vid,fromPlayerId,playerId,previousVersion:1}]]);
  // A coincidental new destination or a replay after a later edit isn't this same command.
  assert.equal((await req(owner,'move',{...move,fromPlayerId:rid(3)})).error,'MATCH_INTAKE_CHANGED');
  await req(owner,'link',{messageId:vid,playerId,version:2,focus:'Recheck in game'});
  assert.equal((await req(owner,'move',move)).error,'MATCH_INTAKE_CHANGED');
});
test('inquiry reads and linked card history respect family and individual mailbox access',async t=>{
  const {owner,personal,restricted,req}=await setup(t),playerId=rid(2);
  for(const id of [obs,vid])assert.equal((await req(owner,'link',{playerId,messageId:id,version:0})).status,200);
  for(const actor of [owner,personal]){
    const src=await req(actor,'source',{messageId:obs});
    assert.equal(src.status,200);assert.equal(src.intake.kind,'observation');
    assert.equal('mailboxes' in src.intake,false);
  }
  for(const path of ['source','link','player'])assert.equal((await req(restricted,path,{playerId,messageId:obs,version:0})).status,403);
  assert.equal((await req(personal,'source',{messageId:vid})).status,404);
  assert.equal((await req(personal,'link',{playerId,messageId:vid,version:0})).status,404);
  assert.deepEqual((await req(personal,'player',{playerId})).intakes.map(i=>i.messageId),[obs]);
});
test('assigned coaches can link only their addressed inquiry to a currently assigned player card',async t=>{
  const {owner,req,coaches,rows}=await setup(t);
  const address='evan.lycos@gmail.com',sessionId=rid(12),playerId=rid(2);
  coaches.saveUser(owner,{name:'Fictional assigned coach',email:address,role:'coach',expectedVersion:1});
  const actor=coaches.actor(address);
  coaches.assign(owner,{email:address,sessionId,assigned:true});
  const open=()=>req(actor,'source',{messageId:obs});
  const input={playerId,messageId:obs,version:0,focus:'Receiving facing forward'};
  const draft=await open();
  assert.deepEqual(draft.players,[{id:playerId,name:'Avery Example',context:'Session 2'}]);
  assert.equal(draft.source.href,'/workspace/api/coach-inquiry/'+obs);
  assert.equal((await req(actor,'link',{...input,playerId:rid(1)})).error,'PLAYER_NOT_FOUND');
  assert.equal((await req(actor,'link',{...input,messageId:vid})).error,'MATCH_INQUIRY_UNAVAILABLE');
  assert.equal((await req(actor,'link',input)).status,200);
  assert.equal((await req(owner,'link',{playerId,messageId:vid,version:0})).status,200);
  assert.deepEqual((await req(actor,'player',{playerId})).intakes.map(record=>record.messageId),[obs]);
  rows[1].fields['Reply workflow']='Sent - confirmed';
  assert.equal((await open()).source.href,undefined);
  const update=await req(actor,'link',{...input,version:1,nextAction:'Watch the next match'});
  assert.equal(update.intake.nextAction,'Watch the next match');
  coaches.assign(owner,{email:address,sessionId,assigned:false});
  for(const [path,body] of [['source',{messageId:obs}],['link',input],['player',{playerId}]])
    assert.equal((await req(actor,path,body)).error,'PLAYER_NOT_FOUND');
});
test('verified source requires a ledger question and an eligible exact original, even in a thread with another inquiry',async t=>{
  const {messages,rows,source}=await setup(t);
  assert.equal((await source(reply)).messageId,vid);
  assert.equal((await source(other)).messageId,other);
  assert.equal(await source(reply,alias),null);
  assert.equal((await source(obs,alias)).kind,'observation');
  for(const labels of [['admin-label'],['SENT'],['TRASH'],['DRAFT'],['SPAM']]){
    messages.set(vid,message(vid,videoTitle,main,{labels}));
    assert.equal(await source(vid),null);assert.equal(await source(reply),null);
  }
  messages.set(vid,message(vid,videoTitle));
  messages.set(reply,message(reply,'Re: '+videoTitle,main,{threadId:vid,References:'<unrelated@example.test>'}));
  assert.equal(await source(reply),null);
  rows[0].fields.Review='Ignore';assert.equal(await source(vid),null);
  rows[0].fields.Review='';rows[0].fields.Kind='Payment';assert.equal(await source(vid),null);
  rows[0].fields.Kind='Question';messages.set(vid,message(vid,'Video analysis announcement'));assert.equal(await source(vid),null);
  assert.equal(await source('aa55555555555555'),null);
});
