// Dated attendance is separate from registration, roster membership and money.
// Clearing a mark keeps its version so an older device cannot restore it by mistake.
import {deny} from './coach-store.mjs';
import {canonical,digest} from './native-ledger-schema.mjs';

export function initializeAttendance(store,tables) {
  if (tables.has('desk_attendance')) return;
  if (store.get("SELECT 1 FROM ol_event WHERE key GLOB 'camp-attendance:*' LIMIT 1"))
    throw Error('CLUB_STORE_MISMATCH');
  store.run(`CREATE TABLE desk_attendance(
    attendance_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, player_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('Present','Absent','Not marked')),
    version INTEGER NOT NULL CHECK(version>0), updated_at TEXT NOT NULL
  );
  CREATE INDEX desk_attendance_session ON desk_attendance(session_id);`);
}

const fields=['requestId','sessionId','attendanceId','playerId','status','expectedVersion'];
const id=value=>typeof value==='string' && /^rec[a-z0-9]{14}$/.test(value);
const valid=input=>input && typeof input==='object' && !Array.isArray(input) &&
  Object.keys(input).length===fields.length && fields.every(key=>Object.hasOwn(input,key)) &&
  typeof input.requestId==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.requestId) &&
  [input.sessionId,input.attendanceId,input.playerId].every(id) &&
  ['Present','Absent','Not marked'].includes(input.status) &&
  Number.isSafeInteger(input.expectedVersion) && input.expectedVersion>=0 && input.expectedVersion<Number.MAX_SAFE_INTEGER;

function venueDay(now,timeZone) {
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
  const parts=Object.fromEntries(fmt.formatToParts(now).map(({type,value})=>[type,value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}

export function createNativeAttendance({store,coaches,clock=()=>new Date(),sessionKind='Dated Attendance (internal)'}) {
  function mark(actor,input) {
    if (!valid(input)) deny('INVALID_ATTENDANCE_CHANGE',400);
    const {sessionId,attendanceId,playerId,expectedVersion,status}=input;
    return store.transaction(()=>{
      // Recheck permissions and roster membership even for a saved request.
      if (!actor?.email) deny();
      const fresh=coaches.actor(actor.email);
      const superAdmin=fresh.role==='admin' && fresh.familyAccess===true;
      if (fresh.sessionVersion!==actor.sessionVersion || fresh.role!==actor.role ||
          !!fresh.familyAccess!==!!actor.familyAccess || (!superAdmin && !['owner','coach'].includes(fresh.role))) deny();
      coaches.requireSession(fresh,sessionId);
      const seat=store.get(`SELECT r.day,r.evidence,m.status,m.version,m.updated_at,m.session_id,m.player_id
        FROM academy_active_seats s JOIN ol_record r ON r.id=s.record
        LEFT JOIN desk_attendance m ON m.attendance_id=s.id
        WHERE s.id=? AND s.player=? AND r.source_id=? AND r.kind=? AND r.status='Planned'`,
        attendanceId,playerId,sessionId,sessionKind);
      if (!seat || (seat.version && (seat.session_id!==sessionId || seat.player_id!==playerId)))
        deny('ATTENDANCE_NOT_FOUND',404);
      const session=JSON.parse(seat.evidence);
      if (session.date!==seat.day || session.status!=='Planned' || !session.timeZone) deny('ATTENDANCE_NOT_FOUND',404);
      const now=clock();
      if (seat.day>venueDay(now,session.timeZone)) deny('ATTENDANCE_NOT_OPEN',409);
      const key='camp-attendance:'+input.requestId.toLowerCase();
      const fingerprint=digest(canonical([sessionId,attendanceId,playerId,expectedVersion,status]));
      const prior=store.get('SELECT actor,payload FROM ol_event WHERE key=?',key);
      const version=seat.version??0, previous=seat.status??'Not marked';
      const current={sessionId,attendanceId,playerId,status:previous,version,updatedAt:seat.updated_at,replay:true};
      if (prior) {
        if (prior.actor!==fresh.email || JSON.parse(prior.payload).fingerprint!==fingerprint)
          deny('ATTENDANCE_REQUEST_REUSED',409);
        // A retry after a later correction reports what is on the roster now.
        return current;
      }
      if (expectedVersion!==version) deny('ATTENDANCE_CHANGED',409);
      if (previous===status) return current;
      const at=now.toISOString(), next=version+1;
      store.run(`INSERT INTO desk_attendance(attendance_id,session_id,player_id,status,version,updated_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(attendance_id) DO UPDATE SET
        status=excluded.status,version=excluded.version,updated_at=excluded.updated_at`,
        attendanceId,sessionId,playerId,status,next,at);
      const action=status==='Not marked'?'attendance-cleared':'attendance-marked';
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,fresh.email,action,at,attendanceId,
        JSON.stringify({fingerprint,sessionId,playerId,previous,status,version:next}));
      store.run('INSERT INTO coach_audit VALUES(?,?,?,?,?,?)',key,fresh.email,action,attendanceId,at,
        JSON.stringify({previous,status,version:next}));
      return {sessionId,attendanceId,playerId,status,version:next,updatedAt:at,replay:false};
    });
  }

  function fill(rows,assigned) {
    if (!rows.some(row=>row.players.length)) return rows;
    const marks=store.all(`SELECT * FROM desk_attendance`+(assigned
      ?' WHERE session_id IN (SELECT session_id FROM coach_assignments WHERE email=?)':''),
      ...(assigned?[assigned]:[]));
    const bySeat=new Map(marks.map(m=>[m.attendance_id,m]));
    const days=new Map(), now=clock();
    for (const row of rows) {
      if (!row.players.length) continue;
      if (!days.has(row.timeZone)) days.set(row.timeZone,venueDay(now,row.timeZone));
      row.attendanceOpen=row.status==='Planned' && row.date<=days.get(row.timeZone);
      for (const player of row.players) {
        const m=bySeat.get(player.attendanceId);
        player.attendanceVersion=0;
        if (!m || row.id!==m.session_id || player.playerId!==m.player_id) continue;
        player.actualAttendance=m.status;
        player.attendanceVersion=m.version;
        player.updatedAt=m.updated_at;
      }
    }
    return rows;
  }

  return Object.freeze({mark,fill});
}
