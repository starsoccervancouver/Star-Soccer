// Shared native schema and IDs. Independent clubs do not need the snapshot or Books adapters.
import {createHash} from 'node:crypto';

export const digest = value => createHash('sha256').update(value).digest('hex');
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
export const canonical = value => JSON.stringify(stable(value));
export const nativeId = (base, table, record) => digest(canonical([base, table, record])).slice(0,32);

export function initializeLedger(db) {
  for (const statement of [
    'CREATE TABLE IF NOT EXISTS ol_import (hash TEXT PRIMARY KEY, base TEXT NOT NULL, checked TEXT NOT NULL, schema_json TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS ol_catalog (kind TEXT PRIMARY KEY, source_id TEXT NOT NULL UNIQUE, expected INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS ol_record (id TEXT PRIMARY KEY, kind TEXT NOT NULL REFERENCES ol_catalog(kind), source_id TEXT NOT NULL, created TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL, day TEXT NOT NULL, evidence TEXT NOT NULL, UNIQUE(kind,source_id))',
    'CREATE INDEX IF NOT EXISTS ol_schedule ON ol_record(kind,day,id)',
    'CREATE INDEX IF NOT EXISTS ol_page ON ol_record(kind,id)',
    'CREATE TABLE IF NOT EXISTS ol_link (origin TEXT NOT NULL REFERENCES ol_record(id), field TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(origin,field,target))',
    'CREATE INDEX IF NOT EXISTS ol_inverse ON ol_link(target,origin)',
    'CREATE TABLE IF NOT EXISTS ol_money (record TEXT NOT NULL REFERENCES ol_record(id), field TEXT NOT NULL, cents INTEGER, PRIMARY KEY(record,field))',
    'CREATE TABLE IF NOT EXISTS ol_issue (record TEXT NOT NULL REFERENCES ol_record(id), reason TEXT NOT NULL, PRIMARY KEY(record,reason))',
    'CREATE TABLE IF NOT EXISTS ol_finance (record TEXT NOT NULL REFERENCES ol_record(id), entry TEXT NOT NULL, cents INTEGER, PRIMARY KEY(record,entry))',
    'CREATE TABLE IF NOT EXISTS ol_quota (principal TEXT PRIMARY KEY, minute INTEGER NOT NULL, requests INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS ol_event (key TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, time TEXT NOT NULL, record TEXT, payload TEXT NOT NULL)'
  ]) db.run(statement);
  return db;
}
