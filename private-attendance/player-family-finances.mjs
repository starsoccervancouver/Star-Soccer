import {createHash} from 'node:crypto';
import {deny} from './coach-store.mjs';

const columns = {
  families:['Family','Bookings','Payments','Recurring Enrollments'],
  players:['Player','Family','Family reference','Bookings','Recurring Enrollments'],
  bookings:['Booking reference','Player','Family','Family reference','Payments','Payment Allocations','Charge CAD','Start date','Covered dates'],
  payments:['Payment reference','Booking reference','Family','Family reference','Players associated (not allocation)','Booking','Payment Allocations',
    'Amount CAD','Training portion CAD','Thank-you gift CAD','Direction','Verification','Payment date','Method'],
  allocations:['Payment','Booking','Amount CAD','Applied CAD','Review status'],
  enrollments:['Enrollment','Family','Player','Agreed per-session CAD','Enrollment status','Effective from','Effective until','Billing schedule']
};
const labels = {bookings:['booking','Booking reference','Charge CAD'],payments:['payment','Payment reference','Amount CAD'],
  enrollments:['enrollment','Enrollment','Agreed per-session CAD'],families:['family','Family'],players:['player','Player']};
const list = value => Array.isArray(value) ? value : [];
const sameLinks = (a,b) => Array.isArray(a ?? []) && list(a).length === b.length && new Set(list(a)).size === b.length && b.every(id => list(a).includes(id));
const single = (links,id) => sameLinks(links,[id]);
const ref = row => row?.['Family reference'];
const cents = amount => {
  if (!Number.isFinite(amount)) return null;
  const value = Math.round(amount * 100);
  return Number.isSafeInteger(value) && Math.abs(value - amount * 100) < 0.000001 ? value : null;
};
function reverseIndex(rows,field) {
  const index = new Map();
  for (const [id,fields] of rows) for (const owner of new Set(list(fields[field]))) {
    if (!index.has(owner)) index.set(owner,[]);
    index.get(owner).push(id);
  }
  return index;
}
const getIds = (index,id) => index.get(id) || [];
const normalize = fields => Object.fromEntries(Object.entries(fields).filter(([key])=>!['Family','Family reference','Applied CAD'].includes(key))
  .sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>[key,Array.isArray(value)?[...value].sort():value]));

export async function planPlayerFamilyFinances(db,{playerId,expectedFamilyId,familyId},pendingPlan,final=false) {
  const tables = Object.fromEntries(await Promise.all(Object.entries(columns).map(async ([name,fields]) => {
    const rows = await db.list(name,fields);
    return [name,new Map(rows.map(row=>[row.id,row.fields]))];
  })));
  const player = tables.players.get(playerId), destination = tables.families.get(familyId);
  if (!player) deny('PLAYER_NOT_FOUND',404);
  if (!destination || !tables.families.has(expectedFamilyId)) deny('FAMILY_NOT_FOUND',404);
  const originalFamilies = {bookings:{},payments:{},enrollments:{}};
  const originalReferences = {bookings:{},payments:{}};
  const plan = {bookings:[],payments:[],enrollments:[],originalFamilies,originalReferences,issues:[]};
  const evidence = [], issueKeys = new Set();
  function issue(table,id,reason) {
    const [kind,nameField,amountField] = labels[table], f = tables[table].get(id) || {};
    const key = [table,id,reason].join('|');
    if (issueKeys.has(key)) return;
    issueKeys.add(key);
    plan.issues.push({kind,id,reference:f[nameField] || id,reason,...(Number.isFinite(f[amountField]) && {amount:f[amountField]})});
  }
  const reverseFamilies = {bookings:reverseIndex(tables.families,'Bookings'),payments:reverseIndex(tables.families,'Payments'),
    enrollments:reverseIndex(tables.families,'Recurring Enrollments')};
  function addRow(table,id,f) {
    const household = list(f.Family)[0] || null, reverse = reverseFamilies[table];
    if (!sameLinks(f.Family,household?[household]:[]) || !sameLinks(f.Family,getIds(reverse,id))) {
      issue(table,id,'Check the family links on both sides of this record.'); return;
    }
    const previous = pendingPlan?.originalFamilies[table] || {};
    if (household === familyId && !Object.hasOwn(previous,id)) return;
    const original = Object.hasOwn(previous,id) ? previous[id] : household;
    if ((original !== null && original !== expectedFamilyId) || (household !== original && household !== familyId)) {
      issue(table,id,'This record belongs to a different family. Confirm its owner.'); return;
    }
    if (originalReferences[table]) {
      const oldRefs = pendingPlan?.originalReferences?.[table] || {};
      const now = ref(f) || null, originalRef = Object.hasOwn(oldRefs,id) ? oldRefs[id] : now;
      if (now !== originalRef && now !== pendingPlan?.familyReference) {
        issue(table,id,'The billing reference has changed since this transfer started. Check the current record.'); return;
      }
      originalReferences[table][id] = originalRef;
    }
    originalFamilies[table][id] = original;
    plan[table].push(id);
    evidence.push([table,id,normalize(f)]);
  }
  const involvedBookings = new Set();
  for (const [table,backlink] of [['bookings','Bookings'],['enrollments','Recurring Enrollments']]) {
    const forward = getIds(reverseIndex(tables[table],'Player'),playerId);
    const reverse = list(player[backlink]);
    for (const id of new Set([...forward,...reverse])) {
      const f = tables[table].get(id);
      if (table === 'bookings') involvedBookings.add(id);
      if (!f || !list(f.Player).includes(playerId) || !reverse.includes(id)) {
        issue(table,id,'Check the player link on both sides of this record.'); continue;
      }
      if (!single(f.Player,playerId)) {
        if (!single(f.Family,familyId)) issue(table,id,'This record covers more than one player. Confirm how to handle the shared record.');
        continue;
      }
      addRow(table,id,f);
    }
  }
  const allocationsByBooking = reverseIndex(tables.allocations,'Booking'), allocationsByReceipt = reverseIndex(tables.allocations,'Payment');
  const paymentsByBooking = reverseIndex(tables.payments,'Booking'), bookingsByPayment = reverseIndex(tables.bookings,'Payments');
  const receiptIds = new Set(getIds(reverseIndex(tables.payments,'Players associated (not allocation)'),playerId));
  const bookingRefs = new Set();
  const includedAllocations = new Set();
  for (const id of involvedBookings) {
    const f = tables.bookings.get(id);
    if (!f) continue;
    if (f['Booking reference']) bookingRefs.add(f['Booking reference']);
    const direct = getIds(paymentsByBooking,id), applied = getIds(allocationsByBooking,id);
    if (!sameLinks(f.Payments,direct) || !sameLinks(f['Payment Allocations'],applied)) {
      issue('bookings',id,'Check the payment and allocation links on this booking.');
    }
    for (const pid of [...direct,...list(f.Payments)]) receiptIds.add(pid);
    for (const aid of new Set([...applied,...list(f['Payment Allocations'])])) {
      const a = tables.allocations.get(aid);
      if (!a || !single(a.Booking,id) || list(a.Payment).length !== 1) {
        issue('bookings',id,'An allocation has a missing or disputed receipt or booking link.');
      }
      for (const pid of list(a?.Payment)) receiptIds.add(pid);
    }
  }
  for (const [id,p] of tables.payments) {
    if (!list(p.Family).length || single(p.Family,expectedFamilyId)) {
      if (ref(p) === 'player:'+playerId || (bookingRefs.has(p['Booking reference']) && !list(p.Booking).length &&
          !list(p['Players associated (not allocation)']).length && !getIds(allocationsByReceipt,id).length)) receiptIds.add(id);
    }
  }
  for (const id of receiptIds) {
    const p = tables.payments.get(id);
    if (!p) { issue('payments',id,'This receipt is missing. Check the booking’s payment link.'); continue; }
    const associated = list(p['Players associated (not allocation)']), direct = list(p.Booking);
    const allocationIds = getIds(allocationsByReceipt,id);
    if (!sameLinks(p.Booking,getIds(bookingsByPayment,id)) || !sameLinks(p['Payment Allocations'],allocationIds)) {
      issue('payments',id,'Check the receipt’s booking and allocation links.'); continue;
    }
    const bookingIds = new Set(direct);
    let assigned = 0, invalid = false;
    for (const aid of allocationIds) {
      const a = tables.allocations.get(aid), bid = list(a.Booking)[0], b = tables.bookings.get(bid);
      includedAllocations.add(aid);
      const amount = cents(a['Amount CAD']), applied = cents(a['Applied CAD']);
      const changingReferences = !final && pendingPlan && (Object.hasOwn(pendingPlan.originalFamilies.payments,id) || Object.hasOwn(pendingPlan.originalFamilies.bookings,bid)) && ref(b) !== ref(p);
      const signed = p.Direction === 'Refund' ? -amount : amount;
      if (!b || !single(a.Booking,bid) || !single(a.Payment,id) || !list(b['Payment Allocations']).includes(aid) ||
          a['Review status'] !== 'Verified allocation' || p.Verification !== 'Verified' || !['Incoming','Refund'].includes(p.Direction) ||
          amount === null || amount <= 0 || (applied !== signed && !(changingReferences && applied === 0))) invalid = true;
      bookingIds.add(bid); assigned += amount || 0;
    }
    if (invalid) { issue('payments',id,'Check the receipt’s allocation status, booking links and applied amounts.'); continue; }
    const playerOnly = single(p['Players associated (not allocation)'],playerId);
    if (!sameLinks(p['Players associated (not allocation)'],associated) || associated.some(pid=>pid!==playerId) ||
        [...bookingIds].some(bid=>!single(tables.bookings.get(bid)?.Player,playerId))) {
      if (!single(p.Family,familyId) || ![...bookingIds].every(bid=>single(tables.bookings.get(bid)?.Family,familyId))) {
        issue('payments',id,'This receipt includes another player or a shared booking. Confirm how the payment should be divided.');
      }
      continue;
    }
    if (!playerOnly && !bookingIds.size) {
      issue('payments',id,'Only a written reference matches. Confirm which player this receipt belongs to.'); continue;
    }
    const gross = cents(p['Amount CAD']), gift = cents(p['Thank-you gift CAD'] ?? 0);
    const training = p['Training portion CAD'] == null && gross !== null && gift !== null ? gross - gift : cents(p['Training portion CAD']);
    if (allocationIds.length && (gross === null || gift === null || training === null || assigned > training || training+gift>gross)) {
      issue('payments',id,'Check the receipt total against its training amount and allocations.'); continue;
    }
    if (!playerOnly && !single(p.Family,familyId) && (gift > 0 || allocationIds.length && assigned !== gross)) {
      issue('payments',id,'Part of this family receipt is outside the player’s allocations. Confirm who owns the remaining amount.'); continue;
    }
    addRow('payments',id,p);
  }
  for (const id of includedAllocations) evidence.push(['allocations',id,normalize(tables.allocations.get(id))]);
  // The Airtable allocation formula compares the text references on both records.
  // Any counterpart already in the destination stays there and keeps its reference.
  const required = new Set(), references = new Set();
  for (const aid of includedAllocations) {
    const a = tables.allocations.get(aid), bid = list(a.Booking)[0], pid = list(a.Payment)[0];
    const moveBooking = Object.hasOwn(originalFamilies.bookings,bid), movePayment = Object.hasOwn(originalFamilies.payments,pid);
    if (moveBooking === movePayment) continue;
    const unchanged = moveBooking ? tables.payments.get(pid) : tables.bookings.get(bid);
    if (single(unchanged?.Family,familyId) && ref(unchanged)) required.add(ref(unchanged));
  }
  for (const table of ['bookings','payments','players']) for (const [id,f] of tables[table]) {
    if (id !== playerId && single(f.Family,familyId) && !Object.hasOwn(originalFamilies[table] || {},id) && ref(f)) references.add(ref(f));
  }
  const preferred = required.size ? [...required][0] : (references.size === 1 ? [...references][0] : destination.Family) || familyId;
  plan.familyReference = pendingPlan?.familyReference || preferred;
  if (required.size>1 || (required.size && !required.has(plan.familyReference))) {
    issue('families',familyId,'The linked destination records use different billing references. Check the references on the affected bookings and receipts.');
  }
  if (final) for (const table of ['bookings','payments','enrollments']) {
    for (const id of pendingPlan[table]) {
      const f=tables[table].get(id);
      if (!Object.hasOwn(originalFamilies[table],id) || !single(f?.Family,familyId) || (table!=='enrollments' && ref(f)!==plan.familyReference)) {
        issue(table,id,'The destination family has not been confirmed for this record. Recheck the transfer.');
      }
    }
  }
  for (const ids of [plan.bookings,plan.payments,plan.enrollments]) ids.sort();
  plan.issues.sort((a,b)=>a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id) || a.reason.localeCompare(b.reason));
  evidence.sort(([t1,i1],[t2,i2])=>t1.localeCompare(t2) || i1.localeCompare(i2));
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  plan.evidenceByRecord = Object.fromEntries(evidence.map(([table,id,f])=>[table+':'+id,digest(f)]));
  plan.evidence = digest(plan.evidenceByRecord);
  return plan;
}
