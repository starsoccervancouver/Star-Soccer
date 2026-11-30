const {test}=require('node:test');
const assert=require('node:assert/strict');

test('upcoming totals separate gross bookings, known outstanding balances and unknowns',async()=>{
 const {ownerWorkflows,fields}=await import('../private-attendance/owner-workflows.mjs');
 const data=Object.fromEntries(Object.keys(fields).map(key=>[key,[]]));
 const booking=(id,gross,balance,due)=>({id,fields:{'Booking status':'Accepted','Charge review':'Agreed',
   'Upcoming booked CAD':gross,'Balance CAD':balance,'Due now CAD':due}});
 data.bookings=[booking('settled',655,0,0),booking('partial',185,100,15),booking('missing',50,undefined,0)];
 const report=ownerWorkflows(data,{now:Date.now(),notices:[],calendar:[],desk:{sessions:[]}});
 const summary=report.lines.find(row=>row.group==='Payments').text;
 assert.match(summary,/\$15\.00 due now/);
 assert.match(summary,/\$85\.00 outstanding on upcoming bookings \(1 balances unknown\)/);
 assert.match(summary,/\$890\.00 upcoming booked/);
 assert.ok(report.items.some(row=>row.title==='Upcoming balance unknown'&&row.link.endsWith('/missing')));
});

test('verified cash with a player-only booking counts once, and conflicting links stay unresolved',async()=>{
 const {ownerWorkflows,fields}=await import('../private-attendance/owner-workflows.mjs');
 const data=Object.fromEntries(Object.keys(fields).map(key=>[key,[]]));
 const payment={Direction:'Incoming',Verification:'Verified',Method:'Cash','Amount CAD':60,'Players associated (not allocation)':['child']};
 data.payments=[{id:'receipt',fields:payment}];
 data.bookings=[{id:'camp',fields:{Player:['child']}}];
 data.allocations=[{fields:{Payment:['receipt'],Booking:['camp'],'Applied CAD':60,'Review status':'Verified allocation'}}];
 const remaining=()=>ownerWorkflows(data,{now:Date.now(),notices:[],calendar:[],desk:{sessions:[]}}).items.some(row=>row.link.endsWith('/receipt'));
 assert.equal(remaining(),false);
 data.bookings[0].fields.Player=['other'];
 assert.equal(remaining(),true);
 data.bookings[0].fields.Player=['child'];
 payment.Family=['other-family'];
 assert.equal(remaining(),true);
 delete payment.Family;
 data.allocations=[];
 assert.equal(remaining(),true);
});

test('paid registrations require verified net allocations covering the agreed fee, including before attendance',async()=>{
 const {ownerWorkflows,fields}=await import('../private-attendance/owner-workflows.mjs');
 const data=Object.fromEntries(Object.keys(fields).map(key=>[key,[]]));
 const family=['family'],player=['player'];
 const b={'Booking status':'Accepted','Charge review':'Agreed','Charge CAD':30,'Balance CAD':-30,
  'Verified applied CAD':30,'Start date':'2026-11-29',Family:family,Player:player};
 data.bookings=[{id:'booking',fields:b}];
 const registration={Status:'Confirmed',Booking:['booking'],Family:family,Player:player,'Received at':'2026-11-28'};
 data.registrations=['first','repeat'].map(id=>({id,fields:registration}));
 const transfer={Family:family,Direction:'Incoming',Verification:'Verified',Method:'E-transfer','Amount CAD':30};
 const allocation={Payment:['transfer'],Booking:['booking'],'Review status':'Verified allocation','Applied CAD':30};
 data.payments=[{id:'transfer',fields:transfer}];
 data.allocations=[{id:'first-line',fields:allocation}];
 const count=()=>Number(ownerWorkflows(data,{now:Date.parse('2026-11-29'),notices:[],calendar:[],desk:{sessions:[]}})
  .lines.find(row=>row.group==='Attribution').text.split(' ')[0]);
 assert.equal(count(),1);
 const apply=amount=>{transfer['Amount CAD']=amount;allocation['Applied CAD']=amount;b['Verified applied CAD']=amount;};
 apply(10);b['Balance CAD']=0;assert.equal(count(),0);
 apply(40);assert.equal(count(),1);
 const refund={Family:family,Direction:'Refund',Verification:'Verified',Method:'Cash','Amount CAD':10};
 const correction={...allocation,Payment:['refund'],'Applied CAD':-10};
 data.payments.push({id:'refund',fields:refund});data.allocations.push({id:'return-line',fields:correction});
 b['Verified applied CAD']=30;assert.equal(count(),1);
 refund['Amount CAD']=40;correction['Applied CAD']=-40;b['Verified applied CAD']=0;assert.equal(count(),0);
 data.payments.pop();data.allocations.pop();apply(30);
 delete b['Verified applied CAD'];assert.equal(count(),0);
 b['Verified applied CAD']=31;assert.equal(count(),0);
 b['Verified applied CAD']=30;b['Charge CAD']=0;assert.equal(count(),0);
 delete b['Charge CAD'];assert.equal(count(),0);
 b['Charge CAD']=30;transfer.Verification='Unverified';assert.equal(count(),0);
 transfer.Verification='Verified';transfer.Family=['other-family'];assert.equal(count(),0);
});
test('session closeout links only actionable visits and lists each familyless charge once',async()=>{
 const {ownerWorkflows,fields}=await import('../private-attendance/owner-workflows.mjs');
 const data=Object.fromEntries(Object.keys(fields).map(k=>[k,[]]));
 const session=(id,Date)=>({id,fields:{Date,Time:'4:00–5:00 PM','Session status':'Planned'}});
 data.sessions=[session('past','2026-11-25'),session('future','2026-12-02')];
 const seat=(id,status,sessionId,more={})=>({id,fields:{Session:[sessionId],'Coverage state':'Active','Attendance status':status,...more}});
 data.attendance=[seat('unmarked','Not marked','past'),seat('missing','Present','past'),seat('pass','Present','past',{'Covered session key':'past','Billing review':'Approved coverage',Enrollment:['pass']}),seat('absent','Absent','past'),seat('future','Not marked','future'),seat('priced','Present','past',{Booking:['bill']})];
 data.bookings=[{id:'bill',fields:{'Booking status':'Accepted','Charge review':'Agreed','Charge CAD':30,'Attendance-adjusted charge CAD':30,'Due now CAD':30}}];
 const {closeout}=ownerWorkflows(data,{now:Date.parse('2026-11-30T02:00Z'),desk:{sessions:[]},calendar:[],notices:[]});
 assert.deepEqual(closeout.map(x=>x.link.split('/').pop()).sort(),['bill','missing','unmarked']);
});
