// One offline payment belongs to one accepted package, regardless of how
// many attendance dates it covers. Corrections append a void and retain the
// original record. Nothing here contacts a payment or mail provider.
import {randomBytes} from 'node:crypto';
import {deny} from './coach-store.mjs';
import {canonical,digest} from './native-ledger-schema.mjs';
import {academyAccess} from './native-access.mjs';

export function initializePayments(store,tables) {
  const payments=tables.has('booking_payments'), voids=tables.has('booking_payment_voids');
  if (payments!==voids) throw Error('CLUB_STORE_MISMATCH');
  if (payments) return;
  // Missing tables after a previous payment must never reset a balance.
  if (store.get("SELECT 1 FROM ol_event WHERE key GLOB 'payment:*' LIMIT 1")) throw Error('CLUB_STORE_MISMATCH');
  store.run(`
    CREATE TABLE booking_payments (
      id TEXT PRIMARY KEY,
      booking TEXT NOT NULL REFERENCES camp_bookings(id),
      amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 100000000),
      method TEXT NOT NULL CHECK(method IN ('cash','e-transfer')),
      recorded_at TEXT NOT NULL,
      UNIQUE(booking,id)
    );
    CREATE TABLE booking_payment_voids (
      payment TEXT PRIMARY KEY,
      booking TEXT NOT NULL,
      voided_at TEXT NOT NULL,
      reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 200),
      FOREIGN KEY(booking,payment) REFERENCES booking_payments(booking,id)
    );
  `);
}

const invalid=()=>deny('INVALID_PAYMENT',400);
const missing=()=>deny('PAYMENT_NOT_FOUND',404);
const changed=()=>deny('PAYMENT_CHANGED',409);
const unavailable=()=>deny('PAYMENT_UNAVAILABLE',409);
const id=v=>typeof v==='string' && /^rec[a-z0-9]{14}$/.test(v);
const exact=(input,keys)=>input && typeof input==='object' && !Array.isArray(input) &&
  Object.keys(input).length===keys.length && keys.every(key=>Object.hasOwn(input,key));
const identifiers=['programmeId','bookingId'];
const command=[...identifiers,'expectedVersion','requestId'];

// Count every committed operation, including voids, so a balance that
// returns to its earlier value cannot make a stale form valid again.
const summary=`SELECT b.id,b.price_cents,json_extract(v.terms,'$.priceCents') AS agreed,
    COUNT(p.id)+COUNT(x.payment) AS version,
    COALESCE(SUM(CASE WHEN x.payment IS NULL THEN p.amount_cents ELSE 0 END),0) AS paidCents
  FROM camp_bookings b
  JOIN camp_registration_requests r ON r.id=b.request AND r.programme=b.programme AND r.status='confirmed'
  JOIN academy_programme_versions v ON v.programme=b.programme AND v.version=r.version AND v.published_version=v.version
  JOIN camp_players child ON child.id=b.player
  LEFT JOIN booking_payments p ON p.booking=b.id
  LEFT JOIN booking_payment_voids x ON x.payment=p.id AND x.booking=b.id`;

function balance(row) {
  if (!row) missing();
  const {price_cents:price,paidCents,version}=row;
  if (!Number.isSafeInteger(price) || price<0 || price>100000000 || row.agreed!==price ||
      !Number.isSafeInteger(paidCents) || paidCents<0 || paidCents>price) unavailable();
  return {version,paidCents,dueCents:price-paidCents};
}

export function createNativePayments({store,coaches,clock=()=>new Date()}) {
  function booking({programmeId,bookingId}) {
    if (!id(programmeId) || !id(bookingId)) missing();
    const row=store.get(summary+' WHERE b.id=? AND b.programme=? GROUP BY b.id',bookingId,programmeId);
    const totals=balance(row);
    return {programmeId,bookingId,priceCents:row.price_cents,...totals};
  }
  function history(current) {
    const rows=store.all(`SELECT p.id,p.method,p.amount_cents AS amountCents,p.recorded_at AS recordedAt,
        x.voided_at AS voidedAt,x.reason
      FROM booking_payments p LEFT JOIN booking_payment_voids x ON x.payment=p.id AND x.booking=p.booking
      WHERE p.booking=? ORDER BY p.rowid DESC`,current.bookingId);
    return {...current,payments:rows.map(({voidedAt,reason,...p})=>voidedAt?{...p,voidedAt,reason}:p)};
  }

  function change(actor,input,voiding) {
    return store.transaction(()=>{
      const currentUser=academyAccess(coaches,actor,voiding?'owner':'manage');
      if (!exact(input,[...command,...(voiding?['paymentId','reason']:['amountCents','method'])])) invalid();
      const {programmeId,bookingId,requestId,expectedVersion,amountCents,method}=input;
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion<0 ||
          typeof requestId!=='string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) invalid();
      let reason;
      if (voiding) {
        if (!id(input.paymentId)) missing();
        if (typeof input.reason!=='string' || !input.reason.trim() || input.reason.length>200 ||
            /[\p{C}\u2028\u2029<>]/u.test(input.reason)) deny('INVALID_VOID_REASON',400);
        reason=input.reason.trim();
      } else if (!['cash','e-transfer'].includes(method) || !Number.isSafeInteger(amountCents) ||
                 amountCents<1 || amountCents>100000000) invalid();

      const current=booking(input);
      const key='payment:'+requestId.toLowerCase();
      const action=voiding?'payment-voided':'payment-recorded';
      const fingerprint=digest(canonical([action,programmeId,bookingId,expectedVersion,
        ...(voiding?[input.paymentId,reason]:[method,amountCents])]));
      const previous=store.get('SELECT actor,payload FROM ol_event WHERE key=?',key);
      if (previous) {
        if (previous.actor!==currentUser.email || JSON.parse(previous.payload).fingerprint!==fingerprint)
          deny('PAYMENT_REQUEST_REUSED',409);
        // A late retry must not replace a newer balance with a stale receipt.
        return {...history(current),replay:true};
      }
      if (expectedVersion!==current.version) changed();
      const at=clock().toISOString();
      const paymentId=voiding?input.paymentId:'rec'+randomBytes(7).toString('hex');
      if (voiding) {
        const prior=store.get(`SELECT x.payment AS voided FROM booking_payments p
          LEFT JOIN booking_payment_voids x ON x.payment=p.id WHERE p.id=? AND p.booking=?`,paymentId,bookingId);
        if (!prior) missing();
        if (prior.voided) changed();
        store.run('INSERT INTO booking_payment_voids(payment,booking,voided_at,reason) VALUES(?,?,?,?)',
          paymentId,bookingId,at,reason);
      } else {
        if (amountCents>current.dueCents) deny('PAYMENT_EXCEEDS_BALANCE',409);
        store.run('INSERT INTO booking_payments(id,booking,amount_cents,method,recorded_at) VALUES(?,?,?,?,?)',
          paymentId,bookingId,amountCents,method,at);
      }
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,currentUser.email,action,at,paymentId,
        JSON.stringify({bookingId,fingerprint,version:current.version+1}));
      return {...history(booking(input)),replay:false};
    });
  }

  return Object.freeze({
    details(actor,input) {
      academyAccess(coaches,actor,'manage');
      if (!exact(input,identifiers)) invalid();
      return history(booking(input));
    },
    record:(actor,input)=>change(actor,input,false),
    void:(actor,input)=>change(actor,input,true),
    withBalances(actor,programmeId,result) {
      academyAccess(coaches,actor,'manage');
      if (!id(programmeId)) missing();
      if (!result.registrations.some(r=>r.status==='confirmed')) return result;
      const rows=store.all(summary+' WHERE b.programme=? GROUP BY b.id',programmeId);
      const byId=new Map(rows.map(row=>[row.id,row]));
      for (const row of result.registrations) {
        if (row.status==='confirmed') row.balance=balance(byId.get(row.bookingId));
      }
      return result;
    },
    // Internal-only input for an unfinished confirmation. Never expose this
    // function as a staff or public route.
    balanceForBooking(bookingId) {
      if (!id(bookingId)) missing();
      return balance(store.get(summary+' WHERE b.id=? GROUP BY b.id',bookingId));
    }
  });
}
