const test = require('node:test');
const assert = require('node:assert/strict');
const id = n => 'rec'+String(n).padStart(14,'0');

function fixture() {
  const input = {playerId:id(1),sessionId:id(2),attendanceId:id(3)};
  const session = {date:'2026-11-27',programId:id(7),players:[{playerId:id(1)}]};
  const rows = {
    sessions:[{id:id(2),fields:{Date:'2026-11-27','Weekly program':[id(7)],'Session rate CAD':25}}],
    programs:[{id:id(7),fields:{'Drop-in CAD':25}}],
    players:[{id:id(1),fields:{Family:[id(4)],'Recurring Enrollments':[id(5)]}}],
    attendance:[{id:id(3),fields:{Player:[id(1)],Session:[id(2)],Enrollment:[id(5)],'Coverage state':'Active','Expected per-session CAD':30}}],
    enrollments:[{id:id(5),fields:{'Enrollment status':'Active','Effective from':'2026-10-01',Player:[id(1)],Family:[id(4)],'Weekly program':[id(7)],'Billing approval':'Approved','Billing schedule':'Per session','Agreed per-session CAD':30}}],
    bookings:[]
  };
  const db = {
    list:async (table,fields,filter) => rows[table].filter(r=>filter.startsWith('{Source booking ID}') ?
      filter.includes(r.fields['Source booking ID']) : filter.includes(r.id)),
    async save(table,data,options) {
      if (options.id) {
        if (table==='attendance' && data.Booking) {
          for (const booking of rows.bookings) {
            const ids=(booking.fields.Attendance||[]).filter(attendance=>attendance!==options.id);
            if(data.Booking.includes(booking.id))ids.push(options.id);
            booking.fields.Attendance=ids;
          }
        }
        return Object.assign(rows[table].find(r=>r.id===options.id).fields,data);
      }
      assert.equal(options.key,'Source booking ID');
      const row={id:id(8),fields:data};
      row.fields['Billing basis']='Attendance';
      rows[table].push(row);
      rows.attendance[0].fields.Booking=[row.id];
      rows.players[0].fields.Bookings=[row.id];
      return row;
    }
  };
  return {input,session,rows,db};
}

test('a present visit uses the dated session rate rather than an older player agreement, across retries',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  await prepareAttendedVisit(db,input,session);
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings.length,1);
  assert.deepEqual(rows.bookings[0].fields.Player,[input.playerId]);
  assert.deepEqual(rows.bookings[0].fields.Attendance,[input.attendanceId]);
  assert.equal(rows.bookings[0].fields['Charge CAD'],25);
});

test('valid pass, uncertain pass, historical date and duplicate roster entries do not create visit fees',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for (const scenario of ['pass','uncertain','historical','duplicate']) {
    const {input,session,rows,db}=fixture();
    if(scenario==='historical') session.date='2026-11-20';
    if(scenario==='duplicate') session.players.push({playerId:id(1)});
    if(['pass','uncertain'].includes(scenario)) Object.assign(rows.enrollments[0].fields,
      {'Billing schedule':'Four-session prepaid','Prepaid covered from':'2026-11-01','Prepaid covered until':scenario==='pass'?'2026-12-01':undefined});
    await prepareAttendedVisit(db,input,session);
    assert.equal(rows.bookings.length,0);
    if(scenario==='pass') assert.equal(rows.attendance[0].fields['Billing review'],'Approved coverage');
    if(['uncertain','duplicate'].includes(scenario)) assert.equal(rows.attendance[0].fields['Billing review'],'Needs reconciliation');
  }
});

test('an unknown session rate creates a price-review line with no invented charge',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  delete rows.sessions[0].fields['Session rate CAD'];
  delete rows.programs[0].fields['Drop-in CAD'];
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings[0].fields['Charge review'],'Needs pricing confirmation');
  assert.equal(rows.bookings[0].fields['Charge CAD'],undefined);
});

test('an existing dated booking is repriced without changing recorded payments',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  rows.attendance[0].fields.Booking=[id(8)];
  rows.bookings.push({id:id(8),fields:{Player:[input.playerId],Family:[id(4)],Attendance:[input.attendanceId],
    'First session':[input.sessionId],'Start date':session.date,'Covered dates':session.date,'Booking status':'Accepted',
    'Booking type':'Drop-in','Billing basis':'Attendance','Charge review':'Agreed','Charge CAD':30,
    'Agreed per-visit CAD':30,'Payment Allocations':[id(20)]}});
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings[0].fields['Charge CAD'],25);
  assert.equal(rows.bookings[0].fields['Agreed per-visit CAD'],25);
  assert.deepEqual(rows.bookings[0].fields['Payment Allocations'],[id(20)]);
});

test('past charges, fixed packages and passes keep their agreed prices',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for(const kind of ['past','pass','package']){
    const {input,session,rows,db}=fixture();
    if(kind==='past')session.date='2026-11-26';
    rows.attendance[0].fields.Booking=[id(8)];
    rows.bookings.push({id:id(8),fields:{Player:[input.playerId],Attendance:[input.attendanceId],
      'First session':[input.sessionId],'Start date':session.date,'Covered dates':session.date,'Booking status':'Accepted',
      'Billing basis':kind==='past'?'Attendance':'Pass or package',
      'Booking type':kind==='pass'?'Four consecutive sessions':'Drop-in',
      'Fixed-price package':kind==='package','Charge review':'Agreed','Charge CAD':185}});
    await prepareAttendedVisit(db,input,session);
    assert.equal(rows.bookings[0].fields['Charge CAD'],185,kind);
  }
});

test('a free dated session and the weekly fallback use their actual prices',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for(const kind of ['free','fallback']){
    const {input,session,rows,db}=fixture();
    if(kind==='free')rows.sessions[0].fields['Session rate CAD']=0;
    else delete rows.sessions[0].fields['Session rate CAD'];
    await prepareAttendedVisit(db,input,session);
    assert.equal(rows.bookings[0].fields['Charge CAD'],kind==='free'?0:25);
  }
});

test('a player without a family still gets their own attendance-priced booking',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  delete rows.players[0].fields.Family;
  delete rows.players[0].fields['Recurring Enrollments'];
  delete rows.attendance[0].fields.Enrollment;
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings[0].fields['Charge CAD'],25);
  assert.equal(rows.bookings[0].fields.Family,undefined);
  assert.deepEqual(rows.bookings[0].fields.Player,[input.playerId]);
});

test('a shared drop-in booking with incompatible session rates is held for review',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  rows.attendance[0].fields.Booking=[id(8)];
  rows.bookings.push({id:id(8),fields:{Player:[input.playerId],Attendance:[input.attendanceId,id(9)],
    'First session':[input.sessionId],'Start date':session.date,'Covered dates':session.date+', 2026-12-04','Booking status':'Accepted',
    'Booking type':'Drop-in','Billing basis':'Attendance','Charge review':'Agreed','Charge CAD':60,'Agreed per-visit CAD':30}});
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.attendance[0].fields['Billing review'],'Needs reconciliation');
  assert.equal(rows.bookings[0].fields['Charge CAD'],60);
});

test('a drop-in linked to explicitly prepaid attendance is held instead of being repriced',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  Object.assign(rows.attendance[0].fields,{Booking:[id(8)],'Billing schedule at date':'Four-session prepaid','Coverage approved':true});
  rows.bookings.push({id:id(8),fields:{Player:[input.playerId],Attendance:[input.attendanceId],
    'First session':[input.sessionId],'Start date':session.date,'Covered dates':session.date,'Booking status':'Accepted',
    'Booking type':'Drop-in','Billing basis':'Attendance','Charge review':'Agreed','Charge CAD':30}});
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.attendance[0].fields['Billing review'],'Needs reconciliation');
  assert.equal(rows.bookings[0].fields['Charge CAD'],30);
});

test('an owner-cancelled booking is never reopened by a retried attendance write',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {input,session,rows,db}=fixture();
  rows.bookings.push({id:id(8),fields:{'Booking status':'Cancelled','Source booking ID':'VISIT-'+input.sessionId+'-'+input.playerId}});
  await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings.length,1);
  assert.equal(rows.bookings[0].fields['Booking status'],'Cancelled');
  assert.equal(rows.attendance[0].fields['Billing review'],'Needs reconciliation');
});
test('unpriced weekly visits use the club default unless a pass or an explicit price for that visit applies',async()=>{
 const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
 for(const mode of ['walk-in','linked','pass','agreed','listed','enrollment','invalid']){
  const {input,session,rows,db}=fixture();session.date=rows.sessions[0].fields.Date='2026-11-29';
  delete rows.sessions[0].fields['Session rate CAD'];delete rows.programs[0].fields['Drop-in CAD'];
  delete rows.attendance[0].fields['Expected per-session CAD'];
  if(mode==='pass')Object.assign(rows.enrollments[0].fields,{'Billing schedule':'Four-session prepaid','Prepaid covered from':'2026-11-01','Prepaid covered until':'2026-12-01'});
  else if(mode==='enrollment')rows.enrollments[0].fields['Agreed per-session CAD']=18;
  else{delete rows.players[0].fields['Recurring Enrollments'];delete rows.attendance[0].fields.Enrollment;}
  if(mode==='invalid')rows.sessions[0].fields['Session rate CAD']=-3;
  if(['linked','agreed','listed'].includes(mode)){
   rows.attendance[0].fields.Booking=[id(8)];rows.players[0].fields.Bookings=[id(8)];
   rows.bookings.push({id:id(8),fields:{Player:[input.playerId],Family:[id(4)],Attendance:[input.attendanceId],'First session':[input.sessionId],'Start date':session.date,'Booking status':'Accepted','Booking type':'Drop-in','Billing basis':'Attendance',...(mode==='agreed'||mode==='listed'?{'Charge review':'Agreed','Charge CAD':20}:{}),...(mode==='agreed'?{'Agreed per-visit CAD':20}:{})}});
  }
  await prepareAttendedVisit(db,input,session);await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings.length,mode==='pass'||mode==='invalid'?0:1,mode);
  if(mode==='invalid')assert.equal(rows.attendance[0].fields['Billing review'],'Needs reconciliation');
  const expected=mode==='pass'||mode==='invalid'?undefined:mode==='agreed'?20:30;
  assert.equal(rows.bookings[0]?.fields['Charge CAD'],expected,mode);
 }
});
test('a known expiry bills once unless replacement coverage includes the visit',async()=>{
 const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
 for(const replacement of [false,true]){
  const {input,session,rows,db}=fixture();
  rows.sessions[0].fields['Session rate CAD']=30;
  const expired=rows.enrollments[0];
  Object.assign(expired.fields,{'Billing schedule':'Four-session prepaid','Prepaid covered from':'2026-11-01','Prepaid covered until':'2026-11-26'});
  Object.assign(rows.attendance[0].fields,{'Billing schedule at date':'Four-session prepaid','Coverage approved':true});
  if(replacement){
   rows.enrollments.push({id:id(9),fields:{...expired.fields,'Prepaid covered from':session.date,'Prepaid covered until':'2026-12-20'}});
   rows.players[0].fields['Recurring Enrollments'].push(id(9));
  }
  await prepareAttendedVisit(db,input,session);await prepareAttendedVisit(db,input,session);
  assert.equal(rows.bookings.length,replacement?0:1);
  if(replacement){
   assert.equal(rows.attendance[0].fields['Billing review'],'Approved coverage');
   assert.deepEqual(rows.attendance[0].fields.Enrollment,[id(9)]);
  }
  else assert.equal(rows.bookings[0].fields['Charge CAD'],30);
 }
});

function weeklyFriday() {
  const f=fixture();
  f.session.date=f.rows.sessions[0].fields.Date='2026-12-04';
  return f;
}
function addDropIn({rows,input,session},extra={}) {
  const booking={id:id(8),fields:{Player:[input.playerId],Family:[id(4)],Attendance:[input.attendanceId],
    'First session':[input.sessionId],'Start date':session.date,'Covered dates':session.date,'Booking status':'Accepted',
    'Booking type':'Drop-in','Billing basis':'Attendance','Charge review':'Agreed','Charge CAD':30,...extra}};
  rows.bookings.push(booking);
  rows.players[0].fields.Bookings=[booking.id];
  rows.attendance[0].fields.Booking=[booking.id];
  return booking;
}
function fridayPass(enrollment) {
  Object.assign(enrollment.fields,{'Billing schedule':'Four-session prepaid','Prepaid covered from':'2026-12-01','Prepaid covered until':'2026-12-20'});
}

test('weekly switch uses the attended program price despite another ordinary enrollment or a pass for Wednesday only',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for (const mode of ['linked Wednesday','unrelated Wednesday pass','unknown linked enrollment','future pass']) {
    const {input,session,rows,db}=weeklyFriday();
    delete rows.sessions[0].fields['Session rate CAD']; // Friday program is $25.
    if(mode==='future pass') {
      fridayPass(rows.enrollments[0]);
      rows.enrollments[0].fields['Prepaid covered from']='2026-12-11';
      Object.assign(rows.attendance[0].fields,{'Billing schedule at date':'Four-session prepaid','Coverage approved':true});
    } else {
      rows.enrollments[0].fields['Weekly program']=[id(20)];
      if(mode==='unrelated Wednesday pass') {
        fridayPass(rows.enrollments[0]);
        delete rows.attendance[0].fields.Enrollment;
      }
      if(mode==='unknown linked enrollment')rows.attendance[0].fields.Enrollment=[id(10)];
    }
    await prepareAttendedVisit(db,input,session);
    await prepareAttendedVisit(db,input,session);
    if(mode==='unknown linked enrollment'){
      assert.equal(rows.bookings.length,0);
      assert.equal(rows.attendance[0].fields['Billing review'],'Needs reconciliation');
    } else {
      assert.equal(rows.bookings.length,1,mode);
      assert.equal(rows.bookings[0].fields['Charge CAD'],25,mode);
    }
  }
});

test('the covering pass wins over a separate ordinary visit, including an advance payment, without retry writes',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for(const mode of ['attached','unattached','paid']){
    const f=weeklyFriday();
    const booking=addDropIn(f,mode==='paid'?{'Payments':[id(45)],'Payment Allocations':[id(46)],'Verified applied CAD':25}:{});
    const original={...booking.fields};
    if(mode==='unattached'){delete f.rows.attendance[0].fields.Booking;booking.fields.Attendance=[];}
    fridayPass(f.rows.enrollments[0]);
    const originalSave=f.db.save.bind(f.db);
    let writes=0;
    f.db.save=async(...args)=>{writes++;return originalSave(...args);};
    await prepareAttendedVisit(f.db,f.input,f.session);
    const a=f.rows.attendance[0].fields;
    assert.deepEqual(a.Booking||[],[],mode);
    assert.deepEqual(a.Enrollment,[f.rows.enrollments[0].id],mode);
    assert.equal(a['Billing review'],'Approved coverage',mode);
    assert.deepEqual(booking.fields,{...original,Attendance:[]},mode);
    assert.equal(writes,1,mode);
    await prepareAttendedVisit(f.db,f.input,f.session);
    assert.equal(f.rows.bookings.length,1,mode);
    assert.equal(writes,1,mode);
  }
});

test('a conflicting linked weekly rate, coverage or family is flagged before Present can accrue the wrong fee',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for(const mode of ['shared rate','unverified pass','family mismatch','ambiguous passes']){
    const f=weeklyFriday();
    const booking=addDropIn(f);
    if(mode==='shared rate')Object.assign(booking.fields,{'Agreed per-visit CAD':30,'Covered dates':'2026-12-04, 2026-12-11'});
    if(mode==='unverified pass'){
      fridayPass(f.rows.enrollments[0]);delete f.rows.enrollments[0].fields['Prepaid covered until'];
    }
    if(mode==='family mismatch')booking.fields.Family=[id(10)];
    if(mode==='ambiguous passes'){
      fridayPass(f.rows.enrollments[0]);f.rows.enrollments.push({id:id(10),fields:{...f.rows.enrollments[0].fields}});
      f.rows.players[0].fields['Recurring Enrollments'].push(id(10));delete f.rows.attendance[0].fields.Enrollment;
    }
    await assert.rejects(prepareAttendedVisit(f.db,f.input,f.session),/ATTENDANCE_BILLING_REVIEW/,mode);
    assert.equal(f.rows.attendance[0].fields['Billing review'],'Needs reconciliation',mode);
    assert.equal(booking.fields['Charge CAD'],30,mode);
    assert.equal(f.rows.bookings.length,1,mode);
  }
});

test('an explicitly agreed complimentary weekly visit keeps its zero fee',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const f=weeklyFriday();
  const booking=addDropIn(f,{'Charge CAD':0,'Agreed per-visit CAD':0});
  await prepareAttendedVisit(f.db,f.input,f.session);
  assert.equal(booking.fields['Charge CAD'],0);
  assert.equal(booking.fields['Agreed per-visit CAD'],0);
});

test('an independent booking for the same player on the same day does not override the attended session',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const f=weeklyFriday(), booking=addDropIn(f);
  const other={id:id(24),fields:{...booking.fields,'First session':[id(25)],Attendance:[id(26)],'Charge CAD':40}};
  f.rows.players[0].fields.Bookings.push(other.id);
  f.rows.bookings.push(other);
  await prepareAttendedVisit(f.db,f.input,f.session,{holdWeeklyCharge:true});
  assert.equal(booking.fields['Charge CAD'],25);
  assert.equal(other.fields['Charge CAD'],40);
  assert.equal(f.rows.attendance[0].fields['Hold weekly visit charge'],undefined);
});

test('live hold withholds only the conflicting visit and releases after the corrected rate is saved',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const f=weeklyFriday();
  const booking=addDropIn(f,{'Agreed per-visit CAD':30,'Covered dates':'2026-12-04, 2026-12-11'});
  const writes=[],save=f.db.save.bind(f.db);
  let failPricing=false;
  f.db.save=async(table,values,options)=>{
    if(failPricing && table==='bookings')throw Error('AIRTABLE_UNAVAILABLE');
    writes.push({table,values});
    return save(table,values,options);
  };
  const prepare=()=>prepareAttendedVisit(f.db,f.input,f.session,{holdWeeklyCharge:true});
  await prepare();await prepare();
  assert.deepEqual(writes,[{table:'attendance',values:{'Hold weekly visit charge':true,'Billing review':'Needs reconciliation'}}]);
  assert.equal(booking.fields['Agreed per-visit CAD'],30);
  assert.equal(f.rows.bookings.length,1);
  booking.fields['Covered dates']=f.session.date;
  failPricing=true;
  await assert.rejects(prepare(),/AIRTABLE_UNAVAILABLE/);
  assert.equal(f.rows.attendance[0].fields['Hold weekly visit charge'],true);
  failPricing=false;
  await prepare();await prepare();
  assert.deepEqual(writes.map(w=>w.table),['attendance','bookings','attendance']);
  assert.equal(booking.fields['Charge CAD'],25);
  assert.equal(f.rows.attendance[0].fields['Hold weekly visit charge'],false);
});

test('resolving an uncertain pass clears its charge hold together with the pass relink',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const f=weeklyFriday();
  const booking=addDropIn(f,{'Payment Allocations':[id(10)],'Verified applied CAD':25});
  fridayPass(f.rows.enrollments[0]);
  delete f.rows.enrollments[0].fields['Prepaid covered until'];
  const writes=[],save=f.db.save.bind(f.db);
  f.db.save=async(table,values,options)=>{writes.push({table,values});return save(table,values,options);};
  const prepare=()=>prepareAttendedVisit(f.db,f.input,f.session,{holdWeeklyCharge:true});
  await prepare();await prepare();
  assert.deepEqual(writes,[{table:'attendance',values:{'Hold weekly visit charge':true,'Billing review':'Needs reconciliation'}}]);
  f.rows.enrollments[0].fields['Prepaid covered until']='2026-12-20';
  await prepare();await prepare();
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1].values,{'Booking':[],'Enrollment':[id(5)],'Billing schedule at date':'Four-session prepaid','Coverage approved':true,'Billing review':'Approved coverage','Hold weekly visit charge':false});
  assert.equal(booking.fields['Verified applied CAD'],25);
  assert.deepEqual(booking.fields['Payment Allocations'],[id(10)]);
});

test('four-slot allocator is authoritative ahead of linked or implicit pass handling, including repeat marks',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  for (const result of ['covered','uncovered','review','stale','wrong release','released','none']) {
    const f=weeklyFriday(), a=f.rows.attendance[0].fields;
    fridayPass(f.rows.enrollments[0]);
    let checks=0;
    const options={holdWeeklyCharge:true,checkPassVisit:async(db,keys)=>{
      assert.equal(db,f.db);
      assert.deepEqual(keys,{attendanceId:f.input.attendanceId,sessionId:f.input.sessionId,playerId:f.input.playerId});
      checks++;
      if (['uncovered','stale','wrong release','released'].includes(result)) {
        // A released seat no longer has implicit enrollment coverage. The
        // allocator never removes genuine registration evidence.
        delete a.Enrollment;
        if (result!=='uncovered')a['Preparation registration kind']=['SS-PASS-V1'];
        if (result==='released' || result==='wrong release')a['Pass visit assignment']='released:'+id(result==='released'?5:99);
        return {state:'uncovered',passIds:[id(5)]};
      }
      if (result==='none') delete a.Enrollment;
      return {state:result};
    }};
    if(result==='covered')addDropIn(f); // The allocator is consulted even for a previously linked seat.
    await prepareAttendedVisit(f.db,f.input,f.session,options);
    await prepareAttendedVisit(f.db,f.input,f.session,options);
    assert.equal(checks,2,result);
    if(['stale','wrong release','review'].includes(result)){
      assert.equal(a['Hold weekly visit charge'],true,result);
      assert.equal(f.rows.bookings.length,0,result);
    } else if(result==='covered'){
      assert.equal(f.rows.bookings[0].fields['Charge CAD'],30);
      assert.equal(f.rows.bookings.length,1);
    }else{
      assert.equal(f.rows.bookings[0].fields['Charge CAD'],25,result);
      assert.equal(f.rows.bookings.length,1,result);
      assert.notEqual(a['Billing schedule at date'],'Four-session prepaid');
    }
  }
});

test('full weekly attendance path covers the fourth visit and bills the fifth at Friday pricing exactly once',async()=>{
  const {prepareAttendedVisit}=await import('../private-attendance/attendance-billing.mjs');
  const {checkAutomaticPassVisit}=await import('../private-attendance/flexible-pass.mjs');
  for(const previous of [3,4]){
    const f=weeklyFriday(),target=f.rows.attendance[0],player=f.rows.players[0].fields;
    const pass=f.rows.enrollments[0];
    fridayPass(pass);
    pass.fields['Prepaid covered from']='2026-11-30';
    delete target.fields.Enrollment;
    target.fields['Attendance status']='Not marked';
    player.Attendance=[target.id];
    for(let i=0;i<previous;i++){
      const date=['2026-11-30','2026-12-01','2026-12-02','2026-12-03'][i];
      const attendanceId=id(50+i), sessionId=id(60+i);
      f.rows.sessions.push({id:sessionId,fields:{Session:'Weekly training',Date:date,'Weekly program':[f.session.programId],
        'Session status':'Completed',Attendance:[attendanceId]}});
      f.rows.attendance.push({id:attendanceId,fields:{Player:[f.input.playerId],Session:[sessionId],Enrollment:[pass.id],
        'Session date':date,'Attendance status':'Present','Coverage state':'Active','Billing schedule at date':'Four-session prepaid',
        'Coverage approved':true,'Billing review':'Approved coverage'}});
      player.Attendance.push(attendanceId);
    }
    const options={holdWeeklyCharge:true,checkPassVisit:checkAutomaticPassVisit};
    await prepareAttendedVisit(f.db,f.input,f.session,options);
    target.fields['Attendance status']='Present';
    await prepareAttendedVisit(f.db,f.input,f.session,options);
    if(previous===3){
      assert.equal(target.fields['Pass visit assignment'],'use:'+pass.id);
      assert.equal(JSON.parse(pass.fields['Pass visit assignments']).slots.filter(Boolean).length,4);
      assert.equal(f.rows.bookings.length,0);
    }else{
      assert.equal(f.rows.bookings.length,1);
      assert.equal(f.rows.bookings[0].fields['Charge CAD'],25);
      assert.deepEqual(f.rows.bookings[0].fields['First session'],[f.input.sessionId]);
      assert.deepEqual(target.fields.Booking,[f.rows.bookings[0].id]);
      assert.notEqual(target.fields['Hold weekly visit charge'],true);
    }
  }
});
