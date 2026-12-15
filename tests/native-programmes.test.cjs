const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {brand, localStorage, settings, sessionInput} = require('./starter-fixture.cjs');

async function fixture(t) {
  const {initializeNativeStarter} = await import('../private-attendance/native-starter.mjs');
  const {durableSqliteStore} = await import('../private-attendance/cloudflare/storage.mjs');
  const storage = localStorage(), store = durableSqliteStore(storage);
  t.after(storage.close);
  const env = settings('pine'), club = brand('pine');
  const start = () => initializeNativeStarter({
    store, clubId: env.CLUB_ID, clubSite: club.siteUrl, origin: env.COACH_ORIGIN,
    ownerEmail: env.COACH_OWNER_EMAIL, ownerName: env.COACH_OWNER_NAME, timeZone: club.timeZone
  });
  const desk = start();
  return {storage, store, start, ...desk, owner: desk.coaches.actor(env.COACH_OWNER_EMAIL)};
}

const terms = {
  title: 'Field skills', venue: 'North Field', description: 'Skills and games.\nBring water.',
  timeZone: 'Europe/London', dates: ['2030-07-09', '2030-07-10'], startTime: '09:30', endTime: '11:00',
  minAge: 7, maxAge: 12, capacity: 16, priceCents: 12550
};
const command = p => ({requestId: randomUUID(), ...(p && {id: p.id}), expectedVersion: p?.version ?? 0});
const draft = (patch = {}, p) => ({...command(p), terms: {...terms, ...patch}});
const standalone = date => ({
  ...sessionInput(), date, title: terms.title, venue: terms.venue, capacity: terms.capacity
});

test('upgrade a v1 installation without replacing its owner, manual schedule or assignments', async t => {
  const {storage, store, start, owner, coaches, createSession} = await fixture(t);
  const {session} = createSession(owner, sessionInput());
  const account = {name: 'Field Coach', email: 'field@pine.test', role: 'coach'};
  coaches.saveUser(owner, account);
  coaches.assign(owner, {email: account.email, sessionId: session.id, assigned: true});
  const coach = coaches.actor(account.email);
  const metadata = store.get('SELECT * FROM ol_import');
  // These three empty tables are the only difference from a v1 in-memory store.
  store.run('DROP TABLE academy_programme_sessions; DROP TABLE academy_programme_versions; DROP TABLE academy_programmes;');
  const before = storage.changes();
  storage.failOnce(/CREATE TABLE academy_programme_sessions/);
  assert.throws(start, /Simulated interruption/);
  assert.equal(store.get("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'academy_%'").n, 0);
  const upgraded = start();
  assert.deepEqual(upgraded.coaches.actor(owner.email), owner);
  assert.deepEqual(upgraded.roster(coach).sessions, [session]);
  assert.deepEqual(upgraded.programmes.list(owner), {programmes: []});
  assert.deepEqual(store.get('SELECT * FROM ol_import'), metadata);
  assert.equal(storage.changes(), before);
  store.run('DROP TABLE academy_programme_sessions');
  assert.throws(start, /CLUB_STORE_MISMATCH/);
});

test('the server validates all dates and times in the venue zone and protects price, capacity and ages', async t => {
  const {owner, programmes, storage, roster} = await fixture(t);
  const before = storage.changes();
  const tooMany = Array.from({length: 61}, (_, i) => new Date(Date.UTC(2030, 6, i + 1)).toISOString().slice(0, 10));
  for (const patch of [
    {timeZone: 'EST'}, {timeZone: '+04:00'}, {timeZone: 'Invalid/Zone'},
    {timeZone: 'America/New_York', dates: ['2024-03-10'], startTime: '02:30'},
    {dates: ['2024-10-27'], startTime: '01:15'}, {dates: ['2024-03-31'], startTime: '00:30', endTime: '01:30'},
    {dates: ['2030-07-09', '2030-02-29']}, {dates: [terms.dates[0], terms.dates[0]]}, {dates: tooMany},
    {dates: []}, {dates: null}, {startTime: '9:30'}, {endTime: '09:30'}, {endTime: '25:00'},
    {minAge: -1}, {maxAge: 6}, {minAge: 4.5}, {maxAge: 121}, {priceCents: 100000001},
    {priceCents: '100'}, {priceCents: -1}, {priceCents: 1.5}, {priceCents: NaN}, {capacity: 10001},
    {capacity: 1.5}, {capacity: 0}, {capacity: '12'}, {currency: 'USD'}, {programmeId: 'client supplied'},
    {title: ' '}, {venue: 'Field\n2'}, {description: ' '}, {description: '<script>'}, {description: 'x'.repeat(2001)}
  ]) assert.throws(() => programmes.save(owner, draft(patch)), {code: 'INVALID_PROGRAMME', status: 400});
  assert.equal(storage.changes(), before);
  const input = draft({title: '  Field   skills ', dates: [...terms.dates].reverse(), priceCents: 0, minAge: 7, maxAge: 7});
  const {programme} = programmes.save(owner, input);
  assert.deepEqual(programme.terms, {...terms, priceCents: 0, minAge: 7, maxAge: 7});
  programmes.publish(owner, command(programme));
  // The academy is in Edmonton. The owner chose a London venue.
  const [session] = roster(owner).sessions;
  assert.equal(session.timeZone, 'Europe/London');
  assert.equal(session.startAt, '2030-07-09T08:30:00.000Z');
});

test('immutable historical receipts cannot republish an old price, reveal a draft or undo a withdrawal', async t => {
  const {owner, programmes, roster, storage, store, start} = await fixture(t);
  const input = draft(), before = storage.changes();
  const initial = programmes.save(owner, input);
  assert.equal(initial.programme.everPublished, false);
  assert.equal(storage.changes() - before, 3);
  assert.deepEqual(roster(owner).sessions, []);
  const {id, token} = initial.programme;
  assert.equal(programmes.published(token), null);
  assert.deepEqual(programmes.save(owner, draft()), {...initial, replay: true});
  assert.throws(() => programmes.save(owner, draft({capacity: 11})), {code: 'PROGRAMME_EXISTS'});
  assert.equal(storage.changes() - before, 3);
  const publish = command(initial.programme);
  const first = programmes.publish(owner, publish);
  assert.equal(storage.changes() - before, 3 + 3 + 2 * terms.dates.length);
  assert.equal(first.programme.publishedVersion, 2);
  assert.equal(first.programme.everPublished, true);
  const view = programmes.published(token);
  assert.deepEqual(view, terms);
  assert(Object.isFrozen(view) && Object.isFrozen(view.dates));
  const edit = programmes.save(owner, draft({priceCents: 13500}, first.programme));
  assert.equal(edit.programme.version, 3);
  assert.equal(edit.programme.publishedVersion, 2);
  assert.deepEqual(start().programmes.published(token), terms);
  assert.throws(() => programmes.publish(owner, command(first.programme)), {code: 'PROGRAMME_CHANGED'});
  const priceOnly = storage.changes();
  const second = programmes.publish(owner, command(edit.programme));
  assert.equal(storage.changes() - priceOnly, 3, 'price-only revisions reuse the complete schedule');
  assert.equal(programmes.published(token).priceCents, 13500);
  const hidden = programmes.withdraw(owner, command(second.programme));
  assert.equal(hidden.programme.publishedVersion, null);
  assert.equal(hidden.programme.everPublished, true);
  assert.deepEqual(roster(owner).sessions.map(s => s.status), ['Planned', 'Planned']);
  const saved = storage.changes(), after = start().programmes;
  assert.deepEqual(after.save(owner, input), {...initial, replay: true});
  assert.deepEqual(after.publish(owner, publish), {...first, replay: true});
  assert.throws(() => after.withdraw(owner, {...command(hidden.programme), requestId: publish.requestId}),
    {code: 'PROGRAMME_REQUEST_REUSED'});
  assert.equal(after.published(token), null);
  assert.deepEqual(after.get(owner, id), hidden.programme);
  assert.equal(storage.changes(), saved);
  const restored = after.publish(owner, command(hidden.programme));
  assert.equal(restored.programme.token, token);
  assert.equal(after.published(token).priceCents, 13500);
  assert.equal(store.get('SELECT count(*) AS n FROM academy_programme_versions').n, 6);
  assert.equal(store.get('SELECT count(*) AS n FROM ol_event').n, 6);
});

test('changed dates preserve assignments and plans, and publication is atomic even after roster changes', async t => {
  const {owner, programmes, coaches, roster, storage, store, start} = await fixture(t);
  const first = programmes.publish(owner, command(programmes.save(owner, draft()).programme)).programme;
  const account = {name: 'Camp coach', email: 'coach@pine.test', role: 'coach'};
  coaches.saveUser(owner, account);
  const coach = coaches.actor(account.email);
  const original = roster(owner).sessions;
  for (const s of original) {
    assert.equal(s.programId, first.id);
    coaches.assign(owner, {email: account.email, sessionId: s.id, assigned: true});
  }
  const tasks = coaches.saveTask(coach, {sessionId: original[0].id, title: 'Check field'});
  const plan = coaches.savePlan(coach, {
    sessionId: original[1].id, expectedVersion: 0, content: {focus: 'First touch'}
  });
  const next = programmes.save(owner, draft({
    dates: ['2030-07-10', '2030-07-11'], venue: 'South field', title: 'Camp day', startTime: '09:00', capacity: 20
  }, first)).programme;
  assert.deepEqual(roster(coach).sessions, original);
  const publish = command(next);
  storage.failOnce(/INSERT INTO ol_event/);
  assert.throws(() => programmes.publish(owner, publish), /Simulated interruption/);
  const restarted = start();
  assert.deepEqual(restarted.programmes.published(first.token), first.terms);
  assert.deepEqual(restarted.roster(owner).sessions, original);
  assert.deepEqual(restarted.programmes.get(owner, first.id), next);
  const revised = restarted.programmes.publish(owner, publish).programme;
  const changed = restarted.roster(owner).sessions;
  assert.equal(changed.length, 3);
  assert.equal(changed[0].status, 'Cancelled');
  assert.equal(changed[1].location, 'South field');
  assert.equal(changed[1].capacity, 20);
  assert.equal(changed[1].startTime, '09:00');
  assert.deepEqual(changed.slice(0, 2).map(s => s.id), original.map(s => s.id));
  assert.deepEqual(roster(coach).sessions, changed.slice(0, 2));
  assert.deepEqual(coaches.tasks(coach), tasks);
  assert.deepEqual(restarted.coaches.plan(coach, changed[1].id), plan);
  assert.throws(() => programmes.get({...coach, role: 'owner'}, first.id), {code: 'OWNER_ONLY'});
  assert.throws(() => programmes.withdraw(coach, command(revised)), {code: 'OWNER_ONLY'});
  const back = programmes.save(owner, draft({}, revised)).programme;
  programmes.publish(owner, command(back));
  assert.deepEqual(roster(coach).sessions, original);
  assert.equal(roster(owner).sessions[2].status, 'Cancelled');
  assert.equal(store.get('SELECT count(*) AS n FROM ol_record').n, 3);
  assert.equal(store.get('SELECT count(*) AS n FROM coach_assignments').n, 2);
});

test('publishing never silently adopts standalone dates or another programme roster', async t => {
  const {owner, programmes, roster, createSession} = await fixture(t);
  const {session} = createSession(owner, standalone(terms.dates[1]));
  const a = programmes.save(owner, draft()).programme;
  assert.throws(() => programmes.publish(owner, command(a)), {code: 'SESSION_CONFLICT'});
  assert.equal(programmes.published(a.token), null);
  assert.deepEqual(roster(owner).sessions, [session]);
  const b = programmes.save(owner, draft({dates: [terms.dates[0]]})).programme;
  programmes.publish(owner, command(b));
  const c = programmes.save(owner, draft({dates: [terms.dates[0], '2030-07-11']})).programme;
  assert.throws(() => programmes.publish(owner, command(c)), {code: 'SESSION_CONFLICT'});
  assert.throws(() => createSession(owner, standalone(terms.dates[0])), {code: 'SESSION_CONFLICT'});
  assert.deepEqual(roster(owner).sessions.map(s => s.programId), [b.id, null]);
});
