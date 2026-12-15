const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {mkdtempSync, rmSync} = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {academy, sessionInput, provision, api, ok} = require('./starter-fixture.cjs');

test('missing approval, invalid flags, inherited integrations and weak setup fail closed before first write', async t=>{
  const app = await academy('pine');
  t.after(app.close);
  const valid = {...app.env};
  for (const patch of [
    ...Object.keys(valid).filter(key=>!['PARENT_REGISTRATION_ENABLED','CONFIRMATION_DRAFTS'].includes(key)).map(key=>({[key]:undefined})),
    {CONFIRMATION_DRAFTS:'send'},
    {COACH_ORIGIN:'https://desk.lake.test'}, {COACH_ORIGIN:'https://pine.test'},
    {COACH_OWNER_EMAIL:'missing-domain'}, {COACH_OWNER_NAME:'   '}, {OWNER_APPROVED:'false'},
    {ATTENDANCE_MODE:'disabled'}, {LEDGER_DATA_PROVIDER:'airtable'}, {LIVE_EMAIL_SENDS:'true'},
    {LIVE_AIRTABLE_WRITES:'true'}, {GMAIL_TOKEN:'fake'}, {AIRTABLE_TOKEN:'fake'}, {OWNER_SETUP_UNTIL:'1'},
    {COOKIE_KEY:'a'.repeat(43)}, {CLUB_ID:'!'}
  ]) {
    Object.assign(app.env,valid,patch);
    assert.equal((await app.request('bootstrap')).status,503,Object.keys(patch)[0]);
    for (const k of Object.keys(patch)) if (!Object.hasOwn(valid,k)) delete app.env[k];
  }
  assert.equal(app.storage.changes(),0);
  Object.assign(app.env,valid);
  assert.equal((await app.fetch(new Request('https://other.test/workspace/api/bootstrap'))).status,404);
  assert.equal(app.storage.changes(),0);
  assert.equal((await app.request('bootstrap')).status,200);
  const saved = app.storage.changes();
  for (const patch of [{COACH_OWNER_EMAIL:'new@pine.test'},{CLUB_ID:'new-club'},{OWNER_SETUP_UNTIL:String(Date.now()+120000)}]) {
    Object.assign(app.env,valid,patch);
    app.restart();
    assert.equal((await app.request('bootstrap')).status,503);
    assert.equal(app.storage.changes(),saved);
  }
  Object.assign(app.env,valid);
  app.restart();
  assert.equal((await app.request('bootstrap')).status,200);
  assert.equal(app.storage.changes(),saved);
});

test('separate stores, sessions, capabilities, invitations and roster IDs cannot be interchanged', async t=>{
  const a = await provision(t,'pine'), b = await provision(t,'lake');
  assert.notEqual(a.env.COOKIE_KEY,b.env.COOKIE_KEY);
  assert.notEqual(a.env.OWNER_SETUP_HASH,b.env.OWNER_SETUP_HASH);
  const input = sessionInput();
  const create = (club,staff,fields=input) => api(club,staff,'sessions/create',fields);
  const one = await ok(create(a,a.owner));
  const two = await ok(create(b,b.owner));
  assert.notEqual(one.session.id,two.session.id);
  for (const [app,foreign,own,other] of [[a,b,one,two],[b,a,two,one]]) {
    const {owner,env} = app;
    const account = {name:'Fictional coach',email:'coach@'+new URL(app.origin).hostname,role:'coach'};
    assert.equal((await api(app,foreign.owner,'desk')).status,401);
    assert.equal((await create(app,foreign.owner)).status,403);
    assert.equal((await create(app,owner,{...input,sessionId:other.session.id})).status,400);
    assert.equal((await api(app,owner,'sessions/create',input,{origin:foreign.origin})).status,403);
    assert.equal((await api(app,owner,'sessions/create',input,{'X-CSRF-Token':'invalid'})).status,403);
    assert.equal((await api(app,owner,'users/save',{...account,role:'owner'})).status,400);
    await ok(api(app,owner,'users/save',account));
    const invitation = await ok(api(app,owner,'users/invite',{email:account.email}));
    assert.equal(new URL(invitation.url).origin,app.origin);
    await assert.rejects(foreign.auth.registrationOptions({token:new URL(invitation.url).hash.slice(8),browser:'b'.repeat(43)}),/INVITE_EXPIRED/);
    await assert.rejects(foreign.auth.registrationOptions({token:app.token,browser:'b'.repeat(43)}),/INVITE_EXPIRED/);
    const coach = app.auth.createVerifiedSession(account.email);
    assert.deepEqual((await ok(api(app,coach,'desk'))).sessions,[]);
    const assign = {email:account.email,assigned:true,sessionId:own.session.id};
    assert.equal((await api(app,owner,'assign',{...assign,sessionId:other.session.id})).status,403);
    assert.equal((await api(app,owner,'session',{sessionId:other.session.id})).status,403);
    assert.equal((await api(app,coach,'users')).status,403);
    assert.equal((await api(app,coach,'assign',assign)).status,403);
    assert.equal((await create(app,coach)).status,403);
    await ok(api(app,owner,'assign',assign));
    const assignedChanges = app.storage.changes();
    await ok(api(app,owner,'assign',assign));
    assert.equal(app.storage.changes(),assignedChanges);
    assert.equal((await api(app,coach,'assign',assign)).status,403);
    await ok(create(app,owner,{...input,date:'2030-07-10',requestId:randomUUID()}));
    app.restart();
    const desk = await ok(api(app,coach,'desk'));
    assert.deepEqual(desk.sessions.map(s=>s.id),[own.session.id]);
    assert(!JSON.stringify(desk).includes(env.COACH_OWNER_EMAIL));
    assert.equal((await ok(api(app,owner,'desk'))).sessions.length,2);
    for (const route of ['booking-payment','session-roster/add','v1/ledger/query','families','attendance','gmail-sync','auth/google/start']) {
      assert.equal((await api(app,owner,route,{id:other.session.id})).status,404);
    }
    for (const route of ['/respond','/coachdesk','/register','/workspace/api/bootstrap?email=fake','/internal/owner']) {
      assert.equal((await app.fetch(new Request(app.origin+route))).status,404);
    }
    assert.equal((await ok(app.request('bootstrap'))).profile,null);
    assert.equal(app.store.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%gmail%'").n,0);
    const beforeSchedule=app.storage.changes();
    await (await import('../private-attendance/cloudflare/starter-worker.mjs')).default.scheduled(
      {cron:'17 * * * *',scheduledTime:Date.now()},app.env,{});
    assert.equal(app.storage.changes(),beforeSchedule);
    await ok(api(app,owner,'users/save',{...account,active:false,expectedVersion:1}));
    assert.equal((await api(app,coach,'desk')).status,401);
  }
});

test('session and audit commit together, concurrent attempts and lost responses survive a file reopen', async t=>{
  const dir = mkdtempSync(path.join(os.tmpdir(),'dated-starter-'));
  const filename = path.join(dir,'local.sqlite');
  let reopened;
  t.after(()=>{
    reopened?.close();
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));
    assert(path.basename(dir).startsWith('dated-starter-'));
    rmSync(dir,{recursive:true,force:true});
  });
  const a = await provision(t,'pine',{filename});
  const input = sessionInput();
  const create = (app,fields=input)=>api(app,a.owner,'sessions/create',fields);
  a.storage.failOnce(/INSERT INTO ol_event/);
  assert.equal((await create(a)).status,503);
  assert.equal((await ok(api(a,a.owner,'desk'))).sessions.length,0);
  assert.equal(a.store.get('SELECT COUNT(*) AS n FROM ol_event').n,0);
  const before = a.storage.changes();
  const attempts = await Promise.all([ok(create(a)),ok(create(a)),ok(create(a,{...input,requestId:randomUUID()}))]);
  assert.equal(attempts.filter(r=>!r.replay).length,1);
  assert.equal(a.storage.changes()-before,2);
  assert.equal(a.store.get('SELECT COUNT(*) AS n FROM ol_event').n,1);
  const saved = a.storage.changes();
  assert.equal((await create(a,{...input,capacity:99})).status,409);
  assert.equal((await create(a,{...input,requestId:randomUUID(),capacity:99})).status,409);
  assert.equal(a.storage.changes(),saved);
  a.close();
  reopened = await academy('pine',{filename,env:{...a.env}});
  assert((await ok(create(reopened))).replay);
  assert.equal((await ok(api(reopened,a.owner,'desk'))).sessions.length,1);
  assert.equal(reopened.storage.changes(),0);
});
