// Exercise the actual native schema and its synchronous SQLite adapter, offline.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {brand, settings, localStorage, secret} from '../tests/starter-fixture.cjs';
import {durableSqliteStore} from './cloudflare/storage.mjs';
import {initializeNativeStarter} from './native-starter.mjs';
import {createBackup, restoreHandler} from './native-backup.mjs';
import {ledger} from './pine-ledger.mjs';

function build(t, slug = 'pine') {
  const env = settings(slug), club = brand(slug), storage = localStorage();
  t.after(storage.close);
  const store = durableSqliteStore(storage);
  const config = {clubId: env.CLUB_ID, clubSite: club.siteUrl, timeZone: club.timeZone, origin: env.COACH_ORIGIN,
    ownerEmail: env.COACH_OWNER_EMAIL, ownerName: env.COACH_OWNER_NAME, clock: () => new Date('2029-01-01T12:00:00Z')};
  const desk = initializeNativeStarter({...config, store});
  const owner = desk.coaches.actor(config.ownerEmail);
  const terms = {title: 'Meadow skills', description: 'Games', venue: 'Meadow Field', timeZone: club.timeZone,
    dates: ['2030-07-09','2030-07-11'], startTime: '09:30', endTime: '11:00', minAge: 7, maxAge: 12,
    priceCents: 9050, capacity: 8};
  const draft = desk.programmes.save(owner, {requestId: randomUUID(), expectedVersion: 0, terms}).programme;
  const camp = desk.programmes.publish(owner, {id: draft.id, expectedVersion: draft.version, requestId: randomUUID()}).programme;
  function book(player = 'Alex Vale', email = 'jamie@pine.test') {
    const requestId = randomUUID();
    const result = desk.registrations.submit(camp.token, {requestId, version: camp.version, guardian: 'Jamie Vale',
      email, player, birthDate: '2020-07-07', consent: 'yes'});
    assert.equal(result.status, 'confirmed');
    return requestId;
  }
  return {store, storage, club, config, desk, owner, book, programmeId: camp.id};
}

const success = {id: 'pi_PineTest1', status: 'succeeded', amount: 9050, amount_received: 9050, livemode: false, currency: 'cad'};

test('Pine records one full receipt and one delivery across replay, restart and native backup restore', async t => {
  const {store, storage, config, club, book, desk, owner, programmeId} = build(t);
  const core = ledger(store), command = book(), order = core.open(command);
  const {token, bookingId} = order;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual(order, {token, bookingId, player: 'Alex Vale', to: 'jamie@pine.test', amountCents: 9050,
    title: 'Meadow skills', dates: ['2030-07-09','2030-07-11'], venue: 'Meadow Field', startTime: '09:30',
    endTime: '11:00', timeZone: club.timeZone, paid: false, sent: false, intentId: null, receiptId: null});
  assert.deepEqual(ledger(store).open(command), order);
  assert.deepEqual(core.unsent(), []);
  const bound = core.bind(token, success.id);
  assert.deepEqual(core.bind(token, success.id), bound);
  storage.failOnce(/INSERT INTO ol_event/);
  assert.throws(() => core.settle(token, success), /Simulated interruption/);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM booking_payments').n, 0);
  const paid = core.settle(token, success);
  assert.equal(paid.paid, true);
  assert.equal(paid.sent, false);
  assert.deepEqual(ledger(store).unsent(), [token]);
  const receipt = desk.payments.details(owner, {programmeId, bookingId});
  assert.equal(receipt.dueCents, 0);
  assert.equal(receipt.payments.length, 1);
  assert.equal(receipt.payments[0].method, 'stripe-test');
  assert.equal(receipt.payments[0].id, paid.receiptId);
  const delivered = ledger(store).sent(token), changes = storage.changes();
  assert.equal(delivered.sent, true);
  assert.deepEqual(core.unsent(), []);
  assert.deepEqual(core.settle(token, success), delivered);
  assert.deepEqual(core.sent(token), delivered);
  assert.equal(storage.changes(), changes);
  const events = JSON.stringify(store.all('SELECT * FROM ol_event'));
  for (const field of [order.player, order.to, token, command, '2020-07-07', 'Jamie Vale']) assert.ok(!events.includes(field));

  const key = secret(), bytes = await createBackup({store, key});
  const copy = localStorage(), restored = durableSqliteStore(copy);
  t.after(copy.close);
  const restore = restoreHandler({store: restored, identity: config, club, checkSetup: () => {}, env: {
    ACADEMY_BACKUP_KEY: key, RESTORE_SHA256: createHash('sha256').update(bytes).digest('hex'),
    RESTORE_UNTIL: String(Date.now()+60000)}});
  const response = await restore(new Request(config.origin + '/workspace/api/recovery/restore', {
    method: 'POST', body: bytes, headers: {origin: config.origin, 'content-type': 'application/octet-stream'}}));
  assert.equal(response.status, 200);
  assert.deepEqual(ledger(restored).read(token), delivered);
  assert.deepEqual(ledger(restored).unsent(), []);
});

test('Pine rejects unbound, mismatched and non-test payments, reused IDs and premature delivery', t => {
  const {store, book} = build(t);
  const core = ledger(store), {token} = core.open(book()), sibling = core.open(book('Sam Vale'));
  assert.throws(() => core.open(randomUUID()));
  assert.throws(() => core.read('0'.repeat(64)));
  assert.throws(() => core.bind(token, success.id + '_secret_hidden'));
  assert.throws(() => core.settle(token, success));
  core.bind(token, success.id);
  assert.throws(() => core.bind(token, 'pi_Other'));
  assert.throws(() => core.bind(sibling.token, success.id));
  assert.throws(() => core.sent(token));
  for (const invalid of [{status: 'requires_payment_method'}, {id: 'pi_Other'}, {livemode: true}, {livemode: undefined},
    {amount: 9049}, {currency: 'usd'}, {amount_received: 9000}]) {
    assert.throws(() => core.settle(token, {...success, ...invalid}));
  }
  assert.deepEqual(core.unsent(), []);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM booking_payments').n, 0);
  assert.equal(core.read(token).paid, false);
});

test('Pine rejects other academies, real domains, altered recipients and existing partial balances', t => {
  assert.throws(() => ledger(build(t, 'lake').store));
  const {store, book} = build(t), core = ledger(store);
  const external = book('Alex Vale', 'jamie@example.org');
  assert.throws(() => core.open(external));
  const order = core.open(book('Sam Vale'));
  core.bind(order.token, success.id);
  store.run("UPDATE camp_families SET email='other@pine.test' WHERE email='jamie@pine.test'");
  assert.throws(() => core.settle(order.token, success));
  store.run("UPDATE camp_families SET email='jamie@pine.test' WHERE email='other@pine.test'");
  store.run("INSERT INTO booking_payments VALUES(?,?,10,'cash',?)", 'rec0123456789abcd', order.bookingId, new Date().toISOString());
  assert.throws(() => core.settle(order.token, success));
  assert.deepEqual(core.unsent(), []);
});

// Real Request/Response and native SQLite, with controllable provider and SMTP boundaries.
async function checkoutFixture(t) {
  const {createCheckout} = await import('./pine-checkout.mjs');
  const {store, book, club, config: {origin}} = build(t);
  const command = book(), core = ledger(store), attempted = [], delivered = [], operations = [];
  let paid = false, offline = true;
  const provider = {
    source: 'Local fixture',
    async create(b) {
      operations.push(['create', b.bookingId, b.amountCents]);
      return success.id;
    },
    async retrieve(b) {
      operations.push(['retrieve', b.intentId, paid]);
      return {object: 'payment_intent', ...success, ...(paid ? {} : {status: 'requires_payment_method', amount_received: 0})};
    },
    async confirm(b, choice) {
      operations.push(['confirm', b.intentId, choice]);
      paid = true;
      return 'succeeded';
    }
  };
  const mailbox = {
    async send(message) {
      attempted.push(message);
      if (offline) throw Error('Simulated SMTP outage');
      delivered.push(message);
    }
  };
  const restart = () => createCheckout(store, {provider, mailbox}, club, origin);
  const checkout = restart(), page = checkout.open(command);
  assert.ok(page instanceof Response);
  assert.equal(page.ok, true);
  const order = core.open(command);
  assert.ok((await page.text()).includes(order.token));
  const request = (fields = {}, from = origin) => new Request(origin + '/pine/pay', {
    method: 'POST', headers: {origin: from}, body: new URLSearchParams({token: order.token, choice: 'visa', ...fields})
  });
  return {store, checkout, order, request, restart, core, attempted, delivered, operations, reconnect() { offline = false; }};
}

test('Pine commits a verified payment through SMTP failure and retries one confirmation after restart', async t => {
  const {store, checkout, order, request, restart, core, attempted, delivered, operations, reconnect} = await checkoutFixture(t);
  const {token, bookingId, amountCents} = order;
  const response = await checkout.pay(request());
  assert.equal(response.status, 200);
  const pending = await response.text();
  assert.match(pending, /data-outcome="paid"/);
  assert.match(pending, /queued for delivery/i);
  const paid = core.read(token);
  assert.equal(paid.paid, true);
  assert.equal(paid.sent, false);
  assert.deepEqual(core.unsent(), [token]);
  assert.equal(delivered.length, 0);
  assert.equal(attempted.length, 1);
  assert.equal(attempted[0].id, paid.receiptId);
  assert.deepEqual(operations.at(-1), ['retrieve', success.id, true]);
  reconnect();
  const restarted = restart();
  await Promise.all([restarted.drain(), restarted.drain()]);
  assert.deepEqual(core.read(token), {...paid, sent: true});
  assert.deepEqual(core.unsent(), []);
  await restarted.drain();
  const replay = await restarted.pay(request());
  assert.equal(replay.status, 200);
  const confirmed = await replay.text();
  assert.match(confirmed, /data-outcome="paid"/);
  assert.doesNotMatch(confirmed, /queued for delivery|<form/i);
  await restart().drain();
  assert.equal(attempted.length, 2);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].id, attempted[0].id);
  assert.equal(delivered[0].to, order.to);
  assert.equal(delivered[0].amountCents, amountCents);
  assert.deepEqual(operations.filter(([op]) => op === 'create'), [['create', bookingId, amountCents]]);
  assert.deepEqual(operations.filter(([op]) => op === 'confirm'), [['confirm', success.id, 'visa']]);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM booking_payments').n, 1);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM ol_event WHERE action='pine-confirmation-sent'").n, 1);
});

test('Pine rejects invalid or cross-origin card forms before calling a provider or sending mail', async t => {
  const {checkout, request, order, core, attempted, operations} = await checkoutFixture(t);
  for (const form of [request({choice: 'unrecognized'}), request({token: 'invalid'}),
    request({amount: '1'}), request({}, 'https://other.pine.test')]) {
    const response = await checkout.pay(form);
    assert.ok(response.status >= 400 && response.status < 500);
  }
  assert.deepEqual(operations, []);
  assert.deepEqual(attempted, []);
  assert.deepEqual(core.read(order.token), order);
  assert.deepEqual(core.unsent(), []);
});
