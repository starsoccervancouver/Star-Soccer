// All records and fixtures in these tests are fictional in-memory data.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const rid = n => 'rec' + String(n).padStart(14, '0');
const origin = 'https://attendance.starsoccer.ca';
async function setup(t) {
  const [{openStore},{createCoachStore},{createCoachAuth},{createCoachHandler}] = await Promise.all([
    import('../private-attendance/sqlite-store.mjs'), import('../private-attendance/coach-store.mjs'),
    import('../private-attendance/coach-auth.mjs'), import('../private-attendance/coach-http.mjs')
  ]);
  const store = openStore(); t.after(() => store.close());
  const owner = 'owner@example.test', one = 'one@example.test', two = 'two@example.test';
  const coaches = createCoachStore({store,ownerEmail:owner});
  for (const address of [one,two]) coaches.saveUser(coaches.actor(owner),{email:address,name:address.split('@')[0],role:'coach'});
  coaches.assign(coaches.actor(owner),{email:one,sessionId:rid(10),assigned:true});
  const roster = {sessions:[{id:rid(10),players:[{playerId:rid(1),name:'Fictional Robin'}]}, {id:rid(11),players:[]}]};
  const registered = [{id:rid(2),name:'Fictional Ellis'}];
  const auth = createCoachAuth({store,coaches}), handler = createCoachHandler({coaches,auth,assets:{},cookieKey:'k'.repeat(43),
    overview:async () => roster, familyLedger:{registeredPlayers:async () => registered}});
  const sessions = Object.fromEntries([owner,one,two].map(email => [email,auth.createVerifiedSession(email)]));
  async function post(email,action,payload) {
    const session = sessions[email];
    const response = await handler(new Request(origin + '/workspace/api/assessments/' + action, {method:'POST',
      headers:{origin,'Content-Type':'application/json','X-CSRF-Token':session.csrf,cookie:'__Host-ss_staff='+session.token}, body:JSON.stringify(payload)}));
    return {status:response.status, data:await response.json()};
  }
  const create = (overrides = {}) => ({playerId:rid(1),lead:one,requestId:randomUUID(),expectedVersion:0,packet:{},...overrides});
  return {owner,one,two,post,create,coaches,store};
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
  assert.deepEqual(r.counts[0].followup,{success:0,total:0});
  const finish = update(r); finish.packet.intake.stage='Reviewed';
  assert.equal((await post(one,'save',finish)).data.error,'ASSESSMENT_REVIEW_INCOMPLETE');
  const wait = update(r); wait.packet.intake.stage='Waiting for information';
  assert.equal((await post(one,'save',wait)).data.error,'ASSESSMENT_WAITING');
  const wrongSession = update(r); wrongSession.packet.training = [{id:'T1',sessionId:rid(11)}];
  assert.equal((await post(one,'save',wrongSession)).data.error,'ASSESSMENT_SESSION');
  const revoke = update(r); revoke.packet.permissions.video = 'Declined';
  const revoked = await post(one,'save',revoke); assert.equal(revoked.status,200); assert.equal(revoked.data.approval,null);
});
