// A roster exception belongs to one date only. A removal is reversible and
// never changes a package, its original seats, attendance, money or drafts.
import {randomBytes} from 'node:crypto';
import {deny} from './coach-store.mjs';
import {canonical,digest} from './native-ledger-schema.mjs';
import {academyAccess} from './native-access.mjs';

export function initializeRosterEditor(store,tables) {
  const guests=tables.has('desk_extra_seats'),changes=tables.has('desk_seat_state');
  const view=store.get("SELECT 1 FROM sqlite_master WHERE type='view' AND name='academy_active_seats'");
  if (guests!==changes || guests!==!!view) throw Error('CLUB_STORE_MISMATCH');
  if (guests) return;
  if (store.get("SELECT 1 FROM ol_event WHERE key GLOB 'roster-edit:*' LIMIT 1")) throw Error('CLUB_STORE_MISMATCH');
  store.run(`
    CREATE TABLE desk_extra_seats(
      id TEXT PRIMARY KEY, record TEXT NOT NULL REFERENCES ol_record(id),
      player TEXT NOT NULL, name TEXT NOT NULL, age INTEGER NOT NULL, created TEXT NOT NULL,
      UNIQUE(record,player)
    );
    CREATE TABLE desk_seat_state(
      seat TEXT PRIMARY KEY, removed INTEGER NOT NULL CHECK(removed IN (0,1)), version INTEGER NOT NULL
    );
    CREATE VIEW academy_active_seats AS
      SELECT c.id,b.player,c.record,c.booking FROM camp_roster c
      JOIN camp_bookings b ON b.id=c.booking
      JOIN camp_registration_requests q ON q.id=b.request AND q.programme=b.programme AND q.status='confirmed'
      JOIN academy_programme_sessions s ON s.record=c.record AND s.programme=b.programme AND s.slot IS NOT NULL
      LEFT JOIN desk_seat_state st ON st.seat=c.id WHERE COALESCE(st.removed,0)=0
      UNION ALL SELECT g.id,g.player,g.record,NULL FROM desk_extra_seats g
      LEFT JOIN desk_seat_state st ON st.seat=g.id WHERE COALESCE(st.removed,0)=0;
  `);
}
const invalid=()=>deny('INVALID_ROSTER_EDIT',400);
const missing=()=>deny('ROSTER_NOT_FOUND',404);
const conflict=()=>deny('ROSTER_CHANGED',409);
const id=v=>typeof v==='string' && /^rec[a-z0-9]{14}$/.test(v);
const freshId=()=>'rec'+randomBytes(7).toString('hex');
const normalized=v=>v.trim().normalize('NFKC').replace(/\s+/gu,' ').toLowerCase().replace(/[’‘]/gu,"'");
const exact=(obj,fields)=>obj && Object.keys(obj).length===fields.length && fields.every(f=>Object.hasOwn(obj,f));

export function createRosterEditor({store,coaches,clock,sessionKind}) {
  function session(actor,sessionId) {
    academyAccess(coaches,actor);
    if (!id(sessionId)) invalid();
    const row=store.get(`SELECT r.id,r.evidence,s.programme FROM ol_record r
      LEFT JOIN academy_programme_sessions s ON s.record=r.id WHERE r.source_id=? AND r.kind=? AND r.status='Planned'`,
      sessionId,sessionKind);
    if (!row) missing();
    return {...row,...JSON.parse(row.evidence)};
  }
  function seats(record) {
    return store.all(`SELECT x.*,COALESCE(s.removed,0) AS removed,COALESCE(s.version,0) AS version FROM (
      SELECT c.id AS attendanceId,b.player AS playerId,p.name,q.age,1 AS booked FROM camp_roster c
        JOIN camp_bookings b ON b.id=c.booking JOIN camp_registration_requests q ON q.id=b.request AND q.status='confirmed'
        JOIN camp_players p ON p.id=b.player WHERE c.record=?
      UNION ALL SELECT id,player,name,age,0 FROM desk_extra_seats WHERE record=?
      ) x LEFT JOIN desk_seat_state s ON s.seat=x.attendanceId ORDER BY x.name COLLATE NOCASE,x.age`,record,record);
  }
  const directory=`SELECT p.id AS playerId,p.name,q.age FROM camp_players p
    JOIN camp_bookings b ON b.player=p.id JOIN camp_registration_requests q ON q.id=b.request AND q.status='confirmed'`;
  function options(actor,input) {
    if (!exact(input,['sessionId'])) invalid();
    const row=session(actor,input.sessionId), people=seats(row.id);
    const known=new Set(people.map(r=>r.playerId));
    const choices=store.all(directory+' ORDER BY b.accepted DESC,b.id').filter(p=>{
      if (known.has(p.playerId)) return false;
      known.add(p.playerId);return true;
    }).sort((a,b)=>a.name.localeCompare(b.name));
    return {sessionId:input.sessionId,capacity:row.capacity,people,choices};
  }
  function change(actor,input,action) {
    return store.transaction(()=>{
      const current=academyAccess(coaches,actor,'manage');
      const row=session(actor,input?.sessionId);
      const adding=action==='add',existing=adding && Object.hasOwn(input,'playerId');
      const keys=['requestId','sessionId',...(adding?(existing?['playerId']:['name','age']):['attendanceId','playerId','expectedVersion'])];
      if (!exact(input,keys) || typeof input.requestId!=='string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.requestId)) invalid();
      if ((!adding||existing) && !id(input.playerId)) invalid();
      if (!adding && (!id(input.attendanceId)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0)) invalid();
      const key='roster-edit:'+input.requestId.toLowerCase();
      const fingerprint=digest(canonical([action,input]));
      const prior=store.get('SELECT actor,payload FROM ol_event WHERE key=?',key);
      if (prior) {
        if (prior.actor!==current.email || JSON.parse(prior.payload).fingerprint!==fingerprint) conflict();
        return {saved:true,replay:true};
      }
      const people=seats(row.id), at=clock().toISOString();
      const count=people.filter(p=>!p.removed).length;
      let seat=input.attendanceId;
      if (adding) {
        let {playerId,name,age}=input;
        if (existing) {
          const found=store.get(directory+' WHERE p.id=? ORDER BY b.accepted DESC,b.id LIMIT 1',playerId);
          if (!found) missing();
          name=found.name; age=found.age;
        } else {
          if (typeof name!=='string'||name.length>120||!/[\p{L}]/u.test(name)||/[\p{C}<>@\u2028\u2029]/u.test(name)||
            !Number.isInteger(age)||age<0||age>120) invalid();
          name=name.normalize('NFC').trim().replace(/\s+/gu,' ');
          playerId=freshId();
        }
        if (people.some(p=>p.playerId===playerId || (normalized(p.name)===normalized(name) && p.age===age)))
          deny('ROSTER_DUPLICATE',409);
        if (count>=row.capacity) deny('ROSTER_FULL',409);
        seat=freshId();
        store.run('INSERT INTO desk_extra_seats VALUES(?,?,?,?,?,?)',seat,row.id,playerId,name,age,at);
      } else {
        const person=people.find(p=>p.attendanceId===seat && p.playerId===input.playerId);
        if (!person) missing();
        const removing=action==='remove';
        if (person.version!==input.expectedVersion || !!person.removed===removing) conflict();
        if (!removing && people.some(p=>!p.removed && (p.playerId===person.playerId ||
            (!(p.booked && person.booked) && p.age===person.age && normalized(p.name)===normalized(person.name)))))
          deny('ROSTER_DUPLICATE',409);
        if (!removing && count>=row.capacity) deny('ROSTER_FULL',409);
        store.run(`INSERT INTO desk_seat_state VALUES(?,?,?) ON CONFLICT(seat) DO UPDATE
          SET removed=excluded.removed,version=excluded.version`,seat,Number(removing),person.version+1);
      }
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,current.email,'roster-'+action,at,seat,
        JSON.stringify({sessionId:input.sessionId,fingerprint}));
      return {saved:true,replay:false};
    });
  }
  function fill(rows,assigned) {
    if (!rows.length) return;
    const bySession=new Map(rows.map(r=>[r.id,r]));
    const guests=store.all(`SELECT r.source_id,g.* FROM desk_extra_seats g JOIN ol_record r ON r.id=g.record
      LEFT JOIN desk_seat_state s ON s.seat=g.id WHERE r.status='Planned' AND COALESCE(s.removed,0)=0`+
      (assigned?' AND r.source_id IN (SELECT session_id FROM coach_assignments WHERE email=?)':'')+
      ' ORDER BY g.name COLLATE NOCASE,g.id',...(assigned?[assigned]:[]));
    for (const g of guests) {
      const row=bySession.get(g.source_id);
      if (!row) continue;
      row.players.push({attendanceId:g.id,playerId:g.player,name:g.name,age:g.age,
        kind:'dropin',status:'Added to this roster',response:'yes',actualAttendance:'Not marked',updatedAt:g.created,issues:[]});
      row.registered++;row.capacityUsed++;row.expected++;row.counts.confirmed++;
    }
  }
  return Object.freeze({options,fill,add:(a,i)=>change(a,i,'add'),remove:(a,i)=>change(a,i,'remove'),restore:(a,i)=>change(a,i,'restore')});
}
