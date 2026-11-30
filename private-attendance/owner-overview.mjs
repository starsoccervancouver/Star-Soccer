import {createHash} from 'node:crypto';
export function rosterReviewKey(session,issue){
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
export function buildOwnerOverview(tables,observedAt,verifiedContacts={},source={}){
 const index=name=>new Map(tables[name].map(r=>[r.id,r.fields])),players=index('players'),families=index('families'),bookings=index('bookings'),registrations=index('registrations');
 const attendanceBySession=indexLinks(tables.attendance,'Session');
 const enrollmentsByPlayer=indexLinks(tables.enrollments.filter(e=>e.fields['Enrollment status']==='Active'),'Player');
 const action=(label,table,id)=>{
  if(!/^app[A-Za-z0-9]{14}$/.test(source.baseId)||!/^tbl[A-Za-z0-9]{14}$/.test(source.tables?.[table])||!/^rec[A-Za-z0-9]{14}$/.test(id))return {};
  return {action:{label,href:'https://airtable.com/'+source.baseId+'/'+source.tables[table]+'/'+id}};
 };
 const sessions=tables.sessions.map(r=>{const s=r.fields,roster=[],issues=[];
  for(const row of attendanceBySession.get(r.id)||[]){const a=row.fields,p=players.get(ids(a.Player)[0]),b=bookings.get(ids(a.Booking)[0]),f=families.get(ids(p?.Family)[0]);
   if(a['Coverage state']!=='Active'||!p||p['Player status']==='Inactive'||['Cancelled'].includes(b?.['Booking status']))continue;
   const campSession=/-PROD$/i.test(s['Source session ID']||'')||/\b(?:pro[\s-]*d|winter|christmas|boxing)\s*(?:day\s*)?camp\b/i.test(s.Session||'');
   const registrationKinds=ids(a['Website Registrations']).map(id=>registrations.get(id)?.['Registration kind']);
   const kind=campSession&&b?.['Booking status']==='Accepted'||b?.['Booking type']==='Camp package'||registrationKinds.some(k=>['SS-DAY-CAMP-V1','SS-CAMP-V2','SS-CAMP-DROPIN-V1'].includes(k))?'camp':registrationKinds.includes('SS-PASS-V1')||b?.['Booking type']==='Four consecutive sessions'||a['Billing schedule at date']==='Four-session prepaid'?'pass':b?.['Booking type']==='Drop-in'||!ids(a.Booking).length&&ids(a.Enrollment).length?'dropin':'unknown';
   const reasons=[];if(p['Player status']==='Name to confirm')reasons.push('Player name to confirm');if(kind==='unknown')reasons.push(!ids(a.Booking).length&&!ids(a.Enrollment).length?'Booking or enrollment link missing':'Booking type missing');if(!f?.Email)reasons.push('Parent email missing');else{const v=verifiedContacts[ids(p.Family)[0]];if(f['Roster verified email']!==f.Email && (!v?.evidence||v.email!==f.Email))reasons.push('Parent email needs verification');}
   const legacyReminders=[...ids(a['RSVP Reminders']),...ids(a['RSVP reminder'])];
   const activeLegacy=legacyReminders.some(id=>{
    const reminder=tables.reminders?.find(row=>row.id===id)?.fields;
    return !reminder||reminder['Send status']!=='Skipped'||!!reminder['Google Calendar event ID'];
   });
   if(kind==='dropin'&&activeLegacy)reasons.push('Legacy Calendar workflow');
   const es=enrollmentsByPlayer.get(ids(a.Player)[0])||[],optedOut=es.some(e=>e.fields['Weekly attendance email preference']==='Opted out');
   if(kind==='dropin'&&!campSession&&!optedOut&&(!es.length||es.some(e=>e.fields['Weekly attendance email preference']!=='Enabled')))reasons.push('Weekly check-in preference needs review');
   const response=a['RSVP status']==='Yes'?'yes':a['RSVP status']==='No'?'no':null;
   const confirmed=['pass','camp'].includes(kind),status=response==='no'?'Unavailable':confirmed?'Confirmed by registration':response==='yes'?'Attending':a['RSVP status']==='Awaiting response'?'Awaiting reply':'Not yet asked';
   const coachUnclassified=!p['Player status']&&String(a['Source coverage key']||'').startsWith('coach:')&&(!b||b['Booking status']==='Accepted');
   if(a['Session preparation status']==='Excluded'&&!coachUnclassified)continue;
   const playerId=ids(a.Player)[0], familyId=ids(p.Family)[0], bookingId=ids(a.Booking)[0], enrollmentId=(es.find(e=>ids(a.Enrollment).includes(e.id)&&e.fields['Weekly attendance email preference']!=='Enabled')||es.find(e=>e.fields['Weekly attendance email preference']!=='Enabled'))?.id;
   for(const reason of reasons){
    let target;
    if(reason==='Player name to confirm')target=action('Review player','players',playerId);
    else if(reason.startsWith('Parent email'))target=f?action('Review family contact','families',familyId):action('Review player’s family link','players',playerId);
    else if(reason==='Booking type missing'&&b)target=action('Review booking','bookings',bookingId);
    else if(reason==='Weekly check-in preference needs review'&&enrollmentId)target=action('Review enrollment','enrollments',enrollmentId);
    else target=action('Review attendance record','attendance',row.id);
    issues.push({player:p.Player,playerId,reason,...target,...(reason.startsWith('Parent email')?{reviewRevision:createHash('sha256').update(f?.Email||'').digest('hex')}:{})});
   }
   roster.push({attendanceId:row.id,age:typeof p.Age==='number'?p.Age:null,playerId:ids(a.Player)[0],name:p.Player,guardianName:f?.['Guardian name']||null,kind,status,response,actualAttendance:a['Attendance status']||'Not marked',updatedAt:a['RSVP updated at']||null,issues:reasons,optedOut});
  }
  const used=Math.max(roster.length,s['Expected headcount (owner reported)']||0),counts={yes:roster.filter(p=>p.status==='Attending').length,no:roster.filter(p=>p.status==='Unavailable').length,confirmed:roster.filter(p=>p.status==='Confirmed by registration').length,awaiting:roster.filter(p=>['Awaiting reply','Not yet asked'].includes(p.status)).length};
  if(used>roster.length)issues.push({player:(used-roster.length)+' owner-reported players',reason:'Names and contact details pending',...action('Review session roster','sessions',r.id)});if(used>s.Capacity)issues.push({player:'Session capacity',reason:'Capacity needs review before any confirmation',...action('Review session capacity','sessions',r.id)});
  const programLinks=ids(s['Weekly program']),programId=programLinks.length===1&&typeof programLinks[0]==='string'&&/^rec[A-Za-z0-9]{14}$/.test(programLinks[0])?programLinks[0]:null;
  const proD=/-PROD$/i.test(s['Source session ID']||'');
  return {id:r.id,label:s.Session,date:s.Date,time:s.Time,location:s.Venue,programId,...(proD?{proD:true}:{}),status:s['Session status'],capacity:s.Capacity,registered:roster.length,capacityUsed:used,expected:Math.max(0,used-counts.no),counts,issues,players:roster};
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time));
 return {observedAt,sessions,draftOnly:true,manualOnly:true,source:'Airtable',pendingSync:0};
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
export function createRosterSnapshotStore(store,{baseId,tables,verifiedContacts}) {
 const source=createHash('sha256').update(JSON.stringify([1,baseId,tables,verifiedContacts||{}])).digest('hex');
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
  async read({refresh=false,lastChecked:useLastChecked=false}={}){
   if(useLastChecked&&!refresh){
    const saved=lastChecked();
    if(saved)return {...saved,rosterLastChecked:true};
   }
   if(!refresh && current && clock()-Date.parse(current.observedAt)<=300000)return current;
   if(!pending){
    const updates=new Map(),started=version,entry={updates};
    entry.result=load().then(snapshot=>{
     applyAttendance(snapshot,updates);
     if(started===version){current=snapshot;remember(snapshot);}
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
