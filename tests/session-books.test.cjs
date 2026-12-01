const {test} = require('node:test');
const assert = require('node:assert/strict');
const books = import('../private-attendance/session-books.mjs');
const today = '2026-11-22';
function fixture() {
  return {
    payments: [], allocations: [],
    sessions: [{id: 'friday', fields: {Session: 'Friday Kits', Date: '2026-11-20', Time: '3:45–4:45 pm', Venue: 'Kits',
      'Session status': 'Completed', Attendance: ['a']}}],
    players: [{id: 'child', fields: {Player: 'Test player', Attendance: ['a'], Bookings: ['b'], Family: ['f']}}],
    attendance: [{id: 'a', fields: {Session: ['friday'], Player: ['child'], Booking: ['b'], 'Coverage state': 'Active',
      'Session date': '2026-11-20', 'Attendance status': 'Present'}}],
    families: [{id: 'f', fields: {Players: ['child'], Bookings:['b'], 'Guardian name': 'Test parent', Email: 'parent@example.invalid', Phone: '555',
      'Verified family receipts CAD': 20, 'Verified applied CAD': 20, 'Unverified payment claims CAD': 0}}],
    bookings: [{id: 'b', fields: {Player: ['child'], Family: ['f'], Attendance: ['a'], 'First session': ['friday'],
      'Start date': '2026-11-20', 'Covered dates': '2026-11-20', 'Booking status': 'Completed', 'Booking type': 'Drop-in', 'Billing basis': 'Historical',
      'Charge review': 'Agreed', 'Charge CAD': 45, 'Attendance-adjusted charge CAD': 45, 'Verified applied CAD': 20,
      'Balance CAD': 25, 'Due now CAD': 25, 'Unresolved price count': 0}}]
  };
}
async function project(change) {
  const inputs = fixture();
  if (change) change(inputs);
  return (await books).buildSessionBooks(inputs, today).rows;
}
function nextSeat(data) {
  const next = structuredClone(data.sessions[0]);
  next.id = 'sunday';
  Object.assign(next.fields, {Session: 'Sunday Kits', Date: '2026-11-22', Attendance: ['a2']});
  data.sessions.push(next);
  const another = structuredClone(data.attendance[0]);
  another.id = 'a2';
  Object.assign(another.fields, {Session: ['sunday'], 'Session date': '2026-11-22'});
  data.attendance.push(another);
  data.players[0].fields.Attendance.push('a2');
  data.bookings[0].fields.Attendance.push('a2');
  data.bookings[0].fields['Covered dates'] += ', 2026-11-22';
}

test('quiet attendance history stays separate from disputed money, package fees and editable dated visits', async () => {
  const {buildSessionBooks}=await books;
  const data=fixture(),a=data.attendance[0].fields,b=data.bookings[0].fields;
  const row=()=>buildSessionBooks(data,today,{outcomes:true}).rows.find(r=>r.bookingId==='b');
  a['Attendance status']='Absent';
  assert.equal(row().historyOnly,undefined);
  assert.deepEqual(row().attendanceOptions,[{id:'a',sessionId:'friday',date:'2026-11-20',time:'3:45–4:45 pm',status:'Absent'}]);
  Object.assign(b,{'Balance CAD':0,'Due now CAD':0,'Verified applied CAD':0,'Charge review':'Not agreed'});
  assert.equal(row().historyOnly,true);
  a['Attendance status']='Not marked';
  assert.equal(row().historyOnly,true);
  b['Payment Allocations']=['existing'];
  assert.equal(row().historyOnly,undefined);
  b['Payment Allocations']=[];
  b['Billing basis']='Pass or package';
  assert.equal(row().historyOnly,undefined);
  b['Billing basis']='Attendance';nextSeat(data);
  data.attendance[1].fields['Attendance status']='Present';
  assert.equal(row().historyOnly,undefined,'A present sibling date keeps the shared booking visible');
  const duplicate=structuredClone(data.attendance[0]);duplicate.id='duplicate';data.attendance.push(duplicate);
  assert(!row().attendanceOptions?.some(v=>v.sessionId==='friday'),'Ambiguous dated places cannot be edited from Books');
});

test('attributes only the exact charge and its verified partial allocation to a single dated player visit', async () => {
  const [row] = await project();
  const {sessionGroupKey,sessionGroupLabel,...details} = row;
  assert.ok(sessionGroupKey); assert.match(sessionGroupLabel,/Friday.*Kits/);
  assert.deepEqual(details, {scope: 'session', attendanceId: 'a', sessionId: 'friday', sessionLabel: 'Friday Kits',
    date: '2026-11-20', time: '3:45–4:45 pm', location: 'Kits', attendanceStatus: 'Present', playerId: 'child', playerName: 'Test player',
    bookingId: 'b', bookingType: 'Drop-in', status: 'due', amountCharged: 45, amountPaid: 20,
    amountDue: 25, amountOutstanding:25, amountUpcoming:0, reviewBalance:null,reviewReason:null,
    familyId:'f',familyName:null,contact: {guardian: 'Test parent', email: 'parent@example.invalid', phone: '555'}});
  const [paid] = await project(t => Object.assign(t.bookings[0].fields, {'Verified applied CAD': 45, 'Balance CAD': 0, 'Due now CAD': 0}));
  assert.equal(paid.status, 'paid');
  const [walkIn] = await project(t => {
    delete t.players[0].fields.Family;
    delete t.bookings[0].fields.Family;
    delete t.bookings[0].fields['Verified applied CAD'];
    Object.assign(t.bookings[0].fields, {'Balance CAD': 45, 'Due now CAD': 45});
  });
  assert.deepEqual([walkIn.status, walkIn.amountDue, walkIn.contact], ['due', 45, null]);
});

test('withholds session dues when identity, attendance, agreed amounts, or payment allocation disagree', async () => {
  const cases = [
    t => t.attendance[0].fields['Attendance status'] = 'Absent',
    t => t.attendance[0].fields['Session date'] = '2026-11-19',
    t => t.sessions[0].fields.Attendance = [],
    t => t.players[0].fields.Bookings = [],
    t => t.bookings[0].fields['Covered dates'] = 'unknown',
    t => t.bookings[0].fields['Booking status'] = 'Pending review',
    t => t.bookings[0].fields['Due now CAD'] = 0,
    t => t.bookings[0].fields['Balance CAD'] = -5,
    t => t.bookings[0].fields['Charge review'] = 'Needs confirmation',
    t => {t.bookings[0].fields['Payment Allocations'] = ['pending']; delete t.bookings[0].fields['Verified applied CAD'];},
    t => t.bookings[0].fields['Unresolved price count'] = 1,
    t => t.families[0].fields['Verified family receipts CAD'] = 40,
    t => t.families[0].fields['Unverified payment claims CAD'] = 25,
    t => t.bookings[0].fields['Billing basis'] = 'Attendance'
  ];
  for (const mutate of cases) {
    const [row] = await project(mutate);
    assert.deepEqual([row.status, row.amountDue, row.amountPaid], ['review', null, null], mutate.toString());
  }
  const [mismatch] = await project(t => {t.bookings[0].fields.Family = ['different'];});
  assert.equal(mismatch.status, 'review');
  assert.equal(mismatch.contact, null);
  const [exact] = await project(t => {
    t.bookings[0].fields['Billing basis'] = 'Attendance';
    t.attendance[0].fields['Attended billing session'] = 'friday';
  });
  assert.equal(exact.status, 'due');
});

test('passes and historical multi-session booking payments appear once', async () => {
  for (const basis of ['Pass or package', 'Historical']) {
    const rows = await project(t => {nextSeat(t); t.bookings[0].fields['Billing basis'] = basis;});
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].status, rows[0].scope, rows[0].sessionId, rows[0].amountDue, rows[0].coveredDates],
      [basis==='Historical'?'due':'package', 'booking', null, 25, ['2026-11-20','2026-11-22']]);
  }
  const [shared] = await project(t => {nextSeat(t); t.bookings[0].fields.Player.push('sibling');});
  assert.deepEqual([shared.status, shared.playerId, shared.playerName, shared.contact, shared.amountDue], ['review',null,null,null,null]);
  const [pass] = await project(t => {
    delete t.attendance[0].fields.Booking;
    t.bookings = [];
    t.attendance[0].fields['Covered session key'] = 'friday';
  });
  assert.deepEqual([pass.status, pass.scope, pass.amountDue], ['package', 'session', null]);
});

test('a booked pass includes its approved moved visit once and preserves the original package balance',async()=>{
 const {buildSessionBooks}=await books;
 const t=fixture();nextSeat(t);
 const passId='rec00000000000070',pass=t.bookings[0],seat=t.attendance[1].fields;
 pass.id=passId;
 Object.assign(pass.fields,{'Booking type':'Four consecutive sessions','Billing basis':'Pass or package','Covered dates':'2026-11-20,2026-11-21'});
 for(const r of t.attendance)r.fields.Booking=[passId];
 Object.assign(seat,{'Coverage approved':true,'Billing review':'Approved coverage','Covered session key':'sunday','Pass visit assignment':'use:'+passId});
 t.players[0].fields.Bookings=[passId,'dropin'];t.families[0].fields.Bookings=[passId,'dropin'];
 t.bookings.push({id:'dropin',fields:{Player:['child'],Family:['f'],'Booking type':'Drop-in','Booking status':'Accepted','Billing basis':'Attendance',
  'Start date':'2026-11-22','First session':['sunday'],'Attended visits':0,'Attendance-adjusted charge CAD':0,'Due now CAD':0,'Upcoming booked CAD':0,
  'Balance CAD':0,'Verified applied CAD':0,'Unresolved price count':0}});
 const report=()=>buildSessionBooks(t,today).rows;
 assert.deepEqual(report().map(r=>[r.status,r.bookingId,r.amountCharged,r.amountDue]),[['package',passId,45,25]]);
 assert.deepEqual(report()[0].appliedPassVisits,[{date:'2026-11-22',session:t.sessions[1].fields.Session}]);
 seat['Pass visit assignment']='use:rec00000000000099';
 assert.equal(report().find(row=>row.bookingId===passId).status,'review');
});

test('a replacement pass uses the linked session date if the copied date is missing',async()=>{
  for (const [date,key,expected] of [[undefined,'friday','package'],['2026-11-19','friday','review'],[undefined,'another-session','review']]) {
    const [row]=await project(t=>{
      t.bookings=[];
      Object.assign(t.attendance[0].fields,{Booking:[],Enrollment:['replacement'],'Billing review':'Approved coverage','Covered session key':key,'Session date':date});
    });
    assert.deepEqual([row.status,row.amountDue],[expected,null]);
  }
});

test('one pass-covered visit absorbs only a uniquely matched drop-in with verified zero financial activity', async () => {
  const {buildSessionBooks} = await books;
  for (const variant of ['clean', 'paid', 'allocation', 'direct payment', 'missing balance', 'balance', 'ambiguous']) {
    const t = fixture(), a = t.attendance[0].fields, b = t.bookings[0].fields;
    Object.assign(a, {Booking: [], Enrollment: ['pass'], 'Billing review': 'Approved coverage', 'Covered session key': 'friday'});
    Object.assign(b, {Attendance: [], 'Billing basis': 'Attendance', 'Attendance-adjusted charge CAD': 0,
      'Verified applied CAD': 0, 'Due now CAD': 0, 'Balance CAD': 0, 'Upcoming booked CAD': 0});
    if (variant === 'paid') Object.assign(b, {'Verified applied CAD': 25, 'Balance CAD': -25});
    if (variant === 'allocation') b['Payment Allocations'] = ['allocation'];
    if (variant === 'direct payment') b.Payments = ['receipt'];
    if (variant === 'missing balance') delete b['Balance CAD'];
    if (variant === 'balance') b['Due now CAD'] = 25;
    if (variant === 'ambiguous') {
      t.bookings.push({id: 'other', fields: structuredClone(b)});
      t.players[0].fields.Bookings.push('other');
      t.families[0].fields.Bookings.push('other');
    }
    const {rows} = buildSessionBooks(t, today);
    assert.equal(rows.filter(row => row.status === 'package').length, 1, variant);
    if (variant === 'clean') {
      assert.equal(rows.length, 1);
      assert.equal(rows[0].amountDue, 0);
    } else {
      const conflict = rows.find(row => row.bookingId === 'b');
      assert.equal(conflict?.status, 'review', variant);
      assert.equal(conflict.historyOnly, undefined, variant);
      assert.match(conflict.reviewReason, /pass covering this visit/, variant);
    }
  }
});

test('a shared attendance-priced booking shows only the earned balance once and supports partial payments',async()=>{
  const {buildSessionBooks,unpaidSessionRows,collectibleBooking}=await books;
  const t=fixture();nextSeat(t);
  t.bookings[0].fields['Billing basis']='Attendance';
  t.attendance[0].fields['Attended billing session']='friday';
  const row=buildSessionBooks(t,today).rows[0];
  assert.equal(row.status,'due');
  assert.equal(row.amountDue,25);
  assert.equal(row.attendanceBilled,true);
  assert.equal(collectibleBooking(row),true);
  assert.equal(unpaidSessionRows({rows:[row]})[0].amountDue,25);
  Object.assign(t.bookings[0].fields,{'Verified applied CAD':30,'Balance CAD':15,'Due now CAD':15});
  t.families[0].fields['Verified applied CAD']=30;
  t.families[0].fields['Verified family receipts CAD']=30;
  assert.equal(buildSessionBooks(t,today).rows[0].amountDue,15);
});

test('an overpayment is shown as a credit for review, not as a new payment or balance due',async()=>{
  const [row]=await project(t=>Object.assign(t.bookings[0].fields,
    {'Attendance-adjusted charge CAD':25,'Verified applied CAD':30,'Balance CAD':-5,'Due now CAD':0}));
  assert.equal(row.status,'review');
  assert.match(row.reviewReason,/\$5\.00 credit/);
  assert.equal(row.amountDue,null);
});

test('contradictory seats never duplicate or invent a collectible amount', async () => {
  const rows = await project(t => {
    const extra = structuredClone(t.attendance[0]); extra.id = 'other'; extra.fields.Booking = ['b2']; t.attendance.push(extra);
    const extraBook = structuredClone(t.bookings[0]); extraBook.id = 'b2'; extraBook.fields.Attendance = ['other']; t.bookings.push(extraBook);
    t.players[0].fields.Attendance.push('other'); t.players[0].fields.Bookings.push('b2'); t.sessions[0].fields.Attendance.push('other');
  });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.status === 'review' && row.amountDue === null));
});

test('cancelled or void coverage cannot create a debt; stale approved booking balances are held for review', async () => {
  assert.deepEqual(await project(t=>t.bookings[0].fields['Booking status']='Cancelled'),[]);
  for (const change of [t => t.sessions[0].fields['Session status'] = 'Cancelled',
    t => t.attendance[0].fields['Coverage state'] = 'Void']) {
    const rows = await project(change);
    assert.equal(rows.length,1);
    assert.ok(rows.every(r=>r.status==='review' && r.amountOutstanding === null && r.reviewBalance === 25));
  }
  const [upcoming] = await project(t => {
    t.sessions[0].fields.Date = t.attendance[0].fields['Session date'] = t.bookings[0].fields['Start date'] = t.bookings[0].fields['Covered dates'] = '2026-11-27';
    t.bookings[0].fields['Due now CAD'] = 0;
  });
  assert.deepEqual([upcoming.status, upcoming.amountDue,upcoming.amountOutstanding,upcoming.amountUpcoming], ['review', null,null,null]);
  assert.match(upcoming.reviewReason,/terms/);
  const [absent] = await project(t => {
    Object.assign(t.bookings[0].fields, {'Billing basis': 'Attendance', 'Verified applied CAD': 0, 'Balance CAD': 0,
      'Attendance-adjusted charge CAD': 0, 'Due now CAD': 0});
    t.attendance[0].fields['Attendance status'] = 'Absent';
  });
  assert.equal(absent.status, 'no-charge');
  for (const basis of ['Pass or package', 'Historical']) {
    const [unplaced] = await project(t => {t.attendance = []; t.bookings[0].fields.Attendance = []; t.bookings[0].fields['Billing basis'] = basis;});
    assert.deepEqual([unplaced.scope, unplaced.status, unplaced.sessionId, unplaced.amountDue],
      ['booking', basis === 'Historical' ? 'due' : 'package', null, 25]);
  }
});

test('reads each paginated source once on demand, with no notes or unrelated private fields', async () => {
  const data = fixture(), reads = [];
  const {readSessionBooks} = await books;
  const result = await readSessionBooks(async (table, fields) => {
    reads.push(table);
    assert.ok(!fields.some(field => /notes|evidence|emergency/i.test(field)));
    return data[table];
  }, new Date('2026-11-22T23:00:00Z'), 'America/Vancouver');
  assert.deepEqual(reads.sort(), ['allocations','attendance','bookings','families','payments','players','sessions']);
  assert.equal(result.rows[0].status, 'due');
});

test('whole-booking balance includes the unpaid portion of an upcoming camp with an imported slot description',async()=>{
  const [row]=await project(t=>{
    const date='2026-12-21';
    Object.assign(t.sessions[0].fields,{Session:'Winter camp morning',Date:date});
    t.attendance[0].fields['Session date']=date;
    Object.assign(t.bookings[0].fields,{'Billing basis':'Pass or package','Start date':date,
      'Covered dates':date+', 2026-12-22 | Winter Camp 12:30–3:30 PM','Due now CAD':0,'Upcoming booked CAD':45});
  });
  assert.deepEqual([row.status,row.scope,row.amountCharged,row.amountOutstanding,row.amountDue,row.amountUpcoming],
    ['package','booking',45,25,0,25]);
  assert.equal(row.coveredDates.length,2);
  assert.match(row.sessionGroupLabel,/Winter Camp.*Week 1/);
  const [partial]=await project(t=>{
    nextSeat(t);
    Object.assign(t.bookings[0].fields,{'Upcoming booked CAD':20,'Due now CAD':5});
  });
  assert.deepEqual([partial.amountOutstanding,partial.amountDue,partial.amountUpcoming],[25,5,20]);
  const [conflict]=await project(t=>t.bookings[0].fields['Covered dates']+=' | changed to 2026-12-21');
  assert.deepEqual([conflict.status,conflict.amountOutstanding,conflict.reviewBalance],['review',null,25]);
});

test('family receipt reviews sum unapplied training money once, exclude gifts and never count claims twice',async()=>{
  const receipt={id:'receipt',fields:{Family:['f'],Verification:'Verified',Direction:'Incoming',Method:'Cash','Payment date':'2026-11-18','Amount CAD':65,'Thank-you gift CAD':10}};
  const allocation={id:'allocation',fields:{Payment:['receipt'],Booking:['b'],'Review status':'Verified allocation','Applied CAD':20}};
  const prepare=t=>{
    t.families[0].fields.Payments=['receipt'];
    Object.assign(t.families[0].fields,{'Verified family receipts CAD':65,'Unverified payment claims CAD':35});
    t.payments.push(structuredClone(receipt));
    t.allocations.push(structuredClone(allocation));
  };
  const rows=await project(prepare);
  const t=fixture();prepare(t);
  const {buildSessionBooks}=await books;
  const allocate={receiptId:'receipt',familyId:'f'};
  const eligible=change=>{
    const data=structuredClone(t);if(change)change(data);
    return buildSessionBooks(data,today,allocate).rows.find(row=>row.bookingId==='b');
  };
  assert.equal(eligible().amountDue,25);
  assert.equal(eligible(data=>data.attendance[0].fields['Attendance status']='Absent').amountDue,null);
  assert.equal(eligible(data=>data.bookings[0].fields['Charge review']='Pending').amountDue,null);
  assert.equal(buildSessionBooks(t,today,{receiptId:'another',familyId:'f'}).rows.find(r=>r.bookingId==='b').amountDue,null);
  for(const [id,overrides] of [['unverified',{Verification:'Pending'}],['outgoing',{Direction:'Outgoing'}],['unlinked',{}]]){
    t.payments.push({id,fields:{...receipt.fields,...overrides}});
    if(id!=='unlinked')t.families[0].fields.Payments.push(id);
  }
  assert.deepEqual(buildSessionBooks(t,today).receipts,[{id:'receipt',familyId:'f',playerId:null,accountName:'Test parent',date:'2026-11-18',method:'Cash',amount:55,unapplied:35,allocations:[{bookingId:'b',amount:20}]}]);
  assert.equal(rows.length,2);
  const unmatched=rows.find(row=>row.scope==='family'),held=rows.find(row=>row.scope==='session');
  assert.deepEqual([unmatched.familyId,unmatched.amountUnapplied,unmatched.amountOutstanding,unmatched.reviewBalance],['f',35,null,null]);
  assert.deepEqual([held.status,held.reviewBalance,held.amountOutstanding,held.amountDue],['review',25,null,null]);
  const settled=await project(t=>{
    prepare(t);
    t.payments[0].fields['Training portion CAD']=20;
    t.families[0].fields['Unverified payment claims CAD']=0;
  });
  assert.equal(settled.length,1);
  assert.equal(settled[0].amountOutstanding,25,'gift and other non-training funds do not mask legitimate debts');
  const unlinked=await project(t=>{prepare(t);delete t.payments[0].fields.Family;});
  assert.ok(unlinked.some(r=>r.paymentId==='receipt' && r.familyId===null && r.contact===null && r.amountUnapplied===null));
});

test('unassigned receipts carry the payer name even when there are no bookings in the register',async()=>{
 const {buildSessionBooks}=await books,t=fixture();
 t.bookings=[];t.sessions=[];t.attendance=[];
 const family=t.families[0].fields,fields={Verification:'Verified',Direction:'Incoming',Method:'Cash','Amount CAD':12.5};
 family.Payments=['family-receipt'];family.Family='Example household';
 t.players.push({id:'separate',fields:{Player:'Separate player'}});
 t.payments=[{id:'family-receipt',fields:{...fields,Family:['f']}},{id:'player-receipt',fields:{...fields,'Family reference':'player:separate','Players associated (not allocation)':['separate']}}];
 const names=()=>buildSessionBooks(t,today).receipts.map(r=>[r.id,r.accountName,r.unapplied]);
 assert.deepEqual(names(),[['family-receipt','Example household',12.5],['player-receipt','Separate player',12.5]]);
 delete family.Family;delete family['Guardian name'];family.Players.push('separate');
 assert.equal(names()[0][1],'Test player','Only players linked back to this household identify its credit');
});
test('each receipt carries its own verified booking split, including historical bookings and unassigned money',async()=>{
 const {buildSessionBooks}=await books,t=fixture();
 t.families[0].fields.Payments=['first','second','third'];
 t.families[0].fields.Bookings.push('camp');
 t.families[0].fields.Players.push('sibling');
 t.players.push({id:'sibling',fields:{Player:'Sibling',Family:['f'],Bookings:['camp']}});
 t.bookings.push({id:'camp',fields:{Player:['sibling'],Family:['f'],'Booking type':'Winter package','Booking status':'Cancelled',
  'Start date':'2026-12-21','Covered dates':'2026-12-21, 2026-12-22, 2026-12-23'}});
 t.payments=t.families[0].fields.Payments.map(id=>({id,fields:{Family:['f'],Verification:'Verified',Direction:'Incoming',Method:'Cash','Payment date':today,'Amount CAD':50}}));
 t.allocations=[['first','b',15.25],['first','camp',30],['first','b',4.75],['second','b',12.25],['first','camp',5,'Pending']].map(([p,b,amount,status],i)=>
  ({id:'line'+i,fields:{Payment:[p],Booking:[b],'Review status':status||'Verified allocation','Applied CAD':amount}}));
 const receipts=buildSessionBooks(t,today).receipts;
 assert.deepEqual(receipts.map(r=>[r.id,r.unapplied,r.allocations.map(a=>[a.bookingId,a.amount])]),[
  ['first',0,[['b',20],['camp',30]]],['second',37.75,[['b',12.25]]],['third',50,[]]]);
 assert.deepEqual(receipts[0].allocations[1].booking,{scope:'booking',playerName:'Sibling',bookingType:'Winter package',
  sessionLabel:null,date:'2026-12-21',coveredDates:['2026-12-21','2026-12-22','2026-12-23'],time:null});
 t.players[1].fields.Family=['someone-else'];
 assert.equal(buildSessionBooks(t,today).receipts[0].allocations[1].booking,undefined);
});

test('uses verified family identities and the existing recurring, Pro-D and winter-session groups',async()=>{
  const [named]=await project(t=>{
    t.families[0].fields['Guardian name']=' ';
    t.families[0].fields.Family='Test household';
    t.sessions[0].fields['Weekly program']=['rec12345678901234'];
  });
  assert.equal(named.familyName,'Test household');
  assert.match(named.sessionGroupKey,/program/);
  const [prod]=await project(t=>t.sessions[0].fields['Source session ID']='2026-11-20-PROD');
  assert.match(prod.sessionGroupLabel,/Pro-D Camp/);
  const [conflicting]=await project(t=>{t.bookings[0].fields.Family=['other'];});
  assert.deepEqual([conflicting.familyId,conflicting.familyName,conflicting.contact],[null,null,null]);
  const [stale]=await project(t=>t.families[0].fields.Bookings=[]);
  assert.deepEqual([stale.status,stale.familyId,stale.contact,stale.reviewBalance],['review',null,null,25]);
  const [unlinked]=await project(t=>{delete t.bookings[0].fields.Family;delete t.players[0].fields.Family;});
  assert.deepEqual([unlinked.playerId,unlinked.familyId,unlinked.amountOutstanding],['child',null,25]);
  const [laterLinked]=await project(t=>{delete t.bookings[0].fields.Family;t.bookings[0].fields['Source booking ID']='coach:fixture';});
  assert.deepEqual([laterLinked.playerId,laterLinked.familyId,laterLinked.amountOutstanding],['child',null,25],
    'A booking created before a family was linked remains payable by player');
});

test('a due session links to its own booking and uses the ledger family name',async()=>{
  const data=fixture(), id='rec00000000000001', source={baseId:'app00000000000001',bookings:'tbl00000000000001'};
  data.bookings[0].id=id;data.players[0].fields.Bookings=[id];data.attendance[0].fields.Booking=[id];
  data.families[0].fields.Bookings=[id];data.families[0].fields.Family='Fixture household';
  const [row]=(await books).buildSessionBooks(data,today,source).rows;
  assert.equal(row.familyName,'Fixture household');assert.equal(row.familyId,'f');
  assert.equal(row.bookingUrl,'https://airtable.com/'+source.baseId+'/'+source.bookings+'/'+id);
});

test('payment confirmations deduplicate due bookings and distinguish unsettled accounts from an optional future visit',async()=>{
 const {confirmedPayerBalance}=await books;
 const payer={playerId:'unlinked'},row={...payer,scope:'session',status:'due',bookingId:'session',amountDue:10};
 assert.deepEqual(confirmedPayerBalance([row,row,{...row,bookingId:'other',familyId:'linked',amountDue:50}],payer),{remainingDueCents:1000});
 const upcoming={...payer,status:'upcoming',scope:'session',bookingId:'future',amountDue:0,amountUpcoming:45,amountOutstanding:45};
 assert.deepEqual(confirmedPayerBalance([upcoming,upcoming],payer),{remainingDueCents:0,paidInFull:false,dueLaterCents:4500});
 for(const extra of [{status:'review'}, {status:'package',amountDue:12}, {status:'package',amountOutstanding:20}]){
  assert.deepEqual(confirmedPayerBalance([upcoming,{...payer,bookingId:'third',...extra}],payer),{remainingDueCents:0,paidInFull:false,balanceNeedsReview:true});
 }
 assert.deepEqual(confirmedPayerBalance([{...upcoming,amountUpcoming:0,amountOutstanding:0,advanceAvailable:45}],payer),{remainingDueCents:0,paidInFull:true});
});
test('Overview shares a pending read and refreshes on expiry, mutation or a direct Books read',async()=>{
  const {createBooksReader}=await books;
  let calls=0,now=0;
  const read=createBooksReader(async()=>({rows:[],count:++calls}),()=>now);
  const overview=async(refresh=false)=>(await read({unpaid:true,refresh})).count;
  assert.deepEqual(await Promise.all([overview(),overview()]),[1,1]);
  assert.equal(await overview(),1);
  now=30000;
  assert.equal(await overview(),2);
  assert.equal((await read()).count,3);
  assert.deepEqual(await Promise.all([overview(true),overview(true)]),[4,4]);
  now+=100;
  assert.equal((await read({unpaid:true})).checkedAt,30000,'A reused report keeps its original check time');
  read.invalidate();
  assert.equal(await overview(),5);
});

test('Overview keeps three verified receipt links across reopening, including settled accounts and a backdated entry',async()=>{
 const {buildSessionBooks,createBooksReader}=await books;
 const id=n=>'rec'+String(n).padStart(14,'0');
 const family=id(1),player=id(2),booking=id(3),date='2026-11-21';
 const payment=(n,createdTime,fields={})=>({id:id(n),createdTime,fields:{Family:[family],Direction:'Incoming',Verification:'Verified',
  Method:'Cash','Amount CAD':25,'Payment date':date,...fields}});
 const tables={sessions:[],attendance:[],families:[{id:family,fields:{'Guardian name':'Fixture parent',Payments:[10,11,13,14,15].map(id)}}],
  players:[{id:player,fields:{Player:'Fixture player',Bookings:[booking]}}],bookings:[{id:booking,fields:{Player:[player],'Booking status':'Cancelled'}}],
  payments:[payment(10,'2026-11-21T10:00:00Z'),payment(11,'2026-11-21T11:00:00Z'),payment(12,'2026-11-22T14:00:00Z',{
   Family:[],'Family reference':'player:'+player,'Players associated (not allocation)':[player],'Payment date':'2026-10-20','Payment Allocations':[id(4)]}),
   payment(13,'2026-11-21T11:00:00Z'),payment(14,'2026-11-24T10:00:00Z',{Verification:'Unverified'}),
   payment(15,'2026-11-25T10:00:00Z',{Direction:'Outgoing'})],
  allocations:[{id:id(4),fields:{Booking:[booking],Payment:[id(12)],'Review status':'Verified allocation','Applied CAD':25,'Amount CAD':25}}]};
 let snapshot,calls=0;
 const store={save:s=>{snapshot=s;},read:()=>snapshot};
 const read=createBooksReader(async()=>{calls++;return buildSessionBooks(tables,date);},()=>100,store);
 const ledger=await read({unpaid:true});
 const reopened=createBooksReader(()=>{throw Error('No new ledger read');},()=>200,store).lastUnpaid();
 assert.equal(calls,1);assert.deepEqual(reopened.rows,[]);
 assert.deepEqual(reopened.recentPayments.map(row=>row.receiptId),[12,13,11].map(id));
 assert.deepEqual(reopened.recentPayments[0],{receiptId:id(12),playerId:player,payerName:'Fixture player',amountCents:2500,method:'Cash',
  date:'2026-10-20',recordedAt:Date.parse('2026-11-22T14:00:00Z')});
 assert.equal(reopened.recentPayments[1].payerName,'Fixture parent');
 assert.equal(ledger.receipts.find(row=>row.id===id(12)).unapplied,0);
});

test('payment history includes older receipts and verified names even with no open bookings',async()=>{
 const {buildSessionBooks,paymentHistoryRows,unpaidSessionRows}=await books;
 const id=n=>'rec'+String(n).padStart(14,'0'), record=(n,fields)=>({id:id(n),fields});
 const family=id(1),other=id(2),day='2026-11-21';
 const payment=n=>record(n,{Family:[family],Direction:'Incoming',Verification:'Verified',
  Method:'Cash','Amount CAD':25,'Payment date':day});
 const tables={sessions:[],attendance:[],families:[
  record(1,{Family:'Lane Family','Guardian name':'Morgan Fox',Players:[3,4,5].map(id),Bookings:[id(6)],Payments:[10,11,12,13].map(id)}),
  record(2,{Family:'Hill Family',Players:[id(5),id(7)]})],
  players:[record(3,{Player:'Taylor Lane',Family:[family]}),record(4,{Player:'Blake Lane',Family:[family]}),
   record(5,{Player:'Unrelated Hill',Family:[other]}),record(7,{Player:'Former Player',Family:[other],Bookings:[id(6)]})],
  bookings:[record(6,{Family:[family],Player:[id(7)],'Booking status':'Cancelled','Payment Allocations':[id(8)]})],
  allocations:[record(8,{Payment:[id(10)],Booking:[id(6)],'Review status':'Verified allocation','Applied CAD':25,'Amount CAD':25})],
  payments:[10,11,12,13].map(payment)};
 tables.payments[0].fields['Payment Allocations']=[id(8)];
 const report=buildSessionBooks(tables,day);
 assert.deepEqual(unpaidSessionRows(report),[]);
 const history=paymentHistoryRows(report);
 assert.deepEqual(history.map(row=>row.id),[13,12,11,10].map(id),'Matching dates retain a stable order across all receipts');
 const current=['Lane Family','Morgan Fox','Taylor Lane','Blake Lane'];
 assert.deepEqual(history.map(row=>row.searchNames),[current,current,current,[...current,'Former Player']]);
 assert.equal(report.receipts.find(r=>r.id===id(10)).unapplied,0);
 assert(!JSON.stringify(history).includes('Unrelated Hill'),'A one-sided roster link is not a searchable name');
 tables.payments[0].fields['Payment Allocations']=[];
 assert.deepEqual(paymentHistoryRows(buildSessionBooks(tables,day))[3].searchNames,current,'Historical names require the receipt-to-allocation link');
});

test('opening summaries persist only display fields and an old read cannot undo invalidation',async()=>{
 const {createBooksReader}=await books;
 let value=null,finish;
 const store={save:entry=>{value=entry;},read:()=>value,clear:()=>{value=null;}};
 const report={rows:[{scope:'session',status:'due',amountDue:12,playerName:'Example',contact:{email:'private'}}]};
 const reader=createBooksReader(async()=>report,()=>100,store);
 await reader();
 assert.equal(value.checkedAt,100);assert.equal(value.rows[0].contact,undefined);
 const reopened=createBooksReader(()=>new Promise(resolve=>{finish=resolve;}),()=>105,store);
 assert.equal(reopened.lastUnpaid().rows[0].amountDue,12);
 const request=reopened();
 await Promise.resolve();
 reopened.invalidate({keepLastChecked:true});finish({rows:[]});await request;
 assert.equal(reopened.lastUnpaid().checkedAt,100,'A roster refresh keeps the last checked balances during a new read');
 assert.equal(reopened.lastUnpaid().rows.length,1,'An older in-flight result cannot replace the last checked snapshot');
 const afterRefresh=reopened({unpaid:true,refresh:true});
 await Promise.resolve();reopened.invalidate();finish(report);await afterRefresh;
 assert.equal(reopened.lastUnpaid(),null);
 const beforePayment=reopened({unpaid:true});
 await Promise.resolve();
 reopened.invalidate({balanceSnapshot:{checkedAt:110,rows:[],pendingPayments:[{id:'owner-only'}]}});
 finish(report);await beforePayment;
 assert.deepEqual(reopened.lastUnpaid(),{checkedAt:110,rows:[]},'A late read cannot restore a paid balance or publish owner-only pending commands');
});

test('a family tap can reuse the exact fresh Overview check; expired, changed or invalidated results must be rechecked',async()=>{
 const {createBooksReader,readSessionBooks}=await books;
 const tables=fixture();
 let now=1000,tableReads=0;
 const reader=createBooksReader(()=>readSessionBooks(async table=>{
  tableReads++;return tables[table];
 },new Date(today+'T12:00:00Z'),'America/Vancouver'),()=>now);
 const overview=await reader({unpaid:true,refresh:true});
 assert.equal(tableReads,7);
 const detail=checkedAt=>reader({unpaid:true,refresh:true,fromCheckedAt:checkedAt});
 now+=1;
 assert.deepEqual(await detail(overview.checkedAt),overview);
 assert.equal(tableReads,7,'Opening the just-checked family costs no additional Airtable reads');
 await detail(overview.checkedAt-1);assert.equal(tableReads,14,'An unrelated check cannot be reused');
 const confirmed=await detail();assert.equal(tableReads,21,'An explicit retry is always fresh');
 now+=30_000;
 const current=await detail(confirmed.checkedAt);assert.equal(tableReads,28);
 reader.invalidate({keepLastChecked:true});
 await detail(current.checkedAt);assert.equal(tableReads,35,'Mutation invalidation applies even within the same millisecond');
 reader.invalidate();
 const ordinary=await reader({unpaid:true});
 await detail(ordinary.checkedAt);assert.equal(tableReads,49,'A read allowed to reuse roster inputs cannot satisfy the fresh statement');
});

test('agreed historical carryovers stay attached to the same player without a fabricated session date',async()=>{
 const t=fixture(),origin='rec00000000000001',past='rec00000000000002';
 t.bookings[0].id=origin;
 t.attendance[0].fields.Booking=[origin];
 t.players[0].fields.Bookings=[origin,past];t.families[0].fields.Bookings=[origin,past];
 const record={...t.bookings[0].fields,Attendance:[],'First session':[],'Start date':null,'Covered dates':null,
  'Source booking ID':'past-booking-balance:'+origin,'Charge CAD':50,'Attendance-adjusted charge CAD':50,'Verified applied CAD':0,'Balance CAD':50,'Due now CAD':50};
 t.bookings.push({id:past,fields:record});
 const {buildSessionBooks,unpaidSessionRows}=await books;
 const read=()=>unpaidSessionRows(buildSessionBooks(t,today)).find(r=>r.bookingId===past);
 assert.equal(read().amountDue,50);
 record['Charge review']='Needs pricing confirmation';assert.equal(read(),undefined);
 record['Charge review']='Agreed';t.bookings[0].fields.Player=['other'];assert.equal(read(),undefined);
});

test('a player-linked receipt fully allocated to that player clears the receipt review',async()=>{
 const t=fixture(),{buildSessionBooks}=await books;
 delete t.players[0].fields.Family;delete t.bookings[0].fields.Family;
 t.payments=[{id:'receipt',fields:{Verification:'Verified',Direction:'Incoming',Method:'Cash','Amount CAD':20,
  'Players associated (not allocation)':['child'],'Family reference':'player:child'}}];
 t.allocations=[{id:'allocation',fields:{Payment:['receipt'],Booking:['b'],'Applied CAD':20,'Review status':'Verified allocation'}}];
 const reviews=()=>buildSessionBooks(t,today).rows.filter(r=>r.scope==='family');
 assert.equal(reviews().length,0);
 assert.deepEqual(buildSessionBooks(t,today).receipts,[{id:'receipt',familyId:null,playerId:'child',accountName:'Test player',date:null,method:'Cash',amount:20,unapplied:0,allocations:[{bookingId:'b',amount:20}]}]);
 t.allocations[0].fields['Applied CAD']=10;assert.equal(reviews().length,1);
 assert.deepEqual(buildSessionBooks(t,today).receipts,[]);
 assert.equal(buildSessionBooks(t,today).rows.find(r=>r.scope==='session').status,'review');
 t.allocations[0].fields['Applied CAD']=20;t.bookings[0].fields.Player=['different child'];assert.equal(reviews().length,1);
});
test('Books recognizes reconciled advance payments and retains genuine review reasons',async()=>{
 for(const [paid,change] of [[30,''],[15,''],[40,'credit'],[30,'unverified'],[30,'roster'],[30,'rate']]){
  const [row]=await project(t=>{
   const date='2026-11-29', b=t.bookings[0].fields;
   Object.assign(b,{'Start date':date,'Covered dates':date,'Booking status':'Accepted','Billing basis':'Attendance','First session source ID':['SS-20261129-SU'],'Charge CAD':30,'Attendance-adjusted charge CAD':0,'Verified applied CAD':paid,'Balance CAD':-paid,'Due now CAD':0,'Payment Allocations':['alloc']});
   Object.assign(t.sessions[0].fields,{Date:date,'Session status':'Planned'});
   Object.assign(t.attendance[0].fields,{'Session date':date,'Attendance status':'Unmarked'});
   t.families[0].fields.Payments=['pay'];
   t.payments=[{id:'pay',fields:{Family:['f'],Direction:'Incoming',Verification:change==='unverified'?'Pending':'Verified',Method:'E-transfer','Amount CAD':paid}}];
   t.allocations=[{id:'alloc',fields:{Booking:['b'],Payment:['pay'],'Review status':'Verified allocation','Applied CAD':paid}}];
   if(change==='roster')t.sessions[0].fields.Attendance=[];
   if(change==='rate')b['Charge review']='Needs clarification';
  });
  if(change){assert.equal(row.status,'review',change);if(change==='credit')assert.match(row.reviewReason,/\$10\.00 credit/);}
  else{
   assert.equal(row.prepayment.status,paid===30?'Prepaid':'Partially prepaid');
   assert.equal(row.reviewReason,null);assert.deepEqual([row.amountCharged,row.amountPaid,row.amountDue,row.amountOutstanding,row.amountUpcoming],[0,paid,0,0,0]);
   assert.equal(row.prepayment.advanceAvailable,30-paid);
  }
 }
});

test('a player can prepay a confirmed attendance fee and later owes only the earned remainder',async()=>{
 const t=fixture(),{buildSessionBooks,unpaidSessionRows}=await books,day='2026-11-29';
 const b=t.bookings[0].fields,a=t.attendance[0].fields;
 delete t.players[0].fields.Family;delete b.Family;
 Object.assign(b,{'Start date':day,'Covered dates':day,'Booking status':'Accepted','Billing basis':'Attendance','First session source ID':['SS-20261129-SU'],'Charge CAD':30,
  'Attendance-adjusted charge CAD':0,'Verified applied CAD':0,'Balance CAD':0,'Due now CAD':0});
 Object.assign(a,{'Session date':day,'Attendance status':'Unmarked'});
 Object.assign(t.sessions[0].fields,{Date:day,'Session status':'Planned'});
 const report=date=>buildSessionBooks(t,date);
 assert.equal(report(today).rows[0].advanceAvailable,30);assert.deepEqual(unpaidSessionRows(report(today)),[]);
 b['Charge review']='Unconfirmed';assert.equal(report(today).rows[0].advanceAvailable,undefined);
 b['Charge review']='Agreed';
 t.payments=[{id:'p',fields:{Direction:'Incoming',Verification:'Verified',Method:'Cash','Amount CAD':10,'Family reference':'player:child','Players associated (not allocation)':['child']}}];
 t.allocations=[{id:'x',fields:{Payment:['p'],Booking:['b'],'Review status':'Verified allocation','Applied CAD':10}}];
 Object.assign(b,{'Verified applied CAD':10,'Balance CAD':-10,'Payment Allocations':['x']});
 const prepaid=report(today);
 assert.deepEqual([prepaid.rows[0].amountUpcoming,prepaid.rows[0].advanceAvailable],[0,20]);assert.deepEqual(unpaidSessionRows(prepaid),[]);
 assert.equal(prepaid.receipts[0].playerId,'child');
 Object.assign(a,{'Attendance status':'Present','Attended billing session':'friday'});
 Object.assign(b,{'Attendance-adjusted charge CAD':30,'Balance CAD':20,'Due now CAD':20});
 assert.equal(unpaidSessionRows(report(day))[0].amountDue,20);
});

test('scheduled weekly visits become payable once present; only confirmed camp, program and pass fees are upcoming',async()=>{
 const {buildSessionBooks}=await books;
 const date='2026-12-01', t=fixture(), a=t.attendance[0].fields, b=t.bookings[0].fields;
 Object.assign(t.sessions[0].fields,{Date:date,'Session status':'Planned'});
 Object.assign(a,{'Session date':date,'Attendance status':'Not marked'});
 Object.assign(b,{'Start date':date,'Covered dates':date,'Booking status':'Accepted','Billing basis':'Attendance',
  'Charge CAD':30,'Attendance-adjusted charge CAD':0,'Balance CAD':0,'Due now CAD':0,'Verified applied CAD':0,
  'First session source ID':['SS-20261201-TU-WOMEN'],'Upcoming booked CAD':30});
 const report=day=>buildSessionBooks(t,day).rows[0];
 const amounts=r=>[r.amountCharged,r.amountOutstanding,r.amountUpcoming,r.amountDue];
 for(const day of [today,date]){
  const row=report(day);
  assert.deepEqual(amounts(row),[0,0,0,0]);
  assert.deepEqual([row.status,row.billingTerms,row.conditionalRate,row.advanceAvailable],['upcoming','attendance',30,30]);
 }
 a['Attendance status']='Absent';
 assert.deepEqual([report(date).status,...amounts(report(date))],['no-charge',0,0,0,0]);
 Object.assign(a,{'Attendance status':'Present','Attended billing session':'friday'});
 Object.assign(b,{'Attendance-adjusted charge CAD':30,'Balance CAD':30,'Due now CAD':30});
 for(let replay=0;replay<2;replay++)assert.deepEqual([report(date).status,...amounts(report(date))],['due',30,30,0,30]);
 Object.assign(a,{'Attendance status':'Not marked','Attended billing session':null});
 Object.assign(b,{'First session source ID':[],'Charge CAD':60,'Attendance-adjusted charge CAD':0,'Balance CAD':0,'Due now CAD':0,'Upcoming booked CAD':60});
 const unknown=report(today);assert.deepEqual([unknown.billingTerms,unknown.amountUpcoming,unknown.amountOutstanding],['unconfirmed',0,0]);
 for(const terms of [
  {'Linked registration kinds':['SS-CAMP-DROPIN-V1']},
  {'Linked registration kinds':['SS-DAY-CAMP-V1']},
  {'First session source ID':['SS-20261201-TH-PROD']},
  {'First session source ID':['winter-christmas-am:2026-12-01']},
  {'Fixed-price package':true},
  {'Billing basis':'Pass or package'},
  {'Booking type':'Four consecutive sessions'}
 ]){
  const original={...b};Object.assign(b,terms);
  assert.deepEqual(amounts(report(today)),[60,60,60,0],JSON.stringify(terms));
  for(const k of Object.keys(terms))delete b[k];Object.assign(b,original);
 }
 Object.assign(b,{'Linked registration kinds':['SS-CAMP-DROPIN-V1'],'Payment Allocations':['alloc'],'Verified applied CAD':15,'Balance CAD':-15});
 t.families[0].fields.Payments=['pay'];
 t.payments=[{id:'pay',fields:{Family:['f'],Direction:'Incoming',Verification:'Verified',Method:'Cash','Amount CAD':15}}];
 t.allocations=[{id:'alloc',fields:{Booking:['b'],Payment:['pay'],'Review status':'Verified allocation','Applied CAD':15}}];
 assert.deepEqual([report(today).amountPaid,...amounts(report(today))],[15,60,45,45,0]);
});
test('a verified player credit appears in Books without a review while unclear ownership keeps the flag',async()=>{
 const {buildSessionBooks}=await books,t=fixture();
 t.families[0].fields.Payments=['receipt'];
 t.payments.push({id:'receipt',fields:{Family:['f'],'Credit owner':['child'],Verification:'Verified',Direction:'Incoming',Method:'Cash','Amount CAD':35,'Payment Allocations':['allocation']}});
 t.allocations.push({id:'allocation',fields:{Payment:['receipt'],Booking:['b'],'Review status':'Verified allocation','Amount CAD':20,'Applied CAD':20}});
 let report=buildSessionBooks(t,today);
 assert.equal(report.receipts[0].creditPlayerId,'child');
 assert.equal(report.receipts[0].unapplied,15);
 assert.ok(!report.rows.some(r=>r.scope==='family'));
 delete t.payments[0].fields['Credit owner'];
 report=buildSessionBooks(t,today);
 assert.equal(report.rows.find(r=>r.scope==='family').amountUnapplied,15);
});
