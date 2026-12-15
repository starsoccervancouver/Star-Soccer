// Local only. Install the optional Miniflare 5 probe dependency and build first.
// --webauthn also needs Playwright with Chromium. --built uses a .test fixture
// export's actual club-config.json instead of substituting Pine in memory.
// The probe is bundled in memory. No routes, test identities or counters enter the app.
const assert = require('node:assert/strict');
const {randomUUID,randomBytes,createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {gzipSync} = require('node:zlib');
const {build} = require('esbuild');
const {Miniflare, convertV4MiniflareOptions} = require('miniflare');
const {brand, settings, sessionInput, secret} = require('./starter-fixture.cjs');

const root = path.resolve(__dirname, '..');
const entry = './private-attendance/cloudflare/starter-worker.mjs';
const built = process.argv.includes('--built');
const club = built ? require('../private-attendance/club-config.json') : brand('pine');
const host = new URL(club.siteUrl).hostname;
assert.match(host, /^[a-z][a-z0-9-]{1,35}\.test$/, 'Use a fictional .test export');
const token = secret();
const env = settings(host.split('.')[0], token);
env.ACADEMY_BACKUP_KEY=secret();
const webauthn = process.argv.includes('--webauthn');
const email = 'coach@' + host;
const draftInput = () => ({
  requestId:randomUUID(), expectedVersion:0, terms:{
    title:'Summer skills', description:'Fictional skills camp', venue:'West Field', timeZone:club.timeZone,
    dates:['2030-08-01','2030-08-02'], startTime:'09:30', endTime:'11:00',
    minAge:8, maxAge:11, priceCents:9000, capacity:12
  }
});
const family = (player,guardian,mailbox) => ({
  player:player+' Lane', guardian:guardian+' Lane', email:mailbox+'@'+host,
  birthDate:'2020-02-01', consent:'yes'
});
function checkDraft(draft, fields, terms) {
  assert.equal(draft.to, fields.email);
  assert.equal(draft.club.name, club.name);
  assert.equal(draft.club.siteUrl, club.siteUrl);
  assert.equal(draft.club.accent, club.accent);
  assert(draft.subject.includes(club.name) && draft.subject.includes(terms.title));
  assert.equal(draft.paymentStatus, 'No payment recorded');
  const dates = terms.dates.map(day=>new Intl.DateTimeFormat('en-US', {
    weekday:'long', month:'long', day:'numeric', year:'numeric', timeZone:'UTC'
  }).format(new Date(day+'T12:00:00Z')));
  const time=value=>new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',hour:'numeric',minute:'2-digit',hour12:true})
    .format(new Date('2030-01-01T'+value+':00Z')).toLowerCase().replace(/\s/g,' ').replace(/^0/,'');
  for (const value of [fields.guardian,fields.player,terms.title,terms.venue,terms.timeZone,
    time(terms.startTime),time(terms.endTime),...dates,club.name,club.siteUrl,draft.paymentStatus,'C$'+(terms.priceCents/100).toFixed(2)]) {
    assert(draft.text.includes(value), 'Draft is missing a verified booking detail');
  }
  assert.equal(draft.text.split('C$').length,2,'One price for the complete camp');
  for (const value of [fields.birthDate,env.COACH_OWNER_EMAIL,env.COOKIE_KEY,token,'/workspace','/register/']) {
    assert(!JSON.stringify(draft).includes(value),'Private data in draft');
  }
}
const ticketField = /<input type="hidden" name="ticket" value="([^"]*)">/;
function ticketFrom(html) {
  const ticket = ticketField.exec(html)?.[1];
  assert.ok(ticket, 'Missing registration ticket');
  return ticket;
}
const withoutTicket = html => html.replace(ticketField, '<input type="hidden" name="ticket" value="">');
const registrationRequest = (ticket, fields, interrupt = false) => ({
  method:'POST',
  headers:{
    origin:env.COACH_ORIGIN, 'Content-Type':'application/x-www-form-urlencoded',
    ...(interrupt ? {'x-probe-interrupt':interrupt==='draft'?'draft':'audit'} : {})
  },
  body:new URLSearchParams({ticket,...fields}).toString()
});
const probe = `
import worker, {AttendanceCoordinator} from '${entry}';
import {durableSqliteStore} from './private-attendance/cloudflare/storage.mjs';
import {digest,canonical} from './private-attendance/native-ledger-schema.mjs';
import {createCoachAuth} from './private-attendance/coach-auth.mjs';
import {createCoachStore} from './private-attendance/coach-store.mjs';
import {createBackup} from './private-attendance/native-backup.mjs';
const club = ${JSON.stringify(club)};
export default {
  async scheduled(controller, env, ctx) {
    if (env.OFFSITE_BACKUPS==='hourly') return worker.scheduled(controller,env,ctx);
    // The exported default has no trigger. Even if an event arrives before
    // activation or during maintenance, it must not touch a binding.
    let accessed=false;
    const forbidden=new Proxy({}, {get(){accessed=true;throw Error('Inactive timer used storage');}});
    await worker.scheduled(controller,{...env,ATTENDANCE_COORDINATOR:forbidden,ACADEMY_BACKUPS:forbidden},ctx);
    if(accessed) throw Error('Inactive timer used storage');
  },
  fetch(req, env) {
    if (new URL(req.url).pathname.startsWith('/__probe/')) {
      const ns = env.ATTENDANCE_COORDINATOR;
      return ns.get(ns.idFromName('academy-v1')).fetch(req);
    }
    return worker.fetch(req, env);
  }
};

export class Counter {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.read = this.written = 0;
    const storage = {
      transactionSync: fn => ctx.storage.transactionSync(fn),
      sql: {exec: (query, ...args) => {
        if (this.interrupt==='draft' && /UPDATE camp_confirmation_jobs SET/i.test(query)) {
          this.interrupt = false;
          throw Error('Lost draft acknowledgement');
        }
        if (this.interrupt && this.interrupt!=='draft' && /INSERT INTO ol_event/i.test(query)) {
          this.interrupt = false;
          throw Error('Interrupted before audit');
        }
        const cursor = ctx.storage.sql.exec(query, ...args);
        const rows = cursor.toArray(); // Read counters only after the cursor is exhausted.
        this.read += cursor.rowsRead;
        this.written += cursor.rowsWritten;
        return {toArray: () => rows, rowsWritten: cursor.rowsWritten};
      }}
    };
    // Forward every archive operation to the actual local R2 binding. Exclude
    // marker provisioning and inspection done separately by the test client.
    this.r2={};
    const bucket=new Proxy(env.ACADEMY_BACKUPS,{get:(target,property)=>{
      const value=target[property];
      if(typeof value!=='function')return value;
      return (...args)=>{
        this.r2[property]=(this.r2[property]||0)+1;
        return value.apply(target,args);
      };
    }});
    this.coordinator = new AttendanceCoordinator({id:ctx.id, storage}, {...env,ACADEMY_BACKUPS:bucket});
    this.store = durableSqliteStore(storage);
  }
  async fetch(req) {
    const path = new URL(req.url).pathname;
    // The scheduler consumes this private response. Save its SQL counters
    // for the next test-only read so the measurements include the full job.
    if(path==='/__academy/backup') return this.coordinator.fetch(req);
    let response;
    if (path === '/__probe/verify') {
      // Check actual first-boot provisioning BEFORE constructing any helper.
      const owners = this.store.all("SELECT email FROM coach_users WHERE role='owner' AND active=1");
      const invites = this.store.all("SELECT email FROM staff_invites WHERE used=0 AND token_hash=?", this.env.OWNER_SETUP_HASH);
      if (owners.length !== 1 || owners[0].email !== this.env.COACH_OWNER_EMAIL ||
          invites.length !== 1 || invites[0].email !== owners[0].email) throw Error('Owner setup failed');
      const coaches = createCoachStore({store:this.store, ownerEmail:owners[0].email, ownerName:this.env.COACH_OWNER_NAME});
      this.auth = createCoachAuth({store:this.store, coaches, origin:this.env.COACH_ORIGIN, rpName:club.name});
      response = Response.json({ok:true});
    } else if (path === '/__probe/owner' || path === '/__probe/coach') {
      const address = path.endsWith('/owner') ? this.env.COACH_OWNER_EMAIL : ${JSON.stringify(email)};
      response = Response.json(this.auth.createVerifiedSession(address));
    } else if (path === '/__probe/idle') {
      response = Response.json({scheduled:this.env.OFFSITE_BACKUPS==='hourly', alarm:await this.ctx.storage.getAlarm()});
    } else if (path === '/__probe/identity') {
      response = Response.json(this.store.get('SELECT base FROM ol_import'));
    } else if (path === '/__probe/offsite-cost') {
      response = Response.json({ok:true});
    } else if (path === '/__probe/backup') {
      // In-memory Worker instrumentation only. The browser suite separately
      // authenticates an owner for a download through the real endpoint.
      const bytes=await createBackup({store:this.store,key:this.env.ACADEMY_BACKUP_KEY});
      response=new Response(bytes,{headers:{'Content-Type':'application/octet-stream'}});
    } else if (path === '/__probe/records') {
      const values={};
      for(const table of ['camp_bookings','camp_roster','desk_attendance','booking_payments','booking_payment_voids',
          'camp_confirmation_jobs','camp_confirmation_drafts','coach_assignments','ol_event']) {
        const rows=this.store.all('SELECT * FROM '+table+' ORDER BY rowid');
        values[table]={count:rows.length,digest:digest(canonical(rows))};
      }
      response=Response.json(values);
    } else if (path === '/__probe/mailbox') {
      // A fingerprint lets us prove that recovery didn't replace an existing
      // draft. Message content and recipient data stay in the local store.
      const drafts = this.store.all('SELECT * FROM camp_confirmation_drafts ORDER BY booking');
      response = Response.json({digest:digest(canonical(drafts))});
    } else if (path === '/__probe/registrations') {
      // Separate, read-only observation. Never return a name, contact or identifier.
      response = Response.json(this.store.get(
        'SELECT (SELECT count(*) FROM camp_families) AS families,' +
        '(SELECT count(*) FROM camp_players) AS players,' +
        '(SELECT count(*) FROM camp_bookings) AS bookings,' +
        '(SELECT count(*) FROM camp_roster) AS coverage,' +
        '(SELECT count(*) FROM camp_registration_requests) AS requests,' +
        '(SELECT count(*) FROM camp_confirmation_jobs) AS jobs,' +
        '(SELECT count(*) FROM camp_confirmation_drafts) AS drafts,' +
        "(SELECT count(*) FROM camp_confirmation_jobs WHERE status='pending') AS pending," +
        "(SELECT count(*) FROM camp_confirmation_jobs WHERE status='draft') AS ready," +
        '(SELECT count(DISTINCT b.id) FROM camp_bookings b JOIN camp_confirmation_jobs j ON j.booking=b.id ' +
        'JOIN camp_confirmation_drafts d ON d.booking=b.id) AS matched,' +
        '(SELECT count(*) FROM ol_event) AS events'
      ));
    } else {
      this.interrupt = req.headers.get('x-probe-interrupt');
      response = await this.coordinator.fetch(req);
      if (this.interrupt) throw Error('Fault injection missed the transaction');
    }
    const result = new Response(response.body, response);
    result.headers.set('x-probe-read', String(this.read));
    result.headers.set('x-probe-written', String(this.written));
    result.headers.set('x-probe-r2',JSON.stringify(this.r2));
    this.r2={};
    this.read = this.written = 0;
    return result;
  }
}
// Each class uses a different durable namespace on the same local runtime.
// The destination can access only the persisted bucket and its own empty DB.
export class RecoveredCounter extends Counter {}`;

// This is an authentication integration test, not a test of the sign-in UI.
// Chromium generates and signs credentials on a disposable virtual device.
// Only a blank document and same-origin requests dispatched locally are allowed.
async function testPasskey(mf, record) {
  const browser = await require('playwright').chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    const errors = [];
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== env.COACH_ORIGIN) {
        errors.push('Cross-origin browser request');
        return route.abort();
      }
      if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><title>Test</title>'});
      const headers = await request.allHeaders();
      headers['accept-encoding'] = 'identity';
      const response = await mf.dispatchFetch(request.url(), {method:request.method(), headers, body:request.postData() || undefined});
      if (record) record(url.pathname.split('/').at(-1), response);
      const reply = Object.fromEntries(response.headers);
      if (response.headers.has('set-cookie')) reply['set-cookie'] = response.headers.getSetCookie().join('\n');
      await route.fulfill({status:response.status, headers:reply, body:Buffer.from(await response.arrayBuffer())});
    });
    const page = await context.newPage();
    const key = await context.newCDPSession(page);
    await key.send('WebAuthn.enable');
    await key.send('WebAuthn.addVirtualAuthenticator', {options:{
      protocol:'ctap2', transport:'internal', hasResidentKey:true, hasUserVerification:true,
      isUserVerified:true, automaticPresenceSimulation:true
    }});
    await page.goto(env.COACH_ORIGIN);
    const result = await page.evaluate(async ({token, email, input, draft}) => {
      let csrf;
      async function call(path, data) {
        const response = await fetch('/workspace/api/' + path, data ? {
          method:'POST', headers:{'Content-Type':'application/json', 'X-CSRF-Token':csrf}, body:JSON.stringify(data)
        } : {});
        if (!response.ok) throw Error(path + ' HTTP ' + response.status);
        const body = await response.json();
        if (body.csrfToken) csrf = body.csrfToken;
        return body;
      }
      await call('bootstrap');
      const registration = await call('auth/register-options', {token});
      const credential = await navigator.credentials.create({
        publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(registration.options), signal:AbortSignal.timeout(10000)
      });
      await call('auth/register-finish', {challengeId:registration.challengeId, response:credential.toJSON()});
      await call('logout', {});
      if ((await call('bootstrap')).profile) throw Error('Logout did not clear the owner session');
      const challenge = await call('auth/login-options', {email});
      const assertion = await navigator.credentials.get({
        publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(challenge.options), signal:AbortSignal.timeout(10000)
      });
      const {profile} = await call('auth/login-finish', {challengeId:challenge.challengeId, response:assertion.toJSON()});
      const {session, replay} = await call('sessions/create', input);
      const desk = await call('desk');
      let publicToken, programmeId;
      if (draft) {
        const {programme} = await call('programmes/save', draft);
        const published = await call('programmes/publish', {
          id:programme.id, expectedVersion:programme.version, requestId:crypto.randomUUID()
        });
        publicToken = published.programme.token;
        programmeId = published.programme.id;
      }
      return {publicToken, programmeId, role:profile.role, replay, found:desk.sessions.some(s => s.id === session.id && s.date === input.date)};
    }, {token, email:env.COACH_OWNER_EMAIL, input:{...sessionInput(), date:'2030-07-13'}, draft:record ? null : draftInput()});
    const {publicToken, programmeId, ...session} = result;
    assert.deepEqual(session, {role:'owner', replay:false, found:true});
    if (!record) {
      // Verify the unmodified default Worker with a cookie-free parent visit.
      const url = env.COACH_ORIGIN + '/register/' + publicToken;
      const publicPage = await mf.dispatchFetch(url);
      assert.equal(publicPage.status, 200);
      const html = await publicPage.text();
      assert.ok(html.includes(draftInput().terms.title));
      const fields = family('Robin','Casey','family');
      const reply = await mf.dispatchFetch(url, registrationRequest(ticketFrom(html), fields));
      assert.equal(reply.status, 200);
      assert.ok((await reply.text()).includes('data-outcome="confirmed"'));
      const covered = await page.evaluate(async player => {
        const desk = await (await fetch('/workspace/api/desk')).json();
        return desk.sessions.filter(s=>s.players.some(p=>p.name===player)).map(s=>s.date);
      }, fields.player);
      assert.deepEqual(covered, draftInput().terms.dates);
      const draft = await page.evaluate(async programmeId=>{
        const {csrfToken} = await (await fetch('/workspace/api/bootstrap')).json();
        async function post(action, fields) {
          const response = await fetch('/workspace/api/programmes/'+action, {method:'POST',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken}, body:JSON.stringify(fields)});
          if (!response.ok) throw Error(action+' HTTP '+response.status);
          return response.json();
        }
        const {registrations}=await post('registrations',{id:programmeId});
        if (registrations.length!==1 || registrations[0].confirmation!=='draft') throw Error('Missing confirmation');
        return (await post('draft',{programmeId,bookingId:registrations[0].bookingId})).draft;
      },programmeId);
      checkDraft(draft,fields,draftInput().terms);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

async function testProgrammes(check, publicPage, restart, owner, member) {
  const save = 'programmes/save', preview = 'programmes/preview';
  const publish = 'programmes/publish', withdraw = 'programmes/withdraw';
  const draft = draftInput();
  const campSessions = async (name, actor) => (await check(name, 'desk', actor)).sessions
    .filter(session => draft.terms.dates.includes(session.date));
  await check('coachListDenied', 'programmes', member, undefined, 403);
  await check('coachSaveDenied', save, member, draft, 403);
  const saved = await check('saveDraft', save, owner, draft);
  const {id, token, version} = saved.programme;
  assert.equal(version, 1);
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.deepEqual(saved.programme.terms, draft.terms);
  const replay = async (name, route, body, expected) => {
    const result = await check(name, route, owner, body);
    assert.equal(result.replay, true);
    assert.deepEqual(result.programme, expected);
  };
  await replay('saveRetry', save, draft, saved.programme);
  await publicPage('draftHidden', token, 404);
  const view = {id, expectedVersion:version};
  const forged = id.slice(0,-1) + (id.endsWith('a') ? 'b' : 'a');
  await check('forgedProgramme', preview, owner, {...view, id:forged}, 404);
  await check('coachPreviewDenied', preview, member, view, 403);
  const {html} = await check('previewDraft', preview, owner, view);
  assert.ok(html.includes(draft.terms.title));
  const command = {...view, requestId:randomUUID()};
  await check('coachPublishDenied', publish, member, command, 403);
  // Fault before the audit row. Discard the process and check the public link
  // against persisted storage before retrying the identical publish command.
  await check('interruptedPublish', publish, owner, command, 503, true);
  await restart();
  await publicPage('restartAfterRollback', token, 404);
  assert.deepEqual(await campSessions('rolledBackDates', owner), []);
  const {programme:live} = await check('publish', publish, owner, command);
  assert.equal(live.version, 2);
  assert.equal(live.publishedVersion, 2);
  assert.equal(live.token, token);
  assert.equal(live.url, env.COACH_ORIGIN + '/register/' + token);
  await restart();
  await publicPage('restartPublished', token, 200, draft.terms);
  await replay('publishRetry', publish, command, live);
  assert.ok(withoutTicket(await publicPage('publicRead', token, 200, draft.terms)) === html, 'Public page differs from preview');
  await publicPage('forgedPublicToken', randomUUID().replaceAll('-', ''), 404);
  const dates = await campSessions('publishedDates', owner);
  assert.deepEqual(dates.map(session => session.date), draft.terms.dates);
  assert.deepEqual(await campSessions('unassignedCampDates', member), []);
  const assignment = {email, sessionId:dates[0].id, assigned:true};
  await check('assignCampDate', 'assign', owner, assignment);
  await check('assignCampRetry', 'assign', owner, assignment);

  const terms = {...draft.terms, title:'Revised camp', priceCents:11550};
  const edit = {id, requestId:randomUUID(), expectedVersion:live.version, terms};
  const {programme:edited} = await check('editDraft', save, owner, edit);
  assert.equal(edited.version, 3);
  assert.equal(edited.publishedVersion, live.version);
  await replay('editRetry', save, edit, edited);
  await check('staleEdit', save, owner, {...edit, requestId:randomUUID()}, 409);
  const revised = await check('previewEdit', preview, owner, {id, expectedVersion:edited.version});
  assert.ok(revised.html.includes(terms.title));
  const before = await publicPage('publicDuringEdit', token, 200, draft.terms);
  assert.ok(withoutTicket(before) === html, 'Unpublished changes reached the public page');
  const replace = {id, expectedVersion:edited.version, requestId:randomUUID()};
  const {programme:updated} = await check('republish', publish, owner, replace);
  assert.equal(updated.version, 4);
  assert.equal(updated.publishedVersion, 4);
  assert.equal(updated.url, live.url);
  await replay('republishRetry', publish, replace, updated);
  const after = await publicPage('publicRevised', token, 200, terms);
  assert.ok(withoutTicket(after) === revised.html, 'Revised public page differs from preview');
  const assigned = await campSessions('revisedCoachDesk', member);
  assert.deepEqual(assigned.map(session => session.id), [dates[0].id]);
  assert.equal(assigned[0].label, terms.title);
  const remove = {id, expectedVersion:updated.version, requestId:randomUUID()};
  await check('coachWithdrawDenied', withdraw, member, remove, 403);
  const {programme:removed} = await check('withdraw', withdraw, owner, remove);
  assert.equal(removed.version, 5);
  assert.equal(removed.url, null);
  await replay('withdrawRetry', withdraw, remove, removed);
  // A delayed retry can return the original receipt but must not republish it.
  await replay('latePublishRetry', publish, command, live);
  assert.deepEqual((await check('listProgrammes', 'programmes', owner)).programmes, [removed]);
  await check('stalePublish', publish, owner, {...replace, requestId:randomUUID()}, 409);
  await publicPage('withdrawn', token, 404);
  assert.deepEqual(await check('idleAfterPublication', '/__probe/idle'), {scheduled:false, alarm:null});
}

async function testRegistrations({check, publicPage, submit, restart, owner, member}) {
  const draft = draftInput();
  // Exercise the real venue-day check without altering the Worker clock.
  // In either branch the local date is today's UTC date and the opening
  // session is still at least two hours away, so intake is still open.
  const now=new Date(), today=now.toISOString().slice(0,10);
  const tomorrow=new Date(now.valueOf()+86400000).toISOString().slice(0,10);
  Object.assign(draft.terms, {
    title:'Meadow skills', dates:[today,tomorrow], capacity:3, priceCents:9050,
    timeZone:now.getUTCHours()<12?'UTC':'Pacific/Honolulu',startTime:'16:30',endTime:'18:00'
  });
  const {programme:privateCamp} = await check('intakeDraft', 'programmes/save', owner, draft);
  const {programme:camp} = await check('intakePublish', 'programmes/publish', owner,
    {id:privateCamp.id, expectedVersion:privateCamp.version, requestId:randomUUID()});
  const dates = async (name, user) => (await check(name, 'desk', user)).sessions.filter(s=>s.programId===camp.id);
  const roster = await dates('intakeDates', owner);
  assert.deepEqual(roster.map(s=>s.date), draft.terms.dates);
  await check('intakeAssign', 'assign', owner, {email, sessionId:roster[0].id, assigned:true});
  await check('intakeRestricted', 'programmes/registrations', member, {id:camp.id}, 403);
  const first = family('Robin','Casey','first');
  const second = family('Sky','Morgan','second');
  const entrants = [family('Brook','Alex','third'),family('Quinn','Taylor','fourth')];
  const spare = family('Jay','Blake','fifth');
  for (const player of [first,second,...entrants,spare]) player.birthDate=(now.getUTCFullYear()-10)+'-01-01';
  const ticket = async () => ticketFrom(await publicPage('registrationForm', camp.token, 200, camp.terms));
  const send = (name, form, family, interrupt) => submit(name, camp.url, registrationRequest(form, family, interrupt));
  const before = await check('initialRecords', '/__probe/registrations');
  assert.equal(before.jobs,0,'Manual sessions and assignment must not queue confirmations');
  assert.equal(before.drafts,0);
  const verify = async (name, total, pending=0) => {
    const records = await check(name, '/__probe/registrations');
    assert.deepEqual(records, {
      families:total, players:total, bookings:total, requests:total, coverage:2*total, events:before.events+total,
      jobs:total,drafts:total,matched:total,pending,ready:total-pending
    });
  };
  const original = await ticket();
  assert.equal(await send('booking', original, first), 'confirmed');
  // Lose the acknowledgement, restart the runtime, then retry from a saved form
  // and from a new browser. Neither action may charge or enroll the child again.
  await restart();
  await verify('committedBooking', 1);
  assert.equal(await send('bookingRetry', original, first), 'confirmed');
  assert.equal(await send('newFormDuplicate', await ticket(), first), 'received');
  await verify('afterDuplicates', 1);

  const interrupted = await ticket();
  assert.equal(await send('interruptedBooking', interrupted, second, true), 'interrupted');
  await restart();
  await verify('rolledBackBooking', 1);
  // Recover the booking but interrupt after the local mailbox has saved
  // the message. A failure in correspondence must never undo a booking.
  assert.equal(await send('bookingLostDraftAck', interrupted, second, 'draft'), 'confirmed');
  await verify('pendingDraft',2,1);
  const mailbox = await check('mailboxSnapshot','/__probe/mailbox');
  await restart();
  await verify('restartLostDraftAck',2,1);
  const list=await check('pendingList','programmes/registrations',owner,{id:camp.id});
  const pending=list.registrations.find(r=>r.confirmation==='pending');
  assert.equal(pending?.player,second.player);
  assert(pending.confirmationIssue);
  assert.equal((await check('pendingSummary','programmes',owner)).draftIssues[camp.id],1);
  const ref={programmeId:camp.id,bookingId:pending.bookingId};
  const retry='programmes/retry-draft', preview='programmes/draft';
  const alien={...ref,programmeId:camp.id.slice(0,-1)+(camp.id.endsWith('a')?'b':'a')};
  await check('pendingPreviewDenied',preview,owner,ref,409);
  await check('wrongProgrammeRetryDenied',retry,owner,alien,404);
  await check('coachRetryDenied',retry,member,ref,403);
  await check('retryCsrfDenied',retry,{...owner,csrf:'invalid'},ref,403);
  const resolved=await check('recoverDraftAck',retry,owner,ref);
  assert.equal(resolved.registrations.filter(r=>r.confirmation==='draft').length,2);
  assert.deepEqual(await check('recheckDraftAck',retry,owner,ref),resolved);
  assert.equal(await send('bookingRecoveryRetry',interrupted,second),'confirmed');
  assert.deepEqual(await check('mailboxUnchanged','/__probe/mailbox'),mailbox);
  assert.equal((await check('recoveredSummary','programmes',owner)).draftIssues[camp.id] || 0,0);
  await verify('recoveredRecords', 2);
  await check('wrongProgrammePreviewDenied',preview,owner,alien,404);
  await check('coachPreviewDraftDenied',preview,member,ref,403);
  await check('previewCsrfDenied',preview,{...owner,csrf:'invalid'},ref,403);
  const recovered=await check('openRecoveredDraft',preview,owner,ref);
  checkDraft(recovered.draft,second,camp.terms);

  // All forms were issued while one place remained. Cost is aggregated over
  // the pair because SQL counters may interleave as requests reach one object.
  const forms = [await ticket(),await ticket()], held = await ticket();
  const results = await Promise.all(entrants.map((person,i)=>send('lastPlaceRace',forms[i],person)));
  assert.deepEqual([...results].sort(), ['confirmed','full']);
  const index = results.indexOf('confirmed');
  const winner = entrants[index];
  await restart();
  assert.equal(await send('lastPlaceRetry', forms[index], winner), 'confirmed');
  assert.equal(await send('capacityRejected', held, spare), 'full');
  await verify('afterFinalPlace', 3);
  const people = [first,second,winner];
  const names = people.map(p=>p.player).sort();
  const ownerDates = await dates('registeredOwnerDesk', owner);
  assert.deepEqual(ownerDates.map(d=>d.id), roster.map(d=>d.id));
  for (const day of ownerDates) {
    assert.deepEqual(day.players.map(p=>p.name).sort(), names);
    assert.equal(day.capacityUsed, 3);
    assert.equal(day.registered, 3);
    assert.equal(day.counts.confirmed, 3);
    assert.ok(day.players.every(p=>p.actualAttendance==='Not marked'));
  }
  const ids = s => s.players.map(p=>p.playerId).sort();
  assert.deepEqual(ids(ownerDates[0]), ids(ownerDates[1]));
  assert.equal(new Set(ids(ownerDates[0])).size, 3);
  assert.equal(new Set(ownerDates.flatMap(d=>d.players.map(p=>p.attendanceId))).size, 6);
  const coachDates = await dates('registeredCoachDesk', member);
  assert.deepEqual(coachDates.map(s=>s.id), [roster[0].id]);
  assert.deepEqual(ids(coachDates[0]), ids(ownerDates[0]));
  const coachView = JSON.stringify(coachDates);
  assert.doesNotMatch(coachView, /priceCents|birthDate|guardian|confirmation|paymentStatus|@/i);
  const summary = await check('registrationList', 'programmes/registrations', owner, {id:camp.id});
  assert.equal(summary.confirmed, 3);
  assert.equal(summary.review, 0);
  assert.deepEqual(summary.registrations.map(r=>r.player).sort(), names);
  for (const registration of summary.registrations) {
    const person = people.find(p=>p.player===registration.player);
    assert.equal(registration.status, 'confirmed');
    assert.equal(registration.email, person.email);
    assert.equal(registration.guardian, person.guardian);
    assert.equal(registration.priceCents, camp.terms.priceCents);
    assert.deepEqual(registration.dates, camp.terms.dates);
    assert.equal(registration.confirmation,'draft');
    const opened=await check('previewConfirmation',preview,owner,{programmeId:camp.id,bookingId:registration.bookingId});
    checkDraft(opened.draft,person,camp.terms);
    if (person===second) assert.deepEqual(opened,recovered);
    for (const other of people.filter(p=>p!==person)) {
      for (const value of [other.player,other.guardian,other.email]) assert(!JSON.stringify(opened).includes(value));
    }
  }
  await verify('afterPreviews',3);
  const fullPage = await publicPage('fullCampPage', camp.token, 200, camp.terms, true);
  assert.doesNotMatch(fullPage,/paymentStatus|confirmationIssue|No payment recorded/i);
  for (const p of people) {
    for (const value of [p.player,p.guardian,p.email,p.birthDate]) {
      assert(!fullPage.includes(value), 'Personal information in public page');
    }
    assert(!coachView.includes(p.guardian), 'Guardian information in assigned staff roster');
  }
  assert.deepEqual(await check('idleAfterBookings', '/__probe/idle'), {scheduled:false, alarm:null});
  await testAttendanceAndPayments({check,restart,owner,member,camp,ownerDates,summary,player:first.player});
}

async function testAttendanceAndPayments({check,restart,owner,member,camp,ownerDates,summary,player}) {
  const before=await check('mailboxBeforeField','/__probe/mailbox');
  const attendance='camp-attendance';
  const mark=day=>{
    const {attendanceId,playerId}=day.players.find(s=>s.name===player);
    return {requestId:randomUUID(),sessionId:day.id,playerId,attendanceId,expectedVersion:0,status:'Present'};
  };
  const present=mark(ownerDates[0]), tomorrow=mark(ownerDates[1]);
  await check('unassignedMarkDenied',attendance,member,tomorrow,403);
  await check('futureMarkDenied',attendance,owner,tomorrow,409);
  await check('markCsrfDenied',attendance,{...member,csrf:'invalid'},present,403);
  await check('interruptedMark',attendance,member,present,503,true);
  const saved=await check('markPresent',attendance,member,present);
  assert.equal(saved.status,'Present');
  assert.equal(saved.version,1);
  assert.equal(saved.replay,false);
  await restart();
  assert.deepEqual(await check('markReplay',attendance,member,present),{...saved,replay:true});
  const change=(status,expectedVersion)=>({...present,status,expectedVersion,requestId:randomUUID()});
  await check('staleMark',attendance,member,change('Absent',0),409);
  assert.equal((await check('markAbsent',attendance,member,change('Absent',1))).status,'Absent');
  assert.equal((await check('clearMark',attendance,member,change('Not marked',2))).status,'Not marked');
  const corrected=await check('correctMark',attendance,member,change('Present',3));
  assert.equal(corrected.version,4);
  assert.deepEqual(await check('oldMarkReplay',attendance,member,present),{...corrected,replay:true});
  const verifyMark=async (name,actor)=>{
    const desk=await check(name,'desk',actor);
    const days=desk.sessions.filter(s=>s.programId===camp.id);
    assert.equal(days.length,actor===member?1:2);
    const marked=days[0].players.find(p=>p.attendanceId===present.attendanceId);
    assert.equal(marked.actualAttendance,'Present');
    assert.equal(marked.attendanceVersion,4);
    assert(days.flatMap(d=>d.players).filter(p=>p!==marked).every(p=>p.actualAttendance==='Not marked'));
    assert.doesNotMatch(JSON.stringify(days),/paidCents|dueCents|priceCents|bookingId|guardian|@/i);
  };
  await verifyMark('ownerMarkedDesk',owner);
  await verifyMark('coachMarkedDesk',member);
  assert.deepEqual(await check('mailboxAfterField','/__probe/mailbox'),before);

  const target=summary.registrations.find(r=>r.player===player);
  const other=summary.registrations.find(r=>r!==target);
  const ref={programmeId:camp.id,bookingId:target.bookingId};
  const details='programmes/payments',record='programmes/record-payment',voidRoute='programmes/void-payment';
  const command=(method,amountCents,expectedVersion)=>({...ref,requestId:randomUUID(),method,amountCents,expectedVersion});
  const cash=command('cash',3000,0),transfer=command('e-transfer',6050,1);
  const verify=(r,version,paid,count)=>{
    assert.equal(r.programmeId,ref.programmeId);
    assert.equal(r.bookingId,ref.bookingId);
    assert.equal(r.priceCents,9050);
    assert.equal(r.version,version);
    assert.equal(r.paidCents,paid);
    assert.equal(r.dueCents,9050-paid);
    assert.equal(r.payments.length,count);
  };
  verify(await check('bookingBalance',details,owner,ref),0,0,0);
  await check('coachBalanceDenied',details,member,ref,403);
  await check('coachPaymentDenied',record,member,cash,403);
  await check('paymentCsrfDenied',record,{...owner,csrf:'invalid'},cash,403);
  await check('interruptedPayment',record,owner,cash,503,true);
  await restart();
  verify(await check('paymentRolledBack',details,owner,ref),0,0,0);
  const partial=await check('recordCash',record,owner,cash);
  verify(partial,1,3000,1);
  assert.equal(partial.payments[0].method,'cash');
  assert.deepEqual(await check('cashRetry',record,owner,cash),{...partial,replay:true});
  await check('stalePayment',record,owner,command('cash',100,0),409);
  await check('paymentTooLarge',record,owner,command('cash',6051,1),409);
  const full=await check('recordTransfer',record,owner,transfer);
  verify(full,2,9050,2);
  const receipt=full.payments.find(p=>p.method==='e-transfer');
  assert.equal(receipt.amountCents,6050);
  await restart();
  assert.deepEqual(await check('transferRetry',record,owner,transfer),{...full,replay:true});
  const reversal={...ref,requestId:randomUUID(),paymentId:receipt.id,reason:'Incorrect amount',expectedVersion:2};
  await check('coachVoidDenied',voidRoute,member,reversal,403);
  await check('wrongBookingVoidDenied',voidRoute,owner,{...reversal,bookingId:other.bookingId,expectedVersion:0},404);
  const voided=await check('voidTransfer',voidRoute,owner,reversal);
  verify(voided,3,3000,2);
  const prior=voided.payments.find(p=>p.id===receipt.id);
  assert(prior.voidedAt && prior.reason===reversal.reason);
  await restart();
  assert.deepEqual(await check('voidRetry',voidRoute,owner,reversal),{...voided,replay:true});
  assert.deepEqual(await check('latePaymentRetry',record,owner,transfer),{...voided,replay:true});
  verify(await check('correctPayment',record,owner,command('e-transfer',6050,3)),4,9050,3);
  await restart();
  verify(await check('confirmedBalance',details,owner,ref),4,9050,3);
  const list=await check('paidRegistrations','programmes/registrations',owner,{id:camp.id});
  for (const row of list.registrations) {
    const selected=row.bookingId===target.bookingId;
    assert.equal(row.balance.dueCents,selected?0:9050);
    assert.equal(row.confirmation,'draft');
  }
  await verifyMark('coachDeskAfterPayment',member);
  const {sessionId,playerId,attendanceId}=present;
  const original={sessionId,playerId,attendanceId,requestId:randomUUID(),expectedVersion:0};
  await check('coachRosterDenied','roster-remove',member,original,403);
  await check('removeSeat','roster-remove',owner,original);
  await check('removedMarkDenied',attendance,member,change('Absent',4),404);
  const guest={sessionId,name:'Field Guest',age:10,requestId:randomUUID()};
  await check('guestAdded','roster-add',owner,guest);
  await restart();
  assert.equal((await check('guestReplay','roster-add',owner,guest)).replay,true);
  const restore={...original,requestId:randomUUID(),expectedVersion:1};
  await check('restoreFull','roster-restore',owner,restore,409);
  const {people}=await check('rosterEditor','roster-options',owner,{sessionId});
  assert.equal(people.filter(p=>!p.removed).length,3);
  const added=people.find(p=>p.name===guest.name);
  await check('removeGuest','roster-remove',owner,{sessionId,requestId:randomUUID(),
    playerId:added.playerId,attendanceId:added.attendanceId,expectedVersion:added.version});
  await check('restoreSeat','roster-restore',owner,restore);
  await verifyMark('restoredCoachDesk',member);
  verify(await check('restoredBalance',details,owner,ref),4,9050,3);
  assert.deepEqual(await check('mailboxAfterPayment','/__probe/mailbox'),before);
  const totals=await check('recordsAfterPayment','/__probe/registrations');
  assert.equal(totals.jobs,3);
  assert.equal(totals.drafts,3);
  assert.equal(totals.bookings,3);
  assert.deepEqual(await check('idleAfterPayment','/__probe/idle'),{scheduled:false,alarm:null});
}

async function run() {
  const plugins = built ? [] : [{name:'pine-fixture', setup(b) {
    b.onLoad({filter:/club-config\.json$/}, () => ({contents:JSON.stringify(club), loader:'json'}));
  }}];
  const options = {absWorkingDir:root, write:false, platform:'node', bundle:true, format:'esm', minify:true, plugins};
  const bundle = (await build({...options, entryPoints:[entry]})).outputFiles[0];
  console.log('Uninstrumented minified Worker (bytes)', {raw:bundle.contents.length, gzip:gzipSync(bundle.contents).length});
  const script = (await build({...options, stdin:{contents:probe, resolveDir:root}})).outputFiles[0].text;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-workerd-'));
  let mf, outbound = 0;
  const launch = (clean = false, bindings = env, directory = temp, counter='Counter') => new Miniflare(convertV4MiniflareOptions({
    cf:false, host:'127.0.0.1', script:clean ? bundle.text : script, bindings, modules:true, compatibilityDate:'2026-10-28',
    compatibilityFlags:['nodejs_compat'], resourcePersistencePath:clean ? undefined : directory, logRequests:false,
    durableObjects:{ATTENDANCE_COORDINATOR:{className:clean ? 'AttendanceCoordinator' : counter, useSQLite:true}},
    ...(!clean?{r2Buckets:{ACADEMY_BACKUPS:'backups-'+host.split('.')[0]}}:{}),
    outboundService:() => { outbound++; throw Error('Network blocked'); }
  }));
  const costs = {}, bucketCosts={};
  function record(name, response) {
    const cost = costs[name] ??= {calls:0, read:0, written:0};
    cost.calls++;
    for (const field of ['read','written']) {
      const value = response.headers.get('x-probe-' + field);
      assert.match(value, /^\d+$/, name + ' is missing SQL counters');
      cost[field] += Number(value);
    }
    const operations=JSON.parse(response.headers.get('x-probe-r2')||'{}');
    for(const [operation,count] of Object.entries(operations)){
      const total=bucketCosts[name]??={get:0,head:0,put:0,list:0,delete:0};
      assert(Object.hasOwn(total,operation),'Unexpected R2 operation '+operation);
      total[operation]+=count;
    }
  }
  async function check(name, route, user, body, status = 200, interrupt = false) {
    const headers = {origin:env.COACH_ORIGIN, 'Content-Type':'application/json'};
    if (user) Object.assign(headers, {Cookie:'__Host-ss_staff=' + user.token, 'X-CSRF-Token':user.csrf});
    if (interrupt) headers['x-probe-interrupt'] = 'yes';
    const response = await mf.dispatchFetch(env.COACH_ORIGIN + (route.startsWith('/') ? route : '/workspace/api/' + route),
      {method:body ? 'POST' : 'GET', headers, body:JSON.stringify(body)});
    assert.equal(response.status, status, name + ' returned HTTP ' + response.status);
    record(name, response);
    return response.json();
  }
  async function schedule(when=Date.now()){
    const service=await mf.getWorker();
    const result=await service.scheduled({scheduledTime:new Date(when),cron:'17 * * * *'});
    assert.equal(result.outcome,'ok','Local Cron Trigger failed');
  }
  async function testOffsite(original) {
    const enabled={...env,OFFSITE_BACKUPS:'hourly'};
    const {base}=await check('backupIdentity','/__probe/identity');
    assert.match(base,/^native:[0-9a-f]{64}$/);
    const disabledBucket=await mf.getR2Bucket('ACADEMY_BACKUPS');
    assert.equal((await disabledBucket.list()).objects.length,0);
    // Simulate operator provisioning. This is the only object the harness
    // puts in the bucket. All subsequent writes must come from the scheduler.
    await disabledBucket.put('academy-binding-v1',base);
    await mf.dispose();
    mf=launch(false,enabled);
    assert.deepEqual(await check('offsiteStartup','/__probe/idle'),{scheduled:true,alarm:null});
    const hidden=await mf.dispatchFetch(env.COACH_ORIGIN+'/__academy/backup',{
      method:'POST',headers:{'x-academy-scheduled-at':String(Date.now())}
    });
    assert.equal(hidden.status,404);
    await hidden.arrayBuffer();
    const when=Date.now();
    const key='snapshots/v1/'+base.slice(7)+'/'+new Date(when).toISOString().slice(0,13)+'Z.cdesk';
    async function savedArchive(){
      const bucket=await mf.getR2Bucket('ACADEMY_BACKUPS');
      const listed=await bucket.list();
      assert.equal(listed.truncated,false);
      assert.deepEqual(listed.objects.map(o=>o.key).sort(),['academy-binding-v1',key].sort());
      const object=await bucket.get(key);
      const bytes=Buffer.from(await object.arrayBuffer());
      assert.equal(bytes.subarray(0,7).toString(),'CDESK01');
      const sha=createHash('sha256').update(bytes).digest('hex');
      assert.equal(object.customMetadata.sha256,sha);
      for(const value of [env.COOKIE_KEY,env.ACADEMY_BACKUP_KEY,env.COACH_OWNER_EMAIL,email,token,'camp_bookings']) {
        assert(!bytes.includes(value) && !JSON.stringify(object.customMetadata).includes(value));
      }
      return {key,sha,version:object.version,etag:object.etag,size:bytes.length};
    }
    await schedule(when);
    await check('offsiteSnapshot','/__probe/offsite-cost');
    const archive=await savedArchive();
    await schedule(when);
    await check('offsiteRetry','/__probe/offsite-cost');
    assert.deepEqual(await savedArchive(),archive);
    await mf.dispose();
    mf=launch(false,enabled);
    await check('offsiteReboot','/__probe/idle');
    await schedule(when);
    await check('offsiteReplay','/__probe/offsite-cost');
    assert.deepEqual(await savedArchive(),archive);
    assert.deepEqual(await check('afterOffsite','/__probe/records'),original);
    return archive;
  }
  async function testRestore(owner,member) {
    const origin=env.COACH_ORIGIN;
    const original=await check('beforeBackup','/__probe/records');
    for(const [table,entry] of Object.entries(original)) assert(entry.count>0,table+' needs a test record');
    const snapshot=await mf.dispatchFetch(origin+'/__probe/backup');
    assert.equal(snapshot.status,200);
    record('backupSnapshot',snapshot);
    const bytes=Buffer.from(await snapshot.arrayBuffer());
    assert.equal(bytes.subarray(0,7).toString(),'CDESK01');
    // Only the passkey test has a genuinely enrolled owner on this installation.
    const remote=webauthn && await testOffsite(original);
    const directory=fs.mkdtempSync(path.join(temp,'restored-'));
    const fresh={...settings(host.split('.')[0]),ACADEMY_BACKUP_KEY:env.ACADEMY_BACKUP_KEY};
    assert.notEqual(fresh.COOKIE_KEY,env.COOKIE_KEY);
    assert.notEqual(fresh.OWNER_SETUP_HASH,env.OWNER_SETUP_HASH);
    const pin={RESTORE_SHA256:createHash('sha256').update(bytes).digest('hex'),RESTORE_UNTIL:String(Date.now()+900000)};
    const route=origin+'/workspace/api/recovery/restore';
    async function maintenance() {
      for(const path of ['/workspace','/workspace/api/bootstrap','/workspace/api/desk','/register/'+'a'.repeat(32)]) {
        const response=await mf.dispatchFetch(origin+path);
        assert.equal(response.status,503,path+' must be unavailable during restore');
        await response.arrayBuffer();
      }
    }
    async function post(name,body,expected,operator) {
      const headers={origin,'Content-Type':'application/octet-stream'};
      if(operator)headers.Authorization='Bearer '+operator;
      const response=await mf.dispatchFetch(route,{method:'POST',headers,body});
      assert.equal(response.status,expected,name);
      record(name,response);
      return response.json();
    }
    await mf.dispose();
    mf=launch(false,{...fresh,...pin},directory);
    await maintenance();
    const damaged=Buffer.from(bytes);
    damaged[damaged.length-1]^=1;
    await post('wrongArchive',damaged,409);
    assert.deepEqual(await post('restoreBackup',bytes,200),{restored:true,replay:false});
    await maintenance();
    await mf.dispose();
    mf=launch(false,{...fresh,...pin},directory);
    assert.deepEqual(await post('restoreReplay',bytes,200),{restored:true,replay:true});
    await maintenance();
    await mf.dispose();
    mf=launch(false,fresh,directory);
    await check('restoreFreshSetup','/__probe/verify');
    await check('oldOwnerSession','desk',owner,undefined,401);
    await check('oldCoachSession','desk',member,undefined,401);
    assert.deepEqual(await check('afterRestore','/__probe/records'),original);
    assert.deepEqual(await check('idleAfterRestore','/__probe/idle'),{scheduled:false,alarm:null});
    console.log('Restored encrypted academy snapshot (bytes)',bytes.length);
    if(remote){
      // Restore solely by pinned key and checksum. Do not send the file, copy
      // any SQLite data or bind the original class as the recovery namespace.
      const destination={...settings(host.split('.')[0]),ACADEMY_BACKUP_KEY:env.ACADEMY_BACKUP_KEY};
      const operator=randomBytes(32).toString('base64url');
      const restoreEnv={...destination,RESTORE_OBJECT:remote.key,RESTORE_SHA256:remote.sha,
        RESTORE_AUTH_HASH:createHash('sha256').update(operator).digest('hex'),
        RESTORE_UNTIL:String(Date.now()+900000)};
      await mf.dispose();
      mf=launch(false,restoreEnv,temp,'RecoveredCounter');
      await maintenance();
      await schedule();
      await post('offsiteOperatorRequired',undefined,409);
      assert.deepEqual(await post('restoreOffsite',undefined,200,operator),{restored:true,replay:false});
      await mf.dispose();
      mf=launch(false,restoreEnv,temp,'RecoveredCounter');
      assert.deepEqual(await post('restoreOffsiteReplay',undefined,200,operator),{restored:true,replay:true});
      await mf.dispose();
      mf=launch(false,destination,temp,'RecoveredCounter');
      await check('restoreOffsiteSetup','/__probe/verify');
      await check('offsiteOldOwnerDenied','desk',owner,undefined,401);
      await check('offsiteOldCoachDenied','desk',member,undefined,401);
      assert.deepEqual(await check('offsiteRecoveredRecords','/__probe/records'),original);
      assert.deepEqual(await check('idleAfterOffsiteRestore','/__probe/idle'),{scheduled:false,alarm:null});
      console.log('PASS '+club.name+' · scheduled R2 backup, duplicate runs, restored from private bucket with identical operational records (bytes)',remote.size);
    }
  }
  async function submit(name, url, request) {
    const response = await mf.dispatchFetch(url, request);
    record(name, response);
    const html = await response.text();
    assert.doesNotMatch(html,/paymentStatus|confirmationIssue|No payment recorded/i);
    const data = new URLSearchParams(request.body);
    for (const value of data.values()) if (value!=='yes') assert(!html.includes(value),'Private form data echoed');
    if (request.headers['x-probe-interrupt']==='audit') {
      assert.equal(response.status, 503);
      return 'interrupted';
    }
    assert.match(response.headers.get('cache-control'), /\bno-store\b/);
    assert.equal(response.headers.has('set-cookie'), false);
    const result = /data-outcome="([a-z]+)"/.exec(html)?.[1];
    assert.ok(result, name + ' missing registration outcome at HTTP ' + response.status);
    assert.equal(response.status, result==='full' ? 409 : 200, name);
    return result;
  }
  async function publicPage(name, token, status, terms, full = false) {
    const response = await mf.dispatchFetch(env.COACH_ORIGIN + '/register/' + token);
    assert.equal(response.status, status, name);
    record(name, response);
    assert.equal(response.headers.has('set-cookie'), false);
    const html = await response.text();
    assert.ok(!html.includes(email) && !html.includes(env.COACH_OWNER_EMAIL));
    if (terms) {
      assert.match(response.headers.get('content-type'), /^text\/html/);
      assert.match(response.headers.get('cache-control'), /\bno-store\b/);
      assert.ok(!/<script\b|\/workspace\/api\//i.test(html));
      if (full) assert.doesNotMatch(html, /<form\b/i);
      else {
        assert.ok(/<form\b/i.test(html) && ticketFrom(html));
        assert.match(response.headers.get('content-security-policy'),/form-action 'self'/);
      }
      const price = 'C$' + (terms.priceCents / 100).toFixed(2);
      for (const text of [club.name, terms.title, terms.description, terms.venue, terms.timeZone,
        ...terms.dates, terms.capacity + ' places', price]) {
        assert.ok(html.includes(text), name + ' missing published terms');
      }
    } else assert.ok(!html.includes(draftInput().terms.description));
    return html;
  }
  try {
    mf = launch(true);
    const workspace = await mf.dispatchFetch(env.COACH_ORIGIN + '/workspace');
    assert.equal(workspace.status, 200);
    assert.match(await workspace.text(), /<html/i);
    if (built) {
      const css = await mf.dispatchFetch(env.COACH_ORIGIN + '/assets/camp-page.css');
      assert.equal(css.status, 200);
      assert.match(css.headers.get('content-type'), /^text\/css/);
      assert.ok((await css.text()).length);
    }
    const bootstrap = await mf.dispatchFetch(env.COACH_ORIGIN + '/workspace/api/bootstrap');
    assert.equal(bootstrap.status, 200);
    assert.equal((await bootstrap.json()).profile, null);
    assert.equal(env.CONFIRMATION_DRAFTS,'local');
    assert.equal(env.LIVE_EMAIL_SENDS,'false');
    assert.equal((await mf.dispatchFetch(env.COACH_ORIGIN + '/__probe/owner')).status, 404);
    if (webauthn) await testPasskey(mf);
    console.log('Uninstrumented Worker started' + (webauthn ? ', enrolled, signed in, published locally, booked both dates and opened one local confirmation draft.' : '.'));
    await mf.dispose();
    mf = launch();
    await check('initialize', 'desk', undefined, undefined, 401);
    await schedule();
    await check('disabledTimer','/__probe/offsite-cost');
    await check('verifyAndPrepareTestAuth', '/__probe/verify');
    const owner = await check('ownerVerifiedSession', '/__probe/owner');
    assert.deepEqual((await check('emptyDesk', 'desk', owner)).sessions, []);
    await check('createCoach', 'users/save', owner, {email, name:'Sample Coach', role:'coach'});
    const invite = await check('inviteCoach', 'users/invite', owner, {email});
    assert.ok(invite.url.startsWith(env.COACH_ORIGIN + '/workspace#enroll='));
    const member = await check('coachVerifiedSession', '/__probe/coach');
    const create = 'sessions/create', input = sessionInput();
    await check('coachDenied', create, member, input, 403);
    const {session, replay} = await check('createSession', create, owner, input);
    assert.equal(replay, false);
    assert.equal(session.date, input.date);
    assert.equal(session.timeZone, club.timeZone);
    assert.deepEqual((await check('unassignedDesk', 'desk', member)).sessions, []);
    const assign = {email, sessionId:session.id, assigned:true};
    await check('forgedAssignment', 'assign', owner, {...assign, sessionId:'rec00000000000000'}, 403);
    await check('assignCoach', 'assign', owner, assign);
    await check('assignRetry', 'assign', owner, assign);

    // Stop the entire local runtime, then use the same namespace and credentials.
    await mf.dispose();
    mf = launch();
    const desk = await check('restartAndDesk', 'desk', owner);
    assert.equal(desk.profile.email, env.COACH_OWNER_EMAIL);
    assert.deepEqual(desk.sessions.map(s => s.id), [session.id]);
    assert.deepEqual((await check('assignedDesk', 'desk', member)).sessions.map(s => s.id), [session.id]);
    assert.deepEqual(await check('retryAfterRestart', create, owner, input), {session, replay:true});
    assert.deepEqual(await check('freshDuplicate', create, owner, sessionInput()), {session, replay:true});
    const changed = {capacity:input.capacity + 1};
    assert.equal((await check('reusedKey', create, owner, {...input, ...changed}, 409)).error, 'SESSION_REQUEST_REUSED');
    assert.equal((await check('conflict', create, owner, {...sessionInput(), ...changed}, 409)).error, 'SESSION_CONFLICT');

    // The cursor counts attempted writes even when a transaction rolls back.
    const second = {...sessionInput(), date:'2030-07-10'};
    await check('interruptedAttempt', create, owner, second, 503, true);
    assert.equal((await check('afterRollback', 'desk', owner)).sessions.length, 1);
    assert.equal((await check('recovered', create, owner, second)).replay, false);
    assert.equal((await check('recoveryRetry', create, owner, second)).replay, true);
    assert.deepEqual(await check('idleCheck', '/__probe/idle'), {scheduled:false, alarm:null});

    // Existing owner and coach sessions. Two new dated sessions, one retry and
    // one assignment each, then twelve reads per user. No synthetic bookings.
    for (const date of ['2030-07-11', '2030-07-12']) {
      const body = {...sessionInput(), date};
      const saved = await check('sampleDay', create, owner, body);
      assert.equal(saved.replay, false);
      assert.equal((await check('sampleDay', create, owner, body)).replay, true);
      await check('sampleDay', 'assign', owner, {...assign, sessionId:saved.session.id});
    }
    for (let i = 0; i < 12; i++) {
      assert.equal((await check('sampleDay', 'desk', owner)).sessions.length, 4);
      assert.equal((await check('sampleDay', 'desk', member)).sessions.length, 3);
    }
    if (webauthn) await testPasskey(mf, record);
    const restart = async () => { await mf.dispose(); mf = launch(); };
    await testProgrammes(check, publicPage, restart, owner, member);
    await testRegistrations({check, publicPage, submit, restart, owner, member});
    await testRestore(owner,member);
    console.table(costs);
    if(webauthn) {
      console.log('R2 Worker binding operations (excludes test client)');
      console.table(bucketCosts);
      assert.equal(bucketCosts.offsiteSnapshot.put,1);
      assert(bucketCosts.restoreOffsite.get>0);
    }
    for(const [name,total] of Object.entries(bucketCosts)){
      assert(['offsiteStartup','offsiteSnapshot','offsiteRetry','offsiteReboot','offsiteReplay',
        'restoreOffsite','restoreOffsiteReplay'].includes(name),name+' unexpectedly touched R2');
      if(name!=='offsiteSnapshot')assert.equal(total.put,0,name+' repeated a bucket write');
      assert.equal(total.delete,0,name+' tried to delete an archive');
    }
    assert.equal(costs.sampleDay.written, 2 * (costs.createSession.written + costs.assignCoach.written));
    for (const [name, cost] of Object.entries(costs)) {
      const writes = ['initialize','ownerVerifiedSession','createCoach','inviteCoach','coachVerifiedSession',
        'createSession','assignCoach','interruptedAttempt','recovered','sampleDay',
        'saveDraft','interruptedPublish','publish','assignCampDate','editDraft','republish','withdraw',
        'intakeDraft','intakePublish','intakeAssign','booking','interruptedBooking','bookingLostDraftAck','recoverDraftAck','lastPlaceRace',
        'interruptedMark','markPresent','markAbsent','clearMark','correctMark',
        'removeSeat','guestAdded','removeGuest','restoreSeat',
        'interruptedPayment','recordCash','recordTransfer','voidTransfer','correctPayment','restoreBackup','restoreFreshSetup',
        'offsiteStartup','offsiteSnapshot','restoreOffsite','restoreOffsiteSetup',
        'register-options','register-finish','logout','login-options','login-finish','create'].includes(name);
      assert.equal(cost.written > 0, writes, name + ' SQL write behaviour changed');
    }
    assert(costs.recoverDraftAck.written < costs.booking.written, 'Acknowledgement must not repeat the booking');
    assert.equal(outbound, 0);
    console.log('PASS '+club.name+' · assigned attendance and corrections, cash, transfer, void and recovery, unchanged drafts, zero outbound requests.');
  } finally {
    await mf?.dispose();
    assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
    assert(path.basename(temp).startsWith('starter-workerd-'));
    fs.rmSync(temp, {recursive:true, force:true, maxRetries:3});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
