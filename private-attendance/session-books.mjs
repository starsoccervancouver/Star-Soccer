import {billingTerms,bookingAmounts,bookingTermsFields} from './booking-display.mjs';
import coachGroups from './web/workspace-groups.js';
import {sessionRateCutover} from './session-rate.mjs';

// A booking owns the charge and its verified payment allocations. A roster place
// alone does not establish a price, and a shared charge belongs in the books once.
export const booksAttendanceFields = ['Session', 'Session date', 'Player', 'Booking', 'Enrollment', 'Coverage state', 'Attendance status', 'Covered session key', 'Attended billing session', 'Preparation registration kind', 'Billing review', 'Coverage approved', 'Pass visit assignment'];
const fields = {
  sessions: ['Session', 'Source session ID', 'Weekly program', 'Date', 'Time', 'Venue', 'Session status', 'Attendance'],
  attendance: booksAttendanceFields,
  players: ['Player', 'Family', 'Attendance', 'Bookings'],
  bookings: ['Source booking ID', 'Player', 'Family', 'Attendance', 'First session', 'Start date', 'Covered dates', 'Booking status', 'Booking type',
    'Charge review', 'Charge CAD', 'Billing basis', 'Attendance-adjusted charge CAD', 'Payments', 'Payment Allocations', 'Verified applied CAD', 'Balance CAD', 'Due now CAD', 'Upcoming booked CAD', 'Unresolved price count', ...bookingTermsFields],
  families: ['Family', 'Players', 'Bookings', 'Guardian name', 'Email', 'Phone', 'Payments', 'Unverified payment claims CAD', 'Verified family receipts CAD', 'Verified applied CAD'],
  payments: ['Family','Family reference','Players associated (not allocation)','Payment Allocations','Payment date','Method','Verification','Direction','Amount CAD','Training portion CAD','Thank-you gift CAD','Credit owner'],
  allocations: ['Payment','Booking','Review status','Amount CAD','Applied CAD']
};

const links = value => Array.isArray(value) ? value : [];
const single = value => links(value).length === 1 ? value[0] : null;
const emptyAmounts = {amountCharged: null, amountPaid: null, amountOutstanding: null, amountDue: null, amountUpcoming: null};
const recognizedSession = new Set(['Planned', 'Confirmed', 'Completed']);
const recognizedBooking = new Set(['Accepted', 'Completed']);
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const validDate = value => typeof value === 'string' && dayPattern.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const fieldIndex = rows => new Map(rows.map(({id, fields}) => [id, fields]));

function coveredDates(booking) {
  const input = String(booking['Covered dates'] || booking['Start date'] || '').trim();
  // Imported camp bookings can append a slot description after the date list.
  const [dateList, slot, extra] = input.split('|');
  if (extra !== undefined || slot !== undefined && (!/\b\d{1,2}:\d{2}\s*(?:am|pm)?\s*[-–—]\s*\d{1,2}:\d{2}\s*(?:am|pm)\b/i.test(slot) || /\d{4}-\d{2}-\d{2}/.test(slot))) return [];
  const dates = dateList.trim().split(/[\s,;]+/).filter(Boolean);
  return dates.length && dates.every(validDate) ? [...new Set(dates)].sort() : [];
}

function household(familyId, family) {
  return {familyId: family ? familyId : null, familyName: family?.Family?.trim() || null, contact: contactOf(family)};
}

function contactOf(family) {
  if (!family) return null;
  const guardian = family['Guardian name'] || null, email = family.Email || null, phone = family.Phone || null;
  return guardian || email || phone ? {guardian, email, phone} : null;
}

function familyForBooking(bookingId, booking, playerId, player, families) {
  const playerFamilies = links(player?.Family), bookingFamilies = links(booking.Family);
  const family = families.get(single(playerFamilies));
  const consistent = playerFamilies.length <= 1 && bookingFamilies.length <= 1 &&
    (!playerFamilies.length || links(family?.Players).includes(playerId)) &&
    (!bookingFamilies.length || bookingFamilies[0] === single(playerFamilies) && links(family?.Bookings).includes(bookingId));
  return {consistent, family: consistent ? family : null};
}

function isPackage(booking) {
  return booking['Billing basis'] === 'Pass or package' || booking['Fixed-price package'] === true || booking['Booking type'] === 'Four consecutive sessions';
}

function cents(amount) {
  return Number.isFinite(amount) && amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)) &&
    Math.abs(Math.round(amount * 100) - amount * 100) < 0.000001 ? Math.round(amount * 100) : null;
}

export const playerPaymentReference=id=>'player:'+id;

// A family can carry an unapplied receipt and a claim for the same transfer.
// Surface both signals together; only verified training money has an amount.
function receiptReviews(tables, families, bookings, players) {
  const verifiedAllocations = new Map();
  const familyNames = new Map(), searchNames = new Map();
  const history = [], invalidFamilies=new Set(), invalidPlayers=new Set();
  const unresolvedLinks=new Set();
  const applied = new Map(), reviews = new Map(), familyIssues = new Set(), playerIssues = new Set();
  for (const {id,fields:a} of tables.allocations) {
    const pid = single(a.Payment);
    if (!pid || a['Review status'] !== 'Verified allocation') {
      for(const paymentId of links(a.Payment))unresolvedLinks.add(paymentId);
      continue;
    }
    const entries = applied.get(pid) || [];
    const booking=bookings.get(single(a.Booking));
    entries.push({id,fields:a,family:single(booking?.Family),player:single(booking?.Player), amount:cents(a['Applied CAD'])});
    applied.set(pid,entries);
  }
  function item(fid,pid) {
    const key = fid || pid;
    if (!reviews.has(key)) reviews.set(key,{fid,pid:fid?null:pid,evidence:new Set(),unapplied:0,claims:false,check:false});
    if(pid)reviews.get(key).evidence.add(pid);
    if (fid) familyIssues.add(fid);
    return reviews.get(key);
  }
  for (const {id,fields:p,createdTime} of tables.payments) {
    if (p.Verification !== 'Verified' || p.Direction !== 'Incoming') continue;
    const fid = single(p.Family), linked = links(families.get(fid)?.Payments).includes(id) ? fid : null;
    const gross = cents(p['Amount CAD']), gift = cents(p['Thank-you gift CAD'] ?? 0);
    const training = p['Training portion CAD'] == null && gross !== null && gift !== null ? gross - gift : cents(p['Training portion CAD']);
    const entries = applied.get(id) || [];
    const player=single(p['Players associated (not allocation)']);
    const assigned=entries.reduce((sum,a)=>sum+a.amount,0);
    const owner=players.get(player),reverse=links(p['Payment Allocations']);
    const traceableCredit=owner&&!links(owner.Family).length&&!unresolvedLinks.has(id)&&gross>0&&gift!==null&&training+gift<=gross&&
      assigned<training&&new Set(reverse).size===reverse.length&&reverse.length===entries.length&&
      entries.every(a=>reverse.includes(a.id)&&!a.family&&cents(a.fields['Amount CAD'])===a.amount);
    const playerReceipt=!links(p.Family).length && player && p['Family reference']===playerPaymentReference(player) &&
      entries.every(a=>a.player===player && a.amount>0) && (entries.length&&assigned===training||traceableCredit);
    const shared=linked&&p.campSplit?.length===2&&p.campSplit[0].fid===linked&&entries.length===2&&
      assigned===training&&training===gross&&!unresolvedLinks.has(id)&&reverse.length===2&&
      entries.every(a=>a.amount>0&&reverse.includes(a.id)&&p.campSplit.some(part=>part.aid===a.id&&part.fid===a.family&&
        part.bid===single(a.fields.Booking)&&part.amount===a.amount&&part.pid===a.player));
    if ((!linked && !playerReceipt) || !['E-transfer','Cash'].includes(p.Method) || training === null || training < 0 ||
      gross !== null && training > gross || entries.some(a => (!playerReceipt && !shared && a.family !== linked) || a.amount === null)) {
      item(linked,id).check = true;
      if(!links(p.Family).length && player){playerIssues.add(player);invalidPlayers.add(player);}
      // A one-sided receipt link can affect collection without identifying a parent for display.
      if (fid && families.has(fid)) {familyIssues.add(fid);invalidFamilies.add(fid);}
      continue;
    }
    const remainder = training - assigned;
    const creditPlayer=single(p['Credit owner']);
    const ownedCredit=linked&&creditPlayer&&single(players.get(creditPlayer)?.Family)===linked&&
      links(families.get(linked)?.Players).includes(creditPlayer)&&!unresolvedLinks.has(id)&&
      new Set(reverse).size===reverse.length&&reverse.length===entries.length&&
      entries.every(a=>reverse.includes(a.id)&&a.family===linked&&cents(a.fields['Amount CAD'])===a.amount);

    if (gross !== null && training > 0 && remainder >= 0) {
      const perBooking=new Map();
      for(const entry of entries){
        if(!entry.amount)continue;
        const bookingId=single(entry.fields.Booking);
        const key=playerReceipt&&links(bookings.get(bookingId)?.Family).length?null:bookingId;
        perBooking.set(key,(perBooking.get(key)||0)+entry.amount);
      }
      // The receipt can outlive the booking and its review row in the Books register.
      const family=families.get(linked);
      let accountName=owner?.Player?.trim();
      if (linked) {
        if (!familyNames.has(linked)) {
          const children=links(family.Players).map(pid=>players.get(pid)).filter(child=>single(child?.Family)===linked)
            .map(child=>child.Player?.trim()).filter(Boolean);
          const guardian=family['Guardian name']?.trim(),label=family.Family?.trim()||guardian||children.join(' & ');
          familyNames.set(linked,{label,names:[...new Set([label,guardian,...children].filter(Boolean))]});
        }
        const current=familyNames.get(linked);
        accountName=current.label;
        const names=new Set(current.names);
        // A former player is searchable on the particular receipt that paid their booking.
        for (const entry of entries) {
          const bookingId=single(entry.fields.Booking),child=players.get(entry.player);
          if (entry.amount>0 && reverse.includes(entry.id) && links(family.Bookings).includes(bookingId) &&
              links(bookings.get(bookingId)?.['Payment Allocations']).includes(entry.id) && links(child?.Bookings).includes(bookingId) && child.Player?.trim()) {
            names.add(child.Player.trim());
          }
        }
        searchNames.set(id,[...names]);
      }
      const recordedAt=Date.parse(createdTime);
      history.push({id,familyId:linked, playerId:linked?null:player,...(accountName?{accountName}:{}),date:validDate(p['Payment date'])?p['Payment date']:null,
        ...(Number.isFinite(recordedAt)?{recordedAt}:{}),method:p.Method, amount:training/100, unapplied:remainder/100,...(ownedCredit?{creditPlayerId:creditPlayer}:{}),
        ...(shared?{sharedCamp:true}:{}),
        allocations:[...perBooking].map(([bookingId,amount])=>({bookingId,amount:amount/100,
          ...(shared&&single(bookings.get(bookingId)?.Family)!==linked?{otherHousehold:true}:{})}))});
    }
    if(remainder>=0 && gross!==null && (linked||playerReceipt)){
      for(const a of entries)verifiedAllocations.set(a.id,a.fields);
    }
    if (remainder < 0) {item(linked,id).check = true;invalidFamilies.add(linked);}
    if (remainder > 0&&!ownedCredit){
      const review=item(linked,id);review.unapplied+=remainder;
      if(playerReceipt){review.creditPlayer=player;playerIssues.add(player);}
    }
  }
  for (const [fid,f] of families) {
    if (Number.isFinite(f['Unverified payment claims CAD']) && f['Unverified payment claims CAD'] !== 0) item(fid,null).claims = true;
  }
  const rows = Array.from(reviews.values(), ({fid,pid,unapplied,claims,check,evidence,creditPlayer}) => {
    const reasons = [];
    if (unapplied) reasons.push('Match the unapplied training payment to a booking.');
    if (claims && !unapplied) reasons.push('Review the family payment flag and match the recorded transfers.');
    if (check) reasons.push('Check the receipt amount, method and allocation links.');
    return {scope:'family', reviewEvidence:[...evidence].sort().concat(families.get(fid)?.['Unverified payment claims CAD']??0), status:'review', ...emptyAmounts, reviewBalance:null, amountUnapplied:unapplied?unapplied/100:null,
      reviewReason:reasons.join(' '), ...household(fid,families.get(fid)), paymentId:pid, bookingId:null, attendanceId:null,
      playerId:creditPlayer||null, playerName:players.get(creditPlayer)?.Player||null, sessionId:null, sessionLabel:null, date:null, time:null, location:null,
      sessionGroupKey:'payment-review',sessionGroupLabel:'Family payment reviews'};
  });
  history.sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  return {rows, history, searchNames, verifiedAllocations, familyIssues, invalidFamilies, playerIssues, invalidPlayers, paymentFamilies:new Map(tables.payments.map(p=>[p.id,single(p.fields.Family)]))};
}

function reconciledAmounts(booking, familyId, family, upcoming, receipts, advance) {
  if (booking['Charge review'] !== 'Agreed' || booking['Unresolved price count'] !== 0) return {issue:'Confirm the agreed price.'};
  const rawBalance = booking['Balance CAD'];
  if(advance?.status && Number.isFinite(rawBalance) && rawBalance<=0 && advance.dueToday===0){
    const charged=cents(booking['Attendance-adjusted charge CAD']), paid=cents(booking['Verified applied CAD']);
    const ids=links(booking['Payment Allocations']);
    const verified=ids.map(id=>receipts.verifiedAllocations.get(id));
    if(!ids.length || new Set(ids).size!==ids.length ||
       !verified.every(a=>single(a?.Booking)===advance.bookingId && cents(a['Applied CAD'])>0) ||
       verified.reduce((sum,a)=>sum+cents(a['Applied CAD']),0)!==paid ||
       charged===null || charged-paid!==Math.round(rawBalance*100) || receipts.familyIssues.has(familyId) || receipts.playerIssues.has(single(booking.Player)))
      return {issue:'Check the advance payment and its booking allocation.'};
    if(advance.credit>0)return {issue:'Review the '+new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'}).format(advance.credit)+' credit above the agreed fee.'};
    if(advance.terms)return {amounts:{amountCharged:charged/100,amountPaid:paid/100,amountOutstanding:0,amountDue:0,amountUpcoming:0}};
    return {amounts:{amountCharged:advance.fee,amountPaid:paid/100,amountOutstanding:advance.remaining,amountDue:0,amountUpcoming:advance.remaining}};
  }
  if (Number.isFinite(rawBalance) && rawBalance < 0 &&
      Math.abs(Math.round(rawBalance*100)-rawBalance*100)<0.000001) {
    const charged = cents(booking['Attendance-adjusted charge CAD']);
    const paid = cents(booking['Verified applied CAD']);
    if (charged !== null && paid !== null && charged - paid === Math.round(rawBalance*100)) {
      return {issue:'Review the ' + new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'}).format(-rawBalance) +
        ' credit from recorded payments.'};
    }
  }
  const [charged, balance, due] = ['Attendance-adjusted charge CAD', 'Balance CAD', 'Due now CAD'].map(key => cents(booking[key]));
  const paid = cents(booking['Verified applied CAD'] ?? (links(booking['Payment Allocations']).length === 0 ? 0 : null));
  const futureBooked = cents(booking['Upcoming booked CAD']);
  if ([charged, paid, balance, due].includes(null) || charged - paid !== balance || due > balance ||
    balance > due && (futureBooked === null ? !upcoming : balance - due > futureBooked)) {
    return {issue:'Check the booking charge, applied payments and due date.'};
  }
  if (balance > due && (advance?.terms || upcoming && !advance && billingTerms(booking) !== 'booked')) {
    return {issue:'Verify the terms before counting a future charge.'};
  }
  // A family-level unapplied receipt or claim cannot be assigned to this booking.
  if (balance > 0 && !family && receipts.playerIssues.has(single(booking.Player))) {
    return {issue:'Reconcile the player’s receipt before collection.'};
  }
  if (balance > 0 && family) {
    const claims = family['Unverified payment claims CAD'], received = family['Verified family receipts CAD'], applied = family['Verified applied CAD'];
    const payments = links(family.Payments), noReceipts = !payments.length;
    const gross = cents(received ?? (noReceipts ? 0 : null)), claimsTotal = cents(claims ?? (noReceipts ? 0 : null));
    if (receipts.familyIssues.has(familyId) || payments.some(pid=>receipts.paymentFamilies.get(pid)!==familyId) || claimsTotal !== 0 && receipts.allocationFamily!==familyId ||
      noReceipts && (gross === null || gross !== cents(applied ?? 0))) {
      return {issue:'Reconcile the family’s receipts and payment claims before collection.'};
    }
  }
  if (upcoming && advance && !advance.terms && !charged && !paid && futureBooked > 0) {
    if (futureBooked !== cents(advance.fee)) return {issue:'Verify the booked fee and future amount.'};
    return {amounts:{amountCharged:advance.fee,amountPaid:0,amountOutstanding:advance.fee,amountDue:0,amountUpcoming:advance.fee}};
  }
  return {amounts:{amountCharged: charged / 100, amountPaid: paid / 100, amountOutstanding: balance / 100,
    amountDue: due / 100, amountUpcoming: (balance - due) / 100}};
}

function review(row, booking, reason) {
  row.reviewReason = reason;
  const recorded = recognizedBooking.has(booking?.['Booking status']) ? cents(booking['Balance CAD']) : null;
  row.reviewBalance = recorded > 0 ? recorded / 100 : null;
  return row;
}

const wholeBookings = {sessionGroupKey:'whole-bookings', sessionGroupLabel:'Whole bookings'};
function sessionGroups(sessions) {
  const items = [...sessions].map(([id,s]) => ({id, label:s.Session, date:s.Date, time:s.Time, location:s.Venue,
    programId:single(s['Weekly program']), proD:/-PROD$/i.test(s['Source session ID'] || ''), status:s['Session status']}));
  const result = new Map();
  for (const group of coachGroups.familyGroups(items)) {
    for (const s of group.sessions) {
      const key = group.key || JSON.stringify(['pro-d',s.date,s.location?.trim().toLowerCase()]);
      result.set(s.id,{sessionGroupKey:key,sessionGroupLabel:group.label});
    }
  }
  return result;
}

function bookingLink(source,id){
  if(!/^rec[A-Za-z0-9]{14}$/.test(id))return;
  if(source.native)return 'https://starsoccer.ca/coachdesk#view=books&balance=booking-'+id;
  if(/^app[A-Za-z0-9]{14}$/.test(source.baseId)&&/^tbl[A-Za-z0-9]{14}$/.test(source.bookings))
    return 'https://airtable.com/'+source.baseId+'/'+source.bookings+'/'+id;
}

export function buildSessionBooks(tables, today, source = {}) {
  if (!validDate(today)) throw Error('SESSION_BOOKS_DATE_REQUIRED');
  const sessions = fieldIndex(tables.sessions), players = fieldIndex(tables.players), bookings = fieldIndex(tables.bookings);
  const families = fieldIndex(tables.families), attendance = fieldIndex(tables.attendance);
  const receipts = receiptReviews(tables,families,bookings,players);
  const selectedReceipt=source.receiptId&&receipts.history.find(r=>r.id===source.receiptId);
  const creditOwner=players.get(source.playerId);
  const allocateForPlayer=source.playerId&&selectedReceipt?.playerId===source.playerId&&!receipts.invalidPlayers.has(source.playerId)&&
    (!source.returnCents||creditOwner&&!links(creditOwner.Family).length)&&(selectedReceipt.unapplied>0||source.fromBookingId);
  if(allocateForPlayer)receipts.playerIssues.delete(source.playerId);
  // A verified receipt can be matched to a booking while collection of new money remains on hold.
  if(source.familyId&&selectedReceipt?.familyId===source.familyId&&!receipts.invalidFamilies.has(source.familyId)&&(selectedReceipt.unapplied>0||source.fromBookingId)){
    receipts.allocationFamily=source.familyId;receipts.familyIssues.delete(source.familyId);
  }
  const rows = [...receipts.rows], byBooking = new Map(), bySeat = new Map(), groups = sessionGroups(sessions);
  for (const [attendanceId, a] of attendance) {
    const sessionId = single(a.Session), playerId = single(a.Player), bookingId = single(a.Booking);
    const session = sessions.get(sessionId), player = players.get(playerId), booking = bookings.get(bookingId);
    if (!session || session['Session status'] === 'Cancelled' || a['Coverage state'] === 'Void' || booking?.['Booking status'] === 'Cancelled') continue;
    const familyId = single(player?.Family), family = families.get(familyId);
    const linkedFamily = links(family?.Players).includes(playerId) ? family : null;
    // An approved pass can cover a dated session even when the attendance row has no copied date.
    const approvedPassDate = a['Session date'] == null && !links(a.Booking).length && single(a.Enrollment) &&
      a['Billing review'] === 'Approved coverage' && a['Covered session key'] === sessionId;
    const valid = recognizedSession.has(session['Session status']) && validDate(session.Date) && (session.Date === a['Session date'] || approvedPassDate) &&
      a['Coverage state'] === 'Active' && links(session.Attendance).includes(attendanceId) && !!player && links(player.Attendance).includes(attendanceId);
    const seat = {attendanceId, sessionId, playerId, bookingId, session, player, a, family: linkedFamily, valid};
    const key = [playerId, sessionId].join('/');
    const seats = bySeat.get(key) || [];
    seats.push(seat);
    bySeat.set(key, seats);
    if (bookingId) {
      const members = byBooking.get(bookingId) || [];
      members.push(seat);
      byBooking.set(bookingId, members);
    }
  }

  function sessionRow(seat) {
    const {attendanceId, playerId, player, sessionId, session, a, bookingId, valid, family} = seat;
    const booking=bookings.get(bookingId);
    const unlinkedCoachBooking=String(booking?.['Source booking ID']||'').startsWith('coach:')&&!links(booking?.Family).length;
    const weeklySession = /^rec[A-Za-z0-9]{14}$/.test(single(session['Weekly program']) || '') &&
      !/-PROD$/i.test(session['Source session ID'] || '') && !links(a['Preparation registration kind']).some(kind=>/CAMP/.test(kind));
    return {scope:'session', ...(weeklySession?{weeklySession:true}:{}), attendanceId, playerId, playerName: player?.Player || null, sessionId, sessionLabel:session.Session || null,
      date: session.Date || null, time: session.Time || null, location: session.Venue || null,
      attendanceStatus: a['Attendance status'] || 'Not marked', bookingId, bookingType: bookings.get(bookingId)?.['Booking type'] || null,
      status: 'review', ...emptyAmounts, reviewReason:null, reviewBalance:null,
      ...(groups.get(sessionId) || wholeBookings), ...household(unlinkedCoachBooking?null:single(player?.Family), unlinkedCoachBooking?null:valid ? family : null)};
  }

  const processed = new Set(), dropInsWithPassConflict = new Set();
  function verifiedBookingPassMove(seat,passId) {
    const a=seat.a;
    return /^rec[A-Za-z0-9]{14}$/.test(passId) && a['Pass visit assignment']==='use:'+passId &&
      a['Coverage approved']===true && a['Billing review']==='Approved coverage' && a['Covered session key']===seat.sessionId &&
      single(a.Booking)===passId;
  }
  function absorbEmptyDropIn({player,playerId,session,sessionId}) {
    // A pass displaces the provisional attendance-priced drop-in. Keep any
    // payment, credit, duplicate, or unknown balance in the review list.
    const candidates=links(player.Bookings).filter(id=>{
      const b=bookings.get(id);
      return b && recognizedBooking.has(b['Booking status']) && b['Booking type']==='Drop-in' &&
        b['Billing basis']==='Attendance' && single(b['First session'])===sessionId;
    });
    const id=single(candidates),b=bookings.get(id);
    if(b && single(b.Player)===playerId && familyForBooking(id,b,playerId,player,families).consistent &&
       b['Start date']===session.Date && single(coveredDates(b))===session.Date && !links(b.Attendance).length &&
       !links(b.Payments).length && !links(b['Payment Allocations']).length &&
       ['Attendance-adjusted charge CAD','Balance CAD','Due now CAD','Upcoming booked CAD','Verified applied CAD','Unresolved price count']
         .every(field=>b[field]===0)){
      processed.add(id);
      return true;
    }
    for(const candidate of candidates)dropInsWithPassConflict.add(candidate);
    return false;
  }
  for (const seats of bySeat.values()) {
    for (const seat of seats) {
      const {a, bookingId, playerId, sessionId, session, player, family} = seat;
      const row = sessionRow(seat), booking = bookings.get(bookingId);
      if (!booking) {
        if (seats.length === 1 && seat.valid && !links(a.Booking).length) {
          if (a['Covered session key'] === sessionId) {
            row.status = 'package';
            if(single(a.Enrollment) && a['Billing review']==='Approved coverage' && absorbEmptyDropIn(seat))row.amountDue=0;
          }
          else if (session.Date > today) row.status = 'upcoming';
          else if (a['Attendance status'] === 'Absent') row.status = 'no-charge';
        }
        if (row.status === 'review') review(row, null, 'Check the attendance and its booking link.');
        rows.push(row);
        continue;
      }
      if (processed.has(bookingId)) continue;
      processed.add(bookingId);
      const members = byBooking.get(bookingId), reverse = links(booking.Attendance);
      const dates = coveredDates(booking), starts = booking['Start date'], first = links(booking['First session']);
      const basis = booking['Billing basis'];
      const packageBooking = isPackage(booking);
      const ambiguousPlayer = !single(booking.Player) || members.some(m => m.playerId !== single(booking.Player));
      const multiple = dates.length > 1 || new Set(members.map(m => m.sessionId)).size > 1 || packageBooking || ambiguousPlayer;
      if (multiple) {
        Object.assign(row, {scope: 'booking', attendanceId: null, sessionId: null, date: validDate(starts) ? starts : null,
          coveredDates: dates, time: null, location: null, attendanceStatus: null, sessionLabel: packageBooking ? 'Pass or package' : 'Shared booking'});
        const group = groups.get(sessionId);
        if (!group || members.some(m => groups.get(m.sessionId)?.sessionGroupKey !== group.sessionGroupKey)) Object.assign(row,wholeBookings);
        if (ambiguousPlayer) Object.assign(row, {playerId: null, playerName: null}, household(null,null));
      }
      const memberIds = new Set(members.map(m => m.attendanceId));
      const allLinked = reverse.length > 0 && reverse.every(id => {
        const record = attendance.get(id);
        return record && single(record.Booking) === bookingId && (record['Coverage state'] === 'Void' ||
          sessions.get(single(record.Session))?.['Session status'] === 'Cancelled' || memberIds.has(id));
      });
      const historicalVisits=basis==='Historical' && !packageBooking && multiple && dates.length>1;
      const historicalMatches=historicalVisits && dates.every(day=>members.filter(m=>m.session.Date===day && m.a['Attendance status']==='Present').length===1) &&
        members.every(m=>dates.includes(m.session.Date)?m.a['Attendance status']==='Present':m.a['Attendance status']==='Absent');
      const moved=packageBooking&&booking['Booking type']==='Four consecutive sessions' ? members.filter(m=>verifiedBookingPassMove(m,bookingId)) : [];
      const validMembers = members.every(m => m.valid && m.playerId === playerId && reverse.includes(m.attendanceId) && (dates.includes(m.session.Date) || moved.includes(m) || historicalVisits && m.a['Attendance status']==='Absent') &&
        bySeat.get([m.playerId, m.sessionId].join('/')).length === 1);
      const familyAgrees = familyForBooking(bookingId, booking, playerId, player, families).consistent;
      const firstMatches = first.length === 0 || first.length === 1 && sessions.get(first[0])?.Date === starts && (multiple || first[0] === sessionId);
      const verified = recognizedBooking.has(booking['Booking status']) && ['Historical', 'Attendance', 'Pass or package'].includes(basis) &&
        validDate(starts) && dates[0] === starts && firstMatches && single(booking.Player) === playerId && links(player?.Bookings).includes(bookingId) &&
        allLinked && validMembers && familyAgrees;
      if (!verified) {
        if (!familyAgrees || ambiguousPlayer) Object.assign(row, household(null,null));
        rows.push(review(row, booking, 'Verify the booking, player and dated roster links.'));
        continue;
      }
      if(source.outcomes){
        row.absenceOptions=members.filter(m=>m.session.Date<=today && m.a['Attendance status']!=='Absent').map(m=>({id:m.attendanceId,date:m.session.Date,time:m.session.Time}));
        row.canCancel=starts>today && booking['Booking status']==='Accepted' && !links(booking['Payment Allocations']).length && !(booking['Verified applied CAD']||0);
      }
      const upcoming = starts > today;
      if (members.some(m => m.session.Date >= sessionRateCutover && m.a['Billing review'] === 'Needs reconciliation')) {
        rows.push(review(row,booking,'Review the session rate and booking before collecting.'));
        continue;
      }
      const advance=bookingAmounts(booking,today).upcoming;
      const {amounts, issue} = reconciledAmounts(booking, single(player?.Family), family, upcoming, receipts, advance && {...advance,bookingId});
      if (amounts) {
        const attended = a['Attendance status'] === 'Present';
        if(historicalMatches && amounts.amountDue>0) Object.assign(row,amounts,{status:'due',attendanceBilled:true,sessionLabel:'Attended sessions'});
        else if(historicalVisits && members.some(m=>dates.includes(m.session.Date)&&m.a['Attendance status']==='Absent')) review(row,booking,'Review the historical charge after an absence.');
        else if (multiple && (packageBooking || basis !== 'Attendance')) Object.assign(row, amounts, {status: 'package'});
        else if (multiple && basis === 'Attendance' && amounts.amountDue > 0 &&
          members.some(m => m.a['Attendance status'] === 'Present' && m.a['Attended billing session'] === m.sessionId))
          Object.assign(row,amounts,{status:'due',attendanceBilled:true,sessionLabel:'Attended sessions'});
        else if (multiple && basis === 'Attendance' && amounts.amountDue === 0)
          Object.assign(row,amounts,{status:amounts.amountUpcoming>0?'upcoming':amounts.amountPaid>0?'paid':'no-charge',attendanceBilled:true,sessionLabel:'Attended sessions'});
        else if (advance?.terms && a['Attendance status'] === 'Absent' && amounts.amountCharged === 0)
          Object.assign(row, amounts, {status: amounts.amountPaid > 0 ? 'paid' : 'no-charge'});
        else if ((upcoming || amounts.amountUpcoming > 0 || advance?.terms && ['Not marked','Unmarked'].includes(row.attendanceStatus) && amounts.amountCharged===0) && amounts.amountDue === 0) Object.assign(row, amounts, {status: 'upcoming'});
        else if (amounts.amountDue > 0) {
          if (attended && (basis === 'Historical' || a['Attended billing session'] === sessionId)) Object.assign(row, amounts, {status: 'due'});
        } else if (amounts.amountPaid > 0) Object.assign(row, amounts, {status: 'paid'});
        else if (basis !== 'Attendance' || a['Attendance status'] === 'Absent' || a['Attended billing session'] === sessionId ||
          booking['Charge CAD'] === 0 || (session.Date.endsWith('-12-25') && links(a['Preparation registration kind']).includes('SS-CAMP-DROPIN-V1'))) {
          Object.assign(row, amounts, {status: 'no-charge'});
        }
      }
      if(row.status==='package'&&moved.length){
        row.appliedPassVisits=moved.map(m=>({date:m.session.Date,session:m.session.Session}));
        for(const member of moved)absorbEmptyDropIn(member);
      }
      if(advance?.status && amounts && row.status!=='review')row.prepayment=advance;
      if(advance?.terms && row.status==='upcoming'){
        row.billingTerms=advance.terms;
        if(advance.terms==='attendance' && Number.isFinite(advance.fee))row.conditionalRate=advance.fee;
      }
      const available=advance?.terms?advance.advanceAvailable:advance?.remaining;
      if(basis==='Attendance' && row.status==='upcoming' && a['Attendance status']!=='Absent' && row.amountOutstanding===0 &&
        cents(available)>0 && !receipts.familyIssues.has(row.familyId) && !receipts.playerIssues.has(row.playerId))
        row.advanceAvailable=available;
      if (row.status === 'review') review(row, booking, issue || 'Confirm the player’s attendance before collecting this charge.');
      if(row.status==='due'){
        const url=bookingLink(source,bookingId);
        if(url)row.bookingUrl=url;
      }
      rows.push(row);
    }
  }
  // Books also includes approved bookings that have not been placed on a roster.
  // An owner-confirmed carryover can be collectible even when the earlier camp date is unknown.
  for (const [bookingId, booking] of bookings) {
    if (processed.has(bookingId) || !recognizedBooking.has(booking['Booking status'])) continue;
    const linked = links(booking.Attendance);
    const voided = linked.length && linked.every(id => {
      const a = attendance.get(id);
      return a && (a['Coverage state'] === 'Void' || sessions.get(single(a.Session))?.['Session status'] === 'Cancelled');
    });
    const first = links(booking['First session']), firstSession = sessions.get(single(first));
    const cancelled = firstSession?.['Session status'] === 'Cancelled';
    if ((voided || cancelled) && !(cents(booking['Balance CAD']) > 0)) continue;
    const dates = coveredDates(booking), date = booking['Start date'], playerId = single(booking.Player), player = players.get(playerId);
    const {consistent, family} = familyForBooking(bookingId, booking, playerId, player, families);
    const identity = !!player && links(player.Bookings).includes(bookingId) && consistent;
    const row = {scope: 'booking', attendanceId: null, playerId, playerName: player?.Player || null, sessionId: null,
      sessionLabel: firstSession?.Session || 'Unplaced booking', date: validDate(date) ? date : null, time: null, location: null,
      attendanceStatus: null, bookingId, bookingType: booking['Booking type'] || null, coveredDates: dates,
      ...household(single(player?.Family), identity ? family : null), ...(groups.get(single(first)) || wholeBookings),
      status: 'review', reviewReason:null, reviewBalance:null, ...emptyAmounts};
    // Owner-classified historical receipts can belong to a household without a
    // known child or session date. Keep the original receipt and allocation; a
    // fully settled accounting record must never create attendance or a new due.
    if (String(booking['Source booking ID'] || '').startsWith('past-session-receipt:')) {
      const receiptId = /^past-session-receipt:(rec[A-Za-z0-9]{14})$/.exec(booking['Source booking ID'])?.[1];
      const fid = single(booking.Family), owner = families.get(fid);
      const receipt = receipts.history.find(p => p.id === receiptId && p.familyId === fid);
      const ids = links(booking['Payment Allocations']);
      const allocations = ids.map(id => receipts.verifiedAllocations.get(id));
      const paid = cents(booking['Verified applied CAD']), charge = cents(booking['Charge CAD']);
      Object.assign(row, household(fid, owner), {sessionLabel:'Past Session', sessionGroupKey:'past-sessions', sessionGroupLabel:'Past Session'});
      const valid = receipt && owner && links(owner.Bookings).includes(bookingId) &&
        [...bookings.values()].filter(b => b['Source booking ID'] === booking['Source booking ID']).length === 1 &&
        !links(booking.Player).length && !linked.length && !first.length && !date && !booking['Covered dates'] &&
        booking['Booking status'] === 'Completed' && booking['Billing basis'] === 'Historical' && !isPackage(booking) &&
        booking['Charge review'] === 'Agreed' && booking['Unresolved price count'] === 0 && charge > 0 && paid === charge &&
        cents(booking['Attendance-adjusted charge CAD']) === charge && cents(booking['Balance CAD']) === 0 &&
        cents(booking['Due now CAD']) === 0 && cents(booking['Upcoming booked CAD']) === 0 &&
        ids.length > 0 && new Set(ids).size === ids.length && allocations.every(a => a &&
          single(a.Payment) === receiptId && single(a.Booking) === bookingId && cents(a['Applied CAD']) > 0) &&
        allocations.reduce((sum,a) => sum + cents(a['Applied CAD']), 0) === paid &&
        receipt.allocations.find(a => a.bookingId === bookingId)?.amount === paid / 100;
      if (valid) Object.assign(row, {pastSessionReceipt:true, status:'paid', amountCharged:charge/100, amountPaid:paid/100,
        amountOutstanding:0, amountDue:0, amountUpcoming:0});
      else review(row, booking, 'Check the Past Session receipt, family and settled allocation.');
      rows.push(row);
      continue;
    }
    let reason = 'Check the booking’s player and roster links.';
    const sourceMatch=/^past-booking-balance:(rec[A-Za-z0-9]{14})$/.exec(booking['Source booking ID']||'');
    const sourceBooking=sourceMatch&&bookings.get(sourceMatch[1]);
    if (identity && !linked.length && !first.length && !date && !booking['Covered dates'] &&
      booking['Booking status']==='Completed' && booking['Billing basis']==='Historical' && !isPackage(booking) &&
      sourceBooking && sourceMatch[1]!==bookingId && single(sourceBooking.Player)===playerId) {
      row.sessionLabel='Earlier camp · date unrecorded';
      const {amounts,issue}=reconciledAmounts(booking,single(player.Family),family,false,receipts);
      if(amounts && amounts.amountUpcoming===0){
        Object.assign(row,amounts,{pastBookingBalance:true,status:amounts.amountDue>0?'due':amounts.amountPaid>0?'paid':'no-charge'});
      }else reason=issue||reason;
    } else if (voided || cancelled) reason = 'Check the recorded balance on this cancelled session or void roster place.';
    else if (identity && !linked.length && validDate(date) && dates[0] === date && (!first.length ||
      first.length === 1 && recognizedSession.has(firstSession?.['Session status']) && firstSession.Date === date)) {
      const advance=bookingAmounts(booking,today).upcoming;
      const {amounts,issue} = reconciledAmounts(booking, single(player?.Family), family, date > today, receipts,advance&&{...advance,bookingId});
      if (amounts && (isPackage(booking) || booking['Billing basis'] === 'Historical')) {
        Object.assign(row, amounts);
        row.status = isPackage(booking) ? 'package' : amounts.amountDue > 0 ? 'due' : amounts.amountUpcoming > 0 ? 'upcoming' : amounts.amountPaid > 0 ? 'paid' : 'no-charge';
        if(advance?.status)row.prepayment=advance;
      } else reason = issue || 'Confirm attendance and its booking link.';
    }
    if(source.outcomes && identity && !linked.length && validDate(date) && date>today && !cancelled && booking['Booking status']==='Accepted' && !links(booking['Payment Allocations']).length && !(booking['Verified applied CAD']||0))row.canCancel=true;
    if (row.status === 'review') review(row, booking, dropInsWithPassConflict.has(bookingId)
      ? 'Reconcile this drop-in and any payment with the pass covering this visit.' : reason);
    rows.push(row);
  }
  // Build review actions from dated, uniquely identified roster visits.
  const historicalVisit = (status, date) => status === 'Absent' ||
    ((!status || status === 'Not marked') && validDate(date) && date <= today);
  for (const row of rows) {
    if (row.scope === 'family') continue;
    const booking = bookings.get(row.bookingId);
    const visits = byBooking.get(row.bookingId) || bySeat.get([row.playerId,row.sessionId].join('/')) || [];
    if(source.outcomes && row.playerId && (row.status==='review'||row.absenceOptions?.length)){
      const editable=visits.filter(m=>m.valid && m.playerId===row.playerId && m.session.Date<=today &&
        bySeat.get([m.playerId,m.sessionId].join('/')).length===1 && (!row.attendanceId||m.attendanceId===row.attendanceId));
      if(editable.length)row.attendanceOptions=editable.map(m=>({id:m.attendanceId,sessionId:m.sessionId,date:m.session.Date,time:m.session.Time,status:m.a['Attendance status']||'Not marked'}));
    }
    if(source.outcomes&&row.status==='review'){
      const url=bookingLink(source,row.bookingId);
      if(url)row.reviewUrl=url;
    }
    if (dropInsWithPassConflict.has(row.bookingId) || row.status !== 'review' && !(row.status === 'upcoming' && row.attendanceStatus === 'Absent')) continue;
    if (booking && (isPackage(booking) || booking['Billing basis'] === 'Pass or package' ||
        links(booking['Payment Allocations']).length || ['Balance CAD','Verified applied CAD','Due now CAD','Upcoming booked CAD']
          .some(field => Number.isFinite(booking[field]) && booking[field] !== 0))) continue;
    if (visits?.length ? visits.every(m => historicalVisit(m.a['Attendance status'], m.session.Date)) :
        historicalVisit(row.attendanceStatus, row.date)) row.historyOnly = true;
  }
  // Archived bookings can disappear from the register while their verified receipt allocations remain.
  const inRegister=new Set(rows.map(row=>row.bookingId));
  for(const receipt of receipts.history)for(const line of receipt.allocations){
    if(!line.bookingId||inRegister.has(line.bookingId))continue;
    const booking=bookings.get(line.bookingId),playerId=single(booking?.Player),player=players.get(playerId);
    if(!player||!links(player.Bookings).includes(line.bookingId))continue;
    const identity=familyForBooking(line.bookingId,booking,playerId,player,families);
    if(!identity.consistent||(receipt.familyId?single(player.Family)!==receipt.familyId:playerId!==receipt.playerId||links(player.Family).length))continue;
    const date=validDate(booking['Start date'])?booking['Start date']:null,dates=coveredDates(booking);
    const first=sessions.get(single(booking['First session']));
    const session=date&&first?.Date===date?first:null;
    line.booking={scope:'booking',bookingType:booking['Booking type']||null,sessionLabel:session?.Session||null,
      playerName:player.Player||null,date,coveredDates:dates,time:dates.length<=1?session?.Time||null:null};
  }
  return {asOf:today,...(source.receiptId?{allocationEligible:!selectedReceipt?.sharedCamp&&!!(receipts.allocationFamily||allocateForPlayer)}:{}),receipts:receipts.history,receiptSearchNames:receipts.searchNames,rows: rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) ||
    String(a.sessionLabel || '').localeCompare(String(b.sessionLabel || '')) || String(a.playerName || '').localeCompare(String(b.playerName || '')))};
}

export async function readSessionBooks(read, now, timeZone, source) {
  const tables = await Promise.all(Object.entries(fields).map(async ([key, wanted]) => [key, await read(key, wanted)]));
  // Matches sessionInstant's BC rule on hosts still using pre-2026 timezone data.
  const zone = timeZone === 'America/Vancouver' && now >= new Date('2026-03-09') ? 'Etc/GMT+7' : timeZone;
  const today = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(now);
  return buildSessionBooks(Object.fromEntries(tables), today, source);
}

// Only the payment writer receives this evidence. Use its fresh Books read for
// the initial checks, then verify the selected balances again around the writes.
export async function readPaymentBooks(read, now, timeZone, payment) {
  if (!payment) return readSessionBooks(read, now, timeZone);
  const ids = new Set((payment.items||[]).map(item => item.bookingId));
  const source = payment.source.toUpperCase();
  const preflight = {bookings: new Map(), receiptExists: false, allocationsExist: false};
  let receiptAllocations=[];
  const extra = {bookings: ['Family reference'], payments:['Source payment ID'], allocations: payment.returnCents?['Allocation ID','Payment reference','Booking reference','Notes']:['Allocation ID']};
  const report = await readSessionBooks(async (name, fields) => {
    const rows = await read(name, extra[name] ? [...fields, ...extra[name]] : fields);
    if (name === 'bookings') {
      for (const {id, fields} of rows) if (ids.has(id)||payment.receiptId&&(payment.playerId?
        !links(fields.Family).length&&single(fields.Player)===payment.playerId:single(fields.Family)===payment.familyId)) preflight.bookings.set(id, fields);
    } else if (name === 'payments') {
      if(payment.receiptId)preflight.original=rows.find(row=>row.id===payment.receiptId)?.fields;
      preflight.receiptExists = rows.some(row => String(row.fields['Source payment ID'] || '').trim().toUpperCase() === source);
    } else if (name === 'allocations') {
      preflight.allocationsExist = rows.some(row => String(row.fields['Allocation ID'] || '').trim().toUpperCase().startsWith(source + '-'));
      if(payment.receiptId)receiptAllocations=rows.filter(row=>links(row.fields.Payment).includes(payment.receiptId));
      if(payment.returnCents){
        const originals=new Set(payment.move?.lines.filter(line=>line.take===line.amount).map(line=>line.id));
        preflight.returnRows=fieldIndex(rows.filter(row=>originals.has(row.id)||links(row.fields.Payment).includes(payment.receiptId)));
      }
      if(payment.fromBookingId){
        preflight.receiptAllocations=receiptAllocations;
        preflight.moveKeys=rows.filter(row=>row.fields['Allocation ID']===payment.source+'-split');
      }
    }
    return rows;
  }, now, timeZone, payment.receiptId?payment:undefined);
  if(report.allocationEligible){
    const f=preflight.original,linked=links(f['Payment Allocations']),ids=new Set(linked);
    const gross=cents(f['Amount CAD']),gift=cents(f['Thank-you gift CAD']??0),training=cents(f['Training portion CAD']??(gross-gift)/100);
    report.allocationEligible=gross>0&&gift!==null&&training>0&&training+gift<=gross&&
      (!linked.length||!!f['Family reference'])&&ids.size===linked.length&&linked.length===receiptAllocations.length&&
      receiptAllocations.every(({id,fields:a})=>ids.has(id)&&single(a.Payment)===payment.receiptId&&preflight.bookings.has(single(a.Booking))&&
        a['Review status']==='Verified allocation'&&cents(a['Applied CAD'])>0&&cents(a['Amount CAD'])===cents(a['Applied CAD']));
  }
  return {...report, preflight};
}

// Overview can reuse a recent display read. Books and payment validation always request fresh data.
export const collectibleBooking = row => row.scope==='session' || (row.scope==='booking' && (row.pastBookingBalance===true || row.attendanceBilled===true));
export const isUnpaidSession = row => collectibleBooking(row) && row.status==='due' && Number.isFinite(row.amountDue) && row.amountDue>0;

export const samePayer = (row,payer) => payer.familyId ? row.familyId===payer.familyId : !row.familyId&&row.playerId===payer.playerId;
export function payerDueCents(rows,payer){
  if(!Array.isArray(rows)||!payer?.familyId&&!payer?.playerId)return undefined;
  let total=0;
  const seen=new Set();
  for(const row of rows){
    if(!isUnpaidSession(row)||row.bookingId&&seen.has(row.bookingId))continue;
    if(row.bookingId)seen.add(row.bookingId);
    if(samePayer(row,payer))total+=Math.round(row.amountDue*100);
  }
  return Number.isSafeInteger(total)?total:undefined;
}

// Only the full Books report can distinguish a settled account from a future fee
// or a charge that is still under review. The Overview projection has neither.
export function confirmedPayerBalance(rows,payer,dueRows=rows,items=[]){
  const remainingDueCents=payerDueCents(dueRows,payer);
  if(remainingDueCents===undefined)return {};
  if(remainingDueCents>0)return {remainingDueCents};
  const advances=new Map(items.filter(item=>item.timing==='advance').map(item=>[item.bookingId,item]));
  const seen=new Set();
  let dueLaterCents=0;
  for(const row of rows){
    if(!samePayer(row,payer))continue;
    if(row.status==='review'||row.amountDue>0&&!isUnpaidSession(row)||
        Math.round(row.amountOutstanding*100)>Math.round((row.amountDue||0)*100)+Math.round((row.amountUpcoming||0)*100)){
      return {remainingDueCents,paidInFull:false,balanceNeedsReview:true};
    }
    if(row.bookingId&&seen.has(row.bookingId))continue;
    if(row.bookingId)seen.add(row.bookingId);
    let later=Math.round((row.amountUpcoming||0)*100);
    const item=advances.get(row.bookingId);
    if(item&&later>0){
      // The report may have been read before or during an interrupted receipt.
      // Use the verified end balance rather than subtracting the payment twice.
      later=item.dueCents-item.applyCents-Math.max(0,item.dueBefore-item.applyCents);
    }
    dueLaterCents+=later;
  }
  if(!Number.isSafeInteger(dueLaterCents)||dueLaterCents<0)return {remainingDueCents};
  return {remainingDueCents,paidInFull:dueLaterCents===0,...(dueLaterCents?{dueLaterCents}:{})};
}

export function unpaidSessionRows(report) {
  return report.rows.filter(isUnpaidSession)
    .map(row=>{
      const {scope,status,amountDue,bookingId,familyId,familyName,playerId,playerName,pastBookingBalance,attendanceBilled,
        date,time,location,sessionLabel,bookingType,attendanceStatus,coveredDates,amountCharged,amountPaid}=row;
      return {scope,status,amountDue,bookingId,familyId,familyName,playerId,playerName,pastBookingBalance,attendanceBilled,
        date,time,location,sessionLabel,bookingType,attendanceStatus,coveredDates,amountCharged,amountPaid};
    });
}

function sortedPaymentRows(receipts = [], confirmed) {
  const recordId = /^rec[A-Za-z0-9]{14}$/;
  const payments = [];
  for (const receipt of receipts) {
    const {id, familyId, playerId, accountName, amount, date, method} = receipt;
    if (id === confirmed?.receiptId || !recordId.test(id) || !recordId.test(familyId || playerId) || !(cents(amount) > 0)) continue;
    payments.push({receiptId:id, ...(familyId ? {familyId} : {playerId}), payerName:accountName || (familyId ? 'Family' : 'Player'),
      amountCents:cents(amount), date, method, recordedAt:receipt.recordedAt ?? (validDate(date) ? Date.parse(date) : 0)});
  }
  if (confirmed) payments.push(confirmed);
  return payments.sort((a,b) => b.recordedAt-a.recordedAt || b.receiptId.localeCompare(a.receiptId));
}

export function recentPaymentRows(receipts, confirmed) {
  return sortedPaymentRows(receipts, confirmed).slice(0,3);
}

export function paymentHistoryRows(report) {
  return sortedPaymentRows(report.receipts).map(({receiptId,payerName,amountCents,...payment})=>({
    ...payment,id:receiptId,accountName:payerName,amount:amountCents/100,searchNames:report.receiptSearchNames?.get(receiptId)||[payerName]
  }));
}

export function createBooksReader(load, clock = Date.now, summaryStore) {
  let recent = null;
  let revision = 0;
  function read({unpaid = false,refresh = false,fromCheckedAt,openingRoster = false} = {}) {
    if (unpaid && recent) {
      // A tap from Overview can use the same complete ledger check already shown to that coach.
      // Full Books, an explicit refresh, and the payment writer still verify independently.
      const sameCheck = recent.fresh && Number.isSafeInteger(fromCheckedAt) && fromCheckedAt === recent.checkedAt;
      if (recent.expires===Infinity || (!refresh || sameCheck) && clock()<recent.expires) return recent.result;
    }
    const entry = {expires: Infinity, fresh: refresh || !unpaid};
    recent = entry;
    entry.result = Promise.resolve().then(() => load({unpaid,refresh,openingRoster})).then(report => {
      const checkedAt=clock();
      entry.checkedAt = checkedAt;
      entry.expires = checkedAt + 30_000;
      if (summaryStore && recent===entry) summaryStore.save({checkedAt,rows:unpaidSessionRows(report),recentPayments:recentPaymentRows(report.receipts)});
      return {...report,checkedAt};
    }).catch(error => {
      if (recent === entry) recent = null;
      throw error;
    });
    return entry.result;
  }
  read.invalidate = ({keepLastChecked=false,balanceSnapshot} = {}) => {
    revision++;
    recent = null;
    if (balanceSnapshot) {
      const {checkedAt,rows,recentPayments}=balanceSnapshot;
      summaryStore?.save({checkedAt,rows,...(recentPayments?{recentPayments}:{})});
    }
    else if (!keepLastChecked) summaryStore?.clear();
  };
  read.lastUnpaid = () => summaryStore?.read();
  read.revision = () => revision;
  return read;
}
