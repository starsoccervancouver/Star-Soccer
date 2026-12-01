const {test}=require('node:test');
const assert=require('node:assert/strict');
const loaded=import('../private-attendance/flexible-pass.mjs');
const id=n=>'rec'+String(n).padStart(14,'0');
const player=id(1), family=id(2), pass=id(3), otherProg=id(4), baseProg=id(5),drop=id(6);
const owner={role:'owner',email:'owner@example.invalid'}, now=new Date('2026-12-04T22:00:00Z');
function fixture({booking=false,linked=true}={}){
 const tables={players:new Map(),bookings:new Map(),attendance:new Map(),sessions:new Map(),enrollments:new Map()};
 const dates=['2026-12-02','2026-12-09','2026-12-16','2026-12-23'];
 const p={Family:[family],Bookings:[],Attendance:[],'Recurring Enrollments':[]};
 tables.players.set(player,p);
 const seats=[];
 function seat(date,program,mark,covered){
  const n=seats.length+1,s=id(100+n),a=id(200+n);
  const row={Player:[player],Session:[s],'Session date':date,'Coverage state':'Active','Attendance status':mark};
  tables.attendance.set(a,row);p.Attendance.push(a);
  tables.sessions.set(s,{Date:date,'Weekly program':[program],'Session status':'Planned',Session:'Weekly training',Attendance:[a]});
  if(covered){
   row[booking?'Booking':'Enrollment']=[pass];
   if(!booking)Object.assign(row,{'Billing schedule at date':'Four-session prepaid','Billing review':'Approved coverage','Coverage approved':true});
  }
  const v={row,a,s};seats.push(v);return v;
 }
 const source=dates.map((date,i)=>seat(date,baseProg,i===0?'Absent':'Not marked',linked));
 if(booking){
  tables.bookings.set(pass,{Player:[player],Family:[family],'Booking type':'Four consecutive sessions','Booking status':'Accepted','Charge review':'Agreed','Charge CAD':100,'Verified applied CAD':100,'Payment Allocations':[id(20)],'Covered dates':dates.join(', '),'Start date':dates[0],'First session':[source[0].s],Attendance:linked?source.map(x=>x.a):[]});
  p.Bookings.push(pass);
 }else{
  tables.enrollments.set(pass,{Player:[player],Family:[family],'Weekly program':[baseProg],'Enrollment status':'Active','Billing approval':'Approved','Billing schedule':'Four-session prepaid','Effective from':dates[0],'Prepaid covered from':dates[0],'Prepaid covered until':dates[3],Attendance:linked?source.map(x=>x.a):[]});
  p['Recurring Enrollments'].push(pass);
 }
 const target=seat('2026-12-04',otherProg,'Present',false);
 target.row.Booking=[drop];
 tables.bookings.set(drop,{Player:[player],Family:[family],Attendance:[target.a],'Booking type':'Drop-in','Booking status':'Accepted','Billing basis':'Attendance','Charge CAD':25,'Charge review':'Agreed','Start date':'2026-12-04','Covered dates':'2026-12-04','First session':[target.s],'Verified applied CAD':0});
 p.Bookings.push(drop);
 const written=[];
 const db={async list(t,fields,filter){
  const ids=[...filter.matchAll(/rec[A-Za-z0-9]{14}/g)].map(x=>x[0]);
  return ids.filter(id=>tables[t].has(id)).map(id=>({id,fields:structuredClone(tables[t].get(id))}));
 },async save(table,fields,{id}){
  written.push({table,id,fields:structuredClone(fields)});
  if(db.fault?.(table,id,fields))throw Error('transient');
  Object.assign(tables[table].get(id),fields);
 }};
 const preview=async()=> (await loaded).previewPassVisits(db,{attendanceId:target.a},{now});
 const apply=async(option,attendanceId=target.a,commandId='command-one',actor=owner)=>(await loaded).applyPassVisit(db,{attendanceId,passId:option.passId,sourceAttendanceId:option.sourceAttendanceId,commandId,revision:option.revision},{now,actor});
 const automatic=async(sh)=>(await loaded).checkAutomaticPassVisit(db,{attendanceId:sh.a,playerId:player,sessionId:sh.s},{now});
 return {tables,db,source,seat,target,written,preview,apply,automatic,p};
}
test('approved substitution spends a single forfeited slot, preserves absences and purchase, and retries reuse it',async()=>{
 const f=fixture(),first=await f.preview();const o=first.options.find(x=>x.sourceAttendanceId===f.source[0].a);
 assert.equal(o.used,0);assert.equal(o.forfeited,1);assert.equal(o.reserved,3);
 const original=structuredClone(f.tables.bookings.get(drop));
 assert.deepEqual(await f.apply(o),{applied:true,duplicate:false});
 assert.deepEqual(await f.apply(o,f.target.a,'command-two'),{applied:true,duplicate:true});
 assert.equal(f.source[0].row['Attendance status'],'Absent');assert.deepEqual(f.source[0].row.Enrollment,[]);
 assert.equal(f.target.row['Attendance status'],'Present');assert.deepEqual(f.target.row.Enrollment,[pass]);assert.deepEqual(f.target.row.Booking,[]);
 assert.deepEqual(f.tables.bookings.get(drop),original);assert.equal(f.written.length,4);
 assert.equal((await f.automatic(f.target)).state,'covered');
 assert.equal((await f.automatic(f.source[0])).state,'uncovered');
});
test('four sessions in the same week are allowed and a fifth across programs adds no extra pass use',async()=>{
 const f=fixture({linked:false});
 for(let i=0;i<4;i++){
  const v=f.seat('2026-12-0'+(i+2),i%2?baseProg:otherProg,'Present',false);
  const preview=await (await loaded).previewPassVisits(f.db,{attendanceId:v.a},{now});
  assert.equal(preview.options[0].used,i);
  await f.apply(preview.options[0],v.a,'command-'+String(i));
 }
 assert.deepEqual((await f.preview()).options,[]);
 const fifth=f.seat('2026-12-07',baseProg,'Not marked',true);
 const res=await f.automatic(fifth);
 assert.equal(res.state,'uncovered');assert.deepEqual(res.passIds,[pass]);assert.deepEqual(fifth.row.Enrollment,[]);
 assert.equal(fifth.row['Pass visit assignment'],'released:'+pass);
 assert.equal(fifth.row['Attendance status'],'Not marked');
});
test('a preview cannot change records after its source was marked present; a pass cannot fund an unrelated player, unpaid package or protected payment',async()=>{
 const f=fixture(),opt=(await f.preview()).options[0];f.source[0].row['Attendance status']='Present';
 await assert.rejects(f.apply(opt),e=>e.code==='PASS_VISIT_CHANGED');assert.equal(f.written.length,0);
 const paid=fixture();paid.tables.bookings.get(drop)['Verified applied CAD']=25;assert.deepEqual((await paid.preview()).options,[]);
 const z=fixture({booking:true});z.tables.bookings.get(pass)['Verified applied CAD']=0;assert.deepEqual((await z.preview()).options,[]);
 const unrelated=fixture();unrelated.tables.enrollments.get(pass).Player=[id(87)];assert.deepEqual((await unrelated.preview()).options,[]);
 const unfinished=fixture({booking:true});unfinished.tables.bookings.get(pass)['Covered dates']='2026-12-02';assert.deepEqual((await unfinished.preview()).options,[]);
 await assert.rejects(f.apply(opt,f.target.a,'command-unauthorized',{role:'admin'}),e=>e.code==='ACCESS_DENIED');
});
test('paid four-date booking accepts a different dated session, including a future reserved date with no attendance link',async()=>{
 const f=fixture({booking:true,linked:false}),options=(await f.preview()).options;
 assert.equal(options.length,3);assert.ok(options.every(o=>o.sourceAttendanceId===null&&o.sourceLabel.includes('reserved pass date')));
 const next=options.find(o=>o.sourceLabel.includes('2026-12-09'));
 const b=f.tables.bookings.get(pass),moneyBefore=[b['Charge CAD'],b['Verified applied CAD'],b['Payment Allocations']];
 await f.apply(next);await f.apply(next,f.target.a,'command-another');
 assert.deepEqual(f.target.row.Booking,[pass]);assert.equal(f.target.row['Pass visit assignment'],'use:'+pass);
 assert.deepEqual([b['Charge CAD'],b['Verified applied CAD'],b['Payment Allocations']],moneyBefore);
 const moved=f.source[1];moved.row.Booking=[pass];
 assert.equal((await f.automatic(moved)).state,'uncovered');assert.deepEqual(moved.row.Booking,[]);assert.equal(moved.row['Pass visit assignment'],'released:'+pass);
 const remaining=f.source[2];remaining.row.Booking=[pass];assert.equal((await f.automatic(remaining)).state,'covered');
});
test('temporary failure after source transfer recovers from the durable claim with either a second command or normal attendance',async()=>{
 for(const retry of ['owner','attendance']){
  const f=fixture(),option=(await f.preview()).options[0];
  f.db.fault=(t,id)=>id===f.target.a;
  await assert.rejects(f.apply(option),/transient/);delete f.db.fault;
  assert.equal(f.source[0].row['Pass visit assignment'],'released:'+pass);
  const preview=await f.preview();assert.equal(preview.options[0].revision,option.revision);
  if(retry==='owner')await f.apply(option,f.target.a,'command-retry');
  else assert.equal((await f.automatic(f.target)).state,'covered');
  const journal=JSON.parse(f.tables.enrollments.get(pass)['Pass visit assignments']);
  assert.equal(journal.pending,null);assert.equal(journal.slots.filter(s=>s.row===f.target.a).length,1);
 }
});
test('changed target after interrupted owner use stays under review and cannot be overwritten by a retry',async()=>{
 const f=fixture(),o=(await f.preview()).options[0];f.db.fault=(t,id)=>id===f.target.a;
 await assert.rejects(f.apply(o),/transient/);delete f.db.fault;f.target.row['Attendance status']='Absent';
 await assert.rejects(f.apply(o),e=>e.code==='PASS_VISIT_REVIEW');
 assert.equal(f.target.row['Attendance status'],'Absent');assert.deepEqual(f.target.row.Booking,[drop]);
});
test('flexible paid pass spends four credits across different weekly programs and retries do not spend twice',async()=>{
 const f=fixture({booking:true,linked:false});
 const passRow=f.tables.bookings.get(pass);
 passRow.Notes='Flexible pass credits: 4';
 passRow['Covered dates']='2026-12-02, 2026-12-09, 2026-12-16';
 const {checkAutomaticPassVisit}=await loaded;
 const entries=[f.target,...[1,2,3,4].map(i=>f.seat('2027-01-0'+i,i%2?baseProg:otherProg,'Present',false))];
 delete f.target.row.Booking;
 for(const [i,visit] of entries.entries()){
  const args={attendanceId:visit.a,playerId:player,sessionId:visit.s};
  const first=await checkAutomaticPassVisit(f.db,args,{now});
  assert.equal(first.state,i<4?'covered':'uncovered');
  const again=await checkAutomaticPassVisit(f.db,args,{now});
  assert.equal(again.state,i<4?'covered':'uncovered');
 }
 const journal=JSON.parse(passRow['Pass visit assignments']);
 assert.equal(journal.slots.filter(Boolean).length,4);
});
