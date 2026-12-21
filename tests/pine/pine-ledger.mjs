// Private adapter for the isolated Pine fixture. Never serialize its return value
// directly to a browser. The public view and the test mailbox use different fields.
import {createHash, createHmac, randomBytes} from 'node:crypto';
import {registrationRecipientMatches} from './native-registrations.mjs';

const fail = () => { throw Error('PINE_CHECKOUT_UNAVAILABLE'); };
const validIntent = id => typeof id === 'string' && /^pi_[A-Za-z0-9]{1,240}$/.test(id);
const checkoutKey = token => 'pine-checkout:' + createHash('sha256').update(token).digest('hex');
const intentPrefix = 'pine-intent:';

export function ledger(store) {
  if (!store.get("SELECT 1 FROM coach_users WHERE role='owner' AND active=1 AND email='owner@pine.test'")) fail();

  // A retry after restart or restore can recover the same capability without
  // retaining a bearer token in the event log. The prefix separates this use
  // of the installation key from its registration signatures.
  function tokenFor(bookingId) {
    const key = store.get('SELECT secret FROM camp_registration_key WHERE id=1');
    if (!key) fail();
    return createHmac('sha256', key.secret).update('pine-checkout-v1/' + bookingId).digest('hex');
  }

  function append(key, action, record, payload = {}, at = new Date().toISOString()) {
    store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',
      key, 'stripe-test', action, at, record, JSON.stringify(payload));
  }

  function load(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) fail();
    const row = store.get(`SELECT b.id AS bookingId, b.price_cents AS amountCents, v.terms,
        r.version, r.signature, p.name AS player, p.name_key, p.identity_key AS identity,
        f.email, f.guardian, k.secret, a.token
      FROM ol_event e JOIN camp_bookings b ON b.id=e.record
      JOIN camp_registration_requests r ON r.id=b.request AND r.programme=b.programme AND r.status='confirmed'
      JOIN academy_programmes a ON a.id=r.programme
      JOIN academy_programme_versions v ON v.programme=r.programme AND v.version=r.version AND v.published_version=v.version
      JOIN camp_registration_key k ON k.id=1
      JOIN camp_players p ON p.id=b.player JOIN camp_families f ON f.id=p.family
      JOIN ol_event orig ON orig.key='registration:'||r.id AND orig.actor='parent' AND orig.record=r.id
      WHERE e.key=? AND e.action='pine-checkout-opened' AND e.actor='stripe-test'`, checkoutKey(token));
    if (!row || tokenFor(row.bookingId) !== token || !/^[^@\s]+@pine\.test$/.test(row.email)
        || !registrationRecipientMatches(row)) fail();
    const {bookingId, amountCents, player, email: to} = row;
    const {title, dates, venue, startTime, endTime, timeZone, priceCents} = JSON.parse(row.terms);
    if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 99999999 || priceCents !== amountCents) fail();

    const intents = store.all(`SELECT key FROM ol_event
      WHERE record=? AND actor='stripe-test' AND action='pine-intent-bound'`, bookingId);
    const intentId = intents.length ? intents[0].key.slice(intentPrefix.length) : null;
    if (intents.length > 1 || (intents.length && (!validIntent(intentId) || intents[0].key !== intentPrefix + intentId))) fail();

    // This test checkout takes one full payment. Any cash entry, partial
    // receipt or void requires reconciliation before accepting a card.
    const payments = store.all(`SELECT p.id, p.method, p.amount_cents, x.payment AS voided
      FROM booking_payments p LEFT JOIN booking_payment_voids x ON x.payment=p.id WHERE p.booking=?`, bookingId);
    const receipt = intentId && store.get(`SELECT record FROM ol_event WHERE key=? AND actor='stripe-test'
      AND action='payment-recorded' AND json_extract(payload,'$.bookingId')=?`, 'payment:' + intentId, bookingId);
    const receiptId = receipt?.record ?? null;
    if (payments.length !== (receiptId ? 1 : 0) || (receiptId &&
        (payments[0].id !== receiptId || payments[0].method !== 'stripe-test' ||
         payments[0].amount_cents !== amountCents || payments[0].voided))) fail();
    const sent = !!store.get(`SELECT 1 FROM ol_event WHERE key=? AND record=? AND actor='stripe-test'
      AND action='pine-confirmation-sent'`, 'pine-sent:' + bookingId, bookingId);
    if (sent && !receiptId) fail();
    return {bookingId, token, amountCents, player, to, title, dates, venue, startTime, endTime, timeZone,
      paid: !!receiptId, intentId, sent, receiptId};
  }

  const atomic = work => (...args) => store.transaction(() => work(...args));
  return Object.freeze({
    open: atomic(command => {
      if (typeof command !== 'string') fail();
      const booking = store.get(`SELECT b.id FROM camp_bookings b JOIN camp_registration_requests r
        ON b.request=r.id WHERE r.command=? AND r.status='confirmed'`, command.toLowerCase());
      if (!booking) fail();
      const token = tokenFor(booking.id), key = checkoutKey(token);
      if (!store.get('SELECT 1 FROM ol_event WHERE key=?', key)) append(key, 'pine-checkout-opened', booking.id);
      return load(token);
    }),
    read: atomic(load),
    bind: atomic((token, intentId) => {
      const order = load(token);
      if (!validIntent(intentId) || (order.intentId && order.intentId !== intentId)) fail();
      if (order.intentId) return order;
      // The event key is globally unique, including across different bookings.
      if (store.get('SELECT 1 FROM ol_event WHERE key=?', intentPrefix + intentId)) fail();
      append(intentPrefix + intentId, 'pine-intent-bound', order.bookingId);
      return load(token);
    }),
    settle: atomic((token, verifiedIntent) => {
      // The caller retrieves this object server-side. A redirect or browser
      // assertion never constitutes evidence of payment.
      const order = load(token);
      const {bookingId, amountCents, intentId} = order;
      if (!intentId || verifiedIntent?.id !== intentId || verifiedIntent.status !== 'succeeded' ||
          verifiedIntent.livemode !== false || verifiedIntent.currency !== 'cad' ||
          verifiedIntent.amount !== amountCents || verifiedIntent.amount_received !== amountCents) fail();
      if (order.paid) return order;
      const receiptId = 'rec' + randomBytes(7).toString('hex'), at = new Date().toISOString();
      store.run('INSERT INTO booking_payments(id,booking,amount_cents,method,recorded_at) VALUES(?,?,?,?,?)',
        receiptId, bookingId, amountCents, 'stripe-test', at);
      append('payment:' + intentId, 'payment-recorded', receiptId, {bookingId, version: 1}, at);
      return load(token);
    }),
    sent: atomic(token => {
      const order = load(token);
      if (!order.paid) fail();
      if (order.sent) return order;
      append('pine-sent:' + order.bookingId, 'pine-confirmation-sent', order.bookingId);
      return load(token);
    }),
    unsent: atomic(() => store.all(`SELECT p.booking FROM booking_payments p
      JOIN ol_event e ON e.record=p.id AND e.actor='stripe-test' AND e.action='payment-recorded'
      WHERE p.method='stripe-test' AND NOT EXISTS(SELECT 1 FROM booking_payment_voids x WHERE x.payment=p.id)
        AND NOT EXISTS(SELECT 1 FROM ol_event s WHERE s.key='pine-sent:'||p.booking)
      ORDER BY p.rowid`).map(row => tokenFor(row.booking)))
  });
}
