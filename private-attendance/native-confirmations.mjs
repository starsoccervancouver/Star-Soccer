// Private, SQLite-only pilot mailbox. There is no network adapter, transport,
// send operation or API for composing arbitrary messages.
import {deny} from './coach-store.mjs';
import {validateClubConfig} from './club-config.mjs';
import {confirmationTemplate} from './confirmation-template.mjs';
import {registrationRecipientMatches} from './native-registrations.mjs';
import {academyAccess} from './native-access.mjs';

const mismatch=()=>{ throw Error('CLUB_STORE_MISMATCH'); };
const missing=()=>deny('CONFIRMATION_NOT_FOUND',404);
const identifier=value=>typeof value==='string' && /^rec[a-z0-9]{14}$/.test(value);

export function initializeConfirmations(store,tables) {
  const jobs=tables.has('camp_confirmation_jobs'), drafts=tables.has('camp_confirmation_drafts');
  if (jobs!==drafts || (jobs && (!tables.has('camp_bookings') || !tables.has('camp_registration_requests')))) mismatch();
  if (jobs) return;
  // Existing bookings have no opt-in at acceptance. Never infer a draft request
  // by scanning the ledger, on startup or when a roster or payment changes.
  store.run(`
    CREATE TABLE camp_confirmation_jobs (
      booking TEXT PRIMARY KEY REFERENCES camp_bookings(id),
      request TEXT NOT NULL UNIQUE REFERENCES camp_registration_requests(id),
      programme TEXT NOT NULL REFERENCES academy_programmes(id),
      deployment TEXT NOT NULL, brand TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','draft')),
      issue TEXT CHECK(issue IN ('source','template'))
    );
    CREATE INDEX camp_confirmation_by_programme ON camp_confirmation_jobs(programme,status);
    CREATE INDEX camp_confirmation_pending ON camp_confirmation_jobs(programme) WHERE status='pending';
    CREATE TABLE camp_confirmation_drafts (
      booking TEXT PRIMARY KEY REFERENCES camp_confirmation_jobs(booking),
      recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      payment_status TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
}

export function createNativeConfirmations({store,coaches,clock,base,club:input,clubSite,timeZone,payments}) {
  const club=validateClubConfig(input);
  const site=new URL(club.siteUrl);
  if (site.href!==new URL(clubSite).href || club.timeZone!==timeZone || !site.hostname.endsWith('.test'))
    throw Error('INVALID_CONFIRMATION_CONFIGURATION');
  const brand=JSON.stringify(club);

  // Called solely inside acceptance, in the transaction that inserts the
  // booking and its dated seats. A rollback leaves no job or draft.
  function enqueue(booking,request,programme) {
    store.run(`INSERT INTO camp_confirmation_jobs(booking,request,programme,deployment,brand,status)
      VALUES(?,?,?,?,?,'pending')`,booking,request,programme,base,brand);
  }

  // Require both the original parent event and actual acceptance. A later
  // owner decision only qualifies when it resolves that same parent request.
  function accepted(job) {
    const row=store.get(`SELECT b.price_cents,v.terms,p.name AS player,f.guardian,f.email,
        e.action,e.payload,r.version,a.action AS decision,a.payload AS approval,
        r.signature,k.secret,c.token,p.name_key,p.identity_key AS identity
      FROM camp_bookings b JOIN camp_registration_requests r
        ON r.id=b.request AND r.programme=b.programme AND r.status='confirmed'
      JOIN academy_programme_versions v ON v.programme=r.programme AND v.version=r.version
        AND v.published_version=v.version
      JOIN academy_programmes c ON c.id=r.programme JOIN camp_registration_key k ON k.id=1
      JOIN camp_players p ON p.id=b.player JOIN camp_families f ON f.id=p.family
      JOIN ol_event e ON e.key='registration:'||r.id AND e.record=r.id AND e.actor='parent'
      LEFT JOIN ol_event a ON a.key='review:'||r.id AND a.record=r.id AND a.actor=?
      WHERE b.id=? AND b.request=? AND b.programme=?`,coaches.ownerEmail,job.booking,job.request,job.programme);
    if (!row || !registrationRecipientMatches(row)) return;
    const matches=raw=>{
      const event=JSON.parse(raw);
      return event.programme===job.programme && event.version===row.version;
    };
    if (!matches(row.payload) || !(row.action==='registration-confirmed' ||
        (row.action==='registration-review' && row.decision==='registration-confirmed' && matches(row.approval)))) return;
    const terms=JSON.parse(row.terms);
    const dates=store.all(`SELECT s.day FROM camp_roster r JOIN academy_programme_sessions s ON s.record=r.record
      WHERE r.booking=? AND s.programme=? ORDER BY s.day`,job.booking,job.programme);
    if (terms.priceCents!==row.price_cents || !terms.dates.length || terms.dates.length!==dates.length ||
        dates.some((d,i)=>terms.dates[i]!==d.day)) return;
    const originalClub=validateClubConfig(JSON.parse(job.brand));
    if (originalClub.siteUrl!==club.siteUrl || originalClub.timeZone!==club.timeZone) return;
    const {paidCents}=payments.balanceForBooking(job.booking);
    return {to:row.email,club:originalClub,guardian:row.guardian,player:row.player,terms,priceCents:row.price_cents,paidCents};
  }

  function process(booking) {
    // The fake mailbox commits first. A lost acknowledgement must exercise
    // the same reconciliation path as a real interrupted operation.
    try {
      const saved=store.transaction(()=>{
        const job=store.get(`SELECT j.*,d.booking AS existing FROM camp_confirmation_jobs j
          LEFT JOIN camp_confirmation_drafts d ON d.booking=j.booking
          WHERE j.booking=? AND j.deployment=? AND j.status='pending'`,booking,base);
        if (!job) return false;
        if (job.existing) return true;
        const source=accepted(job);
        let issue='source',message;
        if (source) {
          try { message=confirmationTemplate(source); }
          catch { issue='template'; }
        }
        if (!message) {
          if (job.issue!==issue) store.run('UPDATE camp_confirmation_jobs SET issue=? WHERE booking=?',issue,booking);
          return false;
        }
        store.run(`INSERT INTO camp_confirmation_drafts(booking,recipient,subject,body,payment_status,created_at)
          VALUES(?,?,?,?,?,?)`,booking,source.to,message.subject,message.text,message.paymentStatus,clock().toISOString());
        return true;
      });
      if (saved) store.run(`UPDATE camp_confirmation_jobs SET status='draft',issue=NULL
        WHERE booking=? AND deployment=? AND status='pending'
        AND EXISTS(SELECT 1 FROM camp_confirmation_drafts WHERE booking=?)`,booking,base,booking);
    } catch {
      // Transient storage or acknowledgement failure. The durable pending
      // job is the exception queue. Never undo a confirmed place or log PII.
    }
  }

  function issues(actor) {
    coaches.owner(actor);
    return Object.fromEntries(store.all(`SELECT programme,count(*) AS total FROM camp_confirmation_jobs
      WHERE status='pending' AND deployment=? GROUP BY programme`,base).map(r=>[r.programme,r.total]));
  }
  function withStatuses(actor,programme,result) {
    academyAccess(coaches,actor,'manage');
    const jobs=new Map(store.all(`SELECT j.booking,j.status,j.issue,
      CASE WHEN j.status='pending' THEN EXISTS (SELECT 1 FROM camp_confirmation_drafts d WHERE d.booking=j.booking) END AS saved
      FROM camp_confirmation_jobs j WHERE j.programme=? AND j.deployment=?`,programme,base).map(j=>[j.booking,j]));
    for (const r of result.registrations) {
      const job=jobs.get(r.bookingId);
      if (!job || r.status!=='confirmed') continue;
      r.confirmation=job.status;
      if (job.status==='pending') r.confirmationIssue=job.saved
        ? 'The draft is saved. Retry to verify it and finish updating the booking.'
        : job.issue==='source'?'The accepted registration could not be verified. Check the booking before retrying.'
        : job.issue==='template'?'Check the academy and camp details before retrying.'
        : 'The draft could not be saved. The place is confirmed. Retry the draft.';
    }
    return result;
  }
  function requireJob(actor,{programmeId,bookingId},level) {
    academyAccess(coaches,actor,level);
    if (!identifier(programmeId) || !identifier(bookingId)) missing();
    const job=store.get(`SELECT booking,status,brand FROM camp_confirmation_jobs
      WHERE booking=? AND programme=? AND deployment=?`,bookingId,programmeId,base);
    if (!job) missing();
    return job;
  }
  function preview(actor,input) {
    const job=requireJob(actor,input,'manage');
    if (job.status!=='draft') deny('CONFIRMATION_PENDING',409);
    const draft=store.get(`SELECT recipient AS "to",subject,body AS text,payment_status AS paymentStatus,created_at AS createdAt
      FROM camp_confirmation_drafts WHERE booking=?`,job.booking);
    if (!draft) missing();
    const {name,siteUrl,accent}=validateClubConfig(JSON.parse(job.brand));
    if (siteUrl!==club.siteUrl) missing();
    return {draft:{...draft,club:{name,siteUrl,accent}}};
  }
  function retry(actor,input) {
    const job=requireJob(actor,input,'owner');
    if (job.status==='pending') process(job.booking);
  }
  return Object.freeze({enqueue,process,issues,withStatuses,preview,retry});
}
