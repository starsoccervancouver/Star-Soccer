const test=require('node:test'),assert=require('node:assert/strict');

test('staged corrections update charges, verified allocations and family balances from current relationships',async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot,ledgerQuery,nativeId}=await import('../private-attendance/native-ledger.mjs');
 const {correctAttendance}=await import('../private-attendance/native-ledger-commands.mjs');
 const db=openStore(),day='2026-12-06',owner={role:'owner',email:'owner@example.invalid'},sessions='Dated Attendance (internal)';
 const target={Family:'Families',Player:'Players',Session:sessions,Booking:'Bookings',Payment:'Payments'};
 const select=new Set(['Attendance status','Booking status','Session status','Charge review','Verification','Direction','Review status']);
 const table=(name,values,extra=[])=>{
   const keys=new Set(['Name',...extra,...values.flatMap(v=>Object.keys(v))]);
   const fields=Array.from(keys,key=>({id:key,name:key,type:target[key]?'multipleRecordLinks':key.endsWith(' CAD')?'currency':select.has(key)?'singleSelect':'singleLineText',
     ...(target[key]?{config:{linkedTableId:target[key]}}:{})}));
   return {name,id:name,primaryFieldId:'Name',fields,expected:values.length,records:values.map(v=>({id:v.Name,createdTime:day,cellValuesByFieldId:v}))};
 };
 const balanceFields=['Balance CAD','Verified applied CAD','Due now CAD','Attendance-adjusted charge CAD','Upcoming booked CAD'];
 const session={Name:'s',Date:'2026-11-27','Session status':'Completed'};
 const booking={Name:'b','Booking reference':'B-1',Player:['p'],Family:['f'],'Booking status':'Accepted','Billing basis':'Attendance','Start date':session.Date,
   'Charge CAD':50,'Charge review':'Agreed','Agreed per-visit CAD':25};
 const mark={Name:'a',Booking:['b'],Player:['p'],Session:['s'],'Attendance status':'Present','Coverage state':'Active','Session date':session.Date};
 const payment={Name:'receipt',Family:['f'],Direction:'Incoming',Verification:'Verified','Amount CAD':10,'Verified signed CAD':10,'Evidence reference':'fixture','Verified by':'test'};
 const allocation={Name:'part',Payment:['receipt'],Booking:['b'],'Review status':'Verified allocation','Amount CAD':10,'Applied CAD':10};
 const money=(kind,id,key)=>record(kind,id).money.find(c=>c.field===key).cents;
 const record=(kind,id)=>ledgerQuery(db,owner,{view:'record',id:nativeId('test',kind,id)},day);
 const command=(id,expected,mark)=>({id:nativeId('test','Attendance',id),expected,mark,key:require('node:crypto').randomUUID()});
 try{
  importSnapshot(db,{base:'test',checked:day,tables:[
   table('Families',[{Name:'f'},{Name:'other'}],['Balance CAD','Agreed booked CAD','Verified applied CAD']),
   table('Players',[{Name:'p',Family:['f']}],['Outstanding CAD','Verified applied total CAD']),
   table(sessions,[session]),
   table('Bookings',[booking,{...booking,Name:'future','Billing basis':'Pass or package','Start date':'2026-12-20','Charge CAD':120},
     {...booking,Name:'unknown',Player:[],Family:[],'Billing basis':'Historical','Charge CAD':null,'Charge review':'Needs pricing confirmation'}],balanceFields),
   table('Attendance',[mark,{...mark,Name:'duplicate'}]),table('Payments',[payment]),table('Payment Allocations',[allocation])
  ]});
  const due=()=>money('Bookings','b','Due now CAD');
  assert.equal(due(),1500);assert.equal(money('Bookings','future','Upcoming booked CAD'),12000);
  assert.equal(money('Bookings','unknown','Balance CAD'),null);
  assert.equal(money('Families','f','Balance CAD'),1500);
  correctAttendance(db,owner,command('duplicate','Present','Absent'));assert.equal(due(),1500);
  const reverse=command('a','Present','Absent');
  correctAttendance(db,owner,reverse);assert.equal(correctAttendance(db,owner,reverse).replay,true);
  assert.equal(record('Attendance','a').details.find(r=>r.field==='Attendance status').value,'Absent');
  assert.equal(due(),0);assert.equal(money('Bookings','b','Balance CAD'),-1000);
  assert.equal(money('Families','f','Balance CAD'),0);assert.equal(money('Families','f','Verified applied CAD'),1000);
  assert.equal(money('Bookings','future','Upcoming booked CAD'),12000);
  correctAttendance(db,owner,command('a','Absent','Present'));assert.equal(due(),1500);
  // The corrected native link moves lifetime totals. An old-family receipt cannot silently pay another family's booking.
  const move=(kind,id,field)=>db.run('UPDATE ol_link SET target=? WHERE origin=? AND field=?',nativeId('test','Families','other'),nativeId('test',kind,id),field);
  db.transaction(()=>{move('Players','p','Family');move('Bookings','b','Family');});
  assert.equal(due(),2500);assert.equal(money('Families','other','Balance CAD'),2500);
  assert.equal(money('Families','f','Verified applied CAD'),0);
  db.transaction(()=>move('Payments','receipt','Family'));
  assert.equal(due(),1500);assert.equal(money('Families','other','Verified applied CAD'),1000);
  const original=JSON.parse(db.get('SELECT evidence FROM ol_record WHERE id=?',nativeId('test','Attendance','a')).evidence);
  assert.equal(original['Attendance status'],'Present');
  assert.equal(money('Payments','receipt','Amount CAD'),1000);
 }finally{db.close();}
});
