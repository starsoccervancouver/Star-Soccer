const test=require('node:test'), assert=require('node:assert/strict');
const planModule=import('../private-attendance/player-family-finances.mjs');
const move={playerId:'child',expectedFamilyId:'old',familyId:'new'};
function fixture(){
  const rows={
    families:{
      old:{Family:'Former Family',Bookings:['lesson','sibling-lesson'],Payments:['receipt','household-credit','sibling-cash'],'Recurring Enrollments':['weekly']},
      new:{Family:'Current Family',Bookings:['other-lesson']}
    },
    players:{
      child:{Family:['old'],Bookings:['lesson','pass'], 'Recurring Enrollments':['weekly']},
      sibling:{Family:['old'],Bookings:['sibling-lesson']},other:{Family:['new'],Bookings:['other-lesson']}
    },
    bookings:{
      lesson:{Player:['child'],Family:['old'],'Family reference':'old-ledger','Charge CAD':30,'Payment Allocations':['line']},
      pass:{Player:['child'],'Family reference':'player:child','Start date':'2027-01-15',Payments:['cash']},
      'sibling-lesson':{Player:['sibling'],Family:['old']},'other-lesson':{Player:['other'],Family:['new'],'Family reference':'new-ledger'}
    },
    payments:{
      receipt:{Family:['old'],'Family reference':'old-ledger','Payment reference':'R-1',Direction:'Incoming',Verification:'Verified','Amount CAD':30,'Payment Allocations':['line']},
      cash:{Booking:['pass'],'Players associated (not allocation)':['child'],'Family reference':'player:child','Amount CAD':75,'Payment date':'2026-10-01'},
      'household-credit':{Family:['old'],'Amount CAD':100},'sibling-cash':{Family:['old'],'Players associated (not allocation)':['sibling'],'Amount CAD':25}
    },
    allocations:{line:{Payment:['receipt'],Booking:['lesson'],'Review status':'Verified allocation','Amount CAD':30,'Applied CAD':30}},
    enrollments:{weekly:{Player:['child'],Family:['old'],Enrollment:'Weekly pass','Agreed per-session CAD':25}}
  };
  const db={async list(table,fields){return Object.entries(rows[table]).map(([id,f])=>({id,fields:Object.fromEntries(fields.filter(k=>Object.hasOwn(f,k)).map(k=>[k,f[k]]))}));}};
  return {rows,plan:async (pending,final)=>(await planModule).planPlayerFamilyFinances(db,move,pending,final)};
}
test('plans exclusive old and family-less charges, receipts and recurring billing, and leaves household credit with its owner',async()=>{
  const {rows,plan}=fixture();
  let p=await plan();
  assert.deepEqual(p.issues,[]);
  assert.deepEqual(p.bookings,['lesson','pass']);assert.deepEqual(p.payments,['cash','receipt']);assert.deepEqual(p.enrollments,['weekly']);
  assert.deepEqual(p.originalFamilies.bookings,{lesson:'old',pass:null});assert.equal(p.familyReference,'new-ledger');
  // A known player can own a receipt even before a coach has assigned the money to a session.
  rows.payments.cash.Booking=[];delete rows.bookings.pass.Payments;
  p=await plan();assert.deepEqual(p.issues,[]);assert.ok(p.payments.includes('cash'));
  // Earlier direct-to-booking receipts identify the player without a redundant player field.
  delete rows.payments.cash['Players associated (not allocation)'];rows.payments.cash.Booking=['pass'];rows.bookings.pass.Payments=['cash'];
  p=await plan();assert.deepEqual(p.issues,[]);assert.ok(p.payments.includes('cash'));
});
test('shared records, family receipts with unassigned money, and broken links identify the record requiring review',async()=>{
  const {rows,plan}=fixture();
  rows.payments.receipt['Amount CAD']=75;
  let p=await plan();assert.deepEqual(p.issues.map(i=>[i.kind,i.reference,i.amount]),[['payment','R-1',75]]);
  rows.payments.receipt['Amount CAD']=30;
  rows.bookings.lesson.Player.push('sibling');
  p=await plan();assert.ok(p.issues.some(i=>i.kind==='booking' && i.id==='lesson'));
  assert.ok(p.issues.some(i=>i.kind==='payment' && i.id==='receipt'));
  rows.bookings.lesson.Player=['child'];rows.payments.receipt['Payment Allocations']=[];
  p=await plan();assert.ok(p.issues.some(i=>i.reference==='R-1'));
  rows.payments.receipt['Payment Allocations']=['line'];rows.payments.receipt['Players associated (not allocation)']=['sibling'];
  p=await plan();assert.ok(p.issues.some(i=>i.reference==='R-1'));
});
test('replanning a partial transfer preserves its original evidence, and checks derived amounts once references agree',async()=>{
  const {rows,plan}=fixture(),p=await plan();
  rows.bookings.lesson.Family=['new'];rows.bookings.lesson['Family reference']='new-ledger';
  rows.families.old.Bookings=['sibling-lesson'];rows.families.new.Bookings.push('lesson');rows.allocations.line['Applied CAD']=0;
  const resumed=await plan(p);assert.deepEqual(resumed,p);
  assert.ok((await plan(p,true)).issues.some(i=>i.id==='receipt'),'Final confirmation cannot accept a temporary zero');
  rows.payments.receipt.Family=['new'];rows.payments.receipt['Family reference']='new-ledger';
  rows.families.old.Payments=['household-credit','sibling-cash'];rows.families.new.Payments=['receipt'];
  assert.ok((await plan(p)).issues.some(i=>i.id==='receipt'));
  rows.allocations.line['Applied CAD']=30;
  assert.deepEqual(await plan(p),p);
  rows.payments.cash['Payment date']='2026-10-02';
  assert.notEqual((await plan(p)).evidence,p.evidence);
  rows.payments.cash['Family reference']='third-party';
  assert.ok((await plan(p)).issues.some(i=>i.id==='cash'));
});
test('a verified refund follows its exclusive allocations with the original sign and magnitude',async()=>{
  const {rows,plan}=fixture();
  rows.payments.receipt.Direction='Refund';rows.allocations.line['Applied CAD']=-30;
  let p=await plan();assert.deepEqual(p.issues,[]);assert.ok(p.payments.includes('receipt'));
  rows.allocations.line['Applied CAD']=30;
  assert.ok((await plan(p,true)).issues.some(i=>i.id==='receipt'));
});
test('the final ledger read verifies every saved owner, reference and reciprocal enrollment',async()=>{
  const {rows,plan}=fixture(),p=await plan();
  for(const [table,inverse] of [['bookings','Bookings'],['payments','Payments'],['enrollments','Recurring Enrollments']]){
    for(const id of p[table]){
      rows[table][id].Family=['new'];
      if(table!=='enrollments')rows[table][id]['Family reference']=p.familyReference;
      rows.families.old[inverse]=rows.families.old[inverse].filter(key=>key!==id);
      (rows.families.new[inverse]??=[]).push(id);
    }
  }
  assert.deepEqual(await plan(p,true),p);
  rows.families.new['Recurring Enrollments']=[];
  assert.ok((await plan(p,true)).issues.some(i=>i.kind==='enrollment'&&i.id==='weekly'));
  delete rows.payments.cash;delete rows.bookings.pass.Payments;
  assert.ok((await plan(p,true)).issues.some(i=>i.kind==='payment'&&i.id==='cash'));
});
