// One confirmed registration covers the entire immutable published offer.
// Family/contact details never enter public responses, staff rosters or event logs.
import {createHmac, randomBytes} from 'node:crypto';
import {deny} from './coach-store.mjs';
import {canonical} from './native-ledger-schema.mjs';
import {academyAccess} from './native-access.mjs';

export function initializeRegistrations(store, tables) {
  const names = ['camp_registration_key','camp_families','camp_players','camp_registration_requests','camp_bookings','camp_roster'];
  if (names.every(n=>tables.has(n))) {
    if (!store.get('SELECT 1 FROM camp_registration_key WHERE id=1') &&
        store.get('SELECT 1 FROM camp_registration_requests LIMIT 1')) throw Error('CLUB_STORE_MISMATCH');
    return;
  }
  if (names.some(n=>tables.has(n))) throw Error('CLUB_STORE_MISMATCH');
  store.run(`
    CREATE TABLE camp_registration_key (id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL);
    CREATE TABLE camp_families (id TEXT PRIMARY KEY, guardian TEXT NOT NULL, email TEXT NOT NULL UNIQUE);
    CREATE TABLE camp_players (id TEXT PRIMARY KEY, family TEXT NOT NULL REFERENCES camp_families(id),
      name TEXT NOT NULL, name_key TEXT NOT NULL, identity_key TEXT NOT NULL, UNIQUE(family,identity_key));
    CREATE INDEX camp_player_identity ON camp_players(identity_key);
    CREATE TABLE camp_registration_requests (id TEXT PRIMARY KEY, programme TEXT NOT NULL, version INTEGER NOT NULL,
      command TEXT NOT NULL UNIQUE, signature TEXT NOT NULL, duplicate_key TEXT NOT NULL UNIQUE, received TEXT NOT NULL,
      age INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('confirmed','review','declined')), pending TEXT,
      FOREIGN KEY(programme,version) REFERENCES academy_programme_versions(programme,version));
    CREATE INDEX camp_request_state ON camp_registration_requests(programme,status);
    CREATE TABLE camp_bookings (id TEXT PRIMARY KEY, programme TEXT NOT NULL REFERENCES academy_programmes(id),
      request TEXT NOT NULL UNIQUE REFERENCES camp_registration_requests(id), player TEXT NOT NULL REFERENCES camp_players(id),
      price_cents INTEGER NOT NULL CHECK(price_cents>=0), accepted TEXT NOT NULL, UNIQUE(programme,player));
    CREATE TABLE camp_roster (id TEXT PRIMARY KEY, booking TEXT NOT NULL REFERENCES camp_bookings(id),
      record TEXT NOT NULL REFERENCES academy_programme_sessions(record), UNIQUE(record,booking));
  `);
}

const newId = ()=>'rec'+randomBytes(7).toString('hex');
const id = value=>typeof value==='string' && /^rec[a-z0-9]{14}$/.test(value);
const token = value=>typeof value==='string' && /^[a-f0-9]{32}$/.test(value);
const shape = (value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));
const clean = raw=>raw.trim().normalize('NFC').replace(/\s+/gu,' ');
const normalized = value=>clean(value).normalize('NFKC').toLowerCase().replace(/[’‘]/gu,"'");
const proof=(secret,data)=>createHmac('sha256',secret).update(canonical(data)).digest('hex');
const registrationSubject=(link,details)=>[link,details.identity,normalized(details.guardian),details.email];
// Check a delayed draft against the original parent submission without
// retaining the birth date or relying on a later family association.
export function registrationRecipientMatches(row) {
  return normalized(row.player)===row.name_key &&
    proof(row.secret,['submit',...registrationSubject(row.token,row),row.version])===row.signature;
}
const name = value=>typeof value==='string' && value.length<=120 && /\p{L}/u.test(value) &&
  !/[\p{C}<>@\u2028\u2029]/u.test(value);
function mailbox(raw) {
  if (typeof raw!=='string' || raw.length>254 || /[\p{C}\u2028\u2029]/u.test(raw)) return false;
  const [local,domain,...extra] = raw.trim().split('@');
  if (!local || local.length>64 || !domain || extra.length || local.startsWith('.') || local.endsWith('.') ||
      local.includes('..') || !/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/i.test(local)) return false;
  const labels = domain.split('.');
  return labels.length>1 && /^[a-z]{2,63}$/i.test(labels.pop()) &&
    labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}
function valid(input, now) {
  if (!shape(input,['requestId','version','guardian','player','email','birthDate','consent'])) return false;
  const {requestId,version,guardian,player,email,birthDate,consent} = input;
  return typeof requestId==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId) &&
    Number.isSafeInteger(version) && version>=1 && consent==='yes' && name(guardian) && name(player) &&
    mailbox(email) && typeof birthDate==='string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(birthDate) &&
    birthDate<=now.slice(0,10) && Number.isFinite(Date.parse(birthDate)) &&
    new Date(birthDate).toISOString().slice(0,10)===birthDate;
}
const ageOn = (birth,day)=>Number(day.slice(0,4))-Number(birth.slice(0,4))-(day.slice(5)<birth.slice(5)?1:0);
const schedule = terms=>canonical([terms.dates,terms.startTime,terms.endTime,terms.timeZone,terms.venue]);

// Pricing can change for new bookings. Existing dates, venue and hours cannot
// be silently replaced. Withdrawing a link never frees occupied places.
export function protectBookings(store, programme, terms) {
  const extra=store.all(`SELECT s.day,r.evidence,COUNT(*) AS n FROM academy_active_seats a
    JOIN academy_programme_sessions s ON s.record=a.record JOIN ol_record r ON r.id=s.record
    WHERE s.programme=? GROUP BY s.record HAVING COUNT(a.booking)<COUNT(*)`,programme);
  for (const row of extra) {
    const day=JSON.parse(row.evidence);
    if (row.n>terms.capacity || !terms.dates.includes(row.day) ||
        ['startTime','endTime','venue','timeZone'].some(key=>day[key]!==terms[key])) deny('PROGRAMME_BOOKED',409);
  }
  const active = store.get(`SELECT COUNT(*) AS n, MIN(r.age) AS youngest, MAX(r.age) AS oldest
    FROM camp_bookings b JOIN camp_registration_requests r ON r.id=b.request WHERE b.programme=?`, programme);
  if (!active.n) return;
  const booked = store.get(`SELECT v.terms FROM camp_bookings b
    JOIN camp_registration_requests r ON r.id=b.request
    JOIN academy_programme_versions v ON v.programme=r.programme AND v.version=r.version
    WHERE b.programme=? LIMIT 1`,programme);
  if (active.n>terms.capacity || active.youngest<terms.minAge || active.oldest>terms.maxAge ||
      schedule(terms)!==schedule(JSON.parse(booked.terms))) deny('PROGRAMME_BOOKED',409);
}

export function createNativeRegistrations({store,coaches,clock,sessionKey,sessionKind,publication,confirmations}) {
  // Fetch only the currently published version and its exact active roster
  // records. An inconsistent link must never be replaced by a similar session.
  function inventory(link,now) {
    const published = token(link) && publication(link);
    if (!published) return null;
    const {id,terms} = published;
    if (!Number.isSafeInteger(terms.priceCents) || terms.priceCents<0 || terms.priceCents>100000000 ||
        !Number.isSafeInteger(terms.capacity) || terms.capacity<1 || terms.capacity>10000) return null;
    const rows = store.all(`SELECT s.day,s.record,s.slot,r.kind,r.day AS day_key,r.label,r.status,r.source_id,r.evidence,
      (SELECT COUNT(*) FROM camp_roster c WHERE c.record=s.record) AS occupied,
      (SELECT COUNT(*) FROM academy_active_seats a WHERE a.record=s.record) AS attending
      FROM academy_programme_sessions s JOIN ol_record r ON r.id=s.record
      WHERE s.programme=? AND s.slot IS NOT NULL ORDER BY s.day`,id);
    if (!rows.length || rows.length!==terms.dates.length) return null;
    const {n} = store.get('SELECT COUNT(*) AS n FROM camp_bookings WHERE programme=?',id);
    let closed=false, full=n>=terms.capacity;
    for (const [index,row] of rows.entries()) {
      const fields = JSON.parse(row.evidence), key = sessionKey(fields,id);
      if (row.kind!==sessionKind || row.status!=='Planned' || fields.status!==row.status || row.label!==terms.title ||
          row.day!==terms.dates[index] ||
          row.day_key!==row.day || fields.date!==row.day || row.record!==key.id || row.source_id!==key.source ||
          row.slot!==sessionKey(fields).id || !Number.isFinite(Date.parse(fields.startAt)) ||
          ['title','venue','timeZone','startTime','endTime','capacity'].some(k=>fields[k]!==terms[k])) return null;
      if (Date.parse(fields.startAt)<=now) closed=true;
      if (row.attending>=fields.capacity) full=true;
      if (row.occupied!==n && !full) return null;
    }
    return {...published,rows,full,closed};
  }

  function contactBlock(details,guardian,booked) {
    if (guardian && normalized(guardian)!==normalized(details.guardian))
      return 'This email belongs to a different guardian. Verify the contact before registering again.';
    if (booked) return 'A player with this name and birth date already has a place.';
    return null;
  }

  function offerBlock(live,original,age) {
    if (!live) return 'The original programme is unavailable.';
    if (live.closed) return 'This camp has already started.';
    if (live.full) return 'This camp is full. There is no place available.';
    if (schedule(live.terms)!==schedule(original)) return 'The schedule has changed. The guardian must register again.';
    if (age<live.terms.minAge || age>live.terms.maxAge) return 'This player is outside the current age range.';
    return null;
  }

  function datedGuest(programme,details,age) {
    const guests=store.all(`SELECT g.name,g.age,p.identity_key FROM desk_extra_seats g
      JOIN academy_programme_sessions s ON s.record=g.record
      LEFT JOIN desk_seat_state st ON st.seat=g.id LEFT JOIN camp_players p ON p.id=g.player
      WHERE s.programme=? AND s.slot IS NOT NULL AND COALESCE(st.removed,0)=0`,programme);
    return guests.some(g=>g.identity_key===details.identity || (g.age===age && normalized(g.name)===normalized(details.player)))
      ? 'A matching player is already on a dated roster. Check and remove the manual entry before confirming the package.' : null;
  }

  function match(programme,details,age) {
    const family = store.get('SELECT id,guardian FROM camp_families WHERE email=?',details.email);
    const people = store.all(`SELECT p.id,p.family,b.id AS booking FROM camp_players p
      LEFT JOIN camp_bookings b ON b.player=p.id AND b.programme=? WHERE p.identity_key=?`,programme,details.identity);
    const player = people.find(p=>p.family===family?.id);
    const duplicate = !!player?.booking && normalized(family.guardian)===normalized(details.guardian);
    const blocked = contactBlock(details,family?.guardian,people.some(p=>p.booking)) || datedGuest(programme,details,age);
    let reason = blocked;
    if (!blocked && !player && people.length) reason='A player with this name and birth date has a different family. Verify this is a separate player.';
    else if (!blocked && !player && family && store.get('SELECT 1 FROM camp_players WHERE family=? AND name_key=? LIMIT 1',
        family.id,normalized(details.player))) reason='Same name in this family with a different birth date. Verify these are different children.';
    return {family:family?.id,player:player?.id,reason,blocked,duplicate};
  }

  function book(request,packageOffer,details,matched,price,at) {
    const family = matched.family || newId(), player = matched.player || newId(), booking = newId();
    if (!matched.family) store.run('INSERT INTO camp_families VALUES(?,?,?)',family,details.guardian,details.email);
    if (!matched.player) store.run('INSERT INTO camp_players VALUES(?,?,?,?,?)',
      player,family,details.player,normalized(details.player),details.identity);
    store.run('INSERT INTO camp_bookings VALUES(?,?,?,?,?,?)',booking,packageOffer.id,request,player,price,at);
    for (const row of packageOffer.rows) store.run('INSERT INTO camp_roster VALUES(?,?,?)',newId(),booking,row.record);
    confirmations?.enqueue(booking,request,packageOffer.id);
    return booking;
  }

  function submit(link,input) {
    if (!token(link)) return {status:'unavailable'};
    let accepted;
    const result=store.transaction(()=>{
      const now = clock(), at = now.toISOString();
      if (!valid(input,at)) return {status:'invalid'};
      const {birthDate,version} = input;
      const command = input.requestId.toLowerCase();
      const key = store.get('SELECT secret FROM camp_registration_key WHERE id=1');
      // Keep the matching key separate from rotatable web credentials. No raw
      // birth date is retained, including in the retry journal or review queue.
      const secret = key?.secret || randomBytes(32).toString('hex');
      const sign = data=>proof(secret,data);
      const details = {
        player:clean(input.player), guardian:clean(input.guardian), email:input.email.trim().toLowerCase(),
        identity:sign(['child',normalized(input.player),birthDate])
      };
      const subject = registrationSubject(link,details);
      const signature = sign(['submit',...subject,version]);
      const receipt = store.get(`SELECT r.signature,r.status,v.terms FROM camp_registration_requests r
        JOIN academy_programme_versions v ON v.programme=r.programme AND v.version=r.version WHERE r.command=?`,command);
      if (receipt) {
        if (receipt.signature!==signature) return {status:'conflict'};
        return outcome(receipt.status,JSON.parse(receipt.terms),true);
      }
      const live = inventory(link,now.valueOf());
      if (!live || live.closed) return {status:'unavailable'};
      if (live.version!==version) return {status:'changed'};
      const age = ageOn(birthDate,live.terms.dates[0]);
      if (age<live.terms.minAge || age>live.terms.maxAge) return {status:'ineligible'};
      // A pending review cannot accept a changed schedule on the guardian's
      // behalf. A new form for the replacement dates may start a fresh review.
      const duplicateKey = sign(['registration',...subject,schedule(live.terms)]);
      const previous = store.get('SELECT status FROM camp_registration_requests WHERE duplicate_key=?',duplicateKey);
      if (previous) return {status:previous.status==='review'?'review':'received',replay:true};
      if (live.full) return {status:'full'};
      const matched = match(live.id,details,age);
      if (matched.duplicate) return {status:'received',replay:true};
      const status = matched.reason?'review':'confirmed', request = newId();
      if (!key) store.run('INSERT INTO camp_registration_key VALUES(1,?)',secret);
      store.run('INSERT INTO camp_registration_requests VALUES(?,?,?,?,?,?,?,?,?,?)',
        request,live.id,version,command,signature,duplicateKey,at,age,status,
        matched.reason?JSON.stringify({...details,reason:matched.reason}):null);
      if (status==='confirmed') accepted=book(request,live,details,matched,live.terms.priceCents,at);
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','registration:'+request,'parent',
        'registration-'+status,at,request,JSON.stringify({programme:live.id,version}));
      return outcome(status,live.terms,false);
    });
    if (accepted) confirmations?.process(accepted);
    return result;
  }

  function outcome(status,terms,replay) {
    if (status==='confirmed') {
      const {title,venue,startTime,endTime,timeZone,priceCents,dates} = terms;
      return {status,replay,title,venue,startTime,endTime,timeZone,priceCents,dates};
    }
    return {status:status==='review'?'review':'received',replay};
  }

  function counts(actor) {
    academyAccess(coaches,actor);
    const result = new Map();
    const rows = store.all(`SELECT programme,status,COUNT(*) AS n FROM camp_registration_requests
      WHERE status<>'declined' GROUP BY programme,status`);
    for (const row of rows) {
      if (!result.has(row.programme)) result.set(row.programme,{confirmed:0,review:0});
      result.get(row.programme)[row.status]=row.n;
    }
    return result;
  }

  function list(actor,programme) {
    const viewer=academyAccess(coaches,actor);
    if (!id(programme)) deny('PROGRAMME_NOT_FOUND',404);
    // A draft may propose different capacity. Report the accepted offer first.
    const current = store.get(`SELECT v.terms,p.token FROM academy_programmes p
      JOIN academy_programme_versions v ON v.programme=p.id WHERE p.id=?
      ORDER BY (v.published_version=v.version) IS TRUE DESC, v.version DESC LIMIT 1`,programme);
    if (!current) deny('PROGRAMME_NOT_FOUND',404);
    const rows = store.all(`SELECT r.id,r.status,r.age,r.received,r.pending,b.id AS booking,b.price_cents,
      p.name,f.guardian,f.email,v.terms,contact.guardian AS current_guardian,
      CASE WHEN r.status='review' THEN EXISTS(SELECT 1 FROM camp_players candidate
        JOIN camp_bookings prior ON prior.player=candidate.id AND prior.programme=r.programme
        WHERE candidate.identity_key=json_extract(r.pending,'$.identity')) END AS booked
      FROM camp_registration_requests r
      JOIN academy_programme_versions v ON v.programme=r.programme AND v.version=r.version
      LEFT JOIN camp_bookings b ON b.request=r.id LEFT JOIN camp_players p ON p.id=b.player
      LEFT JOIN camp_families f ON f.id=p.family
      LEFT JOIN camp_families contact ON contact.email=json_extract(r.pending,'$.email')
      WHERE r.programme=? AND r.status<>'declined'
      ORDER BY r.status DESC,r.received,r.id`,programme);
    const live = rows.some(row=>row.pending) && inventory(current.token,clock().valueOf());
    const registrations = rows.map(row=>{
      const terms = JSON.parse(row.terms), {dates,priceCents} = terms;
      const pending = row.pending?JSON.parse(row.pending):null;
      const block = pending && (contactBlock(pending,row.current_guardian,row.booked) ||
        offerBlock(live,terms,row.age) || datedGuest(programme,pending,row.age));
      return {
        id:row.id,status:row.status,age:row.age,receivedAt:row.received,dates,priceCents:row.price_cents??priceCents,
        player:pending?.player??row.name,guardian:pending?.guardian??row.guardian,email:pending?.email??row.email,
        ...(pending?{blocked:Boolean(block),reason:block || pending.reason}:{bookingId:row.booking})
      };
    });
    const confirmed = registrations.filter(row=>row.status==='confirmed').length;
    if(!viewer.familyAccess) for (const r of registrations) {
      delete r.priceCents;
      delete r.bookingId;
    }
    return {registrations,capacity:JSON.parse(current.terms).capacity,confirmed,review:registrations.length-confirmed};
  }

  function resolve(actor,input) {
    let accepted;
    const result=store.transaction(()=>{
      coaches.owner(actor);
      if (!shape(input,['programmeId','id','decision']) || !['accept','decline'].includes(input.decision) ||
          !id(input.programmeId) || !id(input.id)) deny('REGISTRATION_NOT_FOUND',404);
      const {programmeId,decision} = input;
      const request = store.get(`SELECT r.*,v.terms,p.token FROM camp_registration_requests r
        JOIN academy_programmes p ON p.id=r.programme
        JOIN academy_programme_versions v ON v.programme=r.programme AND v.version=r.version
        WHERE r.id=? AND r.programme=?`,input.id,programmeId);
      if (!request) deny('REGISTRATION_NOT_FOUND',404);
      const status = decision==='accept'?'confirmed':'declined';
      if (status===request.status && store.get('SELECT 1 FROM ol_event WHERE key=?','review:'+request.id))
        return list(actor,programmeId);
      if (request.status!=='review') deny('REGISTRATION_CONFLICT',409);
      const now = clock(), at = now.toISOString();
      if (status==='confirmed') {
        const live = inventory(request.token,now.valueOf()), original = JSON.parse(request.terms);
        if (offerBlock(live,original,request.age)) deny('REGISTRATION_UNAVAILABLE',409);
        const details = JSON.parse(request.pending), matched = match(programmeId,details,request.age);
        if (matched.blocked) deny('REGISTRATION_CONFLICT',409);
        accepted=book(request.id,live,details,matched,original.priceCents,at);
      }
      store.run('UPDATE camp_registration_requests SET status=?,pending=NULL WHERE id=?',status,request.id);
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','review:'+request.id,coaches.ownerEmail,
        'registration-'+status,at,request.id,JSON.stringify({programme:programmeId,version:request.version}));
      return list(actor,programmeId);
    });
    if (accepted) confirmations?.process(accepted);
    return result;
  }

  function fillRoster(rows,assigned) {
    if (!rows.some(session=>session.programId)) return rows;
    const byRecord = new Map(rows.map(session=>[session.id,session]));
    const players = store.all(`SELECT r.source_id,c.id AS attendanceId,b.player,p.name,q.age,b.accepted
      FROM camp_roster c JOIN ol_record r ON r.id=c.record JOIN camp_bookings b ON b.id=c.booking
      JOIN camp_players p ON p.id=b.player JOIN camp_registration_requests q ON q.id=b.request
      LEFT JOIN desk_seat_state st ON st.seat=c.id
      WHERE COALESCE(st.removed,0)=0 AND r.kind=? `+(assigned?'AND r.source_id IN (SELECT session_id FROM coach_assignments WHERE email=?) ':'')+
      'ORDER BY p.name COLLATE NOCASE,p.id',sessionKind,...(assigned?[assigned]:[]));
    for (const player of players) {
      const row = byRecord.get(player.source_id);
      if (!row) continue;
      row.players.push({
        attendanceId:player.attendanceId,playerId:player.player,name:player.name,age:player.age,
        kind:'camp',status:'Confirmed by registration',response:'yes',actualAttendance:'Not marked',
        updatedAt:player.accepted,issues:[]
      });
      row.registered++;
      row.capacityUsed++;
      row.expected++;
      row.counts.confirmed++;
    }
    return rows;
  }

  return {
    offer(link) {
      const current = inventory(link,clock().valueOf());
      if (!current) return null;
      const {terms,version,full,closed} = current;
      return {terms,version,full,closed};
    },
    submit, list, counts, resolve, fillRoster
  };
}
