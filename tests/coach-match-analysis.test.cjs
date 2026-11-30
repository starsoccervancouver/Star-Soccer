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
async function setup(t,{parentReportEmail,findParentReportEmail,reportRecipient}={}){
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
  const handler=createCoachHandler({coaches,auth,assets:{},cookieKey:'x'.repeat(43),overview:async()=>roster,parentReportEmail,findParentReportEmail,familyLedger:{registeredPlayers:async()=>players,reportRecipient},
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
  for(const path of ['source','link','player'])assert.equal((await req(restricted,path,path==='player'?{playerId}:{playerId,messageId:obs,version:0})).status,403);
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

const commandId=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const clipEntry=(playerId)=>({playerId,requestId:commandId(1),matchDate:'2026-12-06',matchLabel:'Harbour U13',moment:'08:40',observed:'Received square to the ball and could not turn away from pressure.'});
const planEntry=(playerId,observationIds)=>({playerId,requestId:commandId(3),observationIds,title:'Check the far shoulder',practice:'Receive on the half-turn with a recovering defender.',measure:'Count shoulder checks before the first five pressured receptions.'});
const checkEntry=(playerId,priorityId)=>({playerId,priorityId,requestId:commandId(4),matchDate:'2026-12-13',matchLabel:'Riverside U13',moment:'Minutes 6–41',result:'Four scans in five pressured receptions.',nextStep:'Repeat with the defender approaching from either side.'});

test('a timestamp and a live moment support one priority and a later game check; retries and corrected intakes stay isolated',async t=>{
  const {owner,req,store,personal}=await setup(t),playerId=rid(2),otherPlayer=rid(1);
  for(const messageId of [vid,obs])await req(owner,'link',{messageId,playerId,version:0});
  const clip={...clipEntry(playerId),messageId:vid,clipReference:'Harbour U13 first half, wide camera'};
  const live={...clip,requestId:commandId(2),messageId:obs,clipReference:'',moment:'24th minute, defending a throw-in',observed:'Missed the runner on the far side.'};
  const first=await req(owner,'observation',clip);
  assert.equal(first.status,200);assert.equal(first.observation.kind,'video');
  assert.equal((await req(owner,'player',{playerId})).observations[0].clipReference,clip.clipReference);
  assert.deepEqual(await req(owner,'observation',clip),first);
  assert.equal((await req(owner,'observation',{...clip,observed:'Changed after saving'})).error,'MATCH_LOG_REUSED');
  const second=await req(owner,'observation',live);
  assert.equal(second.observation.kind,'observation');
  const plan=planEntry(playerId,[second.observation.id,first.observation.id]);
  const savedPlan=await req(owner,'priority',plan);
  assert.equal(savedPlan.status,200);
  assert.deepEqual(await req(owner,'priority',{...plan,observationIds:[...plan.observationIds].reverse()}),savedPlan);
  const followup=checkEntry(playerId,savedPlan.priority.id);
  const savedCheck=await req(owner,'check',followup);
  assert.equal(savedCheck.status,200);assert.deepEqual(await req(owner,'check',followup),savedCheck);
  const summary=async(actor,id)=>{
    const log=await req(actor,'player',{playerId:id});
    return [log.observations.length,log.priorities.length,log.checks.length];
  };
  assert.deepEqual(await summary(owner,playerId),[2,1,1]);
  assert.deepEqual(await summary(owner,otherPlayer),[0,0,0]);
  // This coach can see the live evidence but the priority and check also depend on the shared inbox's private clip.
  assert.deepEqual(await summary(personal,playerId),[1,0,0]);
  for(const [action,payload] of [['observation',clip],['priority',plan],['check',followup]]){
    assert.equal((await req(personal,action,payload)).error,'MATCH_EVIDENCE_UNAVAILABLE');
    assert.equal((await req(owner,action,{...payload,playerId:otherPlayer})).error,'MATCH_EVIDENCE_UNAVAILABLE');
  }
  assert.equal((await req(owner,'move',{messageId:obs,fromPlayerId:playerId,playerId:otherPlayer,version:1})).status,200);
  assert.deepEqual(await summary(owner,playerId),[1,0,0]);assert.deepEqual(await summary(owner,otherPlayer),[0,0,0]);
  assert.equal((await req(owner,'check',followup)).error,'MATCH_EVIDENCE_UNAVAILABLE');
  assert.equal((await req(owner,'move',{messageId:obs,fromPlayerId:otherPlayer,playerId,version:2})).status,200);
  assert.deepEqual(await summary(owner,playerId),[2,1,1]);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM coach_match_log').n,4);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM coach_audit WHERE action IN ('match-observation-recorded','match-priority-recorded','match-check-recorded')").n,4);
});

test('a coach without a personal inbox can record an assigned player directly, with author and current assignment checks',async t=>{
  const {coaches,owner,req,restricted,players}=await setup(t),playerId=rid(2),sessionId=rid(12);
  coaches.saveUser(owner,{name:'Another fictional coach',email:'othercoach@example.test',role:'coach'});
  const colleague=coaches.actor('othercoach@example.test');
  for(const actor of [restricted,colleague])coaches.assign(owner,{email:actor.email,sessionId,assigned:true});
  const clip={...clipEntry(playerId),kind:'video'};
  assert.equal((await req(restricted,'observation',clip)).status,200);
  assert.deepEqual((await req(restricted,'player',{playerId})).intakes,[]);
  const live={...clip,requestId:commandId(2),kind:'observation',moment:'Second-half throw-in'};
  assert.equal((await req(owner,'observation',live)).status,200);
  const plan=planEntry(playerId,[clip.requestId]);
  assert.equal((await req(restricted,'priority',plan)).status,200);
  const check=checkEntry(playerId,plan.requestId);
  assert.equal((await req(restricted,'check',check)).status,200);
  assert.deepEqual((await req(owner,'player',{playerId})).observations.map(e=>e.id),[live.requestId,clip.requestId]);
  assert.deepEqual((await req(restricted,'player',{playerId})).observations.map(e=>e.id),[clip.requestId]);
  const colleagueLog=await req(colleague,'player',{playerId});
  for(const key of ['observations','priorities','checks'])assert.deepEqual(colleagueLog[key],[]);
  assert.equal((await req(colleague,'priority',plan)).error,'MATCH_EVIDENCE_UNAVAILABLE');
  assert.equal((await req(colleague,'check',check)).error,'MATCH_EVIDENCE_UNAVAILABLE');
  assert.equal((await req(restricted,'source',{messageId:vid})).status,403);
  assert.equal((await req(restricted,'observation',{...clip,playerId:rid(1)})).status,403);
  coaches.assign(owner,{email:restricted.email,sessionId,assigned:false});
  assert.equal((await req(restricted,'player',{playerId})).status,403);
  assert.equal((await req(restricted,'check',check)).status,403);
  assert.equal((await req(owner,'observation',{...clip,playerId:rid(55)})).error,'PLAYER_NOT_FOUND');
  coaches.removePlayerProfile(owner,playerId,players[1]);assert.equal((await req(owner,'player',{playerId})).status,404);
});

test('log rejects invalid dates and clip timestamps, missing evidence and a reassessment in the original game',async t=>{
  const {owner,req}=await setup(t),playerId=rid(1);
  const clip={...clipEntry(playerId),kind:'video'};
  for(const bad of [{moment:'24:71'},{moment:'24th minute'},{matchDate:'2026-02-30'},{observed:'   '},{kind:'unknown'},{requestId:'abc'},
    {kind:'observation',clipReference:'A video'},{clipReference:'x'.repeat(501)}]){
    assert.equal((await req(owner,'observation',{...clip,...bad})).status,400);
  }
  assert.equal((await req(owner,'observation',{...clip,moment:'1:05:48'})).status,200);
  const plan=planEntry(playerId,[clip.requestId]);
  assert.equal((await req(owner,'priority',{...plan,observationIds:[]})).status,400);
  assert.equal((await req(owner,'priority',{...plan,observationIds:[commandId(99)]})).status,404);
  for(const key of ['title','practice','measure'])assert.equal((await req(owner,'priority',{...plan,[key]:' '})).status,400);
  assert.equal((await req(owner,'priority',plan)).status,200);
  const followup=checkEntry(playerId,plan.requestId);
  for(const bad of [{matchDate:'2026-12-05'},{matchDate:clip.matchDate,matchLabel:' HArbour  U13 '}]){
    assert.equal((await req(owner,'check',{...followup,...bad})).error,'MATCH_CHECK_DATE');
  }
  assert.equal((await req(owner,'check',{...followup,matchDate:clip.matchDate,matchLabel:'Tournament second game vs Riverside'})).status,200);
});

const reportDraft=(playerId,observationIds,priorityId)=>({
  id:commandId(10),playerId,version:0,priorityId,observationIds,checkId:null,
  observationSummary:'A defender reached the ball after the first touch.',
  strengths:'On two of the five passes the player checked over their shoulder before receiving.',
  trainingFocus:'Practise a shoulder check as the pass travels, then take a first touch through the open gate.',
  progress:''
});

test('email drafts require family access, the selected player, the current saved report and its verified parent',async t=>{
  const writes=[],playerId=rid(2),reportId=commandId(10);
  let contact=null,existing=null,contactAfterRead;
  const {owner,restricted,coaches,req}=await setup(t,{
    parentReportEmail:async payload=>{writes.push(payload);return {draftId:'fictional-1'};},
    findParentReportEmail:async()=>{if(contactAfterRead)contact=contactAfterRead;return existing;},
    reportRecipient:async id=>{assert.equal(id,playerId);return contact;}
  });
  const evidence={...clipEntry(playerId),kind:'video'},plan=planEntry(playerId,[evidence.requestId]);
  const draft=reportDraft(playerId,[evidence.requestId],plan.requestId);
  for(const [action,input] of [['observation',evidence],['priority',plan],['report',draft]])
    assert.equal((await req(owner,action,input)).status,200);
  const action='report-email-draft',input={playerId,reportId,version:1};
  coaches.saveUser(owner,{email:'ordinary-admin@example.test',name:'Ordinary admin',role:'admin'});
  for(const actor of [restricted,coaches.actor('ordinary-admin@example.test')])
    assert.equal((await req(actor,action,input)).status,403);
  assert.equal((await req(owner,action,{...input,playerId:rid(1)})).status,404);
  assert.equal((await req(owner,action,{...input,version:2})).error,'PARENT_REPORT_CHANGED');
  for(const extra of [{recipient:'other@example.test'},{attachment:'bad.pdf'},{strengths:'unreviewed'}])
    assert.equal((await req(owner,action,{...input,...extra})).status,400);
  assert.equal((await req(owner,action,input)).error,'REPORT_PARENT_UNVERIFIED');
  assert.equal(writes.length,0);
  contact={playerName:'Avery Example',familyId:rid(300),recipient:'parent@example.test',guardianName:'Fictional Guardian'};
  const created=await req(owner,action,input);
  assert.deepEqual(created,{status:200,draftId:'fictional-1',recipient:contact.recipient});
  assert.deepEqual(writes,[{...input,...contact,report:{observationSummary:draft.observationSummary,
    strengths:draft.strengths,trainingFocus:draft.trainingFocus,progress:'',checkId:false}}]);
  const lookup='report-email-draft-status';
  for(const actor of [restricted,coaches.actor('ordinary-admin@example.test')])
    assert.equal((await req(actor,lookup,input)).status,403);
  assert.equal((await req(owner,lookup,{...input,playerId:rid(1)})).status,404);
  assert.equal((await req(owner,lookup,{...input,version:2})).error,'PARENT_REPORT_CHANGED');
  assert.equal((await req(owner,lookup,{...input,recipient:'other@example.test'})).status,400);
  assert.deepEqual(await req(owner,lookup,input),{status:200,draft:null});
  existing={draftId:'fictional-1',draftUrl:'https://mail.google.com/mail/u/?authuser=desk%40example.test#drafts?compose=abc'};
  assert.deepEqual(await req(owner,lookup,input),{status:200,draft:{...existing,recipient:contact.recipient}});
  contactAfterRead={...contact,recipient:'replacement@example.test'};
  assert.equal((await req(owner,lookup,input)).error,'REPORT_DRAFT_REVIEW');
  assert.equal(writes.length,1,'Status checks never call the draft writer');
});

test('parent report drafts use selected player evidence, survive reload and edits, and keep pending progress unmeasured',async t=>{
  const {owner,restricted,coaches,req,store}=await setup(t),playerId=rid(2),otherPlayer=rid(1);
  coaches.assign(owner,{email:restricted.email,sessionId:rid(12),assigned:true});
  const evidence={...clipEntry(playerId),kind:'video'};
  const plan=planEntry(playerId,[evidence.requestId]),check=checkEntry(playerId,plan.requestId);
  await req(restricted,'observation',evidence);await req(restricted,'priority',plan);
  const input=reportDraft(playerId,[evidence.requestId],plan.requestId);
  const read=async(actor,id)=>(await req(actor,'player',{playerId:id})).reports;
  assert.equal((await req(restricted,'report',{...input,progress:'Claims an improvement without a check.'})).status,400);
  assert.equal((await req(restricted,'report',{...input,strengths:'  '})).status,400);
  const created=await req(restricted,'report',input);
  assert.equal(created.status,200);
  assert.equal(created.report.version,1);assert.equal(created.report.canEdit,true);
  assert.equal(created.report.checkId,null);assert.equal(created.report.progress,'');
  assert.deepEqual(await req(restricted,'report',input),created);
  assert.deepEqual(await read(restricted,playerId),[created.report]);
  assert.deepEqual(await read(owner,otherPlayer),[]);
  assert.equal((await req(owner,'report',{...input,playerId:otherPlayer})).status,404);
  const second={...evidence,requestId:commandId(11),moment:'23:12'};
  await req(restricted,'observation',second);
  const secondPriority={...plan,requestId:commandId(12),observationIds:[second.requestId]};
  await req(restricted,'priority',secondPriority);
  const unrelatedCheck={...check,requestId:commandId(13),priorityId:secondPriority.requestId};
  await req(restricted,'check',unrelatedCheck);
  assert.equal((await req(restricted,'report',{...input,observationIds:[second.requestId]})).status,404);
  assert.equal((await req(restricted,'report',{...input,checkId:unrelatedCheck.requestId,progress:'Four of five.'})).status,404);
  await req(restricted,'check',check);
  const update={...input,version:1,progress:'In the next game the player checked before four of five pressured receptions.',checkId:check.requestId};
  const edited=await req(owner,'report',update);
  assert.equal(edited.status,200);assert.equal(edited.report.version,2);
  assert.deepEqual(await req(owner,'report',update),edited);
  assert.equal((await req(restricted,'report',{...update,strengths:'Stale wording.'})).error,'PARENT_REPORT_CHANGED');
  assert.equal((await req(restricted,'report',{...input,progress:'x'.repeat(1801)})).status,400);
  assert.deepEqual(await read(restricted,playerId),[edited.report]);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM coach_parent_reports').n,1);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM coach_audit WHERE action LIKE 'parent-report-%'").n,2);
  coaches.assign(owner,{email:restricted.email,sessionId:rid(12),assigned:false});
  assert.equal((await req(restricted,'player',{playerId})).status,403);
  assert.equal((await req(restricted,'report',{...update,version:2})).status,403);
});

test('saved parent wording follows the full evidence chain and never leaks with an inquiry correction',async t=>{
  const {owner,personal,coaches,players,req}=await setup(t),playerId=rid(2),sibling=rid(1);
  for(const messageId of [vid,obs])await req(owner,'link',{playerId,messageId,version:0});
  const video={...clipEntry(playerId),messageId:vid};
  const live={...clipEntry(playerId),requestId:commandId(2),messageId:obs,moment:'24th minute'};
  for(const item of [video,live])await req(owner,'observation',item);
  const plan=planEntry(playerId,[video.requestId,live.requestId]);
  await req(owner,'priority',plan);
  const privateDraft=reportDraft(playerId,[live.requestId],plan.requestId);
  const privateReport=(await req(owner,'report',privateDraft)).report;
  // The selected live observation is visible to this alias admin, but the training priority also uses a private clip.
  assert.deepEqual((await req(personal,'player',{playerId})).reports,[]);
  assert.equal((await req(personal,'report',privateDraft)).status,404);
  const visiblePlan={...plan,requestId:commandId(5),observationIds:[live.requestId]};
  await req(owner,'priority',visiblePlan);
  const visibleDraft={...privateDraft,id:commandId(11),priorityId:visiblePlan.requestId};
  await req(owner,'report',visibleDraft);
  const [readOnly]=(await req(personal,'player',{playerId})).reports;
  assert.equal(readOnly.id,visibleDraft.id);assert.equal(readOnly.canEdit,false);
  assert.equal((await req(personal,'report',{...visibleDraft,version:1,strengths:'Changed.'})).status,403);
  assert.equal((await req(owner,'move',{messageId:vid,fromPlayerId:playerId,playerId:sibling,version:1})).status,200);
  assert.deepEqual((await req(owner,'player',{playerId:sibling})).reports,[]);
  assert.deepEqual((await req(owner,'player',{playerId})).reports.map(r=>r.id),[visibleDraft.id]);
  assert.equal((await req(owner,'report',{...visibleDraft,id:privateReport.id,version:1})).status,404);
  coaches.removePlayerProfile(owner,playerId,players[1]);
  assert.equal((await req(owner,'player',{playerId})).status,404);
});
