// Local, fictional deployment. No environment inheritance and no network.
const assert = require('node:assert/strict');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const secret = () => randomBytes(32).toString('base64url');
const digest = text => createHash('sha256').update(text).digest('hex');
const brand = slug => ({
  name: slug[0].toUpperCase() + slug.slice(1) + ' Academy', siteUrl: 'https://' + slug + '.test/',
  timeZone: slug === 'pine' ? 'America/Edmonton' : 'Europe/London',
  trainingDays: [0,1,2,3,4,5,6], accent: slug === 'pine' ? '#8ee6ff' : '#c9e4d7'
});
const settings = (slug, token = secret()) => ({
  PARENT_REGISTRATION_ENABLED:'true',
  CONFIRMATION_DRAFTS:'local',
  CLUB_ID: slug + '-academy', COACH_ORIGIN: 'https://desk.' + slug + '.test',
  COACH_OWNER_EMAIL: 'owner@' + slug + '.test', COACH_OWNER_NAME: brand(slug).name + ' Owner',
  COOKIE_KEY: secret(), OWNER_SETUP_HASH: digest(token), OWNER_SETUP_UNTIL: String(Date.now() + 25*60000),
  ATTENDANCE_MODE: 'live', OWNER_APPROVED: 'true', COACH_DASHBOARD_ENABLED: 'true',
  COACH_DESK_ONLY: 'true', LEDGER_DATA_PROVIDER: 'native', LIVE_EMAIL_SENDS: 'false', LIVE_AIRTABLE_WRITES: 'false'
});
const sessionInput = () => ({
  requestId: randomUUID(), title: 'Winter skills', date: '2030-07-09', startTime: '09:30',
  endTime: '11:00', venue: 'Meadow Field', capacity: 12
});

// Adapter for an empty local SQLite file. No imported tables, owner or fixture rows.
function localStorage(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys=ON');
  let interrupt;
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  return {
    close: () => { if (db.isOpen) db.close(); }, changes,
    failOnce: pattern => { interrupt = pattern; },
    sql: {exec(sql, ...args) {
      if (interrupt?.test(sql)) { interrupt = null; throw Error('Simulated interruption'); }
      const before = changes();
      let rows = [];
      if (!args.length && !/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql)) db.exec(sql);
      else rows = db.prepare(sql).all(...args);
      return {toArray: () => rows, rowsWritten: changes() - before};
    }},
    transactionSync(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const result = fn(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  };
}
async function academy(slug, options = {}) {
  const {createStarter, default: entry, AttendanceCoordinator} = await import('../private-attendance/cloudflare/starter-worker.mjs');
  const runtime = options.built ? {worker:entry, AttendanceCoordinator} : createStarter(brand(slug));
  const token = options.token || secret();
  const env = options.env || settings(slug, token);
  const storage = options.storage || localStorage(options.filename);
  const namespace = randomUUID();
  let coordinator;
  env.ATTENDANCE_COORDINATOR = {
    idFromName: key => digest(namespace + '/' + key),
    get(id) {
      coordinator ??= new runtime.AttendanceCoordinator({id, storage}, env);
      return coordinator;
    }
  };
  const origin = env.COACH_ORIGIN;
  const fetch = request => runtime.worker.fetch(request, env);
  const request = (path, init) => fetch(new Request(origin + '/workspace/api/' + path, init));
  return {env, storage, origin, token, request, fetch, restart() { coordinator = null; },
    close: storage.close, invite: origin + '/workspace#enroll=' + token};
}

async function provision(t, slug, options) {
  const app = await academy(slug, options);
  t.after(app.close);
  assert.equal((await app.request('desk')).status,401);
  const {durableSqliteStore} = await import('../private-attendance/cloudflare/storage.mjs');
  const {initializeNativeStarter} = await import('../private-attendance/native-starter.mjs');
  const {createCoachAuth} = await import('../private-attendance/coach-auth.mjs');
  const store = durableSqliteStore(app.storage);
  const {env,origin} = app;
  const {coaches} = initializeNativeStarter({store,clubId:env.CLUB_ID,origin,ownerName:env.COACH_OWNER_NAME,
    ownerEmail:env.COACH_OWNER_EMAIL,clubSite:brand(slug).siteUrl,timeZone:brand(slug).timeZone});
  // Isolate API authorization tests. starter-browser.cjs signs in from zero via WebAuthn.
  const auth = createCoachAuth({store,coaches,origin});
  return {...app,store,auth,owner:auth.createVerifiedSession(env.COACH_OWNER_EMAIL)};
}
const api = (app, session, path, body, headers = {}) => app.request(path,{
  method:body?'POST':'GET',
  headers:{origin:app.origin,Cookie:'__Host-ss_staff='+session.token,'X-CSRF-Token':session.csrf,'Content-Type':'application/json',...headers},
  body:body?JSON.stringify(body):undefined
});
async function ok(response) {
  const r = await response;
  const body = await r.json();
  assert.equal(r.status,200,body.error);
  return body;
}

module.exports = {brand, settings, sessionInput, academy, localStorage, secret, digest, provision, api, ok};
