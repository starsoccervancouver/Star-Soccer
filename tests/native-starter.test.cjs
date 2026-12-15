const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {brand, settings, localStorage, sessionInput} = require('./starter-fixture.cjs');

async function fixture(t, slug = 'pine') {
  const {initializeNativeStarter} = await import('../private-attendance/native-starter.mjs');
  const {durableSqliteStore} = await import('../private-attendance/cloudflare/storage.mjs');
  const storage = localStorage(), store = durableSqliteStore(storage);
  t.after(storage.close);
  const club = brand(slug), env = settings(slug);
  const config = {
    store, clubId: env.CLUB_ID, clubSite: club.siteUrl, origin: env.COACH_ORIGIN,
    ownerEmail: env.COACH_OWNER_EMAIL, ownerName: env.COACH_OWNER_NAME, timeZone: club.timeZone
  };
  return {
    config, store, storage,
    start: changes => initializeNativeStarter({...config, ...changes}),
    count: table => store.get('SELECT count(*) AS n FROM ' + table).n
  };
}

test('empty native schema and owner initialize atomically, no imported data and no restart writes', async t => {
  const {start, config, store, storage, count} = await fixture(t);
  storage.failOnce(/INSERT OR IGNORE INTO coach_users/);
  assert.throws(() => start(), /Simulated interruption/);
  assert.equal(count('sqlite_master'), 0);
  const before = storage.changes();
  const {coaches, createSession, overview} = start();
  const owner = coaches.actor(config.ownerEmail);
  assert.equal(storage.changes() - before, 3);
  assert.equal(owner.role, 'owner');
  assert.equal(count('coach_users'), 1);
  assert.deepEqual(overview().sessions, []);
  for (const table of ['ol_record', 'ol_link', 'ol_issue', 'ol_money', 'ol_finance', 'ol_event']) {
    assert.equal(count(table), 0);
  }
  const {base, schema_json} = store.get('SELECT * FROM ol_import');
  const [definition] = JSON.parse(schema_json);
  assert.equal(definition.version, 1);
  assert.equal(definition.name, 'Dated Attendance (internal)');
  assert.equal(definition.records, undefined);
  assert.equal(count('ol_catalog'), 1);
  assert.equal(store.get('SELECT source_id FROM ol_catalog').source_id, definition.id);

  const input = sessionInput(), {session, replay} = createSession(owner, input);
  assert.equal(replay, false);
  assert.equal(storage.changes() - before, 5);
  assert.match(session.id, /^rec[A-Za-z0-9]{14}$/);
  assert.equal(session.startAt, '2030-07-09T15:30:00.000Z');
  assert.equal(session.endAt, '2030-07-09T17:00:00.000Z');
  assert.equal(session.capacity, input.capacity);
  const {nativeId} = await import('../private-attendance/native-ledger-schema.mjs');
  const record = store.get('SELECT * FROM ol_record');
  assert.equal(record.id, nativeId(base, definition.id, session.id));
  assert.equal(record.day, input.date);
  const evidence = JSON.parse(record.evidence);
  assert.deepEqual(Object.keys(evidence).sort(), definition.fields.map(f => f.id).sort());
  assert.equal(evidence[definition.primaryFieldId], input.title);
  const event = store.get('SELECT * FROM ol_event');
  assert.equal(event.record, record.id);
  assert.equal(event.actor, owner.email);
  assert.equal(event.action, 'session-created');
  const restarted = start();
  assert.deepEqual(restarted.roster(owner).sessions, [session]);
  assert.equal(restarted.createSession(owner, input).replay, true);
  assert.equal(storage.changes() - before, 5);

  // SQLite total_changes excludes indexes. Count the indexes that each insert
  // maintains separately, without treating this as Cloudflare billing data.
  const indexes = names => names.reduce((sum, name) => sum + store.all('PRAGMA index_list(' + name + ')').length, 0);
  assert.equal(indexes(['ol_import', 'ol_catalog', 'coach_users']), 4);
  assert.equal(indexes(['ol_record', 'ol_event']), 5);
});

test('no takeover of existing stores, partial schemas, foreign owners or changed club identities', async t => {
  const {start, store, storage, config, count} = await fixture(t);
  for (const key of ['clubId', 'origin', 'clubSite', 'timeZone', 'ownerName', 'ownerEmail']) {
    assert.throws(() => start({[key]: undefined}), /INVALID_CLUB_CONFIGURATION/);
  }
  for (const invalid of [{origin: 'http://desk.pine.test'}, {origin: 'https://user@desk.pine.test'},
    {clubId: 'not/a/slug'}, {timeZone: 'Invalid/Region'}, {ownerName: ' '}, {ownerEmail: 'invalid'}]) {
    assert.throws(() => start(invalid), /INVALID_CLUB_CONFIGURATION/);
  }
  assert.equal(count('sqlite_master'), 0);
  const old = await fixture(t);
  old.store.run('CREATE TABLE existing_store (id TEXT PRIMARY KEY)');
  assert.throws(() => old.start(), /CLUB_STORE_MISMATCH/);
  assert.equal(old.count("sqlite_master WHERE name='ol_import'"), 0);

  start();
  for (const change of [{clubId: 'another-club'}, {origin: 'https://other.pine.test'},
    {ownerEmail: 'replacement@pine.test'}, {clubSite: 'https://another.test/'}, {timeZone: 'Europe/London'}]) {
    assert.throws(() => start(change), /CLUB_STORE_MISMATCH/);
  }
  assert.equal(storage.changes(), 3);
  assert.equal(store.get('SELECT email FROM coach_users').email, config.ownerEmail);
  store.run('DELETE FROM coach_users');
  assert.throws(() => start(), /CLUB_STORE_MISMATCH/);
  assert.equal(count('coach_users'), 0);
  const foreign = await fixture(t);
  foreign.start();
  foreign.store.run("UPDATE ol_import SET schema_json='[]'");
  assert.throws(() => foreign.start(), /CLUB_STORE_MISMATCH/);
});

test('scoped rosters and owner-only commands keep two clubs and their staff separate', async t => {
  const a = await fixture(t), b = await fixture(t, 'cedar');
  const pine = a.start(), cedar = b.start();
  const owner = pine.coaches.actor(a.config.ownerEmail);
  const other = cedar.coaches.actor(b.config.ownerEmail);
  const input = sessionInput();
  const first = pine.createSession(owner, input).session;
  assert.deepEqual(cedar.roster(other).sessions, []);
  assert.throws(() => cedar.createSession(owner, input), {code: 'ACCOUNT_NOT_ACTIVE'});
  assert.throws(() => cedar.roster(owner), {code: 'ACCOUNT_NOT_ACTIVE'});
  const second = cedar.createSession(other, input).session;
  assert.notEqual(first.id, second.id);
  assert.equal(second.startAt, '2030-07-09T08:30:00.000Z');
  assert.equal(cedar.coaches.canSession(other, first.id), false);
  assert.equal(pine.coaches.canSession(owner, second.id), false);
  const staff = {email: 'coach@pine.test', name: 'Field Coach', role: 'coach'};
  pine.coaches.saveUser(owner, staff);
  const coach = pine.coaches.actor(staff.email);
  assert.throws(() => pine.createSession({...coach, role: 'owner'}, input), {code: 'OWNER_ONLY'});
  assert.deepEqual(pine.roster(coach).sessions, []);
  pine.coaches.assign(owner, {email: staff.email, sessionId: first.id, assigned: true});
  pine.createSession(owner, {...input, requestId: randomUUID(), date: '2030-07-10'});
  assert.deepEqual(a.start().roster(coach).sessions, [first]);
  assert.equal(b.count('ol_record'), 1);
  assert.equal(b.count('coach_assignments'), 0);
  pine.coaches.saveUser(owner, {...staff, active: false, expectedVersion: 1});
  assert.throws(() => pine.roster(coach), {code: 'ACCOUNT_NOT_ACTIVE'});
});

test('invalid dates, daylight-saving gaps and folds, malformed data and client-supplied IDs never write', async t => {
  const {start, storage, config} = await fixture(t);
  // Historical clock transitions keep these checks independent of future timezone legislation.
  const {coaches, createSession} = start({timeZone: 'America/New_York'}), owner = coaches.actor(config.ownerEmail);
  const input = sessionInput(), before = storage.changes();
  for (const change of [
    {date: '2030-02-29'}, {date: '2024-03-10', startTime: '02:15'}, {date: '2024-11-03', startTime: '01:30'},
    {startTime: '11:00'}, {endTime: '24:00'}, {startTime: '09:60'}, {endTime: '09:00'}, {date: 'not a date'},
    {title: '  '}, {title: '<script>'}, {venue: 'Bad\nvalue'}, {capacity: -1}, {capacity: 0},
    {capacity: '12'}, {capacity: 10001}, {capacity: 1.5}, {requestId: 'x'}, {id: 'rec12345678901234'},
    {clubId: 'cedar'}, {price: 1}, {status: 'Confirmed'}, {timeZone: 'GMT'}, {owner: true}
  ]) {
    assert.throws(() => createSession(owner, {...input, ...change}), {code: 'INVALID_SESSION', status: 400});
  }
  assert.equal(storage.changes(), before);
});

test('an interrupted write rolls back and retry, response loss and new browser IDs create one dated session', async t => {
  const {start, storage, config, count} = await fixture(t);
  const {coaches, createSession} = start(), owner = coaches.actor(config.ownerEmail);
  const input = sessionInput(), before = storage.changes();
  storage.failOnce(/INSERT INTO ol_event/);
  assert.throws(() => createSession(owner, input), /Simulated interruption/);
  assert.equal(count('ol_record'), 0);
  assert.equal(count('ol_event'), 0);
  // total_changes still reports the rolled-back attempt as one statement-level change.
  assert.equal(storage.changes() - before, 1);
  const result = start().createSession(owner, input);
  assert.equal(result.replay, false);
  const retry = start().createSession;
  const attempts = await Promise.all([input, {...input, requestId: randomUUID()},
    {...input, title: '  WINTER   SKILLS ', venue: 'meadow field', requestId: randomUUID()}]
    .map(data => Promise.resolve().then(() => retry(owner, data))));
  for (const replay of attempts) assert.deepEqual(replay, {...result, replay: true});
  assert.throws(() => retry(owner, {...input, date: '2030-07-10'}), {code: 'SESSION_REQUEST_REUSED', status: 409});
  assert.throws(() => retry(owner, {...input, capacity: 14, requestId: randomUUID()}), {code: 'SESSION_CONFLICT', status: 409});
  assert.equal(count('ol_record'), 1);
  assert.equal(count('ol_event'), 1);
  assert.equal(storage.changes() - before, 3);
});
