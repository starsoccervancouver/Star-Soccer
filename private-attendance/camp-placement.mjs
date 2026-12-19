import training from '../training.js';
import historicalPrograms from './weekly-programs.json' with {type:'json'};
import currentReview from '../program-catalog.json' with {type:'json'};
import winterCamps from '../winter-camps.js';
import campaign from '../campaign-source.js';
import {sessionTimes, vancouverInstant} from './airtable-roster.mjs';
import {assignmentConflict} from './schedule-conflicts.mjs';
import {normalize} from './gmail-message.mjs';

const dayCamp = 'SS-DAY-CAMP-V1', revisedDropIn = 'SS-CAMP-DROPIN-V2';
export const campVersions = [dayCamp, 'SS-CAMP-V2', 'SS-CAMP-DROPIN-V1', revisedDropIn];
const sourcePrefix = 'gmail-camp:';
const sameLink = (value, id) => Array.isArray(value) && value.length === 1 && value[0] === id;
const split = (value, separator) => (value || '').split(separator).map(item => item.trim()).filter(Boolean);
const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every(x => b.includes(x));
const review = reason => ({placed: false, message: reason});
const open = new Set(['Planned', 'Confirmed']);
const email = value => String(value || '').trim().toLowerCase();
const priceMatches = (event, price) => event.quotedPrice == null ||
  /^\d+(?:\.\d{1,2})?$/.test(String(event.quotedPrice).trim()) && Number(event.quotedPrice) === price;
export const campVisitColumns=['Original landing page','Original traffic source','Original visit ID'];

export function campVisitFields(event) {
  if (!campVersions.includes(event?.version)) return {};
  const path=event.attribution?.['Landing page path'], visit=event.attribution?.['Visit ID'];
  const source=campaign.channels.includes(event.originalSource) ? event.originalSource : 'Unknown';
  return {
    ...(campaign.isLandingPath(path)?{'Original landing page':path}:{}),
    ...(campaign.visitPattern.test(visit || '')?{'Original visit ID':visit}:{}),
    ...(path || visit || source!=='Unknown'?{'Original traffic source':source}:{})
  };
}

export async function preserveCampVisit(db,booking,fields) {
  const known=value=>Boolean(value && value!=='Unknown');
  if (Object.entries(fields).some(([key,value])=>known(value) && known(booking.fields[key]) && booking.fields[key]!==value)) return;
  const patch=Object.fromEntries(Object.entries(fields).filter(([key,value])=>
    !known(booking.fields[key]) && booking.fields[key]!==value));
  if (Object.keys(patch).length) await db.save('bookings',patch,{id:booking.id});
}

export function campRequest(event, now) {
  if (event.campVenue && normalize(event.campVenue) !== 'kitsilano turf') return;
  const references = event.subject?.match(/\bSS-(?:CAMP|DAY)-[A-Z0-9-]{4,80}\b/ig) || [];
  if (references.some(value => value !== event.reference)) return;
  if (!campVersions.includes(event.version) || !/^\d{1,2}$/.test(event.age || '')) return;
  if (event.version === dayCamp) {
    const date = '2026-11-20';
    if (event.campId === 'pro-d-2026-11-20' && event.dates === date &&
        Number(event.age) >= 6 && Number(event.age) <= 13 && priceMatches(event, 60)) {
      return {price: 60, dates: [date], slots: [{key: 'SS-20261120-KITS-PROD', date, time: '12 pm–3 pm'}]};
    }
    return;
  }
  const kind = event.version === 'SS-CAMP-V2' ? 'week' : 'dropin';
  const dates = split(event.dates, ',');
  try {
    // The website tags drop-ins that include Dec 25 with V2. V1 keeps
    // the original free holiday visit, even on a later retry.
    const revised = event.version === revisedDropIn;
    if (revised && (event.quotedPrice == null || !dates.includes(winterCamps.getWeek(event.campWeek)?.freeDate))) return;
    const quote = (revised ? winterCamps.quoteRegistration : winterCamps.quote)(
      {week: event.campWeek, kind, slot: event.campSlot, age: event.age, dates}, now);
    if (priceMatches(event, quote.price) && sameSet(dates, quote.dates) && sameSet(split(event.campKeys, ';'), quote.sessions.map(slot => slot.key))) {
      return {price: quote.price, dates: quote.dates, slots: quote.sessions};
    }
  } catch {
    // Late, invalid or obsolete requests stay in the placement queue.
  }
}

export function weeklyRequest(event, published) {
  if(!['SS-WEEKLY-V2','SS-PASS-V1'].includes(event.version))return;
  const dates=split(event.dates,','),type=event.version==='SS-PASS-V1'?'pass4':'dropin';
  try{
    const moved=['wednesday','friday'].includes(event.sessionId);
    const historic=moved&&dates[0]<training.weeklyTurfMoveDate;
    // One placement request has one shared venue. Do not silently move a pass
    // spanning the old and new locations; leave it with the existing review flow.
    if(historic&&dates.some(date=>date>=training.weeklyTurfMoveDate))return;
    const source=historic?null:published;
    const s=source?.sessions.find(row=>row.id===event.sessionId);
    if(source && (!s||!s.active||!Number.isFinite(s[type])||s[type]<=0))return;
    const reviewedPrograms=historic?historicalPrograms:currentReview;
    const q=s ? training.bookChoice({session:s,type,price:s[type],label:type==='pass4'?'Four-session pass':'Drop-in'},dates[0],event.age,new Date(event.received))
      : training.booking(event.sessionId,type,dates[0],event.age,new Date(event.received));
    if(!sameSet(dates,q.dates)||q.price!==Number(event.quotedPrice)||q.label!==event.option)return;
    const time=q.session.time.replaceAll('.','');
    const offer=s?{...s,venue:q.location}:reviewedPrograms.sessions.find(s=>s.id===event.sessionId);
    if(!offer || offer[type]!==q.price || offer.time!==q.session.time || offer.venue!==q.location)return;
    return {weekly:true,venue:q.location,pass:type==='pass4',price:q.price,dates,capacity:offer.capacity,
      termsVersion:source?.version||reviewedPrograms.version,slots:dates.map(date=>({date,time,key:'SS-'+date.replaceAll('-','')+'-'+q.session.day.slice(0,2).toUpperCase()}))};
  }catch{return;}
}
// Resolve the entire schedule before writing anything. The same checks serve
// initial placement, resuming a partial write and the read-only repair preview.
async function planPlacement(db, {event, registration, family, player, now = new Date(), weekly, confirmationId}) {
  const r = registration?.fields;
  if (!registration?.id || !player?.id || !family?.id || !event?.id || !event.reference ||
      !['Needs review', 'Processing', 'Expected', 'Confirmed'].includes(r?.Status) ||
      r['Source Gmail ID'] !== event.id || r.Reference !== event.reference ||
      r['Registration kind'] !== event.version ||
      confirmationId && r['Confirmation Gmail ID'] && r['Confirmation Gmail ID'] !== confirmationId ||
      r.Family?.length && !sameLink(r.Family, family.id) || r.Player?.length && !sameLink(r.Player, player.id) ||
      !sameLink(player.fields.Family, family.id) || player.fields['Player status'] !== 'Active' ||
      normalize(player.fields.Player) !== normalize(r.Child) ||
      event.child && normalize(event.child) !== normalize(r.Child) ||
      event.contact && email(event.contact) !== email(r['Parent email'])) {
    return review('Check the family, player and existing registration before placing.');
  }
  const request = weekly || campRequest(event, new Date(event.received));
  if (!request || !Number.isFinite(now.getTime()) || !Number.isFinite(Date.parse(event.received)) ||
      !weekly && r['Camp session keys'] && !sameSet(split(r['Camp session keys'], ';'), request.slots.map(slot => slot.key))) {
    return review('Check the original camp dates, time slots, price and age eligibility.');
  }

  const source = (weekly?'gmail-weekly:':sourcePrefix) + event.reference;
  const bookingType = event.version === 'SS-CAMP-V2' ? 'Camp package' : request.pass ? 'Four consecutive sessions' : 'Drop-in';
  const bookings = await db.list('bookings', ['Source booking ID', 'Booking reference', 'Player', 'Family', 'Booking status',
    'Covered dates', 'Start date', 'First session', 'Attendance', 'Booking type', 'Charge review', 'Charge CAD', 'Agreed per-visit CAD', ...campVisitColumns]);
  const own = bookings.filter(({fields}) => fields['Source booking ID'] === source || fields['Booking reference'] === event.reference);
  const existing = own[0];
  if (own.length > 1 || r.Booking?.length && !sameLink(r.Booking, existing?.id) || existing && (
    existing.fields['Booking reference'] !== event.reference ||
    existing.fields['Source booking ID'] && existing.fields['Source booking ID'] !== source ||
    !sameLink(existing.fields.Player, player.id) || !sameLink(existing.fields.Family, family.id) ||
    existing.fields['Booking status'] !== 'Accepted' || existing.fields['Booking type'] !== bookingType ||
    existing.fields['Charge review'] !== 'Agreed' || existing.fields['Charge CAD'] !== request.price ||
    event.version === revisedDropIn && existing.fields['Agreed per-visit CAD'] !== request.price / request.slots.length ||
    existing.fields['Start date'] !== request.dates[0] ||
    !sameSet(split(existing.fields['Covered dates'], ','), request.dates)
  )) return review('Check the existing booking reference, player, family, dates and agreed price.');
  if (bookings.some(({id, fields}) => id !== existing?.id && fields.Player?.includes(player.id) &&
    !['Cancelled', 'Completed'].includes(fields['Booking status']) &&
    split(fields['Covered dates'] || fields['Start date'], /[,;\n]+/).some(date => request.dates.includes(date)))) {
    return review('Check a potentially overlapping camp booking before placing.');
  }

  const sessions = await db.list('sessions', ['Source session ID', 'Session', 'Date', 'Time', 'Venue', 'Coach', 'Session status', 'Weekly program', 'Capacity', 'Attendance', 'Expected headcount (owner reported)', 'Session rate CAD']);
  const attendance = await db.list('attendance', ['Source coverage key', 'Player', 'Session', 'Booking', 'Coverage state',
    'Coverage approved', 'Session preparation status', 'Session date', 'Website Registrations']);
  const coverage = [];
  for (const slot of request.slots) {
    const matches = sessions.filter(row => row.fields['Source session ID'] === slot.key);
    const session = matches[0];
    const s = session?.fields;
    if (matches.length !== 1) return review('Check the missing or duplicated session for ' + slot.date + ' at ' + slot.time + '.');
    if (!open.has(s['Session status'])) return review('The requested session is cancelled or closed on ' + slot.date + ' at ' + slot.time + '.');
    if (event.version === revisedDropIn && s['Session rate CAD'] != null && s['Session rate CAD'] !== request.price / request.slots.length) {
      return review('Check the session rate against the published drop-in price for ' + slot.date + ' at ' + slot.time + '.');
    }
    if (s.Date !== slot.date || s.Venue !== (weekly?request.venue:'Kitsilano Turf') ||
        (weekly?s['Weekly program']?.length!==1:s['Weekly program']?.length) ||
        !Number.isInteger(s.Capacity) || s.Capacity < 1 || s.Capacity > 20 || weekly?.capacity && s.Capacity>weekly.capacity) {
      return review('Check the dated camp session and its capacity before placing.');
    }
    let startsAt;
    if(assignmentConflict(session,sessions))return review('Resolve a conflicting dated coach assignment before placing.');
    try {
      const [start, end] = sessionTimes(s.Time).map(time => vancouverInstant(slot.date, time));
      const expected = sessionTimes(slot.time).map(time => vancouverInstant(slot.date, time));
      if (start !== expected[0] || end !== expected[1]) {
        return review('Check the camp session time before placing.');
      }
      startsAt = Date.parse(start);
    } catch {
      return review('Check the camp session time before placing.');
    }
    const rows = attendance.filter(row => row.fields.Session?.includes(session.id));
    if (!sameSet(rows.map(row => row.id), s.Attendance || []) || rows.some(({fields}) =>
      !sameLink(fields.Session, session.id) || fields['Session date'] !== slot.date ||
      !['Active', 'Void'].includes(fields['Coverage state']) ||
      fields['Coverage state'] === 'Active' && fields.Player?.length !== 1)) {
      return review('Check the camp roster entries and capacity before placing.');
    }
    const sourceKey = source + ':' + slot.key;
    const previous = attendance.filter(({fields}) => fields['Source coverage key'] === sourceKey ||
      existing && !fields['Source coverage key'] && sameLink(fields.Booking, existing.id) && sameLink(fields.Session, session.id));
    const alreadyPlaced = previous.length === 1 && existing && sameLink(previous[0].fields.Booking, existing.id) &&
      sameLink(previous[0].fields.Session, session.id) && sameLink(previous[0].fields.Player, player.id) &&
      sameLink(previous[0].fields['Website Registrations'], registration.id) && previous[0].fields['Coverage state'] === 'Active' &&
      previous[0].fields['Coverage approved'] === true && previous[0].fields['Session preparation status'] !== 'Excluded';
    const active = rows.filter(row => row.fields['Coverage state'] === 'Active');
    const autoPlaced = active.filter(row => /^(gmail-camp:|gmail-weekly:)/.test(row.fields['Source coverage key']||'')).length;
    const reported = s['Expected headcount (owner reported)'] ?? 0;
    if (previous.length && !alreadyPlaced || active.some(row => row.fields.Player.includes(player.id) && row !== previous[0]) ||
        !Number.isInteger(reported) || reported < 0) {
      return review('Check the existing seat and roster links for ' + slot.date + ' at ' + slot.time + '.');
    }
    if (!alreadyPlaced && startsAt <= now.getTime()) return review('The requested session on ' + slot.date + ' at ' + slot.time + ' has started.');
    if (Math.max(active.length, reported + autoPlaced) + (alreadyPlaced ? 0 : 1) > s.Capacity) {
      return review('The requested session is full on ' + slot.date + ' at ' + slot.time + '.');
    }
    coverage.push({sourceKey, session, date:slot.date, key:slot.key, sessionId:session.id, attendanceId:previous[0]?.id ?? null});
  }
  if (existing && !sameLink(existing.fields['First session'], coverage[0].sessionId)) {
    return review('Check the first session linked to the existing booking.');
  }
  if (attendance.some(({id,fields}) => fields['Coverage state'] !== 'Void' &&
      (existing && fields.Booking?.includes(existing.id) || fields['Website Registrations']?.includes(registration.id)) &&
      !coverage.some(slot => slot.attendanceId === id))) {
    return review('Check the extra roster entry linked to this booking or registration.');
  }
  return {request, source, existing, coverage, bookingType};
}

const seatIds = ({sessionId, attendanceId, date, key}) => ({sessionId, attendanceId, date, key});

// Callers resolve the registration, family and player first. A null ID is a
// proposed addition. Never include contact details or full records in a preview.
export async function previewCampPlacement(db, input) {
  const plan = await planPlacement(db, input);
  if (plan.placed === false) return {ready:false, message:plan.message};
  return {ready:true, bookingId:plan.existing?.id ?? null, price:plan.request.price, coverage:plan.coverage.map(seatIds)};
}

// Read back the committed rows, not the values returned by the writer. The
// native adapter also supplies the exact projection used by Overview and
// session rosters, which can omit inactive players or excluded coverage.
export async function verifyCampPlacement(db, {event, registrationId, bookingId, forDraft=false}) {
  const conflict = () => review('Check the saved camp registration, player, family and booking links.');
  if (!event?.id || !event.reference || !campVersions.includes(event.version) || !email(event.contact) ||
      !normalize(event.child) || !registrationId || !bookingId) return conflict();
  const revision = db.projectionVersion?.();
  const registrations = await db.list('registrations', ['Reference','Source Gmail ID','Received at','Registration kind',
    'Parent email','Child','Family','Player','Booking','Status','Camp session keys','Confirmation Gmail ID']);
  const exact = registrations.filter(({fields}) => fields.Reference === event.reference ||
    fields['Source Gmail ID'] === event.id || fields.Booking?.includes(bookingId));
  const registration = exact[0], r = registration?.fields;
  if (exact.length !== 1 || registration.id !== registrationId || !sameLink(r.Booking, bookingId) ||
      !['Expected','Confirmed'].includes(r.Status) || !r['Camp session keys'] ||
      Math.floor(Date.parse(event.received)/1000) !== Math.floor(Date.parse(r['Received at'])/1000)) return conflict();
  if (forDraft && r['Confirmation Gmail ID']) return review('The registration already has a sent confirmation. Check Gmail Sent.');
  const families = (await db.list('families', ['Email','Secondary guardian email','Players','Bookings','Website Registrations'])).filter(({fields}) =>
    [fields.Email, fields['Secondary guardian email']].some(value => email(value) === email(event.contact)));
  if (families.length !== 1 || !sameLink(r.Family, families[0].id)) return conflict();
  const family = families[0];
  const players = (await db.list('players', ['Player','Family','Player status'])).filter(({fields}) =>
    normalize(fields.Player) === normalize(event.child) && fields.Family?.includes(family.id));
  if (players.length !== 1 || !sameLink(r.Player, players[0].id)) return conflict();
  const player = players[0];
  const plan = await planPlacement(db, {event, registration, family, player});
  if (plan.placed === false) return plan;
  if (plan.existing?.id !== bookingId || plan.coverage.some(seat => !seat.attendanceId)) {
    return review('Check the missing roster entries for this camp booking.');
  }
  // The family profile and Books navigate from the other side of these links.
  if (db.nativeCampPlacement && (!family.fields.Players?.includes(player.id) || !family.fields.Bookings?.includes(bookingId) ||
      !family.fields['Website Registrations']?.includes(registrationId) ||
      plan.coverage.some(seat => !plan.existing.fields.Attendance?.includes(seat.attendanceId)))) return conflict();
  if (db.readCampRoster || db.nativeCampPlacement) {
    const roster = await db.readCampRoster?.();
    if (roster?.source !== 'Coach Desk' || !Array.isArray(roster.sessions)) return review('Check the Coach Desk roster source.');
    for (const {sessionId, attendanceId, date, session} of plan.coverage) {
      const matches = roster.sessions.filter(s => s.id === sessionId);
      const current = matches[0];
      const seats = current?.players?.filter(p => p.playerId === player.id || p.attendanceId === attendanceId);
      if (matches.length !== 1 || current.date !== date || current.location !== session.fields.Venue ||
          current.time !== session.fields.Time || !open.has(current.status) ||
          seats?.length !== 1 || seats[0].playerId !== player.id || seats[0].attendanceId !== attendanceId ||
          seats[0].kind !== 'camp' || normalize(seats[0].name) !== normalize(event.child)) {
        return review('The player is missing or mismatched in the Coach Desk roster for ' + date + '.');
      }
    }
  }
  if (revision !== db.projectionVersion?.()) return review('The roster changed while verifying placement. Check it again.');
  return {placed:true, registrationId, bookingId, familyId:family.id, playerId:player.id, coverage:plan.coverage.map(seatIds)};
}

export async function placeCampRegistration(db, input) {
  const {event, registration, family, player, now = new Date(), confirmationId, weekly} = input;
  const plan = await planPlacement(db, input);
  if (plan.placed === false) return plan;
  const {request, source, existing, coverage, bookingType} = plan;

  // The mail coordinator serializes placement. Stable keys let it resume after
  // an uncertain API response without rewriting attendance already on the roster.
  const visit=campVisitFields(event);
  if(existing) await preserveCampVisit(db,existing,visit);
  const booking = existing || await db.save('bookings', {
    ...visit,
    ...(weekly?.termsVersion?{Notes:'Weekly catalog '+weekly.termsVersion+'. '+(request.pass?'Four consecutive dates':'Single date')+'. Agreed CAD '+request.price+'. '+request.venue+'.'}:{}),
    'Source booking ID': source, 'Booking reference': event.reference, Player: [player.id], Family: [family.id],
    'Booking type': bookingType, 'Booking status': 'Accepted', 'Charge review': 'Agreed', 'Charge CAD': request.price,
    ...((event.version === 'SS-CAMP-V2'||request.pass) ? {'Fixed-price package': true} : {}),
    ...(event.version === 'SS-CAMP-DROPIN-V1' ? {'Agreed per-visit CAD': request.price / (request.slots.filter(slot => slot.date !== winterCamps.getWeek(event.campWeek).freeDate).length || 1)} : {}),
    ...(event.version === revisedDropIn ? {'Agreed per-visit CAD': request.price / request.slots.length} : {}),
    'Start date': request.dates[0], 'Covered dates': request.dates.join(', '),
    'First session': [coverage[0].session.id], 'Accepted date': now.toISOString().slice(0, 10)
  }, {key: 'Source booking ID'});
  const missing = coverage.filter(slot => !slot.attendanceId);
  if (missing.length) await db.saveMany('attendance', missing.map(({sourceKey, session, date}) => ({
    'Source coverage key': sourceKey, 'Attendance entry': player.fields.Player + ' · ' + session.fields.Session,
    Player: [player.id], Session: [session.id], Booking: [booking.id], 'Website Registrations': [registration.id],
    'Coverage state': 'Active', 'Coverage approved': true, 'Session date': date, 'Attendance status': 'Not marked'
  })), {key: 'Source coverage key'});
  const sent = confirmationId || registration.fields['Confirmation Gmail ID'];
  await db.save('registrations', {
    Status: sent || registration.fields.Status === 'Confirmed' ? 'Confirmed' : 'Expected',
    Booking: [booking.id], Family: [family.id], Player: [player.id],
    'Confirmation Gmail ID': sent,
    'Processing notes': sent ? 'Owner confirmation recorded from Gmail. Payment is recorded separately.' :
      registration.fields.Status==='Expected' ? undefined : 'Player placed on the verified dated roster. Owner confirmation draft pending.',
    ...(weekly?{}:{'Camp session keys': request.slots.map(slot => slot.key).join('; ')})
  }, {id: registration.id});
  return {placed: true, registrationId:registration.id, bookingId:booking.id,
    message: sent ? 'Parent confirmation recorded and player placed on the camp roster.' : 'Player placed on the roster. Check Automation History for confirmation status.'};
}
