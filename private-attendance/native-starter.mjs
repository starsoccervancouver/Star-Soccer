import {createCoachStore, deny, email} from './coach-store.mjs';
import {canonical, digest, initializeLedger, nativeId} from './native-ledger-schema.mjs';
import {createNativeProgrammes, initializeProgrammes} from './native-programmes.mjs';
import {createNativeRegistrations, initializeRegistrations} from './native-registrations.mjs';
import {createNativeConfirmations, initializeConfirmations} from './native-confirmations.mjs';
import {createNativePayments, initializePayments} from './native-payments.mjs';
import {createNativeAttendance, initializeAttendance} from './native-attendance.mjs';
import {createRosterEditor, initializeRosterEditor} from './native-roster-editor.mjs';

// V1 defines only the records this application can create. ol_import holds the
// native schema contract, never a customer snapshot or an external account ID.
const sessions = {
  version: 1, id: 'datedSessions', name: 'Dated Attendance (internal)', primaryFieldId: 'title',
  fields: [
    ['title', 'Session'], ['date', 'Date', 'date'], ['time', 'Time'], ['venue', 'Venue'],
    ['status', 'Session status', 'singleSelect'], ['capacity', 'Capacity', 'number'],
    ['timeZone', 'Time zone'], ['startTime', 'Start time'], ['endTime', 'End time'],
    ['startAt', 'Start instant', 'dateTime'], ['endAt', 'End instant', 'dateTime']
  ].map(([id, name, type = 'singleLineText']) => ({id, name, type}))
};
const schema = canonical([sessions]);
const mismatch = () => { throw Error('CLUB_STORE_MISMATCH'); };
const invalid = () => deny('INVALID_SESSION', 400);
const line = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit &&
  !/[\x00-\x1f\x7f\u2028\u2029<>]/u.test(value);
const localClock = timeZone => new Intl.DateTimeFormat('en-CA', {
  timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
});

function deployment({clubId, origin, clubSite, ownerEmail, ownerName, timeZone}) {
  try {
    const workspace = new URL(origin), site = new URL(clubSite);
    if (typeof clubId !== 'string' || clubId.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clubId) ||
        !line(ownerName, 100) || !line(clubSite, 250) || origin !== workspace.origin ||
        [workspace, site].some(url => url.protocol !== 'https:' || url.port || url.username || url.password ||
          !url.hostname.includes('.') || url.search || url.hash) ||
        !line(timeZone, 60) || /^[+-]/.test(timeZone)) throw Error();
    const formatter = localClock(timeZone);
    const owner = email(ownerEmail);
    const base = 'native:' + digest(canonical({clubId, origin, site: site.href, owner, timeZone}));
    return {base, owner, formatter};
  } catch {
    throw Error('INVALID_CLUB_CONFIGURATION');
  }
}

export function academyIdentity(config) {
  return deployment(config).base;
}

// Probe both sides of a local clock change. A gap has no instant and a fold
// has two. Neither may silently become a different appointment.
function instant(formatter, day, time) {
  const target = Date.parse(day + 'T' + time + ':00Z');
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== day) invalid();
  function wallClock(at) {
    const p = Object.fromEntries(formatter.formatToParts(at).map(({type, value}) => [type, value]));
    return Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':00Z');
  }
  const possible = new Set();
  for (const probe of [target - 86400000, target, target + 86400000]) {
    const candidate = target - (wallClock(probe) - probe);
    if (Number.isFinite(candidate) && wallClock(candidate) === target) possible.add(candidate);
  }
  if (possible.size !== 1) invalid();
  return new Date([...possible][0]).toISOString();
}

const timeLabel = value => {
  const [hour, minute] = value.split(':');
  return (Number(hour) % 12 || 12) + ':' + minute + (hour < 12 ? ' AM' : ' PM');
};

function sessionFields({title, date, startTime, endTime, venue, capacity}, timeZone, formatter) {
  if (!line(title, 100) || !line(venue, 160) || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 10000 ||
      typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) ||
      ![startTime, endTime].every(t => typeof t === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)) ||
      startTime >= endTime) invalid();
  const startAt = instant(formatter, date, startTime), endAt = instant(formatter, date, endTime);
  if (Date.parse(startAt) >= Date.parse(endAt)) invalid();
  const clean = value => value.trim().normalize('NFC').replace(/\s+/g, ' ');
  return {
    title: clean(title), venue: clean(venue), date, startTime, endTime, capacity, timeZone, startAt, endAt,
    time: timeLabel(startTime) + ' – ' + timeLabel(endTime), status: 'Planned'
  };
}

function project(row) {
  const {date, time, venue, capacity, timeZone, startTime, endTime, startAt, endAt} = JSON.parse(row.evidence);
  return {
    id: row.source_id, label: row.label, date, time, startTime, endTime, startAt, endAt, timeZone,
    location: venue, capacity, status: row.status, programId: row.programme ?? null,
    registered: 0, capacityUsed: 0, expected: 0, counts: {yes: 0, no: 0, confirmed: 0, awaiting: 0},
    players: [], issues: []
  };
}

export function initializeNativeStarter(config) {
  const {store, ownerName, timeZone, clock = () => new Date()} = config;
  const {base, owner, formatter} = deployment(config);
  const hash = digest(canonical([base, schema]));
  const coaches = store.transaction(() => {
    // Never claim an existing, unlabelled store or repair a missing owner by
    // provisioning a different account. Future versions require a migration.
    const tables = new Set(store.all(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'"
    ).map(row => row.name));
    if (!tables.size) {
      initializeLedger(store);
      store.run('INSERT INTO ol_import VALUES(?,?,?,?)', hash, base, clock().toISOString(), schema);
      store.run('INSERT INTO ol_catalog VALUES(?,?,0)', sessions.name, sessions.id);
    } else {
      if (!['ol_import', 'ol_catalog', 'ol_record', 'ol_event', 'coach_users'].every(name => tables.has(name))) mismatch();
      const origins = store.all('SELECT hash,base,schema_json FROM ol_import LIMIT 2');
      const catalog = store.all('SELECT kind,source_id FROM ol_catalog LIMIT 2');
      const owners = store.all("SELECT email,active FROM coach_users WHERE role='owner' LIMIT 2");
      if (origins.length !== 1 || origins[0].hash !== hash || origins[0].base !== base || origins[0].schema_json !== schema ||
          catalog.length !== 1 || catalog[0].kind !== sessions.name || catalog[0].source_id !== sessions.id ||
          owners.length !== 1 || owners[0].email !== owner || owners[0].active !== 1) mismatch();
    }
    initializeProgrammes(store, tables);
    initializeRegistrations(store, tables);
    initializeRosterEditor(store, tables);
    initializeAttendance(store, tables);
    initializePayments(store, tables);
    if (config.confirmationClub) initializeConfirmations(store,tables);
    const sessionExists = id => !!store.get('SELECT 1 FROM ol_record WHERE kind=? AND source_id=?', sessions.name, id);
    return createCoachStore({store, ownerEmail: owner, ownerName, clock, sessionExists});
  });

  // Standalone dates retain their original slot keys. Camp dates keep their
  // own stable IDs so a time change does not orphan the coach's assignment.
  function sessionKey(fields, programme) {
    const slot = canonical([fields.date, fields.startTime, fields.title.toLowerCase(), fields.venue.toLowerCase()]);
    const identity = programme ? canonical(['programme', programme, fields.date]) : slot;
    const suffix = BigInt('0x' + nativeId(base, sessions.id, identity)).toString(36).padStart(14, '0').slice(-14);
    const source = 'rec' + suffix;
    return {slot, source, id: nativeId(base, sessions.id, source)};
  }

  function createSession(actor, input) {
    return store.transaction(() => {
      coaches.owner(actor);
      const keys = ['requestId', 'title', 'date', 'startTime', 'endTime', 'venue', 'capacity'];
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(key => !keys.includes(key)) || typeof input.requestId !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.requestId)) invalid();
      const fields = sessionFields(input, timeZone, formatter);
      // A second browser can retry with a fresh command ID. Use the same
      // club-bound slot across both attempts, even after a process restart.
      const {slot, source, id} = sessionKey(fields);
      const key = 'session:' + input.requestId.toLowerCase();
      const payload = canonical({fingerprint: digest(canonical([slot, fields.endTime, fields.capacity]))});
      const previous = store.get('SELECT record,payload FROM ol_event WHERE key=?', key);
      if (previous && (previous.record !== id || previous.payload !== payload)) deny('SESSION_REQUEST_REUSED', 409);
      const row = store.get('SELECT * FROM ol_record WHERE id=? AND kind=?', id, sessions.name);
      if (row) {
        const session = project(row);
        if (session.endTime !== fields.endTime || session.capacity !== fields.capacity ||
            session.label.toLowerCase() !== fields.title.toLowerCase() || session.location.toLowerCase() !== fields.venue.toLowerCase() ||
            session.date !== fields.date || session.startTime !== fields.startTime) deny('SESSION_CONFLICT', 409);
        return {session, replay: true};
      }
      if (previous || store.get('SELECT 1 FROM academy_programme_sessions WHERE slot=?', id)) deny('SESSION_CONFLICT', 409);
      const at = clock().toISOString(), evidence = JSON.stringify(fields);
      store.run('INSERT INTO ol_record VALUES(?,?,?,?,?,?,?,?)', id, sessions.name, source, at,
        fields.title, fields.status, fields.date, evidence);
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)', key, owner, 'session-created', at, id, payload);
      return {session: project({source_id: source, label: fields.title, status: fields.status, evidence}), replay: false};
    });
  }

  // Only hand this unscreened read to coach-http, which rechecks the signed
  // session and applies coaches.scope before returning any records.
  function overview(actor) {
    // The HTTP layer scopes again after rechecking the session. Restrict the
    // initial read too, so a coach's desk never loads the whole academy.
    const fresh = actor && coaches.actor(actor.email);
    const assigned = fresh?.role === 'coach' ? fresh.email : null;
    const rows = store.all('SELECT r.*,s.programme FROM ol_record r LEFT JOIN academy_programme_sessions s ON s.record=r.id ' +
      'WHERE r.kind=? ' + (assigned ? 'AND r.source_id IN (SELECT session_id FROM coach_assignments WHERE email=?) ' : '') +
      'ORDER BY r.day,r.id', sessions.name, ...(assigned ? [assigned] : []));
    const dated=registrations.fillRoster(rows.map(project), assigned);
    rosterEditor.fill(dated,assigned);
    attendance.fill(dated,assigned);
    return {
      observedAt: clock().toISOString(), source: 'Coach Desk', draftOnly: true, manualOnly: true, pendingSync: 0,
      sessions: dated.sort((a, b) => a.startAt.localeCompare(b.startAt))
    };
  }
  const programmes = createNativeProgrammes({
    store, coaches, clock, sessionKey, sessionKind: sessions.name,
    datedFields(terms) {
      const zone = localClock(terms.timeZone);
      return terms.dates.map(date => sessionFields({...terms, date}, terms.timeZone, zone));
    }
  });
  const payments=createNativePayments({store,coaches,clock});
  const attendance=createNativeAttendance({store,coaches,clock,sessionKind:sessions.name});
  const rosterEditor=createRosterEditor({store,coaches,clock,sessionKind:sessions.name});
  const confirmations = config.confirmationClub ? createNativeConfirmations({
    store,coaches,clock,base,club:config.confirmationClub,clubSite:config.clubSite,timeZone,payments
  }) : null;
  const registrations = createNativeRegistrations({
    store, coaches, clock, confirmations, sessionKey, sessionKind: sessions.name, publication: programmes.publication
  });
  return {coaches, createSession, programmes, registrations, confirmations, payments, attendance, rosterEditor,
    overview, roster: actor => coaches.scope(actor, overview(actor))};
}
