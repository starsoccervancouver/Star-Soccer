import {randomBytes} from 'node:crypto';
import {deny} from './coach-store.mjs';
import {canonical, digest} from './native-ledger-schema.mjs';
import {protectBookings} from './native-registrations.mjs';
import {academyAccess} from './native-access.mjs';

// Additive extension of the independent ledger. The v1 store's owner and
// schema signatures stay intact. No mutable snapshot is copied to public data.
export function initializeProgrammes(store, tables) {
  const names = ['academy_programmes', 'academy_programme_versions', 'academy_programme_sessions'];
  if (names.every(name => tables.has(name))) return;
  if (names.some(name => tables.has(name))) throw Error('CLUB_STORE_MISMATCH');
  store.run('CREATE TABLE academy_programmes (' +
    'id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, identity_key TEXT NOT NULL UNIQUE, version INTEGER NOT NULL)');
  store.run('CREATE TABLE academy_programme_versions (' +
    'programme TEXT NOT NULL REFERENCES academy_programmes(id), version INTEGER NOT NULL, ' +
    'published_version INTEGER, ever_published INTEGER NOT NULL CHECK(ever_published IN (0,1)), terms TEXT NOT NULL, ' +
    'PRIMARY KEY(programme,version), FOREIGN KEY(programme,published_version) REFERENCES academy_programme_versions(programme,version))');
  store.run('CREATE TABLE academy_programme_sessions (' +
    'programme TEXT NOT NULL REFERENCES academy_programmes(id), day TEXT NOT NULL, ' +
    'record TEXT NOT NULL UNIQUE REFERENCES ol_record(id), slot TEXT UNIQUE, PRIMARY KEY(programme,day))');
}

const invalid = () => deny('INVALID_PROGRAMME', 400);
const missing = () => deny('PROGRAMME_NOT_FOUND', 404);
const conflict = () => deny('SESSION_CONFLICT', 409);
const identifier = value => typeof value === 'string' && /^rec[a-z0-9]{14}$/.test(value);
const object = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));
const between = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const termKeys = ['title', 'description', 'venue', 'timeZone', 'dates', 'startTime', 'endTime',
  'minAge', 'maxAge', 'priceCents', 'capacity'];

function validate(terms, datedFields) {
  if (!object(terms, termKeys)) invalid();
  const {description, timeZone, dates, minAge, maxAge, priceCents} = terms;
  if (typeof description !== 'string' || !description.trim() || description.length > 2000 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f<>]/.test(description) ||
      typeof timeZone !== 'string' || timeZone.length > 60 ||
      !/^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(timeZone) ||
      !Array.isArray(dates) || !between(dates.length, 1, 60) || dates.some(day => typeof day !== 'string') ||
      new Set(dates).size !== dates.length || !between(minAge, 0, 120) || !between(maxAge, minAge, 120) ||
      !between(priceCents, 0, 100000000)) invalid();
  const sorted = [...dates].sort();
  let fields;
  try {
    fields = datedFields({...terms, dates: sorted});
  } catch (error) {
    if (error.code === 'INVALID_SESSION' || error instanceof RangeError) invalid();
    throw error;
  }
  const {title, venue, startTime, endTime, capacity} = fields[0];
  return {
    fields,
    terms: {title, description: description.trim().normalize('NFC'), venue, timeZone, dates: sorted,
      startTime, endTime, minAge, maxAge, priceCents, capacity}
  };
}

const detail = 'SELECT p.id,p.token,v.version,v.published_version,v.ever_published,v.terms ' +
  'FROM academy_programmes p JOIN academy_programme_versions v ON v.programme=p.id ';
function ownerView(row) {
  if (!row) missing();
  return {
    id: row.id, token: row.token, version: row.version, publishedVersion: row.published_version,
    everPublished: Boolean(row.ever_published), terms: JSON.parse(row.terms)
  };
}

export function createNativeProgrammes({store, coaches, clock, sessionKey, sessionKind, datedFields}) {
  const current = id => ownerView(store.get(detail + 'WHERE p.id=? AND v.version=p.version', id));

  // Publishing and the roster update share one transaction. A slot is the
  // existing standalone-session key. Never adopt an unrelated roster.
  function schedule(id, dates, at) {
    const existing = new Map(store.all(
      'SELECT s.day,s.record,s.slot,r.evidence,r.status FROM academy_programme_sessions s ' +
      'JOIN ol_record r ON r.id=s.record WHERE s.programme=?', id
    ).map(row => [row.day, row]));
    for (const fields of dates) {
      const prior = existing.get(fields.date);
      existing.delete(fields.date);
      const slot = sessionKey(fields).id;
      const evidence = JSON.stringify(fields);
      if (prior?.slot !== slot && (
        store.get('SELECT 1 FROM ol_record WHERE id=?', slot) ||
        store.get('SELECT 1 FROM academy_programme_sessions WHERE slot=?', slot)
      )) conflict();
      if (prior) {
        if (prior.slot !== slot) {
          store.run('UPDATE academy_programme_sessions SET slot=? WHERE record=?', slot, prior.record);
        }
        if (prior.evidence !== evidence || prior.status !== fields.status) {
          store.run('UPDATE ol_record SET label=?,status=?,evidence=? WHERE id=?',
            fields.title, fields.status, evidence, prior.record);
        }
      } else {
        const key = sessionKey(fields, id);
        store.run('INSERT INTO ol_record VALUES(?,?,?,?,?,?,?,?)', key.id, sessionKind, key.source, at,
          fields.title, fields.status, fields.date, evidence);
        store.run('INSERT INTO academy_programme_sessions VALUES(?,?,?,?)', id, fields.date, key.id, slot);
      }
    }
    // Retain the roster record, plans and assignments for dates that leave
    // the programme. Re-adding the same date restores that same roster.
    for (const previous of existing.values()) {
      if (previous.slot === null) continue;
      store.run("UPDATE ol_record SET status='Cancelled' WHERE id=?", previous.record);
      store.run('UPDATE academy_programme_sessions SET slot=NULL WHERE record=?', previous.record);
    }
  }

  function change(actor, operation, input) {
    return store.transaction(() => {
      coaches.owner(actor);
      const saving = operation === 'save';
      if (!object(input, saving ? ['requestId', 'id', 'expectedVersion', 'terms'] : ['requestId', 'id', 'expectedVersion']) ||
          typeof input.requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.requestId)) invalid();
      const creating = saving && input.id == null;
      if (!creating && !identifier(input.id)) missing();
      if (creating ? ![null, 0].includes(input.expectedVersion) :
        !between(input.expectedVersion, 1, Number.MAX_SAFE_INTEGER - 1)) invalid();

      // The command receipt references an immutable result version. A reply
      // lost before a later edit must never rewrite or republish that edit.
      const key = 'programme:' + input.requestId.toLowerCase();
      const fingerprint = digest(canonical([operation, input.id, input.expectedVersion, input.terms]));
      const receipt = store.get('SELECT record,payload FROM ol_event WHERE key=?', key);
      if (receipt) {
        const prior = JSON.parse(receipt.payload);
        if (prior.fingerprint !== fingerprint) deny('PROGRAMME_REQUEST_REUSED', 409);
        const result = store.get(detail + 'WHERE p.id=? AND v.version=?', receipt.record, prior.version);
        return {programme: ownerView(result), replay: true};
      }

      const old = creating ? null : current(input.id);
      if (old && old.version !== input.expectedVersion) deny('PROGRAMME_CHANGED', 409);
      const publishing = operation === 'publish', withdrawing = operation === 'withdraw';
      const checked = withdrawing ? null : validate(saving ? input.terms : old.terms, datedFields);
      const terms = withdrawing ? old.terms : checked.terms;
      if (old && ((publishing && old.publishedVersion === old.version) || (withdrawing && old.publishedVersion === null) ||
        (saving && canonical(terms) === canonical(old.terms)))) return {programme: old, replay: true};

      const id = old?.id || 'rec' + randomBytes(7).toString('hex');
      const token = old?.token || randomBytes(16).toString('hex');
      const version = (old?.version ?? 0) + 1;
      const publishedVersion = publishing ? version : withdrawing ? null : old?.publishedVersion ?? null;
      const everPublished = publishing || Boolean(old?.everPublished);
      const at = clock().toISOString();
      if (publishing) protectBookings(store, id, terms);
      if (saving) {
        const identity = digest(canonical([terms.title.toLowerCase(), terms.venue.toLowerCase(), terms.dates, terms.startTime]));
        const match = store.get('SELECT id FROM academy_programmes WHERE identity_key=?', identity);
        if (match && match.id !== id) {
          const prior = current(match.id);
          if (creating && canonical(terms) === canonical(prior.terms)) return {programme: prior, replay: true};
          deny('PROGRAMME_EXISTS', 409);
        }
        if (creating) store.run('INSERT INTO academy_programmes VALUES(?,?,?,?)', id, token, identity, version);
        else store.run('UPDATE academy_programmes SET version=?,identity_key=? WHERE id=?', version, identity, id);
      } else {
        store.run('UPDATE academy_programmes SET version=? WHERE id=?', version, id);
      }
      store.run('INSERT INTO academy_programme_versions VALUES(?,?,?,?,?)',
        id, version, publishedVersion, Number(everPublished), JSON.stringify(terms));
      if (publishing) schedule(id, checked.fields, at);
      const action = creating ? 'created' : saving ? 'edited' : publishing ? 'published' : 'withdrawn';
      store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',
        key, coaches.ownerEmail, 'programme-' + action, at, id, JSON.stringify({fingerprint, version}));
      return {programme: {id, token, version, publishedVersion, everPublished, terms}, replay: false};
    });
  }

  function publication(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return null;
    const row = store.get('SELECT p.id,live.version,live.terms FROM academy_programmes p ' +
      'JOIN academy_programme_versions head ON head.programme=p.id AND head.version=p.version ' +
      'JOIN academy_programme_versions live ON live.programme=p.id AND live.version=head.published_version ' +
      'WHERE p.token=?', token);
    if (!row) return null;
    const terms = JSON.parse(row.terms);
    Object.freeze(terms.dates);
    return {id: row.id, version: row.version,
      terms: Object.freeze(Object.fromEntries(termKeys.map(name => [name, terms[name]])))};
  }

  return {
    list(actor) {
      const current=academyAccess(coaches,actor);
      const programmes=store.all(detail + 'WHERE v.version=p.version ORDER BY p.rowid DESC').map(ownerView);
      if (current.role==='admin') for(const p of programmes){
        delete p.token;
        if(!current.familyAccess) delete p.terms.priceCents;
      }
      return {programmes};
    },
    get(actor, id) {
      coaches.owner(actor);
      if (!identifier(id)) missing();
      return current(id);
    },
    save: (actor, input) => change(actor, 'save', input),
    publish: (actor, input) => change(actor, 'publish', input),
    withdraw: (actor, input) => change(actor, 'withdraw', input),
    closed(terms) {
      const [first] = datedFields({...terms, dates: [terms.dates[0]]});
      return Date.parse(first.startAt) <= clock().valueOf();
    },
    publication,
    published: token => publication(token)?.terms ?? null
  };
}
