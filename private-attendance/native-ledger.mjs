import {deny} from './coach-store.mjs';
import {currentLedgerBooks,hasBookFields,ledgerBooksSummary} from './native-ledger-books.mjs';
import {createHash} from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
export const canonical = value => JSON.stringify(stable(value));
export const nativeId = (base, table, record) => digest(canonical([base, table, record])).slice(0,32);
const selectName = value => typeof value === 'string' ? value : value?.name ?? '';
export const statusField = {'Payments':'Verification','Payment Allocations':'Review status','Bookings':'Booking status','Attendance':'Attendance status','Dated Attendance (internal)':'Session status','Follow-ups':'Status','Players':'Player status','Website Registrations':'Status','Recurring Enrollments':'Enrollment status','RSVP Reminders':'Send status','Email Intake':'Review','Email Draft Log':'Status'};
const dateField = {'Bookings':'Start date','Payments':'Payment date','Dated Attendance (internal)':'Date','Follow-ups':'Due date','Website Registrations':'Received at','Attendance':'Session date'};
const requiredLinks = {'Players':['Family'],'Bookings':['Player','Family'],'Attendance':['Player','Session'],'Payment Allocations':['Payment','Booking'],'Recurring Enrollments':['Player','Weekly program'],'Player Coaching Notes':['Player']};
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
export function cents(value) {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(Math.round(value*100)) || Math.abs(value*100-Math.round(value*100))>0.000001)
    throw Error('Invalid CAD amount');
  return Math.round(value*100);
}
const isMoney = f => f.type === 'currency' || /\bCAD\b/.test(f.name) && ['number','formula','rollup'].includes(f.type);
export function importSnapshot(db, snapshot) {
  const {base,checked,tables} = snapshot;
  if (!base || !tables?.length || !Number.isFinite(Date.parse(checked))) throw Error('Invalid snapshot header');
  const hash = digest(canonical([base,tables.map(t=>({...t,records:[...t.records].sort((a,b)=>a.id.localeCompare(b.id))})).sort((a,b)=>a.id.localeCompare(b.id))]));
  initializeLedger(db);
  return db.transaction(()=>{
    const prior=db.get('SELECT hash FROM ol_import');
    if(prior){if(prior.hash!==hash)throw Error('Stage a changed snapshot in a fresh database');return {hash,replay:true};}
    const schema=tables.map(({records,...table})=>table);
    db.run('INSERT INTO ol_import VALUES(?,?,?,?)',hash,base,checked,JSON.stringify(schema));
    for(const t of tables){
      if(!Number.isInteger(t.expected)||t.records.length!==t.expected||!t.fields.some(f=>f.id===t.primaryFieldId))throw Error('Incomplete table');
      db.run('INSERT INTO ol_catalog VALUES(?,?,?)',t.name,t.id,t.expected);
      const fields=new Map(t.fields.map(f=>[f.id,f]));
      for(const row of t.records){
        if(!row.id||!row.createdTime||!row.cellValuesByFieldId)throw Error('Invalid source record');
        const id=nativeId(base,t.id,row.id), values=row.cellValuesByFieldId;
        const named=Object.fromEntries(Object.entries(values).map(([key,val])=>{if(!fields.has(key))throw Error('Unknown source field');return [fields.get(key).name,val];}));
        const date=named[dateField[t.name]], day=Array.isArray(date)?date[0]:date;
        db.run('INSERT INTO ol_record VALUES(?,?,?,?,?,?,?,?)',id,t.name,row.id,row.createdTime,String(values[t.primaryFieldId]??row.id),selectName(named[statusField[t.name]]),typeof day==='string'?(day.includes('T')?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(day)):day.slice(0,10)):'',JSON.stringify(values));
        if(t.name==='Payments'){
          const amount=cents(named['Amount CAD']), direction=selectName(named.Direction);
          const verified=selectName(named.Verification)==='Verified'&&!!named['Evidence reference']&&!!named['Verified by']&&['Incoming','Refund'].includes(direction);
          const entry=verified?(direction==='Refund'?'verified-refund':'verified-receipt'):'unverified-claim';
          db.run('INSERT INTO ol_finance VALUES(?,?,?)',id,entry,amount==null?null:direction==='Refund'?-amount:amount);
          if(named['Player credit CAD']!=null)db.run('INSERT INTO ol_finance VALUES(?,?,?)',id,'source-player-credit',cents(named['Player credit CAD']));
          if(verified&&amount!=null&&cents(named['Verified signed CAD'])!==(direction==='Refund'?-amount:amount))db.run('INSERT INTO ol_issue VALUES(?,?)',id,'Verify signed payment');
        }
        if(t.name==='Payment Allocations'){
          db.run('INSERT INTO ol_finance VALUES(?,?,?)',id,'requested-allocation',cents(named['Amount CAD']));
          db.run('INSERT INTO ol_finance VALUES(?,?,?)',id,'source-applied-allocation',cents(named['Applied CAD']));
        }
        for(const f of t.fields){
          const value=values[f.id];
          if(isMoney(f)){
            if(value!=null && typeof value!=='number'){
              db.run('INSERT INTO ol_issue VALUES(?,?)',id,'Invalid amount: '+f.name);
            }
            db.run('INSERT INTO ol_money VALUES(?,?,?)',id,f.name,cents(typeof value==='number'?value:null));
          }
          if(f.type!=='multipleRecordLinks')continue;
          if(!f.config?.linkedTableId||!tables.some(other=>other.id===f.config.linkedTableId))throw Error('Unknown linked table');
          if(value!=null&&!Array.isArray(value))throw Error('Invalid source links');
          if(!value?.length&&requiredLinks[t.name]?.includes(f.name))db.run('INSERT INTO ol_issue VALUES(?,?)',id,'Missing '+f.name);
          for(const link of value||[]){
            const source=typeof link==='string'?link:link?.id;
            if(!source)throw Error('Invalid linked record');
            db.run('INSERT INTO ol_link VALUES(?,?,?)',id,f.name,nativeId(base,f.config.linkedTableId,source));
          }
        }
      }
    }
    db.run("INSERT OR IGNORE INTO ol_issue SELECT origin,'Unresolved link: ' || field FROM ol_link LEFT JOIN ol_record ON ol_record.id=target WHERE ol_record.id IS NULL");
    return {hash,replay:false};
  });
}
const invalid = () => {deny('INVALID_REQUEST',400);};
const viewRow='id,kind,label,status,day';
export function ledgerQuery(db,actor,input,today){
  if(actor?.role!=='owner')deny('OWNER_ONLY',403);
  const {view,kind,id,search='',status='',after=''}=input;
  if([kind??'',search,status,after].some(v=>typeof v!=='string'||v.length>160)||after&&!/^[a-f0-9]{32}$/.test(after))invalid();
  if(!db.get('SELECT hash FROM ol_import'))deny('LEDGER_UNAVAILABLE',503);
  const schema=()=>JSON.parse(db.get('SELECT schema_json FROM ol_import').schema_json);
  const books=()=>ledgerBooksSummary(currentLedgerBooks(db,schema(),today,statusField),today);
  if(view==='books')return books();
  if(view==='overview')return {
    outstanding:books().owing,
    checked:db.get('SELECT checked FROM ol_import').checked,
    tables:db.all('SELECT kind,expected FROM ol_catalog ORDER BY kind'),
    sessions:db.all("SELECT "+viewRow+" FROM ol_record WHERE kind='Dated Attendance (internal)' AND day>=? AND status NOT IN ('Cancelled','Completed') ORDER BY day,id LIMIT 6",today),
    attention:db.all("SELECT "+viewRow+" FROM ol_record WHERE kind='Follow-ups' AND status!='Done' ORDER BY day,id LIMIT 6"),
    issues:db.get('SELECT COUNT(*) AS n FROM ol_issue').n
  };
  if(view==='list'||view==='export'){
    if(!db.get('SELECT kind FROM ol_catalog WHERE kind=?',kind||''))invalid();
    const size=view==='export'?100:25;
    const rows=db.all('SELECT '+viewRow+' FROM ol_record WHERE kind=? AND id>? AND instr(lower(label),lower(?))>0 AND (?=\'\' OR status=?) ORDER BY id LIMIT ?',kind,after,search,status,status,size+1);
    const items=rows.slice(0,size);
    return {items,next:rows.length>size?items.at(-1).id:null};
  }
  if(view==='issues'){
    const items=db.all('SELECT r.id,r.kind,r.label,group_concat(i.reason,\'; \') AS reason FROM ol_issue i JOIN ol_record r ON r.id=i.record WHERE r.id>? GROUP BY r.id ORDER BY r.id LIMIT 26',after);
    return {items:items.slice(0,25),next:items.length>25?items[24].id:null};
  }
  if(view!=='record'||typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))invalid();
  const record=db.get('SELECT '+viewRow+',source_id,created FROM ol_record WHERE id=?',id);
  if(!record)deny('NOT_FOUND',404);
  // A player can pay via a booking allocation even without a direct Payments link.
  const links=db.all(`WITH related(id) AS (
    SELECT target FROM ol_link WHERE origin=?
    UNION SELECT origin FROM ol_link WHERE target=?
    UNION SELECT pay.target FROM ol_link player JOIN ol_link alloc ON alloc.target=player.origin AND alloc.field='Booking'
      JOIN ol_record a ON a.id=alloc.origin AND a.kind='Payment Allocations'
      JOIN ol_link pay ON pay.origin=alloc.origin AND pay.field='Payment' WHERE player.field='Player' AND player.target=?
  ) SELECT r.id,r.kind,r.label,r.status,r.day FROM related JOIN ol_record r USING(id) WHERE r.id>? ORDER BY r.id LIMIT 26`,id,id,id,after);
  const stored=db.get('SELECT evidence FROM ol_record WHERE id=?',id);
  const tables=schema(),definition=tables.find(t=>t.name===record.kind);
  const raw=JSON.parse(stored.evidence);
  const edited=db.get("SELECT 1 FROM ol_event WHERE record=? AND action='directory-record-updated'",id);
  const booksKind=hasBookFields(record.kind);
  const fields=booksKind||edited?currentLedgerBooks(db,tables,today,statusField,booksKind?[]:[record.kind]).records.get(record.kind).get(record.source_id):{};
  const details=[];
  for(const f of definition.fields){
    if(isMoney(f)||f.name==='HTML'||!['singleLineText','multilineText','email','phoneNumber','singleSelect','date','dateTime','number','checkbox'].includes(f.type))continue;
    const value=f.name===statusField[record.kind]?record.status:Object.hasOwn(fields,f.name)?fields[f.name]:raw[f.id];
    if(value!=null)details.push({field:f.name,value:f.type==='singleSelect'?selectName(value):String(value)});
  }
  const storedMoney=new Map(db.all('SELECT field,cents FROM ol_money WHERE record=?',id).map(cell=>[cell.field,cell.cents]));
  const money=definition.fields.filter(isMoney).map(({name:field})=>({field,
    cents:Object.hasOwn(fields,field)?cents(typeof fields[field]==='number'?fields[field]:null):storedMoney.get(field)??null}))
    .sort((a,b)=>a.field.localeCompare(b.field));
  return {record,details,finance:db.all('SELECT entry,cents FROM ol_finance WHERE record=?',id),money,items:links.slice(0,25),next:links.length>25?links[24].id:null};
}
