import {deny} from './coach-store.mjs';
import {sentCampNote} from './confirmation-drafts.mjs';
import {currentLedgerBooks,hasBookFields,ledgerBooksSummary} from './native-ledger-books.mjs';
import {canonical,digest,initializeLedger,nativeId} from './native-ledger-schema.mjs';
export {canonical,initializeLedger,nativeId};

const selectName = value => typeof value === 'string' ? value : value?.name ?? '';
export const statusField = {'Payments':'Verification','Payment Allocations':'Review status','Bookings':'Booking status','Attendance':'Attendance status','Dated Attendance (internal)':'Session status','Follow-ups':'Status','Players':'Player status','Website Registrations':'Status','Recurring Enrollments':'Enrollment status','RSVP Reminders':'Send status','Email Intake':'Review','Email Draft Log':'Status'};
const dateField = {'Bookings':'Start date','Payments':'Payment date','Dated Attendance (internal)':'Date','Follow-ups':'Due date','Website Registrations':'Received at','Attendance':'Session date'};
const requiredLinks = {'Players':['Family'],'Bookings':['Player','Family'],'Attendance':['Player','Session'],'Payment Allocations':['Payment','Booking'],'Recurring Enrollments':['Player','Weekly program'],'Player Coaching Notes':['Player']};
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
// Use the same revision of links and edits as the native family reader. Never
// index free-form evidence, contact addresses or private correspondence.
const searchIndexes=new WeakMap();
const fold=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().replace(/\s+/g,' ');
function familyIndex(records){
  if(searchIndexes.has(records))return searchIndexes.get(records);
  const index=new Map(),families=new Map(),people=new Map(),bookings=new Map(),payments=new Map();
  for(const [id,f] of records.get('Families'))families.set(id,new Set([f.Family,f['Guardian name']]));
  for(const [id,p] of records.get('Players')){
    people.set(id,[p.Player]);
    if(p.Family?.length===1)families.get(p.Family[0])?.add(p.Player);
  }
  const names=f=>new Set([...(families.get(f.Family?.[0])||[]),...(people.get(f.Player?.[0])||[])]);
  for(const [id,b] of records.get('Bookings'))bookings.set(id,names(b));
  for(const [id,p] of records.get('Payments')){
    const values=names(p);
    if(typeof p['Family reference']==='string'&&p['Family reference'].startsWith('player:'))
      values.add(people.get(p['Family reference'].slice(7))?.[0]);
    payments.set(id,values);
  }
  for(const a of records.get('Payment Allocations').values()){
    if(a.Booking?.length!==1||a.Payment?.length!==1)continue;
    const related=payments.get(a.Payment[0]);
    if(related)for(const value of bookings.get(a.Booking[0])||[])related.add(value);
  }
  for(const [kind,values] of [['Families',families],['Players',people],['Bookings',bookings],['Payments',payments]]){
    const entries=[];
    for(const [id,names] of values){
      const row=records.get(kind).get(id);
      const refs=[row['Payment reference'],row['Source payment ID'],row['Booking reference'],row[dateField[kind]]].filter(Boolean).map(fold);
      entries.push({id,names:[...names].filter(Boolean).map(fold),refs});
    }
    index.set(kind,entries);
  }
  searchIndexes.set(records,index);
  return index;
}
export function ledgerQuery(db,actor,input,today,currentRecords){
  if(actor?.role!=='owner')deny('OWNER_ONLY',403);
  const {view,kind,search='',status='',after=''}=input;
  let id=input.id;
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
    const term=fold(search),matched=[];
    if(term&&['Bookings','Payments','Families','Players'].includes(kind)){
      const records=currentRecords?currentRecords():currentLedgerBooks(db,schema(),today,statusField).records;
      for(const item of familyIndex(records).get(kind)){
        if(item.names.some(n=>n.includes(term))||item.refs.includes(term))matched.push(item.id);
      }
    }
    const rows=db.all(`SELECT ${viewRow} FROM ol_record WHERE kind=? AND id>? AND
      (instr(lower(label),lower(?))>0 OR (day<>'' AND day=?) OR source_id=? OR source_id IN (SELECT value FROM json_each(?)))
      AND (?='' OR status=?) ORDER BY id LIMIT ?`,kind,after,search.trim(),search.trim(),search.trim(),JSON.stringify(matched),status,status,size+1);
    const items=rows.slice(0,size);
    return {items,next:rows.length>size?items.at(-1).id:null};
  }
  if(view==='issues'){
    const items=db.all('SELECT r.id,r.kind,r.label,group_concat(i.reason,\'; \') AS reason FROM ol_issue i JOIN ol_record r ON r.id=i.record WHERE r.id>? GROUP BY r.id ORDER BY r.id LIMIT 26',after);
    return {items:items.slice(0,25),next:items.length>25?items[24].id:null};
  }
  if(view==='record'&&kind==='Bookings'&&typeof id==='string'&&/^rec[A-Za-z0-9]{14}$/.test(id)){
    const match=db.get("SELECT id FROM ol_record WHERE kind='Bookings' AND source_id=?",id);
    if(!match)deny('NOT_FOUND',404);
    id=match.id;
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
  const current=currentRecords?.().get(record.kind)?.get(record.source_id);
  const booksKind=hasBookFields(record.kind);
  const edited=!current&&!booksKind&&db.get("SELECT 1 FROM ol_event WHERE record=? AND action='directory-record-updated'",id);
  const fields=current??(booksKind||edited?currentLedgerBooks(db,tables,today,statusField,booksKind?[]:[record.kind]).records.get(record.kind).get(record.source_id):{});
  const display=record.kind==='Website Registrations'&&fields['Confirmation Gmail ID']?sentCampNote(fields):{};
  const details=[];
  for(const f of definition.fields){
    if(isMoney(f)||f.name==='HTML'||!['singleLineText','multilineText','email','phoneNumber','singleSelect','date','dateTime','number','checkbox'].includes(f.type))continue;
    const value=f.name===statusField[record.kind]?record.status:Object.hasOwn(display,f.name)?display[f.name]:Object.hasOwn(fields,f.name)?fields[f.name]:raw[f.id];
    if(value!=null)details.push({field:f.name,value:f.type==='singleSelect'?selectName(value):String(value)});
  }
  const storedMoney=new Map(db.all('SELECT field,cents FROM ol_money WHERE record=?',id).map(cell=>[cell.field,cell.cents]));
  const money=definition.fields.filter(isMoney).map(({name:field})=>({field,
    cents:Object.hasOwn(fields,field)?cents(typeof fields[field]==='number'?fields[field]:null):storedMoney.get(field)??null}))
    .sort((a,b)=>a.field.localeCompare(b.field));
  return {record,details,finance:db.all('SELECT entry,cents FROM ol_finance WHERE record=?',id),money,items:links.slice(0,25),next:links.length>25?links[24].id:null};
}
