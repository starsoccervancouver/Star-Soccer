import {createHash} from 'node:crypto';
import {CoachError} from './coach-store.mjs';

// The caller serializes attendance marks and pass use through the same club writer.
// A pass owns at most four stable slots. Its Airtable journal is committed before
// mirroring coverage onto attendance, so a retry never spends another slot.
const register = 'Pass visit assignments';
const marker = 'Pass visit assignment';
const idPattern = /^rec[A-Za-z0-9]{14}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const vancouver = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});
const policy = 'Check the player, pass dates, payment and linked attendance before applying coverage.';
class Review extends Error {}
const requireMatch = (test, message=policy) => { if (!test) throw new Review(message); };
const one = a => Array.isArray(a) && a.length===1 ? a[0] : null;
const only = (a,id) => one(a)===id;
const dateOK = d => typeof d==='string' && datePattern.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const perPass = b => b['Booking type']==='Four consecutive sessions'||(b['Linked registration kinds']||[]).includes('SS-PASS-V1');
const recognized = b => ['Accepted','Completed'].includes(b['Booking status']);
const datesOf = b => [...new Set(String(b['Covered dates']||'').match(/\d{4}-\d{2}-\d{2}/g)||[])].sort();
const fieldNames = {
 attendance:['Player','Session','Session date','Attendance status','Coverage state','Booking','Enrollment','Billing schedule at date','Billing review','Coverage approved','Hold weekly visit charge','Preparation registration kind',marker],
 players:['Player','Family','Bookings','Attendance','Recurring Enrollments'],
 sessions:['Date','Session','Session status','Weekly program','Attendance','Time'],
 bookings:['Player','Family','Attendance','First session','Start date','Covered dates','Booking type','Booking status','Billing basis','Charge CAD','Charge review','Verified applied CAD','Payment Allocations','Payments','Fixed-price package','Linked registration kinds','Notes',register],
 enrollments:['Player','Family','Weekly program','Enrollment status','Effective from','Effective until','Billing schedule','Billing approval','Prepaid covered from','Prepaid covered until','Approved coverage expiry','Attendance',register],
};
async function records(db,table,ids) {
 const list=[...new Set(ids||[])];
 requireMatch(list.every(id=>idPattern.test(id)));
 const rows=[];
 for(let i=0;i<list.length;i+=40){
  const batch=list.slice(i,i+40), conditions=batch.map(id=>"RECORD_ID()='"+id+"'");
  const result=await db.list(table,fieldNames[table],conditions.length===1?conditions[0]:'OR('+conditions.join(',')+')');
  requireMatch(result.length===batch.length&&result.every(r=>batch.includes(r.id)));
  rows.push(...result);
 }
 return new Map(rows.map(r=>[r.id,r.fields]));
}
function journal(value) {
 if(!value)return {version:1,slots:[null,null,null,null],released:[],pending:null};
 let j;try{j=JSON.parse(value);}catch{throw new Review(policy);}
 const validSeat=s=>idPattern.test(s?.row)&&idPattern.test(s?.session);
 const validSource=s=>validSeat(s)||s?.row==null&&dateOK(s?.date)&&idPattern.test(s?.program);
 requireMatch(j?.version===1&&Array.isArray(j.slots)&&j.slots.length===4&&j.slots.every(s=>s===null||validSeat(s))&&Array.isArray(j.released)&&j.released.every(validSource));
 const live=j.slots.filter(Boolean);
 requireMatch(new Set(live.map(s=>s.session)).size===live.length&&new Set(live.map(s=>s.row)).size===live.length);
 if(j.pending)requireMatch(validSeat(j.pending.target)&&Number.isInteger(j.pending.slot)&&
  j.slots[j.pending.slot]?.row===j.pending.target.row&&(!j.pending.source||validSource(j.pending.source)));
 return j;
}
async function readContext(db,args){
 requireMatch(idPattern.test(args.attendanceId));
 const target=(await records(db,'attendance',[args.attendanceId])).get(args.attendanceId);
 requireMatch(!(target['Preparation registration kind']||[]).some(kind=>/CAMP/i.test(kind)),'Pass credits cover weekly training sessions.');
 const playerId=one(target.Player),sessionId=one(target.Session);
 requireMatch(idPattern.test(playerId)&&idPattern.test(sessionId)&&(!args.playerId||args.playerId===playerId)&&(!args.sessionId||args.sessionId===sessionId));
 const player=(await records(db,'players',[playerId])).get(playerId), familyId=one(player.Family);
 requireMatch(player.Attendance?.includes(args.attendanceId));
 const [bookings,enrollments]=await Promise.all([records(db,'bookings',player.Bookings),records(db,'enrollments',player['Recurring Enrollments'])]);
 const hasPass=[...bookings.values()].some(b=>perPass(b)&&recognized(b))||[...enrollments.values()].some(e=>e['Billing schedule']==='Four-session prepaid'&&e['Enrollment status']==='Active');
 if(!hasPass&&!target[marker])return {passes:[],target};
 requireMatch(idPattern.test(familyId));
 const history=await records(db,'attendance',player.Attendance);
 const sessionIds=[...history.values()].flatMap(a=>a.Session||[]).concat([...bookings.values()].filter(perPass).flatMap(b=>b['First session']||[]));
 const sessions=await records(db,'sessions',sessionIds);
 const day=sessions.get(sessionId)?.Date,program=one(sessions.get(sessionId)?.['Weekly program']);
 requireMatch(dateOK(day)&&program&&sessions.get(sessionId)['Session status']!=='Cancelled'&&target['Coverage state']==='Active'&&(!target['Session date']||target['Session date']===day));
 const entries=[...history.entries()].filter(([,a])=>a['Coverage state']==='Active'&&only(a.Player,playerId)&&dateOK(sessions.get(one(a.Session))?.Date)&&sessions.get(one(a.Session))['Session status']!=='Cancelled');
 requireMatch(entries.filter(([,a])=>only(a.Session,sessionId)).length===1,'Resolve the duplicate roster entries for this player and session.');
 const ctx={row:args.attendanceId,target,playerId,familyId,sessionId,day,program,history,sessions,bookings,enrollments,entries,passes:[]};
 for(const [id,e] of enrollments){
  if(e['Billing schedule']!=='Four-session prepaid'||e['Enrollment status']!=='Active')continue;
  const from=e['Prepaid covered from'],until=e['Prepaid covered until'];
  if(dateOK(from)&&day<from||dateOK(until)&&day>until)continue;
  requireMatch(e['Billing approval']==='Approved'&&only(e.Player,playerId)&&only(e.Family,familyId)&&one(e['Weekly program'])&&dateOK(from)&&dateOK(until)&&from<=until);
  if(e['Effective from']>day||e['Effective until']&&e['Effective until']<day||e['Approved coverage expiry']&&e['Approved coverage expiry']<day)continue;
  ctx.passes.push({id,table:'enrollments',from,until,program:one(e['Weekly program']),j:journal(e[register]),dates:[]});
 }
 for(const [id,b] of bookings) {
  if(!perPass(b)||!recognized(b))continue;
  const dates=datesOf(b), flexible=/^Flexible pass credits: 4\b/m.test(b.Notes||'');
  if(!flexible&&dates.length===4&&(day<dates[0]||day>dates[3]))continue;
  // The four agreed dates establish the booking window; a quoted price alone
  // is never evidence of a funded pass. Applied CAD is the verified rollup.
  requireMatch(only(b.Player,playerId)&&only(b.Family,familyId)&&(flexible?dateOK(b['Start date']):dates.length===4&&dates.every(dateOK)&&b['Start date']===dates[0]));
  const sourceProgram=one(sessions.get(one(b['First session']))?.['Weekly program']);
  requireMatch(sourceProgram&&b['Charge review']==='Agreed'&&Number.isFinite(b['Charge CAD'])&&b['Charge CAD']>0&&b['Payment Allocations']?.length&&Number.isFinite(b['Verified applied CAD'])&&b['Verified applied CAD']>=b['Charge CAD']);
  ctx.passes.push({id,table:'bookings',from:flexible?b['Start date']:dates[0],until:flexible?'9999-12-31':dates[3],program:sourceProgram,j:journal(b[register]),dates,flexible});
 }
 return ctx;
}
function hasNative(a,pass){
 return pass.table==='bookings'?only(a.Booking,pass.id):only(a.Enrollment,pass.id)&&a['Billing schedule at date']==='Four-session prepaid'&&a['Coverage approved']&&a['Billing review']==='Approved coverage';
}
function slotsFor(ctx,pass){
 const slots=pass.j.slots.map(s=>s?{...s}:null);
 const keys=new Set(pass.j.released.map(s=>s.row));
 const rows=ctx.entries.map(([row,a])=>({row,a,session:one(a.Session),s:ctx.sessions.get(one(a.Session))})).sort((a,b)=>a.s.Date.localeCompare(b.s.Date)||a.row.localeCompare(b.row));
 for(const [index,s] of slots.entries())if(s){
  const t=rows.find(r=>r.row===s.row);
  requireMatch(t&&t.session===s.session&&dateOK(t.s.Date)&&t.s.Date>=pass.from&&t.s.Date<=pass.until&&one(t.s['Weekly program']));
  requireMatch(!t.a[marker]||t.a[marker]==='use:'+pass.id||pass.j.pending?.target.row===s.row);
  slots[index]={...s,date:t.s.Date};
 }
 if(pass.table==='bookings'&&!pass.flexible)for(let i=0;i<4;i++)if(!slots[i])slots[i]={date:pass.dates[i]};
 // An about-to-be-marked fifth roster row must never take a slot away from
 // four established attended/reserved rows, even when correcting an older date.
 for(const r of [...rows.filter(r=>r.row!==ctx.row),...rows.filter(r=>r.row===ctx.row)]){
  if(keys.has(r.row)||r.a[marker]==='released:'+pass.id||!hasNative(r.a,pass)||r.s.Date<pass.from||r.s.Date>pass.until)continue;
  if(pass.j.released.some(x=>!x.row&&x.date===r.s.Date&&x.program===one(r.s['Weekly program'])))continue;
  if(slots.some(s=>s?.row===r.row))continue;
  requireMatch((pass.flexible||one(r.s['Weekly program'])===pass.program)&&(!r.a[marker]||r.a[marker]==='use:'+pass.id));
  requireMatch(!slots.some(s=>s?.session===r.session));
  const i=pass.table==='bookings'&&!pass.flexible?slots.findIndex(s=>s&&!s.row&&s.date===r.s.Date):slots.indexOf(null);
  if(i===-1&&r.row===ctx.row&&slots.every(s=>s?.row)&&!slots.some(s=>s.session===ctx.sessionId))continue;
  requireMatch(i!==-1,'More than four roster entries claim this pass. Review the original pass roster.');
  slots[i]={row:r.row,session:r.session,date:r.s.Date};
 }
 // A stored marker without its authoritative slot needs reconciliation.
 for(const r of rows)if(r.a[marker]==='use:'+pass.id)requireMatch(slots.some(s=>s?.row===r.row),'Review the pass assignment before changing another visit.');
 return slots;
}
function canReplaceTarget(ctx,pass,automatic){
 const a=ctx.target,m=a[marker];
 requireMatch(!m||m==='use:'+pass.id||m==='released:'+pass.id);
 requireMatch(!a.Booking?.length||one(a.Booking));
 if(a.Enrollment?.length&&!only(a.Enrollment,pass.id)){
  const e=ctx.enrollments.get(one(a.Enrollment));requireMatch(e&&(e['Billing schedule']!=='Four-session prepaid'||dateOK(e['Prepaid covered until'])&&e['Prepaid covered until']<ctx.day),'Resolve the other pass already linked to this attendance.');
 }
 const id=one(a.Booking);
 if(!id||id===pass.id)return;
 const b=ctx.bookings.get(id);
 requireMatch(b&&recognized(b)&&b['Booking type']==='Drop-in'&&b['Billing basis']==='Attendance'&&!b['Fixed-price package']&&only(b.Player,ctx.playerId)&&only(b.Family,ctx.familyId)&&only(b['First session'],ctx.sessionId)&&only(b.Attendance,ctx.row)&&b['Start date']===ctx.day&&(datesOf(b).length===0||only(datesOf(b),ctx.day)), 'Review the booking linked to this visit before applying a pass.');
 const amount=b['Verified applied CAD']??0;
 requireMatch(Number.isFinite(amount)&&amount>=0&&(!b['Payment Allocations']?.length||amount>0)&&(!b.Payments?.length||amount>0),'Reconcile the payment on this booking first.');
 if(!automatic)requireMatch(!amount&&!b.Payments?.length&&!b['Payment Allocations']?.length,'This booking already has money applied. Review its allocation first.');
}
function passOptions(ctx,pass,now){
 const slots=slotsFor(ctx,pass);
 const used=slots.filter(s=>s?.row&&ctx.history.get(s.row)?.['Attendance status']==='Present').length;
 const forfeited=slots.filter(s=>s?.row&&ctx.history.get(s.row)?.['Attendance status']==='Absent').length;
 const reserved=slots.filter(Boolean).length-used-forfeited, current=slots.findIndex(s=>s?.row===ctx.row);
 if(current>=0)return {current,used,slots,opts:[]};
 const free=slots.indexOf(null),today=vancouver.format(now);
 const opts=[];
 const add=(slot,src)=>{
  const source=src?.row?ctx.sessions.get(src.session):null;
  const sourceLabel=source?source.Date+' · '+source.Session:src?src.date+' · reserved pass date':null;
  opts.push({passId:pass.id,label:'Four-session pass',coveredFrom:pass.from,coveredUntil:pass.until,used,forfeited,reserved,total:4,sourceAttendanceId:src?.row??null,sourceLabel,resultingDue:0,
   revision:hash([pass.id,ctx.playerId,ctx.row,ctx.sessionId,ctx.day,pass.from,pass.until,slots,pass.j,ctx.target.Booking||[],ctx.target['Attendance status'],slot,src?.row||'',src?.row?ctx.history.get(src.row)['Attendance status']:'']),slot});
 };
 if(free>=0)add(free,null);
 else for(const [i,s] of slots.entries())if(s){
  const status=s.row?ctx.history.get(s.row)?.['Attendance status']:null;
  if(status==='Absent'||(!status||status==='Not marked')&&s.date>today)add(i,s);
 }
 return {current,used,slots,opts};
}
function ensureSingle(ctx,pass){
 requireMatch(!ctx.passes.some(other=>other.id!==pass.id&&(other.flexible||pass.flexible||other.program===pass.program)&&other.from<=pass.until&&other.until>=pass.from),'Review overlapping passes before choosing coverage.');
}
function publicOption({slot,...option}){return option;}
export async function previewPassVisits(db,args,{now=new Date()}={}){
 try{
  const ctx=await readContext(db,args);
  requireMatch(ctx.target['Attendance status']==='Present','Mark the player Present before using a pass.');
  const options=[];
  for(const pass of ctx.passes){
   ensureSingle(ctx,pass);
   if(pass.j.pending){
    if(pass.j.pending.target.row===ctx.row&&pass.j.pending.option)
     return {attendanceId:args.attendanceId,options:[pass.j.pending.option],reason:'Finish the pass assignment that was already approved.'};
    return {attendanceId:args.attendanceId,options:[],reason:'A pass update is finishing. Retry the same action.'};
   }
   const state=passOptions(ctx,pass,now);
   if(state.current>=0)return {attendanceId:args.attendanceId,options:[],reason:'This session is already covered by the pass.'};
   canReplaceTarget(ctx,pass,false);
   options.push(...state.opts.map(publicOption));
  }
  return {attendanceId:args.attendanceId,options,...(!options.length?{reason:'No available confirmed pass visit for this player and date.'}:{})};
 }catch(e){if(e instanceof Review)return {attendanceId:args.attendanceId,options:[],reason:e.message};throw e;}
}

async function patchAttendance(db,id,before,fields){
 const changes=Object.fromEntries(Object.entries(fields).filter(([k,v])=>!same(before[k]??(Array.isArray(v)?[]:v===false?false:null),v)));
 if(Object.keys(changes).length)await db.save('attendance',changes,{id});
}
async function releaseSeat(db,ctx,pass,id){
 const a=ctx.history.get(id);
 requireMatch(a&&only(a.Player,ctx.playerId)&&(!a[marker]||a[marker]==='use:'+pass.id||a[marker]==='released:'+pass.id));
 const patch={[marker]:'released:'+pass.id};
 // Drop only this pass's billing links. A paid drop-in or another enrollment
 // still belongs to the original records.
 if(only(a.Booking,pass.id))patch.Booking=[];
 if(only(a.Enrollment,pass.id))patch.Enrollment=[];
 if(a['Billing schedule at date']==='Four-session prepaid'||only(a.Enrollment,pass.id)||only(a.Booking,pass.id)){
  patch['Billing schedule at date']='Per session';patch['Coverage approved']=false;patch['Billing review']='Unassessed';
 }
 await patchAttendance(db,id,a,patch);
}
async function project(db,ctx,pass){
 const p=pass.j.pending;
 if(!p)return;
 requireMatch(p.target.row===ctx.row&&p.target.session===ctx.sessionId,'Complete the pending pass assignment first.');
 requireMatch(same(p.window,[pass.from,pass.until,pass.program]),'The pass coverage window changed during the update.');
 const target=ctx.target;
 requireMatch(!p.before||target[marker]==='use:'+pass.id||same(p.before,[target.Booking||[],target.Enrollment||[],target[marker]||null,target['Attendance status']||'Not marked']),'The target attendance changed while pass coverage was being applied.');
 if(p.mode==='owner')requireMatch(target['Attendance status']==='Present');
 if(target[marker]==='use:'+pass.id)requireMatch(hasNative(target,pass)&&target['Coverage approved']&&target['Billing review']==='Approved coverage');
 canReplaceTarget(ctx,pass,p.mode==='automatic');
 if(p.source?.row){
  const s=ctx.history.get(p.source.row);
  const originalSession=ctx.sessions.get(p.source.session);
  requireMatch(s&&only(s.Session,p.source.session)&&originalSession&&originalSession.Date>=pass.from&&originalSession.Date<=pass.until&&originalSession['Session status']!=='Cancelled'&&
   (s[marker]==='released:'+pass.id||hasNative(s,pass)));
  requireMatch(s['Attendance status']!=='Present'||s[marker]==='released:'+pass.id,'The original visit was marked Present during the change. Review the pending pass assignment.');
  if(s[marker]!=='released:'+pass.id)await releaseSeat(db,ctx,pass,p.source.row);
 }
 await patchAttendance(db,ctx.row,target,{
  Booking:pass.table==='bookings'?[pass.id]:[],Enrollment:pass.table==='enrollments'?[pass.id]:[],
  'Session date':ctx.day,'Billing schedule at date':'Four-session prepaid','Billing review':'Approved coverage',
  'Coverage approved':true,'Hold weekly visit charge':false,[marker]:'use:'+pass.id,
 });
 const complete={...pass.j,pending:null};
 await db.save(pass.table,{[register]:JSON.stringify(complete)},{id:pass.id});
 pass.j=complete;
}
async function claim(db,ctx,pass,state,slot,{option,mode,commandId,actor}){
 const prior=state.slots[slot];
 const source=prior?.row&&prior.row!==ctx.row?{row:prior.row,session:prior.session}:
  prior&&!prior.row&&mode==='owner'?{date:prior.date,program:pass.program}:null;
 const target={row:ctx.row,session:ctx.sessionId};
 const slots=state.slots.map(s=>s?.row?{row:s.row,session:s.session}:null);
 slots[slot]={...target,mode,actor,commandId,...(source?.row?{from:source.row}:{}),...(option?{revision:option.revision}:{})};
 // Preserve earlier command and actor evidence for slots this operation did not change.
 for(let i=0;i<slots.length;i++)if(i!==slot&&pass.j.slots[i])slots[i]=pass.j.slots[i];
 const released=pass.j.released.filter(s=>s.row!==ctx.row);
 if(source&&!released.some(s=>source.row?s.row===source.row:s.date===source.date&&s.program===source.program))released.push({...source,to:ctx.row,actor,commandId});
 const before=[ctx.target.Booking||[],ctx.target.Enrollment||[],ctx.target[marker]||null,ctx.target['Attendance status']||'Not marked'];
 const pending={slot,target,source,mode,commandId,before,window:[pass.from,pass.until,pass.program],...(option?{option:publicOption(option)}:{})};
 const next={version:1,slots,released,pending};
 await db.save(pass.table,{[register]:JSON.stringify(next)},{id:pass.id});
 pass.j=next;
 await project(db,ctx,pass);
}
function usedBy(ctx,pass){
 return pass.j.slots.some(s=>s?.row===ctx.row&&s.session===ctx.sessionId);
}
function releasedBy(ctx,pass){
 return pass.j.released.some(s=>s.row===ctx.row&&s.session===ctx.sessionId||!s.row&&s.date===ctx.day&&s.program===ctx.program&&hasNative(ctx.target,pass))||ctx.target[marker]==='released:'+pass.id;
}
export async function applyPassVisit(db,args,{actor,now=new Date()}={}){
 if(actor?.role!=='owner')throw new CoachError('ACCESS_DENIED',403);
 if(!idPattern.test(args?.attendanceId)||!idPattern.test(args.passId)||args.sourceAttendanceId!=null&&!idPattern.test(args.sourceAttendanceId)||
    !/^[a-zA-Z0-9_.:-]{8,128}$/.test(args.commandId||'')||!/^([a-f0-9]{64})$/.test(args.revision||''))throw new CoachError('INVALID_REQUEST',400);
 try{
  const ctx=await readContext(db,args), pass=ctx.passes.find(p=>p.id===args.passId);
  requireMatch(pass&&ctx.target['Attendance status']==='Present');
  ensureSingle(ctx,pass);
  for(const p of ctx.passes)requireMatch(!p.j.pending||p.id===pass.id&&p.j.pending.target.row===ctx.row);
  if(usedBy(ctx,pass)){
   const slot=pass.j.slots.find(s=>s?.row===ctx.row);
   requireMatch(slot.mode==='owner'&&slot.revision===args.revision&&(slot.from||null)===(args.sourceAttendanceId||null),'This pass slot has already been assigned using a different approval.');
   if(pass.j.pending)await project(db,ctx,pass);
   else requireMatch(ctx.target[marker]==='use:'+pass.id&&ctx.target['Coverage approved']&&ctx.target['Billing review']==='Approved coverage');
   return {applied:true,duplicate:true};
  }
  requireMatch(!ctx.passes.some(p=>usedBy(ctx,p)));
  requireMatch(!ctx.passes.some(p=>p.j.slots.some(s=>s?.commandId===args.commandId)||p.j.released.some(s=>s.commandId===args.commandId)),'This command was used for another pass visit.');
  const state=passOptions(ctx,pass,now);
  requireMatch(state.current===-1);
  canReplaceTarget(ctx,pass,false);
  const opt=state.opts.find(o=>o.sourceAttendanceId===(args.sourceAttendanceId||null)&&o.revision===args.revision);
  if(!opt)throw new CoachError('PASS_VISIT_CHANGED',409);
  await claim(db,ctx,pass,state,opt.slot,{option:opt,mode:'owner',commandId:args.commandId,actor:actor.email||actor.id||'owner'});
  return {applied:true,duplicate:false};
 }catch(e){if(e instanceof Review)throw new CoachError('PASS_VISIT_REVIEW',409);throw e;}
}
export async function checkAutomaticPassVisit(db,args,{now=new Date()}={}){
 try{
  const ctx=await readContext(db,args);
  if(!ctx.passes.length)return {state:ctx.target[marker]?'review':'none'};
  const eligible=ctx.passes.filter(p=>p.flexible||p.program===ctx.program||usedBy(ctx,p)||releasedBy(ctx,p));
  if(!eligible.length)return {state:ctx.target[marker]?'review':'none'};
  const explicit=eligible.filter(p=>usedBy(ctx,p));
  let pass;
  if(explicit.length===1)pass=explicit[0];
  else {
   const current=eligible.filter(p=>!releasedBy(ctx,p));
   if(!current.length){
    requireMatch(eligible.length===1);
    if(ctx.target[marker]!=='released:'+eligible[0].id)await releaseSeat(db,ctx,eligible[0],ctx.row);
    return {state:'uncovered',passIds:eligible.map(p=>p.id)};
   }
   requireMatch(current.length===1&&explicit.length===0);
   pass=current[0];
  }
  ensureSingle(ctx,pass);
  for(const p of ctx.passes)requireMatch(!p.j.pending||p.id===pass.id&&p.j.pending.target.row===ctx.row);
  if(pass.j.pending){await project(db,ctx,pass);return {state:'covered',passIds:[pass.id]};}
  canReplaceTarget(ctx,pass,true);
  const state=passOptions(ctx,pass,now);
  if(usedBy(ctx,pass)&&ctx.target[marker]==='use:'+pass.id){
   requireMatch(ctx.target['Coverage approved']&&ctx.target['Billing review']==='Approved coverage'&&hasNative(ctx.target,pass));
   return {state:'covered',passIds:[pass.id]};
  }
  let slot=state.current;
  if(slot<0){
   // A booking's four confirmed dates reserve its four slots. Same-program
   // automatic use can fill its dated reservation but never displace another seat.
   if(pass.table==='bookings'&&!pass.flexible)slot=state.slots.findIndex(s=>s&&!s.row&&s.date===ctx.day);
   else slot=state.slots.indexOf(null);
  }
  if(slot<0){
   if(only(ctx.target.Enrollment,pass.id)||only(ctx.target.Booking,pass.id)||ctx.target['Preparation registration kind']?.includes('SS-PASS-V1')){
    await releaseSeat(db,ctx,pass,ctx.row);
   }
   return {state:'uncovered',passIds:[pass.id]};
  }
  await claim(db,ctx,pass,state,slot,{mode:'automatic',actor:'Coach Desk attendance',commandId:'attendance:'+ctx.row});
  return {state:'covered',passIds:[pass.id]};
 }catch(e){if(e instanceof Review)return {state:'review',reason:e.message};throw e;}
}
