const test = require('node:test');
const assert = require('node:assert/strict');
const id = n => 'rec' + String(n).padStart(14, '0');
const row = (n, fields) => ({id:id(n), fields});
function fixture() {
  return {sessions:[], attendance:[], players:[],
    families:[row(1,{Family:'Fictional family', Bookings:[id(2)], Payments:[id(3)],
      'Unverified payment claims CAD':0, 'Verified family receipts CAD':160, 'Verified applied CAD':160})],
    bookings:[row(2,{'Source booking ID':'past-session-receipt:'+id(3), 'Booking reference':'HIST-Past Session - fictional',
      Family:[id(1)], 'Booking status':'Completed', 'Booking type':'Drop-in', 'Billing basis':'Historical',
      'Charge review':'Agreed', 'Charge CAD':160, 'Attendance-adjusted charge CAD':160,
      'Verified applied CAD':160, 'Balance CAD':0, 'Due now CAD':0, 'Upcoming booked CAD':0,
      'Unresolved price count':0, 'Payment Allocations':[id(4)]})],
    payments:[row(3,{Family:[id(1)], 'Payment reference':'Fictional receipt', 'Payment date':'2026-08-04',
      Method:'E-transfer', Direction:'Incoming', Verification:'Verified', 'Amount CAD':160, 'Payment Allocations':[id(4)]})],
    allocations:[row(4,{Payment:[id(3)], Booking:[id(2)], 'Amount CAD':160, 'Applied CAD':160, 'Review status':'Verified allocation'})]};
}

test('owner-classified Past Session receipts reconcile at family level without inventing attendance or dates', async () => {
  const {buildSessionBooks, unpaidSessionRows} = await import('../private-attendance/session-books.mjs');
  const data=fixture(), before=JSON.stringify(data);
  const report=buildSessionBooks(data,'2026-11-29');
  assert.equal(report.receipts[0].unapplied,0);
  const [booking]=report.rows;
  assert.deepEqual([booking.sessionLabel,booking.status,booking.familyId,booking.playerId,booking.date,
    booking.amountCharged,booking.amountPaid,booking.amountDue],['Past Session','paid',id(1),null,null,160,160,0]);
  assert.equal(booking.pastSessionReceipt,true);
  assert.deepEqual(unpaidSessionRows(report),[]);
  assert.deepEqual(buildSessionBooks(data,'2026-11-29'),report);
  assert.equal(JSON.stringify(data),before);
});

test('Past Session remains reviewable if the receipt, allocation, family, charge or historical boundaries change', async () => {
  const {buildSessionBooks}=await import('../private-attendance/session-books.mjs');
  for(const change of [
    d=>d.payments[0].fields.Verification='Pending',
    d=>d.payments[0].fields.Family=[id(9)],
    d=>d.families[0].fields.Bookings=[],
    d=>d.allocations[0].fields.Payment=[id(9)],
    d=>d.allocations[0].fields['Applied CAD']=150,
    d=>d.bookings[0].fields['Payment Allocations']=[],
    d=>d.bookings[0].fields['Charge CAD']=170,
    d=>d.bookings[0].fields.Player=[id(9)],
    d=>d.bookings[0].fields['Start date']='2026-08-04',
    d=>d.bookings[0].fields['Covered dates']='unknown',
    d=>d.bookings[0].fields.Attendance=[id(9)],
    d=>d.bookings[0].fields['Balance CAD']=-10,
    d=>d.bookings[0].fields['Fixed-price package']=true,
    d=>d.bookings.push(row(9,structuredClone(d.bookings[0].fields)))
  ]) {
    const data=fixture();change(data);
    const result=buildSessionBooks(data,'2026-11-29').rows.find(r=>r.bookingId===id(2));
    assert.equal(result.status,'review',change.toString());
    assert.equal(result.amountPaid,null,change.toString());
  }
});

test('family timeline names the Past Session classification and preserves the original receipt date', async () => {
  const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
  const data=fixture();
  const ledger=createFamilyLedger(async(table,fields,ids)=>data[table].filter(r=>ids.includes(r.id)));
  const detail=await ledger.detail(id(1));
  const payment=detail.timeline.find(r=>r.kind==='Payment');
  assert.equal(payment.date,'2026-08-04');
  assert.match(payment.details.join(' '),/\$160\.00 applied to Past Session/);
  assert.doesNotMatch(payment.details.join(' '),/Player not linked/);
  assert.equal(detail.bookings[0].dates,undefined);
});
