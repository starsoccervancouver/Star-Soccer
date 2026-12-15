import training from '../training.js';
import historicalPrograms from './weekly-programs.json' with {type:'json'};
import currentReview from '../program-catalog.json' with {type:'json'};
import winterCamps from '../winter-camps.js';
import campaign from '../campaign-source.js';
import {sessionTimes, vancouverInstant} from './airtable-roster.mjs';
import {assignmentConflict} from './schedule-conflicts.mjs';

const dayCamp = 'SS-DAY-CAMP-V1';
export const campVersions = [dayCamp, 'SS-CAMP-V2', 'SS-CAMP-DROPIN-V1'];
const sourcePrefix = 'gmail-camp:';
const sameLink = (value, id) => value?.length === 1 && value[0] === id;
const split = (value, separator) => (value || '').split(separator).map(item => item.trim()).filter(Boolean);
const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every(x => b.includes(x));
const review = reason => ({placed: false, message: reason});
const open = new Set(['Planned', 'Confirmed']);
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
  if (!/^\d{1,2}$/.test(event.age || '')) return;
  if (event.version === dayCamp) {
    const date = '2026-11-20';
    if (event.campId === 'pro-d-2026-11-20' && event.dates === date &&
        Number(event.age) >= 6 && Number(event.age) <= 13) {
      return {price: 60, dates: [date], slots: [{key: 'SS-20261120-KITS-PROD', date, time: '12 pm–3 pm'}]};
    }
    return;
  }
  const kind = event.version === 'SS-CAMP-V2' ? 'week' : 'dropin';
  const dates = split(event.dates, ',');
  try {
    const quote = winterCamps.quote({week: event.campWeek, kind, slot: event.campSlot, age: event.age, dates}, now);
    if (sameSet(dates, quote.dates) && sameSet(split(event.campKeys, ';'), quote.sessions.map(slot => slot.key))) {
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
export async function placeCampRegistration(db, {event, registration, family, player, now, confirmationId, weekly}) {
  if (!['Needs review', 'Processing'].includes(registration.fields.Status) || registration.fields.Booking?.length ||
      !player || !family || registration.fields['Source Gmail ID'] !== event.id) {
    return review('Check the family, player and existing registration before placing.');
  }
  const request = weekly || campRequest(event, new Date(event.received));
  if (!request) return review('Check the camp dates, time slots and age eligibility before placing.');

  const source = (weekly?'gmail-weekly:':sourcePrefix) + event.reference;
  const bookings = await db.list('bookings', ['Source booking ID', 'Booking reference','Player', 'Family', 'Booking status', 'Covered dates', 'Start date',...campVisitColumns]);
  const own = bookings.filter(row => row.fields['Source booking ID'] === source);
  const existing = own[0];
  if (bookings.some(row=>row.id!==existing?.id&&row.fields['Booking reference']===event.reference)||own.length > 1 || existing && (
    !sameLink(existing.fields.Player, player.id) || !sameLink(existing.fields.Family, family.id) ||
    existing.fields['Booking status'] !== 'Accepted' ||
    !sameSet(split(existing.fields['Covered dates'], ','), request.dates)
  ) || bookings.some(({id, fields}) => id !== existing?.id && fields.Player?.includes(player.id) &&
    !['Cancelled', 'Completed'].includes(fields['Booking status']) &&
    split(fields['Covered dates'] || fields['Start date'], /[,;\n]+/).some(date => request.dates.includes(date)))) {
    return review('Check a potentially overlapping camp booking before placing.');
  }

  const sessions = await db.list('sessions', ['Source session ID', 'Session', 'Date', 'Time', 'Venue', 'Coach', 'Session status', 'Weekly program', 'Capacity', 'Attendance', 'Expected headcount (owner reported)']);
  const attendance = await db.list('attendance', ['Source coverage key', 'Player', 'Session', 'Booking', 'Coverage state', 'Session date', 'Website Registrations']);
  const coverage = [];
  for (const slot of request.slots) {
    const matches = sessions.filter(row => row.fields['Source session ID'] === slot.key);
    const session = matches[0];
    const s = session?.fields;
    if (matches.length !== 1 || s.Date !== slot.date || s.Venue !== (weekly?request.venue:'Kitsilano Turf') ||
        !open.has(s['Session status']) || (weekly?s['Weekly program']?.length!==1:s['Weekly program']?.length) ||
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
    const key = source + ':' + slot.key;
    const previous = attendance.filter(row => row.fields['Source coverage key'] === key);
    const alreadyPlaced = previous.length === 1 && existing && sameLink(previous[0].fields.Booking, existing.id) &&
      sameLink(previous[0].fields.Session, session.id) && sameLink(previous[0].fields.Player, player.id) &&
      sameLink(previous[0].fields['Website Registrations'], registration.id) && previous[0].fields['Coverage state'] === 'Active';
    const active = rows.filter(row => row.fields['Coverage state'] === 'Active');
    const autoPlaced = active.filter(row => /^(gmail-camp:|gmail-weekly:)/.test(row.fields['Source coverage key']||'')).length;
    const reported = s['Expected headcount (owner reported)'] ?? 0;
    if (previous.length && !alreadyPlaced || active.some(row => row.fields.Player.includes(player.id) && row !== previous[0]) ||
        !Number.isInteger(reported) || reported < 0 ||
        !alreadyPlaced && (startsAt <= now.getTime() || Math.max(active.length, reported + autoPlaced) >= s.Capacity)) {
      return review('Check camp capacity or an existing seat before placing.');
    }
    if (!alreadyPlaced) coverage.push({key, session, date: slot.date});
  }

  // The mail coordinator serializes placement. Stable keys let it resume after
  // an uncertain API response without rewriting attendance already on the roster.
  const visit=campVisitFields(event);
  if(existing) await preserveCampVisit(db,existing,visit);
  const booking = existing || await db.save('bookings', {
    ...visit,
    ...(weekly?.termsVersion?{Notes:'Weekly catalog '+weekly.termsVersion+'. '+(request.pass?'Four consecutive dates':'Single date')+'. Agreed CAD '+request.price+'. '+request.venue+'.'}:{}),
    'Source booking ID': source, 'Booking reference': event.reference, Player: [player.id], Family: [family.id],
    'Booking type': event.version==='SS-CAMP-V2'?'Camp package':request.pass?'Four consecutive sessions':'Drop-in', 'Booking status': 'Accepted', 'Charge review': 'Agreed', 'Charge CAD': request.price,
    ...((event.version === 'SS-CAMP-V2'||request.pass) ? {'Fixed-price package': true} : {}),
    ...(event.version === 'SS-CAMP-DROPIN-V1' ? {'Agreed per-visit CAD': request.price / (request.slots.filter(slot => slot.date !== winterCamps.getWeek(event.campWeek).freeDate).length || 1)} : {}),
    'Start date': request.dates[0], 'Covered dates': request.dates.join(', '),
    'First session': [coverage[0].session.id], 'Accepted date': now.toISOString().slice(0, 10)
  }, {key: 'Source booking ID'});
  if (coverage.length) await db.saveMany('attendance', coverage.map(({key, session, date}) => ({
    'Source coverage key': key, 'Attendance entry': player.fields.Player + ' · ' + session.fields.Session,
    Player: [player.id], Session: [session.id], Booking: [booking.id], 'Website Registrations': [registration.id],
    'Coverage state': 'Active', 'Coverage approved': true, 'Session date': date, 'Attendance status': 'Not marked'
  })), {key: 'Source coverage key'});
  await db.save('registrations', {
    Status: confirmationId ? 'Confirmed' : 'Expected', Booking: [booking.id], Family: [family.id], Player: [player.id],
    'Confirmation Gmail ID': confirmationId,
    'Processing notes': confirmationId ? 'Owner confirmation recorded from Gmail. Payment is recorded separately.' : 'Player placed on the verified dated roster. Owner confirmation draft pending.',
    ...(weekly?{}:{'Camp session keys': request.slots.map(slot => slot.key).join('; ')})
  }, {id: registration.id});
  return {placed: true, message: confirmationId ? 'Parent confirmation recorded and player placed on the camp roster.' : 'Player placed on the roster. Check Automation History for confirmation status.'};
}
