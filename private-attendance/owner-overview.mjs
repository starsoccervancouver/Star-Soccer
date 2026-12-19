import {createHash} from 'node:crypto';
import {nativeId} from './native-ledger-schema.mjs';
export function rosterReviewKey(session,issue){
 if(issue.action?.recordId&&/^[a-f0-9]{64}$/.test(issue.reviewKey||''))return issue.reviewKey;
 const target=issue.reason==='Names and contact details pending'&&session.programId?session.programId:issue.action?.href||session.id;
 return createHash('sha256').update(JSON.stringify([issue.reason,target,issue.reason==='Names and contact details pending'?'':issue.player,issue.reviewRevision||''])).digest('hex');
}
const ids=v=>Array.isArray(v)?v.map(x=>typeof x==='string'?x:x?.id):[];
function indexLinks(rows, field) {
 const groups=new Map();
 for(const row of rows)for(const id of new Set(ids(row.fields[field]))){
  if(!groups.has(id))groups.set(id,[]);
  groups.get(id).push(row);
 }
 return groups;
}
// Read the same immutable-by-convention projection as the native editors in
// one coordinator turn. No second cache of family values and no per-row RPCs.
const rosterTables={sessions:'Dated Attendance (internal)',attendance:'Attendance',players:'Players',
 families:'Families',enrollments:'Recurring Enrollments',bookings:'Bookings',registrations:'Website Registrations',
 reminders:'RSVP Reminders'};
export function nativeRosterOverview(records,schema,baseId,verifiedContacts,observedAt){
 const definitions=new Map(schema.map(table=>[table.name,table]));
 const tables={},tableMap={};
 for(const [key,name] of Object.entries(rosterTables)){
  tableMap[key]=definitions.get(name)?.id;
  const current=records.get(name);
  if(!current)throw Error('MISSING_ROSTER_PROJECTION');
  // Keep the indexed lookup tables as Maps. Only iterate attendance, dated
  // sessions and active enrollment candidates, as needed for this report.
  tables[key]=['sessions','attendance','enrollments'].includes(key)?
   Array.from(current,([id,fields])=>({id,fields})):current;
 }
 const linked=new Set(tables.attendance.map(row=>row.id));
 for(const row of tables.sessions)if(ids(row.fields.Attendance).some(id=>!linked.has(id)))throw Error('INCOMPLETE_ROSTER');
 const intake=definitions.get('Email Intake');
 const reverse=intake?.fields.find(field=>field.name==='Family')?.id;
 const links=definitions.get('Families')?.fields.filter(f=>f.type==='multipleRecordLinks'&&intake&&
  f.config?.linkedTableId===intake.id&&f.config.inverseLinkFieldId===reverse).map(f=>f.name)||[];
 // A matched sender is useful evidence to show the owner. It never grants
 // consent or changes the address-verification and reminder eligibility gates.
 function correspondence(familyId,family,email){
  return links.some(key=>ids(family[key]).some(id=>{
   const message=records.get('Email Intake')?.get(id);
   return message?.Family?.length===1&&message.Family[0]===familyId&&
    /^[a-f0-9]{10,32}$/i.test(message['Message ID'])&&typeof message.Sender==='string'&&message.Sender.trim().toLowerCase()===email.toLowerCase();
  }));
 }
 return buildOwnerOverview(tables,observedAt,verifiedContacts,{native:true,baseId,tables:tableMap,correspondence});
}

const priorReason={
 'Family link missing':'Parent email missing',
 'Booking type needs review':'Booking type missing',
 'Weekly enrollment needs review':'Weekly check-in preference needs review',
 'Parent email verification not recorded':'Parent email needs verification',
 'Calendar RSVP permission needs owner review':'Legacy Calendar workflow'
};
const one=value=>value?.length===1?ids(value)[0]:undefined;
const validRecord=id=>/^rec[A-Za-z0-9]{14}$/.test(id||'');
function actionFor(source,session,issue,label,table,id,field,attendanceId){
 if(!validRecord(id))return issue;
 const tableId=source.tables?.[table];
 const href=/^app[A-Za-z0-9]{14}$/.test(source.baseId)&&/^tbl[A-Za-z0-9]{14}$/.test(tableId)?
  'https://airtable.com/'+source.baseId+'/'+tableId+'/'+id:null;
 if(!source.native)return href?{...issue,action:{label:label+' in Airtable',href}}:issue;
 const recordId=tableId&&source.baseId?nativeId(source.baseId,tableId,id):undefined;
 const action={label,table,id,sessionId:session.id,...(field&&{field}),...(recordId&&{recordId}),
  ...(issue.playerId&&{playerId:issue.playerId}),...(attendanceId&&{attendanceId})};
 // Existing snoozes used the imported record URL. Hash that identity here,
 // then discard the URL. Changing the actual address still reopens a review.
 const reviewKey=rosterReviewKey(session,{...issue,reason:priorReason[issue.reason]||issue.reason,action:{href:href||recordId}});
 return {...issue,action,reviewKey};
}

function kindFor(a,b,campSession,registrations){
 const type=b?.['Booking type'];
 // The private acceptance workflow retains the initial inquiry classification.
 // A session title by itself cannot establish that a booking has a type.
 if(type==='Private inquiry')return 'private';
 const kinds=ids(a['Website Registrations']).map(id=>registrations.get(id)?.['Registration kind']);
 if(campSession&&b?.['Booking status']==='Accepted'||type==='Camp package'||
    kinds.some(k=>['SS-DAY-CAMP-V1','SS-CAMP-V2','SS-CAMP-DROPIN-V1','SS-CAMP-DROPIN-V2'].includes(k)))return 'camp';
 if(kinds.includes('SS-PASS-V1')||type==='Four consecutive sessions'||a['Billing schedule at date']==='Four-session prepaid')return 'pass';
 if(type==='Drop-in'||!ids(a.Booking).length&&ids(a.Enrollment).length)return 'dropin';
 return 'unknown';
}

export function buildOwnerOverview(tables,observedAt,verifiedContacts={},source={}){
 const index=name=>tables[name] instanceof Map?tables[name]:new Map((tables[name]||[]).map(r=>[r.id,r.fields]));
 const players=index('players'),families=index('families'),bookings=index('bookings'),registrations=index('registrations'),reminders=index('reminders');
 const attendanceBySession=indexLinks(tables.attendance,'Session');
 const enrollmentsByPlayer=indexLinks(tables.enrollments.filter(e=>e.fields['Enrollment status']==='Active'),'Player');
 const sessions=tables.sessions.map(r=>{
  const s=r.fields,roster=[],issues=[];
  const program=one(s['Weekly program']),programId=validRecord(program)?program:null;
  const session={id:r.id,programId};
  for(const row of attendanceBySession.get(r.id)||[]){
   const a=row.fields,playerId=one(a.Player),p=players.get(playerId),bookingId=one(a.Booking),b=bookings.get(bookingId);
   if(a['Coverage state']!=='Active'||!p||p['Player status']==='Inactive'||b?.['Booking status']==='Cancelled')continue;
   const coachUnclassified=!p['Player status']&&String(a['Source coverage key']||'').startsWith('coach:')&&(!b||b['Booking status']==='Accepted');
   if(a['Session preparation status']==='Excluded'&&!coachUnclassified)continue;
   const familyId=one(p.Family),f=families.get(familyId);
   const campSession=/-PROD$/i.test(s['Source session ID']||'')||/\b(?:pro[\s-]*d|winter|christmas|boxing)\s*(?:day\s*)?camp\b/i.test(s.Session||'');
   const kind=kindFor(a,b,campSession,registrations),reasons=[];
   function flag(reason,explanation,label='Review attendance record',table='attendance',id=row.id,field,reviewRevision){
    reasons.push(reason);
    const issue={player:p.Player,playerId,reason,...(source.native&&{explanation}),...(reviewRevision&&{reviewRevision})};
    issues.push(actionFor(source,session,issue,label,table,id,field,row.id));
   }
   if(p['Player status']==='Name to confirm')flag('Player name to confirm','Check the registered player before editing the roster.','Review player','players',playerId);
   const inconsistent=ids(a.Booking).length&&(!b||b.Player?.length&&!ids(b.Player).includes(playerId)||
    b.Family?.length&&familyId&&!ids(b.Family).includes(familyId)||
    kind==='private'&&b['Start date']&&s.Date&&b['Start date']!==s.Date&&!String(b['Covered dates']||'').includes(s.Date));
   if(inconsistent)flag('Booking link needs review','The linked booking cannot be matched to this player and date. Check the attendance link before correcting the booking.');
   else if(b&&!String(b['Booking type']||'').trim())flag('Booking type missing','Check the original booking terms with the owner. Booking type and rate are read-only here.','View booking','bookings',bookingId,'Booking type');
   else if(kind==='unknown'){
    if(b)flag('Booking type needs review','Check this unrecognised type with the owner against the original booking terms. Type and rate are read-only here.','View booking','bookings',bookingId,'Booking type');
    else flag('Booking or enrollment link missing','Check which booking or recurring enrollment covers this attendance row.');
   }
   const email=String(f?.Email||'').trim(),verified=verifiedContacts[familyId];
   const addressValid=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
   const authorized=!!verified?.evidence&&verified.email===f?.Email&&addressValid;
   const revision=()=>createHash('sha256').update(email).digest('hex');
   const contact=(reason,text,label)=>flag(reason,text,label,'families',familyId,'email',revision());
   if(!f)flag('Family link missing','Choose the correct family before adding contact details.','Review player’s family link','players',playerId,'family',revision());
   else if(!email)contact('Parent email missing','Add the guardian’s address. Saving it leaves Calendar RSVP permission and check-in preferences unchanged.','Add parent email');
   else if(!addressValid)contact('Parent email invalid','Correct the address before using it for family correspondence.','Correct email');
   else if(f['Roster verified email']!==f.Email&&!authorized){
    const evidence=source.correspondence?.(familyId,f,email)?'Prior correspondence matches this address. ':'';
    contact(source.native?'Parent email verification not recorded':'Parent email needs verification',
     evidence+'Check the current address with the guardian. Editing it cannot verify it or approve Calendar RSVPs.','Check parent email');
   }
   const legacyReminders=[...ids(a['RSVP Reminders']),...ids(a['RSVP reminder'])];
   const activeLegacy=legacyReminders.some(id=>{
    const reminder=reminders.get(id);
    return !reminder||reminder['Send status']!=='Skipped'||!!reminder['Google Calendar event ID'];
   });
   if(kind==='dropin'&&activeLegacy)flag(source.native?'Calendar RSVP permission needs owner review':'Legacy Calendar workflow',
    'Check the linked Calendar reminder and permission with the owner. This roster cannot approve invitations. Do not request another RSVP.');
   const linked=ids(a.Enrollment);
   const es=(enrollmentsByPlayer.get(playerId)||[]).filter(({id,fields:e})=>
    (!linked.length||linked.includes(id))&&(!e.Family?.length||one(e.Family)===familyId)&&
    (!programId||!e['Weekly program']?.length||one(e['Weekly program'])===programId)&&
    (!s.Date||(!e['Effective from']||e['Effective from']<=s.Date)&&(!e['Effective until']||e['Effective until']>=s.Date)));
   const preference=e=>e.fields['Weekly attendance email preference'];
   const optedOut=es.some(e=>preference(e)==='Opted out');
   if(kind==='dropin'&&!campSession&&!optedOut&&(es.length||linked.length||programId||!source.native)){
    const unresolved=es.filter(e=>preference(e)!=='Enabled');
    if(!es.length||unresolved.length>1)flag('Weekly enrollment needs review','Identify the enrollment covering this date before checking its weekly email preference.');
    else if(unresolved.length)flag('Weekly check-in preference needs review',
     'Confirm the guardian’s choice with the owner. Weekly drafts stay on hold. This enrollment preference is read-only here.',
     'View enrollment','enrollments',unresolved[0].id,'Weekly attendance email preference');
    else if(source.native&&programId&&!activeLegacy&&addressValid&&!authorized&&f['Roster verified email']===f.Email)
     contact('Weekly RSVP recipient needs owner review','The address is verified. Ask the owner to check the approved weekly recipient list. Editing this address cannot approve drafts.','Check recipient');
   }
   const response=a['RSVP status']==='Yes'?'yes':a['RSVP status']==='No'?'no':null;
   const confirmed=!inconsistent&&(['pass','camp'].includes(kind)||kind==='private'&&['Accepted','Completed'].includes(b?.['Booking status']));
   const status=response==='no'?'Unavailable':confirmed?(kind==='private'?'Booking confirmed':'Confirmed by registration'):response==='yes'?'Attending':a['RSVP status']==='Awaiting response'?'Awaiting reply':'Not yet asked';
   roster.push({attendanceId:row.id,age:typeof p.Age==='number'?p.Age:null,playerId,name:p.Player,guardianName:f?.['Guardian name']||null,kind,status,response,actualAttendance:a['Attendance status']||'Not marked',updatedAt:a['RSVP updated at']||null,issues:reasons,optedOut});
  }
  const used=Math.max(roster.length,s['Expected headcount (owner reported)']||0),counts={yes:roster.filter(p=>p.status==='Attending').length,no:roster.filter(p=>p.status==='Unavailable').length,confirmed:roster.filter(p=>['Booking confirmed','Confirmed by registration'].includes(p.status)).length,awaiting:roster.filter(p=>['Awaiting reply','Not yet asked'].includes(p.status)).length};
  if(used>roster.length)issues.push(actionFor(source,session,{player:(used-roster.length)+' owner-reported players',reason:'Names and contact details pending'},'Review session roster','sessions',r.id));
  if(used>s.Capacity)issues.push(actionFor(source,session,{player:'Session capacity',reason:'Capacity needs review before any confirmation'},'Review session capacity','sessions',r.id));
  const proD=/-PROD$/i.test(s['Source session ID']||'');
  return {id:r.id,label:s.Session,date:s.Date,time:s.Time,location:s.Venue,programId,...(proD?{proD:true}:{}),status:s['Session status'],capacity:s.Capacity,registered:roster.length,capacityUsed:used,expected:Math.max(0,used-counts.no),counts,issues,players:roster};
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time));
 return {observedAt,sessions,draftOnly:true,manualOnly:true,source:source.native?'Coach Desk':'Airtable',pendingSync:0};
}

function applyAttendance(snapshot,updates){
 let changed=false;
 if(!snapshot||!updates.size)return changed;
 for(const session of snapshot.sessions)for(const player of session.players){
  const mark=updates.get(player.attendanceId);
  if(mark&&(!mark.sessionId||mark.sessionId===session.id)&&(!mark.playerId||mark.playerId===player.playerId)&&mark.status!==player.actualAttendance){
   player.actualAttendance=mark.status;changed=true;
  }
 }
 return changed;
}

// Store only the derived source roster. Roles, assignments and feature permissions are scoped at read time.
export function createRosterSnapshotStore(store,{baseId,tables,verifiedContacts,native=false}) {
 const source=createHash('sha256').update(JSON.stringify([2,native,baseId,tables,verifiedContacts||{}])).digest('hex');
 store.run('CREATE TABLE IF NOT EXISTS coach_roster_snapshot(part INTEGER PRIMARY KEY, content TEXT NOT NULL)');
 store.run('CREATE TABLE IF NOT EXISTS coach_roster_snapshot_marks(attendanceId TEXT PRIMARY KEY,sessionId TEXT,playerId TEXT,status TEXT NOT NULL)');
 return {
  read(){
   if(store.get('SELECT content FROM coach_roster_snapshot WHERE part=0')?.content!==source)return null;
   const rows=store.all('SELECT content FROM coach_roster_snapshot WHERE part>0 ORDER BY part');
   const snapshot=JSON.parse(rows.map(row=>row.content).join(''));
   if(!Array.isArray(snapshot?.sessions)||!Number.isFinite(Date.parse(snapshot.observedAt)))return null;
   const marks=store.all('SELECT attendanceId,sessionId,playerId,status FROM coach_roster_snapshot_marks');
   applyAttendance(snapshot,new Map(marks.map(mark=>[mark.attendanceId,mark])));
   return snapshot;
  },
  save(snapshot){
   // Bound SQLite row size even when the club's history grows. Unicode matching keeps names intact at chunk boundaries.
   const parts=[source,...JSON.stringify(snapshot).match(/[\s\S]{1,65536}/gu)];
   store.transaction(()=>{
    parts.forEach((content,part)=>store.run('INSERT INTO coach_roster_snapshot(part,content) VALUES(?,?) ON CONFLICT(part) DO UPDATE SET content=excluded.content WHERE content<>excluded.content',part,content));
    store.run('DELETE FROM coach_roster_snapshot WHERE part>=?',parts.length);
    store.run('DELETE FROM coach_roster_snapshot_marks');
   });
  },
  updateAttendance({attendanceId,sessionId=null,playerId=null,status}){
   // Saving a mark only changes its row, even when the club has years of session history.
   store.run('INSERT OR REPLACE INTO coach_roster_snapshot_marks(attendanceId,sessionId,playerId,status) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM coach_roster_snapshot WHERE part=0 AND content=?)',
    attendanceId,sessionId,playerId,status,source);
  },
  clear(){store.transaction(()=>{store.run('DELETE FROM coach_roster_snapshot');store.run('DELETE FROM coach_roster_snapshot_marks');});}
 };
}

export function createOverviewCache(load, clock=Date.now, snapshotStore=null) {
 let current=null, lastKnown, pending=null,version=0;
 function lastChecked(){
  if(lastKnown===undefined){
   try{lastKnown=snapshotStore?.read()||null;}catch{lastKnown=null;}
  }
  return lastKnown;
 }
 function remember(snapshot){
  lastKnown=snapshot;
  // Cache availability must never determine whether an upstream read or attendance write succeeds.
  try{snapshotStore?.save(snapshot);}catch{}
 }
 return {
  invalidate({keepLastChecked=false}={}){
   current=null;pending=null;version++;
   if(!keepLastChecked){lastKnown=null;try{snapshotStore?.clear();}catch{}}
  },
  read:async function read({refresh=false,lastChecked:useLastChecked=false}={}){
   if(useLastChecked&&!refresh){
    const saved=lastChecked();
    if(saved)return {...saved,rosterLastChecked:true};
   }
   if(!refresh && current && clock()-Date.parse(current.observedAt)<=300000)return current;
   if(!pending){
    const updates=new Map(),started=version,entry={updates};
    entry.result=load().then(snapshot=>{
     applyAttendance(snapshot,updates);
     // A family may have changed while this display read was in flight.
     // Rejoin the current generation so an old response cannot repaint it.
     if(started!==version)return read();
     current=snapshot;remember(snapshot);
     return snapshot;
    }).finally(()=>{if(pending===entry)pending=null;});
    pending=entry;
   }
   return pending.result;
  },
  updateAttendance(mark){
   const saved=lastChecked();
   if(applyAttendance(saved,new Map([[mark.attendanceId,mark]]))){
    try{snapshotStore?.updateAttendance(mark);}catch{}
   }
   pending?.updates.set(mark.attendanceId,mark);
  }
 };
}
