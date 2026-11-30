// All records and fixtures in these tests are fictional in-memory data.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const rid = n => 'rec' + String(n).padStart(14, '0');
const origin = 'https://attendance.starsoccer.ca';
async function setup(t,{reportRecipient,parentReportEmail,findParentReportEmail}={}) {
  const [{openStore},{createCoachStore},{createCoachAuth},{createCoachHandler}] = await Promise.all([
    import('../private-attendance/sqlite-store.mjs'), import('../private-attendance/coach-store.mjs'),
    import('../private-attendance/coach-auth.mjs'), import('../private-attendance/coach-http.mjs')
  ]);
  const store = openStore(); t.after(() => store.close());
  const owner = 'owner@example.test', one = 'one@example.test', two = 'two@example.test';
  const coaches = createCoachStore({store,ownerEmail:owner});
  for (const address of [one,two]) coaches.saveUser(coaches.actor(owner),{email:address,name:address.split('@')[0],role:'coach'});
  coaches.assign(coaches.actor(owner),{email:one,sessionId:rid(10),assigned:true});
  const roster = {sessions:[{id:rid(10),players:[{playerId:rid(1),name:'Assessment test player'}]}, {id:rid(11),players:[]}]};
  const registered = [{id:rid(2),name:'Fictional Ellis'}];
  const overview = t.mock.fn(async () => roster);
  const auth = createCoachAuth({store,coaches}), handler = createCoachHandler({coaches,auth,assets:{},cookieKey:'k'.repeat(43),
    overview,parentReportEmail,findParentReportEmail,familyLedger:{registeredPlayers:async () => registered,reportRecipient}});
  const sessions = Object.fromEntries([owner,one,two].map(email => [email,auth.createVerifiedSession(email)]));
  async function request(email,path,payload) {
    const session = sessions[email];
    const response = await handler(new Request(origin + '/workspace/api/' + path, {method:'POST',
      headers:{origin,'Content-Type':'application/json','X-CSRF-Token':session.csrf,cookie:'__Host-ss_staff='+session.token}, body:JSON.stringify(payload)}));
    return {status:response.status, data:await response.json()};
  }
  const post=(email,action,payload)=>request(email,'assessments/'+action,payload);
  const create = (overrides = {}) => ({playerId:rid(1),lead:one,requestId:randomUUID(),expectedVersion:0,packet:{},...overrides});
  return {owner,one,two,post,request,create,coaches,store,roster,overview};
}
function update(record, changes = {}) {
  return {id:record.id,playerId:record.playerId,lead:record.lead,expectedVersion:record.version,packet:structuredClone(record.packet),...changes};
}
function baseline() {
  return {intake:{mode:'Combined',goal:'Keep a pass available',stage:'Coach review'},
    permissions:{live:'Confirmed',video:'Confirmed',sharing:'Confirmed',reference:'Simulated guardian confirmation',recipients:'Fictional guardian'},
    sources:[{id:'S1',mode:'Video',sample:'Baseline',url:'https://example.test/restricted'},{id:'S2',mode:'Live',sample:'Baseline'}],
    evidence:[{id:'E1',sourceId:'S1',secondSource:'S2',secondTime:'8 min',time:'00:08:14',action:'Receives across the body',outcome:'Can pass on touch two',priorityId:'P1',code:'Success'},
      {id:'E2',sourceId:'S1',time:'21:06',action:'Stops ball under foot',outcome:'Needs a second touch',priorityId:'P1',code:'Other outcome'},
      {id:'E3',sourceId:'S1',time:'22:01',limit:'Identity unclear',priorityId:'P1',code:'Excluded'}],
    priorities:[{id:'P1',title:'First touch',objective:'Leave an outlet',cue:'Leave the pass',success:'Can pass on touch two',
      opportunity:'Pressured reception with a visible outlet',evidenceIds:['E2']}],
    report:{strength:'Receives across the body',summary:'Practise opening a passing lane.',evidenceIds:['E1']}};
}
test('a saved assessment report uses reviewed game counts, scopes the source and rechecks permission before any mail action',async t=>{
  const playerId=rid(1), recipient='parent@example.test';
  let contactEmail=recipient;
  const lookup=t.mock.fn(async()=>null), createDraft=t.mock.fn(async()=>({draftId:'fictional-example'}));
  const {owner,one,two,request,post,create,coaches}=await setup(t,{findParentReportEmail:lookup,parentReportEmail:createDraft,
    reportRecipient:async()=>({recipient:contactEmail,playerName:'Assessment test player',familyId:rid(30)})});
  const p=baseline(); p.review={baselineReviewed:'Reviewed'};
  p.permissions.sharing='Pending'; p.permissions.recipients='';
  p.report.limits='PRIVATE review narrative'; p.review.reason='PRIVATE practice note'; p.priorities[0].hypothesis='PRIVATE hypothesis';
  p.training=[{id:'T1',priorityId:'P1',practiceSuccess:0,practiceTotal:8,delivered:'PRIVATE practice note'}];
  p.sources[0].date='2026-11-27'; p.sources[1].date='2026-11-27';
  const created=await post(one,'save',create({packet:p,approve:true})); assert.equal(created.status,200);
  const c=created.data; const get=async actor=>(await request(actor,'match-analysis/player',{playerId})).data;
  const s=(await get(one)).assessmentReportSources[0]; assert.equal(s.date,'2026-11-27');
  assert.match(s.trainingFocus,/Practice · 0\/8/); assert.match(s.progress,/1\/2/); assert.match(s.progress,/Follow-up match · awaiting fixture/);
  assert.doesNotMatch(s.progress,/0\/8/); assert.doesNotMatch(JSON.stringify(s),/PRIVATE|restricted|Fictional guardian/);
  assert.equal((await get(one)).priorities.length,0);
  coaches.assign(coaches.actor(owner),{email:two,sessionId:rid(10),assigned:true});
  assert.equal((await get(two)).assessmentReportSources,undefined);
  const save=(actor,data)=>request(actor,'match-analysis/report',data);
  const input={playerId,assessmentId:c.id,priorityId:'P1',assessmentVersion:c.version,id:randomUUID(),version:0};
  assert.equal((await save(two,input)).status,404);
  assert.equal((await save(owner,{...input,playerId:rid(2)})).status,404);
  assert.equal((await save(owner,{...input,progress:'unverified score'})).status,400);
  assert.equal((await save(owner,{...input,assessmentVersion:9})).status,409);
  const report=(await save(owner,input)).data.report;
  assert.equal(report.progress,s.progress); assert.equal(report.canDraftEmail,false); assert.equal(report.staleAssessment,false);
  assert.equal((await save(owner,input)).data.report.version,1);
  const mail={playerId,reportId:report.id,version:1};
  for(const op of ['report-email-draft-status','report-email-draft']){
    assert.equal((await request(owner,'match-analysis/'+op,mail)).data.error,'REPORT_SHARING_UNCONFIRMED');
  }
  const next=update(c); next.packet.permissions.sharing='Confirmed'; next.packet.permissions.recipients='First Parent <PARENT@example.test>';
  next.packet.training[0].practiceSuccess=3;
  const revised=(await post(one,'save',next)).data; assert.ok(revised.approval);
  const snapshot=(await get(owner)).reports[0]; assert.equal(snapshot.staleAssessment,true); assert.equal(snapshot.canDraftEmail,false);
  assert.equal(snapshot.trainingFocus,s.trainingFocus); assert.equal((await request(owner,'match-analysis/report-email-draft',mail)).data.error,'PARENT_REPORT_CHANGED');
  const refreshed=(await save(owner,{...input,assessmentVersion:revised.version,version:1})).data.report;
  assert.equal(refreshed.version,2); assert.match(refreshed.trainingFocus,/3\/8/);
  contactEmail='other@example.test';
  for(const op of ['report-email-draft-status','report-email-draft']){
    assert.equal((await request(owner,'match-analysis/'+op,{...mail,version:2})).data.error,'REPORT_SHARING_UNCONFIRMED');
  }
  assert.equal(lookup.mock.callCount(),0); assert.equal(createDraft.mock.callCount(),0);
  contactEmail=recipient;
  assert.equal((await request(owner,'match-analysis/report-email-draft-status',{...mail,version:2})).status,200);
  assert.equal((await request(owner,'match-analysis/report-email-draft',{...mail,version:2})).status,200);
  const sentToMock=createDraft.mock.calls[0].arguments[0]; assert.equal(sentToMock.report.progress,s.progress); assert.equal(sentToMock.report.checkId,true);
  assert.doesNotMatch(JSON.stringify(sentToMock),/PRIVATE|restricted/);
  const revoke=update(revised); revoke.packet.permissions.recipients='Fictional guardian'; await post(one,'save',revoke);
  assert.equal((await request(owner,'match-analysis/report-email-draft-status',{...mail,version:2})).status,409);
  const unapproved=await post(one,'get',{id:revised.id});
  const changed=update(unapproved.data); changed.packet.report.strength='Different strength'; await post(one,'save',changed);
  assert.equal((await get(owner)).assessmentReportSources,undefined); assert.deepEqual((await get(owner)).reports,[]);
});

test('private projection withholds unresolved game scores and keeps training counts per priority',async()=>{
  const {assessmentParentSources}=await import('../private-attendance/assessment-parent-report.mjs');
  const {validatePacket}=await import('../private-attendance/assessment-packet.mjs');
  const p=baseline(); p.sources[0].date='2026-11-27'; p.sources[1].date='2026-11-28';
  p.sources.push({id:'S3',sample:'Follow-up',mode:'Live',date:'2026-11-29',reviewState:'Reviewed'});
  p.review={baselineReviewed:'Reviewed'}; p.priorities.push({...p.priorities[0],id:'P2',title:'Another priority'});
  p.training=[{id:'T1',priorityId:'P1',practiceSuccess:6,practiceTotal:8},{id:'T2',priorityId:'P2',practiceSuccess:4,practiceTotal:4}];
  p.evidence.push({id:'E4',sourceId:'S3',priorityId:'P1',time:'18:12',action:'Receives under pressure',code:'Uncoded'});
  const sources=()=>assessmentParentSources({id:randomUUID(),version:4,packet:JSON.stringify(validatePacket(p,()=>assert.fail('invalid fixture')))});
  const [a,b]=sources();
  assert.equal(a.date,''); assert.match(a.progress,/Baseline match · fixture dates need checking/); assert.match(a.progress,/some observations still need scoring/);
  assert.match(b.progress,/no eligible opportunities observed/); assert.match(a.trainingFocus,/6\/8/); assert.doesNotMatch(b.trainingFocus,/6\/8/);
  p.sources[1].date=p.sources[0].date; p.sources[2].reviewState='Pending'; assert.match(sources()[0].progress,/awaiting review/);
  p.report.strength='Link to internal.example.test'; p.priorities[0].cue='Staff-only example'; p.priorities[0].opportunity='Contact parent@example.test';
  const safe=sources()[0]; assert.doesNotMatch(JSON.stringify(safe),/internal.example.test|Staff-only|parent@example.test/);
});
test('one assessment follows the player from combined evidence through practice and a comparable match', async t => {
  const {owner,one,post,create,store} = await setup(t);
  const initial = await post(one,'save',create({packet:baseline(),approve:true}));
  assert.equal(initial.status,200,JSON.stringify(initial.data));
  const first = initial.data;
  assert.equal(first.approval.email,one); assert.equal(first.packet.evidence[0].time,'00:08:14');
  const payload = update(first), p = payload.packet;
  p.sources.push({id:'S3',mode:'Live',sample:'Follow-up'});
  p.evidence.push({id:'E4',sourceId:'S3',time:'14:22',action:'Plays away from pressure',outcome:'Retains outlet',priorityId:'P1',code:'Success'});
  p.training.push({id:'T1',sessionId:rid(10),priorityId:'P1',minutes:45,delivered:'Played 2v2 to gates',practiceSuccess:5,practiceTotal:8});
  p.review = {baselineReviewed:'Reviewed',followupReviewed:'Reviewed',context:'Two comparable windows, small sample',decision:'Continue',reason:'Collect another match'};
  p.intake.stage = 'Reviewed';
  const done = await post(one,'save',payload); assert.equal(done.status,200,JSON.stringify(done.data));
  assert.deepEqual(done.data.counts,[{id:'P1',title:'First touch',baseline:{success:1,total:2},followup:{success:1,total:1}}]);
  assert.equal(done.data.approval.version,1);
  assert.deepEqual(done.data.history.map(x => x.stage),['Reviewed','Coach review']);
  assert.equal((await post(owner,'get',{id:first.id})).data.version,2);
  const edited = update(done.data); edited.packet.report.summary = 'Updated recommendation.';
  const reopened = await post(one,'save',edited); assert.equal(reopened.data.approval,null); assert.equal(reopened.data.packet.intake.stage,'Coach review');
  assert.equal(store.get('SELECT count(*) AS n FROM coach_notes').n,0);
  assert.equal(store.get('SELECT count(*) AS n FROM coach_attendance_commands').n,0);
});
test('assigned cases work outside scheduled training and other staff cannot read them by record ID', async t => {
  const {owner,one,two,post,create,coaches} = await setup(t);
  assert.equal((await post(two,'save',create({playerId:rid(2),lead:two}))).status,404);
  assert.equal((await post(one,'save',create({lead:two}))).status,403);
  const initial = await post(owner,'save',create({playerId:rid(2)})); assert.equal(initial.status,200);
  const record = initial.data; assert.equal(record.playerName,'Fictional Ellis');
  assert.deepEqual((await post(two,'list',{})).data.cases,[]);
  assert.equal((await post(two,'get',{id:record.id})).status,404);
  assert.equal((await post(two,'save',update(record,{lead:two}))).status,404);
  assert.equal((await post(one,'get',{id:record.id})).status,200);
  assert.equal((await post(owner,'save',update(record,{approve:true,packet:baseline()}))).status,403);
  const moved = await post(owner,'save',update(record,{lead:two})); assert.equal(moved.status,200);
  assert.equal((await post(one,'get',{id:record.id})).status,404);
  assert.equal((await post(two,'get',{id:record.id})).status,200);
  coaches.removePlayerProfile(coaches.actor(owner),record.playerId,{name:'Fictional Ellis'});
  assert.deepEqual((await post(two,'list',{})).data.cases,[]);
  assert.equal((await post(owner,'get',{id:record.id})).status,404);
});
test('creates and edits retry exactly once and concurrent edits preserve the accepted packet', async t => {
  const {one,post,create} = await setup(t);
  const first = create(), replies = await Promise.all([post(one,'save',first),post(one,'save',first)]);
  assert.equal(replies[0].status,200); assert.equal(replies[1].data.id,replies[0].data.id);
  const record = replies[0].data, edit = update(record);
  edit.packet.intake.next = 'Record the first fixture';
  assert.equal((await post(one,'save',edit)).data.version,2);
  assert.equal((await post(one,'save',edit)).data.history.length,2);
  const stale = update(record); stale.packet.intake.next = 'Another edit';
  assert.equal((await post(one,'save',stale)).status,409);
  assert.equal((await post(one,'save',first)).data.version,2);
  assert.equal((await post(one,'list',{})).data.cases.length,1);
});
test('permission, evidence, sample and training checks support incomplete cases', async t => {
  const {one,post,create} = await setup(t);
  const p = baseline(); p.permissions.video = 'Pending';
  assert.equal((await post(one,'save',create({packet:p}))).data.error,'ASSESSMENT_PERMISSION');
  p.permissions.video = 'Confirmed'; p.report.evidenceIds = ['E3'];
  assert.equal((await post(one,'save',create({packet:p,approve:true}))).data.error,'ASSESSMENT_REPORT_INCOMPLETE');
  p.report.evidenceIds = ['E1']; p.review = {baselineReviewed:'Reviewed',followupReviewed:'Reviewed'};
  const r = (await post(one,'save',create({packet:p,approve:true}))).data;
  assert.equal(r.counts[0].followup,null,'no follow-up fixture has taken place');
  const finish = update(r); finish.packet.intake.stage='Reviewed';
  assert.equal((await post(one,'save',finish)).data.error,'ASSESSMENT_REVIEW_INCOMPLETE');
  const wait = update(r); wait.packet.intake.stage='Waiting for information';
  assert.equal((await post(one,'save',wait)).data.error,'ASSESSMENT_WAITING');
  const wrongSession = update(r); wrongSession.packet.training = [{id:'T1',sessionId:rid(11)}];
  assert.equal((await post(one,'save',wrongSession)).data.error,'ASSESSMENT_SESSION');
  const revoke = update(r); revoke.packet.permissions.video = 'Declined';
  const revoked = await post(one,'save',revoke); assert.equal(revoked.status,200); assert.equal(revoked.data.approval,null);
});

test('a profile observation can support a case without copying its text or expanding profile access', async t => {
  const {one,owner,two,request,post,create,coaches,store}=await setup(t);
  const observed=await request(one,'match-analysis/observation',{playerId:rid(1),requestId:randomUUID(),kind:'observation',
    matchDate:'2026-12-06',matchLabel:'Game one',moment:'08:14',observed:'Fictional original observation only in the log.'});
  assert.equal(observed.status,200);
  const logId=observed.data.observation.id,p=baseline();
  p.evidence[1]={id:'E2',logId,sourceId:'S2',outcome:'Can pass immediately',priorityId:'P1',code:'Success'};
  const result=await post(one,'save',create({packet:p,approve:true}));
  assert.equal(result.status,200,JSON.stringify(result.data));
  assert.equal(result.data.linkedObservations[logId].moment,'08:14');
  assert.equal(result.data.approval.email,one);
  const saved=store.get('SELECT packet FROM coach_assessments WHERE id=?',result.data.id).packet;
  assert.ok(!saved.includes(observed.data.observation.observed));
  assert.equal(JSON.parse(saved).evidence[1].logId,logId);
  const profile=await request(one,'match-analysis/player',{playerId:rid(1)});
  assert.equal(profile.data.observations.filter(o=>o.id===logId).length,1);
  assert.ok(profile.data.assessmentMoments.some(e=>e.evidenceId==='E1'));
  assert.ok(!profile.data.assessmentMoments.some(e=>e.evidenceId==='E2'));
  const duplicate=update(result.data); duplicate.packet.evidence.push({...duplicate.packet.evidence[1],id:'E4'});
  assert.equal((await post(one,'save',duplicate)).data.error,'INVALID_ASSESSMENT');
  const different=update(result.data);different.packet.evidence[1].sourceId='S1';
  assert.equal((await post(one,'save',different)).data.error,'ASSESSMENT_OBSERVATION');
  // This observation is linked to S2; S1 is another view of the same fixture.
  const wrongDate=update(result.data);wrongDate.packet.sources[0].date='2026-12-13';
  assert.equal((await post(one,'save',wrongDate)).data.error,'ASSESSMENT_FIXTURE_DATE');
  const noConsent=structuredClone(p);noConsent.permissions.live='Pending';
  assert.equal((await post(one,'save',create({packet:noConsent}))).data.error,'ASSESSMENT_PERMISSION');
  const moved=await post(owner,'save',update(result.data,{lead:two}));assert.equal(moved.status,200);
  coaches.assign(coaches.actor(owner),{email:two,sessionId:rid(10),assigned:true});
  const other=await post(two,'get',{id:result.data.id});
  assert.deepEqual(other.data.linkedObservations,{});
  assert.equal((await post(two,'save',update(other.data,{approve:true}))).data.error,'ASSESSMENT_REPORT_INCOMPLETE');
  const differentPlayer=await post(owner,'save',create({playerId:rid(2),lead:owner,packet:p}));
  assert.equal(differentPlayer.data.error,'ASSESSMENT_OBSERVATION');
});

test('a booking source outage preserves the case and withholds roster-dependent evidence and new handoffs',async t=>{
  const {one,two,post,request,create,overview}=await setup(t);
  const observed=await request(one,'match-analysis/observation',{playerId:rid(1),kind:'observation',requestId:randomUUID(),
    matchDate:'2026-12-06',matchLabel:'Training match',moment:'12 min',observed:'Fictional private observation'});
  const packet=baseline(),logId=observed.data.observation.id;
  packet.evidence[1]={id:'E2',sourceId:'S2',logId,priorityId:'P1',code:'Success',outcome:'Pass completed'};
  const first=(await post(one,'save',create({packet}))).data;
  overview.mock.mockImplementation(async()=>{throw Error('Fixture roster temporarily unavailable');});
  const saved=await post(one,'get',{id:first.id});
  assert.equal(saved.status,200);
  assert.equal(saved.data.packet.intake.goal,packet.intake.goal);
  assert.equal(saved.data.bookedSessionsUnavailable,true);
  assert.equal(saved.data.bookedSessions,undefined);
  assert.deepEqual(saved.data.linkedObservations,{});
  assert.equal((await post(two,'get',{id:first.id})).status,404);
  const handoff=update(saved.data);
  handoff.packet.training=[{id:'T1',priorityId:'P1',sessionId:rid(10)}];
  assert.ok((await post(one,'save',handoff)).status>=500);
  overview.mock.restore();
  const recovered=(await post(one,'get',{id:first.id})).data;
  assert.equal(recovered.bookedSessionsUnavailable,undefined);
  assert.ok(recovered.bookedSessions.some(s=>s.id===rid(10)));
  assert.equal(recovered.linkedObservations[logId].moment,'12 min');
  assert.equal(recovered.packet.training.length,0);
});

test('case coach can hand off to a separately staffed booking without opening its roster or plan', async t => {
  const {one,owner,two,request,post,create,coaches,roster}=await setup(t);
  const sessionId=rid(12), booking={id:sessionId,label:'Skill practice',date:'2026-12-08',time:'15:30',location:'Test field'};
  const player={playerId:rid(1),name:'Assessment test player'};
  roster.sessions.push({...booking,players:[player,{playerId:rid(3),name:'Second roster player'}],issues:['Unrelated staff note']},
    {id:rid(13),status:'Cancelled',players:[player]},
    {id:rid(14),players:[{...player,status:'Unavailable',response:'no'}]});
  coaches.assign(coaches.actor(owner),{email:two,sessionId,assigned:true});
  const p=baseline();p.training=[{id:'T1',priorityId:'P1',sessionId}];
  const draft=await post(one,'save',create({packet:p}));assert.equal(draft.status,200);
  const picked=(await post(one,'get',{id:draft.data.id})).data.bookedSessions;
  assert.deepEqual(picked.map(s=>s.id),[rid(10),sessionId]);
  assert.deepEqual(picked[1],booking);
  assert.equal((await request(one,'session',{sessionId})).status,403);
  assert.equal((await request(two,'session',{sessionId})).data.assessmentCues,undefined);
  const approved=(await post(one,'save',update(draft.data,{approve:true}))).data;
  const input={sessionId,caseId:approved.id,trainingId:'T1',expectedVersion:approved.version,practiceSuccess:5,practiceTotal:8,delivered:'Fictional directional game'};
  assert.equal((await post(one,'practice',input)).status,403);
  const detail=(await request(two,'session',{sessionId})).data;
  assert.equal(detail.assessmentCues[0].cue,'Leave the pass');
  assert.ok(!JSON.stringify(detail).includes('Simulated guardian confirmation'));
  assert.equal((await post(two,'get',{id:approved.id})).status,404);
  const reply=await post(two,'practice',input);assert.equal(reply.status,200);
  assert.equal(reply.data.cues[0].practiceSuccess,5);
  assert.equal((await post(two,'practice',input)).data.cues[0].version,approved.version+1);
  assert.equal((await post(two,'practice',{...input,practiceSuccess:6})).data.error,'ASSESSMENT_CHANGED');
  assert.equal((await post(two,'practice',{...input,practiceSuccess:9})).data.error,'ASSESSMENT_PRACTICE');
  const record=(await post(one,'get',{id:approved.id})).data;
  assert.equal(record.packet.training[0].delivered,input.delivered);
  assert.equal(record.approval.version,approved.version);assert.equal(record.packet.evidence.length,3);
  const lastCue=reply.data.cues[0];
  const edit=update(record);edit.packet.intake.next='Prepare the next training session';
  assert.equal((await post(one,'save',edit)).status,200);
  const practice={...input,expectedVersion:lastCue.version,practiceRevision:lastCue.practiceRevision,practiceSuccess:6};
  const independent=await post(two,'practice',practice);assert.equal(independent.status,200);
  assert.equal(independent.data.cues[0].practiceSuccess,6);
  assert.equal((await post(two,'practice',{...practice,practiceSuccess:7})).data.error,'ASSESSMENT_CHANGED');
  roster.sessions.find(s=>s.id===sessionId).players=[];
  assert.deepEqual((await request(two,'session',{sessionId})).data.assessmentCues,[]);
  assert.equal((await post(two,'practice',input)).status,404);
  const staleBooking=update((await post(one,'get',{id:approved.id})).data);
  staleBooking.packet.training.push({id:'T2',priorityId:'P1',sessionId});
  assert.equal((await post(one,'save',staleBooking)).data.error,'ASSESSMENT_SESSION');
  for (const unavailable of [rid(11),rid(13),rid(14)]) {
    staleBooking.packet.training[1].sessionId=unavailable;
    assert.equal((await post(one,'save',staleBooking)).data.error,'ASSESSMENT_SESSION');
  }
});

test('fixture results separate two follow-ups, combined sources, uncoded moments and excluded views', async () => {
  const {fixtureCounts}=await import('../private-attendance/assessment-packet.mjs');
  const sources=[['S1','Baseline','Game A','2026-12-01'],['S2','Follow-up','Game B','2026-12-06'],
    ['S3','Follow-up','Game B camera 2','2026-12-06'],['S4','Follow-up','Game B','2026-12-13']]
    .map(([id,sample,fixture,date])=>({id,sample,fixture,date,role:'Midfield',coverage:'30 minutes'}));
  const events=(sourceId,won,total)=>Array.from({length:total},(_,i)=>({sourceId,priorityId:'P1',code:i<won?'Success':'Other outcome'}));
  const evidence=[...events('S1',2,6),...events('S2',4,6),...events('S4',1,4)];
  evidence[6].secondSource='S3';
  evidence.push({sourceId:'S2',code:'Uncoded'},{sourceId:'S4',priorityId:'P1',code:'Excluded'});
  const list=fixtureCounts({sources,evidence,priorities:[{id:'P1',title:'First touch'}],review:{baselineReviewed:'Reviewed',followupReviewed:'Reviewed'}});
  assert.deepEqual(list.map(f=>[f.date,f.priorities[0].success,f.priorities[0].total]),[['2026-12-01',2,6],['2026-12-06',4,6],['2026-12-13',1,4]]);
  assert.equal(list[1].unassigned,1);assert.equal(list[2].priorities[0].excluded,1);
  const repeat=structuredClone(sources);repeat[3].date=repeat[1].date;
  const gameDay={sources:repeat,evidence,priorities:[],review:{}};
  assert.equal(fixtureCounts(gameDay).length,3,'two matches on the same date against the same opponent remain distinct');
  repeat[3].sameFixture='S2';assert.equal(fixtureCounts(gameDay).length,2,'a coach can explicitly link another view of the same fixture');
});


test('each fixture owns its review and older sample reviews survive another match being added', async t => {
  const {one,post,create} = await setup(t);
  const p=baseline();p.review={baselineReviewed:'Reviewed',followupReviewed:'Reviewed'};
  p.sources.push({id:'S3',sample:'Follow-up',mode:'Live',date:'2026-12-06'});
  const first=(await post(one,'save',create({packet:p,approve:true}))).data;
  assert.deepEqual(first.counts[0].followup,{success:0,total:0});
  const next=update(first);
  next.packet.sources.push({id:'S4',sample:'Follow-up',mode:'Live',date:'2026-12-13'});
  const second=(await post(one,'save',next)).data;
  assert.equal(second.counts[0].followup,null);
  assert.deepEqual(second.fixtures.map(f=>[f.sourceIds,f.reviewed]),[[['S1','S2'],true],[['S3'],true],[['S4'],false]]);
  const review=update(second);review.packet.sources.at(-1).reviewState='Reviewed';
  review.packet.priorities[0].metLabel='Outlet open';review.packet.intake.stage='Reviewed';
  review.packet.training=[{id:'T1',priorityId:'P1',delivered:'Opposed receiving'}];
  Object.assign(review.packet.review,{context:'No eligible receptions in the later matches',reason:'Observe the same role next week',decision:'Progress'});
  assert.equal((await post(one,'save',review)).data.error,'ASSESSMENT_REVIEW_INCOMPLETE');
  review.packet.review.decision='Continue';
  assert.equal((await post(one,'save',review)).data.error,'ASSESSMENT_REVIEW_INCOMPLETE');
  review.packet.review.nextMatch='Sunday match, assigned coach';
  const done=await post(one,'save',review);assert.equal(done.status,200);
  assert.equal(done.data.approval.version,first.approval.version);
  assert.deepEqual(done.data.counts[0].followup,{success:0,total:0});
});

test('alternate views respect fixture dates and collection permissions, and cancelled bookings keep their history',async t=>{
  const {one,post,create,roster}=await setup(t);
  const p=baseline();p.sources[0].date='2026-12-01'; p.sources[1].date='2026-12-02';
  assert.equal((await post(one,'save',create({packet:p}))).data.error,'ASSESSMENT_FIXTURE_DATE');
  p.sources[1].date='2026-12-01';
  p.training=[{id:'T1',sessionId:rid(10),priorityId:'P1'}];
  const first=(await post(one,'save',create({packet:p}))).data;
  roster.sessions[0].status='Cancelled';
  const oldBooking=update(first);oldBooking.packet.intake.next='Book the next available session';
  const saved=await post(one,'save',oldBooking);assert.equal(saved.status,200);
  const newBooking=update(saved.data);newBooking.packet.training.push({id:'T2',sessionId:rid(10)});
  assert.equal((await post(one,'save',newBooking)).data.error,'ASSESSMENT_SESSION');
  const changeType=update(saved.data);changeType.packet.permissions.live='Declined';
  changeType.packet.sources[0].mode='Live';changeType.packet.sources[0].url='';
  assert.equal((await post(one,'save',changeType)).data.error,'ASSESSMENT_PERMISSION');
  const duplicate=update(saved.data),captureId=randomUUID();
  duplicate.packet.evidence[0].captureId=captureId;duplicate.packet.evidence[1].captureId=captureId;
  assert.equal((await post(one,'save',duplicate)).data.error,'INVALID_ASSESSMENT');
});

test('match capture appends one authorized mark, replays safely and stays independent of bookings',async t=>{
  const {owner,one,two,post,create,overview}=await setup(t);
  const packet=baseline();
  packet.sources.push({id:'S3',mode:'Live',sample:'Follow-up',fixture:'Fictional second match'});
  const created=await post(one,'save',create({packet,approve:true}));
  assert.equal(created.status,200);
  const record=created.data,reads=overview.mock.callCount();
  const caseView=await post(one,'get',{id:record.id,view:'capture'});
  assert.equal(caseView.status,200);
  assert.equal(caseView.data.captureView,true);
  assert.deepEqual(caseView.data.history,[]);
  assert.equal(caseView.data.bookedSessions,undefined);
  assert.ok((await post(one,'list',{})).data.cases[0].canCapture);
  const moment={captureId:randomUUID(),sourceId:'S3',priorityId:'P1',time:'45+2',code:'Success',action:'Finds the outlet'};
  const capture={id:record.id,expectedVersion:record.version,moment};
  assert.equal((await post(two,'capture',capture)).status,404);
  assert.equal((await post(two,'get',{id:record.id,view:'capture'})).status,404);
  const saved=await post(one,'capture',capture);
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.equal(saved.data.moment.id,'E4');
  assert.equal(saved.data.approval.version,record.approval.version);
  assert.equal(saved.data.entry.version,record.version+1);
  assert.equal(saved.data.counts[0].followup,null,'comparison waits for fixture review');
  const tally=saved.data.fixtures.find(f=>f.sourceIds.includes('S3')).priorities[0];
  assert.equal(tally.success,1);assert.equal(tally.total,1);
  assert.equal(saved.data.packet,undefined);
  assert.equal(saved.data.history,undefined);
  assert.deepEqual((await post(one,'capture',capture)).data,{id:record.id,refresh:true});
  assert.equal((await post(one,'capture',{...capture,moment:{...moment,time:'46'}})).status,409);
  const newMark={...moment,captureId:randomUUID()};
  assert.equal((await post(one,'capture',{...capture,moment:newMark})).status,409);
  const latest={...capture,expectedVersion:saved.data.version};
  for(const invalid of [{sourceId:'S1',time:'12:65'},{sourceId:'S9'},{logId:randomUUID()},{code:'Unknown'},{priorityId:'P99'}]) {
    assert.equal((await post(one,'capture',{...latest,moment:{...newMark,...invalid}})).status,400);
  }
  assert.equal(overview.mock.callCount(),reads);
  const full=(await post(owner,'get',{id:record.id})).data;
  assert.equal(full.packet.evidence.length,4);
  assert.equal(full.history.length,2);
  assert.ok(overview.mock.callCount()>reads);
  const revoked=update(full);
  revoked.packet.permissions.live='Declined';
  const noLive=await post(one,'save',revoked);
  assert.equal(noLive.status,200);
  assert.equal((await post(one,'capture',{...latest,expectedVersion:noLive.data.version,moment:newMark})).data.error,'ASSESSMENT_PERMISSION');
  const onlyLive=(await post(one,'save',create({packet:{intake:{mode:'Live'},sources:[{id:'S1',mode:'Live',sample:'Baseline'}]}}))).data;
  assert.equal(!!(await post(one,'list',{})).data.cases.find(c=>c.id===onlyLive.id).canCapture,false);
});
