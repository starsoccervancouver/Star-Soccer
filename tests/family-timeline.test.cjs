const test=require('node:test');
const assert=require('node:assert/strict');
test('a family receipt identifies sibling bookings and the exact source message',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const id=n=>'rec'+String(n).padStart(14,'0');
 const row=(n,fields)=>({id:id(n),fields:{Family:[id(1)],...fields}});
 const data={families:[row(1,{Players:[id(2),id(3)],Bookings:[id(4),id(5)],Payments:[id(6)]})],
  players:[row(2,{Player:'A'}),row(3,{Player:'B'})],
  bookings:[row(4,{Player:[id(2)],'Booking reference':'First'}),row(5,{Player:[id(3)],'Booking reference':'Second'})],
  payments:[row(6,{'Payment Allocations':[id(7),id(8)],'Amount CAD':120,'Evidence reference':'Gmail 1234567890abcdef; Interac example'})],
  allocations:[7,8].map(n=>row(n,{Payment:[id(6)],Booking:[id(n-3)],'Applied CAD':60,'Review status':'Verified allocation'}))};
 const ledger=createFamilyLedger(async(table,fields,ids)=>data[table].filter(r=>ids.includes(r.id)));
 const payment=async()=>(await ledger.detail(id(1))).timeline.find(e=>e.kind==='Payment');
 const p=await payment();assert.equal(p.message,'1234567890abcdef');
 assert.deepEqual(p.details.filter(Boolean),['$60.00 applied to A · First','$60.00 applied to B · Second']);
 data.allocations[1].fields.Booking=[id(99)];
 assert((await payment()).details.includes('Allocation needs review'));
});
test('an unpaid scheduled booking exposes a conditional rate or a committed camp fee in Families',async()=>{
 const {bookingAmounts}=await import('../private-attendance/booking-display.mjs');
 const b={'Booking status':'Accepted','Booking type':'Drop-in','Billing basis':'Attendance','Charge review':'Agreed',
  'Charge CAD':30,'Verified applied CAD':0,'Balance CAD':0,'Due now CAD':0,'Start date':'2026-12-01',
  'First session source ID':['SS-20261201-TU-WOMEN']};
 const scheduled=()=>bookingAmounts(b,'2026-11-29').upcoming;
 assert.deepEqual([scheduled().terms,scheduled().fee,scheduled().remaining,scheduled().dueToday],['attendance',30,undefined,0]);
 b['First session source ID']=[];assert.equal(scheduled().terms,'unconfirmed');assert.equal(scheduled().remaining,undefined);
 b['Linked registration kinds']=['SS-CAMP-DROPIN-V1'];b['Charge CAD']=60;
 assert.deepEqual([scheduled().terms,scheduled().fee,scheduled().remaining,scheduled().dueToday],[undefined,60,60,0]);
});
test('the family booking row distinguishes advance payment from excess credit',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const family='rec00000000000001',booking='rec00000000000002';
 const base={'Booking status':'Accepted','Booking type':'Drop-in','First session source ID':['SS-20261129-SU'],'Due now CAD':0,'Billing basis':'Attendance','Charge review':'Agreed','Charge CAD':30,'Start date':'2026-11-29','Verified applied CAD':30,'Balance CAD':-30};
 for(const [changes,expected] of [[{},0],[{'Verified applied CAD':15,'Balance CAD':-15},0],[{'Verified applied CAD':40,'Balance CAD':-40},-10],[{'Start date':'2026-11-20'},-30],[{'Charge CAD':null},-30],[{'Booking status':'Cancelled'},-30],[{'Balance CAD':null},null],[{'Balance CAD':15},15]]){
  const fields={...base,...changes,Family:[family]};
  const ledger=createFamilyLedger(async table=>table==='families'?[{id:family,fields:{Bookings:[booking]}}]:[{id:booking,fields}],{clock:()=>Date.parse('2026-11-29T04:00:00Z')});
  const [row]=(await ledger.detail(family)).bookings;
  if(!Object.keys(changes).length)assert.deepEqual(row.upcoming,{status:'Prepaid',fee:30,dueToday:0,credit:0,terms:'attendance',advanceAvailable:0});
  if(fields['Verified applied CAD']===15)assert.deepEqual(row.upcoming,{status:'Partially prepaid',fee:30,dueToday:0,credit:0,terms:'attendance',advanceAvailable:15});
  if(fields['Verified applied CAD']===40)assert.equal(row.upcoming.credit,10);
  if(fields['Charge CAD']===null)assert.equal(row.upcoming.advanceAvailable,null);
  assert.equal(row.balance,expected);assert.equal(row.applied,fields['Verified applied CAD']);
 }
});
