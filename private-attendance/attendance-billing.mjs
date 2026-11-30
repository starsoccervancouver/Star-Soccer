import {sessionRate, sessionRateCutover, validSessionRate} from './session-rate.mjs';

// A booking is the ledger's allocation target. The ledger computes the amount
// earned from live attendance, so correcting a mark never rewrites a receipt.
const recordId = /^rec[A-Za-z0-9]{14}$/;
const one = (links, id) => links?.length === 1 && links[0] === id;
const price = n => Number.isFinite(n) && n >= 0;
const ordinaryDropIn = b => b['Booking type'] === 'Drop-in' && b['Billing basis'] === 'Attendance' && !b['Fixed-price package'];
const sessionDates = b => [...new Set(String(b['Covered dates'] || b['Start date'] || '').match(/\d{4}-\d{2}-\d{2}/g) || [])];
const holdField = 'Hold weekly visit charge';

async function byId(db, table, ids, fields) {
  const rows = [];
  const unique = [...new Set(ids || [])];
  if (unique.some(id => !recordId.test(id))) throw Error('INVALID_BILLING_LINK');
  for (let i = 0; i < unique.length; i += 40) {
    const batch = unique.slice(i, i + 40);
    const filter = batch.map(id => "RECORD_ID()='" + id + "'").join(',');
    const records = await db.list(table, fields, batch.length === 1 ? filter : 'OR(' + filter + ')');
    if (records.length !== batch.length || records.some(r => !batch.includes(r.id))) throw Error('BILLING_LINK_CHANGED');
    rows.push(...records);
  }
  return rows;
}

export async function prepareAttendedVisit(db, {playerId, attendanceId, sessionId}, session, {holdWeeklyCharge=false,checkPassVisit}={}) {
  if (session.date < '2026-11-21') return;
  const readAttendance = async () => {
    const [row] = await byId(db, 'attendance', [attendanceId],
      ['Player','Session','Booking','Enrollment','Coverage state','Billing schedule at date','Expected per-session CAD','Preparation registration kind','Billing review','Coverage approved',...(holdWeeklyCharge?[holdField]:[]),...(checkPassVisit?['Pass visit assignment']:[])]);
    const a = row.fields;
    if (!one(a.Player,playerId) || !one(a.Session,sessionId) || a['Coverage state'] !== 'Active') throw Error('BILLING_LINK_CHANGED');
    return a;
  };
  let a = await readAttendance();
  const review = async () => {
    if (a['Billing review'] !== 'Needs reconciliation') await db.save('attendance',{'Billing review':'Needs reconciliation'},{id:attendanceId});
  };
  // Dated prices replace individual rates only from the owner's chosen date.
  // Verify the current dated session instead of trusting a cached roster.
  let rate, defaultEligible=false, weeklyProgram, verifiedRelease=false;
  const pendingPassRegistration = () => !verifiedRelease && a['Preparation registration kind']?.includes('SS-PASS-V1');
  const billingReview = async () => {
    if (!(weeklyProgram || session.programId && session.date >= '2026-11-29')) return review();
    // Record attendance independently of the unresolved rate or coverage.
    if (holdWeeklyCharge) {
      if (!a[holdField] || a['Billing review'] !== 'Needs reconciliation')
        await db.save('attendance',{[holdField]:true,'Billing review':'Needs reconciliation'},{id:attendanceId});
      return;
    }
    await review();
    if (a.Booking?.length) throw Error('ATTENDANCE_BILLING_REVIEW');
  };
  const releaseHold = async () => {
    if (holdWeeklyCharge && weeklyProgram && a[holdField]) {
      await db.save('attendance',{[holdField]:false,...(a['Billing review']==='Needs reconciliation'?{'Billing review':'Unassessed'}:{})},{id:attendanceId});
    }
  };
  if (session.date >= sessionRateCutover) {
    const [dated] = await byId(db, 'sessions', [sessionId], ['Date','Weekly program','Session rate CAD']);
    if (dated.fields.Date !== session.date) throw Error('BILLING_LINK_CHANGED');
    const programs = dated.fields['Weekly program'] || [];
    if (programs.length > 1 || session.programId && !one(programs,session.programId)) return billingReview();
    const program = programs.length === 1 ? (await byId(db,'programs',programs,['Drop-in CAD']))[0].fields : null;
    if (program && session.date >= '2026-11-29') weeklyProgram = programs[0];
    rate = sessionRate(dated.fields,program);
    defaultEligible=session.date>='2026-11-28' && dated.fields['Session rate CAD']==null && program?.['Drop-in CAD']==null;
    if (weeklyProgram && defaultEligible) rate = 30;
  }
  const bookingFields = ['Player','Family','Booking status','Booking type','Fixed-price package','Billing basis',
    'Start date','Covered dates','First session','Attendance','Charge CAD','Charge review','Agreed per-visit CAD'];
  const checkBooking = async b => {
    if (session.date < sessionRateCutover) return;
    const f = b.fields;
    if (f['Fixed-price package'] === true || f['Billing basis'] === 'Pass or package' ||
        f['Booking type'] === 'Four consecutive sessions' || f['Billing basis'] === 'Historical') return;
    // An attendance row marked as prepaid must not silently turn into a
    // separate visit fee just because a conflicting drop-in is attached.
    if (a['Billing schedule at date'] === 'Four-session prepaid' || pendingPassRegistration()) return billingReview();
    const dates = sessionDates(f);
    if (!['Accepted','Completed'].includes(f['Booking status']) || f['Billing basis'] !== 'Attendance' ||
        !one(f.Player,playerId) || !dates.includes(session.date) || !f.Attendance?.includes(attendanceId)) return billingReview();
    if (f['Charge review'] && !['Agreed','Needs pricing confirmation'].includes(f['Charge review'])) return billingReview();
    if (!f['Charge review'] && !defaultEligible && !weeklyProgram) return review();
    if (!validSessionRate(rate)) return billingReview();
    if (dates.length > 1 || f.Attendance?.length > 1) {
      // A shared drop-in booking has one per-visit price. Do not silently
      // overwrite it if different dated prices cannot be represented safely.
      const freeCampDay = rate === 0 && session.date.endsWith('-12-25') &&
        a['Preparation registration kind']?.includes('SS-CAMP-DROPIN-V1');
      if (!freeCampDay && (!validSessionRate(f['Agreed per-visit CAD']) || f['Agreed per-visit CAD'] !== rate)) return billingReview();
      return releaseHold();
    }
    if (f['Start date'] !== session.date || !one(f['First session'],sessionId)) return billingReview();
    if (weeklyProgram && ordinaryDropIn(f) && f['Charge review'] === 'Agreed' &&
        validSessionRate(f['Charge CAD']) && f['Agreed per-visit CAD'] === f['Charge CAD'] &&
        (f['Charge CAD'] === 0 || defaultEligible)) return releaseHold();
    const changes = {};
    if (f['Charge CAD'] !== rate) changes['Charge CAD'] = rate;
    if (f['Agreed per-visit CAD'] != null && f['Agreed per-visit CAD'] !== rate) changes['Agreed per-visit CAD'] = rate;
    if (f['Charge review'] !== 'Agreed') changes['Charge review'] = 'Agreed';
    if (Object.keys(changes).length) await db.save('bookings',changes,{id:b.id});
    await releaseHold();
  };
  if (session.players.filter(p => p.playerId === playerId).length !== 1 || a.Booking?.length > 1) return billingReview();
  let passState;
  const exhaustedPasses = new Set();
  if (weeklyProgram && checkPassVisit) {
    const result = await checkPassVisit(db,{attendanceId,playerId,sessionId});
    passState = result?.state;
    if (passState === 'covered') return; // The allocator verified and saved this exact visit.
    if (passState === 'review') return billingReview();
    if (passState === 'uncovered') {
      for (const id of result.passIds || []) if(recordId.test(id))exhaustedPasses.add(id);
      a = await readAttendance();
      const released = /^released:(rec[A-Za-z0-9]{14})$/.exec(a['Pass visit assignment'] || '');
      verifiedRelease = !!released && exhaustedPasses.has(released[1]);
      if (a.Booking?.some(id=>exhaustedPasses.has(id)) || a.Enrollment?.some(id=>exhaustedPasses.has(id)) ||
          pendingPassRegistration()) return billingReview();
    } else if (passState !== 'none') throw Error('UNKNOWN_PASS_VISIT_STATE');
  }
  let linkedBooking;
  if (a.Booking?.length === 1) {
    [linkedBooking] = await byId(db,'bookings',a.Booking,bookingFields);
    const f=linkedBooking.fields;
    if (weeklyProgram) {
      if (passState && f['Booking type'] === 'Four consecutive sessions') return billingReview();
      if (!ordinaryDropIn(f)) return;
    } else {
      if (!defaultEligible) return checkBooking(linkedBooking);
      if (f['Charge review']==='Agreed' && validSessionRate(f['Charge CAD'])) return;
      if (!ordinaryDropIn(f)) return;
    }
  }
  const [player] = await byId(db,'players',[playerId],['Family','Family reference','Source player ID','Bookings','Recurring Enrollments']);
  const family = player.fields.Family || [];
  if (family.length > 1) return billingReview();
  if (weeklyProgram && linkedBooking && (family.length ? !one(linkedBooking.fields.Family,family[0]) : linkedBooking.fields.Family?.length)) return billingReview();
  const bookings = await byId(db,'bookings',player.fields.Bookings,
    bookingFields);
  const matching = bookings.filter(({id,fields:b}) => {
    if (!['Accepted','Completed'].includes(b['Booking status'])) return false;
    if (exhaustedPasses.has(id)) return false;
    if (passState && b['Booking type'] === 'Four consecutive sessions' && !b['First session']?.includes(sessionId)) return false;
    if (b['First session']?.includes(sessionId)) return true;
    const dates=sessionDates(b);
    // Two independent dated drop-ins can be booked on the same day.
    if (weeklyProgram && ordinaryDropIn(b) && dates.length===1 && b['First session']?.length===1) return false;
    return dates.includes(session.date);
  });
  if (linkedBooking && (matching.length!==1 || matching[0].id!==linkedBooking.id)) return billingReview();
  let pendingLink;
  if (matching.length && !linkedBooking) {
    // Reuse a confirmed booking for this exact session. Ambiguous dates and
    // overlapping passes are resolved by the owner before another fee is added.
    const b = matching[0];
    if (matching.length === 1 && one(b.fields['First session'],sessionId) && one(b.fields.Player,playerId) &&
        (family.length ? one(b.fields.Family,family[0]) : !b.fields.Family?.length) && !b.fields.Attendance?.length) {
      if (weeklyProgram && ordinaryDropIn(b.fields)) {
        // A covering pass can supersede an unused visit booking. Wait until
        // coverage has been checked before attaching this attendance row.
        pendingLink = b;
      } else {
        if (passState && b.fields['Booking type'] === 'Four consecutive sessions') return billingReview();
        await db.save('attendance',{Booking:[b.id]},{id:attendanceId});
        b.fields.Attendance = [attendanceId];
        if (weeklyProgram) return;
        if (!defaultEligible) return checkBooking(b);
        linkedBooking=b;
      }
    } else return billingReview();
  }
  const enrollments = await byId(db,'enrollments',player.fields['Recurring Enrollments'],
    ['Player','Family','Weekly program','Enrollment status','Effective from','Effective until','Billing schedule','Billing approval','Agreed per-session CAD','Prepaid covered from','Prepaid covered until']);
  const related = enrollments.filter(({fields:e}) => one(e.Player,playerId) && (family.length ? one(e.Family,family[0]) : !e.Family?.length) &&
    one(e['Weekly program'],weeklyProgram || session.programId));
  const active = related.filter(({fields:e}) => e['Enrollment status'] === 'Active' &&
    e['Effective from'] <= session.date && (!e['Effective until'] || e['Effective until'] >= session.date));
  const passes = passState ? [] : active.filter(({fields:e}) => e['Billing schedule'] === 'Four-session prepaid' && e['Billing approval'] === 'Approved' &&
    e['Prepaid covered from'] <= session.date && e['Prepaid covered until'] >= session.date);
  if (passes.length) {
    const pass = passes.length === 1 ? passes[0] : passes.find(p => one(a.Enrollment,p.id));
    if (!pass) return billingReview();
    const candidate = linkedBooking || pendingLink;
    if (candidate) {
      const b = candidate.fields;
      if (!weeklyProgram || !ordinaryDropIn(b) || !one(b.Player,playerId) ||
          (linkedBooking ? !one(b.Attendance,attendanceId) : b.Attendance?.length) ||
          !one(b['First session'],sessionId) || b['Start date'] !== session.date || !one(sessionDates(b),session.date) ||
          (family.length ? !one(b.Family,family[0]) : b.Family?.length) ||
          b['Charge review'] && !['Agreed','Needs pricing confirmation'].includes(b['Charge review'])) return billingReview();
    }
    if (linkedBooking || !one(a.Enrollment,pass.id) || a['Billing schedule at date'] !== 'Four-session prepaid' || !a['Coverage approved'] || a['Billing review'] !== 'Approved coverage' || holdWeeklyCharge && a[holdField]) {
      // Move the seat onto verified pass coverage in one write. Any advance
      // payment stays on its original booking and is available for review.
      await db.save('attendance',{...(linkedBooking?{Booking:[]}:{}),Enrollment:[pass.id],'Billing schedule at date':'Four-session prepaid','Coverage approved':true,'Billing review':'Approved coverage',...(holdWeeklyCharge && a[holdField]?{[holdField]:false}:{})},{id:attendanceId});
    }
    return;
  }
  // Coverage ends after the last prepaid day, even if the enrollment stays active.
  const outsideCoverage = new Set(related.filter(({fields:e}) => {
    const start=e['Prepaid covered from'], end=e['Prepaid covered until'];
    return e['Billing schedule']==='Four-session prepaid' && e['Billing approval']==='Approved' &&
      /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start<=end &&
      (end<session.date || weeklyProgram && session.date<start);
  }).map(r=>r.id));
  const linkedOutsideCoverage = a.Enrollment?.length===1 && outsideCoverage.has(a.Enrollment[0]);
  const current = active.filter(r=>!outsideCoverage.has(r.id));
  const ordinaryEnrollment = weeklyProgram && enrollments.some(({id,fields:e}) => one(a.Enrollment,id) &&
    one(e.Player,playerId) && (family.length ? one(e.Family,family[0]) : !e.Family?.length) &&
    e['Weekly program']?.length===1 && e['Billing schedule']==='Per session');
  const prepaidClaim = a['Billing schedule at date']==='Four-session prepaid' && !linkedOutsideCoverage;
  if (pendingPassRegistration() ||
      prepaidClaim ||
      !passState && current.some(({fields:e})=>e['Billing schedule']==='Four-session prepaid') ||
      a.Enrollment?.length && !linkedOutsideCoverage && !ordinaryEnrollment && !active.some(e=>one(a.Enrollment,e.id))) return billingReview();
  if (pendingLink) {
    const b = pendingLink.fields;
    if (!one(sessionDates(b),session.date) || b['Start date']!==session.date || !validSessionRate(rate) ||
        b['Charge review'] && !['Agreed','Needs pricing confirmation'].includes(b['Charge review'])) return billingReview();
    await db.save('attendance',{Booking:[pendingLink.id]},{id:attendanceId});
    a.Booking = [pendingLink.id];
    pendingLink.fields.Attendance = [attendanceId];
    linkedBooking = pendingLink;
  }
  const e = current.length === 1 ? current[0].fields : null;
  const enrollmentRateApproved = e?.['Billing approval'] === 'Approved' && e['Billing schedule'] === 'Per session' &&
    price(e['Agreed per-session CAD']) && (a['Expected per-session CAD'] == null || a['Expected per-session CAD'] === e['Agreed per-session CAD']);
  const rowRateApproved = !active.length && !a.Enrollment?.length && a['Billing schedule at date'] === 'Per session' &&
    a['Billing review'] === 'Approved coverage' && price(a['Expected per-session CAD']);
  if (defaultEligible && !weeklyProgram) {
    if (current.length>1 || current.length && !enrollmentRateApproved ||
        !linkedOutsideCoverage && a['Expected per-session CAD']!=null && !enrollmentRateApproved && !rowRateApproved) return review();
    rate = enrollmentRateApproved ? e['Agreed per-session CAD'] : rowRateApproved ? a['Expected per-session CAD'] : 30;
    if (linkedBooking) {
      const f=linkedBooking.fields;
      if (f['Charge review']==='Agreed' && validSessionRate(f['Charge CAD'])) return;
      return checkBooking(linkedBooking);
    }
  }
  if (session.date < sessionRateCutover) {
    if (enrollmentRateApproved) rate = e['Agreed per-session CAD'];
    else if (rowRateApproved) rate = a['Expected per-session CAD'];
  }
  if (weeklyProgram && !validSessionRate(rate)) return billingReview();
  const key = 'VISIT-' + sessionId + '-' + playerId;
  if (!linkedBooking) {
    // A cancelled or manually detached booking can still own this key.
    // Preserve the owner's decision ahead of any coverage or booking writes.
    const previous = await db.list('bookings',['Source booking ID'],"{Source booking ID}='" + key + "'");
    if (previous.length) return billingReview();
  }
  if(linkedOutsideCoverage && validSessionRate(rate) &&
      (a['Coverage approved'] || a['Billing schedule at date']==='Four-session prepaid' || a['Billing review']==='Needs reconciliation')){
    const perSession = {'Billing schedule at date':'Per session','Coverage approved':false,'Billing review':holdWeeklyCharge && a[holdField]?'Needs reconciliation':'Unassessed'};
    await db.save('attendance',perSession,{id:attendanceId});
    Object.assign(a,perSession);
  }
  if (weeklyProgram && linkedBooking) return checkBooking(linkedBooking);
  await db.save('bookings',{
    'Source booking ID':key,'Booking reference':key, Player:[playerId],...(family.length?{Family:family}:{}),
    'Player reference':player.fields['Source player ID'],'Family reference':player.fields['Family reference'],
    'First session':[sessionId], Attendance:[attendanceId],'Start date':session.date,'Covered dates':session.date,
    'Booking type':'Drop-in','Booking status':'Accepted','Charge review':price(rate)?'Agreed':'Needs pricing confirmation',
    ...(price(rate)?{'Charge CAD':rate}:{})
  },{key:'Source booking ID'});
  await releaseHold();
}

