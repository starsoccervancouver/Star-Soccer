const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classifyMessage}=require('../private-attendance/gmail-message.mjs');
const {nativeRosterOverview}=require('../private-attendance/owner-overview.mjs');
const {placeCampRegistration,previewCampPlacement,verifyCampPlacement}=require('../private-attendance/camp-placement.mjs');

// Synthetic evidence. Use the public form field names and real Coach Desk
// projection, including the reverse links used by the family and Books views.
function fixture() {
  const dates=['2026-12-23','2026-12-24'], keys=dates.map(date=>'winter-christmas-pm:'+date);
  const now=new Date('2026-12-19T18:00:00Z');
  const body=['Registration version: SS-CAMP-DROPIN-V1','Client reference: SS-CAMP-SYNTHETIC',
    'Player name: Fictional Child','Player age: 9','Parent name: Fictional Adult','email: test@example.test',
    'Price CAD: 120','Camp week ID: christmas','Camp slot: pm','Covered dates: '+dates.join(', '),
    'Camp session keys: '+keys.join('; ')].join('\n');
  const event=classifyMessage({id:'ac10123456789001',threadId:'ac10123456789002',internalDate:String(now.getTime()),
    labelIds:['INBOX'],payload:{mimeType:'text/plain',headers:[
      {name:'From',value:'noreply@formspree.io'},{name:'Subject',value:'Star Soccer camp registration'},
      {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=formspree.io'}
    ],body:{data:Buffer.from(body).toString('base64url')}}},{},'owner@example.test');
  assert.ok(event.form);
  const family={id:'family',fields:{Email:event.contact,Players:['player'],'Website Registrations':['registration'],Bookings:[]}};
  const player={id:'player',fields:{Player:event.child,'Player status':'Active',Family:[family.id]}};
  const registration={id:'registration',fields:{Reference:event.reference,'Source Gmail ID':event.id,'Received at':event.received,
    Child:event.child,'Parent email':event.contact,'Registration kind':event.version,Status:'Needs review'}};
  const tables={sessions:dates.map((date,i)=>({id:'session'+i,fields:{Session:'Winter Camp',Date:date,
      'Source session ID':keys[i],Time:'12:30–3:30 PM',Venue:'Kitsilano Turf',
      'Session status':'Planned',Capacity:2,Attendance:[]}})),
    registrations:[registration],families:[family],players:[player],bookings:[],attendance:[],enrollments:[],reminders:[]};
  const names={sessions:'Dated Attendance (internal)',players:'Players',families:'Families',bookings:'Bookings',
    attendance:'Attendance',registrations:'Website Registrations',reminders:'RSVP Reminders',enrollments:'Recurring Enrollments'};
  const db={
    nativeCampPlacement:true,
    readCampRoster(){
      const records=new Map(Object.entries(names).map(([k,name])=>[name,new Map(tables[k].map(r=>[r.id,r.fields]))]));
      return nativeRosterOverview(records,[],'fixture',{},now.toISOString());
    },
    list(table,columns){
      return tables[table].map(({id,fields})=>({id,fields:structuredClone(Object.fromEntries(
        Object.entries(fields).filter(([key])=>columns.includes(key))))}));
    },
    save(table,fields,{key,id}){
      assert.ok(['registrations','bookings','attendance'].includes(table));
      let row=tables[table].find(row=>id?row.id===id:row.fields[key]===fields[key]);
      if(!row){
        row={id:table+tables[table].length,fields:{}};
        tables[table].push(row);
        if(table==='bookings'){family.fields.Bookings.push(row.id);row.fields.Attendance=[];}
        if(table==='attendance'){
          tables.sessions.find(s=>s.id===fields.Session[0]).fields.Attendance.push(row.id);
          tables.bookings.find(b=>b.id===fields.Booking[0]).fields.Attendance.push(row.id);
        }
      }
      Object.assign(row.fields,fields);
      return row;
    },
    saveMany(table,rows,options){return rows.map(f=>this.save(table,f,options));}
  };
  const input={event,registration,family,player,now};
  const verify=()=>verifyCampPlacement(db,{event,registrationId:registration.id,bookingId:tables.bookings[0]?.id});
  return {db,input,tables,verify};
}

test('read-only camp preview proposes only uncovered sessions after an interrupted write',async()=>{
  const {db,input,tables,verify}=fixture();
  const before=structuredClone(tables);
  const plan=await previewCampPlacement(db,input);
  assert.equal(plan.ready,true);
  assert.equal(plan.price,120);
  assert.equal(plan.bookingId,null);
  assert.deepEqual(plan.coverage.map(c=>c.attendanceId),[null,null]);
  assert.deepEqual(tables,before);
  const write=db.saveMany;
  db.saveMany=function(table,rows,options){
    this.save(table,rows[0],options);
    throw Error('interrupted');
  };
  await assert.rejects(placeCampRegistration(db,input),/interrupted/);
  db.saveMany=write;
  assert.equal((await verify()).placed,false);
  const partial=structuredClone(tables);
  const resume=await previewCampPlacement(db,input);
  assert.equal(resume.bookingId,'bookings0');
  assert.deepEqual(resume.coverage.map(c=>c.attendanceId),['attendance0',null]);
  assert.deepEqual(tables,partial);
  for(let i=0;i<2;i++){
    assert.equal((await placeCampRegistration(db,input)).placed,true);
    const seen=await verify();
    assert.equal(seen.placed,true);
    assert.deepEqual(seen.coverage.map(c=>[c.sessionId,c.attendanceId,c.key]),[
      ['session0','attendance0','winter-christmas-pm:2026-12-23'],
      ['session1','attendance1','winter-christmas-pm:2026-12-24']]);
    assert.equal(tables.bookings.length,1);
    assert.equal(tables.bookings[0].fields['Charge CAD'],120);
    assert.equal(tables.attendance.length,2);
    assert.ok(tables.attendance.every(a=>a.fields['Attendance status']==='Not marked'));
  }
});

test('a newly reconciled Sent link blocks an in-flight draft without invalidating placement',async()=>{
  const {db,input,verify}=fixture();
  const {registrationId,bookingId}=await placeCampRegistration(db,input);
  const claim={event:input.event,registrationId,bookingId,forDraft:true};
  assert.equal((await verifyCampPlacement(db,claim)).placed,true);
  input.registration.fields['Confirmation Gmail ID']='ac10123456789003';
  const pending=await verifyCampPlacement(db,claim);
  assert.equal(pending.placed,false);
  assert.match(pending.message,/sent confirmation/);
  assert.equal((await verify()).placed,true);
});

test('full, cancelled, conflicting and duplicate slots never place a partial camp',async()=>{
  for(const alter of [
    ({tables})=>{tables.sessions[1].fields['Expected headcount (owner reported)']=2;},
    ({tables})=>{tables.sessions[1].fields['Session status']='Cancelled';},
    ({tables})=>{tables.sessions[1].fields.Time='9 AM–noon';},
    ({tables})=>{tables.sessions.push({...tables.sessions[0],id:'competing'});},
    ({input})=>{input.event.quotedPrice='60';},
    ({input})=>{input.registration.fields.Family=['other'];},
    ({input})=>{input.registration.fields['Confirmation Gmail ID']='old';input.confirmationId='other';}
  ]){
    const f=fixture();alter(f);
    const before=structuredClone(f.tables);
    assert.equal((await previewCampPlacement(f.db,f.input)).ready,false);
    assert.equal((await placeCampRegistration(f.db,f.input)).placed,false);
    assert.deepEqual(f.tables,before);
  }
});

test('readback refuses ambiguous identity, broken links, stale or hidden sessions and a changing projection',async()=>{
  for(const alter of [
    ({tables})=>{tables.families.push({id:'other',fields:{'Secondary guardian email':'test@example.test'}});},
    ({tables})=>{tables.families[0].fields.Bookings=[];},
    ({tables})=>{tables.players[0].fields.Family=['other'];},
    ({tables})=>{tables.registrations[0].fields['Camp session keys']='winter-christmas-pm:2026-12-23';},
    ({tables})=>{tables.bookings[0].fields['First session']=['session1'];},
    ({tables})=>{tables.bookings[0].fields['Charge CAD']=60;},
    ({tables})=>{tables.bookings[0].fields.Attendance.pop();},
    ({tables})=>{tables.attendance[1].fields['Coverage approved']=false;},
    ({tables})=>{tables.attendance[1].fields['Session preparation status']='Excluded';},
    ({tables})=>{tables.sessions[1].fields.Attendance=[];},
    ({db})=>{delete db.readCampRoster;},
    ({db})=>{const stale=db.readCampRoster();stale.sessions[1].players=[];db.readCampRoster=()=>stale;},
    ({db})=>{const wrong=db.readCampRoster();wrong.sessions[1].id='unrelated';db.readCampRoster=()=>wrong;},
    ({db})=>{const wrong=db.readCampRoster();wrong.source='Airtable';db.readCampRoster=()=>wrong;},
    ({db})=>{let revision=0;db.projectionVersion=()=>++revision;}
  ]){
    const f=fixture();
    await placeCampRegistration(f.db,f.input);
    alter(f);
    const before=structuredClone(f.tables);
    assert.equal((await f.verify()).placed,false);
    assert.deepEqual(f.tables,before);
  }
});
